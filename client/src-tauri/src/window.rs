//! The main window, built here rather than by Tauri's config so its frame can
//! depend on the desktop it opens on.
//!
//! On a Wayland session GTK draws the title bar itself (client-side
//! decorations), whatever the compositor would have done. Hyprland draws no
//! title bars and leaves moving, resizing and closing to its own keys, so the
//! GTK bar is a second frame nobody asked for (#130). Other desktops keep the
//! bar: GNOME, for one, draws nothing, and without it the window could not be
//! moved or closed with the mouse.

use std::collections::BTreeSet;
use std::sync::Mutex;

use tauri::{App, AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

/// Window positions and sizes, remembered on this computer (T-1808): where
/// each window was and how big, restored when it opens again, the chat
/// window's and every popped-out conversation's included.
pub fn remembered_windows() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_window_state::Builder::default()
        .with_state_flags(remembered())
        .build()
}

/// What is remembered of a window: only size, position and maximized.
/// Whether a window has a frame depends on the desktop it opens on
/// (`create`), not on last time.
fn remembered() -> StateFlags {
    StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED
}

/// Create every window in `tauri.conf.json`, with the title bar dropped on
/// Hyprland. The config marks them `"create": false` so Tauri doesn't build
/// them first; changing the frame after the window is on screen would flash
/// the bar and resize the page underneath it. The one window there is the
/// list: its own page, tall and narrow, with no system title bar on any
/// desktop, because every window draws its own (`docs/design/buddy-list.md`);
/// a Mac keeps only Apple's three buttons (`framed`).
pub fn create(app: &App) -> tauri::Result<()> {
    let decorated = !on_hyprland(
        std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE").as_deref(),
        std::env::var_os("XDG_CURRENT_DESKTOP").as_deref(),
    );
    // Restarted to update (#772): back in the tray if the list was there, or
    // without taking the focus after a restart nobody pressed.
    let come_back = crate::updates::take_come_back(app);
    let in_tray = come_back == crate::updates::ComeBack::Tray;
    for config in &app.config().app.windows {
        // The list holds the message box beside it (#337): on Linux its
        // dropped files come through the shell (`dropped.rs`, #673).
        let mut config = config.clone();
        config.drag_drop_enabled = crate::dropped::THROUGH_THE_SHELL;
        let hide = in_tray && config.label == OWNER;
        if hide {
            config.visible = false;
        }
        if come_back == crate::updates::ComeBack::Behind && config.label == OWNER {
            config.focus = false;
        }
        // In The door's navy: Linger opens on it, then its page draws the
        // theme (#965, `theme.rs`), as the phones open on it.
        framed(
            WebviewWindowBuilder::from_config(app, &config)?,
            config.decorations && decorated,
        )
        .background_color(crate::theme::window_color())
        .build()?;
        if hide {
            page_seen(app.handle(), OWNER, false);
        }
    }
    Ok(())
}

/// Where Apple's red, yellow and green buttons sit on a Mac (#1060): the
/// close button's left edge, and how far below the window's top edge tao
/// puts the bottom of the strip they sit in, chosen so the three are in the
/// middle of Linger's 40-pixel title bar (`--titlebar`), as GitHub's Mac
/// shows it (`scripts/mac-sandbox-check.sh`). The bar leaves room for them
/// (`--mac-window-buttons`, `TitleBar.css`).
#[cfg(target_os = "macos")]
const MAC_BUTTONS: (f64, f64) = (14.0, 22.0);

/// A window's frame. Linger draws its own title bar on every window
/// (docs/design/architecture.md, Title bars), so the desktop draws none,
/// with one exception: a Mac keeps Apple's red, yellow and green buttons
/// (#1060), the way Mac apps that draw their own title bar do. macOS draws
/// them over the page's own bar, in its top-left corner, and the title it
/// would have drawn beside them is hidden. Red asks the window to close,
/// as Linger's own close button does (`on_event`), so the list goes to the
/// menu bar. Elsewhere `desktop_frame` says whether the desktop draws its
/// frame, which no window asks for today (`create`).
fn framed<'a, R: tauri::Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
    desktop_frame: bool,
) -> WebviewWindowBuilder<'a, R, M> {
    #[cfg(target_os = "macos")]
    {
        let _ = desktop_frame;
        builder
            .decorations(true)
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(MAC_BUTTONS.0, MAC_BUTTONS.1))
    }
    #[cfg(not(target_os = "macos"))]
    builder.decorations(desktop_frame)
}

/// Linger clicked in the Dock, or opened again, on a Mac (#1060): the list
/// comes back if it isn't showing (in the menu bar, or minimized), as the
/// menu bar icon's Show Linger brings it, even with a conversation's own
/// window open. With the list showing, macOS brings Linger's windows
/// forward itself. Here rather than in `lib.rs` so the Mac check
/// (`mac.yml`, which runs when this file changes) builds it.
#[cfg(target_os = "macos")]
pub fn reopened(app: &AppHandle) {
    let hidden = app
        .get_webview_window(OWNER)
        .is_some_and(|list| !list.is_visible().unwrap_or(true));
    if hidden {
        crate::tray::show_list(app);
    }
}

