import { expect, type Locator, type Page, test } from "@playwright/test";
import { sticksOut } from "./phone-edges";

// The two helps for when no signed-in device is at hand (#1087, SPEC §4.23):
// the first screen says where to look, and making an account ends, once, on a
// note with the server's address and your username. On the real list window
// (tests/fixtures/next-list-window.tsx), for the first server and one more.

const HOME = "https://good-company.example";
const GUILD = "https://ashen-lanterns.example";
/** What Android's web view says it is: Back is the phone's own (core/phone.ts). */
const ANDROID = "Mozilla/5.0 (Linux; Android 16; Pixel 9 Pro Build/BP2A.250605.031; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/141.0.0.0 Mobile Safari/537.36";

const COMPUTER = { viewport: { width: 340, height: 820 } };
const PHONE = { viewport: { width: 411, height: 914 }, userAgent: ANDROID };

const list = (page: Page) => page.locator("[data-screen='list']");
const signin = (page: Page) => page.locator("[data-screen='signin']");
const note = (page: Page) => page.locator("[data-screen='keep-note']");
const box = (page: Page) => page.getByRole("textbox", { name: "Server or link" });
const button = (within: Page | Locator, name: string) => within.getByRole("button", { name, exact: true });

async function open(page: Page, query: string) {
  await page.goto(`/tests/fixtures/next-list-window.html${query}`);
  await page.evaluate(() => document.fonts.ready);
}

async function did(page: Page): Promise<string[]> {
  return (await page.evaluate(() => document.body.dataset.did ?? "")).split("|");
}

/** What goes on the clipboard, written down on the page; with `refuses`, it says no. */
async function clipboard(page: Page, refuses = false) {
  await page.addInitScript((no) => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          if (no) throw new Error("no");
          document.body.dataset.copied = text;
        },
      },
    });
  }, refuses);
}

async function enter(page: Page, what: string) {
  await box(page).fill(what);
  await box(page).press("Enter");
}

/** The form an invite at `server` leads to, filled in as `jules`. */
async function fillJoin(page: Page, server: string): Promise<Locator> {
  await enter(page, `${server}/invite/ABCD-1234`);
  const form = page.getByRole("form", { name: "Join" });
  await form.getByRole("textbox", { name: "Username" }).fill("jules");
  await form.getByRole("textbox", { name: "Display name" }).fill("Jules");
  await form.getByLabel("Password", { exact: true }).fill("porch light");
  await form.getByLabel("Password again", { exact: true }).fill("porch light");
  return form;
}

/** Join from the invite at `server`, ending with the Enter that sends the form. */
async function join(page: Page, server = HOME) {
  await (await fillJoin(page, server)).getByLabel("Password again", { exact: true }).press("Enter");
}

/** Set a new server up, called `name`. */
async function setUp(page: Page, name: string) {
  await enter(page, `${HOME}/setup?token=t0k`);
  const form = page.getByRole("form", { name: "Set up this server" });
  await form.getByRole("textbox", { name: "Server name" }).fill(name);
  await form.getByRole("textbox", { name: "Username" }).fill("matt");
  await form.getByRole("textbox", { name: "Display name" }).fill("Matt");
  await form.getByLabel("Password", { exact: true }).fill("porch light");
  await form.getByLabel("Password again", { exact: true }).fill("porch light");
  await button(form, "Set up this server").click();
}

/** Sign in to an account that's already there. */
async function signBackIn(page: Page, address: string) {
  await enter(page, address);
  const form = page.getByRole("form", { name: "Sign in" });
  await form.getByRole("textbox", { name: "Username" }).fill("matt");
  await form.getByLabel("Password", { exact: true }).fill("porch light");
  await form.getByLabel("Password", { exact: true }).press("Enter");
}

/** Settings' Add a Server, asked until the list window is listening (React starts it twice in development). */
async function addServer(page: Page) {
  await expect(list(page)).toBeVisible();
  await expect
    .poll(async () => {
      await page.evaluate(() => window.core?.ask("next:intent", { kind: "addserver" }));
      return page.getByRole("heading", { name: "Add a server." }).count();
    })
    .toBe(1);
}

