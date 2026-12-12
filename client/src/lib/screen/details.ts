import type { ScreenCodec } from "../../generated/ScreenCodec";
import type { ShellCounts } from "./shell";

/**
 * What a share and a watch did, counted on this computer for the details
 * line (#1028): how many frames came, went out and were shown, and where the
 * rest were dropped. Nothing here is sent or kept (hard rule 4): the counts
 * live as long as the share or the watch, and only this computer's screens
 * and its tests read them.
 *
 * Counting is an addition or two a frame, with no re-render: the screens
 * read the counts about once a second (`read`), only while the line is
 * shown, so the measuring doesn't load the thread it measures.
 */

/** How many times a ring keeps: 20 seconds at 60 frames a second. */
export const RING = 1_200;
/** How far back the line's gaps look: long enough for a few bursts, short enough to be now. */
export const GAPS_OVER_MS = 5_000;

/** The last `RING` times something happened, oldest first when read. */
export class Ring {
  #times = new Float64Array(RING);
  #next = 0;
  #count = 0;

  push(at: number): void {
    this.#times[this.#next] = at;
    this.#next = (this.#next + 1) % RING;
    this.#count = Math.min(this.#count + 1, RING);
  }

  /** The times kept, oldest first; with `since`, only those after it. */
  read(since = Number.NEGATIVE_INFINITY): number[] {
    const out: number[] = [];
    const start = (this.#next - this.#count + RING) % RING;
    for (let at = 0; at < this.#count; at += 1) {
      const time = this.#times[(start + at) % RING] ?? 0;
      if (time > since) out.push(time);
    }
    return out;
  }

  clear(): void {
    this.#next = 0;
    this.#count = 0;
  }
}

/** How evenly something happened: the gaps between its times, in milliseconds. */
export interface Gaps {
  /** How many gaps were measured. */
  count: number;
  median: number;
  p95: number;
  p99: number;
  max: number;
}

/**
 * The gaps between `times` (milliseconds, oldest first), or null with fewer
 * than two. Percentiles by nearest rank, so each is a gap that happened.
 */
export function gapsOf(times: readonly number[]): Gaps | null {
  if (times.length < 2) return null;
  const gaps: number[] = [];
  for (let at = 1; at < times.length; at += 1) gaps.push((times[at] ?? 0) - (times[at - 1] ?? 0));
  gaps.sort((a, b) => a - b);
  const rank = (share: number) => gaps[Math.min(gaps.length - 1, Math.max(0, Math.ceil(share * gaps.length) - 1))] ?? 0;
  return { count: gaps.length, median: rank(0.5), p95: rank(0.95), p99: rank(0.99), max: gaps[gaps.length - 1] ?? 0 };
}

/** One format's part of a share: what its encoder was handed and gave back, and what went out. */
export interface CodecCounts {
  /** Skipped before encoding: the encoder still had frames waiting (the computer behind). */
  encoderBehind: number;
  /** Handed to the encoder. */
  encoding: number;
  /** Given back encoded. */
  encoded: number;
  /**
   * Handed to the encoder and never given back: it skipped them itself, to
   * stay under its rate. Known once a later frame comes back, since frames
   * come back in order; one still inside the encoder isn't counted.
   */
  skipped: number;
  /** Skipped: the line to the server was behind. */
  lineBehind: number;
  /** Too big for the server, so not sent. */
  tooBig: number;
  sent: number;
  bytes: number;
}

function noCodecCounts(): CodecCounts {
  return { encoderBehind: 0, encoding: 0, encoded: 0, skipped: 0, lineBehind: 0, tooBig: 0, sent: 0, bytes: 0 };
}

/** What a share did, since it started. */
export interface ShareCounts {
  /** Frames the screen handed over: the page's track, or the shell's frames. */
  captured: number;
  /** Came sooner after the last than the share's speed allows, and were let go. */
  capped: number;
  /** Each format's part. */
  codecs: Partial<Record<ScreenCodec, CodecCounts>>;
}

/** Frames kept as inside an encoder, at most: a second at 60 a second, twice over. */
const MOST_INSIDE = 120;

/** The counts for one share, and the times its frames came and went. */
export class ShareMeter {
  readonly counts: ShareCounts = { captured: 0, capped: 0, codecs: {} };
  /** When frames came from the screen. */
  readonly capturedAt = new Ring();
  /** When each format's frames were sent. */
  readonly sentAt: Partial<Record<ScreenCodec, Ring>> = {};
  /** The size frames are encoded at, once known. */
  width = 0;
  height = 0;
  /** Formats the server wants now, in its order. */
  wanted: ScreenCodec[] = [];
  /** Each format's frames inside its encoder, by time stamp, oldest first. */
  readonly #inside: Partial<Record<ScreenCodec, number[]>> = {};
  /**
   * Who sends the frames to the server: this page, or the desktop shell on
   * its own socket (Windows, #1030), which counts them itself (`fromShell`).
   */
  sentBy: "page" | "shell" = "page";

