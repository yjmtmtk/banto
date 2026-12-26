import { type Db, recall, remember } from "./sql.ts";
import type { Blueprint, Collection, Data } from "./types.ts";

/**
 * Finds records by their words without reading every text.
 *
 * Japanese has no spaces, and most words have two characters, so texts are cut into every pair of neighbouring characters.
 * The index only narrows down. Whether a record really has the words, in a field the caller may read, is still decided by the
 * query itself, so an index that is behind or too broad can never show anything it should not.
 */
const MANY = 10_000;
const BATCH = 100;
const words = (name: string) => `"s:${name}:"`;
const rows = (name: string) => `"w:${name}:"`;

/** The text fields to index. Short records are read faster than an index is kept, so only long texts have one, or what asks for it. */
export function searched(c: Collection | undefined): string[] {
  const fields = Object.entries(c?.fields ?? {}).filter(([, f]) => ["text", "markdown", "select"].includes(f.type));
  return c?.search ?? fields.some(([, f]) => f.type === "markdown") ? fields.map(([name]) => name).sort() : [];
}

const code = (char: string) => char.codePointAt(0)!.toString(16).padStart(4, "0");
// Lower case writes the same Greek letter in another way at the end of a word.
const runs = (text: string) => text.toLowerCase().replaceAll("ς", "σ").match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];

/** Pairs of characters, as hexadecimal so that no tokenizer takes them apart. The last character of a run stands alone. */
function pairs(text: string): string {
  const found = new Set<string>();
  for (const run of runs(text)) {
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
  for (const run of runs(needle)) {
    const chars = [...run].map(code);
    if (chars.length === 1) found.add(`"${chars[0]}"*`);
    for (let i = 0; i + 1 < chars.length; i++) found.add(`"${chars[i]}${chars[i + 1]}"`);
  }
  return [...found].slice(0, 40).join(" AND ");
}

const textOf = (fields: string[], data: Data | null) => (data ? fields.map((f) => [data[f] ?? ""].flat().join("\n")).join("\n") : "");
const state = (db: Db, name: string) => {
  const text = recall(db, `search:${name}`);
  return text ? (JSON.parse(text) as { fields: string[]; after: string | null }) : null;
};
const keep = (db: Db, name: string, value: { fields: string[]; after: string | null }) =>
  remember(db, `search:${name}`, JSON.stringify(value));

/** Makes and drops indexes to fit the blueprint. Records already there are read in later, by build. */
export function prepareSearch(db: Db, bp: Blueprint) {
  const known = new Set(db.all("SELECT key FROM meta WHERE key LIKE 'search:%'").map((r) => String(r.key).slice(7)));
  for (const name of new Set([...known, ...Object.keys(bp.collections)])) {
    const fields = searched(bp.collections[name]);
    const old = known.has(name) ? state(db, name) : null;
    if (old && fields.length && old.fields.join() === fields.join()) continue;
    if (old) {
      db.all(`DROP TABLE IF EXISTS ${words(name)}`);
      db.all(`DROP TABLE IF EXISTS ${rows(name)}`);
      db.all("DELETE FROM meta WHERE key = ?", `search:${name}`);
    }
    if (!fields.length) continue;
    db.all(`CREATE VIRTUAL TABLE ${words(name)} USING fts5(t, content='', contentless_delete=1, detail=none, tokenize='ascii')`);
    db.all(`CREATE TABLE ${rows(name)} (n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE)`);
    keep(db, name, { fields, after: db.all(`SELECT 1 FROM "c_${name}" LIMIT 1`).length ? "" : null });
  }
}

/** For records that came in past indexRecord, as from an export: build reads them in. */
export const rereadSearch = (db: Db) => db.all("UPDATE meta SET value = json_set(value, '$.after', '') WHERE key LIKE 'search:%'");

/** Keeps the index in step with one record, in the same transaction. */
export function indexRecord(db: Db, c: Collection | undefined, name: string, id: string, before: Data | null, after: Data | null) {
  const fields = searched(c);
  if (!fields.length) return;
  const [old, now] = [textOf(fields, before), textOf(fields, after)];
  if (before && after && old === now) return;
  if (before) unindex(db, name, [id]);
  if (after) put(db, name, [[id, now]]);
}

/** The same for many records at once whose words went, all of them or some. left: what each has left, for those that stay. */
export function indexAgain(db: Db, c: Collection | undefined, name: string, ids: string[], left: Map<string, Data>) {
  const fields = searched(c);
  if (!fields.length || !ids.length) return;
  unindex(db, name, ids);
  if (left.size) put(db, name, Array.from(left, ([id, data]) => [id, textOf(fields, data)]));
}

function put(db: Db, name: string, texts: [string, string][]) {
  const list = JSON.stringify(texts.map(([id, text]) => [id, pairs(text)]));
  db.all(`INSERT INTO ${rows(name)}(id) SELECT json_extract(value,'$[0]') FROM json_each(?)`, list);
  db.all(`INSERT INTO ${words(name)}(rowid, t) SELECT w.n, json_extract(j.value,'$[1]') FROM json_each(?) j CROSS JOIN ${rows(name)} w ON w.id = json_extract(j.value,'$[0]')`, list);
}

function unindex(db: Db, name: string, ids: string[]) {
  const gone = db.all(`DELETE FROM ${rows(name)} WHERE id IN (SELECT value FROM json_each(?)) RETURNING n`, JSON.stringify(ids)).map((r) => r.n);
  if (gone.length) db.all(`DELETE FROM ${words(name)} WHERE rowid IN (SELECT value FROM json_each(?))`, JSON.stringify(gone));
}

/** Records that may have these words. null when the index does not help: not ready, no letters, or so many that reading in order is quicker. */
export function candidates(db: Db, c: Collection, name: string, needle: string): string[] | null {
  if (!searched(c).length || state(db, name)?.after !== null) return null;
  const match = condition(needle);
  if (!match) return null;
  const found = db.all(`SELECT w.id FROM ${words(name)} JOIN ${rows(name)} w ON w.n = ${words(name)}.rowid WHERE ${words(name)} MATCH ? LIMIT ${MANY + 1}`, match);
  return found.length > MANY ? null : found.map((r) => String(r.id));
}

/** Reads in records from before the index, a few at a time. true while there is more to do. */
export function buildSearch(db: Db, budget: number): boolean {
  const until = Date.now() + budget;
  for (const { key } of db.all("SELECT key FROM meta WHERE key LIKE 'search:%' AND json_extract(value,'$.after') IS NOT NULL")) {
    const name = String(key).slice(7);
    for (;;) {
      if (Date.now() >= until) return true;
      const more = db.tx(() => {
        const { fields, after } = state(db, name)!;
        const found = db.all(`SELECT id, deleted_at, data FROM "c_${name}" WHERE id > ? ORDER BY id LIMIT ${BATCH}`, after);
        for (const r of found)
          if (!r.deleted_at && !db.all(`SELECT 1 FROM ${rows(name)} WHERE id = ?`, r.id!).length) put(db, name, [[String(r.id), textOf(fields, JSON.parse(String(r.data)) as Data)]]);
        keep(db, name, { fields, after: found.length ? String(found.at(-1)!.id) : null });
        return found.length > 0;
      });
      if (!more) break;
    }
  }
  return false;
}

export const searchWaits = (db: Db) => db.all("SELECT 1 FROM meta WHERE key LIKE 'search:%' AND json_extract(value,'$.after') IS NOT NULL LIMIT 1").length > 0;
