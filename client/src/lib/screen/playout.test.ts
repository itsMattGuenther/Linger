import { describe, expect, it } from "vitest";
import { gapsOf } from "./details";
import { MOST_HELD, Playout } from "./playout";

/**
 * The bar for smooth (#1029, from #1028): at 60 fps, at least 57 pictures
 * shown a second, and 99 in 100 gaps between shown pictures under 25 ms, so
 * at most 1 picture in 100 misses its screen refresh. Checked here on
 * frames' timings as lines deliver them, played through a screen that
 * refreshes at 60 Hz; `scripts/screen-loop.mjs` checks it in the engines.
 */
const BEHIND_MS = 80;
const FRAME_MS = 1_000 / 60;
const REFRESH_MS = 1_000 / 60;
/** How long a picture takes to decode: 1080p in software, on a busy page. */
const DECODE_MS = 6;

/** One frame: when it was captured on the sharer's clock, and when it came here, in milliseconds. */
interface Frame {
  stamp: number;
  came: number;
  /** A key frame made again from a picture already sent, with its stamp. */
  again?: boolean;
}

/** A repeatable random number from 0 to 1. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** `seconds` of a 60 fps screen, each capture up to `jitterMs` late, as a page's timers are. */
function captured(seconds: number, jitterMs: number, seed = 1): number[] {
  const random = seeded(seed);
  return Array.from({ length: Math.round(seconds * 60) }, (_, at) => 1_000 + at * FRAME_MS + random() * jitterMs);
}

/** A steady line: each frame comes 10 ms after it was captured, give or take 2. */
function steady(stamps: number[], seed = 2): Frame[] {
  const random = seeded(seed);
  return stamps.map((stamp) => ({ stamp, came: stamp + 10 + random() * 2 }));
}

/**
 * A line that delivers in bursts, as `screen-measure.mjs`'s does: what the
 * server sent goes out every `burstMs`, up to `mbit` megabits a second.
 * Frames are 12.5 KB (6 Mbit/s at 60 fps), and a key frame ten times that
 * every `keyEvery` frames.
 */
function bursty(stamps: number[], { burstMs = 50, mbit = 10, keyEvery = 0, phase = 0 } = {}): Frame[] {
  const perBurst = (mbit * 1_000_000 * burstMs) / 8 / 1_000;
  let burst = phase;
  let room = perBurst;
  return stamps.map((stamp, at) => {
    let bytes = keyEvery > 0 && at % keyEvery === 0 ? 125_000 : 12_500;
    // The first burst after the frame reached the line.
    const ready = stamp + 2;
    if (burst < ready) {
      burst += Math.ceil((ready - burst) / burstMs) * burstMs;
      room = perBurst;
    }
    while (bytes > room) {
      bytes -= room;
      burst += burstMs;
      room = perBurst;
    }
    room -= bytes;
    return { stamp, came: burst };
  });
}

interface Played {
  drawn: number[];
  /** Stamps drawn, in order. */
  stamps: number[];
  skipped: number;
  repeats: number;
  mostHeld: number;
  /** The longest a drawn picture waited after its frame came. */
  longestWait: number;
}

/**
 * Plays `frames` through a playout as the watcher does: each comes, is
 * decoded one after another, and the screen refreshes every 60th of a
 * second from `phase`, taking the next picture. `drawFrom` is when the
 * screen starts refreshing (a page out of sight doesn't), and `refreshes`
 * whether it does at all.
 */
function play(frames: Frame[], { phase = 0, behindMs = BEHIND_MS, drawFrom = 0, refreshes = true } = {}): Played {
  type Event = { at: number; order: number; run: () => void };
  const events: Event[] = [];
  const played: Played = { drawn: [], stamps: [], skipped: 0, repeats: 0, mostHeld: 0, longestWait: 0 };
  const came = new Map<number, number>();
  const playout = new Playout<number>(behindMs, (_, skipped) => {
    if (skipped) played.skipped += 1;
    else played.repeats += 1;
  });
  let decoded = 0;
  frames.forEach((frame, index) => {
    events.push({ at: frame.came, order: 0, run: () => playout.came(frame.stamp, frame.came) });
    decoded = Math.max(decoded, frame.came) + DECODE_MS;
    const at = decoded;
    events.push({
      at,
      order: 1,
      run: () => {
        came.set(index, frame.came);
        playout.add(index, frame.stamp, at);
        played.mostHeld = Math.max(played.mostHeld, playout.size);
      },
    });
  });
  const end = (frames[frames.length - 1]?.came ?? 0) + 500;
  if (refreshes) for (let at = Math.max(drawFrom, phase); at < end; at += REFRESH_MS) {
    const now = at;
    events.push({
      at: now,
      order: 2,
      run: () => {
        const picture = playout.next(now);
        if (picture === null) return;
        played.drawn.push(now);
        played.stamps.push(frames[picture]?.stamp ?? 0);
        played.longestWait = Math.max(played.longestWait, now - (came.get(picture) ?? now));
      },
    });
  }
  events.sort((a, b) => a.at - b.at || a.order - b.order);
  for (const event of events) event.run();
  return played;
}

