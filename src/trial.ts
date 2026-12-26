import { SYSTEM_ACTOR } from "./actors.ts";
import type { Tx, WriteOptions } from "./change.ts";
import type { About, Erased, Guest, Part } from "./copy.ts";
import type { Design } from "./design.ts";
import { type ErrorCode, fail, ObantoError, type Say } from "./errors.ts";
import { pathsOf, SYSTEM_COLUMNS, table } from "./expr.ts";
import { newId, newSecret } from "./ids.ts";
import { closes } from "./locks.ts";
import { type Clash, merge, moves, type Rename } from "./merge.ts";
import type { People } from "./people.ts";
import type { Reads } from "./reads.ts";
import { renamesSince } from "./rewind.ts";
import { mentions } from "./shelf.ts";
import { type Db, namedBefore, PAGE_MAX, recall, remember, type SqlRow } from "./sql.ts";
import { DAY } from "./time.ts";
import type { Actor, Blueprint, Data, Field } from "./types.ts";

/**
 * A trial: a second workspace with the same records, in which people and AIs work under changed rules for a while. Afterwards the change of the blueprint
 * comes over, or nothing does, and the copy goes. This is the side of the real workspace. It makes the copy, passes on what is to be done in it, takes the
 * blueprint back and clears it away. What the copy does itself: copy.ts.
 *
 * Nobody signs in to a copy. Whoever is known here is known there, so there are no keys to hand out or to forget, and somebody shut out here is shut out
 * there. What may not be got around through a copy stays one with this workspace: what somebody read there counts here, and what is erased here goes there.
 */

/** Where a copy lives. Whoever runs the workspace gives such a place for each name. What it is told and answers is JSON. */
export interface Room {
  hear(message: string): Promise<string>;
  end(): Promise<void>;
  /** Does what is due in the copy, where it does not wake by itself. */
  work?(): Promise<void>;
}

interface Running extends About {
  by: string;
  /** The last number of the journal when it began. */
  seq: number;
  /** Fields whose contents stayed out of the copy, as collection.field. */
  blank: string[];
  state: "copying" | "ready";
  /** How far the copying is: which step, and the last row of it. */
  step: number;
  row: number;
  /** The last row of files that went over. */
  files: number;
  /** What the archive had when it began. When that changes on the way, the totals would not fit. */
  cold: string;
  /** Something was erased after this number of the journal, and the copy has to hear of it. */
  erased?: number;
  /** Who makes the copy, and until when nobody else goes on with it. On a computer, the command line and a running workspace share the data. */
  maker?: { id: string; until: number };
  /** Its end was moved, and the copy does not know yet. */
  moved?: boolean;
}

/** What this needs of the workspace. */
export interface Stead {
  readonly db: Db;
  readonly blueprint: Blueprint;
  readonly rev: number;
  /** What is noted of the trial that goes on. Asked with every operation, so it is read along with the blueprint. */
  readonly trying: string | null;
  readAgain(): void;
  readonly base: string;
  readonly design: Design;
  readonly reads: Reads;
  readonly people: People;
  time(): Date;
  wake(): void;
  runsWorkspace(actor: Actor): boolean;
  write(actor: Actor, op: string, input: Data, options: WriteOptions, fn: (tx: Tx) => Data, approver?: string | null): Data;
  begin(actor: Actor, op: string, reason?: string | null, approver?: string | null): Tx;
  commit(tx: Tx): void;
  tell(about: string, text: string): void;
  settled(about: string): void;
}

const DAYS = 30;
const DAYS_MAX = 90;
/** How much goes over at once, in characters. */
const LOAD = 1_000_000;
/** After something went wrong, the next try waits this long. */
const REST_MS = 60_000;
/** Whoever makes the copy has it for this long, and again with every step. */
const HOLD_MS = 20_000;
/** This long before the end, whoever works here hears that the rules tried would be lost. */
const SOON = 3 * DAY;

export class Trial {
  private readonly home: Stead;
  constructor(home: Stead) {
    this.home = home;
  }
  /** Gives the room of a copy by its name. null where there is no place for one. */
  place: ((token: string) => Room) | null = null;
  private going: Promise<void> | null = null;
  private rested = 0;
  private readonly me = newId("mk");

