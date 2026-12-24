/**
 * Whether a theme can be read, and the closest shades that can (SPEC §5.3,
 * #1106). A theme somebody was sent, or is making, has to pass the same rules
 * as the ones Linger comes with, so the rules are written once, here:
 * `styles/contrast.test.ts` runs them over every theme in `tokens.css` and
 * `themes/`, and the app runs them over a person's own.
 *
 * Each miss names the color to change and says what's wrong in words, since
 * "4.31:1 on --surface-hover" helps nobody pick a better grey.
 */
import { NAME_COLORS } from "../../generated/palette.generated";
import { contrast, fromLch, laidOver, type Lch, lchOf, mixed, type Rgb, rgbOf, shown } from "./color";
import { type ColorName, isLight, mineShare, type ThemeColors, type Tokens, tokensOf } from "./themeColors";

/** A color as it's painted: solid, or laid over whatever is behind it. */
export interface Paint {
  rgb: Rgb;
  alpha: number;
}

/** What a role is painted with, by its name in `tokens.css`. */
export type Painted = (role: string) => Paint;

/** The rules, by what they keep readable. */
export const RULES = ["words", "marks", "names", "names on a tinted card", "names under a shimmer", "a lit row", "your card while you're away", "a reaction's count", "controls"] as const;
export type Rule = (typeof RULES)[number];

export interface Miss {
  rule: Rule;
  /** What missed, by its tokens, and by how much: for the test, and whoever fixes a theme by hand. */
  what: string;
  /** The color to change. */
  color: ColorName;
  /** What's wrong, to the person whose theme it is. */
  words: string;
}

const TEXT = 4.5;
const MARK = 3;

/** How strongly a tinted card is washed in a person's color, where it's strongest (`kit/Card.css`). */
export const CARD_WASH = { popover: 0.13, card: 0.08 } as const;

/** Every solid surface words, icons and names sit on, what it is to a person, and the color it comes from. */
function surfacesOf(colors: ThemeColors | null, light: boolean): Array<{ role: string; on: string; color: ColorName }> {
  const own = (name: ColorName, otherwise: ColorName): ColorName => (colors?.[name] === undefined ? otherwise : name);
  return [
    { role: "--surface-window", on: "the background", color: "background" },
    { role: "--surface-sunken", on: "the sidebar", color: "sidebar" },
    { role: "--surface-raised", on: "cards", color: "card" },
    { role: "--surface-popover", on: "menus", color: own("menu", "card") },
    { role: "--surface-titlebar", on: "the title bar", color: own("title-top", light ? "sidebar" : "card") },
    { role: "--surface-titlebar-end", on: "the title bar", color: own("title-bottom", light ? "sidebar" : "card") },
    { role: "--surface-hover", on: "a selected row", color: "selected" },
  ];
}

/**
 * Everything in a theme that can't be read. `names` are the 16 name colors
 * it's drawn with. `colors` are the theme's own, when it has a file, so a
 * color the file sets itself is the one to change.
 */
