import { column } from "./expr.ts";
import { digitsOf, FOLDED, fold, keyOf, lower, needleOf, numbersIn } from "./fold.ts";
import { type Db, packed, recall, remember, type SqlValue } from "./sql.ts";
import type { Blueprint, Collection, Data } from "./types.ts";

/**
 * Finds records by their words, however these are written, and without reading every text.
 *
 * Expressions only become SQL, and SQLite cannot even out the ways to write a word. So what fold() makes of the texts of a record is kept beside it, in the
 * column plain of its table: { "name": "…" }, only for the fields where lower() does not say the same. The query compares with that, in the fields the
 * reader may see. Under "#name" are the phone numbers and the like in it, by their digits alone. Under "=name" is the key by which records that look the same
 * are found (similar.ts).
 *
 * For long texts there is an index besides. Japanese has no spaces, and most words have two characters, so texts are cut into every pair of neighbouring
 * characters. It only narrows down. Whether a record really has the words is still decided by the query itself, so an index that is behind or too broad can
 * never show anything it should not.
 *
 * Whoever writes the texts of records writes this too: put() of the workspace, the eraser, and the archive when it lays records into the table. A test looks
 * at it after everything any test does.
 */
const MANY = 10_000;
const BATCH = 100;
const words = (name: string) => `"p:${name}:"`;
const rows = (name: string) => `"n:${name}:"`;

/** The fields a search looks into. */
const textsIn = (c: Collection | undefined): string[] => Object.entries(c?.fields ?? {}).flatMap(([name, f]) => (["text", "markdown", "select"].includes(f.type) ? [name] : [])).sort();
/** Whether the table of a collection has the column plain. */
export const spelled = (c: Collection | undefined): boolean => textsIn(c).length > 0;
/** Whether it has an index. Short records are read faster than an index is kept, so only long texts have one, or what asks for it. */
const indexed = (c: Collection | undefined): boolean => spelled(c) && (c?.search ?? Object.values(c!.fields).some((f) => f.type === "markdown"));

/** What SQLite reads of a field that has a text, several choices as a list. */
const written = (value: unknown) => (typeof value === "string" ? value : value === null || value === undefined ? null : JSON.stringify(value));
/** What is kept beside a record for finding it: the column plain, and all of its texts for the index. */
export function spell(c: Collection | undefined, data: Data): { plain: string | null; text: string } {
  const plain: Record<string, string> = {};
  const texts: string[] = [];
  for (const name of textsIn(c)) {
    const value = written(data[name]);
    if (!value) continue;
    const folded = fold(value);
    texts.push(folded);
    if (folded !== lower(value)) plain[name] = folded;
    const numbers = numbersIn(folded);
    if (numbers.length) plain[`#${name}`] = numbers.join(" ");
  }
  for (const name of c?.similar ?? []) {
    const key = typeof data[name] === "string" ? keyOf(data[name]) : null;
    if (key) plain[`=${name}`] = key;
  }
  return { plain: Object.keys(plain).length ? JSON.stringify(plain) : null, text: texts.join("\n") };
}
/** The key of a field, as the index over it has it. */
export const keyIn = (alias: string, name: string) => `json_extract(${alias && `${alias}.`}plain,'$."=${name}"')`;

const code = (char: string) => char.codePointAt(0)!.toString(16).padStart(4, "0");
const runs = (folded: string) => folded.match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];

/** Pairs of characters, as hexadecimal so that no tokenizer takes them apart. The last character of a run stands alone. */
function pairs(text: string): string {
  const found = new Set<string>();
  for (const run of [...runs(text), ...numbersIn(text)]) {
    let last = "";
    for (const char of run) {
      if (last) found.add(last + char);
      last = char;
    }
    found.add(last);
  }
  // Texts repeat most of their pairs, so each is written out only once.
  return Array.from(found, (pair) => Array.from(pair, code).join("")).join(" ");
}

function condition(needle: string): string {
  const found = new Set<string>();
  for (const run of runs(digitsOf(needle) ?? needle)) {
    const chars = [...run].map(code);
    if (chars.length === 1) found.add(`"${chars[0]}"*`);
    for (let i = 0; i + 1 < chars.length; i++) found.add(`"${chars[i]}${chars[i + 1]}"`);
  }
  return [...found].slice(0, 40).join(" AND ");
}

interface State { fields: string[]; similar: string[]; index: boolean; after: string | null }
const state = (db: Db, name: string) => {
  const text = recall(db, `words:${name}`);
  return text ? (JSON.parse(text) as State) : null;
};
const forget = (db: Db, key: string) => db.all("DELETE FROM meta WHERE key = ?", key);
const keep = (db: Db, name: string, value: State) => remember(db, `words:${name}`, JSON.stringify(value));

