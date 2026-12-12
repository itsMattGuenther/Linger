import { describe, expect, it } from "vitest";
import { GAPS_OVER_MS, gapsOf, Ring, RING, ShareMeter, ShareReader, shareLine, WatchMeter, WatchReader, watchLine } from "./details";

describe("a ring of times", () => {
  it("keeps the newest RING, oldest first", () => {
    const ring = new Ring();
    for (let at = 1; at <= RING + 5; at += 1) ring.push(at);
    const kept = ring.read();
    expect(kept).toHaveLength(RING);
    expect(kept[0]).toBe(6);
    expect(kept[RING - 1]).toBe(RING + 5);
  });

  it("reads only the times after `since`", () => {
    const ring = new Ring();
    for (const at of [10, 20, 30, 40]) ring.push(at);
    expect(ring.read(20)).toEqual([30, 40]);
  });
});

describe("gaps between times", () => {
  it("needs two times for a gap", () => {
    expect(gapsOf([])).toBeNull();
    expect(gapsOf([5])).toBeNull();
  });

  it("an even 60 fps is 17 ms every time", () => {
    const times = Array.from({ length: 61 }, (_, at) => at * 16.7);
    const gaps = gapsOf(times);
    expect(gaps?.count).toBe(60);
    expect(gaps?.median).toBeCloseTo(16.7);
    expect(gaps?.p99).toBeCloseTo(16.7);
  });

  it("a stall shows in the tail, not the middle: each percentile is a gap that happened", () => {
    // 98 even gaps, then two of 100 ms.
    const times = [0];
    for (let at = 0; at < 98; at += 1) times.push((times[times.length - 1] ?? 0) + 16);
    times.push((times[times.length - 1] ?? 0) + 100, (times[times.length - 1] ?? 0) + 200);
    const gaps = gapsOf(times);
    expect(gaps?.median).toBe(16);
    expect(gaps?.p95).toBe(16);
    expect(gaps?.p99).toBe(100);
    expect(gaps?.max).toBe(100);
  });
});

