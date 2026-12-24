//! The theme a person picked (#963, #965, SPEC §5.3), for what the shell
//! draws itself. The page holds the choice and draws everything inside a
//! window; the list window tells the shell each time it puts one on
//! (`followThemeInShell` in core/theme.ts): its window color, and whether
//! it's light.
//!
//! - **On a computer**, the color a window shows before its page draws:
//!   every open window takes it at once, and a window opened later is built
//!   in it. Without it a window opened dark under Daylight's paper.
//! - **At start, everywhere**, Linger opens on The door's navy and its page
//!   then draws the theme (Matt, 2026-11-27): the list is built before any
//!   page runs, and a phone's launch screen is fixed, so nothing the shell
//!   draws first can know the theme. The page's own saved choice is the
//!   only copy; the shell keeps nothing for the next start.
//! - **On a phone**, the status bar's and navigation bar's icons: dark on a
//!   light theme's paper, light on every dark theme. The page is drawn under
//!   both bars, so their icons have to read on its ground rather than follow
//!   the phone's own dark mode. Android draws them from `SystemBars.kt`; an
//!   iPhone's follow the window's light or dark style.
//!
//! Nothing here knows which themes there are (#1102): a person can bring
//! their own, and a list in the shell would be a second one to keep. What
//! crosses is three bytes and a yes or no, so nothing else can.

/// The door's window color (`--surface-window`), which Linger opens on
/// everywhere. The tests hold every copy of it together.
#[cfg_attr(mobile, allow(dead_code))]
const DOOR: [u8; 3] = [0x13, 0x1a, 0x28];

#[cfg(desktop)]
pub use desktop::window_color;

/// The list window puts a theme on: every window takes its color, and so
/// does every window opened after. Only the list says; another window's
/// word is refused. Not `async`, so it runs on the app's main thread, one
/// at a time in the order the list said them.
#[cfg(desktop)]
#[tauri::command]
pub fn app_theme(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    ground: [u8; 3],
) -> Result<(), String> {
    desktop::put_on(&app, &window, ground)
}

#[cfg(desktop)]
mod desktop {
    use std::sync::Mutex;

    use tauri::window::Color;
    use tauri::{AppHandle, Manager, WebviewWindow};

    use super::DOOR;

    /// The window color the list last told, which windows opened from now on
    /// are built in. The door's until the list says, so the list itself
    /// opens on The door's navy at start (`window::create`).
    static SHOWN: Mutex<[u8; 3]> = Mutex::new(DOOR);

    fn color([r, g, b]: [u8; 3]) -> Color {
        Color(r, g, b, 255)
    }

    /// The color a window is built in: the theme's once the list has said
    /// it, so a window opened later never shows another theme's for a
    /// moment before its page draws; The door's navy before.
    pub fn window_color() -> Color {
        color(
            *SHOWN
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        )
    }

    /// `app_theme` on a computer, on the app's main thread.
    pub fn put_on(app: &AppHandle, window: &WebviewWindow, ground: [u8; 3]) -> Result<(), String> {
        if window.label() != crate::window::OWNER {
            return Err("only the list window says the theme".into());
        }
        *SHOWN
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = ground;
        for open in app.webview_windows().values() {
            let _ = open.set_background_color(Some(color(ground)));
        }
        Ok(())
    }
}

/// The page puts a theme on: the phone's bars take its icons, dark on a
/// light theme and light on a dark one, and the page's ground takes its
/// window color. A phone opens on The door's navy whatever the theme (its
/// launch screen, and the ground before the page draws), with light icons
/// on it, so that's what the ground leaves: nothing navy shows under a
/// light theme's paper once the page has said.
#[cfg(mobile)]
#[tauri::command]
pub async fn app_theme(webview: tauri::Webview, ground: [u8; 3], light: bool) {
    let [r, g, b] = ground;
    let _ = webview.set_background_color(Some(tauri::window::Color(r, g, b, 255)));
    platform::follow(&webview, light).await;
}

#[cfg(target_os = "android")]
mod platform {
    //! `SystemBars.kt`, asked from a thread kept for blocking work, which
    //! redraws the bars on the app's own thread. Nothing is kept for the
    //! next start: Linger opens on The door's navy (`themes.xml`, and the
    //! page's ground in `tauri.android.conf.json`), so `MainActivity.kt`
    //! starts with light icons.

    use jni::objects::JValue;

    use crate::phone_sound::android::{app_class, with_env};

    pub async fn follow(_webview: &tauri::Webview, light: bool) {
        crate::off_thread(move || bars(light), || None).await;
    }

    fn bars(light: bool) -> Option<()> {
        with_env(|env, app| {
            let class = app_class(env, app, "io.github.itsmattguenther.linger.SystemBars")?;
            env.call_static_method(&class, "follow", "(Z)V", &[JValue::Bool(u8::from(light))])
                .ok()?;
            Some(())
        })
    }
}

