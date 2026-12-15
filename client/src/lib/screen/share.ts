import { useSyncExternalStore } from "react";
import type { ScreenCodec } from "../../generated/ScreenCodec";
import type { AuthedApi } from "../api";
import { BlackWatch, LOOK_EVERY_MS, LOOK_HEIGHT, LOOK_WIDTH, looksBlack } from "./black";
import { ShareMeter } from "./details";
import { isScreenCodec, packFrame, readFrame, readSound } from "./frames";
import type { ScreenQuality } from "../../generated/ScreenQuality";
import { encoderConfig, EVERY_CODEC, fitWithin, KEYFRAME_EVERY_MS, screenSpeed, shellCardMakes, type ScreenFps, type ScreenSpeed } from "./presets";
import { canPickScreen, makeable } from "./probe";
import { captureInShell, mayShareThroughShell, sharesFromMac, sharesThroughShell, shellFailed, shellFailedPartway, shellSendsShare, shellShares, type ShellCapture } from "./shell";
import { captureSound, type SoundCapture } from "./sound";
import { closingOf, onSilence, openScreenSocket, readSaid, RETRIES, retryAfter, type ScreenClosing } from "./socket";

/**
 * Sharing your screen (SPEC §4.20, PROTOCOL §8, #360), in the window where
 * Share was pressed. The system's own picker chooses what to share; this
 * code never asks the picture what it is (hard rule 2), only turns it into
 * the formats the server asks for and sends them on the screen socket.
 *
 * One share at a time, from this window. What everybody sees about it comes
 * from `voice.state`, the server's word; this is the window's own end.
 *
 * Where the pictures come from depends on the app: the page's own track,
 * encoded here with WebCodecs (Windows without a card that encodes, and a
 * browser), or the desktop shell, which picks, reads and encodes the screen
 * itself and hands over finished frames (Linux, `shell.ts`). The socket, the
 * watchers and the endings are the same.
 *
 * The Windows app's shell, where it shares on the graphics card (#1030),
 * sends its frames to the server on a screen socket of its own, with the
 * computer's sound: a game in front of Linger makes Windows hold the page
 * back, and frames that went through it waited too. The page hands it the
 * server and a token, and hears what the socket hears; the words, Stop and
 * the box stay here. Where the shell can't reach the server, the page sends
 * as on Linux.
 *
 * The computer's sound, when the share carries it (#736), always comes from
 * the shell, which leaves Linger's own out (`sound.ts`); it goes out on the
 * same socket, stamped on the frames' clock, only while the server says
 * somebody watching wants it.
 */

/**
 * Why a share ended when it wasn't Stop. `shell-failed`: the Windows app's
 * shell couldn't start it on the graphics card, and the next Share goes
 * through the page.
 */
export type ShareStopped = ScreenClosing | "no-picker" | "no-encoder" | "no-screen" | "no-frames" | "shell-failed";

export interface ScreenShareState {
  server: string;
  fps: ScreenFps;
  /** Asking the system, connecting, or sending. */
  status: "picking" | "starting" | "sharing";
  /** What everybody sees, for your own copy of it (the page's own share). */
  preview: MediaStream | null;
  /** The shell's preview pictures come instead (`onPreviewPicture`, Linux). */
  pictures: boolean;
  /** It went black for a while: a slide show in a window of its own, if one window was shared (`black.ts`). */
  wentBlack: boolean;
  /**
   * The computer's sound (#736): going with it, or asked for and couldn't
   * be captured, or stopped by itself. Left out when it wasn't asked for.
   */
  sound?: "on" | "failed";
}

/** The share as this window holds it, or null. */
let shown: ScreenShareState | null = null;
/** Why the last share ended by itself, until another starts or it's been said a while. */
let lastStop: { server: string; why: ShareStopped } | null = null;
/** How long the voice bar says why a share ended by itself. */
const STOPPED_SAID_MS = 15_000;
let stopTimer = 0;

function stopped(server: string, why: ShareStopped): void {
  lastStop = { server, why };
  window.clearTimeout(stopTimer);
  stopTimer = window.setTimeout(() => {
    lastStop = null;
    for (const listener of listeners) listener();
  }, STOPPED_SAID_MS);
}
const listeners = new Set<() => void>();

