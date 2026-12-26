import { expect, type Locator, type Page, test } from "@playwright/test";

// The buddy list with several servers (tests/fixtures/next-list.html?servers):
// the prototype's three servers, each a section with its own header, line,
// menu and body. What they say, that they never say a number, that they fold
// and pin, and that they sit on the list's own grid.

test.use({ viewport: { width: 340, height: 820 } });

const GOOD = "https://good-company.example";
const GUILD = "https://ashen-lanterns.example";
const LISBON = "https://casa-da-ribeira.example";

async function open(page: Page, options = "") {
  await page.goto(`/tests/fixtures/next-list.html?servers${options}`);
  await page.evaluate(() => document.fonts.ready);
}

const section = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const toggle = (page: Page, name: string) => section(page, name).locator(".nx-srv-toggle");
const lineOf = (page: Page, name: string) => section(page, name).locator(".nx-srv-line-text");
const opened = (page: Page) => page.locator("body").getAttribute("data-opened");

/** Text as a person reads it: whitespace collapsed. */
async function words(locator: Locator): Promise<string> {
  return (await locator.innerText()).replace(/\s+/g, " ").trim();
}

test("one list, a section per server in your order, all folded until you open the one you want (#712)", async ({ page }) => {
  await open(page);
  await expect(page.locator(".k-titlebar")).toContainText("Linger");
  await expect(page.locator(".nx-srv")).toHaveCount(3);
  const names = await page.locator(".nx-srv-name").allInnerTexts();
  expect(names).toEqual(["The Good Company", "Ashen Lanterns", "Casa da Ribeira"]);
  // The first no longer opens by itself and buries the rest: every header shows.
  for (const name of names) await expect(toggle(page, name)).toHaveAttribute("aria-expanded", "false");
  for (const name of names) await expect(toggle(page, name)).toBeInViewport();
  await toggle(page, "Ashen Lanterns").click();
  await expect(toggle(page, "Ashen Lanterns")).toHaveAttribute("aria-expanded", "true");
  await expect(toggle(page, "The Good Company")).toHaveAttribute("aria-expanded", "false");
  await expect(toggle(page, "Casa da Ribeira")).toHaveAttribute("aria-expanded", "false");
  // The top card keeps only what's true everywhere: you, and whether you're away.
  const you = page.getByRole("region", { name: "You" });
  await expect(you).toContainText("Matt");
  await expect(you).toContainText("around");
  await expect(you.getByRole("button", { name: "Away" })).toBeVisible();
  await expect(you).not.toContainText("fixing the porch light");
});

test("a folded server still shows its lights: one plain line about what's happening there", async ({ page }) => {
  await open(page);
  expect(await words(lineOf(page, "The Good Company"))).toBe("Eli and Jules in #general");
  // Seven of 60: far from full, so nothing is said about room (a count would be a counter).
  expect(await words(lineOf(page, "Ashen Lanterns"))).toBe("#raid-night in voice");
  expect(await words(lineOf(page, "Casa da Ribeira"))).toBe("quiet · Rui's up");
  // Names in the line are drawn in their own faces.
  await expect(lineOf(page, "The Good Company").locator("[data-kit='Name']")).toHaveCount(2);
  // An open server's line says who you are there instead.
  await toggle(page, "Ashen Lanterns").click();
  expect(await words(lineOf(page, "Ashen Lanterns"))).toBe("you're Lamplighter here · healing tonight. be nice");
});

test("never shows a number, in any header or line", async ({ page }) => {
  for (const options of ["", "&open", "&quiet", "&voice"]) {
    await open(page, options);
    const texts = await page.locator(".nx-srv-top").allInnerTexts();
    expect(texts.length).toBe(3);
    for (const text of texts) expect(text, options).not.toMatch(/\d/);
    expect(await page.locator(".nx-you").innerText()).not.toMatch(/\d/);
  }
});

