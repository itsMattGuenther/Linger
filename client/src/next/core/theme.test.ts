import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import monokai from "../themes/monokai.json";
import { readThemeFile, themeFileText } from "./themeFile";
import { applyTheme, changeTheme, DEFAULT_THEME, followThemeInShell, isYours, keepTheme, loadTheme, lookOf, removeTheme, renewTheme, saveTheme, startingColors, THEME_KEY, themeOf, THEMES, TUNED, yours } from "./theme";

const BOOT = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../public/theme.js"), "utf8");

/** This computer's storage, which can be made to refuse a save or to answer nothing at all. */
const storage = new Map<string, string>();
let refuseSaves = false;
let noStorage = false;
/** What's on `<html>`: its attributes, and the custom properties on its style. */
const root = { dataset: {} as Record<string, string>, attributes: new Map<string, string>(), tokens: new Map<string, string>() };
const element = {
  dataset: root.dataset,
  setAttribute: (name: string, value: string) => root.attributes.set(name, value),
  style: {
    setProperty: (name: string, value: string) => root.tokens.set(name, value),
    removeProperty: (name: string) => root.tokens.delete(name),
  },
};

beforeEach(() => {
  storage.clear();
  refuseSaves = false;
  noStorage = false;
  root.dataset = {};
  element.dataset = root.dataset;
  root.attributes.clear();
  root.tokens.clear();
  vi.stubGlobal("window", {
    get localStorage() {
      if (noStorage) throw new DOMException("The operation is insecure.", "SecurityError");
      return {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          if (refuseSaves) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
          storage.set(key, value);
        },
      };
    },
  });
  vi.stubGlobal("document", { documentElement: element });
});

afterEach(() => vi.unstubAllGlobals());

describe("the theme chosen on this computer or phone (#964)", () => {
  it("is The door until one is chosen, and whatever was chosen after", () => {
    expect(DEFAULT_THEME).toBe("door");
    expect(loadTheme()).toBe("door");
    for (const { id } of THEMES) {
      expect(saveTheme(id)).toBe(true);
      expect(loadTheme()).toBe(id);
    }
  });

  it("is kept as its id when tokens.css has its colors, and with them in the same write when it doesn't (#1102)", () => {
    for (const { id } of TUNED) {
      saveTheme(id);
      expect(storage.get(THEME_KEY)).toBe(id);
    }
    saveTheme("monokai");
    expect(JSON.parse(storage.get(THEME_KEY) ?? "")).toEqual({ id: "monokai", ...lookOf(themeOf("monokai")) });
    expect([...storage.keys()]).toEqual([THEME_KEY]);
  });

  it("reads anything it doesn't know as The door: a theme that's gone, or the previous client's dark, light and system", () => {
    for (const stray of ["light", "dark", "system", "", "DUSK", "dusk ", "Daylight", "day-light", "{", "{}", '{"id":7}', '{"id":"gone","base":"door","tokens":{}}', "null"]) {
      storage.set(THEME_KEY, stray);
      expect(loadTheme()).toBe("door");
    }
  });

  it("changes nothing when storage refuses a choice, and says so, for Settings to tell (#782)", () => {
    expect(saveTheme("dusk")).toBe(true);
    // Full: the new choice is refused, and what was chosen before still holds.
    refuseSaves = true;
    expect(saveTheme("original")).toBe(false);
    expect(loadTheme()).toBe("dusk");
    // Switched off altogether: refused the same way, and read as The door.
    noStorage = true;
    expect(saveTheme("original")).toBe(false);
    expect(loadTheme()).toBe("door");
  });

  it("goes on the page as data-theme, which every color token follows", () => {
    applyTheme(themeOf("porch-light"));
    expect(root.dataset.theme).toBe("porch-light");
    applyTheme(themeOf("door"));
    expect(root.dataset.theme).toBe("door");
  });

  it("goes on with its own colors when it came from a file, over the block it stands on, and takes them all off again (#1102)", () => {
    applyTheme(themeOf("dracula"));
    expect(root.dataset.theme).toBe("door");
    expect(Object.fromEntries(root.tokens)).toEqual(lookOf(themeOf("dracula")).tokens);
    expect(root.tokens.get("--night-2")).toBe("#282a36");
    // A light one next: Daylight's block, and nothing of Dracula's left.
    applyTheme(themeOf("solarized-light"));
    expect(root.dataset.theme).toBe("daylight");
    expect(Object.fromEntries(root.tokens)).toEqual(lookOf(themeOf("solarized-light")).tokens);
    applyTheme(themeOf("dusk"));
    expect(root.dataset.theme).toBe("dusk");
    expect(root.tokens.size).toBe(0);
  });

  // An update may work a shade out differently, and the colors kept beside
  // the id are the last version's.
  it("keeps what this version would save once the list starts, and touches nothing else (#1102)", () => {
    storage.set(THEME_KEY, JSON.stringify({ id: "nord", base: "door", tokens: { "--night-2": "#000000" } }));
    renewTheme();
    expect(JSON.parse(storage.get(THEME_KEY) ?? "")).toEqual({ id: "nord", ...lookOf(themeOf("nord")) });
    for (const untouched of ["dusk", storage.get(THEME_KEY) ?? ""]) {
      storage.set(THEME_KEY, untouched);
      renewTheme();
      expect(storage.get(THEME_KEY)).toBe(untouched);
    }
    // A theme an update dropped: its colors would still go on first.
    storage.set(THEME_KEY, JSON.stringify({ id: "gone", base: "daylight", tokens: { "--night-2": "#ffffff" } }));
    renewTheme();
    expect(storage.get(THEME_KEY)).toBe("door");
    // Nothing chosen stays nothing chosen.
    storage.clear();
    renewTheme();
    expect(storage.has(THEME_KEY)).toBe(false);
    noStorage = true;
    expect(() => renewTheme()).not.toThrow();
  });
});

