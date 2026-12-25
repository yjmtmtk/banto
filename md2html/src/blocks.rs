//! Takes a text apart into blocks: paragraphs, headings, lists and so on. One pass, line by line, as the CommonMark
//! specification describes under "A parsing strategy".

use crate::chars::*;
use crate::html::{self, Until};
use crate::links::{define, Targets};

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind {
    Document,
    Quote,
    List,
    Item,
    Paragraph,
    Heading,
    Rule,
    Fenced,
    Indented,
    Html,
    Table,
    /// A paragraph that held nothing but definitions. It still counts when looking for blank lines.
    Definitions,
}

#[derive(Clone, Copy, PartialEq)]
pub enum Align {
    None,
    Left,
    Center,
    Right,
}

pub struct Block {
    pub kind: Kind,
    /// Its number, 0 for none (the document is 0 itself).
    pub first_kid: usize,
    last_kid: usize,
    pub next: usize,
    /// Its text. A table has its rows in it, the head first.
    pub text: Span,
    /// Whether it has any line yet. One may be empty.
    begun: bool,
    /// The lines it stands on.
    first: usize,
    last: usize,
    /// The level of a heading, the first number of a list, the length of a fence, the columns an item's content is in.
    pub size: usize,
    /// What marks it: the character of a bullet or fence, `.` or `)` after a number.
    pub mark: u16,
    /// How far a fence is indented.
    indent: usize,
    /// What stands after a fence, or which of `Document::aligns` are the columns of a table.
    pub info: Span,
    pub loose: bool,
    /// Of the first paragraph in an item, if it begins with a box to check: whether it is.
    pub checked: Option<bool>,
    until: Until,
}

pub struct Document {
    /// The source, and behind it whatever could not be left where it stood, such as a paragraph in a quote.
    pub text: Vec<u16>,
    pub blocks: Vec<Block>,
    pub aligns: Vec<Align>,
    pub targets: Targets,
}

/// Deeper than this, `>` and list markers are text. A blank line may concern every block it stands in.
const DEEPEST: usize = 100;

struct Reader {
    document: Document,
    /// How long the source is.
    source: usize,
    /// The blocks that may still grow, each within the one before it.
    open: Vec<usize>,
    /// The line being read: its number, where reading stands, and where it ends.
    line: usize,
    at: usize,
    end: usize,
    column: usize,
    /// Part of the tab at `at` was used up already.
    cut: bool,
    /// Where its next character other than a space stands, and how many columns away.
    next: usize,
    indent: usize,
}

/// Reads the text, in which every 0 was replaced (`write::to_html` does).
pub fn parse(text: Vec<u16>) -> Document {
    let source = text.len();
    let document = Document { text, blocks: Vec::with_capacity(32 + source / 64), aligns: Vec::new(), targets: Targets::new() };
    let open = Vec::with_capacity(16);
    let mut reader = Reader { document, source, open, line: 0, at: 0, end: 0, column: 0, cut: false, next: 0, indent: 0 };
    reader.document.blocks.push(block(Kind::Document, 0));
    reader.open.push(0);
    let mut from = 0;
    while from < source {
        let text = &reader.document.text;
        let end = END.next(&text[..source], from);
        reader.at = from;
        reader.end = if end > from && text[end - 1] == 13 { end - 1 } else { end };
        reader.column = 0;
        reader.cut = false;
        reader.line += 1;
        reader.read();
        from = end + 1;
    }
    reader.close_to(0);
    reader.document
}

fn block(kind: Kind, line: usize) -> Block {
    Block {
        kind,
        first_kid: 0,
        last_kid: 0,
        next: 0,
        text: (0, 0),
        begun: false,
        first: line,
        last: line,
        size: 0,
        mark: 0,
        indent: 0,
        info: (0, 0),
        loose: false,
        checked: None,
        until: Until::BlankLine,
    }
}

impl Block {
    /// Whether it has any line, maybe an empty one.
    pub fn begun(&self) -> bool {
        self.begun
    }
}

impl Reader {
    /// The character at `i` of the line, 0 behind its end.
    #[inline(always)]
    fn char(&self, i: usize) -> u16 {
        if i < self.end {
            self.document.text[i]
        } else {
            0
        }
    }

    fn block(&mut self, i: usize) -> &mut Block {
        &mut self.document.blocks[i]
    }

    fn kind(&self, i: usize) -> Kind {
        self.document.blocks[i].kind
    }

    fn last_open(&self) -> usize {
        self.open[self.open.len() - 1]
    }

    // ---------- the line ----------

