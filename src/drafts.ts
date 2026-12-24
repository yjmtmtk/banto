import { PUBLIC } from "./actors.ts";
import { changesOf, distinct, type Glimpse, type Need, reasons, type Tx, type WriteOptions } from "./change.ts";
import { BantoError, fail, failTo } from "./errors.ts";
import { newId, same, sha256 } from "./ids.ts";
import { canonical } from "./json.ts";
import { mentions, type Shelf } from "./shelf.ts";
import type { Db, SqlRow } from "./sql.ts";
import { inTheWay, type Since } from "./since.ts";
import { NOTE_MAX } from "./team.ts";
import { DAY, normalizeDateTime } from "./time.ts";
import type { Actor, Blueprint, Data, Grant, Row, Verb } from "./types.ts";

const PREPARED_MAX = 200;
const LOOK_DAYS = 7;
const LOOK_DAYS_MAX = 30;

/** What this needs of the workspace. */
export interface Stage {
  readonly db: Db;
  readonly blueprint: Blueprint;
  readonly zone: string;
  readonly shelf: Shelf;
  time(): Date;
  sign(text: string): string;
  member(id: string): Actor | null;
  /** Someone who wrote earlier, with the role they have now. null when they are no longer a member. */
  asNow(who: Actor): Actor | null;

  // What they may do.
  isOwner(actor: Actor): boolean;
  runsWorkspace(actor: Actor): boolean;
  grant(actor: Actor, collection: string, verb: Verb): Grant | null;
  /** Whether their role lets them approve something about these. */
  approves(actor: Actor, subject: string[]): boolean;

  // Trying and doing.
  /** Runs something and takes everything it wrote back, as if it were another time. */
  peek<T>(fn: () => T, at?: Date): T;
  write(actor: Actor, op: string, input: Data, options: WriteOptions, fn: (tx: Tx) => Data, approver?: string | null): Data;
  begin(actor: Actor, op: string, reason?: string | null, approver?: string | null): Tx;
  /** Runs a change that may leave broken what was broken before. */
  bearing<T>(run: (again: (tx: Tx) => Tx) => T): T;
  /** One write to records, the way its operation does it. */
  redo(tx: Tx, op: string, input: Data, made?: string): unknown;
  settle(tx: Tx): unknown;
  /** Refuses unless what happens is what the person saw. */
  assertAsApproved(approved: { now: string; rows: Data[] }, tx: Tx): void;

  // Showing.
  readonly since: Since;
  raw(collection: string, id: unknown): Row | null;
  /** Who changed a record last, for a sentence. */
  lastBy(collection: string, id: string): string;
  /** One change for each record, from what it was to what it becomes. */
  net(tx: Tx): Data[];
  previewFor(actor: Actor, preview: Data[]): Data[];
  glimpse(actor: Actor, changes: Data[], brief?: boolean): (Glimpse | null)[];
  namesIn(changes: Data[], reader: Actor): Record<string, string>;
  wordsFor(changes: Data[]): Data;
}

/** One write that waits in a prepared set. */
export interface Planned {
  /** create, update, delete, or run.<action>. */
  op: string;
  input: Data;
  /** The id a new record will have, given at once so that later changes can refer to it. */
  id?: string;
  who: Actor;
  /** What the fields held when they were prepared. If one is different at the release, someone else changed it meanwhile. */
  was?: Data;
  version?: number;
  /** What a person must approve because of the role of whoever prepared it. */
  asks?: Need[];
}
interface Prepared {
  id: string;
  name: string | null;
  at: string;
  updatedAt: string;
  actor: string;
  role: string;
  via: string | null;
  changes: Planned[];
  releaseAt: string | null;
  /** approved is what the person saw, when someone had to approve it. */
  releaser: { who: Actor; approver: string | null; reason: string | null; approved?: { now: string; rows: Data[] } } | null;
  error: string | null;
}
/** What a preview link shows: a prepared set, a time, or both. */
export interface Look {
  token: string;
  set: string | null;
  actor: Actor;
  at: Date;
  /** Shows what changes, field by field, instead of the pages of a plugin. */
  list: boolean;
}
/**
 * Changes put aside, to be looked at and released together, now or at a time: each keeps who prepared it and what was there then.
 * And links that show the workspace as it will be.
 */