describe("a person's own themes (#1106)", () => {
  const lake = { name: "Lake", colors: { ...monokai.colors, edge: "#12ab9f" } };
  const keep = (theme: Parameters<typeof keepTheme>[0]) => {
    const id = keepTheme(theme);
    if (id === null) throw new Error("not kept");
    return id;
  };

  it("are kept here, listed in the order they came, and chosen like any other", () => {
    expect(yours()).toEqual([]);
    const id = keep(lake);
    const pond = keep({ name: "Pond", colors: { ...lake.colors, menu: "#202020" } });
    expect(yours().map((theme) => theme.name)).toEqual(["Lake", "Pond"]);
    expect(yours().every(isYours)).toBe(true);
    expect(THEMES.some(isYours)).toBe(false);
    saveTheme(pond);
    expect(loadTheme()).toBe(pond);
    expect(themeOf(pond)).toMatchObject({ name: "Pond", light: false, window: monokai.colors.background });
    expect(lookOf(themeOf(pond)).tokens["--night-4"]).toBe("#202020");
    expect(themeOf(id).name).toBe("Lake");
  });

  // The list renews what's saved as it starts, and anything it doesn't know
  // becomes The door: it has to know these by then, from storage alone.
  it("are still there, and still on, when Linger starts again", async () => {
    const id = keep(lake);
    saveTheme(id);
    const saved = new Map(storage);
    vi.resetModules();
    const again = await import("./theme");
    again.renewTheme();
    expect(storage).toEqual(saved);
    expect(again.loadTheme()).toBe(id);
    expect(again.yours().map((theme) => theme.name)).toEqual(["Lake"]);
  });

  it("aren't kept twice, and one Linger comes with is that one", () => {
    const id = keep(lake);
    expect(keep({ name: "Lake", colors: { ...lake.colors } })).toBe(id);
    expect(keep({ name: "Monokai", colors: monokai.colors })).toBe("monokai");
    expect(yours()).toHaveLength(1);
  });

  it("aren't kept twice under the name they were given here either", () => {
    keep(lake);
    const other = { ...lake, colors: monokai.colors };
    const second = keep(other);
    expect(themeOf(second).name).toBe("Lake 2");
    expect(keep(other)).toBe(second);
    // Still that one with the first Lake gone, and its own name free again.
    removeTheme(keep(lake));
    expect(keep(other)).toBe(second);
    expect(yours()).toHaveLength(1);
    // The same colors under a name of their own are another theme.
    expect(keep({ ...other, name: "Lake 3" })).not.toBe(second);
    expect(keep({ ...other, name: "Pond" })).not.toBe(second);
  });

  // A name is cut between letters, never inside one: half of a joined emoji
  // ends in a character nobody sees, and a theme under that name wouldn't be
  // read back, though it had just been kept.
  it("can all be read back, whatever their name is cut to", () => {
    const names = ["👨‍👩‍👧", "🏳️‍🌈", "👩🏽‍💻", "🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}", "\u{06CC}\u{200C}\u{0631}", "e\u{0301}"].flatMap((letter) =>
      Array.from({ length: 32 }, (_, before) => [..."x".repeat(before) + letter.repeat(16)].slice(0, 32).join("")),
    );
    const usable = names.filter((name) => readThemeFile(themeFileText({ ...lake, name })).ok);
    expect(usable.length).toBeGreaterThan(100);
    for (const name of [...usable, "👩‍".repeat(15) + "👩"]) {
      storage.clear();
      keep({ ...lake, name });
      const second = keep({ name, colors: monokai.colors });
      expect(themeOf(second).id, name).toBe(second);
      expect(themeOf(second).name, name).toMatch(/. 2$/u);
      expect(keep({ name, colors: monokai.colors }), name).toBe(second);
    }
  });

  it("get a name of their own when another has it", () => {
    keep(lake);
    keep({ ...lake, colors: monokai.colors });
    keep({ ...lake, colors: { ...monokai.colors, edge: "#ffffff" } });
    keep({ name: "Monokai", colors: lake.colors });
    const long = "x".repeat(32);
    keep({ name: long, colors: monokai.colors });
    keep({ name: long, colors: lake.colors });
    expect(yours().map((theme) => theme.name)).toEqual(["Lake", "Lake 2", "Lake 3", "Monokai 2", long, `${"x".repeat(30)} 2`]);
  });

  it("can be removed, the one that's on too, which leaves The door", () => {
    const id = keep(lake);
    const pond = keep({ ...lake, name: "Pond" });
    saveTheme(id);
    expect(removeTheme(id)).toBe(true);
    expect(yours().map((theme) => theme.id)).toEqual([pond]);
    expect(loadTheme()).toBe("door");
    renewTheme();
    expect(storage.get(THEME_KEY)).toBe("door");
  });

  it("can be changed in place, and one that's on stays on (#1107)", () => {
    const id = keep(lake);
    const pond = keep({ ...lake, name: "Pond" });
    saveTheme(id);
    expect(changeTheme(id, { name: "Loch", colors: { ...lake.colors, background: "#101010" } })).toBe(true);
    expect(yours().map((theme) => [theme.id, theme.name])).toEqual([
      [id, "Loch"],
      [pond, "Pond"],
    ]);
    expect(loadTheme()).toBe(id);
    expect(themeOf(id).window).toBe("#101010");
    // Starting from one of them starts from every color it has.
    expect(startingColors(themeOf(id))).toEqual({ ...lake.colors, background: "#101010" });
  });

  it("stay as they were when storage refuses, and it says so", () => {
    const id = keep(lake);
    refuseSaves = true;
    expect(changeTheme(id, { ...lake, name: "Loch" })).toBe(false);
    expect(keepTheme({ ...lake, name: "Pond" })).toBeNull();
    expect(removeTheme(id)).toBe(false);
    expect(yours().map((theme) => theme.name)).toEqual(["Lake"]);
    noStorage = true;
    expect(yours()).toEqual([]);
    expect(keepTheme({ ...lake, name: "Pond" })).toBeNull();
  });

  it("are read as strictly as a file: anything else in storage isn't a theme", () => {
    keep(lake);
    const [[id, text]] = JSON.parse(storage.get("linger.next.themes") ?? "");
    for (const stray of ["{", "null", "7", "{}", '["x"]', JSON.stringify([["door", text]]), JSON.stringify([[id, "{}"]]), JSON.stringify([[id, text.replace("#12ab9f", "url(x)")]])]) {
      storage.set("linger.next.themes", stray);
      expect(yours(), stray).toEqual([]);
    }
    storage.set("linger.next.themes", JSON.stringify([7, [id, "{}"], [id, text]]));
    expect(yours().map((theme) => theme.name)).toEqual(["Lake"]);
  });
});

