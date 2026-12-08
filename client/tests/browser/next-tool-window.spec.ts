import { expect, type Page, test } from "@playwright/test";

// The real Search and Media windows (decision 15), wired: the desktop shell,
// the list window and the server faked in the page
// (tests/fixtures/next-tool-window.tsx). The views themselves are measured in
// next-search.spec.ts and next-media.spec.ts; this is about the wiring.

const SERVER = "https://good-company.example";

async function open(page: Page, which: "search" | "media", extra = "") {
  await page.goto(`/tests/fixtures/next-tool-window.html?which=${which}${extra}`);
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator(`[data-screen='${which}-window']`)).toBeVisible();
}

async function did(page: Page): Promise<string[]> {
  return ((await page.locator("body").getAttribute("data-did")) ?? "").split("|").filter(Boolean);
}

function intents(asked: string[]): Record<string, unknown>[] {
  return asked.filter((line) => line.startsWith("intent:")).map((line) => JSON.parse(line.slice("intent:".length)) as Record<string, unknown>);
}

test.describe("the Search window", () => {
  test.use({ viewport: { width: 560, height: 680 } });

  test("asks the server with the list window's sign-in, and a hit opens its conversation at the message", async ({ page }) => {
    await open(page, "search");
    await expect(page.getByRole("textbox", { name: "Search", exact: true })).toBeFocused();
    await page.getByRole("textbox", { name: "Search", exact: true }).fill("porch");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await did(page)).some((line) => line.startsWith("GET /search?q=porch") && line.endsWith("as token-1"))).toBe(true);
    const first = page.locator(".nx-hit-main").first();
    await expect(first).toBeVisible();
    await first.click();
    await expect
      .poll(async () => intents(await did(page)).find((intent) => intent.kind === "open"))
      .toMatchObject({ kind: "open", server: SERVER, conversation: expect.stringMatching(/^(room|dm)$/), messageId: expect.any(String) });
    // The room kind comes from what this window holds: a DM hit opens as a DM.
    const opened = intents(await did(page)).find((intent) => intent.kind === "open");
    expect(opened?.conversation).toBe(String(opened?.roomId).startsWith("d-") ? "dm" : "room");
  });

  test("Ctrl+K puts the cursor back in the box, and Ctrl+, opens Settings", async ({ page }) => {
    await open(page, "search");
    const box = page.getByRole("textbox", { name: "Search", exact: true });
    await box.fill("porch");
    await box.blur();
    await expect(box).not.toBeFocused();
    await page.keyboard.press("Control+k");
    await expect(box).toBeFocused();
    await page.keyboard.press("Control+,");
    await expect.poll(async () => intents(await did(page))).toContainEqual({ kind: "settings" });
    // Search is already here: Ctrl+K never asks for another.
    expect(intents(await did(page)).filter((intent) => intent.kind === "tool")).toEqual([]);
  });

  test("counts towards you being here, like any Linger window", async ({ page }) => {
    await open(page, "search");
    await page.getByRole("textbox", { name: "Search", exact: true }).fill("moon");
    await expect.poll(async () => intents(await did(page)).some((intent) => intent.kind === "window")).toBe(true);
  });
});

test.describe("the Media window", () => {
  test.use({ viewport: { width: 780, height: 680 } });

  test("loads the collection, stars through the server, and a tile opens its message", async ({ page }) => {
    await open(page, "media");
    await expect.poll(async () => (await did(page)).some((line) => line.startsWith("GET /media?limit=") && line.endsWith("as token-1"))).toBe(true);
    const tiles = page.locator(".nx-tile-open");
    await expect(tiles.first()).toBeVisible();
    const speakers = page.locator(".nx-tile", { has: page.locator(".nx-tile-title", { hasText: "speakers.png" }) });
    await speakers.getByRole("button", { name: /^Star/ }).click();
    await expect.poll(async () => (await did(page)).some((line) => /^PUT \/media\/[^/]+\/star as token-1$/.test(line))).toBe(true);
    // Ctrl+K from Media brings Search up.
    await page.keyboard.press("Control+k");
    await expect.poll(async () => intents(await did(page))).toContainEqual({ kind: "tool", which: "search" });
    await speakers.locator(".nx-tile-open").click();
    await expect.poll(async () => intents(await did(page)).find((intent) => intent.kind === "open")).toMatchObject({
      kind: "open",
      server: SERVER,
      roomId: "r-general",
      conversation: "room",
      messageId: "m000007",
    });
  });
});

