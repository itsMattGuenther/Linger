import { describe, expect, it } from "vitest";
import { FRAME_HEADER_BYTES, packFrame, readFrame } from "./frames";
import { closingOf, readSaid, retryAfter } from "./socket";
import { bitsFor, encoderConfig, fitWithin, h264For, offeredQualities, screenSpeed } from "./presets";

describe("a screen frame (PROTOCOL §8)", () => {
  it("is a 12-byte header and the picture, the same both ways", () => {
    const picture = new Uint8Array([9, 8, 7]);
    const packed = packFrame("avc1", true, 1_234_567, picture);
    expect(packed.byteLength).toBe(FRAME_HEADER_BYTES + 3);
    expect([...new Uint8Array(packed, 0, 4)]).toEqual([1, 2, 1, 0]);
    const read = readFrame(packed);
    expect(read).not.toBeNull();
    expect(read?.codec).toBe("avc1");
    expect(read?.key).toBe(true);
    expect(read?.micros).toBe(1_234_567);
    expect([...(read?.data ?? [])]).toEqual([9, 8, 7]);
    expect(readFrame(packFrame("vp8", false, 0, picture))?.codec).toBe("vp8");
    // AV1 is format 3 (#1032), as the server numbers it.
    const av1 = packFrame("av1", true, 0, picture);
    expect(new Uint8Array(av1)[1]).toBe(3);
    expect(readFrame(av1)?.codec).toBe("av1");
  });

  it("reads nothing from a header alone, another version, or a format it doesn't know", () => {
    expect(readFrame(new ArrayBuffer(FRAME_HEADER_BYTES))).toBeNull();
    const other = packFrame("vp8", false, 0, new Uint8Array([1]));
    new DataView(other).setUint8(0, 2);
    expect(readFrame(other)).toBeNull();
    const unknown = packFrame("vp8", false, 0, new Uint8Array([1]));
    new DataView(unknown).setUint8(1, 9);
    expect(readFrame(unknown)).toBeNull();
  });
});

