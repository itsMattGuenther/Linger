import { expect, type Locator, type Page, test } from "@playwright/test";

// Screen sharing's screens (SPEC §4.20, #360), concept A: the mark on whoever
// shares, Watch on the room's voice line (and Join beside it when you aren't
// in voice), Share with its two speeds, the screen above the conversation
// with Full screen and Stop watching, the line between them, and the words in
// the screen's place until the picture comes. The chat window and the list
// on the prototype's evening (tests/fixtures/next-chat.tsx, next-list.tsx),
// `?screen=…`. What the buttons do goes on `body[data-did]` (the list's on
// `body[data-opened]`).

async function chat(page: Page, query: string) {
  await page.setViewportSize({ width: 1040, height: 820 });
  await page.goto(`/tests/fixtures/next-chat.html${query}`);
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByRole("log")).toBeVisible();
}

const did = (page: Page) => page.locator("body").getAttribute("data-did");

test("somebody sharing is marked on their chip, and Watch sits beside Join when you aren't in voice", async ({ page }) => {
  await chat(page, "?voice=others&screen=shared");
  const strip = page.getByRole("group", { name: "Voice in this conversation" });
  await expect(strip.getByText("sharing their screen")).toHaveCount(1);
  await expect(strip.getByRole("button", { name: "Join" })).toBeVisible();
  await strip.getByRole("button", { name: "Watch" }).click();
  await expect.poll(() => did(page)).toContain("watch:s-jules");
});

// Matt, #746: somebody in voice didn't notice a share start, so Watch is lit
// in the lamp the whole time a share you aren't watching is going.
test("a share's Watch is lit, and Join steps down beside it to an outline (#746)", async ({ page }) => {
  await chat(page, "?voice=others&screen=shared");
  const strip = page.getByRole("group", { name: "Voice in this conversation" });
  await expect(strip.getByRole("button", { name: "Watch" })).toHaveAttribute("data-variant", "primary");
  await expect(strip.getByRole("button", { name: "Join" })).toHaveAttribute("data-variant", "secondary");
  // In voice there's no Join, and Watch is still lit.
  await chat(page, "?voice=mine&screen=shared");
  await expect(strip.getByRole("button", { name: "Watch" })).toHaveAttribute("data-variant", "primary");
  // With nobody sharing, Join is the lit one again.
  await chat(page, "?voice=others");
  await expect(strip.getByRole("button", { name: "Join" })).toHaveAttribute("data-variant", "primary");
});

test("a line says who's sharing, with Watch, while they are; an older one, and one that's over, only that they shared (#746)", async ({ page }) => {
  await chat(page, "?voice=others&screen=shared&shares");
  const lines = page.locator("[data-share]");
  await expect(lines).toHaveCount(2);
  // Jules's first share is over; the newest line is the share going now.
  await expect(lines.nth(0)).toHaveText(/Jules shared their screen/);
  await expect(lines.nth(0).getByRole("button")).toHaveCount(0);
  await expect(lines.nth(1)).toHaveText(/Jules is sharing their screen · Watch/);
  // Never what's shared: the words are who, and that's all.
  await expect(lines.nth(1).locator(".nx-quiet-text")).toHaveText("Jules is sharing their screen · Watch");
  await lines.nth(1).getByRole("button", { name: "Watch" }).click();
  await expect.poll(() => did(page)).toContain("watch:s-jules");
});

test("a share line has no Watch while you watch it, and says it's over once nobody shares (#746)", async ({ page }) => {
  await chat(page, "?voice=mine&screen=watching&shares");
  const newest = page.locator("[data-share]").last();
  await expect(newest).toHaveAttribute("data-share", "live");
  await expect(newest.locator(".nx-quiet-text")).toHaveText("Jules is sharing their screen");
  await chat(page, "?voice=mine&shares");
  await expect(page.locator("[data-share]").last()).toHaveAttribute("data-share", "over");
  await expect(page.locator("[data-share]").last().locator(".nx-quiet-text")).toHaveText("Jules shared their screen");
});

