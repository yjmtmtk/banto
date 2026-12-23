import { fail } from "./errors.ts";
import { isDate, normalizeDateTime } from "./time.ts";
import type { Field } from "./types.ts";

/**
 * Reads and writes CSV: the text, and what the text means. Knows nothing of records.
 * Files come out of Excel and older systems, so it takes what they write: Shift_JIS, "1,200円", 令和8年12月23日.
 * What could mean two things is refused and named, never guessed.
 */
export interface CsvRow {
  /** Where it starts in the file, counted from 1. Cells may hold line breaks, so this is not the number of the row. */
  line: number;
  cells: string[];
}
export type Encoding = "utf-8" | "utf-16le" | "shift_jis";
export const DELIMITERS = [",", "\t", ";", "|"];
/** A quote that never closes would otherwise swallow the rest of the file into memory. */
const ROW_MAX = 2_000_000;

/** Takes the text in pieces and gives back the rows that are complete. Empty lines are left out. */
export class CsvReader {
  private rest = "";
  private line = 1;
  private readonly delimiter: string;

  constructor(delimiter = ",") {
    this.delimiter = delimiter;
  }

  push(piece: string, last = false): CsvRow[] {
    const text = this.rest + piece;
    const { delimiter } = this;
    const rows: CsvRow[] = [];
    // Looking for one of three characters each time is slow in long cells, so remember where each comes next.
    let [comma, feed, back] = [-2, -2, -2];
    const next = (from: number) => {
      if (comma !== -1 && comma < from) comma = text.indexOf(delimiter, from);
      if (feed !== -1 && feed < from) feed = text.indexOf("\n", from);
      if (back !== -1 && back < from) back = text.indexOf("\r", from);
      let end = text.length;
      if (comma !== -1) end = comma;
      if (feed !== -1 && feed < end) end = feed;
      if (back !== -1 && back < end) end = back;
      return end;
    };
    let start = 0;
    row: while (start < text.length) {
      const cells: string[] = [];
      let breaks = 0;
      let at = start;
      for (;;) {
        let value = "";
        if (text[at] === '"') {
          let close = at + 1;
          let doubled = false;
          for (;;) {
            close = text.indexOf('"', close);
            // Whether a quote at the very end closes the cell depends on what comes next.
            if (close === -1 || (close === text.length - 1 && !last)) {
              if (!last) break row;
              return fail("invalid", `The quote that opens on line ${this.line + breaks} never closes`, "A cell with quotes in it has them doubled, and is in quotes itself.");
            }
            if (text[close + 1] !== '"') break;
            doubled = true;
            close += 2;
          }
          value = text.slice(at + 1, close);
          for (let n = value.indexOf("\n"); n !== -1; n = value.indexOf("\n", n + 1)) breaks++;
          if (doubled) value = value.replaceAll('""', '"');
          at = close + 1;
        }
        const end = next(at);
        value = value ? value + text.slice(at, end) : text.slice(at, end);
        cells.push(value);
        at = end;
        if (at < text.length && text[at] === delimiter) {
          at++;
          continue;
        }
        // The other half of a line break may come with the next piece.
        if (!last && (at === text.length || (text[at] === "\r" && at + 1 === text.length))) break row;
        if (at < text.length) at += text[at] === "\r" && text[at + 1] === "\n" ? 2 : 1;
        break;
      }
      if (cells.length > 1 || cells[0] !== "") rows.push({ line: this.line, cells });
      this.line += breaks + 1;
      start = at;
    }
    this.rest = text.slice(start);
    if (this.rest.length > ROW_MAX) fail("invalid", `The row on line ${this.line} does not end`, "A quote that opens there may never close, or this is not CSV.");
    return rows;
  }
}

export type Pieces = AsyncIterable<Uint8Array>;

