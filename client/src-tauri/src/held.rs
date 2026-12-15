//! One thing at a time that a window's page started, kept while that page is
//! there (#1074): a shared screen, or the computer's sound.
//!
//! A start can take a while: a shared screen waits for the system's picker,
//! and then for its encoder. Its window can close meanwhile, or load its page
//! again (Reload, on the screen a window shows when it can't draw), and
//! there's nothing to stop yet. What started a moment later would run on,
//! with no page that knows of it and no Stop for it. So a start says which
//! page asked as it begins ([`Held::asking`]), and what it made goes in only
//! through [`Held::keep`], which hands it back to be stopped when that page
//! has gone.
//!
//! Voice messages have their own, stricter books (`clip.rs`, #920): a page
//! there can also call off one start of several.

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};

/// What's running, if anything, and which pages have gone.
pub struct Held<T>(Mutex<Books<T>>);

struct Books<T> {
    running: Option<T>,
    /// How many times each window's page has gone, by the window's label.
    gone: HashMap<String, u64>,
}

/// The page that asked for a start: its window, and which of its pages.
pub struct Page {
    window: String,
    gone_before: u64,
}

impl Page {
    /// The label of the window that asked, for what it started to carry.
    pub fn window(&self) -> &str {
        &self.window
    }
}

impl<T> Default for Held<T> {
    fn default() -> Self {
        Self(Mutex::new(Books {
            running: None,
            gone: HashMap::new(),
        }))
    }
}

impl<T> Held<T> {
    /// The page `window` shows now, asking for a start. Called before the
    /// start waits for anything, so a page going after that is noticed.
    pub fn asking(&self, window: &str) -> Page {
        Page {
            window: window.to_owned(),
            gone_before: self.lock().gone_from(window),
        }
    }

    /// Keep what a start made, and hand back what it replaces, to be
    /// stopped; or hand it straight back when the page that asked has gone,
    /// since nothing else would stop it. `there` is whether its window is
    /// still there, looked up now: one that closed before the start was first
    /// run had already gone when it asked.
    pub fn keep(&self, page: &Page, there: bool, made: T) -> Result<Option<T>, T> {
        let mut books = self.lock();
        if there && books.gone_from(&page.window) == page.gone_before {
            Ok(books.running.replace(made))
        } else {
            Err(made)
        }
    }

    /// `window`'s page has gone: closed with its window, or loading again.
    /// What's running is handed back to be stopped if it's the window's, as
    /// `its` says, and a start the window still waits for won't be kept.
    pub fn forget(&self, window: &str, its: impl FnOnce(&T) -> bool) -> Option<T> {
        let mut books = self.lock();
        *books.gone.entry(window.to_owned()).or_insert(0) += 1;
        books.running.take_if(|running| its(running))
    }

    /// Take out what's running, if `wanted` says it's the one.
    pub fn take_if(&self, wanted: impl FnOnce(&T) -> bool) -> Option<T> {
        self.lock().running.take_if(|running| wanted(running))
    }

    /// Look at what's running, or change it where it is. Never puts anything
    /// in: that's `keep`'s.
    pub fn with<R>(&self, look: impl FnOnce(Option<&mut T>) -> R) -> R {
        look(self.lock().running.as_mut())
    }

    fn lock(&self) -> MutexGuard<'_, Books<T>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl<T> Books<T> {
    fn gone_from(&self, window: &str) -> u64 {
        self.gone.get(window).copied().unwrap_or(0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What a start made, for the window it names.
    type Share = (&'static str, u8);

    fn of(window: &str) -> impl FnOnce(&Share) -> bool + '_ {
        move |share| share.0 == window
    }

    fn running(held: &Held<Share>) -> Option<Share> {
        held.with(|running| running.copied())
    }

    #[test]
    fn a_start_whose_page_reloaded_meanwhile_is_handed_back_to_be_stopped() {
        let held = Held::default();
        let page = held.asking("main");
        // The picker is open; the page loads again, with nothing to stop yet.
        assert_eq!(held.forget("main", of("main")), None);
        assert_eq!(held.keep(&page, true, ("main", 1)), Err(("main", 1)));
        assert_eq!(running(&held), None);
        // The page there now can share.
        let page = held.asking("main");
        assert_eq!(held.keep(&page, true, ("main", 2)), Ok(None));
        assert_eq!(running(&held), Some(("main", 2)));
    }

    #[test]
    fn a_start_whose_window_closed_before_it_began_is_handed_back_too() {
        let held = Held::default();
        held.forget("next:chat", of("next:chat"));
        let page = held.asking("next:chat");
        assert_eq!(
            held.keep(&page, false, ("next:chat", 1)),
            Err(("next:chat", 1))
        );
        assert_eq!(running(&held), None);
    }

    #[test]
    fn a_late_start_leaves_the_new_pages_own_share_alone() {
        let held = Held::default();
        let old = held.asking("main");
        held.forget("main", of("main"));
        let new = held.asking("main");
        assert_eq!(held.keep(&new, true, ("main", 2)), Ok(None));
        assert_eq!(held.keep(&old, true, ("main", 1)), Err(("main", 1)));
        assert_eq!(running(&held), Some(("main", 2)));
    }

    #[test]
    fn another_windows_page_reloading_changes_nothing() {
        let held = Held::default();
        let page = held.asking("main");
        held.forget("conversation", of("conversation"));
        assert_eq!(held.keep(&page, true, ("main", 1)), Ok(None));
        assert_eq!(held.forget("conversation", of("conversation")), None);
        assert_eq!(held.take_if(of("conversation")), None);
        assert_eq!(running(&held), Some(("main", 1)));
    }

    #[test]
    fn a_page_that_goes_takes_what_it_started_and_a_later_start_replaces_an_earlier() {
        let held = Held::default();
        let (first, second) = (held.asking("main"), held.asking("conversation"));
        assert_eq!(held.keep(&first, true, ("main", 1)), Ok(None));
        assert_eq!(
            held.keep(&second, true, ("conversation", 2)),
            Ok(Some(("main", 1)))
        );
        assert_eq!(
            held.forget("conversation", of("conversation")),
            Some(("conversation", 2))
        );
        assert_eq!(running(&held), None);
    }
}
