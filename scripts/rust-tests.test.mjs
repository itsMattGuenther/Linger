import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { jobsFor, runAll, runsFor } from "./rust-tests.mjs";

const target = (name, kind, tested = true) => ({ name, kind: [kind], test: tested });
const node = (code) => [process.execPath, "-e", code];

test("every tests/ file in the workspace gets a run, beside the libraries, binaries and doc examples", () => {
  const metadata = {
    workspace_members: ["server", "sfu"],
    packages: [
      { id: "server", targets: [target("linger_server", "lib"), target("rooms", "test"), target("auth", "test")] },
      { id: "sfu", targets: [target("load", "test"), target("auth", "test"), target("off", "test", false)] },
      { id: "elsewhere", targets: [target("theirs", "test")] },
    ],
  };
  // --test auth runs both crates' auth, so it's asked for once.
  assert.deepEqual(runsFor(metadata), [
    ["--lib"], ["--bins"], ["--doc"], ["--test", "auth"], ["--test", "load"], ["--test", "rooms"],
  ]);
});

test("an example or a benchmark that asks to be tested isn't left out quietly", () => {
  for (const kind of ["example", "bench"]) {
    const metadata = (tested) => ({ workspace_members: ["a"], packages: [{ id: "a", targets: [target("demo", kind, tested)] }] });
    assert.throws(() => runsFor(metadata(true)), /demo/);
    assert.equal(runsFor(metadata(false)).length, 3);
  }
});

test("a small computer runs one program at a time, and a big one no more than eight", () => {
  assert.deepEqual([1, 4, 8, 32, 128].map((n) => jobsFor(n)), [1, 1, 2, 8, 8]);
  assert.equal(jobsFor(32, "1"), 1);
  assert.throws(() => jobsFor(32, "0"), /LINGER_TEST_JOBS/);
  assert.throws(() => jobsFor(32, "many"), /LINGER_TEST_JOBS/);
});

test("a failing program is reported with its output, and the rest still run", async () => {
  const bad = node('console.log("what went wrong"); process.exit(101)');
  const seen = [];
  const failed = await runAll([bad, node("0"), node("0")], 2, (command, ok, output) => seen.push({ command, ok, output }));
  assert.deepEqual(failed, [bad]);
  assert.equal(seen.length, 3);
  assert.match(seen.find((run) => !run.ok).output, /what went wrong/);
});

test("a program that can't start, or is killed, is a failure", async () => {
  const missing = ["linger-no-such-program"];
  const killed = node('process.kill(process.pid, "SIGKILL")');
  assert.equal((await runAll([missing, killed], 2, () => {})).length, 2);
});

test("check.sh runs the Rust tests through it", () => {
  const check = readFileSync(new URL("check.sh", import.meta.url), "utf8");
  assert.match(check, /^ {2}node scripts\/rust-tests\.mjs$/m);
});
