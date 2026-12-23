//! md2html: Banto's Markdown renderer. It is femtocms's (https://github.com/yjmtmtk/femtocms, worker/md2html, MIT, see
//! ../LICENSE) with three additions: check lists, links for bare http and https URLs that stop at Japanese text, and
//! `loading="lazy"` on images.
//! pulldown-cmark parses (CommonMark plus GFM tables and `~~` strikethrough,
//! with CJK-friendly emphasis: a copy in vendor/pulldown-cmark, patched as vendor/README.md describes);
//! the writer below emits HTML in the shapes marked wrote before 0.18.0, under these rules: raw HTML is text,
//! links and images keep only http, https, mailto, tel or scheme-less URLs, and every line break is `<br>`.
//!
//! The crate is compiled to WebAssembly and committed as src/md2html.wasm. After changing it, rebuild
//! that file with `node scripts/md2html.ts`.

use pulldown_cmark::{Alignment, CodeBlockKind, Event, LinkType, Options, Parser, Tag, TagEnd};

/// Renders Markdown to HTML (see the module comment for the rules).
pub fn to_html(md: &str) -> String {
    let options =
        Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_SUBSCRIPT | Options::ENABLE_TASKLISTS;
    let mut parser = Parser::new_ext(md, options);
    let mut writer = Writer { out: String::with_capacity(md.len() + md.len() / 2), ..Writer::default() };
    while let Some(event) = parser.next() {
        match event {
            Event::Start(Tag::Image { dest_url, title, .. }) => writer.image(&dest_url, &title, &alt(&mut parser)),
            event => writer.event(event),
        }
    }
    writer.out
}

#[derive(Default)]
struct Writer {
    out: String,
    /// Text not written yet. The parser cuts text at every character that might mean something, such as `_`, so it is
    /// put together again before looking for URLs in it.
    text: String,
    in_code: bool,
    /// Where the text of the open code block starts in `out`.
    code_start: usize,
    /// One entry per open link: whether its `<a>` was written.
    links: Vec<bool>,
    alignments: Vec<Alignment>,
    in_head: bool,
    in_body: bool,
    /// The column of the next cell.
    column: usize,
}

impl Writer {
    fn event(&mut self, event: Event) {
        if let Event::Text(t) = &event {
            if self.in_code || !self.links.is_empty() {
                escape(t, &mut self.out);
            } else {
                self.text.push_str(t);
            }
            return;
        }
        self.flush();
        let out = &mut self.out;
        match event {
            Event::Start(tag) => self.start(tag),
            Event::End(tag) => self.end(tag),
            Event::Code(t) => {
                out.push_str("<code>");
                escape(&t, out);
                out.push_str("</code>");
            }
            Event::SoftBreak | Event::HardBreak => out.push_str("<br>"),
            Event::Rule => out.push_str("<hr>\n"),
            Event::TaskListMarker(done) => {
                out.push_str("<input type=\"checkbox\" disabled");
                out.push_str(if done { " checked> " } else { "> " });
            }
            // Raw HTML is shown as text, never live. The others do not come with these options.
            Event::Html(t) | Event::InlineHtml(t) => escape(&t, out),
            Event::Text(t) | Event::InlineMath(t) | Event::DisplayMath(t) | Event::FootnoteReference(t) => escape(&t, out),
        }
    }

    /// Writes the text put together so far, with a link for each bare URL in it.
    fn flush(&mut self) {
        if !self.text.is_empty() {
            linked(&self.text, &mut self.out);
            self.text.clear();
        }
    }

