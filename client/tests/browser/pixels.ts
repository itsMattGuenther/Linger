import type { Page } from "@playwright/test";

/** A region of the page as RGBA pixels, four bytes a pixel, row by row. */
export interface Shot {
  w: number;
  h: number;
  data: Uint8Array;
}

/**
 * A region of the page as RGBA pixels, decoded by the page's own canvas.
 *
 * The pixels come back as one base64 string. As a list of numbers they were
 * most of a name test's time (about 1.6 s of a 5 s glow test, 30 times what
 * the string costs), and on a busy machine those tests ran out of theirs
 * (#528).
 */
export async function shoot(page: Page, clip: { x: number; y: number; width: number; height: number }, animations: "disabled" | "allow" = "disabled"): Promise<Shot> {
  const png = await page.screenshot({ clip, animations });
  const decoded = await page.evaluate(async (b64) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no canvas");
    context.drawImage(bitmap, 0, 0);
    const bytes = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    let binary = "";
    for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
    return { w: bitmap.width, h: bitmap.height, pixels: btoa(binary) };
  }, png.toString("base64"));
  return { w: decoded.w, h: decoded.h, data: new Uint8Array(Buffer.from(decoded.pixels, "base64")) };
}

/** One pixel of a shot, as red, green and blue. */
export function pixelAt(shot: Shot, x: number, y: number): [number, number, number] {
  const at = (y * shot.w + x) * 4;
  return [shot.data[at] ?? 0, shot.data[at + 1] ?? 0, shot.data[at + 2] ?? 0];
}

/**
 * Along one line of words in a shot, from `from` rightwards: how wide the
 * first run of ink is, where it ends, and the blank gap after it, in pixels
 * (#986). A column is ink when any of its pixels from `top` to `bottom` isn't
 * the paper, which is read 2px left of `from`, so put `from` after a space.
 * Keep `bottom` above an underline, or a link's underline is read as its
 * first letter. A gap that runs off the shot is an error, not a gap.
 */
export function inkThenGap(shot: Shot, from: number, top: number, bottom: number): { ink: number; inkEnd: number; gap: number } {
  const [paperR, paperG, paperB] = pixelAt(shot, Math.max(0, from - 2), top);
  const inked = (x: number) => {
    for (let y = top; y < bottom; y += 1) {
      const [r, g, b] = pixelAt(shot, x, y);
      if (Math.abs(r - paperR) + Math.abs(g - paperG) + Math.abs(b - paperB) > 96) return true;
    }
    return false;
  };
  let x = Math.max(0, from - 1);
  while (x < shot.w && !inked(x)) x += 1;
  const inkStart = x;
  while (x < shot.w && inked(x)) x += 1;
  const inkEnd = x;
  while (x < shot.w && !inked(x)) x += 1;
  if (x >= shot.w) throw new Error(`no ink after the gap from ${from}: the line ends there`);
  return { ink: inkEnd - inkStart, inkEnd, gap: x - inkEnd };
}