    /// Finds the next character other than a space.
    #[inline(always)]
    fn look(&mut self) {
        let mut column = self.column;
        self.next = self.at;
        loop {
            match self.char(self.next) {
                32 => column += 1,
                9 => column += 4 - column % 4,
                _ => break,
            }
            self.next += 1;
        }
        self.indent = column - self.column;
    }

    fn blank(&self) -> bool {
        self.next == self.end
    }

    /// Goes on by so many columns of spaces and tabs.
    fn skip(&mut self, mut columns: usize) {
        while columns > 0 && self.at < self.end {
            let wide = if self.char(self.at) == 9 { 4 - self.column % 4 } else { 1 };
            self.cut = wide > columns;
            self.column += wide.min(columns);
            columns -= wide.min(columns);
            if !self.cut {
                self.at += 1;
            }
        }
    }

    /// Goes to the next character other than a space, and past so many after it.
    fn pass(&mut self, characters: usize) {
        self.column += self.indent + characters;
        self.at = self.next + characters;
        self.cut = false;
    }

    /// Whether nothing but spaces is left of the line from `i` on.
    fn ends(&self, i: usize) -> bool {
        past_blanks(&self.document.text[..self.end], i) == self.end
    }

    /// Where the run of the character at `i` ends.
    fn run(&self, i: usize) -> usize {
        let c = self.char(i);
        let mut end = i + 1;
        while end < self.end && self.document.text[end] == c {
            end += 1;
        }
        end
    }

    // ---------- the tree ----------

    fn close(&mut self) {
        let i = self.open.pop().unwrap();
        let Document { text, blocks, targets, .. } = &mut self.document;
        match blocks[i].kind {
            Kind::Paragraph => {
                let (mut from, mut to) = blocks[i].text;
                if from < to && text[from] == b'[' as u16 {
                    from = define(text, (from, to), targets);
                    let parent = self.open[self.open.len() - 1];
                    if blocks[parent].kind == Kind::Item && blocks[parent].first_kid == i {
                        if let Some((checked, rest)) = check(&text[..to], from) {
                            blocks[i].checked = Some(checked);
                            from = rest;
                        }
                    }
                }
                while from < to && is_space(text[to - 1]) {
                    to -= 1;
                }
                blocks[i].text = (from, to);
                if from == to && blocks[i].checked.is_none() {
                    blocks[i].kind = Kind::Definitions;
                }
            }
            Kind::Indented => {
                // Blank lines at its end are not part of it.
                let (from, to) = blocks[i].text;
                let mut end = to;
                while end > from && is_space(text[end - 1]) {
                    end -= 1;
                }
                while end < to && text[end] != LF {
                    end += 1;
                }
                blocks[i].text = (from, end);
            }
            Kind::List | Kind::Item | Kind::Quote if blocks[i].first_kid != 0 => {
                blocks[i].last = blocks[i].last.max(blocks[blocks[i].last_kid].last);
                if blocks[i].kind == Kind::List {
                    let apart = |of: usize| {
                        let mut kid = blocks[of].first_kid;
                        while blocks[kid].next != 0 {
                            let next = blocks[kid].next;
                            if blocks[next].first > blocks[kid].last + 1 {
                                return true;
                            }
                            kid = next;
                        }
                        false
                    };
                    let mut loose = apart(i);
                    let mut item = blocks[i].first_kid;
                    while !loose && item != 0 {
                        loose = blocks[item].first_kid != 0 && apart(item);
                        item = blocks[item].next;
                    }
                    blocks[i].loose = loose;
                }
            }
            _ => {}
        }
    }

    fn close_to(&mut self, count: usize) {
        while self.open.len() > count {
            self.close();
        }
    }

    fn add(&mut self, kind: Kind) -> usize {
        if kind != Kind::Item && self.kind(self.last_open()) == Kind::List {
            self.close();
        }
        let parent = self.last_open();
        let new = self.document.blocks.len();
        self.document.blocks.push(block(kind, self.line));
        match self.block(parent).last_kid {
            0 => self.block(parent).first_kid = new,
            before => self.block(before).next = new,
        }
        self.block(parent).last_kid = new;
        self.open.push(new);
        new
    }

