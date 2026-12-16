import { spawnSync } from "node:child_process";
import { expect, type Locator, type Page } from "@playwright/test";
import { type Person, type Real, test } from "./real-server";

// Adding another of your devices (#1086, SPEC §4.23), both ends of it: the
// block in Settings that shows a code and asks before it lets anything in, and
// the sign-in screen that uses one and waits. The spec plays the device at the
// other end (tests/fixtures/next/deviceLinks.ts), and the last test has both
// ends real, on a real server.

/** What Android's web view says it is: Back is the phone's own (core/phone.ts). */
const ANDROID = "Mozilla/5.0 (Linux; Android 16; Pixel 9 Pro Build/BP2A.250605.031; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/141.0.0.0 Mobile Safari/537.36";

async function did(page: Page): Promise<string[]> {
  return (await page.evaluate(() => document.body.dataset.did ?? "")).split("|");
}

const block = (page: Page | Locator) => page.getByRole("region", { name: "Add Another Device" });
const button = (within: Page | Locator, name: string) => within.getByRole("button", { name, exact: true });

/** Settings, on Account & App. */
async function settings(page: Page, query = "") {
  await page.goto(`/tests/fixtures/next-settings.html?section=account&member${query}`);
  await page.evaluate(() => document.fonts.ready);
  await expect(block(page)).toBeVisible();
}

async function showing(page: Page, query = "") {
  await settings(page, query);
  await button(block(page), "Show a code").click();
  await expect(block(page)).toContainText("/add/k7qf-m2xd");
}

/** The device at the other end uses the code, and this one hears of it. */
async function used(page: Page, device: "iphone" | "windows" = "iphone", number = 47) {
  await page.evaluate(([kind, shown]) => window.device?.asks(kind, shown), [device, number] as const);
  await expect(button(page, "Let it in")).toBeVisible();
}

/** The block has asked what became of its code this many times more. */
async function looked(page: Page, times: number) {
  const looks = async () => (await did(page)).filter((line) => line === "look").length;
  const before = await looks();
  await expect.poll(looks, { timeout: 10_000 }).toBeGreaterThanOrEqual(before + times);
}

