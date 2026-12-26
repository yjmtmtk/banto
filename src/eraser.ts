import { SYSTEM_ACTOR, sender } from "./actors.ts";
import { add, type Places, type Tx, type WriteOptions } from "./change.ts";
import type { Changes } from "./changes.ts";
import type { Drafts } from "./drafts.ts";
import { fail } from "./errors.ts";
import { table } from "./expr.ts";
import type { Jobs } from "./jobs.ts";
import type { Locks } from "./locks.ts";
import { alike } from "./json.ts";
import { type Kept, putBack } from "./rewind.ts";
import { COPIES } from "./schema.ts";
import { indexAgain, searched } from "./search.ts";
import { mentions, type Shelf } from "./shelf.ts";
import type { Cold } from "./cold.ts";
import type { Stacks } from "./stacks.ts";
import type { Trial } from "./trial.ts";
import { commonStart, type Db, hasOne, namesOne, remember, stripped } from "./sql.ts";
import type { Actor, Blueprint, Collection, Data, Row } from "./types.ts";

/** How many records one purge erases. A person looks through them before approving. */
const PURGE_MAX = 100;
/** How many go in one go when there are more. */
export const BATCH = 200;

/** What this needs of the workspace. */
export interface Ground {
  readonly db: Db;
  readonly blueprint: Blueprint;
  readonly rev: number;
  readonly shelf: Shelf;
  readonly changes: Changes;
  readonly drafts: Drafts;
  readonly jobs: Jobs;
  readonly locks: Locks;
  readonly stacks: Stacks;
  readonly cold: Cold;
  readonly trial: Trial;
  time(): Date;
  /** Reads the blueprint again. */
  forget(): void;
  isOwner(actor: Actor): boolean;
  runsWorkspace(actor: Actor): boolean;
  collection(name: string): Collection;
  raw(collection: string, id: unknown): Row | null;
  write(actor: Actor, op: string, input: Data, options: WriteOptions, fn: (tx: Tx) => Data, approver?: string | null): Data;
  begin(actor: Actor, op: string, reason?: string | null, approver?: string | null): Tx;
  put(tx: Tx, collection: string, id: string, before: Row | null, data: Data | null): unknown;
  commit(tx: Tx): void;
}

/** What is gone for good: records and files erased with all their copies, also when an older copy of the database brings them back. */
export class Eraser {
  private readonly home: Ground;
  constructor(home: Ground) {
    this.home = home;
  }

  /** Removes one file for good, wherever it is used and from every earlier version. The journal keeps only that it happened. */
  file(actor: Actor, input: Data, options: WriteOptions) {
    return this.home.write(actor, "delete_file", input, options, (tx) => {
      const id = String(input.id);
      const row = this.home.db.all("SELECT by, used FROM files WHERE id = ? AND gone = 0", id)[0];
      const slip = row?.by === sender(actor) && !row.used;
      if (!row || (!slip && !this.home.runsWorkspace(actor))) return fail("not_found", `There is no file "${id}"`);
      // Something sent by mistake and never used can go without asking.
      if (!slip && !this.home.isOwner(actor)) tx.asks.push({ why: "deleting for good" });
      return this.dropFile(tx, id);
    });
  }

  dropFile(tx: Tx, id: string): Data {
    this.home.shelf.info(id);
    if (this.home.stacks.uses(id)) fail("refused", "This file is the archive of the journal", "It holds what was done to many records. purge erases single records from it too.");
    const links = this.home.db.all("SELECT DISTINCT collection, record FROM links WHERE file = ? AND collection != ''", id);
    let removed = 0;
    for (const { collection: c, record } of links) {
      const collection = String(c);
      const row = this.home.raw(collection, record);
      const fields = Object.entries(this.home.blueprint.collections[collection]?.fields ?? {});
      const data = row && { ...row.data };
      for (const [name, def] of fields) {
        if (!data || def.type !== "file" || ![data[name] ?? []].flat().includes(id)) continue;
        const rest = ([data[name]].flat() as string[]).filter((f) => f !== id);
        if (def.required && !rest.length) fail("refused", `${collection}/${String(record)} needs this file`, "Put another file in its place first.");
        if (rest.length) data[name] = rest;
        else delete data[name];
      }
      if (row && !alike(data, row.data)) {
        this.home.put(tx, collection, row.id, row, data);
        removed++;
      }
    }
    // Texts and pages may still name it. They show nothing in its place.
    const named = this.home.db.all("SELECT 1 FROM links WHERE file = ?", id).length;
    this.home.trial.erases();
    this.home.db.all("UPDATE files SET gone = 1, name = '' WHERE id = ?", id);
    tx.subjects.add("files");
    this.home.db.scrub?.();
    tx.notes.push({ deletedFile: id, ...(named ? { stillNamed: named } : {}) });
    return { deleted: id, ...(removed ? { removedFrom: removed } : {}), ...(named ? { stillNamed: named } : {}) };
  }

