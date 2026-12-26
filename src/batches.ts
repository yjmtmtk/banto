import { joined, noTwins, type Pair, toldTwins, type Twins, twinsOf } from "./similar.ts";
import type { People } from "./people.ts";
import type { Cold } from "./cold.ts";
import { workOf } from "./actors.ts";
import { add, changesOf, distinct, type Entry, LAST_IN_TX, type Need, type Proof, reasons, type Tx, Undone, type WriteOptions } from "./change.ts";
import { type Change, type Changes, type Patch, type State } from "./changes.ts";
import { cellText, plain } from "./csv.ts";
import { ObantoError, fail } from "./errors.ts";
import { actorVar, column, compile, needsOf, type Scope, table, type Var } from "./expr.ts";
import type { Lookup } from "./fields.ts";
import { newId, sha256 } from "./ids.ts";
import { assertShape, BATCH, type Counts, type ImportRow, type Memory, type Problem as Misfit, type Target } from "./imports.ts";
import { alike, canonical } from "./json.ts";
import { closes } from "./locks.ts";
import type { Back } from "./past.ts";
import { rowOf } from "./schema.ts";
import type { Later, Since } from "./since.ts";
import { type Db, PAGE_MAX, type Params, type SqlRow, type SqlValue } from "./sql.ts";
import { type Actor, type Blueprint, type Collection, type Data, type Field, type Grant, isComputed, isFound, type Row, type Verb } from "./types.ts";

/** One CSV import, or one undo of it, and how far it is. */
export interface Importing {
  id: string;
  tx: string;
  at: string;
  kind: "import" | "undo";
  actor: Actor;
  collection: string;
  /** What was asked for, and what was found out about the file. */
  input: Data;
  reason: string | null;
  state: State;
  /** What is done while it runs: checking, writing, or returning (taking back). At the end: checked (only tried), misfits, done or failed. */
  phase: string;
  total: number | null;
  done: number;
  counts: Counts;
  problems: Misfit[];
  /** The transaction an undo takes back, or the one that takes back an import that broke off. */
  other: string | null;
  cursor: number | null;
  approver: string | null;
  proof: Proof | null;
  error: string | null;
  tries: number;
  finishedAt: string | null;
}
/** What of it is kept as it goes. */
type Progress = Partial<Pick<Importing, "phase" | "total" | "done" | "counts" | "problems" | "cursor" | "tries">>;
const IMPORT_TRIES = 20;

/** Records of an import that are tried before it is taken back. A trial is one step, and nobody else can be served during it. */
const TRY_BACK = 5000;
/** How many records in the way of an undo are looked up to be named. */
const WAYS_TOLD = 20;
/** The first records that could not go back, and why. */
const whyLeft = (left: Misfit[]) => left.slice(0, 100).map(({ record, problem }) => ({ record, problem }));


/** What this needs of the workspace: to write records the way any change does, and to look first. */
export interface Books {
  readonly cold: Cold;
  readonly db: Db;
  readonly blueprint: Blueprint;
  readonly rev: number;
  readonly zone: string;
  time(): Date;
  /** Goes on with the work soon, even if whoever began it hangs up. */
  wake(): void;
  /** Reads the blueprint again, after a transaction was taken back. */
  forget(): void;
  file(actor: Actor, id: string): { name: string };
  readonly changes: Changes;
  /** Whom a change waits for, and why. */
  waitsFor(c: Change): Data;
  /** Someone who wrote earlier, with the role they have now. null when they are no longer a member. */
  asNow(who: Actor): Actor | null;
  readonly people: People;

  // What they may do.
  isOwner(actor: Actor): boolean;
  runsWorkspace(actor: Actor): boolean;
  grants(actor: Actor, collection: string, verb: Verb): Grant[];
  fitting(grants: Grant[], make: (params: Params) => Scope, record?: { collection: string; id: string }): Grant[];
  need(actor: Actor, collection: string, verb: Verb): Grant[];
  readable(actor: Actor, collection: string): Set<string>;
  writable(actor: Actor, collection: string, grants: Grant[], data: Data): Grant[];
  exempt(actor: Actor, subject: string, approver: string | undefined): boolean;
  countWrite(actor: Actor, op?: string, count?: number): void;

  // Reading.
  collection(name: string): Collection;
  /** Whether anything was ever written. */
  used(): boolean;
  raw(collection: string, id: unknown): Row | null;
  select(actor: Actor, collection: string, clause: (params: Params, scope: Scope) => { where: string }): ({ id: string } & Data)[];
  over(collection: string, now: Date, vars?: Record<string, Var>, alias?: string): (params: Params) => Scope;
  holds(condition: string, make: (params: Params) => Scope, record: { collection: string; id: string }): boolean;
  changesIn(tx: string, below: number | undefined, limit: number, among?: string): SqlRow[];

  // Writing.
  write(actor: Actor, op: string, input: Data, options: WriteOptions, fn: (tx: Tx) => Data, approver?: string | null): Data;
  begin(actor: Actor, op: string, reason?: string | null, approver?: string | null): Tx;
  lookup(actor: Actor): Lookup;
  /** What was given for these fields, as they take it, or a refusal. */
  valid(actor: Actor, fields: Record<string, Field>, input: Data): Data;
  cleaned(collection: string, changes: Data, look: Lookup): Data;
  createOne(tx: Tx, collection: string, data: Data, look: Lookup): string;
  put(tx: Tx, collection: string, id: string, before: Row | null, after: Data | null): number;
  enforce(tx: Tx, collection: string, id: string, verb: Verb, grants: Grant[]): void;
  /** Puts a record back to what it was before one change in the journal. */
  weigh(tx: Tx, changes: SqlRow[]): Back[];
  putBack(tx: Tx, back: Back, lost: Data[]): "done" | "way" | "stays" | "there";
  readonly since: Since;
  settle(tx: Tx): unknown;
  /** What a change wrote that looks like something that was there. */
  similarTo(tx: Tx): Pair[];
  commit(tx: Tx): void;
  previewOf(tx: Tx): Data[];
  /** Runs fn and takes everything back. */
  peek<T>(fn: () => T, at?: Date): T;
}