test.describe("in Settings, on the device that's signed in", () => {
  test("a code is made when it's asked for and not before, as a square, as a link to type, and to copy", async ({ page }) => {
    await settings(page);
    await expect(block(page)).toContainText("Or sign in there with your password: good-company.example as @matt");
    await expect(block(page).locator("svg.nx-set-square")).toHaveCount(0);
    expect(await did(page)).not.toContain("make-code");

    await button(block(page), "Show a code").click();
    await expect(block(page)).toContainText("good-company.example/add/k7qf-m2xd");
    await expect(block(page)).toContainText("Works once, for 15 minutes. Nobody gets in until you say yes here.");
    await expect(block(page).getByRole("img", { name: "The same link, for a phone's camera" })).toBeVisible();
    await button(block(page), "Copy link").click();
    await expect(button(block(page), "Copied")).toBeVisible();
    expect(await did(page)).toEqual(expect.arrayContaining(["make-code", "copy-address:https://good-company.example/add/k7qfm2xd"]));

    await button(block(page), "Stop").click();
    await expect(button(block(page), "Show a code")).toBeVisible();
    expect(await did(page)).toContain("stop-code");
    // The next is a new one.
    await button(block(page), "Show a code").click();
    await expect(block(page)).toContainText("good-company.example/add/p4rt-w8hn");
  });

  test("the question names the device and the number, and a yes lets it in and lists it", async ({ page }) => {
    await showing(page);
    await used(page);
    await expect(block(page).getByRole("alert")).toContainText("Let an iPhone in as @matt?");
    await expect(block(page).getByRole("alert")).toContainText("Say yes only if the phone in your hand shows 47.");
    await expect(block(page).getByRole("img", { name: "Number 47" })).toBeVisible();
    // The code is used up, so it isn't there to show somebody else.
    await expect(block(page)).not.toContainText("k7qf");
    const asked = (await did(page)).filter((line) => line === "sign-ins").length;
    await button(page, "Let it in").click();
    await expect(block(page)).toContainText("Letting an iPhone in as @matt…");
    expect(await did(page)).toContain("let-in:k7qfm2xd:true");
    await page.evaluate(() => window.device?.became({ state: "in" }));
    await expect(block(page)).toContainText("An iPhone is in, as @matt.");
    await expect.poll(async () => (await did(page)).filter((line) => line === "sign-ins").length).toBe(asked + 1);
  });

  test("a press meant for what was there before can't answer the question, and it takes a Tab to reach it", async ({ page }) => {
    await page.clock.install();
    await showing(page);
    await page.clock.pauseAt(Date.now() + 60_000);
    // The last thing pressed has the focus when the question takes its place.
    await button(block(page), "Stop").focus();
    await page.evaluate(() => window.device?.asks("iphone", 47));
    await page.clock.runFor(2_000);
    await expect(button(page, "Let it in")).toBeVisible();
    // In its first moment it can't be pressed at all.
    await page.clock.runFor(650);
    await expect(button(page, "Let it in")).toBeDisabled();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    await page.clock.runFor(100);
    await expect(button(page, "Let it in")).toBeEnabled();
    await expect(page.locator("button:focus")).toHaveCount(0);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    expect((await did(page)).filter((line) => /^(let-in|stop-code)/.test(line))).toEqual([]);
    // Somebody with no mouse goes to it, and then a key says yes.
    await button(page, "Let it in").focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => did(page)).toContain("let-in:k7qfm2xd:true");
  });

  test("Don't allow finishes the code, and says so", async ({ page }) => {
    await showing(page);
    await used(page, "windows", 82);
    await expect(block(page).getByRole("alert")).toContainText("Let a Windows computer in as @matt?Say yes only if the computer in front of you shows 82.");
    await button(page, "Don't allow").click();
    await expect(block(page)).toContainText("Not let in, and that code is used up. Make a new one to try again.");
    expect(await did(page)).toContain("let-in:k7qfm2xd:false");
    await expect(button(block(page), "Show a code")).toBeVisible();
  });

  test("an answer or a Stop the server didn't hear leaves the question and the code where they are", async ({ page }) => {
    await showing(page, "&fail");
    await button(block(page), "Stop").click();
    await expect(block(page)).toContainText("Couldn't reach the server.");
    await expect(block(page)).toContainText("k7qf-m2xd");
    await used(page);
    await button(page, "Don't allow").click();
    await expect(block(page)).toContainText("Couldn't reach the server.");
    await expect(button(page, "Let it in")).toBeEnabled();
  });

  test("Don't allow says so, though a look lands first and says the code is gone", async ({ page }) => {
    await showing(page);
    await used(page);
    await page.evaluate(() => window.device?.replies("held"));
    await button(page, "Don't allow").click();
    await looked(page, 2);
    await expect(block(page)).toContainText("Let an iPhone in as @matt?");
    await page.evaluate(() => window.device?.replies("sent"));
    await expect(block(page)).toContainText("Not let in, and that code is used up.");
  });

  test("and though its own reply is lost", async ({ page }) => {
    await showing(page);
    await used(page);
    await page.evaluate(() => window.device?.replies("lost"));
    await button(page, "Don't allow").click();
    await expect(block(page)).toContainText("Not let in, and that code is used up.");
  });

  test("a yes that's overtaken by the device getting in ends as that device being in", async ({ page }) => {
    await showing(page);
    await used(page);
    await page.evaluate(() => window.device?.replies("held"));
    await button(page, "Let it in").click();
    await looked(page, 1);
    await page.evaluate(() => window.device?.became({ state: "in" }));
    await looked(page, 2);
    await expect(block(page)).toContainText("Let an iPhone in as @matt?");
    await page.evaluate(() => window.device?.replies("sent"));
    await expect(block(page)).toContainText("An iPhone is in, as @matt.");
  });

  test("a server that can't be reached is still being tried, and a code that ran out says so", async ({ page }) => {
    await showing(page);
    await page.evaluate(() => window.device?.lost(true));
    await expect(block(page)).toContainText("Can't reach The Good Company right now. Still trying.");
    await expect(block(page)).toContainText("k7qf-m2xd");
    await page.evaluate(() => window.device?.lost(false));
    await expect(block(page)).not.toContainText("Can't reach");
    await page.evaluate(() => window.device?.became({ state: "gone" }));
    await expect(block(page)).toContainText("That code has run out. If your other device isn't in yet, make a new one.");
  });

  test("looking at another section keeps the code, and the question is there on coming back", async ({ page }) => {
    await showing(page);
    await page.getByRole("tab", { name: "Appearance" }).click();
    await expect(block(page)).toHaveCount(0);
    await page.evaluate(() => window.device?.asks("iphone", 47));
    const looks = (await did(page)).filter((line) => line === "look").length;
    await page.waitForTimeout(2_500);
    // Nobody is looking at it, so nobody is asked about it.
    expect((await did(page)).filter((line) => line === "look").length).toBe(looks);
    await page.getByRole("tab", { name: "Account & App" }).click();
    await expect(button(page, "Let it in")).toBeVisible();
    expect((await did(page)).filter((line) => line === "make-code")).toHaveLength(1);
  });

  test("a window nobody can see asks nothing until it's back", async ({ page }) => {
    await showing(page);
    const seen = (state: string) =>
      page.evaluate((to) => {
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => to });
        document.dispatchEvent(new Event("visibilitychange"));
      }, state);
    await seen("hidden");
    const looks = (await did(page)).filter((line) => line === "look").length;
    await page.waitForTimeout(2_500);
    expect((await did(page)).filter((line) => line === "look").length).toBe(looks);
    await page.evaluate(() => window.device?.asks("iphone", 47));
    await seen("visible");
    await expect(button(page, "Let it in")).toBeVisible();
  });

  test("an address only this computer can use has no code; a home network's says where it works", async ({ page }) => {
    await settings(page, "&local");
    await expect(block(page)).toContainText("sign in to http://localhost:8420 as @matt, with your password.");
    await expect(block(page)).toContainText("That's this computer's own address. Other devices can't use it.");
    await expect(button(block(page), "Show a code")).toHaveCount(0);

    await settings(page, "&servers");
    await page.getByRole("combobox", { name: "Server" }).selectOption({ label: "Raid Night" });
    await button(block(page), "Show a code").click();
    await expect(block(page)).toContainText("192.168.1.20:8420/add/k7qf-m2xd");
    await expect(block(page)).toContainText("That's a home network address. It works on the same Wi-Fi, not away from home.");
  });

  test("a server from before codes needs an update, and the address is still there to sign in with", async ({ page }) => {
    await settings(page, "&oldserver");
    await button(block(page), "Show a code").click();
    await expect(block(page)).toContainText("The Good Company needs an update before it can sign a device in without your password. Ask its host to update it.");
    await expect(block(page)).toContainText("sign in to good-company.example as @matt, with your password.");
    await button(block(page), "Copy address").click();
    await expect(button(block(page), "Copied")).toBeVisible();
  });

  // The square as a camera meets it: the block's own pixels, in the darkest
  // theme, read by a program that reads these for a living. CI's browser image
  // has no such program; `SquareCode`'s own test holds there that every square
  // is drawn as the encoder says (core/deviceLink.test.ts).
  test("a real reader reads the link off a picture of the square, in the darkest theme and in the lightest", async ({ page }, info) => {
    test.skip(spawnSync("zbarimg", ["--version"]).status !== 0, "no zbarimg on this computer (Arch and Ubuntu: zbar, zbar-tools)");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await showing(page);
    for (const theme of ["after-dark", "daylight"]) {
      await page.evaluate((to) => (document.documentElement.dataset.theme = to), theme);
      const picture = info.outputPath(`square-${theme}.png`);
      await block(page).screenshot({ path: picture });
      const read = spawnSync("zbarimg", ["--quiet", "--raw", picture], { encoding: "utf8" });
      expect(read.stdout.trim(), theme).toBe("https://good-company.example/add/k7qfm2xd");
    }
  });
});

