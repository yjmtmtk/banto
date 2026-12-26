import { SYSTEM_ACTOR } from "./actors.ts";
import type { Tx } from "./change.ts";
import type { Bound, Cold } from "./cold.ts";
import { BATCH, type Eraser } from "./eraser.ts";
import { ObantoError } from "./errors.ts";
import { column, condition, scope, table, valuesOf } from "./expr.ts";
import { alike } from "./json.ts";
import { type Db, hasOther, PAGE_MAX, Params, recall, remember, type SqlRow } from "./sql.ts";
import { DAY, duration, localTime } from "./time.ts";
import type { Actor, Blueprint, Data, Erase } from "./types.ts";

/**
 * What goes for good by itself: records whose time is up, as erase of their collection says, all of them or only some fields. A person agrees to the rule
 * once, when it is set or reaches further. After that nobody is asked, so the rule has to be right, and there has to be time to see that it is not. A
 * record is not erased when the condition is true, but when it has been true for a while (wait): the table erasures says since when. Until then nothing
 * is lost, and whoever corrects the record or the rule keeps it.
 *
 * Once a day all records are looked at, a window at a time. What nobody can tell from a record alone is whether others need it: one that live records
 * refer to stays, and a note says so. Collections go in such an order that what refers to something goes before it.
 */

/** Rows looked at in one round, and how many of them can matter at once. */
const WINDOW = 10_000;
const PAGE = 2000;
/** Files of the archive have to be read for this, so they are looked at less often. */
const FILES = 7 * DAY;
export const WAIT = "7d";
/** Records of which a preview names some. */
const SAMPLE = 5;

/** What each record loses, with what takes its place, null for nothing. undefined when it goes as a whole. */
export const lossOf = ({ fields, instead }: Erase): Data | undefined => fields && Object.fromEntries(fields.map((name) => [name, instead?.[name] ?? null]));
export const waitOf = (rule: Erase) => duration(rule.wait ?? WAIT)!;

/** Whether more goes than before, or sooner. Then a person has to agree. */
export function erasesMore(before: Blueprint, after: Blueprint, collection: string): boolean {
  const [was, is] = [before, after].map((bp) => bp.collections[collection]?.erase);
  if (!is) return false;
  if (!was) return true;
  const sooner = (a: string | undefined, b: string | undefined) => b !== undefined && (a === undefined || duration(b)! < duration(a)!);
  if (sooner(was.deleted, is.deleted)) return true;
  if (is.when === undefined) return false;
  if (was.when !== is.when || waitOf(is) < waitOf(was)) return true;
  const [less, more] = [lossOf(was), lossOf(is)];
  return !!less && (!more || Object.entries(more).some(([name, value]) => !Object.hasOwn(less, name) || !alike(less[name], value)));
}

/** What this needs of the workspace. */
export interface Ledger {
  readonly db: Db;
  readonly blueprint: Blueprint;
  readonly zone: string;
  readonly cold: Cold;
  readonly eraser: Eraser;
  time(): Date;
  query(sql: string, params: Params): SqlRow[];
  begin(actor: Actor, op: string, reason?: string | null, approver?: string | null): Tx;
  commit(tx: Tx): void;
  tell(about: string, text: string): void;
  settled(about: string): void;
}

/** How far a pass has come. */
interface State {
  /** When the next one begins, in milliseconds. */
  next: number;
  /** The collections still to do in this one. The first is being done: up to which row, or up to which record of which file of the archive. */
  todo: string[];
  at: number;
  file?: { id: string; at: string } | undefined;
  /** When the files of each were last looked at. */
  files: Record<string, number>;
  /** What stays because others refer to it, as it was found by this pass, and by the last one that ended. */
  stay: Record<string, Stay>;
  stayed: Record<string, Stay>;
  /** What went wrong. */
  failed: Record<string, string>;
}
interface Stay { count: number; id: string; by: string }
const FRESH: State = { next: 0, todo: [], at: 0, files: {}, stay: {}, stayed: {}, failed: {} };
/** One record that something has to be done about. */
interface Found { place: number; id: string; version: number; since: string | null; done: number | null; deleted: boolean; gone: boolean; due: boolean }

export class Expiry {
  private readonly home: Ledger;
  /** Tests look at less at once. */
  limits = { window: WINDOW };
  constructor(home: Ledger) {
    this.home = home;
  }
  private get db() {
    return this.home.db;
  }