/** The content of a file, a piece at a time. Stopping early lets go of the file. */
export async function* pieces(stream: ReadableStream | Uint8Array): Pieces {
  if (stream instanceof Uint8Array) return void (yield stream);
  const reader = (stream as ReadableStream<Uint8Array>).getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** Reads the whole file once: the first bytes may be plain ASCII and the names only come later. */
export async function encodingOf(bytes: Pieces): Promise<Encoding> {
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  let first = true;
  try {
    for await (const piece of bytes) {
      if (first && piece[0] === 0xff && piece[1] === 0xfe) return "utf-16le";
      first = false;
      utf8.decode(piece, { stream: true });
    }
    utf8.decode();
    return "utf-8";
  } catch (e) {
    if (e instanceof TypeError) return "shift_jis";
    throw e;
  }
}

export async function* rowsOf(bytes: Pieces, encoding: Encoding, delimiter: string): AsyncIterable<CsvRow[]> {
  const decoder = new TextDecoder(encoding);
  const reader = new CsvReader(delimiter);
  for await (const piece of bytes) yield reader.push(decoder.decode(piece, { stream: true }));
  yield reader.push(decoder.decode(), true);
}

/** The one that splits the headings into the most cells. */
export function delimiterOf(sample: string, heading: number): string {
  const width = (delimiter: string) => {
    const reader = new CsvReader(delimiter);
    let rows: CsvRow[] = [];
    try {
      rows = reader.push(sample);
    } catch {
      return 0;
    }
    if (!rows.length) rows = new CsvReader(delimiter).push(sample, true);
    return (rows.find((r) => r.line >= heading) ?? rows[0])?.cells.length ?? 0;
  };
  return DELIMITERS.map((d) => [d, width(d)] as const).reduce((a, b) => (b[1] > a[1] ? b : a))[0];
}

/** Names for the columns. Those without a heading, and all of them when the file has none, are called #1, #2 and so on. */
export function headingsOf(cells: string[]): string[] {
  const names = cells.map((c) => c.replace(/\s+/g, " ").trim());
  return names.map((name, i) => (!name || names.indexOf(name) !== i ? `#${i + 1}` : name));
}

// ---- What a cell means ----

export interface Reading {
  zone: string;
  /** How 1/2/2026 is meant. Without it, such a date is refused. */
  dates?: "mdy" | "dmy";
  /** "," for 1.200,50. */
  decimal?: "," | ".";
}
/** Why a cell could not be read. */
export class Unread extends Error {}
const no = (message: string): never => {
  throw new Unread(message);
};

/** Excel runs a cell that begins like this as a formula. What we write gets a ' in front, and what we read loses it. */
const GUARDED = /^'(?='*[=+\-@＝＋－＠\t\r\n].)/s;
const FORMULA = /^'*[=+\-@＝＋－＠\t\r\n]./s;
/** -5 is safe. +81 is not left alone, because Excel would drop the sign. */
const PLAIN_NUMBER = /^-\d+(\.\d+)?$/;

