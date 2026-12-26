import { fail } from "./errors.ts";
import { columnsOf, condition, keptOf, scope, staysOf, SYSTEM_COLUMNS, table } from "./expr.ts";
import { newId, sha256 } from "./ids.ts";
import { spell, spelled } from "./search.ts";
import type { Shelf } from "./shelf.ts";
import { type Db, namedBefore, packed, Params, recall, remember, strip, type SqlRow, type SqlValue } from "./sql.ts";
import { filter, mark, mayHold, type Stacks, unpack } from "./stacks.ts";
import { DAY, duration } from "./time.ts";
import { carry } from "./totals.ts";
import { MOVED } from "./version.ts";
import { type Blueprint, type Data, type Field, isFound, isSystemField, SYSTEM_FIELDS } from "./types.ts";

/**
 * Records in the archive: those of a collection that are done with and only fill the database, such as the lines of paid orders. They go into files like
 * old rows of the journal do (stacks.ts), and every question is answered as if they were still there.
 *
 * What a question asks for says which files can have some of it: for each file the table cold knows the smallest and the largest value of every field, and
 * a filter of the ids in it. Their rows are put back into the table of the collection for as long as the usual question runs, and are gone again
 * afterwards. So there is no second way of reading. Whoever writes to such a record has it back for good, and it moves again when its time comes.
 *
 * The totals others keep of these records do not change when they move, because the triggers are told to look away (LAID in totals.ts). What the
 * archive gives to each total stands in the table carried, for when the totals are counted anew.
 */

/** Rows of one file, and characters before it is packed. */
const ROWS = 2500;
const TEXT = 2_000_000;
/** The newest records stay, whatever the rule says. */
export const RECORDS_MIN = 30 * DAY;
/** Files for one answer. */
const MOST = 80;
/** Files read at once where the first ones may do. */
const STEP = 4;
/** After a file has no use any more it stays this long, because the database may go back to when it had. */
const HOLD = 31 * DAY;
/** Where records of the archive stand while a question looks through all of them. */
const BESIDE = '"c:beside"';
/** How long after everything was looked through it begins again. */
const AGAIN = DAY;

const COLUMNS = SYSTEM_COLUMNS;
type Line = SqlRow;

/** What a condition demands of one field of the record itself, with what it is compared to worked out. Any of the values will do. */
export interface Limit { field: string; op: string; values: SqlValue[] }
/** The same as compiling hears of it. */
export interface Bound { field: string; op: string; sqls: string[] }
/** Which end of a list a page is: the first field it is sorted by, and what the last row has there, or undefined while the page is not full. */
export interface Page { field: string; desc: boolean; last: (rows: unknown) => SqlValue | undefined }

/** As SQLite puts them in order. */
const compare = (a: string | number, b: string | number) => (typeof a === "string" && typeof b === "string" ? Buffer.compare(Buffer.from(a), Buffer.from(b)) : a < b ? -1 : a > b ? 1 : 0);
const alikeKind = (a: SqlValue, b: SqlValue): a is string | number => a !== null && b !== null && typeof a === typeof b;

/** Whether a value can be one the limit lets through. Says yes when in doubt. */
const passes = ({ op, values }: Limit, v: SqlValue) => values.some((w) => {
  if (v === null) return false;
  if (!alikeKind(v, w)) return true;
  const c = compare(v, w as string | number);
  return op === "==" ? c === 0 : op === "<" ? c < 0 : op === "<=" ? c <= 0 : op === ">" ? c > 0 : c >= 0;
});

/**
 * A limit may let too much through, because the question itself asks again. So a time counts by the hour: one that comes from the clock would be another
 * each time the question is asked again, and what was read for it of no use.
 */
const loose = (limit: Limit): Limit =>
  limit.op === "==" ? limit : { field: limit.field, op: `${limit.op[0]}=`, values: limit.values.map((v) => (typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:/.test(v) ? v.slice(0, 13) + (limit.op[0] === "<" ? "~" : "") : v)) };