test.describe("in Settings' own window", () => {
  async function open(page: Page, query = "") {
    await page.goto(`/tests/fixtures/next-settings-window.html?section=account${query}`);
    await button(block(page), "Show a code").click();
    await expect(block(page)).toContainText("good-company.example/add/k7qf-m2xd");
    await used(page);
  }

  test("the list window is asked to let the device in, since it holds the sign-in that proves it's you", async ({ page }) => {
    await open(page);
    await button(page, "Let it in").click();
    await expect(block(page)).toContainText("Letting an iPhone in as @matt…");
    const lines = await did(page);
    expect(lines).toContain("let-in:https://good-company.example:k7qfm2xd:true");
    // Not asked of the server from here, which has no such proof.
    expect(lines.filter((line) => line.startsWith("let-in:k7"))).toEqual([]);
  });

  test("closed while the phone gets the app, and opened again, it asks about the phone", async ({ page }) => {
    const at = "/tests/fixtures/next-settings-window.html?section=account";
    await page.goto(at);
    await button(block(page), "Show a code").click();
    await expect(block(page)).toContainText("good-company.example/add/k7qf-m2xd");
    const context = page.context();
    await page.close();

    const again = await context.newPage();
    await again.goto(`${at}&asked`);
    await expect(block(again)).toContainText("Let an iPhone in as @matt?");
    expect(await did(again)).not.toContain("make-code");
    await button(again, "Don't allow").click();
    await expect(block(again)).toContainText("Not let in, and that code is used up.");
    await again.close();

    // It ended, so it isn't gone back to.
    const later = await context.newPage();
    await later.goto(`${at}&asked`);
    await expect(button(block(later), "Show a code")).toBeVisible();
    await expect(block(later)).not.toContainText("Let an iPhone in");
  });

  test("what the list window couldn't do is said, and the question stays", async ({ page }) => {
    await open(page, "&refuse");
    await button(page, "Let it in").click();
    await expect(block(page)).toContainText("Couldn't reach the server.");
    await expect(button(page, "Let it in")).toBeEnabled();
  });

  test("a server from before codes says it needs an update (#1086)", async ({ page }) => {
    await page.goto("/tests/fixtures/next-settings-window.html?section=account&oldserver");
    await button(block(page), "Show a code").click();
    await expect(block(page)).toContainText("The Good Company needs an update before it can sign a device in without your password.");
  });
});