  private get rules(): [string, Erase][] {
    return Object.entries(this.home.blueprint.collections).flatMap(([name, { erase }]) => (erase ? [[name, erase]] : []));
  }
  /** Those that refer to others come before them. */
  private order(): string[] {
    const { collections } = this.home.blueprint;
    const names = this.rules.map(([name]) => name);
    const found: string[] = [];
    const visit = (name: string, way: string[]) => {
      if (found.includes(name) || way.includes(name)) return;
      for (const other of names) if (Object.values(collections[other]!.fields).some((f) => f.type === "ref" && f.to === name)) visit(other, [...way, name]);
      found.push(name);
    };
    for (const name of names) visit(name, []);
    return found;
  }

  private get state(): State {
    const text = recall(this.db, "erase");
    return text ? (JSON.parse(text) as State) : structuredClone(FRESH);
  }
  private set state(state: State) {
    remember(this.db, "erase", JSON.stringify(state));
  }

  nextWake(): number | null {
    if (!this.rules.length) return null;
    const { todo, next } = this.state;
    return todo.length ? this.home.time().getTime() : Math.max(next, this.home.time().getTime());
  }

  /** After the rules changed. What waits by another condition waits anew, and what lost other fields is looked at again. */
  replan(old: Blueprint) {
    const { collections } = this.home.blueprint;
    let changed = false;
    for (const name of new Set([...Object.keys(old.collections), ...Object.keys(collections)])) {
      const [was, is] = [old.collections[name]?.erase, collections[name]?.erase];
      if (alike(was ?? null, is ?? null)) continue;
      changed = true;
      if (is?.when === undefined || !alike((was && lossOf(was)) ?? null, lossOf(is) ?? null)) this.db.all("DELETE FROM erasures WHERE collection = ?", name);
      else if (was?.when !== is.when) this.db.all("DELETE FROM erasures WHERE collection = ? AND done IS NULL", name);
      if (!is) this.home.settled(`erase_${name}`);
    }
    if (changed) this.db.all("DELETE FROM meta WHERE key = 'erase'");
  }

  // ---- What is due ----

  /** SQL about the records r of a collection: what each has to do with its rule. */
  private about(collection: string, rule: Erase, now: Date, params: Params) {
    const bounds: Bound[] = [];
    const s = scope({ blueprint: this.home.blueprint, params, now, row: { collection, alias: "r" } });
    const due = rule.when === undefined ? "0" : `(${condition(rule.when, { ...s, bounds: (b) => void bounds.push(b) })}) IS 1`;
    const gone = rule.deleted === undefined ? "0" : `(r.deleted_at IS NOT NULL AND r.deleted_at < ${params.add(new Date(now.getTime() - duration(rule.deleted)!).toISOString())})`;
    return { due, gone, limits: () => this.home.cold.settle(bounds, params) };
  }

  /** Of the records that where names, those something has to be done about. What the condition gives is needed several times, so it is worked out below. */
  private look(collection: string, rule: Erase, now: Date, params: Params, { due, gone }: { due: string; gone: string }, where: string, place: string): Found[] {
    const ready = params.add(new Date(now.getTime() - waitOf(rule)).toISOString());
    return this.home.query(
      `SELECT * FROM (SELECT ${place} AS place, r.id AS id, r.version AS version, r.deleted_at IS NOT NULL AS deleted, ${gone} AS gone, ${due} AS due, e.since AS since, e.done AS done
        FROM ${table(collection)} r LEFT JOIN erasures e ON e.collection = '${collection}' AND e.record = r.id WHERE ${where} LIMIT -1)
      WHERE gone OR CASE WHEN since IS NULL THEN due ELSE NOT due OR (done IS NULL AND since <= ${ready}) OR done != version END ORDER BY place LIMIT ${PAGE}`, params)
      .map((r) => ({ place: Number(r.place), id: String(r.id), version: Number(r.version), since: r.since as string | null, done: r.done as number | null, deleted: r.deleted === 1, gone: r.gone === 1, due: r.due === 1 }));
  }

