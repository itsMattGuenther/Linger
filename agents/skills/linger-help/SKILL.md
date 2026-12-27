---
name: linger-help
description: >
  Fix a problem with Linger (the small self-hosted chat and voice app for
  friends), or answer "how do I" about it, from the user guide for the version
  the person has. Use when the user can't hear anyone or isn't heard, has the
  wrong microphone, can't reach a server or sign in, has an update that won't
  install, can't share or watch a screen, gets no notifications, or asks how
  something in Linger works or where a setting is. Works for Windows, Linux,
  Mac, Android and iPhone. Tries to fix it first, and hands over to
  linger-report when it's really a bug.
---

# Helping with Linger

Most trouble with Linger isn't a bug: it's a setting, a device, the network or
the server. Find out which, fix it with the person, and only then think about
a report.

## The promises

- **Look before you change anything, and ask before each change.** Say what
  you'd change, why, and how to undo it, then wait for a yes. A yes covers
  that one change. Installing something, restarting something, editing a file
  and changing a system setting are all changes.
- **Never read, send or sum up messages.** Don't look at conversations, at a
  screenshot of one, or in Linger's saved data. You don't need them for
  anything here. If the person pastes one, leave it out of what you write.
- **Opening Linger is not a harmless check.** It signs in and shows the person
  as online to their friends. Ask first, or have them open it and tell you
  what they see. Never sign out, delete the account or delete Linger's data
  to fix something.
- **Which apps are open is nobody's business.** Use the commands below as they
  are: they're chosen because they don't list the person's other apps.

## 1. Which device, which version

Ask **what device it's on**, and don't assume it's the one you're running on.
For a phone, or another computer, ask the person instead of running commands.