/// Who takes a file dropped on a window. The page, everywhere but Linux: Tauri's
/// own drop handling is off, since on Windows it kept drops from the page
/// (COMP-11, lib/drops.ts). On Linux WebKitGTK hides dropped files from the
/// page, so a window with a message box takes them through Tauri there and the
/// page asks for them (`dropped.rs`, #673). A window without one leaves them to
/// the page, which refuses them.
fn with_drops<'a, R: tauri::Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
    message_box: bool,
) -> WebviewWindowBuilder<'a, R, M> {
    if message_box && crate::dropped::THROUGH_THE_SHELL {
        builder
    } else {
        builder.disable_drag_drop_handler()
    }
}

/// The owner window's label. Only it may open the Buddy list client's other
/// windows (docs/design/architecture.md, "Window management").
pub(crate) const OWNER: &str = "main";

/// The page for one conversation in a window of its own: popped out of the
/// tabs beside the list, or every conversation when each opens in its own
/// (#337). The address is built here from a fixed pattern, never taken from
/// the page, so no window can be told to load something else. `server` must
/// be a plain origin and `room` an id; anything else is refused.
fn conversation_url(server: &str, room: &str) -> Result<String, String> {
    if !is_origin(server) {
        return Err("not a server address".into());
    }
    if room.is_empty()
        || room.len() > 64
        || !room.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err("not a room id".into());
    }
    Ok(format!(
        "next.html?window=chat&server={}&room={}",
        escape(server),
        escape(room)
    ))
}

/// A message to open a conversation at (a search hit, a media tile): an id,
/// added to the address only when it is one.
fn at_message(url: String, message: Option<&str>) -> Result<String, String> {
    match message {
        None => Ok(url),
        Some(id)
            if !id.is_empty()
                && id.len() <= 64
                && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') =>
        {
            Ok(format!("{url}&message={}", escape(id)))
        }
        Some(_) => Err("not a message id".into()),
    }
}

/// A share to open a conversation watching (#746): Watch pressed in the
/// list's voice bar, for a share in that conversation's voice. The sharer's
/// session id, added to the address only when it is one.
fn watching(url: String, session: Option<&str>) -> Result<String, String> {
    match session {
        None => Ok(url),
        Some(id)
            if !id.is_empty()
                && id.len() <= 64
                && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') =>
        {
            Ok(format!("{url}&watch={}", escape(id)))
        }
        Some(_) => Err("not a session id".into()),
    }
}

/// The Settings window's label: one, whichever window asked for it.
const SETTINGS: &str = "settings";

/// Search and the media collection each have one window of their own
/// (decision 15, the prototype's choice).
const SEARCH: &str = "search";
const MEDIA: &str = "media";

/// The page for the Settings window, opened on a section when one is named,
/// and on one of your servers when one is (with several, each its own you).
/// A section is a short lowercase key (`profile`, `invites`) and a server a
/// plain origin; anything else is refused rather than put into the address.
fn settings_url(section: Option<&str>, server: Option<&str>) -> Result<String, String> {
    let mut url = String::from("next.html?window=settings");
    match section {
        None => {}
        Some(key)
            if !key.is_empty()
                && key.len() <= 24
                && key.bytes().all(|b| b.is_ascii_lowercase() || b == b'-') =>
        {
            url.push_str(&format!("&section={key}"));
        }
        Some(_) => return Err("not a settings section".into()),
    }
    match server {
        None => {}
        Some(origin) if is_origin(origin) => url.push_str(&format!("&server={}", escape(origin))),
        Some(_) => return Err("not a server address".into()),
    }
    Ok(url)
}

/// What an open Settings window is asked to show (`next:section`).
#[derive(Clone, serde::Serialize)]
struct SettingsAsked<'a> {
    section: Option<&'a str>,
    server: Option<&'a str>,
}

/// One window per conversation: the label is made from the conversation, so
/// asking again brings the same window forward rather than opening a second.
/// FNV-1a, because it gives the same label in every run and every build,
/// which std's hasher does not promise.
fn conversation_label(server: &str, room: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in server
        .bytes()
        .chain(std::iter::once(b'#'))
        .chain(room.bytes())
    {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("chat-{hash:016x}")
}

/// A room's window is tall, for reading; a DM's is smaller (the prototype's
/// sizes). Anything else is refused.
fn conversation_size(kind: &str) -> Result<(f64, f64), String> {
    match kind {
        "room" => Ok((560.0, 760.0)),
        "dm" => Ok((460.0, 500.0)),
        _ => Err("not a kind of conversation".into()),
    }
}

/// `https://host[:port]` or `http://host[:port]`, with nothing after it.
fn is_origin(value: &str) -> bool {
    let Some(rest) = value
        .strip_prefix("https://")
        .or_else(|| value.strip_prefix("http://"))
    else {
        return false;
    };
    !rest.is_empty()
        && rest.len() <= 255
        && rest
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':' | b'[' | b']'))
}

