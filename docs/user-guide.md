# Install and use Linger

Linger is a small, private place for a group of friends to hang out. Somebody
you know runs the server; you install the app and connect to it.

**Joining for the first time? Ask your host for an invite link.** A server
address alone takes you to sign-in; it cannot create an account. If you are
setting up a new server yourself, keep the private setup link from the
[host guide](host-guide.md). Install the app on your own computer, not the VPS.

---

## Installing Linger

Open the [latest release](https://github.com/itsMattGuenther/Linger/releases/latest),
expand **Assets** if needed, and download **one** file from this table. The
current installers are for 64-bit Intel/AMD computers (`x64`, `x86_64` and
`amd64` mean the same thing here, including Intel PCs).

| Your computer | Download and next step |
|---|---|
| Windows | File ending in `x64-setup.exe` → [Windows](#windows) |
| Ubuntu, Debian, Mint | File ending in `amd64.deb` → [Linux packages](#linux-packages) |
| Fedora or openSUSE | File ending in `x86_64.rpm` → [Linux packages](#linux-packages) |
| Omarchy or Arch | Nothing to download → [Arch and Omarchy](#arch-and-omarchy) |
| Any other Linux | File ending in `amd64.AppImage` → [AppImage](#linux-appimage) |
| An Android phone | File ending in `android-arm64.apk`, on the phone → [Android](#android) |
| An iPhone | Nothing to download: [Linger in the App Store](https://apps.apple.com/app/id6824955246), on the phone → [Getting in](#getting-in) |

You do **not** need `.sig`, `latest.json`, or the source-code ZIP/tar files.
The `.msi` is an alternative Windows installer, not an extra required download.
There are no macOS or ARM desktop installers yet. The iPhone app is in the
App Store: search for Linger, or open
[its page](https://apps.apple.com/app/id6824955246) on the iPhone. It needs
iOS 15 or later, and updates through the App Store. Linger is for people 13 and older:
where a law makes the phone's store share your age with apps, the phone app
asks it, and keeps the answer to itself. Its words grow with the iPhone's
**Text Size** (in Settings, under Display & Brightness), and with the **Text
size** in Linger's **Settings → Appearance** on top of it.

### Windows

1. Open the downloaded `.exe` and follow the installer.
2. If SmartScreen says **Windows protected your PC**, check that the file came
   from the official release linked above. Our installer is not code-signed.
   If you choose to continue, use **More info → Run anyway**.
3. Open **Linger** from the Start menu. Use that same entry to reopen it later.
4. Continue to [Getting in](#getting-in).

### Arch and Omarchy

Linger has its own package for Arch-based systems. You set it up once, and
after that Linger updates with the rest of your system: **Update** in the
Omarchy menu, or `sudo pacman -Syu`. It is also faster than the AppImage on
many computers, because it uses your system's WebKit, which can draw with the
graphics card (the AppImage's older copy often can't).

Open a terminal and paste this line:

```bash
curl -fsSL https://raw.githubusercontent.com/itsMattGuenther/Linger/main/packaging/arch/setup.sh | bash
```

It asks for your password once. It trusts Linger's package signing key,
adds Linger's package repository to pacman, installs Linger, and removes the
menu entry an old Linger AppImage left behind. Then open **Linger** from your
application menu and go to [Getting in](#getting-in). You stay signed in if you
used the AppImage before; you can delete the old `.AppImage` file.

If you'd rather see each step, this is all the script does:

```bash
curl -fsSLO https://github.com/itsMattGuenther/Linger/releases/download/arch/linger.asc
sudo pacman-key --add linger.asc
sudo pacman-key --lsign-key A539799132574CE3EB51B01AB5FA9838135B10DF
printf '\n[linger]\nServer = https://github.com/itsMattGuenther/Linger/releases/download/arch\n' | sudo tee -a /etc/pacman.conf
sudo pacman -Sy linger
```

To remove it later: `sudo pacman -R linger`, then delete the `[linger]` lines
from `/etc/pacman.conf`.

### Linux AppImage

An AppImage is the app itself, not an installer. Open a terminal on **your own
computer**, paste these two lines, and press Enter. This example uses version
`0.3.0` saved in `Downloads`; substitute your actual filename if it differs.
Filenames are case-sensitive on Linux. Older downloads start with `linger`;
newer builds may start with `Linger`. Match the name in Downloads exactly.

```bash
chmod +x ~/Downloads/Linger_0.3.0_amd64.AppImage
~/Downloads/Linger_0.3.0_amd64.AppImage
```

The first line allows it to run; the second opens the window. You can close
the terminal after that — Linger keeps running. The first launch also adds
**Linger** to your application menu; use that to reopen it. You can still
start the same file from a terminal or the file manager. No Docker commands
are needed on your computer.

**No window?** Use [AppImage troubleshooting](#appimage-troubleshooting) below
for FUSE or graphics errors. Once the window opens, go to [Getting in](#getting-in).

### Linux packages

Open a terminal on your own computer and run the command for your distribution.
Replace the example filename with the one you downloaded.

Ubuntu / Debian / Mint:

```bash
sudo apt install ~/Downloads/Linger_0.3.0_amd64.deb
```

Fedora:

```bash
sudo dnf install ~/Downloads/Linger-0.3.0-1.x86_64.rpm
```

openSUSE:

```bash
sudo zypper install ~/Downloads/Linger-0.3.0-1.x86_64.rpm
```

Open **Linger** from your application launcher, now and whenever you want to
reopen it. Then go to [Getting in](#getting-in).

### Android

The phone app is on the release page from 0.4.8, until it's in the Play
Store. It's for seeing who's around and answering them: rooms, DMs, your
status, media, search, pictures and voice messages. From 0.5.1 it joins voice
rooms too, with the phone's own microphone or a headset's. The first time you
press **Join**, Android asks whether Linger may use the microphone, unless
you already let it for a voice message.

**Notifications** (from 0.5.5) are off until you turn them on, server by
server: **Settings → Notifications**, or hold a room's name in the list and
tap **Turn on notifications**. Android asks once whether Linger may show
them. Then each kind has its own switch: **Mentions** (somebody names you),
**DMs**, **Knocks** and **People you follow**, and **Only mentions** turns
off all but the first in one tap. Rooms and boards stay quiet unless you
choose one: hold its name and pick **When it wakes up** (its first message
after an hour with none) or **Every message** (one at a time: the next
replaces the last, and the room stays quiet until you read it or 15 minutes
pass). Tapping a notification opens that conversation, or a board's post at
the reply. There's never a number on the icon.

Nothing arrives while Linger is open on the phone, or while you're using it
on another device; idle or away there, the phone hears it. Each kind is also
its own channel in Android's settings for Linger, so the phone can silence
one, and Do Not Disturb holds them all. Notifications travel through Google
and Linger's relay encrypted, so neither can read them; a server's host can
turn them off for that server. Signing out of a server stops its
notifications. They need Google Play services, which almost every Android
phone has.

The other thing it shows is while you're in voice: a silent line, *In voice
in #general*, with **Mute** and **Leave**, which is what keeps the call going
with the phone locked or in your pocket. It never makes a sound, and it goes
when you leave. Android 13 and later ask once whether Linger may show
notifications; if you say no, the call still works.

It doesn't zoom with two fingers, as a web page does, but a photo you open
does: pinch it, drag it about, or double-tap to zoom in and back out. To make
its words bigger, turn up your phone's **Font size** (in Android's Settings,
under Display), which Linger follows, or choose a bigger **Text size** in
Linger's **Settings → Appearance**, which goes on top of it. Together they
go up to twice the usual size.

**Sharing to Linger.** In another app (your photos, a file), tap Share and
pick **Linger**. On Android, Linger opens on your conversations: tap one, and
what you shared waits in its message box until you send it. On an iPhone,
Linger's own window rises inside the share sheet, and you stay where you were:
add a message if you like, tap a room or a person (the ones you shared to last
are at the top, and the box above them finds the rest), and tap **Send**. It's
posted there and then, and the window closes once it's sent. If Linger isn't
in the row of apps, scroll to the end, tap **More** and turn it on. Linger
takes pictures, videos and files, up to ten at a time; words and links can't
be shared to it, so copy and paste those instead.

1. On the phone, open the
   [latest release](https://github.com/itsMattGuenther/Linger/releases/latest)
   in Chrome, scroll to **Assets** (tap it if it's folded up), and tap the file
   ending in `android-arm64.apk`.
2. Chrome may say the file **might be harmful**: tap **Download anyway**. It
   says that about any app that isn't from the Play Store.
3. Tap **Open** when it's downloaded (or find it in the **Files** app, under
   **Downloads**). Android says it isn't allowed to install unknown apps from
   this source: tap **Settings**, turn on **Allow from this source**, and tap
   back.
4. Tap **Install**. If **Google Play Protect** asks, it's because it hasn't
   seen this app before: tap **More details**, then **Install anyway** (or
   **Install without scanning**).
5. Open **Linger**, then continue to [Getting in](#getting-in): paste the
   invite link from your host, or your server's address if you already have
   an account.

**It doesn't update itself.** For a new version, download the new `.apk` from
its release page and install it over the old one. You stay signed in.
**Settings → Account & App → This Phone** says which version you have. Every
release is signed with the same key, which is what lets it install over the
last one. If Android says **App not installed** when you try (older Android
says the app "conflicts with an existing package"), the Linger on your phone
didn't come from this project's release page: a test build, usually. Uninstall
it and install the new one. That signs you out once.

## Getting in

For a **new member**:

1. Ask the host for an invite, such as `https://linger.example.com/invite/CODE`.
   Opened in a browser, it shows a page with the server's name, where to get
   Linger, and a **Copy** button for the link.
2. Paste the **whole invite link** into **Server or link** and press **Continue**.
   Do not remove the invite code or anything after `?`. If Linger is already
   installed, **Open in Linger** on that page does the pasting for you: Linger
   comes forward with the link in the box, and you press **Continue**. If
   nothing happens (your browser may ask first, or your Linger is older than
   that button), copy and paste it instead.
3. Choose a username, display name, and password of at least eight characters,
   then join the server. You type the password twice, so a typo can't lock you
   out; the eye at the end of the box shows what you typed. These are new
   credentials for this server, not your Windows, Linux or GitHub password.
4. **You're in.** Linger shows a short note once: the server's name, its address and
   your username. Press **Copy it** and send it to yourself, for when you add your phone
   or a new computer. Your password isn't in it. Then press the button that goes to
   your server. Missed it? **Settings → Account & App → Add Another Device** shows the
   address and your username at any time.

**Already have Linger on another computer or phone?** You don't need your address,
username or password:

1. On the device that's signed in, open **Settings → Account & App → Add Another
   Device** and press **Show a code**.
2. On a new phone, point its camera at the square and open the link. If the phone
   doesn't have Linger yet, the page says where to get it. Install it, come back to the
   page, and press **Open in Linger**, then **Continue**. On a new computer, or if
   that does nothing, type or paste the link where Linger asks for a server. It looks like
   `linger.example.com/add/k7qf-m2xd`.
3. The new device shows a two-digit number. Look at the first one: if it shows the
   same number, press **Let it in**. If it doesn't, press **Don't allow**.

You can close Settings while the new device gets Linger. Open **Account & App** again to
say yes: the question is there.

A code works once, for 15 minutes, and lets nobody in until you say yes. The server
and both devices need an up-to-date Linger: an older one asks for your password
instead.

**Told another device has already used that code?** Somebody else got there first. Press
**Don't allow** on the device that shows the question, then make a new code.

**Signing in with your password instead?** Enter the server address, such as
`linger.example.com`, then sign in with that server's existing username and
password. You don't need a new invite: an invite makes a new account.
Linger always connects securely, so `http://` or `https://` in front of the
address makes no difference.

Don't have a signed-in computer or phone with you? Look for the note you kept when you
joined: it has the address and your username. Without it, anybody on your server can
tell you the address. The host can also send you a sign-in link, which lets you choose a
new password.

Don't know the address? On a computer or phone already signed in, open
**Settings → Account & App → Add Another Device**. It shows the address and
your username, with a **Copy address** button. With several servers, each
one's card in **Settings → Servers** has them too. A home network address,
such as `192.168.1.20:8420`, works on another device on the same Wi-Fi, not on
a phone away from home, and Settings says so under it.

**Making the host account?** Paste the entire private `/setup?token=…` link
from the server log. Follow [host guide step 4](host-guide.md#4-make-your-host-account).
Setup links work once and belong only to the host; send friends invites instead.

**Told "That username and password don't match" before you've made an account?** You likely
entered only the server address. Go back and paste an invite link. There is
no public sign-up. If the invite has expired or run out of uses, ask the host
for a new one.

**Told to try again in a few minutes?** When lots of people join from one
network at once (a school, an office, a LAN party), the server takes the rest a
little at a time, and the app says how long to wait. If your whole group is
joining together, the host can raise that limit. "The server is busy" means it
is letting other people in right now: try again in a moment.

The app remembers you. On most computers your sign-in is kept in the system's
password store — the same place your browser keeps passwords — so you do not
type it again. If your computer has no password store, the sign-in screen says
Linger can't remember your sign-in, and you sign in each time it starts. On
Linux that means no keyring is running: turning one on, such as GNOME Keyring
or KWallet, fixes it. Hold the pointer over that line to see what the system
said.

You can be on **more than one server**: open Settings (the gear), then **Account
& App → Add a server** (with several servers, it's under **Servers**). Each
server becomes a folding section of your list, and each one is completely
separate: separate account, separate friends, separate everything.

You can stop reading and use the app now. The rest of this guide explains
features as you need them.

---

## AppImage troubleshooting

**An error mentions FUSE or `libfuse.so.2`:** install `fuse2` only if needed.
On Omarchy, run `omarchy pkg add fuse2`; on Arch, run
`sudo pacman -S fuse2`. Then retry the launch command. `fuse3` is not a
substitute for this library; do not uninstall it. For other distributions,
see [AppImage's FUSE instructions](https://docs.appimage.org/user-guide/troubleshooting/fuse.html).

**`Could not create GBM EGL display` and the app aborts:** open Linger again.
Linger notices that the last launch stopped before it drew anything and turns
WebKit's GPU path (GBM) off while that WebKit is installed. To try the GPU path
again later, delete the `gbm-off-…` file in `~/.local/state/linger/`. Setting
`WEBKIT_DMABUF_RENDERER_DISABLE_GBM` yourself (`1` off, `0` on) always wins.
v0.3.5's AppImage hit this once after updating on NVIDIA + Wayland machines;
newer AppImages don't try the GPU path at all.

**The window opens but stays grey:** this can happen on a computer with two
graphics chips (a graphics card and the processor's own graphics, say) while
WebKit's GPU path is off. The page draws on one chip and the window can't show
what it drew on the other. Releases after 0.4.8 sort this out themselves. On
0.4.8 and earlier, start Linger from a terminal like this (for the AppImage,
use its file name in place of `linger-client`):

```bash
WEBKIT_DMABUF_RENDERER_FORCE_SHM=1 linger-client
```

The page then reaches the window through ordinary memory, which either chip
can show. It changes only this launch.

**Typing or scrolling feels a beat behind:** the AppImage keeps WebKit's GPU
path off, because the WebKit it carries can't use it on some graphics setups,
and without it every frame arrives a beat late. The `.deb` and `.rpm` packages
use your system's WebKit and keep it on. On Omarchy or Arch, install the Arch
package instead of the AppImage for the same result. On a package, 0.4.8 and
earlier could turn it off by mistake if you opened Linger from the menu while
it was already running. If `~/.local/state/linger/` holds a `gbm-off-…` file,
delete it and open Linger again.

For **v0.3.2 and earlier**, use this exact command with your downloaded filename:

```bash
WEBKIT_DMABUF_RENDERER_DISABLE_GBM=1 ~/Downloads/Linger_0.3.0_amd64.AppImage
```

This opened Linger on the tested Omarchy/Wayland computer. It changes only
this launch, not your system graphics settings. If it works for you, run that
full command once so the application-menu entry keeps the same setting; after
the window opens you can close the terminal. It is not required on every
Linux computer. If it still fails, keep the terminal error to share when
asking for help; leave setup tokens and invite links out of screenshots.

**The app closes on launch with `Error 71 (Protocol error) dispatching to
Wayland display`:** this happens on some NVIDIA computers running Wayland.
Releases after v0.3.3 set NVIDIA's workaround automatically. For v0.3.3 and
earlier, launch with this exact command, using your downloaded filename:

```bash
__NV_DISABLE_EXPLICIT_SYNC=1 ~/Downloads/Linger_0.3.3_amd64.AppImage
```

Like the GBM command above, it changes only this launch. Only NVIDIA's driver
reads it, so it does nothing on other graphics cards.

**Voxtype puts numbers or symbols into chat instead of your words:** v0.3.3
uses native Wayland automatically on Wayland desktops, alongside the graphics
workaround above. Older AppImages default to X11; on a Wayland desktop,
simulated typing can be corrupted before Linger receives it. If you explicitly
choose X11, that limitation still applies. Clipboard output and paste remain
a workaround for older builds or an explicit X11 launch.

With your existing Voxtype daemon running, start **one recording** from a
terminal on your computer:

```bash
voxtype record start --clipboard --no-auto-submit
```

Speak, then run:

```bash
voxtype record stop
```

Wait for transcription to finish, click Linger's message box, and press
**Ctrl+V yourself**. Review the draft before pressing Enter. This replaces your
clipboard contents, but does not change your normal dictation shortcut or
Voxtype settings. It uses Voxtype's
[per-recording output override](https://github.com/peteonrails/voxtype/blob/dev/docs/USER_MANUAL.md#voxtype-record).
Avoid automatic `--paste` for this workaround: its simulated Ctrl+V can also
hit the failing input path. Clipboard insertion is verified; a complete
spoken recording still needs your check.

Do not edit the extracted AppImage or change global graphics settings to fix
this. The packaging limitation and developer reproduction are tracked in
[Linux input checks](linux-input-checks.md).

**Testing v0.2.0 or newer on Wayland:** these versions accept
`LINGER_LINUX_BACKEND=wayland` before the AppImage command. The older
**v0.1.0 does not support this option**; use the clipboard workaround
above with that version. The developer check page records the test commands
and graphics limits. Native Wayland is opt-in through v0.3.2 and automatic on Wayland desktops
from v0.3.3. No desktop-wide setting needs to change.

---

## The list

Linger is one tall window: your **list**. From the top:

- **You**: your name, where you are, and your status. Click the status to
  change it. **Away** sets an away message (more below).
- **Rooms**: each with the dots of who's in it, and a speaker when people are
  talking there. A room's name turns bold when something new is said. On a
  server with more than eight rooms, the quiet ones fold under **More rooms**.
  Group DMs sit after the server's rooms, named by who's in them, and the
  **+** on the **Rooms** heading starts one.
- **People**: everyone on the server, you too, with where they are and their status.
  Your DM with somebody lives on their row, which lights up when they've
  written something you haven't read. The people you're talking to come first.
  **Away** and **Offline** fold up under them. On a big server (more than
  twelve people on), only the people you talk to show, and everyone else folds
  under **Everyone else**; a busy room shows its crowd as dots on its own row.

Click a room or a DM and it opens **beside the list**, in the same window: the
window grows to the right to make room (to the left if your screen ends
there), and the list and the conversation move, snap and minimize together.
Each conversation gets a tab; **Ctrl+Tab** moves between them and **Ctrl+W**
closes one. The fold button at the conversations' left edge folds the window
back to just your list and keeps your tabs; the button beside the gear
brings them back. Closing the last tab folds it too.

Drag the line between your list and the conversations to make the list wider
or narrower. The window stays the same size, and Linger remembers the width.
Double-click the line to put it back.

On a tiling desktop like Hyprland, the desktop decides how big a window is,
so Linger's doesn't grow or shrink. If its tile is too narrow for both, the
conversation takes the whole window and the fold button takes you back to
the list. Float the window if you'd like the slim list back.

The pop-out button in the title bar (a box with an arrow leaving it) puts a
tab in a window of its own, and the same box with the arrow coming in,
**Back beside your list**, puts it back. If you'd rather every conversation had its own window, choose
that in **Settings → Windows**.

At the foot of the list are **Media** and **Search**. Each opens as a tab
beside the list, like a conversation (**Ctrl+K** opens Search from anywhere),
and pops out into a window of its own the same way. When you're in voice, the
voice bar sits just above them.

**Closing the list doesn't quit Linger.** It keeps running in the tray (the
little door icon near your clock), so voice, knocks and notifications carry
on. To bring the list back, choose **Show Linger** from the tray icon's menu
(on Windows, a click on the icon does it too), or just open Linger again. The
same menu has **Mute**, **Leave voice** and **Quit Linger**. To make closing the list
quit instead, open **Settings → Windows → When You Close Your List**. On a
Linux desktop with no tray, closing the list always quits.

The first time you close the list, Linger says where it went in a
notification, and whether you're still in voice. It says it once on each
computer, and never again.

**On Windows 11 the icon starts out hidden** under the **^** by the clock.
Windows doesn't let an app put its own icon in sight, but you can: open
**Settings → Personalization → Taskbar → Other system tray icons** and turn
**Linger** on. Or drag the icon out from under the **^** onto the taskbar.

Several servers? Each is a section of the list with its own rooms and
people. Click its name to fold it, and use its **⋯** for **Edit your profile
here**, **Quiet** (no sounds or arrival cards from it, though somebody naming
you still gets a banner) and to move it up or down. On the phone, hold its
name for the same choices; a tap folds it. Open, a server says who you are
there, under its name, only when there's something to say: your status
there, or a different name from the one at the top of the list.

The list may also show a line at its foot, only while it's true: a server it
can't reach, a computer that can't remember your sign-in, a server you host
that needs you or is behind the newest release, or a new version of Linger
(see [Updates](#updates)).

If one of your servers is down when Linger starts, the others open anyway. The
one that's down stays signed in and shows as "Can't reach … Still trying." at
the foot of the list, with **Try now**; it joins the list by itself when it
answers. If none of your servers answers, Linger says so rather than asking you
to sign in again.

## Settings, and where they are

Click the **gear** at the top of the list, or press **Ctrl+,** in any window.
Settings opens in its own window:

- **Profile**: your display name, your status, your local time, and how
  your name looks
- **Appearance**: interface size, plain names, reactions, and one line per
  person (below)
- **Windows**: tabs or a window per conversation, and what closing the list does
- **Sound & Voice**: how loud Linger's sounds are, notification chimes and
  quiet hours; microphone and speakers, a microphone test, what's tidied
  before your voice is sent, push to talk
- **Notifications**: desktop banners, and whose messages you want them for
- **Account & App**: password, adding another device, where you're signed in, export, updates,
  starting Linger when you sign in to the computer, the privacy page, reporting a problem, adding a server,
  signing out, and deleting your account
- **Servers** (with more than one): their order, Quiet, and signing out of one

Everything this guide calls *Settings → something* is one of those.

**On more than one server?** Each one is its own account, so you can be a
different you on each: another name, another look, another status. A
**Server** picker at the top of Settings says which one you're changing.
Profile, the people in Notifications, your password, where you're signed in,
archive and blocked people under Account & App, and Hosting are all that
server's. To go
straight to one, open its **⋯** menu in the list (on a phone, hold its name)
and choose **Edit your profile here**. **Edit profile** on your own card in
a conversation opens that conversation's server.

**Too small?** Open **Appearance → Interface Size** and choose a larger size,
up to 200%. Every window follows, including the sign-in screen. It's saved
only on this computer.

**Hosts** also see a **Hosting** group in Settings: **Rooms**, **Invites**,
**People** (removing and re-admitting members) and **Server** (its name and
color).

## Saying things

Type and press **Enter**. **Shift+Enter** starts a new line instead of sending.
Something half-typed stays in its conversation's box, even if you close the
tab or quit Linger, until you send it. A message can be up to 8,000 characters;
paste more than that and the box keeps the start, and says so. One longer
than twenty lines shows its first twenty with **Show all** under them, so a
long paste doesn't fill everybody's screen.

A little formatting works, the kind you already type:

```
**bold**    *italic*    ~~crossed out~~    `code`
> a quote
- a list
```

Paste a link and it becomes a link. Point at any link to see where it goes. If a
link's words look like one web address and it goes somewhere else, the real site
shows beside the words in grey, like **www.paypal.com** (evil.example), so you can
tell without pointing at it.

A time written with a zone, like "8PM CDT" or "20:00 UTC", has a faint dotted
underline. Point at it, or tap it on a phone, to see it in your own clock: "9:00
PM for you", or "3:00 AM for you, the next day". It works in messages, a room's
message of the day and polls. Zones that could mean more than one place, like CST
(US Central or China) or IST, are left alone.

To mention somebody, type `@` and start their name or their username. A list
of people opens by the box: **Up** and **Down** move through it, **Enter** or
**Tab** (or a click) puts them in, and **Escape** closes it and keeps what you
typed. With the list open, Enter never sends. In a room the list has everyone on
the server, the people in the room first; in a DM, only the people in it. A
mention is the one thing that will interrupt someone.

In messages, a mention shows the person's name as it is now (`@Justin B`).
Hover it to see their username, which is what the message keeps.

Hover over a message or use Tab to reveal its **⋯** button. Click it or press
Enter to open the message actions; Escape closes the menu and returns focus.

- **Reply**: quotes what you're answering. The **×** beside the quote cancels it.
- **Copy link**: copies a link straight to that message, to paste in a room
  or DM on the same server, say to show a friend something from months ago.
  There it's a small card with the message's first line, who wrote it and
  where; click it and Linger opens that room or DM at the message and marks
  it for a moment. Only people who can read the message see any of it:
  somebody outside a DM gets just a link with the server's address on it. The
  link is for use inside Linger: anywhere else it's an ordinary link, to a
  page that says so.
- **Edit**: your own messages only. **Shortcut: press Up arrow in an empty box**
  to edit the last thing you said.
- **Pin** (or **Unpin**): anyone can pin a message, and it gets a small pin
  after its words, or beside the picture, file, voice message or link card when
  it has no words. Media's **Pinned** filter collects them, and a file on a
  pinned message never expires.
- **Delete**: asks once, then it's gone.

Click anybody's name in a conversation to open their card, with **Message**
and **Knock**. Your own name opens your card, as friends see it.

**Emoji.** The **smile** on the right of the box opens every emoji there is,
with this server's own first. Type in its search to find one by name or by a
word for it ("hello" finds 👋), or jump to a group with the row of tabs. The
hand beside the search sets a skin tone once for every emoji that has one, and
the emoji you use come back at the top.

Faster still, type a colon and a couple of letters, `:smi`, and pick from the
list with the arrows and Enter or Tab. A whole name, `:smiley:`, turns into 😃
as you type it. The names are Discord's (`:thumbsup:`, `:slight_smile:`,
`:joy:`), and GitHub's and Slack's work too. The picker's bottom line tells
you an emoji's name when you point at it.

A server can have **its own emoji**, pictures its host added. They're in the
picker under the server's name and in the colon list, and they go into a
message as `:name:`, which everyone on that server sees as the picture. A
message of just a few emoji is drawn big.

**Reactions.** To answer a message without writing anything, react to it with
an emoji. Each emoji left on a message is a small **pill** under its words,
with how many people left it (👍 3). Yours are blue with an outline; other
people's are grey. Click a pill to add yours to it, and click one of yours to
take it back. Point at a pill to see who left it: *"Jules and Dave reacted"*.
For one of the server's own emoji, it says the emoji's name too. On the phone,
where there's nothing to point with, hold the pill for half a second instead:
a small card over it lists everybody who left that emoji, by name. Holding
doesn't add yours, and a quick tap still does. Tap anywhere else, or go
**Back**, to close it.

Any emoji works, the server's own included, from the same picker as the
message box. On a computer, point at a message (or Tab to it) and click the
smiley with a plus, just left of its **⋯**. A message that already has
reactions has the same smiley at the end of them. On the phone, hold the
message: above **Reply** is a row of six emoji, the ones you've used most
recently (❤️ 😂 👍 🔥 😮 😢 until you've used six of your own). Tap one, or tap
the smiley with a plus at the end of the row for every emoji. On the phone the
smiley with a plus also stays at the end of a message's reactions. Picking one
you've already left on that message takes yours back, the same as clicking its
pill.

A message holds **six different reactions** at most, so it never turns into a
wall of stickers. At six, you're offered only those six, and the picker says
why. Anybody can still add theirs to one of them.

**Reactions never notify anybody.** No banner, no sound, and nothing in the
list turns bold or lights up, whether the message is from today or from last
month. People see them when they look at the message.

Rather not see them? Turn off **Show reactions** in **Settings → Appearance**.
You then see no pills, and no smileys for leaving one, anywhere. It's for you
only, kept on this computer or phone, and everyone else still sees theirs.
The host or a co-host can also turn reactions off in a room; a DM always has
them. On a server that hasn't been updated for reactions, there are none.

**A long topic or status.** A room's topic sits in its header, after its name,
and a friend's status in a DM's. When it's too long to fit, it ends in "…" with
a dotted line under it: click or tap it to read the whole of it.

**A room's message of the day.** A room can have a note about what's happening
now, like *"Raid night Friday at 8"*, apart from its topic, which says what the
room is about. It sits whole under the room's header, with who set it and when.
The arrow on its right folds it to one line; it stays folded on that computer or
phone, even after you quit Linger, until somebody sets a new one. It never
notifies anybody and never makes a room look new.

The host or a co-host sets it from the room's own box: type `/motd` and the
words, then Enter. `/motd` on its own clears it. Setting it puts a line in the
room saying so, which can't be edited. It's also beside the topic in
**Settings → Hosting → Rooms**. It can be up to 300 characters.

**Polls.** The host or a co-host can ask a room a question, like *"Which faction
are we rolling?"*, and everybody votes with a click. Type `/poll` in the room's
box, with the question after it if you like, and press Enter. A panel opens for
the question and two to ten choices. Switch on **People can pick more than one**
if they can, pick how long it runs (a day up to four weeks; a week to start
with), and press **Post poll**.

The poll sits in the room like a message. Click a choice to vote; click another
to change your mind, or yours again to take it back, any time until it closes.
Everybody can see where the votes are as they come in, and who picked what: each
voter is a small dot in their color, with their name when you point at it, and a
shaded bar behind each choice shows its share. Past sixteen voters, the people
icon at the end lists everybody.

Every poll closes on its own when its time is up. Whoever asked can close it
sooner with **Close poll**; nobody else can. When it closes, a small grey line at
the bottom of the room says how it came out (*"Poll closed: “Which faction…?”
Horde won."*), and **See results** takes you up to it. A poll can't be edited.
None of this notifies anybody: a new poll makes the room bold, like anything said
there, and that's all.

Only the host and co-hosts have `/` commands. Anybody else sees who can.

## Sharing files

Three ways, all the same thing: the **+** in the message box, drag a file onto
the box, or paste one from your clipboard.

Files wait above the box until you send, one line each, with a **✕** to take
one out. A picture shows a small copy of itself there, so you can see it's the
right one before it goes. Other files, and pictures Linger can't show, get
the file icon.

Pasting works for pictures too. Copy one (take a screenshot to the clipboard,
use **Copy** in an image viewer, or **Copy Image** in a browser), click the
message box and press **Ctrl+V**. The picture joins the message as a file,
just as if you'd picked it with **+**, named for when you pasted it
(`pasted-image-2026-09-28-143005.png`). Whatever you'd typed stays put.

Some copies hold a picture and words together: a browser's **Copy Image**
also copies the picture's address, and some programs, spreadsheets among
them, copy what you selected both ways. Pasting one of those adds the picture
and leaves the words out, as Discord does. Copied words on their own paste as
words.

Click a posted image to expand it. It stays centered and fits the window, even
when you resize it. Press **Escape** or click it to go back.

Audio files play right in the conversation. Press **Play**, drag along the
line to move through it (or use the arrow keys), and set how loud it plays
with the slider beside the speaker; the speaker mutes it. Linger remembers
that level on this computer for the next file. Videos play with their own
controls.

Your keyboard's media keys, and other programs that pause "all media" (some
dictation tools do, while you talk), can pause a song or video that's playing
and resume it afterwards. They never start one you paused yourself, or one
nobody played.

For other files, **Download** hands the file to your browser, which may save
it straight to Downloads without asking; Linger says so when it has. If it
fails, **Try again**. A file may have expired. Either way the card shows the
file's address, and **Copy** beside it puts it on your clipboard. Treat
download links as private, especially for DM files.

On a phone, Android hands the file to Chrome, which saves it the same way. On
an iPhone, Linger gets the file itself and opens the iPhone's share sheet with
it: choose **Save to Files**, AirDrop it, or open it in another app. If Linger
couldn't get it, the card says so, with **Try again** and the address to copy.
Media's download button works the same way.

- Up to 500 MB per file.
- **Location data is stripped from every photo and video, always.** Phone
  cameras record where a picture or video was taken, and Linger removes that
  before anyone else sees it. Sound files lose their tags the same way. There is
  no setting for this and no way to turn it off.
- Files may be deleted after a while — a year, unless whoever runs the server
  chose differently. **Starring a file keeps it forever.**
- You can have up to 1 GB of files uploading at once, so nobody fills the
  server's storage by themselves. A file you add to the box and never send is
  deleted after a week. Taking a file out of the box while it's still going up
  stops it.

### Voice messages

Rather say it than type it? Press the **microphone** beside the **+** in the
message box. A panel opens over the box:

1. Press **Record** when you're ready. Lines move with your voice, and the
   time counts up.
2. Press **Stop** when you're done. Stopping never sends anything.
3. Press **Play** to hear it back.
4. **Send voice message** sends it to the conversation. **Discard** throws it
   away.

It's a press, not a hold, so you can let go of the mouse while you talk. A
voice message runs up to five minutes; at five minutes Linger stops recording
by itself and keeps what you have, to hear back and send. Nothing leaves your
computer until you press Send.

Linger records from the microphone you picked in **Settings → Sound &
Voice**, or your computer's default. If you move to another conversation
while recording, it stops, and the clip waits in the one you recorded it in.

A voice message shows in the conversation with a microphone, a play button
and its length, and everyone can play it, whatever they're on, phone or
computer. On the phone it works the same way. The first time you press
**Record** there, the phone asks whether Linger may use the microphone. It
uses it for voice messages and nothing else. An iPhone needs iOS 26 or later
to record one; on an older iPhone there's no microphone button, and voice
messages from other people still play.

## Talking

Voice happens in a room, not in a call. There is nothing to ring and nobody to
invite. In a room's tab, the line under its name says who's talking there:
press **Join** (or **Start talking** when nobody is) to turn your microphone
on in that room. Already talking in another room? **Move voice here** (or
**Talk here instead**) takes you there.

Once you've been in for ten seconds, the room's chat gets a small grey line,
*"Jules joined voice"*, so people reading it know the talk has moved to voice.
It never rings or notifies anybody, and it doesn't make the room bold. People
joining one after another with nothing said between share a line. Leaving and
joining again within ten minutes adds no second line, and people already in
voice hear someone's join or leave chime at most once a minute, so nobody can
flood a room by popping in and out. A DM's voice gets the same line.

While you're in, the **voice bar** at the bottom of your list shows the room,
who's in it (whoever is speaking lights up), and your controls, as symbols
(hover one for its name): a microphone, headphones, and an arrow leaving a
box. The same three sit at the end of the room's voice line in its chat
window, so you don't need the list in front to mute:

- **Mute** (the microphone) stops sending, instantly, and nobody else can
  change it. Nobody can mute you either, and nobody can turn your microphone
  on. While you're muted, the microphone is crossed out and lit.
- **The host, or a co-host, can take somebody out of voice**: somebody who
  walked away with their microphone on, say. Click their name in the voice bar
  (or open their card and its **···**) and choose **Take out of voice**. They
  leave the call as if they'd pressed Leave, their app says they were taken
  out, and they can join again whenever they're back. A co-host can't take
  the host out.
- **Deafen** (the headphones) silences incoming voice and mutes your
  microphone together. Pressing it again restores your previous mic choice.
  Deafen doesn't change notification sounds.
- A crossed-out microphone beside a name means that person is muted, and
  crossed-out headphones mean they're deafened, when they share it. Hover
  the symbol for the word. An unmuted microphone is not a guarantee somebody
  is listening.
- **Leave voice** (the arrow) turns the microphone off. Quitting Linger does
  too, and so does signing out of the server; closing the list doesn't, since
  Linger keeps running in the tray. If your computer sleeps for more than two
  minutes, or the server restarts, you're out of voice when Linger reconnects,
  with the microphone off. Press **Join** to carry on.
- Click someone's name in the voice bar to set **how loud they are for you**,
  from silent to twice as loud. Linger remembers it for that person on this
  server, on this computer only; nobody else hears or sees the change. On an
  Android phone it goes from silent to as loud as they sent it. An iPhone
  doesn't let Linger change one person's volume, so there's none there: the
  iPhone's own buttons set how loud the whole call is.
- **In a big room** (more than six people), the voice bar keeps six places:
  you, then whoever just talked, lit while they talk. Somebody new who talks
  takes the place of whoever spoke longest ago, so nobody jumps around while
  they're talking. Everyone in the room is a small dot in their own color
  under them, ringed while they talk. Click the dots to see everyone by name,
  type to find somebody, and press **Enter** or click them to set their
  volume.
- **When lots of people talk at once**, you hear the six loudest. A cheer of
  twelve still sounds like a crowd, and the server never has to carry more
  than six voices at a time.
- The arrow beside the room's name opens its conversation.

With the list tucked away in the tray, the tray icon's menu has **Mute** and
**Leave voice**. The icon itself shows you're still in voice: the door gets
an amber microphone while your microphone is on, and a grey crossed-out one
while you're muted or deafened. With push-to-talk on, it shows the amber one
the whole time you're in voice, held key or not. On Windows and macOS,
pointing at it says where you are ("Linger · in voice in #general, muted").
Leave voice and the plain door comes back.

**Push to talk** is in **Settings → Sound & Voice**. With it on, your
microphone is open only while you hold the **talk key**: **Right Ctrl** unless
you pick another under **Talk key** (press **Change**, then the key). Where
the key works with another app in front (below), it can be a mouse button
too: the middle one, or a side button (**Mouse 4** and **Mouse 5**). The
voice bar says which key to hold. Not holding it isn't muting, so nobody sees
a crossed-out microphone beside your name; they hear you, and see you light
up, while you hold it. **Mute** is still there, and the key doesn't undo it.
The shortcuts use the left Ctrl, so they never open your microphone.
Turning it on or off, or picking a new key, works straight away, even in the
middle of a call: turned off, your microphone opens, unless you'd muted
yourself. It's off by default, because a room you leave running is the point,
and a key you have to hold is the opposite of that.

**The talk key works with a game or another app in front**, with Linger
minimized or tucked away in the tray too. Linger listens for that one key,
and only while you're in voice with push to talk on. It sees no other key,
records nothing, and sends nothing about your keys anywhere. The app in front
still gets the key too. Under **Talk key**, Settings says how it works on
your computer:

- **Windows:** it just works. One exception: a game run as administrator
  hides its keys from apps that aren't, Linger included (Discord has the same
  limit). Run the game normally, or run both as administrator.
- **Linux** (Omarchy, Hyprland, KDE, GNOME): your desktop hands Linger the
  key, so Linger never sees your keys at all. KDE and GNOME ask which key to
  use the first time you join voice with push to talk on. On Hyprland, add
  one line to your config (below). This needs Linger installed, from a package
  or the AppImage; a copy you built yourself works only with a Linger window
  in front. On X11, most desktops don't offer this, and it works with a
  Linger window in front.
- **macOS:** as on Windows, Linger asks macOS about that one key, or a
  mouse's middle or side button, once you allow it: join voice with push to
  talk on, then turn Linger on in **System Settings → Privacy & Security →
  Input Monitoring**, and quit and reopen Linger. Pause, Scroll Lock and F21
  and up aren't on a Mac keyboard, so those work only with a Linger window in
  front.

Where it can't reach, the key works while a Linger window is in front, and
switching away from Linger lets go of it; press it again to speak.

**On Hyprland** (Omarchy included), the line names Linger's shortcut. From
the Arch package that's `linger:push-to-talk`; Settings shows the exact line
for your copy (the AppImage's is `com.linger.desktop:push-to-talk`). With
Linger in voice and push to talk on, `hyprctl globalshortcuts` lists it. On
Hyprland 0.56 and later, whose config is Lua (on Omarchy, add it to
`~/.config/hypr/bindings.lua`):

```lua
hl.bind("Control_R", hl.dsp.global("linger:push-to-talk"), { non_consuming = true, ignore_mods = true })
```

On older Hyprland, in `hyprland.conf`:

```
bindni = , Control_R, global, linger:push-to-talk
```

`Control_R` is Right Ctrl. Settings shows the line with the key you picked;
by hand, the names are `Control_L`, `Alt_R`, `Alt_L`, `Shift_R`, `Shift_L`,
`F1` to `F24`, `Pause`, `Scroll_Lock`, `Insert` and `Menu`, and for a mouse,
`mouse:274` (the middle button), `mouse:275` (back) and `mouse:276` (forward). `non_consuming` (the `n`) lets the app in
front have the key too. `ignore_mods` (the `i`) lets it work while you hold
Shift or another key, and it's what makes letting go of a Ctrl, Alt or Shift
key close the microphone.

Which microphone and speakers to use is also in **Settings → Sound & Voice**.
Linger's own sounds (chimes, knocks, the voice and mute sounds) come out of the
speakers you pick too, in a call and out of one. A change applies at once,
even in the middle of a call: you carry on talking
through the new device without leaving. If a device you picked isn't plugged
in, or won't open, the system default is used so you can still talk. The
picker marks one that isn't plugged in. If the microphone you picked is
plugged in but won't open (another program holding on to it, say), the voice
bar says so, with your computer's reason, for as long as you're on the
default.

**How you sound.** On a computer, Linger tidies your microphone before
sending it, the way a phone or a browser does, and there's nothing to set
up. Three switches in **Settings → Sound & Voice** turn the parts off, all
on to begin with:

- **Even out my volume** brings your voice to a normal speaking level, so
  nobody has to turn you up. Turn it off if your own audio gear already
  does this.
- **Remove background noise** takes out the sounds behind your voice, like
  a fan or an air conditioner, so they're close to silent between your
  words. Turn it off to send music or an instrument as it is.
- **Remove echo** stops what comes out of your speakers going back in
  through your microphone. With headphones there's nothing to remove.

To hear what the others hear, press **Test** beside **Test your
microphone**, talk for a few seconds, and Linger plays it back to you. If
it heard nothing, or very little, it says so and what to try. The recording
is played once and thrown away: it's never sent or kept. You can't test
while you're in voice, because the room would hear the playback; leave
voice first. If you join voice while a test is going, the test stops.

**If voice won't start**, the room's voice strip says why, where it would
say who's talking. Click it for the whole reason, including your computer's
own words for what failed, with a **Copy** button for sending it to your
host. Joining needs a microphone and speakers that both open.

First, pick your microphone and speakers by name in **Settings → Sound &
Voice**, instead of leaving them on the system default. That's the likely
fix: the default can point at something that won't open, like an unplugged
jack, a monitor or an old headset. When the default is what failed, the
strip has a **Pick yours in Settings** button that opens Sound & Voice for
you.

Second, on Windows, check Windows' own privacy switch for the microphone,
which Linger can't turn on for you. If Discord or another desktop app can use
your microphone, it's already on.

- Windows 10: **Settings → Privacy → Microphone**, then turn on **Allow apps
  to access your microphone** and **Allow desktop apps to access your
  microphone**.
- Windows 11: **Settings → Privacy & security → Microphone**, then turn on
  **Microphone access** and **Let desktop apps access your microphone**.

Then press **Start talking** again.

**Voice goes through the server.** Your voice goes to the server once and the
server passes it on to everyone else in the room, which is what lets a room of
up to 60 talk at once. Linger sends your voice only while you're talking, so a
quiet room costs nothing. The host has to turn it on. On a server where they
haven't, a room's voice line says **Voice isn't set up on this server**
instead of offering to start. Linger 0.4.0 and older sent voice straight to
each person, a way that is gone now, so people on those versions need to
update to talk. A server that hasn't been updated either may still send a
call that old way, and then the voice line says the server needs an update.

**Voice rooms are never recorded.** Not by the server, not by anybody's app,
not "for transcription". The server passes voice along without keeping it; the
person who runs it could listen, the same way they could read messages, and
Linger says so rather than pretending otherwise. (A voice message is something
else: a clip you record yourself and choose to send. See
[Voice messages](#voice-messages).)

Two things to know: on a network that blocks voice (some offices and public
wifi), you need the host to run the relay (the host guide says how), and if
your headphones come unplugged mid-sentence, Linger moves to whatever your computer now uses
within a second or two. If nothing comes back for twenty seconds, the voice bar
says the microphone stopped, and you join again.

### Sharing your screen

While you're in a room's voice, the voice bar and the room's voice line have
**Share your screen** (a monitor with an arrow going up), beside Mute, Deafen
and Leave. Pick how it looks:

- **Original size** (up to 4K, 60 fps): your screen as it is, sharp enough to
  read small text on a whole 4K screen. Watching it takes a fast connection.
- **Best quality** (1440p, 60 fps): sharper than High, for games and
  detailed screens.
- **High quality** (1080p, 60 fps): for slides, documents, code, scrolling and
  video. Pick this one to present.
- **Low quality** (720p, 30 fps), lighter on everybody's connection and on
  your computer: for a slow connection, or when lots of people are watching.

Original size and Best quality show up only where your computer's graphics
card can make them and the server allows them: its host can keep shares
smaller. A window smaller than the option is sent at its own size. A whole
screen bigger than the option is scaled down to fit, so to make small text
readable, share at Original size, or share one window rather than the whole
screen.

Then your computer's own window asks what to share: your whole screen or one
window. Linger never sees that list, and never learns the name of what you
picked: everybody sees "Jules is sharing their screen", never what it is. The
voice bar then shows a small copy of what everybody sees, who is watching, by
name, and **Stop**. The eye beside Stop hides the copy and keeps it hidden next
time; hidden, your computer doesn't make it at all. Share from a conversation
you've popped out into a window of its own, and that window shows all of this
too, just under its voice line. Stop is in the tray menu too, for when a slide
show covers everything. Sharing works from the Windows and Linux apps, and from
a Mac on macOS 14 or later. A phone watches but doesn't share.

Everybody in the call hears two soft chords when your share starts, and so do
you, once it's really going: it tells you everybody else heard it too. When
it stops, the same chords step down. (More on that under watching, below.)

When somebody starts watching, you hear a soft sound, different from somebody
joining voice, so you know without looking at the box. Only you hear it, at
most once a minute for each person, and nothing plays when somebody stops
watching. If they pressed Watch from outside voice, you hear just this sound,
not the join sound as well. It's on until you turn it off: **Settings → Sound &
Voice → Someone starts watching your screen**. Quiet hours leave it on, like
the voice sounds.

**On Windows**, Linger captures and encodes your share on your graphics card
when the card has a video encoder that works (NVIDIA, AMD and Intel cards
do), so the picture never passes through the processor on the way, and
sends it to the server itself, so a game you're playing in front of Linger
doesn't slow your share down. The
mouse pointer is in it, and Windows 11 leaves off the yellow border around
what you share. If the card's encoder doesn't work, Linger shares the way
it did before, by itself. If a share doesn't start, press Share again.

**On Linux**, your desktop asks what to share through its screen-sharing
portal: GNOME, KDE Plasma, Hyprland and sway each have one. If Linger says
your computer didn't give it a screen, or couldn't read the one you picked,
check that PipeWire's GStreamer plugin is installed (`gst-plugin-pipewire` on
Arch, `gstreamer1.0-pipewire` on Debian and Ubuntu, `pipewire-gstreamer` on
Fedora), along with your desktop's `xdg-desktop-portal` package. The AppImage
doesn't share a screen yet; the Arch package, the .deb and the .rpm do.

Linger makes the picture with your graphics card's video encoder when it
has one, which keeps the computer quiet: on a busy 4K screen that took about
half the work of making it on the processor. NVIDIA's cards need nothing
more. AMD's and Intel's need GStreamer's VA-API plugin (`gst-plugin-va` on
Arch, `gstreamer1.0-plugins-bad` on Debian and Ubuntu). Without one, Linger
makes the picture on the processor, as before. Nothing is encoded while
nobody is watching, and Linger sends the share to the server itself, so a
busy Linger window doesn't slow it down. With either, Linger also shrinks the picture on the card
where it can. If your card can't, Linger notices as the share starts and
shrinks it on the processor, as before.

The box in the voice bar shows a copy of what everybody sees. The eye beside
Stop hides it, and it stays hidden next time on that computer: with it
hidden, your computer doesn't make the copy at all.

**Showing a PowerPoint?** Share your whole screen (the screen or monitor in
the picker, not a window), then start the slide show.
Sharing just the PowerPoint window can come out black, because the slide show
runs in a window of its own. If your share stays black for a few seconds,
Linger says so under it until you stop, and once as a desktop notice.
Windows may hold that notice back while a slide show fills the screen, so
the people watching may tell you first. A black slide you hold for a while
on your whole screen gets the note too; it says it once, and you can ignore
it.

**Sharing a game?** A game that takes over the whole screen (exclusive full
screen) can come out black. Switch it to **borderless** or **windowed** in
its display settings, and share it again. Linger says this too, if your
share stays black.

**Two monitors?** PowerPoint's Presenter View puts your notes on one monitor
and the slides on the other. Share the monitor with the slides: the
picker shows a picture of each monitor. Picked the one
with your notes? You don't have to share again: Presenter View's **Display
Settings** has **Swap Presenter View and Slide Show**. The small copy beside
Stop shows what everybody sees.

When somebody in your call starts sharing, you hear two soft chords, whatever
you're looking at, a game included, and the same chords stepping down when
they stop. Each plays at most once a minute for each person, like the sounds
for joining and leaving voice: somebody stopping to pick another window and
sharing again plays the stop and then the start, and any more of that inside
the minute is quiet. They're on until you turn them off: **Settings → Sound &
Voice → Someone starts or stops sharing a screen**. Quiet hours leave them on,
like the voice sounds.

Somebody sharing has a small monitor beside their name, in the list and in
voice, and the room's voice line offers **Watch**, lit up the whole time
they share. The voice bar at the bottom of the list says "Jules is sharing
their screen" with a Watch of its own, so it's one press away from whatever
room you're reading: it opens the room and the screen together. While you
watch, it says "You're watching Jules's screen" instead. The room's
conversation gets a quiet grey line too, "Jules is sharing their screen ·
Watch", for anybody reading it; once they stop it says "Jules shared their
screen". It never says what's shared, and it calls nobody. Watch joins that room's
voice first if you weren't in it, since watching is being there, and the
screen opens above the room's conversation, which carries on underneath. Drag
the line between them to give either more room, or press **Full screen**
(Escape to come back). **F** does the same, and gives the screen back, as long
as the cursor isn't in the message box, and so does a double-click on the
picture. If F is your push-to-talk key, it stays push to talk. Up to three people can share in a room at once; you
watch one at a time, and the voice line has a Watch for each. On a phone the
screen sits at the top of the room, and turning the phone sideways fills the
screen with it. Leave the app for more than half a minute and the phone
stops watching, so it isn't using your data for a screen nobody sees.

If your own connection can't keep up, the screen you're watching says so
("Your connection is slow, so Jules's screen is behind") until it catches up.
It's said to you alone: Jules and everybody else watching are fine. A
connection that drops without a word is noticed within about fifteen seconds, and
Linger connects again by itself.

When somebody stops sharing, their screen stays open saying so. If they share
again while it's still open, say to pick another window or the other speed,
it opens there by itself, so nobody has to press Watch again. Close the screen
and it stays closed.

**Sharing the computer's sound.** Showing a video, a game, or a slide with a
clip in it? Tick **Share the computer's sound** in the Share menu before you
pick how it looks. It's off until you turn it on, and your computer
remembers it. The people watching then hear what your computer plays, and
never the call: Linger leaves out its own sounds, everybody's voices
included, so nobody hears themselves come back. A small speaker after
"Sharing your screen" says the sound is going; if it couldn't be shared, the
box says so and the picture goes on without it. Talk through your microphone
as usual. The Windows app shares the sound on Windows 10 version 2004 or
later. On a Mac, sharing one window sends only that program's sound, and
sharing the whole screen sends every program's, without the call or Linger's
chimes. The Linux app shares it through PipeWire 1.4 or later, where PipeWire
handles the computer's sound (Ubuntu 24.04 and Debian 12 have older ones,
and a desktop whose sound goes through PulseAudio doesn't offer it); it
needs PipeWire's command-line tools (`pw-record`, `pw-dump` and `pw-link`:
Arch's `pipewire-audio`, Debian and Ubuntu's `pipewire-bin`, Fedora's
`pipewire-utils`). A program that doesn't say which program it is
to PipeWire is left out, rather than risk sending the call back, and so is
an equalizer or effects program your sound goes through: the programs'
own sound is taken before it.

**Hearing a shared screen.** A screen with sound has a speaker beside Full
screen: press it to turn the sound off, and again to bring it back. On a
computer a slider beside it sets how loud it is, through the speakers you
picked for voice. Both are yours alone and stay as you left them on that
device. Deafen silences it with everybody's voices. On a phone the phone's
own buttons set how loud; a phone whose web engine can't play the sound says
so on the speaker instead.

Like voice, a shared screen goes through the host's server, which passes it
on without keeping it, and it's never recorded.

## Talking to one person

**Direct messages.** Click somebody in **People**: they open beside the list,
their card on top and your conversation with them underneath. When somebody
writes to you, their row lights up until you've read it, and the people you're
talking to sit at the top of each group, so they're easy to find on a busy
server. Clicking someone else replaces that tab until you type in it, so
you can look around without collecting tabs. The **+** beside **Rooms** starts
a conversation with several people, and those sit with the rooms. The
conversation works exactly like a room,
except only the people in it can see it, anywhere: not in media, not in search,
not in anybody else's export. There's no way to add someone later; a different
set of people is a different conversation.

**Sending things to yourself.** You're under **People** too. Click your own name
and you get a conversation with only you in it, on every device you're signed in
on: send a photo from your phone and save it on your computer, or a link the
other way. It never lights up, chimes or sends a notification. Nobody else on
the server is shown it, the host included, though like every DM it's stored on
the server and isn't end-to-end encrypted. What you put in it counts toward the
server's space like any other file, and there's one on each server you're on. On
the phone it's in **Share to Linger** once you've opened it the first time. If you
aren't under **People**, the server needs updating first.

**Leaving a group.** Done with a group conversation? Hover its row under
**Rooms**, or look at the top right of the conversation, and press **⋯**, then
**Leave this group…**. On the phone, hold its row instead, and **Leave this
group…** rises from the bottom; a tap on the row opens it, as always. Linger
says what happens before it does anything. The group
goes from your list on every device you use, and nobody can add you back,
though anybody in it can start a new one with you. The others see a small grey
line saying you left, and keep what you said. If you're the last one in it, it's
deleted for good, so export first if you want a copy. A conversation with one
person isn't left this way: it's their row in your list.

**Knocking.** On their card, or the small button when you hover their row (on the phone, hold their row for their card and **Knock**), **Knock** is a tap on the shoulder: the other
person's list rocks side to side and a small card says who knocked, for eight
seconds, then it's gone. Knocking again starts their card over; it doesn't add a
second one. Their row in your list gives a little shake. That
confirms the knock went, not that they saw it. With reduced motion turned on
in your system settings, nothing moves; the card still shows. There is no message and nothing for them to
answer. Three an hour per person, so it stays a tap; after the third, the card
says when you can knock again. You can't knock on somebody who's offline:
Knock stays greyed out and says so ("Can't knock while Jen is offline.")
until they're back. A one-to-one DM has Knock at the top too, and it says the
same things there. A soft sound accompanies
the card unless sounds are muted or quiet hours are on (22:00–08:00 on this
computer's clock unless you move them). Quiet hours are off until you turn them
on. They silence the sound, not the card.

## Boards

A board is for things worth keeping: guides, builds, recipes, plans. It sits
among the rooms, with a small open book where a room has its `#`. Click it and
its posts open beside the list, the ones with the newest activity first, and
any the host or somebody else pinned on top.

**Reading.** A post with something in it you haven't read is bold. Open it and
you land where you left off; read it and it goes back to normal. The board's
own row is bold when anything on it is new, until you've looked at its list.
Nothing is ever counted: no "3 new", no reply numbers.

**Writing.** **New post** at the top asks for a title (one line, up to 120
characters) and the first message, which can have pictures and files like any
message. Inside a post, the box at the bottom adds a reply to it. Replies are
in one list, oldest first, and can quote each other as in a room. Whoever
started a post can change its title from its **⋯**, and anybody can pin it
there. The host and co-hosts can also delete a post with every reply in it.

**Finding.** Search finds posts by their title and what people wrote, and a
result says which post it's in. Media has what was shared on boards too.
Either one opens the post right at that message.

**Sharing.** **Copy link** is in a post's **⋯** and in every reply's, as on
any message. Paste it in a room or DM on the same server and it's a small card
with the board's open book (or the picture in it, if there is one), the post's
title or the reply's words, and who wrote it, the post and the board. Click it
and the board opens at that post, scrolled to the reply. A link to a post or
a reply that was deleted says so.

**On the phone** a board opens as its posts, filling the screen, and a post
opens over them. **Back** (or, on an iPhone, a swipe in from the left edge)
goes from a post to the board's posts, then back to where you were before the
board, the same way when a link, a search result or a notification opened
the post.

## Finding things again

Open **Search** from the foot of the list, or press **Ctrl+K** in any window.
Type a word; you get the messages that contain it and the files whose names do,
newest first, and you can narrow to a room or a person. Pressing a result opens
that message in its conversation, however far back it is, with **Back to the
newest** to come home again.

Open **Media** from the foot of the list. It collects things shared in
conversations you can see (pictures, video, audio, files and links), filterable
by type, person and date. Every item links back to the moment it was posted,
and the line above the grid says how long the server keeps files and how full
it is.

Most servers keep files until they need the room: nothing goes while there's
space, and when the server runs short, the oldest files nobody starred go
first. **Leaving soon** shows what would go next, so you can star anything you
want to keep. It shows nothing while there's plenty of room.

The star does two jobs: it sorts things to the top, and it stops a file from
expiring automatically. Choose **Star** to keep a file; Linger confirms when
the server accepts it. Images keep their full shape in the collection. Click
an item to return to its conversation.

## What the list is telling you

Next to each person, a dot in their color and a few words. Somebody who's
here has their name in their own style and a bright dot. When they're idle,
away or offline, the lights are off: their name turns a plain grey, and the
dot tells you which. It's dimmed for idle, a dimmed moon for away, and just
an outline for offline.

- **in a room** — they are in that room right now, or in its voice
- **around** — the app is in front of them, but not in a room
- **idle** — no typing or clicking for ten minutes
- **away** — they set an away message on purpose
- **offline** — the app is closed

Being in a room's voice counts as being in that room, even with a game in
front of you and Linger behind it: you show in the room, and you're never
"idle" while you're in its voice. Reading another room while you talk, you
show in both. An away you set still shows.

Their colors come back the moment they're around or in a room again. An away
message keeps its warm color, since it's there for you to read.

Hover someone to see their whole status. Click them to open them beside the
list: their card, with **Knock**, above your conversation with them. Clicking a
name in a conversation opens just their card, with **Message** and **Knock**;
press Escape or click outside it to close it.

## Your status

Click your status at the top of the list to change the line in your own words.
**Settings → Profile → Your Status** has the rest, including up to three
short **fields**. Each is a label and a few words beside it:

- **Pick a label** from the list: *Listening to*, *Reading*, *Working on*,
  *Playing* or *Watching*.
- **Or type your own**, like *GitHub* or *Cooking*: choose **Your own…** and
  the list turns into a box (24 characters). The caret button beside it brings
  the list back.
- **What it says** is up to 80 characters. A field left empty isn't shown.

A web address in a field opens in the browser when somebody clicks it on your
card, like a link in a message. Write it with `https://`, start it with
`www.`, or give it a path, like `github.com/you`; a bare name like
`example.com` stays words, since file names such as `main.rs` look the same.

Other people see a change only when you save it. A status is words; to share
a photo, post it in a room.

Friends still on an older version of Linger see only the fields labelled
*Listening to*, *Reading* and *Working on*. If you use an older version
yourself somewhere, saving your status there keeps the fields it can't show.

To see what friends see, click your own name, at the top of the list or on one
of your messages. It opens your card exactly as it opens for them: where you
are, your status or away message, and your fields. **Edit profile** on it
opens Settings → Profile.

### Your local time

**Settings → Profile → Your Local Time → Show my local time** puts the time
where you are on your card: "3:12 AM for Jules". It's on the **Knock** button
on your row too, so a friend can see it's 3 AM for you before they knock. It
never stops a knock. When your day isn't theirs, it says so: "the next day" or
"the day before".

It's off until you turn it on, because a time zone tells people roughly where
you live. It follows the clock of the computer or phone you last opened Linger
on, so if you travel, your card follows you. Turning it off takes it off your
card for everybody at once. Friends on an older version of Linger don't see it.

There's also an **away message**: **Away** at the top of the list. Pick one
of your six or write your own; setting one is what makes you away, and it
shows instead of your status. With several servers, tick where it shows.
**I'm back** clears it.

Your six start as Linger's own. One you go away with goes to the top, and the
one you've gone longest without drops off the bottom. **✕** beside one takes
it out for good, Linger's own too, so over time they become the ones you use.
Each computer and phone keeps its own six.

While you're away, the top of your list looks it: **I'm back** is filled in
a warm cream, and your away message sits where your status was, with the
moon. When you come back to your computer after ten minutes or more and
you're still away, Linger says so there: "Welcome back. You're still away."
It never brings you back by itself. Press **I'm back**, or **✕** to stay
away.

## Your display name

Your display name is what people see in their lists and on your messages.
Change it in **Settings → Profile → Who You Are**. It can be up to 32
characters, in any language, with emoji, accents, spaces and punctuation.

Linger turns a name down, and says why, when it has:

- a line break or a tab
- characters nobody can see, such as a zero-width space, or a name made only
  of blank-looking letters
- characters that turn text around to run right to left
- more than two accent marks piled on one letter

It also turns down a name that looks like somebody else's here: their display
name or their username, in other capitals, with different spaces, or spelled
with look-alike letters from another alphabet. It says so under the name, at
sign-up and in Settings, so you can pick something a little different.
Changing the capitals of your own name is fine. This is so nobody can pass
themselves off as the host, or as you.

A name you saved before these rules stays as it is until you change it.

## Making your name yours

**Settings → Profile → Make Yourself At Home.** This is the fun part, and it is what everyone
else sees next to everything you write.

- a **face** (one of twelve fonts) and a **weight**, plus italic
- a **color**, or two colors blended, from a fixed set of sixteen
- an **effect** — a shimmer or a glow, or nothing
- optionally, a **font for your messages** too

The sixteen colors are the same for everybody, and every one of them is readable
on every background. You cannot pick something nobody can read.

The sample message previews your choices without posting anything. **Reset
changes** returns to your saved look; **Save your look** publishes it.

## Making it comfortable to read

Also in settings:

- **Theme**: Settings › Appearance › Theme. Open the list and pick one: each has
  a small picture in its own colors. The first few are Linger's own, starting with
  The door (the usual). The rest are ones you may know from other apps, like
  Monokai, Dracula, Nord, Gruvbox and Solarized. The light ones are at the end.
  - **On a computer**, the up and down arrows try each one on as you go. Press
    Enter to keep it, or Escape to go back to the one you had.
  - **On a phone**, the list stays open while you tap through them. Tap above it
    when you're done.
  - **One from a friend**: *Open a theme file*, just under the list, on a computer
    or a phone. You see how it looks first, and nothing changes until you press
    *Keep it*. If some of its colors are too hard to read, Linger says which and
    offers the closest shades that work. It's listed under *Yours* from then on,
    and *Remove* takes it away again.
  - **Your own**: on a computer, *Make your own*, just under the list. Start from
    any theme and change its colors, by picking them or typing a code like
    `#1b2434`. All of Linger changes as you go, and only for you. If a color gets
    too hard to read, Linger says so right under it, with a button for the closest
    shade that works. *All colors* has the smaller ones, which Linger works out
    for you until you change them. Press *Save theme* to keep it, or *Cancel* to
    go back to the theme you had. *Change* opens it again later.
  - **Sending one**: on a computer, pick the theme and press *Save as a file*. It
    goes in your Downloads folder, to send like any other file. A theme's file
    only has a name and colors in it, so it can't do anything but color the app.

  Only the colors change, and nobody's name changes color. On a phone, the icons in
  its status bar follow too. The choice is kept on this computer or phone and isn't
  sent anywhere, so each device can have its own.
- **Interface Size**: enlarge text and controls from 100% to 200%. The default
  layout is comfortable, and conversations have no density modes to choose
  between.
- **Use plain names and message fonts**: turns off other people's name styling
  and message fonts, for you only. Nobody is told. Use it if a room is too loud
  to read.
- **Show reactions**: turned off, you see no reactions on messages and no
  buttons for leaving one. Nobody is told, and everyone else still sees theirs.
- **One line per person**: every person in your list takes one line instead of
  two, so more fit. Point at somebody to read their status. Off unless you turn
  it on; the phone always keeps two lines.

The evening warmth of earlier versions comes back once the new look has an
evening version of its own.

## Being interrupted, or not

Desktop banners appear for **a DM**, **somebody naming you**, or a person
you've specifically asked to hear about. A DM's banner says who it's from, and
Linger's taskbar button flashes until you look (on Linux, the window is marked
as wanting attention, and your desktop decides how that looks). Nothing happens
for a DM you're already reading. In the list, a DM you haven't read is lit in
amber, not only bold, so you can see who wrote at a glance. Turn DM banners off
in **Settings → Notifications → DMs**. Open **Settings → Notifications** to choose
those people, either everywhere or in selected rooms. A server you've made
**Quiet** makes no sounds and no arrival cards, but somebody naming you there
and DMs still get a banner, and knocks still come through. Clicking a banner opens
that conversation at the message. On Windows that works while the banner is on
screen; once it has moved to the notification center, clicking it just brings
Linger up.

For chimes, open **Settings → Sound & Voice**. Voice-session joins, leaves and
moves, mute/deafen changes, DMs, knocks, somebody in your call starting or
stopping a screen share, and somebody starting to watch a screen you're
sharing have sounds by default. Ordinary
room-message sounds start off. Turn each category on or off, press **play**
beside it to preview, or use **Mute all notification sounds**. Play always
sounds, even during quiet hours or with a category switched off, so you can
hear what you are choosing. Quiet hours, when you turn them on, silence
DM, room-message, knock and door chimes between 22:00 and 08:00 on your computer's
clock. Once they're on, **Quiet from** and **Quiet until** move the window in
half-hour steps: 21:00 to 06:00 for an early night, or 02:00 to 12:00 if you
sleep late. Voice, mute/deafen, sharing and watching sounds still play during quiet hours,
because they answer something you're doing in a call, and voice chat itself is
never affected.

If the chimes are hard to hear, turn up **Sound volume**, at the top of
**Settings → Sound & Voice**. It's one slider for all of Linger's own sounds:
the chimes, knocks, the door chime, and the voice join/leave and mute/deafen
sounds. They keep their balance with each other; only the overall level
moves. It starts at 100%, the level they have always had, and goes from
silent up to 400%. When you let go of the slider, Linger plays a DM chime at
the new level so you can hear what you picked. At 0% nothing plays, not even
**play**. Mute and quiet hours work the same at any level. It's kept on this
computer, and it doesn't change how loud people are in voice: click someone's
name in the voice bar for that.

When somebody comes into a room, a small **arrival card** says so ("Callie
came into #general") at the top of the list and goes by itself after a few
seconds. It never takes the cursor, so whatever you're typing keeps going.
There are none from a Quiet server or during quiet hours, and at most one a
minute for each person. Turn them off in **Settings → Notifications →
Arrivals**. The **door chime** is their sound: a soft ding-dong, off until you turn
it on in **Settings → Sound & Voice**, at most once every five minutes for each
person, and quiet during quiet hours.

Messages you are already reading, your own messages, reconnect replay and
push-to-talk presses do not chime. These switches do not silence voice chat;
use **deafen** for that. Muting chimes keeps visual notifications visible.

There are **no unread badges and no unread counts** anywhere in Linger. That is
deliberate. Nothing is keeping score of what you have not read, so nothing can
make you feel behind. A room with something new just has a bolder name. Opening
it lands on a **you left off here** line; caught-up rooms open at the bottom.
Search results still open on the message you selected, and new arrivals do
not pull you away from earlier messages you are reading. Scroll up more than
a few screens and **Back to the newest** shows just above the message box: it
takes you straight down to the newest message, and goes again once you're
back near the bottom. If you scroll a long way back, Linger puts down the
newest messages to save memory; **Back to the newest** brings them back, and
so does scrolling down.

## Reporting and blocking

Among friends these should hardly ever come up, so they stay out of the way.

**Report** sends a message, or a person, to whoever hosts the server and any
co-hosts they've named, and to nobody else. The person isn't told, unless
they're a co-host themselves; the form says so when they are.

- **A message:** on a computer, its **···** and then **Report to host…**, the
  last item. On the phone, hold the message, and choose **Report to host…**.
- **A person:** open their card (click their name), then **···** beside
  **Knock**, and **Report**.

You can add a note for the host before you send it. A host has nobody to
report to, so they don't see Report at all: they can already delete a message
or remove somebody.

**Block** is on the same **···** on a person's card. It's private: they
aren't told, and they still see what you say in rooms. For you:

- Each of their messages folds into one grey line, "From Jules, who you
  blocked". Click **Show** to read one anyway.
- Their DMs never light up or chime, and their knocks stop reaching you.
- Nothing of theirs shows in Media or Search.

To undo it, choose **Unblock** on their card, or open **Settings → Account &
App → Blocked**, which lists everyone you've blocked on that server.

**If you host, or co-host:** when somebody reports something, a row saying **A report to
look at** lights up in your list. It never shows how many. It opens
**Settings → People**, which shows who sent each report, what it's about and
their note. From there you can delete the message, remove the person, or
**Let it go**. Each of those closes the report, for the host and every co-host.

**Co-hosts.** The host can make somebody a co-host for when they're away, from
that person's card. A co-host has the host's **Hosting** sections in Settings
and can do what the host does in the app, except make co-hosts, make sign-in links
or act on the host. Their card says "co-host". The [host guide](host-guide.md#running-it-day-to-day)
has the details.

## Taking everything with you

Any member can ask the server for a copy of **everything on it** — every
message, every file — at any time. You do not need the host's permission, and
there is nothing to ask for.

What you get is a single zip. Unzip it and double-click **Open me.html**: it
opens in your web browser with every room and DM down the side, laid out the way
Linger lays them out, pictures and all. Videos and sound play right there. The
same conversations are there as plain text (`.md`) for a text editor, and as
data (`.json`) for anybody who wants to write a program around them. A `media`
folder holds every file anybody shared, and an index lists who shared what and
when. **You do not need Linger, or an account, or the server to still exist**,
which is the entire point.

**Settings → Account & App → Take Everything with You.** Press **Export
everything**, wait (it takes a moment on a busy server), then download it. The file opens in your
normal browser's downloads, like anything else you download.

The server keeps your archive for a week, then deletes it. The app says when the
link stops working, so download it before then. If you miss it, export again.

You can ask for one an hour. If you ask again too soon the app tells you when
you can come back.

## Updates

**On an iPhone**, the App Store updates Linger, the way it updates your other
apps. Everything below is about a computer.

Linger updates itself. There's nothing to turn on, and nothing to do:

1. It looks for a new version when it starts, and twice a day while it runs.
2. It downloads a new version in the background and checks it against the
   project's signing key. A day after the version came out, the foot of your
   list says **Linger 0.5.4 is ready**.
3. It installs it the next time Linger starts ("Updating to Linger 0.5.4…"
   for a few seconds), or, if you leave Linger running, after half an hour
   with nobody using it. It never restarts while you're in voice or sharing
   your screen. It comes back the way it was, in the tray if that's where
   your list was.
4. The first time the new version starts, the foot of your list says
   **You're on Linger 0.5.4**, with what's new.

Don't want to wait? Press **Restart now** at the foot of the list, in the
tray's menu (**Restart to update Linger**), or in **Settings → Account & App
→ Updates**, which also has **Check again**. Restart now doesn't wait the
day. From the moment you press it, Linger says what it's doing where the button
was: downloading, with a bar, then installing. Then it closes and opens again
by itself. On Windows, a small installer window shows while it's closed. If
you pressed it in Settings while in voice, it waits until you've left. If you
pressed it in the tray, your list opens to show you.

**The .deb, .rpm and .msi** need your computer's password to install, so they
download by themselves but wait for you: the foot of your list says **Linger
0.5.4 is out**, with **Update**, which asks for the password and then says how
it's going in the same way. **Not now** puts it off until tomorrow.

**On Fedora 45**, Linger 0.5.7 and older can't install an update: Update asks
for the password and then fails. Install the newer `.rpm` by hand once
([Linux packages](#linux-packages)). From then on, Update works.

**Arch and Omarchy package:** there is nothing to do in the app. New versions
arrive with your system updates. The foot of your list says when one is out,
and the Updates panel says so too.

**Hosting a server?** Apps update themselves, but a server only updates when
you run `./update.sh`. When yours is behind the newest release, the foot of
your list says so, with **How to update**.

If this copy cannot update itself, or an update fails, download the newer
installer/AppImage from [Releases](https://github.com/itsMattGuenther/Linger/releases/latest)
and use the installation steps above. Close the old app first. For an
AppImage, make the new file executable and launch that file, not the old one.
Do not delete your account or application data to update.

**The Android app** doesn't update itself: install the newer `.apk` from
[Releases](https://github.com/itsMattGuenther/Linger/releases/latest) over
the old one, as in [Android](#android).

A code push to GitHub is **not a release**. New downloads appear when a
desktop release is published. Updating your app also does not update the
server: the host follows the [server update steps](host-guide.md#updating-the-server).

## Starting Linger when you sign in

Linger doesn't start by itself unless you ask it to. To have it open each time
you sign in to your computer, turn on **Settings → Account & App → This
Computer → Start Linger when I sign in to the computer**. Turn the same switch
off to stop. It's off on a new install.

The switch asks your computer each time Settings opens, so it shows what will
happen at your next sign-in, even if you changed it somewhere else. If your
computer refuses the change, Settings says so and the switch stays off. There
is no Mac version yet.

**Windows.** Linger adds itself to your startup apps, the same list as **Task
Manager → Startup apps** and **Settings → Apps → Startup**. Switching it off
there works too, and Linger's switch shows it. Uninstalling with the
`x64-setup.exe` installer removes it. The `.msi` doesn't, so turn the switch off
before you uninstall that one. To remove it by hand, open **Registry Editor**,
go to `HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Run`, and
delete the value named `Linger`.

**Linux.** Linger writes one file, `~/.config/autostart/com.linger.desktop.desktop`
(or in `$XDG_CONFIG_HOME/autostart` if you set that). To undo it by hand,
delete that file. Removing the Linger package leaves the file behind. It does
nothing once Linger is gone, but you can delete it.

- **AppImage:** it starts the AppImage file you turned it on from. If you move
  or rename that file, the switch shows off again: open the file from its new
  place and turn the switch back on.
- **Moved from the AppImage to a package, or back?** Turn the switch off and on
  in the copy you use now, so sign-in starts that one.
- If you started Linger with a setting such as `LINGER_LINUX_BACKEND=x11` when
  you turned the switch on, sign-in starts it with the same setting, as the
  AppImage's menu entry does.

**Omarchy, Hyprland, Sway, i3 and other window managers.** GNOME, KDE Plasma,
Xfce, Cinnamon, MATE and similar desktops start what's in that folder. A window
manager started on its own doesn't, and Settings says so under the switch.
Start Linger from the window manager's own startup settings instead, and
remove the line to stop:

- **Omarchy:** add this line to `~/.config/hypr/autostart.lua`. For an
  AppImage, put its full path in place of `linger-client`.

  ```lua
  o.launch_on_start("linger-client")
  ```

- **Hyprland** with a `hyprland.conf`: `exec-once = linger-client`
- **Sway** or **i3**: `exec linger-client` in its config file.

If your session runs under uwsm or another systemd session manager, the switch
works as it is, and Settings shows no note.

## If you use an AI agent

Some people run an AI agent on their computer, such as Claude Code or Codex.
Linger comes with skills for it: short instruction files that teach it how to
help with Linger. Linger itself never runs them and doesn't need them. If you
don't use an agent, there's nothing to do here.

They're in a folder called `agent_skills`, inside the folder Linger is
installed in:

| Your computer | Where the skills are |
|---|---|
| Windows, from the `.exe` | `%LOCALAPPDATA%\Linger\agent_skills` (paste that into File Explorer's address bar) |
| Windows, from the `.msi` | `C:\Program Files\Linger\agent_skills` |
| The `.deb` or `.rpm` | `/usr/lib/Linger/agent_skills` |
| Arch or Omarchy | `/usr/share/linger/agents/skills` |
| AppImage | Inside the file: see below |
| Mac | Inside the app: right-click Linger in Applications, choose **Show Package Contents**, then open `Contents/Resources/agent_skills` |

If you chose another folder when you installed Linger on Windows, look in that
one.

To install a skill, copy its whole folder into your agent's skills folder. For
Claude Code that's `~/.claude/skills`, and for Codex it's `~/.agents/skills`
(`~` is your home folder, `C:\Users\<you>` on Windows). The `README.md` beside
the skills says the same. On Arch and Omarchy, `linger-agent-skills` in a
terminal links them into every agent you have, and leaves alone any you copied
there yourself.

An AppImage has no install folder. This takes the skills out of it, into
`squashfs-root/usr/lib/Linger/agent_skills` in the folder you're in (use your
own file's name):

```bash
~/Downloads/Linger_0.3.0_amd64.AppImage --appimage-extract 'usr/lib/Linger/agent_skills/*'
```

A copy you made stays as it is when Linger updates, so copy a skill again to
get the newer one.

## Signing out

**Settings → Account & App → Sign out.** That forgets the server on this
computer. With several servers, **Settings → Servers** signs out of one, and
**Sign out of everything** out of all of them. Your account and everything in it stays exactly where it is.

To change your password, use **Settings → Account & App → Password**, and type the new
one twice. Changing it signs
you out of that server everywhere else at once, including any computer you forgot to sign
out of; the one you change it on stays signed in.

### Where you're signed in

**Lost your phone, or gave a computer away?** You can sign that one device out and leave
the rest alone. On any device still signed in, open **Settings → Account & App → Where
You're Signed In**. The device you're on is first. Under it is every other one, with what
kind it is, when it was last used and when it signed in. Press **Sign out** beside it: its
app goes back to the sign-in screen, and a phone stops getting notifications, at once.
Nothing you wrote is touched, and that device can sign in again with your password. If
somebody else might know your password, change it instead: that signs out every other
device.

**Another device** is one whose app hasn't said what it is yet, usually because it's an
older Linger. With several servers, the list is for the server picked at the top of
Settings, so a lost phone is signed out of each.

**Just after an update, an iPhone can have a second row, "Another device".** That's the part of
it that shares to Linger from other apps. Once the server and the iPhone's app are both updated,
it joins the iPhone's own row, at once or within two weeks. If you lose the iPhone before then,
sign both rows out.

Only you see this list, not even the host does. The kind of device (Windows, Mac, Linux,
iPhone or Android) is all your server keeps about it: no name, no model, no address, no
place. If Settings says the server needs an update first, ask its host, or change your
password, which works on any server.

**Forgot your password?** Ask the host, whoever runs the server, for a **sign-in
link**. Only the host can make one, not a co-host. Paste it into **Server or link**,
choose a new password, and you're in. It works once, within a day, and signs you out
everywhere else. **Settings → Account & App** says who made you one and whether it was
used; if you didn't ask for one, tell the host.

## Deleting your account

**Settings → Account & App → Delete Your Account.** Your account lives on one
server, so this deletes it there and nowhere else; if you're on several servers,
pick the one first. It happens at once and can't be undone, so it asks for your
password.

- **What goes:** your name, status, name style, sound, local time, sign-ins, read
  positions, notification rules, the people you blocked, and your export. The app
  signs out of that server.
- **What you wrote is up to you.** Leave **Also delete everything I wrote**
  unticked and your messages, files, reactions and poll votes stay where they are,
  and show as **Deleted account**, with no name or color. Tick it and they go, the
  way a deleted message does. Votes in a poll that already closed stay either way,
  nameless, because it keeps how it came out.
- **Want a copy first?** **Download your copy first** builds the same archive as
  [Taking everything with you](#taking-everything-with-you).
- **What stays:** your username, so nobody new can take it and pass as you. Reports
  you made, or that were made about you, stay with the host. Group DMs say you left.
  A one-to-one DM stays your friend's, as "Deleted account". What you sent yourself
  is deleted, whichever way you choose. The server's own nightly
  backups still hold a copy until they're replaced, within about a month.

**The host can't delete their own account.** The server would have nobody in charge;
whoever runs the server can shut it down and delete its data instead.

**The host removed you?** Then you can't sign in to do it. Ask the host: they can
delete a removed account for you, with the same choice about what you wrote.

**Don't have the app any more?** Ask your server's host to delete it. Linger the
project holds nobody's data; every account lives on its own server.

---

## Worth knowing

**Whoever runs the server can read everything on it.** There is no end-to-end
encryption in Linger, and it does not claim any. Messages are encrypted while
they travel across the internet, and they sit in a database on someone's
machine. That person is your friend, which is the whole idea — but it is a
different promise from Signal, and you should know which one you are getting.

**Nothing is collected about you.** No telemetry, no analytics, no crash
reports. Not anonymous ones either. There is nothing to opt out of.

**The privacy page** is [linger.im/privacy](https://linger.im/privacy).
**Settings → Account & App → This Computer → Privacy** opens it (on a phone,
**This Phone**). **Report a problem**, beside it, opens GitHub's forms for a
new issue, for something wrong with Linger itself. Issues are public, so leave
out messages, people's names and server addresses. To report somebody on your
server, see [Reporting and blocking](#reporting-and-blocking).

**On Linux, a shared video that plays without sound (or doesn't play at all)**
is missing a decoder. Linux plays video through GStreamer, and the sound in
most videos (AAC) and the picture (H.264) need its libav plugins. From 0.4.5,
the Arch package requires them, a fresh install of the `.deb` or `.rpm` brings
them, and the AppImage carries its own. Updating a `.deb` or `.rpm` from inside
the app doesn't add them, and neither did anything before 0.4.5. Add them
yourself: `sudo pacman -S gst-libav` on Arch and Omarchy,
`sudo apt install gstreamer1.0-libav` on Debian and Ubuntu, `sudo dnf install
gstreamer1-plugin-libav` on Fedora. Then restart Linger. An AppImage older than
0.4.5 ignores what's installed on the computer, so update it instead (#358).

**On Hyprland, including Omarchy, the mouse pointer jumps into a
conversation's window when it opens in a window of its own** (popped out, or
with **Each in its own window**). That's Hyprland, not Linger. When an app
brings one of its windows forward, Hyprland moves the pointer to the middle
of it, and Linger brings the conversation's window forward so you can start
typing. Conversations opened beside the list don't do this: they're in the
window you're already in. Linger leaves this to your desktop rather than working around it. If
you'd rather the pointer stayed put, turn the behaviour off in Hyprland. On
Omarchy, add this to `~/.config/hypr/looknfeel.lua`:

```lua
hl.config({
  cursor = {
    no_warps = true,
    -- Keep Omarchy moving the pointer to your last window when you switch workspaces.
    warp_on_change_workspace = 2,
  },
})
```

On other Hyprland setups, add `no_warps = true` inside the `cursor { }`
block of `~/.config/hypr/hyprland.conf`. Either way it applies to every app,
and to moving focus with the keyboard too: the pointer stays where you left
it.

**On an older NVIDIA card, Linger draws without the graphics card.** Cards
from before the GTX 16 and RTX series (a GTX 980 or 1080, say) need NVIDIA's
older "legacy" driver, the 580 branch. With that driver, on a GTX 980 Ti, Linger
closed when one of its windows was resized while another was open (#229).
Releases after 0.4.2 notice that driver and draw without the graphics card,
which stops it. Typing may feel a beat behind. It also means that computer
can't watch a shared screen, since playing one needs the graphics card: the
screen says "This device can't play Jules's screen" (#729). Watch on a phone
instead. On 0.4.2, or on any computer
where Linger closes the same way, start it with GTK's graphics-card drawing
turned off:

```bash
GDK_GL=disable linger-client
```

To have the menu start it that way on the Arch package, copy its menu entry
and change one line in the copy:

```bash
cp /usr/share/applications/linger.desktop ~/.local/share/applications/
sed -i 's/^Exec=linger-client$/Exec=env GDK_GL=disable linger-client/' ~/.local/share/applications/linger.desktop
```

Delete the copy to go back. Linger leaves a `GDK_GL` you set alone, so to keep
the graphics card on with the legacy driver anyway, start it with `GDK_GL=`
(nothing after the `=`).