test.describe("the Media window, while things happen (#1007)", () => {
  test.use({ viewport: { width: 780, height: 680 } });

  const GUILD = "https://ashen-lanterns.example";
  const pages = async (page: Page) => (await did(page)).filter((line) => line.startsWith("GET /media?") || line.startsWith(`GET ${GUILD}/media?`));

  test("asks each server once, whatever happens on them meanwhile, and again for a different collection", async ({ page }) => {
    await open(page, "media", "&servers");
    await expect(page.locator(".nx-tile-open").first()).toBeVisible();
    await expect.poll(() => pages(page)).toHaveLength(2);
    // Somebody types, goes and comes back: each of those changes the
    // servers, and none of them the collection.
    await page.evaluate(() => {
      const frame = window.tools?.frame;
      frame?.({ op: "typing", d: { room_id: "r-general", user_id: "u-eli" } });
      frame?.({ op: "presence.update", d: { user_id: "u-jules", state: "offline", room_id: null, away_message: null } });
      frame?.({ op: "presence.update", d: { user_id: "u-jules", state: "around", room_id: null, away_message: null } });
      frame?.({ op: "typing", d: { room_id: "r-general", user_id: "u-jules" } });
    });
    await expect(page.locator(".nx-tile-open").first()).toBeVisible();
    // A page answers in about 20 ms here: time enough for one asked for to be written down.
    await page.waitForTimeout(300);
    expect(await pages(page)).toHaveLength(2);
    // One server picked is a different collection, asked of it alone.
    await page.getByRole("combobox", { name: "Server" }).selectOption({ label: "Ashen Lanterns" });
    await expect.poll(async () => (await pages(page)).slice(2)).toEqual([expect.stringMatching(/^GET https:\/\/ashen-lanterns\.example\/media\?/)]);
  });

  test("a page refused while its server's connection was down is asked again when it comes back, and only then", async ({ page }) => {
    await open(page, "media");
    await expect(page.locator(".nx-tile-open").first()).toBeVisible();
    await expect.poll(() => pages(page)).toHaveLength(1);
    // A drop asks nothing.
    await page.evaluate(() => window.tools?.connection(false));
    await page.waitForTimeout(300);
    expect(await pages(page)).toHaveLength(1);
    // A filter picked meanwhile is refused...
    await page.getByRole("button", { name: "Images", exact: true }).click();
    await expect(page.locator(".nx-media-line")).toHaveText("The server is busy. Try again in a moment.");
    expect(await pages(page)).toHaveLength(2);
    // ...and asked again, once, when the connection is back.
    await page.evaluate(() => window.tools?.connection(true));
    await expect.poll(() => pages(page)).toHaveLength(3);
    await expect(page.locator(".nx-tile-open").first()).toBeVisible();
    await page.waitForTimeout(300);
    expect(await pages(page)).toHaveLength(3);
  });

  test("a page refused after its server came back, asked while it was down, is asked again", async ({ page }) => {
    // Every answer takes 800 ms: the connection is back before the refusal comes.
    await open(page, "media", "&netms=800");
    await expect(page.locator(".nx-tile-open").first()).toBeVisible();
    await expect.poll(() => pages(page)).toHaveLength(1);
    await page.evaluate(() => window.tools?.connection(false));
    await page.getByRole("button", { name: "Images", exact: true }).click();
    await expect.poll(() => pages(page)).toHaveLength(2);
    await page.evaluate(() => window.tools?.connection(true));
    await expect.poll(() => pages(page)).toHaveLength(3);
    await expect(page.locator(".nx-tile-open").first()).toBeVisible();
    await expect(page.locator(".nx-media-line")).not.toHaveText(/busy|Loading/);
    // Once.
    await page.waitForTimeout(300);
    expect(await pages(page)).toHaveLength(3);
  });

  test("an older page refused after its server came back keeps Show older, and the pages shown", async ({ page }) => {
    await open(page, "media", "&netms=800&many");
    await expect(page.locator(".nx-tile-open")).toHaveCount(60);
    await page.evaluate(() => window.tools?.connection(false));
    await page.getByRole("button", { name: "Show older" }).click();
    await expect.poll(() => pages(page)).toHaveLength(2);
    await page.evaluate(() => window.tools?.connection(true));
    await expect(page.locator(".nx-media-line")).toHaveText("The server is busy. Try again in a moment.");
    await expect(page.locator(".nx-tile-open")).toHaveCount(60);
    await expect(page.getByRole("button", { name: "Show older" })).toBeVisible();
    expect(await pages(page)).toHaveLength(2);
  });
});

test.describe("going back beside the list (#337)", () => {
  test.use({ viewport: { width: 560, height: 680 } });

  test("Back beside your list asks the list window for its tab, and the window closes", async ({ page }) => {
    await open(page, "media");
    const back = page.getByRole("button", { name: "Back beside your list" });
    // The pop-out button's mirror, as on a conversation's own window (#214).
    await expect(back).toHaveAttribute("data-kit", "IconButton");
    await back.click();
    await expect.poll(() => did(page)).toContain("window:close");
    expect(intents(await did(page))).toContainEqual({ kind: "tool", which: "media" });
  });

  test("with everything in windows of their own there's no beside to go back to", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("linger.next.conversations", "windows"));
    await open(page, "search");
    await expect(page.getByRole("button", { name: "Back beside your list" })).toHaveCount(0);
  });
});
