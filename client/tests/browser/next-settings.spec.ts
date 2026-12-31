import { expect, type Locator, type Page, test } from "@playwright/test";

// The Settings window on the prototype's evening (tests/fixtures/next-settings.tsx):
// what each section shows, that every save says how it went, the keyboard,
// and that it's built the way docs/design/system.md says at both window sizes.

test.use({ viewport: { width: 720, height: 640 } });

const SECTIONS = ["profile", "appearance", "windows", "sound", "notifications", "account", "rooms", "invites", "people", "server"] as const;

async function open(page: Page, query = "") {
  await page.goto(`/tests/fixtures/next-settings.html${query}`);
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByRole("tabpanel")).toBeVisible();
}

/** Everything the page was asked to do, in order. */
async function did(page: Page): Promise<string[]> {
  return (await page.evaluate(() => document.body.dataset.did ?? "")).split("|");
}

/** When the tests that control the page's clock open it. */
const OPENED = new Date("2026-09-25T22:52:00");

const nav = (page: Page) => page.getByRole("tablist", { name: "Settings sections" });
const panel = (page: Page) => page.getByRole("tabpanel");
const said = (scope: Locator) => scope.locator(".nx-set-said");

test.describe("what's there", () => {
  test("a host sees their own sections and Hosting under the server's name, in the design's order", async ({ page }) => {
    await open(page);
    await expect(nav(page).getByRole("tab")).toHaveText(["Profile", "Appearance", "Windows", "Sound & Voice", "Notifications", "Account & App", "Rooms", "Invites", "People", "Emoji", "Server"]);
    await expect(nav(page)).toContainText("The Good Company");
    await expect(page.locator(".k-titlebar")).toHaveText("Settings");
  });

  test("a member never sees Hosting, and Servers shows only with several servers", async ({ page }) => {
    await open(page, "?member");
    await expect(nav(page).getByRole("tab")).toHaveText(["Profile", "Appearance", "Windows", "Sound & Voice", "Notifications", "Account & App"]);
    await expect(nav(page)).not.toContainText("Hosting");
    await open(page, "?member&servers");
    await expect(nav(page).getByRole("tab").last()).toHaveText("Servers");
  });

  test("with nothing to choose there, Windows isn't offered", async ({ page }) => {
    await open(page, "?nowindows");
    await expect(nav(page).getByRole("tab", { name: "Windows" })).toHaveCount(0);
  });

  test("opens on the section asked for, and a member asked for Hosting gets Profile", async ({ page }) => {
    await open(page, "?section=invites");
    await expect(panel(page)).toHaveAccessibleName("Invites");
    await open(page, "?section=invites&member");
    await expect(panel(page)).toHaveAccessibleName("Profile");
  });

  test("every section says what it's for, under at least one heading (their casing is checked in core/settings.test.ts)", async ({ page }) => {
    await open(page);
    for (const section of SECTIONS) {
      await open(page, `?section=${section}`);
      await expect(page.locator(".nx-set-intro")).not.toBeEmpty();
      const headings = await panel(page).locator("h3, legend").allTextContents();
      expect(headings.length, section).toBeGreaterThan(0);
    }
  });
});