  private get db() {
    return this.home.db;
  }

  // ---- What is known of it ----

  private get running(): Running | null {
    return JSON.parse(this.home.trying ?? "null") as Running | null;
  }
  /** The one that goes on. */
  private get current(): Running | null {
    const t = this.running;
    return t && Date.parse(t.until) > this.home.time().getTime() ? t : null;
  }
  get on() {
    return this.current !== null;
  }
  /** Whether records are on their way, and must not go to the archive meanwhile. */
  get copying() {
    return this.running?.state === "copying";
  }
  private set running(t: Running | null) {
    if (t) remember(this.db, "trial", JSON.stringify(t));
    else this.db.all("DELETE FROM meta WHERE key = 'trial'");
    this.home.readAgain();
  }
  private note(token: string, change: Partial<Running>) {
    const t = this.running;
    if (t?.token === token) this.running = { ...t, ...change };
  }
  private get over(): string[] {
    return JSON.parse(recall(this.db, "trials_over") ?? "[]") as string[];
  }
  private set over(tokens: string[]) {
    if (tokens.length) remember(this.db, "trials_over", JSON.stringify(tokens));
    else this.db.all("DELETE FROM meta WHERE key = 'trials_over'");
  }
  private get last() {
    return Number(this.db.all("SELECT max(seq) n FROM journal")[0]?.n ?? 0);
  }
  private get archive() {
    return String(this.db.all("SELECT group_concat(id || length(out) || coalesce(back, ''), ' ') AS a FROM (SELECT * FROM cold ORDER BY id)")[0]?.a ?? "");
  }

  nextWake(): number | null {
    const t = this.running;
    const now = this.home.time().getTime();
    if (!this.place || (!t && !this.over.length)) return null;
    const next = !t || this.over.length || t.state === "copying" || t.erased !== undefined || t.moved ? now : Math.max(now, Date.parse(t.until));
    return Math.max(next, this.rested);
  }

  // ---- Beginning and ending ----

  start(actor: Actor, input: Data, options: WriteOptions): Data {
    if (!this.home.runsWorkspace(actor)) fail("forbidden", "You may not start a trial");
    if (!this.place) fail("refused", "There is no place for a copy here", "Start it through the running workspace or the command line.");
    const { days, blank } = input as { days?: number; blank?: string[] };
    if (days !== undefined && (days < 1 || days > DAYS_MAX)) fail("invalid", `days is 1 to ${DAYS_MAX}`);
    return this.home.write(actor, "start_trial", input, options, (tx) => {
      const until = new Date(tx.now.getTime() + (days ?? DAYS) * DAY).toISOString();
      const there = this.current;
      if (there) {
        if (days === undefined || blank) return fail("refused", `There is a trial already, until ${there.until}`, "Work in it with in_trial, or end it with end_trial first. days alone moves its end.");
        this.note(there.token, { until, moved: true });
        this.home.settled("trial");
        tx.notes.push({ trial: { until } });
        return { trial: { since: there.since, until } };
      }
      if (!this.home.rev) return fail("refused", "There is nothing to try yet", "Make a blueprint with apply first.");
      const fields = this.blankable(blank ?? []);
      const archived = Number(this.db.all("SELECT coalesce(sum(count - json_array_length(out)), 0) n FROM cold WHERE back IS NULL")[0]!.n);
      this.begin({ since: tx.now.toISOString(), until, by: actor.id, blank: fields });
      tx.notes.push({ trial: { since: tx.now.toISOString(), until, ...(fields.length ? { blank: fields } : {}) } });
      return {
        trial: { since: tx.now.toISOString(), until, ...(fields.length ? { blank: fields } : {}) },
        ...(archived ? { leftOut: `${archived} records in the archive are not in the copy. Its totals count them all the same.` } : {}),
      };
    });
  }

