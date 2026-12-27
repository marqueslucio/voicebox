//! Match physical shortcuts; the pill owns the active recording mode.

use keytap::{EventKind, Key, RecvTimeoutError, Tap};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

use crate::{focus_capture, key_codes, DICTATE_WINDOW_LABEL};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Chord {
    Hold,
    Toggle,
}

#[derive(Debug, PartialEq, Eq)]
enum Shortcut {
    Hold,
    HoldActive,
    Toggle,
    Release,
    Cancel,
}

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Bindings {
    push: HashSet<Key>,
    toggle: HashSet<Key>,
}

impl Bindings {
    pub(crate) fn parse(push: &[String], toggle: &[String]) -> Result<Self, String> {
        fn chord(name: &str, keys: &[String]) -> Result<HashSet<Key>, String> {
            if keys.is_empty() {
                return Err(format!("{name} chord must have at least one key"));
            }
            keys.iter()
                .map(|key| {
                    key_codes::key_from_str(key)
                        .ok_or_else(|| format!("Unsupported key in {name} chord: {key}"))
                })
                .collect()
        }

        let push = chord("push-to-talk", push)?;
        let toggle = chord("toggle-to-talk", toggle)?;
        if push == toggle {
            return Err("Push-to-talk and toggle-to-talk chords must be different".into());
        }
        Ok(Self { push, toggle })
    }
}

pub(crate) struct HotkeyMonitor {
    bindings: Bindings,
    dispatcher: Option<JoinHandle<()>>,
    shutdown: Arc<AtomicBool>,
}

impl HotkeyMonitor {
    pub(crate) fn spawn(app: AppHandle, bindings: Bindings) -> Result<Self, String> {
        let tap = Tap::new()
            .map_err(|error| format!("Could not start global shortcut detection: {error}"))?;
        let chords = Chords::new(&bindings);
        let shutdown = Arc::new(AtomicBool::new(false));
        let flag = shutdown.clone();
        let dispatcher = thread::Builder::new()
            .name("voicebox-hotkey-dispatcher".into())
            .spawn(move || dispatch(&app, tap, chords, &flag))
            .map_err(|error| format!("Could not start global shortcut dispatcher: {error}"))?;
        Ok(Self {
            bindings,
            dispatcher: Some(dispatcher),
            shutdown,
        })
    }

    pub(crate) fn is_running(&self, bindings: &Bindings) -> bool {
        &self.bindings == bindings
            && self
                .dispatcher
                .as_ref()
                .is_some_and(|thread| !thread.is_finished())
    }
}

impl Drop for HotkeyMonitor {
    fn drop(&mut self) {
        self.shutdown.store(true, Ordering::Relaxed);
        if let Some(dispatcher) = self.dispatcher.take() {
            let _ = dispatcher.join();
        }
    }
}

struct Chords {
    bindings: Bindings,
    held: HashSet<Key>,
    matched: Option<Chord>,
    cancel_on_escape: bool,
}

impl Chords {
    fn new(bindings: &Bindings) -> Self {
        Self {
            bindings: bindings.clone(),
            held: HashSet::new(),
            matched: None,
            cancel_on_escape: !bindings.push.contains(&Key::Escape)
                && !bindings.toggle.contains(&Key::Escape),
        }
    }

    fn key_event(&mut self, event: EventKind) -> Option<Shortcut> {
        let added_toggle_key = match event {
            EventKind::KeyDown(Key::Escape) if self.cancel_on_escape => {
                return Some(Shortcut::Cancel);
            }
            EventKind::KeyDown(key) => {
                let in_toggle = self.bindings.toggle.contains(&key);
                if !in_toggle && !self.bindings.push.contains(&key) {
                    return None;
                }
                self.held.insert(key) && in_toggle
            }
            EventKind::KeyUp(key) => {
                if !self.held.remove(&key) {
                    return None;
                }
                false
            }
            EventKind::KeyRepeat(_) => return None,
        };

        let push = self.bindings.push.is_subset(&self.held);
        let toggle = self.bindings.toggle.is_subset(&self.held);
        let next = if toggle && (!push || self.bindings.toggle.len() > self.bindings.push.len()) {
            Some(Chord::Toggle)
        } else if push {
            Some(Chord::Hold)
        } else {
            None
        };
        let previous = std::mem::replace(&mut self.matched, next);
        match (previous, next) {
            (None, Some(Chord::Hold)) => Some(Shortcut::Hold),
            (_, Some(Chord::Toggle)) if added_toggle_key => Some(Shortcut::Toggle),
            (Some(Chord::Toggle), Some(Chord::Hold))
                if matches!(event, EventKind::KeyDown(_))
                    && self.bindings.toggle.is_subset(&self.bindings.push) =>
            {
                Some(Shortcut::HoldActive)
            }
            (Some(Chord::Hold), None | Some(Chord::Toggle)) => Some(Shortcut::Release),
            // Releasing part of a toggle chord may leave the hold chord
            // satisfied. A new hold starts only after it has been released.
            _ => None,
        }
    }
}

