// The nightly run's Mac jobs tried again when GitHub had no Mac for them
// (scripts/nightly-again.mjs): which jobs count as never started, that a real
// failure or a run somebody cancelled is left alone, and that it goes on until
// they've run and no longer. GitHub and the clock are stand-ins; the job
// records are what GitHub answered for run 52999958250 (2026-12-31).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { again, neverStarted, newestOf, onGitHub, standing } from "./nightly-again.mjs";

const job = (name, conclusion, { runner_id = 1000029522, steps = 5 } = {}) => ({ name, conclusion, runner_id, steps: Array.from({ length: steps }, (_, at) => ({ number: at + 1 })) });
const MAC = "share-window / the share extension builds for the iPhone";
const missed = (name = MAC) => job(name, "cancelled", { runner_id: 0, steps: 0 });
const ok = job("upstream", "success");
const skipped = job("report", "skipped", { runner_id: null, steps: 0 });

const MINUTE = 60_000;
const MADE = Date.parse("2026-12-31T16:30:28Z");

/**
 * A stand-in for GitHub: `attempts` are each attempt's jobs, the first one
 * finished 50 minutes after the run was made, and each later one `takes`
 * minutes from when it's asked for. `lag` is how many looks after that still
 * see the attempt before; `broken` names calls that fail once each.
 */
function github(attempts, { conclusion = "failure", takes = 20, lag = 0, newest = () => 7, broken = [] } = {}) {
  let clock = MADE + 50 * MINUTE;
  let attempt = 1;
  let readyAt = clock;
  let stale = 0;
  const asked = [];
  const said = [];
  const breaks = (call) => {
    const at = broken.indexOf(call);
    if (at < 0) return;
    broken.splice(at, 1);
    throw new Error(`gh: Server Error (HTTP 502) for ${call}`);
  };
  const gh = {
    run: () => {
      breaks("run");
      const run = { id: 7, created_at: new Date(MADE).toISOString(), head_branch: "main", workflow_id: 3 };
      if (stale > 0) {
        stale -= 1;
        return { ...run, run_attempt: attempt - 1, status: "completed", conclusion: "failure" };
      }
      const done = clock >= readyAt;
      return { ...run, run_attempt: attempt, status: done ? "completed" : "in_progress", conclusion: done ? conclusion : null };
    },
    jobs: (_id, of) => (breaks("jobs"), attempts[Math.min(of, attempts.length) - 1]),
    newest: () => (breaks("newest"), newest(clock)),
    again: () => {
      breaks("again");
      assert(clock >= readyAt, "GitHub refuses while the run is still going");
      asked.push((clock - MADE) / MINUTE);
      attempt += 1;
      readyAt = clock + takes * MINUTE;
      stale = lag;
    },
  };
  const run = () => again(7, { gh, now: () => clock, sleep: async (ms) => { clock += ms; }, say: (line) => said.push(line) });
  return { run, asked, said, minutes: () => (clock - MADE) / MINUTE };
}

test("a job never started when it's cancelled with no machine and no steps, and only then", () => {
  assert.equal(neverStarted(missed()), true);
  // Cut off at its time limit, or cancelled while running: it had a machine.
  assert.equal(neverStarted(job("browser tests", "cancelled", { steps: 12 })), false);
  assert.equal(neverStarted(job("the iPhone app", "failure")), false);
  assert.equal(neverStarted(skipped), false);
  // Refused before it started (a broken workflow file): that's ours to fix.
  assert.equal(neverStarted(job("the iPhone app", "failure", { runner_id: 0, steps: 0 })), false);
});

test("one job that started and didn't pass makes the run a failed one, whatever else was missed", () => {
  const run = { conclusion: "failure" };
  assert.deepEqual(standing(run, [ok, missed(), skipped]), { state: "missed", names: [MAC] });
  assert.deepEqual(standing(run, [missed(), job("packages (windows-latest)", "failure")]), { state: "failed", names: ["packages (windows-latest)"] });
  assert.deepEqual(standing(run, [missed(), job("webkit 1/4", "cancelled", { steps: 12 })]), { state: "failed", names: ["webkit 1/4"] });
  assert.equal(standing(run, [missed(), job("webkit 1/4", "timed_out")]).state, "failed");
  assert.equal(standing({ conclusion: "success" }, [ok, skipped]).state, "done");
  assert.equal(standing({ conclusion: "cancelled" }, [ok, missed()]).state, "stopped");
});

