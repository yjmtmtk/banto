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
