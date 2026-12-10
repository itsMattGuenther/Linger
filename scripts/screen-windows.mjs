#!/usr/bin/env node
// Sharing from Windows, measured (#1028): today's Windows path, the engine's
// own picker and WebCodecs on the page's main thread (`lib/screen/share.ts`),
// shares the whole screen while a window of its own draws a busy picture
// every frame, the way a game would. One share runs throughout, with the
// sharing window in front, then covered by the picture's window, then
// minimized, and for each it prints the frames a second that came from the
// screen and went out, the gaps between them, and where frames were dropped.
// It doesn't pass or fail on them: the machine decides how fast it can go,
// so covered and minimized are read against in front.
//
//   node scripts/screen-windows.mjs
//
// The browser is Microsoft Edge where it's installed, the closest thing to
// the app's own web view (WebView2 is Edge's engine), and Playwright's
// Chromium otherwise; LINGER_MEASURE_BROWSER names another. The frames go to
// a stand-in for the server's screen socket on this computer
// (`screen-measure.mjs`), which counts what arrives. LINGER_MEASURE_SECONDS
// (15) is how long each case is measured.
//
// The browser is driven without Playwright: a page Playwright drives always
// counts as visible, so a covered window would never be.
//
// With LINGER_MEASURE_APP set to an installed Linger app (its .exe), the
// app's own web view shares instead: the app opens with WebView2's
// debugging port on, its page is reloaded with its content rules set aside,
// and this test page's code is loaded into it from Vite. The busy picture is
// still an Edge window, and the app's window is placed, covered and
// minimized through Windows itself, since it isn't a browser window. The
// app's own code doesn't matter here (the share is this checkout's
// `share.ts`), only its window and web view, so a released app will do.
//
// Off Windows, or with LINGER_MEASURE_SOURCE=worker, there's no real screen
// to share (a headless Chromium has none): the picture is drawn in a worker
// in the sharing page instead, and covered and minimized are both the page
// hidden, which tries the script out anywhere.

import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus } from "node:os";
import { join, resolve } from "node:path";
import { debugTarget, gapsOf, ownChromium, printTable, ratesOf, standInScreen } from "./screen-measure.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const CLIENT = join(ROOT, "client");
const require = createRequire(join(CLIENT, "package.json"));
const { chromium } = require("@playwright/test");

const PAGES = Number(process.env.LINGER_MEASURE_PORT ?? 18_531);
const SCREEN = PAGES + 1;
const DEBUG = PAGES + 2;
const SECONDS = Number(process.env.LINGER_MEASURE_SECONDS ?? 15);
const SOURCE = process.env.LINGER_MEASURE_SOURCE ?? (process.platform === "win32" ? "screen" : "worker");
const APP = process.env.LINGER_MEASURE_APP || null;
// The picker answers by itself with the whole screen.
const CAPTURE = ["--auto-select-desktop-capture-source=Entire screen", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const children = [];
/** End a program this started. On Windows a shell's program outlives the shell, so the whole tree goes. */
function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else child.kill();
}
process.on("exit", () => {
  for (const child of children) stop(child);
});
process.on("SIGINT", () => process.exit(130));

function browserPath() {
  if (process.env.LINGER_MEASURE_BROWSER) return { path: process.env.LINGER_MEASURE_BROWSER, name: process.env.LINGER_MEASURE_BROWSER };
  if (process.platform === "win32") {
    for (const path of ["C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"]) {
      if (existsSync(path)) return { path, name: "Microsoft Edge" };
    }
  }
  return { path: chromium.executablePath(), name: "Playwright's Chromium" };
}

