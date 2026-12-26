# md2html

Turns Markdown into HTML. Written in Rust without any library, compiled to `src/md2html.wasm`, which is in the repository: using, testing and deploying Obanto never needs Rust.

It reads [CommonMark 0.31.2](https://spec.commonmark.org/0.31.2/), the tables, check lists and `~~struck~~` of [GitHub](https://github.github.com/gfm/), and the [amendment](https://github.com/tats-u/markdown-cjk-friendly) that lets emphasis stand beside Chinese, Japanese and Korean text. What it writes differs from the examples there on purpose: raw HTML is text, links that run scripts are dropped, every line break is `<br>`, bare URLs are links that stop at Japanese text, and images have `loading="lazy"`.

| File | What it does |
|---|---|
| `blocks.rs` | takes a text apart into paragraphs, lists, tables and so on |
| `inline.rs`, `links.rs`, `html.rs` | take a paragraph apart into emphasis, links, code and raw HTML |
| `write.rs` | writes the HTML |
| `chars.rs`, `tables.rs` | what a character counts as; `scripts/md2html-tables.ts` writes the second |
| `wasm.rs` | the way in and out, for `src/markdown.ts` |

Two things keep it fast. Text goes in and out as UTF-16, as JavaScript holds it, because converting it took nearly as long as rendering. And long parts without any mark are passed over 16 characters at a time (`Set::next`). The time grows with the length of the text and no faster, whatever is in it: when you add something that looks ahead, make sure it does not look at the same part again and again.

After changing it:

```sh
cd md2html && rustup toolchain install && cargo test
cd .. && npm run md2html              # writes src/md2html.wasm
npm run md2html -- --check            # tells whether that file is what the source builds
```

`testdata/spec` has the examples of the CommonMark specification (by John MacFarlane, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)) and those of GitHub's version for tables, check lists and `~~` (same license). `testdata/cjk-friendly` has the test cases of markdown-cjk-friendly ([LICENSE](testdata/cjk-friendly/LICENSE)). `src/cjk_tests.rs` is from [femtocms](https://github.com/yjmtmtk/femtocms) ([LICENSE](LICENSE)). None of them is part of what is built.
