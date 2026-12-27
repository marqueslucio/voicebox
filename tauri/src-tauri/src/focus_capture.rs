//! Save the app that held focus at chord start and reactivate it before paste.
//! Its own focus manager picks the field within that app.

use core_foundation_sys::base::{kCFAllocatorDefault, CFRelease, CFTypeRef};
use core_foundation_sys::string::{kCFStringEncodingUTF8, CFStringCreateWithCString, CFStringRef};
use objc::rc::autoreleasepool;
use objc::runtime::Object;
use objc::{class, msg_send, sel, sel_impl};
use std::ffi::CStr;

type Id = *mut Object;
type AXUIElementRef = *const std::ffi::c_void;

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXUIElementCreateSystemWide() -> AXUIElementRef;
    fn AXUIElementCopyAttributeValue(
        element: AXUIElementRef,
        attribute: CFStringRef,
        value: *mut CFTypeRef,
    ) -> i32;
    fn AXUIElementGetPid(element: AXUIElementRef, pid: *mut i32) -> i32;
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct FocusSnapshot {
    pub(crate) pid: i32,
    pub(crate) bundle_id: Option<String>,
}

impl FocusSnapshot {
    pub(crate) fn matches(&self, current: &Self) -> bool {
        self.pid == current.pid
            && self
                .bundle_id
                .as_ref()
                .map_or(true, |bundle| current.bundle_id.as_ref() == Some(bundle))
    }
}

fn ax_focused_pid() -> Option<i32> {
    unsafe {
        let system = AXUIElementCreateSystemWide();
        if system.is_null() {
            return None;
        }
        let _system = scopeguard::guard(system, |element| CFRelease(element));

        // AX attribute keys are CFSTR macros, not linkable symbols.
        let attribute = CFStringCreateWithCString(
            kCFAllocatorDefault,
            c"AXFocusedUIElement".as_ptr(),
            kCFStringEncodingUTF8,
        );
        if attribute.is_null() {
            return None;
        }
        let _attribute = scopeguard::guard(attribute, |string| CFRelease(string.cast()));
        let mut focused = std::ptr::null();
        if AXUIElementCopyAttributeValue(system, attribute, &mut focused) != 0 || focused.is_null()
        {
            return None;
        }
        let _focused = scopeguard::guard(focused, |element| CFRelease(element));
        let mut pid = 0;
        (AXUIElementGetPid(focused, &mut pid) == 0 && pid > 0).then_some(pid)
    }
}

unsafe fn running_application(pid: i32) -> Id {
    msg_send![class!(NSRunningApplication), runningApplicationWithProcessIdentifier: pid]
}

unsafe fn bundle_id(app: Id) -> Option<String> {
    let bundle: Id = msg_send![app, bundleIdentifier];
    let bytes: *const std::ffi::c_char = msg_send![bundle, UTF8String];
    if bytes.is_null() {
        return None;
    }
    CStr::from_ptr(bytes).to_str().ok().map(str::to_owned)
}

pub(crate) fn capture_focus() -> Result<FocusSnapshot, String> {
    autoreleasepool(|| unsafe {
        if let Some(pid) = ax_focused_pid() {
            return Ok(FocusSnapshot {
                pid,
                bundle_id: bundle_id(running_application(pid)),
            });
        }

        // Chromium/Electron may report no AX focus for a visibly focused field.
        let workspace: Id = msg_send![class!(NSWorkspace), sharedWorkspace];
        let app: Id = msg_send![workspace, frontmostApplication];
        if app.is_null() {
            return Err("No focused element or frontmost application.".into());
        }
        Ok(FocusSnapshot {
            pid: msg_send![app, processIdentifier],
            bundle_id: bundle_id(app),
        })
    })
}

pub(crate) fn activate_pid(pid: i32) -> Result<(), String> {
    autoreleasepool(|| unsafe {
        let target = running_application(pid);
        if target.is_null() {
            return Err(format!("No running application for PID {pid}"));
        }

        // NSApplicationActivateIgnoringOtherApps from NSRunningApplication.h.
        let activated: bool = msg_send![target, activateWithOptions: 2u64];
        if !activated {
            return Err(format!("macOS refused to activate application PID {pid}."));
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::FocusSnapshot;

    #[test]
    fn checks_pid_and_original_bundle_when_known() {
        let snapshot = |pid, bundle_id: Option<&str>| FocusSnapshot {
            pid,
            bundle_id: bundle_id.map(str::to_owned),
        };
        let original = snapshot(1, Some("original"));
        assert!(original.matches(&snapshot(1, Some("original"))));
        assert!(!original.matches(&snapshot(2, Some("original"))));
        assert!(!original.matches(&snapshot(1, Some("reused-pid"))));
        assert!(!original.matches(&snapshot(1, None)));
        assert!(snapshot(1, None).matches(&original));
    }
}
