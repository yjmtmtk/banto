//! Writes the HTML. Raw HTML comes out as text, links and images keep only harmless addresses, and every line break is
//! `<br>`, as people who do not know Markdown expect.

use crate::blocks::{next_cell, parse, Align, Block, Document, Kind};
use crate::chars::*;
use crate::inline::{Emphasis, Inline, Token};

/// What references may add to a text, and empty cells to its tables, if the text itself is not longer.
const ROOM: usize = 100_000;

pub fn to_html(text: Vec<u16>) -> Vec<u16> {
    write::<false>(text)
}

/// With `STANDARD`, as the examples of the specifications have it. The tests compare with them.
pub fn write<const STANDARD: bool>(mut text: Vec<u16>) -> Vec<u16> {
    repair(&mut text);
    let room = text.len().max(ROOM);
    let out = Vec::with_capacity(text.len() * 2 + 64);
    let document = parse(text);
    let mut writer = Writer::<STANDARD> { document, inline: Inline::default(), out, pending: Vec::new(), links: room, cells: room };
    writer.kids(0, false);
    writer.out
}

/// Replaces what is no character: 0, which the reader takes for the end, and halves of a pair. A `\r` alone ends a line.
fn repair(text: &mut [u16]) {
    let mut i = 0;
    while i < text.len() {
        // Eight at once are looked at together, since there is hardly ever anything to do.
        let rare = |c: u16| (c == 0) | (c == 13) | (c & 0xf800 == 0xd800);
        while text.len() - i >= 8 && !text[i..i + 8].iter().fold(false, |any, &c| any | rare(c)) {
            i += 8;
        }
        let Some(&c) = text.get(i) else { break };
        if c == 0 || (c == 13 && at(text, i + 1) != LF) {
            text[i] = if c == 0 { REPLACEMENT } else { LF };
        } else if c & 0xf800 == 0xd800 {
            let paired = if is_high(c) { is_low(at(text, i + 1)) } else { i > 0 && is_high(text[i - 1]) };
            if !paired {
                text[i] = REPLACEMENT;
            }
        }
        i += 1;
    }
}

struct Writer<const STANDARD: bool> {
    document: Document,
    inline: Inline,
    out: Vec<u16>,
    /// Text not written yet. It comes in pieces, cut wherever a character might have meant something, and an address may
    /// lie across them. Also what an address is put together in.
    pending: Vec<u16>,
    /// What references may still add, and how many empty cells tables may still get.
    links: usize,
    cells: usize,
}

#[inline(always)]
fn put(out: &mut Vec<u16>, words: &str) {
    out.extend(words.bytes().map(u16::from));
}

fn put_number(out: &mut Vec<u16>, number: usize) {
    if number > 9 {
        put_number(out, number / 10);
    }
    out.push(b'0' as u16 + (number % 10) as u16);
}

/// Writes what a run opens or closes, with the names for `em`, `strong` and `del`.
fn put_chain(out: &mut Vec<u16>, chain: &[(Option<Emphasis>, usize)], mut entry: usize, [em, strong, del]: [&str; 3]) {
    while let (Some(emphasis), next) = chain[entry] {
        put(out, match emphasis {
            Emphasis::Em => em,
            Emphasis::Strong => strong,
            Emphasis::Del => del,
        });
        entry = next;
    }
}

/// Writes text, also inside an attribute.
fn escape<const STANDARD: bool>(text: &[u16], out: &mut Vec<u16>) {
    const ESCAPED: Set = Set::of("&<>\"'");
    let mut last = 0;
    loop {
        let i = ESCAPED.next(text, last);
        out.extend_from_slice(&text[last..i]);
        if i == text.len() {
            return;
        }
        put(out, match text[i] as u8 {
            b'&' => "&amp;",
            b'<' => "&lt;",
            b'>' => "&gt;",
            b'"' => "&quot;",
            _ if STANDARD => "'",
            _ => "&#39;",
        });
        last = i + 1;
    }
}

