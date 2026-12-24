import { refuse } from "./errors.ts";
import { closedUntil, column, compile, condition, pathsOf, type Scope, table, type Var } from "./expr.ts";
import { alike } from "./json.ts";
import { busiest, type Gap, gaps, type Span, timeOf } from "./spans.ts";
import { Params, sqlScalar, type SqlRow, type SqlValue } from "./sql.ts";
import { DAY, localTime, normalizeDateTime } from "./time.ts";
import { type Blueprint, type Data, isComputed, type NoOverlap } from "./types.ts";

/** What this needs of the workspace: to read, and nothing else. */
export interface Reader {
  readonly blueprint: Blueprint;
  readonly zone: string;
  query(sql: string, params: Params): SqlRow[];
  evaluate(sources: string[], make: (params: Params) => Scope, record: Subject): SqlValue[];
  holds(condition: string, make: (params: Params) => Scope, record: Subject): boolean;
  over(collection: string, now: Date, vars?: Record<string, Var>, alias?: string): (params: Params) => Scope;
}
/** A record that is stored, with was as it stood before this change, or the data of one not saved yet. */
export type Subject = { collection: string; id: string; was?: Data | null } | { data: Data; at: string; by: string };
/** The change a record is judged in. */
interface Moving {
  now: Date;
  undo: boolean;
  before: Data | null;
  /** The record in the way, for those who may read it. */
  inTheWay: (id: string, collection?: string) => string;
  /** Whether they may hear what stands at this place of the blueprint. */
  quotes: (place: string) => boolean;
}

/** Keeps to noOverlap: refuses what takes the same time, and finds where something is still free, by the same rule. */
export class Overlaps {
  private readonly on: Reader;
  constructor(on: Reader) {
    this.on = on;
  }

  private collection = (name: string) => this.on.blueprint.collections[name]!;

  /**
   * Two records may not take the same time. Those stored are apart from each other, so the last ones to start before
   * this one ends are the only ones that can be in the way, and an index finds them.
   */
  assertApart(change: Moving, collection: string, id: string, data: Data, rule: NoOverlap) {
    const { by = [], from, to, where, message } = rule;
    const make = this.on.over(collection, change.now);
    const start = data[from] ?? null;
    // A computed end, such as add(startsAt, minutes, 'minutes'), is not stored with the record.
    const end = isComputed(this.on.blueprint.collections[collection]!.fields[to]!) ? (this.on.evaluate([to], make, { collection, id })[0] ?? null) : (data[to] ?? null);
    if (by.some((name) => (data[name] ?? null) === null)) return;
    if (start === null) {
      // Not planned yet is fine. An end alone would look taken and stop nobody.
      if ((data[to] ?? null) !== null && (!where || this.on.holds(where, make, { collection, id }))) refuse(message, `${from} is empty, so ${to} says nothing. Fill in both or neither. Nothing was saved.`);
      return;
    }
    if (where && !this.on.holds(where, make, { collection, id })) return;
    if (end !== null && String(end) <= String(start)) refuse(message, `${to} must be after ${from}. Nothing was saved.`);
    const held = this.heldBefore(change, collection, data, rule, start, end);
    if (rule.closed && !held && !change.undo) {
      const until = end === null ? Infinity : timeOf(end);
      const shut = this.closures(collection, rule, timeOf(start), until).find((c) => c.holds(data));
      if (shut) refuse(rule.closed.message ?? message, `Closed${shut.to === Infinity ? "" : ` until ${this.clockOf(String(start).length === 10 ? new Date(shut.to).toISOString().slice(0, 10) : new Date(shut.to).toISOString())}`}${change.inTheWay(String(shut.id), rule.closed.in)}. Nothing was saved.`);
    }
    if (held && this.byItself(collection, rule)) return;
    if (rule.max !== undefined) return this.assertRoom(change, collection, id, data, rule);
    const params = new Params();
    const conditions = [
      "r.deleted_at IS NULL",
      ...by.map((name) => `${column(this.on.blueprint, collection, "r", name)} IS ${params.add(sqlScalar(data[name]))}`),
      ...(end === null ? [] : [`${column(this.on.blueprint, collection, "r", from)} < ${params.add(sqlScalar(end))}`]),
      ...(where ? [`(${condition(where, make(params))})`] : []),
      `r.id != ${params.add(id)}`,
    ];
    const near = this.on.query(
      `SELECT r.id AS id, ${column(this.on.blueprint, collection, "r", from)} AS start, ${compile(to, make(params))} AS until FROM ${table(collection)} r WHERE ${conditions.join(" AND ")} ORDER BY ${column(this.on.blueprint, collection, "r", from)} DESC LIMIT 10`, params);
    const hit = near.find((n) => n.start !== null && (n.until === null || String(n.until) > String(start)));
    if (hit) refuse(message, `Taken${change.inTheWay(String(hit.id))} from ${this.clockOf(hit.start)} to ${this.clockOf(hit.until)}. Nothing was saved.`);
  }

