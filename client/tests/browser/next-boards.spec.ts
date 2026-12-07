import { expect, type Page } from "@playwright/test";
import { openReal as open, type Person, type Real, test } from "./real-server";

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

/**
 * Open #general from the list. A worker's server is shared by its tests, and
 * once it has more than eight boards with something new in them, #general,
 * quiet, folds under More rooms, as any quiet room past eight does: then
 * it's opened from there.
 */
async function openGeneral(page: Page) {
  const row = /^#general\b/;
  const more = page.getByRole("button", { name: /^More rooms/ });
  await expect(rooms(page).getByRole("button", { name: row }).or(more).first()).toBeVisible();
  if ((await rooms(page).getByRole("button", { name: row }).count()) > 0) {
    await rooms(page).getByRole("button", { name: row }).click();
    return;
  }
  if ((await more.getAttribute("aria-expanded")) !== "true") await more.click();
  await page.getByRole("list", { name: "More rooms" }).getByRole("button", { name: row }).click();
}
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
  await openGeneral(page);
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
  await openGeneral(page);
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

test("a search hit in a post whose history can't be loaded opens the post and says so (#1006)", async ({ page, real }) => {
  const you = await real.join("Robin");
  const id = await board(real, "Lore");
  const post = await samPosts(real, id, "Long story", "Chapter one.");
  await samReplies(real, id, post, "And then the zeppelin arrived.");
  await open(page, real, you);
  // The server can't answer for the post's history just now.
  await page.route(
    (url) => url.pathname.endsWith(`/rooms/${id}/messages`) && url.searchParams.get("post") === post,
    (route) => route.fulfill({ status: 500, json: { error: { code: "INTERNAL", message: "Something went wrong.", retry_after_ms: null } } }),
  );
  await (await search(page, "zeppelin")).click();

  await expect(page.getByRole("heading", { name: "Long story" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Couldn't load that message." })).toBeVisible();
  // Back to the board's posts lets it go, and it isn't there to come back to.
  await page.getByRole("button", { name: "Back to Lore" }).click();
  await expect(page.getByRole("heading", { name: "Long story" })).toHaveCount(0);
  await expect(page.getByText("Couldn't load that message.")).toHaveCount(0);
  await postRow(page, "Lore", "Long story").click();
  await expect(page.getByRole("heading", { name: "Long story" })).toBeVisible();
  await expect(page.getByText("Couldn't load that message.")).toHaveCount(0);
});

test("a search hit in a post that misses while another tab shows says so when you come back to it (#1006)", async ({ page, real }) => {
  const you = await real.join("Robin");
  const id = await board(real, "Lore");
  // A word of its own: runs that share a server see each other's posts.
  const word = ownWord();
  const post = await samPosts(real, id, "Long story", "Chapter one.");
  await samReplies(real, id, post, `And then the ${word} arrived.`);
  await open(page, real, you);
  await openGeneral(page);
  const ofPost = (url: URL) => url.pathname.endsWith(`/rooms/${id}/messages`) && url.searchParams.get("post") === post;
  // The history around the hit is refused, a second late.
  await page.route(
    (url) => ofPost(url) && url.searchParams.has("around"),
    async (route) => {
      await new Promise((settle) => setTimeout(settle, 1_500));
      await route.fulfill({ status: 500, json: { error: { code: "INTERNAL", message: "Something went wrong.", retry_after_ms: null } } });
    },
  );
  // And the newest page doesn't reach the hit, as in a long post: here it
  // holds nothing at all.
  await page.route(
    (url) => ofPost(url) && !url.searchParams.has("around"),
    (route) => (route.request().method() === "GET" ? route.fulfill({ status: 200, json: [] }) : route.continue()),
  );
  const newest = page.waitForResponse((response) => ofPost(new URL(response.url())) && !new URL(response.url()).searchParams.has("around"));
  let arounds = 0;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() === "GET" && ofPost(url) && url.searchParams.has("around")) arounds += 1;
  });
  await (await search(page, word)).click();
  await expect(page.getByRole("heading", { name: "Long story" })).toBeVisible();
  // Elsewhere before the server says it can't.
  await page.getByRole("tab", { name: /^#?general/ }).click();
  await expect(page.getByRole("heading", { name: "Long story" })).toHaveCount(0);
  expect((await newest).status()).toBe(200);
  await page.getByRole("tab", { name: /^Lore/ }).click();
  await expect(page.getByRole("heading", { name: "Long story" })).toBeVisible();
  const line = page.getByRole("status").filter({ hasText: "Couldn't load that message." });
  await expect(line).toBeVisible();
  // And it stays: the post isn't opened afresh at your place, which would let
  // go of it. Time for that to start, were it going to.
  await page.evaluate(() => new Promise((settle) => window.setTimeout(settle, 1_000)));
  expect(arounds).toBe(1);
  await expect(line).toBeVisible();
});

test("a link's jump made while coming back to a post's missed jump is left where it lands (#1006)", async ({ page, real }) => {
  const you = await real.join("Robin");
  const id = await board(real, "Lore");
  // A word of its own: runs that share a server see each other's posts.
  const word = ownWord();
  const post = await samPosts(real, id, "Long story", "Chapter one.");
  const hitId = await samReplies(real, id, post, `And then the ${word} arrived.`);
  await open(page, real, you);
  await real.ask(real.sam, "POST", `/rooms/${id}/messages`, { post_id: post, body: `What a twist: ${linkTo(page, hitId)}` });
  await openGeneral(page);
  const ofPost = (url: URL) => url.pathname.endsWith(`/rooms/${id}/messages`) && url.searchParams.get("post") === post;
  // The search hit's history is refused, a second late. The link's comes,
  // once let through.
  let arounds = 0;
  let through = (): void => undefined;
  const letThrough = new Promise<void>((settle) => {
    through = settle;
  });
  let linkAsked = (): void => undefined;
  const linkAsks = new Promise<void>((asked) => {
    linkAsked = asked;
  });
  await page.route(
    (url) => ofPost(url) && url.searchParams.has("around"),
    async (route) => {
      arounds += 1;
      if (arounds > 1) {
        linkAsked();
        await letThrough;
        return route.fallback();
      }
      await new Promise((settle) => setTimeout(settle, 1_500));
      await route.fulfill({ status: 500, json: { error: { code: "INTERNAL", message: "Something went wrong.", retry_after_ms: null } } });
    },
  );
  // The newest page doesn't reach the hit, as in a long post: it holds the
  // reply linking to it.
  await page.route(
    (url) => ofPost(url) && !url.searchParams.has("around"),
    async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const asked = new URL(route.request().url());
      const page = (await real.ask(you, "GET", `${asked.pathname.replace(/^\/api\/v1/, "")}${asked.search}`)) as { id: string }[];
      await route.fulfill({ status: 200, json: page.filter((one) => one.id !== hitId) });
    },
  );
  const newest = page.waitForResponse((response) => ofPost(new URL(response.url())) && !new URL(response.url()).searchParams.has("around"));
  await (await search(page, word)).click();
  await expect(page.getByRole("heading", { name: "Long story" })).toBeVisible();
  // Elsewhere before the server says it can't.
  await page.getByRole("tab", { name: /^#?general/ }).click();
  await expect(page.getByRole("heading", { name: "Long story" })).toHaveCount(0);
  expect((await newest).status()).toBe(200);
  // Coming back, the post's own answer is slow, and the reply's link to the
  // hit is clicked before it comes. That jump's history is still on its way when
  // the answer comes.
  let answer = (): void => undefined;
  const held = new Promise<void>((settle) => {
    answer = settle;
  });
  let lookups = 0;
  let asked = (): void => undefined;
  const lookedUp = new Promise<void>((settle) => {
    asked = settle;
  });
  await page.route(
    (url) => url.pathname.endsWith(`/rooms/${id}/posts/${post}`),
    async (route) => {
      lookups += 1;
      if (lookups > 1) return route.fallback();
      asked();
      await held;
      await route.fallback();
    },
  );
  await page.getByRole("tab", { name: /^Lore/ }).click();
  await lookedUp;
  const log = page.getByRole("log", { name: "Messages in “Long story”" });
  await log.locator(`.nx-linkcard[title="${linkTo(page, hitId)}"]`).click();
  await linkAsks;
  answer();
  // Time for the visit to open the post again at its newest, were it going
  // to, before the jump's history comes.
  await page.evaluate(() => new Promise((settle) => window.setTimeout(settle, 1_000)));
  through();
  await expect(log.locator(`[data-message="${hitId}"]`)).toHaveAttribute("data-flash", "yes");
});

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
  await openGeneral(page);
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
  await openGeneral(page);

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
  await openGeneral(page);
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
  await openGeneral(page);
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

// A post's link and a reply's (#991, SPEC §4.21): a message's link (#993),
// pasted in a room or a DM on the same server, drawn as a card naming the
// board and the post, and opening the board at that post, at that reply.
// A worker's server is shared by its tests, and these run ten times each
// before they land: so each board's name is its own, and a card is found by
// the link it's for (its `title`), never by where it sits in #general.

/** What Copy link puts on the clipboard, written down on the page. */
async function clipboardKept(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          document.body.dataset.copied = text;
        },
      },
    });
  });
}

