/**
 * Contrast, computed from the tokens themselves (WCAG 2.1 relative luminance).
 *
 * Every text role must reach 4.5:1 on every surface text can sit on; icons and
 * other marks that are not text must reach 3:1; and all 16 name colors, read
 * out of the generated palette and converted from OKLCH, must reach 4.5:1 on
 * every surface a name can sit on. What has to be readable on what is
 * `core/readability.ts`, which the app also holds a person's own theme to
 * (#1106). The test reads `tokens.css`, so changing a value re-checks it; the
 * fix for a failure is a token, never this file.
 *
 * In every theme Linger comes with (#964, #1102): The door is what `:root`
 * declares, and each other theme tuned by hand is its `[data-theme="<id>"]`
 * block laid over that, as the page does. The rest are worked out from a file
 * in `themes/` (`core/themeColors.ts`) and laid over The door's block or
 * Daylight's. Every check below runs against each, at the same floors.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { NAME_COLORS } from "../../generated/palette.generated";
import { ageOpacity } from "../../lib/time";
import { between } from "../core/color";
import { CARD_WASH, DRAWN_FROM, missesIn, type Painted, RULES as KEPT_READABLE, settle, SHIMMER, unreadable } from "../core/readability";
import { lookOf, THEMES, TUNED } from "../core/theme";
import { MAIN_TOKENS, MORE_COLORS, tokensOf } from "../core/themeColors";
import { readThemeFile } from "../core/themeFile";

const HERE = dirname(fileURLToPath(import.meta.url));
const TOKENS = readFileSync(resolve(HERE, "tokens.css"), "utf8");
const PALETTE = readFileSync(resolve(HERE, "../../generated/palette.generated.css"), "utf8");
const PAGE = readFileSync(resolve(HERE, "../../../next.html"), "utf8");

type Rgb = [number, number, number];
type Rgba = [number, number, number, number];
type Vars = Map<string, string>;

/**
 * A sheet's top-level rules: each one's selectors and the custom properties
 * it declares, with `color-scheme` (whether a theme is light, #965). A rule
 * inside an at-rule (`@media`) isn't one: it applies only sometimes, and
 * none of them sets a color.
 */
