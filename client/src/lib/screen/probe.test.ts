import { afterEach, describe, expect, it, vi } from "vitest";

// What the Linux app's shell says (`shell.ts`), stood in for.
const shell = vi.hoisted(() => ({ through: false, may: false, mac: false, shares: null as boolean | null, plays: true, biggest: "high", bigAnswer: null as Promise<string> | null }));
vi.mock("./shell", () => ({
  sharesThroughShell: () => shell.through,
  mayShareThroughShell: () => shell.may,
  sharesFromMac: () => shell.mac,
  shellShares: () => shell.shares,
  shellPlays: () => Promise.resolve(shell.plays),
  shellBiggest: () => shell.bigAnswer ?? Promise.resolve(shell.biggest),
  onShellAnswer: () => () => undefined,
}));

const { biggestHere, forgetProbes, holdsToHardware, makeable, playable, sharesFromHere } = await import("./probe");
const { screenSpeed } = await import("./presets");

/** An engine with the picker and WebCodecs, under a user agent. */
function engine(userAgent: string): void {
  vi.stubGlobal("navigator", { userAgent, mediaDevices: { getDisplayMedia: () => undefined } });
  vi.stubGlobal("VideoEncoder", function VideoEncoder() {});
  vi.stubGlobal("VideoDecoder", function VideoDecoder() {});
  vi.stubGlobal("EncodedVideoChunk", function EncodedVideoChunk() {});
}

const LINUX = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const EDGE = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9 Pro Build/AP3A.241105.008; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.81 Mobile Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";

afterEach(() => {
  vi.unstubAllGlobals();
  forgetProbes();
  shell.through = false;
  shell.may = false;
  shell.mac = false;
  shell.shares = null;
  shell.plays = true;
  shell.biggest = "high";
  shell.bigAnswer = null;
});

describe("where Share is offered (SPEC §4.20, #360)", () => {
  it("is the Windows app, for now", () => {
    engine("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36 Edg/141.0");
    expect(sharesFromHere()).toBe(true);
  });

  it("is the Windows app through its shell where the page couldn't, once the shell says it can (#1030)", () => {
    vi.stubGlobal("navigator", { userAgent: "Windows NT 10.0", mediaDevices: {} });
    shell.may = true;
    expect(sharesFromHere()).toBe(false);
    shell.shares = true;
    expect(sharesFromHere()).toBe(true);
  });

  it("is the Linux app once its shell says it can capture the screen (T-1907)", () => {
    engine(LINUX);
    shell.through = true;
    // Not until the shell has answered.
    expect(sharesFromHere()).toBe(false);
    shell.shares = true;
    expect(sharesFromHere()).toBe(true);
  });

  it("isn't the Linux app where the shell can't: no portal, or no GStreamer plugins for it", () => {
    engine(LINUX);
    shell.through = true;
    shell.shares = false;
    expect(sharesFromHere()).toBe(false);
    // Nor Linux in a browser, which has no shell.
    shell.through = false;
    shell.shares = true;
    expect(sharesFromHere()).toBe(false);
  });

  it("is the Mac app once its shell says it can: macOS 14 and an encoder that works (#1062)", () => {
    engine(MAC);
    shell.mac = true;
    // Not until the shell has answered, and never where it says no.
    expect(sharesFromHere()).toBe(false);
    shell.shares = false;
    expect(sharesFromHere()).toBe(false);
    shell.shares = true;
    expect(sharesFromHere()).toBe(true);
  });

  it("isn't a browser on a Mac, which has no shell, or an Android phone", () => {
    engine(MAC);
    shell.shares = true;
    expect(sharesFromHere()).toBe(false);
    engine("Mozilla/5.0 (Linux; Android 16; Pixel 11 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Mobile Safari/537.36");
    expect(sharesFromHere()).toBe(false);
  });

  it("isn't an engine without the picker or WebCodecs, even on Windows", () => {
    vi.stubGlobal("navigator", { userAgent: "Windows NT 10.0", mediaDevices: {} });
    expect(sharesFromHere()).toBe(false);
  });
});