function publish(next: ScreenShareState | null): void {
  shown = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The share this window is making, for its screens. */
export function useScreenShare(): ScreenShareState | null {
  return useSyncExternalStore(subscribe, () => shown);
}

/** The share this window is making, outside React (tests, the tray). */
export function currentShare(): ScreenShareState | null {
  return shown;
}

/** Why the last share ended by itself, if it did. */
export function useShareStopped(): { server: string; why: ShareStopped } | null {
  return useSyncExternalStore(subscribe, () => lastStop);
}

/** Why the last share ended by itself, outside React (tests). */
export function currentShareStopped(): { server: string; why: ShareStopped } | null {
  return lastStop;
}

export function clearShareStopped(): void {
  lastStop = null;
  for (const listener of listeners) listener();
}

/**
 * Whether your share's preview is shown, on this computer, for every share
 * from now on: hidden, the page's preview stops playing and the shell's
 * stops being made, which is less for the computer to do (#360).
 */
const PREVIEW_KEY = "linger.next.sharePreview";
let previewShown = readPreviewShown();
const previewListeners = new Set<() => void>();

function readPreviewShown(): boolean {
  try {
    return localStorage.getItem(PREVIEW_KEY) !== "hidden";
  } catch {
    return true;
  }
}

/** Whether your share's preview is shown. */
export function usePreviewShown(): boolean {
  return useSyncExternalStore(subscribePreview, () => previewShown);
}

function subscribePreview(listener: () => void): () => void {
  previewListeners.add(listener);
  return () => previewListeners.delete(listener);
}

/** Show your share's preview, or hide it; kept for next time. */
export function setPreviewShown(shown: boolean): void {
  previewShown = shown;
  try {
    if (shown) localStorage.removeItem(PREVIEW_KEY);
    else localStorage.setItem(PREVIEW_KEY, "hidden");
  } catch {
    // Not kept; it still holds until the app closes.
  }
  if (running?.source.kind === "shell") running.source.capture.preview(shown);
  for (const listener of previewListeners) listener();
}

const blackListeners = new Set<() => void>();

/**
 * Told once a share has gone black (`black.ts`), for the desktop notice:
 * only the list window may raise one, so a share from a conversation's own
 * window asks it to (`core/screenStop.ts`).
 */
export function onShareWentBlack(listener: () => void): () => void {
  blackListeners.add(listener);
  return () => blackListeners.delete(listener);
}

const pictureListeners = new Set<(picture: ArrayBuffer) => void>();

/** Each of the shell's preview pictures (JPEG) as it comes, while the preview is shown. */
export function onPreviewPicture(listener: (picture: ArrayBuffer) => void): () => void {
  pictureListeners.add(listener);
  return () => pictureListeners.delete(listener);
}

/** The share running in this window. */
let running: Sharing | null = null;
/** The picker this window has open, until it answers; Stop forgets it. */
let picking: object | null = null;

/** What a share is started with. `sound` asks for the computer's sound too (#736). */
export interface ShareOptions {
  server: string;
  api: AuthedApi;
  sessionId: string;
  /** Share's option (#1031). */
  quality: ScreenQuality;
  /** The server says which options it allows (`screen_quality`); one from before doesn't. */
  newer: boolean;
  sound?: boolean;
}

/**
 * Share your screen on `server` at `fps`. Call it straight from the click:
 * the system's picker opens only from a person's own press, and some engines
 * forget a press across any wait. Resolves once the picker has answered;
 * closing the picker shares nothing and says nothing. With `sound`, the
 * computer's sound is captured once something is picked; if it can't be,
 * the share goes ahead without it, and says so.
 */
export async function startSharing(options: ShareOptions): Promise<void> {
  running?.finish(null);
  lastStop = null;
  const ask = {};
  picking = ask;
  // The Linux app and the Mac app always (#1062), and the Windows app once
  // its shell has said it can (#1030): decided now, inside the press, as the
  // page's own picker below can only be asked from it.
  if (sharesThroughShell() || sharesFromMac() || (mayShareThroughShell() && shellShares() === true)) {
    await startInShell(options, ask);
    return;
  }
  if (!canPickScreen()) {
    stopped(options.server, "no-picker");
    publish(null);
    return;
  }
  const speed = screenSpeed(options.quality, options.newer);
  // Asked before anything is awaited, inside the press (see above).
  const asked = navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: { ideal: speed.fps, max: speed.fps }, width: { max: speed.maxWidth }, height: { max: speed.maxHeight } },
    audio: false,
  });
  publish({ server: options.server, fps: speed.fps, status: "picking", preview: null, pictures: false, wentBlack: false });
  let stream: MediaStream;
  try {
    stream = await asked;
  } catch (error) {
    if (picking !== ask) return;
    picking = null;
    publish(null);
    // Closed, or turned down by the person: nothing to say. Anything else
    // is the computer failing to hand a screen over (on Linux, no screen
    // portal or no PipeWire for it), which is said.
    const declined = error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "AbortError");
    if (!declined) stopped(options.server, "no-screen");
    return;
  }
  const track = stream.getVideoTracks()[0];
  const [made, sound] = await Promise.all([makeable(speed), options.sound === true ? captureSound() : Promise.resolve(null)]);
  if (picking !== ask) {
    // Stopped while the picker was open.
    for (const each of stream.getTracks()) each.stop();
    sound?.stop();
    return;
  }
  picking = null;
  if (!track || made.codecs.length === 0) {
    for (const each of stream.getTracks()) each.stop();
    sound?.stop();
    stopped(options.server, "no-encoder");
    publish(null);
    return;
  }
  track.contentHint = speed.hint === "detail" ? "detail" : "motion";
  const sharing = new Sharing(options.server, options.api, options.sessionId, speed, { kind: "track", stream, track }, made.codecs, made.hardware, sound);
  running = sharing;
  publish({ server: options.server, fps: speed.fps, status: "starting", preview: stream, pictures: false, wentBlack: false, ...soundState(options, sound) });
  sharing.start();
}

