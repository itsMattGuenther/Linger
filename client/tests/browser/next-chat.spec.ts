import { expect, type Locator, type Page, test } from "@playwright/test";
import { shoot } from "./pixels";
import { still } from "./still";

// The chat window on the prototype's Friday evening
// (tests/fixtures/next-chat.tsx). What it shows, that it is built the way
// docs/design/system.md says, that it never moves someone who is reading,
// and that it can be used without a mouse.

test.use({ viewport: { width: 780, height: 790 } });

async function open(page: Page, query = "") {
  await page.goto(`/tests/fixtures/next-chat.html${query}`);
  await page.evaluate(() => document.fonts.ready);
  await landed(page);
}

/** The log has settled where it lands: it says it's busy until then. */
async function landed(page: Page) {
  await expect(log(page)).toBeVisible();
  await expect(log(page)).not.toHaveAttribute("aria-busy", "true");
}

function log(page: Page): Locator {
  return page.getByRole("log");
}

function box(page: Page): Locator {
  return page.getByRole("combobox", { name: /^Message/ });
}

/** The row holding a message, found by its words. */
function message(page: Page, words: string | RegExp): Locator {
  return page.locator(".nx-msg", { hasText: words });
}

/**
 * Hover a control and check its tooltip is drawn whole: inside the window and
 * on top of everything at its middle and corners (#140).
 */
async function expectWholeTooltip(page: Page, control: Locator, name: string) {
  await control.hover();
  const tip = page.locator("[data-kit='Tooltip']");
  await expect(tip).toHaveText(name);
  await expect(tip).toHaveAttribute("data-placed", "yes");
  const whole = await tip.evaluate((node) => {
    const r = node.getBoundingClientRect();
    const inset = 2;
    const points = [
      [r.left + r.width / 2, r.top + r.height / 2],
      [r.left + inset, r.top + inset],
      [r.right - inset, r.top + inset],
      [r.left + inset, r.bottom - inset],
      [r.right - inset, r.bottom - inset],
    ] as const;
    // A tooltip ignores the pointer, which hides it from elementFromPoint
    // too; let it be seen just for the check.
    const bubble = node as HTMLElement;
    bubble.style.pointerEvents = "auto";
    const onTop = points.every(([x, y]) => node.contains(document.elementFromPoint(x, y)));
    bubble.style.pointerEvents = "";
    return { inWindow: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth, onTop };
  });
  expect(whole, name).toEqual({ inWindow: true, onTop: true });
  await page.mouse.move(1, 1);
  await expect(tip).toHaveCount(0);
}

async function rect(locator: Locator) {
  const found = await locator.boundingBox();
  if (!found) throw new Error("not on screen");
  return found;
}

async function did(page: Page): Promise<string[]> {
  return ((await page.locator("body").getAttribute("data-did")) ?? "").split("|").filter(Boolean);
}

/** Each send so far, as its words and its one-time key (#524). */
async function sends(page: Page): Promise<string[]> {
  return ((await page.locator("body").getAttribute("data-keys")) ?? "").split("|").filter(Boolean);
}

/** Where a message's row sits inside the log, so a test can tell whether it moved. */
async function offsetIn(page: Page, id: string): Promise<number> {
  return page.evaluate((messageId) => {
    const scroller = document.querySelector(".nx-conv-scroll");
    const row = document.querySelector(`[data-message="${messageId}"]`);
    if (!scroller || !row) return Number.NaN;
    return row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  }, id);
}

/** The first message whose row is fully inside the log's view. */
async function firstInView(page: Page): Promise<string> {
  return page.evaluate(() => {
    const scroller = document.querySelector(".nx-conv-scroll");
    if (!scroller) return "";
    const view = scroller.getBoundingClientRect();
    const rows = [...document.querySelectorAll<HTMLElement>("[data-message]")]
      .map((row) => ({ id: row.dataset.message ?? "", top: row.getBoundingClientRect().top }))
      .filter((row) => row.top >= view.top)
      .sort((a, b) => a.top - b.top);
    return rows[0]?.id ?? "";
  });
}

test.describe("what it shows", () => {
  test("what a deleted account wrote says so, and a removed member's says someone (#650)", async ({ page }) => {
    await open(page, "?gone");
    // By its own words, not a reply's quote of them.
    const row = (words: string) => log(page).locator(".nx-msg").filter({ has: page.locator(".nx-msg-body", { hasText: words }) });
    await expect(row("taking a break from everything")).toContainText("Deleted account");
    await expect(row("see you around")).toContainText("someone");
    await expect(row("see you around")).not.toContainText("Deleted account");
    // No card to open: nothing to click on the name.
    await expect(row("taking a break from everything").locator(".nx-msg-person")).toHaveCount(0);
    // A reply to it names it too.
    await expect(row("take care").locator(".nx-quote")).toContainText("Deleted account");
  });

  test.beforeEach(async ({ page }) => open(page));

  test("the tabs, with the showing conversation's header, voice and box", async ({ page }) => {
    const tabs = page.getByRole("tablist", { name: "Conversations" }).getByRole("tab");
    await expect(tabs).toHaveCount(4);
    for (const [index, name] of ["#general", "#listening-room", "DM with Jules", "#weekend-plans"].entries()) {
      await expect(tabs.nth(index)).toHaveAccessibleName(name);
    }
    await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
    const panel = page.getByRole("tabpanel", { name: "#general" });
    await expect(panel.getByRole("heading", { name: "general" })).toBeVisible();
    await expect(panel.locator(".nx-pane-head")).toContainText("Good company. No hurry.");
    const voice = panel.getByRole("group", { name: "Voice in this conversation" });
    await expect(voice).toContainText("Eli");
    await expect(voice).toContainText("are talking");
    await expect(voice.getByRole("button", { name: "Join" })).toBeVisible();
    await expect(box(page)).toHaveAttribute("placeholder", "Say something in #general");
  });

  test("a DM's tab with something new is lit as well as bold; a room's is bold only (#291)", async ({ page }) => {
    const jules = page.getByRole("tab", { name: "DM with Jules" }).locator("xpath=..");
    const plans = page.getByRole("tab", { name: "#weekend-plans" }).locator("xpath=..");
    await expect(jules).toHaveAttribute("data-lit", "yes");
    await expect(plans).toHaveAttribute("data-fresh", "yes");
    await expect(plans).not.toHaveAttribute("data-lit", "yes");
    const [lit, plain] = await Promise.all([jules, plans].map((tab) => tab.evaluate((node) => getComputedStyle(node).backgroundColor)));
    expect(lit).not.toBe(plain);
    // Showing it, it's being read: no longer lit.
    await page.getByRole("tab", { name: "DM with Jules" }).click();
    await expect(jules).not.toHaveAttribute("data-lit", "yes");
  });

  test("a tab with something new is bold and never shows a number", async ({ page }) => {
    const weight = (name: string) =>
      page
        .getByRole("tab", { name })
        .locator(".k-tab-title")
        .evaluate((title) => Number(getComputedStyle(title).fontWeight));
    expect(await weight("DM with Jules")).toBeGreaterThanOrEqual(600);
    expect(await weight("#weekend-plans")).toBeGreaterThanOrEqual(600);
    expect(await weight("#listening-room")).toBeLessThan(600);
    const numeric = await page.locator(".k-tabs-row *").evaluateAll((elements) =>
      elements.filter((element) => element.children.length === 0 && /^\s*\d+\s*$/.test(element.textContent ?? "")).length,
    );
    expect(numeric).toBe(0);
  });

  test("the evening in its sessions, with natural dividers", async ({ page }) => {
    await expect(page.locator(".nx-divider")).toHaveText(["last night", "this afternoon", "tonight"], { ignoreCase: true });
    await expect(message(page, "Perfect timing")).toContainText("Eli");
    await expect(message(page, "exactly what I wanted")).toContainText("Matt");
  });

  test("a reply's quote sits above its own line, inside its own message", async ({ page }) => {
    const reply = message(page, "Perfect timing");
    const quote = reply.locator(".nx-quote");
    await expect(quote).toHaveAccessibleName(/^Replying to Jules: Anyone around/);
    const quoteBox = await rect(quote);
    const words = await rect(reply.locator(".nx-text"));
    const name = await rect(reply.locator(".nx-msg-who"));
    expect(quoteBox.y + quoteBox.height).toBeLessThanOrEqual(words.y + 0.5);
    expect(quoteBox.y + quoteBox.height).toBeLessThanOrEqual(name.y + 0.5);
    // It starts at the row's edge, like the name, not under the words.
    expect(Math.abs(quoteBox.x - name.x)).toBeLessThanOrEqual(1);
  });

  test("a link on its own shows as its card; a picture as itself", async ({ page }) => {
    const card = page.getByRole("button", { name: /Millrace River Trail/ });
    await expect(card).toBeVisible();
    await expect(page.locator(".nx-text", { hasText: "millrace-trail.org/river-loop" })).toHaveCount(0);
    await card.click();
    expect(await did(page)).toContain("link:https://millrace-trail.org/river-loop");
  });

  test("the typing line names who is writing, in words", async ({ page }) => {
    await page.getByRole("tab", { name: "#listening-room" }).click();
    await expect(page.locator(".nx-typing")).toHaveText(/Dave\s*is typing/);
  });

  test("the left-off line sits where you stopped reading", async ({ page }) => {
    await page.getByRole("tab", { name: "DM with Jules" }).click();
    const line = page.locator(".nx-left-off");
    await expect(line).toHaveText("you left off here");
    const lineBox = await rect(line);
    const before = await rect(message(page, "record recommendation"));
    const after = await rect(message(page, "porch light"));
    expect(before.y).toBeLessThan(lineBox.y);
    expect(after.y).toBeGreaterThan(lineBox.y);
  });

  // Geist joins `-->`, `->`, `<--`, `<->` and `<-` into one arrow, wider than
  // the characters. WebKit measured the characters and drew the arrow, so it
  // ran over the space typed after it into a link, which sat right against it.
  // Each arrow is sent twice: before a link, and before the same letters as
  // plain words, where the space always showed. The gaps must match.
  test("the space after an arrow shows before a link as it does before words (#986)", async ({ page }) => {
    await open(page);
    // Geist doesn't join `=>`, and with no hyphen WebKit never split it.
    const arrows = ["-->", "->", "<--", "<->", "<-"];
    const lines = arrows.flatMap((arrow, n) => [`notes ${arrow} https://linger.example/${n}`, `notes ${arrow} https notes`]);
    await box(page).fill(lines.join("\n"));
    await page.keyboard.press("Enter");
    const text = message(page, "https notes").locator(".nx-text-p");
    await expect(text.locator("a")).toHaveCount(arrows.length);
    await still(text);
    await expect(text).toBeInViewport({ ratio: 1 });

    // Where each line's arrow starts, and the line it's on.
    const placed = await text.evaluate((p) => {
      const chars: { node: Text; at: number }[] = [];
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const value = node.textContent ?? "";
        for (let at = 0; at < value.length; at += 1) chars.push({ node: node as Text, at });
      }
      const whole = chars.map(({ node, at }) => node.data[at]).join("");
      const found: { left: number; top: number; bottom: number }[] = [];
      for (let start = 0; start < whole.length; start = whole.indexOf("\n", start) + 1 || whole.length) {
        const first = chars[start + "notes ".length];
        if (!first) break;
        const range = document.createRange();
        range.setStart(first.node, first.at);
        range.setEnd(first.node, first.at + 1);
        const box = range.getBoundingClientRect();
        found.push({ left: box.left, top: box.top, bottom: box.bottom });
      }
      return { lines: found, em: Number.parseFloat(getComputedStyle(p).fontSize), face: getComputedStyle(p).fontFamily };
    });
    expect(placed.lines).toHaveLength(lines.length);
    expect(placed.face).toContain("Geist Sans");

    const area = await rect(text);
    const shot = await shoot(page, { x: area.x, y: area.y, width: area.width, height: area.height });
    const pixel = (x: number, y: number): [number, number, number] => {
      const at = (y * shot.w + x) * 4;
      return [shot.data[at] ?? 0, shot.data[at + 1] ?? 0, shot.data[at + 2] ?? 0];
    };
    const [paperR, paperG, paperB] = pixel(shot.w - 1, 0);
    // A column of the line holds ink when any pixel in it isn't the paper.
    const inked = (x: number, top: number, bottom: number) => {
      for (let y = top; y < bottom; y += 1) {
        const [r, g, b] = pixel(x, y);
        if (Math.abs(r - paperR) + Math.abs(g - paperG) + Math.abs(b - paperB) > 96) return true;
      }
      return false;
    };
    // From the arrow's start: how wide its ink is, then how wide the gap after it.
    const measure = (line: { left: number; top: number; bottom: number }) => {
      const top = Math.max(0, Math.round(line.top - area.y));
      const bottom = Math.min(shot.h, Math.round(line.bottom - area.y));
      let x = Math.max(0, Math.floor(line.left - area.x) - 1);
      while (x < shot.w && !inked(x, top, bottom)) x += 1;
      const inkStart = x;
      while (x < shot.w && inked(x, top, bottom)) x += 1;
      const ink = x - inkStart;
      const gapStart = x;
      while (x < shot.w && !inked(x, top, bottom)) x += 1;
      return { ink, gap: x - gapStart };
    };

    for (const [n, arrow] of arrows.entries()) {
      const beforeLink = measure(placed.lines[n * 2] ?? { left: 0, top: 0, bottom: 0 });
      const beforeWords = measure(placed.lines[n * 2 + 1] ?? { left: 0, top: 0, bottom: 0 });
      // Drawn as one arrow, not as the characters typed.
      expect(beforeWords.ink, `${arrow} is one arrow`).toBeGreaterThan(placed.em * 0.9);
      expect(beforeWords.gap, `${arrow} has a space after it`).toBeGreaterThan(placed.em * 0.15);
      expect(Math.abs(beforeLink.gap - beforeWords.gap), `${arrow}: the gap before a link, ${beforeLink.gap}px, is the gap before words, ${beforeWords.gap}px`).toBeLessThanOrEqual(1);
    }
  });
});