  constructor(
    /** Frames a second the share was started at. */
    readonly fps: number,
    /** Formats made on the graphics card. */
    readonly hardware: ReadonlySet<ScreenCodec>,
    /** Where the frames are made: in this page, or by the desktop shell. */
    readonly source: "page" | "shell",
  ) {}

  codec(codec: ScreenCodec): CodecCounts {
    return (this.counts.codecs[codec] ??= noCodecCounts());
  }

  captured(at: number): void {
    this.counts.captured += 1;
    this.capturedAt.push(at);
  }

  /** A frame handed to `codec`'s encoder. */
  encoding(codec: ScreenCodec, timestamp: number): void {
    this.codec(codec).encoding += 1;
    const inside = (this.#inside[codec] ??= []);
    inside.push(timestamp);
    // An encoder that never answers doesn't make this grow without end.
    if (inside.length > MOST_INSIDE) inside.shift();
  }

  /** A frame given back by `codec`'s encoder: any handed over before it and not given back were skipped. */
  encoded(codec: ScreenCodec, timestamp: number): void {
    const counts = this.codec(codec);
    counts.encoded += 1;
    const inside = this.#inside[codec];
    if (!inside) return;
    while (inside.length > 0 && (inside[0] ?? 0) < timestamp) {
      inside.shift();
      counts.skipped += 1;
    }
    if (inside[0] === timestamp) inside.shift();
  }

  /** `codec`'s encoder closed: what was inside it went with it, not skipped. */
  encoderClosed(codec: ScreenCodec): void {
    this.#inside[codec] = [];
  }

  sent(codec: ScreenCodec, bytes: number, at: number): void {
    const counts = this.codec(codec);
    counts.sent += 1;
    counts.bytes += bytes;
    (this.sentAt[codec] ??= new Ring()).push(at);
  }

  /**
   * What the shell counted, sending the share itself, since it started.
   * Only the totals come, so there are no times to measure gaps by.
   */
  fromShell(shell: ShellCounts): void {
    this.counts.captured = shell.captured;
    for (const [codec, each] of Object.entries(shell.codecs) as [ScreenCodec, ShellCounts["codecs"][ScreenCodec]][]) {
      if (!each) continue;
      const counts = this.codec(codec);
      counts.sent = each.sent;
      counts.bytes = each.bytes;
      counts.lineBehind = each.lineBehind;
      counts.tooBig = each.tooBig;
    }
  }
}

/** What a watch did, since it started. */
export interface WatchCounts {
  /** Frames that reached this computer, and their bytes. */
  received: number;
  bytes: number;
  /** Let go while waiting for a key frame, after a gap or a new start. */
  waitingForKey: number;
  /** Let go because the decoder still had frames waiting: this computer behind. */
  decoderBehind: number;
  /** Decoded. */
  decoded: number;
  /** Decoded, then replaced by a newer one before the screen drew it. */
  replaced: number;
  /** Drawn on the screen. */
  drawn: number;
  /** Times the server said this computer's line was behind, and skipped it forward. */
  behind: number;
}

/** The counts for one watch, and the times its frames came and were drawn. */
export class WatchMeter {
  readonly counts: WatchCounts = { received: 0, bytes: 0, waitingForKey: 0, decoderBehind: 0, decoded: 0, replaced: 0, drawn: 0, behind: 0 };
  /** When frames arrived. */
  readonly arrivedAt = new Ring();
  /** When each arrived frame was captured on the sharer's clock, in milliseconds. */
  readonly capturedAt = new Ring();
  /** When pictures were drawn. */
  readonly drawnAt = new Ring();
  /** The format and the picture's size, once known. */
  codec: ScreenCodec | null = null;
  width = 0;
  height = 0;

  arrived(bytes: number, micros: number, at: number): void {
    this.counts.received += 1;
    this.counts.bytes += bytes;
    this.arrivedAt.push(at);
    this.capturedAt.push(micros / 1_000);
  }