test("in voice, Share asks which speed and starts at the one picked", async ({ page }) => {
  await chat(page, "?voice=mine&screen=shared");
  const strip = page.getByRole("group", { name: "Voice in this conversation" });
  await strip.getByRole("button", { name: "Share your screen" }).click();
  const menu = page.getByRole("menu", { name: "Share your screen" });
  // Named for how they look, the size and speed on a second line (#732), the best first.
  const items = menu.getByRole("menuitem");
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toHaveAccessibleName("High quality, 1080p, 60 fps");
  await expect(items.nth(1)).toHaveAccessibleName("Low quality, 720p, 30 fps");
  // The words fit the menu: none is cut short.
  for (const line of await menu.locator(".k-menu-text, .k-menu-detail").all()) {
    expect(await line.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  }
  await menu.getByRole("menuitem", { name: "High quality, 1080p, 60 fps" }).click();
  await expect.poll(() => did(page)).toContain("share:high");
  // Picking closes it: left open, it came back when the share ended.
  await expect(menu).toBeHidden();
});

test("where the server allows it and the card makes it, Share offers Original size and Best quality first (#1031)", async ({ page }) => {
  await chat(page, "?voice=mine&screen=shared&qualities=original,best,high,low");
  await page.getByRole("group", { name: "Voice in this conversation" }).getByRole("button", { name: "Share your screen" }).click();
  const menu = page.getByRole("menu", { name: "Share your screen" });
  const items = menu.getByRole("menuitem");
  await expect(items).toHaveCount(4);
  await expect(items.nth(0)).toHaveAccessibleName("Original size, Up to 4K, 60 fps");
  await expect(items.nth(1)).toHaveAccessibleName("Best quality, 1440p, 60 fps");
  await expect(items.nth(2)).toHaveAccessibleName("High quality, 1080p, 60 fps");
  await expect(items.nth(3)).toHaveAccessibleName("Low quality, 720p, 30 fps");
  for (const line of await menu.locator(".k-menu-text, .k-menu-detail").all()) {
    expect(await line.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  }
  await menu.getByRole("menuitem", { name: "Original size, Up to 4K, 60 fps" }).click();
  await expect.poll(() => did(page)).toContain("share:original");
});

// The computer's sound (#736): a tick under Share's two choices where this
// app can capture it and the server passes it on.
test("where the computer's sound can go, Share has a tick for it, off until it's turned on, and kept", async ({ page }) => {
  await chat(page, "?voice=mine&screen=shared&sound");
  const strip = page.getByRole("group", { name: "Voice in this conversation" });
  await strip.getByRole("button", { name: "Share your screen" }).click();
  const menu = page.getByRole("menu", { name: "Share your screen" });
  await expect(menu.getByRole("menuitem")).toHaveCount(2);
  const tick = menu.getByRole("menuitemcheckbox", { name: "Share the computer's sound, Everything but this call" });
  await expect(tick).toHaveAttribute("aria-checked", "false");
  // Under the two choices, its words fitting the menu.
  const items = menu.locator("[data-kit='MenuItem']");
  await expect(items.nth(2)).toHaveAccessibleName("Share the computer's sound, Everything but this call");
  const fits = async () => {
    for (const line of await menu.locator(".k-menu-text, .k-menu-detail").all()) {
      expect(await line.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    }
  };
  await fits();
  // Ticking it leaves the menu open for the choice, and its words still fit.
  await tick.click();
  await expect(tick).toHaveAttribute("aria-checked", "true");
  await expect(menu).toBeVisible();
  await fits();
  await menu.getByRole("menuitem", { name: "High quality, 1080p, 60 fps" }).click();
  await expect.poll(() => did(page)).toContain("share:high with sound");
  // Kept on this computer.
  await page.reload();
  await expect(page.getByRole("log")).toBeVisible();
  await page.getByRole("group", { name: "Voice in this conversation" }).getByRole("button", { name: "Share your screen" }).click();
  const again = page.getByRole("menu", { name: "Share your screen" }).getByRole("menuitemcheckbox");
  await expect(again).toHaveAttribute("aria-checked", "true");
  await again.click();
  await page.getByRole("menu", { name: "Share your screen" }).getByRole("menuitem", { name: "Low quality, 720p, 30 fps" }).click();
  await expect.poll(() => did(page)).toContain("share:low");
  expect(await did(page)).not.toContain("share:low with sound");
});

test("where it can't go, Share has no tick for the computer's sound", async ({ page }) => {
  await chat(page, "?voice=mine&screen=shared");
  await page.getByRole("group", { name: "Voice in this conversation" }).getByRole("button", { name: "Share your screen" }).click();
  const menu = page.getByRole("menu", { name: "Share your screen" });
  await expect(menu.getByRole("menuitem")).toHaveCount(2);
  await expect(menu.getByRole("menuitemcheckbox")).toHaveCount(0);
});

test("a screen carrying sound has its speaker and, on a computer, how loud: off and on again, kept", async ({ page }) => {
  await chat(page, "?voice=mine&screen=watching&sound");
  const stage = page.getByRole("region", { name: "Jules's screen" });
  const slider = stage.getByRole("slider", { name: "How loud Jules's screen is for you" });
  await expect(slider).toBeVisible();
  await expect(slider).toHaveAttribute("aria-valuetext", "100%");
  // The bar keeps everything inside it, in a line.
  const bar = await stage.locator(".nx-stage-bar").boundingBox();
  for (const control of [slider, stage.getByRole("button", { name: "Turn the sound off" }), stage.getByRole("button", { name: "Full screen" }), stage.getByRole("button", { name: "Stop watching" })]) {
    const box = await control.boundingBox();
    expect(bar && box && box.x >= bar.x && box.x + box.width <= bar.x + bar.width + 1 && box.y >= bar.y && box.y + box.height <= bar.y + bar.height + 1).toBe(true);
  }
  // Quieter, from the keyboard.
  await slider.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(slider).toHaveAttribute("aria-valuetext", "95%");
  await stage.getByRole("button", { name: "Turn the sound off" }).click();
  await expect.poll(() => did(page)).toContain("sound:off");
  await expect(stage.getByRole("button", { name: "Turn the sound on" })).toBeVisible();
  await expect(slider).toHaveCount(0);
  // Kept on this computer, the volume too.
  await page.reload();
  const back = page.getByRole("region", { name: "Jules's screen" });
  await back.getByRole("button", { name: "Turn the sound on" }).click();
  await expect.poll(() => did(page)).toContain("sound:on");
  await expect(back.getByRole("slider", { name: "How loud Jules's screen is for you" })).toHaveAttribute("aria-valuetext", "95%");
});

test("a screen without sound has no speaker, and one this device can't play says so on it", async ({ page }) => {
  await chat(page, "?voice=mine&screen=watching");
  const stage = page.getByRole("region", { name: "Jules's screen" });
  await expect(stage.getByRole("button", { name: /sound/ })).toHaveCount(0);
  await expect(stage.getByRole("slider")).toHaveCount(0);
  await chat(page, "?voice=mine&screen=watching&sound=unplayable");
  const cant = page.getByRole("region", { name: "Jules's screen" }).getByRole("button", { name: "This device can't play the sound of a shared screen." });
  await expect(cant).toBeVisible();
  await expect(page.getByRole("region", { name: "Jules's screen" }).getByRole("slider")).toHaveCount(0);
});

test("on a phone a screen's sound has its speaker and no slider: the phone's own buttons say how loud", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/tests/fixtures/next-chat.html?voice=mine&screen=watching&shell=phone&sound");
  const stage = page.getByRole("region", { name: "Jules's screen" });
  await expect(stage.getByRole("button", { name: "Turn the sound off" })).toBeVisible();
  await expect(stage.getByRole("slider")).toHaveCount(0);
});

test("while you share, Share is lit and stops it", async ({ page }) => {
  await chat(page, "?voice=mine&screen=sharing");
  const stop = page.getByRole("button", { name: "Stop sharing your screen" });
  await expect(stop).toHaveAttribute("aria-pressed", "true");
  await stop.click();
  await expect.poll(() => did(page)).toContain("stop sharing");
});

test("the screen sits above the conversation, its picture drawn, and Stop watching closes it", async ({ page }) => {
  await chat(page, "?voice=mine&screen=watching");
  const stage = page.getByRole("region", { name: "Jules's screen" });
  await expect(stage).toBeVisible();
  await expect(stage.getByText("with Eli watching")).toBeVisible();
  // Above the conversation, never over it.
  const stageBox = await stage.boundingBox();
  const logBox = await page.getByRole("log").boundingBox();
  expect(stageBox && logBox && stageBox.y + stageBox.height <= logBox.y + 1).toBe(true);
  // The picture is drawn, its shape kept: the canvas says 16:9 and is shown.
  const canvas = stage.getByRole("img", { name: "Jules's screen" });
  await expect(canvas).toBeVisible();
  expect(await canvas.evaluate((node) => (node instanceof HTMLCanvasElement ? [node.width, node.height] : []))).toEqual([1600, 900]);
  await stage.getByRole("button", { name: "Stop watching" }).click();
  await expect.poll(() => did(page)).toContain("stop watching");
});

test("Full screen fills the window and Escape leaves it", async ({ page }) => {
  await chat(page, "?voice=mine&screen=watching");
  const stage = page.getByRole("region", { name: "Jules's screen" });
  await stage.getByRole("button", { name: "Full screen" }).click();
  await expect(stage).toHaveAttribute("data-full", "yes");
  const box = await stage.boundingBox();
  expect(box).toEqual({ x: 0, y: 0, width: 1040, height: 820 });
  await page.keyboard.press("Escape");
  await expect(stage).not.toHaveAttribute("data-full", "yes");
});

test("F and a double-click on the picture fill the window and give it back, and F typed in the box is just a letter", async ({ page }) => {
  await chat(page, "?voice=mine&screen=watching");
  const stage = page.getByRole("region", { name: "Jules's screen" });
  const full = stage.getByRole("button", { name: "Full screen" });
  await expect(full).toHaveAttribute("aria-keyshortcuts", "F");
  // The cursor in the message box: F is typed, and the screen stays put.
  const box = page.getByLabel("Message in #general");
  await box.click();
  await page.keyboard.press("f");
  await expect(box).toHaveValue("f");
  await expect(stage).not.toHaveAttribute("data-full", "yes");
  // Out of the box, F fills the window, and F again gives it back.
  await box.evaluate((node: HTMLElement) => node.blur());
  await page.keyboard.press("f");
  await expect(stage).toHaveAttribute("data-full", "yes");
  await page.keyboard.press("f");
  await expect(stage).not.toHaveAttribute("data-full", "yes");
  // A double-click on the picture does the same.
  const picture = stage.getByRole("img", { name: "Jules's screen" });
  await picture.dblclick();
  await expect(stage).toHaveAttribute("data-full", "yes");
  await picture.dblclick();
  await expect(stage).not.toHaveAttribute("data-full", "yes");
});

test("with F as your push-to-talk key, F keeps the microphone and leaves the screen alone", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("linger.voice.pushToTalkKey", "KeyF"));
  await chat(page, "?voice=mine&screen=watching");
  const stage = page.getByRole("region", { name: "Jules's screen" });
  await expect(stage.getByRole("button", { name: "Full screen" })).not.toHaveAttribute("aria-keyshortcuts", "F");
  await page.keyboard.press("f");
  await page.waitForTimeout(200);
  await expect(stage).not.toHaveAttribute("data-full", "yes");
});