test("it tries at once, then 20 minutes after each try that missed, until every job has run", async () => {
  const night = github([[ok, missed(), missed("iphone")], [ok, missed()], [ok, missed()], [ok, job(MAC, "success")]]);
  assert.equal(await night.run(), "done");
  // Each try takes 20 minutes to be dropped, and then the wait.
  assert.deepEqual(night.asked, [50, 90, 130]);
  assert.match(night.said[0], new RegExp(`no machine for ${MAC}; iphone`));
});

test("a real failure is never tried again: not the first night's, and not one a second try finds", async () => {
  const failed = job("the iPhone app in the simulator", "failure");
  const first = github([[missed(), failed]]);
  assert.equal(await first.run(), "failed");
  assert.deepEqual(first.asked, []);
  const second = github([[ok, missed()], [ok, failed]]);
  assert.equal(await second.run(), "failed");
  assert.equal(second.asked.length, 1);
  assert.match(second.said.at(-1), /the iPhone app in the simulator/);
});

test("a run somebody cancelled stays cancelled", async () => {
  const night = github([[ok, missed()]], { conclusion: "cancelled" });
  assert.equal(await night.run(), "stopped");
  assert.deepEqual(night.asked, []);
});

test("with no Mac all day it stops 6 hours after the run was made, inside the job's own limit", async () => {
  const day = github([[ok, missed()]]);
  assert.equal(await day.run(), "out of time");
  assert(day.asked.length >= 6, `${day.asked.length} tries`);
  assert(day.minutes() <= 360, `${day.minutes()} minutes`);
  assert.match(day.said.at(-1), /^::warning::/);
  // A last try that outlasts the 6 hours isn't waited for either.
  const slow = github([[ok, missed()]], { takes: 400 });
  assert.equal(await slow.run(), "out of time");
  assert(slow.minutes() <= 361, `${slow.minutes()} minutes`);
});

test("it stops for a newer nightly run, one that came while it waited too", async () => {
  const already = github([[ok, missed()]], { newest: () => 8 });
  assert.equal(await already.run(), "newer");
  assert.deepEqual(already.asked, []);
  const later = github([[ok, missed()]], { newest: (clock) => (clock > MADE + 80 * MINUTE ? 8 : 7) });
  assert.equal(await later.run(), "newer");
  assert.equal(later.asked.length, 1);
});

test("a newer run somebody cancelled isn't one to leave the jobs to", () => {
  const cancelled = { id: 9, conclusion: "cancelled" };
  const run = { id: 7, conclusion: "failure" };
  assert.equal(newestOf([cancelled, { id: 8, conclusion: "startup_failure" }, run], run), 7);
  // One still going counts: it's checking newer code.
  assert.equal(newestOf([cancelled, { id: 8, conclusion: null }, run], run), 8);
  // The run itself, started again and cancelled meanwhile, isn't passed over for an older one.
  assert.equal(newestOf([{ id: 7, conclusion: "cancelled" }, { id: 6, conclusion: "failure" }], run), 7);
});

test("GitHub is asked for one attempt's jobs, every page, and for enough runs to look past a cancelled one", () => {
  const asked = [];
  const gh = onGitHub((...args) => {
    asked.push(args.at(-1));
    return args.includes("--slurp") ? [{ jobs: [ok] }, { jobs: [missed()] }] : { workflow_runs: [{ id: 9, conclusion: "cancelled" }, { id: 7, conclusion: "failure" }] };
  });
  assert.deepEqual(gh.jobs(7, 4), [ok, missed()]);
  assert.match(asked[0], /\/runs\/7\/attempts\/4\/jobs\?/);
  assert.equal(gh.newest({ id: 7, workflow_id: 3, head_branch: "main" }), 7);
  assert.match(asked[1], /\/workflows\/3\/runs\?branch=main&per_page=20$/);
});

test("a run cancelled before it had any jobs is left alone, not an error", async () => {
  const night = github([[]], { conclusion: "cancelled" });
  assert.equal(await night.run(), "stopped");
  assert.deepEqual(night.asked, []);
});

