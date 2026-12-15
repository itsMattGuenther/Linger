//! Sharing a screen from the desktop app, captured here in the shell rather
//! than by the page: on Linux (#360, SPEC §4.20, T-1907) through the
//! desktop's portal and GStreamer, `screen_shell/linux.rs`; on Windows
//! (#1030) through Windows Graphics Capture and the graphics card's own
//! H.264 encoder, `screen_shell/windows.rs`; on a Mac (#1062) through
//! macOS's own picker, ScreenCaptureKit and VideoToolbox,
//! `screen_shell/macos.rs`. Each has why, and how.
//!
//! The page runs the share: Share and Stop, its box and preview, what to say
//! when it ends (`client/src/lib/screen/share.ts`). The shell sends the
//! frames on the screen socket to the server itself, with the computer's
//! sound, once the page hands it the server (`screen_share_send`,
//! `screen_shell/sender.rs`), so a game in front of Linger, which makes
//! Windows hold the page back, doesn't hold the share back, nor a Mac's
//! Linger window covered by what's shared; where the shell can't reach the
//! server, the page gets them on a channel of raw bytes, already encoded and
//! in the socket's shape, and sends them. Either way the preview's small
//! pictures come to the page on a channel of their own, and this does what
//! the page asks: start (which opens the desktop's picker), a key frame, the
//! preview shown or hidden, stop. One share at a time, in the window that started it;
//! closing that window, or loading its page again, stops it (`forget`).
//!
//! On a Windows whose card has no encoder that works, the page shares by
//! itself; elsewhere (the phones) these say there's nothing here.

use std::collections::HashMap;
#[cfg(target_os = "linux")]
use std::ffi::OsStr;
#[cfg(any(target_os = "linux", windows, target_os = "macos"))]
use std::sync::Arc;
use std::sync::{Mutex, MutexGuard, PoisonError};

use linger_core::screen::{ScreenCodec, ScreenQuality};
use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, Window};

#[cfg(any(target_os = "linux", windows, target_os = "macos"))]
mod common;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(any(target_os = "linux", windows, target_os = "macos"))]
mod sender;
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
    /// The share the shell sends itself: the server wants these formats, and the sound or not, so it's going.
    Want {
        codecs: Vec<ScreenCodec>,
        sound: bool,
    },
    /// A fresh access token, please (`screen_share_token`): the shell's
    /// screen socket is about to try again after a drop.
    Token,
    /// The shell's screen socket ended for good, with the server's closing
    /// code (PROTOCOL §8), or 1006 for a line that dropped and didn't come
    /// back; `after_drop` when it ended on a try after a drop.
    Closed { code: u16, after_drop: bool },
    /// What the shell has sent so far, for the details line (#1028): once a
    /// second, and when the first frame is made.
    Counts {
        captured: u64,
        codecs: HashMap<ScreenCodec, CodecCounts>,
    },
    /// The computer's sound the shell sends stopped by itself; the picture
    /// goes on.
    #[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
    SoundEnded,
}

/// One format's part of what the shell sent (`ShareSays::Counts`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct CodecCounts {
    pub sent: u64,
    pub bytes: u64,
    pub line_behind: u64,
    pub too_big: u64,
}

#[cfg(any(target_os = "linux", windows, target_os = "macos"))]
impl From<sender::Told> for ShareSays {
    fn from(told: sender::Told) -> Self {
        match told {
            sender::Told::Want { codecs, sound } => Self::Want { codecs, sound },
            sender::Told::Token => Self::Token,
            sender::Told::Closed { code, after_drop } => Self::Closed { code, after_drop },
            sender::Told::Counts(counts) => Self::Counts {
                captured: counts.captured,
                codecs: counts
                    .codecs
                    .into_iter()
                    .map(|(codec, each)| {
                        (
                            codec,
                            CodecCounts {
                                sent: each.sent,
                                bytes: each.bytes,
                                line_behind: each.line_behind,
                                too_big: each.too_big,
                            },
                        )
                    })
                    .collect(),
            },
        }
    }
}

/// Where a share's frames go: to the page, which sends them on a screen
/// socket of its own, until the shell sends them itself (`screen_share_send`).
#[cfg(any(target_os = "linux", windows, target_os = "macos"))]
#[derive(Clone, Default)]
struct Route(Arc<Mutex<Option<Arc<sender::Line>>>>);

