# Linger — Product Specification

**Version:** 0.4
**Status:** V1 built; V2's knock, search, DMs and voice built
**Author:** Matt Guenther
**License:** AGPL-3.0

---

## 1. What this is

Linger is a small, self-hosted place for a group of friends to hang out. Text rooms,
presence, and file sharing. One person runs a server; their friends install a client
and connect to it.

It is not federated. It is not a platform. There is no company in the middle, no
account system that spans servers, and no discovery mechanism in V1.

It borrows the good parts of Discord, IRC, Ventrilo, and AIM, and deliberately omits
the machinery those platforms added once they had to serve millions of people or
generate revenue.

**The name.** To linger is to stay somewhere with no agenda and no obligation to be
doing anything. That is the product thesis in one word.

The product name is **Linger**, capitalized in UI text, window titles and
installer metadata. Technical identifiers, commands and filenames may remain
lowercase; they are not the displayed brand.

An instance is **a server**. Earlier drafts coined a private vocabulary for these
concepts; it was dropped before any UI was built. Plain words travel further than
clever ones, and everyone joining a Linger server already knows what a server, a
room, and a status are.

### Vocabulary (use these terms everywhere — UI, code, docs, error messages)

| Concept | Term | Never call it |
|---|---|---|
| An instance | **a server** | stoop, guild, workspace, community |
| A text channel | **a room** | channel |
| A room for keeping things, made of posts | **a board** | forum, channel |
| One subject on a board, with its replies | **a post** | thread, topic (a topic is what a room is about) |
| Being present in a room | **in the room** | sitting in, joined, connected |
| The person running it | **the host** | admin, owner |
| Somebody the host gave their powers in the app | **a co-host** | admin, moderator, mod |
| Media/link archive | **media** | the shelf, gallery |
| A user's status card | **their status** | their sign, bio, about me |
| What a room is about | **its topic** | description, purpose |
| A room's note on what's happening now | **its message of the day** (`/motd`) | announcement, banner |
| A question the host or a co-host asks a room | **a poll** (`/poll`) | survey, vote, ballot |

Language does more design work than features. Hold this vocabulary in the code too:
`RoomId`, not `ChannelId`. One thing "server" is *not*: the `linger-server` binary is
the process that hosts an instance, never the instance itself.

---

## 2. Design thesis

Discord's interface is built for a stadium of 50,000 strangers. Linger is built for
people who already know each other: five friends or a whole guild. How many is the
host's call. A limit that remains is what the software can carry today (a voice room
holds 60, #197), never a verdict on how big a group should be. Nearly every complaint
about Discord traces back to that mismatch:

| Stadium feature | Effect among friends |
|---|---|
| Unread badge counts | Turns friends into a to-do list |
| Role colors and hierarchy | Invents status where none existed |
| `@everyone` | A weapon nobody should have among friends |
| Infinite scroll, no archive | Everything you shared is functionally destroyed |
| "Online" member list | Meaningless — everyone is always online |

**Core problem to solve: a quiet Discord server looks abandoned. A quiet Linger
server with four people in it must feel populated.**

### Three principles

Every feature decision resolves against these, in order.

1. **Presence over messages.** The app should feel alive when nobody is typing.
   Ambient signal — who is around, what they are doing — carries the room.
2. **Remove obligation.** No counters. No streaks. No red dots. No "you're behind."
   Nothing that converts a friendship into a queue.
3. **Keep the artifact.** A friendship produces things: photos, clips, links, jokes.
   Do not let them scroll away into nothing.

### Anti-goals (never build these)