test("the line between the screen and the conversation moves it, and the conversation keeps room", async ({ page }) => {
  await chat(page, "?voice=mine&screen=watching");
  const line = page.getByRole("separator", { name: "Space between the screen and the conversation" });
  const stage = page.getByRole("region", { name: "Jules's screen" });
  const before = (await stage.boundingBox())?.height ?? 0;
  await line.focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect.poll(async () => (await stage.boundingBox())?.height ?? 0).toBeGreaterThan(before);
  // As far down as it goes, the conversation still has room.
  await page.keyboard.press("End");
  const log = await page.getByRole("log").boundingBox();
  expect(log?.height ?? 0).toBeGreaterThan(60);
  // And back to half.
  await page.keyboard.press("Enter");
  await expect.poll(async () => Math.abs(((await stage.boundingBox())?.height ?? 0) - before)).toBeLessThan(40);
});

for (const [status, words] of [
  ["waiting", "Waiting for Jules's screen…"],
  ["unplayable", "This device can't play Jules's screen."],
  ["ended", "Jules stopped sharing. If they share again, it opens here."],
  ["lost", "Lost the connection to Jules's screen."],
] as const) {
  test(`until the picture comes, and when it can't, the screen says so: ${status}`, async ({ page }) => {
    await chat(page, `?voice=mine&screen=${status}`);
    const stage = page.getByRole("region", { name: "Jules's screen" });
    await expect(stage.getByRole("status")).toHaveText(words);
    await expect(stage.getByRole("img")).toBeHidden();
  });
}

