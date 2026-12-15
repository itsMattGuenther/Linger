import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The page's half of sharing through the shell (#360, T-1907): the shell's
// own half is `src-tauri/src/screen_shell.rs`. Tauri's calls are stood in for.
const shell = vi.hoisted(() => ({
  tauri: true,
  calls: [] as { command: string; args: unknown }[],
  answer: (_command: string, _args: unknown): Promise<unknown> => Promise.resolve(undefined),
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => shell.tauri,
  invoke: (command: string, args?: unknown) => {
    shell.calls.push({ command, args });
    return shell.answer(command, args);
  },
  Channel: class {
    constructor(readonly onmessage: (message: unknown) => void) {}
  },
}));

const { captureInShell, forgetShell, mayShareThroughShell, sharesFromMac, sharesThroughShell, shellBiggest, shellFailed, shellFailedPartway, shellPlays, shellSendsShare, shellShares } = await import("./shell");
const { screenSpeed } = await import("./presets");
const HIGH = screenSpeed("high", false);
const LOW = screenSpeed("low", false);

const LINUX = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36 Edg/141.0";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";

beforeEach(() => {
  shell.tauri = true;
  shell.calls = [];
  shell.answer = () => Promise.resolve(undefined);
  vi.stubGlobal("navigator", { userAgent: LINUX });
  forgetShell();
});
afterEach(() => vi.unstubAllGlobals());

interface Started {
  quality: string;
  newer: boolean;
  shown: boolean;
  frames: { onmessage: (message: unknown) => void };
  pictures: { onmessage: (message: unknown) => void };
  says: { onmessage: (message: unknown) => void };
}

function started(): Started {
  const start = shell.calls.find((call) => call.command === "screen_share_start");
  if (!start) throw new Error("not started");
  return start.args as Started;
}

