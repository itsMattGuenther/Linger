//! The computer's sound in a screen share (#736, SPEC §4.20, PROTOCOL §8
//! "The computer's sound"), both ends of it in the shell.
//!
//! **Sharing.** This captures the computer's sound, less everything Linger
//! plays, as 20 ms Opus packets already in the socket's shape. Where the
//! shell sends the share itself (`screen_shell/sender.rs`), `for_share`
//! hands each one to the shell's line, which stamps it on the share's own
//! clock and sends it; where the page runs the share's screen socket
//! (`client/src/lib/screen/share.ts`), it gets each one on a channel of raw
//! bytes, and does the same. Windows captures through its
//! process loopback (`screen_sound/windows.rs`), and Linux through PipeWire,
//! every program's output linked to a capture of Linger's but Linger's own
//! (#1034, `screen_sound/linux.rs`). One capture at a time, for the window
//! that started it; closing that window stops it (`forget`).
//!
//! **Watching.** The page hands each packet that came on its watch socket
//! here, and this plays it in the call, through the Speakers picked in
//! Settings, mixed over the voices the way Linger's own sounds are (#250):
//! watching is being in voice, so there is always a call to play it in. A
//! phone plays it in the page instead (`client/src/lib/screen/listen.ts`).

#[cfg(target_os = "linux")]
mod linux;
mod pack;
#[cfg(windows)]
mod windows;

/// This system's capture of the computer's sound.
#[cfg(target_os = "linux")]
use linux as platform;
#[cfg(windows)]
use windows as platform;

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};

use linger_core::screen::{ScreenSoundHead, SCREEN_FRAME_HEADER_BYTES};
use serde::Serialize;
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request};
use tauri::{AppHandle, Manager, Window};

use crate::held::Held;
use crate::voice_commands;

/// The header a played packet names its server in: the server whose call
/// it plays in, as the page knows it.
const SERVER_HEADER: &str = "linger-server";

/// What the shell tells the page about the sound it captures, besides the
/// sound.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
pub enum SoundSays {
    /// It stopped by itself: Windows or PipeWire stopped giving sound, and
    /// opening it again didn't help. The share carries on without it.
    Ended,
}

/// The sound being captured, and each server's being played.
#[derive(Default)]
pub struct ScreenSounds {
    capturing: Held<Capturing>,
    /// The watched share's sound, by server: what turns its packets back
    /// into sound.
    listening: Mutex<HashMap<String, pack::Listener>>,
}

struct Capturing {
    /// The window that started it, and the only one it answers.
    window: String,
    /// Held, never read: dropping it stops the capture.
    #[cfg(windows)]
    _capture: windows::Capture,
    #[cfg(target_os = "linux")]
    _capture: linux::Capture,
}

fn lock<T>(held: &Mutex<T>) -> MutexGuard<'_, T> {
    held.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Whether this app can share the computer's sound: Windows 10 2004 or
/// later, Linux with PipeWire 1.4 or later playing the sound, and its
/// tools (#1034), or a Mac that shares a screen, whose capture carries the
/// sound too (#1062). Asking opens no recording.
#[tauri::command]
pub async fn screen_sound_available() -> bool {
    #[cfg(windows)]
    {
        windows::available()
    }
    #[cfg(target_os = "linux")]
    {
        tokio::task::spawn_blocking(linux::available)
            .await
            .unwrap_or(false)
    }
    #[cfg(target_os = "macos")]
    {
        tokio::task::spawn_blocking(crate::screen_shell::mac_shares)
            .await
            .unwrap_or(false)
    }
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    false
}

