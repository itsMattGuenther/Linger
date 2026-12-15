import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";

// The screen-sharing pipeline in the engine itself (#360): a share made with
// this engine's WebCodecs, sent on a screen socket, and played on another
// socket's watcher onto a canvas, through a stand-in for the server that
// says what the real one says and passes each frame on
// (tests/fixtures/screen-loop.html). The real server is
// `crates/linger-server/tests/screen.rs` and `scripts/screen-loop.mjs`.

const SERVER = "http://screen.test";

/**
 * The server's part, as far as one share and one watcher need it.
 * `restart()` drops both sockets the way a restarting server does; once
 * back, it has no seat for anybody, as a restarted server hasn't. A share
 * that stops tells its watcher there's nothing to show, keeping its socket,
 * and `endWatch(code)` ends the watch as the server would. Each socket hears
 * `alive` every second, as the server's say it's still there; `quiet()`
 * stops that and everything else, a line that died without closing.
 * `behind()` tells the watcher its line couldn't keep up.
 *
 * The computer's sound (#736), as the real server passes it: a share whose
 * hello says it carries sound is asked for it (`want`'s `sound`) while its
 * watcher asks, and its packets reach a watcher that asked. `sound.in` counts
 * the packets the share sent; `hellos` keeps what each hello said.
 */
async function standIn(page: Page) {
  let share: WebSocketRoute | null = null;
  let watch: WebSocketRoute | null = null;
  let restarted = false;
  let silent = false;
  /** A `watch` the server hasn't answered yet: the share it asked for. */
  let holding: string | null | false = false;
  const asked: string[] = [];
  /** What each share's hello said it encodes. */
  const offered: unknown[] = [];
  const hellos: Record<string, unknown>[] = [];
  const sound = { carried: false, asked: false, in: 0, out: 0 };
  const want = () => JSON.stringify({ op: "want", codecs: ["vp8"], ...(sound.carried && sound.asked ? { sound: true } : {}) });
  const restart = async () => {
    restarted = true;
    await share?.close({ code: 1012, reason: "restarting" });
    await watch?.close({ code: 1012, reason: "restarting" });
  };
  await page.routeWebSocket(`${SERVER.replace("http", "ws")}/api/v1/screen`, (socket) => {
    // Its own close handler is the share's, below; the page closing ends it.
    const alive = setInterval(() => {
      try {
        if (!silent) socket.send(JSON.stringify({ op: "alive" }));
      } catch {
        clearInterval(alive);
      }
    }, 1_000);
    page.once("close", () => clearInterval(alive));
    socket.onMessage((message) => {
      if (silent) return;
      if (restarted) {
        // Not in voice: the restart forgot every session's seat.
        void socket.close({ code: 4002, reason: "not in voice" });
        return;
      }
      if (typeof message !== "string") {
        // A frame from the share: passed on to the watcher as it came. Sound
        // (its first byte 2) only to a watcher that asked, from a share that said.
        if (socket !== share) return;
        if (message[0] === 2) {
          sound.in += 1;
          if (!sound.carried || !sound.asked) return;
          sound.out += 1;
        }
        watch?.send(message);
        return;
      }
      const said = JSON.parse(message) as { op: string; target?: string; encode?: unknown; sound?: boolean; on?: boolean };
      asked.push(said.op);
      if (said.op === "share" || said.op === "watch") hellos.push(said);
      if (said.op === "sound") {
        sound.asked = said.on === true;
        share?.send(want());
        return;
      }
      if (said.op === "share") {
        offered.push(said.encode);
        share = socket;
        sound.carried = said.sound === true;
        socket.send(JSON.stringify({ op: "want", codecs: [] }));
        socket.onClose(() => {
          if (share !== socket) return;
          share = null;
          // A line that died says nothing, this included.
          if (!silent) watch?.send(JSON.stringify({ op: "showing", target: null, codec: null }));
        });
      } else if (said.op === "watch") {
        watch = socket;
        sound.asked = said.sound === true;
        if (holding !== false) holding = said.target ?? null;
        else socket.send(JSON.stringify({ op: "showing", target: said.target, codec: "vp8", ...(sound.carried ? { sound: true } : {}) }));
        share?.send(want());
        share?.send(JSON.stringify({ op: "keyframe", codec: "vp8" }));
      }
    });
  });
  const endWatch = async (code: number) => {
    await watch?.close({ code, reason: "ended" });
  };
  const quiet = (on = true) => {
    silent = on;
  };
  const behind = () => watch?.send(JSON.stringify({ op: "behind" }));
  /**
   * The server says it's showing `target`'s share with no `watch` asked: moved
   * to another share, the same one started again, or (`codec` null) one this
   * computer can't play.
   */
  const moved = (target: string, codec: "vp8" | null = "vp8") => {
    watch?.send(JSON.stringify({ op: "showing", target, codec }));
    if (codec) share?.send(JSON.stringify({ op: "keyframe", codec }));
  };
  /** Answer the next `watch` only at `release()`: until then, the share's frames still come. */
  const hold = () => {
    holding = null;
  };
  /** The share the held `watch` asked for: null until it has come. */
  const held = () => (holding === false ? null : holding);
  const release = () => {
    watch?.send(JSON.stringify({ op: "showing", target: holding, codec: "vp8" }));
    holding = false;
  };
  return { asked, offered, restart, endWatch, quiet, behind, moved, hold, held, release, hellos, sound };
}

/** How many packets of a share's sound this page has played: in the shell, or in the page. */
const played = (page: Page) => page.evaluate(() => window.loop.sound_played());

async function colour(page: Page): Promise<number[]> {
  return page.evaluate(() => window.loop.pixel());
}

function near(got: number[], want: number[]): boolean {
  return got.length === 4 && want.every((value, at) => Math.abs(value - (got[at] ?? -1000)) < 40);
}

test("a screen shared here plays on a watcher here, and follows what the screen shows", async ({ page, browserName }) => {
  // The Linux app reads the screen in a worker, with the track processor its
  // shell turns on (T-1907, `reader.worker.ts`, tested on its own). Playwright's
  // WebKit has none there, so it would read through the hidden video, a way
  // the app only falls back to, and one WebKit doesn't play in a page in the
  // background. Watching in WebKit is the next test.
  test.skip(browserName === "webkit", "Playwright's WebKit can't read a screen the way the Linux app does");
  const { asked } = await standIn(page);
  await page.goto("/tests/fixtures/screen-loop.html");
  await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
  await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
  await page.evaluate(() => window.loop.paint("#ff0000"));
  await expect.poll(() => colour(page).then((got) => near(got, [255, 0, 0, 255])), { timeout: 15_000 }).toBe(true);
  await page.evaluate(() => window.loop.paint("#0000ff"));
  await expect.poll(() => colour(page).then((got) => near(got, [0, 0, 255, 255])), { timeout: 15_000 }).toBe(true);
  expect(await page.evaluate(() => window.loop.watch_state())).toMatchObject({ status: "showing", width: 640, height: 360 });
  expect(asked).toEqual(["share", "watch"]);
});

test("a share plays on a watcher in this engine, and follows what it shows", async ({ page }) => {
  await standIn(page);
  await page.goto("/tests/fixtures/screen-loop.html");
  // The share made by the test page itself, from a canvas (see `feed`).
  await page.evaluate((server) => window.loop.feed(server, "s-sharer"), SERVER);
  await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
  await page.evaluate(() => window.loop.paint("#ff0000"));
  await expect.poll(() => colour(page).then((got) => near(got, [255, 0, 0, 255])), { timeout: 15_000 }).toBe(true);
  await page.evaluate(() => window.loop.paint("#0000ff"));
  await expect.poll(() => colour(page).then((got) => near(got, [0, 0, 255, 255])), { timeout: 15_000 }).toBe(true);
  expect(await page.evaluate(() => window.loop.watch_state())).toMatchObject({ status: "showing", width: 640, height: 360 });
});

test("a screen says it's showing only once its picture is on it (#1029)", async ({ page }) => {
  // Pictures wait about 80 ms to be drawn: said at decode, the screen
  // showed what its canvas had until then, the last share's picture.
  await standIn(page);
  await page.goto("/tests/fixtures/screen-loop.html");
  await page.evaluate(() => window.loop.paint("#ff0000"));
  await page.evaluate((server) => window.loop.feed(server, "s-sharer"), SERVER);
  // Looked at between every task the page runs, from before the watch starts.
  const seen = page.evaluate(
    () =>
      new Promise<number[]>((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {
          const state = window.loop.watch_state();
          if (typeof state === "object" && state !== null && "status" in state && state.status === "showing") resolve(window.loop.pixel());
          else channel.port2.postMessage(null);
        };
        channel.port2.postMessage(null);
      }),
  );
  await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
  expect(near(await seen, [255, 0, 0, 255])).toBe(true);
});