#[cfg(any(target_os = "linux", windows, target_os = "macos"))]
impl Route {
    fn line(&self) -> Option<Arc<sender::Line>> {
        lock_route(&self.0).clone()
    }

    fn send_to(&self, line: Option<Arc<sender::Line>>) {
        *lock_route(&self.0) = line;
    }
}

#[cfg(any(target_os = "linux", windows, target_os = "macos"))]
fn lock_route<T>(held: &Mutex<T>) -> MutexGuard<'_, T> {
    held.lock().unwrap_or_else(PoisonError::into_inner)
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
    #[cfg(target_os = "macos")]
    capture: macos::Capture,
    /// Which share this is, so a socket opened for one isn't given to the next.
    #[cfg(any(target_os = "linux", windows, target_os = "macos"))]
    id: u64,
    #[cfg(any(target_os = "linux", windows, target_os = "macos"))]
    speed: common::Speed,
    /// What the page is told, for the socket the shell sends on.
    #[cfg(any(target_os = "linux", windows, target_os = "macos"))]
    says: Channel<ShareSays>,
    #[cfg(any(target_os = "linux", windows, target_os = "macos"))]
    route: Route,
    /// The socket the shell sends on, and the computer's sound going with
    /// it, once the page has handed over the server (`screen_share_send`).
    #[cfg(any(target_os = "linux", windows, target_os = "macos"))]
    sending: Option<Sending>,
}

#[cfg(any(target_os = "linux", windows, target_os = "macos"))]
struct Sending {
    sender: sender::Sender,
    /// Held, never read: dropping it stops the capture.
    _sound: Option<HeldSound>,
}

/// The computer's sound going with a share: Windows' or PipeWire's own
/// capture of it, or a Mac's share's capture with its sound turned on.
#[cfg(any(windows, target_os = "linux"))]
type HeldSound = crate::screen_sound::ForShare;
#[cfg(target_os = "macos")]
type HeldSound = macos::SoundOn;

/// The next share's `Running::id`.
#[cfg(any(target_os = "linux", windows, target_os = "macos"))]
static NEXT_SHARE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

fn lock(shares: &ScreenShares) -> MutexGuard<'_, Option<Running>> {
    shares.0.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Whether this Mac shares a screen (`macos::available`): asked for the
/// computer's sound too, which a Mac's share carries (`screen_sound.rs`,
/// #1062).
#[cfg(target_os = "macos")]
pub fn mac_shares() -> bool {
    macos::available()
}

/// Whether this app shares a screen from the shell: Linux, with the
/// desktop's screen-sharing portal and GStreamer's PipeWire and VP8 plugins;
/// Windows, with Windows Graphics Capture and a graphics card whose H.264
/// encoder works (found by encoding a few frames, once a run); a Mac on
/// macOS 14 or later whose encoder makes a few frames. Asking opens nothing.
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
    #[cfg(target_os = "macos")]
    {
        tokio::task::spawn_blocking(macos::available)
            .await
            .unwrap_or(false)
    }
    #[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
    false
}

/// The biggest of Share's options this computer's graphics card makes
/// (#1031): Original or Best where the shell's H.264 encoder on the card
/// makes a few frames that big, on Linux (NVIDIA's or VA-API's,
/// `linux::biggest`), on Windows (Media Foundation's, `windows::biggest`)
/// and on a Mac (VideoToolbox's, `macos::biggest`); High otherwise.
/// Elsewhere the page asks its own engine. Asking opens nothing.
#[tauri::command]
pub async fn screen_share_big() -> ScreenQuality {
    #[cfg(target_os = "linux")]
    {
        tokio::task::spawn_blocking(linux::biggest)
            .await
            .unwrap_or(ScreenQuality::High)
    }
    #[cfg(windows)]
    {
        tokio::task::spawn_blocking(windows::biggest)
            .await
            .unwrap_or(ScreenQuality::High)
    }
    #[cfg(target_os = "macos")]
    {
        tokio::task::spawn_blocking(macos::biggest)
            .await
            .unwrap_or(ScreenQuality::High)
    }
    #[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
    ScreenQuality::High
}