  /**
   * What is there already stays when a day is closed later, or there are fewer rooms than before. Whatever keeps to the time and the amount
   * it had takes nothing from anyone, so it is not looked at again, and its note or its guest can still be changed.
   */
  private heldBefore(change: Moving, collection: string, data: Data, rule: NoOverlap, start: unknown, end: unknown): boolean {
    const old = change.before;
    if (!old || (old[rule.from] ?? null) === null) return false;
    const fields = this.collection(collection).fields;
    const make = this.on.over(collection, change.now);
    const then = { data: old, at: change.now.toISOString(), by: "" };
    if (rule.where && !this.on.holds(rule.where, make, then)) return false;
    const last = isComputed(fields[rule.to]!) ? (this.on.evaluate([rule.to], make, then)[0] ?? null) : (old[rule.to] ?? null);
    const amount = (d: Data) => (rule.amount ? Number(d[rule.amount] ?? 1) : 1);
    if (!(amount(data) > 0 && amount(data) <= amount(old))) return false;
    return (rule.by ?? []).every((name) => alike(old[name], data[name]))
      && String(start) >= String(old[rule.from]) && (last === null || (end !== null && String(end) <= String(last)));
  }

  /** Whether only the fields of the record itself say when it takes time. What it reads elsewhere may have changed along with it. */
  private byItself(collection: string, { to, where }: NoOverlap): boolean {
    const { fields } = this.collection(collection);
    return !isComputed(fields[to]!) && (!where || pathsOf(where).every(([name, ...rest]) => !rest.length && !(Object.hasOwn(fields, name!) && isComputed(fields[name!]!))));
  }

  /** When nothing is open between two moments. Days are closed from the first to the last, both included. */
  private closures(collection: string, rule: NoOverlap, from: number, to: number): { id: string; from: number; to: number; holds: (data: Data) => boolean }[] {
    const closed = rule.closed!;
    const { fields } = this.collection(closed.in);
    const daily = fields[closed.from]!.type === "date";
    const hourly = this.collection(collection).fields[rule.from]!.type === "datetime";
    // Where times are booked, a day begins at midnight where the workspace is.
    const midnight = (day: number) => (hourly ? Date.parse(normalizeDateTime(new Date(day).toISOString().slice(0, 10), this.on.zone)!) : day);
    const text = (ms: number, more: number) => (daily ? new Date(ms + more).toISOString().slice(0, 10) : new Date(ms).toISOString());
    const params = new Params();
    // A day more on both sides, for what the time zone moves. The exact look comes after.
    const rows = this.on.query(
      `SELECT r.id AS id, r.data AS data FROM ${table(closed.in)} r WHERE r.deleted_at IS NULL AND ${closedUntil(this.on.blueprint, closed, "r")} >= ${params.add(text(from, -DAY))}` +
      `${to === Infinity ? "" : ` AND ${column(this.on.blueprint, closed.in, "r", closed.from)} < ${params.add(text(to, 2 * DAY))}`}`, params);
    const shared = (rule.by ?? []).filter((n) => Object.hasOwn(fields, n));
    return rows.flatMap((r) => {
      const data = JSON.parse(String(r.data)) as Data;
      if (data[closed.from] == null) return [];
      const [first, last] = [timeOf(data[closed.from]), timeOf((closed.to ? data[closed.to] : null) ?? (daily ? data[closed.from] : null))];
      return [{
        id: String(r.id), ...(daily ? { from: midnight(first), to: midnight(last + DAY) } : { from: first, to: last }),
        holds: (of: Data) => shared.every((n) => { const own = [data[n] ?? []].flat() as unknown[]; return !own.length || own.includes(of[n]); }),
      }].filter((c) => c.from < to && c.to > from);
    });
  }

