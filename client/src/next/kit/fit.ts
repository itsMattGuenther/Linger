import { type RefObject, useLayoutEffect } from "react";

/**
 * The largest scale, from `smallest` up to 1, at which `fits` says yes, found
 * by halving. `fits` must be no worse at a smaller scale. A name's width
 * grows in steps, not a smooth line (each letter's width is rounded to a
 * whole pixel at most sizes, measured in Chromium on Linux: 8% off a
 * straight line in Silkscreen), so the scale is found by trying sizes, never
 * worked out from one measurement. When nothing fits it is `smallest`, and
 * the name ends in "…" there.
 */
export function largestFit(fits: (scale: number) => boolean, smallest: number, tries = 10): number {
  if (smallest >= 1 || fits(1)) return 1;
  if (!fits(smallest)) return smallest;
  let low = smallest;
  let high = 1;
  for (let i = 0; i < tries; i += 1) {
    const middle = (low + high) / 2;
    if (fits(middle)) low = middle;
    else high = middle;
  }
  return low;
}

/**
 * Shrinks a display name until its letters fit `room` (#1018), down to the
 * size of a name in the list, and ends it in "…" only past that. Your own
 * name at the top of the list used to be one size, whatever the room, so a
 * wide face or a long name was cut short while it could have been drawn
 * whole a little smaller.
 *
 * `room` is the width the name may take: an element whose width doesn't come
 * from the name (it would grow and shrink with it). It is watched, so the
 * name follows the window, and a button beside it that changes width. The
 * name is fitted again when its letters or style change, when the page's
 * own settings change (plain names, the phone's text size, the theme), when
 * the window moves to a screen with another scale (letters round to
 * different widths there), and once the faces still loading when it was
 * fitted are in.
 *
 * The size is a scale of `--text-display`, written to the name as
 * `--name-fit`; `Name.css` never takes it below `--text-name`.
 */
export function useNameFit(name: RefObject<HTMLElement | null>, letters: RefObject<HTMLElement | null>, room: HTMLElement | null, drawn: string) {
  useLayoutEffect(() => {
    const box = name.current;
    const words = letters.current;
    const space = room;
    if (!box || !words || !space) return;
    let gone = false;
    let waiting: Promise<FontFaceSet> | null = null;
    const fit = () => {
      if (gone) return;
      fitName(box, words, space);
      // A face often starts loading only when the name is first drawn in it,
      // so the first fit was in a stand-in face. WebKit sends no
      // `loadingdone` for it, so this waits for the set to be ready instead.
      const ready = document.fonts.ready;
      if (document.fonts.status === "loading" && waiting !== ready) {
        waiting = ready;
        void ready.then(fit);
      }
    };
    fit();
    const roomWatch = new ResizeObserver(fit);
    roomWatch.observe(space);
    const pageWatch = new MutationObserver(fit);
    pageWatch.observe(document.documentElement, { attributeFilter: PAGE_SETTINGS });
    // The screen's scale: a query for the scale it is now, asked again
    // after each change, since one query only hears the change away from it.
    let scale: MediaQueryList | null = null;
    const watchScale = () => {
      scale?.removeEventListener("change", rescaled);
      scale = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      scale.addEventListener("change", rescaled);
    };
    function rescaled() {
      watchScale();
      fit();
    }
    watchScale();
    return () => {
      gone = true;
      roomWatch.disconnect();
      pageWatch.disconnect();
      scale?.removeEventListener("change", rescaled);
      box.style.removeProperty("--name-fit");
    };
  }, [name, letters, room, drawn]);
}

/**
 * The page root's attributes that can change a name's size: plain names
 * (`lib/normalize.ts`), the phone's text size (`--text-scale` in its style,
 * `core/phone.ts`), the theme (`core/theme.ts`) and the phone's shell
 * (`main.tsx`). Nothing else set there is watched.
 */
const PAGE_SETTINGS = ["data-normalize", "style", "data-theme", "data-shell"];

/** Tries sizes on the name itself, as drawn, and leaves the largest that fits. */
function fitName(box: HTMLElement, words: HTMLElement, space: HTMLElement) {
  // Nothing to fit in a room that isn't drawn (a hidden window, a closed tab).
  if (space.getBoundingClientRect().width === 0) return;
  const scaleTo = (scale: number) => box.style.setProperty("--name-fit", String(scale));
  const fontSize = () => parseFloat(getComputedStyle(box).fontSize);
  // Scale 0 is the floor `Name.css` keeps it above, read back as pixels.
  scaleTo(0);
  const floor = fontSize();
  box.style.removeProperty("--name-fit");
  const full = fontSize();
  if (!(full > 0)) return;
  const fits = (scale: number) => {
    scaleTo(scale);
    return wordsEnd(words) <= roomEnd(space, box);
  };
  const scale = largestFit(fits, floor / full);
  if (scale >= 1) box.style.removeProperty("--name-fit");
  else scaleTo(scale);
}

/** Where the letters end, as drawn, cut short or not. */
function wordsEnd(words: HTMLElement): number {
  return words.getBoundingClientRect().right;
}

/**
 * The furthest the letters may reach: the room's inner edge, less the room
 * the name keeps after its letters (its padding and border, where an italic
 * face leans).
 */
function roomEnd(space: HTMLElement, box: HTMLElement): number {
  const outer = getComputedStyle(space);
  const inner = getComputedStyle(box);
  const after = (style: CSSStyleDeclaration) => parseFloat(style.paddingRight) + parseFloat(style.borderRightWidth);
  // A hair of give, for widths read back with fractions of a pixel.
  return space.getBoundingClientRect().right - after(outer) - after(inner) + 0.01;
}