/** What the share's state says of its sound: nothing when it wasn't asked for. */
function soundState(options: ShareOptions, sound: SoundCapture | null): Pick<ScreenShareState, "sound"> {
  if (options.sound !== true) return {};
  return { sound: sound ? "on" : "failed" };
}

/**
 * Share through the desktop shell (Linux, Windows where its card encodes,
 * #1030, and a Mac, #1062): its picker is the system's own too, opened by
 * the shell, so nothing here waits on the press. It sends the formats the
 * shell makes: H.264 first where the graphics card makes it, then VP8, as
 * the page does (#733); on Windows, H.264 from the card alone, and on a Mac
 * H.264 from its own encoder.
 */
async function startInShell(options: ShareOptions, ask: object): Promise<void> {
  const speed = screenSpeed(options.quality, options.newer);
  publish({ server: options.server, fps: speed.fps, status: "picking", preview: null, pictures: false, wentBlack: false });
  const capture = await captureInShell(speed, previewShown);
  if (picking !== ask) {
    if (typeof capture !== "string") capture.stop();
    return;
  }
  if (typeof capture === "string") {
    picking = null;
    publish(null);
    // On Windows the page can share instead, from the next press (the
    // picker it opens can only be asked from one), whatever failed: the
    // shell's picker, the card's encoder or the capture.
    if (capture === "declined") return;
    if (mayShareThroughShell()) {
      shellFailed();
      stopped(options.server, "shell-failed");
    } else stopped(options.server, capture);
    return;
  }
  // The Windows app's shell and the Mac app's send the share themselves, and
  // capture the sound for it then (#1030, #1062): asked for here, it's
  // started when the shell has the server.
  const shellSends = shellSendsShare();
  const sound = options.sound === true && !shellSends ? await captureSound() : null;
  if (picking !== ask) {
    capture.stop();
    sound?.stop();
    return;
  }
  picking = null;
  const hardware = shellCardMakes(capture.codecs);
  const source: Source = { kind: "shell", capture, sends: shellSends ? "asking" : "never" };
  const sharing = new Sharing(options.server, options.api, options.sessionId, speed, source, capture.codecs, hardware, sound, shellSends && options.sound === true);
  running = sharing;
  publish({ server: options.server, fps: speed.fps, status: "starting", preview: null, pictures: true, wentBlack: false, ...(shellSends ? {} : soundState(options, sound)) });
  sharing.start();
}

/** Stop sharing, from Stop or the tray; a picker still open is forgotten. */
export function stopSharing(): void {
  if (picking !== null) {
    picking = null;
    if (shown?.status === "picking") publish(null);
  }
  running?.finish(null);
}

/** What the share running in this window has done, for its details line and the tests (#1028). */
export function shareMeter(): ShareMeter | null {
  return running?.meter ?? null;
}

/** Whether this window is sharing on `server`. */
export function sharingOn(server: string): boolean {
  return running !== null && shown?.server === server;
}

/**
 * How long a share waits for the screen's first picture before it stops and
 * says so: an engine that hands over a screen but no pictures of it (a
 * desktop whose screen portal and web engine don't agree) would otherwise
 * say "Sharing your screen" with nothing going out.
 */
const FIRST_FRAME_MS = 8_000;

/** How many frames may wait in an encoder before frames are skipped: the computer is behind. */
const MOST_ENCODING = 2;
/**
 * How far the sound's stamps may stray from the frames' clock before the
 * two are put together again (#736): a packet's journey from the shell
 * varies by a few milliseconds, and the sound card's clock drifts from the
 * computer's by a little a minute.
 */