/** Why records of a collection cannot go to the archive, or null. Said when a blueprint is checked. */
export function staysHere(bp: Blueprint, collection: string): string | null {
  const def = bp.collections[collection];
  if (!def) return `there is no collection ${collection}`;
  for (const [name, { fields, noOverlap, lock }] of Object.entries(bp.collections)) {
    for (const [field, f] of Object.entries(fields)) {
      if (f.type === "ref" && f.to === collection) return `${name}.${field} refers to it. Only records nothing refers to can move, such as the lines of an order`;
      if (f.type !== "rollup" || f.from !== collection) continue;
      if (f.op === "min" || f.op === "max") return `${name}.${field} is its ${f.op}, and that cannot be kept while records come and go. Keep it in a stored field`;
      if (!keptOf(bp).has(`${name}.${field}`)) return `${name}.${field} is counted each time it is read, because it looks at the clock or beyond the records it counts`;
    }
    if (noOverlap?.some((r) => r.closed?.in === collection)) return `${name} looks there for times that are closed`;
    if (lock && [name, ...(lock.with ?? []).map((w) => w.split(".")[0])].includes(collection)) return "its records are closed by lock";
  }
  if (staysOf(bp).has(collection)) return "its records are closed by lock";
  if (def.single) return "it has only one record";
  if (def.similar?.length) return "similar has to see all of its records";
  if (def.noOverlap?.length) return "noOverlap has to see all of its records";
  if (def.unique?.length || Object.values(def.fields).some((f) => f.unique)) return "unique has to see all of its records";
  if (def.search || Object.values(def.fields).some((f) => f.type === "markdown")) return "it has an index for search";
  const found = Object.entries(def.fields).find(([, f]) => isFound(f))?.[0];
  if (found) return `${found} finds its record by itself, and may have to find another one later`;
  return null;
}

/** What each total gets from a record of this collection, to tell whether a new blueprint counts it otherwise. */
const givenTo = (bp: Blueprint, collection: string) =>
  new Map([...keptOf(bp)].filter(([, k]) => k.field.from === collection).map(([name, { field }]) => {
    const s = () => scope({ blueprint: bp, params: new Params(), now: new Date(0), row: { collection, alias: "r" }, bare: "r" });
    // Parameters apart, the same text computes the same.
    const parts = [field.field ?? "1", field.where ?? "true"].map((source) => { const at = s(); return [condition(source, at), at.params.json]; });
    return [name, JSON.stringify([field.via, field.op, parts])];
  }));

interface File {
  id: string;
  file: string;
  hash: string;
  ranges: Record<string, [string | number, string | number] | null>;
  renames: [string, string][];
  /** Records that are back in the database. The file still has them. */
  out: Set<string>;
  /** What was erased for good since: records, all of them out, or some fields of one, by the names they have in the file. It is written anew without that. */
  erase: (string | [id: string, fields: Data])[];
}
const fileOf = (r: SqlRow): File => ({
  id: String(r.id), file: String(r.file), hash: String(r.hash), ranges: JSON.parse(String(r.ranges)) as File["ranges"],
  renames: JSON.parse(String(r.renames)) as File["renames"], out: new Set(JSON.parse(String(r.out)) as string[]),
  erase: JSON.parse(String(r.erase ?? "[]")) as File["erase"],
});

/** A file about to be written. */
export interface Batch { collection: string; lines: Line[]; text: string }
const textOf = (lines: Line[]) => lines.map((l) => JSON.stringify(COLUMNS.map((c) => l[c] ?? null))).join("\n");

/** The value of a field as its column has it. */
const valueOf = (line: Line, data: Data, field: string): SqlValue => {
  if (isSystemField(field)) return line[SYSTEM_FIELDS[field]] ?? null;
  const v = data[field];
  return v === undefined || v === null ? null : typeof v === "boolean" ? Number(v) : typeof v === "object" ? JSON.stringify(v) : (v as string | number);
};
const isKey = (field: string, def: Field | undefined) => field === "id" || def?.type === "ref" || def?.type === "member";

