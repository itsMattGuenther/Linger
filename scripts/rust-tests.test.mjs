import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { jobsFor, runAll, runsFor, stillRunning, threadsFor } from "./rust-tests.mjs";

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

test("all the programs together run no more tests at once than there are processors", () => {
  for (const processors of [1, 2, 4, 6, 8, 12, 32, 128]) {
    const jobs = jobsFor(processors);
    assert.ok(jobs * Number(threadsFor(processors, jobs)) <= processors, `${processors} processors`);
  }
  assert.equal(threadsFor(32, 8), "4");
  assert.equal(threadsFor(2, 8), "1");
  assert.equal(threadsFor(32, 8, "2"), "2");
});

test("a program that hangs is named while it runs, with what it said so far", async () => {
  const folder = mkdtempSync(join(tmpdir(), "rust-tests-"));
  const letGo = join(folder, "go");
  // It hangs until it has been named, so no clock decides this.
  const hangs = node(`console.log("stuck here"); const { existsSync } = require("node:fs");
    setInterval(() => { if (existsSync(${JSON.stringify(letGo)})) process.exit(0); }, 10)`);
  const quick = node("0");
  let quickDone = false;
  let named;
  try {
    await runAll([hangs, quick], 2, (command) => { if (command === quick) quickDone = true; }, {
      slowAfter: 20,
      slow: (running) => {
        if (!quickDone || !running[0]?.[1].includes("stuck here") || existsSync(letGo)) return;
        named = running;
        writeFileSync(letGo, "");
      },
    });
  } finally {
    rmSync(folder, { recursive: true });
  }
  assert.deepEqual(named, [[hangs, "stuck here\n"]]);
});

test("a stuck test is named by what Rust's test runner says of it", () => {
  const output = "running 2 tests\ntest quick ... ok\ntest rooms::tests::waits has been running for over 60 seconds\n";
  assert.equal(stillRunning([[["cargo", "test", "--workspace", "--lib"], output], [["cargo", "test", "--workspace", "--test", "auth"], ""]]),
    "still running: --lib (rooms::tests::waits)\nstill running: --test auth");
});

test("something thrown while tests run ends it, with nothing left ticking", async () => {
  let ticks = 0;
  const oops = () => { throw new Error("oops"); };
  await assert.rejects(runAll([node("0")], 1, oops, { slowAfter: 5, slow: () => { ticks += 1; } }), /oops/);
  const then = ticks;
  await new Promise((resolve) => { setTimeout(resolve, 50); });
  assert.equal(ticks, then);
});

test("a program gets the settings it's run with", async () => {
  let said;
  await runAll([node("console.log(process.env.RUST_TEST_THREADS)")], 1, (_, ok, output) => { said = output; },
    { env: { ...process.env, RUST_TEST_THREADS: "3" } });
  assert.equal(said.trim(), "3");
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

// The script itself, with a stand-in for cargo first on its PATH.
function withCargo(body) {
  const folder = mkdtempSync(join(tmpdir(), "rust-tests-"));
  try {
    if (body) {
      writeFileSync(join(folder, "cargo"), `#!${process.execPath}\n${body}`);
      chmodSync(join(folder, "cargo"), 0o755);
    }
    return spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), "rust-tests.mjs")], {
      encoding: "utf8", env: { PATH: folder }, maxBuffer: 64 * 1024 * 1024,
    });
  } finally {
    rmSync(folder, { recursive: true });
  }
}

test("with no cargo, it fails and says so", () => {
  const { status, stderr } = withCargo(null);
  assert.equal(status, 1);
  assert.match(stderr, /cargo/);
});

test("a build that fails stops it before any test runs", () => {
  const { status, stdout } = withCargo("process.exit(101)");
  assert.equal(status, 1);
  assert.doesNotMatch(stdout, /passed/);
});

test("a long failure reaches a pipe whole, and the script fails", () => {
  const { status, stdout, stderr } = withCargo(`
    const args = process.argv.slice(2);
    if (args[0] === "metadata") console.log(JSON.stringify({ workspace_members: [], packages: [] }));
    else if (args.includes("--lib")) {
      console.log("threads " + process.env.RUST_TEST_THREADS);
      console.log("x".repeat(2_000_000) + "THE END");
      process.exitCode = 101;
    }
  `);
  assert.equal(status, 1);
  assert.match(stdout, /THE END/);
  // The script itself shares the processors out: without it, tests that
  // measure real time failed at random.
  const processors = availableParallelism();
  assert.match(stdout, new RegExp(`^threads ${threadsFor(processors, jobsFor(processors))}$`, "m"));
  assert.match(stderr, /1 of 3 test runs failed/);
});