    /// Adds the line from `from` on to a block, with so many spaces before it. The text stays where it stands in the
    /// source as long as its lines follow each other there, which most do.
    fn append(&mut self, i: usize, from: usize, spaces: usize) {
        let Document { text, blocks, .. } = &mut self.document;
        let it = &mut blocks[i];
        let to = self.end;
        if !it.begun && spaces == 0 {
            it.text = (from, to);
        } else if it.begun && spaces == 0 && it.text.1 + 1 == from && text[it.text.1] == LF && it.text.1 < self.source {
            it.text.1 = to;
        } else {
            if it.begun {
                if it.text.1 <= self.source {
                    let start = text.len();
                    text.extend_from_within(it.text.0..it.text.1);
                    it.text.0 = start;
                }
                text.push(LF);
            } else {
                it.text.0 = text.len();
            }
            text.resize(text.len() + spaces, 32);
            text.extend_from_within(from..to);
            it.text.1 = text.len();
        }
        it.begun = true;
    }

    /// Adds what is left of the line, spaces included.
    fn append_rest(&mut self, i: usize) {
        if self.cut {
            self.append(i, self.at + 1, 4 - self.column % 4);
        } else {
            self.append(i, self.at, 0);
        }
    }

    // ---------- reading a line ----------

    fn read(&mut self) {
        let Some(count) = self.goes_on() else { return };
        let last = self.last_open();
        if count == self.open.len() && matches!(self.kind(last), Kind::Fenced | Kind::Indented | Kind::Html) {
            self.look();
            self.append_rest(last);
            if self.kind(last) == Kind::Fenced || !self.blank() {
                self.block(last).last = self.line;
            }
            if self.kind(last) == Kind::Html && html::ends_in(&self.document.text[self.at..self.end], self.document.blocks[last].until) {
                self.close();
            }
            return;
        }
        let Some(count) = self.begins(count) else { return };
        if self.blank() {
            return self.close_to(count);
        }
        let mut last = self.last_open();
        // A paragraph goes on even without the markers of what it stands in.
        if self.kind(last) != Kind::Paragraph && !(self.kind(last) == Kind::Table && count == self.open.len()) {
            self.close_to(count);
            last = self.add(Kind::Paragraph);
        }
        self.append(last, self.next, 0);
        self.block(last).last = self.line;
    }

    /// How many of the open blocks go on in this line. None: it ended a fence, and all is done.
    fn goes_on(&mut self) -> Option<usize> {
        for i in 1..self.open.len() {
            let it = self.open[i];
            let kind = self.kind(it);
            if kind == Kind::List {
                continue;
            }
            self.look();
            match kind {
                Kind::Quote if self.indent < 4 && self.char(self.next) == b'>' as u16 => {
                    self.pass(1);
                    if is_blank(self.char(self.at)) {
                        self.skip(1);
                    }
                    self.block(it).last = self.line;
                }
                // An item may begin with one blank line, not with two.
                Kind::Item if self.blank() && self.block(it).first_kid != 0 => self.pass(0),
                Kind::Item if !self.blank() && self.indent >= self.block(it).size => {
                    let columns = self.block(it).size;
                    self.skip(columns);
                }
                Kind::Indented if self.indent >= 4 => self.skip(4),
                Kind::Indented if self.blank() => self.pass(0),
                Kind::Fenced => {
                    let Block { mark, size, indent, .. } = *self.block(it);
                    if self.indent < 4 && self.char(self.next) == mark {
                        let end = self.run(self.next);
                        if end - self.next >= size && self.ends(end) {
                            self.block(it).last = self.line;
                            self.close_to(i);
                            return None;
                        }
                    }
                    self.skip(self.indent.min(indent));
                }
                Kind::Paragraph | Kind::Table if !self.blank() => {}
                Kind::Html if !self.blank() || self.block(it).until != Until::BlankLine => {}
                _ => return Some(i),
            }
        }
        Some(self.open.len())
    }

