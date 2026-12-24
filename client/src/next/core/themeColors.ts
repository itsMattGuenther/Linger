/**
 * A theme's eleven main colors, and every other color worked out from them
 * (SPEC §5.3, #1102). The app draws with about 50 (`styles/tokens.css`):
 * nobody wants to pick 50, and most follow from the main ones, a border from
 * the buttons, a tint from the color for something new.
 *
 * Six themes were tuned by hand and keep their own blocks in `tokens.css`.
 * Every other one goes through `tokensOf`: a well-known scheme in `themes/`,
 * and a person's own.
 *
 * What it answers is the primitives, the colors with no meaning, and two
 * amounts that depend on them: a reaction's blue and how far old words fade.
 * What each is for, the 16 names, the shadows and the effects come from The
 * door's block for a dark theme and Daylight's for a light one, which the
 * page puts these over (`core/theme.ts`). So a theme can't change a name's
 * color, and a light one gets everything made for paper.
 */
import { ageOpacity } from "../../lib/time";
import { between, contrast, fromLch, laidOver, layer, lchOf, lighter, rgbOf } from "./color";

/** The main colors, as a theme file names them: what each one paints is in SPEC §5.3. */
export interface MainColors {
  /** A window. */
  background: string;
  /** Lists beside a conversation, and boxes to type in. */
  sidebar: string;
  /** Whatever floats or stands out from the window: cards, menus, the title bar. */
  card: string;
  /** The row you're on, or pointing at. */
  selected: string;
  /** Filled controls. */
  button: string;
  /** What people wrote. */
  text: string;
  /** Times, notes and labels. */
  quiet: string;
  /** Something new for you, and the main button: amber's job, in every theme. */
  new: string;
  good: string;
  problem: string;
  /** The edge of the window you're using, and the logo's sign. */
  edge: string;
}

/** The main colors in the order a file has them and the app shows them. */
export const MAIN_COLORS = ["background", "sidebar", "card", "selected", "button", "text", "quiet", "new", "good", "problem", "edge"] as const satisfies ReadonlyArray<keyof MainColors>;

/** The primitive in `tokens.css` each main color is, as it stands. */
export const MAIN_TOKENS = {
  background: "--night-2",
  sidebar: "--night-1",
  card: "--night-6",
  selected: "--night-7",
  button: "--night-8",
  text: "--ink-1",
  quiet: "--ink-3",
  new: "--lamp-1",
  good: "--green-1",
  problem: "--red-1",
  edge: "--sign-1",
} as const satisfies Record<keyof MainColors, `--${string}`>;

/**
 * The others a file may set itself, when what's worked out isn't quite it.
 * Each is one primitive in `tokens.css`.
 */
export const MORE_COLORS = {
  /** Behind everything: a slide-over's back, the far side of a window. */
  backdrop: "--night-0",
  /** Menus and people's cards. */
  menu: "--night-4",
  "title-top": "--night-5",
  "title-bottom": "--night-3",
  "button-hover": "--night-9",
  /** Words a step quieter than the text: the rows of a list, and most icons. */
  "second-text": "--ink-2",
  "faint-icons": "--ink-4",
  /** An away message, and your own card while you're away. */
  away: "--ink-warm",
  line: "--hair-1",
  outline: "--hair-2",
  "outline-hover": "--hair-3",
  "new-hover": "--lamp-2",
  /** The words on the main button. */
  "on-new": "--lamp-ink",
  "on-problem": "--red-ink",
} as const satisfies Record<string, `--${string}`>;

export type MoreColor = keyof typeof MORE_COLORS;
export type ColorName = keyof MainColors | MoreColor;

/** A theme's colors: the main ones, and any others it sets itself. */
export type ThemeColors = MainColors & Partial<Record<MoreColor, string>>;

/** What each color is called, to a person: the main ones as in SPEC §5.3. */
export const COLOR_LABELS: Readonly<Record<ColorName, string>> = {
  background: "Background",
  sidebar: "Sidebar and text boxes",
  card: "Cards and menus",
  selected: "Selected row",
  button: "Buttons",
  text: "Text",
  quiet: "Quiet text",
  new: "New for you",
  good: "Good",
  problem: "Problem",
  edge: "Window edge",
  backdrop: "Behind windows",
  menu: "Menus",
  "title-top": "Title bar, top",
  "title-bottom": "Title bar, bottom",
  "button-hover": "Button, pointed at",
  "second-text": "Second text",
  "faint-icons": "Faint icons",
  away: "Away message",
  line: "Thin lines",
  outline: "Box edges",
  "outline-hover": "Edges, pointed at",
  "new-hover": "New, pointed at",
  "on-new": "Words on New",
  "on-problem": "Words on Problem",
};

