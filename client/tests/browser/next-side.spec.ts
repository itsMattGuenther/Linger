import { expect, type Page, test } from "@playwright/test";

// Conversations beside the list (#337), in the real list window
// (tests/fixtures/next-list-window.tsx): rooms and DMs open as tabs in the
// list's own window, which unfolds to show them and folds back to just the
// list. The window's size is faked in the page and every resize is written
// down; the page itself is the size a test gives it, so a test that wants
// the conversation beside the list gives it the room (`grown`).
// A conversation in a window of its own is next-chat-window.spec.ts's.

test.use({ viewport: { width: 340, height: 820 } });

const HOME = "https://good-company.example";

async function open(page: Page, query = "?one") {
  await page.goto(`/tests/fixtures/next-list-window.html${query}`);
  await expect(page.locator("[data-screen='list']")).toBeVisible();
  await settled(page);
}

/**
 * Every connection the page opened has had its `ready`. In development React
 * starts the list twice, so each server is connected twice, and a `ready`
 * clears what the rooms had loaded. The page's fake gives both the same
 * session, where a real server's second would be new, so a room opened
 * between the two would sit empty (#355): tests start once both are in.
 */
async function settled(page: Page) {
  await expect
    .poll(async () => {
      const lines = await did(page);
      const connects = lines.filter((line) => line.startsWith("connect ")).length;
      return connects > 0 && lines.filter((line) => line.startsWith("ready ")).length === connects;
    })
    .toBe(true);
}


/** Everything the window asked of the shell and the servers, in order. */
async function did(page: Page): Promise<string[]> {
  return (await page.evaluate(() => document.body.dataset.did ?? "")).split("|");
}

/** The window's resizes, as the fake shell wrote them down. */
async function sizes(page: Page): Promise<string[]> {
  return (await did(page)).filter((line) => line.startsWith("size "));
}

/** The last room you were placed in, as the server was told (`room.focus`). */
async function placedIn(page: Page): Promise<string | null | undefined> {
  const said = (await did(page)).filter((line) => line.includes('"op":"room.focus"')).at(-1);
  if (said === undefined) return undefined;
  const frame = JSON.parse(said.slice(said.indexOf(":{") + 1)) as { d: { room_id: string | null } };
  return frame.d.room_id;
}

/** The desktop gave the window the room it asked for (the fake shell only writes it down). */
async function grown(page: Page) {
  await page.setViewportSize({ width: 1120, height: 820 });
}

const room = (page: Page, name: string) => page.getByRole("list", { name: "Rooms" }).getByRole("button", { name: new RegExp(`^#${name}\\b`) });
// A one-to-one DM lives on its person's row (#351): clicking them opens it, as a preview tab.
const dm = (page: Page, name: string) => page.getByRole("list", { name: "People here" }).getByRole("button", { name: new RegExp(`^${name}`) }).first();
const box = (page: Page) => page.getByRole("combobox", { name: /^Message/ });
const showing = (page: Page) => page.getByRole("tab", { selected: true });

test("a room clicked in the list opens beside it, in the same window, with the cursor in its box", async ({ page }) => {
  await open(page);
  await room(page, "general").click();
  await expect(page.getByRole("tab", { name: "#general", selected: true })).toBeVisible();
  await expect(page.getByRole("log")).toContainText("Putting it on now.");
  await expect(box(page)).toBeFocused();
  expect(await did(page)).toContain("history r-general?limit=100");
  // The window grew by the conversation's width; no other window was opened.
  await expect.poll(() => sizes(page)).toEqual(["size 1120x820"]);
  expect((await did(page)).filter((line) => line.startsWith("next_open_"))).toEqual([]);
});

/** Where the fake shell was told to move the window. */
async function moves(page: Page): Promise<string[]> {
  return (await did(page)).filter((line) => line.startsWith("position "));
}

// Where the screen ends is the page's own view of it, never the shell's
// monitor: on Linux that reads GTK off its thread and can end the app (#628).
for (const [where, query, x] of [
  ["its screen", "?one&x=1700", 800],
  ["a second screen, right of the first", "?one&second&x=3500", 2720],
] as const) {
  test(`a window near the right edge of ${where} grows leftwards, measured without asking for the monitor`, async ({ page }) => {
    await open(page, query);
    await room(page, "general").click();
    await expect(page.getByRole("tab", { name: "#general", selected: true })).toBeVisible();
    await expect.poll(() => sizes(page)).toEqual(["size 1120x820"]);
    expect(await moves(page)).toEqual([`position ${x},40`]);
    expect(await did(page)).not.toContain("current_monitor");
  });
}

/**
 * When the page's clock starts. The idle tests install Playwright's clock
 * before the page loads, so they decide which seconds pass (#511).
 */
const START = Date.parse("2026-10-10T20:00:00Z");
/** Longer than the two-second clock the window once kept for nothing (#511). */
const IDLE_MS = 3_000;

/**
 * How many times the window draws in three seconds of its own time, once it
 * has stopped drawing for a whole second (#511; tests/fixtures/next/
 * commits.tsx counts). The page's clock is held still and those three
 * seconds are run through, every timer due in them fired, so they're the
 * same three seconds on a loaded machine as on an idle one. The once-a-minute
 * clocks first fire a minute after the page opened, after the span watched.
 */
async function drawsWhileIdle(page: Page): Promise<number> {
  const commits = () => page.evaluate(() => window.commits ?? 0);
  let last = await commits();
  for (;;) {
    await page.waitForTimeout(1_000);
    const now = await commits();
    if (now === last) break;
    last = now;
  }
  const held = (await page.evaluate(() => Date.now())) + 1_000;
  await page.clock.pauseAt(held);
  expect(held + IDLE_MS - START, "the span watched ends before the minute clocks first fire").toBeLessThan(60_000);
  // Settling the clock may have fired a timer: counted from here.
  await page.waitForTimeout(250);
  const before = await commits();
  await page.clock.runFor(IDLE_MS);
  // Whatever those seconds asked React to draw, it has drawn.
  await page.waitForTimeout(250);
  return (await commits()) - before;
}