  /** One round of what is due. true while there is more. */
  round(): boolean {
    const { rules } = this;
    if (!rules.length) return false;
    const now = this.home.time();
    const state = this.state;
    if (!state.todo.length) {
      if (state.next > now.getTime()) return false;
      state.todo = this.order();
      state.at = 0;
    }
    const [collection] = state.todo as [string];
    const rule = this.home.blueprint.collections[collection]?.erase;
    // What could not be read or done here is told, and the rest goes on.
    try {
      if (rule && (state.file ? this.nextFile(state, collection, rule, now) : this.nextRows(state, collection, rule, now))) return true;
    } catch (e) {
      if (!(e instanceof ObantoError)) throw e;
      state.failed[collection] = e.message;
    }
    this.db.tx(() => {
      state.todo.shift();
      state.at = 0;
      state.file = undefined;
      if (!state.todo.length) this.ended(state, now);
      this.state = state;
    });
    return state.todo.length > 0;
  }

  private nextRows(state: State, collection: string, rule: Erase, now: Date): boolean {
    const last = this.db.all(`SELECT max("#") AS last, count(*) AS n FROM (SELECT rowid AS "#" FROM ${table(collection)} WHERE rowid > ? ORDER BY rowid LIMIT ${this.limits.window})`, state.at)[0]!;
    if (last.last !== null) {
      const params = new Params();
      const about = this.about(collection, rule, now, params);
      const found = this.look(collection, rule, now, params, about, `r.rowid > ${params.add(state.at)} AND r.rowid <= ${params.add(last.last)}`, "r.rowid");
      this.db.tx(() => {
        const done = this.deal(state, collection, rule, now, found);
        state.at = done ?? Number(last.last);
        this.state = state;
      });
      return true;
    }
    // Records that are gone otherwise, such as with purge, wait for nothing. Those in the archive do.
    if (!this.home.cold.has(collection)) this.db.all(`DELETE FROM erasures WHERE collection = ? AND NOT EXISTS (SELECT 1 FROM ${table(collection)} r WHERE r.id = record)`, collection);
    if (rule.when === undefined || !this.home.cold.has(collection) || (state.files[collection] ?? 0) > now.getTime() - FILES) return false;
    state.files[collection] = now.getTime();
    state.file = { id: "", at: "" };
    this.state = state;
    return true;
  }

  /** The same for the records of one file of the archive. Those that go come back first. */
  private nextFile(state: State, collection: string, rule: Erase, now: Date): boolean {
    const params = new Params();
    const about = this.about(collection, rule, now, params);
    const file = state.file!;
    // What waits may not be due any more, and that shows only where all is looked at.
    const waiting = this.db.all("SELECT 1 FROM erasures WHERE collection = ? AND done IS NULL LIMIT 1", collection).length > 0;
    const sifted = this.home.cold.sift(collection, file.id, () => (waiting ? [] : about.limits()), (ids) => {
      const some = ids.filter((id) => id > file.at).sort();
      return this.look(collection, rule, now, params, about, `r.id IN (SELECT value FROM ${params.each(some)})`, "r.id").sort((a, b) => (a.id < b.id ? -1 : 1));
    });
    if (!sifted) return false;
    this.db.tx(() => {
      const done = this.deal(state, collection, rule, now, sifted.found.map((f, i) => ({ ...f, place: i })));
      state.file = done === null ? { id: sifted.file, at: "" } : { id: sifted.before, at: sifted.found[done]!.id };
      this.state = state;
    });
    return true;
  }

  /** Notes what waits from now on and what does not any more, and erases what is ready. Answers up to where it came when that was not all of it. */
  private deal(state: State, collection: string, rule: Erase, now: Date, found: Found[]): number | null {
    const ready = new Date(now.getTime() - waitOf(rule)).toISOString();
    const [begin, end, whole, some]: [string[], string[], Found[], Found[]] = [[], [], [], []];
    let last: number | null = found.length === PAGE ? found.at(-1)!.place : null;
    for (const f of found) {
      if (f.gone || (f.due && f.done === null && f.since !== null && f.since <= ready)) {
        (f.gone || f.deleted || !rule.fields ? whole : some).push(f);
        if (whole.length + some.length === BATCH) { last = f.place; break; }
      } else (f.due ? begin : end).push(f.id);
    }
    const clean = this.stillClean(collection, rule, found.filter((f) => f.due && f.done !== null && !f.deleted).map((f) => f.id));
    if (last !== null && last === found.at(-1)!.place && found.length < PAGE) last = null;
    if (begin.length) this.db.all("INSERT INTO erasures(collection, record, since) SELECT ?1, value, ?2 FROM json_each(?3) WHERE true ON CONFLICT DO UPDATE SET since = ?2, done = NULL", collection, now.toISOString(), JSON.stringify(begin.filter((id) => !clean.has(id))));
    if (end.length) this.db.all("DELETE FROM erasures WHERE collection = ? AND record IN (SELECT value FROM json_each(?))", collection, JSON.stringify(end));
    const used = this.usedBy(collection, whole.filter((f) => !f.deleted).map((f) => f.id));
    if (used.size) {
      const [[id, by]] = [...used] as [[string, string]];
      const { count } = state.stay[collection] ?? { count: 0 };
      state.stay[collection] = { id, by, count: count + used.size };
    }
    try {
      this.erase(collection, whole.filter((f) => !used.has(f.id)), undefined, rule);
      this.erase(collection, some, lossOf(rule), rule);
    } catch (e) {
      if (!(e instanceof ObantoError)) throw e;
      state.failed[collection] = e.message;
    }
    return last;
  }