const SOUND_DRIFT_MICROS = 150_000;
/** An encoder that fails this many times in this long is given up on. */
const FAILS = 3;
const FAILS_WITHIN_MS = 10_000;

interface Encoder {
  encoder: VideoEncoder;
  width: number;
  height: number;
  keyAt: number;
  wantKey: boolean;
}

/** The track processor, where the engine has one (Chromium, the iPhone's WebKit). */
interface TrackProcessor {
  readable: ReadableStream<VideoFrame>;
}
type TrackProcessorClass = new (init: { track: MediaStreamTrack }) => TrackProcessor;

function trackProcessor(): TrackProcessorClass | null {
  const found: unknown = Reflect.get(globalThis, "MediaStreamTrackProcessor");
  return typeof found === "function" ? (found as TrackProcessorClass) : null;
}

/**
 * Where a share's pictures come from: the page's own track, encoded here,
 * or the desktop shell's frames, encoded there. The shell's are sent by the
 * page (`never`, Linux), or by the shell itself once it has the server
 * (Windows, #1030): `asking` until it answers, then `shell`, or `page` when
 * it couldn't reach the server.
 */
type Source = { kind: "track"; stream: MediaStream; track: MediaStreamTrack } | { kind: "shell"; capture: ShellCapture; sends: "never" | "asking" | "shell" | "page" };

class Sharing {
  #socket: WebSocket | null = null;
  #attempts = 0;
  #encoders = new Map<ScreenCodec, Encoder>();
  #wanted: ScreenCodec[] = [];
  #latest: VideoFrame | null = null;
  #lastFrameAt = Number.NEGATIVE_INFINITY;
  #fails = new Map<ScreenCodec, number[]>();
  #done = false;
  #seen = false;
  /** The computer's sound stopped by itself: an answer after can't undo it. */
  #soundGone = false;
  #firstFrameTimer = 0;
  #stopReading: (() => void) | null = null;
  /** The shell's frames go out from a key frame on, after one is skipped. */
  #shellWaitsForKey = new Set<ScreenCodec>(EVERY_CODEC);
  /** Looked at for whether it has gone black (`black.ts`). */
  #black = new BlackWatch();
  #lookTimer = 0;
  /** The picture last looked at, and whether it was black: a screen that isn't changing sends no new ones. */
  #looked: { frame: VideoFrame; black: boolean } | null = null;
  #look: OffscreenCanvas | null = null;
  /** The server last said somebody watching wants the sound (`want`'s `sound`). */
  #soundWanted = false;
  /** The newest frame's time stamp, and when it came: the clock the sound is stamped on. */
  #clock: { micros: number; at: number } | null = null;
  /** From the shell's clock to the frames', set by the first sound packet. */
  #soundOffset: number | null = null;
  /** What this share has done, counted for its details line (#1028). */
  readonly meter: ShareMeter;

  constructor(
    readonly server: string,
    readonly api: AuthedApi,
    readonly sessionId: string,
    readonly speed: ScreenSpeed,
    readonly source: Source,
    public codecs: ScreenCodec[],
    readonly hardware: ReadonlySet<ScreenCodec>,
    /** The computer's sound, when it was asked for and could be captured. */
    public sound: SoundCapture | null = null,
    /** The computer's sound was asked for, for the shell to capture when it sends the share (#1030). */
    readonly soundForShell = false,
  ) {
    this.meter = new ShareMeter(speed.fps, hardware, source.kind === "shell" ? "shell" : "page");
  }

