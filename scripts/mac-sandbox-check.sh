#!/usr/bin/env bash
# The Mac app, opened inside Apple's sandbox the way the App Store's copy runs
# (#1053).
#
# The App Store runs every app it sells in a sandbox: the app reaches only what
# its entitlements allow, writes only inside its own container, and a folder
# like /tmp is closed to it. So the same program can behave differently from a
# build run by hand. This takes the app built and signed for testing (ad hoc,
# with the sandbox's entitlements, by .github/workflows/mac.yml), checks what
# it declares, and opens it as a person would, on a disposable GitHub Mac with
# no account and no server:
#
# - it's built for both kinds of Mac, signed, and in the sandbox;
# - it says why it wants the microphone and the local network, and claims
#   `linger://` links;
# - it opens, its page starts, and it's still running after a while;
# - a `linger://` link and a second open reach the running copy, without
#   starting another one;
# - its window has Apple's red, yellow and green buttons, red sends the list
#   to the menu bar, and opening Linger again (what a click on its Dock icon
#   does) brings it back (#1060);
# - what the sandbox refused it, printed for whoever reads the log.
#
# Signing in, voice, notifications and the talk key need a person and a
# server: a TestFlight build on a real Mac checks those.
#
# Usage: scripts/mac-sandbox-check.sh <Linger.app> <evidence dir>
set -euo pipefail

app="${1:?usage: mac-sandbox-check.sh <Linger.app> <evidence dir>}"
out="${2:?usage: mac-sandbox-check.sh <Linger.app> <evidence dir>}"
want_id="io.github.itsmattguenther.linger"
mkdir -p "$out"
failed=0
pass() { printf 'ok    %s\n' "$1" | tee -a "$out/verdicts.txt"; }
fail() { printf 'FAIL  %s\n' "$1" | tee -a "$out/verdicts.txt"; failed=1; }

plist="$app/Contents/Info.plist"
key() { plutil -extract "$1" raw "$plist" 2>/dev/null || true; }
program="$app/Contents/MacOS/$(key CFBundleExecutable)"

# What it declares.
[ "$(key CFBundleIdentifier)" = "$want_id" ] && pass "its id is $want_id, the iPhone app's" ||
  fail "its id is '$(key CFBundleIdentifier)', not $want_id"
archs="$(lipo -archs "$program")"
[[ "$archs" == *x86_64* && "$archs" == *arm64* ]] && pass "built for both kinds of Mac ($archs)" ||
  fail "built for '$archs' only"
for wanted in NSMicrophoneUsageDescription NSLocalNetworkUsageDescription LSApplicationCategoryType LSMinimumSystemVersion; do
  value="$(key "$wanted")"
  [ -n "$value" ] && pass "$wanted: $value" || fail "no $wanted"
done
plutil -extract CFBundleURLTypes xml1 -o - "$plist" | grep -q '<string>linger</string>' &&
  pass "it claims linger:// links" || fail "it doesn't claim linger:// links"
# The skills for people's own AI agents (#1120).
node "$(dirname "$0")/agent-skills.mjs" "$app/Contents/Resources/agent_skills" 2>"$out/agent-skills.txt" >/dev/null &&
  pass "it carries every agent skill" || fail "its agent skills aren't whole: $(cat "$out/agent-skills.txt")"
codesign --verify --deep --strict "$app" 2>"$out/codesign.txt" && pass "its signature holds" ||
  fail "its signature doesn't hold: $(cat "$out/codesign.txt")"
codesign -d --entitlements - --xml "$app" 2>/dev/null > "$out/entitlements.plist" || true
# network.server is what lets a call open its sockets (#1082).
for wanted in app-sandbox network.client network.server device.audio-input; do
  # A dot in a key's name is escaped, or plutil reads it as a key inside a key.
  plutil -extract "com\.apple\.security\.${wanted//./\\.}" raw "$out/entitlements.plist" 2>/dev/null | grep -q true &&
    pass "entitled: $wanted" || fail "not entitled: $wanted"
done

# Opened as a person opens it. `open` hands the app to Launch Services, which
# is also what delivers a link to it and keeps a Mac app to one copy.
container="$HOME/Library/Containers/$want_id"
running() { pgrep -f "$program" || true; }
started="$(date '+%Y-%m-%d %H:%M:%S')"
web_before="$(pgrep -f com.apple.WebKit.WebContent || true)"
# macOS's grep reads an empty pattern as matching every line, so with none
# running before, every one running now is new.
new_web() {
  if [ -z "$web_before" ]; then pgrep -f com.apple.WebKit.WebContent || true
  else pgrep -f com.apple.WebKit.WebContent | grep -vxF "$web_before" || true; fi
}
open --stdout "$out/stdout.txt" --stderr "$out/stderr.txt" "$app" || fail "open refused it"
for _ in $(seq 1 60); do [ -n "$(running)" ] && break; sleep 1; done
pid="$(running | head -1)"
[ -n "$pid" ] && pass "it opens (process $pid)" || fail "it never started"

for _ in $(seq 1 30); do [ -d "$container" ] && break; sleep 1; done
[ -d "$container" ] && pass "it runs in the sandbox, in its own container" ||
  fail "no container at $container: it isn't sandboxed"