export class Drafts {
  private readonly home: Stage;
  constructor(home: Stage) {
    this.home = home;
  }

  /** Does the changes one by one: as whoever prepared each, to look, or as the one who releases them. */
  private carry(tx: Tx, changes: Planned[], how: { authors?: boolean; clashes?: string[]; fresh?: Map<Planned, Set<string>> } = {}) {
    changes.forEach((c, i) => {
      const what = `Change ${i + 1} (${c.op.replace("run.", "")})`;
      const actor = how.authors ? this.home.asNow(c.who) : tx.actor;
      if (!actor) return fail("refused", `${what}: whoever prepared it is no longer a member`, "Drop it, or prepare it again.");
      try {
        const collection = c.input.collection as string;
        const row = c.was || c.version !== undefined ? this.home.raw(collection, c.input.id) : null;
        const fresh = how.fresh?.get(c);
        if (row && fresh) {
          if (c.op === "delete") c.version = row.version;
          else for (const name of fresh) c.was![name] = row.data[name] ?? null;
        }
        const clash = !row ? [] : c.op === "delete" ? (row.version === c.version ? [] : ["the record"]) : inTheWay(Object.keys(c.was!), c.was!, row.data, c.input.data as Data, this.home.since.may(actor, collection));
        if (clash.length) {
          const text = `${clash.join(", ")} of "${row!.id}" changed after this was prepared${this.home.lastBy(collection, row!.id)}`;
          if (!how.clashes) fail("conflict", text, "Look at both with prepared, then prepare those fields again with the value you want, or drop the change.");
          else how.clashes.push(`${what}: ${text}`);
        }
        const asks = tx.asks.length;
        this.home.redo({ ...tx, actor, ...(how.authors ? {} : { author: this.home.asNow(c.who) ?? PUBLIC }) }, c.op, c.input, c.id);
        if (fresh) {
          c.asks = tx.asks.slice(asks);
          if (!c.asks.length) delete c.asks;
        }
        // A confirmation meant for the one who prepared it does not go away because someone else releases it.
        if (!how.authors && !tx.approver && c.asks && c.who.id !== tx.actor.id && !this.home.isOwner(tx.actor) && (c.asks.some((n) => n.by !== undefined) || !this.home.approves(tx.actor, [collection ?? c.op.slice(4)]))) tx.asks.push(...c.asks);
      } catch (e) {
        if (!(e instanceof BantoError)) throw e;
        throw new BantoError(e.code, `${what}: ${e.message}`, e.hint, e.details, e.say);
      }
    });
  }

  /** What would happen if they were released now, or at a time. */
  private trial(actor: Actor, changes: Planned[], how: { authors?: boolean; clashes?: string[]; fresh?: Map<Planned, Set<string>> }, at?: Date): { tx: Tx; problem: string | null } {
    let tx!: Tx;
    let carried = false;
    try {
      return this.home.bearing((again) => this.home.peek(() => {
        carried = false;
        how.clashes?.splice(0);
        tx = again(this.home.begin(actor, "release"));
        tx.due = true;
        this.carry(tx, changes, how);
        carried = true;
        this.home.settle(tx);
        return { tx, problem: null };
      }, at));
    } catch (e) {
      if (!(e instanceof BantoError) || !carried) throw e;
      return { tx, problem: e.message };
    }
  }

  private read(r: SqlRow): Prepared {
    return {
      id: String(r.id), name: r.name as string | null, at: String(r.at), updatedAt: String(r.updated_at), actor: String(r.actor), role: String(r.role), via: r.via as string | null,
      changes: JSON.parse(String(r.changes)) as Planned[], releaseAt: r.release_at as string | null,
      releaser: r.releaser ? (JSON.parse(String(r.releaser)) as Prepared["releaser"]) : null, error: r.error as string | null,
    };
  }

