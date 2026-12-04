/**
 * A real Linger server for a browser test (#990): each Playwright worker
 * starts its own from `target/debug/linger-server` (`LINGER_SERVER_BIN`
 * names another), on a port and in a folder of its own, sets it up with a
 * host, Hana, lets Sam in, and makes #general. `real.join` lets somebody
 * else in, whose window a test opens with `openReal`
 * (`tests/fixtures/next-real.tsx`), and `real.ask` asks the server
 * something as anybody, over plain HTTP, as another computer would.
 *
 * A spec using it is skipped where there's no binary, or one from before
 * what it tests: `cargo build -p linger-server` builds one. CI's browser jobs
 * don't build the server, so these run on a computer with one.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test as base } from "@playwright/test";

const REPO = fileURLToPath(new URL("../../..", import.meta.url));
export const BIN = process.env.LINGER_SERVER_BIN ?? join(REPO, "target/debug/linger-server");

export interface Person {
  id: string;
  access: string;
  refresh: string;
  name: string;
}

export interface Real {
  port: number;
  /** The binary is from before boards: there's nothing here to test. */
  stale: boolean;
  host: Person;
  sam: Person;
  /** Ask the server something as somebody. Answers the JSON, or null for none. */
  ask: (who: Person, method: string, path: string, body?: unknown) => Promise<unknown>;
  /** A new person let in with an invite: whose window a test opens. */
  join: (name: string) => Promise<Person>;
}

async function freePort(): Promise<number> {
  return new Promise((settle, fail) => {
    const probe = createServer();
    probe.once("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => settle(port));
    });
  });
}