export function missesIn(painted: Painted, names: ReadonlyArray<readonly [string, Rgb]>, light: boolean, colors: ThemeColors | null = null): Miss[] {
  const misses: Miss[] = [];
  const own = (name: ColorName, otherwise: ColorName): ColorName => (colors?.[name] === undefined ? otherwise : name);
  const solid = (role: string): Rgb => painted(role).rgb;
  /** A see-through layer over a solid color. */
  const washed = (role: string, under: Rgb): Rgb => {
    const { rgb, alpha } = painted(role);
    return laidOver(rgb, alpha, under);
  };
  const check = (rule: Rule, what: string, top: Rgb, under: Rgb, floor: number, color: ColorName, words: string) => {
    const got = contrast(top, under);
    if (got < floor) misses.push({ rule, what: `${what}: ${got.toFixed(2)}:1, needs ${floor}:1`, color, words });
  };
  const surfaces = surfacesOf(colors, light);

  // The surfaces first: a friend's name keeps its color in every theme, so
  // where names can't be read it's the surface that has to change.
  const band = painted("--name-shimmer");
  for (const { role, on, color } of surfaces) {
    const words = `People's names are hard to read on ${on}.`;
    for (const [name, rgb] of names) {
      check("names", `${name} on ${role}`, rgb, solid(role), TEXT, color, words);
      // A Shimmer name's band repaints the letters it crosses (`kit/Name.css`).
      check("names under a shimmer", `${name} under the band on ${role}`, laidOver(band.rgb, band.alpha, rgb), solid(role), TEXT, color, words);
    }
  }
  // A person's card is washed faintly in their color (`kit/Card.css`): a name
  // stays readable where the wash is strongest, whoever's color it is.
  for (const [role, strength, color] of [
    ["--surface-popover", CARD_WASH.popover, own("menu", "card")],
    ["--surface-raised", CARD_WASH.card, "card"],
  ] as const) {
    for (const [tint, wash] of names) {
      const behind = laidOver(wash, strength, solid(role));
      for (const [name, rgb] of names) check("names on a tinted card", `${name} on ${role} washed in ${tint}`, rgb, behind, TEXT, color, "People's names are hard to read on their own card.");
    }
  }

  const words: Array<[string, ColorName]> = [
    ["--text-primary", "text"],
    ["--text-secondary", own("second-text", "quiet")],
    ["--text-muted", "quiet"],
    ["--text-offline", "quiet"],
    ["--text-away", own("away", "text")],
    ["--text-accent", "new"],
    ["--text-danger", "problem"],
    ["--text-success", "good"],
  ];
  const marks: Array<[string, ColorName]> = [
    ["--icon-default", own("second-text", "quiet")],
    ["--icon-muted", "quiet"],
    ["--icon-faint", own("faint-icons", "quiet")],
    ["--accent", "new"],
    ["--focus", "new"],
    ["--danger", "problem"],
    ["--success", "good"],
  ];
  for (const { role, on } of surfaces) {
    for (const [word, color] of words) check("words", `${word} on ${role}`, solid(word), solid(role), TEXT, color, `Hard to read on ${on}.`);
    for (const [mark, color] of marks) check("marks", `${mark} on ${role}`, solid(mark), solid(role), MARK, color, `Hard to see on ${on}.`);
  }

  // A DM you haven't read is lit in the color for something new (#291): its
  // row, a folded heading, and its tab on the title bar, pointed at or not.
  // Muted words are drawn secondary there (`kit/SectionLabel.css`).
  for (const wash of ["--lit-wash", "--lit-wash-hover"]) {
    for (const surface of ["--surface-window", "--surface-sunken", "--surface-titlebar", "--surface-titlebar-end"]) {
      const behind = washed(wash, solid(surface));
      check("a lit row", `--text-primary on ${wash} over ${surface}`, solid("--text-primary"), behind, TEXT, "text", "Hard to read on an unread row.");
      check("a lit row", `--text-secondary on ${wash} over ${surface}`, solid("--text-secondary"), behind, TEXT, own("second-text", "quiet"), "Hard to read on an unread row.");
    }
  }

  // Your own card in the list while you're away, and I'm back on it (#392).
  const card = washed("--away-wash", solid("--surface-window"));
  const onCard = "Hard to read on your card while you're away.";
  for (const [name, rgb] of names) check("your card while you're away", `${name} on --away-wash over the list`, rgb, card, TEXT, "background", "Your name is hard to read on your card while you're away.");
  for (const [word, color] of [
    ["--text-primary", "text"],
    ["--text-secondary", own("second-text", "quiet")],
    ["--text-muted", "quiet"],
    ["--text-away", own("away", "text")],
  ] as const) {
    check("your card while you're away", `${word} on --away-wash over the list`, solid(word), card, TEXT, color, onCard);
  }
  for (const fill of ["--away-fill", "--away-fill-hover"]) {
    check("your card while you're away", `--text-on-away on ${fill}`, solid("--text-on-away"), solid(fill), TEXT, own("away", "text"), "The words on I'm back are hard to read.");
    check("your card while you're away", `${fill} against the card`, solid(fill), card, MARK, own("away", "text"), "I'm back is hard to see on your card.");
  }

  // A reaction's count is small words on a fill of its own (#485): anybody's,
  // one pointed at, and yours, whose blue is laid over a color of the theme's.
  const count = "The count on a reaction is hard to read.";
  check("a reaction's count", "--text-secondary on --surface-control", solid("--text-secondary"), solid("--surface-control"), TEXT, "button", count);
  check("a reaction's count", "--text-primary on --surface-control-hover", solid("--text-primary"), solid("--surface-control-hover"), TEXT, own("button-hover", "button"), count);
  check("a reaction's count", "--text-primary on --react-mine-wash", solid("--text-primary"), solid("--react-mine-wash"), TEXT, "text", "The count on your own reaction is hard to read.");

  const window = solid("--surface-window");
  check("controls", "--text-on-accent on --accent", solid("--text-on-accent"), solid("--accent"), TEXT, own("on-new", "new"), "The words on the main button are hard to read.");
  check("controls", "--text-on-accent on --accent-hover", solid("--text-on-accent"), solid("--accent-hover"), TEXT, own("new-hover", own("on-new", "new")), "The words on the main button are hard to read while it's pointed at.");
  check("controls", "--text-on-danger on --danger-wash over a window", solid("--text-on-danger"), washed("--danger-wash", window), TEXT, own("on-problem", "problem"), "The words on its button are hard to read.");
  check("controls", "--text-primary on --accent-wash-strong over a window", solid("--text-primary"), washed("--accent-wash-strong", window), TEXT, "text", "Hard to read on something new.");
  check("controls", "--text-accent on --accent-wash-stronger over a window", solid("--text-accent"), washed("--accent-wash-stronger", window), TEXT, "new", "Hard to read on its own tint.");
  check("controls", "--icon-default on --surface-control", solid("--icon-default"), solid("--surface-control"), MARK, "button", "What's on a button is hard to see.");
  check("controls", "a switch's thumb on its track, off", solid("--text-secondary"), solid("--surface-control"), MARK, "button", "What's on a button is hard to see.");
  check("controls", "a switch's thumb on its track, on", solid("--text-on-accent"), solid("--accent"), MARK, own("on-new", "new"), "A switch that's on is hard to see.");
  check("controls", "a switch's track, on, on a window", solid("--accent"), window, MARK, "new", "A switch that's on is hard to see.");
  return misses;
}

