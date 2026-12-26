# The Buddy list client: architecture

**Status:** built as M15 (#198), and the app from 0.4.0. The design is
`buddy-list.md`, the visual rules are `system.md`, what it had to match is
`parity.md`, and the lessons it must not repeat are `lessons.md`, all in this
folder.

The Buddy list client replaced the previous client (the "Console" design),
which stayed three releases behind `LINGER_CLASSIC=1` and was deleted after
0.4.3 (#306). This document says where the code goes, how the windows share
one connection, and how the pieces are tested.

## Goals

- **The prototype's look and feel, exactly.** It must stay fast and quiet on
  the slowest engine it runs on, WebKitGTK on Linux.
- **Built to last.** Clear layers, rules enforced by tests rather than by
  memory, and every lesson from the first client turned into a check.
- **No risk to the released app.** The old client kept shipping and updating
  until the switch, and stayed behind a switch for three releases after it.

Not in M15:

- **No server change**, except the host time zone (see *Open decisions*).
- **No voice forwarding** (#197, shipped separately in 0.4.1) and **no voice
  encryption** (#200).
- **No macOS build.**
- **No light theme.** Decided 2026-09-28: the app is dark only. (Themes came
  later, #963: five dark ones, #964, and Daylight, a light one, #965, which
  reversed it.)

## Where the code lives

| Path | What it is |
|---|---|
| `client/next.html` | The entry page for every new-client window. The window's role and conversation come from the URL. |
| `client/public/` | Files served as they are: `theme.js`, which puts the theme on before the page draws (#964). |
| `client/src/next/styles/` | Design tokens and base styles (`system.md`). |
| `client/src/next/kit/` | The kit of parts: every button, row, marker, tab, title bar and field. Screens build only from these. |
| `client/src/next/core/` | New logic with no UI: window roles, the catch-up protocol, borrowed tokens, intents, view models. Pure where possible, and unit-tested. |
| `client/src/next/app/` | Screens: the list window with the conversations beside it, a conversation's own window, Settings, the person card, the new-message picker. |
| `client/src/lib/`, `client/src/generated/`, `client/src/fonts/` | **The shared core:** the REST client, sessions, the gateway store and its pure `apply`, IPC, sounds, updates, name styling, the palette, and the wire types from `linger-core`. `lib/` is logic only, no components. |

`client/src/next/kit/discipline.test.ts` fails the build if code under
`src/next` imports anything in `src/` but the shared core, if `src/lib` holds
a component or leans on anything outside the core, or if CSS uses raw colors
or magic sizes.

**Why reuse the core instead of rewriting it.** The gateway store encodes the
hardest-won behavior in the project: history windows (#173), resume without
gaps, read positions without counts, and DM filtering. It is covered by about
1,350 lines of tests. Rewriting it would re-learn all of that. The new client
changes how things look and how windows work, not what a message is.

**State kept beside a room's history goes in one place.** The store never
holds a whole conversation: pages load above and below, history is let go of
behind you (#173), other rooms are trimmed when you open one, and a search hit
replaces the window. About eight places change a room's messages. State kept
beside them, one entry per message, has to follow every one of those changes,
and when each place had to remember it by hand, two didn't (#759). So every
write of a room's history goes through `inStep` in `src/lib/gateway.ts`, which
drops an entry when its message is let go of and keeps it while its message is
held, whichever change it was (#766). Today that is `sentAs` (#750). A new
piece of such state is added there, and to the test that walks every history
change ("keeps each send's stand-in id in step...", `gateway.test.ts`).

With the old UI deleted (#306), `src/next/` could move up to `src/` in one
mechanical commit. It hasn't: every path in these docs and the tests would
move with it, for no change anybody sees.

## Windows and their roles

Two terms first:

- **Owner:** the one window that holds sign-in, the server connection and the
  side effects.
- **Viewer:** any other window. It shows things and asks the owner for
  anything only the owner may do.

| Window | Tauri label | Role |
|---|---|---|
| The buddy list, and the conversations beside it (#337) | `main` | **Owner** |
| A popped-out or separate conversation (windows mode) | `chat-<server>-<room>` | Viewer |
| Settings | `settings` | Viewer |

**The conversations beside the list are the owner's, not a viewer** (#337,
`app/chat/SidePane.tsx`). They're drawn in the list window's own page, so
there's nothing to catch up on and no sign-in to borrow: they read the same
store and use the owner's own sign-ins. What they'd ask of the owner goes
straight to the same handler every window's intents reach (`Sharing.local` in
`core/share.ts`), without a trip through the shell, and reports as `side`
(`SIDE`), so presence and the notifier treat it like a window showing a
conversation (`core/showing.ts`). Folded away, it isn't drawn, so it says
it's closing and you're around rather than in its room. Mute, Deafen and
Leave on its voice lines act directly, as the voice bar does.

- **The cost, taken knowingly:** other people's messages and links are now
  drawn in the window that holds the keyring, the connections and voice,
  where before only viewers with fewer permissions drew them (`acl.rs`). The
  split was a second wall, not the only one: the client inserts no raw HTML
  anywhere (`lib/markdown.ts` builds elements, never markup) and the page's
  content security policy runs no script Linger didn't ship (`script-src
  'self'`, `tauri.conf.json`). Anything that loosens either of those has to
  put the split back first, as a second webview in the same window
  (issue #337 has why that wasn't done now).

**The owner is the only window that:**

- restores sessions and **refreshes tokens**;
- **connects** to each server's gateway;
- plays **chimes**, shows **desktop notifications** and plays the knock sound.
  The one sound it leaves to another window is the one that confirms a voice
  control pressed there: it plays where it was pressed (see *Viewer → owner:
  intents*);
- **forwards voice frames** to the Rust voice engine, and starts, stops and
  changes voice;
- checks for **updates**;
- **opens, focuses and closes** the other windows.

**Why there has to be an owner.** Three facts from the current code:

1. **Refresh tokens rotate.** Two windows refreshing the same one would revoke
   the whole sign-in (PROTOCOL §2; `AuthedApi` already allows only one refresh
   in flight).
2. **`gateway_connect` replaces the server's connection.** A second window
   connecting would tear down the first one's session, and with it its voice
   seat.
3. **Every gateway and voice event reaches every window** (`app.emit`). Side
   effects run where the frame is handled. Two windows handling them means two
   chimes, two notifications, and voice signals forwarded twice.

Closing the list window never tears down the owner. It either hides into the
tray or quits the app, per the setting in `buddy-list.md`. The tray icon is new
work in the Rust shell.

## How windows share state

```text
server ⇄ Rust gateway (one connection per server)
            │  app.emit("gateway:frame")   — every window receives every frame, in order
            ├──────────────► list window (owner):  apply(state, frame) + side effects
            └──────────────► other windows (viewers): apply(state, frame), no side effects
```

Every window keeps its own copy of the store and updates it with the same pure
function, `apply(state, frame)` in `lib/gateway.ts`. The same frames in the same
order give the same state, so no window needs to be told what another knows.

**Catching up.** A viewer that opens after the connection is up has missed the
`ready` snapshot. It catches up like this, implemented in
`client/src/lib/catchup.ts`, part of the shared core so the store can track its position:

1. It starts listening for frames straight away, and **buffers** them.
2. It asks the owner for a snapshot. The owner replies with each server's
   current state (without loaded history), the connection's session id (its
   *epoch*), and the sequence number `s` of the last frame it applied.
3. The viewer adopts the snapshot and **replays the buffer**:
   - it skips frames with `s` at or below the snapshot's in the same epoch;
   - a `ready` always applies, because a new epoch resets everything;
   - after a `ready`, every frame applies.
4. From then on it applies frames as they arrive.

The few values that change without a frame (read positions, your voice seat,
notification rules; `sharedLocalOf` in `lib/gateway.ts`) come from the owner
as `next:shared` whenever one changes. Each message carries only the fields
that changed (#533): somebody starting to talk sends your voice seat, not
every read position with it, and a viewer keeps every other field as the
very object it was, so nothing drawn from those is drawn again. A viewer
still catching up keeps the newest of each field per server and applies them
over the snapshot. The owner sends a field on every change to it, so the
newest is never older than the snapshot.

**Drawing only what changed (#533).** Every window holds every server's
state, but a part of the screen follows only the servers it shows: the
conversations follow the servers their tabs are on (`useServersAmong`), and
something worked out across every server (where your voice seat is) is a
plain value that changes only when it does (`useServersPick`). The list
makes each server's part again only when that server changes, keeps every
row that reads the same as the very same object (`keepSame` in
`core/list.ts`), and draws a row again only when its row changed. A
conversation draws a message row again only when the row itself changed
(`sameRow` in `core/chat/rows.ts`). `tests/browser/next-renders.spec.ts`
counts what React draws for one event and holds these to it.

**What is not shared through frames:**

- **Loaded history.** Each window loads the conversations it shows, over REST
  (`openRoom`, `loadOlder`, `loadNewer`). A fresh `ready` throws it all away
  and the conversation on screen loads again. A first page that fails is
  asked for again a few times, and a conversation still empty after that
  loads again when it is next opened (#468).
- **Local-only state.** Some fields change without a frame. A read position
  moves the moment you read in a window, before the server hears of it, for
  example, and your own voice seat is set the moment you join. For these,
  **the owner is the single keeper**:
  - a viewer that changes one sends the change to the owner as an intent;
  - the owner applies it and broadcasts the field's new value to every viewer.

  No window writes another window's copy directly, and there is no third
  channel.

| Field | Who changes it | How the other windows learn it |
|---|---|---|
| `myVoice` (your seat, mute, deafen, device health) | the owner: joining and controls; the Rust voice events for health and levels, which already reach every window | owner broadcast |
| `read`, `readLoaded` | the owner loads markers, again on every fresh `ready` (#453); whichever window you read in marks them; `read.update` and your own `message.create` move them, from another device (#647); on a board, the owner moves the board's own place when a post or reply of yours lands and nothing else there was new (#990, PROTOCOL §4) | intent to the owner, then owner broadcast; the frames, in every window |
| `notifyRules` | Settings | intent to the owner, then owner broadcast |
| `leftOff` | the window showing the conversation | none: it matters only where the conversation is open |
| `knocks` | frames; the fade timer runs where the card is shown (the list window) | frames |
| `streams` (loaded history) | each window, for what it shows | none: per window |
| `posts`, `postHeld`, `postAsking`, `postRead`, `postsGone` (a board's list of posts, a post opened from elsewhere and the ones still being looked up, your place in each post, posts deleted whole; #990) | each window, for the board it shows: pages it asks for, then `post.update`, `post.delete` and `read.update` with a `post_id`, which every window hears. A `post.update` heard while a post is looked up wins over the answer. A post somebody else starts is never read, from its opening's `message.create` (`post.update` never sets a place), and a post deleted whole stays gone: a later `post.update`, message frame or page for it can't bring it or its words back. Your place moves forward only; reading a post also asks the owner to tell the server (`read` intent with its `postId`) | none: per window. A fresh session lets them go, and each window asks again for what it shows |
| everything else in `GatewayState` | frames | frames, deterministically |

**The property that has to hold, and is tested:** for any stream of frames,
including reconnects, resumes and a snapshot taken at any point, a viewer's
shared state equals the owner's.

## Tokens across windows

`AuthedApi` gains a *token source*:

- **The owner's source** is today's behavior: rotate the refresh token, save it
  to the keyring, and allow one refresh in flight.
- **A viewer's source borrows.** It holds the current *access* token, which the
  owner sends on start and after every refresh. When a call is refused as
  expired, it asks the owner to refresh and retries once.
- **Each server is lent on its own.** A window that's opening gets every
  server's token in the snapshot, renewed first if it is about to run out.
  The owner waits at most `LEND_WAIT_MS` (1.5 s) for a renewal, then lends
  the token it holds, so one server that isn't answering never holds up the
  others or the window. A window lent an out-of-date token asks for a new one
  the first time a call is refused, like any other.

A question the owner can't answer gets a reply saying why (`answer` in
`core/bus.ts`), rather than silence the asking window would wait out. A
window that still can't catch up says so and offers **Try again**.

**Refresh tokens never leave the owner window**, or the keyring, and
`api.test.ts` proves that.

## Viewer → owner: intents

A viewer asks the owner to do the things only the owner may do. Each **intent**
is typed, versioned and handled in one place (`Intent` in `core/share.ts`):

- `read`: mark a conversation read up to a message (the owner keeps read
  positions and tells every window);
- `window`, `room`, `closing`: for presence, this window's focus, the person
  moving in it, the conversation it shows, and that it is going;
- `voice.join` (which also moves voice), and `voice.talk` for push-to-talk
  pressed in that window, or (`away`) the window losing focus. The owner
  counts who holds the key down (`core/talkHold.ts`): the windows, and the
  desktop shell, which hears the key with any app in front while you're in
  voice with push-to-talk on (`next:talkkey`, `src-tauri/src/talk_key`, #500).
  A press heard twice opens the microphone once, whoever hears the key come up
  closes it, and a window that loses focus or goes without letting go
  (Ctrl+W, with Ctrl as the key) lets go of only its own press. Mute, Deafen
  and Leave are questions instead (below), so the window pressed can play
  their sound;
- `voice.pushtotalk`: Settings turned push-to-talk on or off, or picked its
  key. Joining only reads the choice, so this applies it to the call you're
  in at once (#231), and tells the list window's voice bar which key to name;
- `voice.volume`: how loud somebody in your voice plays for you, set from
  their chip on a conversation's voice line (#747). The owner plays it and
  keeps it on this computer, as the voice bar's card does; it never reaches
  a server (SPEC §4.14). It names the person, not a session: the owner finds
  their seats;
- `voice.devices`: Settings picked another microphone or speakers. It applies
  to the call you're in at once (#249): the devices are reopened in place,
  under the call. Out of voice it does nothing, since the next join reads what
  Settings saved. (`voice.forwarding`, Settings' switch for the old way of
  voice, went with the mesh, #306);
- `popout` and `tabs`: move a conversation into a window of its own, or back
  beside the list as a tab (only the owner opens windows);
- `open`: show a conversation where conversations open, from a window of its
  own (Message on a person's card). It says whether it's a room or a DM, since
  a DM made a moment ago may not have reached the owner yet;
- `conversations`: beside the list or each in its own window, from Settings;
- `settings`: open Settings (Ctrl+, in any window), on a section;
- `away`: you went away or came back from Settings (presence is the owner's);
- `signout`: sign out of a server on this computer;
- `addserver`: show the sign-in for another server in the list window, which
  keeps every other server connected meanwhile;
- `serverprefs`: your servers' order and which are Quiet, from Settings →
  Servers. The list window keeps them, and tells every window whenever they
  change (`next:serverprefs`), so Settings shows the same order as the list;
- `serverinfo`: Settings saved a server's name or color. The list asks that
  server for them again at once, rather than at its next hourly ask: it asks
  when a connection comes up or comes back, then once an hour (#536).

**Signing out reaches every window.** The server doesn't cancel access tokens
when you sign out, so a window still holding one could go on working as you
for up to fifteen minutes. Whenever a server leaves the owner's signed-in list
(Settings, a sign-in that ran out, signing out of everything), the owner
tells every window (`next:signedout`). Each drops that server's borrowed
token, state and frames at once, and never takes it up from a snapshot that
was already on its way. A conversation's own window on that server closes, the
tabs beside the list lose that server's tabs, and Settings closes when no
server is left.

**And which saved servers haven't been reached yet** (#1040). A saved server
that didn't answer when Linger started isn't signed in to yet: the list
window keeps trying it (`lib/session.ts`), and no window has a sign-in to
borrow for it. Settings still needs to know of it, so it can be signed out
of. The owner's snapshot carries the list (`waiting`), and every change to
it is sent to every window (`next:waiting`), numbered, so a window that
hears the message and the snapshot cross keeps the newer. `signout` is
carried out for a server on that list too, and for no other server the owner
doesn't hold.

**So does signing in.** A server signed in to while windows are open (Add a
server, or back after a sign-out) is announced too (`next:signedin`). Each open
window catches up with that one server the way it caught up when it opened:
it buffers the server's frames from then, asks the owner for a snapshot, takes
that server's share and replays what the snapshot lacks.

Three things Settings needs an answer to go through the owner as questions
(`ask`), not intents: turning a notification rule on or off (`next:notify`),
changing your password (`next:password`), and letting another of your devices
in or not (`next:letin`, #1086), which the server takes only with the refresh
token. A renewal waits for that one to be answered too, since spending the
token meanwhile would make it look replayed (`prove` in `lib/api.ts`). A
password change ends every sign-in the account has, the owner's too, and the
server answers with a fresh pair, which the owner's sign-in carries on with
(#496). A renewal asked for while the answer is on its way waits for it rather
than spend the refresh token the change just ended. From a server older than
that, which answers with nothing, the owner signs straight back in with the new
password.

**A voice control's sound plays where it was pressed (#241).** Mute, Deafen
and Leave on the voice line of a conversation in its own window are questions too
(`next:voicecontrol`). The owner makes the change exactly as it does for its
own voice bar, but doesn't play the sound that confirms it. Once the voice
engine has taken the change, it answers with that sound, and the window that
was pressed plays it (`core/voiceControl.ts`). A change that fails is
answered with the problem, and nothing plays.

- **Why there:** a sound is the answer to a click. The window just clicked
  has had a gesture, so its audio is awake. The list window may be hidden or
  behind, and on Linux its sound for a click in another window came several
  seconds late, though the mute itself was instant. Beside the list the click
  is in the list window itself, which acts and plays the sound as its voice
  bar does.
- **Never two:** the owner never plays a sound it has answered with.
- **Never late:** the pressed window waits at most a second
  (`CONFIRM_WITHIN_MS`). A later answer plays nothing, since a sound that late
  reads as a fault; the change still happens.
- **The same settings:** every window uses the one player (`lib/sound.ts`),
  and reads the same saved choices, so Mute all and each kind's switch apply
  wherever the sound plays.
- **Unchanged:** the list window's own voice bar, and the tray menu, which
  the list window carries out, still sound in the list window. Joining still
  sounds there too, when the server's frame seats you.

**How it looks is the same in every window.** The theme, plain names and
interface size are kept on this computer; Settings saves a change and announces it
(`next:appearance`), and every window applies it (`core/appearance.ts`).
Interface size zooms the page and grows the window by the same ratio, because
the new client's sizes are fixed pixels and a larger base font would grow
nothing. A window's smallest size grows by the same ratio (#512), so the
page is never narrower than the layout was made for: at 150%, the list's
smallest window was 200 of the page's pixels, and the message box over it 8.
It never asks for more than nine tenths of the screen. A change storage
refuses (full, or switched off) isn't made: Settings says "Couldn't save that
here." under it, and the setting stays as it was (#782), since every window
applies what it reads from storage. The phone's Text size is kept in memory
as well, as the phone has one window.

**The theme has to be there before the page draws** (#964). A window opened
later would otherwise show The door's colors for a moment, until the app's
code had loaded and put its theme on. So a small plain script in
`next.html`'s head (`client/public/theme.js`) reads the saved theme and puts
`data-theme` on `<html>` first, and the color the page shows before its
styles load follows it too. Most themes are worked out from eleven colors
(#1102, `core/themeColors.ts`), which that script can't do, so what's saved for
one of those is its id and its colors together. They're one write to storage, so
they can't disagree.

A person's own themes (#1106) are kept on the computer or phone too, in a list
of their own (`linger.next.themes`): each one's file, word for word, read again
as strictly as when it was opened. So nothing in storage is trusted, and one
that stopped being readable as a file just isn't there. Removing the theme
that's on puts The door on.

**A theme being made is on every window too, and isn't saved** (#1107). Settings
sends its colors as they change (`next:trying`, `tryTheme` in
`core/appearance.ts`), and each window wears them in place of the saved theme
until it's sent none. So whatever ends the making, there's nothing to undo:
what's in storage is still the theme that was on. Three things follow from it:

- They're sent one at a time, the latest colors each time, no more than about
  twelve a second: a drag is a change every frame, and each one has every window
  draw itself again.
- A window opened meanwhile asks (`next:trying:asked`) and is told.
- Settings may be gone before it can say it's over, closed or crashed. The shell
  tells the list a window has gone (`next:closed`), and the list says it for it.
  Loaded again, only its page is gone and the shell says nothing, so Settings
  says it's over each time it starts.

What's sent is a theme file's words, and a window reads them as strictly as a
file: only colors ever reach the page.

The script is a file of Linger's own rather than a script written into the page,
because the page's content security policy runs nothing else
(`script-src 'self'`).

**And before the window draws** (#965). Before the page there is the
window itself, which the shell draws: a Daylight window opened dark until its
page painted, and a phone's status bar drew its icons for the phone's own
dark mode, not for the page under it. So the list window tells the shell the
theme each time it puts one on (`followThemeInShell`, `core/theme.ts`): its
window color, and whether it's light (`src-tauri/src/theme.rs`). The shell has
no list of themes, since people can have their own. Linger opens on The door's navy everywhere,
then its page draws the theme: what's drawn before the page runs can't know
it, and the shell keeps nothing for the next start. After that, on a computer
every window opened later is built in the theme's window color and every open
one takes a new one; on a phone the status and navigation bars take dark
icons on a light theme and light ones otherwise (`SystemBars.kt` on Android, the
window's light or dark style on an iPhone).

**Sound preferences need no message.** Mute, quiet hours, the chime switches
and the sound volume are kept on this computer (`linger.sound.*`, `lib/sound.ts`).
The list window plays every sound, and its player reads them from storage
again for each one, so a change saved in Settings holds from the list's next
sound. Settings plays its own previews, in its own window.

Anything else a viewer can do with REST it does itself, with its borrowed
token: send, edit, delete, load history, upload, knock, and typing through the
shared connection.

**Presence with several windows.** You are in one room at a time (SPEC §4.3).
The owner keeps what each window shows and puts you in the room of the window
you were last in (`core/showing.ts`). A window that closes stops counting: it
says so itself, and the Rust shell also tells the owner whenever a viewer
window is destroyed (`next:closed`), so a crash or the desktop's own close
never leaves you standing in a room. The same bookkeeping tells the
notifier which conversation you're looking at: the one in the window that has
focus, if any. A message arriving there doesn't chime or pop a banner.

## Several servers

The list window connects to every server you're signed in to and shares all
of them with the other windows. Your order of servers and which are Quiet are
kept on this computer (`core/serverPrefs.ts`). Every server starts folded
(`ListView.tsx`, #712); what you open or fold, servers and the headings
inside each (#1113), is held there until Linger closes, not kept. A quiet
server makes no chime (`setQuietServers` in `lib/notify.ts`) and its name
isn't bold; a mention still gets its banner and a knock still gets through.
Knocks from every server land as cards just above the voice bar, naming the
server when there's more than one.

## Window management

- **Opening windows.** The owner asks Rust to open or focus a window through a
  command: `next_open_settings { section, server }` for Settings, on one of
  your servers when one's named (#719; an open Settings hears both in
  `next:section`), and
  `next_open_conversation { server, room, kind, message?, watch? }` for a
  conversation in its own window, labelled from the conversation so asking
  again brings the same window forward; at a message, or watching a share in
  its voice (Watch in the voice bar, #746), when one is named, which an open
  window hears in `next:open`. Opening a conversation from the list shows it in its own
  window if it has one, and otherwise where conversations open: beside the
  list, or a window of its own (`Sharing.open` in `core/share.ts`). Rust builds the URL from a fixed pattern: no page can open
  an arbitrary URL, and only `main` may call the command. That is least privilege, as ARCHITECTURE §7 asks. The
  capability file lists each window's permissions. Viewers get what they need
  to read events and open links, and nothing more.
- **The app's own commands are checked too.** `build.rs` declares every
  command, which turns on Tauri's access checks for them: a window may call
  only what its capability file grants. `owner.json` gives `main` all of them.
  A conversation's own window (`chat-*`) gets `gateway_send` (typing), `graphics_started`,
  `sound_play` (#241) and `clipboard_image`, which reads a picture off the
  clipboard when one is pasted into the message box on Linux, since
  WebKitGTK never shows the page one (#276, `src-tauri/src/clipboard.rs`),
  and `clip_start`, `clip_stop`, `clip_cancel` and `clip_ticket`, which record
  a voice message from the message box's panel (#401, `src-tauri/src/clip.rs`).
  Only a window with a message box may record; a recording goes with the
  window that started it. The shell hands each start its number
  (`clip_ticket`) and a cancel names it, so the shell calls off that one
  whatever order it hears them in; a reload or close calls off every
  number handed out until then, so a start sent before it is refused (#920).
  Settings gets `graphics_started`, `voice_devices`, the three update commands,
  `newest_version` for the version note in Hosting → Server (#314), and
  `autostart_state` and `autostart_set` for starting Linger when you sign in
  to the computer (#228). That last is a setting of this computer that no
  other window shares, so Settings asks the operating system itself rather
  than going through the owner. The keyring, the connections, voice,
  notifications and window opening stay the owner's, and
  `src-tauri/src/acl.rs` fails the build's tests if a capability ever hands
  one to another window, starting at sign-in to any window but Settings
  and the list, or the clipboard to any but a conversation's window and the list.
- **Still open:** any window may send any event, and the owner can't tell a
  `gateway:frame` the Rust core sent from one a viewer made up. A viewer that
  renders a hostile message can't reach this without a way to run script,
  but the fix is for Rust to hand the owner its frames on a private channel
  (a Tauri `Channel`) instead of a broadcast event (T-1811).
- **Search and Media** (decision 15) open as tabs beside the list (#337):
  the list window draws them (`app/tools/panels.tsx`) and they ask each
  server with its own sign-in. When everything opens in a window of its own,
  or one is popped out, they're windows of their own, `search` and `media`,
  opened by the owner (`next_open_tool`), which come back as a tab with the
  `tool` intent.
  They are viewers: they catch up like a conversation's own window, ask the
  server with the borrowed sign-in, and ask the owner (the `open` intent, with
  a message) to show what was found. The conversation then jumps to that
  message if it's loaded, or reopens the room around it (`openAround`) and
  goes there.
  Walking into the tab doesn't open the room a second time: the visit waits
  for the opening already on its way, because the store drops a page asked
  for under an earlier opening of the room (#266).
- **Beside the list** (the default, #337): the list window holds the tabs
  (`linger.next.tabs`) and whether it's unfolded to show them
  (`linger.next.side`, with how wide the list and the conversations were
  left). Opening a conversation adds a tab or shows it, and unfolds the
  window: it grows to the right by the conversations' width, and moves left
  where its screen ends (`core/side.ts`, `growBeside` in `ListWindow.tsx`).
  Where the screen ends is the page's own `window.screen` (`core/screen.ts`),
  never the shell's `currentMonitor()`: on Linux, Tauri reads the GTK monitor
  off its thread, which can end the app (#623, #628). A test keeps every
  monitor call out of the app. Folding shrinks it back to the list's width. A maximized window keeps its
  size, and so does one a tiling desktop sizes: Linger asks, and the desktop
  may say no. Too narrow for both, the conversation takes the window
  (`beside`), and a narrower window squeezes the list before that. The line
  between the list and the conversations drags (the kit's `Splitter`): the
  list's width, kept with the rest. A conversation opened from elsewhere (a banner, a
  conversation's own window, Search) brings the list window forward, out of
  the tray if it was there, but only when it doesn't have the focus: some
  desktops move the pointer to a window an app focuses (#226). There's
  nothing to hand over and nothing to miss, since the tabs are in the
  owner's own page. A tab can be popped out into its own window, and put back.
  A half-typed message goes along, through this computer's storage, taken
  once and thrown away after a minute (`core/handoff.ts`). On a board, the
  post open in the tab goes too, in the same entry: the window it arrives in
  opens that post where you left off in it, and the draft goes in that
  post's box and no other, once the post shows. If the tab leaves the post
  first, or it turns out deleted or archived, the carried copy is let go
  (#990). The window it came from has already kept the words on this
  computer under that post, like any half-typed message: they show when
  that post opens, and never for one that's gone, which has no box. A post
  being started (New post) doesn't go: the new window opens on the board's
  list. Its title is held only in the window it was typed in, so it's lost
  when that window closes (Back beside your list closes a window of its
  own) or when the side beside the list closes with its last tab. The
  first message is kept on this computer like any half-typed message, so
  New post on that board shows it again in any window.
  Files waiting to be sent stay behind.
- **Windows mode:** one window per conversation. A tiling desktop such as
  Hyprland places them. The choice is kept on this computer
  (`core/conversations.ts`); Settings asks the owner to change it (the
  `conversations` intent), and the owner tells every window (`next:mode`).
  Switching moves what's open at once: every tab into a window of its own,
  the showing one last so it lands on top, or every such window back beside
  the list. The list window doesn't hear its own broadcast, so the owner tells
  it directly (`ListControls.conversations`).
- **Title bars.** Every new-client window is frameless and draws its own title
  bar from the kit, with a drag region and window controls where the desktop
  has none: close everywhere, and minimize on Windows (#386,
  `core/windowControls.ts`), since a tiling Linux desktop has no minimizing.
  A Mac is the exception (#1060): every window keeps Apple's red, yellow and
  green buttons, drawn by macOS over the bar's left end (`framed` in
  `window.rs`). The page marks itself `data-shell="mac"` (`main.tsx`), and
  the bar then starts after them and draws no window buttons of its own.
  Red asks the window to close, as Linger's close button does, so the list
  goes to the menu bar; clicking Linger in the Dock brings it back whenever
  it isn't showing, even with a conversation's own window open (`reopened`
  in `window.rs`).
  Windows 11 shadows and resizing on frameless windows need checking early on
  Windows.
- **Remembering.** Open tabs and their order are remembered on this computer
  (`linger.next.tabs`), and whether the list was unfolded (`linger.next.side`).
  So is your bank of away messages, on each computer and phone
  (`linger.next.awayBank`, #708).
  Closing the last tab folds the list window back, and the next conversation
  opened starts a fresh set. Every new-client window's size,
  position and maximized state are remembered by the desktop shell
  (`tauri-plugin-window-state`, `remembered_windows` in `window.rs`). They are written to
  disk when Linger quits and whenever a window other than the list closes,
  since an update on Windows or a crash ends Linger without quitting. Each
  window also remembers which interface size it was sized for, so a
  remembered window isn't grown again on the next run (`core/appearance.ts`).

## The phone's one window

The phone app (SPEC §4.15) is this client in one window, the list, which is
the owner. Its shell opens `next.html?shell=phone` (`tauri.android.conf.json`,
`tauri.ios.conf.json`), and `core/phone.ts` reads that; the desktop never adds
`shell`, so a browser test opens the phone's layout by adding it.

- **One screen at a time, no tabs.** The list is home. A conversation, Media
  or Search opens as a screen over it, filling the phone, with ← Back at the
  start of its bar and its name beside it (`ChatView`'s `stack`), the way
  phone chat apps do it (Discord's is the model Matt picked, 2026-10-03).
  Underneath, they're still the side's tabs, kept as a stack: what opens
  goes on top (`pushTab` in `core/tabs.ts`), Back takes the top off
  (`backTab`), and the last one off folds back to the list. So a search hit
  opens over Search, and Back from it is Search again. A board is one tab
  with two screens (#992): its posts, and a post or New post over them
  (`opened` in `useConversationPane`). Back asks the side first
  (`SideHandle.back`), which goes from a post to its board's posts, and only
  then does the tab come off, however the post was opened. Rows and the title bar
  are taller on the phone (`--row-1`, `--titlebar` in `tokens.css`), so a
  thumb can hit them, and nothing may reach past the screen's right edge
  (`next-phone.spec.ts` checks every screen).
- **A tapped notification** opens its conversation at once, as the tap
  comes, once its server is signed in (`openTapped` in `ListWindow.tsx`).
  Going to the message waits until the server has said `ready`
  (`goToMessage` in `useConversationPane`): until then the app can't tell
  a board from a room, and `ready` replaces any history loaded before it.
  On a board, the post at the reply then opens inside the board's tab.
- **A post found for a message** (from a link, a search hit or a
  notification) lands only if its tab hasn't moved since it was asked for
  (#992): each tab counts the person's moves in it (a post opened, New
  post, Back, a post started, the tab closed) and each newer ask, and the
  answer, found or not, does nothing once the count has changed. So only
  the newest ask lands, and never over the person's own choice. The app's
  own moves (`openIn`: a post handed back from another window, an answer
  landing) don't count.
- **Nothing opens a window.** The phone's capability (`capabilities/phone.json`)
  grants none of the window commands. Settings, a window of its own on a
  computer, is drawn over the list (`.nx-phone-over` in `ListWindow.tsx`):
  `Settings` takes a `SettingsHolder`, which is either its own window, reaching
  the owner over the shell's events, or the owner itself, answering Settings'
  questions directly (`Sharing.localNotify`, `Sharing.localPassword`). There,
  Settings is its list of sections, then one section over it, each with ←
  Back where a computer has its close button.
- **Android's Back.** The newest thing open answers it (`useBackButton`, a
  stack behind one listener): a picture closes, the top screen over the list
  comes off, and in Settings a section goes back to the list of them and
  then out. With nothing open, nobody listens, and Android does what it does
  with Back: leaves the app. Its back gesture, a swipe in from the screen's
  edge, is the same Back.
- **The iPhone's swipe back** (#697). An iPhone has no Back: its apps go
  back with a finger swiped in from the left edge, each doing it itself, so
  on an iPhone (`onIPhone` in `core/phone.ts`, from the engine's user
  agent) `useBackButton` watches for that finger instead of listening for
  Android's Back, and the same newest handler answers it. Never both: on
  Android the page's own swipe would be a second Back. `core/edgeSwipe.ts`
  tells a swipe from a scroll, a hold or a pinch: a finger landing within
  20px of the edge that moves more right than up or down before it's held
  long enough to be a hold. Until it's decided the page scrolls as usual;
  after, the touchmoves are cancelled, so the conversation doesn't scroll
  with it. A finger landing in a text field, or on a zoomed photo, is
  theirs. Each handler says what moves (`Swipe`, `[data-swipe]` and
  `--swipe-x` in `styles/phone.css`): a conversation, Media or Search
  straight over the list slides off with the list drawn under it (the list
  is only hidden there, `data-under`); one over another screen, and a
  Settings section, slide off over the plain window, since the screen
  under them isn't drawn while they show, and so does a post or New post
  over its board's posts (`data-inside` on the side); Settings' sections slide off
  over whatever they cover; the photo viewer slides off over the
  conversation. A card or a sheet doesn't move, and goes back when let go
  far enough over. Let go past a third of the screen's width, or flicked,
  the screen slides the rest of the way off and Back runs; short of that
  it slides back into place.
- **A glide in a conversation** (#698). A row's height is an estimate
  (`ESTIMATE_PX`) until it's drawn, and a row above the reader drawn at its
  real height moves what's below it, which the virtualizer makes up for by
  moving the scroll position. `Conversation.tsx` keeps that out of a glide
  three ways. The virtualizer writes the rows' places and their box's height
  itself (`directDomUpdates`), in the same callback as its correction, so
  both are painted in one frame; left to React's next render, the correction
  was painted a frame early, a jump back and forward again. Once the
  conversation is still, rows within `MEASURE_AHEAD` above the screen that
  have never been drawn are drawn once and measured, in a frame and
  synchronously (`flushSync`) so no scroll can land between, and a later
  glide meets only rows of known height. That's a phone's alone (`onPhone`):
  on the desktop it was a page of older history and more drawn and measured
  in one frame, a fifth of a second or more on a big screen, ending in one
  correction of thousands of pixels. WebKitGTK scrolls on a thread of its
  own (its async overflow scrolling), so on Linux a wheel turned meanwhile
  kept scrolling, and that correction was painted before the rows it made
  room for: the conversation went blank for a moment (#944). There a row is
  measured as it comes near the screen, and `next-chat.spec.ts` checks no
  row is drawn out of sight to be measured. Which rows were measured is the
  conversation's own note (`measured`), not the virtualizer's size cache:
  that keeps a size only when it differs from the estimate, so a row exactly
  `ESTIMATE_PX` tall looked never measured and was drawn again at every stop,
  about a hundred rows each time (#709). When the scrolling stops, the
  virtualizer reads where the conversation is then, not where it was at the
  last scroll event. `@tanstack/virtual-core` does that from 3.17.11 on, in
  the scroll watch it uses unless told otherwise, and the conversation
  doesn't tell it otherwise: `core/chat/virtualizer.test.ts` tests the
  library's watch, and the #716 test in `next-phone-glide.spec.ts` the whole
  conversation. On a busy computer, a page going in above had moved the
  reader down since, before that move's own scroll event, and the next row
  measured was corrected from the old place: the reader was thrown a page
  up into older history (#716). The client pins `@tanstack/react-virtual`
  to an exact version: its patch releases can move the core a minor version
  (3.14.14 brings core 3.18.0), and later cores rewrote much of how it
  scrolls, so an update is a change to test like any other here. And on an
  iPhone, where WebKit stops a glide the page moves the scroll position in
  and the virtualizer so holds every correction until the scroll stops,
  older history that arrives while the conversation moves (a scroll, or a
  finger on it or just off it, `LIFT_MS`) waits out of sight and goes in
  once it's still; letting go of history (#173) waits the same way.
  Separately, a hand taking hold of the conversation (touch, wheel, pointer
  or key) and the landing finishing end the virtualizer's own aim at a row
  it was sent to (`stopAiming`): it kept at it for seconds, whatever the
  reader did, and pulled the view to that row when a page went in above.
  `next-phone-glide.spec.ts` makes real glides in Chromium, as Android and
  as an iPhone by its user agent, and reads every frame as painted;
  Playwright's WebKit makes no glides.
- **Sounds follow the phone.** A chime asks the phone's ringer first
  (`followDeviceSound` in `lib/sound.ts`, `src-tauri/src/phone_sound.rs`):
  on vibrate it buzzes, on silent or Do Not Disturb nothing happens. Android
  plays chimes and buzzes itself, as notification sounds, through
  `sound_play` (the desktop's call) and `phone_buzz`, so they follow the
  notification volume and need no tap on the page first.
- **No desktop furniture.** No notifications at all (`setNoNotifications`
  in `lib/notify.ts`, set at startup: no banner, nothing asking for
  attention; in-app sounds still play), no close button on the list (the
  phone closes apps), no pop-out, and Settings has no Windows or
  Notifications, no microphones, no updates and no Interface size: it zooms
  the window, which the phone can't, and the phone's own display and text
  size do that job. Voice messages record in the page
  (`app/chat/recorders.ts`).
- **Voice rooms run in the page** (#429, `lib/pageVoice.ts`): `main.tsx`
  calls `voiceInThePage`, and from then on `ipc.ts` sends every voice call
  there instead of the core, which has no voice on a phone. Its events are
  the core's, so the store and the screens are the computer's. Its controls
  are thumb-sized, and since a conversation, Media or Search covers the list
  and its voice bar, every other screen gets `InVoiceLine` under its title
  (`chat/VoiceStrip.tsx`, through `SidePane`'s `inVoice`). The call bar
  (`src-tauri/src/phone_call.rs`, `VoiceCallService.kt`) is the one
  notification: the list window shows and redraws it, its Mute and Leave
  come back as a `linger:callbar` event, and while in voice the list keeps
  that server's connection open in the background.
- **In the background, and without a network.** Thirty seconds after the
  app goes into the background its connections close, so it shows offline,
  and they open again when it's back (`watchBackground`,
  `BACKGROUND_GRACE_MS`). Android freezes an app it has stopped showing after
  about a minute, after which no timer runs, so the grace has to come first.
  Android 17 on a Pixel also blocks a background app's network after about
  five seconds, so there the connections drop sooner and their tries back
  off into the block. Back on the screen within the grace, the app asks them
  to try again at once (`retryAllNow`, `gateway_retry`, `Handle::retry`)
  rather than wait out a backoff that can reach half a minute.
  When the phone loses its network the connections close too, and they open
  the moment it's back (`watchNetwork`) rather than when missed heartbeats
  notice; the web view hears about the network only with Android's
  `ACCESS_NETWORK_STATE` permission (`AndroidManifest.xml`).
- **The phone's text size.** Linger follows the phone's text size, Font size
  on Android and Text Size on an iPhone, with the Text size chosen in Settings
  › Appearance on top (#690), together up to twice the usual
  (`phone_text_scale` reads the phone's, `loadTextSize` the chosen one,
  `followTextSize` sets `--text-scale` from both and again when Settings
  announces a change, and the phone's tokens multiply text, line boxes, rows
  and controls by it). An iPhone's is the size of UIKit's body text style
  against its usual 17 points: its web view grows only text set in the
  system's own text styles, and Linger's sizes are pixels. Android's web view
  text zoom is off (`textZoom` 100 in MainActivity.kt): it enlarged fonts and
  line spacing and no box around them, and cut names in half. Icons and marks
  keep their size, as in Android's own apps, and `next-phone.spec.ts` checks
  every screen at twice the size, and the largest Text size at 320 wide, for
  words cut off or reaching past the edge.
- **No zoom** (#689). `next.html`'s viewport has `maximum-scale=1,
  user-scalable=no`, and MainActivity turns the web view's own zoom off
  (`setSupportZoom(false)`), so two fingers zoom nothing. A zoomed screen is
  wider than the phone and drags sideways. The page itself can't: the
  phone's `body` is `position: fixed` to the visible part of the screen, so
  nothing in it makes the page wider. The same limit stops an iPhone
  zooming in on a text box under 16px (the message box is 14.5px) when it
  gets the cursor, and not always zooming back out, which left the
  conversation shifted left after typing (#688). iOS's web view honours the
  viewport's limits unless told to ignore them (`ignoresViewportScaleLimits`),
  and nothing tells it to. A picture opened from a message
  (`chat/ImageViewer.tsx`) zooms itself instead (`core/zoom.ts`): pinched,
  dragged, and double-tapped in and out, the viewer's `touch-action: none`
  keeping the fingers its own. `next-phone.spec.ts` checks the viewport, a
  two-finger pinch, the photo's own zoom, and every main screen at 320 wide.
- **A video full screen on Android** (#1050). A video in a conversation is a
  plain `<video controls>`, so its full screen button is the web view's, and
  Android's web view goes full screen only through its chrome client. wry's
  (`RustWebChromeClient`) ended every ask at once, so the button did nothing.
  MainActivity puts `FullScreenChromeClient` (`FullScreen.kt`) around wry's
  once wry has set it: it shows the video over the whole app on black with
  the phone's bars hidden, Back leaves full screen before it goes back in the
  page, and everything else (the microphone ask, the file picker, alerts) goes
  on to wry's. The bars, swiped back in over the video, have light icons in
  every theme (`BarIcons` in `SystemBars.kt`), and leaving puts the page's
  back. The video's own style in the page drops its sunken ground, border and
  corners in full screen (`Attachments.css`), which left it on light gray in
  Daylight. `FullScreenTest` checks the leaving, the bars' icons and that no
  chrome client method is left out, and `next-chat-parity.spec.ts` the black.
  An iPhone's web view plays a video full screen in its own player, which wry
  turns on.
- **Downloads on an iPhone** (#703, SPEC §4.10). Safari, handed a
  download by another app, opened a blank tab, so an iPhone doesn't hand it
  over: `core/download.ts` sends the card's and Media's downloads to the
  shell's `phone_save` there, and to the browser everywhere else, Android
  included. The shell fetches the file with the iPhone's own networking into
  the app's temporary folder and opens the share sheet with it
  (`src-tauri/src/phone_save.rs`), so the bytes never reach the page; the
  sheet closing removes the file. The page only hears whether the sheet
  opened, and is busy until then.
- **Sharing to Linger** (#785, SPEC §4.15). Another app's share sheet hands
  files to the phone, never to the page: Android's `SharedInbox.kt` and the
  iPhone's share extension (`gen/apple/ShareExtension`) copy them into an
  inbox folder, each in a numbered folder of its own, and the shell takes it
  when asked, moving it aside under an id that reading and deleting name
  (`src-tauri/src/shared.rs`). `core/shareInbox.ts` looks when the list
  starts, when the app comes forward, and on the shell's `next:shared` (from
  `linger://shared`) or Android's `linger:shared`; what it finds rises as
  `app/list/ShareSheet.tsx`. Picking a conversation reads the bytes, holds
  them for that conversation's tab key, and opens it, unless the sheet was
  closed or a newer share took it meanwhile; `useFileDrafts` takes them into
  the box as if picked with +, and `Composer` says why any were left out.
  Nothing is sent from here. That's Android's path; an iPhone's share
  extension writes no inbox since #820.
- **The iPhone's share window** (#820, SPEC §4.15). On an iPhone the share
  extension is a window of its own in the share sheet that picks a
  conversation and posts there itself (`gen/apple/ShareExtension/`). The page
  keeps what it needs: `app/list/useShareWindow.ts` asks each server for the
  window's own sign-in (`AuthedApi.shareSignIn`, never while a renewal is on
  its way), renews it once it's 14 days old and signs it out with the server,
  and writes the list it picks from with Linger's colours read from the design
  tokens (`core/shareWindow.ts`). A server the app isn't connected to right
  now (a while in the background, offline, still connecting, waiting for a
  newer app) is written as it last was, read back from the file when the app
  starts; only signing out of it takes it off, at once
  (`shareWindowServers`, #825). The shell keeps both where the extension
  reads them: the sign-ins in one Keychain entry in the App Group's access
  group, changed by either side only while holding `share-window/sign-ins.lock`
  so neither writes over the other's change, and the list in the App Group's
  folder (`src-tauri/src/share_window.rs`). The app asks for one sign-in at a
  time, one run after another, so a sign-out always comes after a sign-in
  still being asked for, and ends it.
  The extension's `ShareSender.swift` uploads and posts, and runs on Linux in
  `client/tests/share-sender` against a real server.
- **The phone's bars.** The page is drawn under the phone's status bar and
  gesture bar; `styles/phone.css` pads it by the safe areas the phone reports,
  and `--window-height`, the whole window on a computer, is what's left
  between them.
- **The keyboard.** A phone's keyboard covers the page instead of shortening
  it, and the browser slides the page up to show the box being typed in,
  which left the message box half under the keyboard and the conversation's
  header gone. `followKeyboard` holds the page to the part of the screen
  that's visible (`--phone-top`, `--phone-height`, `data-keyboard`), so the
  message box sits on the keyboard. A menu or list that floats beside
  something keeps to that visible part too, between the phone's bars, as
  the body measures it (`visibleView` in `kit/place.ts`), and the people
  offered after an `@` and the emoji after a colon move with the box as the
  keyboard comes and goes. Placed by the whole page, the room under the box
  was the keyboard's, and on Android the list opened under it. On an iPhone
  with the keyboard up, WebKit measures from the screen but draws a fixed
  box from where the page was before it slid up, so the list was drawn the
  keyboard's height too high; the body's own fixed top against where it's
  measured says by how much. Android's web view ignores the viewport's
  `interactive-widget`, which was tried first. An iPhone's web view adds a
  bar of its own over the keyboard (Previous, Next, Done), and the visible
  part was measured sometimes with it and sometimes without, so Send once
  sat half under it (#881). The bar is hidden
  (`src-tauri/src/phone_keyboard.rs`). Instead of its Done, a finger
  dragging anywhere on the page puts the keyboard away, and so does a tap,
  or VoiceOver's double tap, anywhere but a field or a control
  (`closeKeyboardOnTouch`, on the whole page so no screen is left without
  it), as in the phone's own apps.

## The list window

- **The Buddy list is the app** from 0.4.0: the shell opens `next.html` as the
  `main` window, tall, narrow and frameless, as `tauri.conf.json` says. The
  previous client that `LINGER_CLASSIC=1` used to open instead was deleted
  after 0.4.3 (#306).
- **Closing the list** hides it and keeps the connections, sounds and voice
  running; the tray icon (`src-tauri/src/tray.rs`) brings it back, mutes,
  leaves voice or quits. The list tells it where voice is
  (`next_tray_voice`), and its icon and tooltip follow (#601). Settings → Windows turns that off
  (`core/closing.ts`), and so does a desktop with no tray. A second launch
  shows the running copy's list (`tauri-plugin-single-instance`). Hiding it
  tells the list (`next:hidden`), which the first time ever on that computer
  shows a notification saying where Linger went (#400).
- **A `linger://` link** ("Open in Linger" on an invite page, #607) reaches
  the shell however it comes: a second launch on Windows and Linux (handed
  over by the single-instance plugin), the running app on macOS and Android,
  or the launch it started. `src-tauri/src/deep_link.rs` reads it strictly,
  keeps only the newest as the link a person would paste, brings the list
  forward and says `next:link`; the list window takes it with `link_offered`
  (`core/offeredLink.ts`) and puts it in a paste box: the sign-in when
  nothing is signed in, otherwise the sign-in for another server. It waits
  while the sign-ins are restored. Nothing is contacted until Continue.
- **A message's link in a message** (#993) is for moving around the server
  it's shown on: one to any other server is an ordinary link. It's drawn
  from the server's answer to `GET /messages/:id` (`lookUpLinked` in
  `lib/gateway.ts`), kept per window in `GatewayState.linked` like loaded
  history (never in a snapshot) and kept fresh by the message frames. A
  card asks once, and each ask is numbered in `GatewayState.linkedAsking`.
  Whatever could make its answer out of date takes the number away: an
  edit or a delete of the message, leaving or joining a DM, the connection
  going down or coming back, a fresh `ready`. An answer whose number is
  gone is dropped. An edit's frame is the message as it is now, so it is
  kept in the answer's place; when nothing is (a delete, leaving a DM, the
  connection) and no newer ask is out, the drop bumps `linkedEpoch`, so the
  cards ask once more (round 5 of the review). Only a frame or the
  connection takes a number away, so that can't go round by itself.
  Joining a DM and a fresh `ready` also forget what's held and bump
  `linkedEpoch`.
  **There are no background retries, on purpose** (Matt, 2026-12-03, round
  4 of the review): a card the server didn't answer for (busy, not reached)
  stays "A message" until it's drawn again, the connection comes back, or
  `linkedEpoch` goes up. The connection, the session and `linkedEpoch` are
  the key for `wantCards` in `useConversationPane`, so a change in any of
  them makes every row with a link call it again. **A click is separate** (`openLinked`): a message a card holds
  opens without asking; otherwise it asks once, plainly, and uses the
  answer whatever happened meanwhile, keeping nothing. A `404` says the
  message can't be seen, anything else that isn't an answer says to try
  again (unless a card found the message meanwhile), and a server from
  before message links answers `405`, so the link opens in the browser;
  every click asks again until the server has said whether it answers
  message links. Every place a link can be clicked (a message, the message
  of the day, Media) follows it the same way, `followLink`, and says why a
  message's link couldn't be opened where it was clicked, `followSaying`
  (both in `core/messageLinks.ts`). Each place numbers its clicks, and
  anything else it says counts too, so only the newest click's answer is
  said. The message of the day's strip is drawn afresh for each room and
  each message of the day; folding it clears its line, and a click on the
  folded line that fails unfolds it. Opening sends the owner the same
  `open` intent a search hit does.
- **A post's link or a reply's** (#991) is a message's link, drawn and
  followed the same way, with the board's words (`linkedCardWords` in
  `core/chat/linkedCard.ts`). A reply's card names its post, whose title
  only the post's opening has, so a reply held in `linked` brings its
  opening along: `lookUpLinked` asks about it as about any linked message,
  once the reply is held, and again only when the reply's card asks again
  and the opening isn't held. One step only: the opening's own `post_id`
  isn't followed, nor one naming the reply itself, so a server answering
  wrongly (a reply naming itself as its post, or two naming each other)
  can't make the lookup call itself without end. The same frames keep it
  fresh: a new
  title is the opening's `message.update`, and a post deleted whole leaves both
  deleted (`post.delete`). The board's own list (`posts`, `postHeld`) isn't
  used for it, so a card never moves a place in a post or marks a post
  gone. Clicking one is a search hit's `open` with the message, whose board
  branch (`goingTo` in `useConversationPane`) finds the post from the
  message and opens it around it.

## A page nobody can see

On Windows a window's page is drawn by WebView2, which sits in the window as a
child window and is never told when its window is minimized or hidden. Left
alone it draws every animation at full speed for nobody. So the shell tells it
(#594, `window.rs` `page_seen`): a window minimized, or the list hidden in the
tray, sets the WebView's `IsVisible` false; restored, focused while shown, or
brought back from the tray sets it true again. Bringing the list back always
goes through the shell (the tray's Show Linger, a second launch, and a banner
clicked while it was hidden, via `next_show_list`), because the page showing
its own window would leave WebView2 switched off. Focus only counts while the
window is shown: on Windows Tauri's focus event is WebView2's, and switching
off the WebView of a window that has the focus hands the focus to the window,
which wry hands straight back to WebView2. Counted as "seen", that switched the
list in the tray back on at once. Linux's and macOS's engines hear about a
hidden window from the desktop themselves, so the shell does nothing there.

What `IsVisible` false does, measured on a Windows runner
(`client/scripts/windows-hidden-check.mjs`, in the package check): WebView2
switches its own windows off, and the page draws no frames and does no work
for them (`requestAnimationFrame` stops; its main thread's busy time drops to
nothing). It does **not** change `document.visibilityState`, which stays
`"visible"` with no `visibilitychange`, and it doesn't slow the page's timers.
So for the list window:

- **Everything keeps time:** the gateway connections, voice and its talk key,
  and sounds run in the shell; every event from it reaches the page at once
  (the check times it); and the page's own timers (banners' 1.2 s batching in
  `lib/notify.ts`, idle and away in `lib/watchPresence.ts`, sign-in retries,
  card expiry) run as they do when shown.
- **Waits for the window to come back:** whatever waits on a frame. A
  conversation landing on its place, or following a new message to the
  bottom and marking it read (`Conversation.tsx`), finishes once the window is
  shown again, which is right: nobody was reading it.
- **Not "looking" either way:** `lib/looking.ts` and `core/report.ts` ask for
  focus as well as visibility, so a minimized window isn't looking whatever
  `visibilityState` says.

## When something can't be drawn

A throw while React draws takes the whole page down unless something
catches it, and in the list window that's every server's connection, voice
and the conversations beside it. So it's caught twice (#509,
`app/Boundary.tsx`):

- **Each pane** (a conversation, Media or Search, beside the list or in a
  window of its own, and each section of Settings) says it couldn't be
  shown, in its own place, with Try again. Everything around it goes on.
  A conversation's tab showing another conversation draws again by itself.
- **Each window's root** (`main.tsx`) is the last place: the title bar, a
  line saying so, and Reload, which starts the window over. In the list
  window that means signing back in from the keyring and connecting again.

What broke is written to this computer's console, as React writes any error
a boundary catches, and sent nowhere (AGENTS.md hard rule 4). Every time on
screen comes from a server, and one past what a date can hold made the
formatters throw; it now draws as no time (`validTime` in `lib/time.ts`).

## Testing strategy

Every rule is enforced at the lowest layer that can catch it, and every bug
fixed gets a test at that layer.

| Layer | What is proved | How | Runs |
|---|---|---|---|
| Pure logic | view models (grouping people, room activity, DM order), the tab state machine, intents, window keys | vitest | `pnpm test`, CI |
| State across windows | a viewer's state equals the owner's for any frame stream, with reconnects, resumes and any snapshot point | vitest property tests over generated frame streams | `pnpm test`, CI |
| Tokens | one refresh at a time, and viewers never refresh | vitest (`api.test.ts` plus new tests) | `pnpm test`, CI |
| Visual discipline | no raw colors or magic sizes in CSS, and imports only from the shared core | vitest (`discipline.test.ts`) | `pnpm test`, CI |
| Contrast | text tokens and all 16 name colors against every surface | vitest (`contrast.test.ts`) | `pnpm test`, CI |
| Kit geometry and access | the three control heights, centered icons, identical row heights across all 12 faces, aligned names, ellipsis instead of clipping, 24px hit targets, visible focus, accessible names, keyboard roving | Playwright on the kit gallery | Chromium locally; Chromium and WebKit in CI |
| Screens | tabs, the voice bar, the person card, the new-message picker, Settings, driven with a fake store | Playwright on fixture pages | local and CI |
| Several windows | catch-up, borrowed tokens and every intent end to end: two copies of the store in one test sharing an in-memory bus (`core/share.test.ts`), a conversation's own window against a faked shell, owner and server (`tests/fixtures/next-chat-window.html`), and the tabs beside the list in the real list window, with its size faked (`next-side.spec.ts`) | vitest; Playwright | local and CI |
| Real WebKitGTK and WebView2 | the packaged app starts and draws its list at every interface size, and plays sound | `scripts/linux-next-check.mjs`, `client/scripts/windows-next-check.mjs`, the packaged audio checks (`docs/packaged-audio-checks.md`) | CI's package check |
| Real windows, signed in | real windows and title bars, fonts, typing latency, scrolling, several windows at once, against a real server | a `tauri-driver` desktop check under Xvfb (T-1820, not built yet) | local, before a release |
| Real world | the release checks on real computers and networks (`docs/tasks/release-checks.md`) | people | when their area changes |

**Performance budgets**, measured in the real Linux app:

- Typing never runs ahead of the letters (#169).
- Scrolling holds steady frames (#170).
- A new window draws within a few hundred milliseconds.
- Memory per extra window is recorded, not guessed.

Numbers go in `system.md` once they have been measured.
