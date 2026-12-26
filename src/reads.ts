import { rolesOf } from "./actors.ts";
import { fail, ObantoError } from "./errors.ts";
import type { Events } from "./events.ts";
import { pathsOf, table } from "./expr.ts";
import type { Past } from "./past.ts";
import type { Sight } from "./rights.ts";
import { type Db, PAGE_MAX, type SqlRow } from "./sql.ts";
import { DAY, duration, isDate, localDate } from "./time.ts";
import type { Actor, Blueprint, Data } from "./types.ts";

/**
 * Who read which records, and how many a day are enough, for the collections that say so with reads.
 *
 * An AI reads a thousand customers as easily as one, and nobody would notice. So whatever hands out what is in a record says here which one, with gave(),
 * and when the operation is over each is written down once a day for whoever got it. A record read again on the same day is no more than was known already:
 * it writes nothing and counts for nothing, so work goes on with what was read, also when the day's records are used up.
 * Everything is counted before it leaves: what would be too much is not handed out at all.
 */

/** How long it is kept unless keep says otherwise. */
const KEEP = "365d";
/** What a round of cleaning up takes away of one collection. */
const BATCH = 5000;
/** How far back the days go unless asked. */
const DAYS = 30;

/** What this needs of the workspace. */
export interface Counter {
  readonly db: Db;
  readonly blueprint: Blueprint;
  readonly zone: string;
  readonly events: Events;
  readonly past: Past;
  time(): Date;
  collection(name: unknown): unknown;
  runsWorkspace(actor: Actor): boolean;
  sight(actor: Actor, collection: string): Sight | null;
}
type Gave = Map<string, Set<string>>;
interface Fresh { collection: string; ids: string[]; used: number; limit: number | null }
type Over = Omit<Fresh, "ids"> & { more: number };
/** A record that shows something of others through its formulas says so under this name, which no field can have. */
export const THROUGH = "$through";

const settingsOf = (bp: Blueprint, collection: string) => {
  const reads = bp.collections[collection]?.reads;
  return reads === true ? {} : reads;
};
/** How many different records of a collection somebody may read a day. null is any number, also for the owner in person. Of several roles the tightest holds, as with writing. */
function limitOf(bp: Blueprint, collection: string, actor: Actor): number | null {
  const limit = settingsOf(bp, collection)?.limit;
  if (limit === undefined || (actor.role === "owner" && actor.kind === "person" && !actor.outside)) return null;
  if (typeof limit === "number") return limit;
  const own = rolesOf(actor).flatMap((role) => (Object.hasOwn(limit, role) ? limit[role]! : []));
  return own.length ? Math.min(...own) : (limit["*"] ?? null);
}

/** Whether reading is watched less than before. That is for a person to decide, or an AI could stop what watches it. */
export function watchesLess(bp: Blueprint, after: Blueprint, collection: string): boolean {
  const [was, is] = [settingsOf(bp, collection), settingsOf(after, collection)];
  if (!was) return false;
  if (!is) return true;
  const [a, b] = [was.limit, is.limit].map((limit) => (typeof limit === "number" ? { "*": limit } : (limit ?? {}))) as [Record<string, number>, Record<string, number>];
  const of = (limits: Record<string, number>, role: string) => limits[role] ?? limits["*"] ?? Infinity;
  return ["*", ...Object.keys(a), ...Object.keys(b)].some((role) => of(b, role) > of(a, role))
    || (is.tell ?? Infinity) > (was.tell ?? Infinity) || duration(is.keep ?? KEEP)! < duration(was.keep ?? KEEP)!;
}

/**
 * Records an expression shows something of, by the references that lead to them: "" is the record itself. Only of collections with reads. The id alone says nothing.
 * inside says that a formula leads there. It shows what it finds also to somebody who could not follow the reference themselves.
 */
export function shownBy(bp: Blueprint, collection: string, source: string): Map<string, { to: string; inside: boolean }> {
  const found = new Map<string, { to: string; inside: boolean }>();
  const met = new Set<string>();
  const walk = (at: string, expr: string, before: string[], inside = false) => {
    for (const path of pathsOf(expr)) {
      let here = at;
      const way = [...before];
      for (const [i, name] of path.entries()) {
        const field = bp.collections[here]?.fields[name];
        if (i < path.length - 1) {
          if (field?.type !== "ref") break;
          way.push(name);
          here = field.to;
          continue;
        }
        if (name === "id") break;
        if (settingsOf(bp, here)) found.set(way.join("."), { to: here, inside: inside || !!found.get(way.join("."))?.inside });
        const key = [...way, name].join(".");
        if (field?.type === "formula" && !met.has(key)) walk((met.add(key), here), field.expr, way, true);
      }
    }
  };
  walk(collection, source, []);
  return found;
}

