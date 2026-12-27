//! Post a layout-aware Cmd+V, gated by Accessibility in the caller.

use core_foundation_sys::base::CFRelease;

mod ffi {
    #[repr(C)]
    pub struct CGEvent {
        _opaque: [u8; 0],
    }
    pub type CGEventRef = *mut CGEvent;

    #[repr(C)]
    pub struct CGEventSource {
        _opaque: [u8; 0],
    }
    pub type CGEventSourceRef = *mut CGEventSource;

    pub type CGEventTapLocation = u32;
    pub type CGKeyCode = u16;
    pub type CGEventFlags = u64;
    pub type CGEventSourceStateID = i32;

    /// `kCGHIDEventTap` — posted events enter at the HID level so every
    /// downstream tap (including the target app) sees them exactly as if the
    /// hardware had produced them.
    pub const K_CG_HID_EVENT_TAP: CGEventTapLocation = 0;

    /// `kCGEventSourceStateHIDSystemState` — mimics hardware, which is what
    /// we want: modifier bookkeeping inside target apps stays consistent.
    pub const K_CG_EVENT_SOURCE_STATE_HID_SYSTEM_STATE: CGEventSourceStateID = 1;

    /// `kCGEventFlagMaskCommand` — the Cmd modifier bit inside `CGEventFlags`.
    pub const K_CG_EVENT_FLAG_MASK_COMMAND: CGEventFlags = 0x00100000;

    /// `kVK_Command` (left Cmd).
    pub const KEYCODE_LEFT_CMD: CGKeyCode = 0x37;

    pub type CGEventType = u32;

    /// `kCGEventFlagsChanged` — the event type hardware produces for pure
    /// modifier transitions (Cmd/Shift/Option/Ctrl press and release).
    pub const K_CG_EVENT_FLAGS_CHANGED: CGEventType = 12;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        pub fn CGEventSourceCreate(state_id: CGEventSourceStateID) -> CGEventSourceRef;
        pub fn CGEventCreateKeyboardEvent(
            source: CGEventSourceRef,
            virtual_key: CGKeyCode,
            key_down: bool,
        ) -> CGEventRef;
        pub fn CGEventSetFlags(event: CGEventRef, flags: CGEventFlags);
        pub fn CGEventSetType(event: CGEventRef, event_type: CGEventType);
        pub fn CGEventPost(tap: CGEventTapLocation, event: CGEventRef);
    }
}

/// One event of the synthetic paste sequence. `flags_changed` marks the
/// modifier transitions that must be posted as `kCGEventFlagsChanged`
/// instead of keyDown/keyUp.
struct PasteEvent {
    key: ffi::CGKeyCode,
    down: bool,
    flags: ffi::CGEventFlags,
    flags_changed: bool,
}

fn paste_events(v_keycode: ffi::CGKeyCode) -> [PasteEvent; 4] {
    use ffi::*;

    // Chromium/Electron only updates its modifier state on flagsChanged.
    [
        PasteEvent {
            key: KEYCODE_LEFT_CMD,
            down: true,
            flags: K_CG_EVENT_FLAG_MASK_COMMAND,
            flags_changed: true,
        },
        PasteEvent {
            key: v_keycode,
            down: true,
            flags: K_CG_EVENT_FLAG_MASK_COMMAND,
            flags_changed: false,
        },
        PasteEvent {
            key: v_keycode,
            down: false,
            flags: K_CG_EVENT_FLAG_MASK_COMMAND,
            flags_changed: false,
        },
        PasteEvent {
            key: KEYCODE_LEFT_CMD,
            down: false,
            flags: 0,
            flags_changed: true,
        },
    ]
}

pub(crate) fn send_paste() -> Result<(), String> {
    use ffi::*;

    let v_keycode = crate::keyboard_layout::paste_keycode_v();

    unsafe {
        let source = CGEventSourceCreate(K_CG_EVENT_SOURCE_STATE_HID_SYSTEM_STATE);
        if source.is_null() {
            return Err("CGEventSourceCreate returned null".into());
        }
        let _source_guard = scopeguard::guard(source, |s| CFRelease(s.cast()));

        let events = paste_events(v_keycode);

        // Prepare the whole sequence before posting so a creation failure
        // cannot leave Command held down.
        let mut guards = Vec::with_capacity(events.len());

        for PasteEvent {
            key,
            down,
            flags,
            flags_changed,
        } in events
        {
            let event = CGEventCreateKeyboardEvent(source, key, down);
            if event.is_null() {
                return Err(format!(
                    "CGEventCreateKeyboardEvent(key={}, down={}) returned null",
                    key, down
                ));
            }
            let guard = scopeguard::guard(event, |e| CFRelease(e.cast()));
            if flags_changed {
                CGEventSetType(event, K_CG_EVENT_FLAGS_CHANGED);
            }
            CGEventSetFlags(event, flags);
            guards.push(guard);
        }

        for event in &guards {
            CGEventPost(K_CG_HID_EVENT_TAP, **event);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{ffi::*, paste_events};

    #[test]
    fn cmd_transitions_are_flags_changed_events() {
        let events = paste_events(0);

        // Cmd-down: flagsChanged carrying the Command bit.
        assert_eq!(events[0].key, KEYCODE_LEFT_CMD);
        assert!(events[0].down);
        assert_eq!(events[0].flags, K_CG_EVENT_FLAG_MASK_COMMAND);
        assert!(events[0].flags_changed);

        // V down/up: plain key events with the Command flag.
        assert!(!events[1].flags_changed);
        assert!(!events[2].flags_changed);
        assert_eq!(events[1].flags, K_CG_EVENT_FLAG_MASK_COMMAND);

        // Cmd-up: flagsChanged with all modifiers cleared.
        assert_eq!(events[3].key, KEYCODE_LEFT_CMD);
        assert!(!events[3].down);
        assert_eq!(events[3].flags, 0);
        assert!(events[3].flags_changed);
    }
}
