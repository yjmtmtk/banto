import { type Bound, type Cold } from "./cold.ts";
import { SYSTEM_ACTOR } from "./actors.ts";
import { KEEP_REQUESTS_MS, type WriteOptions } from "./change.ts";
import type { Changes } from "./changes.ts";
import type { Events } from "./events.ts";
import { ObantoError } from "./errors.ts";
import { condition, type Scope, scope, table, type Var } from "./expr.ts";
import { alike, canonical } from "./json.ts";
import type { Subject } from "./overlap.ts";
import { nextRun, noticed, passed, RETRY_MS } from "./schedule.ts";
import { type Db, Params, type SqlRow } from "./sql.ts";
import { duration, localTime } from "./time.ts";
import type { Action, Actor, Blueprint, Data, Job, Trigger } from "./types.ts";

/** Records a job works on in one round. */
export const JOB_BATCH = 200;
/** After about 25 days of every six hours a job gives up, before what it already did for that time is forgotten. */
const TRIES_MAX = 100;
interface Tally {
  tries: number;
  done: number;
  failed: number;
  broken: boolean;
  /** It did not work the last time either, so nobody needs to hear it again. */
  before?: boolean;
}

/** What this needs of the workspace. */
export interface Works {
  readonly cold: Cold;
  readonly db: Db;
  readonly blueprint: Blueprint;
  readonly zone: string;
  readonly changes: Changes;
  readonly events: Events;
  time(): Date;
  few: NonNullable<Scope["few"]>;
  action(name: string): Action;
  /** Runs SQL made from expressions. */
  query(sql: string, params: Params): SqlRow[];
  /** The record and the input an entry of the blueprint calls its action with. */
  handed(trigger: Trigger, make: (params: Params) => Scope, row?: Subject): { input: Data };
  run(actor: Actor, input: Data, options: WriteOptions): Data;
  /** Leaves a note for the AI under this name, or takes it away. */
  tell(about: string, text: string): void;
  settled(about: string): void;
}

/** What the workspace does by itself at its times. When those are is worked out in schedule.ts. */
export class Jobs {
  private readonly home: Works;
  constructor(home: Works) {
    this.home = home;
  }
  private get db() {
    return this.home.db;
  }

  /** Gives each job its next time. A job whose schedule is the same keeps the one it has. */
  plan(bp: Blueprint, now: Date) {
    this.onTime = 0;
    const zone = bp.timezone ?? "UTC";
    for (const [name, job] of Object.entries(bp.jobs ?? {})) {
      const schedule = canonical([job.every ?? null, job.at ?? null, job.days ?? null, job.every ? null : zone, ...(job.input ? ["input"] : [])]);
      const known = this.db.all("SELECT schedule FROM jobs WHERE name = ?", name)[0];
      if (known && (known.schedule === schedule || known.schedule === null)) this.db.all("UPDATE jobs SET schedule = ? WHERE name = ?", schedule, name);
      else {
        this.db.all("INSERT OR REPLACE INTO jobs(name,next_at,schedule) VALUES(?,'',?)", name, schedule);
        this.wait(name, job, nextRun(job, now, zone));
      }
    }
  }

  /**
   * Sets when a job goes on. Versions before 0.7 know only every, run and where, and going back to one is possible. A job with more than that
   * keeps its time in own_at, so that such a version leaves it alone instead of running it over and over.
   */
  private wait(name: string, job: Job, until: Date) {
    const [at, own] = [until.toISOString(), !!(job.at || job.input)];
    this.db.all("UPDATE jobs SET next_at = ?, own_at = ? WHERE name = ?", own ? "9999" : at, own ? at : null, name);
  }