    fn start(&mut self, tag: Tag) {
        let out = &mut self.out;
        match tag {
            Tag::Paragraph => out.push_str("<p>"),
            Tag::Heading { level, .. } => heading("<h", level as u8, ">", out),
            Tag::BlockQuote(_) => out.push_str("<blockquote>\n"),
            Tag::CodeBlock(kind) => {
                out.push_str("<pre><code");
                if let CodeBlockKind::Fenced(info) = kind {
                    if let Some(language) = info.split_whitespace().next() {
                        out.push_str(" class=\"language-");
                        escape(language, out);
                        out.push('"');
                    }
                }
                out.push('>');
                self.code_start = out.len();
                self.in_code = true;
            }
            Tag::List(None) => out.push_str("<ul>\n"),
            Tag::List(Some(1)) => out.push_str("<ol>\n"),
            Tag::List(Some(first)) => {
                out.push_str("<ol start=\"");
                out.push_str(&first.to_string());
                out.push_str("\">\n");
            }
            Tag::Item => out.push_str("<li>"),
            Tag::Table(alignments) => {
                self.alignments = alignments;
                self.in_body = false;
                out.push_str("<table>\n");
            }
            Tag::TableHead => {
                self.in_head = true;
                self.column = 0;
                out.push_str("<thead>\n<tr>\n");
            }
            Tag::TableRow => {
                if !self.in_body {
                    self.in_body = true;
                    out.push_str("<tbody>");
                }
                self.column = 0;
                out.push_str("<tr>\n");
            }
            Tag::TableCell => {
                out.push_str(if self.in_head { "<th" } else { "<td" });
                out.push_str(match self.alignments.get(self.column) {
                    Some(Alignment::Left) => " align=\"left\">",
                    Some(Alignment::Center) => " align=\"center\">",
                    Some(Alignment::Right) => " align=\"right\">",
                    _ => ">",
                });
                self.column += 1;
            }
            Tag::Emphasis => out.push_str("<em>"),
            Tag::Strong => out.push_str("<strong>"),
            Tag::Strikethrough => out.push_str("<del>"),
            // `~x~` stays text with its tildes: only `~~` strikes through.
            Tag::Subscript => out.push('~'),
            Tag::Link { link_type, dest_url, title, .. } => self.link(link_type, &dest_url, &title),
            // Raw HTML blocks write their text and no tags. The others do not come with these options.
            _ => {}
        }
    }

    fn end(&mut self, tag: TagEnd) {
        let out = &mut self.out;
        match tag {
            TagEnd::Paragraph => out.push_str("</p>\n"),
            TagEnd::Heading(level) => heading("</h", level as u8, ">\n", out),
            TagEnd::BlockQuote(_) => out.push_str("</blockquote>\n"),
            TagEnd::CodeBlock => {
                // As marked: code that does not end with a newline gets one, and an empty block stays empty.
                if out.len() > self.code_start && !out.ends_with('\n') {
                    out.push('\n');
                }
                out.push_str("</code></pre>\n");
                self.in_code = false;
            }
            TagEnd::List(ordered) => out.push_str(if ordered { "</ol>\n" } else { "</ul>\n" }),
            TagEnd::Item => out.push_str("</li>\n"),
            TagEnd::Table => out.push_str(if self.in_body { "</tbody></table>\n" } else { "</table>\n" }),
            TagEnd::TableHead => {
                self.in_head = false;
                out.push_str("</tr>\n</thead>\n");
            }
            TagEnd::TableRow => out.push_str("</tr>\n"),
            TagEnd::TableCell => out.push_str(if self.in_head { "</th>\n" } else { "</td>\n" }),
            TagEnd::Emphasis => out.push_str("</em>"),
            TagEnd::Strong => out.push_str("</strong>"),
            TagEnd::Strikethrough => out.push_str("</del>"),
            TagEnd::Subscript => out.push('~'),
            TagEnd::Link => {
                if self.links.pop() == Some(true) {
                    out.push_str("</a>");
                }
            }
            _ => {}
        }
    }

    /// Opens a link. One to an unsafe address, or inside another link, leaves only its content: HTML has no links
    /// within links, and a browser would end the outer one there.
    fn link(&mut self, kind: LinkType, url: &str, title: &str) {
        let written = is_safe(url) && !self.links.contains(&true);
        self.links.push(written);
        if !written {
            return;
        }
        self.out.push_str("<a href=\"");
        if kind == LinkType::Email {
            self.out.push_str("mailto:");
        }
        write_url(url, &mut self.out);
        self.out.push('"');
        write_title(title, &mut self.out);
        self.out.push('>');
    }