  /** For when the content must go from the journal too, such as erasing personal data. Cannot be undone. */
  records(actor: Actor, input: Data, options: WriteOptions) {
    if (!this.home.runsWorkspace(actor)) fail("forbidden", "You may not purge");
    return this.home.write(actor, "purge", input, options, (tx) => {
      if (!this.home.isOwner(actor)) tx.asks.push({ why: "deleting for good" });
      return this.all(tx, input);
    });
  }

  all(tx: Tx, input: Data): Data {
    const all = (input.records ?? [input]) as Data[];
    if (input.records !== undefined && (input.id !== undefined || input.collection !== undefined)) return fail("invalid", "Send either collection and id, or records");
    if (!all.length || all.length > PURGE_MAX) return fail("invalid", `records takes 1 to ${PURGE_MAX}`);
    if (all.some((r) => typeof r?.collection !== "string" || typeof r.id !== "string")) return fail("invalid", "purge needs collection and id, or records with both for each");
    const sources = new Set<string>();
    const some: Places = new Map();
    for (const { collection, id } of all as { collection: string; id: string }[]) {
      this.home.collection(collection);
      const row = this.home.raw(collection, id) ?? fail("not_found", `There is no "${id}" in ${collection}`);
      if (!row.deletedAt) return fail("refused", "Delete it first", "delete can be undone. purge cannot.");
      add(some, collection, [id]);
    }
    for (const [collection, ids] of some) this.erase(tx, collection, [...ids], sources);
    const purged = all.map((r) => r.id);
    this.home.db.scrub?.();
    return {
      purged: input.records ? purged : purged[0],
      ...(sources.size ? { stillInFiles: [...sources], note: "The files they were imported from still have them, along with others. delete_file removes such a file." } : {}),
    };
  }

  /** Called once after the whole database went back to an earlier moment, before anything else happens. See rewind.ts. */
  afterReturn(kept: Kept) {
    this.home.db.tx(() => {
      const last = this.home.db.all("SELECT at FROM journal ORDER BY seq DESC LIMIT 1")[0]?.at ?? null;
      putBack(this.home.db, kept);
      this.home.db.all("DELETE FROM touched");
      // As a change of its own, so that no number of a revision stands for two blueprints.
      const at = this.home.time().toISOString();
      if (this.home.rev && kept.rev > this.home.rev) this.home.db.all("INSERT INTO blueprints(rev,at,by,reason,body) SELECT ?,?,'system',?,body FROM blueprints WHERE rev = ?", kept.rev + 1, at, `As it was at ${kept.to}`, this.home.rev);
      this.home.forget();
      this.home.trial.again();
      for (const file of kept.files) this.home.shelf.weigh(String(file.id), at);
      if (this.home.rev) this.home.jobs.plan(this.home.blueprint, this.home.time());
      const tx = this.home.begin(SYSTEM_ACTOR, "rewind", `The workspace went back to ${kept.to}`);
      tx.silent = true;
      tx.notes.push({ rewound: kept.to });
      const sources = new Set<string>();
      const gone: Places = new Map();
      for (const what of kept.erased) { const [collection, id] = what.split("/") as [string, string]; add(gone, collection, [id]); }
      const there = ([collection]: [string, unknown]) => this.home.db.all("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", `c_${collection}`).length > 0;
      const each = (collection: string, ids: string[], fields?: Data) => { for (let i = 0; i < ids.length; i += BATCH) this.erase(tx, collection, ids.slice(i, i + BATCH), sources, { again: true, fields }); };
      for (const [collection, ids] of [...gone].filter(there)) each(collection, [...ids]);
      // Of records whose fields went, those with the same fields go together.
      const less = new Map<string, { collection: string; fields: Data; ids: string[] }>();
      for (const { what, fields } of kept.emptied ?? []) {
        const [collection, id] = what.split("/") as [string, string];
        const key = JSON.stringify([collection, fields]);
        less.set(key, { collection, fields, ids: [...(less.get(key)?.ids ?? []), id] });
      }
      for (const { collection, fields, ids } of less.values()) if (there([collection, null])) each(collection, ids, fields);
      this.home.db.scrub?.();
      this.home.commit(tx);
      remember(this.home.db, "rewound", JSON.stringify({ token: kept.token, at: kept.at, to: kept.to, undo: kept.undo, last }));
    });
    this.home.forget();
  }