describe("sharing through the shell", () => {
  it("is the Linux app's way, and only the app's: not a browser, Windows or an Android phone", () => {
    expect(sharesThroughShell()).toBe(true);
    shell.tauri = false;
    expect(sharesThroughShell()).toBe(false);
    shell.tauri = true;
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/141.0" });
    expect(sharesThroughShell()).toBe(false);
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Linux; Android 16; Pixel 11 Pro) Chrome/141.0 Mobile" });
    expect(sharesThroughShell()).toBe(false);
  });

  it("asks the shell once whether it can, and says nothing until it has answered", async () => {
    shell.answer = () => Promise.resolve(true);
    expect(shellShares()).toBeNull();
    expect(shellShares()).toBeNull();
    await vi.waitFor(() => expect(shellShares()).toBe(true));
    expect(shell.calls.filter((call) => call.command === "screen_share_available")).toHaveLength(1);
    forgetShell();
    shell.answer = () => Promise.reject(new Error("no such command"));
    shellShares();
    await vi.waitFor(() => expect(shellShares()).toBe(false));
  });

  it("asks the shell the biggest option its card makes, and takes anything else as High (#1031)", async () => {
    for (const said of ["original", "best", "high"]) {
      shell.answer = (command) => Promise.resolve(command === "screen_share_big" ? said : undefined);
      expect(await shellBiggest()).toBe(said);
    }
    shell.answer = (command) => (command === "screen_share_big" ? Promise.reject(new Error("unknown command")) : Promise.resolve(undefined));
    expect(await shellBiggest()).toBe("high");
    shell.answer = () => Promise.resolve(true);
    expect(await shellBiggest()).toBe("high");
  });

  it("hands over the shell's frames, and asks it for key frames and to stop", async () => {
    const capture = await captureInShell(HIGH, true);
    if (typeof capture === "string") throw new Error(capture);
    expect([started().quality, started().newer]).toEqual(["high", false]);
    const got: ArrayBuffer[] = [];
    capture.onFrame = (frame) => got.push(frame);
    const frame = new ArrayBuffer(16);
    started().frames.onmessage(frame);
    // Anything but bytes isn't a frame.
    started().frames.onmessage("a window's name");
    expect(got).toEqual([frame]);
    capture.keyframe();
    capture.stop();
    expect(shell.calls.map((call) => call.command)).toEqual(["screen_share_start", "screen_share_keyframe", "screen_share_stop"]);
  });

  it("offers what the shell makes, H.264 first where the card makes it, and passes on the formats wanted and which key frame (#733)", async () => {
    shell.answer = (command) => Promise.resolve(command === "screen_share_start" ? ["avc1", "vp8", "a window's name"] : undefined);
    const capture = await captureInShell(HIGH, false);
    if (typeof capture === "string") throw new Error(capture);
    // What a share can send, in the shell's order; nothing else.
    expect(capture.codecs).toEqual(["avc1", "vp8"]);
    capture.want(["vp8"]);
    capture.keyframe("vp8");
    capture.keyframe();
    expect(shell.calls.slice(1)).toEqual([
      { command: "screen_share_want", args: { codecs: ["vp8"] } },
      { command: "screen_share_keyframe", args: { codec: "vp8" } },
      { command: "screen_share_keyframe", args: { codec: null } },
    ]);
  });

  it("offers AV1 first where the shell's card makes it, and asks for it by name (#1032)", async () => {
    shell.answer = (command) => Promise.resolve(command === "screen_share_start" ? ["av1", "avc1", "vp8"] : undefined);
    const capture = await captureInShell(HIGH, false);
    if (typeof capture === "string") throw new Error(capture);
    expect(capture.codecs).toEqual(["av1", "avc1", "vp8"]);
    capture.want(["av1"]);
    capture.keyframe("av1");
    expect(shell.calls.slice(1)).toEqual([
      { command: "screen_share_want", args: { codecs: ["av1"] } },
      { command: "screen_share_keyframe", args: { codec: "av1" } },
    ]);
  });

  it("is a VP8 share where the shell says nothing it makes", async () => {
    shell.answer = () => Promise.resolve(null);
    const capture = await captureInShell(LOW, false);
    if (typeof capture === "string") throw new Error(capture);
    expect(capture.codecs).toEqual(["vp8"]);
  });

  it("starts with the preview as you left it, hands over its pictures, and switches it", async () => {
    const capture = await captureInShell(LOW, false);
    if (typeof capture === "string") throw new Error(capture);
    expect(started().shown).toBe(false);
    const got: ArrayBuffer[] = [];
    capture.onPicture = (picture) => got.push(picture);
    const picture = new ArrayBuffer(8);
    started().pictures.onmessage(picture);
    started().pictures.onmessage({ not: "a picture" });
    expect(got).toEqual([picture]);
    capture.preview(true);
    expect(shell.calls.at(-1)).toEqual({ command: "screen_share_preview", args: { shown: true } });
  });

  it("says when it ended by itself, and why", async () => {
    const capture = await captureInShell(LOW, false);
    if (typeof capture === "string") throw new Error(capture);
    const ends: string[] = [];
    capture.onEnded = (why) => ends.push(why);
    started().says.onmessage({ op: "ended", why: "gone" });
    started().says.onmessage({ op: "ended", why: "failed" });
    started().says.onmessage({ op: "something else" });
    expect(ends).toEqual(["gone", "failed"]);
  });

  it("gives the shell's refusals as they are, and anything else as no screen", async () => {
    for (const [answer, refused] of [
      ["declined", "declined"],
      ["no-encoder", "no-encoder"],
      ["no-screen", "no-screen"],
      [new Error("the window went"), "no-screen"],
    ] as const) {
      shell.answer = () => Promise.reject(answer);
      expect(await captureInShell(LOW, true)).toBe(refused);
    }
  });
});