  /** Of records whose fields were erased and that were written again: those where nothing came into these fields since. For them it goes on being done. */
  private stillClean(collection: string, rule: Erase, ids: string[]): Set<string> {
    const lost = lossOf(rule);
    if (!lost || !ids.length) return new Set();
    // Versions that are not in the journal any more cannot be looked at here, so they count as written.
    return new Set(this.db.all(
      `UPDATE erasures SET done = r.version FROM ${table(collection)} r WHERE collection = ?1 AND record = r.id AND record IN (SELECT value FROM json_each(?2))
        AND r.version - done = (SELECT count(DISTINCT j.version) FROM journal j WHERE j.collection = ?1 AND j.record = r.id AND j.version > done)
        AND NOT EXISTS (SELECT 1 FROM journal j WHERE j.collection = ?1 AND j.record = r.id AND j.version > done AND (${hasOther("j.before", "?3")} OR ${hasOther("j.after", "?3")})) RETURNING record`,
      collection, JSON.stringify(ids), JSON.stringify(lost)).map((r) => String(r.record)));
  }

  private erase(collection: string, found: Found[], fields: Data | undefined, rule: Erase) {
    if (!found.length) return;
    const ids = found.map((f) => f.id);
    const list = JSON.stringify(ids);
    this.db.tx(() => {
      const tx = this.home.begin(SYSTEM_ACTOR, "erase", rule.when === undefined || found.every((f) => f.gone) ? `Deleted ${rule.deleted} ago` : `erase of ${collection}: ${rule.when}`);
      const sources = new Set<string>();
      this.home.eraser.erase(tx, collection, ids, sources, { fields });
      this.db.scrub?.();
      if (fields) this.db.all(`UPDATE erasures SET done = (SELECT version FROM ${table(collection)} WHERE id = record) WHERE collection = ? AND record IN (SELECT value FROM json_each(?))`, collection, list);
      else this.db.all("DELETE FROM erasures WHERE collection = ? AND record IN (SELECT value FROM json_each(?))", collection, list);
      // Other systems may have a copy. That a deleted record is gone they heard when it was deleted.
      for (const f of found) if (!f.deleted) tx.events.push({ event: `${collection}.${fields ? "update" : "delete"}`, collection, record: f.id });
      this.home.commit(tx);
      if (sources.size) this.home.tell(`erase_files_${collection}`, `Records of ${collection} were erased because their time was up, but the files they were imported from still have them: ${[...sources].slice(0, 5).join(", ")}. delete_file removes such a file.`);
    });
  }

  /** Which of these records others refer to, and where. */
  private usedBy(collection: string, ids: string[]): Map<string, string> {
    const found = new Map<string, string>();
    const { blueprint: bp, cold } = this.home;
    if (!ids.length) return found;
    for (const [name, { fields }] of Object.entries(bp.collections))
      for (const [field, def] of Object.entries(fields)) {
        if (def.type !== "ref" || def.to !== collection) continue;
        const [from, at] = def.multiple ? [`${valuesOf(bp, name, field)} r WHERE true`, "r.value"] : [`${table(name)} r WHERE r.deleted_at IS NULL`, column(bp, name, "r", field)];
        // Those that go together do not hold each other.
        const others = name === collection ? " AND r.id NOT IN (SELECT value FROM json_each(?1))" : "";
        const ask = (some: string[]): string[] => {
          try {
            return cold.reach(name, () => [{ field, op: "==", values: some }], () => this.db.all(`SELECT DISTINCT ${at} AS id FROM ${from} AND ${at} IN (SELECT value FROM json_each(?${others ? 2 : 1}))${others}`, ...(others ? [JSON.stringify(ids)] : []), JSON.stringify(some)).map((r) => String(r.id)));
          } catch (e) {
            if (!(e instanceof ObantoError) || e.code !== "too_large") throw e;
            // One that so many files may name is in use.
            return some.length === 1 ? some : [some.slice(0, some.length >> 1), some.slice(some.length >> 1)].flatMap(ask);
          }
        };
        const left = ids.filter((id) => !found.has(id));
        if (left.length) for (const id of ask(left)) found.set(id, `${name}.${field}`);
      }
    return found;
  }

