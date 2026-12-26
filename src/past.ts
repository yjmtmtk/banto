import type { Reads } from "./reads.ts";
import { OUT } from "./events.ts";
import type { Imports } from "./batches.ts";
import { within } from "./actors.ts";
import { ANY_ROLE, change, changesOf, differing, type Glimpse, LAST_IN_TX, type Tx, type WriteOptions } from "./change.ts";
import type { Changes } from "./changes.ts";
import type { Drafts } from "./drafts.ts";
import { ObantoError, fail } from "./errors.ts";
import { actorVar, type Scope, table, type Var } from "./expr.ts";
import type { Lookup } from "./fields.ts";
import { alike } from "./json.ts";
import type { Locks } from "./locks.ts";
import { lines } from "./lines.ts";
import type { Subject } from "./overlap.ts";
import { apart, type Links } from "./links.ts";
import { inTheWay, type Later, short, type Since } from "./since.ts";
import type { Stacks } from "./stacks.ts";
import { type Db, PAGE_MAX, type Params, type SqlRow, type SqlValue } from "./sql.ts";
import type { Sight } from "./rights.ts";
import { type Actor, type Blueprint, type Collection, type Data, type Grant, isComputed, isFound, isOpen, type Role, type Row, type Verb } from "./types.ts";

/** How many records of one change a list shows. */
const SHOWN = 20;

/** What this needs of the workspace. */
export interface Archive {
  readonly db: Db;
  readonly reads: Reads;
  readonly blueprint: Blueprint;
  /** The revision of the blueprint. */
  readonly rev: number;
  readonly changes: Changes;
  readonly drafts: Drafts;
  readonly imports: Imports;
  readonly links: Links;
  readonly locks: Locks;
  readonly since: Since;
  readonly stacks: Stacks;
  time(): Date;

  // What they may do.
  isOwner(actor: Actor): boolean;
  runsWorkspace(actor: Actor): boolean;
  roles(actor: Actor): Role[];
  grants(actor: Actor, collection: string, verb: Verb): Grant[];
  runGrants(actor: Actor, action: string): Grant[];
  fitting(grants: Grant[], make: (params: Params) => Scope, record?: Subject): Grant[];
  sight(actor: Actor, collection: string): Sight | null;
  need(actor: Actor, collection: string, verb: Verb): Grant[];
  sees(actor: Actor, collection: string, id: string): Set<string>;
  writable(actor: Actor, collection: string, grants: Grant[], data: Data): Grant[];
  /** Who alone may approve, or null for the owner, when it would be the one who asks. */
  unless(asker: Actor, by: SqlValue | string[] | undefined): string | string[] | null;

  // Reading.
  collection(name: string): Collection;
  raw(collection: string, id: unknown): Row | null;
  visible(actor: Actor, collection: string, id: string): Data | null;
  over(collection: string, now: Date, vars?: Record<string, Var>, alias?: string): (params: Params) => Scope;
  holds(condition: string, make: (params: Params) => Scope, record?: Subject): boolean;
  glimpse(actor: Actor, changes: Data[], stored?: boolean, counts?: (i: number) => boolean): (Glimpse | null)[];
  namesIn(changes: Data[], reader: Actor): Record<string, string>;

  // Writing.
  apply(actor: Actor, input: Data, options: WriteOptions): Data;
  write(actor: Actor, op: string, input: Data, options: WriteOptions, fn: (tx: Tx) => Data | (() => Data), approver?: string | null): Data;
  put(tx: Tx, collection: string, id: string, before: Row | null, after: Data | null): unknown;
  lookup(actor: Actor | null): Lookup;
  /** The record someone wants to change, or a refusal. */
  target(tx: Tx, collection: string, id: string, version: unknown, grants: Grant[]): { row: Row; grants: Grant[] };
  store(tx: Tx, collection: string, before: Row, changes: Data, look: Lookup): unknown;
  enforce(tx: Tx, collection: string, id: string, verb: Verb, grants: Grant[]): void;
  /** What they see of a record once it is written. */
  after(actor: Actor, collection: string, id: string): Data;
}

/** What it takes to put a record back to what it was before one change. */
export interface Back {
  row: SqlRow;
  collection: string;
  id: string;
  now: Row | null;
  before: Data | null;
  after: Data | null;
  /** The fields that change wrote. Only these go back. */
  wrote: string[];
  /** What stands in the way, or null. */
  way: Later | null;
  /** It is as it was already. */
  there: boolean;
}

