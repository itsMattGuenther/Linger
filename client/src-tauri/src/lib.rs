//! Tauri shell. The WebView gets the minimum permission surface (ARCHITECTURE §7):
//! every native capability it has is one narrow command in this crate, and it
//! has no others.

//!
//! The phone app is built from this crate too (SPEC §4.15). It has one window,
//! no desktop notifications (its own come from its servers, `phone_push`), no
//! tray, no in-app updates and no voice in the core (its page does it, #429),
//! so the modules for those are `#[cfg(desktop)]` and `phone_app` registers
//! only what a phone uses.

#[cfg(test)]
mod acl;
#[cfg(desktop)]
mod autostart;
#[cfg(desktop)]
mod clip;
#[cfg(desktop)]
mod clipboard;
pub mod cue;
pub mod deep_link;
#[cfg(target_os = "linux")]
pub mod desktop_entry;
#[cfg(desktop)]
mod mic_test;
// On the phone too: the share inbox (#785) describes files the way a drop does.
mod dropped;
pub mod gateway;
pub mod graphics;
#[cfg(desktop)]
mod held;
#[cfg(desktop)]
mod notifications;
pub mod packaging;
// The store's age range, where a law makes it share one (#953). Tests read
// how the page is told here too.
#[cfg(any(mobile, test))]
mod phone_age;
// The Home Screen icon a person picks (#961). Tests read the looks here too.
#[cfg(any(mobile, test))]
mod phone_icon;
// The iPhone's folders marked "don't back up" (#790). Tests read which ones here too.
#[cfg(any(target_os = "ios", test))]
mod phone_backup;
// The phone's sounds: only the phone app registers them. Tests read them here too.
// The phone's call bar (#429): voice runs in its page, and this holds it up.
#[cfg(any(mobile, test))]
mod phone_call;
// iOS's bar over the keyboard, hidden (#881): the page makes room for the
// keyboard alone.
#[cfg(target_os = "ios")]
mod phone_keyboard;
// The iPhone's scenes, since Tauri 2.12 (#836): its window outlives iOS letting
// go of the scene. Tests read the answers here too.
#[cfg(any(target_os = "ios", test))]
mod phone_scene;
// Phone notifications (#830): permission, the push address, the keys a
// notification is encrypted to, and the conversation a tapped one opens.
#[cfg(any(mobile, test))]
mod phone_push;
// A server on the phone's own network (#842): Android 17 asks the person
// before Linger reaches one. Tests read which addresses count here too.
#[cfg(any(mobile, test))]
mod phone_network;
// Downloads on an iPhone (#703): fetched by the app and offered in its share sheet.
#[cfg(any(mobile, test))]
mod phone_save;
#[cfg(any(mobile, test))]
mod phone_sound;
#[cfg(any(mobile, test))]
mod phone_text;
#[cfg(desktop)]
mod screen_shell;
#[cfg(desktop)]
mod screen_sound;
mod secrets;
// Voice when iOS lets go of the window (#851): the shell leaves it on each
// server, and keeps where for the page that comes back.
#[cfg(any(mobile, test))]
mod voice_away;
// Files shared to Linger from the phone's share sheet (#785).
#[cfg(any(mobile, test))]
mod shared;
// What the app keeps for the iPhone's share window (#820): its sign-ins and its list.
#[cfg(any(mobile, test))]
mod share_window;
#[cfg(desktop)]
pub mod sounds;
#[cfg(desktop)]
mod talk_key;
// The theme a person picked, for what the shell draws itself (#965): a
// computer's windows before their pages draw, a phone's bars.
mod theme;
// Saving a theme as a file (#1106): a computer's, since a phone only opens one.
#[cfg(desktop)]
mod theme_file;
#[cfg(desktop)]
mod tray;
#[cfg(desktop)]
mod updates;
#[cfg(desktop)]
pub mod voice;
#[cfg(desktop)]
mod voice_commands;
#[cfg(desktop)]
mod window;

use std::collections::HashMap;
use std::sync::Mutex;

