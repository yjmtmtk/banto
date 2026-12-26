import { PUBLIC, rolesOf } from "./actors.ts";
import type { People } from "./people.ts";
import { changesOf, distinct, type Glimpse, type Need, reasons, type Tx, type WriteOptions } from "./change.ts";
import { type Basis, type Change, type Changes, type Step } from "./changes.ts";
import { ObantoError, fail, failTo } from "./errors.ts";
import { newId, same } from "./ids.ts";
import { mentions, type Shelf } from "./shelf.ts";
import { inTheWay, type Since } from "./since.ts";
import { NOTE_MAX } from "./team.ts";
import { DAY, normalizeDateTime } from "./time.ts";
import type { Sight } from "./rights.ts";
import type { Actor, Blueprint, Data, Row } from "./types.ts";

const STEPS_MAX = 200;
const LOOK_DAYS = 7;
const LOOK_DAYS_MAX = 30;

/** What this needs of the workspace. */
export interface Stage {
  readonly blueprint: Blueprint;
  readonly zone: string;
  readonly shelf: Shelf;
  readonly changes: Changes;
  time(): Date;
  sign(text: string): string;
  member(id: string): Actor | null;
  /** Someone who wrote earlier, with the role they have now. null when they are no longer a member. */
  asNow(who: Actor): Actor | null;
  readonly people: People;

  // What they may do.
  isOwner(actor: Actor): boolean;
  runsWorkspace(actor: Actor): boolean;
  sight(actor: Actor, collection: string): Sight | null;
  /** Whether their role lets them approve something about these. */
  approves(actor: Actor, subject: string[]): boolean;

  // Trying and doing.
  /** Runs something and takes everything it wrote back, as if it were another time. */
  peek<T>(fn: () => T, at?: Date): T;
  write(actor: Actor, op: string, input: Data, options: WriteOptions, fn: (tx: Tx) => Data | (() => Data), approver?: string | null): Data;
  begin(actor: Actor, op: string, reason?: string | null, approver?: string | null): Tx;
  /** Runs a change that may leave broken what was broken before. */
  bearing<T>(run: (again: (tx: Tx) => Tx) => T): T;
  /** One write to records, the way its operation does it. */
  redo(tx: Tx, op: string, input: Data, made?: string): Data | (() => Data);
  settle(tx: Tx): unknown;
  /** Refuses unless what happens is what the person saw. */
  assertSame(basis: Basis, tx: Tx): void;
  /** Does a change that was put aside. */
  perform(tx: Tx, c: Change): Data | (() => Data);

  /** Leaves a note for the next one with this role who works here. */
  leave(role: string, text: string): void;

  // Showing.
  readonly since: Since;
  raw(collection: string, id: unknown): Row | null;
  /** Who changed a record last, for a sentence. */
  lastBy(collection: string, id: string): string;
  /** One change for each record, from what it was to what it becomes. */
  net(tx: Tx): Data[];
  previewFor(actor: Actor, preview: Data[], ran?: Set<string>): Data[];
  glimpse(actor: Actor, changes: Data[], brief?: boolean): (Glimpse | null)[];
  namesIn(changes: Data[], reader: Actor): Record<string, string>;
  wordsFor(changes: Data[]): Data;
}