test("a watcher gives each decoded picture back to the decoder at once, while the screen holds pictures for their time (#1029)", async ({ page }) => {
  // A decoder on the graphics card (a phone's, Windows') has only a few
  // pictures to hand out and stops until they come back: the watcher copies
  // each and closes it, even with several waiting to be drawn.
  await page.addInitScript(() => {
    const counts = { out: 0, closed: 0, mostOpen: 0 };
    Object.assign(window, { decoded: counts });
    const Real = window.VideoDecoder;
    class Counting extends Real {
      constructor(init: VideoDecoderInit) {
        super({
          ...init,
          output: (picture) => {
            counts.out += 1;
            const close = picture.close.bind(picture);
            let closed = false;
            picture.close = () => {
              if (!closed) counts.closed += 1;
              closed = true;
              close();
            };
            init.output(picture);
            counts.mostOpen = Math.max(counts.mostOpen, counts.out - counts.closed);
          },
        });
      }
    }
    window.VideoDecoder = Counting;
  });
  await standIn(page);
  await page.goto("/tests/fixtures/screen-loop.html");
  await page.evaluate((server) => window.loop.feed(server, "s-sharer"), SERVER);
  await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
  await page.evaluate(() => window.loop.paint("#ff0000"));
  await expect.poll(() => colour(page).then((got) => near(got, [255, 0, 0, 255])), { timeout: 15_000 }).toBe(true);
  const decoded = () => page.evaluate(() => (window as unknown as { decoded: { out: number; mostOpen: number } }).decoded);
  await expect.poll(async () => (await decoded()).out, { timeout: 15_000 }).toBeGreaterThan(30);
  expect((await decoded()).mostOpen).toBe(0);
});

test("a screen left open opens the same person's next share by itself, and a closed one stays closed", async ({ page }) => {
  const { asked } = await standIn(page);
  await page.goto("/tests/fixtures/screen-loop.html");
  const watches = () => asked.filter((op) => op === "watch").length;
  const shares = () => asked.filter((op) => op === "share").length;
  const state = () => page.evaluate(() => window.loop.pane_state());
  // Jules shares in #general's voice, where you are, and you press Watch.
  await page.evaluate((server) => window.loop.feed(server, "s-jules"), SERVER);
  await expect.poll(shares).toBe(1);
  await page.evaluate((server) => window.loop.pane(server, "s-watcher"), SERVER);
  await page.evaluate(() => window.loop.voice(true));
  await page.evaluate(() => window.loop.pane_watch("s-jules"));
  await page.evaluate(() => window.loop.paint("#ff0000"));
  await expect.poll(() => colour(page).then((got) => near(got, [255, 0, 0, 255])), { timeout: 15_000 }).toBe(true);

  // Jules stops, to pick another window: the screen stays, saying so.
  await page.evaluate(() => window.loop.unfeed());
  await page.evaluate(() => window.loop.voice(false));
  await expect.poll(state).toMatchObject({ status: "ended", opensNext: true });

  // Jules shares again: it opens on the same screen with nobody pressing Watch.
  await page.evaluate(() => window.loop.paint("#0000ff"));
  await page.evaluate((server) => window.loop.feed(server, "s-jules"), SERVER);
  await expect.poll(shares).toBe(2);
  await page.evaluate(() => window.loop.voice(true));
  await expect.poll(() => colour(page).then((got) => near(got, [0, 0, 255, 255])), { timeout: 15_000 }).toBe(true);
  expect(await state()).toMatchObject({ status: "showing", opensNext: false });
  expect(watches()).toBe(2);

  // Stopped again and the screen closed: the next share doesn't open it.
  await page.evaluate(() => window.loop.unfeed());
  await page.evaluate(() => window.loop.voice(false));
  await expect.poll(state).toMatchObject({ status: "ended", opensNext: true });
  await page.evaluate(() => window.loop.pane_close());
  await expect.poll(state).toMatchObject({ status: null, opensNext: false });
  await page.evaluate((server) => window.loop.feed(server, "s-jules"), SERVER);
  await expect.poll(shares).toBe(3);
  await page.evaluate(() => window.loop.voice(true));
  await page.waitForTimeout(1000);
  expect(await state()).toMatchObject({ status: null, opensNext: false });
  expect(watches()).toBe(2);
});

test("a watch another of your windows takes over closes here, and doesn't come back by itself", async ({ page }) => {
  const { asked, endWatch } = await standIn(page);
  await page.goto("/tests/fixtures/screen-loop.html");
  await page.evaluate((server) => window.loop.feed(server, "s-jules"), SERVER);
  await page.evaluate((server) => window.loop.pane(server, "s-watcher"), SERVER);
  await page.evaluate(() => window.loop.voice(true));
  await page.evaluate(() => window.loop.pane_watch("s-jules"));
  await expect.poll(() => page.evaluate(() => window.loop.pane_state().status), { timeout: 15_000 }).toBe("showing");
  // Another window of yours watches instead (4006): Jules never stopped, so
  // nothing here says they did; the screen goes, and doesn't come back, or
  // two windows would take it from each other.
  await endWatch(4006);
  await expect.poll(() => page.evaluate(() => window.loop.pane_state().status)).toBeNull();
  await page.evaluate(() => window.loop.voice(true));
  await page.waitForTimeout(1000);
  expect(await page.evaluate(() => window.loop.pane_state().status)).toBeNull();
  expect(asked.filter((op) => op === "watch")).toHaveLength(1);
});

test("leaving voice while watching closes the screen, without saying they stopped sharing", async ({ page }) => {
  const { endWatch } = await standIn(page);
  await page.goto("/tests/fixtures/screen-loop.html");
  await page.evaluate((server) => window.loop.feed(server, "s-jules"), SERVER);
  await page.evaluate((server) => window.loop.pane(server, "s-watcher"), SERVER);
  await page.evaluate(() => window.loop.voice(true));
  await page.evaluate(() => window.loop.pane_watch("s-jules"));
  await expect.poll(() => page.evaluate(() => window.loop.pane_state().status), { timeout: 15_000 }).toBe("showing");
  // The server's 4007 for leaving voice comes before the room's voice says
  // you've gone, and Jules is still sharing.
  await endWatch(4007);
  await expect.poll(() => page.evaluate(() => window.loop.pane_state().status)).toBeNull();
});

test("when the server restarts, a share and a watcher end saying the connection went", async ({ page }) => {
  const server = await standIn(page);
  await page.goto("/tests/fixtures/screen-loop.html");
  await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
  await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
  await expect.poll(() => page.evaluate(() => (window.loop.share_state() as { status?: string } | null)?.status)).toBe("sharing");
  await server.restart();
  // Each tries again once (a second on), finds no seat, and says what went:
  // the connection, not that somebody stopped.
  await expect.poll(() => page.evaluate(() => window.loop.share_stopped()), { timeout: 10_000 }).toBe("dropped");
  expect(await page.evaluate(() => window.loop.share_state())).toBeNull();
  await expect.poll(() => page.evaluate(() => (window.loop.watch_state() as { status?: string } | null)?.status), { timeout: 10_000 }).toBe("lost");
});

test("a picker that fails says the computer gave no screen; one closed by the person says nothing", async ({ page }) => {
  await standIn(page);
  await page.goto("/tests/fixtures/screen-loop.html");
  await page.evaluate(() => window.loop.picker("NotAllowedError"));
  await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
  expect(await page.evaluate(() => window.loop.share_stopped())).toBeNull();
  expect(await page.evaluate(() => window.loop.share_state())).toBeNull();
  // A desktop with no screen portal, say (T-1907).
  await page.evaluate(() => window.loop.picker("NotFoundError"));
  await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
  expect(await page.evaluate(() => window.loop.share_stopped())).toBe("no-screen");
  expect(await page.evaluate(() => window.loop.share_state())).toBeNull();
});

test("a screen that never sends a picture stops sharing and says so", async ({ page }) => {
  await standIn(page);
  await page.clock.install();
  await page.goto("/tests/fixtures/screen-loop.html");
  await page.evaluate(() => window.loop.picker("blank"));
  await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
  // Connected, and saying it shares, with nothing going out.
  await expect.poll(() => page.evaluate(() => (window.loop.share_state() as { status?: string } | null)?.status)).toBe("sharing");
  await page.clock.fastForward(9_000);
  await expect.poll(() => page.evaluate(() => window.loop.share_stopped())).toBe("no-frames");
  expect(await page.evaluate(() => window.loop.share_state())).toBeNull();
});