describe("a share's size and settings", () => {
  it("fits 1920×1080 with its shape kept, never bigger, in even numbers", () => {
    expect(fitWithin(3840, 2160, 1920, 1080)).toEqual({ width: 1920, height: 1080 });
    expect(fitWithin(2560, 1440, 1920, 1080)).toEqual({ width: 1920, height: 1080 });
    // An ultrawide keeps its width to 1920 and is shorter.
    expect(fitWithin(3440, 1440, 1920, 1080)).toEqual({ width: 1920, height: 802 });
    // A small window stays its own size, made even.
    expect(fitWithin(801, 601, 1920, 1080)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(0, 0, 1920, 1080)).toEqual({ width: 2, height: 2 });
  });

  it("asks less at 30 frames a second than at 60, and H.264 in Annex B", () => {
    const low = screenSpeed("low", false);
    const high = screenSpeed("high", false);
    expect(low.bitrate).toBeLessThan(high.bitrate);
    // Low quality is 720p and High 1080p (#732), as the shell's are.
    expect([low.fps, low.maxWidth, low.maxHeight, low.bitrate]).toEqual([30, 1280, 720, 2_500_000]);
    expect([high.fps, high.maxWidth, high.maxHeight, high.bitrate]).toEqual([60, 1920, 1080, 6_000_000]);
    const avc = encoderConfig("avc1", high, 1920, 1080, true);
    expect(avc.avc).toEqual({ format: "annexb" });
    expect(avc.hardwareAcceleration).toBe("prefer-hardware");
    expect(avc.framerate).toBe(60);
    expect(avc.bitrate).toBe(6_000_000);
    const vp8 = encoderConfig("vp8", low, 1280, 720, false);
    expect(vp8.avc).toBeUndefined();
    expect(vp8.latencyMode).toBe("realtime");
  });

  it("sends a server from before exactly what it took then (#1031)", () => {
    // Its ceiling is 10 Mbit/s and 1 MiB a frame: Low and High as they were.
    for (const quality of ["low", "high"] as const) {
      const speed = screenSpeed(quality, false);
      expect(speed.bitrate).toBeLessThanOrEqual(6_000_000);
      expect(speed.frameBytes).toBe(1024 * 1024);
      expect(speed.mostWaiting).toBe(1_500_000);
    }
    expect(offeredQualities(null, "original")).toEqual(["high", "low"]);
    expect(offeredQualities(undefined, "original")).toEqual(["high", "low"]);
  });

  it("offers up to what the server allows, and Best and Original only where the card makes them (#1031)", () => {
    expect(offeredQualities("original", "original")).toEqual(["original", "best", "high", "low"]);
    expect(offeredQualities("best", "original")).toEqual(["best", "high", "low"]);
    expect(offeredQualities("original", "best")).toEqual(["best", "high", "low"]);
    expect(offeredQualities("original", "high")).toEqual(["high", "low"]);
    expect(offeredQualities("high", "original")).toEqual(["high", "low"]);
    // A host keeping shares to Low: Low alone.
    expect(offeredQualities("low", "original")).toEqual(["low"]);
    // An option from a later server this app doesn't know: as a server from before.
    expect(offeredQualities("medium", "original")).toEqual(["high", "low"]);
  });

  it("sends by the picture's size, not the option's name (#1031)", () => {
    const original = screenSpeed("original", true);
    expect([original.fps, original.maxWidth, original.maxHeight]).toEqual([60, 3840, 2160]);
    expect([screenSpeed("best", true).maxWidth, screenSpeed("best", true).maxHeight]).toEqual([2560, 1440]);
    // A 1080p screen at Original size goes at 1080p's rate.
    expect(encoderConfig("avc1", original, 1920, 1080, true).bitrate).toBe(8_000_000);
    expect(encoderConfig("avc1", original, 2560, 1440, true).bitrate).toBe(12_000_000);
    expect(encoderConfig("avc1", original, 3840, 2160, true).bitrate).toBe(20_000_000);
    // High to a newer server: 8; Low stays 2.5 everywhere.
    expect(screenSpeed("high", true).bitrate).toBe(8_000_000);
    expect(bitsFor(30, 1280, 720, true)).toBe(2_500_000);
    // Each under the server's own ceiling for it (`ScreenQuality::ceiling`).
    expect(screenSpeed("high", true).bitrate).toBeLessThanOrEqual(10_000_000);
    expect(screenSpeed("best", true).bitrate).toBeLessThanOrEqual(20_000_000);
    expect(original.bitrate).toBeLessThanOrEqual(30_000_000);
    // The bigger frames, which only a newer server takes.
    expect([original.frameBytes, screenSpeed("best", true).frameBytes]).toEqual([4 * 1024 * 1024, 4 * 1024 * 1024]);
  });

  it("asks the encoder for an H.264 level that holds the picture (#1031)", () => {
    expect(h264For(1920, 1080, 60)).toBe("avc1.42E02A");
    expect(h264For(1280, 720, 30)).toBe("avc1.42E02A");
    expect(h264For(2560, 1440, 60)).toBe("avc1.42E033");
    expect(h264For(3440, 1440, 60)).toBe("avc1.42E034");
    expect(h264For(3840, 2160, 60)).toBe("avc1.42E034");
    expect(encoderConfig("avc1", screenSpeed("original", true), 3840, 2160, true).codec).toBe("avc1.42E034");
    expect(encoderConfig("vp8", screenSpeed("high", true), 1920, 1080, false).codec).toBe("vp8");
  });
});

describe("the screen socket's words", () => {
  it("reads the server's closing codes", () => {
    expect([4001, 4002, 4003, 4004, 4005, 4006, 4007, 4008, 4009, 1006].map(closingOf)).toEqual([
      "not-signed-in",
      "not-in-voice",
      "room-full",
      "nothing-to-watch",
      "bad-hello",
      "replaced",
      "ended",
      "off",
      "busy",
      "dropped",
    ]);
  });

  it("reads only JSON with an op, and backs off up to 8 s", () => {
    expect(readSaid('{"op":"want","codecs":["vp8"]}')).toEqual({ op: "want", codecs: ["vp8"] });
    expect(readSaid("not json")).toBeNull();
    expect(readSaid('{"codecs":[]}')).toBeNull();
    expect(readSaid(new ArrayBuffer(2))).toBeNull();
    expect([0, 1, 2, 3, 9].map(retryAfter)).toEqual([1_000, 2_000, 4_000, 8_000, 8_000]);
  });
});
