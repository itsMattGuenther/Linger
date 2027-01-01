// CI runs the browser tests in Playwright's own image (ci.yml, nightly.yml),
// whose browsers are built for one Playwright version. Bump @playwright/test
// without the image and the tests look for browsers the image hasn't got, and
// every browser job fails before a test runs. `scripts/webkit.sh` works the
// image out from the client's version, so it can't drift; the workflows name
// it, so this holds them to it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url);
const client = JSON.parse(readFileSync(new URL("client/package.json", root), "utf8"));
const playwright = client.devDependencies["@playwright/test"];

const workflows = readdirSync(new URL(".github/workflows/", root))
  .filter((name) => name.endsWith(".yml"))
  .map((name) => ({ name, text: readFileSync(new URL(`.github/workflows/${name}`, root), "utf8") }));
const images = workflows.flatMap(({ name, text }) =>
  [...text.matchAll(/mcr\.microsoft\.com\/playwright:v([^\s-]+)-/g)].map((m) => ({ name, version: m[1] })),
);

test("the client pins one exact Playwright version", () => {
  assert.match(playwright, /^\d+\.\d+\.\d+$/, `@playwright/test is "${playwright}", not an exact version`);
});

test("the browser jobs run in Playwright's image", () => {
  const names = new Set(images.map((i) => i.name));
  assert.ok(names.has("ci.yml"), "ci.yml names no Playwright image");
  assert.ok(names.has("nightly.yml"), "nightly.yml names no Playwright image");
});

test("a job in Playwright's image runs its steps with bash", () => {
  // In a container, GitHub runs a step with sh unless the job says otherwise,
  // and the browser jobs' steps are bash: under sh, picking the tests to
  // repeat failed with "mapfile: not found" and its (( )) limits never ran.
  for (const { name, text } of workflows) {
    for (const job of text.split(/\n(?=  [\w-]+:\n)/)) {
      if (!job.includes("mcr.microsoft.com/playwright:")) continue;
      const id = job.trim().split(":")[0];
      assert.match(job, /\n {8}shell: bash\n/, `${name}'s ${id} runs in Playwright's image without shell: bash`);
    }
  }
});

test("a job in Playwright's image gives its tests a limit of their own, and the image's download room above it", () => {
  // GitHub downloads the image before the first step, with no limit or second
  // try, and the job's limit counts it. On 2026-12-14 it crawled for over 20
  // minutes and six jobs were cancelled at their 20-minute limit, two of them
  // in their tests (#1069). The tests' own limit stops them; the job's leaves
  // a slow download at least 20 minutes more. Playwright's limit is lower
  // still, so a hung run says which tests were running.
  const config = readFileSync(new URL("client/playwright.config.ts", root), "utf8");
  const usual = Number(/globalTimeout: process\.env\.CI \? (\d+) \* 60_000 : undefined,\n/.exec(config)?.[1] ?? 0);
  for (const { name, text } of workflows) {
    for (const job of text.split(/\n(?=  [\w-]+:\n)/)) {
      if (!job.includes("mcr.microsoft.com/playwright:")) continue;
      const id = job.trim().split(":")[0];
      const jobLimit = Number(/^ {4}timeout-minutes: (\d+)\b/m.exec(job)?.[1] ?? 0);
      const tests = job.split(/\n {6}- /).filter((step) => step.includes("pnpm test:browser"));
      assert.ok(tests.length > 0, `${name}'s ${id} is in Playwright's image and runs no browser tests`);
      for (const step of tests) {
        const what = step.split("\n")[0];
        const stepLimit = Number(/^ {8}timeout-minutes: (\d+)\b/m.exec(step)?.[1] ?? 0);
        assert.ok(stepLimit > 0, `${name}'s ${id}: "${what}" has no timeout-minutes of its own`);
        // A limit that can't be read is NaN or 0, and fails.
        const playwrights = step.includes("--global-timeout") ? Number(/--global-timeout=(\d+)\b/.exec(step)?.[1]) / 60_000 : usual;
        assert.ok(playwrights > 0 && stepLimit > playwrights, `${name}'s ${id}: "${what}" has ${stepLimit} minutes, not over Playwright's own ${playwrights}`);
        assert.ok(jobLimit - stepLimit >= 20, `${name}'s ${id} has ${jobLimit} minutes and "${what}" ${stepLimit}: the image's download needs 20 more`);
      }
    }
  }
});