describe("sharing through the Mac app's shell (#1062)", () => {
  it("is the Mac app's way, whose shell sends it: not a browser on a Mac, an iPad, Windows or Linux", () => {
    vi.stubGlobal("navigator", { userAgent: MAC, maxTouchPoints: 0 });
    expect(sharesFromMac()).toBe(true);
    expect(shellSendsShare()).toBe(true);
    // Not the Linux app's way: its GStreamer checks aren't a Mac's.
    expect(sharesThroughShell()).toBe(false);
    expect(mayShareThroughShell()).toBe(false);
    // An iPad asking for a computer's page names a Mac too, and has a touch screen.
    vi.stubGlobal("navigator", { userAgent: MAC, maxTouchPoints: 5 });
    expect(sharesFromMac()).toBe(false);
    shell.tauri = false;
    vi.stubGlobal("navigator", { userAgent: MAC, maxTouchPoints: 0 });
    expect(sharesFromMac()).toBe(false);
    expect(shellSendsShare()).toBe(false);
    shell.tauri = true;
    vi.stubGlobal("navigator", { userAgent: WINDOWS });
    expect(sharesFromMac()).toBe(false);
    expect(shellSendsShare()).toBe(true);
    vi.stubGlobal("navigator", { userAgent: LINUX });
    expect(sharesFromMac()).toBe(false);
    expect(shellSendsShare()).toBe(false);
  });

  it("asks the Mac app's shell once whether it can, and a failure doesn't hand sharing to a page that can't", async () => {
    vi.stubGlobal("navigator", { userAgent: MAC, maxTouchPoints: 0 });
    shell.answer = () => Promise.resolve(true);
    expect(shellShares()).toBeNull();
    await vi.waitFor(() => expect(shellShares()).toBe(true));
    expect(shell.calls.filter((call) => call.command === "screen_share_available")).toHaveLength(1);
    shellFailed();
    shellFailedPartway();
    expect(shellShares()).toBe(true);
    expect(shell.calls.filter((call) => call.command === "screen_share_available")).toHaveLength(1);
  });

  it("plays a shared screen without asking the shell, as everywhere but Linux", async () => {
    vi.stubGlobal("navigator", { userAgent: MAC, maxTouchPoints: 0 });
    await expect(shellPlays()).resolves.toBe(true);
    expect(shell.calls).toHaveLength(0);
  });
});

describe("sharing through the Windows app's shell (#1030)", () => {
  it("is asked of the Windows app's shell, which says yes where its graphics card encodes", async () => {
    vi.stubGlobal("navigator", { userAgent: WINDOWS });
    expect(sharesThroughShell()).toBe(false);
    expect(mayShareThroughShell()).toBe(true);
    shell.answer = () => Promise.resolve(true);
    expect(shellShares()).toBeNull();
    await vi.waitFor(() => expect(shellShares()).toBe(true));
    expect(shell.calls.filter((call) => call.command === "screen_share_available")).toHaveLength(1);
  });

  it("isn't asked by Windows in a browser, which has no shell", () => {
    shell.tauri = false;
    vi.stubGlobal("navigator", { userAgent: WINDOWS });
    expect(mayShareThroughShell()).toBe(false);
    expect(shellShares()).toBe(false);
    expect(shell.calls).toHaveLength(0);
  });

  it("after a share from the shell fails, shares from the page for the rest of the run, on Windows only", async () => {
    vi.stubGlobal("navigator", { userAgent: WINDOWS });
    shell.answer = () => Promise.resolve(true);
    shellShares();
    await vi.waitFor(() => expect(shellShares()).toBe(true));
    shellFailed();
    expect(shellShares()).toBe(false);
    // The Linux app has no page to share from, so its shell keeps sharing.
    forgetShell();
    shell.answer = () => Promise.resolve(true);
    vi.stubGlobal("navigator", { userAgent: LINUX });
    shellShares();
    await vi.waitFor(() => expect(shellShares()).toBe(true));
    shellFailed();
    expect(shellShares()).toBe(true);
  });

  it("after a share fails partway, asks the shell again: its AV1 alone failing keeps the shell, anything else the page (#1032)", async () => {
    vi.stubGlobal("navigator", { userAgent: WINDOWS });
    shell.answer = () => Promise.resolve(true);
    shellShares();
    await vi.waitFor(() => expect(shellShares()).toBe(true));
    const asked = () => shell.calls.filter((call) => call.command === "screen_share_available").length;
    shellFailedPartway();
    // Asked again, the shell still shares: its answer stands, never false between.
    expect(asked()).toBe(2);
    await Promise.resolve();
    expect(shellShares()).toBe(true);
    // Its card's H.264 failing: the shell says no, and the page's it is.
    shell.answer = () => Promise.resolve(false);
    shellFailedPartway();
    expect(asked()).toBe(3);
    await vi.waitFor(() => expect(shellShares()).toBe(false));
  });

  it("offers H.264 alone where the shell makes nothing else", async () => {
    vi.stubGlobal("navigator", { userAgent: WINDOWS });
    shell.answer = (command) => Promise.resolve(command === "screen_share_start" ? ["avc1"] : undefined);
    const capture = await captureInShell(HIGH, true);
    if (typeof capture === "string") throw new Error(capture);
    expect(capture.codecs).toEqual(["avc1"]);
  });
});

