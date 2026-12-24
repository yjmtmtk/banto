import type { Imports } from "./batches.ts";
import { ANY_ROLE, change, changesOf, differing, type Glimpse, LAST_IN_TX, type Tx, type WriteOptions } from "./change.ts";
import type { Drafts } from "./drafts.ts";
import { BantoError, fail } from "./errors.ts";
import { actorVar, type Scope, table, type Var } from "./expr.ts";
import type { Lookup } from "./fields.ts";
import { alike } from "./json.ts";
import { lines } from "./lines.ts";
import type { Subject } from "./overlap.ts";
import { apart, type Links, onlyMoved } from "./links.ts";
import { type Db, PAGE_MAX, type Params, type SqlRow, type SqlValue } from "./sql.ts";
import { type Actor, type Blueprint, type Collection, type Data, type Grant, isComputed, isFound, type Role, type Row, type Verb } from "./types.ts";

const PAGE = 50;

/** What this needs of the workspace. */
export interface Archive {
  readonly db: Db;
  readonly blueprint: Blueprint;
  readonly drafts: Drafts;
  readonly imports: Imports;
  readonly links: Links;
  time(): Date;

  // What they may do.
  isOwner(actor: Actor): boolean;
  runsWorkspace(actor: Actor): boolean;
  role(actor: Actor): Role | null;
  grant(actor: Actor, collection: string, verb: Verb): Grant | null;
  need(actor: Actor, collection: string, verb: Verb): Grant;
  readable(actor: Actor, collection: string): Set<string>;
  writable(actor: Actor, collection: string, grant: Grant, data: Data): void;
  /** Who alone may approve, or null for the owner, when it would be the one who asks. */
  unless(asker: Actor, by: SqlValue | undefined): string | null;

  // Reading.
  collection(name: string): Collection;
  raw(collection: string, id: unknown): Row | null;
  visible(actor: Actor, collection: string, id: string): Data | null;
  over(collection: string, now: Date, vars?: Record<string, Var>, alias?: string): (params: Params) => Scope;
  holds(condition: string, make: (params: Params) => Scope, record?: Subject): boolean;
  glimpse(actor: Actor, changes: Data[], brief?: boolean): (Glimpse | null)[];
  namesIn(changes: Data[], reader: Actor): Record<string, string>;

  // Writing.
  write(actor: Actor, op: string, input: Data, options: WriteOptions, fn: (tx: Tx) => Data | (() => Data), approver?: string | null): Data;
  put(tx: Tx, collection: string, id: string, before: Row | null, after: Data | null): unknown;
  lookup(actor: Actor | null): Lookup;
  /** The record someone wants to change, or a refusal. */
  target(tx: Tx, collection: string, id: string, version: unknown, grant: Grant): Row;
  store(tx: Tx, collection: string, before: Row, changes: Data, look: Lookup): unknown;
  enforce(tx: Tx, collection: string, id: string, verb: Verb, grant: Grant): void;
  /** What they see of a record once it is written. */
  after(actor: Actor, collection: string, id: string): Data;
}

/** What was: the journal, the versions of a record, and going back, whether a whole transaction or one record. */
export class Past {
  private readonly home: Archive;
  constructor(home: Archive) {
    this.home = home;
  }

