# Whose problem is it?

Read this once the usual fixes in `SKILL.md` haven't helped, or before drafting
a report.

Be strict. Linger is an app for Windows, Linux, Mac, Android and iPhone,
talking to a server somebody hosts. It's one Tauri app everywhere: a Rust
program that draws its window with the system's web engine (WebView2 on
Windows, WebKitGTK on Linux, WebKit on a Mac and an iPhone, Android System
WebView on Android). Plenty of what goes wrong around it is not Linger's to fix.

The best single test: **what changed?** If the system didn't change and Linger
did (an update this morning), it's very likely Linger's. If a GPU driver,
Mesa, WebKit or the desktop updated and Linger didn't, suspect those first.
On Arch-based systems, this shows the recent changes to what Linger stands on,
and no other app's:

```bash
grep -E '(upgraded|installed) (linger|webkit2gtk|mesa|nvidia|linux|pipewire|wireplumber|gst|xdg-desktop-portal|hyprland|mutter|kwin)' /var/log/pacman.log | tail -50
```

On Debian and Ubuntu, search `/var/log/dpkg.log` for the same names. On Windows
and phones, ask whether the system updated.

| Symptom | Usually | Check |
|---|---|---|
| Can't reach a server, sign-in fails for everyone on it | The server or its network | Does the server's address load in a browser? Does it work for others? See the [host guide's troubleshooting](https://github.com/itsMattGuenther/Linger/blob/main/docs/host-guide.md#when-something-is-wrong). |
| Whole desktop stutters, every app is slow | The system | Does another app lag the same way? |
| Crash or black window on launch, on Linux | Often the graphics path; Linger's if the system didn't change | *Crashes and "won't open" on Linux* in the [`linger-report` skill](../linger-report/SKILL.md). |
| No sound in voice for one person | Their devices or OS mixer | Settings → Sound & Voice device choice; does the OS play sound? |
| The voice line says "Voice isn't set up on this server" | The server's voice setup | Ask whether the host followed the host guide's [Voice](https://github.com/itsMattGuenther/Linger/blob/main/docs/host-guide.md#voice) steps. |
| Voice fails for one person on a strict network (an office, public wifi) | The server's relay (TURN) setup | Ask whether the host followed [the voice relay](https://github.com/itsMattGuenther/Linger/blob/main/docs/host-guide.md#the-voice-relay). |
| A layout, text, button or behavior looks wrong | Linger | Screenshot it. |

If it clearly isn't Linger's, say so plainly and suggest where it does belong
(the distro, the GPU driver, the window manager, the server's host). Then ask
whether they still want a Linger report drafted; if they do, say in it why you
think it may not be Linger's.
