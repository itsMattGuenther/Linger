//! Tests for who may call the app's own commands (build.rs declares them;
//! `capabilities/` grants them per window). The list window, `main`, is the
//! owner (docs/design/architecture.md): it alone holds the sign-ins, the
//! connections, voice, notifications and the opening of other windows. The
//! chat and Settings windows render other people's messages and links, so
//! they are held to what they need.

use std::collections::BTreeSet;

/// Commands only the owner may call, whatever else changes.
const OWNER_ONLY: &[&str] = &[
    "sessions_load",
    "session_save",
    "session_forget",
    "gateway_connect",
    "gateway_disconnect",
    "gateway_token",
    "voice_join",
    "voice_leave",
    "voice_frame",
    "voice_controls",
    "voice_push_to_talk",
    "voice_volume",
    "voice_choose_devices",
    "voice_talk_key",
    "show_notification",
    "next_open_conversation",
    "next_open_settings",
    "next_open_tool",
    "next_close_to_tray",
    "next_tray_voice",
    "next_show_list",
    "next_request_attention",
    "link_offered",
];

const CAPABILITIES: &[(&str, &str)] = &[
    ("default.json", include_str!("../capabilities/default.json")),
    ("next.json", include_str!("../capabilities/next.json")),
    (
        "next-chat.json",
        include_str!("../capabilities/next-chat.json"),
    ),
    (
        "next-settings.json",
        include_str!("../capabilities/next-settings.json"),
    ),
    (
        "next-tools.json",
        include_str!("../capabilities/next-tools.json"),
    ),
    ("owner.json", include_str!("../capabilities/owner.json")),
    ("phone.json", include_str!("../capabilities/phone.json")),
];

/// The platforms a desktop capability names, and a phone one. Each file names
/// exactly one of the two sets, so a phone's grants never stand in for a
/// desktop one in these tests, or the other way round.
const DESKTOP: &[&str] = &["linux", "macOS", "windows"];
const PHONE: &[&str] = &["android", "iOS"];

/// Commands a phone never gets (SPEC §4.15): no voice in the core (the
/// phone's runs in its page, #429), no desktop notifications (a phone's come
/// from its servers, `phone_push.rs`, and the call bar is `phone_call.rs`),
/// no in-app updates, no other windows, no tray, nothing
/// started at sign-in, no Linux clipboard workaround, no saving a theme as a
/// file (it opens one, SPEC §5.3). Its chimes it does play
/// (`phone_sound.rs`), and it reads its own version (`app_version`), which
/// installs nothing.
fn never_on_a_phone(command: &str) -> bool {
    command.starts_with("voice_")
        || command.starts_with("update_")
        || command.starts_with("next_")
        || command.starts_with("autostart_")
        || matches!(
            command,
            "show_notification" | "newest_version" | "clipboard_image" | "theme_save"
        )
}

fn platforms(text: &str) -> Vec<String> {
    let capability: serde_json::Value = serde_json::from_str(text).expect("a capability is JSON");
    capability["platforms"]
        .as_array()
        .map(|list| {
            list.iter()
                .map(|platform| platform.as_str().unwrap_or("").to_string())
                .collect()
        })
        .unwrap_or_default()
}

/// The quoted names inside the first `[ … ]` after `start`.
fn listed(source: &str, start: &str) -> BTreeSet<String> {
    let from = source.find(start).expect("the list's start") + start.len();
    let body = &source[from..];
    let end = body.find(']').expect("the list's end");
    body[..end]
        .split(',')
        .map(|item| {
            item.trim()
                .trim_matches('"')
                .rsplit("::")
                .next()
                .unwrap_or("")
                .to_string()
        })
        .filter(|name| !name.is_empty())
        .collect()
}

/// The app commands each desktop window is granted, as command names.
fn granted() -> Vec<(String, Vec<String>, BTreeSet<String>)> {
    granted_on(DESKTOP)
}

