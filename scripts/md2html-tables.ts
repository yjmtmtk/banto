/**
 * Writes md2html/src/tables.rs: the named characters of the HTML standard and what Unicode counts as punctuation.
 * Only when a newer list is wanted: node scripts/md2html-tables.ts entities.json
 * (from https://html.spec.whatwg.org/entities.json; Unicode comes with Node.js).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const from = process.argv[2];
if (!from) {
  console.error("Usage: node scripts/md2html-tables.ts entities.json (from https://html.spec.whatwg.org/entities.json)");
  process.exit(1);
}
const list = Object.entries(JSON.parse(readFileSync(from, "utf8")) as Record<string, { characters: string }>)
  .filter(([name]) => name.endsWith(";"))
  .map(([name, { characters }]) => ({ name: name.slice(1, -1), characters }))
  .sort((a, b) => (a.name < b.name ? -1 : 1));

/** Every name with its length before it and its characters after it, and where each begins. */
let bytes = 0;
const starts: number[] = [];
let words = "";
for (const { name, characters } of list) {
  starts.push(bytes);
  bytes += 1 + name.length + Buffer.byteLength(characters);
  words += `\\x${name.length.toString(16).padStart(2, "0")}${name}`;
  for (const char of characters) words += `\\u{${char.codePointAt(0)!.toString(16)}}`;
}
starts.push(bytes);

const ranges: [number, number][] = [];
for (let code = 0x80; code <= 0x10ffff; code++) {
  if ((code >= 0xd800 && code < 0xe000) || !/[\p{P}\p{S}]/u.test(String.fromCodePoint(code))) continue;
  const last = ranges.at(-1);
  if (last && last[1] === code - 1) last[1] = code;
  else ranges.push([code, code]);
}

const lines = (items: string[], width: number) => {
  let out = "";
  for (let i = 0; i < items.length; i += width) out += `    ${items.slice(i, i + width).join(", ")},\n`;
  return out;
};
const hex = (n: number) => `0x${n.toString(16)}`;
writeFileSync(
  fileURLToPath(new URL("../md2html/src/tables.rs", import.meta.url)),
  `// Written by scripts/md2html-tables.ts. Do not edit.

/// Where each entry of \`ENTITIES\` begins, and where the last one ends. The entries are in the order of their names.
#[rustfmt::skip]
pub static ENTITY_STARTS: [u16; ${starts.length}] = [
${lines(starts.map(String), 20)}];

/// The named characters of HTML: the length of a name, the name, what it stands for.
pub static ENTITIES: &str = "${words}";

/// Punctuation and symbols (categories P and S) of Unicode ${process.versions.unicode} beyond ASCII, first and last.
#[rustfmt::skip]
pub static PUNCTUATION: [(u32, u32); ${ranges.length}] = [
${lines(ranges.map(([a, b]) => `(${hex(a)}, ${hex(b)})`), 6)}];
`,
);
