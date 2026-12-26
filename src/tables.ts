import { columnsOf, dbName, inData, staysOf, SYSTEM_COLUMNS, table } from "./expr.ts";
import { spelled } from "./search.ts";
import type { Db } from "./sql.ts";
import type { Blueprint } from "./types.ts";

/**
 * The table of each collection. data holds a record as it was written and is all that anyone writes. Beside it SQLite keeps a column for each field
 * that has one value (which ones, columnsOf() in expr.ts says), so that looking through many records does not read through their JSON. SQLite makes
 * them from data itself. They cannot differ from it, nothing has to move with them, and an earlier version writes them without knowing.
 *
 * Beside its texts, plain holds what they are without the ways to write them, for searching (search.ts).
 *
 * Where records can be closed (lock), kept holds what a closed one goes on showing. It is empty for all others. Only locks.ts writes it.
 */
const OWN = "id TEXT PRIMARY KEY, version INTEGER NOT NULL, created_at TEXT NOT NULL, created_by TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, deleted_at TEXT";
const KEPT = "kept TEXT";
const PLAIN = "plain TEXT";
/** Each column with how SQLite makes it, without whether it is stored. */
const made = (bp: Blueprint, collection: string, field: string) => `"f:${dbName(bp, collection, field)}" AS (${inData("", field)})`;

/** What a Durable Object takes in one table, columns of fields that are gone included. */
const COLUMNS_MAX = 100;
/** A table that never had such columns is written anew with them, once, up to this size: about a second for 100,000 records. */
const FIRST_MAX = 300_000;
/** One that has them is written anew for a new field only while that is next to nothing. Beyond that the field is read from data each time, as fast as without a column. */
const AGAIN_MAX = 1000;

export function createTables(db: Db, bp: Blueprint) {
  const there = new Map(db.all("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name LIKE 'c!_%' ESCAPE '!'").map((r) => [String(r.name), String(r.sql)]));
  /** SQLite does not rename a table while a trigger names one that is gone for the moment. */
  let triggers: string[] | null = null;
  for (const collection of Object.keys(bp.collections)) {
    const name = table(collection);
    const fields = [...columnsOf(bp, collection)].map((field) => made(bp, collection, field));
    const closes = staysOf(bp).has(collection);
    const speaks = spelled(bp.collections[collection]);
    const create = (as: string, kept: boolean, plain: boolean) => db.all(`CREATE TABLE ${as} (${[OWN, ...fields.map((f) => `${f} STORED`), "data TEXT NOT NULL", ...(kept ? [KEPT] : []), ...(plain ? [PLAIN] : [])].join(", ")})`);
    const sql = there.get(name.slice(1, -1));
    if (sql === undefined) {
      create(name, closes, speaks);
      continue;
    }
    const kept = sql.includes(KEPT);
    if (closes && !kept) db.all(`ALTER TABLE ${name} ADD COLUMN ${KEPT}`);
    const plain = sql.includes(PLAIN);
    if (speaks && !plain) db.all(`ALTER TABLE ${name} ADD COLUMN ${PLAIN}`);
    const called = (column: string) => column.split(" ")[0]!.toLowerCase();
    const has = new Map([...sql.matchAll(/"f:[\w~]+" AS \(json_extract\([^)]*\)\)/g)].map(([column]) => [called(column), column]));
    const missing = fields.filter((f) => has.get(called(f)) !== f);
    if (!missing.length) continue;
    const clash = missing.some((f) => has.has(called(f))) || SYSTEM_COLUMNS.length + 1 + has.size + missing.length > COLUMNS_MAX;
    const most = has.size ? AGAIN_MAX : FIRST_MAX;
    if (!clash && db.all(`SELECT 1 FROM ${name} LIMIT 1 OFFSET ${most}`).length) {
      for (const field of missing) db.all(`ALTER TABLE ${name} ADD COLUMN ${field} VIRTUAL`);
      continue;
    }
    if (!triggers) {
      const all = db.all("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND (name LIKE 'm:%' OR name LIKE 'k:%')");
      for (const trigger of all) db.all(`DROP TRIGGER "${trigger.name}"`);
      triggers = all.map((r) => String(r.sql));
    }
    create('"c:new"', closes || kept, speaks || plain);
    const own = ["rowid", ...SYSTEM_COLUMNS, ...(closes || kept ? ["kept"] : []), ...(speaks || plain ? ["plain"] : [])].join(", ");
    db.all(`INSERT INTO "c:new"(${own}) SELECT ${own} FROM ${name} ORDER BY rowid`);
    db.all(`DROP TABLE ${name}`);
    db.all(`ALTER TABLE "c:new" RENAME TO ${name}`);
  }
  // Nothing was written in between, so what they keep is still right.
  for (const sql of triggers ?? []) db.all(sql);
}