export class Reads {
  private readonly home: Counter;
  constructor(home: Counter) {
    this.home = home;
  }
  /** What the operation that runs now handed out so far. null while nobody counts. */
  private open: Gave | null = null;
  /** Whoever it is handed out to, also while they look as somebody else. */
  private reader = "";

  private get db() {
    return this.home.db;
  }
  private known: { of: Blueprint; counted: Set<string> } | null = null;
  /** The collections that say so. A workspace without any does nothing of all this. */
  get counted(): ReadonlySet<string> {
    const bp = this.home.blueprint;
    if (this.known?.of !== bp) this.known = { of: bp, counted: new Set(Object.keys(bp.collections).filter((c) => bp.collections[c]!.reads)) };
    return this.known.counted;
  }
  /** Whether what is handed out now is counted. */
  get counts() {
    return this.open !== null;
  }

  /** Says that something of what is in these records was handed out. */
  gave(collection: string, ids: unknown[]) {
    const { open } = this;
    if (!open || !ids.length || !this.counted.has(collection)) return;
    if (!open.has(collection)) open.set(collection, new Set());
    for (const id of ids) if (typeof id === "string") open.get(collection)!.add(id);
  }
  /** The same for records as they are handed out. One that comes as an id alone says nothing. */
  handed(collection: string, records: Iterable<Data>) {
    if (this.open) for (const record of records) {
      if (Object.keys(record).some((name) => name !== "id" && name !== "version")) this.gave(collection, [record.id]);
      for (const [c, id] of (record[THROUGH] as [string, unknown][] | undefined) ?? []) this.gave(c, [id]);
    }
  }
  /** The same for changes that show what was in a record. What is new was in none before, unless it was deleted and comes back. */
  showed(changes: Data[]) {
    if (!this.open) return;
    const back = this.back(changes);
    for (const [i, c] of changes.entries()) if (c.collection && (back.has(i) || (c.before && Object.keys(c.before).length))) this.gave(String(c.collection), [c.record]);
  }
  /** Which of the changes would bring back a deleted record, such as the undo of deleting it. */
  back(changes: Data[]): Set<number> {
    const back = new Set<number>();
    if (!this.open) return back;
    for (const collection of this.counted) {
      const made = changes.flatMap((c, i) => (c.collection === collection && !c.before && c.after ? [{ i, id: String(c.record) }] : []));
      if (!made.length) continue;
      const known = new Set(this.db.all(`SELECT id FROM ${table(collection)} WHERE id IN (SELECT value FROM json_each(?)) AND deleted_at IS NOT NULL`, JSON.stringify(made.map((m) => m.id))).map((r) => String(r.id)));
      for (const { i, id } of made) if (known.has(id)) back.add(i);
    }
    return back;
  }
  /** Whether whoever reads made this themselves, and so knows what they wrote. */
  made = (by: unknown) => by === this.reader;
  /** Runs what looks at records without handing them out, or tells no more than their names. */
  aside<T>(run: () => T): T {
    const { open } = this;
    this.open = null;
    try {
      return run();
    } finally {
      this.open = open;
    }
  }

  /**
   * Runs an operation, and writes down what it hands out. When that is more than the day has left, it is refused. A write is done by then, and right,
   * so it stays, and only its answer comes without what is in the records.
   */
  during<T>(actor: Actor, writes: boolean, run: () => T): T {
    if (this.open || actor.kind === "public" || actor.kind === "system" || !this.counted.size) return run();
    const gave: Gave = (this.open = new Map());
    this.reader = actor.id;
    try {
      const result = run();
      const over = this.settle(actor, gave);
      if (!over) return result;
      if (!writes) throw over;
      const bare = (whole: unknown) => ({ ...Object.fromEntries(Object.entries(whole as Data).filter(([name]) => BARE.has(name))), withheld: `${over.message}, so the answer comes without what is in the records. ${over.hint}` });
      return (result instanceof Promise ? result.then(bare) : bare(result)) as T;
    } catch (e) {
      // A refusal can quote records too.
      throw (e instanceof ObantoError && gave.size && e.code !== "too_many" && this.settle(actor, gave)) || e;
    } finally {
      this.open = null;
    }
  }

