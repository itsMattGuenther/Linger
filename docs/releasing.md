# Cutting a release

How a Linger release is built, checked and published. The everyday
development commands are in the [README](../README.md)'s Development section
and in [development.md](development.md).

`.github/workflows/release.yml` builds the installers, and only a tag fires it —
that job uses the signing key, so it has no business running on an ordinary push.

## Once: the update signing key

**Before the first release ever ships**, generate the update signing key:

```bash
scripts/updater-key.sh
```

It writes the public half into `client/src-tauri/tauri.conf.json` (commit that)
and prints what to do with the private half — back it up offline, then add it and
its password as secrets of the `release` environment:

```bash
gh secret set TAURI_SIGNING_PRIVATE_KEY --env release < ~/.local/share/linger/updater.key
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD --env release   # prompts; paste the password
```

**Every signing key is a secret of the `release` environment, never of the
repository** (#652): the update key and its password, the Android key and its
password, and the Arch packages key. A repository secret can be read by a
workflow run from any branch, and a branch can carry its own copy of a
workflow. The environment (Settings → Environments → `release`) may only be
used from a `v*` tag or from `main`, and only the jobs that sign name it:
`preflight`, `bundle` and `android` in `release.yml`, `bundle` in `play.yml`,
`iphone` in `ios.yml`, and `publish` in `arch-repo.yml`. A new signing key, such as a Windows certificate, goes there
too, and so does `environment: release` on the job that uses it.

**Losing that key means you can never ship an update to an installed copy
again**, short of reinstalling every machine by hand. It is generated once and
never regenerated. To check the secrets without releasing anything, run the
`release` workflow from the Actions tab: it signs a throwaway file and checks
the key id against the committed public key, then stops. "Present" is not
"correct" — a key that signs fine but is not the mate of the committed one
produces a green release that no installed copy will accept.

## Per release

**1. The release pull request.** On a `docs/<version>-release` branch:

- Bump the version in all four files (`client/package.json`,
  `client/src-tauri/Cargo.toml`, `client/src-tauri/tauri.conf.json` and the
  root `Cargo.toml`) and refresh both Rust lockfiles
  (`cargo update -w` at the root and in `client/src-tauri`).
  `scripts/version-check.sh v<version>` must pass. The bump may already be on
  `main`: for 0.5.5 it went in early (Matt, 2026-11-24), so the TestFlight
  and Play test builds friends tried were labelled with the version that
  ships, and the TestFlight build they passed is the one submitted to the
  App Store. Then this step only runs the check. A copy built from `main`
  meanwhile (a dev build, a pull request's package) calls itself the new
  version, so the release isn't offered to it as an update.
- **Once the App Store has approved the version, and the tag exists**, bump
  `main` to the next one: App Store Connect takes no more TestFlight builds
  for a version it has approved, so `ios.yml` from `main` fails until it
  moves on. Never before the tag, or the tag's commit says the next version
  and `scripts/version-check.sh` stops the release.
- **Google Play takes each version code once.** A Play test build uploaded
  before the tag (built here, `--config '{"bundle":{"android":{"versionCode":N}}}'`)
  uses up a code, and `play.yml` always builds the code Tauri works out from
  the version. So when a test build took it, build the release's bundle here
  from the tag the same way, with the next unused code, and upload it in Play
  Console by hand (0.5.5 went as 5006, since a test build had 5005).
- Write `docs/releases/<version>.md`: what changed for people, with issue
  numbers; how to install or update; whether hosts need to update the server
  (check `git diff --stat v<previous> -- crates deploy`); and the checklist for
  installed clients. Hosts update with `./update.sh` (#312), so the notes'
  host section says that, plus only what's unusual about this release: a new
  setting, a change to `compose.yaml`, or a database change worth a backup
  somewhere else first.
- **Thank every contributor whose change is in it** (Matt, 2026-10-29), by
  their GitHub `@handle` only, never a name, with what they did in a few plain
  words: "Thanks to
  @Gleasonmt for getting the iPhone app ready for Apple's iOS 15 rule (#743)."
  Always, however small the change, in its own "Thanks" section at the end.
  Who: the authors of the release's commits that aren't Matt or a bot
  (`git log v<previous>..HEAD --format='%an <%ae>' | sort -u`), each matched to
  the pull request it came from for their handle. Naming them in a GitHub
  release tells them it shipped. The first time somebody is thanked, add them
  to the README's Thanks too, after the people already there: their handle,
  linked to their merged pull requests
  (`pulls?q=is%3Apr+is%3Amerged+author%3A<handle>`), and nothing more. What
  they did belongs in each release's notes; listed in the README it would only
  grow, and the link stays up to date by itself. Never by how much.
- Say whether anything stops working with an older app or server (PROTOCOL §9,
  "Which apps and servers work together"). Before 1.0, a release works with the release
  before it, both ways, wherever it can, and nothing older is promised: when a new
  feature needs the app and the server both updated, say so. From 1.0, a break may only
  leave behind versions outside the window (12 months or the two releases before,
  whichever reaches further back), and the release *before* it says it's coming. At
  1.0 itself, the window starts, covering no 0.x release, though 1.0 still works with
  the release before it: say so in its notes.
- **Raising `OLDEST_CLIENT`** (`crates/linger-core/src/lib.rs`, #793), the oldest
  app a server works with, which `GET /health` sends and every app compares with
  its own version. It's raised only when a change truly can't work with older
  apps, as voice before 0.4.1 couldn't (#306), never as a habit. **The notes of
  the release before announce it**: which apps will be left behind, and that
  they'll be asked to update. The release that raises it says so again, with a
  line in `docs/decisions.md`. It's never raised past the version the server is
  built as (`a_server_works_with_its_own_app` in linger-core checks), or the
  server would turn away its own release's app, and an app built from the same
  commit couldn't use it either: raise it in this release pull request, or in
  the breaking pull request only if that one bumps the version too. Only apps
  from the release that added the field (#793) on can read it; older ones never
  show the message.
- Write **the one line about what's in it** in
  `client/src/next/core/release-line.json`, with this version: `{ "version":
  "0.5.4", "line": "Screen sharing, and fixes for voice." }`. One short line,
  140 characters at most, said to people, not a changelog (#772). Installed
  copies show it beside "Linger 0.5.4 is out" (the release job puts it in
  `latest.json`'s notes), and the new version shows it once on its first start
  ("You're on Linger 0.5.4"). A line still naming the previous version is
  shown nowhere, and the release job warns.
- Point the README's release-notes line and `docs/testing-strategy.md` at the
  new notes, and move the lines `TASKS.md` collected for this release into
  its notes, leaving that list empty.
- **Run the GPU check** on a Linux computer with a graphics card, with Docker
  installed. CI's runners have no GPU, and 0.5.2 shipped with watching a
  screen broken wherever NVIDIA's or VA-API's hardware decoders were installed
  (#730). Take the `.deb` from the release pull request's `package-check-Linux`
  artifact, unpack it, and run the packaged app on Arch's WebKit with this
  computer's GPUs passed in:

  ```bash
  gh run download <run> -n package-check-Linux -D /tmp/rc
  mkdir /tmp/rc/deb && (cd /tmp/rc && ar x client/src-tauri/target/debug/bundle/deb/*.deb && tar -xf data.tar.* -C deb)
  scripts/linux-arch-check.sh --gpu /tmp/rc/deb/usr/bin/linger-client /tmp/rc/gpu-check
  ```

  It must print a `PASS` for "a shared screen plays", with the hardware
  decoders it found listed in `hardware-decoders.txt`, a `PASS` for "a video
  in a conversation shows its picture" in every run (#756), and a `PASS` for
  the `GDK_GL=disable` launch (#729). On a computer with NVIDIA's driver it
  runs a third time with the page drawing on NVIDIA's own EGL (`/out/nvidia`),
  where a chat's video went green, and that run must print "the page draws
  with libnvidia-eglcore". Every run must also print a `PASS` for "a voice
  message and a sound file in a conversation play". Run it on the NVIDIA computer, and
  if it says NVIDIA's libraries weren't found, the NVIDIA run didn't happen:
  say so. Nothing opens on the screen; it runs in a container on a virtual
  display. Say in the pull request which GPUs it ran with.

Merge it once CI is green and the GPU check passed.

**2. Tag the merge commit.**

```bash
git switch main && git pull
scripts/version-check.sh v0.3.6
git tag -a v0.3.6 -m "Linger 0.3.6" && git push origin v0.3.6
```

That first runs every CI check on the tagged commit, whatever it changed
(`ci.yml`, called from `release.yml`); nothing is built unless it passes. Then
it opens a **draft** release, once, in the `draft` job, and builds Linux and
Windows onto it by its id: signs the updater artifacts, checks the packaged
audio, that the Buddy list starts in the Linux packages, and the Windows
upgrade path. The builds never make a release themselves: releasing 0.5.4
they finished in the same second and each made its own draft (#828). Once
both are on the draft, the `updater-json` job writes `latest.json` from their
files and signatures, with links to the normal download addresses (GitHub
limits its API links to 60 an hour per address, #597), and checks the files
are named as before; it goes red if a platform's file or signature is
missing. If the `draft` job finds more than one release for the tag, it
stops and names them: keep the one with every file, delete the others, and
run it again. The same tag, after its own full CI run, publishes the server
image to `ghcr.io/itsmattguenther/linger` as `0.3.6`, `0.3` and `latest`, for
x86-64 only (ARM64 went after 0.4.4, `docs/decisions.md`). Nothing about the image is
signed and nothing auto-updates; a host chooses when to `docker compose pull`.
A pre-release tag (`v0.4.11-1`, a practice run of the release build) publishes
no image, so it can't move `latest` (#597).

**3. Check the draft.** All ten files are there (the `.exe`, `.msi`, AppImage,
`.deb` and `.rpm`, each with its `.sig`), plus
`Linger_<version>_android-arm64.apk`, and `latest.json` lists the new version
with a signature for all seven platform entries, signed by the key in
`tauri.conf.json`, each linking to `https://github.com/<repo>/releases/download/<tag>/…`
and none to `api.github.com`. Replace the draft's text with the release
notes whenever you like: the `draft` job sets it only when it makes the
draft, so a job re-run keeps your edit (#828). Swap its short install section
for the fuller download table and update steps the previous release used.
The Windows job's run also holds the `microsoft-store-package` artifact
(from 1.0): its step may fail without failing the run, so check it's there.
A `bundle` job that failed while Tauri's bundler was `Downloading` one of its
tools, on a timeout, a dropped connection or a server's 5xx, hit a moment's
trouble at GitHub (the bundler tries each download once): re-run that job,
and it adds its files to the same draft. GitHub runs `android` and
`updater-json` again after it, so check both go green and the draft then has
the APK and a `latest.json` with every platform. A 404 or a broken download
won't go away on a re-run: look into it first.

**4. Publish it.** Publishing is what makes installed copies see the update, and
it is a person's click on purpose. Linger updates itself (#772): a day after you
publish, every copy the setup.exe or the AppImage installed installs it on its
own, at its next start or while nobody's using it. Copies download it before
that, as soon as they see it (#1097), but install it only then. The day counts from
publishing, not building: until then `latest.json` says it isn't published
(a date in 2999, `updater-urls.mjs`), and `updater-date.yml` dates it when you
click. Check that run went green: without it nothing installs by itself,
though Restart now still works. Re-running `updater-json` after publishing
is safe: it keeps the publishing date. **Use that day.** Press Restart now in your own Linger (Settings →
Account & App; the foot of the list offers it only once the day is up) and
check the release in real use. If it's bad, mark it a pre-release before the day is
out: `releases/latest` then points at the release before, so no copy sees it
any more, and one that has it downloaded lets it go (the copies that pressed
Restart now keep it until a fixed release).
Anybody who presses Restart now goes early by choice. It also starts the Arch package job (below),
and it moves new servers on: `deploy/setup.sh` fetches its files from the
newest release's tag (#507), and they go with that tag's image. So check the
tag's `image` run went green first; until it does, `latest` is still the
previous server, and a new server would get files ahead of it.

**Then the Microsoft Store** (from 1.0, Matt 2026-12-06): upload that
artifact in Partner Center the same day (*The Microsoft Store*, below). It's
where Windows users are sent, so every release goes, unless its run has no
package; below says what then.

**And the Mac App Store**, once the Mac's first version is live there: send
the tag's Mac build to TestFlight, then submit it (*The Mac*, below), beside
the iPhone's.

**5. The website.** The site ([linger.im](https://linger.im),
built from the private `itsMattGuenther/linger-site` repo) shows the version,
the downloads and pictures of the app, and keeps those current itself: once a
day it looks for a new release, and opens a pull request with the new
download links and every screenshot retaken from the release's own code. Start
it now rather than wait:

```bash
gh workflow run new-release.yml -R itsMattGuenther/linger-site
```

The pull request opens a few minutes later (`gh pr list -R itsMattGuenther/linger-site`),
and its description is the checklist. Work through it on its branch; the
site's README says how to build it and retake a picture locally.

- **Pictures that couldn't be taken.** A screen changed, so a scene's clicks
  in `shots/shoot.mjs` no longer reach it, and the site keeps the old picture.
  Fix the scene, then run the job again with `-f retake=true`.
- **Pictures that changed a lot.** Re-read their captions and alt text in
  `site/index.html`; they may describe the old screen.
- **The app catalogs' pictures.** Linux app catalogs show four of these
  pictures, as PNG copies in this repo's `docs/screenshots/desktop-*.png`,
  named in `client/src-tauri/linux/im.linger.Linger.appdata.xml` with their
  captions (the AppImage catalog's page shows `desktop-room.png`). When `hero`,
  `voice`, `polls` or `media` changed a lot, copy them over from the site's
  checkout, keeping the names, and re-read the captions:
  `ffmpeg -i site/shots/hero.webp -compression_level 9 -pred mixed desktop-room.png`
  (`voice`, `polls` and `media` keep their own names after `desktop-`).
  A catalog links to them on main, so never rename or delete one.
- **What's new.** Read the release notes with one question: would somebody
  deciding whether to try Linger want to see this? A new kind of thing (the
  phone app, voice messages, co-hosts) gets a line on the page, and, if it has
  a screen of its own, a picture beside it: a scene in `shots/shoot.mjs` and an
  `<img data-shot>` in `site/index.html`. Fixes, polish and anything a visitor
  wouldn't notice get nothing, and most releases need nothing.
- **The themes at the top of the page.** Their colors and how many there are
  come out of the app by themselves. Pick a light one and a dark one in the
  preview: the whole page changes with them.
- **The words stay true.** Something that moved, was renamed or was cut comes
  out of `site/index.html` and `site/llms.txt`, as it would out of the README.
- **The video.** The description says which version it was recorded on. When
  the app has visibly moved on from it, say so to Matt; it's re-recorded by
  hand from the hype kit.

Push any changes to that branch, look through the preview Cloudflare links on
it at desktop width and at phone width, and leave the merge to Matt: merging is
what publishes it.

## The Arch and Omarchy package

Publishing a `v…` release runs `.github/workflows/arch-repo.yml`. It repackages
the release's `.deb` for Arch (`packaging/arch/`), signs the package and the
pacman database with the Linger packages key, and uploads them to the `arch`
release, which is the repository users' pacman reads. Omarchy's Update then
offers the new version. Check the job went green and that the `arch` release now
holds `linger-<version>-1-x86_64.pkg.tar.zst`.

The `arch` release must stay a **pre-release**: the in-app updater reads
`releases/latest`, and a pre-release can never be latest. The workflow keeps it
that way.

**Once, before the first package ships**, the Linger packages signing key
exists: its public half is `packaging/arch/linger.asc` (fingerprint
`A539799132574CE3EB51B01AB5FA9838135B10DF`), its private half is the
`ARCH_SIGNING_KEY` secret, and Matt keeps an offline backup. The job refuses to
sign with a secret that isn't that key's mate. Losing the key means a new one
that every Arch user has to trust again.

To package a published version by hand, or to try the whole path without
touching the real repository, run the workflow from the Actions tab (or
`gh workflow run arch-repo.yml -f version=0.3.6 -f repository=arch-test`), then
delete the test release. `packaging/arch/build-repo.sh` does the same build
locally, given a signing key.

## The Microsoft Store

The Store's Linger (#372) is the setup.exe's program packed as an MSIX
(`scripts/windows-msix.ps1`), which the Store signs once it accepts it, so it
installs with no SmartScreen warning. The release's Windows job packs it from
the app it installed and keeps it as the run's `microsoft-store-package`
artifact, not a download: unsigned, Windows won't install it. The step may
fail without failing the release, which the Store's package doesn't hold up:
then the run shows a warning and the artifact is missing, and that version
doesn't go to the Store. Don't re-run the job for it (it would upload the
release's files again): fix what failed on a pull request, where
`package-check` packs and installs the same package, and the next release
goes to the Store. Store users meanwhile keep the version before.

**Each release**, once the tag's release run is green:

1. Download the artifact (the run's page, Artifacts), which holds
   `Linger_<version>_x64.msix`.
2. In Partner Center, Apps and games, Linger: start an update (or open the
   submission waiting there), and upload it under Packages. Partner Center
   checks the package's identity against the reserved name.
3. Under Store listings, "What's new in this version" from the release notes'
   first lines, then submit. Certification takes from a few hours to a few
   days, and then the Store updates every copy itself. The Store's copy
   tells people the Store brings new versions once it has checked them, so
   it never promises a version the Store hasn't taken.

**The package's version** is Linger's, with a fourth number of 0, which the
Store keeps for itself: 1.0.0 goes as 1.0.0.0. The Store refuses a version
that starts with 0, so the first one in the Store is 1.0, the release after
Google Play approves Linger (Matt, 2026-12-06, #372); a 0.x release's
package is for the checks only. Once a version is in the Store, the next one
has to be higher, or installed copies won't update to it.

**Once** (done 2026-12-06): the Partner Center account, an individual one
published as "Matt Guenther", and the reserved name "Linger" (Store ID
`9P54QTHWHKQC`). The identity in `client/src-tauri/windows/msix/AppxManifest.xml`
is copied from Product management, Product identity; the Store refuses a
package whose identity differs by a character. The reservation lapses if
nothing is submitted within three months of it.

**Before the first submission** also: Pricing and availability (free, and
who can see it), Properties (category, the privacy policy
https://linger.im/privacy, support hello@linger.im), the age rating
questionnaire, the listing's description and screenshots, and Notes for
certification with a sign-in for the reviewer (the review server Google
Play's reviewer uses, typed in by Matt).

**Somebody moving from the download to the Store** uninstalls the download
first, since both would answer `linger://` links. Whether they keep their
settings and sign-ins hasn't been tried yet (#372).

## Google Play

Google Play takes an Android App Bundle (`.aab`), not the release's `.apk`,
and makes each phone's own copy from it. `.github/workflows/play.yml` builds
the bundle from a release's tag, signed with the same release key as the
`.apk`, and checks the signature (`scripts/android-signing.sh verify-bundle`).
It runs only by hand, from `main`.

**Per release**, once it's published:

```bash
gh workflow run play.yml -f tag=v0.5.1
gh run list --workflow play.yml --limit 1        # wait for it to go green
gh run download <run id> -n play-bundle          # Linger_0.5.1.aab
```

In Play Console, open the track (Test and release → Testing → Closed testing,
or Production once it's open), **Create new release**, upload the `.aab`, and
paste the release's highlights as its notes.

**Once, when Play App Signing is first set up**, Play must be given our key
rather than make its own. If it made its own, Play's copy wouldn't install
over the `.apk` people already have from GitHub, and they'd have to uninstall,
which signs them out (T-1604, `docs/tasks/mobile.md`). On the first release's page, choose
**Use a different key**, then **Export and upload a key from Java keystore**,
and download the encryption public key it offers. Then run the workflow with
that key's text as well:

```bash
gh workflow run play.yml -f tag=v0.5.1 -f encryption_key="$(cat encryption_public_key.pem)"
gh run download <run id> -n play-key             # linger-play-key.zip
```

Upload `linger-play-key.zip` where the page asks for it. Google's own tool
(`pepk`) wraps the key inside the run, encrypted so that only Google can open
it, so the key never leaves GitHub. There's no separate upload key: the
GitHub `.apk` needs this key in the `release` environment anyway, so a second
key there would add a secret to keep without guarding anything. Play then
takes only bundles signed with this key. Play Console's App integrity page
shows the app signing key's SHA-256 fingerprint, and it must match
`client/src-tauri/android-release-cert.sha256`.

**Data safety** (Play Console → the app → App content → Data safety) says
what the app sends off the phone. Google counts everything the app sends
anywhere, the person's own server included, so a chat app "collects" its
messages even though Linger the project never sees them. Nothing is
"shared": the server is one the person chose to sign in to, and Google's
push service and Linger's relay only carry things on Linger's behalf.
Over-declaring is allowed and under-declaring isn't, so the answers below
can go in before the first release with phone notifications (#830, #888).
They must agree with linger.im/privacy, which needs the relay and
notifications added in the same release (step 5).

*Data collection and security:* collects or shares required data types:
**Yes**. All of it encrypted in transit: **Yes** (https and wss only, and
voice is encrypted by WebRTC). Account creation: **username and
password**. Delete account URL: `https://linger.im/delete-account`. A way to
delete some data without deleting the account: **left unanswered** (it's
optional). A person can delete their own messages and files, but "Yes" asks
for a web page saying how, and linger.im has none yet; answer it once one
exists.

Each data type's own **Save** only holds the answers on the page: leaving
it loses everything since the last **Save draft**. So save a draft after
each section, then **Save** on Preview, which is enabled only once the
privacy policy and the target age are in (2026-11-12, filled in for 0.5.5).

*Data types*, every one collected, **not shared**, **not** processed
ephemerally (except search), for **App functionality**:

| Type | Required or optional | Also for |
|---|---|---|
| Personal info → Name (display name) | Required | Account management |
| Personal info → User IDs (username) | Required | Account management |
| Personal info → Other info (time zone, only with "Show my local time") | Optional | |
| Messages → Other in-app messages | Required | |
| Photos and videos → Photos, Videos | Optional | |
| Audio → Voice or sound recordings (voice messages, voice rooms) | Optional | |
| Files and docs | Optional | |
| App activity → App interactions (who's around, read position, which room you're in) | Required | |
| App activity → In-app search history (processed ephemerally: searched, never kept) | Optional | |
| App activity → Other user-generated content (status, reactions, polls) | Optional | |
| Device or other IDs (the push address Google gives the phone, from #888) | Optional | |

Nothing else: no location (photos and videos lose theirs before upload),
contacts, calendar, financial, health, browsing history, or crash logs
and diagnostics; no analytics, ads or marketing purpose anywhere.

The app targets Android 17 from 0.5.5 (#842; Play requires it from August
2027), and with it declares Android 17's local network permission, which
Play's listing shows under Nearby devices. It changes none of the answers
above: Linger asks for it only to reach a server on the phone's own network
(SPEC §4.15), and sends nothing new anywhere.

From 0.5.5 the app asks Google Play's Age Signals for the person's age range,
only where a law makes Play share it (#953, SPEC §4.15). Google says its
library collects nothing, and the range never leaves the phone, so none of the
answers above change either. Using it means agreeing to the Play Age Signals
terms of service (on its developer pages). Play Console's target audience is
13-15, 16-17 and 18+ (2026-11-24, `docs/decisions.md`): Linger is for people
13 and older, as on the App Store.

The App Store's privacy answers (App Store Connect → the app → App Privacy)
are **Data Not Collected** (Matt, 2026-11-24, `docs/decisions.md`), and
published. Apple counts data as collected only when the developer or its
partners can get at it: what Linger sends goes to the server the person signed
in to, run by their host, and the notification relay passes each one on and
keeps nothing. Google counts everything the app sends anywhere, which is why
the Data safety answers above differ. If Linger ever sends something the
project itself keeps, both change, and linger.im/privacy with them (step 5).
A server that Linger's maker hosts, like the Linger community server
(`docs/decisions.md`), is one more host's server and changes neither.

## The iPhone

Only a Mac builds for the iPhone, so `.github/workflows/ios.yml` builds it on
GitHub's, signs it, and sends it to TestFlight. It runs only by hand, from
`main`:

```bash
gh workflow run ios.yml -f ref=v0.5.2        # or -f ref=main for a test build
gh run list --workflow ios.yml --limit 1     # wait for it to go green
```

App Store Connect takes a few minutes to process the build. It then shows
under TestFlight, ready to give to testers, and on the app's page, ready to
submit for review.

**The App Store** has had Linger since 0.5.5 (2026-11-25). A release's build
from its tag goes to TestFlight first; once the testers have tried it, add
the version on the app's page in App Store Connect, with what's new, pick
that build, set it to release itself once Apple approves (as 0.5.5 was), and
submit it for review. iPhones get it from the App Store after that, so until
Apple approves, iPhones are still on the version before: a server update a
release asks for should still let that version in. Once it's approved,
`main` moves to the next version (step 1).

**Before a build goes to TestFlight,** the iPhone simulator check should be
green on what it's built from: it runs every night on `main`, on the
release's pull request (the one that adds `docs/releases/<version>.md`), and
on pull requests that change what it builds, drives or runs
(`ios-simulator.yml`; docs/development.md, "The iPhone in the simulator"),
and its pictures show each screen it went through. For a test build from
`main` between releases, check last night's run, or run it by hand on
`main` first. It catches what breaks before a person would see it: the app not
starting, a screen drawn wrong, signing in or the gateway failing. The
testers' time is then for what a simulator can't show: a real phone's
memory, calls, the share sheet, sleep.

**After a merge that changes how the app is signed** (a new target or
extension, an entitlement, a capability, a new identifier), run `ios.yml`
from `main` with the upload off:

```bash
gh workflow run ios.yml -f ref=main -f upload=false
```

It signs the app as a release does and runs every check on the signatures,
and sends nothing to TestFlight, so a signing problem shows the day it's
made, not on release day. Pull requests can't do it: the signing key is the
`release` environment's, which only `main` and tags reach. The first was
after #889 (2026-11-13, run 43444218986): it made the notification
extension's profile and proved the app signed for Apple's own push service
before any tester saw a build.

- **Signing is automatic.** Xcode makes the distribution certificate and
  profile, and keeps them in the Apple account, through the App Store Connect
  API key: `APPLE_API_KEY_P8` (the `.p8` file's text), `APPLE_API_KEY_ID` and
  `APPLE_API_ISSUER`, in the `release` environment. It's a team key with
  Admin access, which Tauri requires for automatic signing. Matt keeps the
  `.p8` backed up: Apple lets you download it only once. The team it signs
  for, `SFTT38V54H`, is in `tauri.ios.conf.json`. A Team ID isn't a secret:
  it's in every app the team signs.
- **Each upload needs a new build number** for its version. The run's number
  and attempt ("7.1") are the build number, so running it again is always
  accepted. The version people see stays the release's.
- **The encryption question** is answered in `client/src-tauri/Info.ios.plist`
  (`ITSAppUsesNonExemptEncryption`: only standard, exempt encryption), so it
  isn't asked on each upload.
- **It builds with Xcode 27.1** and the iOS 27 SDK, on GitHub's `xcode-27`
  Mac (a preview image), chosen in `ios.yml` rather than the Mac's default,
  and the run fails if the built app's SDK isn't that Xcode's (#779, #839).
  From April 2027 App Store Connect takes only builds made with the iOS 27
  SDK, and such an app opens only because it declares UIKit's scene life
  cycle (#838). Why 27.1 and not 27.2 yet is in `docs/decisions.md` (#839).
  `-f xcode=26.6` builds with Xcode 26.6 on
  the macOS 26 Mac instead, to tell whether a problem on the testers' phones
  is Xcode 27's; App Store Connect takes that build until April 2027.
- **The privacy manifest**, `gen/apple/linger-client_iOS/PrivacyInfo.xcprivacy`,
  tells Apple that Linger tracks nobody and why it makes the system calls
  Apple asks a reason for (#779). Each run prints which of those calls the
  built app makes ("the calls the privacy manifest answers for"), so one in a
  new category is seen there and declared in the manifest.
- **The share extension** (#785, #820) is the share window, a second program
  inside the app that picks a conversation and posts there with a sign-in of
  its own, kept in a Keychain entry under the App Group's access group: the
  App Group capability covers that, with nothing more to register.
  `share-window.yml` builds it for the iPhone Simulator on every pull request
  that changes it, and runs its sender against a real server, so a release
  isn't the first time its Swift compiles. It has its
  own identifier, `io.github.itsmattguenther.linger.share`, and both belong to
  the App Group `group.io.github.itsmattguenther.linger`, whose folder and
  Keychain group are how the app hands the window its list and sign-ins (an
  App Group's name can be a Keychain access group, so the App Group capability
  covers that). Both are registered in the Apple account, by hand
  (2026-11-02): automatic signing through the API key makes certificates and
  profiles, but can't register a new identifier or turn on a capability, and
  the first build with the extension failed at export with "Automatic signing
  cannot register bundle identifier". So a new identifier or capability (a
  second extension, push, iCloud) is registered by hand **before** the build
  that needs it, at Certificates, Identifiers & Profiles → Identifiers: an App
  Group under **+** → App Groups; a capability by opening the identifier
  (switch the list's filter, top right, to App IDs), ticking it, Configure,
  Save. **The extension signs itself with its entitlements** in its last build
  phase, ad hoc, when the build doesn't sign (#811): `tauri ios build` builds
  with signing off, then signs only the app's own binary with the app's
  entitlements before the export, and the export signs every part again but
  keeps only the entitlements each was already signed with. Unsigned, the
  extension lost its App Group, and every share failed on a phone with
  "Linger couldn't take that". `ios.yml` fails a build whose app or extension
  isn't signed with the App Group ("the App Group in every signature"), and
  one whose app doesn't hold the extension, or whose extension's
  version isn't the app's. The extension has no privacy manifest of its own,
  because it makes none of the calls Apple asks a reason for; "the calls the
  privacy manifest answers for" prints its calls under the app's, so one that
  turns up there means it needs one.
- **The notification extension** (#889) is a third program inside the app,
  `LingerNotifications`, with its own identifier,
  `io.github.itsmattguenther.linger.notifications`, in the same App Group:
  iOS runs it as each phone notification arrives, and it opens the
  notification with the keys the app keeps in the App Group's Keychain group.
  Its identifier, and **Push Notifications** on the app's, were registered by
  hand on 2026-11-12 (#885), for the reason above. It signs itself with its
  App Group the way the share extension does, and `ios.yml` fails a build
  that doesn't hold it, whose version isn't the app's, or that isn't signed
  with the App Group. The app's entitlements file says `aps-environment`
  `development`, as Xcode writes it, and exporting for App Store Connect signs
  the app with the distribution profile's `production`: `ios.yml` fails a
  build signed for anything else ("the App Group in every signature, and
  Apple's push service in the app's"), since a TestFlight build's push
  address must be for Apple's own service, which the relay sends a release
  build's to. `share-window.yml` builds it and runs its tests on every pull
  request that changes it. It has no privacy manifest of its own, for the
  same reason the share extension hasn't.
- **The age check** (#953) asks Apple's Declared Age Range, in
  `linger-client_iOS/AgeCheck.swift`, the app's own one Swift file. Its
  capability, **Declared Age Range** on the app's identifier, was turned on by
  hand on 2026-11-24, for the reason above, before the first build with it:
  automatic signing can't make a profile with an entitlement the identifier
  hasn't got, and the export fails. The framework exists only from iOS 26 and
  the app runs from 15, so it's weak-linked, and the simulator's run fails a
  build that links it strongly ("the app, as built"). App Store Connect's age
  rating answers **Age Assurance: Yes**, and comes out at 13+.

## The Mac

A Mac gets Linger only from the Mac App Store, on the iPhone app's listing
(#1053), so nothing in the release is for a Mac. `.github/workflows/mac.yml`
builds the app for both kinds of Mac on GitHub's, signs it for the App Store
and sends it to TestFlight. It runs only by hand, from `main`:

```bash
gh workflow run mac.yml -f testflight=true -f ref=v1.0.0   # or -f ref=main for a test build
gh run list --workflow mac.yml --limit 1                   # wait for it to go green
```

App Store Connect takes a few minutes to process the build; it then shows
under TestFlight (macOS) and, once the Mac version is submitted, on the app's
page.

**Submitting it** (#1063). The Mac is a platform of its own on the iPhone
app's page, "macOS App" in App Store Connect's sidebar, with a version, a
build and a review of its own. What belongs to the app rather than to a
version (its name, age rating and the rest of App Information) is the iPhone's
already. Once a tester has tried the build on a real Mac (the tag's, or
`main`'s for the first one, 0.5.6, whose tag is older than the Mac app):

1. Open the waiting version, or add one, and set its number to the build's
   (App Store Connect called the first one 1.0 by itself; it's 0.5.6).
2. What's new, from the release notes' first lines. The Mac's first version
   isn't asked for it.
3. Pick the build, choose how it's released once Apple approves, and submit
   it for review. Matt says yes to the first one before it goes.

**The first one's page is filled in** (a saved draft, 2026-12-15): the Mac's
own screenshots, description and review notes, and the rest as Apple copied it
from the iPhone's page. Left before submitting it: the build, and a friend's
try of it. Matt types the review accounts' passwords in, and keeps the text,
the review notes and the script that takes the screenshots with the iPhone's,
outside the repository. Take the screenshots again from the release's own
code, and read the text against what the tester found: it says a Mac shares
its screen (#1062) and that the talk key works with another app in front
(#1061).

- **The screenshots** are 2880 x 1800, one to ten of them, with no
  transparency. Apple also takes 2560 x 1600, 1440 x 900 and 1280 x 800 for
  a Mac, and nothing else (its "Screenshot specifications", 2026-12-15).
- **The review notes** say why the app asks for each thing macOS asks about:
  the microphone (voice rooms and voice messages), the local network (a
  server at home), screen recording (Share your screen, through macOS's own
  picker) and Input Monitoring (the talk key, that one key and only in
  voice). They also say what the `network.server` entitlement is for, which
  macOS never asks about: Apple's automatic check rejected the first
  submission over it, and a call can't open its sockets without it (#1082).
  The version page's "App Sandbox Information" has the same reason beside
  that entitlement: check it's still there on a new version.
  A permission added later gets its reason there too.
- **The review account is the server's host**, who has nobody to report to
  and can't delete the account, so the notes also give a second, ordinary
  account for Report and for deleting one.
- **The review server** runs the release before the app is submitted, as for
  the iPhone.

The same workflow's `sandbox` job needs no secrets: it builds the app signed
for testing and opens it inside Apple's sandbox on GitHub's Mac
(`scripts/mac-sandbox-check.sh`). It runs on a pull request that changes the
Mac's own files, once it's out of draft, and `gh workflow run mac.yml --ref <branch>` runs it on any
branch.

**What it signs with**, in the `release` environment:

- `MAC_APP_P12` and `MAC_INSTALLER_P12`: base64 of a `.p12` each, Apple's
  two certificates for a Mac App Store app with their private keys: the one
  that signs the app (*Mac App Distribution*, "3rd Party Mac Developer
  Application" in the keychain) and the one that signs its installer package
  (*Mac Installer Distribution*, "3rd Party Mac Developer Installer"). Made
  on Linux with `openssl pkcs12 -export -keypbe PBE-SHA1-3DES -certpbe
  PBE-SHA1-3DES -macalg sha1`: macOS's `security` can't open the newer
  encryption OpenSSL uses by default.
- `MAC_P12_PASSWORD`: both files' password.
- `MAC_PROFILE`: base64 of the *Mac App Store Connect* provisioning profile
  for `io.github.itsmattguenther.linger`, made with the app certificate. The
  workflow checks it's for that id and team before building.
- `APPLE_API_KEY_P8`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`, the iPhone's
  App Store Connect key, which uploads it.

**Once a year**, both certificates and the profile run out (the first ones
on 2027-12-13). Make new ones on developer.apple.com, a new profile with the new
app certificate, and replace the three secrets. Nothing already in the App
Store stops working when they lapse; only new uploads do.

## Worth knowing

**One thing to do by hand, once ever:** the first image push creates the ghcr
package as *private*, and a private package means `docker compose up` fails with
`unauthorized` for everybody who is not you. Set it public at
`github.com/users/<you>/packages/container/linger/settings`.

**Two signatures are easy to confuse.** The **update** signature is in place: the
app verifies it before installing anything, with no way to skip. The **installer**
signature — what your OS checks the first time you run a download — is the one
this project does not have, which is why Windows shows a warning. That's a
decision, not a gap; see [docs/decisions.md](decisions.md). A Mac needs neither:
the App Store signs and updates its copy (*The Mac*, above).

The work queue is GitHub's issues.