test.describe("built on the system", () => {
  test.beforeEach(async ({ page }) => open(page));

  test("title bar, header, voice strip and box are on the control scale", async ({ page }) => {
    const heights = await page.evaluate(() =>
      [".k-titlebar", ".nx-pane-head", ".nx-strip", ".nx-composer-box"].map(
        (selector) => document.querySelector(selector)?.getBoundingClientRect().height ?? 0,
      ),
    );
    expect(heights).toEqual([40, 40, 40, 40]);
  });

  test("names start on one edge, and every line of words starts on another, 16px in (#295)", async ({ page }) => {
    const names = await page.locator(".nx-msg[data-head='yes'] .nx-msg-who").evaluateAll((cells) => cells.map((cell) => Math.round(cell.getBoundingClientRect().x)));
    expect(names.length).toBeGreaterThan(5);
    expect(new Set(names).size).toBe(1);

    // Every message's words start on one edge, whoever wrote them and
    // however long their name is: the head of a run and the rest of it alike.
    const words = await page.locator(".nx-msg .nx-text").evaluateAll((texts) => texts.map((text) => Math.round(text.getBoundingClientRect().x * 2) / 2));
    expect(words.length).toBeGreaterThan(8);
    expect(new Set(words).size).toBe(1);
    const indent = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--space-4")));
    expect((words[0] ?? 0) - (names[0] ?? 0)).toBeCloseTo(indent, 0);

    // The name has a line of its own: the words start under it, not beside it.
    const head = message(page, "Found the playlist");
    const who = await rect(head.locator(".nx-msg-who"));
    const said = await rect(head.locator(".nx-text"));
    expect(who.y + who.height).toBeLessThanOrEqual(said.y + 0.5);
    // A later message in the run has no name at all, and no colon anywhere.
    await expect(message(page, "Putting it on now").locator(".nx-msg-who")).toHaveCount(0);
    expect(await page.locator(".nx-msg").evaluateAll((rows) => rows.some((row) => /^\s*:/.test(row.querySelector(".nx-msg-body")?.textContent ?? "")))).toBe(false);
    await expect(page.locator(".nx-msg-colon")).toHaveCount(0);

    // A continuation's words start where its head's do.
    const next = await rect(message(page, "Putting it on now").locator(".nx-text"));
    expect(Math.abs(said.x - next.x)).toBeLessThanOrEqual(0.5);

    // A wrapped line starts under the first line's words, not under the name.
    const lines = await message(page, "exactly what I wanted")
      .locator(".nx-text p")
      .evaluate((paragraph) => {
        const range = document.createRange();
        range.selectNodeContents(paragraph);
        const tops = new Map<number, number>();
        for (const box of range.getClientRects()) {
          const top = Math.round(box.top);
          tops.set(top, Math.min(tops.get(top) ?? Infinity, box.left));
        }
        return [...tops.values()];
      });
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...lines) - Math.min(...lines)).toBeLessThanOrEqual(0.5);
  });

  for (const width of [780, 420, 360]) {
    test(`a name far too long moves nobody's words, and shows whole where it fits, at ${width} (#295)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 790 });
      await open(page, "?long");
      const words = await page.locator(".nx-msg .nx-text").evaluateAll((texts) => texts.map((text) => Math.round(text.getBoundingClientRect().x * 2) / 2));
      expect(new Set(words).size).toBe(1);
      const eli = page.locator(".nx-msg[data-head='yes'] .nx-msg-who").filter({ has: page.locator(".k-name") }).first();
      await expect(eli).toBeVisible();
      // The name's own box never runs past the row, and it's cut only when
      // the line itself is too narrow for it.
      const fit = await page.locator(".nx-msg[data-head='yes'] .nx-msg-who .k-name").evaluateAll((names) =>
        names.map((name) => {
          const row = name.closest(".nx-msg")?.getBoundingClientRect();
          const box = name.getBoundingClientRect();
          return { inside: row !== undefined && box.right <= row.right + 0.5, cut: name.scrollWidth > name.clientWidth + 1 };
        }),
      );
      expect(fit.every((one) => one.inside)).toBe(true);
      // Inline, it was cut at 14em wherever it was; on a line of its own it
      // shows whole in the chat window at its usual width.
      if (width === 780) expect(fit.some((one) => one.cut)).toBe(false);
    });
  }

  // A message's words run to its time column, however wide the window: the
  // 80-character limit left most of a wide row empty beside a long message
  // (#334, CONV-7). At 780 wide the words already filled the line; they
  // still do.
  for (const scale of [1, 2])
    for (const width of [780, 1600])
      test(`at ${scale * 100}%, ${width} wide, a long message's words run to its time column (CONV-7, #334)`, async ({ browser }) => {
        const page = await browser.newPage({ viewport: { width, height: 800 }, deviceScaleFactor: scale });
        await open(page);
        const words = "the porch light is on and the kettle is warm, come sit a while ".repeat(12).trim();
        await page.evaluate((body) => window.chat?.arrive("r-general", "u-dave", body), words);
        const row = message(page, "the porch light is on");
        await expect(row.locator(".nx-text")).toBeInViewport();
        const laid = await row.evaluate((node) => {
          const text = node.querySelector(".nx-text");
          const time = node.querySelector(".nx-msg-time");
          if (!text || !time) throw new Error("no words or no time");
          const range = document.createRange();
          range.selectNodeContents(text);
          const lines = [...range.getClientRects()].filter((rect) => rect.width > 0);
          const probe = document.createElement("span");
          probe.textContent = "0".repeat(80);
          probe.style.font = getComputedStyle(text).font;
          probe.style.position = "absolute";
          probe.style.whiteSpace = "pre";
          document.body.append(probe);
          const eighty = probe.getBoundingClientRect().width;
          probe.remove();
          const box = text.getBoundingClientRect();
          return {
            box: { left: box.left, right: box.right },
            timeLeft: time.getBoundingClientRect().left,
            gap: Number.parseFloat(getComputedStyle(node).columnGap),
            widest: Math.max(...lines.map((line) => line.right)) - box.left,
            tops: new Set(lines.map((line) => Math.round(line.top))).size,
            eighty,
          };
        });
        // The words' box ends where the time column's gap begins, not short of it...
        expect(Math.abs(laid.timeLeft - laid.gap - laid.box.right)).toBeLessThan(1);
        // ...and its lines use it: they wrap, and the widest comes within about
        // a word of the edge.
        expect(laid.tops).toBeGreaterThan(1);
        expect(laid.widest).toBeGreaterThan(laid.box.right - laid.box.left - 80);
        if (width === 1600) expect(laid.widest).toBeGreaterThan(laid.eighty + 100);
        await page.close();
      });

  test("rows sit edge to edge, groups have one gap, and a one-line continuation is 24px", async ({ page }) => {
    const rows = await page.locator(".nx-conv-row").evaluateAll((elements) =>
      elements
        .map((element) => element.getBoundingClientRect())
        .sort((a, b) => a.top - b.top)
        .map((box) => ({ top: box.top, bottom: box.bottom })),
    );
    for (let index = 1; index < rows.length; index += 1) {
      const [above, below] = [rows[index - 1], rows[index]];
      if (above && below) expect(Math.abs(below.top - above.bottom)).toBeLessThanOrEqual(0.5);
    }
    const heads = await page.locator(".nx-msg[data-head='yes']").evaluateAll((elements) => elements.map((element) => getComputedStyle(element).paddingTop));
    expect(new Set(heads)).toEqual(new Set(["8px"]));
    expect((await rect(message(page, "Putting it on now"))).height).toBe(24);
  });

  test("no text is cut off without an ellipsis, even a name far too long for its place", async ({ page }) => {
    await open(page, "?long");
    const clipped = await page.locator(".nx-chat *").evaluateAll((elements) =>
      elements
        .filter((element) => {
          const style = getComputedStyle(element);
          if (style.overflowX !== "hidden" && style.overflow !== "hidden") return false;
          if (!element.textContent?.trim()) return false;
          const wide = element.scrollWidth > element.clientWidth + 1 && style.textOverflow !== "ellipsis";
          const tall = element.scrollHeight > element.clientHeight + 1 && style.overflowY !== "auto";
          return wide || tall;
        })
        .map((element) => `${element.className}: ${element.textContent?.slice(0, 40)}`),
    );
    expect(clipped).toEqual([]);
  });

  test("every control has a name, and the log and box say where they are", async ({ page }) => {
    await expect(log(page)).toHaveAccessibleName("Messages in #general");
    await expect(box(page)).toHaveAccessibleName("Message in #general");
    const unnamed = await page.locator(".nx-chat button").evaluateAll((buttons) =>
      buttons.filter((button) => !(button.getAttribute("aria-label") ?? button.textContent ?? "").trim()).length,
    );
    expect(unnamed).toBe(0);
    await expect(page.getByRole("button", { name: "Open in its own window" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Add a file" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Emoji" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
  });
});

test.describe("the keyboard", () => {
  test.beforeEach(async ({ page }) => open(page));

  test("arrows move between tabs and show them; only the showing tab is in the tab order", async ({ page }) => {
    const tabs = page.getByRole("tab");
    await tabs.first().focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("tab", { name: "#listening-room" })).toBeFocused();
    await expect(page.getByRole("heading", { name: "listening-room" })).toBeVisible();
    await page.keyboard.press("End");
    await expect(page.getByRole("tab", { name: "#weekend-plans" })).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Home");
    await expect(page.getByRole("tab", { name: "#general" })).toBeFocused();
    const order = await tabs.evaluateAll((all) => all.map((tab) => tab.getAttribute("tabindex")));
    expect(order).toEqual(["0", "-1", "-1", "-1"]);
  });

  test("Enter sends at once and keeps the box; Shift+Enter starts a new line", async ({ page }) => {
    const input = box(page);
    await input.click();
    await page.keyboard.type("first line");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("second line");
    await expect(input).toHaveValue("first line\nsecond line");
    expect(await did(page)).toEqual([]);
    expect((await rect(page.locator(".nx-composer-box"))).height).toBeGreaterThan(40);

    await page.keyboard.press("Enter");
    await expect(input).toHaveValue("");
    await expect(input).toBeFocused();
    expect(await did(page)).toEqual(["send:first line\nsecond line"]);
    await expect(message(page, "second line")).toBeVisible();
    // Straight on to the next one: the box never waited for the server.
    await page.keyboard.type("and another");
    await page.keyboard.press("Enter");
    await expect(message(page, "and another")).toBeVisible();
    expect((await rect(page.locator(".nx-composer-box"))).height).toBe(40);
  });

  test("typing redraws the box, not the conversation", async ({ page }) => {
    await page.evaluate(() => {
      const rows = document.querySelector(".nx-conv-rows");
      const seen = { count: 0 };
      (window as unknown as { seen: typeof seen }).seen = seen;
      if (rows) new MutationObserver((changes) => (seen.count += changes.length)).observe(rows, { subtree: true, childList: true, attributes: true, characterData: true });
    });
    await box(page).click();
    await page.keyboard.type("typing along without moving anything", { delay: 5 });
    expect(await page.evaluate(() => (window as unknown as { seen: { count: number } }).seen.count)).toBe(0);
  });

  test("each tab keeps its own draft while the window is open", async ({ page }) => {
    await box(page).fill("half a thought");
    await page.getByRole("tab", { name: "#listening-room" }).click();
    await expect(box(page)).toHaveValue("");
    await page.getByRole("tab", { name: "#general" }).click();
    await expect(box(page)).toHaveValue("half a thought");
  });

  test("Up in an empty box edits your last message; Enter saves it", async ({ page }) => {
    await box(page).click();
    await page.keyboard.press("ArrowUp");
    const edit = page.getByRole("combobox", { name: /Edit/ });
    await expect(edit).toBeFocused();
    // The edit box is taller than the line it replaces; the end stays in view.
    await expect(message(page, "Putting it on now")).toBeInViewport({ ratio: 1 });
    await expect(edit).toHaveValue("Count me in. Let's put the details in #weekend-plans when we know.");
    await edit.fill("Count me in.");
    await page.keyboard.press("Enter");
    await expect(message(page, /^Matt\s*Count me in\.edited/)).toBeVisible();
    expect(await did(page)).toContain("save:m000014:Count me in.");
    // Straight back to the box, to carry on.
    await expect(box(page)).toBeFocused();
  });

  // #488: a message's words keep a character that turns text around (people
  // write in Hebrew and Arabic), so the words are kept to themselves and
  // can't turn the "edited" after them into "detide".
  test("words ending in a character that turns text around leave “edited” the right way round", async ({ page }) => {
    await box(page).click();
    await page.keyboard.press("ArrowUp");
    const edit = page.getByRole("combobox", { name: /Edit/ });
    await edit.fill("Count me in.\u{202E}");
    await page.keyboard.press("Enter");
    const row = message(page, /^Matt\s*Count me in\./);
    await expect(row.locator(".nx-msg-edited")).toBeVisible();
    expect(await drawn(row.locator(".nx-msg-edited"))).toBe("edited");
    expect(await drawn(row.locator(".nx-text"))).toBe("Count me in.edited");
  });
});

