//! Accessibility trust gates AX focus queries and synthetic paste.

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> bool;
}

pub(crate) fn is_trusted() -> bool {
    unsafe { AXIsProcessTrusted() }
}
