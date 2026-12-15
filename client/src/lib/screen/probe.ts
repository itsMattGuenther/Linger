import { useSyncExternalStore } from "react";
import type { ScreenCodec } from "../../generated/ScreenCodec";
import type { ScreenQuality } from "../../generated/ScreenQuality";
import { CODEC_STRING, decoderConfig, encoderConfig, isBig, screenSpeed, type ScreenSpeed } from "./presets";
import { mayShareThroughShell, onShellAnswer, shellBiggest, sharesFromMac, sharesThroughShell, shellPlays, shellShares } from "./shell";

/**
 * What this app can make and play (PROTOCOL §8, "The server picks the
 * formats"): asked of the web engine's own WebCodecs, once each. A web
 * engine without WebCodecs (an iPhone before iOS 16.4) can do neither, and
 * the app offers neither Share nor Watch.
 */

let plays: Promise<ScreenCodec[]> | null = null;
/** By option and the server's rate for it (`newer`), which the encoder is asked at. */
const makes = new Map<string, Promise<{ codecs: ScreenCodec[]; hardware: ReadonlySet<ScreenCodec> }>>();

/** Whether this web engine has WebCodecs video at all. */
export function hasWebCodecs(): boolean {
  return typeof globalThis.VideoEncoder === "function" && typeof globalThis.VideoDecoder === "function" && typeof globalThis.EncodedVideoChunk === "function";
}

/** Whether this web engine can ask the system for a screen. */
export function canPickScreen(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function";
}

async function supported(test: () => Promise<{ supported?: boolean }>): Promise<boolean> {
  try {
    return (await test()).supported === true;
  } catch {
    return false;
  }
}

/**
 * Whether this app shares from here (SPEC §4.20): the Windows app, through
 * its shell where the graphics card encodes (#1030) and with its engine's
 * picker and WebCodecs otherwise; the Linux app once its shell has said it
 * can (the desktop's screen-sharing portal and GStreamer's PipeWire and VP8
 * plugins, `shell.ts`, T-1907); and the Mac app once its shell has said it
 * can (macOS's own picker and encoder, #1062). Elsewhere (the phones) Share
 * isn't offered; watching is.
 */
export function sharesFromHere(): boolean {
  if (typeof navigator === "undefined") return false;
  if (/\bWindows\b/.test(navigator.userAgent)) {
    // Asked here, so the shell has said by the time Share is pressed.
    const shell = mayShareThroughShell() && shellShares() === true;
    return shell || (canPickScreen() && hasWebCodecs());
  }
  return (sharesThroughShell() || sharesFromMac()) && shellShares() === true;
}

/**
 * `sharesFromHere`, for a screen, drawn again once the shell has said;
 * false without asking until Share is `wanted` (in voice, on a server that
 * passes screens on).
 */
export function useSharesFromHere(wanted: boolean): boolean {
  return useSyncExternalStore(onShellAnswer, wanted ? sharesFromHere : notWanted);
}

function notWanted(): boolean {
  return false;
}

/**
 * Whether this engine's WebCodecs holds to `prefer-hardware` when asked what
 * it plays (#1032): Chromium's (the Windows app's WebView2, Android's
 * WebView) answers no where the graphics card can't decode it. The spec
 * makes it a hint, and WebKit's (the iPhone's, a Mac's) isn't known to hold
 * to it, so WebKit never asks for AV1.
 */
export function holdsToHardware(userAgent: string): boolean {
  return /Chrome\/\d/.test(userAgent);
}

/**
 * The formats this app can play: none where the Linux shell says WebKit
 * would abort on building a decoder (#729), which is then never asked. AV1
 * only where the engine plays it on the graphics card (#1032): played on
 * the processor, a big share's AV1 costs far more than its H.264, which a
 * watcher is then sent instead. Only asked of an engine that holds to
 * that (`holdsToHardware`), and never in the Linux app, which plays shared
 * screens with GStreamer's software decoders (#730).
 */
export function playable(): Promise<ScreenCodec[]> {
  if (!plays) {
    plays = (async () => {
      if (!hasWebCodecs()) return [];
      if (!(await shellPlays())) return [];
      const found: ScreenCodec[] = [];
      if (!sharesThroughShell() && holdsToHardware(navigator.userAgent) && (await supported(() => VideoDecoder.isConfigSupported(decoderConfig("av1"))))) found.push("av1");
      for (const codec of ["avc1", "vp8"] as const) {
        if (await supported(() => VideoDecoder.isConfigSupported(decoderConfig(codec)))) found.push(codec);
      }
      return found;
    })();
  }
  return plays;
}