let named = 0;
/** A board name no other test on this server has. */
const ownName = (name: string) => `${name} ${(named += 1)}`;

/** A word no other test's message has, for a search to find only this one: `zeppelin` and letters. */
const ownWord = () => `zeppelin${Date.now().toString(36)}${(named += 1).toString(36)}`;

/** A message's link, as Copy link makes it: on the address the app signed in with, which is the page's. */
const linkTo = (page: Page, id: string) => `${new URL(page.url()).origin}/message/${id}`;

/** #general's messages, and in them the card for one link. */
const general = (page: Page) => page.getByRole("log", { name: /#general$/ });
const cardFor = (page: Page, link: string) => general(page).locator(`.nx-linkcard[title="${link}"]`);

/** #general's id, which every test's server has. */
async function generalId(real: Real): Promise<string> {
  const held = (await real.ask(real.host, "GET", "/rooms")) as { id: string; slug: string }[];
  const found = held.find((one) => one.slug === "general")?.id;
  if (found === undefined) throw new Error("no #general on the test's server");
  return found;
}

/** A long post on a board of its own, its fourteenth reply the one to find, read up to its second on another computer. */
async function longPost(real: Real, you: Person, name: string) {
  const id = await board(real, name);
  const post = await samPosts(real, id, "Long story", "Chapter one.");
  const other = await real.join(`${name} writer`);
  const long = "It went on, and on, past the river and the old mill and the bridge that washed out, and nobody minded. ".repeat(4);
  const lines: string[] = [];
  for (let line = 1; line <= 16; line++) {
    const body = line === 14 ? "And then the zeppelin arrived." : `Line ${line} of the story. ${long}`;
    const said = (await real.ask(line % 2 === 0 ? other : real.sam, "POST", `/rooms/${id}/messages`, { post_id: post, body })) as { id: string };
    lines.push(said.id);
  }
  await real.ask(you, "PUT", `/rooms/${id}/posts/${post}/read`, { last_read_id: lines[1] });
  return { id, post, zeppelin: lines[13] ?? "", writer: other.name };
}

/** The board open at the post, from the link, scrolled to the reply and marking it, past "you left off here" and the post's top. */
async function landsOnZeppelin(page: Page, zeppelin: string) {
  await expect(page.getByRole("heading", { name: "Long story" })).toBeVisible();
  const log = page.getByRole("log", { name: "Messages in “Long story”" });
  await expect(log.locator(`[data-message="${zeppelin}"]`)).toHaveAttribute("data-flash", "yes");
  await expect(log.getByText("And then the zeppelin arrived.")).toBeInViewport();
  await expect(log.getByText("Chapter one.")).not.toBeInViewport();
}

test("a reply's link, copied in its post and pasted in a room, is a card naming the board and the post, and opens the post at the reply", async ({ page, real }) => {
  const you = await real.join("Robin");
  const lore = ownName("Lore");
  const { zeppelin, writer } = await longPost(real, you, lore);
  await clipboardKept(page);
  await open(page, real, you);

  // Copy link, from the reply's own menu inside the post.
  await boardRow(page, lore).click();
  await postRow(page, lore, "Long story").click();
  const row = page.locator(`[data-message="${zeppelin}"]`);
  await row.scrollIntoViewIfNeeded();
  await row.hover();
  await row.getByRole("button", { name: `Actions for ${writer}'s message` }).click();
  await page.getByRole("menuitem", { name: "Copy link" }).click();
  await expect.poll(() => page.evaluate(() => document.body.dataset.copied)).toBe(linkTo(page, zeppelin));
  const copied = (await page.evaluate(() => document.body.dataset.copied)) ?? "";

  // Pasted in #general: a card with the reply's words, who wrote it, the post and the board.
  await openGeneral(page);
  await box(page).click();
  await page.keyboard.insertText(copied);
  await page.keyboard.press("Enter");
  const card = cardFor(page, copied);
  await expect(card).toContainText("And then the zeppelin arrived.");
  await expect(card).toContainText(`${writer} in “Long story” on ${lore}`);
  await expect(card).toHaveAccessibleName(`A reply by ${writer}: And then the zeppelin arrived., in “Long story” on ${lore}. Go to it.`);

  // Clicked, it opens the board at the post, at the reply.
  await card.click();
  await expect(page.getByRole("tab", { name: new RegExp(`^${lore}\\b`), selected: true })).toBeVisible();
  await landsOnZeppelin(page, zeppelin);
});

test("a reply's link sent in a DM opens the board at the post, at the reply, and a post's link at its post", async ({ page, real }) => {
  const you = await real.join("Robin");
  const sagas = ownName("Sagas");
  const { post, zeppelin, writer } = await longPost(real, you, sagas);
  await open(page, real, you);
  // Sam sends both, in a DM, from another computer.
  const dm = (await real.ask(real.sam, "POST", "/dms", { user_ids: [you.id] })) as { id: string };
  await real.ask(real.sam, "POST", `/rooms/${dm.id}/messages`, { body: `Look: ${linkTo(page, zeppelin)}` });
  await real.ask(real.sam, "POST", `/rooms/${dm.id}/messages`, { body: linkTo(page, post) });

  // Sam's row in the list, lit, opens the DM with him.
  await page.getByRole("list", { name: "Offline" }).getByRole("button", { name: /^Sam, offline, wrote to you/ }).click();
  const log = page.getByRole("log", { name: "Messages with Sam" });
  const toReply = log.locator(`.nx-linkcard[title="${linkTo(page, zeppelin)}"]`);
  const toPost = log.locator(`.nx-linkcard[title="${linkTo(page, post)}"]`);
  await expect(toReply).toContainText(`${writer} in “Long story” on ${sagas}`);
  await expect(toPost).toContainText("Long story");
  await expect(toPost).toContainText(`Sam in ${sagas}`);

  await toReply.click();
  await expect(page.getByRole("tab", { name: new RegExp(`^${sagas}\\b`), selected: true })).toBeVisible();
  await landsOnZeppelin(page, zeppelin);

  // Back in the DM, the post's own link opens the post at its top.
  await page.getByRole("tab", { name: /^DM with Sam/ }).click();
  await toPost.click();
  await expect(page.getByRole("heading", { name: "Long story" })).toBeVisible();
  const story = page.getByRole("log", { name: "Messages in “Long story”" });
  await expect(story.locator(`[data-message="${post}"]`)).toHaveAttribute("data-flash", "yes");
  await expect(story.getByText("Chapter one.")).toBeInViewport();
});

test("a link to a deleted post, or to a deleted reply, says so plainly", async ({ page, real }) => {
  const you = await real.join("Robin");
  const notes = ownName("Notes");
  const id = await board(real, notes);
  const doomed = await samPosts(real, id, "Doomed", "Soon gone.");
  const inDoomed = await samReplies(real, id, doomed, "Me too.");
  const kept = await samPosts(real, id, "Keeper", "Here to stay.");
  const taken = await samReplies(real, id, kept, "Said too soon.");
  const stays = await samReplies(real, id, kept, "Still here.");
  await open(page, real, you);
  await openGeneral(page);
  const here = await generalId(real);
  for (const one of [doomed, inDoomed, taken, stays]) await real.ask(real.sam, "POST", `/rooms/${here}/messages`, { body: linkTo(page, one) });
  const toDoomed = cardFor(page, linkTo(page, doomed));
  const toInDoomed = cardFor(page, linkTo(page, inDoomed));
  const toTaken = cardFor(page, linkTo(page, taken));
  const toStays = cardFor(page, linkTo(page, stays));
  await expect(toDoomed).toContainText("Doomed");

  // The host deletes one post whole, and Sam one reply in the other, while the cards are on screen.
  await real.ask(real.host, "DELETE", `/rooms/${id}/posts/${doomed}`);
  await real.ask(real.sam, "DELETE", `/messages/${taken}`);
  const deleted = async () => {
    await expect(toDoomed).toHaveText(new RegExp(`This post was deleted\\s*in ${notes}$`));
    await expect(toInDoomed).toHaveText(new RegExp(`This reply was deleted\\s*in a deleted post on ${notes}$`));
    await expect(toTaken).toHaveText(new RegExp(`This reply was deleted\\s*in “Keeper” on ${notes}$`));
  };
  await deleted();
  await expect(toStays).toHaveText(new RegExp(`Still here\\.\\s*Sam in “Keeper” on ${notes}$`));
  await expect(general(page)).not.toContainText("Soon gone.");

  // The same, drawn afresh from the server: Linger started again.
  await page.reload();
  await expect.poll(async () => (await page.evaluate(() => document.body.dataset.did ?? "")).includes("ready "), { timeout: 15_000 }).toBe(true);
  await openGeneral(page);
  await deleted();

  // Clicked, a deleted post's link opens the board at it, which says it's deleted.
  await toDoomed.click();
  await expect(page.getByRole("heading", { name: "Deleted post" })).toBeVisible();
});

test("a post whose author deleted its opening says so, and a reply that stays still opens, under Deleted post", async ({ page, real }) => {
  const you = await real.join("Robin");
  const swaps = ownName("Swaps");
  const id = await board(real, swaps);
  const post = await samPosts(real, id, "Selling my old mount", "Ask me.");
  const other = await real.join("Swaps buyer");
  const reply = ((await real.ask(other, "POST", `/rooms/${id}/messages`, { post_id: post, body: "Still useful, thanks." })) as { id: string }).id;
  // Sam takes his own post back; the reply stays (SPEC §4.21).
  await real.ask(real.sam, "DELETE", `/messages/${post}`);
  await open(page, real, you);
  await openGeneral(page);
  const here = await generalId(real);
  for (const one of [post, reply]) await real.ask(real.sam, "POST", `/rooms/${here}/messages`, { body: linkTo(page, one) });
  await expect(cardFor(page, linkTo(page, post))).toHaveText(new RegExp(`This post was deleted\\s*in ${swaps}$`));
  const toReply = cardFor(page, linkTo(page, reply));
  await expect(toReply).toHaveText(new RegExp(`Still useful, thanks\\.\\s*${other.name} in a deleted post on ${swaps}$`));
  await expect(general(page)).not.toContainText("Selling my old mount");

  await toReply.click();
  await expect(page.getByRole("heading", { name: "Deleted post" })).toBeVisible();
  await expect(page.getByRole("log", { name: "Messages in a deleted post" }).locator(`[data-message="${reply}"]`)).toHaveAttribute("data-flash", "yes");
});

// PROTOCOL §4, "Block": a post somebody you blocked started is their one
// grey line, in the board's list and in its own header, with no title
// anywhere, and never bold. It still opens, and takes replies.
test("a post somebody you blocked started is one grey line in the list and its header, and still opens", async ({ page, real }) => {
  const you = await real.join("Robin");
  const name = ownName("Trades");
  const id = await board(real, name);
  const opening = await samPosts(real, id, "Cheap gold here", "Message me for gold.");
  // The host replies past your place: a post anybody else started would be bold.
  await real.ask(real.host, "POST", `/rooms/${id}/messages`, { post_id: opening, body: "Please don't sell gold here." });
  await open(page, real, you);

  await boardRow(page, name).click();
  await expect(postRow(page, name, "Cheap gold here")).toHaveAttribute("data-fresh", "yes");
  // Blocked on another of your devices, while the list is on screen here.
  await real.ask(you, "PUT", `/me/blocks/${real.sam.id}`);
  const row = posts(page, name).getByRole("button", { name: /^A post from Sam, who you blocked\b/ });
  await expect(row).toHaveText(/^A post from Sam, who you blocked/);
  await expect(row).toHaveAttribute("data-blocked", "yes");
  await expect(row).not.toHaveAttribute("data-fresh", "yes");
  await expect(page.locator("body")).not.toContainText("Cheap gold");

  await row.click();
  await expect(page.getByRole("heading", { name: "A post from Sam, who you blocked" })).toBeVisible();
  const log = page.getByRole("log", { name: `Messages in a post on ${name}` });
  await expect(log.getByText("Please don't sell gold here.")).toBeVisible();
  // Nothing on the page holds the title: not the header, the box or a label.
  expect(await page.locator("body").innerHTML()).not.toContain("Cheap gold");
  await expect(box(page)).toHaveAttribute("placeholder", "Add a reply");

  // The opening is their grey line too, and Show opens it, as any message of theirs.
  await log.getByRole("button", { name: "A message from Sam, who you blocked. Show it." }).click();
  await expect(log.getByText("Message me for gold.")).toBeVisible();
});

/**
 * Asking the server for one message (`GET /messages/:id`, how a link finds
 * its post) held until the test lets it go: `go()` does, and waits until the
 * page has the answer and has drawn what it set off.
 */
async function holdMessage(page: Page, real: Real, id: string) {
  const waiting: (() => void)[] = [];
  await page.route(`**/api/v1/messages/${id}*`, async (route) => {
    await new Promise<void>((go) => waiting.push(go));
    const asked = new URL(route.request().url());
    await route.fulfill({ response: await route.fetch({ url: `http://127.0.0.1:${real.port}${asked.pathname}${asked.search}` }) });
  });
  return {
    asked: () => waiting.length > 0,
    go: async () => {
      const answered = page.waitForResponse((response) => response.url().includes(`/messages/${id}`));
      for (const one of waiting.splice(0)) one();
      await answered;
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    },
  };
}

// A post found for a message lands only if its tab hasn't moved since it
// was asked for, by the person or by a newer ask (#992 review).
test("two links into one board clicked one after the other: the newer lands, even when the older's answer comes first", async ({ page, real }) => {
  const you = await real.join("Robin");
  const name = ownName("Chronicle");
  const { id, zeppelin } = await longPost(real, you, name);
  const other = await samPosts(real, id, "Other", "Elsewhere.");
  await open(page, real, you);
  const general = await generalId(real);
  for (const to of [zeppelin, other]) await real.ask(real.sam, "POST", `/rooms/${general}/messages`, { body: linkTo(page, to) });
  await openGeneral(page);
  await expect(cardFor(page, linkTo(page, zeppelin))).toContainText("Long story");
  await expect(cardFor(page, linkTo(page, other))).toContainText("Other");

  const older = await holdMessage(page, real, zeppelin);
  const newer = await holdMessage(page, real, other);
  await cardFor(page, linkTo(page, zeppelin)).click();
  await expect.poll(older.asked).toBe(true);
  await openGeneral(page);
  await cardFor(page, linkTo(page, other)).click();
  await expect.poll(newer.asked).toBe(true);
  await older.go();
  await newer.go();

  await expect(page.getByRole("heading", { name: "Other" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Long story" })).toHaveCount(0);
});

test("a board's tab back from its own window, opened at a message in another post, lands at the message", async ({ page, real }) => {
  const you = await real.join("Robin");
  const name = ownName("Ledger");
  const { id, zeppelin } = await longPost(real, you, name);
  const other = await samPosts(real, id, "Other", "Elsewhere.");
  await open(page, real, you);
  const general = await generalId(real);
  await real.ask(real.sam, "POST", `/rooms/${general}/messages`, { body: linkTo(page, zeppelin) });
  await openGeneral(page);
  await expect(cardFor(page, linkTo(page, zeppelin))).toContainText("Long story");

  // The board's tab was in a window of its own with Other open, and comes
  // back beside the list as the link is clicked.
  await handBack(page, id, { text: "", post: other });
  await cardFor(page, linkTo(page, zeppelin)).click();
  await landsOnZeppelin(page, zeppelin);
});