test("sharing from a popped-out window, your box sits under its voice line: a copy, who's watching, the eye and Stop", async ({ page }) => {
  await chat(page, "?voice=mine&screen=sharing&box");
  const strip = page.getByRole("group", { name: "Voice in this conversation" });
  const box = page.getByRole("group", { name: "Your screen" });
  await expect(box).toBeVisible();
  // Under the voice line, above the conversation, never over it.
  const line = await strip.boundingBox();
  const shown = await box.boundingBox();
  const log = await page.getByRole("log").boundingBox();
  expect(line && shown && shown.y >= line.y + line.height - 1).toBe(true);
  expect(shown && log && shown.y + shown.height <= log.y + 1).toBe(true);
  // The copy plays beside the words, at a screen's shape.
  const copy = box.locator("video");
  await expect(copy).toBeVisible();
  const frame = await box.locator(".nx-sharing-preview").boundingBox();
  expect(frame && Math.abs(frame.width / frame.height - 16 / 9) < 0.05).toBe(true);
  await expect(box.getByText("Sharing your screen")).toBeVisible();
  await expect(box.getByRole("status")).toHaveText("Eli and Dave are watching");
  // The eye hides it: one line, as tall as the voice line, the words still there.
  await box.getByRole("button", { name: "Show the preview" }).click();
  await expect(copy).toHaveCount(0);
  await expect.poll(async () => Math.round((await box.boundingBox())?.height ?? 0)).toBe(Math.round(line?.height ?? -1));
  await expect(box.getByRole("status")).toHaveText("Eli and Dave are watching");
  await box.getByRole("button", { name: "Show the preview" }).click();
  await expect(box.locator("video")).toBeVisible();
  await box.getByRole("button", { name: "Stop" }).click();
  await expect.poll(() => did(page)).toContain("stop sharing");
});