/** What becomes of an import and the undo of one, a batch at a time: queued, tried, asked about, written, taken back. The file itself is read in imports.ts. */
export class Imports {
  private readonly home: Books;
  constructor(home: Books) {
    this.home = home;
  }
  private get db() {
    return this.home.db;
  }

  private read(c: Change): Importing {
    const { op, input } = c.steps[0]!;
    const work = c.work as Required<Progress> & { collection: string };
    return {
      ...work, id: c.id, tx: c.tx, at: c.at, kind: op === "undo" ? "undo" : "import", actor: c.actor, input, reason: c.reason, state: c.state, other: c.other,
      approver: c.decidedBy, proof: c.proof, error: c.error, finishedAt: c.finishedAt,
    };
  }

  /** What ended since, but for what this conversation did itself. */
  since(from: string, work: string): Importing[] {
    return this.home.changes.imported(from, 20).filter((c) => c.actor.work !== work).map((c) => this.read(c)).filter((job) => job.phase === "done");
  }

  private one(id: string): Importing {
    const c = this.home.changes.one(id);
    return c.kind === "import" ? this.read(c) : fail("not_found", `There is no import "${id}"`);
  }

  /** What is due next. */
  next(): Importing | null {
    const c = this.home.changes.due("import", this.home.time().toISOString());
    return c && this.read(c);
  }

  /** Takes down how far it is, and when it goes on. to is where it stands from now on, if that changes. */
  private set(id: string, { phase, total, done, counts, problems, cursor, tries, ...given }: Progress & Patch & { input?: Data }, to?: State) {
    const c = this.home.changes.one(id);
    const { input, ...more } = given;
    const progress = Object.fromEntries(Object.entries({ phase, total, done, counts, problems, cursor, tries }).filter(([, v]) => v !== undefined));
    const values: Patch = { ...more, ...(Object.keys(progress).length ? { work: { ...c.work, ...progress } } : {}), ...(input ? { steps: [{ ...c.steps[0]!, input }] } : {}) };
    if (to) this.home.changes.move(c, to, values);
    else this.home.changes.note(id, values);
  }

  private close(id: string, state: "done" | "failed", phase: string, more: Parameters<Imports["set"]>[1] = {}) {
    this.set(id, { ...more, phase }, state);
  }

  /** Begins one. When a person approved it first, it goes on as the change they approved. */
  private add(tx: Tx, op: "import_csv" | "undo", collection: string, input: Data, phase: string, { total = null, other = null }: { total?: number | null; other?: string | null } = {}): Data {
    const { origin: _, ...actor } = tx.actor;
    const at = tx.now.toISOString();
    const who = { ...actor, work: workOf(tx.actor) } as Actor;
    const work = { phase, collection, total, done: 0, counts: { created: 0, updated: 0, same: 0, misfits: 0 }, problems: [], cursor: null, tries: 0 };
    const values = { kind: "import" as const, actor: who, steps: [{ op, input, who }], work, other, due: at, asker: who, reason: tx.reason };
    const known = tx.of === undefined ? null : this.home.changes.one(tx.of);
    if (known) this.home.changes.move(known, "running", values);
    else this.home.changes.add({ ...values, id: tx.id, state: "running", at, decidedBy: tx.approver, proof: tx.proof ?? null });
    this.home.wake();
    return { change: known?.id ?? tx.id, state: "running" };
  }

  /** Whether they may import into it at all. Every row is checked again when it is written. */
  assert(actor: Actor, collection: string, key?: string, create = true) {
    if (!key || create) this.home.need(actor, collection, "create");
    if (key) this.home.need(actor, collection, "update");
    this.home.collection(collection);
  }

  /** Puts an import in line. The rows are read outside of any transaction, because reading a file takes time. */
  start(actor: Actor, input: Data, options: WriteOptions): Data {
    const { collection, columns, key, data } = input as { collection: string; columns?: Data; key?: string; data?: Data };
    assertShape(input);
    this.assert(actor, collection, key, input.create !== false);
    const { fields } = this.home.collection(collection);
    if (key !== undefined && key !== "id" && !(Object.hasOwn(fields, key) && fields[key]!.unique))
      fail("invalid", `key must be id or a field with unique: true${Object.hasOwn(fields, key) ? `, and ${key} is not unique` : ""}`, `You can use: ${["id", ...Object.entries(fields).filter(([, f]) => f.unique).map(([n]) => n)].join(", ")}`);
    if (columns && key && !Object.values(columns).includes(key)) fail("invalid", `No column goes to the key ${key}`);
    const { name } = this.home.file(actor, String(input.file));
    const preview = options.preview === true;
    const { preview: _, requestId, ...rest } = options;
    // A trial leaves nothing behind that a second call with the same mark could mistake for the real one.
    return this.home.write(actor, "import_csv", input, preview || !requestId ? rest : { ...rest, requestId }, (tx) => {
      if (data) this.fills(actor, collection, Object.keys(data), key, input.create !== false);
      if (data) this.home.valid(actor, Object.fromEntries(Object.keys(data).filter((n) => Object.hasOwn(fields, n)).map((n) => [n, fields[n]!])), data);
      return this.add(tx, "import_csv", collection, { ...input, name, ...(preview ? { preview } : {}) }, "checking");
    });
  }