/// Percent-encode everything but the unreserved characters (RFC 3986).
fn escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// What a conversation's own window, already open, is told when asked to
/// show a message in it, or to watch a share in its voice (#746).
#[derive(Clone, serde::Serialize)]
struct OpenConversation<'a> {
    server: &'a str,
    room: &'a str,
    message: Option<&'a str>,
    watch: Option<&'a str>,
}

/// Open one conversation in a window of its own, or bring its window forward.
/// Only the list window may ask; the tabs beside the list are in it, and a
/// conversation's own window asks it (an intent).
///
/// **Every command here that builds a window is `async`, and must stay so.**
/// On Windows, building a WebView2 window from a synchronous command
/// deadlocks: the new window comes up white and never answers, which is what
/// 0.4.0 shipped (tauri-apps/wry#583). Async commands run off the main thread,
/// and the build hands the window to it properly.
#[tauri::command]
pub async fn next_open_conversation(
    app: AppHandle,
    window: WebviewWindow,
    server: String,
    room: String,
    kind: String,
    message: Option<String>,
    watch: Option<String>,
) -> Result<(), String> {
    if window.label() != OWNER {
        return Err("only the list window opens windows".into());
    }
    let url = watching(
        at_message(conversation_url(&server, &room)?, message.as_deref())?,
        watch.as_deref(),
    )?;
    let (width, height) = conversation_size(&kind)?;
    let label = conversation_label(&server, &room);
    if let Some(open) = app.get_webview_window(&label) {
        let _ = open.unminimize();
        let _ = open.set_focus();
        // Asked for a message, or to watch a share: the window already
        // showing the conversation goes to it.
        if message.is_some() || watch.is_some() {
            return app
                .emit_to(
                    label.as_str(),
                    "next:open",
                    OpenConversation {
                        server: &server,
                        room: &room,
                        message: message.as_deref(),
                        watch: watch.as_deref(),
                    },
                )
                .map_err(|e| e.to_string());
        }
        return Ok(());
    }
    framed(
        with_drops(
            WebviewWindowBuilder::new(&app, label, WebviewUrl::App(url.into())),
            true,
        ),
        false,
    )
    .title("Linger")
    .inner_size(width, height)
    .min_inner_size(360.0, 360.0)
    .background_color(crate::theme::window_color())
    .build()
    .map(|_| ())
    .map_err(|e| e.to_string())
}

/// Open the Settings window, on a section and a server if they're named, or
/// bring it forward and tell it to show them. Only the list window may ask; a
/// chat window asks the list window (an intent).
#[tauri::command]
pub async fn next_open_settings(
    app: AppHandle,
    window: WebviewWindow,
    section: Option<String>,
    server: Option<String>,
) -> Result<(), String> {
    if window.label() != OWNER {
        return Err("only the list window opens windows".into());
    }
    let url = settings_url(section.as_deref(), server.as_deref())?;
    if let Some(open) = app.get_webview_window(SETTINGS) {
        let _ = open.unminimize();
        let _ = open.set_focus();
        return app
            .emit_to(
                SETTINGS,
                "next:section",
                SettingsAsked {
                    section: section.as_deref(),
                    server: server.as_deref(),
                },
            )
            .map_err(|e| e.to_string());
    }
    framed(
        with_drops(
            WebviewWindowBuilder::new(&app, SETTINGS, WebviewUrl::App(url.into())),
            false,
        ),
        false,
    )
    .title("Linger Settings")
    .inner_size(720.0, 640.0)
    .min_inner_size(560.0, 480.0)
    .background_color(crate::theme::window_color())
    .build()
    .map(|_| ())
    .map_err(|e| e.to_string())
}

/// Open Search or Media (`which`), or bring it forward and tell it so
/// (`next:shown`, which puts the cursor in Search's box). Only the list window
/// may ask.
#[tauri::command]
pub async fn next_open_tool(
    app: AppHandle,
    window: WebviewWindow,
    which: String,
) -> Result<(), String> {
    if window.label() != OWNER {
        return Err("only the list window opens windows".into());
    }
    let (label, title, width, height) = tool_window(&which)?;
    if let Some(open) = app.get_webview_window(label) {
        let _ = open.unminimize();
        let _ = open.set_focus();
        return app
            .emit_to(label, "next:shown", ())
            .map_err(|e| e.to_string());
    }
    let url = format!("next.html?window={label}");
    framed(
        with_drops(
            WebviewWindowBuilder::new(&app, label, WebviewUrl::App(url.into())),
            false,
        ),
        false,
    )
    .title(title)
    .inner_size(width, height)
    .min_inner_size(360.0, 420.0)
    .background_color(crate::theme::window_color())
    .build()
    .map(|_| ())
    .map_err(|e| e.to_string())
}

/// Search's and Media's windows: label, title and size. Media is wide for its
/// grid; Search is a column of results. Anything else is refused.
fn tool_window(which: &str) -> Result<(&'static str, &'static str, f64, f64), String> {
    match which {
        SEARCH => Ok((SEARCH, "Linger Search", 560.0, 680.0)),
        MEDIA => Ok((MEDIA, "Linger Media", 780.0, 680.0)),
        _ => Err("not a window Linger opens".into()),
    }
}