test.describe("emoji", () => {
  test.beforeEach(async ({ page }) => open(page));

  test("a picked emoji goes in at the caret, and the box keeps focus", async ({ page }) => {
    await box(page).fill("porch light ");
    await page.getByRole("button", { name: "Emoji" }).click();
    const panel = page.getByRole("dialog", { name: "Emoji" });
    await expect(panel).toBeVisible();
    // The first emoji in the grid (#359): the picker's search, tone and tabs come before it.
    await panel.getByRole("region", { name: "Smileys & emotion" }).getByRole("button").first().click();
    await expect(panel).toHaveCount(0);
    await expect(box(page)).toBeFocused();
    expect(await box(page).inputValue()).toMatch(/^porch light \p{Extended_Pictographic}/u);
  });

  test("Escape or a click elsewhere closes the panel", async ({ page }) => {
    const panel = page.getByRole("dialog", { name: "Emoji" });
    await page.getByRole("button", { name: "Emoji" }).click();
    await panel.getByRole("button").first().focus();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(box(page)).toBeFocused();
    await page.getByRole("button", { name: "Emoji" }).click();
    await log(page).click({ position: { x: 20, y: 20 } });
    await expect(panel).toHaveCount(0);
  });
});

test.describe("the message box", () => {
  test.beforeEach(async ({ page }) => open(page));

  // Dictation and paste tools put text in whole rather than key by key.
  // A regression guard at the browser level, not a test of those tools.
  test("text put in whole stays as it came, on several lines, and doesn't send", async ({ page }) => {
    await box(page).focus();
    const text = "Café — hello 👋\nA second line, still a draft.";
    await page.keyboard.insertText(text);
    await expect(box(page)).toHaveValue(text);
    expect((await did(page)).filter((line) => line.startsWith("send:"))).toEqual([]);
  });

  test("Add a file opens the file picker and keeps what's typed", async ({ page }) => {
    await box(page).fill("keep this draft");
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Add a file" }).click();
    expect((await chooser).isMultiple()).toBe(true);
    await expect(box(page)).toHaveValue("keep this draft");
  });

  test("the box grows with its lines and shrinks back, and its buttons keep their size by the last line", async ({ page }) => {
    const shape = () =>
      page.locator(".nx-composer-box").evaluate((node) => {
        const frame = node.getBoundingClientRect();
        const send = node.querySelector("[aria-label='Send']")?.getBoundingClientRect();
        const add = node.querySelector("[aria-label='Add a file']")?.getBoundingClientRect();
        if (!send || !add) throw new Error("no buttons");
        return { height: frame.height, send: send.height, add: add.height, sendBelow: frame.bottom - send.bottom, addBelow: frame.bottom - add.bottom };
      });
    await box(page).fill("one line");
    const one = await shape();
    await box(page).fill("first line\nsecond line\nthird line");
    await expect.poll(async () => (await shape()).height).toBeGreaterThan(one.height);
    const three = await shape();
    expect({ send: three.send, add: three.add, sendBelow: three.sendBelow, addBelow: three.addBelow }).toEqual({
      send: one.send,
      add: one.add,
      sendBelow: one.sendBelow,
      addBelow: one.addBelow,
    });
    await box(page).fill("one line again");
    await expect.poll(async () => (await shape()).height).toBe(one.height);
  });

  // #672: on Linux (WebKitGTK) an empty box showed a sideways scroll bar
  // under its hint. What's typed wraps, so the box scrolls up and down only,
  // whatever goes in it, and so does the box that edits a message.
  test("the box and the edit box never scroll sideways, whatever is in them", async ({ page }) => {
    const sideways = (field: Locator) =>
      field.evaluate((node: HTMLTextAreaElement) => ({ overflow: getComputedStyle(node).overflowX, wider: node.scrollWidth - node.clientWidth }));
    const long = ["", "x".repeat(400), `https://example.com/${"a".repeat(300)}`, `a${" ".repeat(300)}b`, "word ".repeat(200)];
    for (const words of long) {
      await box(page).fill(words);
      expect(await sideways(box(page))).toEqual({ overflow: "hidden", wider: 0 });
    }
    await box(page).fill("");
    await box(page).press("ArrowUp");
    const edit = page.getByRole("combobox", { name: /Edit/ });
    await expect(edit).toBeVisible();
    for (const words of long) {
      await edit.fill(words);
      expect(await sideways(edit)).toEqual({ overflow: "hidden", wider: 0 });
    }
    await edit.press("Escape");
  });

  // #478: on Windows (WebView2, Chromium) the box's hint could be selected
  // like words. Selecting the whole window is the sure way to show it.
  test("selecting the whole window leaves the box and its hint as they were, and skips the prompt", async ({ page }) => {
    await expect(box(page)).toHaveAttribute("placeholder", /^Say something/);
    await log(page).focus();
    const before = await box(page).screenshot();
    await page.keyboard.press("ControlOrMeta+a");
    expect(await page.evaluate(() => String(getSelection()))).toContain("drop into voice");
    expect((await box(page).screenshot()).equals(before)).toBe(true);
    expect(await page.evaluate(() => String(getSelection()))).not.toContain("›");
  });

  test("your own selection in the box still shows", async ({ page }) => {
    await box(page).fill("a draft to select");
    const before = await box(page).screenshot({ caret: "hide" });
    await page.keyboard.press("ControlOrMeta+a");
    expect((await box(page).screenshot({ caret: "hide" })).equals(before)).toBe(false);
  });
});