/** Custom properties by name, as they go on an element's style. */
export type Tokens = Readonly<Record<`--${string}`, string>>;

/**
 * Whether a theme is light: read from its background, never said by a file, so
 * the names always come from the set that reads on it. No background near the
 * line works either way: neither set reads on a middle grey.
 */
export function isLight(colors: Pick<ThemeColors, "background">): boolean {
  return lchOf(colors.background)[0] > 0.62;
}

/** A color moved away from the grounds, no further than it takes to show on all of them. */
function readable(hex: string, grounds: readonly string[], floor: number, light: boolean): string {
  const [start, strength, hue] = lchOf(hex);
  const step = light ? -0.005 : 0.005;
  for (let lightness = start; lightness >= 0 && lightness <= 1; lightness += step) {
    const tried = fromLch([lightness, strength, hue]);
    if (grounds.every((ground) => contrast(rgbOf(tried), rgbOf(ground)) >= floor)) return tried;
  }
  return light ? "#000000" : "#ffffff";
}

/**
 * The see-through layers of the color for something new, weakest first:
 * `--lamp-a06` to `--lamp-a45`. Laid over a ground with a color of its own,
 * amber turns grey, or green on teal, so there it's a deeper orange and laid
 * on thicker, as in Dusk; and on paper it's a brighter one than the ink.
 *
 * An unread row's words sit on two of them, so where these words couldn't be
 * read there the layers are thinner, down to half: nobody chose them, so
 * nobody could put that right.
 */
function lampLayers(fresh: string, background: string, light: boolean, words: readonly string[], rows: readonly string[]): Tokens {
  const hue = lchOf(fresh)[2];
  const colored = lchOf(background)[1] > 0.04;
  const [wash, strengths] = light
    ? [fromLch([0.8, 0.15, hue]), [0.08, 0.1, 0.24, 0.3, 0.5, 0.66]]
    : colored
      ? [fromLch([0.78, 0.17, 46]), [0.12, 0.16, 0.27, 0.33, 0.55, 0.8]]
      : [fromLch([0.78, 0.17, Math.min(hue, 66)]), [0.081, 0.108, 0.162, 0.216, 0.378, 0.608]];
  const reads = (thin: number) =>
    rows.every((row) => {
      const lit = laidOver(rgbOf(wash), (strengths[3] ?? 0) * thin, rgbOf(row));
      return words.every((word) => contrast(rgbOf(word), lit) >= 4.5);
    }) && contrast(rgbOf(fresh), laidOver(rgbOf(wash), (strengths[3] ?? 0) * thin, rgbOf(background))) >= 4.5;
  const thin = [1, 0.9, 0.8, 0.7, 0.6].find(reads) ?? 0.5;
  const names = ["06", "08", "12", "16", "28", "45"];
  return Object.fromEntries(names.map((name, at) => [`--lamp-a${name}`, layer(wash, (strengths[at] ?? 0) * (at === 2 || at === 3 ? thin : 1))]));
}

/** How much of your own reaction's fill is blue, 0 to 1; the rest is the window. */
export const mineShare = (light: boolean): number => (light ? 0.3 : 0.34);

/** The faintest a message gets, a long time later (SPEC §5.6). */
const OLDEST = ageOpacity(0, Number.MAX_SAFE_INTEGER);
/** The share of their contrast the words of a message that old keep in The door. */
const OLD_WORDS_KEEP = 0.634;

/**
 * How much of the age fade this theme's words take (`--age-fade`), so old
 * ones lose about the same share of their contrast as in The door. The same
 * fade takes more from strong words than soft ones, and more on paper than at
 * night. Never so much that the oldest can't be read.
 */
function ageFade(text: string, background: string): string {
  const [words, ground] = [rgbOf(text), rgbOf(background)];
  const fresh = contrast(words, ground);
  let best = 0;
  for (let fade = 0.4; fade <= 1.4; fade += 0.01) {
    const left = contrast(laidOver(words, 1 - (1 - OLDEST) * fade, ground), ground);
    if (left < 4.6 || left / fresh < OLD_WORDS_KEEP) break;
    best = fade;
  }
  return best.toFixed(2);
}

/**
 * Every primitive in `tokens.css` for a theme with these main colors: the
 * same names whatever the colors, so one theme's leave nothing of the last.
 */