  list(actor: Actor, input: Data) {
    if (!this.home.runsWorkspace(actor) && !this.home.role(actor)?.journal) fail("forbidden", "You may not read the journal");
    const { collection, id, tx, by, before } = input as { collection?: string; id?: string; tx?: string; by?: string; before?: number };
    const limit = Math.min(Math.max(1, Number(input.limit ?? PAGE)), PAGE_MAX);
    const where: string[] = [];
    const params: SqlValue[] = [];
    const add = (sql: string, value: SqlValue | undefined) => {
      if (value === undefined) return;
      where.push(sql);
      params.push(value);
    };
    add("collection = ?", collection);
    add("record = ?", id);
    add("tx = ?", tx);
    add("actor = ?", by);
    add("seq < ?", before);
    // Reading the journal shows who did what, not more of the records than this member may read anyway.
    const all = this.home.runsWorkspace(actor);
    if (!all) add("collection IN (SELECT value FROM json_each(?))", JSON.stringify(Object.keys(this.home.blueprint.collections).filter((c) => this.home.grant(actor, c, "read"))));
    const rows = this.home.db.all(
      `SELECT * FROM journal${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY seq DESC LIMIT ${limit + 1}`, ...params);
    const page = rows.slice(0, limit).map((r) => ({ r, collection: r.collection, record: r.record, before: r.before ? (JSON.parse(String(r.before)) as Data) : null, after: r.after ? (JSON.parse(String(r.after)) as Data) : null }));
    const seen = this.home.glimpse(actor, page.map(({ r, ...c }) => ({ ...c, reason: r.reason })), true);
    const entries = page.flatMap(({ r }, i) => {
      const part = seen[i];
      if (!part) return [];
      const pick = (d: Data | null) => (d ? Object.fromEntries(part.changed.map((n) => [n, d[n] ?? null])) : null);
      return [{
        seq: Number(r.seq), tx: r.tx, at: r.at, by: r.actor, ...(r.agent ? { viaAi: true } : {}), ...(r.via ? { via: r.via } : {}),
        ...(r.approver ? { approvedBy: r.approver } : {}),
        ...(r.proof ? { proof: r.proof } : {}),
        op: r.op,
        ...(part.reason ? { reason: part.reason } : {}),
        ...(r.collection
          ? { collection: r.collection, id: r.record, title: part.title, version: r.version, before: pick(part.before), after: pick(part.after) }
          : { note: part.after }),
      }];
    });
    return { entries, names: this.home.namesIn(entries, actor), next: rows.length > limit ? Number(page.at(-1)!.r.seq) : null };
  }

  lastBy(collection: string, id: string): string {
    const last = this.home.db.all("SELECT actor, via FROM journal WHERE collection = ? AND record = ? ORDER BY seq DESC LIMIT 1", collection, id)[0];
    return last ? `, last changed by ${String(last.actor)}${last.via ? ` through ${String(last.via)}` : ""}` : "";
  }

  // ---- Undo ----

  undo(actor: Actor, input: Data, options: WriteOptions) {
    const id = String(input.tx);
    if (!this.home.runsWorkspace(actor) && !this.home.role(actor)?.undo) fail("forbidden", "You may not undo");
    return this.home.write(actor, "undo", input, options, (tx) => {
      const first = this.home.db.all("SELECT actor, approver FROM journal WHERE tx = ? LIMIT 1", id)[0];
      const own = first?.actor === actor.id;
      if (!first || (!own && !this.home.runsWorkspace(actor))) return fail("not_found", `There is no transaction "${id}"`);
      // An undo is in the journal and can be undone too. Only what a person approved is not reversed without asking.
      if (!this.home.isOwner(actor) && first.approver) {
        // Whoever alone could approve it is the one to ask before it is taken back.
        const row = this.home.db.all("SELECT named FROM asks WHERE state = 'approved' AND json_extract(result, '$.tx') = ?", id)[0];
        for (const by of row?.named ? (JSON.parse(String(row.named)) as (string | null)[]) : [ANY_ROLE]) tx.asks.push({ why: "undoing what a person approved", ...(by === ANY_ROLE ? {} : { by: this.home.unless(actor, by) }) });
      }
      // What people have read does not come back with the records, and they may act on it.
      const told = this.home.runsWorkspace(actor) ? this.home.db.all("SELECT member, title, state FROM notices WHERE tx = ? AND title IS NOT NULL ORDER BY at LIMIT 20", id) : [];
      if (told.length) tx.more = { alreadyTold: told, aboutTold: "These notices went out with it, or are on their way (waiting), and are not taken back. Tell the person, so that nobody acts on them." };
      return { ...this.revert(tx, id, input.leaveChanged === true), ...tx.more };
    });
  }