describe("the themes Linger comes with (#1102)", () => {
  it("each have an id and a name of their own", () => {
    expect(new Set(THEMES.map((theme) => theme.id)).size).toBe(THEMES.length);
    expect(new Set(THEMES.map((theme) => theme.name)).size).toBe(THEMES.length);
  });

  // The files are what a friend's theme will be (SPEC §5.3): a name and the
  // main colors, and nothing else.
  it("are files with a name and eleven colors, each one listed", () => {
    const folder = resolve(dirname(fileURLToPath(import.meta.url)), "../themes");
    const files = readdirSync(folder);
    expect(files.map((file) => file.replace(/\.json$/, "")).sort()).toEqual(THEMES.filter((theme) => theme.colors).map((theme) => theme.id).sort());
    for (const file of files) {
      const read = JSON.parse(readFileSync(resolve(folder, file), "utf8"));
      expect(Object.keys(read), file).toEqual(["linger-theme", "name", "colors"]);
      expect(read["linger-theme"], file).toBe(1);
      expect(Object.keys(read.colors), file).toEqual(["background", "sidebar", "card", "selected", "button", "text", "quiet", "new", "good", "problem", "edge"]);
      for (const color of Object.values(read.colors)) expect(color, file).toMatch(/^#[0-9a-f]{6}$/);
    }
  });
});

// `next.html` runs `public/theme.js` before anything draws, a plain script
// that repeats the key and the themes.
describe("the theme put on before the page draws (public/theme.js)", () => {
  const boot = () => {
    root.attributes.clear();
    root.tokens.clear();
    new Function("window", "document", BOOT)(window, document);
    return root.attributes.get("data-theme");
  };

  it("knows the same six and reads the same key as the app", () => {
    const listed = /var TUNED = \[([^\]]*)\]/.exec(BOOT)?.[1] ?? "";
    expect(listed.split(",").map((id) => id.trim().replace(/^"|"$/g, ""))).toEqual(TUNED.map((theme) => theme.id));
    expect(BOOT).toContain(`getItem("${THEME_KEY}")`);
  });

  it("puts on the theme saved here, and The door for nothing saved, anything it doesn't know, or storage switched off", () => {
    expect(boot()).toBe("door");
    for (const { id } of TUNED) {
      storage.set(THEME_KEY, id);
      expect(boot()).toBe(id);
      expect(root.tokens.size).toBe(0);
    }
    for (const stray of ["light", "monokai", "{", "{}", '{"id":"monokai"}', '{"id":"monokai","base":"gone","tokens":{"--night-2":"#272822"}}']) {
      storage.set(THEME_KEY, stray);
      expect(boot(), stray).toBe("door");
      expect(root.tokens.size, stray).toBe(0);
    }
    storage.set(THEME_KEY, "dusk");
    noStorage = true;
    expect(boot()).toBe("door");
  });
});