for (const [where, use, shell] of [
  ["on a computer", COMPUTER, ""],
  ["on the phone", PHONE, "&shell=phone"],
] as const) {
  test.describe(where, () => {
    test.use(use);

    test("the first screen says where to look when you're on Linger already, who to ask, and where to go with no invite, with a new server's line last", async ({ page }) => {
      await open(page, `?one&signedout${shell}`);
      const form = page.getByRole("form", { name: "Where to go" });
      await expect(form.getByRole("region", { name: "On Linger somewhere else already?" })).toContainText(
        "On that computer or phone, open Settings, then Account & App, then Add Another Device. You won't need the address or your password.",
      );
      const askSomebody = "Don't have it with you? Anybody on your server can tell you its address, and its host can send you a sign-in link.";
      const newServer = "Setting up a new server? Paste the whole setup link from its logs, token and all.";
      await expect(form.locator(".nx-signin-more > p")).toHaveText([
        askSomebody,
        "No invite yet? A friend who runs a server sends you one. See how it works at linger.im.",
        newServer,
      ]);
      // The website opens in the browser, and Linger stays where it is (#1095).
      // Nothing here is a real link, which a middle-click or the web view's
      // own "Open Link" would follow inside Linger's window.
      const at = page.url();
      await expect(form.locator("a")).toHaveCount(0);
      await button(form, "linger.im").click();
      await expect.poll(() => did(page)).toContain("open https://linger.im");
      expect(page.url()).toBe(at);
      await expect(box(page)).toBeVisible();
      // Adding one more server has it too: a code is for one server. Somebody
      // adding one has had an invite, so the line about having none is left out.
      await open(page, `?one${shell}`);
      await addServer(page);
      await expect(page.getByRole("region", { name: "On Linger somewhere else already?" })).toBeVisible();
      await expect(page.locator(".nx-signin-more > p")).toHaveText([askSomebody, newServer]);
      await expect(button(signin(page), "linger.im")).toHaveCount(0);
    });

    test("joining ends on the note, already signed in, with the username as the server has it, and Go leads to the list for good", async ({ page }) => {
      await clipboard(page);
      await open(page, `?one&signedout${shell}`);
      // Every screen from here on, so a list shown for a moment first is caught.
      await page.evaluate(() => {
        new MutationObserver(() => {
          if (document.querySelector("[data-screen='list']")) document.body.dataset.listed = "yes";
        }).observe(document.body, { childList: true, subtree: true });
      });
      await join(page);
      await expect(page.getByRole("heading", { name: "You're in." })).toBeVisible();
      const computer = "Keep this for when you add your phone or a new computer.";
      await expect(note(page)).toContainText(shell === "" ? computer : "Keep this for when you add your computer or a new phone.");
      // The server answered that this account is @matt.
      const words = "The Good Company on Linger\ngood-company.example\n@matt";
      await expect(note(page).locator(".nx-signin-keep")).toHaveText(words.replaceAll("\n", ""));
      expect(await note(page).locator(".nx-signin-keep").innerText()).toBe(words);
      await expect(note(page)).toContainText("Your password isn't in it, so it's safe to send to yourself.");
      await expect(note(page)).not.toContainText("Wi-Fi");
      expect(await did(page)).toContain(`save ${HOME}`);
      expect(await page.evaluate(() => document.body.dataset.listed)).toBeUndefined();

      // The Enter that sent the form, pressed again, doesn't put it down unread.
      await page.keyboard.press("Enter");
      await page.keyboard.press("Space");
      await expect(note(page)).toBeVisible();

      await button(note(page), "Copy it").click();
      await expect(button(note(page), "Copied")).toBeVisible();
      expect(await page.evaluate(() => document.body.dataset.copied)).toBe(words);

      await button(note(page), "Go to The Good Company").click();
      await expect(list(page)).toBeVisible();
      await expect(note(page)).toHaveCount(0);
      // Closed on the note or after it, Linger opens on the list.
      await open(page, `?one${shell}`);
      await expect(list(page)).toBeVisible();
      await expect(note(page)).toHaveCount(0);
    });

    test("setting a server up ends on it too, with the name just typed", async ({ page }) => {
      await open(page, `?one&signedout${shell}`);
      await setUp(page, "  The Treehouse ");
      await expect(note(page).locator(".nx-signin-keep")).toHaveText("The Treehouse on Lingergood-company.example@matt");
      await button(note(page), "Go to The Treehouse").click();
      await expect(list(page)).toBeVisible();
    });

    test("one more server ends on its note, with the others still connected", async ({ page }) => {
      await open(page, `?one${shell}`);
      await addServer(page);
      const dropped = async () => (await did(page)).filter((line) => line === `disconnect ${HOME}`).length;
      const before = await dropped();
      await join(page, GUILD);
      await expect(note(page).locator(".nx-signin-keep")).toHaveText("Ashen Lanterns on Lingerashen-lanterns.example@lamplighter");
      await expect(list(page)).toHaveCount(0);
      expect(await dropped()).toBe(before);
      await button(note(page), "Go to Ashen Lanterns").click();
      await expect(page.getByRole("region", { name: "Ashen Lanterns", exact: true })).toBeVisible();
      await expect(signin(page)).toHaveCount(0);
    });

    test("both screens fit: no words cut off, nothing sideways, and every line within a scroll's reach when there's little height", async ({ page }) => {
      const [width, short] = shell === "" ? [300, 480] : [360, 360];
      await open(page, `?one&signedout${shell}`);
      // The smallest the list window goes, or a small phone with the keyboard up.
      await page.setViewportSize({ width, height: short });
      const reach = async (last: Locator) => {
        expect(await sticksOut(page)).toEqual([]);
        await page.mouse.move(width / 2, short / 2);
        await page.mouse.wheel(0, 2_000);
        await expect(last).toBeInViewport({ ratio: 1 });
      };
      await expect(box(page)).toBeInViewport({ ratio: 1 });
      await expect(button(page, "Continue")).toBeInViewport({ ratio: 1 });
      await reach(page.getByText("Setting up a new server?"));
      // A name with nowhere to break, as long as a server's can be.
      const long = "Treehouse".repeat(6).slice(0, 48);
      await setUp(page, long);
      await expect(note(page).locator(".nx-signin-keep")).toContainText(`${long} on Linger`);
      await reach(button(note(page), `Go to ${long}`));
    });
  });
}