test("with a room beside the list and nobody typing, the window draws nothing while it sits there (#511)", async ({ page }) => {
  await page.clock.install({ time: START });
  await open(page);
  await room(page, "general").click();
  await grown(page);
  await expect(page.getByRole("log")).toContainText("Putting it on now.");
  expect(await drawsWhileIdle(page)).toBe(0);
});

test("while a room shows beside the list you're in it; folded away, you're around again", async ({ page }) => {
  await open(page);
  await room(page, "general").click();
  await grown(page);
  await expect.poll(() => placedIn(page)).toBe("r-general");
  await page.getByRole("button", { name: "Fold back to your list" }).click();
  await expect.poll(() => placedIn(page)).toBeNull();
});

test("folding shrinks the window to the list and keeps the tabs; unfolding brings them back as they were", async ({ page }) => {
  await open(page);
  await room(page, "general").click();
  await grown(page);
  await dm(page, "Jules").click();
  await expect(showing(page)).toHaveAccessibleName(/^DM with Jules(, preview)?$/);

  // The fold button is at the conversations' own edge: folding takes it away,
  // so a second click can't land on the list's close button.
  const fold = page.getByRole("button", { name: "Fold back to your list" });
  const edge = await fold.boundingBox();
  const list = await page.locator("[data-screen='list']").boundingBox();
  expect((edge?.x ?? 0) >= (list?.width ?? Infinity)).toBe(true);
  await fold.click();
  await expect(page.getByRole("tab")).toHaveCount(0);
  await expect.poll(() => sizes(page)).toEqual(["size 1120x820", "size 340x820"]);
  await page.setViewportSize({ width: 340, height: 820 });

  // Neutral: amber is for something new, like a DM nobody has read, and this is only a way back.
  const unfold = page.getByRole("button", { name: "Show your conversations" });
  await expect(unfold).toHaveAttribute("data-tone", "filled");
  await unfold.click();
  await expect(page.getByRole("tab")).toHaveText([/general/, /Jules/]);
  await expect(showing(page)).toHaveAccessibleName(/^DM with Jules(, preview)?$/);
  await expect.poll(() => sizes(page)).toEqual(["size 1120x820", "size 340x820", "size 1120x820"]);
});

test("a maximized window keeps its size to fold and unfold", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 820 });
  await open(page, "?one&maximized");
  await room(page, "general").click();
  await expect(showing(page)).toHaveAccessibleName("#general");
  await page.getByRole("button", { name: "Fold back to your list" }).click();
  await expect(page.getByRole("tab")).toHaveCount(0);
  await page.getByRole("button", { name: "Show your conversations" }).click();
  await expect(showing(page)).toHaveAccessibleName("#general");
  await page.waitForTimeout(200);
  expect(await sizes(page)).toEqual([]);
});

test("closing the last tab folds back to the list, with nothing left to unfold", async ({ page }) => {
  await open(page);
  await room(page, "general").click();
  await grown(page);
  await page.getByRole("button", { name: "Close #general" }).click();
  await expect(page.getByRole("tab")).toHaveCount(0);
  await expect.poll(() => sizes(page)).toEqual(["size 1120x820", "size 340x820"]);
  await expect(page.getByRole("button", { name: "Show your conversations" })).toHaveCount(0);
  await expect.poll(() => placedIn(page)).toBeNull();
});

test("too narrow for both, the conversation takes the window, and its fold button goes back to the list", async ({ page }) => {
  // A narrow tile: the desktop didn't give the window the room it asked for.
  await open(page);
  await room(page, "general").click();
  await expect(showing(page)).toHaveAccessibleName("#general");
  await expect(page.locator("[data-screen='list']")).toBeHidden();
  const pane = await page.locator(".nx-side").boundingBox();
  expect(pane?.width).toBe(340);
  await page.getByRole("button", { name: "Fold back to your list" }).click();
  await expect(page.locator("[data-screen='list']")).toBeVisible();
});

test("a person's card opened from the list sits over the list, not over the conversation", async ({ page }) => {
  await open(page);
  await room(page, "general").click();
  await grown(page);
  const dave = page.getByRole("list", { name: "People here" }).locator(":scope > li").filter({ hasText: "Dave" });
  await dave.hover();
  await dave.getByRole("button", { name: "Dave's card" }).click();
  const card = await page.getByRole("dialog", { name: "Dave" }).boundingBox();
  const list = await page.locator("[data-screen='list']").boundingBox();
  expect(card).not.toBeNull();
  expect((card?.x ?? 0) + (card?.width ?? 0)).toBeLessThanOrEqual((list?.x ?? 0) + (list?.width ?? 0));
});

// A person clicked in the list opens in a preview tab (#351): looking around
// doesn't pile up tabs, and typing in one keeps it.
test("a person opened from the list is a preview: the next person takes its tab, and typing keeps it (#351)", async ({ page }) => {
  await open(page);
  await room(page, "general").click();
  await grown(page);
  const tabs = page.getByRole("tab");
  await dm(page, "Jules").click();
  await expect(tabs).toHaveText([/general/, /Jules/]);
  await expect(showing(page)).toHaveAccessibleName("DM with Jules, preview");
  await expect(page.locator(".k-tab[data-preview='yes'] .k-tab-title")).toHaveCSS("font-style", "italic");
  // Somebody you've never talked with: the DM is made, and takes Jules's place.
  await dm(page, "Callie").click();
  await expect(tabs).toHaveText([/general/, /Callie/]);
  await expect(showing(page)).toHaveAccessibleName("DM with Callie, preview");
  // Typing keeps it, so the next person gets a tab of their own.
  await box(page).pressSequentially("hey");
  await expect(showing(page)).toHaveAccessibleName("DM with Callie");
  await expect(page.locator(".k-tab[data-preview='yes']")).toHaveCount(0);
  await dm(page, "Jules").click();
  await expect(tabs).toHaveText([/general/, /Callie/, /Jules/]);
  // A room is never a preview.
  await room(page, "weekend-plans").click();
  await expect(tabs).toHaveText([/general/, /Callie/, /Jules/, /weekend-plans/]);
});