Then find **the version**. In Linger it's in **Settings → Account & App →
Updates** (on a phone, **This Phone**). Without opening Linger, the
`linger-report` skill has the command for each kind of install, in *Collect
what a report needs* ([`../linger-report/SKILL.md`](../linger-report/SKILL.md)). If
that file isn't on this computer, read it
[on GitHub](https://github.com/itsMattGuenther/Linger/blob/main/agents/skills/linger-report/SKILL.md),
now and in section 5.

## 2. Read the guide for that version

The user guide is the answer to nearly everything. Read the one for the
version they have, because the one on `main` may describe things they don't
have yet:

```text
https://raw.githubusercontent.com/itsMattGuenther/Linger/v<version>/docs/user-guide.md
```

It's long: list its headings (`grep -n '^#'`), then read the section you need.
When you answer, link the section, so the person can read on:
`https://github.com/itsMattGuenther/Linger/blob/v<version>/docs/user-guide.md#talking`.

**For "how do I", that's the whole job:** find the section, answer in a
sentence or two with the exact names of the buttons, and link it. If the guide
doesn't say, say so. Don't guess at a setting that may not exist. If the
guide on `main` has it and theirs doesn't, it's in a newer Linger.

If the version is behind the
[latest release](https://github.com/itsMattGuenther/Linger/releases/latest),
say so early: its notes may name this very problem.

## 3. Fix it

Find the problem here, read the guide's section, then look at what the last
column says. Work from the most likely cause to the least, one at a time, and
have the person try again after each.

| Problem | The guide's section | Look at |
|---|---|---|
| No sound, nobody hears them, the wrong microphone | `#talking` | *Sound*, below |
| Can't reach a server | `#getting-in` | *A server*, below |
| Can't sign in or make an account | `#getting-in` | Whether they have an invite, a sign-in, or only an address |
| An update won't install | `#updates` | *An update*, below |
| A screen share won't start, or is black | `#sharing-your-screen` | *A shared screen*, below |
| The talk key does nothing in a game | `#talking` | Its part on push to talk, for their system |
| No notifications, or too many | `#being-interrupted-or-not` | On a phone, `#android` too, and the phone's own settings for Linger |
| The AppImage won't open, or stays grey | `#appimage-troubleshooting` | The error it prints when started from a terminal |
| A shared video has no sound on Linux | `#worth-knowing` | Whether the decoder package is installed |
| Too small, too loud to read, the wrong colors | `#making-it-comfortable-to-read` | |
| Something about their name or status | `#making-your-name-yours`, `#your-status` | |
| Where a setting is | `#settings-and-where-they-are` | |

### Sound

**On a phone** there's no device to pick and no microphone test: check the
phone's permission for the microphone (step 5), its own volume, and whether a
headset or Bluetooth has taken over the sound. Then steps 2 and 3.

1. On a computer, in Linger, **Settings → Sound & Voice**: which microphone and speakers are
   picked, and whether they're the system default. Have them pick theirs by
   name, then press **Test** beside **Test your microphone** (not while in
   voice). That tells you whether Linger hears them at all.
2. Ask what the voice line and the voice bar say. "Voice isn't set up on this
   server" is the host's to fix, not theirs.
3. Is it one person or everybody? If nobody hears anybody, it's the server. If
   it's only how loud one friend is, that's the volume under that friend's
   name.
4. On a computer, what it has, if a device is missing from Linger's list:
   - Linux: `pactl list short sources` and `pactl list short sinks` name the
     devices, and `pactl get-default-source` the default.
     `pactl get-source-mute @DEFAULT_SOURCE@` and
     `pactl get-source-volume @DEFAULT_SOURCE@` say whether it's muted or
     turned down. Not `wpctl status`:
     it lists the apps playing sound too.
   - Windows, in PowerShell:

     ```powershell
     Get-PnpDevice -Class AudioEndpoint -PresentOnly | Format-List FriendlyName, Status
     ```

     "No matching Win32_PnPEntity objects found" means Windows has no sound device at all.

5. Whether the system lets apps use the microphone at all. On Windows, have
   the person look at the two switches the guide names. Don't read that list
   for them: under it are their other apps. On a Mac, it's **System Settings →
   Privacy & Security → Microphone**. On a phone, it's the microphone
   permission in the phone's settings for Linger.

### A server

1. Ask what they typed and what Linger said. An address on its own only signs
   in; making an account takes the whole invite link.
2. Ask the server whether it's there. This sends nothing about the person
   (`curl.exe` and `-o NUL` on Windows):

   ```bash
   curl -sS -m 10 -o /dev/null -w '%{http_code}\n' https://<server>/api/v1/health
   ```

   - `200`: the server is up and this computer reaches it. Look at the
     address in Linger, and the sign-in.
   - "Could not resolve host": the name is mistyped, or gone.
   - It times out, or another code: the server or the network between. Have
     them try another network, such as the phone's mobile data, and ask a
     friend whether it works for them. If it's down for everybody, it's the
     host's: [the host guide](https://github.com/itsMattGuenther/Linger/blob/main/docs/host-guide.md#when-something-is-wrong)
     says where to start.

The address is private: don't put it in a search, an issue, or anywhere else.

If the person **is** the host, read them that part of the host guide. Don't run
anything on the server yourself unless they ask for that command by name.

### An update

What should happen depends on how Linger was installed, so find that out first
(section 1). Then compare their version with the latest release.

- Windows `.exe` and the AppImage install by themselves, but not at once: when
  a release is a day old, Linger installs it the next time it starts, or after
  half an hour with nobody using it, and never while they're in voice or
  sharing. So waiting is normal. **Restart now** in Settings doesn't wait.
- `.msi`, `.deb` and `.rpm` wait for **Update** and the computer's password.
- Arch and Omarchy get it with the system's updates. `pacman -Q linger` is
  what's installed and `pacman -Si linger` what the last sync saw. Never
  update Linger alone with `pacman -Sy linger`: update the system.
- A copy from a store (Microsoft's, Apple's or Google's, on a computer or a
  phone) is updated by that store. The Android `.apk` is updated by hand.

If a downloaded copy still fails, the guide's way out is to install the newer
download over the old one. Not over a store's copy: that would make a second
Linger. Never remove their account or data for an update.

### A shared screen

1. Which side is it: sharing or watching? And what does Linger say, word for
   word?
2. Sharing works on Windows, Linux and macOS 14 or later. The AppImage and the
   phones can't share; phones can watch. If that's it, that's the answer.
3. Black picture: the guide's parts on PowerPoint and on games.
4. On Linux, the desktop's screen-sharing portal does the asking:

   ```bash
   systemctl --user is-active xdg-desktop-portal
   ls /usr/share/xdg-desktop-portal/portals
   gst-inspect-1.0 pipewiresrc | head -n 3
   ```

   `inactive` is normal until an app first asks for a screen: only `failed` is
   a problem. "No such element" means PipeWire's plugin is missing. If
   `gst-inspect-1.0` itself isn't there, that says nothing about the plugin:
   ask the package manager for it, such as
   `dpkg -s gstreamer1.0-pipewire`.

   There should be a portal for the person's own desktop (`hyprland.portal` on
   Hyprland, `gnome.portal` on GNOME). `gtk.portal` alone can't share a screen.
   The guide names the packages for each system.
5. On a Mac, macOS asks once whether Linger may record the screen. It's in
   **System Settings → Privacy & Security**, under screen recording.

## 4. Say how it went

Tell them what it was, what you changed and how to undo it, with the guide's
link. If you changed something that didn't help, offer to put it back. If you
didn't find it, say that plainly, and what you ruled out.

## 5. If it isn't fixed

Work out whose problem it is with [`whose-problem.md`](whose-problem.md).

If it's Linger's, or you can't tell, offer the `linger-report` skill
([`../linger-report/SKILL.md`](../linger-report/SKILL.md)): it checks whether
it's a known problem, drafts a report with nothing private in it, and files
nothing without a yes. Hand over what you've already found out, so the person
isn't asked twice.