test.describe("what the note leaves alone", () => {
  test.use(COMPUTER);

  test("an address only this computer has gets no note; a home network's says where it works, and stands in for a name", async ({ page }) => {
    await open(page, "?one&signedout");
    await join(page, "http://localhost:8420");
    await expect(list(page)).toBeVisible();
    await expect(note(page)).toHaveCount(0);

    await open(page, "?one&signedout");
    await join(page, "https://192.168.1.20:8420");
    await expect(note(page).locator(".nx-signin-keep")).toHaveText("192.168.1.20:8420 on Linger@matt");
    await expect(note(page)).toContainText("That's a home network address. It works on the same Wi-Fi, not away from home.");
  });

  test("a clipboard that says no is said, and the note can be selected instead", async ({ page }) => {
    await clipboard(page, true);
    await open(page, "?one&signedout");
    await join(page);
    await button(note(page), "Copy it").click();
    await expect(note(page)).toContainText("Couldn't reach the clipboard. Select the note and copy it yourself.");
    await expect(button(note(page), "Copy it")).toBeVisible();
    expect(await note(page).locator(".nx-signin-keep").evaluate((node) => getComputedStyle(node).getPropertyValue("user-select") || getComputedStyle(node).getPropertyValue("-webkit-user-select"))).toBe("text");
  });

  test("a link opened while it's up shows once it's put down", async ({ page }) => {
    await open(page, "?one&signedout");
    await join(page);
    await expect(note(page)).toBeVisible();
    const link = `${GUILD}/invite/LANTERN7`;
    await page.evaluate((sent) => window.core?.link(sent), link);
    await expect.poll(async () => (await did(page)).filter((line) => line === "link_offered").length).toBeGreaterThan(1);
    await expect(note(page)).toBeVisible();
    await expect(signin(page)).toHaveCount(0);
    await button(note(page), "Go to The Good Company").click();
    await expect(page.getByRole("heading", { name: "Add a server." })).toBeVisible();
    await expect(box(page)).toHaveValue(link);
  });

  test("signing out of its server takes it away, and signing in there again doesn't bring it back", async ({ page }) => {
    await open(page, "?one&signedout");
    await join(page);
    await expect(note(page)).toBeVisible();
    await page.evaluate((server) => window.core?.ask("next:intent", { kind: "signout", server }), HOME);
    await expect(signin(page)).toBeVisible();
    await expect(note(page)).toHaveCount(0);
    await signBackIn(page, "good-company.example");
    await expect(list(page)).toBeVisible();
    await expect(note(page)).toHaveCount(0);
  });

  test("signed in to two, it goes with its own server, and stays when the other is signed out of", async ({ page }) => {
    await open(page, "?one");
    await addServer(page);
    await join(page, GUILD);
    await expect(note(page)).toBeVisible();
    await page.evaluate((server) => window.core?.ask("next:intent", { kind: "signout", server }), GUILD);
    await expect(list(page)).toBeVisible();
    await expect(note(page)).toHaveCount(0);

    await addServer(page);
    await join(page, GUILD);
    await expect(note(page)).toBeVisible();
    await page.evaluate((server) => window.core?.ask("next:intent", { kind: "signout", server }), HOME);
    await expect.poll(() => did(page)).toContain(`forget ${HOME}`);
    await expect(note(page)).toContainText("Ashen Lanterns on Linger");
  });
});

