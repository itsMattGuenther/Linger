/**
 * A theme as a file (SPEC §5.3, #1106): what one may hold, reading one
 * somebody sent, and writing one to send.
 *
 * It's the same small JSON file the themes Linger comes with are
 * (`themes/`): a number that says it's a theme and which kind, a name, and
 * colors. Nothing else. A file comes from anybody, so it's read strictly: a key
 * that isn't one of the known ones refuses the whole file, a color is six hex
 * digits and nothing a stylesheet could do more with, and the theme is built
 * again from what was checked rather than handed on. So the most a stranger's
 * file can do is color the app.
 *
 * Whether the colors can be read is asked after this (`readability.ts`):
 * those have a fix to offer, and a file that isn't a theme hasn't.
 */
import { displayNameProblem } from "../../lib/account";
import { COLOR_LABELS, type ColorName, type MainColors, MAIN_COLORS, MORE_COLORS, type MoreColor, type ThemeColors } from "./themeColors";

/** The kind of theme file this version writes, and the newest it can read. */
const VERSION = 1;
/** Nothing a theme can hold comes near it, so anything bigger isn't one. */
export const FILE_LIMIT_BYTES = 16 * 1024;

const HEX = /^#[0-9a-f]{6}$/i;
const NOT_A_THEME = "That isn't a Linger theme.";

export interface NamedColors {
  name: string;
  colors: ThemeColors;
}

/** What a file turned out to be: a theme, or why not, in words. */
export type ReadTheme = ({ ok: true } & NamedColors) | { ok: false; words: string };

const no = (words: string): ReadTheme => ({ ok: false, words });
const isMore = (key: string): key is MoreColor => Object.hasOwn(MORE_COLORS, key);
const isMain = (key: string): key is keyof MainColors => (MAIN_COLORS as readonly string[]).includes(key);

/** What a file has in place of something it should, short and plain enough to say back. */
const quoted = (key: string): string => (/^[\w -]{1,24}$/.test(key) ? `“${key}”` : "something");

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : null;
}

/** A theme from a file's words. */
export function readThemeFile(text: string): ReadTheme {
  if (text.length > FILE_LIMIT_BYTES) return no("That file is too big to be a theme.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\u{FEFF}/u, ""));
  } catch {
    return no(NOT_A_THEME);
  }
  const file = record(parsed);
  const version = file?.["linger-theme"];
  if (!file || typeof version !== "number" || !Number.isInteger(version) || version < 1) return no(NOT_A_THEME);
  if (version > VERSION) return no("That theme needs a newer Linger. Update, then open it again.");
  const stray = Object.keys(file).find((key) => key !== "linger-theme" && key !== "name" && key !== "colors");
  if (stray !== undefined) return no(`That file has ${quoted(stray)} in it. A theme can only have a name and colors, so Linger didn't open it.`);
  const { name } = file;
  if (typeof name !== "string" || name.trim() === "") return no("That theme has no name.");
  if (displayNameProblem(name) !== null) return no("That theme's name can't be used. A name is up to 32 ordinary characters.");
  const colors = readColors(file.colors);
  return typeof colors === "string" ? no(colors) : { ok: true, name: name.trim(), colors };
}

/** The colors, each checked, or what's wrong with them in words. */
function readColors(value: unknown): ThemeColors | string {
  const given = record(value);
  if (!given) return "That theme has no colors.";
  const stray = Object.keys(given).find((key) => !isMain(key) && !isMore(key));
  if (stray !== undefined) return `That theme sets a color Linger doesn't have: ${quoted(stray)}.`;
  const missing = MAIN_COLORS.find((key) => given[key] === undefined);
  if (missing !== undefined) return `That theme is missing a color: ${COLOR_LABELS[missing]}.`;
  const colors: Partial<Record<ColorName, string>> = {};
  for (const [key, color] of Object.entries(given)) {
    if (!isMain(key) && !isMore(key)) continue;
    if (typeof color !== "string" || !HEX.test(color)) return `${COLOR_LABELS[key]} in that theme isn't a color. Each one is written like #1b2434.`;
    colors[key] = color.toLowerCase();
  }
  return whole(colors);
}

/** The same colors in one order, all the main ones there: `readColors` has made sure of it. */
function whole(colors: Partial<Record<ColorName, string>>): ThemeColors {
  const at = (key: keyof MainColors): string => colors[key] ?? "#000000";
  const more = Object.keys(MORE_COLORS)
    .filter(isMore)
    .flatMap((key) => (colors[key] === undefined ? [] : [[key, colors[key]] as const]));
  return {
    background: at("background"),
    sidebar: at("sidebar"),
    card: at("card"),
    selected: at("selected"),
    button: at("button"),
    text: at("text"),
    quiet: at("quiet"),
    new: at("new"),
    good: at("good"),
    problem: at("problem"),
    edge: at("edge"),
    ...Object.fromEntries(more),
  };
}

/** What's wrong with a theme's name as it's typed, or null (#1107). An empty one isn't wrong yet, only not done. */
export function themeNameProblem(typed: string, taken: ReadonlySet<string>): string | null {
  const name = typed.trim();
  if (name === "") return null;
  if (displayNameProblem(name) !== null) return "A name is up to 32 ordinary characters.";
  return taken.has(name) ? "There's already a theme with that name." : null;
}

/** Whether two themes have the same colors, every one. */
export function sameColors(a: ThemeColors, b: ThemeColors): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((key) => (isMain(key) || isMore(key)) && a[key] === b[key]);
}

/** A theme as the words of a file, as `readThemeFile` reads it back. */
export function themeFileText({ name, colors }: NamedColors): string {
  return `${JSON.stringify({ "linger-theme": VERSION, name, colors: whole(colors) }, null, 2)}\n`;
}