/// The same, from the files for one set of platforms.
fn granted_on(set: &[&str]) -> Vec<(String, Vec<String>, BTreeSet<String>)> {
    CAPABILITIES
        .iter()
        .filter(|(_, text)| platforms(text) == set)
        .map(|(file, text)| {
            let capability: serde_json::Value =
                serde_json::from_str(text).expect("a capability is JSON");
            let windows = capability["windows"]
                .as_array()
                .expect("windows")
                .iter()
                .map(|window| window.as_str().unwrap_or("").to_string())
                .collect();
            let commands = capability["permissions"]
                .as_array()
                .expect("permissions")
                .iter()
                .filter_map(|permission| permission.as_str())
                .filter_map(|permission| permission.strip_prefix("allow-"))
                .map(|command| command.replace('-', "_"))
                .collect();
            ((*file).to_string(), windows, commands)
        })
        .collect()
}

/// What the desktop registers (`desktop_app`, the first `generate_handler!`).
fn desktop_registered() -> BTreeSet<String> {
    listed(include_str!("lib.rs"), "tauri::generate_handler![")
}

/// What the phone registers (`phone_app`).
fn phone_registered() -> BTreeSet<String> {
    let lib = include_str!("lib.rs");
    listed(
        &lib[lib.find("fn phone_app()").expect("phone_app in lib.rs")..],
        "tauri::generate_handler![",
    )
}

#[test]
fn every_registered_command_is_declared_and_nothing_else() {
    let declared = listed(include_str!("../build.rs"), "const COMMANDS: &[&str] = &[");
    let registered: BTreeSet<String> = desktop_registered()
        .union(&phone_registered())
        .cloned()
        .collect();
    assert_eq!(
        declared, registered,
        "build.rs COMMANDS must name every command either generate_handler! in lib.rs registers, and nothing else"
    );
}

#[test]
fn the_list_window_may_call_every_command() {
    let mains: BTreeSet<String> = granted()
        .into_iter()
        .filter(|(_, windows, _)| windows.iter().any(|window| window == "main"))
        .flat_map(|(_, _, commands)| commands)
        .collect();
    assert_eq!(mains, desktop_registered());
}

#[test]
fn no_other_window_may_touch_the_keyring_the_connections_voice_or_windows() {
    for (file, windows, commands) in granted() {
        if windows.iter().all(|window| window == "main") {
            continue;
        }
        for command in OWNER_ONLY {
            assert!(
                !commands.contains(*command),
                "{file} grants {command} to {windows:?}; only the list window (main) may call it"
            );
        }
    }
}

#[test]
fn only_settings_and_the_list_window_change_what_starts_at_sign_in() {
    // What runs when somebody signs in to their computer is theirs to choose
    // in Settings (#228). A chat, search or media window renders other
    // people's words and has no reason to ask, let alone change it.
    for (file, windows, commands) in granted() {
        if !commands.contains("autostart_set") && !commands.contains("autostart_state") {
            continue;
        }
        assert!(
            windows
                .iter()
                .all(|window| window == "main" || window == "settings"),
            "{file} grants starting at sign-in to {windows:?}"
        );
    }
    let settings: BTreeSet<String> = granted()
        .into_iter()
        .filter(|(_, windows, _)| windows.iter().any(|window| window == "settings"))
        .flat_map(|(_, _, commands)| commands)
        .collect();
    assert!(settings.contains("autostart_state") && settings.contains("autostart_set"));
}

#[test]
fn only_settings_and_the_list_window_save_a_theme() {
    // It writes a file in Downloads (#1106): a theme's colors and nothing
    // else (`theme_file.rs`), from the button in Settings. A window that
    // renders other people's words has no reason to.
    let who: BTreeSet<String> = granted()
        .into_iter()
        .filter(|(_, _, commands)| commands.contains("theme_save"))
        .flat_map(|(_, windows, _)| windows)
        .collect();
    assert_eq!(
        who,
        BTreeSet::from(["main".to_string(), "settings".to_string()])
    );
}

#[test]
fn only_the_chat_windows_and_the_list_window_read_the_clipboard() {
    // What somebody copied is theirs until they paste it (#276). The chat
    // windows ask for an image only when a paste lands in the message box;
    // Settings, Search and Media have no box to paste into.
    for (file, windows, commands) in granted() {
        if !commands.contains("clipboard_image") {
            continue;
        }
        assert!(
            windows
                .iter()
                .all(|window| window == "main" || window == "chat-*"),
            "{file} grants reading the clipboard to {windows:?}"
        );
    }
    let chats: BTreeSet<String> = granted()
        .into_iter()
        .filter(|(_, windows, _)| windows.iter().any(|window| window == "chat-*"))
        .flat_map(|(_, _, commands)| commands)
        .collect();
    assert!(chats.contains("clipboard_image"));
}

