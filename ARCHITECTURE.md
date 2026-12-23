# Linger — Architecture

Companion to `SPEC.md`. Wire protocol is in `PROTOCOL.md`. Agent working rules are in
`AGENTS.md`, and how changes are checked, proposed and merged in `docs/handbook.md`.

---

## 1. Shape

```
┌──────────────────────────────────────────────────┐
│  CLIENT (Tauri 2): the desktop app, and the      │
│  phone app built from the same crate (§4.15)     │
│                                                  │
│  Page — TypeScript + React + Vite                │
│    the buddy list, conversations (virtualized),  │
│    media, search, settings                       │
│    screen sharing: WebCodecs, its own socket     │
│    on a phone, voice too (the page's WebRTC)     │
│                                                  │
│  Shell — Rust                                    │
│    gateway client (WS, resume, backoff)          │
│    sign-ins (OS keyring)                         │
│    voice (WebRTC, microphone, speakers)          │
│    chimes, tray, updates, the push-to-talk key   │
│    screen capture: Linux (PipeWire), and Windows │
│    on the graphics card where it encodes, which  │
│    sends that share itself                       │
│                                                  │
│  iPhone share window — Swift (§4.15, #820)       │
│    picks a conversation, uploads and posts       │
│    with a sign-in of its own                     │
└──────────────────────────────────────────────────┘
       │ HTTPS + WSS                  │ voice: UDP 3479
       ▼                              │ (TURN relay if
┌──────────────────────────────┐      │  UDP is blocked)
│  Caddy: TLS for the domain   │      │
│  and for cdn. (the files)    │      │
└──────────────────────────────┘      │
       │                              │
       ▼                              ▼
┌──────────────────────────────────────────────────┐
│  SERVER (single Rust binary)                     │
│                                                  │
│  axum   REST + WS gateway + screen socket        │
│  voice forwarding (crates/linger-sfu): each      │
│    voice comes in once and goes out to the room  │
│  SQLite (WAL)  messages, users, rooms            │
│  Object store adapter                            │
│    local filesystem | S3-compatible              │
│  Background: media processing (ffmpeg),          │
│    expiry, daily backups, phone notifications    │
└──────────────────────────────────────────────────┘
       │ HTTPS: a phone notification, encrypted to the
       │ phone (RFC 8291), and its sealed address.
       │ None with LINGER_PUSH=off.
       ▼
┌──────────────────────────────┐   ┌─────────────────────┐
│  Linger's push relay         │──▶│  Apple's or Google's│──▶ the phone
│  push.linger.im, a Cloudflare│   │  push service       │
│  Worker (push-relay/, #887), │   └─────────────────────┘
│  for every server; stores    │
│  and logs nothing            │
└──────────────────────────────┘
```

The server is one binary plus one data directory, shipped as one Docker image.
Caddy and the optional voice relay (coturn) are the deployment's other two
containers (§9). The push relay is not part of a host's deployment: Linger runs
one, for every server, because only it holds the keys Apple and Google take the
app's notifications from (SPEC §4.15, #830).

---

## 2. Stack decisions and why

| Choice | Reason | When to revisit |
|---|---|---|
| **Rust server (axum + tokio)** | A single static binary is a dramatically better self-host story than "install Node, install pnpm, run migrations." Also lets client and server share types. | Never for V1. |
| **SQLite (WAL), not Postgres** | 20 friends, a few hundred messages a day. Postgres is ceremony at this scale. One file to back up. | Only if a server exceeds ~2k users or needs multi-node. A `Repository` trait keeps the swap cheap. |
| **Tauri 2, not Electron** | Uses the OS WebView rather than bundling a browser; the gateway, keyring and audio live in Rust. Installed size, startup time, memory and idle use are measured in `docs/performance.md` (T-910): Linux so far, Windows still owed. | Only if WebKitGTK rendering on Linux becomes untenable. |
| **TypeScript + React frontend** | Largest ecosystem for virtualized lists and rich text; fastest to iterate. | — |
| **Object store adapter, not blobs in DB** | 500 MB files must never traverse the app server. | — |
| **Voice through the server (an SFU), not a mesh** | Each person sends their voice once, and the server passes it on, so a room holds 60 rather than stopping somewhere past ten. Built into the server binary (`crates/linger-sfu`, with `str0m`), so a host installs nothing extra and opens one UDP port. The cost: the server hears what it forwards (SPEC §4.14). `docs/decisions.md` has the reasons. | Only if one room's voice is more than one server can carry. |
| **Phone notifications through one relay, encrypted to the phone** | Only Apple's and Google's push services wake a closed phone app, and only with keys from Linger's own accounts, which can't be handed to every host. So one relay holds them, and the host's server encrypts each notification to the phone with the standard web push encryption (RFC 8291, with RustCrypto's `p256`, `hkdf` and `aes-gcm`, already in the build for voice). The phone's push address reaches its server sealed by the relay. The relay, Apple and Google learn that a phone got something, and when (SPEC §4.15, `docs/decisions.md`). The relay is a Cloudflare Worker (`push-relay/`): nothing to run or patch, free at this size, and its fetch speaks the HTTP/2 Apple requires (checked 2026-11-12, #887). | If a phone gains a way to be woken that doesn't go through Apple or Google, or the relay outgrows Workers' free limits. |
| **One Tauri crate for desktop and phone** | The phone app shares the gateway client, sign-in and wire types, rather than being a second app to keep in step (SPEC §4.15). Desktop-only code is switched off with `#[cfg(desktop)]`. | If a phone needs something the Tauri mobile runtime can't give. |

### The Tauri caveat, stated up front

Tauri uses the OS WebView: WebView2 on Windows, WKWebView on macOS, **WebKitGTK on
Linux**. WebKitGTK is the weak link — it lags on newer CSS and has historically been
rough with WebRTC.

Consequences:
1. **Test on Linux first, every milestone.** If it works on WebKitGTK it works
   everywhere. The reverse is not true.