  /** Those who run the workspace, whoever prepared it, and their role, unless that role sees only some of the records. */
  private shares(actor: Actor, p: Prepared): boolean {
    if (actor.kind === "public") return false;
    if (this.home.runsWorkspace(actor) || p.actor === actor.id) return true;
    return p.role === actor.role && p.changes.every((c) => {
      const collection = c.op.startsWith("run.") ? this.home.blueprint.actions?.[c.op.slice(4)]?.on : String(c.input.collection);
      return !collection || !this.home.grant(actor, collection, "read")?.where;
    });
  }

  /** Whether they may see this set. */
  shared(actor: Actor, id: string): boolean {
    return this.home.db.all("SELECT * FROM prepared WHERE id = ?", id).some((row) => this.shares(actor, this.read(row)));
  }

  private open(actor: Actor | null, id: string): Prepared {
    const row = this.home.db.all("SELECT * FROM prepared WHERE id = ? AND done_at IS NULL", id)[0];
    const p = row && this.read(row);
    return p && (!actor || this.shares(actor, p)) ? p : fail("not_found", `There are no prepared changes "${id}"`, "prepared lists them. Released ones are gone from it, and undo of the release brings them back.");
  }

  /** What is prepared and waits to be released. */
  list(actor: Actor, input: Data = {}): Data {
    if (input.id === undefined) {
      const sets = this.home.db.all("SELECT * FROM prepared WHERE done_at IS NULL ORDER BY id DESC LIMIT 100").map((r) => this.read(r)).filter((p) => this.shares(actor, p));
      return { prepared: sets.map((p) => ({ ...this.about(p), changes: p.changes.length })) };
    }
    const p = this.open(actor, String(input.id));
    const clashes: string[] = [];
    let problem: string | null;
    let asks: Need[] = [];
    try {
      const { tx, problem: found } = this.trial(actor, p.changes, { authors: true, clashes }, this.releaseTime(p));
      [problem, asks] = [found, tx.asks];
    } catch (e) {
      if (!(e instanceof BantoError)) throw e;
      problem = e.message;
    }
    const seen = this.home.glimpse(actor, p.changes.map((c) => ({ collection: c.input.collection, record: c.id ?? c.input.id, before: c.was ?? null, after: c.input.data ?? null })));
    return {
      ...this.about(p),
      changes: p.changes.map((c, i) => {
        const part = seen[i];
        const { input: given, ...rest } = c.op.startsWith("run.") ? { ...c.input, ...(c.input.input as Data) } as Data : c.input;
        const mine = c.who.id === actor.id;
        // Whoever wrote it knows what they wrote, but not what was there. Others of the role see neither where they may not read.
        return {
          n: i + 1, op: c.op.replace("run.", ""), ...rest, ...(c.input.data && !mine ? { data: part?.after ?? {} } : {}), ...(c.id ? { id: c.id } : {}),
          ...(c.was && part?.before ? { before: part.before } : {}), by: c.who.id,
        };
      }),
      ...(asks.length ? { needsApproval: reasons(asks) } : {}),
      ...(clashes.length ? { conflicts: clashes } : {}),
      ...(problem ? { problem } : {}),
    };
  }

  private about(p: Prepared): Data {
    return { id: p.id, ...(p.name ? { name: p.name } : {}), at: p.at, by: p.actor, ...(p.via ? { via: p.via } : {}), ...(p.updatedAt === p.at ? {} : { updatedAt: p.updatedAt }), ...(p.releaseAt ? { releaseAt: p.releaseAt } : {}), ...(p.error ? { failed: p.error } : {}) };
  }

  private releaseTime(p: Prepared): Date | undefined {
    return p.releaseAt && Date.parse(p.releaseAt) > this.home.time().getTime() ? new Date(p.releaseAt) : undefined;
  }

  private holdFiles(id: string, changes: Planned[], at: string) {
    // Only what one of those who wrote them could open.
    this.home.shelf.usePrepared(id, changes, (file) => changes.some((c) => mentions(c).includes(file) && this.home.shelf.canOpen(this.home.asNow(c.who) ?? PUBLIC, file)), at);
  }

