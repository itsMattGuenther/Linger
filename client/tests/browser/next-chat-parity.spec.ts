import { readFileSync } from "node:fs";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { still } from "./still";

// The conversation's items in docs/design/parity.md that had no test in the
// new client, proved on the real chat window (tests/fixtures/next-chat-parity.tsx):
// the real ChatWindow, store and sharing code on a fake desktop and server.

test.use({ viewport: { width: 780, height: 820 } });

const SERVER = "https://good-company.example";
const PHOTO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 5"><rect width="8" height="5" fill="#3a2d3f"/></svg>`;

async function open(page: Page, query = "room=r-general") {
  await page.route(`${SERVER}/media/**`, (route) => route.fulfill({ contentType: "image/svg+xml", body: PHOTO }));
  await page.goto(`/tests/fixtures/next-chat-parity.html?${query}`);
  await expect(page.locator(".nx-pane")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

async function did(page: Page): Promise<string[]> {
  return (await page.evaluate(() => document.body.dataset.did ?? "")).split("|");
}

function intents(asked: string[]): Record<string, unknown>[] {
  return asked.filter((line) => line.startsWith("intent:")).map((line) => JSON.parse(line.slice("intent:".length)) as Record<string, unknown>);
}

const box = (page: Page) => page.getByRole("combobox", { name: /^Message/ });
const log = (page: Page) => page.getByRole("log");
/** The row of the message with this id. */
const row = (page: Page, id: string) => page.locator(`[data-message="${id}"]`);

async function post(page: Page, body: string, author = "u-eli", extra: Record<string, unknown> = {}): Promise<string> {
  const id = await page.evaluate(([words, who, more]) => window.parity?.post("r-general", who, words, more) ?? "", [body, author, extra] as const);
  await expect(row(page, id)).toBeVisible();
  return id;
}

// A long message folds (#304): a message's words drawn taller than twenty
// lines show the first twenty, fading out, with Show all under them.
test.describe("a long message folds", () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");
  const drawn = (page: Page, id: string) =>
    row(page, id).evaluate((node) => {
      const fold = node.querySelector<HTMLElement>(".nx-msg-fold");
      const style = fold ? getComputedStyle(fold) : null;
      const line = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--line-body"));
      return {
        lines: fold ? Math.round(fold.getBoundingClientRect().height / line) : 0,
        mask: style?.maskImage ?? style?.webkitMaskImage ?? "",
        text: fold?.textContent ?? "",
      };
    });
  /** No row overlaps the next one, once the rows have been measured. */
  const edgeToEdge = (page: Page) =>
    page.locator(".nx-conv-row").evaluateAll((rows) =>
      rows
        .map((one) => one.getBoundingClientRect())
        .sort((a, b) => a.top - b.top)
        .every((box, i, all) => i === 0 || Math.abs(box.top - (all[i - 1]?.bottom ?? box.top)) <= 0.5),
    );

  test("past twenty lines it folds, fading out, with Show all; all of it is still there, and Show less folds it again (#304)", async ({ page }) => {
    await open(page);
    const id = await post(page, lines(300));
    const after = await post(page, "lol what was that", "u-jules");
    const folded = await drawn(page, id);
    expect(folded.lines).toBe(20);
    expect(folded.mask).not.toBe("none");
    // Nothing is taken out: a screen reader and copying get every line.
    expect(folded.text).toContain("line 300");
    const showAll = row(page, id).getByRole("button", { name: "Show all" });
    await expect(showAll).toBeVisible();
    await expect.poll(() => edgeToEdge(page)).toBe(true);

    await showAll.click();
    await expect(row(page, id).getByRole("button", { name: "Show less" })).toBeVisible();
    await expect.poll(async () => (await drawn(page, id)).lines).toBe(300);
    expect((await drawn(page, id)).mask).toBe("none");
    await expect.poll(() => edgeToEdge(page)).toBe(true);

    await row(page, id).getByRole("button", { name: "Show less" }).click();
    await expect.poll(async () => (await drawn(page, id)).lines).toBe(20);
    await expect.poll(() => edgeToEdge(page)).toBe(true);
    await expect(row(page, after)).toContainText("lol what was that");
  });

  test("a long paragraph with no line breaks folds too; a short message doesn't fold (#304)", async ({ page }) => {
    await open(page);
    const paragraph = await post(page, "word ".repeat(1500).trim());
    expect((await drawn(page, paragraph)).lines).toBe(20);
    await expect(row(page, paragraph).getByRole("button", { name: "Show all" })).toBeVisible();
    // Twenty lines exactly is not over twenty: no fold.
    for (const body of ["just a few words", lines(3), lines(20)]) {
      const id = await post(page, body);
      await expect(row(page, id).getByRole("button", { name: /Show (all|less)/ })).toHaveCount(0);
      expect((await drawn(page, id)).mask).toBe("none");
    }
  });

  test("empty lines count toward the fold like any other line (#985)", async ({ page }) => {
    await open(page);
    // Ten empty lines between each of three words: twenty-three lines in all.
    const id = await post(page, ["one", "two", "three"].join("\n".repeat(11)));
    expect((await drawn(page, id)).lines).toBe(20);
    await row(page, id).getByRole("button", { name: "Show all" }).click();
    await expect.poll(async () => (await drawn(page, id)).lines).toBe(23);
  });

  test("unfolded stays unfolded after scrolling far away and back (#304)", async ({ page }) => {
    await open(page, "room=r-general&many=600");
    const id = await post(page, lines(120));
    // Once the new message has finished scrolling into place (#361).
    const showAll = row(page, id).getByRole("button", { name: "Show all" });
    await still(showAll);
    await showAll.click();
    await expect(row(page, id).getByRole("button", { name: "Show less" })).toBeVisible();
    // Far enough up that the row is dropped from the page: older history
    // loads as the view nears the top, so it takes a few goes.
    await expect
      .poll(async () => {
        await log(page).evaluate((node) => node.scrollTo({ top: 0 }));
        return row(page, id).count();
      })
      .toBe(0);
    // And back to the newest, the way a person would come back.
    const newest = page.getByRole("button", { name: "Back to the newest" });
    await expect
      .poll(async () => {
        if (await newest.isVisible()) await newest.click();
        else await log(page).evaluate((node) => node.scrollTo({ top: node.scrollHeight }));
        return row(page, id).count();
      })
      .toBe(1);
    await expect(row(page, id).getByRole("button", { name: "Show less" })).toBeVisible();
    expect((await drawn(page, id)).lines).toBe(120);
  });

  test("Show all is reachable by keyboard (#304)", async ({ page }) => {
    await open(page);
    const id = await post(page, lines(40));
    const showAll = row(page, id).getByRole("button", { name: "Show all" });
    await showAll.focus();
    await expect(showAll).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(row(page, id).getByRole("button", { name: "Show less" })).toBeFocused();
    expect((await drawn(page, id)).lines).toBe(40);
  });
});

test.describe("what a message says", () => {
  test("formatting is drawn as the subset allows, and anything else stays the characters typed (CONV-8)", async ({ page }) => {
    await open(page);
    const id = await post(
      page,
      [
        "**bold** _leaning_ ~~gone~~ `the code` and [the trail](https://millrace-trail.org/river-loop)",
        "",
        "> somebody said this",
        "",
        "- one",
        "- two",
        "",
        "```",
        "let porch = light;",
        "```",
        "",
        "# not a heading",
        "",
        "<b>not markup</b> ![not an image](https://images.example/a.png) \\*not leaning\\*",
      ].join("\n"),
    );
    const text = row(page, id).locator(".nx-text");
    await expect(text.locator("strong")).toHaveText("bold");
    await expect(text.locator("em")).toHaveText("leaning");
    await expect(text.locator("del")).toHaveText("gone");
    await expect(text.locator("code.nx-text-inline-code")).toHaveText("the code");
    await expect(text.getByRole("link", { name: "the trail" })).toHaveAttribute("title", "https://millrace-trail.org/river-loop");
    await expect(text.locator("blockquote")).toHaveText("somebody said this");
    await expect(text.locator("ul li")).toHaveText(["one", "two"]);
    await expect(text.locator("pre code")).toHaveText("let porch = light;");
    // No headings, images or raw HTML: the characters, as typed.
    await expect(text.locator("h1, h2, h3, img, b")).toHaveCount(0);
    await expect(text).toContainText("# not a heading");
    await expect(text).toContainText("<b>not markup</b>");
    await expect(text).toContainText("*not leaning*");
    // A link opens in the browser, never in the window.
    await text.getByRole("link", { name: "the trail" }).click();
    await expect.poll(() => did(page)).toContain("open:https://millrace-trail.org/river-loop");
    expect(page.url()).toContain("/tests/fixtures/next-chat-parity.html");
  });

  test("a link whose words are another address opens only where it goes, once (#508)", async ({ page }) => {
    await open(page);
    const decoy = row(page, await post(page, "[https://good.example/login](https://evil.example/steal)")).locator(".nx-text");
    const nested = row(page, await post(page, "[[https://a.example](https://b.example)](https://c.example)")).locator(".nx-text");
    // One click each. Both clicks' opens are asked for in order, so once the
    // second's has arrived, anything the first set off is in the list too.
    await decoy.getByRole("link").first().click();
    await nested.getByRole("link").first().click();
    await expect
      .poll(async () => (await did(page)).filter((line) => line.startsWith("open:")))
      .toEqual(["open:https://evil.example/steal", "open:https://c.example/"]);
    // One link each, and pointing at it says where it really goes.
    await expect(decoy.getByRole("link")).toHaveAttribute("title", "https://evil.example/steal");
    await expect(decoy.getByRole("link")).toHaveText("https://good.example/login");
    await expect(nested.getByRole("link")).toHaveAttribute("title", "https://c.example/");
    await expect(nested.getByRole("link")).toHaveText("[https://a.example](https://b.example)");
  });

  test("a link whose words name another site shows where it really goes, beside them (#580)", async ({ page }) => {
    await open(page);
    const decoy = row(page, await post(page, "pay here: [www.paypal.com](https://evil.example/steal)")).locator(".nx-text");
    const honest = row(page, await post(page, "[paypal.com](https://www.paypal.com/signin) and [the menu](https://evil.example/menu)")).locator(".nx-text");
    // The real site sits beside the words, outside the link, without pointing.
    await expect(decoy).toHaveText("pay here: www.paypal.com (evil.example)");
    await expect(decoy.getByRole("link")).toHaveText("www.paypal.com");
    await expect(decoy.locator(".nx-text-link-real")).toHaveText(" (evil.example)");
    // Words naming the same site, and ordinary words, are left as they are.
    await expect(honest).toHaveText("paypal.com and the menu");
    await expect(honest.locator(".nx-text-link-real")).toHaveCount(0);
  });

  test.describe("a time written with a zone, read in your clock (#584)", () => {
    // Somewhere with no summer time, so the answer doesn't move with the date.
    test.use({ timezoneId: "Asia/Kolkata", locale: "en-US" });

    test("is underlined, and pointing at it or tapping it says it in your clock", async ({ page }) => {
      await open(page);
      const text = row(page, await post(page, "Raid starts 20:00 UTC, dungeon at 1:00 PM UTC. Not at 8 PT, and `9pm UTC` is code.")).locator(".nx-text");
      const times = text.locator("time.nx-text-time");
      // The two clock times with a zone; a bare number and code are words.
      await expect(times).toHaveCount(2);
      await expect(times.first()).toContainText("20:00 UTC");
      // A screen reader hears it after the words, drawn by the stylesheet
      // so it isn't part of the words: copying the message copies only them.
      await expect(times.first()).toHaveText("20:00 UTC");
      expect(await times.first().evaluate((node) => getComputedStyle(node, "::after").content)).toBe('" (1:30 AM for you, the next day)"');
      const tip = page.locator(".k-tooltip");
      await times.first().hover();
      await expect(tip).toHaveText("1:30 AM for you, the next day");
      await page.mouse.move(0, 0);
      await expect(tip).toHaveCount(0);
      // A click keeps it open after the pointer leaves, as a tap does on a phone.
      await times.nth(1).click();
      await page.mouse.move(0, 0);
      await expect(tip).toHaveText("6:30 PM for you");
      await page.keyboard.press("Escape");
      await expect(tip).toHaveCount(0);
    });
  });

  test("the lines and indentation someone typed are drawn as typed (#289)", async ({ page }) => {
    await open(page);
    // Typed as the report did: a line, Shift+Enter, the next line, Enter.
    await box(page).click();
    await page.keyboard.type("N I C E");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("Nice is how I gotta be");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("Nicer than you all for free");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await did(page)).filter((line) => line.startsWith("sent:")).at(-1)).toContain(
      JSON.stringify({ body: "N I C E\nNice is how I gotta be\nNicer than you all for free" }).slice(1, -1),
    );
    const typed = log(page).locator(".nx-text-p", { hasText: "N I C E" });
    await expect(typed).toBeVisible();
    // Drawn, not only kept: what the page shows has the breaks, and the
    // paragraph is three lines tall.
    const drawn = async (paragraph: typeof typed) =>
      paragraph.evaluate((node) => ({
        text: node instanceof HTMLElement ? node.innerText : "",
        lines: Math.round(node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight)),
      }));
    expect(await drawn(typed)).toEqual({ text: "N I C E\nNice is how I gotta be\nNicer than you all for free", lines: 3 });

    // Indentation survives too, and a blank line still starts a new paragraph.
    const id = await post(page, "the steps:\n  first, the ladder\n    then the bulb\n\nand done");
    const paragraphs = row(page, id).locator(".nx-text-p");
    await expect(paragraphs).toHaveCount(2);
    expect(await drawn(paragraphs.first())).toEqual({ text: "the steps:\n  first, the ladder\n    then the bulb", lines: 3 });
    expect(await drawn(paragraphs.last())).toEqual({ text: "and done", lines: 1 });
  });

  test("empty lines someone typed are drawn as empty lines, as many as were typed (#985)", async ({ page }) => {
    await open(page);
    /** The space above each block after the first, in lines of the words. */
    const gaps = (words: Locator) =>
      words.evaluate((node) => {
        const line = parseFloat(getComputedStyle(node).lineHeight);
        const blocks = [...node.children].map((block) => block.getBoundingClientRect());
        return blocks.slice(1).map((block, i) => Math.round(((block.top - (blocks[i]?.bottom ?? 0)) / line) * 100) / 100);
      });

    // Typed as the report did: a line, Shift+Enter twice, the next line, Enter.
    await box(page).click();
    await page.keyboard.type("first");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("second");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await did(page)).filter((line) => line.startsWith("sent:")).at(-1)).toContain(
      JSON.stringify({ body: "first\n\nsecond" }).slice(1, -1),
    );
    const typed = log(page).locator(".nx-text", { hasText: "second" });
    await expect(typed).toBeVisible();
    expect(await gaps(typed)).toEqual([1]);

    // A run of three is three, and the same around a list, a quote and code,
    // and inside a quote.
    const id = await post(
      page,
      "one\n\n\n\ntwo\n\n- a\n- b\n\n\n> quoted\n>\n> still quoted\n\n```\ncode\n```\n\nlast",
    );
    const words = row(page, id).locator(".nx-text");
    expect(await gaps(words)).toEqual([3, 1, 2, 1, 1]);
    expect(await gaps(words.locator(".nx-text-quote"))).toEqual([1]);

    // None typed, none drawn: a list, code or a quote typed straight under a
    // line, and a line straight under each, sit a small step apart (more than
    // nothing, under half a line), at the top and inside a quote.
    const close = "line\n- a\nline\n```\ncode\n```\nline\n> q";
    const steps = async (words: Locator) => {
      const found = await gaps(words);
      expect(found.length).toBe(5);
      expect(found.every((gap) => gap > 0 && gap < 0.5), JSON.stringify(found)).toBe(true);
    };
    const top = await post(page, close);
    await steps(row(page, top).locator(".nx-text"));
    const quoted = await post(page, close.split("\n").map((line) => `> ${line}`).join("\n"));
    await steps(row(page, quoted).locator(".nx-text > .nx-text-quote"));
  });

  test("words are drawn in sans, code alone in mono, and names in the face their owner chose (CONV-5)", async ({ page }) => {
    await open(page);
    const id = await post(page, "the words, then `a bit of code`", "u-jules");
    const faces = await row(page, id).evaluate((node) => {
      const face = (selector: string) => {
        const found = node.querySelector(selector);
        return found ? getComputedStyle(found).fontFamily : "";
      };
      const mono = getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim();
      return { words: face(".nx-text-p"), code: face(".nx-text-inline-code"), name: face("[data-kit='Name']"), mono };
    });
    // Engines differ on quoting family names (Chromium keeps them, WebKit
    // drops them), so every name is compared without its quotes.
    const unquoted = (families: string) => families.replace(/["']/g, "");
    const monoFace = unquoted(faces.mono.split(",")[0]?.trim() ?? "");
    expect(monoFace).not.toBe("");
    expect(unquoted(faces.words)).not.toContain(monoFace);
    expect(unquoted(faces.code)).toContain(monoFace);
    // Jules chose Instrument Serif.
    expect(unquoted(faces.name)).toContain("Instrument Serif");
    // Nothing else in a message body is mono.
    const monoElsewhere = await log(page).evaluate((node, face) => {
      return [...node.querySelectorAll(".nx-text *, .nx-text")]
        .filter((element) => !element.closest("code, pre"))
        .filter((element) => getComputedStyle(element).fontFamily.replace(/["']/g, "").includes(face))
        .map((element) => element.tagName);
    }, monoFace);
    expect(monoElsewhere).toEqual([]);
  });

  test("a message that names you is marked; naming someone else or nobody isn't (CONV-18)", async ({ page }) => {
    await open(page);
    const mine = await post(page, "hey @matt, the bulb is in the drawer");
    const theirs = await post(page, "@jules you too");
    const nobody = await post(page, "@nobodyhere is a nice name");
    await expect(row(page, mine)).toHaveAttribute("data-names-me", "yes");
    await expect(row(page, mine).locator(".nx-mention")).toHaveAttribute("data-me", "yes");
    await expect(row(page, theirs)).not.toHaveAttribute("data-names-me", "yes");
    await expect(row(page, theirs).locator(".nx-mention")).not.toHaveAttribute("data-me", "yes");
    // A handle nobody answers to is just the characters.
    await expect(row(page, nobody).locator(".nx-mention")).toHaveCount(0);
    await expect(row(page, nobody)).toContainText("@nobodyhere is a nice name");
    // The mark is drawn, not only an attribute: the row differs from its neighbour.
    const looks = await page.evaluate(
      ([one, two]) =>
        [one, two].map((id) => {
          const node = document.querySelector(`[data-message="${id}"]`);
          if (!node) return "";
          const style = getComputedStyle(node);
          return `${style.backgroundColor} ${style.boxShadow} ${style.borderLeftColor} ${style.borderLeftWidth}`;
        }),
      [mine, theirs],
    );
    expect(looks[0]).not.toBe(looks[1]);
  });

  // #168's trial drew none; #485 brought them back, the Discord and Slack way.
  test("reactions the server stores are drawn as a pill each, offered by the smiley, and the menu is as it was (CONV-24)", async ({ page }) => {
    await open(page);
    const id = await post(page, "this deserves a heart", "u-eli", {
      reactions: [{ key: "❤️", user_ids: ["u-jules", "u-dave"], count: 2 }],
    });
    const pill = row(page, id).locator(".nx-react-pill").first();
    await expect(pill).toHaveAttribute("aria-label", "❤️ 2. Jules and Dave reacted.");
    await expect(pill.locator(".nx-react-count")).toHaveText("2");
    await row(page, id).hover();
    await expect(row(page, id).getByRole("button", { name: "React to Eli's message" })).toBeVisible();
    await row(page, id).getByRole("button", { name: /^Actions for/ }).click();
    await expect(page.getByRole("menu")).toBeVisible();
    const offered = await page.getByRole("menuitem").allTextContents();
    expect(offered.map((label) => label.trim())).toEqual(["Reply", "Pin", "Delete"]);
  });

  test("hovering a message shows its button and moves nothing (CONV-21)", async ({ page }) => {
    await open(page);
    const boxes = () =>
      log(page).evaluate((node) =>
        [...node.querySelectorAll("[data-message]")].map((message) => {
          const rect = message.getBoundingClientRect();
          const inner = [...message.querySelectorAll("*")].map((child) => {
            const box = child.getBoundingClientRect();
            return `${Math.round(box.x * 10)},${Math.round(box.y * 10)},${Math.round(box.width * 10)},${Math.round(box.height * 10)}`;
          });
          return `${message.getAttribute("data-message")} ${rect.x} ${rect.y} ${rect.width} ${rect.height} ${inner.join(" ")}`;
        }),
      );
    const target = row(page, "m000014");
    const button = target.locator(".nx-msg-actions");
    await page.mouse.move(5, 5);
    await expect(button).toHaveCSS("opacity", "0");
    // Wait for the conversation to settle: the trail's card arrives on its
    // own, and then the bare address gives way to the card alone.
    await expect(row(page, "m000013").locator(".nx-linkcard")).toBeVisible();
    await expect(row(page, "m000013").locator(".nx-text")).toHaveCount(0);
    const before = await boxes();
    await target.hover();
    await expect(button).toHaveCSS("opacity", "1");
    expect(await boxes()).toEqual(before);
  });
});

test.describe("a pinned message with no words (T-908)", () => {
  /** The pin sits beside the bottom of what the message shows, as it follows the last line of words. */
  async function besideTheBottom(page: Page, id: string, shown: string) {
    const [thing, mark] = [await row(page, id).locator(shown).first().boundingBox(), await row(page, id).locator(".nx-msg-pinned").boundingBox()];
    expect(thing && mark && mark.x >= thing.x + thing.width).toBe(true);
    expect(thing && mark && Math.abs(mark.y + mark.height - (thing.y + thing.height)) <= 8).toBe(true);
  }
  async function pin(page: Page, id: string) {
    await row(page, id).hover();
    await row(page, id).getByRole("button", { name: /^Actions for/ }).click();
    await page.getByRole("menuitem", { name: "Pin" }).click();
    await expect(row(page, id).locator(".nx-msg-pinned")).toBeVisible();
  }

  test("only a link: its pin is beside its card", async ({ page }) => {
    await open(page);
    const only = row(page, "m000013");
    await expect(only.locator(".nx-linkcard")).toBeVisible();
    await expect(only.locator(".nx-text")).toHaveCount(0);
    await pin(page, "m000013");
    await besideTheBottom(page, "m000013", ".nx-linkcard");
  });

  test("only a picture: its pin is beside the picture, not above it", async ({ page }) => {
    await open(page);
    const id = await post(page, "", "u-eli", {
      attachments: [
        { id: "pinned-pic", filename: "porch.png", mime: "image/png", size_bytes: 48_000, url: "/media/pinned-pic", width: 240, height: 160, duration_ms: null, blurhash: null, poster_url: null, starred_at: null, uploader_id: "u-eli", created_at: Date.parse("2026-09-25T22:50:00") },
      ],
    });
    await pin(page, id);
    await besideTheBottom(page, id, ".nx-att-image");
  });
});

test.describe("changing a message", () => {
  const MINE = "m000014";

  async function startEditing(page: Page) {
    await row(page, MINE).hover();
    await row(page, MINE).getByRole("button", { name: /^Actions for/ }).click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    const edit = row(page, MINE).getByRole("combobox", { name: "Edit this message" });
    await expect(edit).toBeFocused();
    return edit;
  }

  test("an edit starts with the cursor at the end, and Escape gives it up, saving nothing (CONV-23)", async ({ page }) => {
    await open(page);
    const edit = await startEditing(page);
    const length = (await edit.inputValue()).length;
    expect(await edit.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd])).toEqual([length, length]);
    await edit.pressSequentially(" Maybe 10?");
    await edit.press("Escape");
    await expect(row(page, MINE).getByRole("combobox", { name: "Edit this message" })).toHaveCount(0);
    await expect(row(page, MINE)).toContainText("Count me in. Let's put the details in #weekend-plans when we know.");
    await expect(row(page, MINE)).not.toContainText("Maybe 10?");
    expect((await did(page)).filter((line) => line.startsWith("PATCH"))).toEqual([]);
  });

  test("a refused edit says why on the spot and keeps the words (CONV-23)", async ({ page }) => {
    await open(page, "room=r-general&refuse");
    const edit = await startEditing(page);
    await edit.pressSequentially(" Maybe 10?");
    await edit.press("Enter");
    await expect(row(page, MINE)).toContainText("The host has locked this room's history.");
    await expect(edit).toHaveValue("Count me in. Let's put the details in #weekend-plans when we know. Maybe 10?");
    await expect.poll(async () => (await did(page)).filter((line) => line.startsWith("PATCH /messages/m000014"))).toHaveLength(1);
  });

  test("a refused delete is said on that message, and the message stays (CONV-22)", async ({ page }) => {
    await open(page, "room=r-general&refuse");
    await row(page, MINE).hover();
    await row(page, MINE).getByRole("button", { name: /^Actions for/ }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.getByRole("menuitem", { name: "Delete for good" }).click();
    await expect(row(page, MINE).getByRole("alert")).toHaveText("The host has locked this room's history.");
    await expect(row(page, MINE)).toContainText("Count me in.");
    // Said on that message only.
    await expect(log(page).getByRole("alert")).toHaveCount(1);
  });
});

test.describe("the message box", () => {
  test("holds 8,000 characters and says so near the ceiling, before anything goes to the server (COMP-8)", async ({ page }) => {
    await open(page);
    await box(page).fill("a".repeat(7_900));
    await expect(page.getByText("100 characters left")).toBeVisible();
    await box(page).fill("b".repeat(8_050));
    await expect(box(page)).toHaveValue("b".repeat(8_000));
    await expect(page.getByText("0 characters left")).toBeVisible();
    await box(page).fill("short again");
    await expect(page.getByText(/characters left/)).toHaveCount(0);
  });

  test("takes ten files for a message and says so about the eleventh (COMP-8)", async ({ page }) => {
    await open(page);
    const files = Array.from({ length: 11 }, (_, index) => ({ name: `note-${index + 1}.txt`, mimeType: "text/plain", buffer: Buffer.from(`note ${index + 1}`) }));
    await page.locator(".nx-composer input[type='file']").setInputFiles(files);
    const listed = page.getByRole("list", { name: "Files for this message" }).getByRole("listitem");
    await expect(listed).toHaveCount(10);
    await expect(page.locator(".nx-composer").getByRole("alert")).toHaveText("One message carries at most 10 files.");
    // The eleventh never went up.
    await expect.poll(async () => (await did(page)).filter((line) => line === "POST /uploads as token-1")).toHaveLength(10);
  });

  // #673: on Linux WebKitGTK hands the page a drop with no files, so the
  // shell takes it (src-tauri/src/dropped.rs) and the box it landed on asks
  // for them. The page still sees the drag go over it, with no files in it.
  test("on Linux, a drop the shell took goes to the box it landed on, with its files (#673)", async ({ page }) => {
    await open(page);
    const dragOver = (selector: string) =>
      page.locator(selector).first().evaluate((node) => {
        node.dispatchEvent(new DragEvent("dragover", { dataTransfer: new DataTransfer(), bubbles: true, cancelable: true }));
      });
    const listed = page.getByRole("list", { name: "Files for this message" });
    const asked = async () => (await page.evaluate(() => document.body.dataset.did ?? "")).split("|").filter((line) => line.startsWith("dropped_file"));

    // Over the box, then dropped: the picture and the text file attach, and
    // the folder says why it didn't.
    await dragOver(".nx-composer");
    await page.evaluate(() =>
      window.parity?.shellDrop(
        [
          { name: "porch.png", bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3] },
          { name: "Photos", problem: "folder" },
          { name: "notes.txt", bytes: [104, 105] },
        ],
        { x: 5, y: 5 },
      ),
    );
    await expect(listed).toContainText("porch.png");
    await expect(listed).toContainText("notes.txt");
    await expect(page.getByText("Photos is a folder. Drop the files in it instead.")).toBeVisible();
    expect(await asked()).toEqual(["dropped_files", "dropped_file:0", "dropped_file:2"]);

    // Over the conversation instead: nothing is asked for or attached.
    await dragOver("[role='log']");
    await page.evaluate(() => window.parity?.shellDrop([{ name: "elsewhere.png", bytes: [1, 2, 3] }], { x: 5, y: 5 }));
    await page.waitForTimeout(300);
    await expect(listed).not.toContainText("elsewhere.png");
    expect(await asked()).toHaveLength(3);

    // No drag seen, as when the engine sent none: where the drop landed says
    // which box. Too big says so, and nothing else is read.
    await page.waitForTimeout(1100);
    const middle = await page.locator(".nx-composer-input").boundingBox();
    if (!middle) throw new Error("no box");
    await page.evaluate(
      (at) => window.parity?.shellDrop([{ name: "film.mov", problem: "too_big" }, { name: "late.txt", bytes: [111, 107] }], at),
      { x: middle.x + middle.width / 2, y: middle.y + middle.height / 2 },
    );
    await expect(listed).toContainText("late.txt");
    await expect(page.getByText("film.mov is too big to send. A file can be 500 MB at most.")).toBeVisible();
    expect(page.url()).toContain("/tests/fixtures/next-chat-parity.html");
  });

  test("a file dropped on the box or pasted into it is shared, and the drop never leaves the page (COMP-11)", async ({ page }) => {
    await open(page);
    const dropped = await page.locator(".nx-composer").evaluate((form) => {
      const data = new DataTransfer();
      data.items.add(new File(["porch"], "porch.txt", { type: "text/plain" }));
      const over = new DragEvent("dragover", { dataTransfer: data, bubbles: true, cancelable: true });
      const drop = new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true });
      // Both cancelled: a drop the page doesn't cancel is a drop the webview follows.
      return { over: !form.dispatchEvent(over), drop: !form.dispatchEvent(drop) };
    });
    expect(dropped).toEqual({ over: true, drop: true });
    const listed = page.getByRole("list", { name: "Files for this message" });
    await expect(listed).toContainText("porch.txt");

    const pasted = await box(page).evaluate((field) => {
      const data = new DataTransfer();
      data.items.add(new File(["light"], "light.txt", { type: "text/plain" }));
      const paste = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
      return !field.dispatchEvent(paste);
    });
    expect(pasted).toBe(true);
    await expect(listed).toContainText("light.txt");
    await expect(box(page)).toHaveValue("");
    expect(page.url()).toContain("/tests/fixtures/next-chat-parity.html");
  });
});

