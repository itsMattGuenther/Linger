import type { ScreenQuality } from "../../generated/ScreenQuality";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import type { ScreenCodec } from "../../generated/ScreenCodec";
import type { ScreenSpeed } from "./presets";
import { isScreenCodec } from "./frames";

/**
 * A screen shared through the desktop shell (#360, SPEC §4.20, T-1907). On
 * Linux the shell asks the desktop's screen-sharing portal for the screen and
 * encodes it with the system's GStreamer (`src-tauri/src/screen_shell.rs`),
 * in H.264 on the graphics card where it can and VP8 otherwise (#733):
 * WebKitGTK reads a shared screen only as GPU buffers, and on many computers
 * can't turn those into pictures. On Windows (#1030) the shell captures with
 * Windows Graphics Capture and encodes on the graphics card, where the card
 * has an H.264 encoder that works, so the picture stays on the card until
 * it's encoded; elsewhere the page shares by itself. On a Mac (#1062) the
 * shell opens macOS's own picker, captures with ScreenCaptureKit and encodes
 * with the Mac's own H.264 encoder, and the page never shares by itself. On
 * Linux this gives
 * `share.ts` the shell's frames, already in the screen socket's shape
 * (`frames.ts`), and passes on what the share asks of the shell: the formats
 * somebody watching wants, a key frame, and stop. On Windows and a Mac the
 * shell sends the frames on the screen socket itself, with the computer's sound, once
 * it's handed the server (`send`), and says what the socket heard: what the
 * server wants, why it closed, what was sent, and when it needs a fresh token.
 */

/** Why the shell gave no screen: the picker closed, none given, or none it can encode. */
export type ShellRefused = "declined" | "no-screen" | "no-encoder";

/** One format's part of what the shell sent on its own socket. */
export interface ShellCodecCounts {
  sent: number;
  bytes: number;
  lineBehind: number;
  tooBig: number;
}

/** What the shell has sent on its own socket since the share started, for the details line (#1028). */
export interface ShellCounts {
  captured: number;
  codecs: Partial<Record<ScreenCodec, ShellCodecCounts>>;
}

/** Where the shell sends a share itself: the server this window is signed in to. */
export interface ShellSendTo {
  baseUrl: string;
  token: string;
  sessionId: string;
  /** The computer's sound too, captured by the shell. */
  sound: boolean;
}

export interface ShellCapture {
  /** Each frame, as the screen socket sends it. */
  onFrame: (frame: ArrayBuffer) => void;
  /** Each of the preview's pictures, a JPEG, a few a second while it's shown. */
  onPicture: (picture: ArrayBuffer) => void;
  /** It ended by itself: the screen went, or it couldn't be read. */
  onEnded: (why: "gone" | "failed") => void;
  /** About once a second: whether the share is black (`black.ts`). */
  onLooked: (black: boolean) => void;
  /** The shell sends it (Windows, a Mac): the server wants these, and the sound or not. */
  onWant: (codecs: ScreenCodec[], sound: boolean) => void;
  /** The shell sends it: its socket ended for good, with the server's code, on a try after a drop or not. */
  onClosed: (code: number, afterDrop: boolean) => void;
  /** The shell sends it: what it has sent, once a second and when the first frame is made. */
  onCounts: (counts: ShellCounts) => void;
  /** The shell sends it: a fresh access token, please (`token`), to try again after a drop. */
  onToken: () => void;
  /** The shell sends it: the computer's sound stopped by itself. */
  onSoundEnded: () => void;
  /** The formats it makes, best first, for the share's hello. */
  codecs: ScreenCodec[];
  /** Encode these and no others: what the server says the watchers want. */
  want(codecs: ScreenCodec[]): void;
  /** A key frame of `codec` next, or of every format without one. */
  keyframe(codec?: ScreenCodec): void;
  /** Show the preview or hide it; hidden, the shell stops making it. */
  preview(shown: boolean): void;
  /**
   * Send it from the shell, on its own screen socket (Windows, #1030; a Mac, #1062):
   * answers whether the computer's sound goes with it, or "refused" when the
   * shell can't reach the server, and the page sends it instead.
   */
  send(to: ShellSendTo): Promise<{ sound: boolean } | "refused">;
  /** The token the shell asked for, or null when there's none to give. */
  token(token: string | null): void;
  stop(): void;
}

/**
 * Whether this is the Mac app (#1062), which shares through its shell and
 * only so, and whose shell sends the share itself. A Mac's engine names
 * itself "Macintosh", and so does an iPad's asking for a computer's page,
 * which a touch screen gives away (no Mac has one); its shell would say it
 * can't share anyway (`shellShares`).
 */
export function sharesFromMac(): boolean {
  if (!isTauri() || typeof navigator === "undefined") return false;
  return /\bMacintosh\b/.test(navigator.userAgent) && !(navigator.maxTouchPoints > 1);
}

