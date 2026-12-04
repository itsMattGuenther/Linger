import { expect, type Page } from "@playwright/test";
import { finger } from "./finger";
import { openReal, type Person, type Real, test } from "./real-server";
import { cutOff, sticksOut } from "./phone-edges";
import { still } from "./still";

// Boards on the phone (#992, SPEC §4.15, §4.21), in the real list window
// opened as the phone's one window (`?shell=phone`), at a phone's size, on a
// real Linger server (real-server.ts). One screen over another: the list,
// a board's posts over it, a post over those, and Back goes back down
// through them, the title bar's, Android's and an iPhone's swipe alike.
// Sam acts over plain HTTP, as somebody on another computer would.

test.use({ viewport: { width: 411, height: 914 } });

/** What an iPhone's web view says it is (core/phone.ts): the page swipes back itself (#697). */
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

let named = 0;
/** A board name no other test on this worker's server has. */
const ownName = (name: string) => `${name} ${(named += 1)}`;

/** A board of this test's own, made by the host. */
async function board(real: Real, name: string): Promise<string> {
  const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 24)}-${named}`;
  const made = (await real.ask(real.host, "POST", "/boards", { slug, name, topic: "Raid guides and builds." })) as { id: string };
  return made.id;
}

/** Somebody starts a post: answers the opening's id. */
async function posts(real: Real, who: Person, boardId: string, title: string, body: string): Promise<string> {
  return ((await real.ask(who, "POST", `/rooms/${boardId}/messages`, { title, body })) as { id: string }).id;
}

async function replies(real: Real, who: Person, boardId: string, post: string, body: string): Promise<string> {
  return ((await real.ask(who, "POST", `/rooms/${boardId}/messages`, { post_id: post, body })) as { id: string }).id;
}

/** A long post, its fourteenth reply the one to find, read up to its second already. */
async function longPost(real: Real, you: Person, name: string) {
  const id = await board(real, name);
  const post = await posts(real, real.sam, id, "Long story", "Chapter one.");
  const long = "It went on, and on, past the river and the old mill and the bridge that washed out, and nobody minded. ".repeat(4);
  const lines: string[] = [];
  for (let line = 1; line <= 16; line++) {
    lines.push(await replies(real, real.sam, id, post, line === 14 ? "And then the zeppelin arrived." : `Line ${line} of the story. ${long}`));
  }
  await real.ask(you, "PUT", `/rooms/${id}/posts/${post}/read`, { last_read_id: lines[1] });
  return { id, post, zeppelin: lines[13] ?? "" };
}

/** The phone's list window, as `who`, signed in to the real server. */
async function phone(page: Page, real: Real, who: Person, query = "") {
  await openReal(page, real, who, `&shell=phone${query}`);
  await page.evaluate(() => document.fonts.ready);
}

/**
 * Linger started by a tapped notification about `room` at `message`: the
 * phone's window, which opens on that conversation rather than the list,
 * so nothing waits for the list to show (`openReal` does).
 */
async function tappedOpen(page: Page, real: Real, who: Person, room: string, message: string, query = "") {
  await page.route("**/api/v1/**", async (route) => {
    const asked = new URL(route.request().url());
    await route.fulfill({ response: await route.fetch({ url: `http://127.0.0.1:${real.port}${asked.pathname}${asked.search}` }) });
  });
  await page.goto(`/tests/fixtures/next-real.html?ws=${real.port}&refresh=${encodeURIComponent(who.refresh)}&shell=phone&tap=${room},${message}${query}`);
}

const list = (page: Page) => page.locator("[data-screen='list']");
const screen = (page: Page) => page.locator("[data-screen='chat']");
const title = (page: Page) => screen(page).locator(".k-titlebar");
const back = (page: Page) => screen(page).getByRole("button", { name: "Back", exact: true });
const rooms = (page: Page) => page.getByRole("list", { name: "Rooms" });
const rowName = (name: string) => new RegExp(`^${name}, a board`);
/** The board's row in the list, whose weight says whether anything on it is new: in Rooms, or under More rooms. */
const boardItem = (page: Page, name: string) =>
  page
    .getByRole("list", { name: /^(Rooms|More rooms)$/ })
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name: rowName(name) }) });
const postList = (page: Page, name: string) => page.getByRole("region", { name: `Posts in ${name}` });
const postRow = (page: Page, board: string, title: string) => postList(page, board).getByRole("button", { name: new RegExp(`^${title}\\b`) });
const box = (page: Page) => page.getByRole("combobox", { name: /^(Message|Add|Write)/ });