    fn image(&mut self, url: &str, title: &str, alt: &str) {
        self.flush();
        let out = &mut self.out;
        if !is_safe(url) {
            return escape(alt, out);
        }
        out.push_str("<img src=\"");
        write_url(url, out);
        out.push_str("\" alt=\"");
        escape(alt, out);
        out.push('"');
        write_title(title, out);
        out.push_str(" loading=\"lazy\">");
    }
}

/// The plain text inside an image that just began, images within it included. Reads up to its end.
fn alt(parser: &mut Parser) -> String {
    let mut text = String::new();
    let mut open = 1;
    for event in parser {
        match event {
            Event::Start(Tag::Image { .. }) => open += 1,
            Event::End(TagEnd::Image) => {
                open -= 1;
                if open == 0 {
                    break;
                }
            }
            Event::Text(t) | Event::Code(t) | Event::InlineHtml(t) | Event::Html(t) => text.push_str(&t),
            Event::Start(Tag::Subscript) | Event::End(TagEnd::Subscript) => text.push('~'),
            Event::SoftBreak | Event::HardBreak => text.push(' '),
            _ => {}
        }
    }
    text
}

fn heading(before: &str, level: u8, after: &str, out: &mut String) {
    out.push_str(before);
    out.push((b'0' + level) as char);
    out.push_str(after);
}

fn write_title(title: &str, out: &mut String) {
    if !title.is_empty() {
        out.push_str(" title=\"");
        escape(title, out);
        out.push('"');
    }
}

/// Writes `s` as text, also inside an attribute.
fn escape(s: &str, out: &mut String) {
    let bytes = s.as_bytes();
    let (mut last, mut i) = (0, 0);
    while i < bytes.len() {
        // Most text has nothing to escape, so this looks at eight bytes at once.
        if let Some(chunk) = bytes.get(i..i + 8) {
            if !may_need_escape(u64::from_le_bytes(chunk.try_into().unwrap())) {
                i += 8;
                continue;
            }
        }
        let end = bytes.len().min(i + 8);
        while i < end {
            let r = match bytes[i] {
                b'&' => "&amp;",
                b'<' => "&lt;",
                b'>' => "&gt;",
                b'"' => "&quot;",
                b'\'' => "&#39;",
                _ => {
                    i += 1;
                    continue;
                }
            };
            out.push_str(&s[last..i]);
            out.push_str(r);
            i += 1;
            last = i;
        }
    }
    out.push_str(&s[last..]);
}

/// Whether one of the eight bytes is `&`, `'`, `"`, `<` or `>`. Now and then true for bytes that are not, never false
/// for one that is.
fn may_need_escape(eight: u64) -> bool {
    const ONES: u64 = u64::from_le_bytes([1; 8]);
    let has = |b: u8, mask: u64| {
        let zero = (eight & !(ONES * mask)) ^ (ONES * b as u64);
        zero.wrapping_sub(ONES) & !zero & (ONES << 7)
    };
    // `&` and `'` differ in one bit, and so do `<` and `>`.
    (has(b'&', 1) | has(b'"', 0) | has(b'<', 2)) != 0
}

/// Whether a URL is relative or has the scheme http, https, mailto or tel. Browsers ignore whitespace and control
/// characters inside a scheme (`java\tscript:`), so this does too.
fn is_safe(url: &str) -> bool {
    let ignored = |c: char| c <= ' ' || ('\u{7f}'..='\u{9f}').contains(&c);
    let mut scheme = String::new();
    for c in url.chars().filter(|&c| !ignored(c)) {
        match c {
            ':' => return matches!(scheme.as_str(), "" | "http" | "https" | "mailto" | "tel"),
            'a'..='z' | 'A'..='Z' => scheme.push(c.to_ascii_lowercase()),
            '0'..='9' | '+' | '.' | '-' if !scheme.is_empty() => scheme.push(c),
            _ => return true,
        }
    }
    true
}

/// Writes a URL into an attribute, as `encodeURI` does but with `%` kept as it is.
fn write_url(url: &str, out: &mut String) {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    for b in url.bytes() {
        match b {
            b'&' => out.push_str("&amp;"),
            b'\'' => out.push_str("&#39;"),
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' => out.push(b as char),
            b';' | b',' | b'/' | b'?' | b':' | b'@' | b'=' | b'+' | b'$' | b'-' | b'_' | b'.' | b'!' | b'~' | b'*'
            | b'(' | b')' | b'#' | b'%' => out.push(b as char),
            _ => {
                out.push('%');
                out.push(HEX[(b >> 4) as usize] as char);
                out.push(HEX[(b & 15) as usize] as char);
            }
        }
    }
}

