//! What a character counts as. Text is UTF-16, as JavaScript holds it, so nothing has to be converted on the way in or out.

use crate::tables::{ENTITIES, ENTITY_STARTS, PUNCTUATION};

/// A part of the text: from where, to where.
pub type Span = (usize, usize);

pub const LF: u16 = 10;
pub const REPLACEMENT: u16 = 0xfffd;

/// A set of ASCII characters. For each value of the lower four bits, which values of the three bits above are in it.
#[derive(Clone, Copy)]
pub struct Set([u8; 16]);

impl Set {
    pub const fn of(chars: &str) -> Set {
        let bytes = chars.as_bytes();
        let mut rows = [0; 16];
        let mut i = 0;
        while i < bytes.len() {
            rows[(bytes[i] & 15) as usize] |= 1 << (bytes[i] >> 4);
            i += 1;
        }
        Set(rows)
    }

    #[inline(always)]
    pub fn has(self, c: u16) -> bool {
        c < 128 && self.0[(c & 15) as usize] >> (c >> 4) & 1 != 0
    }

    /// Where the next character of the set stands, the end of the text without one. Most text has long parts without any,
    /// so this looks at 16 characters at once.
    #[inline(always)]
    pub fn next(self, text: &[u16], mut from: usize) -> usize {
        #[cfg(target_feature = "simd128")]
        while from + 16 <= text.len() {
            use std::arch::wasm32::*;
            // SAFETY: the 16 characters from `from` on are within the text.
            let (first, second) = unsafe {
                let at = text.as_ptr().add(from);
                (v128_load(at.cast()), v128_load(at.add(8).cast()))
            };
            // What is beyond ASCII becomes 0 or 255, and neither is in a set.
            let bytes = u8x16_narrow_i16x8(first, second);
            // SAFETY: the rows are 16 bytes.
            let rows = u8x16_swizzle(unsafe { v128_load(self.0.as_ptr().cast()) }, v128_and(bytes, u8x16_splat(15)));
            let bits = u8x16_swizzle(u8x16(1, 2, 4, 8, 16, 32, 64, 128, 0, 0, 0, 0, 0, 0, 0, 0), u8x16_shr(bytes, 4));
            let found = u8x16_bitmask(u8x16_ne(v128_and(rows, bits), u8x16_splat(0)));
            if found != 0 {
                return from + found.trailing_zeros() as usize;
            }
            from += 16;
        }
        while from < text.len() && !self.has(text[from]) {
            from += 1;
        }
        from
    }
}

const PUNCTUATION_MARKS: Set = Set::of("!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~");

/// The end of a line.
pub const END: Set = Set::of("\n");

pub fn is_mark(c: u16) -> bool {
    PUNCTUATION_MARKS.has(c)
}

#[inline(always)]
pub fn is_blank(c: u16) -> bool {
    c == 32 || c == 9
}

/// A space, a tab or the end of a line.
pub fn is_space(c: u16) -> bool {
    is_blank(c) || c == LF
}

pub fn is_letter(c: u16) -> bool {
    matches!(c | 32, 0x61..=0x7a)
}

pub fn is_digit(c: u16) -> bool {
    matches!(c, 0x30..=0x39)
}

pub fn is_alphanumeric(c: u16) -> bool {
    is_letter(c) || is_digit(c)
}

/// The character at `at`, 0 behind the end. No text has a 0 in it (see `blocks::parse`).
#[inline(always)]
pub fn at(text: &[u16], at: usize) -> u16 {
    text.get(at).copied().unwrap_or(0)
}

pub fn starts_with(text: &[u16], at: usize, word: &str) -> bool {
    word.bytes().enumerate().all(|(i, b)| self::at(text, at + i) == b as u16)
}

/// The same, with `word` in small letters and the text in any.
pub fn starts_with_any_case(text: &[u16], at: usize, word: &str) -> bool {
    word.bytes().enumerate().all(|(i, b)| {
        let c = self::at(text, at + i);
        (if is_letter(c) { c | 32 } else { c }) == b as u16
    })
}

/// Where `word` stands next.
pub fn find(text: &[u16], from: usize, word: &str) -> Option<usize> {
    let first = word.as_bytes()[0] as u16;
    (from..text.len()).find(|&i| text[i] == first && starts_with(text, i, word))
}

/// The first place from `from` on that is not a space or tab.
pub fn past_blanks(text: &[u16], mut from: usize) -> usize {
    while is_blank(at(text, from)) {
        from += 1;
    }
    from
}