  /** Every copy has a name of its own, so that nothing of an earlier one can be in it. */
  private begin(t: Pick<Running, "since" | "until" | "by" | "blank">) {
    const old = this.running;
    if (old) this.over = [...this.over, old.token];
    const next: Running = { ...t, token: newSecret("t").toLowerCase().replace(/\W/g, ""), rev: this.home.rev, seq: this.last, cold: this.archive, state: "copying", step: -1, row: 0, files: 0 };
    this.running = next;
    this.listen(true);
    this.home.settled("trial");
    this.home.wake();
  }
  /** Begins anew, because what was copied so far does not fit any more. */
  again() {
    // A database that went back to while a copy was being made still listens, though nobody waits for it now.
    this.listen(false);
    const t = this.running;
    // The journal may have gone back behind where it was then.
    if (t) this.note(t.token, { seq: Math.min(t.seq, this.last) });
    if (t?.state === "copying") this.db.tx(() => this.begin(t));
  }

  /** While records go over page by page, others go on writing. Triggers note which, whatever writes them, and those go over once more at the end. */
  private listen(on: boolean) {
    for (const { name } of this.db.all("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 't:%'")) this.db.all(`DROP TRIGGER "${name}"`);
    this.db.all("DELETE FROM touched");
    if (on) for (const c of Object.keys(this.home.blueprint.collections))
      for (const [what, row] of [["INSERT", "new"], ["UPDATE", "new"], ["DELETE", "old"]] as const)
        this.db.all(`CREATE TRIGGER "t:${c}:${what}" AFTER ${what} ON ${table(c)} BEGIN INSERT INTO touched(collection, id) VALUES('${c}', ${row}.id); END`);
  }

  private blankable(names: string[]): string[] {
    for (const path of names) {
      const [collection = "", name = ""] = path.split(".");
      const c = Object.hasOwn(this.home.blueprint.collections, collection) ? this.home.blueprint.collections[collection]! : null;
      const field = c && Object.hasOwn(c.fields, name) ? c.fields[name]! : fail("invalid", `blank: there is no field "${path}"`, 'Write them as in ["customers.name", "customers.tel"].');
      if (field.type === "formula" || field.type === "rollup" || (field.type === "ref" && field.match)) fail("invalid", `blank: ${path} is computed`, "Leave out the fields it is computed from.");
      if (field.required && !worded(field)) fail("invalid", `blank: ${path} is required, and only a text can be replaced`, "Leave it in, or stop requiring it first.");
    }
    return [...new Set(names)];
  }

  /** end_trial. What the copy knows and this one does not comes along in the answer, since it is gone afterwards. */
  async end(actor: Actor, input: Data, options: WriteOptions): Promise<Data> {
    if (!this.home.runsWorkspace(actor)) fail("forbidden", "You may not end the trial");
    const t = this.current ?? fail("not_found", "There is no trial");
    const left = t.state === "ready" ? await this.differences().catch(gently) : {};
    const done = this.home.write(actor, "end_trial", input, options, (tx) => {
      if (this.running?.token !== t.token) return fail("conflict", "The trial ended meanwhile");
      this.close(tx, t);
      return { ended: true, ...left };
    });
    if (!options.preview) await this.within(this.go(), 5);
    return done;
  }

  private close(tx: Tx, t: Running) {
    this.over = [...this.over, t.token];
    this.running = null;
    if (t.state === "copying") this.listen(false);
    this.home.settled("trial");
    tx.notes.push({ trial: { since: t.since, ended: tx.now.toISOString() } });
    this.home.wake();
  }

  // ---- Its work, a little at a time ----

  /** Goes on with whatever is open: copying, erasing there what was erased here, clearing away what is over. One at a time. */
  go(seconds = 10): Promise<void> {
    return (this.going ??= this.round(Date.now() + seconds * 1000).then(() => {}, (e: unknown) => {
      console.error(e);
      this.rested = this.home.time().getTime() + REST_MS;
    }).finally(() => { this.going = null; }));
  }
  private within = (work: Promise<unknown>, seconds: number) => {
    let timer: ReturnType<typeof setTimeout>;
    return Promise.race([work, new Promise((r) => { timer = setTimeout(r, seconds * 1000); })]).finally(() => clearTimeout(timer));
  };