/// The length of the bare URL at the start of `s`, 0 when there is none. It ends before anything but printable ASCII, so
/// Japanese text written right after it stays text, and before punctuation that ends a sentence or closes a bracket
/// opened outside it.
fn bare_url(s: &str) -> usize {
    let host = if s.starts_with("https://") {
        8
    } else if s.starts_with("http://") {
        7
    } else {
        return 0;
    };
    let b = s.as_bytes();
    if !b.get(host).is_some_and(u8::is_ascii_alphanumeric) {
        return 0;
    }
    let mut end = host;
    // How many of ( and [ are open.
    let (mut round, mut square) = (0u32, 0u32);
    while let Some(&c) = b.get(end) {
        match c {
            b'"' | b'\'' | b'<' | b'>' | b'`' | b'\\' | b'^' | b'{' | b'}' | b'|' => break,
            b'(' => round += 1,
            b'[' => square += 1,
            b')' if round == 0 => break,
            b']' if square == 0 => break,
            b')' => round -= 1,
            b']' => square -= 1,
            _ if !c.is_ascii_graphic() => break,
            _ => {}
        }
        end += 1;
    }
    while matches!(b[end - 1], b'.' | b',' | b':' | b';' | b'!' | b'?' | b'*' | b'_' | b'~' | b'(' | b'[') {
        end -= 1;
    }
    end
}

/// Writes text, with a link for each bare URL in it.
fn linked(s: &str, out: &mut String) {
    let mut last = 0;
    let mut from = 0;
    while let Some(found) = s[from..].find("http") {
        let at = from + found;
        let inside = s[..at].ends_with(|c: char| c.is_ascii_alphanumeric());
        let len = if inside { 0 } else { bare_url(&s[at..]) };
        if len == 0 {
            from = at + 4;
            continue;
        }
        escape(&s[last..at], out);
        out.push_str("<a href=\"");
        write_url(&s[at..at + len], out);
        out.push_str("\">");
        escape(&s[at..at + len], out);
        out.push_str("</a>");
        last = at + len;
        from = last;
    }
    escape(&s[last..], out);
}

// ---------- WebAssembly interface (no imports; the glue is src/markdown.ts) ----------
//
// The host allocates the UTF-8 input with `alloc`, calls `render`, reads the output, then frees both with `dealloc`
// and `free_output`. Every buffer is a boxed slice, so freeing it with its length releases exactly what was allocated.

/// A buffer of `len` bytes for the host to write input into.
#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()) as *mut u8
}

/// Frees a buffer from `alloc`.
///
/// # Safety
/// `ptr` and `len` must be a pointer `alloc(len)` returned, not freed yet.
#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)));
}

/// Renders the `len` bytes at `ptr` (UTF-8; invalid sequences become U+FFFD) and returns the output's
/// `(len << 32) | ptr`. The host frees the output with `free_output(ptr, len)`.
///
/// # Safety
/// `ptr` and `len` must describe readable memory, such as a buffer from `alloc(len)`.
#[no_mangle]
pub unsafe extern "C" fn render(ptr: *const u8, len: usize) -> u64 {
    let md = String::from_utf8_lossy(std::slice::from_raw_parts(ptr, len));
    let html = to_html(&md).into_boxed_str();
    let out_len = html.len();
    let out_ptr = Box::into_raw(html) as *mut u8;
    ((out_len as u64) << 32) | out_ptr as usize as u64
}

/// Frees an output of `render`.
///
/// # Safety
/// `ptr` and `len` must be an output `render` returned, not freed yet.
#[no_mangle]
pub unsafe extern "C" fn free_output(ptr: *mut u8, len: usize) {
    drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len) as *mut str));
}

#[cfg(test)]
mod cjk_tests;

#[cfg(test)]
mod tests {
    use super::{is_safe, to_html, write_url};

    fn safe_url(url: &str) -> Option<String> {
        let mut out = String::new();
        write_url(url, &mut out);
        is_safe(url).then_some(out)
    }

