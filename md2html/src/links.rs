//! The parts of links: labels, addresses, titles, and the definitions they are looked up in.

use crate::chars::*;
use std::collections::BTreeMap;

/// Where something points to. Backslashes and entities are still in it.
#[derive(Clone, Copy)]
pub struct Target {
    pub url: Span,
    pub title: Span,
}

pub type Targets = BTreeMap<Vec<u16>, Target>;

/// Where the label that opens at `from` ends: at most 999 characters, not all of them spaces.
pub fn label_end(text: &[u16], from: usize) -> Option<usize> {
    let mut any = false;
    let mut i = from + 1;
    while i - from <= 1000 {
        let c = at(text, i);
        match c {
            0 | 0x5b => return None,
            0x5d => return any.then_some(i + 1),
            0x5c if i + 1 < text.len() => i += 1,
            _ => {}
        }
        any |= !is_space(c);
        i += 1;
    }
    None
}

/// What two labels are compared by.
pub fn folded(label: &[u16]) -> Vec<u16> {
    let mut out: Vec<u16> = Vec::with_capacity(label.len());
    let mut gap = false;
    for c in char::decode_utf16(label.iter().copied()) {
        let c = c.unwrap_or(char::REPLACEMENT_CHARACTER);
        if matches!(c, ' ' | '\t' | '\n') {
            gap = !out.is_empty();
            continue;
        }
        if gap {
            out.push(32);
            gap = false;
        }
        // Down and up again, since some letters have several small ones.
        for upper in c.to_lowercase().flat_map(char::to_uppercase) {
            push_code(&mut out, upper as u32);
        }
    }
    out
}

/// The address at `from`, and where it ends.
pub fn address(text: &[u16], from: usize) -> Option<(Span, usize)> {
    let mut i = from;
    if at(text, from) == b'<' as u16 {
        loop {
            i += 1;
            match at(text, i) {
                0 | LF | 0x3c => return None,
                0x3e => return Some(((from + 1, i), i + 1)),
                0x5c if is_mark(at(text, i + 1)) => i += 1,
                _ => {}
            }
        }
    }
    let mut open = 0;
    loop {
        match at(text, i) {
            0..=32 | 0x7f => break,
            0x5c if is_mark(at(text, i + 1)) => i += 1,
            // A limit, since each `(` might begin another address and all would be read to the end.
            0x28 if open == 32 => return None,
            0x28 => open += 1,
            0x29 if open == 0 => break,
            0x29 => open -= 1,
            _ => {}
        }
        i += 1;
    }
    (open == 0).then_some(((from, i), i))
}

/// The title at `from`, and where it ends.
pub fn title(text: &[u16], from: usize) -> Option<(Span, usize)> {
    let open = at(text, from);
    let close = match open {
        0x22 | 0x27 => open,
        0x28 => 0x29,
        _ => return None,
    };
    let mut i = from + 1;
    loop {
        match at(text, i) {
            0 => return None,
            c if c == close => return Some(((from + 1, i), i + 1)),
            0x5c if is_mark(at(text, i + 1)) => i += 1,
            0x28 if open == 0x28 => return None,
            _ => {}
        }
        i += 1;
    }
}

/// Where the next line begins, if nothing but spaces is left of this one.
fn line_end(text: &[u16], from: usize) -> Option<usize> {
    let i = past_blanks(text, from);
    match at(text, i) {
        0 => Some(i),
        LF => Some(i + 1),
        _ => None,
    }
}

/// Takes the definitions, `[label]: address "title"`, off the start of a paragraph and tells where the rest begins.
pub fn define(text: &[u16], (from, to): Span, targets: &mut Targets) -> usize {
    let text = &text[..to];
    let mut i = from;
    while at(text, i) == b'[' as u16 {
        let Some(label) = label_end(text, i).filter(|&end| at(text, end) == b':' as u16) else { break };
        let start = past_spaces(text, label + 1);
        let Some((url, end)) = address(text, start).filter(|&(_, end)| end > start) else { break };
        let after = past_spaces(text, end);
        let titled = if after > end { title(text, after) } else { None };
        let titled = titled.and_then(|(title, end)| Some((title, line_end(text, end)?)));
        let Some((title, next)) = titled.or_else(|| Some(((0, 0), line_end(text, end)?))) else { break };
        targets.entry(folded(&text[i + 1..label - 1])).or_insert(Target { url, title });
        i = next;
    }
    i
}
