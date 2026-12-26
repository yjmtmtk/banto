import { SYSTEM_ACTOR } from "./actors.ts";
import type { Tx } from "./change.ts";
import type { Design } from "./design.ts";
import type { Eraser } from "./eraser.ts";
import { BATCH } from "./eraser.ts";
import { fail } from "./errors.ts";
import type { Jobs } from "./jobs.ts";
import { closes } from "./locks.ts";
import type { Reads } from "./reads.ts";
import { renamesSince } from "./rewind.ts";
import { createCollections } from "./schema.ts";
import { buildSearch, rereadSearch, spellAgain } from "./search.ts";
import { type Db, packed, recall, remember, type SqlRow } from "./sql.ts";
import { DAY } from "./time.ts";
import type { Actor, Blueprint, Data } from "./types.ts";

/**
 * What a workspace does that is a copy for a trial. It is filled by the real one and spoken to by nobody else (see trial.ts): the real one knows who somebody
 * is, and the copy what they may do in it. It works like any workspace, with its own blueprint, journal and requests, but nothing leaves it: no message, no
 * notice to a phone. When its time is up it goes, whether the real one still knows of it or not.
 */
export interface About {
  token: string;
  since: string;
  until: string;
  /** The revision of the blueprint both began with. */
  rev: number;
}

/** What this needs of the workspace. */
export interface Hull {
  readonly db: Db;
  readonly blueprint: Blueprint;
  readonly rev: number;
  readonly jobs: Jobs;
  readonly reads: Reads;
  readonly eraser: Eraser;
  readonly design: Design;
  time(): Date;
  /** Reads the blueprint again. */
  forget(): void;
  asNow(who: Actor): Actor | null;
  begin(actor: Actor, op: string, reason?: string | null, approver?: string | null): Tx;
  commit(tx: Tx): void;
}

/** Rows of one table on their way, and the ids of those that are gone. */
export interface Part {
  table: string;
  rows: SqlRow[];
  gone?: string[];
}
/** Whoever calls, as the real one knows them. */
export interface Guest {
  who: Actor;
  /** Their row among the members. */
  member: SqlRow | null;
  session: SqlRow | null;
  /** What they read today, where that is counted. */
  reads: SqlRow[];
  /** Files they name. */
  files: SqlRow[];
}
/** What was erased for good in the real one: a record, some fields of it by the names they had when the trial began, or a file. */
export type Erased = { what: string; fields?: Data } | { file: string };

/** What tells two rows of a table apart. */
const KEYS: Record<string, string> = { carried: "total, id, part", links: "collection, record, field, file", file_uses: "file, collection, record", sessions: "connection" };
/** The real one ends it on time. This long after, nobody is coming any more. */
const LEFT_ALONE = DAY;

export class Copy {
  private readonly home: Hull;
  constructor(home: Hull) {
    this.home = home;
  }
  private known: About | null | undefined;
  private get db() {
    return this.home.db;
  }

  /** What it is a copy for. null for a real workspace. */
  get about(): About | null {
    if (this.known === undefined) this.known = JSON.parse(recall(this.db, "copy") ?? "null") as About | null;
    return this.known;
  }

  /** When there is nothing left to wait for. */
  get over(): number | null {
    return this.about && Date.parse(this.about.until) + LEFT_ALONE;
  }

  // ---- Being filled ----

  begin(about: About, base: string, blueprint: SqlRow, members: SqlRow[]) {
    if (this.about?.token === about.token) return;
    if (this.home.rev || this.db.all("SELECT 1 FROM members LIMIT 1").length) fail("refused", "This is a workspace already");
    this.db.tx(() => {
      remember(this.db, "copy", JSON.stringify(about));
      remember(this.db, "base", base);
      this.put("blueprints", [blueprint], "rev");
      this.put("members", members);
      this.db.all("INSERT INTO meta(key,value) SELECT 'of:' || (value->>'id'), json(value) FROM json_each(?)", JSON.stringify(members));
    });
    this.known = undefined;
    this.home.forget();
  }

  /** Makes the tables of the collections. What the archive adds to totals has to be there by then. */
  make() {
    this.db.tx(() => {
      createCollections(this.db, this.home.blueprint);
      rereadSearch(this.db);
    });
  }

