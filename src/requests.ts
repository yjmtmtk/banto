import type { Reads } from "./reads.ts";
import { leading, playing, rolesOf, SYSTEM_ACTOR } from "./actors.ts";
import type { Imports } from "./batches.ts";
import { ANY_ROLE, changesOf, distinct, type Entry, type Need, netOf, type Proof, reasons, type Tx } from "./change.ts";
import { type Basis, type Change, type Changes, opOf, outcome, type Patch } from "./changes.ts";
import type { Design } from "./design.ts";
import { type Change as Difference, loosensProof } from "./diff.ts";
import type { Drafts } from "./drafts.ts";
import type { Eraser } from "./eraser.ts";
import { ObantoError, type ErrorCode, fail, failTo } from "./errors.ts";
import { alike } from "./json.ts";
import type { Past } from "./past.ts";
import type { People } from "./people.ts";
import type { Phones, Waiting } from "./phones.ts";
import type { Events } from "./events.ts";
import type { Post } from "./post.ts";
import { showSize } from "./shelf.ts";
import type { Db } from "./sql.ts";
import { localDate } from "./time.ts";
import type { Actor, Blueprint, Data, Role, Row } from "./types.ts";

/** Before the name of a role, where the id of a member could stand as well. */
export const ROLE = "role:";
/** Cannot be undone, so the device shows the person every time. */
const FOR_GOOD = ["purge", "delete_file", "issue_key", "invite"];
const OWNER_ONLY = new Set(["apply", "save_member", "invite", "issue_key", "revoke_key"]);

/** What this needs of the workspace. */
export interface Counter {
  readonly db: Db;
  readonly reads: Reads;
  readonly blueprint: Blueprint;
  readonly rev: number;
  readonly zone: string;
  readonly base: string;
  readonly changes: Changes;
  readonly drafts: Drafts;
  readonly imports: Imports;
  readonly past: Past;
  readonly people: People;
  readonly eraser: Eraser;
  readonly design: Design;
  readonly phones: Phones;
  readonly post: Post;
  readonly events: Events;
  time(): Date;
  forget(): void;
  asNow(who: Actor): Actor | null;

  // What they may do.
  roles(actor: Actor): Role[];
  isOwner(actor: Actor): boolean;
  runsWorkspace(actor: Actor): boolean;

  // Doing it.
  bearing<T>(run: (again: (tx: Tx) => Tx) => T): T;
  begin(actor: Actor, op: string, reason?: string | null, approver?: string | null): Tx;
  redo(tx: Tx, op: string, input: Data, made?: string): Data | (() => Data);
  /** Ends a write, with all it set off, and compares it with what a person saw. */
  concluded(tx: Tx, reply: Data | (() => Data)): { result: Data };
  commit(tx: Tx): void;
  net(tx: Tx): Data[];

  // Showing.
  raw(collection: string, id: unknown): Row | null;
  titlesOf(actor: Actor | null, list: { collection: string; data: Data }[]): string[];
  previewFor(actor: Actor, preview: Data[], ran?: Set<string>): Data[];
  namesIn(changes: Data[], reader?: Actor): Record<string, string>;
  wordsFor(changes: Data[]): Record<string, { label: string; fields: Record<string, { label: string; type: string; labels?: Record<string, string> }> }>;
  opName(op: string): string;
}

/** What decides who may answer. */
const about = (c: Change): Waiting => ({ actor: c.asker ?? c.actor, op: opOf(c), subject: c.subject, named: c.named });
/** Rows of a preview without their titles, which may change by themselves. */
const bare = (rows: Data[]) => rows.map(({ title: _, ...row }) => (row.stillBroken ? { stillBroken: (row.stillBroken as Data[]).map(({ title: __, ...one }) => one) } : row));

/** What waits for a person: who may decide it, what they see of it, and what happens then. */
export class Requests {
  private readonly home: Counter;
  constructor(home: Counter) {
    this.home = home;
  }

