//! Takes the text of a paragraph, heading or cell apart: emphasis, links, code and so on.

use crate::chars::*;
use crate::html;
use crate::links::{address, folded, label_end, title, Target, Targets};
use std::collections::BTreeSet;

pub enum Token {
    Text(Span),
    /// What an entity stands for: one character or two.
    Characters([u32; 2]),
    Code(Span),
    Html(Span),
    Break { hard: bool },
    /// `<https://example.com>`, or `<a@example.com>` with `mail`.
    Address { url: Span, mail: bool },
    /// Ends at the token `end`.
    Link { target: Target, end: usize },
    Image { target: Target, end: usize },
    End,
    /// Which of `Inline::runs`.
    Run(usize),
}

#[derive(Clone, Copy, PartialEq)]
pub enum Emphasis {
    Em,
    Strong,
    Del,
}

/// A run of `*`, `_` or `~~`.
pub struct Run {
    pub mark: u16,
    length: usize,
    /// How many of its characters stay text.
    pub left: usize,
    opens: bool,
    closes: bool,
    /// What it closes and opens, each the first of a chain through `Inline::chain`, in the order to write them.
    pub closed: usize,
    last_closed: usize,
    pub opened: usize,
}

struct Bracket {
    image: bool,
    /// Its place among the tokens, and in the text behind it.
    token: usize,
    from: usize,
    /// How many runs waited before it.
    waiting: usize,
    /// Whether another bracket opened within it. Then its text is no label.
    nested: bool,
}

/// What reading one text leaves behind. Its lists are used again for the next one.
#[derive(Default)]
pub struct Inline {
    pub tokens: Vec<Token>,
    pub runs: Vec<Run>,
    /// Emphasis, and what follows it. The entry 0 ends a chain.
    pub chain: Vec<(Option<Emphasis>, usize)>,
    /// Whether the text might have an address without marks around it.
    pub bare: bool,
    /// Runs nothing was found for yet.
    waiting: Vec<usize>,
    opening: Vec<usize>,
    brackets: Vec<Bracket>,
    /// How many of the brackets have a link in them already. They can be no link any more.
    around: usize,
    /// For each length, where the last run of so many backticks begins. Empty before the first one is met.
    ticks: Vec<usize>,
    failed: BTreeSet<usize>,
    /// Which ends of raw HTML do not come any more.
    missing: [bool; 4],
    /// Where the text begins.
    start: usize,
    /// The text from here on is not among the tokens yet.
    from: usize,
}

/// Raw HTML other than tags: how it begins behind `<`, and with what it ends.
const SPANS: [(&str, &str); 4] = [("!--", "-->"), ("?", "?>"), ("![CDATA[", "]]>"), ("!", ">")];

impl Inline {
    /// Reads the text up to its end, from `from` on. What stands before does not count.
    pub fn read(&mut self, text: &[u16], from: usize, targets: &Targets, room: &mut usize) {
        self.tokens.clear();
        self.runs.clear();
        self.chain.clear();
        self.chain.push((None, 0));
        self.bare = false;
        self.waiting.clear();
        self.brackets.clear();
        self.around = 0;
        self.ticks.clear();
        self.failed.clear();
        self.missing = [false; 4];
        self.start = from;
        self.from = from;

        const SPECIAL: Set = Set::of("\n\\`*_~[]!<&:");
        let mut i = from;
        loop {
            i = SPECIAL.next(text, i);
            if i == text.len() {
                break;
            }
            let c = text[i];
            i = match c as u8 {
                b'\n' => {
                    let mut end = i;
                    while end > self.from && is_blank(text[end - 1]) {
                        end -= 1;
                    }
                    let hard = i - end > 1 && text[i - 1] == 32 && text[i - 2] == 32;
                    self.put(Token::Break { hard }, end, i + 1)
                }
                b'\\' if at(text, i + 1) == LF => self.put(Token::Break { hard: true }, i, i + 2),
                b'\\' if is_mark(at(text, i + 1)) => {
                    self.bare |= matches!(text[i + 1], 0x3a | 0x2f);
                    // The character behind it begins the next piece of text.
                    self.flush(i);
                    self.from = i + 1;
                    i + 2
                }
                b'`' => self.code(text, i),
                b'*' | b'_' | b'~' => self.run(text, i),
                b'!' if at(text, i + 1) != b'[' as u16 => i + 1,
                b'!' | b'[' => {
                    let image = c == b'!' as u16;
                    for bracket in self.brackets.iter_mut().rev().take_while(|bracket| !bracket.nested) {
                        bracket.nested = true;
                    }
                    let end = i + 1 + image as usize;
                    self.put(Token::Text((i, end)), i, end);
                    let (token, waiting) = (self.tokens.len() - 1, self.waiting.len());
                    self.brackets.push(Bracket { image, token, from: end, waiting, nested: false });
                    end
                }
                b']' => self.close(text, i, targets, room),
                b'<' => self.angle(text, i),
                b'&' => match entity(text, i) {
                    Some((characters, end)) => {
                        self.bare |= matches!(characters[0], 0x3a | 0x2f);
                        self.put(Token::Characters(characters), i, end)
                    }
                    None => i + 1,
                },
                b':' => {
                    self.bare |= at(text, i + 1) == b'/' as u16 && at(text, i + 2) == b'/' as u16;
                    i + 1
                }
                _ => i + 1,
            };
        }
        self.flush(text.len());
        self.pair(0);
    }