test("job results that come late are waited for, for as long as there is time", async () => {
  let clock = MADE;
  const late = (minutes) => ({
    run: () => ({ id: 7, created_at: new Date(MADE).toISOString(), run_attempt: 1, status: "completed", conclusion: "failure" }),
    jobs: () => (clock >= MADE + minutes * MINUTE ? [ok] : [ok, job(MAC, null, { runner_id: 0, steps: 0 })]),
  });
  const look = (gh) => again(7, { gh, now: () => clock, sleep: async (ms) => { clock += ms; }, say: () => {} });
  assert.equal(await look(late(30)), "done");
  clock = MADE;
  assert.equal(await look(late(Infinity)), "out of time");
  assert.equal(clock, MADE + 360 * MINUTE);
});

test("a finished run whose jobs have no result yet is asked again, not judged", async () => {
  for (const early of [[], [ok, job(MAC, null, { runner_id: 0, steps: 0 })]]) {
    const answers = [early, [ok, missed()], [ok]];
    let attempt = 1;
    const gh = {
      run: () => ({ id: 7, created_at: new Date(MADE).toISOString(), run_attempt: attempt, status: "completed", conclusion: "failure" }),
      jobs: () => answers.shift(),
      newest: () => 7,
      again: () => { attempt += 1; },
    };
    assert.equal(await again(7, { gh, now: () => MADE, sleep: async () => {}, say: () => {} }), "done");
    assert.equal(attempt, 2);
  }
});

test("the jobs it judges are asked for by the attempt's number", async () => {
  const asked = [];
  const gh = {
    run: () => ({ id: 7, created_at: new Date(MADE).toISOString(), run_attempt: 4, status: "completed", conclusion: "failure" }),
    jobs: (...args) => (asked.push(args), [ok]),
  };
  assert.equal(await again(7, { gh, now: () => MADE, sleep: async () => {}, say: () => {} }), "done");
  assert.deepEqual(asked, [[7, 4]]);
});

test("an answer about the attempt before isn't taken for the new one's", async () => {
  const night = github([[ok, missed()], [ok, job(MAC, "success")]], { lag: 3 });
  assert.equal(await night.run(), "done");
  assert.equal(night.asked.length, 1);
});

test("GitHub's API failing once is asked again, and failing for good is an error", async () => {
  const night = github([[ok, missed()], [ok, job(MAC, "success")]], { broken: ["run", "jobs", "newest", "again"] });
  assert.equal(await night.run(), "done");
  assert.equal(night.asked.length, 1);
  await assert.rejects(github([[ok, missed()]], { broken: Array(5).fill("again") }).run(), /HTTP 502/);
});

test("asking that failed but worked, or somebody pressing the button first, isn't asked twice", async () => {
  // The API answers 502, and the run is on its next attempt all the same.
  const attempts = [[ok, missed()], [ok, job(MAC, "success")]];
  let attempt = 1;
  let asks = 0;
  const gh = {
    run: () => ({ id: 7, created_at: new Date(MADE).toISOString(), head_branch: "main", workflow_id: 3, run_attempt: attempt, status: "completed", conclusion: "failure" }),
    jobs: (_id, of) => attempts[of - 1],
    newest: () => 7,
    again: () => {
      asks += 1;
      attempt += 1;
      throw new Error("gh: Server Error (HTTP 502)");
    },
  };
  assert.equal(await again(7, { gh, now: () => MADE, sleep: async () => {}, say: () => {} }), "done");
  assert.equal(asks, 1);
});

// A workflow started by another is matched by that one's `name:`. Rename the
// nightly run and this one just never starts, with nothing to say so.
test("the workflow waits for the nightly run by its name, on main only, and can run jobs again", () => {
  const read = (name) => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8");
  const workflow = read("nightly-again.yml");
  const name = /^name: (.+)$/m.exec(read("nightly.yml"))[1];
  assert.match(workflow, new RegExp(`^ {4}workflows: \\[${name}\\]$`, "m"));
  assert.match(workflow, /^ {2}actions: write$/m);
  assert.match(workflow, /workflow_run\.conclusion == 'failure' && github\.event\.workflow_run\.head_branch == 'main'/);
  // GitHub's own limit for a job is 6 hours; the script's 6 start earlier.
  assert.match(workflow, /^ {4}timeout-minutes: 360$/m);
});
