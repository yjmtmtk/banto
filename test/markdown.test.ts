import assert from "node:assert/strict";
import { test } from "node:test";
import { toHtml } from "../src/markdown.ts";

test("check lists show as boxes that cannot be pressed", () => {
  assert.equal(
    toHtml("- [ ] Wash\n- [x] **Dye**\n  - [X] Twice\n- [link](/a)\n- [ ]"),
    '<ul><li><input type="checkbox" disabled> Wash</li><li><input type="checkbox" disabled checked> <strong>Dye</strong><ul><li><input type="checkbox" disabled checked> Twice</li></ul></li><li><a href="/a">link</a></li><li>[ ]</li></ul>',
  );
});

test("what the documents promise: raw HTML is text, and links run nothing", () => {
  const html = toHtml("# Title\n\n<script>x</script> [a](javascript:alert(1)) ~~old~~\nnext\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n> quote\n\n1. one\n\n---\n\nhttps://example.com");
  assert.ok(html.includes("&lt;script&gt;") && !/<script|javascript:/.test(html), html);
  for (const part of ["<h1>Title</h1>", "<del>old</del><br>", "<td>1</td>", "<blockquote>", "<ol><li>one", "<hr>", '<a href="https://example.com">']) assert.ok(html.includes(part), part);
});