  private ended(state: State, now: Date) {
    for (const [name] of this.rules) {
      const [stay, failed] = [state.stay[name], state.failed[name]];
      if (failed) this.home.tell(`erase_${name}`, `What is due in ${name} by erase could not all be erased. It is tried again tomorrow. ${failed}`);
      else if (stay) this.home.tell(`erase_${name}`, `${stay.count} ${stay.count > 1 ? "records" : "record"} of ${name} should be erased by now, but ${stay.by} refers to ${stay.count > 1 ? "them" : "it"}, such as ${stay.id}. Name the fields to empty in erase.fields, so that the record stays without them, or give ${stay.by.split(".")[0]} an erase rule too, which then goes first.`);
      else this.home.settled(`erase_${name}`);
    }
    Object.assign(state, { next: now.getTime() + DAY, stayed: state.stay, stay: {}, failed: {} });
  }

  // ---- For people and their AI ----

  /** What a rule would take as things are now: how many records, and a few of them. For whoever is to agree to it. */
  survey(names: string[]): Data[] {
    const now = this.home.time();
    return names.flatMap((collection) => {
      const rule = this.home.blueprint.collections[collection]?.erase;
      if (!rule) return [];
      const params = new Params();
      const { due, gone, limits } = this.about(collection, rule, now, params);
      const ask = () => {
        const { n, old } = this.home.query(`SELECT count(CASE WHEN due THEN 1 END) AS n, count(CASE WHEN gone THEN 1 END) AS old FROM (SELECT ${due} AS due, ${gone} AS gone FROM ${table(collection)} r LIMIT -1)`, params)[0]!;
        const sample = n || old ? this.home.query(`SELECT r.id FROM ${table(collection)} r WHERE ${due} OR ${gone} ORDER BY r.rowid LIMIT ${SAMPLE}`, params).map((r) => r.id) : [];
        return { ...(rule.when === undefined ? {} : { due: n, from: new Date(now.getTime() + waitOf(rule)).toISOString() }), ...(rule.deleted === undefined ? {} : { deleted: old }), ...(sample.length ? { sample } : {}) };
      };
      try {
        return [{ collection, ...this.home.cold.reach(collection, limits, ask) }];
      } catch (e) {
        if (!(e instanceof ObantoError)) throw e;
        return [{ collection, ...ask(), archive: "The records in the archive are not counted here." }];
      }
    });
  }

  any = () => this.rules.length > 0;

  /** What waits, and what stays though its time is up. Only ids: whoever wants to see more reads the record. */
  list(input: Data): Data {
    const limit = Math.min(Math.max(1, Number(input.limit ?? 50)), PAGE_MAX);
    const { stayed, next, todo } = this.state;
    return {
      erasures: this.rules.filter(([name]) => input.collection === undefined || input.collection === name).map(([collection, rule]) => {
        const count = Number(this.db.all("SELECT count(*) AS n FROM erasures WHERE collection = ? AND done IS NULL", collection)[0]!.n);
        const rows = this.db.all(`SELECT record, since FROM erasures WHERE collection = ? AND done IS NULL ORDER BY since, record LIMIT ${limit}`, collection);
        return {
          collection, rule, ...(rule.when === undefined ? {} : { waiting: count, records: rows.map((r) => ({ id: r.record, dueSince: r.since, goes: new Date(Date.parse(String(r.since)) + waitOf(rule)).toISOString() })) }),
          ...(stayed[collection] ? { stay: { count: stayed[collection]!.count, because: `${stayed[collection]!.by} refers to them`, such: stayed[collection]!.id } } : {}),
        };
      }),
      looks: todo.length ? "now" : localTime(new Date(Math.max(next, this.home.time().getTime())), this.home.zone),
    };
  }
}
