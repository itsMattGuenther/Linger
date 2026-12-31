# Decisions — settled questions and why

Moved from `TASKS.md` on 2026-08-25. These are settled. Reopening one is
Matt's call, not a maintenance decision. Tasks that lean on a decision here
point at this file.

## Decided — the password stays, the friction goes

**Matt, 2026-08-21.** The question was whether a locally-run server needs a
password at all, since Ventrilo asked for a name and nothing else. Answer: keep
it, but stop making people think about it.

The password is not protecting the messages — it is protecting *being you*. The
roster is the product, and the documented deployment is a box on the open
internet (ARCHITECTURE §7), so name-only would mean anyone who ever received an
invite link can connect as anybody. What was actually annoying was the
**12-character floor**, which is friction paid on every fresh install and buys
very little when the client already keeps the password in the OS keyring.

**Done in the same pass:** the floor is now **8**, which with no composition
rules is the NIST SP 800-63B position. One constant,
`linger-core::limits::MIN_PASSWORD_CHARS`; the server's error message counts off
it instead of spelling the number out, and the two client forms mirror it the
same way `Stream.tsx` mirrors `MAX_MESSAGE_CHARS`. PROTOCOL §2 says 8 and says
why.

The two bigger options were considered and **not** taken: making the invite link
itself the credential (a real change to PROTOCOL §2 and the refresh-token family
logic), and a host-set no-auth LAN mode (honest for a LAN party, dangerous the
day the box gets a public IP). If the friction comes back, those are the next
two rungs, in that order.

---

## Decided — the host's side

**Matt, 2026-08-21.** Four questions came out of reading T-410 before starting it.
The server-admin story is otherwise unchanged and already built: the host deploys
the image, reads the one-time setup URL out of the logs, pastes it into the
client, and from then on is a normal user with `is_host = 1`. Rooms and server
settings are database rows edited from inside the app — never a config file.

**No host transfer.** `is_host` stays a boolean that nobody can hand to anybody
else. If the host goes quiet, the friends stand up a new server. That is a real
answer for a group of eight, and it keeps a second root from growing on a product
whose anti-goals include a permission matrix (AGENTS rule 10).
*Partly reversed on 2026-10-04:* the host can name co-hosts, who do what the
host does in the app while they're away. `is_host` itself still can't be
handed on. See *Decided — a co-host, for when the host is away*.

**Removal, not banning** — T-413. A ban needs something durable to ban *by*, an
address or a device id, and Linger does not store either and should not. It would
not work anyway: housemates share one address and phone networks reshuffle them.
A removal here is already ban-shaped — usernames are unique and immutable, the
account row stays, and registration is invite-only, so the host is the only door
back in. One action, plus the reverse, so a removal made in a bad moment is
fixable.

**The M5 storage knobs are environment variables.** The 50 GB pool and the
365-day file expiry (SPEC §7) go in the compose file with everything else, per
the position `config.rs` already takes. No config-file format to document,
version, and migrate. Built that way in T-505: `LINGER_POOL_BYTES` (a plain
byte count or a size like `250GB`) and `LINGER_FILE_EXPIRY_DAYS` (a number of
days, or `off`). T-501 had parked the pool in a `server_config` row against a
host-facing endpoint that this decision says will not exist, so that row is
gone — one source of truth, and it is the environment.

**The printed setup URL is https when a domain is set** — fixed 2026-08-21, not a
task. The client keeps whatever scheme it is handed, for the REST base URL and
the gateway socket both, so printing `http://` pinned the host's own session to
plaintext on the very first thing they ever do. It falls back to `http` only for
a bare bind address, which has no certificate and is honestly plaintext.


---

## Decided — v1 ships unsigned, and macOS does not ship at all yet

**Matt, 2026-08-27.** M7 assumed installers would be code-signed on Windows and
notarized on macOS. Both turn out to be blocked on money rather than on work: a
Windows OV certificate is a few hundred dollars a year, and notarization needs an
Apple Developer Program membership at $99 a year. For a server you hand to a
friend group, neither is obviously worth buying yet.

**A correction that shaped this:** notarizing does not need a Mac in the room.
`release.yml`'s `macos-latest` runner is a Mac and can sign and notarize on its
own. The membership is the blocker. Somebody's Mac is still wanted for *opening*
the installer once — that is the T-002/T-003 sign-off, a different errand.

**So, for v0.1.0:**

- **Linux and Windows ship, unsigned.** Windows shows SmartScreen's
  "unrecognized app" warning, which is clickable past via *More info → Run
  anyway*. The README says so plainly rather than letting a friend discover it
  and assume the download is broken.
- **macOS does not ship.** Not even unsigned. Two reasons, and the second is the
  real one. Gatekeeper on recent macOS no longer takes a right-click → Open; it
  sends the user into System Settings to click past a malware warning. And the
  eventual move from an ad-hoc signature to a Developer ID one is precisely the
  transition that breaks an app the updater has replaced in place — so an
  unsigned macOS build now is not a step towards a signed one later, it is a
  thing that has to be uninstalled by hand. **Shipping nothing orphans nobody.**