test.describe("the row menu", () => {
  test.beforeEach(async ({ page }) => open(page));

  test("replies, and the reply goes out with its quote", async ({ page }) => {
    const row = message(page, "No plans, no agenda");
    await row.hover();
    await row.getByRole("button", { name: "Actions for Eli's message" }).click();
    const menu = page.getByRole("menu", { name: "Actions for Eli's message" });
    await expect(menu.getByRole("menuitem")).toHaveText(["Reply", "Delete"]);
    await expect(menu.getByRole("menuitem", { name: "Reply" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator(".nx-composer-reply")).toContainText("Replying to Eli");
    await expect(box(page)).toBeFocused();
    // The reply line takes room from the conversation, never the newest line.
    await expect(message(page, "Putting it on now")).toBeInViewport({ ratio: 1 });
    await page.keyboard.type("same");
    await page.keyboard.press("Enter");
    await expect(page.locator(".nx-composer-reply")).toHaveCount(0);
    await expect(page.locator(".nx-msg", { has: page.locator(".nx-text", { hasText: /^same$/ }) }).locator(".nx-quote")).toHaveAccessibleName(
      /^Replying to Eli: No plans/,
    );
  });

  test("deletes only after asking, and Escape puts focus back", async ({ page }) => {
    const row = message(page, "Found the playlist");
    await row.hover();
    const trigger = row.getByRole("button", { name: "Actions for Eli's message" });
    await trigger.click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await trigger.click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await expect(page.getByRole("menuitem")).toHaveText(["Delete for good", "Keep it"]);
    await page.getByRole("menuitem", { name: "Delete for good" }).click();
    await expect(page.locator("[data-message='m000015']")).toContainText("deleted");
  });

  test("a quote takes you to the message it answers", async ({ page }) => {
    await message(page, "A bit of Khruangbin").locator(".nx-quote").click();
    const target = page.locator("[data-message='m000005']");
    await expect(target).toHaveAttribute("data-flash", "yes");
    await expect(target).toBeInViewport();
  });

  test("a picture is drawn from the server's smaller copy and opens whole (#382)", async ({ page }) => {
    const copy = page.getByRole("button", { name: "Open speakers.png" }).locator("img");
    expect(decodeURIComponent((await copy.getAttribute("src")) ?? "")).toContain("<title>display copy</title>");
    await page.getByRole("button", { name: "Open speakers.png" }).click();
    const whole = page.getByRole("dialog", { name: "speakers.png" }).locator("img");
    await expect(whole).toBeVisible();
    expect(decodeURIComponent((await whole.getAttribute("src")) ?? "")).not.toContain("display copy");
  });

  test("a picture opens over the window and closes with Escape", async ({ page }) => {
    await page.getByRole("button", { name: "Open speakers.png" }).click();
    const viewer = page.getByRole("dialog", { name: "speakers.png" });
    await expect(viewer).toBeVisible();
    await expect(viewer.getByRole("button", { name: "Close the picture" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Open speakers.png" })).toBeFocused();
  });
});

test.describe("a send the server refuses", () => {
  test("goes back into an untouched box, with the reason", async ({ page }) => {
    await open(page, "?fail");
    await box(page).click();
    await page.keyboard.type("hello?");
    await page.keyboard.press("Enter");
    await expect(page.locator(".nx-composer-problem")).toHaveText(/Couldn't reach the server/);
    await expect(box(page)).toHaveValue("hello?");
    await expect(page.getByRole("group", { name: "Unsent message" })).toHaveCount(0);
  });

  test("waits apart with a retry when you've already typed the next thing", async ({ page }) => {
    // The refusal waits for the test, so the next thing is surely typed
    // first: on a 120 ms timer a busy machine sometimes typed it after, and
    // the refusal found an empty box (#341).
    await open(page, "?fail=held");
    await box(page).click();
    await page.keyboard.type("first");
    await page.keyboard.press("Enter");
    await page.keyboard.type("second, still typing");
    await expect(box(page)).toHaveValue("second, still typing");
    await page.evaluate(() => window.chat?.refuse());
    const unsent = page.getByRole("group", { name: "Unsent message" });
    await expect(unsent).toContainText("first");
    await expect(box(page)).toHaveValue("second, still typing");
    await unsent.getByRole("button", { name: "Retry" }).click();
    await expect.poll(async () => (await did(page)).filter((one) => one === "send:first").length).toBe(2);
  });

  // #524: a send that did land, whose answer was lost, must not post twice
  // when it's sent again. The server tells a retry by its one-time key.
  test("Retry sends it again with the key its first try had", async ({ page }) => {
    await open(page, "?fail=held");
    await box(page).click();
    await page.keyboard.type("first");
    await page.keyboard.press("Enter");
    await page.keyboard.type("second, still typing");
    await page.evaluate(() => window.chat?.refuse());
    const unsent = page.getByRole("group", { name: "Unsent message" });
    await unsent.getByRole("button", { name: "Retry" }).click();
    await expect.poll(async () => (await sends(page)).length).toBe(2);
    const [first, retry] = await sends(page);
    expect(first).toMatch(/^first=[0-9a-f-]{36}$/);
    expect(retry).toBe(first);
  });

  test("words put back and sent again as they were keep their key; changed, they're a new send", async ({ page }) => {
    await open(page, "?fail");
    await box(page).click();
    await page.keyboard.type("hello?");
    await page.keyboard.press("Enter");
    await expect(box(page)).toHaveValue("hello?");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await sends(page)).length).toBe(2);
    await expect(box(page)).toHaveValue("hello?");
    await page.keyboard.type("!");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await sends(page)).length).toBe(3);
    const [first, again, changed] = await sends(page);
    expect(again).toBe(first);
    expect(changed).toMatch(/^hello\?!=[0-9a-f-]{36}$/);
    expect(changed?.split("=")[1]).not.toBe(first?.split("=")[1]);
  });
});

test.describe("voice here", () => {
  for (const [width, height] of [[780, 790], [480, 360]] as const) {
    test(`the voice strip's tooltips show whole at ${width} by ${height} (#140)`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await open(page, "?voice=mine");
      const yours = page.getByRole("group", { name: "Voice in this conversation" }).getByRole("group", { name: "Your voice" });
      for (const name of ["Mute", "Deafen", "Leave voice"]) {
        await expectWholeTooltip(page, yours.getByRole("button", { name, exact: true }), name);
      }
    });
  }

  test("in voice here: your mute, deafen and leave, as symbols, and nothing to join (#216)", async ({ page }) => {
    await open(page, "?voice=mine");
    const strip = page.getByRole("group", { name: "Voice in this conversation" });
    await expect(strip.getByRole("listitem")).toHaveText(["you", "Eli", "Jules"]);
    await expect(strip.getByRole("group", { name: "Your voice" }).getByRole("button")).toHaveText(["", "", ""]);
    await expect(strip.getByRole("button", { name: /Join|Move|Start/ })).toHaveCount(0);
    await strip.getByRole("button", { name: "Mute" }).click();
    expect(await did(page)).toEqual(["mute"]);
  });

  // A raid (#197): more people than the strip has room for. In the room
  // you're in, it shows you and whoever just talked, still while they talk,
  // and as many seats as the line holds (#745).
  test("in a big room you're in, the strip shows you and whoever just talked, and nobody moves while they talk", async ({ page }) => {
    await open(page, "?voice=mine&raid");
    const strip = page.getByRole("group", { name: "Voice in this conversation" });
    const chips = strip.getByRole("list", { name: "In voice here" }).getByRole("listitem");
    await expect(strip).toContainText("and others");
    // Eli was talking as it opened; the others are the first to join.
    const start = await chips.allTextContents();
    expect(start.slice(0, 4)).toEqual(["you", "Eli", "Jules", "Kestrel"]);
    // Fennick and Yarrow joined late enough to have no seat.
    expect(start).not.toContain("Fennick");
    expect(start).not.toContain("Yarrow");
    const swap = (from: readonly string[], out: string, into: string) => from.map((name) => (name === out ? into : name));
    await page.evaluate(() => window.chat?.talk(["u-raid-12"]));
    const fennick = swap(start, "Jules", "Fennick");
    await expect(chips).toHaveText(fennick);
    await expect(chips.filter({ hasText: "Fennick" }).locator("[data-kit='Chip']")).toHaveAttribute("data-active", "yes");
    await page.evaluate(() => window.chat?.talk([]));
    await expect(chips).toHaveText(fennick);
    // Somebody new: the seat of whoever spoke longest ago (Kestrel never did).
    await page.evaluate(() => window.chat?.talk(["u-raid-30"]));
    await expect(chips).toHaveText(swap(fennick, "Kestrel", "Yarrow"));
  });

  // #745: the strip showed four people and "and others", however wide the
  // window was. It shows as many as its one line holds now, measured from
  // the chips themselves, and recounts as the window changes.
  for (const [query, who] of [["?voice=elsewhere&raid", "a big room you're not in"], ["?voice=mine&raid", "a big room you're in"]] as const) {
    test(`in ${who}, the strip shows as many people as fit its line, and more as the window widens (#745)`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 790 });
      await open(page, query);
      const strip = page.getByRole("group", { name: "Voice in this conversation" });
      const list = strip.getByRole("list", { name: "In voice here" });
      const chips = list.getByRole("listitem");
      await expect(strip).toContainText("and others");
      const layout = () =>
        strip.evaluate((node) => {
          const people = node.querySelector(".nx-strip-people");
          const words = node.querySelector(".nx-strip-words");
          const items = [...node.querySelectorAll(".nx-strip-people > li")].map((item) => item.getBoundingClientRect());
          return {
            count: items.length,
            height: node.getBoundingClientRect().height,
            // One line: every chip on the same row.
            rows: new Set(items.map((item) => Math.round(item.top))).size,
            // None is cut: the list holds them all, and they end before the words.
            cut: people ? people.scrollWidth > people.clientWidth + 1 : true,
            // "and others" is never cut short to make room for one more.
            words: words ? words.scrollWidth <= words.clientWidth + 1 : false,
          };
        });
      const wide = await layout();
      expect(wide).toMatchObject({ rows: 1, cut: false, words: true });
      // 1280 wide holds well over the four it used to stop at.
      expect(wide.count).toBeGreaterThan(6);

      await page.setViewportSize({ width: 600, height: 790 });
      await expect.poll(async () => (await layout()).count).toBeLessThan(wide.count);
      const narrow = await layout();
      expect(narrow).toMatchObject({ rows: 1, cut: false, words: true, height: wide.height });
      expect(narrow.count).toBeGreaterThanOrEqual(1);
      await expect(strip).toContainText("and others");
      if (query.includes("mine")) await expect(chips.first()).toHaveText("you");

      await page.setViewportSize({ width: 1280, height: 790 });
      await expect.poll(async () => (await layout()).count).toBe(wide.count);
      expect((await layout()).height).toBe(wide.height);
    });
  }

  // Found by #747's repeated WebKit runs: the chips were measured while a
  // face was still loading and filled the line to within half a pixel, so
  // the line had nothing left over. When the face arrived the chips widened,
  // but the line and its words kept their sizes, WebKit didn't say the face
  // had arrived, and the strip stayed squeezed with nobody behind "and
  // others". Here the line is filled exactly, then one chip widens.
  test("a chip that widens on a full line has the strip counted again, not squeezed (#745, #747)", async ({ page }) => {
    await open(page, "?voice=mine&seven");
    const strip = page.getByRole("group", { name: "Voice in this conversation" });
    const chips = strip.getByRole("list", { name: "In voice here" }).getByRole("listitem");
    await expect(chips).toHaveCount(7);
    await expect(strip.getByRole("button", { name: "and others" })).toHaveCount(0);
    // Take up exactly what's left after the chips, so the line is full.
    const { left, padding } = await strip.evaluate((node) => ({
      left: node.querySelector(".nx-strip-words")?.getBoundingClientRect().width ?? 0,
      padding: parseFloat(getComputedStyle(node).paddingRight),
    }));
    await page.addStyleTag({ content: `.nx-strip { padding-right: ${padding + left}px; }` });
    await expect.poll(() => strip.locator(".nx-strip-words").evaluate((words) => words.getBoundingClientRect().width)).toBeLessThan(0.5);
    await expect(chips).toHaveCount(7);
    // One chip widens, as when its face arrives; nothing else changes size.
    await page.addStyleTag({ content: `.nx-strip [data-user="u-jen"] .k-chip-text { letter-spacing: 6px; }` });
    await expect(strip.getByRole("button", { name: "and others" })).toBeVisible();
    expect(await chips.count()).toBeLessThan(7);
    const squeezed = await chips.evaluateAll((items) =>
      items.some((item) => {
        const chip = item.querySelector(".k-chip");
        return chip !== null && chip.scrollWidth > item.getBoundingClientRect().width + 1;
      }),
    );
    expect(squeezed).toBe(false);
  });

  test("with everybody fitting, the strip shows them all and no \"and others\" (#745)", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 790 });
    await open(page, "?voice=mine");
    const strip = page.getByRole("group", { name: "Voice in this conversation" });
    await expect(strip.getByRole("listitem")).toHaveText(["you", "Eli", "Jules"]);
    await expect(strip).not.toContainText("and others");
  });

  test("while people talk in a big room you're in, the strip keeps how many it shows (#745)", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 790 });
    await open(page, "?voice=mine&raid");
    const chips = page.getByRole("group", { name: "Voice in this conversation" }).getByRole("list", { name: "In voice here" }).getByRole("listitem");
    await expect(chips.first()).toHaveText("you");
    const count = await chips.count();
    // Talkers with every kind of name take seats in turn: the count holds.
    for (const talking of [["u-raid-4"], ["u-raid-30", "u-raid-41"], ["u-raid-44"], []]) {
      await page.evaluate((ids) => window.chat?.talk(ids), talking);
      if (talking[0]) await expect(chips.locator("[data-kit='Chip'][data-active='yes']").first()).toBeVisible();
      expect(await chips.count()).toBe(count);
    }
  });

  // #747: in a call, people clicked somebody on the strip to turn them down,
  // and nothing happened. In the room you're in voice in, a chip opens the
  // voice bar's volume card, under it; anywhere else the chips open nothing.
  test("in voice here, a chip opens that person's volume under it, and a change is heard at once (#747)", async ({ page }) => {
    await open(page, "?voice=mine");
    const strip = page.getByRole("group", { name: "Voice in this conversation" });
    const people = strip.getByRole("list", { name: "In voice here" });
    // Your own chip opens nothing: your volume isn't yours to set.
    await expect(people.getByRole("button")).toHaveCount(2);
    await expect(people.getByRole("listitem").filter({ hasText: "you" }).getByRole("button")).toHaveCount(0);
    const eli = people.getByRole("button", { name: "Eli's volume, 100%" });
    await expect(eli).toHaveAttribute("aria-expanded", "false");
    await eli.click();
    const card = page.getByRole("dialog", { name: "Eli's volume" });
    await expect(card).toBeVisible();
    await expect(eli).toHaveAttribute("aria-expanded", "true");
    // Under the chip: the strip is at the top of the conversation.
    await card.evaluate((node) => Promise.all(node.getAnimations().map((one) => one.finished)));
    const [chipBox, cardBox] = [await eli.boundingBox(), await card.boundingBox()];
    expect(chipBox && cardBox && cardBox.y >= chipBox.y + chipBox.height).toBe(true);
    expect(chipBox && cardBox && Math.abs(cardBox.x - chipBox.x) <= 1).toBe(true);
    // The slider has the keyboard, and every step is asked for at once.
    const slider = card.getByRole("slider", { name: "How loud Eli is for you" });
    await expect(slider).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    expect(await did(page)).toEqual(["volume:u-eli:0.95"]);
    await expect(card.getByText("Only for you, on this computer.")).toBeVisible();
    // Escape closes it and gives the keyboard back to the chip.
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await expect(eli).toBeFocused();
    // A second click on the chip closes what the first opened.
    await eli.click();
    await expect(card).toBeVisible();
    await eli.click();
    await expect(card).toHaveCount(0);
  });

  for (const [query, where] of [["?voice=others", "out of voice"], ["?voice=elsewhere&raid", "in voice in another room"]] as const) {
    test(`${where}, a room's chips and its "and others" open nothing (#747)`, async ({ page }) => {
      await open(page, query);
      const strip = page.getByRole("group", { name: "Voice in this conversation" });
      await expect(strip.getByRole("list", { name: "In voice here" }).getByRole("listitem").first()).toBeVisible();
      await expect(strip.getByRole("list", { name: "In voice here" }).getByRole("button")).toHaveCount(0);
      await expect(strip.locator(".nx-strip-others")).toHaveCount(0);
    });
  }

  test("\"and others\" opens everyone in voice by name, and picking somebody opens their volume (#747)", async ({ page }) => {
    await page.setViewportSize({ width: 560, height: 790 });
    await open(page, "?voice=mine&seven");
    const strip = page.getByRole("group", { name: "Voice in this conversation" });
    const others = strip.getByRole("button", { name: "and others" });
    await others.click();
    const everyone = page.getByRole("dialog", { name: "Everyone in voice in #general" });
    await expect(everyone).toBeVisible();
    await expect(others).toHaveAttribute("aria-expanded", "true");
    // Under the words, everybody but you, in order; Dave's turned down.
    await everyone.evaluate((node) => Promise.all(node.getAnimations().map((one) => one.finished)));
    const [othersBox, cardBox] = [await others.boundingBox(), await everyone.boundingBox()];
    expect(othersBox && cardBox && cardBox.y >= othersBox.y + othersBox.height).toBe(true);
    const rows = everyone.getByRole("list", { name: "In voice in #general" }).getByRole("listitem");
    await expect(rows).toHaveText([/^Callie$/, /^Dave.*60%$/, /^Eli/, /^Jen$/, /^Jules$/, /^Sam$/]);
    // On a computer the search box has the keyboard; Enter picks the first found.
    await expect(everyone.getByRole("textbox", { name: "Find somebody in voice in #general" })).toBeFocused();
    await page.keyboard.type("da");
    await page.keyboard.press("Enter");
    await expect(everyone).toHaveCount(0);
    const card = page.getByRole("dialog", { name: "Dave's volume" });
    await expect(card.getByRole("slider")).toHaveAttribute("aria-valuetext", "60%");
    await card.getByRole("button", { name: "Back to 100%" }).click();
    expect(await did(page)).toEqual(["volume:u-dave:1"]);
    // Closed, the keyboard goes back to "and others", which opened it.
    await page.keyboard.press("Escape");
    await expect(others).toBeFocused();
  });

  test("the host takes somebody out of voice from the strip's card, as from the voice bar's (#747, #423)", async ({ page }) => {
    await open(page, "?voice=mine&takeout");
    const strip = page.getByRole("group", { name: "Voice in this conversation" });
    await strip.getByRole("button", { name: /^Eli's volume/ }).click();
    const card = page.getByRole("dialog", { name: "Eli's volume" });
    await card.getByRole("button", { name: "Take out of voice" }).click();
    await expect.poll(() => did(page)).toEqual(["takeout:u-eli"]);
    await expect(card).toHaveCount(0);

    // Refused: the card stays, and says why.
    await open(page, "?voice=mine&takeout&takeoutfail");
    await strip.getByRole("button", { name: /^Eli's volume/ }).click();
    await card.getByRole("button", { name: "Take out of voice" }).click();
    await expect(card.getByRole("alert")).toHaveText("They aren't in voice there.");

    // Without the right to, the card only has the volume.
    await open(page, "?voice=mine");
    await strip.getByRole("button", { name: /^Eli's volume/ }).click();
    await expect(card.getByRole("slider")).toBeVisible();
    await expect(card.getByRole("button", { name: "Take out of voice" })).toHaveCount(0);
  });

  // Greptile on #774: the card held the level it set until it closed, so a
  // change made in the voice bar or another window didn't show on it, and
  // its next step undid that change.
  test("an open card follows the level once its step is answered, and shows a change made elsewhere (#747)", async ({ page }) => {
    await open(page, "?voice=mine");
    await page.getByRole("group", { name: "Voice in this conversation" }).getByRole("button", { name: /^Eli's volume/ }).click();
    const slider = page.getByRole("dialog", { name: "Eli's volume" }).getByRole("slider");
    await expect(slider).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect(slider).toHaveAttribute("aria-valuetext", "90%");
    // The answer to the first step comes after the second: the newer one stays.
    await page.evaluate(() => window.chat?.volume("u-eli", 0.95));
    await expect(slider).toHaveAttribute("aria-valuetext", "90%");
    await page.evaluate(() => window.chat?.volume("u-eli", 0.9));
    // Answered. Turned down in the voice bar, say: the card shows it.
    await page.evaluate(() => window.chat?.volume("u-eli", 0.5));
    await expect(slider).toHaveAttribute("aria-valuetext", "50%");
    await page.keyboard.press("ArrowRight");
    expect((await did(page)).at(-1)).toBe("volume:u-eli:0.55");
  });

  // Greptile on #774: a click on another chip with a card open kept the card,
  // so its slider didn't get the keyboard and the last one's refusal stayed.
  test("another chip's card, straight after one, is that person's own: the keyboard, and nothing left over (#747)", async ({ page }) => {
    await open(page, "?voice=mine&takeout&takeoutfail");
    const strip = page.getByRole("group", { name: "Voice in this conversation" });
    await strip.getByRole("button", { name: /^Eli's volume/ }).click();
    const eli = page.getByRole("dialog", { name: "Eli's volume" });
    await eli.getByRole("button", { name: "Take out of voice" }).click();
    await expect(eli.getByRole("alert")).toBeVisible();
    await strip.getByRole("button", { name: /^Jules's volume/ }).click();
    const jules = page.getByRole("dialog", { name: "Jules's volume" });
    await expect(jules.getByRole("slider")).toBeFocused();
    await expect(jules.getByRole("alert")).toHaveCount(0);
    await expect(eli).toHaveCount(0);
  });

  test("somebody leaving voice closes their card (#747)", async ({ page }) => {
    await open(page, "?voice=mine");
    const strip = page.getByRole("group", { name: "Voice in this conversation" });
    await strip.getByRole("button", { name: /^Jules's volume/ }).click();
    const card = page.getByRole("dialog", { name: "Jules's volume" });
    await expect(card).toBeVisible();
    await page.evaluate(() => window.chat?.leaveVoice("u-jules"));
    await expect(card).toHaveCount(0);
    await expect(strip.getByRole("list", { name: "In voice here" }).getByRole("listitem")).toHaveText(["you", "Eli"]);
  });

  test("in voice elsewhere: offers to move, in words", async ({ page }) => {
    await open(page, "?voice=elsewhere");
    const strip = page.getByRole("group", { name: "Voice in this conversation" });
    await strip.getByRole("button", { name: "Move voice here" }).click();
    expect(await did(page)).toEqual(["join"]);
    await page.getByRole("tab", { name: "#weekend-plans" }).click();
    await expect(strip).toContainText("Nobody's talking in here.");
    await expect(strip.getByRole("button", { name: "Talk here instead" })).toBeVisible();
  });

  // A server whose host hasn't set voice up carries none (#306): the strip
  // says so, plainly, keeps its height, and offers no way in.
  test("on a server without voice: says it isn't set up, and offers nothing", async ({ page }) => {
    await open(page, "?voice=off");
    const strip = page.getByRole("group", { name: "Voice in this conversation" });
    const usual = await rect(strip);
    await open(page, "?voice=none");
    await expect(strip).toHaveText("Voice isn't set up on this server.");
    await expect(strip.getByRole("button")).toHaveCount(0);
    expect((await rect(strip)).height).toBe(usual.height);
  });

  // Starting voice used to fail with nothing to show for it: the strip
  // blinked and went back (#261). It says why now, on its one line.
  test("taken out by the host, the strip says so, and Join is still there (#423)", async ({ page }) => {
    await open(page, "?voice=elsewhere&tab=r-general&takenout");
    const strip = page.getByRole("group", { name: "Voice in this conversation" });
    await expect(strip.getByRole("status")).toHaveText("You were taken out of voice.");
    await expect(strip.getByRole("button", { name: /Join|Start talking|Move/ })).toBeVisible();
  });

  test("a start that failed says why, keeps the strip's height, and offers another try (#261)", async ({ page }) => {
    const reason = "the microphone wouldn't open: Permission denied. Grant the required access and retry.";
    await page.goto(`/tests/fixtures/next-chat.html?voice=off&windows&voicefail=${encodeURIComponent(reason)}`);
    const strip = page.getByRole("group", { name: "Voice in this conversation" });
    const said = strip.getByRole("alert");
    await expect(said).toHaveText("Couldn't start voice. Windows' privacy settings are blocking the microphone.");
    await expect(said).toHaveAttribute("title", `Couldn't start voice. Windows' privacy settings are blocking the microphone.\n${reason}`);
    await expect(strip).not.toContainText("Nobody's talking in here.");
    // Picking a device wouldn't fix this one, so there's nothing to pick (#273).
    await expect(strip.getByRole("button", { name: "Pick yours in Settings" })).toHaveCount(0);
    await expect(strip.getByRole("button", { name: "Start talking" })).toBeVisible();
    expect((await rect(strip)).height).toBe(40);
    // It stays on one line, and doesn't push the button out.
    const words = await said.evaluate((node) => ({ lines: Math.round(node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight)), right: node.getBoundingClientRect().right }));
    const button = await rect(strip.getByRole("button", { name: "Start talking" }));
    expect(words.lines).toBe(1);
    expect(words.right).toBeLessThanOrEqual(button.x);
  });

  // A friend couldn't read why voice didn't start: the strip cut it off and
  // the whole of it was only a tooltip, gone when the mouse moved, which
  // nothing could copy (#399). A click opens it whole, in a card that stays,
  // and Copy takes both lines for the host.
  test("the reason voice didn't start opens whole, stays, and copies for the host (#399)", async ({ page }) => {
    const reason = "the speakers wouldn't open: Failed to initialize audio client: The parameter is incorrect. (os error -2147024809)";
    await page.addInitScript(() => {
      const copied: string[] = [];
      Object.assign(window, { copied, refuse: false });
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            if ((window as unknown as { refuse: boolean }).refuse) throw new Error("refused");
            copied.push(text);
          },
        },
      });
    });
    await page.goto(`/tests/fixtures/next-chat.html?voice=off&windows&voicefail=${encodeURIComponent(reason)}`);
    const strip = page.getByRole("group", { name: "Voice in this conversation" });
    await strip.getByRole("alert").getByRole("button").click();
    const card = page.getByRole("dialog", { name: "Why voice didn't start" });
    await expect(card).toBeVisible();
    const lead = "Couldn't start voice. Windows' default speakers wouldn't open. Pick yours in Settings.";
    await expect(card).toContainText(lead);
    await expect(card).toContainText(reason);
    // Copy has the focus, and takes Linger's sentence and the shell's words together.
    const copy = card.getByRole("button", { name: "Copy" });
    await expect(copy).toBeFocused();
    await copy.click();
    await expect(card.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { copied: string[] }).copied)).toEqual([`${lead}\n${reason}`]);
    // Still there after the mouse has moved on.
    await page.mouse.move(5, 5);
    await expect(card).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);

    // A clipboard that won't take it says so, rather than claiming "Copied".
    await page.evaluate(() => Object.assign(window, { refuse: true }));
    await strip.getByRole("alert").getByRole("button").click();
    await card.getByRole("button", { name: "Copy" }).click();
    await expect(card.getByRole("status")).toHaveText("The clipboard wouldn't take it. Select the words above and copy them instead.");
    await expect(card.getByRole("button", { name: "Copied" })).toHaveCount(0);
    // A press anywhere else closes it.
    await page.mouse.click(5, 5);
    await expect(card).toHaveCount(0);
  });

  // The Windows 10 friend's default microphone wouldn't open; picking his by
  // name in Settings fixed it (#273). The strip says so on its one line, at
  // the chat window's narrowest and a conversation window's, with the fix as
  // a button that is never cut off: the words give way first.
  for (const width of [420, 360]) {
    test(`a default device that wouldn't open says to pick yours, whole, ${width} wide (#273)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 790 });
      const reason = "the microphone wouldn't open: The requested device could not be opened.";
      await page.goto(`/tests/fixtures/next-chat.html?voice=off&windows&voicefail=${encodeURIComponent(reason)}`);
      await page.evaluate(() => document.fonts.ready);
      const strip = page.getByRole("group", { name: "Voice in this conversation" });
      const said = strip.getByRole("alert");
      await expect(said).toHaveText("Couldn't start voice. Windows' default microphone wouldn't open.");
      await expect(said).toHaveAttribute("title", `Couldn't start voice. Windows' default microphone wouldn't open. Pick yours in Settings.\n${reason}`);
      const pick = strip.getByRole("button", { name: "Pick yours in Settings" });
      const start = strip.getByRole("button", { name: "Start talking" });
      await expect(pick).toBeVisible();
      await expect(start).toBeVisible();
      expect((await rect(strip)).height).toBe(40);
      // One line: the words, then the fix whole, then Start talking, all inside the strip.
      const words = await said.evaluate((node) => ({ lines: Math.round(node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight)), right: node.getBoundingClientRect().right }));
      const label = await pick.locator(".k-button-label").evaluate((node) => node.scrollWidth - node.clientWidth);
      const [edge, fix, again] = [await rect(strip), await rect(pick), await rect(start)];
      expect(words.lines).toBe(1);
      expect(words.right).toBeLessThanOrEqual(fix.x);
      expect(label).toBe(0);
      expect(fix.x + fix.width).toBeLessThanOrEqual(again.x);
      expect(again.x + again.width).toBeLessThanOrEqual(edge.x + edge.width);
      expect(fix.y).toBe(again.y);
      // It opens Settings on Sound & Voice.
      await pick.click();
      expect(await did(page)).toEqual(["settings:sound"]);
    });
  }

  test("a device picked by name that wouldn't open says only that (#273)", async ({ page }) => {
    const reason = "the speakers wouldn't open: The requested device could not be opened.";
    await page.goto(`/tests/fixtures/next-chat.html?voice=off&picked&voicefail=${encodeURIComponent(reason)}`);
    const strip = page.getByRole("group", { name: "Voice in this conversation" });
    await expect(strip.getByRole("alert")).toHaveText("Couldn't start voice. The speakers wouldn't open.");
    await expect(strip.getByRole("button", { name: "Pick yours in Settings" })).toHaveCount(0);
    await expect(strip.getByRole("button", { name: "Start talking" })).toBeVisible();
  });

  test("nobody in voice: offers to start, and the strip keeps its height", async ({ page }) => {
    await open(page, "?voice=off");
    const strip = page.getByRole("group", { name: "Voice in this conversation" });
    await expect(strip.getByRole("button", { name: "Start talking" })).toBeVisible();
    expect((await rect(strip)).height).toBe(40);
  });
});

test.describe("reading and arriving", () => {
  test("5,000 messages draw only what is near the view", async ({ page }) => {
    await open(page, "?big");
    await expect(message(page, "(5000)")).toBeInViewport();
    expect(await page.locator(".nx-conv-row").count()).toBeLessThan(80);
    await log(page).evaluate((element) => element.scrollTo({ top: 0 }));
    await expect(page.locator(".nx-text", { hasText: /\(1\)$/ })).toBeVisible();
    expect(await page.locator(".nx-conv-row").count()).toBeLessThan(80);
  });

  // Every message row formats its full date once per render, for the tooltip
  // on its time, and nothing else in the chat window uses that format, so
  // counting those calls counts row renders without instrumenting the app.
  // Rows going onto the page are counted apart: a row drawn because it came
  // into view, or drawn out of sight to be measured (#698), renders as it
  // goes in (twice, in StrictMode). What's left over is rows re-rendered.
  async function scrollCounting(page: Page, pauseMs: number, query = "?big") {
    await page.addInitScript(() => {
      const format = Object.getOwnPropertyDescriptor(Intl.DateTimeFormat.prototype, "format");
      if (!format?.get) throw new Error("Intl.DateTimeFormat#format is not a getter here");
      const read = format.get;
      Object.defineProperty(Intl.DateTimeFormat.prototype, "format", {
        configurable: true,
        get(this: Intl.DateTimeFormat) {
          const bound = read.call(this) as (date?: Date | number) => string;
          if (this.resolvedOptions().dateStyle !== "full") return bound;
          return (date?: Date | number) => {
            const counted = window as unknown as { rowRenders?: number };
            counted.rowRenders = (counted.rowRenders ?? 0) + 1;
            return bound(date);
          };
        },
      });
    });
    await open(page, query);
    await expect(message(page, "(5000)")).toBeInViewport();
    await log(page).evaluate((element) => element.scrollBy({ top: -600 }));
    // Let the scroll and the rows' measuring settle before counting.
    await page.waitForTimeout(800);
    return page.evaluate(async (pauseMs) => {
      const scroller = document.querySelector<HTMLElement>(".nx-conv-scroll");
      const rows = document.querySelector<HTMLElement>(".nx-conv-rows");
      if (!scroller || !rows) throw new Error("no scroller");
      const drawn = () => new Set([...document.querySelectorAll<HTMLElement>("[data-message]")].map((row) => row.dataset.message));
      const before = drawn();
      // Each message row put on the page, as often as it was.
      const added: string[] = [];
      const take = (records: MutationRecord[]) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            const id = node instanceof HTMLElement ? node.querySelector<HTMLElement>("[data-message]")?.dataset.message : undefined;
            if (id) added.push(id);
          }
        }
      };
      const watching = new MutationObserver(take);
      watching.observe(rows, { childList: true });
      const counted = window as unknown as { rowRenders?: number };
      counted.rowRenders = 0;
      const startTop = scroller.scrollTop;
      // Twenty-five small wheel-sized steps, each a frame apart or, with
      // `pauseMs`, further apart than the virtualizer calls stopping.
      const seen = new Set(before);
      for (let step = 0; step < 25; step += 1) {
        await new Promise((resolve) => (pauseMs > 0 ? window.setTimeout(resolve, pauseMs) : requestAnimationFrame(resolve)));
        scroller.scrollTop -= 4;
        for (const id of drawn()) seen.add(id);
      }
      await new Promise((resolve) => requestAnimationFrame(resolve));
      for (const id of drawn()) seen.add(id);
      take(watching.takeRecords());
      watching.disconnect();
      return {
        renders: counted.rowRenders ?? 0,
        mounts: added.length,
        mounted: new Set(added).size,
        arrived: seen.size - before.size,
        drawn: before.size,
        moved: startTop - scroller.scrollTop,
      };
    }, pauseMs);
  }

  test("scrolling re-renders only the rows coming into view (PERF-2, #170)", async ({ page }) => {
    const result = await scrollCounting(page, 0);
    expect(result.moved, "the log actually scrolled").toBeGreaterThan(40);
    expect(result.drawn).toBeGreaterThan(10);
    // Unmemoized, every drawn row re-renders on every step: 25 times each.
    // Beyond the rows going in, a minute's tick can re-render the drawn rows
    // once, twice over in StrictMode.
    expect(result.renders).toBeLessThanOrEqual(2 * result.mounts + 2 * result.drawn);
  });

  // Steps further apart than the virtualizer's 150 ms are scrolling that
  // stopped and started again, as on a busy computer: on a phone, each stop
  // draws the unmeasured rows above to measure them (#698). Rows exactly the
  // estimate's height never counted as measured, so every stop drew the same
  // hundred again, which also failed PERF-2 at random (182 against 48).
  // Measuring ahead is a phone's alone (#944), so the phone's page is the one
  // that can catch that; the desktop's checks its stops re-render no more
  // than PERF-2 allows.
  for (const [title, query] of [
    ["scrolling in steps far apart re-renders only the rows coming into view, on the desktop (#709)", "?big"],
    ["scrolling in steps far apart measures each row above once, re-rendering none, on a phone (#709)", "?big&shell=phone"],
  ] as const) {
    test(title, async ({ page }) => {
      const result = await scrollCounting(page, 200, query);
      expect(result.moved).toBeGreaterThan(40);
      expect(result.renders).toBeLessThanOrEqual(2 * result.mounts + 2 * result.drawn);
      // A row goes in to be measured once, and once more if it then came into view.
      expect(result.mounts).toBeLessThanOrEqual(result.mounted + result.arrived);
    });
  }

  test("a new message while you read older ones does not move what you're reading", async ({ page }) => {
    await open(page, "?big");
    await expect(message(page, "(5000)")).toBeInViewport();
    await log(page).evaluate((element) => element.scrollBy({ top: -1500 }));
    await page.waitForTimeout(200);
    const reading = await firstInView(page);
    const before = await offsetIn(page, reading);
    await page.evaluate(() => window.chat?.arrive("r-general", "u-dave", "did anyone see the moon tonight"));
    // Back to the newest can be showing this far up (#945): it floats, so it
    // moves nothing either. That nothing new puts it up is
    // next-back-to-newest.spec.ts's.
    await page.waitForTimeout(300);
    expect(Math.abs((await offsetIn(page, reading)) - before)).toBeLessThanOrEqual(1);
    await expect(message(page, "did anyone see the moon")).not.toBeInViewport();
  });

  test("resizing the window while you read older ones keeps your place, and no rows overlap", async ({ page }) => {
    await open(page, "?big");
    await expect(message(page, "(5000)")).toBeInViewport();
    await log(page).evaluate((element) => element.scrollBy({ top: -1500 }));
    await page.waitForTimeout(200);
    const reading = await firstInView(page);
    const overlaps = () =>
      page.locator(".nx-conv-row").evaluateAll((rows) => {
        const boxes = rows.map((row) => row.getBoundingClientRect()).sort((a, b) => a.top - b.top);
        return boxes.slice(1).filter((box, index) => box.top < (boxes[index]?.bottom ?? 0) - 0.5).length;
      });
    for (const [width, height] of [[520, 500], [1100, 700], [780, 790]] as const) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(300);
      await expect(page.locator(`[data-message="${reading}"]`), `${width} by ${height}`).toBeInViewport();
      await expect(message(page, "(5000)")).not.toBeInViewport();
      expect(await overlaps(), `${width} by ${height}`).toBe(0);
    }
  });

  test("at the bottom, a new message comes into view", async ({ page }) => {
    await open(page);
    await page.evaluate(() => window.chat?.arrive("r-general", "u-dave", "late one from Dave"));
    await expect(message(page, "late one from Dave")).toBeInViewport();
  });

  test("older history arrives above without moving what you're reading", async ({ page }) => {
    await open(page, "?big&paged");
    await expect(message(page, "(5000)")).toBeInViewport();
    const tall = () => page.locator(".nx-conv-rows").evaluate((rows) => rows.getBoundingClientRect().height);
    const heldBefore = await tall();
    await log(page).evaluate((element) => element.scrollTo({ top: 400 }));
    await page.waitForTimeout(100);
    const reading = await firstInView(page);
    const before = await offsetIn(page, reading);
    await expect.poll(async () => (await did(page)).some((one) => one.startsWith("older:"))).toBe(true);
    await expect.poll(tall).toBeGreaterThan(heldBefore);
    await page.waitForTimeout(300);
    expect(Math.abs((await offsetIn(page, reading)) - before)).toBeLessThanOrEqual(1);
  });

  // On the desktop, rows above aren't drawn out of sight to be measured
  // ahead of a glide, as a phone's are (#698). Once the conversation stopped,
  // the rows above it that were never drawn, a page of older history and
  // more, were all drawn, measured and taken away again in one frame: a
  // fifth of a second or more on a big screen, ending in one scroll
  // correction of thousands of pixels. On Linux, WebKitGTK scrolls on a
  // thread of its own and kept the wheel's scroll going meanwhile, then
  // painted the correction before the rows it made room for: the
  // conversation went blank for a moment (#944). Each row is now drawn when
  // it comes near the screen.
  test("on the desktop, older history above is drawn as it comes near the screen, not drawn out of sight to be measured (#944)", async ({ page }) => {
    await open(page, "?big&paged");
    await expect(message(page, "(5000)")).toBeInViewport();
    const tall = () => page.locator(".nx-conv-rows").evaluate((rows) => rows.getBoundingClientRect().height);
    const heldBefore = await tall();
    // Every frame from here on: the rows that went onto the page and came
    // off it again before the frame was painted, which nobody could see, and
    // how long the conversation has been still.
    await page.evaluate(() => {
      const scroller = document.querySelector(".nx-conv-scroll");
      const rows = document.querySelector(".nx-conv-rows");
      if (!scroller || !rows) throw new Error("no rows");
      // How many went on and off unseen, in each frame where any did, and
      // how many frames in a row have been drawn with it still.
      const unseenFrames: number[] = [];
      let stillFrames = 0;
      Object.assign(window, { unseenFrames, stillFrames });
      let added = new Set<Node>();
      let unseen = 0;
      let scrolled = performance.now();
      let height = rows instanceof HTMLElement ? rows.style.height : "";
      scroller.addEventListener("scroll", () => (scrolled = performance.now()), { passive: true });
      new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) if (node instanceof HTMLElement && node.matches(".nx-conv-row")) added.add(node);
          for (const node of record.removedNodes) if (added.delete(node)) unseen += 1;
        }
      }).observe(rows, { childList: true });
      const frame = () => {
        if (unseen > 0) unseenFrames.push(unseen);
        // Still: no scroll and the rows' box the same height, so the
        // stillness starts after the older page went in, not before it.
        if (rows instanceof HTMLElement && rows.style.height !== height) {
          height = rows.style.height;
          scrolled = performance.now();
        }
        if (performance.now() - scrolled > 800) stillFrames += 1;
        else stillFrames = 0;
        Object.assign(window, { unseenFrames, stillFrames });
        added = new Set();
        unseen = 0;
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    await log(page).evaluate((element) => element.scrollTo({ top: 400 }));
    await expect.poll(async () => (await did(page)).some((one) => one.startsWith("older:"))).toBe(true);
    await expect.poll(tall).toBeGreaterThan(heldBefore);
    // Still for a few frames well past when the virtualizer calls scrolling
    // stopped (150 ms), which is when they used to be drawn: about 150 rows
    // in one frame here.
    await expect.poll(() => page.evaluate(() => (window as unknown as { stillFrames: number }).stillFrames)).toBeGreaterThanOrEqual(3);
    expect(await page.evaluate(() => (window as unknown as { unseenFrames: number[] }).unseenFrames)).toEqual([]);
  });
});