// Your share went black for a while (lib/screen/black.ts): said under it
// until it stops, in the danger color.
const WENT_BLACK = "Everyone watching saw a black screen. If you're showing slides, stop sharing, then share again and pick your whole screen, not the PowerPoint window: PowerPoint plays a slide show in a window of its own, so sharing only its window comes out black. If it's a game, switch the game to borderless or windowed in its settings: a game that takes over the whole screen can come out black too.";

/** Whether `said` is in the danger color, as the app's other problems are. */
async function inDanger(said: Locator): Promise<boolean> {
  return said.evaluate((element) => {
    const probe = document.createElement("span");
    probe.style.color = "var(--text-danger)";
    document.body.append(probe);
    const danger = getComputedStyle(probe).color;
    probe.remove();
    return getComputedStyle(element).color === danger;
  });
}

test("a share from a popped-out window that went black says so under its band, above the conversation", async ({ page }) => {
  await chat(page, "?voice=mine&screen=sharing&box&black");
  const strip = page.getByRole("group", { name: "Voice in this conversation" });
  const box = page.getByRole("group", { name: "Your screen" });
  const said = page.getByRole("alert");
  await expect(said).toHaveText(WENT_BLACK);
  expect(await inDanger(said)).toBe(true);
  const under = async () => {
    const shown = await box.boundingBox();
    const at = await said.boundingBox();
    const log = await page.getByRole("log").boundingBox();
    return Boolean(shown && at && log && at.y >= shown.y + shown.height - 1 && at.y + at.height <= log.y + 1);
  };
  expect(await under()).toBe(true);
  // With the copy hidden, the band is still one line as tall as the voice line, the words under it.
  await box.getByRole("button", { name: "Show the preview" }).click();
  const line = await strip.boundingBox();
  await expect.poll(async () => Math.round((await box.boundingBox())?.height ?? 0)).toBe(Math.round(line?.height ?? -1));
  await expect(said).toHaveText(WENT_BLACK);
  expect(await under()).toBe(true);
});