  revert(tx: Tx, id: string, leave = false): Data {
    tx.undoes = id;
    const imported = this.home.db.all("SELECT * FROM imports WHERE tx = ?", id)[0];
    if (imported) return this.home.imports.giveBack(tx, imported, leave);
    if (this.home.db.all("SELECT 1 FROM journal WHERE tx = ? AND collection IS NULL LIMIT 1", id).length)
      return fail("refused", "undo does not work on the blueprint or members", "To go back to an earlier blueprint, pass its number as revision to apply.");
    const changes = this.changesIn(id);
    // What was released can be corrected and released again.
    const prepared = this.home.drafts.takenBack(tx, id);
    const lost: Data[] = [];
    let records = 0;
    for (const r of changes) {
      const collection = String(r.collection);
      if (!this.home.blueprint.collections[collection]) return fail("refused", `The blueprint no longer has the collection "${collection}"`);
      const back = this.putBack(tx, r, lost);
      if (back === "changed") return fail("conflict", `"${String(r.record)}" in ${collection} has changed since`, "Undo the newer transactions first, or correct it with update.");
      if (back === "done") records++;
    }
    if (changes.length && !records) return fail("refused", "Other records use what this made, or would have it made again", "Change or delete those first.");
    return { undone: id, records, ...(prepared ? { prepared } : {}), ...(lost.length ? { lost } : {}) };
  }

  /** Puts a record back to what it was before one change in the journal, or says why not. Whoever takes anything back does it here. */
  putBack(tx: Tx, r: SqlRow, lost: Data[]): "done" | "changed" | "stays" {
    const { blueprint: bp } = this.home;
    const [collection, id] = [String(r.collection), String(r.record)];
    const [before, after] = [r.before, r.after].map((d) => (d ? (JSON.parse(String(d)) as Data) : null)) as [Data | null, Data | null];
    // A link that only followed follows again by itself, and what a link made stays as long as others use it.
    if (onlyMoved(bp, { collection, before, after }) || (!before && this.home.links.holds(collection, id))) return "stays";
    const row = this.home.raw(collection, id);
    const own = (data: Data | null) => data && apart(bp, collection, data).own;
    // What changed and was taken back since is as it was.
    if (!row || (row.version !== r.version && !alike(own(row.deletedAt ? null : row.data), own(after)))) return "changed";
    this.home.put(tx, collection, id, row, before && { ...this.restorable(collection, own(before)!, lost), ...apart(bp, collection, row.data).links });
    return "done";
  }

  /** What comes back may refer to something that was deleted since. Whoever writes otherwise is told at once, and whoever deletes, that it is in use. */
  assertThere(tx: Tx) {
    if (tx.op !== "undo") return;
    const wanted = new Map<string, Map<string, string>>();
    for (const { collection, record, before, after } of changesOf(tx))
      for (const [name, def] of Object.entries((after && this.home.blueprint.collections[collection]?.fields) ?? {})) {
        if (def.type !== "ref" || alike(before?.[name], after![name])) continue;
        const there = wanted.get(def.to) ?? new Map<string, string>();
        for (const id of [after![name] ?? []].flat() as string[]) there.set(id, `"${record}" in ${collection}`);
        wanted.set(def.to, there);
      }
    for (const [to, ids] of wanted) {
      const gone = this.home.db.all(`SELECT value AS id FROM json_each(?) j WHERE NOT EXISTS (SELECT 1 FROM ${table(to)} r WHERE r.id = j.value AND r.deleted_at IS NULL) LIMIT 1`, JSON.stringify([...ids.keys()]))[0];
      if (gone) fail("conflict", `${ids.get(String(gone.id))} refers to "${String(gone.id)}" in ${to}, which was deleted since`, "Undo that deletion first.");
    }
  }

  /** What a transaction did to each record, from first to last, the newest first. An import writes in batches, so what one of them wrote another can go on with. */
  changesIn(id: string, below = Number.MAX_SAFE_INTEGER, limit = -1): SqlRow[] {
    return this.home.db.all(
      `SELECT j.seq, j.collection, j.record, j.version, j.after, (SELECT f.before FROM journal f WHERE f.collection = j.collection AND f.record = j.record AND f.tx = j.tx ORDER BY f.seq LIMIT 1) AS before
        FROM journal j WHERE j.tx = ? AND j.seq < ? AND ${LAST_IN_TX} ORDER BY j.seq DESC LIMIT ?`, id, below, limit);
  }