test("a server's name is bold when something inside is new, and never while it's quiet", async ({ page }) => {
  const weights = () =>
    page.locator(".nx-srv-name").evaluateAll((names) => names.map((name) => Number(getComputedStyle(name).fontWeight)));
  await open(page);
  // All three hold something new.
  expect(await weights()).toEqual([700, 700, 700]);
  await open(page, "&quiet");
  expect(await weights()).toEqual([700, 500, 700]);
  await expect(toggle(page, "Ashen Lanterns")).toHaveAccessibleName("Ashen Lanterns, quiet");
  await expect(toggle(page, "Casa da Ribeira")).toHaveAccessibleName("Casa da Ribeira, something new");
  await expect(section(page, "Ashen Lanterns").locator(".nx-srv-quiet")).toBeVisible();
});

test("a folded server with a DM you haven't read is lit and says so, even while it's quiet (#291)", async ({ page }) => {
  await open(page);
  // The Good Company holds an unread DM (Jules); its toggle is lit and says so in words, not a number.
  await expect(toggle(page, "The Good Company")).toHaveAttribute("data-lit", "yes");
  await expect(toggle(page, "The Good Company")).toHaveAccessibleName(/^The Good Company, a DM for you/);
  const [lit, plain] = await Promise.all(
    ["The Good Company", "Ashen Lanterns"].map((name) => toggle(page, name).evaluate((node) => getComputedStyle(node).backgroundColor)),
  );
  expect(lit).not.toBe(plain);
  // Open, the DM's own row shows it instead.
  await toggle(page, "The Good Company").click();
  await expect(toggle(page, "The Good Company")).not.toHaveAttribute("data-lit", "yes");
  await expect(section(page, "The Good Company").locator(".k-row[data-lit='yes']")).toHaveCount(1);
});

test("folds and unfolds by click and by keyboard, and each server's lists say whose they are", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("list", { name: "Rooms on Ashen Lanterns" })).toHaveCount(0);
  await toggle(page, "Ashen Lanterns").focus();
  await page.keyboard.press("Enter");
  await expect(toggle(page, "Ashen Lanterns")).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("list", { name: "Rooms on Ashen Lanterns" }).locator(":scope > li")).toHaveText([
    /raid-night/,
    /general/,
    /loot-council/,
    /lfg/,
  ]);
  await page.keyboard.press("Space");
  await expect(toggle(page, "Ashen Lanterns")).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("list", { name: "Rooms on Ashen Lanterns" })).toHaveCount(0);
  // Opening a room says which server it's on.
  await toggle(page, "Casa da Ribeira").click();
  await page.getByRole("list", { name: "Rooms on Casa da Ribeira" }).getByRole("button", { name: /#fotos/ }).click();
  expect(await opened(page)).toBe(`room:${LISBON}:l-fotos`);
});

