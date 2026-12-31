# Parity: what "ready to switch" means

**Status:** written 2026-09-25 as the gate for M15's switch (#198, T-1810).
The switch happened in 0.4.0 and M15 closed on 2026-11-27 (`docs/decisions.md`).
What stays useful is the list itself: what the client does, and which test
proves each item.

The Buddy list client becomes the default only when every item below is
**proved** in the new client, or deliberately dropped by a recorded decision.
"Proved" means the check in the *Proof* column exists and passes; it does not
mean "looks right". A PR that proves an item cites its ID (for example
`CONV-12`) and names the test.

Sources: SPEC §3–§5, PROTOCOL, ARCHITECTURE, TASKS and `docs/tasks/`, the user
and host guides, and the old client's code in `client/src/**` and
`client/src-tauri/src/**` (deleted after 0.4.3, #306; read it at commit
`218cc2b`). The design is [`buddy-list.md`](buddy-list.md) plus
the prototype (`7cf4e9b:client/prototypes/buddy-list/`; the branch it was
built on is gone). The architecture and test
layers are in [`architecture.md`](architecture.md), and the lessons every item
must respect are in [`lessons.md`](lessons.md).

## How to read the tables

- **Capability:** what a person can do or rely on, in plain words.
- **Today:** where it lived in the old client (deleted after 0.4.3, #306), or
  the spec section that defines it.
- **Buddy list:** what the design changes. "Same" means it carries over
  unchanged. **Silent** means the design doesn't say, and the item points at
  a decision below.
- **Proof:** how the new client proves it.

| Code | Proof |
|---|---|
| **U** | Unit test (vitest), for pure logic and view models. |
| **C** | Shared core, covered by its own tests in `client/src/lib/` (`gateway.ts`, `api.ts`, `session.ts` and others). The item also needs a **U** or **F** proving the new surface calls it correctly. |
| **F** | Fixture test: Playwright on a fixture page with a fake store, in Chromium and WebKit. |
| **G** | Geometry test: Playwright measuring boxes on the kit gallery or a fixture (heights, centers, alignment, overflow). |
| **D** | Desktop check: the real app under WebKitGTK and WebView2. The packaged app starts in CI (`scripts/linux-next-check.mjs`, `client/scripts/windows-next-check.mjs`); a signed-in check through `tauri-driver` is T-1820, not built yet. |
| **M** | Manual: people, real computers, real networks or ears. Only where nothing automated can do it. |

- **Status:** where the new client stands on the item.

| Mark | Status |
|---|---|
| ✅ | Done: built in the new client, and a test proves it (named in brackets). "In daily use" marks one no test proves, which only the real app could: its use since 0.4.0 settled it (`docs/decisions.md`, 2026-11-27). |
| 🟡 | Partly: built, but missing a piece or a test (said in the cell). |
| ⬜ | Not started in the new client. |
| ⏸ | Waiting on a decision below. |

## Where things stand (2026-11-27)

The Buddy list client is the app from 0.4.0. Of 244 items: **227 done**,
**14 partly**, **1 to build** (evening warmth, LOOK-2) and **2 dropped** (the
host's time zone, decision 3, and status pictures, PPL-10, #269). Every
decision is made.

An item that waited only on a check in the real app is done: the app in daily
use since 0.4.0 settled it (`docs/decisions.md`, 2026-11-27). What's left
partly done is a missing piece, or a test or measurement that daily use
doesn't give. What was never built is listed in `TASKS.md`, a per-server
own window (MULTI-7) and evening warmth (LOOK-2) among it. Evening warmth
still waits for an evening version of the colors; Porch light (#964) is the
warm look, chosen by hand.

## Decisions

Each is referenced by the items it blocks. Matt decides; the answer goes into
`buddy-list.md` or `system.md`, and the item moves on. **All 22 are decided**
(2026-09-25 and 2026-09-26); what they call for that isn't built yet was
tracked under M15 (`docs/tasks/m15.md`); what's still unbuilt is listed in
`TASKS.md`.

1. **The status bar's jobs.** Today a permanent status bar (SPEC §5.6) shows
   connection state in protocol words ("connecting… tls ok… ready (28ms)"),
   the server's storage figure, "update ready" and "not remembered" (the
   keyring warning). The design has no status bar. Each of the four needs a
   home: the list's footer, the server header, or Settings. *(SRV-6, SRV-7,
   UPD-5, SIGN-9)*
   **Decided (2026-09-25):** a quiet line at the list's foot for each, only
   while it's true: a server not connected after five seconds, sign-ins not
   remembered, a new version (with Update…, which opens Settings). The
   storage figure moved to the Media window, beside how long files are kept.
   The protocol words ("tls ok…", "ready (28ms)") are gone. **2026-10-31
   (#772):** nobody noticed the version line, so Linger updates itself now,
   and the foot says so in lines of its own (`docs/design/system.md`).
2. **Light theme.** The design is dark only; today has dark, light and
   follow-the-system. Keep dark only, or design a light version before the
   switch? *(LOOK-3)*
   **Decided (2026-09-26):** dark only for now. **2026-09-28:** dark only for
   good; no light version is planned.
3. **The host's time zone** for "4:52 AM there" needs one small server setting
   and a protocol field. Build it in M15.8, or drop the line? *(MULTI-8)*
   **Decided (2026-09-26):** skip it for now; build it when a far-flung server wants it.
4. **Closing the list:** keep running in the tray (the proposed default) or
   quit. Tray support varies on Linux: GNOME shows no tray without an
   extension, and Waybar needs its tray module. There needs to be a fallback.
   *(WIN-7)*
   **Decided (2026-09-25): the tray by default**, with Settings → Windows
   offering "quit" instead. A desktop with no tray quits, so the list can't
   be lost.
5. **Voice while the list is hidden.** Voice controls live only in the list's
   voice bar. If the list is tucked into the tray during a call, where are
   mute, deafen and leave: a tray menu, or does the list refuse to hide while
   you're in voice? *(VOICE-14, WIN-7)*
   **Decided (2026-09-25): a tray menu** with Mute (or Unmute) and Leave
   voice, next to Show Linger and Quit.
   **Added (2026-09-26, #216):** the same controls in the chat window of the
   room you're in voice in, from real use: muting shouldn't need the list.
6. **Push-to-talk key.** Today it is fixed to Ctrl (`lib/voice.ts`). The
   design's Settings shows "push to talk with its key", which suggests
   choosing it. Ctrl also starts the new shortcuts (Ctrl+Tab, Ctrl+W, Ctrl+K,
   Ctrl+,), so while push-to-talk is on, every shortcut briefly opens the
   microphone. Choose: a different default key, a picker, or accept it.
   *(VOICE-8, KEY-1)*
   **Decided (2026-09-26):** a key picker in Settings → Sound & Voice, with Right Ctrl as
   the default. Push-to-talk stays off by default: open mic is the default.
7. **The speaking indicator.** SPEC §5.6 turns a speaking name over onto a
   block of its color. The prototype uses moving sound bars and a highlighted
   chip. Pick one. Whichever wins must change no geometry (#137, #139).
   *(VOICE-5)*
   **Decided (2026-09-26):** keep what's built: the voice bar's chip lights in the lamp,
   and the speaker beside a name turns into moving bars.
8. **Per-person volume.** Today it's a click or right-click on a voice seat.
   The design doesn't say where it lives: the voice bar's chips, or the person
   card. *(VOICE-10)*
   **Decided (2026-09-25): the voice bar's chips.** A chip opens a small card
   over it with a slider from 0% to 200% and Back to 100%.
9. **Names inline versus group heads.** The design writes `Eli: text` inline.
   SPEC §4.7 groups consecutive messages under one name with a 10-minute break,
   and puts a reply's quote under the name. Decide: does every message repeat
   the name inline, or only the first of a group? Where does a reply's quote
   sit? *(CONV-4, CONV-9)*
   **Decided (2026-09-25): kept as built**: once per run, and a reply's quote above its own line (`buddy-list.md`).
   **Changed (2026-09-28, #295):** the name has a line of its own, with no colon, and every message's words sit 16px in from it. Inline, a longer name started that person's words further in, so no two people's messages started on the same edge. A reply's quote sits above the name.
10. **Message aging** (bodies fade to 88% after an hour and 78% after a day,
    SPEC §4.7) and the **80ch line limit**. Neither appears in the design. Keep
    or drop? *(CONV-6, CONV-7)*
    **Decided (2026-09-26):** keep both, as built.
    **Changed (2026-09-29, #334):** the 80ch limit is dropped. On a wide window it left most of the row empty beside a long message; a message's words now run to its time column. Aging stays.
11. **Drafts.** Today a half-typed line is dropped when you switch rooms, and
    files carry over (`Stream.tsx`). With tabs, each conversation has its own
    composer. Should drafts survive closing a tab, or a restart?
    `architecture.md` lists drafts as local state. *(COMP-9)*
    **Decided (2026-09-26):** drafts are kept per conversation, across closing a tab and
    across restarts, on this computer only.
12. **Door sounds and entrance sounds.** The design adds arrival cards and an
    optional door chime. SPEC §4.1 specifies personal entrance sounds (unbuilt,
    T-901–T-903) with a once-per-5-minutes-per-listener limit and quiet hours.
    Is the door chime the first step toward entrance sounds, or its own
    feature? Does it follow the same limit? *(NEW-6)*
    **Decided (2026-09-26):** the door chime is the first step toward entrance
    sounds: one shared soft chime, off by default, with the once-per-5-minutes
    limit and quiet hours. Personal entrance sounds later replace it.
    **Since 2026-11-28** personal entrance sounds are cut (`docs/decisions.md`),
    so the door chime stays as it is.
13. **Arrival cards.** Are they notifications? They must not take focus.
    Should they follow quiet hours and a quiet server? Should they be
    announced to screen readers? *(NEW-5)*
    **Decided (2026-09-26):** on by default, quiet: they never take focus, stay silent in
    quiet hours and on a Quiet server, and are announced politely to screen
    readers.
14. **Away everywhere.** Today away is per server, one account at a time. The
    design's single Away button writes to every ticked server. What does it
    say when one server refuses or is offline? *(PPL-9)*
    **Decided (2026-09-25): kept as built**: a refusal is said under that server, and the rest still go away (`buddy-list.md`).
15. **Where Media and Search open:** a tab in the chat window, their own
    window, or a panel of the list? *(MEDIA-1, SRCH-1)*
    **Decided (2026-09-25): their own windows**, as in the prototype, opened
    from Media and Search at the foot of the list.
    **Changed (2026-09-30, #337):** tabs beside the list, like a conversation,
    and their own windows only when everything opens in its own. Either way
    they pop out and come back.
16. **Sign-in and first run in the new shell.** The design shows only the
    signed-in list. Is the paste box a small list-sized window, and where does
    "+ Add a server" open? *(SIGN-1, SIGN-8)* Built for now as the list
    window itself: signed in nowhere, it opens on the paste box, in the
    list's size and look (`app/signin/SignInView.tsx`). "Add a server" is in
    Settings → Servers with several servers, and next to Sign out in
    Account & App with one; either shows the same screen in the list window,
    with a way back, and every server stays connected meanwhile.
    **Decided (2026-09-25): kept as built** (`buddy-list.md`).
17. **Empty states:** no rooms yet, no DMs, a quiet server, an empty search,
    an empty media collection. Today each has copy and the porch mark (SPEC
    §5.6 "quiet delight"). The design doesn't show them. *(LIST-9)*
    **Decided (2026-09-26):** a quiet one-line sentence in each empty place, like "No DMs
    yet."; the host gets "Make the first room" when there are none.
18. **The server accent.** Today the host picks an accent palette key
    (`PATCH /server`). The design colors each server's stripe and tag. Is that
    color the host's accent? *(HOST-9, MULTI-6)*
    **Decided (2026-09-25):** yes, the host's accent, the same for everybody.
    Each person's own color is their name's, chosen per server in Profile; a
    newcomer now starts on the color fewest people there wear instead of gray
    (SPEC §4.5). The palette stays at 16; Profile should make gradients and
    fonts easier to find, so a big server can still tell people apart.
19. **Minimum window sizes, and interface scale across windows.** The old
    resizable columns and narrow-window drawers (SPEC §5.6) don't apply. Set
    minimum sizes for the list and chat windows, and confirm interface scale
    100–200% applies to every window. *(LOOK-1, WIN-4)*
    **Decided (2026-09-26):** keep what's built: the list 360 wide, a chat window 420×360,
    Settings 560×480, Search and Media 360×420; interface size applies to every
    window.
    **Changed (2026-09-30, #337):** the tabs are beside the list, in its window.
    The list keeps 300–560 wide beside them, dragged with the line between
    them, and the conversations at least 420; a narrower window squeezes the
    list first, and narrower than both the conversation takes the window
    (`core/side.ts`). A
    conversation in its own window stays at least 360×360.
    **Changed (2026-10-11, #512):** those smallest sizes are at 100%; each
    grows with the interface size, so at 150% the list's smallest window is
    450 wide (`core/appearance.ts`).
20. **Notification clicks.** What does clicking a desktop banner do: focus
    the list, or open the conversation in a tab? *(NOTE-7)*
    **Decided (2026-09-26):** a banner opens its conversation, at the message.
21. **Existing gaps: fix in the new client, or carry them over?**
    - T-907: healthy servers open while another server is down.
    - T-908: a pin action (the server supports pins, and media filters by
      them, but the conversation has no pin control).
    - T-921: outsiders see a private room's occupants as "in a room" rather
      than "around".

    *(SRV-3, CONV-16, DM-4)*
    **Decided (2026-09-26):** fix all three. Being in a DM shows as "around" to everybody,
    the DM's own people included: nobody sees that you're DMing, let alone with
    whom (the old client named the people).
22. **Many rooms.** The narrow list suits three to six rooms per server. Decide
    what happens at fifteen. *(LIST-3)*
    **Decided (2026-09-26):** past eight rooms, the ones with nobody in them and nothing
    new fold under a "More rooms" line, in the host's order, with no number.

---

## SIGN — signing in and staying signed in

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| SIGN-1 | One box to paste into. What was pasted decides the next form: sign in, accept an invite, or first-run setup. | `auth/AuthScreens.tsx`, `lib/link.ts`, PROTOCOL §2.2 | Same flow; its window and look are **silent** (decision 16). | U (`link.ts` exists) + F | ✅ in the list window, the default until decision 16 (next-signin.spec.ts) |
| SIGN-2 | Understands `https://host/setup?token=…`, `https://host/invite/CODE` (and `?code=`), and a bare host. | `lib/link.ts` | Same | C + U | ✅ (lib/link.test.ts, core/signin.test.ts, next-signin.spec.ts); a sentence is no longer read as an address |
| SIGN-3 | Sign in with username and password. The username is trimmed and lowercased. The password box has the eye that shows what was typed (#1014). | `AuthScreens.tsx` `Login`, `POST /auth/login` | Same | F | ✅ (next-signin.spec.ts, core/signin.test.ts) |
| SIGN-4 | Register from an invite: username, display name, password (8 characters minimum, no other rules), typed twice: "Password again" says in words when the two don't match (#1014). The button is greyed until valid. A name the server says looks like somebody's here is said on the name field, and Join waits for a new one (#574). | `AuthScreens.tsx`, `POST /auth/register`, `GET /auth/invite/:code` | Same | F | ✅ (next-signin.spec.ts, core/signin.test.ts) |
| SIGN-5 | First-run setup: the server's name, username, display name, password, typed twice (#1014). Needs a valid setup token. "Setting up a new server?" help. | `AuthScreens.tsx`, PROTOCOL §2.1 | Same | F | ✅ (next-signin.spec.ts) |
| SIGN-6 | Server errors shown as sentences, in the server's own words when it has them. | `messageFor`, PROTOCOL §1 | Same | U + F | ✅ (core/signin.test.ts, next-signin.spec.ts) |
| SIGN-7 | Sign-ins survive restarts. Refresh tokens live in the OS keyring, one entry per server; nothing about the account is cached. | `lib/session.ts`, `src-tauri/src/secrets.rs` | Same, **owner window only** (architecture: refresh tokens never leave the owner). | C + U (borrowed tokens) | ✅ (next-list-window.spec.ts, share.test.ts) |
| SIGN-8 | Several servers at once. Signing out of one leaves the rest alone. Signing back in keeps the server's place in the order. | `lib/session.ts` | Same; order shown as sections, and adding a server is **silent** (decision 16). | C + F | ✅ several servers, and adding one from Settings into the list window with every other server still connected (next-list-window.spec.ts, next-settings-window.spec.ts) |
| SIGN-9 | "Not remembered" warning when the keyring can't store a sign-in, shown before anyone is surprised by it. | `App.tsx` status bar, `session.ts` `keyringNotice` | On the sign-in screen, then a line at the list's foot (decision 1). Both in plain words, with the system's reason only in the tooltip and the log; on Linux the sign-in screen adds that turning on a keyring fixes it (#702) | F | ✅ (next-signin.spec.ts, core/signin.test.ts; next-list-window.spec.ts "a computer that can't keep sign-ins") |
| SIGN-10 | Only an authentication rejection ends a sign-in. A server outage, rate limit or network failure keeps the saved token (T-906, PROTOCOL §2). | `lib/api.ts`, `session.ts` | Same | C | ✅ (lib/api.test.ts, next-chat-window.spec.ts) |
| SIGN-11 | A sign-in that ended on its own says why on the next screen. | `AuthScreens.tsx` `notice` | Same | F | ✅ (next-signin.spec.ts) |
| SIGN-12 | Restore happens exactly once per launch; the StrictMode double mount can't spend a refresh token twice. | `session.ts` module-scope promise | Same, plus viewers never refresh. | C + U | ✅ (next-list-window.spec.ts, lib/api.test.ts) |
| SIGN-13 | Signing out forgets the server on this computer and revokes the token family. It doesn't delete the account. | Settings → Account & App, `POST /auth/logout` | Settings → Account & App, and Settings → Servers per server | F | ✅ everything, or one server from Settings → Servers, and every open window lets it go; a saved server not reached since Linger started is in Servers too, and in everything, so one that has shut down can be signed out of: it's forgotten here, and its server is told only if it answered this launch (#1040) (next-settings-window.spec.ts, next-list-window.spec.ts, share.test.ts) |
| SIGN-14 | Being let in by another of your devices (#1086): the link it shows, typed, pasted or opened, uses its code once, when Continue is pressed. Then this one shows the same two-digit number as the other, waits, and is signed in by its yes with no password. The same link opened again, or tried again after a lost reply, goes back to that wait. A code somebody else used first, one that ran out, a no, a lost signal and a server from before it each say what to do, and Cancel ends a sign-in that arrives as it's pressed. | new | The sign-in screen, for the first server and for one more | C + F | ✅ (signin.test.ts, link.test.ts, deep_link.rs tests, next-add-device.spec.ts, device_links.rs on the server) |
| SIGN-15 | No signed-in device at hand (#1087). Under Continue, the first screen and Add a Server say where Add Another Device is, then who can tell you the address or send a sign-in link; setting up a new server is last. Between them, on the first screen only, somebody with no invite is told that a friend who runs a server sends one, with a link to linger.im that opens in the browser (#1095). Making an account, from an invite or a setup link, ends once on a note to keep: the server's name, its address and the username as the server has it, with Copy it (or the note to select, when the clipboard says no) and Go to the server. You're signed in before it shows, and it's kept nowhere. No note after signing in, a sign-in link or being let in, or for an address only this computer has; a home network's says it works on the same Wi-Fi, and an address stands in for a server with no name. The phone's Back is Go. A link or a shared file that comes meanwhile waits for it, and signing out of its server takes it away. | new | The sign-in screen, and the note in the list's place (`app/signin/KeepNote.tsx`), for the first server and for one more | U + F | ✅ (signin.test.ts, next-keep-note.spec.ts) |

## SRV — servers and connections

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| SRV-1 | One gateway connection per server, owned by Rust: hello, identify or resume, heartbeat, backoff. | `src-tauri/src/gateway.rs`, PROTOCOL §8 | Same; **only the owner window connects** (`gateway_connect` replaces a connection). | C + U (owner-only) + D | ✅ only the list connects (next-list-window.spec.ts, role.test.ts) |
| SRV-2 | Resume replays missed frames with no gaps and no duplicates. A too-old gap re-identifies and refetches. | `gateway.rs`, `lib/gateway.ts` | Same; viewers catch up by snapshot plus buffered replay (`lib/catchup.ts`). | C + U (property test: a viewer's state equals the owner's) | ✅ (lib/catchup.test.ts, lib/gateway.catchup.test.ts, share.test.ts) |
| SRV-3 | One slow or down server doesn't block the others at startup (T-907). The old client restores the same way but has no line for a waiting server. | `session.ts` `Promise.all` | **Decision 21** | U + F | ✅ `lib/session.ts` restores each server on its own, keeps an unreachable one's sign-in and retries it; the list opens with the rest, says so at its foot with Try now, and waits rather than asking to sign in when none answers; Settings → Servers lists it, to sign out of (#1040); one try per server at a time, so no token is spent twice (`next-list-window`, under StrictMode, with a fixture that refuses a reused token; `notes.test.ts`) |
| SRV-4 | The server's name is fetched, and re-fetched every 2 minutes. On failure, the hostname is shown. | `App.tsx` `ServerLink` | **Changed (#536):** in the server header, asked when the connection comes up or comes back, then hourly while it stays up (`core/serverInfo.ts`). A failed ask is tried again in 2 minutes, the hostname shown meanwhile. Saving the name or color in Settings has the list ask at once (the `serverinfo` intent). The same answer again doesn't redraw the list | U + F | ✅ (next-list-parity.spec.ts; serverInfo.test.ts, share.test.ts) |
| SRV-5 | You're only ever in one room: switching servers takes you out of the last room. | `App.tsx`, `watchPresence.ts` | The showing tab beside the list, or the focused conversation window, is where you are (design, #337). | U + F | ✅ (showing.test.ts, share.test.ts) |
| SRV-6 | Connection state in words: ready, connecting, retrying, can't reach. | `App.tsx` status bar, gateway `status` | A line at the list's foot, only past a 5-second grace (decision 1) | U + F | ✅ (core/notes.test.ts; next-list-window.spec.ts "a server that can't be reached") |
| SRV-7 | Storage figure (used / limit, file expiry) visible to anyone sharing. | `App.tsx`, `lib/media.ts` `storageLine` | In the Media window, beside how long files are kept (decision 1) | U + F | ✅ (next-media.spec.ts "how full it is") |
| SRV-8 | Host controls are absent, not greyed out, for members. Decided per server. | `App.tsx`, `HostPanel.tsx` | Settings → Hosting appears only for the host. | F | ✅ (next-settings.spec.ts, next-settings-window.spec.ts) |
| SRV-9 | A server that goes away (signed out, refused) leaves nothing on screen pointing at it. | `App.tsx` | Same, including its tabs and windows | F | ✅ a signed-out server's tabs close, and the window with them when none are left (next-chat-window.spec.ts) |
| SRV-10 | A room that's archived, or a DM you've lost access to, is never held open. | `App.tsx` | Same; its tab closes or says so | F | ✅ (tabs.test.ts, conversation.test.ts) |

## LIST — the buddy list window

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| LIST-1 | Rooms show who's in them as a small stack of people, never a number. Sorted by name. | `App.tsx` rail stack, `lib/occupancy.ts` | Rooms section: dots of who's in, in a fixed marker column. | U + G | ✅ (list.test.ts, next-list.spec.ts) |
| LIST-2 | A room or DM with something new changes weight only: no number, no dot, no color. The accessible name says it in words. | `App.tsx` rail, SPEC §4.2 | Same, for rooms, DMs, tabs and folded server headers | F + G | ✅ (next-list.spec.ts, next-servers.spec.ts) |
| LIST-3 | Room order is the host's order ("The Rail"). | `HostPanel.tsx` `move`, `PATCH /rooms/:id` | Same order; the host section is renamed "Your rooms, in order". Many rooms: **decision 22**. | F | ✅ (list.test.ts, next-list.spec.ts); quiet rooms fold under More rooms past eight (list.test.ts, next-list.spec.ts "past eight rooms"; decision 22) |
| LIST-4 | DMs are their own section, named by who's in them, never by a slug. Something new first, then the latest message, live (#248). | `lib/dm.ts`, SPEC §4.13 | **Changed (#351):** no DMs section. A one-to-one DM lives on its person's row in People, lit while unread; group DMs sit with the rooms, named by who's in them, something new first, then the latest message, live (#248). In each People group, whoever wrote to you comes first, then whoever you talked with most recently, then everyone else | C (dm.ts, list.ts) + F | ✅ (dm.test.ts; list.test.ts "puts a one-to-one DM on its person's row", "puts the people you're talking to first", "moves a group DM to the top"; next-list.spec.ts "has no DMs section", "the people you're talking to come first", "somebody who wrote to you is lit") |
| LIST-5 | Voice activity shows in the room list. | `App.tsx` rail | Moving sound bars on the room row | F + G | ✅ (list.test.ts, next-list.spec.ts) |
| LIST-6 | Media and Search sit at the bottom. | `App.tsx` rail | Same; where they open is decision 15 | F | ✅ Media and Search at the foot of the list, each opening as a tab beside it, or its own window (next-list-window.spec.ts, next-tool-window.spec.ts) |
| LIST-7 | Every row's names line up: one marker column, fixed row heights for every name face, ellipsis instead of clipping. | new (lessons L-01 to L-06) | The design's rule | G (all 12 faces, both marker counts) | ✅ (kit.spec.ts, next-list.spec.ts, next-servers.spec.ts) |
| LIST-8 | Room names are the same color: no amber `#` for open rooms (Matt, 2026-09-25). | new | Rule | G | ✅ (next-list.spec.ts) |
| LIST-9 | Empty states for no rooms (with "Make the first room" for the host), no DMs, nobody else here. | `App.tsx` `EmptyState`, `settings/copy.ts` | **Silent** (decision 17); no DMs has no line since #351, as there's no DMs section | F | ✅ one quiet line in each empty place, with Make the first room and Invite people for the host (next-list.spec.ts "a brand-new server"; decision 17) |
| LIST-10 | Your own card: your styled name, where you are, your status, and Away. | rail footer (#171 removed "you") | Top of the list; no avatar | F + G | ✅ (next-list.spec.ts) |

## CONV — reading a conversation

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| CONV-1 | The message list is virtualized: only rows on screen exist, with stable keys, so a measured row stays measured when history loads above it. | `stream/Stream.tsx`, AGENTS | Same, in every tab and window | F + D (10k-message room) | ✅ virtualized (next-chat.spec.ts, 5,000 messages) |
| CONV-2 | The view hangs from the bottom: new messages follow when you're at the end, and history loading above never moves what you read. A message you send is drawn in the same rows when the server confirms it, so it stays on screen whole (#750), a row growing where it is (a reaction, an edit) keeps the end in view, and so does a burst of messages (#760). | `Stream.tsx` `anchorTo: "end"`, `lib/resize.ts` | Same | F | ✅ (next-chat.spec.ts, next-chat-window.spec.ts, next-newest-lands.spec.ts) |
| CONV-3 | Sessions: a 3-hour gap inserts a divider in natural words ("late Tuesday night", "tonight"). | `lib/time.ts`, `lib/rows.ts`, SPEC §4.7 | Same (the prototype shows "TONIGHT") | U (exists) + F | ✅ (rows.test.ts, next-chat.spec.ts) |
| CONV-4 | Grouping: consecutive messages from one person group, and a 10-minute gap breaks the group. | `rows.ts`, SPEC §4.7 | The name on its own line, once per run (**decision 9**, changed by #295) | U + F | ✅ (rows.test.ts, next-chat.spec.ts) |
| CONV-5 | Styled sender names; message bodies in sans, with mono only for code. | `MarkdownBody.tsx`, `lib/names.ts` | Same | F + G | ✅ (next-chat-parity.spec.ts) |
| CONV-6 | Message aging: body opacity 100% under an hour, 88% under a day, 78% after (name and time never fade). | `time.ts`, SPEC §4.7, §5.6 | **Decision 10** | U (exists) | ✅ kept as built (lib/time.test.ts, decision 10) |
| CONV-7 | Bodies stop at 80ch on wide windows. **Changed (#334):** bodies run to the time column, however wide the window. | SPEC §5.6 | **Decision 10** | G | ✅ changed in #334: a long message's words reach the time column at 780 and 1600 wide, at 100% and 200% (next-chat.spec.ts) |
| CONV-8 | Markdown subset: bold, italic, strike, inline and fenced code, quotes, lists, links, escapes. No headings, tables, images or raw HTML. Anything ambiguous stays literal. The line breaks and indentation someone typed are drawn as typed (#289). | `lib/markdown.ts`, `stream.css` `.md-p` | Same | C (tests exist) + F | ✅ (lib/markdown.test.ts, next-chat-parity.spec.ts; line breaks since #289) |
| CONV-9 | Replies: a short, clickable quote that jumps to the original. It belongs to the reply, not the message above (#116, #181). An unloaded original says so. | `Stream.tsx` `ReplyLine`, SPEC §4.7 | The quote above the reply's name (**decision 9**, #295) | F + G (spacing) | ✅ (rows.test.ts, next-chat.spec.ts) |
| CONV-10 | Deleting a reply hides its quote too; the original and other replies are unchanged (#115). A deleted message stays as "deleted". | `Stream.tsx` | Same | F | ✅ (rows.test.ts, next-chat.spec.ts) |
| CONV-11 | "You left off here": opening a room with something new lands on the line (#123). A caught-up room opens at the newest. The line stays put for the session, and never opens above a message of yours: one you wrote is one you've read (#750). There's no catch-up band. | `Stream.tsx`, `rows.ts`, SPEC §4.2 | Same, per tab | F (exists: `console.spec`) | ✅ (rows.test.ts, conversation.test.ts, next-chat.spec.ts, next-chat-window.spec.ts) |
| CONV-12 | Reading marks read only when the newest message is on screen **and** the window has your attention (`isLooking`). | `Stream.tsx`, `lib/looking.ts`, `PUT /rooms/:id/read` | Same, per window. The focused window's visible tab only. | U + F | ✅ (showing.test.ts, share.test.ts, next-chat-window.spec.ts) |
| CONV-13 | Live arrivals never move someone reading older messages. | `Stream.tsx` | Same | F | ✅ (next-chat.spec.ts) |
| CONV-14 | Memory stays flat: far-off history is let go once scrolling stops, and rooms you've left keep only their newest page (#173). | `Stream.tsx`, `lib/gateway.ts` | Same, per window; each window loads what it shows (architecture) | C + F (`history-memory.spec`) + D | ✅ (next-chat-parity.spec.ts) |
| CONV-15 | "Back to the newest" when reading far back. Reading down brings the rest back with no gap. **Changed (#945):** it also shows more than three screens above the newest with the newest still held, and lands on it. | `Stream.tsx` header | Same, floating above the message box | F | ✅ (next-chat-parity.spec.ts; next-back-to-newest.spec.ts since #945) |
| CONV-16 | Pinning a message. **Not in the client today (T-908)**; the server and the media filter support it. | `POST/DELETE /messages/:id/pin` | **Decision 21** | F | ✅ Pin and Unpin in the message menu, and a pin mark on a pinned message (next-chat-window.spec.ts "a message is pinned"; decision 21, T-908) |
| CONV-17 | Jump to a message (from search or media): walk back a few pages if it's close, or reopen the room *at* it (`around=`) if it's far. The target is marked briefly. Gives up cleanly if the message is gone. | `Stream.tsx` `openAround`, `loadUntil` | Same | C + F | ✅ a hit or tile opens its conversation at the message: jumped to if loaded, the room reopened around it if not, and marked (next-chat-window.spec.ts) |
| CONV-18 | A message that names you (`@username`) is marked in the stream. | `Stream.tsx` mentions | Same; marker style per `system.md`. A mention of somebody the app knows reads as their display name, the username in its tooltip (#267) | F | ✅ (next-chat-parity.spec.ts, "a mention reads as the name people know") |
| CONV-19 | The room header shows the name and topic, and no names (#145). A DM is titled by who's in it. | `Stream.tsx` header, SPEC §4.1 | The tab title plus a pane header with dots and the topic | F | ✅ (conversation.test.ts, next-chat.spec.ts) |
| CONV-20 | Typing line: "X is typing" above the composer. It holds its space whether or not anyone types. Nobody sends "stopped typing", so the line clears when the 6-second signal lapses: it draws itself again then, and only it, with nothing ticking while nobody types (#511). | `Stream.tsx` `Typing` | Same | U + G (no shift) | ✅ (conversation.test.ts, next-chat.spec.ts; next-chat-window.spec.ts and next-side.spec.ts: an idle window draws nothing, #511) |
| CONV-21 | Hovering a message shows its action button and changes nothing else (#139). | `stream.css`, `Stream.tsx` | Same | G (no box changes) | ✅ (next-chat-parity.spec.ts) |
| CONV-22 | Message menu: reply, edit (your own), delete (your own, or any if host) with a "delete for good" confirmation. A refusal is shown on that message. | `Stream.tsx` `MessageRow` | Same actions | F | ✅ (next-chat.spec.ts, next-chat-parity.spec.ts) |
| CONV-23 | Edit in place: Enter saves, Escape cancels, the text survives a refusal, and the cursor goes to the end. | `Stream.tsx` `EditBox` | Same | F | ✅ (next-chat.spec.ts, next-chat-parity.spec.ts) |
| CONV-24 | Reactions: none drawn or offered during #168's trial; back as a pill per emoji with its count, any emoji, six at most (#485). | `Stream.tsx`, SPEC §4.8 | Pills under the message, yours blue; a smiley beside the ··· and after the pills opens the picker; the menu itself is unchanged | F | ✅ (next-chat-parity.spec.ts, next-chat.spec.ts "reactions", next-reactions.spec.ts) |
| CONV-25 | Links open in the system browser, never in the app. Only http(s) hrefs survive `safeHref`. | `lib/external.ts`, capabilities | Same, in every window's capabilities | U + D | ✅ opens in the browser (lib/external.test.ts) |

## COMP — writing

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| COMP-1 | Enter sends and clears the box immediately, keeping focus. Typing after Enter belongs to the next message (#117). Shift+Enter adds a new line. | `Stream.tsx` `Composer`, SPEC §4.7 | Same | F | ✅ (next-chat.spec.ts, next-chat-window.spec.ts) |
| COMP-2 | Optimistic send: the message appears at once as pending, several can be in flight, and confirmation merges by id (#128). | `lib/gateway.ts` pending, `Stream.tsx` | Same | C + F | ✅ (rows.test.ts; lib/gateway.test.ts "sending before the server answers": at once, two at once, answered out of order, the live copy first, the same words twice, refused; next-chat-window.spec.ts) |
| COMP-3 | A failed send restores its text if the box is empty, or keeps a separate "Retry unsent message" if a newer draft exists. Neither erases the newer draft. | `Stream.tsx` | Same | F | ✅ (sending.test.ts, next-chat.spec.ts) |
| COMP-4 | Requests that never answer time out visibly. An unconfirmed request isn't reported as definitely lost (#118). | SPEC §4.7, `lib/api.ts` | Same; every request has a deadline | U + F | ✅ a send nobody answers gives up at 30 s saying it wasn't confirmed, and keeps the words (next-chat-parity.spec.ts) |
| COMP-5 | The box grows with its content without laying out the page on every keystroke (#127, measured on a hidden copy). | `lib/autoGrow.ts` | Same | U + D (typing latency) | ✅ built, in daily use |
| COMP-6 | Up arrow in an empty box edits your last message (only at the live end). | `Stream.tsx` | Same | F | ✅ (next-chat.spec.ts) |
| COMP-7 | Emoji selector: ordinary Unicode, a short set, inserted at the cursor. | `lib/composerEmoji.ts` | Same | F | ✅ (next-chat.spec.ts) |
| COMP-8 | Limits mirrored before the round trip: 8,000 characters and 10 attachments. | `Stream.tsx`, `linger-core::limits` | Same | U | ✅ (next-chat-parity.spec.ts) |
| COMP-9 | Switching rooms doesn't carry a half-typed line; files already uploading go with the composer. | `Stream.tsx` | Each tab keeps its own composer; persistence is **decision 11** | F | ✅ (next-chat.spec.ts, handoff.test.ts); kept across closing a tab and restarts (keptDrafts.test.ts, next-chat-window.spec.ts "a half-typed line outlasts"; decision 11) |
| COMP-10 | Typing announces itself with `typing.start`; the server accepts one per 4 seconds per room. | `lib/gateway.ts` `startedTyping`, PROTOCOL §8 | Same | C | ✅ (next-chat-window.spec.ts) |
| COMP-11 | Dropping a file on the composer shares it and never navigates the webview. Pasting files works too. | `Stream.tsx` | Same, and in every window. A picture on the clipboard pastes as a file too, named `pasted-image-…png`, and wins over words copied with it; on Linux the desktop shell reads it, since WebKitGTK never shows the page one (#276, core/chat/paste.ts, src-tauri/src/clipboard.rs). A dropped file on Linux comes through the shell too: WebKitGTK hands the page a drop with no files (WebKit bugs 323277, 320301), so the list and conversation windows take drops through Tauri there and the box it landed on asks for exactly those files (#673, lib/shellDrops.ts, src-tauri/src/dropped.rs) | F | ✅ the box takes a dropped or pasted file (next-chat-parity.spec.ts), a drop the Linux shell took (next-chat-parity.spec.ts, lib/shellDrops.test.ts, dropped.rs tests), and a pasted picture, through the page on Windows and through the shell on Linux (next-paste.spec.ts, core/chat/paste.test.ts, clipboard.rs tests); Tauri's own drop handling is off in every window but Linux's with a message box, so drops reach the page on Windows, and a file dropped anywhere else is refused (lib/drops.test.ts, window.rs tests) |
| COMP-12 | Add menu (+): a compact menu above the button that focuses its first item and dismisses with Escape, an outside click or the trigger (#89). | `Stream.tsx`, SPEC §5.6 | Same | F + G | 🟡 one "Add a file" button, not a menu |
| COMP-13 | `@` offers people to mention by display name or username: a room's people first, then the server; a DM's people only; never you, never everyone or here. Up, Down, Enter, Tab, Escape and a click; Enter with the list open never sends; an input method composing leaves it alone. The box is a combobox with the list as its listbox (#267). | new | New in the Buddy list client only; the previous client keeps typed usernames | U + F + G | ✅ (core/chat/mentions.test.ts, lib/markdown.test.ts, next-chat-parity.spec.ts "mentioning somebody by the name you know", kit.spec.ts "an option list") |

## FILE — files in messages

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| FILE-1 | Resumable uploads: a slot, then parts PUT straight to storage, then complete. Missing parts are re-sent. A picture the server was too busy for is completed again after the wait it gives, a few times, its row saying it's waiting for the server (#801). Per-file progress, and a refusal shown on its file; one sending again could get past offers Try again, which sends it from the start (#801). | `lib/upload.ts`, PROTOCOL §6 | Same | C + F | ✅ (next-chat-parity.spec.ts; upload.test.ts; next-phone.spec.ts, the row at 320 wide) |
| FILE-2 | Remove a file before sending ("don't send X"); an already-uploaded file is withdrawn (`DELETE /uploads/:id`). | `Stream.tsx` | Same | F | ✅ (drafts.test.ts, next-chat-parity.spec.ts) |
| FILE-3 | Images inline at true aspect ratio, capped at 400px tall; one that would be under 120px wide there is drawn 120px wide, showing its top (#512). The box is sized before the bytes arrive, so rows don't jump. Lazy loaded. | `media/Attachments.tsx`, `lib/media.ts` | Same | U + G | ✅ (next-chat-parity.spec.ts) |
| FILE-4 | Click to expand: centered in the window, fitted without cropping or upscaling, refits on resize. Escape, a click or close dismisses it and returns focus. | `Attachments.tsx`, SPEC §4.10 | Same, per window | F | ✅ (next-chat.spec.ts; next-chat-parity.spec.ts: portrait, landscape, small and long-named pictures fitted, centered and never enlarged at three window sizes; Escape, the picture, the backdrop and the button close it; Tab stays inside) |
| FILE-5 | Video: poster frame and player. Audio: player. Anything else: one line and a download. | `Attachments.tsx` | Same, except audio gets Linger's own player from the kit (#247), the same on Linux and Windows, with a volume slider whose level is kept on this computer; WebKitGTK's own had none. Neither video nor audio loads anything until it's played (#381) | F | ✅ (next-chat-parity.spec.ts, "a shared audio file (#247)"; core/audioPlayer.test.ts); the player still wants a look in the Linux app and on Windows |
| FILE-6 | Downloads go to the system browser and say so. A failed handoff offers a retry and a selectable URL, and never claims the file was saved. | `media/DownloadFile.tsx`, SPEC §4.10 | Same, with a Copy button beside the address, and on an iPhone no browser: the app fetches the file and opens the share sheet with it (#703, `core/download.ts`, `src-tauri/src/phone_save.rs`) | F + D | ✅ hands off to the browser, says so without claiming it's saved, and a failed handoff offers Try again; the address is there to copy either way, and Copy copies it (next-chat.spec.ts). On an iPhone the card and Media ask the shell instead, busy until the sheet shows, and one it couldn't get offers Try again and the address; Android still goes to the browser (next-phone.spec.ts, core/download.test.ts) |
| FILE-7 | Local media paths resolve against the server that supplied them, never the webview (T-920). | `Attachments.tsx`, `lib/url.ts` | Same | U + D | ✅ built, in daily use |
| FILE-8 | Link cards: one line with favicon, title and domain. Favicons arrive as `data:` URIs; the client never contacts a linked site. Fetched in batches per server. A YouTube video's title comes from YouTube's oEmbed answer, because its page is too big to read (#300). | `media/LinkCards.tsx`, `lib/previews.ts`, `POST /links/preview` | Same | C + F | ✅ (next-chat.spec.ts, words.test.ts; YouTube in `links.rs` and `repo/links.rs` unit tests, and a by-hand live check) |
| FILE-9 | On a phone, files shared from another app's share sheet arrive in a conversation's message box of your choosing, unsent. Only files; nothing about the app that shared them is read or sent (#785, SPEC §4.15). | none | Phone app only | U + F | ✅ built (core/shareInbox.test.ts, `src-tauri/src/shared.rs` and `deep_link.rs` unit tests) |

## MEDIA — the media collection

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| MEDIA-1 | A grid of everything shared: images, video, audio, links, files, pinned. | `media/MediaPanel.tsx`, SPEC §4.4 | Media at the bottom of the list; where it opens is **decision 15** | F | ✅ in the Media window (next-media.spec.ts, next-tool-window.spec.ts) |
| MEDIA-2 | Filter by person, type and date range. | `MediaPanel.tsx`, `GET /media` | Same | F + D | ✅ in the Media window (next-media.spec.ts, next-tool-window.spec.ts) |
| MEDIA-3 | Anyone can star an item; starred items sort first and never expire. A star confirms only after the server accepts it. | `MediaPanel.tsx`, `PUT/DELETE /media/:id/star` | Same | F | ✅ in the Media window (next-media.spec.ts, next-tool-window.spec.ts) |
| MEDIA-4 | Every item links back to its message and moment. | `MediaPanel.tsx` → CONV-17 | Same; opens the room's tab at the message | F | ✅ in the Media window (next-media.spec.ts, next-tool-window.spec.ts) |
| MEDIA-5 | DM files are visible only to the DM's members. | server `visible_rooms`, SPEC §4.13 | Same (server-enforced) | C (server tests) + F | ✅ in the Media window (next-media.spec.ts, next-tool-window.spec.ts) The server part holds already. |
| MEDIA-6 | Loading, empty and "nothing matches these filters" states. | `MediaPanel.tsx` | Same | F | ✅ in the Media window (next-media.spec.ts, next-tool-window.spec.ts) |

## SRCH — search

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| SRCH-1 | A search destination, opened from the list or with Ctrl/Cmd+K, which focuses the box (pressing it again re-focuses rather than closing). Works from the composer too. | `search/SearchPanel.tsx`, `App.tsx`, SPEC §4.12 | Search at the bottom of the list; where it opens is **decision 15** | F | ✅ in the Search window (next-search.spec.ts, next-tool-window.spec.ts) |
| SRCH-2 | Whole words, all terms, "quoted phrases". No operators, wildcards, history or suggestions. Newest first. 200-character cap. Debounced. | `search.ts`, PROTOCOL §6 | Same | U (exists) + F | ✅ in the Search window (next-search.spec.ts, next-tool-window.spec.ts) |
| SRCH-3 | Filter by room and by person, combined. DMs are named like everywhere else, never by id (#74). | `SearchPanel.tsx`, `dm.ts` | Same | F | ✅ in the Search window (next-search.spec.ts, next-tool-window.spec.ts) |
| SRCH-4 | A hit is one line: who, where, when, and the matched words marked. A filename-only hit says which file. Screen readers get one line. | `search.ts` `snippetText` | Same | U + F | ✅ in the Search window (next-search.spec.ts, next-tool-window.spec.ts) |
| SRCH-5 | Clicking a hit opens that room at that message (CONV-17). | `SearchPanel.tsx` | Same | F | ✅ in the Search window (next-search.spec.ts, next-tool-window.spec.ts) |

## DM — direct and group messages

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| DM-1 | Create-or-find: the same set of people always gets the same DM. Two to eight people, you included. Or only you: your DM with yourself (#1129, SPEC §4.13), opened from your own row in People. | `App.tsx` `openDm`, `POST /dms` | New-message picker (NEW-2); the person card's Message button | F | ✅ (newDm.test.ts, next-list.spec.ts) |
| DM-2 | A DM is named by the others in it, differently for each viewer. A removed member leaves a gap, not "unknown". | `lib/dm.ts` | Same | C (dm tests) | ✅ (lib/dm.test.ts, list.test.ts) |
| DM-3 | A new DM appears in the other people's lists without them doing anything (`room.create` to members only). | `lib/gateway.ts` | Same | C + F | ✅ (lib/gateway.test.ts, list.test.ts) |
| DM-4 | Presence never leaks a DM: outsiders see you as around, not in a room. **Outsiders currently see "in a room" (T-921).** | server fan-out, SPEC §4.13 | **Decision 21** | F | ✅ a DM reads as "around" to everybody, its own people included, and says no enter, leave or occupancy (dms.rs "being_in_a_dm_reads_as_around_to_everybody", list.test.ts; decision 21, T-921) |
| DM-5 | Voice in a DM is as private as the DM. | server fan-out | Same | C (server) | ✅ (server tests) |

## PPL — people, presence and status

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| PPL-1 | Everyone on the server is listed with a presence marker, their styled name and their status or away message. Nothing is counted. | `roster/RosterPanel.tsx`, `roster.ts` | A People section, not grouped by room: here, then Away, then Offline (folded) | U + G | ✅ (list.test.ts, next-list.spec.ts) |
| PPL-2 | Presence states: in a room, around, idle (no input for 10 minutes), away (chosen, with a message), offline. | `lib/presence.ts`, SPEC §4.3 | One marker per state, in their color: a dot; the dot at half strength for idle; a moon at half strength for away; a hollow dot for offline (#301). The words are in the row, the tooltip and the screen-reader label. The name of somebody idle, away or offline is a dim grey in the list, with none of their colors or effects, until they're around or in a room again (#274, #301). | U (exists) + G | ✅ (presence.test.ts, next-list.spec.ts, kit.spec.ts; the dim name in next-offline-names.spec.ts and contrast.test.ts) |
| PPL-3 | Focusing the app on a room puts you in it. Backgrounding the app, or 90 seconds idle, takes you out. `room.focus`/`idle`/`away` are sent per server. | `lib/watchPresence.ts` | The showing tab beside the list while it's unfolded, or the focused conversation window (#337) | U + F | ✅ (report.test.ts, showing.test.ts, share.test.ts) |
| PPL-4 | "Last here …" for offline people; "away 20m" counts from the server's `away_since`. | `roster.ts` | A faint note on the row | U | 🟡 "last here" done (list.test.ts); no "away 20m" |
| PPL-5 | Clicking or right-clicking a name opens a person card: status in their own styling, reading/listening/working, where they are, Message and Knock. Escape or an outside click closes it and returns focus. | `RosterPanel.tsx`, `status/PersonName.tsx`, `StatusCard.tsx` | **Changed (#351):** clicking a person in the list opens them beside it, their card as the DM's header over your conversation; the card on its own opens from their row's card button, a name in a conversation or the voice bar, with Message and Knock. Your own name on the top card opens your own card, as friends see it: "This is how friends see you", and Edit profile (Settings → Profile) in place of Message and Knock (#271). The fields are the ones each person labelled, in their order, and a web address in one is a link that opens in the browser (#270) | F + G | ✅ (next-list.spec.ts; your own card in list.test.ts and next-list.spec.ts, with Settings asked for in next-list-window.spec.ts; the fields and their links in statusLinks.test.ts and next-list.spec.ts) |
| PPL-6 | A name in the stream opens the same card, drawn in a portal so the virtualized list can't clip it. | `status/PersonName.tsx` | Same | F | ✅ the name heading a run of messages opens the same card beside it, drawn outside the scrolling list; Message opens the DM, Knock knocks; your own name opens your own card, with Edit profile (#271) (next-chat-window.spec.ts) |
| PPL-7 | Status editor: one line (240), reading/listening/working (80 each), and an away message. No picture (#269). Local preview before save, and the draft survives layout changes. | `status/StatusEditor.tsx`, `status.ts` | Your card's status field plus Settings → Profile. Three fields instead of the fixed three, each a label (a suggestion, or "Your own…", 24) and a value (80) (#270). The previous client keeps its three boxes, and its saves leave the fields it doesn't show alone | U (exists) + F | ✅ (you.test.ts, core/status.test.ts, lib/status.test.ts, next-list.spec.ts, next-settings.spec.ts; the server's side in crates/linger-server/tests/status_fields.rs) |
| PPL-8 | Save order: `PATCH /me` first, then going away on the wire (leave the room, then say away). | `StatusEditor.tsx` | Same | C + U | 🟡 away goes through the list (share.test.ts); the save order is untested |
| PPL-9 | Typing an away message makes you away; clearing it makes you back. | `StatusEditor.tsx` | An AIM-style editor with saved presets. Away everywhere with a checkbox per server: **decision 14**. | F | ✅ (next-servers.spec.ts, next-list.spec.ts); decision 14: kept as built |
| PPL-10 | A status image uploads when it's picked; an abandoned one is cleaned up. | `StatusEditor.tsx` | Status pictures are gone, from both clients and the server (#269, `docs/decisions.md`). Profile offers none, and a save sends none | F | — dropped (#269); nothing offers one (next-settings.spec.ts, delight.spec.ts) |

## NAME — how names look

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| NAME-1 | Your name's face (12 bundled), weight (400/500/700), italic, one palette color or a 92° gradient of two, and an effect (none/shimmer/glow), with a live preview through the stream's own code. | `settings/StylePicker.tsx`, `lib/nameStyle.ts`, `lib/names.ts` | Settings → Profile "Make yourself at home" | C + F | ✅ (next-settings.spec.ts) |
| NAME-2 | Colors are palette keys, validated by the server. No hex anywhere. An unknown key falls back to something drawable. | `lib/palette.ts`, `generated/palette.generated.css`, AGENTS rules 8 and 12 | Same | C + U (discipline) | ✅ (discipline.test.ts, contrast.test.ts) |
| NAME-3 | Your message font: one of the four sans faces. Other saved choices draw in the default body face. | SPEC §4.5 | Same | F | ✅ chosen in Profile, and each message draws in its sender's face; a name-only face draws in the body face (next-chat-window.spec.ts) |
| NAME-4 | "Use plain names and message fonts" flattens every name and message font on your screen, with one attribute on `<html>`. | `lib/normalize.ts`, `styles/names.css` | Same, in every window at once | F | ✅ (appearance.test.ts, next-settings-window.spec.ts) |
| NAME-5 | Shimmer and glow stop under reduced motion. | `names.css` | Same | F | ✅ shimmer and glow both stop, and the name keeps its colors (next-motion.spec.ts) |
| NAME-6 | Every palette color passes 4.5:1 on every surface it's drawn on. | `linger-core` palette test | New surfaces added to the test | U (`contrast.test.ts`) | ✅ (contrast.test.ts, with a person's card washed in any color; next-name-paint.spec.ts checks the card's name against what is actually behind it) |

## KNOCK

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| KNOCK-1 | Knock someone from their card. The sender sees "knocked" for 3 seconds (acknowledging the request, not delivery), and past the limit says when they can knock again: "Three knocks this hour. You can knock again in 20 minutes." (#268; minutes round up, then "in a minute", "in an hour", or "later" when the server gives no time). Feedback never carries to a different person or server. | `RosterPanel.tsx` `KnockButton`, SPEC §4.9 | The person card, row hover, and a one-to-one DM's header (the person's card itself beside the list, #351, where a refused knock's reason takes their status's place, whole). The row wiggles. Offline people can't be knocked, and Knock says so: "Can't knock while Jen is offline." on the card, in the row button's tooltip and the DM header's, until they're back (#288). A refused knock in a DM's header says why in place of their status for a few seconds, and never says "Knocked" (#288). | F + U | ✅ from the card or the row's hover buttons; the row shakes once (not under reduced motion), rests three seconds, and a refused knock from the row opens the card saying why; the limit's two sentences each keep a line of their own in the 340-wide card, at 100% and 200% (next-list.spec.ts; the words in lib/knock.test.ts), and the server's wait reaches the card (next-chat-window.spec.ts); offline people can't be knocked, and the card, the row and the DM header say why, reachable by keyboard, and give Knock back when they come online (next-list.spec.ts, next-list-window.spec.ts, next-chat-window.spec.ts; the words in core/knock.test.ts); a refused knock in a DM's header (next-chat-window.spec.ts); a refused knock in the card header beside the list (next-side.spec.ts) |
| KNOCK-2 | A received knock is a card that says who, disappears after 8 seconds, has no buttons, takes no focus, uses `aria-live="polite"` and leaves nothing behind. It comes from every signed-in server, with the server named when there's more than one. | `knock/KnockCards.tsx` | Same, and the whole list rocks side to side, as the prototype's window did (#211) | F | ✅ (next-knocks.spec.ts, next-list-window.spec.ts: the card; the rock, restarted by a second knock and still under reduced motion) |
| KNOCK-3 | The knock sound follows mute, quiet hours and the knocks switch. | `lib/sound.ts` | Same; a quiet server still lets knocks through (design) | U | ✅ (lib/sound.test.ts, next-list-window.spec.ts) |

## NOTE — desktop notifications

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| NOTE-1 | Only two things notify: a message that names you (by username), or one from a person you asked to hear from. There's no `@everyone`. | `lib/notify-rules.ts` | Also every DM, with DM alerts on (#291): a banner titled by who wrote it, and the taskbar pointing at Linger. The previous client is unchanged | U (exists) | ✅ (lib/notify-rules.test.ts, lib/notify.test.ts) |
| NOTE-2 | "Always notify me when [person] posts": everywhere, or in chosen rooms. | `notify/NotifyRules.tsx`, `GET/PUT/DELETE /me/notify-rules` | Settings → Notifications | F | ✅ (next-settings.spec.ts, next-settings-window.spec.ts) |
| NOTE-3 | Nothing notifies about the room you're looking at. | `notify.ts` | The focused window's visible tab | U | ✅ (share.test.ts, lib/notify.test.ts) |
| NOTE-4 | Messages are batched per server and room. A resume's replay makes one notification, and it never says how many. | `notify.ts` | Same, **owner only** | U + C | ✅ (lib/notify.test.ts, core/quietViewers.test.ts) |
| NOTE-5 | Banners are silent at the OS level, and the app's own chime plays instead. | `src-tauri/src/notifications.rs` | Same | D | ✅ unchanged, in daily use |
| NOTE-6 | Permission is asked once; a refusal is final and silent. | `notify.ts` | Same | U | ✅ (lib/notifyPermission.test.ts) |
| NOTE-7 | What clicking a banner does. | today: the OS default | **Decision 20** | F/D | ✅ a banner opens its conversation at the message (decision 20): the target it carries (`lib/notify.test.ts`), what counts as a click and the Linux `default` action (`notifications.rs` tests), the list window opening it for a signed-in server only (`next-list-window`). Windows only reports the click while the banner is on screen |
| NOTE-8 | A banner shows a message's words as typed, never as markup: `<b>` in a message stays `<b>`, on every desktop (#489). | today: Linux daemons that read markup (mako, dunst, KDE, Omarchy's shell) styled it | Same | D | ✅ the body is escaped for a Linux daemon that says it reads markup and left alone for one that doesn't; the title is never escaped, since every daemon shows it as plain text; Windows' toast library escapes on its own (`notifications.rs` tests) |

## SND — sounds

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| SND-1 | Chime categories: voice, mic/deafen controls, DMs, room messages and knocks. Room messages are off by default; the others on. | `lib/sound.ts` | Same | U (exists) | ✅ (settings.test.ts, lib/sound.test.ts) |
| SND-2 | Mute all, and quiet hours from and until in half-hour steps (off by default; 22:00–08:00 until moved). | `sound.ts`, Settings | Same | U + F | ✅ (lib/sound.test.ts, settings.test.ts, next-settings.spec.ts) |
| SND-3 | Quiet hours silence DMs, rooms and knocks only; voice and mic/deafen cues still play (#186). | `sound.ts` `QUIET_HOURS_SILENCE` | Same; a per-server Quiet adds to it | U | ✅ (lib/sound.test.ts, lib/notify.test.ts) |
| SND-4 | Play previews ignore every gate. | Settings | Same | F | ✅ (next-settings.spec.ts) |
| SND-5 | No sound from startup snapshots, replays, your own messages, a room you're reading, edits or history loads. One chime per burst (a 1.2 s cooldown for messages). | `sound.ts`, `lib/sound-events.ts` | Same, **owner only** (architecture) | U | ✅ (lib/notify.test.ts, core/quietViewers.test.ts) |
| SND-6 | Chimes are synthesized from one score with 50 ms of silence first, so the attack isn't lost (#94, #95). Both knock taps play. | `lib/chimes.ts`, `sound.ts` | Same | C + D (packaged audio check) | ✅ shared, in daily use |
| SND-7 | The page's audio is open only around a sound and closed 10 s after the last one (#531). In the app it opens, with no click, only for a sound the shell couldn't play; outside the app the first pointer or key in the window opens it, as browsers require. | `main.tsx` `unlockAudioOnGesture`, `lib/sound.ts` | Same, in the owner window | U + D | ✅ built in every window (lib/sound-sleep.test.ts; the packaged audio check plays a cue after the context has closed) |
| SND-8 | One sound volume for every chime, knock, door chime and voice cue: 100% by default, from silent to 400% (#234). One gain after the whole score, so the balance between cues stays as designed; 400% is where the loudest chime still peaks well clear of clipping; the knock, twice as loud since #252, stops at 240% (about 0.77 of full scale). Letting go of the slider plays one DM chime at the new level. At 0% nothing plays, previews included. Mute and quiet hours are unchanged. | new | Settings → Sound & Voice, kept as `linger.sound.volume`; the list window reads it for every sound | U + F + M | ✅ built (lib/sound-player.test.ts; chime-onset.spec.ts renders every cue at 150% and 400%; next-settings.spec.ts, next-settings-window.spec.ts; kit.spec.ts "a slider says once when it's let go of") |
| SND-9 | Linger's own sounds come out of the Speakers picked in Settings, not the system default: in a call mixed into the call's output (and still heard when deafened), otherwise on a speaker opened for them; a change applies from the next sound (#250). Web Audio is the fallback. | `lib/sound.ts`, `sound_play`, `src-tauri/src/sounds.rs` | Same | U + D | ✅ (sound-shell.test.ts, sounds.rs, device.rs, tests/voice.rs; a silent real-device run on Linux) |
| SND-10 | Somebody starting to watch your screen (#735): a cue only the person sharing hears, at most once a minute for each person, never for a reconnect, a replay or the list a share starts with. While sharing, a voice join waits 2 s, so a Watch from outside voice rings this alone. Its own switch, on by default; quiet hours leave it alone. | new | Settings → Sound & Voice; the list window plays it, wherever the share runs | U + F | ✅ built (lib/sound-events.test.ts, lib/sound-player.test.ts, lib/gateway.voice.test.ts, next-list-window.spec.ts, next-settings.spec.ts, chime-onset.spec.ts) |
| SND-11 | A screen share starting or stopping in your voice (#746): two soft chords stepping up for everybody in that voice when it starts, the same stepping down when it stops, the person sharing too, every time theirs really starts or ends. For somebody else's share each sounds at most once a minute for each person, as voice arrivals and leavings do; never for a share already going when you join or connect, a replay, or somebody leaving voice. Its own switch, on by default; quiet hours leave it alone. | new | Settings → Sound & Voice; the list window plays them | U + F | ✅ built (lib/sound-events.test.ts, lib/sound-player.test.ts, next-list-window.spec.ts, next-settings.spec.ts, chime-onset.spec.ts) |

## VOICE

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| VOICE-1 | See who's in voice in a room before joining (#119). | `lib/gateway.ts` `ready.voice`, `voice.state` | Dots and bars on the room row, and the room's strip | C + F | ✅ (list.test.ts, chat/voice.test.ts, next-chat.spec.ts) |
| VOICE-2 | Join voice in the room you're in. You're in voice in one room at a time, across every server; joining elsewhere moves you. | `lib/gateway.ts` `joinVoice` | Join, "Move voice here" and "Talk here instead" are distinct labels | C + F | ✅ (chat/voice.test.ts, share.test.ts, next-chat.spec.ts, next-chat-window.spec.ts) |
| VOICE-3 | Voice survives reading another room, a destination or Settings. Only Leave, moving, quitting or losing the network ends it. | `voice/VoiceAway.tsx`, SPEC §5.6 | It also survives closing the room's tab or window; the voice bar lives in the list | F (tabs and windows) + D | ✅ closing the tab or window leaves voice alone (next-chat-parity.spec.ts); the rest is the list's |
| VOICE-4 | Mute and deafen: deafen also mutes; undeafen restores the earlier mic choice. Changes are queued so a quick click or push-to-talk edge never announces a mute that wasn't applied. | `lib/gateway.ts` `changeVoiceControls` | Same | C | ✅ (lib/gateway.voice.test.ts, next-list.spec.ts) |
| VOICE-5 | Who's talking is shown without moving anything. | `voice/VoiceBar.tsx` (turned-over block, #138) | **Decision 7** | G (no geometry change) | ✅ kept as built: the lit chip and moving bars (decision 7); somebody talking and you talking move no chip and no row (next-list-window.spec.ts). A mute glyph widens its own chip; the rows stay put |
| VOICE-6 | Shared mute/deafen state: the control's own glyph beside the name, with the word for screen readers. An older client or server "does not share voice controls". | `VoiceBar.tsx` | Same | F | ✅ as the control's glyph beside each name in the voice bar and the conversation's strip, the word for screen readers, and "mic state unknown" when a client or server doesn't share it (next-list.spec.ts, next-chat-window.spec.ts, voice.test.ts) |
| VOICE-7 | Per-peer connection trouble: "connecting…" and "can't reach", one phrase centered on its person (#124). | `VoiceBar.tsx` | Same | G | ✅ "connecting…" and "can't reach" beside the person in the voice bar (next-list.spec.ts, voice.test.ts) |
| VOICE-8 | Push-to-talk: off by default, and opens the mic only while the key is held. It releases on a view change or lost focus, and works while Settings is open. The closed mic isn't a mute: nobody sees one, and Mute still works on top (#232). Turning it on or off, or picking the key, applies to the call you're in (#231). | `lib/voice.ts`, `VoiceControls.tsx` | Key choice: **decision 6** | U + F | ✅ (share.test.ts, gateway.voice.test.ts, next-list.spec.ts, next-list-window.spec.ts, next-chat-window.spec.ts, next-settings-window.spec.ts, src-tauri tests/voice.rs); a window losing focus lets go of the key, in the list and in a chat window (next-list-window.spec.ts, next-chat-window.spec.ts); the talk key is picked in Settings, Right Ctrl by default (talkKey.test.ts, next-settings.spec.ts, next-chat-window.spec.ts; decision 6); it works with another app in front on Windows, through the desktop's global shortcuts on Linux, and on a Mac once Input Monitoring allows it, Settings saying where to turn it on (#1061: next-settings.spec.ts, next-settings-window.spec.ts, src-tauri talk_key tests), a press heard twice counting once, a window losing focus letting go of only its own press (#500: talkHold.test.ts, share.test.ts, next-list-window.spec.ts, next-chat-window.spec.ts, next-settings.spec.ts, src-tauri talk_key tests) |
| VOICE-9 | Microphone and speakers chosen per computer, with the system default first. A missing remembered device is shown, marked, and falls back to the default. A change applies to the call you're in, without leaving (#249). A picked microphone that is present but won't open also falls back, and the voice bar says so with the reason until it's over (#398). | Settings → Sound & Voice, `voice_devices`, `voice_choose_devices` | Same | F + D | ✅ Settings part done (next-settings.spec.ts); switching in a call (share.test.ts, src-tauri device.rs and tests/voice.rs). Voice through the server's switch is gone with the mesh (#306) |
| VOICE-10 | Per-person volume from 0% to 200%, remembered per server and person, shared by that person's sessions; never sent anywhere. | `lib/voice.ts`, `VoiceBar.tsx` | The voice bar's chips (decision 8) | U + F | ✅ (core/voice.test.ts; next-list-window.spec.ts "a voice chip opens that person's volume"; kit.spec.ts slider) |
| VOICE-11 | Devices that change mid-call recover within a second or two (hotplug, default change, sample rate). | `src-tauri/src/voice/device.rs` (T-1405) | Same | C + M | ✅ unchanged Rust, in daily use |
| VOICE-12 | The relay (TURN) password is fetched fresh at each join. With no relay, a join still works on one network. | `lib/gateway.ts`, `GET /voice/ice` | Same | C | ✅ (lib/gateway.voice.test.ts, share.test.ts) |
| VOICE-13 | A full voice room (60 people through the server, #197; 25 until 0.4.9, 8 on the mesh) refuses a join and says so in words. | server `MAX_VOICE_PEERS` | Words, never a number ("room for one more") | F | 🟡 "room for one more" (servers.test.ts); a refused join isn't shown. A server with no voice says so instead of offering a way in (next-chat.spec.ts, next-chat-window.spec.ts, #306) |
| VOICE-14 | The voice controls stay reachable wherever you are. | `VoiceAway.tsx` | The voice bar in the list; with the list hidden, the tray menu (decision 5); and in the room you're in voice in, its voice line, beside the list or in its own window. In both, Mute, Deafen and Leave are symbols, named for the tooltip and screen readers (#216, #230), and Mute shows with push-to-talk too (#232) | F | ✅ (next-list-window.spec.ts "the tray menu's Mute and Leave follow voice"; next-list.spec.ts: the voice bar's three are symbols with no words showing, with push-to-talk too; next-chat-window.spec.ts: the strip's Mute, Deafen and Leave act through the list window, and their sound plays in the chat window once the change is made (#241), Mute with push-to-talk too (#232), none in other rooms); their tooltips show whole, inside the window and on top, in the list's bar and the chat window's strip, in a short window too (next-list.spec.ts, next-chat.spec.ts, #140) |
| VOICE-15 | Join, leave, move and peer cues follow the voice and controls switches, not quiet hours. | `sound.ts`, `sound-events.ts` | Same | U | ✅ (lib/sound.test.ts) |
| VOICE-16 | Voice audio never passes through the webview; the Rust engine owns devices, Opus and peers. Frames go to it from **one** window. | `src-tauri/src/voice/`, `voice_frame` | The owner forwards frames (architecture) | U + D | ✅ the list forwards frames, in daily use |
| VOICE-17 | Join and leave draw the final layout from the first frame: no half-built bar, and the conversation doesn't blink (#141, #142). | `VoiceBar.tsx`, `lib/resize.ts` | Same | F (frame-by-frame) | 🟡 the strip keeps its height (next-chat.spec.ts); no frame-by-frame test |
| VOICE-18 | A start that fails says why in words, in the room's strip, with the fix for a known cause (Windows' microphone privacy switch); devices in any plain sample format open (#261). A system default that won't open says to pick yours in Settings, and a device picked by name that won't open says only that (#273). | `lib/gateway.ts` `joinVoice`, `voice/device.rs` | The strip's words, on its one line; the whole reason in the tooltip, and a click opens it in a card that stays, with Copy (#399). Picking a device is a **Pick yours in Settings** button that opens Settings on Sound & Voice and is never cut off; on a narrow window the words give way first (#273) | U + F | ✅ (lib/voice.test.ts, gateway.voice.test.ts, next-chat.spec.ts, next-chat-window.spec.ts, device.rs) |

## LOOK — appearance and reading comfort

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| LOOK-1 | Interface scale from 100% to 200%, applied before first paint, including sign-in. Text and controls grow together. Stays on this computer. | `lib/interface.ts`, Settings → Appearance | Every window, with a preview. Minimum sizes: **decision 19**. | G (every scale) + F | 🟡 every window (appearance.test.ts, next-settings-window.spec.ts); sizes kept as built (decision 19); no geometry at every scale yet |
| LOOK-2 | Evening warmth after local "sunset", worked out from the clock (no location asked). It can be turned off, and re-checked every couple of minutes. | `lib/theme.ts` | Same | U (exists) | ⬜ hidden until the colors have an evening version |
| LOOK-3 | Color theme: dark, light, or follow the system. | `lib/theme.ts`, `AppearanceSettings.tsx` | Dark only: **decision 2** | F | ✅ dark only (decision 2) |
| LOOK-4 | Reduced motion removes movement but keeps state and confirmation. | SPEC §5.6 | Same, including the prototype's wiggle, sound bars and pop-outs | F | ✅ every repeating animation repeats `--loop` times at `--motion` speed, both off for reduced motion, and what the movement said stays (next-motion.spec.ts; the design-rule test keeps new loops to it) |
| LOOK-5 | Bundled fonts only; no remote font URLs. | `src/fonts/`, CSP | Same | U (discipline) | 🟡 bundled fonts only; no check |
| LOOK-6 | Settings headings and navigation labels in title case (#90). | SPEC §5.6 | Same | U (copy test) | ✅ (settings.test.ts) |
| LOOK-7 | Preferences carry over. Today's saved choices live in `localStorage` under `linger.*` keys (scale, theme, warmth, normalize, sound, voice devices, push-to-talk, volumes). The new client reads the same keys, so switching loses nothing. | `lib/*.ts` | Same keys (same origin) | U | ✅ (appearance.test.ts, next-settings-window.spec.ts) |

## SET — settings coverage

Settings is its own window in the design (Profile, Appearance, Windows, Sound &
Voice, Notifications, Account & App, Servers, Hosting). Every item in the
PPL, NAME, LOOK, SND, VOICE, NOTE, UPD, EXP and HOST tables must be reachable
there or where the design puts it.

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| SET-1 | Who you are: change your display name (1–32 characters, nothing invisible or direction-flipping, at most two accents on a letter: PROTOCOL §2, #296; nothing that looks like somebody else's name, said on the field: #574); the username is shown and can't be changed. | Settings → Profile, `PATCH /me` | Same | F | ✅ (next-settings.spec.ts, next-settings-window.spec.ts) |
| SET-2 | Change your password (current, and the new one twice, 8 minimum; #1014). Every password box has the eye. | Settings → Account & App, `PATCH /me/password` | Same | F | ✅ (next-settings.spec.ts, next-settings-window.spec.ts) |
| SET-3 | Settings opens from a gear (today: beside your name). Escape closes panels and returns focus. | `App.tsx` | Its own window, from the list's gear. New: Ctrl+, opens it too. | F | ✅ (next-list-window.spec.ts, next-settings-window.spec.ts) |
| SET-4 | Every section's copy is short and states effects (for example "Use plain names and message fonts"). | `settings/copy.ts` | Same | U | ✅ (settings.test.ts) |
| SET-5 | Start Linger when you sign in to the computer (#228). Off on a new install; the switch shows what the computer has (Windows' per-user Run key, a Linux autostart entry), says a refusal in words, and says when the desktop won't start it by itself. Not offered on macOS. | new | Settings → Account & App → This Computer (`src-tauri/src/autostart.rs`) | U + F + M | ✅ built (autostart.rs and desktop_entry.rs tests, core/autostart.test.ts, next-settings-window.spec.ts, next-settings.spec.ts) |
| SET-6 | The privacy page and where to report a problem (#779), which App Review wants inside the app (Apple's guidelines 5.1.1(i) and 1.2). Each opens in the browser, never in the app's window. | new | Settings → Account & App → This Computer, or This Phone | F | ✅ (next-settings.spec.ts, next-phone.spec.ts) |
| SET-7 | Signing in elsewhere with a password (#1059): the server's address, as the sign-in box takes it (the host and port, or the whole origin for one on this computer over `http://`), and your username, with Copy address, so somebody whose invite is long gone can add Linger on another computer or a phone. A home network address says it works only on the same Wi-Fi, and this device's own address that no other device can use it. Nothing is asked of the server. | new | Settings → Account & App → Add Another Device, for the server picked; with several, each card in Settings → Servers, and on a server not reached yet (#1040) Copy address with the note on where its address works, and a refused copy gives the address to select | U + F | ✅ (link.test.ts, next-settings.spec.ts, next-settings-window.spec.ts, next-phone.spec.ts) |
| SET-8 | Where you're signed in (#1085): this device first, then each of the others by kind, with when it was last used and when it signed in, and Sign out, which ends that one alone and at once. Two of one kind are told apart by their dates, to the minute when the dates read the same; a kind this app doesn't know, or that was never said, is "Another device". Asked for each time the section is shown, and again after a password change. A server from before it needs an update, and the block says so. | new | Settings → Account & App → Where You're Signed In, for the server picked | U + F | ✅ (signIns.test.ts, device.test.ts, next-settings.spec.ts, next-settings-window.spec.ts, next-phone.spec.ts) |
| SET-9 | Adding another device (#1086), from the one that's signed in: a code made on a press, as a square for a camera and as a link to type, with Copy link and Stop; then the question, with the kind of device and the number both show, Let it in and Don't allow, neither with the focus, and neither to be pressed in the question's first moment. On the phone the question rises over the page, and Back puts it down unanswered. It asks what became of the code only while the block can be seen. Settings closed and opened again goes back to the code and its question, until it ends or its 15 minutes are up. A code that ran out, a server that can't be reached, one from before it and an address only this computer has each say so. The list window sends the answer, since it holds the sign-in. | new | Settings → Account & App → Add Another Device, for the server picked | U + F | ✅ (deviceLink.test.ts, share.test.ts, api.test.ts, next-add-device.spec.ts) |

## EXP — take everything with you

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| EXP-1 | Any member exports the server (public rooms and their own DMs) as a zip of Markdown and media. It polls with progress in words, and the finished file goes to the system browser. | `lib/export.ts`, `POST /export`, `GET /export/:job_id` | Settings → Account & App | C + F + D | ✅ built (next-settings.spec.ts) |
| EXP-2 | Once an hour: a second request says, in words, when you can ask again. | `export.ts` (`retry_after_ms`) | Same | U | ✅ (next-settings.spec.ts, lib/export.test.ts) |

## UPD — updates

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| UPD-1 | Checks at launch and when Settings opens. Nothing downloads until asked; every update is verified against the signing key. | `lib/updates.ts`, `src-tauri/src/updates.rs` | **Changed (#772): Linger updates itself.** Checked at launch and every 12 hours, **owner only**; a release a day old is downloaded in the background, verified, and verified again before it installs at the next start or after half an hour unused. Never in voice or while sharing | C + F | ✅ (next-list-window.spec.ts "#772", next-settings.spec.ts, Rust `updates` tests) |
| UPD-2 | States: ready (with version), current, unconfigured (a browser or dev build), failed (with reason), and managed (the system updates it). | `updates.ts` | Same | U | ✅ (lib/updates.test.ts, next-settings.spec.ts) |
| UPD-3 | Managed installs (the Arch package marker) say "updates with your system" and never try to replace themselves. | `src-tauri/src/packaging.rs`, `updates.ts` | Same | C + U | ✅ (lib/updates.test.ts, Rust tests) |
| UPD-4 | Release notes are a link to the release page, not printed in the app (#174). | Settings → Updates | Same | F | ✅ (next-settings.spec.ts) |
| UPD-5 | "Update ready" is a quiet hint that opens Settings, with no dialog and no restart. | `App.tsx` status bar | **Changed (#772):** a calm "is ready" line at the list's foot with Restart now; a lit "is out" for a copy that needs a password (with Update) or the system updates; "You're on …" once after; the tray's Restart to update Linger | F | ✅ (next-list-window.spec.ts "#772") |
| UPD-6 | Installing replaces the app; a failure says why. | `update_install` | `update_now` and `update_install_pending` (#772); a failure is said on the foot's line | D + M | ✅ built, in daily use |

## HOST — running the server

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| HOST-1 | Make a room: slug (the server's rules only), name (defaults to the slug) and topic. | `host/HostPanel.tsx`, `POST /rooms` | Settings → Hosting → Rooms, **name first** (#221): the slug fills itself in from the name until you type one, follows again once emptied, and stays empty with a line saying what it needs when the name has nothing it can use. The server still judges every slug. | U + F | ✅ (`roomSlugOf` and the form's rules in core/settings.test.ts; next-settings.spec.ts) |
| HOST-2 | Rename a room and change its topic. | `HostPanel.tsx`, `PATCH /rooms/:id` | Same | F | ✅ (next-settings.spec.ts) |
| HOST-3 | Reorder rooms (move up/down, keyboard accessible). | `HostPanel.tsx` | "Your rooms, in order" | F | ✅ (next-settings.spec.ts) |
| HOST-4 | Archive a room with a confirmation; archiving is the only delete. | `HostPanel.tsx`, `POST /rooms/:id/archive` | Same | F | ✅ (next-settings.spec.ts) |
| HOST-5 | Invites: good for (one person, five people, anyone), expires after (a day, a week, never); a list of links you've made; revoke. | `HostPanel.tsx`, `GET/POST/DELETE /invites` | Same | F | ✅ (next-settings.spec.ts, settings.test.ts) |
| HOST-6 | Members: a list, and "Remove from the server" (never kick or ban) with a confirmation that names the person and the loss. | `HostPanel.tsx`, `host/Removal.tsx`, `POST /users/:id/remove` | Settings → Hosting → People | F | ✅ (next-settings.spec.ts) |
| HOST-7 | Removed people: a list, and letting someone back in. | `HostPanel.tsx`, `GET /users/removed`, `POST /users/:id/restore` | Same | F | ✅ (next-settings.spec.ts) |
| HOST-8 | Rename the server. | `HostPanel.tsx`, `PATCH /server` | Settings → Hosting → Server | F | ✅ (next-settings.spec.ts) |
| HOST-9 | The server's accent: a palette key or none. | `HostPanel.tsx` | Same; its use in the design is **decision 18** | F | ✅ (next-settings.spec.ts); decision 18: the server's color for everybody |
| HOST-10 | Every host action is enforced by the server; the client only decides what's drawn. | server `FORBIDDEN` | Same | C (server tests) | ✅ (server tests) |
| HOST-11 | A locked-out host recovers with `linger-server reset-password` on the server (no email, no link). A member who forgot theirs gets a one-time sign-in link from the host, never a co-host (#581), and chooses a new password with it, typed twice (#1014). | `crates/linger-server/src/reset.rs`, `routes/sign_in_links.rs`, host guide | People → Sign-in Links (the host's only); Settings → Account says who made you one | U + B | ✅ (tests/sign_in_links.rs, next-settings.spec.ts, next-settings-window.spec.ts, next-signin.spec.ts) |
| HOST-12 | The release the server runs, and when a newer one is out, with how to update and what's new. Only the host sees it; the server says on `/health`, and the newest comes from the release feed, whoever installed the app (#314). | new | Settings → Hosting → Server, "Version" | U + F | ✅ (lib/updates.test.ts; next-settings.spec.ts and next-settings-window.spec.ts "the server's version") |
| HOST-13 | A co-host (#424, SPEC §4.16): the host makes somebody one, or stops it, from their card's ···; the card says "co-host"; a co-host gets Hosting and the reports, but not the server's version or sign-in links (#581), can't name co-hosts and can't act on the host. | new | A person's card, ···; Settings → Hosting | U + F + C | ✅ (lib/host.test.ts, core/safety.test.ts, gateway.test.ts; next-report-block.spec.ts "co-host"; server tests/cohost.rs) |

## MULTI — several servers

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| MULTI-1 | A separate account, connection, people and rooms per server. Host or member is decided per server. | `session.ts`, `App.tsx` | One list with a section per server | C + F | ✅ (next-list-window.spec.ts, next-servers.spec.ts) |
| MULTI-2 | Each server remembers which room you had open. | `App.tsx` `openRoomIds` | Tabs remember their conversations per server | F | ✅ (tabs.test.ts, next-chat-window.spec.ts) |
| MULTI-3 | Knocks and notifications from every server, keyed by server and room (two servers can both have `#garage`). | `KnockCards.tsx`, `notify.ts` | Same, with the server tag | U + F | ✅ (next-list-window.spec.ts, next-knocks.spec.ts, lib/notify.test.ts) |
| MULTI-4 | The order of servers is yours, and never reshuffles by activity. | `session.ts` | Move up and down in the server menu and Settings → Servers | F | ✅ the server menu and Settings → Servers, kept in step (next-list-window.spec.ts, next-settings-window.spec.ts) |
| MULTI-5 | A folded server shows its lights (dots) and a one-line summary, bold when something's new, with no numbers. A long server's header stays pinned. | new | Design | U (summary) + G | ✅ (servers.test.ts, next-servers.spec.ts) |
| MULTI-6 | Every conversation says where it's from: the server's stripe and tag. | new | Design; the color source is **decision 18** | G | ✅ (next-chat-window.spec.ts, kit.spec.ts) |
| MULTI-7 | Per-server Quiet (no chimes, no bold, no arrival cards; knocks still come through) and Own window. | new | Design | U + F | 🟡 Quiet done (next-list-window.spec.ts, servers.test.ts); Own window isn't built |
| MULTI-8 | "4:52 AM there" from the host's time zone. | new, needs a server field | **Decision 3** | U | — dropped for now (decision 3) |
| MULTI-9 | A different you on each server (name, styling, status); a friend on two servers appears twice, unlinked. Each you is changed in Settings, its server picked at the top of the sidebar or by the server menu's Edit your profile here; an open server's line says who you are there only when it's news (#719). | today, implicitly | Explicit in the design | U + F | ✅ (servers.test.ts, settings.test.ts, share.test.ts, next-servers.spec.ts, next-settings-window.spec.ts, next-list-window.spec.ts, next-phone.spec.ts) |

## WIN — windows and tabs (new)

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| WIN-1 | The buddy list is the app's main window and the owner (sign-in, connections, side effects). | today: one window | Design and architecture | U + D | ✅ role.test.ts, next-list-window.spec.ts |
| WIN-2 | Tabs by default everywhere (Hyprland too), beside the list in its own window (#337): opening a conversation unfolds the window and adds a tab, ◧ folds it back to the list and keeps them. A tab goes bold on something new, with no number. Tabs reorder by dragging; Ctrl+Tab and Ctrl+W work. | new | Design, changed 2026-09-30 (#337) | U (tab state machine, side.test.ts) + F + D | ✅ tabs.test.ts, side.test.ts, keys.test.ts, kit.spec.ts, next-side.spec.ts |
| WIN-3 | Pop a tab out into its own window, and "Back beside your list". "Each in its own window" is a setting, and switching moves what's open. | new | Design | F + D | ✅ share.test.ts, next-side.spec.ts, next-chat-window.spec.ts |
| WIN-4 | Linger draws its own title bar in every window, with a drag region and window controls; the OS still snaps, resizes and tiles. | `src-tauri/src/window.rs` (today: no GTK bar on Hyprland) | Design. Minimum sizes: **decision 19**. | D (Hyprland, GNOME, Windows 11) | ✅ built, sizes kept (decision 19), in daily use |
| WIN-5 | Window positions, open tabs and their order are remembered per server on this computer. | new | Architecture | U + D | ✅ tabs and the fold (next-side.spec.ts) and places (appearance.test.ts) kept |
| WIN-6 | Every window gets only the capabilities it needs: `capabilities/next.json` (the list), `next-chat.json` and `next-settings.json`. Only `main` can open windows, and only through fixed URL patterns. | `src-tauri/capabilities/` | Architecture | U (Rust) + D | ✅ a file per window, URLs checked (Rust tests in window.rs) |
| WIN-7 | Closing the list keeps Linger running in the tray, or quits. | new (no tray today) | Tray by default, quit in Settings (decisions 4 and 5); the first close ever says where Linger went (#400) | D + M | ✅ built (next-list-window.spec.ts "the list tells the desktop what closing it does" and "the first close to the tray says where Linger went", `tray.rs` tests) |
| WIN-8 | Knock cards, arrival cards and banners appear once, not once per window. | new | Architecture (owner only) | F | ✅ knocks, chimes and banners come only from the list (next-list-window.spec.ts, core/quietViewers.test.ts); arrival cards are the list window's own state, so they come from it alone (`next-list-window`) |
| WIN-9 | A viewer that opens after connecting catches up without gaps; its state always equals the owner's. | new | Architecture | U (property test) + F | ✅ (share.test.ts, lib/catchup.test.ts, next-chat-window.spec.ts) |

## NEW — other things the design adds

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| NEW-1 | The People section and person card replace the roster panel (PPL-1, PPL-5). | roster | Design | F | ✅ (list.test.ts, next-list.spec.ts) |
| NEW-2 | The picker for a group, from the + on Rooms (the new-message button on the DMs heading until #351): search, pick one to seven people, see "already have this DM" before confirming. Enter picks the first match and Backspace removes the last. | new | Design | U + F | ✅ (newDm.test.ts, next-list.spec.ts) |
| NEW-3 | An AIM-style away editor with saved presets: a bank of six, each with a × that takes it out for good (#708). | new | Design | F | ✅ (you.test.ts, next-list.spec.ts, next-servers.spec.ts, next-list-window.spec.ts, next-phone.spec.ts) |
| NEW-4 | Settings → Windows (tabs or windows; tray or quit). | new | Design | F | ✅ (next-settings-window.spec.ts) |
| NEW-5 | Arrival cards ("Callie came into #general"). | new | Design; behavior is **decision 13** | F | ✅ `core/arrivals.ts` (whose moves, spacing, quiet hours; unit), `ListWindow` + `KnockCards` (a card that goes by itself, none on connecting, none from a Quiet server, in quiet hours or turned off; `next-list-window`), the switch in Notifications (`next-settings-window`). The card is a `Notice`, `role="status"`, so it is announced politely and never takes focus |
| NEW-6 | Door sounds (an optional quiet chime on arrival, off by default). | new | Design; relation to entrance sounds is **decision 12** | U + F | ✅ the `door` cue in `lib/sound.ts` and `lib/chimes.ts` (off by default, held by quiet hours; `sound-player.test.ts`), once per 5 minutes per person (`core/arrivals.ts` `CHIME_EVERY_MS`), the row in Sound & Voice (`settings.test.ts`) |
| NEW-7 | The small title-bar logo mark: the porch door with the light on, also the tray icon. | `lib/PorchMark.tsx` (the porch picture) | Design | — | ✅ (`app/LogoMark.tsx`, `assets/logo/linger-door.svg`) |
| NEW-8 | Places and people (#351): one row per friend, the people you're talking to first, clicking a friend opens them beside the list as a preview tab the next one takes over until you type in it; hovering shows their whole status; the list marks what's showing beside it | new | Design | U + F | ✅ (tabs.test.ts "a person opened from the list is a preview"; list.test.ts; next-list.spec.ts "opens a room, a group DM and a person", "hovering shows their whole status"; next-side.spec.ts "a person opened from the list is a preview", "opens on their card", "the list marks what's showing") |

## KEY — keyboard

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| KEY-1 | Shortcuts today: Ctrl/Cmd+K search; Enter and Shift+Enter; Up to edit; Escape closes panels and previews and returns focus. New in the design: Ctrl+Tab and Ctrl+Shift+Tab, Ctrl+W, a jump-to-tab key (the prototype's Alt+1…9), and Ctrl+,. Push-to-talk shares Ctrl (**decision 6**). | `App.tsx`, `Stream.tsx` | Design | F | 🟡 tab keys, Ctrl+, and Ctrl+K in every window (keys.test.ts, next-chat-window, next-list-window and next-tool-window specs); the push-to-talk key is Right Ctrl, so the shortcuts' Left Ctrl never opens the microphone (decision 6). F fills the monitor with a screen you're watching (#360), never while typing and never when F is the push-to-talk key (keys.test.ts, next-screen spec) |
| KEY-2 | Everything reachable without a mouse: roving focus in lists and tabs, Enter to open, context panels reachable by keyboard (the voice seat, the person card). | `lib/ContextPanel.tsx`, `PanelResize.tsx` | Same | F | ✅ (kit.spec.ts, next-list.spec.ts, next-chat.spec.ts) |

## A11Y — accessibility

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| A11Y-1 | Panels opened with a pointer focus the panel itself (no ring, no tooltip). A keyboard open focuses the close button with its ring. Decided by the last real input, not `:focus-visible` (#96, #143). | `lib/ContextPanel.tsx` | Same, for every overlay in the kit | F (both engines) | ✅ the person card: a mouse open shows no ring and no tooltip, a keyboard open shows the ring (next-list.spec.ts). Drawn with `:focus-visible`, which gets this right in both engines' tests. Since #375 the ring also follows how the window was last used (`core/inputMode.ts`): WebKitGTK puts focus back as if from the keyboard when the window comes back, which lit the ring on whatever was last clicked (input-mode.spec.ts) |
| A11Y-2 | A restrained, visible keyboard focus ring. | SPEC §5.3, §5.6 | Kit rule | G | ✅ (kit.spec.ts) |
| A11Y-3 | Accessible names for every icon-only control, with tooltips on hover and focus that are never clipped (#140). | `lib/IconButton.tsx`, `lib/Tooltip.tsx` | Kit rule | F + G | 🟡 names tested (kit.spec.ts, next-chat.spec.ts); tooltip clipping isn't |
| A11Y-4 | States said in words for screen readers: new activity, presence, talking, muted, "knocked". Color and shape are never the only signal. | throughout | Kit rule | F | ✅ (next-list.spec.ts, next-knocks.spec.ts, next-chat.spec.ts) |
| A11Y-5 | Hit targets of at least 24px. | style guide | Kit rule | G | ✅ (kit.spec.ts) |
| A11Y-6 | Forced colors: speaking and selection use system colors. | `voice.css` | Kit rule | F (emulated) | ✅ presence, the selected row, the showing tab and section, a switch that's on and who's talking keep system colors (kit.spec.ts, emulated) |
| A11Y-7 | Enlarged text (200%) removes no content or function. | T-909 (Console review) | Same | G (every scale) | 🟡 scale works; nothing checked at 200% |

## DESK — desktop and packaging

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| DESK-1 | The page tells the shell it drew (`graphics_started` after two frames), so the GPU-path probe knows the launch survived (#169). **The new entry must do this too**, or a working launch looks like a crash and the next one turns the GPU path off. | `main.tsx`, `src-tauri/src/graphics.rs` | Same, from the owner window | D | ✅ built (`next/main.tsx`), in daily use |
| DESK-2 | Linux launch plumbing before GTK: native Wayland when available (dictation, #122); the GBM probe and per-WebKit-version memory (#114, #187); NVIDIA explicit sync off by default (#135); AppImage hang-up and menu entry. | `src-tauri/src/linux_startup.rs` | Same (Rust, unchanged) | C (Rust tests) + D | ✅ unchanged Rust, in daily use |
| DESK-3 | The Arch package marker: the system updates it, and the stale AppImage menu entry is removed. | `packaging.rs`, `linux_startup.rs` | Same | C | ✅ (Rust tests; unchanged) |
| DESK-4 | Windows upgrades keep existing shortcuts and create no duplicates (#108). | installer config, `windows-update-checks.md` | Same | D (Windows CI) | ✅ unchanged, in daily use |
| DESK-5 | The selected app icon everywhere (T-919, T-925). | `scripts/app-icons.mjs` | Same | U (`--check`) | ✅ (`app-icons.mjs --check`; unchanged) |
| DESK-6 | A CSP that requires HTTPS/WSS for remote servers and blocks remote scripts and fonts. A server needs a name, not a bare IP. | `tauri.conf.json` | Same, for every window | D | ✅ one CSP covers every window |
| DESK-7 | Chime playback works in every package (GStreamer plugins in the AppImage, .deb and .rpm; WebView2 on Windows). | `packaged-audio-checks.md` | Same | D (CI package checks) | ✅ unchanged, in daily use |
| DESK-8 | Dictation (Voxtype and `wtype`) types correctly into the composer on native Wayland. | `linux-input-checks.md` | Same | D + M | ✅ in daily use |

## PERF — performance

| ID | Capability | Today | Buddy list | Proof | Status |
|---|---|---|---|---|---|
| PERF-1 | Typing never runs ahead of the letters in real WebKitGTK (#127, #169). | `autoGrow.ts`, GBM | Budget in `system.md` | D (key-to-frame probe) | ✅ in daily use |
| PERF-2 | Scrolling a 10,000-message room holds steady frames. Only rows coming into view do work, and formatters are cached (#170). | `Stream.tsx`, `time.ts` | Budget in `system.md` | F (CPU-throttled) + D | 🟡 virtualized, and scrolling re-renders only the rows coming into view (next-chat.spec.ts, #170); no frame-rate test |
| PERF-3 | Memory stays flat as you scroll and switch rooms (#173). | `Stream.tsx`, `gateway.ts` | Also per extra window | F + D (recorded) | 🟡 far history is let go; not measured |
| PERF-4 | A new window draws within a few hundred milliseconds. | new | Architecture budget | D | 🟡 not measured |

## PRIV — privacy and product rules (must hold throughout)

| ID | Rule | Where it's enforced | Proof | Status |
|---|---|---|---|---|
| PRIV-1 | No counts or badges anywhere; new activity is weight only. | SPEC §4.2, AGENTS rule 3 | U (view models return no numbers) + F | ✅ (servers.test.ts, next-list.spec.ts, next-servers.spec.ts, next-chat.spec.ts) |
| PRIV-2 | Nothing about which apps or windows anyone has open, ever. | AGENTS rule 2 | U (discipline) | ✅ (next/privacy.test.ts); since the talk key works with another app in front (#500), the shell may see the one talk key and nothing else of the keyboard: `windows-sys` and `ashpd` only with their allowed features, no hook, raw input or whole-keyboard read, `GetAsyncKeyState` in one place, and on a Mac the one key's or button's state and whether Input Monitoring allows it, each declared once and asked in one place (#587, #1061; next/privacy.test.ts) |
| PRIV-3 | No telemetry, analytics or crash reporting. | AGENTS rule 4 | U (discipline: no network except the servers) | ✅ (next/privacy.test.ts) |
| PRIV-4 | No `@everyone` or `@here`. | AGENTS rule 5 | U | ✅ (settings.test.ts, lib/notify-rules.test.ts) |
| PRIV-5 | No avatars (Matt, 2026-09-25). | design | G / review | ✅ (review: no avatar in the kit) |
| PRIV-6 | Wire types come from `linger-core` through `ts-rs`; none are hand-written. | AGENTS rule 7 | CI drift check | ✅ (CI drift check) |
| PRIV-7 | No raw HTML from message bodies; no `dangerouslySetInnerHTML`. | `markdown.ts` | U (discipline) | ✅ (next/privacy.test.ts) |
| PRIV-8 | The client never fetches linked sites or remote images (previews are server-side). | `previews.ts` | U + D | ✅ (next-chat-parity.spec.ts) |
| PRIV-9 | Search keeps no history or suggestions, and exports belong to the person who asked (polled, not broadcast). | SPEC §4.11, §4.12 | U | ✅ exports polled (lib/export.test.ts); search keeps no history or suggestions (SRCH-2) |
| PRIV-10 | Never claim end-to-end encryption. | AGENTS rule 9 | review | ✅ (settings.test.ts; review) |
| PRIV-11 | The vocabulary: server, room, in the room, host, media, status. | SPEC §1, AGENTS rule 6 | U (copy lint) | ✅ (settings.test.ts, `scripts/lint-rules.sh`) |