  // ---- Who decides ----

  /**
   * Whether this person may approve it. An AI never can, whatever its role.
   * Nobody approves their own request, except one their own AI made for them.
   */
  mayDecide(actor: Actor, ask: Waiting): boolean {
    if (actor.role !== "owner" && ask.actor.id === actor.id && ask.actor.kind === "person") return false;
    // Whoever decides these could give themselves or others any right.
    if (OWNER_ONLY.has(ask.op)) return actor.role === "owner" && actor.kind === "person";
    if (!ask.named || this.home.isOwner(actor)) return this.approves(actor, ask.subject);
    // Each reason has its own approver, and one person answers them all.
    return actor.kind === "person" && ask.actor.id !== actor.id
      && ask.named.every((by) => (by === ANY_ROLE ? this.approves(actor, ask.subject) : [by ?? []].flat().some((who) => who === actor.id || rolesOf(actor).some((role) => who === `${ROLE}${role}`))));
  }

  /** Whether this person, or the one an AI works for, may decide it. An AI has to know what waits for its person, or they never hear of it. */
  forPerson(actor: Actor, ask: Waiting): boolean {
    return this.mayDecide(actor.kind === "agent" ? { ...(actor.role === "banto" ? leading(actor, "owner") : actor), kind: "person" } : actor, ask);
  }

  /** Whoever could approve it is not asked. Where one person decides, everyone else is, whatever their role may approve. */
  exempt(actor: Actor, subject: string, approver: string | undefined): boolean {
    return approver ? actor.kind === "person" && this.home.isOwner(actor) : this.approves(actor, [subject]);
  }

  approves(actor: Actor, subject: string[]): boolean {
    if (actor.kind !== "person") return false;
    if (actor.role === "owner") return true;
    // One role has to cover all of it. Two that each cover a part decide on less than the whole they would see here.
    return this.home.roles(actor).some(({ approve }) => approve === true || (Array.isArray(approve) && subject.length > 0 && subject.every((s) => approve.includes(s))));
  }

  /** Whom an AI can say it waits for. */
  namedIn(asks: Need[]): Data {
    const by = asks.flatMap((n) => (n.by === undefined ? [] : [[n.by ?? "owner"].flat().map((who) => who.replace(ROLE, ""))]));
    if (!by.length) return {};
    const called = (who: string) => this.home.blueprint.roles?.[who]?.label ?? this.home.people.member(who)?.name ?? who;
    // Whoever is named for every reason can answer them all.
    const all = by.reduce((a, b) => a.filter((who) => b.includes(who)));
    const [approver = "owner", ...others] = all;
    const name = called(approver);
    return others.length ? { approvers: all, approverNames: all.map(called) } : { approver, ...(name !== approver ? { approverName: name } : {}) };
  }

  /** An AI whose person cannot decide has nobody to show a link to, and waits for nothing. */
  private notYours(actor: Actor, ask: Waiting): Data {
    return actor.kind !== "agent" || this.forPerson(actor, ask) ? {} : { yourPersonCanDecide: false, note: "Someone else decides this, not the person you work for. Tell them that it waits and for whom, and do not wait yourself. news in describe says later how it ended." };
  }

  /** Whom a change waits for, and why, as the one who asked hears it. A visitor hears only that it waits: the condition is the business of the workspace. */
  waitsFor(c: Change): Data {
    if (c.asker!.kind === "public") return {};
    return { why: c.why, ...this.namedIn((c.named ?? []).flatMap((by) => (by === ANY_ROLE ? [] : [{ why: "", by }]))), ...this.notYours(c.asker!, about(c)) };
  }

  /** What an AI needs to pass a request on to its person. */
  handOver = (c: Change): Data => (c.state === "waiting" ? { yourPersonCanDecide: true, url: `${this.home.base}/ask/${c.id}` } : {});