  private async round(until: number): Promise<void> {
    if (!this.place || this.home.time().getTime() < this.rested) return;
    for (const token of this.over) {
      await this.place(token).end();
      this.over = this.over.filter((other) => other !== token);
    }
    const t = this.running;
    if (!t) return;
    const left = Date.parse(t.until) - this.home.time().getTime();
    if (left <= 0) {
      this.db.tx(() => {
        const tx = this.home.begin(SYSTEM_ACTOR, "end_trial", "Its time was up");
        this.close(tx, t);
        this.home.commit(tx);
      });
      return this.round(until);
    }
    while (this.running?.state === "copying" && Date.now() < until && this.hold()) await this.step(this.running);
    if (this.running?.state !== "ready") return;
    await this.eraseThere(this.running);
    if (t.moved) {
      await this.say(t.token, { do: "until", until: t.until });
      this.note(t.token, { moved: false });
    }
    if (left < SOON) await this.warn(t);
    await this.place(t.token).work?.();
  }

  private hold(): boolean {
    return this.db.tx(() => {
      const t = this.running!;
      const now = this.home.time().getTime();
      if (t.maker && t.maker.id !== this.me && t.maker.until > now) {
        this.rested = t.maker.until;
        return false;
      }
      this.running = { ...t, maker: { id: this.me, until: now + HOLD_MS } };
      return true;
    });
  }

  private async warn(t: Running) {
    if (this.db.all("SELECT 1 FROM notes WHERE id = 'note_trial' AND done_at IS NULL").length) return;
    const { changes, conflicts } = await this.differences();
    if (changes?.length || conflicts?.length) this.home.tell("trial", `The trial ends by itself on ${t.until.slice(0, 10)}, and its copy goes with the rules tried in it. If they are to stay, take them over with apply and fromTrial: true. If more time is needed, start_trial with days moves the end.`);
  }

  private async say(token: string, message: Data): Promise<Data> {
    const answer = JSON.parse(await this.place!(token).hear(JSON.stringify(message))) as Data;
    if (answer.gone && this.copying) this.again();
    if (answer.gone) return fail("refused", "The copy of the trial is gone", "End the trial with end_trial. A new one begins with start_trial.");
    const e = answer.error as { code: ErrorCode; message: string; hint?: string; details?: unknown; say?: Say } | undefined;
    if (e) throw Object.assign(new ObantoError(e.code, e.message, e.hint, e.details, e.say), { answer });
    return answer;
  }