/** What each role above draws from, as `tokens.css` has it; `contrast.test.ts` holds the two together. */
export const DRAWN_FROM: Readonly<Record<string, `--${string}`>> = {
  "--surface-window": "--night-2",
  "--surface-sunken": "--night-1",
  "--surface-raised": "--night-6",
  "--surface-popover": "--night-4",
  "--surface-titlebar": "--night-5",
  "--surface-titlebar-end": "--night-3",
  "--surface-hover": "--night-7",
  "--surface-control": "--night-8",
  "--surface-control-hover": "--night-9",
  "--text-primary": "--ink-1",
  "--text-secondary": "--ink-2",
  "--text-muted": "--ink-3",
  "--text-offline": "--ink-3",
  "--text-away": "--ink-warm",
  "--text-accent": "--lamp-1",
  "--text-danger": "--red-1",
  "--text-success": "--green-1",
  "--text-on-accent": "--lamp-ink",
  "--text-on-danger": "--red-ink",
  "--text-on-away": "--night-2",
  "--icon-default": "--ink-2",
  "--icon-muted": "--ink-3",
  "--icon-faint": "--ink-4",
  "--accent": "--lamp-1",
  "--accent-hover": "--lamp-2",
  "--focus": "--lamp-1",
  "--danger": "--red-1",
  "--success": "--green-1",
  "--accent-wash-strong": "--lamp-a12",
  "--accent-wash-stronger": "--lamp-a16",
  "--lit-wash": "--lamp-a12",
  "--lit-wash-hover": "--lamp-a16",
  "--away-wash": "--warm-a06",
  "--away-fill": "--ink-warm",
  "--away-fill-hover": "--ink-warm-2",
  "--danger-wash": "--red-a16",
};
/** The shimmer's band is the block's a theme stands on: The door's, or Daylight's for a light one. */
export const SHIMMER = { dark: "rgb(255 255 255 / 0.6)", light: "rgb(29 37 56 / 0.6)" } as const;