  actorOf(job: Importing): Actor {
    return this.home.asNow(job.actor) ?? fail("refused", `The one who asked ${this.home.people.out(job.actor)}`);
  }

  /** Whether they may write these fields, before anything is said about their values. Returns those that are filled although only actions change them. */
  private fills(actor: Actor, collection: string, given: string[], key: string | undefined, create: boolean): string[] {
    const { fields } = this.home.collection(collection);
    // Records from before Obanto come with their states and settled amounts. After that, only actions change those.
    const fills = this.home.runsWorkspace(actor) ? given.filter((n) => Object.hasOwn(fields, n) && fields[n]!.locked) : [];
    if (fills.length && key) fail("forbidden", `${fills.join(", ")} can only be filled in new records`, "Only actions change it later. Leave it out of columns, or leave out key when every row is a new record.");
    for (const verb of [...(!key || create ? ["create" as const] : []), ...(key ? ["update" as const] : [])])
      this.home.writable(actor, collection, this.home.need(actor, collection, verb), Object.fromEntries(given.filter((n) => !fills.includes(n)).map((n) => [n, null])));
    return fills;
  }

  /** Counted and understood. From here on only rows can be wrong. */
  counted(id: string, actor: Actor, targets: Target[], found: { total: number } & Data): Importing {
    const { total, ...more } = found;
    const { collection, input } = this.one(id);
    const given = [...targets.map((t) => t.name).filter((n) => n !== "id"), ...Object.keys((input.data as Data | undefined) ?? {})];
    const { key } = input as { key?: string };
    if (targets.some((t) => t.name === "id") && key !== "id") fail("invalid", "Records get their id here. A column of ids only works with key: id, to change records that exist", "Leave it out of columns.");
    if (key && !targets.some((t) => t.name === key)) fail("invalid", `No column goes to the key ${key}`);
    const fields = this.home.collection(collection).fields;
    for (const name of given) if (Object.hasOwn(fields, name) && (isComputed(fields[name]!) || isFound(fields[name]))) fail("invalid", `${name} ${isComputed(fields[name]!) ? "is computed" : "finds its record by itself"} and cannot be imported`, "Leave it out of columns.");
    const fills = this.fills(actor, collection, given, key, input.create !== false);
    if (!key || input.create !== false) {
      const missing = Object.entries(fields).filter(([n, f]) => f.required && f.default === undefined && !given.includes(n)).map(([n]) => n);
      if (missing.length && !key) fail("invalid", `Every new record needs ${missing.join(", ")}, and no column goes there`, "Add it to columns, or give every row the same value with data.");
    }
    this.set(id, { total, input: { ...input, ...more, ...(fills.length ? { fills, ...(this.home.isOwner(actor) || !this.home.used() ? {} : { fillsAsk: true }) } : {}) } });
    return this.one(id);
  }

  progress(id: string, done: number) {
    this.set(id, { done });
  }

  /** The unique field people know a record by, for a reference in a file. null when there is none they can read. */
  handle(actor: Actor, collection: string): string | null {
    const readable = this.home.readable(actor, collection);
    return Object.entries(this.home.blueprint.collections[collection]?.fields ?? {}).find(([n, f]) => f.unique && f.type === "text" && readable.has(n))?.[0] ?? null;
  }

  /** A field that can find one record among many. Without unique: true there is no index, so only in a small collection. */
  findable(actor: Actor, collection: string, name: string): Field {
    const { fields } = this.home.collection(collection);
    const field = Object.hasOwn(fields, name) && this.home.readable(actor, collection).has(name) ? fields[name]! : fail("invalid", `There is no field "${name}" in ${collection}`);
    if (isComputed(field) || !["text", "number", "date", "select"].includes(field.type)) fail("invalid", `${collection}.${name} cannot find a record`, "Use a text, number, date or select field.");
    if (!field.unique && this.db.all(`SELECT 1 FROM ${table(collection)} LIMIT 1 OFFSET 10000`).length) fail("invalid", `${collection} is too large to look through ${name}, which is not unique`, "Give the field unique: true, or use another one.");
    return field;
  }

  /** Looks up everything a batch refers to with one query for each column, whatever the number of rows. */
  private findRefs(actor: Actor, targets: Target[], rows: ImportRow[], known: Memory["refs"]) {
    for (const { name, heading, field, via } of targets) {
      if (!via) continue;
      const many = !!field && "multiple" in field && field.multiple;
      const as = (v: unknown) => `${name}:${JSON.stringify(v)}`;
      const wanted = [...new Set(rows.flatMap((r) => (r.refs[name] ?? []).filter((v) => !known.has(as(v)))))];
      if (wanted.length) {
        for (const v of wanted) known.set(as(v), null);
        const met = new Set<string>();
        for (const found of this.home.select(actor, via.collection, (p, s) => ({ where: `${compile(via.name, s)} IN (SELECT value FROM ${p.each(wanted)})` }))) {
          const at = as(found[via.name]);
          known.set(at, met.has(at) ? "" : found.id);
          met.add(at);
        }
      }
      for (const row of rows) {
        const values = row.refs[name];
        if (!values) continue;
        const ids = values.map((v) => {
          const id = known.get(as(v));
          if (!id) row.problems.push({ line: row.line, column: heading, value: String(v).slice(0, 60), problem: id === "" ? `is the ${via.name} of several records in ${via.collection}` : `is not the ${via.name} of any record in ${via.collection}` });
          return id;
        });
        row.data[name] = many ? ids : ids[0];
      }
    }
  }