/// Pages nobody can see right now, by window label (#594): minimized, or the
/// list hidden in the tray. Kept so a page is told only when that changes.
static UNSEEN: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// What a window event says about whether anybody can see the window's page:
/// seen, unseen, or nothing new. `minimized` and `visible` are the window's
/// state as the event arrives. Windows sends a size change when a window is
/// minimized and when it's restored; focus means it's on screen, however it
/// got there, but only while it is shown and not minimized. On Windows
/// Tauri's focus event is WebView2's: hiding the page of a window that has
/// the focus hands the focus to the window, wry hands it straight back to
/// WebView2, and that "focus" must not show the page again. Without this
/// rule the list closed to the tray kept drawing (#594, caught by
/// client/scripts/windows-hidden-check.mjs).
fn seen_by(event: &tauri::WindowEvent, minimized: bool, visible: bool) -> Option<bool> {
    match event {
        tauri::WindowEvent::Resized(_) if minimized => Some(false),
        tauri::WindowEvent::Resized(_) if visible => Some(true),
        tauri::WindowEvent::Focused(true) if visible && !minimized => Some(true),
        _ => None,
    }
}

/// Whether `seen` changes what's known about `label`'s page, noting it.
fn note_seen(unseen: &mut BTreeSet<String>, label: &str, seen: bool) -> bool {
    if seen {
        unseen.remove(label)
    } else {
        unseen.insert(label.to_owned())
    }
}

/// Tell a window's page whether anybody can see it (#594).
///
/// On Windows the page is drawn by WebView2, which sits in Linger's window as
/// a child window, and a child window is never told that its window was
/// minimized or hidden. Left alone, the page keeps drawing every animation
/// (a Shimmer name, the talking bars, the typing dots) at full speed for
/// nobody, and `document.visibilityState` stays `"visible"`. Microsoft's
/// guidance is for the app to set the controller's `IsVisible`, and neither
/// wry nor Tauri does it for a minimized or hidden window. Hidden, Chromium
/// stops drawing, runs the page's timers at most about once a second, and
/// frees some caches; the gateway, voice and sounds run in this shell and
/// don't wait on the page's timers (docs/design/architecture.md, "A page
/// nobody can see"). Linux's and macOS's engines hear it from the desktop
/// themselves, so there this does nothing.
pub fn page_seen(app: &AppHandle, label: &str, seen: bool) {
    // A poisoned lock tells the page anyway: telling it twice is harmless.
    let changed = UNSEEN
        .lock()
        .map_or(true, |mut unseen| note_seen(&mut unseen, label, seen));
    if !changed {
        return;
    }
    #[cfg(windows)]
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.with_webview(move |webview| {
            // SAFETY: `with_webview` runs this on the window's own thread,
            // which is where WebView2 wants its controller used, and
            // `SetIsVisible` takes a plain flag.
            let _ = unsafe { webview.controller().SetIsVisible(seen) };
        });
    }
    #[cfg(not(windows))]
    let _ = app;
}

/// Tell the owner a Buddy list window has gone, however it went: its own close
/// button, the desktop's, or a crash. A window that closes cleanly says so
/// itself first; this covers the ones that can't, so the owner never keeps
/// counting a window that no longer exists towards you being here
/// (docs/design/architecture.md, "Windows and their roles").
pub fn on_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    // Files dropped on a window with a message box, on Linux: kept for its
    // page to ask for (`dropped.rs`, #673).
    if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
        window.app_handle().state::<crate::dropped::Dropped>().note(
            window.label(),
            paths.clone(),
            std::time::Instant::now(),
        );
    }
    // Closing the list keeps Linger in the tray, or quits it and every
    // window with it (tray.rs).
    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
        if window.label() == OWNER {
            let app = window.app_handle();
            if app.state::<crate::tray::Closing>().hides() {
                api.prevent_close();
                let _ = window.hide();
                page_seen(app, OWNER, false);
                // The list says where Linger went, the first time ever
                // (#400): Windows 11 hides a new tray icon under the ^.
                let _ = app.emit_to(OWNER, "next:hidden", ());
            } else {
                app.exit(0);
            }
        }
    }
    // Minimized or restored, the page is told whether anybody can see it
    // (#594). Only Windows needs telling.
    if cfg!(windows) {
        let state = || {
            let minimized = window.is_minimized().unwrap_or(false);
            (minimized, window.is_visible().unwrap_or(true))
        };
        if matches!(
            event,
            tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(true)
        ) {
            let (minimized, visible) = state();
            if let Some(seen) = seen_by(event, minimized, visible) {
                page_seen(window.app_handle(), window.label(), seen);
            }
        }
    }
    // A voice message being recorded in a window that's gone goes with it
    // (#401), and so does a screen it was sharing (#360).
    if matches!(event, tauri::WindowEvent::Destroyed) {
        crate::clip::forget(window.app_handle(), window.label());
        crate::mic_test::forget(window.app_handle(), window.label());
        crate::screen_shell::forget(window.app_handle(), window.label());
        crate::screen_sound::forget(window.app_handle(), window.label());
        if let Ok(mut unseen) = UNSEEN.lock() {
            unseen.remove(window.label());
        }
    }
    if matches!(event, tauri::WindowEvent::Destroyed) && is_viewer(window.label()) {
        let app = window.app_handle();
        let _ = app.emit_to(OWNER, "next:closed", window.label());
        // Where every window is goes to disk now, this one's included (the
        // plugin noted it as the window closed). The plugin writes only when
        // Linger quits through its event loop, and it doesn't always: an
        // update on Windows ends Linger outright (the updater calls
        // `std::process::exit`), and so does a crash, and every window would
        // then open where it was before this run (#225).
        let _ = app.save_window_state(remembered());
    }
}