/** Justin B, whose username is nothing like his name (#267), arriving on the server as a frame. */
const JUSTIN = {
  id: "u-justin",
  username: "bendthebracket",
  display_name: "Justin B",
  is_host: false,
  style: { font_key: "inter", weight: 700, italic: false, fill: { kind: "solid", color: "sky" }, effect: "none", msg_font_key: null },
  status: null,
  entrance_sound: null,
  last_seen_at: null,
};

async function arrives(page: Page, user: Record<string, unknown> = JUSTIN) {
  await page.evaluate((person) => window.parity?.frame({ op: "user.update", d: person } as never), user);
}

const people = (page: Page) => page.getByRole("listbox", { name: "People to mention" });
const offered = (page: Page) => people(page).getByRole("option");
const sent = async (page: Page) => (await did(page)).filter((line) => line.startsWith("sent:"));

test.describe("mentioning somebody by the name you know (#267)", () => {
  test("@ju lists Justin B, and Enter puts in @bendthebracket and a space without sending", async ({ page }) => {
    await open(page);
    await arrives(page);
    await box(page).click();
    await box(page).pressSequentially("hey @ju");
    // Jules is in #general, so she comes first; Justin isn't, so he follows.
    await expect(offered(page)).toHaveText([/^Jules\s*@jules$/, /^Justin B\s*@bendthebracket$/]);
    await expect(offered(page).first()).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("ArrowDown");
    await expect(offered(page).nth(1)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect(box(page)).toHaveValue("hey @bendthebracket ");
    await expect(people(page)).toHaveCount(0);
    await expect(box(page)).toBeFocused();
    expect(await sent(page)).toEqual([]);
    // The caret is after the space: what's typed next follows it.
    await page.keyboard.type("look");
    await expect(box(page)).toHaveValue("hey @bendthebracket look");
    // With the list closed, Enter sends as ever, and what's stored is the username.
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await sent(page)).join()).toContain('"body":"hey @bendthebracket look"');
  });

  test("Escape closes the list and keeps what was typed; Enter with the list open never sends", async ({ page }) => {
    await open(page);
    await box(page).click();
    await box(page).pressSequentially("@ca");
    await expect(offered(page)).toHaveText([/^Callie/]);
    await page.keyboard.press("Control+Enter");
    await expect(box(page)).toHaveValue("@callie ");
    expect(await sent(page)).toEqual([]);

    await box(page).fill("");
    await box(page).pressSequentially("ask @ca");
    await expect(people(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(people(page)).toHaveCount(0);
    await expect(box(page)).toHaveValue("ask @ca");
    await expect(box(page)).toHaveAttribute("aria-expanded", "false");
    // It stays closed on that @, however much more is typed.
    await page.keyboard.type("l");
    await expect(people(page)).toHaveCount(0);
    // A new @ opens it again.
    await page.keyboard.type(" and @d");
    await expect(offered(page)).toHaveText([/^Dave/]);
  });

  test("a click on somebody puts them in, and the box keeps the keyboard", async ({ page }) => {
    await open(page);
    await arrives(page);
    await box(page).click();
    await box(page).pressSequentially("@bend");
    await offered(page).filter({ hasText: "Justin B" }).click();
    await expect(box(page)).toHaveValue("@bendthebracket ");
    await expect(box(page)).toBeFocused();
    await expect(people(page)).toHaveCount(0);
  });

  test("an address opens nothing, nor does code", async ({ page }) => {
    await open(page);
    await box(page).click();
    await box(page).pressSequentially("write to you@example.com");
    await expect(people(page)).toHaveCount(0);
    await expect(box(page)).toHaveAttribute("aria-expanded", "false");
    // Inside a code span it's the characters typed, never a mention.
    await box(page).fill("");
    await box(page).pressSequentially("`@ju`");
    await page.keyboard.press("ArrowLeft");
    await expect(people(page)).toHaveCount(0);
    await expect(box(page)).toHaveAttribute("aria-expanded", "false");
  });

  test("a DM lists only its people, never you", async ({ page }) => {
    await open(page, "room=d-eli-sam");
    await arrives(page);
    await box(page).click();
    await box(page).pressSequentially("@");
    await expect(offered(page)).toHaveText([/^Eli/, /^Sam/]);
  });

  test("the list is the box's listbox: named, reached by the keys, the highlighted one announced", async ({ page }) => {
    await open(page);
    await box(page).click();
    await expect(box(page)).toHaveAttribute("aria-expanded", "false");
    await box(page).pressSequentially("@");
    await expect(box(page)).toHaveAttribute("aria-expanded", "true");
    await expect(box(page)).toHaveAttribute("aria-autocomplete", "list");
    const list = people(page);
    await expect(list).toBeVisible();
    await expect(box(page)).toHaveAttribute("aria-controls", (await list.getAttribute("id")) ?? "none");
    // Everyone on the server but you: #general's people first, then the rest, by name.
    await expect(offered(page)).toHaveText([/^Eli/, /^Jules/, /^Callie/, /^Dave/, /^Jen/, /^Sam/]);
    const highlighted = async () => {
      const id = await box(page).getAttribute("aria-activedescendant");
      return id === null ? null : page.evaluate((one) => document.getElementById(one)?.getAttribute("aria-label") ?? null, id);
    };
    expect(await highlighted()).toBe("Eli, @eli");
    await page.keyboard.press("ArrowUp");
    expect(await highlighted()).toBe("Sam, @sam");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    expect(await highlighted()).toBe("Jules, @jules");
    await expect(list.locator('[aria-selected="true"]')).toHaveAttribute("aria-label", "Jules, @jules");
    // Tab takes the highlighted one too.
    await page.keyboard.press("Tab");
    await expect(box(page)).toHaveValue("@jules ");
    await expect(box(page)).toBeFocused();
    // The list floats above the box, inside the window, in the kit's rows.
    await page.keyboard.type("@");
    const [floating, field] = [await list.boundingBox(), await page.locator(".nx-composer-box").boundingBox()];
    expect(floating && field && floating.y + floating.height <= field.y && floating.y >= 0).toBe(true);
    const heights = await offered(page).evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
    expect(new Set(heights)).toEqual(new Set([32]));
  });

  test("an input method composing neither opens the list nor moves it", async ({ page }) => {
    await open(page);
    await box(page).click();
    await box(page).dispatchEvent("compositionstart", { data: "" });
    await page.keyboard.insertText("@ju");
    await expect(people(page)).toHaveCount(0);
    await box(page).dispatchEvent("compositionend", { data: "@ju" });
    await expect(people(page)).toBeVisible();
    await expect(offered(page).first()).toHaveAttribute("aria-selected", "true");
    // Keys the input method is still using belong to it: nothing moves, nothing is chosen or sent.
    await box(page).dispatchEvent("compositionstart", { data: "" });
    await box(page).evaluate((field) => {
      for (const key of ["ArrowDown", "Enter", "Tab"]) field.dispatchEvent(new KeyboardEvent("keydown", { key, isComposing: true, bubbles: true, cancelable: true }));
    });
    await expect(offered(page).first()).toHaveAttribute("aria-selected", "true");
    await expect(box(page)).toHaveValue("@ju");
    expect(await sent(page)).toEqual([]);
  });

  test("a mention reads as the name people know, the username in its tooltip, looked up live", async ({ page }) => {
    await open(page);
    await arrives(page);
    const id = await post(page, "ask @bendthebracket about the bulb");
    const mention = row(page, id).locator(".nx-mention");
    await expect(mention).toHaveText("@Justin B");
    await expect(mention).toHaveAttribute("title", "@bendthebracket");
    // In the mention's own highlight, not his name's face or color.
    const looks = await mention.evaluate((node) => {
      const words = getComputedStyle(node.closest(".nx-text") ?? node);
      const own = getComputedStyle(node);
      return { same: own.fontFamily === words.fontFamily, color: own.color };
    });
    expect(looks.same).toBe(true);
    // A changed name shows in old messages too.
    await arrives(page, { ...JUSTIN, display_name: "Justin Bend" });
    await expect(mention).toHaveText("@Justin Bend");
    // A handle nobody has stays as typed.
    const nobody = await post(page, "@nobodyhere hi");
    await expect(row(page, nobody)).toContainText("@nobodyhere hi");
    await expect(row(page, nobody).locator(".nx-mention")).toHaveCount(0);
    // A mention of you keeps its stronger mark.
    const mine = await post(page, "@matt the porch light");
    await expect(row(page, mine).locator(".nx-mention")).toHaveText("@Matt");
    await expect(row(page, mine).locator(".nx-mention")).toHaveAttribute("data-me", "yes");
    await expect(row(page, mine)).toHaveAttribute("data-names-me", "yes");
  });
});

test.describe("files", () => {
  test("a file goes up as slot, bytes and complete, shows it's going up, and the message carries it (FILE-1)", async ({ page }) => {
    await open(page, "room=r-general&holdparts");
    await page.locator(".nx-composer input[type='file']").setInputFiles({ name: "porch-plan.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF plan") });
    const going = page.getByRole("progressbar", { name: "Uploading porch-plan.pdf" });
    await expect(going).toBeVisible();
    // Still going up: Send waits, and the draft is kept.
    await box(page).fill("the plan");
    await box(page).press("Enter");
    await expect(page.locator(".nx-composer").getByRole("alert")).toHaveText("The file is still uploading. Your draft is kept here.");
    await expect(box(page)).toHaveValue("the plan");

    await page.evaluate(() => window.parity?.release());
    await expect(going).toHaveCount(0);
    const asked = await did(page);
    const slot = asked.indexOf("POST /uploads as token-1");
    const bytes = asked.indexOf("PUT /store/f-1/1");
    const complete = asked.indexOf("POST /uploads/f-1/complete as token-1");
    expect(slot).toBeGreaterThanOrEqual(0);
    expect(bytes).toBeGreaterThan(slot);
    expect(complete).toBeGreaterThan(bytes);

    await box(page).press("Enter");
    await expect.poll(async () => (await did(page)).filter((line) => line.startsWith("sent:")).at(-1)).toBe(
      `sent:${JSON.stringify({ body: "the plan", reply_to: null, attachment_ids: ["f-1"] })}`,
    );
    await expect(page.getByRole("list", { name: "Files for this message" })).toHaveCount(0);
    await expect(log(page).locator(".nx-att-name", { hasText: "porch-plan.pdf" })).toBeVisible();
  });

  test("a part the file store drops is sent again, and the file still goes up whole (FILE-1)", async ({ page }) => {
    await open(page, "room=r-general&flakystore");
    await page.locator(".nx-composer input[type='file']").setInputFiles({ name: "porch-plan.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF plan") });
    await expect.poll(async () => (await did(page)).includes("POST /uploads/f-1/complete as token-1")).toBe(true);
    expect((await did(page)).filter((line) => line === "PUT /store/f-1/1")).toHaveLength(2);
    const file = page.getByRole("list", { name: "Files for this message" }).getByRole("listitem");
    await expect(file.getByRole("progressbar")).toHaveCount(0);
    await expect(file).not.toContainText(/didn't|refused|couldn't/i);
  });

  // A picture shows a small copy of itself before it's sent (#397): a phone's
  // photo is named like 9D836261-….jpg. 60 by 40, red on the left half and
  // blue on the right, so the square middle is 40 by 40.
  test("a picture shows a small copy of itself in the box, made on the device, and other files keep the icon (#397)", async ({ page }) => {
    const picture = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAADwAAAAoCAIAAAAt2Q6oAAAAP0lEQVR42u3OMQ0AAAgDMIQhghvFyELFviYV0LrpkN4LKWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlp6WT6AWxeoxXlCpdWAAAAAElFTkSuQmCC",
      "base64",
    );
    await open(page);
    await page.locator(".nx-composer input[type='file']").setInputFiles([
      { name: "9D836261-01DD-4B5A-A86D-808DAF13E7F3.png", mimeType: "image/png", buffer: picture },
      { name: "IMG_0042.heic", mimeType: "image/heic", buffer: Buffer.from("not a picture this engine reads") },
      { name: "porch-plan.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF plan") },
    ]);
    const listed = page.getByRole("list", { name: "Files for this message" }).getByRole("listitem");
    await expect(listed).toHaveCount(3);
    const thumb = listed.nth(0).locator("img.nx-composer-file-thumb");
    await expect(thumb).toBeVisible();
    // The copy is the picture's square middle, nothing asked of the server.
    await expect.poll(() => thumb.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])).toEqual([40, 40]);
    const src = (await thumb.getAttribute("src")) ?? "";
    expect(src).toMatch(/^blob:/);
    expect((await did(page)).some((line) => line.includes(src))).toBe(false);
    // Drawn at the token's size, square, beside the name.
    const box = await thumb.boundingBox();
    expect([box?.width, box?.height]).toEqual([40, 40]);
    await expect(listed.nth(0).locator(".nx-composer-file-name")).toHaveText("9D836261-01DD-4B5A-A86D-808DAF13E7F3.png");
    // Unreadable, and not a picture: the file icon, as before.
    for (const at of [1, 2]) {
      await expect(listed.nth(at).locator("img")).toHaveCount(0);
      await expect(listed.nth(at).locator(".k-icon")).toHaveCount(2);
    }
    // Taken out, its copy is let go of.
    await page.getByRole("button", { name: "Don't send 9D836261-01DD-4B5A-A86D-808DAF13E7F3.png" }).click();
    await expect(listed).toHaveCount(2);
    expect(await page.evaluate(async (url) => fetch(url).then(() => "kept", () => "gone"), src)).toBe("gone");
  });

  test("a file the server won't take says so on that file, and the rest of the box is untouched (FILE-1)", async ({ page }) => {
    await open(page, "room=r-general&uploadrefuse");
    await box(page).fill("keep me");
    await page.locator(".nx-composer input[type='file']").setInputFiles({ name: "huge.mov", mimeType: "video/quicktime", buffer: Buffer.from("big") });
    const file = page.getByRole("list", { name: "Files for this message" }).getByRole("listitem");
    await expect(file).toContainText("That file is bigger than this server takes.");
    await expect(box(page)).toHaveValue("keep me");
    // The same bytes would only be refused again (#801).
    await expect(file.getByRole("button", { name: "Try again" })).toHaveCount(0);
  });

  // #801: the server works on two pictures at a time. One that waits too
  // long is told to ask again in a moment, and the server keeps what it sent.
  test("a picture the server was too busy for is finished once the server has room, without being sent again (#801)", async ({ page }) => {
    await open(page, "room=r-general&uploadbusy=2&busyms=1500");
    await page.locator(".nx-composer input[type='file']").setInputFiles({ name: "porch.png", mimeType: "image/png", buffer: Buffer.from("not really a png") });
    const file = page.getByRole("list", { name: "Files for this message" }).getByRole("listitem");
    await expect(file.locator(".nx-composer-file-waiting")).toHaveText("Waiting for the server…");
    await expect.poll(async () => (await did(page)).filter((line) => line === "POST /uploads/f-1/complete as token-1"), { timeout: 10_000 }).toHaveLength(3);
    await expect(file.locator(".nx-composer-file-waiting")).toHaveCount(0);
    await expect(file).not.toContainText("busy");
    await expect(file.getByRole("button", { name: "Try again" })).toHaveCount(0);
    const asked = await did(page);
    expect(asked.filter((line) => line === "POST /uploads as token-1"), "one slot").toHaveLength(1);
    expect(asked.filter((line) => line === "PUT /store/f-1/1"), "the bytes went once").toHaveLength(1);
  });

  test("still too busy after a few goes, the picture says so and offers Try again, which sends it (#801)", async ({ page }) => {
    await open(page, "room=r-general&uploadbusy=4");
    await page.locator(".nx-composer input[type='file']").setInputFiles({ name: "porch.png", mimeType: "image/png", buffer: Buffer.from("not really a png") });
    const file = page.getByRole("list", { name: "Files for this message" }).getByRole("listitem");
    await expect(file).toContainText("The server is busy with other pictures. Send this one again in a moment.");
    const again = file.getByRole("button", { name: "Try again" });
    await expect(again).toBeVisible();
    expect(await did(page)).toContain("DELETE /uploads/f-1 as token-1");

    await again.click();
    await expect(again).toHaveCount(0);
    await expect.poll(async () => (await did(page)).includes("POST /uploads/f-2/complete as token-1")).toBe(true);
    await expect(file).not.toContainText("busy");
    await box(page).fill("the porch");
    await box(page).press("Enter");
    await expect.poll(async () => (await did(page)).filter((line) => line.startsWith("sent:")).at(-1)).toBe(
      `sent:${JSON.stringify({ body: "the porch", reply_to: null, attachment_ids: ["f-2"] })}`,
    );
  });

  // A slot holds its file's size against the pool everybody shares (#503):
  // a file taken out mid-upload stops sending and gives it back at once,
  // rather than finishing into a file nothing will ever post.
  test("a file taken out while it's still going up stops going up, and its space is given back (#503)", async ({ page }) => {
    await open(page, "room=r-general&holdparts");
    await page.locator(".nx-composer input[type='file']").setInputFiles({ name: "long-video.mov", mimeType: "video/quicktime", buffer: Buffer.from("big") });
    const listed = page.getByRole("list", { name: "Files for this message" });
    await expect(listed.getByRole("progressbar", { name: "Uploading long-video.mov" })).toBeVisible();
    await expect.poll(async () => did(page)).toContain("PUT /store/f-1/1");

    await page.getByRole("button", { name: "Don't send long-video.mov" }).click();
    await expect(listed).toHaveCount(0);
    await expect.poll(async () => did(page)).toContain("stopped PUT /store/f-1/1");
    await expect.poll(async () => did(page)).toContain("DELETE /uploads/f-1 as token-1");
    expect(await did(page)).not.toContain("POST /uploads/f-1/complete as token-1");
  });

  test("a file can be taken out before sending, and one already up is withdrawn from the server (FILE-2)", async ({ page }) => {
    await open(page);
    await page.locator(".nx-composer input[type='file']").setInputFiles({ name: "wrong-photo.txt", mimeType: "text/plain", buffer: Buffer.from("oops") });
    const listed = page.getByRole("list", { name: "Files for this message" });
    await expect.poll(async () => (await did(page)).includes("POST /uploads/f-1/complete as token-1")).toBe(true);
    await expect(listed.getByRole("progressbar")).toHaveCount(0);
    await page.getByRole("button", { name: "Don't send wrong-photo.txt" }).click();
    await expect(listed).toHaveCount(0);
    await expect.poll(async () => did(page)).toContain("DELETE /uploads/f-1 as token-1");
    // Nothing of it goes with the next message.
    await box(page).fill("just words");
    await box(page).press("Enter");
    await expect.poll(async () => (await did(page)).filter((line) => line.startsWith("sent:")).at(-1)).toBe(
      `sent:${JSON.stringify({ body: "just words", reply_to: null, attachment_ids: null })}`,
    );
  });
});