  /** A time as it can be read and sent back. */
  private clockOf(value: SqlValue | undefined): string {
    if (value === null || value === undefined) return "no end yet";
    return String(value).length === 10 ? String(value) : `${localTime(new Date(String(value)), this.on.zone)} (${this.on.zone})`;
  }

  /** The stretches records take, for a rule with max. An index by when they end leaves out everything that is over. */
  private taken(collection: string, rule: NoOverlap, now: Date, by: (add: (value: unknown) => string) => string[], from: string, to: string | null, not?: string): SqlRow[] {
    const params = new Params();
    const add = (value: unknown) => params.add(value);
    const shared = [
      "r.deleted_at IS NULL", ...by(add), `${column(this.on.blueprint, collection, "r", rule.from)} IS NOT NULL`,
      ...(to === null ? [] : [`${column(this.on.blueprint, collection, "r", rule.from)} < ${add(to)}`]),
      ...(rule.where ? [`(${condition(rule.where, this.on.over(collection, now)(params))})`] : []),
      ...(not ? [`r.id != ${add(not)}`] : []),
    ].join(" AND ");
    const until = column(this.on.blueprint, collection, "r", rule.to);
    const pick = (end: string) => `SELECT r.id AS id, ${column(this.on.blueprint, collection, "r", rule.from)} AS start, ${until} AS until, ${rule.amount ? `coalesce(${column(this.on.blueprint, collection, "r", rule.amount)},1)` : "1"} AS amount${(rule.by ?? []).map((name, i) => `, ${column(this.on.blueprint, collection, "r", name)} AS b${i}`).join("")} FROM ${table(collection)} r WHERE ${end} AND ${shared}`;
    return this.on.query(`${pick(`${until} > ${add(from)}`)} UNION ALL ${pick(`${until} IS NULL`)}`, params);
  }

  /** How many fit at once, for each set of values in by. It is asked of a record with nothing but these. */
  private mostOf(collection: string, rule: NoOverlap, now: Date, sets: Data[]): (number | null)[] {
    if (typeof rule.max !== "string") return sets.map(() => (rule.max as number | undefined) ?? 1);
    const params = new Params();
    const rows = params.each(sets);
    const value = compile(rule.max, { ...this.on.over(collection, now)(params), bare: "r" });
    return this.on.query(`SELECT ${value} AS most FROM (SELECT key, NULL AS id, value AS data FROM ${rows}) r ORDER BY r.key`, params).map((r) => (r.most === null ? null : Number(r.most)));
  }

  /** Up to max at the same time, each taking amount. What counts is the busiest moment, not how many records touch this one. */
  private assertRoom({ now, quotes }: Moving, collection: string, id: string, data: Data, rule: NoOverlap) {
    const { by = [], from, to, message, amount } = rule;
    const [start, end] = [data[from], data[to] ?? null] as [string, string | null];
    const [most] = this.mostOf(collection, rule, now, [Object.fromEntries(by.map((name) => [name, data[name] ?? null]))]);
    const mine = amount ? Number(data[amount] ?? 1) : 1;
    if (!(mine > 0)) refuse(message, `${amount} must be more than 0. Nothing was saved.`);
    if (most === null || most === undefined) return refuse(message, `${quotes(`collections.${collection}.noOverlap[${this.on.blueprint.collections[collection]!.noOverlap!.indexOf(rule)}].max`) ? rule.max : "How many fit"} is empty, so nothing fits. Nothing was saved.`);
    const rows = this.taken(collection, rule, now, (add) => by.map((name) => `${column(this.on.blueprint, collection, "r", name)} IS ${add(sqlScalar(data[name]))}`), start, end, id);
    const { used, at } = busiest(rows.map((r) => ({ from: timeOf(r.start), to: timeOf(r.until), amount: Number(r.amount) })), timeOf(start), timeOf(end));
    if (used + mine <= most) return;
    const when = start.length === 10 ? new Date(at).toISOString().slice(0, 10) : new Date(at).toISOString();
    refuse(message, `At most ${most} at the same time. From ${this.clockOf(when)}, ${used} are taken and this needs ${mine}. Nothing was saved.`);
  }