function topRules(css: string): Array<{ selectors: string[]; vars: Vars }> {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: Array<{ selectors: string[]; vars: Vars }> = [];
  let at = 0;
  while (at < clean.length) {
    const open = clean.indexOf("{", at);
    if (open < 0) break;
    const head = clean.slice(at, open).trim();
    let depth = 0;
    let end = open;
    for (let i = open; i < clean.length; i += 1) {
      if (clean[i] === "{") depth += 1;
      if (clean[i] === "}") depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
    if (!head.startsWith("@")) {
      const vars: Vars = new Map();
      for (const found of clean.slice(open + 1, end).matchAll(/(--[\w-]+|color-scheme)\s*:\s*([^;]+);/g)) {
        if (found[1] && found[2]) vars.set(found[1], found[2].trim());
      }
      rules.push({ selectors: head.split(",").map((selector) => selector.trim()), vars });
    }
    at = end + 1;
  }
  return rules;
}

/** Custom properties a sheet declares on a bare `:root`, from every such rule in order. */
function rootVars(css: string): Vars {
  const vars: Vars = new Map();
  for (const rule of topRules(css)) {
    if (rule.selectors.includes(":root")) for (const [name, value] of rule.vars) vars.set(name, value);
  }
  return vars;
}

const RULES = topRules(TOKENS);
/** The door: everything `:root` declares. */
const DOOR = rootVars(TOKENS);
const NAMES = rootVars(PALETTE);
const THEME_RULE = /^\[data-theme="([\w-]+)"\]$/;

/**
 * Each theme and what it declares itself, The door's being `:root`'s: from
 * `tokens.css`, and from the generated palette, where a theme that needs its
 * own name colors gets them (Daylight, #965; every dark theme keeps The
 * door's).
 */
const OWN = new Map<string, Vars>();
for (const rule of [...RULES, ...topRules(PALETTE)]) {
  for (const selector of rule.selectors) {
    const id = THEME_RULE.exec(selector)?.[1];
    if (id === undefined) continue;
    const vars = OWN.get(id) ?? new Map<string, string>();
    if (!rule.selectors.includes(":root")) for (const [name, value] of rule.vars) vars.set(name, value);
    OWN.set(id, vars);
  }
}
const TUNED_IDS = [...OWN.keys()];

/**
 * A theme's tokens as the page has them, names included: its block laid over
 * The door's, and for one worked out from a file, its own colors over the
 * block it stands on (`lookOf`).
 */
function themeVars(id: string): Vars {
  const theme = THEMES.find((each) => each.id === id);
  if (!theme) throw new Error(`no theme ${id}`);
  const { base, tokens } = lookOf(theme);
  return new Map([...NAMES, ...DOOR, ...(OWN.get(base) ?? []), ...Object.entries(tokens)]);
}

const CARD = readFileSync(resolve(HERE, "../kit/Card.css"), "utf8");

/** How strong a tinted card's wash of a person's color is, read from `kit/Card.css`, as 0–1. */
function washOf(selector: string): number {
  const rule = new RegExp(`${selector.replace(/[[\]".]/g, "\\$&")}\\s*\\{[^}]*var\\(--card-tint\\)\\s+([\\d.]+)%`).exec(CARD);
  if (!rule?.[1]) throw new Error(`no wash found for ${selector} in kit/Card.css`);
  return Number(rule[1]) / 100;
}

const NAME = readFileSync(resolve(HERE, "../kit/Name.css"), "utf8");
const ROW = readFileSync(resolve(HERE, "../kit/Row.css"), "utf8");
const LIST = readFileSync(resolve(HERE, "../app/list/ListView.css"), "utf8");
const REACTIONS = readFileSync(resolve(HERE, "../app/chat/Reactions.css"), "utf8");
const BUTTON = readFileSync(resolve(HERE, "../kit/Button.css"), "utf8");
const STAGE = readFileSync(resolve(HERE, "../app/screen/ScreenStage.css"), "utf8");

/**
 * The token the first rule naming `selector` (alone or in a list) sets
 * `property` to in a sheet, as in `color: var(--text-offline)`, so a test
 * follows the stylesheet rather than a copy of it.
 */
function tokenIn(css: string, selector: string, property: string, sheet: string): string {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const escaped = selector.replace(/[[\]".:()]/g, "\\$&");
  const rule = new RegExp(`${escaped}[^{]*\\{[^}]*?(?<![\\w-])${property}\\s*:\\s*var\\((--[\\w-]+)\\)`).exec(clean);
  if (!rule?.[1]) throw new Error(`no ${property} found for ${selector} in ${sheet}`);
  return rule[1];
}

function resolveVar(vars: Vars, name: string, seen = new Set<string>()): string {
  const value = vars.get(name);
  if (value === undefined) throw new Error(`${name} is not defined in tokens.css`);
  const ref = /^var\((--[\w-]+)\)$/.exec(value);
  if (!ref?.[1]) return value;
  if (seen.has(ref[1])) throw new Error(`${name} refers to itself`);
  seen.add(ref[1]);
  return resolveVar(vars, ref[1], seen);
}

/** sRGB channel (0–1) to linear light. */
const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const clamp = (c: number) => Math.min(1, Math.max(0, c));

/** OKLCH (Björn Ottosson's OKLab) to gamma sRGB, 0–1. */
function oklch(l: number, c: number, hDeg: number): Rgb {
  const h = (hDeg * Math.PI) / 180;
  return oklab(l, c * Math.cos(h), c * Math.sin(h));
}

function oklab(l: number, a: number, b: number): Rgb {
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const r = 4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_;
  const g = -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_;
  const bl = -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_;
  return [toGamma(clamp(r)), toGamma(clamp(g)), toGamma(clamp(bl))];
}

/** Gamma sRGB to OKLab: lightness and its two color axes. */
function toOklab([red, green, blue]: Rgba): Rgb {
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

/** `color-mix(in oklab, var(--a) 30%, var(--b))`, as the page works it out. */
function mixed(vars: Vars, name: string): Rgba {
  const value = resolveVar(vars, name);
  const parts = /^color-mix\(in oklab, var\((--[\w-]+)\) ([\d.]+)%, var\((--[\w-]+)\)\)$/.exec(value);
  if (!parts?.[1] || !parts[2] || !parts[3]) throw new Error(`cannot read the mix "${value}"`);
  const top = toOklab(parseColor(resolveVar(vars, parts[1])));
  const under = toOklab(parseColor(resolveVar(vars, parts[3])));
  const part = Number(parts[2]) / 100;
  const at = (i: 0 | 1 | 2) => top[i] * part + under[i] * (1 - part);
  return [...oklab(at(0), at(1), at(2)), 1];
}

function parseColor(value: string): Rgba {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex?.[1]) {
    const n = Number.parseInt(hex[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1];
  }
  const rgb = /^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)(?:\s*\/\s*([\d.]+))?\s*\)$/.exec(value);
  if (rgb) {
    return [Number(rgb[1]) / 255, Number(rgb[2]) / 255, Number(rgb[3]) / 255, rgb[4] === undefined ? 1 : Number(rgb[4])];
  }
  const ok = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/.exec(value);
  if (ok) {
    const [r, g, b] = oklch(Number(ok[1]), Number(ok[2]), Number(ok[3]));
    return [r, g, b, 1];
  }
  throw new Error(`cannot read the color "${value}"`);
}

/** A translucent color laid over an opaque one. */
function over(top: Rgba, under: Rgba): Rgba {
  const a = top[3];
  return [top[0] * a + under[0] * (1 - a), top[1] * a + under[1] * (1 - a), top[2] * a + under[2] * (1 - a), 1];
}

function luminance([r, g, b]: Rgba): number {
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function ratio(a: Rgba, b: Rgba): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const PALETTE_KEYS = [...NAMES.keys()].filter((key) => key.startsWith("--name-"));

describe("the themes in tokens.css (#964)", () => {
  it("are the six tuned by hand, The door on :root, each as light and with the window color the app has for it", () => {
    expect([...TUNED_IDS].sort()).toEqual(TUNED.map((theme) => theme.id).sort());
    for (const theme of TUNED) {
      expect(resolveVar(themeVars(theme.id), "--surface-window"), theme.id).toBe(theme.window);
      expect(themeVars(theme.id).get("color-scheme"), theme.id).toBe(theme.light ? "light" : "dark");
    }
    const door = RULES.find((rule) => rule.selectors.includes('[data-theme="door"]'));
    expect(door?.selectors).toContain(":root");
  });

  // A theme on one element (the Theme picker's previews) takes any primitive
  // its block leaves out from the page's theme, not from The door.
  it("set every primitive The door's block does, so none comes from the page's theme", () => {
    const door = RULES.find((rule) => rule.selectors.includes('[data-theme="door"]'));
    const primitives = [...(door?.vars.keys() ?? [])];
    expect(primitives.length).toBeGreaterThan(40);
    const missing = [...OWN].flatMap(([id, vars]) => (id === "door" ? [] : primitives.filter((name) => !vars.has(name)).map((name) => `${id}: ${name}`)));
    expect(missing, missing.join("\n")).toEqual([]);
  });

  // Daylight (#965) is the one light theme. It says so, which the engine's
  // own scrollbars and form parts follow, and draws the 16 names in
  // linger-core's darker set from the generated palette; every dark theme
  // says dark and keeps The door's 16.
  it("say whether they're light, and the light one alone has its own 16 names, from the palette", () => {
    const light = TUNED_IDS.filter((id) => themeVars(id).get("color-scheme") === "light");
    expect(light).toEqual(["daylight"]);
    for (const id of TUNED_IDS) {
      expect(themeVars(id).get("color-scheme"), id).toBe(light.includes(id) ? "light" : "dark");
      const own = PALETTE_KEYS.filter((name) => OWN.get(id)?.has(name));
      expect(own, id).toEqual(light.includes(id) ? PALETTE_KEYS : []);
    }
    const fromPalette = topRules(PALETTE).filter((rule) => rule.selectors.includes('[data-theme="daylight"]'));
    expect(fromPalette.flatMap((rule) => [...rule.vars.keys()]).sort()).toEqual([...PALETTE_KEYS].sort());
  });

  it("set only tokens The door has, so a theme can't add a color nothing else knows", () => {
    const strays = [...OWN].flatMap(([id, vars]) => [...vars.keys()].filter((name) => !DOOR.has(name) && !NAMES.has(name)).map((name) => `${id}: ${name}`));
    expect(strays, strays.join("\n")).toEqual([]);
  });

  // `next.html` paints the page before its styles load, so a window never
  // flashes white; in each theme it has to be that theme's window color, or
  // it flashes another one.
  it("paint the page before its styles load in each theme's own window color (next.html)", () => {
    const style = /<style>([\s\S]*?)<\/style>/.exec(PAGE)?.[1] ?? "";
    const painted = new Map<string, string>();
    for (const found of style.matchAll(/html(?:\[data-theme="([\w-]+)"\])?\s*\{\s*background:\s*var\(--night-2, (#[0-9a-f]{6})\);\s*\}/gi)) {
      painted.set(found[1] ?? "door", (found[2] ?? "").toLowerCase());
    }
    const wanted = new Map(TUNED_IDS.map((id) => [id, resolveVar(themeVars(id), "--surface-window").toLowerCase()]));
    expect(painted).toEqual(wanted);
    // Any other theme brings its window color as the token the page reads.
    expect(resolveVar(DOOR, "--surface-window")).toBe(DOOR.get("--night-2"));
    for (const theme of THEMES.filter((each) => each.colors)) expect(themeVars(theme.id).get("--night-2"), theme.id).toBe(theme.window);
  });

  // People chose these six and are used to them: what works the other themes
  // out must never reach them (#1102).
  it("wear their own block and nothing worked out", () => {
    for (const theme of TUNED) expect(lookOf(theme), theme.id).toEqual({ base: theme.id, tokens: {} });
  });
});

describe("the themes worked out from their files (#1102)", () => {
  const FROM_FILES = THEMES.filter((theme) => theme.colors);

  it("set every primitive The door's block does, and only tokens it has", () => {
    const door = RULES.find((rule) => rule.selectors.includes('[data-theme="door"]'));
    const primitives = [...(door?.vars.keys() ?? [])];
    expect(FROM_FILES.length).toBeGreaterThan(15);
    for (const theme of FROM_FILES) {
      const set = Object.keys(lookOf(theme).tokens);
      expect(primitives.filter((name) => !set.includes(name)), theme.id).toEqual([]);
      expect(set.filter((name) => !DOOR.has(name)), theme.id).toEqual([]);
    }
  });

  it("change no name's color: a dark one draws The door's 16, a light one Daylight's", () => {
    for (const theme of FROM_FILES) {
      const like = themeVars(theme.light ? "daylight" : "door");
      const here = themeVars(theme.id);
      for (const name of [...PALETTE_KEYS, "color-scheme"]) expect(here.get(name), `${theme.id} ${name}`).toBe(like.get(name));
    }
  });
});

/** What a role is painted with in a theme, worked out from the stylesheet as the page would. */
function paintedIn(vars: Vars): Painted {
  return (role) => {
    const [r, g, b, alpha] = resolveVar(vars, role).startsWith("color-mix(") ? mixed(vars, role) : parseColor(resolveVar(vars, role));
    return { rgb: [r, g, b], alpha };
  };
}

// The rules are `core/readability.ts`'s, one copy, which the app runs over a
// person's own theme too (#1106). Here they're run over every theme Linger
// comes with, on the colors read out of the stylesheets.
describe.each(THEMES.map((theme) => theme.id))("contrast of the new client's tokens, in %s", (theme) => {
  const vars = themeVars(theme);
  const painted = paintedIn(vars);
  const names = PALETTE_KEYS.map((name) => [name, painted(name).rgb] as const);
  const misses = missesIn(painted, names, vars.get("color-scheme") === "light");

  it("reads all 16 names", () => {
    expect(names).toHaveLength(16);
  });

  it.each(KEPT_READABLE)("keeps %s readable", (rule) => {
    const bad = misses.filter((miss) => miss.rule === rule).map((miss) => miss.what);
    expect(bad, bad.join("\n")).toEqual([]);
  });

  // Older words fade (SPEC §5.6, lib/time.ts's ageOpacity), as much as the
  // theme's `--age-fade` says (app/chat/MessageRow.css). On night fading
  // dims; on paper it washes out and takes more contrast at the same
  // strength (#965). Each step takes about as much of the words' contrast in
  // every theme as it does in The door: a light theme fading as far as night
  // would leave old words half as clear, and one not fading would lose the
  // sense of walking into the past.
  it("fades old words by about as much contrast as The door does", () => {
    const hour = 60 * 60 * 1000;
    const steps = [ageOpacity(0, 2 * hour), ageOpacity(0, 30 * 24 * hour)];
    expect(steps).toEqual([0.88, 0.78]);
    const kept = (vars: Vars, step: number) => {
      const read = (name: string) => parseColor(resolveVar(vars, name));
      const opacity = 1 - (1 - step) * Number(resolveVar(vars, "--age-fade"));
      const [r, g, b] = read("--text-primary");
      const window = read("--surface-window");
      return ratio(over([r, g, b, opacity], window), window) / ratio(read("--text-primary"), window);
    };
    for (const step of steps) {
      const door = kept(themeVars("door"), step);
      const here = kept(vars, step);
      expect(Math.abs(here - door), `at ${step}, ${theme} keeps ${here.toFixed(3)} of its words' contrast, The door ${door.toFixed(3)}`).toBeLessThan(0.035);
    }
  });
});

// The rules name roles and strengths that stylesheets choose. Each of these
// is read from the sheet that chooses it, so a change there fails here until
// the rule follows.
describe("what the readability rules are about", () => {
  it("is what the stylesheets draw", () => {
    // Whoever's color a person's card is washed in (`kit/Card.css`).
    expect(washOf('.k-popover[data-tinted="yes"]')).toBe(CARD_WASH.popover);
    expect(washOf('.k-card[data-tinted="yes"]')).toBe(CARD_WASH.card);
    // The list your own card sits on while you're away, and an offline name (#274).
    expect(tokenIn(LIST, ".nx-list", "background", "app/list/ListView.css")).toBe("--surface-window");
    expect(tokenIn(NAME, ':root .name.k-name[data-dim="yes"]', "color", "kit/Name.css")).toBe("--text-offline");
    expect(tokenIn(ROW, ".k-row-main:hover:not(:disabled)", "background", "kit/Row.css")).toBe("--surface-hover");
    // Whose screen you're watching is written on it, so it's one of the
    // surfaces words are checked on (#1106).
    expect(tokenIn(STAGE, ".nx-stage", "background", "app/screen/ScreenStage.css")).toBe("--surface-sunken");
    // The main button, and pointed at.
    expect(tokenIn(BUTTON, '.k-button[data-variant="primary"]', "color", "kit/Button.css")).toBe("--text-on-accent");
    expect(tokenIn(BUTTON, '.k-button[data-variant="primary"]:hover:not(:disabled, [aria-disabled="true"])', "background", "kit/Button.css")).toBe("--accent-hover");
    // A reaction's count: anybody's, one pointed at, and yours (#485).
    const pill = (selector: string) => ["color", "background"].map((property) => tokenIn(REACTIONS, selector, property, "app/chat/Reactions.css"));
    expect(pill(".nx-react-pill")).toEqual(["--text-secondary", "--surface-control"]);
    expect(pill(".nx-react-pill:hover")).toEqual(["--text-primary", "--surface-control-hover"]);
    expect(pill('.nx-react-pill[data-mine="yes"]')).toEqual(["--text-primary", "--react-mine-wash"]);
  });

  // The app checks a theme from its file's colors, without a page: which
  // primitive each role is, and the two shimmers, are copies of `tokens.css`.
  it("is drawn from the primitives the app thinks it is", () => {
    const last = (name: string): string => {
      const ref = /^var\((--[\w-]+)\)$/.exec(DOOR.get(name) ?? "");
      return ref?.[1] ? last(ref[1]) : name;
    };
    for (const [role, primitive] of Object.entries(DRAWN_FROM)) expect(last(role), role).toBe(primitive);
    expect(DOOR.get("--name-shimmer")).toBe(SHIMMER.dark);
    expect(OWN.get("daylight")?.get("--name-shimmer")).toBe(SHIMMER.light);
    const generated = Object.entries(NAME_COLORS).map(([set, names]) => [set, Object.entries(names).map(([key, lch]) => [`--name-${key}`, `oklch(${lch.join(" ")})`])]);
    expect(generated).toEqual([
      ["dark", [...NAMES]],
      ["light", PALETTE_KEYS.map((name) => [name, OWN.get("daylight")?.get(name)])],
    ]);
  });

  // The same answer from a file's colors as from the stylesheet, for themes
  // that pass and ones that don't: every theme from a file as it is, and with
  // its words faded toward its background until some can't be read.
  it("comes to the same from a theme's file as from the stylesheet", () => {
    let bad = 0;
    for (const { id, light, colors } of THEMES) {
      if (!colors) continue;
      for (const part of [0, 0.15, 0.3]) {
        const faded = { ...colors, text: between(colors.text, colors.background, part), button: between(colors.button, colors.text, part) };
        const vars = new Map([...themeVars(light ? "daylight" : "door"), ...Object.entries(tokensOf(faded))]);
        const painted = paintedIn(vars);
        const names = PALETTE_KEYS.map((name) => [name, painted(name).rgb] as const);
        const sheet = missesIn(painted, names, light, faded);
        expect([...unreadable(faded).keys()].sort(), `${id}, ${part} faded`).toEqual([...new Set(sheet.map((miss) => miss.color))].sort());
        bad += sheet.length > 0 ? 1 : 0;
      }
    }
    expect(bad).toBeGreaterThan(20);
  });

  // One of the six tuned by hand can be saved as a file too, or started from:
  // its block gives every color a file has, and what comes of them is it again.
  it("lets each of the six become a file that reads, and is still that theme", () => {
    for (const { id } of TUNED) {
      const vars = themeVars(id);
      const at = (tokens: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(tokens).map(([name, token]) => [name, (vars.get(token) ?? "").toLowerCase()]));
      const file = readThemeFile(JSON.stringify({ "linger-theme": 1, name: id, colors: { ...at(MAIN_TOKENS), ...at(MORE_COLORS) } }));
      if (!file.ok) throw new Error(`${id}: ${file.words}`);
      expect([...unreadable(file.colors)], id).toEqual([]);
      const tokens = tokensOf(file.colors);
      for (const token of [...Object.values(MAIN_TOKENS), ...Object.values(MORE_COLORS)]) expect(tokens[token], `${id} ${token}`).toBe(vars.get(token)?.toLowerCase());
      // Making a theme from one starts with its main colors and works out the
      // rest (`startingColors`, #1107). That has to begin readable, with no
      // more than a color or two moved to get there.
      const main = readThemeFile(JSON.stringify({ "linger-theme": 1, name: id, colors: at(MAIN_TOKENS) }));
      if (!main.ok) throw new Error(`${id}: ${main.words}`);
      expect(settle(main.colors)?.changed.size, `${id}, from its main colors`).toBeLessThanOrEqual(2);
    }
  });
});