use linger_core::gateway::{ClientFrame, ServerFrame};
use serde::Serialize;
#[cfg(mobile)]
use tauri::Manager;
use tauri::{AppHandle, Emitter, State};

use secrets::{SessionWrite, SessionsLoad, StoredSession};

/// Keyring calls talk to a system daemon and can block for as long as it takes
/// the user to unlock a wallet, so they never run on a runtime thread. A task
/// that dies still has to produce an answer — the frontend must always get one.
async fn off_thread<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
    on_lost: impl FnOnce() -> T,
) -> T {
    match tauri::async_runtime::spawn_blocking(work).await {
        Ok(value) => value,
        Err(_) => on_lost(),
    }
}

fn lost_worker() -> String {
    "The keyring lookup didn't finish.".to_string()
}

/// Read every saved sign-in on startup, oldest server first. Never fails:
/// "there is no keyring here" comes back as `unavailable` so the app can ask
/// for a fresh sign-in.
#[tauri::command]
async fn sessions_load() -> SessionsLoad {
    off_thread(secrets::load, || SessionsLoad::Unavailable {
        reason: lost_worker(),
    })
    .await
}

/// Save one server's session after a sign-in or a token refresh. Saving a
/// server that is already stored replaces its token and leaves the rest alone.
#[tauri::command]
async fn session_save(session: StoredSession) -> SessionWrite {
    off_thread(
        move || secrets::save(&session),
        || SessionWrite::Unavailable {
            reason: lost_worker(),
        },
    )
    .await
}

/// Forget one server on sign-out, or when it rejects our token. The other
/// servers' sign-ins are untouched.
#[tauri::command]
async fn session_forget(base_url: String) -> SessionWrite {
    off_thread(
        move || secrets::forget(&base_url),
        || SessionWrite::Unavailable {
            reason: lost_worker(),
        },
    )
    .await
}

// ---------------------------------------------------------------------------
// Gateway
// ---------------------------------------------------------------------------

/// The live gateway connections, one per server, keyed by base URL.
///
/// T-412: the client can be signed into several servers at once, and each one
/// gets its own socket, its own resume state and its own backoff. One server
/// going down is one entry retrying — the others never notice.
#[derive(Default)]
struct Connections(Mutex<HashMap<String, gateway::Handle>>);

impl Connections {
    fn with<T>(&self, work: impl FnOnce(&mut HashMap<String, gateway::Handle>) -> T) -> T {
        let mut held = match self.0.lock() {
            Ok(held) => held,
            // A panic elsewhere poisoned the lock. What it guards is still a
            // perfectly good set of handles, and refusing to reconnect for the
            // rest of the session would be the worse outcome by far.
            Err(poisoned) => poisoned.into_inner(),
        };
        work(&mut held)
    }
}

/// A status change, tagged with the server it came from. Hand-written on both
/// sides and never on the wire, same as `Status` itself. `Clone` because
/// Tauri's `emit` needs one payload per listening window.
#[derive(Clone, Serialize)]
struct StatusEvent<'a> {
    server: &'a str,
    status: gateway::Status,
}

/// One sequenced frame, tagged with the server it came from. The frame keeps
/// its generated shape — the envelope around it is what says whose it is.
#[derive(Clone, Serialize)]
struct FrameEvent<'a> {
    server: &'a str,
    frame: &'a ServerFrame,
    replayed: bool,
}

/// Sends what one server's gateway client produces to the WebView.
struct WindowEvents {
    app: AppHandle,
    /// The base URL this connection was opened with. The frontend keys
    /// everything it knows on the same string.
    server: String,
}

impl gateway::Events for WindowEvents {
    fn status(&self, status: gateway::Status) {
        // A failed emit means the window is gone. There is nobody to tell.
        let _ = self.app.emit(
            gateway::STATUS_EVENT,
            StatusEvent {
                server: &self.server,
                status,
            },
        );
    }