    #[test]
    fn breaks_are_br_without_newline() {
        assert_eq!(to_html("a\nb"), "<p>a<br>b</p>\n");
        assert_eq!(to_html("a  \nb"), "<p>a<br>b</p>\n");
        assert_eq!(to_html("a\\\nb"), "<p>a<br>b</p>\n");
        assert_eq!(to_html("```\na\nb\n```"), "<pre><code>a\nb\n</code></pre>\n");
    }

    #[test]
    fn tildes() {
        assert_eq!(to_html("10~20人、30~40人"), "<p>10~20人、30~40人</p>\n");
        assert_eq!(to_html("~~x~~"), "<p><del>x</del></p>\n");
        assert_eq!(to_html("~a **b**~"), "<p>~a <strong>b</strong>~</p>\n");
    }

    #[test]
    fn check_lists() {
        assert_eq!(
            to_html("- [x] 済み\n- [ ] まだ"),
            "<ul>\n<li><input type=\"checkbox\" disabled checked> 済み</li>\n<li><input type=\"checkbox\" disabled> まだ</li>\n</ul>\n"
        );
        assert_eq!(to_html("[x] 済み"), "<p>[x] 済み</p>\n");
    }

    #[test]
    fn bare_urls() {
        let link = |md: &str, before: &str, url: &str, after: &str| {
            assert_eq!(to_html(md), format!("<p>{before}<a href=\"{url}\">{url}</a>{after}</p>\n"), "{md:?}");
        };
        link("https://example.com/です", "", "https://example.com/", "です");
        link("詳しくはhttps://example.com/a_b_c?x=1、または", "詳しくは", "https://example.com/a_b_c?x=1", "、または");
        link("（https://example.com）", "（", "https://example.com", "）");
        link("(https://example.com/a(b)).", "(", "https://example.com/a(b)", ").");
        link("https://example.com/?a=1&b=2", "", "https://example.com/?a=1&amp;b=2", "");
        link("**https://example.com**", "<strong>", "https://example.com", "</strong>");
        link("https://example.com/~me/", "", "https://example.com/~me/", "");
        for text in ["https://です", "xhttps://example.com", "http", "https://", "info@example.com", "javascript:x"] {
            assert_eq!(to_html(text), format!("<p>{text}</p>\n"));
        }
        assert_eq!(to_html("[https://a.example](https://b.example)"), "<p><a href=\"https://b.example\">https://a.example</a></p>\n");
        assert_eq!(to_html("[https://a.example](javascript:x)"), "<p>https://a.example</p>\n");
        assert_eq!(to_html("`https://a.example`"), "<p><code>https://a.example</code></p>\n");
        assert_eq!(to_html("```\nhttps://a.example\n```"), "<pre><code>https://a.example\n</code></pre>\n");
        assert_eq!(to_html("<https://a.example>"), "<p><a href=\"https://a.example\">https://a.example</a></p>\n");
    }

    #[test]
    fn email_autolink_gets_mailto_once() {
        assert_eq!(
            to_html("<foo@bar.example>"),
            "<p><a href=\"mailto:foo@bar.example\">foo@bar.example</a></p>\n"
        );
        let html = to_html("[x](mailto:a@b.c)");
        assert!(html.contains("href=\"mailto:a@b.c\""), "{html}");
        assert!(!html.contains("mailto:mailto:"), "{html}");
    }

    #[test]
    fn safe_url_matches_ts() {
        let same = |u: &str| assert_eq!(safe_url(u).as_deref(), Some(u), "{u:?}");
        assert_eq!(safe_url("https://example.com/?a=1&b='").as_deref(), Some("https://example.com/?a=1&amp;b=&#39;"));
        same(":x");
        assert_eq!(safe_url("/お知らせ").as_deref(), Some("/%E3%81%8A%E7%9F%A5%E3%82%89%E3%81%9B"));
        assert_eq!(safe_url("a\"b c").as_deref(), Some("a%22b%20c"));
        same("%41");
        same("tel:+81");
        same("mailto:x@y");
        same("1http:x");
        same("./a:b");
        for u in [
            "javascript:x",
            "JaVaScRiPt:x",
            " javascript:x",
            "java\tscript:x",
            "\u{80}javascript:x",
            "data:x",
            "vbscript:x",
            "file:///x",
        ] {
            assert_eq!(safe_url(u), None, "{u:?}");
        }
    }