describe("a share's details", () => {
  it("reads what went out a second, and where the rest were dropped", () => {
    const meter = new ShareMeter(60, new Set(["avc1"]), "page");
    meter.wanted = ["avc1"];
    meter.width = 1920;
    meter.height = 1080;
    const reader = new ShareReader(meter);
    reader.read(0);
    // A second: 60 pictures in, 2 too soon, 3 with the encoder busy, the
    // encoder handed 55 and giving back 50 (it skipped every tenth), 1
    // skipped for the line, 49 sent.
    for (let at = 0; at < 60; at += 1) meter.captured(at * 16.7);
    meter.counts.capped = 2;
    const counts = meter.codec("avc1");
    counts.encoderBehind = 3;
    for (let at = 1; at <= 55; at += 1) meter.encoding("avc1", at);
    for (let at = 1; at <= 55; at += 1) if (at % 10 !== 0) meter.encoded("avc1", at);
    counts.lineBehind = 1;
    for (let at = 0; at < 49; at += 1) meter.sent("avc1", 12_500, at * 20);
    const reading = reader.read(1_000);
    expect(reading.captured).toBe(60);
    expect(reading.codecs).toEqual([{ codec: "avc1", hardware: true, sent: 49 }]);
    expect(reading.mbit).toBeCloseTo(4.9);
    expect(reading.dropped).toEqual({ capped: 2, encoderBehind: 3, encoderSkipped: 5, line: 1 });
    expect(reading.sentGaps?.median).toBe(20);
    expect(shareLine(reading)).toBe("1920×1080 · H.264 on the card · 60 fps in, 49 sent of 60 · 4.9 Mbit/s · dropped a second: 8 encoder, 1 line, 2 too soon");
    // The next second, nothing new: the rates are the second's, the totals since it started.
    const quiet = reader.read(2_000);
    expect(quiet.captured).toBe(0);
    expect(quiet.dropped).toEqual({ capped: 0, encoderBehind: 0, encoderSkipped: 0, line: 0 });
    expect(quiet.droppedSince).toEqual({ capped: 2, encoderBehind: 3, encoderSkipped: 5, line: 1 });
  });

  it("counts a frame the encoder skipped once a later one comes back, never one still inside it (#1028)", () => {
    const meter = new ShareMeter(60, new Set(), "page");
    meter.wanted = ["vp8"];
    const reader = new ShareReader(meter);
    reader.read(0);
    // Three handed over and none back yet: inside the encoder, not skipped.
    for (const at of [1, 2, 3]) meter.encoding("vp8", at);
    expect(reader.read(1_000).dropped.encoderSkipped).toBe(0);
    // 1 and 3 come back: 2 was skipped.
    meter.encoded("vp8", 1);
    meter.encoded("vp8", 3);
    expect(reader.read(2_000).dropped.encoderSkipped).toBe(1);
    // An encoder closed with a frame inside didn't skip it.
    meter.encoding("vp8", 4);
    meter.encoderClosed("vp8");
    meter.encoding("vp8", 5);
    meter.encoded("vp8", 5);
    // The same picture sent again comes back twice, and nothing was skipped.
    meter.encoding("vp8", 5);
    meter.encoding("vp8", 5);
    meter.encoded("vp8", 5);
    meter.encoded("vp8", 5);
    expect(meter.codec("vp8").skipped).toBe(1);
  });

  it("leaves out the size it doesn't know, and says each format sent", () => {
    const meter = new ShareMeter(30, new Set(), "shell");
    meter.wanted = ["vp8", "avc1"];
    const line = shareLine(new ShareReader(meter).read(1_000));
    expect(line.startsWith("VP8 and H.264 by the app · 0 fps in, 0 sent of 30")).toBe(true);
  });

  it("reads what the desktop app sent on its own socket from its counts, and says it sent them (#1030)", () => {
    const meter = new ShareMeter(60, new Set(["avc1"]), "shell");
    meter.wanted = ["avc1"];
    meter.sentBy = "shell";
    const reader = new ShareReader(meter);
    meter.fromShell({ captured: 60, codecs: { avc1: { sent: 50, bytes: 500_000, lineBehind: 4, tooBig: 1 } } });
    reader.read(0);
    meter.fromShell({ captured: 120, codecs: { avc1: { sent: 108, bytes: 1_250_000, lineBehind: 6, tooBig: 2 } } });
    const reading = reader.read(1_000);
    expect(reading.captured).toBe(60);
    expect(reading.codecs).toEqual([{ codec: "avc1", hardware: true, sent: 58 }]);
    expect(reading.mbit).toBeCloseTo(6);
    expect(reading.dropped.line).toBe(3);
    expect(reading.droppedSince.line).toBe(8);
    expect(shareLine(reading)).toBe("H.264 on the card, made and sent by the app · 60 fps in, 58 sent of 60 · 6.0 Mbit/s · dropped a second: 3 line");
  });

  it("names only the drops it can see when the desktop app encodes, never a 0 for ones it can't (#1028)", () => {
    const meter = new ShareMeter(30, new Set(), "shell");
    meter.wanted = ["vp8"];
    const line = shareLine(new ShareReader(meter).read(1_000));
    expect(line.endsWith(" · dropped a second: 0 line")).toBe(true);
    expect(line).not.toContain("encoder");
    expect(line).not.toContain("too soon");
  });
});

describe("a watch's details", () => {
  it("reads what arrived and was shown a second, and how evenly", () => {
    const meter = new WatchMeter();
    meter.codec = "avc1";
    meter.width = 1920;
    meter.height = 1080;
    const reader = new WatchReader(meter);
    reader.read(0);
    // 60 arrive in two bursts a second, captured evenly; 58 drawn, 2 replaced.
    for (let at = 0; at < 60; at += 1) meter.arrived(10_000, at * 16_667, at < 30 ? 100 : 600);
    for (let at = 0; at < 58; at += 1) meter.drawn(at * 16.7);
    meter.counts.replaced = 2;
    meter.counts.behind = 1;
    const reading = reader.read(1_000);
    expect(reading.received).toBe(60);
    expect(reading.drawn).toBe(58);
    expect(reading.mbit).toBeCloseTo(4.8);
    expect(reading.replaced).toBe(2);
    // Captured evenly, arriving in bursts: the line's doing, not the sharer's.
    expect(reading.capturedGaps?.p99).toBeCloseTo(16.667, 2);
    expect(reading.arrivedGaps?.max).toBe(500);
    expect(reading.arrivedGaps?.median).toBe(0);
    expect(watchLine(reading)).toBe("1920×1080 · H.264 · 60 fps in, 58 shown · 4.8 Mbit/s · gaps 17, 17, 17 ms · dropped a second: 2 here, line behind 1×");
  });

  it("measures gaps over the last few seconds, not the whole ring", () => {
    const meter = new WatchMeter();
    const reader = new WatchReader(meter);
    // A stall long ago, then an even stretch.
    meter.drawn(0);
    meter.drawn(1_000);
    for (let at = 1; at <= 60; at += 1) meter.drawn(10_000 + at * 16);
    const reading = reader.read(10_000 + 61 * 16);
    expect(reading.drawnGaps?.max).toBe(16);
    expect(GAPS_OVER_MS).toBeLessThan(9_000);
  });
});
