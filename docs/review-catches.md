# What reviews caught that we didn't

A reviewer's real catch is a problem our own tests and checks missed. Fixing it
fixes that pull request; the gap that let it through is still there for the
next one. So each catch gets a second question, **why didn't we find it?**,
and an answer that could change the project: a test or check that would have
caught it, code shaped so the mistake is hard to make, or a rule in the docs.
The answer is suggested in the pull request, and Matt picks which ones are
built (`docs/handbook.md`, "Pull requests and issues").

This is the record: what was caught, why we missed it, and what changed.
Greptile reviews every pull request (since 2026-10-29); a catch from a person
goes here too. A comment that was wrong goes here as well, with why, so it's
known how often a reviewer is right.

Nobody reads this before a pull request. The kinds of mistake in it are asked
as questions in [pr-questions.md](pr-questions.md), and
`node scripts/pr-questions.mjs` prints the ones for what a branch changed.

To add one, put it under the gap it belongs to, or start a new gap. Name the
pull request the mistake was made in (not the issue it was reported as), the
catch in a sentence, why we missed it, and what changed, linking the commit,
issue or rule. One catch is one entry; an entry that holds several says how
many after the pull request, as in `#796 (5 catches):`. Keep it short.
Don't build a check, question or rule for it in the same pull request:
suggest it under *Found along the way*, and Matt picks the ones worth
building (`docs/handbook.md`, #933). A gap that isn't here yet needs a question in
[pr-questions.md](pr-questions.md); its test checks. `node scripts/review-catches.mjs` counts the catches per pull
request, week by week, so we can see whether they fall.

## State worked out from the history that's loaded, not all of it

The app holds a window of each room's history that pages in, is let go of,
and is replaced (#173, M10). State worked out from it, or kept beside it, has
to be right for every shape that window takes.

- **#751: an old share line looked live.** Which of a person's "shared their
  screen" lines is live was worked out from the newest one *loaded*: opened
  further back in history while that person shared again, an old line offered
  Watch. *Missed because* the tests loaded the whole conversation. *Changed:*
  a line is live only if it's the person's newest line and the room holds its
  newest messages, with a test for older history (`rows.ts`
  `shareLineState`).
- **#759: sent-message ids weren't trimmed with the history.** `sentAs`
  (#750) kept an entry for every send while `trimHistory` and
  `releaseOtherRooms` let the messages go, so it grew for as long as the
  connection lasted. *Missed because* nothing walks a new piece of side state
  through every place history changes. *Changed:* `sentAsHeld` in the three
  places, with tests; making it one place for any such state is #766.
- **#759: paging dropped them.** `fetchWindow` built the room afresh and lost
  `sentAs` while keeping the messages. *Missed because* as above. *Changed:*
  as above.

## A rule the code doesn't check

- **#1016: the iPhone share sheet still read "##music".** #1008 put every
  room's name through `placeWords` or `markedName`, but the list written for
  the share extension sent the raw name, and its Swift adds a "#" of its own.
  Caught by the fresh review. *Missed because* the search for a "#" glued to
  a name covered TypeScript and Rust, not the Swift the list is handed to.
  *Changed:* `shareWindowList` sends `markedName`, with a test.

- **#792: shared files could reach iCloud backups.** SPEC §4.15 keeps the
  phone app out of them; Android's `allowBackup="false"` covers its files,
  but an iPhone backs up an App Group's folder unless it's marked. *Missed
  because* nothing builds the iPhone's half here, and the promise wasn't
  written where phone code is written. *Changed:* the share extension marks
  its folder before writing, and `docs/development.md` and
  `docs/testing-strategy.md` say anything the phone app writes outside its
  temporary and cache folders is marked. The app's own folders were already
  #790, fixed by `phone_backup.rs` (#798).
- **#792: file checks ran on the async runtime**, in `shared_file`, which
  AGENTS.md says never happens. *Missed because* no check enforces it, and
  `shared.rs` copied `dropped.rs`, which does the same. *Changed:* the share
  commands do their file work through `off_thread`. `dropped.rs` is left as
  it was; it's older than this pull request.

## A check its surroundings can fool

- **#915: a capability file moved off the phone would have skipped the
  iPhone checks.** The new sorting of files by app read each capability
  file's `platforms` as they are after the change. A change that moves one
  from the phone's platforms to the desktop's reads as the desktop's, and
  the iPhone runs were left out of the very change that takes permissions
  from the phone app; and the other way round for the installers. Caught by
  Greptile. *Missed because* I tested files as they stand, one app's or
  the other's, and not a change from one to the other: the thing sorted
  can itself be what changed. *Changed:* a capability file is read at both
  commits, and one that was either app's runs that app's checks; a
  `desktop-only` label is ignored for one that was the phone's. New in the
  change, it's what it is now; unreadable at either commit, it's both's.
  Modules don't need it: which app builds one is said in `lib.rs`, which
  is both apps' whenever it changes. Tests: each move, new and deleted
  files, and the script run across two real commits.

- **#910: the voice check on real streams passed with no test run, and its
  deadline couldn't end it.** Two of Greptile's. Given a test binary built
  before the test existed (or the test renamed), Rust's runner matches
  nothing and exits 0, and the script read only the exit code. And the
  test's own 30-second deadline around opening the streams panics while
  the thread that's stuck opening carries on, which the test's runtime
  then waits for: the hang it was there to end went on. *Missed because*
  I'd asked "does it fail without its sound server?" and stopped at the
  one way I'd thought of for it to run nothing; and the deadline was never
  tried against something that doesn't return. *Changed:* the script
  requires the line that says the one test ran and passed, and runs the
  test under `timeout`, which ends the process whatever its threads are
  doing. CI and `check.sh` also run the script on a binary that runs no
  test and require it to fail.

- **#858: the warm-up's test would pass a wait that waited for nothing.**
  The run's own check from the Mac finishes a handshake at the front before
  Safari's request, so a wait for more than none finished at once, and the
  test, which read only the start of the wait, passed it. Caught by Greptile.
  *Missed because* I broke the step the ways I thought of (moved, no request,
  no wait) and not against what else writes the same log. *Changed:* the
  test checks the count is taken just before Safari's request and the wait
  is for one more than it; six breakages of the step each fail it.
- **#864: the sheet's test would pass with nothing closing the sheet.** It
  checked where the share flow looks for Photos' "What's New" sheet, not
  that it presses Continue there, so taking out both presses and leaving
  the looks still passed. Caught by Greptile. *Missed because* the test was
  written from the change (where the looks went), and not broken the way a
  later edit would break it. *Changed:* a look counts only if its block
  presses Continue until the sheet's gone; taking out either press, or
  both, fails the test.
- **#865: the typing check's test would pass with its first wait gone.**
  It checked the typing, the retype and the last wait, but not the wait
  between them that gives late keys time to land, so without it the subflow
  would erase and retype at once. Caught by Greptile. *Missed because* the
  test picked out the parts I thought mattered, by searching for them,
  rather than reading the whole subflow. *Changed:* the test reads it
  command by command; removing the first wait, making either wait the other
  kind, dropping the erase, flipping the condition or adding a third typing
  each fail it.

- **#757: a workaround in the shell could pass for the fix.** The
  packaged-app check cleared the WebKit settings it knew of, not #756's own
  workaround (`WEBKIT_GST_DISABLE_GL_SINK`). Set in the caller's shell, the
  check passed on an app without the fix. *Missed because* the check started
  from whatever environment ran it. *Changed:* that setting is cleared; every
  inherited setting in those families is #765. Rule: a check that proves the
  app does something starts where it isn't already done
  (`docs/testing-strategy.md`, "What reviews have taught").
- **#809: a test's queue was roomier than the real one.** The test that a
  resume replays 2,000 frames gave its socket room for 4,096, so the replay
  never waited for the socket, as it does over a real one, whose queue holds
  256, while what arrives meanwhile waits on the bus. *Missed because* each
  test chose its own queue size, and chose one that never fills. *Changed:*
  the size is `SOCKET_QUEUE_FRAMES`, shared by the socket and the tests'
  helper, which no longer takes one; the replay test fills it seven times
  with frames arriving meanwhile, and a second test has the bus lap the
  session mid-replay. Rule: a test of code that waits on a queue uses the
  real queue (`docs/testing-strategy.md`, "What reviews have taught").

- **#740: a shell share nobody watches stopped after 8 seconds.** Found in
  #1043. The shell encodes nothing until somebody watches (#733), and
  the page counted only frames as proof the screen was coming, so a share
  nobody opened in 8 seconds ended as "couldn't read your screen"; on
  Windows a server that never answered the shell's 10-second dial did the
  same before the page could take over. Caught by the review gate.
  *Missed because* the browser tests' stand-in shell encoded whether or not
  anybody watched, so the case never came up. *Changed:* the shell's look
  (once a second, watched or not) counts as the picture coming, and the
  stand-in has a `quiet` mode that encodes only when wanted, as the real
  shells do, with tests on Linux and Windows.

- **#1043 (5 catches): a page held back behind a game ended the shell's
  share.** After a drop the shell asks the page for a fresh token; a page
  that didn't answer in 20 seconds ended the share as signed out, the first
  fix spent each try without dialing, the second tried a held token that
  can have run out (they last 15 minutes) and took its refusal as signed
  out, the third threw a late "no token" away, and the fourth latched it in
  a flag that turned any later close of a running share into "not signed
  in". Caught by the review gate, four rounds running. *Missed because*
  each fix was tested for the case it fixed, not for how a slow page goes
  on, and the wrong assumption (that an answer arriving after its ask timed
  out can change a running share's state) was only named at the fourth.
  *Changed:* one rule with no saved state: "no token" ends a share only
  when the shell reads it with no connection open (the answer to its ask,
  or in the wait between tries), and a held token turned away is a failed
  try, each with a test; and a third round on the same kind of problem now
  stops for the assumption, as AGENTS.md says, before a fourth fix.

## A script that assumes one machine's layout

- **#757: NVIDIA's libraries were looked for where Arch keeps them.** On
  Fedora or Ubuntu the GPU check's NVIDIA run would have skipped itself.
  *Missed because* it was written and run on one Arch machine. *Changed:* it
  looks in `/usr/lib`, `/usr/lib64` and `/usr/lib/x86_64-linux-gnu`, and never
  mounts a file that isn't there (Docker makes an empty directory in its
  place). Rule in `docs/testing-strategy.md`.
- **#970: a test that matched a file's line endings.** The phone test looked
  for two lines of the iPhone's `Info.plist` joined by a newline, which a
  Windows checkout (`* text=auto`, Git for Windows' line endings) writes as
  `\r\n`, so it failed there with the file right. Caught by the fresh
  review. *Missed because* it was written and run on Linux. *Changed:* it
  compares the file with its whitespace taken out.

## A test of the source, not of what it does

- **#768: the packaged-app check's launch went unchecked.** #765's test
  looked for `cleanEnvironment(process.env)` in the check's source, so a
  launch that ignored it (`{ env: process.env }`) would still pass. *Missed
  because* reading the source was quicker than running the script. *Changed:*
  the test runs the check with stand-ins for what it calls, and the stand-in
  `xvfb-run` writes down the environment the app would have had. Rule: test
  what a script does, not what its source says (`docs/testing-strategy.md`).

## Docs naming a file that isn't there

- **#767: the testing strategy named a test that only #768 adds.** Merged
  first, the docs would have pointed at a file that didn't exist yet.
  *Missed because* nothing checks that a file the docs name exists, so a
  rename or a delete leaves every doc naming it stale too. *Changed:* #768
  merges first; #770 is a check that every file the living docs name exists.
  Its first run found five more: a deleted walk-through script named twice,
  the previous client's search folder, and a prototype on a deleted branch,
  named twice. Each is now in `commit:path` form, which says where it is.

## A fallback wider than the case it's for

- **#1068: every private IPv6 address was called a home one.** Settings'
  note that an address works only on the same Wi-Fi (#1059) covered all of
  `fc00::/7`, Tailscale's `fd7a:115c:a1e0::/48` with it, though the same
  function already let Tailscale's IPv4 range through. Caught by Greptile.
  *Missed because* the VPN case was thought of for IPv4 alone. *Changed:*
  `addressReach` lets Tailscale's IPv6 range through too, with tests in
  `link.test.ts`.

- **#372: any error asking Windows for the app's package counted as being
  the Store's copy.** `in_store_package` treated every answer but "no
  package" as packaged, so an error it didn't expect would have stopped
  the download updating itself. Caught by the review before ready.
  *Missed because* the call was read for its two documented answers, not
  for what else it can say. *Changed:* only the answer a packaged program
  gets counts, decided by `packaged`, apart from the Windows call so a
  test on every platform tries it with the other answers.

- **#918 (2 catches): two base branches shared a review, and questions that
  couldn't be read went unsaid.** `release/foo` and `release_foo` made the
  same record name; and a failure reading the project's questions reviewed
  without them, quietly. Caught by Greptile. *Missed because* the name was
  made by replacing characters with one that can also be in a name, and the
  questions had a catch-all that returned nothing. *Changed:* `recordName`
  spells out every character a name might not hold, and the questions
  failing stops the review.

- **#891: a broken `SEAL_KEY` would have made every phone "gone".** The
  push relay loaded its key inside the same `catch` that turns a token it
  can't open into 410, so a missing or malformed key answered every send
  "gone", and each server would have forgotten every phone; fixing the key
  wouldn't have brought them back. Caught by Greptile. *Missed because* I
  answered "Does each fallback cover only the case it's for?" looking at
  `?? "unknown"`, not at what the `catch` held, and the broken-key test went
  through `/seal`, where a 500 was right anyway. *Changed:* the key is
  loaded before the token is read, so a broken one throws and answers 500,
  with a test through `/send` (`push-relay/test/relay.test.ts`).

- **#781: a failed `nm` read as "none of them".** The iPhone build's report
  of the calls Apple asks a reason for ran `nm -u … | grep … || echo "none
  of them"`, and the `||` covered the whole line: an app `nm` couldn't read
  left the step green, saying nothing was found. *Missed because* the step
  was only checked for its syntax (`bash -n`), and never run with `nm`
  failing. *Changed:* `nm` runs on its own, so its failure fails the step,
  and only `grep`'s "nothing matched" (status 1) reads as none; tried with
  stand-ins for `nm` and `grep` that fail, find nothing and find some. Rule
  in `docs/testing-strategy.md`.
- **#897: an iPhone's notification keys that couldn't be read were taken
  as none.** Making one server's keys read the Keychain entry, took any
  failure as an empty table, and wrote back a table of that server alone:
  every other server's notifications would then show only the fallback
  words. Caught by Greptile. *Missed because* the code was modelled on the
  share window's table, which reads an unreadable entry as empty on
  purpose, and the "fallback" question was asked of shell scripts, not of a
  read. *Changed:* the Keychain read says "no entry" apart from "couldn't
  read" (`read_found`), and the keys' table (`kept::Book`, tested on Linux)
  is never written over one it couldn't read or parse; tests read it
  failing and holding something that isn't a table, and fail with the old
  fallback put back.
- **#1101: a password box for something that could only fail.** When `pkexec`
  couldn't get a password for a .rpm update, or it was wrong too often, Linger
  fell back to the updater's own way. That runs a plain `rpm`, which Fedora 45
  refuses: the very thing being fixed. Caught by the fresh review. *Missed
  because* the containers' stand-in for the password box always said yes.
  *Changed:* it stops there and says so, tried for real with the box saying no
  and being closed.

## Checked when asked, not when it happens

- **#1090: going Back on the phone and opening Account & App again showed the
  old list of sign-ins, or the old error.** The list is asked for when its
  block is first drawn, and Back only hides the section. Caught by the fresh
  review. *Missed because* the test went to another section and back, which
  draws it anew, and only the phone has a way to leave a section and open
  the same one. *Changed:* the block asks again each time the section comes
  on screen (`WhereSignedIn.tsx`). The first fix took the block away while
  it was hidden, which lost the word on a sign-out still going, and the next
  round caught that. Both have a test that fails without it
  (`next-phone.spec.ts`).

- **#918: a pull request pushed to during its review would have merged
  unreviewed.** The gate looked up the head, reviewed it for minutes, then
  let `gh pr merge` go, which merges whatever the head is by then. Caught
  by Greptile. *Missed because* the push before a merge was refused, but not
  one from somewhere else during the wait. *Changed:* after a review, the
  gate asks gh again and stops if the head moved, with a test.

- **#912: a microphone test could still play into a room, or to a window
  that had gone.** Greptile's third look, after the first fixes. Whether to
  play was checked after the listening, and then the speakers were opened
  on another thread, which takes a moment: a room joined in that moment
  heard the test. And stopping a test stopped its task but not that
  thread, which went on to play, with nothing left to close the speaker
  afterwards. *Missed because* each fix checked a little later than the
  last, and a check before something slow is still a check before it; and
  I took stopping a task to stop what it had started elsewhere. *Changed:*
  it's the event that ends the test, not a check that tries to see it
  coming: joining voice calls a test off (`mic_test::voice_joined`), as
  closing its window does. Calling off sets a flag the speaker-opening
  thread reads before it plays, and closes the speaker to stop what's
  playing. The opening, playing and closing are a task of their own, so
  the speaker is closed whoever is stopped. Tests: called off while the
  speaker opened, called off whatever it's doing, and the page cut off
  while it played.

- **#912: a microphone test outlived the window that started it.** Closing
  a window takes its test with it, but the test was written down only once
  its microphone had opened, which takes a moment: a window closed in that
  moment found nothing to take, and the test then listened and played to
  nobody. Caught by Greptile. *Missed because* I followed the voice message
  recorder, which has the same gap (#913), and tested closing a window only
  with a test already running. *Changed:* a test is on the books before
  anything is waited for (`MicTests::begin`), and is checked for still
  being wanted once the microphone is open, with a test for a window gone
  in between.

A check that guards an action passes when the action is asked for, then
something slow runs (a request, a download, a prompt), and the action happens
on a world that has changed.

- **#794: an update could restart somebody out of a call.** The list checked
  voice before asking the shell to install, but the shell then asked the feed
  and maybe downloaded for a minute, and nothing checked again. *Missed
  because* the tests pressed Restart now in voice and out of it, never joining
  voice in between. *Changed:* the shell reads the list's last word on voice
  right before it installs (`Busy` in `client/src-tauri/src/updates.rs`) and
  answers busy, and the list installs once you've left; a test joins voice
  after the press (`next-list-window.spec.ts`). Rule: a guard is checked again
  right before the action, and tested with the state changing in between
  (`docs/testing-strategy.md`).
- **#794: a restart nobody pressed could install a release that hadn't had
  its day.** The list approved the downloaded version, then the shell
  installed whatever the feed called newest. *Missed because* the same gap:
  approved at one moment, acted on at another. *Changed:* an install nobody
  pressed takes only the kept update, while it's still the newest and a day
  old by the feed now (`may_install_unattended`, with tests).
- **#794: publishing a release built days before skipped its day.** The feed
  carried the build's date until `updater-date.yml` dated it, and a copy that
  looked in that minute found it a day old. *Missed because* the tests used a
  date that never changed after a copy had read it. *Changed:* the release
  build says it isn't published (a date in 2999, `updater-urls.mjs`) until
  publishing dates it, and installs nobody pressed read the date again.
- **#794: a "busy" answer that came back after you'd left voice left the
  update waiting.** The list queued it for when you left, but you already
  had, and the queue was only looked at when voice ended. *Missed because*
  the test answered busy while still in voice, never after leaving. Second
  round of the same gap as the call. *Changed:* the queue is looked at again
  when an install comes back too, and tests answer in both orders
  (`next-list-window.spec.ts`). Rule: an answer that can arrive after what
  it depends on has changed is tested arriving before and after
  (`docs/testing-strategy.md`).
- **#794: re-running the release's feed job after publishing undated the
  release.** The fix for the publishing gap had the job date the feed "not
  published" every time it ran, and only publishing dated it again. *Missed
  because* the job was written for its first run, before publishing.
  *Changed:* it dates the feed by the release's own state, a draft or when it
  was published, with tests of both (`datedFor` in `updater-urls.mjs`).
- **#797: a server updated before it was ever reached said "Can't reach"
  for good.** The app asked whether a server needs a newer app when its
  connection came back or a retry failed, but only once it had been up:
  one updated between signing in and connecting failed every try unasked.
  *Missed because* the same gap again: the tests raised the server's
  minimum only after it had connected. Caught by Greptile after #797 was
  merged, which was mine: the watch I'd set read Greptile's one comment as
  already seen. *Changed:* only the first time it's up is skipped, with a
  test whose server never comes up (`next-list-window.spec.ts`).
- **#794: Settings couldn't try again after a failed update.** Its Restart now
  asked the list window, which did the install and kept a failure to itself,
  so Settings stayed pressed, saying Linger would restart. *Missed because*
  the test checked the press reached the list, not what came back.
  *Changed:* the list says how it went (`UPDATE_SAID`), and a test fails it
  from the list's side (`next-settings-window.spec.ts`). Rule: what another
  window asks the list to do is tested failing (`docs/testing-strategy.md`).
- **#890: a phone signed out while its notification waited still got it.**
  Who a notification was for was worked out once, then it waited for a turn
  at the relay, and went whatever had changed meanwhile: a sign-out, a
  switch turned off, a block. Caught by Greptile. *Missed because* I
  answered "Is each guard checked right before what it guards?" with "it's
  milliseconds", picturing a relay that answers at once, and no test changed
  anything while a notification waited. *Changed:* right before each one
  goes, the server asks again that the phone is registered at that address
  with that key, its sign-in live, the switch on, no block, and its owner
  not using Linger (`repo::push::still_wanted`), with a test that signs out
  while one waits for a turn (`crates/linger-server/tests/push.rs`).
- **#890: a late "gone" for a phone's old address deleted it at its new
  one.** The server forgot a phone by its id when the relay said an address
  was gone, so a phone that registered a new address while a notification
  to the old one was out lost both. Caught by Greptile. *Missed because* the
  same gap: the answer is about the address as it was, and the test of
  "gone" changed nothing before it came. *Changed:* the phone is forgotten
  only while that's still its address, with a test that changes it while
  the relay holds the answer.

- **#900: an offer that waited on the local network dialog could set up the
  next call.** After the wait it checked that a call was going, not that it
  was the same call: leaving and joining again meanwhile reuses the call, so
  the old offer went on into the new one and could keep it from connecting.
  Caught by Greptile. *Missed because* the check after the wait was the
  start's check again, and no test left voice while an offer waited.
  *Changed:* the offer keeps the microphone it came with, and every join
  opens a new one, so a different one means another call
  (`PageVoice.offer`), with a test of leaving and joining while the dialog
  is up (`pageVoice.test.ts`).

- **#908: a microphone's last frames were cleaned as the next
  microphone's.** Frames wait in a queue between the device and the engine,
  up to a third of a second of them. The clean-up started afresh when the
  count of devices built had moved on, read as each frame was taken off, so
  frames the old device left queued went through the new cleaner and taught
  it the wrong level and noise. Caught by Greptile. *Missed because* the
  test switched devices with the queue empty: what the frame was checked
  against was read at the far end of the queue, not carried with it.
  *Changed:* each frame says which build of the stream made it (`Frame`,
  `Frames` in `voice/device.rs`), and the cleaner starts afresh at the first
  frame from another; the test switches with eight frames still queued, and
  fails with the old read (they gained −3 dB against 26 dB learned).

- **#966: the iPhone share window kept the old theme's colors.** Its list
  carries the colors it draws in, read from the page when the list is
  written, and a theme picked in Settings didn't write it. Caught by the
  fresh review. *Missed because* the colors were read when the list was
  asked for, and nothing asked when the look changed. *Changed:* the list is
  written again whenever the window applies the look
  (`useShareWindowList`), with a test that picks a theme on an iPhone and
  fails without it (`next-themes.spec.ts`).

- **#1020: your name wasn't fitted again on a screen with another scale.**
  The top card's name is fitted again when its room changes size, a setting
  on the page changes or a face loads; moved to a screen with another scale,
  its letters round to other widths while the room stays the same, so it
  could be cut short again. Caught by the fresh review. *Missed because* the
  list of what changes a name's width was written from what changes the
  page, and the screen isn't the page. *Changed:* it listens for the scale
  changing (`kit/fit.ts`), with a test that answers the page's question
  about the scale and fails without it (`next-list.spec.ts`, no test
  browser says when its own scale changes).

## A check nobody could run before it mattered

- **#911: the iPhone app's at-rest check was shell in the workflow.** The
  new step in `ios-simulator.yml` launched the app, read its processor time
  from `ps` with `awk` and decided pass or fail, all inline, on a machine
  nothing here can stand in for: the rule #812 left, broken. It worked, as
  the runs showed, but a mistake in it would have shown only after a
  25-minute build. Caught by Greptile. *Missed because* I wrote it like the
  steps around it and proved it by running the simulator, and the rule is
  one no check enforces. *Changed:* the check is `scripts/app-at-rest.mjs`,
  and `app-at-rest.test.mjs` runs it here with stand-ins for `simctl` and
  `ps`: at rest, never resting, still starting, gone, and a launch with no
  process. The pre-PR question about rules nothing checks now names this
  one, and is asked of workflow changes too.

- **#812: the iPhone build's App Group check could never pass.** The new
  step in `ios.yml` read `com.apple.security.application-groups` with
  `plutil -extract`, whose key paths split on dots, so it found nothing in a
  correct signature and would have stopped every build before TestFlight.
  *Missed because* it runs only on a Mac, after the build, and nothing here
  could run it first. *Changed:* the reading is `scripts/ios-app-group.mjs`,
  and `ios-app-group.test.mjs` runs it in CI on the real signatures of build
  0.5.3 (5.1) and every other way the list can be written; what it can't
  read fails. Rule: a step that only runs on another machine keeps its logic
  where a test can run it here (`docs/testing-strategy.md`, "What reviews
  have taught").

## A rule nothing checks

- **#1108: the count on a reaction, too faint in the new themes.** The design
  asks 4.5:1 of all text, and the contrast test held every text role to it on a
  list of surfaces: windows, cards, menus, rows. A reaction's count is words on a
  button's fill, which was on the test's list for icons only, at 3:1, so in
  Everforest dark your own count came to 3.1:1 and nothing said so. Caught by
  Greptile. *Missed because* the list was written from what the six older themes
  draw, where the fill is far enough from the words not to matter. *Changed:* the
  test reads which words sit on which fill from `Reactions.css`, for anybody's
  reaction, one pointed at and yours, in every theme.
- **#1075 (4 catches): a rule about time limits, half checked.** The testing
  doc said each test step's limit sits over Playwright's own and that a test
  checks it, and the test didn't look at Playwright's. And
  `playwright.config.ts` still called 20 minutes the job's limit. Caught by
  the review gate. *Missed because* the search for the old limit covered the
  docs, scripts and workflows, not `client/`. *Changed:* the test reads
  Playwright's limit too, and the comment says what's true. The nightly
  report's fix then did the same: its comment said a run cancelled by hand
  opens no issue, which a failed job could still do, and its test read half
  the condition. The condition now covers both, and the test reads it whole.
- **#912: stopping a microphone test could hold up whoever asked.**
  Calling a test off closed the sounds' speaker there and then, from a
  window's own events and from a command on the runtime. Closing waits for
  the lock the speaker is opened under, so in the moment a device takes to
  open, the window's thread or a runtime thread stood still for it. Caught
  by Greptile. *Missed because* I'd checked that opening the microphone
  and the speakers were off the runtime and never asked what the stopping
  waits for; nothing checks the rule. *Changed:* the flag is set where it's
  asked, which waits for nothing, and the closing is on a thread for work
  that waits (`stop_playing`); joining voice waits for it, off the runtime,
  before its own devices open. A test holds the asker to coming straight
  back with a speaker that's slow to open, and fails, not hangs, against
  the version that waited.

- **#794: the update files blocked the async workers.** AGENTS.md says never
  block the reactor, and `updates.rs` read and wrote tens of megabytes with
  `std::fs` inside async commands. *Missed because* no check reads that
  rule, and clippy can't tell which code runs on the reactor; a test of the
  source is the wrong fix (above). *Changed:* the code is shaped so the
  mistake is hard to make: every touch of the update folder from a command
  goes through `Store`, whose methods run off the workers
  (`spawn_blocking`), and installing does too.
- **#792: the share extension was signed without its App Group (#811).**
  Caught by @eGGnogSC on TestFlight after #792 merged, not in review: every
  share to Linger from an iPhone failed. The App Group was in the extension's
  entitlements file and in its provisioning profile, but not in its signature,
  because `tauri ios build` signs only the app's own binary with entitlements
  and the export keeps only what each part was signed with. *Missed because*
  `ios.yml` checked that the extension was in the app, with the app's version,
  but not what it was allowed to do, and nothing could run it before a phone
  did. *Changed:* the extension signs itself with its entitlements when the
  build doesn't (its last build phase), and `ios.yml` stops before TestFlight
  unless both the app and the extension are signed with the App Group. The
  share's alert now says a failure apart from something it can't take, which
  had pointed the tester at photo types.
- **#897: new public functions in the iPhone's push code had no doc
  comments.** AGENTS.md asks each public function for one saying why it
  exists. Caught by Greptile. *Missed because* no lint reads it: Rust's
  `missing_docs` sees only what a library exports, and these are in a
  binary's private modules. *Changed:* the comments are in, and the
  question for written rules now names this one.
- **#950 (4 catches): docs left describing the light as it was.** The design
  system's motion rule, its Name section, `docs/performance.md` and two code
  comments still said what a Shimmer did before a change in the same pull
  request. Caught by the fresh review. *Missed because* the rule (docs in the
  same commit) is followed by memory, and a design that changed four times
  outran it. *Changed:* each rewritten in the commit after.
- **#1109: a theme file could hide the words on the main button.** A file may
  set the color a button turns while it's pointed at, and the words on it were
  checked only on the color it has at rest. Caught by the fresh review. *Missed
  because* the rules were written from the colors Linger works out, where the
  two are never far apart; a file sets each by itself. Going through every other
  color a file can set found one more: whose screen you're watching was written
  on the color for behind windows, checked by nothing, and in the light themes
  already a little too faint. *Changed:* the button is checked pointed at too,
  the watched screen sits on a surface words are checked on, and the test reads
  both from the stylesheets.

## Tests written from the case in mind, not from the ways things fail

- **#1100: a pause from before the quiet would have done.** The test that a
  voice comes back after a long mute (#1098) also checks that the listener was
  told of the pause, but took any pause since the call began, so one while
  the call was starting could have passed it. Caught by Greptile. *Missed
  because* a call that starts cleanly has no such pause, so the test looked
  right. *Changed:* it counts from just before the quiet starts, and fails
  when silence doesn't move the clock on.
- **#1093 (2 catches): the list offered after an `@`, kept above a phone's
  keyboard, and what else the rule reaches.** With too little room above the
  box, the list could reach under the status bar; and the iPhone's correction
  for its page sliding went to every menu, though only the list places itself
  again when the page slides back. Caught by the fresh review. *Missed
  because* the tests ran in a browser with no status bar, and drove the list
  alone, not the other boxes the shared rule places. *Changed:* the visible
  part comes from the body, which is padded clear of the phone's bars, and
  only `OptionList` adds the correction (`kit/place.ts`, `View.shift`).
- **#1091 (3 catches): replies that were lost, or crossed, while adding a
  device.** The server made the ticket a new device waits with, so one whose
  first reply was lost had used the code without knowing, and trying again
  told it a stranger had. Cancel after a lost answer left a sign-in nobody
  held. And a look at the code that landed before the reply to Don't allow
  called it a code that had run out. Caught by the fresh review. *Missed
  because* the tests lost the request, never the reply: the server either
  heard or it didn't, and never heard without the app knowing. *Changed:* the
  new device makes the ticket and the same one is told the same thing again,
  Cancel asks once more after a lost answer, and looks wait while a yes or a
  no is out. The fake server can now lose or hold a reply it has acted on
  (`replies`, `tests/fixtures/next/deviceLinks.ts`).
- **#1091 (3 catches): a code that only worked if Settings stayed open.** The
  code on show was kept in the page, so closing the Settings window while the
  phone got the app left nowhere to say yes. Its end was told by comparing the
  server's clock with the computer's. And words pasted in front of the link
  were closed up into the server's address. Caught by the fresh review.
  *Missed because* the tests went to another section and back, in one page, on
  one clock, with the link alone in the box, and nobody walked through what a
  person does in the minutes between. *Changed:* the code is kept on the
  device until it ends (`core/deviceLink.ts`), timed by its own clock, and
  only spaces inside a whole code are dropped. The fake server's clock is an
  hour slow.
- **#1090 (2 catches): two ways a phone signed out from elsewhere stayed
  connected.** Ending a sign-in was written, then its connections closed, in
  the one request, so a caller that hung up in between left the phone
  reading, and asking again answered that it had already ended. And access
  tokens from before the server's update don't name their sign-in, so for
  their last 15 minutes ending it couldn't reach them. Caught by the fresh
  review. *Missed because* every test waited for its answer, and the old
  tokens were tested for still working, not for getting around an ending.
  *Changed:* one function ends a sign-in, whatever ended it, in a task of its
  own that closes the connections even when it had ended already
  (`auth::sign_out`), and a token that names no sign-in is refused, which an
  app answers by renewing. Each has a test that fails without it
  (`tests/sign_ins.rs`). Then Greptile found a third: one connection resumed
  by two of a person's sign-ins at once could be noted as the wrong one's, and
  outlive its own sign-out. *Changed:* only the sign-in that opened a
  connection can resume it, which took the noting away.

- **#1036: a test pressed a button that was about to move.** Three tests
  press "Show the details" on a page whose picture, when it comes, pushes the
  button down; one failed at random on CI for it (#1069). The review gate
  found the third, behind a fixed 1.5 s wait. *Missed because* the search for
  more of them looked at presses right after the page was drawn. *Changed:*
  each waits for the picture, and each failed 8 of 8 with the race forced
  before that.
- **#327: a nightly browser part stopped at its time limit opened no issue.**
  GitHub calls that cancelled, and the report ran only on a failure. Caught
  by the review gate. *Missed because* the report was written for tests that
  fail, not for a job that never finishes. *Changed:* the report runs for a
  cancelled browser part too, and `playwright-image.test.mjs` checks it.
- **#1073 (4 catches): macOS's picker answered, then let go of its listener
  inside macOS's own call to it.** Taking the listener out of the picker,
  and dropping the last hold on it, from inside that call could crash.
  Turning the sound off left macOS capturing it, the Mac test workflow
  didn't run for a change to the Mac's packages, and two comments still
  said only Windows sends from the shell. Caught by the review gate.
  *Missed because* no test can press macOS's picker, and the code was
  written in the order Apple's docs list the steps. *Changed:* the listener
  answers at once and lets go after macOS's call returns; turning the sound
  off turns macOS's capture of it off; `screen-mac.yml` runs on
  `Cargo.toml` and `Cargo.lock`; and the comments name the Mac.
- **#1073 (4 catches): the first round's fixes, half tested.** Nothing
  showed macOS stopped capturing once the sound was off; the Mac's sound
  test passed on a Mac that couldn't share at all; a safety comment and a
  doc comment no longer said what the code did; and `screen-mac.yml`
  didn't run for the screen socket's shapes in `linger-core`. Caught by
  the review gate's second round. *Missed because* the fixes were tested
  for what they turned on, not for staying off or for the runner they ran
  on. *Changed:* the capture test checks the sound goes quiet within a few
  seconds of being off (where any came), the sound test must say yes on
  GitHub's Mac (`screen-mac.yml` says it's that Mac), both
  comments say what's true, and the workflow runs on
  `crates/linger-core/src/screen.rs`.

- **#1067: the fan test promised "between words" and measured after the
  talking stopped.** In the pauses between words the fan comes out about 36
  dB under the voice, not the 42 to 45 of the long silence at the end.
  Caught by Greptile. *Missed because* the silence at the end was the easy
  place to measure. *Changed:* the test measures the pauses between words
  too, which main's code fails (25.5 dB).

- **#1067 (4 catches): the noise clean-up's 6 dB of headroom, tested only
  for what it was for.** Taken before the echo canceller, it hid a
  microphone clipping on loud speakers from it, since it looks for samples
  at the very top. Moved after it, the comments still said nothing clipped
  on the way to the limiter, which held only with levelling on, and that a
  failed piece was heard once. Caught by the fresh review. *Missed because*
  the headroom was tested against a loud voice being flattened, not against
  what else reads the level. *Changed:* it's taken at the end of the first
  `sonora`, a test checks nothing turns the microphone up or down before
  the echo canceller, and the comments say where it clips.

- **#1051: a full-screen video on Android, tried in one theme.** In
  Daylight the bars swiped back over the video kept the page's dark icons,
  lost on the black. Caught by Greptile. Checking it showed the video itself
  kept Daylight's light gray ground, border and corners in full screen.
  *Missed because* every emulator check ran in The door, the theme the app
  opens on. *Changed:* the bars' icons over a video are light in every
  theme, chosen by a class `FullScreenTest` drives, and the video drops its
  message look in full screen, which `next-chat-parity.spec.ts` checks in
  Daylight.

- **#1039 (4 catches): the Windows share, tested only with pictures
  coming.** Before the first picture (a minimized window sends none), the
  share's loop woke at once, again and again, and kept a core busy, as it
  did while a preview copy came back; a frame an encoder handed back with no
  time froze the share; a window that had asked before another window's
  share failed went through the app once more; and the Store package lacked
  the permission that leaves Windows 11's yellow border off, which the docs
  promised. Caught by Greptile (the loop) and the fresh review. *Missed
  because* every test shared a screen whose pictures kept coming, from the
  download's build. *Changed:* the loop counts only work it can do, and an
  unstamped frame takes the oldest picture's time, each with a test that
  fails on the old code; the app refuses at once after a failure; the
  Store's manifest declares the permission.

- **#1036 (5 catches): a share's details line got things wrong that its
  tests never reached.** It counted frames still inside the encoder as
  skipped by it; after the server moved a watch to another share in the
  same format, it lost the format's name; frames that came between asking
  for another share and the server showing it were counted for the new
  one; and a share started again, with an ending between or without one,
  added onto the old numbers. Caught by the fresh review, in three rounds.
  *Missed because* the count's test set the totals for a finished second,
  never with a frame still being encoded; the browser tests switched shares
  only by asking, answered at once; and the watch guessed that a share's
  name tells one share from the next, which a share started again breaks.
  *Changed:* a frame is counted as skipped once a later one comes back, and
  the watch counts afresh each time the server says what it's showing, and
  nothing before, each with a test that fails on the old code.

- **#1019: a password shown in Settings stayed shown after it was changed.**
  Going back to dots hung on the form's send, but Settings' password block
  had no form, so after "Password changed" the emptied box showed the next
  password typed there in letters. Caught by the fresh review. *Missed
  because* the hiding was tested where a form sends (signing in), and
  Settings' test stopped at the boxes being empty. *Changed:* the block is a
  real form, and its test checks the box is back to dots after a change.
- **#1016 (6 catches): "Couldn't load that message." tested on one jump at a
  time.** An older jump that landed late cleared a newer jump's line; a
  board's jump showed it after a sign-out; one that missed while another tab
  showed greeted the person with it later; and a message held for another
  room took a board to its list with the line, though nothing failed to load.
  The fix for the third then dropped a miss quicker than its tab could show.
  And a board's lookup that failed after a fresh `ready` showed the line on
  the reloaded board, the session read when the failure came. Caught by the
  fresh review, in two rounds, and Greptile. *Missed because* each test asked
  one jump and watched it land, in the tab on screen, in one session.
  *Changed:* the room's jump lands only if it's still the newest ask (tested
  with `?aroundslow=<id>`, one hit's refusal slow); only the tab showing or
  about to show is told (leaving it tested with `?aroundslow`; a miss
  beating its tab to the screen only read, as the test page can't make one);
  a jump says a miss only in the session its read was asked in, which covers
  a sign-in gone (`tell`, tested by starting the session over while a slow
  lookup is out, `?slowlink`); and a message not on the board is left alone,
  as before. *Then* #1017 moved the line onto the history it landed in, in
  the store, which replaced the tab, showing and session checks: whatever
  replaces that history lets go of it. Two of the rules above were reversed
  on purpose (SPEC §4.12): a miss in a room's tab not on screen says so when
  the person comes back, and a board's lookup that fails after a fresh
  `ready` says so on the reloaded list, as the jump didn't land either way.
  Coming back to a board's post the same way was built too, and dropped:
  five review rounds in a row found something in it, all from one
  assumption, that the visit could wait for the post's own answer and then
  decide what its history needed. Each fix moved the gap, so a post now
  lets go of the line and is visited as before. Opening it afresh at
  your place even while the jump's page was still trying was tried too, and
  let that jump land seconds later.

- **#980 (11 catches): the tab row's wheel and arrows, tried only on the
  plain case.** Four in the first round: the right arrow stuck on a tab
  wider than the room between the arrows; the wheel scrolled the row under
  a tab held but not yet dragged, whose places were measured at the press;
  two quick arrow presses brought in one tab, the second measuring the row
  mid-glide; and the arrows didn't come when the tabs grew with the strip
  the same size. Seven more in the next two rounds, six of them in code
  added to make the wheel and a drag work together (a press that never
  ended blocking the wheel, a drag landing where it wasn't let go, a dragged
  tab pushing the row into empty space, other scrolls moving it), and one
  where lining up a too-wide tab by its end hid its name. Caught by the
  fresh review. *Missed because* the tests used one window width, tabs of
  one size, one press at a time and no drag, and a wheel meeting a drag is
  two things at once. *Changed:* an arrow shows a too-wide tab's start,
  then its end, and moves the row at once, and each tab's size is watched,
  each with a test in `kit.spec.ts`. The drag code went back to main's (Matt's
  call): a wheel ends any press or drag. Main's own drag bugs the rounds
  turned up (a press let go off its tab is never forgotten; other scrolls
  during a drag) are listed in the pull request, not fixed.

- **#919 (3 catches): the chat panel's first fix for a start still opening
  made things worse.** Folding the docked chat cancelled through a recorder
  already let go of, an earlier start's late answer cleared a newer one,
  and on a phone a microphone given after Discard stayed open. Caught by
  Greptile, and reverted there. *Missed because* the change came from a
  fresh review's finding, late, with no test: nothing could hold a
  microphone opening. *Changed:* in #920 each start is its own object and
  only the current one's answer counts; the recorder's own clean-up calls
  off what's starting before it goes; the shell hands each start its number
  (`clip_ticket`) and keeps per window the highest called off, refusing any
  start at or below it, a reload or close calling off every number handed
  out until then, so nothing compares clocks and a late cancel can't take a
  later recording; on a computer a start waits for every
  cancel, stop and start before it, so the shell hears them in order and
  opens one microphone at a time; every phone start stays
  in the tap (#687); and the phone's recorder lets go of a microphone given
  late. The parity fixture holds a start until a test opens it
  (`?holdmic`, and `?holdcancel` to hold a cancel's answer) and can take the page away (`unmount`); a browser test of each
  case fails without the fix.
- **#923: the phone recorder's own fix for a start while the last stop
  finishes had no test.** Each start got its own recording, which its
  encoder writes into, so a stop still flushing hands back its own sound,
  but nothing held a flush while another start recorded. Caught by
  Greptile. *Missed because* the phone's panel can't reach that order
  (another room takes the conversation away, which calls a recording off),
  so the tests went through the panel and never got there, and the change
  came from a fresh review's finding, checked by reading. *Changed:*
  `tests/fixtures/page-recorder.ts` drives the recorder on its own, and a
  browser test holds the encoder's flush while a second recording runs; it
  fails when a stop hands back the current recording. The question on going
  wrong partway now says to drive a part on its own when no screen reaches
  the order.

- **#918 (2 catches): the review gate took a flag's value for a flag, and
  missed `--auto` after a body.** A body saying `--repo=other/project` read
  as another repository, so the change went unreviewed; `-Hother` wasn't
  seen as a branch; and `gh pr merge 5 --body "$(cat m)" --auto` stopped
  reading at the body, after which `--auto` could merge later pushes.
  Caught by Greptile, after the gate had reviewed itself twice. *Missed
  because* the table of commands had each flag written plainly, never a
  value that looks like one, nor a flag after a body. *Changed:* `parseWords`
  reads each flag with its value in all four spellings, a merge or ready
  must be readable whole, and the table has bodies that look like flags.

- **#935 (2 catches): the review gate's reader ended a here-document where
  bash doesn't, and the fix was slow on a long one.** In an unquoted here-document bash joins a line ending in a
  backslash to the next before comparing it with the end word, so
  `EO\` then `F` ends `<<EOF`, and a merge on the next line runs. The
  reader compared each line as written, took the merge for part of the
  here-document's text, and let it through unreviewed; main's gate had
  stopped it. Caught by Greptile, after 24 rounds of the gate's own review.
  *Missed because* the tables had here-documents with plain end words, and
  the comparison with main's gate only runs the commands in the tables.
  *Changed:* the reader joins continued lines before the end-word check
  (`readHeredocs`), and the tables have the continued end word, quoted and
  unquoted, with `<<-`. Greptile then found that the first fix re-read the
  whole joined line after each piece, so 10,000 continued lines took
  3 seconds: each piece is now looked at once and joined at the end, and
  the long-input test has 50,000 continued lines, which hit its one-minute
  limit before.

- **#912: the microphone test played half of a long recording, listened
  past its limit, and blamed the wrong microphone.** Three of Greptile's
  four on it. The recording went to the speakers as one of Linger's sounds,
  which are cut at four seconds, so an eight-second test played its first
  four. The limit counted frames, and an unplugged microphone gives none
  for the twenty seconds its worker tries to get it back, so "Listening"
  could last that long. And a microphone that's listed but won't open is
  stood in for by the default, as in a call (#398), so the test could hear
  nothing from the default and tell somebody to unmute their headset.
  *Missed because* each test fed it the easy case: a stand-in speaker with
  no ceiling, a stand-in microphone faster than a clock, and a microphone
  that opened. *Changed:* a recording has its own way to the speakers,
  played whole (`Speaker::recording`), tested through the real queue and
  through `Sounds`; the listening ends by the clock as well as by the
  count, tested with a microphone that never answers; and what's said
  carries whether the default stood in (`Said`), which Settings says first.

- **#910: a stream on the default in place of a device that's gone didn't
  follow the default.** "System default" follows the desktop's default when
  it moves, and whether to follow was decided by whether a device had been
  picked, not by whether the stream was on it. A device picked and not
  there any more, or there and refusing to open, puts the stream on the
  default with a name still picked, so it stayed on the old default. On
  Linux that was everybody who'd picked a device before: the names changed
  with #905. Caught by Greptile. *Missed because* the tests followed a
  default nobody had picked anything over, and a named device that opened:
  the two cases in mind, not the fallbacks between them. *Changed:* `find`
  says whether what it found is the device named, `or_default` hands back
  the default it fell back to, and `on_the_one_picked` is the one place the
  two meet, with a test of each. The check on real streams opens a
  microphone and speakers by a name that isn't there and counts the
  watches started (none without the fix), then moves the default and hears
  both follow. Counted as well as heard, because PulseAudio moves such a
  stream by itself, so there the sound arriving proves nothing; PipeWire
  doesn't.

- **#909: the echo canceller was told the average of the two speakers.**
  A shared screen's sound is stereo, and what's opposite in the left and
  the right averages to silence while both speakers play it. The microphone
  hears one speaker more than the other, so it came back into the call, and
  a canceller told "nothing played" let it through. Caught by Greptile.
  *Missed because* every test played the same sound in both speakers, where
  an average is the sound. *Changed:* what's played is kept and told with
  its left and its right (`Played`, `Cleaner::played`), and a test plays a
  sound opposite in the two, heard more from one: averaged, its echo comes
  out as it went in (−30.5 to −30.7 dBFS); told both sides, 30 dB or more
  down. `mix_all`'s test keeps a stereo screen sound's two sides apart.

- **#903: the check that a shipped build reaches https only passed `*`.**
  It listed the plain-http sources it refused (`http:`, `ws:`, `http://…`,
  `ws://…`), so `*` or a host with no scheme, which a policy can also use to
  let plain http in, got past it. Caught by Greptile. *Missed because* I
  wrote the refusals from the forms I thought of, not from every form the
  policy language has. *Changed:* `tests/csp.rs` checks `connect-src`
  against a fixed list of what's allowed, and a second test feeds it `*`, a
  bare host, a wildcard host and the plain schemes; with the old refusal
  list it fails on `*`. The question about checks taking every form is now
  asked of tests too.

- **#894: a room's notification choice that failed said nothing.** The held
  sheet closes as you choose, and the answer, a problem in words, was
  dropped, so offline the old choice simply stayed. Caught by Greptile.
  *Missed because* the browser test only made choices the server took.
  *Changed:* a refused choice says so where it was made, with Try again,
  and the test fixture refuses the first change on `?pushfail`.

- **#870: the log meant to show the blocked download started after it.**
  `nsurlsessiond`'s lines were added to `trustd.log` so each run would show
  the revocation list download failing, but the log starts after the server
  and app builds, and the phone boots before them, when that download is
  first tried. Caught by Greptile. *Missed because* I checked the log
  against the order of the steps as written, not against when the phone
  starts doing things, which is at boot. *Changed:* the lines kept since
  boot (`log show`) go into `trustd.log` first, and the stream adds to
  them; `scripts/ios-flows.test.mjs` fails without either.

- **#856: the shell's voice.leave, when iOS let go of the window, could be
  lost.** A connection between sockets drops what it's sent (`Handle::send`
  says so: the page re-states what matters once it's back), and then
  resumes the same session, voice seat and all, with no page left to leave
  it. Caught by Greptile. *Missed because* the tests and my answer to the
  partway question assumed a connection that's up; I wrote that a server
  without one would end the session anyway, and it resumes. *Changed:*
  `Handle::leave_voice` keeps the leave until the session is back, and an
  integration test asks for it on a fresh socket the server hasn't taken
  yet and hears it right after `resumed`.

- **#862: the certificate service's log started too late to explain a
  stall before the flows.** Its lines went into `app.log`, which starts
  with the flows, so a stall in the warm-up (the step before, where #848 had
  shown up) left no log, and "skipping update" from its restart could be
  missed. Caught by Greptile. *Missed because* the log was added for the
  stall that had happened, in the flows, not for every step that checks a
  certificate. *Changed:* `trustd.log` is kept from before the setting and
  the restart to the end of the run, and `scripts/ios-flows.test.mjs` fails
  if it starts after them.

- **#859: the check for fakes on `navigator.mediaDevices` read one line at
  a time.** A call split over lines, which is how a formatter writes
  `Object.defineProperty(...)` with an object in it, passed. Caught by
  Greptile. *Missed because* the table of forms had every way of writing
  it on one line, and none spread over several. *Changed:* it reads the
  whole file and reports the line each match starts on, with the split
  forms in its table.

- **#860 (2 catches): the simulator's "driver died" step cleared Linger
  when it couldn't.** It said "re-run once" when the app in front wasn't
  known, and when Photos was in front, though Linger's share window runs
  inside Photos' screen. Caught by Greptile. *Missed because* the cases
  tried were the one that happened (Photos, share window not open) and
  Linger in front, not what the step couldn't see. *Changed:* it reads
  `app.log` for the share window too, and says to re-run only with Linger
  ruled out on both; unknown either way asks for a look.

- **#849: the simulator's https front named a request only once it ended.**
  A request still waiting for the server when the run stopped looked like a
  connection that never sent one, the very case the log was added to tell
  apart (#848). Caught by Greptile. *Missed because* the tests followed
  requests to an end (answered, refused, given up on), never one still
  going. *Changed:* each request is logged as it arrives too, and the test
  of a request the app gives up on checks it was named before anything
  ended it.

- **#802: a test of stopping a wait stopped it before the wait began.** The
  upload test aborted inside `onWaiting`, which runs before `pause` has a
  timer or a listener, so only the "already stopped" check ran, and it would
  have passed with stopping a running wait broken. *Missed because* the
  quickest place to stop the file was the callback that announces the wait.
  *Changed:* a second test stops it two seconds into a running wait and
  checks it isn't asked again, the slot is given back and the timer is
  cleared; it fails with the wait's listener removed. The rule from #792 now
  says partway means while the wait is running.

- **#792: a share turned down while its files were read was sent anyway.**
  The pick went on to the conversation once the read finished. *Missed
  because* every test went straight through. *Changed:* the list keeps the
  share its sheet shows, and a pick that finishes reading checks it's still
  that one; a browser test closes the sheet partway. Rule: anything a person
  can stop or overtake while it waits is tested interrupted
  (`docs/testing-strategy.md`).
- **#792: a second share while the first was read could mix with it.** The
  shell looked the inbox up afresh for every file, so the second share's
  bytes could go under the first's names, and "done" deleted the second.
  *Missed because* as above. *Changed:* asking takes the share, moving it
  aside under an id that reading and deleting name, with a shell test of a
  share arriving mid-read and a browser test of the sheet it brings
  (`shared.rs`).
- **#792: a copy the phone stopped partway stayed.** Start-up cleaned the
  inbox but not `shared-incoming`. *Missed because* the sweep test had only
  an inbox in it. *Changed:* the sweep deletes a stopped copy and old taken
  shares, tested with all three.
- **#792: a file left out of a share went without a word.** *Missed
  because* the tests read all of a share or none of it. *Changed:* why goes
  with the files and the box says it, with a browser test where one of two
  can't be read.

- **#758: a download cut off half way.** The retry test dropped a
  connection before any bytes went, never part way through. *Missed because*
  the cases were the failure that happened (a slow connect) and a few like
  it. *Changed:* a cut-off case in `scripts/appimage-fetch-test.sh`. Rule: the
  ways a network fails, each tested (`docs/testing-strategy.md`).
- **#763: only the first `curl` on a line was checked**, and a pipe needed
  spaces around it to count.
- **#763: a health check writing to a quoted `"/dev/null"` failed the
  check.**
- **#763: an attached output name (`-otool.jar`) and a `1>` redirect
  slipped past.** Three rounds on one check: *missed because* its tests were
  the commands it was written for, not every way to write one. *Changed:*
  the line is split as the shell splits it, and the table of tricky commands
  in `scripts/workflow-downloads.test.mjs` grew with each. Rule: a check that
  reads code or commands starts from that table (`docs/testing-strategy.md`).
- **#771 (6 catches): the docs path check (#770) had three holes, then three
  more.** A directory deleted whole left its names unread, since the
  directories were read from what was there. A missing file name with spaces
  was reported cut at the first space. And links in angle brackets, which
  `docs/development.md` uses for the artwork, weren't read. *Missed because*
  the same gap as #763: its tests were the forms the docs used that day.
  *Changed:* the directories are written out, with a test that a new one is
  added; a spaced name is read whole; angle-bracket links are read. Closing it
  turned up two more forms nobody had flagged, reference links and the
  README's HTML tags, read now too. The rule now names a language's forms, not
  only its spacing. A second round found more of both: HTML attributes quoted
  with `'` or not at all, and a reference link's target on the next line,
  still unread; and the test that every top-level directory is listed counted
  a local server's `data/` and an editor's `.vscode/`, failing `check.sh` on a
  clean branch. *Changed:* every link form is read by one function from one
  table (`linkTargets`, 15 forms, a link's title among them, which nobody had
  flagged), and the directories compared are the ones git tracks. Adding forms
  one review at a time was the gap itself.
- **#807: the overview docs check passed over SQL it couldn't read.** Its
  schema reader matched bare table names only, so a migration making
  `"quoted"` (or `main.x`, or a `TEMP` table) would have added a table the
  check said nothing about; an `ALTER TABLE` on a table it hadn't seen was
  skipped the same way. *Missed because* the same gap as #763 and #771: its
  tests were the forms our migrations use today, though the rule already
  said every form. *Changed:* quoted names are read, and any statement that
  changes the tables in a way the reader can't follow fails the check,
  naming it. A reader that can only fail loudly can't hide a form nobody
  listed, so the rule now says so too.
- **#807: dot-directories escaped the layout check.** It said every
  top-level directory and left out `.github/` and `.cargo/`, which the
  README didn't list. *Missed because* the exception was written into the
  code and not into its tests or its promise. *Changed:* they're checked
  like the others, with a test that `.github` is among them, and both
  layouts list them.
- **#831 (3 catches): the release check (#828) passed over three ways to reach
  a release.** A script's JavaScript calling `gh api …/releases -f …` wasn't
  counted, though gh sends a POST once it's given a field, and the shell form
  was. A repository action that used another of ours wasn't followed into it.
  And a script named through a folder variable
  (`"$GITHUB_WORKSPACE/scripts/apt-install.sh"`, in our own apt-install
  action) wasn't read at all, and said nothing. Caught by Greptile. *Missed
  because* the table of tricky inputs listed how each command is written, not
  how the code running it is reached: one level of calls, and paths written
  plainly. *Changed:* gh's words from JavaScript are read by what they send,
  as the shell's are; actions are followed however deep; a path through
  `$GITHUB_WORKSPACE`, `$PWD` or `$GITHUB_ACTION_PATH` is read, and through
  any other variable it fails, naming it. Tables for each in
  `scripts/release-draft.test.mjs`, and the rule in `docs/testing-strategy.md`
  now names how code is reached as a form too.
- **#833: the record's reader passed over entries two or three spaces in.**
  It took any list item indented two spaces or more for a point under the
  entry above, but Markdown starts a list up to three spaces in, so
  `  - **#796: …**` would have gone uncounted, and an indented check in
  `pr-questions.md` unread. Caught by Greptile. *Missed because* the table of
  forms listed every list marker but not where a line can start, and the
  reader had a quiet path: an item it took for a point was skipped. The fifth
  round of this gap (#763, #771, #807, #831), in the pull request that added
  the questions: its own question asked for every form, and the answer
  listed the forms thought of. *Changed:* both docs read their lists through
  one `listReader` (`scripts/pr-questions.mjs`), where every list item is an
  entry, part of the one above, or a failure naming its line; an indented
  item that looks like an entry fails rather than being guessed at, with a
  table of line sequences in its test. The question, and the rule in
  `docs/testing-strategy.md`, now say to leave a reader no quiet path.
- **#850 (2 catches): the pin readers each had a form they passed over.**
  `patches` (`scripts/tauri-versions.mjs`) read `[patch.crates-io]` only as
  written, so the same section written `[patch."crates-io"]`, which Cargo
  reads alike, gave no pins, and nothing checked them. The nightly release
  finder (`scripts/upstream-fixes.mjs`) read the first page of tags only,
  and stopped at the newest release without the fix, so a release on the
  second page, or from an older line, was missed. Caught by Greptile.
  *Missed because* the readers were tried with the forms in Linger's own
  file and the order GitHub happens to list tao's tags in today, not with a
  table of what TOML and GitHub allow. *Changed:* the section is read in
  every TOML spelling, and any other patch form fails; every page of tags is
  read and every release asked, oldest first, with tests of each.
- **#846: the keep-rule reader counted any `-keep` as keeping a class
  whole.** `-keepclassmembers` and `-keep,allowobfuscation` let the class
  be renamed, and Rust finds it by name, so a weakened rule passed the check
  that every crossing is kept. Caught by Greptile. *Missed because* the
  forms tried were the ones in the file, not the ones that look the same
  and mean less. *Changed:* only `-keep class <name> { *; }` counts; a
  table of weaker rules doesn't.
- **#841 (2 catches): two readers in the Tauri 2.12 checks still had quiet
  paths.** The lockfile reader (`scripts/tauri-versions.mjs`) passed over a
  section it didn't know and an entry with no version, so a misspelled
  `dependencies:` dropped every plugin in it and passed. The iPhone flows'
  order reader (`scripts/ios-flows.test.mjs`) took a `flowsOrder` under any
  key, not only `executionOrder`. Caught by Greptile. *Missed because* the
  question for this kind was asked before the pull request opened, and the
  answer checked the lines inside the sections it read, not the sections
  and fields it skipped: the next pull request after #833's catch, with the
  lesson written down. *Changed:* both read only what they know and fail on
  the rest, with tests of each case; the question now asks for every skip
  to be listed and justified.
- **#774: an open volume card held its own level until it closed.** A change
  made in the voice bar or another window didn't show on it, and its next
  step undid that change. *Missed because* the tests only ever changed a
  level from the card itself. *Changed:* once the list window answers its
  step, the card follows the shared level again, and an answer to an older
  step doesn't count; a test answers late and changes the level elsewhere
  (`next-chat.spec.ts`). Rule (#776): a value shared between windows is
  tested changing in another window while it's showing
  (`docs/testing-strategy.md`).
- **#774: a second chip's card kept the first one's state**, in the voice
  bar since #423 as well as the new strip. Its slider didn't get the
  keyboard, and a refusal to take somebody out stayed on it. *Missed
  because* every test opened one card and closed it. *Changed:* each
  person's card is its own (`key`), with a test in the strip and in the bar
  going straight from one chip to the next. The person cards were already
  keyed; these two were the only ones that weren't. Rule (#776): a card that
  opens from one of several things is tested going straight from one to the
  next.
- **#774: the phone's sheet ran off a phone held sideways.** Everyone,
  nine and a half rows and a search box, was taller than the screen, so the
  search box and Close went off its top. *Missed because* every phone test
  uses one upright screen. *Changed:* a sheet is never taller than the screen
  and its names scroll, with a test held sideways
  (`next-phone-voice-room.spec.ts`). The gap was a second copy: the phone
  had three ways of rising from the bottom (a menu, the report form and this
  one), each setting its own height, and the new one forgot. *Changed*
  (#776): every sheet rises in the kit's one `Sheet`, which sets the height
  for all of them, and one kit test opens a menu, a card and a plain sheet on
  a short screen. Rule: a phone screen is tried held sideways.
- **#780: a Text size chosen while storage refused showed but didn't
  apply.** `saveTextSize` promised the session would still get the choice,
  but `followTextSize` reads it back with `loadTextSize`, from storage, which
  still held the old size or nothing. *Missed because* every test saved with
  storage working. *Changed:* the phone keeps its choice in memory too, read
  before storage, with a test where storage is full and one where it's gone
  (`appearance.test.ts`). Interface size and the other Appearance choices
  make the same promise on a computer, where the windows that apply them
  read storage too; keeping it there needs Settings' announcement to carry
  the choice to them.
- **#784 (3 catches): keeping a refused choice in step across windows had
  three holes.** #782's first fix kept the Appearance choices storage refused
  in each window's memory and passed them between windows. A window reopened
  while storage refused grew again each time, since the size it was grown for
  went with the page; a window opened while Settings announced one choice
  dropped the list's others; and Settings opened as the list's answer came in
  showed the old choices. *Missed because* the tests opened each window once
  and had every answer arrive in one order. *Changed:* nothing keeps choices
  in step between windows. A choice storage refuses isn't made, and Settings
  says so (#782), so every window reads one place, storage.
- **#796 (5 catches): a card opened from a cut topic had five holes.** A topic
  taller than the window lost its end; the card stayed where it opened when
  the window narrowed; pressing the words again closed and reopened it; words
  a late font cut stayed plain, with no button; and words that changed under
  an open card were taken over by it. *Missed because* the tests used one
  window size, a topic that fitted in the card, one press, fonts already
  loaded, and nothing changing while it was open: the case in mind. *Changed:*
  a test for each, failing before its fix (`next-chat-window.spec.ts`). Rule:
  a card is tested with words taller than the window, the window resized while
  it's open, its opener pressed again, and what it shows changing under it
  (`docs/testing-strategy.md`).
- **#814: a wait for the app's page didn't check that the app was still
  running.** The Windows checks' wait for WebView2's port failed at once on
  an app that exited; the wait for its page after it never had, so a crash
  then would have read, 90 seconds on, as a page that never came. *Missed
  because* each wait was handed its own checks, and the page's was written
  from the case of a page that's slow, not an app that's gone. *Changed:*
  `whileRunning` in `client/scripts/webview2-wait.mjs` makes one wait per
  app that always checks it first, and every wait in the four checks is
  that one; `webview2-wait.test.mjs` has an app quit during a page wait.
- **#819 (2 catches): a card with its one control taken away left the keyboard
  behind it, and a list of names stayed buttons.** On an iPhone, which lost
  its per-person volume, the host's card had no slider, and its focus still
  looked only for one; and the names in everyone's list kept the kit row's
  button though nothing happened to them. *Missed because* the tests were
  written from what the iPhone shows, not from what a keyboard or a screen
  reader meets there, and the kit's Row had no form without a button.
  *Changed:* the card focuses its first control, whichever it is; a Row with
  nothing to do is text, not a button (`docs/design/system.md`, Row), which
  mends the people card's names too; the iPhone tests check the focus and that
  no name is a button.
- **#877: a Docker command with the word in quotes passed the new rule.** The
  check that a workflow runs no Docker directly (#874) needed a space right
  after `docker`, so `"docker" run` and `'docker' pull` went through. Caught
  by Greptile. *Missed because* the table of forms had a whole command in
  quotes, not the one word, the same gap as #763. *Changed:* the forms are in
  the table in `scripts/workflow-downloads.test.mjs`, with a path, a
  substitution and a variable for the command.
- **#877: a test's own wait had no end.** The Ctrl-C test polled for the first
  download, so a script that exited before one would have kept it, and the
  `rules` job, waiting until the job's limit. Caught by Greptile. *Missed
  because* each way the script was broken on purpose still reached the
  download. *Changed:* the wait ends when the script does, broken on purpose
  to prove it, and "Would each new test fail with the code wrong?" asks about
  it in `docs/pr-questions.md`.
- **#880: a comment after `commands:` hid the waits under it.** The new
  check that a wait after another has time of its own (#878) found a nested
  list by comparing its line exactly, so `commands: # each time` skipped the
  list and its waits. Caught by Greptile. *Missed because* the table of
  tricky inputs had braces, a list at the wrong depth and a missing timeout,
  but not a comment after a property, which YAML allows on any line.
  *Changed:* `scripts/ios-flows.test.mjs` reads a property with a comment
  after it, tested on `commands:` and `timeout:`, and question 8 in
  `docs/pr-questions.md` asks what may follow a thing on its line.
- **#880: the wait check started each nested list afresh.** It checked the
  waits inside a `runFlow` or `repeat` only among themselves, so a wait
  inside a `runFlow` with `when:` and one after it, on the same clock,
  passed. Caught by Greptile. *Missed because* each nested list I tested
  started with a tap, which hid the boundary. *Changed:* the clock carries
  into and out of what a `runFlow` or `repeat` runs, a `runFlow` with
  `when:` is followed both ways, and a repeat's second time round starts on
  its first's clock, each with a test across the boundary. Question 8 asks
  where a reader forgets what it knew.
- **#883: Done went from every screen, and what replaced it came to one.**
  Hiding iOS's bar over the keyboard took its Done from every field, but the
  finger that puts the keyboard away instead was wired into the
  conversation alone. Search opens with its box typing and had no way left
  to put the keyboard away. Caught by Greptile. *Missed because* the change
  was built and tested from #881's case, the message box, and nobody listed
  the other screens with a field. *Changed:* it's on the whole page
  (`main.tsx`), so no screen can be left out, and a tap on a control is left
  to the control. "Is each screen tried at its limits?" in
  `docs/pr-questions.md` asks about every screen a change reaches.
- **#890 (2 catches): a slow relay could pile notifications up, and a relay
  address with a query sent them to the wrong path.** Each hand-off to the
  relay had ten seconds, but the wait for one of its eight turns had no
  limit, so behind a slow relay every later notification waited, to arrive
  late. And `LINGER_PUSH_RELAY` took a query or a fragment, which the
  `/send` added after it landed inside. Caught by Greptile. *Missed because*
  the relay tests were one that answers, errs, isn't there or hangs one
  request, never one too slow for everybody behind it; and the setting's
  tests tried bad schemes, not the other parts of an address. *Changed:* a
  message's notifications are handed over within 30 seconds, waiting
  included (`PUSH_SEND_WITHIN_MS`), or dropped, with a test of a relay that
  holds everything; the setting refuses a query, a fragment or a password,
  and `/send` goes on through the address's own path, each with a test.

- **#891: one phone's send limit could be had again by spelling its token
  differently.** The relay counted the token as written, and read it
  leniently: padding, spaces, and `+` for `-` all opened the same token, each
  with an allowance of its own. Caught by Greptile. *Missed because* the
  limit's test sent the same token each time, the case in mind, not another
  spelling of it. *Changed:* a token opens only as the relay wrote it, and
  the limit counts the phone's address once it's open, so every token for one
  phone shares one allowance; a test sends two tokens for one phone and six
  spellings of one.
- **#950 (6 catches): a Shimmer name's light tied to the name being drawn.**
  It crossed when the name appeared, and the list draws a name again whenever
  the layout around it changes shape: a name reused for somebody else, a
  folded server's line reordering or switching between a room and voice, the
  voice dock growing past its seats, Watch moving the sharer's name, and a
  mouse's crossing coming back with a name lit again. Caught by the fresh
  review, one layout a round, three rounds running. *Missed because* the tests
  drew each name once and never changed the layout around it. *Changed:* at
  the third of a kind (AGENTS.md) the design changed: the light is the
  person's arrival (`lib/arrivals.ts`), the same for every name of theirs, so
  a rebuild can't cross one; a test rebuilds a folded line mid-crossing.
- **#950 (3 catches): tests against a light that now ends.** Two tests could
  miss the 12 seconds a crossing lasts on a slow machine, one was loosened to
  accept no light at all, and one fix came without a test. Caught by the
  fresh review. *Missed because* the tests were written while the light never
  ended. *Changed:* they hold the bands still and have the people they look at
  arrive just before; the fix has its test.
- **#967 (4 catches): the desktop's kept theme, written for the write that
  works.** A failed write was never tried again, a write cut short could
  empty the file, two writes after a page reload could finish in the wrong
  order, and Windows won't move a file over one a virus scan holds. Caught by
  the fresh review, one round after another. *Missed because* the file was
  written for the case where writing works, and each fix was written for the
  failure just named. *Changed:* the newest theme is written in turn, beside
  the file and moved over it, only when it changes, with a plain write on
  Windows once the new words are whole; a refusal goes back to the page.
  Later rounds kept finding rarer failures, so it stopped there and the rest
  is under the pull request's *Found along the way*.
- **#971: a stand-in that failed the same way as the bug.** With no Linger
  server, the plain-http flow needed something answering plain http, so an
  app that allowed it would reach it. A plain file server sends no CORS
  headers, so the page's request would fail there too, with the same
  "Couldn't reach" the flow waits for, and the flow would pass either way.
  Caught by the fresh review. *Missed because* the stand-in was checked for
  answering, not for answering the way the real server does. *Changed:* it
  answers every request with the server's CORS headers, so an app that
  allowed plain http would get an answer and say something else.
- **#1066 (2 catches): on a Mac, a conversation's own title bar style
  outranked the Mac's.** The Mac's room for Apple's buttons was one rule on
  the kit's title bar, and a conversation's bar has rules of its own that
  win: in a window of its own its name started under the buttons, and
  beside the list the reset for its tabs used the kit's inset, not its own
  0. Caught by the fresh review. *Missed because* GitHub's Mac has no server,
  so the Mac check's screenshots show only the sign-in window, never a
  conversation's window or the list unfolded. *Changed:* a conversation's bar
  has its own Mac rule (`ChatView.css`), and beside the list it starts at 0.
- **#1101 (15 catches): a failed update that nobody was told about.** Who pressed
  Restart now was known only to the one try it started. It was forgotten when
  the try waited for voice, when Linger was already restarting by itself, and
  when the foot had no line to say it on (a release's first day, or after Not
  now). Joining voice at the wrong moment left it saying it was under way, and
  one release's failure was said of the next. A full temporary folder also ended
  a .rpm update that would have fitted elsewhere, and the folder it went in was
  open to others on the computer. A press in the tray with the list hidden
  showed nothing till the installer, and Settings opened partway offered the
  button again. The last, a press during Linger's own restart leaving the
  installer hidden, was accepted. The fixes for those brought four more: where it
  was pressed and how the list was then, both kept and both gone stale, and
  Settings asking before it was listening, or being told what was true a moment
  ago. Caught by the fresh review in three rounds and by Greptile. *Missed
  because* each test pressed once, with the line there and nothing else going on,
  and each fix kept one more thing about the press. *Changed:* the one thing kept
  is that somebody pressed, until it's answered. How the list is, and what was
  last said, are read when they're needed.
- **#1108: a list that lost its height limit the second time it was placed.** The
  theme list takes its limit off to measure itself, then asks React to put it
  back. React writes a style only when its value changes, so placed again with the
  same room (the window made wider, or a scroll elsewhere) the limit stayed off and
  the last themes hung below the window. Caught by the fresh review. *Missed
  because* the test scrolled the page, which changes the room each time, and never
  placed the list twice with the same room. *Changed:* what's taken off to measure
  is put back in the same step, and the test makes the window wider and nothing
  else. The fix for less room then asked whether the chosen theme had been in
  sight to the exact pixel, which at 125% or 150% scaling says no to one that was:
  it's given a pixel either way, and the test starts a few pixels off.
- **#1109 (2 catches): a theme kept under a second name.** Where "Lake" is taken,
  a theme is kept as "Lake 2". A long name was cut to make room for the number by
  characters, which could leave half of a joined emoji: a name the reader
  refuses, so the theme had vanished as soon as it was kept. And a file opened
  again was looked for by the name in the file only, so "Lake 2" never knew its
  own and each time added another. Caught by the fresh review. *Missed because*
  the tests cut a name of 32 x's, and opened a file again only where it had kept
  its name. *Changed:* a name is cut a whole letter at a time until it's one that
  can be read back, tested with emoji and joined letters cut at every place, and
  a theme is known by the name it was given here too.
- **#1110 (4 catches): the theme maker, away from the way it was tried.** Its page
  stays in the last colors that could be read, so there's always a way back, but
  forgot them when you looked at another section and came back, and wore the
  unreadable ones. A click in the color picker was put back to the code typed
  just before it, as the box was left. The fold with the smaller colors opened
  itself for one that couldn't be read and shut the moment it could, under the
  hand dragging it. And the hue ring jumped to the left end when held at the
  right. Caught by the fresh review. *Missed because* each test did one thing
  from a fresh page: typed or dragged, made a color unreadable or left the
  section, never one and then the other. *Changed:* each has a test that does
  the two in a row.

## A copy in another language, tested where the two agree

- **#890: the server's copy of the app's message reader saw some mentions
  differently.** JavaScript holds a character outside the Basic
  Multilingual Plane (`𝐀`, `𝟙`, most emoji) as two halves, and a mention's
  boundary looks at one half, which is never a letter, so `@jo𝟙` mentions jo
  in the app. The Rust copy looked at the whole character and didn't.
  Caught by Greptile. *Missed because* the shared examples were written from
  the syntax (code spans, links, escapes), not from where the two languages
  differ, and the copy's own comment said such characters couldn't matter.
  *Changed:* the copy treats them as JavaScript does (`word_char` in
  `crates/linger-server/src/markdown.rs`), the shared examples have ten with
  them beside every kind of boundary, and `docs/pr-questions.md` asks where
  the two languages of a copy differ.

## Comments that were wrong

- **#798: "folder creation breaks the I/O rule".** Greptile read AGENTS.md's
  "All I/O is async via tokio" as covering `phone_backup`'s
  `create_dir_all`. It runs once at the top of `run()`, before Tauri starts,
  so there's no async runtime yet and nothing to block; the rule is there so
  nothing blocks the reactor. Awaiting `tokio::fs` there would mean starting
  a runtime only to wait on it on the same thread, and the marking has to be
  done before the web view writes anything. Kept as it is.
- **#950 (3 catches): three findings left as they were.** The everyone-in-voice card
  in the chat window not crossing (the chat window's rule is no light); the
  first of a person's bands to end ending them all (a band drawn a moment
  later loses about 0.2 s, past the letters); and a server removed and added
  back not crossing names the first time (the cost of keeping a server's last
  look, which the phone's background needs).

## Said of one platform from another's design

- **#1036: on Linux, a share's details line said "0 encoder, 0 too soon"
  for drops it can't see.** The desktop app encodes Linux shares itself,
  so the page never sees its drops, and the line was written from the
  page's own encoder. Caught by Greptile. *Missed because* the line's tests
  read it for a page share, and the Linux one only for its formats.
  *Changed:* a share the app encodes names only the line's drops, with a
  test that fails on the old line.
- **#850: a comment said a call carries on when the phone's page loads
  again.** On a computer voice lives in Rust; on a phone it runs in the page
  (`pageVoice.ts`), so the page loading again ends it. Caught by Greptile.
  *Missed because* the comment was written from how the computer app is
  built, and not checked against the phone's code. *Changed:* the comment
  and `docs/decisions.md` say voice ends, and staying in voice in the
  background is #851; the platform question asks that what's said of one
  platform holds there.
- **#950: a finger counted as pointing at a name.** A mouse over a resting
  Shimmer name crosses it once; on a phone, a finger landing on names to
  scroll the list did it to each one. Caught by the fresh review. *Missed
  because* pointing was written for a mouse and tested with one. *Changed:*
  pointing is a mouse or a pen, with a test that a touch doesn't cross.
- **#968 (2 catches): a hidden window shown later, from one platform's
  focus.** With the list held hidden until its page said its theme, the
  update restart that must come back without the focus (#772) was shown
  with it on Windows, where tao forgets "not focused" once a window is
  built; and a second start or a link during the wait was dropped. Caught
  by the fresh review. *Missed because* the focus was read from what a
  window does when it's built, not from what showing it later does on
  each platform. *Changed:* that restart doesn't wait, and the wait ends
  as Show Linger brings the list back, with a test of which start waits.
  The next rounds found each per-platform answer wrong somewhere else, so
  the rule went back to the plain one.
- **#1019: two eyes in a password box on Windows.** The kit's password field
  got an eye of its own, but WebView2, the Edge engine Linger draws with on
  Windows, adds its own reveal button to a password box once something's
  typed, so there would be two, disagreeing about whether the password is
  shown. Caught by the fresh review. *Missed because* the field was built and
  tested in Chromium and WebKit, which draw no such button. *Changed:*
  `TextField.css` hides Edge's (`::-ms-reveal`). Only Edge draws it, so no
  test here can see it; it rests on reading.
- **#1073: a Mac was never offered the share's sound.** The Mac's sound was
  wired where a share sends it (`screen_share_send`), but the page offers
  "Share the computer's sound" only where `screen_sound_available` says
  yes, and that answered for Windows and Linux alone. Caught by the review
  gate. *Missed because* the sound question was written when Windows and
  Linux were the only apps that share, and the Mac's tests turned the sound
  on in the shell directly. *Changed:* a Mac answers with whether it shares
  a screen, with a Mac-only test that the two agree (`screen_sound.rs`).

- **#1020 (2 catches): fitting your name, written from the desktop browser
  it was tried in.** The question that hears the screen's scale change
  named the scale exactly, and a scale such as 1.1000000238 may never match
  itself written into a query, or an older WebKitGTK may not know the
  feature, so the change would never be heard. And on a phone the keyboard
  moving writes the root's style many times a second, and every write fitted
  the name again. Caught by the fresh review. *Missed because* both were
  tried only in a desktop browser at a whole scale. *Changed:* a range a
  hair either side of the scale, with WebKit's older name as the fallback,
  and only a change to the text size among the root's style fits it again
  (`kit/fit.ts`), each with a test in `next-list.spec.ts`.

## Code only one platform compiles

Code behind `#[cfg(target_os = "ios")]` (or Android's) is compiled only when
the app is built for that phone, and the checks a pull request runs build the
shell for Linux.

- **#822: the share window's Keychain half didn't compile for the iPhone.** It
  imported `kSecMatchLimitOne` from `security-framework-sys`, which names the
  key but not that value, so no iPhone build could be made from the branch.
  Caught by the iPhone Simulator check on a branch stacked on it (#821), not
  by a reviewer. *Missed because* the Rust iPhone build (`desktop.yml`) runs
  by hand and nightly, never on a pull request, and `share-window.yml` built
  only the Swift extension. *Changed:* the value is declared beside
  `kSecAttrAccessible`, and `share-window.yml` builds the app's Rust for the
  iPhone on every pull request that changes it.
- **#954: the iPhone's Rust named a Swift function only the app has.** The
  age check's Rust called `linger_age_check`, defined in the app's Swift, so
  the Rust library, which is also linked on its own, couldn't link, and
  neither could the simulator's app. Caught by Greptile and by the Mac jobs
  the pull request starts when it's marked ready. *Missed because* the iPhone
  Rust can't be built on Linux, and the Swift was checked alone in Swift's
  Docker image. *Changed:* the app's `main.mm` hands Swift's function to the
  Rust before the app starts (`linger_register_age_check`), so the library
  names nothing of the app's.
- **#1053: a Mac host would never hear their server was behind.** The Mac
  reads the release feed's Linux entry, since a release has none for a Mac,
  but only the update check's builder was told so: `newest_version` built
  its own, found no Mac entry and said nothing. Caught by the review gate.
  *Missed because* the Mac half is `#[cfg(target_os = "macos")]`, built
  only on GitHub's Macs (the sandbox check and the nightly shell build), and
  neither reads the feed. *Changed:* both build the updater through `feed()`,
  which sets the Mac's entry.

## Two at once

Something that's right when it runs alone, and wrong when a second copy of
it, or another program, runs at the same time.

- **#1073 (2 catches): a Mac share's sound turned on twice, then let go of
  once, turned both off.** A share has one capture, so letting go of any
  turning-on of its sound emptied the one place the sound goes and told
  macOS to stop. Caught by the review gate's second round. The first fix
  numbered each turning-on so only the newest turned it off, and the third
  round found that wrong too: the newest can be the one refused, and a
  turning-off could land between another's two steps. *Missed because* a
  share's sound is turned on once, and the tests turned it on once.
  *Changed:* the sound has one owner, a second turning-on while it's on is
  refused, and one lock covers each turning on or off, tried in the Mac
  capture test.

- **#822: two share sign-ins asked at once could sign the app out.** The
  renewal waited only for the newest ask, so with two out, it could spend
  the token the older one still carried, which the server then took for a
  replay. *Missed because* the tests had one ask on its way at a time.
  *Changed:* asks go one at a time, so the newest settles after every one
  still out, with a test of two at once (`api.test.ts`).
- **#822: a sign-out could leave the share window's sign-in kept.** A run
  still asking for one saved it after the sign-out's run had already found
  nothing to end. *Missed because* the tests ran one keeping at a time.
  *Changed:* runs queue (`oneAtATime`, `core/shareWindow.ts`), so the
  sign-out's comes after and ends it, with a test of a sign-out mid-ask.
- **#822: the app and the share window could write over each other's
  sign-ins.** Both read the whole table from the Keychain, change one server
  and write it all back, so a write could undo the other program's renewal.
  *Missed because* each side's tests have one program. *Changed:* both
  change it only holding a lock on `share-window/sign-ins.lock`
  (`while_locked` in `share_window.rs`, `whileLocked` in `ShareList.swift`),
  each with a test that holds the lock as the other program would. Rule: a
  file or entry two programs change is changed under a lock they share.

- **#894: turning one server off while another registered could delete the
  phone's push address under it.** Changes took turns per server, but every
  server shares the phone's one push address, which forgetting the last
  server's keys deletes: the registering server then handed over an address
  that was gone, and showed notifications on that never came. Caught by
  Greptile. *Missed because* "two at once" was asked of one server's
  changes, and the stand-in phone had no address to lose. *Changed:* every
  change takes its turn in one queue for all servers (`inTurn`,
  `lib/push.ts`), the phone deletes the address only when the server it
  forgets had keys and was the last, and waits for Google to finish; the
  stand-in phone now holds keys and loses its address as Android does, with
  a test of one server turned off while another registers.
- **#894: two quick taps in phone notification settings kept only the
  second.** Each tap sent the whole of what the screen showed, and the
  screen showed the server's last answer, so the second tap's settings
  still had the first tap undone. Caught by Greptile. *Missed because* the
  tests waited for each change before making the next. *Changed:* a change
  is an edit (`(now) => ...`), applied to the choices as they are when its
  turn comes, so passing a whole copy built from the screen doesn't fit the
  type; a unit test of three at once, and a browser test of two taps while
  the server is slow (`?pushslow`).
- **#900: two requests could each put up Android 17's local network
  dialog.** Kotlin checked whether one was up and marked it up in two
  steps, and Rust asks from more than one thread at once, so both could
  see none and both ask; Android turns the second down unseen. Caught by
  Greptile. *Missed because* the page's own waiting was tested through a
  stand-in phone, and the Kotlin had no test. *Changed:* the check and the
  mark are one locked step (`OneAsk`, `LocalNetwork.kt`), with a test of
  sixteen threads claiming at once (`OneAskTest.kt`) that fails with the
  lock taken out.
- **#962: the phone's yes to an older icon change could put the picker
  back.** `changeIcon` checked for a newer change only when the phone said
  no, so with two quick changes, the first one's yes showed its look while
  the second was still on its way. Caught by Greptile. *Missed because*
  the test of a newer change used a phone that refuses. *Changed:* a yes
  counts only for the newest change too, and changes go to the phone one at
  a time, in the order they came, so the newest is also the one the phone
  ends on. Tests of two changes answered in either order, and of the asks
  taking turns (`core/appIcon.test.ts`).
- **#1109: a save that never stopped waiting.** One number said which file or save
  was the latest, so a slow one couldn't answer over a newer one. A save that
  finished after a file was opened gave up on seeing the newer number, before
  putting its own button back, and Save stayed busy. Caught by the fresh review.
  *Missed because* the tests saved, then opened, never both at once. *Changed:*
  the number only guards what's said, the button follows the save, and a test
  opens a file while one is still saving. The next round found the same number
  hiding a save that failed meanwhile, so a failure waits and is said after, by
  the theme's name, with a test of its own.
- **#1110 (2 catches): other windows left wearing a theme that was given up.** Two
  meanings shared one value: "the others have heard it's over" and "a new window
  hasn't heard yet" were both null, so a window that asked just as you pressed
  Cancel kept the message from being sent. For the same reason Settings loaded
  again with a theme half made never said it was over. Caught by the fresh
  review. *Missed because* the tests let each message land before the next.
  *Changed:* not heard yet is a value of its own, which a new page starts with,
  and a test puts both inside one wait.

- **#1130 (5 catches): running the Rust test programs side by side could fail
  a good change.** Eight programs each ran a test per processor, so tests that
  measure real time competed with far more than under `cargo test`; one of
  `push.rs`'s then failed once in a trial. A hung test had no name, a long
  failure could be cut off on its way down a pipe, a missing cargo said
  nothing, and editing the script started every CI job. Caught by the fresh
  review. *Missed because* it was repeated eight times on one quiet computer
  and nothing failed. *Changed:* the programs share the processors
  (`threadsFor` in `scripts/rust-tests.mjs`), and each of the others has its
  test in `rust-tests.test.mjs` or `ci-scope.test.mjs`.
- **#1130 (11 catches): the fix's own gaps, over two reviews.** A program Node
  refused to start could leave the script running for ever, and a hung test
  was named only by its program, then by guessing from its output, which could
  name one that had passed. Tests of that raced a clock or could hang
  themselves, none held the shared processors where they're used, and
  `docs/testing-strategy.md` was out of date twice. Caught by the fresh
  review. *Missed because* the parts were tested alone, not the script.
  *Changed:* less code: a program that can't start is one that failed, and
  what's still running is shown with the last thing it said, each with a test.

## Counted after the work it limits

- **#822: a share sign-in over the limit still stored a new family.** The
  limit was checked after the row went in, then the row was revoked, so a
  client looping one token grew the table. *Missed because* the test checked
  the answer (429), not what was stored. *Changed:* `share_family` asks the
  limiter once the person is known and before writing, and the test counts
  the rows.

## A retry key kept after what it keys changed

- **#822: a retry with edited words said Sent and posted nothing new.** The
  share window used one nonce for the whole share, so after a failure whose
  answer was lost, sending edited words (or to another conversation) got the
  first message back. *Missed because* the retry test sent the same words.
  *Changed:* a new nonce when the words or the conversation change
  (`ShareNonces`, `ShareSender.swift`), with a test.

## Files left behind

- **#1039 (3 catches): the Windows share left the graphics card's encoder
  running after a failure.** An encoder opened before a later step failed
  was never shut down, nor its events thread; every encoder the card offers
  was started up front and the unused ones never stopped; and the picture
  held back for its turn wasn't closed on Stop. Caught by the fresh review,
  in two rounds. *Missed because* the tests stopped only shares that had
  started, and GitHub's Windows machine has no card encoder to leak.
  *Changed:* the encoder shuts itself down whenever it's let go, with a test,
  and each of the card's encoders is made only when it's tried.

- **#1036: the measuring scripts left a browser profile in the temp folder
  on every run.** Its removal waited on a timer that didn't keep Node
  running, and both scripts exit sooner. Caught by the fresh review.
  *Missed because* the question for this kind was answered for the programs
  the scripts start, not for the folders. *Changed:* closing the browser
  waits for it to end and removes the profile before it returns, ending the
  whole process tree on Windows (the second round caught that ending Edge
  alone leaves its helpers holding the files), and a script that crashes
  does the same on its way out; checked by running both scripts, and one
  that crashes on purpose, and looking. The third round caught that ending
  the tree could hit another program given a crashed browser's number; it
  ends the browser only while it runs.

- **#822: every share left its copies in the extension's temporary folder**,
  up to 5 GB, until iOS cleared it. *Missed because* nothing looked at what a
  finished share leaves. *Changed:* `ShareCopies` owns the folder and the
  window removes it when it closes, sent, cancelled or swiped away, with a
  test that closing removes it. The controller's wiring runs only inside the
  share sheet, so it's checked by reading, and by the TestFlight check.
- **#846: a failed release-build check left the app's extracted code
  behind.** `scripts/android-jni.mjs` called `process.exit(1)` inside a
  `try`, and Node exits without running the `finally` that removes the
  temporary folder. Caught by Greptile. *Missed because* the question for
  this kind was asked, and answered by the path that passes. *Changed:* it
  sets `process.exitCode`, and the test runs it in a temporary folder of
  its own and checks nothing is left there, failing or passing; the
  question now names this trap.

- **#894: a first turning on of phone notifications that failed left the
  phone's keys, and its push address, behind.** The keys are made before
  the server is asked; when it refused, the page kept nothing about that
  server, so signing out, which only forgot servers the page knew, left
  them. Caught by Greptile. *Missed because* the failing path was traced
  for what it shows, not for what it made before failing. *Changed:* a
  failed first turning on forgets the keys at once, and signing out always
  asks the phone to forget, with tests of both.
- **#897: an iPhone's keys whose removal couldn't be saved stayed, with
  nothing to try again.** Forgetting a server's keys ignored the Keychain
  write failing, and the page ignores forget's answer on purpose (its
  server has already forgotten the phone), so nobody would ask again.
  Caught by Greptile. *Missed because* the failing path was traced for what
  the page sees, which is nothing either way. *Changed:* a removal that
  isn't saved is owed, and the next change to the keys saves it with
  itself (`kept::Book`); tested with the write failing, and failing with
  the owing taken out.
- **#372: a failed Store packing left a copy of the whole app in the
  temporary folder, and could leave a half-written package where the
  release keeps it.** `scripts/windows-msix.ps1` removed its staging folder
  only after `makeappx` worked, and wrote the package in place. Caught by
  Greptile, then the review before ready, twice: the first fix moved the
  package from the temporary folder, which on GitHub's Windows machines is
  on another drive, where a move is a copy. *Missed because* the question
  was answered for the path that passes, again. *Changed:* it copies the
  package in beside `$Output` under a name no `*.msix` matches, renames it
  into place, and removes the rest in a `finally`; `package-check` makes a
  packing fail at its last step and checks nothing is left.

## A doc step nobody tried

- **#841: the check of updating from the release before was written for a
  draft, which no installed copy can see.** An installed copy reads only the
  published release's `latest.json`. `docs/releasing.md` step 4 already
  had the way that works: the day after publishing, before any copy
  updates on its own. Caught by Greptile. *Missed because* the step was
  written from how it should go, not tried or checked against the updater
  and the release doc. *Changed:* `docs/testing-strategy.md` points at that
  day, and a question asks whether each step a doc tells somebody to take
  works as written.
- **#873: the guide's way to run the iPhone flows on your own Mac would have
  stopped at the share flow.** The flow came to ask a new helper when the
  share window is up (`WINDOW_READY`), added to `config.yaml` and the
  workflow, but the guide's command passed the old four settings and started
  no helper. Caught by Greptile. *Missed because* the flows' settings are
  listed in three places and nothing compared them; the guide's command runs
  only on a Mac, never in CI. *Changed:* the guide's command is a code block
  that starts the helper, and `scripts/ios-flows.test.mjs` fails unless every
  setting a flow reads is in `config.yaml`, the workflow's command and the
  guide's.

## Written from what's connected right now

- **#822: sharing a minute after leaving Linger said to sign in (#825).** The
  app lets go of a server's rooms 30 seconds into the background, and the
  share window's list was written from what it held, so it was written empty.
  Caught by the iPhone Simulator share flow (#821) after #822 merged, not by a
  reviewer. *Missed because* the tests gave the list connected servers only,
  and nothing ran the app into the background before sharing. *Changed:* a
  server not connected right now is written as it last was, read back from the
  file when the app starts, and only signing out takes one off
  (`shareWindowServers`, with tests); the simulator flow shares with Linger in
  the background.
- **#826 (3 catches): the first fix for it held back too much, and dropped too
  much.** It wrote nothing until every server had connected, so signing out of
  one while another was down left the signed-out server's conversations in the
  list, and it left out servers still being reached or waiting for a newer
  app. Caught by Greptile. *Missed because* the tests had servers that were
  either connected or not, never one down while another changed. *Changed:*
  the list is always written, from the last one written for any server not
  connected, with tests of a server down while another connects and while one
  is signed out of.
- **#826 (2 catches): the second fix kept its own copy of the list in the
  page.** The first launch after updating had no copy yet, so a server down
  then was dropped, and signing out of the last server left the copy behind,
  where another account on the same server could see the first one's
  conversations. Caught by Greptile. *Missed because* a second copy of state
  has its own life, and the tests only had the one. *Changed:* no copy: the
  page reads back the file the window reads (`share_window_list_read`), which
  signing out of every server empties.
- **#950: a phone back from the background made everybody arrive.** The
  record of who arrived (`lib/arrivals.ts`) forgot a server that wasn't in the
  store, and the phone lets go of its servers' state in the background, so on
  return every Shimmer name crossed. Caught by the fresh review. *Missed
  because* the tests had servers connected or dropped, never gone from the
  store and back. *Changed:* a server that isn't there keeps its last look,
  with a test that fails without it.

## One connection checked when the app opens several

The app reaches a server by more than one road: the page's requests, the
gateway, uploads, pictures, voice and its relay. A rule about reaching a
server holds only if every road takes it.

- **#900: voice never asked to reach a voice address on the phone's
  network.** Android 17's local network check asked before the page's
  requests and the gateway reached a server, but a call reaches the
  addresses in the server's offer and its relay's, which can be on the
  phone's network when the server's web address isn't: with the server at
  `localhost` and voice at 10.0.2.2, nothing asked and voice couldn't
  connect. Caught by Greptile. *Missed because* the rule was written for
  "the server", and the emulator test granted the permission by hand
  before joining voice. *Changed:* the offer's candidates and the relay's
  addresses are checked before the connection reaches them, in the order
  offers come (`voiceAddresses` and `reachVoice` in `localNetwork.ts`,
  `pageVoice.ts`), with a test that no connection opens before the answer
  (`pageVoice.test.ts`), and a question in
  [pr-questions.md](pr-questions.md).