/// Start capturing the computer's sound for the share `window` runs: each
/// packet comes on `sounds`, and `says` is told if it stops by itself.
/// Refused with `no-sound` when it can't start; the share carries on
/// without it.
#[tauri::command]
pub async fn screen_sound_start(
    app: AppHandle,
    window: Window,
    sounds: Channel<InvokeResponseBody>,
    says: Channel<SoundSays>,
) -> Result<(), String> {
    #[cfg(any(windows, target_os = "linux"))]
    {
        let state = app.state::<ScreenSounds>();
        let page = state.capturing.asking(window.label());
        let before = state.capturing.take_if(|_| true);
        let started = tokio::task::spawn_blocking(move || {
            drop(before);
            platform::Capture::start(
                move |packet| {
                    let _ = sounds.send(InvokeResponseBody::Raw(packet));
                },
                move |why| {
                    eprintln!("linger: the computer's sound stopped: {why}");
                    let _ = says.send(SoundSays::Ended);
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?;
        let capture = started.map_err(|why| {
            eprintln!("linger: the computer's sound couldn't be shared: {why}");
            "no-sound".to_string()
        })?;
        let capturing = Capturing {
            window: page.window().to_string(),
            _capture: capture,
        };
        // What's left over is stopped: the capture this one replaces, or this
        // one, when the page that asked has gone meanwhile (#1074), or its
        // window had before this began.
        let kept = match app.get_webview_window(page.window()) {
            Some(_) => state.capturing.keep(&page, capturing),
            None => Err(capturing),
        };
        let (over, answer) = match kept {
            Ok(before) => (before, Ok(())),
            Err(unkept) => (Some(unkept), Err("no-sound".into())),
        };
        if let Some(over) = over {
            let _ = tokio::task::spawn_blocking(move || drop(over)).await;
        }
        answer
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = (app, window, sounds, says);
        Err("no-sound".into())
    }
}

/// The computer's sound from a Mac's screen capture (#1062,
/// `screen_shell/macos.rs`), whose own capture hands it over: cut into 20 ms
/// Opus packets in the socket's shape, stamped on the system's clock, for
/// the share's screen socket.
#[cfg(target_os = "macos")]
pub struct Packets(pack::Packetizer);

#[cfg(target_os = "macos")]
impl Packets {
    /// # Errors
    ///
    /// When libopus won't make an encoder.
    pub fn new() -> Result<Self, String> {
        pack::Packetizer::new()
            .map(Self)
            .map_err(|error| error.to_string())
    }

    /// Interleaved stereo at 48 kHz whose first sample was captured at
    /// `micros`: every whole packet it completes, ready to send.
    pub fn push(&mut self, micros: u64, samples: &[i16]) -> Vec<Vec<u8>> {
        self.0
            .push(micros, samples)
            .into_iter()
            .map(|made| {
                let mut wire = ScreenSoundHead {
                    micros: made.micros,
                }
                .write()
                .to_vec();
                wire.extend_from_slice(&made.opus);
                wire
            })
            .collect()
    }
}

#[cfg(target_os = "macos")]
pub use pack::{stereo_from_interleaved, stereo_from_planes};

/// The computer's sound captured for a share the shell sends itself
/// (#1030, `screen_shell/sender.rs`), not for the page: each packet goes to
/// the screen socket, which puts it on the frames' clock. Dropping it stops
/// the capture.
#[cfg(any(windows, target_os = "linux"))]
pub struct ForShare(#[allow(dead_code)] platform::Capture);

/// Start capturing the computer's sound for a share the shell sends: each
/// packet, wire-shaped and stamped on the system's clock, goes to `packet`,
/// and `ended` is told if it stops by itself.
///
/// # Errors
///
/// Why it couldn't start: an older Windows, or no loopback; PipeWire or its
/// tools on Linux.
#[cfg(any(windows, target_os = "linux"))]
pub fn for_share(
    packet: impl FnMut(Vec<u8>) + Send + 'static,
    ended: impl FnOnce(String) + Send + 'static,
) -> Result<ForShare, String> {
    #[cfg(windows)]
    if !windows::available() {
        return Err("this Windows has no process loopback".into());
    }
    platform::Capture::start(packet, ended).map(ForShare)
}

/// Stop capturing the sound `window` started.
#[tauri::command]
pub async fn screen_sound_stop(app: AppHandle, window: Window) {
    let capturing = app
        .state::<ScreenSounds>()
        .capturing
        .take_if(|capturing| capturing.window == window.label());
    if let Some(capturing) = capturing {
        let _ = tokio::task::spawn_blocking(move || drop(capturing)).await;
    }
}

/// A window has gone, or loaded again: a capture it started stops, and one
/// it's still starting stops as soon as it has (#1074).
pub fn forget(app: &AppHandle, label: &str) {
    let capturing = app
        .state::<ScreenSounds>()
        .capturing
        .forget(label, |capturing| capturing.window == label);
    if let Some(capturing) = capturing {
        // Stopping waits for the capture's threads: on Windows up to a tenth
        // of a second, on Linux for a look at the graph under way.
        std::thread::spawn(move || drop(capturing));
    }
}

/// Play one packet of a watched share's sound, as it came on the watch
/// socket (the body, raw), in the call on the server the `linger-server`
/// header names.
#[tauri::command]
pub async fn screen_sound_play(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(packet) = request.body() else {
        return Err("not sound".into());
    };
    let server = request
        .headers()
        .get(SERVER_HEADER)
        .and_then(|value| value.to_str().ok())
        .ok_or("no server")?
        .to_string();
    let head = ScreenSoundHead::read(packet).ok_or("not sound")?;
    let opus = &packet[SCREEN_FRAME_HEADER_BYTES..];
    let stereo = {
        let sounds = app.state::<ScreenSounds>();
        let mut listening = lock(&sounds.listening);
        let listener = match listening.entry(server.clone()) {
            std::collections::hash_map::Entry::Occupied(held) => held.into_mut(),
            std::collections::hash_map::Entry::Vacant(empty) => {
                empty.insert(pack::Listener::new().map_err(|error| error.to_string())?)
            }
        };
        listener.hear(head.micros, opus)
    };
    if !stereo.is_empty() {
        voice_commands::screen_sound(&app, &server, &stereo).await;
    }
    Ok(())
}

/// How loud the watched share's sound plays on `base_url`, 0 to 1: the
/// watcher's own, from beside the screen.
#[tauri::command]
pub async fn screen_sound_volume(app: AppHandle, base_url: String, volume: f32) {
    voice_commands::screen_volume(&app, &base_url, volume).await;
}

/// The watched share's sound on `base_url` is over: watching ended, or its
/// sound button was turned off. What was waiting to play goes.
#[tauri::command]
pub async fn screen_sound_end(app: AppHandle, base_url: String) {
    lock(&app.state::<ScreenSounds>().listening).remove(&base_url);
    voice_commands::screen_quiet(&app, &base_url).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A Mac offers "Share the computer's sound" wherever it shares a
    /// screen, since the share's own capture carries the sound (#1062).
    /// GitHub's Mac shares one, so there (`screen-mac.yml` sets
    /// `LINGER_MAC_SHARES`) it must be a yes.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_mac_that_shares_a_screen_offers_its_sound() {
        let shares = crate::screen_shell::mac_shares();
        eprintln!("note: this Mac shares a screen: {shares}");
        if std::env::var_os("LINGER_MAC_SHARES").is_some() {
            assert!(shares, "GitHub's Mac shares a screen");
        }
        assert_eq!(
            tauri::async_runtime::block_on(screen_sound_available()),
            shares
        );
    }

    #[test]
    fn what_the_shell_says_reads_as_the_page_reads_it() {
        // `lib/screen/sound.ts`: { op: "ended" }.
        let said = serde_json::to_value(SoundSays::Ended).expect("json");
        assert_eq!(said, serde_json::json!({ "op": "ended" }));
    }
}
