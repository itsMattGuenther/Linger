import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import monokai from "../themes/monokai.json";

// The desktop shell: a window that remembers its zoom, size and smallest size, on a 1920 by 1080 screen with a 40 px panel.
const shell = vi.hoisted(() => ({
  zoom: 1,
  size: { width: 340, height: 820 },
  least: null as { width: number; height: number } | null,
  broadcast: [] as unknown[],
  /** Which window this is. */
  label: "main",
  /** What each window hears on the bus, by event. */
  heard: new Map<string, (message: { v: number }) => void>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: async () => undefined }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    setZoom: async (factor: number) => {
      shell.zoom = factor;
    },
  }),
}));
vi.mock("@tauri-apps/api/window", () => ({
  LogicalSize: class {
    constructor(
      readonly width: number,
      readonly height: number,
    ) {}
  },
  getCurrentWindow: () => ({
    label: shell.label,
    scaleFactor: async () => 2,
    innerSize: async () => ({ toLogical: () => ({ ...shell.size }) }),
    setSize: async (size: { width: number; height: number }) => {
      shell.size = { width: size.width, height: size.height };
    },
    setMinSize: async (size: { width: number; height: number }) => {
      shell.least = { width: size.width, height: size.height };
    },
  }),
}));
vi.mock("./bus", async (whole) => ({
  ...(await whole<typeof import("./bus")>()),
  tauriBus: () => ({ label: shell.label, broadcast: async (event: string, payload: unknown) => void shell.broadcast.push([event, payload]), listen: async (event: string, handler: (message: { v: number }) => void) => {
      shell.heard.set(event, handler);
      return () => undefined;
    },
  }),
}));

const storage = new Map<string, string>();
beforeEach(() => {
  storage.clear();
  shell.zoom = 1;
  shell.size = { width: 340, height: 820 };
  shell.least = null;
  shell.label = "main";
  shell.broadcast = [];
  shell.heard.clear();
  vi.stubGlobal("window", {
    location: { search: "" },
    screen: { availWidth: 1920, availHeight: 1040 },
    localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => void storage.set(key, value) },
  });
  const tokens = new Map<string, string>();
  const style = {
    setProperty: (name: string, value: string) => void tokens.set(name, value),
    removeProperty: (name: string) => void tokens.delete(name),
    getPropertyValue: (name: string) => tokens.get(name) ?? "",
  };
  vi.stubGlobal("document", { documentElement: { dataset: {} as Record<string, string>, style } });
});
afterEach(() => vi.unstubAllGlobals());

