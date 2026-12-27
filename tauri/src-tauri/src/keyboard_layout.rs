//! Cmd+V is matched against the active layout's translated character.
//! Resolve V on the main thread at startup and on input-source changes,
//! then read the cached keycode when posting the synthetic paste.

use core_foundation_sys::base::CFRelease;
use core_foundation_sys::data::{CFDataGetBytePtr, CFDataRef};
use core_foundation_sys::dictionary::CFDictionaryRef;
use core_foundation_sys::notification_center::{
    CFNotificationCenterAddObserver, CFNotificationCenterGetDistributedCenter,
    CFNotificationCenterRef, CFNotificationName,
    CFNotificationSuspensionBehaviorDeliverImmediately,
};
use core_foundation_sys::string::CFStringRef;
use std::ffi::c_void;
use std::ptr;
use std::sync::atomic::{AtomicU16, Ordering};

const FALLBACK_V_KEYCODE: u16 = 9; // kVK_ANSI_V
static V_KEYCODE: AtomicU16 = AtomicU16::new(FALLBACK_V_KEYCODE);

pub(crate) fn paste_keycode_v() -> u16 {
    V_KEYCODE.load(Ordering::Relaxed)
}

type TISInputSourceRef = *mut c_void;

/// `kUCKeyActionDown`.
const K_UC_KEY_ACTION_DOWN: u16 = 0;
const K_UC_KEY_TRANSLATE_NO_DEAD_KEYS_MASK: u32 = 1;
const MAX_KEYCODE: u16 = 127;
const TARGET_CHAR: u16 = b'v' as u16;

#[link(name = "Carbon", kind = "framework")]
extern "C" {
    fn TISCopyCurrentKeyboardLayoutInputSource() -> TISInputSourceRef;
    fn TISGetInputSourceProperty(source: TISInputSourceRef, key: CFStringRef) -> *mut c_void;
    fn LMGetKbdType() -> u8;
    fn UCKeyTranslate(
        keyboard_layout: *const u8,
        virtual_key_code: u16,
        key_action: u16,
        modifier_key_state: u32,
        keyboard_type: u32,
        key_translate_options: u32,
        dead_key_state: *mut u32,
        max_string_length: usize,
        actual_string_length: *mut usize,
        unicode_string: *mut u16,
    ) -> i32;

    static kTISPropertyUnicodeKeyLayoutData: CFStringRef;
    static kTISNotifySelectedKeyboardInputSourceChanged: CFStringRef;
}

pub(crate) fn init() {
    resolve_into_cache();
    register_layout_change_observer();
}

fn resolve_into_cache() {
    let kc = resolve_v_keycode().unwrap_or(FALLBACK_V_KEYCODE);
    V_KEYCODE.store(kc, Ordering::Relaxed);
}

fn resolve_v_keycode() -> Option<u16> {
    unsafe {
        let source = TISCopyCurrentKeyboardLayoutInputSource();
        if source.is_null() {
            return None;
        }
        let _src_guard = scopeguard::guard(source, |s| CFRelease(s as *const c_void));

        let layout_data_ptr = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData);
        if layout_data_ptr.is_null() {
            return None;
        }
        let layout_bytes = CFDataGetBytePtr(layout_data_ptr as CFDataRef);
        if layout_bytes.is_null() {
            return None;
        }

        let kbd_type = LMGetKbdType() as u32;

        for keycode in 0..=MAX_KEYCODE {
            let mut dead_key_state: u32 = 0;
            let mut chars: [u16; 4] = [0; 4];
            let mut actual_len: usize = 0;
            let status = UCKeyTranslate(
                layout_bytes,
                keycode,
                K_UC_KEY_ACTION_DOWN,
                0, // no modifiers
                kbd_type,
                K_UC_KEY_TRANSLATE_NO_DEAD_KEYS_MASK,
                &mut dead_key_state,
                chars.len(),
                &mut actual_len,
                chars.as_mut_ptr(),
            );
            if status == 0 && actual_len == 1 && chars[0] == TARGET_CHAR {
                return Some(keycode);
            }
        }
        None
    }
}

extern "C" fn layout_changed(
    _center: CFNotificationCenterRef,
    _observer: *mut c_void,
    _name: CFNotificationName,
    _object: *const c_void,
    _user_info: CFDictionaryRef,
) {
    resolve_into_cache();
}

fn register_layout_change_observer() {
    unsafe {
        let center = CFNotificationCenterGetDistributedCenter();
        if center.is_null() {
            return;
        }
        CFNotificationCenterAddObserver(
            center,
            ptr::null(),
            layout_changed,
            kTISNotifySelectedKeyboardInputSourceChanged,
            ptr::null(),
            CFNotificationSuspensionBehaviorDeliverImmediately,
        );
    }
}
