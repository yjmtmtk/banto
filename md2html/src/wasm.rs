//! The WebAssembly interface (no imports; the glue is src/markdown.ts). Text goes in and out as UTF-16, as JavaScript
//! holds it: converting it to UTF-8 and back took nearly as long as rendering.
//!
//! The host asks for room with `room(length)`, writes the text there, calls `render()`, and reads `written()`
//! characters from the address it returns. Both are only good until the next call of `room`.

use std::cell::UnsafeCell;

struct Texts(UnsafeCell<(Vec<u16>, Vec<u16>)>);

// SAFETY: a WebAssembly instance has one thread, and no call begins while another runs.
unsafe impl Sync for Texts {}

/// The text that came in, and what it became.
static TEXTS: Texts = Texts(UnsafeCell::new((Vec::new(), Vec::new())));

#[no_mangle]
pub extern "C" fn room(length: usize) -> *mut u16 {
    let texts = unsafe { &mut *TEXTS.0.get() };
    texts.1 = Vec::new();
    texts.0 = vec![0; length];
    texts.0.as_mut_ptr()
}

#[no_mangle]
pub extern "C" fn render() -> *const u16 {
    let texts = unsafe { &mut *TEXTS.0.get() };
    texts.1 = crate::write::to_html(std::mem::take(&mut texts.0));
    texts.1.as_ptr()
}

#[no_mangle]
pub extern "C" fn written() -> usize {
    unsafe { &*TEXTS.0.get() }.1.len()
}