test.describe("moving around", () => {
  test("the sidebar moves with the arrow keys and shows each section as it goes", async ({ page }) => {
    await open(page);
    await nav(page).getByRole("tab", { name: "Profile" }).focus();
    await page.keyboard.press("ArrowDown");
    await expect(panel(page)).toHaveAccessibleName("Appearance");
    await expect(nav(page).getByRole("tab", { name: "Appearance" })).toBeFocused();
    await page.keyboard.press("End");
    await expect(panel(page)).toHaveAccessibleName("Server");
    await page.keyboard.press("Home");
    await expect(panel(page)).toHaveAccessibleName("Profile");
  });

  test("a section opens at its top, not where the last one was scrolled to", async ({ page }) => {
    await open(page);
    const main = page.locator(".nx-set-main");
    await main.evaluate((node) => node.scrollTo(0, node.scrollHeight));
    expect(await main.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    await nav(page).getByRole("tab", { name: "Sound & Voice" }).click();
    expect(await main.evaluate((node) => node.scrollTop)).toBe(0);
  });
});

test.describe("profile", () => {
  test("a new display name saves, and says so", async ({ page }) => {
    await open(page);
    const save = page.getByRole("button", { name: "Save name" });
    await expect(save).toBeDisabled();
    await page.getByRole("textbox", { name: "Display name" }).fill("Matthew");
    await save.click();
    const block = page.getByRole("region", { name: "Who You Are" });
    await expect(said(block)).toHaveText("Saved");
    expect(await did(page)).toContain("name:Matthew");
  });

  test("a refused save says why in words and keeps what was typed", async ({ page }) => {
    await open(page, "?fail");
    await page.getByRole("textbox", { name: "Display name" }).fill("Matthew");
    await page.getByRole("button", { name: "Save name" }).click();
    const block = page.getByRole("region", { name: "Who You Are" });
    await expect(said(block)).toHaveText("The server is busy. Try again in a moment.");
    await expect(page.getByRole("textbox", { name: "Display name" })).toHaveValue("Matthew");
  });

  test("the status saves whole, and a line too long says so and can't be saved", async ({ page }) => {
    await open(page);
    const block = page.getByRole("region", { name: "Your Status" });
    await block.getByRole("textbox", { name: "Reading" }).fill("Piranesi");
    await block.getByRole("button", { name: "Save status" }).click();
    await expect(said(block)).toHaveText("Saved");
    const sent = (await did(page)).find((line) => line.startsWith("status:"));
    expect(JSON.parse(sent?.slice("status:".length) ?? "{}")).toMatchObject({ line: "fixing the porch light (the real one)", reading: "Piranesi", working_on: "a design for this app" });
    await block.getByRole("textbox", { name: "Status" }).fill("x".repeat(245));
    await expect(block.getByText("5 over")).toBeVisible();
    await expect(block.getByRole("textbox", { name: "Status" })).toHaveAttribute("aria-invalid", "true");
    await expect(block.getByRole("button", { name: "Save status" })).toBeDisabled();
  });

  test("when you're away it says so, and I'm back clears it", async ({ page }) => {
    await open(page, "?away");
    const block = page.getByRole("region", { name: "Your Status" });
    await expect(block).toContainText("You're away: walking the dog");
    await expect(block.getByRole("button", { name: "I'm back" })).toHaveAttribute("data-variant", "away");
    await block.getByRole("button", { name: "I'm back" }).click();
    await expect(block).not.toContainText("You're away");
    const sent = (await did(page)).find((line) => line.startsWith("status:"));
    expect(JSON.parse(sent?.slice("status:".length) ?? "{}")).toMatchObject({ away_message: null });
  });

  test("a status has no picture: nothing in Profile offers one, and a save sends none (#269)", async ({ page }) => {
    // `?picture`: an older server still hands one back.
    await open(page, "?picture");
    const block = page.getByRole("region", { name: "Your Status" });
    await expect(panel(page).locator('input[type="file"]')).toHaveCount(0);
    await expect(panel(page).getByRole("img")).toHaveCount(0);
    await expect(block.getByRole("button")).toHaveText(["Save status"]);
    await expect(block).not.toContainText(/image|picture/i);
    await block.getByRole("textbox", { name: "Reading" }).fill("Piranesi");
    await block.getByRole("button", { name: "Save status" }).click();
    await expect(said(block)).toHaveText("Saved");
    const sent = (await did(page)).find((line) => line.startsWith("status:"));
    expect(JSON.parse(sent?.slice("status:".length) ?? "{}")).toMatchObject({ reading: "Piranesi", image_id: null, image_url: null });
    expect((await did(page)).filter((line) => /^(upload|drop):/.test(line))).toEqual([]);
  });

  // Status fields with labels you choose (#270): a suggestion from the list,
  // or "Your own…", which turns the list into a box with the list's caret
  // beside it to go back. What's saved is the whole set, in order, with the
  // three old keys filled for an older server.
  test("a field's label is picked from the list or typed, and the fields save whole (#270)", async ({ page }) => {
    await open(page);
    const block = page.getByRole("region", { name: "Your Status" });
    const fields = block.getByRole("group", { name: "Fields" });
    const labels = fields.getByRole("combobox");
    await expect(labels).toHaveCount(3);
    // Your one field first, then blank rows on the suggestions left.
    expect(await labels.evaluateAll((all) => all.map((one) => (one as HTMLSelectElement).value))).toEqual(["Working on", "Listening to", "Reading"]);
    await expect(fields.getByRole("textbox", { name: "Working on", exact: true })).toHaveValue("a design for this app");
    expect(await labels.first().evaluate((one) => [...(one as HTMLSelectElement).options].map((option) => option.text))).toEqual([
      "Listening to",
      "Reading",
      "Working on",
      "Playing",
      "Watching",
      "Your own…",
    ]);

    // A suggestion: the box beside it is named by it.
    await fields.getByRole("combobox", { name: "Second field's label" }).selectOption("Playing");
    await fields.getByRole("textbox", { name: "Playing", exact: true }).fill("Outer Wilds");

    // Your own: the list becomes a box, and the focus goes into it.
    await fields.getByRole("combobox", { name: "Third field's label" }).selectOption({ label: "Your own…" });
    const own = fields.getByRole("textbox", { name: "Third field's label" });
    await expect(own).toBeFocused();
    await expect(own).toHaveAttribute("maxlength", "24");
    await page.keyboard.type("GitHub");
    await fields.getByRole("textbox", { name: "GitHub", exact: true }).fill("github.com/bendthebracket");

    await block.getByRole("button", { name: "Save status" }).click();
    await expect(said(block)).toHaveText("Saved");
    const sent = (await did(page)).find((line) => line.startsWith("status:"));
    expect(JSON.parse(sent?.slice("status:".length) ?? "{}")).toMatchObject({
      fields: [
        { label: "Working on", value: "a design for this app" },
        { label: "Playing", value: "Outer Wilds" },
        { label: "GitHub", value: "github.com/bendthebracket" },
      ],
      working_on: "a design for this app",
      reading: null,
      listening: null,
    });
    // Saved, your own label is still yours, in a box.
    await expect(fields.getByRole("textbox", { name: "Third field's label" })).toHaveValue("GitHub");
  });

  test("your own label goes back to the list with its caret, focus following, and keeps what you typed", async ({ page }) => {
    await open(page, "?fields");
    const fields = page.getByRole("region", { name: "Your Status" }).getByRole("group", { name: "Fields" });
    // Opening Profile on a label of your own doesn't take the focus.
    await expect(fields.getByRole("textbox", { name: "Second field's label" })).toHaveValue("GitHub");
    await expect(fields.getByRole("textbox", { name: "Second field's label" })).not.toBeFocused();
    const back = fields.getByRole("button", { name: "Pick a label from the list" });
    await expect(back).toHaveCount(1);
    await back.click();
    // The first suggestion no other field uses (Listening to and Playing are taken).
    const list = fields.getByRole("combobox", { name: "Second field's label" });
    await expect(list).toBeFocused();
    await expect(list).toHaveValue("Reading");
    await list.selectOption({ label: "Your own…" });
    await expect(fields.getByRole("textbox", { name: "Second field's label" })).toHaveValue("GitHub");
  });

  test("two fields with one label, or a field with no label, say why and can't be saved", async ({ page }) => {
    await open(page, "?fields");
    const block = page.getByRole("region", { name: "Your Status" });
    const fields = block.getByRole("group", { name: "Fields" });
    await fields.getByRole("combobox", { name: "Third field's label" }).selectOption("Listening to");
    await expect(said(block)).toHaveText("Two fields are labelled “Listening to”. Give each its own.");
    await expect(block.getByRole("button", { name: "Save status" })).toBeDisabled();
    await fields.getByRole("combobox", { name: "Third field's label" }).selectOption("Playing");
    await expect(block.getByRole("button", { name: "Save status" })).toBeDisabled();
    await fields.getByRole("textbox", { name: "Second field's label" }).fill("");
    await expect(said(block)).toHaveText("A field needs a label. Pick one, or type your own.");
    await expect(block.getByRole("button", { name: "Save status" })).toBeDisabled();
    await fields.getByRole("textbox", { name: "Second field's label" }).fill("Code");
    await expect(block.getByRole("button", { name: "Save status" })).toBeEnabled();
  });

  test("a new look shows in the preview first, saves whole, and resets", async ({ page }) => {
    await open(page);
    const block = page.getByRole("region", { name: "Make Yourself at Home" });
    const preview = block.locator(".nx-set-preview .k-name");
    const before = await preview.evaluate((node) => getComputedStyle(node).fontFamily);
    await block.getByRole("group", { name: "Font" }).getByRole("button", { name: "Newsreader" }).click();
    await expect.poll(() => preview.evaluate((node) => getComputedStyle(node).fontFamily)).not.toBe(before);
    await block.getByRole("button", { name: "Reset changes" }).click();
    await expect.poll(() => preview.evaluate((node) => getComputedStyle(node).fontFamily)).toBe(before);
    await block.getByRole("group", { name: "Effect" }).getByRole("button", { name: "Glow" }).click();
    await block.getByRole("button", { name: "Two, blended" }).click();
    await block.getByRole("group", { name: "To" }).getByRole("button", { name: "teal" }).click();
    await block.getByRole("button", { name: "Save your look" }).click();
    await expect(said(block)).toHaveText("Saved");
    const sent = (await did(page)).find((line) => line.startsWith("style:"));
    expect(JSON.parse(sent?.slice("style:".length) ?? "{}")).toMatchObject({ effect: "glow", fill: { kind: "gradient", to: "teal" } });
  });
});

// "Show my local time" (#604): off to start, saying why; on, it says what
// friends see, from this computer's clock; refused, it stays as it was and
// says so.
test.describe("your local time (#604)", () => {
  test.use({ timezoneId: "America/Chicago" });

  test("turns on with this computer's zone, says what friends see, and turns off again", async ({ page }) => {
    // 8:58 PM on a Friday in Chicago.
    await page.clock.install({ time: new Date("2026-10-10T01:58:30Z") });
    await open(page);
    const show = page.getByRole("switch", { name: "Show my local time" });
    await expect(show).toHaveAttribute("aria-checked", "false");
    const row = page.locator(".k-setting").filter({ has: show });
    await expect(row).toContainText("It tells friends roughly where you are, so it's off until you turn it on.");

    await show.click();
    await expect(show).toHaveAttribute("aria-checked", "true");
    expect(await did(page)).toContain("clock:America/Chicago");
    await expect(row).toContainText("Friends see “8:58 PM for Matt” on your card. It follows this computer's clock.");

    await show.click();
    await expect(show).toHaveAttribute("aria-checked", "false");
    expect(await did(page)).toContain("clock:");
  });

  test("a refused change leaves it as it was and says why", async ({ page }) => {
    await open(page, "?fail");
    const show = page.getByRole("switch", { name: "Show my local time" });
    await show.click();
    await expect(page.locator(".nx-set-note[data-tone='problem']")).toHaveText("The server is busy. Try again in a moment.");
    await expect(show).toHaveAttribute("aria-checked", "false");
    await expect(show).toBeEnabled();
    await expect(panel(page).getByRole("button", { name: "How to update" })).toHaveCount(0);
  });

  // #640: a server from before #604 answers without the zone, so it can't
  // stay on. It says why instead of flipping back without a word, and the
  // host gets the way to update it.
  test("on a server too old to keep it, it stays off and says the server needs updating", async ({ page }) => {
    await open(page, "?oldserver");
    const show = page.getByRole("switch", { name: "Show my local time" });
    const problem = page.locator(".nx-set-note[data-tone='problem']");
    await show.click();
    await expect(problem).toHaveText("This server needs updating before it can show your time.");
    await expect(show).toHaveAttribute("aria-checked", "false");
    await expect(show).toBeEnabled();
    await panel(page).getByRole("button", { name: "How to update" }).click();
    expect(await did(page)).toContain("open-update-guide");

    await open(page, "?oldserver&member");
    await show.click();
    await expect(problem).toHaveText("This server needs updating before it can show your time.");
    await expect(panel(page).getByRole("button", { name: "How to update" })).toHaveCount(0);
  });
});

test.describe("this app", () => {
  test("appearance choices take effect at once", async ({ page }) => {
    await open(page, "?section=appearance");
    await page.getByRole("combobox", { name: "Interface size" }).selectOption("150");
    await page.getByRole("switch", { name: "Use plain names and message fonts" }).click();
    expect(await did(page)).toEqual(expect.arrayContaining(["scale:150", "plain:true"]));
  });

  test("quiet hours show their times only while on, and every chime can be played", async ({ page }) => {
    await open(page, "?section=sound");
    await expect(page.getByRole("combobox", { name: "Quiet from" })).toHaveCount(0);
    await page.getByRole("switch", { name: "Quiet hours" }).click();
    await page.getByRole("combobox", { name: "Quiet from" }).selectOption({ label: "11:30 PM" });
    await page.getByRole("button", { name: "Play the knocks chime" }).click();
    const sounds = (await did(page)).filter((line) => line.startsWith("sound:"));
    expect(JSON.parse(sounds.at(-1)?.slice("sound:".length) ?? "{}")).toMatchObject({ quietHours: true, quietFrom: 23 * 60 + 30 });
    expect(await did(page)).toContain("play:knocks");
  });

  test("somebody starting to watch your screen has its own row, on until you turn it off, with its Play (#735)", async ({ page }) => {
    await open(page, "?section=sound");
    const toggle = page.getByRole("switch", { name: "Someone starts watching your screen" });
    await expect(toggle).toBeChecked();
    await expect(panel(page)).toContainText("While you share your screen, a soft note when somebody starts watching it");
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    const sounds = (await did(page)).filter((line) => line.startsWith("sound:"));
    expect(JSON.parse(sounds.at(-1)?.slice("sound:".length) ?? "{}")).toMatchObject({ categories: { watchers: false, voice: true } });
    // Play still plays it, off or not.
    await page.getByRole("button", { name: "Play the someone starts watching your screen chime" }).click();
    expect(await did(page)).toContain("play:watchers");
  });

  test("a screen share starting and stopping has its own row, on until you turn it off, with its Play (#746)", async ({ page }) => {
    await open(page, "?section=sound");
    const toggle = page.getByRole("switch", { name: "Someone starts or stops sharing a screen" });
    await expect(toggle).toBeChecked();
    await expect(panel(page)).toContainText("Two soft chords for everybody in voice when somebody starts sharing their screen, and the same stepping down when they stop");
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    const sounds = (await did(page)).filter((line) => line.startsWith("sound:"));
    expect(JSON.parse(sounds.at(-1)?.slice("sound:".length) ?? "{}")).toMatchObject({ categories: { shares: false, watchers: true } });
    // Play still plays it, off or not.
    await page.getByRole("button", { name: "Play the someone starts or stops sharing a screen chime" }).click();
    expect(await did(page)).toContain("play:shares");
  });

  test("says when quiet hours are on right now, and when every chime is off", async ({ page }) => {
    await open(page, "?section=sound");
    const line = page.getByRole("status").filter({ hasText: /Quiet hours are on|All chimes are off/ });
    await expect(line).toHaveCount(0);
    // It's 10:52 PM here, inside the usual 10 PM to 8 AM.
    await page.getByRole("switch", { name: "Quiet hours" }).click();
    await expect(line).toHaveText(/^Quiet hours are on until 8:00\sAM: no message or knock chimes\./);
    await page.getByRole("switch", { name: "Mute all notification sounds" }).click();
    await expect(line).toHaveText("All chimes are off. Play still plays a preview.");
    await page.getByRole("switch", { name: "Mute all notification sounds" }).click();
    // Quiet from 11:30 PM: not yet.
    await page.getByRole("combobox", { name: "Quiet from" }).selectOption({ label: "11:30 PM" });
    await expect(line).toHaveCount(0);
  });

  test("one sound volume, 100% until moved; letting go saves it and plays one chime at the new level (#234)", async ({ page }) => {
    await open(page, "?section=sound");
    const slider = page.getByRole("slider", { name: "Sound volume" });
    const row = page.getByRole("group", { name: "Sound volume" });
    await expect(slider).toHaveAttribute("aria-valuetext", "100%");
    await expect(row).toContainText("100%");
    await expect(row).toContainText("up to 400%");
    const saved = async () => (await did(page)).filter((line) => line.startsWith("sound:")).map((line) => (JSON.parse(line.slice("sound:".length)) as { volume: number }).volume);
    const played = async () => (await did(page)).filter((line) => line.startsWith("play:"));
    expect(await saved()).toEqual([]);

    // A drag saves every step and plays the sample once, when it's let go.
    await slider.scrollIntoViewIfNeeded();
    const box = await slider.boundingBox();
    if (!box) throw new Error("no slider");
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width * 0.25, y);
    await page.mouse.down();
    for (const share of [0.3, 0.35, 0.4, 0.45, 0.5]) await page.mouse.move(box.x + box.width * share, y);
    await expect.poll(async () => (await saved()).length).toBeGreaterThan(2);
    expect(await played()).toEqual([]);
    await page.mouse.up();
    await expect(slider).toHaveAttribute("aria-valuetext", "200%");
    await expect(row).toContainText("200%");
    expect((await saved()).at(-1)).toBe(2);
    expect(await played()).toEqual(["play:dms"]);

    // So does a key, once it's let go.
    await page.keyboard.press("ArrowRight");
    await expect(slider).toHaveAttribute("aria-valuetext", "205%");
    expect((await saved()).at(-1)).toBeCloseTo(2.05, 5);
    expect(await played()).toEqual(["play:dms", "play:dms"]);

    // At 0% it says nothing will play.
    await page.keyboard.press("Home");
    await expect(slider).toHaveAttribute("aria-valuetext", "0%");
    expect((await saved()).at(-1)).toBe(0);
    await expect(panel(page)).toContainText("Sound volume is at 0%, so nothing plays, previews included.");
  });

  test("a remembered microphone that isn't plugged in is shown and marked; outside the app it says where to pick", async ({ page }) => {
    await open(page, "?section=sound");
    await expect(page.getByRole("combobox", { name: "Microphone" }).locator("option:checked")).toHaveText("Headset (not plugged in)");
    await expect(page.getByRole("combobox", { name: "Speakers" }).locator("option:checked")).toHaveText("System default (Headphones)");
    await open(page, "?section=sound&devices=none");
    await expect(panel(page)).toContainText("Microphones and speakers are picked in the desktop app.");
  });

  test("the microphone's clean-up is three switches, all on, each saying what it does (#904, #906)", async ({ page }) => {
    await open(page, "?section=sound");
    const level = page.getByRole("switch", { name: "Even out my volume" });
    const noise = page.getByRole("switch", { name: "Remove background noise" });
    const echo = page.getByRole("switch", { name: "Remove echo" });
    await expect(level).toBeChecked();
    await expect(noise).toBeChecked();
    await expect(echo).toBeChecked();
    await expect(panel(page)).toContainText("so nobody hears themselves");
    await expect(panel(page)).toContainText("so nobody has to turn you up");
    await expect(panel(page)).toContainText("like a fan or a hum");
    const saved = async () => {
      const voice = (await did(page)).filter((line) => line.startsWith("voice:"));
      return JSON.parse(voice.at(-1)?.slice("voice:".length) ?? "{}") as Record<string, unknown>;
    };
    // Each is its own: turning one off leaves the other on.
    await level.click();
    await expect(level).not.toBeChecked();
    expect(await saved()).toMatchObject({ cleanUp: { level: false, noise: true, echo: true } });
    await noise.click();
    expect(await saved()).toMatchObject({ cleanUp: { level: false, noise: false, echo: true } });
    await level.click();
    expect(await saved()).toMatchObject({ cleanUp: { level: true, noise: false, echo: true } });
    await echo.click();
    await expect(echo).not.toBeChecked();
    expect(await saved()).toMatchObject({ cleanUp: { level: true, noise: false, echo: false } });
  });

  test("push-to-talk names its key, and the key is chosen by pressing it", async ({ page }) => {
    await open(page, "?section=sound");
    await expect(page.locator("kbd")).toHaveText("Right Ctrl");
    await page.getByRole("switch", { name: "Push to talk" }).click();
    const saved = async () => {
      const voice = (await did(page)).filter((line) => line.startsWith("voice:"));
      return JSON.parse(voice.at(-1)?.slice("voice:".length) ?? "{}") as Record<string, unknown>;
    };
    expect(await saved()).toMatchObject({ pushToTalk: true });
    await page.getByRole("button", { name: "Change" }).click();
    await expect(page.getByRole("button", { name: "Press a key…" })).toBeVisible();
    // A key that types something is refused, and it's still listening.
    await page.keyboard.press("v");
    await expect(page.getByText("That key types something.")).toBeVisible();
    await page.keyboard.press("AltRight");
    await expect(page.locator("kbd")).toHaveText("Right Alt");
    expect(await saved()).toMatchObject({ pushToTalkKey: "AltRight" });
    await expect(page.getByText("That key types something.")).toHaveCount(0);
    // Escape leaves it as it was, and doesn't close Settings.
    await page.getByRole("button", { name: "Change" }).click();
    await page.keyboard.press("Escape");
    await expect(page.locator("kbd")).toHaveText("Right Alt");
    await expect(page.getByRole("button", { name: "Change" })).toBeVisible();
  });

  test("where the talk key reaches past Linger, a mouse side button can be it; where it doesn't, only keys can (#500)", async ({ page }) => {
    await open(page, "?section=sound&reach=anywhere");
    await expect(panel(page)).toContainText("Works with a game or any other app in front");
    await page.getByRole("button", { name: "Change" }).click();
    await expect(page.getByRole("button", { name: "Press a key or button…" })).toBeVisible();
    // A left click never picks; the back side button does, and goes nowhere.
    await page.evaluate(() => window.dispatchEvent(new MouseEvent("mousedown", { button: 0, cancelable: true })));
    await expect(page.locator("kbd")).toHaveText("Right Ctrl");
    const kept = await page.evaluate(() => {
      const down = new MouseEvent("mousedown", { button: 3, cancelable: true });
      window.dispatchEvent(down);
      return down.defaultPrevented;
    });
    expect(kept).toBe(true);
    await expect(page.locator("kbd")).toHaveText("Mouse 4");
    await expect(page.getByRole("button", { name: "Change" })).toBeVisible();

    // A Linger that only hears it in its own window takes keys only.
    await open(page, "?section=sound&reach=installed");
    await expect(panel(page)).toContainText("Works while a Linger window is in front: this copy of Linger isn't installed");
    await page.getByRole("button", { name: "Change" }).click();
    await expect(page.getByRole("button", { name: "Press a key…" })).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new MouseEvent("mousedown", { button: 4, cancelable: true })));
    await page.keyboard.press("v");
    await expect(page.getByText("That key types something. Pick Ctrl, Alt, Shift or a function key.")).toBeVisible();
    await expect(page.locator("kbd")).toHaveText("Right Ctrl");
    await page.keyboard.press("Escape");
    await open(page, "?section=sound&reach=mac");
    await expect(panel(page)).toContainText("a Mac has no code for this key, so Linger can't hear it with another app in front.");

    // A Mac that hasn't allowed it yet says where to, and a side button can
    // already be picked: it reaches past Linger once allowed (#1061).
    await open(page, "?section=sound&reach=permission");
    await expect(panel(page)).toContainText(
      "Join voice with push to talk on, and Linger appears in System Settings, under Privacy & Security, Input Monitoring: turn it on there, then quit Linger and open it again.",
    );
    await expect(panel(page)).toContainText("Until then, it works while a Linger window is in front.");
    await page.getByRole("button", { name: "Change" }).click();
    await expect(page.getByRole("button", { name: "Press a key or button…" })).toBeVisible();
    await page.keyboard.press("Escape");
    // Allowed, but not earlier in this run: a copy running then may need
    // reopening.
    await open(page, "?section=sound&reach=reopen");
    await expect(panel(page)).toContainText("macOS allows it now. If the key doesn't work with a game or another app in front yet, quit Linger and open it again.");
    await page.getByRole("button", { name: "Change" }).click();
    await expect(page.getByRole("button", { name: "Press a key or button…" })).toBeVisible();
  });

  test("on Windows and on a Mac the talk key reaches past Linger; only Windows hides an administrator's keys (#500, #587)", async ({ browser }) => {
    const on = async (userAgent: string) => {
      const context = await browser.newContext({ userAgent });
      const page = await context.newPage();
      await open(page, "?section=sound&reach=anywhere");
      const words = await panel(page).innerText();
      await context.close();
      return words;
    };
    const windows = await on("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0");
    expect(windows).toContain("Works with a game or any other app in front");
    expect(windows).toContain("A game run as administrator hides its keys from Linger");
    const mac = await on("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko)");
    expect(mac).toContain("Works with a game or any other app in front");
    expect(mac).not.toContain("administrator");
  });

  test("on Hyprland, Settings gives the line that hands the talk key to Linger, ready to copy; KDE and GNOME ask themselves (#500)", async ({ page }) => {
    await open(page, "?section=sound&reach=hyprland");
    await expect(panel(page)).toContainText("add this line to your Hyprland config (on Omarchy, ~/.config/hypr/bindings.lua)");
    const line = page.locator(".nx-set-bind-line");
    await expect(line).toHaveText('hl.bind("Control_R", hl.dsp.global("linger:push-to-talk"), { non_consuming = true, ignore_mods = true })');
    // It can be selected and copied, unlike the rest of Settings.
    await line.click({ clickCount: 3 });
    expect(await page.evaluate(() => String(getSelection()))).toContain('hl.bind("Control_R"');
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => undefined);
    await page.getByRole("button", { name: "Copy", exact: true }).click();
    // Copied, or, where the browser keeps the clipboard shut, said so.
    await expect(page.getByRole("button", { name: "Copied", exact: true }).or(page.getByText("Couldn't reach the clipboard. Select the line and copy it yourself."))).toBeVisible();

    await open(page, "?section=sound&reach=hyprland-conf");
    await expect(page.locator(".nx-set-bind-line")).toHaveText("bindni = , mouse:275, global, com.linger.desktop:push-to-talk");
    await expect(panel(page)).toContainText("add this line to hyprland.conf");

    await open(page, "?section=sound&reach=desktop");
    await expect(panel(page)).toContainText("KDE and GNOME ask the first time you join voice with push to talk on");
    await expect(page.locator(".nx-set-bind-line")).toHaveCount(0);
  });

  // Voice through the server is the only way now (#306): there is nothing to switch.
  test("Sound & Voice has no switch for the old way", async ({ page }) => {
    await open(page, "?section=sound");
    await expect(page.getByRole("switch", { name: "Push to talk" })).toBeVisible();
    await expect(page.getByRole("switch", { name: /through the server|old way/i })).toHaveCount(0);
  });

  test("a person's notification rules open, change, and fold again with Escape", async ({ page }) => {
    await open(page, "?section=notifications");
    const jules = page.getByRole("button", { name: /^Jules: #general$/ });
    await jules.click();
    await page.getByRole("group", { name: "Rooms where Jules notifies you" }).getByRole("button", { name: "#listening-room" }).click();
    await expect(page.getByRole("button", { name: /^Jules: #general, #listening-room$/ })).toBeVisible();
    expect(await did(page)).toContain("rule:u-jules:r-listening:true");
    await page.getByRole("switch", { name: "Everywhere, for Jules" }).focus();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("switch", { name: "Everywhere, for Jules" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Jules:/ })).toBeFocused();
  });

  test("account: a password change needs every box, the archive downloads when ready, updates link out", async ({ page }) => {
    await open(page, "?section=account");
    const change = page.getByRole("button", { name: "Change password" });
    await expect(change).toBeDisabled();
    await page.getByLabel("Current password").fill("old-password");
    await page.getByLabel("New password", { exact: true }).fill("new-password");
    await page.getByLabel("New password again", { exact: true }).fill("new-password");
    await change.click();
    await expect(said(page.getByRole("region", { name: "Password" }))).toHaveText("Password changed");
    await page.getByRole("button", { name: "Export everything" }).click();
    // The server keeps an archive a week, and the line says until when (#504).
    await expect(panel(page)).toContainText(/Your archive is ready\. The link stops working on \w+/);
    await page.getByRole("button", { name: "Download it" }).click();
    await page.getByRole("button", { name: "What's new" }).click();
    await panel(page).getByRole("region", { name: "This Computer" }).getByRole("button", { name: "Sign out" }).click();
    expect(await did(page)).toEqual(expect.arrayContaining(["password:12:12", "export", "download:https://good-company.example/exports/archive.zip", "notes:0.4.0", "signout"]));
    await page.getByRole("button", { name: "Check again" }).click();
    await expect(panel(page)).toContainText("This is the newest version.");
    // Nothing waiting: nothing to read about or install.
    await expect(page.getByRole("button", { name: "What's new" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Restart now" })).toHaveCount(0);
  });

  // Linger updates itself (#772): Settings says how this copy updates, and
  // Restart now asks the list window, which waits while you're in voice.
  test("updates: a ready update says when it installs, and Restart now hands it to the list (#772)", async ({ page }) => {
    await open(page, "?section=account");
    const updates = page.getByRole("region", { name: "Updates" });
    await expect(updates).toContainText("Linger keeps itself up to date.");
    await expect(updates).toContainText("never restarts while you're in voice");
    await expect(updates).not.toContainText("Nothing is downloaded until you ask");
    await expect(updates).toContainText("Linger 0.4.0 is ready. It installs the next time Linger starts, or while you're away from your computer.");
    await expect(updates).toContainText("Screen sharing, and fixes for voice.");
    await updates.getByRole("button", { name: "Restart now" }).click();
    expect(await did(page)).toContain("install");
    // Answered at once (#1097); the list says where it is from there.
    await expect(updates).toContainText("Getting the update ready. Then Linger closes and opens again by itself.");
    await expect(updates.getByRole("button", { name: "Restart now" })).toBeDisabled();
  });

  test("updates: a release on its day's wait can still be had now (#772)", async ({ page }) => {
    await open(page, "?section=account&update=waiting");
    const updates = page.getByRole("region", { name: "Updates" });
    await expect(updates).toContainText("Linger 0.4.0 is out. It installs by itself a day after it came out, or now with Restart now.");
    await expect(updates.getByRole("button", { name: "Restart now" })).toBeVisible();
  });

  test("account: the new password is typed twice, Change waits until they match, and every password box has an eye (#1014)", async ({ page }) => {
    await open(page, "?section=account");
    const block = page.getByRole("region", { name: "Password" });
    const change = block.getByRole("button", { name: "Change password" });
    const next = block.getByLabel("New password", { exact: true });
    const again = block.getByLabel("New password again", { exact: true });
    await expect(block.getByLabel("Current password", { exact: true })).toHaveAttribute("autocomplete", "current-password");
    await expect(next).toHaveAttribute("autocomplete", "new-password");
    await expect(again).toHaveAttribute("autocomplete", "new-password");

    await block.getByLabel("Current password", { exact: true }).fill("old-password");
    await next.fill("new-password");
    await again.fill("new-pasword");
    await expect(again).toHaveAttribute("aria-invalid", "true");
    await expect(again).toHaveAccessibleDescription("The two passwords don't match.");
    await expect(change).toBeDisabled();
    // Enter with them apart sends nothing.
    await again.press("Enter");
    expect((await did(page)).filter((line) => line.startsWith("password:"))).toEqual([]);

    await again.fill("new-password");
    await expect(again).not.toHaveAttribute("aria-invalid", "true");
    await expect(block.getByText("The two passwords don't match.")).toHaveCount(0);
    await expect(change).toBeEnabled();

    // An eye on each box, each for its own.
    const eyes = block.getByRole("button", { name: "Show password" });
    await expect(eyes).toHaveCount(3);
    await eyes.nth(1).click();
    await expect(next).toHaveAttribute("type", "text");
    await expect(again).toHaveAttribute("type", "password");
    await expect(block.getByRole("button", { name: "Hide password" })).toHaveCount(1);

    await again.press("Enter");
    await expect(said(block)).toHaveText("Password changed");
    expect((await did(page)).filter((line) => line.startsWith("password:"))).toEqual(["password:12:12"]);
    // Changed, every box is empty again, the second with nothing to say, and
    // the one shown in letters is back to dots: the next password typed there
    // isn't in plain sight.
    await expect(next).toHaveValue("");
    await expect(again).toHaveValue("");
    await expect(again).not.toHaveAttribute("aria-invalid", "true");
    await expect(next).toHaveAttribute("type", "password");
    await expect(block.getByRole("button", { name: "Hide password" })).toHaveCount(0);
  });

  test("updates: a copy that needs a password waits for Update (#772)", async ({ page }) => {
    await open(page, "?section=account&update=password");
    const updates = page.getByRole("region", { name: "Updates" });
    await expect(updates).toContainText("Installing it asks for your computer's password");
    await expect(updates).toContainText("Linger 0.4.0 is out. Updating asks for your computer's password, so it waits for you to press Update.");
    await expect(updates.getByRole("button", { name: "Restart now" })).toHaveCount(0);
    await updates.getByRole("button", { name: "Update", exact: true }).click();
    expect(await did(page)).toContain("install");
  });

  test("updates: an Arch copy is told it's out, in words true on any Arch system, with nothing to install (#772)", async ({ page }) => {
    await open(page, "?section=account&update=arch");
    const updates = page.getByRole("region", { name: "Updates" });
    await expect(updates).toContainText("Your system installed this copy of Linger, and updates it along with everything else.");
    await expect(updates).toContainText("Linger 0.4.0 is out. It comes with your next system update (sudo pacman -Syu).");
    await expect(updates).not.toContainText("Omarchy");
    await expect(updates.getByRole("button", { name: "What's new" })).toBeVisible();
    await expect(updates.getByRole("button", { name: /^(Restart now|Update)$/ })).toHaveCount(0);
  });

  // App Review wants the privacy policy and a way to get in touch inside the app (#779).
  test("This Computer opens the privacy page and where to report a problem, in the browser (#779)", async ({ page }) => {
    await open(page, "?section=account");
    const block = page.getByRole("region", { name: "This Computer" });
    await block.getByRole("button", { name: "Privacy", exact: true }).click();
    await block.getByRole("button", { name: "Report a problem", exact: true }).click();
    expect((await did(page)).filter((line) => line.startsWith("open "))).toEqual([
      "open https://linger.im/privacy",
      "open https://github.com/itsMattGuenther/Linger/issues/new/choose",
    ]);
  });

  test("deleting your account asks first, takes your password, and offers a copy (#650)", async ({ page }) => {
    await open(page, "?section=account&member");
    const block = page.getByRole("region", { name: "Delete Your Account" });
    await expect(block).toContainText("Deletes your account on The Good Company for good");
    // One button until it's asked for.
    await expect(block.getByLabel("Your password", { exact: true })).toHaveCount(0);
    await block.getByRole("button", { name: "Delete my account on The Good Company…" }).click();

    // Off, what you wrote stays, and says so; ticked, it says what goes.
    await expect(block).toContainText("what you wrote stays where it is, and shows as “Deleted account”");
    await expect(block).toContainText("Your DM with yourself is deleted either way.");
    await block.getByRole("checkbox", { name: "Also delete everything I wrote" }).check();
    await expect(block).toContainText("Your messages and the files on them go");

    // A copy first, from the same archive as Take Everything with You.
    await block.getByRole("button", { name: "Download your copy first" }).click();
    await block.getByRole("button", { name: "Download your copy", exact: true }).click();

    const go = block.getByRole("button", { name: "Delete my account", exact: true });
    await expect(go).toBeDisabled();
    await expect(block.getByLabel("Your password", { exact: true })).toHaveAttribute("autocomplete", "current-password");
    await expect(block.getByRole("button", { name: "Show password" })).toBeVisible();
    await block.getByLabel("Your password", { exact: true }).fill("my password");
    await go.click();
    await expect.poll(() => did(page)).toEqual(
      expect.arrayContaining(["export", "download:https://good-company.example/exports/archive.zip", "delete-account:11:true"]),
    );
  });

  test("a wrong password says so, and keeping your account closes it again (#650)", async ({ page }) => {
    await open(page, "?section=account&member&fail");
    const block = page.getByRole("region", { name: "Delete Your Account" });
    await block.getByRole("button", { name: /^Delete my account on/ }).click();
    await block.getByLabel("Your password", { exact: true }).fill("not it");
    // Shown in letters, it goes back to dots when it's sent (#1014), so the
    // next try isn't in plain sight.
    await block.getByRole("button", { name: "Show password" }).click();
    await expect(block.getByLabel("Your password", { exact: true })).toHaveAttribute("type", "text");
    await block.getByLabel("Your password", { exact: true }).press("Enter");
    await expect(block.getByText("That password doesn't match.")).toBeVisible();
    expect(await did(page)).toContain("delete-account:6:false");
    await expect(block.getByLabel("Your password", { exact: true })).toHaveAttribute("type", "password");
    await block.getByRole("button", { name: "Keep my account" }).click();
    await expect(block.getByLabel("Your password", { exact: true })).toHaveCount(0);
  });

  test("the host is told why their account can't be deleted, and an old server needs an update (#650)", async ({ page }) => {
    await open(page, "?section=account");
    const block = page.getByRole("region", { name: "Delete Your Account" });
    await expect(block).toContainText("You're the host, so your account on The Good Company can't be deleted");
    await expect(block.getByRole("button")).toHaveCount(0);

    await open(page, "?section=account&member&oldserver");
    await expect(page.getByRole("region", { name: "Delete Your Account" })).toContainText("needs an update before an account can be deleted");
  });

  test("an archive asked for too soon says when to come back", async ({ page }) => {
    await open(page, "?section=account&fail");
    await page.getByRole("button", { name: "Export everything" }).click();
    await expect(panel(page)).toContainText("You can ask again in about 50 minutes.");
  });

  test("servers move in your order, each signs out on its own, and another can be added", async ({ page }) => {
    await open(page, "?section=servers&servers");
    const names = () => page.locator(".nx-set-server-name").allTextContents();
    expect(await names()).toEqual(["The Good Company", "Night Shift", "Raid Night"]);
    await expect(page.getByRole("button", { name: "Move The Good Company up" })).toBeDisabled();
    await page.getByRole("button", { name: "Move Night Shift up" }).click();
    await expect.poll(names).toEqual(["Night Shift", "The Good Company", "Raid Night"]);
    await page.getByRole("button", { name: "Sign out of Raid Night" }).click();
    await page.getByRole("button", { name: "Add a server" }).click();
    expect(await did(page)).toEqual(expect.arrayContaining(["move-server:https://night-shift.example:8443:-1", "signout:https://192.168.1.20:8420", "add-server"]));
    await expect(page.getByRole("button", { name: "Sign out of everything" })).toHaveCount(0);
  });

  test("Account & App says where to sign in elsewhere, and copies the address (#1059)", async ({ page }) => {
    await open(page, "?section=account&member");
    const elsewhere = panel(page).getByRole("region", { name: "Add Another Device" });
    await expect(elsewhere).toContainText("Or sign in there with your password: good-company.example as @matt");
    // It sits right under the password, where signing in is.
    await expect(panel(page).locator(".nx-set-heading")).toHaveText(["Password", "Add Another Device", "Where You're Signed In", "Take Everything with You", "Updates", "This Computer", "Delete Your Account"]);
    // An address that works anywhere says nothing more.
    await expect(elsewhere.locator(".nx-set-note")).toHaveCount(0);
    await elsewhere.getByRole("button", { name: "Copy address" }).click();
    await expect(elsewhere.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await did(page)).toContain("copy-address:good-company.example");
  });

  test("Account & App says where you're signed in, and signs one place out (#1085)", async ({ page }) => {
    await open(page, "?section=account&member");
    const block = panel(page).getByRole("region", { name: "Where You're Signed In" });
    const rows = block.getByRole("group");
    // This computer first, and no Sign out on it: the ordinary one is under This Computer.
    await expect(rows).toHaveText([
      "This computerWindows, since July 13",
      "iPhoneLast used yesterday, signed in on July 13Sign out",
      "Windows computerLast used on Wednesday, signed in on August 16Sign out",
      "Windows computerLast used on August 31, signed in on July 17Sign out",
      "Another deviceLast used on August 29, signed in on August 28Sign out",
    ]);
    await expect(rows.first().getByRole("button")).toHaveCount(0);

    await rows.nth(1).getByRole("button", { name: "Sign out" }).click();
    await expect(block.getByRole("group", { name: "iPhone" })).toHaveCount(0);
    await expect(rows).toHaveCount(4);
    expect((await did(page)).filter((line) => line.startsWith("end-sign-in"))).toEqual(["end-sign-in:s-phone"]);
    await expect(block.locator(".nx-set-note")).toHaveCount(0);
  });

  test("a sign-in that couldn't be signed out stays, and says why (#1085)", async ({ page }) => {
    await open(page, "?section=account&member&fail");
    const block = panel(page).getByRole("region", { name: "Where You're Signed In" });
    await block.getByRole("group", { name: "iPhone" }).getByRole("button", { name: "Sign out" }).click();
    await expect(block.locator(".nx-set-note")).toHaveText("Couldn't reach the server.");
    await expect(block.getByRole("group", { name: "iPhone" }).getByRole("button", { name: "Sign out" })).toBeEnabled();
    await expect(block.getByRole("group")).toHaveCount(5);
  });

  test("a server from before it could say where you're signed in needs an update (#1085)", async ({ page }) => {
    await open(page, "?section=account&member&oldserver");
    const block = panel(page).getByRole("region", { name: "Where You're Signed In" });
    await expect(block).toContainText("The Good Company needs an update before it can say where you're signed in. Ask its host to update it.");
    await expect(block.getByRole("group")).toHaveCount(0);
  });

  test("a clipboard that says no is said, and the address can be selected instead (#1059)", async ({ page }) => {
    await open(page, "?section=account&member&fail");
    const elsewhere = panel(page).getByRole("region", { name: "Add Another Device" });
    await elsewhere.getByRole("button", { name: "Copy address" }).click();
    await expect(elsewhere).toContainText("Couldn't reach the clipboard. Select the address and copy it yourself.");
    await expect(elsewhere.getByRole("button", { name: "Copy address" })).toBeVisible();
    const selectable = await elsewhere.locator(".nx-set-address").first().evaluate((node) => getComputedStyle(node).userSelect);
    expect(selectable).toBe("text");
  });

  test("with several servers, Account & App follows the server picked, and each card says where to sign in elsewhere (#1059)", async ({ page }) => {
    await open(page, "?section=account&servers");
    const elsewhere = panel(page).getByRole("region", { name: "Add Another Device" });
    await expect(elsewhere).toContainText("with your password: good-company.example as @matt");
    await page.getByRole("combobox", { name: "Server" }).selectOption({ label: "Night Shift" });
    await expect(elsewhere).toContainText("with your password: night-shift.example:8443 as @matt");

    await open(page, "?section=servers&servers&unreached");
    const cards = page.getByRole("list", { name: "Your servers, in order" }).getByRole("listitem");
    await expect(cards).toHaveCount(4);
    await expect(cards.nth(0)).toContainText("Sign in elsewhere with good-company.example as @matt");
    await expect(cards.nth(1)).toContainText("Sign in elsewhere with night-shift.example:8443 as @matt");
    // A home network address says where it works.
    await expect(cards.nth(2)).toContainText("Sign in elsewhere with 192.168.1.20:8420 as @matt");
    await expect(cards.nth(2)).toContainText("That's a home network address. It works on the same Wi-Fi, not away from home.");
    await expect(cards.nth(0).locator(".nx-set-note")).toHaveCount(0);
    await cards.nth(1).getByRole("button", { name: "Copy address" }).click();
    await expect(cards.nth(1).getByRole("button", { name: "Copied" })).toBeVisible();
    // Each card's button is its own.
    await expect(cards.nth(0).getByRole("button", { name: "Copy address" })).toBeVisible();

    // One Linger can't reach has only its address, which its name already is,
    // to copy, and where that address works.
    const gone = cards.nth(3);
    await expect(gone).toContainText("Can't reach it yet. Linger keeps trying.");
    await expect(gone).toContainText("That's a home network address. It works on the same Wi-Fi, not away from home.");
    await expect(gone).not.toContainText("Sign in elsewhere");
    await gone.getByRole("button", { name: "Copy address" }).click();
    await expect(gone.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await did(page)).toEqual(expect.arrayContaining(["copy-address:night-shift.example:8443", "copy-address:linger-box.lan:8420"]));
  });

  test("on a server Linger can't reach, a clipboard that says no gives the address to select (#1059)", async ({ page }) => {
    await open(page, "?section=servers&servers&unreached&fail");
    const gone = page.getByRole("list", { name: "Your servers, in order" }).getByRole("listitem").nth(3);
    await gone.getByRole("button", { name: "Copy address" }).click();
    await expect(gone).toContainText("Couldn't reach the clipboard. Select the address and copy it yourself: linger-box.lan:8420");
    const address = gone.locator(".nx-set-note .nx-set-address");
    await expect(address).toHaveText("linger-box.lan:8420");
    expect(await address.evaluate((node) => getComputedStyle(node).userSelect)).toBe("text");
  });
});

test.describe("hosting", () => {
  test("a room is made, edited in place, and Escape backs out of an edit to its button", async ({ page }) => {
    await open(page, "?section=rooms");
    await page.getByRole("textbox", { name: "Name" }).fill("Front Porch");
    await page.getByRole("button", { name: "Make the room" }).click();
    const rooms = page.getByRole("list", { name: "Rooms" }).locator(":scope > li");
    await expect(rooms).toHaveCount(4);
    await expect(rooms.last()).toContainText("Front Porch");
    expect(await did(page)).toContain("create:front-porch:Front Porch:");
    await rooms.first().getByRole("button", { name: "Edit" }).click();
    await expect(page.getByRole("group", { name: "Editing #general" }).getByRole("textbox", { name: "Name" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("group", { name: "Editing #general" })).toHaveCount(0);
    await expect(rooms.first().getByRole("button", { name: "Edit" })).toBeFocused();
    await rooms.first().getByRole("button", { name: "Edit" }).click();
    await page.getByRole("group", { name: "Editing #general" }).getByRole("textbox", { name: "Topic" }).fill("Pull up a chair.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(rooms.first()).toContainText("Pull up a chair.");
  });

  test("a room's reactions are turned off and on beside its topic, and go only when switched (#485)", async ({ page }) => {
    await open(page, "?section=rooms");
    const rooms = page.getByRole("list", { name: "Rooms" }).locator(":scope > li");
    const editing = page.getByRole("group", { name: "Editing #general" });
    await rooms.first().getByRole("button", { name: "Edit" }).click();
    const reactions = editing.getByRole("switch", { name: "Reactions" });
    await expect(reactions).toBeChecked();
    await expect(editing).toContainText("Nothing is deleted: turn them back on and they're all there.");
    await editing.getByRole("textbox", { name: "Topic" }).fill("Raid talk.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(editing).toHaveCount(0);
    // Untouched, it isn't sent.
    expect((await did(page)).filter((line) => line.startsWith("update:r-general"))).toEqual(["update:r-general:general:Raid talk."]);

    await rooms.first().getByRole("button", { name: "Edit" }).click();
    await reactions.click();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(editing).toHaveCount(0);
    expect(await did(page)).toContain("update:r-general:general:Raid talk.:reactions_off=true");
    // It opens again as it was left.
    await rooms.first().getByRole("button", { name: "Edit" }).click();
    await expect(reactions).not.toBeChecked();
  });

  test("a room's message of the day is set beside its topic, and goes only when it changed (#464)", async ({ page }) => {
    await open(page, "?section=rooms");
    const rooms = page.getByRole("list", { name: "Rooms" }).locator(":scope > li");
    const editing = page.getByRole("group", { name: "Editing #general" });
    await rooms.first().getByRole("button", { name: "Edit" }).click();
    await editing.getByRole("textbox", { name: "Topic" }).fill("Raid talk.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(editing).toHaveCount(0);
    // Untouched, it isn't sent: setting one puts a line in the room.
    expect((await did(page)).filter((line) => line.startsWith("update:r-general"))).toEqual(["update:r-general:general:Raid talk."]);

    await rooms.first().getByRole("button", { name: "Edit" }).click();
    await expect(editing.getByRole("textbox", { name: "Message of the day" })).toHaveAttribute("maxlength", "300");
    await editing.getByRole("textbox", { name: "Message of the day" }).fill("  Raid Friday at 8.  ");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(editing).toHaveCount(0);
    expect(await did(page)).toContain("update:r-general:general:Raid talk.:motd=Raid Friday at 8.");

    // It's there when the room is edited again, and emptied it clears.
    await rooms.first().getByRole("button", { name: "Edit" }).click();
    await expect(editing.getByRole("textbox", { name: "Message of the day" })).toHaveValue("Raid Friday at 8.");
    await editing.getByRole("textbox", { name: "Message of the day" }).fill("");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    expect(await did(page)).toContain("update:r-general:general:Raid talk.:motd=");
  });

  test("a new room's name comes first, and its slug follows the name until it's typed in (#221)", async ({ page }) => {
    await open(page, "?section=rooms");
    const block = page.getByRole("region", { name: "New Room" });
    const name = block.getByRole("textbox", { name: "Name" });
    const slug = block.getByRole("textbox", { name: "Slug" });
    const make = block.getByRole("button", { name: "Make the room" });
    await expect(block.locator(".k-field-label")).toHaveText(["Name", "Slug", "Topic"]);
    // Typing the name fills the slug in, a letter at a time.
    await name.pressSequentially("Café & Clips 📸");
    await expect(slug).toHaveValue("cafe-clips");
    // A slug typed in stays put while the name changes.
    await slug.fill("clips");
    await name.fill("Screenshots and Clips");
    await expect(slug).toHaveValue("clips");
    // Emptied, it follows the name again, and shows what it will be.
    await slug.fill("");
    await expect(slug).toHaveAttribute("placeholder", "screenshots-and-clips");
    await name.fill("Screenshots and Clips!");
    await expect(slug).toHaveValue("screenshots-and-clips");
    // Emptied and left, it fills in from the name.
    await slug.fill("");
    await name.focus();
    await expect(slug).toHaveValue("screenshots-and-clips");
    // A name with nothing a slug can use leaves it empty, says what it needs, and makes nothing.
    await name.fill("🎮🎮");
    await expect(slug).toHaveValue("");
    await expect(slug).not.toHaveAttribute("placeholder");
    await expect(block.getByText("Needs a–z or 0–9. Type a slug here.")).toBeVisible();
    await expect(slug).toHaveAccessibleDescription("Needs a–z or 0–9. Type a slug here.");
    await expect(make).toBeDisabled();
    await slug.fill("games");
    await expect(block.getByText("What people type after the #.")).toBeVisible();
    await make.click();
    await expect(said(block)).toHaveText("Made");
    expect(await did(page)).toContain("create:games:🎮🎮:");
    // Made, the form starts over, and follows again.
    await expect(name).toHaveValue("");
    await expect(slug).toHaveValue("");
    await name.fill("Weekend Walk");
    await expect(slug).toHaveValue("weekend-walk");
  });

  test("a slug the server refuses keeps what was typed, with the server's words", async ({ page }) => {
    await open(page, "?section=rooms&fail");
    const block = page.getByRole("region", { name: "New Room" });
    await block.getByRole("textbox", { name: "Name" }).fill("Porch");
    await block.getByRole("textbox", { name: "Name" }).press("Enter");
    await expect(said(block)).toHaveText("A room called #porch already exists.");
    await expect(block.getByRole("textbox", { name: "Name" })).toHaveValue("Porch");
    await expect(block.getByRole("textbox", { name: "Slug" })).toHaveValue("porch");
  });

  test("archiving asks first, starting on Keep it, and Escape keeps it", async ({ page }) => {
    await open(page, "?section=rooms");
    const rooms = page.getByRole("list", { name: "Rooms" }).locator(":scope > li");
    await rooms.nth(1).getByRole("button", { name: "Archive" }).click();
    await expect(page.getByRole("button", { name: "Keep it" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(rooms.nth(1).getByRole("button", { name: "Archive" })).toBeFocused();
    await rooms.nth(1).getByRole("button", { name: "Archive" }).click();
    await page.getByRole("button", { name: "Yes, archive" }).click();
    await expect(rooms).toHaveCount(2);
    expect(await did(page)).toContain("archive:r-listening");
  });

  test("rooms move up and down, and the ends can't move further", async ({ page }) => {
    await open(page, "?section=rooms");
    await expect(page.getByRole("button", { name: "Move #general up" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Move #weekend-plans down" })).toBeDisabled();
    await page.getByRole("button", { name: "Move #general down" }).click();
    await expect(page.getByRole("list", { name: "Rooms" }).locator(":scope > li").first()).toContainText("listening-room");
  });

  test("a new invite link is made and copied, and a revoked one says so and offers nothing", async ({ page }) => {
    await open(page, "?section=invites");
    await page.getByRole("button", { name: "Five people" }).click();
    await page.getByRole("button", { name: "Never" }).click();
    await page.getByRole("button", { name: "Make a link" }).click();
    await expect(said(page.getByRole("region", { name: "New Invite" }))).toHaveText("Made, and copied");
    expect(await did(page)).toContain("invite:5:never");
    const links = page.getByRole("list", { name: "Invite links" }).locator(":scope > li");
    await expect(links.first()).toContainText("NEW3-CODE");
    await expect(links.first().getByRole("button", { name: "Copied" })).toBeVisible();
    await links.nth(1).getByRole("button", { name: "Revoke" }).click();
    await expect(links.nth(1)).toContainText("revoked");
    await expect(links.nth(1).getByRole("button")).toHaveCount(0);
  });

  test("an invite for Anyone asks for no limit (#246)", async ({ page }) => {
    await open(page, "?section=invites");
    await page.getByRole("button", { name: "Anyone" }).click();
    await page.getByRole("button", { name: "Never" }).click();
    await page.getByRole("button", { name: "Make a link" }).click();
    await expect(said(page.getByRole("region", { name: "New Invite" }))).toHaveText("Made, and copied");
    expect(await did(page)).toContain("invite:any:never");
    const links = page.getByRole("list", { name: "Invite links" }).locator(":scope > li");
    await expect(links.first()).toContainText("for any number of people");
  });

  test("removing someone asks first, names them, and they can be let back in", async ({ page }) => {
    await open(page, "?section=people");
    const members = page.getByRole("list", { name: "Members" }).locator(":scope > li");
    await expect(members.first()).toContainText("You, the host");
    await members.filter({ hasText: "Callie" }).getByRole("button", { name: "Remove from the server" }).click();
    await expect(page.getByRole("group", { name: /^Remove Callie from this server\?/ })).toBeVisible();
    await page.getByRole("button", { name: "Yes, remove" }).click();
    await expect(members.filter({ hasText: "Callie" })).toHaveCount(0);
    const removed = page.getByRole("list", { name: "Removed" }).locator(":scope > li");
    await expect(removed.filter({ hasText: "Callie" })).toHaveCount(1);
    await removed.filter({ hasText: "Rory" }).getByRole("button", { name: "Let them back in" }).click();
    await expect(members.filter({ hasText: "Rory" })).toHaveCount(1);
  });

  test("a server from before the DM with yourself isn't said to delete one (#1129)", async ({ page }) => {
    await open(page, "?section=account&member&noselfdm");
    const block = page.getByRole("region", { name: "Delete Your Account" });
    await block.getByRole("button", { name: "Delete my account on The Good Company…" }).click();
    await expect(block).toContainText("shows as “Deleted account”.");
    await expect(block).not.toContainText("DM with yourself");

    await open(page, "?section=people&noselfdm");
    const rory = page.getByRole("list", { name: "Removed" }).locator(":scope > li").filter({ hasText: "Rory" });
    await rory.getByRole("button", { name: "Delete account" }).click();
    await expect(rory).toContainText("What they wrote stays, as “Deleted account”.");
    await expect(rory).not.toContainText("with themselves");
  });

  test("the host can delete a removed person's account, asking first, with the box (#650)", async ({ page }) => {
    await open(page, "?section=people");
    const removed = page.getByRole("list", { name: "Removed" }).locator(":scope > li");
    const rory = removed.filter({ hasText: "Rory" });
    await rory.getByRole("button", { name: "Delete account" }).click();
    const question = page.getByRole("group", { name: /^Delete Rory's account for good\?/ });
    await expect(question).toContainText("What they wrote stays, as “Deleted account”. Any DM they had with themselves is deleted either way.");
    await rory.getByRole("checkbox", { name: "Also delete everything they wrote" }).check();
    await expect(question).toContainText("Their messages, files, reactions and votes in open polls go too.");
    // Escape is "no", and focus goes back to the button.
    await page.keyboard.press("Escape");
    await expect(question).toHaveCount(0);
    await expect(rory.getByRole("button", { name: "Delete account" })).toBeFocused();

    await rory.getByRole("button", { name: "Delete account" }).click();
    await page.getByRole("button", { name: "Yes, delete it" }).click();
    await expect(rory).toHaveCount(0);
    expect(await did(page)).toContain("delete-account-of:u-rory:false");
  });

  test("a sign-in link asks first, then shows the link, copied, and how long it works (#581)", async ({ page }) => {
    // The host's view. Only the host gets the block: next-settings-window.spec.ts
    // checks that a co-host doesn't.
    await open(page, "?section=people");
    const block = page.getByRole("region", { name: "Sign-in Links" });
    const who = block.getByRole("combobox", { name: "For" });
    const make = block.getByRole("button", { name: "Make a sign-in link" });
    await expect(make).toBeDisabled();
    // Never for yourself or the host: neither is offered.
    const offered = await who.locator("option").allTextContents();
    expect(offered[0]).toBe("Choose somebody");
    expect(offered).toContain("Callie (@callie)");
    expect(offered.some((label) => label.includes("@matt"))).toBe(false);
    await who.selectOption({ label: "Callie (@callie)" });
    await make.click();
    await expect(page.getByRole("group", { name: /^Make a sign-in link for Callie\?/ })).toBeVisible();
    await page.getByRole("button", { name: "Make and copy" }).click();
    const made = block.locator("[data-sign-in-link]");
    await expect(made).toContainText("/sign-in/k7q2xw3mfz9ab4cd5ef6gh7ij2");
    await expect(made).toContainText(/Copied\. Send it to Callie yourself\. It works once, and runs out tomorrow at .+\. Making another cancels this one\./);
    await expect(made.getByRole("button", { name: "Copied" })).toBeVisible();
    const callie = await who.inputValue();
    expect(await did(page)).toContain(`sign-in-link:${callie}`);
  });

  test("your account says when somebody made you a sign-in link (#581)", async ({ page }) => {
    await open(page, "?section=account&signinlink");
    await expect(page.getByRole("region", { name: "Password" })).toContainText("Matt made you a sign-in link yesterday. It was used yesterday to set a new password.");
  });

  test("the server's name and accent save together; no accent is a choice too", async ({ page }) => {
    await open(page, "?section=server");
    const save = page.getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeDisabled();
    await page.getByRole("group", { name: "Accent color" }).getByRole("button", { name: "teal" }).click();
    await expect(page.locator(".nx-set-accent-name")).toHaveText("teal");
    await save.click();
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "No accent" }).click();
    await page.getByRole("textbox", { name: "Server name" }).fill("The Good Co.");
    await save.click();
    await expect.poll(() => did(page)).toEqual(expect.arrayContaining(["server:The Good Company:teal", "server:The Good Co.:none"]));
  });

  test("says which version the server runs, and when it's behind, how to update (#314)", async ({ page }) => {
    const version = page.getByRole("region", { name: "Version" });
    await open(page, "?section=server");
    await expect(version).toContainText("This server runs Linger 0.4.4, the newest.");
    await expect(version.getByRole("button")).toHaveCount(0);

    await open(page, "?section=server&server=behind");
    await expect(version).toContainText("This server runs Linger 0.4.3, and 0.4.4 is out.");
    await version.getByRole("button", { name: "How to update" }).click();
    await version.getByRole("button", { name: "What's new" }).click();
    await expect.poll(() => did(page)).toEqual(expect.arrayContaining(["host-guide", "notes:0.4.4"]));

    await open(page, "?section=server&server=looking");
    await expect(version).toContainText("Asking the server which version it runs…");
    await open(page, "?section=server&server=unknown");
    await expect(version).toContainText("Couldn't ask the server which version it runs.");
    await expect(version.getByRole("button")).toHaveCount(0);
  });

  test("tells the host when the server last backed itself up, and says plainly when the machine needs them (#582)", async ({ page }) => {
    const backups = page.getByRole("region", { name: "Backups" });
    const disk = page.getByRole("region", { name: "Disk Space" });
    await open(page, "?section=server&backups=ok");
    await expect(backups).toContainText("They're on the same disk, so they won't survive it dying");
    await expect(backups.locator(".nx-set-note")).toHaveText(/^The last copy was made at 3:12\sAM\.$/);
    await expect(disk).toHaveCount(0);
    await backups.getByRole("button", { name: "How to back up" }).click();
    await expect.poll(() => did(page)).toContain("backup-guide");

    await open(page, "?section=server&backups=full");
    await expect(backups.locator(".nx-set-note")).toContainText("none has worked since. The server's log says why.");
    await expect(disk).toContainText("less than a tenth free");
    await expect(disk).toContainText("LINGER_POOL_BYTES");

    await open(page, "?section=server&backups=off");
    await expect(backups.locator(".nx-set-note")).toContainText("LINGER_BACKUPS=off");

    // A server from before, or a co-host's view: nothing about the machine.
    await open(page, "?section=server");
    await expect(backups).toHaveCount(0);
  });

  test("says the copies also go to the host's bucket, and when none has got there for days (#614)", async ({ page }) => {
    const backups = page.getByRole("region", { name: "Backups" });
    const notes = backups.locator(".nx-set-note");
    await open(page, "?section=server&backups=bucket");
    await expect(backups).toContainText("and sends them to your bucket too");
    await expect(backups).not.toContainText("won't survive it dying");
    await expect(notes).toHaveCount(2);
    await expect(notes.nth(1)).toHaveText(/^Each copy also goes to the bucket good-company-backups\. The newest got there at 3:14\sAM\.$/);

    await open(page, "?section=server&backups=bucket-late");
    await expect(notes.nth(0)).toHaveText(/^The last copy was made at 3:12\sAM\.$/);
    await expect(notes.nth(1)).toContainText("and none has since. The server's log says why.");

    // Without a bucket there's one line, as before.
    await open(page, "?section=server&backups=ok");
    await expect(notes).toHaveCount(1);
  });

  test("a save that lands while you're choosing again doesn't undo your new choice", async ({ page }) => {
    // Installed alone, the page's clock still runs, and the fixture's save
    // lands 120 ms after it starts: one WebKit run in 25 chose again just
    // as it did (#367). Paused, it lands only when the test says.
    await page.clock.install({ time: OPENED });
    await open(page, "?section=server");
    await page.clock.pauseAt(new Date(OPENED.getTime() + 60_000));
    await page.getByRole("group", { name: "Accent color" }).getByRole("button", { name: "teal" }).click();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    // Still saving: you change your mind.
    await page.getByRole("button", { name: "No accent" }).click();
    await expect(page.locator(".nx-set-accent-name")).toHaveText("No accent");
    // The first save lands.
    await page.clock.fastForward(500);
    await expect(page.locator(".nx-set-accent-name")).toHaveText("No accent");
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  });

  test("a choice made the moment a save lands isn't undone by it (#367)", async ({ page }) => {
    await page.clock.install({ time: OPENED });
    await open(page, "?section=server");
    await page.clock.pauseAt(new Date(OPENED.getTime() + 60_000));
    await page.getByRole("group", { name: "Accent color" }).getByRole("button", { name: "teal" }).click();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    // The instant the save shows as saved, before anything else on the page
    // runs, you choose again. The form followed the saved color a moment
    // later, on what it had known before your click, and put teal back.
    await page.evaluate(() => {
      const line = document.querySelector("[aria-label='Accent color']")?.closest("section")?.querySelector(".nx-set-said");
      if (!line) throw new Error("no save line under the accent");
      new MutationObserver((_, watch) => {
        if (line.getAttribute("data-kind") !== "saved") return;
        watch.disconnect();
        [...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === "No accent")?.click();
      }).observe(line, { attributes: true });
    });
    await page.clock.runFor(200);
    // Only the save landing clicks No accent, so seeing it proves the order.
    await expect(page.locator(".nx-set-accent-name")).toHaveText("No accent");
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  });
});

/** Controls not 24, 32 or 40px tall, anywhere in the window. */
async function misSized(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll("[data-kit-control]")].flatMap((node) => {
      const box = node.getBoundingClientRect();
      if (box.width === 0) return [];
      return [24, 32, 40].includes(Math.round(box.height * 100) / 100) ? [] : [`${node.textContent?.trim() || node.getAttribute("aria-label")}: ${box.height}`];
    }),
  );
}

/** Text cut off without an ellipsis, or running past the window (kit.spec's rule, over Settings). */
async function clipped(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const main = document.querySelector(".nx-set");
    if (!main) return ["no window"];
    const width = document.documentElement.clientWidth;
    for (const el of main.querySelectorAll("*")) {
      if (!(el instanceof HTMLElement) || el instanceof HTMLInputElement || el instanceof HTMLSelectElement) continue;
      const style = getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none") continue;
      const box = el.getBoundingClientRect();
      if (box.width <= 1 && box.height <= 1) continue;
      if (box.right > width + 1) out.push(`"${el.textContent?.trim().slice(0, 40)}" runs past the window's edge`);
      const ownText = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());
      if (!ownText) continue;
      const ellipsizes = !/flex|grid/.test(style.display) && style.textOverflow === "ellipsis" && style.whiteSpace === "nowrap";
      if (el.scrollWidth > el.clientWidth + 1 && style.display !== "inline" && !ellipsizes) {
        out.push(`"${el.textContent?.trim().slice(0, 40)}" overflows its box without an ellipsis`);
      }
    }
    return out;
  });
}

for (const [width, height] of [
  [720, 640],
  [560, 480],
] as const) {
  test.describe(`built on the system, at ${width} by ${height}`, () => {
    test.use({ viewport: { width, height } });

    test("every control is 24, 32 or 40px tall, and nothing is cut off or runs past the edge", async ({ page }) => {
      // Long by design: it opens every section, about thirty pages, which
      // takes about 16 seconds on CI of the usual 30 (#328).
      test.slow();
      for (const query of ["", "&long", "&servers", "&away"]) {
        for (const section of [...SECTIONS, "servers"]) {
          if (section === "servers" && query !== "&servers") continue;
          await open(page, `?section=${section}${query}`);
          expect(await misSized(page), `${section}${query}`).toEqual([]);
          expect(await clipped(page), `${section}${query}`).toEqual([]);
          expect(await page.locator(".nx-set-main").evaluate((node) => node.scrollWidth <= node.clientWidth + 1), `${section}${query}`).toBe(true);
        }
      }
    });

    test("the microphone test fits at each of its moments, and nothing is cut off (#907)", async ({ page }) => {
      for (const moment of ["opening", "listening", "playing", "nothing", "stoodin", "refused"]) {
        await open(page, `?section=sound&mictest=${moment}`);
        await expect(page.locator(".nx-set-mictest")).toBeVisible();
        expect(await misSized(page), moment).toEqual([]);
        expect(await clipped(page), moment).toEqual([]);
        expect(await page.locator(".nx-set-main").evaluate((node) => node.scrollWidth <= node.clientWidth + 1), moment).toBe(true);
      }
    });

    test("a server behind the newest release: its note and both buttons fit, and nothing is cut off (#314)", async ({ page }) => {
      await open(page, "?section=server&server=behind");
      await expect(page.getByRole("button", { name: "How to update" })).toBeVisible();
      expect(await misSized(page)).toEqual([]);
      expect(await clipped(page)).toEqual([]);
      expect(await page.locator(".nx-set-main").evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    });

    test("starting at sign-in: on a desktop that ignores it, the note and its link sit on the section's edge", async ({ page }) => {
      await open(page, "?section=account&hyprland");
      expect(await misSized(page)).toEqual([]);
      expect(await clipped(page)).toEqual([]);
      const block = page.getByRole("region", { name: "This Computer" });
      const lefts = await Promise.all(
        [block.getByText("Start Linger when I sign in to the computer"), block.getByText(/startup list by itself/), block.getByRole("button", { name: "How to add it" }), block.getByRole("button", { name: "Sign out" })].map((part) =>
          part.evaluate((node) => Math.round(node.getBoundingClientRect().left)),
        ),
      );
      expect(new Set(lefts).size, lefts.join(", ")).toBe(1);
    });

    test("your name shows whole in the preview, with the note moving aside for it", async ({ page }) => {
      await open(page, "?section=profile");
      const name = page.locator(".nx-set-preview .k-name");
      await expect(name).toHaveText("Matt");
      expect(await name.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    });

    test("a new room's name sits before its slug: beside it while they fit, above it when not", async ({ page }) => {
      await open(page, "?section=rooms");
      const block = page.getByRole("region", { name: "New Room" });
      const name = await block.getByRole("textbox", { name: "Name" }).boundingBox();
      const slug = await block.getByRole("textbox", { name: "Slug" }).boundingBox();
      if (!name || !slug) throw new Error("the New Room fields aren't drawn");
      if (width >= 720) {
        expect(Math.round(name.y)).toBe(Math.round(slug.y));
        expect(name.x + name.width).toBeLessThan(slug.x);
      } else {
        expect(name.y + name.height).toBeLessThan(slug.y);
      }
    });

    // The status fields (#270) at their longest, at 100% and 200%: every
    // control a kit height, nothing cut off or past the edge; a label beside
    // what it says while they fit, over it when not. Saved for a person to
    // look at.
    for (const scale of [1, 2]) {
      test.describe(`at ${scale * 100}%`, () => {
        test.use({ deviceScaleFactor: scale });
        test("the status fields fit, labels beside what they say while there's room (#270)", async ({ page }) => {
          for (const query of ["", "&fields", "&fields&long"]) {
            await open(page, `?section=profile${query}`);
            expect(await misSized(page), query).toEqual([]);
            expect(await clipped(page), query).toEqual([]);
            expect(await page.locator(".nx-set-main").evaluate((node) => node.scrollWidth <= node.clientWidth + 1), query).toBe(true);
            const rows = await page.locator(".nx-set-status-field").evaluateAll((all) =>
              all.map((row) => {
                const label = row.querySelector(".nx-set-status-label [data-kit-control]")?.getBoundingClientRect();
                const value = row.querySelector(":scope > .k-field [data-kit-control]")?.getBoundingClientRect();
                const edge = row.getBoundingClientRect();
                if (!label || !value) return null;
                return { besides: Math.round(label.top) === Math.round(value.top), under: value.top >= label.bottom, inside: value.right <= edge.right + 0.5 && label.left >= edge.left - 0.5 };
              }),
            );
            expect(rows).toHaveLength(3);
            for (const row of rows) expect(row, query).toEqual(width >= 720 ? { besides: true, under: false, inside: true } : { besides: false, under: true, inside: true });
          }
          const block = page.getByRole("region", { name: "Your Status" });
          await block.evaluate((node) => node.scrollIntoView());
          await page.setViewportSize({ width, height: 900 });
          await block.screenshot({ path: `test-results/status-fields/profile-${test.info().project.name}-${width}-${scale * 100}.png` });
        });
      });
    }

    test("labels line up: fields in a row share a top, and every row of choices starts on one edge", async ({ page }) => {
      await open(page, "?section=profile");
      const tops = await page
        .getByRole("region", { name: "Who You Are" })
        .locator(".k-field-label")
        .evaluateAll((labels) => labels.map((label) => Math.round(label.getBoundingClientRect().top)));
      if (width >= 720) expect(new Set(tops).size).toBe(1);
      const starts = await page
        .getByRole("region", { name: "Make Yourself at Home" })
        .locator(".nx-set-choices")
        .evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().left)));
      expect(starts.length).toBeGreaterThan(4);
      expect(new Set(starts).size).toBe(1);
    });
  });
}

test("anybody can hide reactions on this computer, under Appearance (#485)", async ({ page }) => {
  await open(page, "?section=appearance");
  const show = page.getByRole("switch", { name: "Show reactions" });
  await expect(show).toBeChecked();
  await expect(page.getByText("Turned off, you see no reactions and no buttons for leaving one. Everyone else still sees theirs.")).toBeVisible();
  await show.click();
  await expect(show).not.toBeChecked();
  expect(await did(page)).toContain("reactions:false");
});