/** Whether this app's shell sends a share on its own screen socket: the Windows app's and the Mac app's. */
export function shellSendsShare(): boolean {
  return mayShareThroughShell() || sharesFromMac();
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
/** Each time the shell is asked again after a failure: only the last answer counts. */
let reasks = 0;
const listeners = new Set<() => void>();

export function shellShares(): boolean | null {
  if (!sharesThroughShell() && !mayShareThroughShell() && !sharesFromMac()) return false;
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

/**
 * A share from the Windows app's shell failed partway: the shell, asked
 * again, says whether the rest of this run is its. Its card's H.264 or its
 * capture failing says no, and the rest shares from the page; its AV1
 * encoder failing gives up AV1 alone, so the next share is the shell's
 * H.264 (#1032). A share started before it answers is refused by a shell
 * that gave up (`no-encoder`), and the page's is next.
 */
export function shellFailedPartway(): void {
  if (!mayShareThroughShell()) return;
  const ask = ++reasks;
  invoke<unknown>("screen_share_available").then(
    (said) => {
      if (ask === reasks && said !== true) settle(false);
    },
    () => {
      if (ask === reasks) settle(false);
    },
  );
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

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

/** What the shell's own socket said, read: anything not quite it is nothing. */
type SocketSaid =
  | { op: "want"; codecs: ScreenCodec[]; sound: boolean }
  | { op: "closed"; code: number; afterDrop: boolean }
  | { op: "counts"; counts: ShellCounts }
  | { op: "token" }
  | { op: "sound-ended" };

export function readSocketSaid(said: unknown): SocketSaid | null {
  if (typeof said !== "object" || said === null || !("op" in said)) return null;
  switch (said.op) {
    case "want": {
      const codecs: unknown = "codecs" in said ? said.codecs : null;
      if (!Array.isArray(codecs)) return null;
      return { op: "want", codecs: codecs.filter(isScreenCodec), sound: "sound" in said && said.sound === true };
    }
    case "closed": {
      const code: unknown = "code" in said ? said.code : null;
      if (typeof code !== "number") return null;
      return { op: "closed", code, afterDrop: "after_drop" in said && said.after_drop === true };
    }
    case "counts": {
      const codecs: unknown = "codecs" in said ? said.codecs : null;
      const counts: ShellCounts = { captured: count("captured" in said ? said.captured : 0), codecs: {} };
      if (typeof codecs === "object" && codecs !== null) {
        for (const [codec, each] of Object.entries(codecs)) {
          if (!isScreenCodec(codec) || typeof each !== "object" || each === null) continue;
          const read = (key: string): number => count(Reflect.get(each, key));
          counts.codecs[codec] = { sent: read("sent"), bytes: read("bytes"), lineBehind: read("line_behind"), tooBig: read("too_big") };
        }
      }
      return { op: "counts", counts };
    }
    case "token":
      return { op: "token" };
    case "sound-ended":
      return { op: "sound-ended" };
    default:
      return null;
  }
}

/**
 * The biggest of Share's options the shell makes (#1031): Original or Best
 * where its graphics card encodes H.264 that big, High otherwise, and High
 * where it can't say.
 */
export async function shellBiggest(): Promise<ScreenQuality> {
  try {
    const said = await invoke<unknown>("screen_share_big");
    return said === "original" || said === "best" ? said : "high";
  } catch {
    return "high";
  }
}

/**
 * Share a screen at one of Share's options through the shell, its preview
 * `shown` or not: the desktop's picker opens, and this resolves once
 * something is picked, or with why not.
 */
export async function captureInShell(speed: ScreenSpeed, shown: boolean): Promise<ShellCapture | ShellRefused> {
  const capture: ShellCapture = {
    onFrame: () => undefined,
    onPicture: () => undefined,
    onEnded: () => undefined,
    onLooked: () => undefined,
    onWant: () => undefined,
    onClosed: () => undefined,
    onCounts: () => undefined,
    onToken: () => undefined,
    onSoundEnded: () => undefined,
    codecs: ["vp8"],
    want: (codecs) => void invoke("screen_share_want", { codecs }).catch(() => undefined),
    keyframe: (codec) => void invoke("screen_share_keyframe", { codec: codec ?? null }).catch(() => undefined),
    preview: (on) => void invoke("screen_share_preview", { shown: on }).catch(() => undefined),
    send: async (to) => {
      try {
        const sent = await invoke<unknown>("screen_share_send", { baseUrl: to.baseUrl, token: to.token, sessionId: to.sessionId, sound: to.sound });
        return { sound: typeof sent === "object" && sent !== null && "sound" in sent && sent.sound === true };
      } catch {
        return "refused";
      }
    },
    token: (token) => void invoke("screen_share_token", { token }).catch(() => undefined),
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
    if (why) {
      capture.onEnded(why);
      return;
    }
    const socket = readSocketSaid(said);
    if (socket?.op === "want") capture.onWant(socket.codecs, socket.sound);
    else if (socket?.op === "closed") capture.onClosed(socket.code, socket.afterDrop);
    else if (socket?.op === "counts") capture.onCounts(socket.counts);
    else if (socket?.op === "token") capture.onToken();
    else if (socket?.op === "sound-ended") capture.onSoundEnded();
  });
  try {
    const made = await invoke<unknown>("screen_share_start", { quality: speed.quality, newer: speed.newer, shown, frames, pictures, says });
    // What this share makes, as the shell said it, in its order; VP8 alone
    // if it said nothing a share can send.
    const codecs = Array.isArray(made) ? made.filter(isScreenCodec) : [];
    if (codecs.length > 0) capture.codecs = codecs;
    return capture;
  } catch (error) {
    return refusal(error);
  }
}