    #[test]
    fn unsafe_links_and_images() {
        assert_eq!(to_html("[x](javascript:alert(1))"), "<p>x</p>\n");
        assert_eq!(to_html("![a <b](javascript:x)"), "<p>a &lt;b</p>\n");
        assert_eq!(to_html("[x](javascript&colon;alert(1))"), "<p>x</p>\n");
    }

    #[test]
    fn escapes_wherever_they_stand() {
        let plain = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;");
        for c in ['&', '<', '>', '"', '\'', '%', '#', '=', '?', '!', '日', 'a'] {
            for before in 0..20 {
                for after in 0..10 {
                    let s = format!("{}{c}{}{c}", "x".repeat(before), "あ".repeat(after));
                    let mut out = String::new();
                    super::escape(&s, &mut out);
                    assert_eq!(out, plain(&s));
                }
            }
        }
    }

    #[test]
    fn no_link_inside_a_link() {
        assert_eq!(to_html("[a <b@c.d> e](https://x.example)"), "<p><a href=\"https://x.example\">a b@c.d e</a></p>\n");
        // The outer one is not written, so the inner one may be.
        assert_eq!(to_html("[<b@c.d>](javascript:x)"), "<p><a href=\"mailto:b@c.d\">b@c.d</a></p>\n");
    }

    #[test]
    fn raw_html_is_text() {
        assert_eq!(to_html("<b>x</b>"), "<p>&lt;b&gt;x&lt;/b&gt;</p>\n");
        assert!(!to_html("<div>x</div>").contains("<div"));
    }

    #[test]
    fn table_shape() {
        assert_eq!(
            to_html("| a | b |\n|:-|-:|\n| 1 | 2 |"),
            "<table>\n<thead>\n<tr>\n<th align=\"left\">a</th>\n<th align=\"right\">b</th>\n</tr>\n</thead>\n<tbody><tr>\n<td align=\"left\">1</td>\n<td align=\"right\">2</td>\n</tr>\n</tbody></table>\n"
        );
        assert_eq!(
            to_html("| a | b |\n|---|---|"),
            "<table>\n<thead>\n<tr>\n<th>a</th>\n<th>b</th>\n</tr>\n</thead>\n</table>\n"
        );
    }

    #[test]
    fn code_blocks_keep_their_text_as_marked() {
        assert_eq!(to_html("```\n```"), "<pre><code></code></pre>\n");
        assert_eq!(to_html("~~~\n~~~"), "<pre><code></code></pre>\n");
        assert_eq!(to_html("```js\n```"), "<pre><code class=\"language-js\"></code></pre>\n");
        assert_eq!(to_html("```\n\n```"), "<pre><code>\n</code></pre>\n");
        assert_eq!(to_html("```\na\n\n```"), "<pre><code>a\n\n</code></pre>\n");
        assert_eq!(to_html("    a\n"), "<pre><code>a\n</code></pre>\n");
        assert_eq!(to_html("    a\n    b"), "<pre><code>a\nb\n</code></pre>\n");
        assert_eq!(to_html("```\na"), "<pre><code>a\n</code></pre>\n");
    }

    #[test]
    fn image_alt_keeps_single_tildes() {
        assert_eq!(to_html("![~a~](x)"), "<p><img src=\"x\" alt=\"~a~\" loading=\"lazy\"></p>\n");
        assert_eq!(to_html("![~~a~~](x)"), "<p><img src=\"x\" alt=\"a\" loading=\"lazy\"></p>\n");
    }

    #[test]
    fn image_alt_plain_text_and_entities() {
        assert_eq!(
            to_html("![a **b**](/x.png \"t\")"),
            "<p><img src=\"/x.png\" alt=\"a b\" title=\"t\" loading=\"lazy\"></p>\n"
        );
        assert_eq!(to_html("&copy;"), "<p>©</p>\n");
        assert_eq!(to_html(""), "");
    }
}