    fn flush(&mut self, to: usize) {
        if to > self.from {
            self.tokens.push(Token::Text((self.from, to)));
        }
    }

    /// Adds a token that stands from `from` to `to`, and the text before it.
    fn put(&mut self, token: Token, from: usize, to: usize) -> usize {
        self.flush(from);
        self.tokens.push(token);
        self.from = to;
        to
    }

    fn code(&mut self, text: &[u16], from: usize) -> usize {
        let run_end = |mut i: usize| {
            while at(text, i) == b'`' as u16 {
                i += 1;
            }
            i
        };
        let start = run_end(from);
        let length = start - from;
        if self.ticks.is_empty() {
            let mut i = from;
            while i < text.len() {
                let end = run_end(i);
                if end > i {
                    if self.ticks.len() <= end - i {
                        self.ticks.resize(end - i + 1, 0);
                    }
                    self.ticks[end - i] = i;
                }
                i = end + 1;
            }
        }
        if self.ticks[length] < start {
            return start;
        }
        let mut i = start;
        loop {
            let end = run_end(i);
            if end - i == length {
                let (mut first, mut last) = (start, i);
                let space = |c: u16| c == 32 || c == LF;
                if last - first > 2 && space(text[first]) && space(text[last - 1]) && !text[first..last].iter().all(|&c| space(c)) {
                    first += 1;
                    last -= 1;
                }
                return self.put(Token::Code((first, last)), from, end);
            }
            i = end + 1;
        }
    }

    fn angle(&mut self, text: &[u16], from: usize) -> usize {
        if let Some((url, mail)) = marked_address(text, from) {
            return self.put(Token::Address { url, mail }, from, url.1 + 1);
        }
        let end = if matches!(at(text, from + 1), 0x21 | 0x3f) {
            SPANS.iter().position(|&(begins, _)| starts_with(text, from + 1, begins)).and_then(|kind| {
                // `<!-->` and `<!--->` are comments too, and `<!` needs a letter behind it.
                if self.missing[kind] || (kind == 3 && !is_letter(at(text, from + 2))) {
                    return None;
                }
                let ends = SPANS[kind].1;
                let found = find(text, from + 2, ends);
                self.missing[kind] = found.is_none();
                Some(found? + ends.len())
            })
        } else {
            html::tag(text, from, &mut self.failed)
        };
        match end {
            Some(end) => self.put(Token::Html((from, end)), from, end),
            None => from + 1,
        }
    }

    fn run(&mut self, text: &[u16], from: usize) -> usize {
        let mark = text[from];
        let mut end = from + 1;
        while at(text, end) == mark {
            end += 1;
        }
        let length = end - from;
        // `~x~` stays text: only `~~` strikes through.
        if mark == b'~' as u16 && length != 2 {
            return end;
        }
        let (before, after) = (side_before(&text[self.start..], from - self.start), side_after(text, end));
        let left_flanking = after != Side::Space && (after != Side::Punctuation || before != Side::Other);
        let right_flanking = before != Side::Space && (before != Side::Punctuation || after != Side::Other);
        let punctuation = |side: Side| side == Side::Punctuation || side == Side::CjkPunctuation;
        // Within a word `_` is part of it, as in file_name.
        let word = mark == b'_' as u16 && left_flanking && right_flanking;
        // `~~` may also open between a letter and punctuation, since nobody means anything else by it.
        let opens = if mark == b'~' as u16 { after != Side::Space } else { left_flanking && (!word || punctuation(before)) };
        let closes = right_flanking && (!word || punctuation(after));
        if !opens && !closes {
            return end;
        }
        self.waiting.push(self.runs.len());
        let run = Token::Run(self.runs.len());
        self.runs.push(Run { mark, length, left: length, opens, closes, closed: 0, last_closed: 0, opened: 0 });
        self.put(run, from, end)
    }

    /// Reads a `]`.
    fn close(&mut self, text: &[u16], from: usize, targets: &Targets, room: &mut usize) -> usize {
        let Some(bracket) = self.brackets.pop() else { return from + 1 };
        let outer = self.brackets.len();
        let within = !bracket.image && outer < self.around;
        self.around = self.around.min(outer);
        let found = if within { None } else { target(text, from, &bracket, targets, room) };
        let Some((target, end)) = found else { return from + 1 };
        self.put(Token::End, from, end);
        let last = self.tokens.len() - 1;
        self.tokens[bracket.token] = if bracket.image { Token::Image { target, end: last } } else { Token::Link { target, end: last } };
        self.pair(bracket.waiting);
        if !bracket.image {
            self.around = outer;
        }
        end
    }