  // ---- Asking ----

  /** Puts in line what needs a person, instead of doing it. shown is what they will see. Answers what the one who asked hears. */
  wait(tx: Tx, op: string, input: Data, shown: Data[]): Data {
    const { origin: _, ...who } = tx.actor;
    const at = tx.now.toISOString();
    const basis: Basis = { ...(tx.plan ?? { now: at, entries: changesOf(tx), still: [...tx.still.values()] }), rev: this.home.rev };
    const asked = {
      asker: who, askedAt: at, reason: tx.reason, subject: [...tx.subjects], why: reasons(tx.asks), shown, basis, due: tx.plan?.now ?? null,
      named: tx.asks.some((n) => n.by !== undefined) ? distinct(tx.asks.map((n) => ({ why: "", by: n.by === undefined ? ANY_ROLE : n.by }))).map((n) => n.by!) : null,
      decidedBy: null, decidedAt: null, proof: null, note: null, ended: null, error: null, result: null, say: null,
    } satisfies Patch;
    const known = tx.of === undefined ? null : this.home.changes.one(tx.of);
    // Asked again, it is another question, though it goes by the same id.
    if (known) this.home.changes.move(known, "waiting", { ...asked, round: known.round + 1 });
    else this.home.changes.add({ id: tx.id, kind: "one", state: "waiting", at, actor: who, steps: [{ op, input, who }], ...asked, round: 1 });
    const c = this.home.changes.one(known?.id ?? tx.id);
    this.home.post.queue({ ...tx, events: [{ event: "ask.create" }] }, { id: c.id, url: `${this.home.base}/ask/${c.id}`, title: this.home.opName(op), reason: tx.reason });
    this.home.phones.ringFor(about(c), tx.now);
    this.home.events.happened("ask.wait", `${c.id}:${c.round}`, { change: c.id, round: c.round });
    return { change: c.id, state: "waiting", ...this.waitsFor(c), ...(known?.state === "planned" ? { unscheduled: `It was planned for ${known.due}, and is no longer.` } : {}) };
  }

  /** What an event says of a request, read when it is needed, so that its words are kept in one place only. null when it was answered, or asked again, since. */
  toldOf(id: string, round: number, waiting: boolean): Data | null {
    const c = this.home.changes.find(id);
    if (!c?.asker || c.round !== round || (c.state === "waiting") !== waiting) return null;
    const { approverName, approverNames, approver } = this.waitsFor(c);
    return { change: c.id, what: this.home.opName(opOf(c)), ...this.recordOf(c), reason: c.reason, by: c.asker!.id, byName: c.asker!.name, approver: ((approverNames as string[] | undefined) ?? [approverName ?? approver ?? ""]).join(", ") || null, since: c.askedAt, url: `${this.home.base}/ask/${c.id}`, decidedBy: c.decidedBy, note: c.note };
  }

  /** The one record a request is about: what it was called with, or else the only one it changes. What it is called now, or will be if it makes it. */
  private recordOf(c: Change): Data {
    const step = c.kind === "set" ? undefined : c.steps[0]!;
    const on = step && (step.op.startsWith("run.") ? this.home.blueprint.actions?.[step.op.slice(4)]?.on : (step.input.collection as string | undefined));
    const records = c.shown.filter((one) => one.collection);
    const one = on && step.input.id ? { collection: on, record: String(step.input.id), after: null } : records.length === 1 ? records[0]! : null;
    const collection = one ? String(one.collection) : (on ?? null);
    if (!one || !this.home.blueprint.collections[collection!]) return { collection, record: null, title: null };
    const data = this.home.raw(collection!, one.record)?.data ?? (one.after as Data | null);
    return { collection, record: one.record, title: (data && this.home.titlesOf(null, [{ collection: collection!, data }])[0]) || null };
  }

  // ---- Showing ----

