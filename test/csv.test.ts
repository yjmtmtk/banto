import assert from "node:assert/strict";
import { test } from "node:test";
import { parse as csvParse } from "csv-parse/sync";
import iconv from "iconv-lite";
import Papa from "papaparse";
import { cellText, cellValue, CsvReader, csvLine, delimiterOf, encode, encodingOf, headingsOf, number, pieces, rowsOf, Unread } from "../src/csv.ts";
import type { Field } from "../src/types.ts";

// Two well-known libraries say what is right. They are only here, never in Obanto itself.
const read = (text: string, delimiter = ",", cut = text.length) => {
  const reader = new CsvReader(delimiter);
  const rows = [];
  for (let i = 0; i < text.length; i += cut) rows.push(...reader.push(text.slice(i, i + cut)));
  return [...rows, ...reader.push("", true)];
};
const cells = (text: string, delimiter?: string, cut?: number) => read(text, delimiter, cut).map((r) => r.cells);
const papa = (text: string, delimiter = ",") => Papa.parse<string[]>(text, { delimiter, newline: undefined, skipEmptyLines: false }).data.filter((r) => r.length > 1 || r[0] !== "");
const other = (text: string, delimiter = ",") => csvParse(text, { delimiter, relax_column_count: true, skip_empty_lines: true, record_delimiter: ["\r\n", "\n", "\r"] }) as string[][];
/** The same pseudo-random numbers on every run. */
const dice = (seed: number) => (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0), Math.floor((seed / 2 ** 32) * n));

test("awkward files read the same as with well-known libraries", () => {
  for (const text of [
    "a,b\r\n1,2\r\n", "a,b\n1,2", 'a,"b,c"\n"x ""y"" z",2\n', '"line\nbreak",b\r\n"c\r\nd",e', ",,\n,x,", '"","",""\n', "a\rb\rc", '日本,"東京都,港区"\n「引用」,"改""行\nあり"',
    'a,"b"\n\n\nc,d\n', "one\n", '"a"', '"a",', ",", 'a,b\n1,"2"\n3,4\r\n',
  ]) {
    assert.deepEqual(cells(text), other(text), JSON.stringify(text));
    // Papa Parse expects the same line break all through a file.
    if (!(text.includes("\r\n") && /[^\r]\n/.test(text))) assert.deepEqual(cells(text), papa(text), JSON.stringify(text));
  }
});

test("random tables survive being written and read, by us and by the libraries, however the text is cut", () => {
  const roll = dice(20261223);
  const bits = ["a", "日本", ",", '"', '""', "\n", "\r\n", "\r", " ", ";", "\t", "'", "=1", "𠮷", "🎆", "0", "-", ""];
  for (let round = 0; round < 1500; round++) {
    const width = 2 + roll(4);
    const table = Array.from({ length: 1 + roll(6) }, () => Array.from({ length: width }, () => Array.from({ length: roll(6) }, () => bits[roll(bits.length)]).join("")));
    const delimiter = [",", "\t", ";"][roll(3)]!;
    const text = table.map((r) => csvLine(r, delimiter)).join("");
    const cut = 1 + roll(9);
    assert.deepEqual(cells(text, delimiter, cut), table);
    assert.deepEqual(papa(text, delimiter), table);
    assert.deepEqual(other(text, delimiter), table);
    // And what a library writes.
    assert.deepEqual(cells(Papa.unparse(table, { delimiter, newline: roll(2) ? "\n" : "\r\n" }), delimiter, cut), table);
  }
});

test("broken text reads as the library reads it, or says which line is wrong", () => {
  const roll = dice(7);
  const bits = ["a", ",", "\n", "\r\n", "b ", "1"];
  for (let round = 0; round < 1500; round++) {
    const text = Array.from({ length: roll(30) }, () => bits[roll(bits.length)]).join("");
    assert.deepEqual(cells(text, ",", 1 + roll(5)), other(text), JSON.stringify(text));
  }
  assert.deepEqual(cells('5" pipe,a"b\n'), [['5" pipe', 'a"b']]);
  assert.throws(() => read('a,b\n1,"2\n3,4\n'), /line 2 never closes/);
  assert.deepEqual(read('h\n"a\nb",1\n\nlast,2').map((r) => r.line), [1, 2, 5]);
});

test("the encoding and the delimiter are found, and Shift_JIS is written as iconv writes it", async () => {
  const text = "氏名,備考\r\n髙橋 ①㈱,ｶﾅ～−¥\r\n表示,ソ能十\r\n";
  const all = async (bytes: Uint8Array, delimiter = ",") => {
    const encoding = await encodingOf(pieces(bytes));
    const rows = [];
    // Pieces that cut characters in half.
    async function* cut() { for (let i = 0; i < bytes.length; i += 3) yield bytes.slice(i, i + 3); }
    for await (const part of rowsOf(cut(), encoding, delimiter)) rows.push(...part.map((r) => r.cells));
    return { encoding, rows };
  };
  const wide = text.replace("−", "－").replace("¥", "\\");
  const table = Papa.parse<string[]>(wide.trimEnd()).data;
  assert.deepEqual(await all(iconv.encode(wide, "cp932")), { encoding: "shift_jis", rows: table });
  assert.deepEqual(await all(iconv.encode(wide, "utf8", { addBOM: true })), { encoding: "utf-8", rows: table });
  assert.deepEqual(await all(iconv.encode(wide, "utf16le", { addBOM: true })), { encoding: "utf-16le", rows: table });
  assert.deepEqual(Buffer.from(encode(text, "shift_jis")), iconv.encode(wide, "cp932"));
  assert.equal(iconv.decode(Buffer.from(encode("〜🎆a", "shift_jis")), "cp932"), "～?a");
  let differ = 0;
  for (let c = 0x80; c < 0x10000; c++) {
    const [own, theirs] = [Buffer.from(encode(String.fromCharCode(c), "shift_jis")), iconv.encode(String.fromCharCode(c), "cp932")];
    // Left out on purpose: characters people made themselves (E000 and up), and two that Windows does not read back.
    if (theirs.length && theirs[0] !== 0x3f && !(c >= 0xe000 && c < 0xf900) && c !== 0x80 && c !== 0x203e && iconv.decode(own, "cp932") !== iconv.decode(theirs, "cp932")) differ++;
  }
  assert.equal(differ, 0);
  assert.equal(delimiterOf("a\tb\tc\n1,2\t3\t4", 1), "\t");
  assert.equal(delimiterOf("a;b\n1,5;2,5", 1), ";");
  assert.equal(delimiterOf("売上一覧\n日付,金額,店", 2), ",");
  assert.deepEqual(headingsOf(["名前", "", "名前", " a\nb "]), ["名前", "#2", "#3", "a b"]);
});