  /** What a file would hand out, page by page, before the first of it is sent. A file that breaks off in the middle would help nobody. */
  async before(actor: Actor, pages: (collect: <T>(run: () => T) => T) => AsyncIterable<unknown>) {
    if (![...this.counted].some((c) => limitOf(this.home.blueprint, c, actor) !== null)) return;
    const gave: Gave = new Map();
    const collect = <T>(run: () => T): T => {
      this.open = gave;
      try {
        return run();
      } finally {
        this.open = null;
      }
    };
    for await (const _ of pages(collect)) {
      const over = this.tooMuch(this.fresh(actor, gave));
      if (over) throw this.stop(actor, over);
    }
  }

  private settle(actor: Actor, gave: Gave): ObantoError | null {
    if (!gave.size) return null;
    const fresh = this.fresh(actor, gave);
    if (!fresh.length) return null;
    const over = this.tooMuch(fresh);
    if (over) return this.stop(actor, over);
    this.write(actor, fresh);
    return null;
  }

  private write(actor: Actor, fresh: Fresh[]) {
    const now = this.home.time();
    const day = this.day;
    const [agent, via] = [actor.kind === "agent" ? 1 : 0, actor.app ?? null];
    this.db.tx(() => {
      for (const { collection, ids, used, limit } of fresh) {
        this.db.all("INSERT OR IGNORE INTO reads(collection,record,member,day,at,agent,via) SELECT ?1, value, ?2, ?3, ?4, ?5, ?6 FROM json_each(?7)", collection, actor.id, day, now.toISOString(), agent, via, JSON.stringify(ids));
        this.db.all("INSERT INTO read_days(collection,day,member,agent,records) VALUES(?,?,?,?,?) ON CONFLICT DO UPDATE SET records = records + excluded.records", collection, day, actor.id, agent, ids.length);
        const tell = settingsOf(this.home.blueprint, collection)?.tell;
        if (tell !== undefined && used < tell && used + ids.length >= tell) this.tell(actor, collection, used + ids.length, limit, false);
      }
    });
  }

  // ---- Together with a copy for a trial: whatever somebody reads in one of the two counts in both ----

