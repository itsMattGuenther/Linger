import { encode } from "uqr";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, TransportError } from "../../lib/api";
import { drawn } from "../app/settings/SquareCode";
import { aDevice, codeShowing, codeState, makeCode, sentenceStart, showCode, whichScreen } from "./deviceLink";

describe("adding another of your devices (#1086)", () => {
  const link = { code: "k7qfm2xd", expires_at: 1_000 };

  it("makes a code, or says why not, and a server from before them needs an update", async () => {
    const asked = (answer: () => Promise<typeof link>) => makeCode({ makeDeviceLink: answer });
    expect(await asked(async () => link)).toEqual({ kind: "made", link });
    expect(await asked(() => Promise.reject(new ApiError(404, { code: "NOT_FOUND", message: "Nothing here.", retry_after_ms: null })))).toEqual({ kind: "outdated" });
    const limited = new ApiError(429, { code: "RATE_LIMITED", message: "Too many codes. Try again in an hour.", retry_after_ms: 3_600_000 });
    expect(await asked(() => Promise.reject(limited))).toEqual({ kind: "problem", words: "Too many codes. Try again in an hour." });
    expect(await asked(() => Promise.reject(new TransportError("Couldn't reach it.")))).toEqual({ kind: "problem", words: "Couldn't reach it." });
    expect(await asked(() => Promise.reject(new Error("x")))).toEqual({ kind: "problem", words: "Couldn't make a code." });
  });

  it("a server that can't be asked isn't one that says the code is gone", async () => {
    expect(await codeState({ deviceLink: async () => ({ state: "gone" }) })).toEqual({ state: "gone" });
    expect(await codeState({ deviceLink: () => Promise.reject(new TransportError("Couldn't reach it.")) })).toBeNull();
  });

  describe("the code a server's block shows", () => {
    const HOME = "https://treehouse.example";
    const MADE = 1_000_000;
    const QUARTER_HOUR = 15 * 60_000;
    afterEach(() => {
      showCode(HOME, null, 0);
      vi.unstubAllGlobals();
    });

    /** What's on this device, for every window it opens. */
    function storage(refuses = false) {
      const items = new Map<string, string>();
      const or = <T>(done: () => T): T => {
        if (refuses) throw new Error("refused");
        return done();
      };
      vi.stubGlobal("localStorage", {
        getItem: (key: string) => or(() => items.get(key) ?? null),
        setItem: (key: string, value: string) => or(() => void items.set(key, value)),
        removeItem: (key: string) => or(() => void items.delete(key)),
      });
      return items;
    }

    it("lasts 15 minutes of this device's own clock, whatever the server's says", async () => {
      storage();
      // A server an hour slow, and one an hour fast.
      for (const expires_at of [MADE - 45 * 60_000, MADE + 75 * 60_000]) {
        const made = await makeCode({ makeDeviceLink: async () => ({ code: "k7qfm2xd", expires_at }) });
        showCode(HOME, made.kind === "made" ? made.link.code : null, MADE);
        expect(codeShowing(HOME, MADE + QUARTER_HOUR - 1)).toBe("k7qfm2xd");
        expect(codeShowing("https://elsewhere.example", MADE)).toBeNull();
        expect(codeShowing(HOME, MADE + QUARTER_HOUR)).toBeNull();
      }
    });

    it("is kept on this device for a Settings opened again, and not once it has ended or run out", () => {
      const items = storage();
      showCode(HOME, "k7qfm2xd", MADE);
      expect([...items.keys()]).toEqual(["linger.next.deviceCode.https://treehouse.example"]);
      showCode(HOME, null, MADE);
      expect([codeShowing(HOME, MADE), items.size]).toEqual([null, 0]);
      showCode(HOME, "k7qfm2xd", MADE);
      expect([codeShowing(HOME, MADE + QUARTER_HOUR), items.size]).toEqual([null, 0]);
    });

    it("lasts as long as the page where storage refuses, and what isn't a code is none", () => {
      const items = storage(true);
      showCode(HOME, "k7qfm2xd", MADE);
      expect([codeShowing(HOME, MADE), items.size]).toEqual(["k7qfm2xd", 0]);
      showCode(HOME, null, MADE);
      expect(codeShowing(HOME, MADE)).toBeNull();
      for (const junk of ["", "no", "null", "7", "{}", '{"code":7,"madeAt":1}', '{"code":"k7qfm2xd"}']) {
        storage().set("linger.next.deviceCode.https://treehouse.example", junk);
        expect(codeShowing(HOME, MADE), junk).toBeNull();
      }
    });
  });

  it("names the device asking, and the screen to look at", () => {
    expect([aDevice("iphone"), aDevice("android"), aDevice("windows"), aDevice("mac"), aDevice("linux"), aDevice("other"), aDevice(null)]).toEqual([
      "an iPhone",
      "an Android phone",
      "a Windows computer",
      "a Mac",
      "a Linux computer",
      "another device",
      "another device",
    ]);
    expect([whichScreen("iphone"), whichScreen("mac"), whichScreen("other")]).toEqual(["the phone in your hand", "the computer in front of you", "the device in front of you"]);
    expect(sentenceStart(aDevice("iphone"))).toBe("An iPhone");
  });

  it("draws every dark square of the code and no other, with four empty ones around it", () => {
    const address = "https://treehouse.example/add/k7qfm2xd";
    const { size, data } = encode(address, { ecc: "M", border: 0 });
    const { across, dark } = drawn(address);
    expect(across).toBe(size + 8);
    const filled = new Set<string>();
    for (const [, x, y, run] of dark.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
      for (let at = 0; at < Number(run); at += 1) filled.add(`${Number(x) + at - 4},${Number(y) - 4}`);
    }
    const wanted = new Set(data.flatMap((row, y) => row.flatMap((on, x) => (on ? [`${x},${y}`] : []))));
    expect(filled).toEqual(wanted);
  });
});