/// Whether an address is relative or has one of the harmless schemes. Browsers skip spaces and control characters in it
/// (`java\tscript:`), so this does too.
fn is_safe(url: &[u16]) -> bool {
    let mut scheme = [0u8; 8];
    let mut length = 0;
    for &c in url.iter().filter(|&&c| c > 32 && !(0x7f..=0x9f).contains(&c)) {
        match c {
            0x3a => return length == 0 || (length <= 8 && matches!(&scheme[..length], b"http" | b"https" | b"mailto" | b"tel")),
            _ if is_letter(c) || (length > 0 && (is_digit(c) || matches!(c, 0x2b | 0x2d | 0x2e))) => {
                if length < 8 {
                    scheme[length] = if is_letter(c) { c as u8 | 32 } else { c as u8 };
                }
                length += 1;
            }
            _ => return true,
        }
    }
    true
}

/// Writes an address into an attribute. What is encoded already stays as it is.
fn write_address<const STANDARD: bool>(url: &[u16], out: &mut Vec<u16>) {
    const KEPT: Set = Set::of("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789;,/?:@=+$-_.!~*()#%");
    let mut i = 0;
    while i < url.len() {
        let c = url[i];
        i += 1;
        if KEPT.has(c) {
            out.push(c);
        } else if c == b'&' as u16 || c == b'\'' as u16 {
            escape::<STANDARD>(&[c], out);
        } else {
            let code = code_at(url, i - 1);
            i += (code > 0xffff) as usize;
            for byte in char::from_u32(code).unwrap_or(char::REPLACEMENT_CHARACTER).encode_utf8(&mut [0; 4]).bytes() {
                let digit = |n: u8| b"0123456789ABCDEF"[n as usize] as u16;
                out.extend([b'%' as u16, digit(byte >> 4), digit(byte & 15)]);
            }
        }
    }
}

fn write_title<const STANDARD: bool>(text: &[u16], title: Span, out: &mut Vec<u16>) {
    if title.1 > title.0 {
        let mut resolved = Vec::new();
        resolve(text, title, &mut resolved);
        put(out, " title=\"");
        escape::<STANDARD>(&resolved, out);
        put(out, "\"");
    }
}

/// Writes text with a link for each address in it that has no marks around it.
fn write_linked(text: &[u16], out: &mut Vec<u16>) {
    let mut last = 0;
    let mut i = 0;
    while let Some(found) = find(text, i, "http") {
        let within = found > last && is_alphanumeric(text[found - 1]);
        let secure = at(text, found + 4) == b's' as u16;
        let host = found + if secure { 8 } else { 7 };
        if within || !starts_with(text, host - 3, "://") || !is_alphanumeric(at(text, host)) {
            i = found + 4;
            continue;
        }
        let end = bare_end(text, host);
        escape::<false>(&text[last..found], out);
        put(out, "<a href=\"");
        write_address::<false>(&text[found..end], out);
        put(out, "\">");
        escape::<false>(&text[found..end], out);
        put(out, "</a>");
        last = end;
        i = end;
    }
    escape::<false>(&text[last..], out);
}

/// Where such an address ends: before anything but printable ASCII, so Japanese text right after it stays text, before a
/// bracket that was opened outside it, and before what ends a sentence.
fn bare_end(text: &[u16], host: usize) -> usize {
    const NEVER: Set = Set::of("\"'<>`\\^{}|");
    const NOT_LAST: Set = Set::of(".,:;!?*_~([");
    let (mut round, mut square) = (0, 0);
    let mut end = host;
    while (33..127).contains(&at(text, end)) && !NEVER.has(text[end]) {
        match text[end] as u8 {
            b'(' => round += 1,
            b'[' => square += 1,
            b')' if round == 0 => break,
            b']' if square == 0 => break,
            b')' => round -= 1,
            b']' => square -= 1,
            _ => {}
        }
        end += 1;
    }
    while NOT_LAST.has(text[end - 1]) {
        end -= 1;
    }
    end
}