  /** Puts changes aside, to be looked at and released together. They are tried at once, so mistakes show now and not at the release. */
  prepare(actor: Actor, input: Data, options: WriteOptions): Data {
    const { id, name, changes = [], drop, discard } = input as { id?: string; name?: string; changes?: { op: string; input: Data }[]; drop?: number[]; discard?: boolean };
    const known = id === undefined ? null : this.open(actor, id);
    if (!known && !changes.length) return fail("invalid", "Send changes, such as [{ \"op\": \"update\", \"collection\": \"…\", \"id\": \"…\", \"data\": {…} }]");
    if (name !== undefined && (!name.trim() || name.length > 80)) fail("invalid", "name needs 1 to 80 characters");
    if (discard)
      return this.home.write(actor, "prepare", input, options, (tx) => {
        this.home.db.all("DELETE FROM prepared WHERE id = ?", known!.id);
        this.holdFiles(known!.id, [], tx.now.toISOString());
        return { discarded: known!.id };
      });
    for (const n of drop ?? []) if (!known || !Number.isInteger(n) || n < 1 || n > known.changes.length) fail("invalid", `There is no change ${n}`);
    let list = (known?.changes ?? []).filter((_, i) => !drop?.includes(i + 1));
    const fresh = new Map<Planned, Set<string>>();
    /** What was read before it changed. */
    const read: { row: Row; version: unknown; input: Data }[] = [];
    const { id: by, name: called, role, kind, app } = actor;
    const who: Actor = { id: by, name: called, role, kind, ...(app ? { app } : {}) };
    const add = (c: Planned, fields: string[] = []) => {
      list.push(c);
      fresh.set(c, new Set(fields));
    };
    for (const { op, input: { version, ...given } } of changes) {
      if (op === "create") {
        const collection = String(given.collection);
        if (!given.data === !given.records) fail("invalid", "Send either data or records");
        for (const data of (given.records as Data[] | undefined) ?? [given.data as Data])
          add({ op, input: { collection, data }, id: newId(collection.slice(0, 4).replace(/_/g, ""), this.home.time().getTime()), who });
        continue;
      }
      if (op.startsWith("run.")) {
        add({ op, input: { ...given, ...(version === undefined ? {} : { version }) }, who });
        continue;
      }
      const touches = (c: Planned) => c.id === given.id || (c.input.id === given.id && (c.op.startsWith("run.") || c.input.collection === given.collection));
      const last = list.findLast(touches);
      const row = version !== undefined && !last ? this.home.raw(String(given.collection), given.id) : null;
      if (row && row.version !== version) {
        if (op === "update") read.push({ row, version, input: given });
        else fail("conflict", `It changed after you read it (version is now ${row.version}${this.home.lastBy(String(given.collection), row.id)})`, "Read it again with get.");
      }
      if (op === "delete") {
        // Something that only exists here needs no deleting.
        if (list.some((c) => c.id === given.id)) list = list.filter((c) => !touches(c));
        else add({ op, input: given, version: 0, who });
        continue;
      }
      const data = given.data as Data;
      if (last?.op === "create" || (last?.op === "update" && last.who.id === actor.id)) {
        last.input = { ...last.input, data: { ...(last.input.data as Data), ...data } };
        fresh.set(last, new Set([...(fresh.get(last) ?? []), ...Object.keys(data)]));
      } else add({ op, input: given, was: {}, who }, Object.keys(data));
    }
    if (!list.length) return fail("invalid", "Nothing is left", "To throw the prepared changes away, pass discard: true.");
    if (list.length > PREPARED_MAX) return fail("too_large", `At most ${PREPARED_MAX} changes fit together`);
    const clashes: string[] = [];
    let tx: Tx | null = null;
    let problem: string | null;
    try {
      ({ tx, problem } = this.trial(actor, list, { authors: true, clashes, fresh }));
    } catch (e) {
      // Dropping one must work even while another cannot run.
      if (!(e instanceof BantoError) || changes.length) throw e;
      problem = e.message;
    }
    return this.home.write(actor, "prepare", input, options, (own) => {
      for (const { row, version, input: given } of read) this.home.since.write(own, String(given.collection), row, version, given.data as Data);
      const at = own.now.toISOString();
      const key = known?.id ?? newId("prep", own.now.getTime());
      if (tx) own.shown.push(...this.home.net(tx));
      this.home.db.all(
        `INSERT INTO prepared(id,name,at,updated_at,actor,role,via,changes) VALUES(?1,?2,?3,?3,?4,?5,?6,?7)
         ON CONFLICT(id) DO UPDATE SET name = coalesce(?2, name), updated_at = ?3, changes = ?7, release_at = NULL, releaser = NULL, error = NULL`,
        key, name?.trim() ?? null, at, actor.id, actor.role, actor.kind === "agent" ? (actor.app ?? null) : null, JSON.stringify(list));
      this.holdFiles(key, list, at);
      const entries = tx ? changesOf(tx) : [];
      const seen = this.home.glimpse(actor, entries as unknown as Data[]);
      const titles = new Map(entries.map((e, i) => [e.record, seen[i]?.title]));
      return {
        prepared: key,
        changes: list.map((c, i) => {
          const record = c.id ?? c.input.id;
          return { n: i + 1, op: c.op.replace("run.", ""), ...(c.input.collection ? { collection: c.input.collection } : {}), ...(record ? { id: record } : {}), ...(titles.get(String(record)) ? { title: titles.get(String(record)) } : {}) };
        }),
        ...(tx?.asks.length ? { needsApproval: reasons(tx.asks) } : {}),
        ...(clashes.length ? { conflicts: clashes } : {}),
        ...(problem ? { problem, note: "It is kept, but it cannot be released like this." } : {}),
        ...(known?.releaseAt ? { unscheduled: "It was planned to be released at a time. Since it changed, plan that again." } : {}),
      };
    });
  }