- XP, levels, streaks, leaderboards, or engagement metrics of any kind
- Federation
- A bot marketplace
- A role/permission matrix
- Video calls: cameras, of anybody, in voice or anywhere else. Screen sharing came off
  this list on 2026-10-25 (Matt, #360, §4.20); cameras did not
- Threads: side conversations branching off chat messages. A board's posts are not
  these (§4.21, Matt, 2026-12-03): a post is started on a board of its own, nothing in a
  room changes, and nothing branches off a reply
- Any algorithmic ordering
- Analytics or telemetry of any kind, opt-in or otherwise
- Ephemeral-by-default messaging (fights principle 3)
- A paid tier, a storefront, cosmetics for sale, or any payment surface at all

---

## 3. Layout

Discord's layout is `[server rail] [channel list] [messages] [member list]`. Linger
inverts the priority. **People are the primary surface, not a gutter.** The app is a
buddy list, like AIM's: one window that unfolds to show conversations beside the list
and folds back to just the list (`docs/design/buddy-list.md` is the design, #337).

```
┌─ The Good Company ─── ⚙ ┬ ◧ #general × │ Jules × ─────────────────── ⧉ × ┐
│ Matt           ☾ Away   │ #general ●●● Good company. No hurry.            │
│ ● in #general           │ ◂)) Eli, Jules are talking              Join    │
│ ✎ fixing the porch …    │                                                 │
├─────────────────────────┤ ─────────────── TONIGHT ───────────────         │
│ ROOMS                 + │ Eli: A bit of Khruangbin.              10:34 PM │
│ # general    ◂)) ●●●    │ Matt: This is exactly what I…          10:37 PM │
│ # listening-room   ●    │ you left off here ──────────────────────        │
│ ●☾ Eli and Sam          │ Jules: Saturday walk?                  10:43 PM │
│ PEOPLE                  │                                                 │
│ ● Jules  in #general    │ ┌─────────────────────────────────────────────┐ │
│   speakers: finally…    │ │ › Say something in #general            + → │ │
│ ● Dave  in #listening…  │ └─────────────────────────────────────────────┘ │
├─────────────────────────┤                                                 │
│ Media        Search     │                                                 │
└─────────────────────────┴─────────────────────────────────────────────────┘
```

**The list window** is the app, and it holds two kinds of thing: places and people
(#351). From the top: you (your name, where you are, your status, and Away); then
**Rooms**, each with the dots of who is in it and bold when something new arrives,
boards among them with a mark of their own (§4.21), and your group DMs after them,
since a group DM is a small private room; and
**People**, everyone on the server, you included (#1129), with their marker, where they
are, and their status. A one-to-one DM has no row of its own: it lives on its person. Their row is
lit while they've written something you haven't read, and in each group the people
you're talking to come first: whoever wrote to you, then whoever you've talked with
most recently, then everyone else, so the people you DM never sink on a big server.
**On a big server** (#197), with more than twelve people here or away, People shows only
the people you talk to, and everyone else folds under **Everyone else**: a crowd shows in
its room's own row, up to sixteen dots with no number, where it pulls people in, rather
than as a sea of names. You don't count toward the twelve, and your own row never folds
under Everyone else. A smaller server's list is as it always was. Anybody can choose
**one line per person** in Settings → Appearance, with the status shown on hover.
Clicking somebody opens them beside the list: their card on top, your conversation
underneath. Offline people show
when they were last here and their away message, and their name is a dim grey in its
own face rather than their colors until they are back. With several servers, each is a
folding section of the list. When you are in voice, the voice bar sits at the bottom,
and under everything are **Media** and **Search**, each opening as a tab beside the
list, like a conversation (a window of its own when everything opens in its own).
This list is what makes an empty server feel like a house with the lights on.

**Conversations open beside the list**, a tab each, in the list's own window, so the
list and what you're reading move, snap, minimize and tile as one window. Opening one
unfolds the window to the right (leftwards where the screen ends); ◧ at the
conversations' edge folds it back to just the list, keeping the tabs, and the list's
title bar brings them back. The line between the list and the conversations drags to
make the list wider or narrower. Too narrow for both (a narrow tile), the conversation
takes the window, and ◧ goes back to the list. A tab can be popped out into a window
of its own and put back, and Settings → Windows can open every conversation in a
window of its own instead.
Closing the list keeps Linger running in the tray, with its sounds and voice; a
setting makes closing it quit instead. The tray icon shows whether you're in voice
and whether your microphone is live, and its tooltip says so in words (#601), so a
hidden list can't leave a microphone open unnoticed. The first time the list is closed on a
computer, and never again, a notification says where Linger went and how to quit
it, and that you're still in voice if you are (#400): Windows 11 hides a new
tray icon under the ^ by the clock. Another starts Linger when you sign in to
the computer (Windows and Linux); it is off until you turn it on. **Settings** is
a window too.

Every window draws its own title bar and is an ordinary window to the desktop: it
snaps, tiles and resizes as the desktop does it. On Windows each title bar has a
minimize button beside its close button (#386). On a Mac each keeps Apple's red,
yellow and green buttons at its left end instead of Linger's own, and clicking
Linger in the Dock brings the list back from the menu bar (#1060). Window sizes
and places are remembered on this computer.

---

## 4. Feature specifications

### 4.1 Rooms you are in

A room is a place, not a filing cabinet.

- Focusing the app on a room means you are **in the room**. Others see this.
- The list's rooms show the dots of who is in them, and People says which room
  each person is in. That is where occupancy lives; the room header shows the
  room's name and topic and no names (#145 — in a DM the list only repeated the
  title).
- **A room's message of the day** (#464, Matt 2026-10-08) is what's happening now,
  where the topic is what the room is about: *"We will be meeting on Friday, Oct 9 @
  8PM CDT…"* beside *"World of Warcraft news"*. The host or a co-host sets it with
  `/motd <words>` in the room's own box (or beside the topic in Settings → Hosting →
  Rooms), up to 300 characters, and clears it with `/motd` on its own. It shows whole
  in a strip under the room's header, with who set it and when. Anybody can fold it to
  one line that stays put; the fold is theirs, kept on that device through restarts,
  and a new message of the day opens it again for everybody. Setting it puts a line in
  the room, "Matt set the message of the day", with the words quoted, which stays in
  the history and can't be edited. **It calls nobody**: no notification and no sound,
  even when it names somebody, and it doesn't make the room look new. A note everybody
  sees is fine; a note that rings everybody is `@everyone` (§2). DMs have none.
- Backgrounding the app or idling >90 seconds takes you out of the room.
- **Being in a room's voice is being in the room** (Matt, 2026-10-04, #420), whatever
  has your attention: talking in #general with a game in front of you, you show in
  #general, and you aren't idle. Reading another room while you talk, you are in
  both, and People names the one you're talking in. An away you chose still shows.
  This is drawn from the server's voice lists, so no presence frame changes and it
  works for people on older apps; a DM's voice isn't a room anybody is shown in.
- **Somebody joining voice puts a quiet line in the room** (#473, Matt 2026-10-10):
  "Jules joined voice", so people reading the chat see the talk has moved to voice.
  The whole line is grey, the name too: the quietest of three that were drawn. It is
  written once somebody has stayed ten seconds, so a misclick on Join leaves nothing,
  and at most once per person per room every ten minutes however often they join, so
  joining and leaving over and over can't fill a room. Joins with nothing said between
  them share one line; past four people the first three are named and everybody else is
  a dot in their own color, and past sixteen dots the people mark lists everybody, never
  "and 31 more". There is no line for leaving: the voice strip says who's in voice now.
  It calls nobody: no sound, no notification, and the room doesn't turn bold. A DM's
  voice gets the same line, just as quiet, and it doesn't light the DM.

**Personal entrance sounds are cut** (Matt, 2026-11-28, `docs/decisions.md`): a
sound each person picked, played for the others in a room when they arrived. The
rules written here for them stay, because every sound Linger plays keeps them:
- A **global mute**, one switch.
- **Quiet hours**, 22:00 to 08:00 in the listener's own time, off until they turn
  them on, and movable. They silence the sounds that arrive on their own (a DM, a
  room's message, a knock); voice and mute cues answer something you are doing, so
  they still play.
- **The door chime**, one shared soft chime when somebody arrives (off by default),
  plays at most once per 5 minutes for the same person, for each listener, however
  many times they come in.

### 4.2 No unread counts

Delete the badge. It is a slot machine that converts friends into obligations.

Replace with:
- A **"you left off here"** divider at the last-read message. It persists until scrolled
  past and stays visible for the rest of the session.
- Rooms with new activity get a **weight change only** — label weight goes from normal to
  bold. No number, no dot, no color. Read rooms must remain readable too.
- **A DM is the exception** (#291, 2026-09-28). A DM is addressed to you, as a
  mention is, so one you haven't read is **lit** as well as bold: a soft fill and
  a thin edge in the lamp, on its row (a one-to-one DM's is its person's, in
  People; a group's is with the rooms), on the heading above that row while it's
  folded, on a folded server's header, and on its tab. A lit person shows even in a
  folded group, and their name keeps the face and weight they chose: the light
  is what says it (#351). It goes out when you read the DM.
  Still no number and no dot, and nothing blinks. Your DM with yourself is never lit
  or bold (#1129): you wrote everything in it.
- Opening a room or DM with new activity lands on **"you left off here"**.
  A caught-up conversation opens at the newest messages. There is no catch-up
  button or band. Live arrivals never move someone reading earlier messages.
  Search still opens its exact result, and **"back to the newest"** skips ahead.
- **"Back to the newest"** is one small button floating centered above the
  message box, on the computer and the phone, with no number and no dot. It
  shows once you are more than about three screens above the newest message,
  and goes once you are back within about one screen of it (#945). Pressed, it
  lands on the newest message, the way a caught-up conversation opens. It goes
  by how far up you are, never by how much is new, so a room that opens on
  "you left off here" with more than three screens after the line offers it
  straight away.
- The client holds what is on screen plus a margin, not everything ever scrolled
  past (#173). Reading far back lets go of the newest end: **"back to the
  newest"** then shows wherever you are, and opens the room at its newest page
  again, and reading down brings the rest back with no gap.
  Rooms you have left keep only their newest page.

**One exception:** direct mentions produce a real notification and a marker. Mentions
are person-to-person only. `@everyone` and `@here` do not exist and will not be added.
**A DM is addressed to you in the same way** (#291): it gets a desktop banner saying
who it's from, and the desktop is asked to point at Linger (Windows flashes the
taskbar button until you look; Linux marks the window urgent), unless somebody is
already using Linger or reading that DM. Both are on unless turned off, on that
computer (Settings → Notifications). Besides these, Linger says two things about
itself: where it went, once ever, the first time the list is closed (§3, #400), and
that your share has gone black, once a share (§4.20).
Nothing opens a window by itself. A phone has
notifications of its own, chosen by kind on that phone (§4.15, #830); the
desktop's switches don't touch them, and they never carry a number.

A mention is stored as `@username`. Usernames never change, so an old mention never
breaks. People mention each other by the names they know (#267): `@` at the start of
a word opens a list of people under the message box (above it when there's no room),
matching display name or username. In a room it offers everyone on the server, the
people in the room first; in a DM, only its people, since nobody else could see the
mention; never yourself. Choosing one puts in their `@username`. Reading, a mention of
somebody the app knows shows their display name as it is now (`@Justin B`), with the
username in its tooltip; a mention of you keeps its stronger highlight, and a handle
nobody has stays as typed.

**Person-centric notifications.** Users may set "always notify me when [person] posts",
per person, per room. This is the notification setting people actually want, and no
keyword-based system delivers it.

**Notification chimes** (2026-09-17). Optional, short, quiet cues, with one
master silence switch and separate controls for voice sessions, microphone/
deafen controls, DMs, room messages, knocks, somebody starting or stopping a
screen share (#746) and somebody starting to watch yours (#735).
Voice/control/DM/knock/sharing/watching sounds default on; ordinary
room-message sounds default off. Quiet hours are
listener-local, off until they opt in, and run 22:00–08:00 unless the listener
moves them: a start and an end in half-hour steps, crossing midnight or not
(#185). Quiet hours silence the
notifications that arrive on their own: DM, room-message and knock chimes.
Voice, mic/deafen, sharing and watching cues answer something the listener is
doing in a call, so quiet hours leave them alone; mute and their own switches
still silence them (#186). None of these settings touch other people's voice; deafen is the control
for that (§4.14). The play control in settings is a deliberate click and is not gated
by mute, quiet hours or category switches.

One **sound volume** (#234) sets how loud all of these cues play, knocks and
the door chime included: 100% by default (the level they were designed at),
from silent to 400%, kept on the listener's computer. It is one level for
every cue, never one per cue, so the balance between them stays as designed.
400% is the most the loudest chime takes before coming near clipping; the
knock, written louder because a low thud is hard to hear (#252), stops
getting louder at 240%. Letting go
of the slider plays one sample chime at the new level. At 0% nothing plays,
previews included. It is a level, not a gate: mute, quiet hours and the
category switches work the same at any setting, and it never touches other
people's voice.

- Voice cues: your join, leave or move, and other sessions arriving/leaving
  the voice session you are already in. Each other person's arriving, and their
  leaving, sound at most once a minute apiece (#473), so somebody joining and
  leaving over and over can't ring the room. No cue for browsing a text room, no
  ringing someone who has not joined voice, and no sound on push-to-talk edges.
- Watching cue (#735, §4.20): only the person sharing a screen hears it, when
  somebody starts watching it, from the list window, whichever window the share
  runs in. It sounds for somebody who hasn't watched that share in the last
  minute, so it rings at most once a minute for each person: Watch, close and
  Watch again rings once, and a watcher back after a dropped line is the same
  watch. No cue for the list a share starts with, a reconnect's replay,
  somebody stopping, or you watching your own share from another computer.
  Watch joins voice first for somebody outside it: while you share, a voice
  join waits two seconds, and if that person starts watching in that time,
  only the watching cue plays.
- Sharing cues (#746, §4.20): everybody in a voice hears one when somebody
  there starts sharing their screen, wherever their attention is, and its
  mirror when they stop. The person sharing hears them too, every time their
  own share really starts or ends. For somebody else's share the start and the
  stop each sound at most once a minute for each person, as voice arrivals and
  leavings do (#473): stopping to pick another window and sharing again sounds
  the stop, then the start, once, and any more of it inside that minute is
  quiet. No cue for a share already going when you join voice or connect, a
  reconnect's replay, or a share that ended because its person left voice (the
  leave cue says it); one frame with a start and a stop sounds the start. Two
  soft chords stepping up, the only cue with notes together, a DM's cousin,
  never heard as a join; stopping, the same chords stepping down, a touch
  softer.
- DM/room-message cues: new messages from others, not messages currently being
  read in the focused app, edits, history loads, replay or duplicates. One
  short cue per message burst, not a sound per line. DMs remain membership-filtered.
- No sound from startup snapshots or reconnect replay. Audio-device failures
  do not produce a success chime. Muting notification chimes leaves visual
  notifications intact; desktop banners request silent presentation so they
  do not double the app's chime.
- Use the existing player. No uploads, remote assets or libraries for these
  cues. Personal entrance sounds are cut (§4.1).

Expect pushback on removing counts from people conditioned by ten years of them. Hold
the line for at least one month of real use before revisiting.

### 4.3 Presence

Presence states: `in_room`, `around` (app focused, no room), `idle` (no
input >10 min; never shown for somebody in a room's voice, §4.1), `away` (explicit,
with message), `offline`.

That is the whole of it. Where somebody is, and nothing about what they are doing.
Nor which device they are on: a phone shows the same states (§4.15).

**Open on two devices is one person** (#653). Away on either is away. Otherwise a
room open on either is where they are, the one opened last if each has one. They
are idle only when every device is. Each device speaks for itself: the phone
opening a room doesn't undo the away set on the computer, and the computer going
idle doesn't hide the room open on the phone. Away ends on the device that set it,
or when that device goes, or with I'm back on any of them (PROTOCOL §8).

**A short drop shows nothing** (#654). When a device's connection drops, a phone
switching networks say, everybody goes on seeing what it said for a few seconds. If
it's back in that time, nobody sees anything happen: no going offline, no leaving the
room and coming back in, and the away message stays. If it isn't, they see it go then.
An app that says goodbye as it closes its connection is offline at once, and out
of voice: signing out of a server says one, and so does quitting Linger on a
computer.

**Activity detection was cut on 2026-08-28** (Matt — `docs/decisions.md`). This
section used to specify a feature that watched which application you had in front
of you, resolved it against a bundled registry, and showed it to the room. It is
gone: the crate, the registry, the wire field, and the seven tasks that would have
built it.

**What replaces it is the status** (§4.6). If you want people to know you are
playing something or listening to something, you type it. That is one line of
effort, it is always accurate, it says what you meant rather than what a process
name implies, and it cannot leak anything you did not choose to say. The feature
it replaces needed four operating-system backends, a poller, a curated app
registry, and five separate privacy controls to be safe — and the best case was
still a worse version of a sentence somebody could have written themselves.

**Do not build it back.** Not as an opt-in, not as a small version, not as "just
the game you're playing". The reasoning is in `docs/decisions.md` and reversing it
is Matt's call, not a maintenance decision.

**And the rule that outlives it: never report or transmit window titles.** There is
no code left that reads one, and there is no field on any type that could carry one.
Keep it that way.

### 4.4 Media

Everything shared on a server accumulates into a browsable collection: images, video,
audio, links, files, and pinned messages.

- Grid view, filterable by person, type, and date range.
- Each item links back to the message and moment it was posted in.
- Anyone can star an item; starred items sort first and never expire.
- **Leaving soon** (#583) shows what would go next, in date order: under `when-full`
  (§4.10), once the file space is past 80%, the oldest that one pass would take; under
  an age rule, what is within a month of its date. One quiet sentence and the grid: no
  notification, no count, no lit row. Anybody who cares stars what matters.
- Opened from the foot of the list, not a search result: a tab beside the list, like a
  conversation, or a window of its own when everything opens in its own (#337).

This fixes the deepest wound: you shared something great eight months ago and it is
gone. For a friend group, that collection *is* the relationship.

### 4.5 Name styling (the AIM feature)

AIM had no profile pictures. It had decorated names, and people put real effort into
them. Bring that back with modern typography.

Each user controls the rendering of their own display name:

| Property | Options |
|---|---|
| Font | One of ~12 curated bundled faces (§5) |
| Weight | 400 / 500 / 700 |
| Style | roman / italic |
| Fill | one of the 16 named palette colors, or a gradient of any two of them |
| Effect | none / slow shimmer / soft glow |

**Implementation constraints, non-negotiable:**

1. **Colors come from the named 16-color palette (§5.4), never from a picker.** The wire
   format is a palette key (`"azure"`), not a color value. Contrast safety is structural
   — the palette is defined once at a lightness chosen for the background, so there is
   nothing to clamp at runtime and no way to produce an unreadable name.
2. **No arbitrary fonts.** Curated bundled set only. Arbitrary font URLs are a
   fingerprinting vector and a remote-load dependency.
3. **Gradient angle is fixed at 92°**, not user-configurable.
4. **Shimmer and glow respect `prefers-reduced-motion`.** And a shimmer never runs
   forever. In the list its light crosses three times when the person arrives (Linger
   starting, or back from idle, away or offline), every one of their names in step; a
   card crosses it three times as it opens; a mouse over it at rest, once. Then it
   rests, and in a conversation it doesn't move at all. An idle window draws nothing
   (#532).
5. **A global "Use plain names and message fonts" toggle** renders all names in the reader's default
   style. Some people will want this. Give it to them without friction.
6. **Newcomers start in different colors.** A new account starts on the palette color the
   fewest active people on that server wear (never slate, which reads as "not chosen"),
   so a big server doesn't start as a room of identical gray names. It is only a start:
   anyone changes it in Profile.
7. **Nobody takes a name that looks like someone else's** (#574). With no avatars, the
   name is who somebody is (§5.1), so a look-alike is a way to pretend to be them, in a
   DM most of all. The server refuses a display name that looks the same as another
   member's display name or username: the same letters in other capitals, letters from
   another alphabet that look like ours (a Cyrillic `а`), full-width letters, `rn` for
   `m`, or only different spaces or invisible characters. Unicode's own list of
   look-alike letters decides (PROTOCOL §2). Your own name never counts against you,
   and removed members' names don't count. The sentence goes on the name field, at
   sign-up and in Settings. Names already saved stay as they are; the rule applies when
   a name is set or changed.

**Message body styling** gets a much lighter touch, deliberately. The AIM era's
hot-pink-Comic-Sans-on-black was funny for a week and unreadable forever. Users get:
- Optional font override from the sans-serif faces in the curated set: Geist
  Sans, IBM Plex Sans, Inter and Space Grotesk. Other saved message-font choices
  render in the default body face; all twelve faces remain available for names.
- Nothing else. No message-text color, no per-message formatting, no size changes, no
  backgrounds. The name carries the identity; the body stays legible.

"Normalize everyone" flattens message styling too.

### 4.6 Statuses and away messages

The AIM away message is the most-missed feature of that era — a status, a mood board,
and a joke delivery mechanism in one field.

A user's **status** is a small card, not a bio field:
- One line of free text (240 chars, rendered in their name styling)
- Optional: up to three short fields, each a label and a value (#270). The
  label is picked from Listening to, Reading, Working on, Playing and
  Watching, or typed ("Your own…", 24 chars); the value is 80 chars of the
  person's own words. A web address in a value opens in the browser, with the
  same rules and safety as a link in a message; nothing else in a value is a
  link. No icons or emoji per label: three at most, a small card, not a bio.
- Optional: an away message that supersedes the status when set
- Optional: your local time (#604). A switch in Profile, **Show my local time**,
  off to start. On, your card says what time it is where you are ("3:12 AM for
  Jules", with "the next day" or "the day before" when your day isn't the
  reader's), and so does the Knock on your row. It's there so nobody knocks at 3 AM
  by mistake, and it never stops a knock. A time zone says roughly where somebody
  lives, which is why it's off until you turn it on. It follows the clock of the
  computer or phone you last opened Linger on. The folded server header doesn't
  get a "4:52 AM there" back from it: a server's people can be spread over many
  zones, and the time belongs to a person, not a server.

Being away is easy to forget once you're back, and friends see you away the
whole time (#392). So your own card looks different while you're away, in the
away message's warm and never the lamp, which means something new for you.
And when Linger sees you again after ten minutes with no input in any of its
windows, it says you're still away, beside I'm back. It never sets you back by
itself: away is something you choose (§4.3). It knows only that there was
input, never what it was.

Away offers your **bank** of away messages (#708): six, newest first,
starting as six built-in ones. Going away with a message puts it at the top,
and when that makes seven, the one at the bottom drops off, the one you've
gone longest without. A × beside each takes it out for good, a built-in one
too, and nothing takes its place until you go away with another, so over
time the bank becomes the ones you use. Each computer and phone keeps its
own. It's a convenience, and a copy on the server would be a copy on each of
your servers, where every host could read messages you only ever showed on
another.

A status is words. It has no picture: a photo goes in a room, where people see
it without opening anybody's card and Media keeps it (#269, `docs/decisions.md`).

The list previews the status line under each person. The full status appears in
the person card opened from their name; opening it does not rearrange the list.
Your own name opens your own card, exactly as friends see it, with Edit profile
where Message and Knock would be (#271). So does the small card button on your own row in
People; clicking the row itself opens your DM with yourself (§4.13, #1129).

### 4.7 Text presentation

Discord is simultaneously low-density and visually noisy. Fix both.

**Aging.** Message opacity steps down with age: <1h at 100%, <1d at 88%, older at 78%,
and it stops there — see §5.6 for the steps and the floor. Scrolling up feels like
walking into the past. One CSS custom property computed from the timestamp. On a light
theme (Daylight, §5.3) fading washes out rather than dims, so the steps go two thirds
as far, 92% and 85%, which takes the words about as much contrast as night's do.

**Sessions, not a stream.** Group consecutive messages by the same author; break the
group on a 10-minute gap. Break the *session* on a 3-hour gap, which inserts real
whitespace and a soft divider labeled in natural language: `late Tuesday night`,
`Saturday morning`, `yesterday afternoon`. A gap counts either way: a server clock
that jumped back still breaks the session. A message dated after today is labeled
with its date (`Friday evening, October 16`), never `this evening` (#512).

**No avatar column or per-message colored bars.** The styled sender name has a
line of its own at the start of a run of messages, once per run, with no colon.
Every line of every message sits a little in from the names, so all of it starts
on one edge whoever wrote it and however long their name is (#295, 2026-09-28;
names were inline, `Eli: text`, before). A reply always starts a run, and its
short, clickable quote sits just above the name, joined to the reply by a neutral
hairline bracket in the gutter, so a quote never reads as the tail of the message
before. Deleting a reply hides its quote as well as its body; the original message
and other replies remain unchanged. Consecutive messages
do not reserve a hidden action row. A compact action button beside the text opens
the message menu by pointer or keyboard, without moving the conversation on hover.
A message is drawn with the lines its writer typed: an empty line is an empty
line, and a run of them is that many, around lists, quotes and code too; only
the ones at the very start and end are trimmed (#985).
A message's words drawn taller than twenty lines fold: the first twenty, fading
out, with **Show all** under them, and **Show less** once unfolded (#304). Nothing
is taken away, and a message is still at most 8,000 characters.

**A message's link** (Matt, 2026-12-03, #993: "if I want to share a specific message
with somebody by way of a link... they should be able to click on it and it takes them
right to the message"). **Copy link** is in every message's menu, in rooms and DMs, on a
computer and held on a phone, after Reply (and Copy text on a phone). It copies the
message's address on the server (PROTOCOL §2.2). Pasted anywhere on the same server it
draws as a small card the size of a link's: the message's first line, and who wrote it
and where ("Sam in #general", "Sam in your DM"). Clicking the card or the link
opens that room or DM at the message, loading the history around it when it isn't
loaded, and marks it for a moment, as a reply's quote does.

- **Only somebody who can read the message sees anything of it.** The server decides,
  as for every list of messages (PROTOCOL §4): a link into a DM shows somebody outside
  it just the link, a card with the server's address on it, the same as a link to a
  message that never was, and clicking it says "That message isn't there, or isn't one
  you can see." Nothing else the server answers about a message tells them apart
  either.
- **Wherever a link can be clicked** it works the same: in a message, in a room's
  message of the day, and in Media, whose link tiles open the message instead of a
  page. A link that can't be opened says why right there.
- **A deleted message says so**: "This message was deleted", with where it was.
- **Somebody you blocked** keeps their words to themselves here too: the card says the
  message is from them and where, and not what it says.
- **It's for people already on the server** (Matt, 2026-12-03: "It's just for people
  to navigate who are already inside the server"), to share a message from months ago
  with a friend there. A message's link to another server is an ordinary link, opened
  in the browser, and so is one clicked anywhere outside Linger. Nothing outside the
  app opens a message. The server's page for the link (PROTOCOL §2.2) says only that
  it's a link to a message on a Linger server, to open from inside Linger, so a click
  from outside doesn't end on an error.
- **A board's post or reply** has the same kind of link (§4.21).
- **An app from before message links** shows a plain link, which opens that page in the
  browser (PROTOCOL §9). **A server from before them** has no Copy link.

**Sending.** Enter commits the current draft immediately and keeps focus in an
empty composer. Subsequent typing belongs to the next message. Pending sends
are visible; a failed send restores its text when the composer is empty, or
keeps a separate unsent message with a retry action when a newer draft exists.
Neither success nor failure may erase that newer draft. Shift+Enter inserts
a newline. Requests that never answer time out visibly rather than leaving
send or knock controls disabled indefinitely; an unconfirmed request is not
reported as definitely undelivered. Sending a failed message again, by its
retry or unchanged from the box, never posts it twice when the first try did
land: each send carries a one-time key the server remembers (PROTOCOL §4).

**Restrained embeds.** A link renders as a one-line inline card: favicon, title, domain.
Not a 400px billboard. Images render inline at true aspect ratio, capped at 400px
height, click to expand. One so tall that it would be under 120px wide there (a
phone's scrolling screenshot) is drawn 120px wide, showing its top (#512).

**A link says where it goes.** A link's words are whatever its sender wrote, and
pointing at it always shows the real address. When the words are themselves an
address or a domain (`www.paypal.com`, `https://paypal.com/login`) and the link
goes to a different site, the real site is drawn beside them, quietly:
**www.paypal.com** (evil.example). It reads without pointing, which a phone can't do
(#580). The same site, once a leading `www.` is dropped or one name sits inside the
other (`login.paypal.com`), counts as the same; ordinary words ("the menu") say
nothing about where they go and are left alone. Names are compared as the computer
reads them, so words in look-alike letters (a Cyrillic `а`) show the real name in
its `xn--` form. No warning, no dialog, no list of bad sites.

**A written time reads in your clock.** A time written with a zone in a message, a
room's message of the day or a poll ("8PM CDT", "20:00 UTC", "9pm Eastern") is
faintly underlined, and pointing at it, focusing it or tapping it says what it is
for the reader: "9:00 PM for you", with "the next day" or "the day before" when it
falls on another date (#584). It has to be a clock time (`8PM`, `8:30`, `20:00`; a
bare `8` is not one) followed by a zone that means one place: abbreviations that mean
several (CST, IST, BST) are left alone rather than guessed. The time is placed on the
day the words were written, in the writer's zone, so summer time is the summer's.
US abbreviations read as the place they name (EST in July is New York's clock, as
nearly everybody who writes it means), except MST and HST, which Arizona and Hawaii
keep all year. The app reads the words already on screen: nothing is stored, nothing
crosses the wire, and old messages get it too. Nobody's own zone is shared; showing
your local time on your card is a separate, off-by-default idea (#604).

**One comfortable layout.** Readable text and grouped messages are the default,
not a mode to discover. The layout adapts to the available window space. Interface
scale is an optional reading preference, not a requirement for a usable layout.
There is no Density setting or Compact/IRC presentation for conversations. The one
choice of density is the list's (#197): **one line per person**, in Settings →
Appearance, for a quieter list on a big server. It is off to start, a person's status
shows when you point at them, and the phone keeps two lines, sized for a thumb.
Rooms and DMs share tight text spacing: 1.3 line height, 2px between prose
blocks and 8px before a sender group at default scale. One-line continuations
occupy 24px, including their action target; multiline messages grow with their
content. Sender names provide the main visual break. Session dividers retain
their larger spacing.

**Time-of-day warmth.** Background and text colors shift ~200K warmer after local
sunset. Subtle enough that most people never consciously notice. User-disableable.
Not in the Buddy list client yet: it waits for an evening version of its colors.

### 4.8 Reactions

**Back, the way Discord and Slack do them** (Matt, 2026-10-10, #485). They were
taken out on 2026-09-24 as a trial (#168) because marks piling up under messages
cluttered the conversation. What brought them back: a quick "saw this" without
writing a reply, and above all the person who reads a message a week late and
leaves a 😂, so the person who wrote it knows it landed. Most people here come from
Discord and Slack, and Teams and phone texts work the same way now. Three rounds of
mockups led here; `docs/decisions.md` has what was tried and why.

- **A pill per emoji, with how many people left it** (`👍 3`), just under the
  message's words, so it never reads as part of them. Other people's are a quiet
  grey; **yours are blue** with an outline, so you can see at a glance which you
  left, without relying on color alone. Blue, not the lamp's amber: amber means
  something new (§5). Clicking a pill adds yours to it; clicking yours takes it back.
  This is the one place Linger shows a number for people: a reaction is a tally
  by nature, and everywhere else stays weight, not number (polls keep their dots).
- **Any emoji, the server's own included** (§4.17), from the same picker the message
  box uses. A server's emoji is kept by its id, so renaming it keeps its reactions,
  and **removing it takes them with it**: a pill with no picture would look broken.
- **Hover a pill for who**: "Jules and Dave reacted with :porch_light:". A phone
  has no hover, so there you **hold a pill** for half a second instead, as on
  Discord (Matt, 2026-10-11, #573): a small card over it lists everybody who
  left that emoji, by name. Holding it doesn't add yours; a tap still does. A
  finger that moves is scrolling, and opens nothing. A touch screen on a
  computer works the same way.
- **Six different emoji on one message at most.** That fits one line on a computer,
  and keeps a message from becoming a wall of stickers. At six, the picker offers only
  those six and says why; anybody can still add theirs to one of them.
- **Adding one.** On a computer, hovering a message shows a smiley to the left of its
  ···, and a smiley-plus at the end of its reactions; both open the picker. On a phone
  there is no hover, so the smiley-plus is always at the end of a message's
  reactions, and holding a message shows the six emoji you use most and a
  smiley-plus for the rest.
- **Reactions never notify.** No banner, no card, no sound, no lit row, no weight on
  a room, whether the message is from today or from last month. You see them when
  you look at the message.
- **Rooms and DMs both.** A host can turn reactions off for a room (Settings →
  Rooms): it then shows none and offers no way to add one, but nothing is deleted,
  so turning them back on shows them again. A DM has no host and always has them.
- **Anybody can hide them for themselves**, in Settings → Appearance, kept on this
  computer: no pills and no smileys anywhere. Other people still react; you just
  don't see it.
- Nobody reacts to a line the server writes about somebody joining voice or a poll
  closing (§4.18); those aren't things anybody said.

### 4.9 Knock

A lightweight nudge to a specific person that explicitly does not demand a reply. A soft
sound and a transient card on their screen — no message, no thread, no unread state,
nothing to dismiss or respond to.

Low-obligation contact is the thing group chats are worst at.

Rate limit: 3 knocks per person per hour. A refused knock tells the sender when
they can knock again ("Three knocks this hour. You can knock again in 20
minutes."), and never claims the other person heard.

The sender sees `knocked` for three seconds, then the control resets. This
acknowledges the request, not delivery; it is not knock history. A refused
knock never shows `knocked`, wherever it was pressed. Somebody offline can't
be knocked: the control stays where it is, greyed out, and says why ("Can't
knock while Justin B is offline.") until they're back (#288). Somebody online
but idle or away on a computer can still be knocked, and their phone hears it
if it hears knocks (§4.15, #830): "Sam knocked", kept for ten minutes at most,
since a knock is a tap on the shoulder and not a voicemail. The recipient's
card still disappears after eight seconds. A second knock from the same person takes their card's
place, its eight seconds starting over, rather than stacking a second card, and
at most three cards show at once, the newest (#512). Changing cards or servers must not
carry sender feedback to a different person.

### 4.10 File sharing

- 500 MB per file
- 50 GB per server pool (host-configurable)
- The pool is everybody's, so nobody can fill it alone, by accident or on purpose
  (#503). One person can have 1 GB of uploads going up at once; past that, they're
  told it's their uploads, not that the server is full. An upload that has received
  nothing for an hour gives its space back, and so does one taken out of the box
  while it's going up. A file somebody uploads and never sends is deleted after a
  week (sooner if the host's window is shorter, and even with expiry off). Removing
  a member deletes their uploads in progress and the files they never sent; what
  they sent stays.
- **Files stay until the server needs the room** (#583). By default nothing goes while
  the pool has room. Past 90% of it, the oldest files that aren't starred and aren't on
  a pinned message go first, until it is back under 80%. An upload that wouldn't fit
  makes its room the same way before anybody is told the server is full. A host can
  choose an age instead (a number of days, the rule before #583) or `off` (nothing
  goes, and a full pool refuses uploads). A year-old photo on a half-empty server is
  never deleted for its age alone.
- Deleting a message deletes its files with it, at once and starred or not: nothing
  serves, shows, lists or exports them after (#502)
- Resumable uploads
- **EXIF stripped from all images on upload, always, no toggle.** Camera photos carry
  GPS coordinates; silently sharing your home address in a privacy-focused app would be
  an embarrassing bug. The one thing EXIF says that is kept is which way up the photo
  goes: a picture is turned the way its Orientation tag says first, then stripped, so a
  phone photo shows the way it was taken (#569).
- **Videos and sound files lose their tags the same way, always, no toggle** (#651).
  A phone writes where a video was filmed into the file, and a sound file's tags can
  say anything, a voice memo named after its street included. The server copies the
  picture and sound into a fresh file of the same kind and keeps nothing else: no
  tags, no chapters, no cover pictures, no tracks of a phone's own data. Nothing is
  re-encoded, so nothing is lost, and a portrait video stays upright. A file that
  can't be copied is refused, as a picture that can't be re-encoded is, so a server
  needs ffmpeg to take videos and sound at all. Files shared before this keep their
  tags; deleting the message deletes the file.
- Video: server generates a poster frame and a blurhash. No transcoding in V1.
- A picture in a conversation or on a media tile is drawn from a copy the server
  makes, 960 px on its longest side; the viewer and downloads open the original.
  Drawn whole, a phone photo costs WebKit about 80 MB however small it is shown
  (#382).
- A shared video or audio file loads nothing until it's played: the poster and the
  server's duration stand in until then. Building a player per file costs about
  190 MB a video in WebKitGTK and about 45 MB in WebView2, watched or not (#381).
- Download controls say that they open the system browser. A failed handoff
  shows a retryable error and the download URL with a Copy button; a successful
  handoff does not claim the browser saved the file. Never navigate the app to an
  upload. **On an iPhone a download doesn't go to the browser** (#703): Safari,
  handed a download by another app, opened a blank tab and seemed to do nothing.
  The app fetches the file itself, in its Rust shell, and opens the iPhone's share
  sheet with it (Save to Files, AirDrop, or another app), which is answer enough.
  One it couldn't get says so, with Try again and the URL to copy. Either way the
  bytes never pass through the app's page.
- Expanded images are centered in the app viewport, not the message row. Fit
  both dimensions without cropping, stretching or enlarging small originals;
  keep fitting when the window resizes. Escape, a click or the close control
  dismisses the preview and returns keyboard focus to its opener.

### 4.11 Export

Any member can export the entire server at any time: every conversation as a page any
web browser opens, as markdown and as data (JSON), and media as files, in one archive.
No gatekeeping, no host approval, one export per hour.

The archive opens with a double-click (#585). `Open me.html` lists every room and DM,
and each conversation's page is laid out the way the app lays it out: names in their
colors, replies with their quote, reactions, polls, pictures in place, and video and
sound that play. The pages have no scripts, use the system's fonts, and load nothing
from anywhere else, so they open offline on any computer for as long as browsers read
HTML. The same rules as ever decide what goes in: what you can see, and your own DMs,
never anybody else's. A board is in it as a room is, with a page for the board and one
for each post (§4.21).

This is a trust feature and an anti-lock-in guarantee. It costs a weekend and it is the
most credible thing in the product.

An archive is something you download, not something the server keeps (#504). Each
member has one at a time, and the server deletes it **a week** after it's ready, or
when the host removes that member, whichever comes first. Most people download theirs
within minutes; a week covers a weekend away or a download that has to be resumed, and
anybody who misses it asks again. The app says when the link stops working. An export
the server's disk can't hold is refused before it starts, in words, because a full disk
stops the whole server. An export cut off by a restart shows as failed, and the person
can ask again straight away.

### 4.12 Search

Search exists because principle 3 — keep the artifact — is a promise that a thing said
two years ago is still *reachable*, and scrollback alone is not reachable. It is the
smallest feature that makes the archive worth having.

**Where it lives: a window of its own, opened from the foot of the list next to
`Media`** (§3), the way the media collection opens, so there is one pattern for a place
that is not a room and nothing floats over a conversation. `Ctrl`/`Cmd`+`K` opens that
same window with the box focused — a shortcut into it, never a second surface with its
own behavior. A hit opens its conversation at that message.

**What it covers: what people typed, and the names of the files they shared.** A photo
is findable by its filename, because "the invoice pdf" is how people remember files.
Link titles are deliberately *not* covered: a title is a page's own words fetched into
a cache the server refreshes on its own schedule, so indexing them would mean search
results changing under people with nobody having edited anything. A link is findable by
the text somebody wrote around it, which is theirs.

**What it refuses.**

- **No ranking that is not time.** Results are newest first. Relevance ordering is an
  algorithm deciding what matters, and §2 rules those out; recency is the ordering
  anybody can predict.
- **No search history, no saved searches, no suggestions.** Nothing about a search is
  written down anywhere, on either side.
- **Nothing a deleted message can be found by.** A deleted message is deleted — its
  words *and* the names of the files it carried leave the index, the same rule the
  export follows (§4.11).

**Behavior.**

- Whole words, not substrings. Simple English endings are folded together, so `photo`
  finds `photos` and `running` finds `run`.
- Several words means *all* of them, in one message, in any order. A run inside double
  quotes means those words in that order.
- No wildcards and no operators. `AND`, `OR` and `NEAR` are words to look for like any
  others — a search box that quietly has a query language is a search box that lies to
  most of the people typing in it.
- Filterable by room and by person, combinable.
- A hit is a line: who, which room, when, and a few words either side of the match with
  the matched words marked. When the match was a filename, the hit says which file.
- Clicking a hit opens that room and goes to that message. A hit on a board says which
  post it's in, and opens that post at that message (§4.21); a post's title is found
  as its words are.
- A hit whose history can't be loaded (the connection dropped, or the server couldn't
  answer just then) opens its room at the newest, or its post, or on a board its list,
  and says "Couldn't load that message." there (#1006). So does a message's link or a
  Media item that can't reach its message. It says so until you leave (another tab,
  another post, Back), ask for another message there, say something there, or that
  history is loaded afresh (the app reconnects afresh, or the conversation opens again
  at your place). If you went elsewhere before it was known, a room says so when you
  come back; a board's post doesn't. Should the message turn up after all, the jump reaches it and nothing is said.
- Rate limit: 30 searches per person per minute.

### 4.13 DMs and group DMs

**The first private space in the product**, and the reason it needs its own section is
not the feature — it is that every other surface was written assuming everybody can see
everything. A DM is a room with members. That is the whole model.

**Not a permission system.** A DM has members and nothing else: no roles, no per-DM
settings, no admin view. The host is a member of a DM or they cannot see it, and there
is no override — a host who can read everybody's DMs is the thing people leave other
apps to get away from, and "trusted friend running the server" is not an argument, it
is the position that makes the feature pointless.

**Membership is fixed when the DM is made.** Asking for a DM with the same set of
people twice gives you the same DM, so there is no way to end up with four
conversations with the same three people. Adding somebody later would mean deciding
whether they can read what was said before they arrived, and that question is a
permission system in its first disguise: a new set of people is a new DM.

**Leaving a group DM** (Matt, 2026-10-10, #565). Leaving is the one change a DM's
membership can take, and it only goes one way: nobody can be added, so nobody who left
can be put back. You leave from the group's ⋯ menu or its header, after one
confirmation that says what happens. It goes from your list on every device you're
signed in on, and you can't read it any more: it's gone from your search, Media and
export, like any DM you were never in. The people still in it see a quiet line,
"Callie left", which never notifies anybody or makes the DM new; they keep the
conversation, and what you said stays in it, the way somebody's messages stay in a room.
**A group somebody has left no longer matches its people:** asking later for a DM with
the same set starts a new one, so nobody is pulled back into a conversation they left;
anybody can still start a new one with you. A group that shrinks to two stays a group,
and never merges into the two people's own DM. **A one-to-one DM can't be left:** it is
that friend's row in the list (#351). **When the last person leaves,** nobody can ever
read the conversation again, so it is deleted: every message the way a deleted message
is, and its files with them. Keeping the artifact (§2, principle 3) is for the people
who made it; bytes nobody can reach would only take up the server's storage, and the
only way left to read them would be the database file, which is the host reading DMs.

**Up to eight people.** A DM has no host and its members are fixed when it is made,
so it stays a conversation on the side; a group that wants to be bigger is a room, where
the host decides who is in it.

**You can DM yourself** (Matt, 2026-12-31, #1129): one DM on each server with only you in
it. It is for getting things between your own devices: a photo from an iPhone to a Linux
computer, a link the other way. Linger is already on both, and the two often have no other
easy way to share. This page used to refuse it, because a note to yourself is a text file.
That was right about notes and wrong about this: a text file stays on the device it was
made on.

- **You're in People like everybody else:** your name in your own style, your marker, where
  you are and your status, in the same groups and the same order as your friends (§3). Click
  your name and your DM with yourself opens, made the first time, as anybody's is. There is
  no other button for it and no name of its own.
- **With several servers** you're in each server's People, so your row there is your DM on
  that server. A server too old for it leaves you out of its People, as before.
- **What works in it:** what works in any DM: words, files, pictures, voice messages,
  replies, reactions, pins, editing and deleting. It's in your Search, Media and export, and
  in the phone's Share to Linger (§4.15), and nobody else's. Its files count toward the
  server's space and go by the same rule as any others (§4.10).
- **It never asks for attention.** No banner, no sound, no phone notification, never lit or
  bold, and no "you left off here": it opens at the newest message. You know what you sent.
- **What it leaves out:** Join voice, screen sharing, Knock and typing, which all need
  somebody else.
- **It can't be left,** as a one-to-one DM can't. Delete what's in it if you want it empty.

**A DM is a room everywhere it can be.** It holds messages and files the way
a room does; typing and presence work inside it the way they do in a room. What differs
is who it is fanned out to, and that is the whole of the implementation.

**Where the leaks are.** Every surface that lists things has to ask *whose*: the room
list, the message stream, the media collection, search, the export, notifications, link
previews, and the media origin. A surface that forgets is not a bug that looks like a
bug — it silently shows somebody a conversation they were not in. So membership is
checked in one place per surface, and a frame the gateway does not have a reason to
send is not sent.

Two of those are answered by something other than a check, and both are worth stating
so nobody goes looking for the check and concludes it is missing. **Notifications** are
decided from the frames a client receives, and a non-member receives none — so the
gateway's filter is the notification's filter. **The media origin** serves bytes to a
browser that carries no session and so cannot be filtered at all; what keeps a DM's
files private is that no list hands a non-member the URL, and an object key is not
guessable.

**Presence does not leak a DM's existence.** Somebody in a DM is **around**, to
everybody, the DM's own people included: nobody is told that somebody is DMing, let
alone with whom (decided 2026-09-26; the old client named the people). No enter, leave
or occupancy is said about a DM at all. The alternative, dropping the presence update
entirely, would make them look offline to everybody, which is both wrong and a slower
way of leaking the same thing.

**No unread counts, still** (§4.2). A DM holding something new gets bold, as a room
does, and is lit in the lamp as well, and gets a banner (#291). That's not because a
DM is more urgent: feeling more urgent is exactly the argument that puts a badge on
everything. It's because a DM is addressed to you, as a mention is, and a mention
already had a notification and a marker. No number appears anywhere.

### 4.14 Voice rooms

**Voice happens *in a room*, not in a call.** You are already in the room (§4.1);
joining voice is turning your microphone on where you already are. There is no separate
voice channel to switch to, no call object, and nothing to be invited to — those are all
the same idea, which is that talking is an event with a beginning and an end. It is not,
and §4.9's knock is the same argument in miniature.

**No ringing and no calling.** Joining voice never rings somebody who has not
joined. People already in that voice session may hear a quiet join/leave cue,
controlled by their notification sound settings (§4.2). Staying puts one quiet grey
line in the room or DM, "Jules joined voice" (§4.1, #473), which rings nobody. Muting or unmuting
someone else's microphone never makes a sound on your computer.

**Through the host's server, up to 60** (#197). Each person sends their voice once, to
the host's server, which passes it on to everyone else in the room. It is part of the
server a host already runs (one UDP port more), so there is nothing new to install, and
it is what lets a 40-person raid talk in one room. **Silence isn't sent** (2026-10-04):
an app sends only while its person is talking, as Discord's do, so in a room of fifty
the people not talking cost the server nothing; muted and push-to-talk are silence too.
A voice that starts again after a pause starts a little behind, so a packet arriving late
can't put a hole in its first word (#462, #470): 60 ms, or as late as that person's packets have
been coming, up to 150 ms, remembered from one sentence to the next. A packet later still
leaves a gap that fades out and back in rather than clicking. **Silence is only ever put
where there is silence already** (#470): before a sentence, or behind a gap already heard,
never between the frames of a voice still coming however quiet they are. Silence cut into
the quiet first syllable of every sentence was the crackle everybody heard when somebody
started talking, on any connection.
**A room of up to twenty sounds better** (#431): everybody in it sends at 128 kbit/s, and
from twenty-one at 96 kbit/s, which keeps a raid's busiest moments within what a small
server can send; a room steps back up once it is down to sixteen, so people drifting in
and out around twenty don't flip it. The server decides for the whole room, nobody sets
it, and nobody hears it change. It is the only way voice
travels (#306): the mesh that came first, where every laptop sent to every other, stopped
working somewhere past ten and is gone. A server whose host hasn't set forwarding up
carries no voice, and the app says so in plain words rather than offering a call nobody
could hear. Apps from before 0.4.1, which spoke only the mesh, can't join voice.

**The six loudest at once** (#197, decided 2026-10-06). A room passes on at most six
voices at a time, picked by how loud each one is (every app puts the level of each
frame on its packets), and never passes on silence. A cheer of twelve when the boss goes
down still sounds like a crowd, and the server's work stops growing at six, so no
moment in a game can ask the host's server for more than it has. A voice keeps its place
while it's talking; a newcomer takes the quietest place only when it's clearly louder.

**A big room shows who's talking, not a wall of names** (#197, decided 2026-10-06). Up to
six people, the voice bar shows everybody as a chip, as it always has. Past six it has
six seats: you first, then whoever just talked, lit while they talk. A seat changes hands
only when somebody without one starts talking, and goes to whoever spoke longest ago, so
nobody moves while they talk. Everybody in the room is a small dot in their own color
under the seats, ringed in the lamp while they talk: a busy room reads as lights, never
as a number. The dots open everyone by name, with a search box, which is how you find
somebody to make quieter. A room's voice line in its conversation does the same with the
chips it has room for; before you join, when who's talking isn't known, it shows the
people you talk to first.

**Voice follows the room's membership.** A voice room inside a DM is as private as the
DM (§4.13) — who is in voice is a fact about a room, so it reaches the room's members
and nobody else. Nothing about voice is a way to find out a conversation exists.

**Voice rooms are never recorded.** Not by the server, not by a client, not "for
transcription", not opt-in. There is no feature here to add later; a room where the
microphone might be being recorded is a different product.

**A voice message is a clip you record of yourself and choose to send** (#401). It is
the other thing, and never a room: the microphone button by the message box opens a
panel, and **Record** and **Stop** are presses, never a hold, so a slipped finger can't
send half a thought. Lines move with your voice while it records. Stopping never sends:
you hear it back, then **Send** it or **Discard** it, and nothing of it leaves your
computer until you press Send. It runs to five minutes at most, and stops there by
itself. Sent, it is an ordinary audio file in the conversation (Opus in WebM, which
every engine Linger runs in plays), shown as a voice message with a play button and its
length. Both apps record them: the phone asks for the microphone the first time
Record is pressed there, and for nothing else (§4.15).

**The host's server passes voice along, so the host could listen.** Voice is encrypted
on the wire, but each hop ends at the server, which forwards the packets without decoding
or keeping them. Nothing in Linger stores or plays them there, and nothing ever will; but
a host who changed the server could listen, the same way they can read every message
(§7). Linger says so plainly rather than implying otherwise, and never calls it
end-to-end encryption. A layer that would stop even the host is #200.

**A network that blocks UDP needs a relay.** Every client connects to the server's one
voice address, which works from behind almost any home router; a strict office network
that blocks UDP goes through the relay (TURN) instead. The host runs one beside the
server, and it is the host's, not a third party's. What it carries is the encrypted
stream, which it cannot read, to the server's voice address and nowhere else (#501),
and the server's only part is handing a member a short-lived password for it at the
moment they join. A host who runs no relay has voice
that works for everybody whose network lets UDP through, and is told so at startup.

**Your microphone is yours.** Nobody can mute anybody else or turn anybody's
microphone on. The one exception is the host, or a co-host (§4.16), who can **take
somebody out of voice** (Matt, 2026-10-04, #423): somebody who walked away with their
microphone on leaves the call as if they'd pressed Leave, their app says they were taken
out, and they can join again. It's not a mute, and not a ban. Mute stops your outgoing voice. Deafen stops all incoming voice
and mutes your microphone together. Undeafening restores your previous mic
choice; with push-to-talk it stays closed until you press the key again.
Deafen does not change per-person volume or notification preferences. Its
speaker gate discards queued audio, so undeafening never plays missed speech.

**Push-to-talk is not muting** (#232). With it on, the microphone is closed
except while you hold its key, but not holding the key is not a choice to be
silent, so it shows as nothing: no mute beside your name, for you or anyone
else. The room hears you and sees you light up while you hold it. Mute and
deafen still work on top of it and still show, and the key never undoes them.
Turning push-to-talk on or off, or picking its key, applies to the call you're
in at once (#231): off opens the microphone unless you muted yourself, and on
closes it until the key is held.

**The key works with another app in front** (Matt, 2026-10-10, #500). A game is
where push-to-talk matters most, so while you're in voice with push-to-talk on,
holding the key opens the microphone whatever app is in front, with Linger
minimized or only in the tray, as Discord, TeamSpeak and Ventrilo do, and letting
go closes it. Linger watches for **that one key and nothing else**, and only
while you're in voice with push-to-talk on: it never sees another key, records
and stores nothing, sends nothing about keys anywhere, never asks which app is
in front, and never keeps the key from that app.

- **Windows:** Linger asks Windows whether that one key is down, 50 times a
  second. The key can be a mouse's middle or side button too. A game run as
  administrator hides its keys from apps that aren't, Linger included, as it
  does from Discord.
- **Linux:** the desktop's global shortcuts carry it (the `GlobalShortcuts`
  portal). Linger asks for one shortcut, `push-to-talk`; the person gives it a
  key in their desktop (KDE and GNOME ask; Hyprland takes a bind line, which
  Settings shows, with `ignore_mods` so letting go of a modifier key is
  heard); and the desktop says when it goes down and up, so Linger never sees
  a key at all. The desktop names apps by their desktop file, so it works for
  an installed Linger (a package or the AppImage), not a development build.
- **macOS** (#587): as on Windows, Linger asks macOS whether that one key or
  mouse button is down, 50 times a second. A key a Mac has no code for (Pause,
  Scroll Lock, F21 and up) works only while a Linger window is in front.
  macOS can keep keys from an app the person hasn't allowed under Input
  Monitoring (System Settings, Privacy & Security), so the first time you
  join voice with push-to-talk on, Linger asks macOS for it, which puts
  Linger in that list (#1061). Until it's turned on, the key works while a
  Linger window is in front, and Settings → Talk key says where to turn it
  on, and to quit and reopen Linger after: macOS offers that itself, and a
  copy already running may not hear the key until then. Once it's on in a
  run where it wasn't before, Settings still says to reopen Linger if the
  key doesn't work yet. macOS's name for it
  sounds like more than Linger does: it still asks about the one key only.
- **Elsewhere** (a desktop without the portal, which is most X11 desktops; a
  development build on Linux): the key works while a Linger window is in
  front, as it always has, and switching away lets go of it.

Settings → Talk key says which applies. A Linger window in front hears the key
too, and a press heard twice counts once. Whatever watches the key, its
stopping or failing with the key down closes the microphone, and a key held as
you join or leave voice opens nothing until it's pressed again.

The room can see each session's self-reported `muted` or `deafened` state,
filtered by the same membership rule as voice itself; push-to-talk's closed
microphone is not part of it. That state is not proof someone
is listening: an older client or server reports no state, and the UI says so.
These controls last for the voice session, not in the database. Device failure
and connection failure remain separate from a deliberate mute. Moving voice
keeps your mute/deafen choices; leaving and joining starts afresh.

**Per-person volume stays on this computer.** Remember each adjusted level
by server and user, across leaving, restarting and the other person reconnecting.
Two sessions of the same person share that level. Unadjusted people remain at
100%. Volume never crosses the wire and deafen never overwrites it. A person's
volume opens from their chip in the voice bar, and from their chip on the
voice line of the conversation you're in voice in (#747). On any other room's
line the chips open nothing: there's nobody to set a volume for until you join.

**Your microphone is cleaned up before it's sent** (Matt, 2026-11-16, #904). A
microphone as a computer hands it over is often a fraction as loud as a voice should
be, with the room's fan under it, and until 0.5.5 the desktop app sent exactly that:
people had to be turned up to be heard, and twice as loud is as far as that goes. Now
the desktop app does what a browser does for a call, before anything is encoded: it
takes out rumble below the voice and background noise, brings the voice to a normal
speaking level, and holds it under clipping. The levelling follows speech only, so a
quiet room isn't turned up into hiss, and a noise gate's silence stays silence. Its
noise removal goes further than a browser's (#1055): a browser's takes about 12
decibels off steady noise, and a ceiling fan still came through it, turned up with a
quiet voice. After it comes a second remover that has learned what a voice sounds
like, so a fan or an air conditioner behind you is close to silent between words.
In a call it also takes out the echo of your own speakers (#906): what Linger plays
(the voices, its sounds, a shared screen's sound) is removed from what your microphone
hears, so somebody on speakers doesn't send everybody back to themselves. With
headphones there's no echo, and within a few seconds it leaves your voice alone. It
can't remove what other apps play: Linger never sees that.
Settings → Sound & Voice has a switch for each, **Even out my volume**, **Remove
background noise** and **Remove echo**, all on, each saying in a sentence what it does
and when to turn it off (your own audio gear already does it; you're sending music).
They're kept on each computer, apply at once in a call, and the first two cover voice
messages recorded there too. With all off, the microphone is sent as it came, to the
sample. The phone app's microphone is cleaned by the phone's own web engine (§4.15) and
has no switches.

**The microphone and speakers are the ones your computer shows** (#905). Settings →
Sound & Voice lists them by the names the system's own sound settings use, with the
system default first. On Linux that's the desktop's sound server's list, where there is
one: not the forty-odd names the layer under it has for the same few devices. "System
default" stays the system's default: change it in the desktop's settings in the middle
of a call, and the call moves to it.

**You can hear yourself as the others do** (#907). Nothing has to be set up, since the
levelling adapts by itself, but nobody in a call can hear what they sound like at the
other end, or tell whether "you're very quiet" is at theirs. Settings → Sound & Voice
has **Test your microphone**: press Test, talk for a few seconds (eight at most, or
press Stop), and Linger plays it back once, through the same clean-up a call uses, on
the Speakers picked there. While it listens, lines move with your voice. Afterwards it
says in a sentence what it heard and what to do: nothing (the wrong microphone is
picked, or it's muted), very little (move closer, turn it up in the computer's sound
settings, or turn on Even out my volume), or simply that this is how you sound. When the
Microphone picked wouldn't open and the system default stood in for it, as in a call, it
says that first. The recording is never sent anywhere and never kept: the desktop app
listens and plays it back itself and then drops it, and the Settings window is told only
how loud it is and that one word. It isn't offered in a call, where what it played would
go back into the room; it says to leave voice first. Joining voice while a test is under
way ends the test at once, and so does closing Settings. Desktop only: the phone app has
no test.

**Leaving is leaving.** Closing the app, losing the network, or joining voice somewhere
else all end it, and the people you were talking to see you go. You are in voice in at
most one room at a time, for the same reason you are in one room at a time.

### 4.15 The phone app

**Decided by Matt on 2026-10-02 (T-1601, #253).** Linger gets a phone app for iPhone
and Android, built from the same Tauri 2 code as the desktop app: the same gateway
client in Rust, the same screens laid out for a phone. It is not a phone-friendly
website. It is for seeing who is around and answering them, not a full port. It
started **text only**, and voice rooms came to it on 2026-10-19 (#429, below).

**Notifications, chosen by kind** (Matt, 2026-11-11, #830). This reverses "nothing
wakes it" (2026-10-02, `docs/decisions.md`): some friends never take part because
they don't open Linger unless something tells them to. A closed phone app can only be
woken by Apple's or Google's push service, with keys from Linger's own accounts that
can't be handed to every host. So one relay holds them, Matt's, at `push.linger.im`,
with its code in this repository. The phone has the relay seal its push address, and
its server keeps only the sealed copy, which only the relay can open. The server
encrypts each notification to a key only that phone holds (RFC 8291) and hands it to
the relay, which passes it to Apple or Google. They and the relay learn that a phone
got something, and when; none of them can read what it says. The relay stores
nothing and keeps no logs. A host can switch it off for their server
(`LINGER_PUSH=off`), and then the server never contacts the relay and keeps no
phone's details.

- **Off until the person says yes.** The phone asks once, the first time it matters.
- **Kinds, each with its own switch,** per server on each phone (Settings →
  Notifications, with the server picker Settings already has): **mentions**,
  somebody names you; **DMs**, somebody writes to you; **knocks** (§4.9); and
  **people you follow** ("always notify me when [person] posts", §4.2). Each is on
  once the person says yes. **Rooms** (and boards, §4.21) are off unless chosen,
  one by one: **When it wakes up**, the room's first message after an hour with
  none, or **Every message**, once a burst: a second notification from the room
  replaces the first, and the room stays quiet until it's read or 15 minutes pass.
  A person's next knock replaces their last. **Only when somebody
  mentions me** and **Nothing** are one tap each, and Nothing makes the server
  forget the phone.
- **What one says:** who, where, and the start of the message ("Sam in #general:
  you around tonight?"), a DM's only who wrote, and a knock "Sam knocked". The
  phone's own lock-screen preview setting decides whether the words show while it's
  locked. Tapping one opens that conversation.
- **No double buzz.** Nothing while you're using Linger on another device, or on
  this one: the app open has its chimes. Idle or away elsewhere, the phone hears
  it. A phone app put in the background says it's idle (§4.3), so its
  notifications start at once.
- **Never** your own messages, anything from somebody you blocked or who blocked
  you, a conversation you can't see, or a reaction, a poll, a new MOTD or a voice
  join line, as on desktop. No badge on the icon and no number in a notification
  (§4.2). No `@everyone`.
- **The phone's own settings still apply:** Do Not Disturb and Focus, lock-screen
  previews, and on Android one notification channel per kind, so the phone can
  switch kinds off too. Linger adds no quiet hours of its own on the phone.
- **On an iPhone** a small part of the app, which iOS runs for a few seconds as
  each one arrives, opens it and puts the server's words in; a conversation's
  notifications are grouped together. If it can't in time, the iPhone shows only
  "Linger: Open Linger to see it." (#889).
- **Signing out** of a server on the phone ends its notifications from that server,
  and so does anything else that ends the sign-in, signing a lost phone out from a
  computer included (§4.22).
- **Not yet:** a notification when somebody starts voice in a room, and clearing one
  when it's read on another device. Either can follow.

Mentions and DMs are marked inside the app as on desktop and are there when you open
it. Opening it catches up the way a desktop app does after a reconnect. **The call
bar** (#429): while you're in voice, Android shows one silent, ongoing line,
"In voice in #general", with Mute and Leave. Android ends a background app's
microphone and network within seconds unless the app keeps a foreground service, and
a foreground service must show a notification, so the bar is what keeps a call going
with the phone locked or in a pocket. It never makes a sound or pops up, it says
nothing about messages or people, and it goes when the call does. Android 13 and
later ask once before it may show; the call keeps going without it. An iPhone needs no
bar: Linger declares background audio, which keeps it in voice with the phone locked or
another app in front, and the iPhone shows its own indicator that the microphone is in
use (#851). A phone call, or Siri, takes the microphone and comes first: the voice bar
says so, and that it comes back after, and you stay in voice. If iOS lets go of Linger's
window to free memory while you're in voice in the background, voice goes with it:
Linger leaves voice at once, so the room sees you go, and when you open it again the list
says voice ended while Linger was in the background, with Join. It never rejoins by
itself, which would switch the microphone on whenever Linger is next opened (Matt,
2026-11-03).

**Its sounds follow the phone** (Matt, 2026-10-03). While the app is open, its chimes
play as they do on desktop, under the same switches, and then the phone has its say:
on vibrate a chime is a short buzz instead, and on silent or Do Not Disturb there is
nothing. They go out as notification sounds, so they follow the phone's notification
volume and vibration settings, as a message app's do.

**Presence is the same five states** (§4.3). Open on screen, a phone is `around` or
`in_room`. Sent to the background, it says `idle` at once, so its notifications
start (#830), and the phone soon stops the app and its connection closes, so it
shows `offline`, or whatever their other devices say (§4.3). That is the truth: the
app hears nothing until it is opened again, and only a notification reaches it in
between. Presence never says which
device somebody is on, because it is where they are, not what they are holding.
There is no `mobile` state. One would also break older desktop apps: they can't read
a presence value they don't know, and it would arrive in the first message they get
on connecting.

**What it does:** rooms, DMs, statuses, media, search, and uploads. A photo or video
from the phone's camera has where it was taken stripped like any other (§4.10). A
shared file downloads to the browser on Android, which saves it, and on an iPhone
into the share sheet (§4.10, #703). One screen shows at a
time, as phone chat apps do (Matt, 2026-10-03): the list is home, and a conversation,
Media or Search opens over it with a way back. Back goes back the phone's way, from
anything open to what's under it: on Android, with the phone's own Back, its button
and its swipe in from the screen's edge; on an iPhone, which has no Back of its own,
with a finger swiped in from the left edge, as in an iPhone's own apps (#697). The
screen being left follows the finger, with what's under it showing, and goes back
when let go far enough over or flicked, or slides back into place. Only the iPhone's
page does that swipe itself: on Android it would go back twice. A tap opens
what it's on, the first time. A phone has no hover, so what a computer shows
on hover is held for instead, and rises from the bottom: a message's actions
(#686), a person's card and Knock from their row, Leave from a group's, and
Quiet and the order from a server's name (#704). Its words grow with the
phone's own text size, Font size on Android and Text Size on an iPhone, and
Settings › Appearance has a **Text size** of its own on top of that (Matt,
2026-10-21, #690): 100%, 115%, 130% or 150%, for somebody who wants Linger's
words bigger without changing every app on the phone. Together they stop at
twice the usual. It has no Interface size, which zooms a computer's window.
It doesn't zoom with two fingers as a web
page does, either (#689): a zoomed screen is only wider than the phone and drags
sideways, and an iPhone would zoom in by itself on the message box. A photo
opened from a message zooms on its own instead, as a phone's photo viewer does:
pinched, dragged, and double-tapped in and out.

**Its icon** (#961, Matt, 2026-11-26) is the door with its light on, as on a
computer, in place of the pixel porch it started with. Settings › Appearance ›
App icon picks one of six looks for the home screen, each in the phone's own
shape: The door, After dark, Porch light, Daylight, Dusk, and The original (the
porch). The choice stays on the phone, which is what knows its icon. On an
iPhone they're Apple's alternate icons, and iOS says each change in a message
of its own; the door also has the Dark and Tinted versions iOS shows when the
person picks those for their whole Home Screen. On Android each look is a
launcher entry of its own, with one on, the way apps that change their icon do
it there. Android ends an app when its first launcher entry is turned off, so
the first change away from the door closes Linger, which the picker says
beforehand; every change after that happens with Linger open. On the
launchers tried so far, an icon already on the home screen takes the new look
in place. Every look has the one-color
layer Android colors to the wallpaper when the person turns on Themed icons.

**Share to Linger from the phone's share sheet** (#785, #820). Linger appears
in the phone's own share sheet for pictures, videos and files, the way each
phone's messaging apps do there:

- **On Android, choosing it opens Linger** on a list of your conversations:
  rooms, group DMs and DMs, across the servers you're signed in to. Tapping one
  puts the shared files in that conversation's message box as attachments, the
  way the + button does, and nothing is sent until you send it. Closing the
  list without picking turns the share down. A share arrives through the app's
  own intent filter; one the app never picked up is deleted from the phone after
  ten minutes, and the app keeps nothing of it once it is in a message box or
  turned down.
- **On an iPhone, Linger's own window rises inside the share sheet** (#820,
  Matt, 2026-11-02), and you never leave the app you shared from. It shows
  what's being shared, an **Add a message** box, a search box, the few
  conversations you shared to last, then every server's rooms, group DMs and
  DMs as the list has them. Tap one and **Send**: the files and the words are
  posted as one message, with a bar for how far it has got, and the window
  says "Sent" and closes. What goes wrong is said in words, with **Try again**.
  It's a second signed program inside the app (`docs/releasing.md`, "The
  iPhone"), which posts with **a sign-in of its own** (PROTOCOL §2, "The share
  window's own sign-in"), so it never spends the app's. The app asks each
  server for it, renews it before it can expire, and signs it out with the
  server; it keeps it, and the list the window picks from, where the window can
  read them and no backup reaches. However the phone's own sign-in ends, the
  server ends the window's with it (§4.22). A server from before #820 is listed and says
  it needs updating. Opening the app and coming back, as the first version did,
  used a way of opening an app that Apple doesn't give share extensions, and
  iOS threw people back to the app they'd shared from.

On both, where a photo was taken is stripped as for any upload (§4.10), and a
file over the size limit is said up front and left out. A photo the iPhone
offers only as HEIC, which the server doesn't take, goes as a JPEG no more than
4,096 pixels on its longest side, the detail of a 12-megapixel photo: a share
extension has about 120 MB to work in, and a recent iPhone's photo read whole
needs more (#817). Linger is told nothing about the app that shared the file,
and shares nothing back to it. Text and links shared to Linger are not part of
this: only files, so Linger isn't offered for a link or words shared from a
browser.

**Phone backups leave Linger out.** A phone backs its apps up to Apple's or Google's
cloud by default. The phone app opts out, so what it keeps (your list of servers and
your settings) doesn't reach either company. Android has a switch for that; an iPhone
doesn't, so the app marks the folders it keeps things in "don't back up" each time it
starts (#790). There's no setting to put it back in (Matt, 2026-10-03): a backup
couldn't bring your sign-ins to a new phone anyway, since on Android they're encrypted
to a key that never leaves the old one, and on an iPhone they're in the Keychain marked
for that phone only (#790), and messages and pictures live on the server. A new phone
signs in again.

**A server at home.** A phone asks before Linger reaches a server on the network the
phone is on, such as one run at home and reached at a home address (#842). An iPhone
asks by itself, the first time. Android asks from Android 17, under **Nearby devices**,
and only when a server's address, or an address its voice call reaches, turns out to be
on the phone's Wi-Fi or Ethernet: never for a server on the internet. Without it, Android 17 doesn't refuse the
connection, it just never answers, so the ask comes before the first request and
doesn't count against its time. Told no, Linger still tries, since a server reached
through a VPN gets through anyway, and when it can't, it says to allow Nearby devices
rather than only that the server didn't answer.

**Getting it, before the stores** (Matt, 2026-10-03). Android friends install the
signed `.apk` from each GitHub release; Android asks them once to allow installs
from their browser. It doesn't update itself: a newer release installs over the old
one and keeps them signed in, because every release is signed with the same key.
Settings says which version it is (Account & App, under This Phone), since that is
where updating by hand starts. The iPhone came after Android: its builds went to Apple's
TestFlight for invited testers from 0.5.1, and it has been in the App Store since 0.5.5
(2026-11-25), which updates it (`docs/releasing.md`, "The iPhone"). It needs iOS 15 or later, the oldest App Store Connect takes from April
2027 (#743).

**Report and block come before any store listing** (T-1605). Both stores require them
in apps where people post things. A report goes to the host and any co-hosts (§4.16),
because there is nobody else to send it to, and they can already delete a message or
remove a member.
Blocking someone hides them from you. Both go in the desktop app too: the server side
is shared, and a host reads reports in whichever app they use. Among friends who trust
each other they should be rare, so they take the least room that does the job (Matt,
2026-10-03): Report is the last of a message's actions and behind a ··· on a person's
card, and the host sees who sent it. Blocking is private and isn't told to the person
blocked; each of their messages becomes one grey line you can open, their DMs never
light up or chime, their knocks never arrive, and nothing of theirs shows in Media or
Search. The host and any co-hosts learn of a report from one quiet row in the list,
never a count.
PROTOCOL §5 has the details.

**13 and older, and the store's age where a law asks for it** (Matt, 2026-11-24,
#953, `docs/decisions.md`). Linger is rated 13+ on both stores, as the big chat apps
are, and teens use it as everybody else does. Some US states (Texas from 2026-06-04)
make the app stores share the age they hold for a person with apps, and Apple and
Google both say an app must check it where the law applies, whatever its rating. So
the phone app asks its store, and only where the store says it must, so nobody
anywhere else is asked to share an age: on an iPhone from iOS 26.2, Apple's Declared
Age Range (`gen/apple/linger-client_iOS/AgeCheck.swift`); on Android, Google Play's
Age Signals, for a copy installed from Play. A person the store says is under 13 gets
one screen saying Linger is for people 13 and older, and the list never opens; and the
app signs out of every saved server, from the saved sign-ins, so no server keeps
notifying the phone and no sign-in stays saved, the share window's included. The list
waits for the answer 3 seconds at most: every way the check can't happen (an older
iPhone, a copy from the GitHub release, the store slow or not answering) leaves Linger
as it was, so a check that failed never locks anybody out, and a child's answer that
comes after the list opened closes it again. The age itself stays in the phone's
memory: it's never sent anywhere, stored or logged, and the next start asks again
(`src-tauri/src/phone_age.rs`, `core/ageCheck.ts`).

**Voice messages, yes** (#401): a clip recorded on the phone is the same kind of file
as one recorded on a computer, and plays on both. The phone asks for the microphone the
first time Record or Join is pressed, never before, and the app uses it for nothing
else. An iPhone records one from iOS 26, the first whose web engine can make Opus
(#687); an older one shows no microphone button, rather than one that can't work.

**Voice rooms, yes** (Matt, 2026-10-19, #429): anybody on a phone can join a room's
voice with the phone's own microphone, or a headset's, as on a computer (§4.14). Phone
voice goes to the host's server as desktop voice does, never through Apple or Google,
and the server doesn't change. It was left out at first because a phone on speaker
needs echo cancelling; the phone's own web engine has it, with noise suppression
and level control, so phone voice runs there (`lib/pageVoice.ts`) rather than in
the app's Rust. The screens are the computer's, sized for a thumb: Join in a room's
voice line, your Mute, Deafen and Leave there and in the voice bar at the bottom of
the list, and, since a conversation, Media or Search covers the list, one line under
the title of every other screen saying where your voice is ("In voice in #general"),
with the same three controls, so an open microphone is never out of sight. In another
room that line stands in for the room's own, so the phone never offers to move your
voice: leave, then join. Sound comes out of the speaker, or a headset when one is
connected, and there is no push-to-talk: Mute is how a phone goes quiet. Nobody plays
louder than as sent on a phone (the web engine's player goes no further), so its
per-person volume tops out at 100%. **An iPhone has no per-person volume** (#816):
iOS leaves a player's volume where it is whatever a page sets, so a slider there
moved and did nothing. Rather than that, or a "mute for you" that would leave
somebody talking to a person who can't hear them (Matt, 2026-11-02), a person's
chip on an iPhone opens only the host's Take out, and nothing for anybody else.
There a person's volume, and everyone in a
big room by name, rise from the bottom of the screen as its menus do, and each
chip takes a tap a thumb's height (#747). A locked phone stays in the call (the call bar,
above). Ringing a closed phone into a voice room isn't one of the notifications' kinds
yet (#830).

### 4.16 A co-host

**One switch the host can give somebody, for when they're away** (Matt, 2026-10-04,
#424). Without it, a host on holiday leaves nobody who can handle a report, take
somebody out of voice or remove somebody who shouldn't be there.

- **Only the host turns it on or off**, from the person's card: "Make Dex a co-host",
  and "Dex stops being a co-host". Never on the host, never on yourself.
- **A co-host can do everything the host does in the app:** rooms, the server's name
  and color, invites, reports, removing and restoring members, deleting messages and
  taking somebody out of voice. They see the same Hosting sections in Settings.
- **Except four things:** a co-host can't make or clear co-hosts, can't make a
  sign-in link for somebody who forgot their password (#581: whoever holds one can
  sign in as them, so only the host makes them, and nobody can make the host one),
  can't delete a removed person's account (#650, §4.19: it can't be undone), and
  can't act on the host (remove them, take them out of voice, delete their messages or
  revoke their invites).
- **Reports go to the host and every co-host.**
- **The server machine stays with whoever runs it.** Updating it, and the version it
  runs, are not the app's, so a co-host doesn't see the version line.
- **It shows quietly**: one word, "co-host", on their card. No badge, no color.

This is not roles. The anti-goal "a role/permission matrix" (§2) still stands: no
other levels, no per-power switches. `docs/decisions.md` has why.

### 4.17 Emoji

**Every emoji, found by name, and a server's own (Matt, 2026-10-05, #359).**
People wanted the emoji they're used to from Discord, and the picker had 66.

- **Every Unicode emoji** is in the composer's picker: search by name or by a
  word for it ("hello" finds 👋), Unicode's groups, the ones you used lately and
  a skin tone chosen once, all kept on this computer. They are drawn by the
  computer's own emoji font, and one that font is too old to draw is left out
  rather than offered as an empty box.
- **Shortcodes.** A colon and two characters in the message box, or in a
  message being edited (#666), offer emoji by name: Discord's names
  (`:smiley:`, `:thumbsup:`, `:slight_smile:`), and GitHub's and Slack's too. A
  finished `:smiley:` becomes 😃 as it's typed, and one still left as typed
  when an edit is saved goes as its emoji, so a message holds the emoji itself.
- **A server's own emoji.** The host or a co-host adds pictures (PNG, GIF,
  WebP or JPEG; up to 200; an animated GIF keeps moving), each named from its
  file and renamed if wanted, and everyone on the server can put them in a
  message. A message keeps the text `:name:`, which that server's apps draw as
  the picture: search and export see the name, and an emoji that's removed
  reads as its name. A message of a few emoji and nothing else is drawn big.
- **Reactions too** (§4.8): any emoji, the server's own included. And **never
  for sale** (AGENTS rule 13): no packs, no paid slots, nothing held back.

### 4.18 Polls

**A question the host or a co-host asks a room, answered with a click** (Matt,
2026-10-10, #474). The first was for a WoW comeback: which faction (Horde, Alliance,
don't care), and which kind of server. Answers in the chat get buried, and people change
their minds two screens later; a poll is one place that shows where the room landed.

- **Asking:** `/poll` in a room's own box, with the question after it if you like. Enter
  opens a panel over the box: the question, two to ten choices, whether people can pick
  more than one, and how long it runs (a day, three days, a week, two weeks or four; a
  week unless changed). Nothing is posted until Post poll. Rooms only, as a message of
  the day is. Post poll pressed again after a failure never asks it twice when the first
  press did land, as a message sent again never posts twice (§4.7).
- **Every `/` command is the host's or a co-host's** (Matt, 2026-10-10): `/motd` and
  `/poll` today, and any to come. Anybody else's box says who can, and Enter doesn't send
  the words. Anything else starting with `/` is sent as typed. This isn't a level: a
  co-host already has the host's powers in the app (§4.16), and the role matrix stays an
  anti-goal (§2).
- **The poll is a message** from whoever asked: a card with the question and a row per
  choice. Each row has its share as a neutral fill behind it, never the lamp, and its
  voters as dots in their colors, each with its person's name; past sixteen dots a
  people mark lists everybody who picked it. **Never a number**: the dots and the fill
  say it.
- **Everybody in the room votes, whoever asked included**, with a click, and changes or
  takes back their vote as often as they like until it closes. Results show before you
  vote, and votes aren't secret: who picked what is there for the room to see, as hands
  up around a table would be.
- **Every poll closes.** Whoever asked can close it sooner; nobody else can, the host
  included. Otherwise it closes on its own when its time is up, whether or not anybody is
  online. A closed poll keeps how it came out, its winner in bold.
- **Closing leaves a quiet line at the bottom of the room**, in the same grey as somebody
  joining voice (§4.14): "Poll closed: “Which faction…?” Horde won. See results". After a
  fortnight the poll itself is a long way up; See results goes to it.
- **It calls nobody.** A new poll makes the room bold, as anything said there does, with
  no notification and no sound, whoever it names. Votes make nothing bold. The closed
  line doesn't either.
- **No editing**, since votes would end up pointing at different words; deleting is as for
  any message. The phone app has the same card; tap to vote.

### 4.19 Deleting your account

**Anybody can delete their own account on a server, from inside the app** (Matt,
2026-10-17, #650). Both app stores require it: Apple (guideline 5.1.1(v)) wants an
account made in the app to be deletable there, with the personal data that came with it,
and Google Play wants the same plus a web page for asking. A host's Remove isn't it:
that keeps the account so the host can let them back in.

- **Where:** Settings → Account & App, "Delete my account on <server>", in the computer
  app and the phone app alike. An account lives on one server, so it is per server, and
  the screen says which one. Deleting signs the app out of that server.
- **Confirming:** your password, so a borrowed, unlocked phone can't do it. It happens
  at once: no waiting period, and nothing to cancel. The confirm screen offers "Download
  your copy first" (the export, §4.11).
- **What you wrote is your choice** (Matt, 2026-10-17): one box, "Also delete
  everything I wrote", off by default, with DMs under the same rule as rooms.
  - **Off,** your messages, files, reactions and poll votes stay, and lose your name:
    they show as **"Deleted account"**, with no name, color, status or card.
    Conversations still make sense, and nobody else loses their half.
  - **On,** your messages go the way a deleted message does (§4.7), and the files on
    them with them; so do your reactions, your votes in polls still open, and a message
    of the day you set. A closed poll keeps how it came out (§4.18), so a vote in one
    stays, nameless.
- **Everything else about you goes:** your name, password, style, status, sound, time
  zone, sign-ins, read positions, notification rules, the people you blocked, and your
  export. Group DMs get the quiet line saying you left (§4.13). Your DM with yourself is
  deleted whole, files included, whichever way you chose above: nobody else could ever read it.
- **What stays, and why:** a report you made or one about you stays with the host, so
  deleting an account is never a way to erase the reports about it. The server's own
  nightly backups of its database keep a copy until they're replaced, within about a
  month, and the website says so. Somebody who blocked
  you still doesn't see what you wrote. And **your username stays taken**: a mention is
  the text `@username`, so somebody new who took the name would inherit every old
  mention of you.
- **The host can't delete their own account.** The server would have nobody in charge;
  the host runs the machine and can wipe the whole server instead. The app says so.
- **Somebody the host removed** can't sign in to delete theirs, so **the host** (not a
  co-host) can delete it for them, from the Removed list, with the same box. Only a
  removed account, so it's always two deliberate steps.
- **Everybody else's app** drops the person at once, without a restart, and from then
  on labels what they left "Deleted account".
- **For people without the app:** the website has a page saying how (Google's
  requirement): delete it in the app, or ask your server's host, who removes the account
  and then deletes it. The project itself holds nobody's data.

### 4.20 Screen sharing

**Show the people in voice with you what's on your screen** (Matt, 2026-10-25, #360).
Anybody in a room's voice can share their whole screen or one window, and anybody else
in that voice can watch: slides, a document, some code, a game. It came off §2's
anti-goals that day. Cameras didn't: there is no video of people.

**From Windows and Linux first; every app watches.** The first version shares from the
Windows app, where the friends who asked for it are, and from the Linux app, through
the desktop's own screen-sharing portal (GNOME, KDE Plasma, Hyprland and sway each have
one). The Mac app shares too, on macOS 14 or later (#1062). Phones watch and never share. Watching works everywhere Linger
runs: Windows, Linux, macOS, Android and iPhone. The one exception is a Linux computer where
Linger draws without the graphics card (NVIDIA's legacy driver, #229): WebKit's video
player there needs the card, and building one would crash the window, so its screen says
the computer can't play it, without trying (#729). The Linux app plays shared screens with
GStreamer's software decoders, since WebKit can't drive the hardware ones (#730). It makes
them with the graphics card's H.264 encoder where GStreamer has one that works (NVIDIA's,
or VA-API's for AMD and Intel), offered first as the Windows app offers it, and VP8 on the
processor otherwise; each format only while somebody watching wants it (#733). With
NVIDIA's encoder or VA-API's, it also shrinks the picture on the card, straight from the
portal's own buffers, and asks the portal for no more than the share's frame rate (#1033);
where the card can't read those buffers, the share starts again on the processor as
before, and nobody is told. Where the
card makes AV1 too (NVIDIA's RTX 40 and later, AMD's RX 7000 and later, Intel's Arc), it
offers AV1 first, at two thirds of H.264's rate for about the same picture (#1032); the
server sends it only when everybody watching plays AV1 on their graphics card, and
otherwise what it sends today, H.264 most often. The Linux app's watchers never ask for AV1, since they play on the
processor, nor do the iPhone's and a Mac's, whose engine can't be held to the card. A card
that won't make AV1 at a share's size shares that size in H.264, and one whose AV1 fails
partway ends that share and makes the next in H.264. The app sends the share to the
server itself, with the computer's sound, and the window keeps Share, Stop, the box and
its preview (#1056). A window made another shape while it's shared is fitted into the
share's size with black borders, never stretched. The Windows
app shares the same way where it can (#1030): Windows Graphics Capture, shrunk and turned
into the encoder's format on the graphics card, and encoded by the card's own H.264
encoder (NVIDIA's, AMD's or Intel's, through Media Foundation), so the picture stays on
the card until it's encoded. It offers H.264 that way, and AV1 first where the card makes
it as the Linux app's does (#1032). The app sends that share to
the server itself, with the computer's sound, so a game in front, which makes Windows
hold back Linger's window, doesn't hold back the share; the window keeps Share, Stop, the
share's box and its preview. Where the app can't reach the server that way, the window
sends the share it makes, as it did before. Every app that watches plays
it but a Linux computer without GStreamer's libav plugin (the .deb and .rpm recommend it,
and an old install updated from inside the app may not have it), whose screen says it
can't play the share. The pointer is in the picture, and Windows 11 leaves off its yellow border. Where
the card has no H.264 encoder that works, or a share made that way fails, the Windows app
shares from the page as before (WebCodecs, H.264 or VP8), and says "Sharing didn't start.
Press Share to try again." when the failure was at the start. The Mac app shares the way
the Windows app does (#1062): macOS's own picker, ScreenCaptureKit for the picture, and the
Mac's own H.264 encoder (VideoToolbox), and it sends the share to the server itself, so a
Linger window covered by what it shares doesn't hold the share back. That picker is
macOS 14's, so the Mac app needs macOS 14 or later (Matt, 2026-12-14). Where it can't reach
the server that way, the window sends the frames, without the sound. A Mac has no page to
share from instead: a share that fails says why, and the next Share asks macOS again.

**The system's own picker, never Linger's.** Share opens the operating system's own
"choose what to share" window, which the system draws, not Linger. Linger receives only
the picture that was picked: it never learns the name of a window or of the application
in it (hard rule 2), and nothing it sends could carry one. The room sees "Jules is sharing
their screen", never what it is.

**A share gone black says so** (Matt, 2026-10-26, #722). A slide show runs in a window of
its own, so a shared PowerPoint window comes out black for everybody watching, and the
person showing it can't tell: the show covers their screen, Linger too. The app looks at a
small copy of what it sends, about once a second, only for whether it's black, on that
computer: nothing is kept or sent, and nothing asks what the picture is, or whether a
window or the whole screen was picked. Black for five seconds, the share's box says so
until that share stops, since leaving the show brings the window back, and a desktop
notice says it once: "Everyone watching sees a black screen. If you're showing slides,
stop sharing and share your entire screen, not just the PowerPoint window. If it's a game,
switch the game to borderless or windowed." Both are whole sentences, saying what the
people watching see, then what to do, then why: the person sharing often reads them out
(#731). A black slide held that long on a whole screen says so too, once. A game in
exclusive full screen can come out black on Windows, so both say what to do for that too
(#1030).

**Up to four choices**, picked when you start, named for how they look, with their size
and speed under the name (#732, #1031), the biggest first: **Original size** (up to 4K,
60 fps) and **Best quality** (1440p, 60 fps), offered only where the computer's graphics
card can make them and the host's server allows them; **High quality** (1080p, 60 fps),
for slides, motion and video alike; and **Low quality** (720p, 30 fps), lighter on
everybody's connection, the host's server and the sharing computer. A bigger screen is
scaled to fit, and a smaller window is sent at its own size, and at that size's rate. The
labels say the size because a whole 4K screen at 1080p is half as sharp as the screen
itself: to make small text readable, share at Original size, or share one window. The
host's server holds every share to a ceiling, whatever an app asks for, and its host can
keep shares smaller (`LINGER_SCREEN_QUALITY`, docs/host-guide.md); a server from before
the bigger two offers High and Low.

**Watching is a choice, and it's being there.** Nothing is sent to anybody until they
press **Watch**, and Watch joins the room's voice first if you weren't in it: watching
somebody's screen is being in the room with them, and everybody watching shows up in
voice. You watch one screen at a time. Up to three people in a room can share at once.
A screen whose share has ended stays open, saying so, until you close it; if the same
person shares again in that voice while it's open and you're still there, their new
share opens on it, so somebody who stops to pick another window or speed doesn't leave
everybody pressing Watch again.

**Who's watching is names, never a number.** The person sharing sees who is watching, and
so does everybody else in that voice: "Matt, Eli and Dave are watching", never "3
watching" (§4.2).

**A soft sound when somebody starts watching** (Matt, 2026-10-27, #735). While you
present, your share's box is usually under what you're showing, so the person sharing
hears a short, quiet cue when somebody starts watching, one that sounds unlike a voice
join. Only they hear it: everybody else in voice already sees who's watching, and a cue
for each new watcher would ring the whole room. At most once a minute for each person,
and a reconnect is the same watch. Stopping makes no sound, the same as leaving a room.
It's on by default, with its own switch among the notification chimes (§4.2), and quiet
hours leave it alone, like the voice cues.

**Everybody in voice knows a share started** (Matt, 2026-10-29, #746). In a room of
seven somebody started sharing and most of the room didn't notice: no sound, and the
only signs were a small mark on a chip and a Watch in a room they weren't reading.

- **A sound for everybody in that voice**, two soft chords stepping up, when a share
  starts, and the same chords stepping down when it stops (Matt, 2026-10-29), the
  person sharing included: for them they say their share really is going, or has
  really ended. Each at most once a minute for each person sharing, as joining and
  leaving voice are, never for a share already going when you join or reconnect, and
  no stop for somebody who left voice (the leave sound says it). Their own switch
  among the notification chimes (§4.2), on by default; quiet hours leave them alone,
  like the voice cues.
- **Watch is lit** (in the lamp) wherever it's offered, for as long as somebody shares
  and you aren't watching them: a share is something to look at the whole time it's
  going. Beside a lit Watch, Join is an outline: Watch joins voice too, and two lit
  buttons side by side would say neither.
- **The voice bar says who's sharing**, "Jules is sharing their screen", with Watch,
  one line for each share you didn't start, so it's in reach from whatever room you're
  reading. Watch there opens that room's conversation, where conversations open, and
  starts watching above it. While you watch, the line says "You're watching Jules's
  screen" instead.
- **A quiet line in the conversation**, like "joined voice" (§4.1): "Jules is sharing
  their screen · Watch" while they are, then "Jules shared their screen" for good. It is
  written once a share has lasted ten seconds, at most once per person per room every
  ten minutes, so a misclick or picking another window leaves nothing more. It calls
  nobody: no sound of its own, no notification, and the room doesn't turn bold.

None of it opens a screen by itself (watching stays a choice), says what's shared, or
counts anybody. There is no desktop notification for a share: banners are for what's
addressed to you (§4.2), and the sound already reaches somebody looking at another app.

**Where it shows.** Watching puts the screen above the room's conversation, with the
conversation and its message box carrying on underneath; the line between them drags,
and **Full screen** fills the monitor (or **F**, when you aren't typing, or a double-click
on the picture). On a phone it sits at the top of the room, and
turning the phone sideways fills the screen with it. The person sharing sees a small copy
of what everybody sees, beside **Stop**, in the voice bar, or under the voice line of a
conversation popped out into its own window when they share from there; Stop is in the
tray menu too, for when a slide show covers the app.

**The computer's sound can go with it, never the call's** (Matt, 2026-10-27, #736). Share
asks whether to **Share the computer's sound** too: off until it's turned on, then kept on
that computer. With it on, the people watching hear what the sharing computer plays, a
video, a game, a clip in a slide, and never the call itself: Linger leaves out everything
it plays, everybody's voices and its own chimes, so nobody hears themselves come back,
late. The sharer's box says the sound goes with it (a speaker after "Sharing your
screen"), or that it couldn't. The Windows app shares it (Windows 10 version 2004 and
later), since Windows can capture every program's sound but one: Linger's. The Linux app
shares it through PipeWire (#1034): every program's sound but Linger's and the programs it
started, and none from a program that doesn't say which it is; where PipeWire 1.4 or later
doesn't handle the computer's sound, or its tools aren't there, the picture goes alone, as
before. The Mac app shares it from the share's own capture (#1062): for a whole screen,
every program's sound but Linger's own (the voices and chimes); for one window, that
program's sound alone, which is what macOS gives (Matt, 2026-12-14). Every app plays it: the computer apps in the call, through the Speakers
picked in Settings; a phone where its web engine can decode it, and where it can't, its
screen says so. A watched screen with sound has a speaker that turns it off and on, and
on a computer a slider for how loud it is, both kept on that device and nobody else's
business; with the speaker off, the server sends that watcher none. Deafen silences it with
the voices. Nothing says which program made the sound (hard rule 2): it arrives as sound
alone. The person sharing still talks through their microphone as usual.

**A details line, for reading a share that looks choppy** (Matt, 2026-12-10, #1028). Your
share's box and a watched screen each have a meter button that shows a line of numbers:
the picture's size and format (and "by the app" where the desktop app made the frames
itself, not its window, or "made and sent by the app" where it sent them too, #1030), frames a second sent or shown, bits a second, and frames
dropped and where (the sharing computer falling behind, its line to the server, or the
watcher's end). It's off until it's turned on, then kept on that computer for both. The
numbers are counted on that computer and stay there: nothing is sent or kept (no
telemetry, §2). Somebody watching a choppy share can glance at it, with no test to
arrange.

**Through the host's server, like voice.** The person sharing sends their screen once, to
the host's server, which passes a copy to each person watching and keeps nothing. It
travels on the same secure connection the app already has with the server, not voice's
port, so it works on networks that block voice. Each person watching costs the host
up to about 2.5 Mbps of upload while they watch at Low quality, 8 Mbps at High, 12 at
Best and 20 at Original size (estimates from the rates the apps ask for, not yet
measured on a host's server), less while the screen is still or smaller, and about
128 kbps more with the computer's sound. **The host's server could see a shared screen**, the same way it could hear
voice (§4.14). It isn't end-to-end encrypted, and Linger never says it is.

**Never recorded, never kept.** No copy on the server, no preview pictures, no recordings,
not opt-in. Stopping, leaving voice, closing the app or losing the connection ends a
share, and ends watching it; leaving voice closes the screen you were watching. A phone
out of sight for half a minute stops watching.

**Smooth over an uneven connection** (#1029). Many home connections and wifi deliver in
bursts, three or four frames at once and then nothing for a moment. Drawn as they came,
most of each burst was never seen and the picture moved in jerks, so watchers draw each
picture at the pace it was captured, 80 ms behind, the same as the share's sound, so the
two stay together. A picture that comes later than that is drawn as soon as it's there.

**A slow connection gets fewer frames, not a frozen room.** When somebody's connection
can't keep up, they get fewer frames until it does, and their screen says so ("Your
connection is slow, so Jules's screen is behind"): the slowness is theirs, so the person
sharing isn't told, and nobody else's picture waits for
them. A connection that dies without closing is noticed within half a minute, and the
app connects again by itself.

**Voice follows the room, and so does this.** Only the people in that room's voice can
watch, so a share in a DM's call is as private as the DM (§4.13).

### 4.21 Boards

**A room for keeping things** (Matt, 2026-12-03, #987, `docs/decisions.md`). Guide
videos, raid comps and recipes get lost in a room's scroll. A room is for talking; a
board is for keeping. A board is a kind of room, and it holds **posts**: each one
subject, like "WoW dungeon guides", with **replies** under it, one level only. Chat rooms
don't change: nothing branches off a message said in a room (§2).

- **In the list** a board sits among the rooms, in the order the host gives them, led by
  a mark of its own where a room has its `#`: the kit's open book (`book`), in the same
  faint ink. Like a room it shows the dots of who is in it and turns bold when something
  is new on it. In words (People, a notification, a search hit) a board is its name,
  with no `#`: "in WoW guides".
- **Making one** is the host's or a co-host's, as making a room is (§4.16): a name, and
  a topic if they like, which says what it's for. They rename, move and archive it as
  they do a room. An archived board can still be read and takes nothing new.
- **A board's posts are listed newest activity first.** A post goes to the top when it's
  started and whenever somebody replies to it. Editing, reactions and pins don't move it,
  and if its newest reply is deleted it goes back to where the reply before put it.
  **Pinned posts sit above the rest**, in the same order. That is the whole rule, one
  anybody can predict: nothing is ranked by reactions, replies or who's reading (§2). A
  row shows the post's title, who started it, and who replied last and when ("Sam,
  Tuesday"). Never how many replies it has, or how many are new.
- **Inside a post** the title and the opening message come first, then the replies,
  oldest first, drawn as a room's messages are (§4.7): names, sessions, aging, files,
  link cards and reactions. The box at the bottom adds a reply to this post.
- **Replies are flat, and can quote** (Matt, 2026-12-03). A post is one list in the order
  things were said, and nothing branches off a reply. A reply can quote an earlier reply,
  or the opening, exactly as a reply in a room quotes a message (§4.7): a short quote
  above it, which goes to what it quotes when clicked. A quote is only that. It doesn't
  move the reply, nest it under anything or start anything new.
- **Starting a post**: New post, at the top of the board, asks for a title (one line,
  up to 120 characters) and the opening message, with files if you like, and posts them as one.
  **Anybody on the server starts a post or replies**, as anybody pins. Sending again
  after a failure never posts it twice (§4.7). A board has no `/poll` and no message of
  the day: a pinned post is its note for everybody.
- **Editing and deleting go as for any message** (§4.7, §4.16). Only whoever wrote
  something edits it, and whoever started a post edits its title. Deleting a message is
  its author's, the host's or a co-host's, and a co-host can't delete the host's.
  Whoever started a post deletes it by deleting its opening: the title, the words and
  the files go. Other people's replies stay, under "Deleted post", and it takes no new
  ones; a deleted post with no replies left leaves the list.
- **Delete post and replies** is the host's and the co-hosts' (Matt, 2026-12-03), for
  spam or something that shouldn't be there: one step, from the post's menu, that
  deletes the post and every reply in it, whoever wrote them. It asks first: "Delete this
  post and every reply in it? Everybody's replies go too, and this can't be undone.",
  with **Delete post and replies** and **Cancel**. Then the post is gone from the board
  for everybody, with nothing left in its place, its files go at once, and a link to
  anything in it says it was deleted. A co-host can't do it to a post with any of the
  host's messages in it.
- **Pins are posts.** Anybody pins or unpins a post from its menu: it goes to the top of
  the board and into Media's pins (§4.4), and the files on its opening are kept as a
  pinned message's are (§4.10). A reply isn't pinned on its own, and the files in replies
  go by the server's usual rules.
- **New is weight, never a count** (§4.2). **Each post keeps your place in it** (Matt,
  2026-12-03), as a room does. A post with something in it you haven't read is bold, and
  stays bold until you open that post: opening another one, from the board, a link or a
  notification, leaves it bold. Opening a bold post lands on "you left off here" at your
  place in it; any other post opens at its top. A post you've never opened counts from
  where it stood when you joined the server, so somebody new isn't handed every post ever
  written as new. Something you post or reply is something you've seen.
- **The board's row in the list** turns bold when one of its posts gets something new,
  and goes back to normal once you've looked at the board's list of posts, where the
  bold posts are; they stay bold there until each is opened. Opening a single post from
  elsewhere leaves the row bold, so news on another post isn't hidden behind it. Somebody
  you blocked never makes a post or a board bold for you, and a row doesn't name them as
  its last reply (§4.15). No number anywhere: no reply count on a post, nothing like "3
  new" on a board.
- **A post somebody you blocked started** is one grey line in the board's list, "A post
  from Sam, who you blocked", with the block mark where a pin goes and no title. It's
  never bold, whoever replies in it, and a pinned one keeps its place on top. It opens
  as any post does: its header says the same line and when it was started, its opening
  is their grey line with Show (§4.15), and everybody else's replies read as usual. Its
  title isn't shown on the board or inside the post, not in the box's words and not once
  the opening is shown. A notification of a reply in it, on a computer or a phone, names
  the board instead ("Hana in WoW guides"), and so does a search hit in it. A deleted
  one says "Deleted post", as anybody's does.
- **A quiet board reads as kept, not abandoned.** A post never closes, locks or archives
  itself for its age: a guide from last year is as good as new, and its row looks like
  any other. The list doesn't fade with age, though the messages inside a post do, as
  everywhere (§4.7). A board nobody has posted on yet says so in one line, beside New
  post.
- **People are in a board** as in a room (§4.1, §4.3): looking at it, its list or a
  post, is being in it, and People says "in WoW guides". Somebody writing a reply shows
  as typing in that post. **Boards have no voice**: no Join, no voice strip, no voice
  line.
- **It calls nobody a room wouldn't** (§4.2, §4.15). A new post or reply makes the board
  bold, and makes no sound but a room message's, which is off unless chosen. A mention
  notifies as anywhere, "always notify me when [person] posts" covers boards, and a
  phone can choose a board as it chooses a room (When it wakes up, Every message). A
  notification names the post, "Sam in “WoW dungeon guides”", and opens it at that
  message. A reply to your post doesn't notify you unless it names you, as a reply in a
  room doesn't.
- **Media, search and the export** take a board in as they take a room. Pictures,
  videos, files and links in posts and replies are in Media (§4.4), each leading back
  to its post at that message. Search (§4.12) finds a post's title as well as what
  people wrote, and a hit says which post it's in. The export (§4.11) has a page for
  each board, its posts listed pinned first and then by newest activity, and one for
  each post with its replies, in the same three forms as a room.
- **Copy link** is on every post and every reply (a post's in its header's menu, a
  reply's in its own, as any message's), and builds on a message's link (#993), which
  settles its shape. Pasted in a room or DM on the same server it draws as a small card,
  the size of a message's (#991), with the board's open book where a message's card has
  its mark, or the first picture in the post or reply when there is one. A post's card
  says its title and who started it where ("Sam in WoW guides"); a reply's says its
  first line, who wrote it, the post and the board ("Sam in “Dungeon guides” on WoW
  guides"), and only the board until the app has heard which post it is. Clicking it
  opens the board at that post, scrolled to the reply and marked for a moment, as a
  search hit does. A deleted one says so plainly, "This post was deleted" or "This reply
  was deleted", with where it was, and a reply whose post's opening was deleted is "in a
  deleted post on WoW guides". Somebody you blocked keeps their title, words and picture
  to themselves, as on a message's card: a reply in a post they started names only the
  board. Like a message's, it's for moving around
  the server from inside it, and only people on that server can see what's behind it.
- **The phone has boards too** (#992): a board's posts as a screen, and a post over
  them, by the same rules. Back, and an iPhone's swipe in from the left edge, goes from
  a post (or New post) to the board's posts, then to whatever was under the board, so a
  post opened from a link, a search hit or a notification goes back to its board's
  posts first. The bar's Back is the way to the board's posts there, so a post has no
  "← board" of its own. A phone chooses a board's notifications where it chooses a
  room's, in Settings › Notifications and by holding its row on the list.
- **An app from before boards doesn't show them** (PROTOCOL §9). It can't draw a kind of
  room it doesn't know, so the server leaves boards out for it, and it works as it did:
  somebody in a board shows to it as around.

### 4.22 Where you're signed in

**Everybody can see where they're signed in on a server, and sign out one place without
the others** (#1085). It's for a lost phone, or a computer you no longer have: changing
your password signs it out too, but takes every other device with it.

- **Where:** Settings → Account & App, **Where You're Signed In**, for the server picked,
  in the computer app and the phone app alike.
- **What it says:** this device first, and when you signed in on it. Then each of the
  others: the kind of device, when it was last used and when it signed in, and
  **Sign out**. Two of one kind are told apart by those dates. This device has no
  Sign out here: the ordinary one, further down, does that.
- **Signing one out is at once.** Its app goes to the sign-in screen, and its
  notifications stop. An iPhone's share window (§4.15) is part of its phone: it isn't
  listed, and goes with it. One from before both were updated is **Another device** until
  the app next asks for a new one, two weeks at most. No password is asked: signing back in
  undoes it.
- **The kind of device is all a server keeps about one:** Windows, Mac, Linux, iPhone,
  Android, or another. Never a device's name, its model, an IP address or where it was, and
  nothing here says what anybody has open. Only you can see your list; the host can't.
- **An app from before this** has no kind until it's updated, and is **Another device**. A
  server from before it can't say, and the block says the server needs an update.

### 4.23 Adding another device

**A device that's signed in lets the next one in** (#1083, #1086). Getting Linger onto a
second computer or a phone used to take the server's address, a username and a password,
and most people had only ever typed the address inside an invite. Now the first device
shows a code, the new one uses it, and the first is asked.

- **Where:** Settings → Account & App, **Add Another Device**, for the server picked, in the
  computer app and the phone app alike. **Show a code** makes one. It's never made just by
  looking at Settings.
- **The code is a link, shown two ways.** A square for a phone's camera, and the same link
  to type, like `treehouse.example/add/k7qf-m2xd`. A computer shows the square first. A
  phone shows the words first, with the code big enough to read across a desk, and the
  square a press away. **Copy link** copies it, and **Stop** ends it. Settings can be closed
  while the new device gets the app: opened again within the 15 minutes, it goes back to the
  same code, and to the question if something has used it.
- **The device that's signed in always shows the code, and the new one always reads it.** The
  other way round, where a new device shows a code and a signed-in person is asked to enter
  it, is how people get talked into letting a stranger in. Linger never asks for that.
- **The code lets nobody in by itself.** Once something uses it, the device showing it asks:
  "Let an iPhone in as @maya?", with a two-digit number. The new device shows the same
  number. **Let it in** and **Don't allow** are the only answers. Neither has the focus, so
  Enter alone does nothing, though Tab reaches both. For its first moment the question
  can't be answered at all, so a press meant for something else can't say yes.
- **It works once, for 15 minutes, for the first to use it.** Somebody who comes second is
  told so, and told to press Don't allow on their other device, because the first may have
  been a stranger who read it off a shared screen. What they'd get is that question,
  never an account. Opening the link twice, or trying again after a lost signal, is the same
  device and not somebody else.
- **Changing your password, being removed, or signing out the device that made the code**
  stops anything waiting on it.
- **Every other way it can end has words and a way on:** a no, a code that ran out or was
  stopped, a made-up one, a server that restarted. A signal lost while waiting isn't an
  ending. It says it can't reach the server, and carries on when it can.
- **The page a camera opens** offers **Open in Linger**, where to get the app, and the link to
  copy. It's the same for every code, so it can't say whose one is, or whether it's good.
- **The address and your username are still there**, to sign in with your password (#1059).
  An address only this computer has gets no code, since nothing else could use it, and a
  home network's says it works on the same Wi-Fi. A server from before this needs an
  update, and the block says so.
- **The new device is in its own right.** It's in **Where You're Signed In** (§4.22) like any
  other, and stays signed in when the one that let it in signs out.
- **The first screen says where to look** (#1087): under the box, that a computer or phone
  already on Linger has Add Another Device in its Settings, and for somebody without one at
  hand, that anybody on the server can say its address and its host can send a sign-in link.
  Add a Server says the same.
- **With no invite, the first screen says where to go** (#1095): that a friend who runs a
  server sends you one, with a link to linger.im, which opens in the browser. Linger names no
  server to join. Add a Server leaves it out, since somebody there already has one.
- **Making an account ends on a note to keep** (#1087): the server's name, its address and
  your username, with **Copy it** and a button on to the list. The password isn't in it, so
  it's safe to send to yourself. It comes once, after joining from an invite or setting a
  server up, and never after signing in. You're signed in before it shows, so closing
  Linger on it loses nothing but the note, and Settings has the same address and username.
  An address only this computer has gets no note, and a home network's says it works on
  the same Wi-Fi.

---

## 5. Design system

The look is **a lamp-lit porch at night**, taken from the logo: night-blue surfaces,
lamp amber for the few things that matter (the primary action, "you left off here"),
and the sign's cyan for focus. It takes AIM's buddy list and personalization and
renders them with modern craft. **`docs/design/system.md` is the design system**: the
tokens, the kit of components, and the rules its tests enforce. This section keeps
only the rules that are product decisions.

**Explicitly not:** terminal cosplay, neon gamer, enterprise Slack-gray, or a
dark-mode Discord reskin.

### 5.1 Hard visual rules

| Rule | Reason |
|---|---|
| **No chat bubbles.** Messages are text on the surface. | Bubbles are the iMessage/Discord signature |
| **No avatars.** Identity is carried by styled names, color and a presence marker. | The whole personalization thesis |
| **No counts of anything new.** New activity is weight, never a number or a badge. | §4.2 |
| **One marker per presence state:** a dot here, the dot at half strength idle, a crescent at half strength away, a hollow dot offline (#301). Idle, away and offline names are a dim grey in the list. | Nothing relies on shape or color alone: the words are in the row and its label |
| **Mono is for labels and metadata.** A message body is never mono. | Mono in a body was the failure of an earlier direction |
| **Screens are built from the kit.** A color, size or radius is a token, never a literal. | Most polish bugs came from screens sizing their own controls |
| **Text never hard-clips.** Anything that can run long ends in "…" or wraps. | |

### 5.2 Typography

| Role | Face | Notes |
|---|---|---|
| Message body | Geist Sans (or the sender's message face) | **Never mono** |
| Names | the person's own chosen face | from §5.7 |
| Section labels, times, metadata | Departure Mono | uppercase labels, tracked |

### 5.3 Color

Every color is a token in `client/src/next/styles/tokens.css`; `system.md` lists them
with their contrast. Text meets 4.5:1 on every background it sits on, icons 3:1, and
the test suite checks it.

**Themes** (#963, #1102). Picked in Settings › Appearance › Theme, on the desktop and on
phones, from a drop-down that shows each one as a small picture of a window. There are
three kinds: Linger's own, well-known color schemes, and ones people make or are given.

**Linger's own.** Six, each named after one of the app icon's looks (#961):

| Theme | What it is |
|---|---|
| **The door** | The night from the logo: today's colors, and the default |
| **After dark** | Near-black and a little dimmer, for late nights and OLED phones |
| **Porch light** | Warm charcoal grounds and warm white text |
| **Dusk** | A lifted deep blue, like the Dusk icon |
| **The original** | The pixel porch's deep night blue, with wood-toned bars, cards and menus |
| **Daylight** | The light one: paper grounds with a little of the Daylight icon's blue, and navy text |

**Well-known color schemes** (#1102), the ones people already use in their editors and
desktops:

- **Dark:** Monokai, Dracula, Nord, Gruvbox dark, Solarized dark, One Dark, Tokyo Night,
  Catppuccin Mocha, Rosé Pine, Everforest dark, Kanagawa, Omarchy Raiders, Omarchy Things,
  Ozark and Thunder Tassels.
- **Light:** Solarized light, Gruvbox light, Catppuccin Latte, Rosé Pine Dawn and
  Everforest light.

Each starts from its scheme's published colors, and moves a shade only where Linger's
contrast rules need it: most often the grey for quiet text and the red. Where they come
from, and their licenses, are kept in `assets/`, beside the fonts'.

**The drop-down.** The arrow keys try each theme on as they reach it, and Escape goes back
to the one you had. On a phone the list rises from the bottom and stays up after a tap, with
the page behind it dimmed only a little, so you can try several and see each one. It closes
with a tap outside it, or Back.

**A theme is one small file** (#1102), the same whether it came with Linger or from a
friend: its name, and eleven main colors.

| Color | What it paints |
|---|---|
| Background | A window |
| Sidebar and text boxes | Lists beside a conversation, and boxes to type in |
| Cards and menus | Whatever floats or stands out from the window |
| Selected row | The row you're on, or pointing at |
| Buttons | Filled controls |
| Text | What people wrote |
| Quiet text | Times, notes and labels |
| New for you | Amber's job: something new, and the main button |
| Good | It worked |
| Problem | It didn't |
| Window edge | The edge of the window you're using, and the logo's sign |

Linger works every other color out from those. A file can set some of the others itself too.
Whether a theme is light or dark is read from its background, never said by the file.

- **Opening one** (#1106) shows how it looks before you keep it, and nothing changes until
  you do. A file holds a name and colors, and anything else in it is refused, so a stranger's
  theme can't do anything but color the app. One you keep is listed under Yours, on that
  computer or phone, and can be removed again.
- **Saving one**, on a computer, writes the same file into Downloads, for a friend or another
  computer, and never over a file that's there. Files are the only way a theme travels:
  nothing is uploaded, and there's no gallery.
- **Making one** (#1107), on a computer, starts from any theme. The whole app, every window of
  it, changes as you change a color, and nothing is saved until you say so. Save keeps it
  under a name, listed under Yours, and it can be changed again later. Cancel, or closing
  Settings, puts the old theme back.
- **It has to be readable.** A color that breaks the contrast rules is said right beside it,
  with the closest shade that works one press away, and a theme isn't kept until it reads.
  That goes for a file that's opened, too.
- **Phones** get every built-in theme and can open a file. Making one, and saving one as a
  file, is for the desktop.

What bounds every theme:

- **Per device**, like the interface size. The choice isn't sent to the server or
  synced between devices.
- **Only colors change.** A theme is a set of values for the same color tokens. Layout,
  fonts, sizes and §5.1's rules are the same in every theme.
- **Amber still means something new for you**, in every theme. A theme changes grounds,
  text and lines and, only where readability needs it, the exact shade of a semantic
  color, never what a color means.
- **Contrast holds in every theme**, at the same floors. The test suite checks each
  built-in one, and the app checks a person's own.
- **Nobody's name color changes.** A theme can't set the 16 name colors of §5.4. Every dark
  theme draws them as The door does, and every light one in Daylight's darker set of the
  same 16 keys, so they read on paper and a friend's color still looks like theirs.
- **Colors only, never a stylesheet.** A theme is a list of values.
- **No gallery and no store** (§2).

**Daylight** (#965) reverses the decision of 2026-09-28 that Linger is dark only. On
paper every color flips: lines, see-through layers and shadows are dark on light, and the
lamp is a deep ochre for words and marks with a bright amber for its washes, so amber
still means new. The effects made for night have their own amounts there: a Shimmer
name's band darkens the letters it crosses instead of lifting them nearly into the paper,
a glow's light is a pale mix of the name's color rather than a dark smudge of it, and
older messages fade less (§4.7).

**The app around the page follows the theme too.** Linger opens on The door's navy
everywhere, then its page draws the theme (Matt, 2026-11-27): on a computer the list
appears at once in navy, and on a phone the launch screen and the page's ground before it
draws are navy, with light icons, whatever the phone's own mode (an iPhone allows one
fixed launch screen). After that, on a computer every window opened later is in the
theme's window color, so none shows another theme's for a moment before its page draws;
on a phone the status bar's and navigation bar's icons are dark on a light theme and light
on a dark one, whatever the phone's own dark mode says.

Evening warmth still waits for an evening version of these colors: Porch light is the
warm look, chosen by hand.

### 5.4 The 16-color name palette

**This replaces free color picking.** Users choose a *named* color, not a hex or a wheel.

Derived from the IRC 16, remapped through OKLCH. Each color is one hue at one
lightness, so contrast is guaranteed by construction and no runtime clamping is needed.

```
ember 32   rust 50    amber 68   brass 90
lime 118   fern 145   mint 162   teal 180
cyan 200   sky 230    azure 255  indigo 275
violet 295 orchid 320 rose 350   slate 250*
```
*(numbers are OKLCH hue; slate uses chroma 0.02, the rest 0.13)*

**Daylight's set** (#965). The light theme draws the same 16 keys darker, so they read
on paper: lightness 0.50 in place of 0.76, the same hues. Where the screen can't show a
hue at chroma 0.13 that dark it gets the most it can, so the hue stays true rather than
clipping toward a neighbour (amber into rust): amber 0.109, brass 0.102, lime 0.116,
mint 0.109, teal 0.09, cyan 0.085, sky 0.099. Slate is 0.025. A key is the same person's
color in both sets; only the shade a theme draws it in changes, and it travels as the
key either way.

```
oklch(0.76 0.13 <hue>)
```

Build generates hex fallbacks from these. **Verify `oklch()` renders in the target
WebKitGTK version during M0** — if it doesn't, ship the generated hex and drop the
runtime function.

Why this is better than a color wheel:
- Contrast safety is structural, not enforced by a clamp nobody can see working
- Two clicks instead of a fiddly picker
- Instantly familiar to anyone who ever typed `Ctrl-K` in mIRC
- 16 distinct colors across ~15 people means near-unique identity per person

**Gradients** are "pick two of the sixteen." Angle is fixed at 92°, not user-configurable
— one less control, and it guarantees every gradient name reads consistently.

### 5.5 Sizes

Every control is one of three heights (24, 32 or 40px at 100%), every list row has a
fixed height and one lead column, so names line up whatever face or marker a row
holds. The values are tokens (`system.md`, "Scales"); the geometry tests measure them.

### 5.6 Behavior

- **Message aging** applies to the message *body only*, never the name or time.
  Steps: under an hour 100%, under a day 88%, older 78%. Do not go lower. A light
  theme takes two thirds of each step (92%, 85%), the same contrast lost (§4.7).
- **Message presentation:** a comfortable sans body, names inline once per run of
  messages from one person, and bodies as wide as the window allows, up to the
  time column (#334). One layout, no density modes.
- **Connection trouble** is said in words at the foot of the list, only while it is
  true and only after a few seconds: "Can't reach Pinecone. Still trying." Never
  protocol text, never a permanent status bar.
- **A server you host needing you** is said the same way, to the host alone, only
  while it is true (#582): "The disk Pinecone runs on is nearly full.", "Pinecone is
  nearly out of room for files.", "Pinecone hasn't been backed up for 3 days." Each
  opens Settings → Hosting → Server, which says when the server last copied its
  database. Words, never a disk figure.
- **Motion:** short and ease-out, no spring or bounce. Reduced motion stops anything
  that moves or loops, without hiding a state or a confirmation.
- **Reader controls:** interface scale 100–200%, in Settings → Appearance, applied
  to every window before it draws. It stays on this computer, never on the wire.
- **Voice:** who is talking is shown without moving or resizing anything.

### 5.7 Bundled fonts

Open-licensed, subset and bundled, no CDN:
Geist Sans, Geist Mono, IBM Plex Sans, IBM Plex Mono, JetBrains Mono, Inter, Space
Grotesk, Commit Mono, Newsreader, Instrument Serif, Departure Mono, Silkscreen.

The last three are deliberately characterful — people will want them for names. The
first two are the system defaults.

---

## 6. Scope

### V1 — "it replaces the text half of Discord for one friend group"

| # | Feature | Spec |
|---|---|---|
| 1 | Self-hosted server: single binary + Docker image | ARCHITECTURE |
| 2 | Invite-link registration; the host and members only, and since #424 a co-host the host names | §2, §4.16 |
| 3 | Rooms with occupancy and in-room presence | §4.1 |
| 5 | Text: markdown, edit, delete, reply | §4.7 |
| 6 | No unread counts; "left off here" line | §4.2 |
| 7 | Roster-forward layout | §3 |
| 9 | Name styling + optional message font | §4.5 |
| 10 | Statuses and away messages | §4.6 |
| 11 | Reactions — taken out as a trial (#168), back the Discord and Slack way (#485) | §4.8 |
| 12 | File upload 500 MB, EXIF and video and sound tags stripped | §4.10 |
| 13 | Media collection | §4.4 |
| 14 | Readable, responsive message layout | §4.7 |
| 15 | Full export | §4.11 |
| 16 | Desktop client: Linux, Windows, macOS | ARCHITECTURE |
| 17 | Multi-server list in the client | §3 |

**Entrance sounds used to be item 4 and are cut** (Matt, 2026-11-28,
`docs/decisions.md`). They waited as V1's last item from 2026-08-21 and were never
built. §4.1 keeps the rules every sound follows.

**Activity detection used to be item 8 and is gone** (Matt, 2026-08-28 —
`docs/decisions.md`). It was parked on 2026-08-23 and cut five days later. §4.3
says what replaced it: a status somebody typed.

### V2

- Voice rooms (WebRTC through the host's server, #197; coturn for strict networks), push-to-talk, per-user gain (§4.14)
- Voice messages: a clip you record, hear back and choose to send (§4.14, #401)
- DMs and group DMs (§4.13)
- Search (§4.12)
- Knock (§4.9)
- A phone app for iPhone and Android, with voice rooms (#429) and notifications
  chosen by kind (#830, §4.15)
- Every emoji, shortcodes, and a server's own emoji (§4.17, #359)
- Polls, asked with `/poll` by the host or a co-host (§4.18, #474)
- Screen sharing up to 4K at 60 frames a second, made on the graphics card where it
  can be, watched from every app, with the computer's sound from Windows and Linux
  (§4.20, #360, #736, #1027)
- Boards: a kind of room for keeping things, with posts and flat replies (§4.21, #987)
- Seeing where you're signed in, and signing one device out (§4.22, #1085)
- Adding another of your own devices with a code, and no password to type (§4.23, #1086)
- Well-known color schemes as themes, and a person's own: made in the app, and shared as a
  file (§5.3, #1102)

**Ambient voice used to be on this list and is gone** (Matt, 2026-10-11 —
`docs/decisions.md`). It was "a room you leave running, not a call you join",
and it was never started. What voice work built toward it (silence isn't sent,
being in a room's voice is being in the room) stays, as part of §4.14.

### V3 or never

- Opt-in public directory (must never be load-bearing)
- Sandboxed client scripting (the real mIRC nostalgia answer; also a real security
  surface)

**Custom themes used to be on this list** and moved up on 2026-12-23 (Matt, #1102): §5.3
says what a person's own theme can and can't change. A gallery of them inside the app is
still out. That's a store without prices, and §2 rules out every payment surface.

---

## 7. The honesty section

Read this before building and again at month three.

**Novelty features do not retain people.** Everything in §4 gets tried once. What keeps
a friend group on this app is that it opens in about a second
(`docs/performance.md` measures it, #591), does not nag them, and does not
lose their photos. The differentiators buy the first week. The absence of friction buys
the next two years.

**The scope discipline is the product.** The moment a role editor appears, the rebuild
of the thing you left has begun. When someone requests a feature, the question is not
"is this good?" but "does this belong among friends?"

**The hardest parts are not chat.** Code-signed multi-platform distribution was one,
and it took M7 plus a decision to ship two operating systems instead of three. Voice
is the other and it is still ahead. Neither is interesting; both consume more time
than the entire message pipeline.

*(This used to name cross-platform activity detection as the other one. It was cut
on 2026-08-28 rather than built — §4.3.)*

**Do not claim end-to-end encryption.** The threat model is stated plainly in
`ARCHITECTURE.md` §7 and must be stated plainly to users too. Half-implemented E2EE is
worse than none, because it launders a false promise.

**Prior art to read before writing code.** Stoat (formerly Revolt, AGPL-3.0, GitHub org
`stoatchat`) is the closest existing project — a self-hostable Discord-alike with a Rust
backend. Read their schema and gateway protocol before designing yours. What they do not
have is the presence model, the AIM-style personalization, or a Tauri-weight client;
that is the differentiation. Do not fork them, but do not re-derive solved problems.