    /// Begins the blocks this line begins, `count` of the open ones go on. Gives how many go on in the end, None when
    /// nothing is left of the line. The others stay open, since a paragraph in them may go on.
    fn begins(&mut self, mut count: usize) -> Option<usize> {
        loop {
            self.look();
            if self.blank() {
                return Some(count);
            }
            let inside = self.open[count - 1];
            let paragraph = self.kind(inside) == Kind::Paragraph;
            // What a new block ends: a paragraph or a table holds none.
            let kept = if paragraph || self.kind(inside) == Kind::Table { count - 1 } else { count };
            let c = self.char(self.next);
            if self.indent > 3 {
                if self.kind(self.last_open()) == Kind::Paragraph || kept < count {
                    return Some(count);
                }
                self.close_to(count);
                self.skip(4);
                let it = self.add(Kind::Indented);
                self.append_rest(it);
                return None;
            }
            const BEGINS: Set = Set::of(">#`~<=|:*-_+0123456789");
            if !BEGINS.has(c) {
                return Some(count);
            }
            let deeper = self.open.len() < DEEPEST;
            match c as u8 {
                b'>' if deeper => {
                    self.close_to(kept);
                    self.pass(1);
                    if is_blank(self.char(self.at)) {
                        self.skip(1);
                    }
                    self.add(Kind::Quote);
                    count = self.open.len();
                    continue;
                }
                b'#' => {
                    let after = self.run(self.next);
                    if after - self.next <= 6 && (after == self.end || is_blank(self.char(after))) {
                        let level = after - self.next;
                        self.close_to(kept);
                        let it = self.add(Kind::Heading);
                        self.block(it).size = level;
                        let text = trimmed(&self.document.text, (after, self.end));
                        let mut end = text.1;
                        while end > text.0 && self.char(end - 1) == b'#' as u16 {
                            end -= 1;
                        }
                        let closed = end == text.0 || is_blank(self.char(end - 1));
                        self.block(it).text = trimmed(&self.document.text, (text.0, if closed { end } else { text.1 }));
                        self.close();
                        return None;
                    }
                }
                b'`' | b'~' => {
                    let after = self.run(self.next);
                    if after - self.next >= 3 && (c == b'~' as u16 || !self.document.text[after..self.end].contains(&c)) {
                        self.close_to(kept);
                        let info = trimmed(&self.document.text, (after, self.end));
                        let (size, indent) = (after - self.next, self.indent);
                        let it = self.add(Kind::Fenced);
                        *self.block(it) = Block { mark: c, size, indent, info, ..block(Kind::Fenced, self.line) };
                        return None;
                    }
                }
                b'<' => {
                    let line = &self.document.text[..self.end];
                    let until = html::block(line, self.next).or_else(|| {
                        // Any other tag begins a block when it stands alone, but not in the middle of a paragraph.
                        let end = (self.kind(self.last_open()) != Kind::Paragraph).then(|| html::tag(line, self.next, &mut Default::default()));
                        end.flatten().filter(|&end| self.ends(end)).map(|_| Until::BlankLine)
                    });
                    if let Some(until) = until {
                        self.close_to(kept);
                        let it = self.add(Kind::Html);
                        self.block(it).until = until;
                        self.append_rest(it);
                        if html::ends_in(&self.document.text[self.next..self.end], until) {
                            self.close();
                        }
                        return None;
                    }
                }
                _ => {}
            }
            if paragraph {
                if (c == b'=' as u16 || c == b'-' as u16) && self.ends(self.run(self.next)) {
                    let Document { text, blocks, targets, .. } = &mut self.document;
                    let (from, to) = blocks[inside].text;
                    let from = if text[from] == b'[' as u16 { define(text, (from, to), targets) } else { from };
                    if from < to {
                        blocks[inside].kind = Kind::Heading;
                        blocks[inside].size = if c == b'=' as u16 { 1 } else { 2 };
                        blocks[inside].text = trimmed(text, (from, to));
                        blocks[inside].last = self.line;
                        self.open.pop();
                        return None;
                    }
                    // Nothing but definitions stood there, so there is nothing to underline.
                    blocks[inside].begun = false;
                }
                if (c == b'|' as u16 || c == b'-' as u16 || c == b':' as u16) && self.table(inside, kept) {
                    return None;
                }
            }
            if (c == b'*' as u16 || c == b'-' as u16 || c == b'_' as u16) && self.rule() {
                self.close_to(kept);
                self.add(Kind::Rule);
                self.close();
                return None;
            }
            if !deeper || !self.item(kept, paragraph) {
                return Some(count);
            }
            count = self.open.len();
        }
    }

    /// Whether the line is a rule, `***`, also with spaces between.
    fn rule(&self) -> bool {
        let line = &self.document.text[self.next..self.end];
        let marks = line.iter().filter(|&&c| c == line[0]).count();
        marks >= 3 && line.iter().all(|&c| c == line[0] || is_blank(c))
    }