/** What each record of a file has lost of its fields. */
const lessIn = (f: File) => f.erase.reduce<Map<string, Data>>((all, e) => (typeof e === "string" ? all : all.set(e[0], { ...all.get(e[0]), ...e[1] })), new Map());
const renameIn = (data: Data, renames: File["renames"]) => { for (const [was, is] of renames) if (Object.hasOwn(data, was)) (data[is] = data[was]), delete data[was]; };

/** The smallest and the largest value of every field, and the ids that a question may name. */
function sumUp(bp: Blueprint, collection: string, lines: (readonly [Line, Data])[]): { ranges: File["ranges"]; keys: Set<string> } {
  const { fields } = bp.collections[collection]!;
  const ranges: File["ranges"] = {};
  const keys = new Set<string>();
  for (const name of [...Object.keys(SYSTEM_FIELDS), ...columnsOf(bp, collection)]) {
    const values = lines.map(([l, data]) => valueOf(l, data, name)).filter((v) => v !== null) as (string | number)[];
    if (isKey(name, fields[name])) for (const v of values) keys.add(String(v));
    if (new Set(values.map((v) => typeof v)).size > 1) continue;
    const range = values.reduce<[string | number, string | number] | null>((r, v) => (r ? [compare(v, r[0]) < 0 ? v : r[0], compare(v, r[1]) > 0 ? v : r[1]] : [v, v]), null);
    if (!range || range.every((v) => String(v).length <= 60)) ranges[name] = range;
  }
  return { ranges, keys };
}

/** What this needs of the workspace. */
export interface Store {
  readonly db: Db;
  readonly blueprint: Blueprint;
  readonly shelf: Shelf;
  readonly stacks: Stacks;
  /** The collections with records in the archive. */
  readonly archived: ReadonlySet<string>;
  /** Reads that and the blueprint again. */
  forget(): void;
  time(): Date;
  wake(): void;
  query(sql: string, params: Params): SqlRow[];
}

export class Cold {
  private readonly home: Store;
  /** Tests make smaller files. */
  limits = { rows: ROWS };
  constructor(home: Store) {
    this.home = home;
  }
  private get db() {
    return this.home.db;
  }

  has = (collection: string) => this.home.archived.has(collection);
  any = () => this.home.archived.size > 0;

  // ---- Reading ----

  /** Works out what conditions compare with. What cannot be told narrows nothing. */
  settle(bounds: Bound[], params: Params): Limit[] {
    const sqls = bounds.flatMap((b) => b.sqls);
    if (!sqls.length) return [];
    const row = this.home.query(`SELECT ${sqls.map((sql, i) => `${sql} AS v${i}`).join(", ")}`, params)[0]!;
    let i = 0;
    return bounds.flatMap(({ field, op, sqls }) => {
      const values = sqls.flatMap(() => { const v = row[`v${i++}`]!; return op === "in" ? (JSON.parse(String(v ?? "[]")) as SqlValue[]) : [v]; });
      return values.includes(null) || values.some((v) => typeof v === "object") ? [] : [loose({ field, op: op === "in" ? "==" : op, values })];
    });
  }

  /** The files that can have a record all these let through. */
  private files(collection: string, limits: Limit[]): File[] {
    const { fields } = this.home.blueprint.collections[collection] ?? { fields: {} };
    const keys = limits.filter((l) => l.op === "==" && isKey(l.field, fields[l.field]));
    return this.db.all(`SELECT id, file, hash, ranges, renames, out, erase${keys.length ? ", marks" : ""} FROM cold WHERE collection = ? AND back IS NULL ORDER BY id`, collection).flatMap((r) => {
      const file = fileOf(r);
      if (!limits.every((limit) => {
        const range = file.ranges[limit.field];
        if (range === undefined) return true;
        return range !== null && (limit.op !== "==" ? passes(limit, limit.op.startsWith("<") ? range[0] : range[1]) : limit.values.some((v) => !alikeKind(v, range[0]) || !alikeKind(v, range[1]) || (compare(v, range[0]) >= 0 && compare(v, range[1]) <= 0)));
      })) return [];
      const marks = keys.length ? Buffer.from(String(r.marks), "base64") : null;
      return keys.every((l) => l.values.some((v) => mayHold(marks!, String(v)))) ? [file] : [];
    });
  }

