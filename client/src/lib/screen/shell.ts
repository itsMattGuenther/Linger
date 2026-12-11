import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import type { ScreenCodec } from "../../generated/ScreenCodec";
import type { ScreenFps } from "./presets";

/**
 * A screen shared through the desktop shell (#360, SPEC §4.20, T-1907). On
 * Linux the shell asks the desktop's screen-sharing portal for the screen and
 * encodes it with the system's GStreamer (`src-tauri/src/screen_shell.rs`),
 * in H.264 on the graphics card where it can and VP8 otherwise (#733):
 * WebKitGTK reads a shared screen only as GPU buffers, and on many computers
 * can't turn those into pictures. On Windows (#1030) the shell captures with
 * Windows Graphics Capture and encodes on the graphics card, where the card
 * has an H.264 encoder that works, so the picture stays on the card until
 * it's encoded; elsewhere the page shares by itself. This gives `share.ts` the
 * shell's frames, already in the screen socket's shape (`frames.ts`), and
 * passes on what the share asks of the shell: the formats somebody watching
 * wants, a key frame, and stop.
 */

/** Why the shell gave no screen: the picker closed, none given, or none it can encode. */
export type ShellRefused = "declined" | "no-screen" | "no-encoder";

export interface ShellCapture {
  /** Each frame, as the screen socket sends it. */
  onFrame: (frame: ArrayBuffer) => void;
  /** Each of the preview's pictures, a JPEG, a few a second while it's shown. */
  onPicture: (picture: ArrayBuffer) => void;
  /** It ended by itself: the screen went, or it couldn't be read. */
  onEnded: (why: "gone" | "failed") => void;
  /** About once a second: whether the share is black (`black.ts`). */
  onLooked: (black: boolean) => void;
  /** The formats it makes, best first, for the share's hello. */
  codecs: ScreenCodec[];
  /** Encode these and no others: what the server says the watchers want. */
  want(codecs: ScreenCodec[]): void;
  /** A key frame of `codec` next, or of every format without one. */
  keyframe(codec?: ScreenCodec): void;
  /** Show the preview or hide it; hidden, the shell stops making it. */
  preview(shown: boolean): void;
  stop(): void;
}

/** Whether this is the Linux app, which shares through its shell and only so. */
export function sharesThroughShell(): boolean {
  if (!isTauri() || typeof navigator === "undefined") return false;
  return /\bLinux\b/.test(navigator.userAgent) && !/\bAndroid\b/.test(navigator.userAgent);
}

/**
 * Whether this is the Windows app, which shares through its shell where the
 * shell says it can (`shellShares`), and through the page otherwise.
 */
export function mayShareThroughShell(): boolean {
  if (!isTauri() || typeof navigator === "undefined") return false;
  return /\bWindows\b/.test(navigator.userAgent);
}

/** Whether the shell can share a screen here: null until it has said. Asked once. */
let available: boolean | null = null;
let asking = false;
const listeners = new Set<() => void>();

export function shellShares(): boolean | null {
  if (!sharesThroughShell() && !mayShareThroughShell()) return false;
  if (available === null && !asking) {
    asking = true;
    invoke<unknown>("screen_share_available").then(
      (said) => settle(said === true),
      () => settle(false),
    );
  }
  return available;
}

function settle(said: boolean): void {
  available = said;
  for (const listener of listeners) listener();
}

/**
 * A share from the Windows app's shell failed (its card's encoder, or the
 * capture): the rest of this run shares from the page, which the shell says
 * too from now on. The Linux app has no page to fall back on, so this is
 * the Windows app's alone.
 */
export function shellFailed(): void {
  if (mayShareThroughShell()) settle(false);
}

/** Told when the shell has said whether it shares. */
export function onShellAnswer(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

let plays: Promise<boolean> | null = null;

/**
 * Whether WebKit can play a shared screen here (#729); true away from the
 * Linux app. Where the shell has WebKit draw without the GPU (`GDK_GL=disable`
 * on NVIDIA's legacy driver, #229), WebKitGTK's WebCodecs aborts the page
 * the moment it builds a decoder, `isConfigSupported` included, and nothing a
 * page can try shows it first: WebGL still works there. The shell knows what
 * it set, so it's asked, once. No answer counts as no: a wrong yes costs the
 * window.
 */
export function shellPlays(): Promise<boolean> {
  if (!sharesThroughShell()) return Promise.resolve(true);
  plays ??= invoke<unknown>("screen_watch_available").then(
    (said) => said === true,
    () => false,
  );
  return plays;
}

/** For tests: ask again. */
export function forgetShell(): void {
  available = null;
  asking = false;
  plays = null;
}

function refusal(error: unknown): ShellRefused {
  return error === "declined" || error === "no-encoder" ? error : "no-screen";
}

/** A look at the share, `{ op: "looks", black }`, or null for anything else. */
function looked(said: unknown): boolean | null {
  if (typeof said !== "object" || said === null || !("op" in said) || said.op !== "looks" || !("black" in said)) return null;
  return said.black === true;
}

function ended(said: unknown): "gone" | "failed" | null {
  if (typeof said !== "object" || said === null || !("op" in said) || said.op !== "ended" || !("why" in said)) return null;
  return said.why === "gone" ? "gone" : "failed";
}

/**
 * Share a screen at `fps` through the shell, its preview `shown` or not:
 * the desktop's picker opens, and this resolves once something is picked,
 * or with why not.
 */
export async function captureInShell(fps: ScreenFps, shown: boolean): Promise<ShellCapture | ShellRefused> {
  const capture: ShellCapture = {
    onFrame: () => undefined,
    onPicture: () => undefined,
    onEnded: () => undefined,
    onLooked: () => undefined,
    codecs: ["vp8"],
    want: (codecs) => void invoke("screen_share_want", { codecs }).catch(() => undefined),
    keyframe: (codec) => void invoke("screen_share_keyframe", { codec: codec ?? null }).catch(() => undefined),
    preview: (on) => void invoke("screen_share_preview", { shown: on }).catch(() => undefined),
    stop: () => void invoke("screen_share_stop").catch(() => undefined),
  };
  const frames = new Channel<unknown>((frame) => {
    if (frame instanceof ArrayBuffer) capture.onFrame(frame);
  });
  const pictures = new Channel<unknown>((picture) => {
    if (picture instanceof ArrayBuffer) capture.onPicture(picture);
  });
  const says = new Channel<unknown>((said) => {
    const black = looked(said);
    if (black !== null) {
      capture.onLooked(black);
      return;
    }
    const why = ended(said);
    if (why) capture.onEnded(why);
  });
  try {
    const made = await invoke<unknown>("screen_share_start", { fps, shown, frames, pictures, says });
    // What this share makes, as the shell said it, in its order; VP8 alone
    // if it said nothing a share can send.
    const codecs = Array.isArray(made) ? made.filter((codec): codec is ScreenCodec => codec === "avc1" || codec === "vp8") : [];
    if (codecs.length > 0) capture.codecs = codecs;
    return capture;
  } catch (error) {
    return refusal(error);
  }
}
