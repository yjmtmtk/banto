//! Raw HTML. It comes out as text, but Markdown has no meaning within it, so where it begins and ends has to be known.

use crate::chars::*;
use std::collections::BTreeSet;

/// Where the block of raw HTML that begins at a line ends.
#[derive(Clone, Copy, PartialEq)]
pub enum Until {
    BlankLine,
    /// `</pre>`, `</script>`, `</style>` or `</textarea>`
    Element,
    Comment,
    Instruction,
    Declaration,
    Data,
}

const VERBATIM: [&str; 4] = ["pre", "script", "style", "textarea"];

/// In the order of the alphabet.
#[rustfmt::skip]
const BLOCKS: [&str; 62] = [
    "address", "article", "aside", "base", "basefont", "blockquote", "body", "caption", "center", "col", "colgroup", "dd",
    "details", "dialog", "dir", "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "form", "frame",
    "frameset", "h1", "h2", "h3", "h4", "h5", "h6", "head", "header", "hr", "html", "iframe", "legend", "li", "link",
    "main", "menu", "menuitem", "nav", "noframes", "ol", "optgroup", "option", "p", "param", "search", "section",
    "summary", "table", "tbody", "td", "tfoot", "th", "thead", "title", "tr", "track", "ul",
];

/// How the raw HTML at `from`, which is a `<`, ends when it begins a block.
pub fn block(line: &[u16], from: usize) -> Option<Until> {
    let ends = |i: usize| i >= line.len() || is_blank(line[i]) || line[i] == b'>' as u16;
    match at(line, from + 1) {
        0x3f => return Some(Until::Instruction),
        0x21 if starts_with(line, from + 2, "--") => return Some(Until::Comment),
        0x21 if starts_with(line, from + 2, "[CDATA[") => return Some(Until::Data),
        0x21 if is_letter(at(line, from + 2)) => return Some(Until::Declaration),
        _ => {}
    }
    let closing = at(line, from + 1) == b'/' as u16;
    let start = from + 1 + closing as usize;
    let mut name = [0; 10];
    let mut length = 0;
    while length < 10 && is_alphanumeric(at(line, start + length)) {
        name[length] = at(line, start + length) as u8 | 32;
        length += 1;
    }
    let name = std::str::from_utf8(&name[..length]).ok()?;
    let end = start + length;
    if !closing && VERBATIM.contains(&name) && ends(end) {
        return Some(Until::Element);
    }
    (BLOCKS.binary_search(&name).is_ok() && (ends(end) || starts_with(line, end, "/>"))).then_some(Until::BlankLine)
}

/// Whether a block that ends so ends in this line.
pub fn ends_in(line: &[u16], until: Until) -> bool {
    match until {
        Until::BlankLine => false,
        Until::Comment => find(line, 0, "-->").is_some(),
        Until::Instruction => find(line, 0, "?>").is_some(),
        Until::Declaration => find(line, 0, ">").is_some(),
        Until::Data => find(line, 0, "]]>").is_some(),
        Until::Element => (0..line.len()).any(|i| {
            starts_with(line, i, "</")
                && VERBATIM.iter().any(|word| starts_with_any_case(line, i + 2, word) && at(line, i + 2 + word.len()) == b'>' as u16)
        }),
    }
}

fn name_end(text: &[u16], from: usize) -> Option<usize> {
    if !is_letter(at(text, from)) {
        return None;
    }
    let mut i = from + 1;
    while is_alphanumeric(at(text, i)) || at(text, i) == b'-' as u16 {
        i += 1;
    }
    Some(i)
}

/// Where the attribute at `from` ends, the spaces before it included.
fn attribute(text: &[u16], from: usize) -> Option<usize> {
    const FIRST: Set = Set::of("_:");
    const FURTHER: Set = Set::of("_:.-");
    const NEVER: Set = Set::of("\"'=<>`");
    let mut i = past_spaces(text, from);
    if i == from || !(is_letter(at(text, i)) || FIRST.has(at(text, i))) {
        return None;
    }
    while is_alphanumeric(at(text, i)) || FURTHER.has(at(text, i)) {
        i += 1;
    }
    let sign = past_spaces(text, i);
    if at(text, sign) != b'=' as u16 {
        return Some(i);
    }
    let value = past_spaces(text, sign + 1);
    let quote = at(text, value);
    if quote == b'"' as u16 || quote == b'\'' as u16 {
        return text[value + 1..].iter().position(|&c| c == quote).map(|length| value + length + 2);
    }
    i = value;
    while at(text, i) > 32 && !NEVER.has(at(text, i)) {
        i += 1;
    }
    (i > value).then_some(i)
}

/// Where the tag at `from`, which is a `<`, ends. `failed` remembers the places from which no attributes lead to an end,
/// so that a long row of them is not read again for each `<` in it.
pub fn tag(text: &[u16], from: usize, failed: &mut BTreeSet<usize>) -> Option<usize> {
    if at(text, from + 1) == b'/' as u16 {
        let end = past_spaces(text, name_end(text, from + 2)?);
        return (at(text, end) == b'>' as u16).then_some(end + 1);
    }
    let mut i = name_end(text, from + 1)?;
    let mut seen = Vec::new();
    while !failed.contains(&i) {
        let end = past_spaces(text, i);
        if at(text, end) == b'>' as u16 {
            return Some(end + 1);
        }
        if starts_with(text, end, "/>") {
            return Some(end + 2);
        }
        seen.push(i);
        let Some(next) = attribute(text, i) else { break };
        i = next;
    }
    failed.extend(seen);
    None
}