test("the list marks what's showing beside it: a room's row, or the person whose DM it is (#351)", async ({ page }) => {
  await open(page);
  const person = (name: string) => page.getByRole("list", { name: "People here" }).locator(":scope > li").filter({ hasText: name });
  const general = page.getByRole("list", { name: "Rooms" }).locator(":scope > li").filter({ hasText: "general" });
  await dm(page, "Jules").click();
  await grown(page);
  await expect(person("Jules")).toHaveAttribute("data-selected", "yes");
  await expect(general).not.toHaveAttribute("data-selected", "yes");
  await room(page, "general").click();
  await expect(general).toHaveAttribute("data-selected", "yes");
  await expect(person("Jules")).not.toHaveAttribute("data-selected", "yes");
  // Folded away, nothing is showing, so nothing is marked.
  await page.getByRole("button", { name: "Fold back to your list" }).click();
  await expect(page.locator("[data-screen='list'] li[data-selected='yes']")).toHaveCount(0);
});

// A one-to-one DM beside the list is its person (#351): their card on top,
// the conversation under it.
test("a one-to-one DM beside the list opens on their card: their name, where they are, their whole status, their fields and Knock (#351)", async ({ page }) => {
  await open(page);
  await dm(page, "Jules").click();
  await grown(page);
  const head = page.locator(".nx-pane-head[data-person='yes']");
  await expect(head.locator(".nx-pane-title [data-kit='Name']")).toHaveText("Jules");
  await expect(head.locator(".nx-pane-where")).toHaveText("in #general");
  await expect(head.locator(".nx-pane-sub")).toHaveText("speakers: finally set up");
  await expect(head.locator(".nx-person-fields dt")).toHaveText([/listening to/i]);
  await expect(head.getByRole("button", { name: "Knock" })).toBeEnabled();
  // Nothing in it is cut off: it takes the lines it needs.
  const clipped = await head.evaluate((node) =>
    [...node.querySelectorAll<HTMLElement>(".nx-pane-sub, .nx-person-fields dd, .nx-pane-title")].filter((one) => one.scrollWidth > one.clientWidth + 1).length,
  );
  expect(clipped).toBe(0);
  // A room keeps its one line.
  await room(page, "general").click();
  await expect(page.locator(".nx-pane-head[data-kind='room']")).toHaveCSS("height", "40px");
  await expect(page.locator(".nx-pane-head[data-person='yes']")).toHaveCount(0);
});

