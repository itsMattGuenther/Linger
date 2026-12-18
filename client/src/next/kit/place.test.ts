import { describe, expect, it } from "vitest";
import { EDGE, GAP, placeBeside, visibleView } from "./place";

// One rule for where a menu or a list floats (lessons L-06, L-11).
const view = { top: 0, width: 800, height: 600 };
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
    // A phone 914 tall with the keyboard covering its bottom 354, and the
    // page slid up by 20 to show the box (`followKeyboard`).
    const phone = { innerWidth: 411, innerHeight: 914, visualViewport: { offsetTop: 20, height: 560 } };
    const visible = visibleView(phone, true);
    expect(visible).toEqual({ top: 20, width: 411, height: 560 });
    const box = { top: 520, left: 8, right: 403, bottom: 572 };
    const list = { width: 300, height: 120 };
    // Measured by the whole page, the keyboard's 354 was room below.
    expect(placeBeside(box, list, "start", visibleView(phone, false)).top).toBe(572 + GAP);
    const at = placeBeside(box, list, "start", visible);
    expect(at.top).toBe(520 - GAP - 120);
    expect(at.top + list.height).toBeLessThanOrEqual(box.top);
  });

  it("on a phone, never goes above the part you can see, nor past its bottom", () => {
    const visible = { top: 20, width: 411, height: 560 };
    const tall = { width: 300, height: 900 };
    const high = placeBeside({ top: 520, left: 8, right: 403, bottom: 572 }, tall, "start", visible);
    expect(high.top).toBe(20 + EDGE);
    expect(high.room).toBe(520 - GAP - 20 - EDGE);
    const low = placeBeside({ top: 40, left: 8, right: 60, bottom: 60 }, tall, "start", visible);
    expect(low.top).toBe(60 + GAP);
    expect(low.top + low.room).toBe(20 + 560 - EDGE);
  });

  it("a computer's view is the whole window, whatever the visual viewport says", () => {
    const page = { innerWidth: 1200, innerHeight: 800, visualViewport: { offsetTop: 0, height: 500 } };
    expect(visibleView(page, false)).toEqual({ top: 0, width: 1200, height: 800 });
    expect(visibleView({ ...page, visualViewport: null }, true)).toEqual({ top: 0, width: 1200, height: 800 });
  });
});