impl<const STANDARD: bool> Writer<STANDARD> {
    fn put(&mut self, words: &str) {
        put(&mut self.out, words);
    }

    fn line(&mut self) {
        if STANDARD && self.out.last().is_some_and(|&c| c != LF) {
            self.out.push(LF);
        }
    }

    // ---------- blocks ----------

    fn kids(&mut self, of: usize, tight: bool) {
        let mut kid = self.document.blocks[of].first_kid;
        while kid != 0 {
            self.block(kid, tight);
            kid = self.document.blocks[kid].next;
        }
    }

    fn block(&mut self, i: usize, tight: bool) {
        let Block { kind, text, size, mark, info, loose, .. } = self.document.blocks[i];
        match kind {
            Kind::Document | Kind::Item | Kind::Definitions => {}
            Kind::Paragraph if tight => {
                self.check(i);
                self.inline(text);
            }
            Kind::Paragraph => {
                self.line();
                self.put("<p>");
                self.check(i);
                self.inline(text);
                self.put("</p>\n");
            }
            Kind::Heading => {
                self.line();
                let level = [b'0' + size as u8];
                let level = std::str::from_utf8(&level).unwrap();
                self.put("<h");
                self.put(level);
                self.put(">");
                self.inline(text);
                self.put("</h");
                self.put(level);
                self.put(">\n");
            }
            Kind::Rule => {
                self.line();
                self.put(if STANDARD { "<hr />\n" } else { "<hr>\n" });
            }
            Kind::Quote => {
                self.line();
                self.put("<blockquote>\n");
                self.kids(i, false);
                self.put("</blockquote>\n");
            }
            Kind::List => self.list(i, mark, size, loose),
            Kind::Fenced | Kind::Indented => {
                self.line();
                self.put("<pre><code");
                let mut language = Vec::new();
                resolve(&self.document.text, info, &mut language);
                let end = language.iter().position(|&c| is_space(c)).unwrap_or(language.len());
                if end > 0 {
                    self.put(" class=\"language-");
                    escape::<STANDARD>(&language[..end], &mut self.out);
                    self.put("\"");
                }
                self.put(">");
                self.lines(i);
                self.put("</code></pre>\n");
            }
            Kind::Html => {
                self.line();
                self.lines(i);
            }
            Kind::Table => {
                self.line();
                self.table(text, info);
            }
        }
    }

    /// Writes the text of a block as it is, with the end of its last line.
    fn lines(&mut self, i: usize) {
        let block = &self.document.blocks[i];
        let text = &self.document.text[block.text.0..block.text.1];
        if STANDARD && block.kind == Kind::Html {
            self.out.extend_from_slice(text);
        } else {
            escape::<STANDARD>(text, &mut self.out);
        }
        if block.begun() {
            self.out.push(LF);
        }
    }

    fn list(&mut self, i: usize, mark: u16, first: usize, loose: bool) {
        let numbered = mark == b'.' as u16 || mark == b')' as u16;
        self.line();
        self.put(if numbered { "<ol" } else { "<ul" });
        if first != 1 {
            self.put(" start=\"");
            put_number(&mut self.out, first);
            self.put("\"");
        }
        self.put(">\n");
        let mut item = self.document.blocks[i].first_kid;
        while item != 0 {
            self.put("<li>");
            self.kids(item, !loose);
            self.put("</li>\n");
            item = self.document.blocks[item].next;
        }
        self.put(if numbered { "</ol>\n" } else { "</ul>\n" });
    }

    /// Writes the box to check at the start of an item, if this is a paragraph with one before it.
    fn check(&mut self, paragraph: usize) {
        if let Some(checked) = self.document.blocks[paragraph].checked {
            self.put("<input ");
            self.put(match (STANDARD, checked) {
                (true, true) => "checked=\"\" disabled=\"\" type=\"checkbox\"> ",
                (true, false) => "disabled=\"\" type=\"checkbox\"> ",
                (false, true) => "type=\"checkbox\" disabled checked> ",
                (false, false) => "type=\"checkbox\" disabled> ",
            });
        }
    }