const how = { zone: "Asia/Tokyo" };
const unread = (field: Field, text: string, more = {}) => assert.throws(() => cellValue(field, text, { ...how, ...more }), Unread, text);

test("numbers as people write them", () => {
  for (const [text, value] of [["1,200円", 1200], ["¥1,200", 1200], ["￥１，２００", 1200], ["△1,200", -1200], ["(300)", -300], ["-0.5", -0.5], ["−5", -5], ["$1,234.50", 1234.5], ["1234", 1234], ["3 個", 3], ["1,234,567", 1234567], ["+7", 7], ["12 kg", 12], ["-¥500", -500]] as const) assert.equal(number(text), value, text);
  assert.equal(number("1.200,50", ","), 1200.5);
  for (const text of ["", "1,20", "1.200,50", "12%", "一万", "1-2", "1e5", "03-1234-5678", "1,2,3"]) assert.throws(() => number(text), Unread, text);
});

test("dates and times as people write them, era names included", () => {
  const date: Field = { type: "date" };
  for (const text of ["2026-12-23", "2026/12/23", "2026年12月23日(水)", "２０２６/１２/２３", "20261223", "令和8年12月23日", "R8.12.23", "r8/12/23", "2026/12/23 0:00", "2026-12-23T00:00:00", "23 Dec 2026", "December 23, 2026", "2026.12.23"]) assert.equal(cellValue(date, text, how), "2026-12-23", text);
  assert.equal(cellValue(date, "令和元年5月1日", how), "2019-05-01");
  assert.equal(cellValue(date, "S39.10.10", how), "1964-10-10");
  assert.equal(cellValue(date, "H1/1/8", how), "1989-01-08");
  assert.equal(cellValue(date, "02/03/2026", { ...how, dates: "dmy" }), "2026-03-02");
  assert.equal(cellValue(date, "02/03/2026", { ...how, dates: "mdy" }), "2026-02-03");
  for (const text of ["02/03/2026", "12/23", "12月23日", "2026-02-30", "2026/12/23 10:00", "来週", "46379"]) unread(date, text);
  const time: Field = { type: "datetime" };
  for (const text of ["2026/12/23 9:30", "2026-12-23T09:30", "2026年12月23日 9時30分", "令和8年12月23日 午前9:30", "2026-12-23T00:30:00Z", "2026/12/23(水) 9:30 AM"]) assert.equal(cellValue(time, text, how), "2026-12-23T00:30:00.000Z", text);
  assert.equal(cellValue(time, "2026/12/23 午後3時", how), "2026-12-23T06:00:00.000Z");
  for (const text of ["2026/12/23 25:00", "2026/12/23 昼", "2026/12/23 午後12:30"]) unread(time, text);
});

test("other cells: zeros in front stay, labels work, lists split", () => {
  assert.equal(cellValue({ type: "text" }, " 0901234567 ", how), "0901234567");
  assert.equal(cellValue({ type: "text" }, "'=1+1", how), "=1+1");
  assert.equal(cellValue({ type: "text" }, "'90s", how), "'90s");
  const state: Field = { type: "select", options: ["draft", "done"], labels: { draft: "下書き", done: "完了" } };
  assert.equal(cellValue(state, "完了", how), "done");
  assert.equal(cellValue(state, "Draft", how), "draft");
  unread(state, "済");
  assert.deepEqual(cellValue({ ...state, multiple: true } as Field, "完了、下書き", how), ["done", "draft"]);
  assert.deepEqual([cellValue({ type: "boolean" }, "○", how), cellValue({ type: "boolean" }, "いいえ", how)], [true, false]);
  unread({ type: "boolean" }, "多分");
});

test("what we write cannot run as a formula, and reads back the same", () => {
  const text: Field = { type: "text" };
  for (const value of ['=HYPERLINK("http://x")', "+81-90-1234-5678", "@SUM(A1)", "-1+2", "-abc"]) {
    assert.equal(cellText(text, value, how.zone), `'${value}`);
    assert.equal(cellValue(text, cellText(text, value, how.zone), how), value);
  }
  assert.equal(cellText({ type: "number" }, -1200, how.zone), "-1200");
  assert.equal(cellText(text, "-5", how.zone), "-5");
  assert.equal(cellText({ type: "datetime" }, "2026-12-23T00:30:00.000Z", how.zone), "2026-12-23 09:30");
  assert.equal(cellText({ type: "select", options: ["a"], labels: { a: "甲" } }, "a", how.zone), "甲");
});
