import { describe, expect, it } from "vitest";
import { lchOf } from "./color";
import { closest, settle, unreadable } from "./readability";
import { THEMES } from "./theme";
import { MAIN_COLORS, type ThemeColors } from "./themeColors";

const colorsOf = (id: string): ThemeColors => {
  const colors = THEMES.find((theme) => theme.id === id)?.colors;
  if (!colors) throw new Error(`no file for ${id}`);
  return colors;
};
const NORD = colorsOf("nord");

describe("whether a theme can be read (#1106)", () => {
  it("finds nothing wrong with any theme Linger comes with", () => {
    for (const { id, colors } of THEMES) if (colors) expect([...unreadable(colors)], id).toEqual([]);
  });

  it("names the color to change and says what's wrong with it, once", () => {
    const wrong = unreadable({ ...NORD, quiet: "#5a6374", problem: "#7a3238" });
    expect(wrong.get("quiet")).toBe("Hard to read on the background.");
    expect(wrong.get("problem")).toBe("Hard to read on the background.");
    // A color the file sets itself is the one to change, not the main one it would have come from.
    expect([...unreadable({ ...NORD, "second-text": "#5a6374" }).keys()]).not.toContain("quiet");
    expect([...unreadable({ ...NORD, menu: "#7f8898" }).keys()]).not.toContain("card");
  });

  it("changes only what's wrong by itself, not what's right once that is", () => {
    const changes = (change: Partial<ThemeColors>) => [...(settle({ ...NORD, ...change })?.changed.keys() ?? ["none"])];
    expect(changes({})).toEqual([]);
    // Every word reads on this once it's darker, so none of them moves.
    expect(changes({ background: "#77809a" })).toEqual(["background"]);
    // The words on a button are the faint ones here, not the button.
    expect(changes({ quiet: "#5a6374" })).toEqual(["quiet"]);
    expect(changes({ button: "#8a93a8" })).toEqual(["button"]);
    expect(changes({ menu: "#7f8898" })).toEqual(["menu"]);
    // The one the file set, not the quiet text it would have come from.
    expect(changes({ "second-text": "#5a6374" })[0]).toBe("second-text");
    expect(changes({ "second-text": "#5a6374" })).not.toContain("quiet");
    expect(changes({ quiet: "#5a6374", problem: "#7a3238" }).sort()).toEqual(["problem", "quiet"]);
  });

  it("reads the words on the main button while it's pointed at, too", () => {
    const hidden = { ...NORD, "on-new": "#101010", "new-hover": "#101010" };
    expect([...unreadable(hidden)]).toEqual([["new-hover", "The words on the main button are hard to read while it's pointed at."]]);
    const put = settle(hidden);
    expect([...(put?.changed.keys() ?? [])]).toEqual(["new-hover"]);
    expect(unreadable(put?.colors ?? hidden).size).toBe(0);
  });

  it("blames the surface, not the names: a friend's color can't change", () => {
    expect(unreadable({ ...NORD, selected: "#7b88a1" }).get("selected")).toBe("People's names are hard to read on a selected row.");
  });

  it("offers the closest shade that reads: the same hue, no further than it takes", () => {
    const faint = { ...NORD, quiet: "#5a6374" };
    const better = closest(faint, "quiet");
    if (!better) throw new Error("no shade");
    expect(unreadable({ ...faint, quiet: better }).size).toBe(0);
    const [lightness, , hue] = lchOf(better);
    expect(Math.abs(hue - lchOf(faint.quiet)[2])).toBeLessThan(4);
    // A step back toward what it was can't be read again.
    const back = lchOf(faint.quiet)[0];
    expect(lightness).toBeGreaterThan(back);
    const halfway = closest({ ...faint, quiet: better }, "quiet");
    expect(halfway && Math.abs(lchOf(halfway)[0] - lightness)).toBeLessThan(0.02);
  });

  it("puts a whole theme right, and leaves one that reads as it was", () => {
    expect(settle(NORD)?.colors).toBe(NORD);
    const hard = { ...NORD, quiet: "#5a6374", new: "#4c566a", button: "#d8dee9", selected: "#8892a6" };
    const right = settle(hard);
    if (!right) throw new Error("couldn't");
    expect(unreadable(right.colors).size).toBe(0);
    for (const same of ["background", "sidebar", "good", "edge"] as const) expect(right.colors[same]).toBe(hard[same]);
    expect(right.changed.get("selected")).toBe("People's names are hard to read on a selected row.");
  });

  // Colors nobody would choose: whatever a file holds gets an answer, and in
  // almost all of them it's a theme that reads. The same 30 each time.
  it("puts right nearly any eleven colors at all", () => {
    let seed = 20261224;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const hex = () => `#${[0, 0, 0].map(() => Math.floor(next() * 256).toString(16).padStart(2, "0")).join("")}`;
    let right = 0;
    for (let at = 0; at < 30; at += 1) {
      const colors = { ...NORD, ...Object.fromEntries(MAIN_COLORS.map((name) => [name, hex()])) };
      const settled = settle(colors);
      if (settled) {
        expect(unreadable(settled.colors).size).toBe(0);
        right += 1;
      }
    }
    expect(right).toBeGreaterThan(26);
  }, 30_000);
});
