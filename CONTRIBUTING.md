# Contributing to Linger

Linger is built by a small group of people, most of them driving coding agents.
Any tool works — Claude, Codex, Grok, Gemini, Qwen, a local model, or your own
two hands — because the repo speaks to all of them the same way. This file is
the human's map. The agent's contract is [`AGENTS.md`](AGENTS.md), and it
applies to you too.

## The five-minute version

1. Read [`AGENTS.md`](AGENTS.md). The Hard Rules there are non-negotiable, and
   the docs (`SPEC.md`, `ARCHITECTURE.md`, `PROTOCOL.md`) win over code.
   The rest, [`docs/handbook.md`](docs/handbook.md), is for when your change
   is ready to commit and propose.
2. Pick an open [issue](https://github.com/itsMattGuenther/Linger/issues),
   and check its linked pull requests so you don't redo a fix somebody has
   proposed. Don't invent work: if you see something worth doing that has no
   issue, open one or ask Matt. An issue labelled `tracking` groups other
   work: pick one of its sub-issues, not the parent.
3. **Claim it**: check nobody is assigned, then assign yourself. GitHub only
   lets people with access to the project assign anyone, so if it won't let
   you, comment "I'm working on this" on the issue and Matt will assign you.
   Either way, everybody can see it's taken before your pull request exists.
   Branch as `feat/<issue>-short-slug` (or `fix/…`, `docs/…`).
4. Point your agent at it: *"Read AGENTS.md, then do issue #N."* One issue per
   fresh session.
5. Run `scripts/check.sh` until it is green, read the handbook's *Pull
   requests and issues*, push, and open a PR against `main`.
   Fill in the checklist — it is short and every line on it has bitten someone.

Found a bug rather than a task? The issue forms ask for what a report needs.
If you use a coding agent, the [`linger-report` and `linger-contribute`
skills](agents/) walk it through reporting a problem or opening a PR the way
this project needs, and `linger-help` tries to fix the problem first.

## No AI attribution — ever, no exceptions

The author of every commit is the human who ran the session, under their own
git identity. Models are tools, and tools do not sign work.

- No `Co-Authored-By: <any model>` trailers. Most agent CLIs add one by
  default — find the setting and turn it off.
- No "Generated with …" lines in commit messages or PR descriptions.
- No AI names or vendor emails as author, committer, or in any metadata.

CI runs `scripts/lint-rules.sh` on every PR and rejects commits that carry
attribution. If it fires on your branch, rewrite the commits (`git rebase`),
don't just add a new one on top.

## Which model

Match the model to the job. A small, tightly specified change runs fine on
any capable model, local ones included. Anything realtime, stateful or tied
to one platform (voice, gateway resume, Wayland, signing: `AGENTS.md`, "Where
you will be wrong") wants the strongest setup you have, and a word with Matt
first. A huge model on a mechanical change mostly re-derives what the issue
already decided.

## Keeping context (and your token bill) small

The repo is arranged so a session reads little and misses nothing:

- `AGENTS.md` is the only always-read file: the hard rules, what to read
  first, how to write the code, and when to stop and ask.
- `docs/handbook.md` holds checks, commits, pull requests, review and
  merging. A session opens it when the change gets there, not before (#981).
- Finished milestones live in `docs/tasks/`, decisions in `docs/decisions.md`.
  Read those only when your change touches their area.
- Read the spec sections your change touches (`SPEC §4.4`, `PROTOCOL §6`),
  not the whole document.

## Pull requests

- One issue per PR, branched from and targeting `main`.
- Open it as a draft, and mark it ready once it's done and `ci` is green: the
  iPhone and Mac app checks on GitHub's Mac (about 20 minutes, 40 when the
  iPhone's run every flow) wait until then.
- CI must be green: rust gates, web gates, the desktop-shell pass, and the
  rules lint.
- Docs move in the same commit as the behavior they describe. The rules for the
  README and for the overview docs, the parts of `ARCHITECTURE.md` that map
  the whole project, are in `docs/handbook.md`.
- Greptile, an automated reviewer, comments on every PR within a few minutes,
  except one from a `docs/…` branch, which it skips. So a `docs/…` branch
  carries docs only: a script, a test or a code comment goes on a `fix/…` or
  `feat/…` branch, where it gets reviewed.
  When it finds a real problem, fix it by hand (not with GitHub's "commit
  suggestion" button, which makes the bot a co-author) and add a test that
  would have caught it; if a comment is wrong, reply saying why. What it has
  caught, and what each catch changed, is in `docs/review-catches.md`.
- Before you open a pull request, run `node scripts/pr-questions.mjs`. It
  prints the questions those catches taught, for the parts of the project
  your branch changed. Answer them, and say what you checked in the pull
  request, in a line or two.
- A fresh review runs before a pull request is marked ready and before it
  merges (#917). Opening a draft isn't reviewed, so it costs nothing (#981).
  In Claude Code the review starts by itself: a hook in
  `.claude/settings.json` runs `/code-review` in a separate session on your
  commits, with those questions, and stops `gh pr ready` once if it finds
  something, handing you the findings. Fix what's real; the same commit
  passes the second time. It takes a few minutes of your own Claude usage.
  With another tool, run `node scripts/review-gate.mjs` before marking it
  ready, or your tool's own review in a fresh session. `docs/handbook.md` has
  the details.
- Changes to `SPEC.md`, `ARCHITECTURE.md`, `PROTOCOL.md`, `AGENTS.md` or
  `docs/handbook.md` need Matt's review, and CODEOWNERS enforces it. Those files are the source of
  truth, so they change deliberately or not at all.
- Your name goes in the release notes. Every contribution that ships is thanked
  there, by your GitHub handle, in the release it ships in, however small, and
  your first one puts you in the README's Thanks, linked to everything of
  yours that's been merged (`docs/releasing.md`).