/** What was: the journal, the versions of a record, and going back, whether a whole transaction or one record. */
export class Past {
  private readonly home: Archive;
  constructor(home: Archive) {
    this.home = home;
  }

  /** Somebody in those of their roles that may undo. */
  private undoer = (actor: Actor) => (this.home.runsWorkspace(actor) ? actor : within(actor, (one) => !!this.home.roles(one)[0]?.undo));
  mayUndo = (actor: Actor) => this.undoer(actor) !== null;
  /**
   * Somebody in those of their roles that may read what others did, or null when none may. Everybody reads what they did themselves. What others did is seen
   * as these roles see it: another one may show more of the records, but not what was done with them.
   */
  reader = (actor: Actor) => (this.home.runsWorkspace(actor) ? actor : within(actor, (one) => !!this.home.roles(one)[0]?.journal));

  /** What they see of these rows of the journal. */
  private look(actor: Actor, rows: SqlRow[]): (Glimpse | null)[] {
    const reader = this.reader(actor);
    // Whoever made a record knows what they wrote.
    const all = this.home.glimpse(actor, rows.map(change), true, (i) => !(this.home.reads.made(rows[i]!.actor) && !rows[i]!.before));
    if (reader === actor || !reader) return all;
    const theirs = this.home.glimpse(reader, rows.map(change), true);
    return rows.map((r, i) => (r.actor === actor.id ? all[i]! : theirs[i]!));
  }

  /** The rows of the journal somebody may look at, as a condition. Reading it shows who did what, not more of the records than they may read anyway. */
  private open(actor: Actor, asked: { collection?: string | undefined; id?: string | undefined; by?: string | undefined }) {
    const where: string[] = [];
    const values: SqlValue[] = [];
    const add = (sql: string, ...given: (SqlValue | undefined)[]) => {
      if (given.includes(undefined)) return;
      where.push(sql.replace(/\?/g, () => `?${values.push(given.shift() as SqlValue)}`));
    };
    // SQLite does not know how many rows each of these finds. A + keeps it from an index: one person's part is smaller than a collection, and that than what somebody did there.
    const reader = this.reader(actor);
    const own = reader !== actor;
    const less = own ? "+" : "";
    add(`${less}@.collection = ?`, asked.collection);
    add(`${less}@.record = ?`, asked.id);
    add(`${own || asked.collection !== undefined || asked.id !== undefined ? "+" : ""}@.actor = ?`, asked.by);
    const seen = (who: Actor) => Object.keys(this.home.blueprint.collections).filter((c) => this.home.sight(who, c));
    // Of one collection it is known beforehand whether they see it.
    const sees = (who: Actor): [sql: string, ...SqlValue[]] =>
      asked.collection === undefined ? ["+@.collection IN (SELECT value FROM json_each(?))", JSON.stringify(seen(who))] : [seen(who).includes(asked.collection) ? "1" : "0"];
    if (!reader) add("@.actor = ?", actor.id);
    // Some of their roles read what others did, in what these see.
    else if (own) {
      const [sql, ...list] = sees(reader);
      if (sql !== "1") add(`(+@.actor = ? OR ${sql})`, actor.id, ...list);
    }
    if (!this.home.runsWorkspace(actor)) {
      const [sql, ...list] = sees(actor);
      if (sql === "0") where.splice(0, where.length, sql);
      else if (sql !== "1") add(sql, ...list);
    }
    return {
      of: (alias: string) => where.map((w) => ` AND ${w.replaceAll("@", alias)}`).join(""),
      /** The same for the rows of one change, which are found by it alone. */
      among: (alias: string) => where.map((w) => ` AND +${w.replace(/^\+/, "").replaceAll("@", alias)}`).join(""),
      values,
    };
  }

  /**
   * What was done, the newest first: one entry for each change, however many records it wrote. An import writes in many steps, with other changes in between,
   * and stands where it wrote last. So this goes from one change to the one before it, past all rows of the first.
   */
  done(actor: Actor, asked: { collection?: string; id?: string; by?: string; before?: number; limit: number }): { items: Data[]; next: number | null } {
    const by = asked.by ?? (this.reader(actor) ? undefined : actor.id);
    return this.home.stacks.along({ collection: asked.collection, id: asked.id, by }, asked.before, (floor) => {
      const page = this.page(actor, asked);
      // What is older than the last one shown may be in the archive.
      return { answer: { items: page.items, next: page.next ?? (floor ? floor + 1 : null) }, enough: page.next !== null || page.items.length >= asked.limit };
    });
  }

