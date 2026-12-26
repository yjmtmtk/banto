import { wellNamed } from "./blueprint.ts";
import { fail } from "./errors.ts";
import type { Imports } from "./batches.ts";
import type { Jobs } from "./jobs.ts";
import { takeOver } from "./moved.ts";
import { writtenOut } from "./rights.ts";
import { createCollections, SYSTEM_TABLES } from "./schema.ts";
import { rereadSearch } from "./search.ts";
import { type Db, recall, remember, type SqlRow } from "./sql.ts";
import { createTables } from "./tables.ts";
import { DAY } from "./time.ts";
import type { Blueprint, Data } from "./types.ts";
import { MOVED } from "./version.ts";

/**
 * A workspace moves in: what dump gave goes into an empty one. A large one comes in parts, since neither a request nor the memory of a Worker holds it all.
 *
 * Until the last part is there, nothing of it counts. Rows go straight to their tables, but those that make a workspace of them, the blueprint first of all,
 * wait in the table arriving. So this one stays empty to everybody, nothing is due in it, and whoever breaks off can begin again. Indexes and totals are
 * made at the end, from all rows at once.
 */
interface Under {
  /** Made up by whoever sends it, so that two at the same time do not mix. */
  run: string;
  part: number;
  at: string;
  /** The tables of the collections are there. */
  made: boolean;
}

/** What this needs of the workspace. */
export interface Ledge {
  readonly db: Db;
  readonly blueprint: Blueprint;
  readonly rev: number;
  readonly jobs: Jobs;
  readonly imports: Imports;
  time(): Date;
  /** Reads the blueprint again. */
  forget(): void;
}

/** With any of these the workspace would no longer be the empty one it is. asks and prepared are from before 0.21.0. */
const WAITING: readonly string[] = ["meta", "blueprints", "members", "keys", "passkeys", "asks", "prepared"];
const STRAIGHT: readonly string[] = SYSTEM_TABLES.filter((name) => !WAITING.includes(name));
/** What nobody went on with goes after this long. It is a copy of a whole workspace. */
const LEFT_MS = DAY;
/** Rows of a blueprint can be large, so few of those that waited are in memory at once. */
const FEW = 20;

export class Arrival {
  private readonly home: Ledge;
  constructor(home: Ledge) {
    this.home = home;
  }
  private get db() {
    return this.home.db;
  }

  private get under(): Under | null {
    return this.home.rev ? null : (JSON.parse(recall(this.db, "arriving") ?? "null") as Under | null);
  }
  /** Whether parts are there, and others not yet. */
  get on() {
    return this.under !== null;
  }
  /** When to clear away what was left unfinished. */
  nextWake(): number | null {
    const { under } = this;
    return under && Date.parse(under.at) + LEFT_MS;
  }
  sweep() {
    if ((this.nextWake() ?? Infinity) <= this.home.time().getTime()) this.db.tx(() => this.drop());
  }

