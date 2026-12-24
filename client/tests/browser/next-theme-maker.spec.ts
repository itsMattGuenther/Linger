import { expect, type Page, test } from "@playwright/test";
import nord from "../../src/next/themes/nord.json" with { type: "json" };

// Making a theme (#1107, SPEC §5.3), in Settings › Appearance on a computer:
// the app wears it as it changes, nothing is saved until Save, what can't be
// read says so beside it, and Cancel or closing Settings brings back the theme
// that was on. How the other windows follow is `core/appearance.test.ts`'s, and
// the color picker's own ways are `kit.spec.ts`'s.

const DOOR = "rgb(19, 26, 40)";
const PINE = "#10241c";
const PINE_WINDOW = "rgb(16, 36, 28)";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const code = (page: Page, name: string) => page.getByRole("textbox", { name: `${name}, as a code`, exact: true });
const well = (page: Page, name: string) => page.getByRole("button", { name: new RegExp(`^${name}, #`) });
const picker = (page: Page) => page.getByRole("button", { name: /^Theme: / });
const ground = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const kept = (page: Page) => page.evaluate(() => [window.localStorage.getItem("linger.next.theme"), window.localStorage.getItem("linger.next.themes")]);
/** What the other windows were last told to wear. */
const told = (page: Page) => page.locator("body");

async function settings(page: Page, query = "") {
  await page.goto(`/tests/fixtures/next-settings-window.html?section=appearance${query}`);
  await expect(page.getByRole("tabpanel")).toBeVisible();
}
async function make(page: Page) {
  await settings(page);
  await button(page, "Make your own").click();
  await expect(page.getByRole("heading", { name: "Make a theme" })).toBeVisible();
}

