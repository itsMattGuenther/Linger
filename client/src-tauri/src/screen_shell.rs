//! Sharing a screen from the desktop app, captured here in the shell rather
//! than by the page: on Linux (#360, SPEC §4.20, T-1907) through the
//! desktop's portal and GStreamer, `screen_shell/linux.rs`; on Windows
//! (#1030) through Windows Graphics Capture and the graphics card's own
//! H.264 encoder, `screen_shell/windows.rs`. Each has why, and how.
//!
//! The page still runs the share: its screen socket to the server, who's
//! watching, what to say when it ends (`client/src/lib/screen/share.ts`).
//! This hands it the frames, already encoded and in the socket's shape, on a
//! channel of raw bytes, and the preview's small pictures on another, and
//! does what it asks: start (which opens the desktop's picker), a key frame,
//! the preview shown or hidden, stop. One share at a time, in the window
//! that started it; closing that window stops it (`forget`).
//!
//! On macOS, and on a Windows whose card has no encoder that works, the
//! page shares by itself, and these say there's nothing here.

#[cfg(target_os = "linux")]
use std::ffi::OsStr;
use std::sync::{Mutex, MutexGuard, PoisonError};

use linger_core::screen::ScreenCodec;
use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, Window};

#[cfg(any(target_os = "linux", windows))]
mod common;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(windows)]
mod windows;

