import { expect, type Page, test } from "@playwright/test";
import nord from "../../src/next/themes/nord.json" with { type: "json" };

// Themes as files (#1106, SPEC §5.3), under the Theme picker in Settings ›
// Appearance: opening one somebody sent, which shows how it looks and changes
// nothing until it's kept; the ones kept here, under Yours; one that can't be
// read, put right before it can be kept; and saving one. What a file may hold is
// `core/themeFile.test.ts`'s, and what the shell writes `theme_file.rs`'s.

const LAKE = { ...nord, name: "Lake", colors: { ...nord.colors, background: "#1e2b33" } };
const LAKE_WINDOW = "rgb(30, 43, 51)";
const DOOR_WINDOW = "rgb(19, 26, 40)";

const picker = (page: Page) => page.getByRole("button", { name: /^Theme: / });
const yours = (page: Page) => page.getByRole("listbox", { name: "Theme" }).getByRole("group", { name: "Yours" }).getByRole("option");
const opened = (page: Page) => page.getByRole("region", { name: /, a theme you opened$/ });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const ground = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

/** Choose a file, as the system's own window would hand it over. */
async function open(page: Page, contents: unknown, name = "theme.json") {
  const chooser = page.waitForEvent("filechooser");
  await button(page, "Open a theme file").click();
  await (await chooser).setFiles({ name, mimeType: "application/json", buffer: Buffer.from(typeof contents === "string" ? contents : JSON.stringify(contents)) });
}