  drawn(at: number): void {
    this.counts.drawn += 1;
    this.drawnAt.push(at);
  }
}

/** A share's details over the last stretch, a second or so, and since it started. */
export interface ShareReading {
  source: "page" | "shell";
  /** Who sends the frames to the server. */
  sentBy: "page" | "shell";
  fps: number;
  width: number;
  height: number;
  /** Each format being sent, first the one most watchers get. */
  codecs: { codec: ScreenCodec; hardware: boolean; sent: number }[];
  /** Frames a second from the screen. */
  captured: number;
  /** Megabits a second sent, every format together. */
  mbit: number;
  /** Frames a second dropped, by where. */
  dropped: Dropped;
  /** Frames dropped since the share started, by where. */
  droppedSince: Dropped;
  /** How evenly the first format's frames went out, over the last `GAPS_OVER_MS`. */
  sentGaps: Gaps | null;
}

/** Where a share's frames were dropped. */
export interface Dropped {
  /** Faster than the share's speed. */
  capped: number;
  /** The encoder still busy with earlier frames. */
  encoderBehind: number;
  /** The encoder skipped them itself, to stay under its rate. */
  encoderSkipped: number;
  /** The line to the server behind, or too big for it. */
  line: number;
}

function droppedOf(counts: ShareCounts, codec: ScreenCodec | undefined): Dropped {
  const each = codec ? counts.codecs[codec] : undefined;
  return {
    capped: counts.capped,
    encoderBehind: each?.encoderBehind ?? 0,
    encoderSkipped: each?.skipped ?? 0,
    line: each ? each.lineBehind + each.tooBig : 0,
  };
}

function copyShare(counts: ShareCounts): ShareCounts {
  const codecs: ShareCounts["codecs"] = {};
  for (const [codec, each] of Object.entries(counts.codecs) as [ScreenCodec, CodecCounts][]) codecs[codec] = { ...each };
  return { captured: counts.captured, capped: counts.capped, codecs };
}

/**
 * Reads a share's meter once in a while: each reading is a rate over the
 * time since the last, so the line says what's happening now.
 */
export class ShareReader {
  #last: { at: number; counts: ShareCounts } | null = null;

  constructor(readonly meter: ShareMeter) {}

  read(now: number): ShareReading {
    const meter = this.meter;
    const counts = meter.counts;
    const last = this.#last ?? { at: now - 1_000, counts: { captured: 0, capped: 0, codecs: {} } };
    const seconds = Math.max(0.001, (now - last.at) / 1_000);
    const codecs = meter.wanted.map((codec) => ({
      codec,
      hardware: meter.hardware.has(codec),
      sent: ((counts.codecs[codec]?.sent ?? 0) - (last.counts.codecs[codec]?.sent ?? 0)) / seconds,
    }));
    let bytes = 0;
    for (const codec of Object.keys(counts.codecs) as ScreenCodec[]) bytes += (counts.codecs[codec]?.bytes ?? 0) - (last.counts.codecs[codec]?.bytes ?? 0);
    const first = codecs[0]?.codec;
    const since = droppedOf(counts, first);
    const then = droppedOf(last.counts, first);
    const reading: ShareReading = {
      source: meter.source,
      sentBy: meter.sentBy,
      fps: meter.fps,
      width: meter.width,
      height: meter.height,
      codecs,
      captured: (counts.captured - last.counts.captured) / seconds,
      mbit: (bytes * 8) / seconds / 1_000_000,
      dropped: {
        capped: (since.capped - then.capped) / seconds,
        encoderBehind: (since.encoderBehind - then.encoderBehind) / seconds,
        encoderSkipped: Math.max(0, since.encoderSkipped - then.encoderSkipped) / seconds,
        line: (since.line - then.line) / seconds,
      },
      droppedSince: since,
      sentGaps: shareGaps(meter, now - GAPS_OVER_MS).sentGaps,
    };
    this.#last = { at: now, counts: copyShare(counts) };
    return reading;
  }
}

/** A watch's details over the last stretch, and since it started. */
export interface WatchReading {
  codec: ScreenCodec | null;
  width: number;
  height: number;
  /** Frames a second that arrived, and that were drawn. */
  received: number;
  drawn: number;
  mbit: number;
  /** Frames a second let go here, this computer behind or waiting for a key frame after it was. */
  droppedHere: number;
  /** Frames a second decoded but replaced before the screen drew them. */
  replaced: number;
  /** Times the server said the line was behind, since the watch started. */
  behindSince: number;
  /** How evenly pictures were drawn, frames arrived, and frames were captured on the sharer's side. */
  drawnGaps: Gaps | null;
  arrivedGaps: Gaps | null;
  capturedGaps: Gaps | null;
}

/**
 * How evenly a watch's pictures were drawn and its frames arrived after
 * `since`, and how evenly those frames had been captured on the sharer's
 * side: captured evenly but arriving in bursts is the line's doing.
 */
export function watchGaps(meter: WatchMeter, since: number): Pick<WatchReading, "drawnGaps" | "arrivedGaps" | "capturedGaps"> {
  const drawnGaps = gapsOf(meter.drawnAt.read(since));
  const arrived = meter.arrivedAt.read();
  const captured = meter.capturedAt.read();
  const from = arrived.findIndex((at) => at > since);
  if (from < 0) return { drawnGaps, arrivedGaps: null, capturedGaps: null };
  return { drawnGaps, arrivedGaps: gapsOf(arrived.slice(from)), capturedGaps: gapsOf(captured.slice(from)) };
}

/** How evenly a share's frames came from the screen after `since`, and how evenly its first format's went out. */
export function shareGaps(meter: ShareMeter, since: number): { capturedGaps: Gaps | null; sentGaps: Gaps | null } {
  const first = meter.wanted[0];
  return { capturedGaps: gapsOf(meter.capturedAt.read(since)), sentGaps: first ? gapsOf(meter.sentAt[first]?.read(since) ?? []) : null };
}

/** Reads a watch's meter once in a while, as `ShareReader` does a share's. */
export class WatchReader {
  #last: { at: number; counts: WatchCounts } | null = null;