test("your own slow line says so over the foot of the picture, and nothing's said otherwise (#360)", async ({ page }) => {
  await chat(page, "?voice=mine&screen=watching&behind");
  const stage = page.getByRole("region", { name: "Jules's screen" });
  const said = stage.getByRole("status");
  await expect(said).toHaveText("Your connection is slow, so Jules's screen is behind.");
  // Over the picture, at its foot, inside it.
  const picture = await stage.locator(".nx-stage-pic").boundingBox();
  const at = await said.boundingBox();
  expect(picture && at && at.x >= picture.x && at.x + at.width <= picture.x + picture.width + 1).toBe(true);
  expect(picture && at && at.y > picture.y + picture.height / 2 && at.y + at.height <= picture.y + picture.height).toBe(true);
  await chat(page, "?voice=mine&screen=watching");
  await expect(page.getByRole("region", { name: "Jules's screen" }).getByRole("status")).toHaveCount(0);
});

test("a share from a popped-out window that ended by itself says why under its voice line", async ({ page }) => {
  await chat(page, "?voice=mine&screen=stopped");
  const why = page.getByText("Linger couldn't read the screen you picked, so sharing stopped.");
  await expect(why).toBeVisible();
  const line = await page.getByRole("group", { name: "Voice in this conversation" }).boundingBox();
  const said = await why.boundingBox();
  expect(line && said && said.y >= line.y + line.height - 1).toBe(true);
});

test("out of voice, an ended screen only says they stopped: their next share opens only for somebody still there", async ({ page }) => {
  await chat(page, "?screen=ended");
  await expect(page.getByRole("region", { name: "Jules's screen" }).getByRole("status")).toHaveText("Jules stopped sharing.");
});

test("the list marks the room and the person sharing, and says so in words", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 900 });
  await page.goto("/tests/fixtures/next-list.html?voice&screen=shared");
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByRole("button", { name: /^#general, .*a screen shared/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Jules, .*sharing their screen/ }).first()).toBeVisible();
  // Nobody else is marked.
  await expect(page.getByRole("button", { name: /^Eli, .*sharing their screen/ })).toHaveCount(0);
});

test("the voice bar says who's sharing, with Watch lit, from whatever room you're reading (#746)", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 900 });
  await page.goto("/tests/fixtures/next-list.html?voice&screen=shared");
  await page.evaluate(() => document.fonts.ready);
  const shares = page.getByRole("list", { name: "Screens shared here" });
  await expect(shares.getByRole("listitem")).toHaveCount(1);
  await expect(shares.getByRole("listitem")).toHaveText(/Jules is sharing their screen/);
  const watch = shares.getByRole("button", { name: "Watch" });
  await expect(watch).toHaveAttribute("data-variant", "primary");
  // The words give way before the button: it stays inside the bar.
  const bar = await page.getByRole("region", { name: /^In voice in/ }).boundingBox();
  const button = await watch.boundingBox();
  expect(bar && button && button.x + button.width <= bar.x + bar.width).toBe(true);
  await watch.click();
  await expect.poll(() => page.locator("body").getAttribute("data-opened")).toContain("watch:s-jules");
});

test("watching it, the voice bar says so instead of offering Watch (#746)", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 900 });
  await page.goto("/tests/fixtures/next-list.html?voice&screen=watching");
  const shares = page.getByRole("list", { name: "Screens shared here" });
  await expect(shares.getByRole("listitem")).toHaveText("You're watching Jules's screen");
  await expect(shares.getByRole("button")).toHaveCount(0);
});

test("your share in the voice bar: a copy, who's watching by name, and Stop", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 900 });
  await page.goto("/tests/fixtures/next-list.html?voice&screen=sharing");
  const box = page.getByRole("group", { name: "Your screen" });
  await expect(box.getByText("Sharing your screen")).toBeVisible();
  // The copy runs across the box at a screen's shape.
  const copy = box.locator("video");
  await expect(copy).toBeVisible();
  const size = await copy.boundingBox();
  const across = await box.boundingBox();
  expect((size?.width ?? 0) / (across?.width ?? 1)).toBeGreaterThan(0.85);
  expect(Math.abs((size?.width ?? 0) / (size?.height ?? 1) - 16 / 9)).toBeLessThan(0.05);
  await expect(box.getByRole("status")).toHaveText("Eli and Jules are watching");
  await box.getByRole("button", { name: "Stop" }).click();
  // The list page writes what was pressed on `body[data-opened]`.
  await expect.poll(() => page.locator("body").getAttribute("data-opened")).toContain("stop sharing");
});