  /** What is seen of a request, besides how it stands. null for whoever has nothing to do with it. */
  part(actor: Actor, c: Change): Data | null {
    if (!c.round || (c.state === "prepared" && !c.ended)) return null;
    const ask = about(c);
    const [decides, person, keeper] = [this.mayDecide(actor, ask), this.forPerson(actor, ask), this.home.runsWorkspace(actor)];
    const own = ask.actor.id === actor.id && ask.actor.kind !== "public";
    if (!decides && !keeper && !own && !person) return null;
    const { id, name, kind, app } = ask.actor;
    const by = { id, name, kind, ...(kind === "agent" && app ? { via: app } : {}) };
    // The AI of whoever decides sees of it what they may read elsewhere. All of it is on the page, where they decide.
    if (!decides && !keeper && !own) return { askedBy: { id, name, kind }, records: this.home.previewFor(actor, c.shown, c.state === "done" ? undefined : new Set(c.subject)), youCanDecide: false, ...this.handOver(c) };
    const [step] = c.steps;
    this.home.reads.showed(c.shown);
    return {
      askedBy: by, ...(c.round > 1 ? { round: c.round } : {}), ...(c.reason ? { reason: c.reason } : {}), why: c.why, ...this.namedIn((c.named ?? []).flatMap((by) => (by === ANY_ROLE ? [] : [{ why: "", by }]))),
      // The changes say it already, in fewer words than a whole blueprint.
      ...(c.kind === "one" && step && step.op !== "apply" ? { input: step.input } : {}),
      ...(c.decidedBy ? { decidedBy: c.decidedBy, decidedAt: c.decidedAt } : {}), ...(c.proof ? { proof: c.proof } : {}), ...(c.note ? { note: c.note } : {}),
      ...(c.result ? { result: c.result } : {}),
      ...(decides || keeper ? { records: c.shown } : {}),
      youCanDecide: decides && c.state === "waiting",
      ...(!decides && person ? this.handOver(c) : {}),
    };
  }

  /** Those waiting that this person may decide. */
  forThem(actor: Actor): Change[] {
    return this.home.changes.waiting().filter((c) => this.mayDecide(actor, about(c)));
  }

  /** Those waiting that whoever this is may decide, or the person they work for. */
  forPersonOf = (actor: Actor): Change[] => (actor.kind === "agent" ? this.home.changes.waiting().filter((c) => this.forPerson(actor, about(c))) : this.forThem(actor));

  /** What was decided about the requests of a connection, but for what the person answered in its conversation. */
  decidedSince(from: string, connection: string): Data[] {
    return this.home.changes.decided(from, connection, 5).map((c) => ({ change: c.id, request: this.home.opName(opOf(c)), state: outcome(c), ...(c.note ? { note: c.note } : {}) }));
  }

  /** What waits for the person this AI works for, but what it asked them itself. */
  waitingFor(actor: Actor, connection: string): Data[] {
    if (actor.kind !== "agent") return [];
    return this.home.changes.waiting().filter((c) => c.asker!.connection !== connection && this.forPerson(actor, about(c)))
      .map((c) => ({ change: c.id, request: this.home.opName(opOf(c)), by: c.asker!.name, at: c.askedAt, ...this.handOver(c) }));
  }