/** A color as a token writes it: `#rrggbb`, or `rgb(r g b / a)`. */
function paintOf(value: string): Paint {
  if (value.startsWith("#")) return { rgb: rgbOf(value), alpha: 1 };
  const [r = 0, g = 0, b = 0, alpha = 1] = (value.match(/[\d.]+/g) ?? []).map(Number);
  return { rgb: [r / 255, g / 255, b / 255], alpha };
}

/** The 16 name colors by their tokens, as a screen shows them. */
function namesIn(set: Readonly<Record<string, Lch>>): ReadonlyArray<readonly [string, Rgb]> {
  return Object.entries(set).map(([key, color]) => [`--name-${key}`, shown(color)] as const);
}
const NAMES = { dark: namesIn(NAME_COLORS.dark), light: namesIn(NAME_COLORS.light) };

/**
 * Whether a theme with these colors can be read: empty when it can, or else
 * the colors that may need to change and what's wrong with each. Some are only
 * wrong because another is: a button looks at fault while the words on it are
 * too faint. `settle` says which really have to change.
 */
export function unreadable(colors: ThemeColors): Map<ColorName, string> {
  const light = isLight(colors);
  const tokens: Tokens = tokensOf(colors);
  const names = NAMES[light ? "light" : "dark"];
  const known = new Map<string, Paint>();
  const paint = (role: string): Paint => {
    if (role === "--name-shimmer") return paintOf(SHIMMER[light ? "light" : "dark"]);
    if (role === "--react-mine-wash") {
      const azure = names.find(([name]) => name === "--name-azure")?.[1] ?? [0, 0, 0];
      return { rgb: mixed(azure, mineShare(light), rgbOf(colors.background)), alpha: 1 };
    }
    const from = DRAWN_FROM[role];
    const value = from && tokens[from];
    if (!value) throw new Error(`nothing says what ${role} is drawn from`);
    return paintOf(value);
  };
  const painted: Painted = (role) => {
    const held = known.get(role) ?? paint(role);
    known.set(role, held);
    return held;
  };
  const said = new Map<ColorName, string>();
  for (const miss of missesIn(painted, names, light, colors)) if (!said.has(miss.color)) said.set(miss.color, miss.words);
  return said;
}

/** The surfaces: put right first, since what's on them can't be judged until they are. */
const GROUNDS: ReadonlySet<ColorName> = new Set<ColorName>(["background", "sidebar", "card", "selected", "menu", "title-top", "title-bottom"]);

/**
 * The nearest shade of one color that can be read: the same hue, only lighter
 * or darker, and paler where no lightness of it is enough. Null when another
 * color has to change first.
 */
export function closest(colors: ThemeColors, name: ColorName): string | null {
  const from = colors[name];
  if (from === undefined) return null;
  const [lightness, strength, hue] = lchOf(from);
  for (const pale of [1, 0.6, 0.3, 0]) {
    for (let step = pale === 1 ? 1 : 0; step <= 100; step += 1) {
      for (const by of [step * 0.01, step * -0.01]) {
        const l = lightness + by;
        if (l < 0 || l > 1) continue;
        const tried = fromLch([l, strength * pale, hue]);
        const left = unreadable({ ...colors, [name]: tried });
        if (left.has(name)) continue;
        // A word's shade doesn't count while the surface under it is still wrong.
        if (GROUNDS.has(name) || ![...left.keys()].some((other) => GROUNDS.has(other))) return tried;
      }
    }
  }
  return null;
}

/** A theme made readable: its colors now, and each one that had to change, with what was wrong with it. */
export interface Settled {
  colors: ThemeColors;
  changed: ReadonlyMap<ColorName, string>;
}

/**
 * The whole theme made readable, each color moved as little as it takes and
 * none moved that needn't be: the surfaces first, then the words, then what's
 * under them, looking again after each. Null when it can't be done that way.
 */
export function settle(colors: ThemeColors): Settled | null {
  let now = colors;
  const changed = new Map<ColorName, string>();
  for (let round = 0; round < 40; round += 1) {
    const wrong = unreadable(now);
    const next = [...wrong.keys()].find((name) => GROUNDS.has(name)) ?? [...wrong.keys()][0];
    if (next === undefined) return { colors: now, changed };
    const better = closest(now, next);
    if (better === null) return null;
    if (!changed.has(next)) changed.set(next, wrong.get(next) ?? "");
    now = { ...now, [next]: better };
  }
  return null;
}