/// What the shell tells the page about a share, besides its frames.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
pub enum ShareSays {
    /// It ended by itself: `gone` when the screen went (the desktop's own
    /// Stop, or the window shared closed), `failed` when it couldn't be read
    /// or encoded.
    Ended { why: &'static str },
    /// About once a second: whether the share is black
    /// (`client/src/lib/screen/black.ts`).
    Looks { black: bool },
}

/// The share running, if there is one.
#[derive(Default)]
pub struct ScreenShares(Mutex<Option<Running>>);

struct Running {
    /// The window that started it, and the only one it answers.
    window: String,
    #[cfg(target_os = "linux")]
    capture: linux::Capture,
    #[cfg(windows)]
    capture: windows::Capture,
}

fn lock(shares: &ScreenShares) -> MutexGuard<'_, Option<Running>> {
    shares.0.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Whether this app shares a screen from the shell: Linux, with the
/// desktop's screen-sharing portal and GStreamer's PipeWire and VP8 plugins;
/// Windows, with Windows Graphics Capture and a graphics card whose H.264
/// encoder works (found by encoding a few frames, once a run). Asking opens
/// nothing.
#[tauri::command]
pub async fn screen_share_available() -> bool {
    #[cfg(target_os = "linux")]
    {
        let encodes = tokio::task::spawn_blocking(linux::can_encode)
            .await
            .unwrap_or(false);
        encodes && linux::portal_shares().await
    }
    #[cfg(windows)]
    {
        tokio::task::spawn_blocking(windows::available)
            .await
            .unwrap_or(false)
    }
    #[cfg(not(any(target_os = "linux", windows)))]
    false
}

/// Whether the page can play a shared screen: not where WebKit draws pages
/// on the CPU, since its WebCodecs then aborts the page the moment it builds
/// a decoder (#729), and the page can't tell beforehand
/// (`client/src/lib/screen/shell.ts` `shellPlays`). Asking opens nothing.
#[tauri::command]
pub async fn screen_watch_available() -> bool {
    #[cfg(target_os = "linux")]
    {
        !draws_on_cpu(
            std::env::var_os(crate::desktop_entry::GDK_GL).as_deref(),
            std::env::var_os(DISABLE_DMABUF).as_deref(),
        )
    }
    #[cfg(not(target_os = "linux"))]
    true
}

/// WebKit's switch back to drawing pages without its DMA-BUF renderer, on
/// for any value but `0`. Linger never sets it.
#[cfg(target_os = "linux")]
const DISABLE_DMABUF: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";

/// Whether WebKit draws this process's pages on the CPU, with no shared GL
/// display: GTK's GL off (`disable` among `GDK_GL`'s flags, set by
/// `linux_startup` on NVIDIA's legacy driver, #229, or by hand), or WebKit's
/// DMA-BUF renderer off. WebKitGTK 2.54's WebCodecs decoder hands GStreamer
/// that display's GL context, and with none there it hits a release assert
/// (`PlatformDisplay::sharedDisplay`). Both were measured aborting (#729).
/// GTK reads `GDK_GL` as debug flags: any case, split on `:;, `, and `all`
/// is every flag.
#[cfg(target_os = "linux")]
fn draws_on_cpu(gdk_gl: Option<&OsStr>, disable_dmabuf: Option<&OsStr>) -> bool {
    let gl_off = gdk_gl.and_then(OsStr::to_str).is_some_and(|flags| {
        flags
            .split([':', ';', ',', ' ', '\t'])
            .any(|flag| flag.eq_ignore_ascii_case("disable") || flag.eq_ignore_ascii_case("all"))
    });
    gl_off || disable_dmabuf.is_some_and(|value| value != OsStr::new("0"))
}

/// Share a screen at `fps`: the system's picker opens, and once something
/// is picked its frames come on `frames`, and the preview's JPEG pictures on
/// `pictures` while it's `shown`. Answers with the formats it makes, best
/// first, for the share's hello: on Linux H.264 too where the graphics card
/// makes it (#733), on Windows H.264 alone, from the card. Each is encoded
/// only once `screen_share_want` asks for it. Refused with `declined` when
/// the picker was closed, `no-screen` when the system gave none, and
/// `no-encoder` when it couldn't be read or encoded.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri hands each one over by name.
pub async fn screen_share_start(
    app: AppHandle,
    window: Window,
    fps: u8,
    shown: bool,
    frames: Channel<InvokeResponseBody>,
    pictures: Channel<InvokeResponseBody>,
    says: Channel<ShareSays>,
) -> Result<Vec<ScreenCodec>, String> {
    #[cfg(target_os = "linux")]
    {
        let speed = common::speed(fps).ok_or("not a speed")?;
        stop_running(&app).await;
        let picked = linux::pick().await.map_err(|refused| match refused {
            linux::Refused::Declined => "declined".to_string(),
            linux::Refused::NoScreen(why) => {
                eprintln!("linger: no screen to share: {why}");
                "no-screen".to_string()
            }
        })?;
        let capture = linux::Capture::start(picked, speed, shown, outlets(frames, pictures, says));
        let capture = match capture {
            Ok(capture) => capture,
            Err(failed) => {
                eprintln!("linger: the shared screen couldn't be read: {}", failed.why);
                failed.picked.close().await;
                return Err("no-encoder".into());
            }
        };
        // The window that asked closed while the picker was open: its
        // `forget` has been and gone, so nothing would stop this one.
        if app.get_webview_window(window.label()).is_none() {
            if let Some(picked) = capture.stop() {
                picked.close().await;
            }
            return Err("no-screen".into());
        }
        let formats = capture.formats();
        // Another start finished while the picker was open: that one goes.
        let before = lock(&app.state::<ScreenShares>()).replace(Running {
            window: window.label().to_string(),
            capture,
        });
        if let Some(before) = before {
            close(before).await;
        }
        Ok(formats)
    }
    #[cfg(windows)]
    {
        let speed = common::speed(fps).ok_or("not a speed")?;
        // A share from here failed in another window, which had asked
        // before then: this one shares from its page instead.
        if windows::gave_up() {
            return Err("no-encoder".into());
        }
        stop_running(&app).await;
        let hwnd = window.hwnd().map_err(|_| "no-screen")?.0 as isize;
        // Windows' picker opens on the window's own thread, the main one.
        let (answer, picked) = std::sync::mpsc::channel();
        app.run_on_main_thread(move || windows::pick(hwnd, answer))
            .map_err(|_| "no-screen")?;
        let picked = tokio::task::spawn_blocking(move || picked.recv())
            .await
            .map_err(|_| "no-screen")?;
        let item = match picked {
            Ok(Ok(item)) => item,
            Ok(Err(windows::Refused::Declined)) => return Err("declined".into()),
            Ok(Err(windows::Refused::NoScreen(why))) => {
                eprintln!("linger: no screen to share: {why}");
                return Err("no-screen".into());
            }
            Err(_) => return Err("no-screen".into()),
        };
        let outlets = outlets(frames, pictures, says);
        let capture = tokio::task::spawn_blocking(move || {
            windows::Capture::start(item, speed, shown, outlets, windows::Which::Card)
        })
        .await
        .map_err(|_| "no-encoder")?;
        let capture = match capture {
            Ok(capture) => capture,
            Err(why) => {
                eprintln!("linger: the shared screen couldn't be encoded: {why}");
                return Err("no-encoder".into());
            }
        };
        // The window that asked closed while the picker was open.
        if app.get_webview_window(window.label()).is_none() {
            let _ = tokio::task::spawn_blocking(move || capture.stop()).await;
            return Err("no-screen".into());
        }
        let formats = capture.formats();
        let before = lock(&app.state::<ScreenShares>()).replace(Running {
            window: window.label().to_string(),
            capture,
        });
        if let Some(before) = before {
            close(before).await;
        }
        Ok(formats)
    }
    #[cfg(not(any(target_os = "linux", windows)))]
    {
        let _ = (app, window, fps, shown, frames, pictures, says);
        Err("no-screen".into())
    }
}

/// Where a share's output goes: its frames, its preview's pictures, its
/// looks for black, and how it ended, each to the page.
#[cfg(any(target_os = "linux", windows))]
#[allow(clippy::type_complexity)] // The four outlets, each named for what it takes.
fn outlets(
    frames: Channel<InvokeResponseBody>,
    pictures: Channel<InvokeResponseBody>,
    says: Channel<ShareSays>,
) -> common::Outlets<
    impl Fn(Vec<u8>) + Send + Sync + 'static,
    impl Fn(Vec<u8>) + Send + Sync + 'static,
    impl Fn(bool) + Send + Sync + 'static,
    impl Fn(common::Ended) + Send + Sync + 'static,
> {
    common::Outlets {
        frame: move |frame| {
            let _ = frames.send(InvokeResponseBody::Raw(frame));
        },
        picture: move |picture| {
            let _ = pictures.send(InvokeResponseBody::Raw(picture));
        },
        looked: {
            let says = says.clone();
            move |black| {
                let _ = says.send(ShareSays::Looks { black });
            }
        },
        ended: move |ended| {
            let why = match ended {
                common::Ended::Gone => "gone",
                common::Ended::Failed(error) => {
                    eprintln!("linger: the shared screen couldn't be read: {error}");
                    "failed"
                }
            };
            let _ = says.send(ShareSays::Ended { why });
        },
    }
}

/// Make the next frame of `codec` a key frame, or of every format it makes
/// when there's none (somebody new is watching, or a watcher fell behind),
/// for the share `window` started.
#[tauri::command]
pub async fn screen_share_keyframe(app: AppHandle, window: Window, codec: Option<ScreenCodec>) {
    #[cfg(any(target_os = "linux", windows))]
    if let Some(running) = lock(&app.state::<ScreenShares>()).as_ref() {
        if running.window == window.label() {
            running.capture.keyframe(codec);
        }
    }
    #[cfg(not(any(target_os = "linux", windows)))]
    let _ = (app, window, codec);
}

/// Encode the formats somebody watching the share `window` started wants,
/// as the server said them (PROTOCOL §8, `want`), and stop encoding the rest.
#[tauri::command]
pub async fn screen_share_want(app: AppHandle, window: Window, codecs: Vec<ScreenCodec>) {
    #[cfg(any(target_os = "linux", windows))]
    if let Some(running) = lock(&app.state::<ScreenShares>()).as_ref() {
        if running.window == window.label() {
            running.capture.want(&codecs);
        }
    }
    #[cfg(not(any(target_os = "linux", windows)))]
    let _ = (app, window, codecs);
}

/// Show the preview of the share `window` started, or hide it, which stops
/// making its pictures.
#[tauri::command]
pub async fn screen_share_preview(app: AppHandle, window: Window, shown: bool) {
    #[cfg(any(target_os = "linux", windows))]
    if let Some(running) = lock(&app.state::<ScreenShares>()).as_ref() {
        if running.window == window.label() {
            running.capture.show_preview(shown);
        }
    }
    #[cfg(not(any(target_os = "linux", windows)))]
    let _ = (app, window, shown);
}

/// Stop the share `window` started.
#[tauri::command]
pub async fn screen_share_stop(app: AppHandle, window: Window) {
    let running = taken_from(&app, window.label());
    if let Some(running) = running {
        close(running).await;
    }
}

/// A window has gone: a share it started stops with it.
pub fn forget(app: &AppHandle, label: &str) {
    if let Some(running) = taken_from(app, label) {
        tauri::async_runtime::spawn(close(running));
    }
}

/// The share `label`'s window started, taken out, if that's the one running.
fn taken_from(app: &AppHandle, label: &str) -> Option<Running> {
    let shares = app.state::<ScreenShares>();
    let mut held = lock(&shares);
    if held.as_ref().is_some_and(|running| running.window == label) {
        held.take()
    } else {
        None
    }
}

async fn stop_running(app: &AppHandle) {
    let running = lock(&app.state::<ScreenShares>()).take();
    if let Some(running) = running {
        close(running).await;
    }
}

/// Stop reading, and end the system's session so its "sharing" mark goes:
/// the desktop's on Linux, Windows' yellow border where it drew one.
async fn close(running: Running) {
    #[cfg(target_os = "linux")]
    if let Some(picked) = running.capture.stop() {
        picked.close().await;
    }
    #[cfg(windows)]
    let _ = tokio::task::spawn_blocking(move || running.capture.stop()).await;
    #[cfg(not(any(target_os = "linux", windows)))]
    let _ = running;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_the_shell_says_reads_as_the_page_reads_it() {
        // `lib/screen/shell.ts`: { op: "ended", why: "gone" | "failed" }.
        let said = serde_json::to_value(ShareSays::Ended { why: "gone" }).expect("json");
        assert_eq!(said, serde_json::json!({ "op": "ended", "why": "gone" }));
        // `lib/screen/shell.ts`: { op: "looks", black }.
        let said = serde_json::to_value(ShareSays::Looks { black: true }).expect("json");
        assert_eq!(said, serde_json::json!({ "op": "looks", "black": true }));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_screen_isnt_played_where_webkit_draws_on_the_cpu() {
        fn on(value: &str) -> Option<&OsStr> {
            Some(OsStr::new(value))
        }
        // The GPU path, the usual case: nothing set, or GTK's other GL flags.
        assert!(!draws_on_cpu(None, None));
        assert!(!draws_on_cpu(on("gles"), None));
        assert!(!draws_on_cpu(on(""), None));
        assert!(!draws_on_cpu(None, on("0")));
        // GTK's GL off: what `linux_startup` sets on NVIDIA's legacy driver (#229).
        assert!(draws_on_cpu(on("disable"), None));
        assert!(draws_on_cpu(on("gles,DISABLE"), None));
        assert!(draws_on_cpu(on("all"), None));
        // WebKit's DMA-BUF renderer off, by hand, with any value but 0.
        assert!(draws_on_cpu(None, on("1")));
        assert!(draws_on_cpu(None, on("")));
    }
}