export function number(text: string, decimal: "," | "." = "."): number {
  let t = text.normalize("NFKC").replace(/[\s'’]/g, "").replace(/[−‐–―]/g, "-");
  const negative = /^\(.*\)$/.test(t) || /^[△▲]/.test(t);
  t = t.replace(/^\((.*)\)$/, "$1").replace(/^[△▲]/, "").replace(/^([+-]?)[¥\\$€£]/, "$1").replace(/^([+-]?\d[\d.,]*)(円|[¥\\$€£]|[A-Z]{3}|個|件|人|名|本|枚|台|冊|点|箱|袋|回|泊|時間|分|日|年|歳|kg|g|m|cm|mm|km|l|ml|h)?$/i, "$1");
  if (decimal === ",") t = t.replace(/[.,]/g, (c) => (c === "." ? "," : "."));
  if (!/^[+-]?(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(t)) return no("is not a number");
  const value = Number(t.replaceAll(",", ""));
  return negative ? -value : value;
}

const ERAS: Record<string, number> = { 令和: 2018, R: 2018, 平成: 1988, H: 1988, 昭和: 1925, S: 1925, 大正: 1911, T: 1911, 明治: 1867, M: 1867 };
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** The date at the start of the text, and what comes after it. */
function dated(text: string, dates: Reading["dates"]): { date: string; rest: string } {
  const make = (y: string | number, m: string | number, d: string | number, rest: string) => {
    const date = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    return isDate(date) ? { date, rest: rest.replace(/^\s*\([月火水木金土日](曜日?)?\)/, "").trim() } : no("is not a day of the calendar");
  };
  let m = /^(\d{4})(?:([-/.])(\d{1,2})\2(\d{1,2})|年(\d{1,2})月(\d{1,2})日)(?!\d)(.*)$/s.exec(text);
  if (m) return make(m[1]!, m[3] ?? m[5]!, m[4] ?? m[6]!, m[7]!);
  m = /^(\d{4})(\d{2})(\d{2})(?!\d)(.*)$/s.exec(text);
  if (m) return make(m[1]!, m[2]!, m[3]!, m[4]!);
  m = /^(令和|平成|昭和|大正|明治|[RHSTM])\.?\s*(\d{1,2}|元)(?:([-/.])(\d{1,2})\3(\d{1,2})|年(\d{1,2})月(\d{1,2})日)(?!\d)(.*)$/is.exec(text);
  if (m) return make(ERAS[m[1]!.toUpperCase()]! + (m[2] === "元" ? 1 : Number(m[2])), m[4] ?? m[6]!, m[5] ?? m[7]!, m[8]!);
  m = /^(\d{1,2})(?: |-)([a-z]{3,9})\.?,?(?: |-)(\d{4})(?!\d)(.*)$/is.exec(text);
  const named = m ? [m[1]!, m[2]!, m[3]!, m[4]!] : ((m = /^([a-z]{3,9})\.? (\d{1,2}),? (\d{4})(?!\d)(.*)$/is.exec(text)), m && [m[2]!, m[1]!, m[3]!, m[4]!]);
  if (named) {
    const month = MONTHS.indexOf(named[1]!.slice(0, 3).toLowerCase()) + 1;
    return month ? make(named[2]!, month, named[0]!, named[3]!) : no("is not a date");
  }
  m = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{4})(?!\d)(.*)$/s.exec(text);
  if (m) {
    if (!dates) return no("could be read as two dates. Say dates: mdy or dmy");
    return dates === "mdy" ? make(m[4]!, m[1]!, m[3]!, m[5]!) : make(m[4]!, m[3]!, m[1]!, m[5]!);
  }
  if (/^\d{1,2}([-/.]\d{1,2}|月\d{1,2}日)$/.test(text)) return no("has no year");
  return no("is not a date");
}

function clock(text: string): string {
  const m = /^(午前|午後|AM|PM)?\s*(\d{1,2})(?::(\d{2})(?::(\d{2})(?:\.\d+)?)?|時(?:(\d{1,2})分?)?(?:(\d{1,2})秒)?)\s*(AM|PM)?$/i.exec(text);
  if (!m) return no("has a time that cannot be read");
  const half = (m[1] ?? m[7])?.toUpperCase();
  let hour = Number(m[2]);
  if (half && hour > 12) return no("has a time that cannot be read");
  if (half === "午後" || half === "PM") hour = hour === 12 ? (half === "PM" ? 12 : 24) : hour + 12;
  else if (half && hour === 12) hour = 0;
  const [minute, second] = [Number(m[3] ?? m[5] ?? 0), Number(m[4] ?? m[6] ?? 0)];
  if (hour > 23 || minute > 59 || second > 59) return no("has a time that cannot be read");
  return [hour, minute, second].map((n) => String(n).padStart(2, "0")).join(":");
}

const YES = new Set(["true", "yes", "y", "1", "on", "t", "はい", "有", "あり", "済", "済み", "○", "〇", "◯", "✓", "✔"]);
const NO = new Set(["false", "no", "n", "0", "off", "f", "いいえ", "無", "なし", "未", "×", "✕", "✗", "-"]);

/** Text as it is stored. Spaces around it come from the other system and mean nothing. */
export const plain = (text: string) => text.replace(GUARDED, "").trim();

/** Turns a cell into a value of the field. The field's own rules are checked later, with every other write. */
export function cellValue(field: Field, cell: string, how: Reading): unknown {
  if (field.type === "markdown") return cell.replace(GUARDED, "").replace(/\r\n?/g, "\n");
  const text = plain(cell);
  if ("multiple" in field && field.multiple) return text.split(/[\n;、；]|,(?!\d{3}\b)/).map((t) => t.trim()).filter(Boolean).map((t) => single(field, t, how));
  return single(field, text, how);
}

function single(field: Field, text: string, how: Reading): unknown {
  switch (field.type) {
    case "number":
      return number(text, how.decimal);
    case "boolean": {
      const t = text.normalize("NFKC").toLowerCase();
      return YES.has(t) || YES.has(text) ? true : NO.has(t) || NO.has(text) ? false : no("is neither yes nor no");
    }
    case "date": {
      const { date, rest } = dated(text.normalize("NFKC"), how.dates);
      // Many systems write every date with midnight behind it.
      return !rest || /^[T ]?0{1,2}:00(:00(\.0+)?)?Z?$/.test(rest) ? date : no("has a time, and the field takes only a date");
    }
    case "datetime": {
      const t = text.normalize("NFKC");
      const exact = normalizeDateTime(t, how.zone);
      if (exact) return exact;
      const { date, rest } = dated(t, how.dates);
      return normalizeDateTime(rest ? `${date}T${clock(rest)}` : date, how.zone) ?? no("is not a time");
    }
    case "select": {
      if (field.options.includes(text)) return text;
      const same = (a: string) => a.normalize("NFKC").trim().toLowerCase() === text.normalize("NFKC").toLowerCase();
      return field.options.find((o) => same(field.labels?.[o] ?? "")) ?? field.options.find(same) ?? no(`is none of ${field.options.map((o) => field.labels?.[o] ?? o).join(" / ")}`);
    }
    case "list":
    case "json":
      try {
        return JSON.parse(text);
      } catch {
        return no("is not JSON");
      }
    case "text":
      return text.replace(/\r\n?/g, "\n");
    default:
      return text;
  }
}

// ---- Writing ----

const pad = (n: number) => String(n).padStart(2, "0");
/** A time as people read it, in the time zone of the workspace, without what is always zero. */
function local(iso: string, zone: string): string {
  const p = Object.fromEntries(formatter(zone).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}${p.second === "00" ? "" : `:${pad(Number(p.second))}`}`;
}
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string) {
  const known = formatters.get(zone) ?? new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  formatters.set(zone, known);
  return known;
}

/** What goes into a cell. Reading it again gives the same value. */
export function cellText(field: Field | undefined, value: unknown, zone: string): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value) && field?.type !== "list" && field?.type !== "json") return value.map((v) => cellText(field, v, zone)).join("; ");
  if (typeof value === "object") return JSON.stringify(value);
  if (typeof value === "string" && field?.type === "select") return guard(field.labels?.[value] ?? value);
  if (typeof value === "string" && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value)) return local(value, zone);
  return typeof value === "string" ? guard(value) : String(value);
}
const guard = (text: string) => (FORMULA.test(text) && !PLAIN_NUMBER.test(text) ? `'${text}` : text);

export const csvLine = (cells: string[], delimiter = ",") =>
  `${cells.map((c) => (/["\r\n]/.test(c) || c.includes(delimiter) || (c !== c.trim()) ? `"${c.replaceAll('"', '""')}"` : c)).join(delimiter)}\r\n`;

let shift: Map<string, number> | null = null;
/** There is a decoder for Shift_JIS everywhere and an encoder nowhere, so turn the decoder around. */
function shiftJis(): Map<string, number> {
  if (shift) return shift;
  const map = new Map<string, number>();
  const decoder = new TextDecoder("shift_jis");
  for (let lead = 0x81; lead <= 0xfc; lead++) {
    // Half-width kana take one byte. Then come characters people made themselves, and repeats of others.
    if ((lead >= 0xa0 && lead <= 0xdf) || (lead >= 0xf0 && lead <= 0xf9) || lead === 0xed || lead === 0xee) continue;
    const bytes = new Uint8Array(188 * 3);
    const trails = Array.from({ length: 188 }, (_, i) => 0x40 + i + (i >= 63 ? 1 : 0));
    trails.forEach((trail, i) => bytes.set([lead, trail, 10], i * 3));
    // A pair that means nothing may eat the line break, so then each is read alone.
    const read = decoder.decode(bytes).split("\n");
    const found = read.length === 189 && !read.some((c) => c.length > 1) ? read : trails.map((trail) => decoder.decode(new Uint8Array([lead, trail])));
    trails.forEach((trail, i) => {
      const c = found[i]!;
      if ([...c].length === 1 && c !== "\ufffd" && !map.has(c)) map.set(c, (lead << 8) | trail);
    });
  }
  for (let b = 0xa1; b <= 0xdf; b++) map.set(String.fromCharCode(0xff61 + b - 0xa1), b);
  // The same signs under the names other systems give them.
  for (const [other, own] of ["〜～", "‖∥", "−－", "¢￠", "£￡", "¬￢"]) if (map.has(own!)) map.set(other!, map.get(own!)!);
  map.set("¥", 0x5c);
  return (shift = map);
}

/** Characters that Shift_JIS does not have become ?. */
export function encode(text: string, encoding: Encoding): Uint8Array {
  if (encoding !== "shift_jis") return new TextEncoder().encode(text);
  const map = shiftJis();
  const out: number[] = [];
  for (const c of text) {
    const code = c.charCodeAt(0) < 0x80 ? c.charCodeAt(0) : (map.get(c) ?? 0x3f);
    if (code > 0xff) out.push(code >> 8);
    out.push(code & 0xff);
  }
  return Uint8Array.from(out);
}