  /** What somebody read today, of the collections where it matters how much. */
  today(member: string): SqlRow[] {
    const some = [...this.counted].filter((c) => { const { limit, tell } = settingsOf(this.home.blueprint, c)!; return limit !== undefined || tell !== undefined; });
    return some.length ? this.db.all("SELECT r.collection, r.record, r.agent FROM json_each(?) c CROSS JOIN reads r INDEXED BY reads_day WHERE r.collection = c.value AND r.day = ? AND r.member = ?", JSON.stringify(some), this.day, member) : [];
  }
  /** In the copy: what they read in the real one before. */
  alsoRead(member: string, rows: SqlRow[]) {
    const some = rows.filter((r) => this.counted.has(String(r.collection)));
    if (some.length) this.db.tx(() => {
      const made = this.db.all("INSERT OR IGNORE INTO reads(collection,record,member,day,at,agent) SELECT value->>'collection', value->>'record', ?1, ?2, '', value->>'agent' FROM json_each(?3) RETURNING collection, agent", member, this.day, JSON.stringify(some));
      const count = new Map<string, number>();
      for (const { collection, agent } of made) count.set(`${collection}/${agent}`, (count.get(`${collection}/${agent}`) ?? 0) + 1);
      for (const [key, n] of count) this.db.all("INSERT INTO read_days(collection,day,member,agent,records) VALUES(?,?,?,?,?) ON CONFLICT DO UPDATE SET records = records + excluded.records", key.split("/")[0]!, this.day, member, Number(key.split("/")[1]), n);
    });
  }
  /** In the copy: what they read there from a moment on. */
  from(member: string, at: string): { collection: string; ids: string[] }[] {
    return [...this.counted].flatMap((collection) => {
      const ids = this.db.all("SELECT record FROM reads INDEXED BY reads_day WHERE collection = ? AND day = ? AND member = ? AND at >= ?", collection, this.day, member, at).map((r) => String(r.record));
      return ids.length ? [{ collection, ids }] : [];
    });
  }
  /** In the copy: how often they were stopped today, by collection. */
  stops = (member: string): Record<string, number> => (this.counted.size ? Object.fromEntries(this.db.all("SELECT collection, sum(stopped) n FROM json_each(?) c CROSS JOIN read_days WHERE collection = c.value AND day = ? AND member = ? GROUP BY collection", JSON.stringify([...this.counted]), this.day, member).map((r) => [String(r.collection), Number(r.n)])) : {});
  /** In the real one: what they read in the copy. It is known already, so this refuses nothing. */
  learn(actor: Actor, list: { collection: string; ids: string[] }[], stopped: string[]) {
    // What was made in the copy is nobody's here.
    const known = list.filter((one) => this.counted.has(one.collection)).map(({ collection, ids }) => [collection, new Set(this.db.all(`SELECT id FROM ${table(collection)} WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids)).map((r) => String(r.id)))] as const);
    const fresh = this.fresh(actor, new Map(known.filter(([, ids]) => ids.size)));
    if (fresh.length) this.write(actor, fresh);
    for (const collection of stopped) if (this.counted.has(collection)) this.stop(actor, { collection, more: 1, used: this.used(actor, collection), limit: limitOf(this.home.blueprint, collection, actor) });
  }

  private get day() {
    return localDate(this.home.time(), this.home.zone);
  }

  /** Those of the records that they had not read today. */
  private fresh(actor: Actor, gave: Gave): Fresh[] {
    const bp = this.home.blueprint;
    return [...gave].flatMap(([collection, all]) => {
      const found = this.db.all("SELECT value AS id FROM json_each(?) WHERE NOT EXISTS (SELECT 1 FROM reads WHERE collection = ? AND record = value AND member = ? AND day = ?)", JSON.stringify([...all]), collection, actor.id, this.day);
      if (!found.length) return [];
      const limit = limitOf(bp, collection, actor);
      return [{ collection, ids: found.map((r) => String(r.id)), limit, used: limit === null && settingsOf(bp, collection)?.tell === undefined ? 0 : this.used(actor, collection) }];
    });
  }
  /** What the owner reads in person is not taken from what their AI may read. */
  private used = (actor: Actor, collection: string) =>
    Number(this.db.all(`SELECT sum(records) n FROM read_days WHERE collection = ? AND day = ? AND member = ?${actor.role === "banto" ? " AND agent = 1" : ""}`, collection, this.day, actor.id)[0]?.n ?? 0);
  private tooMuch(fresh: Fresh[]): Over | null {
    const found = fresh.find(({ limit, used, ids }) => limit !== null && used + ids.length > limit);
    return found ? { ...found, more: found.ids.length } : null;
  }

  private stop(actor: Actor, { collection, more, used, limit }: Over): ObantoError {
    this.db.tx(() => {
      this.db.all("INSERT INTO read_days(collection,day,member,agent,stopped) VALUES(?,?,?,?,1) ON CONFLICT DO UPDATE SET stopped = stopped + 1", collection, this.day, actor.id, actor.kind === "agent" ? 1 : 0);
      this.tell(actor, collection, used, limit, true);
    });
    return this.refusal(actor, collection, limit ?? 0, more, used);
  }
  private refusal(actor: Actor, collection: string, limit: number, more: number, used: number) {
    // Something of it can show in a collection they read, while they do not know of this one.
    const what = this.home.sight(actor, collection) ? `of ${collection}` : "of what this shows";
    return new ObantoError(
      "too_many", `Your role reads up to ${limit} different records ${what} a day, and this would be ${more} more after ${used} today`,
      `${used < limit ? `Ask for fewer: ${limit - used} are left. ` : ""}What was read today can be read again. To count and add up, use summarize. If the work needs more, tell the person: the owner can raise it in reads of the collection, and a new day begins at midnight in ${this.home.zone}.`,
      undefined, { entry: "error_readEnough", values: { n: limit } });
  }

  /** Refuses an export that can never fit, when its link is made. */
  fits(actor: Actor, collection: string, count: number) {
    const limit = limitOf(this.home.blueprint, collection, actor);
    if (limit !== null && count > limit) throw this.stop(actor, { collection, more: count, used: this.used(actor, collection), limit });
  }

  /** The smallest or largest of words is what stands in one record, and which one nobody could write down. */
  assertNoWords(value: unknown) {
    if (typeof value === "string" && !/^\d{4}-\d\d(-\d\d|$)/.test(value)) fail("invalid", "min and max of a text show what is in a record, and the workspace writes down which one is read", "Use find with sort and limit: 1 instead.");
  }

  private tell(actor: Actor, collection: string, records: number, limit: number | null, stopped: boolean) {
    this.home.events.happened(`${collection}.read_much`, `${collection}:${actor.id}:${this.day}:${stopped ? "stopped" : "much"}`, {
      member: actor.id, name: actor.name, ai: actor.kind === "agent", app: actor.app ?? null, from: collection, records, limit, stopped, day: this.day,
    });
  }

  // ---- Looking ----

  /** Whoever reads what others did sees what they read, in the collections they see themselves. */
  mayLook = (actor: Actor) => actor.kind !== "public" && this.counted.size > 0 && this.home.past.reader(actor) !== null;

  /** What a role is told of it before it reads. */
  about(actor: Actor, collection: string): Data | null {
    if (!this.counted.has(collection) || actor.kind === "public") return null;
    const limit = limitOf(this.home.blueprint, collection, actor);
    return { recorded: true, ...(limit === null ? {} : { perDay: limit, left: Math.max(0, limit - this.used(actor, collection)) }) };
  }

  list(actor: Actor, input: Data): Data {
    const { collection, id, by, day, from, cursor } = input as Record<string, string | undefined>;
    const reader = this.home.past.reader(actor)!;
    // Whoever sees some of the records is not told which others there are.
    const seen = [...this.counted].filter((c) => { const sight = this.home.sight(reader, c); return sight && !sight.where; });
    if (collection !== undefined && !seen.includes(collection)) return fail("not_found", `Nobody writes down who reads "${collection}"`, `You can use: ${seen.join(", ") || "none"}. A collection needs reads.`);
    for (const [name, value] of Object.entries({ day, from })) if (value !== undefined && !isDate(value)) fail("invalid", `${name} is a date, such as 2027-05-01`);
    if ((id !== undefined || day !== undefined) && collection === undefined) return fail("invalid", `${id !== undefined ? "id" : "day"} goes with collection`);
    const person = (r: Data): Data => ({ by: r.member, ...(r.agent ? { ai: true } : {}), ...(r.via ? { via: r.via } : {}) });
    const limit = Math.min(Math.max(1, Number(input.limit ?? 100)), PAGE_MAX);
    const more = (rows: unknown[]) => rows.length > limit;
    if (id !== undefined) {
      const rows = this.db.all(`SELECT * FROM reads WHERE collection = ? AND record = ?${by === undefined ? "" : " AND member = ?"} ORDER BY day DESC, at DESC LIMIT ${limit + 1}`, collection!, id, ...(by === undefined ? [] : [by]));
      return { reads: rows.slice(0, limit).map((r) => ({ day: r.day, at: r.at, ...person(r) })), ...(more(rows) ? { more: true } : {}) };
    }
    if (day !== undefined) {
      const [member = "", record = ""] = (cursor ?? "").split("/");
      const rows = this.db.all(`SELECT * FROM reads WHERE collection = ? AND day = ? AND (member, record) > (?, ?)${by === undefined ? "" : " AND member = ?"} ORDER BY member, record LIMIT ${limit + 1}`, collection!, day, member, record, ...(by === undefined ? [] : [by]));
      const last = rows[limit - 1];
      return { records: rows.slice(0, limit).map((r) => ({ id: r.record, at: r.at, ...person(r) })), next: more(rows) ? `${String(last!.member)}/${String(last!.record)}` : null };
    }
    const since = from ?? localDate(new Date(this.home.time().getTime() - (DAYS - 1) * DAY), this.home.zone);
    const rows = this.db.all(
      `SELECT d.* FROM json_each(?) c CROSS JOIN read_days d WHERE d.collection = c.value AND d.day >= ?${by === undefined ? "" : " AND d.member = ?"} ORDER BY d.day DESC, d.records DESC LIMIT ${limit + 1}`,
      JSON.stringify(collection === undefined ? seen : [collection]), since, ...(by === undefined ? [] : [by]));
    return { since, days: rows.slice(0, limit).map((r) => ({ day: r.day, collection: r.collection, ...person(r), records: r.records, ...(r.stopped ? { stopped: r.stopped } : {}) })), ...(more(rows) ? { more: true } : {}) };
  }

  /** Lets go of what was kept long enough. What is left for the next round is only old. */
  sweep(now: Date) {
    for (const collection of this.counted) {
      const until = localDate(new Date(now.getTime() - duration(settingsOf(this.home.blueprint, collection)!.keep ?? KEEP)!), this.home.zone);
      this.db.all(`DELETE FROM reads WHERE (collection, record, member, day) IN (SELECT collection, record, member, day FROM reads WHERE collection = ? AND day < ? LIMIT ${BATCH})`, collection, until);
      this.db.all("DELETE FROM read_days WHERE collection = ? AND day < ?", collection, until);
    }
  }
}

/** What the answer to a write may always say. */
const BARE = new Set(["change", "state", "preview", "url", "path", "deleted", "updated", "created", "ids", "undone", "restored", "done", "needsApproval", "alsoRan"]);
