import { columnsOf, inData, SYSTEM_COLUMNS, table } from "./expr.ts";
import type { Db } from "./sql.ts";
import type { Blueprint } from "./types.ts";

/**
 * The table of each collection. data holds a record as it was written and is all that anyone writes. Beside it SQLite keeps a column for each field
 * that has one value (which ones, columnsOf() in expr.ts says), so that looking through many records does not read through their JSON. SQLite makes
 * them from data itself. They cannot differ from it, nothing has to move with them, and an earlier version writes them without knowing.
 */
const OWN = "id TEXT PRIMARY KEY, version INTEGER NOT NULL, created_at TEXT NOT NULL, created_by TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, deleted_at TEXT";
const made = (field: string, how: "STORED" | "VIRTUAL") => `"f:${field}" AS (${inData("", field)}) ${how}`;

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
    const fields = columnsOf(bp, collection);
    const create = (as: string) => db.all(`CREATE TABLE ${as} (${[OWN, ...[...fields].map((f) => made(f, "STORED")), "data TEXT NOT NULL"].join(", ")})`);
    const sql = there.get(name.slice(1, -1));
    if (sql === undefined) {
      create(name);
      continue;
    }
    const has = new Map([...sql.matchAll(/"f:(\w+)" AS /g)].map(([, field]) => [field!.toLowerCase(), field!]));
    const missing = [...fields].filter((f) => has.get(f.toLowerCase()) !== f);
    if (!missing.length) continue;
    const clash = missing.some((f) => has.has(f.toLowerCase())) || SYSTEM_COLUMNS.length + has.size + missing.length > COLUMNS_MAX;
    const most = has.size ? AGAIN_MAX : FIRST_MAX;
    if (!clash && db.all(`SELECT 1 FROM ${name} LIMIT 1 OFFSET ${most}`).length) {
      for (const field of missing) db.all(`ALTER TABLE ${name} ADD COLUMN ${made(field, "VIRTUAL")}`);
      continue;
    }
    if (!triggers) {
      const all = db.all("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND (name LIKE 'm:%' OR name LIKE 'k:%')");
      for (const trigger of all) db.all(`DROP TRIGGER "${trigger.name}"`);
      triggers = all.map((r) => String(r.sql));
    }
    create('"c:new"');
    const own = ["rowid", ...SYSTEM_COLUMNS].join(", ");
    db.all(`INSERT INTO "c:new"(${own}) SELECT ${own} FROM ${name} ORDER BY rowid`);
    db.all(`DROP TABLE ${name}`);
    db.all(`ALTER TABLE "c:new" RENAME TO ${name}`);
  }
  // Nothing was written in between, so what they keep is still right.
  for (const sql of triggers ?? []) db.all(sql);
}