/** Wait for a line matching `pattern` on a child's output. */
function waitFor(child, pattern, what, ms) {
  return new Promise((done, fail) => {
    let seen = "";
    const timer = setTimeout(() => fail(new Error(`${what}: nothing after ${ms / 1000}s\n${seen.slice(-2000)}`)), ms);
    const read = (chunk) => {
      seen += chunk.toString();
      if (pattern.test(seen)) {
        clearTimeout(timer);
        done();
      }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
  });
}

async function until(ready, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (await ready().catch(() => false)) return true;
  return false;
}

/**
 * Do something to a process's main window through Windows: `place` it,
 * put it `over` everything, or `minimize` it. For the app's window, which
 * isn't a browser's to place, and to keep the picture's window over it.
 */
function windowOf(pid, action, { left = 0, top = 0, width = 0, height = 0 } = {}) {
  const how = {
    place: `[Measure.Win]::ShowWindow($h, 9) | Out-Null; [Measure.Win]::SetWindowPos($h, [IntPtr]::Zero, ${left}, ${top}, ${width}, ${height}, 0x0040) | Out-Null`,
    over: `[Measure.Win]::ShowWindow($h, 9) | Out-Null; [Measure.Win]::SetWindowPos($h, [IntPtr](-1), ${left}, ${top}, ${width}, ${height}, 0x0040) | Out-Null`,
    minimize: "[Measure.Win]::ShowWindow($h, 6) | Out-Null",
  }[action];
  const script = [
    "Add-Type -Namespace Measure -Name Win -MemberDefinition '",
    "[DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr h, int c);",
    "[DllImport(\"user32.dll\")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);",
    "'",
    `$h = (Get-Process -Id ${pid}).MainWindowHandle`,
    "if ($h -eq 0) { Write-Output 'no window'; exit 3 }",
    how,
  ].join("\n");
  return new Promise((done, fail) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { stdio: ["ignore", "pipe", "pipe"] });
    let said = "";
    child.stdout.on("data", (chunk) => (said += chunk));
    child.stderr.on("data", (chunk) => (said += chunk));
    child.on("exit", (code) => (code === 0 ? done() : fail(new Error(`${action} the window of ${pid}: ${code} ${said}`))));
  });
}

/**
 * The installed app, opened with its web view's debugging port on, and a
 * debugging connection to its page.
 */
async function openApp(exe, port) {
  const args = [`--remote-debugging-port=${port}`, ...CAPTURE].map((arg) => (arg.includes(" ") ? `"${arg}"` : arg)).join(" ");
  const app = spawn(exe, [], { env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: args }, stdio: "ignore" });
  children.push(app);
  let page = null;
  for (let tries = 0; tries < 300 && !page; tries += 1) {
    await sleep(200);
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json()).catch(() => []);
    page = targets.find((target) => target.type === "page") ?? null;
  }
  if (!page) {
    // What the web view was started with, to tell an app that never started from switches it ignored.
    const seen = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process -Filter \"name='msedgewebview2.exe'\" | Where-Object { $_.CommandLine -notmatch '--type=' } | ForEach-Object { $_.CommandLine }"], { encoding: "utf8" });
    const lists = await fetch(`http://127.0.0.1:${port}/json/version`).then((response) => response.text()).catch((error) => String(error));
    throw new Error(`the app's web view never opened its debugging port. The app: ${app.exitCode === null ? "running" : `ended, ${app.exitCode}`}. Its web view started with: ${seen.stdout.trim() || "(none running)"}. The port: ${lists}`);
  }
  console.log(`  the app's page: ${new URL(page.url).origin}`);
  return { pid: app.pid, page: await debugTarget(page.webSocketDebuggerUrl) };
}

/**
 * The busy picture, in a window of its own: random blocks over a moving bar,
 * drawn on every screen refresh, counting its own frames.
 */
const PICTURE = `data:text/html,${encodeURIComponent(`<!doctype html><title>Busy picture</title>
<body style="margin:0;overflow:hidden;background:#000"><canvas id="c"></canvas><script>
const canvas = document.getElementById("c"), context = canvas.getContext("2d");
window.drawn = [];
function draw(at) {
  if (canvas.width !== innerWidth || canvas.height !== innerHeight) { canvas.width = innerWidth; canvas.height = innerHeight; }
  window.drawn.push(at);
  if (window.drawn.length > 4000) window.drawn.splice(0, 2000);
  context.fillStyle = "hsl(" + (at / 10 % 360) + " 60% 40%)";
  context.fillRect(0, 0, canvas.width, canvas.height);
  for (let block = 0; block < 80; block += 1) {
    context.fillStyle = "hsl(" + Math.floor(Math.random() * 360) + " 80% 50%)";
    context.fillRect(Math.random() * canvas.width, Math.random() * canvas.height, 20 + Math.random() * 120, 20 + Math.random() * 90);
  }
  context.fillStyle = "#fff";
  context.fillRect((at / 2) % canvas.width, 0, 40, canvas.height);
  requestAnimationFrame(draw);
}
requestAnimationFrame(draw);
</script>`)}`;

