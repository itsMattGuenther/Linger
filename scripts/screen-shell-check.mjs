#!/usr/bin/env node
// The desktop shell's own screen socket against a real server (#1030): the
// sender the Windows app sends a share with (client/src-tauri/src/screen_shell/
// sender.rs), run from its tests with stand-in frames and sound, to a
// throwaway linger-server built from this checkout, through a line this
// script can cut. A watcher with no page counts what reaches it.
//
// It passes when:
// - the server takes the shell's hello, asks it for H.264 and the sound once
//   somebody watches, and the watcher gets frames from a key frame on, each
//   stamped later than the last, and the sound;
// - frames reach the watcher at about 60 a second, and evenly (#1029's bar
//   for a steady line, read as they arrive: 99 in 100 gaps under 25 ms);
// - the line cut mid-share comes back by itself: a fresh token asked for,
//   the same share going again, its first frame to the watcher a key frame;
// - another socket taking the share over (4006) ends it, said with that code.
//
//   node scripts/screen-shell-check.mjs
//
// It builds and starts the server on 127.0.0.1, and cleans it up after.

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const HTTP = Number(process.env.LINGER_SHELL_CHECK_PORT ?? 18_531);
const VOICE = HTTP + 1;
const LINE = HTTP + 2;
const base = `http://127.0.0.1:${HTTP}`;
const SECONDS = 14;
const children = [];
const data = mkdtempSync(join(tmpdir(), "linger-screen-shell-"));

function cleanUp() {
  for (const child of children) {
    // Each started in a group of its own: cargo's test binary under it goes too.
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
  }
  // The server can still be writing in it as it goes, which made a run that
  // had passed fail here: tried again, a little later each time, and a
  // folder left in the temporary files after all that fails nothing.
  try {
    rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch (error) {
    console.error(`Left ${data} behind: ${error.code ?? error.message}`);
  }
}
process.on("exit", cleanUp);
process.on("SIGINT", () => process.exit(130));
// A timeout's stop and a closed terminal too: the children are in groups of
// their own, so only this takes them down with it.
process.on("SIGTERM", () => process.exit(143));
process.on("SIGHUP", () => process.exit(129));

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function start(command, args, options) {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], detached: true, ...options });
  children.push(child);
  return child;
}