test.describe("a server opens the way you left it (#1113)", () => {
  const heading = (page: Page, server: string, label: string) =>
    section(page, server).locator(".k-section-toggle").filter({ has: page.locator(".k-section-text", { hasText: new RegExp(`^${label}$`) }) });
  /** Each heading that shows in an open server, top to bottom, and whether it's open. */
  const headings = (page: Page, server: string) =>
    section(page, server)
      .locator(".k-section-toggle")
      .evaluateAll((all) => all.map((node) => `${node.querySelector(".k-section-text")?.textContent}: ${node.getAttribute("aria-expanded") === "true" ? "open" : "folded"}`));
  const foldAndOpen = async (page: Page, server: string) => {
    await toggle(page, server).click();
    await expect(section(page, server).locator(".nx-srv-body")).toHaveCount(0);
    await toggle(page, server).click();
    await expect(section(page, server).locator(".nx-srv-body")).toHaveCount(1);
  };

  test("every heading is as it was, folded or open, and no other server's changes", async ({ page }) => {
    await open(page, "&many");
    await toggle(page, "The Good Company").click();
    await expect.poll(() => headings(page, "The Good Company")).toEqual(["Rooms: open", "More rooms: folded", "People: open", "Away: open", "Offline: folded"]);
    // The three groups inside Rooms and People, each turned the other way.
    for (const label of ["More rooms", "Away", "Offline"]) await heading(page, "The Good Company", label).click();
    const turned = ["Rooms: open", "More rooms: open", "People: open", "Away: folded", "Offline: open"];
    await expect.poll(() => headings(page, "The Good Company")).toEqual(turned);
    await foldAndOpen(page, "The Good Company");
    await expect.poll(() => headings(page, "The Good Company")).toEqual(turned);
    // Then Rooms and People, which take the groups inside them out of sight.
    for (const label of ["Rooms", "People"]) await heading(page, "The Good Company", label).click();
    await foldAndOpen(page, "The Good Company");
    await expect.poll(() => headings(page, "The Good Company")).toEqual(["Rooms: folded", "People: folded"]);

    // A server you haven't touched opens as it always did.
    await toggle(page, "Ashen Lanterns").click();
    await expect.poll(() => headings(page, "Ashen Lanterns")).toEqual(["Rooms: open", "People: open", "Away: open", "Offline: folded"]);
    // And folding a heading there leaves the first one alone, even once the two trade places.
    await heading(page, "Ashen Lanterns", "Away").click();
    await page.getByRole("button", { name: "Ashen Lanterns options" }).click();
    await page.getByRole("menuitem", { name: "Move up" }).click();
    await expect(page.locator(".nx-srv-name").first()).toHaveText("Ashen Lanterns");
    for (const server of ["Ashen Lanterns", "The Good Company"]) await foldAndOpen(page, server);
    await expect.poll(() => headings(page, "Ashen Lanterns")).toEqual(["Rooms: open", "People: open", "Away: folded", "Offline: folded"]);
    await expect.poll(() => headings(page, "The Good Company")).toEqual(["Rooms: folded", "People: folded"]);
    for (const label of ["Rooms", "People"]) await heading(page, "The Good Company", label).click();
    await expect.poll(() => headings(page, "The Good Company")).toEqual(turned);
  });

  test("Everyone else, on a big server, stays open too", async ({ page }) => {
    await open(page, "&raid");
    await toggle(page, "The Good Company").click();
    await expect(heading(page, "The Good Company", "Everyone else")).toHaveAttribute("aria-expanded", "false");
    await heading(page, "The Good Company", "Everyone else").click();
    await foldAndOpen(page, "The Good Company");
    await expect(heading(page, "The Good Company", "Everyone else")).toHaveAttribute("aria-expanded", "true");
  });
});