  /** One request for the confirmation page. Without person, only what the one who asked may see, and whether something was left out. */
  slip(id: string, person: Actor | null) {
    const c = this.asked(id);
    if (!c) return failTo("noAsk", "not_found", "There is no such request");
    const ask = about(c);
    const full = person !== null && this.mayDecide(person, ask);
    if (person && !full) return failTo("notYours", "forbidden", "You cannot decide this request");
    const { actor: asker, op } = ask;
    const waiting = c.state === "waiting";
    const input = c.kind === "one" ? c.steps[0]!.input : {};
    const by = asker.kind === "public" ? asker : (this.home.people.member(asker.id, asker.kind) ?? asker);
    const preview = waiting ? c.shown.map((one) => (full ? this.withDue(this.withLost(one, full)) : this.withLost(one, full))) : c.shown;
    const reader = playing(by, rolesOf(asker));
    const seen = full || this.home.runsWorkspace(reader) ? preview : this.home.previewFor(by, preview, c.state === "done" ? undefined : new Set(c.subject));
    const bp = this.home.blueprint;
    const words = this.home.wordsFor(preview);
    const hidden = !full && (op === "purge" || !alike(seen, preview));
    return {
      id: c.id, round: c.round, state: outcome(c), at: c.askedAt!, reason: c.reason,
      ...(op.startsWith("run.") ? { action: this.home.opName(op) } : {}),
      by: { name: asker.name, kind: asker.kind, ...(asker.kind === "agent" && asker.app ? { app: asker.app } : {}), ...(asker.outside ? { outside: true } : {}) }, workspace: { name: bp.name, timezone: this.home.zone },
      op, why: c.why, now: c.kind === "set" ? c.askedAt! : (c.basis?.now ?? c.askedAt!), target: input.id as string | undefined,
      ...(op.startsWith("run.") && !hidden ? { given: { input: (input.input as Data | undefined) ?? {}, fields: bp.actions?.[op.slice(4)]?.input ?? {} } } : {}),
      ...(waiting ? { changes: seen.map((one) => this.withFile(one)), names: this.home.namesIn(seen, full ? undefined : reader), words } : {}),
      ...(waiting && op === "apply" ? { designs: this.designs(input) } : {}),
      // Only who works with this AI goes on in its conversation, not another who decides. The page does not know yet who looks at it.
      ...(waiting && (person ? person.id === asker.id : this.forPerson(asker, ask)) && asker.connection && this.home.people.sessionMs && !this.home.people.sessionOf(asker.connection) && !this.home.people.keptInFile(asker.connection) ? { session: this.home.people.sessionText } : {}),
      hidden,
      ...(outcome(c) === "failed" ? { problem: { code: ((c.result?.error as Data | undefined)?.code ?? "refused") as ErrorCode, say: c.say ?? undefined } } : {}),
    };
  }

  /** The name of a file to be deleted is looked up when shown, so that the request does not keep it. */
  private withFile(change: Data): Data {
    if (!change.deletedFile) return change;
    const row = this.home.db.all("SELECT name, size FROM files WHERE id = ?", String(change.deletedFile))[0];
    return { ...change, name: row?.name || change.deletedFile, size: showSize(Number(row?.size ?? 0)) };
  }

  /** What will be erased for good is looked up when shown too, so that the request does not keep it. Somebody wants it gone, so only the one who decides sees more than the title. */
  private withLost(change: Data, full: boolean): Data {
    const [collection = "", record = ""] = typeof change.purged === "string" ? change.purged.split("/") : [];
    const row = this.home.blueprint.collections[collection] ? this.home.raw(collection, record) : null;
    return row ? { ...change, collection, record, title: this.home.titlesOf(null, [{ collection, data: row.data }])[0], ...(full ? { before: row.data, after: null } : {}) } : change;
  }

  /** The same for a few of the records that a new rule of a blueprint would erase: their names say sooner than their number whether it is right. */
  private withDue(change: Data): Data {
    if (!change.erases) return change;
    return { ...change, erases: (change.erases as Data[]).map((one) => {
      const collection = String(one.collection);
      const rows = this.home.blueprint.collections[collection] ? ((one.sample ?? []) as string[]).flatMap((id) => this.home.raw(collection, id) ?? []) : [];
      return { ...one, titles: this.home.titlesOf(null, rows.map(({ data }) => ({ collection, data }))) };
    }) };
  }

  /** The blueprint now and after the change, so that conditions can be put into words with the labels of their fields. */
  private designs(input: Data): Blueprint[] {
    try {
      return [this.home.blueprint, this.home.design.next(input)];
    } catch {
      return [this.home.blueprint]; // It can no longer be applied as it is. Approving will say why.
    }
  }