    fn frame(&self, frame: &ServerFrame, replayed: bool) {
        // A seat the server ended is never said to have ended away (#851).
        #[cfg(mobile)]
        if let Some(held) = self.app.try_state::<voice_away::Held>() {
            let said = voice_away::Said::of(&frame.event);
            held.with(|seats| seats.heard(&self.server, said));
        }
        let _ = self.app.emit(
            gateway::FRAME_EVENT,
            FrameEvent {
                server: &self.server,
                frame,
                replayed,
            },
        );
    }

    /// Straight to this server's voice, not through the window: a call
    /// whose network changed starts its connection afresh (#656). On the
    /// phone voice is the page's (#429), so the page is told.
    fn resumed(&self) {
        #[cfg(desktop)]
        voice_commands::gateway_resumed(&self.app, &self.server);
        #[cfg(mobile)]
        let _ = self.app.emit(
            "gateway:resumed",
            serde_json::json!({ "server": self.server }),
        );
    }
}

/// Open (or reopen) the connection to one server. Calling this again for the
/// same server replaces its previous connection, which is what makes a frontend
/// reload or a re-sign-in start clean. Other servers are not touched.
///
/// `expires_at_ms` is when the access token dies, in Unix milliseconds; the
/// frontend knows it from the `expires_in` that came with the token. `false`
/// means the address was not one we can dial.
#[tauri::command]
fn gateway_connect(
    app: AppHandle,
    connections: State<'_, Connections>,
    base_url: String,
    token: String,
    expires_at_ms: i64,
) -> bool {
    let token = gateway::Token {
        value: token,
        expires_at_ms,
    };
    let events = WindowEvents {
        app: app.clone(),
        server: base_url.clone(),
    };
    let Some((handle, task)) = gateway::client(&base_url, token, events) else {
        return false;
    };
    tauri::async_runtime::spawn(task);
    // A new connection is a new session: a seat the old one had is gone (#851).
    #[cfg(mobile)]
    app.state::<voice_away::Held>()
        .with(|seats| seats.disconnected(&base_url));
    connections.with(|held| {
        if let Some(previous) = held.insert(base_url, handle) {
            previous.shutdown();
        }
    });
    true
}

/// Close one server's connection: signing out of it, or removing it.
#[tauri::command]
fn gateway_disconnect(app: AppHandle, connections: State<'_, Connections>, base_url: String) {
    #[cfg(mobile)]
    app.state::<voice_away::Held>()
        .with(|seats| seats.disconnected(&base_url));
    #[cfg(not(mobile))]
    let _ = &app;
    connections.with(|held| {
        if let Some(handle) = held.remove(&base_url) {
            handle.shutdown();
        }
    });
}

/// Try one server's connection again now, if it's waiting between tries: the
/// phone app back on the screen (`Handle::retry`). Android blocks an app's
/// network soon after it leaves the screen, and the tries made into that
/// block wait longer each time, up to half a minute.
#[cfg(mobile)]
#[tauri::command]
fn gateway_retry(connections: State<'_, Connections>, base_url: String) {
    connections.with(|held| {
        if let Some(handle) = held.get(&base_url) {
            handle.retry();
        }
    });
}

/// Hand one connection a fresh access token. The frontend is the only owner of
/// refresh tokens, so this is the only way a new one arrives.
#[tauri::command]
fn gateway_token(
    connections: State<'_, Connections>,
    base_url: String,
    token: String,
    expires_at_ms: i64,
) -> bool {
    connections.with(|held| {
        held.get(&base_url).is_some_and(|handle| {
            handle.set_token(gateway::Token {
                value: token,
                expires_at_ms,
            })
        })
    })
}

/// Send one client frame to one server. `false` means there was no connection
/// to send it on.
#[tauri::command]
fn gateway_send(
    app: AppHandle,
    connections: State<'_, Connections>,
    base_url: String,
    frame: ClientFrame,
) -> bool {
    // On a phone voice runs in the page and joins and leaves through here:
    // the shell keeps where, for when iOS lets go of the window (#851).
    #[cfg(mobile)]
    let voice = matches!(
        frame,
        ClientFrame::VoiceJoin { .. } | ClientFrame::VoiceLeave
    )
    .then(|| frame.clone());
    let sent =
        connections.with(|held| held.get(&base_url).is_some_and(|handle| handle.send(frame)));
    #[cfg(mobile)]
    if let (true, Some(voice)) = (sent, voice) {
        app.state::<voice_away::Held>()
            .with(|seats| seats.sent(&base_url, &voice));
    }
    #[cfg(not(mobile))]
    let _ = &app;
    sent
}