/** What a preview link shows: a prepared set, a time, or both. */
export interface Look {
  token: string;
  set: string | null;
  actor: Actor;
  at: Date;
}
/** A step in short: which record it is about, or what an action was given. */
const brief = ({ op, id, input }: Step, i: number): Data => ({
  n: i + 1, op: op.replace("run.", ""), ...(input.collection ? { collection: input.collection } : {}), ...(id ?? input.id ? { id: id ?? input.id } : {}), ...(op.startsWith("run.") && input.input ? { input: input.input } : {}),
});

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
  private carry(tx: Tx, steps: Step[], how: { authors?: boolean; clashes?: string[]; fresh?: Map<Step, Set<string>> } = {}) {
    steps.forEach((c, i) => {
      const what = `Step ${i + 1} (${c.op.replace("run.", "")})`;
      const actor = how.authors ? this.home.asNow(c.who) : tx.actor;
      if (!actor) return fail("refused", `${what}: whoever prepared it ${this.home.people.out(c.who)}`, "Drop it, or prepare it again.");
      try {
        const collection = c.input.collection as string;
        const row = c.was || c.version !== undefined ? this.home.raw(collection, c.input.id) : null;
        const fresh = how.fresh?.get(c);
        if (row && fresh) {
          if (c.op === "delete") c.version = row.version;
          else for (const name of fresh) c.was![name] = row.data[name] ?? null;
        }
        const clash = !row ? [] : c.op === "delete" ? (row.version === c.version ? [] : ["the record"]) : inTheWay(Object.keys(c.was!), c.was!, row.data, c.input.data as Data, this.home.since.may(actor, collection, row.id));
        if (clash.length) {
          const text = `${clash.join(", ")} of "${row!.id}" changed after this was prepared${this.home.lastBy(collection, row!.id)}`;
          if (!how.clashes) fail("conflict", text, "Look at both with changes, then prepare those fields again with the value you want, or drop the step.");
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
        if (!(e instanceof ObantoError)) throw e;
        throw new ObantoError(e.code, `${what}: ${e.message}`, e.hint, e.details, e.say);
      }
    });
  }

  /** What would happen if they were released now, or at a time. */
  private trial(actor: Actor, steps: Step[], how: { authors?: boolean; clashes?: string[]; fresh?: Map<Step, Set<string>> }, at?: Date): { tx: Tx; problem: string | null } {
    let tx!: Tx;
    let carried = false;
    try {
      return this.home.bearing((again) => this.home.peek(() => {
        carried = false;
        how.clashes?.splice(0);
        tx = again(this.home.begin(actor, "release"));
        tx.due = true;
        this.carry(tx, steps, how);
        carried = true;
        this.home.settle(tx);
        return { tx, problem: null };
      }, at));
    } catch (e) {
      if (!(e instanceof ObantoError) || !carried) throw e;
      return { tx, problem: e.message };
    }
  }

  /** Those who run the workspace, whoever prepared it, and their role, unless that role sees only some of the records. */
  shares(actor: Actor, c: Change): boolean {
    if (actor.kind === "public" || c.kind !== "set") return false;
    if (this.home.runsWorkspace(actor) || c.actor.id === actor.id) return true;
    // Whoever has all the roles of the one who began it can do whatever that one can.
    return rolesOf(c.actor).every((role) => rolesOf(actor).includes(role)) && c.steps.every((s) => {
      const collection = s.op.startsWith("run.") ? this.home.blueprint.actions?.[s.op.slice(4)]?.on : String(s.input.collection);
      if (!collection) return true;
      const sight = this.home.sight(actor, collection);
      return !sight?.where && !sight?.shows.size;
    });
  }

  /** Whether they may see this set. */
  shared(actor: Actor, id: string): boolean {
    const c = this.home.changes.find(id);
    return !!c && this.shares(actor, c);
  }

  /** What they may see of what is put together and not done yet, in short. */
  those(actor: Actor): Data[] {
    return this.home.changes.inState(["prepared", "waiting", "planned"]).filter((c) => this.shares(actor, c)).map((c) => ({ change: c.id, state: c.state, by: c.actor.id, ...this.part(actor, c, false) }));
  }

  /** A set that is not done yet. */
  private open(actor: Actor | null, id: string): Change {
    const c = this.home.changes.find(id);
    return c?.kind === "set" && c.state !== "done" && (!actor || this.shares(actor, c)) ? c : fail("not_found", `There are no prepared changes "${id}"`, "changes with state: prepared lists them. Released ones are done, and undo prepares them again.");
  }

  /** What those who share a set see of it. whole says also whether it could be released as it is. */
  part(actor: Actor, c: Change, whole: boolean): Data | null {
    if (!this.shares(actor, c)) return null;
    const { state } = c;
    // What came of a request is for those who have to do with the request.
    const ended = state === "prepared" && c.error && !c.result ? { failed: c.error } : {};
    const about = { ...(c.name ? { name: c.name } : {}), ...(c.updatedAt === c.at ? {} : { updatedAt: c.updatedAt }), ...(c.due ? { releaseAt: c.due } : {}), ...ended };
    if (state === "done") return about;
    if (!whole) return { ...about, steps: c.steps.map(brief) };
    const clashes: string[] = [];
    let problem: string | null;
    let asks: Need[] = [];
    try {
      const { tx, problem: found } = this.trial(actor, c.steps, { authors: true, clashes }, this.releaseTime(c));
      [problem, asks] = [found, tx.asks];
    } catch (e) {
      if (!(e instanceof ObantoError)) throw e;
      problem = e.message;
    }
    const seen = this.home.glimpse(actor, c.steps.map((s) => ({ collection: s.input.collection, record: s.id ?? s.input.id, before: s.was ?? null, after: s.input.data ?? null })));
    return {
      ...about,
      steps: c.steps.map((s, i) => {
        const part = seen[i];
        const { input: given, ...rest } = s.op.startsWith("run.") ? { ...s.input, ...(s.input.input as Data) } as Data : s.input;
        const mine = s.who.id === actor.id;
        // Whoever wrote it knows what they wrote, but not what was there. Others of the role see neither where they may not read.
        return {
          n: i + 1, op: s.op.replace("run.", ""), ...rest, ...(s.input.data && !mine ? { data: part?.after ?? {} } : {}), ...(s.id ? { id: s.id } : {}),
          ...(s.was && part?.before ? { before: part.before } : {}), by: s.who.id,
        };
      }),
      ...(asks.length && state === "prepared" ? { needsApproval: reasons(asks) } : {}),
      ...(clashes.length ? { conflicts: clashes } : {}),
      ...(problem ? { problem } : {}),
    };
  }

  private releaseTime(c: Change): Date | undefined {
    return c.due && Date.parse(c.due) > this.home.time().getTime() ? new Date(c.due) : undefined;
  }

  private holdFiles(id: string, steps: Step[], at: string) {
    // Only what one of those who wrote them could open.
    this.home.shelf.usePrepared(id, steps, (file) => steps.some((c) => mentions(c).includes(file) && this.home.shelf.canOpen(this.home.asNow(c.who) ?? PUBLIC, file)), at);
  }

  /** Puts changes aside, to be looked at and released together. They are tried at once, so mistakes show now and not at the release. */
  prepare(actor: Actor, input: Data, options: WriteOptions): Data {
    const { change: id, name, steps = [], drop } = input as { change?: string; name?: string; steps?: { op: string; input: Data }[]; drop?: number[] };
    const known = id === undefined ? null : this.open(actor, id);
    if (!known && !steps.length) return fail("invalid", "Send steps, such as [{ \"op\": \"update\", \"collection\": \"…\", \"id\": \"…\", \"data\": {…} }]");
    if (name !== undefined && (!name.trim() || name.length > 80)) fail("invalid", "name needs 1 to 80 characters");
    for (const n of drop ?? []) if (!known || !Number.isInteger(n) || n < 1 || n > known.steps.length) fail("invalid", `There is no step ${n}`);
    // What it is called changes nothing about what was asked or planned.
    if (known && !steps.length && !drop?.length && name !== undefined)
      return this.home.write(actor, "prepare", input, options, () => {
        this.home.changes.note(known.id, { name: name.trim() });
        return { change: known.id, state: known.state, name: name.trim(), steps: known.steps.map(brief) };
      });
    let list = (known?.steps ?? []).filter((_, i) => !drop?.includes(i + 1));
    const fresh = new Map<Step, Set<string>>();
    /** What was read before it changed. */
    const read: { row: Row; version: unknown; input: Data }[] = [];
    const { id: by, name: called, role, roles, kind, app } = actor;
    const who: Actor = { id: by, name: called, role, ...(roles ? { roles } : {}), kind, ...(app ? { app } : {}) };
    const add = (c: Step, fields: string[] = []) => {
      list.push(c);
      fresh.set(c, new Set(fields));
    };
    for (const { op, input: { version, ...given } } of steps) {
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
      const touches = (c: Step) => c.id === given.id || (c.input.id === given.id && (c.op.startsWith("run.") || c.input.collection === given.collection));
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
    if (!list.length) return fail("invalid", "Nothing is left", "To throw the prepared changes away, use withdraw.");
    if (list.length > STEPS_MAX) return fail("too_large", `At most ${STEPS_MAX} steps fit together`);
    const clashes: string[] = [];
    let tx: Tx | null = null;
    let problem: string | null;
    try {
      ({ tx, problem } = this.trial(actor, list, { authors: true, clashes, fresh }));
    } catch (e) {
      // Dropping one must work even while another cannot run.
      if (!(e instanceof ObantoError) || steps.length) throw e;
      problem = e.message;
    }
    return this.home.write(actor, "prepare", input, options, (own) => {
      for (const { row, version, input: given } of read) this.home.since.write(own, String(given.collection), row, version, given.data as Data);
      const at = own.now.toISOString();
      if (tx) own.shown.push(...this.home.net(tx)), own.readies = tx;
      const key = known?.id ?? own.id;
      if (!known) this.home.changes.add({ id: key, kind: "set", state: "prepared", at, actor: actor.kind === "agent" && app ? { ...who, app } : who, name: name?.trim() ?? null, steps: list });
      else {
        const values = { ...(name === undefined ? {} : { name: name.trim() }), updatedAt: at, steps: list, ended: null, error: null, say: null, note: null, decidedBy: null, decidedAt: null, proof: null, result: null };
        // Whoever was asked, or whatever time was planned, was about what it held before.
        if (known.state === "prepared") this.home.changes.note(key, values);
        else this.home.changes.move(known, "prepared", values);
      }
      this.holdFiles(key, list, at);
      const titles = new Map((tx ? this.home.previewFor(actor, this.home.net(tx), tx.asks.length ? tx.subjects : undefined) : []).map((c) => [c.record, c.title]));
      return {
        change: key, state: "prepared",
        steps: list.map((c, i) => {
          const title = titles.get(String(c.id ?? c.input.id));
          return { ...brief(c, i), ...(title ? { title } : {}) };
        }),
        ...(tx?.asks.length ? { needsApproval: reasons(tx.asks) } : {}),
        ...(clashes.length ? { conflicts: clashes } : {}),
        ...(problem ? { problem, note: "It is kept, but it cannot be released like this." } : {}),
        ...(known?.state === "planned" ? { unscheduled: "It was planned to be released at a time. Since it changed, plan that again." } : {}),
        ...(known?.state === "waiting" ? { unasked: "It was waiting for a person. Since it changed, release it again to ask." } : {}),
      };
    });
  }

  /** Does all prepared changes in one transaction, now or at a time. */
  release(actor: Actor, input: Data, options: WriteOptions): Data {
    const c = this.open(actor, String(input.change));
    return this.home.write(actor, "release", input, options, (tx) => {
      const found = this.home.changes.one(c.id);
      return { ...(input.at === undefined ? this.carryOut(tx, found) : this.schedule(tx, found, String(input.at))), ...(found.state === "planned" && input.at === undefined ? { unscheduled: `It was planned for ${found.due}.` } : {}) };
    });
  }

  carryOut(tx: Tx, c: Change): Data {
    tx.of = c.id;
    tx.id = c.tx;
    this.carry(tx, c.steps);
    this.home.changes.move(c, "done", { error: null, ended: null, basis: null });
    this.holdFiles(c.id, [], tx.now.toISOString());
    return { released: c.name ?? c.id, records: tx.entries.size };
  }

  /** Plans it. seen is what a person approved, and only that may happen. */
  schedule(tx: Tx, c: Change, when: string, seen: Basis | null = null): Data {
    tx.of = c.id;
    const at = normalizeDateTime(when, this.home.zone);
    if (!at) return fail("invalid", "at is a time such as 2027-04-01T00:00");
    if (Date.parse(at) <= tx.now.getTime()) return fail("invalid", "at has already passed", "Leave it out to release now.");
    const { tx: then, problem } = this.trial(tx.actor, c.steps, {}, new Date(at));
    if (problem) return fail("refused", problem);
    if (seen) this.home.assertSame(seen, then);
    if (!tx.approver) tx.asks.push(...distinct(then.asks));
    for (const subject of then.subjects) tx.subjects.add(subject);
    // In the journal this is a change of its own. The release will be another.
    tx.notes.push({ scheduled: { change: c.id, ...(c.name ? { name: c.name } : {}), at } });
    const rows = this.home.net(then);
    tx.shown.push(...rows);
    tx.plan = { now: at, rows };
    const { id, name, role, roles, kind, app, outside } = tx.actor;
    if (!tx.asks.length) this.home.changes.move(c, "planned", { due: at, asker: { id, name, role, ...(roles ? { roles } : {}), kind, ...(app ? { app } : {}), ...(outside ? { outside } : {}) }, reason: tx.reason, decidedBy: tx.approver, basis: seen ? { now: at, rows } : null, error: null, say: null, note: null, result: null, ended: null, ...(seen ? {} : { subject: [], why: [], named: null, shown: [] }) });
    return { change: c.id, state: "planned", at };
  }

  /** The one planned for the earliest time that has come. */
  due(now: Date): { when: number; run: () => number } | null {
    const c = this.home.changes.due("set", now.toISOString());
    return c ? { when: Date.parse(c.due!), run: () => (c.state === "waiting" ? this.missed(c) : this.releaseDue(c, now), 1) } : null;
  }

  /** What was released with a transaction that is undone is prepared again, as a new set. Answers its id. */
  takenBack(tx: Tx, undone: Change[]): string | null {
    const c = undone.find((c) => c.kind === "set" && c.state === "done" && c.steps.length);
    if (!c) return null;
    const id = newId("tx", tx.now.getTime());
    this.home.changes.add({ id, kind: "set", state: "prepared", at: tx.now.toISOString(), actor: c.actor, name: c.name, steps: c.steps });
    this.home.changes.note(c.id, { steps: [] });
    this.holdFiles(id, c.steps, tx.now.toISOString());
    return id;
  }

  /** What is planned is prepared again, and what is only prepared is thrown away. */
  drop(actor: Actor, id: string, options: WriteOptions): Data {
    return this.home.write(actor, "withdraw", { change: id }, options, (tx) => {
      const c = this.open(actor, id);
      if (c.state === "planned") {
        this.home.changes.move(c, "prepared", { decidedBy: null });
        tx.notes.push({ canceled: c.id, ...(c.name ? { name: c.name } : {}) });
        return { change: c.id, state: "prepared", message: "It is no longer planned. What was put together is still there. Withdraw it again to throw it away." };
      }
      this.home.changes.drop(c);
      this.holdFiles(c.id, [], tx.now.toISOString());
      return { change: c.id, state: "withdrawn", message: "It is thrown away." };
    });
  }

  /** Somebody erased a record for good, and these sets hold less now. */
  lessened(sets: Change[], at: string) {
    for (const { id, steps } of sets) this.holdFiles(id, steps, at);
  }

  /** Releases what was planned for now. If it cannot, it stays prepared and a note tells the next one who works here. */
  private releaseDue(c: Change, now: Date) {
    let error = "";
    try {
      const who = this.home.asNow(c.asker!) ?? fail("refused", `Whoever planned it ${this.home.people.out(c.asker!)}`);
      const result = this.home.write(who, "release", { change: c.id }, c.reason ? { reason: c.reason } : {}, (tx) => {
        tx.due = true;
        return this.home.perform(tx, this.home.changes.one(c.id));
      }, c.decidedBy);
      if (result.state !== "waiting") return;
      error = "A person must approve it first.";
    } catch (e) {
      if (!(e instanceof ObantoError)) throw e;
      const back = e.code === "forbidden" ? this.home.people.back(c.asker!) : null;
      error = `${e.message}${back ? `. Whoever planned it has a role that begins again on ${back}` : ""}`;
      this.home.changes.move(c, "prepared", { ended: "failed", error });
    }
    this.home.leave(c.actor.role, `The prepared changes ${c.name ?? ""} (${c.id}) were planned for ${c.due}, but could not be released: ${error}`.slice(0, NOTE_MAX));
  }

  /** Its time came before anybody said yes, and a yes to that time means nothing any more. */
  private missed(c: Change) {
    const error = `Nobody approved it before ${c.due}, the time it was meant for`;
    this.home.changes.move(c, "prepared", { ended: "failed", error, say: { entry: "error_tooLate" }, result: null });
    this.home.leave(c.actor.role, `The prepared changes ${c.name ?? ""} (${c.id}) were not released: ${error}. They are still there, and can be released now or for another time.`.slice(0, NOTE_MAX));
  }

  // ---- Looking before the release ----

  /** Someone who does not run the workspace could see what is planned for later by choosing a time. Only for those who may read it anyway. */
  private seesAhead(actor: Actor): boolean {
    return this.home.runsWorkspace(actor) || Object.keys(this.home.blueprint.collections).every((c) => {
      if (!this.home.sight(PUBLIC, c)?.where) return true;
      const own = this.home.sight(actor, c);
      return !!own && !own.where;
    });
  }

  /** A link that shows the workspace to anyone who has it, as a visitor would see it then. */
  link(actor: Actor, input: Data): { look: Look; until: string } {
    const p = input.change === undefined ? null : this.open(actor, String(input.change));
    if (!p && input.at === undefined) return fail("invalid", "Send change for prepared changes, at for a time, or both");
    const days = Number(input.days ?? LOOK_DAYS);
    if (days < 1 || days > LOOK_DAYS_MAX) return fail("invalid", `days goes from 1 to ${LOOK_DAYS_MAX}`);
    const at = input.at === undefined ? null : (normalizeDateTime(String(input.at), this.home.zone) ?? fail("invalid", "at is a time such as 2027-04-01T00:00"));
    if (at && !this.seesAhead(actor)) return fail("forbidden", "You may not look at another time", "Your role does not read everything that visitors will see then.");
    const until = this.home.time().getTime() + days * DAY;
    const body = [`pv_${p?.id ?? "-"}`, actor.id, until.toString(36), at ? Date.parse(at).toString(36) : "0"].join(".");
    return { look: this.look(`${body}.${this.lookSign(body)}`), until: new Date(until).toISOString() };
  }

  private lookSign = (body: string) => this.home.sign(`look:${body}`).slice(0, 32);

  /** Reads a preview link. It ends with its time, with the release, and when whoever made it leaves. */
  look(token: string): Look {
    const [, body = "", set, member = "", until = "", at = ""] = /^(p[vc]_(-|\w+)\.([\w-]+)\.([0-9a-z]+)\.([0-9a-z]+))\./.exec(token) ?? [];
    const actor = body && same(this.lookSign(body), token.slice(body.length + 1)) && Number.parseInt(until, 36) > this.home.time().getTime() ? this.home.member(member) : null;
    const found = set && set !== "-" ? this.home.changes.find(set) : null;
    const c = found?.kind === "set" && found.state !== "done" ? found : null;
    if (!actor || (set !== "-" && !c)) return failTo("previewEnded", "not_found", "This preview has ended");
    const planned = c && this.seesAhead(actor) ? this.releaseTime(c) : undefined;
    return { token, set: c ? c.id : null, actor, at: at !== "0" ? new Date(Number.parseInt(at, 36)) : (planned ?? this.home.time()) };
  }

  /** Runs fn in the workspace as the link shows it. Whatever fn writes is gone afterwards, so a form can be tried. */
  inside<T>(look: Look, fn: (records: { collection: string; id: string }[]) => T): T {
    return this.home.peek(() => {
      const tx = this.home.begin(look.actor, "release", null, look.actor.id);
      if (look.set) this.carry(tx, this.open(null, look.set).steps, { authors: true, clashes: [] });
      return fn(changesOf(tx).filter((e) => e.after).map((e) => ({ collection: e.collection, id: e.record })));
    }, look.at);
  }

  /** What a set changes, for a page that shows it to a person. */
  comparison(look: Look) {
    const p = this.open(null, look.set!);
    const { tx, all } = this.home.peek(() => {
      const tx = this.home.begin(look.actor, "release", null, look.actor.id);
      this.carry(tx, p.steps, { authors: true, clashes: [] });
      return { tx, all: this.home.net(tx) };
    }, look.at);
    // What they see of it, and what records are called, is asked of the workspace as it is. Carried out, a hidden value could already be a name.
    return this.home.peek(() => {
      const changes = this.home.runsWorkspace(look.actor) ? all : this.home.previewFor(look.actor, all, tx.subjects);
      return { name: p.name, releaseAt: p.due, op: "release", why: [] as string[], now: tx.now.toISOString(), workspace: { name: this.home.blueprint.name, timezone: this.home.zone }, changes, names: this.home.namesIn(changes, look.actor), words: this.home.wordsFor(changes) };
    }, look.at);
  }
}