  /** Earlier content, without files whose content is gone. Everything else comes back, and the answer says what did not. */
  private restorable(collection: string, data: Data, lost: Data[]): Data {
    const result = { ...data };
    for (const [field, def] of Object.entries(this.home.blueprint.collections[collection]!.fields)) {
      if (def.type !== "file" || !result[field]) continue;
      const kept = this.standing(field, result[field], lost);
      if (def.multiple) result[field] = kept;
      else if (!kept.length) delete result[field];
      if (def.required && !kept.length) fail("refused", `The file in ${field} no longer exists, and ${field} cannot be empty`, "Put the other values back with update, and choose another file.");
    }
    return result;
  }

  private standing(field: string, value: unknown, lost: Data[]): string[] {
    return ([value ?? []].flat() as string[]).filter((id) => {
      const row = this.home.db.all("SELECT name, gone, gone_at FROM files WHERE id = ?", id)[0];
      if (row && !row.gone) return true;
      lost.push({ field, file: id, ...(row?.name ? { name: row.name } : {}), ...(row?.gone_at ? { deletedAt: row.gone_at } : {}) });
      return false;
    });
  }

  // ---- Versions of a record ----

  /** Every version is in the journal. Whoever may change a record reads its history, in the fields they may read. */
  versions(actor: Actor, input: Data): Data {
    const { collection, id, version, compare, before } = input as { collection: string; id: string; version?: number; compare?: number; before?: number };
    const all = this.home.runsWorkspace(actor);
    if (!all) this.home.need(actor, collection, "read");
    this.home.collection(collection);
    const row = this.home.raw(collection, id);
    // Nobody sees more records or fields here than they may read now, whatever else their role allows.
    if (!row || (!all && !this.home.visible(actor, collection, id))) return fail("not_found", `There is no "${id}" in ${collection}`);
    if (!all && !this.home.role(actor)?.journal && !this.mayChange(actor, collection, row))
      return fail("forbidden", `You may read "${id}", but not its history`, "The history is for whoever may change the record, or read the journal.");
    const readable = all ? null : this.home.readable(actor, collection);
    const pick = (data: Data) => Object.fromEntries(Object.entries(data).filter(([name]) => (readable?.has(name) ?? true) && Object.hasOwn(this.home.collection(collection).fields, name)));
    const who = (r: SqlRow, reason = this.home.glimpse(actor, [change(r)], true)[0]?.reason) => ({ at: r.at, by: r.actor, ...(r.via ? { via: r.via } : {}), ...(r.approver ? { approvedBy: r.approver } : {}), op: r.op, ...(reason ? { reason } : {}), tx: r.tx });

    if (version === undefined) {
      if (compare !== undefined) return fail("invalid", "compare goes with version");
      const limit = Math.min(Math.max(1, Number(input.limit ?? 20)), PAGE_MAX);
      const rows = this.home.db.all(`SELECT * FROM journal WHERE collection = ? AND record = ?${before ? " AND version < ?" : ""} ORDER BY seq DESC LIMIT ${limit + 1}`, collection, id, ...(before ? [before] : []));
      const short = (v: unknown) => (typeof v === "string" && v.length > 100 ? `${v.slice(0, 100)}… (${v.length} characters)` : (v ?? null));
      const seen = this.home.glimpse(actor, rows.slice(0, limit).map(change), true);
      const versions = rows.slice(0, limit).map((r, i) => {
        // The number of a version goes on also when all that changed is hidden, or the versions would seem to have gaps.
        const [b, a] = [seen[i]?.before, seen[i]?.after].map((d) => (d ? pick(d) : null));
        return {
          version: r.version, ...who(r, seen[i]?.reason), ...(!r.before ? { new: true } : !r.after ? { deleted: true } : {}),
          ...(a && b ? { changed: Object.fromEntries(differing(b, a).map((n) => [n, { before: short(b[n]), after: short(a[n]) }])) } : {}),
        };
      });
      return { current: row.version, versions, next: rows.length > limit ? rows[limit - 1]!.version : null };
    }
    const read = (n: number) => {
      if (n === 0 || n === row.version) return { data: pick(row.data), about: { version: row.version, current: true } };
      const { data, entry } = this.versionOf(collection, id, n);
      return { data: pick(data), about: { version: n, ...who(entry) } };
    };
    const one = read(version);
    if (compare === undefined) {
      const lost: Data[] = [];
      for (const [name, def] of Object.entries(this.home.collection(collection).fields)) if (def.type === "file") this.standing(name, one.data[name], lost);
      return { ...one.about, record: { id, ...one.data }, ...(lost.length ? { goneFiles: lost } : {}) };
    }
    const two = read(compare);
    return {
      from: one.about, to: two.about,
      changed: Object.fromEntries(differing(one.data, two.data).map((name) => {
        const [a, b] = [one.data[name] ?? null, two.data[name] ?? null];
        // For a long text, only the lines that differ. The rest would fill the AI's context.
        return [name, typeof a === "string" && typeof b === "string" && a.length + b.length > 400 ? { lines: lines(a, b).map((l) => `${l.kind} ${l.text}`).join("\n") } : { from: a, to: b }];
      })),
    };
  }