export function tokensOf(colors: ThemeColors): Tokens {
  const { background, sidebar, card, selected, button, text, quiet, new: fresh, good, problem, edge } = colors;
  const light = isLight(colors);

  const night = {
    "--night-0": colors.backdrop ?? lighter(sidebar, light ? -0.035 : -0.03),
    "--night-1": sidebar,
    "--night-2": background,
    "--night-3": colors["title-bottom"] ?? (light ? between(sidebar, background, 0.25) : between(background, card, 0.35)),
    "--night-4": colors.menu ?? (light ? card : between(background, card, 0.75)),
    "--night-5": colors["title-top"] ?? (light ? between(sidebar, background, 0.5) : card),
    "--night-6": card,
    "--night-7": selected,
  };
  const grounds = Object.values(night).slice(1);

  const second = colors["second-text"] ?? between(text, quiet, 0.45);
  // An away message, and your own card while you're away: the text, warmed a
  // little by the color for something new, never that color itself (#392).
  const warm = colors.away ?? readable(between(text, fresh, light ? 0.32 : 0.2), grounds, 4.6, light);
  // The words on the main button: dark or light, whichever reads better on it.
  const onFresh = colors["on-new"] ?? [fromLch([0.19, 0.03, 70]), "#fffaf2"].sort((a, b) => contrast(rgbOf(b), rgbOf(fresh)) - contrast(rgbOf(a), rgbOf(fresh)))[0] ?? text;
  // The ink's side of the scale lifts a fill or draws an edge; the other side
  // is the shade under a sheet or a shadow.
  const ink = light ? text : "#ffffff";
  const shade = light ? fromLch([0.18, 0.02, lchOf(text)[2]]) : "#000000";
  const inkBy = light ? 1.1 : 1;

  return {
    ...night,
    "--night-8": button,
    "--night-9": colors["button-hover"] ?? lighter(button, light ? -0.08 : 0.06),

    "--ink-1": text,
    "--ink-2": second,
    "--ink-3": quiet,
    "--ink-4": colors["faint-icons"] ?? readable(between(quiet, background, 0.42), grounds, 3.08, light),
    "--ink-warm": warm,
    "--ink-warm-2": lighter(warm, light ? -0.05 : 0.04),

    "--hair-1": colors.line ?? between(background, button, 0.5),
    "--hair-2": colors.outline ?? between(background, button, light ? 0.9 : 0.85),
    "--hair-3": colors["outline-hover"] ?? lighter(button, light ? -0.13 : 0.1),

    "--lamp-1": fresh,
    "--lamp-2": colors["new-hover"] ?? lighter(fresh, light ? -0.04 : 0.05),
    "--lamp-ink": onFresh,
    "--sign-1": edge,
    "--red-1": problem,
    "--red-ink": colors["on-problem"] ?? fromLch([light ? 0.4 : 0.88, light ? 0.13 : 0.06, lchOf(problem)[2]]),
    "--green-1": good,

    ...lampLayers(fresh, background, light, [text, second], [background, sidebar, night["--night-3"], night["--night-5"]]),
    "--warm-a06": layer(warm, 0.06),
    "--warm-a24": layer(warm, 0.24),
    "--red-a16": layer(problem, 0.16),
    "--red-a42": layer(problem, 0.42),
    "--sign-a10": layer(edge, 0.1),
    "--sign-a28": layer(edge, 0.28),
    "--sign-a38": layer(edge, light ? 0.45 : 0.42),
    "--ink-a02": layer(ink, 0.02 * inkBy),
    "--ink-a04": layer(ink, 0.04 * inkBy),
    "--ink-a06": layer(ink, 0.06 * inkBy),
    "--ink-a07": layer(ink, 0.07 * inkBy),
    "--ink-a09": layer(ink, 0.09 * inkBy),
    "--ink-a10": layer(ink, 0.1 * inkBy),
    "--black-a45": layer(shade, 0.45),
    "--black-a60": layer(shade, 0.6),
    "--black-a70": layer(shade, 0.7),

    // Your own reaction's blue (#485), stronger than The door's: on a ground
    // that isn't blue it would be lost, as in Porch light. Laid over the
    // window's color, not a button's as there: a button is nearer the words,
    // and with this much blue in it the count couldn't be read.
    "--react-mine-wash": `color-mix(in oklab, var(--name-azure) ${mineShare(light) * 100}%, var(--surface-window))`,
    "--age-fade": ageFade(text, background),
  };
}