test.describe("a file to download", () => {
  const card = (page: Page) => page.locator(".nx-att-card", { hasText: "river-loop-trail-map.pdf" });

  test("goes to the browser, and says so without claiming it was saved; the address is there to copy", async ({ page }) => {
    await open(page, "?file");
    await expect(card(page)).toContainText("2.0 MB");
    await card(page).getByRole("button", { name: "Download" }).click();
    await expect.poll(() => did(page)).toContain("download:river-loop-trail-map.pdf");
    await expect(card(page).getByRole("status")).toHaveText("Your browser has it: look in its downloads. If nothing opened, copy this address into it.");
    await expect(card(page).getByRole("textbox", { name: "Address of river-loop-trail-map.pdf" })).toHaveValue(/\/media\/river-loop-trail-map\.pdf$/);
    await expect(card(page)).not.toContainText("saved");
  });

  // The address couldn't be selected with a finger, so tapping it did
  // nothing (#703): Copy beside it puts it on the clipboard, and says so,
  // or says the clipboard refused rather than claim it was copied.
  test("the address copies with a press, and a refusing clipboard says so", async ({ page }) => {
    await page.addInitScript(() => {
      const copied: string[] = [];
      Object.assign(window, { copied, refuse: false });
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            if ((window as unknown as { refuse: boolean }).refuse) throw new Error("refused");
            copied.push(text);
          },
        },
      });
    });
    await open(page, "?file");
    await card(page).getByRole("button", { name: "Download" }).click();
    const address = await card(page).getByRole("textbox", { name: "Address of river-loop-trail-map.pdf" }).inputValue();
    expect(address).toMatch(/\/media\/river-loop-trail-map\.pdf$/);
    await card(page).getByRole("button", { name: "Copy" }).click();
    await expect(card(page).getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { copied: string[] }).copied)).toEqual([address]);

    await page.evaluate(() => Object.assign(window, { refuse: true }));
    await card(page).getByRole("button", { name: "Download" }).click();
    await card(page).getByRole("button", { name: "Copy" }).click();
    await expect(card(page).getByText("Couldn't reach the clipboard. Select the address and copy it yourself.")).toBeVisible();
    await expect(card(page).getByRole("button", { name: "Copied" })).toHaveCount(0);
  });

  // #488: a name saved before the server took them out, or from a server
  // that doesn't, would read "invoiceexe.pdf". Read left to right as drawn.
  test("a name with a character that turns text around shows what the file really is", async ({ page }) => {
    await open(page, "?file&turned");
    const name = page.locator(".nx-att-card .nx-att-name", { hasText: "invoice" });
    expect(await drawn(name)).toBe("invoicefdp.exe");
    expect(await name.evaluate((span) => getComputedStyle(span).unicodeBidi)).toBe("isolate");
    await expect(page.locator(".nx-att-card", { hasText: "invoice" }).getByRole("button", { name: "Download" })).toBeVisible();
  });

  test("a browser that won't open says so, offers another go, and the address", async ({ page }) => {
    await open(page, "?file&downloadfail");
    await card(page).getByRole("button", { name: "Download" }).click();
    await expect(card(page).getByRole("alert")).toHaveText("Couldn't open your browser. Try again, or copy this address into it.");
    const again = card(page).getByRole("button", { name: "Try again" });
    await expect(again).toBeEnabled();
    await expect(card(page).getByRole("textbox", { name: "Address of river-loop-trail-map.pdf" })).toBeVisible();
    await again.click();
    await expect(card(page).getByRole("alert")).toBeVisible();
  });
});