  /** Runs a question about a collection with all there is to it. heed hears how many files have to be read for it, and may refuse. */
  reach<T>(collection: string, limits: () => Limit[], run: () => T, page?: Page, heed?: (files: number) => void): T {
    if (!this.has(collection)) return run();
    const demands = limits();
    const files = this.files(collection, demands);
    if (!files.length) return run();
    if (!page) return this.laid(collection, this.lines(collection, files, demands, heed), run);
    // Of a list only the beginning is asked for. A file whose records would all come later has nothing to add.
    const rank = (f: File) => { const r = f.ranges[page.field]; return r ? r[page.desc ? 1 : 0] : null; };
    const order = files.sort((a, b) => { const [x, y] = [rank(a), rank(b)]; return x === null ? -1 : y === null ? 1 : alikeKind(x, y) ? compare(x, y as string | number) * (page.desc ? -1 : 1) : 0; });
    for (let count = 0, rows = run(); ; ) {
      const last = page.last(rows);
      const more = order.slice(count).filter((f) => {
        if (last === undefined) return true;
        const best = rank(f);
        // Empty ones are at the end of what goes down, and at the beginning of what goes up.
        return best === null || (last === null ? page.desc : !alikeKind(best, last) || (page.desc ? compare(best, last as string | number) >= 0 : compare(best, last as string | number) <= 0));
      });
      if (!more.length) return rows;
      count = Math.min(order.length, order.indexOf(more[0]!) + STEP);
      rows = this.laid(collection, this.lines(collection, order.slice(0, count), demands, heed), run);
    }
  }

  /** What these files have of the matter. Whoever cannot wait for them is refused. */
  private lines(collection: string, files: File[], limits: Limit[], heed?: (files: number) => void): Line[] {
    if (files.length > MOST) return fail("too_large", `This needs too much of the archive of ${collection}: ${files.length} files, and at most ${MOST} are read at once`, "Ask for less at once, such as a shorter time, by comparing a date or a reference of the record itself in where.");
    // What was read for an earlier try is only good while the file has the same records.
    const place = (f: File) => JSON.stringify([f.id, f.hash, f.out.size, f.erase.length, f.renames.length, limits]);
    return this.home.stacks.read(files.map(place), (missing) => async (put) => {
      const wanted = files.filter((f) => missing.has(place(f)));
      heed?.(wanted.length);
      // They arrive together, but are unpacked one after the other, because all of them would not fit into memory.
      const bodies = await Promise.all(wanted.map(async (f) => new Uint8Array(await new Response((await this.content(f)) as BodyInit).arrayBuffer())));
      for (const [i, f] of wanted.entries()) put(place(f), this.asNow(f, await this.checked(f, bodies[i]!), limits));
    });
  }

  private content = (f: File) => this.home.shelf.content(this.home.shelf.info(f.file));
  private async checked(f: File, body: Uint8Array): Promise<string> {
    const text = await unpack(body);
    return sha256(text) === f.hash ? text : fail("internal", `The archive file ${f.file} is damaged`);
  }

  /** The records of a file that the limits let through, with the names fields have now. */
  private asNow(f: File, text: string, limits: Limit[] = []): Line[] {
    const found: Line[] = [];
    const less = lessIn(f);
    const words = limits.find((l) => l.op === "==" && l.values.length === 1 && typeof l.values[0] === "string" && /^[\w-]+$/.test(l.values[0]))?.values[0] as string | undefined;
    for (let from = 0; from < text.length; ) {
      const end = text.indexOf("\n", from);
      const raw = text.slice(from, end < 0 ? text.length : end);
      from = end < 0 ? text.length : end + 1;
      if (words && !raw.includes(words)) continue;
      const line = Object.fromEntries((JSON.parse(raw) as SqlValue[]).map((v, i) => [COLUMNS[i]!, v]));
      if (f.out.has(String(line.id))) continue;
      const data = JSON.parse(String(line.data)) as Data;
      const gone = less.get(String(line.id));
      if (gone) strip(data, gone);
      renameIn(data, f.renames);
      if (gone || f.renames.length) line.data = JSON.stringify(data);
      if (limits.every((l) => passes(l, valueOf(line, data, l.field)))) found.push(line);
    }
    return found;
  }

