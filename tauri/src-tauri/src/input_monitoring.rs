//! Check Input Monitoring before opening the event tap. Only an explicit
//! user action calls request() and may trigger the macOS TCC prompt.

const LISTEN_EVENT: u32 = 1;
const GRANTED: u32 = 0;

#[link(name = "IOKit", kind = "framework")]
extern "C" {
    // The check returns a three-value enum; only the request returns Boolean.
    fn IOHIDCheckAccess(request_type: u32) -> u32;
    fn IOHIDRequestAccess(request_type: u32) -> bool;
}

pub(crate) fn is_trusted() -> bool {
    unsafe { IOHIDCheckAccess(LISTEN_EVENT) == GRANTED }
}

pub(crate) fn request() -> bool {
    unsafe { IOHIDRequestAccess(LISTEN_EVENT) }
}