describe("the Windows app's shell sending a share itself (#1030)", () => {
  it("hands it the server, and hears its socket: what's wanted, what's sent, a token asked for, the sound stopping, and why it closed", async () => {
    vi.stubGlobal("navigator", { userAgent: WINDOWS });
    shell.answer = (command) => Promise.resolve(command === "screen_share_send" ? { sound: true } : command === "screen_share_start" ? ["avc1"] : undefined);
    const capture = await captureInShell(HIGH, true);
    if (typeof capture === "string") throw new Error(capture);
    const heard: unknown[] = [];
    capture.onWant = (codecs, sound) => heard.push(["want", codecs, sound]);
    capture.onCounts = (counts) => heard.push(["counts", counts]);
    capture.onToken = () => heard.push(["token"]);
    capture.onSoundEnded = () => heard.push(["sound-ended"]);
    capture.onClosed = (code, afterDrop) => heard.push(["closed", code, afterDrop]);
    expect(await capture.send({ baseUrl: "https://linger.example", token: "t-1", sessionId: "s-1", sound: true })).toEqual({ sound: true });
    expect(shell.calls.at(-1)).toEqual({ command: "screen_share_send", args: { baseUrl: "https://linger.example", token: "t-1", sessionId: "s-1", sound: true } });
    const says = started().says.onmessage;
    says({ op: "want", codecs: ["avc1", "a window's name"], sound: true });
    says({ op: "counts", captured: 3, codecs: { avc1: { sent: 2, bytes: 100, line_behind: 1, too_big: 0 }, "a window's name": { sent: 9 } } });
    says({ op: "token" });
    says({ op: "sound-ended" });
    says({ op: "closed", code: 4007, after_drop: true });
    // Not quite what the shell says: nothing.
    says({ op: "closed" });
    says({ op: "want", codecs: "avc1" });
    says({ op: "later" });
    expect(heard).toEqual([
      ["want", ["avc1"], true],
      ["counts", { captured: 3, codecs: { avc1: { sent: 2, bytes: 100, lineBehind: 1, tooBig: 0 } } }],
      ["token"],
      ["sound-ended"],
      ["closed", 4007, true],
    ]);
    capture.token("t-2");
    capture.token(null);
    expect(shell.calls.slice(-2)).toEqual([
      { command: "screen_share_token", args: { token: "t-2" } },
      { command: "screen_share_token", args: { token: null } },
    ]);
  });

  it("is refused when the shell can't reach the server, and the page sends instead", async () => {
    vi.stubGlobal("navigator", { userAgent: WINDOWS });
    shell.answer = (command) => (command === "screen_share_send" ? Promise.reject("refused") : Promise.resolve(["avc1"]));
    const capture = await captureInShell(HIGH, true);
    if (typeof capture === "string") throw new Error(capture);
    expect(await capture.send({ baseUrl: "https://linger.example", token: "t-1", sessionId: "s-1", sound: false })).toBe("refused");
  });
});

describe("whether WebKit can play a screen here (#729)", () => {
  it("is asked of the shell once, on Linux", async () => {
    shell.answer = (command) => Promise.resolve(command === "screen_watch_available");
    expect(await shellPlays()).toBe(true);
    expect(await shellPlays()).toBe(true);
    expect(shell.calls.filter((call) => call.command === "screen_watch_available")).toHaveLength(1);
  });

  it("is no where the shell says WebKit draws on the CPU, or doesn't answer: a wrong yes aborts the window", async () => {
    shell.answer = () => Promise.resolve(false);
    expect(await shellPlays()).toBe(false);
    forgetShell();
    shell.answer = () => Promise.reject(new Error("no such command"));
    expect(await shellPlays()).toBe(false);
  });

  it("is yes without asking away from the Linux app", async () => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/141.0" });
    expect(await shellPlays()).toBe(true);
    expect(shell.calls).toHaveLength(0);
  });
});
