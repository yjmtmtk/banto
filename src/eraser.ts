import { SYSTEM_ACTOR, sender } from "./actors.ts";
import type { Tx, WriteOptions } from "./change.ts";
import type { Changes } from "./changes.ts";
import type { Drafts } from "./drafts.ts";
import { fail } from "./errors.ts";
import { table } from "./expr.ts";
import type { Jobs } from "./jobs.ts";
import type { Locks } from "./locks.ts";
import { alike } from "./json.ts";
import { type Kept, putBack } from "./rewind.ts";
import { COPIES } from "./schema.ts";
import type { Shelf } from "./shelf.ts";
import type { Cold } from "./cold.ts";
import type { Stacks } from "./stacks.ts";
import { type Db, remember } from "./sql.ts";
import type { Actor, Blueprint, Collection, Data, Row } from "./types.ts";

/** How many records one purge erases. A person looks through them before approving. */
const PURGE_MAX = 100;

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
    const purged = all.map((r) => this.erase(tx, r.collection as string, r.id as string, sources));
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
      // As a change of its own, so that no number of a revision stands for two blueprints.
      const at = this.home.time().toISOString();
      if (this.home.rev && kept.rev > this.home.rev) this.home.db.all("INSERT INTO blueprints(rev,at,by,reason,body) SELECT ?,?,'system',?,body FROM blueprints WHERE rev = ?", kept.rev + 1, at, `As it was at ${kept.to}`, this.home.rev);
      this.home.forget();
      for (const file of kept.files) this.home.shelf.weigh(String(file.id), at);
      if (this.home.rev) this.home.jobs.plan(this.home.blueprint, this.home.time());
      const tx = this.home.begin(SYSTEM_ACTOR, "rewind", `The workspace went back to ${kept.to}`);
      tx.silent = true;
      tx.notes.push({ rewound: kept.to });
      const sources = new Set<string>();
      for (const what of kept.erased) {
        const [collection, id] = what.split("/") as [string, string];
        if (this.home.db.all("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", `c_${collection}`).length) this.erase(tx, collection, id, sources, true);
      }
      this.home.db.scrub?.();
      this.home.commit(tx);
      remember(this.home.db, "rewound", JSON.stringify({ token: kept.token, at: kept.at, to: kept.to, undo: kept.undo, last }));
    });
    this.home.forget();
  }

  /** again: it was erased before, and an older copy of the database brought it back, perhaps from when it was in use. */
  private erase(tx: Tx, collection: string, id: string, sources: Set<string>, again = false): string {
    if (!again) this.home.collection(collection);
    // Then nobody waits for the archive, and what is there need not come back only to go.
    if (!again) {
      const row = this.home.raw(collection, id) ?? fail("not_found", `There is no "${id}" in ${collection}`);
      this.home.cold.back(collection, [id]);
      if (!row.deletedAt) return fail("refused", "Delete it first", "delete can be undone. purge cannot.");
    }
    // Earlier versions of the record may have used other files. They go too.
    this.home.db.all("DELETE FROM file_uses WHERE collection = ? AND record >= ? AND record < ?", `~${collection}`, `${id}/`, `${id}0`);
    const files = this.home.db.all("DELETE FROM file_uses WHERE collection = ? AND record = ? RETURNING file", collection, id);
    if (again) this.home.db.all("DELETE FROM links WHERE collection = ? AND record = ?", collection, id);
    this.home.db.all(`DELETE FROM ${table(collection)} WHERE id = ?`, id);
    // What a person approved ran again, with ids of its own. Such a request is known by the transaction it became, or the file it brought in.
    const made = this.home.db.all("SELECT DISTINCT tx FROM journal WHERE collection = ? AND record = ?", collection, id).map((r) => String(r.tx));
    let asked: string[] = [];
    // One for each table that schema.ts says holds words of records. A test looks into all tables for what is left.
    const clear: Record<(typeof COPIES)[number], () => void> = {
      journal: () => {
        this.home.db.all("UPDATE journal SET before = NULL, after = NULL, reason = NULL WHERE collection = ? AND record = ?", collection, id);
        // Whoever guesses what was sent could check it with this.
        this.home.db.all("UPDATE journal SET said = NULL WHERE said IS NOT NULL AND tx IN (SELECT value FROM json_each(?))", JSON.stringify(made));
      },
      changes: () => {
        const found = this.home.changes.without(id, made);
        asked = found.asked;
        for (const file of found.files) if (this.home.db.all("SELECT 1 FROM files WHERE id = ? AND gone = 0", file).length) sources.add(file);
        this.home.drafts.lessened(found.sets, tx.now.toISOString());
      },
      // And the files of the archive.
      former: () => (this.home.stacks.without(collection, id), this.home.cold.without(collection, id)),
      opened: () => this.home.locks.without(collection, id),
      requests: () => this.home.db.all("DELETE FROM requests WHERE instr(response, ?) > 0", id),
      notes: () => this.home.db.all("DELETE FROM notes WHERE record = ?1 OR instr(text, ?1) > 0", id),
      outbox: () => {
        // What was sent by versions before 0.8.3 still has its words.
        this.home.db.all("UPDATE outbox SET body = '' WHERE state = 'sent' AND hook != '' AND body != ''");
        // A message may hold its words without its id. Then it is known by the record or the moment it was about. One still waiting is not sent any more.
        this.home.db.all("DELETE FROM outbox WHERE record = ?1 OR instr(body, ?1) > 0 OR (hook != '' AND state != 'sent' AND at IN (SELECT at FROM journal WHERE collection = ?2 AND record = ?1 UNION ALL SELECT value FROM json_each(?3)))", id, collection, JSON.stringify(asked));
      },
      notices: () => this.home.db.all("UPDATE notices SET title = NULL, text = NULL, records = NULL WHERE title IS NOT NULL AND instr(records, ?) > 0", id),
      inbox: () => this.home.db.all("DELETE FROM inbox WHERE body IS NOT NULL AND instr(body, ?) > 0", id),
      files: () => {
        for (const { file } of files)
          // What something else uses, now or in an earlier version, stays with the usual time.
          this.home.db.all(`UPDATE files SET gone = 1, name = '' WHERE id = ?1 AND NOT EXISTS(SELECT 1 FROM links WHERE file = ?1)
            AND NOT EXISTS(SELECT 1 FROM file_uses WHERE file = ?1)`, file!);
      },
    };
    for (const name of COPIES) clear[name]();
    tx.subjects.add(collection);
    tx.notes.push({ purged: `${collection}/${id}` });
    return id;
  }
}