/**
 * A place's row on the list. A worker's server is shared by its tests and
 * next-boards.spec.ts's, and once it has more than eight boards with
 * something new, a quiet place folds under More rooms, as any quiet room past
 * eight does: then More rooms is opened, and the row is found in either.
 */
async function rowOf(page: Page, row: RegExp) {
  const more = page.getByRole("button", { name: /^More rooms/ });
  await expect(rooms(page).getByRole("button", { name: row }).or(more).first()).toBeVisible();
  if ((await more.count()) > 0 && (await more.getAttribute("aria-expanded")) !== "true") await more.click();
  return page.getByRole("list", { name: /^(Rooms|More rooms)$/ }).getByRole("button", { name: row });
}

const openGeneral = async (page: Page) => (await rowOf(page, /^#general\b/)).click();
const openBoard = async (page: Page, name: string) => (await rowOf(page, rowName(name))).click();

/** The post open at the zeppelin, marked, past "you left off here" and the post's top. */
async function landsOnZeppelin(page: Page, zeppelin: string) {
  await expect(screen(page).getByRole("heading", { name: "Long story" })).toBeVisible();
  const log = page.getByRole("log", { name: "Messages in “Long story”" });
  await expect(log.locator(`[data-message="${zeppelin}"]`)).toHaveAttribute("data-flash", "yes");
  await expect(log.getByText("And then the zeppelin arrived.")).toBeInViewport();
  await expect(log.getByText("Chapter one.")).not.toBeInViewport();
}

test("a board opens as a screen of its posts, a post over it, and Back goes back down through them", async ({ page, real }) => {
  const you = await real.join("Robin");
  const name = ownName("Guides");
  const id = await board(real, name);
  await posts(real, real.sam, id, "Older guide", "From before.");
  await posts(real, real.sam, id, "Bow builds", "Here's mine.");
  await phone(page, real, you);

  await openBoard(page, name);
  await expect(postList(page, name)).toBeVisible();
  await expect(list(page)).toBeHidden();
  // The bar is the way back and the board, with New post: no tabs.
  await expect(title(page)).toContainText(name);
  await expect(title(page).getByRole("button", { name: "New post" })).toBeVisible();
  await expect(screen(page).getByRole("tablist")).toHaveCount(0);
  await expect(postRow(page, name, "Bow builds")).toBeVisible();
  expect(await sticksOut(page), "a board's posts").toEqual([]);

  await postRow(page, name, "Older guide").click();
  await expect(screen(page).getByRole("heading", { name: "Older guide" })).toBeVisible();
  await expect(page.getByRole("log", { name: "Messages in “Older guide”" })).toContainText("From before.");
  // The bar's Back is the way back to the posts: the post has no second one.
  await expect(screen(page).getByRole("button", { name: `Back to ${name}` })).toHaveCount(0);
  await expect(title(page)).toContainText(name);
  await expect(screen(page).getByRole("button", { name: "More for Older guide" })).toBeVisible();
  expect(await sticksOut(page), "inside a post").toEqual([]);

  await back(page).click();
  await expect(postList(page, name)).toBeVisible();
  await expect(screen(page).getByRole("heading", { name: "Older guide" })).toHaveCount(0);
  await back(page).click();
  await expect(list(page)).toBeVisible();
  await expect(screen(page)).toHaveCount(0);

  // Opened again, it's the board's posts, not the post left last.
  await openBoard(page, name);
  await expect(postList(page, name)).toBeVisible();
});

test("Android's Back goes from a post to the board's posts, then to the list, then leaves Linger", async ({ page, real }) => {
  const you = await real.join("Robin");
  const name = ownName("Raids");
  const id = await board(real, name);
  await posts(real, real.sam, id, "Thursday", "Tanks first.");
  await phone(page, real, you);

  await openBoard(page, name);
  await postRow(page, name, "Thursday").click();
  await expect(screen(page).getByRole("heading", { name: "Thursday" })).toBeVisible();

  expect(await page.evaluate(() => window.real?.back())).toBe(true);
  await expect(postList(page, name)).toBeVisible();
  expect(await page.evaluate(() => window.real?.back())).toBe(true);
  await expect(list(page)).toBeVisible();
  await expect(screen(page)).toHaveCount(0);
  // Nothing open: nobody listens, and Android does what it does with Back.
  expect(await page.evaluate(() => window.real?.back())).toBe(false);
});

test("two Backs at once from a post go to the board's posts and then the list, not the posts twice", async ({ page, real }) => {
  const you = await real.join("Robin");
  const name = ownName("Quick");
  const id = await board(real, name);
  await posts(real, real.sam, id, "Twice", "Back, back.");
  await phone(page, real, you);

  await openBoard(page, name);
  await postRow(page, name, "Twice").click();
  await expect(screen(page).getByRole("heading", { name: "Twice" })).toBeVisible();
  // Both before the window is drawn again: the second asks what the first left.
  expect(await page.evaluate(() => [window.real?.back(), window.real?.back()])).toEqual([true, true]);
  await expect(list(page)).toBeVisible();
  await expect(screen(page)).toHaveCount(0);
});

test("New post asks for a title and the first message, opens the post, and Back is the board's posts", async ({ page, real }) => {
  const you = await real.join("Robin");
  const name = ownName("Recipes");
  const id = await board(real, name);
  await phone(page, real, you);

  await openBoard(page, name);
  await expect(postList(page, name)).toContainText(`Nothing's been posted on ${name} yet.`);
  await title(page).getByRole("button", { name: "New post" }).click();
  const titleBox = page.getByRole("textbox", { name: "Title" });
  await expect(titleBox).toBeVisible();
  expect(await sticksOut(page), "New post").toEqual([]);

  // Back from New post is the board's posts too, and the title waits there.
  expect(await page.evaluate(() => window.real?.back())).toBe(true);
  await expect(postList(page, name)).toBeVisible();
  await title(page).getByRole("button", { name: "New post" }).click();
  await titleBox.fill("Sourdough");
  await box(page).click();
  await page.keyboard.type("Feed the starter the night before.");
  await page.keyboard.press("Enter");

  await expect(screen(page).getByRole("heading", { name: "Sourdough" })).toBeVisible();
  await expect.poll(async () => ((await real.ask(real.sam, "GET", `/rooms/${id}/posts`)) as { title: string }[]).map((post) => post.title)).toEqual(["Sourdough"]);
  await back(page).click();
  await expect(postRow(page, name, "Sourdough")).toBeVisible();
  await back(page).click();
  await expect(list(page)).toBeVisible();
});

test("a new reply makes its post bold on the board's posts, and the board's row bold in the list", async ({ page, real }) => {
  const you = await real.join("Robin");
  const name = ownName("Builds");
  const id = await board(real, name);
  const quiet = await posts(real, real.sam, id, "Quiet one", "Nothing to see.");
  const busy = await posts(real, real.sam, id, "Busy one", "Talk here.");
  await phone(page, real, you);

  // Read both, and come back to the posts: nothing new.
  await openBoard(page, name);
  const opening = { "Quiet one": quiet, "Busy one": busy };
  for (const [post, at] of Object.entries(opening)) {
    await postRow(page, name, post).click();
    await expect(page.getByRole("log", { name: `Messages in “${post}”` }).locator(`[data-message="${at}"]`)).toBeVisible();
    // Read once it's on screen: the server has your place in it.
    await expect
      .poll(async () => ((await real.ask(you, "GET", `/rooms/${id}/posts`)) as { id: string; read_id?: string | null }[]).find((one) => one.id === at)?.read_id ?? null)
      .toBe(at);
    await back(page).click();
  }
  await expect(postRow(page, name, "Quiet one")).not.toHaveAttribute("data-fresh", "yes");
  await expect(postRow(page, name, "Busy one")).not.toHaveAttribute("data-fresh", "yes");

  // Sam replies to the quiet one while you look at the posts: it's bold, and on top.
  await replies(real, real.sam, id, quiet, "Actually, one thing.");
  await expect(postRow(page, name, "Quiet one")).toHaveAttribute("data-fresh", "yes");
  await expect(postList(page, name).getByRole("button").first()).toHaveAccessibleName(/^Quiet one\b/);
  await expect(postRow(page, name, "Busy one")).not.toHaveAttribute("data-fresh", "yes");

  // Back on the list, a reply to the other makes the board's row bold.
  await back(page).click();
  await rowOf(page, rowName(name));
  await expect(boardItem(page, name)).not.toHaveAttribute("data-fresh", "yes");
  await replies(real, real.sam, id, busy, "And another.");
  await expect(boardItem(page, name)).toHaveAttribute("data-fresh", "yes");
});

// A tapped notification opens its conversation at once, as the tap comes,
// even before the server has said `ready`. On a board the post at the reply
// opens inside it once the server has, because until then a board can't be
// told from a room: never after you've left it (#992 review).
test("a notification tapped before Linger started opens the board at once, then the post at the reply, and Back is the board's posts", async ({ page, real }) => {
  const you = await real.join("Robin");
  const name = ownName("Lore");
  const { id, zeppelin } = await longPost(real, you, name);
  await tappedOpen(page, real, you, id, zeppelin, "&holdready");
  // The server hasn't answered yet, and the tapped conversation is already the screen.
  await expect(screen(page)).toBeVisible();
  await expect(list(page)).toBeHidden();
  await page.evaluate(() => window.real?.ready());

  await landsOnZeppelin(page, zeppelin);
  await back(page).click();
  await expect(postList(page, name)).toBeVisible();
  await back(page).click();
  await expect(list(page)).toBeVisible();
});

test("Back from a tapped board before the server answers: the post doesn't open there later", async ({ page, real }) => {
  const you = await real.join("Robin");
  const name = ownName("Tales");
  const { id, zeppelin } = await longPost(real, you, name);
  const general = ((await real.ask(real.host, "GET", "/rooms")) as { id: string; slug: string }[]).find((one) => one.slug === "general")?.id ?? "";
  let looked = false;
  page.on("request", (request) => {
    if (request.url().includes(`/messages/${zeppelin}`)) looked = true;
  });
  // A notification about #general started Linger, and one about the board's
  // reply came straight after: the board is over #general, so the
  // conversation side stays open under it once Back takes it off.
  await tappedOpen(page, real, you, general, "", "&holdready");
  await expect(screen(page)).toBeVisible();
  await page.evaluate(([room, message]) => window.real?.tap(room ?? "", message ?? null), [id, zeppelin]);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await back(page).click();
  await expect(screen(page)).toBeVisible();

  await page.evaluate(() => window.real?.ready());
  await expect(title(page)).toContainText("general");
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  // The landing was let go, never looked up, and the board opened again is on its posts.
  expect(looked).toBe(false);
  await page.evaluate(([room]) => window.real?.tap(room ?? "", null), [id]);
  await expect(postList(page, name)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Long story" })).toHaveCount(0);
});

test("a notification about a room tapped before Linger started opens the room at once, then lands on the message", async ({ page, real }) => {
  const you = await real.join("Robin");
  const room = await real.ask(real.host, "GET", "/rooms");
  const general = (room as { id: string; slug: string }[]).find((one) => one.slug === "general")?.id ?? "";
  const said = (await real.ask(real.sam, "POST", `/rooms/${general}/messages`, { body: "Tapped from the shade" })) as { id: string };
  await tappedOpen(page, real, you, general, said.id, "&holdready");
  await expect(screen(page)).toBeVisible();
  await expect(list(page)).toBeHidden();
  await page.evaluate(() => window.real?.ready());

  await expect(title(page)).toContainText("general");
  await expect(page.locator(`[data-message="${said.id}"]`)).toHaveAttribute("data-flash", "yes");
});

/**
 * #general with a link to the long post's zeppelin, and that reply's lookup
 * (which post it's in) held until the test lets it go: `answer()` does, and
 * waits until the page has its answer and has drawn what it set off.
 */
async function linkHeldBack(page: Page, real: Real, zeppelin: string) {
  const general = ((await real.ask(real.host, "GET", "/rooms")) as { id: string; slug: string }[]).find((one) => one.slug === "general")?.id ?? "";
  const link = `${new URL(page.url()).origin}/message/${zeppelin}`;
  await real.ask(real.sam, "POST", `/rooms/${general}/messages`, { body: link });
  await openGeneral(page);
  const card = page.getByRole("log", { name: /#general$/ }).locator(`.nx-linkcard[title="${link}"]`);
  await expect(card).toContainText("“Long story” on");
  const waiting: (() => void)[] = [];
  await page.route(`**/api/v1/messages/${zeppelin}*`, async (route) => {
    await new Promise<void>((go) => waiting.push(go));
    const asked = new URL(route.request().url());
    await route.fulfill({ response: await route.fetch({ url: `http://127.0.0.1:${real.port}${asked.pathname}${asked.search}` }) });
  });
  await card.click();
  await expect.poll(() => waiting.length).toBeGreaterThan(0);
  return async () => {
    const answered = page.waitForResponse((response) => response.url().includes(`/messages/${zeppelin}`));
    for (const go of waiting.splice(0)) go();
    await answered;
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  };
}

// A link's post is found by asking the server which post the reply is in.
// Its answer lands only if nothing has happened in the board's tab since
// (#992 review): a late one never takes you back somewhere you'd left.
test("Back, and the board opened again, before a link's post is found: the board stays on its posts", async ({ page, real }) => {
  const you = await real.join("Robin");
  const name = ownName("Letters");
  const { id, zeppelin } = await longPost(real, you, name);
  await phone(page, real, you);
  const answer = await linkHeldBack(page, real, zeppelin);
  await expect(postList(page, name)).toBeVisible();

  // Back to #general, and the board again over it (a notification about the
  // board, with no message), all before the answer comes.
  await back(page).click();
  await expect(title(page)).toContainText("general");
  await page.evaluate((board) => window.real?.tap(board, null), id);
  await expect(postList(page, name)).toBeVisible();
  await answer();

  await expect(postList(page, name)).toBeVisible();
  await expect(screen(page).getByRole("heading", { name: "Long story" })).toHaveCount(0);
  await back(page).click();
  await expect(title(page)).toContainText("general");
});

test("another post opened before a link's post is found: you stay in the one you chose", async ({ page, real }) => {
  const you = await real.join("Robin");
  const name = ownName("Diaries");
  const { id, zeppelin } = await longPost(real, you, name);
  await posts(real, real.sam, id, "Another day", "Elsewhere.");
  await phone(page, real, you);
  const answer = await linkHeldBack(page, real, zeppelin);

  await postRow(page, name, "Another day").click();
  await expect(screen(page).getByRole("heading", { name: "Another day" })).toBeVisible();
  await answer();

  await expect(screen(page).getByRole("heading", { name: "Another day" })).toBeVisible();
  await expect(screen(page).getByRole("heading", { name: "Long story" })).toHaveCount(0);
  await back(page).click();
  await expect(postList(page, name)).toBeVisible();
});

test("a notification tapped while Linger is open opens the post at the reply, over what was showing", async ({ page, real }) => {
  const you = await real.join("Robin");
  const name = ownName("Sagas");
  const { id, zeppelin } = await longPost(real, you, name);
  await phone(page, real, you);
  await openGeneral(page);
  await expect(title(page)).toContainText("general");

  await page.evaluate(([room, message]) => window.real?.tap(room ?? "", message ?? null), [id, zeppelin]);
  await landsOnZeppelin(page, zeppelin);
  await back(page).click();
  await expect(postList(page, name)).toBeVisible();
  await back(page).click();
  await expect(title(page)).toContainText("general");
});

test("a reply's link, tapped in a room, opens the board at the post, at the reply; Back is the posts, then the room", async ({ page, real }) => {
  const you = await real.join("Robin");
  const name = ownName("Notes");
  const { zeppelin } = await longPost(real, you, name);
  await phone(page, real, you);
  const general = ((await real.ask(real.host, "GET", "/rooms")) as { id: string; slug: string }[]).find((one) => one.slug === "general")?.id ?? "";
  const link = `${new URL(page.url()).origin}/message/${zeppelin}`;
  await real.ask(real.sam, "POST", `/rooms/${general}/messages`, { body: link });

  await openGeneral(page);
  const card = page.getByRole("log", { name: /#general$/ }).locator(`.nx-linkcard[title="${link}"]`);
  await expect(card).toContainText(`“Long story” on ${name}`);
  await still(card);
  expect(await sticksOut(page), "the card").toEqual([]);
  await card.click();

  await landsOnZeppelin(page, zeppelin);
  await back(page).click();
  await expect(postList(page, name)).toBeVisible();
  await back(page).click();
  await expect(title(page)).toContainText("general");
  await back(page).click();
  await expect(list(page)).toBeVisible();
});

// The narrowest phones are 320 wide (#688), and words grow to twice the
// usual with the phone's text size and Linger's own (#690). A board's long
// names and titles still fit their lines and the screen.
test.describe("on a phone 320 wide, at twice the text size (#688, #690)", () => {
  test.use({ viewport: { width: 320, height: 568 } });

  test("a board's posts, a post and New post fit, words cut off nowhere", async ({ page, real }) => {
    const you = await real.join("Robin");
    const name = ownName("Dungeon and raid guides for the new season");
    const id = await board(real, name);
    const long = await posts(real, real.sam, id, "Every boss in the new raid, with what each healer should watch for", "Start here.");
    await replies(real, real.sam, id, long, "And the second boss, finally.");
    await real.ask(real.host, "POST", `/messages/${long}/pin`);
    await phone(page, real, you);
    // What followTextSize sets from the phone's text size at its largest (core/phone.ts).
    await page.evaluate(() => document.documentElement.style.setProperty("--text-scale", "2"));

    await openBoard(page, name);
    await expect(postRow(page, name, "Every boss")).toBeVisible();
    expect(await cutOff(page), "a board's posts").toEqual([]);
    expect(await sticksOut(page), "a board's posts").toEqual([]);

    await postRow(page, name, "Every boss").click();
    await expect(page.getByText("And the second boss, finally.")).toBeVisible();
    expect(await cutOff(page), "inside a post").toEqual([]);
    expect(await sticksOut(page), "inside a post").toEqual([]);
    await back(page).click();

    await title(page).getByRole("button", { name: "New post" }).click();
    await page.getByRole("textbox", { name: "Title" }).fill("Mount farming routes, from the easiest to the ones that take all week");
    expect(await cutOff(page), "New post").toEqual([]);
    expect(await sticksOut(page), "New post").toEqual([]);
  });
});

// An iPhone has no Back of its own: a finger swiped in from the left edge
// goes back (#697), one screen at a time here too. Chromium is the only
// engine a test can move a finger in (finger.ts), with the iPhone's web view
// named by its user agent.
test.describe("on an iPhone, a swipe in from the left edge goes back through a board (#697)", () => {
  test.use({ isMobile: true, hasTouch: true, userAgent: IPHONE });
  test.skip(({ browserName }) => browserName !== "chromium", "Only Chromium lets a test put a finger down and move it");

  /** Which screen a person sees at (x, y): the first under it, or "covered" when something without one paints over it. */
  const shown = (page: Page, x: number, y: number) =>
    page.evaluate(
      ({ x, y }) => {
        for (const element of document.elementsFromPoint(x, y)) {
          const screen = element.closest("[data-screen]");
          if (screen) return screen.getAttribute("data-screen");
          const paint = getComputedStyle(element).backgroundColor;
          if (paint !== "transparent" && paint !== "rgba(0, 0, 0, 0)") return "covered";
        }
        return null;
      },
      { x, y },
    );

  /** How far right of its place the screen over the list is drawn: it follows the finger. */
  const over = (page: Page) => page.locator(".nx-side").evaluate((element) => new DOMMatrix(getComputedStyle(element).transform).m41);

  /** A finger from the left edge, 200 pixels right, slowly enough never to be a flick; lifted unless `lift` is false. */
  async function swipe(page: Page, lift = true) {
    const touch = await finger(page);
    await touch.down({ x: 4, y: 500 });
    for (let step = 1; step <= 20; step += 1) {
      await touch.move({ x: 4 + step * 10, y: 500 });
      await page.waitForTimeout(40);
    }
    if (lift) await touch.up();
    return touch;
  }

  test("a post slides off to the board's posts, with no list under it, and the posts then slide off to the list", async ({ page, real }) => {
    const you = await real.join("Robin");
    const name = ownName("Swipes");
    const id = await board(real, name);
    await posts(real, real.sam, id, "Left edge", "Swipe me.");
    await phone(page, real, you);
    // Android's Back isn't listened for: the swipe is the iPhone's only way.
    await openBoard(page, name);
    expect(await page.evaluate(() => window.real?.back())).toBe(false);
    await postRow(page, name, "Left edge").click();
    await expect(screen(page).getByRole("heading", { name: "Left edge" })).toBeVisible();
    await still(page.getByRole("log", { name: "Messages in “Left edge”" }));

    // Under the post is the board's posts, which aren't drawn while it shows:
    // never the list, which would show and then be covered again.
    const held = await swipe(page, false);
    await expect.poll(() => over(page)).toBeCloseTo(200, 0);
    expect(await shown(page, 300, 500)).toBe("chat");
    expect(await shown(page, 100, 500)).not.toBe("list");
    await held.up();
    await expect(postList(page, name)).toBeVisible();
    await expect(page.locator("[data-swipe]")).toHaveCount(0);

    // From the posts, the list is under them, as under any screen straight over it.
    const again = await swipe(page, false);
    await expect.poll(() => over(page)).toBeCloseTo(200, 0);
    expect(await shown(page, 100, 500)).toBe("list");
    await again.up();
    await expect(list(page)).toBeVisible();
    await expect(screen(page)).toHaveCount(0);
  });
});