  /** One round of a job: up to 200 records. Where it stopped is kept, so the next round goes on from there. */
  private round(name: string, job: Job, row: SqlRow, now: Date): number {
    const zone = this.home.zone;
    let due = new Date(String(row.due ?? row.own_at ?? row.next_at));
    // tries is how often this time was tried before. The rest adds up over the rounds of one try.
    const tally = row.tally ? (JSON.parse(String(row.tally)) as Tally) : { tries: 0, done: 0, failed: 0, broken: false, before: row.error !== null };
    const late = job.missed && !["once", "each"].includes(job.missed) ? duration(job.missed)! : Infinity;
    if (!row.due && job.missed === "each") {
      const { last, before } = passed(job, due, now, zone);
      // Said when it begins to catch up. What it ran since then came after this time was due.
      if (before && noticed(job) && !(row.last_at && String(row.last_at) > due.toISOString()))
        this.home.tell(`missed_${name}`, `The job ${name} should have run ${before + 1} times from ${localTime(due, zone)} to ${localTime(last, zone)}, while Obanto was not running. It runs now, once for each, so what it makes is dated later than it should be.`);
    } else if (!row.due) {
      const { last, before } = passed(job, due, now, zone);
      const runs = now.getTime() - last.getTime() <= late;
      if ((before || !runs) && noticed(job))
        this.home.tell(`missed_${name}`, [
          `The job ${name} should have run ${before ? `${before + 1} times from ${localTime(due, zone)} to` : "at"} ${localTime(last, zone)}, while Obanto was not running.`,
          runs ? `It ran once, for ${localTime(last, zone)}.` : `It did not run, because missed allows no more than ${job.missed}.`,
          late === Infinity ? 'If each time counts, such as a monthly fee, do what is missing by hand and set missed to "each".' : `If what was left out is still needed, run ${job.run} by hand. If this comes often, choose a time when Obanto runs, or a longer missed.`,
        ].join(" "));
      if (!runs) {
        this.wait(name, job, nextRun(job, last, zone));
        return 1;
      }
      due = last;
    }
    const at = due.toISOString();
    const vars: Record<string, Var> = { job: { kind: "value", value: { due: at }, fields: { due: { type: "datetime" } } } };
    const on = this.home.action(job.run).on;
    const make = (params: Params) => scope({ blueprint: this.home.blueprint, params, now, vars, ...(on ? { row: { collection: on, alias: "r" } } : {}) });
    const errors: string[] = (row.after && row.error ? [String(row.error)] : []);
    let found: SqlRow[] = [{ id: null }];
    if (on) {
      const params = new Params();
      const bounds: Bound[] = [];
      const where = condition(job.where!, { ...make(params), few: this.home.few, bounds: (b) => void bounds.push(b) });
      // The + keeps SQLite from walking along the ids where an index on the condition finds the few it needs.
      try {
        found = this.home.cold.reach(on, () => this.home.cold.settle(bounds, params), () => this.home.query(`SELECT r.id, r.updated_at FROM ${table(on)} r WHERE r.deleted_at IS NULL AND +r.id > ${params.add(row.after ?? "")} AND (${where}) ORDER BY +r.id LIMIT ${JOB_BATCH}`, params));
        // They are about to be written, so those in the archive come back together, not one after the other.
        this.home.cold.back(on, found.map((r) => String(r.id)));
      } catch (e) {
        if (!(e instanceof ObantoError)) throw e;
        // Such as a file of the archive that cannot be had now.
        found = [];
        tally.failed++;
        tally.broken = true;
        errors.push(e.message);
      }
    }
    // A person who has not answered yet, or said no to a record that is still the same, is not asked again.
    const held = this.home.changes.byItself(`run.${job.run}`, new Date(now.getTime() - KEEP_REQUESTS_MS).toISOString()).map((c) => ({ ...c.steps[0]!.input, waits: c.state === "waiting", at: c.decidedAt }) as { id?: string; input?: Data; waits: boolean; at: string | null });
    for (const { id, updated_at } of found) {
      try {
        const { input } = this.home.handed(job, make, id === null ? undefined : { collection: on!, id: String(id) });
        const same = held.some((h) => (h.id ?? null) === id && alike(h.input ?? {}, input) && (h.waits || (id !== null && String(h.at) > String(updated_at))));
        if (same) continue;
        const requestId = `job:${name}:${at}:${String(id ?? "")}`;
        // Done in an earlier try.
        if (!this.db.all("SELECT 1 FROM requests WHERE actor = ? AND id = ?", SYSTEM_ACTOR.id, requestId).length)
          this.home.run(SYSTEM_ACTOR, { action: job.run, ...(id === null ? {} : { id }), input }, { reason: `Job ${name}`, requestId });
        tally.done++;
      } catch (e) {
        if (!(e instanceof ObantoError)) throw e;
        tally.failed++;
        // A rule that says no to one record is everyday life. Anything else is not about the record.
        tally.broken ||= e.code !== "refused";
        if (errors.length < 5) errors.push(`${String(id ?? job.run)}: ${e.message}`);
      }
    }
    const error = errors.join(" / ") || null;
    if (on && found.length === JOB_BATCH) {
      this.db.all("UPDATE jobs SET due = ?, after = ?, error = ?, tally = ? WHERE name = ?", at, found.at(-1)!.id!, error, JSON.stringify(tally), name);
      this.wait(name, job, now);
      return JOB_BATCH;
    }
    // When nothing worked or something is broken, this time is not given up. What did work is not done again.
    if (noticed(job) && error && (tally.broken || !tally.done)) {
      const wait = RETRY_MS[tally.tries] ?? (job.missed === "each" && tally.broken && tally.tries < TRIES_MAX ? RETRY_MS.at(-1) : undefined);
      if (wait && now.getTime() + wait - due.getTime() <= late) {
        this.db.all("UPDATE jobs SET due = ?, after = NULL, error = ?, tally = ? WHERE name = ?", at, error, JSON.stringify({ tries: tally.tries + 1, done: 0, failed: 0, broken: false, before: true }), name);
        this.home.tell(`job_${name}`, `The job ${name} for ${localTime(due, zone)} did not work and is tried again at ${localTime(new Date(now.getTime() + wait), zone)}. Once the cause is gone, retry with the id ${name} runs it at once. ${error}`);
        if (!tally.before) this.home.events.failed("job", name, name, error);
        this.wait(name, job, new Date(now.getTime() + wait));
        return found.length + 1;
      }
    }
    const next = nextRun(job, due, zone);
    this.db.all("UPDATE jobs SET last_at = ?, due = NULL, after = NULL, tally = NULL, error = ? WHERE name = ?", now.toISOString(), error, name);
    this.wait(name, job, next);
    if (error && !tally.before) this.home.events.failed("job", name, name, error);
    if (error) this.home.tell(`job_${name}`, `The job ${name} for ${localTime(due, zone)} ran, but ${tally.failed} of ${tally.done + tally.failed} did not go through${noticed(job) && !tally.done ? ", and it is not tried again" : ""}: ${error}`);
    else if (row.error || row.last_at === null) this.home.settled(`job_${name}`);
    return found.length + 1;
  }