  /**
   * Tries or writes one batch. done is null for a trial, which is always taken back.
   * A batch goes in as one. Only when something in it is refused, it goes row by row to find out which.
   */
  rows(job: Importing, actor: Actor, targets: Target[], rows: ImportRow[], memory: Memory, done: number | null): { counts: Counts; problems: Misfit[]; asks: Need[]; shown: Data[]; go: boolean; content: string; unsure: Misfit[]; twins: Twins } {
    const { collection, input } = job;
    const def = this.home.collection(collection);
    const { key, create = true, clear = false } = input as { key?: string; create?: boolean; clear?: boolean };
    const constants = (input.data as Data | undefined) ?? {};
    const headings = new Map(targets.map((t) => [t.name, t.heading]));
    const creates = this.home.grants(actor, collection, "create").length > 0;
    this.findRefs(actor, targets, rows, memory.refs);
    const found = new Map<unknown, Row>();
    if (key) {
      const keys = rows.map((r) => r.key).filter((k) => k !== undefined) as SqlValue[];
      if (key === "id") this.home.cold.back(collection, keys.map(String));
      for (const r of this.db.all(`SELECT ${needsOf([])} FROM ${table(collection)} r WHERE r.deleted_at IS NULL AND ${key === "id" ? "r.id" : column(this.home.blueprint, collection, "r", key)} IN (SELECT value FROM json_each(?))`, JSON.stringify(keys))) {
        const row = rowOf(r);
        found.set(key === "id" ? row.id : row.data[key], row);
      }
    }
    const may = key ? this.home.need(actor, collection, "update") : [];
    // A number the workspace gives itself, such as the next one of a series, starts again with every batch of a trial, since each is taken back.
    const given = new Set([...targets.map((t) => t.name), ...Object.keys(constants)]);
    const uniques = done === null ? [...Object.entries(def.fields).filter(([, f]) => f.unique).map(([n]) => [n]), ...(def.unique ?? []).flatMap((u) => (Array.isArray(u) ? [u] : u.where ? [] : [u.fields]))].filter((set) => set.some((n) => given.has(n))) : [];

    const one = (tx: Tx, row: ImportRow, look: Lookup): "created" | "updated" | "same" => {
      const old = key ? found.get(row.key) : undefined;
      if (key && row.key === undefined) return fail("invalid", `${headings.get(key)} is empty, and it is the key`);
      if (!old) {
        if (key === "id") return fail("not_found", `There is no "${String(row.key)}" in ${collection}`);
        if (key && (!create || !creates)) return fail("not_found", `There is no record with this ${headings.get(key)}`);
        this.home.createOne(tx, collection, { ...constants, ...row.data }, look);
        return "created";
      }
      const grants = this.home.fitting(may, this.home.over(collection, tx.now, { actor: actorVar(actor) }), { collection, id: old.id });
      if (!grants.length) return fail("forbidden", `You may not change the record with this ${headings.get(key!)}`);
      const clean = this.home.cleaned(collection, { ...constants, ...row.data, ...(clear ? Object.fromEntries(row.blank.map((n) => [n, null])) : {}) }, look);
      // A file shows less than the record holds, such as seconds and spaces. What reads the same in a file is no change.
      const changed = Object.entries(clean).filter(([n, v]) => !alike(v, old.data[n]) && plain(cellText(def.fields[n], v, this.home.zone)) !== plain(cellText(def.fields[n], old.data[n], this.home.zone)));
      if (!changed.length) return "same";
      this.home.put(tx, collection, old.id, old, { ...old.data, ...Object.fromEntries(changed) });
      this.home.enforce(tx, collection, old.id, "update", grants);
      return "updated";
    };

    const problems = rows.flatMap((r) => r.problems);
    const good = rows.filter((r) => !r.problems.length);
    // Both trials, the one before a person is asked and the one after, count from the same moment, so they only differ when something changed.
    const trial = done === null;
    const attempt = (careful: boolean) => {
      const tx: Tx = { ...this.home.begin(actor, "import_csv", job.reason, job.approver), id: job.tx, ...(trial ? { now: new Date(job.at) } : {}), ...(job.proof ? { proof: job.proof } : {}), quiet: !input.hooks, silent: !input.hooks, fills: (input.fills as string[] | undefined) ?? [] };
      if (input.fillsAsk && !job.approver) tx.asks.push({ why: `fills ${tx.fills!.join(", ")} in ${collection}, which only actions change otherwise` });
      const look = this.home.lookup(actor);
      const counts: Counts = { created: 0, updated: 0, same: 0, misfits: 0 };
      const misfits: Misfit[] = [];
      const met: [string, number][] = [];
      const unsure: Misfit[] = [];
      const lines = new Map<string, number>();
      const fresh = (part: Tx, line: number) => {
        for (const { collection: at, after } of part.entries.values())
          for (const names of after && at === collection ? uniques : []) {
            const values = names.map((n) => after![n] ?? null);
            if (values.some((v) => v === null || v === "")) continue;
            const mark = JSON.stringify([names, values]);
            const before = memory.seen.get(mark);
            if (before !== undefined) fail("refused", `The same ${names.map((n) => headings.get(n) ?? n).join(" and ")} is on line ${before}, and it must be unique`);
            met.push([mark, line]);
          }
      };
      for (const row of good) {
        const part = this.partOf(tx);
        const count = met.length;
        try {
          const kind = careful
            ? this.db.tx(() => {
                const kind = one(part, row, look);
                fresh(part, row.line);
                this.home.settle(part);
                return kind;
              })
            : one(part, row, look);
          if (!careful) fresh(part, row.line);
          counts[kind]++;
          for (const e of part.entries.values()) if (e.collection === collection) lines.set(e.record, row.line);
          this.join(tx, part);
        } catch (e) {
          if (!careful || !(e instanceof ObantoError)) throw e;
          met.length = count;
          // Such as stock that a batch before this one would have brought in. The import itself sees it.
          if (trial && memory.position && e.tables?.includes(table(collection))) {
            unsure.push(...this.misfit(e, row, targets));
            counts[key && found.has(row.key) ? "updated" : "created"]++;
            continue;
          }
          misfits.push(...this.misfit(e, row, targets));
          counts.misfits++;
        }
      }
      if (!careful) this.home.settle(tx);
      const twins = trial && !input.preview ? noTwins() : twinsOf(this.home.similarTo(tx), lines, trial);
      return { tx, counts, misfits, met, unsure, twins, content: trial ? this.contentOf(changesOf(tx)) : "" };
    };
    const run = (slow: boolean): ReturnType<typeof attempt> => {
      let out!: ReturnType<typeof attempt>;
      try {
        this.db.tx(() => {
          out = attempt(slow);
          if (trial) throw new Undone();
          if (job.approver && input.design !== this.home.rev) fail("conflict", "The blueprint changed while this ran, so the result would differ from what was approved");
          const { tx, counts, twins } = out;
          if (tx.asks.length) fail("conflict", "The data changed after the trial, and now a person has to approve this");
          counts.misfits += rows.length - good.length;
          if (counts.misfits && !input.skip) throw new Undone();
          this.home.commit(tx);
          const { counts: before, input: known } = this.one(job.id);
          this.set(job.id, { done, ...(twins.rows ? { input: { ...known, similar: joined((known.similar as Twins | undefined) ?? noTwins(), twins) } } : {}), tries: 0, counts: Object.fromEntries(Object.entries(before).map(([n, v]) => [n, v + counts[n as keyof Counts]])) as unknown as Counts });
        });
      } catch (e) {
        this.home.forget();
        if (!(e instanceof Undone)) throw e;
      }
      return out;
    };
    const out = this.orSlowly(run);
    const { tx, counts, misfits, met } = out;
    if (trial) counts.misfits += rows.length - good.length;
    for (const [mark, line] of met) memory.seen.set(mark, line);
    const all = [...problems, ...misfits].sort((a, b) => a.line - b.line);
    const go = trial || !counts.misfits || !!input.skip;
    const { content } = out;
    if (!go) this.breakOff(job.id, `Line ${all[0]!.line} does not fit: ${all[0]!.problem}`);
    return { counts, problems: all, asks: tx.asks, shown: trial ? this.home.previewOf({ ...tx, entries: new Map([...tx.entries].slice(0, 5)) }) : [], go, content, unsure: out.unsure, twins: out.twins };
  }