test.describe("on a computer", () => {
  test.use({ viewport: { width: 720, height: 640 } });

  test("a theme is on everywhere as it's made, and saved only when you say so", async ({ page }) => {
    await make(page);
    await expect(page.getByRole("textbox", { name: "Name" })).toBeFocused();
    await expect(page.getByRole("textbox", { name: "Name" })).toHaveValue("My theme");
    const before = await kept(page);

    await code(page, "Background").fill(PINE);
    await expect.poll(() => ground(page)).toBe(PINE_WINDOW);
    await expect(told(page)).toHaveAttribute("data-trying", PINE);
    expect(await kept(page)).toEqual(before);

    await page.getByRole("textbox", { name: "Name" }).fill("Pine");
    await button(page, "Save theme").click();
    await expect(picker(page)).toHaveAccessibleName("Theme: Pine");
    await expect(button(page, "Make your own")).toBeFocused();
    await expect(told(page)).toHaveAttribute("data-trying", "none");
    expect(await ground(page)).toBe(PINE_WINDOW);

    await settings(page);
    await expect(picker(page)).toHaveAccessibleName("Theme: Pine");
    await expect.poll(() => ground(page)).toBe(PINE_WINDOW);
  });

  test("a color can be dragged, and Escape puts the picker away without losing the theme", async ({ page }) => {
    await make(page);
    await well(page, "Background").click();
    const area = page.getByRole("slider", { name: "Lightness and strength" });
    const box = await area.boundingBox();
    if (!box) throw new Error("the picker isn't drawn");
    await page.mouse.move(box.x + 20, box.y + box.height * 0.9);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.8, { steps: 6 });
    const during = await ground(page);
    expect(during).not.toBe(DOOR);
    await page.mouse.up();
    const dragged = await code(page, "Background").inputValue();
    await expect(told(page)).toHaveAttribute("data-trying", dragged);

    // A grey typed in has no hue of its own, so the strip stays where it was.
    const hue = page.getByRole("slider", { name: "Hue" });
    const turned = await hue.getAttribute("aria-valuetext");
    await code(page, "Background").fill("#202020");
    await expect(area).toHaveAttribute("aria-valuetext", /strength 0%$/);
    await expect(hue).toHaveAttribute("aria-valuetext", String(turned));
    await code(page, "Background").fill(dragged);

    // One at a time: opening another closes this one.
    await well(page, "Text").click();
    await expect(area).toHaveCount(1);
    await expect(well(page, "Background")).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Escape");
    await expect(area).toHaveCount(0);
    await expect(well(page, "Text")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(code(page, "Background")).toHaveValue(dragged);
    await expect(page.locator("body")).not.toHaveAttribute("data-did", /window:close/);
  });

  test("Cancel brings back the theme that was on, here and in every window, and keeps nothing", async ({ page }) => {
    await make(page);
    const before = await kept(page);
    await page.getByRole("combobox", { name: "Start from" }).selectOption("Nord");
    await expect(code(page, "Background")).toHaveValue(nord.colors.background.toLowerCase());
    await expect(told(page)).toHaveAttribute("data-trying", nord.colors.background.toLowerCase());
    // Looking at another section leaves it being made.
    await page.getByRole("tab", { name: "Windows" }).click();
    await page.keyboard.press("ArrowUp");
    await expect(code(page, "Background")).toHaveValue(nord.colors.background.toLowerCase());
    // Arrowing past it leaves you among the sections, not in its first box.
    await expect(page.getByRole("tab", { name: "Appearance" })).toBeFocused();

    await button(page, "Cancel").click();
    await expect(picker(page)).toHaveAccessibleName("Theme: The door");
    await expect(button(page, "Make your own")).toBeFocused();
    await expect.poll(() => ground(page)).toBe(DOOR);
    await expect(told(page)).toHaveAttribute("data-trying", "none");
    expect(await kept(page)).toEqual(before);
  });

  test("a color that can't be read says so beside it, with the closest shade that can, and Save waits", async ({ page }) => {
    await make(page);
    const save = button(page, "Save theme");
    await page.getByRole("combobox", { name: "Start from" }).selectOption("Nord");
    const words = () => page.getByText("Quiet text", { exact: true }).evaluate((word) => getComputedStyle(word).color);
    const ink = await words();
    await code(page, "Text").fill("#101418");
    await expect(page.getByText("Hard to read on the background.").first()).toBeVisible();
    await expect(page.getByRole("status")).toContainText("hard to read");
    await expect(save).toBeDisabled();
    // The page itself stays in the last colors that could be read, and the
    // window round it wears the ones chosen.
    expect(await words()).toBe(ink);
    expect(await page.getByRole("heading", { name: "Make a theme" }).evaluate((title) => getComputedStyle(title).color)).toBe("rgb(16, 20, 24)");

    await expect(async () => {
      const better = button(page, "Use the closest that works").first();
      if (await better.isVisible()) await better.click();
      await expect(page.getByRole("status")).toHaveText("A dark theme. Everything reads.", { timeout: 500 });
    }).toPass();
    await expect(save).toBeEnabled();
    await expect(code(page, "Text")).not.toHaveValue("#101418");
  });

  test("the page can still be read after looking at another section with colors that can't be", async ({ page }) => {
    await make(page);
    await code(page, "Text").fill("#131a28");
    await expect(page.getByRole("status")).toContainText("hard to read");
    await page.getByRole("tab", { name: "Windows" }).click();
    await page.getByRole("tab", { name: "Appearance" }).click();
    await expect(code(page, "Text")).toHaveValue("#131a28");
    const [words, title] = await Promise.all(
      [page.getByText("Quiet text", { exact: true }), page.getByRole("heading", { name: "Make a theme" })].map((each) => each.evaluate((it) => getComputedStyle(it).color)),
    );
    // The window round it wears what was chosen; the page's own words don't.
    expect(title).toBe("rgb(19, 26, 40)");
    expect(words).not.toBe(title);
    const light = (color: string | undefined) => Math.max(...(color?.match(/\d+/g) ?? []).map(Number));
    expect(light(words)).toBeGreaterThan(140);
  });

  test("a click in the picker is kept after a code was typed", async ({ page }) => {
    await make(page);
    await well(page, "Background").click();
    await code(page, "Background").fill(PINE);
    await page.getByRole("slider", { name: "Lightness and strength" }).click({ position: { x: 30, y: 60 } });
    await expect(code(page, "Background")).not.toHaveValue(PINE);
    const clicked = await code(page, "Background").inputValue();
    await well(page, "Text").click();
    await expect(code(page, "Background")).toHaveValue(clicked);
  });

  test("All colors, opened by one that can't be read, stays open once it can, with the keyboard where it was", async ({ page }) => {
    await make(page);
    await button(page, "All colors").click();
    // Just readable, until the row it's on is a little lighter.
    await code(page, "Second text").fill("#96a0b6");
    await expect(page.getByRole("status")).toContainText("Everything reads.");
    await button(page, "All colors").click();
    await expect(code(page, "Second text")).toHaveCount(0);
    await code(page, "Selected row").fill("#2c3853");
    await expect(code(page, "Second text")).toBeVisible();
    await code(page, "Second text").fill("#dfe4ee");
    await expect(page.getByText("Hard to read on a selected row.")).toHaveCount(2);
    await expect(code(page, "Second text")).toBeFocused();
    await code(page, "Second text").fill("#565f74");
    const row = page.locator(".nx-make-color", { has: well(page, "Second text") });
    await expect(row.getByRole("button", { name: "Use the closest that works" })).toBeVisible();
    await row.getByRole("button", { name: "Use the closest that works" }).press("Enter");
    await expect(row.getByRole("button", { name: "Use the closest that works" })).toHaveCount(0);
    await expect(well(page, "Second text")).toBeFocused();
    await row.getByRole("button", { name: "Reset" }).press("Enter");
    await expect(well(page, "Second text")).toBeFocused();
  });

  test("All colors shows the ones Linger works out, and one set by hand can be let go again", async ({ page }) => {
    await make(page);
    await expect(code(page, "Menus")).toHaveCount(0);
    await button(page, "All colors").click();
    const worked = await code(page, "Menus").inputValue();
    await code(page, "Menus").fill("#402030");
    await expect(button(page, "Reset")).toHaveCount(1);
    // It stays as it was set when the ones it came from change.
    await code(page, "Cards and menus").fill("#20283c");
    await expect(code(page, "Menus")).toHaveValue("#402030");
    await code(page, "Cards and menus").fill("#1b2436");
    await button(page, "Reset").click();
    await expect(code(page, "Menus")).toHaveValue(worked);
    await expect(button(page, "Reset")).toHaveCount(0);
  });

  test("a theme you made can be changed later, in its place", async ({ page }) => {
    await make(page);
    await page.getByRole("textbox", { name: "Name" }).fill("Pine");
    await code(page, "Background").fill(PINE);
    await button(page, "Save theme").click();
    await button(page, "Change").click();
    await expect(page.getByRole("heading", { name: "Change Pine" })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Start from" })).toHaveCount(0);
    await expect(code(page, "Background")).toHaveValue(PINE);
    await code(page, "Background").fill("#241018");
    await page.getByRole("textbox", { name: "Name" }).fill("Plum");
    await button(page, "Save theme").click();
    await expect(picker(page)).toHaveAccessibleName("Theme: Plum");
    await expect.poll(() => ground(page)).toBe("rgb(36, 16, 24)");
    await picker(page).click();
    await expect(page.getByRole("listbox", { name: "Theme" }).getByRole("group", { name: "Yours" }).getByRole("option")).toHaveText(["Plum"]);
  });

  test("a name that's taken, or none, is said, and half a code changes nothing", async ({ page }) => {
    await make(page);
    const name = page.getByRole("textbox", { name: "Name" });
    await name.fill("Nord");
    await expect(page.getByText("There's already a theme with that name.")).toBeVisible();
    await expect(button(page, "Save theme")).toBeDisabled();
    await name.fill("");
    await expect(page.getByRole("status")).toHaveText("Give it a name to save it.");
    await expect(button(page, "Save theme")).toBeDisabled();

    await code(page, "Background").fill("#10");
    expect(await ground(page)).toBe(DOOR);
    await code(page, "Background").blur();
    await expect(code(page, "Background")).toHaveValue("#131a28");
    // The short way of writing one is also the start of a long one, so it's
    // taken once it's done.
    await code(page, "Background").fill("123");
    expect(await ground(page)).toBe(DOOR);
    await code(page, "Background").press("Enter");
    await expect(code(page, "Background")).toHaveValue("#112233");
  });

  test("a computer that won't save it says so and keeps what you made", async ({ page }) => {
    await make(page);
    await code(page, "Background").fill(PINE);
    await page.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException("full", "QuotaExceededError");
      };
    });
    await button(page, "Save theme").click();
    await expect(page.getByRole("status")).toHaveText("Couldn't save that here.");
    await expect(code(page, "Background")).toHaveValue(PINE);
    expect(await ground(page)).toBe(PINE_WINDOW);
  });

  for (const [width, height] of [
    [560, 480],
    [720, 640],
  ] as const) {
    test(`everything fits at ${width} by ${height}, and Save is always in sight`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await make(page);
      await button(page, "All colors").click();
      // A picker opened low down comes into sight whole, above Save's bar.
      await well(page, "Words on Problem").click();
      const strip = await page.getByRole("slider", { name: "Hue" }).boundingBox();
      const bar = await page.locator(".nx-make-foot").boundingBox();
      expect((strip?.y ?? 9999) + (strip?.height ?? 0)).toBeLessThanOrEqual(bar?.y ?? 0);
      await well(page, "Background").click();
      await code(page, "Quiet text").fill("#46515c");
      await expect(button(page, "Use the closest that works").first()).toBeVisible();
      const sideways = await page.evaluate(() => [...document.querySelectorAll(".nx-make, .nx-make *")].filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== "hidden" && el.clientWidth > 0 && getComputedStyle(el).display !== "inline").map((el) => el.className));
      expect(sideways).toEqual([]);
      for (const top of [0, 9999]) {
        await page.locator(".nx-set-main").evaluate((main, to) => main.scrollTo(0, to), top);
        await expect(button(page, "Save theme")).toBeInViewport({ ratio: 1 });
        await expect(button(page, "Cancel")).toBeInViewport({ ratio: 1 });
      }
    });
  }
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 411, height: 914 } });

  test("there's no maker: it needs the room of a computer (SPEC §5.3)", async ({ page }) => {
    await page.goto("/tests/fixtures/next-list-window.html?one&shell=phone");
    await page.locator("[data-screen='list']").getByRole("button", { name: "Settings", exact: true }).click();
    await page.locator(".nx-phone-over [data-screen='settings']").getByRole("navigation", { name: "Settings" }).getByText("Appearance").click();
    await expect(button(page, "Open a theme file")).toBeVisible();
    await expect(button(page, "Make your own")).toHaveCount(0);
  });
});