// What hiding the preview broke on Linux (the whole share stopped, and a
// share starting hidden never started), checked where the page shares for
// itself (Windows): the copy is the page's own video of the screen.
test("hiding your share's copy keeps the share going, and a share that starts hidden starts", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", "Playwright's WebKit can't read a screen the way the Linux app does");
  await standIn(page);
  await page.goto("/tests/fixtures/screen-loop.html");
  await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
  await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
  await page.evaluate(() => window.loop.box());
  const box = page.getByRole("group", { name: "Your screen" });
  await expect(box.locator("video")).toHaveCount(1);
  await page.evaluate(() => window.loop.paint("#ff0000"));
  await expect.poll(() => colour(page).then((got) => near(got, [255, 0, 0, 255])), { timeout: 15_000 }).toBe(true);
  await box.getByRole("button", { name: "Show the preview" }).click();
  await expect(box.locator("video")).toHaveCount(0);
  // Hidden, the screen still goes out: the watcher follows it.
  await page.evaluate(() => window.loop.paint("#0000ff"));
  await expect.poll(() => colour(page).then((got) => near(got, [0, 0, 255, 255])), { timeout: 15_000 }).toBe(true);
  // A share started with it hidden starts, and plays.
  await page.evaluate(() => window.loop.stop());
  await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
  await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
  await page.evaluate(() => window.loop.paint("#ff0000"));
  await expect.poll(() => colour(page).then((got) => near(got, [255, 0, 0, 255])), { timeout: 15_000 }).toBe(true);
});

// The details line (#1028): what a share sends and a watcher shows, counted
// on this computer, behind a meter that's off until it's pressed and then
// kept on this computer for both ends.
const DETAILS_KEY = "linger.next.screenDetails";

test("your share's details line says what it sends, once the meter is pressed, and sends nothing itself (#1028)", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", "Playwright's WebKit can't read a screen the way the Linux app does");
  const { asked } = await standIn(page);
  await page.goto("/tests/fixtures/screen-loop.html");
  await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
  await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
  await page.evaluate(() => window.loop.box());
  const box = page.getByRole("group", { name: "Your screen" });
  const meter = box.getByRole("button", { name: "Show the details" });
  // Off until it's turned on: no line, and nothing read.
  await expect(meter).toHaveAttribute("aria-pressed", "false");
  await page.waitForTimeout(1_500);
  await expect(box.getByText(/ fps in, /)).toHaveCount(0);
  // The watched picture first: it grows the page's canvas above the box, and
  // a click while the box moves down under it misses the button (#1069).
  await expect.poll(() => page.evaluate(() => (window.loop.watch_state() as { status?: string } | null)?.status), { timeout: 15_000 }).toBe("showing");
  await meter.click();
  await expect(meter).toHaveAttribute("aria-pressed", "true");
  // The size, the format the server asked for, frames a second in and sent, and where any were dropped.
  const line = box.getByText(/^640×360 · VP8 · \d+ fps in, \d+ sent of 30 · [\d.]+ Mbit\/s · dropped a second: \d+ encoder, \d+ line, \d+ too soon$/);
  await expect(line).toHaveCount(1, { timeout: 10_000 });
  await expect.poll(async () => Number(/(\d+) sent of 30/.exec((await line.textContent()) ?? "")?.[1] ?? 0), { timeout: 10_000 }).toBeGreaterThan(20);
  expect(await page.evaluate((key) => localStorage.getItem(key), DETAILS_KEY)).toBe("shown");
  // The numbers stay here: nothing went to the server but the share and the watch.
  expect(asked).toEqual(["share", "watch"]);
  // Off again, the line goes.
  await meter.click();
  await expect(box.getByText(/ fps in, /)).toHaveCount(0);
  expect(await page.evaluate((key) => localStorage.getItem(key), DETAILS_KEY)).toBeNull();
});

test("a watched screen's details line says what arrives and what's shown, and the meter is kept for next time (#1028)", async ({ page }) => {
  await standIn(page);
  await page.goto("/tests/fixtures/screen-loop.html");
  await page.evaluate((server) => window.loop.feed(server, "s-sharer"), SERVER);
  await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
  await page.evaluate(() => window.loop.stage());
  const stage = page.getByRole("region", { name: "Somebody's screen" });
  await expect.poll(() => page.evaluate(() => (window.loop.watch_state() as { status?: string } | null)?.status), { timeout: 15_000 }).toBe("showing");
  const meter = stage.getByRole("button", { name: "Show the details" });
  await expect(meter).toHaveAttribute("aria-pressed", "false");
  await meter.click();
  const line = stage.getByText(/^640×360 · VP8 · \d+ fps in, \d+ shown · [\d.]+ Mbit\/s · gaps \d+, \d+, \d+ ms · dropped a second: \d+ here$/);
  await expect(line).toHaveCount(1, { timeout: 10_000 });
  // The fed share sends 30 a second: they arrive, and they're shown.
  await expect.poll(async () => Number(/(\d+) shown/.exec((await line.textContent()) ?? "")?.[1] ?? 0), { timeout: 10_000 }).toBeGreaterThan(20);
  // Another window follows it, off and back on.
  const other = await page.context().newPage();
  await standIn(other);
  await other.goto("/tests/fixtures/screen-loop.html");
  await other.evaluate((server) => window.loop.feed(server, "s-sharer"), SERVER);
  await other.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
  await other.evaluate(() => window.loop.stage());
  const otherMeter = other.getByRole("region", { name: "Somebody's screen" }).getByRole("button", { name: "Show the details" });
  await expect(otherMeter).toHaveAttribute("aria-pressed", "true");
  await meter.click();
  await expect(otherMeter).toHaveAttribute("aria-pressed", "false");
  await expect(line).toHaveCount(0);
  // Its picture first: it grows that page's canvas above the stage, and a
  // click while the stage moves down under it misses the button (#1069).
  await expect.poll(() => other.evaluate(() => (window.loop.watch_state() as { status?: string } | null)?.status), { timeout: 15_000 }).toBe("showing");
  await otherMeter.click();
  await expect(meter).toHaveAttribute("aria-pressed", "true");
  await expect(line).toHaveCount(1, { timeout: 10_000 });
  await other.close();
  // Kept on this computer: a page opened again starts with it on.
  await page.evaluate(() => window.loop.stop());
  await page.reload();
  await page.evaluate((server) => window.loop.feed(server, "s-sharer"), SERVER);
  await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
  await page.evaluate(() => window.loop.stage());
  await expect(stage.getByRole("button", { name: "Show the details" })).toHaveAttribute("aria-pressed", "true");
  await expect(stage.getByText(/ fps in, \d+ shown/)).toHaveCount(1, { timeout: 15_000 });
});

test("a watched screen's details line keeps naming the format when the server moves the watch to another share in it (#1028)", async ({ page }) => {
  const { moved } = await standIn(page);
  await page.goto("/tests/fixtures/screen-loop.html");
  await page.evaluate((server) => window.loop.feed(server, "s-sharer"), SERVER);
  await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
  await page.evaluate(() => window.loop.stage());
  const stage = page.getByRole("region", { name: "Somebody's screen" });
  // The picture first: it grows the page's canvas above the stage, and a
  // click while the stage moves down under it misses the button (#1069).
  await expect.poll(() => page.evaluate(() => (window.loop.watch_state() as { status?: string } | null)?.status), { timeout: 15_000 }).toBe("showing");
  const meter = stage.getByRole("button", { name: "Show the details" });
  await meter.click();
  await expect(meter).toHaveAttribute("aria-pressed", "true");
  const named = stage.getByText(/^640×360 · VP8 · \d+ fps in, /);
  await expect(named).toHaveCount(1, { timeout: 15_000 });
  // Moved to another share in VP8: the decoder stays, and the new count still names its format.
  moved("s-other");
  await expect.poll(() => page.evaluate(() => (window.loop.watch_state() as { target?: string } | null)?.target)).toBe("s-other");
  const counted = () => page.evaluate(() => (window.loop.measure() as { watch: { codec: string | null; counts: { received: number } } | null }).watch);
  await expect.poll(async () => (await counted())?.counts.received ?? 0, { timeout: 10_000 }).toBeGreaterThan(0);
  expect((await counted())?.codec).toBe("vp8");
  await page.waitForTimeout(2_500);
  await expect(named).toHaveCount(1);
});