// An app, not a page (#483): the conversation is words to select, with who
// said them; the interface around it isn't. Select-all with the log focused
// is the widest selection a person can make.
test.describe("what can be selected", () => {
  test.beforeEach(async ({ page }) => open(page));

  const selected = (page: Page) => page.evaluate(() => String(getSelection()));

  test("select-all takes the messages and who wrote them, and none of the interface around them", async ({ page }) => {
    const name = (await log(page).locator(".nx-msg-who").last().innerText()).trim();
    const title = (await page.locator(".nx-pane-title").first().innerText()).trim();
    await log(page).focus();
    await page.keyboard.press("ControlOrMeta+a");
    const words = await selected(page);
    expect(words).toContain("drop into voice");
    expect(words).toContain(name);
    expect(words).not.toContain(title);
    expect(words).not.toContain("›");
  });

  test("a drag across the header selects nothing", async ({ page }) => {
    const head = (await page.locator(".nx-pane-head").first().boundingBox())!;
    await page.mouse.move(head.x + 4, head.y + head.height / 2);
    await page.mouse.down();
    await page.mouse.move(head.x + head.width - 4, head.y + head.height / 2, { steps: 8 });
    await page.mouse.up();
    expect((await selected(page)).trim()).toBe("");
  });

  test("what you type is still yours to select", async ({ page }) => {
    await box(page).fill("a draft to select");
    await page.keyboard.press("ControlOrMeta+a");
    expect(await box(page).evaluate((node) => (node instanceof HTMLTextAreaElement ? [node.selectionStart, node.selectionEnd] : null))).toEqual([0, 17]);
  });
});