/**
 * The formats this app can make at an option, best first: H.264 first only
 * when the graphics card makes it, since the card's encoder costs the
 * computer next to nothing; then VP8, which every engine plays; H.264 in
 * software only when there is nothing else. Best and Original are the
 * card's H.264 alone (#1031): too big for the others.
 */
export function makeable(speed: ScreenSpeed): Promise<{ codecs: ScreenCodec[]; hardware: ReadonlySet<ScreenCodec> }> {
  const key = `${speed.quality} ${speed.newer}`;
  let found = makes.get(key);
  if (!found) {
    found = (async () => {
      if (!hasWebCodecs()) return { codecs: [], hardware: new Set<ScreenCodec>() };
      const test = (codec: ScreenCodec, hardware: boolean) => supported(() => VideoEncoder.isConfigSupported(encoderConfig(codec, speed, speed.maxWidth, speed.maxHeight, hardware)));
      const hardware = new Set<ScreenCodec>();
      if (await test("avc1", true)) hardware.add("avc1");
      if (isBig(speed.quality)) return { codecs: hardware.has("avc1") ? ["avc1"] : [], hardware };
      const vp8 = await test("vp8", false);
      const softAvc = !hardware.has("avc1") && (await test("avc1", false));
      const codecs: ScreenCodec[] = [];
      if (hardware.has("avc1")) codecs.push("avc1");
      if (vp8) codecs.push("vp8");
      if (softAvc && codecs.length === 0) codecs.push("avc1");
      return { codecs, hardware };
    })();
    makes.set(key, found);
  }
  return found;
}

/** The biggest option this computer's card makes: null until known. Asked once. */
let biggest: ScreenQuality | null = null;
/** Whether the shell said `biggest`, rather than the page's own engine. */
let biggestFromShell = false;
/** Which the ask in flight is asking, the shell or the page: null with none. */
let askingShell: boolean | null = null;
/** Counts the asks: an answer to any but the latest is dropped. */
let biggestAsks = 0;
const biggestListeners = new Set<() => void>();

/**
 * The biggest of Share's options this computer makes (#1031): Original or
 * Best where its graphics card encodes H.264 that big, High otherwise.
 * Through the shell, the shell says (`screen_share_big`); from the page, its
 * engine is asked for the card's H.264 at each size, as `makeable` will be.
 * Asked of whichever a share from here goes to now (`throughShell`), and
 * again of the other once that changes: the Windows app's shell answering,
 * or failing, after the question was asked.
 */
export function biggestHere(): ScreenQuality | null {
  const fromShell = throughShell();
  if (biggest !== null && biggestFromShell !== fromShell) biggest = null;
  if (biggest === null && askingShell !== fromShell) {
    const ask = ++biggestAsks;
    askingShell = fromShell;
    void findBiggest(fromShell).then(
      (found) => settleBiggest(ask, found, fromShell),
      () => settleBiggest(ask, "high", fromShell),
    );
  }
  return biggest;
}

/**
 * Whether a share pressed now goes through the shell, by the rule
 * `startSharing` (share.ts) goes by: the Linux app's and the Mac app's
 * always, the Windows app's once its shell has said it can, and until it
 * fails.
 */
function throughShell(): boolean {
  return sharesThroughShell() || sharesFromMac() || (mayShareThroughShell() && shellShares() === true);
}

async function findBiggest(fromShell: boolean): Promise<ScreenQuality> {
  if (fromShell) return shellBiggest();
  if (!hasWebCodecs()) return "high";
  for (const quality of ["original", "best"] as const) {
    const speed = screenSpeed(quality, true);
    if (await supported(() => VideoEncoder.isConfigSupported(encoderConfig("avc1", speed, speed.maxWidth, speed.maxHeight, true)))) return quality;
  }
  return "high";
}

function settleBiggest(ask: number, found: ScreenQuality, fromShell: boolean): void {
  if (ask !== biggestAsks) return;
  askingShell = null;
  biggest = found;
  biggestFromShell = fromShell;
  for (const listener of biggestListeners) listener();
}

/** Told when the biggest option is known, or the shell's answer about sharing changes it. */
function onBiggestAnswer(listener: () => void): () => void {
  biggestListeners.add(listener);
  const offShell = onShellAnswer(listener);
  return () => {
    biggestListeners.delete(listener);
    offShell();
  };
}

/** `biggestHere`, for Share's menu: High until it's known, and without asking until `wanted`. */
export function useBiggestHere(wanted: boolean): ScreenQuality {
  return useSyncExternalStore(onBiggestAnswer, () => (wanted ? (biggestHere() ?? "high") : "high"));
}

/** For tests: forget what was found, so a page can probe again. */
export function forgetProbes(): void {
  plays = null;
  makes.clear();
  biggest = null;
  biggestFromShell = false;
  askingShell = null;
  biggestAsks += 1;
}

export { CODEC_STRING };
