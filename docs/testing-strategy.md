# Testing strategy

Keep fast, repeatable checks in CI. Use real packages for platform behavior,
and reserve human time for things automation cannot hear or reproduce. Catch
each kind of problem at the cheapest place that can catch it. Setting up the
tools is in [development.md](development.md#checks).

The short version: **run `scripts/check.sh` before you push.** It runs the
checks for what your branch changed, including the browser tests in
Chromium, and in WebKit where Docker works, when the client changed. It says
what CI adds on top.

## Where checks run

| Where | When | What | How long |
|---|---|---|---|
| Your machine | Before every push | `scripts/check.sh`: the checks for what the branch touched | Under a second for docs; about 3 minutes for a client change with WebKit, 1½ without, more when the branch edits browser tests (each runs ten times); a Rust change also rebuilds, which is slow in a fresh copy |
| A pull request | Every push | `ci.yml`: the same selection, plus S3 against MinIO, the relay and a real server update in Docker, the WebKit browser tests, and the browser tests the PR added or edited ten times in both engines; `package-check.yml` builds the desktop packages on Linux and Windows; `ios-simulator.yml` builds the iPhone app for the simulator on a Mac and drives it with Maestro, when the PR changes what it builds, drives or runs (the flows, the code only a phone builds, its workflow and scripts) or is a release's (it adds `docs/releases/<version>.md`) and isn't a draft (it starts when the PR is marked ready, #933), running only the start flows, which need no server, unless the PR changes the run's own flows, workflow or scripts or is a release's (#971); for the page and what both apps build, the nightly run does it. A PR saves no Rust build cache in `ci.yml`, `package-check.yml`, `ios-simulator.yml` or `share-window.yml`: only `main` does, so GitHub's 10 GB of caches holds `main`'s for every PR to start from (#971) | About 10 minutes; the packages 8 to 19; the iPhone about 20 for the start flows, 40 for every flow |
| A pull request that changes the iPhone app's Xcode project, the app's Rust that a phone builds, or the server (not Rust only the desktop app builds: "What a change sets off") | Every push; its jobs on a Mac only once it's out of draft, and when it's marked ready (#933) | `share-window.yml`: the iPhone's share extension and notification extension build for the iPhone Simulator on GitHub's Mac, the notification extension's tests open RFC 8291's example and what the server sends and read the keys as the app's Rust writes them (#889), the app's Rust builds for the iPhone (code only an iPhone compiles is built by nothing else on a pull request, #822), and the share window's sender (`ShareSender.swift`) runs on Linux against a real server (`scripts/share-sender-test.sh`, which needs Docker and runs the same locally) | About 10 minutes |
| A pull request that changes the screen code (`client/src/lib/screen/`), its test page (`client/tests/fixtures/screen-loop.*`) or the scripts that measure it; or by hand (`gh workflow run screen-windows.yml --ref <branch>`) | Every push | `screen-windows.yml`: a share of the whole screen on GitHub's Windows machine, while a busy picture plays, with the sharing window in front, covered and minimized, in Edge, since the app's own web view didn't open its debugging port there (`scripts/screen-windows.mjs` says why, #1028). It prints frames a second and the gaps between them in the run's summary, and fails only when a share can't start: the machine has no graphics card, so its numbers are read, not judged | About 5 minutes |
| A pull request that changes the shell's screen code (`client/src-tauri/src/screen_shell.rs`, `screen_shell/`, `screen_sound.rs`, `screen_sound/`, `held.rs`) or its packages (`client/src-tauri/Cargo.toml`, `Cargo.lock`), or the screen socket's shapes (`crates/linger-core/src/screen.rs`); or by hand (`gh workflow run screen-mac.yml --ref <branch>`) | Every push once it's out of draft, and when it's marked ready (#1069) | `screen-mac.yml`: the shell's clippy on GitHub's Mac, and its screen tests there (#1062): VideoToolbox encodes plain pictures into frames a watcher can start from, a picture is looked at for black, and, where macOS lets the test capture the runner's screen without asking anybody, it's captured, encoded and handed over as a share does; where it doesn't, that test says so and stops. macOS's own picker can't be pressed by a test: a person on a real Mac tries it | About 15 minutes |
| A pull request that changes the Mac app's own files (its config, entitlements and `Info.macos.plist`, `client/src-tauri/tauri.conf.json`, `packaging.rs`, `updates.rs`, `window.rs`, or the check itself); or by hand (`gh workflow run mac.yml --ref <branch>`) | Every push once it's out of draft, and when it's marked ready (#1069) | `mac.yml`'s `sandbox` job: the Mac app is built signed for testing and opened inside Apple's sandbox on GitHub's Mac (`scripts/mac-sandbox-check.sh`, #1053). It needs no secret | About 20 minutes |
| `main` | Every merge | `ci.yml` for what the merge changed. A run still waiting is cancelled when a newer merge lands, since the newer run covers it | As a PR |
| `main`, nightly | 08:23 UTC | `nightly.yml`: every CI check, the package checks, the Windows and macOS shell builds, the iPhone app in the simulator (every flow), the share window's and extensions' builds (`share-window.yml`, so `main` keeps their build caches, #971), every browser test three times with no retries, and whether a fix Linger pins has come out upstream. A failure opens an issue. Jobs GitHub never had a Mac for are tried again by `nightly-again.yml` ("When GitHub has no Mac", below) | About 40 minutes, and up to 6 hours when Macs are short |
| A release | A `v*` tag | `release.yml` and `image.yml` each run every CI check on the tagged commit first and build nothing unless it passes; then the signed packages, their audio, the Buddy list starting on Linux, the Windows shortcuts, and the server image | About 25 minutes |
| A branch, by hand | `gh workflow run desktop.yml --ref <branch>` | The shell on Windows and macOS, the iPhone's Rust, and the Android app, both a debug build and a release one: the release build shrinks the app's Kotlin, and `scripts/android-jni.mjs` checks it kept every name Rust and Kotlin cross by (#834). Run it on a branch that changes the Android project; the nightly run runs it too | About 45 minutes |
| A branch, by hand | `gh workflow run ios-simulator.yml --ref <branch> -f xcode=26.6` | The iPhone simulator check built with Xcode 26.6 and the iOS 26 SDK, on GitHub's macOS 26 image, instead of Xcode 27.1 on its `xcode-27` image: to tell whether a problem is Xcode 27's (#839). `ios.yml` takes the same choice for a TestFlight build, which App Store Connect takes until April 2027 | As the iPhone check |
| Real computers | Before a release, when an area changes | The [release checks](tasks/release-checks.md): several computers, real networks, audio devices, installs | By hand |

## Layers

| Check | What it proves | What it does not prove |
| --- | --- | --- |
| Rust/TypeScript tests | Logic, real HTTP/temp SQLite, forced gateway reconnect, palette contrast, generated types | Desktop rendering or physical audio |
| Chromium + WebKit browser tests | Real components with synthetic people, keyboard/pointer behavior and geometry | Installed WebView2/WebKitGTK behavior |
| Linux/Windows package checks | Installation, icons, recorded chimes, Windows shortcut upgrades, the list window starting and drawing at every interface size, a minimized or tray-hidden Windows window stopping its drawing and coming back drawn, nothing the shipped CSP refuses, a shared screen's VP8 and H.264 playing in the packaged app on Ubuntu's WebKit and on Arch's current one (`scripts/linux-arch-check.sh`), and the app refusing to play one, without crashing, where WebKit draws on the CPU (#729); on Windows, the shell's own tests of the computer's sound in a share: Windows' process loopback started and read for a second, where the runner has an audio engine, and the 20 ms packets it makes (#736) | Signed-in use, every distro, physical speakers, real-network voice, a real GPU, the computer's sound heard with somebody talking |
| The iPhone app in the simulator (`ios-simulator.yml`, `client/tests/ios/`) | The app as a phone builds it, both extensions inside, starts on an iPhone (the simulator) and shows the screen for joining a server; a `linger://` invite link reaches that screen's box with the app open and with it closed (#835); it refuses a plain http address, as installed apps do; it sets up a real server on the same Mac, reached over https and wss as a real one is; a room made on the server shows up live, opens with its message, and takes one typed on the phone, which the server then has; a photo shared from Photos through the share window, after Linger has been in the background past its 30-second grace, reaches the room with a message, on the server and in the app (#825); and quit and started again with a sign-in kept, it comes back signed in (#844). Then, left alone, the app uses next to no processor: its main loop once woke itself for good on the iPhone, a whole processor for as long as it was open, and no flow failed on it (#901). A picture of every screen is kept, and a recording of the share | A real phone's memory and its limits, the camera, the microphone and calls, sleep and waking, real networks, Apple's real signing and TestFlight's build (`ios.yml` checks what it can of that) |
| GPU check, before every release | The packaged app plays a shared screen on Arch's WebKit with a real computer's GPUs and their hardware decoders installed, and a chat's video shows its picture there, the page drawing on NVIDIA's own EGL too where the computer has it (`scripts/linux-arch-check.sh --gpu`, `docs/releasing.md` step 1, #730, #756) | GPUs that computer doesn't have, Windows' decoders, native Wayland (it runs X11 with GBM forced on, as Wayland has it) |
| Short two-person release check | Your installed clients, actual update path, listening and interaction | Exhaustive platform coverage |

The package audio harness injects a test-only bundle of the real sound player
into the installed app, signed in nowhere, and records what reaches a private
virtual speaker. Until 0.4.3 it also measured the previous client's layout in
the package; that part went with the previous client (#306). The Buddy list's
own start-up and layout in the package are `scripts/linux-next-check.mjs` and
`client/scripts/windows-next-check.mjs`. What a minimized or tray-hidden
window does on Windows is `client/scripts/windows-hidden-check.mjs` (#594,
`docs/windows-update-checks.md`), which drives the installed list window with
Win32 calls (`client/scripts/windows-window.ps1`) and reads its page over
WebView2's debugging port. Nobody building Linger has a Windows computer, so
Windows behavior is checked like this, on GitHub's Windows runners, not by
hand. None of these is a live-server test; a signed-in desktop check is
T-1820.

Run the existing `scripts/linux-audio-check.py` and Windows package scripts as
documented in [packaged audio checks](packaged-audio-checks.md). They require a
fresh isolated profile. Windows checks are restricted to disposable CI runners.
Release builds run these checks again against the signed updater artifacts.

## What a change sets off

`scripts/ci-scope.mjs` sorts the changed files, and both CI and `check.sh`
use it. It looks at the whole branch, not only its last commit, counts both
sides of a rename, and runs everything if Git can't compare revisions or a
path isn't one it knows. Nothing is skipped just because the latest commit
only changes documentation.

| You changed | `check.sh` runs | CI adds |
|---|---|---|
| Only docs: `docs/`, any `*.md` but the theme skill's, `LICENSE` | The rules lint and version check | Nothing |
| The theme skill, `agents/skills/linger-theme/`: the app's tests read it (#1119) | As the client | WebKit when `check.sh` couldn't run it (no packages) |
| The server, `crates/linger-server/` | fmt, clippy, the Rust tests, bindings drift | S3 against a real MinIO |
| The client, `client/` | Typecheck, unit tests, the browser tests in Chromium and (with Docker) WebKit, the production build's CSP check, and that the app icons are what the pinned Tauri CLI makes (`scripts/app-icons.mjs --check`, #836) | The packages on Linux and Windows, and WebKit when `check.sh` couldn't run it. The iPhone app in the simulator waits for the nightly run |
| Only browser tests, `client/tests/browser/` | As the client | WebKit when `check.sh` couldn't run it (no packages) |
| The shell, `client/src-tauri/`: a file both apps build (`lib.rs`, `Cargo.toml`, a module with no `cfg`) | Its clippy and tests, when the GUI libraries are installed, and the app icons check | The packages, and the iPhone's builds in `share-window.yml`. The iPhone app in the simulator waits for the nightly run, even for `lib.rs`'s phone-only parts (`phone_app`, its iOS blocks, a module's `cfg` line): run it by hand when a change there could stop the iPhone app |
| The shell: a file only the desktop app builds (a module behind `#[cfg(desktop)]`, a desktop window's capability file, `linux/`, `windows/`) | As the shell | The packages. Nothing for the iPhone |
| The shell: a file only the phone app builds (a module behind `#[cfg(any(mobile, test))]` or for iOS, `capabilities/phone.json`, `gen/apple/`), or built before this change (a phone module deleted or moved to the desktop) | As the shell | The iPhone app in the simulator. Not the packages |
| Only the iPhone flows, `client/tests/ios/`, `ios-simulator.yml`, or the scripts the simulator's run runs (`scripts/https-front.mjs`, `scripts/test-certs.sh`, `scripts/share-window-ready.mjs`, `scripts/app-at-rest.mjs`, `scripts/maestro-driver.mjs`) | The rules lint, the version check and those scripts' tests | The iPhone app in the simulator |
| A release's new notes, `docs/releases/<version>.md`: its release pull request | The rules lint and version check | The iPhone app in the simulator |
| `deploy/` | The Rust checks and the update script's test | S3, the voice relay and a real server update in Docker |
| The push relay, `push-relay/` | Its typecheck on the Workers runtime's types, and its tests against stand-ins for Apple and Google | Nothing more; it's deployed by hand |
| A check or tool that ships nothing, with its fixtures: in `scripts/`, the startup measurement (measured by hand, [performance.md](performance.md)), the questions before a pull request, the catch count, the review gate and others; and the gate's hook, `.claude/settings.json` (#917, #930). `classify()` in `scripts/ci-scope.mjs` is the list | Their own tests (below) | Nothing more, but the scripts the simulator's run runs start it (above) |
| Shared types (`crates/linger-core/`, `client/src/generated/`), CI, any other script, anything else | Everything | Everything but the iPhone app in the simulator, which waits for the nightly run |

A few scripts only the packages use (the audio and icon tools, the AppImage
downloads, the bundler's retry) start the packages' checks alone, locally and
in CI, rather than everything: `classify()` has them. How `check.sh` runs the
Rust tests (`scripts/rust-tests.mjs`) starts only the Rust checks.

**Only the checks a change can reach** (#914). Which app builds a file of
the shell is read from the code: the `cfg` on its module in `lib.rs`, the
`platforms` of a capability file, before the change and after it, so a file
moved from one app to the other runs both apps' checks. What says nothing,
or can't be read, is both apps'. The iPhone app in the simulator is
narrower (`simulator`): a pull request runs it only for what it builds,
drives or runs (the code only the phone app builds, the flows, its workflow
and the scripts that workflow runs) and for a release's new notes, and the
nightly run on main runs it whatever changed (#955). Run it by hand on any
branch with `gh workflow run ios-simulator.yml --ref <branch>`.

Every run, locally and in CI, also runs the rules lint (`scripts/lint-rules.sh`:
AI attribution, dropped vocabulary, file names only differing in case), the
version check, and the tests of these scripts themselves
(`node --test scripts/ci-scope.test.mjs`, `scripts/ci-gate.test.mjs`,
`scripts/changed-tests.test.mjs`, `scripts/updater-urls.test.mjs`,
`scripts/release-draft.test.mjs`, `scripts/csp-assets.test.mjs`,
`scripts/package-deps.test.mjs`, `scripts/playwright-image.test.mjs`,
`scripts/issue-label.test.mjs`, `scripts/action-pins.test.mjs`,
`scripts/workflow-downloads.test.mjs`, `scripts/linux-next-env.test.mjs`,
`scripts/doc-paths.test.mjs`, `scripts/overview-docs.test.mjs`,
`scripts/ios-app-group.test.mjs`, `scripts/https-front.test.mjs`,
`scripts/startup-time.test.mjs`, `scripts/pr-questions.test.mjs`,
`scripts/review-catches.test.mjs`, `scripts/review-gate.test.mjs`,
`scripts/tauri-versions.test.mjs`, `scripts/ios-flows.test.mjs`,
`scripts/ios-plist.test.mjs`, `scripts/upstream-fixes.test.mjs`,
`scripts/android-jni.test.mjs`, `scripts/android-manifest.test.mjs`,
`scripts/installed-packages.test.mjs`, `scripts/maestro-driver.test.mjs`,
`scripts/app-at-rest.test.mjs`, `scripts/browser-fakes.test.mjs`,
`scripts/agent-skills.test.mjs`, `scripts/rust-tests.test.mjs`,
`scripts/nightly-again.test.mjs`,
`client/scripts/webview2-wait.test.mjs`,
`python3 scripts/linux-audio-check.test.py`,
`scripts/android-signing-test.sh`, `scripts/tidy-branches-test.sh`,
`scripts/apt-mirrors-test.sh`, `scripts/apt-install-test.sh`,
`scripts/appimage-fetch-test.sh`, `scripts/bundle-retry-test.sh` (also in
the Windows package check, in Git Bash), and `scripts/actionlint-test.sh`).

**One required check.** GitHub requires only `all green` before a merge. It
waits for every other `ci.yml` job and passes when each passed or was skipped
because the change didn't touch it. Anything else fails it: a job that failed,
was cancelled, or never ran because GitHub had no machine for it, which
GitHub reports as `abandoned` (#445). A new job joins by being listed in its `needs`, and
`scripts/ci-gate.test.mjs` fails if one isn't. The package checks and the
iPhone simulator check run in their own workflows and don't block a merge;
the nightly run runs both, and every release the package checks.

**When GitHub has no Mac.** GitHub drops a job it finds no machine for after
15 to 25 minutes: the job says `cancelled`, has no steps, and carries the note
"The job was not acquired by Runner of type hosted". In the nightly run that
turned every night from 2026-12-21 to 12-31 red with nothing wrong in Linger,
33 of the 77 Mac jobs never having started. `nightly-again.yml` now tries
those jobs again (`scripts/nightly-again.mjs`): at once, then 20 minutes after
each try that still missed one, until they've all run, 6 hours have gone by
since the nightly run was made, or a newer one is there that wasn't cancelled
and did get going.
It never does when a job started and failed: a second try that passed would
hide it. A nightly run that's still red with no issue is one where Macs were
short all that time, or where a job outside `ci.yml` and the repeated browser
tests was cut off at its time limit, which `nightly.yml` can't tell apart: the log of its
`nightly, again` run names the job and says which. A pull request's Mac jobs aren't tried
again by themselves: `gh run rerun <run> --failed`.

**Every action is pinned.** Each action a workflow takes from another
repository is named by a full commit SHA with its version in a comment
(`actions/checkout@<sha> # v4.4.0`), never by a tag or a branch. Whoever owns
an action can move its tag to new code, and the release job runs actions next
to the updater's signing key (#491).
`scripts/action-pins.test.mjs` fails on one that isn't pinned. To move to a
newer version, look up the commit its tag points at
(`gh api repos/<owner>/<repo>/commits/<tag> --jq .sha`) and change the SHA and
the comment together. Dependabot does that once a month
(`.github/dependabot.yml`): one pull request moves every action that has a
release at least a week old, and it is merged like any other.
`dtolnay/rust-toolchain` has no version tags, so Dependabot leaves it alone:
move it by hand to a commit from its `master` branch, and pass
`toolchain: stable`. `tauri-apps/tauri-action` builds the release, and no
pull request runs it, so a major version of it is worth a practice draft
release before it's merged, as 1.0 got (#597). It adds to the draft
`release.yml`'s `draft` job made, by its id, and never makes a release or
writes `latest.json` itself: two builds finishing together each made a draft
(#828). `scripts/release-draft.test.mjs` fails if a workflow lets one, and
the `updater-json` job writes `latest.json` once from the builds' signatures
(`scripts/updater-urls.mjs`); both are tested in the rules job.

**Tauri's Rust and JavaScript sides move together.** The `tauri` crate,
`@tauri-apps/api` and `@tauri-apps/cli` are one release, and each plugin's
crate and package another; from different minor versions, the page can call
a command the shell doesn't have. `scripts/tauri-versions.mjs` reads both
lockfiles and fails on a mismatch, or on anything it can't read; `check.sh`
and the rules job run it (#835). The iPhone flows run only on a Mac, so
`scripts/ios-flows.test.mjs` checks here that each is in `config.yaml`'s
order, and that the run approves `linger://` for the app ahead, so iOS
doesn't hold a link behind its "Open in Linger?" question (#847); and
`scripts/ios-plist.test.mjs` that `Info.ios.plist`, which every iPhone
build merges in, declares the `linger://` scheme: the deep-link
plugin writes it only when its build script runs, and a cached build skips
that (#835). It also checks the scene life cycle is declared, run by tao's
delegate, since an iOS 27 build without it won't launch (#838). The Windows installer files (`main.wxs`, `installer-hooks.nsh`)
name the Tauri CLI whose templates they were checked against, and a test
fails until they're checked again after an upgrade. A crate Linger takes from its own copy while a fix waits upstream
(`[patch.crates-io]` in `client/src-tauri/Cargo.toml`, #836) names the pull
request it waits for, and the same script fails if `Cargo.lock` doesn't
build it from the pin: Cargo drops a pin that stops fitting with only a
warning. The nightly run's `upstream` job (`scripts/upstream-fixes.mjs`)
opens an issue once the fix is released, so the copy goes the day it can.

**A name Rust and the Android app's Kotlin cross by survives the release
build.** The release build shrinks the Kotlin and drops what only Rust uses:
0.5.4 shipped without the call bar's method (#834). Each such name is listed
in `scripts/android-jni.mjs` with a keep rule in `proguard-rules.pro`; its
test fails when a class Rust names, or an `external fun` in Linger's own
Kotlin, isn't, and `desktop.yml` runs it on a real release build.

`scripts/check.sh --all` runs everything whatever changed. So does a branch
with nothing to compare against. `scripts/check.sh <base>` compares against
something other than `origin/main`, such as `upstream/main` in a fork.
Superseded PR runs are cancelled.

## Which test to write

Test at the lowest level that can prove the rule. A unit test runs in
milliseconds and never fails at random; a browser test takes seconds and
depends on timing.

| What you're proving | Where the test goes |
|---|---|
| A rule in the client's logic: ordering, parsing, what the store keeps | A unit test beside the code (`client/src/lib/*.test.ts`, `client/src/next/**/*.test.ts`), run by Vitest |
| A rule the server keeps: limits, who may do what, what an endpoint returns | An integration test in `crates/linger-server/tests/`, driving real HTTP against a temporary SQLite file |
| What the push relay asks of Apple and Google, and answers a phone or a server | A test in `push-relay/test/`, calling the Worker's handler with stand-ins for Apple and Google |
| What a screen looks like, or how it answers the keyboard and mouse | A browser test in `client/tests/browser/`, on a fixture page with the desktop shell and servers faked. The design system's rules (`docs/design/system.md`) are measured there |
| A screen together with what the server keeps: places, deletes, pins, what an older app is sent | A browser test on the real list window against a real `linger-server` (`client/tests/browser/real-server.ts`, `client/tests/fixtures/next-real.tsx`, #990). Each worker starts its own server from `target/debug`, so these run where `cargo build -p linger-server` has been run, and skip, saying why, where it hasn't (CI's browser jobs) |
| Gateway resume, sequence numbers, reconnects | A test that really drops the connection, not a mock (`AGENTS.md`) |
| The installed app: what it's allowed to load, its packages, native audio, shortcuts | The package checks: `scripts/csp-assets.mjs`, `scripts/linux-next-check.mjs`, `scripts/linux-audio-check.py`, `scripts/windows-*.ps1` |
| Several computers, real networks, audio devices, operating-system versions | The [release checks](tasks/release-checks.md). No automated test covers these |

## Fixes need regression evidence

For each bug, link the issue and PR and add a check for the reported behavior.
Where practical, run it against the old behavior first and record that it
fails. Assert the result a person needs, not just a class name or implementation
detail. Shared CSS fixes must cover both rendering engines and both desktop
platforms, including short windows, long names and the supported interface sizes.
Test the combined release candidate: separately green PRs can disagree.

**A setting that covers a whole process reaches everything that runs in it.**
0.5.3 ranked the hardware decoders out of WebKit's page process to fix
watching a shared screen on Linux (#730), and checked that a shared screen
played. The same ranks reached every video in a conversation, which went solid
green on NVIDIA (#756), and nothing checked a chat video. So a change to what
the Linux app's startup hands WebKit or GStreamer (`linux_startup.rs`:
decoder ranks, WebKit's media and drawing switches) is checked against every
media feature there, and the pull request says how. A check that can't fail where the bug was
proves nothing: the GPU check only showed #756's green once the container had
`/dev/udmabuf`, so run a new check against the release that had the bug first.

| Feature | Checked by |
|---|---|
| A video in a conversation (H.264 MP4, WebKit's player) | `linux-next-check.mjs`, every run: its picture read back; the GPU check on NVIDIA's EGL, with `/dev/udmabuf` |
| A voice message (Opus in WebM) and a sound file (MP3) in a conversation | `linux-next-check.mjs`, every run: each plays, its time moving on |
| A shared screen (VP8, H.264, WebCodecs) | `linux-next-check.mjs` with `--webkit-gpu`; the GPU check |
| Linger's own sounds | `scripts/linux-audio-check.py` |
| Voice's microphone and speakers through a Linux sound server (the lists, how long a sound takes, the connections it opens, the default moved and the server restarted under open streams) | `scripts/linux-voice-check.sh`, in CI's shell job, on a private PulseAudio (#905) |

A new rule gets the same: a test that proves it, named in the pull request
(the template asks). Most bugs that reached people after 0.4.0 were rules
nobody had tested yet, such as an invite for Anyone running out (#246), DMs out
of order (#248), line breaks dropped (#289), and video seeking (#222). Each
was cheap to test, and the tests only came after.

## What reviews have taught

Every real catch a reviewer makes is a gap in these checks, so each one comes
with a change that would have caught it first (`docs/handbook.md`). The catches and
what they changed are in [review-catches.md](review-catches.md); these are the
rules that came out of them. The kinds of mistake no check can find yet are
asked of every pull request before it opens, as questions
([pr-questions.md](pr-questions.md)).

- **Anything that talks over a network is tested through the ways a network
  fails:** a refused connection, one dropped before any bytes, one cut off
  half way, an error status (a 503), one that never answers, and an answer
  that isn't what was asked for. Each with a stand-in server on this machine,
  as `scripts/appimage-fetch-test.sh` does. Its first version tested a drop
  before any bytes, not half way through (#758).
- **A check that reads code or commands** (a lint, a parser, a rule about
  which files a change touches) **starts from a table of tricky inputs**:
  quoted and unquoted, with and without spaces, several commands on a line,
  a command continued over lines, and every way to write what it looks for:
  every form the language has, not only the ones in use today (Markdown
  links come plain, in angle brackets, as references and as HTML; #771),
  and every way the code it reads is reached: a path written through a
  variable, code called from code it calls, however deep, and an option
  implied by another (gh sends POST once given a field; #831).
  `scripts/workflow-downloads.test.mjs` took three rounds of review to get
  there (#763). And it **fails on an input it can't read**, naming it,
  rather than passing over it: a form nobody listed then shows up as a
  failure, not as a quiet pass (#807). Where a line starts is a form too:
  Markdown starts a list up to three spaces in, and a reader that took an
  indented item for a point under the one above skipped it (#833). So
  every line it reads is something it knows or a failure, with no path that
  passes one over.
- **State worked out from a room's history, or kept beside it, is tested with
  the history in every shape the app holds it:** older history only, the
  newest not loaded, trimmed, paged back in, replaced by a window around a
  message. The app never holds a whole conversation (#173), and two catches
  came from assuming it does (#751, #759; #766 for the store).
- **A check that proves the app does something starts where it isn't
  already done.** An environment, a file or a setting the check inherits can
  pass for what it's there to prove (#757; #765 for the packaged-app check).
- **A test of code that waits on a queue uses the real queue,** at its real
  size, with a reader draining it and more arriving while it's full. A queue
  the test made too big to fill passes code that misbehaves once it's full.
  The size is a constant the code and the test share, never the test's own
  number (`SOCKET_QUEUE_FRAMES`, #809).
- **A step that only runs on another machine** (a Mac, a release, a phone)
  **keeps its logic in a script a test runs here,** on that machine's real
  output. A line of shell in `ios.yml` read a signature wrong and would have
  stopped every iPhone build; nothing could run it before a build did (#812,
  `scripts/ios-app-group.mjs`).
- **Test what a script does, not what its source says.** A test that looks
  for a line in the source passes a change that keeps the line and defeats
  it. Run the script, with stand-ins on `PATH` for what it calls, and check
  what came out, as `scripts/linux-next-env.test.mjs` does with `xvfb-run`
  (#768). A test that reads files on purpose (a lint over the workflows, two
  lists kept equal) is the exception, and says so.
- **A card or popover that opens from one of several things** (a person's
  chip, a row) **is tested going straight from one to the next** while it's
  open: the second must be that one's own, with the keyboard and nothing
  left from the first. Every test that opened one card and closed it missed
  that the voice bar's card kept the last one's refusal (#774).
- **A card or popover is tested at its limits:** words taller than the
  window, the window resized while it's open, its opener pressed again, and
  what it shows changing under it. A topic's card failed all four, and a late
  font cutting words that fitted, the first time it was reviewed (#796).
- **A value shared between windows is tested changing in another window
  while it's showing**, after a change made here and before the owner's
  answer to it: a card that held its own level until it closed showed none
  of the changes made in the voice bar (#774).
- **A check that guards an action is made again right before the action**
  when anything slow sits between them (a network request, a download, a
  password prompt), and **tested with the state changing in between**: the
  list checked voice before asking the shell to update, the shell then
  fetched and downloaded for a minute, and a call joined in that minute was
  restarted (#794). The same for a date or a version approved earlier: an
  install with nobody pressing anything reads the feed again. And an answer
  that can come back after what it depends on has changed is tested arriving
  before the change and after it (#794).
- **A release job is safe to run again** after the release is published:
  re-running one once undated a published release's feed (#794).
- **What another window asks the list to do is tested failing**, from the
  list's side, and the asking window shows it: Settings' Restart now stayed
  pressed, saying Linger would restart, after the list's install failed
  (#794).
- **A phone screen is tried held sideways**, short and wide, as well as
  upright. Whatever rises from the bottom does so in the kit's `Sheet`,
  which is never taller than the screen; its own test covers every kind
  (`kit.spec.ts`, #776). One built outside it ran off a phone held
  sideways (#774).
- **Scripts that look for system files look where every distro keeps them:**
  `/usr/lib` (Arch), `/usr/lib64` (Fedora), `/usr/lib/x86_64-linux-gnu`
  (Debian, Ubuntu). And never bind-mount a path that might be missing: Docker
  makes an empty directory in its place (#757).
- **A fallback covers only the case it's for.** `a | b || echo none` also
  hides `a` failing. Run what has to work on its own line, and treat only
  the exit status that means "nothing found" (`grep`'s 1) as none. Then run
  the step once with each part failing, with stand-ins on `PATH`. The iPhone
  build's report of Apple's listed calls read a failed `nm` as none of
  them (#781).
- **Anything a person can stop or overtake while it waits** (reading files,
  a pick, an upload) **is tested interrupted:** turned down partway,
  overtaken by something newer, and partly failed. After each wait the code
  checks it's still wanted. Sharing to Linger was tested only going through,
  and a share turned down while it read was sent anyway (#792). Partway
  means while the wait is running, after its timer or request has started,
  not in the callback that announces it: a stop there tests only the check
  before the wait (#802).
- **What the phone app writes outside its temporary and cache folders is
  kept out of backups** (SPEC §4.15): marked on the iPhone, where an App
  Group's folder is backed up by default (#792).

## A test that fails at random

Don't re-run it and forget it. Sometimes the test is at fault: it waits a
fixed time, or measures a frame that a busy machine draws late. Sometimes the
app is: #266 looked like a flaky test and was a real race in how history
loads, and #716, failing once in a nightly run, was a busy computer throwing
the reader a page up when older history went in. That is why there are no blanket retries ([L-31](design/lessons.md)):
a retry that passes hides both.

One check plays again, once, for one proven cause. When the packaged audio
check's recording is the right sound with pieces missing or held up, the runner stopped
for longer than the audio buffers hold, and the check plays its set again on a
fresh app (#384). A click, a changed level or anything else fails at once, so
does losing audio twice, and the first recording is kept
([packaged audio checks](packaged-audio-checks.md#lost-audio-on-a-paused-runner-384-2026-10-02)).

1. Re-run the failed job once, to be sure it is random and not your change.
   A failure in GitHub's machinery (a runner, the simulator, a download)
   stops here: no issue and no investigation (#933).
2. Write it under *Found along the way* in the pull request: the test's
   name, the run and the error. It gets an issue when it fails a second
   time (the nightly run opens its own).
3. Make it fail on purpose before changing anything, by squeezing it: the
   tests, the page server and the browser on two CPUs, several copies at once.
   `taskset -c 0,1 pnpm exec playwright test <file> -g <name>
   --repeat-each=8 --workers=4` in Chromium;
   `LINGER_WEBKIT_CPUS=0,1 taskset -c 0,1 scripts/webkit.sh <file> -g <name>
   --repeat-each=8 --workers=4` in WebKit, whose browser is in a container
   `taskset` can't reach. A fix that turns 8 failures in 8 into 8 passes is
   proof; a pass on an idle machine isn't.
4. Fix whichever is wrong. A fixture fakes a browser method on its
   prototype (`MediaDevices.prototype`), never on `navigator.mediaDevices`,
   which WebKit may make afresh, taking the fake with it: the real picker
   answered a test of a failed one (#843; `scripts/browser-fakes.test.mjs`
   checks). Fixtures deliver events explicitly and in order;
   a test waits for the thing itself, never for a fixed time, and by the
   clock, never by counting tries: a try that fails at once makes a count a
   far shorter wait than it looks. The Windows checks gave WebView2 60 tries
   a quarter of a second apart, 15 seconds, and a busy runner's took longer
   (#813); they wait with `client/scripts/webview2-wait.mjs` now. A test that
   takes over 15 seconds on CI (half the usual limit) is one busy runner away
   from failing: split it, or mark it `test.slow()` if it is long by design
   (#328).
5. If it can't be fixed that day and it is failing other people's pull
   requests, mark it `test.fixme` with the issue number, so it stops blocking
   them. The issue stays open until the test is back.

Two things catch these before they bite:

- **A browser test a branch adds or edits runs ten times before it lands**
  (L-31). `scripts/changed-tests.mjs` finds the tests from the lines the
  branch changed: an edit inside a test picks that test and the next one; an
  edit above every test in a file (imports, helpers) picks the whole file.
  `check.sh` runs them ten times in Chromium; CI's `new tests, repeated` jobs
  in both engines, with fewer repeats (never under two) when a PR touches many
  tests, to stay near 300 runs per engine.
- **Every night, every browser test runs three times** with no retries
  (`nightly.yml`). A test that fails there opens the nightly issue. When
  the failure was GitHub's machinery, that issue is closed with one line
  saying so, not investigated (#933).

## Waiting in a browser test

Most of the random failures so far were a test acting a moment too soon. The
rules that came out of them:

- **Wait until it holds still before you click it or measure it.** Before a
  click, Playwright waits until the target is where it was one animation
  frame ago. In Linger that isn't enough: a conversation keeps moving after it
  first appears (a link card loads above and pushes the messages down, the log
  scrolls a new message into place), and so does a window making room for a
  side pane. A click aimed at where a name was lands beside it (#331, #361).
  `still(locator)` in `tests/browser/still.ts` waits until the thing's box is
  the same on two looks 100 ms apart. Call it before clicking anything in a
  conversation and before any `boundingBox()` whose numbers you compare.
- **Measure against the thing's own container, not the screen.** A position
  on the page moves whenever anything above it does; a video's place in its
  own row doesn't (#357).
- **Wait for the fixture to say it's ready.** The fixtures write what the page
  asked of the fake shell and servers into `document.body.dataset.did`, in
  order: a `ready` for each connection (React's development mode opens two,
  #355), and `answered:<event>` once the fake shell has handled a request.
  Wait for the line, then act. The list and side specs' `settled(page)` waits
  until every connection has had its `ready`.
- **A clock you mean to stop needs `pauseAt`.** `page.clock.install()` on its
  own swaps in a fake clock that still runs at real speed, so a timer the
  test means to hold back fires anyway, at a random moment (#367). Install
  it, open the page, `pauseAt` a time well ahead (opening can take a second
  of that clock), then move it on with `runFor` or `fastForward`.
- **A blank page with `net::ERR_NETWORK_CHANGED` in the trace is your machine,
  not the test.** Chromium drops every request in flight when a network
  interface comes or goes, and Docker adds one each time it starts a container
  on its own network (a VPN or Wi-Fi change does the same). Don't start
  containers while the Chromium tests run. `check.sh`'s own containers add
  nothing: actionlint runs with no network, and `webkit.sh`'s container shares
  the machine's. Until #528, actionlint ran on Docker's network, so every
  `check.sh` that started blanked pages in any other `check.sh` already
  running its browser tests: 4 of 96 sign-in tests failed beside one
  container a second, and none beside the same container with no network.
  The relay and server-image checks (`coturn-test.sh`,
  `image-start-test.sh`) need a network, so don't run them beside a browser
  run.

## Browser tests

- **Check what the person sees, at the speed a real server answers.** A
  sent message once landed below the bottom of the conversation, only its
  name showing, and every test passed: the test page's server answered in
  20 ms, and the tests looked for the message's words, not for them on
  screen (#750). Something that appears or changes in a conversation gets
  checked on screen (`toBeInViewport`, or its box against the
  conversation's), and the chat window's test page can answer as slowly as
  a real server: `?netms=N` for every request, `?sendms=N` more for a send.
  `next-newest-lands.spec.ts` does each thing that adds or changes the
  newest row while you're at the bottom (a message, long or short, a reply,
  three together between two frames, a photo with and without its size, a link card, an edit, a
  reaction, a poll, a join or share line) at 250 ms, and checks the row is
  on screen whole and read. A change to a row that's already there waits
  until the conversation is still first: changed while it was still being
  followed down, the follow carried it to the end and hid the slip (#760).
- The same tests run in Chromium, the engine of WebView2 on Windows, and in
  WebKit, the engine under WebKitGTK on Linux. WebKit is slower and finds
  timing problems Chromium doesn't.
- Locally, `check.sh` runs Chromium. Once, run
  `cd client && pnpm exec playwright install chromium`, or set
  `LINGER_CHROMIUM_PATH` to a Chromium you already have.
- On Linux, Playwright's WebKit only starts on Debian and Ubuntu, so
  **`scripts/webkit.sh`** runs it in Playwright's own Ubuntu image with
  Docker, on any Linux (#325). Only the browser is in the container; the tests
  and pages stay on your machine, and the container shares its network.
  `check.sh` runs it whenever Docker works, and says so when it doesn't. On
  macOS and Windows, Playwright's WebKit runs natively. Any arguments go to Playwright:
  `scripts/webkit.sh tests/browser/next-media.spec.ts --repeat-each=10`.
  The whole WebKit suite takes about 2 minutes this way, against about 8 on
  CI. The image is about 3.5 GB and downloads on first use.
- **WebKit gets 60 seconds a test, not 30, on CI and locally.** On CI a
  freshly started WebKit once took 25.5 seconds to open its first tab, before
  the test had done anything (#335); every other tab opens in well under a
  second. Locally, `webkit.sh` runs every worker's WebKit in one container,
  about 2.7 times slower than CI: a glow test that takes 9 seconds on CI took
  25 there, and ran out of 30 when the machine was busy (#368). The
  15-second rule above still applies, measured on CI.
- The tests run on UTC, as CI does (`webkit.sh` sets it; the container is on
  UTC). A test that works out a date in the machine's own time zone will
  expect the wrong day somewhere.
- **CI runs the browser tests inside Playwright's own image**
  (`mcr.microsoft.com/playwright`), which has both browsers and every library
  they need. Installing those from Ubuntu's mirror each run took the whole
  20-minute limit on slow days and cancelled jobs before a test ran. The
  image's version has to be the client's `@playwright/test` version;
  `scripts/playwright-image.test.mjs` checks it, so bump both together. It
  also checks those jobs say `shell: bash`: in a container GitHub runs steps
  with `sh` unless told otherwise, and their steps are bash.
  GitHub downloads the image before the job's first step, with no time limit
  and no second try, and the job's limit counts it. It usually takes about
  25 s, but Microsoft's registry can crawl: on 2026-12-14 it took from 2
  minutes to over 20 in 14 of 260 jobs (two were still downloading when cut
  off), and six were cancelled at the job's 20-minute limit, two of them in
  the middle of their tests (#1069). So each job's test step has a limit of
  its own, just over Playwright's (so Playwright stops first and names the
  tests still running), and the job has at least 20 minutes more: a slow
  download makes the job late instead of cancelling it. One slower than any
  seen so far still would.
  The same test checks every job in the image is set up that way. The
  download can't be tried again from inside the job, and the tests are never
  tried again (L-31). Keeping a copy of the image on ghcr.io, or pulling it in
  a step of its own that tries again, were weighed and left: in the three
  weeks before, a slow download came twice and never cancelled a job.
- **The jobs that install Ubuntu packages** (ffmpeg for the server's tests,
  WebKitGTK for the shell, the Linux build tools for the packages and the
  release) install them through `.github/actions/apt-install`. GitHub's
  runners try Azure's Ubuntu mirror first and only move on when it fails, and
  on 2026-10-26 it crawled at a few KB/s instead of failing, three times that
  day (#717). So:
  - **The packages are kept between runs** in GitHub's cache, under the job's
    name and the Ubuntu release, and a later run installs from there without
    asking a mirror for them. A new copy is kept only when the packages
    changed. Main's copies are the ones a pull request and a release start
    from: the release's Linux build shares the package check's (`packages`),
    which the nightly run keeps on main.
  - **`scripts/apt-mirrors.sh` times each mirror first**, its index and one
    package it names, and puts any slower than 100 KB/s behind the first that
    isn't, for that job only. That night the index came at 57 MB/s and the
    packages at a few KB/s.
  - **`scripts/apt-install.sh` gives every fetch a time limit**: four minutes
    for the lists, eight for the packages. One that runs out of time sends the
    mirror it used to the back and is tried once more, from the next. Packages
    are fetched first and installed after, so the limit never stops an
    install half way.
  A healthy first mirror and a kept copy change nothing; the run's log says
  which mirror was used and whether the copy was.
- **The AppImage's download**, FFmpeg's source from ffmpeg.org, goes through
  `scripts/appimage-fetch.sh`. One slow moment at ffmpeg.org failed a package
  build on 2026-10-29: curl waited 133 s to connect and nothing tried again
  (#753). Each try now has 30 s to connect and five minutes to finish, and a
  failed one is tried again five times, the log saying so. The file is pinned
  by checksum and kept in GitHub's cache, so most runs don't ask ffmpeg.org,
  and a kept copy is checked against its checksum before it's used.
  `scripts/appimage-fetch-test.sh` has a stand-in server drop, turn away (503)
  or never answer the first request, and checks the file still arrives.
  linuxdeploy, which it fetched too until Tauri 2.12, is now one of the
  bundler's tools (next).
- **The bundler's tools**, on Windows WiX, NSIS and `nsis_tauri_utils.dll`, on
  Linux linuxdeploy, its AppImage plugin, AppRun and the asset GStreamer
  plugin (`libgsttauriasset`) the deb, rpm and AppImage carry, come from
  GitHub releases when Tauri's bundler doesn't have them, and it tries each
  once: one 504 threw away a Windows package build on 2026-11-17 (UTC, #916).
  The package check keeps their folder (`~/AppData/Local/tauri`,
  `~/.cache/tauri` on Linux) in GitHub's cache, keyed on the Tauri CLI's
  version, so most runs fetch nothing (after a new CLI, a pull request's run
  fetches them until main's nightly run keeps them for all, since a pull
  request's cache is its own), and builds through `scripts/bundle-retry.sh`,
  which runs the build once more when the bundler's last step before it failed
  was `Downloading` and the failure is the network's (a server's 5xx, 408 or
  429, a timeout, a connection dropped), and on Linux the AppImage bundler's
  downloads too. Anything else, a 404, a broken file or a disk error among
  them, fails at once: no blanket retries (L-31). Another try is all of `tauri
  build`, mostly cached by then. `scripts/bundle-retry-test.sh` has a stand-in
  build fail on a download, coloured and plain and with other lines after it,
  and fail every other way, and checks which are tried again. It retries the
  build rather than fetching the tools itself: their folder's layout and
  checks are the bundler's own, and change between Tauri versions. The release
  workflow uses neither. It builds through tauri-action, and that build holds
  the updater's signing key, while any run on main can write main's cache,
  unchecked, under any key: so it downloads the tools itself, each once, and a
  `bundle` job that loses a download is run again by hand
  (`docs/releasing.md`). `scripts/bundle-retry-test.sh` fails if `release.yml`
  restores them. That guards the bundler's tools only: the release's Rust
  build and apt packages do come from main's cache, an older question left
  open in #1026.
- **actionlint's image** comes from Docker Hub, through
  `scripts/actionlint.sh`, the one place CI and `check.sh` run it and name its
  version. A 502 from Docker Hub failed a pull request's `rules` job on
  2026-11-04 before actionlint started, with nothing wrong in the pull request
  (#874). A failed download is now tried again five times, each try with 90 s
  to finish, the log saying so. Only the download: actionlint runs once, and
  what it finds fails at once. Ctrl-C stops it, rather than counting as a
  failed try. `scripts/actionlint-test.sh` has a stand-in `docker` fail or
  never answer, and checks all three. The image rather than
  actionlint's release binary, because the image brings its own shellcheck.
- **Every download in a workflow is tried again when it fails** (#761):
  `scripts/workflow-downloads.test.mjs`, in the rules job and `check.sh`,
  fails any `curl` in a workflow or one of the repository's own actions that
  keeps what it fetched (to a file, or piped on) without `--retry` and
  `--retry-all-errors`, naming the file and line. A `curl` that throws the
  answer away (`-o /dev/null`) is a check, retried by the loop it sits in;
  `wget` isn't used. The AppImage's FFmpeg source goes through
  `scripts/appimage-fetch.sh` (above), which retries the same way. It refuses
  a Docker command in a workflow too: Docker fetches what isn't here with
  nothing to try again, so it goes in a script that does, as
  `scripts/actionlint.sh` does. It reads workflows, not the scripts they call:
  the relay and server-update checks (`coturn-test.sh`, `update-docker-test.sh`)
  still fetch their images once, but only run when a change reaches them, not
  on every pull request as the `rules` job does.
- The page server runs on port 1421. `LINGER_TEST_PORT=1431` (any free port)
  moves it, so a second copy of the repository, such as a git worktree, can
  run its browser tests while the first runs its own.
- When a browser test fails in CI, look at its screenshot and trace before
  changing code. They are kept for seven days in the run's
  `browser-failures…` artifacts; `pnpm exec playwright show-trace` opens a
  trace.

## Release and human checks

Merge only after the combined candidate is green. Bump all four version files
and both Rust lockfiles together. Tag once, wait for signed packages and the
server image, inspect the draft and updater manifest, then publish. Never move a
published version tag to fix a failed release; use the next patch version.

Use [the 0.5.8 checklist](releases/0.5.8.md#checks-on-installed-clients) for this release. Record OS,
package type, previous/new version, interface size and reproduction steps when
reporting a failure. Do not capture private conversations in evidence.

**Updating from the release before** is checked by hand in the day after
publishing, before any copy installs it on its own ([releasing.md](releasing.md),
step 4): on a computer where the setup.exe installed the previous version,
and one with its AppImage, press Restart now and check the new version
starts. If it doesn't, mark the release a pre-release before the day is out,
and no copy sees it. It can't be checked sooner: an installed copy reads
only the published release's `latest.json`, so it never sees a draft, and
it takes only an update signed with the release key, which only `main` and
`v*` tags can use (#652). The Arch package comes from its own job once the
release is published, so it's checked after that has run.
`windows-update-check.ps1` installs over an old version with the installer,
a different path from the updater. Nothing in CI updates a real copy from
inside the app. On Linux it was done by hand for #1097: two versions signed
with a throwaway key, a feed on this machine, and the older one updating
itself on a virtual display in a container. That's how Fedora 45 refusing
every `.rpm` was found. It matters most when Tauri's updater
changes, as it does in 2.12 (#788): if updating from the version before
fails, everybody stays on it.

The real-world checks in [release-checks.md](tasks/release-checks.md) are
closed only by people using the published app on real computers and networks.
Passing these automated checks does not close them.