  private versionOf(collection: string, id: string, version: number): { data: Data; entry: SqlRow } {
    const entry = this.home.db.all("SELECT * FROM journal WHERE collection = ? AND record = ? AND version = ?", collection, id, version)[0];
    if (!entry) return fail("not_found", `"${id}" has no version ${version}`, "history lists the versions.");
    if (!entry.after) return fail("refused", `Version ${version} is where it was deleted`, "Choose the one before it.");
    return { data: JSON.parse(String(entry.after)) as Data, entry };
  }

  private mayChange(actor: Actor, collection: string, row: Row): boolean {
    const grant = this.home.grant(actor, collection, "update");
    if (!grant || !grant.where) return !!grant;
    // Someone's own record stays theirs to look back on, also once it is approved or published.
    if (row.createdBy === actor.id && this.home.visible(actor, collection, row.id)) return true;
    return !row.deletedAt && this.home.holds(grant.where, this.home.over(collection, this.home.time(), { actor: actorVar(actor) }), { collection, id: row.id });
  }

  /** Puts a record back to an earlier version, as a new version. Later changes stay in the history, and undo works on it. */
  restore(actor: Actor, input: Data, options: WriteOptions) {
    return this.home.write(actor, "restore", input, options, (tx) => this.bringBack(tx, input));
  }

  bringBack(tx: Tx, input: Data): () => Data {
    const { collection, id, version } = input as { collection: string; id: string; version: number };
    const grant = this.home.need(tx.actor, collection, "update");
    if (this.home.runsWorkspace(tx.actor) && this.home.raw(collection, id)?.deletedAt) {
      const last = this.home.db.all("SELECT tx FROM journal WHERE collection = ? AND record = ? ORDER BY seq DESC LIMIT 1", collection, id)[0];
      fail("refused", "It is deleted", `Bring it back first, with undo of ${String(last?.tx)}.`);
    }
    const row = this.home.target(tx, collection, id, undefined, grant);
    const { data } = this.versionOf(collection, id, version);
    const lost: Data[] = [];
    const kept: string[] = [];
    const changes: Data = {};
    for (const [name, def] of Object.entries(this.home.collection(collection).fields)) {
      if (isComputed(def) || isFound(def) || alike(data[name], row.data[name])) continue;
      let value = data[name] ?? null;
      if (def.type === "file" && value !== null) {
        const there = this.standing(name, value, lost);
        // With nothing left of the old one, the file it has now is better than none.
        if (!there.length) continue;
        if (def.multiple) value = there;
      }
      try {
        // A state or an approval only changes through its action, also when going back.
        this.home.writable(tx.actor, collection, grant, { [name]: value });
        changes[name] = value;
      } catch (e) {
        if (!(e instanceof BantoError)) throw e;
        kept.push(name);
      }
    }
    if (Object.keys(changes).length) {
      // They point to records it pointed to before, which this person need not see.
      this.home.store(tx, collection, row, changes, { ...this.home.lookup(tx.actor), record: this.home.lookup(null).record! });
      this.home.enforce(tx, collection, id, "update", grant);
    }
    tx.more = {
      ...(kept.length ? { kept, note: "The fields in kept stay as they are now, because only an action or someone else may change them." } : {}),
      ...(lost.length ? { lost } : {}),
    };
    return () => ({ record: this.home.after(tx.actor, collection, id), restored: version, changed: Object.keys(changes), ...tx.more });
  }
}