export const test = base.extend<{ real: Real }, { server: Real | null }>({
  server: [
    async ({}, use) => {
      if (!existsSync(BIN)) {
        await use(null);
        return;
      }
      const port = await freePort();
      const data = mkdtempSync(join(tmpdir(), "linger-boards-"));
      const child: ChildProcess = spawn(BIN, [], {
        env: { ...process.env, LINGER_DATA_DIR: data, LINGER_BIND: `127.0.0.1:${port}`, LINGER_SIGNUPS_PER_HOUR: "off", RUST_LOG: "warn" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      try {
        const token = await new Promise<string>((settle, fail) => {
          let said = "";
          const timer = setTimeout(() => fail(new Error(`the server didn't print its setup link:\n${said}`)), 30_000);
          child.stdout?.on("data", (chunk: Buffer) => {
            said += chunk.toString();
            const found = /setup\?token=([0-9a-f]+)/.exec(said);
            if (found?.[1]) {
              clearTimeout(timer);
              settle(found[1]);
            }
          });
          child.once("exit", (code) => fail(new Error(`the server stopped (${String(code)}):\n${said}`)));
        });
        const base = `http://127.0.0.1:${port}/api/v1`;
        const call = async (access: string | null, method: string, path: string, body?: unknown): Promise<unknown> => {
          for (let tries = 0; ; tries++) {
            const answer = await fetch(`${base}${path}`, {
              method,
              headers: { ...(access ? { Authorization: `Bearer ${access}` } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
              body: body === undefined ? undefined : JSON.stringify(body),
            }).catch((error: unknown) => {
              // Still starting: it printed the link before it listens.
              if (tries < 50) return null;
              throw error;
            });
            if (answer === null) {
              await new Promise((settle) => setTimeout(settle, 100));
              continue;
            }
            const text = await answer.text();
            // Sam writes faster than a person: the server's limit says when to go on.
            if (answer.status === 429 && tries < 50) {
              const { error } = JSON.parse(text) as { error: { retry_after_ms: number | null } };
              await new Promise((settle) => setTimeout(settle, error.retry_after_ms ?? 1000));
              continue;
            }
            if (!answer.ok) throw new Error(`${method} ${path}: ${answer.status} ${text}`);
            return text === "" ? null : (JSON.parse(text) as unknown);
          }
        };
        const signedIn = (said: unknown, name: string): Person => {
          const { access_token, refresh_token, user } = said as { access_token: string; refresh_token: string; user: { id: string } };
          return { id: user.id, access: access_token, refresh: refresh_token, name };
        };
        const host = signedIn(await call(null, "POST", "/setup", { token, server_name: "Board Test", username: "hostess", display_name: "Hana", password: "a long enough password" }), "Hana");
        // A server takes no two names that look alike, so each newcomer has
        // their own.
        const names = ["Robin", "Alex", "Jo", "Kim", "Noor", "Pat", "Quinn", "Rae", "Tove", "Uma", "Vic", "Wren", "Yara", "Zeb", "Bea", "Cal"];
        let joined = 0;
        // One invite for everybody: a host may make only ten a day, and a
        // worker's server lets in more people than that over its tests.
        let invite: Promise<string> | null = null;
        const join = async (name: string) => {
          // Its own number, taken before any wait: people are let in at once.
          joined += 1;
          const at = joined;
          // Past the list, two of its names, so no two newcomers are alike.
          const first = names[at % names.length] ?? name;
          const shown = name === "Sam" ? name : at < names.length ? first : `${first} ${names[Math.floor(at / names.length) % names.length] ?? ""}`.trim();
          // One that failed is asked for again by the next newcomer.
          invite ??= call(host.access, "POST", "/invites", { max_uses: null, expires_in_hours: 24 })
            .then((made) => (made as { code: string }).code)
            .catch((error: unknown) => {
              invite = null;
              throw error;
            });
          const code = await invite;
          return signedIn(await call(null, "POST", "/auth/register", { invite_code: code, username: `newcomer${at}`, display_name: shown, password: "a long enough password" }), shown);
        };
        const sam = await join("Sam");
        // A room, so the list is never only boards, and an app from before them has somewhere to be.
        await call(host.access, "POST", "/rooms", { slug: "general", name: "general", topic: null });
        const stale = await call(host.access, "GET", "/boards").then(
          () => false,
          () => true,
        );
        await use({ port, stale, host, sam, ask: (who, method, path, body) => call(who.access, method, path, body), join });
      } finally {
        child.kill("SIGTERM");
        await new Promise((settle) => {
          const timer = setTimeout(() => {
            child.kill("SIGKILL");
            settle(null);
          }, 5_000);
          child.once("exit", () => {
            clearTimeout(timer);
            settle(null);
          });
        });
        rmSync(data, { recursive: true, force: true });
      }
    },
    { scope: "worker", timeout: 60_000 },
  ],
  real: async ({ server, page }, use) => {
    test.skip(server === null, `no server to test against: build one with \`cargo build -p linger-server\` (looked for ${BIN})`);
    test.skip(server?.stale === true, `${BIN} is from before boards: build it again with \`cargo build -p linger-server\``);
    if (!server) return;
    await use(server);
    // The test is over, its page about to close: a request the page sent
    // last (a place in a post, say) can come back from the server after
    // that, and handing it to a closed page throws. Stop passing requests
    // on and drop the ones under way, before the page goes.
    await page.unrouteAll({ behavior: "ignoreErrors" });
  },
});

/** Open the list window as `who`, on the real server, and wait for its `ready`. */
export async function openReal(page: Page, real: Real, who: Person, query = ""): Promise<void> {
  await page.route("**/api/v1/**", async (route) => {
    const asked = new URL(route.request().url());
    const response = await route.fetch({ url: `http://127.0.0.1:${real.port}${asked.pathname}${asked.search}` });
    await route.fulfill({ response });
  });
  await page.goto(`/tests/fixtures/next-real.html?ws=${real.port}&refresh=${encodeURIComponent(who.refresh)}${query}`);
  await expect(page.locator("[data-screen='list']")).toBeVisible();
  await expect.poll(async () => (await page.evaluate(() => document.body.dataset.did ?? "")).includes("ready "), { timeout: 15_000 }).toBe(true);
}

export { expect };