  /** Does all prepared changes in one transaction, now or at a time. */
  release(actor: Actor, input: Data, options: WriteOptions): Data {
    const p = this.open(actor, String(input.id));
    if (input.cancel)
      return this.home.write(actor, "release", input, options, (tx) => {
        if (!p.releaseAt) return fail("refused", "It is not planned for a time");
        this.home.db.all("UPDATE prepared SET release_at = NULL, releaser = NULL WHERE id = ?", p.id);
        tx.notes.push({ canceled: p.id, ...(p.name ? { name: p.name } : {}) });
        return { canceled: p.id };
      });
    return this.home.write(actor, "release", input, options, (tx) => (input.at === undefined ? this.carryOut(tx, p.id) : this.schedule(tx, input)));
  }

  carryOut(tx: Tx, id: string): Data {
    const p = this.open(null, id);
    this.carry(tx, p.changes);
    this.home.db.all("UPDATE prepared SET done_at = ?, tx = ?, release_at = NULL, releaser = NULL, error = NULL WHERE id = ?", tx.now.toISOString(), tx.id, id);
    this.holdFiles(id, [], tx.now.toISOString());
    return { released: id, records: tx.entries.size };
  }

  schedule(tx: Tx, input: Data, seen?: Data[]): Data {
    const p = this.open(null, String(input.id));
    const at = normalizeDateTime(String(input.at), this.home.zone);
    if (!at) return fail("invalid", "at is a time such as 2027-04-01T00:00");
    if (Date.parse(at) <= tx.now.getTime()) return fail("invalid", "at has already passed", "Leave it out to release now.");
    const { tx: then, problem } = this.trial(tx.actor, p.changes, {}, new Date(at));
    if (problem) return fail("refused", problem);
    // Only what was approved may happen, so the approval is for this content.
    const mark = sha256(canonical([p.changes, at]));
    if (seen && !seen.some((p) => (p.scheduled as Data | undefined)?.mark === mark)) return fail("conflict", "The prepared changes are not the same as when this was asked");
    if (!tx.approver) tx.asks.push(...distinct(then.asks));
    for (const subject of then.subjects) tx.subjects.add(subject);
    tx.notes.push({ scheduled: { id: p.id, ...(p.name ? { name: p.name } : {}), at, mark } });
    const rows = this.home.net(then);
    if (seen) this.home.assertAsApproved({ now: at, rows: seen.filter((p) => p.collection || p.stillBroken) }, then);
    tx.shown.push(...rows);
    const { id, name, role, kind, app } = tx.actor;
    this.home.db.all("UPDATE prepared SET release_at = ?, releaser = ?, error = NULL WHERE id = ?", at, JSON.stringify({ who: { id, name, role, kind, ...(app ? { app } : {}) }, approver: tx.approver, reason: tx.reason, ...(seen ? { approved: { now: at, rows } } : {}) }), p.id);
    return { scheduled: p.id, at };
  }