  /** Puts rows into the table of the collection for as long as run takes. */
  private laid<T>(collection: string, lines: Line[], run: () => T): T {
    if (!lines.length) return run();
    return this.passing(() => (this.put(collection, lines), run()));
  }

  /** What is written meanwhile is taken back. */
  private passing<T>(run: () => T): T {
    let out: { value: T } | undefined;
    const done = new Error("laid");
    try {
      this.db.tx(() => {
        out = { value: run() };
        throw done;
      });
    } catch (e) {
      if (e !== done) throw e;
    }
    return out!.value;
  }

  /**
   * The same for a question that looks through all of them, such as a sum. They go beside the table, where no index has to learn of them: with ten
   * indexes that is a tenth of the writing. run hears where to read from. Not so where the question asks another table which records there are,
   * because only the triggers of the real one fill that.
   */
  over<T>(collection: string, limits: () => Limit[], run: (from: string) => T, alone: boolean, heed?: (files: number) => void): T {
    const from = table(collection);
    if (!alone || !this.has(collection)) return this.reach(collection, limits, () => run(from), undefined, heed);
    const demands = limits();
    const files = this.files(collection, demands);
    const lines = files.length ? this.lines(collection, files, demands, heed) : [];
    if (!lines.length) return run(from);
    return this.passing(() => {
      const sql = String(this.db.all("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", from.slice(1, -1))[0]!.sql);
      this.db.all(sql.replace(/^CREATE TABLE \S+ \(id TEXT PRIMARY KEY/, `CREATE TABLE ${BESIDE} (id TEXT`));
      this.insert(BESIDE, collection, lines);
      return run(`(SELECT * FROM ${from} UNION ALL SELECT * FROM ${BESIDE})`);
    });
  }

  private quietly(run: () => void) {
    this.db.all("INSERT OR REPLACE INTO meta(key,value) VALUES('laid','1')");
    run();
    this.db.all("DELETE FROM meta WHERE key = 'laid'");
  }
  private put = (collection: string, lines: Line[]) => this.quietly(() => this.insert(table(collection), collection, lines));
  private insert(into: string, collection: string, lines: Line[]) {
    const c = this.home.blueprint.collections[collection];
    const speaks = spelled(c);
    const columns = [...COLUMNS, ...(speaks ? ["plain"] : [])];
    // What is kept of its texts for searching takes about as much room again.
    for (const part of packed(lines, (l) => String(l.data).length * (speaks ? 2 : 1) + 300))
      this.db.all(`INSERT OR IGNORE INTO ${into}(${columns.join()}) SELECT ${columns.map((_, i) => `value->>${i}`).join()} FROM json_each(?) ORDER BY key`,
        JSON.stringify(part.map((l) => [...COLUMNS.map((name) => l[name] ?? null), ...(speaks ? [spell(c, JSON.parse(String(l.data)) as Data).plain] : [])])));
  }

  /** The next file after this one that can have a record all these let through, and what run finds while its records are in the table. before says after which file it stands. */
  sift<T>(collection: string, after: string, limits: () => Limit[], run: (ids: string[]) => T): { file: string; before: string; found: T } | null {
    const demands = limits();
    const file = this.files(collection, demands).find((f) => f.id > after);
    if (!file) return null;
    const lines = this.lines(collection, [file], demands);
    return { file: file.id, before: after, found: this.laid(collection, lines, () => run(lines.map((l) => String(l.id)))) };
  }

  // ---- Back for good ----

  /** Whoever is going to write to these records gets them back into the database. If the change is not made, neither is this. */
  back(collection: string, ids: string[]) {
    if (!ids.length || !this.has(collection)) return;
    const there = new Set(this.db.all(`SELECT id FROM ${table(collection)} WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids)).map((r) => String(r.id)));
    const values = ids.filter((id) => !there.has(id));
    if (!values.length) return;
    const limits = [{ field: "id", op: "==", values }];
    const files = this.files(collection, limits);
    if (files.length) this.return(collection, files.map((f) => [f, this.lines(collection, [f], limits)]));
  }

  private return(collection: string, all: [File, Line[]][]) {
    this.db.tx(() => {
      for (const [f, lines] of all) {
        if (!lines.length) continue;
        this.put(collection, lines);
        const ids = lines.map((l) => String(l.id));
        carry(this.db, this.home.blueprint, collection, ids, -1);
        this.db.all("UPDATE cold SET out = ? WHERE id = ?", JSON.stringify([...f.out, ...ids]), f.id);
      }
    });
  }

  // ---- Out of the database ----

  nextWake(): number | null {
    if (!this.home.shelf.places.length) return null;
    const now = this.home.time().getTime();
    if (this.stained() || this.unwanted()) return this.home.shelf.resting() ? now + 600_000 : now;
    const times = Object.keys(this.home.blueprint.archive?.records ?? {}).map((c) => Number(recall(this.db, `cold_next:${c}`) ?? 0));
    return times.length ? Math.max(this.home.shelf.resting() ? now + 600_000 : now, Math.min(...times)) : null;
  }

  replan = () => void this.db.all("DELETE FROM meta WHERE key LIKE 'cold!_%' ESCAPE '!'");

  /** The next records to move. They are looked through from the oldest on, a page at a time, and where that stopped is noted. */
  next(): Batch | null {
    const now = this.home.time();
    for (const [collection, rule] of Object.entries(this.home.blueprint.archive?.records ?? {})) {
      if (Number(recall(this.db, `cold_next:${collection}`) ?? 0) > now.getTime()) continue;
      const old = new Date(now.getTime() - duration(rule.after)!).toISOString();
      const lines: Line[] = [];
      let size = 0;
      let at = Number(recall(this.db, `cold_at:${collection}`) ?? 0);
      for (;;) {
        const params = new Params();
        const s = scope({ blueprint: this.home.blueprint, params, now, row: { collection, alias: "r" } });
        const when = rule.when ? condition(rule.when, s) : "1";
        const page = this.home.query(`SELECT rowid AS "#", ${COLUMNS.map((c) => `r.${c}`).join(", ")}, (r.deleted_at IS NULL AND r.updated_at < ${params.add(old)} AND (${when})) IS 1 AS "$goes" FROM ${table(collection)} r WHERE r.rowid > ${params.add(at)} ORDER BY r.rowid LIMIT 500`, params);
        for (const { $goes, "#": rowid, ...line } of page) {
          at = Number(rowid);
          if (!$goes) continue;
          lines.push(line);
          size += String(line.data).length + 200;
          if (lines.length === this.limits.rows || size > TEXT) break;
        }
        if (page.length < 500 && !(lines.length === this.limits.rows || size > TEXT)) {
          // Too few for a file wait until tomorrow, when there are more.
          remember(this.db, `cold_next:${collection}`, String(now.getTime() + AGAIN));
          remember(this.db, `cold_at:${collection}`, "0");
          if (lines.length < this.limits.rows / 5) break;
          return { collection, lines, text: textOf(lines) };
        }
        if (lines.length === this.limits.rows || size > TEXT) {
          remember(this.db, `cold_at:${collection}`, String(at));
          return { collection, lines, text: textOf(lines) };
        }
      }
    }
    return null;
  }

  /** The file is written and was read again. Now the records go, unless one of them changed meanwhile. */
  move({ collection, lines, text }: Batch, file: { id: string; size: number }, store: string): boolean {
    const { blueprint: bp } = this.home;
    return this.db.tx(() => {
      const ids = lines.map((l) => String(l.id));
      const now = this.db.all(`SELECT ${COLUMNS.join()} FROM ${table(collection)} WHERE id IN (SELECT value FROM json_each(?)) ORDER BY rowid`, JSON.stringify(ids));
      if (textOf(now) !== text) return false;
      const { ranges, keys } = sumUp(bp, collection, lines.map((l) => [l, JSON.parse(String(l.data)) as Data] as const));
      const at = this.home.time().toISOString();
      const id = newId("cold", this.home.time().getTime());
      this.keep(id, collection, file, store, at);
      this.db.all("INSERT INTO cold(id,file,collection,at,count,hash,ranges,marks) VALUES(?,?,?,?,?,?,?,?)", id, file.id, collection, at, lines.length, sha256(text), JSON.stringify(ranges), filter(keys));
      carry(this.db, bp, collection, ids, 1);
      this.quietly(() => this.db.all(`DELETE FROM ${table(collection)} WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids)));
      mark(this.db, MOVED);
      this.home.forget();
      return true;
    });
  }

  private keep(id: string, collection: string, file: { id: string; size: number }, store: string, at: string) {
    this.db.all("INSERT INTO files(id,name,type,size,by,at,store,used) VALUES(?,?,'application/gzip',?,'system',?,?,1)", file.id, `${collection}-${at.slice(0, 10)}.jsonl.gz`, file.size, at, store);
    this.db.all("INSERT INTO links(collection,record,field,file) VALUES('',?,'~archive',?)", id, file.id);
    this.home.shelf.endUpload(file.id);
  }

  // ---- What has to reach the files too ----

  rename(collection: string, from: string, to: string) {
    for (const r of this.db.all("SELECT id, ranges, renames FROM cold WHERE collection = ?", collection)) {
      const f = fileOf({ ...r, out: "[]" });
      if (from in f.ranges) (f.ranges[to] = f.ranges[from]!), delete f.ranges[from];
      this.db.all("UPDATE cold SET ranges = ?, renames = ? WHERE id = ?", JSON.stringify(f.ranges), JSON.stringify([...f.renames, [from, to]]), f.id);
    }
    this.db.all("UPDATE carried SET total = ? WHERE total = ?", `${collection}.${to}`, `${collection}.${from}`);
  }

  /** Before a new blueprint: what is in the archive has to fit it, because nobody goes through the files for that. old goes by the new names already. */
  fits(old: Blueprint, next: Blueprint) {
    const hint = `Take the collection out of archive.records first. Its records come back by themselves, and then this can change.`;
    for (const collection of this.home.archived) {
      const why = staysHere(next, collection);
      if (why) fail("refused", `Records of ${collection} are in the archive, and ${why}`, hint);
      const [was, is] = [givenTo(old, collection), givenTo(next, collection)];
      for (const [name, sql] of is) if (was.get(name) !== sql) fail("refused", `${name} would count records of ${collection} that are in the archive another way than so far`, hint);
      for (const name of was.keys()) if (!is.has(name)) this.db.all("DELETE FROM carried WHERE total = ?", name);
    }
  }

  /** Records are erased for good, or some fields of them. From now on no answer has that, and soon neither has the file. */
  without(collection: string, ids: string[], fields?: Data) {
    let found = false;
    for (const r of this.db.all("SELECT * FROM cold WHERE collection = ?", collection)) {
      const marks = Buffer.from(String(r.marks), "base64");
      const there = ids.filter((id) => mayHold(marks, id));
      if (!there.length) continue;
      const f = fileOf(r);
      const names = fields && namedBefore(fields, f.renames);
      // Whoever went back in time may find a record in the file that was back in the database when this was erased. So the file keeps the rest of it.
      const out = fields ? f.out : new Set([...f.out, ...there]);
      this.db.all("UPDATE cold SET erase = ?, out = ? WHERE id = ?", JSON.stringify([...f.erase, ...there.map((id) => (names ? [id, names] : id))]), JSON.stringify([...out]), f.id);
      found = true;
    }
    if (found) this.home.wake();
  }

  /** The next file that has something that was erased. */
  stained = (): File | null => { const r = this.db.all("SELECT * FROM cold WHERE erase != '[]' LIMIT 1")[0]; return r ? fileOf(r) : null; };

  /** What such a file says without it. Records that are only back in the database stay, because the database may go back to when they were not. */
  async cleaned(f: File): Promise<string> {
    const text = await this.checked(f, new Uint8Array(await new Response((await this.content(f)) as BodyInit).arrayBuffer()));
    const [erase, less] = [new Set(f.erase), lessIn(f)];
    return text.split("\n").flatMap((l) => {
      if (!l) return [];
      const values = JSON.parse(l) as SqlValue[];
      const id = String(values[0]);
      if (erase.has(id)) return [];
      if (!less.has(id)) return [l];
      const at = COLUMNS.indexOf("data");
      const data = JSON.parse(String(values[at])) as Data;
      strip(data, less.get(id)!);
      values[at] = JSON.stringify(data);
      return [JSON.stringify(values)];
    }).join("\n");
  }

  replace(f: File, text: string, file: { id: string; size: number }, store: string) {
    this.db.tx(() => {
      const r = this.db.all("SELECT collection, erase, renames FROM cold WHERE id = ?", f.id)[0]!;
      this.db.all("DELETE FROM links WHERE file = ?", f.file);
      this.db.all("UPDATE files SET gone = 1 WHERE id = ?", f.file);
      this.keep(f.id, String(r.collection), file, store, this.home.time().toISOString());
      // Something else may have been erased meanwhile.
      const left = (JSON.parse(String(r.erase)) as File["erase"]).slice(f.erase.length);
      // The smallest or the largest value may have been that of what is gone. Without any, the file counts as one that may have everything.
      const renames = JSON.parse(String(r.renames)) as File["renames"];
      const lines = text.split("\n").filter(Boolean).map((l) => {
        const line = Object.fromEntries((JSON.parse(l) as SqlValue[]).map((v, i) => [COLUMNS[i]!, v])) as Line;
        const data = JSON.parse(String(line.data)) as Data;
        renameIn(data, renames);
        return [line, data] as const;
      });
      const ranges = Object.hasOwn(this.home.blueprint.collections, String(r.collection)) ? sumUp(this.home.blueprint, String(r.collection), lines).ranges : {};
      this.db.all("UPDATE cold SET file = ?, hash = ?, ranges = ?, erase = ? WHERE id = ?", file.id, sha256(text), JSON.stringify(ranges), JSON.stringify(left), f.id);
    });
  }

  /** A file whose records belong into the database again: the rule is gone. */
  unwanted = (): { collection: string; file: File } | null => {
    if (!this.any()) return null;
    const kept = Object.keys(this.home.blueprint.archive?.records ?? {});
    const r = this.db.all("SELECT * FROM cold WHERE back IS NULL AND collection NOT IN (SELECT value FROM json_each(?)) AND collection IN (SELECT value FROM json_each(?)) ORDER BY id LIMIT 1", JSON.stringify(kept), JSON.stringify(Object.keys(this.home.blueprint.collections)))[0];
    return r ? { collection: String(r.collection), file: fileOf(r) } : null;
  };
  async bring(what: { collection: string; file: File }) {
    const text = await this.checked(what.file, new Uint8Array(await new Response((await this.content(what.file)) as BodyInit).arrayBuffer()));
    this.db.tx(() => {
      // Something may have come back meanwhile, or the rule.
      const now = this.unwanted();
      if (now?.file.id !== what.file.id) return;
      this.return(what.collection, [[now.file, this.asNow(now.file, text)]]);
      this.db.all("UPDATE cold SET back = ? WHERE id = ?", this.home.time().toISOString(), now.file.id);
    });
    this.home.forget();
  }

  sweep(now: Date) {
    for (const { id, file } of this.db.all("SELECT id, file FROM cold WHERE back < ? LIMIT 50", new Date(now.getTime() - HOLD).toISOString())) {
      this.db.all("DELETE FROM cold WHERE id = ?", id!);
      this.db.all("DELETE FROM links WHERE file = ?", file!);
      this.db.all("UPDATE files SET gone = 1 WHERE id = ?", file!);
    }
  }
}