# A web process that wasn't there before it opened. It isn't tied to Linger
# by name (WebKit starts it for the app through launchd), so the
# screenshots below are what shows the page itself.
for _ in $(seq 1 30); do [ -n "$(new_web)" ] && break; sleep 1; done
[ -n "$(new_web)" ] && pass "its page started (a WebKit web process started with it)" ||
  fail "its page never started"

sleep 15
screencapture -x "$out/1-opened.png" 2>/dev/null || echo "note: no screenshot (this Mac won't let screencapture record)"
[ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && pass "still running after 15 seconds" ||
  fail "it stopped by itself"

open "linger://invite?server=linger.example&code=abcd2345" || fail "open refused the linger:// link"
sleep 5
screencapture -x "$out/2-link.png" 2>/dev/null || true
[ "$(running | wc -l | tr -d ' ')" = 1 ] && pass "a linger:// link started no second copy" ||
  fail "after a link: $(running | wc -l | tr -d ' ') copies running"

open "$app" || fail "open refused it the second time"
sleep 5
[ "$(running | wc -l | tr -d ' ')" = 1 ] && pass "opening it again brought back the open copy" ||
  fail "after a second open: $(running | wc -l | tr -d ' ') copies running"
[ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && pass "the first copy is still the one running" ||
  fail "the first copy stopped"

# Apple's three buttons on the list window (#1060), read through macOS's
# accessibility, which is also how the red one is pressed. Opening Linger
# again then sends it what a click on its Dock icon does. GitHub's Mac lets
# this script use accessibility; elsewhere, allow the terminal running it
# under Privacy & Security, Accessibility, or this part fails, once, with
# macOS's own words (accessibility.txt). System Events, which asks, gets a
# minute to start; each question to Linger's window then gets 10 seconds.
: > "$out/accessibility.txt"
osascript -e 'with timeout of 60 seconds' -e 'tell application "System Events" to get name' \
  -e 'end timeout' >/dev/null 2>>"$out/accessibility.txt" || true
ax() {
  osascript -e 'with timeout of 10 seconds' \
    -e "tell application \"System Events\" to tell (first process whose unix id is $pid) to $1" \
    -e 'end timeout' 2>>"$out/accessibility.txt"
}
shown="$([ -n "$pid" ] && ax 'count windows' || echo "")"
if [ -z "$pid" ]; then
  : # It never started, which failed above.
elif [ -z "$shown" ]; then
  fail "couldn't ask macOS about Linger's window: $(tail -1 "$out/accessibility.txt")"
elif [ "$shown" -lt 1 ]; then
  fail "no Linger window showing to read the buttons of"
else
  subroles="$(ax 'get subrole of buttons of window 1' || true)"
  for wanted in AXCloseButton AXMinimizeButton AXFullScreenButton; do
    [[ "$subroles" == *"$wanted"* ]] && pass "the list window has Apple's $wanted" ||
      fail "the list window has no $wanted (its buttons: $subroles)"
  done
  ax 'click (first button of window 1 whose subrole is "AXCloseButton")' >/dev/null ||
    fail "pressing the red button failed"
  sleep 3
  screencapture -x "$out/3-red.png" 2>/dev/null || true
  kill -0 "$pid" 2>/dev/null && pass "red didn't quit it" || fail "red quit it"
  shown="$(ax 'count windows' || echo none)"
  [ "$shown" = 0 ] && pass "red sent the list to the menu bar" ||
    fail "after red: $shown windows showing, not 0"
  open "$app" || fail "open refused it after red"
  sleep 5
  screencapture -x "$out/4-dock.png" 2>/dev/null || true
  shown="$(ax 'count windows' || echo none)"
  [ "$shown" = 1 ] && pass "opening it again, as its Dock icon does, brought the list back" ||
    fail "after opening it again: $shown windows showing, not 1"
fi

# Whatever the sandbox refused, for the log. A refusal isn't a failure by
# itself: what counts is that the app still works, checked above.
log show --style compact --start "$started" --predicate 'sender == "Sandbox"' 2>/dev/null |
  grep -i -E "linger|$want_id" > "$out/sandbox-refusals.txt" || true
echo "--- what the sandbox refused ($(wc -l < "$out/sandbox-refusals.txt" | tr -d ' ') lines, in sandbox-refusals.txt):"
sort -u "$out/sandbox-refusals.txt" | sed -E 's/^[^ ]+ [^ ]+ +//' | head -40

ls "$HOME/Library/Logs/DiagnosticReports" 2>/dev/null | grep -i -E "linger" > "$out/crashes.txt" || true
[ -s "$out/crashes.txt" ] && fail "crash reports: $(tr '\n' ' ' < "$out/crashes.txt")" || pass "no crash reports"

osascript -e "quit app id \"$want_id\"" 2>/dev/null || true
sleep 3
running | xargs kill 2>/dev/null || true
echo "--- the app's own output:"
tail -40 "$out/stderr.txt" 2>/dev/null || true

[ "$failed" = 0 ] || { echo "::error::the Mac app failed its sandbox check (verdicts.txt)"; exit 1; }
echo "the Mac app runs in the sandbox"