  // ---- Who answers, and how ----

  /** A change that a person was asked about. Others are none of the page's business. */
  private asked(id: string): Change | null {
    const c = this.home.changes.find(id);
    return c?.round ? c : null;
  }

  mayAnswer(id: string, person: Actor): boolean {
    const c = this.asked(id);
    return c?.state === "waiting" && this.mayDecide(person, about(c));
  }

  /** Approving on the page opens the connection that asked. */
  startAfter(id: string, person: Actor) {
    const by = this.asked(id)?.asker;
    if (by?.connection) this.home.people.startSession(person, by.connection, by.id);
  }

  /** Whether this person may answer this request in the conversation of this connection. */
  chatty(id: string, person: Actor, connection: string | undefined): boolean {
    return !!connection && this.asked(id)?.asker?.connection === connection && this.pressable(id, person, connection);
  }

  /** Whether an answer is enough, without the device: it showed the person here lately, and this is nothing that asks for it every time. */
  pressable(id: string, person: Actor, connection: string): boolean {
    const c = this.asked(id);
    if (!c || !this.mayAnswer(id, person)) return false;
    return this.home.people.sessionMs > 0 && this.home.people.sessionOf(connection)?.member === person.id && !FOR_GOOD.includes(opOf(c)) && !this.needsDevice(c);
  }

  /** Whether only a device proves the person here, however lately they answered. */
  private needsDevice(c: Change): boolean {
    const bp = this.home.blueprint;
    return c.subject.some((s) => bp.actions?.[s]?.faceId || bp.collections[s]?.faceId) || c.shown.some((one) => Array.isArray(one.changes) && loosensProof(one.changes as Difference[]));
  }

  // ---- The answer ----