**The Mac half was reversed on 2026-12-13** (#1053): the Mac gets Linger from
the Mac App Store, below ("the Mac through the Mac App Store").

**None of this is expensive to reverse.** The minisign updater key is
OS-independent and does not change. Adding a `darwin-aarch64` entry to a later
`latest.json` is a pure addition. With no macOS installs in the world, there is
nobody to strand.

**What this does to the queue:** T-702 keeps the half that is not blocked — the
release CSP hardening, and documenting the warning honestly. The signing itself
becomes **T-705**, parked until there is a certificate and an account. Note that
M7's milestone check says *a signed installer per OS*, so M7 closes on two
operating systems and unsigned; that is the decision, not an oversight.

---

## Decided — activity detection is cut, and mobile waits

**Matt, 2026-08-28.** Two calls on the same day, both about not building things.

### Activity detection is gone

It was V1 item 8 and SPEC §4.3: the client would watch which application you had
in front of you, resolve it against a bundled registry of ~200 apps, and show
the room "playing Factorio" or "♪ Bill Evans". It was parked on 2026-08-23 as
off the critical path. Five days later it is **deleted**, not parked.

**The reason is that a status already does it, and does it better.** If you want
people to know what you are playing, you type it. That is one line of effort,
once, and it is always right — it says what you meant rather than what a process
name implies. A status cannot mislabel your work project as a game, cannot
announce something you would rather not announce, and cannot leak on a day the
hide-list has a gap in it.

**Against that, the cost was enormous.** Four operating-system backends (KWin
over D-Bus, X11, Win32, `NSWorkspace`), a poller with a debounce, a curated
registry that somebody has to maintain forever, a local override file, and five
separate privacy controls — a global off switch, a per-server off switch, a
per-app hide list, an idle-only mode, and a persistent indicator — every one of
which exists only to make the feature safe enough to ship. When a feature needs
five controls to be safe and a typed sentence does the same job, the sentence
wins.

**What was deleted:** `crates/linger-activity/`, `registry/apps.json`, the
`ActivityInfo` wire type, the `activity` field on `PresenceEntry` and on
`presence.update`, the server's registry resolution, the Tauri `activity_probe`
command, the roster's activity line, and tasks T-911…T-917. SPEC §4.3 is now
just presence. ARCHITECTURE §6 keeps a short note about why it was hard, because
the reason (Wayland has no cross-compositor way to ask what window is in front)
is still true of anything else that reaches into the desktop.

**The rule that outlives it:** never report or transmit window titles, or what
application anybody has open. There is no code left that could, and no type with
a field that could carry it. AGENTS rule 2 is the enforceable version. Building
any of this back is Matt's call, not a maintenance decision — and the answer is
currently no, "if ever".

### Mobile moves to the backburner

It was going to be M14, the last V2 milestone. It is now on the backburner with
no milestone at all.

**Desktop first.** V1 is built and has not been through a single human check —
nobody has installed a release, watched an update land, uploaded a real video,
or pressed the export button. A mobile client doubles the surface of every bug
still in the desktop app, and it is a second set of stores, signing accounts,
review processes and release paths to keep green.

The unanswered question in front of it has not gone away and is recorded in the
parking lot: **push notifications go through Apple and Google, or they do not
exist.** There is no third way to wake a phone app, and the README's privacy
section does not currently allow for it. That has to be answered before any
mobile code is written, not during.

This is a "when the desktop app is boring" item, not a "next quarter" item.

---

## Decided — no "no AI" line

**Matt, 2026-09-29.** Linger has no AI features and none are planned. What goes
is the line saying so. On 2026-08-28 the case had already been cut from a SPEC
section, a README section and a user-guide paragraph down to one anti-goal in
SPEC §2 and one AGENTS rule; today those go too, with the README's "never"
list entry and the mentions in the idea form, the agent skills and the design
notes.

**Why:** none of the apps Linger is compared with uses AI in a way that calls
for an answer, so the line read as a position the project was taking, and it
isn't one. The anti-goals are things a chat app would be expected to grow.

Nothing is opened up by this. An AI feature would be a feature outside the
spec, and AGENTS rule 10 already says to stop and ask before building one. Rule
1, no AI attribution in commits, pull requests or metadata, is a separate rule
and stays as it is.

Kept here so nobody restores the line thinking it was lost.

---

## Decided — reactions come out, as a trial

**Matt, 2026-09-24 (#168).** Emoji reactions on messages clutter the
conversation. The app no longer shows them or offers a way to add one. People
answer by replying or saying something, and the composer's emoji selector still
puts emoji into that text. This goes against the original design (SPEC §4.8,
V1 feature 11) on purpose. It is a trial to see how people take it.

**Taken out of the client only.** The server keeps the twelve keys, the
endpoints, the stored reactions, export and the `reaction.update` frame. So
bringing reactions back is a client change, nothing anybody already added is
lost, and an older client keeps working. The cost: somebody on 0.3.4 or earlier
can still add reactions and still sees them, and the new client does not.

If the trial sticks, removing the server side is a separate decision. It is a
protocol change that breaks older clients, and its migration deletes every
stored reaction.

---

## Decided — reactions come back, the Discord and Slack way

**Matt, 2026-10-10 (#485).** The trial above ends: reactions return. What decided
it was the late reader. Somebody catches up on a week of a room, laughs at
something, and leaves a 😂, and the person who wrote it learns it landed, which a
reply three screens down doesn't do. Most of the people here come from Discord and
Slack, and Teams and phone texts work the same way now.

Three rounds of mockups, shown to the group:

1. Four looks under the twelve old marks: bigger by weight (the original §4.8),
   coloured dots per person like a poll's, a grey line of names, and tiny marks by
   the time. Matt liked a background behind each mark, so it can't read as
   something the author typed, and a different colour for your own.
2. Filled pills, yours blue, names on hover, with dots, with numbers, and by the
   time. No notifications at all, in rooms and DMs, and a host switch per room.
3. Matt chose numbers, `👍 3`: "It just works", and the language is universal now.
   Any emoji, the server's own included; six different on a message at most; a
   smiley beside the ···, not a floating bar over the message above.

What that changes:

- **A number, on purpose.** "Weight, not number" stays the rule everywhere else;
  a reaction is a tally by nature, and the familiar pill reads at a glance.
- **Any emoji, so the twelve keys go.** A key is the emoji itself, or
  `emoji:<id>` for a server's own, by id so a rename keeps it. Migration 0015
  turned the twelve stored names into their emoji. That breaks an app from 0.3.4
  or earlier drawing reactions, which nobody runs: voice already needs 0.4.1.
- **Removing a server emoji removes its reactions.** Matt: a pill with no picture
  would look broken.
- **Never a notification**, for new or old messages; the late-reaction card that
  was mocked in round one was turned down.
- **Off switches.** A host can turn them off per room, hidden rather than deleted.
  Anybody can hide them for themselves (Settings → Appearance), which Matt asked
  for while it was being built.

## Decided — the client is rebuilt around the Buddy list design

**Matt, 2026-09-25 (#198).** Out of the #101 design exploration, Matt chose the
Buddy list:
- a tall list of friends as the app's own window;
- conversations as tabs in one chat window by default, or each in its own
  window as an opt-in setting;
- voice that belongs to the room, not the tab or window;
- several servers as folding sections.

The look comes from the logo: night blue, lamp amber, pixel labels. Linger
draws its own title bars, and there are no avatars.

**Rebuilt, not reskinned.** The first client grew by accretion. Its recurring
bugs were one-off sizes and alignments (#88, #144, #146, #164, #172) and
spacing (#92, #93, #181). The new client is built from a kit of parts whose
sizes are fixed by tokens and checked by geometry tests, so those bugs can't be
written. Matt asked for "intentionally crafted software": long-term stability,
maintenance and thorough tests.

**Next to the old one, not instead of it:**
- **Same repository.** A new repository would strand installed copies: they
  update from this repository's releases.
- **Not a long-lived branch.** It would drift from main and end in one risky
  merge.
- **Where it lives:** `client/src/next/`, reusing the tested core (REST client,
  sessions, gateway store, voice engine, updater), opened only behind a hidden
  switch until it passes `docs/design/parity.md`.

**One owner window.** The buddy list window alone:
- refreshes tokens;
- connects gateways;
- plays sounds and shows notifications (a voice control's sound plays in the
  window where it was pressed, once the owner has made the change: #241);
- drives voice.

Other windows keep their own copy of the state with the same pure `apply`, and
catch up from the owner's snapshot. `docs/design/architecture.md` has the
reasons: rotating refresh tokens, `gateway_connect` replacing connections,
and events reaching every window.

**Scope:** Linux and Windows. No macOS build (see the decision above).

## Decided — Omarchy and Arch get a package, from our own repository

**Matt, 2026-09-25 (#188).** The AppImage bundles an older WebKitGTK (2.50.4,
from the Ubuntu 22.04 build machine) so it runs on any Linux. On the Omarchy
machine that copy can't use the GPU display path at all (#187), and without it
typing and scrolling run a frame behind (#169). The system's WebKitGTK 2.52.6
has no such problem. Omarchy is popular in Matt's circle, so Omarchy and Arch
users get a package that uses the system's WebKit.

**How:** the program inside each release's `.deb` already runs on Arch against
the system's libraries, so the package repackages it (`packaging/arch/`); there
is no separate Arch build. It is served from a pacman repository on the `arch`
GitHub release, a pre-release so the in-app updater's `releases/latest` never
points at it. Omarchy's Update runs `pacman -Syu`, which checks every
repository, so new versions arrive with system updates. The repository only
changes when a release is **published**, keeping "publishing is a person's
click" true for pacman users.

**Signed.** A dedicated Linger packages OpenPGP key signs every package and the
database (fingerprint `A539799132574CE3EB51B01AB5FA9838135B10DF`). Its public
half is `packaging/arch/linger.asc`; the private half is the `ARCH_SIGNING_KEY`
secret, with an offline backup Matt keeps. Losing it means a new key that
everybody trusts again; leaking it means somebody could sign packages that
pacman installs as Linger.

**Not the AUR, yet.** AUR registration was closed on 2026-09-25. The same
recipe can be published there as `linger-bin` when it reopens.

## Decided — voice goes through a forwarding server built into Linger

**Matt, 2026-09-25 (#197); built on `feat/197-voice-forwarding`, not yet
shipped.** Every voice room goes through a forwarding server (an SFU) rather
than a full mesh, small rooms included: one install for every host, one voice
path to test, and room for a raid night of twenty. #197 left open whether that
server is LiveKit beside Linger or part of Linger itself.

**Part of Linger.** `crates/linger-sfu` forwards audio with `str0m`, a sans-IO
WebRTC library, inside `linger-server`:

- **Nothing new to run.** A host adds one UDP port (3479) and their public IP
  (`LINGER_VOICE_ADDRESS`); there is no second service with its own keys,
  config and upgrades. LiveKit would be a container that has to be kept in
  step with Linger, and a protocol the desktop engine would have to speak
  through LiveKit's own client library, which brings Google's C++ WebRTC.
- **Audio only is small.** No video, no simulcast, no bandwidth estimation
  worth the name: the server passes Opus packets on without decoding them.
  The desktop engine keeps `webrtc-rs`, its devices, Opus and speaking
  detection; only the mesh gives way to one connection to the server.
- **The server drives negotiation,** so the client only answers and two
  offers never cross on one connection. (Across a restart they can, and the
  server ignores an answer that isn't for the offer that's out, #1015.)

**What it costs.** The server now carries voice, so a host could listen
(SPEC §4.14 says so; #200 is the layer that stops it), and the server image
grows by `str0m` and its pure-Rust crypto. Mesh stays for old clients and for
servers that don't set `LINGER_VOICE_ADDRESS`, until every client forwards.
(It went on 2026-09-28: see "the previous client and mesh voice are gone".)

**Before it ships:** the real-network check (four people, four networks, an
hour), a server restart mid-call, and a client that loses UDP and has to come
back through TURN.

---

## Decided — status pictures are gone

**Matt, 2026-09-27 (#269),** after a friend couldn't add one. A status had one
optional picture (SPEC §4.6, 512 KB, shown at 400×200). It is removed from both
clients and the server. A status is words: the line, the three short fields
and the away message.

Three reasons:

- **It was broken.** Settings uploaded the picture as soon as it was picked,
  and the form's clean-up for an unsaved upload fired every time the Settings
  window redrew, which is at least once a minute and on every change on the
  server. The upload was deleted before Save, and the server answered "That
  image isn't on this server." It was worst on a busy server.
- **Nobody would see it.** The Buddy list client, the app since 0.4.0, never
  drew one. The person card shows the line, the away message and the three
  fields. Only the previous client's status card drew the picture.
- **Rooms do it better.** A photo posted in a room is seen without opening
  anybody's card, can be replied to, and is kept in Media (SPEC §2, "keep the
  artifact"). A status picture was overwritten and gone.

**Compatible with older apps.** `image_id` and `image_url` stay in
`UserStatus` and are always null. `PATCH /me` accepts an `image_id` and
ignores it, so an older app saving a status with a picture gets no error. A
migration clears every picture a status held; the files are then uploads that
never became a message, and the sweeper takes them after the expiry window like
any other. It no longer spares files a status names. Taking the two fields off
the wire is a later protocol change, for when no older app is left.

---

## Decided — status fields get labels you choose

**Matt, 2026-09-27 (#270).** A status had three fixed fields: Listening to,
Reading and Working on. A friend who mostly plays games had no "Playing", and
a web address in a field was text you couldn't click.

- **Three fields at most, each a label and a value.** The label is picked
  from Listening to, Reading, Working on, Playing and Watching, or typed
  ("Your own…", about 24 characters). The value is 80 characters, as before.
  Still a small card, not a bio (SPEC §4.6): no icons or emoji per label.
- **Web addresses open.** A web address in a value opens in the browser with
  the same rules and safety as a link in a message. Nothing else in a value
  is a link. A bare name only counts with a path or `www.` (`github.com/you`,
  not `main.rs`), because a file name looks exactly like a web address.
- **Older apps keep working.** Statuses still carry `reading`, `listening` and
  `working_on`, filled from the fields with exactly those labels. A save from
  an older app changes only those three fields, in place, and keeps the
  others; a value that would make a fourth field is refused, since that app
  can't show the field it would push out (PROTOCOL §5). A migration turns the
  old three columns into fields, so nobody's status changed on update.

---

## Decided — dark only, no light theme

**Matt, 2026-09-28.** The Buddy list client shipped dark only, with a light
version left as an open question (parity decision 2, 2026-09-26). It's closed
now: "We can scrap the light theme from the spec. I think we're going to pass
on that." The app is dark only, and no light version is planned.

**Reversed, 2026-11-26.** Matt saw Daylight, a light theme, mocked up with
the other app themes and said all six "should all be in" (#963, "app themes
named after the icon looks" below). It shipped in #965, so Linger is no
longer dark only: Daylight is one of six themes, picked per device, and the
other five are dark.

The previous client (`LINGER_CLASSIC=1`) had its dark, light and
follow-the-system choice, and `linger-core`'s palette carried the light
lightness it used. Both went when that client was deleted (#306). Evening
warmth is a separate question and still waits for an evening version of the
new colors.

---

## Decided — the previous client and mesh voice are gone

**Matt, 2026-09-28 (#306).** "The new UI is awesome, so I think we can get rid
of the old one now. And the old voice option that was a mesh network is no
longer needed since the new one is performing well." Two parts, two PRs.

**The previous client.** The Buddy list client has been the app since 0.4.0, and
the previous client had stayed behind `LINGER_CLASSIC=1` for three releases
as a way back. It's deleted, with everything only it used:

- **The window chooser.** The shell always opens the Buddy list;
  `LINGER_CLASSIC` does nothing. The list window's size and frame are in
  `tauri.conf.json`, not patched in at startup.
- **Its screens, styles, test pages and browser tests,** and the parts of
  `client/src/lib/` only its screens called. What the windows share stays in
  `lib/`, as logic only; `discipline.test.ts` keeps it that way.
- **The light palette** in `linger-core`, and the theme picker the new
  client's Settings could draw but never did.
- **Its checks.** The packaged audio checks keep testing sound inside the
  installed app, now on the Buddy list; their layout part measured the
  previous client's screens and went with it. The new client's start-up in
  the packaged app is `linux-next-check.mjs` and `windows-next-check.mjs`.
  `scripts/desktop-check.py`, the three-person walk-through that drove the
  previous client's screens, is retired; a Buddy list version is T-1820.

Before deleting its browser tests, each one was checked against the new
client's. Where a behavior had no test there, one was added: sending before
the server answers, push-to-talk letting go when a window loses focus, the
picture viewer, whole tooltips on the voice bar, the focus ring after a mouse
open, keeping your place through a resize, rows re-rendered while scrolling,
nothing moving when somebody talks, the 80-character line, and a few in the
message box, knocks and Settings.

**Mesh voice.** Voice through the server (#197) shipped in 0.4.1 with the mesh
kept as the way back, and has carried every call since. The mesh goes:

- **Voice needs forwarding.** A server without `LINGER_VOICE_ADDRESS` carries
  no voice. It refuses every join, says so at startup, and says `voice: false`
  in `GET /server`, so the app shows "Voice isn't set up on this server"
  rather than a call nobody could hear. The host guide makes forwarding part
  of the normal setup.
- **Apps before 0.4.1 can't join voice.** They spoke only the mesh. A join
  from one is refused, and the room carries on as it was. Apps 0.4.1 to 0.4.3
  keep working: they are forwarded even if their old switch said the old way,
  and the server keeps marking every seat `forwarded` because they read it.
- **Gone:** the mesh in the desktop engine, `voice.signal` on the wire, the
  server's fallback and its room-wide "go the old way" rule, and Settings'
  Voice through the server switch. A room holds 25, everywhere.
- **Kept:** the relay (TURN), which forwarding uses to reach people on
  networks that block UDP. The audio tests that ran two engines over the mesh
  now run them through the real forwarding server.
- **An older server** that still puts a room on the mesh leaves this app's
  seat unmarked; the app leaves voice and says the server needs an update.

---

## Decided — the server image is x86-64 only

**Matt, 2026-09-28.** The server image was built for x86-64 and ARM64, so a
Raspberry Pi or an ARM cloud server could host. The ARM64 half was built under
emulation on GitHub's x86-64 machines, which took 77–83 minutes of every
release, against about five for x86-64, and publishing waited on it. "I don't
think anyone I know is going to be running this on a Raspberry Pi... I think
we should consider not supporting that, especially if it speeds up our release
times because it's painfully slow."

- **From 0.4.5 the image is x86-64 only.** 0.4.4 and every image before it
  stay on ghcr for both. `image.yml` builds `linux/amd64` for tags, pull
  requests and manual runs alike, with no emulation step.
- **An ARM host** pulling `latest` after 0.4.5 gets "no matching manifest for
  linux/arm64" and keeps running what it has; pinning
  `ghcr.io/itsmattguenther/linger:0.4.4` in `compose.yaml` keeps it on the last
  image built for it. The 0.4.5 release notes say so.
- **The host guide** asks for an Intel or AMD machine, and `compose.yaml` says
  the same.
- **Not taken:** building ARM64 on GitHub's native ARM runners (free for public
  repositories), a second job pushing by digest and a manifest joining the two.
  It would have kept ARM in minutes, not an hour, but for hosts nobody has. If
  one turns up, that's the way back, not emulation.

## Decided — Linger is for people who know each other, not for eight

**Matt, 2026-09-30.** SPEC §2 said Linger was built for "a dinner party of
eight", and the README said the same. It read as a ceiling on who the product
is for, and that stopped being true: voice rooms go through the host's server
and hold 25, and groups like a game guild are bigger than eight. "Who am I to
be the arbiter of how many people you're allowed to put in your room? It's
yours. Maybe you want to use it for a hundred people, or maybe you just want
to use it for five people." And: "the dinner party of 8 language needs to go.
We're beyond that."

- **The thesis is who, not how many.** Discord is built for strangers; Linger
  is built for people who already know each other. The anti-goals stand as
  they were. No roles, no `@everyone`, no counts: they are about how people
  treat each other, not about a headcount.
- **How many people a server holds is the host's call.** There is no cap on
  members, and none is added.
- **A limit that remains is what the software carries today**, not a verdict
  on group size. A voice room holds 25 because the forwarding server sends
  every voice to every listener, all on one thread. Forwarding only the people
  talking is what would lift it. That, a load test for servers of 50–60 and
  hardware guidance for hosts are #197.
- **Group DMs stay at two to eight.** The ceiling no longer leans on §2: a DM
  has no host and fixed members, so a bigger group is a room.
- **Earlier entries here and the task archives** say "eight" in places. They
  are records of their time and stay as written; the decisions in them stand.
- Changed together: SPEC §2, §4.12, §4.13 and §7, the README, the buddy list
  design, the idea form, and code comments that argued from "eight friends".

## Decided — the list is the one window, and conversations unfold beside it

**Matt, 2026-09-30 (#337).** A friend asked for the chat window to dock onto
the buddy list, so the two would move as one. On 2026-09-29 that was planned
as a third choice in Settings → Windows. Starting it, Matt asked two
questions: whether a third way of opening conversations would be harder to
keep from breaking, and whether the list should simply become the core
window, with the rest of the app unfolding from it and folding back to just
the list, which would also look nothing like Discord. He looked at a mockup
of it at real size and decided:

- **The docked window is the design, not a third choice.** Conversations
  open as tabs beside the list, in the list's own window, and the separate
  chat window of tabs is gone. A third choice would have kept every branch
  between the two old ways and added a third to each: where a conversation
  opens, which room you count as in, when the chime keeps quiet, what closing
  does. Replacing the tabs window instead deletes its fiddliest code, the
  catch-up it needed when it opened and the ten-second queue of
  conversations the list kept for it (`next:opens`).
- **"Each in its own window" stays**, for tiling desktops and several
  monitors. Pop-out is the same kind of window, so it costs little.
- **Media and Search become tabs beside the list too**, in the same pull
  request.
- **The fold button is at the conversations' left edge**, not beside the
  gear as the first mockup drew it: folding shrinks the window, and a second
  click on a button beside the gear landed on the list's close button, which
  sends Linger to the tray. Folding takes the edge button away with the
  conversations. Unfolding is a button beside the gear, neutral rather than
  the lamp: in amber it read as a notification (Matt, trying it the same
  day), since amber is what a DM nobody has read is lit in.
- **The line between the list and the conversations drags** (Matt, the
  same day): the list's width, kept on this computer, with the window
  staying its size. The kit's `Splitter` draws it.
- **Not taken:** gluing two windows together (impossible on Wayland, wobbly
  on Windows) and two webviews in one window (Tauri still marks it unstable,
  and WebKitGTK is its weak spot). Both are in #337.
- **What it costs:** messages are now drawn in the window that holds the
  keyring and the connections. `docs/design/architecture.md` ("Windows and
  their roles") says why that's acceptable and what would change it.
- **On a tiling desktop** the desktop sizes the window, so it can't grow or
  shrink by itself. Too narrow for both, the conversation takes the window;
  a slim list there means floating the window, which is the desktop's
  setting, not Linger's (don't fight the desktop, #226).

## Decided — the AppImage brings its own decoders for shared videos, trimmed

**Matt, 2026-09-30 (#358).** A video shared in a room played without sound on
Omarchy. Linux plays media through GStreamer, and the sound in most videos
(AAC) and their picture (H.264) need its libav plugin, which Linger's packages
never asked for. #362 made the Arch, Debian/Ubuntu and Fedora packages ask the
system for it: about 100 KB on a computer that already has FFmpeg. The
AppImage couldn't be fixed that way. It carries its own GStreamer, copied from
the machine that builds it, and ignores the computer's, so its users had
nothing to install.

- **The AppImage carries the libav plugin**, over the 2 MB line AGENTS.md
  asks about first: shared media is half of what Linger is for.
- **On a trimmed FFmpeg, not Ubuntu's.** Ubuntu's FFmpeg is built with
  everything, and bundling it made the AppImage 45.3 MB bigger (109.0 to
  154.3 MB, in the package check's debug build): an H.265 encoder, a ham radio
  codec, speech synthesis voices and a maths library, none of which plays a
  shared video. Matt chose the trimmed build when he saw the number.
  `scripts/appimage-ffmpeg.sh` builds FFmpeg 4.4.2, the release Ubuntu 22.04's
  plugin was built against, with the H.264, H.265, AAC and MP3 decoders: 4 MB,
  and the AppImage grew 1.4 MB (to 110.4). The source is ffmpeg.org's tarball
  against a pinned checksum, and no GPL parts are enabled, so it's LGPL.
- **What the trimmed build doesn't play in the AppImage:** AV1, and older
  formats such as DivX. WebM (VP8, VP9, Opus, Vorbis) never needed libav. The
  other packages use the system's full FFmpeg.
- **Checked every build:** `linux-audio-check.py --video` plays an H.264 and
  AAC clip in the packaged AppImage and listens for its sound, and
  `appimage-ffmpeg-check.sh` fails an AppImage carrying the build machine's
  FFmpeg instead of the trimmed one.
- **Worth knowing:** the AppImage now ships an H.264 decoder itself, where
  the other packages leave that to the system and Windows to Microsoft. H.264
  is still under patents in some countries; plenty of free apps' AppImages
  carry the same decoder.
- **The `.deb` recommends the plugin rather than requiring it** (#377, before
  0.4.5 shipped). Updating inside the app installs the new `.deb` with
  `dpkg -i`, which fetches nothing: a requirement the computer lacks leaves the
  package half-installed, the update failed, and apt refusing everything until
  `apt --fix-broken install`. A fresh `apt install` brings recommendations
  anyway, and an in-app update leaves it to the user guide's one command. The
  same holds for anything the `.deb` wants in future, and
  `scripts/package-deps.test.mjs` fails on a new requirement.

## Decided — the list is places and people: a DM lives on its person

**Matt, 2026-09-30 (#351).** The DMs and People sections felt fragmented, and
he couldn't put his finger on why. Put into words, it was that the list was
sorted by what Linger stores (rooms, DM conversations, members) rather than
how you think of your friends (places and people). So every friend was in it
twice: a DM row with a dot and a plain name, and a People row with their
styled name and status. The two looked different and did different things
when clicked. Mockups at real size compared three ways out; he chose the first
"as a great start to test this out", and settled its two details the same day.

- **One row per friend.** A one-to-one DM has no row of its own; it lives on
  its person, whose row is lit while they've written something you haven't
  read (#291). A lit person shows even in a folded group, with their name as
  they styled it: the light says it, not bold.
- **The people you're talking to come first** in each group: whoever wrote to
  you, then whoever you've talked with most recently, then everyone else.
  Matt: so you don't lose the people you're DMing in a sea of people you
  aren't, which matters more as servers grow (#197).
- **Clicking a friend opens them beside the list,** their card as the DM's
  header over your conversation. The tab is a preview until you type in it:
  the next person you open takes its place, so looking around doesn't pile up
  tabs. Hovering a row shows their whole status. The list marks what's
  showing beside it.
- **Group DMs sit with the rooms,** after the server's own: a group DM is a
  small private room. The + on Rooms starts one.
- **Their card on its own** still opens from a name in a conversation or the
  voice bar, and from a small card button on their row next to Knock, for a
  look at their fields without opening a tab. That button wasn't in the
  mockups; it replaced the row's Message button, which a click now does.
- **Not taken:** keeping DMs but only while something's live (every friend
  still twice, exactly when it matters, and rows coming and going under you),
  and DM rows showing the last line (still twice, and private words on the
  screen pull at you like an inbox).

---

## Decided — the phone app: text first, and nothing wakes it

**Matt, 2026-10-02 (T-1601, #253).** Mobile comes off the backburner, and the
question that blocked it since 2026-08-28 is answered: **no push.** He took
eGGnogSC's proposal on #253 over his own brainstorm of 2026-09-26, which had a
`mobile` presence state and generic notifications ("something new on
<server>"). SPEC §4.15 is the rule; this is why.

- **A real app on iPhone and Android,** from the same Tauri 2 code as desktop,
  so the gateway client in Rust carries over. Not a phone-friendly website.
- **No push, no relay, no notifications.** Waking a closed phone app takes
  Apple's or Google's push service. Linger has no single company behind it, so
  every server would need the push keys, and they can't be handed out. The
  usual fix is one central relay holding the keys, and that is a company in the
  middle of every message's existence. Matt: no relay keeps "no company in the
  middle" true for messages and voice. The README's privacy section stays as it
  is. The cost is that a phone never buzzes; the app catches up when opened.
  *Reversed 2026-11-11: phones get notifications, through a relay that can't
  read them, below.*
- **No `mobile` presence.** A closed phone app is offline, which is the truth.
  Presence is where somebody is, not what they are holding (SPEC §4.3). It also
  avoids a protocol change: `PresenceState` has no catch-all, so an older
  desktop app can't read a value it doesn't know.
- **Uploads from phones: yes.** The server already strips location data from
  every image (SPEC §4.10).
- **Text first; voice only if asked for.** Matt had assumed phone voice would
  route through Apple or Google. It doesn't: it goes to the host's server like
  desktop voice, and only ringing a closed app would need push. It waits anyway.
  A phone on speaker needs echo cancelling the desktop app doesn't have, the
  work is weeks of real-phone testing (AGENTS "Where you will be wrong": audio
  devices), and of the rare times friends talk from a phone on Discord, Matt
  says "it sounds awful and it's not pleasant for anybody". It comes back if
  people using the phone app ask. *Reversed 2026-10-19: voice rooms on the phone,
  below.*
- **No mobile branch.** Phone work lands on `main` in ordinary short branches,
  with desktop-only code (tray, updater, keyring, voice) switched off for phone
  builds. Nothing ships to a phone until a phone build is added to the release
  workflow.

- **Phone backups leave Linger out.** Matt: the app's data stays out of
  iCloud and Google backups, the same reason as no push, applied to what the
  phone stores. He first wanted a setting to opt in, and dropped it on
  2026-10-03: building the Android side showed a backup would carry almost
  nothing. Sign-ins are encrypted to a key that never leaves the phone, so
  they can't move to a new one, and messages and pictures live on the server;
  what's left is a few preferences. A new phone signs in again.
- **Report and block, in both apps** (T-1605). Both stores require them in
  apps where people post things. Matt agreed to add them, and to the desktop
  app too if it made sense. It does: the server side is shared, and a report
  goes to the host, who reads it in whichever app they use. Matt sees them as
  an edge case among friends who trust each other, wanted only because the
  stores require them, so the rule is the least UI that does the job. He
  approved the shape from mockups on 2026-10-03: Report is the last item on a
  message's actions and behind a ··· on a person's card. The host sees who
  sent a report, since everyone knows everyone anyway. A blocked person's
  messages each become one grey line, "From Dex, who you blocked · Show",
  rather than vanishing, because in a small room a reply to a message that
  vanished reads as somebody talking to nobody. The host learns of a report
  from one lit row in the list, never a count.
- **On the phone, one screen at a time, like Discord** (Matt, 2026-10-03).
  Tabs on a phone were awkward. Phone chat apps have settled on a pattern
  people already know: the list is home, and a conversation, Media or Search
  opens over it, full screen, with ← Back. Matt picked that, with Media and
  Search staying at the foot of the list. Nothing on a phone may reach past
  the screen's edge or scroll sideways.
- **The phone identifier is `io.github.itsmattguenther.linger`.** Matt left
  the name to the session. A store never lets it change after the first upload,
  so it has to be one nobody else can already hold. Linger owns no domain, and
  by convention `com.linger.*` is for whoever owns linger.com. A name built
  from the GitHub address is the open-source convention for that case. Desktop keeps
  `com.linger.desktop`.
- **Android first, Apple after** (Matt, 2026-10-03). Matt has no iPhone, and
  Apple costs $99 a year to Google's $25 once. So the phone app goes out on
  Google Play first, with Matt paying the $25, and only once it has worked
  well there does it go to Apple. Until then the iPhone build only keeps
  compiling in CI, and the iPhone-only checks (swiping back, iPhone photos)
  wait with it. *Since then:* Matt's Apple Developer membership came through,
  and the iPhone app went to friends through TestFlight from 0.5.1
  (2026-10-20), beside Play's internal test. Friends with iPhones have tested
  it since, swiping back and photos included (#697, #785). Getting the app
  to other people (T-1604) waited until report and block were done and Matt
  said go.
  *Reversed for the stores (Matt, 2026-11-19):* the App Store comes first,
  after 0.5.5 (#779). A new personal Play account must run a closed test
  with at least 12 testers opted in for 14 days in a row before it can
  publish, and Matt doesn't know 12 people on Android to ask. Apple has no
  such wait. Play's closed test waits until he has the testers, and the
  `.apk` on each GitHub release stays until then (#773). Apple approved 0.5.5,
  and it has been in the App Store since 2026-11-25.
- **Friends first, from the release page** (Matt, 2026-10-03). Report and
  block were done and every Pixel check had passed, so Matt said go, for the
  quick path first: a signed `.apk` on each GitHub release, which an Android
  friend downloads and installs (Matt's wife is the first). No Google account,
  no review, no wait. It doesn't update itself; each release installs over the
  last because all of them are signed with the same key
  (`scripts/android-key.sh`, checked against a committed fingerprint before
  and after every build). Google Play stays the next step, and can take that
  same key, so a phone that installed from GitHub keeps updating from the
  store. Its slow part is a new account's 12 testers for 14 days.

A phone app updates on its store's schedule, not ours, so phones will often be
a version behind their server; how far back compatibility goes is #315.

## Decided — voice messages: a clip you record, hear back, and choose to send

**Matt, 2026-10-03 (#401).** Record a voice message in the message box and send
it, on the desktop and, later, the phone. Discord offers it only on phones.

- **A toggle, never press-and-hold, and Stop never sends.** A finger slips off
  a hold and sends half a thought, and apps that send on stop send accidents.
  You hear it back, then Send or Discard.
- **SPEC §4.14 says "Voice rooms are never recorded".** It used to say
  "Nothing is recorded, ever", meaning rooms. A voice message is a clip you
  record of yourself and choose to send, like a file: nobody else is in it.
  The promise about rooms is unchanged. Matt agreed to the wording
  (2026-10-03): "It's no different than if I recorded an audio clip of
  myself in Audacity and then uploaded it to the chat as an audio file."
- **Opus in WebM, made on the computer, never converted by the server.**
  Chromium and WebView2 play it, WebKitGTK does through the GStreamer plugins
  the packages already depend on, and Safari's WebKit does from Safari 15.
  The browser tests play a real recording in Chromium and WebKit. So there is
  no ffmpeg step on a small host. AAC wouldn't play on Linux without a decoder
  (#358).
- **The desktop app records in Rust**, from the microphone voice already opens
  in the device's own format (`src-tauri/src/clip.rs`, #398), and the page puts
  the packets in a WebM file (`client/src/lib/webm.ts`). WebKitGTK's own
  recording isn't something to lean on, and this way every desktop records
  the same file. The phone records in the page instead (`app/chat/recorders.ts`,
  Matt, 2026-10-03: "the plan was for it to be both"): the web view's own
  microphone, with the phone's echo cancelling and noise suppression, encoded
  by WebCodecs as Opus at the same 64 kbit/s, into the same file writer. The
  shell has no audio code on a phone, and the web view already asks Android
  for the microphone when a page wants it. The app asks for `RECORD_AUDIO`
  only then: the first time Record is pressed. The iPhone's web view (WebKit)
  has no track processor for sound, so there an audio worklet reads the
  microphone (`app/chat/micWorklet.ts`, #687), and WebCodecs hands it to
  Apple's own Opus encoder, from iOS 26. An older iPhone offers no
  microphone button rather than a WebAssembly encoder in the bundle.
- **Five minutes at most**, about 2.4 MB at 64 kbit/s, Discord's default for
  a voice (Matt, 2026-10-03, up from 32: a message is heard again, so it gets
  more bits than a live call; voice rooms stay at the encoder's own rate). It
  stops by itself and says so, and the clip is kept to hear back and send.
- **On the server it's an ordinary audio file.** `audio/webm` joins the audio
  types; the sniffer calls every WebM a video, so one declared as sound is
  taken as sound. The app shows one named `Voice message.webm` as a voice
  message. Nothing on the wire changes.


## Decided — being in a room's voice is being in that room

**Matt, 2026-10-04 (#420).** A friend talking in #general's voice with a game in
front of him had Linger behind it, so the 90-second clock took him out of the room
and the ten-minute one made him idle: #general showed voice bars and no dot for him,
and People said "idle" while he talked. That's backwards; being in a room's voice is
the most present anybody is.

- **His dot shows on the room for as long as he's in its voice**, and People says
  "in #general". Idle doesn't apply while he's in a room's voice. An away he chose
  still shows, because he said so.
- **Reading another room while talking in one, he's in both** (Matt's call). Both are
  true. People names the room he's talking in.
- **It's drawn, not sent.** Every app already gets the server's voice lists, so the
  list counts them (`occupantsOf`, `shownState` in `lib/roster.ts`); no presence frame
  changes, nothing on the wire changes, and it works for people on older apps, since
  only the one looking needs the update.
- **A DM's voice isn't a room.** Being in a DM is being around (§4.13), so a DM call
  doesn't put anybody "in" anything.

## Decided — the host can take somebody out of voice

**Matt, 2026-10-04 (#423).** A friend walked away from his desk with his headset on
and unmuted; in a bigger room a blaring microphone like that takes the call over, and
all anybody could do was turn him down for themselves.

- **The host takes somebody out; nobody mutes anybody.** Matt chose taking out over a
  Discord-style server mute: it ends the problem, can't leave anybody stuck muted, and
  keeps "nobody can turn your microphone on". Their app leaves the call as if they'd
  pressed Leave and says the host took them out. Not a ban: they can join again.
- **From the voice bar or their card.** Their chip's volume card has **Take out of
  voice** for the host, and so does their card's **···**, which works when the host
  isn't in the call.
- **Older apps can't bounce back.** The server ends the person's seats and announces
  the room's `voice.state` without them; every app since 0.4.1 leaves on that, and a
  restart without a seat is ignored. The new `voice.removed` only says why.

## Decided — a co-host, for when the host is away

**Matt, 2026-10-04 (#424).** This reverses part of "No host transfer" (*the
host's side*, 2026-08-21). When the host is away, nobody else can handle a
report, take somebody out of voice (#423), or remove somebody who shouldn't
be there. "Stand up a new server" is too big an answer for a week's holiday.

- **One switch per person, `is_cohost`.** Only the host turns it on or off,
  from the person's card. Never on the host, never on yourself. The host
  stays the host: `is_host` still can't be handed to anybody.
- **A co-host can do everything the host does in the app:** rooms (make,
  edit, archive), the server's name and color, reports, removing and
  restoring members, deleting messages, revoking invites, and taking
  somebody out of voice.
- **Two exceptions, and only two.** A co-host can't make or clear co-hosts,
  and can't act on the host: remove them, take them out of voice, delete
  their messages or revoke their invites.
- **Reports go to the host and every co-host, except a report about a
  co-host, which that co-host never sees or closes.** The person reported
  isn't told, so they mustn't learn who reported them; the host sees every
  report, so none goes unread.
- **Running or updating the server machine** stays with whoever runs it.
  The app has nothing to do with that, so the server's version in Settings
  is the host's alone.
- **Taken out of voice, the strip says "You were taken out of voice."**
  rather than "The host took you out" (#423), since a co-host may have.
- **Removing a co-host ends it.** Letting them back in brings back a member,
  as a restore never undoes everything (*the host's side*, above), and only
  the host can make them a co-host again.

This is one switch with a fixed meaning, not roles. The anti-goal "a
role/permission matrix" (SPEC §2) still stands, and this must not grow
toward it: no other levels, no per-power switches, no second kind of
co-host. A request for any of those is the matrix in its first disguise.


## Decided — a voice room holds a raid: 60, and silence isn't sent

**Matt, 2026-10-04 (#197).** A WoW raid of 40, about 50 in one voice room, in a month,
on Matt's DigitalOcean droplet (1 vCPU, 2 GB, New York).

- **Silence isn't sent.** Every app used to send 50 packets a second of silence
  (muted and push-to-talk included), and the server copied each to everybody: at 50
  people about 120,000 packets a second through one thread. Discord's apps send only
  while you talk (five silence frames, then nothing), and now Linger's do too: Opus DTX
  on the live-voice encoder, and its "still here" frames left unsent as well. Listeners'
  talking lights go out after the usual 300 ms pause with nothing arriving.
  **Its catch** (#462, found in 0.4.9): the listening app had kept a little slack
  queued only because silence kept arriving. Without it every sentence started from an
  empty queue, and one packet arriving late put a crackle in the first word. A voice
  now starts again after a pause with 60 ms held back (`CUSHION_MS`), added only where
  the last frame was quiet, so it is never heard.
  **60 ms wasn't enough** (#470: 0.4.10 still garbled the start of sentences): before
  0.4.9 that slack grew to whatever a connection needed, since every late packet left
  the queue that much further behind for the rest of the call. A fixed amount, reset in
  every pause, is right for one connection and too little for the next. So the
  listening app now learns it per person: how late their packets come against the
  first of their sentence, the latest one at once, let go at 2 ms a second of their
  voice, and their next sentence starts that far behind and 20 ms more, from 60 to
  150 ms (`Lane::late_ms`). Their own clock tells a pause from a late packet: a gap in
  the timestamps is frames their app never sent (`Sink::resume`). A packet later than
  the head start still leaves a gap, and it fades out and back in over a millisecond
  or two instead of stopping dead, which is two clicks. Each such gap is printed to
  the app's own output (stderr), so a real call shows whether it still happens.
  Checked offline first: the start of a sentence decodes clean (the first packet after
  a pause is bit-for-bit what it would have been with silence sent, and concealing or
  resetting before it only made it worse), and silence detection doesn't cut off the
  start of words. Lateness was what was left.
  **That was wrong, and the real cause was ours** (#470, 2026-10-10). Matt: it was
  everybody, at the start of every sentence, on wired fiber too, and never on Discord.
  The head start was added wherever the last frame was quiet, and the first syllable of
  nearly every sentence is quiet (below `level::THRESHOLD`, about −36 dBFS). The output
  device takes its chunks on its own clock (PipeWire 512 samples, against 960 a frame), so
  every so often it had taken a little more than a frame's worth when the next frame came;
  that frame found the queue just under the head start and was given silence first. A
  millisecond or several of nothing, cut into the rising voice, frame after frame until it
  was loud: the crackle, on a perfect connection. Measured with real speech through the
  live encoder and the real queue and output callback: 13 to 51 cuts across six sentences
  before, depending on the device's chunk, and none after. Silence is now added only where
  there is silence already: before somebody's first frame, after a pause by their own
  clock, after nothing to play for longer than any frame is late, or once the queue has
  run dry, and then it is topped up behind the gap, so it can't run dry frame after frame.
  Never because a frame sounded quiet. The learned head start, the fades and the gap log
  from the first attempt stay: they answer real lateness, which still happens.
- **60 a room**, and the answer to the server's offer may be 128 KB: it grows a few
  hundred bytes for every other person, and at 50 a stand-in's was 42 KB, past the old
  16 KB, which would have shut the last people into a raid out.
- **The forwarding loop takes every waiting packet in one turn** and gives the time only
  to connections that are due; it used to walk every connection for every packet.
- **A bug the load test found: a room filling at once could cut somebody off.** `str0m`
  names each new m-line with a random three-character mid and checks it against the
  agreed ones only, not the others in the same offer. A newcomer's first offer adds one
  for everybody there, so at raid size two sometimes matched, the app refused the offer
  as reordered, and that person heard nobody: about one 60-person join in ten. The
  server now throws such an offer away and draws again (`negotiate`); 40 joins of 60
  without one since, and `a_room_filling_at_once_never_names_an_m_line_twice` checks
  every offer.
- **Measured** (`crates/linger-sfu/tests/load.rs`, on a fast desktop core): 50 people
  with 3 talking went from 74% of a core and 68% heard to 24% and all heard with
  silence unsent, and 10% with the loop change; 60 with 5 talking, 17% and all heard. The droplet's shared core is slower: a test against it decides whether raid
  night wants a temporary second core.
- **Measured against a droplet** (2026-10-05, `crates/linger-server/examples/voice_load.rs`):
  a throwaway `s-1vcpu-2gb` in nyc1, the plan the raid's server is on, running the
  server in Docker, with 50 stand-ins on a home desktop reaching it over the internet
  through sign-up, the gateway and UDP. Its shared core is about eight times slower per
  packet than the desktop's: 50 people with 1 talking took 66% of it, 3 took 81%, 8 took
  97%, and packets ran late whenever a neighbour on the same host took CPU. `perf` put
  nearly all of it in `str0m`'s bookkeeping per m-line; each connection carries one
  m-line per other person, so every packet passed on is a walk over fifty.
- **Three changes to the forwarding loop**, each measured on that droplet (50 people,
  1 / 3 / 8 talking, share of the core):
  - Only connections something reached are asked what they have to send: 66 → ~50,
    81 → 76, 97 → 96.
  - A connection asking for a moment already past is given the time at once, in the
    same pass. Without bandwidth estimation `str0m` sends one packet and then asks for
    exactly that, and it turns voice handed to it into packets only when given the time,
    so it gets the time once before it is asked: → 37, 62, 88.
  - **Nothing is held back past a gap** (#438). By default `str0m` held a voice for up to 15
    packets (300 ms) after a missing one, waiting for it, so one packet lost on a
    talker's way in stopped them for the whole room and then arrived in a lump the apps
    could only throw away. At 60 people with 8 talking the server fell into it and
    stayed there: 78% heard, a steady 300 ms late, a sixth of what came in dropped.
    `set_reordering_size_audio(0)` makes that 99% heard and 80 ms (the trip from the
    desktop and back alone is 48 ms). Each app covers gaps and reorders itself: it
    conceals a missing frame and drops one arriving after its place was played, both
    read from the timestamps the server keeps, since it numbers packets afresh. Until
    #462 (0.4.10) it played a late one backwards instead. Since #655 the last missing
    frame of a gap is rebuilt from the copy the packet after it carries (Opus's in-band
    FEC), not guessed at.
- **Where that leaves one shared core**: 50 people with 3 talking about 65%, with 8
  about 90%; 60 with 8 talking 96% and 5% of packets late. Ten people on an app from
  before 0.4.9, sending silence, take 50 with 3 talking to the limit (95% heard), so a
  raid wants everybody updated. Bigger droplets measured with the first two changes:
  the forwarding is one thread, so a second core only takes the kernel's share of the
  work; premium AMD (`s-1vcpu-2gb-amd`) ran it about 15% faster than the regular core.

## Decided — voice sounds better: 128 kbit/s up to twenty, 96 from twenty-one

**Matt, 2026-10-04 (#431, part of #197).** Friends asked for better-sounding voice. Live
voice let Opus choose its own rate, about 51 kbit/s; voice messages were already 64.

- **The forwarding server's work doesn't depend on quality**, only on how many packets
  it passes on, since it never opens them. Measured with 50 people and 8 talking at once
  (`load.rs`, a desktop core): 16% at 64k, 15% at 96k, 21% at 128k, everybody heard in
  full each time.
- **What quality costs is the host's upload**: talkers × listeners × rate, about 150
  kbit/s a stream on the wire at 128k and 120 at 96k. Twenty people with eight talking at
  128k is about 23 Mbps; fifty at 96k, about 46; fifty at 128k would be about 59.
- **So: 128 kbit/s up to twenty, 96 from twenty-one, back to 128 at sixteen.** Twenty
  covers every ordinary evening at the better quality; a raid gets more than Discord's
  default 64, at a cost a droplet carries. The gap between twenty-one and sixteen keeps a
  room filling before a raid from flipping with every arrival. Matt asked whether 96 was
  possible past twenty rather than 64; it was, since the server's CPU is the same either
  way and the bandwidth fits.
- **The server decides, per room, on the offer.** A room's size changes only when
  somebody joins or leaves, and both already send everybody a new `voice.offer`, so the
  rate rides on it. Nobody sets it, and nothing shows it. Opus changes rate between one
  packet and the next, so nobody hears a room change.
- **Old apps and old servers are unaffected**: an app before 0.4.9 ignores the field and
  sends at Opus's own rate; a new app on an old server gets no field and does the same.
  An app never sends above 128 kbit/s or below 16, whatever a server asks.
- **Silence still isn't sent at the higher rates**: Opus encodes them differently, so
  that was checked rather than assumed (`at_every_room_s_quality_talking_is_sent_and_silence_isn_t`).

## Decided — hosting from one settings file and a setup script

**Matt, 2026-10-05 (#440, part of #81).** Setting a server up meant editing
three files, typing the machine's IP in for voice, and running a `chown` whose
purpose nobody could guess: every one a place a first-time host went wrong.

- **Every setting lives in `.env`.** `compose.yaml` hands it to the server
  (`env_file`) and the Caddyfile builds its two names from `{$LINGER_DOMAIN}`,
  so a host never edits either, and a newer copy can replace the old one. An
  older `compose.yaml` with its settings inline keeps working; nothing makes a
  host move.
- **`deploy/setup.sh`** asks for the name and whether to run the relay, checks
  both names point at the machine before writing anything, writes `.env` with
  a fresh relay secret and a file pool that fits the disk, opens `ufw`, says
  which ports to forward when a router or a cloud network sits in front, starts
  the server and prints the setup link. It refuses a folder that already runs a
  server. It asks `api.ipify.org` for the public address, as the host guide
  already told hosts to do by hand; that is the one outside service it uses.
- **Voice's address comes from the domain.** Unset, the server looks
  `LINGER_DOMAIN` up once at startup and uses its first public address: the
  host already pointed the name at the machine. Private addresses are never
  chosen. The setting still wins, and `off` turns voice off on purpose. **This
  changes existing servers**: one with a domain and no voice address gets
  voice after updating to 0.4.9, which the release notes and `update.sh` say.
- **The image fixes its own data folder.** It starts as root only to give
  `/data` to `linger`, then runs the server as `linger` through `setpriv`;
  `reset-password` comes through the same door, so nothing is ever written as
  root. Starting as root at all was the cost, and dropping it straight away in
  a short, readable script is the usual way to pay it.
- **The deploy files on `main` still work with the image that's out.** The host
  guide downloads them from `main`, so they can't wait for a release:
  `setup.sh` writes the voice address and runs the old `chown` itself on a
  server image from before 0.4.9. *Since #507 (2026-10-10)* `setup.sh`, and
  the host guide's steps by hand, fetch `compose.yaml`, the Caddyfile,
  `update.sh` and `.env.example` from the newest release instead, so they
  never run ahead of the image. The rule still holds for `setup.sh` itself, which comes from
  `main` and has to work with the newest release's files.

## Decided — every emoji, Discord's shortcodes, and a server's own emoji

**Matt, 2026-10-05 (#359).** "A lot of my favorite emojis are missing… look at
what Discord is doing", with `:smiley:` shorthand, and hosts able to upload
their own, "not too much friction where people will never use it." Custom emoji
were on SPEC §6's "V3 or never" list; this is Matt's go-ahead, and §4.8, §4.17
and §6 change with it.

- **Every Unicode emoji, drawn by the system's font.** 1,914 of them (330 with
  skin tones), from Emojibase by `client/scripts/emoji-data.mjs`: about 245 KB,
  60 KB compressed, loaded the first time the picker or a `:` wants it. Bundling
  Discord-style pictures (Twemoji) would draw them the same everywhere but costs
  several MB, past AGENTS' 2 MB line, so it's not done (Matt: emoji looking a
  little different on each computer is fine, and the pictures would be bloat);
  an emoji too new for this computer's font is left out of the picker instead
  (`lib/emoji/support.ts` draws one emoji of each Unicode version on a canvas to
  find out).
- **Discord's names.** Discord took EmojiOne's shortcodes, which Emojibase keeps
  as JoyPixels'; GitHub's and Slack's are aliases. A finished `:smiley:` becomes
  the emoji in the box, so a message holds the emoji; a `:name:` that reaches a
  message anyway (typed before the list loaded, from an older app) is drawn as
  the emoji too.
- **A server's own: the host or a co-host adds, everyone uses.** No new kind of
  person: the same two who run the server's other Hosting sections. Upload is
  the ordinary upload path, so the server sniffs and re-encodes the picture as it
  does every image (GIFs stay animated, frame by frame); `POST /emoji` makes a
  finished upload into an emoji. Limits: 200 a server, 256 KB and 512 px a
  picture, names `[a-z0-9_]{2,32}`. The app shrinks a still picture to 128 px
  first and names it from its file, so adding one is choosing a file.
- **The message keeps `:name:`.** Search, export and notifications see the
  name; a removed emoji reads as its name; another server's app never draws
  this server's pictures. A custom emoji with a built-in's name wins on its
  own server.
- **A few emoji and nothing else are drawn big** (up to 27, as Discord does),
  a quarter smaller than first built: 30px glyphs and 36px pictures (Matt).
- **On the phone the picker spans the message box**, its emoji a finger's
  44px as everything tapped there is, as many across as fit; and it leaves
  the keyboard down until Search is tapped, since the keyboard would cover
  half of it.
- **Both ways across versions (#315).** An app from before ignores
  `emoji.update` and the new `ready` field, and shows a server's `:name:` as
  the words. A new app on an older server finds no `emoji` in `ready`, and its
  host's Settings → Emoji says to update the server rather than offering an
  add that would fail.
- **Not reactions**, while #168's trial has them out, and **never for sale**.

## Decided — the voice bar and the list at raid size

**Matt, 2026-10-06 (#197).** Chosen from mockups at real size of a 63-person server with
48 in one voice room (a private canvas, linked from #197). Before this, a voice bar of 48
would have been 48 chips, about 500px of a 900px window, and People 52 two-line rows.

- **The voice bar: seats and a crowd** (option A of two). Up to six people, nothing
  changes. Past six, six seats: you, then whoever just talked (`core/seats.ts`). A seat
  changes hands only when somebody without one starts talking, and goes to whoever
  spoke longest ago and isn't talking, so a chip never moves while its person talks and
  a seat stays with whoever just finished until it's needed. Everybody is a 6px marker
  in the crowd under them, ringed in the lamp while they talk (`MarkerCrowd`), and the
  crowd opens everyone by name, alphabetical, with a search box; picking somebody opens
  their volume card. Option B, everyone in a fold inside the bar, was turned down: open,
  it pushes the list up.
- **The voice line in a conversation** uses the same seats in the room you're in, with
  the chips it has room for. In a room you're not in, who's talking isn't known (you hear
  only your own room), so it shows the people you talk to first (`talkingFirstIds`).
- **The list: your people, then everyone else** (option B of three). Past twelve people
  here or away (`PEOPLE_SHOWN`), People shows the people you talk to (anyone whose DM
  with you has anything in it), here then away, and everyone else folds under
  "Everyone else" (`splitPeople`). Matt's reason: on raid night the busy room's own row,
  its dots and its talking, is what should show a full room and pull people in, not a
  sub-group of names under People. Turned down: grouping People by place (the room's
  crowd as its own folded group), and one line each with nothing folded.
- **A room's row shows up to sixteen dots**, up from five, as a folded server's header
  already does, so a full raid looks full. Still no number.
- **One line per person** is a setting in Settings → Appearance, off to start (Matt:
  some people will want a more minimal view). This is SPEC §4.7's one exception to "no
  Density setting", for the list only: conversations keep one layout. A person's status
  shows in a tooltip and in their row's accessible name. The phone keeps two lines.

## Decided — a room passes on its six loudest voices

**Matt, 2026-10-06 (#197).** The question was what happens on raid night when the boss
goes down and a dozen people cheer at once. Measured first, on a throwaway
`s-1vcpu-2gb` (the raid's plan; tor1, as nyc1 had none free) with 50 stand-ins at
96 kbit/s, as on 2026-10-05: 8 talking took 83% of its one core with 2.7% of packets late, 12 took 97%
with 9% late, and all 50 shouting pinned it, 97% of packets late, a median trip of
300 ms and listeners hearing about a fifth. Nothing crashed; the voice stopped being
usable. Matt: make it safe, pass on only the six loudest.

- **Six seats a room** (`linger-sfu`'s `floor`, `LOUDEST`). A free seat goes to the
  first voice that needs one. With six taken, a newcomer takes the quietest holder's
  seat only when it is 6 dB louder (`MARGIN`), a holder silent for 200 ms counting as
  silent (`QUIET`), and a seat is free again after 500 ms of silence (`HOLD`), so a
  voice is never cut off mid-word by one a little louder. Loudness is a short running
  average of each frame's level, started fresh after a pause.
- **The level is on the packet.** Every offer negotiates RFC 6464's audio level header
  extension, and the app from 0.4.9 sets it on each frame (`level::dbov`, decibels below
  full scale) along with whether its gate is open. The server never opens the audio.
  A voice without a level, from an app before 0.4.9, counts as the quietest: it still
  gets any free seat, and is the first left out when seven talk.
- **Silence is never passed on**, whatever app sent it: a packet of three bytes or fewer
  (`SILENCE_MAX`) holds no seat and goes nowhere. An app before 0.4.9 sending silence
  costs the server only its receiving now: 50 people with 3 talking, everybody else on
  an old app, took 16% of a desktop core against 7% on new apps (`load.rs`). On
  2026-10-05 ten old apps took a droplet to its limit; now they're just heard last.
- **Why six.** Six voices on top of each other already sound like a crowd, so a cheer
  still sounds like one, and a raid leader's call-out still finds a seat beside it. It
  caps the server's work and the host's upload at six streams to everybody: 50 people
  is about 34 Mbps however many talk.
- **Measured on the same droplet with the rule** (50 people): 8 talking 76% and 0.5%
  late; 12 talking 76% and 0.3–0.6% late, the six loudest heard in full; all 50
  shouting 77–82% and 0.6–5% late (the 5% with a neighbour taking 11% of the host),
  listeners getting over 90% of the six loudest. Upload 34 Mbps in each, against
  45 and 67 Mbps without it at 8 and 12.
- **Nothing changes on the wire for a listener**: a voice without a seat sends nothing
  for a while, as a pause does, and an old app hears the room as it always did.

## Decided — a room's message of the day, apart from its topic

**Matt, 2026-10-08 (#464).** A friend asked for mIRC's message of the day: a note at the
top of a room, set by the host, that also shows in the chat when it's set. Mockups showed
it three ways; Matt chose a strip under the header, and kept it apart from the topic: the
topic is what a room is about ("World of Warcraft news") and rarely changes, the message
of the day is what's happening now ("We will be meeting on Friday, Oct 9 @ 8PM CDT…").

- **Two fields, not one.** The topic stays the one line in the header. The message of the
  day is a strip of its own under it, whole, with who set it and when.
- **The host or a co-host sets it**, with `/motd` in the room's own box, the first `/`
  command, or beside the topic in Settings. Nobody else can; their box says who can.
  300 characters, so it stays a few sentences.
- **Folding is each person's, on each device**, kept by when it was set: folded stays
  folded through a restart (Matt: anything else annoys people), and a new one opens
  again for everybody.
- **Setting it is a line in the room** from whoever set it, so scrolling back shows when
  it changed and what it said. It can't be edited, since it says what was set then.
  Clearing it writes nothing.
- **It calls nobody.** No notification or sound, even when it names somebody, and the
  line never makes a room look new (it is never a room's `last_message_id`). A note
  everybody sees is fine; one that rings everybody is `@everyone`, which Linger doesn't
  have (SPEC §2).
- **Set aside:** the whole message behind a click in the header (too easy to miss), and a
  card at the top of the conversation (too easy to take for a pinned message, which
  anybody can make). No end date for now; `/motd` on its own clears an old one.

## Decided — a quiet line when somebody joins voice

**Matt, 2026-10-10 (#473).** When somebody joins a room's voice, people reading the chat
should see it, as subtle faded text. Mockups showed the line three ways
(https://claude.ai/artifact/9mKcjUTn472rd26WesGBnW, private); Matt picked the quietest.

- **All grey, the name too.** "Jules joined voice" in the muted text, the name drawn
  `dim`. Set aside: the name in its own style (louder than wanted) and a centred line
  between rules like the session divider (it reads as a break in the conversation,
  which a join isn't).
- **No line for leaving.** The voice strip already says who's in voice now; a leave line
  doubles the lines on a raid night, and "Dave left voice" can read as pointed.
- **DMs too**, just as quiet: it never lights a DM, and joining voice still rings nobody.
- **It can't flood a room** (Matt: somebody must not be able to join, quit and join again
  over and over). The server writes the line only once somebody has stayed ten seconds,
  and at most once per person per room every ten minutes, counted from the lines it has
  stored so a restart forgets nothing. Added in review: each person's arriving and
  leaving chimes sound at most once a minute apiece, since flapping rang everybody
  already in voice every time.
- **A crowd is one line**, the way a poll's choice will be (#474): joins with nothing
  said between them share a line, three names then dots, and past sixteen dots the
  people mark lists everybody. Never "and 31 more".
- **Stored, not drawn from the live voice lists.** Drawing it from `voice.state` needed no
  server change, but anybody who wasn't watching would never see it, and it would be
  gone after a restart.

## Decided — polls, asked with /poll

**Matt, 2026-10-10 (#474).** A friend running a WoW comeback wants the room's answer to
questions like which faction and which kind of server, and more will come. Two rounds of
mockups (https://claude.ai/artifact/9mKcjUTn472rd26WesGBnW, private).

- **Every `/` command is the host's or a co-host's**, `/poll` included. Not a new level: a
  co-host already has the host's powers in the app (SPEC §4.16).
- **Dots, not numbers**, over a neutral fill for each choice's share ("option 1"). Past
  sixteen dots a people mark lists everybody. Set aside: numbers (exact, but a count in the
  UI, which AGENTS rule 3's wording would need an exception for), a thin bar under each row,
  and "the dots are the bar" with no fill and every dot drawn, which I recommended and Matt
  didn't pick.
- **Everybody votes, whoever asked included, and can change or take back a vote until it
  closes.** Results show before you vote; votes aren't secret.
- **Only whoever asked can close it**, not the host or a co-host, who can still delete it.
- **Every poll closes on its own**: a day, three, a week (the default), two weeks or four,
  picked as it's asked. The server closes it on time even with nobody online.
- **Closing leaves a quiet line at the bottom of the room** with how it came out and See
  results, because after a fortnight the poll is a long way up (Matt's idea). It never
  makes a room look new.
- **It calls nobody.** A new poll makes the room bold like anything said, with no
  notification or sound; votes and the closed line make nothing bold.

## Decided — leaving a group DM

**Matt, 2026-10-10 (#565).** Once you're in five or nine group DMs there was no way to
leave one, so they sat in your list for good. SPEC §4.13 had fixed a DM's people when
it's made and said nothing about leaving.

- **You can leave a group DM, and nobody can put you back.** Leave is in the group's ⋯
  menu in the list and in its header, with one calm confirmation. It goes from your list
  on every device, and from your search, Media and export, like any DM you're not in.
- **The others keep it, history included**, with a quiet grey line, "Callie left", like
  the voice join line (#473). It never notifies anybody or makes the DM new. What you
  said stays, the way somebody's messages stay in a room.
- **A group somebody left no longer matches its people.** The same people asking again
  get a new DM, so nobody is pulled back into one they left; anybody can still start a
  new one with you. A group that shrinks to two stays a group and never merges into the
  two people's own DM.
- **A one-to-one DM can't be left**: it's that friend's row in the list (#351).
- **The last person to leave deletes it**, messages and files. Decided in the pull
  request, since the issue left it open. Keeping the artifact (SPEC §2) is for the people
  who made it, and once the last of them has gone nobody can ever be let back in to read
  it: the bytes would only take up the server's shared storage, where the host can't even
  see them to free them, and the one way left to read them is opening the database,
  which is the host reading DMs (SPEC §4.13). Anybody who wants to keep it exports first.
- **Older apps.** One that's signed in elsewhere as the person leaving keeps showing the
  DM until it next signs in afresh, and can't open anything in it. One belonging to
  somebody still in it shows the line as them saying "left", and may ring for it like any
  message; a group shrunk to two may show on that friend's row there. All of it goes once
  they update.

## Decided — the talk key works with another app in front

**Matt, 2026-10-10 and 2026-10-11 (#500).** Push-to-talk heard its key only while
a Linger window had focus, so in a game, where it matters most, holding the key
did nothing. "This is the exact same behavior all of these tools have used going
way back in the day. Discord functions this way, same with Ventrilo, Teamspeak,
etc." Build it so it works whatever app is in front, Linger minimized or only in
the tray.

- **One key, only while it's needed.** Linger watches for the talk key and
  nothing else, and only while you're in voice with push-to-talk on; leaving
  voice, turning push-to-talk off or quitting stops it, and a key held at that
  moment counts as let go. Nothing is recorded or stored, nothing about keys
  leaves the computer, and nothing asks which app is in front (hard rule 2). It
  only watches: the app in front still gets the key.
- **Windows: one key's state, 50 times a second.** A thread that exists only
  while watching asks `GetAsyncKeyState` about the chosen key (or mouse button)
  every 20 ms, the rate the voice sender already runs at in a call, and reports
  only changes. Set aside: a low-level keyboard hook (`WH_KEYBOARD_LL`), which is
  shown every key typed anywhere; `RegisterHotKey` (what the global-shortcut
  wrapper crates use), which takes the key away from the game and can't take a
  bare Right Ctrl; and raw input for the whole keyboard. A game run as
  administrator hides its keys from Linger, as it does from Discord.
- **Linux: the desktop's global shortcuts.** Linger asks the `GlobalShortcuts`
  portal for one shortcut, `push-to-talk`, and the desktop says when it goes
  down and up; the person gives it a key in their desktop (KDE and GNOME ask;
  Hyprland takes a bind line, which Settings shows). Linger never sees a key.
  The portal names an app by its desktop file, so a program not started by one
  says which it is first (the portal's registry), which works for an installed
  copy: the Arch package is `linger`, the AppImage `com.linger.desktop`, the
  .deb and .rpm `Linger`. A development build has none, and stays window-only.
  X11 gets the portal where the desktop offers it and window-only otherwise: no
  X11 library that would show Linger every key. Tried on Omarchy (Hyprland
  0.56, 2026-10-11): the shortcut registers as `linger:push-to-talk` and a
  press from Hyprland reaches the list window.
- **macOS: one key's state, the Windows way (#587), once Input Monitoring
  allows it (#1061).** Linger asks `CGEventSourceKeyState` (or
  `CGEventSourceButtonState`) about the chosen key every 20 ms. Apple's
  documentation doesn't say whether that needs the Input Monitoring
  permission; what developers report is that macOS keeps keys from an app
  without it, and that a Mac App Store app may ask for it. So the first time
  Linger watches, it asks macOS (`CGRequestListenEventAccess`), and Settings
  says where to turn it on until it's on (`CGPreflightListenEventAccess`).
  Settings says to quit and reopen Linger after turning it on, and a "not
  allowed" is remembered for the rest of the run, so once it's allowed
  Settings still says to reopen Linger if the key doesn't work yet. Whether
  macOS's answer changes while Linger runs, and whether the key works before
  a reopen, is for the real Mac to show.
  Set aside: an event tap, which would see every key. Not yet tried on a real
  Mac (2026-12-14): a friend's TestFlight try settles whether the key works
  before and after it's allowed. If the sandbox blocks it even when it's
  allowed, the key stays window-only and Matt decides whether that's enough
  for 1.0.
- **The window in front still counts, once.** A Linger window hears the key as
  before. The list window counts who holds it (`core/talkHold.ts`): a press
  heard by a window and the watcher opens the microphone once; whoever hears
  it come up first closes it, since there is only one key; and a window losing
  focus lets go of only its own press, so switching to the game with the key
  held keeps talking where the watcher reaches.
- **The list window keeps the rules.** The shell tells the list window the key
  went down or up (`next:talkkey`), the way the tray menu's Mute does, and the
  list does what a key press in it does (mute and deafen still win, deafen
  needs a fresh press). Set aside: the shell opening the microphone itself,
  which would give the microphone two owners, and a moment where they disagreed
  would leave it open.
- **The privacy guard is narrowed, not dropped** (`privacy.test.ts`, PRIV-2).
  `windows-sys` is allowed with the one keyboard-input feature and no other, and
  `ashpd` with `global_shortcuts` and no other portal. `windows`, `x11rb`, `xcb`,
  `x11` and the hotkey and input-hook crates are still refused, the check for
  code asking what's open stays, and a new check refuses anything that sees the
  whole keyboard (hooks, raw input, `GetKeyboardState`, `XQueryKeymap`,
  `/dev/input`, event taps) and allows `GetAsyncKeyState` in one place, asked
  about the talk key's code.

## Decided — ambient voice (M13) is cut

**Matt, 2026-10-11.** "To be honest, it's antiquated. It doesn't apply anymore.
Just scrap it." M13 was the V2 milestone for "a room you leave running, not a
call you join": an open microphone with voice detection, no join step, a
working day's idle cost measured, and the controls an always-on microphone
would need (off by default, an indicator, a one-click kill, quiet hours for the
microphone). It was never started as a milestone.

- **What stays.** Voice work since M12 built some of it for ordinary voice, and
  that stays as voice: silence isn't sent (#430), being in a room's voice is
  being in the room (#420), joining leaves a quiet line (#473), and voice keeps
  running with the list in the tray, with Mute and Leave in the tray menu.
- **What goes.** T-1501 (ambient mode: no join step, the working-day number) and
  what was left of T-1502 (an indicator with the list hidden, quiet hours for
  the microphone, off by default). The `T-15xx` band is retired. SPEC §6's V2
  list loses the line, and §4.14 no longer calls ambient voice a small step.
- **Its notes**, what was planned and where it stood on the day, are in
  `docs/tasks/m13.md`.

## Decided — the server backs itself up every night

**Matt asked for it to be tracked on 2026-10-11, and for it to be built the same
day (#582).** ARCHITECTURE §9 used to say "Do not build a backup feature": a host
would set up their own from the guide. Most never did. So the server now does the
one part it can do alone, and no more.

- **A copy of the database, once a day, without stopping.** `VACUUM INTO` through a
  read-only connection of its own, so nobody's typing waits on it. Checked with
  `PRAGMA integrity_check`; 7 daily and 4 weekly copies in `data/backups/`.
  `LINGER_BACKUPS=off` for a host with a plan of their own.
- **Not the files, and not off the machine.** Uploads never change once they're up,
  so `rsync` or `rclone` copies them better than the server would, and the host guide
  says plainly that copies on the same disk don't survive it dying. A copy to an S3
  bucket was set aside for an issue of its own (#614, built the same day: below).
  No restore button.
- **The host alone is told.** A quiet line at the foot of the host's list while the
  disk is nearly full (a tenth left), the file space is 90% used, or three days
  have gone without a good copy; Settings → Hosting → Server says when the last one
  was. Not co-hosts: the machine is whoever runs it (SPEC §4.16).
- **The copy can go to a bucket too (#614).** Matt asked for it the same day.
  `LINGER_BACKUP_S3_*`, its own settings rather than the files' bucket, so a host
  whose files are on the disk can still send the copies away; `_PREFIX` (default
  `backups/`) lets it share the files' bucket. Off unless the bucket and both keys
  are set, and a startup error when only some are. The database only, the newest
  daily and weekly after each copy checks out, the same 7 and 4 kept in the bucket.
  The host is told when none has reached it for three days.

## Decided — files stay until the server needs the room

**Matt asked for it to be tracked on 2026-10-11, and for it to be built the same
day (#583).** File expiry was by age only: a file nobody starred went on day 365,
however empty the disk. A year-old photo on a server using 6 GB of its 50 GB was
deleted for nothing.

- **`when-full` is the default.** Nothing goes while the pool has room. Past 90% of
  `LINGER_POOL_BYTES`, the oldest files nobody starred or pinned go first, until it
  is under 80% (the issue's numbers, kept). An upload that wouldn't fit makes its room
  that way before anybody is told the server is full.
- **The age rule and `off` stay** for a host who wants them: `LINGER_FILE_EXPIRY_DAYS`
  still takes a number of days or `off`.
- **"Leaving soon" in Media**, in date order: what would go next, one quiet sentence,
  no count, no notification. Under `when-full` it is empty until the file space is
  past 80%, so nobody stars things for nothing.
- **Servers already running change on update**: their files now stay longer, which
  is the safe direction to be wrong in. The release notes say so.
- **On S3 the pool is the limit too.** The bucket has none of its own, so a host on S3
  pays for a fuller bucket, up to `LINGER_POOL_BYTES`.

## Decided — the host makes sign-in links, and co-hosts don't

**Matt, 2026-10-11 (#581).** A member who forgot their password used to need the
host to stop the server and run `reset-password` for them. Now the host makes them a
sign-in link in the app instead (PROTOCOL §5).

- **This reverses "no reset link, on purpose"** (`reset.rs`, T-414), for members
  only. The host's own way back in is still `reset-password` on the machine: nobody
  can make the host a link, the host included.
- **The host's alone, not a co-host's.** Whoever holds a link can sign in as that
  person, so making one stays with the person who runs the server. This is a third
  thing a co-host can't do, beside making co-hosts and acting on the host (SPEC
  §4.16). A co-host asking gets the same refusal a member does, and the app doesn't
  show them the block.
- **The rules:** 24 hours, used once, a new link cancels the last, and never for the
  host. Using one ends every other sign-in, and the person's own Settings says who
  made them one and when.


## Decided — videos and sound files lose their tags, and need ffmpeg

**Settled while building #651, 2026-10-16**, on the issue's own lean. A phone
video kept the place it was filmed in its tags: Linger stored videos exactly as
uploaded, so everybody who played, downloaded or exported one got the
coordinates. Photos never had the problem (SPEC §4.10).

- **Copied, not re-encoded.** ffmpeg copies the picture and sound into a fresh
  file of the same kind and keeps nothing else: no tags, chapters, cover
  pictures or extra data tracks. Quick, and no quality is lost. A portrait video
  stays upright: checked on ffmpeg 5.1 (the published image's) and 9.0.
- **Refused when it can't be cleaned**, as a picture that can't be re-encoded
  already was. That includes every video and sound file on a server without
  ffmpeg. Before, ffmpeg was optional (the poster frame was all it gave). The
  published image has always installed it, so only somebody running the server
  from source notices; the message says the host needs to install ffmpeg.
- **Sound files too.** Their tags can say anything, and a voice memo app may
  name a recording after its street. Not checked against a real voice memo. The
  cost is that a shared song loses its title, artist and cover picture.
  Linger's own voice messages carry nothing and come through intact.
- **Files already on servers keep their tags.** Cleaning them on update would
  replace originals with copies nobody is watching for a mistake. Deleting the
  message deletes the file.

## Decided — one person on two devices is shown as one

**Decided for Matt during the overnight bug hunt, 2026-10-16 (#653).** With Linger
open on a phone and a computer, whichever device spoke last was what everybody saw:
idle while typing on the phone, around after the phone had gone, away undone by the
phone opening a room. The server kept one presence per person, and every device
wrote over it.

- **Each session keeps its own presence** on the server, and what everybody is told
  is worked out from all of them. Nothing on the wire changed, so older apps see the
  same frames.
- **Away wins.** Away on any device is away, in no room, with the away message set
  last. One device always left its room before going away, and this keeps that true.
- **Then a room, then around, then idle.** In a room on any device beats around, and
  two devices in different rooms show the room opened last. Idle only when every
  device is idle. Offline when the last one goes.
- **A device can't undo another's away.** Its `room.focus`, idle and back-from-idle
  change only its own part. Away ends when the device that set it says it's back, or
  when that device's session ends.
- **I'm back on any device ends it everywhere.** Clearing the away saved on your
  status (`PATCH /me`) ends away on every one of your sessions. Without it, I'm back
  on the phone had nothing to undo, and the computer kept everybody seeing away.
  Only clearing does this: setting away is still the device's own frame.
- **Not built here:** the app following your saved away on every device. A device
  that set away still holds it in memory, so it says away again after its next
  reconnect, as it already did before this. And a device doesn't learn that you went
  away on another one. Both are a client follow-up. A short network drop showing you
  offline is #654, built on this.

## Decided — a short network drop isn't offline

**Decided for Matt during the overnight bug hunt, 2026-10-16 (#654).** When somebody's
connection dropped and came straight back (a phone switching networks, say),
everybody saw them go offline, leave the room, come back around and walk in again,
and their away message was cleared. The server took a session's presence away the
moment its socket closed, goodbye or not, though the session itself waits two minutes
to be resumed. Voice already told the two apart.

- **A drop waits a few seconds before anybody is told** (`PRESENCE_GRACE_MS`, 5
  seconds). Meanwhile the session's presence counts as it was. If the app resumes in
  that time, nobody is told anything: the room and the away message are kept. If it
  doesn't, its presence goes then, told as a close is now.
- **A goodbye is offline at once**, as before. The app sends one when it closes its
  connection, as on signing out of a server. So is the server ending a session itself
  (somebody removed, or every sign-in ended), since nothing can resume it.
- **Quitting Linger doesn't say goodbye.** The app exits without closing its
  connections, so the server can't tell a quit from a drop, and a quit is now told
  after the grace period, about five seconds late. The app saying goodbye as it quits
  is a client follow-up, and would end a voice seat at once on quitting too.
  *Built since:* quitting on a computer says goodbye, and so does restarting into
  an update, except on Windows, where the updater ends Linger without the app's
  exit event (`say_goodbye` in `client/src-tauri/src/lib.rs`).
- **After a resume, the session's old presence stands until the app speaks.** The app
  starts again from around in no room on every resume, and says only where it
  differs. So its first frame starts the session's presence again from there, and an
  app that says nothing by the end of the grace period is around in no room. Keeping
  the old presence for good could leave somebody shown idle, or in a room they've
  left, with no frame coming to put it right.
- **Not built:** letting `identify` and `resume` carry where the app thinks you are, so
  a fresh connection is told once rather than as around and then a correction. It is a
  protocol addition, and deserves its own decision.

## Decided — deleting your own account

**Matt, 2026-10-17 (#650).** Both app stores require that an account made in the app can
be deleted there. The issue listed eight questions; Matt answered four and the rest
followed the issue's suggestions. SPEC §4.19 is the feature, PROTOCOL §5 "Deleting an
account" the wire.

- **What they wrote is their choice** (option C of three). One box on the confirm
  screen, "Also delete everything I wrote", off by default. Off, it stays and loses its
  name; on, it goes the way a deleted message does. Anonymizing alone (A) leaves no way to
  take back what you said; deleting alone (B) punches holes in everybody else's
  conversations whether or not the person wanted that. DMs follow the same rule.
- **It says "Deleted account"**, not the "someone" a removed member's messages get.
  The app learns who is deleted from `ready` and `user.remove`; an older app says
  "someone".
- **The host can delete a removed person's account**, because somebody removed can't
  sign in to do it, and "ask your host" on the website has to mean something. The host
  only, not a co-host (it can't be undone, as for sign-in links), and only somebody
  already removed.
- **At once.** The password confirms it; no waiting period, so nothing has to explain a
  pending deletion on the sign-in screen.
- **Taken from the issue:** the host can't delete their own account; the account row
  stays as an emptied stand-in, which keeps the username taken (a newcomer would inherit
  every old `@name` mention) and keeps reports; group DMs get the "left" line; the
  confirm screen offers the export.
- **One change from the issue:** it suggested removing blocks both ways. Blocks the
  person made go; blocks *of* them stay, because whoever blocked them chose not to see
  what they wrote, and with the box off what they wrote is still there.

## Decided — the signing keys live in a `release` environment

**Matt, 2026-10-18 (#652).** Nothing had gone wrong. A repository secret can be read by
a workflow run from any branch, and a branch can carry its own copy of a workflow, so
every branch push ran with the keys that every installed copy of Linger trusts within
reach. A mistake, a confused agent or a stolen login shouldn't be able to reach them.

- **Every signing key is a secret of the `release` environment**, never of the
  repository: the update key and its password, the Android key and its password, and the
  Arch packages key. A Windows certificate goes there when it arrives.
- **Only a `v*` tag or `main` may use the environment**, and only the four jobs that sign
  name it (`preflight`, `bundle`, `android`, Arch `publish`). `main` is there for the
  manual preflight and Arch runs; changing it already needs a reviewed pull request.
- **Only a repository admin can create, move or delete a `v*` tag** (the "Release tags"
  ruleset). The issue didn't ask for this, but without it anybody who can push could tag
  a branch whose edited workflow then reaches the keys.
- **No required reviewer.** It wouldn't stop a stolen login or an agent using Matt's
  token, since either could approve as Matt, and a release would wait for three or four
  clicks.

## Decided — voice rooms on the phone, and the call bar

**Matt, 2026-10-19 (#429).** The phone app started text only (2026-10-02, above), and
voice was to come back if people asked. Matt decided to build it before the store
listings: anybody on a phone can join voice with any microphone, as other chat apps
allow, and "if it sounds bad, the people they're talking to will say so". On
2026-10-10 he had wanted headset microphones only; on 2026-10-12 he dropped that.

- **Open phone voice, no headset rule.** The phone's own microphone or a headset's,
  whichever the phone uses.
- **It runs in the page, not in Rust.** The phone's web engine has WebRTC with the
  phone's own echo cancelling, noise suppression and level control, which is what made
  a phone on speaker the problem in the first place. `lib/pageVoice.ts` does what the
  desktop engine does, by the same rules (PROTOCOL "Voice forwarding"), and raises the
  same events, so the screens and the store don't know which engine they talk to. The
  server doesn't change, and nothing goes through Apple or Google.
- **The screens are the computer's, sized for a thumb**, from a mockup Matt approved
  the same day: Join in the room's voice line; Mute, Deafen and Leave there and in the
  list's voice bar, 44 px; and one line under the title of every other screen saying
  where your voice is, with the same controls, because on the phone a conversation
  covers the list and its voice bar. In another room that line stands in for the
  room's own, so the phone never offers to move voice there: leave, then join.
- **Speaker by default, no push-to-talk, 100% at most.** Sound comes out of the
  speaker, or a headset when one is connected, with no button to switch. Mute is how
  a phone goes quiet. The web engine's player goes no louder than as sent, so a
  person's volume tops out at 100% on a phone.
- **The call bar: the one notification the phone app shows** (option B on #429).
  Android stops a background app's microphone and network within seconds unless a
  foreground service holds it up, and a foreground service must show a notification.
  Without it, locking the phone would end the call (option A). Matt chose to ship both
  together, so the first phone voice friends get keeps going in a pocket. The bar is
  silent, never pops up, says only where the call is, has Mute and Leave, and goes when
  the call does. "Never a notification" (SPEC §4.15) is about alerts that pull you
  back into the app; this is the opposite, the way out of a call you're in. The iPhone
  needs no bar: it shows its own call indicator.

## Decided — sharing to Linger from the phone's share sheet (#785)

**Matt, 2026-10-31.** Linger is in the phone's own share sheet, on both
phones, as SPEC §4.15 says. Why it works the way it does:

- **Files only, into the message box, never sent on their own.** The share
  sheet is a place people are in a hurry, and a wrong tap on a conversation
  would post a screenshot to the wrong room. So choosing a conversation fills
  its message box with the files and waits. Same upload path, limits and
  picture-location stripping as the + button (`useFileDrafts`).
- **No text or links, for now.** #785 asks about screenshots and photos.
  Taking text and links needs a second look at what a shared page title or
  address leaks, so it waits for someone to ask.
- **Both phones at once.** The phone app went Android first ("Android first,
  Apple after", 2026-10-03) because nobody on the project had an iPhone. The
  iPhone app has since been tested on friends' iPhones through TestFlight, so
  both get this together. Most of it is the shell and page code both share;
  Android adds one intent filter, and the iPhone a share extension and an App
  Group. Only a Mac builds the iPhone's half, so `ios.yml` is the first place
  it's built and signed.
- **One inbox folder, written by the phone, read by the shell.** Android's
  `SharedInbox.kt` copies into the app's own `files/shared`; the iPhone's
  share extension, a separate program that can't reach the app's storage,
  copies into `shared` in the App Group's folder. Each file goes in a numbered
  folder of its own, so names are kept and order is the share's, and a new
  share replaces the last whole (written beside it and swapped in with one
  rename, so the page never reads half a file). Neither phone calls into Rust:
  the shell only lists the folder (`shared.rs`), and the page asks it, as for
  files dropped on Linux (`dropped.rs`), never naming a path.
- **Asking takes the share.** The shell moves the inbox aside under an id
  when the page asks what's waiting, and reading and deleting name that id.
  A share that arrives while the last is still being read lands in an empty
  inbox, so it can't mix its files in or be deleted with it, and a pick that
  finishes reading after the sheet was closed, or replaced by a newer share,
  sends nothing (#792).
- **Ten minutes, then deleted.** Android brings Linger forward with the share.
  An iPhone may not let a share extension open the app, and then the person
  opens it themselves, so a share waits ten minutes, not one. Once it's in a
  message box or turned down it's deleted at once, and one nobody took is
  deleted when the app next starts, as is a copy the phone stopped partway.
- **Out of backups, as the rest of the phone app is.** Android's
  `allowBackup="false"` already covers its files folder. An App Group's folder
  is backed up unless marked, so the share extension marks its folder before
  writing, and the mark moves with it (#792). The iPhone app's own folders are
  marked at start-up by `phone_backup.rs` (#790).
- **Only the bytes of what was chosen, only after choosing.** The sheet is
  drawn from names and sizes; the files are read once a conversation is
  picked, so a long video doesn't sit in memory while the person decides.
- **Never a way back into Linger's own files.** On Android a share is any app's
  `content://` address, and a crafted one could point at Linger's own storage
  and put its private files in a message box. So `file://` addresses and
  Linger's own providers are refused.
- **No text on Android.** The intent filter takes `image/*`, `video/*`,
  `audio/*` and `application/*`, not `text/*`, so Linger isn't offered for a
  link shared from a browser. A `.txt` file shared from a files app is left
  out with it; a `.txt` is still attached with + as before.
- **`linger://shared`, carrying nothing.** The iPhone's extension opens it to
  bring Linger forward. `deep_link.rs` reads it as strictly as the invite
  links: exactly that, no path, no query. It only tells the list to look in
  the inbox; no link ever names a file.
- **Costs.** A second bundle ID and an App Group registered with the Apple
  account. Automatic signing may cover both, to be confirmed on a first CI
  build. The extension runs in a small process and can't hold a large video in
  memory, so it copies by file, not by data.
- **Not decided:** whether a share to a server you aren't signed in to offers
  to add it (leaning no), and what the picker does for a group DM with muted
  members.

## Decided — how far back apps and servers work together

**Matt, 2026-10-19 (#315).** Parked on 2026-09-28 while the design settled. It came back
with the phone apps, which spread versions out: an Android app installed from a release
never updates itself, a store holds each update for review, a TestFlight build stops
after 90 days, and hosts update when they get to it. PROTOCOL §9, "Which apps and
servers work together", has the rules.

- **Before 1.0, the habit stays the rule**: every change works both ways wherever it
  can. Nothing older is promised in writing while things still change weekly.
- **From 1.0, a window: 12 months or two releases, whichever reaches further back**,
  both ways. Matt's worry was that a time-only window (6 months was the first
  suggestion) is too short once releases slow down: with one release a year, the last
  one would already be outside it. Counting releases too fixes that. For comparison,
  self-hosted chat tends to promise about a year (Mattermost's apps work with servers
  back to its most recently retired long-term release; Rocket.Chat supports a release
  for 6 months, 12 for long-term ones), and Matrix servers list what they support for
  the apps to check.
- **Ask what the server can do, never its version**, as `voice` and account deletion
  already do.
- **A break leaves behind only versions outside the window, is said a release ahead,
  and is told in plain words** to whoever meets it. The everyone-sees-it message gets
  built with the first real break, not before.
- **One version number for the app and the server.** Releasing them apart (Matt's
  question on #315, 2026-10-05) would give each its own number and double every rule.

**Changed by Matt, 2026-12-09: before 1.0, one release back.** "Wherever it can" had no
limit, so every change was owed to every older release. Now each release works with the
release before it, both ways, wherever it can, and nothing older is promised: the release
after 0.5.5 works with 0.5.5. A new feature may need the app and the server both updated,
but nobody's app breaks because they haven't updated yet: it keeps working, with fewer
features, and the update notice covers the rest. The 1.0 window above stays, counted from
1.0, and never covers a 0.x release. 1.0 itself still works with the release before it
(Matt, 2026-12-10): a 0.5.5 app keeps everything it had on a 1.0 server, and the other way
round, while what 1.0 adds needs both sides updated. The reason is less code kept for old
versions and fewer versions to test, without stranding friends who update late.

---

## Decided — a Ko-fi link in the README

**Matt, 2026-10-20.** A "Support on Ko-fi" badge sits with the others at the top
of the README, linking to https://ko-fi.com/mattguenther. Tips go to Matt, for
what it costs to get Linger out (Apple's $99 a year, the Google Play sign-up,
the website, test servers), and buy nothing.

This isn't the payment surface SPEC §2 and hard rule 13 rule out. Nothing in
Linger is for sale, nothing is held back for people who tip, and the app never
shows or links to it. A tip link outside the app, from the person who makes it,
doesn't change what the app is. Putting one *inside* the app would, and that's
a separate question for Matt.

**Thanks in the README** (Matt, 2026-10-29). The README ends with a Thanks
section. Contributors are named there by their GitHub handle only, never a real
name (Matt), each linking to their GitHub with a few words on what they did, in
the order they joined in: never by how much, since a
list ranked by commits is a leaderboard (SPEC §2). Somebody is added the first
time they're thanked in a release's notes (`docs/releasing.md`). Ko-fi supporters
get one thank-you for all of them, saying what tips pay for (servers, the app
stores' fees, the website and its domain), with no names, amounts or tiers: a
name in the README would be something a tip buys, and plenty of people tip
quietly. A supporter who asks to be named is a question for Matt.

---

## Decided — screen sharing (#360)

**Matt, 2026-10-25.** People had asked for it, and a friend on Windows wanted to show a
PowerPoint to the group on 2026-10-28. Screen sharing comes off SPEC §2's anti-goals;
cameras stay on it. SPEC §4.20 is what it does, PROTOCOL §8 "Screen sharing" how.

- **Simple sharing first, game streaming after**, built on it. The first release shares a
  screen or a window with no sound from the computer.
- **Two speeds in the first release, 30 and 60 frames a second** (Matt: 30 is the least he
  would consider). The person sharing picks one when they start.
- **The look is "above the conversation"** (concept A of three mocked up on 2026-10-25): the
  screen sits at the top of the room's tab, the conversation carries on underneath, a line
  between them drags, and Full screen fills the monitor. The phone uses the same shape.
- **Watch joins voice.** Watching is being in the room, so everybody watching shows in
  voice, and the server only lets somebody in that room's voice watch.
- **Up to three sharing at once in a room**; you watch one at a time.
- **Phones watch and never share.**

**How it travels: a WebSocket through the host's server, not voice's WebRTC.** The plan
shown on 2026-10-25 had the screen ride the voice connection as one more WebRTC track.
Reading the code changed that:

- The desktop app's WebRTC library (`webrtc-rs`) reads resent video packets (RTX) but
  never hands them back to the stream, and the forwarding server (`str0m`) resends only
  that way. Every packet lost between the server and a desktop watcher would freeze the
  picture until a fresh full frame came, many times a minute at 60 frames a second.
- WebKitGTK has no WebRTC at all (checked on 2026-10-25: 2.54 links no GStreamer WebRTC),
  so on Linux the Rust side would have had to carry the video and hand every frame to the
  page anyway.
- Voice forwarding is one thread, and a raid already leans on it (#197).

So the page does the video work itself with WebCodecs, which WebView2, WebKitGTK 2.54,
Android's web view and the iPhone's all have, and the frames go over a WebSocket on the
server's own address. The server passes each frame on, unopened, to the people watching.

- **Nothing is lost on the way**, so nothing freezes waiting for a fresh frame. A watcher
  who can't keep up is skipped forward to the next full frame instead of holding up the
  share.
- **It works where voice can't**: the server's address and port 443, through whatever
  proxy the host already runs for the gateway, with no UDP.
- **It is off the voice thread**, on the server's ordinary async runtime across its cores.
- **What it costs**: a little more delay than WebRTC when a connection drops packets,
  since TCP waits to resend them. A few hundred milliseconds is nothing for a slide and
  fine for most games; a game played by the people watching would want WebRTC, and that
  is a question for game streaming, not this.

**Video formats: VP8 and H.264, the server picks.** Each app says which it can play, and
the sharing app which it can make, H.264 first when its graphics card makes it. The server
picks one every watcher can play, or makes the sharer send both when no one format suits
everybody, so a Linux AppImage without an H.264 player and an iPhone can watch together.
VP8 is the one everything plays.

**The limits are the server's.** The rate, the frame size and the three-at-once cap are
enforced by the server, not only asked of the app.

**On Linux, the shell captures the screen** (T-1907, the same day). WebKitGTK has
`getDisplayMedia` and WebCodecs, but reads a shared screen only as GPU buffers, and on
Matt's desktop (two GPUs) and in a container it couldn't turn one into a picture; no
switch of WebKit's changes how it reads them. So the Linux app's shell asks the
desktop's ScreenCast portal itself and runs the stream through the system's GStreamer:
read in ordinary memory, which every portal can give, scaled to fit 1080p, encoded as
VP8. The page gets the finished frames and sends them on the screen socket like its
own, so the server, the watchers and the share's rules are the same. GStreamer is
already there for WebKitGTK; its Rust bindings add about 440 KB. A share sends VP8
only, as on a Windows computer with no hardware H.264.

**A share gone black says so** (Matt, 2026-10-26, #722, for the presentation two days
later). Sharing PowerPoint's window and then starting the show sends black: the show is a
window of its own. The app looks at a 160×90 copy of what a share sends, about once a
second, only for whether it's black, and after five seconds says so in the share's box
until it stops, and once as a desktop notice, the one notice besides #400's that Linger
raises about itself. The page looks on Windows; on Linux GStreamer makes the copy and the
shell looks. Reading a copy's brightness is not asking what's on the screen (hard rule 2):
nothing is kept, sent or named. It doesn't ask whether a window or the whole screen was
picked either: PRIV-2's guard keeps both the page's track settings and the portal's
source type unread, so every share is looked at, and the words say what to do if it was
one window. A black slide held five seconds on a whole screen gets the note, once.
Windows' Do Not Disturb may hold the notice back during a full-screen show, which is why
the box keeps saying it once the show ends.

**What wasn't taken.** An in-app picker listing windows with their names and pictures
(hard rule 2: Linger uses the system's picker and never sees a name). Preview pictures of
shares stored on the server. Several sizes of every share for slower connections, which
costs the sharer and the server more than a screen needs; a slow watcher gets fewer
frames instead.

**The computer's sound, from Windows first** (Matt, 2026-10-27, #736). A friend's
full-screen share of videos looked right and played silently. A share can now carry the
computer's sound, off until the sharer turns it on, kept on that computer.

- **Linger's own sound is left out, or nobody could stand it.** Captured whole, the
  sharer's computer plays the call, so everybody's voices would go back out in the share
  and come back to them late. On Windows the shell captures with WASAPI's process
  loopback (Windows 10 2004 and later), which takes every program's sound but one process
  and what it started: Linger's, by its own id. Voice and chimes play from the shell
  (`cpal`), and the WebView2 processes are its children, so all of it is left out. The
  web engine's own capture (`getDisplayMedia` with `audio`) was not taken: it would take
  the voice call in with everything else.
- **Opus, 48 kHz stereo, 20 ms, about 128 kbit/s**, made in the shell with the libopus
  voice already uses, and sent on the share's own screen socket, in a message whose first
  byte no frame has, so an older server or app drops it. The server says it passes sound
  on (`GET /server`, then `want`), a watcher asks for it, and only a watcher who asked is
  sent it, so every mix of older and newer apps and servers carries on as before
  (PROTOCOL §9). Sound counts toward the share's ceiling, never waits for a key frame,
  and is dropped rather than queued for a watcher who's behind.
- **Played in the call.** A computer plays it in the shell, through the Speakers picked
  in Settings, mixed with the voices the way Linger's own sounds are (#250), in stereo,
  80 to 160 ms behind. A phone plays it in the page with WebCodecs' Opus decoder where
  its engine has one, and says so where it hasn't.
- **A watcher's own speaker and volume**, on by default and kept on that device; with it
  off, the server stops sending. Deafen silences it with the voices.
- **Linux shares the picture alone for now.** The desktop's portal gives no sound, and
  leaving Linger's own voice out of a PipeWire capture means finding Linger's streams in
  the graph and leaving them out (a filter or a null sink). macOS didn't share yet (it
  does since #1062, below).

**Everybody in voice knows a share started** (Matt, 2026-10-29, #746). With seven in a
room's voice somebody started sharing and most of the room didn't notice: there was no
sound for anybody but the sharer, and the only signs were a small mark on a chip and a
Watch in a conversation they weren't reading. Matt picked from mockups of five ideas
(https://claude.ai/artifact/1ZKbTde5oXpP3qBFYA3uD2):

- **A sound for everybody in that voice**, two soft chords stepping up ("B" of three
  candidates): the only cue with notes together, so it reads as something to look at, a
  DM's cousin, and never as a join or the watching cue. **The person sharing hears it
  too**, once the share is really going (Matt): it tells them it worked, and what the
  room just heard. **Stopping steps the same chords down**, a touch softer (Matt, the
  same day, after the PR opened), for everybody in that voice and the sharer, but not
  for a share that ended because its person left voice: the leave sound says that.
  For somebody else's share **the start and the stop each sound at most once a minute
  for each person**, as voice arrivals and leavings do (#473). Matt picked that over a
  stop alone (the room would hear it stop and never hear it come back) and over a stop
  held back ten seconds in case the share returned (a real stop heard late): stopping
  to pick another window sounds the stop, then the start, once, and any more of it
  inside the minute is quiet.
- **Watch stays lit, not just while it's new.** The issue's mockups lit Watch for a
  share's first minute and then calmed it, by the rule that amber means new. Matt chose
  to keep it lit for as long as somebody shares and you aren't watching: a share is
  something to look at the whole time it's going. Join steps down to an outline beside a
  lit Watch, so there are never two lamps side by side.
- **Watch in the list's voice bar**, on a line saying who's sharing, so it's in reach
  from any room. It opens the room's conversation where conversations open, watching:
  the ask travels with the open, beside the list or to the room's own window (`watch` on
  the shell's `next_open_conversation`, next to `message`).
- **A quiet line in the conversation**, written by the server like "joined voice", by
  the same rules (ten seconds, once per person per room in ten minutes). The tense comes
  from the app: "is sharing" with Watch while that person's newest line is theirs and
  they still share, "shared" for good once they stop. Its body says "shared their
  screen", so an older app shows it sensibly.
- **No desktop notification.** Banners are for what's addressed to you (SPEC §4.2); the
  sound already reaches somebody looking at another app, and over a game it would be one
  more pop-up.

**Watchers draw at the pace frames were captured, 80 ms behind** (2026-12-10, #1029).
#1028 measured a line that delivers every 50 ms at 10 Mbit/s: every frame of a 60 fps
share arrived, but watchers showed 26 to 31 a second, since each was drawn the moment it
was decoded and most of a burst was replaced before the screen showed it. Now each
picture waits for its time, by the stamp every frame already carries
(`client/src/lib/screen/playout.ts`). The sharer's clock is put onto the watcher's by the
frame that came quickest over the last few seconds, so no picture waits more than 80 ms
after it came, and two clocks drifting apart don't add up. 80 ms is what the share's
sound already waits, so the picture now lines up with it better than when it was drawn
at once, ahead of its sound. The cost is 80 ms more delay on the picture, which slides
and a game somebody watches don't notice. Pictures later than that are drawn as soon as
they're there, so a bad line is no worse than before.

---

## Decided — the phone's own Text size (#690)

**Matt, 2026-10-21.** The phone app gets a **Text size** of its own, under Settings ›
Appearance. That reverses SPEC §4.15's call that the phone's own display and text size
settings were enough: a tester found Linger's text too small, and somebody may want
Linger's words bigger without changing every app on their phone.

- **On top of the phone's own text size**, which Linger keeps following: Font size on
  Android and, from #690, Text Size on an iPhone, Accessibility's Larger Text included
  (`phone_text.rs` reads UIKit's body text style). Together they stop at twice the usual,
  where the phone's alone always stopped, so the geometry tests' largest case still
  covers both.
- **Four steps: 100%, 115%, 130% and 150%**, the ones the issue suggested. They are
  smaller than Interface size's (100–200%), so a phone's screen still holds a
  conversation.
- **Kept on the phone**, as Interface size is kept on a computer, and never sent
  anywhere.
- **Still no Interface size on the phone.** It zooms the window, and a phone's window
  doesn't zoom (#689).

---

## Decided — Linger updates itself (#772)

**Matt, 2026-10-31.** Nobody noticed when a new version was out: the list's grey
"Linger 0.5.3 is ready." read like a status line, and people found new versions in
Settings or because Matt told them. They missed fixes, reported bugs that were already
fixed, and ran apps out of step with their servers. So Linger updates itself instead of
asking more loudly. That reverses Settings' "Nothing is downloaded until you ask for it",
which was never a recorded decision, only the first build's default (T-701).

- **No switch to turn it off.** An app that can stay behind brings the whole problem
  back (Matt: it "breaks the whole concept").
- **A day's head start.** A copy installs a release by itself only once it's a day old,
  by the feed's date, which `updater-date.yml` sets when the release is published;
  until then the feed says it isn't published (a date in 2999), so nothing counts its
  day from the build. An install nobody pressed reads the date again first. Matt
  and anybody who presses Restart now go first. Linger has no crash reports (hard rule
  4), so this is how a bad release is caught before it reaches everybody: it's marked a
  pre-release, and `releases/latest` stops offering it. Accepted risk: a bad release
  that gets past the day reaches everybody on their next start.
- **Installed at a moment that interrupts nobody.** Downloaded in the background,
  verified against the signing key, kept in the app's cache folder and verified again
  right before it's installed: at the next start ("Updating to Linger 0.5.4…"), or after
  30 minutes with nobody using Linger (idle for presence is 10). Never in voice or while
  sharing a screen; the list window decides, since only it knows, and the shell checks
  the list's last word on voice again right before installing. Linger comes back as
  it was: in the tray if the list was there, and without taking the focus after a
  restart nobody pressed.
- **The foot of the list says so**, calmly while it's ready ("Linger 0.5.4 is ready",
  with Restart now), and in the lamp once after ("You're on Linger 0.5.4", with the
  release's one line). The tray gets Restart to update Linger while one waits.
- **Copies that need a password ask, with a button** (Matt's choice of three). The .deb
  and .rpm install through pkexec and the .msi needs Windows' admin prompt, so they
  download by themselves but install only when somebody presses Update, under a lit
  "Linger 0.5.4 is out" that Not now puts off until tomorrow. The setup.exe (per user)
  and the AppImage need no password and update silently.
- **Arch copies get the notice and only the notice** (2026-10-30): pacman updates them.
  The words are true on any Arch system ("It comes with your next system update"), never
  the Omarchy menu, and don't promise the package is in the repository yet.
- **A host whose server is behind hears it at the foot**, with How to update: apps now
  run ahead of servers most of the time, and a server only updates when its host runs
  `./update.sh`. The disk and backup lines' "Hosting…" became "Server settings", since
  "Hosting…" named a section of Settings rather than what you get.
- **A server too new for an old app** is a separate job: the app asks you to update
  before using that server (#793).
- **Phones** are updated by their stores and aren't part of this.

---

## Decided: an update somebody pressed for always says where it is (#1097)

**2026-12-23.** Matt's friends on Windows pressed Restart now and saw nothing
happen, so they couldn't tell whether to wait, press again or give up. Matt
asked for a fix on every system that updates itself, and the choices below were
made while building it. Three quiet stretches were behind it: a download the window never mentioned, a button
that only turned into a spinner, and Linger gone from the screen while a hidden
installer ran. Linux had the first two, and there the download is the worst: the
AppImage is about 100 MB, the setup.exe about 8.

- **Downloaded as soon as it's out**, not after the day, so a press has it
  already. Everything else about the day (#772) stays: nothing installs by
  itself sooner, and the foot and the tray don't offer it sooner either. Offering
  it on the first day would have most people on a bad release before anybody
  could pull it. Settings says it's out from the first minute, as before. The
  cost: a release that's pulled was downloaded for nothing.
- **Every step is said where the button was**: getting ready, downloading with a
  bar, installing, waiting for you to leave voice, or why it didn't happen. It's
  at the foot of the list and in Settings whichever was pressed. Pressed in the
  tray, the list comes up to say it, and it's there in the new version too: the
  one thing kept about a press is that there was one. Keeping where it was
  pressed and how the list was then went stale three times over in review.
- **The setup.exe shows its window when somebody pressed**, and only then. It has
  a progress bar, asks nothing and closes by itself. An update nobody pressed for
  still shows none. The .msi always showed its own.
- **A connection that dies says so.** A download that hears nothing for 30
  seconds stops with "Check your internet connection, then try again." Before,
  it waited for good.
- **The .rpm installs on Fedora 45** (found while trying this): its rpm refuses
  a package with no OpenPGP signature, so Update asked for the password and then
  failed, every time. Linger checks the project's own signature and tells rpm
  not to look for the other (`--nosignature`), as `dnf` does for a downloaded
  file. Signing the .rpm with OpenPGP too would mean another key to keep, and
  everybody adding it to their computer. The password is asked for with `pkexec`
  alone, the desktop's own box. Tauri's updater has other ways to ask, but it
  then runs the plain `rpm` that Fedora 45 refuses, after up to three more
  password boxes. A desktop with no such box gets told to install it by hand.
- **Arch copies are unchanged**: pacman updates them, and there's no button.
- **Accepted limit:** a press in the few seconds Linger is already restarting by
  itself is answered in the window, but that installer stays hidden, as it was
  started before the press.
- **Accepted limit:** the version somebody updates *from* is the one that shows
  all this, so it's first seen on the update after the one that brings it.

---

## Decided — a server says the oldest app it works with (#793)

**Matt, 2026-10-31.** Split out of #772. The "this app needs one" half of
PROTOCOL §9's plain-words promise, built now rather than with the first real
break, as #315 had it: a block, used only when an old app truly can't work with
a newer server, as voice before 0.4.1 couldn't (#306). Not something every
release does.

- **The server says it, the app decides.** `GET /health` sends `oldest_client`,
  the constant `linger_core::OLDEST_CLIENT`: no sign-in needed, so it still works
  when the break is in signing in, and hosts can't change it. The app compares
  it with its own version, so the server never learns who runs what (hard rule
  4). Anything that isn't a plain release number never blocks.
- **Only that server stops.** The app doesn't connect to it and keeps its
  sign-in for the updated app; the others keep working. Its row is dimmed with
  "needs a newer Linger", and the list's foot says so in the lamp, with Update
  now (no day's wait, never in voice or while sharing), no ×. Arch copies and
  phones get the words and where the new one comes from instead of a button.
  Adding or signing in to such a server says it before asking for a password.
- **Raised only by the change that breaks older apps**, with a line here, and
  announced in the notes of the release before (`docs/releasing.md`). It starts
  at `0.4.1`, the last break there was, which blocks nothing: only apps from the
  release that ships the field read it. It's never raised past the version the
  server is built as, or the server would turn away its own app; a test in
  linger-core checks.
- **Accepted limit:** apps already out there can't read it, so the first real use
  is a break after this ships.

## Decided — no per-person volume on an iPhone (#816)

**Matt, 2026-11-02.** Found by a TestFlight tester before 0.5.4: on an iPhone
the volume card's slider moved and changed nothing. The phone plays each voice
through the web engine's own player (`lib/pageVoice.ts`), and iOS leaves a
player's volume where it is whatever a page sets; only the phone's own buttons
change loudness. Android's engine honours it.

- **None on an iPhone,** rather than a control that does nothing
  (`personVolumeWorks`, `client/src/next/core/phone.ts`). A person's chip
  there opens only the host's or a co-host's Take out, and nothing for
  anybody else. Android keeps its slider, up to 100%.
- **No "mute for you" in its place,** although muting a player does work on
  an iPhone: somebody you'd muted would go on talking to you, unheard, and the
  conversation gets awkward.
- **Possible later:** playing each voice through Web Audio with a gain of its
  own. That changes how the iPhone routes call audio and what its echo
  cancelling hears, so it would need a tester round on speaker first.

## Decided — the iPhone shares inside the share sheet (#820)

**Matt, 2026-11-02, holding 0.5.4 for it.** The first iPhone share (#785)
dropped the files off and opened the Linger app to pick a conversation. A
TestFlight tester found it clunky: opening the app from a share extension uses
a way Apple doesn't give extensions, and iOS threw people back to the app they
had shared from after they picked. Matt: it should work the way it does in
every other app.

- **On an iPhone, the share extension is Linger's own window inside the share
  sheet**: what's shared, Add a message, search, the conversations shared to
  last, then every server's, and Send, which posts there and then. Android
  stays as it is: opening into the app with the picker is Android's own way.
- **The window posts with a sign-in of its own** on each server
  (`POST /auth/share-sign-in`, PROTOCOL §2), not the app's: two programs
  renewing one refresh token would spend it twice, which revokes it and signs
  you out. Asked with the app's refresh token, which isn't spent, rather than
  an access token, so a leaked 15-minute token can't become a 30-day sign-in.
  What ends every sign-in ends it too.
- **The app keeps it, and the list the window picks from, where the window can
  read them**: the Keychain under the App Group, this device only, and the App
  Group's folder, out of backups. Linger's colours go with the list, read from
  the design tokens at run time, rather than copied into Swift.
- **Not done:** sharing to somebody you have no DM with yet, a "send to
  several" choice, and the iPhone's own suggestions row of people at the top of
  the share sheet, which would mean telling iOS who you talk to.


## Decided — Linger takes tao from its own copy until tao releases the cold-start fix (#836, #838)

**Matt, 2026-11-03.** On Tauri 2.12 (tao 0.37), an iPhone on iOS 26 or later
loses a `linger://` link that starts Linger: iOS hands it to the scene, and
tao doesn't pass it on (tauri-apps/tao#1248). The simulator's `link-closed`
flow shows it, and the same flow passes on 2.11. tao's fix,
tauri-apps/tao#1376, is under review with no date, and the iPhone needs 2.12
before April 2027 (#779). An invite opened from a closed Linger is the first
thing a new person on an iPhone does.

- **Linger builds tao from its own copy**: `itsMattGuenther/tao`, tao 0.37.2
  with #1376's two commits, pinned by commit in `client/src-tauri/Cargo.toml`
  (`[patch.crates-io]`). The change is in tao's iPhone code only, so every
  other platform builds the same tao, and the app's size changes by a few
  kilobytes at most.
- **It goes the day it can.** The nightly run asks GitHub about #1376
  (`scripts/upstream-fixes.mjs`) and opens an issue once a tao release has
  it, or if it's closed without merging. `scripts/tauri-versions.mjs` fails
  if `Cargo.lock` stops building tao from the pin: Cargo drops a pin that
  stops fitting with only a warning, and the fix would go with it.
- **Not chosen:** waiting (no date, and a deadline), or Linger reading the
  launch link itself (new iPhone code, written without an iPhone, when a
  reviewed fix exists).
- **Gone, 2026-12-09 (#956):** tao released #1376 in 0.38.0, and Tauri 2.13
  is the first Tauri on tao 0.38, so Linger moved to Tauri 2.13 and builds
  tao from crates.io again. Nothing is pinned now; the nightly run says so
  and opens nothing.
- **The same tao reports a scene iOS lets go of as the window closed**
  (tauri-apps/tao#1261): iOS discards a scene left in the background when it
  wants the memory, and Tauri then quit the app, so coming back started
  Linger over. On a phone Linger now stays, and opens its window again when
  the scene comes back (`phone_scene.rs`); the page loads again, while the
  sign-ins and server connections, which live in Rust, carry on. Voice runs
  in the page on a phone (`pageVoice.ts`), so it ends with it: staying in
  voice in the background is #851. Found by the simulator's share flow,
  which leaves Linger in the background while it shares.

## Decided — the iPhone app runs on UIKit's scene life cycle (#838)

**2026-11-03, for 0.5.5 (#788).** From April 2027 Apple takes only builds
made with the iOS 27 SDK, and such a build that doesn't declare UIKit's scene
life cycle won't launch (Apple's TN3187). iOS checks the Info.plist for it,
not what the app does at run time.

- **`Info.ios.plist` declares it** (`UIApplicationSceneManifest`): one window,
  so one scene (`UIApplicationSupportsMultipleScenes` false), run by tao's
  delegate, `TaoSceneDelegate`, in a configuration named outright. An empty
  configuration is reported to crash at launch on the iOS 27 SDK
  (tauri-apps/tauri#15719). `scripts/ios-plist.test.mjs` fails without it.
- **It comes in while the build still uses Xcode 26** (#781): scenes work with
  the iOS 26 SDK too, so the testers use it before Xcode moves (#839).
- **What scenes change, and what checks it:** a link that starts Linger
  (Linger's copy of tao, #836), Linger staying when iOS lets go of its scene
  (`phone_scene.rs`, #836), and coming back to the app; the simulator's flows
  open links with the app open and closed, share from Photos with Linger in
  the background, and start it again signed in.

## Decided — a locked phone stays in voice, and voice that ends away says so (#851)

**2026-11-03, Matt, for 0.5.5.** A locked phone, iPhone or Android, stays in
voice. Android did through its call bar (#429), until 0.5.4's release build
dropped the method that shows it (#834, fixed in #846). The iPhone never had
anything that kept it running in the background.

- **The iPhone declares background audio** (`UIBackgroundModes` `audio`,
  `Info.ios.plist`). Voice runs in the web view's WebRTC (`pageVoice.ts`),
  and WebKit mutes a hidden page's microphone unless the app declares it;
  with it, WebKit keeps the page running while it uses the microphone. Not
  `voip`, which is for being woken by an incoming call and needs push, and
  not CallKit, which is reported to break the microphone in a web view.
- **A phone call takes priority.** iOS mutes Linger's microphone during a
  call, or Siri, and gives it back after; the voice bar says so ("your phone
  call has the microphone; it comes back after"), never "leave and join
  again", and you stay in voice.
- **When iOS lets go of the window in voice, Linger leaves, and says so
  later; it never rejoins by itself.** iOS can discard a background app's
  window to free memory, and the page, and voice, go with it. The seat
  belongs to the gateway session, which lives in the shell and carries on,
  so the shell leaves voice on each server at once (`voice_away.rs`; a
  connection between sockets keeps the leave until the session is back), and
  the page that comes back shows "Voice in #general ended while Linger was
  in the background" with Join, and ×. Rejoining by itself was the first
  idea, but the page only comes back when Linger is next opened, maybe hours
  later, and rejoining then would switch the microphone on unasked.
- **Checked:** by the shell's, the store's and the browser's tests (the
  simulator's flows have no voice); a real iPhone locked in voice, a call in
  the middle, and the window let go of, are the TestFlight testers' (Matt
  has no iPhone).

## Decided — the iPhone app builds with Xcode 27.1 (#839)

**2026-11-04, Matt.** From April 2027 App Store Connect takes only builds
made with the iOS 27 SDK. The iPhone app declares the scene life cycle such a
build needs to open (#838), and Xcode moved once the testers had a build
with it made by Xcode 26.6, so a problem on their phones points at one change
or the other, not both at once.

- **Every iPhone build moves together:** the TestFlight build (`ios.yml`),
  the simulator's flows (`ios-simulator.yml`) and the share window's builds
  (`share-window.yml`), all on GitHub's `xcode-27` image, a preview. Each
  Xcode keeps a build cache of its own: restored under the other, the link
  fails (#835).
- **27.1, the image's default.** Its own simulator, iOS 27.1, has only the
  iPhone Duo there, and no Photos, so the share flow couldn't start. The
  simulator now takes the plain iPhone (an iPhone 17, the model the share
  window's taps were measured on) on the newest iOS that has one, iOS 27.0,
  and stops at once, saying so, if Photos isn't on it.
- **Not 27.2 yet.** On 2026-11-04 GitHub was still rolling it out: some of
  its Xcode 27 Macs had only 27.2's release candidate and no iOS 27.2
  simulator, and Tauri won't build for the simulator without the one of its
  own Xcode ("Xcode Simulator SDK 27.2 is not installed", run 41853188953).
  Move once every Mac has it, all three workflows at once
  (`scripts/ios-flows.test.mjs` fails when they differ).
- **The share window's first start is slow on the iOS 27.0 simulator:** in
  place 42 seconds after Linger was tapped in the share sheet, against 7 on
  iOS 26.5, with an empty sheet meanwhile (run 41857567919). It then drew
  as it should, in the same places. The flow gave it 6 seconds, so now it
  waits for the window itself, read from iOS's log
  (`scripts/share-window-ready.mjs`). Whether a real iPhone on iOS 27 is
  slow there too is the testers' to see.
- **Xcode 26.6 stays a choice by hand** (`-f xcode=26.6`, in `ios.yml` and
  `ios-simulator.yml`), to tell whether a problem is Xcode 27's, until April
  2027, when App Store Connect stops taking its builds.
- **Maestro 2.12.1**, the newest. Its Xcode 27 fix, starting a simulator
  without Simulator.app, isn't one the workflow needs: it starts the
  simulator itself, and 2.11 drove the flows on Xcode 27 already.
- **tauri-apps/tauri#16121**, still open, reports Xcode 27 failing to run a
  Tauri 2.11 app with `tauri ios dev`. Linger was on Tauri 2.12 then (2.13
  since #956) and builds with `tauri ios build`; the simulator's flows and the testers' phones are
  the check.

---

## Decided — phones get notifications, through a relay that can't read them (#830)

**Matt, 2026-11-11.** This reverses "nothing wakes it" (2026-10-02, above).
Several friends never take part in conversations because they don't open
Linger unless something tells them to, and they asked for notifications they
can choose by kind. A tester's first ask (2026-11-02) was every notification
off except mentions, and that stays one tap. People who don't want any turn
them off; Matt will. SPEC §4.15 is the rule and PROTOCOL §5, "Phone
notifications", the wire; this is why.

- **What "no company in the middle" means.** It was always about ownership:
  no company owns the servers and what's said on them, the way one company
  owns every Discord server and everything said there. It never meant that
  nothing passes through a company on its way somewhere. Matt would rather
  nothing went through Apple or Google, but they are the only way to reach a
  closed phone, so they get as little as possible: a notification they can't
  read, and the time it arrived. The README's privacy section says so.
- **One relay, Matt's,** at `push.linger.im`, on Cloudflare Workers (free at
  this size, and no Netlify credits). It holds the keys from Linger's own
  Apple and Google accounts, which can't be handed to every host. Its code
  lives in this repository (#887), so anybody can read what it does. It
  stores nothing and keeps no logs (hard rule 4). Nothing else reaches a
  closed phone: notifications only while the app is in the background die
  within a minute of leaving it, an Android app that never closes needs a
  permanent notification that Play limits, and an iPhone has nothing else.
  If Workers can't talk to Apple's push service (it needs HTTP/2), the relay
  is a small Rust service on the droplet instead; that is the relay's first
  check.
- **A host never sees a phone's push address.** The phone has the relay seal
  it, and its server keeps only the sealed copy, which only the relay opens.
- **Encrypted from the server to the phone,** with the standard web push
  encryption (RFC 8291), checked against the RFC's own example on the
  server, in Kotlin and in Swift. The relay, Apple and Google carry it without
  reading it. It is never called end-to-end (hard rule 9): the host's server
  writes the words.
- **A notification says who, where and the start of the message** ("Sam in
  #general: you around tonight?"). The phone's own lock-screen preview setting
  decides whether that shows while it's locked.
- **Kinds, each a switch,** per server on each phone: mentions, DMs, knocks
  and people you follow are on once somebody says yes; rooms are off. A room
  is Off, When it wakes up (its first message after an hour with none, the
  moment the people who never check are missing), or Every message: once a
  burst, the next replacing the last, then quiet until the room is read or 15
  minutes pass. "Only when somebody mentions me" and "Nothing" are one tap
  each.
- **No double buzz.** Nothing while you're using Linger on another device; the
  desktop says it there. Idle or away there, the phone hears it.
- **No badge and no number** (hard rule 3), and no `@everyone` (hard rule
  5). Reactions, polls, a new MOTD and voice join lines never notify, as on
  desktop.
- **A host can switch it off** for their server (`LINGER_PUSH=off`): then the
  server never contacts the relay and keeps no phone's details.
- **Desktop stays as it is.** Its mentions still have no off switch; the phone
  gets switches of its own.
- **Not in this build:** a notification when somebody starts voice in a room,
  and clearing a notification when it's read on another device. Either can
  follow.

**How the server decides (#886).** The desktop's own reasons
(`client/src/lib/notify-rules.ts`) and the phone's switches. It reads
mentions and the words with a copy of the app's parser
(`crates/linger-server/src/markdown.rs`), tested against the same examples
as the app's (`crates/linger-server/tests/fixtures/markdown.json`), so a
handle in a code span wakes nobody on either. A phone belongs to one sign-in
and goes when it ends. "Using Linger" is a session with its socket open that
says `around`, so a phone app put in the background says `idle`, or its own
notifications would wait for its socket to drop.

## Decided — the desktop app cleans up its microphone, as a browser does (#904)

**Matt, 2026-11-16.** People on the desktop app were too quiet. Matt turned
everybody up to hear them, and a friend on Windows gave up and used another
app, where the same people were fine.

**The cause.** The desktop app's voice is its own, in Rust (`webrtc` for the
connection, `cpal` for the devices, `opus` for the codec), and that stack
carries sound; it doesn't process it. So the microphone went out exactly as
the computer handed it over, as loud as its hardware and the system's input
volume made it. A browser's WebRTC, and so the phone app's voice (#429) and
the other voice apps people compare Linger with, puts a microphone through a
high-pass filter, echo cancelling, noise suppression and automatic gain
first. Per-person volume couldn't make up for it: it stops at twice as loud,
and an iPhone has none (#816).

**What was decided.**

- **The desktop app does the same clean-up**, with `sonora`, a Rust port of
  WebRTC's audio processing module: the same steps and tuning a browser has,
  with nothing to install and no C++ to build on three systems. Matt asked
  for Rust over wrapping the C++ library, so the app stays one build.
- **All of it:** rumble filter, noise suppression, automatic levelling and
  a limiter first (#904), then echo cancelling (#906), which needs what the
  speakers play as well as the microphone: a call's microphone and speakers
  are opened together and share a tap on what's played. It can't cancel
  what other apps play.
- **A test, not a set-up** (#907). Matt asked whether somebody could press a
  button, talk for a few seconds and have Linger set itself up. The
  levelling already does the setting up, all the time, so there's nothing
  for a button to do; what a person can't do is hear themselves as the
  others do. So the button is a test: talk, and hear it back as a call
  would send it, with a sentence about what was heard. The sound stays in
  the desktop shell, which plays it once and drops it: Settings is the one
  window besides a message box that opens a microphone, and it's never
  handed what the microphone heard.
- **On by default, and each part a switch** that says in a sentence what it
  does and when to turn it off. Not everybody is technical, so nothing has to
  be set up: levelling adapts by itself. Somebody whose own audio gear levels
  and gates their microphone turns it off and is sent as they were.
- **It follows speech only.** Digital silence stays silence, and a quiet room
  isn't turned up: Matt's own noise gate makes perfect silence on purpose,
  and a warning about a silent microphone was turned down for that reason
  (2026-10-03).

**Measured before building** (a speaking voice, and a voice-like test signal,
through `sonora` 0.3.0): a normal microphone comes out where it went in; one
20 dB quiet and one 30 dB quiet both come out about 5 dB under a normal one;
steady noise drops about 10 dB between words; all of it takes about a third
of a percent of one processor core, and adds well under a megabyte to the
app.

## Decided — 13 and older, and the store's age where a law asks for it (#953)

**Matt, 2026-11-24**, getting the iPhone app ready for the App Store (#779).
Some US states make the app stores share the age they hold for a person with
apps: Texas from 2026-06-04 (Apple's notice that day, after a court lifted the
injunction on SB 2420), with Utah's and Louisiana's dates still moving. Apple
and Google both say an app must check it where the law applies, and Apple's
own answer is that an app rated 18+ must too. Matt asked what the big chat
apps do: Discord is rated 13+, teens use it, and its adults confirm their age
in several ways, one of them the age range a store shares. "The 16 year old me
would've used Linger to hang out with my friends and play games."

- **Linger is for people 13 and older**, on both stores (App Store
  Connect's answers come out at 13+; Google Play's target audience is 13-15,
  16-17 and 18+). The privacy page already said nobody under 13 should have an
  account.
- **The phone app asks its store, only where the store says it must**, so
  nobody anywhere else is asked to share an age: Apple's Declared Age Range
  from iOS 26.2 (`requiredRegulatoryFeatures` from 26.4, `isEligibleForAgeFeatures`
  before), Google Play's Age Signals (`MANDATORY_SHARING`). Under 13 is a range
  whose top is under 13, not one with no bottom: a region's own age gates can
  replace Linger's, and then a missing bottom can mean "under 16".
- **Under 13: one screen, and nothing else.** It says Linger is for people 13
  and older. The list waits for the store before it opens (3 seconds at
  most), so for a child it never opens: nothing connects, and nothing
  registers the phone for notifications. And the app signs out of every
  saved server, from the saved sign-ins rather than from the list, so a
  server it couldn't reach is signed out of too: each forgets the phone's
  notifications (a phone signed in, with them on, when the check first
  ships), and no sign-in stays saved, the share window's included. An answer
  that comes after the list opened closes it at once, with whatever it had
  open, and signs out the same way. Each sign-in is forgotten here before
  its server is told, so a slow server can't leave it saved.
- **From the moment of a child's answer, nothing is saved.** Every sign-in
  the page saves goes through one function (`saveSession`), and the share
  window's through one more; both refuse from then on, and tell the server
  to forget the sign-in instead. So something the list had under way (a
  renewal, a sign-in typed on a slow server, a share window's sign-in being
  asked for) can't leave a sign-in on the phone, however late it lands. The
  only thing that can is a save already being written when the answer came,
  and the sign-out runs once more 5 seconds later for that. (Chasing each
  late arrival in the list's own code, then timed passes, were tried first;
  the review kept finding another way through either.)
- **Every failure lets the person in.** An iPhone before iOS 26.2, a copy from
  the GitHub release (Play answers only a copy installed from Play), a person
  who hasn't verified their age with Play yet, any error. The real path runs
  only on a real phone (Apple's sandbox needs an iPhone in Developer Mode),
  and a check that failed closed would lock every phone out.
- **The age stays on the phone**, in memory: never on the wire, stored or
  logged. The log says only which way the check went.
- **Teens use Linger as everybody else does.** Discord also gives teens
  stricter defaults (messages from strangers held back, sensitive images
  blurred, age-restricted servers closed); those keep strangers away from
  teens, and Linger has no way to meet random people: no directory of
  servers, no search for people, no messages from anybody outside a server
  whose invite they opened, nothing age-restricted. Any host can post an
  invite publicly, and the Linger community server (2026-12-03, its own
  section below) does, on linger.im, so people who don't know each other
  meet there, under its rules and the same Report, Block and removal as on
  any server.

**Not built, and why.** Apple's Texas notice lists three more pieces; none is
needed until something happens that Linger hasn't done:
- *Asking parents again after a significant change.* The developer decides
  what's significant; nothing so far is. When something is (a new age rating,
  say), Apple's Significant Change API and Play Console's significant change
  notice go in with it.
- *Consent withdrawn by a parent* reaches a developer's own server as an App
  Store Server Notification. Linger runs nothing that receives them, and
  Apple stops the app from opening for that child itself.
- *Screen Time's communication limits* for a child are for apps that let
  children message people their parents haven't approved; Linger isn't open
  to children.

**Alternatives turned down:** 18+ only (Matt: not what Linger is); 18+ without
asking the store (Apple's answer says an 18+ app must still ask); asking
everybody, everywhere (it would show Apple's and Google's sharing question to
people no law covers).

## Decided: the App Store listing (#779)

**Matt, 2026-11-24**, while App Store Connect was filled in for the first
submission (it carries 0.5.5; the age decision, #953, has its own section).

- **Guideline 1.2's "method for filtering objectionable material" is
  explained, not built.** Only people a host invited can post on a server at
  all: there are no public servers, no directory and no random or anonymous
  chat. The host and co-hosts delete messages and remove people, Report goes
  to them, and Block hides a person. The notes for App Review say so. If
  Apple rejects the app over it, the smallest filter Apple will take is built
  then, not before. The Linger community server (2026-12-03) still takes an
  invite to join, so the notes stand (its own section below).
- **The App Privacy label is "Data Not Collected".** Apple counts data as
  collected only when the developer or its partners can get at it; Linger
  the project gets nothing (`docs/releasing.md`, "Google Play"). It matches
  linger.im/privacy. The Linger community server doesn't change it (its own
  section below).
- **Not a trader**, on both stores (the EU's Digital Services Act): Linger is
  free, earns nothing and isn't a business, so no address or phone number is
  published.
- **Contact**: hello@linger.im, on linger.im's support and privacy pages; the
  app's Report a problem stays GitHub's issue forms.
- **Released by itself** once Apple approves (Matt, 2026-11-25, changed
  from by hand before submitting): nothing waits on the release, which is
  out already, and the website follows in its own pull request.
- **Every country but mainland China**, which needs government filings, and
  not on Macs or Vision Pro: the iPhone app is for phones, and the desktop
  app is the computer's.
## Decided: the door is the app icon, and phones pick a look (#961)

**Matt, 2026-11-26**, after mockups of the door as the app icon and of a
picker for it. The door with its light on replaces the pixel porch as the
app's icon everywhere: the computer apps, the iPhone and Android. One mark
on the phone, the website and anything else is what makes it Linger's.

- **The phones get a picker**, in Settings › Appearance: The door, After
  dark, Porch light, Daylight, Dusk, and The original (the porch, kept for
  whoever misses it). Each shows in the phone's own shape. The choice stays
  on the phone.
- **The phones' own looks come for free.** The iPhone's icon has the Dark
  and Tinted versions iOS shows when a person picks those for their whole
  Home Screen, and every Android look has the one-color layer Android colors
  to the wallpaper when Themed icons is on. Daylight and Dusk are those
  looks in fixed colors, for a person who wants them for Linger alone.
- **Android does it the usual way**: a launcher entry per look, with one
  on. Matt asked for it there too, after the first answer
  leaned against it, and a restart is fine as long as the app says so. Android
  ends an app when its first launcher entry is turned off, so the first
  change away from the door closes Linger once, and the picker says so
  beforehand; every change after that happens with Linger open. Checked in the
  Android 17 emulator: an icon already on the home screen takes the new look
  in place, and updating from 0.5.6's app keeps an icon on the home screen
  or in the dock where it was, showing the door. Other phone makers'
  launchers are untested.
- **The App Store listing's icon is the app's own**, so it changes with the
  next release. Google Play's listing icon is uploaded in Play Console.

---

## Decided: app themes named after the icon looks (#963)

**Matt, 2026-11-26**, after seeing six color themes mocked up on the app's
own test pages, each one passing the app's readability rules: "I think they
all look great and should all be in." Linger gets color themes named after
the app icon's six looks (#961), picked in Settings › Appearance › Theme on
the desktop and on phones.

- **Five dark themes first** (#964): The door (today's colors, the
  default), After dark, Porch light, Dusk and The original. All five keep
  the 16 name colors, so nothing in `linger-core` changes.
- **Daylight came after** (#965). It's a light theme, so it reverses
  "dark only, no light theme" (2026-09-28). It has a darker set of the 16
  name colors from `linger-core::PALETTE` (lightness 0.50, with the
  chroma of seven hues capped so none clips into its neighbour), its own
  amounts for the shimmer, the glow and the age fade, which were made for
  night, and the phones' status and navigation bars follow the theme.
- **The choice is per device**, like the interface size. It isn't sent to
  the server or synced between devices.
- **Amber still means something new for you**, in every theme
  (`docs/design/system.md`). A theme changes grounds, text and lines and,
  only where readability needs it, the exact shade of a semantic color,
  never what a color means.
- **Only colors change.** Each theme is a set of values for the existing
  color tokens. Layout, fonts, sizes and the design system's rules are the
  same in every theme.
- **Readability holds in every theme**, at the same floors as today: text
  4.5:1 on every surface, icons and marks 3:1, and all 16 name colors 4.5:1.
  The contrast test checks each theme.
- **Not part of this:** themes people make themselves (still "V3 or never" then,
  SPEC §6; moved up in #1102), and evening warmth that follows the clock. Porch light is the
  warm look, chosen by hand.

## Decided: Linger opens on The door's navy, then the theme (#965)

**Matt, 2026-11-27**: "We can do Linger always opens on navy, then your
theme, that's fine. I'm happy to do that across the board." What's drawn
before Linger's page runs can't know the theme: a computer's window is
built before the page, and a phone shows a launch screen the app can't
change per person (an iPhone allows one fixed one). So every start looks
the same, the way a website's loading look does, and the page then draws
the theme.

- **On a computer** the list appears at once in navy. Windows opened later
  are built in the theme, so only the start shows navy.
- **On a phone** the launch screen and the page's ground before it draws
  are navy, with light status bar icons, whatever the phone's own light or
  dark mode.
- **What it replaced:** a theme file kept for the next start (#967), a
  second copy of the choice that could fall behind the page's, and then a
  list kept hidden until its page said its theme (#968), which showed
  nothing on a slow start and couldn't wait without taking the focus after
  an update's restart.
- **Later, perhaps:** one settings file that both the window and the page
  read at start would open a computer in the theme from its first frame.
  Phones would still open on navy.

## Decided: a pull request runs the iPhone's start flows only (#971)

**Matt, 2026-11-27**: "these iphone tests are brutal....35-60mins per run
is outrageous", then "we desperately need the time savings." The iPhone app
in the simulator was 35 to 60 minutes on a pull request: #970's run spent 20
building the server from nothing, 11 building the app, and 9 on the flows.

- **A pull request runs only the start flows**: the app starts, takes a
  `linger://` link open and closed, and refuses a plain http address
  (`client/tests/ios`, tagged `start`). They need no Linger server, so none
  is built, started or warmed up.
- **Every flow still runs** for the nightly run on `main`, a release's pull
  request, a run by hand, and a pull request that changes the run's own
  flows, workflow or scripts. What only the full run catches (setting up a
  server, a room, sharing a photo, a restart) a pull request no longer
  shows; the nightly run does, the next morning, and opens an issue. The
  page those flows drive runs in the browser tests on every pull request,
  and the share window's screens in `share-window.yml`.
- **Only `main` saves the Rust build caches** (`ci.yml`, `package-check.yml`,
  `ios-simulator.yml`, and `share-window.yml`, which the nightly run now
  runs so that `main` keeps its caches too). GitHub keeps 10 GB of caches a
  repository and drops
  the oldest; each pull request's own copies (about 3 GB) pushed `main`'s
  out, so the next pull request built everything from nothing. A pull
  request now starts from `main`'s.
- **On a pull request that runs only the start flows, the at-rest check
  (#901) looks at the app signed out,** on its first screen, since no server
  is set up; signed in and connected, it runs every night and for a pull
  request that runs every flow.

## Decided: GitHub's issues are the work queue, and the owed checks are closed

**Matt, 2026-11-27**: "a lot of our workflows come from issues that we
open." `TASKS.md` had grown to 1,560 lines, with many tasks still marked
started or claimed: "A lot of them were checks that I wasn't able to do
manually. But we've had the app out for so long since some of those were
created that it's very obvious these are non-issues."

- **Work is picked from GitHub's issues.** `TASKS.md` keeps only the lines
  the next release's notes owe and a short list of work that is written
  down but not planned. It no longer holds milestone status: that is
  `ARCHITECTURE.md` §10 and *Build order* in `AGENTS.md`.
- **The real-world checks marked owed on shipped work are closed**, by daily
  use rather than by running them: the Buddy list client's desktop tries
  (M15), the phone tasks' checks on a Pixel and by TestFlight testers, the
  four people on four networks for an hour (T-1402), the desktop microphone's
  and Linux devices' checks (#904, #905), and every screen-sharing check,
  T-1908 included. So **M15 and M16 are closed**: what they never built is
  on `TASKS.md`'s list. A problem anybody finds now is an issue like any
  other.
- **Nothing was lost.** Each section moved to `docs/tasks/` as it stood
  (`m15.md`, `mobile.md`, `m16.md`, and the ends of `v1-polish.md` and
  `m12.md`), and the rest went to `queue-2026-11-27.md`, with its marks
  unchanged.

## Decided: personal entrance sounds are cut

**Matt, 2026-11-28**: "a personal entrance sound can get scrapped. I don't
plan on building that personally for users."

They were SPEC §4.1's sound each person picks, played for the others in a
room when they arrive: 12 to 16 bundled sounds, and uploads of up to 2
seconds (T-901…T-903). They had waited as V1's last item since 2026-08-21
and were never built.

- **Every sound Linger plays now stays**: the voice cues, the knock, the
  message cues, and the door chime, one shared chime for an arrival, off by
  default. Parity decision 12 (`docs/design/parity.md`) made the door chime
  the first step toward entrance sounds, which would later replace it. It now
  stays as it is.
- **The rules those sounds keep stay in SPEC §4.1**, where they were written
  for entrance sounds: the global mute, quiet hours, and the door chime's
  once per 5 minutes for the same person.
- **Gone from the plans**: SPEC §6's item 4, the entry in `TASKS.md`, the
  last line of *Build order*, and `assets/sounds/`, which waited for the
  bundled set. The full plan is still in `docs/tasks/queue-2026-11-27.md`.
- **What's left in the code** is never set by any app: the `entrance_sounds`
  table, and an `entrance_sound` field on `User`, `PATCH /me` and
  `room.enter`. #974 drops the table and stops the server reading or writing
  it. The fields stay on the wire, always null, so older apps see what they
  always have (PROTOCOL §9).

## Decided: the Linger community server, chat.linger.im

**Matt, 2026-11-29 and 2026-12-03.** A Linger server Matt hosts, at
chat.linger.im, with an invite anybody can open, posted on linger.im and on
his X account. People can try Linger there before anybody in their group
hosts a server (most can't judge an app from screenshots, and hosting costs
a little time and money), ask questions, hear what's new, and give feedback.
Hosting servers for other people is separate and later (#81).

- **It's one more host's server**, like any friend's. Matt: "The application
  is the application and the people who host the servers are the people who
  host the servers. I just so happen to also host a server." Nothing in
  Linger knows it: the app has no address for it, and the store listings
  don't mention it. Somebody has to seek out its invite to join.
- **So the project's privacy answers don't change.** Apple's label stays
  "Data Not Collected", Google Play's Data safety answers stay as they are,
  and linger.im/privacy doesn't name the server or its host, as it names no
  other host. The privacy page's "the host can read everything on their
  server" covers it as it covers every server; the server says who hosts it
  in its own welcome message. Mastodon's official app reads it the same way:
  its maker runs mastodon.social, and its App Store label says Data Not
  Collected. Apple's definition turns on whether the developer can get at the
  data, so a stricter reading is possible; Matt chose this one.
- **One invite, for any number of people, that never expires.** It lives in
  the website's `site.json`, so replacing a revoked one is one change; the
  README points at linger.im, not at the invite.
- **Nothing exists for it alone**: no public listing, no switch only it has.
  Its rules are pinned in #hangout and repeated in #hangout's message of the
  day, because any member can unpin a message (PROTOCOL §4) and only the
  host or a co-host sets a message of the day (§3). Report, Block and
  removal are the moderation, as on every server; co-hosts join as Matt's
  friends arrive.
- **DMs stay on.** Matt: DMs are core, and a server without them undercuts
  the point. It's revisited only if a real problem happens.
- **Still invite-only**, Matt holds: nobody posts without opening an invite.
  So the stores' review notes stand as written.
- **On the same droplet as Matt's own server** (Matt, 2026-11-29: keep the
  bill the same, look again if it grows), in its own container with its own
  CPU and memory caps, a smaller upload pool, and its own voice port.

## Decided: boards, a room for keeping things (#987)

**Matt, 2026-12-03**: "I really like the concept for boards. I like that a lot.
I want to build that out. It's perfect for what I was thinking of."

Things worth keeping get lost in a room's scroll: guide videos, raid comps,
recipes. A board is a new kind of room for them. A room is for talking, a
board is for keeping. SPEC §4.21 has the rules, PROTOCOL §3.2 and §4 the wire,
and #988 to #992 build it, one at a time.

- **A board holds posts, and a post gathers flat replies.** Each post is one
  subject ("WoW dungeon guides"). Nobody replies to a reply.
- **Newest activity first, pinned posts on top.** One plain rule, the way
  search is newest first: nothing is ranked.
- **New is bold, never a count.** No reply counts, no unread numbers (AGENTS
  rule 3).
- **A board is a room everywhere it can be.** People are in it, it has a
  topic, and what's posted on it reaches Media, search and the export. It has
  no voice, no `/poll` and no message of the day.
- **Anybody on the server starts a post or replies**, as anybody pins; the
  host and co-hosts make boards, as they make rooms (SPEC §4.16).
- **Every post and reply has Copy link**, built on the message links of #993,
  which settles their shape.
- **Chat rooms don't change.**

**Why boards aren't the threads SPEC §2 rules out.** That line is about side
conversations branching off a message in a chat. There, a reply grows a
conversation of its own beside the room, the room's talk splits into places
somebody has to open to follow, and each place wants its own "new" marker,
which is the to-do list principle 2 removes. Boards do none of that to a
room: nothing branches off anything said in one, and a room reads exactly as
it did. A post is a place of its own, started on purpose on a board, for
something meant to be kept (principle 3), and its replies are flat, so a post
doesn't branch either. So SPEC §2's line now says "side conversations
branching off chat messages", AGENTS rule 10 says the same, and the line stays
never-build. The README's never-list and the `linger-report` skill were
narrowed with it.

**Matt, 2026-12-03, on reading the docs** (#988), three changes to what they
first said:

- **New is per post.** Each post keeps each person's place in it and stays
  bold until they open that post; opening one, even from a notification,
  leaves the others bold. The first draft kept one place per board, so a
  visit cleared every post's bold. It's still weight, never a count.
- **A reply can quote**, an earlier reply or the opening, exactly as a reply
  in a room quotes a message. The post stays one flat list: a quote doesn't
  nest the reply or start anything.
- **The host and co-hosts can delete a whole post, replies included, in one
  step** ("Delete post and replies"), for spam or something that shouldn't be
  there. It asks first and can't be undone. Whoever started a post still
  deletes only their own opening, and other people's replies stay under
  "Deleted post".

**Settled in the docs pull request (#988)**, beyond what #987 said:

- **A post nobody has opened counts from where it stood when they joined the
  server**, so somebody new isn't handed every post ever written as new.
- **The board's row is bold when one of its posts gets something new**, until
  its list of posts is looked at; opening a single post from elsewhere leaves
  the row bold, so news on another post isn't hidden.
- **Deleting a post's opening goes as deleting a message does.** Its title and
  files go with it; other people's replies stay, since only their authors, the
  host or a co-host delete those. It takes no new replies.
- **Pins are posts**, so the top of a board is its pinned posts.
- **Older apps don't see boards** (PROTOCOL §9, checked against 0.5.5's code).
  An app from before boards can't read a room of a kind it doesn't know, and
  one board in its `ready` would leave it looking connected to an empty
  server. So the server leaves boards out for any app that doesn't say it
  knows them, and the oldest app a server works with stays where it is.

## Decided: Windows through the Microsoft Store (#372)

**Matt, 2026-12-05 and 2026-12-06.** The Windows download isn't code-signed,
so everybody who installs it sees "Windows protected your PC" and has to
click past it, and a computer with Smart App Control on refuses it outright.
Of the ways out (Microsoft's comparison, checked again 2026-12-05), only the
Microsoft Store removes the warning from the first install, and it's free: a
certificate, from $10 a month to a few hundred dollars a year, still warns on
each new version until enough people have installed it. Matt made the Partner
Center account (an individual one, published as "Matt Guenther", as on
Google Play and the App Store) and the name "Linger" was reserved on
2026-12-06.

- **An MSIX, which the Store signs.** The Store signs an EXE or MSI only if it
  arrives signed already, which is the certificate again. Tauri makes no
  MSIX, so `scripts/windows-msix.ps1` packs the files the setup.exe installs
  around a manifest of its own. Same program, so nothing drifts between the
  two.
- **One program that asks where it runs.** The Store's copy is the same
  `linger-client.exe`; Windows gives a program running from a package an
  identity, and the program asks for it (`packaging.rs`). It leaves updating
  to the Store, starts at sign-in through its package's startup task, and
  notifies under its package's name (ARCHITECTURE, "Windows gets a Microsoft
  Store package too").
- **Everybody on Windows is sent to the Store** (Matt, 2026-12-06), and the
  download stays on GitHub, unsigned, with its updater, for a computer with
  no Store (a work computer that blocks it, a stripped-down Windows, Windows
  10 before 2004). Signing the download isn't worth its cost: Azure Artifact
  Signing is $10 a month, and even signed, a new program still warns until
  enough people have installed it. Submitting each release to the Store is a
  step of the release (`docs/releasing.md`).
- **Linger goes to the Store at 1.0** (Matt, 2026-12-06). The Store refuses
  a version that starts with 0, so the release after Google Play approves
  Linger is 1.0, and it's the first in the Store. The package's version is
  Linger's with a fourth number of 0 (1.0.0.0), so the two never differ.
  The name "Linger" is reserved only until about 2027-03-06, three months
  after it was reserved, unless something is submitted: if Google Play
  hasn't approved Linger by mid-February 2027, that's Matt's call.
- **Public from the day it's published** (Matt, 2026-12-06): there are few
  people using Linger yet, so a private first audience buys little.

## Decided: Share's bigger options, and what a host can keep them to (#1031)

Made while Matt was away (2026-12-11, game streaming), to be looked at in the
morning. Each says how to undo it.

- **Best (1440p, 60 fps) and Original size (up to 4K, 60 fps)**, offered first,
  only where the server says it allows them (`screen_quality`) and the
  sharing computer's graphics card makes H.264 that big. They're H.264 alone:
  VP8 at that size would take the sharing computer's processor, which is
  what the card is for.
- **The rate follows the picture's size, not the option's name**: a 1080p
  screen shared at Original size goes at 1080p's rate. Starting rates, by
  eye, as #1031 says: 8 Mbit/s at 1080p 60, 12 at 1440p, 20 at 4K.
- **High goes from 6 to 8 Mbit/s, but only on a server that says
  `screen_quality`.** That's #1031's starting rate for 1080p 60, and it
  costs a host about a third more upload per watcher at High. A server from
  before gets exactly what it took then (6 Mbit/s, 1 MiB frames). Undo:
  `bits_for` in `screen_shell/common.rs` and `bitsFor` in `presets.ts`.
- **`LINGER_SCREEN_QUALITY`, `original` by default.** A host who sets `low`
  has the server turn away a 60 fps hello, so an app from before 0.5.6 that
  picks High there is told the server didn't take the share; new apps offer
  Low alone there. Turning it away is the only way an old app's High stays
  inside what the host chose. Undo: the `allows_fps` check in
  `screen_socket.rs`.
- **The ceilings**: up to High, today's 10 Mbit/s and 1 MiB frames; Best 20
  Mbit/s, Original 30, both with frames up to 4 MiB and a watcher's waiting
  room of 8 and 12 MiB (`ScreenQuality::ceiling`). The costs in the host
  guide are estimates from the rates, marked so, until they're measured on a
  real server.

## Decided: AV1 where the sharer's card makes it, and who is sent it (#1032)

Decided without Matt, overnight 2026-12-11, under his brief for the game
streaming work. Each can be undone where it says.

- **No new field in `GET /server`.** Every server since 0.5.3 (#711,
  checked against 0.5.5) reads a hello's format lists
  leniently: a name it doesn't know is left out, not refused
  (`known_codecs` in `crates/linger-core/src/screen.rs`). So an app names
  `av1` to any server, and an older one sends H.264 as before. #1032 had
  planned to ask only servers that say they know it; that's not needed.
- **The server's choice stays as it was**: the first of the sharer's
  formats that every watcher plays, for everybody. One watcher without AV1
  means what that rule gives today, H.264 most often. Sending each watcher its own best would
  have the sharer make and upload both, two thirds more of the sharer's
  upload, which is often a home connection's, for a picture about the same.
  To change it, `choose` in `crates/linger-server/src/gateway/screens.rs`.
- **Two thirds of H.264's rate** (`Speed::av1_bits`,
  `client/src-tauri/src/screen_shell/common.rs`), as #1032 says: about the
  same picture for a third fewer bits.
- **A watcher asks for AV1 only where its engine plays it on the graphics
  card** (`hardwareAcceleration: "prefer-hardware"`, `decoderConfig` in
  `client/src/lib/screen/presets.ts`): on the processor a big share's AV1
  costs far more than its H.264. The WebCodecs spec makes that a hint, so
  only Chromium's engine is asked (the Windows app, Android), whose answer
  is no without a decoder on the card; the iPhone's and a Mac's WebKit get
  H.264 (`holdsToHardware` in `client/src/lib/screen/probe.ts`, which is
  where to add an engine once it's shown to hold to it). The Linux app never asks (#730: its
  WebKit plays shared screens with GStreamer's software decoders), which
  also settles #1032's box about Linux watchers at each option: they get
  H.264, as measured for #730. To change it, `playable` in
  `client/src/lib/screen/probe.ts`.
- **Only the desktop apps' shells make AV1**, never the page: the page's
  path stays as it was, the fallback.
- **The Windows app offers AV1 only where its card's first key frame is
  one a watcher can start from** (`trial_of` in
  `client/src-tauri/src/screen_shell/windows.rs`): Microsoft documents no
  shape for what its AV1 encoders hand out, and nobody here has an AV1 card
  on Windows to see. The trial checks it once a run; a card that fails it,
  or whose AV1 won't open at a share's size, shares H.264 alone, as before.
- **An AV1 encoder that fails after a share has started ends that share**,
  as an H.264 one failing does today, and gives up AV1 alone for the run:
  the next share is the card's H.264, never the page's (`gives_up` in
  `client/src-tauri/src/screen_shell/windows.rs`, `in_av1_branch` in
  `linux.rs`). Carrying on in H.264 mid-share would be rarer than the
  plumbing is worth. The Linux app also tries AV1 at a share's size once a
  run before it offers it there (`av1_encoder_at`), as `biggest` tries
  H.264 at the big options.

## Decided: the Linux app shrinks the picture on the graphics card, and goes back by itself (#1033)

Decided without Matt, overnight 2026-12-11, under his brief for the game
streaming work. Each can be undone where it says.

- **Only with the card's own encoder.** NVIDIA's H.264 encoder gets CUDA's
  scaling, VA-API's gets `vapostproc`; any other computer shrinks on the
  processor as before. An AV1 encoder from another maker isn't fed from this
  card's memory. To change it, `scaler` and `fed_by` in
  `client/src-tauri/src/screen_shell/linux.rs`.
- **It knows it works by the first picture.** The start on the card must
  bring a look at the picture, back from the card and not black, within 3
  seconds (`FIRST_PICTURE_WITHIN`, `opened`); black ones before it are
  waited past, as a game's loading screen is black. A picture the card
  couldn't read can come out black with no error, the way WebKit's did on
  Matt's two-card desktop (T-1907). Otherwise that pipeline is taken down,
  nobody hears of it, and the share starts on the processor with today's
  pipeline; the rest of the run shrinks there (`CARD_SCALING_FAILED`). A
  share whose screen stays black for its first 3 seconds shrinks on the
  processor too: no worse than today.
- **The card's encoders are tried on the card's pictures first.** No
  encoder is fed until somebody watches, so the start's check can't see
  one refuse the card's memory. Once a run, each is fed a few plain
  pictures shrunk on the card as a share's are (`card_takes`); where the
  H.264 encoder won't take them, shares shrink on the processor, and where
  AV1's won't, a share on the card goes without AV1.
- **A second connection from the portal** (`spare` in `Picked`): the card's
  try reads the stream on its own, so one that fails can't leave today's
  path a connection in an unknown state. The portal opens a new one each
  time it's asked (`handle_open_pipewire_remote`, xdg-desktop-portal 1.22).
  It's asked for only where the card's scaling would be tried
  (`may_scale_on_card`), and given 2 seconds; without one, the share shrinks
  on the processor.
- **The portal is asked for no more than the share's frame rate**
  (`max-framerate`, `card_source_caps`), T-1914's other leftover, only on the
  card's path: a portal that can't say it is offered the same caps without
  it.
- **An error after the share has started** counts against what it names:
  an error from AV1's branch takes AV1 away, and the card's scaling (an element named
  `card-*`) takes the scaling away. One that names neither, from a share
  shrinking on the card, takes only the scaling away, so the next share is
  today's pipeline and, failing again, is judged by today's rule, which takes
  the encoders it used (`failed_parts`). A share keeps the encoders that
  worked before #1033 unless they fail without it.

## Decided: the Linux app's share sound, through PipeWire (#1034)

Decided without Matt, overnight 2026-12-12, under his brief for the game
streaming work. Each can be undone where it says.

- **PipeWire's own tools, not its library.** `pw-record`, told to link
  itself to nothing, records; `pw-dump` shows the graph and `pw-link`
  links each program's output to the recording, run as child processes
  about once a second. A Rust binding would link libpipewire into the app,
  which then wouldn't start on a computer without it, and an old install
  updated from inside the app gets no new packages. GStreamer's PipeWire
  source was tried first: told not to link itself, it doesn't finish
  starting until something is linked to it (GStreamer's PipeWire 1.6.12),
  so nothing could be. Without the tools, "Share the computer's sound"
  isn't offered, and the picture goes alone as before. To change it,
  `screen_sound/linux.rs`.
- **PipeWire 1.4 or later, handling the computer's sound.** 1.4 (2025) is
  the first whose `pw-record` writes raw samples (`--raw`); an older one
  stops at once on it, so Ubuntu 24.04 and Debian 12 aren't offered the
  computer's sound. Nor is a computer whose PipeWire has nothing to play
  or record sound through (no node of class `Audio/`), as where PulseAudio
  plays it: PipeWire keeps the cards' devices there, with none of their
  outputs. The page asks once a run, so a computer with nothing at all to
  play or record sound through when it asks (a headset not yet connected,
  and no other) isn't offered it until Linger starts again. To change it,
  `RAW_SINCE` and `plays_sound`, called from
  `available` in `screen_sound/linux.rs`.
- **Whose sound it is comes from process numbers alone**: the one a program
  reports (`application.process.id`, on its node or its client) and the one
  PipeWire saw connect (`pipewire.sec.pid`). For a Pulse program, which
  Linger's own voice is (cpal's PulseAudio client), the second is PipeWire's
  Pulse server's, so the first is what tells; checked on this computer for
  PipeWire, ALSA and Pulse programs and for Linger's own speakers. An output
  is linked only if one of those is a number and none is Linger's or one
  it started (its web views, which are its children), so one that says
  nothing is left out: no game sound is no worse than today, and the call
  coming back would be. Which are Linger's is asked of the system one
  number at a time, as "is this my child" (`waitid`, which tells nothing
  about another process and reaps nothing), never by listing what runs:
  the app reads nothing of `/proc` (hard rule 2, and the privacy test,
  which now catches `/proc` however it's written). Of the graph, only
  numbers, classes and channels are kept; names are skipped as it's read.
- **An output that plays other outputs' sound on is left out**: a filter or
  loopback's (it says so with `node.link-group`), one fed through links
  from another output, and an effects program's once it records one. Its
  sound may be Linger's voice; the programs' own outputs are taken before
  it. A program of its own (not a loopback) that plays a microphone or a
  line-in on isn't caught, and goes into the share.
- **Only what Linger linked stays linked**: anything else linked to the
  recording, by hand or by another program, is unlinked at the next look.
- **Left, right and mono only**: a mono output goes to both sides, and a
  surround output's centre and bass are left out.
- **What plays as the share starts is linked before the share says it has
  sound**, and what starts later within about a second.

## Decided: the Mac through the Mac App Store (#1053)

**Matt, 2026-12-13.** Linger had no Mac version: on 2026-08-27 it was held
back because notarizing needs Apple's $99-a-year membership (above, "v1 ships
unsigned"). The membership exists now, for the iPhone app, so that blocker is
gone, and Matt wants Linger in the Mac App Store at 1.0, beside the Microsoft
Store.

- **The Mac App Store only.** No Mac download on linger.im and no in-app
  updater on a Mac: Apple updates it, as on the iPhone. This follows the
  Windows plan, where everybody is sent to the Store, and it needs no
  Developer ID certificate or notarizing at all. Until 1.0, Mac testers get
  it through TestFlight, as the iPhone's testers do.
- **One listing with the iPhone app.** The Mac app has the iPhone app's id,
  `io.github.itsmattguenther.linger` (`tauri.macos.conf.json`), which Apple
  requires for the Mac to join the iPhone app's App Store page; Windows and
  Linux keep `com.linger.desktop`. The id can't change after the first upload.
  A Mac running Linger from source takes the new id too, so its first run
  after this starts with no servers, as a new install does: they're added
  again.
- **The App Store's sandbox.** Every app it sells runs there: Linger may reach
  servers, take voice in, use the microphone and read and write the files a
  person picks or saves to Downloads (`Entitlements.macos.plist`), and its
  copy knows it's the store's by the sandbox (`packaging.rs`).
  `scripts/mac-sandbox-check.sh` opens it in the sandbox on GitHub's Mac;
  signing in, voice, notifications and the talk key are checked by a person
  on a real Mac, through TestFlight, before 1.0.
- **Sharing a screen from a Mac comes after this.** Watching works already.
  It came in #1062 (below).
- **Changed by Matt, 2026-12-15: not at 1.0 but now, as 0.5.6.** Each platform
  has a version of its own on Apple's page, so the Mac doesn't have to wait.
  The people using it are friends who don't mind a rough edge, and what they
  find can be fixed while Google Play's test runs, so 1.0 goes out with it
  done. The Microsoft Store still waits for 1.0. A friend tries the build on
  a real Mac before it's submitted.
- **How to undo it:** delete `tauri.macos.conf.json`, the two Mac plists and
  `mac.yml`, and remove the macOS platform from the app in App Store Connect
  before anything is submitted for review.

## Decided: a second noise remover, RNNoise, after WebRTC's (#1055)

**2026-12-14, for #1055.** More than one person said **Remove background
noise** wasn't strong enough on a computer, the latest with a ceiling fan's
hum coming through to everybody. Measured on recorded speech with air
conditioners, a washer, a vacuum cleaner and a made fan behind it, each 15 dB
under the voice, through the app's own clean-up (`voice/cleanup.rs`):

- **What was wrong.** WebRTC's suppression, all there was, takes about 12 dB
  off steady noise, and left these 23 to 30 dB under the voice between words.
  The levelling after it turns what's left up with a quiet voice: in the test
  for this, a fan behind a microphone 20 dB quiet came out 5 dB louder than it
  went in.
- **WebRTC's strongest setting** (Very high) only got the fans and air
  conditioners to 34 to 38 dB under, and changed the voice more than the
  default did.
- **RNNoise**, from `nnnoiseless`: a small network that has learned what a
  voice sounds like, in pure Rust, with its model built in. BSD-3-Clause, as
  `sonora` is. It adds about 1.2 MB to the app (about half a megabyte to the
  download) and well under one percent of one processor core.
- **Both, WebRTC's first.** RNNoise alone changed the voice least, but in a
  third or more of runs of made steady hiss at -55 to -45 dBFS it took the
  hiss for a voice and left it, which would have been worse than before.
  With WebRTC's under it the worst case is what it was. Together they leave
  the noises 44 to 62 dB under the voice (typing 35 to 40), close to silent,
  and the voice changes a little more than it did, by about half a decibel.
- **Between echo cancelling and levelling,** so the echo canceller has the
  microphone as it came and the levelling has the voice with the noise gone.
  That makes the clean-up two `sonora`s with RNNoise between, and the voice
  is carried 6 dB down from the first to the limiter, since `sonora` clips
  what it hands over at full scale. It's turned down at the end of the
  first, not the start: the echo canceller tells a microphone clipping on
  loud speakers by samples at the very top.
- **DeepFilterNet wasn't taken:** stronger again, but several times the size
  and the processor, and RNNoise met the bar.
- **Unchanged:** the switch still means what it says, and off sends the
  microphone as it came. The phone app keeps its web engine's own noise
  suppression, which Linger can only turn on or off. Echo cancelling waits
  for a concrete case.
- **Not proven by ear on a real fan:** the recordings were made, not caught
  in a room, and whether friends hear the difference is for after the
  release.
- **How to undo it:** take `nnnoiseless` out of `client/src-tauri/Cargo.toml`
  and RNNoise out of `voice/cleanup.rs`, which then needs no second `sonora`
  and no headroom.

## Decided: sharing a screen from a Mac (#1062)

**Matt, 2026-12-14.** A Mac watched shared screens but couldn't share one.

- **The Mac app needs macOS 14 (Sonoma) or later**, up from 13
  (`tauri.macos.conf.json`). macOS 14 has the system's own picker for
  "choose what to share" (`SCContentSharingPicker`), which keeps Linger
  from ever seeing a list of windows or apps (hard rule 2); on 13 Linger
  would have had to draw its own picker from such a list. Macs that can't
  run 14 (from about 2017 and before) can't install Linger. Nobody was
  using the Mac app yet outside TestFlight, so nobody is left behind.
- **The shell captures, encodes and sends**, as on Windows (#1030):
  ScreenCaptureKit for the picture and the sound, the Mac's own H.264
  encoder (VideoToolbox), and the screen socket from the shell
  (`screen_shell/macos.rs`, `screen_shell/sender.rs`). WebKit's own
  screen sharing in the page was not used: nothing showed it working in a
  Mac app's window in the App Store's sandbox, and it can't carry the
  computer's sound.
  There is no page share to fall back to, so a failed share says why and
  the next Share asks macOS again.
- **A shared window sends that program's sound alone**, which is what
  macOS gives for a window; a whole screen sends every program's sound but
  Linger's own (its voices and chimes, played by the app itself). Sound
  played inside Linger's window (a video in a chat, a watched share's
  sound) is WebKit's, from processes of its own, and isn't known to be left
  out. Core Audio's process taps, which could pick programs by hand, were
  not used: they'd mean asking for another permission, and the picker
  already says what goes.
- **How to undo it:** the page's `sharesFromMac` (`shell.ts`) turned off
  takes Share away on a Mac again; `minimumSystemVersion` can go back to
  13.0 only with it.

## Decided: where you're signed in, and the kind of device is all a server keeps (#1085)

**2026-12-16, for #1085.** Somebody who lost a phone had one way to sign it
out: change their password, which signs out everything else too. Now Settings
lists where you're signed in on a server and can sign out one place. To be a
list anybody can read, each line has to say what it is.

- **A server keeps the kind of device, one word of six, and nothing more:**
  Windows, Mac, Linux, iPhone, Android, or another. The server already had when
  each one signed in and when it was last used, and the three together tell
  your phone from your computer.
- **No device name.** "Sam's iPhone" reads better, but it puts a name somebody
  gave their phone on a server a friend runs, where it would sit in the
  database and its backups. No model either: it says more about a person than
  the list needs.
- **No IP address and no place.** Lists like this often have both. Keeping
  addresses would make every server a record of where its people have been,
  for a hint that is often wrong (a phone network's address can be a city
  away). Linger stores no address anywhere, and this isn't the reason to start.
- **The app says it, in the sign-in itself.** The server could have guessed
  from the request's user agent, but that names versions and models, and a
  guess is worse than a word the app knows. It's a field in the body rather
  than a header, since a server from before would refuse a header it doesn't
  name.
- **Only you see yours.** The app shows it to nobody else, the host included.
  Whoever runs the machine can read its database, as with everything else there.
- **No password to sign one out.** It's for a moment of worry, from whatever
  device is at hand, and the worst somebody holding your unlocked phone can do
  with it is sign your devices out, which signing in undoes.
- **No iPad.** The app has no iPad version, and one running the iPhone's
  can't be told apart reliably. It's an iPhone here.

---

## Decided: one of your devices lets the next one in (#1083, #1086)

**2026-12-16, for #1086.** Getting Linger onto a second device took an address, a
username and a password, and most people had only ever seen the address inside
an invite. Copying it from Settings (#1059) helped, and still left three things
to type. Now a device that's signed in shows a code, the new one uses it, and
the first asks before it lets the second in.

- **The signed-in device shows the code, and the new one reads it. Never the
  other way round.** Many sign-ins work backwards: the new device shows a code,
  and you type it, or point your camera at it, on the one that's signed in. A
  stranger can send you *their* code with a good story, and you've let them in.
  Here there's nothing to enter on a signed-in device, so there's nothing to be
  talked into entering.
- **The code isn't the key. The yes is.** A square code gets photographed and
  shown on shared screens. So using one only brings up a question on the device
  that made it. A stranger who is quicker than you gets that question asked
  about them, and you're told to say no.
- **Two digits, on both screens.** They tie the question to the device in front
  of you. Two are enough to notice a wrong one, since a stranger can't choose
  theirs or try again, and more would only be harder to read.
- **Only the sign-in that made the code can answer.** Not your other computer in
  the next room: nobody there is looking at the new device.
- **Nothing is easy to press by accident.** The question takes the place of the
  code the moment somebody uses it, so a click already on its way to Copy link
  could land on Let it in. It can't be answered for its first seven tenths of a
  second, and neither button has the focus, so Enter alone does nothing. Tab
  still reaches both, for anybody with no mouse.
- **Eight letters and digits, 15 minutes, once.** Short enough to type from a
  phone held in the other hand, long enough to go and install the app first.
  That's about 40 bits. With ten tries a minute from an address, and a yes still
  needed, guessing one is hopeless.
- **The new device makes its own ticket**, the secret it waits with. If the server
  made it, a phone that lost its signal as the reply came back would have used
  the code without knowing, and trying again would tell it a stranger had.
- **The signed-in device keeps the code it's showing in its own storage**, until it
  ends. People close Settings while their phone gets the app, and the question is
  only ever asked there. The code lets nobody in without the yes, so there's
  nothing to hide from somebody already at that computer.
- **Kept in the server's memory, not its database.** A restart forgets every
  code, and making another is one press. Nothing about them reaches a backup.
- **The page the camera opens says nothing about whose code it is.** The first
  drawing had "Add this phone to The Treehouse, as @maya". But anybody who sees the
  square can open that page, so it's the same for every code, and the app names
  the server and the account once the code has been used.
- **The square is drawn by the app**, with `uqr` (MIT, no dependencies of its
  own, about 4 KB of the download). Dark squares on white in every theme, because
  plenty of cameras can't read one the other way round. Linger doesn't read
  them: the phone's own camera does, so Linger asks for no camera.
- **The password stays the way in without another device**, as a sign-in link
  from the host is for a password nobody remembers (#581).

---

## Decided: many more themes, theme files, and making your own (#1102)

**Matt, 2026-12-23:** "I want to create a bunch of new themes that people can
select", "popular themes too like Monokai", and "allow people to upload their
own theme so that they can style it how they want", with "a page where they can
make their own theme". Custom themes were "V3 or never" (SPEC §6) until then.
Matt picked from working mockups on 2026-12-24. What it does is in SPEC §5.3;
this is why.

- **A drop-down with small pictures**, not cards. Six cards filled a screen of
  Settings, and there are 26 themes now. It takes one line however many there
  are. A list that's always open and a grid of pictures were mocked up beside it:
  both make Settings longer with every theme.
- **On a phone the list stays open after a tap.** Closing at each tap meant
  opening it five times to try five themes. The page behind it is dimmed less
  than behind other sheets, since looking at the page is the point.
- **A theme can't change the 16 name colors.** A color is how you know who's
  talking, and it's their choice, not the reader's. A light theme gets Daylight's
  set and a dark one The door's, so those colors are proven once, not per theme.
- **A theme that can't be read isn't kept.** The app offers the closest shade
  that works instead of only refusing. A warning people can skip would mean
  somebody opens a pretty file and can't read an away message a week later.
- **Eleven main colors, and Linger works out the rest.** The app uses about 50.
  Nobody wants to pick 50, and most follow from the main ones: a border from the
  buttons, a tint from the amber. The others can still be set one at a time,
  under "All colors".
- **Files are the only way to share.** A file a friend sends needs no server, no
  account and nobody to moderate it. A gallery would need all three.
- **The six themes Linger already had keep their exact colors.** They were tuned
  by hand and people use them. The new ones go through the same calculation as a
  person's own.
- **Making a theme is for the desktop first.** It needs the app beside the
  colors, and a phone shows one screen at a time.
- **Amber's job stays amber's.** In Omarchy Things the scheme's own accent is
  red, and in Linger red means a problem. So its amber marks what's new, and its
  red colors the window's edge.
- **Where the schemes come from.** Nine of the eleven publish their colors under an
  open license (MIT, or Apache 2.0 for Tokyo Night). Gruvbox says MIT/X11 in its README,
  with no license file. Monokai's first version, from 2006, came with no
  license at all, so Linger starts from the copy in VS Code, which is MIT. Omarchy
  Raiders, Omarchy Things and Ozark are Matt's own Omarchy themes, and Thunder
  Tassels is by @Gleasonmt, whom Matt asked for by name. All four are MIT.
  They're called by the names people know them by, which is how every editor
  lists them, and nothing says their makers have anything to do with Linger.

---

## Decided: agent skills sit in a folder in every download (#1120)

**Matt, 2026-12-27:** "Let's say on windows the app installed in C:\Program
Files\Linger I would expect a subfolder "agent_skills," or something similar,
and inside that folder are the ai skills. People can find them and install
them if they want."

- **No button in Settings, and no writing into an agent's folders.** Both were
  offered. An agent only reads its own skills folder, so somebody still copies
  a skill there, and that stays their choice.
- **The folder ships whole.** The packages take `agents/skills/` as it is, so a
  skill added later needs no packaging change.
- **An AppImage and a Mac app have no install folder**, so there the skills are
  inside the file and inside the app, and the user guide says how to reach
  them. The app doesn't unpack them anywhere.
- **Arch keeps `/usr/share/linger/agents/skills`**, where people's agents may
  already be linked.
- **The phone apps don't carry them.** An agent on a phone can't read another
  app's files.

---

## Decided: you can DM yourself (#1129)

**Matt, 2026-12-31,** on a friend's request: spec it, and see it in the app before it's built.
SPEC §4.13 used to say no: "a note to yourself is a text file". What the friend asked for isn't
notes. It's getting a photo or a link from an iPhone to a Linux computer, and a text file stays on
the device it was made on.

- **It's a DM, not a notes feature.** No folders, no titles, no reminders, nothing a DM doesn't
  already do. If somebody wants more than that, they want a notes app.
- **You're in People, like everybody else** (Matt, after a first mockup that had a row called
  "Yourself" among the rooms, or a button at the top of the list): "put your name under people,
  just like everybody else, and then you can click on your own name as if you are a user". A
  one-to-one DM already lives on its person's row, so there's nothing new to learn and no new
  name, button or menu item. The cost is that your name and status show twice in the list, at the
  top and in People.
- **It never lights up.** A lit row says somebody wrote to you. Nobody did.
- **One on each server.** Accounts don't span servers (SPEC §1), so neither can this.