describe("how the new client looks, in every window", () => {
  it("grows a window with its interface size, so its layout keeps its width", async () => {
    vi.resetModules();
    const { announceAppearance, applyAppearance, resizedFor, saveScale } = await import("./appearance");
    expect(resizedFor({ width: 340, height: 820 }, 100, 150)).toEqual({ width: 510, height: 1230 });
    expect(resizedFor({ width: 510, height: 1230 }, 150, 125)).toEqual({ width: 425, height: 1025 });

    // Opening at 150%: zoomed, and one and a half times the size it was built at.
    saveScale(150);
    await applyAppearance();
    expect(shell.zoom).toBe(1.5);
    expect(shell.size).toEqual({ width: 510, height: 1230 });
    // Applying again changes nothing.
    await applyAppearance();
    expect(shell.size).toEqual({ width: 510, height: 1230 });

    // Settings changes it: every window hears, and this one follows.
    saveScale(100);
    announceAppearance();
    await vi.waitFor(() => expect(shell.size).toEqual({ width: 340, height: 820 }));
    expect(shell.zoom).toBe(1);
    expect(shell.broadcast).toContainEqual(["next:appearance", { v: 1 }]);
  });

  it("a window remembered at a size opens at it, and doesn't grow again on every run", async () => {
    vi.resetModules();
    let run = await import("./appearance");
    run.saveScale(150);
    await run.applyAppearance();
    expect(shell.size).toEqual({ width: 510, height: 1230 });

    // A new run: the shell has put the window back at the size it was, 510 wide.
    vi.resetModules();
    run = await import("./appearance");
    shell.zoom = 1;
    await run.applyAppearance();
    expect(shell.zoom).toBe(1.5);
    expect(shell.size).toEqual({ width: 510, height: 1230 });

    // Back to 100 in that run: it shrinks to what it was made for.
    run.saveScale(100);
    await run.applyAppearance();
    expect(shell.size).toEqual({ width: 340, height: 820 });
  });

  it("two changes at once grow the window once, to the size last asked for", async () => {
    vi.resetModules();
    const { applyAppearance, saveScale } = await import("./appearance");
    saveScale(150);
    // Settings applies it itself and hears its own announcement: two at once.
    await Promise.all([applyAppearance(), applyAppearance()]);
    expect(shell.size).toEqual({ width: 510, height: 1230 });
    // Two quick changes: it ends at the last one, from where it was.
    saveScale(125);
    const first = applyAppearance();
    saveScale(200);
    await Promise.all([first, applyAppearance()]);
    expect(shell.size).toEqual({ width: 680, height: 1640 });
    expect(shell.zoom).toBe(2);
  });

  it("grows a window's smallest size with the interface size, so the page is never squeezed below its design (#512)", async () => {
    vi.resetModules();
    const { applyAppearance, saveScale, scaledMinimum, WINDOW_MINIMUMS } = await import("./appearance");
    // At 150% the list's 300 was 200 of the page's pixels: the message box over it got 8.
    saveScale(150);
    await applyAppearance();
    expect(shell.least).toEqual({ width: 450, height: 720 });
    saveScale(100);
    await applyAppearance();
    expect(shell.least).toEqual({ width: 300, height: 480 });

    // Each window by its own floor: Settings cut its fields off at 150%.
    shell.label = "settings";
    saveScale(150);
    await applyAppearance();
    expect(shell.least).toEqual({ width: 840, height: 720 });
    shell.label = "chat-00ff00ff00ff00ff";
    await applyAppearance();
    expect(shell.least).toEqual({ width: 540, height: 540 });
    shell.label = "media";
    await applyAppearance();
    expect(shell.least).toEqual({ width: 540, height: 630 });

    // Never more than nine tenths of a small screen.
    expect(scaledMinimum(WINDOW_MINIMUMS.settings, 200, { width: 1366, height: 768 })).toEqual({ width: 1120, height: 691 });
    expect(scaledMinimum(WINDOW_MINIMUMS.list, 200, null)).toEqual({ width: 600, height: 960 });
  });

  it("knows the floors the desktop shell builds each window with", async () => {
    const { WINDOW_MINIMUMS } = await import("./appearance");
    const config = JSON.parse(readFileSync(new URL("../../../src-tauri/tauri.conf.json", import.meta.url), "utf8")) as {
      app: { windows: Array<{ minWidth: number; minHeight: number }> };
    };
    expect({ width: config.app.windows[0]?.minWidth, height: config.app.windows[0]?.minHeight }).toEqual(WINDOW_MINIMUMS.list);
    const rust = readFileSync(new URL("../../../src-tauri/src/window.rs", import.meta.url), "utf8");
    const floors = [...rust.matchAll(/\.title\("([^"]+)"\)[\s\S]*?\.min_inner_size\(([\d.]+), ([\d.]+)\)/g)].map(
      ([, title, width, height]) => [title, { width: Number(width), height: Number(height) }],
    );
    // window.rs titles a conversation's window "Linger", Settings "Linger Settings", and Search and Media by a variable.
    expect(floors).toEqual([
      ["Linger", WINDOW_MINIMUMS.chat],
      ["Linger Settings", WINDOW_MINIMUMS.settings],
    ]);
    expect(rust).toMatch(new RegExp(`\\.title\\(title\\)\\s*\\.inner_size\\(width, height\\)\\s*\\.min_inner_size\\(${WINDOW_MINIMUMS.tool.width}\\.0, ${WINDOW_MINIMUMS.tool.height}\\.0\\)`));
  });

  it("saves only sizes on the list, and 100 for anything else", async () => {
    vi.resetModules();
    const { loadScale, saveScale } = await import("./appearance");
    expect(saveScale(175)).toBe(175);
    expect(loadScale()).toBe(175);
    expect(saveScale(133)).toBe(100);
    expect(loadScale()).toBe(100);
  });

  it("applies plain names from what's saved", async () => {
    vi.resetModules();
    const { applyAppearance } = await import("./appearance");
    const { saveNormalize } = await import("../../lib/normalize");
    saveNormalize(true);
    const root = document.documentElement as unknown as { dataset: Record<string, string> };
    await applyAppearance();
    expect(root.dataset.normalize).toBe("true");
  });

  it("applies the theme from what's saved, before what a window draws from these choices hears of it (#964)", async () => {
    vi.resetModules();
    const { applyAppearance, onAppearance } = await import("./appearance");
    const { saveTheme } = await import("./theme");
    const root = document.documentElement as unknown as { dataset: Record<string, string> };
    await applyAppearance();
    expect(root.dataset.theme).toBe("door");
    expect(saveTheme("dusk")).toBe(true);
    const heard: Array<string | undefined> = [];
    onAppearance(() => heard.push(root.dataset.theme));
    await applyAppearance();
    expect(root.dataset.theme).toBe("dusk");
    expect(heard).toEqual(["dusk"]);
  });

  it("takes the theme Settings chose in another window when Settings announces it (#964)", async () => {
    vi.resetModules();
    const { APPEARANCE, applyAppearance, followAppearance } = await import("./appearance");
    const { saveTheme } = await import("./theme");
    const root = document.documentElement as unknown as { dataset: Record<string, string> };
    // A window that opened in The door.
    followAppearance();
    await applyAppearance();
    expect(root.dataset.theme).toBe("door");
    const hear = shell.heard.get(APPEARANCE);
    if (!hear) throw new Error("the window isn't listening");
    // Settings, another window, saves After dark and tells every window.
    expect(saveTheme("after-dark")).toBe(true);
    expect(root.dataset.theme).toBe("door");
    // Another version of the app's message isn't this one's to act on.
    hear({ v: 2 });
    expect(root.dataset.theme).toBe("door");
    hear({ v: 1 });
    await vi.waitFor(() => expect(root.dataset.theme).toBe("after-dark"));
  });

  // Making a theme (#1107): every window wears it as it changes, and nothing
  // is saved, so whatever ends the making leaves the theme that was on.
  describe("a theme being made", () => {
    const COLORS = monokai.colors;
    const root = () => document.documentElement as unknown as { dataset: Record<string, string>; style: { getPropertyValue: (name: string) => string } };
    const ground = () => root().style.getPropertyValue("--night-2");
    const tried = () => shell.broadcast.flatMap((each) => (Array.isArray(each) && each[0] === "next:trying" ? [each[1] as { v: number; theme: string | null }] : []));
    const heardIn = async (label: string) => {
      vi.resetModules();
      shell.label = label;
      const window = await import("./appearance");
      window.followAppearance();
      await window.applyAppearance();
      const say = (event: string, message: unknown) => {
        const hear = shell.heard.get(event) as ((message: unknown) => void) | undefined;
        if (!hear) throw new Error(`${label} isn't listening for ${event}`);
        hear(message);
      };
      return { ...window, say };
    };
    const words = async (background: string) => (await import("./themeFile")).themeFileText({ name: "Trying", colors: { ...COLORS, background } });

    it("is on here at once, told to the others in order with the latest colors, and gone when it's over", async () => {
      const settings = await heardIn("settings");
      for (const background of ["#101010", "#111111", "#121212", "#131313"]) settings.tryTheme({ ...COLORS, background });
      expect(ground()).toBe("#131313");
      expect(storage.has("linger.next.theme")).toBe(false);
      // It hears its own words too, by then an older color than it's on.
      settings.say("next:trying", { v: 1, theme: await words("#101010") });
      expect(ground()).toBe("#131313");
      // A drag is many changes: the first is told, then only what it came to.
      await vi.waitFor(() => expect(tried()).toHaveLength(2));
      expect(tried().map(({ theme }) => JSON.parse(theme ?? "").colors.background)).toEqual(["#101010", "#131313"]);
      settings.tryTheme(null);
      expect(ground()).toBe("");
      expect(root().dataset.theme).toBe("door");
      await vi.waitFor(() => expect(tried().at(-1)?.theme).toBeNull());
    });

    it("is worn by another window until it's over, whatever else Settings announces", async () => {
      const chat = await heardIn("chat-1");
      const { saveTheme } = await import("./theme");
      const heard: string[] = [];
      chat.onAppearance(() => heard.push(ground()));
      chat.say("next:trying", { v: 1, theme: await words("#101010") });
      expect(ground()).toBe("#101010");
      expect(heard).toEqual(["#101010"]);
      saveTheme("dusk");
      chat.say(chat.APPEARANCE, { v: 1 });
      await vi.waitFor(() => expect(heard).toHaveLength(2));
      expect(ground()).toBe("#101010");
      chat.say("next:trying", { v: 1, theme: null });
      expect(root().dataset.theme).toBe("dusk");
      expect(ground()).toBe("");
    });

    it("is only ever colors: anything else sent as one is no theme at all", async () => {
      const chat = await heardIn("chat-1");
      const good = await words("#101010");
      for (const stray of [good.replace("#101010", "url(x)"), "{}", 7, undefined]) {
        chat.say("next:trying", { v: 1, theme: good });
        chat.say("next:trying", { v: 1, theme: stray });
        expect(ground(), String(stray)).toBe("");
      }
      chat.say("next:trying", { v: 2, theme: good });
      expect(ground()).toBe("");
    });

    it("is asked for by a window that opens meanwhile, and Settings tells it again", async () => {
      await heardIn("chat-1");
      expect(shell.broadcast).toContainEqual(["next:trying:asked", { v: 1 }]);
      const settings = await heardIn("settings");
      settings.say("next:trying:asked", { v: 1 });
      expect(tried()).toHaveLength(0);
      settings.tryTheme(COLORS);
      await vi.waitFor(() => expect(tried()).toHaveLength(1));
      await new Promise((resolve) => setTimeout(resolve, 120));
      settings.say("next:trying:asked", { v: 1 });
      await vi.waitFor(() => expect(tried()).toHaveLength(2));
      expect(tried()[1]).toEqual(tried()[0]);
      settings.tryTheme(null);
      await vi.waitFor(() => expect(tried()).toHaveLength(3));
    });

    it("is over for everyone, though a window asked just before it ended", async () => {
      const settings = await heardIn("settings");
      settings.tryTheme(COLORS);
      await vi.waitFor(() => expect(tried()).toHaveLength(1));
      // Both inside the wait between two tellings.
      settings.say("next:trying:asked", { v: 1 });
      settings.tryTheme(null);
      await vi.waitFor(() => expect(tried()).toHaveLength(2));
      expect(tried().at(-1)?.theme).toBeNull();
    });

    it("is taken off by Settings when its page is loaded again, and said once", async () => {
      const list = await heardIn("main");
      list.say("next:trying", { v: 1, theme: await words("#101010") });
      const settings = await heardIn("settings");
      expect(tried()).toEqual([]);
      settings.tryTheme(null);
      await vi.waitFor(() => expect(tried()).toEqual([{ v: 1, theme: null }]));
      settings.tryTheme(null);
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(tried()).toHaveLength(1);
    });

    it("is taken off every window by the list when Settings is gone without a word", async () => {
      const list = await heardIn("main");
      list.say("next:closed", "settings");
      expect(tried()).toEqual([]);
      list.say("next:trying", { v: 1, theme: await words("#101010") });
      list.say("next:closed", "chat-1");
      expect(tried()).toEqual([]);
      list.say("next:closed", "settings");
      expect(tried()).toEqual([{ v: 1, theme: null }]);
      // Only the list listens for it: every window would tell them otherwise.
      shell.heard.clear();
      await heardIn("chat-1");
      expect(shell.heard.has("next:closed")).toBe(false);
    });
  });

  it("changes nothing when storage refuses a choice, and says so, for Settings to tell (#782)", async () => {
    vi.resetModules();
    const { applyAppearance, loadHideReactions, loadOneLine, loadScale, saveHideReactions, saveOneLine, saveScale } = await import("./appearance");
    const { loadNormalize, saveNormalize } = await import("../../lib/normalize");
    const { loadTheme, saveTheme } = await import("./theme");
    // Chosen while storage worked.
    expect(saveTheme("porch-light")).toBe(true);
    expect(saveScale(125)).toBe(125);
    expect(saveOneLine(true)).toBe(true);
    expect(saveHideReactions(true)).toBe(true);
    expect(saveNormalize(true)).toBe(true);
    // Full: each new choice is refused, and says it was.
    const local = window.localStorage as { setItem: (key: string, value: string) => void };
    local.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    expect(saveTheme("dusk")).toBe(false);
    expect(saveScale(150)).toBeNull();
    expect(saveOneLine(false)).toBe(false);
    expect(saveHideReactions(false)).toBe(false);
    expect(saveNormalize(false)).toBe(false);
    // Every window applies what was chosen before.
    expect([loadTheme(), loadScale(), loadOneLine(), loadHideReactions(), loadNormalize()]).toEqual(["porch-light", 125, true, true, true]);
    await applyAppearance();
    expect(shell.zoom).toBe(1.25);
    expect((document.documentElement as unknown as { dataset: Record<string, string> }).dataset.normalize).toBe("true");
    expect((document.documentElement as unknown as { dataset: Record<string, string> }).dataset.theme).toBe("porch-light");
    // Gone altogether: refused the same way.
    vi.stubGlobal("window", {});
    expect(saveTheme("dusk")).toBe(false);
    expect(saveScale(150)).toBeNull();
    expect(saveOneLine(false)).toBe(false);
    expect(saveHideReactions(false)).toBe(false);
    expect(saveNormalize(false)).toBe(false);
  });

  it("keeps the phone's Text size until the app closes when storage refuses it (#780)", async () => {
    vi.resetModules();
    const { loadTextSize, saveTextSize } = await import("./appearance");
    // Full: what was saved before reads back, and a new choice won't write.
    storage.set("linger.next.textSize", "115");
    const local = window.localStorage as { setItem: (key: string, value: string) => void };
    local.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    expect(saveTextSize(150)).toBe(150);
    expect(loadTextSize()).toBe(150);
    // Gone altogether: neither reading nor writing works.
    vi.stubGlobal("window", {});
    expect(saveTextSize(130)).toBe(130);
    expect(loadTextSize()).toBe(130);
  });

  it("saves only the phone's Text size steps, and 100 for anything else (#690)", async () => {
    vi.resetModules();
    const { loadTextSize, saveTextSize } = await import("./appearance");
    expect(loadTextSize()).toBe(100);
    expect(saveTextSize(130)).toBe(130);
    expect(storage.get("linger.next.textSize")).toBe("130");
    expect(saveTextSize(175)).toBe(100);
    expect(loadTextSize()).toBe(100);
  });
});