  /**
   * Takes records out of everything that has their words, or only some fields of them, with what takes the place of each (null for nothing). It is the one way
   * out: purge, going back in time and the rules of a blueprint come through here. again: it was erased before, and an older copy of the database brought
   * it back, perhaps from when it was in use.
   */
  erase(tx: Tx, collection: string, ids: string[], sources: Set<string>, { fields, again = false }: { fields?: Data | undefined; again?: boolean } = {}) {
    if (!ids.length) return;
    this.home.trial.erases();
    const { db, blueprint: bp } = this.home;
    const at = tx.now.toISOString();
    // When it is erased again nobody waits for the archive, and what is there need not come back only to go.
    if (!again) this.home.cold.back(collection, ids);
    const [list, start] = [JSON.stringify(ids), commonStart(ids)];
    const mine = (column = "record") => `${column} IN (SELECT value FROM json_each(?1))`;
    const names = (column: string) => namesOne(column, "?1", "?2");
    const files = fields ? this.filesOf(collection, list, fields) : this.outOfUse(collection, list);
    // What a person approved ran again, with ids of its own. Such a request is known by the transaction it became, or the file it brought in.
    const made = db.all(`SELECT DISTINCT tx FROM journal WHERE collection = ?2 AND ${mine()}`, list, collection).map((r) => String(r.tx));
    let asked: string[] = [];
    // One for each table that schema.ts says holds words of records. A test looks into all tables for what is left.
    const clear: Record<(typeof COPIES)[number], () => void> = {
      journal: () => {
        if (fields) db.all(`UPDATE journal SET before = ${stripped("before", fields, "?3")}, after = ${stripped("after", fields, "?3")}, reason = NULL WHERE collection = ?2 AND ${mine()} AND (${hasOne("before", "?3")} OR ${hasOne("after", "?3")} OR reason IS NOT NULL)`, list, collection, JSON.stringify(fields));
        else db.all(`UPDATE journal SET before = NULL, after = NULL, reason = NULL WHERE collection = ?2 AND ${mine()}`, list, collection);
        // Whoever guesses what was sent could check it with this.
        db.all("UPDATE journal SET said = NULL WHERE said IS NOT NULL AND tx IN (SELECT value FROM json_each(?))", JSON.stringify(made));
      },
      changes: () => {
        const found = this.home.changes.without(ids, made);
        asked = found.asked;
        for (const file of found.files) if (db.all("SELECT 1 FROM files WHERE id = ? AND gone = 0", file).length) sources.add(file);
        this.home.drafts.lessened(found.sets, at);
      },
      // And the files of the archive.
      former: () => (this.home.stacks.without(collection, ids, fields), this.home.cold.without(collection, ids, fields)),
      opened: () => this.home.locks.without(collection, ids, fields),
      requests: () => db.all(`DELETE FROM requests WHERE ${names("response")}`, list, start),
      notes: () => db.all(`DELETE FROM notes WHERE ${mine()} OR ${names("text")}`, list, start),
      outbox: () => {
        // What was sent by versions before 0.8.3 still has its words.
        db.all("UPDATE outbox SET body = '' WHERE state = 'sent' AND hook != '' AND body != ''");
        // A message may hold its words without its id. Then it is known by the record or the moment it was about. One still waiting is not sent any more.
        db.all(`DELETE FROM outbox WHERE ${mine()} OR ${names("body")} OR (hook != '' AND state != 'sent' AND at IN (SELECT at FROM journal WHERE collection = ?3 AND ${mine()} UNION ALL SELECT value FROM json_each(?4)))`, list, start, collection, JSON.stringify(asked));
      },
      notices: () => db.all(`UPDATE notices SET title = NULL, text = NULL, records = NULL WHERE title IS NOT NULL AND ${names("records")}`, list, start),
      inbox: () => db.all(`DELETE FROM inbox WHERE body IS NOT NULL AND ${names("body")}`, list, start),
      // What something else uses, now or in an earlier version, stays with the usual time.
      files: () => {
        db.all(`UPDATE files SET gone = 1, name = '' WHERE id IN (SELECT value FROM json_each(?)) AND NOT EXISTS (SELECT 1 FROM links WHERE file = id) AND NOT EXISTS (SELECT 1 FROM file_uses WHERE file = id)`, JSON.stringify(files));
        for (const file of files) this.home.shelf.weigh(file, at);
      },
    };
    for (const name of COPIES) clear[name]();
    // Last, because what is closed together with it was found through it.
    const c = bp.collections[collection];
    if (fields) db.all(`UPDATE ${table(collection)} SET data = ${stripped("data", fields, "?2")} WHERE ${mine("id")} AND ${hasOne("data", "?2")}`, list, JSON.stringify(fields));
    else db.all(`DELETE FROM ${table(collection)} WHERE ${mine("id")}`, list);
    const left = fields && searched(c).length ? db.all(`SELECT id, data FROM ${table(collection)} WHERE ${mine("id")} AND deleted_at IS NULL`, list) : [];
    indexAgain(db, c, collection, ids, new Map(left.map((r) => [String(r.id), JSON.parse(String(r.data)) as Data])));
    tx.subjects.add(collection);
    for (const id of ids) tx.notes.push({ purged: `${collection}/${id}`, ...(fields ? { fields } : {}) });
  }

