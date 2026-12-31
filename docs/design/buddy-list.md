# The Buddy list design

**Status: built, and the app from 0.4.0.** Matt picked this design on
2026-09-25, and it was built the same week as M15 (#198) in
`client/src/next/`. `system.md` is how it's built; this page is what it is and
why.

It came out of #101's design exploration. Seven other directions were tried and
dropped. The prototype it started from is on the `design/buddy-list` branch.

![The list and two conversations](buddy-list/buddy-list-1-desktop.webp)

## Agreed on 2026-09-25

- **Keep the prototype's look and feel exactly:** the colors, type and spacing,
  and how fast and snappy it feels.
- **The buddy list is the app.** It is Linger's own window, not a page in a
  browser. Conversations open beside it in the same window (#337, below), or
  each in a real window of its own.
- **Linger draws its own title bars in every window,** so the look is the same
  everywhere. The operating system still moves, snaps, resizes and tiles them.
- **Tabs are the default everywhere, Hyprland included.** ~~The first room you
  open gets a chat window, which Hyprland tiles beside your list.~~ Since
  2026-09-30 (#337) the rooms you open are tabs beside the list, in the list's
  own window. Any tab can be popped out into its own window. "Each in its own
  window" is a setting you turn on.
- **Linux and Windows first.** No Mac version for now.
- **No avatars.** Nobody has a picture, you included. Identity is the styled
  name and the colored dot.

## Decided on 2026-09-25, from what was built

- **Names on their own line, once per run** (decision 9, changed on
  2026-09-28 by #295). A run of messages starts with the name on a line of its
  own, with no colon, and every message's words sit 16px in from it, so all of
  them start on one edge whoever wrote them. A reply starts a new run, with the
  message it answers quoted just above the name.
- **Away everywhere** (decision 14). The one Away button sets you away on every
  server you tick. A server that refuses or is offline says why under its own
  name, and the others still go away.
- **Signing in lives in the list window** (decision 16). Signed in nowhere, the
  list opens on the paste box. "Add a server", in Settings → Servers (or next
  to Sign out with one server), shows the same screen there, with a way back,
  and every other server stays connected.
- **Media and Search open in windows of their own** (decision 15), from the
  foot of the list, as in the prototype. A search hit or a media tile opens
  its conversation at that message. **Since 2026-09-30 (#337)** they open as
  tabs beside the list, like a conversation, and in windows of their own
  only when everything does; either can pop out and come back.
- **A server's color is its host's accent** (decision 18), the same for
  everybody. Each person's own color is their name's, chosen per server in
  Profile. A newcomer starts on the color the fewest people there wear, so a
  big server isn't a room of gray names. The palette stays at 16 colors;
  gradients and fonts are what keep sixty people apart, so Profile should
  make them easy to find.

## Decided on 2026-09-26

- **Push-to-talk** gets a key picker in Settings → Sound & Voice, Right Ctrl by
  default, so the Ctrl shortcuts never open the microphone. Open mic stays the
  default (decision 6).
- **Who's talking**: the voice bar's chip lights in the lamp and the speaker
  beside a name moves, as built (decision 7).
- **Drafts** are kept per conversation, across closing a tab and restarts
  (decision 11). **Clicking a banner** opens its conversation at the message
  (decision 20).
- **Dark only** at first (decision 2); themes since #964 and #965, light
  ones too. **Message fading** stays (decision 10);
  the 80ch line width went in #334, and a message's words now run to its time
  column. **Window sizes** stay as built (decision 19).
- **Empty places** get one quiet sentence each (decision 17).
- **Arrival cards** ("Callie came into #general") are on by default and quiet:
  they never take focus, and stay silent in quiet hours and on a Quiet server
  (decision 13). The **door chime** is the first step toward personal entrance
  sounds: one shared chime, off by default, at most once per 5 minutes per
  listener (decision 12). Personal entrance sounds were cut on 2026-11-28
  (`docs/decisions.md`), so the door chime stays as it is.
- **Many rooms**: past eight, rooms with nobody in them and nothing new fold
  under "More rooms", in the host's order, with no number (decision 22).
- **"4:52 AM there"** is skipped for now (decision 3).
- **The old gaps get fixed** (decision 21): a Pin action; a slow server no
  longer holds up the others at startup; and **being in a DM shows as
  "around" to everybody**, its own people included. Nobody sees that you're
  DMing, let alone with whom.

## Decided on 2026-09-30: places and people (#351)

Matt found the DMs and People sections fragmented. Put into words: the list
was sorted by what Linger stores (rooms, DM conversations, members), not by
how you think of your friends (places and people). So every friend was in it
twice, a DM row with a dot and a plain name and a People row with their
styled name and status, looking different and doing different things when
clicked. Mockups at real size compared three ways out; he chose the first:

- **One row per friend.** A one-to-one DM has no row of its own; it lives on
  its person. Their row is lit while they've written something you haven't
  read.
- **The people you're talking to come first** in each group: whoever wrote
  to you, then whoever you've talked with most recently, then everyone else.
  On a server of 50 or 60 (#197) the people you DM don't sink.
- **Clicking a friend opens them beside the list:** their card on top, your
  conversation underneath. Hovering shows their whole status. Opening another
  person replaces a tab you haven't typed in, so looking around doesn't pile
  up tabs.
- **Group DMs sit with the rooms,** after the server's own, marked by their
  people's dots: a group DM is a small private room. The + on Rooms starts one.
- **Not taken:** keeping DMs but only while something's live (every friend
  still twice exactly when it matters, and rows coming and going under you),
  and DM rows that show the last line (still twice, and private words on the
  screen pull at you like an inbox).

## Decided on 2026-10-06: raid night (#197)

A guild's raid is about fifty people in one voice room, on a server of sixty. Mockups at
real size (linked from #197) compared two voice bars and three lists; Matt chose:

- **The voice bar keeps six seats in a big room:** you, then whoever just talked, lit
  while they talk. A seat changes hands only when somebody new talks, so nobody moves
  while they talk. Everybody is a small dot under the seats, ringed while they talk,
  and the dots open everyone by name with a search box. Six or fewer, it's as before.
- **The voice line in a conversation** does the same in your own room. In a room
  you're not in, it shows the people you talk to first.
- **On a big server, People is the people you talk to**, and everyone else folds under
  "Everyone else". The room's own row is what shows a full raid: up to sixteen dots.
- **One line per person** is a choice in Settings → Appearance.

## The idea

Friends don't need Discord's four columns; they need a buddy list. The
spec already calls name styling "the AIM feature" and the status "the AIM away
message". This goes all the way: the main window is a tall list of your
friends, and conversations open beside it.

It fits either way of working. Keep it minimal, with one slim list at the edge
of the screen, or fill the screen with rooms side by side.

## The prototype

The clickable prototype (plain HTML and JavaScript, no server) was built on
the `design/buddy-list` branch, since deleted. Its last version is at
`7cf4e9b:client/prototypes/buddy-list/`, in git's notation for a path at a
commit, with its switches (`?tabs`, `?servers`, `?still`) described there. The real client
replaced it on `main`; the screenshots on this page are from it.

## The look

It takes its colors from the logo, a lamp-lit porch at night:

- **Surfaces:** night blue.
- **Lamp amber:** for the few things that matter, such as the primary action
  and "you left off here".
- **Cyan:** a faint outline on the focused window, like the logo's sign.
- **Labels:** Departure Mono.
- **Message text:** always a plain sans.

People show a marker in their own palette color, next to their name in its
own styling. There's one marker per state, all the same size:

- **here:** a solid dot;
- **idle:** 💤, in their color (#259);
- **away:** a small crescent moon;
- **offline:** the dot, dimmed. In the list their name loses its color too:
  a dim grey in their own face, with no gradient, glow or shimmer, until
  they're back (#274).

The words ("away", "last here yesterday") are in the row and in tooltips and
screen-reader labels, so nothing relies on the shape or the color alone.

Every row in the list shares one marker column: a room's `#`, a DM's people,
a person's marker. So names line up down the whole list. A group DM's people
share that column too, arranged inside it. Rows have a fixed line height, so a
name set in a big serif or a small pixel face never changes the spacing.

**The small mark** is the porch door with the light on
(`assets/logo/linger-door.svg`, chosen 2026-09-25): an arched door in the
sign's cyan, its window lit amber, and the lamp-lit step under it. The porch
picture can't be read at the 16–20px the mark gets; its door can. The title
bar draws it from tokens (`app/LogoMark.tsx`), and the tray icon is the same
drawing (`src-tauri/icons/tray.png`). In voice it carries a badge in its
lower right (#601): the kit's `mic` on the lamp while your microphone is on
(`linger-door-voice.svg`, `tray-voice.png`), and `micOff` on grey while
you're muted or deafened (`linger-door-muted.svg`, `tray-muted.png`). At
16px the microphone is mush and the badge's colour carries it; the tooltip
says it in words. Four earlier pixel-drawn tries (a pixel
"L", the logo's three dots, the lamp, the word) were turned down. The app
icon is still the porch picture the friend group chose.

## The buddy list

From top to bottom, for each server:

1. **You:** your styled name (smaller when it needs to be, to fit beside the
   button, #1018), where you are, your status (click to edit), and an
   **Away** button. It opens an AIM-style away-message editor with your bank
   of six away messages, each with a × to take it out (#708). There is no
   picture. Click your name to see your own card (below).
2. **Rooms,** right under you, because they're where the activity shows:
   - the room's name, bold when something new arrives (weight only, no number);
   - the dots of who's in it;
   - moving sound bars while voice is on.

   Click a room to open it.

   Your **group DMs** come after the server's rooms, above "More rooms"
   (#351): a group DM is a small private room. Each is named by who's in it, with their dots in the
   marker column; one with something new is lit and goes first, then the one
   spoken in most recently (#248). The **+** on the Rooms heading starts one
   (see below).
3. **People:** everyone on the server in one list, not grouped by room, since
   the rooms above already show who's where. Your one-to-one DMs live here,
   on their people (#351): there is no DMs section.
   - **You're one of them** (#1129, SPEC §4.13), in the same groups and the same
     order. Your row opens your DM with yourself, made the first time. It's never
     lit, and has no Knock: pointing at it shows only the small card button, which
     opens your own card. Its header is your card, with no Knock and no voice.
     Your dot isn't among a folded server's dots, which are your friends.
   - People who are here come first, whether they're in a room or around.
   - Then **Away**, with their away messages. In this design they're the stars.
   - Then **Offline**. Away and Offline have the same small heading with a
     caret: Away starts open, and Offline starts folded with "show". There are
     no counts anywhere.
   - **In each group, the people you're talking to come first:** whoever has
     written to you and you haven't read yet, then whoever you've talked with
     most recently (by the newest message in your DM, yours or theirs), then
     everyone else as before. On a big server the people you DM stay at the
     top instead of sinking in a sea of names.

   Each row has their dot, their styled name, one line of status or away
   message, and a faint note on the right: "in #general", "around" or "last
   here yesterday". An offline person's name is a dim grey rather than their
   colors, so the Offline group reads as nobody home.

   - **On a big server** (#197), more than twelve people here or away: only the
     people you talk to show, here then away, and everybody else folds under
     **Everyone else**, which starts folded and says "show". You don't count toward
     the twelve, and your own row always shows. A full room shows in its
     own row instead, with up to sixteen dots.
   - **One line per person** (#197), a choice in Settings → Appearance: every person's
     row is one line, their status in a tooltip when you point at them.

   **Somebody who has written to you is lit:** their row gets the lamp's soft
   fill and thin edge until you've read it (#291), even inside a folded Away
   or Offline group, and a folded People heading is lit while one is. A DM
   with somebody no longer on the server stays with the rooms, since there's
   no row of theirs for it to live on.
4. **Media and Search** at the bottom.

![A person's card, with Message and Knock](buddy-list/buddy-list-13-person-card.webp)

**Click someone (or press Enter) and they open beside the list** (#351): a
tab with **their card on top and your conversation underneath**, one Jules,
one click. The card part holds:

- their styled name, and where they are;
- the status in full, in their own face;
- their fields: what they're listening to, reading, playing, or anything
  they labelled themselves, with web addresses as links (#270);
- **Knock**, and voice.

With "Each in its own window" on, they open in a window of their own instead.
**Hovering a row shows their whole status**, for a look without opening
anything, and the small Knock button. **A tab opened from the list is a
preview:** its label is in italics, and the next person you open takes its
place, so looking around doesn't pile up tabs. Typing in it, or opening that
person another way, keeps it.

A knock makes their row wiggle, and the button says "knocked" for three
seconds. Offline people can't be knocked. The card on its own still opens
from a name in a conversation or the voice bar (PPL-5), with **Message** and
**Knock**, and a knock from a row that doesn't go says why on it.

**Your own name opens your own card** (#271), at the top of the list and on
your messages in a conversation. It is the same card friends see, not a
look-alike, so it can't drift from what they see: your presence and where you
are, your status or away message, and your fields, following plain names like
everyone's. A quiet line at the top says "This is how friends see you", and
**Edit profile** (Settings → Profile) takes the place of Message and Knock.

![The new-message picker](buddy-list/buddy-list-12-new-dm.webp)

**Starting a group.** The **+** on the Rooms heading opens a small picker
(#351; it was the new-message button on the DMs heading):

- **Choosing:** pick one person, or up to seven for a group, since a DM holds
  two to eight people, you included. There's a search field, and each person
  has their dot, styled name and status.
- **The same people twice** opens the same DM (SPEC §4.13), and the picker says
  so before you confirm.
- **A new set of people** makes a new DM.
- **Keyboard:** Enter picks the first match, and Backspace removes the last
  person you picked.

**Arrivals** show as small cards at the corner of the screen, like AIM's door
sounds. A very quiet door chime can go with them. Both are switches in
Settings: the cards are on and the chime is off to start.

| The away message | The list alone at the edge of the screen |
|---|---|
| ![](buddy-list/buddy-list-2-away.webp) | ![](buddy-list/buddy-list-4-edge.webp) |

## Conversations beside the list

**Decided (Matt, 2026-09-30, #337):** the list is the one core window, and
conversations unfold out of it. It began as a friend's ask (dock the chat
window to the list so they move as one) and became the design: one real
window moves, snaps, minimizes and tiles as one on every desktop, Wayland
included, and it looks nothing like Discord's fixed columns. It replaced the
separate chat window of tabs, which had been the default.

A setting in Settings → Windows chooses how conversations open: **Beside your
list, in one window** (the default) or **Each in its own window**. Switching
moves whatever is open straight away.

- **Opening a room or DM unfolds the window** to the right by the
  conversation's width (leftwards where its screen ends) and adds a tab, or
  shows it if it's already open. The list keeps its width. A maximized
  window, or one a tiling desktop sizes, keeps its size, and the
  conversations fit what they get.
- **The line between the list and the conversations drags** (Matt,
  2026-09-30): wider list, narrower conversations, the window the same size.
  The arrow keys move it too, and Enter or a double press puts it back to
  340. The width is kept, and it's the width folding goes back to. The list
  goes 300–560 wide and the conversations keep at least 420; a narrower
  window squeezes the list before it gives the conversation the window.
- **The fold button (◧) is at the conversations' left edge**, in their title
  bar. It folds the window back to just the list and keeps the tabs; folding
  takes that button away, so a second click can't land on the list's close
  button. Folded with tabs kept, the list's title bar has a button beside the
  gear that brings them back: a neutral one, not the lamp (Matt, 2026-09-30:
  amber read as a notification, since it's what a DM nobody has read is lit
  in). Closing the last tab folds it too.
- **Too narrow for both** (a narrow tile, a small screen), the conversation
  takes the window, and ◧ goes back to the list.
- **One title bar across the window:** the list's (mark, name, gear) over the
  list, the tabs over the conversation, pop-out and close at the far right.
  A press anywhere on either moves the window.
- A tab goes bold when something new arrives in it, with no number.
- Tabs can be dragged to reorder them. The pop-out button makes the showing
  tab a window of its own, with **Back beside your list**.
- Ctrl+Tab, Ctrl+W and the rest move between tabs and close them.
- Each is kept on this computer: the tabs, whether it was folded, and how
  wide the list and the conversations were, so each comes back as it was.

![Tabs, reading #listening-room while in voice in #general](buddy-list/buddy-list-8-tabs.webp)

**Windows** suit a tiling desktop like Omarchy: each conversation is a real
window, and Hyprland lays them out by itself. The prototype's **Tile** control
(or the T key) previews that. With conversations beside the list, Hyprland
tiles the one window, which fills its tile.

![Windows, tiled, with a knock landing on Dave](buddy-list/buddy-list-3-tiled.webp)

Conversations are compact either way. Names sit inline (`Eli: A bit of
Khruangbin…`), which suits smaller windows.

## Voice belongs to the room, not the tab or window

- **You stay in voice.** If you're in voice in #general, you can read
  #listening-room, close #general's tab, fold the conversations away or close
  a conversation's own window, and you stay in voice.
- **Only Leave, or moving voice to another room, ends it.** You are in voice in
  one room at a time, across every server.
- **Mute, Deafen and Leave are always in reach** in a voice bar at the bottom of
  the buddy list, which is always open, and on the voice line of the room you're
  in voice in (#216).
- **A big room fits the bar** (#197). Past six people the bar shows six seats, you and
  whoever just talked, two lines of three, and everybody as a dot in their color under
  them, ringed in the lamp while they talk. A new talker takes the seat of whoever
  spoke longest ago, so nobody moves while they talk. The dots open everyone by name,
  with a search box; picking somebody opens their volume.
- **A conversation's voice strip shows as many people as fit its one line**
  (#745), then "and others", and recounts as the window changes, or as a
  chip's width does when a name's face arrives late (#775). In a big room
  you're in, that's you and as many seats for whoever just talked as the widest
  names among them would fill, so how many never changes while people talk.
- **Somebody's volume opens from their chip** in the voice bar, over it, and
  on the strip of the room you're in voice in, under it (#747). There "and
  others" opens everyone by name, as the bar's dots do. In a room you're not
  in voice in, the chips open nothing (Matt, 2026-10-30: you can only click
  once you've joined). On the phone the volume and everyone rise from the
  bottom, as its menus do, and each chip takes a tap a thumb's height: the
  strip's whole height, and in the bar the lines of chips stand apart to make
  room.
- **The tab of your voice room** shows moving sound bars.
- **Other rooms offer "Move voice here"** (or "Talk here instead" when they're
  quiet), so moving is never mistaken for a fresh join.

Today's app already keeps you in voice while you read another room (SPEC §5.6);
Matt confirmed it in the real app. The design keeps that rule.

## Settings

![Settings, trying a new look in Profile](buddy-list/buddy-list-10-settings.webp)

Settings is its own window, opened from the gear at the top of the list or
with Ctrl+,. A sidebar splits it into sections. **Settings must cover
everything today's app has.** This is today's settings panel and host panel,
regrouped, plus the new choices this design needs:

- **Profile:**
  - **Who you are:** display name and username.
  - **Your status:** status line, up to three fields (each a label picked
    from a list or typed, and a value; #270), and away message. There is no
    status picture (#269).
  - **Make yourself at home:** your name's font, weight, italic, one color or
    two blended, effect, and your message font, with a live preview. Saving
    changes your name in the list and in every conversation.
- **Appearance:**
  - the theme, in a drop-down with a small picture of each in its own colors
    (#964, #1102);
  - interface size, with a preview;
  - evening warmth;
  - use plain names and message fonts (this one works in the prototype);
  - one line per person in the list (#197).
- **Windows** (new): conversations open as tabs or windows (this works), and
  what closing the list does: keep Linger running in the tray, or quit.
- **Sound & Voice:**
  - one sound volume for all of Linger's own sounds, from silent to 400%
    (#234);
  - mute all notification sounds;
  - quiet hours, from and until in half-hour steps;
  - each chime with a Play preview: voice, mute and deafen, DMs, room
    messages, knocks;
  - **arrival cards** and **door sounds** (new);
  - microphone, speakers, and push to talk with its key.
- **Notifications:** desktop banners for mentions, plus "always notify me when
  this person posts", everywhere or in chosen rooms.
- **Account & App:** password, adding another device (a code to scan or type,
  and the question before it's let in, #1086, with the server's address and
  your username to sign in with a password instead, and Copy address, #1059), where you're signed in (each device by its kind and dates, with
  Sign out on every one but this, #1085), take everything with you (the export), updates, starting Linger
  when you sign in to the computer (new, #228, off unless turned on), and
  signing out.
- **Servers** (with several servers): for each server, who you are there,
  where to sign in to it elsewhere (#1059), Quiet, Own window, its place in
  the order, and signing out of it. Also Add a server. A saved server Linger
  hasn't reached since it started is listed too, and counts toward several:
  its address, "Can't reach it yet. Linger keeps trying.", Copy address (and
  where that address works, for a home network or this computer's own), its
  place, and signing out of it, so one that has shut down doesn't stay at
  the foot of the list forever (#1040).
- **Hosting** (for the host, with the server's name under the label):
  - **Rooms:** make a room, and change the order, names and topics, or archive
    one.
  - **Invites:** good for one person, five people or anyone; expiring after a
    day, a week or never; plus the links you've made.
  - **People:** members, removing someone, and letting someone back in.
  - **Server:** its name and its accent color.

Two things changed on purpose from today's wording. The host's room list, once
"The Rail", is now "Your rooms, in order", because there is no rail. Desktop
notifications have a section of their own instead of sitting under Sound &
Voice.

## Several servers

![Three servers in one list](buddy-list/buddy-list-5-servers.webp)

- **One list, each server a section,** like AIM's buddy groups. Inside each
  are its rooms, DMs and people, in the order above. You choose the order of
  the servers, and it never reshuffles by activity. A long server's header
  stays pinned while you scroll through it.
- **Every server starts folded** when Linger opens, so the list shows all
  of them at once, and you open the one you want. What you open or fold
  stays that way until Linger closes. The first server used to open by
  itself and push the others out of sight (#712).
- **A server opens the way you left it** (#1113). Fold People inside it, fold
  the server, and People is still folded when you open it again. That goes for
  every heading, folded or opened, each server keeps its own, and like the
  servers they're held until Linger closes. One you haven't touched opens with
  Offline, More rooms and Everyone else folded.
- **A folded server still shows its lights.** The header carries:
  - the server's color;
  - its name, bold when something inside is new;
  - the dots of who's on right now;
  - one plain line, like "#raid-night in voice · room for one more" or
    "☾ 4:52 AM there · quiet · Rui's up".

  There are no numbers.
- **Far-away servers show the time there.** The host sets the server's time
  zone once, so it isn't anyone's personal location.
- **A different you on each server.** Each server is its own account, because
  Linger has no account that spans servers. You might be Matt at home and
  Lamplighter in the guild, styled differently, with a status per server.
  - The top card keeps only what's true everywhere: you, and Away.
  - An open server's line says who you are there only when it's news: your
    status or away message there, or a name that isn't the top card's
    (#719). Matt on every server needs no line under each.
  - Settings changes one server's you at a time, picked at the top of its
    sidebar, and each server's menu has **Edit your profile here** (#719).
  - A friend on two of your servers appears twice, not linked, on purpose.
- **Away goes everywhere, with a choice.** The away editor has a checkbox per
  server.
- **Each server has a small menu,** and the same choices are in Settings →
  Servers:
  - **Quiet:** no chimes, no bold and no arrival cards for that server. Knocks
    still get through.
  - **Own window:** the server pops out into its own list.
- **Every conversation says where it's from.** A stripe in the server's color
  and a server tag mean two rooms called #general can't be confused.

| Raid night: the guild in its own list, tiled | Most days: every server folded |
|---|---|
| ![](buddy-list/buddy-list-6-raid-night.webp) | ![](buddy-list/buddy-list-7-edge-servers.webp) |

![Settings → Windows, tabs from three servers, and one popped out](buddy-list/buddy-list-9-tabs-setting.webp)

## Rules it changes

Building it means rewriting SPEC §5 and parts of §3 in the same change. It
breaks these current rules:

- **Surfaces** are night blue instead of cool gray (§5.3).
- **Windows and panels** get rounded corners and soft shadows (§5.1).
- **The three-column layout** gives way to a list plus conversation windows
  (§3).
- **Names sit inline** before the text, not above it (§4.7).
- **Labels** use pixel-style faces (§5.2).

The principles don't change:

- no counts or badges;
- new activity shows as weight only;
- nothing about which apps anyone has open;
- no telemetry;
- no avatars;
- the same vocabulary.

## What building it would take

- **A small real slice first,** per #101's method: the list, one room as a tab,
  the message box and the voice bar. Use it for a while before spreading it.
- **Real windows.** Tauri can open several windows, but the connection to the
  server has to live in one place and feed all of them.
- **Title bars.** Linger draws its own in every window, with the system still
  moving, snapping and tiling.
- **Voice keeps running** with its room's tab or window closed.
- **Window positions and open tabs are remembered.** What closing the list does
  follows the setting in Settings → Windows.
- **Every setting today's app has** comes across, as listed under Settings.
- **The contrast test** needs the new backgrounds added, so all 16 name colors
  still pass on them.

## Open questions

- **The small logo.** Now the lit door (above, 2026-09-25). Matt can still
  change it.
- **Closing the list.** Decided on 2026-09-25: it keeps Linger running in the
  tray, and Settings → Windows can make it quit instead.
- **New DMs.** A new DM only turns its row bold. AIM popped a window open, which
  is the kind of obligation Linger avoids, but some people will miss it.
- **Many rooms.** The narrow list suits three to six rooms per server, not
  fifteen.
- **Big groups.** Voice rooms hold 60, through the host's server, and the voice bar
  and the list were made to fit a raid of fifty on 2026-10-06 (above). Servers of
  more than sixty haven't been tried.