test("the browser tests' parts are every part there is, once each", () => {
  // `--shard=2/4` runs the second quarter. A part left out of the list is a
  // quarter of the tests nobody runs, and everything still shows green.
  let lists = 0;
  for (const { name, text } of workflows) {
    for (const job of text.split(/\n(?=  [\w-]+:\n)/)) {
      const lines = job.split("\n").filter((line) => /^\s*- \{.*\bshards?:/.test(line));
      if (!lines.length) continue;
      lists += 1;
      const id = job.trim().split(":")[0];
      const engines = {};
      for (const line of lines) {
        const [, engine, shard, shards] = /^ {10}- \{ engine: (\w+), shard: (\d+), shards: (\d+) \}$/.exec(line) ?? [];
        assert.ok(engine, `${name}'s ${id}: can't read "${line.trim()}"`);
        (engines[engine] ??= []).push(`${shard}/${shards}`);
      }
      assert.deepEqual(Object.keys(engines).sort(), ["chromium", "webkit"], `${name}'s ${id} runs both engines`);
      for (const [engine, parts] of Object.entries(engines)) {
        const all = parts.map((_, at) => `${at + 1}/${parts.length}`);
        assert.deepEqual([...parts].sort(), all.sort(), `${name}'s ${id}, ${engine}`);
      }
      // The list only counts if the tests are run with it: each flag once,
      // and not in a comment.
      const runs = job.replace(/^\s*#.*$/gm, "").split(/\n {6}- /).filter((step) => step.includes("pnpm test:browser"));
      assert.equal(runs.length, 1, `${name}'s ${id} has one step that runs browser tests`);
      const flags = runs[0].match(/--(?:project|shard)\b(?:\$\{\{.*?\}\}|\S)*/g);
      assert.deepEqual(flags?.sort(), ["--project=${{ matrix.engine }}", "--shard=${{ matrix.shard }}/${{ matrix.shards }}"], `${name}'s ${id} runs its own part`);
    }
  }
  assert.equal(lists, 2, "ci.yml's and nightly.yml's");
});

test("a nightly browser part cut off at its limit opens the nightly issue", () => {
  // GitHub calls a job stopped at its limit cancelled, which failure() misses.
  const nightly = workflows.find(({ name }) => name === "nightly.yml")?.text ?? "";
  const report = nightly.split(/\n(?=  [\w-]+:\n)/).find((job) => job.startsWith("  report:")) ?? "";
  const when = /^ {4}if: (.*)$/m.exec(report)?.[1] ?? "";
  // The whole condition: without a status check like failure() GitHub adds
  // success(), and the report never runs.
  assert.equal(when, "${{ !cancelled() && (failure() || needs.repeat.result == 'cancelled') }}");
});

test("the nightly issue tells a browser part that ran out of time from a test that fails at random", () => {
  // Playwright's own limit, and the step's, come back as failures. On
  // 2027-01-01 two parts ran out of time with no test failed, and the issue
  // sent the reader looking for a test that fails at random.
  const nightly = workflows.find(({ name }) => name === "nightly.yml")?.text ?? "";
  const advice = nightly.split("\n").find((line) => line.includes("a test that fails at random")) ?? "";
  for (const words of ["\\`Timed out waiting\\`", "\\`has timed out\\`", "one more part", "something hung"]) {
    assert.ok(advice.includes(words), `the nightly issue says "${words}"`);
  }
});

test("every Playwright image is the client's Playwright version", () => {
  for (const { name, version } of images) {
    assert.equal(version, playwright, `${name} runs the v${version} image, and the client has Playwright ${playwright}`);
  }
});

test("the local gate's containers never join Docker's own network", () => {
  // A container on Docker's network adds a network interface to the machine
  // while it runs, and Chromium drops every page load in flight when one comes
  // or goes (net::ERR_NETWORK_CHANGED). check.sh's actionlint ran that way, so
  // each check.sh that started blanked pages in the others' browser tests
  // (#528). The containers check.sh starts, itself or through actionlint.sh,
  // and webkit.sh's have no network or share the machine's.
  for (const script of ["scripts/check.sh", "scripts/actionlint.sh", "scripts/webkit.sh"]) {
    const text = readFileSync(new URL(script, root), "utf8").replace(/\\\n\s*/g, " ");
    // Wherever on its line it starts (exec docker run, if docker run, a && b), but not in a comment.
    const runs = text.split("\n").map((line) => line.replace(/(^|\s)#.*/, "")).filter((line) => /(?:^|[\s;&|(])docker\s+(?:container\s+)?run\b/.test(line));
    // check.sh starts none of its own today; a new one there is still read.
    if (script !== "scripts/check.sh") assert.ok(runs.length > 0, `${script} starts no container any more; drop it from this test`);
    for (const run of runs) {
      assert.match(run, /--network (none|host)\b/, `${script} starts a container on Docker's network: ${run.trim()}`);
    }
  }
});
