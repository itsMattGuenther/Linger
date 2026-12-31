# Handbook

How a change here gets checked, committed, proposed and merged, and how to
tell people about it. [`AGENTS.md`](../AGENTS.md) is the part every session
reads: the hard rules, what to read first, how to write the code, and when to
stop and ask. This is the rest, read when you reach it. Where the two seem to
disagree, `AGENTS.md` wins.

---

## Build and check

`scripts/check.sh` runs what CI runs for your branch's changes, sorted the way
CI sorts them (`scripts/ci-scope.mjs`). The rules lint and version check always
run; a server change adds fmt, clippy, the workspace tests and bindings drift; a
client change adds the typecheck, unit tests, **the browser tests** in
Chromium and, where Docker works, WebKit (`scripts/webkit.sh`), with any the
branch added or edited run ten times over, and the build's CSP check; a shell
change adds the desktop-shell pass; `deploy/` adds the update script's test. A
docs-only change takes under a second. `--all` runs everything. Green here should mean green there, and
`docs/testing-strategy.md` has what runs where and which test a change needs.

**Only the checks a change can reach run on its pull request** (#914):
`scripts/ci-scope.mjs` reads which app builds each file from the code itself,
and the nightly run on `main` runs everything. `docs/testing-strategy.md` has
which runs start for what.

The pieces:

```bash
cargo test --workspace          # core + server; also regenerates TS bindings
node scripts/rust-tests.mjs     # the same tests, several programs at once, as check.sh runs them
cargo fmt --all && cargo clippy --workspace --all-targets -- -D warnings
cd client && pnpm check         # typecheck frontend
cd push-relay && pnpm check && pnpm test   # the push relay (push-relay/README.md)
cd client && pnpm tauri dev     # needs the GUI system deps in docs/development.md
cd client/src-tauri && cargo clippy --all-targets -- -D warnings && cargo test
scripts/minio-test.sh           # the S3 backend, against a throwaway MinIO
```

Things that trip people up, whatever machine or agent you're on:

- **`check.sh` never installs packages.** After a pull or a branch switch
  that changes `client/pnpm-lock.yaml`, run `pnpm install` in `client`:
  `check.sh` stops until you do, rather than testing the old packages (#852).
- **`pnpm` is a corepack shim and only behaves inside the repo**, where
  `client/package.json` pins the version. Run it from `$HOME` and corepack may
  fetch a newer pnpm your system corepack can't execute.
- **`pkill -f "tauri dev"` kills your own shell** — the pattern matches your own
  command line. Kill by exact PID, or `pkill -x linger-client`.
- **On Linux, Playwright's WebKit only starts on Debian and Ubuntu.** On
  others (Arch, Omarchy, Fedora) `scripts/webkit.sh` runs it in Playwright's
  Ubuntu image, which needs Docker; `check.sh` uses it whenever Docker works.
  The browser tests run on UTC there, as in CI.
- **`client/src-tauri` is outside the workspace**, so `cargo fmt`/`clippy`/`test`
  at the root never touch it. It needs its own pass; CI runs one, and
  `scripts/check.sh` runs it when the GUI deps are installed.
- **If your toolchain has no `rustfmt` or `clippy`**, install a rustup toolchain
  into a scratch directory rather than system-wide, and let CI be the authority.
- **The version number lives in four files** — `client/package.json`,
  `client/src-tauri/Cargo.toml`, `client/src-tauri/tauri.conf.json` and the root
  `Cargo.toml` (the server, and so the published image). Bump all four together
  or `scripts/version-check.sh` (in `check.sh` and in CI) fails. A release built
  under the wrong number installs nothing and reports success.
- **`crates/linger-server/tests/s3.rs` skips itself** unless
  `LINGER_TEST_S3_ENDPOINT` points at an S3 API, so `cargo test --workspace`
  proves nothing about the S3 backend. `scripts/minio-test.sh` starts a
  throwaway MinIO and runs it for real; CI has its own job that does the same.

TypeScript bindings are generated into `client/src/generated/` by `cargo test -p
linger-core` (`TS_RS_EXPORT_DIR` is set in `.cargo/config.toml`) and are
committed; CI fails if they drift.

Machine-specific setup notes (which deps you installed, where your shims live)
belong in your own agent's home-directory config (`~/.claude/CLAUDE.md`,
`~/.qwen/QWEN.md`, or wherever your tool keeps it), never in this repo — these
files are shared by everyone working on it.

---

## Commits and branches

- Conventional-ish: `feat(gateway): resume with sequence replay`
- One logical change per commit. Docs updated in the same commit as the behavior change.
- Branches are `feat/<issue>-short-slug` (or `docs/…`, `fix/…`, `test/…`).
  Assigning yourself the issue is how it's claimed (*Pull requests and issues*).
- **A `docs/…` branch carries docs only.** Greptile skips it (a filter in its
  dashboard, since each review costs a credit), so a script, a test or a code
  comment goes on a `fix/…`, `feat/…` or `test/…` branch, where it gets
  reviewed. When a docs change still deserves a look, such as a new rule,
  comment `@greptileai` on its pull request.
- GitHub deletes a pull request's branch when it merges. Your local copy stays
  until `scripts/tidy-branches.sh` deletes it, with its worktree, once GitHub
  says it merged at that commit. Anything that isn't in main stays and is
  listed with why. Run it after a merge; `--dry-run` shows what would go.

## Pull requests and issues

- **Before starting an issue**, check its linked pull requests and who is
  assigned, so a proposed fix isn't duplicated. If somebody else is assigned,
  ask on the issue before starting. Then claim it, so everybody can see it's
  taken before a pull request exists: `gh issue edit <number> --add-assignee
  @me`. GitHub lets only people with access to the repository assign anyone,
  so if it refuses, comment on the issue that you're working on it and Matt
  assigns you. A branch on a fork doesn't count: nobody else can see it.
- **Don't open new issues while you work on one**, unless the person you
  work for asks. A nearby bug, a gap a review showed, a check worth adding,
  a test that failed at random: each goes under **Found along the way** in
  the pull request, and Matt sorts that list after it merges (#933).
- **One job per issue**: one piece of work that one pull request, or one
  decision, finishes. Checkboxes in an issue are its finish line ("Done
  when"), never a list of separate jobs. Jobs that belong together are
  sub-issues of a parent labelled `tracking`, which isn't one to pick up
  (#779).
- **Link every issue a PR resolves** with a `Fixes #<number>` or
  `Closes #<number>` line in its description, from the moment it opens (a
  bare mention or a commit message doesn't link), and check it took:
  `gh pr view <number> --json closingIssuesReferences`. Linked issues close
  on merge, so finish their acceptance checks before merging.
- **Open a pull request as a draft** (`gh pr create --draft`), and mark it
  ready (`gh pr ready`) once the work is done and `ci` is green (about 10
  minutes). The iPhone and Mac app runs on GitHub's Mac start only when it's
  marked ready, aren't part of `all green`, and still have to pass before it
  merges, so wait for them: a Mac job skipped while it was a draft isn't one
  that doesn't apply. Push your fixes together: after it's ready,
  every push runs them again (#933). Which iPhone runs a pull request gets
  is in `docs/testing-strategy.md` (#955, #971).
- **Before opening a pull request, run `node scripts/pr-questions.mjs`** and
  answer the questions it prints for your change: the kinds of mistake
  reviews have caught, for the parts of the project your branch changed. Say
  what you checked in the pull request's Tests section, in a line or two.
- **A fresh review runs by itself before a pull request is marked ready,
  and before it merges** (#917): whoever writes a change also writes its
  tests and answers those questions, so all three share the same blind
  spots. Opening a draft isn't reviewed (#981): a draft is cheap, and the
  review waits until the change is done. In Claude Code, a hook in
  `.claude/settings.json` runs `scripts/review-gate.mjs` before `gh pr ready`
  and `gh pr merge`: `/code-review` (high) in a separate Claude process, on
  the pull request's commits, given the questions for them. It takes a few
  minutes, and each commit is reviewed once. With findings, the command
  stops: fix what's real and run it again. A new commit is reviewed for what
  it adds, so fix with a new commit (a rebase, an amend or taking in main
  makes it review the whole change). The same commit passes the second time,
  so a finding you judge wrong doesn't hold you up: say why in the pull
  request, and say in its Tests section what the review found and what you
  did. Docs-only changes aren't reviewed.
  Name the pull request in a merge (`gh pr merge <number>`), push before a
  merge, never in the same command, and don't use `--auto`: otherwise it
  could merge a commit the review never saw, so the gate stops it. It reads
  commands roughly and isn't a sandbox. It never follows text into another
  shell, so when the command is handed to something it doesn't read
  (`timeout`, `xargs`, a shell's `-c`, a quoted substitution or a
  here-document's) or the number is a variable, it asks for the plain form. With another tool, run
  `node scripts/review-gate.mjs` before marking it ready (it needs the
  `claude` command, or `LINGER_REVIEWER` set to it, which Windows needs when
  Claude Code came from npm), or your tool's own review in a fresh session.
- **Three review rounds, then stop.** The reviewer always finds something
  (#933). If the same kind of finding comes back a third time, the design is
  wrong: stop patching, rethink it, and tell the person you work for. After
  the third round, only a real bug in what the pull request changes holds it
  up; the rest goes under *Found along the way*, and the same commit passes.
- **A real review catch is fixed and logged, not turned into more process.**
  When a reviewer (Greptile, which reviews every pull request but a `docs/…`
  branch's, or a person) finds a real problem, fix it with its test, and add
  one entry to `docs/review-catches.md` under the gap it fits. Don't build a
  new check, question or rule for it in the same pull request: suggest it
  under *Found along the way*, and Matt picks the ones worth building
  (#933). The one exception is a gap the record has never had: it needs a
  question in `docs/pr-questions.md`, which its test checks. A picked check
  is automated first: a check in CI costs no tokens, a question costs every
  pull request a read. A comment that's wrong gets a reply saying why, and a
  line in the record too. Never take a reviewer's fix with GitHub's
  one-click "commit suggestion": it makes the bot a co-author (hard rule 1).
- **Merge when every check that applies is green.** The admin override that
  merges a pull request skips `all green` too, so wait for it, and for the
  iPhone, share-window, Mac app and package runs when they ran. A check
  that didn't run because the change can't reach it isn't waited for. A
  check that failed on something the change can't reach (GitHub's machinery, a
  download, a part it didn't touch) gets one re-run; if it fails again, it
  doesn't hold up the merge, and the pull request says why.
- A check that fails on GitHub's machinery (a runner, the simulator, a
  download) gets one re-run, and no issue or investigation. A test of ours
  that fails at random goes under *Found along the way* in the pull request,
  with the run, and gets an issue only when it fails a second time. The
  nightly run opens an issue on any failure: when it was GitHub's
  machinery, close it with one line saying so, and don't investigate. Its
  jobs that never got a Mac open none, and are tried again by themselves
  (`nightly-again.yml`).
  Sometimes it is the app (#266), so never hide it with retries in the test
  (L-31); `docs/testing-strategy.md` has the steps.
- `agents/skills/` holds the skills for people's own agents (#147, #1112):
  `linger-help` fixes a problem or answers a question from the user guide,
  `linger-theme` makes a theme,
  `linger-report` turns a problem into a well-formed, private-safe issue, and
  `linger-contribute` is the short path from a fix to a PR under these rules.
  They restate rules from `AGENTS.md` and this file, so when a rule changes
  (the hard rules, branch names, `scripts/check.sh`, PR linking, review
  catches), change them in the same commit. Keep the
  `.github/ISSUE_TEMPLATE/` forms in step with what `linger-report` collects.
  Every desktop package carries the folder whole, as `agent_skills` (#1120),
  so a new skill needs no packaging change, and whatever is put in the folder
  ships. `linger-help` points at the guides' sections by name, so renaming a
  heading there means changing it here: `scripts/agent-skills.test.mjs` says
  which.

## The README

`README.md` is the front door. It is not Matt's personal notes — other people are
contributing to this project, and the README is how they figure out what Linger is and
how to get it running. A stale README costs a new contributor an afternoon.

Update it **in the same commit** as the change whenever you touch:

- **How to run or build anything** — new command, changed command, a new system
  dependency, a renamed script, a different setup step. If you had to figure something
  out to get it working locally, the next person will too. Write it down.
- **The repo layout** — a new crate or top-level directory, or one that moved.
- **What the product does or refuses to do** — the V1 feature list, the "never" list,
  the privacy claims, the roadmap phases.
- **Anything a reader would now find wrong** if they followed the README as written.

You do not need to touch it for internal refactors, test changes, or anything invisible
from outside the repo.

`scripts/doc-paths.test.mjs`, in every run, fails when a living doc names a
repository file that isn't there, so renaming or deleting a file means fixing
the docs that name it in the same commit. A file that only exists at an older
commit or on another branch is named in git's own notation,
`218cc2b:scripts/desktop-check.py`.

The website, [linger.im](https://linger.im), built from the private
`itsMattGuenther/linger-site` repo, is the other front door. It
is brought up to date once per release, not in feature pull requests: step 5 of
`docs/releasing.md`.

## The overview docs

Some docs describe the whole project rather than one feature, so no feature's
pull request reads them, and they go stale first. These are the overview docs:

- `ARCHITECTURE.md` §1 (the drawing), §2 (stack choices), §3 (repository
  layout), §5 (schema), §9 (deployment) and §10 (milestones).
- The README's layout, under Development.
- Milestone status, which lives in two places that must agree: *Build order*
  in this file and `ARCHITECTURE.md` §10.

Change them in the same commit as the change that makes them wrong:

- **A crate, a top-level directory or a part of the client** added, moved or
  removed: `ARCHITECTURE.md` §1 and §3, and the README's layout.
- **A migration**: §5, every table and column it adds, drops or renames.
- **What runs where**: a new process, container or port, or a job moved
  between the server, the shell and the page: §1, §2 and §9.
- **A milestone started, shipped, closed or cut**: both status places at
  once.

`scripts/overview-docs.test.mjs` fails CI when a crate, a top-level directory,
a table or a column is missing, so the first two can't drift unnoticed. The
other two are this rule alone, so check them whenever a pull request changes
where something runs or finishes a milestone.

---

## How to explain your work

Somebody reads every one of these summaries, and they are not necessarily a senior
engineer — this project is built by people who work by feel with a technical background
behind it, not by a platform team. Do not write to them as if they were reviewing a
design doc. **Dense, jargon-packed writing is a defect here, the same as a failing
test.**

**Assume less than you think.** The people running this have worked in tech for a
long time and have shipped web applications before. They have not built a desktop
app, a Rust server, or anything real-time — so Rust idioms, WebRTC, SQLite's
concurrency model, code signing, and container plumbing are all genuinely new, and
"you know how this goes" is not true here. Explain the thing, briefly, the first
time it comes up. Nobody is offended by a sentence they did not need; everybody
loses an afternoon to one that was missing.

This keeps slipping, so it is worth saying flatly (Matt, 2026-08-31): **agents
write these summaries as if the reader were an architect, and they should not.**
Naming a thing is not explaining it. "It uses keyset pagination", "the
virtualizer re-anchors", "the frames are gated on `atEnd`" — each of those is a
label, and a label only lands for somebody who already knew. Say what it does
and why anybody should care, in the words a person would use out loud: *"paging
by the last thing you saw rather than by a page number, so nothing gets skipped
when somebody posts while you are reading"*. If a sentence would need a
follow-up question from a smart person who has not read the code, it is not
finished. When a term is genuinely the name of the thing and you need it, use it
once and gloss it in the same breath.

Be **clear, concise and direct**. Say what happened, what it means, and what is
left. Skip the preamble, skip the hedging, and do not pad a small change into a
report. Being brief is not the same as being vague: if something is broken,
unproven, or you are guessing, say so in plain words rather than softening it.

Write the chat summary like you are explaining it to a smart friend who did not read
the code:

- **Short, plain sentences.** One idea each. If a sentence needs a second read, rewrite it.
- **Use the normal word.** "Left over", not "vestigial". "Runs at the same time", not
  "concurrent". "Deleted the old files", not "reaped the stale artifacts".
- **Jargon only when it is the actual name of a thing** — `serde`, WebSocket, migration,
  clippy. Those are real names, keep them. Then say in plain words what it does the first
  time it comes up.
- **Lead with what it means for the reader**, then the detail. "Any database you made before
  today has to be deleted" beats "the schema change is non-backward-compatible."
- **Don't pile up clauses.** No em dashes (`AGENTS.md`, *Writing*), no three-part
  parallel constructions, no sentence that shows off. Say the thing and stop.
- **Cut the throat-clearing.** No "worth noting", "it's worth flagging that",
  "importantly". If it matters, just say it.

Length follows the work: a one-line fix gets a couple of sentences, a big change gets a
short section per piece. Long is fine. Dense is not.

None of this applies to code, code comments, or the docs — those stay precise and
technical. This is about the summary you write in chat.

---

## Build order

Do not start a milestone until the previous one passes its check in
`ARCHITECTURE.md` §10.

```
M0 scaffold → M1 server REST → M2 gateway → M3 client shell
  → M4 presence/roster → M4.5 host controls + server list
  → M5 uploads/media → M6 styling/themes → M7 packaging → M8 export   ← V1, built
  → M9 knock                                                          ← V2, built
  → M10 search                                                        ← V2, built
  → M11 DMs                                                          ← V2, built
  → M12 voice                                                        ← V2, built
  → M13 ambient voice                                   ← V2, cut 2026-10-11
  → M15 the Buddy list client (#198)                    ← built, the app from 0.4.0
  → M16 screen sharing (#360)                           ← V2, shipped in 0.5.2
  → mobile (T-16xx), notifications (#830)  ← Android from 0.4.8, iPhone in the App Store
  → entrance sounds (T-901…T-903)                       ← V1, cut 2026-11-28
```

Everything here is built, but **M13 (ambient voice) and entrance sounds,
which are cut** (`docs/decisions.md`): don't build toward them. **The phone app**
(iPhone and Android, from the same Tauri 2 crate) and **phone notifications**
(read SPEC §4.15 first) go on in issues, tracked by #253 and #830.
The release checks' steps are in `docs/tasks/release-checks.md`, for
re-running when their area changes.