fn dispatch(app: &AppHandle, tap: Tap, mut chords: Chords, shutdown: &AtomicBool) {
    while !shutdown.load(Ordering::Relaxed) {
        let event = match tap.recv_timeout(Duration::from_millis(100)) {
            Ok(event) => event,
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => break,
        };
        let Some(shortcut) = chords.key_event(event.kind) else {
            continue;
        };
        let Some(window) = app.get_webview_window(DICTATE_WINDOW_LABEL) else {
            continue;
        };
        match shortcut {
            Shortcut::Cancel => {
                let _ = window.emit("dictate:cancel", ());
            }
            Shortcut::Hold | Shortcut::Toggle => {
                // Capture focus before showing the overlay. Never focus it.
                let focus = focus_capture::capture_focus().ok();
                if let Some(monitor) = crate::pill_monitor(&window) {
                    let _ = window.set_position(crate::pill_position(&monitor));
                }
                let _ = window.set_ignore_cursor_events(false);
                let _ = window.show();
                let event = if shortcut == Shortcut::Hold {
                    "dictate:start"
                } else {
                    "dictate:toggle"
                };
                let _ = window.emit(event, HashMap::from([("focus", focus)]));
            }
            Shortcut::HoldActive => {
                let _ = window.emit("dictate:hold-active", ());
            }
            Shortcut::Release => {
                let _ = window.emit("dictate:release", ());
            }
        }
    }
    if let Some(window) = app.get_webview_window(DICTATE_WINDOW_LABEL) {
        let _ = window.emit("dictate:stop", ());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| (*name).to_owned()).collect()
    }

    #[test]
    fn rejects_identical_chords_in_different_order_with_aliases() {
        assert!(Bindings::parse(
            &keys(&["MetaRight", "AltRight"]),
            &keys(&["AltGr", "MetaRight"]),
        )
        .is_err());
    }

    #[test]
    fn rejects_empty_chords() {
        assert!(Bindings::parse(&[], &keys(&["Space"])).is_err());
        assert!(Bindings::parse(&keys(&["Space"]), &[]).is_err());
    }

    #[test]
    fn rejects_unknown_keys() {
        assert!(Bindings::parse(&keys(&["Unknown"]), &keys(&["Space"])).is_err());
    }

    #[test]
    fn accepts_distinct_valid_chords() {
        assert!(Bindings::parse(&keys(&["MetaRight"]), &keys(&["MetaRight", "AltRight"])).is_ok());
    }

    #[test]
    fn longer_toggle_upgrades_hold_and_release_does_not_restart_hold() {
        use EventKind::*;
        let bindings =
            Bindings::parse(&keys(&["MetaRight"]), &keys(&["MetaRight", "AltRight"])).unwrap();
        let mut chords = Chords::new(&bindings);
        assert_eq!(
            chords.key_event(KeyDown(Key::MetaRight)),
            Some(Shortcut::Hold)
        );
        assert_eq!(
            chords.key_event(KeyDown(Key::AltRight)),
            Some(Shortcut::Toggle)
        );
        assert_eq!(chords.key_event(KeyRepeat(Key::AltRight)), None);
        assert_eq!(chords.key_event(KeyUp(Key::AltRight)), None);
        assert_eq!(
            chords.key_event(KeyUp(Key::MetaRight)),
            Some(Shortcut::Release)
        );
        assert_eq!(
            chords.key_event(KeyDown(Key::MetaRight)),
            Some(Shortcut::Hold)
        );
    }

    #[test]
    fn longer_hold_works_in_both_press_orders() {
        use EventKind::*;
        let bindings =
            Bindings::parse(&keys(&["MetaRight", "AltRight"]), &keys(&["MetaRight"])).unwrap();
        let mut chords = Chords::new(&bindings);
        assert_eq!(
            chords.key_event(KeyDown(Key::MetaRight)),
            Some(Shortcut::Toggle)
        );
        assert_eq!(
            chords.key_event(KeyDown(Key::AltRight)),
            Some(Shortcut::HoldActive)
        );
        assert_eq!(
            chords.key_event(KeyUp(Key::AltRight)),
            Some(Shortcut::Release)
        );
        assert_eq!(chords.key_event(KeyUp(Key::MetaRight)), None);
        assert_eq!(chords.key_event(KeyDown(Key::AltRight)), None);
        assert!(chords.key_event(KeyDown(Key::Space)).is_none());
        assert!(!chords.held.contains(&Key::Space));
        assert_eq!(
            chords.key_event(KeyDown(Key::MetaRight)),
            Some(Shortcut::Hold)
        );
        assert_eq!(
            chords.key_event(KeyUp(Key::AltRight)),
            Some(Shortcut::Release)
        );
    }

    #[test]
    fn escape_is_independent_of_a_held_chord_unless_bound_by_the_user() {
        let bindings = Bindings::parse(&keys(&["MetaRight"]), &keys(&["AltRight"])).unwrap();
        let mut chords = Chords::new(&bindings);
        chords.key_event(EventKind::KeyDown(Key::AltRight));
        assert_eq!(
            chords.key_event(EventKind::KeyDown(Key::Escape)),
            Some(Shortcut::Cancel)
        );

        let bindings = Bindings::parse(&keys(&["Escape"]), &keys(&["AltRight"])).unwrap();
        let mut chords = Chords::new(&bindings);
        assert_eq!(
            chords.key_event(EventKind::KeyDown(Key::Escape)),
            Some(Shortcut::Hold)
        );
    }
}
