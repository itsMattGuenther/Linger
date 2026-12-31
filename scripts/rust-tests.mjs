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

/** Runs every command, `jobs` at a time, and gives each one's output to
 * `done` whole, so two programs' lines never mix. A failure doesn't stop the
 * rest. Resolves to the commands that failed. */
export async function runAll(commands, jobs, done) {
  const waiting = [...commands];
  const failed = [];
  const worker = async () => {
    for (let command = waiting.shift(); command; command = waiting.shift()) {
      const { ok, output } = await runOne(command);
      if (!ok) failed.push(command);
      done(command, ok, output);
    }
  };
  await Promise.all(Array.from({ length: jobs }, worker));
  return failed;
}

function runOne([program, ...args]) {
  return new Promise((resolve) => {
    const child = spawn(program, args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks = [];
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    child.on("error", (error) => resolve({ ok: false, output: String(error) }));
    child.on("close", (code) => resolve({ ok: code === 0, output: Buffer.concat(chunks).toString() }));
  });
}

async function main() {
  const jobs = jobsFor(availableParallelism(), process.env.LINGER_TEST_JOBS);
  // Everything is built first, by one cargo with every processor, so the
  // runs below only find it built.
  const built = spawnSync("cargo", ["test", "--workspace", "--no-run", "--quiet"], { stdio: "inherit" });
  if (built.status !== 0) process.exit(1);
  const listed = spawnSync("cargo", ["metadata", "--no-deps", "--format-version", "1"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  });
  if (listed.status !== 0) process.exit(1);

  const commands = runsFor(JSON.parse(listed.stdout)).map((args) => ["cargo", "test", "--workspace", ...args]);
  let passed = 0;
  const failed = await runAll(commands, jobs, (command, ok, output) => {
    for (const [, count] of output.matchAll(/^test result: .*? (\d+) passed;/gm)) passed += Number(count);
    if (!ok) console.log(`\n${command.join(" ")}\n${output}`);
  });
  if (failed.length > 0) {
    console.error(`${failed.length} of ${commands.length} test runs failed (output above):`);
    for (const command of failed) console.error(`  ${command.join(" ")}`);
    process.exit(1);
  }
  console.log(`${passed} tests passed, in ${commands.length} runs, ${jobs} at a time`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
