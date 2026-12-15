//! How this copy of Linger was installed, when a system package manager did it.
//!
//! The Arch package (#188) installs `share/linger/package-manager` next to the
//! program, holding the manager's name (`pacman`). A copy installed that way is
//! updated by the system — on Omarchy, its Update runs `pacman -Syu` — so the
//! in-app updater must not try to replace it: the program inside is the `.deb`'s,
//! stamped for Debian's installer, which an Arch system does not have.
//!
//! The marker sits beside the program rather than at a fixed path, so the same
//! build finds it wherever the package puts it, and a dev build or an AppImage,
//! which have no such file, is left alone.
//!
//! On Windows, the Microsoft Store installs Linger as an app package (#372),
//! around the very program the download's installer puts on a computer, and
//! updates it itself. Windows gives a program running from a package an
//! identity, so that is what tells the two copies apart: the download's
//! updater would install a second Linger beside the Store's.
//!
//! A Mac's Linger comes only from the Mac App Store (#1053), and the App
//! Store runs every app it sells in Apple's sandbox, which tells a program
//! so: it's the one place a Mac copy can come from, and Apple updates it.

use std::path::{Path, PathBuf};

/// What [`package_manager`] names the Microsoft Store (#372), for the page to
/// say how this copy updates (`lib/updates.ts`).
pub const MICROSOFT_STORE: &str = "microsoft-store";

/// What [`package_manager`] names the Mac App Store (#1053).
pub const MAC_APP_STORE: &str = "mac-app-store";

/// Where the marker would be for a program at `exe`: `<prefix>/share/linger/`
/// for `<prefix>/bin/linger-client`.
pub fn marker_for(exe: &Path) -> Option<PathBuf> {
    let prefix = exe.parent()?.parent()?;
    Some(prefix.join("share/linger/package-manager"))
}

/// The package manager named by the marker at `path`, if there is one.
pub fn read_marker(path: &Path) -> Option<String> {
    let text = std::fs::read_to_string(path).ok()?;
    let name = text.lines().next()?.trim();
    (!name.is_empty()).then(|| name.to_string())
}

/// The package manager that installed this running copy, if any. On
/// Windows that's the Store, for a copy running from its package.
#[cfg(windows)]
pub fn package_manager() -> Option<String> {
    in_store_package().then(|| MICROSOFT_STORE.to_string())
}

/// The package manager that installed this running copy, if any. On a Mac
/// that's the App Store, for a copy in Apple's sandbox, as every copy it
/// installs is.
#[cfg(target_os = "macos")]
pub fn package_manager() -> Option<String> {
    sandboxed(std::env::var_os("APP_SANDBOX_CONTAINER_ID").as_deref())
        .then(|| MAC_APP_STORE.to_string())
}

/// Whether a program is in Apple's sandbox: macOS names its container in
/// `APP_SANDBOX_CONTAINER_ID` for every sandboxed program, and for no other.
#[cfg(any(target_os = "macos", test))]
fn sandboxed(container: Option<&std::ffi::OsStr>) -> bool {
    container.is_some_and(|id| !id.is_empty())
}

/// The package manager that installed this running copy, if any: on Linux,
/// the one the marker beside the program names.
#[cfg(not(any(windows, target_os = "macos")))]
pub fn package_manager() -> Option<String> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    let exe = std::env::current_exe().ok()?;
    read_marker(&marker_for(&exe)?)
}

/// Whether this program runs from an app package, as the Store's Linger
/// does. Asked for its own package's name with no room to write it, a
/// packaged program hears how much room the name needs; any other hears
/// that it has no package. Only that first answer counts as packaged: an
/// error Windows doesn't document here must not stop the download updating
/// itself. Nothing here can name another program's package.
#[cfg(windows)]
pub fn in_store_package() -> bool {
    use windows_sys::Win32::Storage::Packaging::Appx::GetCurrentPackageFullName;
    let mut length = 0u32;
    // SAFETY: a valid length to write to, and no buffer, which the call
    // allows when the length is 0.
    packaged(unsafe { GetCurrentPackageFullName(&mut length, std::ptr::null_mut()) })
}

/// Windows' `ERROR_INSUFFICIENT_BUFFER`: "here's how much room the name
/// needs", which only a packaged program hears.
#[cfg(any(windows, test))]
const ROOM_NEEDED: u32 = 122;

// The number is Windows' own, so it's checked against Windows' headers
// wherever they're at hand.
#[cfg(windows)]
const _: () = assert!(ROOM_NEEDED == windows_sys::Win32::Foundation::ERROR_INSUFFICIENT_BUFFER);

/// Whether `GetCurrentPackageFullName`'s answer, asked with no room, means
/// a package. Kept apart from the call so every platform tests it.
#[cfg(any(windows, test))]
fn packaged(code: u32) -> bool {
    code == ROOM_NEEDED
}

/// The name Windows knows the Store's Linger by (its app user model ID,
/// `<package family>!Linger`), or `None` outside a package. A notification
/// from a packaged program goes out under it; the download's goes out under
/// the identifier its Start menu shortcut carries (`notifications.rs`).
#[cfg(windows)]
pub fn store_app_id() -> Option<String> {
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::Storage::Packaging::Appx::GetCurrentApplicationUserModelId;
    let mut length = 0u32;
    // SAFETY: as in `in_store_package`: no buffer, so Windows only says how
    // long the name is, counting the closing zero.
    unsafe { GetCurrentApplicationUserModelId(&mut length, std::ptr::null_mut()) };
    if length == 0 {
        return None;
    }
    let mut name = vec![0u16; length as usize];
    // SAFETY: `name` holds `length` characters, as the call is told.
    let code = unsafe { GetCurrentApplicationUserModelId(&mut length, name.as_mut_ptr()) };
    let written = (length as usize).saturating_sub(1).min(name.len());
    (code == ERROR_SUCCESS).then(|| String::from_utf16_lossy(&name[..written]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_answer_a_package_gets_means_the_store() {
        // A packaged program is told how much room its name needs.
        assert!(packaged(122));
        // Not packaged (APPMODEL_ERROR_NO_PACKAGE), and anything Windows
        // doesn't document here, leave the download updating itself.
        assert!(!packaged(15700));
        assert!(!packaged(0));
        assert!(!packaged(87));
    }

    #[test]
    fn only_apples_sandbox_means_the_mac_app_store() {
        use std::ffi::OsStr;
        assert!(sandboxed(Some(OsStr::new(
            "io.github.itsmattguenther.linger"
        ))));
        // A copy outside the sandbox (`pnpm tauri dev`, a build by hand)
        // isn't the store's.
        assert!(!sandboxed(None));
        assert!(!sandboxed(Some(OsStr::new(""))));
    }

    #[test]
    fn the_marker_sits_beside_the_program() {
        assert_eq!(
            marker_for(Path::new("/usr/bin/linger-client")),
            Some(PathBuf::from("/usr/share/linger/package-manager"))
        );
    }

    #[test]
    fn a_marker_names_its_manager() {
        let dir = std::env::temp_dir().join(format!("linger-marker-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let marker = dir.join("package-manager");
        assert_eq!(read_marker(&marker), None);
        std::fs::write(&marker, "pacman\n").unwrap();
        assert_eq!(read_marker(&marker).as_deref(), Some("pacman"));
        std::fs::write(&marker, "  \n").unwrap();
        assert_eq!(read_marker(&marker), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
