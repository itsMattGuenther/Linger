import { describe, expect, it } from "vitest";
import { EDGE, GAP, placeBeside, visibleView } from "./place";

// One rule for where a menu or a list floats (lessons L-06, L-11).
const view = { top: 0, width: 800, height: 600, shift: 0 };
const size = { width: 200, height: 150 };

describe("where something floats beside what opened it", () => {
  it("goes below, lined up with the anchor's start or end edge", () => {
    const anchor = { top: 100, left: 300, right: 340, bottom: 124 };
    expect(placeBeside(anchor, size, "start", view)).toEqual({ top: 124 + GAP, left: 300, room: 600 - EDGE - 124 - GAP });
    expect(placeBeside(anchor, size, "end", view).left).toBe(340 - 200);
  });

  it("goes above when there's no room below, like a list over the message box", () => {
    const box = { top: 540, left: 10, right: 790, bottom: 580 };
    const at = placeBeside(box, size, "start", view);
    expect(at.top).toBe(540 - GAP - 150);
    expect(at.top + size.height).toBeLessThanOrEqual(box.top);
    expect(at.left).toBe(EDGE + 2);
  });

  it("with no room either way, takes the side with more, and says how much there is", () => {
    const tall = { width: 200, height: 700 };
    const high = placeBeside({ top: 100, left: 10, right: 50, bottom: 120 }, tall, "start", view);
    expect(high.top).toBe(120 + GAP);
    expect(high.room).toBe(600 - EDGE - 120 - GAP);
    const low = placeBeside({ top: 500, left: 10, right: 50, bottom: 520 }, tall, "start", view);
    expect(low.room).toBe(500 - GAP - EDGE);
    expect(low.top).toBe(EDGE);
  });

  it("never leaves the window sideways", () => {
    expect(placeBeside({ top: 10, left: 700, right: 760, bottom: 30 }, size, "start", view).left).toBe(800 - EDGE - 200);
    expect(placeBeside({ top: 10, left: 0, right: 20, bottom: 30 }, size, "end", view).left).toBe(EDGE);
  });

  it("keeps to the part a phone's keyboard leaves: the list offered over the message box goes above it", () => {
    // Android: a phone 914 tall with the keyboard over its bottom 354, the
    // page slid up 20 to show the box, and the body held to what's left
    // (`followKeyboard`), padded 24 clear of the status bar.
    const body = { fixedTop: 20, top: 20, bottom: 580, paddingTop: 24, paddingBottom: 0 };
    const visible = visibleView(411, 914, body);
    expect(visible).toEqual({ top: 44, width: 411, height: 536, shift: 0 });
    const box = { top: 520, left: 8, right: 403, bottom: 572 };
    const list = { width: 300, height: 120 };
    // Measured by the whole page, the keyboard's 354 was room below.
    expect(placeBeside(box, list, "start", visibleView(411, 914, null)).top).toBe(572 + GAP);
    const at = placeBeside(box, list, "start", visible);
    expect(at.top).toBe(520 - GAP - 120);
    expect(at.top + list.height).toBeLessThanOrEqual(box.top);
  });

  it("on an iPhone with the keyboard up, says how far a fixed box is drawn from where the list is placed", () => {
    // A friend's iPhone (2026-12-18): 852 tall, the keyboard over its bottom
    // 310, and the page slid up that far. WebKit measures the box from the
    // screen (469 to 503) and the body at 0, but draws a fixed box from
    // where the page was: the body's own top is 310. The list, 263 tall,
    // was drawn 310 too high, under the status bar.
    const body = { fixedTop: 310, top: 0, bottom: 543, paddingTop: 59, paddingBottom: 34 };
    const visible = visibleView(393, 543, body);
    expect(visible).toEqual({ top: 59, width: 393, height: 450, shift: 310 });
    const at = placeBeside({ top: 469, left: 8, right: 385, bottom: 503 }, { width: 300, height: 263 }, "start", visible);
    // At 202 on the screen, its bottom 4 above the box's top: a fixed top
    // of 512, which WebKit draws there.
    expect(at.top).toBe(469 - GAP - 263);
    expect(at.top + visible.shift).toBe(512);
  });

  it("on a phone, keeps clear of the status bar and the bottom of what you can see", () => {
    const visible = visibleView(411, 914, { fixedTop: 20, top: 20, bottom: 580, paddingTop: 24, paddingBottom: 0 });
    const tall = { width: 300, height: 900 };
    const high = placeBeside({ top: 520, left: 8, right: 403, bottom: 572 }, tall, "start", visible);
    expect(high.top).toBe(44 + EDGE);
    expect(high.room).toBe(520 - GAP - 44 - EDGE);
    const low = placeBeside({ top: 60, left: 8, right: 60, bottom: 80 }, tall, "start", visible);
    expect(low.top).toBe(80 + GAP);
    expect(low.top + low.room).toBe(580 - EDGE);
  });

  it("a computer's view is the whole window", () => {
    expect(visibleView(1200, 800, null)).toEqual({ top: 0, width: 1200, height: 800, shift: 0 });
  });
});
