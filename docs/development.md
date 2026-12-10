# Developing Linger

The [README](../README.md)'s Development section has the repository layout and
the three everyday commands. This is everything else: the system packages,
the checks beyond `scripts/check.sh`, how the desktop app starts on Linux,
packaging details, and the things that catch people out. Cutting a release is
in [releasing.md](releasing.md).

## System packages

The desktop app needs system libraries: a webview, ALSA headers for the
microphone, cmake for the bundled Opus codec, the GStreamer plugins for sound
and for shared videos (libav decodes their AAC sound and H.264 picture; without
it a video plays silent, or not at all, #358), and the appindicator library for the tray icon (without it the app runs, but
closing the list quits instead of hiding it in the tray). Sharing a screen on
Linux (#360) needs GStreamer's headers to build and its PipeWire plugin to run:
the shell reads the screen the desktop's portal hands over and encodes it
there (`src-tauri/src/screen_shell/linux.rs`).

```bash
# Debian/Ubuntu
sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev \
                 libayatana-appindicator3-dev librsvg2-dev libasound2-dev cmake \
                 gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-pulseaudio \
                 gstreamer1.0-libav gstreamer1.0-pipewire \
                 libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev
# Arch
sudo pacman -S webkit2gtk-4.1 gtk3 librsvg alsa-lib cmake gst-plugins-base gst-plugins-good \
               gst-libav gst-plugin-pipewire libayatana-appindicator
```

The server needs one thing: ffmpeg, to take videos and sound files. It copies
each one without its tags, which is how a phone video loses where it was filmed
(#651). Without ffmpeg those uploads are refused, and the server tests that need
it skip themselves (CI installs it). `apt install ffmpeg` or `pacman -S ffmpeg`;
the Docker image has it.

## Checks

**Before pushing, run `scripts/check.sh`.** It runs what CI runs for your
branch's changes, sorted the way CI sorts them. Besides Rust and Node, it needs
`python3`: the packaged audio check (`scripts/linux-audio-check.py`) is the one
check still in Python, and `check.sh` runs its tests every time. A docs change
runs the rules lint in under a second; a client change adds the typecheck, unit tests,
Chromium browser tests (and any the branch added or edited, ten times) and the
build's CSP check; a server change adds fmt,
clippy, the Rust tests and bindings drift. `--all` runs everything. Green there
should mean green in CI. Before opening a pull request, run
`node scripts/pr-questions.mjs` too: it prints the questions past reviews
taught for the parts your branch changed ([pr-questions.md](pr-questions.md)). The [testing strategy](testing-strategy.md) has what
runs where, and which kind of test a change needs. Separate checks need
additional services or browser engines:

- `scripts/minio-test.sh` tests S3 against a throwaway MinIO. The workspace
  tests skip S3 without that service. MinIO no longer publishes downloads, so
  build it from source with Go first; the script's header has the command.
- `bash scripts/coturn-test.sh` needs Docker Engine and Compose. It checks
  that the shipped voice relay starts, carries packets to the voice address
  and refuses any other (#501), carries nothing when it has no voice address,
  stops when DNS never answers (so Docker starts it again), and refuses an
  empty secret, without opening host ports or using your server data. CI
  runs this too; it does not replace the voice checks on separate networks.
- The push relay, `push-relay/`, is a Cloudflare Worker with its own
  packages: `cd push-relay && pnpm install`, then `pnpm check` and `pnpm test`
  (`check.sh` runs both when the branch touches it). Its tests use stand-ins
  for Apple and Google and keys made on the spot; deploying it is by hand, in
  [its README](../push-relay/README.md).
- `bash scripts/update-docker-test.sh` needs Docker and network access to
  ghcr.io. It runs `deploy/update.sh` on a real 0.4.2 server, checks it comes
  back as 0.4.3 with a database backup, then runs it again with nothing new.
  `scripts/update-test.sh`, in `check.sh`, covers the rest against a stand-in
  `docker`. CI runs both, and shellcheck on all three.
- In `client`, run `pnpm exec playwright install --with-deps chromium webkit`
  once (`check.sh` needs Chromium), then `pnpm test:browser` for the browser
  tests: layout at every interface size, keyboard use, the list, chat,
  Settings, Search and Media windows, voice controls, downloads and knocks, on
  fixture pages with the desktop shell and the servers faked. They don't
  exercise Linux dictation drivers; see
  [Linux input checks](linux-input-checks.md) for the native comparison
  (`scripts/linux-input-check.sh`). Playwright is a development-only
  dependency; its browsers are not shipped in Linger. CI tests Chromium and
  WebKit. To use an existing Chromium, run
  `LINGER_CHROMIUM_PATH=/usr/bin/chromium pnpm test:browser --project=chromium`.
  None of this replaces trying a packaged app on a real desktop.
- On Linux, Playwright's WebKit won't start outside Debian and Ubuntu (it
  needs their libraries), so `scripts/webkit.sh` runs it in Playwright's own
  Ubuntu image and the tests against it; `check.sh` does this whenever Docker
  works. On macOS and Windows it runs natively. It
  needs Docker Engine and permission to use it: on most Linux systems,
  `sudo usermod -aG docker $USER`, then sign out and back in (membership of
  that group amounts to root on the machine; rootless Docker works too). The
  image is about 3.5 GB, downloaded on first use.

CI picks its jobs with the same sorting (`scripts/ci-scope.mjs`), from the
whole PR rather than its last commit, so a docs-only follow-up to a code PR
still tests the code. The
[testing strategy](testing-strategy.md#what-a-change-sets-off) has the table.
Obsolete PR runs are cancelled. Browser failures retain screenshots and traces
for seven days.

There is no automated signed-in desktop check yet. The three-person
walk-through that drove the previous client was retired with it (#306); it's
still at `218cc2b:scripts/desktop-check.py`, and a Buddy list version is T-1820. Until then, the
packaged checks below prove the app starts and plays sound, and the rest is
tried by hand in the real app.

## Packaged audio

`tauri.conf.json` names the packages it builds (`deb`, `rpm`, `appimage`,
`msi`, `nsis`, `app`, `dmg`) instead of `"all"`: since Tauri 2.13, "all" also
builds a pacman package on Linux, and Linger's Arch package is its own
(`packaging/arch`) (#956). Tauri 2.13's .deb and .rpm also carry a GStreamer
plugin the bundler downloads, `libgsttauriasset.so` (about 190 KB, checked
against a hash Tauri pins), and so does the AppImage, which bundles
GStreamer. It plays `asset://` media, which Linger never asks for. In the
.deb and .rpm nothing loads it: it sits in its own folder, which the app only
adds to GStreamer's plugin path with Tauri's `protocol-asset` feature, and
Linger leaves that off. In the AppImage it sits with the bundled GStreamer
plugins, so GStreamer loads it and registers what it offers when it scans
them, as it does every plugin there, and then never plays anything with it.
Tauri has no setting to leave it out.

Notification chimes need the WebView's audio runtime as well as the native
voice engine. AppImages bundle GStreamer playback plugins; DEB/RPM packages
require them through the package manager. Both Windows installers install
WebView2 if it is missing (an internet connection is required for that step).
Build distributable AppImages on Ubuntu 22.04, where Tauri supports bundling
the media runtime. The AppImage plays shared videos with the libav GStreamer
plugin on a trimmed FFmpeg (#358): install `gstreamer1.0-libav` and `nasm`, run
`scripts/appimage-ffmpeg.sh /tmp/ffmpeg` (it keeps the source it downloads in
`~/.cache/linger-downloads`), and build with
`LD_LIBRARY_PATH=/tmp/ffmpeg/lib`, or the AppImage takes Ubuntu's full FFmpeg
and grows by about 45 MB (`scripts/appimage-ffmpeg-check.sh` catches it). Build
with `LINUXDEPLOY_EXCLUDED_LIBRARIES='libwayland-*'`. Tauri's bundler runs
linuxdeploy (build 07333c6, since Tauri 2.12), which reads it and leaves
libwayland out: a libwayland from Ubuntu 22.04 in the AppImage leaves the
window empty on a newer Mesa (an AMD or Intel GPU on Arch or Omarchy) (#479;
`scripts/appimage-wayland-check.sh` catches it). The AppImage carries Linger's
AppStream metainfo (`src-tauri/linux/im.linger.Linger.appdata.xml`), which
Linux app catalogs read for its summary and screenshots;
`scripts/appimage-appstream-check.sh` checks it's there, valid, and that the
screenshots it names are in `docs/screenshots/`. See
[packaged audio checks](packaged-audio-checks.md)
for runtime and chime-onset tests. These checks also need Node and installed
client dependencies (`cd client && pnpm install --frozen-lockfile`): the probe
bundles the current sound player before running it inside each package.
`scripts/linux-next-check.mjs` and `client/scripts/windows-next-check.mjs` check
the Buddy list client itself starts in the packaged app, signed in nowhere,
and the Windows one keeps a screenshot of it. The Linux one also checks WebKit's
network process speaks HTTP/1.1 only (#646). The Windows check also opens
Settings and a conversation's own window the way the list does and waits for each to draw:
a window built from a synchronous command deadlocks WebView2 (#205), so every
window-building command in `src-tauri/src/window.rs` is `async`. No test code
is shipped in the app. See [the testing strategy](testing-strategy.md).

## How fast it opens

`scripts/startup-time.mjs` opens a release build of the app again and
again, signed in to two filled throwaway servers, and times it from the
process starting to the list on screen, from outside: it photographs a
screen of its own with `grim`, so it needs Hyprland. It also adds up the
memory of the app and its WebKit processes, and their idle processor use.
Give it two builds and they take turns, which is the only fair way to
compare them on a machine doing other work. The build it needs, what it
measures and what it found are in [performance.md](performance.md).

## Voice at raid size (#197)

`crates/linger-sfu/tests/load.rs` puts 50 stand-in people in one voice room on
the forwarding server, joining at once, then measures ten seconds with three
talking, at the quality the server's offers ask for (96 kbit/s at fifty, 128
at twenty or fewer, #431): once with everybody else sending silence, as apps
before 0.4.9 do, and once with them sending nothing, as the apps now do. Each
talker says how loud it is, each a little quieter than the last, and the
server passes on only the six loudest and never silence (#197). It prints the
forwarding thread's CPU (from /proc, so Linux), the packets a second it
delivered, the worst share any listener heard of the voices passed on to it,
and the longest answer to an offer. It's ignored in ordinary runs:

```bash
cargo test -p linger-sfu --release --test load -- --ignored --nocapture
LINGER_LOAD_PEOPLE=60 LINGER_LOAD_TALKERS=5 cargo test -p linger-sfu --release --test load -- --ignored --nocapture
```

It measures the server's share of the work on this machine, not how a raid
sounds across real networks.

`crates/linger-server/examples/voice_load.rs` is the same room against a real
server somewhere else. It signs the stand-ins up on a fresh server, joins them
through the gateway and sends their voice over UDP from this machine, the way
the app does, each talker saying how loud it is. It prints how much of the
voices passed on every listener heard (up to six, the most a room passes on,
#197), how many voices each heard, and how long a packet took from here,
through the server and back, overall and five seconds at a time. It needs a server with `LINGER_VOICE_ADDRESS` set, no data
yet, and its port 8420 reachable over plain HTTP, so use a throwaway one and
never a real server. Give it the setup token from that server's log:

```bash
LINGER_LOAD_SERVER=http://203.0.113.7:8420 LINGER_LOAD_SETUP=<token> \
  cargo run -p linger-server --release --example voice_load
```

`LINGER_LOAD_PEOPLE` (50), `LINGER_LOAD_TALKERS` (8), `LINGER_LOAD_SECONDS`
(60) and `LINGER_LOAD_OLD` (0, people on an app from before 0.4.9 sending
silence) change the room. It can't see the server's CPU; watch that on the
server itself (`top`) while it runs.

### Screen sharing end to end

`scripts/screen-loop.mjs` checks screen sharing (#360) the whole way through a
real server: it builds and starts a throwaway `linger-server` on 127.0.0.1 with
voice on, puts two people in a room's voice through real gateway sessions, and
has one browser page share a screen that changes colour while another watches
through the server, at 30 and at 60 frames a second. The pages are
`client/tests/fixtures/screen-loop.html`, served by Vite. It passes when the
watcher's colours follow the sharer's.

```bash
node scripts/screen-loop.mjs
```

To watch with WebKit as well, start Playwright's WebKit server the way
`scripts/webkit.sh` does and give its address in `LINGER_WEBKIT_WS`. It can't
use a real screen or a real Windows picker; that check is the real app.

It can run against a test server of your own instead, over the internet and
through its HTTPS proxy, which is how the numbers in `docs/host-guide.md`
were measured. Never point it at a server people use: it makes accounts and
a room there. Give it the address and the token from the server's setup link,
and the host password to make (or, on a later run, the one it made):

```bash
LINGER_LOOP_SERVER=https://test.example LINGER_LOOP_SETUP=<token> \
  LINGER_LOOP_PASSWORD=<a password> LINGER_LOOP_WATCHERS=8 node scripts/screen-loop.mjs
```

`LINGER_LOOP_WATCHERS` adds a load test after the colour checks: a busy 1080p
screen at 60 frames a second, watched by that many people at once for
`LINGER_LOOP_SECONDS` (30). The watchers past the first are screen sockets
that only count what reaches them, so the server does the work it does for
real people without a browser decoding every copy. It passes when every
watcher gets as many frames as the best one. Run `docker stats` on the server
meanwhile to see what it costs.

### How evenly a share's frames go

After the colour checks, `scripts/screen-loop.mjs` measures how smooth a share
is (#1028): a busy 1080p screen at 60 frames a second, drawn in a worker so it
keeps coming like a game's, for `LINGER_LOOP_MEASURE_SECONDS` (15) in three
cases. The sharing page in front; hidden, as a covered window is; and the
watcher on a line that delivers in bursts (`LINGER_LOOP_LINE`, megabits a
second and milliseconds between bursts, `10:50`; left out against a server of
your own). It prints a table of frames a second and the gaps between them at
each step (from the screen, sent, arrived, shown) and where frames were
dropped, from the same counts as the app's details line
(`client/src/lib/screen/details.ts`). It reports and never fails on them: the
numbers depend on the computer. With `LINGER_WEBKIT_WS` set, WebKit watches
each case too. `LINGER_LOOP_MEASURE=0` skips it.

The sharing page is a Chromium of its own, driven over its debugging protocol
rather than by Playwright (`scripts/screen-measure.mjs`): a page Playwright
drives always counts as visible, since its focus emulation tells Chromium the
page is being captured, so it never hides however it's covered.

`scripts/screen-windows.mjs` does the same for the Windows app's path on a
Windows computer: Edge shares the whole screen while a window of its own draws
a busy picture, with the sharing window in front, covered, then minimized,
against a stand-in for the screen socket. GitHub runs it on its Windows
machine when the screen code changes (`.github/workflows/screen-windows.yml`),
or when asked; the table is in the run's summary. Off Windows it draws the
picture in a worker and hides the page instead, to try the script anywhere.

## Sound on Linux

The desktop app asks the desktop's sound server for microphones and speakers
when one is running (PulseAudio, or PipeWire answering as PulseAudio), and
ALSA when none is (#905, `voice::device::host`). The sound server lists what
the desktop's own sound settings list, by those names. ALSA lists every card
several ways and its plugins beside them: 43 outputs and 24 inputs on a
computer whose desktop shows 9 and 6. Four things go with the sound server,
all in `client/src-tauri/src/voice/device.rs`:

- every stream asks for one 20 ms frame at a time (`stream_config`). Left to
  itself the server buffers about two seconds;
- the "Monitor of …" inputs, recordings of what each output plays, are left
  out of the list (`microphones`);
- "System default" follows the desktop's default when it changes
  (`Following`): a stream opened on the server is on one device, where ALSA's
  `default` was whatever the server's default was.
- what's asked of the server (the lists, which device is the default) goes
  to one connection the app keeps (`host`). The library makes a connection
  for each host it's asked for, and against PipeWire a host let go after a
  question often left its connection and a thread behind for good: 43 of
  120. Each stream has a connection of its own (`stream_host`), which ends
  cleanly with the stream. They can't share the kept one: PulseAudio
  refuses a second playback stream on a connection while the first plays,
  so the speakers for a call wouldn't open while a chime's were still open.
  When the server is restarted every connection goes with it, the streams
  hear of that, and they're built again on new ones.

The library that talks to the server (`pulseaudio`) is built optimized even
in debug builds (`profile.dev.package` in `client/src-tauri/Cargo.toml`).
Unoptimized, its one reading thread couldn't keep up with a call, and
opening the speakers never finished.

`LINGER_AUDIO=alsa` keeps the app on ALSA, for telling whether a sound problem
is the sound server's way in. A device picked in Settings is remembered by
its name, and the two list different names, so switching between them puts
the choice back on the system default.

`scripts/linux-voice-check.sh` runs the path on real streams: it starts a
private PulseAudio with two pairs of pretend devices, each a speaker that
plays to nowhere and a microphone that hears it, and checks that the lists
hold those four, that a tone played comes back within half a second (it
takes about 60 ms), that asking the server things opens no connections and
a stream's connection goes when it does, that a microphone and speakers on
the default in place of ones that are gone follow the default to the other
pair when it moves, and that after the server is stopped and started again
a tone comes back by itself (about two seconds). It needs the `pulseaudio` daemon itself, which a desktop on
PipeWire doesn't have, and says so and passes without it; CI's shell job
runs it on every change to the shell. On such a desktop it runs in a
container that has the daemon, given the tests already built:
`scripts/linux-voice-check.sh <test binary>`, where
`cargo test --lib --no-run` in `client/src-tauri` names the file.

CI's is PulseAudio because it starts with one command. Most desktops run
PipeWire, so the same test was run by hand against a private PipeWire 1.6
(`pipewire`, `wireplumber` and `pipewire-pulse` under `dbus-run-session`,
the pretend speaker and microphone made with `pactl load-module`) when this
was built: 63 ms, the default followed in 1.3 s, no connection left behind,
and sound back 0.7 s after all three were stopped and started. PipeWire
doesn't move a stream when the default moves, where PulseAudio does, so
there the following is Linger's own doing. Worth doing again after a change
to how streams are opened.

## How the desktop app starts on Linux

Linux v0.3.3 selects native Wayland when a Wayland display is available, so
simulated dictation typing avoids the AppImage launcher's X11 path. Other
desktops keep their existing backend. `LINGER_LINUX_BACKEND=x11` or `wayland`
remains an explicit per-launch override. Linux startup also sets
`__NV_DISABLE_EXPLICIT_SYNC=1` unless already set, which stops NVIDIA +
Wayland machines closing on launch with `Error 71`, so `pnpm tauri dev` needs
no prefix. WebKit's GPU display path (GBM) is on under native Wayland for
packages that use the system's WebKit, because turning it off puts every frame
a beat behind the keyboard (#169). It is off in the AppImage, whose bundled
WebKitGTK 2.50.4 aborts creating a GBM display on NVIDIA + Wayland machines
(#187), and off under X11. If a launch that tried it dies before drawing, the
next launch notices and writes `~/.local/state/linger/gbm-off-<webkit version>`,
keeping that WebKit off it (delete the file to try again). A second copy
started while Linger runs (`pnpm tauri dev` included) hands over to the running
one and quits, and leaves that record alone, because the running copy holds
`running.lock` there (#447). An explicit
`WEBKIT_DMABUF_RENDERER_DISABLE_GBM` always wins. With GBM off on a computer
with two GPUs, the page can draw on a different GPU from the window, which then
stays grey (#433), so startup also sets `WEBKIT_DMABUF_RENDERER_FORCE_SHM=1`
there unless it is set: frames go to the window in ordinary memory. On
NVIDIA's legacy driver (the 580 branch and older), startup also sets
`GDK_GL=disable`, because GTK's GL drawing crashed there when a Linger window
was resized with another open (#229); WebKit then paints on the CPU. An
explicit `GDK_GL` always wins. Startup also sets `SOUP_FORCE_HTTP1=1`, so the
window's requests use HTTP/1.1: over HTTP/2 a connection that died during a
long sleep swallowed the token refresh for about 15 minutes (#646). It ranks
the hardware H.264 and VP8 decoders out of WebKit's way (`GST_PLUGIN_FEATURE_RANK`,
#730), and sets `WEBKIT_GST_DISABLE_GL_SINK=1`, so a chat video's software-decoded
frames don't go through GStreamer's GL upload, which showed them solid green on
NVIDIA (#756); an explicit value of either wins. These choices happen before
GTK and change no desktop settings.
See [Linux input checks](linux-input-checks.md) for evidence and limits.

## The Buddy list client

The app is the Buddy list client (`client/src/next/`,
[architecture](design/architecture.md), [design system](design/system.md)),
from 0.4.0. `client/src/lib/` is the logic its windows share, and
`client/src/generated/` the wire types. The previous client, kept behind
`LINGER_CLASSIC=1` through 0.4.3, was deleted (#306); that variable does
nothing now.

```bash
cd client && pnpm tauri dev
```

Closing the list window keeps Linger running in the tray (and in voice) until
you pick Quit from the tray menu; Settings → Windows can make closing it quit
instead. On a Linux desktop with no tray (no StatusNotifier host, or no
`libayatana-appindicator`), closing the list quits, since there would be no
way back to it. Only one copy of Linger runs at a time: starting a second one
shows the first one's list, so quit an installed copy before `pnpm tauri dev`.

To look at pieces without the desktop shell, run `pnpm exec vite` in `client/`
and open any of these pages:

- `/tests/fixtures/kit.html`: every component in every state;
- `/tests/fixtures/next-list.html`: the buddy list on the prototype's evening.
  Add `?servers` for the prototype's three servers (the first open, the rest
  folded), with `&folded` or `&open` to start them all one way, `&quiet` to
  quiet the guild, `&awayfail` to have one server refuse an away message, and
  `&voice` to be in voice;
- `/tests/fixtures/next-chat.html`: the conversations' view on the same evening. Add
  `?voice=mine`, `?voice=elsewhere` or `?voice=off` for the voice strip's
  states, `?tab=d-jules` to open another tab first, `?big` for a room of 5,000
  messages (`&paged` to load it a page at a time), and `?fail` to have every
  send refused;
- `/tests/fixtures/next-list-window.html` (`?one` for a single server): the
  real list window, restoring sign-ins and connecting to three faked
  servers. `?one&signedout` opens it on the sign-in screen (the password
  `wrong` is refused, invite `DEAD` and setup token `used` are spent);
  `?revoked` and `?nokeyring` show its two warnings; `?noinfo` has one
  server never say its name;
- `/tests/fixtures/next-knocks.html` (`?voice`): knocks landing on the list;
- `/tests/fixtures/next-chat-window.html?room=r-general` and
  `/tests/fixtures/next-settings-window.html`: the real chat and Settings
  windows, wired, with the desktop shell, the list window and the server
  faked in the page (`tests/fixtures/next/desktop.ts`). The options are listed
  at the top of each page's `.tsx`;
- `/tests/fixtures/next-chat-parity.html?room=r-general`: the same real chat
  window with the server doing more: files going up (`?holdparts`,
  `?flakystore`, `?uploadrefuse`), older history to page through
  (`?many=1200`), refused edits and deletes (`?refuse`) and a send nobody
  answers (`?hang`), for `next-chat-parity.spec.ts`;
- `/tests/fixtures/next-settings.html`: the Settings window on the same
  evening. Add `?section=invites` (any section) to open on it, `?member` to
  lose Hosting, `?servers` for three servers, `?fail` to have every save
  refused, `?away`, `?long`, and `?devices=none` or `?devices=looking`;
- `/tests/fixtures/next-search.html` and `/tests/fixtures/next-media.html`:
  search and the media collection on the same evening, each a pane in a box
  the page gives it (`?w=340` for a narrow one), with a fake server in the
  page (`tests/fixtures/next/finds.ts`). Add `?servers` for three servers
  (`&start=guild` to open from one), `?loading`, `?fail`, `?failsecond`,
  `?many` for paging and `?long`. Search also takes `?slow`, `?failguild` and
  `?archived`; media takes `?empty`, `?starfail`, `?slowstar` and `?lazy`.
  The full lists are at the top of each page's `.tsx`.

Their Playwright specs (`kit.spec.ts`, `next-list.spec.ts`,
`next-servers.spec.ts`, `next-chat.spec.ts`, `next-settings.spec.ts`,
`next-search.spec.ts`, `next-media.spec.ts`) measure the rules in
`docs/design/system.md`;
`next-chat-window.spec.ts` checks what a conversation's own window asks of the
list window and the server, and `next-side.spec.ts` the tabs beside the list in
the real list window: unfolding, folding and the window's size (#337).

## The emoji list (#359)

`client/src/lib/emoji/data.ts` is every Unicode emoji with its shortcodes,
made from Emojibase (a dev dependency; only what the script writes ships):

```bash
cd client && node scripts/emoji-data.mjs
```

Run it after updating `emojibase-data` for a new Unicode emoji version, and
commit the result. The app loads the list the first time the picker or a `:`
in the message box wants it.

## Icons and Windows packaging

Every app icon is the door with its light on (#961), drawn by
`node scripts/app-icons.mjs` with the shapes of `assets/logo/linger-door.svg`;
run it from the repository root after `pnpm install` in `client`, after
changing the artwork or the looks. It has the pinned Tauri CLI make the
computer apps' PNG, Windows ICO and macOS ICNS files (the door in a rounded
square), and the phones':

- **Android**, into `client/src-tauri/gen/android/app/src/main/res`: a
  launcher icon per look in `scripts/app-icon-looks.mjs`, in layers (the
  ground, the door, and the one-color door Android colors to the wallpaper
  when Themed icons is on), with a flat one for Android 7, which has no
  layers. The manifest has a launcher entry per look, and one is on
  (`AppIcon.kt`).
- **The iPhone**, into `client/src-tauri/gen/apple/Assets.xcassets`: an icon
  set per look, one 1024-pixel picture each, from which Xcode makes the
  sizes. The door's has the Dark and Tinted versions iOS shows when a person
  picks those for their Home Screen; the others are alternate icons
  (`ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES`, `AppIcon.swift`).
- **The picker** in Settings › Appearance: a small picture of each look, in
  `client/src/next/app/settings/app-icons`.

"The original" look is the pixel porch the app started with: the
[round artwork](<../assets/logo/Linger Pixel Porch Icon Set FINAL.png>) on
Android, and on the iPhone its
[square version](<../assets/logo/Linger Pixel Porch Icon Square.png>) (#691),
the round picture with its frame taken off and the scene carried on into the
corners. A new look goes in `scripts/app-icon-looks.mjs` and the script's
artwork, then in each list `scripts/app-icons.test.mjs` names.
Use `node scripts/app-icons.mjs --check` to verify the committed files without
changing them. The [app icon audit](app-icon-checks.md) explains the
package checks and remaining visual checks. Packaging changes run an unsigned
Linux/Windows test build; these artifacts do not ship an update. Published
v0.2.0 includes the porch icon; older v0.1.0 downloads have the previous icon.

The app and installer display name is **Linger**. The MSI upgrade code is
pinned to its original value, so the change from `linger` to `Linger` did not
create a separate Windows application. Windows MSI upgrades preserve renamed,
moved or deleted desktop shortcuts; they refresh the original desktop shortcut
only when it is still present.

The MSI uses `client/src-tauri/windows/main.wxs`, the pinned Tauri CLI's
template with Linger's desktop-shortcut search and condition in place of
upstream's (`DESKTOPSHORTCUTEXISTS`, since Tauri 2.13), because Linger's also
lets a repair through. When updating Tauri, compare it with the upstream
template named in its header, and keep Linger's rule instead of upstream's,
never both. The NSIS
installer keeps Tauri's template and adds hooks,
`client/src-tauri/windows/installer-hooks.nsh`: an update waits up to ten
seconds for a program file something else has open, instead of asking
([#568](windows-update-checks.md#a-busy-program-during-an-update-568-2026-10-11)),
and since Tauri 2.12 an install or uninstall waits for it before the
template's check, which would close whatever holds it
([#836](windows-update-checks.md#tauri-212-closes-whatever-holds-the-program-836-2026-11-03)).
Check the hooks against the template when updating Tauri too. Windows
package checks install the published 0.3.0 MSI, upgrade to the newly built
package, and check original, renamed, moved and deleted desktop shortcuts,
including uninstall cleanup. See [the update check](windows-update-checks.md).

## The phone app (Android)

The phone app is built from the same `client/src-tauri` crate (SPEC §4.15,
`docs/tasks/mobile.md`). Desktop-only code is behind `#[cfg(desktop)]`, phone
builds register only what `phone_app` in `src/lib.rs` lists, and
`capabilities/phone.json` is the phone's one capability file. The Android
project Tauri generated is `client/src-tauri/gen/android`; the phone
identifier, `io.github.itsmattguenther.linger`, is in
`tauri.android.conf.json` and `tauri.ios.conf.json`.

Android builds on Linux. iPhone builds need a Mac. Nobody on the project has
one, so they run on GitHub's (`ios.yml`, docs/releasing.md, "The iPhone"). The
Xcode project, `client/src-tauri/gen/apple`, came from `tauri ios init` on one
of those Macs and is committed. Its `project.yml` is what XcodeGen makes the
`.xcodeproj` from, so a change goes in both, or in `project.yml` and a fresh
`xcodegen generate` on a Mac. The oldest iOS it runs on is
`bundle.iOS.minimumSystemVersion` in `tauri.ios.conf.json`, and the same
number is in `project.yml`, both of the `.xcodeproj`'s
`IPHONEOS_DEPLOYMENT_TARGET` lines and the `Podfile`; `ios.yml` fails a build
whose app says otherwise (#743). The iPhone's Info.plist additions (the
microphone, camera and local network wording, the encryption answer) are in
`client/src-tauri/Info.ios.plist`, which `tauri ios build` merges in. The
privacy manifest, `linger-client_iOS/PrivacyInfo.xcprivacy`, is in the
`.xcodeproj`'s resources, and XcodeGen picks it up from `project.yml`'s
`linger-client_iOS` folder (#779). The share extension (#785) is a second
target, `LingerShare`, in `client/src-tauri/gen/apple/ShareExtension`: Swift,
with its own Info.plist kept by hand. The App Group it shares with the app is
in both entitlements files and in `project.yml`, since XcodeGen writes
entitlements from there. The notification extension (#889) is a third,
`LingerNotifications`, in `client/src-tauri/gen/apple/NotificationService`,
with the same App Group ("Phone notifications on an iPhone", below). Anything the phone app writes outside `tmp` and
`Library/Caches` is marked to stay out of iCloud backups (SPEC §4.15), as the
extension marks its folder (#792); on Android, `allowBackup="false"` covers
it.
`scripts/app-icons.mjs` writes the iPhone's icon sets too, the door's and
the five other looks' ("Icons and Windows packaging" above).

1. Install [Android Studio](https://developer.android.com/studio) (Arch: `yay
   -S android-studio`) and run its setup once (Standard). Then, in **SDK
   Manager → SDK Tools**, tick **NDK (Side by side)** and **Android SDK
   Command-line Tools**.
2. Install a **Java 21** JDK (Arch: `sudo pacman -S jdk21-openjdk`). Android
   Studio brings Java 25, which the Gradle in `gen/android` can't run on:
   the build stops at `Unsupported class file major version 69`.
3. Add the Rust targets: `rustup target add aarch64-linux-android
   armv7-linux-androideabi i686-linux-android x86_64-linux-android`.
4. Point the tools at all of it, in your shell's startup file:

   ```bash
   export JAVA_HOME=/usr/lib/jvm/java-21-openjdk   # wherever your Java 21 is
   export ANDROID_HOME="$HOME/Android/Sdk"
   export NDK_HOME="$(ls -d "$ANDROID_HOME"/ndk/* | sort -V | tail -1)"
   export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
   ```

5. Start a virtual phone (Android Studio's **Device Manager**, or
   `emulator -list-avds` then `emulator -avd <name>`), or plug in a phone with
   USB debugging on. Then, in `client/`: `pnpm tauri android dev`. The first
   build downloads Gradle and its plugins and takes a few minutes.

A server on this computer is reachable from the virtual phone after
`adb reverse tcp:8420 tcp:8420`, as `http://localhost:8420`. Dev builds may use
`http://localhost`; release builds can't, as on desktop. The emulator's other
name for this computer, `10.0.2.2`, is a home-network address to Android 17,
so Linger asks for Nearby devices before reaching it, as it would for a server
at home (#842); a voice address there (`LINGER_VOICE_ADDRESS=10.0.2.2:3479`)
needs that too, since `adb reverse` carries no UDP.

**If `adb` starts crashing every few seconds** during `pnpm tauri android dev`
(seen on one machine, 2026-10-02: one core dump of `adb -L tcp:5037
fork-server server` every ~2.5 s, from the CLI checking whether the app is
still running), stop the CLI. The installed dev build still works without it:
run `pnpm dev --host 127.0.0.1`, then `adb reverse tcp:1420 tcp:1420`, and open
Linger on the phone.

**The phone's layout in a browser:** add `?shell=phone` to the page's address
(`core/phone.ts`) and make the window phone-sized;
`tests/browser/next-phone.spec.ts` does that. To look inside the page on a
phone or emulator, a debug build can be inspected from Chrome's
`chrome://inspect`.

**Phone notifications on Android (#830, #888)** come through Google's
Firebase Cloud Messaging, the only way to wake a closed Android app. The app
takes Firebase's messaging library and nothing else of Firebase's, with its
analytics and its starting by itself switched off in the manifest
(`client/src/next/privacy.test.ts` checks both). Firebase's settings for
Linger's project are `gen/android/app/google-services.json`, which is
committed: it names the project and holds no secret (the keys that send are
the relay's, `push-relay/README.md`). A virtual phone needs a system image
**with Google Play** (or Google APIs) to get a push address; without Google's
services the switch in Settings says so. The Kotlin that opens a notification
has its own tests, against RFC 8291's example and against what the server
makes (`crates/linger-server/tests/fixtures/push-notification.json`); from
`client/src-tauri/gen/android`: `./gradlew -q :app:testUniversalDebugUnitTest`
(CI runs it in `desktop.yml`'s Android job). Notifications travel through
Linger's relay, so a test end to end needs a server with `LINGER_PUSH` on, a
phone signed in to it over https, and a real message from somebody else.

**Phone notifications on an iPhone (#830, #889)** come through Apple's push
service. The relay sends each with `mutable-content`, so iOS first runs the
notification extension, `LingerNotifications`
(`client/src-tauri/gen/apple/NotificationService`, Swift, its Info.plist kept
by hand): it opens the notification with the keys the app keeps for each
server, in one Keychain entry in the App Group's access group, and shows the
server's words, grouped by conversation. If it can't, iOS shows the relay's
fallback, "Open Linger to see it." Everything else is the app's Rust
(`src-tauri/src/phone_push/ios.rs`): iOS's permission question, the push
address (two methods added to tao's app delegate at the start, since Apple
answers there), making and keeping the keys, and taps. The app's entitlements
carry `aps-environment`: `development` in the file, as Xcode writes it, and
`production` in a TestFlight build's signature, which `ios.yml` checks. A
debug build's address is for Apple's sandbox and a release build's for
Apple's own (`PushService`). The extension's tests build its own files for a
Mac with a test of their own, against RFC 8291's example, the server's
fixture and the keys as the Rust writes them
(`gen/apple/NotificationServiceTests/keys-table.json`, which the Rust's test
reads too); `share-window.yml` runs them, and its comment has the command.
Without a Mac, `PushCrypto.swift`, `PushNote.swift` and the test run the same
in Swift's Docker image (`swift:6.1`) as a small package that depends on
`swift-crypto`, with `PushCrypto.swift`'s `import CryptoKit` changed to
`import Crypto`, the same API. A notification end to end needs a TestFlight
build on a real iPhone.

**The store's age check (#953, SPEC §4.15)** asks the age the store holds for
the person, only where the store says a law makes it: Rust's
`phone_age_check` (`src-tauri/src/phone_age.rs`) answers the page `child` or
`ok`, and the page (`core/ageCheck.ts`, `app/list/AgeGate.tsx`) waits for it
3 seconds at most before the list opens. On an iPhone it's `gen/apple/linger-client_iOS/AgeCheck.swift`, the
app's one Swift file, behind one C function; on Android, `AgeCheck.kt`, which
Rust calls through JNI. Their decisions have tests of their own: the Swift
one in `gen/apple/AgeCheckTests` (`share-window.yml` runs it; without a Mac,
`docker run --rm -v "$PWD/client/src-tauri/gen/apple:/src:ro" -w /tmp
swift:6.1-noble bash -c 'swiftc /src/linger-client_iOS/AgeCheck.swift
/src/AgeCheckTests/main.swift -o t && ./t'`), the Kotlin one against Google
Play's own fake (`./gradlew -q :app:testUniversalDebugUnitTest`). In a
browser, the list window's fixture takes `?age=child`. Anywhere no law
applies, both answer `ok` without asking, so a real "under 13" needs Apple's
sandbox: an iPhone in Developer Mode, Settings → Developer → Sandbox Apple
Account → Manage → Age Assurance → "Under 13". The phone's own log says
which way each check went (`age check: …`), never the age.

On a virtual phone with an NVIDIA card, the emulator may switch itself to
drawing on the CPU ("Your GPU drivers may have a bug"). It works, but the
phone's graphics driver crashed the app once when it was reinstalled while
running; opening it again was fine.

**The release key (T-1604).** A release's `.apk` is signed with one key, kept
off the repo, so each release installs over the last on people's phones. A
debug build is signed with Android's debug key instead, so it won't install
over a release (or the other way round): uninstall first, which signs you out.

- `scripts/android-key.sh` makes the key once, in
  `~/.local/share/linger/android-release.jks` with its password beside it,
  writes the key's public fingerprint to
  `client/src-tauri/android-release-cert.sha256` (committed), and prints the
  backups to make and the two secrets to set in the `release` environment
  (`ANDROID_RELEASE_KEYSTORE`, `ANDROID_RELEASE_KEYSTORE_PASSWORD`). It never
  replaces a key, or a committed fingerprint for a different one.
- The release workflow's `android` job runs `scripts/android-signing.sh`:
  `check` (also in preflight), then `setup`, which writes
  `gen/android/keystore.properties` for `build.gradle.kts` (git ignores it),
  then `verify` on the built `.apk` before adding it to the draft as
  `Linger_<version>_android-arm64.apk`. `scripts/android-signing-test.sh`
  (CI's rules job) feeds `verify` what real apksigners print.
- Google Play's bundle (`.aab`) is signed with the same key, by
  `.github/workflows/play.yml`, and checked with
  `scripts/android-signing.sh verify-bundle`. Play signs what it ships with
  this key too (docs/releasing.md, "Google Play").
- If that job fails once the desktop draft is up, build the `.apk` from the
  tagged commit with the key (below), check it with
  `scripts/android-signing.sh verify`, and add it to the draft with
  `gh release upload v<version> Linger_<version>_android-arm64.apk`.
- To sign a release build on your own machine, with the key: export the two
  secrets' values and run `scripts/android-signing.sh setup`, then
  `pnpm tauri android build --target aarch64 --apk`. Without a
  `keystore.properties` the release build comes out unsigned.

## The iPhone in the simulator

Nobody on the project has an iPhone to test on, and a round trip through
TestFlight to a friend's phone takes the best part of an hour. So
`.github/workflows/ios-simulator.yml` builds the iPhone app for the iOS
Simulator on one of GitHub's Macs, starts it on a simulated iPhone, and
drives it with [Maestro](https://maestro.dev), which taps and types the way a
person does. It builds with Xcode 27.1, as the TestFlight build does, and
runs on the plain iPhone (an iPhone 17) of the newest iOS that has one. It
runs every night on `main`, on a pull request that changes the phone app's
own files (the flows, the Xcode project, the shell's code only a phone
builds, this workflow and the scripts it runs; `scripts/ci-scope.mjs`,
`simulator`, says exactly) or is a release's (it adds `docs/releases/<version>.md`) once it's
out of draft (#933), and by hand. A change to the page or to what both apps
build waits for the nightly run, which opens an issue when it fails (Matt,
2026-11-24, after #955: the run was 35 to 60 minutes, and most of its
failures were GitHub's Mac or the flows). A pull request runs only the
start flows, the four below tagged `start`, which need no Linger server, so
no server is built or started: about 20 minutes. The nightly run, a
release's pull request, a run by hand and a pull request that changes the
run's own flows, workflow or scripts run every flow, about 40 minutes
(#971; `scripts/ci-scope.mjs`, `simulatorFlows`). Run it by hand on a
branch whose change a phone would feel most:

```bash
gh workflow run ios-simulator.yml --ref <your-branch>   # whatever the branch changed
gh workflow run ios-simulator.yml --ref <your-branch> -f xcode=26.6   # with Xcode 26.6, to tell whether a problem is Xcode 27's (#839)
gh workflow run ios-simulator.yml --ref <your-branch> -f flows=start  # only the start flows, as a pull request runs them
gh run download <run-id> -n iphone-simulator            # the pictures and logs
```

**What it does**, in `client/tests/ios/` (`config.yaml` has the order; each
flow carries on from where the last left the app; the first four are the
start flows):

1. `first-screen.yaml`: the app starts and shows the screen for joining a
   server.
2. `link-open.yaml`: a `linger://invite` link, opened the way iOS opens one
   (`xcrun simctl openurl`), lands in that screen's box with Linger open,
   and the screen says it came from a link (#607).
3. `link-closed.yaml`: the same with Linger closed, so the link starts it.
   Under the scene life cycle iOS hands that link to the scene, which tao
   passes on only from 0.38 (tauri-apps/tao#1248; Linger built tao from a
   copy with the fix until then, #836, #956), so this is the check that
   fails if it's lost (#788, #835).
4. `plain-http.yaml`: a server's plain `http://` address is refused with
   "Couldn't reach …", as in every installed app: their CSP
   (`tauri.conf.json`) allows only `https:` and `wss:`. So the check doesn't
   sign in that way. With the start flows alone, something else answers
   plain http there, so the app still has something to refuse.
5. `set-up.yaml`: a real server, built from the branch as a host runs it
   (a release build: a debug one hashes passwords too slowly for the app's
   30-second wait) and running on the same Mac with a temporary data folder,
   is set up from its setup link, through the app's form, and the app lands
   on its empty list.
6. `room.yaml`: a room made on the server (`seed.js`, through the server's
   API) shows up in the list without a reload, opens with the message in it,
   and takes a message typed on the phone; `sent.js` asks the server that it
   arrived.
7. `share-photo.yaml`: a photo shared from Photos, through its share sheet,
   into Linger's share window, which picks #evenings, adds a message and
   sends. The server then has the message with the photo attached
   (`shared.js`), and the room in Linger shows both. Linger stays in the
   background for 35 seconds first: after 30 it closes its connections, and
   that once emptied the list the window picks from, so sharing said to sign
   in (#825). The photo is the porch artwork the workflow adds to the
   library (`xcrun simctl addmedia`).
8. `restart.yaml`: Linger quit and started again, with a sign-in kept,
   comes back signed in. Each start with a sign-in lists the Keychain's
   entries, and that once crashed the simulator's debug build (#844).

**The share window is out of Maestro's sight.** It runs in a process of its
own, and Maestro reads the screen through the app in front, Photos. So
inside the window the flow taps by position, measured on the iPhone 17 the
workflow picks (from `14-share-window.png`; measure again if the workflow
ever picks another model), and records the screen
(`screens/share-window.mp4`, where the 0.9 seconds of "Sent" can be seen).
Whether the share worked is read from the server and from Linger, which
Maestro can see. When the window is up is read from iOS's log:
`scripts/share-window-ready.mjs` watches `app.log` for the line iOS writes
once the window is in place and answers the flow over http
(`window-up.js`). Its first start took 7 seconds on iOS 26.5 and 42 on iOS
27.0, with an empty sheet showing meanwhile (#839). The step "the App Group and the Keychain, as the app left
them" prints what the app left the window: the list in the App Group's
folder, and which access groups the Keychain's entries are in. Four things
about Photos that cost a run each: until it has drawn its first screen, iOS
still counts Linger as the app in front, so Maestro reads Linger's screen,
and on a slow Mac that once lasted 54 seconds, so the first wait for Photos
allows two minutes (#869); its "What's New" sheet comes in its own
time, once over 30 seconds after the photos showed, so the flow closes it
before each tap in Photos rather than waiting for it (#861), and it ignores a
Continue pressed while it's arriving; a tap on Share once opened nothing, so
the flow taps it until the share sheet's title, "1 Photo Selected", shows,
and only then looks for Linger or More in it (#866); and iOS writes a
photo's time with a narrow no-break space before AM.

**The server is reached over https**, as a real one is behind Caddy:
`scripts/https-front.mjs` stands in for Caddy, with a certificate
`scripts/test-certs.sh` makes for `127.0.0.1`. The simulator is told to trust
the certificate's authority twice, once for each half of the app: the web
page's requests trust the simulator's keychain (`xcrun simctl keychain …
add-root-cert`), and the gateway, which is the shell's Rust and its own TLS
(rustls), reads `SSL_CERT_FILE`, which simctl hands the app as
`SIMCTL_CHILD_SSL_CERT_FILE`. Both scripts are tested on Linux in the rules
job (`scripts/https-front.test.mjs`). Before the flows, Safari in the
simulator opens the front's health page, and the run waits until the
front's log shows that handshake finish: the simulator's certificate service
sometimes takes over a minute on its first check, longer than the app waits
for an answer (#848). The step's log says how long it took. What held it up
was its own update of Apple's revocation list ("Valid"), which kept its
database locked for minutes, so that update is off in the simulator
(`ValidUpdateEnabled`, set right after boot); `trustd.log` has the
service's own lines from then on, warm-up included, and says "skipping
update". The setting comes too late for the service's first start, which
has already scheduled a download of the whole list by then, so the list's
server, `valid.apple.com`, is made unreachable in the Mac's hosts file
before the simulator boots: the download fails at once, with nothing to
apply. `trustd.log` has `nsurlsessiond`'s lines too, which make the
download, so it shows failing, and starts with the lines kept since boot,
since the download is first tried while the server and app build.

**Reading a run.** The `iphone-simulator` artifact has `screens/`, a picture
of each screen the flows stop at, numbered in order, and `last.png`, the
screen when the run ended; `report.xml`, which flow passed; `maestro/`,
Maestro's own record, with a picture before every step and, for a step that
failed, what it could see on the screen; `app.log`, what the app and
WebKit's network process (which makes the page's connections) logged;
`trustd.log`, the certificate service's, from boot; and
`server/`, the server's log, with each request it answered, and the front's,
with each connection, handshake and request and how long it took. The front
names each by the app's end of the connection (`:port`), so a request that
never comes back shows how far it got (#848). A failed run's step "whether
Maestro's driver died" says if the run stopped because Maestro's own driver
was torn down (any failure XCUITest records inside it does that, a screenshot
timing out on a slow simulator, say), which app was in front, and whether
Linger's share window had opened inside it. It says to re-run once only when
that rules Linger out; otherwise check Linger didn't freeze first (#857).
Look at the pictures, not just the tick: a screen can pass every step and
still be wrong.

**Finding things on screen.** Maestro reads the iPhone's accessibility tree,
what VoiceOver reads, so a flow finds a control by its words or its
`aria-label` ("Message in #evenings", "Send"). A control a flow can't find by
name is one VoiceOver can't name either. Maestro matches the whole of an
element's words, whatever their case, so give what a flow makes a name
nothing else on the screen has: a room called porch matched the server's
name, Porch, in the title bar, and the tap went there. And match what the
tree says, which isn't always what's drawn: a room's row reads `#evenings`,
the # and the name together. When a flow can't find something, the failed
step's `screen-hierarchy/*.json` in the artifact has every element's words.

**Check that something is there with `extendedWaitUntil`** and a timeout,
never `assertVisible`. An assert gets what's left of 17 s since the last tap
(below), so after a long wait it looks once, and one read of the page can
miss what's on it. After setting up, the list arrived first and the
server's name a moment later, and a one-look check for the name failed in
one of the three runs that got that far. And about 20 s after a launch, the
simulator's reads of the page come back empty for a few seconds, while
Apple's age check (#953) gives up there (no Apple account): the first screen
had taken 20 s, so its assert had no time left, its one look fell in that
gap, and it failed twice running (#955). `scripts/ios-flows.test.mjs` fails
a flow or subflow that mentions `assertVisible` anywhere but a comment line
of its own, so a comment about it goes on a line by itself.
That gap fools `assertNotVisible` the other way: an empty read passes it
without looking. Wait for something on the same screen right before one.

**A wait's timeout counts from the last tap, not from when it starts.**
Maestro takes off the time since the last command that could change the
screen: a tap, typing, a key, a script, a launch. Waits, asserts and
screenshots don't count. So a wait straight after another gets what the
first left: the wait for the server's name, 30 s, gave up after 12, since
the wait for the list before it had taken 19 (#878). Give the second wait
the first's time plus its own. `scripts/ios-flows.test.mjs` fails a wait
whose timeout isn't longer than one before it on the same clock, inside a
`runFlow` or `repeat` too. A `runFlow` with `when:` may not run, so the
check follows the clock past it both ways. It counts an optional tap as a
tap, so don't put one that usually finds nothing between two waits; use a
`runFlow` with `when:` there.

**Type through `subflows/type.yaml`**, not with a bare `inputText`: a
`runFlow` with `file: subflows/type.yaml` and `TEXT` under its `env`, each on
a line of its own as the flows have it (the wait check can't read a command
in braces), with the field tapped first. Maestro types at machine speed, and
once, with the simulator busy, the field got the first letter of an address
and lost the rest
(#863). The subflow waits for the field to hold the text, and erases it and
types once more when it doesn't, so a field that loses typing every time
still fails. A password types directly (its field shows dots), and so does
the share window's message (Maestro can't see the window).

**On a Mac of your own**, with Xcode 27, Java 17 or later and
[Maestro](https://docs.maestro.dev/getting-started/installing-maestro):

```bash
rustup target add aarch64-apple-ios-sim
cd client && pnpm tauri ios build --target aarch64-sim --debug
xcrun simctl boot "iPhone 17" && open -a Simulator
xcrun simctl install booted src-tauri/gen/apple/build/arm64-sim/Linger.app
```

Then start a server, the front and the trust as the workflow's "a server on
this Mac, behind https" step does. Still in `client/`, keep the simulator's
log and start the helper that tells the share flow when the share window is
up (#839), as the workflow's "Maestro's flows" step does, and run the flows:

```bash
xcrun simctl spawn booted log stream --level info --style compact \
  --predicate 'process == "Linger" OR process == "LingerShare"' > app.log &
node ../scripts/share-window-ready.mjs app.log 8099 &
SIMCTL_CHILD_SSL_CERT_FILE=<certs>/ca.pem maestro test \
  -e SERVER=… -e SETUP_LINK=… -e HOST_USERNAME=… -e HOST_PASSWORD=… \
  -e WINDOW_READY=http://127.0.0.1:8099/ tests/ios
```

`tests/ios/config.yaml` says what each setting is. `maestro studio` shows
what Maestro sees on the screen, for writing a new flow.

**What it can't tell you:** how the app does with a real phone's memory (a
simulator has the Mac's, so a photo decoded whole that crashed phones, #817,
wouldn't crash here), the microphone, camera and calls, sleep and waking
(beyond the 35 seconds in the background the share flow waits), real
networks, and Apple's own signing, which `ios.yml` checks what it can of.
Those still need TestFlight and a person.

## Things that catch people out

How the rest fits together is [ARCHITECTURE.md](../ARCHITECTURE.md).

- **Wire types and the color palette are generated, not written.** Both come out
  of `linger-core` when you run `cargo test -p linger-core`, into
  `client/src/generated/`. The output is committed and CI fails if it drifts, so
  commit the regenerated files alongside your change. Never hand-write a type
  that crosses the wire, and never put a hex or `oklch()` literal in the
  frontend — a color is a palette key everywhere.
- **Renaming a wire type leaves an orphan.** `ts-rs` writes files but never
  deletes them, so the old `.ts` stays behind and the drift check will not catch
  it. Delete it by hand.
- **The version number lives in four files** — `client/package.json`,
  `client/src-tauri/Cargo.toml`, `client/src-tauri/tauri.conf.json` and the root
  `Cargo.toml`. Bump all four together; `scripts/version-check.sh` fails if they
  disagree. If they drift, a release ships under the old number and every
  installed copy decides it is already up to date, which looks exactly like
  success.
- **`client/src-tauri` is not in the cargo workspace.** It links against webview
  libraries CI and server boxes do not have, so `cargo fmt`, `clippy` and `test`
  at the root never touch it. Build it with `pnpm tauri`; its own tests are `cd
  client/src-tauri && cargo test`. A few need a real desktop session — an
  unlocked keyring, for one — and are marked `#[ignore]`.
- **So the app has its own release profile.** Cargo reads `[profile.release]`
  only from a workspace's root, so the root `Cargo.toml`'s never reached the
  app, which shipped unstripped through 0.4.10 (#521).
  `client/src-tauri/Cargo.toml` now has its own: thin LTO, one codegen unit,
  stripped, with panics still unwinding (its comment says why). On Linux the
  binary went from 43.0 MB to 24.2 MB, and 9.3 MB to 7.5 MB compressed; a
  release build takes a minute or two longer. Dev builds, tests and the PR
  package check (a debug build) don't use it. The release workflow checks the
  Linux binary is stripped, after checking it starts.
- **There are two content-security policies, and you develop under the loose
  one.** `pnpm tauri dev` may reach `http://localhost:*`; nothing you ship can.
  Tighten one and you must tighten both — `client/src-tauri/tests/csp.rs` fails
  if they drift apart.
- **A dev build and an installed copy share the keyring.** Both keep sign-ins
  under `com.linger.desktop`, so whatever `pnpm tauri dev` signed in to is
  still there for an installed copy on the same computer, even after Linger
  is removed. An installed copy passes over the ones it can't reach, anything
  not https, and leaves them for the dev build (`secrets.rs` `reachable`,
  #902). Before, a computer that had run a dev build against
  `http://localhost:8420` opened a newly installed Linger on "Can't reach
  localhost:8420 yet" instead of the sign-in screen.
- **File names that differ only in case break Windows and macOS.** They are the
  same file on both, so `Foo.tsx` beside `foo.ts` typechecks on Linux and fails
  everywhere else. `scripts/lint-rules.sh` rejects it.
