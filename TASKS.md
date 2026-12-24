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
  the Microsoft Store** (#372, Matt, 2026-12-06 and 2026-12-11). 0.5.6 and
  0.5.7 ship first, as updates in Google Play's closed test, which wants two
  or three updates while it runs. Once Google Play approves Linger for
  everyone, the next release is 1.0: its release pull request bumps the
  version to 1.0.0, and once the tag is built, its Store package goes to
  Partner Center (`docs/releasing.md`, "The Microsoft Store"), public from
  the start. Once the listing is live, the README and the user guide point
  Windows users to it, and the notes say how somebody on the download moves
  over.
- **The Mac App Store doesn't wait for 1.0** (#1063, Matt, 2026-12-15): the
  Mac's first version there is 0.5.6, built from `main` (the 0.5.6 tag is
  older than the Mac app), on the iPhone app's page, for macOS 14 and later.
  It was submitted on 2026-12-16 and is in Apple's review; 0.5.7 goes to the
  Mac's TestFlight meanwhile, and the Mac's next version is submitted once
  Apple approves the first. Once it's live, the README and the user guide say
  a Mac gets Linger there, in place of "macOS builds from source" and "There
  are no macOS installers".
- **The first screen says where to go without an invite** (#1095): a friend
  who runs a server sends you one, and linger.im says how it works.
- **Your voice comes back after a long mute** (#1098): on a computer, after
  about 11 to 21 minutes muted, deafened, off the push-to-talk key or just
  silent, nobody heard you until you left voice and joined again. It has been
  so since 0.4.9. Only the person who was quiet needs the new version, and
  servers don't need an update.
- **Restart now says what it's doing** (#1097): on Windows and on Linux's
  AppImage, .deb and .rpm, Linger says it's downloading, with a bar, then
  installing, where the button was, and on Windows the installer's window shows
  while Linger is closed. New versions are downloaded ahead, so there's less to
  wait for. The version you update *from* is the one that shows it, so people
  see it from the release after this one: say so in the notes.
- **Update works on Fedora 45** (#1097): its `rpm` refused every update after
  asking for the password. The fix is in the new version, so a copy already on
  Fedora 45 installs this one by hand, once: download the .rpm and
  `sudo dnf install` it. Older Fedoras update as before.
- **20 more themes, in a drop-down** (#1105): Monokai, Dracula, Nord, Gruvbox,
  Solarized, One Dark, Tokyo Night, Catppuccin, Rosé Pine, Everforest and
  Kanagawa, with light versions of five of them, plus Matt's Omarchy Raiders,
  Omarchy Things and Ozark. Thank **@Gleasonmt** for Thunder Tassels. The arrow
  keys try each one on, and nobody's theme changes unless they pick another.
- **Send a friend your theme** (#1106): Save as a file, under the Theme list on a
  computer, puts it in Downloads. Open a theme file, on a computer or a phone,
  shows how it looks before you keep it, and offers readable shades for any
  colors that are too hard to read.
- **Make your own theme** (#1107), on a computer: Make your own, under the Theme
  list. Start from any theme and change the colors, and the whole app changes as
  you do. Linger says when one is too hard to read and offers the closest that
  isn't. Save it under a name, and change it again whenever you like.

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
