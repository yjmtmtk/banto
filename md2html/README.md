# md2html

Turns Markdown into HTML. Written in Rust, compiled to `src/md2html.wasm`, which is in the repository: using, testing and deploying Banto never needs Rust.

It comes from [femtocms](https://github.com/yjmtmtk/femtocms) (`worker/md2html`, MIT, [LICENSE](LICENSE)). Parsing is done by [pulldown-cmark](https://github.com/pulldown-cmark/pulldown-cmark) 0.13.6 (MIT, [LICENSE](vendor/pulldown-cmark/LICENSE)) with a patch for emphasis next to Chinese, Japanese and Korean text, described in [vendor/README.md](vendor/README.md). The test cases in `testdata/cjk-friendly` are from [markdown-cjk-friendly](https://github.com/tats-u/markdown-cjk-friendly) ([LICENSE](testdata/cjk-friendly/LICENSE)).

Banto adds check lists, links for bare URLs that stop at Japanese text, and `loading="lazy"` on images.

After changing it:

```sh
cd md2html && rustup toolchain install && cargo test
cd .. && npm run md2html              # writes src/md2html.wasm
npm run md2html -- --check            # tells whether that file is what the source builds
```