test("in their card, a refused knock says why in place of their status, whole, and never Knocked (#351, #288)", async ({ page }) => {
  await open(page, "?one&limit");
  await dm(page, "Jules").click();
  await grown(page);
  const head = page.locator(".nx-pane-head[data-person='yes']");
  await head.getByRole("button", { name: "Knock" }).click();
  const said = head.getByRole("status");
  await expect(said).toHaveText("Three knocks this hour. You can knock again in 20 minutes.");
  expect(await said.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await expect(head.getByRole("button", { name: "Knock" })).not.toHaveText("Knocked");
});

test("moves between tabs and closes them from the keyboard, even while typing", async ({ page }) => {
  await open(page);
  await room(page, "general").click();
  await grown(page);
  await dm(page, "Jules").click();
  await room(page, "weekend-plans").click();
  await expect(showing(page)).toHaveAccessibleName("#weekend-plans");
  await box(page).click();
  await page.keyboard.press("Control+Tab");
  await expect(showing(page)).toHaveAccessibleName("#general");
  await page.keyboard.press("Control+Shift+Tab");
  await expect(showing(page)).toHaveAccessibleName("#weekend-plans");
  await page.keyboard.press("Control+PageUp");
  await expect(showing(page)).toHaveAccessibleName(/^DM with Jules(, preview)?$/);
  await page.keyboard.press("Alt+1");
  await expect(showing(page)).toHaveAccessibleName("#general");
  await page.keyboard.press("Alt+9");
  await expect(showing(page)).toHaveAccessibleName("#weekend-plans");
  await page.keyboard.press("Control+Shift+PageUp");
  await expect(page.getByRole("tab")).toHaveText([/general/, /weekend-plans/, /Jules/]);
  await page.keyboard.press("Control+Shift+PageDown");
  await expect(page.getByRole("tab")).toHaveText([/general/, /Jules/, /weekend-plans/]);
  await page.keyboard.press("Control+w");
  await expect(page.getByRole("tab")).toHaveText([/general/, /Jules/]);
  await expect(showing(page)).toHaveAccessibleName(/^DM with Jules(, preview)?$/);
});

test("pops the showing tab out into its own window, and its draft goes with it", async ({ page }) => {
  await open(page);
  await room(page, "general").click();
  await grown(page);
  await dm(page, "Jules").click();
  await page.getByRole("tab", { name: "#general" }).click();
  await box(page).click();
  await page.keyboard.type("half a thought");
  await page.getByRole("button", { name: "Open in its own window" }).click();
  await expect
    .poll(async () => (await did(page)).filter((line) => line.startsWith("next_open_conversation")))
    .toEqual([`next_open_conversation:${JSON.stringify({ server: HOME, room: "r-general", kind: "room", message: null, watch: null })}`]);
  await expect(page.getByRole("tab")).toHaveText([/Jules/]);
  const left = await page.evaluate((key) => window.localStorage.getItem(key), `linger.next.handoff.${HOME}#r-general`);
  expect(JSON.parse(left ?? "{}")).toMatchObject({ text: "half a thought" });
});

test("a conversation back from its own window opens beside the list, with its draft", async ({ page }) => {
  await open(page);
  await page.evaluate((key) => window.localStorage.setItem(key, JSON.stringify({ text: "still typing", at: Date.now() })), `linger.next.handoff.${HOME}#d-jules`);
  // Its window's Back beside your list, as the owner hears it.
  await expect
    .poll(async () => {
      await page.evaluate((server) => window.core?.ask("next:intent", { kind: "tabs", server, roomId: "d-jules" }), HOME);
      return page.getByRole("tab", { name: "DM with Jules", selected: true }).count();
    })
    .toBe(1);
  await expect(box(page)).toHaveValue("still typing");
  // Taken once: it isn't waiting to turn up again.
  expect(await page.evaluate((key) => window.localStorage.getItem(key), `linger.next.handoff.${HOME}#d-jules`)).toBeNull();
});

test("switching to windows moves every tab into its own window, the one showing last, and folds", async ({ page }) => {
  await open(page);
  await room(page, "general").click();
  await grown(page);
  await room(page, "weekend-plans").click();
  await dm(page, "Jules").click();
  await box(page).click();
  await page.keyboard.type("for jules");
  // Already beside the list: nothing moves.
  await page.evaluate(() => window.core?.ask("next:intent", { kind: "conversations", mode: "tabs" }));
  await page.waitForTimeout(300);
  await expect(page.getByRole("tab")).toHaveCount(3);
  await page.evaluate(() => window.core?.ask("next:intent", { kind: "conversations", mode: "windows" }));
  await expect(page.getByRole("tab")).toHaveCount(0);
  const rooms = (await did(page))
    .filter((line) => line.startsWith("next_open_conversation"))
    .map((line) => (JSON.parse(line.slice("next_open_conversation:".length)) as { room: string }).room);
  expect(rooms).toEqual(["r-general", "r-plans", "d-jules"]);
  const left = await page.evaluate((key) => window.localStorage.getItem(key), `linger.next.handoff.${HOME}#d-jules`);
  expect(JSON.parse(left ?? "{}")).toMatchObject({ text: "for jules" });
  await expect.poll(() => sizes(page)).toEqual(["size 1120x820", "size 340x820"]);
});

test("the tabs and the fold come back after a restart as they were left", async ({ page }) => {
  await open(page);
  await room(page, "general").click();
  await grown(page);
  await dm(page, "Jules").click();
  await expect(page.getByRole("tab")).toHaveCount(2);
  await page.reload();
  await settled(page);
  await expect(page.getByRole("tab")).toHaveText([/general/, /Jules/]);
  await expect(showing(page)).toHaveAccessibleName(/^DM with Jules(, preview)?$/);
  // Folded, it comes back folded, with them kept.
  await page.getByRole("button", { name: "Fold back to your list" }).click();
  await page.reload();
  await settled(page);
  await expect(page.locator("[data-screen='list']")).toBeVisible();
  await expect(page.getByRole("tab")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Show your conversations" })).toBeVisible();
});

test("a half-typed line outlasts its tab and a restart, and goes once it's sent (decision 11)", async ({ page }) => {
  await open(page);
  await room(page, "general").click();
  await grown(page);
  await dm(page, "Jules").click();
  await page.getByRole("tab", { name: "#general" }).click();
  await box(page).fill("see you at the");
  await page.getByRole("button", { name: "Close #general" }).click();
  await expect(page.getByRole("tab", { name: "#general" })).toHaveCount(0);
  await room(page, "general").click();
  await expect(page.getByRole("tab", { name: "#general", selected: true })).toBeVisible();
  await expect(box(page)).toHaveValue("see you at the");
  await page.reload();
  await settled(page);
  await expect(page.getByRole("tab", { name: "#general", selected: true })).toBeVisible();
  await expect(box(page)).toHaveValue("see you at the");
  await box(page).fill("see you at the porch");
  await box(page).press("Enter");
  await expect(box(page)).toHaveValue("");
  expect(await page.evaluate(() => localStorage.getItem("linger.next.drafts"))).toBeNull();
});

test("with several servers, a tab carries its server's stripe and name, and the header says which", async ({ page }) => {
  await page.setViewportSize({ width: 1120, height: 820 });
  await open(page, "");
  // Every server starts folded (#712): open each as you'd go to it.
  await page.locator(".nx-srv-toggle").nth(0).click();
  await page.getByRole("list", { name: "Rooms on The Good Company" }).getByRole("button", { name: /^#general\b/ }).click();
  await page.locator(".nx-srv-toggle").nth(1).click();
  await page.getByRole("list", { name: "Rooms on Ashen Lanterns" }).getByRole("button").first().click();
  await expect(showing(page)).toHaveAccessibleName(/, Ashen Lanterns$/);
  await expect(page.getByRole("tab", { name: "#general, The Good Company" })).toBeVisible();
  const stripes = await page.locator(".k-tab[data-stripe='yes']").evaluateAll((tabs) => tabs.map((tab) => getComputedStyle(tab).getPropertyValue("--tab-stripe").trim()));
  const palette = await page.evaluate(() => ["amber", "violet"].map((key) => getComputedStyle(document.documentElement).getPropertyValue(`--name-${key}`).trim()));
  expect(stripes).toEqual(palette);
  await expect(page.locator(".nx-pane-server")).toHaveText("Ashen Lanterns");
});

test("with one server, tabs and headers say nothing about servers", async ({ page }) => {
  await open(page);
  await room(page, "general").click();
  await grown(page);
  await expect(page.getByRole("tab", { name: "#general" })).toBeVisible();
  await expect(page.locator(".k-tab[data-stripe='yes']")).toHaveCount(0);
  await expect(page.locator(".nx-pane-server")).toHaveCount(0);
});

test("a brand new DM opened beside the list waits for its conversation rather than vanishing", async ({ page }) => {
  await open(page);
  await grown(page);
  // A banner for a DM the server has only just made: the list hears of it after.
  await expect
    .poll(async () => {
      await page.evaluate((server) => window.core?.banner({ server, room: "d-dave", message: "m000001" }), HOME);
      return page.locator(".nx-side").count();
    })
    .toBe(1);
  await page.evaluate((server) =>
    window.core?.frame(server, { op: "presence.update", d: { user_id: "u-eli", state: "away", room_id: null, away_message: "back soon" } } as never),
  HOME);
  await page.evaluate((server) =>
    window.core?.frame(server, {
      op: "room.create",
      d: { id: "d-dave", slug: "d-dave", name: "", topic: null, kind: "dm", member_ids: ["u-matt", "u-dave"], position: 0, archived_at: null, last_message_id: null },
    } as never),
  HOME);
  await expect(showing(page)).toHaveAccessibleName("DM with Dave");
});

test("a room you've left keeps only its newest page, and you come back to the newest (CONV-14)", async ({ page }) => {
  await open(page, "?one&many=600");
  await room(page, "general").click();
  await grown(page);
  const log = page.getByRole("log");
  const newest = page.getByRole("button", { name: "Back to the newest" });
  await expect(page.locator('[data-message="m000016"]')).toBeVisible();
  // Read back a few pages.
  const olderPages = async () => (await did(page)).filter((line) => line.startsWith("history r-general?limit=100&before=")).length;
  await expect
    .poll(
      async () => {
        await log.evaluate((node) => {
          node.scrollTop = 0;
        });
        return olderPages();
      },
      { timeout: 20_000 },
    )
    .toBeGreaterThanOrEqual(4);
  const heldHeight = await log.evaluate((node) => node.scrollHeight);
  // Somewhere else, and back.
  await room(page, "listening-room").click();
  await expect(showing(page)).toHaveAccessibleName("#listening-room");
  await page.getByRole("tab", { name: "#general" }).click();
  await expect(page.locator('[data-message="m000016"]')).toBeVisible();
  await expect(newest).toHaveCount(0);
  const backHeight = await log.evaluate((node) => node.scrollHeight);
  expect(backHeight).toBeLessThan(heldHeight / 2);
});

const foot = (page: Page) => page.getByRole("navigation", { name: "Media and search" });
const searchBox = (page: Page) => page.getByRole("textbox", { name: "Search", exact: true });

test("Media and Search open as tabs beside the list, and a search hit opens its conversation there, at the message", async ({ page }) => {
  await open(page);
  await foot(page).getByRole("button", { name: "Media" }).click();
  await grown(page);
  await expect(page.getByRole("tab", { name: "Media", selected: true })).toBeVisible();
  await expect(page.getByRole("tabpanel", { name: "Media" })).toBeVisible();
  // Media and Search don't put you in a room.
  await page.waitForTimeout(200);
  expect((await placedIn(page)) ?? null).toBeNull();
  await foot(page).getByRole("button", { name: "Search" }).click();
  await expect(page.getByRole("tab", { name: "Search", selected: true })).toBeVisible();
  await searchBox(page).fill("khruangbin");
  await page.getByRole("tabpanel", { name: "Search" }).getByText("Khruangbin", { exact: false }).first().click();
  // Another tab, beside the others, around the message.
  await expect(showing(page)).toHaveAccessibleName("#general");
  await expect(page.getByRole("tab")).toHaveText([/Media/, /Search/, /general/]);
  await expect.poll(async () => (await did(page)).filter((line) => /^history r-general\?around=/.test(line)).length).toBe(1);
  await expect.poll(() => placedIn(page)).toBe("r-general");
  // Back to Search: as it was left, the words and what they found.
  await page.getByRole("tab", { name: "Search" }).click();
  await expect(searchBox(page)).toHaveValue("khruangbin");
  await expect(page.getByRole("tabpanel", { name: "Search" }).getByText("Khruangbin", { exact: false }).first()).toBeVisible();
});

test("Ctrl+K opens Search beside the list, and puts the cursor back in its box when asked again", async ({ page }) => {
  await open(page);
  await room(page, "general").click();
  await grown(page);
  await box(page).click();
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("tab", { name: "Search", selected: true })).toBeVisible();
  await expect(searchBox(page)).toBeFocused();
  await page.getByRole("tab", { name: "#general" }).click();
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("tab", { name: "Search", selected: true })).toBeVisible();
  await expect(searchBox(page)).toBeFocused();
  await expect(page.getByRole("tab")).toHaveCount(2);
});

test("a Media tab pops out into its own window, and comes back when that window asks", async ({ page }) => {
  await open(page);
  await foot(page).getByRole("button", { name: "Media" }).click();
  await grown(page);
  await page.getByRole("button", { name: "Open in its own window" }).click();
  await expect.poll(async () => (await did(page)).filter((line) => line.startsWith("next_open_tool"))).toEqual([`next_open_tool:${JSON.stringify({ which: "media" })}`]);
  await expect(page.getByRole("tab")).toHaveCount(0);
  // Its window's Back beside your list, as the owner hears it.
  await page.evaluate(() => window.core?.ask("next:intent", { kind: "tool", which: "media" }));
  await expect(page.getByRole("tab", { name: "Media", selected: true })).toBeVisible();
});

test("with each in its own window, Media and Search open in windows of their own, and switching there moves their tabs too", async ({ page }) => {
  await open(page);
  await foot(page).getByRole("button", { name: "Search" }).click();
  await grown(page);
  await room(page, "general").click();
  await expect(page.getByRole("tab")).toHaveCount(2);
  await page.evaluate(() => window.core?.ask("next:intent", { kind: "conversations", mode: "windows" }));
  await expect(page.getByRole("tab")).toHaveCount(0);
  await expect.poll(async () => (await did(page)).filter((line) => /^next_open_(tool|conversation)/.test(line)).map((line) => line.split(":")[0])).toEqual([
    "next_open_tool",
    "next_open_conversation",
  ]);
  // From now on, Media opens a window of its own.
  await page.setViewportSize({ width: 340, height: 820 });
  await foot(page).getByRole("button", { name: "Media" }).click();
  await expect.poll(async () => (await did(page)).filter((line) => line.startsWith("next_open_tool")).at(-1)).toBe(`next_open_tool:${JSON.stringify({ which: "media" })}`);
  await expect(page.getByRole("tab")).toHaveCount(0);
});

test("Media and Search tabs come back after a restart with the rest", async ({ page }) => {
  await open(page);
  await room(page, "general").click();
  await grown(page);
  await foot(page).getByRole("button", { name: "Media" }).click();
  await expect(page.getByRole("tab")).toHaveText([/general/, /Media/]);
  await page.reload();
  await settled(page);
  await expect(page.getByRole("tab")).toHaveText([/general/, /Media/]);
  await expect(page.getByRole("tab", { name: "Media", selected: true })).toBeVisible();
});

const line = (page: Page) => page.getByRole("separator", { name: "Width of your list" });
const listWide = async (page: Page) => (await page.locator("[data-screen='list']").boundingBox())?.width;

/** Drag the line between the list and the conversations by `by` pixels. */
async function drag(page: Page, by: number) {
  const box = await line(page).boundingBox();
  const x = box?.x ?? 0;
  const y = (box?.y ?? 0) + 400;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + by, y, { steps: 5 });
  await page.mouse.up();
}

test("dragging the line beside the list resizes the list; the window keeps its size, and folds back to the new width", async ({ page }) => {
  await open(page);
  await room(page, "general").click();
  await grown(page);
  await expect(line(page)).toHaveAttribute("aria-valuenow", "340");
  await drag(page, 100);
  await expect(line(page)).toHaveAttribute("aria-valuenow", "440");
  expect(await listWide(page)).toBe(440);
  // The window didn't change size: the conversations took what was left.
  expect(await sizes(page)).toEqual(["size 1120x820"]);
  await page.getByRole("button", { name: "Fold back to your list" }).click();
  await expect.poll(() => sizes(page)).toEqual(["size 1120x820", "size 440x820"]);
  // And unfolds to the same whole: the list as dragged, the conversations as left.
  await page.setViewportSize({ width: 440, height: 820 });
  await page.getByRole("button", { name: "Show your conversations" }).click();
  await expect.poll(() => sizes(page)).toEqual(["size 1120x820", "size 440x820", "size 1120x820"]);
});

test("the line moves from the keyboard too, is kept after a restart, and Enter puts it back", async ({ page }) => {
  await open(page);
  await room(page, "general").click();
  await grown(page);
  await line(page).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(line(page)).toHaveAttribute("aria-valuenow", "372");
  await page.reload();
  await settled(page);
  await expect(line(page)).toHaveAttribute("aria-valuenow", "372");
  expect(await listWide(page)).toBe(372);
  await line(page).focus();
  await page.keyboard.press("Enter");
  await expect(line(page)).toHaveAttribute("aria-valuenow", "340");
});

test("a list dragged wide is squeezed, not lost, when the window gets narrower", async ({ page }) => {
  await open(page);
  await room(page, "general").click();
  await grown(page);
  await drag(page, 200);
  await expect(line(page)).toHaveAttribute("aria-valuenow", "540");
  // Narrower: the conversation keeps its room, and the list gives way.
  await page.setViewportSize({ width: 900, height: 820 });
  await expect(line(page)).toHaveAttribute("aria-valuenow", "480");
  // Wider again: back to where it was dragged.
  await page.setViewportSize({ width: 1120, height: 820 });
  await expect(line(page)).toHaveAttribute("aria-valuenow", "540");
});


// Something from a server that can't be drawn (#509). One throw while
// drawing used to take the whole list window down with it: every server's
// connection, voice, and the conversations beside the list.

/** Past the furthest time a date can hold (8.64e15 ms either side of 1970). */
const NO_DATE = 9e15;

/** A line in #general from Eli, as the server sends it. */
function said(id: string, extra: Record<string, unknown> = {}) {
  return { id, room_id: "r-general", author_id: "u-eli", body: "", reply_to: null, attachments: [], reactions: [], pinned_at: null, edited_at: null, deleted_at: null, created_at: Date.now(), ...extra };
}

/** A gateway frame from The Good Company. */
async function send(page: Page, op: string, d: unknown) {
  await page.evaluate(([server, op_, d_]) => window.core?.frame(server, { op: op_, d: d_ } as never), [HOME, op, d] as const);
}

test("a message, a voice line, a poll's line and a message of the day from a time no date can hold draw with no time, and the window stays up (#509)", async ({ page }) => {
  await open(page);
  await grown(page);
  await room(page, "general").click();
  await expect(page.getByRole("log")).toContainText("Putting it on now.");

  await send(page, "message.create", said("m900200", { body: "Sent from the far future.", created_at: NO_DATE }));
  await send(page, "message.create", said("m900201", { author_id: "u-jules", body: "joined voice", voice_join: true, created_at: NO_DATE }));
  await send(page, "message.create", said("m900202", { body: "Poll closed", created_at: NO_DATE, poll_closed: { poll_id: "m000016", question: "Pizza or tacos?", winners: ["Tacos"] } }));
  const motd = { text: "Raid night Friday at 8.", set_by: "u-eli", set_at: NO_DATE };
  await send(page, "room.update", { id: "r-general", slug: "general", name: "general", topic: "Good company. No hurry.", kind: "room", member_ids: null, position: 0, archived_at: null, last_message_id: "m000016", motd });

  // The list and the conversation are both still there, everything drawn.
  await expect(page.locator("[data-screen='list']")).toBeVisible();
  await expect(room(page, "weekend-plans")).toBeVisible();
  const log = page.getByRole("log");
  await expect(log).toContainText("Sent from the far future.");
  await expect(log).toContainText("joined voice");
  await expect(log).toContainText("Poll closed: “Pizza or tacos?” Tacos won.");
  await expect(page.getByRole("note", { name: "Message of the day" })).toContainText("Raid night Friday at 8.");
  await expect(page.getByText("couldn't be shown")).toHaveCount(0);

  // Each says nothing about when, rather than something wrong.
  await expect(log.locator("[data-message='m900200'] .nx-msg-time")).toHaveText("");
  await expect(log.locator("[data-message='m900200'] .nx-msg-time")).not.toHaveAttribute("datetime");
  await expect(log.locator(".nx-quiet[data-join] .nx-msg-time")).toHaveText("");
  await expect(log.locator(".nx-quiet[data-poll-closed] .nx-msg-time")).toHaveText("");
  await expect(page.locator(".nx-motd-by")).toHaveText("Message of the day, set by Eli");
});

test("a conversation that can't be drawn says so in its place; the list, the tabs and the other conversations carry on, and Try again draws it once it can (#509)", async ({ page }) => {
  await open(page);
  await grown(page);
  await room(page, "listening-room").click();
  await expect(page.getByRole("log")).toContainText("Nobody talk to me.");
  await room(page, "general").click();
  await expect(page.getByRole("log")).toContainText("Putting it on now.");

  // A poll's closing line with no winners at all: never what Linger's server
  // sends, but what a server running other code, or a damaged database,
  // might. Drawing it throws, as any drawing bug would.
  const broken = said("m900300", { body: "Poll closed", poll_closed: { poll_id: "m000016", question: "Pizza or tacos?", winners: null } });
  await send(page, "message.create", broken);

  const general = page.getByRole("tabpanel", { name: "#general" });
  await expect(general.getByText("This conversation couldn't be shown.")).toBeVisible();
  await expect(general.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(page.getByRole("log")).toHaveCount(0);

  // The list, the tabs and the other conversation are still there, and work.
  await expect(page.locator("[data-screen='list']")).toBeVisible();
  await expect(room(page, "weekend-plans")).toBeVisible();
  await page.getByRole("tab", { name: "#listening-room" }).click();
  await expect(page.getByRole("log")).toContainText("Nobody talk to me.");
  await expect(page.getByText("This conversation couldn't be shown.")).toHaveCount(0);

  // Back on #general it still can't be drawn, so it still says so.
  await page.getByRole("tab", { name: "#general" }).click();
  await expect(general.getByText("This conversation couldn't be shown.")).toBeVisible();

  // Mended, Try again draws it.
  await send(page, "message.update", { ...broken, poll_closed: { poll_id: "m000016", question: "Pizza or tacos?", winners: ["Tacos"] } });
  await general.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("log")).toContainText("Poll closed: “Pizza or tacos?” Tacos won.");
  await expect(page.getByText("This conversation couldn't be shown.")).toHaveCount(0);
});

// Leaving a group DM (#565): its ⋯ menu on its row in the list and in its
// header, one calm question, and then it's gone from the list and its tab
// with it. The fake server answers as a real one does: `dm.remove`.
const group = (page: Page) => page.getByRole("list", { name: "Rooms" }).locator(":scope > li").filter({ hasText: "Eli and Sam" });
const leaving = (page: Page) => page.getByRole("dialog", { name: "Leave Eli and Sam" });

test("a group's ⋯ in the list leaves it after one question, and its row and tab go (#565)", async ({ page }) => {
  await open(page);
  await group(page).getByRole("button", { name: /^Eli and Sam/ }).click();
  await grown(page);
  await expect(showing(page)).toHaveAccessibleName(/Eli and Sam/);

  await group(page).hover();
  await group(page).getByRole("button", { name: "More for Eli and Sam" }).click();
  await expect(page.getByRole("menu").locator("[data-kit='MenuItem']")).toHaveText(["Leave this group…"]);
  // Its menu open, the ⋯ stays where it was opened from.
  await page.mouse.move(900, 600);
  await expect(group(page).getByRole("button", { name: "More for Eli and Sam" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Leave this group…" }).click();

  const ask = leaving(page);
  await expect(ask.getByRole("heading")).toHaveText("Leave this group?");
  await expect(ask.getByRole("listitem")).toHaveText([
    "It goes from your list, on every device you use.",
    "Nobody can add you back, but anyone in it can start a new one with you.",
    "The others see that you left, and keep what you said.",
  ]);
  // It opens on Stay, so a stray Enter doesn't leave.
  await expect(ask.getByRole("button", { name: "Stay" })).toBeFocused();
  await ask.getByRole("button", { name: "Leave", exact: true }).click();

  await expect(group(page)).toHaveCount(0);
  await expect(ask).toHaveCount(0);
  // Its tab was the only one, so the conversations fold back to the list.
  await expect(page.getByRole("tab")).toHaveCount(0);
  expect((await did(page)).filter((line) => line.startsWith("leave "))).toEqual(["leave d-eli-sam"]);
});

test("a group's header has the same ⋯, Stay changes nothing, and a one-to-one DM has none (#565)", async ({ page }) => {
  await open(page);
  await room(page, "general").click();
  await grown(page);
  await group(page).getByRole("button", { name: /^Eli and Sam/ }).click();
  const head = page.locator(".nx-pane-head[data-kind='dm']");
  const more = head.getByRole("button", { name: "More for Eli and Sam" });

  await more.click();
  await page.getByRole("menuitem", { name: "Leave this group…" }).click();
  await leaving(page).getByRole("button", { name: "Stay" }).click();
  await expect(leaving(page)).toHaveCount(0);
  await expect(more).toBeFocused();
  expect((await did(page)).filter((line) => line.startsWith("leave "))).toEqual([]);

  await more.click();
  await page.getByRole("menuitem", { name: "Leave this group…" }).click();
  await leaving(page).getByRole("button", { name: "Leave", exact: true }).click();
  // Its tab closes and #general's shows; the list loses its row.
  await expect(page.getByRole("tab")).toHaveText([/general/]);
  await expect(showing(page)).toHaveAccessibleName("#general");
  await expect(group(page)).toHaveCount(0);

  // A one-to-one DM is that friend's row, and isn't left.
  await dm(page, "Jules").click();
  await expect(page.locator(".nx-pane-head[data-person='yes']")).toBeVisible();
  await expect(page.locator(".nx-pane-head").getByRole("button", { name: /^More for/ })).toHaveCount(0);
});

test("a leave the server refuses says why, and the group stays (#565)", async ({ page }) => {
  await open(page, "?one&leavefails");
  await group(page).hover();
  await group(page).getByRole("button", { name: "More for Eli and Sam" }).click();
  await page.getByRole("menuitem", { name: "Leave this group…" }).click();
  await leaving(page).getByRole("button", { name: "Leave", exact: true }).click();
  await expect(leaving(page).getByRole("alert")).toHaveText("The server couldn't do that just now. Try again in a moment.");
  await expect(group(page)).toHaveCount(1);
  await leaving(page).getByRole("button", { name: "Stay" }).click();
  await expect(leaving(page)).toHaveCount(0);
});

test("somebody else leaving is a quiet grey line, nothing new, and the group stays a group with the two of you (#565)", async ({ page }) => {
  await open(page);
  await group(page).getByRole("button", { name: /^Eli and Sam/ }).click();
  await grown(page);
  await expect(page.getByRole("log")).toContainText("deal");
  // Sam leaves, as the server tells the people still in it: the DM as it is
  // now, then the line.
  await page.evaluate(() => {
    const server = "https://good-company.example";
    window.core?.frame(server, {
      op: "room.update",
      d: { id: "d-eli-sam", slug: "d-eli-sam", name: "d-eli-sam", topic: null, kind: "dm", member_ids: ["u-matt", "u-eli"], position: 0, archived_at: null, last_message_id: "m000030", someone_left: true },
    } as never);
    window.core?.frame(server, {
      op: "message.create",
      d: { id: "m000030z", room_id: "d-eli-sam", author_id: "u-sam", body: "left", reply_to: null, attachments: [], reactions: [], pinned_at: null, edited_at: null, deleted_at: null, created_at: Date.now(), left: true },
    } as never);
  });

  const line = page.locator("[data-left]");
  await expect(line).toHaveText(/^Sam left/);
  await expect(line.locator(".nx-quiet-words")).toHaveCSS("color", await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--text-muted)";
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }));
  await expect(line.locator("time")).toBeVisible();
  // Nothing to press on it, and it isn't something new.
  await expect(line.getByRole("button")).toHaveCount(0);
  const row = page.getByRole("list", { name: "Rooms" }).locator(":scope > li").filter({ hasText: /^Eli$/ });
  await expect(row).toHaveCount(1);
  await expect(row).not.toHaveAttribute("data-fresh", "yes");
  // Down to Eli and you, it's still a group: with the rooms, never Eli's
  // row; its header and tab a group's, not Eli's card or Knock; and it can
  // still be left.
  await expect(page.getByRole("list", { name: "People here" }).locator(":scope > li").filter({ hasText: "Eli" })).not.toHaveAttribute("data-selected", "yes");
  const head = page.locator(".nx-pane-head[data-kind='dm']");
  await expect(head).not.toHaveAttribute("data-person", "yes");
  await expect(head.getByRole("button", { name: "Knock" })).toHaveCount(0);
  await expect(showing(page).locator("[data-kit='Marker']")).toHaveCount(0);
  await expect(head.getByRole("button", { name: "More for Eli" })).toBeVisible();
});

test("your own name is under People, and opens your DM with yourself (#1129)", async ({ page }) => {
  await open(page, "?one&selfdm");
  await grown(page);
  const you = dm(page, "Matt, you");
  await expect(you).toBeVisible();
  // Pointed at, it has your card and no Knock.
  await you.hover();
  const row = page.getByRole("listitem").filter({ has: page.getByRole("button", { name: /^Matt, you/ }) });
  await expect(row.getByRole("button", { name: "Your card" })).toBeVisible();
  await expect(row.getByRole("button", { name: /Knock/ })).toHaveCount(0);
  // And keeps no room for one: your words are cut for one button, not two.
  await expect(row).toHaveAttribute("data-actions", "1");

  await you.click();
  await expect(showing(page)).toHaveAccessibleName(/Matt/);
  await expect(page.getByText("This is the start of your DM with yourself.")).toBeVisible();
  const pane = page.getByRole("tabpanel");
  await expect(pane.getByRole("button", { name: /Knock|Join voice/ })).toHaveCount(0);
  await expect(box(page)).toHaveAttribute("placeholder", "Say something to yourself");

  // From another device: it arrives, and your row stays unlit.
  await page.evaluate((server) => {
    window.core?.frame(server, {
      op: "message.create",
      d: { id: "m000900", room_id: "d-me", author_id: "u-matt", body: "from my phone", reply_to: null, attachments: [], reactions: [], pinned_at: null, edited_at: null, deleted_at: null, created_at: Date.now() },
    } as never);
  }, HOME);
  await expect(page.getByRole("log")).toContainText("from my phone");
  await expect(you).not.toHaveAccessibleName(/wrote to you/);

  // Nobody else is in it to be told you're typing.
  await box(page).fill("the wifi password");
  await page.waitForTimeout(300);
  expect((await did(page)).filter((line) => line.includes('"op":"typing.start"'))).toEqual([]);
});

test("your card opens from your own row, with Edit profile (#1129)", async ({ page }) => {
  await open(page, "?one&selfdm");
  await dm(page, "Matt, you").hover();
  await page.getByRole("button", { name: "Your card" }).click();
  const card = page.getByRole("dialog", { name: "Matt" });
  await expect(card.getByText("This is how friends see you")).toBeVisible();
  await expect(card.getByRole("button", { name: "Edit profile" })).toBeVisible();
  await expect(card.getByRole("button", { name: /Knock|Message/ })).toHaveCount(0);
});

test("a server from before leaves you out of People (#1129)", async ({ page }) => {
  await open(page);
  await expect(dm(page, "Eli")).toBeVisible();
  await expect(dm(page, "Matt, you")).toHaveCount(0);
});