test("the server menu: your profile there, Quiet, and moving a server up and down, with focus back on its button", async ({ page }) => {
  await open(page);
  const menuButton = (name: string) => page.getByRole("button", { name: `${name} options` });

  // The first can't move up, the last can't move down.
  await menuButton("The Good Company").click();
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText(["Edit your profile here", "Move down"]);
  await page.keyboard.press("Escape");
  await expect(menuButton("The Good Company")).toBeFocused();
  await menuButton("Casa da Ribeira").click();
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText(["Edit your profile here", "Move up"]);
  await page.keyboard.press("Escape");

  // Quiet is an on/off item, ticked when on.
  await menuButton("Ashen Lanterns").click();
  await expect(page.getByRole("menuitem", { name: "Edit your profile here" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  const quiet = page.getByRole("menuitemcheckbox", { name: "Quiet" });
  await expect(quiet).toHaveAttribute("aria-checked", "false");
  await expect(quiet).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(section(page, "Ashen Lanterns")).toHaveAttribute("data-quiet", "yes");
  await expect(menuButton("Ashen Lanterns")).toBeFocused();
  await menuButton("Ashen Lanterns").click();
  await expect(page.getByRole("menuitemcheckbox", { name: "Quiet" })).toHaveAttribute("aria-checked", "true");
  await expect(page.locator(".k-menu-tick")).toHaveCount(1);

  // Move down, from the keyboard.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Move down" })).toBeFocused();
  await page.keyboard.press("Enter");
  expect(await page.locator(".nx-srv-name").allInnerTexts()).toEqual(["The Good Company", "Casa da Ribeira", "Ashen Lanterns"]);
  expect(await opened(page)).toBe(`quiet:${GUILD}:true,move:${GUILD}:1`);
  await expect(menuButton("Ashen Lanterns")).toBeFocused();
});

test("a long server's header and line stay pinned while you scroll through it, and let go after", async ({ page }) => {
  await open(page, "&open");
  const scroller = page.locator(".nx-list-scroll");
  const top = await scroller.evaluate((el) => el.getBoundingClientRect().top);
  const pinnedAt = async (name: string) => (await section(page, name).locator(".nx-srv-top").boundingBox())?.y ?? NaN;
  const guildStart = await section(page, "Ashen Lanterns").evaluate((el) => (el as HTMLElement).offsetTop);
  // Halfway through the guild's people: its header sits at the top of the list.
  await scroller.evaluate((el, y) => (el.scrollTop = y + 400), guildStart);
  await expect.poll(() => pinnedAt("Ashen Lanterns")).toBeLessThanOrEqual(top + 1);
  expect(await pinnedAt("Ashen Lanterns")).toBeGreaterThanOrEqual(top - 5);
  // The rows it covers are under it, not over it.
  const covered = await page.evaluate((y) => {
    const header = document.elementFromPoint(170, y + 20);
    return header?.closest(".nx-srv-top") !== null;
  }, top);
  expect(covered).toBe(true);
  // The server scrolled past has let go: its header went up with it.
  expect(await pinnedAt("The Good Company")).toBeLessThan(top - 40);
  // Back at the top, the guild's header is back in its place.
  await scroller.evaluate((el) => (el.scrollTop = 0));
  await expect.poll(() => pinnedAt("Ashen Lanterns")).toBeGreaterThan(top + 400);
});

test("headers and lines sit on the list's grid: names start with every other name, in every server", async ({ page }) => {
  await open(page, "&open");
  const x = (selector: string) =>
    page.locator(selector).evaluateAll((all) => all.map((node) => Math.round(node.getBoundingClientRect().left * 2) / 2));
  const serverNames = await x(".nx-srv-name");
  // Where a line's words start (a line you can click has a little padding around them).
  const lineTexts = await x(".nx-srv-line-text:not(.nx-srv-you), .nx-srv-you-is");
  const rowTitles = await x(".k-row-title");
  expect(new Set(serverNames).size).toBe(1);
  expect(new Set(lineTexts)).toEqual(new Set(serverNames));
  expect(new Set(rowTitles)).toEqual(new Set(serverNames));
  // The server's mark sits where a person's marker does.
  const centers = (selector: string) =>
    page.locator(selector).evaluateAll((all) =>
      all.map((node) => {
        const box = node.getBoundingClientRect();
        return Math.round((box.left + box.width / 2) * 2) / 2;
      }),
    );
  const marks = await centers(".nx-srv-mark");
  const slots = await centers(".k-row [data-kit='MarkerSlot']");
  expect(new Set(marks).size).toBe(1);
  expect(new Set(slots)).toEqual(new Set(marks));
  // Every header is a row high, every line a line high.
  const heights = (selector: string) => page.locator(selector).evaluateAll((all) => all.map((node) => node.getBoundingClientRect().height));
  expect(new Set(await heights(".nx-srv-toggle"))).toEqual(new Set([32]));
  expect(new Set(await heights(".nx-srv-line"))).toEqual(new Set([26]));
});

test("nothing is cut off at the list's width: long words end in an ellipsis", async ({ page }) => {
  for (const options of ["&open", "", "&voice"]) {
    await open(page, options);
    const clipped = await page.locator(".nx-srv-name, .nx-srv-line-text, .nx-you-text, .nx-voice-server-name").evaluateAll((all) =>
      all
        .filter((node) => node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).textOverflow !== "ellipsis")
        .map((node) => node.textContent),
    );
    expect(clipped, options).toEqual([]);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(wide).toBeLessThanOrEqual(340);
  }
});

test.describe("away, with a choice of servers", () => {
  test("goes away where it's ticked, says where, and comes back from there", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Away" }).click();
    const editor = page.getByRole("dialog", { name: "Away message" });
    const boxes = editor.getByRole("checkbox");
    await expect(boxes).toHaveCount(3);
    for (const box of await boxes.all()) await expect(box).toBeChecked();
    await expect(editor.getByRole("checkbox", { name: /Ashen Lanterns as Lamplighter/ })).toBeVisible();
    await editor.getByRole("checkbox", { name: /Casa da Ribeira/ }).click();
    await expect(editor.getByRole("checkbox", { name: /Casa da Ribeira/ })).not.toBeChecked();
    await editor.getByRole("button", { name: "I'm away" }).click();
    await expect(editor).toHaveCount(0);
    expect(await opened(page)).toBe(`away:${GOOD}+${GUILD}:back after work`);
    const you = page.getByRole("region", { name: "You" });
    await expect(you.locator(".nx-you-text")).toHaveAttribute("title", "away on The Good Company and Ashen Lanterns");
    // Away anywhere, the card looks it, and I'm back is in the away warm (#392).
    await expect(you).toHaveAttribute("data-away", "yes");
    await expect(you.getByRole("button", { name: "I'm back" })).toHaveAttribute("data-variant", "away");
    // Each server's section shows your away message there, when it's open.
    await toggle(page, "Ashen Lanterns").click();
    expect(await words(lineOf(page, "Ashen Lanterns"))).toBe("you're Lamplighter here · “back after work”");
    await you.getByRole("button", { name: "I'm back" }).click();
    await expect(you.getByRole("button", { name: "Away" })).toBeVisible();
    await expect(you).not.toHaveAttribute("data-away", "yes");
    expect(await opened(page)).toBe(`away:${GOOD}+${GUILD}:back after work,back:${GOOD}+${GUILD}`);
  });

  test("your name makes room for I'm back, whole and smaller, and grows back into Away's room (#1018)", async ({ page }) => {
    await open(page, "&wide");
    const name = page.getByRole("region", { name: "You" }).locator('[data-kit="Name"]').first();
    const size = () => name.evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
    const whole = () =>
      name.evaluate((node) => {
        const letters = node.querySelector(".k-name-letters")?.getBoundingClientRect();
        return letters !== undefined && letters.right <= node.getBoundingClientRect().right - parseFloat(getComputedStyle(node).paddingRight) + 0.5;
      });
    const beside = await size();
    expect(await whole()).toBe(true);
    await page.getByRole("button", { name: "Away" }).click();
    await page.getByRole("dialog", { name: "Away message" }).getByRole("button", { name: "I'm away" }).click();
    const you = page.getByRole("region", { name: "You" });
    await expect(you.getByRole("button", { name: "I'm back" })).toBeVisible();
    // I'm back is wider than Away, so the name is smaller, and still whole.
    await expect.poll(size).toBeLessThan(beside);
    expect(await whole()).toBe(true);
    await you.getByRole("button", { name: "I'm back" }).click();
    await expect(you.getByRole("button", { name: "Away" })).toBeVisible();
    await expect.poll(size).toBe(beside);
    expect(await whole()).toBe(true);
  });

  test("a server that refuses says why under its own name, and the rest still go away", async ({ page }) => {
    await open(page, "&awayfail");
    await page.getByRole("button", { name: "Away" }).click();
    const editor = page.getByRole("dialog", { name: "Away message" });
    await editor.getByRole("button", { name: "I'm away" }).click();
    await expect(editor.getByRole("alert")).toHaveText("Casa da Ribeira didn't answer. Try again in a moment.");
    await expect(editor).toBeVisible();
    await expect(page.getByRole("region", { name: "You" }).getByRole("button", { name: "I'm back" })).toBeVisible();
  });

  test("with nothing ticked there's nowhere to go away", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Away" }).click();
    const editor = page.getByRole("dialog", { name: "Away message" });
    for (const box of await editor.getByRole("checkbox").all()) await box.click();
    await expect(editor.getByRole("button", { name: "I'm away" })).toBeDisabled();
  });

  test("the editor with its servers fits inside the list window", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Away" }).click();
    const box = await page.getByRole("dialog", { name: "Away message" }).boundingBox();
    expect(box).toBeTruthy();
    if (!box) return;
    expect(box.x).toBeGreaterThanOrEqual(8);
    expect(box.x + box.width).toBeLessThanOrEqual(340 - 8);
    expect(box.y + box.height).toBeLessThanOrEqual(820 - 8);
  });
});