/// Which window to point at for a DM (#291), or none. Nothing while any
/// Linger window has the focus: whoever's using the app sees the DM's row
/// light up. Otherwise the first that's showing of the DM's own window and
/// the list, where the tabs are (#337). A minimized window counts, because its taskbar
/// button is exactly what should flash; one hidden in the tray doesn't.
fn attention_target<'a>(
    order: &[&'a str],
    showing: impl Fn(&str) -> bool,
    any_focused: bool,
) -> Option<&'a str> {
    if any_focused {
        return None;
    }
    order.iter().copied().find(|label| showing(label))
}

/// Ask the desktop to point at Linger when a DM arrives (#291): the OS's own
/// "look here", which it stops by itself once the window is used. Windows
/// flashes the taskbar button, Linux marks the window urgent (the desktop
/// decides how that looks) and macOS bounces the dock icon once. Only the
/// list window may ask, as it's the one that hears messages. Says whether it
/// asked for anything.
#[tauri::command]
pub fn next_request_attention(
    app: AppHandle,
    window: WebviewWindow,
    server: String,
    room: String,
) -> Result<bool, String> {
    if window.label() != OWNER {
        return Err("only the list window asks for attention".into());
    }
    let windows = app.webview_windows();
    let any_focused = windows
        .values()
        .any(|open| open.is_focused().unwrap_or(false));
    let own = conversation_label(&server, &room);
    let showing = |label: &str| {
        windows
            .get(label)
            .is_some_and(|open| open.is_visible().unwrap_or(false))
    };
    let Some(label) = attention_target(&[own.as_str(), OWNER], showing, any_focused) else {
        return Ok(false);
    };
    let Some(target) = windows.get(label) else {
        return Ok(false);
    };
    target
        .request_user_attention(Some(tauri::UserAttentionType::Informational))
        .map_err(|e| e.to_string())?;
    Ok(true)
}

/// The Buddy list client's windows other than the owner: conversations in
/// windows of their own, Settings, Search and Media.
fn is_viewer(label: &str) -> bool {
    label == SETTINGS || label == SEARCH || label == MEDIA || label.starts_with("chat-")
}

/// Hyprland exports its instance signature to every client it starts;
/// `XDG_CURRENT_DESKTOP` covers a launch that passed through something which
/// dropped it. Only Linux has either, so this is false everywhere else.
fn on_hyprland(
    signature: Option<&std::ffi::OsStr>,
    current_desktop: Option<&std::ffi::OsStr>,
) -> bool {
    if !cfg!(target_os = "linux") {
        return false;
    }
    signature.is_some_and(|value| !value.is_empty())
        || current_desktop
            .and_then(std::ffi::OsStr::to_str)
            .is_some_and(|desktops| {
                desktops
                    .split(':')
                    .any(|name| name.eq_ignore_ascii_case("hyprland"))
            })
}

#[cfg(test)]
mod tests {
    use super::{note_seen, seen_by};
    use std::collections::BTreeSet;
    use tauri::{PhysicalSize, WindowEvent};

    #[test]
    fn minimizing_hides_the_page_and_restoring_or_focus_shows_it() {
        let size = || WindowEvent::Resized(PhysicalSize::new(0, 0));
        assert_eq!(seen_by(&size(), true, true), Some(false), "minimized");
        assert_eq!(seen_by(&size(), false, true), Some(true), "restored");
        assert_eq!(
            seen_by(&size(), false, false),
            None,
            "a hidden window's size says nothing"
        );
        assert_eq!(
            seen_by(&WindowEvent::Focused(true), false, true),
            Some(true)
        );
        assert_eq!(
            seen_by(&WindowEvent::Focused(true), false, false),
            None,
            "focus handed back to a window in the tray isn't seeing it"
        );
        assert_eq!(
            seen_by(&WindowEvent::Focused(true), true, true),
            None,
            "nor to a minimized one"
        );
        assert_eq!(
            seen_by(&WindowEvent::Focused(false), false, true),
            None,
            "losing focus isn't hiding"
        );
        assert_eq!(seen_by(&WindowEvent::Destroyed, false, true), None);
    }

    #[test]
    fn a_page_is_told_only_when_that_changes() {
        let mut unseen = BTreeSet::new();
        assert!(!note_seen(&mut unseen, "main", true), "seen from the start");
        assert!(note_seen(&mut unseen, "main", false));
        assert!(!note_seen(&mut unseen, "main", false), "already told");
        assert!(
            note_seen(&mut unseen, "chat-1", false),
            "each window on its own"
        );
        assert!(note_seen(&mut unseen, "main", true));
        assert!(!note_seen(&mut unseen, "main", true));
        assert_eq!(unseen.into_iter().collect::<Vec<_>>(), ["chat-1"]);
    }