    fn table(&mut self, (mut from, to): Span, columns: Span) {
        self.put("<table>\n<thead>\n");
        let mut head = true;
        while from <= to {
            let end = self.document.text[from..to].iter().position(|&c| c == LF).map_or(to, |length| from + length);
            self.row((from, end), columns, head);
            if head {
                self.put("</thead>\n");
                if end < to {
                    self.put("<tbody>");
                    self.line();
                }
            } else if end == to {
                self.put("</tbody>");
                self.line();
            }
            head = false;
            from = end + 1;
        }
        self.put("</table>\n");
    }

    fn row(&mut self, row: Span, columns: Span, head: bool) {
        self.put("<tr>\n");
        // Where the cells are read, since the text may grow while they are written.
        let (mut from, to) = crate::blocks::row(&self.document.text, row);
        for column in columns.0..columns.1 {
            let cell = next_cell(&self.document.text, (from, to));
            if cell.is_none() {
                // One short row after another would fill up a table without end.
                if self.cells == 0 {
                    break;
                }
                self.cells -= 1;
            }
            self.put(if head { "<th" } else { "<td" });
            self.put(match self.document.aligns[column] {
                Align::None => ">",
                Align::Left => " align=\"left\">",
                Align::Center => " align=\"center\">",
                Align::Right => " align=\"right\">",
            });
            if let Some((cell, escaped, next)) = cell {
                from = next;
                let cell = if escaped { self.without_backslashes(cell) } else { cell };
                self.inline(cell);
            }
            self.put(if head { "</th>\n" } else { "</td>\n" });
        }
        self.put("</tr>\n");
    }

    /// Copies a cell behind the text, with `|` for every `\|`.
    fn without_backslashes(&mut self, (from, to): Span) -> Span {
        let text = &mut self.document.text;
        let start = text.len();
        for i in from..to {
            if !(text[i] == b'\\' as u16 && i + 1 < to && text[i + 1] == b'|' as u16) {
                text.push(text[i]);
            }
        }
        (start, text.len())
    }

    // ---------- within a line ----------