/// `quality`, or the biggest this computer makes when it's bigger: a share
/// asked for at Original size where the card stopped making H.264 that big
/// goes at the size it makes, never on the processor (#1031).
fn kept_to(quality: ScreenQuality, biggest: ScreenQuality) -> ScreenQuality {
    if quality > ScreenQuality::High && quality > biggest {
        biggest.max(ScreenQuality::High)
    } else {
        quality
    }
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

/// The formats a share offers the server, of those its capture `makes`:
/// Best's and Original's pictures are too big for VP8 on the processor, so
/// only the card's AV1 and H.264 there, where it makes them (which is where
/// those two are offered, `screen_share_big`).
#[cfg(any(target_os = "linux", windows, target_os = "macos"))]
fn offered(mut makes: Vec<ScreenCodec>, speed: common::Speed) -> Vec<ScreenCodec> {
    if speed.big() && makes.contains(&ScreenCodec::Avc1) {
        makes.retain(|codec| matches!(codec, ScreenCodec::Av1 | ScreenCodec::Avc1));
    }
    makes
}

/// Share a screen at `fps`: the system's picker opens, and once something
/// is picked its frames come on `frames`, and the preview's JPEG pictures on
/// `pictures` while it's `shown`. Answers with the formats it makes, best
/// first, for the share's hello: on Linux H.264 too where the graphics card
/// makes it (#733), on Windows H.264 alone, from the card, and on either AV1
/// first where the card makes that (#1032); on a Mac H.264 alone (#1062). Each is encoded
/// only once `screen_share_want` asks for it. Refused with `declined` when
/// the picker was closed, `no-screen` when the system gave none, and
/// `no-encoder` when it couldn't be read or encoded. `quality` is Share's
/// option (#1031), and `newer` whether the server said which it allows,
/// which a server from before didn't: High is sent at its older rate there.
/// Best and Original are made in the card's AV1 and H.264 alone.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri hands each one over by name.
pub async fn screen_share_start(
    app: AppHandle,
    window: Window,
    quality: ScreenQuality,
    newer: bool,
    shown: bool,
    frames: Channel<InvokeResponseBody>,
    pictures: Channel<InvokeResponseBody>,
    says: Channel<ShareSays>,
) -> Result<Vec<ScreenCodec>, String> {
    #[cfg(target_os = "linux")]
    {
        let biggest = if quality > ScreenQuality::High {
            tokio::task::spawn_blocking(linux::biggest)
                .await
                .unwrap_or(ScreenQuality::High)
        } else {
            ScreenQuality::High
        };
        let speed = common::speed(kept_to(quality, biggest), newer);
        stop_running(&app).await;
        let on_card = tokio::task::spawn_blocking(linux::may_scale_on_card)
            .await
            .unwrap_or(false);
        let picked = linux::pick(on_card)
            .await
            .map_err(|refused| match refused {
                linux::Refused::Declined => "declined".to_string(),
                linux::Refused::NoScreen(why) => {
                    eprintln!("linger: no screen to share: {why}");
                    "no-screen".to_string()
                }
            })?;
        // Off the async runtime: a start on the card waits up to
        // `FIRST_PICTURE_WITHIN` for its first picture (#1033), and one at a
        // size not tried yet tries AV1 there first (#1032).
        let route = Route::default();
        let outlets = outlets(frames, pictures, says.clone(), route.clone());
        let capture = tokio::task::spawn_blocking(move || {
            linux::Capture::start(picked, speed, shown, outlets)
        })
        .await
        .map_err(|_| "no-encoder".to_string())?;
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
        let formats = offered(capture.formats(), speed);
        // Another start finished while the picker was open: that one goes.
        let before = lock(&app.state::<ScreenShares>()).replace(Running {
            window: window.label().to_string(),
            capture,
            id: NEXT_SHARE.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            speed,
            says,
            route,
            sending: None,
        });
        if let Some(before) = before {
            close(before).await;
        }
        Ok(formats)
    }
    #[cfg(windows)]
    {
        let biggest = if quality > ScreenQuality::High {
            tokio::task::spawn_blocking(windows::biggest)
                .await
                .unwrap_or(ScreenQuality::High)
        } else {
            ScreenQuality::High
        };
        let speed = common::speed(kept_to(quality, biggest), newer);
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
        let route = Route::default();
        let outlets = outlets(frames, pictures, says.clone(), route.clone());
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
            id: NEXT_SHARE.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            speed,
            says,
            route,
            sending: None,
        });
        if let Some(before) = before {
            close(before).await;
        }
        Ok(formats)
    }
    #[cfg(target_os = "macos")]
    {
        let biggest = if quality > ScreenQuality::High {
            tokio::task::spawn_blocking(macos::biggest)
                .await
                .unwrap_or(ScreenQuality::High)
        } else {
            ScreenQuality::High
        };
        let speed = common::speed(kept_to(quality, biggest), newer);
        stop_running(&app).await;
        // macOS's picker is asked for on the main thread, as its windows are.
        let (answer, picked) = std::sync::mpsc::channel();
        app.run_on_main_thread(move || macos::pick(answer))
            .map_err(|_| "no-screen")?;
        let picked = tokio::task::spawn_blocking(move || picked.recv())
            .await
            .map_err(|_| "no-screen")?;
        let picked = match picked {
            Ok(Ok(picked)) => picked,
            Ok(Err(macos::Refused::Declined)) => return Err("declined".into()),
            Ok(Err(macos::Refused::NoScreen(why))) => {
                eprintln!("linger: no screen to share: {why}");
                return Err("no-screen".into());
            }
            Err(_) => return Err("no-screen".into()),
        };
        let route = Route::default();
        let outlets = outlets(frames, pictures, says.clone(), route.clone());
        let capture = tokio::task::spawn_blocking(move || {
            macos::Capture::start(picked, speed, shown, outlets)
        })
        .await
        .map_err(|_| "no-encoder")?;
        let capture = match capture {
            Ok(capture) => capture,
            Err(failed) => {
                eprintln!("linger: the shared screen couldn't be shared: {failed}");
                // macOS refusing the capture (its Screen Recording setting)
                // is a screen not given; anything else, the encoder.
                return Err(match failed {
                    macos::StartFailed::Capture(_) => "no-screen",
                    macos::StartFailed::Encoder(_) => "no-encoder",
                }
                .into());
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
            id: NEXT_SHARE.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            speed,
            says,
            route,
            sending: None,
        });
        if let Some(before) = before {
            close(before).await;
        }
        Ok(formats)
    }
    #[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
    {
        let _ = (app, window, quality, newer, shown, frames, pictures, says);
        Err("no-screen".into())
    }
}