describe("a theme from a file, put on before the page draws (#1102)", () => {
  it("is exactly what the app puts on after", () => {
    for (const { id } of THEMES) {
      saveTheme(id);
      root.attributes.clear();
      root.tokens.clear();
      new Function("window", "document", BOOT)(window, document);
      const first = { base: root.attributes.get("data-theme"), tokens: Object.fromEntries(root.tokens) };
      expect(first, id).toEqual(lookOf(themeOf(id)));
      applyTheme(themeOf(loadTheme()));
      expect({ base: root.dataset.theme, tokens: Object.fromEntries(root.tokens) }, id).toEqual(first);
    }
  });
});

// The shell draws in the theme too (#965): a computer's windows before their
// pages draw, a phone's bars. The list window tells it what's on its page.
describe("the shell told the theme (followThemeInShell)", () => {
  /** The page hearing it applied the look, as `onAppearance` would, and the shell's calls. */
  function shell(refuse = () => false, answer: () => Promise<unknown> = () => Promise.resolve(null)) {
    let applied: (() => void) | null = null;
    const calls: Array<[string, Record<string, unknown> | undefined]> = [];
    const stop = followThemeInShell(
      (listener) => {
        applied = listener;
        return () => {
          applied = null;
        };
      },
      (command, args) => {
        calls.push([command, args]);
        return refuse() ? Promise.reject(new Error("not taken")) : answer();
      },
    );
    const apply = (theme: string) => {
      applyTheme(themeOf(theme));
      applied?.();
    };
    return { calls, apply, stop, listening: () => applied !== null };
  }

  const settle = async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  };

  const DUSK = { ground: [0x21, 0x2f, 0x58], light: false };
  const DAYLIGHT = { ground: [0xf6, 0xf8, 0xfb], light: true };
  const DOOR = { ground: [0x13, 0x1a, 0x28], light: false };

  it("tells the theme on the page at once, then each different one the page applies, once", async () => {
    applyTheme(themeOf("dusk"));
    const { calls, apply } = shell();
    await settle();
    expect(calls).toEqual([["app_theme", DUSK]]);
    apply("dusk");
    apply("daylight");
    apply("daylight");
    apply("door");
    await settle();
    expect(calls).toEqual([
      ["app_theme", DUSK],
      ["app_theme", DAYLIGHT],
      ["app_theme", DOOR],
    ]);
  });

  it("tells a theme from a file by its own window color, dark or light (#1102)", async () => {
    applyTheme(themeOf("monokai"));
    const { calls, apply } = shell();
    apply("gruvbox-light");
    await settle();
    expect(calls).toEqual([
      ["app_theme", { ground: [0x27, 0x28, 0x22], light: false }],
      ["app_theme", { ground: [0xfb, 0xf1, 0xc7], light: true }],
    ]);
  });

  it("tells The door for a theme that's gone", async () => {
    applyTheme(themeOf("light"));
    const { calls } = shell();
    await settle();
    expect(calls).toEqual([["app_theme", DOOR]]);
  });

  it("tells one theme at a time, each once the shell has answered the one before", async () => {
    const answers: Array<() => void> = [];
    applyTheme(themeOf("door"));
    const { calls, apply } = shell(
      () => false,
      () => new Promise((done) => answers.push(() => done(null))),
    );
    await settle();
    apply("daylight");
    apply("dusk");
    await settle();
    expect(calls.map(([, args]) => args)).toEqual([DOOR]);
    answers.shift()?.();
    await settle();
    expect(calls.map(([, args]) => args)).toEqual([DOOR, DAYLIGHT]);
    answers.shift()?.();
    await settle();
    expect(calls.map(([, args]) => args)).toEqual([DOOR, DAYLIGHT, DUSK]);
  });

  it("tells it again at the next look when the shell didn't take it", async () => {
    let refusing = true;
    applyTheme(themeOf("daylight"));
    const { calls, apply } = shell(() => refusing);
    await settle();
    refusing = false;
    apply("daylight");
    await settle();
    expect(calls).toEqual([
      ["app_theme", DAYLIGHT],
      ["app_theme", DAYLIGHT],
    ]);
    apply("daylight");
    await settle();
    expect(calls).toHaveLength(2);
  });

  it("stops hearing when asked", () => {
    const { listening, stop } = shell();
    expect(listening()).toBe(true);
    stop();
    expect(listening()).toBe(false);
  });
});