test("a watched screen's details count a share's frames only once the server says it's showing that share (#1028)", async ({ page }) => {
  const { hold, held, release } = await standIn(page);
  await page.goto("/tests/fixtures/screen-loop.html");
  await page.evaluate((server) => window.loop.feed(server, "s-sharer"), SERVER);
  await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
  const received = () => page.evaluate(() => (window.loop.measure() as { watch: { counts: { received: number } } | null }).watch?.counts.received ?? 0);
  await expect.poll(received, { timeout: 15_000 }).toBeGreaterThan(0);
  // Switched to another share: the server hasn't said it's showing it, and the old share's frames still come.
  hold();
  await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-other"), SERVER);
  await expect.poll(() => page.evaluate(() => (window.loop.watch_state() as { target?: string } | null)?.target)).toBe("s-other");
  await expect.poll(held).toBe("s-other");
  await page.waitForTimeout(1_500);
  expect(await received()).toBe(0);
  release();
  await expect.poll(received, { timeout: 10_000 }).toBeGreaterThan(0);
});

test("a watched screen's details start over when the same person's share starts again, and forget the format when one can't be played (#1028)", async ({ page }) => {
  const { moved } = await standIn(page);
  await page.goto("/tests/fixtures/screen-loop.html");
  await page.evaluate((server) => window.loop.feed(server, "s-sharer"), SERVER);
  await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
  const counted = () => page.evaluate(() => (window.loop.measure() as { watch: { codec: string | null; counts: { received: number } } | null }).watch);
  await expect.poll(async () => (await counted())?.counts.received ?? 0, { timeout: 15_000 }).toBeGreaterThan(40);
  // Started again under the same name, with no ending between: counted from nothing.
  moved("s-sharer");
  await expect.poll(async () => (await counted())?.counts.received ?? 0).toBeLessThan(20);
  // Another share this computer can't play: no format named.
  moved("s-other", null);
  await expect.poll(() => page.evaluate(() => (window.loop.watch_state() as { status?: string } | null)?.status)).toBe("unplayable");
  expect((await counted())?.codec).toBeNull();
});

// A slide show runs in a window of its own, so PowerPoint's window, shared,
// comes out black (lib/screen/black.ts). Where the page shares for itself
// (Windows), it looks at a small copy once a second.
const WENT_BLACK = "Everyone watching saw a black screen. If you're showing slides, stop sharing, then share again and pick your whole screen, not the PowerPoint window: PowerPoint plays a slide show in a window of its own, so sharing only its window comes out black. If it's a game, switch the game to borderless or windowed in its settings: a game that takes over the whole screen can come out black too.";
const NOTICE = { title: "Everyone watching sees a black screen", body: "If you're showing slides, stop sharing and share your entire screen, not just the PowerPoint window. If it's a game, switch the game to borderless or windowed." };

const wentBlack = (page: Page) => page.evaluate(() => (window.loop.share_state() as { wentBlack?: boolean } | null)?.wentBlack ?? null);

test("a share that stays black is marked so until it stops, even once it's back, and a dark one isn't", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", "Playwright's WebKit can't read a screen the way the Linux app does");
  await standIn(page);
  await page.goto("/tests/fixtures/screen-loop.html");
  await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
  await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
  await expect.poll(() => colour(page).then((got) => near(got, [255, 0, 0, 255])), { timeout: 15_000 }).toBe(true);
  expect(await wentBlack(page)).toBe(false);
  // A dark slide, past the five seconds black would have had, isn't black.
  await page.evaluate(() => window.loop.paint("#101830"));
  await expect.poll(() => colour(page).then((got) => near(got, [16, 24, 48, 255])), { timeout: 15_000 }).toBe(true);
  await page.waitForTimeout(6_500);
  expect(await wentBlack(page)).toBe(false);
  // The slide show starts, and the window shared goes black.
  await page.evaluate(() => window.loop.paint("#000000"));
  await expect.poll(() => colour(page).then((got) => near(got, [0, 0, 0, 255])), { timeout: 15_000 }).toBe(true);
  await expect.poll(() => wentBlack(page), { timeout: 15_000 }).toBe(true);
  // Out of the slide show the window is back, and with it the box, where
  // it's still said: it went black while nobody here could see the box.
  await page.evaluate(() => window.loop.paint("#ff0000"));
  await expect.poll(() => colour(page).then((got) => near(got, [255, 0, 0, 255])), { timeout: 15_000 }).toBe(true);
  expect(await wentBlack(page)).toBe(true);
  // A new share starts with nothing said.
  await page.evaluate(() => window.loop.stop());
  await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
  expect(await wentBlack(page)).toBe(false);
});

test("a watcher's own slow line says so on its screen, for a while, and nobody else's", async ({ page }) => {
  const { behind } = await standIn(page);
  await page.goto("/tests/fixtures/screen-loop.html");
  await page.evaluate((server) => window.loop.feed(server, "s-jules"), SERVER);
  await page.evaluate((server) => window.loop.pane(server, "s-watcher"), SERVER);
  await page.evaluate(() => window.loop.voice(true));
  await page.evaluate(() => window.loop.pane_watch("s-jules"));
  await expect.poll(() => page.evaluate(() => window.loop.pane_state().status), { timeout: 15_000 }).toBe("showing");
  expect(await page.evaluate(() => window.loop.pane_state().behind)).toBe(false);
  // The server skipped this watcher forward: its line couldn't keep up.
  behind();
  await expect.poll(() => page.evaluate(() => window.loop.pane_state().behind)).toBe(true);
  // It caught up: six seconds later, with nothing more said, the note goes.
  await expect.poll(() => page.evaluate(() => window.loop.pane_state().behind), { timeout: 10_000 }).toBe(false);
  expect(await page.evaluate(() => window.loop.pane_state().status)).toBe("showing");
});

test("a line that goes silent without closing is taken as dropped, and the share and the screen come back by themselves", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", "Playwright's WebKit can't read a screen the way the Linux app does");
  const { asked, quiet } = await standIn(page);
  await page.goto("/tests/fixtures/screen-loop.html");
  await page.evaluate(() => window.loop.silence(1_500));
  await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
  await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
  await page.evaluate(() => window.loop.paint("#ff0000"));
  await expect.poll(() => colour(page).then((got) => near(got, [255, 0, 0, 255])), { timeout: 15_000 }).toBe(true);
  // The line dies without closing: nothing more from the server, not even
  // its alive, and nothing it's sent is answered. A still slide would look
  // the same, and nothing would ever say otherwise.
  quiet();
  await page.waitForTimeout(2_500);
  quiet(false);
  // Both took it as dropped and said hello again; the picture follows the screen.
  await expect.poll(() => asked.filter((op) => op === "share").length, { timeout: 15_000 }).toBe(2);
  await expect.poll(() => asked.filter((op) => op === "watch").length, { timeout: 15_000 }).toBe(2);
  await page.evaluate(() => window.loop.paint("#0000ff"));
  await expect.poll(() => colour(page).then((got) => near(got, [0, 0, 255, 255])), { timeout: 15_000 }).toBe(true);
  expect(await page.evaluate(() => (window.loop.share_state() as { status?: string } | null)?.status)).toBe("sharing");
});

// A watcher with no desktop shell plays a share's sound in the page (#736),
// as a phone does: the web engine's own Opus decoder, then Web Audio.
test("without the shell, a watcher plays a share's sound with the page's own decoder, and its button stops it", async ({ page }) => {
  const { hellos, sound } = await standIn(page);
  await page.goto("/tests/fixtures/screen-loop.html");
  const engine = await page.evaluate(async () => {
    if (typeof AudioEncoder !== "function" || typeof AudioDecoder !== "function") return false;
    const opus = { codec: "opus", sampleRate: 48_000, numberOfChannels: 2 };
    try {
      return (await AudioDecoder.isConfigSupported(opus)).supported === true && (await AudioEncoder.isConfigSupported(opus)).supported === true;
    } catch {
      return false;
    }
  });
  test.skip(!engine, "this engine has no WebCodecs Opus to make or play the sound with");
  // Jules shares with the computer's sound, made here as real Opus.
  await page.evaluate((server) => window.loop.feed(server, "s-jules", true), SERVER);
  await page.evaluate((server) => window.loop.pane(server, "s-watcher"), SERVER);
  await page.evaluate(() => window.loop.voice(true));
  await page.evaluate(() => window.loop.pane_watch("s-jules"));
  await expect.poll(() => page.evaluate(() => window.loop.pane_state().status), { timeout: 15_000 }).toBe("showing");
  expect(hellos.find((hello) => hello.op === "watch")).toMatchObject({ sound: true });
  expect(await page.evaluate(() => window.loop.pane_state().sound)).toEqual({ playable: true, on: true });
  await expect.poll(() => played(page), { timeout: 10_000 }).toBeGreaterThan(10);
  // The screen's speaker off: the server is told, nothing more comes, and nothing more plays.
  await page.evaluate(() => window.loop.pane_sound());
  await expect.poll(() => page.evaluate(() => window.loop.pane_state().sound)).toEqual({ playable: true, on: false });
  await expect.poll(() => sound.asked).toBe(false);
  await page.waitForTimeout(300);
  const stopped = await played(page);
  const passed = sound.out;
  await page.waitForTimeout(1_000);
  expect(await played(page)).toBe(stopped);
  expect(sound.out).toBe(passed);
  await page.evaluate(() => window.loop.watch_sound(true));
});

