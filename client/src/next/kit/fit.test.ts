import { describe, expect, it } from "vitest";
import { largestFit } from "./fit";

// A name's width at a scale of the display size, the way Chromium on Linux
// draws it (#1018): each of its letters rounded to a whole pixel, so the
// width climbs in steps of one pixel a letter, not in a smooth line.
const stepped = (letters: number, em: number, display: number) => (scale: number) => letters * Math.round(em * display * scale);

describe("largestFit (#1018)", () => {
  it("keeps the full size when the name fits at it, trying nothing smaller", () => {
    const tried: number[] = [];
    expect(
      largestFit((scale) => {
        tried.push(scale);
        return true;
      }, 0.7),
    ).toBe(1);
    expect(tried).toEqual([1]);
  });

  it("stops at the smallest when even that doesn't fit, where the name ends in …", () => {
    expect(largestFit(() => false, 0.7)).toBe(0.7);
  });

  it("is 1 when the smallest is the full size, whatever fits", () => {
    expect(largestFit(() => false, 1)).toBe(1);
  });

  it("finds a size that fits, and one a step larger doesn't, though the width climbs in steps", () => {
    // Thirteen letters of a pixel face at 22px, in rooms from 160px to 300px.
    const width = stepped(13, 0.8, 22);
    for (let room = 160; room <= 300; room += 3) {
      const fits = (scale: number) => width(scale) <= room;
      const scale = largestFit(fits, 15.5 / 22);
      if (!fits(15.5 / 22)) {
        expect(scale, `${room}px`).toBe(15.5 / 22);
        continue;
      }
      expect(fits(scale), `${room}px`).toBe(true);
      if (scale < 1) expect(fits(scale + 1 / 512), `${room}px`).toBe(false);
    }
  });

  it("never draws a name that doesn't fit above the smallest size, at any scale it settles on", () => {
    const width = stepped(20, 0.62, 22);
    for (let room = 120; room <= 400; room += 1) {
      const fits = (scale: number) => width(scale) <= room;
      const scale = largestFit(fits, 15.5 / 22);
      if (scale > 15.5 / 22) expect(width(scale), `${room}px`).toBeLessThanOrEqual(room);
    }
  });
});