  private page(actor: Actor, asked: { collection?: string; id?: string; by?: string; before?: number; limit: number }): { items: Data[]; next: number | null } {
    const { of, among, values } = this.open(actor, asked);
    const [before, count] = [`?${values.length + 1}`, `?${values.length + 2}`];
    const first = (rest: string) => `SELECT j.seq FROM journal j WHERE ${rest}${of("j")} ORDER BY j.seq DESC LIMIT 1`;
    const found = this.home.db.all(
      `WITH RECURSIVE way(seq, tx, low) AS (
        SELECT f.seq, f.tx, (SELECT min(m.seq) FROM journal m WHERE m.tx = f.tx) FROM journal f WHERE f.seq = (${first(`j.seq < ${before}`)})
        UNION ALL
        SELECT f.seq, f.tx, (SELECT min(m.seq) FROM journal m WHERE m.tx = f.tx) FROM way w JOIN journal f ON f.seq = (${first("j.seq < CASE WHEN w.seq - w.low + 1 = (SELECT count(*) FROM journal n WHERE n.tx = w.tx AND n.seq <= w.seq) THEN w.low ELSE w.seq END AND j.tx != w.tx")}))
      SELECT w.seq, w.tx FROM way w WHERE NOT EXISTS (SELECT 1 FROM journal l WHERE l.tx = w.tx AND l.seq > w.seq${among("l")}) LIMIT ${count}`,
      ...values, asked.before ?? Number.MAX_SAFE_INTEGER, asked.limit + 1);
    const page = found.slice(0, asked.limit);
    return { items: this.told(actor, page.map((r) => String(r.tx)), SHOWN, asked), next: found.length > asked.limit ? Number(page.at(-1)!.seq) : null };
  }

  /** One change of the journal, as one entry. null when there is none, or none of it is for them. */
  whole = (actor: Actor, tx: string): Data | null => this.home.stacks.whole(tx, () => this.one(actor, tx));

  private one(actor: Actor, tx: string): Data | null {
    const seen = this.told(actor, [tx], PAGE_MAX, {})[0];
    if (seen) return seen;
    // Whoever only writes, and reads nothing of it, still hears that what they did is there.
    const own = this.home.db.all("SELECT at, actor, op FROM journal WHERE tx = ? AND actor = ? LIMIT 1", tx, actor.id)[0];
    return own ? { change: tx, state: "done", at: own.at, by: own.actor, op: own.op, records: [{ hidden: true }] } : null;
  }

  /** These changes, with the first records of each. */
  private told(actor: Actor, list: string[], most: number, asked: { collection?: string; id?: string; by?: string }): Data[] {
    const { among, values } = this.open(actor, asked);
    const rows = this.home.db.all(
      `SELECT j.*, t.key AS place FROM json_each(?${values.length + 1}) t JOIN journal j ON j.seq IN (SELECT s.seq FROM journal s WHERE s.tx = t.value${among("s")} ORDER BY s.seq LIMIT ?${values.length + 2}) ORDER BY t.key, j.seq`,
      ...values, JSON.stringify(list), most);
    const seen = this.look(actor, rows);
    const items = new Map<string, Data & { records: Data[] }>();
    const count = new Map<string, number>();
    for (const [i, r] of rows.entries()) {
      const [part, tx] = [seen[i], String(r.tx)];
      count.set(tx, (count.get(tx) ?? 0) + 1);
      if (!part) continue;
      const item = items.get(tx) ?? {
        change: tx, state: "done", at: r.at, by: r.actor, ...(r.agent ? { viaAi: true } : {}), ...(r.via ? { via: r.via } : {}),
        ...(r.approver ? { approvedBy: r.approver } : {}), ...(r.proof ? { proof: r.proof } : {}), op: r.op, ...(r.undoes ? { undoes: r.undoes } : {}), records: [],
      };
      items.set(tx, item);
      if (part.reason) item.reason ??= part.reason;
      const pick = (d: Data | null) => (d ? Object.fromEntries(part.changed.map((n) => [n, d[n] ?? null])) : null);
      if (r.collection) item.records.push({ collection: r.collection, id: r.record, title: part.title, version: r.version, before: pick(part.before), after: pick(part.after) });
      else item.notes = [...((item.notes as unknown[]) ?? []), part.after];
    }
    for (const [tx, item] of items) if (count.get(tx) === most) {
      const all = Number(this.home.db.all(`SELECT count(*) n FROM journal s WHERE s.tx = ?${values.length + 1}${among("s")}`, ...values, tx)[0]!.n);
      if (all > most) item.of = all;
    }
    return list.flatMap((tx) => items.get(tx) ?? []);
  }