    /// Begins an item, and a list for it if it goes on with none.
    fn item(&mut self, kept: usize, paragraph: bool) -> bool {
        const BULLETS: Set = Set::of("-+*");
        let mut end = self.next;
        let mut number = 1;
        if !BULLETS.has(self.char(end)) {
            number = 0;
            while is_digit(self.char(end)) && end - self.next < 9 {
                number = number * 10 + (self.char(end) - b'0' as u16) as usize;
                end += 1;
            }
            if end == self.next || !matches!(self.char(end), 0x2e | 0x29) {
                return false;
            }
        }
        let mark = self.char(end);
        end += 1;
        // In the middle of a paragraph only what is surely meant as a list begins one.
        if !(end == self.end || is_blank(self.char(end))) || (paragraph && (number != 1 || self.ends(end))) {
            return false;
        }
        self.close_to(kept);
        let characters = end - self.next;
        let width = self.indent + characters;
        self.pass(characters);
        self.look();
        let space = if self.blank() || self.indent > 4 { 1 } else { self.indent };
        self.skip(space);
        let list = self.last_open();
        if self.kind(list) != Kind::List || self.block(list).mark != mark {
            let it = self.add(Kind::List);
            self.block(it).mark = mark;
            self.block(it).size = number;
        }
        let it = self.add(Kind::Item);
        self.block(it).size = width + space;
        true
    }

    /// Makes a table of the last line of a paragraph when this line is the one below its head.
    fn table(&mut self, paragraph: usize, kept: usize) -> bool {
        let text = &self.document.text;
        let (from, to) = self.document.blocks[paragraph].text;
        if !self.document.blocks[paragraph].begun {
            return false;
        }
        let known = self.document.aligns.len();
        if !aligns(&text[..self.end], self.next, &mut self.document.aligns) {
            self.document.aligns.truncate(known);
            return false;
        }
        let head = text[from..to].iter().rposition(|&c| c == LF).map_or(from, |i| from + i + 1);
        let columns = self.document.aligns.len() - known;
        if !text[head..to].contains(&(b'|' as u16)) || count_cells(text, (head, to)) != columns {
            self.document.aligns.truncate(known);
            return false;
        }
        self.block(paragraph).last -= 1;
        self.block(paragraph).text.1 = head.max(from + 1) - 1;
        self.close_to(kept);
        let it = self.add(Kind::Table);
        let line = self.line;
        *self.block(it) = Block { text: (head, to), begun: true, first: line - 1, info: (known, known + columns), ..block(Kind::Table, line) };
        true
    }
}

/// The box to check at the start of an item, `[ ]` or `[x]`: whether it is, and where the text goes on.
fn check(text: &[u16], from: usize) -> Option<(bool, usize)> {
    let checked = match at(text, from + 1) {
        32 => false,
        0x58 | 0x78 => true,
        _ => return None,
    };
    let rest = past_spaces(text, from + 3);
    (at(text, from) == b'[' as u16 && at(text, from + 2) == b']' as u16 && (rest > from + 3 || rest == text.len())).then_some((checked, rest))
}

/// Reads the line below the head of a table, such as `|:--|--:|`.
fn aligns(line: &[u16], from: usize, out: &mut Vec<Align>) -> bool {
    let mut i = from + (at(line, from) == b'|' as u16) as usize;
    loop {
        i = past_blanks(line, i);
        let left = at(line, i) == b':' as u16;
        i += left as usize;
        let start = i;
        while at(line, i) == b'-' as u16 {
            i += 1;
        }
        if i == start {
            return false;
        }
        let right = at(line, i) == b':' as u16;
        out.push(match (left, right) {
            (true, true) => Align::Center,
            (true, false) => Align::Left,
            (false, true) => Align::Right,
            (false, false) => Align::None,
        });
        i = past_blanks(line, i + right as usize);
        if i < line.len() && line[i] != b'|' as u16 {
            return false;
        }
        i = past_blanks(line, i + 1);
        if i >= line.len() {
            return true;
        }
    }
}

fn count_cells(text: &[u16], row: Span) -> usize {
    let (mut from, to) = self::row(text, row);
    let mut count = 0;
    while let Some((.., next)) = next_cell(text, (from, to)) {
        from = next;
        count += 1;
    }
    count
}

/// The next cell of what is left of a row, whether it has a `\|` in it, and where the one after it begins. Such a pipe
/// belongs to its cell, also within code.
pub fn next_cell(text: &[u16], (from, to): Span) -> Option<(Span, bool, usize)> {
    if from >= to {
        return None;
    }
    let mut escaped = false;
    let mut i = from;
    while i < to && text[i] != b'|' as u16 {
        if text[i] == b'\\' as u16 && i + 1 < to {
            escaped |= text[i + 1] == b'|' as u16;
            i += 1;
        }
        i += 1;
    }
    Some((trimmed(text, (from, i)), escaped, i + 1))
}

/// A row without the spaces and the pipe before its first cell.
pub fn row(text: &[u16], row: Span) -> Span {
    let (from, to) = trimmed(text, row);
    (from + (from < to && text[from] == b'|' as u16) as usize, to)
}
