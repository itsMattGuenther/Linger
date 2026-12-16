import { encode } from "uqr";
import { describe, expect, it } from "vitest";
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

  it("keeps the code each server's block shows until it runs out or is put away", () => {
    showCode("https://treehouse.example", link);
    expect(codeShowing("https://treehouse.example", 999)).toEqual(link);
    expect(codeShowing("https://treehouse.example", 1_000)).toBeNull();
    expect(codeShowing("https://elsewhere.example", 0)).toBeNull();
    showCode("https://treehouse.example", null);
    expect(codeShowing("https://treehouse.example", 0)).toBeNull();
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