test("your share's box says its sound goes with it, and plainly when it couldn't", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 900 });
  await page.goto("/tests/fixtures/next-list.html?voice&screen=sharing&sound");
  const box = page.getByRole("group", { name: "Your screen" });
  const words = box.locator(".nx-sharing-words");
  // A speaker after the words, said in full to a screen reader.
  await expect(words).toHaveText("Sharing your screen and its sound");
  await expect(words.locator('[title="With the computer\'s sound"]')).toBeVisible();
  expect(await words.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(box.getByRole("alert")).toHaveCount(0);
  await page.goto("/tests/fixtures/next-list.html?voice&screen=sharing&sound=failed");
  const failed = page.getByRole("group", { name: "Your screen" });
  await expect(failed.locator(".nx-sharing-words")).toHaveText("Sharing your screen");
  const said = failed.getByText("The computer's sound couldn't be shared, so everyone watching sees your screen without it.");
  await expect(said).toBeVisible();
  expect(await inDanger(said)).toBe(false);
  expect(await said.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test("a share that went black says so in the voice bar's box, under who's watching", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 900 });
  await page.goto("/tests/fixtures/next-list.html?voice&screen=sharing&black");
  const box = page.getByRole("group", { name: "Your screen" });
  const said = box.getByRole("alert");
  await expect(said).toHaveText(WENT_BLACK);
  expect(await inDanger(said)).toBe(true);
  // Under who's watching, wrapped inside the box rather than cut.
  const who = await box.getByRole("status").boundingBox();
  const at = await said.boundingBox();
  const around = await box.boundingBox();
  expect(who && at && at.y >= who.y + who.height - 1).toBe(true);
  expect(at && around && at.x >= around.x && at.x + at.width <= around.x + around.width + 1).toBe(true);
  expect(await said.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  // Without it, nothing's said.
  await page.goto("/tests/fixtures/next-list.html?voice&screen=sharing");
  await expect(page.getByRole("group", { name: "Your screen" }).getByText("Sharing your screen")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("on a phone the screen runs edge to edge at its own shape, and sideways it fills the phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/tests/fixtures/next-chat.html?voice=mine&screen=watching&shell=phone");
  const stage = page.getByRole("region", { name: "Jules's screen" });
  await expect(stage).toBeVisible();
  // No line to drag on a phone.
  await expect(page.getByRole("separator", { name: "Space between the screen and the conversation" })).toHaveCount(0);
  const canvas = await stage.getByRole("img").boundingBox();
  expect(canvas?.width).toBe(390);
  expect(Math.round(canvas?.height ?? 0)).toBe(Math.round((390 * 9) / 16));
  await page.setViewportSize({ width: 844, height: 390 });
  await expect.poll(async () => await stage.boundingBox()).toEqual({ x: 0, y: 0, width: 844, height: 390 });
});

test("a share that ended by itself says why in the voice bar", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 900 });
  await page.goto("/tests/fixtures/next-list.html?voice&screen=stopped");
  const bar = page.getByRole("region", { name: /^In voice in #general/ });
  await expect(bar.getByRole("status")).toHaveText("Three people are sharing here already, so yours didn't start.");
  await expect(bar.getByRole("group", { name: "Your screen" })).toHaveCount(0);
});

test("the eye hides your share's copy and shows it again, and it stays as you left it", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 900 });
  await page.goto("/tests/fixtures/next-list.html?voice&screen=sharing");
  const box = page.getByRole("group", { name: "Your screen" });
  const eye = box.getByRole("button", { name: "Show the preview" });
  await expect(eye).toHaveAttribute("aria-pressed", "true");
  await expect(box.locator("video")).toBeVisible();
  await eye.click();
  await expect(eye).toHaveAttribute("aria-pressed", "false");
  // Hidden is gone, not just out of sight: nothing plays it.
  await expect(box.locator("video")).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("group", { name: "Your screen" }).locator("video")).toHaveCount(0);
  await page.getByRole("group", { name: "Your screen" }).getByRole("button", { name: "Show the preview" }).click();
  await expect(page.getByRole("group", { name: "Your screen" }).locator("video")).toBeVisible();
});