  /** What a batch would write, in short, to compare it with what a person approved. Only the ids of new records differ each time. */
  private contentOf(entries: Entry[]): string {
    return sha256(canonical(entries.map((e) => [e.before ? e.record : null, e.after])));
  }

  /** One line of many, which can be taken back without the others. What breaks a rule is refused here, whatever was broken before. */
  private partOf = ({ borne: _, ...tx }: Tx): Tx => ({ ...tx, broken: [], still: new Map(), entries: new Map(), fresh: new Set(), loose: [], linked: new Map(), unjudged: new Set(), opened: new Map(tx.opened), stayed: new Map(), events: [], last: [] });

  private join(tx: Tx, part: Tx) {
    for (const [key, e] of part.entries) {
      const known = tx.entries.get(key);
      tx.entries.set(key, known ? { ...e, before: known.before } : e);
      if (part.fresh.has(key)) tx.fresh.add(key);
    }
    tx.loose.push(...part.loose);
    for (const key of part.unjudged) tx.unjudged.add(key);
    for (const [key, by] of part.opened) tx.opened.set(key, by);
    for (const [collection, ids] of part.stayed) add(tx.stayed, collection, ids);
    tx.events.push(...part.events);
    tx.last.push(...part.last);
  }

  /** All at once, or one by one when something is refused. */
  private orSlowly<T>(run: (slow: boolean) => T): T {
    try {
      return run(false);
    } catch (e) {
      if (!(e instanceof ObantoError) || e.code === "internal") throw e;
      return run(true);
    }
  }