test.describe("on the phone", () => {
  test.use({ viewport: { width: 411, height: 914 }, userAgent: ANDROID });

  const over = (page: Page) => page.locator(".nx-phone-over [data-screen='settings']");
  const toAccount = (page: Page) => over(page).getByRole("navigation", { name: "Settings" }).getByText("Account & App").click();

  async function open(page: Page) {
    await page.goto("/tests/fixtures/next-list-window.html?one&shell=phone");
    await page.evaluate(() => document.fonts.ready);
    await page.locator("[data-screen='list']").getByRole("button", { name: "Settings", exact: true }).click();
    await toAccount(page);
    await button(block(page), "Show a code").click();
    await expect(block(page)).toContainText("good-company.example/add/k7qf-m2xd");
  }

  test("the link to type comes first, with the square a press away", async ({ page }) => {
    await open(page);
    await expect(block(page)).toContainText("On your other device, open Linger and type this where it asks for a server:");
    await expect(block(page).locator("svg.nx-set-square")).toHaveCount(0);
    await button(block(page), "Show a code to scan").click();
    await expect(block(page).locator("svg.nx-set-square")).toBeVisible();
    await button(block(page), "Hide the square code").click();
    await expect(block(page).locator("svg.nx-set-square")).toHaveCount(0);
  });

  test("the question rises over the page; a tap beside it says nothing, and Back puts it down unanswered", async ({ page }) => {
    await open(page);
    await used(page, "windows", 82);
    const sheet = page.locator(".k-sheet");
    await expect(sheet).toContainText("Let a Windows computer in as @matt?");
    await page.mouse.click(200, 120);
    await expect(sheet).toBeVisible();
    expect(await page.evaluate(() => window.core?.back())).toBe(true);
    await expect(sheet).toHaveCount(0);
    // Still Account & App, with the question in its block.
    await expect(block(page)).toContainText("Let a Windows computer in as @matt?");
    expect((await did(page)).filter((line) => line.startsWith("let-in"))).toEqual([]);
    await button(page, "Let it in").click();
    await expect(block(page)).toContainText("Letting a Windows computer in as @matt…");
    expect(await did(page)).toContain("let-in:k7qfm2xd:true");
  });

  test("Back to the sections asks nothing more, and no question rises until Account & App is open again", async ({ page }) => {
    await open(page);
    await over(page).getByRole("button", { name: "Back to Settings" }).click();
    await page.evaluate(() => window.device?.asks("windows", 82));
    const looks = (await did(page)).filter((line) => line.includes("/me/device-link")).length;
    await page.waitForTimeout(2_500);
    expect((await did(page)).filter((line) => line.includes("/me/device-link")).length).toBe(looks);
    await expect(page.locator(".k-sheet")).toHaveCount(0);
    await toAccount(page);
    await expect(page.locator(".k-sheet")).toContainText("Let a Windows computer in as @matt?");
  });
});