  /** The undo that took this back, unless that was taken back too. */
  undoneBy(tx: string, depth = 0): string | null {
    if (depth > 50) return null;
    return this.home.db.all("SELECT tx FROM journal WHERE undoes = ? ORDER BY seq DESC LIMIT 10", tx).map((r) => String(r.tx)).concat(this.home.stacks.undoneBy(tx)).find((by) => !this.undoneBy(by, depth + 1)) ?? null;
  }

  lastBy(collection: string, id: string): string {
    const last = this.home.db.all("SELECT actor, via FROM journal WHERE collection = ? AND record = ? ORDER BY seq DESC LIMIT 1", collection, id)[0];
    return last ? `, last changed by ${String(last.actor)}${last.via ? ` through ${String(last.via)}` : ""}` : "";
  }

  // ---- Undo ----

  undo(actor: Actor, input: Data, options: WriteOptions) {
    const undoer = this.undoer(actor) ?? fail("forbidden", "You may not undo");
    const id = this.home.changes.txOf(String(input.change));
    const { first, design } = this.home.stacks.whole(id, () => ({ first: this.home.db.all("SELECT actor, approver, op FROM journal WHERE tx = ? LIMIT 1", id)[0], design: this.designIn(id) }));
    // Going back to the blueprint before is a change of the blueprint, with the same questions. With a requestId it may be the answer to the first try that is asked for.
    if (design && (design.revision === this.home.rev || options.requestId)) return { ...this.home.apply(actor, { revision: design.revision - 1, baseRevision: design.revision, rename: design.rename }, options), undone: id };
    return this.home.write(actor, "undo", input, options, (tx) => {
      const own = first?.actor === actor.id;
      if (!first || (!own && !this.home.runsWorkspace(actor))) return fail("not_found", `Nothing was done as "${String(input.change)}"`, "changes lists what was done. What is still open ends with withdraw.");
      // An undo brings back how things were. What went out stays out, so that it did has to stay on record.
      if (OUT.includes(String(first.op))) return fail("refused", `This was set off by ${first.op === "open" ? "a file being opened" : "an export"}, which cannot be taken back`, "If what it wrote is wrong, correct that with update.");
      if (undoer !== actor && !within(undoer, (one) => this.couldDo(one, id))) return fail("forbidden", "You may not undo this", "The role in which you may do it is not one that may undo.");
      // An undo is in the journal and can be undone too. Only what a person approved is not reversed without asking.
      if (!this.home.isOwner(actor) && first.approver) {
        // Whoever alone could approve it is the one to ask before it is taken back.
        const asked = this.home.changes.of(id).find((c) => c.round && c.decidedBy);
        for (const by of asked?.named ?? [ANY_ROLE]) tx.asks.push({ why: "undoing what a person approved", ...(by === ANY_ROLE ? {} : { by: by && this.home.unless(actor, by) }) });
      }
      // What people have read does not come back with the records, and they may act on it.
      const told = this.home.runsWorkspace(actor) ? this.home.db.all("SELECT member, title, state FROM notices WHERE tx = ? AND title IS NOT NULL ORDER BY at LIMIT 20", id) : [];
      if (told.length) tx.more = { alreadyTold: told, aboutTold: "These notices went out with it, or are on their way (waiting), and are not taken back. Tell the person, so that nobody acts on them." };
      return { ...this.revert(tx, id, input.leaveChanged === true), ...tx.more };
    });
  }

  /** Whether somebody may run what made this change or, where nothing was run, write in each record the fields it wrote. */
  private couldDo(actor: Actor, id: string): boolean {
    const rows = this.home.stacks.whole(id, () => this.home.db.all("SELECT op, collection, before, after FROM journal WHERE tx = ? AND collection IS NOT NULL", id));
    return rows.every((r) => {
      if (String(r.op).startsWith("run.")) return this.home.runGrants(actor, String(r.op).slice(4)).length > 0;
      const { before, after } = change(r) as { before: Data | null; after: Data | null };
      const fields = this.home.blueprint.collections[String(r.collection)]?.fields ?? {};
      // What follows from it by itself, such as a link that is found, nobody wrote.
      const wrote = !after ? [] : differing(before ?? {}, after).filter((n) => fields[n] && isOpen(fields[n]));
      return this.home.grants(actor, String(r.collection), !before ? "create" : after ? "update" : "delete").some((g) => !g.fields || wrote.every((n) => g.fields!.includes(n)));
    });
  }

