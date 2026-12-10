// Measuring how evenly a share's frames go (#1028), for screen-loop.mjs
// and screen-windows.mjs: a Chromium driven without Playwright, a line that
// delivers in bursts, and the table both print.
//
// Why without Playwright: a page Playwright drives always counts as visible.
// Its focus emulation tells Chromium the page is being captured, so a page
// behind another window or tab never hides and its timers never slow. The
// sharing page is driven over Chromium's own debugging protocol instead,
// where focus emulation is a switch: on, the page is visible; off, in a
// headless Chromium it's hidden, with its timers at one a second, as a
// covered window's are.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** One target's debugging connection: `send` a command, `evaluate` an expression in its page. */
export async function debugTarget(url) {
  const socket = new WebSocket(url);
  const waiting = new Map();
  let next = 0;
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    const done = waiting.get(message.id);
    if (!done) return;
    waiting.delete(message.id);
    done(message);
  });
  await new Promise((done, fail) => {
    socket.addEventListener("open", done, { once: true });
    socket.addEventListener("error", () => fail(new Error(`couldn't reach ${url}`)), { once: true });
  });
  const send = (method, params = {}) =>
    new Promise((done, fail) => {
      next += 1;
      const id = next;
      const timer = setTimeout(() => fail(new Error(`${method}: no answer in 60s`)), 60_000);
      waiting.set(id, (message) => {
        clearTimeout(timer);
        if (message.error) fail(new Error(`${method}: ${message.error.message}`));
        else done(message.result);
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  return {
    send,
    /** The value of `expression` in the page, awaited if it's a promise. */
    async evaluate(expression) {
      const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result?.value;
    },
    close: () => socket.close(),
  };
}

/**
 * A Chromium of its own, with its debugging port open: `executable` is
 * Playwright's (`chromium.executablePath()`) or an installed Chrome or
 * Edge. `open(url)` gives a tab's debugging connection.
 */
export async function ownChromium(executable, { port, args = [] }) {
  const profile = mkdtempSync(join(tmpdir(), "linger-measure-"));
  const child = spawn(executable, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", ...args, "about:blank"], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  // The whole tree: on Windows, killing the browser leaves its helpers,
  // which keep the profile's files open.
  const end = () => {
    // Ended already, its number may be another program's by now.
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform === "win32" && child.pid) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else child.kill();
  };
  // A script that crashes before `close()` still ends the browser and removes its profile.
  const leftRunning = () => {
    end();
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      // Still held: the temp folder keeps it.
    }
  };
  process.once("exit", leftRunning);
  let said = "";
  child.stderr.on("data", (chunk) => {
    said = (said + chunk.toString()).slice(-4_000);
  });
  const base = `http://127.0.0.1:${port}`;
  let version = null;
  for (let tries = 0; tries < 100 && !version; tries += 1) {
    await sleep(200);
    version = await fetch(`${base}/json/version`).then((response) => response.json()).catch(() => null);
  }
  if (!version) {
    process.off("exit", leftRunning);
    leftRunning();
    throw new Error(`Chromium didn't open its debugging port:\n${said}`);
  }
  const browser = await debugTarget(version.webSocketDebuggerUrl);
  return {
    browser,
    /** A new tab (or, with `window`, a new window) at `url`. */
    async open(url, { window = false } = {}) {
      const { targetId } = await browser.send("Target.createTarget", { url, newWindow: window });
      const targets = await fetch(`${base}/json/list`).then((response) => response.json());
      const found = targets.find((target) => target.id === targetId);
      if (!found) throw new Error(`no tab ${targetId}`);
      const target = await debugTarget(found.webSocketDebuggerUrl);
      return { id: targetId, ...target };
    },
    /** Ends the browser and removes its profile, once it has let go of the files. */
    async close() {
      process.off("exit", leftRunning);
      browser.close();
      const ended = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((done) => child.once("exit", done));
      end();
      await Promise.race([ended, new Promise((done) => setTimeout(done, 5_000).unref())]);
      // Windows can hold a file a moment after the process ends.
      for (let tries = 0; ; tries += 1) {
        try {
          rmSync(profile, { recursive: true, force: true });
          return;
        } catch (error) {
          if (tries === 9) {
            console.log(`  Couldn't remove the browser's profile at ${profile}: ${error instanceof Error ? error.message : error}`);
            return;
          }
          await sleep(300);
        }
      }
    },
  };
}

/**
 * A line between a watcher and the server that delivers what the server
 * sends in bursts, every `burstMs`, at up to `mbit` megabits a second, as a
 * busy home line or a wifi hop does. What the watcher sends goes straight
 * through. Listens on `port`, passes to `target` (`host:port`).
 */
export function burstyLine({ port, target, mbit, burstMs }) {
  const [host, targetPort] = target.split(":");
  const perBurst = Math.max(1, Math.floor((mbit * 1_000_000 * burstMs) / 8 / 1_000));
  const links = new Set();
  const server = createServer((client) => {
    const upstream = connect(Number(targetPort), host);
    const held = [];
    let heldBytes = 0;
    const timer = setInterval(() => {
      let budget = perBurst;
      while (budget > 0 && held.length > 0) {
        const chunk = held[0];
        if (chunk.length <= budget) {
          client.write(chunk);
          budget -= chunk.length;
          heldBytes -= chunk.length;
          held.shift();
        } else {
          client.write(chunk.subarray(0, budget));
          held[0] = chunk.subarray(budget);
          heldBytes -= budget;
          budget = 0;
        }
      }
      // A line holds a few seconds at most; past it, the server waits, as on a real one.
      if (heldBytes < perBurst * 40) upstream.resume();
    }, burstMs);
    upstream.on("data", (chunk) => {
      held.push(chunk);
      heldBytes += chunk.length;
      if (heldBytes >= perBurst * 40) upstream.pause();
    });
    client.pipe(upstream);
    const end = () => {
      clearInterval(timer);
      client.destroy();
      upstream.destroy();
      links.delete(end);
    };
    links.add(end);
    client.on("close", end).on("error", end);
    upstream.on("close", end).on("error", end);
  });
  server.on("error", (error) => {
    throw new Error(`the bursty line on port ${port}: ${error.message}`);
  });
  server.listen(port, "127.0.0.1");
  return {
    close() {
      for (const end of [...links]) end();
      server.close();
    },
  };
}

/** Per second, from two of a page's `loop.measure()` readings. */
export function ratesOf(before, after) {
  const seconds = (after.at - before.at) / 1_000;
  const per = (a, b) => (b - a) / seconds;
  const out = { seconds, visibility: after.visibility };
  if (before.screen && after.screen) {
    // The engine's own count, before the page sees a frame.
    out.screen = {
      made: per(before.screen.total, after.screen.total),
      delivered: per(before.screen.delivered, after.screen.delivered),
      discarded: per(before.screen.discarded, after.screen.discarded),
    };
  }
  if (before.share && after.share) {
    const codec = after.share.wanted[0];
    const was = before.share.counts.codecs[codec] ?? {};
    const is = after.share.counts.codecs[codec] ?? {};
    const get = (counts, key) => counts[key] ?? 0;
    out.share = {
      size: `${after.share.width}×${after.share.height}`,
      codec: codec ? `${codec}${after.share.hardware.includes(codec) ? " (card)" : ""}` : "none",
      captured: per(before.share.counts.captured, after.share.counts.captured),
      sent: per(get(was, "sent"), get(is, "sent")),
      mbit: (per(get(was, "bytes"), get(is, "bytes")) * 8) / 1_000_000,
      capped: per(before.share.counts.capped, after.share.counts.capped),
      encoderBehind: per(get(was, "encoderBehind"), get(is, "encoderBehind")),
      encoderSkipped: per(get(was, "skipped"), get(is, "skipped")),
      line: per(get(was, "lineBehind") + get(was, "tooBig"), get(is, "lineBehind") + get(is, "tooBig")),
    };
  }
  if (before.watch && after.watch) {
    const was = before.watch.counts;
    const is = after.watch.counts;
    out.watch = {
      size: `${after.watch.width}×${after.watch.height}`,
      codec: after.watch.codec ?? "none",
      arrived: per(was.received, is.received),
      mbit: (per(was.bytes, is.bytes) * 8) / 1_000_000,
      drawn: per(was.drawn, is.drawn),
      waitingForKey: per(was.waitingForKey, is.waitingForKey),
      decoderBehind: per(was.decoderBehind, is.decoderBehind),
      replaced: per(was.replaced, is.replaced),
      behind: is.behind - was.behind,
    };
  }
  return out;
}

function gapText(gaps) {
  if (!gaps) return "-";
  const ms = (value) => value.toFixed(1);
  return `${ms(gaps.median)} / ${ms(gaps.p95)} / ${ms(gaps.p99)} / ${ms(gaps.max)}`;
}

/**
 * The table: one column a case, each `{ name, share, watch, shareGaps,
 * watchGaps }` from `ratesOf` and the pages' `loop.gaps`. Gaps are in
 * milliseconds: median / p95 / p99 / longest. `extra` rows go first, and
 * `arrivedLabel` names where frames arrived.
 */
export function printTable(cases, { extra = [], arrivedLabel = "arrived, fps" } = {}) {
  const fps = (value) => (value === undefined ? "-" : value.toFixed(1));
  const rows = [
    ...extra,
    ["sharing page", (one) => one.shareVisibility ?? "-"],
    ["size, format", (one) => (one.share ? `${one.share.size} ${one.share.codec}` : "-")],
    ["the screen made, fps", (one) => fps(one.screen?.made)],
    ["  dropped before the page", (one) => fps(one.screen?.discarded)],
    ["from the screen, fps", (one) => fps(one.share?.captured)],
    ["  gaps, ms", (one) => gapText(one.shareGaps?.capturedGaps)],
    ["sent, fps", (one) => fps(one.share?.sent)],
    ["  gaps, ms", (one) => gapText(one.shareGaps?.sentGaps)],
    ["sent, Mbit/s", (one) => fps(one.share?.mbit)],
    ["dropped a second: too soon", (one) => fps(one.share?.capped)],
    ["  encoder behind", (one) => fps(one.share?.encoderBehind)],
    ["  encoder skipped", (one) => fps(one.share?.encoderSkipped)],
    ["  line to the server", (one) => fps(one.share?.line)],
    [arrivedLabel, (one) => fps(one.watch?.arrived)],
    ["  gaps, ms", (one) => gapText(one.watchGaps?.arrivedGaps)],
    ["  captured gaps, ms", (one) => gapText(one.watchGaps?.capturedGaps)],
    ["shown, fps", (one) => fps(one.watch?.drawn)],
    ["  gaps, ms", (one) => gapText(one.watchGaps?.drawnGaps)],
    ["dropped at the watcher: behind", (one) => fps(one.watch?.decoderBehind)],
    ["  waiting for a key frame", (one) => fps(one.watch?.waitingForKey)],
    ["  replaced before drawn", (one) => fps(one.watch?.replaced)],
    ["server said behind, times", (one) => (one.watch?.behind === undefined ? "-" : String(one.watch.behind))],
  ].filter(([, read]) => cases.some((one) => read(one) !== "-"));
  const width = Math.max(...rows.map(([label]) => label.length)) + 2;
  const columns = cases.map((one) => Math.max(one.name.length, ...rows.map(([, read]) => read(one).length)) + 2);
  const line = (label, cells) => label.padEnd(width) + cells.map((cell, at) => cell.padEnd(columns[at])).join("");
  console.log(line("", cases.map((one) => one.name)));
  for (const [label, read] of rows) console.log(line(label, cases.map(read)));
  console.log("Gaps are median / p95 / p99 / longest. Shown gaps are whole screen refreshes, 16.7 ms at 60 Hz.");
}

/**
 * A stand-in for the server's screen socket, for measuring a share alone
 * (screen-windows.mjs): it answers a share's hello by wanting its first
 * format, says `alive` every 5 seconds as the server does (PROTOCOL §8), and
 * keeps when each frame arrived. Just enough WebSocket (RFC 6455) for one
 * browser on this computer, with nothing to install.
 */
export function standInScreen(port) {
  const arrivals = [];
  const sockets = new Set();
  const server = createHttpServer((_, response) => {
    response.writeHead(404).end();
  });
  server.on("upgrade", (request, socket) => {
    if (!request.url?.startsWith("/api/v1/screen")) {
      socket.destroy();
      return;
    }
    const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.setNoDelay(true);
    sockets.add(socket);
    const say = (text) => socket.write(wsFrame(1, Buffer.from(text)));
    const alive = setInterval(() => say(JSON.stringify({ op: "alive" })), 5_000);
    let pending = Buffer.alloc(0);
    let parts = [];
    let partsOp = 0;
    socket.on("data", (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      for (;;) {
        const frame = readWsFrame(pending);
        if (!frame) break;
        pending = pending.subarray(frame.length);
        if (frame.op === 8) {
          socket.end(wsFrame(8, Buffer.alloc(0)));
          return;
        }
        if (frame.op === 9) {
          socket.write(wsFrame(10, frame.payload));
          continue;
        }
        if (frame.op === 10) continue;
        if (frame.op !== 0) partsOp = frame.op;
        parts.push(frame.payload);
        if (!frame.fin) continue;
        const message = Buffer.concat(parts);
        parts = [];
        if (partsOp === 2) {
          // The header's flags byte (PROTOCOL §8): bit 0 is a key frame.
          arrivals.push({ at: performance.now(), bytes: message.length, key: (message[2] ?? 0) & 1 });
        } else if (partsOp === 1) {
          let said = null;
          try {
            said = JSON.parse(message.toString());
          } catch {
            // Not JSON: nothing the stand-in answers.
          }
          if (said?.op === "share" && Array.isArray(said.encode)) say(JSON.stringify({ op: "want", codecs: said.encode.slice(0, 1) }));
        }
      }
    });
    const end = () => {
      clearInterval(alive);
      sockets.delete(socket);
    };
    socket.on("close", end).on("error", end);
  });
  server.on("error", (error) => {
    throw new Error(`the stand-in screen socket on port ${port}: ${error.message}`);
  });
  server.listen(port, "127.0.0.1");
  return {
    /** Frames that arrived after `since` (this process's clock): how many a second, and the gaps between them. */
    arrivedSince(since) {
      return arrivals.filter((one) => one.at > since);
    },
    close() {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

/** One unmasked WebSocket frame, as a server sends it. */
function wsFrame(op, payload) {
  const length = payload.length;
  const head = length < 126 ? Buffer.from([0x80 | op, length]) : length < 65_536 ? Buffer.alloc(4) : Buffer.alloc(10);
  if (length >= 126) {
    head[0] = 0x80 | op;
    if (length < 65_536) {
      head[1] = 126;
      head.writeUInt16BE(length, 2);
    } else {
      head[1] = 127;
      head.writeBigUInt64BE(BigInt(length), 2);
    }
  }
  return Buffer.concat([head, payload]);
}

/** The first whole frame in `bytes`, unmasked, or null until it has all come. */
function readWsFrame(bytes) {
  if (bytes.length < 2) return null;
  const fin = (bytes[0] & 0x80) !== 0;
  const op = bytes[0] & 0x0f;
  const masked = (bytes[1] & 0x80) !== 0;
  let length = bytes[1] & 0x7f;
  let at = 2;
  if (length === 126) {
    if (bytes.length < 4) return null;
    length = bytes.readUInt16BE(2);
    at = 4;
  } else if (length === 127) {
    if (bytes.length < 10) return null;
    length = Number(bytes.readBigUInt64BE(2));
    at = 10;
  }
  const mask = masked ? bytes.subarray(at, at + 4) : null;
  if (masked) at += 4;
  if (bytes.length < at + length) return null;
  const payload = Buffer.from(bytes.subarray(at, at + length));
  if (mask) for (let index = 0; index < payload.length; index += 1) payload[index] ^= mask[index % 4];
  return { fin, op, payload, length: at + length };
}

/** The gaps between `times`, in milliseconds: median, p95, p99 and the longest, as `details.ts` reads them. */
export function gapsOf(times) {
  if (times.length < 2) return null;
  const gaps = [];
  for (let at = 1; at < times.length; at += 1) gaps.push(times[at] - times[at - 1]);
  gaps.sort((a, b) => a - b);
  const rank = (share) => gaps[Math.min(gaps.length - 1, Math.max(0, Math.ceil(share * gaps.length) - 1))];
  return { count: gaps.length, median: rank(0.5), p95: rank(0.95), p99: rank(0.99), max: gaps[gaps.length - 1] };
}