const HOME = "https://good-company.example";

test.describe("on the new device", () => {
  test.use({ viewport: { width: 340, height: 820 } });

  const box = (page: Page) => page.getByRole("textbox", { name: "Server or link" });

  async function open(page: Page, query = "?one&signedout") {
    await page.goto(`/tests/fixtures/next-list-window.html${query}`);
    await page.evaluate(() => document.fonts.ready);
    await expect(box(page)).toBeVisible();
  }
  async function enter(page: Page, what: string) {
    await box(page).fill(what);
    await button(page, "Continue").click();
  }
  const waits = async (page: Page) => (await did(page)).filter((line) => line === "wait").length;

  test("a typed link uses the code once, shows the number, and a yes signs in with no password", async ({ page }) => {
    await open(page);
    await enter(page, "good-company.example/add/K7QF-M2XD");
    await expect(page.getByRole("heading", { name: "Say yes on your other device." })).toBeVisible();
    await expect(page.getByText("Signing in to The Good Company as @matt.")).toBeVisible();
    await expect(page.getByRole("img", { name: "Number 47" })).toBeVisible();
    expect((await did(page)).filter((line) => line.startsWith("claim:"))).toEqual(["claim:k7qfm2xd"]);
    await page.evaluate(() => window.device?.says("in"));
    await expect(page.locator("[data-screen='list']")).toBeVisible();
    const lines = await did(page);
    expect(lines).toContain(`save ${HOME}`);
    expect(lines.filter((line) => /^(signin|logout)/.test(line))).toEqual([]);
  });

  test("a link the page opened waits in the box, and nothing is asked until Continue", async ({ page }) => {
    await open(page);
    await page.evaluate((link) => window.core?.link(link), `${HOME}/add/k7qfm2xd`);
    await expect(box(page)).toHaveValue(`${HOME}/add/k7qfm2xd`);
    await page.waitForTimeout(300);
    expect((await did(page)).filter((line) => /^(GET|POST|claim)/.test(line))).toEqual([]);
    await button(page, "Continue").click();
    await expect(page.getByRole("img", { name: "Number 47" })).toBeVisible();
  });

  test("the same link opened again goes back to the same wait, and a cancelled one doesn't", async ({ page }) => {
    const link = `${HOME}/add/k7qfm2xd`;
    const opened = async () => {
      await page.evaluate((again) => window.core?.link(again), link);
      await expect(box(page)).toHaveValue(link);
      await button(page, "Continue").click();
    };
    await open(page);
    await opened();
    await expect(page.getByRole("img", { name: "Number 47" })).toBeVisible();
    // Open in Linger pressed twice: this device has the code, and nobody else does.
    await opened();
    await expect(page.getByRole("img", { name: "Number 47" })).toBeVisible();
    await button(page, "Cancel").click();
    await opened();
    await expect(page.getByText("Another device has already used that code.")).toBeVisible();
  });

  test("a code used by a try whose reply was lost is this device's when Continue is pressed again", async ({ page }) => {
    await open(page);
    await page.evaluate(() => window.device?.replies("lost"));
    await enter(page, "good-company.example/add/k7qf-m2xd");
    await expect(page.getByText("Couldn't reach https://good-company.example.")).toBeVisible();
    await page.evaluate(() => window.device?.replies("sent"));
    await button(page, "Continue").click();
    await expect(page.getByRole("img", { name: "Number 47" })).toBeVisible();
    await page.evaluate(() => window.device?.says("in"));
    await expect(page.locator("[data-screen='list']")).toBeVisible();
  });

  test("a code that can't be used says why, and the one that came second is told to press Don't allow", async ({ page }) => {
    await open(page);
    await enter(page, "good-company.example/add/used-used");
    await expect(page.getByText("Another device has already used that code. If your other device is asking about it, press Don't allow there, then make a new code.")).toBeVisible();
    await enter(page, "good-company.example/add/gone-gone");
    await expect(page.getByText("That code doesn't work any more. A code works once, for 15 minutes. Make a new one on your other device.")).toBeVisible();
    await enter(page, "good-company.example/add/qqqq-qqqq");
    await expect(page.getByText("This server needs an update before a code can sign you in. Enter good-company.example here instead, and sign in with your password.")).toBeVisible();
    expect(await waits(page)).toBe(0);
  });

  test("a no, and a code that ran out, each say what to do, and start again at an empty box", async ({ page }) => {
    await open(page);
    await page.evaluate((link) => window.core?.link(link), `${HOME}/add/k7qfm2xd`);
    await expect(box(page)).toHaveValue(`${HOME}/add/k7qfm2xd`);
    await button(page, "Continue").click();
    await expect(page.getByRole("img", { name: "Number 47" })).toBeVisible();
    await page.evaluate(() => window.device?.says("refused"));
    await expect(page.getByRole("alert")).toHaveText("Your other device said no. If that was a mistake, make a new code there.");
    await button(page, "Start again").click();
    // Not the link it came from: that code is used up.
    await expect(box(page)).toHaveValue("");
    await page.evaluate(() => window.device?.says("gone"));
    await enter(page, "good-company.example/add/p4rt-w8hn");
    await expect(page.getByRole("alert")).toHaveText("That code ran out, or was stopped on your other device. Make a new one there.");
  });

  test("a signal lost while it waits is said, and it carries on by itself", async ({ page }) => {
    await open(page);
    await enter(page, "good-company.example/add/k7qf-m2xd");
    await expect(page.getByRole("status")).toHaveText("Waiting for your other device…");
    await page.evaluate(() => window.device?.lost(true));
    await expect(page.getByRole("status")).toHaveText("Can't reach The Good Company right now. Still trying.");
    await expect(page.getByRole("img", { name: "Number 47" })).toBeVisible();
    await page.evaluate(() => (window.device?.says("in"), window.device?.lost(false)));
    await expect(page.locator("[data-screen='list']")).toBeVisible();
  });

  test("Cancel stops waiting, and a yes that arrives as it's pressed is signed out again", async ({ page }) => {
    await open(page);
    await page.evaluate(() => (window.device?.says("in"), window.device?.hold(true)));
    await enter(page, "good-company.example/add/k7qf-m2xd");
    await expect.poll(() => waits(page)).toBeGreaterThan(0);
    await button(page, "Cancel").click();
    await expect(box(page)).toHaveValue("");
    await page.evaluate(() => window.device?.hold(false));
    // Nothing is kept, and the server is told to forget it.
    await expect.poll(async () => (await did(page)).some((line) => line.startsWith(`logout ${HOME}`))).toBe(true);
    const asked = await waits(page);
    await page.waitForTimeout(2_500);
    expect(await waits(page)).toBe(asked);
    expect(await did(page)).not.toContain(`save ${HOME}`);
    await expect(box(page)).toBeVisible();
  });
});