    fn inline(&mut self, (from, to): Span) {
        // Where a reference points to may stand behind this text.
        let all = &self.document.text;
        let text = &all[..to];
        self.inline.read(text, from, &self.document.targets, &mut self.links);
        let Inline { tokens, runs, chain, bare, .. } = &self.inline;
        let out = &mut self.out;
        let pending = &mut self.pending;
        pending.clear();
        let bare = *bare && !STANDARD;
        // Where the link ends that is being written, and whether its address is harmless, so that it is one.
        let mut link = None;
        let mut linked = false;
        let mut i = 0;
        while i < tokens.len() {
            let token = &tokens[i];
            i += 1;
            // Addresses are only looked for outside of links, in all of the text up to the next thing that is none.
            let collects = bare && link.is_none();
            match *token {
                Token::Text((from, to)) if collects => {
                    pending.extend_from_slice(&text[from..to]);
                    continue;
                }
                Token::Characters(codes) => {
                    let start = pending.len();
                    codes.iter().filter(|&&code| code != 0).for_each(|&code| push_code(pending, code));
                    if !collects {
                        escape::<STANDARD>(&pending[start..], out);
                        pending.truncate(start);
                    }
                    continue;
                }
                Token::Run(run) if collects && runs[run].closed == 0 && runs[run].opened == 0 => {
                    pending.resize(pending.len() + runs[run].left, runs[run].mark);
                    continue;
                }
                _ => {}
            }
            if !pending.is_empty() {
                write_linked(pending, out);
                pending.clear();
            }
            match *token {
                Token::Text((from, to)) => escape::<STANDARD>(&text[from..to], out),
                Token::Characters(_) => {}
                Token::Run(run) => {
                    let run = &runs[run];
                    put_chain(out, chain, run.closed, ["</em>", "</strong>", "</del>"]);
                    if run.left > 0 && collects && run.opened == 0 {
                        pending.resize(run.left, run.mark);
                        continue;
                    }
                    out.resize(out.len() + run.left, run.mark);
                    put_chain(out, chain, run.opened, ["<em>", "<strong>", "<del>"]);
                }
                Token::Code((mut from, to)) => {
                    put(out, "<code>");
                    while let Some(length) = text[from..to].iter().position(|&c| c == LF) {
                        escape::<STANDARD>(&text[from..from + length], out);
                        out.push(32);
                        from += length + 1;
                    }
                    escape::<STANDARD>(&text[from..to], out);
                    put(out, "</code>");
                }
                Token::Html((from, to)) if STANDARD => out.extend_from_slice(&text[from..to]),
                Token::Html((from, to)) => escape::<STANDARD>(&text[from..to], out),
                Token::Break { hard: true } if STANDARD => put(out, "<br />\n"),
                Token::Break { hard: false } if STANDARD => out.push(LF),
                Token::Break { .. } => put(out, "<br>"),
                Token::Address { url: (from, to), mail } => {
                    let url = &text[from..to];
                    // Within a link a browser would end the outer one here.
                    let written = !linked && (STANDARD || mail || is_safe(url));
                    if written {
                        put(out, if mail { "<a href=\"mailto:" } else { "<a href=\"" });
                        write_address::<STANDARD>(url, out);
                        put(out, "\">");
                    }
                    escape::<STANDARD>(url, out);
                    if written {
                        put(out, "</a>");
                    }
                }
                Token::Link { target, end } => {
                    resolve(all, target.url, pending);
                    linked = STANDARD || is_safe(pending);
                    link = Some(end);
                    if linked {
                        put(out, "<a href=\"");
                        write_address::<STANDARD>(pending, out);
                        put(out, "\"");
                        write_title::<STANDARD>(all, target.title, out);
                        put(out, ">");
                    }
                    pending.clear();
                }
                Token::End => {
                    if linked {
                        put(out, "</a>");
                    }
                    link = None;
                    linked = false;
                }
                Token::Image { target, end } => {
                    resolve(all, target.url, pending);
                    let safe = STANDARD || is_safe(pending);
                    if safe {
                        put(out, "<img src=\"");
                        write_address::<STANDARD>(pending, out);
                        put(out, "\" alt=\"");
                    }
                    pending.clear();
                    // What it says to those who do not see it: the words, without anything around them.
                    for token in &tokens[i..end] {
                        match *token {
                            Token::Text((from, to)) | Token::Html((from, to)) | Token::Address { url: (from, to), .. } => escape::<STANDARD>(&text[from..to], out),
                            Token::Code((from, to)) => {
                                let start = out.len();
                                escape::<STANDARD>(&text[from..to], out);
                                out[start..].iter_mut().filter(|c| **c == LF).for_each(|c| *c = 32);
                            }
                            Token::Characters(codes) => {
                                codes.iter().filter(|&&code| code != 0).for_each(|&code| push_code(pending, code));
                                escape::<STANDARD>(pending, out);
                                pending.clear();
                            }
                            Token::Break { .. } => out.push(32),
                            Token::Run(run) => out.resize(out.len() + runs[run].left, runs[run].mark),
                            Token::Link { .. } | Token::Image { .. } | Token::End => {}
                        }
                    }
                    if safe {
                        put(out, "\"");
                        write_title::<STANDARD>(all, target.title, out);
                        put(out, if STANDARD { " />" } else { " loading=\"lazy\">" });
                    }
                    i = end + 1;
                }
            }
        }
        if !pending.is_empty() {
            write_linked(pending, out);
        }
    }
}