#[test]
fn only_the_windows_with_a_message_box_read_dropped_files() {
    // A dropped file goes to the message box it was dropped on (#673); the
    // shell hands over only what was dropped on the asking window.
    // Settings, Search and Media have no box to drop into.
    for (file, windows, commands) in granted() {
        if !commands.contains("dropped_files") && !commands.contains("dropped_file") {
            continue;
        }
        assert!(
            windows
                .iter()
                .all(|window| window == "main" || window == "chat-*"),
            "{file} grants reading dropped files to {windows:?}"
        );
    }
    let chats: BTreeSet<String> = granted()
        .into_iter()
        .filter(|(_, windows, _)| windows.iter().any(|window| window == "chat-*"))
        .flat_map(|(_, _, commands)| commands)
        .collect();
    assert!(chats.contains("dropped_files") && chats.contains("dropped_file"));
}

#[test]
fn only_the_chat_windows_and_the_list_window_record_a_voice_message() {
    // The microphone is recorded only from a message box (#401): Settings,
    // Search and Media have none, and never get the recorder.
    for (file, windows, commands) in granted() {
        if !["clip_start", "clip_stop", "clip_cancel", "clip_ticket"]
            .iter()
            .any(|command| commands.contains(*command))
        {
            continue;
        }
        assert!(
            windows
                .iter()
                .all(|window| window == "main" || window == "chat-*"),
            "{file} grants recording to {windows:?}"
        );
    }
    let chats: BTreeSet<String> = granted()
        .into_iter()
        .filter(|(_, windows, _)| windows.iter().any(|window| window == "chat-*"))
        .flat_map(|(_, _, commands)| commands)
        .collect();
    for command in ["clip_start", "clip_stop", "clip_cancel", "clip_ticket"] {
        assert!(chats.contains(command), "the chat windows can't {command}");
    }
}

#[test]
fn only_settings_and_the_list_window_test_the_microphone() {
    // The microphone test (#907) lives in Settings → Sound & Voice and
    // nowhere else; the list window may call every command there is. It is
    // the one way Settings opens a microphone, and it hands the page no
    // sound (`mic_test.rs`): the recorder that does (`clip_*`) stays out of
    // Settings, which the test above holds.
    let mut holders = BTreeSet::new();
    for (file, windows, commands) in granted() {
        let has: Vec<bool> = ["mic_test_start", "mic_test_stop"]
            .iter()
            .map(|command| commands.contains(*command))
            .collect();
        assert!(
            has.iter().all(|one| *one == has[0]),
            "{file} grants half of the microphone test"
        );
        if has[0] {
            holders.extend(windows);
        }
    }
    assert_eq!(
        holders,
        BTreeSet::from(["main".to_string(), "settings".to_string()])
    );
}

#[test]
fn only_the_chat_windows_and_the_list_window_share_or_watch_a_screen() {
    // A screen is shared and watched from voice (#360), which only those
    // windows show: Settings, Search and Media never get the desktop's
    // picker, nor the computer's sound (#736).
    const SHARE: [&str; 16] = [
        "screen_share_available",
        "screen_watch_available",
        "screen_share_start",
        "screen_share_keyframe",
        "screen_share_want",
        "screen_share_preview",
        "screen_share_stop",
        "screen_share_send",
        "screen_share_token",
        "screen_share_big",
        "screen_sound_available",
        "screen_sound_start",
        "screen_sound_stop",
        "screen_sound_play",
        "screen_sound_volume",
        "screen_sound_end",
    ];
    for (file, windows, commands) in granted() {
        if !SHARE.iter().any(|command| commands.contains(*command)) {
            continue;
        }
        assert!(
            windows
                .iter()
                .all(|window| window == "main" || window == "chat-*"),
            "{file} grants sharing a screen to {windows:?}"
        );
    }
    for window in ["main", "chat-*"] {
        let theirs: BTreeSet<String> = granted()
            .into_iter()
            .filter(|(_, windows, _)| windows.iter().any(|one| one == window))
            .flat_map(|(_, _, commands)| commands)
            .collect();
        for command in SHARE {
            assert!(theirs.contains(command), "{window} can't {command}");
        }
    }
}