  /** The files that records use or once used. From here on they do not. */
  private outOfUse(collection: string, list: string): string[] {
    const { db } = this.home;
    const files = [...new Set(db.all("DELETE FROM file_uses WHERE collection = ?2 AND record IN (SELECT value FROM json_each(?1)) RETURNING file", list, collection).map((r) => String(r.file)))];
    // Whatever stands in links or behind ~ stood there too.
    if (!files.length) return files;
    db.all("DELETE FROM links WHERE collection = ?2 AND record IN (SELECT value FROM json_each(?1))", list, collection);
    // Behind the record stands the field there.
    db.all("DELETE FROM file_uses WHERE rowid IN (SELECT f.rowid FROM json_each(?1) j CROSS JOIN file_uses f ON f.collection = ?2 AND f.record >= j.value || '/' AND f.record < j.value || '0')", list, `~${collection}`);
    return files;
  }

  /** Of these fields only. What another field of the record names, now or in an earlier version, goes on being used. */
  private filesOf(collection: string, list: string, fields: Data): string[] {
    const { db } = this.home;
    const uses = db.all("SELECT record, file FROM file_uses WHERE collection = ?2 AND record IN (SELECT value FROM json_each(?1))", list, collection);
    if (!uses.length) return [];
    const [there, gone] = [new Map<string, Set<string>>(), new Map<string, Set<string>>()];
    const note = (map: typeof there, id: string, files: string[]) => map.set(id, new Set([...(map.get(id) ?? []), ...files]));
    for (const { id, data } of db.all(`SELECT id, data FROM ${table(collection)} WHERE id IN (SELECT value FROM json_each(?1)) UNION ALL SELECT record, before FROM journal WHERE collection = ?2 AND record IN (SELECT value FROM json_each(?1)) AND before IS NOT NULL
      UNION ALL SELECT record, after FROM journal WHERE collection = ?2 AND record IN (SELECT value FROM json_each(?1)) AND after IS NOT NULL`, list, collection)) {
      const all = Object.entries(JSON.parse(String(data)) as Data);
      for (const [map, mine] of [[gone, true], [there, false]] as const) note(map, String(id), all.flatMap(([name, value]) => (Object.hasOwn(fields, name) === mine ? mentions(value) : [])));
    }
    // What only the archive of the journal names can be of either sort. It is of these fields where no other holds files.
    const others = Object.entries(this.home.blueprint.collections[collection]?.fields ?? {}).some(([name, f]) => !Object.hasOwn(fields, name) && (f.type === "file" || f.type === "markdown"));
    const out = uses.map((u) => [String(u.record), String(u.file)] as const).filter(([id, file]) => !there.get(id)?.has(file) && (!others || gone.get(id)?.has(file)));
    const pairs = JSON.stringify(out);
    db.all("DELETE FROM file_uses WHERE (file, collection, record) IN (SELECT value->>1, ?2, value->>0 FROM json_each(?1))", pairs, collection);
    db.all("DELETE FROM file_uses WHERE (file, collection, record) IN (SELECT j.value->>1, ?2, j.value->>0 || '/' || f.key FROM json_each(?1) j, json_each(?3) f)", pairs, `~${collection}`, JSON.stringify(fields));
    db.all("DELETE FROM links WHERE collection = ?2 AND record IN (SELECT value FROM json_each(?1)) AND field IN (SELECT key FROM json_each(?3) UNION ALL SELECT '~' || key FROM json_each(?3))", list, collection, JSON.stringify(fields));
    return [...new Set(uses.map((u) => String(u.file)))];
  }
}
