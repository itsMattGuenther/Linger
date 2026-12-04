import { expect, type Page } from "@playwright/test";
import { openReal as open, type Real, test } from "./real-server";

// Boards on a computer (#990, SPEC §4.21), in the real list window on a real
// Linger server (real-server.ts): the server's own posts, places, pins and
// deletes, not a fake's. Each test lets a new person in, whose window it
// opens, and makes a board of its own. Sam acts over plain HTTP, as somebody
// on another computer would.

test.use({ viewport: { width: 1120, height: 820 } });

let boards = 0;
/** A board of this test's own, made by the host, with Sam's posts in it if any. */
async function board(real: Real, name: string): Promise<string> {
  boards += 1;
  const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${boards}`;
  const made = (await real.ask(real.host, "POST", "/boards", { slug, name, topic: "Raid guides and builds." })) as { id: string };
  return made.id;
}

/** Sam starts a post: answers the opening's id. */
async function samPosts(real: Real, boardId: string, title: string, body: string): Promise<string> {
  const said = (await real.ask(real.sam, "POST", `/rooms/${boardId}/messages`, { title, body })) as { id: string };
  return said.id;
}

async function samReplies(real: Real, boardId: string, post: string, body: string): Promise<string> {
  const said = (await real.ask(real.sam, "POST", `/rooms/${boardId}/messages`, { post_id: post, body })) as { id: string };
  return said.id;
}

const rooms = (page: Page) => page.getByRole("list", { name: "Rooms" });
const boardRow = (page: Page, name: string) => rooms(page).getByRole("button", { name: new RegExp(`^${name}, a board`) });
/** The board's row in the list, whose weight says whether anything on it is new. */
const boardItem = (page: Page, name: string) => rooms(page).locator("li").filter({ has: page.getByRole("button", { name: new RegExp(`^${name}, a board`) }) });
const posts = (page: Page, name: string) => page.getByRole("region", { name: `Posts in ${name}` });
const postRow = (page: Page, board: string, title: string) => posts(page, board).getByRole("button", { name: new RegExp(`^${title}\\b`) });
const box = (page: Page) => page.getByRole("combobox", { name: /^(Message|Add|Write)/ });

test("a person starts a post on a board, and it's on the server with its title and opening", async ({ page, real }) => {
  const you = await real.join("Robin");
  const id = await board(real, "Guides");
  await open(page, real, you);

  await boardRow(page, "Guides").click();
  await expect(posts(page, "Guides")).toContainText("Nothing's been posted on Guides yet.");
  await page.getByRole("button", { name: "New post" }).click();
  await page.getByRole("textbox", { name: "Title" }).fill("Raid comps for Thursday");
  await box(page).click();
  await page.keyboard.type("Tanks first, then healers.");
  await page.keyboard.press("Enter");

  // The post opens, its title on top and the opening under it.
  await expect(page.getByRole("heading", { name: "Raid comps for Thursday" })).toBeVisible();
  await expect(page.getByText("Tanks first, then healers.")).toBeVisible();
  const held = (await real.ask(real.sam, "GET", `/rooms/${id}/posts`)) as { title: string; author_id: string }[];
  expect(held.map((post) => [post.title, post.author_id])).toEqual([["Raid comps for Thursday", you.id]]);
});

test("a reply goes into the post it's written in, and back on the board the post is on top", async ({ page, real }) => {
  const you = await real.join("Robin");
  const id = await board(real, "Builds");
  const older = await samPosts(real, id, "Older guide", "From before.");
  const opening = await samPosts(real, id, "Bow builds", "Here's mine.");
  void older;
  await open(page, real, you);

  await boardRow(page, "Builds").click();
  await postRow(page, "Builds", "Older guide").click();
  await expect(page.getByRole("heading", { name: "Older guide" })).toBeVisible();
  await box(page).click();
  await page.keyboard.type("Still good this season.");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Still good this season.")).toBeVisible();

  // The page shows a reply as it's sent, before the server has it: ask until it does.
  const stored = async () => {
    const replies = (await real.ask(real.sam, "GET", `/rooms/${id}/messages?post=${older}&limit=50`)) as { body: string; post_id?: string }[];
    return replies.find((one) => one.body === "Still good this season.")?.post_id ?? null;
  };
  await expect.poll(stored).toBe(older);

  await page.getByRole("button", { name: "Back to Builds" }).click();
  const order = posts(page, "Builds").getByRole("button");
  await expect(order.first()).toHaveAccessibleName(/^Older guide\b/);
  // Your own reply is something you've seen: that post isn't new for you.
  // The one you haven't opened still is.
  await expect(postRow(page, "Builds", "Older guide")).not.toHaveAttribute("data-fresh", "yes");
  await expect(postRow(page, "Builds", "Bow builds")).toHaveAttribute("data-fresh", "yes");
  expect(opening).not.toBe(older);
});

test("a post with something new is bold until it's opened, and the board's row goes back once its list is seen", async ({ page, real }) => {
  const you = await real.join("Robin");
  const id = await board(real, "Raids");
  await open(page, real, you);

  // Sam posts while you're in the list: the board's row goes bold.
  const quiet = await samPosts(real, id, "Quiet one", "Nothing to see.");
  const busy = await samPosts(real, id, "Busy one", "Talk here.");
  await expect(boardItem(page, "Raids")).toHaveAttribute("data-fresh", "yes");

  await boardRow(page, "Raids").click();
  // Looking at the list puts the row back; the posts stay bold until opened.
  await expect(boardItem(page, "Raids")).not.toHaveAttribute("data-fresh", "yes");
  await expect(postRow(page, "Raids", "Busy one")).toHaveAttribute("data-fresh", "yes");
  await expect(postRow(page, "Raids", "Quiet one")).toHaveAttribute("data-fresh", "yes");

  await postRow(page, "Raids", "Busy one").click();
  await expect(page.getByText("Talk here.")).toBeVisible();
  // Read once it's on screen: the server has your place in the one you
  // opened, and not in the other.
  await expect
    .poll(async () => {
      const held = (await real.ask(you, "GET", `/rooms/${id}/posts`)) as { id: string; read_id?: string | null }[];
      return held.map((post) => [post.id, post.read_id ?? null]);
    })
    .toEqual([
      [busy, busy],
      [quiet, null],
    ]);
  await page.getByRole("button", { name: "Back to Raids" }).click();
  await expect(postRow(page, "Raids", "Busy one")).not.toHaveAttribute("data-fresh", "yes");
  await expect(postRow(page, "Raids", "Quiet one")).toHaveAttribute("data-fresh", "yes");

  // Sam replies to the one you opened: bold again, and the board's row too
  // once you've left its list.
  await rooms(page).getByRole("button", { name: /^#general\b/ }).click();
  await samReplies(real, id, busy, "Anyone around?");
  await expect(boardItem(page, "Raids")).toHaveAttribute("data-fresh", "yes");
});

test("your own reply doesn't make the board bold for you, not even after Linger starts again", async ({ page, real }) => {
  const you = await real.join("Robin");
  const id = await board(real, "Recipes");
  const post = await samPosts(real, id, "Builds", "Post yours.");
  await open(page, real, you);

  await boardRow(page, "Recipes").click();
  await postRow(page, "Recipes", "Builds").click();
  await box(page).click();
  await page.keyboard.type("Mine's a bow build.");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Mine's a bow build.")).toBeVisible();
  // Off the board, to a room, so its row can show it.
  await rooms(page).getByRole("button", { name: /^#general\b/ }).click();
  await expect(boardItem(page, "Recipes")).not.toHaveAttribute("data-fresh", "yes");

  // The board's own place moves to your reply too, as nothing else on it was
  // new (PROTOCOL §4, "Read markers"), within the five seconds a place waits.
  // Asked until the server has the reply: the page shows it as it's sent.
  let mine: string | undefined;
  await expect
    .poll(async () => {
      const reply = (await real.ask(you, "GET", `/rooms/${id}/messages?post=${post}&limit=50`)) as { id: string; author_id: string }[];
      mine = reply.find((one) => one.author_id === you.id)?.id;
      return mine;
    })
    .toBeDefined();
  await expect.poll(async () => ((await real.ask(you, "GET", "/read")) as Record<string, string>)[id], { timeout: 10_000 }).toBe(mine);

  await page.reload();
  await expect(page.locator("[data-screen='list']")).toBeVisible();
  await expect.poll(async () => (await page.evaluate(() => document.body.dataset.did ?? "")).includes("ready "), { timeout: 15_000 }).toBe(true);
  await expect(boardRow(page, "Recipes")).toBeVisible();
  await expect(boardItem(page, "Recipes")).not.toHaveAttribute("data-fresh", "yes");
  expect(post).toBeTruthy();
});

test("the host deletes a post and every reply in it, after the question in the SPEC's words", async ({ page, real }) => {
  const you = await real.join("Robin");
  await real.ask(real.host, "PUT", `/users/${you.id}/cohost`);
  const id = await board(real, "Spam watch");
  const post = await samPosts(real, id, "Spam", "Buy things.");
  await samReplies(real, id, post, "Also spam.");
  await samPosts(real, id, "Keeper", "Stays.");
  await open(page, real, you);

  await boardRow(page, "Spam watch").click();
  await postRow(page, "Spam watch", "Spam").click();
  await page.getByRole("button", { name: "More for Spam" }).click();
  await page.getByRole("menuitem", { name: "Delete post and replies…" }).click();
  const asked = page.getByRole("group", { name: "Delete post and replies" });
  await expect(asked).toContainText("Delete this post and every reply in it? Everybody's replies go too, and this can't be undone.");
  await asked.getByRole("button", { name: "Delete post and replies" }).click();

  // Back on the board, where it's gone, and gone from the server.
  await expect(posts(page, "Spam watch")).toBeVisible();
  await expect(postRow(page, "Spam watch", "Keeper")).toBeVisible();
  await expect(postRow(page, "Spam watch", "Spam")).toHaveCount(0);
  const held = (await real.ask(real.sam, "GET", `/rooms/${id}/posts`)) as { title: string }[];
  expect(held.map((one) => one.title)).toEqual(["Keeper"]);
});

test("a member isn't offered Delete post and replies", async ({ page, real }) => {
  const you = await real.join("Robin");
  const id = await board(real, "Market");
  await samPosts(real, id, "Spam", "Buy things.");
  await open(page, real, you);
  await boardRow(page, "Market").click();
  await postRow(page, "Market", "Spam").click();
  await page.getByRole("button", { name: "More for Spam" }).click();
  await expect(page.getByRole("menuitem", { name: "Pin post" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /Delete post and replies/ })).toHaveCount(0);
});

test("a pinned post sits on top, for everybody, and its pin comes off the same way", async ({ page, real }) => {
  const you = await real.join("Robin");
  const id = await board(real, "Rules");
  const rules = await samPosts(real, id, "House rules", "Be kind.");
  await samPosts(real, id, "Newer talk", "Latest.");
  await open(page, real, you);

  await boardRow(page, "Rules").click();
  await expect(posts(page, "Rules").getByRole("button").first()).toHaveAccessibleName(/^Newer talk\b/);
  await postRow(page, "Rules", "House rules").click();
  await page.getByRole("button", { name: "More for House rules" }).click();
  await page.getByRole("menuitem", { name: "Pin post" }).click();
  await expect(page.getByText("Pinned", { exact: true })).toBeAttached();
  await page.getByRole("button", { name: "Back to Rules" }).click();
  await expect(posts(page, "Rules").getByRole("button").first()).toHaveAccessibleName(/^House rules, pinned\b/);
  const held = (await real.ask(real.sam, "GET", `/rooms/${id}/posts`)) as { id: string; pinned_at: number | null }[];
  expect(held[0]?.id).toBe(rules);
  expect(held[0]?.pinned_at).not.toBeNull();

  // Sam takes it off, on another computer: the list hears it.
  await real.ask(real.sam, "DELETE", `/messages/${rules}/pin`);
  await expect(posts(page, "Rules").getByRole("button").first()).toHaveAccessibleName(/^Newer talk\b/);
});

test("an app from before boards doesn't see them, and nothing breaks", async ({ page, real }) => {
  const you = await real.join("Robin");
  const id = await board(real, "Old app");
  await samPosts(real, id, "Raid comps", "Tanks first.");
  await open(page, real, you, "&old");
  await expect(rooms(page).getByRole("button", { name: /^#general\b/ })).toBeVisible();
  await expect(boardRow(page, "Old app")).toHaveCount(0);
  await samPosts(real, id, "Another", "Still nothing for it.");
  await expect(rooms(page).getByRole("button", { name: /^#general\b/ })).toBeVisible();
  await expect(boardRow(page, "Old app")).toHaveCount(0);
});

test("a search hit in a post opens the post at that message, not where you left off", async ({ page, real }) => {
  const you = await real.join("Robin");
  const id = await board(real, "Lore");
  const post = await samPosts(real, id, "Long story", "Chapter one.");
  const lines: string[] = [];
  const long = "It went on, and on, past the river and the old mill and the bridge that washed out, and nobody minded. ".repeat(4);
  for (let line = 1; line <= 16; line++) lines.push(await samReplies(real, id, post, line === 14 ? "And then the zeppelin arrived." : `Line ${line} of the story. ${long}`));
  // Read up to line 2 on another computer: the post is new, and would open there.
  await real.ask(you, "PUT", `/rooms/${id}/posts/${post}/read`, { last_read_id: lines[1] });
  await open(page, real, you);

  await page.getByRole("navigation", { name: "Media and search" }).getByRole("button", { name: "Search" }).click();
  await page.getByRole("textbox", { name: "Search", exact: true }).fill("zeppelin");
  const hit = page.getByRole("tabpanel", { name: "Search" }).getByRole("button", { name: /zeppelin/ });
  // The hit says which post it's in.
  await expect(hit).toHaveAccessibleName(/in “Long story”/);
  await hit.click();

  await expect(page.getByRole("heading", { name: "Long story" })).toBeVisible();
  const log = page.getByRole("log", { name: "Messages in “Long story”" });
  await expect(log.getByText("And then the zeppelin arrived.")).toBeInViewport();
  await expect(log.getByText(/^Line 3 of the story/)).not.toBeInViewport();
});

const search = async (page: Page, words: string) => {
  await page.getByRole("navigation", { name: "Media and search" }).getByRole("button", { name: "Search" }).click();
  await page.getByRole("textbox", { name: "Search", exact: true }).fill(words);
  return page.getByRole("tabpanel", { name: "Search" }).getByRole("button", { name: new RegExp(words) });
};

test("a post opened from a search hit has its title, its menu and its box, never a deleted post's", async ({ page, real }) => {
  const you = await real.join("Robin");
  const id = await board(real, "Builds");
  const post = await samPosts(real, id, "Frost mage", "Start with the talents.");
  await samReplies(real, id, post, "The blizzard rotation works.");
  // Fifty newer posts, so the board's first page of posts doesn't hold this
  // one's row: its header comes from the post itself. Five people post them,
  // since each may send ten messages in ten seconds.
  const posters = await Promise.all(["Ana", "Bo", "Cy", "Di", "Ed"].map((name) => real.join(name)));
  await Promise.all(
    posters.map(async (who, at) => {
      for (let one = 0; one < 10; one++) await real.ask(who, "POST", `/rooms/${id}/messages`, { title: `Build ${at * 10 + one}`, body: "Later." });
    }),
  );
  await open(page, real, you);

  await (await search(page, "blizzard")).click();
  await expect(page.getByRole("heading", { name: "Frost mage" })).toBeVisible();
  await expect(page.getByRole("button", { name: "More for Frost mage" })).toBeVisible();
  await expect(box(page)).toHaveAccessibleName("Message in “Frost mage”");
  await expect(page.getByText(/deleted post/i)).toHaveCount(0);
});

test("a post's draft goes along when its board's tab pops out, with the post, which the window opens", async ({ page, real }) => {
  const you = await real.join("Robin");
  const id = await board(real, "Plans");
  const post = await samPosts(real, id, "Saturday", "Who's in?");
  await open(page, real, you);

  await boardRow(page, "Plans").click();
  await postRow(page, "Plans", "Saturday").click();
  await box(page).click();
  await page.keyboard.type("half a thought");
  await page.getByRole("button", { name: "Open in its own window" }).click();
  await expect
    .poll(async () => ((await page.evaluate(() => document.body.dataset.did ?? "")).split("|")).filter((line) => line.startsWith("next_open_conversation")))
    .toEqual([`next_open_conversation:${JSON.stringify({ server: new URL(page.url()).origin, room: id, kind: "room", message: null, watch: null })}`]);
  // The post goes as its own field, not as a message to jump to: the window opens it where you left off.
  const left = await page.evaluate((key) => window.localStorage.getItem(key), `linger.next.handoff.${new URL(page.url()).origin}#${id}`);
  expect(JSON.parse(left ?? "{}")).toMatchObject({ text: "half a thought", post });
});

