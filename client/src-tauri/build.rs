/// The app's own commands. Declaring them turns on Tauri's access checks for
/// them: a window can call only what its capability file grants
/// (`capabilities/`), so the chat and Settings windows can't reach the
/// keyring, the connections or voice, which are the list window's alone
/// (docs/design/architecture.md). Every command in either `generate_handler!`
/// in `src/lib.rs`, the desktop's or the phone's, must be listed here;
/// `src/acl.rs` tests that. `phone_sound_mode`, `phone_buzz` and
/// `phone_call_bar` are the phone's alone (`capabilities/phone.json`), and so is
/// `phone_save`, which only an iPhone uses (#703), the three `shared_`
/// commands that read files shared to Linger from the phone's share sheet
/// (#785, `shared.rs`), `phone_voice_ended` (#851, `voice_away.rs`), and the
/// five `push_` commands for phone notifications (#830, `phone_push.rs`).
const COMMANDS: &[&str] = &[
    "sessions_load",
    "session_save",
    "session_forget",
    "gateway_connect",
    "gateway_disconnect",
    "gateway_token",
    "gateway_send",
    "gateway_retry",
    "voice_join",
    "voice_leave",
    "voice_frame",
    "voice_controls",
    "voice_push_to_talk",
    "voice_volume",
    "voice_choose_devices",
    "voice_clean_up",
    "voice_devices",
    "voice_talk_key",
    "voice_talk_key_reach",
    "sound_play",
    "show_notification",
    "app_version",
    "app_theme",
    "theme_save",
    "link_offered",
    "update_check",
    "newest_version",
    "update_now",
    "update_pending",
    "update_install_pending",
    "graphics_started",
    "next_open_conversation",
    "next_open_settings",
    "next_open_tool",
    "next_close_to_tray",
    "next_tray_voice",
    "next_show_list",
    "next_request_attention",
    "autostart_state",
    "autostart_set",
    "clipboard_image",
    "dropped_files",
    "dropped_file",
    "phone_sound_mode",
    "phone_buzz",
    "phone_call_bar",
    "phone_local_network",
    "phone_voice_ended",
    "phone_text_scale",
    "phone_age_check",
    "phone_icon",
    "phone_icon_set",
    "phone_save",
    "push_permission",
    "push_address",
    "push_keys",
    "push_forget",
    "push_opened",
    "shared_files",
    "shared_file",
    "shared_done",
    "share_sign_in_saved_at",
    "share_sign_in_save",
    "share_sign_in_forget",
    "share_sign_ins_kept",
    "share_window_list_read",
    "share_window_list_save",
    "clip_start",
    "clip_stop",
    "clip_cancel",
    "clip_ticket",
    "mic_test_start",
    "mic_test_stop",
    "screen_share_available",
    "screen_watch_available",
    "screen_share_start",
    "screen_share_keyframe",
    "screen_share_want",
    "screen_share_preview",
    "screen_share_stop",
    "screen_share_send",
    "screen_share_big",
    "screen_share_token",
    "screen_sound_available",
    "screen_sound_start",
    "screen_sound_stop",
    "screen_sound_play",
    "screen_sound_volume",
    "screen_sound_end",
];

fn main() {
    // Media Foundation (`mfplat.dll`) is linked when first called, not when
    // the app starts: Windows' N editions leave it out unless their Media
    // Feature Pack is added, and the app must start there all the same,
    // sharing a screen from the page (#1030, `src/screen_shell/windows.rs`).
    let target = |key: &str| std::env::var(key).unwrap_or_default();
    if target("CARGO_CFG_TARGET_OS") == "windows" && target("CARGO_CFG_TARGET_ENV") == "msvc" {
        println!("cargo:rustc-link-arg=/DELAYLOAD:mfplat.dll");
        println!("cargo:rustc-link-arg=delayimp.lib");
    }
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}