/** Which end sends the share: the shell, or the page where the shell can't reach the server. */
const sentBy = (page: Page) => page.evaluate(() => (window.loop.measure() as { share: { sentBy: string } | null }).share?.sentBy ?? null);

// The Linux app shares through its shell (T-1907, src-tauri/src/screen_shell.rs),
// played here by the test page (`?shell`): the shell's frames go out on the
// same screen socket, and a watcher plays them. Each engine says it's the
// Linux app's: Playwright's WebKit otherwise says it's Safari on a Mac.
// The Windows app (#1030): its shell shares where the graphics card's
// encoder works, once it has said so, and the page shares otherwise and after
// a share through the shell failed. Shares made by the shell (`?shell`) are
// told from the page's by `screen_share_start`, which only the shell is asked.
test.describe("through the Windows app's shell", () => {
  test.use({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36 Edg/141.0" });
  test.beforeEach(({ browserName }) => test.skip(browserName !== "chromium", "the Windows app's page is Chromium's (WebView2)"));

  const starts = (page: Page) => page.evaluate(() => window.loop.shell_asked().filter((command) => command === "screen_share_start").length);

  test("on Windows the page shares until the shell has said it can, then the shell does, with the card's H.264", async ({ page }) => {
    const { offered } = await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell&formats=avc1");
    // Not asked yet: Share goes through the page, and asks the shell.
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
    await expect.poll(() => page.evaluate(() => window.loop.share_state())).not.toBeNull();
    expect(await starts(page)).toBe(0);
    await page.evaluate(() => window.loop.stop());
    await expect.poll(() => page.evaluate(() => window.loop.shell_shares())).toBe(true);
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
    expect(await starts(page)).toBe(1);
    await expect.poll(() => offered.length).toBe(2);
    expect(offered[1]).toEqual(["avc1"]);
    expect(await page.evaluate(() => window.loop.share_stopped())).toBeNull();
  });

  for (const refused of ["no-encoder", "no-screen"]) {
    test(`on Windows a share the shell refuses (${refused}) says to press Share again, and the next is the page's`, async ({ page }) => {
      await standIn(page);
      await page.goto("/tests/fixtures/screen-loop.html?shell&formats=avc1");
      await expect.poll(() => page.evaluate(() => window.loop.shell_shares())).toBe(true);
      // A closed picker isn't a failure: it says nothing, and the shell stays.
      await page.evaluate(() => window.loop.shell("declined"));
      await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
      expect(await page.evaluate(() => window.loop.share_stopped())).toBeNull();
      expect(await page.evaluate(() => window.loop.shell_shares())).toBe(true);
      await page.evaluate((mode) => window.loop.shell(mode), refused);
      await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
      expect(await page.evaluate(() => window.loop.share_stopped())).toBe("shell-failed");
      expect(await page.evaluate(() => window.loop.share_state())).toBeNull();
      expect(await starts(page)).toBe(2);
      // The next press: the page's own picker, and the shell isn't asked.
      await page.evaluate(() => window.loop.shell("ok"));
      await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
      await expect.poll(() => page.evaluate(() => window.loop.share_state())).not.toBeNull();
      expect(await starts(page)).toBe(2);
    });
  }

  test("on Windows the shell sends the share on its own socket, and the page says it's sharing once the server wants it (#1030)", async ({ page }) => {
    const { asked } = await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell&formats=avc1");
    await expect.poll(() => page.evaluate(() => window.loop.shell_shares())).toBe(true);
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
    await expect.poll(() => page.evaluate(() => window.loop.shell_asked())).toContain("screen_share_send");
    await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
    await page.evaluate(() => window.loop.paint("#00ff00"));
    await expect.poll(() => colour(page).then((got) => near(got, [0, 255, 0, 255])), { timeout: 15_000 }).toBe(true);
    await expect.poll(() => page.evaluate(() => window.loop.share_state())).toMatchObject({ status: "sharing" });
    // One share socket, the shell's: the page never opened its own.
    expect(asked.filter((op) => op === "share")).toHaveLength(1);
    expect(await page.evaluate(() => window.loop.shell_sent())).toBeGreaterThan(0);
    expect(await sentBy(page)).toBe("shell");
    // The shell's counts are the details line's.
    await expect.poll(() => page.evaluate(() => (window.loop.measure() as { share: { counts: { captured: number } } }).share.counts.captured)).toBeGreaterThan(0);
    await page.evaluate(() => window.loop.stop());
    expect(await page.evaluate(() => window.loop.share_stopped())).toBeNull();
  });

  test("on Windows a shell that can't reach the server hands the share to the page, which sends it (#1030)", async ({ page }) => {
    const { asked } = await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell&formats=avc1");
    await expect.poll(() => page.evaluate(() => window.loop.shell_shares())).toBe(true);
    await page.evaluate(() => window.loop.shell("unreachable"));
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
    await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
    await page.evaluate(() => window.loop.paint("#0000ff"));
    await expect.poll(() => colour(page).then((got) => near(got, [0, 0, 255, 255])), { timeout: 15_000 }).toBe(true);
    expect(await page.evaluate(() => window.loop.shell_asked())).toContain("screen_share_send");
    expect(asked.filter((op) => op === "share")).toHaveLength(1);
    expect(await page.evaluate(() => window.loop.shell_sent())).toBe(0);
    expect(await sentBy(page)).toBe("page");
    expect(await page.evaluate(() => window.loop.share_stopped())).toBeNull();
    // The shell still shares the next time: only its socket couldn't go.
    expect(await page.evaluate(() => window.loop.shell_shares())).toBe(true);
  });

  test("on Windows the shell's socket ending says why, as the page's own did (#1030)", async ({ page }) => {
    const { restart } = await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell&formats=avc1");
    await expect.poll(() => page.evaluate(() => window.loop.shell_shares())).toBe(true);
    for (const [said, why] of [
      [{ op: "closed", code: 4003, after_drop: false }, "room-full"],
      // Back after a drop to a server that has forgotten the seat: the connection went.
      [{ op: "closed", code: 4002, after_drop: true }, "dropped"],
      [{ op: "closed", code: 4002, after_drop: false }, "not-in-voice"],
      // Another socket took the share over: nothing to say.
      [{ op: "closed", code: 4006, after_drop: false }, null],
    ] as const) {
      await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
      await expect.poll(() => page.evaluate(() => window.loop.shell_asked().filter((command) => command === "screen_share_send").length)).toBeGreaterThan(0);
      await page.evaluate((message) => window.loop.shell_says(message), said);
      await expect.poll(() => page.evaluate(() => window.loop.share_state())).toBeNull();
      expect(await page.evaluate(() => window.loop.share_stopped())).toBe(why);
    }
    // The server going away closes the shell's socket: its code reaches the page.
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
    await expect.poll(() => page.evaluate(() => window.loop.share_state())).toMatchObject({ status: "sharing" });
    await restart();
    await expect.poll(() => page.evaluate(() => window.loop.share_stopped())).toBe("dropped");
  });

  test("on Windows the shell asks for a fresh token to come back after a drop, and the page hands one over (#1030)", async ({ page }) => {
    await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell&formats=avc1");
    await expect.poll(() => page.evaluate(() => window.loop.shell_shares())).toBe(true);
    await page.evaluate((server) => window.loop.share(server, "token-for-the-shell", "s-sharer", 30), SERVER);
    await expect.poll(() => page.evaluate(() => window.loop.shell_asked())).toContain("screen_share_send");
    await page.evaluate(() => window.loop.shell_says({ op: "token" }));
    await expect.poll(() => page.evaluate(() => window.loop.shell_tokens())).toEqual(["token-for-the-shell"]);
  });

  test("on Windows with the switch on, the shell captures the sound for the share it sends, and the page captures none (#1030)", async ({ page }) => {
    const { hellos, sound } = await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell&formats=avc1");
    await expect.poll(() => page.evaluate(() => window.loop.shell_shares())).toBe(true);
    await page.evaluate((server) => window.loop.share(server, "token", "s-jules", 30, true), SERVER);
    await expect.poll(() => hellos[0]).toMatchObject({ op: "share", sound: true });
    await expect.poll(() => page.evaluate(() => window.loop.share_state())).toMatchObject({ sound: "on" });
    await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-jules"), SERVER);
    await expect.poll(() => sound.out, { timeout: 10_000 }).toBeGreaterThan(10);
    expect(await page.evaluate(() => window.loop.shell_asked())).not.toContain("screen_sound_start");
    // It stopped by itself: the picture goes on, and the box says so.
    await page.evaluate(() => window.loop.shell_says({ op: "sound-ended" }));
    await expect.poll(() => page.evaluate(() => window.loop.share_state())).toMatchObject({ sound: "failed", status: "sharing" });
  });

  test("on Windows the computer's sound stopping while the shell dials stays said, though the answer says it started (#1030)", async ({ page }) => {
    const { hellos } = await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell&formats=avc1");
    await expect.poll(() => page.evaluate(() => window.loop.shell_shares())).toBe(true);
    await page.evaluate(() => window.loop.shell("sound-ends"));
    await page.evaluate((server) => window.loop.share(server, "token", "s-jules", 30, true), SERVER);
    await expect.poll(() => hellos[0]).toMatchObject({ op: "share" });
    await expect.poll(() => page.evaluate(() => window.loop.share_state())).toMatchObject({ sound: "failed" });
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.loop.share_state())).toMatchObject({ sound: "failed" });
  });

  test("on Windows a share nobody watches yet keeps going, though the shell encodes nothing until somebody does (#1030)", async ({ page }) => {
    test.setTimeout(60_000);
    await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell&formats=avc1");
    await expect.poll(() => page.evaluate(() => window.loop.shell_shares())).toBe(true);
    await page.evaluate(() => window.loop.shell("quiet"));
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
    await expect.poll(() => page.evaluate(() => window.loop.shell_asked())).toContain("screen_share_send");
    // Past the 8 s a share waits for its first picture: the shell's looks
    // say the picture's coming, though no frame is made.
    await page.waitForTimeout(9_500);
    expect(await page.evaluate(() => window.loop.share_stopped())).toBeNull();
    expect(await page.evaluate(() => window.loop.shell_sent())).toBe(0);
    await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
    await page.evaluate(() => window.loop.paint("#00ff00"));
    await expect.poll(() => colour(page).then((got) => near(got, [0, 255, 0, 255])), { timeout: 15_000 }).toBe(true);
    expect(await sentBy(page)).toBe("shell");
  });

  test("on Windows a server that never answers the shell hands the share to the page, which sends it (#1030)", async ({ page }) => {
    test.setTimeout(60_000);
    const { asked } = await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell&formats=avc1");
    await expect.poll(() => page.evaluate(() => window.loop.shell_shares())).toBe(true);
    await page.evaluate(() => window.loop.shell("hangs"));
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
    // The shell's dial waits 10 s, past the 8 s for a first picture.
    await page.waitForTimeout(9_000);
    expect(await page.evaluate(() => window.loop.share_stopped())).toBeNull();
    await expect.poll(() => asked.filter((op) => op === "share").length, { timeout: 10_000 }).toBe(1);
    await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
    await page.evaluate(() => window.loop.paint("#0000ff"));
    await expect.poll(() => colour(page).then((got) => near(got, [0, 0, 255, 255])), { timeout: 15_000 }).toBe(true);
    expect(await sentBy(page)).toBe("page");
    expect(await page.evaluate(() => window.loop.share_stopped())).toBeNull();
  });

  test("on Windows a shell that can't reach the server leaves the sound to the page too (#1030)", async ({ page }) => {
    const { hellos } = await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell&formats=avc1");
    await expect.poll(() => page.evaluate(() => window.loop.shell_shares())).toBe(true);
    await page.evaluate(() => window.loop.shell("unreachable"));
    await page.evaluate((server) => window.loop.share(server, "token", "s-jules", 30, true), SERVER);
    await expect.poll(() => hellos[0]).toMatchObject({ op: "share", sound: true });
    expect(await page.evaluate(() => window.loop.shell_asked())).toContain("screen_sound_start");
    expect(await page.evaluate(() => window.loop.share_state())).toMatchObject({ sound: "on" });
  });

  test("on Windows a share through the shell that fails partway stops, and the next is the page's", async ({ page }) => {
    await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell&formats=avc1");
    await expect.poll(() => page.evaluate(() => window.loop.shell_shares())).toBe(true);
    await page.evaluate(() => window.loop.shell("fails"));
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
    expect(await starts(page)).toBe(1);
    await expect.poll(() => page.evaluate(() => window.loop.share_stopped()), { timeout: 10_000 }).toBe("no-frames");
    expect(await page.evaluate(() => window.loop.shell_shares())).toBe(false);
    await page.evaluate(() => window.loop.shell("ok"));
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
    await expect.poll(() => page.evaluate(() => window.loop.share_state())).not.toBeNull();
    expect(await starts(page)).toBe(1);
  });

  test("on Windows a share through the shell whose AV1 alone fails partway stops, and the next is the shell's again (#1032)", async ({ page }) => {
    await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell&formats=av1,avc1");
    await expect.poll(() => page.evaluate(() => window.loop.shell_shares())).toBe(true);
    await page.evaluate(() => window.loop.shell("av1-fails"));
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
    expect(await starts(page)).toBe(1);
    await expect.poll(() => page.evaluate(() => window.loop.share_stopped()), { timeout: 10_000 }).toBe("no-frames");
    // Asked again, the shell says it still shares: AV1 alone was given up.
    const asked = () => page.evaluate(() => window.loop.shell_asked().filter((command) => command === "screen_share_available").length);
    await expect.poll(asked).toBe(2);
    expect(await page.evaluate(() => window.loop.shell_shares())).toBe(true);
    await page.evaluate(() => window.loop.shell("ok"));
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
    await expect.poll(() => page.evaluate(() => window.loop.share_state())).not.toBeNull();
    expect(await starts(page)).toBe(2);
  });
});