/** What a window of its own leaves as a board's tab comes back beside the list (core/handoff.ts). */
async function handBack(page: Page, boardId: string, handed: { text: string; post: string }) {
  await page.evaluate(
    ([key, text, post]) => window.localStorage.setItem(key, JSON.stringify({ text, at: Date.now(), post })),
    [`linger.next.handoff.${new URL(page.url()).origin}#${boardId}`, handed.text, handed.post] as const,
  );
}

test("a board's tab back from its own window opens its post, and the draft is that post's alone", async ({ page, real }) => {
  const you = await real.join("Robin");
  const id = await board(real, "Weekend");
  await samPosts(real, id, "Sunday", "Brunch?");
  const saturday = await samPosts(real, id, "Saturday", "Who's in?");
  await open(page, real, you);

  // A room beside it, so the side stays open once the board's tab closes.
  await rooms(page).getByRole("button", { name: /^#general\b/ }).click();
  await boardRow(page, "Weekend").click();
  await postRow(page, "Weekend", "Sunday").click();
  await expect(page.getByRole("heading", { name: "Sunday" })).toBeVisible();
  // Closed, the tab forgets Sunday: opened again, it's the board's list.
  await page.getByRole("button", { name: "Close Weekend, a board" }).click();
  await boardRow(page, "Weekend").click();
  await expect(postRow(page, "Weekend", "Saturday")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sunday" })).toHaveCount(0);
  // Sunday was the last post open in it, so a draft that went by the tab alone would land there.
  await postRow(page, "Weekend", "Sunday").click();
  await expect(page.getByRole("heading", { name: "Sunday" })).toBeVisible();
  await page.getByRole("button", { name: "Close Weekend, a board" }).click();

  await handBack(page, id, { text: "carried words", post: saturday });
  await boardRow(page, "Weekend").click();
  await expect(page.getByRole("heading", { name: "Saturday" })).toBeVisible();
  await expect(box(page)).toHaveValue("carried words");
  await page.getByRole("button", { name: "Back to Weekend" }).click();
  await postRow(page, "Weekend", "Sunday").click();
  await expect(page.getByRole("heading", { name: "Sunday" })).toBeVisible();
  await expect(box(page)).toHaveValue("");
});

test("carried words, once sent, don't come back when their post opens again", async ({ page, real }) => {
  const you = await real.join("Robin");
  const id = await board(real, "Errands");
  const post = await samPosts(real, id, "Groceries", "Milk?");
  await open(page, real, you);
  await rooms(page).getByRole("button", { name: /^#general\b/ }).click();

  await handBack(page, id, { text: "and eggs", post });
  await boardRow(page, "Errands").click();
  await expect(page.getByRole("heading", { name: "Groceries" })).toBeVisible();
  await expect(box(page)).toHaveValue("and eggs");
  await box(page).click();
  await page.keyboard.press("Enter");
  const log = page.getByRole("log", { name: "Messages in “Groceries”" });
  await expect(log.getByText("and eggs")).toBeVisible();
  await expect(box(page)).toHaveValue("");

  // The box is drawn again: after another tab, and when the post opens again. Still empty, here and on this computer.
  await rooms(page).getByRole("button", { name: /^#general\b/ }).click();
  await expect(page.getByRole("heading", { name: "Groceries" })).toHaveCount(0);
  await boardRow(page, "Errands").click();
  await expect(log.getByText("and eggs")).toBeVisible();
  await expect(box(page)).toHaveValue("");
  await page.getByRole("button", { name: "Back to Errands" }).click();
  await postRow(page, "Errands", "Groceries").click();
  await expect(log.getByText("and eggs")).toBeVisible();
  await expect(box(page)).toHaveValue("");
  const kept = await page.evaluate(() => Object.keys(JSON.parse(window.localStorage.getItem("linger.next.drafts") ?? "{}") as object));
  expect(kept.filter((conversation) => conversation.endsWith(`>${post}`))).toEqual([]);
});

test("a draft handed back to a post deleted whole shows in no box, and isn't kept here for it", async ({ page, real }) => {
  const you = await real.join("Robin");
  const id = await board(real, "Leftovers");
  const doomed = await samPosts(real, id, "Doomed", "Soon gone.");
  await samPosts(real, id, "Keeper", "Here to stay.");
  await real.ask(real.host, "DELETE", `/rooms/${id}/posts/${doomed}`);
  await open(page, real, you);

  await handBack(page, id, { text: "words for nothing", post: doomed });
  await boardRow(page, "Leftovers").click();
  await expect(page.getByRole("heading", { name: "Deleted post" })).toBeVisible();
  await page.getByRole("button", { name: "Back to Leftovers" }).click();
  await postRow(page, "Leftovers", "Keeper").click();
  await expect(page.getByRole("heading", { name: "Keeper" })).toBeVisible();
  await expect(box(page)).toHaveValue("");
  // This window doesn't keep the handed-back words for it. (Words the other
  // window kept for the post as they were typed stay kept, and are never
  // shown: a post that's gone has no box.)
  const kept = await page.evaluate(() => Object.keys(JSON.parse(window.localStorage.getItem("linger.next.drafts") ?? "{}") as object));
  expect(kept.filter((conversation) => conversation.endsWith(`>${doomed}`))).toEqual([]);
});

test("New post stays in its window when its board's tab pops out, and the tab forgets it", async ({ page, real }) => {
  const you = await real.join("Robin");
  const id = await board(real, "Ideas");
  await samPosts(real, id, "Old idea", "Still good.");
  await open(page, real, you);

  // A room beside it, so the side stays open once the board's tab is gone.
  await rooms(page).getByRole("button", { name: /^#general\b/ }).click();
  await boardRow(page, "Ideas").click();
  await page.getByRole("button", { name: "New post" }).click();
  await page.getByRole("textbox", { name: "Title" }).fill("Half a title");
  await box(page).click();
  await page.keyboard.type("half a body");
  await page.getByRole("button", { name: "Open in its own window" }).click();
  await expect
    .poll(async () => ((await page.evaluate(() => document.body.dataset.did ?? "")).split("|")).filter((line) => line.startsWith("next_open_conversation")))
    .toEqual([`next_open_conversation:${JSON.stringify({ server: new URL(page.url()).origin, room: id, kind: "room", message: null, watch: null })}`]);
  // Nothing goes along: the new window opens on the board's list.
  expect(await page.evaluate((key) => window.localStorage.getItem(key), `linger.next.handoff.${new URL(page.url()).origin}#${id}`)).toBeNull();

  // Opened here again, the tab is the board's list, and New post still holds what was typed.
  await boardRow(page, "Ideas").click();
  await expect(postRow(page, "Ideas", "Old idea")).toBeVisible();
  await page.getByRole("button", { name: "New post" }).click();
  await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("Half a title");
  await expect(box(page)).toHaveValue("half a body");
});

test("a post back from its own window opens where you left off in it, not at its top", async ({ page, real }) => {
  const you = await real.join("Robin");
  const long = "It went on, past the river and the old mill and the bridge that washed out, and nobody minded. ".repeat(4);
  /** A long post on a board of its own, read up to its tenth reply on another computer. Two people write it, each within their limit of ten messages. */
  const saga = async (name: string) => {
    const id = await board(real, name);
    const [one, two] = [await real.join(`${name} one`), await real.join(`${name} two`)];
    const post = ((await real.ask(one, "POST", `/rooms/${id}/messages`, { title: `${name} story`, body: `${name} begins.` })) as { id: string }).id;
    const lines: string[] = [];
    for (let line = 1; line <= 13; line++) lines.push(((await real.ask(line <= 6 ? one : two, "POST", `/rooms/${id}/messages`, { post_id: post, body: `Line ${line}. ${long}` })) as { id: string }).id);
    await real.ask(you, "PUT", `/rooms/${id}/posts/${post}/read`, { last_read_id: lines[9] });
    return { id, post };
  };
  const [first, second] = await Promise.all([saga("Saga"), saga("Epic")]);
  await open(page, real, you);
  const landsLeftOff = async (name: string) => {
    await expect(page.getByRole("heading", { name: `${name} story` })).toBeVisible();
    const log = page.getByRole("log", { name: `Messages in “${name} story”` });
    await expect(log.getByText("you left off here")).toBeInViewport();
    await expect(log.getByText(`${name} begins.`)).not.toBeInViewport();
  };

  // Beside a list that shows nothing yet: the side opens on it.
  await handBack(page, first.id, { text: "", post: first.post });
  await boardRow(page, "Saga").click();
  await landsLeftOff("Saga");
  // Beside a list already showing a tab: it opens as one more.
  await handBack(page, second.id, { text: "", post: second.post });
  await boardRow(page, "Epic").click();
  await landsLeftOff("Epic");
});

test("a post deleted whole says so in its tab, and New post goes back to the list when the board is archived", async ({ page, real }) => {
  const you = await real.join("Robin");
  const id = await board(real, "Notes");
  const doomed = await samPosts(real, id, "Doomed", "Soon gone.");
  await open(page, real, you);

  await boardRow(page, "Notes").click();
  await postRow(page, "Notes", "Doomed").click();
  await expect(page.getByRole("heading", { name: "Doomed" })).toBeVisible();
  await real.ask(real.host, "DELETE", `/rooms/${id}/posts/${doomed}`);
  await expect(page.getByRole("heading", { name: "Deleted post" })).toBeVisible();
  await expect(page.getByRole("log", { name: "Messages in a deleted post" })).toBeVisible();

  await page.getByRole("button", { name: "Back to Notes" }).click();
  await page.getByRole("button", { name: "New post" }).click();
  await page.getByRole("textbox", { name: "Title" }).fill("Never sent");
  await real.ask(real.host, "POST", `/rooms/${id}/archive`);
  await expect(page.getByText("Notes is archived. Its posts can be read, and it takes no new ones or replies.")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Title" })).toHaveCount(0);
  await expect(box(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New post" })).toHaveCount(0);
});

test("an archived board's post opens from a search hit, to be read, with no box", async ({ page, real }) => {
  const you = await real.join("Robin");
  const id = await board(real, "Archive");
  const post = await samPosts(real, id, "Old raid notes", "Bring potions.");
  await samReplies(real, id, post, "The gryphon fight needs fire resistance.");
  await real.ask(real.host, "POST", `/rooms/${id}/archive`);
  await open(page, real, you);

  // Not in the list, but a hit still opens it.
  await expect(boardRow(page, "Archive")).toHaveCount(0);
  const hit = await search(page, "gryphon");
  await expect(hit).toHaveAccessibleName(/in “Old raid notes”/);
  await hit.click();
  await expect(page.getByRole("heading", { name: "Old raid notes" })).toBeVisible();
  await expect(page.getByRole("log", { name: "Messages in “Old raid notes”" }).getByText("The gryphon fight needs fire resistance.")).toBeVisible();
  await expect(page.getByText("Archive is archived. Its posts can be read, and it takes no new ones or replies.")).toBeVisible();
  await expect(box(page)).toHaveCount(0);
  await page.getByRole("button", { name: "More for Old raid notes" }).click();
  await expect(page.getByRole("menuitem", { name: "Copy link" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Pin post" })).toHaveCount(0);
});
