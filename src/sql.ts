export type SqlValue = string | number | null;
export type SqlRow = Record<string, SqlValue>;

/**
 * All we ask of a store. Both are synchronous, and nothing else runs inside tx.
 * node:sqlite implements it on Node, the SQLite of a Durable Object on Cloudflare.
 */
export interface Db {
  all(sql: string, ...params: SqlValue[]): SqlRow[];
  /** If fn throws, rolls back what fn did and throws again. One inside another rolls back alone. */
  tx<T>(fn: () => T): T;
  /**
   * About how many seconds the last statement took. Where the clock stands still while something runs, it goes by what was read: length says how long a
   * record is, and each how many seconds the question is expected to take for one. */
  cost?(length: () => number, each: number): number;
  /** Something was erased for good, so once this is committed, no trace may stay in the files of the database. Where there are none, it is missing. */
  scrub?(): void;
}

/** The most rows one answer holds. */
export const PAGE_MAX = 500;

/**
 * Values in expressions travel as one JSON array in one parameter.
 * Nothing is pasted into SQL, and the limit of 100 parameters in a Durable Object does not matter.
 */
export class Params {
  readonly values: unknown[] = [];

  /** Where a value is. The same one is there once, so two expressions about it read the same. */
  add(value: unknown): string {
    const known = typeof value === "object" ? -1 : this.values.indexOf(value);
    if (known < 0) this.values.push(value ?? null);
    return `json_extract(?1,'$[${known < 0 ? this.values.length - 1 : known}]')`;
  }

  /** Reads the items of an array as rows, for has() and in. */
  each(value: unknown[]): string {
    this.values.push(value);
    return `json_each(?1,'$[${this.values.length - 1}]')`;
  }

  get json(): string {
    return JSON.stringify(this.values);
  }
}

/** For SQL that is written down, such as a trigger, which has no parameters. What stands there comes from the blueprint, never from a caller. */
export class Literals extends Params {
  override add(value: unknown): string {
    return value == null ? "NULL" : typeof value === "number" ? String(value) : `'${String(sqlScalar(value)).replace(/'/g, "''")}'`;
  }

  override each(value: unknown[]): string {
    return `json_each(${this.add(JSON.stringify(value))})`;
  }
}

/** One thing the workspace remembers about itself, by name. */
export const recall = (db: Db, key: string): string | null => (db.all("SELECT value FROM meta WHERE key = ?", key)[0]?.value as string | undefined) ?? null;
export const remember = (db: Db, key: string, value: string) => void db.all("INSERT INTO meta(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value = ?2", key, value);

/** A value as it stands in a column. */
export const sqlScalar = (value: unknown) => (typeof value === "boolean" ? Number(value) : typeof value === "object" ? JSON.stringify(value) : value);

/** The beginning all of these have in common. */
export function commonStart(ids: string[]): string {
  let start = ids[0] ?? "";
  for (const id of ids) while (!id.startsWith(start)) start = start.slice(0, -1);
  return start;
}
/** Whether a text names one of these ids: list is their JSON array, start what they all begin with. Most texts have not even that, and are passed over at once. */
export const namesOne = (text: string, list: string, start: string) => `(instr(${text}, ${start}) > 0 AND EXISTS (SELECT 1 FROM json_each(${list}) w WHERE instr(${text}, w.value) > 0))`;

/** Takes fields out of a JSON text, or puts something else in their place where there was a value. values is the parameter that has what goes there. */
export function stripped(column: string, fields: Record<string, unknown>, values: string): string {
  const names = Object.keys(fields);
  let sql = column;
  // A Durable Object takes 32 values in one function.
  const each = (some: string[], write: (part: string[]) => string) => { for (let i = 0; i < some.length; i += 12) sql = write(some.slice(i, i + 12)); };
  each(names.filter((n) => fields[n] !== null), (part) => `json_replace(${sql},${part.map((n) => `'$.${n}',json(${values}->'$.${n}')`).join(",")})`);
  each(names.filter((n) => fields[n] === null), (part) => `json_remove(${sql},${part.map((n) => `'$.${n}'`).join(",")})`);
  return sql;
}
/** The same for data in memory. */
export function strip(data: Record<string, unknown>, fields: Record<string, unknown>) {
  for (const [name, value] of Object.entries(fields)) if (Object.hasOwn(data, name)) value === null ? delete data[name] : (data[name] = value);
}
/** Whether it has one of the fields that values names. */
export const hasOne = (column: string, values: string) => `EXISTS (SELECT 1 FROM json_each(${values}) f WHERE json_type(${column}, '$.' || f.key) IS NOT NULL)`;
/** Whether one of them holds something else than what values puts there. */
export const hasOther = (column: string, values: string) => `EXISTS (SELECT 1 FROM json_each(${values}) f WHERE json_type(${column}, '$.' || f.key) IS NOT NULL AND json_extract(${column}, '$.' || f.key) IS NOT f.value)`;
/**
 * What fields were called before they got the names they have now. renames has every change of a name since, the oldest first. One that did not exist then
 * is left out: it may have the name of another.
 */
export function namedBefore(fields: Record<string, unknown>, renames: [from: string, to: string][]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).flatMap(([name, value]) => {
    let was: string | null = name;
    for (const [from, to] of [...renames].reverse()) was = was === to ? from : was === from ? null : was;
    return was === null ? [] : [[was, value]];
  }));
}

/** How much text goes into one parameter. A Durable Object takes 2 MB, and three bytes are one letter in Japanese. */
const PACK = 400_000;
/** Splits a list into parts that fit into one parameter each. What is larger by itself is alone in its part. */
export function packed<T>(list: T[], size: (item: T) => number): T[][] {
  const parts: T[][] = [];
  let room = 0;
  for (const item of list) {
    const need = size(item);
    if (!parts.length || need > room) parts.push([]), (room = PACK);
    parts.at(-1)!.push(item);
    room -= need;
  }
  return parts;
}