// Both ends real: the phone's Settings on one page, a computer's sign-in screen
// on another, and a real server between them. Both pages are at an https
// address, as a real server is: a code is never offered for an address only
// this computer has.
test.describe("from a phone to a new computer, on a real server", () => {
  const AT = "https://treehouse.example";

  async function openAt(page: Page, real: Real, who: Person | null, query: string) {
    await page.route(`${AT}/**`, async (route) => {
      const asked = new URL(route.request().url());
      const from = asked.pathname.startsWith("/api/v1/") ? `http://127.0.0.1:${real.port}` : (test.info().project.use.baseURL ?? "");
      const headers = { ...route.request().headers(), host: new URL(from).host };
      await route.fulfill({ response: await route.fetch({ url: `${from}${asked.pathname}${asked.search}`, headers }) });
    });
    // The gateway too, carried across by this test: a browser won't open a
    // plain socket to this computer from an https page.
    await page.routeWebSocket(/\/api\/v1\/gateway$/, (line) => {
      const server = new WebSocket(`ws://127.0.0.1:${real.port}/api/v1/gateway`);
      const early: string[] = [];
      line.onMessage((frame) => (server.readyState === WebSocket.OPEN ? server.send(String(frame)) : early.push(String(frame))));
      server.addEventListener("open", () => early.splice(0).forEach((frame) => server.send(frame)));
      server.addEventListener("message", (event) => line.send(String(event.data)));
      server.addEventListener("close", () => void line.close());
      line.onClose(() => server.close());
    });
    await page.goto(`${AT}/tests/fixtures/next-real.html?ws=${real.port}${who ? `&refresh=${encodeURIComponent(who.refresh)}` : ""}${query}`);
  }

  test("the code is typed, the numbers match, a yes lets it in, and a stranger's second try at the code gets nothing", async ({ page: phone, real, context }) => {
    const you = await real.join("Maya");
    const knows = await real.ask(you, "GET", "/me/device-link").then(
      () => true,
      () => false,
    );
    test.skip(!knows, "the server binary is from before these codes: build it again with `cargo build -p linger-server`");
    await phone.setViewportSize({ width: 411, height: 914 });
    await openAt(phone, real, you, "&shell=phone");
    await phone.locator("[data-screen='list']").getByRole("button", { name: "Settings", exact: true }).click();
    await phone.locator(".nx-phone-over [data-screen='settings']").getByRole("navigation", { name: "Settings" }).getByText("Account & App").click();
    await button(block(phone), "Show a code").click();
    const link = (await block(phone).locator(".nx-set-code").innerText()).replace(/\s+/g, "");
    expect(link).toMatch(/^treehouse\.example\/add\/[a-z2-9]{4}-[a-z2-9]{4}$/);

    const computer = await context.newPage();
    await computer.setViewportSize({ width: 340, height: 820 });
    await openAt(computer, real, null, "");
    await computer.getByRole("textbox", { name: "Server or link" }).fill(link);
    await button(computer, "Continue").click();
    const shown = computer.getByRole("img", { name: /^Number \d\d$/ });
    await expect(shown).toBeVisible();

    const sheet = phone.locator(".k-sheet");
    await expect(sheet.getByRole("img", { name: (await shown.getAttribute("aria-label")) ?? "", exact: true })).toBeVisible();
    // Somebody who read the code off the screen a moment later.
    await expect(real.ask(you, "POST", "/auth/device-link/claim", { code: link.slice(-9), ticket: "f".repeat(64), device: "other" })).rejects.toThrow("DEVICE_LINK_USED");

    await button(sheet, "Let it in").click();
    await expect(computer.locator("[data-screen='list']")).toBeVisible();
    await expect.poll(async () => await computer.evaluate(() => document.body.dataset.did ?? "")).toContain("ready ");
    await expect(block(phone)).toContainText("is in, as @");
    // Two sign-ins now: the phone's own, and the one it let in.
    await expect(phone.getByRole("region", { name: "Where You're Signed In" }).getByRole("group")).toHaveCount(2);
    const held = (await real.ask(you, "GET", "/me/sign-ins")) as { sign_ins: unknown[] };
    expect(held.sign_ins).toHaveLength(2);
  });
});