  /** The one planned for the earliest time that has come. */
  due(now: Date): { when: number; run: () => number } | null {
    const row = this.home.db.all("SELECT * FROM prepared WHERE done_at IS NULL AND release_at <= ? ORDER BY release_at, at, id LIMIT 1", now.toISOString())[0];
    return row ? { when: Date.parse(String(row.release_at)), run: () => (this.releaseDue(row, now), 1) } : null;
  }

  /** What was released with a transaction that is undone waits again. Answers its id. */
  takenBack(tx: Tx, undone: string): string | null {
    const row = this.home.db.all("UPDATE prepared SET done_at = NULL, tx = NULL WHERE tx = ? RETURNING *", undone)[0];
    if (!row) return null;
    this.holdFiles(String(row.id), this.read(row).changes, tx.now.toISOString());
    return String(row.id);
  }

  /** Takes out every change that holds something, such as the id of a record that is erased. */
  without(text: string, at: string) {
    for (const r of this.home.db.all("SELECT * FROM prepared WHERE instr(changes, ?1) > 0 OR instr(releaser, ?1) > 0", text)) {
      const rest = this.read(r).changes.filter((c) => !JSON.stringify(c).includes(text));
      if (rest.length && !r.done_at) this.home.db.all("UPDATE prepared SET changes = ?, release_at = NULL, releaser = NULL WHERE id = ?", JSON.stringify(rest), r.id!);
      else this.home.db.all("DELETE FROM prepared WHERE id = ?", r.id!);
      if (!r.done_at) this.holdFiles(String(r.id), rest, at);
    }
  }

  /** Releases what was planned for now. If it cannot, it stays prepared and a note tells the next one who works here. */
  private releaseDue(r: SqlRow, now: Date) {
    const p = this.read(r);
    let error = "";
    try {
      const who = this.home.asNow(p.releaser!.who) ?? fail("refused", "Whoever planned it is no longer a member");
      const result = this.home.write(who, "release", { id: p.id }, p.releaser!.reason ? { reason: p.releaser!.reason } : {}, (tx) => {
        tx.due = true;
        const done = this.carryOut(tx, p.id);
        this.home.settle(tx);
        if (p.releaser!.approved) this.home.assertAsApproved(p.releaser!.approved, tx);
        return done;
      }, p.releaser!.approver);
      if (!result.asked) return;
      error = "A person must approve it first.";
    } catch (e) {
      if (!(e instanceof BantoError)) throw e;
      error = e.message;
    }
    this.home.db.all("UPDATE prepared SET release_at = NULL, releaser = NULL, error = ? WHERE id = ?", error, p.id);
    this.home.db.all("INSERT INTO notes(id,at,actor,role,text) VALUES(?,?,?,?,?)", newId("note", now.getTime()), now.toISOString(), "system", p.role, `The prepared changes ${p.name ?? ""} (${p.id}) were planned for ${p.releaseAt}, but could not be released: ${error}`.slice(0, NOTE_MAX));
  }

  // ---- Looking before the release ----

  /** Someone who does not run the workspace could see what is planned for later by choosing a time. Only for those who may read it anyway. */
  private seesAhead(actor: Actor): boolean {
    return this.home.runsWorkspace(actor) || Object.keys(this.home.blueprint.collections).every((c) => {
      if (!this.home.grant(PUBLIC, c, "read")?.where) return true;
      const own = this.home.grant(actor, c, "read");
      return !!own && !own.where;
    });
  }