  /** What a refusal says about one line, with the headings of the file instead of the names of the fields. */
  private misfit(e: ObantoError, row: ImportRow, targets: Target[]): Misfit[] {
    const details = Array.isArray(e.details) ? (e.details as { field?: string; message?: string }[]).filter((d) => d?.field && d.message) : [];
    if (!details.length) return [{ line: row.line, problem: e.message }];
    return details.map(({ field, message }) => {
      const name = field!.replace(/[[.].*$/, "");
      const value = row.data[name];
      const target = targets.find((t) => t.name === name);
      // Names stand in a file more often than ids.
      const byId = target?.field?.type === "ref" && !target.via && value ? `. This column is read as ids. To find the record by one of its fields, map it to ${name}.<field>` : "";
      return { line: row.line, column: target?.heading ?? name, ...(value === undefined || value === null ? {} : { value: String(value).slice(0, 60) }), problem: `${message!}${byId}` };
    });
  }

  /** The trial is over. Decides whether anything is written, and whether a person has to say yes first. */
  tried(id: string, { counts, problems, unsure, asks, shown, content, twins }: { counts: Counts; problems: Misfit[]; unsure: Misfit[]; twins: Twins; asks: Need[]; shown: Data[]; content: string }, stopped: boolean) {
    const job = this.one(id);
    const { input } = job;
    const actor = this.actorOf(job);
    if (counts.misfits && !input.skip) return this.close(id, "failed", "misfits", { counts, problems, ...(stopped ? { error: `Stopped looking after ${counts.misfits} rows that do not fit` } : {}) });
    if (input.preview) return this.close(id, "done", "checked", { counts, problems, input: { ...input, ...(unsure.length ? { unsure } : {}), ...(twins.rows ? { similar: twins } : {}), ...(asks.length ? { asks: reasons(asks) } : {}) } });
    if (job.approver && (!alike(input.tried, counts) || input.content !== content || input.design !== this.home.rev)) return this.close(id, "failed", "failed", { error: "The data changed after this was asked, so the result would differ from what was approved" });
    if (!counts.created && !counts.updated) return this.close(id, "done", "done", { counts, problems });
    this.db.tx(() => {
      if (asks.length && !job.approver) {
        const { name } = input;
        this.home.write(actor, "import_csv", input, job.reason ? { reason: job.reason } : {}, (tx) => {
          tx.of = id;
          tx.asks.push(...asks);
          tx.subjects.add(job.collection);
          tx.shown.push({ imported: { file: name, collection: job.collection, ...counts, ...(input.fills ? { locked: input.fills } : {}) } }, ...shown);
          return {};
        });
        return this.set(id, { phase: "waiting", counts, problems, input: { ...input, tried: counts, content, design: this.home.rev } });
      }
      // The call itself was the first.
      const writes = Math.ceil(job.total! / PAGE_MAX) - 1;
      if (writes && !job.approver) this.home.countWrite(actor, "import_csv", writes);
      this.set(id, { phase: "writing", done: 0, problems, input: { ...input, tried: counts, design: this.home.rev }, counts: { created: 0, updated: 0, same: 0, misfits: 0 } });
    });
  }

  /** A person said yes to what was tried. It is tried once more, because time has gone by. */
  approved(tx: Tx, c: Change): Data {
    this.set(c.id, { phase: "checking", done: 0, decidedBy: tx.approver, proof: tx.proof ?? null, due: tx.now.toISOString() }, "running");
    this.home.wake();
    return { change: c.id, state: "running", message: "It runs now. Call changes with its id and wait to hear how it ends." };
  }

  end(id: string) {
    this.close(id, "done", "done");
  }

  /** Stops, and takes back what was already written. */
  private breakOff(id: string, error: string) {
    const { done } = this.one(id);
    if (!done) return this.close(id, "failed", "failed", { error });
    this.set(id, { phase: "returning", error, other: newId("tx", this.home.time().getTime()), due: this.home.time().toISOString() });
  }

  /** A refusal ends an import. Anything else, such as a store that does not answer, is tried again for a while. */
  troubled(id: string, e: unknown) {
    this.home.forget();
    const { phase, tries } = this.one(id);
    const refused = e instanceof ObantoError && e.code !== "internal";
    const error = refused ? [e.message, e.hint].filter(Boolean).join(". ") : "Something went wrong inside Obanto";
    if (!refused && tries < IMPORT_TRIES) return this.set(id, { tries: tries + 1, due: new Date(this.home.time().getTime() + Math.min(60, 2 ** tries) * 1000).toISOString() });
    if (phase === "writing") this.breakOff(id, error);
    else this.close(id, "failed", "failed", { error });
  }

  /**
   * An import that only the journal knows, because it came from a workspace that an earlier version moved without it. It may be just as large, so it goes
   * back the same way. The same for the undo of one.
   */
  unknown(tx: string): Change | undefined {
    const row = this.db.all(`SELECT op, at, actor, collection FROM journal j WHERE tx = ? AND collection IS NOT NULL
      AND (op = 'import_csv' OR (op = 'undo' AND EXISTS (SELECT 1 FROM journal i WHERE i.tx = j.undoes AND i.op = 'import_csv'))) LIMIT 1`, tx)[0];
    if (!row) return undefined;
    const actor = { id: String(row.actor) } as Actor;
    return {
      id: tx, tx, kind: "import", state: "done", at: String(row.at), actor, steps: [{ op: String(row.op), input: {}, who: actor }],
      work: { phase: "done", collection: row.collection, total: null, done: 0, counts: { created: 0, updated: 0, same: 0, misfits: 0 }, problems: [], cursor: null, tries: 0 },
    } as unknown as Change;
  }

  /** The workspace moved here while these were going on. Where it came from they go on. Here they would write what was written there, so they end. */
  moved() {
    for (const c of this.home.changes.under("import")) {
      const { phase } = this.read(c);
      // Taking back needs nothing but the journal, and goes on.
      if (phase === "returning") continue;
      const error = "The workspace moved while this was going on. Import the file again";
      if (phase === "writing") this.breakOff(c.id, error);
      else this.close(c.id, "failed", "failed", { error });
    }
  }

  /** Undoing an import takes as long as the import, so it goes the same way, a batch at a time. */
  giveBack(tx: Tx, c: Change, leave: boolean): Data {
    const job = this.read(c);
    if (job.state !== "done") return fail("conflict", "This import has not ended yet", "Wait for it with changes, then undo it.");
    if (!this.home.blueprint.collections[job.collection]) return fail("refused", `The blueprint no longer has the collection "${job.collection}"`);
    const total = Number(this.db.all(`SELECT count(*) n FROM journal j WHERE j.tx = ? AND ${LAST_IN_TX}`, job.tx)[0]!.n);
    if (!total) return fail("not_found", "This import changed nothing");
    // Only what was written again, or closed, needs a closer look.
    const again = ` AND EXISTS (SELECT 1 FROM ${table(job.collection)} r WHERE r.id = j.record AND j.collection = '${job.collection}' AND (r.version != j.version${closes(this.home.blueprint, job.collection) ? " OR r.kept IS NOT NULL" : ""}))`;
    const ways: Later[] = [];
    let [changed, there] = [0, 0];
    for (let below = Number.MAX_SAFE_INTEGER, rows; (rows = this.home.changesIn(job.tx, below, BATCH, again)).length; below = Number(rows.at(-1)!.seq))
      for (const { way, there: back } of this.home.weigh({ ...tx, undoes: job.tx, unloads: true }, rows)) {
        if (back) there++;
        if (way && ++changed <= WAYS_TOLD) ways.push(way);
      }
    if (there === total) return fail("conflict", "It was undone already, or is as it was before");
    if (changed + there === total || (changed && !leave))
      return fail("conflict", `${changed} of ${total} records have changed since in what this wrote, or are closed`,
        changed + there === total ? "Undo the newer changes first, or correct them with update." : `leaveChanged: true takes back the other ${total - changed - there} and leaves these. Or undo the newer changes first.`,
        { inTheWay: this.home.since.told(tx.actor, ways), records: changed, free: total - changed - there });
    tx.subjects.add(job.collection);
    if (!tx.approver) {
      const { asks, ...trial } = this.tryBack(tx, job.tx, total);
      tx.asks.push(...asks);
      tx.shown.push({ imported: { file: job.input.name, collection: job.collection, ...trial } });
    }
    return this.add(tx, "undo", job.collection, { change: job.id, name: job.input.name }, "returning", { other: job.tx, total });
  }

  /**
   * What taking back an import would do and what a person has to say first. It happens in batches later, when nobody can be asked any more,
   * so the same batches run now and are thrown away. Of a very long import only the newest records are tried, and the rest asks wherever a confirmation could apply.
   */
  private tryBack(tx: Tx, imported: string, total: number): Data & { asks: Need[] } {
    const asks: Need[] = [];
    const left: Misfit[] = [];
    let [tried, below] = [0, Number.MAX_SAFE_INTEGER];
    this.home.peek(() => {
      while (tried < Math.min(total, TRY_BACK)) {
        const rows = this.home.changesIn(imported, below, BATCH);
        this.orSlowly((slow) => this.db.tx(() => {
          const trial: Tx = { ...this.partOf(tx), asks: [], was: new Map(), id: newId("tx", tx.now.getTime()), undoes: imported, unloads: true };
          left.push(...this.takeBack(trial, rows, slow, false));
          asks.push(...trial.asks);
        }));
        tried += rows.length;
        below = Number(rows.at(-1)!.seq);
      }
    });
    return {
      returned: tried - left.length, ...(tried < total ? { tried, of: total } : {}), ...(left.length ? { left: left.length, problems: whyLeft(left) } : {}),
      asks: distinct([...asks, ...(tried < total ? this.asksPossible(tx.actor, imported) : [])]),
    };
  }

  /** Every confirmation that taking this back could need. */
  private asksPossible(actor: Actor, imported: string): Need[] {
    const verbs = this.db.all(`SELECT DISTINCT collection, CASE WHEN before IS NULL THEN 'delete' WHEN after IS NULL THEN 'create' ELSE 'update' END AS verb FROM journal WHERE tx = ?`, imported);
    return verbs.flatMap((r) => {
      const [collection, verb] = [String(r.collection), String(r.verb) as Verb & "create"];
      const ask = this.home.blueprint.collections[collection]?.ask?.[verb];
      const approver = this.home.blueprint.collections[collection]?.approver;
      // Whoever would decide each of them is not looked up for so many.
      return !ask || this.home.exempt(actor, collection, approver) ? [] : [{ why: `${verb} in ${collection}${typeof ask === "string" ? ` (${ask})` : ""}`, ...(approver ? { by: null } : {}) }];
    });
  }

  /** Puts back what these rows of the journal changed. slow goes one by one and leaves what cannot go back. answered refuses what a person would have to be asked about now. */
  private takeBack(tx: Tx, rows: SqlRow[], slow: boolean, answered: boolean): Misfit[] {
    const left: Misfit[] = [];
    const back = (part: Tx, one: Back) => {
      if (this.home.putBack(part, one, []) === "way") fail("conflict", one.way!.closed ? "It is closed" : "It has changed since in what this wrote");
    };
    const backs = this.home.weigh(tx, rows);
    if (!slow) {
      for (const one of backs) back(tx, one);
      this.home.settle(tx);
      return left;
    }
    for (const one of backs) {
      const part = { ...this.partOf(tx), asks: [] as Need[] };
      try {
        this.db.tx(() => {
          back(part, one);
          this.home.settle(part);
          if (answered && part.asks.length) fail("refused", `A person has to approve this now: ${reasons(part.asks).join(", ")}`);
        });
        this.join(tx, part);
        tx.asks.push(...part.asks);
      } catch (e) {
        if (!(e instanceof ObantoError)) throw e;
        left.push({ line: 0, record: one.id, problem: e.message });
      }
    }
    return left;
  }

  /** Takes back one batch, the newest first. true while there is more. What others have used or changed since stays, and is listed. */
  goBack(id: string): boolean {
    const job = this.one(id);
    if (job.phase !== "returning") return false;
    const undo = job.kind === "undo";
    const [from, as] = undo ? [job.other!, job.tx] : [job.tx, job.other!];
    const rows = this.home.changesIn(from, job.cursor ?? undefined, BATCH);
    if (!rows.length) {
      this.close(id, undo ? "done" : "failed", undo ? "done" : "failed");
      return false;
    }
    const actor = this.actorOf(job);
    this.orSlowly((slow) => this.db.tx(() => {
      const tx: Tx = { ...this.home.begin(actor, "undo", undo ? job.reason : "The import broke off", job.approver), id: as, undoes: from, unloads: true, ...(job.proof ? { proof: job.proof } : {}) };
      const left = this.takeBack(tx, rows, slow, undo && !job.approver);
      tx.silent = true;
      // What broke off was never whole. Nobody is asked whether it may go.
      if (!undo) tx.asks.length = 0;
      this.home.commit(tx);
      const { counts, problems } = job;
      this.set(id, {
        cursor: Number(rows.at(-1)!.seq), done: undo ? job.done + rows.length : job.done, tries: 0,
        ...(undo ? { counts: { ...counts, updated: counts.updated + tx.entries.size, misfits: counts.misfits + left.length } } : {}), problems: [...problems, ...left].slice(0, 100),
      });
    }));
    return true;
  }

  /** How far it is, and what became of it, for whoever began it and those who run the workspace. */
  part(actor: Actor, c: Change): Data | null {
    const job = this.read(c);
    if (job.actor.id !== actor.id && !this.home.runsWorkspace(actor)) return null;
    const { state, phase, counts, input, total, done, error, problems, collection } = job;
    const base = { state, collection, ...(input.name ? { file: input.name } : {}) };
    const doing = state === "running" ? { doing: phase === "returning" ? "taking back" : phase, done, ...(error ? { because: error } : {}) } : {};
    if (job.kind === "undo") {
      const { updated: returned, misfits: left } = counts;
      return { ...base, ...doing, undoes: job.other, returned, ...(state === "running" ? { of: total } : {}), ...(left ? { left, problems: whyLeft(problems) } : {}), ...(state !== "running" && error ? { because: error } : {}) };
    }
    if (state === "running") return { ...base, ...doing, rows: total };
    if (state === "declined" || state === "withdrawn") return { ...base, message: "Nothing changed." };
    // An import sets nothing off unless told to. Whoever counts on it, such as for a bill with every order, has to hear that.
    const silent = input.hooks ? [] : Object.entries(this.home.blueprint.when ?? {}).filter(([, { on }]) => [on].flat().some((event) => (event === `${collection}.create` && counts.created) || (event === `${collection}.update` && counts.updated))).map(([name]) => name);
    const seen = {
      ...(silent.length ? { notRun: silent, aboutNotRun: `These entries of when do not run for what is imported. If they should, ${phase === "done" ? "take the import back and send it again" : "send it again"} with hooks: true, which also sends the messages of hooks.` } : {}),
      created: counts.created, updated: counts.updated, ...(counts.same ? { unchanged: counts.same } : {}), ...(counts.misfits ? { misfits: counts.misfits } : {}),
      ...(problems.length ? { problems } : {}),
      ...((input.ignored as string[] | undefined)?.length ? { ignoredColumns: input.ignored } : {}),
      ...(Object.keys((input.locked as Data | undefined) ?? {}).length ? { lockedColumns: input.locked, about: "Usually only actions write the fields in lockedColumns, so those columns were left out. To bring them into new records, name every column in columns. A person then approves it once." } : {}),
      ...(phase === "checked" && input.unsure ? { unsure: input.unsure, aboutUnsure: "These rows break a rule only without the rows far above them, which a trial does not keep. The import itself checks them in order, and takes everything back if one does not fit." } : {}),
      ...(input.similar ? toldTwins(input.similar as Twins) : {}),
      ...(input.used ? { columns: input.used } : {}),
    };
    if (state === "waiting") return { ...base, ...seen, message: "Every row was tried and nothing has changed yet. This waits for a person to approve it, and then runs." };
    if (phase === "misfits") return { ...base, rows: total, ...seen, misfits: counts.misfits, ...(error ? { stopped: error } : {}), message: "Nothing was saved. Correct the file, columns or the settings and try again, or pass skip: true to bring in the rows that fit." };
    if (state === "failed") return { ...base, because: error, ...(problems.length ? { problems } : {}), message: "Nothing is left of it." };
    if (phase === "checked") return { ...base, preview: true, rows: total, ...seen, ...(input.asks ? { needsApproval: input.asks } : {}), message: "Nothing has changed. This is what it would do." };
    return { ...base, rows: total, ...seen };
  }

  /** The same as an answer to whoever began it. */
  status(actor: Actor, id: string): Data {
    const c = this.home.changes.one(id);
    const part = (c.kind === "import" && this.part(actor, c)) || fail("not_found", `There is no import "${id}"`);
    return { change: c.id, ...(c.state === "waiting" ? this.home.waitsFor(c) : {}), ...(c.note ? { note: c.note } : {}), ...part };
  }
}
