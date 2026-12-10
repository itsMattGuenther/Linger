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

- **The next release is 1.0, and Linger is in the Microsoft Store** (#372,
  Matt, 2026-12-06). It waits for Google Play to approve Linger. The release
  pull request bumps the version to 1.0.0 (not 0.5.6), and once the tag is
  built, its Store package goes to Partner Center (`docs/releasing.md`, "The
  Microsoft Store"), public from the start. Once the listing is live, the
  README and the user guide point Windows users to it, and the notes say how
  somebody on the download moves over.

- **The door is the app icon, and phones pick one of six looks** (#961, SPEC
  §4.15). The icon is the door everywhere now, Settings › Appearance › App
  icon picks a look, and on Android the first change closes Linger once (an
  icon on the home screen takes the new look). Google Play's listing icon
  goes up in Play Console.
- **Six themes** (#964, #965, #970, SPEC §5.3). Settings › Appearance ›
  Theme picks one on each computer and phone: The door (the default), After
  dark, Porch light, Dusk and The original are dark, and Daylight is light.
  Linger opens on The door's navy, then draws the theme.
- **Hosts: one small database change** (#974, migration 0028). It drops the
  `entrance_sounds` table: personal entrance sounds are cut, and no Linger
  app ever set one. `update.sh` backs up the database first, as
  always. An older app sees no difference.
- **Copy link on any message, and the link opens it** (#993, SPEC §4.7).
  Every message's menu has Copy link, on a computer and a phone. Pasted on
  the same server it's a small card with the message's first line, who wrote
  it and where, and clicking it opens the room or DM at the message. Only
  people who can read the message see any of it. It's for moving around a
  server from inside it: anywhere else it's an ordinary link. Hosts: the
  server needs this release for Copy link to show; an older app shows the
  link as a plain link to the server.
- **Empty lines in a message stay** (#985). An empty line typed on purpose
  shows as an empty line once the message is sent, and three in a row as
  three, on computers, phones and the export's pages.
- **Boards, on computers** (#987, #990, SPEC §4.21). A host or co-host makes
  one in Settings › Hosting, beside the rooms. Its posts each have a title
  and their own flat replies, newest activity first and pinned ones on top;
  a post with something new is bold until you open it, and you land where
  you left off. Search and Media lead into a post at the message. Hosts: the
  server needs this release; an app from before boards doesn't show them.
- **Links to posts and replies** (#991, SPEC §4.21). Copy link on a post or
  a reply, paste it in any room or DM on the server, and it's a small card
  naming the post and the board, with the picture in it if it has one.
  Clicking it opens the board at that post, at the reply. A deleted one says
  so.
- **Boards, on phones** (#992, SPEC §4.21). Android and iPhone show boards
  too: a board's posts, and a post over them, with Back (or an iPhone's swipe
  from the left edge) going to the board's posts and then the list. A board
  can send phone notifications as a room can: choose it in Settings ›
  Notifications or hold its row. Tapping one, or a link to a post or a reply,
  opens the post at that message.
- **A post from somebody you blocked is one grey line** (#987, SPEC §4.21).
  On a board it reads "A post from Sam, who you blocked", with no title, and
  it's never bold. It still opens, and its first message is behind Show, as
  any message of theirs. A notification of a reply in it, on a computer or a
  phone, names the board instead of the post's title, and so does a search
  hit in it (#1002).
- **The space after an arrow shows** (#986). An arrow typed as `-->`, `->`,
  `<--`, `<->` or `<-`, drawn as one long arrow, no longer runs into a link,
  a mention, bold words or a search's marked word right after it. It
  happened in the Linux app, and could on Mac and iPhone, which draw text
  with the same engine; Windows and Android drew it right.
- **A deleted message takes its reactions and links with it** (#1004). They
  used to stay in the server's database after the message was deleted, out
  of sight. And an edit or a pin at the very moment a message is deleted can
  no longer send its words out again after the delete (#1003).
- **A room named "#music" has one #** (#1008). A host can start a room's
  name with a #, and the conversation's title, its tab and a few other
  places showed two, "##music". It's "#music" everywhere now.
- **A board's export agrees with itself** (#1005). A post started or
  deleted while an export was building could be on the board's list but
  missing from its data, or the other way round. The export now reads a
  board as one moment of it.
- **A jump that can't reach its message says so** (#1006). A search hit, a
  message's link or a Media item whose history couldn't be loaded used to
  open at the newest messages without a word. It now says "Couldn't load
  that message." where it lands.
- **A new password is typed twice, and every password box has an eye**
  (#1014). Joining from an invite, setting up a server, a sign-in link from
  the host, and Settings › Account & App ask for a new password twice, and
  say "The two passwords don't match." before anything is sent, so a typo
  can't lock anybody out. Every password box has an eye that shows what you
  typed, and hides it again.
- **Your name at the top of the list fits** (#1018). A long name, or one in
  a wide font, used to lose its last letters to "…" beside Away or I'm back.
  It is drawn a little smaller instead, as small as the names below it, and
  only a name too long even then is cut short.
- **Media asks the server once** (#1007). With Media open, every bit of
  activity on any server (somebody typing, coming online, a link card
  loading) made it load its first page all over again: extra work for the
  server, a flash of "Loading media…", and older pages you had shown were
  dropped. It now loads again only when you change what it shows, or when a
  server that couldn't be reached is back.
- **Nobody is left silent in a call after a wifi drop** (#1015). When
  somebody's connection dropped just as somebody else joined, the voice
  server could get their app's answer to an old offer, fail to apply it, and
  then throw away the offer their app was about to answer. That person then
  heard nobody, and nobody heard them, until they left and rejoined. The
  server now ignores an answer to an old offer and waits for the right one,
  and a connection with an offer unanswered for ten seconds starts afresh by
  itself. Hosts: this is in the server, so updating the server
  (`./update.sh`) fixes it; no app update is needed for anybody on 0.5.1 or
  later. Anybody on an older app should update: the server's fresh start
  is new, and an app from before 0.5.1 can't follow it, so it would leave
  them silent instead.
- **A details line for a share that looks choppy** (#1028, SPEC §4.20). A
  meter button beside the eye on your share's box, and beside Full screen
  on a screen you watch, shows one line of numbers: the picture's size and
  format, frames a second sent or shown, bits a second, and frames dropped
  and where. It's off until it's pressed, then stays on for both on that
  computer. The numbers stay on your computer: nothing is sent or kept. If a
  share looks choppy, turning it on and reading it out helps find out why.

## Written down, not planned

Known work with no issue yet. Starting one begins with an issue, and anything
from V2, V3 or the anti-goals needs Matt's word first (AGENTS hard rule 10).
The full text of each is in its archive.

- **A macOS build** (T-705's other half; Windows signing is #372). Developer
  ID signing, `notarytool` and a stapled ticket, then the two macOS entries in
  `release.yml` uncommented, in the same pass and never before. Not built on
  purpose until then (`docs/decisions.md`). Follow Apple's current docs, not
  memory.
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
- **Screen sharing, later** (`docs/tasks/m16.md`): the computer's sound from
  Linux (the portal gives none, and a PipeWire capture must leave Linger's
  own output out, T-1916); asking the portal for only the share's frame rate,
  and shrinking a 4K picture on the graphics card (T-1914); sharing from
  macOS (T-1907); streaming a game (T-1909).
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