/** Wait for a line matching `pattern` on a child's output. */
function waitFor(child, pattern, what, ms = 900_000) {
  return new Promise((done, fail) => {
    let seen = "";
    const timer = setTimeout(() => fail(new Error(`${what}: nothing after ${ms / 1000}s\n${seen.slice(-2000)}`)), ms);
    const read = (chunk) => {
      seen += chunk.toString();
      const found = pattern.exec(seen);
      if (found) {
        clearTimeout(timer);
        done(found);
      }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("exit", (code) => fail(new Error(`${what}: exited ${code}\n${seen.slice(-2000)}`)));
  });
}

async function json(method, path, body, token) {
  const response = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

/** A gateway session in a room's voice, kept alive with heartbeats. */
async function inVoice(token, room) {
  const socket = new WebSocket(`${base.replace("http", "ws")}/api/v1/gateway`);
  let seq = 0;
  const session = await new Promise((done, fail) => {
    socket.addEventListener("error", () => fail(new Error("gateway socket failed")));
    socket.addEventListener("message", (event) => {
      const frame = JSON.parse(event.data);
      if (typeof frame.s === "number") seq = frame.s;
      if (frame.op === "hello") {
        socket.send(JSON.stringify({ op: "identify", d: { token, client: "screen-shell-check/0" } }));
        const beat = setInterval(() => socket.send(JSON.stringify({ op: "heartbeat", d: { s: seq } })), frame.d.heartbeat_interval_ms * 0.8);
        socket.addEventListener("close", () => clearInterval(beat));
      }
      if (frame.op === "ready") done(frame.d.session_id);
    });
  });
  socket.send(JSON.stringify({ op: "voice.join", d: { room_id: room, forwarding: true } }));
  await sleep(500);
  return { session, socket };
}

/**
 * A line in front of the server that can be cut: every connection through
 * it is passed on, and `cut()` drops them all at once, as a network does.
 */
function cuttableLine() {
  const open = new Set();
  const server = createServer((inside) => {
    const outside = connect(HTTP, "127.0.0.1");
    // Nagle off on both hops, as the shell and the server do.
    inside.setNoDelay(true);
    outside.setNoDelay(true);
    inside.pipe(outside).pipe(inside);
    const pair = { inside, outside };
    open.add(pair);
    const close = () => {
      inside.destroy();
      outside.destroy();
      open.delete(pair);
    };
    inside.on("error", close).on("close", close);
    outside.on("error", close).on("close", close);
  });
  server.listen(LINE, "127.0.0.1");
  return {
    cut: () => {
      for (const { inside, outside } of open) {
        inside.resetAndDestroy();
        outside.destroy();
      }
      open.clear();
    },
    close: () => server.close(),
  };
}

/**
 * A watcher with no page: a screen socket that counts what reaches it, and
 * when. A share that drops leaves it showing nothing (PROTOCOL §8); the app
 * asks for the share again once it is back, and so does this, every half
 * second until it shows.
 */
function watcher(token, session, target) {
  // `back`: where in `frames` the share came back, once it was shown again
  // after `cut` (said with or without a `showing` of nothing first).
  const seen = { frames: [], sounds: 0, said: [], closed: null, cut: false, back: null };
  const socket = new WebSocket(`${base.replace(/^http/, "ws")}/api/v1/screen`);
  socket.binaryType = "arraybuffer";
  let asking = 0;
  socket.addEventListener("open", () => socket.send(JSON.stringify({ op: "watch", token, session_id: session, target, decode: ["avc1"], sound: true })));
  socket.addEventListener("message", (event) => {
    if (typeof event.data === "string") {
      const said = JSON.parse(event.data);
      seen.said.push(said);
      if (said.op === "showing" && said.target === null && !asking) {
        asking = setInterval(() => socket.send(JSON.stringify({ op: "watch", target, decode: ["avc1"] })), 500);
      }
      if (said.op === "showing" && said.target === target) {
        clearInterval(asking);
        asking = 0;
        if (seen.cut && seen.back === null) seen.back = seen.frames.length;
      }
      return;
    }
    const bytes = new DataView(event.data);
    // A sound packet's first byte is 2 (PROTOCOL §8).
    if (bytes.getUint8(0) === 2) {
      seen.sounds += 1;
      return;
    }
    seen.frames.push({ at: performance.now(), key: (bytes.getUint8(2) & 1) === 1, micros: Number(bytes.getBigUint64(4)) });
  });
  socket.addEventListener("close", (event) => {
    seen.closed = event.code;
  });
  return seen;
}

function gaps(frames) {
  const out = [];
  for (let at = 1; at < frames.length; at += 1) out.push(frames[at].at - frames[at - 1].at);
  out.sort((a, b) => a - b);
  const rank = (share) => out[Math.min(out.length - 1, Math.max(0, Math.ceil(share * out.length) - 1))] ?? 0;
  return { median: rank(0.5), p99: rank(0.99), max: out.at(-1) ?? 0 };
}

const results = [];
function verdict(step, ok, detail) {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${step}${detail ? `: ${detail}` : ""}`);
}

async function main() {
  console.log("Building and starting the server…");
  const server = start("cargo", ["run", "-q", "-p", "linger-server"], {
    cwd: ROOT,
    env: { ...process.env, LINGER_DATA_DIR: data, LINGER_BIND: `127.0.0.1:${HTTP}`, LINGER_VOICE_ADDRESS: "127.0.0.1", LINGER_VOICE_BIND: `127.0.0.1:${VOICE}`, RUST_LOG: "warn" },
  });
  const [, setup] = await waitFor(server, /setup\?token=([A-Za-z0-9_-]+)/, "the server's setup link");
  const host = await json("POST", "/setup", { token: setup, server_name: "shell", username: "host", display_name: "Host", password: "correct horse battery" });
  const invite = await json("POST", "/invites", { max_uses: 2 }, host.access_token);
  const room = await json("POST", "/rooms", { slug: "shell", name: "#shell" }, host.access_token);
  const sharer = await inVoice(host.access_token, room.id);
  const eli = await json("POST", "/auth/register", { invite_code: invite.code, username: "eli", display_name: "Eli", password: "a perfectly fine password" });
  const watching = await inVoice(eli.access_token, room.id);
  const line = cuttableLine();

  console.log("Building the shell's tests and sharing from them…");
  const shell = start("cargo", ["test", "-q", "--lib", "screen_shell::sender::tests::sends_to_a_real_server", "--", "--ignored", "--nocapture"], {
    cwd: join(ROOT, "client", "src-tauri"),
    env: { ...process.env, LINGER_SEND_BASE: `http://127.0.0.1:${LINE}`, LINGER_SEND_TOKEN: host.access_token, LINGER_SEND_SESSION: sharer.session, LINGER_SEND_SECONDS: String(SECONDS + 60) },
  });
  const said = [];
  let output = "";
  shell.stdout.on("data", (chunk) => {
    output += chunk.toString();
    for (const one of chunk.toString().split("\n")) if (/^(WANT|TOKEN|CLOSED|ASK|DONE)/.test(one)) said.push(one.trim());
  });
  shell.stderr.on("data", (chunk) => {
    output += chunk.toString();
  });
  // The hello taken: the server says right away that nobody wants anything.
  await waitFor(shell, /WANT \[\] false/, "the server taking the shell's hello");
  verdict("the server takes the shell's hello", true);

  const seen = watcher(eli.access_token, watching.session, sharer.session);
  await sleep(6_000);
  verdict("the server asks the shell for H.264 and the sound once somebody watches", said.includes("WANT [Avc1] true"), said.filter((one) => one.startsWith("WANT")).join(", "));
  const before = seen.frames.slice();
  verdict("the watcher's first frame is a key frame", before[0]?.key === true, `${before.length} frames`);
  verdict(
    "each frame is stamped later than the last",
    before.every((frame, at) => at === 0 || frame.micros > before[at - 1].micros),
  );
  verdict("the sound reaches the watcher", seen.sounds > 100, `${seen.sounds} packets`);
  // The last few seconds, steady.
  // No frames at all fails here, with the rest still checked and the
  // shell's output shown, rather than stopping the script.
  const steady = before.length > 1 ? before.filter((frame) => frame.at > before.at(-1).at - 4_000) : [];
  const fps = steady.length > 1 ? (steady.length - 1) / ((steady.at(-1).at - steady[0].at) / 1_000) : 0;
  const even = gaps(steady);
  verdict("frames reach the watcher at about 60 a second", fps > 57, `${fps.toFixed(1)} a second`);
  verdict(
    "and evenly: 99 in 100 gaps under 25 ms",
    even.p99 < 25,
    `median ${even.median.toFixed(1)} ms, 99 in 100 under ${even.p99.toFixed(1)} ms, longest ${even.max.toFixed(1)} ms`,
  );

  console.log("Cutting the line…");
  seen.cut = true;
  line.cut();
  await sleep(5_000);
  // From when it's shown again: frames the server passed on just before the
  // cut can still arrive just after it.
  const after = seen.back === null ? [] : seen.frames.slice(seen.back);
  verdict("the shell asks for a fresh token to come back", said.includes("TOKEN"));
  verdict("after the cut the share comes back by itself, from a key frame", after.length > 60 && after[0].key === true, `${after.length} frames since, first ${after[0]?.key ? "a key frame" : "not a key frame"}`);
  verdict("the watcher stayed", seen.closed === null, seen.closed === null ? "" : `closed ${seen.closed}`);

  console.log("Taking the share over from another socket…");
  const other = new WebSocket(`${base.replace(/^http/, "ws")}/api/v1/screen`);
  other.addEventListener("open", () => other.send(JSON.stringify({ op: "share", token: host.access_token, session_id: sharer.session, fps: 60, encode: ["avc1"] })));
  await waitFor(shell, /CLOSED/, "the shell's socket closing", 15_000).catch(() => null);
  const closed = said.find((one) => one.startsWith("CLOSED"));
  verdict("another socket taking the share over ends the shell's, said with 4006", closed === "CLOSED 4006 false", closed ?? "not closed");
  other.close();
  line.close();
  sharer.socket.close();
  watching.socket.close();
  if (results.some((ok) => !ok)) {
    console.log(output.slice(-3_000));
    process.exit(1);
  }
  console.log("All passed.");
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
