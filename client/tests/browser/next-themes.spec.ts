import { expect, type Page, test } from "@playwright/test";

// The themes (#964, #1102, SPEC §5.3): picked in Settings › Appearance ›
// Theme, from a drop-down with a picture of each, applied at once, kept on this computer or phone, and on the page before
// anything draws in every window opened afterwards. The Settings window with
// its wiring (tests/fixtures/next-settings-window.tsx), the phone's list
// (next-list-window.tsx?shell=phone) and the app's own page (next.html).
// Storage refusing a theme is in next-settings-window.spec.ts with the other
// Appearance choices (#782).

/**
 * Each theme's window color (`--surface-window`), as the page computes it:
 * the six in styles/tokens.css, and one dark and one light of those worked
 * out from a file (src/next/themes/), which take the same way (#1102).
 */
const WINDOW = {
  door: "rgb(19, 26, 40)",
  "after-dark": "rgb(9, 10, 13)",
  "porch-light": "rgb(28, 23, 20)",
  dusk: "rgb(33, 47, 88)",
  original: "rgb(1, 19, 51)",
  daylight: "rgb(246, 248, 251)",
  monokai: "rgb(39, 40, 34)",
  "gruvbox-light": "rgb(251, 241, 199)",
} as const;
type Theme = keyof typeof WINDOW;

/** Each theme's lamp and green (`--lamp-1`, `--green-1`): two themes share The door's, and two don't. */
const LAMP: Record<Theme, string> = {
  door: "rgb(243, 181, 92)",
  "after-dark": "rgb(236, 173, 89)",
  "porch-light": "rgb(243, 181, 92)",
  dusk: "rgb(249, 188, 102)",
  original: "rgb(243, 181, 92)",
  daylight: "rgb(147, 82, 0)",
  monokai: "rgb(255, 153, 34)",
  "gruvbox-light": "rgb(137, 88, 7)",
};
const GREEN: Record<Theme, string> = {
  door: "rgb(124, 201, 143)",
  "after-dark": "rgb(119, 186, 135)",
  "porch-light": "rgb(124, 201, 143)",
  dusk: "rgb(135, 210, 153)",
  original: "rgb(124, 201, 143)",
  daylight: "rgb(40, 116, 65)",
  monokai: "rgb(166, 226, 46)",
  "gruvbox-light": "rgb(109, 104, 7)",
};

const NAMES: Record<Theme, string> = {
  door: "The door",
  "after-dark": "After dark",
  "porch-light": "Porch light",
  dusk: "Dusk",
  original: "The original",
  daylight: "Daylight",
  monokai: "Monokai",
  "gruvbox-light": "Gruvbox light",
};
/** How many themes Linger comes with. */
const THEMES = 26;

