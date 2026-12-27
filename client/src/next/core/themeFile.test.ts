import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import monokai from "../themes/monokai.json";
import { unreadable } from "./readability";
import { COLOR_LABELS, MAIN_COLORS, MORE_COLORS } from "./themeColors";
import { FILE_LIMIT_BYTES, readThemeFile, sameColors, themeFileText, themeNameProblem } from "./themeFile";

const THEMES = resolve(dirname(fileURLToPath(import.meta.url)), "../themes");
const { colors } = monokai;

/** A theme file with something changed. */
const file = (change: Record<string, unknown> = {}) => JSON.stringify({ ...monokai, ...change });
const words = (text: string): string => {
  const read = readThemeFile(text);
  if (read.ok) throw new Error(`it read: ${read.name}`);
  return read.words;
};

/** The skill that has a person's own agent write a theme (#1119). */
const SKILL = resolve(THEMES, "../../../../agents/skills/linger-theme");

describe("what the linger-theme skill says a theme is (#1119)", () => {
  it("has an example Linger opens, with nothing in it too hard to read", () => {
    const read = readThemeFile(readFileSync(resolve(SKILL, "example.json"), "utf8"));
    if (!read.ok) throw new Error(read.words);
    expect([...unreadable(read.colors)]).toEqual([]);
  });

  it("names every color a file can have, and no other", () => {
    const [main = "", more = ""] = readFileSync(resolve(SKILL, "SKILL.md"), "utf8").split("## The extra colors");
    const named = (text: string) => [...(text.split("| Color | What it paints |")[1]?.split("\n\n")[0] ?? "").matchAll(/^\| `([\w-]+)`/gm)].map((match) => match[1]);
    expect(named(main)).toEqual([...MAIN_COLORS]);
    expect(named(more)).toEqual(Object.keys(MORE_COLORS));
  });
});

describe("a theme file (#1106)", () => {
  it("is what each theme Linger comes with is", () => {
    const files = readdirSync(THEMES);
    expect(files.length).toBeGreaterThan(15);
    for (const name of files) {
      const text = readFileSync(resolve(THEMES, name), "utf8");
      expect(readThemeFile(text), name).toEqual({ ok: true, name: JSON.parse(text).name, colors: JSON.parse(text).colors });
    }
  });

  it("reads back as it was written, any extra colors with it, whatever order or case they came in", () => {
    const all = { ...Object.fromEntries(Object.keys(MORE_COLORS).map((key, at) => [key, `#0000${(at + 16).toString(16)}`])), ...colors };
    const read = readThemeFile(`\u{FEFF}${file({ name: "  Lake  ", colors: Object.fromEntries(Object.entries(all).reverse().map(([key, hex]) => [key, hex.toUpperCase()])) })}`);
    if (!read.ok) throw new Error(read.words);
    expect(read.name).toBe("Lake");
    expect(read.colors).toEqual(all);
    const text = themeFileText(read);
    expect(readThemeFile(text)).toEqual(read);
    expect(Object.keys(JSON.parse(text).colors)).toEqual([...MAIN_COLORS, ...Object.keys(MORE_COLORS)]);
  });

  it("isn't anything else, and Linger says so", () => {
    for (const text of ["", "hello", "{", "null", "7", "[]", '"linger-theme"', "{}", '{"name":"x"}', file({ "linger-theme": "1" }), file({ "linger-theme": 0 }), file({ "linger-theme": 1.5 }), "<svg onload=alert(1)>"]) {
      expect(words(text), text).toBe("That isn't a Linger theme.");
    }
    expect(words(file({ name: "x".repeat(FILE_LIMIT_BYTES) }))).toBe("That file is too big to be a theme.");
  });

  it("from a newer Linger says to update, not that it's broken", () => {
    expect(words(file({ "linger-theme": 2, layers: [] }))).toBe("That theme needs a newer Linger. Update, then open it again.");
  });

  it("holds a name and colors and nothing else, so a stranger's can't do more than color the app", () => {
    expect(words(file({ css: "body{}" }))).toBe("That file has “css” in it. A theme can only have a name and colors, so Linger didn't open it.");
    expect(words(file({ font: "Comic Sans" }))).toContain("“font”");
    // What it's called is somebody else's writing: said back only when it's short and plain.
    expect(words(file({ ["\u{202E}<b>x</b>"]: 1 }))).toContain("That file has something in it.");
    expect(words(`{"linger-theme":1,"name":"x","__proto__":{"a":1},"colors":{}}`)).toContain("“__proto__”");
    expect(words(file({ colors: { ...colors, "--night-2": "#000000" } }))).toBe("That theme sets a color Linger doesn't have: “--night-2”.");
    // A friend's name color is theirs in every theme.
    expect(words(file({ colors: { ...colors, "name-azure": "#000000" } }))).toContain("“name-azure”");
    expect(words(file({ colors: { ...colors, constructor: "#000000" } }))).toContain("“constructor”");
  });

  it("has every main color, each six hex digits and nothing a stylesheet would do more with", () => {
    for (const none of [undefined, null, "red", []]) expect(words(file({ colors: none }))).toBe("That theme has no colors.");
    const { quiet: _quiet, ...rest } = colors;
    expect(words(file({ colors: rest }))).toBe("That theme is missing a color: Quiet text.");
    for (const stray of ["red", "#fff", "#12345g", "#1234567", "url(https://example.com/x)", "var(--ink-1)", "#101010;color:red", " #101010", "#101010\n", 1052688, null, ["#101010"], {}]) {
      expect(words(file({ colors: { ...colors, new: stray } })), String(stray)).toBe("New for you in that theme isn't a color. Each one is written like #1b2434.");
    }
  });

  it("has a name by the rule people's names follow", () => {
    for (const none of [undefined, null, 7, "", "   "]) expect(words(file({ name: none }))).toBe("That theme has no name.");
    for (const bad of ["x".repeat(33), "a\nb", "a\u{202E}b", "a\u{200B}b", "\u{3164}"]) expect(words(file({ name: bad })), bad).toContain("That theme's name can't be used.");
    for (const good of ["x".repeat(32), "Rosé Pine", "夜の湖", "🏳️‍🌈 night"]) expect(readThemeFile(file({ name: good })).ok, good).toBe(true);
  });

  it("has the same colors as another only when every one is", () => {
    expect(sameColors(colors, { ...colors })).toBe(true);
    expect(sameColors(colors, { ...colors, edge: "#000000" })).toBe(false);
    expect(sameColors(colors, { ...colors, menu: "#000000" })).toBe(false);
    expect(sameColors({ ...colors, menu: "#000000" }, colors)).toBe(false);
  });

  it("says what's wrong with a name as it's typed, and nothing about one not begun (#1107)", () => {
    const taken = new Set(["Nord", "Lake"]);
    for (const good of ["", "  ", "Loch", "nord", "x".repeat(32)]) expect(themeNameProblem(good, taken), good).toBeNull();
    for (const has of ["Nord", " Lake "]) expect(themeNameProblem(has, taken), has).toBe("There's already a theme with that name.");
    for (const bad of ["x".repeat(33), "a\u202eb"]) expect(themeNameProblem(bad, taken), bad).toBe("A name is up to 32 ordinary characters.");
  });

  it("calls each color what the spec does", () => {
    const spec = readFileSync(resolve(THEMES, "../../../../SPEC.md"), "utf8");
    for (const key of MAIN_COLORS) expect(spec, key).toContain(`| ${COLOR_LABELS[key]} |`);
  });
});