test.describe("a send nobody answers", () => {
  test("gives up after its deadline and says it wasn't confirmed, not that it was lost (COMP-4)", async ({ page }) => {
    await page.clock.install({ time: new Date("2026-09-25T22:52:00") });
    await open(page, "room=r-general&hang");
    await page.clock.pauseAt(new Date("2026-09-25T22:53:00"));
    await box(page).fill("did this land?");
    await box(page).press("Enter");
    await expect.poll(async () => (await did(page)).filter((line) => line.startsWith("sent:"))).toHaveLength(1);
    // Still waiting, just short of the deadline: nothing said yet.
    await page.clock.runFor(29_000);
    await expect(page.locator(".nx-composer").getByRole("alert")).toHaveCount(0);
    await page.clock.runFor(2_000);
    await expect(page.locator(".nx-composer").getByRole("alert")).toHaveText(
      "The server did not confirm the request. Check whether it arrived before trying again.",
    );
    // The words are kept, to send again once you've looked.
    await expect(box(page)).toHaveValue("did this land?");
  });
});

test("a send that can't reach the server says so in the chat's words, and keeps the message", async ({ page }) => {
  await open(page, "room=r-general&offline");
  await box(page).fill("anyone there?");
  await box(page).press("Enter");
  // Not the sign-in's "check the address", and not "not confirmed": it never left.
  await expect(page.locator(".nx-composer").getByRole("alert")).toHaveText("Couldn't reach the server. Your message is kept here.");
  await expect(box(page)).toHaveValue("anyone there?");
});