/** Whose block in tokens.css the page stands on: the theme's own, or for one from a file The door's or Daylight's. */
const BASE = (theme: Theme) => (theme === "monokai" ? "door" : theme === "gruvbox-light" ? "daylight" : theme);
const themeOf = (page: Page) => page.evaluate(() => document.documentElement.dataset.theme ?? null);
/** The page's own ground: what shows where nothing else is drawn. */
const ground = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
/** What an iPhone's web view says it is (next-back-to-newest.spec.ts). */
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
/** The page's popover color now, as `#rrggbbaa`: the share window's background (`core/shareWindow.ts`). */
const popover = (page: Page) =>
  page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--surface-popover)";
    document.body.append(probe);
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const paint = canvas.getContext("2d");
    if (!paint) throw new Error("no canvas");
    paint.fillStyle = getComputedStyle(probe).color;
    probe.remove();
    paint.fillRect(0, 0, 1, 1);
    return `#${[...paint.getImageData(0, 0, 1, 1).data].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
  });
const picker = (page: Page) => page.getByRole("button", { name: /^Theme: / });
const themes = (page: Page) => page.getByRole("listbox", { name: "Theme" });
const choice = (page: Page, theme: Theme) => themes(page).getByRole("option", { name: NAMES[theme], exact: true });
/** The picker says this theme is on, and so does the page. */
async function wears(page: Page, theme: Theme) {
  await expect(picker(page)).toHaveAccessibleName(`Theme: ${NAMES[theme]}`);
  await expect.poll(() => ground(page)).toBe(WINDOW[theme]);
  expect(await themeOf(page)).toBe(BASE(theme));
}
/** Open the list if it isn't, and pick one. */
async function pick(page: Page, theme: Theme) {
  if ((await themes(page).count()) === 0) await picker(page).click();
  await choice(page, theme).click();
  await wears(page, theme);
}
/** What storage has for the theme: its id. */
const saved = (page: Page) =>
  page.evaluate(() => {
    const kept = window.localStorage.getItem("linger.next.theme") ?? "";
    return kept.startsWith("{") ? String(JSON.parse(kept).id) : kept;
  });

test.describe("on a computer", () => {
  test.use({ viewport: { width: 720, height: 640 } });

  async function settings(page: Page) {
    await page.goto("/tests/fixtures/next-settings-window.html?section=appearance");
    await expect(page.getByRole("tabpanel")).toBeVisible();
  }

  test("picking a theme changes the page at once, and it's still chosen when Settings opens again", async ({ page }) => {
    await settings(page);
    await wears(page, "door");
    await picker(page).click();
    await expect(themes(page).getByRole("option")).toHaveCount(THEMES);
    for (const theme of Object.keys(NAMES) as Theme[]) await expect(choice(page, theme)).toHaveCount(1);
    await expect(choice(page, "door")).toHaveAttribute("aria-selected", "true");

    for (const theme of ["dusk", "monokai", "gruvbox-light"] as const) {
      await pick(page, theme);
      // Picked with the pointer: the list has done its job.
      await expect(themes(page)).toHaveCount(0);
      await expect(picker(page)).toBeFocused();
      expect(await saved(page)).toBe(theme);

      // Closed and opened again: the page starts in it, and the picker says so.
      await settings(page);
      await wears(page, theme);
    }
  });

  // Daylight (#965), the one light theme: paper, the darker set of the 16
  // names from linger-core's palette, and the engine told the page is light
  // (its own scrollbars and form parts follow). Every other theme keeps the
  // names at 0.76 and says dark.
  test("Daylight turns the page to paper, with the darker names, and says it's light", async ({ page }) => {
    await settings(page);
    const look = () =>
      page.evaluate(() => {
        const style = getComputedStyle(document.documentElement);
        return { scheme: style.colorScheme, azure: style.getPropertyValue("--name-azure").trim(), amber: style.getPropertyValue("--name-amber").trim() };
      });
    expect(await look()).toEqual({ scheme: "dark", azure: "oklch(0.76 0.13 255)", amber: "oklch(0.76 0.13 68)" });

    // A theme from a file is light or dark by its background, and has that
    // side's names: a friend's color is the same one in every theme (#1102).
    for (const light of ["daylight", "gruvbox-light"] as const) {
      await pick(page, light);
      expect(await look(), light).toEqual({ scheme: "light", azure: "oklch(0.5 0.13 255)", amber: "oklch(0.5 0.109 68)" });
    }
    for (const dark of ["original", "monokai"] as const) {
      await pick(page, dark);
      expect(await look(), dark).toEqual({ scheme: "dark", azure: "oklch(0.76 0.13 255)", amber: "oklch(0.76 0.13 68)" });
    }
  });

  test("the arrow keys try each theme on, Enter keeps it, and Escape goes back to the one you had", async ({ page }) => {
    await settings(page);
    await picker(page).focus();
    await page.keyboard.press("ArrowDown");
    await expect(themes(page)).toBeFocused();
    await wears(page, "door");
    await page.keyboard.press("ArrowDown");
    await wears(page, "after-dark");
    await page.keyboard.press("ArrowDown");
    await wears(page, "porch-light");
    // Said to a screen reader as the keys reach it.
    const active = await themes(page).getAttribute("aria-activedescendant");
    expect(await choice(page, "porch-light").getAttribute("id")).toBe(active);
    await page.keyboard.press("Enter");
    await expect(themes(page)).toHaveCount(0);
    await expect(picker(page)).toBeFocused();
    await wears(page, "porch-light");

    // Down through the dark ones to a light one, all in view as it's reached,
    // and back to the one that was on, in storage too.
    await page.keyboard.press("Enter");
    await expect(themes(page)).toBeFocused();
    await page.keyboard.press("End");
    await expect(themes(page).getByRole("option", { selected: true })).toBeInViewport({ ratio: 1 });
    await expect(picker(page)).toHaveAccessibleName("Theme: Everforest light");
    await page.keyboard.press("ArrowDown");
    await wears(page, "door");
    await expect(choice(page, "door")).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Escape");
    await expect(themes(page)).toHaveCount(0);
    await wears(page, "porch-light");
    expect(await saved(page)).toBe("porch-light");
    // That Escape was the list's own. The next one is Settings', and closes it.
    const closed = () => page.evaluate(() => (document.body.dataset.did ?? "").split("|").includes("window:close"));
    expect(await closed()).toBe(false);
    await page.keyboard.press("Escape");
    await expect.poll(closed).toBe(true);
  });

  test("a press outside the list, or on the picker, closes it and keeps the theme that's on", async ({ page }) => {
    await settings(page);
    await picker(page).click();
    await page.keyboard.press("ArrowDown");
    await page.getByRole("heading", { name: "Appearance" }).click();
    await expect(themes(page)).toHaveCount(0);
    await wears(page, "after-dark");
    await picker(page).click();
    await expect(themes(page)).toBeVisible();
    await picker(page).click();
    await expect(themes(page)).toHaveCount(0);
    await wears(page, "after-dark");
  });

  // The smallest Settings can be: the list fits the room there is, by the
  // picker, and goes with it when the page scrolls under it.
  test("the list stays inside a small window, beside the picker, as the page scrolls", async ({ page }) => {
    await page.setViewportSize({ width: 560, height: 480 });
    await settings(page);
    await picker(page).click();
    const boxes = async () => {
      const [list, button] = await Promise.all([themes(page).boundingBox(), picker(page).boundingBox()]);
      if (!list || !button) throw new Error("not drawn");
      return { list, button };
    };
    const { list, button } = await boxes();
    expect(list.y).toBeGreaterThanOrEqual(button.y + button.height);
    expect(list.y + list.height).toBeLessThanOrEqual(480);
    expect(list.x).toBeCloseTo(button.x, 0);
    expect(list.width).toBeCloseTo(button.width, 0);

    // Placed again with the same room, it keeps inside: only the width
    // changes here, and the room under the picker doesn't.
    await page.keyboard.press("End");
    await page.setViewportSize({ width: 600, height: 480 });
    await expect.poll(async () => Math.round((await boxes()).list.width)).toBeGreaterThan(Math.round(list.width));
    const wider = (await boxes()).list;
    expect(wider.y + wider.height).toBeLessThanOrEqual(480);
    await expect(themes(page).getByRole("option", { selected: true })).toBeInViewport({ ratio: 1 });
    // Less room, and the one that's on is still there to see, even from a few
    // pixels short of the list's end, as fractional scaling can leave it.
    await themes(page).evaluate((list) => {
      list.scrollTop -= 4;
    });
    await page.setViewportSize({ width: 600, height: 400 });
    await expect.poll(async () => Math.round((await boxes()).list.height)).toBeLessThan(Math.round(wider.height));
    await expect(themes(page).getByRole("option", { selected: true })).toBeInViewport({ ratio: 1 });
    const shorter = (await boxes()).list;
    const last = await themes(page).getByRole("option", { selected: true }).boundingBox();
    expect((last?.y ?? 0) + (last?.height ?? 0)).toBeLessThanOrEqual(shorter.y + shorter.height);
    await page.keyboard.press("Home");
    await page.setViewportSize({ width: 560, height: 480 });
    await expect.poll(async () => Math.round((await boxes()).list.width)).toBe(Math.round(list.width));
    await page.mouse.move(400, 100);
    await page.mouse.wheel(0, 60);
    await expect.poll(async () => (await boxes()).button.y).toBeLessThan(button.y);
    await expect.poll(async () => {
      const now = await boxes();
      return Math.round(now.list.y - now.button.y - now.button.height);
    }).toBe(Math.round(list.y - button.y - button.height));

    // Scrolled until the picker's out of sight, there's nothing to be beside:
    // the list goes, and the theme that's on stays.
    await page.keyboard.press("ArrowDown");
    await page.mouse.wheel(0, 2000);
    await expect(themes(page)).toHaveCount(0);
    await wears(page, "after-dark");
  });

  // The page in Dusk, whose lamp and green differ from The door's: a picture
  // whose own theme shares The door's still shows The door's, not Dusk's.
  test("each theme's picture is in that theme's own colors, whatever the page's", async ({ page }) => {
    await settings(page);
    await pick(page, "dusk");
    await picker(page).click();
    for (const theme of Object.keys(WINDOW) as Theme[]) {
      const picture = choice(page, theme).locator(".k-theme-sample");
      await expect(picture).toHaveAttribute("aria-hidden", "true");
      const seen = await picture.evaluate((sample) => {
        const color = (selector: string) => {
          const part = sample.querySelector(selector);
          return part ? getComputedStyle(part).backgroundColor : null;
        };
        return {
          window: getComputedStyle(sample).backgroundColor,
          lamp: color("[data-row='lit'] .k-theme-sample-dot"),
          green: color("[data-row='selected'] .k-theme-sample-dot"),
        };
      });
      expect(seen, theme).toEqual({ window: WINDOW[theme], lamp: LAMP[theme], green: GREEN[theme] });
    }
  });

  test("a window opened afterwards starts in the theme chosen, before the app's code has run", async ({ page, context }) => {
    await settings(page);
    // Daylight and the light one from a file too: a window opening in them
    // must not flash night before paper.
    for (const theme of ["after-dark", "daylight", "monokai", "gruvbox-light"] as const) {
      await pick(page, theme);

      // The app's page with its code held back: what it shows then is all
      // next.html did before anything ran, which is what draws first.
      const first = await context.newPage();
      await first.route(/\/src\/next\/main\.tsx/, (route) => route.abort());
      await first.goto("/next.html");
      expect(await themeOf(first), theme).toBe(BASE(theme));
      expect(await first.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), theme).toBe(WINDOW[theme]);
      await first.close();

      // And the whole window, drawn in it.
      const later = await context.newPage();
      await later.goto("/next.html");
      await expect.poll(() => ground(later), theme).toBe(WINDOW[theme]);
      expect(await later.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), theme).toBe(WINDOW[theme]);
      expect(await themeOf(later), theme).toBe(BASE(theme));
      await later.close();
    }
  });
});

// The effects made for night, on paper (#965): older words fade two thirds
// as far, since fading on paper washes out rather than dims, and a glow's
// light is a pale mix of the name's color rather than a dark smudge of it.
// The amounts are tokens (`--age-fade`, `--name-glow-mix`), which
// contrast.test.ts holds to their reasons; this is the page using them.
test.describe("the effects on paper", () => {
  const put = (page: Page, theme: Theme) => page.evaluate((chosen) => (document.documentElement.dataset.theme = chosen), theme);

  test("an old message's words fade less in Daylight than on night", async ({ page }) => {
    await page.goto("/tests/fixtures/next-chat.html");
    const bodies = page.getByRole("log").locator(".nx-msg-body");
    await expect(bodies.first()).toBeVisible();
    const faded = () =>
      bodies.evaluateAll((all) =>
        all.map((body) => ({ age: Number((body as HTMLElement).style.getPropertyValue("--age")), opacity: Number(getComputedStyle(body).opacity) })),
      );
    const night = await faded();
    expect(night.some(({ age }) => age < 1)).toBe(true);
    for (const { age, opacity } of night) expect(opacity).toBeCloseTo(age, 3);

    await put(page, "daylight");
    const paper = await faded();
    expect(paper.map(({ age }) => age)).toEqual(night.map(({ age }) => age));
    for (const { age, opacity } of paper) expect(opacity).toBeCloseTo(1 - (1 - age) * 0.67, 3);
  });

  test("a glowing name's light is its own color on night, and a paler mix of it in Daylight", async ({ page }) => {
    await page.goto("/tests/fixtures/kit.html");
    const name = page.locator("[data-section='names'] .name[data-name-effect='glow']").first();
    await expect(name).toBeVisible();
    // The glow's color and the name's, each drawn on a canvas and read back,
    // whatever way the engine writes them out.
    const colors = () =>
      name.evaluate((node) => {
        const style = getComputedStyle(node);
        const glow = /drop-shadow\(((?:rgba?|color|oklch|oklab)\([^)]*\))/.exec(style.filter)?.[1] ?? "";
        const pixel = (value: string) => {
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 1;
          const context = canvas.getContext("2d", { willReadFrequently: true });
          if (!context || !value) return null;
          context.fillStyle = value;
          context.fillRect(0, 0, 1, 1);
          return [...context.getImageData(0, 0, 1, 1).data];
        };
        return { glow: pixel(glow), name: pixel(style.getPropertyValue("--person-name").trim()) };
      });
    const lightness = ([r = 0, g = 0, b = 0]: number[]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

    const night = await colors();
    expect(night.glow).not.toBeNull();
    for (const [at, channel] of (night.name ?? []).entries()) expect(Math.abs(channel - (night.glow?.[at] ?? -9))).toBeLessThanOrEqual(1);

    await put(page, "daylight");
    const paper = await colors();
    expect(paper.glow).not.toBeNull();
    expect(lightness(paper.glow ?? [])).toBeGreaterThan(lightness(paper.name ?? []) + 40);
  });
});

// The app's own page (main.tsx) in a pretend shell: the bridge answers the
// theme and leaves every other ask waiting, and writes down what it was
// asked. The list window tells the shell the saved theme as it starts, on a
// computer and a phone; another window doesn't (#965).
test.describe("the app's page tells its shell the theme", () => {
  async function inShell(page: Page, label: string, theme: Theme) {
    await page.addInitScript(
      ({ label, theme }) => {
        window.localStorage.setItem("linger.next.theme", theme);
        const asked: Array<[string, unknown]> = [];
        let next = 0;
        Object.assign(window, {
          isTauri: true,
          __asked: asked,
          __TAURI_INTERNALS__: {
            metadata: { currentWindow: { label }, currentWebview: { windowLabel: label, label } },
            transformCallback: () => (next += 1),
            unregisterCallback: () => undefined,
            convertFileSrc: (path: string) => path,
            invoke: (command: string, args: unknown) => {
              asked.push([command, args]);
              return command === "app_theme" ? Promise.resolve(null) : new Promise(() => undefined);
            },
          },
        });
      },
      { label, theme },
    );
  }
  const told = (page: Page) =>
    page.evaluate(() =>
      ((window as unknown as { __asked?: Array<[string, unknown]> }).__asked ?? []).filter(([command]) => command === "app_theme").map(([, args]) => args),
    );

  test("the list window, on a computer and a phone, and no other window", async ({ page, context }) => {
    await inShell(page, "main", "daylight");
    await page.goto("/next.html");
    await expect.poll(() => told(page)).toEqual([{ ground: [246, 248, 251], light: true }]);

    const phone = await context.newPage();
    await inShell(phone, "main", "dusk");
    await phone.goto("/next.html?shell=phone");
    await expect.poll(() => told(phone)).toEqual([{ ground: [33, 47, 88], light: false }]);

    const settings = await context.newPage();
    await inShell(settings, "settings", "daylight");
    await settings.goto("/next.html?window=settings");
    expect(await settings.evaluate(() => document.documentElement.dataset.theme)).toBe("daylight");
    // Its page has asked the shell other things, so it got past where it
    // would have told the theme, and didn't.
    await expect.poll(() => settings.evaluate(() => ((window as unknown as { __asked?: unknown[] }).__asked ?? []).length)).toBeGreaterThan(0);
    expect(await told(settings)).toEqual([]);
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 411, height: 914 } });

  async function appearance(page: Page) {
    const list = page.locator("[data-screen='list']");
    await list.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = page.locator(".nx-phone-over [data-screen='settings']");
    await settings.getByRole("navigation", { name: "Settings" }).getByText("Appearance").click();
    await expect(settings.locator(".nx-set-title")).toHaveText("Appearance");
    return settings;
  }

  // The phone's own status and navigation bars follow the theme (#965,
  // src-tauri/src/theme.rs): the page tells the shell the one it starts in,
  // and each one picked, once (the fixture writes down what it was told).
  test("the phone tells its shell the theme it starts in and each one picked", async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem("linger.next.theme", "dusk"));
    await page.goto("/tests/fixtures/next-list-window.html?one&shell=phone");
    await expect(page.locator("[data-screen='list']")).toBeVisible();
    const told = () => page.evaluate(() => document.body.dataset.shelltheme ?? "");
    await expect.poll(told).toBe("33 47 88 dark");

    await appearance(page);
    await pick(page, "daylight");
    await expect.poll(told).toBe("33 47 88 dark,246 248 251 light");
    await pick(page, "monokai");
    await expect.poll(told).toBe("33 47 88 dark,246 248 251 light,39 40 34 dark");
  });

  test("the phone's Settings has the Theme picker, applied at once and still chosen when Settings opens again", async ({ page }) => {
    await page.goto("/tests/fixtures/next-list-window.html?one&shell=phone");
    await expect(page.locator("[data-screen='list']")).toBeVisible();
    const settings = await appearance(page);
    await wears(page, "door");
    await picker(page).click();
    await expect(themes(page).getByRole("option")).toHaveCount(THEMES);
    // It stays up while you try one after another, over a page that's still
    // there to look at, and dimmed only a little.
    await pick(page, "monokai");
    await pick(page, "porch-light");
    await expect(themes(page)).toBeVisible();
    const sheet = await page.locator(".k-sheet").boundingBox();
    expect(sheet?.y ?? 0).toBeGreaterThan(914 * 0.35);
    expect(await page.locator(".k-sheet-scrim").evaluate((scrim) => Number(getComputedStyle(scrim).opacity))).toBeLessThan(0.5);
    // A tap on the page over it closes it, and does nothing else.
    await page.locator(".k-sheet-scrim").click({ position: { x: 200, y: 20 } });
    await expect(themes(page)).toHaveCount(0);
    await wears(page, "porch-light");
    await expect(settings.locator(".nx-set-title")).toHaveText("Appearance");

    // Back to the list, and Settings again.
    await settings.getByRole("button", { name: "Back to Settings" }).click();
    await settings.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page.locator(".nx-phone-over")).toHaveCount(0);
    await appearance(page);
    await wears(page, "porch-light");
  });

  test("Back closes the list of themes, and then goes back from Appearance", async ({ page }) => {
    await page.goto("/tests/fixtures/next-list-window.html?one&shell=phone");
    const settings = await appearance(page);
    await picker(page).click();
    await expect(themes(page)).toBeVisible();
    await page.evaluate(() => window.core?.back());
    await expect(themes(page)).toHaveCount(0);
    // The list had the keys, so they go back to what opened it.
    await expect(picker(page)).toBeFocused();
    await expect(settings.locator(".nx-set-title")).toHaveText("Appearance");
    await page.evaluate(() => window.core?.back());
    await expect(settings.getByRole("navigation", { name: "Settings" })).toBeVisible();
  });

  test.describe("on an iPhone", () => {
    test.use({ userAgent: IPHONE });

    test("the share window's colors follow a theme picked in Settings", async ({ page }) => {
      await page.goto("/tests/fixtures/next-list-window.html?one&shell=phone");
      await expect(page.locator("[data-screen='list']")).toBeVisible();
      const written = () => page.evaluate(() => document.body.dataset.sharelist ?? null);
      await expect.poll(written).toBe(await popover(page));
      const before = await written();

      await appearance(page);
      await pick(page, "dusk");
      // Nothing else changed: the list is written again for the look alone.
      await expect.poll(written).toBe(await popover(page));
      expect(await written()).not.toBe(before);
    });
  });

  for (const theme of ["original", "daylight"] as const) {
    test(`the phone's page starts in the theme chosen, before the app's code has run: ${NAMES[theme]}`, async ({ page }) => {
      await page.addInitScript((chosen) => window.localStorage.setItem("linger.next.theme", chosen), theme);
      await page.route(/\/src\/next\/main\.tsx/, (route) => route.abort());
      await page.goto("/next.html?shell=phone");
      expect(await themeOf(page)).toBe(theme);
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor)).toBe(WINDOW[theme]);
    });
  }
});