pub fn past_spaces(text: &[u16], mut from: usize) -> usize {
    while is_space(at(text, from)) {
        from += 1;
    }
    from
}

/// The same part without spaces and tabs around it.
pub fn trimmed(text: &[u16], (mut from, mut to): Span) -> Span {
    while from < to && is_blank(text[from]) {
        from += 1;
    }
    while from < to && is_blank(text[to - 1]) {
        to -= 1;
    }
    (from, to)
}

pub fn is_high(c: u16) -> bool {
    c & 0xfc00 == 0xd800
}

pub fn is_low(c: u16) -> bool {
    c & 0xfc00 == 0xdc00
}

pub fn joined(high: u16, low: u16) -> u32 {
    0x10000 + (((high & 0x3ff) as u32) << 10) + (low & 0x3ff) as u32
}

pub fn push_code(out: &mut Vec<u16>, code: u32) {
    if code < 0x10000 {
        out.push(code as u16);
    } else {
        out.push(0xd800 + ((code - 0x10000) >> 10) as u16);
        out.push(0xdc00 + (code & 0x3ff) as u16);
    }
}

/// The character at `from`, 0 behind the end.
pub fn code_at(text: &[u16], from: usize) -> u32 {
    let c = at(text, from);
    if is_high(c) && is_low(at(text, from + 1)) {
        joined(c, text[from + 1])
    } else {
        c as u32
    }
}

/// The character that ends at `to`, 0 before the start.
pub fn code_before(text: &[u16], to: usize) -> u32 {
    if to == 0 {
        return 0;
    }
    let c = text[to - 1];
    if is_low(c) && to > 1 && is_high(text[to - 2]) {
        joined(text[to - 2], c)
    } else {
        c as u32
    }
}

// ---------- what stands beside `*`, `_` and `~~` ----------

/// "CJK characters" of the amendment, for Unicode 18.
#[rustfmt::skip]
static CJK: [(u32, u32); 64] = [
    (0x1100, 0x11ff), (0x20a9, 0x20a9), (0x2329, 0x232a), (0x2630, 0x2637), (0x268a, 0x268f), (0x2e80, 0x2e99),
    (0x2e9b, 0x2ef3), (0x2f00, 0x2fd5), (0x2ff0, 0x303e), (0x3041, 0x3096), (0x3099, 0x30ff), (0x3105, 0x312f),
    (0x3131, 0x318e), (0x3190, 0x31e5), (0x31ef, 0x321e), (0x3220, 0x3247), (0x3250, 0xa48c), (0xa490, 0xa4c6),
    (0xa960, 0xa97c), (0xac00, 0xd7a3), (0xd7b0, 0xd7c6), (0xd7cb, 0xd7fb), (0xf900, 0xfaff), (0xfe10, 0xfe19),
    (0xfe30, 0xfe52), (0xfe54, 0xfe66), (0xfe68, 0xfe6b), (0xff01, 0xffbe), (0xffc2, 0xffc7), (0xffca, 0xffcf),
    (0xffd2, 0xffd7), (0xffda, 0xffdc), (0xffe0, 0xffe6), (0xffe8, 0xffee), (0x16fe0, 0x16fe4), (0x16ff0, 0x16ff6),
    (0x17000, 0x18cda), (0x18cff, 0x18d20), (0x18d80, 0x18df2), (0x18e00, 0x19191), (0x191a0, 0x191d2),
    (0x1aff0, 0x1aff3), (0x1aff5, 0x1affb), (0x1affd, 0x1affe), (0x1b000, 0x1b128), (0x1b132, 0x1b132),
    (0x1b150, 0x1b152), (0x1b155, 0x1b155), (0x1b164, 0x1b168), (0x1b170, 0x1b2fb), (0x1d300, 0x1d356),
    (0x1d360, 0x1d376), (0x1f1ae, 0x1f1ae), (0x1f200, 0x1f200), (0x1f202, 0x1f202), (0x1f210, 0x1f219),
    (0x1f21b, 0x1f22e), (0x1f230, 0x1f231), (0x1f237, 0x1f237), (0x1f23b, 0x1f23b), (0x1f240, 0x1f248),
    (0x1f260, 0x1f265), (0x1f7da, 0x1f7da), (0x20000, 0x3fffd),
];

fn within(ranges: &[(u32, u32)], code: u32) -> bool {
    let after = ranges.partition_point(|&(first, _)| first <= code);
    after > 0 && code <= ranges[after - 1].1
}

