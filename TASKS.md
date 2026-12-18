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
  the Microsoft Store** (#372, Matt, 2026-12-06 and 2026-12-11). 0.5.6 ships
  first, as the first update in Google Play's closed test, which wants two or
  three updates while it runs. Once Google Play approves Linger for everyone,
  the next release is 1.0: its release pull request bumps the version to
  1.0.0, and once the tag is built, its Store package goes to Partner Center
  (`docs/releasing.md`, "The Microsoft Store"), public from the start. Once
  the listing is live, the README and the user guide point Windows users to
  it, and the notes say how somebody on the download moves over.
- **The Mac App Store doesn't wait for 1.0** (#1063, Matt, 2026-12-15): the
  Mac's first version there is 0.5.6, on the iPhone app's page, for macOS 14
  and later, and what people find is fixed in updates before 1.0. It's built
  from `main`, since the 0.5.6 tag is older than the Mac app. Submitting it
  is in `docs/releasing.md`, "The Mac", and waits for a friend's try on a
  real Mac and Matt's yes. Once it's live, the README and the user guide say a
  Mac gets Linger there, in place of "macOS builds from source" and "There are
  no macOS installers".
- **Remove background noise is much stronger on a computer** (#1055). A fan,
  an air conditioner or a washer behind you is close to silent between your
  words now, where it used to come through, turned up with a quiet voice. The
  phone app is unchanged.
- **See where you're signed in, and sign out a lost phone** (#1085).
  Settings → Account & App lists every device signed in to the server, and
  signs out any one of them at once, without changing your password. It needs
  the server updated, and a device says what it is once its app is updated.
- **Add your phone or a new computer without typing your password** (#1086).
  Settings → Account & App → Add Another Device shows a code. Point the
  phone's camera at it, or type its link into Linger on the new computer, and
  the device you're on asks before it lets the new one in. It needs the server
  and both apps updated. An older app given the link asks for your password, as
  it always has.
- **A note to keep when you make an account** (#1087). After you join a server
  or set one up, Linger shows its address and your username once, to copy and
  send to yourself for your next device. Your password isn't in it. The first
  screen also says where to look when you're on Linger somewhere else already.
- **On a phone, the people offered after an @ show just above the message
  box.** On Android they opened under the keyboard, so picking somebody meant
  putting the keyboard away first. On an iPhone they were drawn far too high,
  under the status bar, and were left in the middle of the screen once the
  keyboard went away. The emoji offered after a colon had the same problems.
  Both now open right above the box and stay with it.
- **The door fills more of the app icon** (#1065). On the phone's home
  screen, the computer's taskbar or dock, and in the Microsoft Store, it's
  about 72% of the tile's height now, up from about half, so it fills its
  tile the way other apps' pictures do. Every look with the door changes.
  The original stays as it was.
- **A screen shared from Linux is smooth** (#1056). It skipped pictures
  before, most of all on a 4K screen: 46 of 60 a second got through on one
  computer, and some of those were lost on the way to the server. It keeps
  to its speed now, and on an NVIDIA card the picture is shrunk on the card,
  as 0.5.6 meant it to be. A window you resize while you share it is no
  longer stretched for the people watching.

## Written down, not planned

Known work with no issue yet. Starting one begins with an issue, and anything
from V2, V3 or the anti-goals needs Matt's word first (AGENTS hard rule 10).
The full text of each is in its archive.

- **Themes people make themselves** (M14, SPEC §6 "V3 or never"). Six built-in
  themes shipped (#964, #965): only color tokens change, and the contrast test
  checks each. Making your own and sharing it as a file waits on three of
  Matt's decisions, written up in `docs/tasks/queue-2026-11-27.md`, "M14".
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