  /** late: the search knows the records already, so each is put right there at once. */
  take(parts: Part[], late: boolean) {
    this.db.tx(() => {
      for (const { table, rows, gone = [] } of parts) {
        const collection = table.startsWith("c_") ? table.slice(2) : null;
        const kept = collection !== null && !closes(this.home.blueprint, collection);
        this.put(table, kept ? rows.map(({ kept: _, ...row }) => row) : rows);
        if (collection === null) continue;
        const ids = [...gone, ...rows.map((r) => String(r.id))];
        if (gone.length) this.db.all(`DELETE FROM "${table}" WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(gone));
        if (!late || !ids.length) continue;
        for (const name of ["links", "file_uses"]) this.db.all(`DELETE FROM ${name} WHERE collection = ? AND record IN (SELECT value FROM json_each(?))`, collection, JSON.stringify(ids));
        spellAgain(this.db, this.home.blueprint.collections[collection], collection, ids, new Map(rows.filter((r) => r.deleted_at === null).map((r) => [String(r.id), JSON.parse(String(r.data)) as Data])));
      }
    });
  }

  /** Reads the records into the index for search. false once that is done. */
  build = () => buildSearch(this.db, this.home.blueprint, 5000);

  ready = () => this.home.jobs.plan(this.home.blueprint, this.home.time());

  /** Rows as they are, in place of those that were there. Not by replacing them, which the triggers that keep totals would take for something new. */
  private put(table: string, rows: SqlRow[], key = KEYS[table] ?? "id") {
    if (!rows.length) return;
    const names = Object.keys(rows[0]!);
    const known = new Set(this.db.all("SELECT name FROM pragma_table_info(?)", table).map((r) => String(r.name)));
    if (!known.size || names.some((name) => !known.has(name))) fail("invalid", `The copy has no such place in ${table}`);
    const rest = names.filter((name) => !key.split(", ").includes(name));
    for (const part of packed(rows, (row) => JSON.stringify(row).length))
      this.db.all(`INSERT INTO "${table}"(${names.join(", ")}) SELECT ${names.map((name) => `value->>'${name}'`).join(", ")} FROM json_each(?) WHERE true ON CONFLICT(${key}) DO ${rest.length ? `UPDATE SET ${rest.map((name) => `${name} = excluded.${name}`).join(", ")}` : "NOTHING"}`, JSON.stringify(part));
  }

  /** The blueprint it began with, the one it has now, and what fields were called in between. */
  rules(): Data {
    return { base: this.home.design.revision(this.about!.rev), now: this.home.blueprint, renames: renamesSince(this.db, 0) };
  }

  until(until: string) {
    if (this.about) remember(this.db, "copy", JSON.stringify({ ...this.about, until }));
    this.known = undefined;
  }

  // ---- Being used ----

  /** Whoever calls, with the roles they have here. They get those of the real one again whenever these change there, and otherwise keep what the trial gave them. */
  guest({ who, member, session, reads, files }: Guest): Actor | null {
    if (member) {
      const [is, was] = [JSON.stringify(member), recall(this.db, `of:${who.id}`)];
      if (is !== was) this.db.tx(() => (this.put("members", [member]), remember(this.db, `of:${who.id}`, is)));
    }
    // Whether the device showed somebody lately is known there.
    if (session) this.put("sessions", [session]);
    if (files.length) this.db.all("INSERT OR IGNORE INTO files(id,name,type,size,by,at,store) SELECT value->>'id', value->>'name', value->>'type', value->>'size', value->>'by', value->>'at', '' FROM json_each(?)", JSON.stringify(files));
    this.home.reads.alsoRead(who.id, reads);
    return this.home.asNow(who);
  }

  // ---- What is erased in the real one goes here too ----

  erase(list: Erased[]) {
    const renames = renamesSince(this.db, 0);
    const groups = new Map<string, { collection: string; fields?: Data; ids: string[] }>();
    const files: string[] = [];
    for (const one of list) {
      if ("file" in one) { files.push(one.file); continue; }
      const [collection, id] = one.what.split("/") as [string, string];
      const now = (name: string) => renames.reduce((at, r) => (r.collection === collection && r.from === at ? r.to : at), name);
      const fields = one.fields && Object.fromEntries(Object.entries(one.fields).map(([name, value]) => [now(name), value]));
      const key = JSON.stringify([collection, fields ?? null]);
      groups.set(key, { collection, ...(fields ? { fields } : {}), ids: [...(groups.get(key)?.ids ?? []), id] });
    }
    this.db.tx(() => {
      const tx = this.home.begin(SYSTEM_ACTOR, "purge", "Erased in the real workspace");
      tx.silent = true;
      for (const { collection, fields, ids } of groups.values()) {
        if (!this.db.all("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", `c_${collection}`).length) continue;
        for (let i = 0; i < ids.length; i += BATCH) this.home.eraser.erase(tx, collection, ids.slice(i, i + BATCH), new Set(), { fields, again: true });
      }
      this.db.all("UPDATE files SET gone = 1, name = '' WHERE id IN (SELECT value FROM json_each(?))", JSON.stringify(files));
      this.db.scrub?.();
      this.home.commit(tx);
    });
  }
}
