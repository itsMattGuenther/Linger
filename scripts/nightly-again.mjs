// Runs the nightly run's Mac jobs again when GitHub never had a Mac for them.
// GitHub drops a job it finds no machine for after 15 to 25 minutes, and the
// whole run goes red with nothing wrong in Linger: every night from
// 2026-12-21 to 12-31, when 33 of the 77 Mac jobs never started. Asked again
// later, they mostly get one.
//
// Only jobs that never started are tried again. When any job started and
// failed, the run is left as it is: a second try that happened to pass would
// hide a test that fails at random (L-31). The nightly issue is open by then,
// except when a job outside ci.yml and the repeated browser tests was cut off
// at its time limit, which nightly.yml can't tell from one that never got a machine: this
// script's log names it.
//
// It tries at once, then 20 minutes after each try that still missed one, and
// stops 6 hours after the nightly run was made, or when a newer nightly run
// is there: that one checks newer code, unless it was cancelled or never got
// going.
//
// Usage: node scripts/nightly-again.mjs <run id>   (needs `gh`)
//   GH_TOKEN, GH_REPO: as gh reads them; the token needs `actions: write`.
// .github/workflows/nightly-again.yml runs it after a nightly run that failed.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MINUTE = 60_000;
const BETWEEN_LOOKS = MINUTE;
const BETWEEN_TRIES = 20 * MINUTE;
/** From when the nightly run was made. The workflow's own limit is GitHub's longest, 6 hours, and it starts later. */
const GIVE_UP_AFTER = 6 * 60 * MINUTE;
/** GitHub's API answers with a 502 now and then: this many in a row, a minute apart, is a real failure. */
const API_TRIES = 5;

const api = (...args) => JSON.parse(execFileSync("gh", ["api", ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }) || "null");
const actions = "repos/{owner}/{repo}/actions";
/** The calls to GitHub, on the function that makes one: a test hands its own. */
export const onGitHub = (api) => ({
  run: (id) => api(`${actions}/runs/${id}`),
  /** Every job of one attempt, by its number, so an answer about the one before can't pass for it. A job not run again is listed with the result it had. */
  jobs: (id, attempt) => api("--paginate", "--slurp", `${actions}/runs/${id}/attempts/${attempt}/jobs?per_page=100`).flatMap((page) => page.jobs),
  newest: (run) => newestOf(api(`${actions}/workflows/${run.workflow_id}/runs?branch=${encodeURIComponent(run.head_branch)}&per_page=20`).workflow_runs, run),
  again: (id) => api("-X", "POST", `${actions}/runs/${id}/rerun-failed-jobs`),
});
const github = onGitHub(api);

/**
 * The newest run, from GitHub's list, newest first. A newer one that was
 * cancelled or never got going checked nothing, so nothing is left to it; the
 * run looked after always counts, whatever became of it.
 */
export const newestOf = (runs, run) => runs.find((one) => one.id === run.id || !["cancelled", "startup_failure"].includes(one.conclusion))?.id;

/** Whether GitHub gave up finding a machine for a job: it calls that cancelled, with no runner and no steps. */
export const neverStarted = (job) => job.conclusion === "cancelled" && !job.runner_id && job.steps.length === 0;

/**
 * How a finished run stands: "done" (nothing to do), "stopped" (somebody
 * cancelled it, which leaves its waiting jobs looking never started too),
 * "failed" (a job started and didn't pass), or "missed" (all that's wrong is
 * jobs that never started). `names` are the jobs it's about.
 */
export function standing(run, jobs) {
  const names = (list) => list.map((job) => job.name);
  if (run.conclusion === "cancelled") return { state: "stopped", names: [] };
  const wrong = jobs.filter((job) => job.conclusion !== "success" && job.conclusion !== "skipped");
  const failed = wrong.filter((job) => !neverStarted(job));
  if (failed.length) return { state: "failed", names: names(failed) };
  return wrong.length ? { state: "missed", names: names(wrong) } : { state: "done", names: [] };
}

/** Tries a run's missed jobs until none is left or it's time to stop; answers with how it ended. */
export async function again(id, { gh = github, now = Date.now, sleep = (ms) => new Promise((done) => setTimeout(done, ms)), say = console.log } = {}) {
  const read = async (ask) => {
    for (let tries = 1; ; tries += 1) {
      try {
        return ask();
      } catch (error) {
        if (tries === API_TRIES) throw error;
        await sleep(BETWEEN_LOOKS);
      }
    }
  };

  let judged = 0;
  for (let tries = 0; ; tries += 1) {
    // The next attempt, once it's finished. By its number: just after asking
    // for one, GitHub can still answer with the attempt before, finished. And
    // with every job's result, which can come later than the run's own: a job
    // with none yet would read as failed, and an empty list as all passed. A
    // cancelled run may have no jobs at all, and is left alone whatever they say.
    let run;
    let jobs = [];
    const finished = async () => {
      run = await read(() => gh.run(id));
      if (run.status !== "completed" || run.run_attempt <= judged) return false;
      if (run.conclusion === "cancelled") return true;
      jobs = await read(() => gh.jobs(id, run.run_attempt));
      return jobs.length > 0 && jobs.every((job) => job.conclusion);
    };
    while (!(await finished())) {
      if (now() >= Date.parse(run.created_at) + GIVE_UP_AFTER) {
        say(`::warning::Out of time, with attempt ${run.run_attempt} not finished.`);
        return "out of time";
      }
      await sleep(BETWEEN_LOOKS);
    }
    const stopAt = Date.parse(run.created_at) + GIVE_UP_AFTER;
    judged = run.run_attempt;

    const { state, names } = standing(run, jobs);
    if (state !== "missed") {
      say({ done: `Attempt ${judged}: every job passed.`, stopped: `Attempt ${judged} was cancelled: left as it is.`, failed: `Attempt ${judged}: left as it is, since these started and didn't pass: ${names.join("; ")}` }[state]);
      return state;
    }
    say(`Attempt ${judged}: GitHub had no machine for ${names.join("; ")}`);

    const wait = tries === 0 ? 0 : BETWEEN_TRIES;
    if (now() + wait >= stopAt) {
      say(`::warning::Out of time: GitHub never had a machine for ${names.join("; ")}`);
      return "out of time";
    }
    if (wait) await sleep(wait);
    if ((await read(() => gh.newest(run))) !== run.id) {
      say("A newer nightly run is there: left to that one.");
      return "newer";
    }
    // Asking can fail and still have worked, and somebody can press the button
    // meanwhile, so each time it looks first whether the run is on already.
    await read(() => {
      const at = gh.run(id);
      if (at.status === "completed" && at.run_attempt === judged) gh.again(id);
    });
    say("Trying again.");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const id = process.argv[2];
  if (!/^\d+$/.test(id ?? "")) {
    console.error("usage: node scripts/nightly-again.mjs <run id>");
    process.exit(2);
  }
  await again(Number(id));
}