/// The notification plugin's permissions a capability file names, plain or
/// with a scope, as written (`notification:…`).
fn notification_permissions(text: &str) -> BTreeSet<String> {
    let capability: serde_json::Value = serde_json::from_str(text).expect("a capability is JSON");
    capability["permissions"]
        .as_array()
        .expect("permissions")
        .iter()
        .filter_map(|permission| {
            permission
                .as_str()
                .or_else(|| permission["identifier"].as_str())
        })
        .filter(|permission| permission.starts_with("notification:"))
        .map(str::to_string)
        .collect()
}

#[test]
fn the_list_window_can_ask_about_notifications_but_never_show_one_itself() {
    // Every banner goes through the app's own show_notification
    // (src/notifications.rs), which escapes Linux markup (#489) and plays no
    // second chime. The plugin's own `notify`, which `notification:default`
    // includes, would let a page show any banner it liked (#548). What's left
    // is the two questions `isPermissionGranted` and `requestPermission` ask
    // (the plugin's start-up script asks the first one too), and only the
    // list window, which alone notifies, asks them.
    const ASKING: &[&str] = &[
        "notification:allow-is-permission-granted",
        "notification:allow-request-permission",
    ];
    for (file, text) in CAPABILITIES {
        let notification = notification_permissions(text);
        if notification.is_empty() {
            continue;
        }
        for permission in &notification {
            assert!(
                ASKING.contains(&permission.as_str()),
                "{file} grants {permission}; a page may only ask whether it may notify"
            );
        }
        let capability: serde_json::Value =
            serde_json::from_str(text).expect("a capability is JSON");
        assert!(
            platforms(text) == DESKTOP && capability["windows"] == serde_json::json!(["main"]),
            "{file} grants {notification:?} to a window other than the desktop list window"
        );
    }
    let main: BTreeSet<String> = CAPABILITIES
        .iter()
        .filter(|(_, text)| platforms(text) == DESKTOP)
        .flat_map(|(_, text)| notification_permissions(text))
        .collect();
    for permission in ASKING {
        assert!(
            main.contains(*permission),
            "the list window can't ask about notifications without {permission}"
        );
    }
}

#[test]
fn a_capability_for_main_names_no_other_window() {
    // Granting the owner's commands in a file that also names a viewer would
    // hand them to that viewer too.
    for (file, windows, commands) in granted() {
        let owner_commands = commands
            .iter()
            .any(|command| OWNER_ONLY.contains(&command.as_str()));
        if owner_commands {
            assert_eq!(
                windows,
                vec!["main".to_string()],
                "{file} grants owner commands to {windows:?}"
            );
        }
    }
}

#[test]
fn every_capability_file_is_checked_here() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
    let on_disk: BTreeSet<String> = std::fs::read_dir(dir)
        .expect("the capabilities folder")
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .collect();
    let checked: BTreeSet<String> = CAPABILITIES
        .iter()
        .map(|(file, _)| (*file).to_string())
        .collect();
    assert_eq!(
        on_disk, checked,
        "add a new capability file to CAPABILITIES in src/acl.rs"
    );
}

#[test]
fn every_capability_file_is_for_the_desktop_or_the_phone() {
    // A file without "platforms" applies everywhere, and a desktop grant
    // would reach the phone with it.
    for (file, text) in CAPABILITIES {
        let named = platforms(text);
        assert!(
            named == DESKTOP || named == PHONE,
            "{file} must name exactly {DESKTOP:?} or {PHONE:?}, not {named:?}"
        );
    }
}

#[test]
fn the_phone_may_call_exactly_what_phone_app_registers() {
    let registered = phone_registered();
    let phone: BTreeSet<String> = granted_on(PHONE)
        .into_iter()
        .flat_map(|(_, _, commands)| commands)
        .collect();
    assert_eq!(phone, registered);
    let declared = listed(include_str!("../build.rs"), "const COMMANDS: &[&str] = &[");
    assert!(
        registered.is_subset(&declared),
        "phone_app registers a command build.rs doesn't declare"
    );
}

#[test]
fn a_phone_gets_no_voice_notifications_updates_or_other_windows() {
    for (file, _, commands) in granted_on(PHONE) {
        for command in &commands {
            assert!(
                !never_on_a_phone(command),
                "{file} grants {command}, which the phone app doesn't have (SPEC §4.15)"
            );
        }
    }
}