    /// A window shows its own color until its page draws: every window
    /// Linger builds, the list from the config included, is built in the
    /// shell's (#965, `theme.rs`): the theme once the list has said it, so
    /// none opens later in another theme's, and The door's navy at start.
    #[test]
    fn every_window_is_built_in_the_themes_color() {
        let source = include_str!("window.rs");
        let tests = source.find("#[cfg(test)]").expect("tests");
        let source: String = source[..tests].split_whitespace().collect();
        let built = source.matches("WebviewWindowBuilder::new(").count()
            + source.matches("WebviewWindowBuilder::from_config(").count();
        let colored = source
            .matches(".background_color(crate::theme::window_color())")
            .count();
        assert!(built >= 4);
        assert_eq!(
            colored, built,
            "a window built here isn't in the theme's color"
        );
    }

    /// Every window Linger builds, the list from the config included, gets
    /// its frame from `framed`: Linger's own title bar, and on a Mac Apple's
    /// three buttons over it (#1060). A window built another way would have
    /// no red, yellow and green buttons on a Mac.
    #[test]
    fn every_window_gets_its_frame_from_framed() {
        let source = include_str!("window.rs");
        let tests = source.find("#[cfg(test)]").expect("tests");
        let source: String = source[..tests].split_whitespace().collect();
        let built = source.matches("WebviewWindowBuilder::new(").count()
            + source.matches("WebviewWindowBuilder::from_config(").count();
        let framed = source
            .matches("framed(with_drops(WebviewWindowBuilder::new(")
            .count()
            + source
                .matches("framed(WebviewWindowBuilder::from_config(")
                .count();
        assert!(built >= 4);
        assert_eq!(
            framed, built,
            "a window built here doesn't get its frame from `framed`"
        );
        assert_eq!(
            source.matches(".decorations(").count(),
            2,
            "only `framed` decides a window's frame"
        );
    }

    /// Tauri's own drop handling keeps dropped files from the page on
    /// Windows (COMP-11), so every window decides with `with_drops`: off,
    /// and the page refuses stray drops itself (`lib/drops.ts`), except on
    /// Linux for a window with a message box, whose page asks for its drops
    /// (`dropped.rs`, #673). The config's windows are off, and `create`
    /// turns the list's on for Linux.
    #[test]
    fn every_window_says_who_takes_dropped_files() {
        let source = include_str!("window.rs");
        let tests = source.find("#[cfg(test)]").expect("tests");
        // Without spaces or line breaks, so how rustfmt wraps a call doesn't matter.
        let source: String = source[..tests].split_whitespace().collect();
        let built = source.matches("WebviewWindowBuilder::new(").count();
        let decided = source
            .matches("with_drops(WebviewWindowBuilder::new(")
            .count();
        assert!(built >= 3);
        assert_eq!(
            decided, built,
            "a window built here doesn't say who takes drops"
        );
        assert!(source.contains("config.drag_drop_enabled=crate::dropped::THROUGH_THE_SHELL;"));
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");
        for window in config["app"]["windows"].as_array().expect("windows") {
            assert_eq!(window["dragDropEnabled"], serde_json::Value::Bool(false));
        }
    }

    #[test]
    fn only_linux_takes_drops_through_the_shell() {
        assert_eq!(crate::dropped::THROUGH_THE_SHELL, cfg!(target_os = "linux"));
    }
    use super::{
        at_message, attention_target, conversation_label, conversation_size, conversation_url,
        escape, is_origin, is_viewer, on_hyprland, settings_url, tool_window, watching, MEDIA,
        OWNER, SEARCH, SETTINGS,
    };

