/**
 * Color math for themes (SPEC §5.3): hex to OKLCH and back, how much two
 * colors contrast, and one laid over another. OKLCH says a color as how light
 * it is, how strong and which hue, evenly to the eye, so "the same color, a
 * little lighter" is one number changed. The 16 names are written in it too
 * (`linger-core::PALETTE`).
 */

/** Red, green and blue, 0 to 1. */
export type Rgb = readonly [number, number, number];
/** Lightness 0 to 1, strength from 0, hue in degrees. */
export type Lch = readonly [number, number, number];

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
const clamp = (c: number) => Math.min(1, Math.max(0, c));
const byte = (c: number) => Math.round(clamp(c) * 255);

/** `#rrggbb` as numbers. Anything else is a bug in what wrote it: a theme's colors are checked where they come in. */
export function rgbOf(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function hexOf(rgb: Rgb): string {
  return `#${rgb.map((c) => byte(c).toString(16).padStart(2, "0")).join("")}`;
}

/** A see-through color, as the tokens write one: `rgb(243 181 92 / 0.12)`. */
export function layer(hex: string, alpha: number): string {
  const [r, g, b] = rgbOf(hex);
  return `rgb(${byte(r)} ${byte(g)} ${byte(b)} / ${Number(alpha.toFixed(3))})`;
}

/** Lightness, and the two axes the strength and hue are measured on (Björn Ottosson's OKLab). */
function labOf([red, green, blue]: Rgb): Rgb {
  const [r, g, b] = [toLinear(red), toLinear(green), toLinear(blue)];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

const lchOfLab = ([l, a, b]: Rgb): Lch => [l, Math.hypot(a, b), (Math.atan2(b, a) * 180) / Math.PI];

export function lchOf(hex: string): Lch {
  return lchOfLab(labOf(rgbOf(hex)));
}

function linearOf([lightness, strength, hue]: Lch): Rgb {
  const a = strength * Math.cos((hue * Math.PI) / 180);
  const b = strength * Math.sin((hue * Math.PI) / 180);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/**
 * OKLCH as a color a screen can show. One too strong for it is made weaker
 * until it fits, rather than cut off channel by channel, which would move the
 * hue: a yellow would come back orange.
 */
export function fromLch([lightness, strength, hue]: Lch): string {
  const l = clamp(lightness);
  let c = Math.max(0, strength);
  for (let tries = 0; tries < 60; tries += 1) {
    if (linearOf([l, c, hue]).every((v) => v >= -0.0005 && v <= 1.0005)) break;
    c *= 0.94;
  }
  const [r, g, b] = linearOf([l, c, hue]);
  return hexOf([toGamma(clamp(r)), toGamma(clamp(g)), toGamma(clamp(b))]);
}

/** The strongest a color this light, of this hue, can be on a screen: `fromLch` keeps anything up to it as it is. */
export function strongest(lightness: number, hue: number): number {
  let [fits, too] = [0, 0.4];
  for (let halves = 0; halves < 12; halves += 1) {
    const tried = (fits + too) / 2;
    if (linearOf([clamp(lightness), tried, hue]).every((v) => v >= -0.0005 && v <= 1.0005)) fits = tried;
    else too = tried;
  }
  return fits;
}

/** An OKLCH color as a screen draws one it's handed: cut off at the edge of what it can show, and not rounded. */
export function shown(color: Lch): Rgb {
  const [r, g, b] = linearOf(color);
  return [toGamma(clamp(r)), toGamma(clamp(g)), toGamma(clamp(b))];
}

/** The same color, lighter by `by` (darker below zero). */
export function lighter(hex: string, by: number): string {
  const [l, c, h] = lchOf(hex);
  return fromLch([l + by, c, h]);
}

/** The color `part` of the way from one to the other, 0 to 1. */
export function between(from: string, to: string, part: number): string {
  return fromLch(lchOfLab(partWay(labOf(rgbOf(from)), labOf(rgbOf(to)), part)));
}

const partWay = (a: Rgb, b: Rgb, part: number): Rgb => {
  const at = (i: 0 | 1 | 2) => a[i] + (b[i] - a[i]) * part;
  return [at(0), at(1), at(2)];
};

/** What the page draws for `color-mix(in oklab, top part, under)`. */
export function mixed(top: Rgb, part: number, under: Rgb): Rgb {
  return shown(lchOfLab(partWay(labOf(under), labOf(top), part)));
}

/** A see-through color laid over a solid one. */
export function laidOver(top: Rgb, alpha: number, under: Rgb): Rgb {
  const at = (i: 0 | 1 | 2) => top[i] * alpha + under[i] * (1 - alpha);
  return [at(0), at(1), at(2)];
}

function luminance([r, g, b]: Rgb): number {
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/** How clearly one shows on the other, 1 to 21 (WCAG 2.1). Text needs 4.5, icons and marks 3. */
export function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