  /** Takes away the parts of a move that did not come to its end. */
  drop() {
    if (!this.on) return;
    for (const { name } of this.db.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'c!_%' ESCAPE '!'")) this.db.all(`DROP TABLE "${name}"`);
    for (const name of [...STRAIGHT, "arriving"]) this.db.all(`DELETE FROM ${name}`);
    this.db.all("DELETE FROM meta WHERE key = 'arriving'");
  }

  /** Either everything at once, or one part after the other. */
  load({ tables, run, part = 1, last }: { tables: Record<string, SqlRow[]>; run?: string; part?: number; last?: boolean }): Data {
    if (this.home.rev) fail("refused", "Cannot load into a workspace that already has a blueprint", "Start with a new workspace.");
    if (run === undefined && (part !== 1 || last !== undefined)) fail("invalid", "Parts need run", "Make up a name for this move, and send the same with every part.");
    return this.db.tx(() => {
      if (part === 1) this.drop();
      const under = part === 1 ? { run: run ?? "", part, at: "", made: false } : this.under;
      if (under?.run !== (run ?? "")) return fail("conflict", "The parts before this one are not here", "Begin again with part 1.");
      // When the answer to one got lost it comes once more, and every row takes its own place again.
      if (part !== under.part && part !== under.part + 1) return fail("conflict", `Part ${under.part + 1} is next`, "Send the parts in order, or begin again with part 1.");
      this.db.all("DELETE FROM arriving WHERE part = ?", part);
      const made = this.take(tables, part, under.made);
      remember(this.db, "arriving", JSON.stringify({ run: under.run, part, at: this.home.time().toISOString(), made } satisfies Under));
      return run === undefined || last ? { loaded: this.settle() } : { part };
    });
  }

  /** Puts rows where they belong. Gives whether the tables of the collections are there. */
  private take(tables: Record<string, SqlRow[]>, part: number, made: boolean): boolean {
    for (const row of tables.meta ?? [])
      if (row.key === "format" && Number(row.value) > MOVED) fail("refused", "This export comes from a newer version of Obanto", "Bring this copy up to date first: obanto upgrade");
    // It was accepted where it comes from, perhaps before Obanto grew stricter. As in an upgrade, only a change is judged again.
    for (const row of tables.blueprints ?? []) wellNamed(JSON.parse(String(row.body)));
    for (const name of WAITING) for (const row of tables[name] ?? []) this.db.all("INSERT INTO arriving(part, name, row) VALUES(?,?,?)", part, name, JSON.stringify(row));
    for (const name of STRAIGHT) this.insert(name, tables[name] ?? []);
    const collections = Object.keys(tables).filter((name) => name.startsWith("c_"));
    if (!collections.length) return made;
    const bp = this.coming();
    if (!made) createTables(this.db, bp);
    // One that the blueprint does not have any more was never part of a move.
    for (const name of collections) if (Object.hasOwn(bp.collections, name.slice(2))) this.insert(name, tables[name]!);
    return true;
  }

  /** The blueprint that comes along. */
  private coming(): Blueprint {
    const row = this.db.all("SELECT row->>'body' AS body FROM arriving WHERE name = 'blueprints' ORDER BY row->>'rev' DESC LIMIT 1")[0];
    return row ? writtenOut(JSON.parse(String(row.body)) as Blueprint) : fail("invalid", "Records come after the blueprint", "Send the table blueprints first.");
  }

  private insert(name: string, rows: SqlRow[]) {
    if (!rows.length) return;
    const known = new Set(this.db.all("SELECT name FROM pragma_table_info(?)", name).map((r) => String(r.name)));
    for (const row of rows) {
      const columns = Object.keys(row);
      if (columns.some((c) => !known.has(c))) fail("invalid", `${name} has an unknown column`);
      this.db.all(`INSERT OR REPLACE INTO "${name}"(${columns.map((c) => `"${c}"`).join(",")}) VALUES(${columns.map(() => "?").join(",")})`, ...columns.map((c) => row[c]!));
    }
  }

  /** Everything is there: what waited goes to its place, and with the blueprint this is a workspace. Gives how many records it has. */
  private settle(): number {
    const { db } = this;
    const before: { asks: SqlRow[]; prepared: SqlRow[] } = { asks: [], prepared: [] };
    let format = false;
    for (let from = 0; ; ) {
      const rows = db.all(`SELECT n, name, row FROM arriving WHERE n > ? ORDER BY n LIMIT ${FEW}`, from);
      if (!rows.length) break;
      for (const { name, row } of rows) {
        const one = JSON.parse(String(row)) as SqlRow;
        if (name === "asks" || name === "prepared") before[name].push(one);
        else this.insert(String(name), [one]);
        format ||= name === "meta" && one.key === "format";
      }
      from = Number(rows.at(-1)!.n);
    }
    db.all("DELETE FROM arriving");
    takeOver(db, { ...before, imports: [] });
    db.all("UPDATE files SET store = ''");
    db.all("DELETE FROM meta WHERE key IN ('files_rest', 'files_store', 'trial', 'trials_over', 'arriving') OR key LIKE 'search:%' OR key LIKE 'words:%'");
    if (!format) db.all("DELETE FROM meta WHERE key = 'format'");
    this.home.forget();
    createCollections(db, this.home.blueprint);
    rereadSearch(db);
    this.home.imports.moved();
    this.home.jobs.plan(this.home.blueprint, this.home.time());
    return Object.keys(this.home.blueprint.collections).reduce((sum, c) => sum + Number(db.all(`SELECT count(*) n FROM "c_${c}"`)[0]!.n), 0);
  }
}