  /** round is which question was answered. A set can be changed and asked about again while somebody still looks at the page. */
  decide(actor: Actor, input: Data, proof: Proof = "key"): Data {
    const { change: id, approve, note, round = 1 } = input as { change: string; approve: boolean; note?: string; round?: number };
    const c = this.asked(id);
    const mine = c && this.mayDecide(actor, about(c));
    if (!c || (!mine && c.asker!.id !== actor.id && !this.home.runsWorkspace(actor))) return failTo("noAsk", "not_found", `There is no request "${id}"`);
    if (!mine) return failTo("notYours", "forbidden", "You cannot decide this request", actor.kind === "person" ? undefined : "Only a person can decide. Ask the one in charge.");
    if (c.state !== "waiting") return failTo("decided", "conflict", `This request is already decided (${outcome(c)})`);
    if (round !== c.round) return failTo("askedAgain", "conflict", "This was asked again since, with other changes", `Look at it again, then answer with round: ${c.round}.`);
    // A key can lie in a file. Where the device was asked for, it does not take the place of one.
    if (approve && proof === "key" && this.needsDevice(c) && this.home.db.all("SELECT 1 FROM passkeys WHERE member = ? LIMIT 1", actor.id).length)
      fail("forbidden", "This needs the person's device", `Open the page of the request: /ask/${c.id}`);
    const answer = { decidedBy: actor.id, decidedAt: this.home.time().toISOString(), proof, note: note ?? null };
    /** What somebody put together is there again. A single call ends. */
    const over = (ended: "declined" | "failed", more: Patch = {}) => this.home.db.tx(() => this.home.changes.move(c, c.kind === "set" ? "prepared" : ended, { ...answer, ...(c.kind === "set" ? { ended } : {}), ...more }));
    if (!approve) {
      this.home.db.tx(() => {
        over("declined");
        this.home.events.happened("ask.decline", `${c.id}:${c.round}`, { change: c.id, round: c.round });
      });
      return { change: c.id, state: "declined" };
    }
    try {
      if (c.due && c.due <= answer.decidedAt) failTo("tooLate", "conflict", `The time it was meant for has passed (${c.due})`);
      return this.home.bearing((again) => this.home.db.tx(() => {
        const as = c.asker!.kind === "system" ? SYSTEM_ACTOR : this.home.asNow(c.asker!) ?? fail("refused", `The one who asked ${this.home.people.out(c.asker!)}`);
        const tx: Tx = again({ ...this.home.begin(as, opOf(c), c.reason, actor.id), proof });
        const { result } = this.home.concluded(tx, this.perform(tx, c));
        this.home.commit(tx);
        const { change: _, state: __, ...own } = result;
        // A new key is shown to the approver once, and never kept where the AI that asked could read it.
        const kept = ({ key: _, ...rest }: Data): Data => rest;
        const words = { ...answer, result: { ...kept(own), ...(Array.isArray(own.people) ? { people: (own.people as Data[]).map(kept) } : {}) } };
        const now = this.home.changes.one(c.id);
        // A set is done, or planned, by now, and an import runs.
        if (now.state === "waiting") this.home.changes.move(now, "done", words);
        else this.home.changes.note(c.id, words);
        return { change: c.id, state: this.home.changes.one(c.id).state, result: own };
      }));
    } catch (e) {
      this.home.forget();
      if (!(e instanceof ObantoError) || e.code === "internal") throw e;
      // Whoever is only away comes back to it. What was asked waits, and nobody has used up their yes.
      const back = e.code === "forbidden" || !this.home.asNow(c.asker!) ? this.home.people.back(c.asker!) : null;
      if (back) return failTo("away", "conflict", `The one who asked is away, so it cannot run before ${back}`, "Nothing changed, and it still waits. Approve it then, or decline it.", { day: back });
      // It cannot run as approved. Leave the reason for the one who asked.
      over("failed", { result: e.toJSON() as unknown as Data, error: e.message, say: e.say ?? null });
      throw new ObantoError(e.code, `It could not run: ${e.message}`, "Nothing changed. If it is still needed, ask again.", e.details, e.say);
    }
  }

  /**
   * Does a change that was put aside, whether a person just approved it, somebody releases it, or its time has come. If a person approved it, what happens
   * has to be what they saw: concluded() compares it with the basis.
   */
  perform(tx: Tx, c: Change): Data | (() => Data) {
    tx.of = c.id;
    if (tx.approver && c.basis && !(c.state === "waiting" && c.due)) tx.basis = c.basis;
    if (c.kind === "set") return c.state === "waiting" && c.due && tx.approver ? this.home.drafts.schedule(tx, c, c.due, c.basis) : this.home.drafts.carryOut(tx, c);
    tx.id = c.tx;
    if (c.kind === "import") return this.home.imports.approved(tx, c);
    const { op, input } = c.steps[0]!;
    const basis = c.basis!;
    tx.input = input;
    // The person approved this role as it was then.
    if ((op === "invite" || op === "save_member") && basis.rev !== this.home.rev)
      for (const role of ((input.people as Data[] | undefined) ?? [input]).flatMap((one) => [one.role ?? one.roles ?? [], Object.keys((one.terms as Data | undefined) ?? {})].flat()))
        if (typeof role === "string" && !alike((basis.rev ? this.home.design.revision(basis.rev).roles?.[role] : null) ?? null, this.home.blueprint.roles?.[role]))
          return fail("conflict", `What the role "${role}" may do changed after this was asked`);
    if (op.startsWith("run.") || ["create", "update", "delete"].includes(op)) return this.home.redo(tx, op, input);
    switch (op) {
      case "share_shortcut":
        // Asked by an earlier version. Such a request can still be waiting.
        return failTo("cardGone", "refused", "Obanto has no shortcuts any more");
      case "restore":
        return this.home.past.bringBack(tx, input);
      case "undo":
        return this.home.past.revert(tx, this.home.changes.txOf(String(input.change)), input.leaveChanged === true);
      case "purge":
        return this.home.eraser.all(tx, input);
      case "delete_file":
        return this.home.eraser.dropFile(tx, String(input.id));
      case "save_member":
        return this.home.people.save(tx, input);
      case "invite":
        return this.home.people.invite(tx, input);
      case "issue_key":
        return this.home.people.issue(tx, input);
      case "revoke_key":
        return this.home.people.revoke(tx, input);
      case "apply":
        if (basis.rev !== this.home.rev) return fail("conflict", "The blueprint changed after this was asked");
        return this.home.design.install(tx, input);
      default:
        return fail("internal", `This cannot be a request: ${op}`);
    }
  }