2. **Keep V2 audio in Rust, not in the WebView.** Use a Rust WebRTC stack (`webrtc-rs`)
   with `cpal` for device I/O (on Linux, through the desktop's sound server where
   there is one, #905). This is the better architecture anyway and it removes
   WebKitGTK from the critical path for voice. **The phone is the exception** (#429):
   its web engine is Chromium on Android and WebKit on the iPhone, both with WebRTC
   and the phone's own echo cancelling, which a phone on speaker needs and the Rust
   engine didn't have then. So on the phone voice runs in the page (`lib/pageVoice.ts`),
   by the Rust engine's rules and raising its events, and `ipc.ts` routes the same
   calls there; the server can't tell the two apart. The Rust engine cleans its
   microphone as a browser would (#904, #906, `voice/cleanup.rs`): rumble filter,
   echo cancelling, noise suppression, automatic levelling and a limiter, from
   `sonora`, a Rust port of WebRTC's audio processing, on each frame between the
   device and the encoder. Between its noise suppression and its levelling,
   RNNoise (`nnnoiseless`, pure Rust) takes out what's left behind the voice,
   such as a fan (#1055). The echo canceller is told what the speakers play by a
   tap on the output mix (`Played` in `voice/device.rs`), shared by a call's
   microphone and speakers, which are opened together.
   Mute and deafen are enforced here too: the outgoing encoder receives silence
   while muted, and the speaker mixer discards voice while deafened, including
   queued samples. The page requests both controls together; the native engine
   applies them before sharing their state with the room (PROTOCOL §8).
   Gateway delivery marks replayed frames in its local WebView envelope, not
   on the wire. State still catches up without chimes; existing mention-banner
   batching is unchanged. The existing sound player owns all notification audio;
   native desktop banners explicitly request silent presentation.
   Notification chimes are rendered in the WebView and, in the desktop app,
   played by the shell on the Speakers picked in Settings (#250): the samples
   go to `sound_play`, which mixes them into the call's output in voice and
   otherwise opens a short-lived CPAL output on that device (`sounds.rs`). The
   WebView can't choose an output (WebKitGTK has no `setSinkId`; WebView2's
   device names don't match CPAL's), and its audio could start late in a
   window that isn't in front (#241). Web Audio playback in the WebView is
   the fallback, and what plays outside the app. A window's one
   `AudioContext` is open only around its sounds (#531): a running context
   holds an output stream open and plays silence into it, 2–5% of a core per
   window. In the app it is made for a sound the shell couldn't play (the
   webview needs no click: wry allows autoplay); outside the app, on the
   window's first click or key, as browsers require. It is closed 10 s after
   the last sound (the shell speaker's `KEEP_OPEN`), and the next sound makes
   a new one. Closed rather than suspended, because the packaged WebKitGTK
   plays nothing after a suspended context is resumed.
   For the fallback, Linux AppImages must
   bundle GStreamer and its playback plugins; DEB/RPM packages must require
   those plugins through the system package manager. Windows installers ensure
   WebView2 is installed. Package checks exercise that fallback's real WebView
   audio graph; a browser unit test alone cannot establish that these runtime
   files shipped.
   The shared score is rendered once per cue into a cached, mono audio buffer
   at the context's sample rate. Each buffer includes 50 ms of zero samples
   before its attack so output startup cannot cut into the note. Preview and
   live notifications use the same buffers and retain their existing policy.
   **Screen sharing is the page's, not Rust's** (#360, SPEC §4.20). The page asks
   the system's picker for the screen (`getDisplayMedia`), turns it into VP8 or H.264
   with WebCodecs, and sends the frames on a WebSocket of its own to the server
   (PROTOCOL §8, "Screen sharing"); a watching page plays them with WebCodecs onto a
   canvas. That works the same in WebView2, WebKitGTK (which has WebCodecs but no
   WebRTC), Android's web view and the iPhone's, and keeps video off voice's
   forwarding thread. `client/src/lib/screen/` holds it. The Rust side has the
   tray's Stop and, on a computer, the capture itself (`screen_shell.rs`). On
   Linux WebKitGTK can't turn a shared screen into pictures on many computers, so the
   shell asks the desktop's ScreenCast portal and encodes the PipeWire stream with
   GStreamer: VP8, and the card's H.264 and AV1 where it makes them
   (#733, #1032), each only while somebody watching wants it. Each picture is taken as
   it comes, and put on the share's clock by when the portal says it was made: left to
   itself, PipeWire's source held every picture back by as long as the first one was
   late, and the portal ran out of buffers and skipped some (#1056). With NVIDIA's encoder or
   VA-API's, the shell shrinks the picture on the card too (#1033): the portal's
   DMA-BUF buffers through CUDA's or VA-API's scaling, on a second connection the
   portal hands out, asking only for the share's frame rate, where the card's encoders
   took the card's pictures in a trial once a run. It asks only for a screen's own
   formats, in the layouts the card takes, since PipeWire turns down a longer list, and
   on NVIDIA's OpenGL draws each picture into a few textures used again and again before
   CUDA has it, since handing CUDA each of the portal's own made a new buffer for every
   picture, up to 24 ms each (#1056). A start that way that
   brings no picture but black ones within 3 seconds is taken down unheard and the
   share starts on the processor from the first connection, as before; the rest of
   the run shrinks there, as it does after a share on the card fails partway. The
   start runs off the async runtime, since it can wait those 3 seconds. A watching page asks
   for AV1 only where its engine plays it on the graphics card. **On Windows the shell captures too, where it can**
   (#1030, `screen_shell/windows.rs`): Windows Graphics Capture from the system's
   picker, shaders that shrink the picture and turn it into NV12 on the graphics
   card, and the card's own H.264 encoder through Media Foundation, so the picture
   never leaves the card until it's encoded; and its AV1 encoder too where it has
   one whose first key frame a watcher can start from (#1032), offered first. The shell asks once a run whether its card's encoder makes frames; where
   it doesn't, or a share from the shell fails, the page shares by itself as above.
   **The shell sends what it makes**, on Windows, Linux (#1056) and a Mac: once the page
   hands it the server and a token, the share goes
   on a screen socket of the shell's own (`screen_shell/sender.rs`), with the computer's sound,
   so a game in front, which makes Windows hold the web view back, doesn't hold the
   share back. It follows the page's rules (the hello, waiting for what the server
   wants, skipping to a key frame when its line is behind, coming back after a drop
   with a fresh token from the page, or the newest it has when the page is held back
   too long to answer) and tells the page what the socket heard, so Stop,
   the box and the details line stay the page's. Where it can't reach the server, the
   shell hands the page its finished frames on a Tauri channel, and the page sends them. **A Mac's shell captures and encodes the
   same way** (#1062, `screen_shell/macos.rs`), on macOS 14 or later: macOS's own
   picker (`SCContentSharingPicker`), ScreenCaptureKit for the picture and the sound,
   and VideoToolbox's H.264 encoder; the page never shares by itself there, so a share
   that fails says why and the next Share asks macOS again.
   `docs/decisions.md` has why it isn't a WebRTC track, and why Linux captures in
   the shell. **A share's sound is Rust's at both ends**
   (#736, `screen_sound.rs`): on Windows the shell captures the computer's sound with
   WASAPI's process loopback, leaving Linger's own process tree out so the call never
   goes back in the share, and sends its 20 ms Opus packets on the share's socket
   itself where it sends the share, or hands them to the page to send otherwise. A
   Mac's comes from the share's own ScreenCaptureKit capture, leaving out Linger's own
   process, whose voices and chimes the shell plays. On
   Linux (#1034, `screen_sound/linux.rs`), with PipeWire 1.4 or later handling the
   sound, a recording of its own (`pw-record`, linked to nothing) is linked to every
   program's output whose process is known and isn't Linger or one it started (asked one process at a time, as "is this my child",
   never by listing what runs), and that doesn't play another output's sound on (a filter,
   an effects program), with PipeWire's own `pw-dump` and `pw-link` run each second,
   so nothing of PipeWire's is linked into the app; those packets go out as Windows' do,
   from the shell or the page, whichever sends the share. A watching computer's page hands each packet back to the shell, which plays
   it in the call's own speaker (`voice/device.rs`). A phone plays it in the page.
3. Avoid CSS features newer than ~2023 without checking WebKitGTK support. `oklch()` is
   supported and is required by §4.5 of the spec; verify it in the target WebKitGTK
   version during M0.

Linux startup accepts an explicit `LINGER_LINUX_BACKEND=wayland` or `x11`
before initializing GTK. This app-specific choice overrides an AppImage
launcher's `GDK_BACKEND` assignment. Without an explicit choice, a nonempty
`WAYLAND_DISPLAY` selects native Wayland; other desktops keep the packaging
fallback. Invalid values fail clearly. It is a per-launch option, not a global
desktop change. See `docs/linux-input-checks.md` for packaged evidence and
hardware limits.

WebKit's GPU display path (GBM) is decided per launch unless
`WEBKIT_DMABUF_RENDERER_DISABLE_GBM` is set explicitly. It is on under native
Wayland for builds that run the system's WebKitGTK, because without it typing
runs a frame behind (#169). It is off
in the AppImage, whose bundled WebKitGTK 2.50.4 aborts creating a GBM display
on NVIDIA + Wayland machines (#187), and off under X11. A launch that tries it
leaves a probe in `$XDG_STATE_HOME/linger` naming its WebKit version; the page
clears it after drawing two frames. A probe still there at the next launch
means that launch died, so `gbm-off-<version>` keeps that WebKit off the GPU
path (`client/src-tauri/src/graphics.rs`, `linux_startup.rs`). Every launch
also holds a lock on `running.lock` there until it exits. A launch that finds
it held is a second copy, which the single-instance plugin hands over to the
running Linger before its page could draw, so it neither leaves a probe nor
reads one (#447).

With GBM off, WebKit's page process draws through a surfaceless EGL display on
whichever GPU the graphics drivers offer, not the window's, and still hands its
frames over as GPU buffers. On a computer with two GPUs the window may be unable
to read any of them and stays grey while the page draws (#433). So whenever GBM
is off, by Linger or by hand, and `/sys/class/drm` lists more than one
`renderD<n>`, startup also sets `WEBKIT_DMABUF_RENDERER_FORCE_SHM=1` unless it
is already set: frames reach the window in ordinary memory, which any GPU can
show.

On NVIDIA's legacy driver (the 580 branch and older, which Maxwell, Pascal and
Volta cards need), startup sets `GDK_GL=disable` unless `GDK_GL` is already
set (#229). With that driver, GTK's GL drawing crashed when one Linger window
was resized while another was open: GTK finished a frame with the other
window's GL context and read its NULL paint surface. With GTK's GL off, WebKit
turns hardware acceleration off too and paints on the CPU, so there is no GBM
probe on those launches. The driver version comes from
`/sys/module/nvidia/version`; the 610 driver keeps the GPU.

The window's requests go through WebKit's network process, which uses libsoup,
and startup sets `SOUP_FORCE_HTTP1=1` so it speaks HTTP/1.1 only (#646;
libsoup reads any value as on). Over HTTP/2 libsoup sends every request to a
server down one shared connection, and a request that times out leaves that
connection in use. After a long sleep the server had forgotten it while the
computer hadn't, so the token refresh and every retry went down a dead
connection, with "Signing you back in…" on screen until the kernel gave up on
the socket about 15 minutes later. Over HTTP/1.1 the request that times out
takes its connection with it, and the next try opens a new one. It costs a few
connections per server instead of one. `scripts/linux-next-check.mjs` checks
the packaged network process has the switch and that its libsoup still reads
it.

Shared screens and chat videos are both decoded by GStreamer in WebKit's page
process, which inherits its settings from startup. Startup ranks the hardware
H.264 and VP8 decoders out (`GST_PLUGIN_FEATURE_RANK`), since WebKit's
WebCodecs hands them input they refuse and a shared screen can't play (#730).
That puts a chat video's H.264 in software too, and WebKit's GL video sink
hands software-decoded frames to GStreamer's GL upload, which gives them to
NVIDIA's EGL as udmabufs that it imports as nothing: every chat video was
solid green there (#756). So startup also sets `WEBKIT_GST_DISABLE_GL_SINK=1`
unless it is set, and WebKit copies a video's frames itself. A shared screen
doesn't use that sink (WebCodecs draws onto a canvas). The package checks play
a chat video and read its picture back, on NVIDIA's own EGL in the GPU check.

The same startup path ignores `SIGHUP` so closing the launching terminal does
not kill the window, and an AppImage writes a user menu entry
(`com.linger.desktop`) so the next open does not need a terminal. Packaged
`.deb` / `.rpm` installs already ship a system launcher. The entry's `Exec`
line (the AppImage file rather than its temporary mount, quoted, with any
backend or GPU setting somebody chose by hand) is built in `desktop_entry.rs`,
which the sign-in entry shares: Settings → Account & App can write an XDG
autostart entry of the same shape (#228, `autostart.rs`), off until somebody
turns it on.

Arch and Omarchy get a pacman package from Linger's own repository (#188),
built by repackaging the release `.deb` (`packaging/arch/`), so it runs against
the system's WebKitGTK. The package installs `share/linger/package-manager`
beside the program. With that marker present the in-app updater reports
"managed" and never installs anything (the program inside is stamped for
Debian's installer), and startup removes a stale AppImage menu entry, which
would otherwise shadow the package's own launcher
(`client/src-tauri/src/packaging.rs`).

Windows gets a Microsoft Store package too (#372): an MSIX that
`scripts/windows-msix.ps1` packs around the very files the setup.exe installs,
with the manifest and logos in `client/src-tauri/windows/msix/`. The Store signs
it, so it installs with no SmartScreen warning. The release builds it as a run
artifact, not a download, since an unsigned MSIX won't install
(`docs/releasing.md`). The program asks Windows whether it runs from a package
(`packaging.rs`); the Store's copy reports the Store as what updates it, so the
updater never installs the setup.exe beside it, starts at sign-in through the
startup task its manifest declares rather than the `Run` key (a packaged
program's writes there land in the package's own copy of the registry), and
notifies under its package's app ID. Windows keeps the files it creates in the
package's own folder (`%LOCALAPPDATA%\Packages\<family>\LocalCache`), but
opens ones the download already made in place: the Store check saw it use the
download's WebView2 folder. Whether somebody moving from the download keeps
their settings and sign-ins hasn't been tried. `client/scripts/windows-store-check.mjs` installs the package on a
GitHub Windows runner and checks each of these.

A Mac gets Linger only from the Mac App Store (#1053), on the iPhone app's
listing, so the Mac build has the iPhone app's id and nothing in the release's
downloads or update feed. `tauri.macos.conf.json` sets the id and names the
Mac's own `Info.macos.plist` (the microphone and local network lines) and
`Entitlements.macos.plist`, what the App Store's sandbox lets it do. The
program knows it's the store's copy because macOS names a sandboxed program's
container in `APP_SANDBOX_CONTAINER_ID` (`packaging.rs`); like the Microsoft
Store's, it reports the App Store as what updates it, and still reads the feed
to say when a newer version is out. On a Mac, Launch Services keeps an app to
one copy and hands the open one its `linger://` links, inside the sandbox too,
whatever the single-instance plugin can do there. `.github/workflows/mac.yml`
builds it for both kinds of Mac, opens it in the sandbox on GitHub's Mac
(`scripts/mac-sandbox-check.sh`), and, from `main`, signs it for the App Store
and sends it to TestFlight (`docs/releasing.md`, "The Mac"). Its windows keep
Apple's red, yellow and green buttons over Linger's own title bar, and its
Dock icon brings the list back from the menu bar (#1060, `framed` in
`window.rs`).

---

## 3. Repository layout

```
linger/
├─ SPEC.md, ARCHITECTURE.md, PROTOCOL.md  # the source of truth
├─ AGENTS.md, CONTRIBUTING.md, TASKS.md   # how to work here; the queue is issues
├─ Cargo.toml                 # workspace: the three crates below
├─ crates/
│  ├─ linger-core/            # the wire contract: shared types, IDs, palette, fonts
│  ├─ linger-server/          # axum, SQLite, object store, gateway, phone
│  │                          #   notifications (migrations/ and tests/ beside src/)
│  └─ linger-sfu/             # voice forwarding, which the server runs (#197)
├─ client/
│  ├─ src-tauri/              # the Rust shell: gateway client, keyring, voice,
│  │                          #   tray, updates; outside the workspace (GUI libs);
│  │                          #   gen/android and gen/apple are the phone projects
│  ├─ src/next/               # the app: app/ screens, core/ logic, kit/ parts,
│  │                          #   styles/ tokens (docs/design/architecture.md)
│  ├─ src/lib/                # logic the windows share (.ts only)
│  ├─ src/generated/          # wire types from linger-core, never edited by hand
│  ├─ public/                 # served as it is: theme.js, which puts the theme
│  │                          #   on before the page draws (#964)
│  ├─ tests/browser/          # the browser tests (Playwright)
│  └─ tests/ios/              # the iPhone app's flows (Maestro), run in the
│                             #   iOS Simulator by ios-simulator.yml
├─ deploy/                    # Dockerfile, compose.yaml, Caddyfile, .env.example,
│                             #   setup.sh, update.sh, entrypoint.sh
├─ push-relay/                # the push relay at push.linger.im: a Cloudflare
│                             #   Worker (#887), deployed by hand, not by CI
├─ packaging/arch/            # the Arch and Omarchy package and its repository
├─ assets/                    # logos and fonts' licenses
├─ agents/                    # skills for contributors' own agents (#147)
├─ docs/                      # guides, decisions, design, release notes, the
│                             #   handbook (checks, commits, pull requests);
│                             #   docs/tasks/ archives closed milestones
├─ scripts/                   # check.sh (what CI runs) and the checks it calls
├─ .github/                   # CI workflows, issue forms, the PR template
├─ .claude/                   # settings.json: Claude Code's hook that runs a fresh
│                             #   review before a PR is marked ready or merges (#917)
└─ .cargo/                    # config.toml: where cargo test writes the TS bindings
```

`docs/handbook.md`, "The overview docs", says when this map, §1 and the schema below
have to change, and `scripts/overview-docs.test.mjs` fails CI when a crate, a
top-level directory, a table or a column is missing from them.

`linger-core` is the contract. Types defined there are exported to TypeScript via `ts-rs`
during build. **The frontend never hand-writes a type that crosses the wire.**

---

## 4. Identifiers

**UUIDv7**, stored in SQLite as `BLOB(16)`, rendered on the wire as lowercase hex.

- Time-sortable, so `ORDER BY id` is chronological and pagination is a simple range scan
- No coordination needed, unlike Snowflake
- 16 bytes indexed, not 36 bytes of text

Do not use auto-increment integers (leaks volume, breaks any future merge) and do not
use UUIDv4 (destroys index locality).

---

## 5. Schema

SQLite, WAL mode, `foreign_keys=ON`, `synchronous=NORMAL`. The server runs `PRAGMA
optimize` on the writer at startup and after each file sweep, so the query planner has
current measurements of every table to choose indexes by (`db::optimize`, #518).

```sql
CREATE TABLE users (
  id              BLOB PRIMARY KEY,
  username        TEXT NOT NULL UNIQUE,        -- lowercase, [a-z0-9_]{2,24}
  display_name    TEXT NOT NULL,
  password_hash   TEXT NOT NULL,               -- argon2id
  is_host         INTEGER NOT NULL DEFAULT 0,
  is_cohost       INTEGER NOT NULL DEFAULT 0,  -- set by the host only (#424, 0010)
  created_at      INTEGER NOT NULL,
  last_seen_at    INTEGER,
  deactivated_at  INTEGER,
  token_generation INTEGER NOT NULL DEFAULT 0, -- +1 ends every sign-in (#496, 0016)
  time_zone       TEXT,                        -- shared on the card, NULL = off (#604, 0023)
  deleted_at      INTEGER                      -- deleted account, row kept emptied (#650, 0025)
);

-- name and message styling; see SPEC §4.5
CREATE TABLE user_style (
  user_id         BLOB PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  font_key        TEXT NOT NULL DEFAULT 'geist-sans',
  weight          INTEGER NOT NULL DEFAULT 500,
  italic          INTEGER NOT NULL DEFAULT 0,
  fill_kind       TEXT NOT NULL DEFAULT 'solid',   -- solid | gradient
  fill_from       TEXT NOT NULL DEFAULT 'slate',   -- palette key; solid uses this alone
  fill_to         TEXT,                            -- palette key; gradient only
  effect          TEXT NOT NULL DEFAULT 'none',    -- none | shimmer | glow
  msg_font_key    TEXT
);

-- the user status card; see SPEC §4.6
CREATE TABLE user_status (
  user_id         BLOB PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  line            TEXT,                        -- 240 chars
  reading         TEXT,                        -- these three: kept in step with the fields
  listening       TEXT,                        --   labelled "Reading", "Listening to" and
  working_on      TEXT,                        --   "Working on" since 0007 (#270), never read
  image_key       TEXT,                        -- left over, always NULL: cleared by 0006 (#269)
  away_message    TEXT,                        -- supersedes `line` when set
  away_since      INTEGER,
  updated_at      INTEGER NOT NULL
);

-- a status's short fields, each a label the person chose and a value (#270);
-- PROTOCOL §5 says how older apps' three fixed fields map onto them
CREATE TABLE user_status_fields (
  user_id         BLOB NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  position        INTEGER NOT NULL,            -- 0, 1 or 2: the order they show in
  label           TEXT NOT NULL,               -- 24 chars
  value           TEXT NOT NULL,               -- 80 chars
  PRIMARY KEY (user_id, position)
);

CREATE TABLE rooms (
  id              BLOB PRIMARY KEY,
  slug            TEXT NOT NULL UNIQUE,        -- [a-z0-9-]{1,32}; `dm-` reserved
  name            TEXT NOT NULL,
  topic           TEXT,
  kind            TEXT NOT NULL DEFAULT 'room',-- room | dm (M11) | board (#987, 0029)
  member_key      TEXT UNIQUE,                 -- DMs: sorted member ids, canonical;
                                               -- NULL once somebody has left (#565)
  position        INTEGER NOT NULL,
  archived_at     INTEGER,
  created_at      INTEGER NOT NULL,
  motd            TEXT,                        -- message of the day (#464); the three
  motd_set_by     BLOB REFERENCES users(id),   -- are null together, and always so
  motd_set_at     INTEGER,                     -- for a DM
  reactions_off   INTEGER NOT NULL DEFAULT 0   -- host turned reactions off (#485); never a DM
);

-- Who is in a DM (SPEC §4.13). Rooms have no rows here: their members are
-- everybody, and writing that out would be a copy of the user table that goes
-- stale the moment somebody joins. `member_key` is what makes create-or-find
-- work — the ids sorted and joined, so the same set of people always produces
-- the same string, and UNIQUE is what settles two people asking at once.
-- Leaving a group DM (#565) deletes the leaver's row and clears the key, so the
-- group never matches its people again.
CREATE TABLE room_members (
  room_id         BLOB NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id         BLOB NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at      INTEGER NOT NULL,
  PRIMARY KEY (room_id, user_id)
);

CREATE TABLE messages (
  id              BLOB PRIMARY KEY,            -- UUIDv7: chronological
  room_id         BLOB NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  author_id       BLOB NOT NULL REFERENCES users(id),
  body            TEXT NOT NULL,
  reply_to        BLOB REFERENCES messages(id) ON DELETE SET NULL,
  pinned_at       INTEGER,
  edited_at       INTEGER,
  deleted_at      INTEGER,
  created_at      INTEGER NOT NULL,
  motd            INTEGER NOT NULL DEFAULT 0,  -- 1: the line saying a message of the
                                               -- day was set; never last_message_id
  voice_join      INTEGER NOT NULL DEFAULT 0,  -- 1: the line saying somebody joined
                                               -- voice (#473); never last_message_id
  poll_closed     BLOB REFERENCES messages(id),-- on the line a closing poll leaves (#474):
                                               -- which poll; never last_message_id
  dm_left         INTEGER NOT NULL DEFAULT 0,  -- 1: the line saying somebody left a
                                               -- group DM (#565); never last_message_id
  screen_share    INTEGER NOT NULL DEFAULT 0,  -- 1: the line saying somebody shared
                                               -- their screen (#746); never last_message_id
  title           TEXT,                        -- on a board, the message that opens a post:
                                               -- its title; '' once deleted (#987, 0029)
  post_id         BLOB REFERENCES messages(id) -- on a board, a reply: the message that
                                               -- opens its post (#987, 0029)
);
CREATE INDEX idx_messages_room ON messages(room_id, id DESC);
CREATE INDEX idx_messages_post ON messages(post_id, id) WHERE post_id IS NOT NULL;
CREATE INDEX idx_messages_post_live ON messages(post_id, id)   -- a post's newest reply
  WHERE post_id IS NOT NULL AND deleted_at IS NULL;            -- still there, for `posts`
CREATE INDEX idx_messages_pinned ON messages(room_id, pinned_at) WHERE pinned_at IS NOT NULL;
CREATE INDEX idx_messages_voice_join ON messages(room_id, author_id, created_at) WHERE voice_join = 1;
CREATE INDEX idx_messages_screen_share ON messages(room_id, author_id, created_at) WHERE screen_share = 1;

CREATE TABLE attachments (
  id              BLOB PRIMARY KEY,
  message_id      BLOB REFERENCES messages(id) ON DELETE CASCADE,
  uploader_id     BLOB NOT NULL REFERENCES users(id),
  object_key      TEXT NOT NULL,
  filename        TEXT NOT NULL,
  mime            TEXT NOT NULL,
  size_bytes      INTEGER NOT NULL,
  width           INTEGER,
  height          INTEGER,
  duration_ms     INTEGER,
  blurhash        TEXT,
  poster_key      TEXT,                        -- video poster frame
  display_key     TEXT,                        -- an image as drawn small: its copy, or itself (#382)
  starred_at      INTEGER,                     -- starred => never expires
  state           TEXT NOT NULL,               -- pending | complete | failed | released (§8)
  created_at      INTEGER NOT NULL
);
CREATE INDEX idx_attachments_media ON attachments(created_at DESC) WHERE state='complete';
CREATE INDEX idx_attachments_message ON attachments(message_id);   -- a message's files (#518)
CREATE INDEX idx_attachments_media_order                           -- Media's order (#518)
  ON attachments((starred_at IS NOT NULL), created_at, id) WHERE state = 'complete';

-- A server's own emoji (#359, 0011): the picture is a finished upload that was
-- never posted. It never expires, and removing the emoji removes it.
CREATE TABLE custom_emoji (
  id              BLOB PRIMARY KEY,
  name            TEXT NOT NULL UNIQUE,         -- written :name: in a message
  attachment_id   BLOB NOT NULL UNIQUE REFERENCES attachments(id),
  created_by      BLOB NOT NULL REFERENCES users(id),
  created_at      INTEGER NOT NULL
);

-- Export jobs (SPEC §4.11, T-801, 0003). The row is the job, so one running at a
-- restart is visible and can be marked failed. One archive per member: a new
-- export deletes the last one. Not `attachments` rows, so never in Media.
CREATE TABLE exports (
  id              BLOB PRIMARY KEY,
  user_id         BLOB NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state           TEXT NOT NULL,                -- queued | running | complete | failed
  progress        REAL NOT NULL DEFAULT 0,      -- 0.0 .. 1.0
  object_key      TEXT,                         -- set once there is an archive
  size_bytes      INTEGER,
  filename        TEXT,                         -- what it downloads as
  error           TEXT,                         -- why it failed, for the log
  created_at      INTEGER NOT NULL,
  finished_at     INTEGER
);
CREATE INDEX idx_exports_by_user ON exports(user_id, created_at DESC);

-- One row per URL in a message body, re-extracted on every edit. This is what
-- the media grid pages over for `kind=link`; the stream re-extracts client-side
-- for the inline card. See SPEC §4.4 and §5.6.
CREATE TABLE message_links (
  message_id      BLOB NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  position        INTEGER NOT NULL,            -- 0-based, order of appearance
  url             TEXT NOT NULL,
  PRIMARY KEY (message_id, position)
);
CREATE INDEX idx_message_links_message ON message_links(message_id DESC);

-- What the web said about a URL: a shared cache, not per-message state. The
-- host's own IP does the fetching, behind the SSRF guard in `links.rs`, and the
-- favicon is stored as a small data: URI so that reading a message never makes
-- a request from the reader's machine.
CREATE TABLE link_previews (
  url             TEXT PRIMARY KEY,
  state           TEXT NOT NULL,               -- ok | failed
  title           TEXT,
  icon            TEXT,                        -- small data: URI, or NULL
  fetched_at      INTEGER NOT NULL
);

-- Full-text search (SPEC §4.12). One FTS5 row per message, keyed by the
-- message's implicit rowid, carrying its own copy of the text — an external
-- `content=` table cannot produce a snippet, and a filename does not live in
-- `messages` at all. It is maintained entirely by triggers on `messages` and
-- `attachments`, so no application code can forget to index something.
--
-- Two invariants: a message with `deleted_at` set has **no row here at all**
-- (its words and its filenames both leave, the rule the export follows), and an
-- edit replaces its row rather than adding to it. `filenames` joins the names
-- with `char(31)`, which `validate::filename` guarantees cannot occur inside
-- one, so a hit can say which file it matched. A post's title is indexed as
-- its opening's first line, `title || char(10) || body`, and an edited title
-- replaces its row as an edited body does (#987, 0029).
CREATE VIRTUAL TABLE message_fts USING fts5(
  body,
  filenames,
  tokenize = "porter unicode61 remove_diacritics 2"
);

CREATE TABLE reactions (
  message_id      BLOB NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id         BLOB NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key             TEXT NOT NULL,               -- one emoji, or emoji:<id> for a server's own (#485)
  created_at      INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id, key)
);

-- Polls (SPEC §4.18, #474). A poll is a message; these hold its question, its
-- choices, who picked what, and when it closes. Votes aren't secret.
CREATE TABLE polls (
  message_id      BLOB PRIMARY KEY REFERENCES messages(id),
  question        TEXT NOT NULL,
  multi           INTEGER NOT NULL DEFAULT 0,  -- 1: people may pick more than one
  closes_at       INTEGER NOT NULL,            -- when it closes on its own
  closed_at       INTEGER,
  closed_by       BLOB REFERENCES users(id)    -- null when it closed on its own
);
CREATE INDEX idx_polls_open ON polls(closes_at) WHERE closed_at IS NULL;
CREATE TABLE poll_choices (
  message_id      BLOB NOT NULL REFERENCES polls(message_id),
  position        INTEGER NOT NULL,            -- what a vote names; never changes
  text            TEXT NOT NULL,
  PRIMARY KEY (message_id, position)
);
CREATE TABLE poll_votes (
  message_id      BLOB NOT NULL REFERENCES polls(message_id),
  position        INTEGER NOT NULL,
  user_id         BLOB NOT NULL REFERENCES users(id),
  voted_at        INTEGER NOT NULL,
  PRIMARY KEY (message_id, position, user_id)
);

CREATE TABLE read_markers (
  user_id         BLOB NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  room_id         BLOB NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  last_read_id    BLOB NOT NULL,
  updated_at      INTEGER NOT NULL,
  PRIMARY KEY (user_id, room_id)
);

-- A board's posts (SPEC §4.21, PROTOCOL §4, #987, 0029): one row per post, for
-- the board's list, newest activity first. `newest_id` is its newest message
-- still there (a reply, or the opening's own id while it has none), and is kept
-- by triggers on `messages` alone: a post's opening inserts the row, and every
-- reply posted or deleted works it out again, so no path that deletes messages
-- (a person, a host, a whole post, a deleted account) can leave it wrong.
-- `pinned` is a copy of whether the opening is pinned, kept by a trigger the
-- same way, so the list's pinned part and its unpinned part each walk
-- `idx_posts_order` in order and stop at a page's end, never sorting the board.
-- Everything else about a post is its opening's. A post is listed unless its
-- opening is deleted and `newest_id` is the opening.
CREATE TABLE posts (
  id              BLOB PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  room_id         BLOB NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  newest_id       BLOB NOT NULL,
  pinned          INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE INDEX idx_posts_order ON posts(room_id, pinned, newest_id);

-- Each person's place in each post they've opened (#987, 0029), forward only.
-- A post with no row for somebody counts from the newest message in it from
-- before their account was made. A place is a message id, never a count.
-- Deleting a post whole takes its rows, and deleting an account takes theirs.
CREATE TABLE post_reads (
  user_id         BLOB NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id         BLOB NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  last_read_id    BLOB NOT NULL,
  updated_at      INTEGER NOT NULL,
  PRIMARY KEY (user_id, post_id)
) WITHOUT ROWID;
CREATE INDEX idx_post_reads_post ON post_reads(post_id);

-- A post's one-time key (PROTOCOL §4, #524), a message's or a poll's: a retry
-- whose key is here is answered with the message it posted rather than
-- posting it twice. Written
-- in the post's own transaction; kept a week (`limits::NONCE_KEPT_MS`), and
-- each keyed post first clears out the older ones.
CREATE TABLE message_nonces (
  author_id       BLOB NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  nonce           TEXT NOT NULL,
  message_id      BLOB NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  created_at      INTEGER NOT NULL,
  PRIMARY KEY (author_id, nonce)
) WITHOUT ROWID;
CREATE INDEX idx_message_nonces_created ON message_nonces(created_at);

CREATE TABLE notify_rules (
  user_id         BLOB NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_user_id  BLOB NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  room_id         BLOB REFERENCES rooms(id) ON DELETE CASCADE,  -- NULL = all rooms
  PRIMARY KEY (user_id, target_user_id, room_id)
);

-- Phone notifications (SPEC §4.15, PROTOCOL §5, #830, 0027): a phone that asked
-- to be notified, one per sign-in. Ending the sign-in deletes it, and so does the
-- relay saying its push address is gone. The server can't open `sealed_token`;
-- only the relay can. `public_key` and `auth_secret` are what each notification
-- is encrypted to (RFC 8291).
CREATE TABLE push_devices (
  id              BLOB PRIMARY KEY,
  user_id         BLOB NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id       BLOB NOT NULL UNIQUE,        -- the sign-in: refresh_tokens.family_id
  sealed_token    TEXT NOT NULL,
  public_key      BLOB NOT NULL,               -- P-256, uncompressed, 65 bytes
  auth_secret     BLOB NOT NULL,               -- 16 bytes
  mentions        INTEGER NOT NULL,            -- the kinds' switches
  dms             INTEGER NOT NULL,
  knocks          INTEGER NOT NULL,
  follows         INTEGER NOT NULL,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  boards          INTEGER NOT NULL DEFAULT 0   -- its app said it knows boards (#987, 0029)
);
CREATE INDEX idx_push_devices_user ON push_devices(user_id);

-- The rooms a phone hears from: `wakes` or `every`; a room not here is off. For
-- `every`, when the phone was last told and about which message: quiet until it's
-- read past that, or 15 minutes pass. A board is chosen here as a room is, and
-- "read past" is its owner's place in that message's post (#987).
CREATE TABLE push_rooms (
  device_id       BLOB NOT NULL REFERENCES push_devices(id) ON DELETE CASCADE,
  room_id         BLOB NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  choice          TEXT NOT NULL,               -- wakes | every
  notified_at     INTEGER,
  notified_id     BLOB,
  PRIMARY KEY (device_id, room_id)
) WITHOUT ROWID;
CREATE INDEX idx_push_rooms_room ON push_rooms(room_id);

-- Report and block (SPEC §4.15, PROTOCOL §5, T-1605). A block is one
-- person's private list; the server only stops their knocks.
CREATE TABLE blocks (
  user_id         BLOB NOT NULL REFERENCES users(id) ON DELETE CASCADE,  -- who blocked
  blocked_id      BLOB NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at      INTEGER NOT NULL,
  PRIMARY KEY (user_id, blocked_id)
);

-- A report goes to the host and the co-hosts only, keeping the message's
-- words as they were.
CREATE TABLE reports (
  id              BLOB PRIMARY KEY,
  reporter_id     BLOB NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_id         BLOB NOT NULL REFERENCES users(id) ON DELETE CASCADE,  -- who it's about
  message_id      BLOB,                       -- no reference: the message may be deleted
  room_id         BLOB,
  excerpt         TEXT,
  message_at      INTEGER,
  note            TEXT,                       -- 1000 chars
  created_at      INTEGER NOT NULL,
  closed_at       INTEGER                     -- the host or a co-host dealt with it
);

CREATE TABLE invites (
  code            TEXT PRIMARY KEY,            -- 12 chars, base32, CSPRNG
  created_by      BLOB NOT NULL REFERENCES users(id),
  expires_at      INTEGER,
  max_uses        INTEGER,
  uses            INTEGER NOT NULL DEFAULT 0,
  revoked_at      INTEGER,
  created_at      INTEGER NOT NULL
);

CREATE TABLE refresh_tokens (
  id              BLOB PRIMARY KEY,
  user_id         BLOB NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id       BLOB NOT NULL,               -- login lineage: rotation keeps it,
                                               -- reuse of a rotated token revokes it
  token_hash      TEXT NOT NULL,               -- sha256 of the token
  device_label    TEXT,                        -- the kind of device (`DeviceKind`, PROTOCOL
                                               -- §2), written since #1085; NULL: not said
  part_of         BLOB,                        -- the family this one belongs to (0030): the
                                               -- iPhone's share window, its phone's. NULL else
  expires_at      INTEGER NOT NULL,            -- 30 days on; then the sweeper deletes it
  revoked_at      INTEGER,
  created_at      INTEGER NOT NULL
);
CREATE INDEX idx_refresh_hash ON refresh_tokens(token_hash);
CREATE INDEX idx_refresh_family ON refresh_tokens(family_id);   -- logout, reuse (#520)
CREATE INDEX idx_refresh_user ON refresh_tokens(user_id);       -- revoke everything a person holds
-- The live ones alone (0030): every request asks whether its sign-in is still going,
-- and a busy family keeps about 2,900 used rows (§7).
CREATE INDEX idx_refresh_live ON refresh_tokens(user_id, family_id) WHERE revoked_at IS NULL;

-- Sign-in links (#581, PROTOCOL §5, 0024): the host makes one for somebody who
-- forgot their password. One use, one day. Only the code's sha256 is kept, as
-- for refresh tokens. Rows stay after use, so Settings can say who made one and
-- when; a new link cancels any open one for the same person.
CREATE TABLE sign_in_links (
  token_hash      TEXT PRIMARY KEY,
  user_id         BLOB NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  made_by         BLOB NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at      INTEGER NOT NULL,
  expires_at      INTEGER NOT NULL,
  used_at         INTEGER,
  cancelled_at    INTEGER
);
CREATE INDEX idx_sign_in_links_user ON sign_in_links(user_id, created_at);

CREATE TABLE server_config (
  key             TEXT PRIMARY KEY,
  value           TEXT NOT NULL
);
```

**Presence is never persisted.** It lives in memory in the gateway: what each session
says, and for each person those merged into the one entry everybody is told (#653,
PROTOCOL §8). On restart everyone is offline until they reconnect. This is correct:
stale persisted presence is worse than none.

---

## 6. Presence

Where somebody is: `in_room`, `around`, `idle` (no input for 10 minutes), `away`
(explicit, with a message), `offline`. It lives in the gateway
(`crates/linger-server/src/gateway/`), it is held in memory, and it is not stored.
Somebody on a phone and a computer is two sessions, each with its own say, and what
everybody is told is merged from them by the rules in PROTOCOL §8 (#653).

**This section used to be "Activity detection — the hard part"** and it described a
`linger-activity` crate with a per-OS backend for KWin, X11, Windows and macOS, a
bundled registry of ~200 applications, a poller with a 20-second debounce, and five
privacy controls to make it safe. All of it is cut (Matt, 2026-08-28 —
`docs/decisions.md`). The crate is deleted, the registry is deleted, the wire field
is deleted, and SPEC §4.3 says what replaced it: a status somebody typed.

It is worth knowing why it was the hard part, because the reason is still true of
anything that reaches into the desktop: Wayland deliberately has no equivalent of
X11's `_NET_ACTIVE_WINDOW`, so there is no cross-compositor way to ask what window
is in front. Every implementation is per-compositor, and KDE, GNOME, Hyprland and
sway each need different code. If a future feature wants that kind of access, that
is the wall it hits, and the answer is very likely still "ask the person instead".

**No window titles.** Nothing in this codebase reads one, and no type has a field
that could carry one. That was a hard rule when there was code that could have
broken it, and it stays a hard rule now that there is not.

---

## 7. Security

### Threat model, stated plainly

The README's Privacy section and linger.im say this in their own words, leading
with whose server it is: your friend's, not a company's (Matt, 2026-10-28). However
they put it, they say plainly that Linger isn't end-to-end encrypted and that the
host can see what's on their server, and they name only what's filed as coming:
end-to-end encrypted voice (#200).

> Messages and files travel over TLS in a deployed server. Linger does not encrypt
> its database or stored files; encryption at rest depends on the host's disk or
> storage provider configuration.
> **The person running the server can read everything on it.** There is no
> end-to-end encryption. Run your own server, or trust the person who runs the one
> you're on. If you need cryptographic guarantees against your host, use Signal.

**Do not implement partial E2EE.** Real E2EE with multi-device, searchable history, and
file sharing means MLS (RFC 9420) plus device verification, key transparency, and backup
escrow — a larger project than everything else in this repo combined. Half-implemented
E2EE launders a false promise, which is worse than an honest limitation.

### Baseline requirements

1. **Passwords:** argon2id, `m=19456, t=2, p=1` minimum. Never SHA/bcrypt. Each hash
   or check holds about 19 MB and a core while it runs, so the server runs at most four
   at once by default (`DEFAULT_PASSWORD_CHECKS_AT_ONCE`, `auth.rs`): about 76 MB,
   whatever arrives. A host with cores and memory to spare raises it with
   `LINGER_PASSWORD_CHECKS_AT_ONCE` (1 to 256; N at once is N × 19 MB at peak). There
   is no `off`: no ceiling is what let strangers fill the memory. A request that can't
   get a turn within 5 seconds is refused with `RATE_LIMITED`, saying the server is
   busy. Sign-up checks the invite before it hashes anything, so a request without a
   good invite costs one read (#495).
2. **Tokens:** access JWT, 15 min TTL, `EdDSA`. Refresh token, 30 days, rotating, stored
   hashed. Reuse of a rotated refresh token revokes the whole family. A token's row
   is deleted by the sweeper once its 30 days are up (#520), so reuse is caught for
   those 30 days; after them the token is refused as expired. A password change
   (and a reset, and removal) ends every sign-in the account has, at once: refresh
   families are revoked, and every access token minted before it is refused, because
   each carries the account's `token_generation` and ending sign-ins adds one to it
   (#496, PROTOCOL §2). Open gateway sessions are closed. A count, not a time: token
   times are whole seconds and could not order a token against a change in the same
   second. The device that changed the password gets a fresh pair in the answer.
   One sign-in (a family) can also end alone (#1085): an access token names its family
   and is refused once that has no live row, which costs a request one more index entry,
   and the family's open gateway sessions are closed. One function ends one,
   `auth::sign_out`, whatever the reason, in a task of its own: a request dropped
   halfway would leave the sessions open.
   A sign-in can also begin from another (#1086): a device that's signed in makes a code,
   a new one uses it, and the first says yes. The codes are in memory
   (`crates/linger-server/src/device_links.rs`), so a restart forgets them, and the new
   family is written in one transaction with a last look that the one that made the code
   is still going (PROTOCOL §2).
3. **Client token storage:** OS keyring via `tauri-plugin-stronghold` or the `keyring`
   crate. **Test the headless / no-wallet fallback path explicitly** — a Linux box with
   no KWallet or gnome-keyring unlocked must degrade to a clear prompt, not a crash.
   On Android the phone app (SPEC §4.15) keeps the same entries in the platform's
   store: `keyring-core` with `android-native-keyring-store`, which encrypts each one
   into the app's private SharedPreferences with a key that never leaves the Android
   Keystore (`src-tauri/src/secrets.rs`). The iPhone uses the Keychain through the
   same `keyring` crate as the desktop. Friends have signed in with it on their own
   iPhones since the first TestFlight build (0.5.1, 2026-10-20), and nobody has been
   signed out by it. Since #790 the shell writes each iPhone entry itself, as
   `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, which the crate can't ask
   for, so no backup can restore a sign-in onto another phone; an older build's
   entries are moved over in place the first time they're read. The iPhone's share
   window (#820) posts with a sign-in of its own on each server (PROTOCOL §2), kept
   in one Keychain entry in the App Group's access group, this device only, so the
   share extension can read it and write back what it renews, each side
   changing it only while holding a lock on a file in the App Group's folder
   (`src-tauri/src/share_window.rs`). The keys an iPhone opens its phone
   notifications with (#889) are kept the same way, in an entry of their own
   that only the app writes and the notification extension reads
   (`src-tauri/src/phone_push/ios.rs`).
4. **No open registration.** Invite code required, always. Codes are 12 chars from a
   CSPRNG, single-use by default.
5. **Rate limits:** login 5/min/IP, sign-up 60/hour/IP by default (all sixty at once,
   then one a minute), message send 10/10s/user, upload slot 20/hour/user, invite
   creation 10/day/user, knock 3/hour/target, search 30/min/user, relay passwords
   20/min/user. The sign-up figure is the host's: `LINGER_SIGNUPS_PER_HOUR` raises it
   for a crowd that arrives from one address (a school, a phone network), or `off`
   removes it, since the invite still decides who gets in and the password-check
   ceiling still bounds what sign-ups cost.
   When it turns somebody away the server logs one line naming the setting, at most
   every 5 minutes and never with the address (#538). The login figure is the brake on
   guessing passwords and isn't a setting. Each limit's refusal says what is happening
   and when to try again (PROTOCOL §2). The IP is the connection's
   own. `X-Forwarded-For` is believed only from a peer `LINGER_TRUSTED_PROXIES` lists,
   by default loopback and private networks (the Caddy container, over Docker's
   network), and then only its last entry, the one that proxy wrote; earlier entries
   are whatever the client sent (`auth::client_ip`). The first header from any other
   peer is logged once per start, so a host behind a proxy elsewhere sees what to set.
   An IPv6 address counts by its /64, the block one home connection or VPS is handed,
   so stepping through its addresses gets nobody a fresh allowance (#546). The
   limiter remembers only keys that are still refilling: a key whose bucket is full
   again is forgotten within a minute, so its memory doesn't grow with every address
   it has ever seen.
6. **CORS is an allowlist, not a wildcard.** The client is a webview page, so it is
   a cross-origin caller and the server must grant it permission explicitly. The
   allowed origins are the Tauri app's (`tauri://localhost`, and
   `http(s)://tauri.localhost` on Windows) plus Vite's dev server. Reflecting any
   origin would let a website you happened to visit probe whether this server
   exists, which is worth avoiding for a product that is otherwise this private.
7. **Tauri capabilities:** the WebView gets the minimum permission set. Every
   native capability it has is one narrow command in `client/src-tauri/src/`, and
   it has no others — not the updater plugin's own commands, not the keyring, not
   the socket. Of the notification plugin, the list window may only ask whether
   it may notify (`is_permission_granted`, `request_permission`); every banner
   goes through the app's own `show_notification`, never the plugin's `notify`,
   which would let a page show any banner it liked (#548, `src/acl.rs`).
8. **Signed auto-updates.** Tauri's updater, with one minisign key whose public half
   is committed in `client/src-tauri/tauri.conf.json` and whose private half is
   **generated once by `scripts/updater-key.sh` and backed up offline** (T-701).
   Losing it means you can never ship an update; leaking it means whoever has it
   can ship code to every machine running Linger. Verification is not optional and
   has no bypass: a build with no key configured refuses every update rather than
   installing an unverified one. The WebView is granted none of the updater
   plugin's permissions — it calls the app's own commands
   (`client/src-tauri/src/updates.rs`), so a page can never start an installer.
   **Linger updates itself** (#772, `docs/decisions.md`): a copy the setup.exe
   or the AppImage installed downloads a release as soon as it's out (#1097),
   keeps it in the app's cache folder, verifies it again right before installing
   it, and installs it once it's a day old (by the feed's date, set when the
   release is published), at the next start or after half an hour with nobody
   using Linger. The list window decides when, never in voice or while sharing a
   screen. The .deb, .rpm and .msi need a password to install, so they download
   but wait for Update. Somebody who presses doesn't wait the day, and is told
   how far it is: the shell says each step (`next:update-step`), the list shows
   it and passes it on to Settings, and on Windows, where Linger closes for the
   installer, the setup.exe shows its own window. A copy a package manager, the
   Microsoft Store or the Mac App Store owns is never touched.
   **The Arch package is signed too, by a separate key.** The package and the
   repository database are signed with the Linger packages OpenPGP key
   (`packaging/arch/linger.asc`, fingerprint
   `A539799132574CE3EB51B01AB5FA9838135B10DF`), whose private half is the
   `ARCH_SIGNING_KEY` secret and an offline backup. pacman refuses anything the
   key did not sign. The repository only changes when a release is published
   (`.github/workflows/arch-repo.yml`), and its `arch` release stays a
   pre-release so the updater's `releases/latest` can never point at it.
   **Every signing key is a secret of the `release` environment** (#652): the
   update key, the Android key and the Arch key, with their passwords. Only a
   `v*` tag or `main` may use that environment, and only the jobs that sign
   name it, so a workflow run from any other branch never has a key within
   reach (`docs/releasing.md`).
9. **No telemetry.** Not opt-in, not anonymous, not crash reporting. None.

### User content is hostile

- **Serve uploads from a separate origin** (`cdn.linger.example`, not
  `linger.example/files`). Uploaded SVG and HTML are XSS vectors, and same-origin serving
  makes them session-stealing vectors.
- Force `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff` on
  anything not on the image/video/audio allowlist.
- Re-encode images server-side. This strips EXIF (spec §4.10) and neutralizes polyglot
  files in one step. The picture is first turned the way its EXIF Orientation says
  (#569): rotation applied, then stripped.
- Copy videos and sound files server-side, picture and sound only, into a fresh file of
  the same kind (#651, §8). Their tags, chapters, cover pictures and extra data tracks
  stay behind, and with them where a phone says a video was filmed. A file that can't be
  copied is refused, never stored as it came.
- CSP on the app origin: no remote scripts or remote fonts. The shipped policy
  permits HTTPS and WSS origins generally, so members can connect to multiple
  self-hosted servers and fetch their media. It is not an allowlist of the
  signed-in servers. `unsafe-inline` survives on
  `style-src` alone and cannot be removed: the message list is virtualized, so a row's
  position is a style attribute, and a person's name is painted from `--person-*`
  properties set the same way. `script-src` is `'self'` and nothing else.
- **The policy comes in two, and the shipped one is the strict one.**
  `tauri.conf.json` carries `csp` and `devCsp`; Tauri picks between them at compile
  time, so `pnpm tauri dev` gets the local-server relaxations
  (`http://localhost:*`, `http://127.0.0.1:*`) and anything the bundler produces
  does not. A shipped page that could reach `http://localhost:*` could knock on
  every other service the person is running. Two sources in both policies look like
  relaxations and are not: `ipc:` and `http://ipc.localhost` are Tauri's own IPC
  channel — `invoke()` is a `fetch` at one of them — and blocking them does not stop
  IPC, it drops it silently onto a slower `postMessage` fallback.
  `client/src-tauri/tests/csp.rs` holds both policies to this.
- **Nothing the bundler produces is embedded as a `data:` URL**
  (`build.assetsInlineLimit: 0`). Vite embeds files under 4 KB by default, and
  the shipped policy allows `data:` for images only, so an embedded font or sound
  is refused in every installed app while `pnpm tauri dev`, which serves files,
  looks fine. Both Silkscreen faces went that way (#318). CI's web job runs
  `scripts/csp-assets.mjs` on each build to hold it.
- Markdown rendering: allowlist-based sanitizer, no raw HTML passthrough, ever.
  The one place the server draws markdown is the export's pages (#585,
  `export/body.rs`): the app's subset, parsed to a tree and written out with
  every piece of text escaped, links through the same `http`/`https`/`mailto`
  gate, and a page policy that refuses every script.

**The origin split is enforced, not just advertised.** `LINGER_MEDIA_DOMAIN` defaults to
`cdn.<LINGER_DOMAIN>`, and the server refuses to start if it is the same host as the app.
Both names reach the same process through the reverse proxy, so a `Host` check decides
what each one serves: on the media host, `/objects/...` and nothing else; on every other
name, everything *but* `/objects/...`. A file that talked a browser into running it would
find no API at its own origin, and an upload cannot be fetched from the app's own name at
all. A server with no `LINGER_DOMAIN` has one origin and no split — honest for a box on a
LAN, and what every test server runs as. **It is also unreachable from an installed
client**, whose CSP allows `https` and nothing else, so that mode belongs to
development and to tests rather than to anybody's friends. The server says so at
startup: no domain gets a warning, and the first-run setup link says the address
cannot be reached by an installed app. It warns rather than refusing, because a bare
bind address is what `cargo test` and `pnpm tauri dev` both run against.

Every served object also carries `Content-Security-Policy: default-src 'none'; sandbox`
and `Cross-Origin-Resource-Policy: cross-origin`, and the `Content-Type` is never the
uploader's claim: it is one of the thirteen media types the server sniffed for itself, or
`application/octet-stream`. A piece of a file (a `206`, below) goes out with every one of
these headers too.

**On S3, the bytes come from the bucket**, and S3 has no `response-` override for
`X-Content-Type-Options` or `Content-Security-Policy` — only for the content type and the
disposition, both of which are signed into every presigned URL. Proxying the bytes back
through this process to add the other two would break the rule the S3 backend exists to
keep (§8). What stands in for them:

1. Active content is not storable. `image/svg+xml`, `text/html` and every script type are
   off the allowlist in `linger-core::media`, checked against the declared type at slot
   creation and against the *sniffed* type at complete.
2. Everything off the inline list is `application/octet-stream` with
   `Content-Disposition: attachment`, which a browser downloads rather than renders
   whatever it decides the bytes are.
3. Those two headers are stored **on the object** as well as signed into the URL, so a
   bucket behind a CDN, or one somebody made public, still hands the file over as a
   download.

A host who wants the literal header on the S3 path adds a response-header rule at
whatever CDN fronts the bucket (an R2 transform rule, a CloudFront response-headers
policy). It is defence in depth on top of the three above, not the thing holding the
door.

**Link previews are a server-side request forgery machine** if written carelessly, and
this server sits on a home LAN next to a router admin page. `links.rs` fetches them, and
the rules are: `http(s)` on default ports only; the hostname is resolved by the server and
the whole name refused if **any** address it answers with is private, loopback,
link-local (which is where cloud metadata services live), CGNAT or reserved, however
the address is written. An IPv6 address that carries an IPv4 one in a fixed place
(v4-mapped `::ffff:a.b.c.d`, v4-compatible `::a.b.c.d`, NAT64 `64:ff9b::/96`, 6to4
`2002::/16`) is judged by the IPv4 address inside; Teredo `2001::/32`, local-use NAT64
`64:ff9b:1::/48`, site-local `fec0::/10` and anything else outside global unicast
`2000::/3` are refused outright. The connection is then pinned to the address that was
checked, so the name cannot resolve to something else in between; redirects are followed by hand, three at most, every hop
re-checked; time and bytes are both capped and the body is read in chunks. Nothing the
response says is trusted either — the HTML is scanned for a title and an icon href by a
small tag reader and never rendered, and an icon is kept only if its *bytes* sniff as a
raster image. SVG is refused wherever it appears, exactly as it is on the upload
allowlist.

The fetch is host-side for a privacy reason before a caching one: if each client fetched
its own preview, every site anybody linked would collect the IP of every person who
scrolled past the message, and a remote favicon would do it without a click. The host's
IP does it once for everybody, and the icon reaches the client as a small `data:` URI.

**The voice relay is the other forwarding machine** (#501). coturn runs on the host's
own network and sends whatever a member with a relay password asks it to, so left to its
defaults it would reach the home network, a cloud's metadata service, the Docker networks
and the internet as the host. Voice only ever needs the server's voice address, so
`deploy/compose.yaml` refuses every peer address (`--denied-peer-ip`, IPv4 and IPv6) and
lets through only that one (`--allowed-peer-ip`, which coturn checks first): the IP in
`LINGER_VOICE_ADDRESS`, or with it unset the public addresses `LINGER_DOMAIN` points at,
looked up when the relay starts, as the server does. No address, or `off`, and it relays
nothing; a name DNS doesn't answer for within a minute stops it, so Docker restarts it to
ask again rather than leaving it relaying nothing. It relays UDP only (`--no-tcp-relay`), holds one password to ten relay ports
(`--user-quota`) and one port to 3 Mbit/s (`--max-bps`). The server gives a member the
same password all hour (`turn.rs`), so the quota counts a person, and hands out at most
20 a minute per member.

---

## 8. File pipeline

Never proxy bytes through the app server.

```
1. Client  → POST /uploads          { filename, size, mime }
2. Server  → validates the member's cap and the pool, creates
             attachment(state=pending), returns { upload_id, url, method,
             headers, part_size }
3. Client  → PUT direct to object store (multipart if > 8 MB, resumable)
4. Client  → POST /uploads/{id}/complete
5. Server  → verifies size, sniffs real MIME, re-encodes image (turns it as its EXIF
             says, then strips EXIF), copies video and sound without their tags,
             generates blurhash + poster frame + an image's display copy,
             sets state=complete
6. Server  → attaches to message, fans out over gateway
```

**Storage backends:**
- `local` — filesystem under the data dir. Default. Correct for a home server.
- `s3` — any S3-compatible endpoint.

Both sit behind one `ObjectStore` trait (`crates/linger-server/src/storage/`). It has
five jobs: hand out a slot, gather an upload's parts into one local file the server can
inspect, store/read/delete a finished object, throw away the parts of an upload that
died, and say when an upload last received anything (the newest part's time on disk or
in the bucket, which is how an idle reservation is told from a slow one; see below).
Everything that decides *whether* bytes are acceptable is in `media`, not storage.

**The S3 backend does not use S3's own multipart upload.** Each part is presigned to its
own key, `uploads/{upload_id}/{part}`, and `assemble` streams those down into one local
file. S3 multipart would assemble the object inside the bucket, and the server's next
move is to download it anyway — sniffing the real type and re-encoding an image both need
the bytes on local disk — so the file would cross the wire three times. It would also
introduce an upload id of S3's own, handed out by a network call, which is exactly the
per-upload state this design does not want to store. The finished object goes up as one
PUT; files are capped at 500 MB, well under S3's 5 GB single-PUT limit.

**Each part URL is signed for its exact length** (#505). A presigned URL signs only the
host unless told otherwise, and then the bucket takes up to 5 GB on it whatever the
upload declared. So every part URL also signs `content-length`: 8 MB for a full part,
the remainder for the last one, the declared size for a one-part upload. The bucket
refuses a body of any other length as a signature mismatch (`403`), before storing any
of it. Nothing changes for the client: a browser always sets `Content-Length` itself
from the body, and the client sends each part as a slice of exactly the planned length.
`Content-Length` is a header the browser owns rather than one the page adds, so it is
not in the CORS preflight either. `assemble` still counts every part's bytes as it
streams them to local disk and stops at the first one longer than planned, which is
final like any other wrong size: a part that reached the bucket some other way (a URL
signed by a server from before this, anybody else with access to the bucket) cannot
fill the server's disk. Part URLs still last 24 hours, because the client is handed
every part's URL at once and uses them for the whole upload. One that is written to
after its upload finished or was cancelled holds at most that part's length and is never
read; the host guide's bucket lifecycle rule, deleting `uploads/` after two days,
clears it.

Serving from S3 is a redirect to a presigned GET, so bytes never cross the app process on
the way out either. The `Content-Type` and `Content-Disposition` that force a download for
anything off the inline allowlist are signed into that URL as `response-*` overrides,
because the app server is not the thing sending the response any more.

For cloud hosting, recommend **Cloudflare R2**: zero egress fees, which matters
enormously for a file-sharing app. Backblaze B2 is the runner-up. Plain AWS S3 will bite
you on egress.

**The local backend's listener.** Step 3 is trivial with S3 — the client PUTs at Amazon.
With a filesystem there is no second machine, so the local backend hands out URLs under
`PUT /upload/{upload_id}/{part}` on the app host, and objects come back from
`GET /objects/{key}` on the media host and only there (§7). That route answers one byte
range per request with `206 Partial Content`, reading only the bytes asked for: a video
player seeks by asking for the part of the file it needs, and GStreamer, the player under
WebKitGTK, gives up when it gets the whole file back instead (#222). The forms it takes
and what it does with the rest are in PROTOCOL §6.
Neither path is under `/api/v1`, neither reads an `Authorization` header, and neither
touches a session: the part URL is signed with an HMAC over the upload id, the part
number and an expiry, which is what an S3 presigned URL is. The signing key lives in the
data dir beside the JWT key, because it has to survive a restart or a resumed upload
would find every URL it was holding invalid — the exact case resumability exists for.

An upload id **is** an attachment id. The part layout is a pure function of the declared
size, so nothing about an in-flight upload needs its own table.

**Failing at step 5 is two different things.** Parts missing is the ordinary shape of a
dropped connection: the slot stays pending and the client sends what is missing. Anything
else — wrong size, a file that is not the type it claimed, an image that will not decode
— is final, and the parts go.

**An image is decoded inside a fixed budget** (#487). Re-encoding is where a small file
can cost a great deal: a GIF of a few hundred bytes can claim a 65535 × 65535 canvas, 17
GB as pixels, and a failed allocation stops the whole server. So the server reads an
image's header first, works out what decoding it will take, and refuses it as unreadable
(`UNSUPPORTED_MEDIA`, "That image can't be read.") when that passes 512 MB, before any
of the memory is asked for. Neither side of a picture or a GIF's canvas may pass 16 384
px either.

- **A still picture** counts the file, the decoded picture, the decoder's own working
  memory, the one full-size copy re-encoding makes (none when it already decodes as RGB
  for a JPEG, or RGBA for anything else), and the working memory of resizing it for its
  display copy. A photo whose EXIF says to turn it a quarter (#569) is turned into a new
  picture, so that counts as one more copy, and everything after is measured at the
  turned size. `image` limits what the PNG decoder allocates but gives the JPEG and
  WebP decoders no limit, so what those hold was measured and is counted per pixel: a
  copy of the file for both; for a progressive JPEG, its coefficients, two bytes a pixel
  for each channel (a baseline JPEG, what cameras and phones write, needs none); for
  WebP, seven bytes a pixel. So the biggest progressive JPEG taken is about 40
  megapixels, and the biggest WebP about 35, against about 100 for a baseline JPEG.
- **A GIF** comes out of its decoder one whole canvas per frame, however small each
  frame was in the file, and a frame bigger than the canvas is decoded whole before the
  canvas clips it. Its frames are counted first, without decoding them, each as the
  bigger of the canvas and itself, and together as RGBA they may not pass the same 512
  MB. Each frame is then encoded as soon as it is decoded, so only one is held at a time.
  The ceiling also bounds the time a GIF costs. The encoder chooses a frame's colours at
  speed 10 of 30: measured on a desktop core, a GIF at the limit takes about 8 seconds,
  where speed 1 took nearly two minutes.

The clean picture is written to a new file beside the upload as it is encoded, a PNG
included (`image`'s own PNG writer would hold all of it in memory first), and put in the
upload's place by a rename once it is whole: one that fails part-way leaves the upload
as it was. Only two images are worked on at once, uploads, video posters and the
display-copy pass together (`media::ImageLane`), and the file is read only once its
turn has come, so pictures cost the server about 1 GB at most, inside the 2 GB droplet
`docs/vps-setup.md` starts from. A `complete` waits up to 10 seconds for its turn, well
inside the app's 30, then answers `RATE_LIMITED` and leaves the upload alive to be
completed again (PROTOCOL §6); a video in the same wait is stored without a blurhash. One
whose request is dropped keeps its place until its work ends, because the memory is
still in use until then.

**What's on its way into a message** (`unsent.rs`, #503). A slot reserves its declared
size against the pool at step 2, before a byte moves, and a finished upload that never
reaches step 6 is on no message: neither is in the media collection or the host's to
delete. One member asking for slot after slot without sending anything could hold the
whole pool. So they keep rules of their own:

- **A cap per member.** One member's pending slots can add up to 1 GB
  (`MAX_GOING_UP_BYTES`, a little over two of the biggest files). Past it the slot is
  refused with `QUOTA_EXCEEDED`, worded as *your* uploads. It is a fixed figure, not a
  share of the pool: a share small enough to matter on a small pool would leave no
  room for one 500 MB file. The cap and the pool are counted and the slot inserted in
  one transaction on the single writer, so twenty requests at once are checked one
  after another.
- **An hour of silence releases a slot.** A pending upload whose newest part (or, with
  none, whose slot) is over an hour old is released. On disk that is the newest file
  time in its part directory, where a part still streaming in is a file whose time
  moves with every write; on S3 it is the newest part's `LastModified`. This runs on
  every `POST /uploads`, before the cap is counted, and every fifteen minutes on a clock
  of its own in the sweeper's task (`expiry::spawn`, below).
- **A week for a finished upload nobody posts**, the sweeper's third rule below.
- **A removed member's go with them**: their pending slots are released and their
  unposted files deleted, but not an emoji's picture, which is the server's.

**Released is not forgotten.** Releasing a slot (after an hour of silence, on
`DELETE /uploads/:id`, or on removing its member) gives its space back at once and
discards the parts that arrived, but keeps the row, as state `released`, until the slot
is two days old. On S3 the client PUTs straight at the bucket with links signed for a
day, and the bucket takes a part from anybody holding one whatever the server has
decided since: a laptop that wakes after an hour, or somebody doing it on purpose, can
still land bytes. Forgetting the row at once would leave those in the bucket forever,
counted nowhere. At two days every link has expired, so the parts are discarded once
more and only then does the row go; a failed upload's row goes the same way. A
`released` row counts against nothing (the pool and the cap count `pending` and
`complete` only), the local part listener refuses it, and `complete` on it is
`NOT_FOUND`.

**ffmpeg is needed for video and sound** (#651). A phone writes where a video was filmed
into the file: an iPhone as a QuickTime location key, an Android camera app as a text
`©xyz` box. So `ffmpeg` first copies every video and sound file into a fresh file of the
same container (`media::strip_tags`): `-map 0:V? -map 0:a?` for a video (`V` is video that
isn't a cover picture), `-map 0:a` for sound, then `-c copy -map_metadata -1
-map_chapters -1`. Tags, chapters, cover pictures and the timed data tracks an iPhone
adds are left behind; nothing is re-encoded, so the copy is quick and loses nothing. A
portrait video stays upright: which way up it goes is the track's display matrix, not a
tag, and the copy keeps it byte for byte (checked on ffmpeg 5.1, the published image's,
and on 9.0). The copy is written beside the upload and renamed over it once whole. A
file `ffmpeg` can't copy is refused like a picture that can't be re-encoded, and so is
every video and sound file on a server without `ffmpeg`, with a message that says the
server is missing it. The published image installs it. Files stored before #651 were
left as they are: nobody was watching to catch a copy gone wrong, and the copy would
replace the original.

Then `ffprobe` supplies video and audio duration and video dimensions, and `ffmpeg` grabs
the poster frame. The file they read is an upload and so hostile (§7), which makes the
tools the video equivalent of the image decoder's limits: the copy gets 20 seconds,
`ffprobe` 15, the poster 30 across both of its seek positions, and a run past its limit is
killed. A killed copy refuses the upload; a killed probe or poster counts as no probe data
or no poster.

A video's dimensions are as it plays (#658), as a photo's are as it is seen (#569).
ffprobe gives a stream's width and height as stored, and a phone stores a portrait video
on its side, so a quarter turn in its display matrix (`rotation` in the stream's side
data, ±90 or ±270; checked on ffmpeg 5.1 and 9.0) swaps them. They then match the poster,
which ffmpeg turns upright. Videos stored before #658 keep the size they were stored with.

**Display copies** (#382). An engine that decodes a whole picture holds all of it in
memory however small it is drawn: about 80 MB a phone photo in WebKit, measured. So
when the server re-encodes an image over 960 px on its longest side, it also stores a
copy that size beside it, like a poster frame (`display_key`; JPEG for a JPEG, PNG
otherwise). Conversations and media tiles draw the copy; the viewer, downloads and
exports take the original. A smaller image, and an animated GIF, is drawn from itself.
Images from before copies get theirs from `display.rs`, which `main` spawns once at
startup, newest first, a few at a time. It reads each original back as an export does,
so it works on S3, where the bucket answers requests for a copy and a copy could never
be made on its first request. Ten phone photos in a conversation cost a WebKit page
about 65 MB with copies, against 800 to 900 without.

**The sweeper** (`expiry.rs`) is one of the server's two recurring background tasks — spawned by `main`,
not by `AppState`, so building the state in a test never starts a loop nobody asked for.
The other closes polls whose time is up (`polls.rs`, #474): at startup, for any that ran
out while the server was down, then every thirty seconds, each in one transaction with the
line it leaves in the room.
It runs at startup and every six hours, in batches, and takes three kinds of file, and
used sign-in tokens:

- files that are neither starred nor on a pinned message, by `LINGER_FILE_EXPIRY_DAYS`
  (`config::FileExpiry`) — the rule in SPEC §4.10. The default, `when-full` (#583),
  takes nothing while the pool has room; once it is 90% full, `expiry::keep_room` takes
  the oldest, oldest first, until it is under 80%. It looks four times an hour, on the
  reservations' clock, and `POST /uploads` makes the room an upload needs
  (`expiry::make_room_for`) before refusing it, then starts the rest in the background.
  One pass at a time (`AppState::making_room`). Both read Media's own index from its
  unstarred end, so finding the oldest few sorts nothing. A number of days is the age
  rule from before; `off` takes nothing.
- files on a **deleted** message, whatever their age, as the retry. The delete itself
  takes them there and then (#502, below); this rule finishes any the store refused at
  that moment, and any a server from before #502 left behind. A star does not hold
  one of these: a star stops a file ageing out, and this is not ageing out.
- **finished uploads that never became a message**, once they are a week old
  (`unsent::UNPOSTED_DAYS`), or past the file window if that is shorter. Like the
  deleted-message rule, this is not ageing out and `off` does not stop it: nothing will
  ever show such a file. Uploads that never *completed* are released after an hour of
  silence (above).
- **refresh tokens past their 30 days** (#520). Every renewal marks the token it used
  up and makes a new one, so an app in use all day adds about a hundred rows, and
  nothing else deletes them. A used one inside its 30 days stays, for reuse detection
  (§7). File expiry being off doesn't stop this one.

A file a status picture pointed at used to be kept at any age. Status pictures are
gone (#269), so such a file is now an upload that never became a message, and the
third rule takes it. Deletion is bytes first, row second — the other order can lose
an object with nothing left pointing at it, and a crash between the two leaves a row the
next pass finishes. Each pass also takes export archives a week old (below).

**Deleting a message takes its files there and then** (#502), in the sweeper's own
per-file step (`expiry::take_from_message`): the original, its poster frame and its
display copy, then the rows. The delete waits at most five seconds for the store, so a
bucket that stops answering cannot hold the answer up, and whatever did not finish is
the second rule's. Either way the file is out of reach from the moment of the delete:
`/objects` answers it `404` as if it had never been, history carries no attachments on
a tombstone (`repo::attachments::hydrate`), and the media collection, search and
exports all pass over it. A file the server sends itself goes out with
`Cache-Control: private`, so the app's own cache keeps it for as long as it likes but a
shared cache in front of the media host (a CDN proxy) keeps no copy that would outlive a
delete. On S3 the bucket sends the bytes, from a link that is signed for a day and dead
once the object is.

**Exports are the one path that brings bytes back to the app host.** An archive
(`export.rs`, SPEC §4.11) is built in scratch under `{data_dir}/staging` and then stored
as one object. On `local`, the files it carries are read in place, so one export needs
local scratch of roughly the finished zip, and the zip is then renamed into the data dir.
On `s3`, there is no way to read an object without fetching it, so every file the member
can see is downloaded into scratch before zipping: one export needs roughly **twice** the
member's visible data on local disk while it builds, and costs a full download of that
data in egress (free on R2, billed on plain S3). The scratch is deleted when the job ends
and the finished zip lives in the bucket, but a host sizing an S3-backed box should size
the staging disk for the largest export, not only for the uploads in flight.

**An archive lasts a week** (#504, SPEC §4.11). Before, nothing removed one but the same
member exporting again, so each member who had ever exported kept a copy of the whole
server on the disk, or in the bucket, for good. Now:

- The sweeper takes an archive `export::KEPT_FOR_MS` (seven days) after `finished_at`,
  bytes first, on either backend, and failed jobs as old with it. This is not
  `LINGER_FILE_EXPIRY_DAYS` and is not turned off with it. `GET /export/:job_id` says
  when (`expires_at`), and the app shows it.
- Removing a member deletes their archive and its job.
- `POST /export` is refused with `QUOTA_EXCEEDED` (507) when the disk under `staging/`
  has less free than the archive needs: the files it carries, twice that on `s3`, plus
  256 MB of headroom for the transcripts and for SQLite. On `local`, the member's own
  archive, which a new one replaces, counts as free. The check runs again when a queued
  job gets its turn, because members asking at once all pass it at the door. A server
  that can't measure free space (anything but Unix) skips it. The route takes the
  hour's token before it starts and gives it back when the export is refused
  (`RateLimiter::refund`), so the limit stays race-free and a refusal for room doesn't
  spend the member's hour.
- At startup, before anything is served, `main` runs `export::recover`: jobs left
  `queued` or `running` are marked failed, and everything in `staging/` is deleted.
  Nothing can be using it yet, and an export killed mid-zip otherwise left up to a whole
  archive's worth of scratch there. A job writes its `object_key` when it starts
  building, so a process stopped between storing an archive and marking it complete
  leaves a row that says where the bytes are; the sweeper and the member's next export
  delete by that column.
- A job whose row was deleted while it built (the member asked again, or was removed)
  deletes the archive it stored instead of leaving it with nothing pointing at it.

**The pool and the expiry rule are environment variables** (`LINGER_POOL_BYTES`,
`LINGER_FILE_EXPIRY_DAYS`), read once at startup like every other deployment setting, not
rows a host edits from inside the app (`docs/decisions.md`). `GET /server` reports the
used figure, the ceiling and the rule, and the status bar draws the first two. The pool
is the file space in every storage mode: on S3 the bucket has no ceiling of its own, so
`when-full` measures against `LINGER_POOL_BYTES` there too.

---

## 9. Deployment

Windows MSI upgrades preserve the desktop shortcut choice: a fresh install
creates one, while an upgrade only refreshes the canonical desktop shortcut
if it still exists. Renaming, moving or deleting that shortcut must not create
a second one on the next in-app update. Start-menu and uninstall shortcuts
continue to refresh normally. The MSI template in `client/src-tauri/windows/`
extends the pinned Tauri template for this rule; installation identifiers and
the main executable name remain stable so retained shortcuts keep working.

Target: a non-expert friend gets a working server in under 15 minutes.

```yaml
# deploy/compose.yaml
services:
  linger:
    image: ghcr.io/OWNER/linger:latest
    restart: unless-stopped
    volumes: [ "./data:/data" ]
    env_file: .env                         # every LINGER_* setting (#440)
    environment:
      LINGER_DATA_DIR: /data
    ports: [ "3479:3479/udp" ]             # voice forwarding's one port
  caddy:
    image: caddy:2
    restart: unless-stopped
    ports: [ "80:80", "443:443" ]
    environment:
      LINGER_DOMAIN: ${LINGER_DOMAIN:?...}   # the Caddyfile's two names
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile
      - caddy_data:/data
  coturn:                # optional, behind `--profile voice` (T-1403)
    image: coturn/coturn:4
    network_mode: host
    command: [ "--use-auth-secret", "--static-auth-secret=${LINGER_TURN_SECRET}", ... ]
volumes: { caddy_data: {} }
```

**One settings file** (#440). A host's choices all live in `.env`, next to the compose
file: the domain, the relay's secret, the file pool. Compose hands it to `linger`, and the
Caddyfile builds its two names from `{$LINGER_DOMAIN}`, so a host never edits either file
and a newer copy can replace the old one. `deploy/setup.sh` writes `.env` (it asks for the
name, checks the DNS, makes the secret, opens `ufw`) and starts everything; doing it by
hand is copying `.env.example`. An older compose file with its settings written inline
keeps working.

**The files come from a release** (#507). `setup.sh` fetches `compose.yaml`, the Caddyfile,
`update.sh` and `.env.example` from the newest release's tag (GitHub's `releases/latest`,
which never names a pre-release such as the `arch` one, and the script refuses anything
but a `vX.Y.Z` tag besides), not from `main`, which can be ahead of every released image.
The image line stays `latest`: `update.sh` reads a version there as the host's choice to
stay on it. A release is published after its tag's image is pushed, so `latest` is that
release's image or a newer one, and older files with a newer image is how every server
runs after `update.sh` anyway. `setup.sh` itself is fetched from `main`, so it has to work
with the newest release's files. `LINGER_SETUP_REF` names another release or a branch.

Voice goes through the `linger` container itself (#197): with UDP 3479 open, each client
sends its voice there once and the server passes it on. Where clients send it is
`LINGER_VOICE_ADDRESS` if set; unset, the server looks `LINGER_DOMAIN` up once at startup
and uses its first public address (#440), since the host already pointed it at this
machine. `off`, or no domain to look up, and the server carries no voice (#306).

The image starts as root only to give the data folder to its `linger` user, then runs the
server as `linger` (`deploy/entrypoint.sh`, #440): Docker makes a missing `./data` for
root, which used to need a `chown` before the first start. It also makes the folder 0700
and runs the server with umask 077, so what the server writes is 0600 (#506): on a
machine with more than one account, the others can't read the database or the files.
Nothing on the host reads inside it: `update.sh` copies the database out through a
one-off container of the image and writes the backup 0600, so a host needs Docker and
not root.

The image sets `MALLOC_MMAP_THRESHOLD_=1048576` (#523), so memory a password hash used goes
back to the system. Each argon2 hash borrows about 19 MB at once (§7). glibc, the C
library under the image's Debian base, gives the first such block back, then raises its
own threshold for a big block to match and keeps every later one in its pools, spread
over the blocking threads hashing runs on, so memory only ever grew: 220 sign-ups left the
server holding 225 MB one at a time, 815 MB four at a time. A fixed 1 MB threshold makes
every larger block a mapping of its own, unmapped the moment it is freed, and the same
sign-ups leave 16–17 MB. `MALLOC_ARENA_MAX=2`, the usual advice for this, held 168 MB and
946 MB. Only glibc reads the variable. While hashes run, they still take 19 MB each; how
many may run at once is a separate limit.

The third container is the voice relay (SPEC §4.14), for people on networks that block
UDP. It is optional and behind a compose profile, so a plain `docker compose up -d`
needs no secret and runs no relay. Its one secret lives in `.env`, never in the compose file, and is shared
with `linger` so the server can sign the short-lived relay passwords it hands
members (`PROTOCOL.md` §7, `GET /voice/ice`). It runs on the host's own network
because a relay's job is being reachable at its real address on a range of UDP
ports, and container NAT would get in the way of exactly that. Being on the host's
network is also why it relays to the server's voice address and nowhere else (§7, #501).
A relayed client sends to that address like everybody else, the public one in the
offer, and the host hands it to the `linger` container through the published UDP port,
so the relay never needs Docker's own addresses.

**Phone notifications** (#830) are the one connection the server opens to Linger itself:
an HTTPS post to the push relay, `https://push.linger.im` (`LINGER_PUSH_RELAY`), for each
phone that should hear about a message, carrying the notification encrypted to that phone
and the phone's sealed address (PROTOCOL §5). It needs no port and no setting: nothing is
sent until somebody's phone asks to be notified. `LINGER_PUSH=off` turns it off, and the
server then never contacts the relay and forgets every phone it had.

The relay itself isn't a host's to run. It is one Cloudflare Worker, `push-relay/`
(#887), free at this size, deployed by hand with wrangler from the machine that holds
its three secrets: Linger's APNs key, the Firebase service account, and the key it seals
phones' addresses with (`push-relay/README.md`). Cloudflare's logs, traces and Logpush
are off for it, and it stores nothing. A Worker reaching Apple's push service, which
takes HTTP/2 only, was checked from Cloudflare's network on 2026-11-12 before it was
built.

Caddy is bundled specifically so TLS certificates are automatic. A self-hoster should
never have to think about certbot. Its Caddyfile has two blocks and the deployment needs
two DNS records: the domain, and `cdn.` in front of it for uploaded files (§7).

**First-run flow:** binary starts, finds no config, prints a one-time host-setup URL with
a token to stdout. Host opens it, creates their account, names the server. No env-var
bootstrap credentials.

**Backup:** the entire server is `data/linger.db` plus `data/objects/`. The server makes
one copy by itself (#582, `backup.rs`): once a day, `VACUUM INTO` writes the database to
`data/backups/` through a read-only connection of its own, so it never holds up the one
writer, then `PRAGMA integrity_check` checks the copy. It keeps 7 daily and 4 weekly
copies; `LINGER_BACKUPS=off` turns it off. With `LINGER_BACKUP_S3_*` set (#614) it also
sends the newest daily and weekly copy to that bucket after each one checks out, and
keeps the same 7 and 4 there, touching only names it made under its prefix; a send that
fails never costs the copy on disk, and is tried again hourly. That is the whole
feature: the uploads are the host's to copy off the machine, and the host guide gives
the `rsync` and `rclone` lines. No restore button. The host alone hears, on `GET
/server`'s `health`, when the copies stop working, stop reaching the bucket, or the
disk is nearly full.

**Locked out:** no reset email. A member who forgot their password gets a sign-in link
from the host, never a co-host (#581, PROTOCOL §5): one use, one day, and it ends every
other sign-in. Nobody can make one for the host. The setup token only exists while the
server has no users, so the only proof of ownership left for a locked-out host is access
to the box: `linger-server reset-password <username>` sets a new password and revokes
that user's refresh families. The password is generated and printed, or read from
stdin; never taken from argv, which leaks into shell history and `ps`. Stop the server
first — one SQLite file has one writer.

---

## 10. Build milestones

Each milestone is independently verifiable. Do not start the next until the current one
passes its check.

| # | Milestone | Done when | Estimate |
|---|---|---|---|
| **M0** | Workspace scaffold, CI, `ts-rs` type export, Tauri shell opens on all 3 OSes | `cargo test` and `pnpm build` green in CI; blank window opens on Linux/Win/macOS | 1 day |
| **M1** | Server: auth, invites, rooms, messages | Integration test suite drives the full REST surface with `reqwest`. No UI yet. | 2–3 days |
| **M2** | Gateway: WS, heartbeat, sequence numbers, resume | Test client survives a forced disconnect mid-stream and replays without gaps or duplicates | 2 days |
| **M3** | Client: message list, composer, session grouping, aging, comfortable layout | Two clients on one machine exchange messages in real time | 4–5 days |
| **M4** | Presence + roster + in-room state + statuses | Roster updates live across two clients; a status set on one shows up on the other | 2 days |
| **M4.5** | Host controls (rooms, invites, server settings), member settings, the server list | A host who has only seen the app can create a server, add a room, invite a friend, and rename the server — no curl, no docs | 2–3 days |
| **M5** | Uploads, media pipeline, the media collection, status images | 400 MB video uploads, resumes after a killed connection, appears in the media grid | 3 days |
| **M6** | Styling: names, statuses, 16-color palette, themes, fonts | A user sets a gradient name from two palette keys; contrast is verifiably ≥4.5:1 in both themes | 2–3 days |
| **M7** | Packaging: installers and signed auto-updates | Linux and Windows installers, and an update ships end-to-end. Installer signing and macOS notarization are deferred by decision (T-705). | 3–5 days |
| **M8** | Export | One archive contains every message and file, and it opens | 1 day |

**V2 starts here.** Planned 2026-08-28. **M9, M10 and M11 are built**
(2026-08-29 and 2026-08-31). **M12 is built:** signalling, audio path,
controls, relay and device recovery, with voice in daily use across separate
networks. **M13 ambient voice is cut** (Matt, 2026-10-11, `docs/decisions.md`)
without having been started. The order below is not SPEC §6's listing order: knock and search
are small and self-contained, and voice is the largest and riskiest thing in the
project. All nine release checks (V1's and those of M9, M11 and M12) closed
on 2026-09-25 from real use of the published app (steps and results in
`docs/tasks/release-checks.md`). M12's full four-people,
four-networks hour was not run; it moves to #197, which rebuilt voice for
large rooms through the host's server (0.4.1). The mesh that came before it
is gone (#306).

| # | Milestone | Done when | Estimate |
|---|---|---|---|
| **M9** | Knock (SPEC §4.9) | A knock crosses two machines, fades on its own, and leaves nothing behind | 1–2 days — **built 2026-08-29; its two-machine check passed in real use 2026-09-25 (HC-6)** |
| **M10** | Search | Type a word, get the messages containing it, click one, land on it in its room | 3–4 days — **built: index and endpoint 2026-08-30, surface 2026-08-31. Its check passed in a running app** |
| **M11** | DMs and group DMs | Two people hold a conversation no other member can see in *any* surface — stream, media, search, export, notifications | 4–6 days — **built 2026-08-31.** Its check passed surface by surface against a running server, and on separate computers in real use 2026-09-25 (HC-7) |
| **M12** | Voice rooms | Four people, four networks, one hour, no drops | 1–2 weeks — **the audio path and the surface landed 2026-09-01 and 2026-09-04 (T-1401, T-1402, T-1404): frames, peer connections, ICE, microphone → Opus → RTP → speakers, and join / mute / push-to-talk / who is talking / per-person volume / a device picker. and a coturn relay in the deploy with short-lived passwords the server signs (T-1403). In real use across separate networks since 2026-09-17; HC-8 and HC-9 closed 2026-09-25, without the four-person hour (see #197)** |
| **M13** | Ambient voice | A room left running all day costs almost no CPU, and nobody joined anything | **Cut 2026-10-11, never started** (`docs/decisions.md`). What voice work built toward it stays as voice: silence isn't sent (#430), being in a room's voice is being in the room (#420). Notes in `docs/tasks/m13.md` |
| **M15** | The Buddy list client (#198) | The new client does everything in `docs/design/parity.md` and becomes the default; the old client is deleted | Several weeks — **the app from 0.4.0; the old client deleted after 0.4.3 (#306).** Closed 2026-11-27 (`docs/decisions.md`); its notes are in `docs/tasks/m15.md`, the plan in `docs/design/architecture.md` |
| **M16** | Screen sharing (SPEC §4.20, #360) | A Windows share is watched at 30 and 60 frames a second on Linux, Windows, Android and an iPhone through a real server for half an hour | Days — **started 2026-10-25, shipped in 0.5.2 (2026-10-27).** Closed 2026-11-27 by daily use, without T-1908 run as written (`docs/decisions.md`); notes in `docs/tasks/m16.md` |
| **M14** | Custom themes | Somebody makes a colour scheme, it survives a restart, and a file carries it to another computer | **V3, not V2.** Built-in themes shipped (#964, #965); a person's own theme waits on three decisions (`docs/tasks/queue-2026-11-27.md`, M14) |

**A mobile client is not in this sequence** (Matt, 2026-08-28). It was going to
be M14 and went to the backburner, because the desktop app had to be
finished and used by real people before a second platform doubled the surface
of every bug still in it. It came back on 2026-10-02 as its own work (T-16xx,
now tracked by #253), not a milestone: a phone app for iPhone and Android from
the same Tauri 2 crate. It started text only and with no push, got voice on
2026-10-19 (#429), and gets notifications chosen by kind from 2026-11-12
(#830): the server's side first (#886), then the relay (#887), Android (#888)
and the iPhone (#889). It has been on Android since 0.4.8, on friends'
iPhones through TestFlight since 0.5.1, and in the App Store since 0.5.5
(2026-11-25). **M14 is now custom themes** (Matt,
2026-08-31), which is V3 rather than V2: SPEC §6 carries the scope line, and
three things have to be decided before any of it starts (written up in
`docs/tasks/queue-2026-11-27.md`, M14). Six built-in themes shipped first
(#964, #965), as color token values only. The short version is that a theme
is a list of token values rather than a stylesheet, §5.1's visual rules are not themeable, and if a theme can repaint
the 16 name colours then the 4.5:1 contrast test has to move out of CI and into
the app.

Where search lives in the layout was Matt's and was answered on 2026-08-30 —
a destination in the rail next to `media`, covering what people typed and the
names of files (SPEC §4.12). **Landing on a hit changed how the client holds
history** (T-1203, [`docs/tasks/m10.md`](docs/tasks/m10.md)): a message six
months back is thousands of pages behind the newest, so the messages endpoint
grew `around=<id>` and a room can now be *behind its own newest message*. While
it is, live message frames for that room are dropped rather than folded into
history they do not join onto — an invisible gap is the one thing the message
store must never produce. The decision that blocked mobile, whether push
through Apple and Google was acceptable at all, was answered on 2026-10-02: it
wasn't, so the phone app started with no push. Matt reversed that on 2026-11-11
(#830): a notification goes through Apple or Google encrypted so they can't read
it, through one relay Linger runs (SPEC §4.15, `docs/decisions.md`).

**The activity-detection spike came before M0** and did its job. One evening,
Kubuntu/Plasma 6 Wayland and Windows, a throwaway binary that printed the
foreground app every second. It was retired on 2026-08-19 having answered the
question it was for. The feature it was a spike for was cut on 2026-08-28
(`docs/decisions.md`); the spike was still worth the evening, because finding
out early what a thing costs is how you get to decide whether to build it.

**Entrance sounds moved to the end of the queue** (Matt, 2026-08-21), as T-901…T-903
(they were T-403, T-404, T-408), so M4's check no longer waited on them. **They are
cut** (Matt, 2026-11-28, `docs/decisions.md`): they were V1 item 4 (SPEC §6) and
were never built.

**Activity detection is cut** (Matt, 2026-08-28 — `docs/decisions.md`). Parked on
2026-08-23, deleted five days later: the crate, the registry, the wire field, and
tasks T-911…T-917. It was V1 item 8; §4.3 of the spec now says what replaced it,
which is a status somebody typed. Do not build it back — that is Matt's call, not
a maintenance decision.

**M4.5 was added on 2026-08-21**, after the client turned out to have no way to create
a room, invite anybody, or edit the server — every endpoint for all three has existed
since M1 with nobody calling it. It also carries the server list from §3 of the spec
(V1 item 17), which had never been given a task at all.

M7's install-and-update check cannot be skipped. Installer signing and macOS
notarization remain on the backburner under T-705; they are not prerequisites
for the agreed Linux and Windows release.