// The Mac app (#1062): its shell shares once it has said it can (macOS 14
// and an encoder that works), and sends the share itself as the Windows
// app's does. There's no page to share from instead: a share the shell
// refuses says why, and the next press asks the shell again.
test.describe("through the Mac app's shell", () => {
  test.use({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)" });
  test.beforeEach(({ browserName }) => test.skip(browserName !== "webkit", "the Mac app's page is WebKit's (WKWebView)"));

  const starts = (page: Page) => page.evaluate(() => window.loop.shell_asked().filter((command) => command === "screen_share_start").length);

  test("on a Mac the shell shares and sends it on its own socket, with H.264 (#1062)", async ({ page }) => {
    const { asked, offered } = await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell&formats=avc1");
    await expect.poll(() => page.evaluate(() => window.loop.shell_shares())).toBe(true);
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
    expect(await starts(page)).toBe(1);
    await expect.poll(() => page.evaluate(() => window.loop.shell_asked())).toContain("screen_share_send");
    await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
    await page.evaluate(() => window.loop.paint("#00ff00"));
    await expect.poll(() => colour(page).then((got) => near(got, [0, 255, 0, 255])), { timeout: 15_000 }).toBe(true);
    await expect.poll(() => page.evaluate(() => window.loop.share_state())).toMatchObject({ status: "sharing" });
    expect(offered[0]).toEqual(["avc1"]);
    // One share socket, the shell's: the page never opened its own.
    expect(asked.filter((op) => op === "share")).toHaveLength(1);
    expect(await page.evaluate(() => window.loop.shell_sent())).toBeGreaterThan(0);
    await page.evaluate(() => window.loop.stop());
    expect(await page.evaluate(() => window.loop.share_stopped())).toBeNull();
  });

  for (const refused of ["no-encoder", "no-screen"] as const) {
    test(`on a Mac a share the shell refuses (${refused}) says why, and the next press asks the shell again (#1062)`, async ({ page }) => {
      await standIn(page);
      await page.goto("/tests/fixtures/screen-loop.html?shell&formats=avc1");
      await expect.poll(() => page.evaluate(() => window.loop.shell_shares())).toBe(true);
      // A closed picker isn't a failure: it says nothing.
      await page.evaluate(() => window.loop.shell("declined"));
      await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
      expect(await page.evaluate(() => window.loop.share_stopped())).toBeNull();
      await page.evaluate((mode) => window.loop.shell(mode), refused);
      await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
      expect(await page.evaluate(() => window.loop.share_stopped())).toBe(refused);
      expect(await page.evaluate(() => window.loop.share_state())).toBeNull();
      expect(await page.evaluate(() => window.loop.shell_shares())).toBe(true);
      // The next press is the shell's again.
      await page.evaluate(() => window.loop.shell("ok"));
      await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
      expect(await starts(page)).toBe(3);
      await expect.poll(() => page.evaluate(() => window.loop.shell_asked())).toContain("screen_share_send");
    });
  }
});

test.describe("through the Linux app's shell", () => {
  test.use({ userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15" });

  test("on Linux a screen shared through the shell plays on a watcher, and follows what the screen shows", async ({ page }) => {
    const { asked } = await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell");
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 60), SERVER);
    await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
    await page.evaluate(() => window.loop.paint("#ff0000"));
    await expect.poll(() => colour(page).then((got) => near(got, [255, 0, 0, 255])), { timeout: 15_000 }).toBe(true);
    await page.evaluate(() => window.loop.paint("#0000ff"));
    await expect.poll(() => colour(page).then((got) => near(got, [0, 0, 255, 255])), { timeout: 15_000 }).toBe(true);
    expect(asked).toEqual(["share", "watch"]);
    // The page never asked its engine for the screen; the shell was asked,
    // and sends it on its own socket, the only one there is (#1056).
    const told = await page.evaluate(() => window.loop.shell_asked());
    expect(told.slice(0, 1)).toEqual(["screen_share_start"]);
    expect(told).toContain("screen_share_send");
    expect(await page.evaluate(() => window.loop.shell_sent())).toBeGreaterThan(0);
    expect(await sentBy(page)).toBe("shell");
    await page.evaluate(() => window.loop.stop());
    expect(await page.evaluate(() => window.loop.shell_asked())).toContain("screen_share_stop");
    expect(await page.evaluate(() => window.loop.share_state())).toBeNull();
  });

  test("on Linux a shell that can't reach the server hands the share to the page, which sends it and passes on what's asked (#1056)", async ({ page }) => {
    const { asked } = await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell");
    await page.evaluate(() => window.loop.shell("unreachable"));
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 60), SERVER);
    await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
    await page.evaluate(() => window.loop.paint("#ff0000"));
    await expect.poll(() => colour(page).then((got) => near(got, [255, 0, 0, 255])), { timeout: 15_000 }).toBe(true);
    expect(asked.filter((op) => op === "share")).toHaveLength(1);
    expect(await page.evaluate(() => window.loop.shell_sent())).toBe(0);
    expect(await sentBy(page)).toBe("page");
    // A key frame when somebody started watching, asked of the shell.
    expect(await page.evaluate(() => window.loop.shell_asked())).toContain("screen_share_keyframe");
  });

  test("on Linux a share nobody watches yet keeps going, though the shell encodes nothing until somebody does (#733)", async ({ page }) => {
    test.setTimeout(60_000);
    await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell");
    await page.evaluate(() => window.loop.shell("quiet"));
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 60), SERVER);
    await page.waitForTimeout(9_500);
    expect(await page.evaluate(() => window.loop.share_stopped())).toBeNull();
    expect(await page.evaluate(() => window.loop.share_state())).not.toBeNull();
    await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
    await page.evaluate(() => window.loop.paint("#ff0000"));
    await expect.poll(() => colour(page).then((got) => near(got, [255, 0, 0, 255])), { timeout: 15_000 }).toBe(true);
  });

  test("through the shell, Original size goes to the shell as the option, and says 60 fps in its hello (#1031)", async ({ page }) => {
    const { hellos } = await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell&big&formats=avc1,vp8");
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", "original", false, true), SERVER);
    await expect.poll(() => hellos.filter((hello) => hello.op === "share").length).toBe(1);
    expect(hellos[0]).toMatchObject({ op: "share", fps: 60 });
    expect(await page.evaluate(() => window.loop.shell_quality())).toEqual({ quality: "original", newer: true });
    await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
    await page.evaluate(() => window.loop.paint("#00ff00"));
    await expect.poll(() => colour(page).then((got) => near(got, [0, 255, 0, 255])), { timeout: 15_000 }).toBe(true);
  });

  test("through the shell, a server from before gets High as it was (#1031)", async ({ page }) => {
    const { hellos } = await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell");
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 60), SERVER);
    await expect.poll(() => hellos.filter((hello) => hello.op === "share").length).toBe(1);
    expect(hellos[0]).toMatchObject({ op: "share", fps: 60 });
    expect(await page.evaluate(() => window.loop.shell_quality())).toEqual({ quality: "high", newer: false });
  });

  test("where the shell has WebKit draw without the GPU, Watch says this device can't play, and no decoder is built (#729)", async ({ page }) => {
    const { asked } = await standIn(page);
    // In the real app, building one there aborts the whole page.
    await page.addInitScript(() => {
      const built: string[] = [];
      Reflect.set(window, "decodersBuilt", built);
      const Real = window.VideoDecoder;
      const Counted = function (this: unknown, init: VideoDecoderInit) {
        built.push("new");
        return new Real(init);
      };
      Object.assign(Counted, {
        isConfigSupported: (config: VideoDecoderConfig) => {
          built.push(`asked ${config.codec}`);
          return Real.isConfigSupported(config);
        },
      });
      Reflect.set(window, "VideoDecoder", Counted);
    });
    await page.goto("/tests/fixtures/screen-loop.html?shell&cpu");
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
    await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
    await expect.poll(() => page.evaluate(() => (window.loop.watch_state() as { status?: string } | null)?.status)).toBe("unplayable");
    expect(await page.evaluate(() => Reflect.get(window, "decodersBuilt"))).toEqual([]);
    expect(await page.evaluate(() => window.loop.shell_asked())).toContain("screen_watch_available");
    // Nothing is asked of the server for a screen it can't play.
    expect(asked).toEqual(["share"]);
  });

  test("through the shell with the page sending, the hello offers what the shell makes, H.264 first, and the watchers' want reaches it (#733)", async ({ page }) => {
    const { offered } = await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell&formats=avc1,vp8");
    await page.evaluate(() => window.loop.shell("unreachable"));
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 60), SERVER);
    await expect.poll(() => offered.length).toBe(1);
    expect(offered).toEqual([["avc1", "vp8"]]);
    // Nobody watching yet: the server wants nothing, and the shell encodes nothing.
    await expect.poll(() => page.evaluate(() => window.loop.shell_asked())).toContain("want ");
    // A watcher who plays VP8: the shell encodes it, and the picture plays.
    await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
    await expect.poll(() => page.evaluate(() => window.loop.shell_asked())).toContain("want vp8");
    await page.evaluate(() => window.loop.paint("#ff0000"));
    await expect.poll(() => colour(page).then((got) => near(got, [255, 0, 0, 255])), { timeout: 15_000 }).toBe(true);
  });

  test("through the shell, a shell that says nothing it makes is a VP8 share, as before (#733)", async ({ page }) => {
    const { offered } = await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell");
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
    await expect.poll(() => offered.length).toBe(1);
    expect(offered).toEqual([["vp8"]]);
  });

  test("through the shell, a closed picker says nothing, and one with nothing to encode says so", async ({ page }) => {
    await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell");
    await page.evaluate(() => window.loop.shell("declined"));
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
    expect(await page.evaluate(() => window.loop.share_stopped())).toBeNull();
    expect(await page.evaluate(() => window.loop.share_state())).toBeNull();
    await page.evaluate(() => window.loop.shell("no-encoder"));
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
    expect(await page.evaluate(() => window.loop.share_stopped())).toBe("no-encoder");
    expect(await page.evaluate(() => window.loop.share_state())).toBeNull();
  });

  test("a share through the shell that loses the screen stops and says it couldn't read it", async ({ page }) => {
    await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell");
    await page.evaluate(() => window.loop.shell("fails"));
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
    await expect.poll(() => page.evaluate(() => window.loop.share_stopped()), { timeout: 10_000 }).toBe("no-frames");
    expect(await page.evaluate(() => window.loop.share_state())).toBeNull();
    expect(await page.evaluate(() => window.loop.shell_asked())).toContain("screen_share_stop");
  });

  test("through the shell, a share gone black says so under it, and once on the desktop", async ({ page }) => {
    await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell");
    await page.evaluate((server) => window.loop.pane(server, "s-me", true), SERVER);
    await page.evaluate(() => window.loop.voice(false));
    await page.evaluate((server) => window.loop.share(server, "token", "s-me", 30), SERVER);
    await expect(page.getByRole("group", { name: "Your screen" })).toBeVisible();
    await page.evaluate(() => window.loop.paint("#000000"));
    await expect(page.getByRole("alert")).toHaveText(WENT_BLACK, { timeout: 15_000 });
    await expect.poll(() => page.evaluate(() => window.loop.notices())).toEqual([{ ...NOTICE, open: null }]);
    // Said once a share, however long it stays black.
    await page.waitForTimeout(2_500);
    expect(await page.evaluate(() => window.loop.notices())).toHaveLength(1);
  });

  test("through the shell, a share from a conversation's own window gone black asks the list window for the notice", async ({ page }) => {
    await standIn(page);
    // Only the list window may raise a notice (show_notification is the owner's).
    await page.goto("/tests/fixtures/screen-loop.html?shell&label=chat-general");
    await page.evaluate((server) => window.loop.pane(server, "s-me", true), SERVER);
    await page.evaluate(() => window.loop.voice(false));
    await page.evaluate((server) => window.loop.share(server, "token", "s-me", 30), SERVER);
    await page.evaluate(() => window.loop.paint("#000000"));
    await expect(page.getByRole("alert")).toHaveText(WENT_BLACK, { timeout: 15_000 });
    await expect.poll(() => page.evaluate(() => window.loop.shell_asked().filter((asked) => asked === "emit_to next:screen-black"))).toHaveLength(1);
    expect(await page.evaluate(() => window.loop.notices())).toEqual([]);
  });

  test("through the shell, your share's copy shows the shell's pictures, and hidden the shell stops making them", async ({ page }) => {
    await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell");
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
    await page.evaluate(() => window.loop.box());
    const box = page.getByRole("group", { name: "Your screen" });
    const picture = box.locator("img");
    // A picture shown: decoded, whatever comes after it. The stand-in sends
    // one a frame, and while the next one loads `complete` reads false over
    // the one still shown, so it isn't read once (#843).
    await expect.poll(() => picture.evaluate((image: HTMLImageElement) => image.src.startsWith("blob:") && image.naturalWidth > 0), { timeout: 10_000 }).toBe(true);
    await box.getByRole("button", { name: "Show the preview" }).click();
    await expect(picture).toHaveCount(0);
    expect(await page.evaluate(() => window.loop.shell_asked())).toContain("screen_share_preview");
  });

  test("a share from a popped-out conversation has its box there: the shell's copy, who's watching, and Stop", async ({ page }) => {
    await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell");
    // A popped-out #general, you and Jules in its voice, and you share from it.
    await page.evaluate((server) => window.loop.pane(server, "s-me", true), SERVER);
    await page.evaluate(() => window.loop.voice(false));
    await page.evaluate((server) => window.loop.share(server, "token", "s-me", 30), SERVER);
    const box = page.getByRole("group", { name: "Your screen" });
    await expect.poll(() => box.locator("img").getAttribute("src"), { timeout: 10_000 }).toMatch(/^blob:/);
    await expect(box.getByRole("status")).toHaveText("Nobody's watching yet");
    await page.evaluate(() => window.loop.voice(false, "s-me"));
    await expect(box.getByRole("status")).toHaveText("Jules is watching");
    // The eye stops the shell making the copy, as in the voice bar.
    await box.getByRole("button", { name: "Show the preview" }).click();
    await expect(box.locator("img")).toHaveCount(0);
    expect(await page.evaluate(() => window.loop.shell_asked())).toContain("screen_share_preview");
    await box.getByRole("button", { name: "Stop" }).click();
    await expect(box).toHaveCount(0);
    expect(await page.evaluate(() => window.loop.shell_asked())).toContain("screen_share_stop");
  });

  test("beside the list, a conversation leaves your share's box to the voice bar", async ({ page }) => {
    await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell");
    await page.evaluate((server) => window.loop.pane(server, "s-me", false), SERVER);
    await page.evaluate(() => window.loop.voice(false));
    await page.evaluate((server) => window.loop.share(server, "token", "s-me", 30), SERVER);
    await expect.poll(() => page.evaluate(() => (window.loop.share_state() as { status?: string } | null)?.status)).toBe("sharing");
    await expect(page.getByRole("group", { name: "Your screen" })).toHaveCount(0);
  });

  test("a share from a popped-out conversation that loses the screen says why there", async ({ page }) => {
    await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell");
    await page.evaluate((server) => window.loop.pane(server, "s-me", true), SERVER);
    await page.evaluate(() => window.loop.voice(false));
    await page.evaluate(() => window.loop.shell("fails"));
    await page.evaluate((server) => window.loop.share(server, "token", "s-me", 30), SERVER);
    await expect(page.getByRole("status", { name: "Why sharing stopped" })).toHaveText("Linger couldn't read the screen you picked, so sharing stopped.", { timeout: 10_000 });
    await expect(page.getByRole("group", { name: "Your screen" })).toHaveCount(0);
  });

  // The computer's sound in a share (#736). The stand-in shell captures it as
  // a desktop's does; which one it is makes no difference to the page.
  test("with the switch off, a share sends no sound, says none, and the shell captures none", async ({ page }) => {
    const { hellos, sound } = await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell");
    await page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
    await page.evaluate((server) => window.loop.watch(server, "token", "s-watcher", "s-sharer"), SERVER);
    await page.evaluate(() => window.loop.paint("#ff0000"));
    await expect.poll(() => colour(page).then((got) => near(got, [255, 0, 0, 255])), { timeout: 15_000 }).toBe(true);
    await page.waitForTimeout(1_000);
    // The share's hello is as it was before sound; the watcher still asks,
    // and is told there's none.
    expect(Object.keys(hellos.find((hello) => hello.op === "share") ?? {}).sort()).toEqual(["encode", "fps", "op", "session_id", "token"]);
    expect(hellos.find((hello) => hello.op === "watch")).toMatchObject({ sound: true });
    expect(sound.in).toBe(0);
    expect(await page.evaluate(() => window.loop.shell_asked())).not.toContain("screen_sound_start");
    expect(await played(page)).toBe(0);
    expect(await page.evaluate(() => window.loop.watch_state())).not.toHaveProperty("sound");
  });

  test("with the switch on and the page sending, the computer's sound reaches the watcher's shell, and the watcher's sound button stops it", async ({ page }) => {
    const { asked, hellos, sound } = await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell");
    await page.evaluate(() => window.loop.shell("unreachable"));
    await page.evaluate((server) => window.loop.share(server, "token", "s-jules", 30, true), SERVER);
    await expect.poll(() => hellos[0]).toMatchObject({ op: "share", sound: true });
    expect(await page.evaluate(() => window.loop.share_state())).toMatchObject({ sound: "on" });
    // Nobody watching yet: the shell captures, and nothing goes out.
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.loop.shell_asked())).toContain("screen_sound_start");
    expect(sound.in).toBe(0);
    // You watch it from the room's screen, its sound on, as it starts.
    await page.evaluate((server) => window.loop.pane(server, "s-watcher"), SERVER);
    await page.evaluate(() => window.loop.voice(true));
    await page.evaluate(() => window.loop.pane_watch("s-jules"));
    await expect.poll(() => page.evaluate(() => window.loop.pane_state().status), { timeout: 15_000 }).toBe("showing");
    expect(await page.evaluate(() => window.loop.pane_state().sound)).toEqual({ playable: true, on: true });
    await expect.poll(() => sound.out, { timeout: 10_000 }).toBeGreaterThan(10);
    await expect.poll(() => played(page), { timeout: 10_000 }).toBeGreaterThan(10);
    // Its speaker off: the server is told, the share stops sending, the shell lets go.
    await page.evaluate(() => window.loop.pane_sound());
    await expect.poll(() => asked.includes("sound")).toBe(true);
    expect(await page.evaluate(() => window.loop.shell_asked())).toContain("screen_sound_end");
    await page.waitForTimeout(300);
    const [sent, heard] = [sound.in, await played(page)];
    await page.waitForTimeout(1_000);
    expect(sound.in).toBe(sent);
    expect(await played(page)).toBe(heard);
    // And on again: it comes back.
    await page.evaluate(() => window.loop.pane_sound());
    await expect.poll(() => played(page), { timeout: 10_000 }).toBeGreaterThan(heard + 10);
    // Stop ends the capture.
    await page.evaluate(() => window.loop.stop());
    expect(await page.evaluate(() => window.loop.shell_asked())).toContain("screen_sound_stop");
  });

  test("Stop while the shell's picker is open shares nothing when it answers", async ({ page }) => {
    await standIn(page);
    await page.goto("/tests/fixtures/screen-loop.html?shell");
    await page.evaluate(() => window.loop.shell("waits"));
    const sharing = page.evaluate((server) => window.loop.share(server, "token", "s-sharer", 30), SERVER);
    await expect.poll(() => page.evaluate(() => (window.loop.share_state() as { status?: string } | null)?.status)).toBe("picking");
    await page.evaluate(() => window.loop.stop());
    expect(await page.evaluate(() => window.loop.share_state())).toBeNull();
    await page.evaluate(() => window.loop.pick());
    await sharing;
    expect(await page.evaluate(() => window.loop.share_state())).toBeNull();
    // The share it picked was stopped at once.
    expect((await page.evaluate(() => window.loop.shell_asked())).at(-1)).toBe("screen_share_stop");
  });
});