describe("what the app plays (SPEC §4.20)", () => {
  /** WebCodecs whose decoder plays everything, counting what it's asked. */
  function decoder(): { asked: string[] } {
    const asked: string[] = [];
    engine(LINUX);
    vi.stubGlobal(
      "VideoDecoder",
      Object.assign(function VideoDecoder() {}, {
        isConfigSupported: (config: { codec: string }) => {
          asked.push(config.codec);
          return Promise.resolve({ supported: true });
        },
      }),
    );
    return { asked };
  }

  it("is what WebKit's decoder says it plays", async () => {
    const { asked } = decoder();
    shell.through = true;
    expect(await playable()).toEqual(["avc1", "vp8"]);
    expect(asked).toEqual(["avc1.42E02A", "vp8"]);
  });

  it("has AV1 first where the engine plays it on the graphics card, and never in the Linux app (#1032)", async () => {
    const asked: string[] = [];
    engine(EDGE);
    vi.stubGlobal(
      "VideoDecoder",
      Object.assign(function VideoDecoder() {}, {
        isConfigSupported: (config: VideoDecoderConfig) => {
          asked.push(`${config.codec} ${config.hardwareAcceleration ?? "no-preference"}`);
          return Promise.resolve({ supported: true });
        },
      }),
    );
    expect(await playable()).toEqual(["av1", "avc1", "vp8"]);
    expect(asked).toEqual(["av01.0.13M.08 prefer-hardware", "avc1.42E02A no-preference", "vp8 no-preference"]);
    // The Linux app's WebKit plays on the processor (#730): never asked.
    forgetProbes();
    asked.length = 0;
    shell.through = true;
    expect(await playable()).toEqual(["avc1", "vp8"]);
    expect(asked.some((one) => one.startsWith("av01"))).toBe(false);
  });

  it("has no AV1 where the engine would play it only on the processor (#1032)", async () => {
    engine(EDGE);
    vi.stubGlobal(
      "VideoDecoder",
      Object.assign(function VideoDecoder() {}, {
        isConfigSupported: (config: VideoDecoderConfig) => Promise.resolve({ supported: !config.codec.startsWith("av01") || config.hardwareAcceleration !== "prefer-hardware" }),
      }),
    );
    expect(await playable()).toEqual(["avc1", "vp8"]);
  });

  it("never asks WebKit for AV1, which needn't hold to playing it on the graphics card (#1032)", async () => {
    for (const userAgent of [IPHONE, MAC]) {
      forgetProbes();
      const asked: string[] = [];
      engine(userAgent);
      vi.stubGlobal(
        "VideoDecoder",
        Object.assign(function VideoDecoder() {}, {
          isConfigSupported: (config: VideoDecoderConfig) => {
            asked.push(config.codec);
            return Promise.resolve({ supported: true });
          },
        }),
      );
      expect(await playable()).toEqual(["avc1", "vp8"]);
      expect(asked.some((one) => one.startsWith("av01"))).toBe(false);
    }
    expect([EDGE, ANDROID, "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36"].map(holdsToHardware)).toEqual([true, true, true]);
    expect([IPHONE, MAC, LINUX, "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0"].map(holdsToHardware)).toEqual([false, false, false, false]);
  });

  it("is nothing where the Linux shell says WebKit would abort building a decoder, which is then never asked (#729)", async () => {
    const { asked } = decoder();
    shell.through = true;
    shell.plays = false;
    expect(await playable()).toEqual([]);
    expect(asked).toEqual([]);
  });
});

describe("the biggest option, and what the encoder makes (#1031)", () => {
  /** An engine whose encoder makes the card's H.264 up to `most` pixels high, and VP8; the bitrates it was asked at. */
  function encoder(most: number): number[] {
    const asked: number[] = [];
    engine("Windows NT 10.0");
    vi.stubGlobal("VideoEncoder", Object.assign(function VideoEncoder() {}, {
      isConfigSupported: (config: VideoEncoderConfig) => {
        asked.push(config.bitrate ?? 0);
        const card = config.hardwareAcceleration === "prefer-hardware";
        return Promise.resolve({ supported: config.codec === "vp8" || (card && config.height <= most) });
      },
    }));
    return asked;
  }

  async function settled(): Promise<ReturnType<typeof biggestHere>> {
    biggestHere();
    await vi.waitFor(() => expect(biggestHere()).not.toBeNull());
    return biggestHere();
  }

  it("is the Windows shell's while it shares, and the page's own once the shell has failed", async () => {
    encoder(1080);
    shell.may = true;
    shell.shares = true;
    shell.biggest = "original";
    expect(await settled()).toBe("original");
    // The shell's share failed: the page shares from now on, and its engine makes 1080p at most.
    shell.shares = false;
    expect(biggestHere()).toBeNull();
    expect(await settled()).toBe("high");
  });

  it("is the page's own while the Windows shell hasn't said, as a share pressed then goes from the page", async () => {
    encoder(1080);
    shell.may = true;
    shell.biggest = "original";
    expect(await settled()).toBe("high");
  });

  it("is the page's own when the Windows shell says it can't share while its card is still being asked", async () => {
    encoder(2160);
    shell.may = true;
    shell.shares = true;
    let answer: (said: string) => void = () => undefined;
    shell.bigAnswer = new Promise((resolve) => (answer = resolve));
    expect(biggestHere()).toBeNull();
    // The shell fails before its card has answered, then answers.
    shell.shares = false;
    expect(biggestHere()).toBeNull();
    answer("best");
    expect(await settled()).toBe("original");
  });

  it("is the page's own where the Windows shell says it can't share", async () => {
    encoder(2160);
    shell.may = true;
    shell.shares = false;
    shell.biggest = "high";
    expect(await settled()).toBe("original");
  });

  it("asks the encoder at the server's own rate for High, once each", async () => {
    const asked = encoder(1080);
    await makeable(screenSpeed("high", false));
    await makeable(screenSpeed("high", true));
    await makeable(screenSpeed("high", true));
    expect(new Set(asked)).toEqual(new Set([6_000_000, 8_000_000]));
    expect(asked.filter((bits) => bits === 8_000_000).length).toBe(asked.filter((bits) => bits === 6_000_000).length);
  });
});