  /** The steps in order: what the archive adds to totals, the tables, each collection, the files, the search, and what was touched meanwhile. */
  private async step(t: Running) {
    if (t.rev !== this.home.rev || t.cold !== this.archive) return this.again();
    const { token, step } = t;
    const collections = Object.keys(this.home.blueprint.collections);
    const next = (change: Partial<Running> = { step: step + 1, row: 0 }) => this.note(token, change);
    const pages = async (part: Part, last: SqlRow | undefined, full: boolean, more: Part[] = []) => {
      if (part.rows.length) await this.say(token, { do: "take", parts: [part, ...more] });
      next(full ? { row: Number(last!.n) } : undefined);
    };
    if (step === -1) {
      const { token, since, until, rev } = t;
      await this.say(token, {
        do: "begin", about: { token, since, until, rev }, base: `${this.home.base}/trial`,
        blueprint: this.db.all("SELECT * FROM blueprints WHERE rev = ?", rev)[0], members: this.db.all("SELECT * FROM members ORDER BY rowid"),
      });
      return next();
    }
    if (step === 0) {
      const { rows, last, full } = this.page("carried", "total, id, part, value", t.row);
      const hidden = this.hiddenTotals(t.blank);
      return pages({ table: "carried", rows: rows.filter((r) => !hidden.has(String(r.total))) }, last, full);
    }
    if (step === 1) {
      await this.say(token, { do: "make" });
      return next();
    }
    const collection = collections[step - 2];
    if (collection !== undefined) {
      const { rows, last, full } = this.page(`c_${collection}`, this.columns(collection), t.row);
      return pages({ table: `c_${collection}`, rows: this.blanked(t, collection, rows) }, last, full, this.uses(t, collection, rows.map((r) => String(r.id))));
    }
    if (step === collections.length + 2) {
      const files = this.files(t);
      if (files.rows.length) await this.say(token, { do: "take", parts: [files.part] });
      return next(files.rows.length ? { files: files.last } : undefined);
    }
    if (step === collections.length + 3) return (await this.say(token, { do: "build" })).more ? undefined : next();
    // Whoever writes goes on writing, so this may take a few rounds. Each is shorter than the one before.
    const touched = this.db.all(`SELECT n, collection, id FROM touched ORDER BY n LIMIT ${PAGE_MAX}`);
    const files = this.files(t);
    if (touched.length || files.rows.length) {
      const parts = [...new Set(touched.map((r) => String(r.collection)))].flatMap((c): Part[] => {
        const ids = [...new Set(touched.filter((r) => r.collection === c).map((r) => String(r.id)))];
        const rows = this.db.all(`SELECT rowid AS n, ${this.columns(c)} FROM ${table(c)} WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids));
        const there = new Set(rows.map((r) => String(r.id)));
        return [{ table: `c_${c}`, rows: this.blanked(t, c, rows), gone: ids.filter((id) => !there.has(id)) }, ...this.uses(t, c, [...there])];
      });
      await this.say(token, { do: "take", late: true, parts: [files.part, ...parts] });
      this.db.all("DELETE FROM touched WHERE n <= ?", touched.at(-1)?.n ?? 0);
      return next({ files: files.last });
    }
    await this.say(token, { do: "ready" });
    // Only now, with nothing in between, is it the same as this one.
    if (this.db.all("SELECT 1 FROM touched LIMIT 1").length || this.files(t).rows.length || this.running?.token !== token || t.rev !== this.home.rev || t.cold !== this.archive) return;
    this.db.tx(() => {
      this.listen(false);
      this.note(token, { state: "ready" });
    });
  }

  private columns = (collection: string) => [...SYSTEM_COLUMNS, ...(closes(this.home.blueprint, collection) ? ["kept"] : [])].join(", ");

  /** The next rows of a table, as many as go over at once. n is the number of each. */
  private page(name: string, columns: string, after: number): { rows: SqlRow[]; last: SqlRow | undefined; full: boolean } {
    const all = this.db.all(`SELECT rowid AS n, ${columns} FROM "${name}" WHERE rowid > ? ORDER BY rowid LIMIT ${PAGE_MAX}`, after);
    let size = 0;
    const cut = all.findIndex((row, i) => (size += String(row.data ?? "").length + 200) > LOAD && i > 0);
    const found = cut < 0 ? all : all.slice(0, cut);
    const own = name.startsWith("c_");
    return { rows: own ? found : found.map(({ n: _, ...row }) => row), last: found.at(-1), full: cut >= 0 || all.length === PAGE_MAX };
  }

  private files(t: Running): { rows: SqlRow[]; last: number; part: Part } {
    const rows = this.db.all(`SELECT rowid AS n, id, name, type, size, by, at, used FROM files WHERE rowid > ? AND gone = 0 ORDER BY rowid LIMIT ${PAGE_MAX}`, t.files);
    // The name of a file often is the name of somebody.
    const bare = (name: string) => (t.blank.length ? `file${/\.\w{1,8}$/.exec(name)?.[0] ?? ""}` : name);
    return { rows, last: Number(rows.at(-1)?.n ?? t.files), part: { table: "files", rows: rows.map(({ n: _, name, ...row }) => ({ ...row, name: bare(String(name)), store: "" })) } };
  }

  private uses(t: Running, collection: string, ids: string[]): Part[] {
    if (!ids.length) return [];
    const kept = (r: SqlRow) => !t.blank.includes(`${collection}.${String(r.field).replace(/^~/, "")}`);
    const mine = "WHERE collection = ? AND record IN (SELECT value FROM json_each(?))";
    return [
      { table: "links", rows: this.db.all(`SELECT collection, record, field, file FROM links ${mine}`, collection, JSON.stringify(ids)).filter(kept) },
      { table: "file_uses", rows: this.db.all(`SELECT file, collection, record FROM file_uses ${mine}`, collection, JSON.stringify(ids)) },
    ];
  }

  // ---- Leaving contents out ----

  /** Records without the contents of the fields to be left out. This happens before anything goes over, so the words are never there. */
  private blanked(t: Running, collection: string, rows: SqlRow[]): SqlRow[] {
    const fields = this.home.blueprint.collections[collection]!.fields;
    const names = t.blank.flatMap((path) => (path.startsWith(`${collection}.`) ? [path.slice(collection.length + 1)] : []));
    const lost = new Set(t.blank);
    const figures = t.blank.some((path) => { const [c, f] = path.split(".") as [string, string]; return !worded(this.home.blueprint.collections[c]!.fields[f]!); });
    return rows.map(({ n, ...row }) => {
      if (!lost.size) return row;
      const data = JSON.parse(String(row.data)) as Data;
      for (const name of names) {
        if (data[name] == null) continue;
        const field = fields[name]!;
        // Different ones stay different, so that people can still tell records apart.
        if (worded(field)) data[name] = `${field.label ?? name} ${String(n)}`.slice(-(field.maxLength ?? Infinity));
        else delete data[name];
      }
      return { ...row, data: JSON.stringify(data), ...(row.kept == null ? {} : { kept: withoutRead(String(row.kept), lost, figures) }) };
    });
  }

  /** Totals of records in the archive that come from a field left out would give it away. */
  private hiddenTotals(blank: string[]): Set<string> {
    const lost = new Set(blank);
    const { collections } = this.home.blueprint;
    return new Set(Object.entries(collections).flatMap(([c, { fields }]) => Object.entries(fields).flatMap(([name, f]) =>
      f.type === "rollup" && [f.field, f.where].some((expr) => expr && pathsOf(expr).some(([first]) => this.leadsTo(f.from, first!, lost))) ? [`${c}.${name}`] : [])));
  }
  private leadsTo(collection: string, name: string, lost: Set<string>, met = new Set<string>()): boolean {
    const key = `${collection}.${name}`;
    if (lost.has(key)) return true;
    const field = this.home.blueprint.collections[collection]?.fields[name];
    if (field?.type !== "formula" || met.has(key)) return false;
    met.add(key);
    return pathsOf(field.expr).some(([first]) => this.leadsTo(collection, first!, lost, met));
  }

  // ---- Erasing ----

  /** Something goes for good here, in the transaction that is open. The copy hears of it next, before anybody reads there again. */
  erases() {
    const t = this.running;
    if (!t || t.erased !== undefined) return;
    this.note(t.token, { erased: this.last });
    this.home.wake();
  }

  private async eraseThere({ token, seq }: Running) {
    for (let from = this.running?.erased; from !== undefined; from = this.running?.erased) {
      const rows = this.db.all("SELECT seq, after->>'$.purged' AS what, after->'$.fields' AS fields, after->>'$.deletedFile' AS file FROM journal WHERE seq > ? AND collection IS NULL AND (after->>'$.purged' IS NOT NULL OR after->>'$.deletedFile' IS NOT NULL) ORDER BY seq LIMIT 500", from);
      if (!rows.length) {
        const { erased: _, ...rest } = this.running!;
        this.running = rest;
        return;
      }
      const renames = renamesSince(this.db, seq);
      const list = rows.map((r): Erased => {
        if (r.file !== null) return { file: String(r.file) };
        const [collection] = String(r.what).split("/");
        // Both sides go by the names the fields had when the trial began.
        const before = renames.filter((one) => one.seq < Number(r.seq) && one.collection === collection).map((one): [string, string] => [one.from, one.to]);
        return { what: String(r.what), ...(r.fields === null ? {} : { fields: namedBefore(JSON.parse(String(r.fields)) as Data, before) }) };
      });
      await this.say(token, { do: "erase", list });
      this.note(token, { erased: Number(rows.at(-1)!.seq) });
    }
  }

  // ---- Working in it ----

  /** The copy, once it can be used. */
  private async ready(): Promise<Running> {
    const t = this.current ?? fail("not_found", "There is no trial", "start_trial makes a copy to work in.");
    if (t.state === "copying" || t.erased !== undefined) await this.within(this.go(20), 20);
    const now = this.current ?? fail("not_found", "There is no trial any more");
    if (now.state === "copying") return fail("too_many", "The copy is still being made", "It goes on by itself. Try again in 20 seconds.");
    // What was erased here must not be read there, so rather nothing.
    if (now.erased !== undefined) return fail("too_many", "The copy still has to be brought up to date with what was erased", "Try again in a minute.");
    return now;
  }

  private guest(actor: Actor, input: unknown): Guest {
    const { visit: _, ...who } = actor;
    const row = (sql: string, id: string | undefined) => (id === undefined ? null : (this.db.all(sql, id)[0] ?? null));
    const files = mentions(input);
    return {
      who, member: row("SELECT * FROM members WHERE id = ?", actor.id), session: row("SELECT * FROM sessions WHERE connection = ?", actor.connection),
      reads: this.home.reads.today(actor.id),
      files: files.length ? this.db.all("SELECT id, name, type, size, by, at FROM files WHERE gone = 0 AND id IN (SELECT value FROM json_each(?))", JSON.stringify(files.slice(0, 1000))) : [],
    };
  }

  /** Has the copy do something for somebody. What they read of records there counts as read here. */
  private async ask(actor: Actor, message: Data, input?: unknown): Promise<Data> {
    const { token } = await this.ready();
    const learn = (answer: Data) => this.home.reads.learn(actor, answer.read as { collection: string; ids: string[] }[], answer.stopped as string[]);
    try {
      const answer = await this.say(token, { ...message, guest: this.guest(actor, input) });
      learn(answer);
      return answer;
    } catch (e) {
      const { answer } = e as { answer?: Data };
      if (answer?.read) learn(answer);
      throw e;
    }
  }

  /** Runs an operation in the copy. tool: as an AI sees them. */
  async call(actor: Actor, op: string, input: Data, tool: boolean): Promise<Data> {
    if (actor.outside || actor.kind === "public") return fail("forbidden", "Only members work in a trial");
    return (await this.ask(actor, { do: "call", op, input, tool, base: `${this.home.base}/trial` }, input)).answer as Data;
  }

  /** The page of a request in the copy. The device and the sign-in are checked here. */
  shown = async (id: string, person: Actor | null, lang: string | null): Promise<Data> => (await (person ? this.ask(person, { do: "shown", id, lang }) : this.say((await this.ready()).token, { do: "shown", id, lang }))).answer as Data;
  pressable = async (id: string, person: Actor): Promise<boolean> => (await this.ask(person, { do: "pressable", id })).answer === true;
  decide = async (person: Actor, input: Data, proof: string): Promise<Data> => (await this.ask(person, { do: "decide", input, proof })).answer as Data;
  /** What waits there for a person. Nothing when the copy does not answer: it is only a trial. */
  async waits(person: Actor): Promise<{ id: string; op: string; name: string; from: string }[]> {
    if (this.current?.state !== "ready") return [];
    return (await this.ask(person, { do: "waits" }).catch(gently)).answer as [] ?? [];
  }

  /** What whoever begins to work hears of it. */
  async glance(actor: Actor): Promise<Data | null> {
    const t = this.current;
    if (!t || actor.outside || actor.kind === "public") return null;
    const waits = await this.waits(actor);
    return {
      since: t.since, until: t.until, ...(t.state === "copying" ? { state: "copying" } : {}),
      note: "Beside this workspace there is a copy of it, in which other rules are tried. in_trial works in the copy. Everything else is about the real one.",
      ...(waits.length ? { waiting: waits.map((w) => ({ change: w.id, request: w.name, by: w.from, url: `${this.home.base}/trial/ask/${w.id}` })) } : {}),
    };
  }

  // ---- Taking the rules over ----

  /** What the trial changed of the blueprint, put into the one there is now. Everything both sides changed differently is in clashes. */
  private async merged(): Promise<{ next: Blueprint; rename: Record<string, string>; clashes: Clash[] }> {
    const t = await this.ready();
    const { base, now, renames } = (await this.say(t.token, { do: "blueprint" })) as unknown as { base: Blueprint; now: Blueprint; renames: Rename[] };
    const { design, blueprint } = this.home;
    const clashes: Clash[] = [];
    const existed = (collection: string, field: string) => Object.hasOwn(base.collections, collection) && Object.hasOwn(base.collections[collection]!.fields, field);
    const [ours, theirs] = [moves(renamesSince(this.db, t.seq), existed), moves(renames, existed)];
    const has = (bp: Blueprint, path: string) => { const [c, f] = path.split(".") as [string, string]; return !!bp.collections[c] && Object.hasOwn(bp.collections[c]!.fields, f); };
    // First all three get the same names, so that a field with another name is not taken for one that went and one that came.
    let [before, real, trial] = [base, blueprint, now];
    const rename: Record<string, string> = {};
    for (const path of new Set([...Object.keys(ours), ...Object.keys(theirs)])) {
      const [here, there] = [ours[path], theirs[path]];
      const at = path.replace(".", ".fields.");
      if (here && there && here !== there) { clashes.push({ path: `collections.${at}`, before: path.split(".")[1], real: here, trial: there }); continue; }
      try {
        const step = { [path]: (here ?? there)! };
        const renamed = [design.renamed(before, step), !here && has(real, path) ? design.renamed(real, step) : real, !there && has(trial, path) ? design.renamed(trial, step) : trial] as const;
        if (!here && has(real, path)) rename[path] = there!;
        [before, real, trial] = renamed;
      } catch (e) {
        if (!(e instanceof ObantoError)) throw e;
        clashes.push({ path: `collections.${at}`, before: path.split(".")[1], real: here ?? null, trial: there ?? null });
      }
    }
    return { next: merge(before, real, trial, clashes) as Blueprint, rename, clashes };
  }

  /** What would come over now, by name. */
  private async differences(): Promise<{ changes?: Data[]; conflicts?: string[] }> {
    const { next, rename, clashes } = await this.merged();
    const changes = this.home.design.changesTo(next, rename).map(({ kind, path }) => ({ kind, path }));
    return { ...(changes.length ? { changes } : {}), ...(clashes.length ? { conflicts: clashes.map((c) => c.path) } : {}) };
  }

  /** How it stands. The rules themselves are for those who can take them over. */
  async status(actor: Actor): Promise<Data> {
    const t = this.current ?? fail("not_found", "There is no trial", "start_trial makes a copy to work in.");
    if (t.state === "copying") await this.within(this.go(20), 20);
    const now = this.running ?? t;
    const keeps = this.home.runsWorkspace(actor);
    const base = { trial: { since: t.since, until: t.until, by: t.by, state: now.state, ...(keeps && t.blank.length ? { blank: t.blank } : {}) } };
    if (now.state === "copying") return { ...base, message: "The copy is still being made. It goes on by itself. Ask again in a moment." };
    if (!keeps) return { ...base, message: "in_trial with op works in the copy, such as op: describe." };
    const { changes = [], conflicts } = await this.differences();
    return { ...base, changes, ...(conflicts ? { conflicts } : {}), message: "changes is what apply with fromTrial: true would take over from the copy. in_trial with op works in it." };
  }

  /** What apply and plan are given in place of fromTrial: an ordinary blueprint, so that everything holds for it that holds for any other. */
  async taking(input: Data): Promise<Data> {
    const { fromTrial: _, ...rest } = input;
    if (Object.keys(rest).length) fail("invalid", `fromTrial goes alone, without ${Object.keys(rest).join(", ")}`, "Change the blueprint of the copy first, or this one afterwards.");
    const { next, rename, clashes } = await this.merged();
    if (clashes.length)
      fail("conflict", `The trial and this workspace changed the same in different ways: ${clashes.map((c) => c.path).join(", ")}`,
        "details has both. Decide which one is meant, or ask the person. Then make these places in the copy what they shall be, or what they are here, with in_trial and apply, and try again. Or change this blueprint yourself with patch.", clashes);
    return { blueprint: next, ...(Object.keys(rename).length ? { rename } : {}), baseRevision: this.home.rev };
  }
}

/** Whether other words can take the place of those in it. */
const worded = (field: Field): field is Extract<Field, { type: "text" | "markdown" }> => (field.type === "text" || field.type === "markdown") && field.pattern === undefined;
/** What a closed record goes on showing, without what was read from a field that is left out. Of numbers nobody wrote down where they come from. */
function withoutRead(text: string, lost: Set<string>, figures: boolean): string {
  const kept = JSON.parse(text) as { as?: Data; read?: Record<string, string[]> };
  for (const [name, value] of Object.entries(kept.as ?? {})) if (kept.read?.[name] ? kept.read[name].some((path) => lost.has(path)) : typeof value !== "number" || figures) delete kept.as![name];
  return JSON.stringify(kept);
}
/** Only the trial is affected. What was to be done here goes on. */
const gently = (e: unknown): Data => {
  if (!(e instanceof ObantoError)) console.error(e);
  return {};
};