  constructor(readonly meter: WatchMeter) {}

  read(now: number): WatchReading {
    const meter = this.meter;
    const counts = meter.counts;
    const last = this.#last ?? { at: now - 1_000, counts: { received: 0, bytes: 0, waitingForKey: 0, decoderBehind: 0, decoded: 0, replaced: 0, drawn: 0, behind: 0 } };
    const seconds = Math.max(0.001, (now - last.at) / 1_000);
    const per = (key: keyof WatchCounts) => (counts[key] - last.counts[key]) / seconds;
    const reading: WatchReading = {
      codec: meter.codec,
      width: meter.width,
      height: meter.height,
      received: per("received"),
      drawn: per("drawn"),
      mbit: (per("bytes") * 8) / 1_000_000,
      droppedHere: per("decoderBehind") + per("waitingForKey"),
      replaced: per("replaced"),
      behindSince: counts.behind,
      ...watchGaps(meter, now - GAPS_OVER_MS),
    };
    this.#last = { at: now, counts: { ...counts } };
    return reading;
  }
}

const CODEC_NAME: Readonly<Record<ScreenCodec, string>> = { av1: "AV1", avc1: "H.264", vp8: "VP8" };

function whole(value: number): string {
  return String(Math.round(value));
}

function size(width: number, height: number): string | null {
  return width > 0 && height > 0 ? `${width}×${height}` : null;
}

/**
 * Your share's details in words, for its box: what's sent, how fast, and
 * where frames are dropped, a second at a time. Numbers, since this line is
 * for reading a share that looks choppy (#1028), not for counting people.
 */
export function shareLine(reading: ShareReading): string {
  const formats = reading.codecs.map((each) => `${CODEC_NAME[each.codec]}${each.hardware ? " on the card" : ""}`).join(" and ");
  const sent = reading.codecs[0]?.sent ?? 0;
  const parts = [
    size(reading.width, reading.height),
    // Made by the desktop app itself, not its window: on Windows that's the
    // card's own path, so a test on somebody's card says which ran (#1030),
    // and whether the app sent it too or left that to its window.
    formats ? `${formats}${reading.source !== "shell" ? "" : reading.sentBy === "shell" ? ", made and sent by the app" : " by the app"}` : null,
    `${whole(reading.captured)} fps in, ${whole(sent)} sent of ${reading.fps}`,
    `${reading.mbit.toFixed(1)} Mbit/s`,
    // The desktop app's own encoder (on Linux) drops where the page can't
    // see: only the line's are known, so only they are named.
    reading.source === "shell"
      ? `dropped a second: ${whole(reading.dropped.line)} line`
      : `dropped a second: ${whole(reading.dropped.encoderBehind + reading.dropped.encoderSkipped)} encoder, ${whole(reading.dropped.line)} line, ${whole(reading.dropped.capped)} too soon`,
  ];
  return parts.filter((part) => part !== null).join(" · ");
}

/** A watched screen's details in words: what arrives, what's drawn, how evenly, and what's dropped. */
export function watchLine(reading: WatchReading): string {
  const gaps = reading.drawnGaps;
  const parts = [
    size(reading.width, reading.height),
    reading.codec ? CODEC_NAME[reading.codec] : null,
    `${whole(reading.received)} fps in, ${whole(reading.drawn)} shown`,
    `${reading.mbit.toFixed(1)} Mbit/s`,
    gaps ? `gaps ${whole(gaps.median)}, ${whole(gaps.p95)}, ${whole(gaps.p99)} ms` : null,
    `dropped a second: ${whole(reading.droppedHere + reading.replaced)} here${reading.behindSince > 0 ? `, line behind ${reading.behindSince}×` : ""}`,
  ];
  return parts.filter((part) => part !== null).join(" · ");
}