  private onTime = 0;

  /** Jobs whose time has passed and that have not run yet, as in the first moments after a stop. Sums may still change until they have. */
  overdue(): string[] {
    const now = this.home.time().getTime();
    if (!this.home.blueprint.jobs || now < this.onTime) return [];
    const late = this.db.all("SELECT name FROM jobs WHERE coalesce(own_at, next_at) <= ? ORDER BY name", new Date(now - 60_000).toISOString()).map((r) => String(r.name));
    // Reads ask this every time, so that all is well is remembered for a minute.
    if (!late.length) this.onTime = now + 60_000;
    return late;
  }

  /** Those whose time has come, when that was, and how to do one round of them. */
  due(now: Date): { when: number; run: () => number }[] {
    const rows = new Map(this.db.all("SELECT * FROM jobs WHERE coalesce(own_at, next_at) <= ?", now.toISOString()).map((r) => [String(r.name), r]));
    return (rows.size ? Object.entries(this.home.blueprint.jobs ?? {}) : []).flatMap(([name, job]) => {
      const row = rows.get(name);
      if (!row) return [];
      const due = new Date(String(row.own_at ?? row.next_at));
      // One that stopped halfway goes on first. One run for several times stands at the last of them.
      const when = row.after ? new Date(String(row.due)) : row.due || job.missed === "each" ? due : passed(job, due, now, this.home.zone).last;
      return [{ when: when.getTime(), run: () => this.round(name, job, row, now) }];
    });
  }

  /** Tries again at once what did not work. false when there is no such thing. */
  retry(name: string, job: Job): boolean {
    if (!this.db.all("SELECT 1 FROM jobs WHERE name = ? AND due IS NOT NULL", name).length) return false;
    this.wait(name, job, this.home.time());
    return true;
  }
}
