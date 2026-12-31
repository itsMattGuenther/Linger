# TASKS.md

**The work queue is GitHub's issues.** Pick an open issue, check its linked
pull requests and who is assigned, and claim it (`docs/handbook.md`, "Pull
requests and issues"). An issue labelled `tracking` groups others: pick one of its
sub-issues.

This file keeps only what isn't an issue: the lines the next release's notes
owe, and work that is written down but not planned. Milestone status is
`ARCHITECTURE.md` §10 and *Build order* in `docs/handbook.md`. Finished work, with
every landing note, is archived in `docs/tasks/` (the list is at the end):
read an archive when your change touches its area, not by default.

## The next release's notes

A merged change that needs a line in the next release's notes adds it here.
The release pull request moves these into `docs/releases/<version>.md` and
empties the list (`docs/releasing.md`).

- **1.0 is the release after Google Play approves Linger, and Linger is in
  the Microsoft Store** (#372, Matt, 2026-12-06 and 2026-12-11). 0.5.6,
  0.5.7 and 0.5.8 ship first, as updates in Google Play's closed test, which
  wants two or three updates while it runs. Once Google Play approves Linger for
  everyone, the next release is 1.0: its release pull request bumps the
  version to 1.0.0, and once the tag is built, its Store package goes to
  Partner Center (`docs/releasing.md`, "The Microsoft Store"), public from
  the start. Once the listing is live, the README and the user guide point
  Windows users to it, and the notes say how somebody on the download moves
  over. The guide's "If you use an AI agent" gets a row for the Store's copy
  too: it holds the skills, but in a folder Windows keeps closed, so it points
  to them on GitHub (#1120).
- **The Mac App Store doesn't wait for 1.0** (#1063, Matt, 2026-12-15): the
  Mac's first version there is 0.5.6, built from `main` (the 0.5.6 tag is
  older than the Mac app), on the iPhone app's page, for macOS 14 and later.
  It was submitted on 2026-12-16 and is still in Apple's review, so nothing
  else is sent for the Mac meanwhile, and its next version is submitted once
  Apple approves the first. Once it's live, the README and the user guide say
  a Mac gets Linger there, in place of "macOS builds from source" and "There
  are no macOS installers".
- **A server in your list opens the way you left it** (#1113): with several
  servers, fold People (or any heading) inside one, fold the server, and it's
  still folded when you open it again. It used to forget every time.
- **Skills for your AI agent come with Linger** (#1120): if you run an agent
  such as Claude Code or Codex, look for a folder called `agent_skills` where
  Linger is installed, and copy the skills you want into your agent. Linger
  doesn't use them itself. The user guide says where the folder is.
- **Three things those skills can do** (#1112): sort out a problem with you or
  answer "how do I" from the user guide (`linger-help`), make a theme from a
  description, a picture, another app or your desktop (`linger-theme`), and
  write a good bug report for a phone or Windows, not only Linux
  (`linger-report`).
- **Send things to yourself** (#1129): your own name is under People now. Click
  it for a conversation with only you in it, on all your devices: a photo from
  your phone to your computer, or a link the other way. It never lights up or
  notifies you. The server needs updating as well as the app.

## Written down, not planned

Known work with no issue yet. Starting one begins with an issue, and anything
from V2, V3 or the anti-goals needs Matt's word first (AGENTS hard rule 10).
The full text of each is in its archive.

- **Gateway frames on a private channel** (T-1811). Any window can send any
  event, so the list window can't tell a frame the Rust core sent from one a
  viewer made up. The fix is a Tauri `Channel` in place of the broadcast
  event (`docs/design/architecture.md`, "Still open").
- **A signed-in desktop check** (T-1820). Isolated Linux clients against a
  throwaway server, each with its own virtual display, D-Bus session and
  profile, driven through `tauri-driver`: a message and a picture cross, a
  styled name draws, a DM reaches only its people, and the export holds the
  DM only for them. The old client's walk-through is
  `218cc2b:scripts/desktop-check.py`. `docs/tasks/m15.md`.
- **A server in its own window** (MULTI-7 in `docs/design/parity.md`).
- **Evening warmth** (SPEC §5, LOOK-2 in `docs/design/parity.md`): colors that
  warm after local sunset wait for an evening version of the palette. Porch
  light (#964) is the warm look, chosen by hand.
- **Measuring on Windows, a long session, four-person voice and how history
  grows** (T-910). Linux is measured in `docs/performance.md`.
- **Link previews are fetched by the server**, so the server's address shows
  in the logs of every site anybody links. Matt hasn't confirmed that trade;
  the other choices are no cards, or every reader fetching for themselves.

## Archives

In `docs/tasks/`: `m0.md` (with the spikes), `t-006-vocabulary.md`, `m1.md`
to `m12.md` (`m4-5.md` is M4.5), `m13.md` (cut), `m15.md` (the Buddy list
client), `m16.md` (screen sharing), `mobile.md` (the phone app),
`v1-polish.md`, `release-checks.md` (the steps, for re-running), and
`queue-2026-11-27.md` (the rest of this file as it stood that day: how tasks
were run, the release summaries, the backburner, V2 and V3, and the parking
lot). Decisions are in `docs/decisions.md`, and each release's notes in
`docs/releases/`.