#[derive(Clone, Copy, PartialEq)]
pub enum Side {
    Space,
    Punctuation,
    /// Punctuation of Chinese, Japanese or Korean.
    CjkPunctuation,
    Cjk,
    Other,
}

fn side(code: u32) -> Side {
    match code {
        0 | 9 | 10 | 12 | 13 | 32 | 0xa0 | 0x1680 | 0x2000..=0x200a | 0x202f | 0x205f | 0x3000 => Side::Space,
        0..=127 if is_mark(code as u16) => Side::Punctuation,
        0..=127 => Side::Other,
        // Most of what stands in Japanese text.
        0x3041..=0x3096 | 0x30a1..=0x30fa | 0x4e00..=0x9fff => Side::Cjk,
        _ => match (within(&PUNCTUATION, code), within(&CJK, code)) {
            (true, true) => Side::CjkPunctuation,
            (true, false) => Side::Punctuation,
            (false, true) => Side::Cjk,
            (false, false) => Side::Other,
        },
    }
}

pub fn side_after(text: &[u16], to: usize) -> Side {
    side(code_at(text, to))
}

/// `text` has to begin where the paragraph does: what stands before that does not count.
pub fn side_before(text: &[u16], from: usize) -> Side {
    let code = code_before(text, from);
    match code {
        // A selector says how to draw the character before it, so that one counts.
        0xfe00..=0xfe0e => match code_before(text, from - 1) {
            0x2018 | 0x2019 | 0x201c | 0x201d if code == 0xfe01 => Side::CjkPunctuation,
            drawn => side(drawn),
        },
        0xe0100..=0xe01ef => Side::Cjk,
        _ => side(code),
    }
}

// ---------- entities and backslashes ----------

/// What `&name;` stands for, without the marks around the name.
fn named(name: &[u16]) -> Option<&'static str> {
    let entry = |i: usize| {
        let entry = &ENTITIES[ENTITY_STARTS[i] as usize..ENTITY_STARTS[i + 1] as usize];
        entry[1..].split_at(entry.as_bytes()[0] as usize)
    };
    let (mut low, mut high) = (0, ENTITY_STARTS.len() - 1);
    while low < high {
        let middle = (low + high) / 2;
        let (found, characters) = entry(middle);
        match found.bytes().map(u16::from).cmp(name.iter().copied()) {
            std::cmp::Ordering::Equal => return Some(characters),
            std::cmp::Ordering::Less => low = middle + 1,
            std::cmp::Ordering::Greater => high = middle,
        }
    }
    None
}

/// The entity at `from`, which is a `&`: the one or two characters it stands for, and where it ends.
pub fn entity(text: &[u16], from: usize) -> Option<([u32; 2], usize)> {
    let numbered = at(text, from + 1) == b'#' as u16;
    let hex = numbered && at(text, from + 2) | 32 == b'x' as u16;
    let start = from + 1 + numbered as usize + hex as usize;
    let most = if hex { 6 } else if numbered { 7 } else { 32 };
    let mut end = start;
    let mut code = 0;
    while end - start <= most {
        let c = at(text, end);
        let digit = (c as u8 as char).to_digit(if hex { 16 } else { 10 });
        match digit {
            Some(digit) if numbered && c < 128 => code = code * if hex { 16 } else { 10 } + digit,
            _ if !numbered && is_alphanumeric(c) => {}
            _ => break,
        }
        end += 1;
    }
    if end == start || end - start > most || at(text, end) != b';' as u16 {
        return None;
    }
    if numbered {
        let valid = code != 0 && char::from_u32(code).is_some();
        return Some(([if valid { code } else { REPLACEMENT as u32 }, 0], end + 1));
    }
    let mut characters = named(&text[start..end])?.chars().map(u32::from);
    Some(([characters.next()?, characters.next().unwrap_or(0)], end + 1))
}

/// Writes a part of the text with its backslashes and entities resolved, as in addresses and titles.
pub fn resolve(text: &[u16], (from, to): Span, out: &mut Vec<u16>) {
    let text = &text[..to];
    let mut i = from;
    while i < to {
        let c = text[i];
        if c == b'\\' as u16 && is_mark(at(text, i + 1)) {
            out.push(text[i + 1]);
            i += 2;
        } else if let Some((codes, end)) = if c == b'&' as u16 { entity(text, i) } else { None } {
            codes.iter().filter(|&&code| code != 0).for_each(|&code| push_code(out, code));
            i = end;
        } else {
            out.push(c);
            i += 1;
        }
    }
}