/**
 * Tells whether the last who opened this workspace folded texts as this version does. An earlier version writes records without the column plain, but when it
 * opens a workspace it takes away every index it does not know, and so this one.
 */
export const MARK = `i_meta__folded_${FOLDED}`;
export const marked = (db: Db) => db.all("SELECT 1 FROM sqlite_master WHERE name = ?", MARK).length > 0;

/** Makes and drops indexes to fit the blueprint. Records already there are read in later, by build. trusted: what is kept so far is right. */
export function prepareSearch(db: Db, bp: Blueprint, trusted: boolean) {
  const drop = (name: string) => { for (const target of [words(name), rows(name)]) db.all(`DROP TABLE IF EXISTS ${target}`); };
  // Until 0.42 there was only an index, of the texts as they were written. Such a version makes it anew when it comes back.
  for (const { key } of db.all("SELECT key FROM meta WHERE key LIKE 'search:%'")) {
    for (const kind of ["s", "w"]) db.all(`DROP TABLE IF EXISTS "${kind}:${String(key).slice(7)}:"`);
    forget(db, String(key));
  }
  const known = new Set(db.all("SELECT key FROM meta WHERE key LIKE 'words:%'").map((r) => String(r.key).slice(6)));
  for (const name of new Set([...known, ...Object.keys(bp.collections)])) {
    const c = bp.collections[name];
    const old = known.has(name) ? state(db, name) : null;
    if (!spelled(c)) {
      if (old) drop(name), forget(db, `words:${name}`);
      continue;
    }
    const now = { fields: textsIn(c), similar: [...(c!.similar ?? [])].sort(), index: indexed(c) };
    const same = (what: keyof typeof now) => trusted && !!old && String(old[what]) === String(now[what]);
    if (same("fields") && same("similar") && same("index")) continue;
    if (!same("fields") || !same("index")) {
      drop(name);
      if (now.index) {
        db.all(`CREATE VIRTUAL TABLE ${words(name)} USING fts5(t, content='', contentless_delete=1, detail=none, tokenize='ascii')`);
        db.all(`CREATE TABLE ${rows(name)} (n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE)`);
      }
    }
    // Nobody kept it in step, so it may say what a record no longer does.
    if (!trusted || !old) db.all(`UPDATE "c_${name}" SET plain = NULL WHERE plain IS NOT NULL`);
    keep(db, name, { ...now, after: db.all(`SELECT 1 FROM "c_${name}" LIMIT 1`).length ? "" : null });
  }
}

/** For records that came in past put(), as from an export: build reads them in. */
export const rereadSearch = (db: Db) => db.all("UPDATE meta SET value = json_set(value, '$.after', '') WHERE key LIKE 'words:%'");

/** A field gets another name. What was kept under the old one goes, and build reads it in again. */
export const renameSearch = (db: Db, c: Collection | undefined, name: string) => void (spelled(c) && db.all(`UPDATE "c_${name}" SET plain = NULL WHERE plain IS NOT NULL`));

/** Keeps the index in step with one record, in the same transaction. text is what spell() says of it now, null when it is deleted. */
export function indexRecord(db: Db, c: Collection | undefined, name: string, id: string, before: Data | null, after: Data | null, text: string | null) {
  if (!indexed(c)) return;
  if (before && after && textsIn(c).every((f) => written(before[f]) === written(after[f]))) return;
  if (before) unindex(db, name, [id]);
  if (text !== null) put(db, name, [[id, text]]);
}

/** The same for many records at once whose words went, all of them or some, with the column plain. left: what each has left, for those that stay. */
export function spellAgain(db: Db, c: Collection | undefined, name: string, ids: string[], left: Map<string, Data>) {
  if (!spelled(c) || !ids.length) return;
  const now = Array.from(left, ([id, data]) => ({ id, ...spell(c, data) }));
  if (now.length) setPlain(db, name, now);
  if (!indexed(c)) return;
  unindex(db, name, ids);
  if (now.length) put(db, name, now.map(({ id, text }) => [id, text]));
}
function setPlain(db: Db, name: string, list: { id: string; plain: string | null }[]) {
  for (const part of packed(list, ({ plain }) => (plain?.length ?? 0) + 50)) db.all(`UPDATE "c_${name}" SET plain = json_extract(j.value,'$[1]') FROM json_each(?) j WHERE "c_${name}".id = json_extract(j.value,'$[0]')`, JSON.stringify(part.map(({ id, plain }) => [id, plain])));
}