  revert(tx: Tx, id: string, leave = false): Data {
    tx.undoes = id;
    const of = this.home.changes.of(id);
    const imported = of.find((c) => c.kind === "import") ?? (of.length ? undefined : this.home.imports.unknown(id));
    if (imported && this.home.stacks.holds(id)) return fail("refused", "This import is in the archive, and cannot be taken back as a whole", "Find its records and change or delete those. What they were before is in their history.");
    if (imported) return this.home.imports.giveBack(tx, imported, leave);
    const changes = this.home.stacks.whole(id, () => this.changesIn(id));
    if (changes.some((r) => r.collection === null))
      return fail("refused", "undo does not work on members, and of the blueprint only on the newest change", `To go back to an earlier blueprint, pass its number as revision to apply${((n) => (n ? `: the one before this was ${n - 1}` : ""))(this.designIn(id)?.revision)}.`);
    const backs = this.weigh(tx, changes);
    // What was released can be corrected and released again.
    const prepared = this.home.drafts.takenBack(tx, of);
    const lost: Data[] = [];
    const ways: Later[] = [];
    const count = { done: 0, stays: 0, there: 0, way: 0 };
    for (const back of backs) {
      const came = this.putBack(tx, back, lost);
      count[came]++;
      if (came === "way") ways.push(back.way!);
    }
    const free = count.done;
    if (ways.length && (!leave || !free))
      return fail("conflict", `${ways.length} of ${backs.length} ${backs.length > 1 ? "records have" : "record has"} changed since in what this wrote, or ${ways.length > 1 ? "are" : "is"} closed`,
        free ? `leaveChanged: true takes back the other ${free} and leaves these. Or undo the newer changes first.` : ways.every((w) => w.closed) ? "What is closed stays. Open it first, in a change of its own, and then change or delete it." : "Undo the newer changes first, or correct it with update.", { inTheWay: this.home.since.told(tx.actor, ways), records: ways.length, free });
    if (!free && backs.every((b) => b.before && b.after && !b.wrote.length)) return fail("refused", "That change wrote nothing, so there is nothing to take back");
    if (backs.length && !free) return count.there ? fail("conflict", "It was undone already, or is as it was before") : fail("refused", "Other records use what this made, or would have it made again", "Change or delete those first.");
    return {
      undone: id, records: free, ...(prepared ? { preparedAgain: prepared } : {}), ...(lost.length ? { lost } : {}),
      ...(ways.length ? { left: ways.length, leftAsTheyAre: this.home.since.told(tx.actor, ways) } : {}),
    };
  }

  /** The revision a change made of the blueprint, and the fields to rename when it goes back. */
  private designIn(id: string): { revision: number; rename: Record<string, string> } | null {
    const note = this.home.db.all("SELECT after FROM journal WHERE tx = ? AND collection IS NULL AND after->>'$.blueprint' IS NOT NULL LIMIT 1", id)[0];
    if (!note) return null;
    const { blueprint: revision, changes } = JSON.parse(String(note.after)) as { blueprint: number; changes: { path: string }[] };
    if (revision < 2) return null;
    const renamed = changes.flatMap(({ path }) => { const m = /^collections\.(\w+)\.fields\.(\w+) → (\w+)$/.exec(path); return m ? [[`${m[1]}.${m[3]}`, m[2]!]] : []; });
    return { revision, rename: Object.fromEntries(renamed) as Record<string, string> };
  }

