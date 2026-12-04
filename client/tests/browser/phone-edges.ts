import type { Page } from "@playwright/test";

/**
 * What reaches past the right edge of the screen: a page that scrolls
 * sideways, or anything drawn wider than the phone, words cut off at the
 * edge included. A line that ends in "…" is fine as long as the line itself
 * fits: its words run on inside it, but the "…" shows. Things parked off the
 * screen on purpose sit wholly past the edge, and anything inside them is
 * theirs.
 */
export async function sticksOut(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const edge = document.documentElement.clientWidth;
    const out: string[] = [];
    const root = document.scrollingElement ?? document.documentElement;
    if (root.scrollWidth > edge) out.push(`the page scrolls sideways: ${root.scrollWidth} is wider than ${edge}`);
    for (const element of document.body.querySelectorAll("*")) {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0 || box.right <= edge + 0.5) continue;
      if (getComputedStyle(element).visibility === "hidden") continue;
      let parked = box.left >= edge;
      let ellipsis = false;
      for (let up = element.parentElement; up && !parked && !ellipsis; up = up.parentElement) {
        const around = up.getBoundingClientRect();
        const style = getComputedStyle(up);
        parked = around.left >= edge;
        // Cut with a "…" by a line that fits: the "…" is on the screen.
        ellipsis = style.overflowX !== "visible" && style.textOverflow === "ellipsis" && around.right <= edge + 0.5;
      }
      if (parked || ellipsis) continue;
      const name = [element.tagName.toLowerCase(), ...element.classList].join(".");
      out.push(`${name} ends at ${Math.round(box.right)}, past ${edge}: "${(element.textContent ?? "").trim().slice(0, 40)}"`);
    }
    // A box that scrolls sideways inside the screen is a conversation that
    // drags sideways too (#688), though nothing in it passes the edge.
    for (const element of document.body.querySelectorAll<HTMLElement>("*")) {
      const style = getComputedStyle(element);
      if (style.overflowX !== "auto" && style.overflowX !== "scroll") continue;
      if (element.scrollWidth <= element.clientWidth + 1) continue;
      const name = [element.tagName.toLowerCase(), ...element.classList].join(".");
      out.push(`${name} scrolls sideways: ${element.scrollWidth} is wider than ${element.clientWidth}`);
    }
    return out;
  });
}

/**
 * Words cut off top or bottom: a box that hides what doesn't fit, holding
 * words of its own, with more of them than it shows. That was a name at
 * twice the size in a row drawn for the usual one, showing 20px of 40
 * (2026-10-03). Boxes that scroll are left out; scrolling is how they show
 * the rest.
 */
export async function cutOff(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    for (const element of document.body.querySelectorAll<HTMLElement>("*")) {
      const style = getComputedStyle(element);
      if (style.overflowY !== "hidden" && style.overflowY !== "clip") continue;
      // Labels only a screen reader reads are 1px boxes on purpose.
      if (style.visibility === "hidden" || element.clientHeight <= 1) continue;
      const words = [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "");
      // A font's padding above and below its letters can poke a few pixels
      // past a line drawn as tall as the letters, which shows nothing; a fifth
      // more than the box is words cut off.
      if (!words || element.scrollHeight <= element.clientHeight * 1.2 + 1) continue;
      out.push(`${[element.tagName.toLowerCase(), ...element.classList].join(".")} shows ${element.clientHeight}px of ${element.scrollHeight}: "${(element.textContent ?? "").trim().slice(0, 40)}"`);
    }
    return out;
  });
}
