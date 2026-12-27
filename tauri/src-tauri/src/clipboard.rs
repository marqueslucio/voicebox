//! Writes completed dictation to the macOS clipboard.

use objc::{class, msg_send, sel, sel_impl};
use objc::{rc::autoreleasepool, runtime::Object};

type Id = *mut Object;

/// Build an autoreleased `NSString` from a Rust `&str` without scanning for
/// interior nulls (which is what `initWithUTF8String:` would require).
unsafe fn ns_string(s: &str) -> Id {
    // NSUTF8StringEncoding = 4.
    let obj: Id = msg_send![class!(NSString), alloc];
    let obj: Id = msg_send![
        obj,
        initWithBytes: s.as_ptr()
        length: s.len()
        encoding: 4u64
    ];
    let _: () = msg_send![obj, autorelease];
    obj
}

unsafe fn general_pasteboard() -> Result<Id, String> {
    let pb: Id = msg_send![class!(NSPasteboard), generalPasteboard];
    if pb.is_null() {
        return Err("NSPasteboard generalPasteboard returned nil".into());
    }
    Ok(pb)
}

pub fn write_text(text: &str) -> Result<i64, String> {
    autoreleasepool(|| unsafe {
        let pb = general_pasteboard()?;
        let _new_count: i64 = msg_send![pb, clearContents];

        let ns_text = ns_string(text);
        // `public.utf8-plain-text` is the raw UTI behind `NSPasteboardTypeString`
        // and works for every text-aware paste target we care about.
        let ns_type = ns_string("public.utf8-plain-text");
        let ok: bool = msg_send![pb, setString: ns_text forType: ns_type];
        if !ok {
            return Err("NSPasteboard setString:forType: returned NO".into());
        }

        let after: i64 = msg_send![pb, changeCount];
        Ok(after)
    })
}

pub fn change_count() -> Result<i64, String> {
    autoreleasepool(|| unsafe {
        let pb = general_pasteboard()?;
        let count: i64 = msg_send![pb, changeCount];
        Ok(count)
    })
}