  /**
   * Whether what happens now is what the person saw. Only times and new ids may differ. For a release at a time, only what changes counts and not what else
   * happened to a record since.
   */
  assertSame(basis: Basis, tx: Tx) {
    const then = new Date(basis.now);
    if (basis.rows) {
      const rows = this.home.net(tx);
      const ids = (list: Data[]) => list.filter((r) => r.kind === "create").map((r) => String(r.record));
      return this.assertAlike([bare(basis.rows), then, ids(basis.rows)], [bare(rows), tx.now, ids(rows)]);
    }
    const ids = (entries: Entry[]) => entries.filter((e) => e.version === 1).map((e) => e.record);
    // A request from before 0.8.7 can have several changes of one record.
    const [before, after] = [netOf(basis.entries ?? []), changesOf(tx)];
    return this.assertAlike([[before, basis.still ?? []], then, ids(before)], [[after, [...tx.still.values()]], tx.now, ids(after)]);
  }

  private assertAlike([before, then, first]: [unknown, Date, string[]], [after, now, second]: [unknown, Date, string[]]) {
    const [oldIds, newIds] = [[...new Set(first)], [...new Set(second)]];
    const { zone } = this.home;
    const equal = (a: unknown, b: unknown): boolean => {
      if (a === b) return true;
      if (typeof a === "string" && typeof b === "string") {
        const at = oldIds.indexOf(a);
        if (at >= 0) return newIds[at] === b;
        if (/^\d{4}-\d{2}-\d{2}T/.test(a) && /^\d{4}-\d{2}-\d{2}T/.test(b))
          return Date.parse(a) - then.getTime() === Date.parse(b) - now.getTime();
        return a === localDate(then, zone) && b === localDate(now, zone);
      }
      if (!a || !b || typeof a !== "object" || typeof b !== "object") return (a ?? null) === (b ?? null);
      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      return Array.isArray(a) === Array.isArray(b) && [...keys].every((k) => equal((a as Data)[k], (b as Data)[k]));
    };
    if (!equal(before, after))
      failTo("changed", "conflict", "The data changed after this was asked, so the result would differ from what was approved");
  }

  // ---- Taking it back ----

  /** Whoever asked may take it back. It only stops something, so nobody has to confirm. */
  recall(actor: Actor, c: Change, shared: boolean, note: string | null): Data {
    return this.home.db.tx(() => {
      if (!shared) {
        const own = c.asker!.id === actor.id;
        if (!own && !this.home.runsWorkspace(actor)) return fail("not_found", `There is no change "${c.id}"`);
        if (!own) return fail("forbidden", `${c.asker!.name} asked for this`, "Only the one who asked can take it back. The person can decline it on its page.");
      }
      const set = c.kind === "set";
      this.home.changes.move(c, set ? "prepared" : "withdrawn", { decidedBy: actor.id, decidedAt: this.home.time().toISOString(), note, ...(set ? { ended: "withdrawn" } : {}) });
      return { change: c.id, state: set ? "prepared" : "withdrawn", message: `Nobody can approve it any more. Nothing changed.${set ? " What was put together is still there. Withdraw it again to throw it away." : ""}` };
    });
  }
}
