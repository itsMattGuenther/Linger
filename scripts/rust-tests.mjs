// The workspace's Rust tests, several test programs at once. `cargo test
// --workspace` runs its 50-odd test programs one after another, and most of
// them wait more than they compute: on a 32-core desktop that took 134
// seconds with everything built, and 29 with eight at a time.
//
// Cargo still builds and runs each program, so each gets the settings
// `cargo test` gives it (TS_RS_EXPORT_DIR in .cargo/config.toml, for one).
// Always with --workspace: with -p, cargo can pick other features for the
// shared crates and build them again.
//
// Usage: node scripts/rust-tests.mjs
//   LINGER_TEST_JOBS=1 runs one program at a time, to see whether a test only
//   fails when the machine is busy.
import { spawn, spawnSync } from "node:child_process";
import { availableParallelism } from "node:os";
import { pathToFileURL } from "node:url";

/** One set of `cargo test` arguments for each run, together covering what
 * `cargo test --workspace` covers. The libraries go in one run, as do the
 * binaries and the examples in docs; each file in tests/ gets its own. */
export function runsFor(metadata) {
  const names = new Set();
  for (const pkg of metadata.packages) {
    if (!metadata.workspace_members.includes(pkg.id)) continue;
    for (const target of pkg.targets) {
      if (!target.test) continue;
      if (target.kind.includes("test")) names.add(target.name);
      // Cargo tests an example or a benchmark only when its Cargo.toml asks.
      // None does; one that starts to must not be left out without a word.
      else if (target.kind.some((kind) => kind === "example" || kind === "bench")) {
        throw new Error(`${target.name}: rust-tests.mjs doesn't run a tested ${target.kind.join(", ")} yet`);
      }
    }
  }
  return [["--lib"], ["--bins"], ["--doc"], ...[...names].sort().map((name) => ["--test", name])];
}

/** How many programs at once: a quarter of the processors, since each program
 * also runs its own tests side by side, and no more than eight, the most
 * that was measured. */
export function jobsFor(processors, asked) {
  if (asked !== undefined && asked !== "") {
    if (!/^[1-9]\d*$/.test(asked)) throw new Error(`LINGER_TEST_JOBS is a number from 1 up, not "${asked}"`);
    return Number(asked);
  }
  return Math.min(8, Math.max(1, Math.floor(processors / 4)));
}

/** How many tests each program runs at once: its share of the processors, so
 * all of them together run no more at a time than `cargo test` does alone.
 * Some tests measure real time, and one of push.rs's failed at random with
 * twice as many. RUST_TEST_THREADS, already set, wins. */
export function threadsFor(processors, jobs, asked) {
  return asked || String(Math.max(1, Math.floor(processors / jobs)));
}

/** Runs every command, `jobs` at a time, and gives each one's output to
 * `done` whole, so two programs' lines never mix. A failure doesn't stop the
 * rest. `slow` gets the commands still running and what each has said so far,
 * every `slowAfter`, so a test that hangs has a name. Resolves to the commands
 * that failed. */
export async function runAll(commands, jobs, done, { env = process.env, slow = () => {}, slowAfter = 60_000 } = {}) {
  const waiting = [...commands];
  const failed = [];
  const running = new Map();
  const said = (chunks) => Buffer.concat(chunks).toString();
  const clock = setInterval(() => slow([...running].map(([command, chunks]) => [command, said(chunks)])), slowAfter);
  clock.unref(); // Only the programs keep the script running, never the clock.
  const worker = async () => {
    for (let command = waiting.shift(); command; command = waiting.shift()) {
      const chunks = [];
      running.set(command, chunks);
      const ok = await runOne(command, env, chunks);
      running.delete(command);
      if (!ok) failed.push(command);
      done(command, ok, said(chunks));
    }
  };
  await Promise.all(Array.from({ length: jobs }, worker));
  clearInterval(clock);
  return failed;
}

// Never rejects: a program that can't be started is one that failed, however
// Node says so, and the rest still run.
function runOne([program, ...args], env, chunks) {
  return new Promise((resolve) => {
    const child = spawn(program, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    child.on("error", (error) => {
      chunks.push(Buffer.from(String(error)));
      resolve(false);
    });
    child.on("close", (code) => resolve(code === 0));
  }).catch((error) => {
    chunks.push(Buffer.from(String(error)));
    return false;
  });
}

/** What to say of the programs still running: each one's arguments, and the
 * last thing it said. With a stuck test, that's Rust's test runner naming it. */
export function stillRunning(running) {
  return running
    .map(([command, output]) => `still running: ${command.slice(3).join(" ")}: ${output.trimEnd().split("\n").at(-1) || "nothing said yet"}`)
    .join("\n");
}

/** A cargo step that has to work before any test runs. */
function cargo(args, options) {
  const run = spawnSync("cargo", args, options);
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error(`cargo ${args.join(" ")} ended with ${run.signal ?? run.status}`);
  return run.stdout;
}

// Failing sets the exit code and returns: process.exit() can drop output
// that's still on its way down a pipe.
async function main() {
  const processors = availableParallelism();
  const jobs = jobsFor(processors, process.env.LINGER_TEST_JOBS);
  const env = { ...process.env, RUST_TEST_THREADS: threadsFor(processors, jobs, process.env.RUST_TEST_THREADS) };
  // Everything is built first, by one cargo with every processor, so the
  // runs below only find it built.
  cargo(["test", "--workspace", "--no-run", "--quiet"], { stdio: "inherit" });
  const listed = cargo(["metadata", "--no-deps", "--format-version", "1"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  });

  const commands = runsFor(JSON.parse(listed)).map((args) => ["cargo", "test", "--workspace", ...args]);
  let passed = 0;
  const done = (command, ok, output) => {
    for (const [, count] of output.matchAll(/^test result: .*? (\d+) passed;/gm)) passed += Number(count);
    if (!ok) console.log(`\n${command.join(" ")}\n${output}`);
  };
  const slow = (running) => console.log(stillRunning(running));
  const failed = await runAll(commands, jobs, done, { env, slow });
  if (failed.length > 0) {
    console.error(`${failed.length} of ${commands.length} test runs failed (output above):`);
    for (const command of failed) console.error(`  ${command.join(" ")}`);
    process.exitCode = 1;
    return;
  }
  console.log(`${passed} tests passed, in ${commands.length} runs, ${jobs} at a time`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main().catch((error) => {
    console.error(`rust-tests: ${error.message}`);
    process.exitCode = 1;
  });
}
