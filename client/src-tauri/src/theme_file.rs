//! Saving a theme as a file, for a friend or another computer (#1106, SPEC
//! §5.3): Settings hands over the file's words, and they go in the Downloads
//! folder under the theme's name.
//!
//! The page writes the file's words (`themeFileText` in core/themeFile.ts, the
//! only thing that does), and this checks they're a theme before anything
//! touches the disk: a name and colors, each color six hex digits. So the most
//! any page can have this do is put a small list of colors in Downloads, and
//! never over a file that's there: a second Monokai is "Monokai - Linger theme
//! (2).json".
//!
//! Only on a computer. On a phone a theme can be opened, not saved (SPEC §5.3).

use std::collections::BTreeMap;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::Manager;

/// The most a theme's file can be, the page's own limit (`FILE_LIMIT_BYTES`).
const LONGEST: usize = 16 * 1024;
/// How many files of one name are tried before giving up.
const TRIES: u32 = 200;

const REFUSED: &str = "That isn't a theme Linger can save.";

/// A theme file and nothing else: a key that isn't one of these refuses it.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ThemeFile {
    #[serde(rename = "linger-theme")]
    version: u32,
    name: String,
    colors: BTreeMap<String, String>,
}

/// Where a theme was saved, for Settings to say.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Saved {
    name: String,
    folder: String,
}

/// Save a theme in the Downloads folder, or the home folder on a computer
/// that has none. An error is in words, for Settings to show.
#[tauri::command]
pub async fn theme_save(app: tauri::AppHandle, text: String) -> Result<Saved, String> {
    let (folder, called) = match (app.path().download_dir(), app.path().home_dir()) {
        (Ok(downloads), _) => {
            let called = downloads
                .file_name()
                .map_or_else(String::new, |name| name.to_string_lossy().into_owned());
            (downloads, called)
        }
        (Err(_), Ok(home)) => (home, "your home folder".to_string()),
        (Err(_), Err(_)) => return Err("Couldn't find your Downloads folder.".into()),
    };
    tauri::async_runtime::spawn_blocking(move || {
        let name = save_in(&folder, &text)?;
        Ok(Saved {
            name,
            folder: called,
        })
    })
    .await
    .unwrap_or_else(|_| Err("Couldn't save the file.".into()))
}

/// Check the words are a theme, and write them to a file of their own in
/// `folder`. Answers with the file's name.
fn save_in(folder: &Path, text: &str) -> Result<String, String> {
    let name = theme_name(text).ok_or(REFUSED)?;
    std::fs::create_dir_all(folder).map_err(|error| in_words(&error))?;
    let stem = format!("{} - Linger theme", file_stem(&name));
    for number in 1..=TRIES {
        let file = if number == 1 {
            format!("{stem}.json")
        } else {
            format!("{stem} ({number}).json")
        };
        match write_new(&folder.join(&file), text) {
            Ok(()) => return Ok(file),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
            Err(error) => return Err(in_words(&error)),
        }
    }
    Err("There are already too many files with that name in your Downloads folder.".into())
}

/// Write a file that isn't there yet, or leave nothing behind.
fn write_new(path: &PathBuf, text: &str) -> std::io::Result<()> {
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)?;
    let written = file.write_all(text.as_bytes()).and_then(|()| file.flush());
    if written.is_err() {
        drop(file);
        let _ = std::fs::remove_file(path);
    }
    written
}

/// The theme's name, if these words are a theme and only that.
fn theme_name(text: &str) -> Option<String> {
    if text.len() > LONGEST {
        return None;
    }
    let theme: ThemeFile = serde_json::from_str(text).ok()?;
    let named = (1..=32).contains(&theme.name.trim().chars().count());
    let colored = !theme.colors.is_empty()
        && theme
            .colors
            .iter()
            .all(|(key, color)| is_key(key) && is_color(color));
    (theme.version == 1 && named && colored).then(|| theme.name.trim().to_string())
}

fn is_key(key: &str) -> bool {
    !key.is_empty() && key.chars().all(|c| c.is_ascii_lowercase() || c == '-')
}

fn is_color(color: &str) -> bool {
    color
        .strip_prefix('#')
        .is_some_and(|hex| hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit()))
}

/// The theme's name as part of a file's, on any computer: without what
/// Windows, macOS or Linux won't have in one, or what turns text around
/// (#488), and never one that hides the file.
fn file_stem(name: &str) -> String {
    let kept: String = name
        .chars()
        .filter(|&c| {
            !c.is_control()
                && !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
                && !matches!(c, '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}' | '\u{061C}' | '\u{200E}' | '\u{200F}')
        })
        .collect();
    let kept = kept.trim().trim_start_matches('.').trim_start();
    if kept.is_empty() {
        "My theme".to_string()
    } else {
        kept.to_string()
    }
}

