# The shape of a Linger issue

Read this when drafting (step 5 of `SKILL.md`). The GitHub issue form asks for
the same things, so a report drafted this way can be pasted into it too.

## Title

What goes wrong, where, in plain words. Not a guess at the cause.

- Good: `Voice names jump when someone starts talking, at 200% scale`
- Good: `App closes on launch on NVIDIA + Wayland (0.3.5 AppImage)`
- Not: `Bug in VoiceBar.tsx`, `Linger broken`, `Please fix ASAP`

## Body

The first line is a marker GitHub doesn't show. Keep it, as written: it is
how the repository labels the issue when GitHub drops your `--label` (step 6).
For an idea, it reads `<!-- linger-report: idea -->`.

```markdown
<!-- linger-report: bug -->

## What happened

<One or two sentences, in the user's words. What they saw, not why.>

## Expected

<What should have happened.>

## Steps to reproduce

1. Open Linger ...
2. ...
3. ...

Happens: every time / sometimes / once.

## Where

- Linger: <version>, installed from <Windows .exe | Windows .msi | Microsoft Store | Arch / Omarchy package | Linux AppImage | Linux .deb | Linux .rpm | Mac App Store | iPhone, App Store | iPhone, TestFlight | Android, Google Play | Android, .apk from the release page | Built from source>
  (for an AppImage, say how the version was checked; the file name can be stale)
- OS: <name and version>
- Phone only: <model>, <the phone's text size and Linger's, if it's a layout problem>
- Linux only: <desktop or window manager>, <Wayland | X11>
- Graphics, on a computer: <GPU(s); say if there are two>, driver <version>, Mesa <version> on Linux;
  WebKitGTK <version> for a Linux package, WebView2 <version> on Windows
- Linux only, launched by: <menu entry's Exec= line, if it sets any variables>
- Interface scale: <if it's a layout problem>
- Voice only: <devices>, <home | office | public wifi network>

## Evidence

<Exact error text, crash signal, when and how often it happened (from
coredumpctl / journalctl on Linux, Windows' Application log, or a phone's or
Mac's crash record), what ~/.local/state/linger/ held, trimmed command output. Screenshots or a recording, cropped to the problem. Nothing private.>

## Related

<Existing issues this may relate to, e.g. "Looks like a regression of #127
(closed), still happens on 0.3.5". Omit if none.>
```

Leave out any section that has nothing true to say. An honest "not sure" beats
a filled-in guess.

## Before showing it to the user

Read the draft once more for:

- message text, other people's names or statuses
- server addresses, invite or setup links, tokens
- which windows or apps anybody has open
- usernames, home paths, hostnames, UIDs, machine and phone IDs, boot IDs and
  core-dump paths in pasted output
- any line naming an AI tool or model as author or helper

Remove every one of them, then show the user the exact title and body.