    /// A DM points at its own window, then the list, where the tabs are
    /// (#337), whichever is showing, and at nothing while Linger has the
    /// focus (#291).
    #[test]
    fn a_dm_points_at_the_window_it_would_show_in() {
        let order = ["chat-0123", OWNER];
        let only = |shown: &'static [&'static str]| move |label: &str| shown.contains(&label);
        assert_eq!(
            attention_target(&order, only(&["chat-0123", OWNER]), false),
            Some("chat-0123")
        );
        assert_eq!(attention_target(&order, only(&[OWNER]), false), Some(OWNER));
        // The list hidden in the tray and nothing else open: nothing to flash.
        assert_eq!(attention_target(&order, only(&[]), false), None);
        // Somebody's using Linger: the DM's row lights up instead.
        assert_eq!(attention_target(&order, only(&[OWNER]), true), None);
    }
    use std::ffi::OsStr;

    /// Whether a capability's `windows` entry names this label: exactly, or
    /// by a trailing `*` (`chat-*`), the only pattern the files use.
    fn names(pattern: &str, label: &str) -> bool {
        match pattern.strip_suffix('*') {
            Some(prefix) => {
                assert!(
                    !prefix.contains('*'),
                    "a pattern this test can't read: {pattern}"
                );
                label.starts_with(prefix)
            }
            None => pattern == label,
        }
    }

    /// Every permission granted to a window with this label, from every
    /// capability file that names it.
    fn permissions_of(label: &str) -> Vec<String> {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
        let mut granted = Vec::new();
        for entry in std::fs::read_dir(dir).expect("the capabilities folder") {
            let text = std::fs::read_to_string(entry.expect("a capability file").path())
                .expect("a readable capability file");
            let capability: serde_json::Value =
                serde_json::from_str(&text).expect("a capability is JSON");
            let windows = capability["windows"].as_array().expect("windows");
            if !windows
                .iter()
                .any(|pattern| names(pattern.as_str().unwrap_or(""), label))
            {
                continue;
            }
            for permission in capability["permissions"].as_array().expect("permissions") {
                let id = permission
                    .as_str()
                    .or_else(|| permission["identifier"].as_str())
                    .unwrap_or("");
                granted.push(id.to_string());
            }
        }
        granted
    }

    /// Every window Linger opens is frameless and moved by its own title bar
    /// (the kit's `TitleBar`), which asks Tauri to start a drag, and to
    /// maximize on a double press. A window not granted those calls has a
    /// title bar that silently does nothing, which on Windows leaves it
    /// where it opened (#225).
    #[test]
    fn every_window_linger_opens_may_be_moved_by_its_title_bar() {
        let conversation = conversation_label("https://home.example", "r-general");
        for label in [OWNER, conversation.as_str(), SETTINGS, SEARCH, MEDIA] {
            let granted = permissions_of(label);
            assert!(
                granted
                    .iter()
                    .any(|id| id == "core:window:allow-start-dragging"),
                "{label} may not start a drag, so its title bar can't move it"
            );
            assert!(
                granted.iter().any(|id| matches!(
                    id.as_str(),
                    "core:default"
                        | "core:window:default"
                        | "core:window:allow-internal-toggle-maximize"
                )),
                "{label} may not maximize from its title bar"
            );
        }
    }

    /// The browser tests copy Tauri's rule for which presses move a window
    /// (`client/tests/browser/tauri-drag.ts`), since a browser has no Tauri.
    /// A copy of another Tauri's rule would prove nothing, so after an
    /// upgrade this fails until somebody has compared Tauri's `drag.js` with
    /// the copy and brought the copy's version up to date.
    #[test]
    fn the_title_bar_tests_know_the_tauri_they_copy() {
        let tauri = include_str!("../Cargo.lock")
            .split("[[package]]")
            .find(|package| package.contains("\nname = \"tauri\"\n"))
            .and_then(|package| {
                package
                    .lines()
                    .find_map(|line| line.strip_prefix("version = \""))
            })
            .map(|version| version.trim_end_matches('"'))
            .expect("tauri in Cargo.lock");
        let copy = include_str!("../../tests/browser/tauri-drag.ts");
        assert!(
            copy.contains(&format!("TAURI_DRAG_VERSION = \"{tauri}\"")),
            "Tauri is now {tauri}: compare its src/window/scripts/drag.js with the copy in \
             client/tests/browser/tauri-drag.ts, then update the copy and TAURI_DRAG_VERSION"
        );
    }

    #[test]
    fn a_conversation_window_opens_only_our_page_with_a_real_server_and_room() {
        assert_eq!(
            conversation_url("https://linger.example", "0193a2b4-7c1d-7000-8000-000000000001").as_deref(),
            Ok("next.html?window=chat&server=https%3A%2F%2Flinger.example&room=0193a2b4-7c1d-7000-8000-000000000001")
        );
        assert!(conversation_url("http://localhost:8080", "r-general").is_ok());
        for server in [
            "",
            "linger.example",
            "javascript:alert(1)",
            "https://linger.example/path",
            "https://a b",
            "file:///etc/passwd",
            "https://",
        ] {
            assert!(conversation_url(server, "r-general").is_err(), "{server:?}");
        }
        for room in ["", "r general", "../x", "r&x=1", "r?x", &"r".repeat(65)] {
            assert!(
                conversation_url("https://linger.example", room).is_err(),
                "{room:?}"
            );
        }
    }

    #[test]
    fn origins_and_escaping_are_strict() {
        assert!(is_origin("https://[::1]:8443"));
        assert!(!is_origin("https://linger.example?x=1"));
        assert_eq!(escape("a b/c:d"), "a%20b%2Fc%3Ad");
    }

    #[test]
    fn the_list_window_is_tall_narrow_and_frameless() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let windows = conf["app"]["windows"].as_array().unwrap();
        assert_eq!(windows.len(), 1);
        let list = &windows[0];
        assert_eq!(list["label"].as_str().unwrap_or("main"), OWNER);
        assert_eq!(list["url"], "next.html");
        assert!(list["height"].as_f64() > list["width"].as_f64());
        assert_eq!(list["decorations"], false);
        assert_eq!(list["create"], false);
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn hyprland_is_recognised_by_either_variable() {
        assert!(on_hyprland(Some(OsStr::new("abc_123")), None));
        assert!(on_hyprland(None, Some(OsStr::new("Hyprland"))));
        assert!(on_hyprland(None, Some(OsStr::new("hyprland"))));
        assert!(on_hyprland(None, Some(OsStr::new("Hyprland:wlroots"))));
    }

    #[test]
    fn other_desktops_keep_their_title_bar() {
        assert!(!on_hyprland(None, None));
        assert!(!on_hyprland(Some(OsStr::new("")), None));
        assert!(!on_hyprland(None, Some(OsStr::new("GNOME"))));
        assert!(!on_hyprland(None, Some(OsStr::new("ubuntu:GNOME"))));
        assert!(!on_hyprland(None, Some(OsStr::new("KDE"))));
        assert!(!on_hyprland(None, Some(OsStr::new("NotHyprland"))));
    }

    #[test]
    fn only_the_buddy_list_windows_other_than_the_owner_are_viewers() {
        for label in ["chat-2", "chat-r-general", "settings", "search", "media"] {
            assert!(is_viewer(label), "{label}");
        }
        // `chat` was the tabs window, gone since the tabs moved beside the list (#337).
        for label in ["main", "", "chat", "chatty", "settings-2", "Chat"] {
            assert!(!is_viewer(label), "{label}");
        }
    }

    #[test]
    fn a_conversation_window_has_one_label_per_conversation() {
        let general = conversation_label("https://home.example", "r-general");
        assert_eq!(
            general,
            conversation_label("https://home.example", "r-general")
        );
        assert_ne!(
            general,
            conversation_label("https://work.example", "r-general")
        );
        assert_ne!(
            general,
            conversation_label("https://home.example", "r-plans")
        );
        // The same bytes split differently are a different conversation.
        assert_ne!(
            conversation_label("https://a.example", "b-c"),
            conversation_label("https://a.example#b", "c")
        );
        assert!(general.starts_with("chat-") && general.len() == 21);
        assert!(general
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-'));
        assert!(is_viewer(&general));
    }

    #[test]
    fn a_conversation_window_is_sized_for_what_it_shows() {
        assert_eq!(conversation_size("room"), Ok((560.0, 760.0)));
        assert_eq!(conversation_size("dm"), Ok((460.0, 500.0)));
        assert!(conversation_size("settings").is_err());
    }

    #[test]
    fn a_conversation_opens_at_a_message_only_when_it_is_an_id() {
        let url = conversation_url("https://home.example", "r-general").unwrap();
        assert_eq!(at_message(url.clone(), None).unwrap(), url);
        assert_eq!(
            at_message(url.clone(), Some("m000123")).unwrap(),
            format!("{url}&message=m000123")
        );
        for bad in ["", "m1&window=settings", "../x", &"m".repeat(65)] {
            assert!(at_message(url.clone(), Some(bad)).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_conversation_opens_watching_a_share_only_when_it_is_a_session_id() {
        let url = conversation_url("https://home.example", "r-general").unwrap();
        assert_eq!(watching(url.clone(), None).unwrap(), url);
        let session = "0199c2a1b3f47d2e8a6b5c4d3e2f1a0b";
        assert_eq!(
            watching(url.clone(), Some(session)).unwrap(),
            format!("{url}&watch={session}")
        );
        for bad in ["", "s1&window=settings", "../x", &"s".repeat(65)] {
            assert!(watching(url.clone(), Some(bad)).is_err(), "{bad}");
        }
    }

    #[test]
    fn search_and_media_are_the_only_other_windows_it_opens() {
        assert_eq!(tool_window("search").unwrap().0, "search");
        assert_eq!(tool_window("media").unwrap().0, "media");
        assert!(tool_window("settings").is_err());
        assert!(tool_window("").is_err());
        assert!(is_viewer("search") && is_viewer("media"));
    }

    #[test]
    fn settings_opens_only_on_a_section_key() {
        assert_eq!(
            settings_url(None, None).as_deref(),
            Ok("next.html?window=settings")
        );
        assert_eq!(
            settings_url(Some("invites"), None).as_deref(),
            Ok("next.html?window=settings&section=invites")
        );
        for junk in [
            "",
            "Profile",
            "a&window=chat",
            "../x",
            "x".repeat(25).as_str(),
        ] {
            assert!(settings_url(Some(junk), None).is_err(), "{junk}");
        }
    }

    #[test]
    fn settings_opens_on_a_server_only_by_its_origin() {
        assert_eq!(
            settings_url(Some("profile"), Some("https://loop.example.com")).as_deref(),
            Ok("next.html?window=settings&section=profile&server=https%3A%2F%2Floop.example.com")
        );
        assert_eq!(
            settings_url(None, Some("http://127.0.0.1:3000")).as_deref(),
            Ok("next.html?window=settings&server=http%3A%2F%2F127.0.0.1%3A3000")
        );
        for junk in [
            "",
            "loop.example.com",
            "https://loop.example.com/next.html",
            "https://a.example&window=chat",
            "javascript:alert(1)",
        ] {
            assert!(settings_url(Some("profile"), Some(junk)).is_err(), "{junk}");
        }
    }
}