/// The version this build was compiled as, for the line in settings. Read from
/// the bundle's own metadata, so it cannot disagree with what the desktop's
/// updater compares against. The phone shows it too: its updates are a newer
/// release installed over this one by hand (SPEC §4.15), and that starts with
/// knowing which one you have.
#[tauri::command]
fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

/// Entry point for the desktop app (main.rs) and the phone app, which Tauri
/// starts through `mobile_entry_point` instead of a `main`.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before there's a window, so the web view's first write on a new
    // iPhone already lands in a folder marked "don't back up" (#790).
    #[cfg(target_os = "ios")]
    phone_backup::keep_out_of_backups();
    // And so the first keyboard already comes without iOS's bar (#881).
    #[cfg(target_os = "ios")]
    phone_keyboard::hide_bar();
    #[cfg(desktop)]
    let app = desktop_app();
    #[cfg(mobile)]
    let app = phone_app();
    let app = match app.build(tauri::generate_context!()) {
        Ok(app) => app,
        Err(error) => {
            // A second copy started for a link ends here when it can't hand
            // the link to the copy already running: single-instance 2.5.5
            // reports that as an error, where 2.4 exited quietly (#836). Like
            // any start that fails, it says why on one line and exits, not
            // with a panic.
            eprintln!("Linger couldn't start: {error}");
            std::process::exit(1);
        }
    };
    app.run(on_run_event);
}

/// What the running app does with Tauri's events. A computer says goodbye to
/// every server as it quits (`say_goodbye`). On a Mac, clicking Linger in the
/// Dock brings the list back (`window::reopened`, #1060). The iPhone keeps
/// going when iOS lets go of its window's scene, and opens the window again
/// when the scene comes back (`phone_scene.rs`, #836).
#[allow(clippy::needless_pass_by_value)]
fn on_run_event(app: &AppHandle, event: tauri::RunEvent) {
    #[cfg(desktop)]
    if matches!(event, tauri::RunEvent::Exit) {
        say_goodbye(app);
    }
    #[cfg(target_os = "macos")]
    if let tauri::RunEvent::Reopen { .. } = &event {
        window::reopened(app);
    }
    #[cfg(target_os = "ios")]
    phone_scene::handle(app, event);
    #[cfg(not(target_os = "ios"))]
    let _ = (app, event);
}

/// The longest quitting waits for its goodbyes. One normally takes a round
/// trip: the close frame out, and the server closing its end once it has
/// taken it. A connection gives its goodbye `CLOSE_WAIT` (750 ms) once it
/// has taken it; this also bounds one that was mid-dial or mid-write when
/// asked, so that Quit is never slow. A server whose goodbye didn't land
/// waits out a drop, as before.
#[cfg(desktop)]
const GOODBYE_WAIT: std::time::Duration = std::time::Duration::from_secs(1);

/// Tell every server goodbye before the process ends: Quit in the tray,
/// closing the list when that quits, or restarting into an update. The
/// process ends right after `Exit`, so this waits until each server has
/// taken its goodbye (`gateway::Handle::goodbye`), all at once. On
/// Windows an update ends Linger from inside the updater, with no `Exit`
/// (window.rs), so that restart is still taken for a drop.
///
/// Without a goodbye the server takes a quit for a dropped connection:
/// everybody went on seeing the person as they were for `PRESENCE_GRACE_MS`,
/// and their voice seat stayed until the session's resume window ran out
/// (#654). With one, they're offline at once and out of voice, as on signing
/// out of a server.
#[cfg(desktop)]
fn say_goodbye(app: &AppHandle) {
    use tauri::Manager;
    let Some(connections) = app.try_state::<Connections>() else {
        return;
    };
    let handles: Vec<gateway::Handle> =
        connections.with(|held| held.drain().map(|(_, handle)| handle).collect());
    if handles.is_empty() {
        return;
    }
    tauri::async_runtime::block_on(async move {
        let all = futures_util::future::join_all(handles.into_iter().map(gateway::Handle::goodbye));
        let _ = tokio::time::timeout(GOODBYE_WAIT, all).await;
    });
}