async function main() {
  const browser = browserPath();
  const sharer = APP ? "the Linger app's own web view (WebView2)" : browser.name;
  console.log(`Sharing from ${process.platform}, ${sharer}, ${SOURCE === "screen" ? "the whole screen" : "a picture drawn in a worker"}, ${SECONDS}s a case, on ${cpus().length} processor threads (${cpus()[0]?.model ?? "?"})`);

  // No colours: GitHub's Windows machine asks for them, and they split "Local:".
  const vite = spawn("pnpm", ["exec", "vite", "--port", String(PAGES), "--strictPort", "--host", "127.0.0.1"], {
    cwd: CLIENT,
    shell: process.platform === "win32",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
  });
  children.push(vite);
  await waitFor(vite, /Local\W/, "vite", 120_000);
  const standIn = standInScreen(SCREEN);
  const pages = `http://127.0.0.1:${PAGES}`;

  // With the app sharing, the browser only draws the busy picture.
  const own = await ownChromium(browser.path, { port: DEBUG, args: SOURCE !== "screen" ? ["--headless=new"] : APP ? [] : CAPTURE });
  const results = [];
  try {
    const picture = SOURCE === "screen" ? await own.open(PICTURE, { window: true }) : null;
    let app = null;
    let sharing;
    if (APP) {
      // The browser's first window goes, so the picture's is its main one.
      const targets = await fetch(`http://127.0.0.1:${DEBUG}/json/list`).then((response) => response.json());
      for (const target of targets) if (target.type === "page" && target.url === "about:blank") await own.browser.send("Target.closeTarget", { targetId: target.id });
      app = await openApp(APP, DEBUG + 1);
      sharing = app.page;
      // The app's content rules allow only its own server; set aside, its page loads this one's code from Vite.
      await sharing.send("Page.setBypassCSP", { enabled: true });
      await sharing.send("Page.reload", { ignoreCache: true });
      await sleep(3_000);
      await until(() => sharing.evaluate('document.readyState === "complete"'), 30_000);
      await sharing.evaluate(`(async () => {
        window.lingerRealScreen = true;
        const { injectIntoGlobalHook } = await import("${pages}/@react-refresh");
        injectIntoGlobalHook(window);
        window.$RefreshReg$ = () => {};
        window.$RefreshSig$ = () => (type) => type;
        await import("${pages}/tests/fixtures/screen-loop.ts");
      })()`);
    } else {
      sharing = await own.open(`${pages}/tests/fixtures/screen-loop.html${SOURCE === "screen" ? "?real" : ""}`, { window: true });
    }
    if (!(await until(() => sharing.evaluate('typeof window.loop === "object"'), 60_000))) throw new Error("the sharing page never loaded");
    console.log(`  ${await sharing.evaluate("navigator.userAgent")}`);

    // Where the windows go: the sharing one on the left, the picture on the right.
    const [screenWidth, screenHeight] = await sharing.evaluate("[screen.availWidth, screen.availHeight]");
    const half = Math.floor(screenWidth / 2);
    const left = { left: 0, top: 0, width: half, height: screenHeight };
    const right = { left: half, top: 0, width: screenWidth - half, height: screenHeight };
    const whole = { left: 0, top: 0, width: screenWidth, height: screenHeight };
    const browserWindow = async (target) => (await own.browser.send("Browser.getWindowForTarget", { targetId: target.id })).windowId;
    const place = async (target, bounds) => {
      const windowId = await browserWindow(target);
      await own.browser.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
      await own.browser.send("Browser.setWindowBounds", { windowId, bounds });
    };
    if (picture) await place(picture, right);
    if (app) await windowOf(app.pid, "place", left);
    else {
      if (picture) await place(sharing, left);
      await own.browser.send("Target.activateTarget", { targetId: sharing.id });
    }
    // A page driven with focus emulation counts as visible; this one starts visible as itself.
    if (!picture) await sharing.send("Emulation.setFocusEmulationEnabled", { enabled: true });

    await sharing.evaluate(`window.loop.source("worker"); window.loop.share("http://127.0.0.1:${SCREEN}", "token", "session", 60)`);
    const started = await until(async () => (await sharing.evaluate("window.loop.share_state()?.status ?? null")) === "sharing", 20_000);
    if (!started) {
      console.log(`The share never started: ${JSON.stringify(await sharing.evaluate("[window.loop.share_state(), window.loop.share_stopped()]"))}`);
      process.exitCode = 1;
      return;
    }

    const cases = [
      { name: "in front", arrange: async () => undefined },
      {
        name: "covered",
        arrange: async () => {
          if (!picture) return sharing.send("Emulation.setFocusEmulationEnabled", { enabled: false });
          // The picture's window over the whole screen, the sharing one under it.
          await place(picture, whole);
          if (app) await windowOf(own.pid, "over", whole);
          else await own.browser.send("Target.activateTarget", { targetId: picture.id });
        },
      },
      {
        name: "minimized",
        arrange: async () => {
          if (!picture) return;
          if (app) await windowOf(app.pid, "minimize");
          else await own.browser.send("Browser.setWindowBounds", { windowId: await browserWindow(sharing), bounds: { windowState: "minimized" } });
        },
      },
    ];
    for (const one of cases) {
      await one.arrange();
      await sleep(2_000);
      const before = await sharing.evaluate("window.loop.measure()");
      const arrivedFrom = performance.now();
      const pictureFrom = picture ? await picture.evaluate("performance.now()") : 0;
      await sleep(SECONDS * 1_000);
      const after = await sharing.evaluate("window.loop.measure()");
      const arrivedTo = performance.now();
      const gaps = await sharing.evaluate(`window.loop.gaps(${before.at})`);
      const arrived = standIn.arrivedSince(arrivedFrom).filter((frame) => frame.at <= arrivedTo);
      const drawn = picture ? await picture.evaluate(`window.drawn.filter((at) => at > ${pictureFrom})`) : null;
      // Linger's own look for a black share (`black.ts`): a capture that came out black isn't measuring a picture.
      const black = await sharing.evaluate("window.loop.share_state()?.wentBlack === true");
      const rates = ratesOf(before, after);
      results.push({
        name: one.name,
        shareVisibility: `${before.visibility}, ${after.visibility}`,
        screen: rates.screen,
        share: rates.share,
        shareGaps: gaps.share,
        watch: { arrived: arrived.length / ((arrivedTo - arrivedFrom) / 1_000) },
        watchGaps: { arrivedGaps: gapsOf(arrived.map((frame) => frame.at)) },
        picture: drawn ? { fps: drawn.length / SECONDS, gaps: gapsOf(drawn) } : null,
        black,
      });
      console.log(`  measured ${one.name}`);
    }
    await sharing.evaluate("window.loop.stop()");
  } finally {
    standIn.close();
    own.close();
  }
  printTable(results, {
    extra: [
      ["the share went black", (one) => (one.black ? "yes" : "no")],
      ["the busy picture drew, fps", (one) => (one.picture ? one.picture.fps.toFixed(1) : "-")],
      ["  gaps, ms", (one) => (one.picture?.gaps ? `${one.picture.gaps.median.toFixed(1)} / ${one.picture.gaps.p95.toFixed(1)} / ${one.picture.gaps.p99.toFixed(1)} / ${one.picture.gaps.max.toFixed(1)}` : "-")],
    ],
    arrivedLabel: "arrived at the stand-in, fps",
  });
  for (const one of results.slice(1)) {
    if (!one.shareVisibility.includes("hidden")) console.log(`  ${one.name}: the page never counted as hidden here, so this measured a visible page.`);
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    for (const child of children) stop(child);
    setTimeout(() => process.exit(), 500).unref();
  });