  /** Where amount more fits, for each choice, the earliest first. */
  free(collection: string, rule: NoOverlap, now: Date, ask: { fixed: Data; open: string | undefined; choices: unknown[]; sets: Data[]; start: string; end: string; amount: number; windows: { from: number; to: number }[]; length: number; count: number }): { set: Data; gap: Gap }[] {
    const { open, choices, sets, start, end, count } = ask;
    const most = this.mostOf(collection, rule, now, sets);
    const spans = new Map<unknown, Span[]>(choices.map((choice) => [choice, []]));
    for (const r of this.spansOf(collection, rule, now, ask.fixed, open, choices, start, end)) spans.get(open === undefined ? null : r.choice)?.push({ from: timeOf(r.start), to: timeOf(r.until), amount: Number(r.amount) });
    // While it is closed, more is taken than there could ever be.
    for (const { holds, from, to } of rule.closed ? this.closures(collection, rule, timeOf(start), timeOf(end)) : [])
      sets.forEach((set, i) => { if (holds(set)) spans.get(choices[i])!.push({ from, to, amount: 1e12 }); });
    return sets.flatMap((set, i) => gaps(spans.get(choices[i])!, most[i] ?? 0, ask.amount, ask.windows, ask.length, count).map((gap) => ({ set, gap })))
      .sort((a, b) => a.gap.from - b.gap.from).slice(0, count);
  }

  /** What is taken between two moments, for several choices in one question. */
  private spansOf(collection: string, rule: NoOverlap, now: Date, fixed: Data, open: string | undefined, choices: unknown[], from: string, to: string): SqlRow[] {
    const at = open === undefined ? -1 : rule.by!.indexOf(open);
    if (rule.max !== undefined)
      return this.taken(collection, rule, now, (add) => [
        ...Object.entries(fixed).map(([n, v]) => `${column(this.on.blueprint, collection, "r", n)} IS ${add(sqlScalar(v))}`),
        ...(open === undefined ? [] : [`${column(this.on.blueprint, collection, "r", open)} IN (SELECT value FROM json_each(${add(choices)}))`]),
      ], from, to).map((r) => (at < 0 ? r : { ...r, choice: r[`b${at}`]! }));
    // These are apart from each other, so of all that began before, only the last can still go on.
    const params = new Params();
    const make = (alias: string) => this.on.over(collection, now, {}, alias)(params);
    const own = (alias: string) => [
      `${alias}.deleted_at IS NULL`, ...Object.entries(fixed).map(([n, v]) => `${column(this.on.blueprint, collection, alias, n)} IS ${params.add(sqlScalar(v))}`),
      ...(open === undefined ? [] : [`${column(this.on.blueprint, collection, alias, open)} = c.value`]), ...(rule.where ? [`(${condition(rule.where, make(alias))})`] : []),
    ].join(" AND ");
    const start = (alias: string) => column(this.on.blueprint, collection, alias, rule.from);
    const pick = (where: string) => `SELECT c.value AS choice, ${start("r")} AS start, ${compile(rule.to, make("r"))} AS until, 1 AS amount FROM ${params.each(choices)} c CROSS JOIN ${table(collection)} r WHERE ${where}`;
    return this.on.query(
      `${pick(`${own("r")} AND ${start("r")} >= ${params.add(from)} AND ${start("r")} < ${params.add(to)}`)} UNION ALL ` +
      pick(`r.id IN (SELECT e.id FROM ${table(collection)} e WHERE ${own("e")} AND ${start("e")} < ${params.add(from)} ORDER BY ${start("e")} DESC LIMIT 10)`), params);
  }
}