fn in_words(error: &std::io::Error) -> String {
    match error.kind() {
        ErrorKind::PermissionDenied => {
            "This computer didn't let Linger save in your Downloads folder.".into()
        }
        ErrorKind::StorageFull | ErrorKind::QuotaExceeded => {
            "There's no room left to save it.".into()
        }
        _ => "Couldn't save the file.".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LAKE: &str = "{\n  \"linger-theme\": 1,\n  \"name\": \"Lake\",\n  \"colors\": {\n    \"background\": \"#101820\",\n    \"on-new\": \"#0a0a0a\"\n  }\n}\n";

    fn called(name: &str) -> String {
        serde_json::json!({ "linger-theme": 1, "name": name, "colors": { "text": "#ffffff" } })
            .to_string()
    }

    #[test]
    fn a_theme_goes_in_the_folder_as_it_was_written_and_never_over_another_file() {
        let folder = tempfile::tempdir().expect("a folder");
        let inside = folder.path().join("Downloads");
        assert_eq!(save_in(&inside, LAKE).unwrap(), "Lake - Linger theme.json");
        let first = inside.join("Lake - Linger theme.json");
        assert_eq!(std::fs::read_to_string(&first).unwrap(), LAKE);
        std::fs::write(&first, "mine").unwrap();
        assert_eq!(
            save_in(&inside, LAKE).unwrap(),
            "Lake - Linger theme (2).json"
        );
        assert_eq!(
            save_in(&inside, LAKE).unwrap(),
            "Lake - Linger theme (3).json"
        );
        assert_eq!(std::fs::read_to_string(&first).unwrap(), "mine");
    }

    #[test]
    fn anything_that_isnt_a_theme_is_refused_and_nothing_is_written() {
        let folder = tempfile::tempdir().expect("a folder");
        // A good theme in every other way.
        let long = called("x") + &" ".repeat(LONGEST);
        for text in [
            "",
            "[]",
            "#!/bin/sh",
            r#"{"linger-theme":1,"name":"x","colors":{}}"#,
            r##"{"linger-theme":2,"name":"x","colors":{"text":"#ffffff"}}"##,
            r##"{"linger-theme":1,"name":"x","colors":{"text":"#ffffff"},"run":"sh"}"##,
            r##"{"linger-theme":1,"name":" ","colors":{"text":"#ffffff"}}"##,
            r#"{"linger-theme":1,"name":"x","colors":{"text":"red"}}"#,
            r##"{"linger-theme":1,"name":"x","colors":{"text":"#fffffff"}}"##,
            r##"{"linger-theme":1,"name":"x","colors":{"<b>":"#ffffff"}}"##,
            &called(&"x".repeat(33)),
            &long,
        ] {
            assert_eq!(
                save_in(folder.path(), text),
                Err(REFUSED.to_string()),
                "{text}"
            );
        }
        assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), 0);
    }

    #[test]
    fn a_name_is_made_one_file_in_that_folder_on_any_computer() {
        let folder = tempfile::tempdir().expect("a folder");
        for (name, file) in [
            ("../../.bashrc", "bashrc - Linger theme.json"),
            ("C:\\Windows\\x", "CWindowsx - Linger theme.json"),
            ("...", "My theme - Linger theme.json"),
            ("a\u{202E}nosj", "anosj - Linger theme.json"),
            ("What? \"Lake\" <3 | *", "What Lake 3 - Linger theme.json"),
            ("Rosé 夜の湖", "Rosé 夜の湖 - Linger theme.json"),
        ] {
            assert_eq!(
                save_in(folder.path(), &called(name)).unwrap(),
                file,
                "{name}"
            );
        }
        assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), 6);
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_it_may_not_write_in_is_said_in_words() {
        use std::os::unix::fs::PermissionsExt;
        let folder = tempfile::tempdir().expect("a folder");
        std::fs::set_permissions(folder.path(), std::fs::Permissions::from_mode(0o500)).unwrap();
        // Root may write anywhere, so there's nothing to see as root.
        if std::fs::write(folder.path().join("probe"), "").is_ok() {
            return;
        }
        assert_eq!(
            save_in(folder.path(), LAKE),
            Err("This computer didn't let Linger save in your Downloads folder.".to_string())
        );
    }
}