test.describe("files in the conversation", () => {
  function attachment(id: string, filename: string, mime: string, extra: Record<string, unknown> = {}) {
    return {
      id,
      filename,
      mime,
      size_bytes: 48_000,
      url: `/media/${id}`,
      width: null,
      height: null,
      duration_ms: null,
      blurhash: null,
      poster_url: null,
      starred_at: null,
      uploader_id: "u-eli",
      created_at: Date.parse("2026-09-25T22:50:00"),
      ...extra,
    };
  }

  test("a picture has its true shape before its bytes arrive, a tall one is capped at 400, a very tall one is kept wide enough to see, and none moves its row (FILE-3, #512)", async ({ page }) => {
    await open(page);
    // The pictures' bytes wait until the test lets them go. (Routed after
    // opening: the newest route that matches is the one that answers.)
    let letGo: () => void = () => undefined;
    const waiting = new Promise<void>((settle) => {
      letGo = settle;
    });
    await page.route(`${SERVER}/media/pic-*`, async (route) => {
      await waiting;
      const shapes: Record<string, [number, number]> = { "pic-tall": [900, 2400], "pic-strip": [1080, 8000] };
      const [w, h] = shapes[route.request().url().split("/").pop() ?? ""] ?? [320, 180];
      await route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#445"/></svg>` });
    });
    const id = await post(page, "three pictures", "u-eli", {
      attachments: [
        attachment("pic-wide", "wide.svg", "image/svg+xml", { width: 320, height: 180 }),
        attachment("pic-tall", "tall.svg", "image/svg+xml", { width: 900, height: 2400 }),
        // A phone's scrolling screenshot: its own shape at 400 tall is a 54 px strip.
        attachment("pic-strip", "scroll.svg", "image/svg+xml", { width: 1080, height: 8000 }),
      ],
    });
    const pictures = row(page, id).locator(".nx-att-image img");
    await expect(pictures).toHaveCount(3);
    await expect(pictures.first()).toHaveAttribute("loading", "lazy");
    const sizes = () =>
      pictures.evaluateAll((images) =>
        images.map((image) => {
          const box = image.getBoundingClientRect();
          return [Math.round(box.width), Math.round(box.height)];
        }),
      );
    const rowHeight = () => row(page, id).evaluate((node) => node.getBoundingClientRect().height);
    // Nothing has arrived yet.
    expect(await pictures.evaluateAll((images) => images.map((image) => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0))).toEqual([false, false, false]);
    const before = await sizes();
    const [wideW = 0, wideH = 0] = before[0] ?? [];
    const [tallW = 0, tallH = 0] = before[1] ?? [];
    // True shape, inside the frame's caps (320 wide with its border, 400 tall).
    expect(wideW).toBeGreaterThan(300);
    expect(wideW).toBeLessThanOrEqual(320);
    expect(Math.abs(wideW / wideH - 320 / 180)).toBeLessThan(0.03);
    expect(tallH).toBe(400);
    expect(Math.abs(tallW / tallH - 900 / 2400)).toBeLessThan(0.01);
    // Kept 120 wide rather than a sliver (#512).
    expect(before[2]).toEqual([120, 400]);
    const heightBefore = await rowHeight();

    letGo();
    // Pictures load as they come into view, and the three together are taller
    // than the conversation: bring each one in until all have arrived.
    await expect
      .poll(async () => {
        for (const picture of await pictures.all()) await picture.scrollIntoViewIfNeeded();
        return pictures.evaluateAll((images) => images.every((image) => (image as HTMLImageElement).naturalWidth > 0));
      })
      .toBe(true);
    expect(await sizes()).toEqual(before);
    expect(await rowHeight()).toBe(heightBefore);
  });

  test("a picture that can't be loaded says so in a card with Load again, never the broken-picture icon (#512)", async ({ page }) => {
    await open(page);
    let gone = true;
    await page.route(`${SERVER}/media/pic-gone`, (route) =>
      gone
        ? route.fulfill({ status: 404, body: "" })
        : route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#445"/></svg>` }),
    );
    const id = await post(page, "the lake", "u-eli", { attachments: [attachment("pic-gone", "lake.jpg", "image/jpeg", { width: 320, height: 180 })] });
    const card = row(page, id).locator(".nx-att-card[data-picture='failed']");
    await expect(card).toBeVisible();
    await expect(card.locator(".nx-att-failed-note")).toHaveText("Couldn't load this picture.");
    // Not announced: with the server out of reach, every picture in view would interrupt at once.
    await expect(card.getByRole("alert")).toHaveCount(0);
    await expect(card).toContainText("lake.jpg");
    await expect(row(page, id).locator("img")).toHaveCount(0);

    // It's back: one more go, right here, and the keyboard lands on the picture.
    gone = false;
    await card.getByRole("button", { name: "Load again" }).click();
    const picture = row(page, id).getByRole("button", { name: "Open lake.jpg" });
    await expect(picture).toBeFocused();
    await expect.poll(() => picture.locator("img").evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBe(320);
  });

  test("the viewer says so when the original can't be loaded, rather than a broken-picture icon (#512)", async ({ page }) => {
    await open(page);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#445"/></svg>`;
    await page.route(`${SERVER}/media/pic-copy`, (route) => route.fulfill({ contentType: "image/svg+xml", body: svg }));
    await page.route(`${SERVER}/media/pic-original`, (route) => route.fulfill({ status: 404, body: "" }));
    const id = await post(page, "the lake", "u-eli", {
      attachments: [attachment("pic-original", "lake.jpg", "image/jpeg", { width: 320, height: 180, display_url: "/media/pic-copy" })],
    });
    await row(page, id).getByRole("button", { name: "Open lake.jpg" }).click();
    const viewer = page.getByRole("dialog", { name: "lake.jpg" });
    await expect(viewer.getByRole("alert")).toHaveText("Couldn't load this picture.");
    await expect(viewer.locator("img")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
  });

  test("video gets its poster and its player, audio Linger's player, anything else one line and a download button (FILE-5)", async ({ page }) => {
    await open(page);
    const id = await post(page, "three files", "u-eli", {
      attachments: [
        attachment("vid-1", "porch-timelapse.mp4", "video/mp4", { width: 640, height: 360, poster_url: "/media/vid-1-poster" }),
        attachment("aud-1", "rain-sounds.mp3", "audio/mpeg", { duration_ms: 3_725_000 }),
        attachment("doc-1", "wiring.pdf", "application/pdf"),
      ],
    });
    const video = row(page, id).locator("video");
    await expect(video).toHaveAttribute("poster", `${SERVER}/media/vid-1-poster`);
    await expect(video).toHaveAttribute("src", `${SERVER}/media/vid-1`);
    await expect(video).toHaveJSProperty("controls", true);
    await expect(video).toHaveAccessibleName("porch-timelapse.mp4");
    await expect(video).toHaveAttribute("preload", "none");

    // Audio has no engine controls: Linger draws its own (#247, below), with
    // the length the server measured until the file says its own.
    const sound = row(page, id).getByRole("group", { name: "rain-sounds.mp3" });
    await expect(sound.locator("audio")).toHaveJSProperty("controls", false);
    await expect(sound.locator("audio")).toHaveAttribute("src", `${SERVER}/media/aud-1`);
    await expect(sound.locator(".nx-audio-time > span").first()).toHaveText("0:00 / 1:02:05");

    // Anything else is never shown in the app: one line, and a way to download it
    // (what the download does is FILE-6's).
    const other = row(page, id).locator(".nx-att-card").filter({ hasText: "wiring.pdf" });
    await expect(other.locator("iframe, embed, object, img, video, audio")).toHaveCount(0);
    await expect(other.getByRole("button", { name: /Download/ })).toBeVisible();
  });

  // A video full screen (#1050) is on the browser's own black, edge to edge,
  // in every theme: in Daylight it kept the message's light gray, its border
  // and its corners.
  test("a video full screen is on black in Daylight, with no border or corners", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "WebKit's headless runs here can't go full screen");
    await open(page);
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "daylight";
    });
    const id = await post(page, "a clip", "u-eli", {
      attachments: [attachment("vid-full", "clip.mp4", "video/mp4", { width: 640, height: 360 })],
    });
    const video = row(page, id).locator("video");
    const look = () =>
      video.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          full: document.fullscreenElement === element,
          background: style.backgroundColor,
          border: style.borderTopWidth,
          corner: style.borderTopLeftRadius,
        };
      });
    const inline = await look();
    expect(inline.full).toBe(false);
    expect(inline.background).not.toBe("rgba(0, 0, 0, 0)");
    expect(inline.border).toBe("1px");

    await video.evaluate((element) => element.requestFullscreen());
    await expect.poll(look).toEqual({ full: true, background: "rgba(0, 0, 0, 0)", border: "0px", corner: "0px" });
    expect(await video.evaluate((element) => getComputedStyle(element, "::backdrop").backgroundColor)).toBe("rgb(0, 0, 0)");
  });

  // The picture viewer (FILE-4): over the whole window, fitted without
  // cropping or blowing a small picture up, centered with its name, refitted
  // when the window changes size, and closed by Escape, a click or its button
  // with focus handed back.
  const PICTURES = [
    { id: "fit-portrait", filename: "portrait.png", width: 1200, height: 2400 },
    { id: "fit-landscape", filename: "landscape.png", width: 2400, height: 600 },
    { id: "fit-small", filename: "small.png", width: 96, height: 64 },
    { id: "fit-long", filename: `${"long-filename-".repeat(16)}.png`, width: 1200, height: 900 },
  ];

  async function showPictures(page: Page) {
    await open(page);
    await page.route(`${SERVER}/media/fit-*`, (route) => {
      const found = PICTURES.find((picture) => route.request().url().endsWith(picture.id));
      const [w, h] = found ? [found.width, found.height] : [8, 5];
      return route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#445"/></svg>` });
    });
    for (const picture of PICTURES) {
      await post(page, `look at ${picture.id}`, "u-eli", {
        attachments: [attachment(picture.id, picture.filename, "image/png", { width: picture.width, height: picture.height })],
      });
    }
  }

  /** Where the picture is drawn inside its box (object-fit: contain), its name, and the viewer. */
  const viewerGeometry = (page: Page) =>
    page.getByRole("dialog").evaluate((dialog) => {
      const image = dialog.querySelector("img");
      const name = dialog.querySelector(".nx-viewer-name");
      if (!(image instanceof HTMLImageElement) || !name) throw new Error("no picture or name in the viewer");
      const box = image.getBoundingClientRect();
      const scale = Math.min(box.width / image.naturalWidth, box.height / image.naturalHeight);
      const drawn = { width: image.naturalWidth * scale, height: image.naturalHeight * scale };
      const picture = { x: box.x + (box.width - drawn.width) / 2, y: box.y + (box.height - drawn.height) / 2, ...drawn };
      const label = name.getBoundingClientRect();
      const overlay = dialog.getBoundingClientRect();
      const style = getComputedStyle(dialog);
      const top = overlay.y + parseFloat(style.paddingTop);
      const bottom = overlay.bottom - parseFloat(style.paddingBottom);
      return {
        viewport: { width: innerWidth, height: innerHeight },
        overlay: { x: overlay.x, y: overlay.y, width: overlay.width, height: overlay.height },
        picture,
        scale,
        name: { x: label.x, right: label.right, bottom: label.bottom },
        middle: (top + bottom) / 2,
        groupMiddle: (box.y + label.bottom) / 2,
      };
    });

  async function expectFitted(page: Page) {
    const at = await viewerGeometry(page);
    expect(at.overlay).toEqual({ x: 0, y: 0, ...at.viewport });
    expect(at.picture.x).toBeGreaterThanOrEqual(-0.5);
    expect(at.picture.y).toBeGreaterThanOrEqual(-0.5);
    expect(at.picture.x + at.picture.width).toBeLessThanOrEqual(at.viewport.width + 0.5);
    expect(at.picture.y + at.picture.height).toBeLessThanOrEqual(at.viewport.height + 0.5);
    expect(at.name.x).toBeGreaterThanOrEqual(0);
    expect(at.name.right).toBeLessThanOrEqual(at.viewport.width);
    expect(at.name.bottom).toBeLessThanOrEqual(at.viewport.height);
    // Never enlarged past its own size.
    expect(at.scale).toBeLessThanOrEqual(1.001);
    // Centered across the window, and the picture and its name together
    // centered down it.
    expect(Math.abs(at.picture.x + at.picture.width / 2 - at.viewport.width / 2)).toBeLessThan(1);
    expect(Math.abs(at.groupMiddle - at.middle)).toBeLessThan(1);
    return at;
  }

  for (const picture of PICTURES) {
    test(`the viewer fits ${picture.filename.slice(0, 24)} in the window, and again when it changes size (FILE-4)`, async ({ page }) => {
      await showPictures(page);
      await page.getByRole("button", { name: `Open ${picture.filename}` }).click();
      const expanded = page.getByRole("dialog").locator("img");
      await expect(expanded).toBeVisible();
      await expect.poll(() => expanded.evaluate((image) => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0)).toBe(true);
      const first = await expectFitted(page);
      if (picture.id === "fit-small") expect(first.scale).toBeCloseTo(1, 3);
      await page.setViewportSize({ width: 760, height: 480 });
      await expectFitted(page);
      await page.setViewportSize({ width: 480, height: 320 });
      await expectFitted(page);
    });
  }

  test("the viewer closes by Escape, a click on the picture, the backdrop or its button, keeps Tab inside, and hands focus back (FILE-4)", async ({ page }) => {
    await showPictures(page);
    const opener = page.getByRole("button", { name: "Open small.png" });
    const viewer = page.getByRole("dialog", { name: "small.png" });
    const close = viewer.getByRole("button", { name: "Close the picture" });
    await opener.focus();
    await opener.press("Enter");
    await expect(close).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(close).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(close).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    await expect(opener).toBeFocused();

    await opener.press("Enter");
    await viewer.locator("img").click();
    await expect(viewer).toHaveCount(0);
    await expect(opener).toBeFocused();

    await opener.press("Enter");
    await viewer.click({ position: { x: 2, y: 2 } });
    await expect(viewer).toHaveCount(0);
    await expect(opener).toBeFocused();

    await opener.press("Enter");
    await close.click();
    await expect(viewer).toHaveCount(0);
    await expect(opener).toBeFocused();
  });
});