/// Where a share's output goes: its frames to the page, or to the shell's
/// own screen socket once `route` says so; its preview's pictures, its looks
/// for black, and how it ended, each to the page.
#[cfg(any(target_os = "linux", windows, target_os = "macos"))]
#[allow(clippy::type_complexity)] // The four outlets, each named for what it takes.
fn outlets(
    frames: Channel<InvokeResponseBody>,
    pictures: Channel<InvokeResponseBody>,
    says: Channel<ShareSays>,
    route: Route,
) -> common::Outlets<
    impl Fn(Vec<u8>) + Send + Sync + 'static,
    impl Fn(Vec<u8>) + Send + Sync + 'static,
    impl Fn(bool) + Send + Sync + 'static,
    impl Fn(common::Ended) + Send + Sync + 'static,
> {
    common::Outlets {
        frame: move |frame| match route.line() {
            Some(line) => line.frame(frame),
            None => {
                let _ = frames.send(InvokeResponseBody::Raw(frame));
            }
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
    #[cfg(any(target_os = "linux", windows, target_os = "macos"))]
    if let Some(running) = lock(&app.state::<ScreenShares>()).as_ref() {
        if running.window == window.label() {
            running.capture.keyframe(codec);
        }
    }
    #[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
    let _ = (app, window, codec);
}

/// Encode the formats somebody watching the share `window` started wants,
/// as the server said them (PROTOCOL §8, `want`), and stop encoding the rest.
#[tauri::command]
pub async fn screen_share_want(app: AppHandle, window: Window, codecs: Vec<ScreenCodec>) {
    #[cfg(any(target_os = "linux", windows, target_os = "macos"))]
    if let Some(running) = lock(&app.state::<ScreenShares>()).as_ref() {
        if running.window == window.label() {
            running.capture.want(&codecs);
        }
    }
    #[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
    let _ = (app, window, codecs);
}

/// Show the preview of the share `window` started, or hide it, which stops
/// making its pictures.
#[tauri::command]
pub async fn screen_share_preview(app: AppHandle, window: Window, shown: bool) {
    #[cfg(any(target_os = "linux", windows, target_os = "macos"))]
    if let Some(running) = lock(&app.state::<ScreenShares>()).as_ref() {
        if running.window == window.label() {
            running.capture.show_preview(shown);
        }
    }
    #[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
    let _ = (app, window, shown);
}

/// What `screen_share_send` answers: the shell sends the share, and the
/// computer's sound goes with it or not.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Sends {
    sound: bool,
}

/// Send the share `window` started on the screen socket from here (#1030), to
/// `base_url`, as `session_id`, with `token`, and the computer's sound when
/// `sound` asks for it: what the page did with the frames until now. From
/// here on the page hears the socket on the share's `says`.
/// Refused with `refused` when the server can't be reached from here at all,
/// before anything is sent, or the share is gone: the page sends instead.
#[tauri::command]
pub async fn screen_share_send(
    app: AppHandle,
    window: Window,
    base_url: String,
    token: String,
    session_id: String,
    sound: bool,
) -> Result<Sends, String> {
    #[cfg(any(target_os = "linux", windows, target_os = "macos"))]
    {
        use std::sync::OnceLock;
        let (id, speed, encode, asker, says) = {
            let shares = app.state::<ScreenShares>();
            let held = lock(&shares);
            let running = held
                .as_ref()
                .filter(|running| running.window == window.label() && running.sending.is_none())
                .ok_or("refused")?;
            (
                running.id,
                running.speed,
                offered(running.capture.formats(), running.speed),
                running.capture.asker(),
                running.says.clone(),
            )
        };
        // A Mac's sound comes from the share's own capture (`macos.rs`).
        #[cfg(target_os = "macos")]
        let sounder = {
            let shares = app.state::<ScreenShares>();
            let held = lock(&shares);
            held.as_ref()
                .filter(|running| running.id == id)
                .and_then(|running| running.capture.sounder())
        };
        // The computer's sound first, so the hello can say whether it goes.
        let line: Arc<OnceLock<Arc<sender::Line>>> = Arc::default();
        let heard = if sound {
            let line = line.clone();
            let says = says.clone();
            let packet = move |packet| {
                if let Some(line) = line.get() {
                    line.sound(packet);
                }
            };
            let started = tokio::task::spawn_blocking(move || {
                #[cfg(any(windows, target_os = "linux"))]
                {
                    crate::screen_sound::for_share(packet, move |why| {
                        eprintln!("linger: the computer's sound stopped: {why}");
                        let _ = says.send(ShareSays::SoundEnded);
                    })
                }
                #[cfg(target_os = "macos")]
                {
                    let _ = says;
                    sounder
                        .ok_or_else(|| "the share stopped".to_string())
                        .and_then(|sounder| sounder.start(packet))
                }
            })
            .await;
            match started {
                Ok(Ok(heard)) => Some(heard),
                Ok(Err(why)) => {
                    eprintln!("linger: the computer's sound couldn't be shared: {why}");
                    None
                }
                Err(_) => None,
            }
        } else {
            None
        };
        let dial = sender::Dial {
            base_url,
            session_id,
            fps: u8::try_from(speed.fps).unwrap_or(60),
            encode,
            sound: heard.is_some(),
            frame_bytes: speed.frame_bytes(),
            most_waiting: speed.most_waiting(),
        };
        let tell = {
            let says = says.clone();
            move |told: sender::Told| {
                let _ = says.send(told.into());
            }
        };
        let asks = move |ask| match ask {
            sender::Ask::Want(codecs) => asker.want(&codecs),
            sender::Ask::Keyframe(codec) => asker.keyframe(Some(codec)),
        };
        let opened = sender::open(dial, token, asks, tell, sender::Timing::default()).await;
        let (sending, run) = match opened {
            Ok(opened) => opened,
            Err(sender::Refused(why)) => {
                eprintln!("linger: the app couldn't reach the server, so its window sends the share: {why}");
                let _ = tokio::task::spawn_blocking(move || drop(heard)).await;
                return Err("refused".into());
            }
        };
        let _ = line.set(sending.line());
        let sends = Sends {
            sound: heard.is_some(),
        };
        // Only for the share it was asked for, and only once: one stopped or
        // replaced while this connected isn't sent, nor one another call
        // started sending meanwhile, and this socket closes unopened.
        let refused = {
            let shares = app.state::<ScreenShares>();
            let mut held = lock(&shares);
            match held
                .as_mut()
                .filter(|running| running.id == id && running.sending.is_none())
            {
                Some(running) => {
                    running.route.send_to(Some(sending.line()));
                    running.sending = Some(Sending {
                        sender: sending,
                        _sound: heard,
                    });
                    None
                }
                None => Some((sending, heard)),
            }
        };
        if let Some(refused) = refused {
            let _ = tokio::task::spawn_blocking(move || drop(refused)).await;
            return Err("refused".into());
        }
        tauri::async_runtime::spawn(run);
        Ok(sends)
    }
    #[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
    {
        let _ = (app, window, base_url, token, session_id, sound);
        Err("refused".into())
    }
}

/// A fresh access token for the screen socket the shell sends the share
/// `window` started on, as `ShareSays::Token` asked; none when the page
/// couldn't get one, which ends the share as signed out unless the shell
/// reads it late, with a try's connection open (`screen_shell/sender.rs`).
#[tauri::command]
pub async fn screen_share_token(app: AppHandle, window: Window, token: Option<String>) {
    #[cfg(any(target_os = "linux", windows, target_os = "macos"))]
    if let Some(running) = lock(&app.state::<ScreenShares>()).as_ref() {
        if running.window == window.label() {
            if let Some(sending) = &running.sending {
                sending.sender.token(token);
            }
        }
    }
    #[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
    let _ = (app, window, token);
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
/// the desktop's on Linux, Windows' yellow border where it drew one,
/// macOS's in the menu bar.
async fn close(running: Running) {
    #[cfg(any(target_os = "linux", windows, target_os = "macos"))]
    {
        // The capture first, so nothing more goes to the socket; then the
        // socket, closed as a stop, and the computer's sound.
        running.route.send_to(None);
        let Running {
            capture, sending, ..
        } = running;
        let stopped = tokio::task::spawn_blocking(move || capture.stop()).await;
        let sent = tokio::task::spawn_blocking(move || drop(sending));
        // Beside the sound, whose recording can take a moment to stop: the
        // desktop's mark goes as soon as nothing reads the screen.
        #[cfg(target_os = "linux")]
        if let Ok(Some(picked)) = stopped {
            picked.close().await;
        }
        #[cfg(not(target_os = "linux"))]
        let _ = stopped;
        let _ = sent.await;
    }
    #[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
    let _ = running;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_big_share_is_kept_to_what_the_card_makes() {
        use ScreenQuality::{Best, High, Low, Original};
        // Asked for what the card makes: as asked.
        assert_eq!(kept_to(Original, Original), Original);
        assert_eq!(kept_to(Best, Original), Best);
        // Bigger than it makes: the biggest it does, never below High.
        assert_eq!(kept_to(Original, Best), Best);
        assert_eq!(kept_to(Original, High), High);
        assert_eq!(kept_to(Best, High), High);
        // Low and High are never changed.
        assert_eq!(kept_to(High, High), High);
        assert_eq!(kept_to(Low, High), Low);
    }

    /// The biggest option this computer's card makes, found as Share's menu
    /// finds it. NVIDIA's encoder here makes Original size; a computer with
    /// no H.264 on its card gets High. Skipped where GStreamer can't run.
    #[cfg(target_os = "linux")]
    #[test]
    fn the_biggest_option_here_is_what_the_card_makes() {
        let biggest = linux::biggest();
        eprintln!(
            "the biggest here: {biggest:?} (H.264 by {:?})",
            linux::h264_encoder()
        );
        if linux::h264_encoder().is_none() {
            assert_eq!(biggest, ScreenQuality::High);
        }
    }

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