  /**
   * What taking back these changes comes to, and what stands in the way of it. A change goes back field by field: what others changed beside it stays as it is
   * now. What it made or deleted goes back whole, so there any later change counts, and so does a record that was closed since.
   */
  weigh(tx: Tx, changes: SqlRow[]): Back[] {
    const { blueprint: bp } = this.home;
    const backs = changes.map((r): Back => {
      const [collection, id] = [String(r.collection), String(r.record)];
      if (!bp.collections[collection]) return fail("refused", `The blueprint no longer has the collection "${collection}"`);
      const own = (data: Data | null) => data && apart(bp, collection, data).own;
      const [before, after] = [r.before, r.after].map((d) => own(d ? (JSON.parse(String(d)) as Data) : null)) as [Data | null, Data | null];
      const now = this.home.raw(collection, id);
      const is = own(now && !now.deletedAt ? now.data : null);
      const base = { row: r, collection, id, now, before, after };
      const later = { collection, record: id, version: Number(r.version), was: after, is };
      const wrote = differing(before, after);
      const same = now?.version === r.version;
      if (before && after && is) {
        const fields = same ? [] : inTheWay(wrote, after, is, before);
        return { ...base, wrote, way: fields.length ? { ...later, fields } : null, there: !same && wrote.every((n) => alike(is[n], before[n])) };
      }
      const there = !!now && !same && alike(is, before);
      return { ...base, wrote, way: now && (same || there || alike(is, after)) ? null : { ...later, fields: differing(is, after) }, there };
    });
    const closed = this.home.locks.bars(tx, backs.flatMap((b) => (b.way || b.there ? [] : [{ collection: b.collection, record: b.id, version: 0, before: b.now!.deletedAt ? null : b.now!.data, after: this.asItWas(b) }])));
    for (const b of backs) if (closed.has(`${b.collection}/${b.id}`)) b.way = { collection: b.collection, record: b.id, version: Number(b.row.version), was: b.after, is: b.now!.deletedAt ? null : b.now!.data, fields: [], closed: true };
    return backs;
  }

  /** The record with what the change wrote put back, and all else as it is now. */
  private asItWas({ collection, now, before, after, wrote }: Back, put = (data: Data) => data): Data | null {
    if (!before) return null;
    if (!after) return { ...put(before), ...apart(this.home.blueprint, collection, now!.data).links };
    const data = { ...now!.data };
    for (const name of wrote) delete data[name];
    return { ...data, ...put(Object.fromEntries(wrote.filter((n) => Object.hasOwn(before, n)).map((n) => [n, before[n]]))) };
  }