/** A real four-second WebM (VP8, 160×90, its index at the front), for playing and seeking. */
const CLIP = readFileSync(new URL("../fixtures/clip.webm", import.meta.url));
/** The largest piece the fake server sends at once, so the player has to come back for the rest. */
const PIECE = 8 * 1024;

/**
 * A file store for `/media/<prefix>*`, answering as the server does since
 * #222: one byte range at a time, with `206` and `Content-Range`. It sends at
 * most `PIECE` bytes per answer, which a server may, so reaching the end of
 * the file takes a range that starts partway in, the request a seek makes.
 * A range that starts at or past the end is `416`, its `Content-Range`
 * giving only the file's length, as the server answers it
 * (routes/objects.rs). This used to answer an impossible `206` instead,
 * which hid that WebKit takes that `416` as a failed load (#336, #343).
 * While `down`, every request fails.
 */
async function byteStore(page: Page, prefix: string, bytes: Buffer, contentType: string) {
  const store = { down: false, ranges: [] as string[], requests: 0 };
  await page.route(`${SERVER}/media/${prefix}*`, async (route) => {
    store.requests += 1;
    if (store.down) return route.fulfill({ status: 503 });
    const range = route.request().headers()["range"];
    const asked = /^bytes=(\d+)-(\d*)$/.exec(range ?? "");
    if (!range || !asked) return route.fulfill({ status: 200, contentType, headers: { "accept-ranges": "bytes" }, body: bytes });
    store.ranges.push(range);
    const start = Number(asked[1]);
    if (start >= bytes.length)
      return route.fulfill({ status: 416, headers: { "accept-ranges": "bytes", "content-range": `bytes */${bytes.length}`, "cache-control": "no-store" } });
    const end = Math.min(bytes.length - 1, start + PIECE - 1, asked[2] ? Number(asked[2]) : Number.POSITIVE_INFINITY);
    await route.fulfill({
      status: 206,
      contentType,
      headers: { "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${bytes.length}` },
      body: bytes.subarray(start, end + 1),
    });
  });
  return store;
}

/**
 * Whether a player already holds its whole file. Nothing loads before play
 * (#381), and once played WebKit downloads the file in the background: these
 * test files are seconds long, so by the time a test seeks it's all in and a
 * seek asks the store for nothing. A real file of many megabytes still asks
 * for the part a seek lands in, as Chromium always does, so the tests check
 * the request only when the file wasn't whole.
 */
function wholeIn(media: HTMLMediaElement): boolean {
  return media.buffered.length === 1 && media.buffered.start(0) === 0 && media.buffered.end(0) >= media.duration - 0.05;
}

/** The store for `/media/vid-*`, holding the clip. */
function videoStore(page: Page) {
  return byteStore(page, "vid-", CLIP, "video/webm");
}

test.describe("a shared video (#222)", () => {
  const clip = {
    id: "vid-clip",
    filename: "porch-light.webm",
    mime: "video/webm",
    size_bytes: CLIP.length,
    url: "/media/vid-clip",
    width: 320,
    height: 180,
    duration_ms: 4_000,
    blurhash: null,
    poster_url: null,
    starred_at: null,
    uploader_id: "u-eli",
    created_at: Date.parse("2026-09-25T22:50:00"),
  };
  const player = (page: Page, id: string) => row(page, id).locator("video");
  const time = (page: Page, id: string) => player(page, id).evaluate((video: HTMLVideoElement) => video.currentTime);
  const ready = (page: Page, id: string) => player(page, id).evaluate((video: HTMLVideoElement) => video.readyState);
  // Resting with its source chosen (NETWORK_IDLE), which a player that loads nothing reaches at once.
  const resting = (page: Page, id: string) => player(page, id).evaluate((video: HTMLVideoElement) => video.networkState === 1);

  /** Played until it has its metadata, then paused: nothing loads before play (#381). */
  async function loaded(page: Page, id: string) {
    await player(page, id).evaluate((video: HTMLVideoElement) => void video.play().catch(() => undefined));
    await expect.poll(() => ready(page, id)).toBeGreaterThanOrEqual(1);
    await player(page, id).evaluate((video: HTMLVideoElement) => video.pause());
  }

  /** The chat window with the video store in front of it, on an engine that can play the clip. */
  async function openWithVideo(page: Page) {
    await open(page);
    const playable = await page.evaluate(() => document.createElement("video").canPlayType('video/webm; codecs="vp8"'));
    test.skip(playable === "", "this engine can't play WebM");
    return videoStore(page);
  }

  test("fetches nothing until it's played, then loads (#381)", async ({ page }) => {
    const store = await openWithVideo(page);
    const id = await post(page, "the porch light at dusk", "u-eli", { attachments: [clip] });
    await expect(player(page, id)).toHaveAttribute("preload", "none");
    // At rest with nothing loaded. One that asked for its metadata would be
    // loading, then at rest with it loaded: a whole player built per video,
    // about 190 MB each in WebKitGTK on NVIDIA.
    await expect.poll(() => resting(page, id)).toBe(true);
    expect(await ready(page, id)).toBe(0);
    expect(store.requests).toBe(0);

    await loaded(page, id);
    expect(store.requests).toBeGreaterThan(0);
  });

  test("seeks by asking for the part it needs, and plays on from there", async ({ page }) => {
    const store = await openWithVideo(page);
    const id = await post(page, "the porch light at dusk", "u-eli", { attachments: [clip] });
    await loaded(page, id);
    const whole = await player(page, id).evaluate(wholeIn);

    await player(page, id).evaluate(
      (video: HTMLVideoElement) =>
        new Promise<void>((settle) => {
          video.addEventListener("seeked", () => settle(), { once: true });
          video.currentTime = 3.5;
        }),
    );
    expect(await time(page, id)).toBeCloseTo(3.5, 1);
    await expect.poll(() => ready(page, id)).toBeGreaterThanOrEqual(2);
    expect(await player(page, id).evaluate((video: HTMLVideoElement) => video.error)).toBeNull();
    await expect(row(page, id).getByRole("alert")).toHaveCount(0);
    // It came back for a later part of the file, and got it, unless it had it all already (see `wholeIn`).
    if (!whole) expect(store.ranges.some((range) => !range.startsWith("bytes=0-"))).toBe(true);
  });

  test("one that can't load says so over its own frame, and loads again in place", async ({ page }) => {
    const store = await openWithVideo(page);
    store.down = true;
    const id = await post(page, "the porch light at dusk", "u-eli", { attachments: [clip] });
    // Where it sits in its row, not on screen: the conversation may still be
    // scrolling to the new message, which moves every row alike (#357).
    const inRow = (selector: string) =>
      row(page, id).evaluate((node, wanted) => {
        const base = node.getBoundingClientRect();
        const box = node.querySelector(wanted)?.getBoundingClientRect();
        return box ? { x: box.x - base.x, y: box.y - base.y, width: box.width, height: box.height } : null;
      }, selector);
    const frame = await inRow("video");
    const rowHeight = await row(page, id).evaluate((node) => node.getBoundingClientRect().height);
    // It loads only when played (#381), so that's when it finds the store down.
    await player(page, id).evaluate((video: HTMLVideoElement) => void video.play().catch(() => undefined));

    const note = row(page, id).getByRole("alert");
    await expect(note).toHaveText("Couldn't load this video.");
    const again = row(page, id).getByRole("button", { name: "Load again" });
    await expect(again).toBeVisible();
    // Over the player's own frame, exactly: nothing below it moves.
    expect(frame).not.toBeNull();
    expect(await inRow(".nx-att-video-failed")).toEqual(frame);
    expect(await row(page, id).evaluate((node) => node.getBoundingClientRect().height)).toBe(rowHeight);

    store.down = false;
    await again.click();
    await expect(note).toHaveCount(0);
    await expect.poll(() => ready(page, id)).toBeGreaterThanOrEqual(1);
    expect(await player(page, id).evaluate((video: HTMLVideoElement) => video.duration)).toBeCloseTo(4, 0);
    // The button went; the keyboard is on the player it brought back.
    await expect(player(page, id)).toBeFocused();
  });

  test("loading again picks up where it had got to", async ({ page }) => {
    await openWithVideo(page);
    const id = await post(page, "the porch light at dusk", "u-eli", { attachments: [clip] });
    await loaded(page, id);
    await player(page, id).evaluate(
      (video: HTMLVideoElement) =>
        new Promise<void>((settle) => {
          video.addEventListener("seeked", () => settle(), { once: true });
          video.currentTime = 2.5;
        }),
    );
    // A player giving up partway can't be staged by the network here: once its
    // bytes are in, it asks for nothing more. So it gives up by its own event.
    await player(page, id).evaluate((video: HTMLVideoElement) => video.dispatchEvent(new Event("error")));
    await row(page, id).getByRole("button", { name: "Load again" }).click();
    await expect(row(page, id).getByRole("alert")).toHaveCount(0);
    await expect.poll(() => time(page, id)).toBeCloseTo(2.5, 1);
  });
});

/**
 * Four seconds of a quiet 16-bit, 8 kHz mono WAV (64 KB), made here: every
 * engine plays it without a codec to install, and it takes eight of the
 * store's pieces, so seeking into it asks for a range partway in.
 */
function wav(seconds: number): Buffer {
  const rate = 8000;
  const samples = rate * seconds;
  const data = Buffer.alloc(samples * 2);
  // A faint hum rather than silence, so nothing takes it for an empty file.
  for (let at = 0; at < samples; at += 1) data.writeInt16LE(Math.round(Math.sin((at / rate) * 2 * Math.PI * 220) * 600), at * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVE", 8);
  head.write("fmt ", 12);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); // PCM
  head.writeUInt16LE(1, 22); // mono
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

const RAIN = wav(4);

test.describe("a shared audio file (#247)", () => {
  const rain = {
    id: "aud-rain",
    filename: "porch-rain.wav",
    mime: "audio/wav",
    size_bytes: RAIN.length,
    url: "/media/aud-rain",
    width: null,
    height: null,
    duration_ms: 4_000,
    blurhash: null,
    poster_url: null,
    starred_at: null,
    uploader_id: "u-eli",
    created_at: Date.parse("2026-09-25T22:50:00"),
  };
  const card = (page: Page, id: string) => row(page, id).getByRole("group", { name: "porch-rain.wav" });
  const sound = (page: Page, id: string) => card(page, id).locator("audio");
  const shown = (page: Page, id: string) => card(page, id).locator(".nx-audio-time > span").first();
  const ready = (page: Page, id: string) => sound(page, id).evaluate((audio: HTMLAudioElement) => audio.readyState);
  const read = <T,>(page: Page, id: string, what: (audio: HTMLAudioElement) => T) => sound(page, id).evaluate(what);

  /** Played until it has its metadata, then paused: nothing loads before play (#381). */
  async function loaded(page: Page, id: string) {
    const play = card(page, id).getByRole("button", { name: "Play" });
    await still(play);
    await play.click();
    await expect.poll(() => ready(page, id)).toBeGreaterThanOrEqual(1);
    await card(page, id).getByRole("button", { name: "Pause" }).click();
  }

  /** The chat window with the audio store in front of it, on an engine that can play a WAV. */
  async function openWithAudio(page: Page) {
    await open(page);
    const playable = await page.evaluate(() => document.createElement("audio").canPlayType("audio/wav"));
    test.skip(playable === "", "this engine can't play WAV");
    return byteStore(page, "aud-", RAIN, "audio/wav");
  }

  test("is Linger's own player, every part named, on the card's two lines", async ({ page }) => {
    await openWithAudio(page);
    const id = await post(page, "rain on the porch roof", "u-eli", { attachments: [rain] });
    const player = card(page, id);
    await expect(player).toBeVisible();
    // None of the engine's own controls, whichever engine this is.
    await expect(sound(page, id)).toHaveJSProperty("controls", false);
    await expect(sound(page, id)).toBeHidden();
    await expect(player.getByRole("button", { name: "Play" })).toBeVisible();
    await expect(player.getByRole("slider", { name: "Timeline" })).toHaveAttribute("aria-valuetext", "0:00 of 0:04");
    await expect(shown(page, id)).toHaveText("0:00 / 0:04");
    await expect(player.getByRole("button", { name: "Mute" })).toBeVisible();
    await expect(player.getByRole("slider", { name: "Volume" })).toHaveAttribute("aria-valuetext", "100%");
    // Settled: its source chosen and resting until it's played (#381).
    await expect.poll(() => read(page, id, (audio) => audio.networkState)).toBe(1);

    const geometry = await player.evaluate((node) => {
      const box = (element: Element | null) => {
        if (!element) throw new Error("missing part");
        const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
        return { left, right, top, bottom, width, height };
      };
      const style = getComputedStyle(node);
      return {
        card: box(node),
        padding: { left: Number.parseFloat(style.paddingLeft), right: Number.parseFloat(style.paddingRight) },
        border: Number.parseFloat(style.borderLeftWidth),
        icon: box(node.querySelector('[data-kit="Icon"]')),
        time: box(node.querySelector(".nx-audio-time")),
        line: box(node.querySelector(".nx-audio-controls")),
        controls: [...node.querySelectorAll("[data-kit-control]")].map((control) => ({ kit: (control as HTMLElement).dataset.kit, ...box(control) })),
      };
    });
    // The controls' line is one control tall, as the engine's player was.
    expect(geometry.line.height).toBe(32);
    // Every control is a kit size, centered on that line.
    expect(geometry.controls.map((control) => [control.kit, control.height])).toEqual([
      ["IconButton", 32],
      ["Slider", 24],
      ["IconButton", 32],
      ["Slider", 24],
    ]);
    for (const control of geometry.controls) expect(Math.abs(control.top + control.height / 2 - (geometry.line.top + geometry.line.height / 2))).toBeLessThanOrEqual(0.5);
    // Inside the card's padding: the controls start on the icon's edge and end on the time's.
    const inner = { left: geometry.card.left + geometry.border + geometry.padding.left, right: geometry.card.right - geometry.border - geometry.padding.right };
    expect(geometry.controls[0]?.left).toBeCloseTo(inner.left, 0);
    expect(geometry.icon.left).toBeCloseTo(inner.left, 0);
    expect(geometry.controls.at(-1)?.right).toBeCloseTo(inner.right, 0);
    expect(geometry.time.right).toBeCloseTo(inner.right, 0);
    // The card is a picture's width, and the timeline has room in it.
    expect(geometry.card.width).toBe(320);
    expect(geometry.controls[1]?.width).toBeGreaterThan(120);
  });

  test("plays and pauses from its own button, which says which it will do", async ({ page }) => {
    await openWithAudio(page);
    const id = await post(page, "rain on the porch roof", "u-eli", { attachments: [rain] });
    const player = card(page, id);
    await player.getByRole("button", { name: "Play" }).click();
    await expect(player.getByRole("button", { name: "Pause" })).toBeVisible();
    expect(await read(page, id, (audio) => audio.paused)).toBe(false);
    await player.getByRole("button", { name: "Pause" }).click();
    await expect(player.getByRole("button", { name: "Play" })).toBeVisible();
    expect(await read(page, id, (audio) => audio.paused)).toBe(true);
  });

  test("its volume moves with the keys and sets how loud it plays; mute silences it and keeps the level", async ({ page }) => {
    await openWithAudio(page);
    const id = await post(page, "rain on the porch roof", "u-eli", { attachments: [rain] });
    const player = card(page, id);
    const volume = player.getByRole("slider", { name: "Volume" });

    await volume.focus();
    for (let step = 0; step < 4; step += 1) await page.keyboard.press("ArrowLeft");
    await expect(volume).toHaveAttribute("aria-valuetext", "80%");
    await expect.poll(() => read(page, id, (audio) => audio.volume)).toBeCloseTo(0.8, 5);

    await player.getByRole("button", { name: "Mute" }).click();
    await expect.poll(() => read(page, id, (audio) => audio.muted)).toBe(true);
    await expect(volume).toHaveAttribute("aria-valuetext", "Muted");
    expect(await read(page, id, (audio) => audio.volume)).toBeCloseTo(0.8, 5);

    await player.getByRole("button", { name: "Unmute" }).click();
    await expect.poll(() => read(page, id, (audio) => audio.muted)).toBe(false);
    await expect(volume).toHaveAttribute("aria-valuetext", "80%");
    expect(await read(page, id, (audio) => audio.volume)).toBeCloseTo(0.8, 5);

    // Muted, moving the slider brings the sound back at the new level.
    await player.getByRole("button", { name: "Mute" }).click();
    await volume.focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => read(page, id, (audio) => audio.muted)).toBe(false);
    await expect.poll(() => read(page, id, (audio) => audio.volume)).toBeCloseTo(0.05, 5);
    await expect(player.getByRole("button", { name: "Mute" })).toBeVisible();
  });

  test("remembers the last level on this computer, but never silence", async ({ page }) => {
    await openWithAudio(page);
    const first = await post(page, "rain on the porch roof", "u-eli", { attachments: [rain] });
    const volume = card(page, first).getByRole("slider", { name: "Volume" });
    await volume.focus();
    for (let step = 0; step < 6; step += 1) await page.keyboard.press("ArrowLeft");
    await expect.poll(() => page.evaluate(() => localStorage.getItem("linger.next.audioVolume"))).toBe("0.7");
    // Slid all the way down: silent here, and not remembered.
    await page.keyboard.press("Home");
    await expect.poll(() => read(page, first, (audio) => audio.volume)).toBe(0);
    await expect(card(page, first).getByRole("button", { name: "Unmute" })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("linger.next.audioVolume"))).toBe("0.7");

    // The next file starts at the level let go of.
    const next = await post(page, "more rain", "u-jules", { attachments: [{ ...rain, id: "aud-rain-2", url: "/media/aud-rain-2" }] });
    await expect(card(page, next).getByRole("slider", { name: "Volume" })).toHaveAttribute("aria-valuetext", "70%");
    await expect.poll(() => read(page, next, (audio) => audio.volume)).toBeCloseTo(0.7, 5);
    // And unmuting the silenced one brings it back there, not to nothing.
    await card(page, first).getByRole("button", { name: "Unmute" }).click();
    await expect.poll(() => read(page, first, (audio) => audio.volume)).toBeCloseTo(0.7, 5);
  });

  test("a player nobody has turned takes up the last level when it plays; one somebody has keeps its own", async ({ page }) => {
    await openWithAudio(page);
    const a = await post(page, "rain on the porch roof", "u-eli", { attachments: [rain] });
    const b = await post(page, "more rain", "u-jules", { attachments: [{ ...rain, id: "aud-rain-2", url: "/media/aud-rain-2" }] });
    const level = (id: string) => card(page, id).getByRole("slider", { name: "Volume" });

    await level(a).focus();
    for (let step = 0; step < 2; step += 1) await page.keyboard.press("ArrowLeft");
    await expect.poll(() => page.evaluate(() => localStorage.getItem("linger.next.audioVolume"))).toBe("0.9");
    // B was drawn before A was turned down; it catches up as it starts.
    await expect(level(b)).toHaveAttribute("aria-valuetext", "100%");
    await card(page, b).getByRole("button", { name: "Play" }).click();
    await expect(level(b)).toHaveAttribute("aria-valuetext", "90%");
    await expect.poll(() => read(page, b, (audio) => audio.volume)).toBeCloseTo(0.9, 5);
    await card(page, b).getByRole("button", { name: "Pause" }).click();

    // Turned down itself, B is now what's remembered; A still has its own.
    await level(b).focus();
    for (let step = 0; step < 4; step += 1) await page.keyboard.press("ArrowLeft");
    await expect.poll(() => page.evaluate(() => localStorage.getItem("linger.next.audioVolume"))).toBe("0.7");
    await card(page, a).getByRole("button", { name: "Play" }).click();
    await expect(card(page, a).getByRole("button", { name: "Pause" })).toBeVisible();
    await expect(level(a)).toHaveAttribute("aria-valuetext", "90%");
    expect(await read(page, a, (audio) => audio.volume)).toBeCloseTo(0.9, 5);
  });

  test("fetches nothing until it's played, then loads (#381)", async ({ page }) => {
    const store = await openWithAudio(page);
    const id = await post(page, "rain on the porch roof", "u-eli", { attachments: [rain] });
    await expect(sound(page, id)).toHaveAttribute("preload", "none");
    await expect.poll(() => read(page, id, (audio) => audio.networkState)).toBe(1);
    expect(await ready(page, id)).toBe(0);
    expect(store.requests).toBe(0);
    // The length is the server's until the file says its own.
    await expect(shown(page, id)).toHaveText("0:00 / 0:04");

    await loaded(page, id);
    expect(store.requests).toBeGreaterThan(0);
  });

  test("seeks with the timeline's keys by asking for the part it needs (#222)", async ({ page }) => {
    const store = await openWithAudio(page);
    const id = await post(page, "rain on the porch roof", "u-eli", { attachments: [rain] });
    await loaded(page, id);
    const whole = await sound(page, id).evaluate(wholeIn);
    const timeline = card(page, id).getByRole("slider", { name: "Timeline" });

    await timeline.focus();
    // The end itself, which in WebKit used to ask for bytes past the last one,
    // take the server's 416 as a failed load, and give up (#343).
    await page.keyboard.press("End");
    await expect(timeline).toHaveAttribute("aria-valuetext", "0:04 of 0:04");
    await expect(timeline).toBeFocused();
    await expect(row(page, id).getByRole("alert")).toHaveCount(0);
    for (let step = 0; step < 5; step += 1) await page.keyboard.press("ArrowLeft");
    await expect(timeline).toHaveAttribute("aria-valuetext", "0:03 of 0:04");
    await expect.poll(() => read(page, id, (audio) => audio.currentTime)).toBeCloseTo(3.5, 1);
    await expect(shown(page, id)).toHaveText("0:03 / 0:04");
    await expect.poll(() => ready(page, id)).toBeGreaterThanOrEqual(2);
    expect(await read(page, id, (audio) => audio.error)).toBeNull();
    await expect(row(page, id).getByRole("alert")).toHaveCount(0);
    // It came back for a later part of the file, and got it, unless it had it all already (see `wholeIn`).
    if (!whole) expect(store.ranges.some((range) => !range.startsWith("bytes=0-"))).toBe(true);
  });

  test("one that can't load says so on its controls' line, and loads again in place", async ({ page }) => {
    const store = await openWithAudio(page);
    store.down = true;
    const id = await post(page, "rain on the porch roof", "u-eli", { attachments: [rain] });
    const player = card(page, id);
    // It loads only when played (#381), so that's when it finds the store down.
    await still(player.getByRole("button", { name: "Play" }));
    await player.getByRole("button", { name: "Play" }).click();
    const note = player.getByRole("alert");
    await expect(note).toHaveText("Couldn't load this audio.");
    const again = player.getByRole("button", { name: "Load again" });
    await expect(again).toBeVisible();
    // On the line the controls sit on, so the card keeps its height.
    expect(await player.locator(".nx-audio-failed").evaluate((node) => node.getBoundingClientRect().height)).toBe(32);

    store.down = false;
    await again.click();
    await expect(note).toHaveCount(0);
    await expect.poll(() => ready(page, id)).toBeGreaterThanOrEqual(1);
    // The button went; the keyboard is on Play.
    await expect(player.getByRole("button", { name: "Play" })).toBeFocused();

    // Giving up while the keyboard is on the controls hands it to Load again.
    // (Once its bytes are in, a player asks for nothing more, so it gives up
    // by its own event.)
    await sound(page, id).evaluate((audio: HTMLAudioElement) => audio.dispatchEvent(new Event("error")));
    await expect(player.getByRole("button", { name: "Load again" })).toBeFocused();
  });

  test("in a narrow window it keeps mute and gives the volume slider's room to the timeline", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 720 });
    await openWithAudio(page);
    const id = await post(page, "rain on the porch roof", "u-eli", { attachments: [rain] });
    const player = card(page, id);
    await expect(player.getByRole("button", { name: "Mute" })).toBeVisible();
    const fit = await player.evaluate((node) => {
      const edge = node.getBoundingClientRect();
      return {
        width: edge.width,
        outside: [...node.querySelectorAll("[data-kit-control]")].filter((control) => {
          const box = control.getBoundingClientRect();
          return box.width > 0 && (box.left < edge.left || box.right > edge.right);
        }).length,
      };
    });
    expect(fit.outside).toBe(0);
    if (fit.width <= 240) await expect(player.getByRole("slider", { name: "Volume" })).toBeHidden();
    else await expect(player.getByRole("slider", { name: "Volume" })).toBeVisible();
  });

  // For people to look at, not asserted on: resting, part-way with the volume
  // down and a name too long to fit, muted, and failed, at 100% and 200%.
  for (const scale of [1, 2]) {
    test.describe(`at ${scale * 100}%`, () => {
      test.use({ deviceScaleFactor: scale });
      test("review sheet", async ({ page }) => {
        await openWithAudio(page);
        const resting = await post(page, "rain on the porch roof", "u-eli", { attachments: [rain] });
        const moved = await post(page, "the long one", "u-jules", {
          attachments: [{ ...rain, id: "aud-long", url: "/media/aud-long", filename: "a very long recording of the rain on the porch roof, all night.wav" }],
        });
        const long = row(page, moved).getByRole("group");
        // Played until it has its metadata, then paused: nothing loads before play (#381).
        await long.getByRole("button", { name: "Play" }).click();
        await expect.poll(() => long.locator("audio").evaluate((audio: HTMLAudioElement) => audio.readyState)).toBeGreaterThanOrEqual(1);
        await long.getByRole("button", { name: "Pause" }).click();
        await long.getByRole("slider", { name: "Timeline" }).focus();
        for (let step = 0; step < 15; step += 1) await page.keyboard.press("ArrowRight");
        await long.getByRole("slider", { name: "Volume" }).focus();
        for (let step = 0; step < 8; step += 1) await page.keyboard.press("ArrowLeft");
        const muted = await post(page, "quiet please", "u-dave", { attachments: [{ ...rain, id: "aud-muted", url: "/media/aud-muted" }] });
        await card(page, muted).getByRole("button", { name: "Mute" }).click();
        // A file of its own that the server refuses, so only this card fails,
        // in every engine, once it's played (#381).
        await page.route(`${SERVER}/media/aud-gone`, (route) => route.fulfill({ status: 503 }));
        const failed = await post(page, "this one won't", "u-callie", { attachments: [{ ...rain, id: "aud-gone", url: "/media/aud-gone" }] });
        await card(page, failed).getByRole("button", { name: "Play" }).click();
        await expect(card(page, failed).getByRole("alert")).toBeVisible();
        await page.locator("body").click({ position: { x: 1, y: 1 } });
        await page.mouse.move(0, 0);
        const project = test.info().project.name;
        for (const [name, id] of [["resting", resting], ["moved", moved], ["muted", muted], ["failed", failed]] as const) {
          await row(page, id).screenshot({ path: `test-results/audio/${project}-${scale * 100}-${name}.png`, animations: "disabled" });
        }
      });
    });
  }
});