/** Shown a second and the 99th in 100 gap, over the stretch the frames were captured in. */
function measured(played: Played, frames: Frame[]): { fps: number; p99: number } {
  const seconds = ((frames[frames.length - 1]?.stamp ?? 0) - (frames[0]?.stamp ?? 0)) / 1_000;
  // The first second settles, as screen-loop.mjs waits before it measures.
  const from = (played.drawn[0] ?? 0) + 1_000;
  const drawn = played.drawn.filter((at) => at >= from);
  return { fps: drawn.length / (seconds - 1), p99: gapsOf(drawn)?.p99 ?? Number.POSITIVE_INFINITY };
}

describe("a watched screen's pictures, drawn at the pace they were captured (#1029)", () => {
  it("meet the bar on a steady line, whatever the screen's refresh falls against the frames", () => {
    const frames = steady(captured(15, 3));
    for (let phase = 0; phase < REFRESH_MS; phase += 2) {
      const result = measured(play(frames, { phase }), frames);
      expect(result.fps, `phase ${phase}`).toBeGreaterThanOrEqual(57);
      expect(result.p99, `phase ${phase}`).toBeLessThan(25);
    }
  });

  it("meet the bar on a line that delivers every 50 ms, and drawn as they came they don't (#1028)", () => {
    const stamps = captured(15, 3);
    for (const phase of [0, 13, 29, 41]) {
      const frames = bursty(stamps, { phase });
      const result = measured(play(frames, { phase: phase / 3 }), frames);
      expect(result.fps, `phase ${phase}`).toBeGreaterThanOrEqual(57);
      expect(result.p99, `phase ${phase}`).toBeLessThan(25);
      // Held for no time, a picture is due as the quickest frame came: the rest come late, and are skipped.
      const asItCame = measured(play(frames, { phase: phase / 3, behindMs: 0 }), frames);
      expect(asItCame.p99 >= 25 || asItCame.fps < 57, `phase ${phase}`).toBe(true);
    }
  });

  it("meet the bar on that line with a key frame ten times the size every ten seconds, and catch up after each", () => {
    const frames = bursty(captured(15, 3), { keyEvery: 600, phase: 7 });
    const played = play(frames, { phase: 5 });
    const result = measured(played, frames);
    expect(result.fps).toBeGreaterThanOrEqual(57);
    expect(result.p99).toBeLessThan(25);
    // The frames behind a key frame come late; a second on, the picture is back to the time behind.
    const key = frames[600]?.came ?? 0;
    const quickest = Math.min(...frames.map((frame) => frame.came - frame.stamp));
    const settled = played.drawn.findIndex((at) => at > key + 1_000);
    expect((played.drawn[settled] ?? 0) - (played.stamps[settled] ?? 0)).toBeLessThan(quickest + BEHIND_MS + 2 * REFRESH_MS);
  });

  it("are drawn in the order they were captured, and none waits much past the time behind", () => {
    const frames = bursty(captured(5, 3), { phase: 21 });
    const played = play(frames, { phase: 3 });
    expect(played.stamps).toEqual([...played.stamps].sort((a, b) => a - b));
    expect(played.longestWait).toBeLessThan(BEHIND_MS + 2 * REFRESH_MS);
  });

  it("show a key frame made again from a picture already shown only once, and keep the pace", () => {
    const frames = steady(captured(10, 3));
    // Somebody started watching: the sharer made its newest picture again as a key frame, with its stamp.
    const again: Frame[] = [];
    frames.forEach((frame, at) => {
      again.push(frame);
      if (at % 120 === 60) again.push({ stamp: frame.stamp, came: frame.came + 3, again: true });
    });
    const played = play(again);
    expect(played.repeats).toBe(5);
    expect(new Set(played.stamps).size).toBe(played.stamps.length);
    const result = measured(played, again);
    expect(result.fps).toBeGreaterThanOrEqual(57);
    expect(result.p99).toBeLessThan(25);
  });

  it("follow the sharer's clock starting again, without a stall, and keep smoothing", () => {
    const before = bursty(captured(3, 3), { phase: 9 });
    const last = before[before.length - 1]?.came ?? 0;
    // The same line, the stamps an hour back.
    const after = bursty(captured(5, 3, 7), { phase: 9 }).map((frame) => ({ stamp: frame.stamp - 3_600_000, came: frame.came - 1_000 + last + 50 }));
    const played = play([...before, ...after]);
    expect(gapsOf(played.drawn.filter((at) => at > last))?.max ?? Number.POSITIVE_INFINITY).toBeLessThan(BEHIND_MS + 3 * REFRESH_MS);
    const settled = played.drawn.filter((at) => at > last + 500);
    expect(settled.length / ((after[after.length - 1]?.came ?? 0) - last - 500) * 1_000).toBeGreaterThanOrEqual(57);
    expect(gapsOf(settled)?.p99 ?? Number.POSITIVE_INFINITY).toBeLessThan(25);
  });

  it("take the clock stepping back less than a second as starting again, not as pictures already shown", () => {
    const before = bursty(captured(3, 3), { phase: 9 });
    const last = before[before.length - 1];
    // The sharer's frames start again 0.6 s back on its clock, as a pipeline built again can.
    const after = bursty(captured(3, 3, 5), { phase: 9 }).map((frame) => ({ stamp: frame.stamp - 1_000 + (last?.stamp ?? 0) - 600, came: frame.came - 1_000 + (last?.came ?? 0) + 50 }));
    const played = play([...before, ...after]);
    expect(played.repeats).toBe(0);
    const from = last?.came ?? 0;
    expect(gapsOf(played.drawn.filter((at) => at > from))?.max ?? Number.POSITIVE_INFINITY).toBeLessThan(BEHIND_MS + 3 * REFRESH_MS);
    const settled = played.drawn.filter((at) => at > from + 500);
    expect(gapsOf(settled)?.p99 ?? Number.POSITIVE_INFINITY).toBeLessThan(25);
  });

  it("follow two computers' clocks drifting apart, and keep smoothing", () => {
    // The sharer's clock two thousandths slow: each frame comes a little later than the last would say, 120 ms over a minute.
    const frames = bursty(captured(60, 3), { phase: 17 }).map((frame) => ({ stamp: frame.stamp, came: frame.came + (2 * (frame.stamp - 1_000)) / 1_000 }));
    const played = play(frames, { phase: 4 });
    const start = frames[frames.length - 600]?.came ?? 0;
    const drawn = played.drawn.filter((at) => at >= start);
    expect(drawn.length / 10).toBeGreaterThanOrEqual(57);
    expect(gapsOf(drawn)?.p99 ?? Number.POSITIVE_INFINITY).toBeLessThan(25);
  });

  it("hold only a few while nothing draws, and let go of every picture that isn't drawn", () => {
    const frames = steady(captured(4, 3));
    let given = 0;
    let goneOrDrawn = 0;
    const playout = new Playout<number>(BEHIND_MS, () => {
      goneOrDrawn += 1;
    });
    for (const [index, frame] of frames.entries()) {
      playout.came(frame.stamp, frame.came);
      playout.add(index, frame.stamp, frame.came + DECODE_MS);
      given += 1;
      expect(playout.size).toBeLessThanOrEqual(MOST_HELD);
    }
    // The page back in sight: the next refresh draws one, and the rest are let go as they fall behind it.
    const end = (frames[frames.length - 1]?.came ?? 0) + 1_000;
    while (playout.next(end) !== null) goneOrDrawn += 1;
    expect(playout.size).toBe(0);
    expect(goneOrDrawn).toBe(given);
  });

  it("hold at most MOST_HELD from a sharer sending far more frames than any screen draws", () => {
    let gone = 0;
    const playout = new Playout<number>(BEHIND_MS, () => {
      gone += 1;
    });
    for (let at = 0; at < 1_000; at += 1) {
      playout.came(at, at + 10);
      playout.add(at, at, at + 12);
      expect(playout.size).toBeLessThanOrEqual(MOST_HELD);
    }
    expect(gone + playout.size).toBe(1_000);
  });

  it("let go of everything held when cleared, and draw the next share's first picture without waiting on the last's clock", () => {
    const gone: number[] = [];
    const playout = new Playout<number>(BEHIND_MS, (picture) => gone.push(picture));
    playout.came(1_000, 1_010);
    playout.add(1, 1_000, 1_016);
    playout.add(2, 1_016, 1_032);
    playout.clear();
    expect(gone).toEqual([1, 2]);
    expect(playout.size).toBe(0);
    // Another share, on another clock, with stamps that came before.
    playout.add(3, 5, 2_000);
    expect(playout.next(2_001)).toBe(3);
  });

  it("draw a picture whose frame came at once, before anything else came to set the clock", () => {
    const playout = new Playout<string>(BEHIND_MS, () => undefined);
    playout.add("first", 42, 100);
    expect(playout.next(101)).toBe("first");
  });
});