function put(db: Db, name: string, texts: [string, string][]) {
  for (const part of packed(texts.map(([id, text]) => [id, pairs(text)] as const), ([, found]) => found.length + 50)) {
    const list = JSON.stringify(part);
    db.all(`INSERT INTO ${rows(name)}(id) SELECT json_extract(value,'$[0]') FROM json_each(?)`, list);
    db.all(`INSERT INTO ${words(name)}(rowid, t) SELECT w.n, json_extract(j.value,'$[1]') FROM json_each(?) j CROSS JOIN ${rows(name)} w ON w.id = json_extract(j.value,'$[0]')`, list);
  }
}

function unindex(db: Db, name: string, ids: string[]) {
  const gone = db.all(`DELETE FROM ${rows(name)} WHERE id IN (SELECT value FROM json_each(?)) RETURNING n`, JSON.stringify(ids)).map((r) => r.n);
  if (gone.length) db.all(`DELETE FROM ${words(name)} WHERE rowid IN (SELECT value FROM json_each(?))`, JSON.stringify(gone));
}

/** Records that may have these words. null when the index does not help: not ready, no letters, or so many that reading in order is quicker. */
function candidates(db: Db, name: string, needle: string): string[] | null {
  const match = condition(needle);
  if (!match) return null;
  const found = db.all(`SELECT w.id FROM ${words(name)} JOIN ${rows(name)} w ON w.n = ${words(name)}.rowid WHERE ${words(name)} MATCH ? LIMIT ${MANY + 1}`, match);
  return found.length > MANY ? null : found.map((r) => String(r.id));
}

/**
 * What a search asks of a record r. near is which records can have the words at all, or null when all have to be looked at. says gives the condition under
 * which one field has them.
 */
export function searching(db: Db, bp: Blueprint, collection: string, search: string, add: (value: SqlValue) => string): { near: string[] | null; fields: string[]; says: (field: string) => string } {
  const c = bp.collections[collection]!;
  const needle = needleOf(search);
  const digits = digitsOf(needle);
  const known = state(db, collection);
  const ready = known?.after === null;
  return {
    near: known?.index && ready ? candidates(db, collection, needle) : null,
    fields: textsIn(c),
    says: (field) => {
      const own = `lower(${column(bp, collection, "r", field)})`;
      const plain = `coalesce(json_extract(r.plain,'$.${field}'),${own})`;
      // Until all records are read in, they are found at least as they are written.
      const parted = digits ? ` OR instr(json_extract(r.plain,'$."#${field}"'),${add(digits)}) > 0` : "";
      return `instr(${plain},${add(digits ?? needle)}) > 0${parted}${ready ? "" : ` OR instr(${own},${add(lower(search))}) > 0`}`;
    },
  };
}

/** Reads in records from before the index, a few at a time. true while there is more to do. */
export function buildSearch(db: Db, bp: Blueprint, budget: number): boolean {
  const until = Date.now() + budget;
  for (const { key } of db.all("SELECT key FROM meta WHERE key LIKE 'words:%' AND json_extract(value,'$.after') IS NOT NULL")) {
    const name = String(key).slice(6);
    const c = bp.collections[name];
    for (;;) {
      if (Date.now() >= until) return true;
      const more = db.tx(() => {
        const known = state(db, name)!;
        const found = db.all(`SELECT id, deleted_at, data, plain FROM "c_${name}" WHERE id > ? ORDER BY id LIMIT ${BATCH}`, known.after);
        const now = found.map((r) => ({ id: String(r.id), was: r.plain, gone: r.deleted_at !== null, ...(r.deleted_at === null ? spell(c, JSON.parse(String(r.data)) as Data) : { plain: null, text: "" }) }));
        const other = now.filter(({ was, plain }) => was !== plain);
        if (other.length) setPlain(db, name, other);
        if (known.index) {
          const there = new Set(db.all(`SELECT id FROM ${rows(name)} WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(now.map((r) => r.id))).map((r) => String(r.id)));
          const missing = now.filter(({ id, gone }) => !gone && !there.has(id));
          if (missing.length) put(db, name, missing.map(({ id, text }) => [id, text]));
        }
        keep(db, name, { ...known, after: found.length ? String(found.at(-1)!.id) : null });
        return found.length > 0;
      });
      if (!more) break;
    }
  }
  return false;
}

export const searchWaits = (db: Db) => db.all("SELECT 1 FROM meta WHERE key LIKE 'words:%' AND json_extract(value,'$.after') IS NOT NULL LIMIT 1").length > 0;