test.describe("on a computer", () => {
  test.use({ viewport: { width: 720, height: 640 } });

  async function settings(page: Page, query = "") {
    await page.goto(`/tests/fixtures/next-settings-window.html?section=appearance${query}`);
    await expect(page.getByRole("tabpanel")).toBeVisible();
  }

  test("a theme from a file shows how it looks first, and is on, under Yours and there again once kept", async ({ page }) => {
    await settings(page);
    await open(page, LAKE);
    await expect(opened(page)).toBeFocused();
    await expect(opened(page)).toContainText("Lake");
    await expect(opened(page)).toContainText("A dark theme. Only you see it.");
    // Its picture is in its colors, and the app is still in The door's.
    expect(await opened(page).locator(".nx-set-theme-look").evaluate((look) => getComputedStyle(look).backgroundColor)).toBe(LAKE_WINDOW);
    expect(await ground(page)).toBe(DOOR_WINDOW);

    await button(page, "Keep it").click();
    await expect(picker(page)).toHaveAccessibleName("Theme: Lake");
    await expect.poll(() => ground(page)).toBe(LAKE_WINDOW);
    await expect(opened(page)).toHaveCount(0);
    await expect(button(page, "Open a theme file")).toBeFocused();

    await settings(page);
    await expect(picker(page)).toHaveAccessibleName("Theme: Lake");
    await expect.poll(() => ground(page)).toBe(LAKE_WINDOW);
    await picker(page).click();
    await expect(yours(page)).toHaveText(["Lake"]);
    await expect(yours(page)).toHaveAttribute("aria-selected", "true");
  });

  test("Not now leaves everything as it was", async ({ page }) => {
    await settings(page);
    await open(page, LAKE);
    await button(page, "Not now").click();
    await expect(opened(page)).toHaveCount(0);
    await expect(button(page, "Open a theme file")).toBeFocused();
    await expect(picker(page)).toHaveAccessibleName("Theme: The door");
    expect(await page.evaluate(() => window.localStorage.getItem("linger.next.themes"))).toBeNull();
    await picker(page).click();
    await expect(page.getByRole("group", { name: "Yours" })).toHaveCount(0);
  });

  test("one that can't be read names the colors, and is kept only with shades that can", async ({ page }) => {
    await settings(page);
    await open(page, { ...LAKE, colors: { ...LAKE.colors, quiet: "#46515c", problem: "#6b2f36" } });
    await expect(opened(page)).toContainText("2 colors are hard to read, so it can't be kept as it is:");
    await expect(opened(page).getByRole("listitem")).toHaveText(["Quiet text Hard to read on the background.", "Problem Hard to read on the background."]);
    await expect(button(page, "Keep it")).toHaveCount(0);

    await button(page, "Use the closest shades").click();
    await expect(opened(page)).toContainText("Changed so it can be read:");
    await button(page, "Keep it").click();
    await expect(picker(page)).toHaveAccessibleName("Theme: Lake");
    // What's kept is the shades that work, the rest as they came.
    const kept = await page.evaluate(() => JSON.parse(JSON.parse(window.localStorage.getItem("linger.next.themes") ?? "")[0][1]));
    expect(kept.colors.quiet).not.toBe("#46515c");
    expect(kept.colors.problem).not.toBe("#6b2f36");
    expect({ ...kept.colors, quiet: "", problem: "" }).toEqual({ ...LAKE.colors, quiet: "", problem: "" });
  });

  test("a file that isn't a theme, or has more in it, is refused in words, and nothing opens", async ({ page }) => {
    await settings(page);
    for (const [contents, words] of [
      ["hello", "That isn't a Linger theme."],
      [{ ...LAKE, css: "body { display: none }" }, "That file has “css” in it. A theme can only have a name and colors, so Linger didn't open it."],
      [{ ...LAKE, colors: { ...LAKE.colors, new: "url(https://example.com)" } }, "New for you in that theme isn't a color."],
      ["x".repeat(20_000), "That file is too big to be a theme."],
    ] as const) {
      await open(page, contents);
      await expect(page.getByRole("status").filter({ hasText: words })).toBeVisible();
      await expect(opened(page)).toHaveCount(0);
    }
    // The next one that is a theme takes the words away.
    await open(page, LAKE);
    await expect(opened(page)).toBeVisible();
    await expect(page.getByText("too big to be a theme")).toHaveCount(0);
  });

  test("one kept here can be removed once you've said so, and The door goes on in its place", async ({ page }) => {
    await settings(page);
    await expect(button(page, "Remove")).toHaveCount(0);
    await open(page, LAKE);
    await button(page, "Keep it").click();
    await button(page, "Remove").click();
    const ask = page.getByRole("group", { name: "Remove Lake?" });
    await expect(ask).toContainText("Remove Lake? To get it back you'd need its file.");
    await ask.getByRole("button", { name: "Keep it" }).click();
    await expect(picker(page)).toHaveAccessibleName("Theme: Lake");
    await expect(button(page, "Remove")).toBeFocused();

    await button(page, "Remove").click();
    await ask.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(picker(page)).toHaveAccessibleName("Theme: The door");
    await expect.poll(() => ground(page)).toBe(DOOR_WINDOW);
    await expect(button(page, "Open a theme file")).toBeFocused();
    await settings(page);
    await expect(picker(page)).toHaveAccessibleName("Theme: The door");
    await picker(page).click();
    await expect(page.getByRole("group", { name: "Yours" })).toHaveCount(0);
  });

  // Dusk is one of the six with no file of its own: its colors are read off
  // the page. Opened on a computer that has it, it's that one, not a second.
  test("any theme can be saved as a file, and opened again it's the same theme", async ({ page }) => {
    await settings(page);
    for (const [name, window] of [
      ["Dusk", "rgb(33, 47, 88)"],
      ["Nord", "rgb(46, 52, 64)"],
      ["Daylight", "rgb(246, 248, 251)"],
    ] as const) {
      await picker(page).click();
      await page.getByRole("option", { name, exact: true }).click();
      await button(page, "Save as a file").click();
      await expect(page.getByRole("status").filter({ hasText: `Saved in Downloads, as ${name} - Linger theme.json` })).toBeVisible();
      const file = await page.evaluate(() => document.body.dataset.themefile ?? "");
      // Another theme on, what was said about that one goes, and the file opens.
      await picker(page).click();
      await page.getByRole("option", { name: "Porch light", exact: true }).click();
      await expect(page.getByText("Saved in Downloads")).toHaveCount(0);
      await open(page, file);
      await expect(opened(page)).not.toContainText("hard to read");
      expect(await opened(page).locator(".nx-set-theme-look").evaluate((look) => getComputedStyle(look).backgroundColor)).toBe(window);
      await button(page, "Keep it").click();
      await expect(picker(page)).toHaveAccessibleName(`Theme: ${name}`);
      await picker(page).click();
      await expect(page.getByRole("group", { name: "Yours" })).toHaveCount(0);
      await page.keyboard.press("Escape");
    }
  });

  test("a computer that won't save it says why", async ({ page }) => {
    await settings(page, "&nosave");
    await button(page, "Save as a file").click();
    await expect(page.getByRole("status").filter({ hasText: "There's no room left to save it." })).toBeVisible();
  });

  test("a slow save stops waiting when it's over, whatever was opened meanwhile", async ({ page }) => {
    await settings(page, "&slowsave");
    const save = button(page, "Save as a file");
    await save.click();
    await expect(save).toHaveAttribute("aria-busy", "true");
    await open(page, LAKE);
    await expect(opened(page)).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("themesaved")));
    await expect(page.locator("body")).toHaveAttribute("data-themefile", /The door/);
    // The file is still what's being looked at: the save says nothing over it.
    await expect(opened(page)).toBeVisible();
    await button(page, "Not now").click();
    await expect(save).toBeVisible();
    await expect(save).not.toHaveAttribute("aria-busy", "true");
  });

  test("only one save goes at a time, whichever theme is on", async ({ page }) => {
    await settings(page, "&slowsave");
    const save = button(page, "Save as a file");
    await save.click();
    await picker(page).click();
    await page.getByRole("option", { name: "Nord", exact: true }).click();
    await expect(picker(page)).toHaveAccessibleName("Theme: Nord");
    await expect(save).toHaveAttribute("aria-busy", "true");
    await save.click();
    await page.evaluate(() => window.dispatchEvent(new Event("themesaved")));
    await expect(save).not.toHaveAttribute("aria-busy", "true");
    // The one that was going, and nothing for the press that waited.
    await expect(page.locator("body")).toHaveAttribute("data-themefile", /The door/);
    await save.click();
    await page.evaluate(() => window.dispatchEvent(new Event("themesaved")));
    await expect(page.getByText("Saved in Downloads, as Nord - Linger theme.json")).toBeVisible();
  });

  test("a save that fails while something else is open says so after, by its name", async ({ page }) => {
    await settings(page, "&slowsave&nosave");
    const failed = page.getByText("The door wasn't saved as a file. There's no room left to save it.");
    await button(page, "Save as a file").click();
    await open(page, LAKE);
    await expect(opened(page)).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("themesaved")));
    // Kept, so another theme is on by the time it's said.
    await button(page, "Keep it").click();
    await expect(picker(page)).toHaveAccessibleName("Theme: Lake");
    await expect(failed).toBeVisible();
    await open(page, LAKE);
    await button(page, "Not now").click();
    await expect(button(page, "Open a theme file")).toBeVisible();
    await expect(failed).toHaveCount(0);
  });

  test("storage that refuses keeps nothing, and says so", async ({ page }) => {
    await settings(page);
    await open(page, LAKE);
    await page.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      };
    });
    await button(page, "Keep it").click();
    await expect(page.getByRole("status").filter({ hasText: "Couldn't save that here." })).toBeVisible();
    await expect(picker(page)).toHaveAccessibleName("Theme: The door");
    expect(await ground(page)).toBe(DOOR_WINDOW);
  });

  test("everything fits in the smallest window", async ({ page }) => {
    await page.setViewportSize({ width: 560, height: 480 });
    await settings(page);
    await open(page, { ...LAKE, name: "W".repeat(32), colors: { ...LAKE.colors, quiet: "#46515c", problem: "#6b2f36", new: "#4a4f58" } });
    await expect(opened(page)).toBeVisible();
    const panel = await page.getByRole("tabpanel").boundingBox();
    for (const part of await opened(page).locator("*:visible").all()) {
      const box = await part.boundingBox();
      if (box) expect(box.x + box.width).toBeLessThanOrEqual((panel?.x ?? 0) + (panel?.width ?? 0) + 0.5);
    }
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 411, height: 914 } });

  test("a file can be opened and kept, Back closes it, and there's no saving one", async ({ page }) => {
    await page.goto("/tests/fixtures/next-list-window.html?one&shell=phone");
    await page.locator("[data-screen='list']").getByRole("button", { name: "Settings", exact: true }).click();
    const settings = page.locator(".nx-phone-over [data-screen='settings']");
    await settings.getByRole("navigation", { name: "Settings" }).getByText("Appearance").click();
    await expect(button(page, "Open a theme file")).toBeVisible();
    await expect(button(page, "Save as a file")).toHaveCount(0);
    // Every file, whatever it's said to be: one from a chat often has no kind.
    await expect(settings.locator("input[type='file']")).not.toHaveAttribute("accept");

    await open(page, LAKE);
    await expect(opened(page)).toBeVisible();
    await page.evaluate(() => window.core?.back());
    await expect(opened(page)).toHaveCount(0);
    await expect(settings.locator(".nx-set-title")).toHaveText("Appearance");

    await open(page, LAKE);
    await button(page, "Keep it").click();
    await expect.poll(() => ground(page)).toBe(LAKE_WINDOW);
    await picker(page).click();
    await expect(yours(page)).toHaveText(["Lake"]);
    // The phone's own bars are told, as for any theme.
    await expect.poll(() => page.evaluate(() => document.body.dataset.shelltheme ?? "")).toBe("19 26 40 dark,30 43 51 dark");
  });
});
