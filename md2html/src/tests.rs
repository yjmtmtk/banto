use crate::write::write;

pub fn to_html(markdown: &str) -> String {
    String::from_utf16(&write::<false>(markdown.encode_utf16().collect())).unwrap()
}

/// The examples of the CommonMark specification and of GitHub's additions to it, all of them.
#[test]
fn specifications() {
    let mut count = 0;
    let mut wrong = Vec::new();
    for file in [include_str!("../testdata/spec/commonmark.txt"), include_str!("../testdata/spec/gfm.txt")] {
        let fence = "`".repeat(32);
        for example in file.split(&format!("{fence} example")).skip(1) {
            let example = example.split_once('\n').unwrap().1.split_once(&fence).unwrap().0.replace('→', "\t");
            let (markdown, html) = example.split_once("\n.\n").unwrap_or_else(|| ("", example.strip_prefix(".\n").unwrap()));
            let markdown = format!("{markdown}\n");
            let got = String::from_utf16(&write::<true>(markdown.encode_utf16().collect())).unwrap();
            count += 1;
            if got != html {
                wrong.push(format!("{markdown}\n--- expected\n{html}\n--- got\n{got}"));
            }
        }
    }
    assert!(wrong.is_empty(), "{} of {count} differ:\n{}", wrong.len(), wrong.join("\n==========\n"));
    assert_eq!(count, 652 + 12);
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
fn unsafe_links_and_images() {
    assert_eq!(to_html("[x](javascript:alert(1))"), "<p>x</p>\n");
    assert_eq!(to_html("![a <b](javascript:x)"), "<p>a &lt;b</p>\n");
    assert_eq!(to_html("[x](javascript&colon;alert(1))"), "<p>x</p>\n");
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
fn code_blocks_keep_their_text() {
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

#[test]
fn what_stands_before_a_text_does_not_count() {
    // The `>` is no neighbour of the `*`, nor is whatever the line was copied behind.
    assert_eq!(to_html(">*(a)*b"), "<blockquote>\n<p>*(a)*b</p>\n</blockquote>\n");
    assert_eq!(to_html(">*(a)* b"), "<blockquote>\n<p><em>(a)</em> b</p>\n</blockquote>\n");
    assert_eq!(to_html("*#*\n y"), "<p><em>#</em><br>y</p>\n");
}

#[test]
fn a_table_right_below_a_line() {
    let table = to_html("| a | b |\n|---|---|\n| 1 | 2 |");
    assert_eq!(to_html("Prices:\n| a | b |\n|---|---|\n| 1 | 2 |"), format!("<p>Prices:</p>\n{table}"));
}

#[test]
fn an_empty_box() {
    let list = "<ul>\n<li><input type=\"checkbox\" disabled> </li>\n</ul>\n";
    for markdown in ["- [ ]", "- [ ] ", "- [ ]\n"] {
        assert_eq!(to_html(markdown), list, "{markdown:?}");
    }
    assert_eq!(to_html("- [ ]x"), "<ul>\n<li>[ ]x</li>\n</ul>\n");
}

#[test]
fn a_rule_right_below_a_definition() {
    assert_eq!(to_html("[a]: /b\n---\n[a]"), "<hr>\n<p><a href=\"/b\">a</a></p>\n");
}