  start(): void {
    this.#firstFrameTimer = window.setTimeout(() => {
      if (!this.#seen) this.finish("no-frames");
    }, FIRST_FRAME_MS);
    const sound = this.sound;
    if (sound) {
      sound.onPacket = (packet) => this.soundPacket(packet);
      // It stopped by itself: the picture goes on, and the box says so.
      sound.onEnded = () => this.soundEnded();
    }
    const source = this.source;
    if (source.kind === "shell") {
      source.capture.onFrame = (frame) => this.shellFrame(frame);
      source.capture.onPicture = (picture) => {
        this.#seen = true;
        if (!this.#done) for (const listener of pictureListeners) listener(picture);
      };
      // The screen went (a shared window closed), or the shell couldn't read
      // it; on Windows, the next share goes through the page, unless the
      // shell gave up AV1 alone and says it still shares (#1032).
      source.capture.onEnded = (why) => {
        if (why === "failed") shellFailedPartway();
        this.finish(why === "gone" ? null : "no-frames");
      };
      // The shell looks at the share itself, and says what it saw. It looks
      // whether or not anybody watches, and encodes nothing until somebody
      // does (#733): a look is the picture coming, before any frame is.
      source.capture.onLooked = (black) => {
        this.#seen = true;
        this.looked(black);
      };
      // What the shell's own socket heard, when the shell sends it (#1030).
      source.capture.onWant = (codecs) => this.wanted(codecs);
      source.capture.onClosed = (code, afterDrop) => {
        if (!this.#done) this.ended(closingOf(code), afterDrop);
      };
      source.capture.onCounts = (counts) => {
        if (this.#done) return;
        if (counts.captured > 0) this.#seen = true;
        this.meter.fromShell(counts);
      };
      source.capture.onToken = () => {
        this.api.accessToken().then(
          (token) => source.capture.token(token.token),
          () => source.capture.token(null),
        );
      };
      source.capture.onSoundEnded = () => this.soundEnded();
      this.#stopReading = () => source.capture.stop();
      void this.connect();
      return;
    }
    // The system's own "Stop sharing" ends it as Stop does.
    source.track.addEventListener("ended", () => this.finish(null), { once: true });
    void this.connect();
    this.read(source.track);
    this.#lookTimer = window.setInterval(() => this.lookAtLatest(), LOOK_EVERY_MS);
  }

  async connect(): Promise<void> {
    if (this.#done) return;
    let token: string;
    try {
      token = (await this.api.accessToken()).token;
    } catch {
      this.finish("not-signed-in");
      return;
    }
    if (this.#done) return;
    // The Windows app's shell and the Mac app's send it themselves, once:
    // from then on, the shell's socket comes back from drops by itself
    // (#1030, #1062).
    if (this.source.kind === "shell" && this.source.sends === "asking") {
      const source = this.source;
      const sent = await source.capture.send({ baseUrl: this.api.baseUrl, token, sessionId: this.sessionId, sound: this.soundForShell });
      if (this.#done) return;
      if (sent !== "refused") {
        source.sends = "shell";
        this.meter.sentBy = "shell";
        // A sound that stopped while the shell dialed stays stopped.
        if (this.soundForShell) this.soundIs(sent.sound && !this.#soundGone ? "on" : "failed");
        return;
      }
      // The shell couldn't reach the server: the page sends, and captures
      // the sound itself, as it did before.
      source.sends = "page";
      if (this.soundForShell) {
        const sound = await captureSound();
        if (this.#done) {
          sound?.stop();
          return;
        }
        this.sound = sound;
        if (sound) {
          sound.onPacket = (packet) => this.soundPacket(packet);
          sound.onEnded = () => this.soundEnded();
        }
        this.soundIs(sound ? "on" : "failed");
      }
    }
    const socket = openScreenSocket(this.api.baseUrl, {
      op: "share",
      token,
      session_id: this.sessionId,
      fps: this.speed.fps,
      encode: this.codecs,
      ...(this.sound ? { sound: true } : {}),
    });
    this.#soundWanted = false;
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      if (this.#socket === socket) this.said(event.data);
    });
    socket.addEventListener("close", (event) => this.closed(socket, event.code));
    // Nothing from the server, not even its `alive`: the line died without
    // closing, and this is a drop like any other.
    onSilence(socket, () => {
      this.closed(socket, 1006);
      socket.close();
    });
  }

  /** `socket` closed with `code`, or went silent: try again after a drop, or end. */
  closed(socket: WebSocket, code: number): void {
    if (this.#socket !== socket || this.#done) return;
    this.#socket = null;
    const why = closingOf(code);
    if (why === "dropped" && this.#attempts < RETRIES) {
      const wait = retryAfter(this.#attempts);
      this.#attempts += 1;
      window.setTimeout(() => void this.connect(), wait);
      return;
    }
    this.ended(why, this.#attempts > 0);
  }

  /** The screen socket ended for good, with `why`, on a try after a drop or not. */
  ended(why: ScreenClosing, afterDrop: boolean): void {
    // Back after a drop to a server that has no seat for this session (a
    // restart forgets them all): the connection is what went, so say so.
    const lost = afterDrop && (why === "not-in-voice" || why === "ended");
    this.finish(why === "replaced" ? null : lost ? "dropped" : why);
  }

  /** The server wants these formats: somebody is watching, or nobody is. */
  wanted(codecs: ScreenCodec[]): void {
    if (this.#done) return;
    this.#wanted = codecs;
    this.meter.wanted = codecs;
    if (shown?.status !== "sharing" && shown?.server === this.server) publish({ ...shown, status: "sharing" });
  }

  /** What the share's box says of the computer's sound. */
  soundIs(sound: "on" | "failed"): void {
    if (running === this && shown?.server === this.server) publish({ ...shown, sound });
  }

  /** The computer's sound stopped by itself: the picture goes on, and the box says so. */
  soundEnded(): void {
    this.sound = null;
    this.#soundGone = true;
    if (!this.#done) this.soundIs("failed");
  }

  said(data: unknown): void {
    const said = readSaid(data);
    if (!said) return;
    if (said.op === "want" && Array.isArray(said.codecs)) {
      this.#attempts = 0;
      const asked: unknown[] = said.codecs;
      const wanted = asked.filter(isScreenCodec);
      for (const [codec, held] of this.#encoders) {
        if (!wanted.includes(codec)) {
          closeEncoder(held);
          this.meter.encoderClosed(codec);
          this.#encoders.delete(codec);
        }
      }
      this.wanted(wanted);
      // Only a server that passes sound on says so, and only once somebody
      // watching has asked: an older one never does, and gets none.
      this.#soundWanted = said.sound === true;
      // Somebody new is watching: they needn't wait for the screen to change.
      if (this.source.kind === "shell") {
        // The shell encodes only these from here on (#733).
        this.source.capture.want(wanted);
        for (const codec of wanted) this.source.capture.keyframe(codec);
      } else if (this.#latest) for (const codec of wanted) this.encode(codec, this.#latest, true);
    } else if (said.op === "keyframe" && isScreenCodec(said.codec)) {
      if (this.source.kind === "shell") {
        this.source.capture.keyframe(said.codec);
        return;
      }
      const held = this.#encoders.get(said.codec);
      if (held) held.wantKey = true;
      // A screen that isn't changing sends no frames, so the last one is sent again as a key frame.
      if (this.#latest && this.#wanted.includes(said.codec)) this.encode(said.codec, this.#latest, true);
    }
  }

  /**
   * A frame from the shell, already encoded and in the socket's shape. One
   * skipped (the line to the server behind) leaves the frames after it
   * nothing to build on, so they wait for the next key frame, asked for now.
   */
  shellFrame(frame: ArrayBuffer): void {
    const read = readFrame(frame);
    if (!read || this.#done) return;
    this.#seen = true;
    const now = performance.now();
    this.#clock = { micros: read.micros, at: now };
    // The shell makes a frame of each format it's asked for: one picture is counted once.
    if (read.codec === (this.#wanted[0] ?? this.codecs[0])) this.meter.captured(now);
    const socket = this.#socket;
    if (!socket || socket.readyState !== WebSocket.OPEN || !this.#wanted.includes(read.codec)) return;
    const counts = this.meter.codec(read.codec);
    // After one skipped for the line, the frames until a key frame go too.
    if (this.#shellWaitsForKey.has(read.codec) && !read.key) {
      counts.lineBehind += 1;
      return;
    }
    // Bigger than the server passes on: not sent, and the next a key frame.
    if (frame.byteLength > this.speed.frameBytes) {
      counts.tooBig += 1;
      this.#shellWaitsForKey.add(read.codec);
      if (this.source.kind === "shell") this.source.capture.keyframe(read.codec);
      return;
    }
    if (socket.bufferedAmount > this.speed.mostWaiting) {
      counts.lineBehind += 1;
      this.#shellWaitsForKey.add(read.codec);
      if (this.source.kind === "shell") this.source.capture.keyframe(read.codec);
      return;
    }
    this.#shellWaitsForKey.delete(read.codec);
    socket.send(frame);
    this.meter.sent(read.codec, frame.byteLength, now);
  }

  /**
   * A packet of the computer's sound from the shell (#736): sent only while
   * the server says somebody watching wants it, and not while the line to
   * the server is behind, when it's dropped rather than queued. It's
   * stamped on the frames' clock, so a watcher can line the two up: the
   * shell's clock is put onto it by where the first packet landed, and
   * again if the two drift apart.
   */
  soundPacket(packet: ArrayBuffer): void {
    const sound = readSound(packet);
    const socket = this.#socket;
    if (!sound || this.#done || !this.#soundWanted || !socket || socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > this.speed.mostWaiting) return;
    const now = this.#clock ? this.#clock.micros + (performance.now() - this.#clock.at) * 1_000 : performance.now() * 1_000;
    if (this.#soundOffset === null || Math.abs(sound.micros + this.#soundOffset - now) > SOUND_DRIFT_MICROS) this.#soundOffset = now - sound.micros;
    new DataView(packet).setBigUint64(4, BigInt(Math.max(0, Math.round(sound.micros + this.#soundOffset))));
    socket.send(packet);
  }

  /**
   * Look at the newest picture for whether it's black, about once a
   * second: a small copy, here, read only for that (`black.ts`). The same
   * picture as last time is the same answer.
   */
  lookAtLatest(): void {
    const frame = this.#latest;
    if (!frame || this.#done) return;
    if (this.#looked?.frame !== frame) this.#looked = { frame, black: this.blackIn(frame) };
    this.looked(this.#looked.black);
  }

  blackIn(frame: VideoFrame): boolean {
    try {
      this.#look ??= new OffscreenCanvas(LOOK_WIDTH, LOOK_HEIGHT);
      const context = this.#look.getContext("2d");
      if (!context) return false;
      context.clearRect(0, 0, LOOK_WIDTH, LOOK_HEIGHT);
      context.drawImage(frame, 0, 0, LOOK_WIDTH, LOOK_HEIGHT);
      return looksBlack(context.getImageData(0, 0, LOOK_WIDTH, LOOK_HEIGHT).data, 4);
    } catch {
      // An engine that can't draw a frame: nothing is said.
      return false;
    }
  }

  /** What a look saw: black long enough, the box says so from now on, and a desktop notice says it once. */
  looked(black: boolean): void {
    if (this.#done || running !== this || !this.#black.look(performance.now(), black)) return;
    if (shown?.server === this.server) publish({ ...shown, wentBlack: true });
    for (const listener of blackListeners) listener();
  }

  /** Take frames from the track as they come. */
  read(track: MediaStreamTrack): void {
    const Processor = trackProcessor();
    if (Processor) {
      const reader = new Processor({ track }).readable.getReader();
      this.#stopReading = () => void reader.cancel().catch(() => undefined);
      const pump = async () => {
        while (!this.#done) {
          const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
          if (done || !value) break;
          this.frame(value);
        }
      };
      void pump();
      return;
    }
    this.readFromVideo(track);
  }

  /**
   * An engine with no track processor (none Share is offered in yet): the
   * track plays in a video nobody sees, and its picture is taken at the
   * share's speed. The video is in the page, out of sight, since an engine
   * may not play one that isn't; a screen that isn't changing is the same
   * picture again, which costs next to nothing to send. A page out of sight
   * may stop playing it, so this is the last way, not the first.
   */
  readFromVideo(track: MediaStreamTrack): void {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.setAttribute("aria-hidden", "true");
    Object.assign(video.style, { position: "fixed", left: "0", top: "0", width: "1px", height: "1px", opacity: "0", pointerEvents: "none" });
    video.srcObject = new MediaStream([track]);
    document.body.append(video);
    let timer = 0;
    this.#stopReading = () => {
      window.clearInterval(timer);
      video.pause();
      video.srcObject = null;
      video.remove();
    };
    const take = () => {
      // Not `readyState`: WebKit can leave a stream's video at "nothing yet"
      // while it plays. A size means there's a picture to take.
      if (this.#done || video.videoWidth === 0) return;
      try {
        this.frame(new VideoFrame(video, { timestamp: Math.round(performance.now() * 1_000) }));
      } catch {
        // Not a picture yet.
      }
    };
    void video
      .play()
      .then(() => {
        timer = window.setInterval(take, Math.floor(1_000 / this.speed.fps));
      })
      .catch(() => this.finish("dropped"));
  }

  frame(frame: VideoFrame): void {
    // A picture with no size is no picture (WebKit hands one over when it
    // can't read the screen), and no encoder takes it.
    if (frame.displayWidth === 0 || frame.displayHeight === 0) {
      frame.close();
      return;
    }
    this.#seen = true;
    this.#clock = { micros: frame.timestamp, at: performance.now() };
    const now = performance.now();
    if (!this.#done) this.meter.captured(now);
    // No faster than the speed it was started at.
    if (this.#done || now - this.#lastFrameAt < 800 / this.speed.fps) {
      if (!this.#done) this.meter.counts.capped += 1;
      frame.close();
      return;
    }
    this.#lastFrameAt = now;
    this.#latest?.close();
    this.#latest = frame.clone();
    for (const codec of this.#wanted) this.encode(codec, frame, false);
    frame.close();
  }

  encode(codec: ScreenCodec, frame: VideoFrame, forceKey: boolean): void {
    const socket = this.#socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    // The line to the server is behind: skip this frame rather than queue
    // it. Skipped before it's encoded, it leaves the next one nothing
    // missing, so that one needn't be a key frame: one asked for here, five
    // to fifteen times the size, only put the line further behind.
    if (socket.bufferedAmount > this.speed.mostWaiting) {
      this.meter.codec(codec).lineBehind += 1;
      return;
    }
    const size = fitWithin(frame.displayWidth, frame.displayHeight, this.speed.maxWidth, this.speed.maxHeight);
    let held = this.#encoders.get(codec);
    if (!held || held.width !== size.width || held.height !== size.height) {
      if (held) {
        closeEncoder(held);
        this.meter.encoderClosed(codec);
      }
      const opened = this.openEncoder(codec, size.width, size.height);
      if (!opened) return;
      this.#encoders.set(codec, opened);
      held = opened;
    }
    this.meter.width = size.width;
    this.meter.height = size.height;
    // The computer is behind: skip it, before it's encoded, as above.
    if (held.encoder.encodeQueueSize > MOST_ENCODING) {
      this.meter.codec(codec).encoderBehind += 1;
      return;
    }
    const now = performance.now();
    const key = forceKey || held.wantKey || now - held.keyAt > KEYFRAME_EVERY_MS;
    try {
      held.encoder.encode(frame, { keyFrame: key });
      this.meter.encoding(codec, frame.timestamp);
      if (key) {
        held.wantKey = false;
        held.keyAt = now;
      }
    } catch {
      this.failed(codec);
    }
  }

  openEncoder(codec: ScreenCodec, width: number, height: number): Encoder | null {
    try {
      const encoder = new VideoEncoder({
        output: (chunk) => this.send(codec, chunk),
        error: () => this.failed(codec),
      });
      encoder.configure(encoderConfig(codec, this.speed, width, height, this.hardware.has(codec)));
      return { encoder, width, height, keyAt: Number.NEGATIVE_INFINITY, wantKey: true };
    } catch {
      this.failed(codec);
      return null;
    }
  }

  send(codec: ScreenCodec, chunk: EncodedVideoChunk): void {
    this.meter.encoded(codec, chunk.timestamp);
    const socket = this.#socket;
    if (!socket || socket.readyState !== WebSocket.OPEN || !this.#wanted.includes(codec)) return;
    const bytes = new Uint8Array(chunk.byteLength);
    chunk.copyTo(bytes);
    const packed = packFrame(codec, chunk.type === "key", chunk.timestamp, bytes);
    // Bigger than the server passes on: not sent, and the next a key frame.
    if (packed.byteLength > this.speed.frameBytes) {
      this.meter.codec(codec).tooBig += 1;
      const held = this.#encoders.get(codec);
      if (held) held.wantKey = true;
      return;
    }
    socket.send(packed);
    this.meter.sent(codec, packed.byteLength, performance.now());
  }

  /**
   * An encoder broke. It is made again on the next frame; one that keeps
   * breaking is given up on, and the server told this app can't make that
   * format after all, so it picks again for everybody watching.
   */
  failed(codec: ScreenCodec): void {
    const held = this.#encoders.get(codec);
    if (held) closeEncoder(held);
    this.meter.encoderClosed(codec);
    this.#encoders.delete(codec);
    const now = performance.now();
    const recent = [...(this.#fails.get(codec) ?? []), now].filter((at) => now - at < FAILS_WITHIN_MS);
    this.#fails.set(codec, recent);
    if (recent.length < FAILS || this.#done) return;
    this.#fails.delete(codec);
    this.codecs = this.codecs.filter((one) => one !== codec);
    if (this.codecs.length === 0) {
      this.finish("no-encoder");
      return;
    }
    // A new hello with what's left: the server takes it as sharing again.
    const old = this.#socket;
    this.#socket = null;
    old?.close(1000);
    this.#wanted = [];
    void this.connect();
  }

  /** End it: `why` is null for Stop, a reason otherwise. */
  finish(why: ShareStopped | null): void {
    if (this.#done) return;
    this.#done = true;
    window.clearTimeout(this.#firstFrameTimer);
    window.clearInterval(this.#lookTimer);
    this.#looked = null;
    this.#stopReading?.();
    this.sound?.stop();
    this.sound = null;
    for (const held of this.#encoders.values()) closeEncoder(held);
    this.#encoders.clear();
    this.#latest?.close();
    this.#latest = null;
    if (this.source.kind === "track") for (const each of this.source.stream.getTracks()) each.stop();
    const socket = this.#socket;
    this.#socket = null;
    socket?.close(1000);
    if (running === this) running = null;
    if (why !== null && why !== "ended") stopped(this.server, why);
    if (shown?.server === this.server) publish(null);
    else for (const listener of listeners) listener();
  }
}

function closeEncoder(held: Encoder): void {
  try {
    if (held.encoder.state !== "closed") held.encoder.close();
  } catch {
    // Already gone.
  }
}
