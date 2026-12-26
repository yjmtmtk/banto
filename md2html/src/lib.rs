//! md2html: Obanto's Markdown renderer. It reads CommonMark 0.31.2 with GitHub's tables, check lists and `~~struck~~`,
//! and the amendment that lets emphasis stand beside Chinese, Japanese and Korean text
//! (https://github.com/tats-u/markdown-cjk-friendly). Written from those specifications, without any library.
//!
//! Anyone may have written the text, so the time it takes grows with its length and no faster. Whatever could be looked
//! for again and again (the end of a comment, a run of backticks, an opening `*`) is remembered once it was not found, and
//! three things have a limit: how deep blocks stand in each other, what references may add, and what tables may fill up.
//!
//! The crate is compiled to WebAssembly and committed as src/md2html.wasm. After changing it, rebuild that file with
//! `npm run md2html`.

mod blocks;
mod chars;
mod html;
mod inline;
mod links;
mod tables;
mod wasm;
mod write;

#[cfg(test)]
mod cjk_tests;
#[cfg(test)]
mod tests;