test("your status on one server changes from that server's line", async ({ page }) => {
  await open(page);
  await toggle(page, "Casa da Ribeira").click();
  await section(page, "Casa da Ribeira").getByRole("button", { name: /Change your status here/ }).click();
  const field = page.getByRole("textbox", { name: "Your status as Matt" });
  await expect(field).toBeFocused();
  await field.fill("fado tonight");
  await page.keyboard.press("Enter");
  expect(await words(lineOf(page, "Casa da Ribeira"))).toBe("you're Matt here · fado tonight");
  expect(await opened(page)).toBe(`line:${LISBON}:fado tonight`);
  await expect(section(page, "Casa da Ribeira").getByRole("button", { name: /Change your status here/ })).toBeFocused();
});

test("an open server says who you are there only when it's news: a status, or another name (#719)", async ({ page }) => {
  await open(page, "&open");
  const clear = async (name: string) => {
    await section(page, name).getByRole("button", { name: /Change your status here/ }).click();
    await page.getByRole("textbox", { name: /^Your status as / }).fill("");
    await page.keyboard.press("Enter");
  };
  // Matt at the top, and Matt with no status here would be the same thing twice.
  await clear("Casa da Ribeira");
  await expect(section(page, "Casa da Ribeira").locator('.nx-srv-line[data-kind="you"]')).toHaveCount(0);
  // Its focus goes to the header, not off the page.
  await expect(toggle(page, "Casa da Ribeira")).toBeFocused();
  // Lamplighter in the guild is still worth saying, status or not.
  await clear("Ashen Lanterns");
  expect(await words(lineOf(page, "Ashen Lanterns"))).toBe("you're Lamplighter here");
  // A status on The Good Company keeps its line.
  expect(await words(lineOf(page, "The Good Company"))).toMatch(/^you're Matt here · /);
});

test("a line that goes for a reason outside it leaves focus and the list where they were (#719)", async ({ page }) => {
  await page.setViewportSize({ width: 340, height: 500 });
  await open(page, "&open");
  await expect(lineOf(page, "Casa da Ribeira")).toBeVisible();
  // Nothing focused (a click on a Mac focuses nothing), the list scrolled to its end.
  await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
  const scroller = page.locator(".nx-list-scroll");
  await scroller.evaluate((element) => (element.scrollTop = element.scrollHeight));
  const before = await scroller.evaluate((element) => element.scrollTop);
  expect(before).toBeGreaterThan(200);
  // Your status on Casa da Ribeira is cleared somewhere else, and its line goes.
  await page.evaluate((server) => window.statusElsewhere?.(server, null), LISBON);
  await expect(section(page, "Casa da Ribeira").locator('.nx-srv-line[data-kind="you"]')).toHaveCount(0);
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  // At most the line's own height, as the list got shorter; not up to its header.
  expect(await scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(before - 60);
});

test("a server that hasn't said who you are yet offers no Edit your profile here (#719)", async ({ page }) => {
  await open(page, "&waiting");
  await page.getByRole("button", { name: "Casa da Ribeira options" }).click();
  await expect(page.getByRole("menu").getByRole("menuitem", { name: "Edit your profile here" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Ashen Lanterns options" }).click();
  await expect(page.getByRole("menu").getByRole("menuitem", { name: "Edit your profile here" })).toHaveCount(1);
});

test("a server's menu opens Settings on who you are there (#719)", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Ashen Lanterns options" }).click();
  await page.getByRole("menuitem", { name: "Edit your profile here" }).click();
  expect(await opened(page)).toBe(`profile:${GUILD}`);
});

test("in voice, the voice bar says which server", async ({ page }) => {
  await open(page, "&voice");
  const bar = page.getByRole("region", { name: "In voice in #general on The Good Company" });
  await expect(bar.locator(".nx-voice-server")).toHaveText("The Good Company");
});