// Voice messages (#401): a clip you record of yourself, hear back, and choose
// to send. The recorder is the desktop shell's (src-tauri/src/clip.rs); here
// it hands back a second of a real recording it made.
test.describe("voice messages (#401)", () => {
  const panel = (page: Page) => page.getByRole("group", { name: "Voice message for #general" });
  const asked = async (page: Page, what: string) => (await did(page)).filter((line) => line.startsWith(what));

  /** Open the panel and start recording, as the person would. */
  async function recording(page: Page) {
    await page.getByRole("button", { name: "Record a voice message" }).click();
    await expect(panel(page)).toContainText("Press Record when you're ready.");
    await panel(page).getByRole("button", { name: "Record" }).click();
    await expect(panel(page).getByRole("button", { name: "Stop" })).toBeVisible();
  }

  test("record when ready, lines that move with your voice, stop to hear it back, then send", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Record a voice message" }).click();
    await expect(panel(page)).toContainText("Press Record when you're ready.");
    // Nothing records until Record is pressed.
    expect(await asked(page, "clip_start")).toEqual([]);
    await panel(page).getByRole("button", { name: "Record" }).click();
    await expect(panel(page).getByRole("button", { name: "Stop" })).toBeVisible();
    const [started] = await asked(page, "clip_start");
    expect(JSON.parse(started?.slice("clip_start:".length) ?? "{}")).toMatchObject({ input: null, start: expect.any(Number) });

    // The lines move with your voice: the newest on the right.
    const newest = panel(page).locator(".nx-voicemsg-lines i").last();
    const quiet = await newest.evaluate((line) => line.getBoundingClientRect().height);
    await page.evaluate(() => window.parity?.clip.level(0.9));
    await expect.poll(() => newest.evaluate((line) => line.getBoundingClientRect().height)).toBeGreaterThan(quiet * 4);
    await expect(panel(page).getByRole("timer")).toHaveText(/^0:0\d$/);

    // Stopping never sends: you hear it back first.
    await panel(page).getByRole("button", { name: "Stop" }).click();
    await expect(panel(page).getByRole("button", { name: "Send voice message" })).toBeFocused();
    expect(await asked(page, "POST /uploads")).toEqual([]);
    await expect(panel(page).locator(".nx-att-name")).toHaveText("Voice message");
    await panel(page).getByRole("button", { name: "Play" }).click();
    // A real recording, in a file this engine opens: a second long.
    await expect
      .poll(() => panel(page).locator("audio").evaluate((audio: HTMLAudioElement) => (audio.error ? "failed" : Math.round(audio.duration * 10) / 10)))
      .toBe(1);

    await panel(page).getByRole("button", { name: "Send voice message" }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect.poll(async () => (await asked(page, "sent:")).at(-1)).toBe(`sent:${JSON.stringify({ body: "", reply_to: null, attachment_ids: ["f-1"] })}`);
    // It went up as a voice message, and the conversation shows it as one.
    const message = log(page).locator(".nx-att-card[data-kind='audio']").last();
    await expect(message.locator(".nx-att-name")).toHaveText("Voice message");
    expect(await asked(page, "clip_cancel")).toEqual([]);
  });

  // #524: a voice message the server saved, whose answer was lost on the way
  // back, is sent again as the same send: the file that already went up, and
  // the same one-time key, so the server answers with the message it posted.
  test("sent again after its answer was lost, it's the same send, and shows once", async ({ page }) => {
    await open(page, "room=r-general&dropanswer");
    const cards = log(page).locator(".nx-att-card[data-kind='audio']");
    const before = await cards.count();
    await recording(page);
    await panel(page).getByRole("button", { name: "Stop" }).click();
    await panel(page).getByRole("button", { name: "Send voice message" }).click();
    await expect(panel(page).getByRole("alert")).toHaveText("Couldn't reach the server. The voice message is kept here.");

    await panel(page).getByRole("button", { name: "Send voice message" }).click();
    await expect(panel(page)).toHaveCount(0);
    const said = `sent:${JSON.stringify({ body: "", reply_to: null, attachment_ids: ["f-1"] })}`;
    expect(await asked(page, "sent:")).toEqual([said, said]);
    const [first, again] = await asked(page, "key:");
    expect(first).toMatch(/^key:[0-9a-f-]{36}$/);
    expect(again).toBe(first);
    expect((await did(page)).filter((line) => /^POST \/uploads( |$)/.test(line))).toHaveLength(1);
    await expect(cards).toHaveCount(before + 1);
  });

  test("discard throws it away, and the box is as it was", async ({ page }) => {
    await open(page);
    await box(page).fill("half a thought");
    await recording(page);
    await panel(page).getByRole("button", { name: "Stop" }).click();
    await panel(page).getByRole("button", { name: "Discard" }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(box(page)).toHaveValue("half a thought");
    expect(await asked(page, "POST /uploads")).toEqual([]);
    // Opened and closed without recording: nothing asked of the microphone.
    await page.getByRole("button", { name: "Record a voice message" }).click();
    await panel(page).getByRole("button", { name: "Close the voice message" }).click();
    await expect(panel(page)).toHaveCount(0);
    expect(await asked(page, "clip_start")).toHaveLength(1);
  });

  // Called off while the microphone opens (#920): Escape, another start, or
  // the window going. The stand-in shell holds each start until the test
  // opens its microphone, and throws away one called off meanwhile, as the
  // real one does (#913).
  const opening = (page: Page) => panel(page).getByText("Opening the microphone…");
  const escape = (page: Page) => panel(page).dispatchEvent("keydown", { key: "Escape" });
  /** The oldest held start's microphone opens; back once the page has heard its answer. */
  const opens = (page: Page) => page.evaluate(() => window.parity?.clip.opens());
  /** Starts asked of the shell so far. */
  const starts = (page: Page) => asked(page, "clip_start").then((all) => all.length);

  test("Escape while the microphone opens calls it off: nothing records, and the next Record starts (#920)", async ({ page }) => {
    await open(page, "room=r-general&holdmic");
    await page.getByRole("button", { name: "Record a voice message" }).click();
    await panel(page).getByRole("button", { name: "Record" }).click();
    await expect(opening(page)).toBeVisible();
    await escape(page);
    await expect(panel(page)).toHaveCount(0);
    // The cancel waits for its ticket, so it may come just after the panel goes.
    await expect.poll(() => asked(page, "clip_cancel")).toHaveLength(1);
    // The microphone opens late: nothing comes back, and nothing says it went wrong.
    await opens(page);
    await expect(panel(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Record a voice message" }).click();
    await expect(panel(page)).toContainText("Press Record when you're ready.");
    await expect(panel(page).getByRole("alert")).toHaveCount(0);
    await panel(page).getByRole("button", { name: "Record" }).click();
    await expect.poll(() => starts(page)).toBe(2);
    await opens(page);
    await expect(panel(page).getByRole("button", { name: "Stop" })).toBeVisible();
  });

  test("called off and started again before the first microphone opens, the second records (#920)", async ({ page }) => {
    await open(page, "room=r-general&holdmic");
    await page.getByRole("button", { name: "Record a voice message" }).click();
    await panel(page).getByRole("button", { name: "Record" }).click();
    await expect(opening(page)).toBeVisible();
    await escape(page);
    await page.getByRole("button", { name: "Record a voice message" }).click();
    await panel(page).getByRole("button", { name: "Record" }).click();
    await expect(opening(page)).toBeVisible();
    // The second waits for the first's microphone, so one opens at a time.
    expect(await starts(page)).toBe(1);
    // The first start's late answer (refused, as it was called off) is
    // nobody's: the second is still opening, with nothing said.
    await opens(page);
    await expect(opening(page)).toBeVisible();
    await expect(panel(page).getByRole("alert")).toHaveCount(0);
    await expect.poll(() => starts(page)).toBe(2);
    await opens(page);
    await expect(panel(page).getByRole("button", { name: "Stop" })).toBeVisible();
  });

  /** The start number each clip command named, in order. */
  const numbers = async (page: Page, what: "clip_start" | "clip_cancel") =>
    (await asked(page, what)).map((line) => (JSON.parse(line.slice(what.length + 1)) as { start: number }).start);

  test("a cancel names the start it calls off, so a later start is never its (#920)", async ({ page }) => {
    await open(page, "room=r-general&holdmic");
    await page.getByRole("button", { name: "Record a voice message" }).click();
    await panel(page).getByRole("button", { name: "Record" }).click();
    await escape(page);
    await page.getByRole("button", { name: "Record a voice message" }).click();
    await panel(page).getByRole("button", { name: "Record" }).click();
    await opens(page);
    await expect.poll(() => starts(page)).toBe(2);
    const [first, second] = await numbers(page, "clip_start");
    expect(first).not.toEqual(second);
    expect(await numbers(page, "clip_cancel")).toEqual([first]);
    await opens(page);
    await expect(panel(page).getByRole("button", { name: "Stop" })).toBeVisible();
  });

  test("a start waiting for the last cancel is called off by its own number (#920)", async ({ page }) => {
    await open(page, "room=r-general&holdmic&holdcancel");
    await page.getByRole("button", { name: "Record a voice message" }).click();
    await panel(page).getByRole("button", { name: "Record" }).click();
    await expect(opening(page)).toBeVisible();
    await escape(page);
    // The first's cancel isn't answered yet, so the next start waits for it,
    // and is called off while it waits.
    await page.getByRole("button", { name: "Record a voice message" }).click();
    await panel(page).getByRole("button", { name: "Record" }).click();
    await escape(page);
    await expect.poll(() => asked(page, "clip_cancel")).toHaveLength(2);
    await page.evaluate(() => window.parity?.clip.cancelled());
    // The first's microphone opens (it's refused). The second's cancel
    // named its ticket, and the second, called off while it waited, is
    // never sent at all.
    await opens(page);
    const tickets = (await asked(page, "clip_ticket")).map((line) => Number(line.slice("clip_ticket:".length)));
    expect(tickets).toHaveLength(2);
    expect(await numbers(page, "clip_cancel")).toEqual(tickets);
    expect(await numbers(page, "clip_start")).toEqual([tickets[0]]);
    await page.evaluate(() => window.parity?.clip.cancelled());
    // And the next Record starts.
    await page.getByRole("button", { name: "Record a voice message" }).click();
    await panel(page).getByRole("button", { name: "Record" }).click();
    await expect.poll(() => starts(page)).toBe(2);
    await opens(page);
    await expect(panel(page).getByRole("button", { name: "Stop" })).toBeVisible();
  });

  test("the window going while the microphone opens calls it off (#920)", async ({ page }) => {
    await open(page, "room=r-general&holdmic");
    await page.getByRole("button", { name: "Record a voice message" }).click();
    await panel(page).getByRole("button", { name: "Record" }).click();
    await expect(opening(page)).toBeVisible();
    await page.evaluate(() => window.parity?.unmount());
    await expect.poll(() => asked(page, "clip_cancel")).toHaveLength(1);
    // The microphone opens after: the shell throws it away, and nothing more is asked.
    await opens(page);
    expect(await asked(page, "clip_cancel")).toHaveLength(1);
    expect(await asked(page, "clip_stop")).toEqual([]);
  });

  test("it stops by itself at five minutes, or when the microphone goes, and keeps what it has", async ({ page }) => {
    await open(page);
    await recording(page);
    await page.evaluate(() => window.parity?.clip.full());
    await expect(panel(page).getByRole("status")).toHaveText("That's five minutes, the longest a voice message runs.");
    await expect(panel(page).getByRole("button", { name: "Send voice message" })).toBeVisible();
    await panel(page).getByRole("button", { name: "Discard" }).click();

    await recording(page);
    await page.evaluate(() => window.parity?.clip.lost());
    await expect(panel(page).getByRole("status")).toHaveText("The microphone stopped. This is what was recorded.");
    await expect(panel(page).getByRole("button", { name: "Send voice message" })).toBeVisible();
  });

  test("Record and Stop pressed by mistake isn't a message", async ({ page }) => {
    await open(page);
    // A tenth of a second: five packets.
    await page.evaluate(() => window.parity?.clip.hands([0x38, 0x01, ...Array.from({ length: 5 }, () => [1, 0, 0xf8]).flat()]));
    await recording(page);
    await panel(page).getByRole("button", { name: "Stop" }).click();
    await expect(panel(page).getByRole("alert")).toHaveText("That was too short to send. Press Record, then talk.");
    await expect(panel(page).getByRole("button", { name: "Record" })).toBeVisible();
  });

  test("with no microphone it says so in words, and Record can be tried again", async ({ page }) => {
    await open(page, "room=r-general&nomic");
    await page.getByRole("button", { name: "Record a voice message" }).click();
    await panel(page).getByRole("button", { name: "Record" }).click();
    await expect(panel(page).getByRole("alert")).toHaveText("No microphone found. Plug one in, or pick one in Settings.");
    await expect(panel(page).getByRole("button", { name: "Record" })).toBeEnabled();
  });

  test("somebody's voice message shows as one, with its play button and its length", async ({ page }) => {
    await open(page);
    const id = await post(page, "", "u-eli", {
      attachments: [
        {
          id: "vm-1",
          filename: "Voice message.webm",
          mime: "audio/webm",
          size_bytes: 4_224,
          url: "/media/vm-1",
          width: null,
          height: null,
          duration_ms: 12_000,
          blurhash: null,
          poster_url: null,
          starred_at: null,
          uploader_id: "u-eli",
          created_at: Date.parse("2026-09-25T22:50:00"),
        },
      ],
    } as never);
    const card = row(page, id).locator(".nx-att-card[data-kind='audio']");
    await expect(card.locator(".nx-att-name")).toHaveText("Voice message");
    await expect(card.getByRole("button", { name: "Play" })).toBeVisible();
    await expect(card.locator(".nx-audio-time")).toContainText("0:12");
  });
});

test.describe("voice and closing", () => {
  test("closing the window of the room you're in voice in never leaves voice (VOICE-3)", async ({ page }) => {
    await open(page, "room=r-general&ptt");
    await expect(page.getByRole("region", { name: "#general" })).toBeVisible();
    await page.getByRole("button", { name: "Close window" }).click();
    await expect.poll(() => did(page)).toContain("window:close");
    const voice = intents(await did(page)).filter((intent) => String(intent.kind).startsWith("voice."));
    expect(voice).toEqual([]);
  });
});

test.describe("what the window fetches", () => {
  test("never fetches a linked site or a remote picture itself: cards come from the server (PRIV-8)", async ({ page }) => {
    const elsewhere: string[] = [];
    await page.route(/^https?:\/\/(?!good-company\.example|127\.0\.0\.1|localhost)/, (route) => {
      elsewhere.push(route.request().url());
      return route.abort();
    });
    await open(page);
    await post(page, "look https://millrace-trail.org/river-loop and ![a picture](https://images.example/porch.png) and <img src=https://images.example/x.png>");
    await expect(log(page).locator(".nx-linkcard").last()).toBeVisible();
    await expect.poll(async () => (await did(page)).filter((line) => line.startsWith("POST /links/preview")).length).toBeGreaterThan(0);
    expect(elsewhere).toEqual([]);
  });
});

test.describe("reading far back", () => {
  const OLDER = 1_200;
  /** Every message #general holds on the server, oldest first. */
  const ORDER = [
    ...Array.from({ length: OLDER }, (_, index) => `l${String(index + 1).padStart(7, "0")}`),
    ...Array.from({ length: 16 }, (_, index) => `m${String(index + 1).padStart(6, "0")}`),
  ];

  const olderPages = async (page: Page) => (await did(page)).filter((line) => line.startsWith("GET /rooms/r-general/messages?limit=100&before=")).length;
  const newest = (page: Page) => page.getByRole("button", { name: "Back to the newest" });

  /** Scroll back until the room holds `pages` more pages than it opened with. */
  async function readBack(page: Page, pages: number) {
    await open(page, `room=r-general&many=${OLDER}`);
    await expect(row(page, "m000016")).toBeVisible();
    await expect(newest(page)).toHaveCount(0);
    // Up to the top, again on every look: a scroll made while a page is
    // still coming in asks for nothing, as it should.
    await expect
      .poll(
        async () => {
          await log(page).evaluate((node) => {
            node.scrollTop = 0;
          });
          return olderPages(page);
        },
        { timeout: 20_000 },
      )
      .toBeGreaterThanOrEqual(pages);
    // That counts pages asked for, and the last can still be on its way.
    // Landing above a test already scrolling down, it moved the view past
    // messages the test never saw (#366); held, it kept the room loading, so
    // a read forwards never started (#347). So the room is quiet first.
    await quiet(page);
  }

  /** Nothing on its way and nothing new asked for, over two looks a quarter of a second apart. */
  async function quiet(page: Page) {
    let asks = -1;
    await expect
      .poll(
        async () => {
          const now = (await did(page)).filter((line) => line.startsWith("GET /rooms/r-general/messages?")).length;
          const still = now === asks && (await page.evaluate(() => window.parity?.reading())) === 0;
          asks = now;
          return still;
        },
        { intervals: [250] },
      )
      .toBe(true);
  }

  /** Back far enough to hold more than a room keeps (800), then stop: the newest end is let go. */
  async function readFarBack(page: Page) {
    await readBack(page, 9);
    // Let go of. Not Back to the newest's showing: read this far up, that
    // shows before anything is let go (#945).
    await expect.poll(() => page.evaluate(() => window.parity?.holdsNewest("r-general"))).toBe(false);
    await expect(newest(page)).toBeVisible();
  }

  test("history far from where you are is let go once you stop, and Back to the newest brings you home (CONV-14, CONV-15)", async ({ page }) => {
    await readFarBack(page);
    // The newest messages aren't held any more: the bottom of what's held is far back.
    await log(page).evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await expect(row(page, "m000016")).toHaveCount(0);
    const newestPages = (await did(page)).filter((line) => line === "GET /rooms/r-general/messages?limit=100 as token-1").length;
    await newest(page).click();
    await expect(row(page, "m000016")).toBeVisible();
    await expect(newest(page)).toHaveCount(0);
    // Home is the newest page again, asked for afresh.
    expect((await did(page)).filter((line) => line === "GET /rooms/r-general/messages?limit=100 as token-1").length).toBe(newestPages + 1);
  });

  test("reaching the bottom of what's held reads one page on, and leaves you where you are (CONV-15, #369)", async ({ page }) => {
    await readFarBack(page);
    const forwards = async () => (await did(page)).filter((line) => line.startsWith("GET /rooms/r-general/messages?around=")).length;
    const before = await forwards();
    await log(page).evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await expect.poll(forwards).toBeGreaterThan(before);
    await quiet(page);
    // One page on, below you. Followed, each page moved the view to the new
    // bottom, which asked for the next, all the way to the newest.
    expect(await forwards()).toBe(before + 1);
    await expect(newest(page)).toBeVisible();
    await expect(row(page, "m000016")).toHaveCount(0);
  });

  test("a read forwards that comes back after Back to the newest leaves the newest page to finish (CONV-14, #266)", async ({ page }) => {
    const asked = async (part: string) => (await did(page)).filter((line) => line.startsWith("GET /rooms/r-general/messages?") && line.includes(part)).length;
    const newestPage = "?limit=100 as token-1";
    // readFarBack leaves the room quiet, so no older page is still on its way (#347).
    await readFarBack(page);
    // From here every read waits for the test, which fixes the order two of them come back in.
    await page.evaluate(() => window.parity?.holdReads());
    const forwards = await asked("around=");
    // At the bottom of what's held, a read forwards starts, and is still on its way...
    await log(page).evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await expect.poll(() => asked("around=")).toBe(forwards + 1);
    const newestPages = await asked(newestPage);
    // ...when Back to the newest starts the room over and asks for its newest page.
    await newest(page).click();
    await expect.poll(() => asked(newestPage)).toBe(newestPages + 1);
    // The read forwards comes back first, to a room that isn't the one it was asked for.
    expect(await page.evaluate(() => window.parity?.answerReads("around="))).toBe(1);
    // Anything that looks at the edges of the room while its newest page is still on its way.
    for (let look = 0; look < 5; look += 1) {
      await log(page).evaluate((node) => node.dispatchEvent(new Event("scroll")));
      await page.waitForTimeout(40);
    }
    await page.evaluate(() => window.parity?.answerReads());
    await expect(row(page, "m000016")).toBeVisible();
    await expect(newest(page)).toHaveCount(0);
    // The newest page was asked for once, not again because the late read cleared the way.
    expect(await asked(newestPage)).toBe(newestPages + 1);
  });

  test("reading back down brings the rest back with no gap (CONV-15)", async ({ page }) => {
    // Long by design: it scrolls through 900 messages half a screen at a
    // time, about 20 seconds on CI of the usual 30 (#328).
    test.slow();
    await readFarBack(page);
    const seen = new Set<string>();
    for (let step = 0; step < 400; step += 1) {
      const now = await log(page).evaluate((node) => {
        const ids = [...node.querySelectorAll("[data-message]")].map((message) => message.getAttribute("data-message") ?? "");
        const bottom = node.scrollTop + node.clientHeight >= node.scrollHeight - 2;
        node.scrollTop += Math.floor(node.clientHeight / 2);
        return { ids, bottom };
      });
      for (const id of now.ids) seen.add(id);
      if (now.bottom && seen.has("m000016")) break;
      await page.waitForTimeout(40);
    }
    expect(seen.has("m000016")).toBe(true);
    await expect(newest(page)).toHaveCount(0);
    const first = Math.min(...[...seen].map((id) => ORDER.indexOf(id)));
    const missing = ORDER.slice(first).filter((id) => !seen.has(id));
    expect(missing).toEqual([]);
  });
  // A room you've left keeps only its newest page (CONV-14): next-side.spec.ts,
  // where leaving a room is showing another tab beside the list.
});
