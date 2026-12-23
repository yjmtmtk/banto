import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { toHtml } from "../src/markdown.ts";
import "../src/node.ts";

// The renderer has its own tests in md2html/ (cargo test). These check the module that is in the repository.

test("articles from femtocms come out as they did there", () => {
  const { items: bodies } = JSON.parse(readFileSync(new URL("./fixtures/markdown-bodies.json", import.meta.url), "utf8")) as { items: { name: string; markdown: string; html: string }[] };
  assert.equal(bodies.length, 16);
  for (const { name, markdown, html } of bodies) assert.equal(toHtml(markdown).replaceAll(' loading="lazy"', ""), html, name);
});

test("check lists show as boxes that cannot be pressed", () => {
  assert.equal(
    toHtml("- [ ] Wash\n- [x] **Dye**\n  - [X] Twice").replace(/\n/g, ""),
    '<ul><li><input type="checkbox" disabled> Wash</li><li><input type="checkbox" disabled checked> <strong>Dye</strong><ul><li><input type="checkbox" disabled checked> Twice</li></ul></li></ul>',
  );
});

test("Japanese: emphasis next to brackets, and a bare URL ends where the sentence goes on", () => {
  assert.equal(toHtml("会場は**「体験工房」**です"), "<p>会場は<strong>「体験工房」</strong>です</p>\n");
  assert.equal(toHtml("https://example.com/です"), '<p><a href="https://example.com/">https://example.com/</a>です</p>\n');
});

test("what the documents promise: raw HTML is text, links run nothing, and tables keep their alignment", () => {
  const html = toHtml("# Title\n\nx <script>x</script> [a](javascript:alert(1)) ~~old~~\nnext\n\n![p](/files/file_x)\n\n| a | b |\n|---|--:|\n| 1 | 2 |\n\n> quote\n\n1. one\n\n---\n\nhttps://example.com");
  assert.ok(html.includes("&lt;script&gt;") && !/<script|javascript:/.test(html), html);
  for (const part of ["<h1>Title</h1>", "<del>old</del><br>", '<img src="/files/file_x" alt="p" loading="lazy">', '<td align="right">2</td>', "<blockquote>", "<ol>\n<li>one", "<hr>", '<a href="https://example.com">']) assert.ok(html.includes(part), part);
});

test("a link inside a link is only text, so the outer link stays whole", () => {
  assert.equal(toHtml("[write to <a@example.com> now](https://example.com/)"), '<p><a href="https://example.com/">write to a@example.com now</a></p>\n');
});

test("text made to stall it does not", () => {
  const started = performance.now();
  for (const part of ["http://a(", ">", "[", "*a ", "http", "- "]) toHtml(part.repeat(50_000));
  assert.ok(performance.now() - started < 3000);
});