#[cfg(target_os = "ios")]
mod platform {
    //! The window's light or dark style, which the status bar's default
    //! style follows: dark icons on a light window, light on a dark one.
    //! Linger's view controller (tao's) asks for that default, so setting
    //! the window's style is all it takes. The keyboard and the share sheet
    //! follow it too, so they match the page.
    //!
    //! Nothing is kept for the next start: an iPhone opens on The door's
    //! navy, its launch screen (`LaunchScreen.storyboard`, Apple allows
    //! one fixed one) and the page's ground before it draws
    //! (`tauri.ios.conf.json`), and starts dark (`UIUserInterfaceStyle` in
    //! `Info.plist`), so its icons are light on it until the page says.

    use objc2::MainThreadMarker;
    use objc2_ui_kit::{UIUserInterfaceStyle, UIViewController};

    pub async fn follow(webview: &tauri::Webview, light: bool) {
        let _ = webview.with_webview(move |shown| {
            if MainThreadMarker::new().is_none() {
                return;
            }
            // SAFETY: Tauri hands over the window's root view controller,
            // which lives as long as the window, and calls this on the main
            // thread, checked just above.
            let Some(root) =
                (unsafe { shown.view_controller().cast::<UIViewController>().as_ref() })
            else {
                return;
            };
            let style = if light {
                UIUserInterfaceStyle::Light
            } else {
                UIUserInterfaceStyle::Dark
            };
            match root.view().and_then(|view| view.window()) {
                Some(window) => window.setOverrideUserInterfaceStyle(style),
                None => root.setOverrideUserInterfaceStyle(style),
            }
            root.setNeedsStatusBarAppearanceUpdate();
        });
    }
}

#[cfg(test)]
mod tests {
    use super::DOOR;

    fn hex([r, g, b]: [u8; 3]) -> String {
        format!("#{r:02x}{g:02x}{b:02x}")
    }

    /// The door's in tokens.css, and what next.html paints a page with no
    /// other theme before the styles load.
    #[test]
    fn the_doors_navy_is_the_pages() {
        let navy = hex(DOOR);
        let page = include_str!("../../next.html");
        assert!(page.contains(&format!("html {{ background: var(--night-2, {navy}); }}")));
        let tokens = include_str!("../../src/next/styles/tokens.css");
        let first = tokens.find("--night-2:").expect("The door's block");
        assert!(tokens[first..].starts_with(&format!("--night-2: {navy};")));
    }

    /// A phone opens on The door's navy before its page draws, whatever the
    /// theme: the launch screen, the page's ground, and a start with light
    /// bar icons on it (`app_theme` on a phone). Every copy is The door's.
    #[test]
    fn a_phone_opens_on_the_doors_navy() {
        let [r, g, b] = DOOR;
        let hex = hex(DOOR);
        for config in [
            include_str!("../tauri.ios.conf.json"),
            include_str!("../tauri.android.conf.json"),
        ] {
            assert!(
                config.contains(&format!("\"backgroundColor\": \"{hex}\"")),
                "a phone's page ground isn't The door's"
            );
        }
        // iPhone: the launch screen, and a dark start.
        let launch = include_str!("../gen/apple/LaunchScreen.storyboard");
        let at = launch
            .find("<color key=\"backgroundColor\"")
            .expect("the launch screen's color");
        let line = &launch[at..at + launch[at..].find("/>").expect("its end")];
        let part = |name: &str| -> f64 {
            let from = line.find(&format!("{name}=\"")).expect(name) + name.len() + 2;
            line[from..from + line[from..].find('"').expect("quote")]
                .parse()
                .expect("a number")
        };
        for (name, byte) in [("red", r), ("green", g), ("blue", b)] {
            assert!(
                (part(name) * 255.0 - f64::from(byte)).abs() < 0.01,
                "the launch screen's {name} isn't The door's"
            );
        }
        assert!(line.contains("customColorSpace=\"sRGB\""));
        let plist = include_str!("../gen/apple/linger-client_iOS/Info.plist");
        let plist: String = plist.split_whitespace().collect();
        assert!(plist.contains("<key>UIUserInterfaceStyle</key><string>Dark</string>"));
        let project = include_str!("../gen/apple/project.yml");
        assert!(project.contains("UIUserInterfaceStyle: Dark"));
        // Android: the starting window and Android 12's launch screen, in
        // light mode and dark, with light bar icons.
        let colors = include_str!("../gen/android/app/src/main/res/values/colors.xml");
        assert!(colors.contains(&format!(
            "<color name=\"door\">#FF{}</color>",
            hex[1..].to_uppercase()
        )));
        for theme in [
            include_str!("../gen/android/app/src/main/res/values/themes.xml"),
            include_str!("../gen/android/app/src/main/res/values-night/themes.xml"),
        ] {
            for item in [
                "<item name=\"android:windowBackground\">@color/door</item>",
                "<item name=\"android:windowSplashScreenBackground\" tools:targetApi=\"31\">@color/door</item>",
                "<item name=\"android:windowLightStatusBar\">false</item>",
            ] {
                assert!(theme.contains(item), "themes.xml lacks {item}");
            }
        }
        let activity = include_str!(
            "../gen/android/app/src/main/java/io/github/itsmattguenther/linger/MainActivity.kt"
        );
        // Every page starts on the navy with light icons, a rebuilt screen's
        // too: wry builds its web view afresh, and the page says again.
        assert!(activity.contains("SystemBars.draw(this, false)"));
    }
}