  /** A link that shows the workspace to anyone who has it, as a visitor would see it then. */
  link(actor: Actor, input: Data): { look: Look; until: string } {
    const p = input.id === undefined ? null : this.open(actor, String(input.id));
    if (!p && input.at === undefined) return fail("invalid", "Send id for prepared changes, at for a time, or both");
    const days = Number(input.days ?? LOOK_DAYS);
    if (days < 1 || days > LOOK_DAYS_MAX) return fail("invalid", `days goes from 1 to ${LOOK_DAYS_MAX}`);
    const at = input.at === undefined ? null : (normalizeDateTime(String(input.at), this.home.zone) ?? fail("invalid", "at is a time such as 2027-04-01T00:00"));
    if (at && !this.seesAhead(actor)) return fail("forbidden", "You may not look at another time", "Your role does not read everything that visitors will see then.");
    if (input.changes && !p) return fail("invalid", "changes goes with id");
    const until = this.home.time().getTime() + days * DAY;
    const body = [`${input.changes ? "pc" : "pv"}_${p?.id ?? "-"}`, actor.id, until.toString(36), at ? Date.parse(at).toString(36) : "0"].join(".");
    return { look: this.look(`${body}.${this.lookSign(body)}`), until: new Date(until).toISOString() };
  }

  private lookSign = (body: string) => this.home.sign(`look:${body}`).slice(0, 32);

  /** Reads a preview link. It ends with its time, with the release, and when whoever made it leaves. */
  look(token: string): Look {
    const [, body = "", kind, set, member = "", until = "", at = ""] = /^(p([vc])_(-|prep_\w+)\.([\w-]+)\.([0-9a-z]+)\.([0-9a-z]+))\./.exec(token) ?? [];
    const actor = body && same(this.lookSign(body), token.slice(body.length + 1)) && Number.parseInt(until, 36) > this.home.time().getTime() ? this.home.member(member) : null;
    const row = set?.startsWith("prep_") ? this.home.db.all("SELECT * FROM prepared WHERE id = ? AND done_at IS NULL", set)[0] : null;
    if (!actor || (set !== "-" && !row)) return failTo("previewEnded", "not_found", "This preview has ended");
    const planned = row && this.seesAhead(actor) ? this.releaseTime(this.read(row)) : undefined;
    return { token, set: row ? String(row.id) : null, actor, at: at !== "0" ? new Date(Number.parseInt(at, 36)) : (planned ?? this.home.time()), list: kind === "c" };
  }

  /** Runs fn in the workspace as the link shows it. Whatever fn writes is gone afterwards, so a form can be tried. */
  inside<T>(look: Look, fn: (records: { collection: string; id: string }[]) => T): T {
    return this.home.peek(() => {
      const tx = this.home.begin(look.actor, "release", null, look.actor.id);
      if (look.set) this.carry(tx, this.open(null, look.set).changes, { authors: true, clashes: [] });
      return fn(changesOf(tx).filter((e) => e.after).map((e) => ({ collection: e.collection, id: e.record })));
    }, look.at);
  }

  /** What a set changes, for a page that shows it to a person. */
  comparison(look: Look) {
    const p = this.open(null, look.set!);
    return this.home.peek(() => {
      const tx = this.home.begin(look.actor, "release", null, look.actor.id);
      this.carry(tx, p.changes, { authors: true, clashes: [] });
      const changes = this.home.runsWorkspace(look.actor) ? this.home.net(tx) : this.home.previewFor(look.actor, this.home.net(tx));
      return { name: p.name, releaseAt: p.releaseAt, op: "release", why: [] as string[], now: tx.now.toISOString(), workspace: { name: this.home.blueprint.name, timezone: this.home.zone }, changes, names: this.home.namesIn(changes, look.actor), words: this.home.wordsFor(changes) };
    }, look.at);
  }
}