/// Everything the desktop app registers. `src/acl.rs` checks that this
/// `generate_handler!` and `build.rs` name the same commands.
#[cfg(desktop)]
fn desktop_app() -> tauri::Builder<tauri::Wry> {
    tauri::Builder::default()
        // First, so a second launch is caught before anything else starts:
        // it brings the running Linger's list forward instead (tray.rs).
        // A `linger://` link in its arguments reaches `deep_link.rs` through
        // the deep-link plugin (the `deep-link` feature) before this runs.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            tray::show_list(app);
        }))
        // "Open in Linger" on an invite page (#607, `deep_link.rs`).
        .plugin(tauri_plugin_deep_link::init())
        // Links in a message go to the system browser, never to this window.
        // The capability file narrows the plugin to http and https.
        .plugin(tauri_plugin_opener::init())
        // The one thing allowed to interrupt somebody: a message that names
        // them, or one from a person they asked to hear from (SPEC §4.2).
        // There are no other notifications and no unread badge to attach one to.
        .plugin(tauri_plugin_notification::init())
        // Signed in-app updates (T-701, ARCHITECTURE §7 baseline 8). Registering
        // the plugin is what makes `[plugins.updater]` readable from Rust; the
        // capability file grants the WebView none of the plugin's own commands,
        // so the page goes through `updates.rs` or not at all.
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Where each Buddy list window was, and how big (T-1808). Registered
        // before `setup` so the windows built there are restored too.
        .plugin(window::remembered_windows())
        .manage(Connections::default())
        .manage(deep_link::Offered::default())
        .manage(tray::Closing::default())
        .manage(tray::VoiceItems::default())
        .manage(voice_commands::VoiceEngines::default())
        .manage(std::sync::Arc::new(sounds::Sounds::default()))
        .manage(clip::Clips::default())
        .manage(mic_test::MicTests::default())
        .manage(screen_shell::ScreenShares::default())
        .manage(screen_sound::ScreenSounds::default())
        .manage(talk_key::TalkKeyWatch::default())
        .manage(dropped::Dropped::default())
        .manage(updates::Downloads::default())
        .manage(updates::Busy::default())
        // The window is built here, not from the config, so it can leave the
        // title bar off on Hyprland (#130). See `window.rs`.
        .setup(|app| {
            window::create(app)?;
            // Linger keeps running in the tray when its list closes.
            tray::install(app);
            deep_link::install(app);
            Ok(())
        })
        .on_window_event(window::on_event)
        // A page loaded again (Reload, on the screen a window shows when it
        // can't draw) has no share of its own: one its last page started
        // would run on with nothing to stop it (#360), as would one still
        // starting (#1074).
        .on_page_load(|webview, payload| {
            use tauri::Manager as _;
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                screen_shell::forget(webview.app_handle(), webview.label());
                screen_sound::forget(webview.app_handle(), webview.label());
                // And a voice message, with every start the last page sent (#920).
                clip::forget(webview.app_handle(), webview.label());
                // And a microphone test, which nothing on the new page shows.
                mic_test::forget(webview.app_handle(), webview.label());
            }
        })
        .invoke_handler(tauri::generate_handler![
            sessions_load,
            session_save,
            session_forget,
            gateway_connect,
            gateway_disconnect,
            gateway_token,
            gateway_send,
            voice_commands::voice_join,
            voice_commands::voice_leave,
            voice_commands::voice_frame,
            voice_commands::voice_controls,
            voice_commands::voice_push_to_talk,
            voice_commands::voice_volume,
            voice_commands::voice_choose_devices,
            voice_commands::voice_clean_up,
            voice_commands::voice_devices,
            talk_key::voice_talk_key,
            talk_key::voice_talk_key_reach,
            voice_commands::sound_play,
            notifications::show_notification,
            app_version,
            deep_link::link_offered,
            updates::update_check,
            updates::newest_version,
            updates::update_now,
            updates::update_pending,
            updates::update_install_pending,
            graphics::graphics_started,
            window::next_open_conversation,
            window::next_open_settings,
            window::next_open_tool,
            tray::next_close_to_tray,
            tray::next_tray_voice,
            tray::next_show_list,
            window::next_request_attention,
            autostart::autostart_state,
            autostart::autostart_set,
            clipboard::clipboard_image,
            dropped::dropped_files,
            dropped::dropped_file,
            clip::clip_start,
            clip::clip_stop,
            clip::clip_cancel,
            clip::clip_ticket,
            mic_test::mic_test_start,
            mic_test::mic_test_stop,
            screen_shell::screen_share_available,
            screen_shell::screen_watch_available,
            screen_shell::screen_share_start,
            screen_shell::screen_share_keyframe,
            screen_shell::screen_share_want,
            screen_shell::screen_share_preview,
            screen_shell::screen_share_send,
            screen_shell::screen_share_big,
            screen_shell::screen_share_token,
            screen_shell::screen_share_stop,
            screen_sound::screen_sound_available,
            screen_sound::screen_sound_start,
            screen_sound::screen_sound_stop,
            screen_sound::screen_sound_play,
            screen_sound::screen_sound_volume,
            screen_sound::screen_sound_end,
            theme::app_theme,
            theme_file::theme_save
        ])
}