  /** Puts a record back to what it was before one change in the journal, or says why not. Whoever takes anything back does it here. */
  putBack(tx: Tx, back: Back, lost: Data[]): "done" | "way" | "stays" | "there" {
    const { collection, id, before, after, now } = back;
    // A link that only followed follows again by itself, and what a link made stays as long as others use it.
    if ((before && after && !back.wrote.length) || (!before && this.home.links.holds(collection, id))) return "stays";
    if (back.way) return "way";
    if (back.there) return "there";
    this.home.put(tx, collection, id, now, this.asItWas(back, (data) => this.restorable(collection, data, lost)));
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
  changesIn(id: string, below = Number.MAX_SAFE_INTEGER, limit = -1, among = ""): SqlRow[] {
    return this.home.db.all(
      `SELECT j.seq, j.collection, j.record, j.version, j.after, (SELECT f.before FROM journal f WHERE f.collection = j.collection AND f.record = j.record AND f.tx = j.tx ORDER BY f.seq LIMIT 1) AS before
        FROM journal j WHERE j.tx = ? AND j.seq < ? AND ${LAST_IN_TX}${among} ORDER BY j.seq DESC LIMIT ?`, id, below, limit);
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
    this.home.reads.gave(collection, [id]);
    const reader = all ? actor : within(actor, (one) => (!actor.roles || !!this.home.visible(one, collection, id)) && (!!this.home.roles(one)[0]?.journal || this.mayChange(one, collection, row)))
      ?? fail("forbidden", `You may read "${id}", but not its history`, "The history is for whoever may change the record, or read the journal.");
    const readable = all ? null : this.home.sees(reader, collection, id);
    const pick = (data: Data) => Object.fromEntries(Object.entries(data).filter(([name]) => (readable?.has(name) ?? true) && Object.hasOwn(this.home.collection(collection).fields, name)));
    const who = (r: SqlRow, reason = this.home.glimpse(reader, [change(r)], true)[0]?.reason) => ({ at: r.at, by: r.actor, ...(r.via ? { via: r.via } : {}), ...(r.approver ? { approvedBy: r.approver } : {}), op: r.op, ...(reason ? { reason } : {}), change: r.tx });

    if (version === undefined) {
      if (compare !== undefined) return fail("invalid", "compare goes with version");
      const limit = Math.min(Math.max(1, Number(input.limit ?? 20)), PAGE_MAX);
      const { rows, more } = this.home.stacks.along({ collection, id }, undefined, (floor) => {
        const rows = this.home.db.all(`SELECT * FROM journal WHERE collection = ? AND record = ?${before ? " AND version < ?" : ""} ORDER BY seq DESC LIMIT ${limit + 1}`, collection, id, ...(before ? [before] : []));
        const all = rows.some((r) => r.version === 1);
        return { answer: { rows, more: rows.length > limit || (floor > 0 && !all) }, enough: rows.length > limit || all };
      });
      const seen = this.home.glimpse(reader, rows.slice(0, limit).map(change), true);
      const versions = rows.slice(0, limit).map((r, i) => {
        // The number of a version goes on also when all that changed is hidden, or the versions would seem to have gaps.
        const [b, a] = [seen[i]?.before, seen[i]?.after].map((d) => (d ? pick(d) : null));
        return {
          version: r.version, ...who(r, seen[i]?.reason), ...(!r.before ? { new: true } : !r.after ? { deleted: true } : {}),
          ...(a && b ? { changed: Object.fromEntries(differing(b, a).map((n) => [n, { before: short(b[n]), after: short(a[n]) }])) } : {}),
        };
      });
      return { current: row.version, versions, next: more && rows.length ? rows[Math.min(limit, rows.length) - 1]!.version : null };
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
    const entry = this.home.stacks.along({ collection, id }, undefined, () => {
      const found = this.home.db.all("SELECT * FROM journal WHERE collection = ? AND record = ? AND version = ?", collection, id, version)[0];
      return { answer: found, enough: found ? true : null };
    });
    if (!entry) return fail("not_found", `"${id}" has no version ${version}`, "history lists the versions.");
    if (!entry.after) return fail("refused", `Version ${version} is where it was deleted`, "Choose the one before it.");
    return { data: JSON.parse(String(entry.after)) as Data, entry };
  }

  private mayChange(actor: Actor, collection: string, row: Row): boolean {
    const grants = this.home.grants(actor, collection, "update");
    if (!grants.length || grants.some((g) => !g.where)) return grants.length > 0;
    // Someone's own record stays theirs to look back on, also once it is approved or published.
    if (row.createdBy === actor.id && this.home.visible(actor, collection, row.id)) return true;
    return !row.deletedAt && this.home.fitting(grants, this.home.over(collection, this.home.time(), { actor: actorVar(actor) }), { collection, id: row.id }).length > 0;
  }

  /** Puts a record back to an earlier version, as a new version. Later changes stay in the history, and undo works on it. */
  restore(actor: Actor, input: Data, options: WriteOptions) {
    return this.home.write(actor, "restore", input, options, (tx) => this.bringBack(tx, input));
  }

  bringBack(tx: Tx, input: Data): () => Data {
    const { collection, id, version } = input as { collection: string; id: string; version: number };
    const may = this.home.need(tx.actor, collection, "update");
    if (this.home.runsWorkspace(tx.actor) && this.home.raw(collection, id)?.deletedAt) {
      const last = this.home.stacks.along({ collection, id }, undefined, () => { const found = this.home.db.all("SELECT tx FROM journal WHERE collection = ? AND record = ? ORDER BY seq DESC LIMIT 1", collection, id)[0]; return { answer: found, enough: found ? true : null }; });
      fail("refused", "It is deleted", `Bring it back first, with undo of ${String(last?.tx)}.`);
    }
    const { row, grants: here } = this.home.target(tx, collection, id, undefined, may);
    // One role has to allow all that goes back, so each field leaves fewer of them.
    let grants = here;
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
        grants = this.home.writable(tx.actor, collection, grants, { [name]: value });
        changes[name] = value;
      } catch (e) {
        if (!(e instanceof ObantoError)) throw e;
        kept.push(name);
      }
    }
    if (Object.keys(changes).length) {
      // They point to records it pointed to before, which this person need not see.
      this.home.store(tx, collection, row, changes, { ...this.home.lookup(tx.actor), record: this.home.lookup(null).record! });
      this.home.enforce(tx, collection, id, "update", grants);
    }
    tx.more = {
      ...(kept.length ? { kept, note: "The fields in kept stay as they are now, because only an action or someone else may change them." } : {}),
      ...(lost.length ? { lost } : {}),
    };
    return () => ({ record: this.home.after(tx.actor, collection, id), restored: version, changed: Object.keys(changes), ...tx.more });
  }
}