// Reactions (#485, SPEC §4.8): a pill per emoji with how many left it, yours
// blue, who on hover; the smiley beside a message's ··· and the smiley-plus
// after its reactions open the picker; at six, only those six.
test.describe("reactions", () => {
  test.beforeEach(async ({ page }) => open(page, "?reactions"));

  const pills = (row: Locator) => row.locator(".nx-react-pill:not(.nx-react-add)");
  const counts = (row: Locator) => row.locator(".nx-react-count");
  const idOf = async (row: Locator) => (await row.getAttribute("data-message")) ?? "";

  test("each is a pill with how many left it, yours pressed, and a removed server emoji isn't drawn", async ({ page }) => {
    const loved = message(page, "This is exactly what I wanted").last();
    await expect(counts(loved)).toHaveText(["5", "2"]);
    await expect(pills(loved).first()).toHaveAttribute("aria-label", "❤️ 5. Eli, Jules, Dave, Callie and Sam reacted.");
    // A server's own emoji is its picture, and says its name.
    await expect(pills(loved).nth(1).locator("img")).toHaveCount(1);
    await expect(pills(loved).nth(1)).toHaveAttribute("aria-label", ":porch_light: 2. Jules and Dave reacted with :porch_light:.");
    await expect(pills(loved).first()).toHaveAttribute("aria-pressed", "false");
    const yours = pills(message(page, "No plans, no agenda").last());
    await expect(yours).toHaveAttribute("aria-pressed", "true");
    await expect(yours).toHaveAttribute("aria-label", "💯 1. You reacted.");
    // Jules's fire, and nothing for the emoji the host removed.
    await expect(pills(message(page, "Found the playlist").last())).toHaveCount(1);
  });

  test("yours is blue and outlined, not the lamp; anybody else's is grey", async ({ page }) => {
    // Each color drawn into a pixel, so it reads as red, green and blue
    // whatever form the engine writes a mixed color in.
    const look = (pill: Locator) =>
      pill.evaluate((node) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const paint = canvas.getContext("2d");
        const pixel = (color: string) => {
          if (!paint) return [0, 0, 0, 0];
          paint.clearRect(0, 0, 1, 1);
          paint.fillStyle = color;
          paint.fillRect(0, 0, 1, 1);
          return [...paint.getImageData(0, 0, 1, 1).data];
        };
        const style = getComputedStyle(node);
        return { border: pixel(style.borderTopColor), fill: pixel(style.backgroundColor) };
      });
    const yours = await look(pills(message(page, "No plans, no agenda").last()));
    const theirs = await look(pills(message(page, "This is exactly what I wanted").last()).first());
    expect(yours.fill).not.toEqual(theirs.fill);
    expect(theirs.border[3]).toBe(0);
    const [red = 0, , blue = 0, alpha = 0] = yours.border;
    expect(alpha).toBeGreaterThan(0);
    // Blue: more blue than red, where the lamp is the other way round.
    expect(blue).toBeGreaterThan(red);
  });

  test("hovering a pill says who left it", async ({ page }) => {
    await pills(message(page, "This is exactly what I wanted").last()).nth(1).hover();
    await expect(page.locator("[data-kit='Tooltip']")).toHaveText("Jules and Dave reacted with :porch_light:");
  });

  test("clicking a pill adds yours, and clicking yours takes it back", async ({ page }) => {
    const loved = message(page, "This is exactly what I wanted").last();
    const id = await idOf(loved);
    await pills(loved).first().click();
    await expect(counts(loved).first()).toHaveText("6");
    await expect(pills(loved).first()).toHaveAttribute("aria-pressed", "true");
    const plans = message(page, "No plans, no agenda").last();
    const plansId = await idOf(plans);
    await pills(plans).click();
    await expect(pills(plans)).toHaveCount(0);
    expect(await did(page)).toEqual(expect.arrayContaining([`react:${id}:❤️:on`, `react:${plansId}:💯:off`]));
  });

  test("hovering a message shows a smiley left of its ··· and a smiley-plus after its reactions", async ({ page }) => {
    const row = message(page, "Found the playlist").last();
    const add = row.getByRole("button", { name: "Add a reaction" });
    await expect(add).toHaveCSS("opacity", "0");
    await row.hover();
    const smiley = row.getByRole("button", { name: "React to Eli's message" });
    const more = row.getByRole("button", { name: "Actions for Eli's message" });
    await expect(smiley).toBeVisible();
    await expect(add).toHaveCSS("opacity", "1");
    const [a, b] = [await rect(smiley), await rect(more)];
    expect(a.x + a.width).toBeLessThanOrEqual(b.x);
    expect(Math.abs(a.y - b.y)).toBeLessThan(1);
  });

  test("the smiley opens the message box's picker, and a pick reacts with it", async ({ page }) => {
    const row = message(page, "Found the playlist").last();
    const id = await idOf(row);
    await row.hover();
    await row.getByRole("button", { name: "React to Eli's message" }).click();
    const picker = page.getByRole("dialog", { name: "React to Eli's message" });
    await expect(picker).toBeVisible();
    const find = picker.getByRole("searchbox", { name: "Find an emoji" });
    await expect(find).toBeFocused();
    await expect(picker).toContainText("Pick one to react to Eli's message");
    // The server's own emoji are there, and found by name.
    await find.fill("party");
    await picker.getByRole("button", { name: ":party_parrot:" }).click();
    await expect(picker).toHaveCount(0);
    expect(await did(page)).toContain(`react:${id}:emoji:e-party_parrot:on`);
    await expect(pills(row)).toHaveCount(2);
    await expect(pills(row).nth(1)).toHaveAttribute("aria-pressed", "true");
  });

  test("the smiley-plus opens the same picker; Escape closes it and gives the smiley the keyboard back", async ({ page }) => {
    const row = message(page, "This is exactly what I wanted").last();
    await row.hover();
    await row.getByRole("button", { name: "Add a reaction" }).click();
    const picker = page.getByRole("dialog", { name: /^React to Matt's message/ });
    await expect(picker).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    await row.hover();
    await row.getByRole("button", { name: "React to Matt's message" }).click();
    await expect(picker).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(row.getByRole("button", { name: "React to Matt's message" })).toBeFocused();
  });

  test("at six different, the smiley offers only those six and says why, and there's no smiley-plus", async ({ page }) => {
    const row = message(page, "Count me in").last();
    const id = await idOf(row);
    await expect(pills(row)).toHaveCount(6);
    await row.hover();
    await expect(row.getByRole("button", { name: "Add a reaction" })).toHaveCount(0);
    await row.getByRole("button", { name: "React to Matt's message" }).click();
    const full = page.getByRole("dialog", { name: "React to Matt's message" });
    await expect(full.getByRole("button")).toHaveCount(6);
    await expect(full).toContainText("This message has six different reactions, the most it can hold.");
    await full.getByRole("button", { name: "😁" }).click();
    expect(await did(page)).toContain(`react:${id}:😁:on`);
  });

  test("with reactions and quiet lines both, every time still lines up", async ({ page }) => {
    await open(page, "?reactions&joins");
    const times = await page.locator(".nx-msg[data-head='yes'] .nx-msg-time, .nx-quiet .nx-msg-time, .nx-quiet time").evaluateAll((nodes) =>
      nodes.map((node) => Math.round(node.getBoundingClientRect().right)),
    );
    expect(times.length).toBeGreaterThan(2);
    expect(new Set(times).size).toBe(1);
  });
});

test.describe("reactions refused or off", () => {
  test("a refusal says so on the message, and nothing changes", async ({ page }) => {
    await open(page, "?reactions&reactfail");
    const loved = message(page, "This is exactly what I wanted").last();
    await loved.locator(".nx-react-pill").first().click();
    await expect(loved.getByRole("alert")).toHaveText("Couldn't add your reaction. Try again.");
    await expect(loved.locator(".nx-react-count").first()).toHaveText("5");
  });

  test("where reactions are off there are no pills and no smileys", async ({ page }) => {
    await open(page);
    const row = message(page, "Found the playlist").last();
    await row.hover();
    await expect(page.locator(".nx-reactions")).toHaveCount(0);
    await expect(row.getByRole("button", { name: /^React to/ })).toHaveCount(0);
  });
});

/**
 * The letters in an element as they're drawn: line by line, left to right,
 * leaving out what draws nothing. A character that turns text around (#488)
 * changes this and not the element's text.
 */
async function drawn(locator: Locator): Promise<string> {
  return locator.evaluate((element) => {
    const range = document.createRange();
    const letters: { letter: string; line: number; left: number }[] = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node instanceof Text; node = walker.nextNode()) {
      for (let at = 0; at < node.length; at += 1) {
        range.setStart(node, at);
        range.setEnd(node, at + 1);
        const box = range.getBoundingClientRect();
        if (box.width > 0) letters.push({ letter: node.data[at] ?? "", line: Math.round(box.top + box.height / 2), left: box.left });
      }
    }
    return letters
      .sort((a, b) => a.line - b.line || a.left - b.left)
      .map(({ letter }) => letter)
      .join("");
  });
}