    /// Finds what the runs that wait, from `first` on, emphasize.
    fn pair(&mut self, first: usize) {
        // For each kind of closing run, the run before which nothing opens it.
        let mut none = [0; 18];
        self.opening.clear();
        for w in first..self.waiting.len() {
            let to = self.waiting[w];
            let it = &self.runs[to];
            let mark = match it.mark as u8 {
                b'*' => 0,
                b'_' => 1,
                _ => 2,
            };
            let kind = mark * 6 + it.opens as usize * 3 + it.length % 3;
            while self.runs[to].closes && self.runs[to].left > 0 {
                let mut found = self.opening.len();
                while found > 0 && self.opening[found - 1] >= none[kind] && !fits(&self.runs[self.opening[found - 1]], &self.runs[to]) {
                    found -= 1;
                }
                if found == 0 || self.opening[found - 1] < none[kind] {
                    none[kind] = to;
                    break;
                }
                let from = self.opening[found - 1];
                let (emphasis, wide) = match self.runs[to].mark == b'~' as u16 {
                    true => (Emphasis::Del, 2),
                    false if self.runs[from].left > 1 && self.runs[to].left > 1 => (Emphasis::Strong, 2),
                    false => (Emphasis::Em, 1),
                };
                // What opens last stands first, what closes first stands first.
                self.chain.push((Some(emphasis), self.runs[from].opened));
                self.runs[from].opened = self.chain.len() - 1;
                self.chain.push((Some(emphasis), 0));
                let new = self.chain.len() - 1;
                match self.runs[to].last_closed {
                    0 => self.runs[to].closed = new,
                    last => self.chain[last].1 = new,
                }
                self.runs[to].last_closed = new;
                self.runs[from].left -= wide;
                self.runs[to].left -= wide;
                // What opened in between stays text.
                self.opening.truncate(if self.runs[from].left > 0 { found } else { found - 1 });
            }
            if self.runs[to].opens && self.runs[to].left > 0 {
                self.opening.push(to);
            }
        }
        self.waiting.truncate(first);
    }
}

fn fits(from: &Run, to: &Run) -> bool {
    if from.mark != to.mark {
        return false;
    }
    if from.mark == b'~' as u16 || !(from.closes || to.opens) {
        return true;
    }
    (from.length + to.length) % 3 != 0 || (from.length % 3 == 0 && to.length % 3 == 0)
}

/// What the bracket that closes at `from` points to, and where that ends.
fn target(text: &[u16], from: usize, bracket: &Bracket, targets: &Targets, room: &mut usize) -> Option<(Target, usize)> {
    if at(text, from + 1) == b'(' as u16 {
        if let Some((url, end)) = address(text, past_spaces(text, from + 2)) {
            let after = past_spaces(text, end);
            let (title, end) = match if after > end { title(text, after) } else { None } {
                Some((title, end)) => (title, past_spaces(text, end)),
                None => ((0, 0), after),
            };
            if at(text, end) == b')' as u16 {
                return Some((Target { url, title }, end + 1));
            }
        }
    }
    if targets.is_empty() {
        return None;
    }
    let second = if at(text, from + 1) == b'[' as u16 { label_end(text, from + 1) } else { None };
    let (label, end) = match second {
        Some(end) => (&text[from + 2..end - 1], end),
        None if bracket.nested || from - bracket.from > 999 => return None,
        // `[label][]` and `[label]` are found by their own text.
        None => (&text[bracket.from..from], if starts_with(text, from + 1, "[]") { from + 3 } else { from + 1 }),
    };
    let found = targets.get(&folded(label))?;
    let length = found.url.1 - found.url.0 + found.title.1 - found.title.0;
    *room = room.checked_sub(length)?;
    Some((*found, end))
}

/// The address in `<...>` at `from`, and whether it is one for mail.
fn marked_address(text: &[u16], from: usize) -> Option<(Span, bool)> {
    let start = from + 1;
    let first = at(text, start);
    if is_letter(first) {
        const FURTHER: Set = Set::of("+.-");
        let mut i = start + 1;
        while i - start < 33 && (is_alphanumeric(at(text, i)) || FURTHER.has(at(text, i))) {
            i += 1;
        }
        if (2..=32).contains(&(i - start)) && at(text, i) == b':' as u16 {
            while !matches!(at(text, i), 0..=32 | 0x3c | 0x3e | 0x7f) {
                i += 1;
            }
            return (at(text, i) == b'>' as u16).then_some(((start, i), false));
        }
    }
    const LOCAL: Set = Set::of(".!#$%&'*+/=?^_`{|}~-");
    let mut i = start;
    while is_alphanumeric(at(text, i)) || LOCAL.has(at(text, i)) {
        i += 1;
    }
    if i == start || at(text, i) != b'@' as u16 {
        return None;
    }
    loop {
        let label = i + 1;
        i = label;
        while is_alphanumeric(at(text, i)) || at(text, i) == b'-' as u16 {
            i += 1;
        }
        let hyphen = |i: usize| at(text, i) == b'-' as u16;
        if i == label || i - label > 63 || hyphen(label) || hyphen(i - 1) {
            return None;
        }
        match at(text, i) {
            0x2e => {}
            0x3e => return Some(((start, i), true)),
            _ => return None,
        }
    }
}