/// What the phone app registers (SPEC §4.15): links to the browser, the
/// sign-ins and the gateway connections, which are all a text-only app needs
/// from Rust, its sounds, which follow the phone's ringer, its own version
/// for Settings, and on an iPhone a shared file fetched for its share sheet
/// (`phone_save.rs`, #703). The window comes from `tauri.android.conf.json` and
/// `tauri.ios.conf.json`. Every command here is granted by
/// `capabilities/phone.json` and nothing else is; `src/acl.rs` checks that.
#[cfg(mobile)]
fn phone_app() -> tauri::Builder<tauri::Wry> {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        // An invite page's "Open in Linger" (#607): Android's intent filter
        // hands the `linger://` link to the app (`deep_link.rs`).
        .plugin(tauri_plugin_deep_link::init())
        .manage(Connections::default())
        .manage(deep_link::Offered::default())
        .manage(voice_away::Held::default())
        .setup(|app| {
            deep_link::install(app);
            // Downloads a closed app left for its share sheet (#703).
            #[cfg(target_os = "ios")]
            phone_save::clear_leftovers();
            // A share to Linger nobody took (#785).
            shared::clear_leftovers();
            // Phone notifications' taps and Apple's push address (#889).
            #[cfg(target_os = "ios")]
            phone_push::install(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            sessions_load,
            session_save,
            session_forget,
            gateway_connect,
            gateway_disconnect,
            gateway_token,
            gateway_send,
            gateway_retry,
            app_version,
            deep_link::link_offered,
            graphics::graphics_started,
            phone_age::phone_age_check,
            phone_icon::phone_icon,
            phone_icon::phone_icon_set,
            phone_call::phone_call_bar,
            phone_network::phone_local_network,
            phone_push::push_permission,
            phone_push::push_address,
            phone_push::push_keys,
            phone_push::push_forget,
            phone_push::push_opened,
            phone_save::phone_save,
            phone_sound::phone_sound_mode,
            phone_sound::phone_buzz,
            phone_sound::sound_play,
            phone_text::phone_text_scale,
            shared::shared_files,
            shared::shared_file,
            shared::shared_done,
            share_window::share_sign_in_saved_at,
            share_window::share_sign_in_save,
            share_window::share_sign_in_forget,
            share_window::share_sign_ins_kept,
            share_window::share_window_list_read,
            share_window::share_window_list_save,
            theme::app_theme,
            voice_away::phone_voice_ended
        ])
}