test.describe("the note on the phone", () => {
  test.use(PHONE);

  test("Back goes on to the list, as Go does, and then leaves Linger", async ({ page }) => {
    await open(page, "?one&signedout&shell=phone");
    await join(page);
    await expect(note(page)).toBeVisible();
    expect(await page.evaluate(() => window.core?.back())).toBe(true);
    await expect(list(page)).toBeVisible();
    await expect(note(page)).toHaveCount(0);
    // On the list, nothing listens: Back is Android's, and leaves the app.
    await expect.poll(() => page.evaluate(() => window.core?.back())).toBe(false);
  });

  test("Back from a conversation over it, as a notification tapped while joining opens, goes back to the note first", async ({ page }) => {
    await open(page, "?one&shell=phone");
    await addServer(page);
    await fillJoin(page, GUILD);
    const chat = page.locator("[data-screen='chat']");
    await expect
      .poll(async () => {
        await page.evaluate((server) => window.core?.ask("next:intent", { kind: "open", server, roomId: "r-general", conversation: "room" }), HOME);
        return chat.count();
      })
      .toBe(1);
    // Sent with the conversation already on top, which hides the form, as a server slow to answer would have it.
    await page.locator("form.nx-signin-form").evaluate((sent) => (sent instanceof HTMLFormElement ? sent.requestSubmit() : undefined));
    await expect(note(page)).toBeAttached();
    expect(await page.evaluate(() => window.core?.back())).toBe(true);
    await expect(chat).toHaveCount(0);
    await expect(note(page)).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.core?.back())).toBe(true);
    await expect(list(page)).toBeVisible();
  });

  test("a picture shared to Linger waits for it to be put down", async ({ page }) => {
    await open(page, "?one&signedout&shell=phone&shared");
    await join(page);
    await expect(note(page)).toBeVisible();
    await expect.poll(() => did(page)).toContain("shared_files");
    const sheet = page.locator(".k-sheet");
    await page.waitForTimeout(300);
    await expect(sheet).toHaveCount(0);
    await button(note(page), "Go to The Good Company").click();
    await expect(sheet).toBeVisible();
  });
});
