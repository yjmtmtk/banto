import { voiceOf } from "./actors.ts";
import { add, changesOf, differing, type Entry, type Places, type Tx } from "./change.ts";
import { fail } from "./errors.ts";
import { belongs, column, compile, computeAll, condition, scope, staysOf, table, type Way } from "./expr.ts";
import { alike } from "./json.ts";
import { apart, back } from "./links.ts";
import { commonStart, type Db, hasOne, namesOne, Params, type SqlRow, stripped } from "./sql.ts";
import { type Actor, type Blueprint, type Data, isComputed, isFound } from "./types.ts";

/**
 * What is settled stays as it is: a bill that was sent, with the orders in it. A record is closed while the condition in lock is true for it, or while
 * one it belongs to (with) is closed. Whether it is, and what it goes on showing, stands in the column kept of its row: by, the change that closed it;
 * as, the values of its computed fields that stay; of, the records elsewhere that those were read from. Wherever a computed field is read, expr.ts takes
 * the kept value first, so totals, lists and exports all see the same.
 *
 * While a change goes on, kept says how things were before it. Only at its end is anything closed.
 */

/** Whether records of this collection can be closed. */
export const closes = (bp: Blueprint, collection: string) => staysOf(bp).has(collection);

interface Bond { child: string; via: string; parent: string }
const known = new WeakMap<Blueprint, { bonds: Bond[]; order: string[] }>();
/** What belongs to what, and the collections that can be closed, each after those it belongs to. */
function groupsOf(bp: Blueprint) {
  const there = known.get(bp);
  if (there) return there;
  const bonds = [...belongs(bp)].flatMap((name) => {
    const [child, via] = name.split(".") as [string, string];
    const field = bp.collections[child]?.fields[via];
    return field?.type === "ref" ? [{ child, via, parent: field.to }] : [];
  });
  const order: string[] = [];
  const visit = (collection: string, way: string[] = []) => {
    if (order.includes(collection) || way.includes(collection)) return;
    for (const { child, parent } of bonds) if (child === collection) visit(parent, [...way, collection]);
    order.push(collection);
  };
  for (const collection of staysOf(bp).keys()) visit(collection);
  const found = { bonds, order };
  known.set(bp, found);
  return found;
}

/** Checks what a lock says, while a blueprint is checked. Whether its condition can be read has been tried by then. */
export function checkLocks(bp: Blueprint, bad: (at: string, message: string) => void) {
  for (const [collection, { lock, fields }] of Object.entries(bp.collections)) {
    if (!lock) continue;
    const at = `collections.${collection}.lock`;
    const others = new Set<string>();
    let clock = false;
    try {
      condition(lock.when, scope({
        blueprint: bp, params: new Params(), now: new Date(0), row: { collection, alias: "r" }, live: true, clock: () => void (clock = true),
        trail: { ways: new Map(), hear: (way, c, name) => { if (way.hops.length || (fields[name] && (isComputed(fields[name]) || isFound(fields[name])))) others.add(way.hops.length ? `${c}.${name}` : name); } },
      }));
    } catch {
      continue;
    }
    if (clock) bad(`${at}.when`, "cannot look at the clock, because a record is closed by a change, not by time passing. Let a job set the field when it is time");
    if (others.size) bad(`${at}.when`, `can only use fields that are written in the record itself. It uses ${[...others].join(", ")}`);
    if (!whenReads(bp, collection).size) bad(`${at}.when`, "has to use a field of the record, such as closedOn != null");
  }
  const { bonds } = groupsOf(bp);
  const under = (from: string, seen: Set<string>): Set<string> => {
    for (const { child, parent } of bonds) if (parent === from && !seen.has(child)) under(child, seen.add(child));
    return seen;
  };
  for (const [collection, { lock }] of Object.entries(bp.collections)) if (lock && under(collection, new Set()).has(collection)) bad(`collections.${collection}.lock.with`, "comes back to this collection. What belongs to a record cannot have it belong to itself");
}

/** The fields that say whether a record is closed. */
function whenReads(bp: Blueprint, collection: string): Set<string> {
  const found = new Set<string>();
  condition(bp.collections[collection]!.lock!.when, scope({ blueprint: bp, params: new Params(), now: new Date(0), row: { collection, alias: "r" }, live: true, trail: { ways: new Map(), hear: (_, __, name) => void found.add(name) } }));
  return found;
}

const sources = new WeakMap<Blueprint, Map<string, Record<string, string[]>>>();
/** All the fields that what stays of a closed record is computed from, as in "customers.name". A count or a sum has no words. */
function sourcesOf(bp: Blueprint, collection: string): Record<string, string[]> {
  const all = sources.get(bp) ?? new Map<string, Record<string, string[]>>();
  sources.set(bp, all);
  if (!all.has(collection)) all.set(collection, Object.fromEntries([...staysOf(bp).get(collection)!.keys()].flatMap((field) => {
    const def = bp.collections[collection]!.fields[field]!;
    if (def.type === "rollup" && (def.op === "count" || def.op === "sum")) return [];
    const found = new Set<string>();
    compile(field, scope({ blueprint: bp, params: new Params(), now: new Date(0), row: { collection, alias: "r" }, live: true, totals: () => null, trail: { ways: new Map(), hear: (_, at, name) => void found.add(`${at}.${name}`) } }));
    found.delete(`${collection}.${field}`);
    return [[field, [...found]]];
  })));
  return all.get(collection)!;
}

/** How a value of a closed record came by what stands in another: first along what is closed with it (within), then along references from one of those (at). Where it was a total beyond them, no reference leads there. */
function partedAt(bp: Blueprint, collection: string, { hops }: Way) {
  const by = belongs(bp);
  const out = hops.findIndex((hop) => "ref" in hop && !by.has(`${hop.from}.${hop.ref}`));
  const along = hops.slice(out).flatMap((hop) => ("ref" in hop ? [hop.ref] : []));
  return { within: hops.slice(0, out), at: (hops[out] as { from: string }).from, along, traced: along.length === hops.length - out };
}

const holds = (bp: Blueprint, collection: string, alias: string, params: Params) => {
  const { lock } = bp.collections[collection]!;
  return lock ? [`(${condition(lock.when, scope({ blueprint: bp, params, now: new Date(0), row: { collection, alias } }))}) IS 1`] : [];
};

/**
 * Whether a record is closed or will be when this change is complete, as SQL. A bill may be found by a match that asks for one still open. The orders in it
 * do not leave it because it closes.
 */
export function closing(bp: Blueprint, collection: string, alias: string, params: Params, below: string[] = []): string {
  const up = groupsOf(bp).bonds.filter((b) => b.child === collection && ![...below, collection].includes(b.parent));
  return `(${[`${alias}.kept IS NOT NULL`, ...holds(bp, collection, alias, params), ...up.map(({ via, parent }) => {
    const p = `p${below.length + 1}`;
    return `EXISTS (SELECT 1 FROM ${table(parent)} ${p} WHERE ${p}.id = ${column(bp, collection, alias, via)} AND ${closing(bp, parent, p, params, [...below, collection])})`;
  })].join(" OR ")})`;
}

/** What this needs of the workspace. */
export interface Vault {
  readonly db: Db;
  readonly blueprint: Blueprint;
  query(sql: string, params: Params): SqlRow[];
  visible(actor: Actor, collection: string, id: string): Data | null;
  quotes(actor: Actor, place: string): boolean;
  repoint(tx: Tx, collection: string, field: string, moves: { id: string; to: string | null }[]): void;
}

/** How many ids go into one statement. */
const AT_ONCE = 20_000;

/** What the row of a closed record keeps. from says, for a value read beyond what is closed with it, in which collections; one with ALL is a total no id leads to. */
interface Kept { by: string; as: Data; of: string[]; from?: Record<string, string[]>; /** All the fields each value was computed from, but for numbers. Missing before 0.41.0. */ read?: Record<string, string[]> }
const ALL = "*";
/** Whether a value can hold words of somebody. A number says nothing of anybody. */
const wordy = (value: unknown) => typeof value === "string" || (typeof value === "object" && value !== null);

export class Locks {
  private readonly home: Vault;
  constructor(home: Vault) {
    this.home = home;
  }

  // ---- While a change goes on ----

  /**
   * Refuses what would change something closed, whoever or whatever wrote it, and opens what is to be opened. Goes by how things were before the change.
   * Gives the records that were opened: they follow everything again, so their links have to be looked for.
   */
  judge(tx: Tx): Places {
    const { blueprint: bp } = this.home;
    const written = [...tx.unjudged].map((key) => tx.entries.get(key)!).filter((e) => closes(bp, e.collection));
    tx.unjudged.clear();
    // A file that has to go goes, wherever it is.
    if (!written.length || tx.op === "delete_file") return new Map();
    const { by, bars, loose, turned } = this.look(tx, written);
    if (!by.size) return new Map();
    for (const at of bars.values()) this.refuse(tx.actor, at);
    const opened = this.open(loose, [tx.id, tx.undoes ?? ""], tx);
    // What its condition reads changed, and it is closed all the same.
    for (const [collection, ids] of turned) for (const id of this.closedOf(collection, [...ids])) this.refuse(tx.actor, { collection, id });
    for (const [collection, ids] of opened) for (const id of ids) tx.opened.set(`${collection}/${id}`, by.get(`${collection}/${id}`) ?? "");
    return opened;
  }

  /** Which of these changes something closed does not let through, before any of them is written. */
  bars(tx: Tx, changes: Entry[]): Set<string> {
    const some = changes.filter((e) => closes(this.home.blueprint, e.collection));
    return new Set(some.length ? this.look(tx, some).bars.keys() : []);
  }

  /** What these changes meet that is closed: by which change, which of them it bars, what may open, and where a condition was touched. */
  private look(tx: Tx, written: Entry[]) {
    const { blueprint: bp } = this.home;
    const { bonds } = groupsOf(bp);
    const parents = (collection: string, data: Data | null) => bonds.flatMap(({ child, via, parent }) => (child === collection && typeof data?.[via] === "string" ? [{ via, collection: parent, id: data[via] }] : []));

    const places: Places = new Map();
    for (const { collection, record, before, after } of written) {
      if (before) add(places, collection, [record]);
      for (const p of [...parents(collection, before), ...parents(collection, after)]) add(places, p.collection, [p.id]);
    }
    /** The change that closed each of those that were closed before this one. */
    const by = new Map(tx.opened);
    for (const [collection, ids] of places)
      for (const r of this.home.db.all(`SELECT id, kept->>'$.by' AS by FROM ${table(collection)} WHERE id IN (SELECT value FROM json_each(?)) AND kept IS NOT NULL`, JSON.stringify([...ids]))) by.set(`${collection}/${String(r.id)}`, String(r.by));
    const [loose, turned]: [Places, Places] = [new Map(), new Map()];
    const bars = new Map<string, { collection: string; id: string }>();
    if (!by.size) return { by, bars, loose, turned };
    // An import that goes on in batches is one change. And what is taken back goes back to before it was closed.
    const held = (key: string) => by.has(key) && by.get(key) !== tx.id && by.get(key) !== tx.undoes;

    const born = this.bornClosed(tx, written, by, parents);
    for (const { collection, record, before, after } of written) {
      const key = `${collection}/${record}`;
      if (born.has(key)) bars.set(key, born.get(key)!);
      if (tx.reclosed?.has(key)) continue;
      const [was, is] = [parents(collection, before), parents(collection, after)];
      const joins = is.find((p) => held(`${p.collection}/${p.id}`) && !was.some((w) => w.via === p.via && w.id === p.id));
      if (joins) bars.set(key, joins);
      if (held(key)) {
        const { fields, lock } = bp.collections[collection]!;
        const holder = was.find((p) => by.has(`${p.collection}/${p.id}`));
        // Its own condition can be made untrue, and some fields go on. What belongs to something else is opened with that.
        const free = holder ? [] : (lock?.except ?? []);
        const own = holder ? new Set<string>() : whenReads(bp, collection);
        const changed = after ? differing(before!, after).filter((name) => !free.includes(name) && !(tx.opened.has(key) && isFound(fields[name]))) : [];
        if (!after || changed.some((name) => !own.has(name))) bars.set(key, holder ?? { collection, id: record });
        else if (changed.length) add(turned, collection, [record]);
      }
      for (const p of [{ collection, id: record }, ...was, ...is]) if (by.has(`${p.collection}/${p.id}`)) add(loose, p.collection, [p.id]);
    }
    return { by, bars, loose, turned };
  }

  /**
   * What an undo would delete though it was closed as it was made, and what was made with it and belongs to it. It was never open, so there is nothing it
   * could go back to, and it stays like all that is closed. What an import brought in goes as a whole.
   */
  private bornClosed(tx: Tx, written: Entry[], by: Map<string, string>, parents: (collection: string, data: Data | null) => { collection: string; id: string }[]) {
    const born = new Map<string, { collection: string; id: string }>();
    if (!tx.undoes || tx.unloads) return born;
    const gone = written.filter((e) => e.before && !e.after && by.get(`${e.collection}/${e.record}`) === tx.undoes);
    for (const [collection, those] of Map.groupBy(gone, (e) => e.collection)) {
      const params = new Params();
      const [own] = holds(this.home.blueprint, collection, "r", params);
      if (own) for (const { id } of this.home.query(`SELECT r.id AS id FROM ${table(collection)} r WHERE ${own} AND r.id IN (SELECT value FROM ${params.each(those.map((e) => e.record))})`, params)) born.set(`${collection}/${String(id)}`, { collection, id: String(id) });
    }
    for (let before = -1; before < born.size; ) {
      before = born.size;
      for (const e of gone) {
        const at = parents(e.collection, e.before).map((p) => born.get(`${p.collection}/${p.id}`)).find(Boolean);
        if (at && !born.has(`${e.collection}/${e.record}`)) born.set(`${e.collection}/${e.record}`, at);
      }
    }
    return born;
  }

  /** Before a change is judged that takes back an opening: what was opened is closed again and shows what it showed. */
  reclose(tx: Tx, undone: string): void {
    const { blueprint: bp, db } = this.home;
    tx.reclosed = new Set();
    const { bonds, order } = groupsOf(bp);
    if (!order.length || !db.all("SELECT 1 FROM opened WHERE tx = ? LIMIT 1", undone).length) return;
    const again: Places = new Map();
    for (const collection of order) {
      const written = [...tx.entries.values()].filter((e) => e.collection === collection && e.after).map((e) => e.record);
      const roots = this.home.query(...((p) => [`SELECT r.id AS id FROM ${table(collection)} r WHERE r.id IN (SELECT value FROM ${p.each(written)}) AND r.kept IS NULL AND EXISTS (SELECT 1 FROM opened o WHERE o.tx = ${p.add(undone)} AND o.collection = '${collection}' AND o.record = r.id) AND ${this.isShut(collection, p)}`, p] as [string, Params])(new Params())).map((r) => String(r.id));
      const ups = bonds.filter((b) => b.child === collection && again.get(b.parent)?.size);
      const parts = ups.map((b) => ({ via: b.via, ids: JSON.stringify([...again.get(b.parent)!]) }));
      if (!roots.length && !parts.length) continue;
      const rows = db.all(
        `SELECT o.record AS id, o.data AS then_, r.data AS now, r.kept IS NULL AND r.deleted_at IS NULL AS open FROM opened o LEFT JOIN ${table(collection)} r ON r.id = o.record WHERE o.tx = ? AND o.collection = '${collection}' AND (${["o.record IN (SELECT value FROM json_each(?))", ...parts.map(({ via }) => `o.data->>'$.${via}' IN (SELECT value FROM json_each(?))`)].join(" OR ")})`,
        undone, JSON.stringify(roots), ...parts.map((p) => p.ids));
      const known = new Set(rows.map((r) => String(r.id)));
      const isRoot = new Set(roots);
      const later = (id: string) => fail("conflict", `"${id}" in ${collection} has changed since, or came later`, "It belongs to what this would close again as it was. Undo the newer changes first, or close it with update, and it stays as it is now.");
      for (const { via, ids } of parts)
        for (const r of db.all(`SELECT id FROM ${table(collection)} r WHERE ${column(bp, collection, "r", via)} IN (SELECT value FROM json_each(?)) AND r.deleted_at IS NULL`, ids)) if (!known.has(String(r.id))) later(String(r.id));
      const moves = new Map<string, { id: string; to: string | null }[]>();
      for (const r of rows) {
        const id = String(r.id);
        const [then, now] = [r.then_, r.now].map((d) => apart(bp, collection, d ? (JSON.parse(String(d)) as Data) : {})) as [ReturnType<typeof apart>, ReturnType<typeof apart>];
        const free = isRoot.has(id) ? (bp.collections[collection]!.lock?.except ?? []) : [];
        if (!r.open || differing(then.own, now.own).some((name) => !free.includes(name))) later(id);
        for (const [name, field] of Object.entries(bp.collections[collection]!.fields))
          if (isFound(field) && !alike(then.links[name], now.links[name])) moves.set(name, [...(moves.get(name) ?? []), { id, to: (then.links[name] as string | undefined) ?? null }]);
        tx.reclosed.add(`${collection}/${id}`);
      }
      for (const [field, list] of moves) this.home.repoint(tx, collection, field, list);
      const all = JSON.stringify([...known]);
      db.all(`UPDATE ${table(collection)} SET kept = (SELECT o.kept FROM opened o WHERE o.tx = ? AND o.collection = '${collection}' AND o.record = id) WHERE id IN (SELECT value FROM json_each(?))`, undone, all);
      add(again, collection, [...known]);
    }
  }

  private refuse(actor: Actor, at: { collection: string; id: string }): never {
    const { blueprint: bp, db } = this.home;
    // Named is the one whose own condition holds: the bill, not the order through which a line is closed.
    const above = ({ collection, id }: typeof at): typeof at => {
      for (const { via, parent } of groupsOf(bp).bonds.filter((b) => b.child === collection)) {
        const up = db.all(`SELECT p.id FROM ${table(collection)} r JOIN ${table(parent)} p ON p.id = ${column(bp, collection, "r", via)} WHERE r.id = ? AND p.kept IS NOT NULL`, id)[0];
        if (up) return above({ collection: parent, id: String(up.id) });
      }
      return { collection, id };
    };
    const { collection, id } = above(at);
    const { label, lock } = bp.collections[collection]!;
    const speak = voiceOf(actor);
    const values = { what: label ?? collection };
    const visible = this.home.visible(actor, collection, id);
    const seen = visible ? `"${id}" in ${collection}` : `The record of ${collection} it belongs to`;
    const how = !lock || !visible || !this.home.quotes(actor, `collections.${collection}.lock.when`) ? "" : ` where ${lock.when}${lock.except?.length ? `. Of it, only ${lock.except.join(", ")} can change` : ""}. To open it, change ${[...whenReads(bp, collection)].join(" or ")} so that this is no longer so, in a change of its own`;
    return fail("refused", lock?.message ?? speak.t("closed", values), `${seen} is closed${how}. Nothing was saved.`, undefined, lock?.message ? { words: lock.message } : { entry: "closed", values });
  }

  /** Closes what is to be closed now that the change is complete, with what belongs to it, and stores what stays. */
  close(tx: Tx): void {
    const { blueprint: bp } = this.home;
    const some: Places = new Map();
    for (const e of tx.entries.values()) if (e.after && bp.collections[e.collection]?.lock) add(some, e.collection, [e.record]);
    for (const key of tx.opened.keys()) { const at = key.indexOf("/"); add(some, key.slice(0, at), [key.slice(at + 1)]); }
    if (!some.size) return;
    // Opened and closed again in one change would be a way around all of this.
    for (const [collection, ids] of this.shut(tx.id, some))
      for (const id of ids) if (![undefined, tx.id, tx.undoes].includes(tx.opened.get(`${collection}/${id}`))) this.refuse(tx.actor, { collection, id });
  }

  /** Records that stay as they were though something they show was changed elsewhere, for whoever changed it. */
  notice(tx: Tx): void {
    const { blueprint: bp, db } = this.home;
    const known = new Map<string, string[]>();
    const written = changesOf(tx).filter((e) => e.before && e.after);
    for (const [collection, fields] of written.length ? staysOf(bp) : [])
      for (const [name, { way, collection: at, field }] of [...fields].flatMap(([name, all]) => all.map((b) => [name, b] as const))) {
        // Several fields often read the same.
        const key = JSON.stringify([collection, way, field]);
        if (!known.has(key)) {
          const ids = written.filter((e) => e.collection === at && !alike(e.before![field], e.after![field])).map((e) => e.record);
          known.set(key, ids.length ? this.closedOf(collection, back(db, bp, way.hops, ids)) : []);
        }
        add(tx.stayed, `${collection}.${name}`, known.get(key)!);
      }
  }

  private closedOf = (collection: string, ids: string[]) => this.home.db.all(`SELECT id FROM ${table(collection)} WHERE id IN (SELECT value FROM json_each(?)) AND kept IS NOT NULL`, JSON.stringify(ids)).map((r) => String(r.id));

  // ---- Opening and closing ----

  /** Whether r is to be closed: its own condition holds, or something it belongs to is closed. */
  private isShut(collection: string, params: Params): string {
    const { blueprint: bp } = this.home;
    return `(${[
      ...holds(bp, collection, "r", params),
      ...groupsOf(bp).bonds.filter((b) => b.child === collection).map(({ via, parent }) => `EXISTS (SELECT 1 FROM ${table(parent)} p WHERE p.id = ${column(bp, collection, "r", via)} AND p.kept IS NOT NULL)`),
    ].join(" OR ")})`;
  }

  /** Opens those of these that need not be closed any more, and what belongs to them. What one of the given changes closed is opened in any case. Without places, looks at all. What a change opens is noted with it, so that taking it back can close it as it was. */
  private open(places: Places | null, by: string[] = [], tx?: Tx): Places {
    const { blueprint: bp, db } = this.home;
    const { bonds, order } = groupsOf(bp);
    const opened: Places = new Map();
    const some: Places = new Map([...(places ?? [])].map(([collection, ids]) => [collection, new Set(ids)]));
    for (const collection of order) {
      const ids = some.get(collection);
      if (places && !ids) continue;
      const params = new Params();
      const chosen = ids ? ` AND r.id IN (SELECT value FROM ${params.each([...ids])})` : "";
      const gone = this.home.query(`SELECT r.id AS id FROM ${table(collection)} r WHERE r.kept IS NOT NULL${chosen}` +
        ` AND (r.kept->>'$.by' IN (SELECT value FROM ${params.each(by)}) OR NOT ${this.isShut(collection, params)})`, params).map((r) => String(r.id));
      if (!gone.length) continue;
      const all = JSON.stringify(gone);
      if (tx) {
        db.all(`INSERT OR IGNORE INTO opened(tx, collection, record, data, kept) SELECT ?, '${collection}', id, data, kept FROM ${table(collection)} WHERE id IN (SELECT value FROM json_each(?))`, tx.id, all);
        const written = gone.flatMap((id) => { const before = tx.entries.get(`${collection}/${id}`)?.before; return before ? [{ id, data: JSON.stringify(before) }] : []; });
        if (written.length) db.all(`UPDATE opened SET data = j.value->>'data' FROM json_each(?) j WHERE tx = ? AND collection = '${collection}' AND record = j.value->>'id'`, JSON.stringify(written), tx.id);
      }
      db.all(`UPDATE ${table(collection)} SET kept = NULL WHERE id IN (SELECT value FROM json_each(?))`, all);
      add(opened, collection, gone);
      if (places) for (const { child, via } of gone.length ? bonds.filter((b) => b.parent === collection) : [])
        add(some, child, db.all(`SELECT id FROM ${table(child)} r WHERE ${column(bp, child, "r", via)} IN (SELECT value FROM json_each(?)) AND r.kept IS NOT NULL`, JSON.stringify(gone)).map((r) => String(r.id)));
    }
    return opened;
  }

  /** Closes those of these that are to be closed and are not, and what belongs to them. Without places, looks at all. */
  private shut(tx: string, places: Places | null): Places {
    const { blueprint: bp, db } = this.home;
    const { bonds, order } = groupsOf(bp);
    const closed: Places = new Map();
    const some: Places = new Map([...(places ?? [])].map(([collection, ids]) => [collection, new Set(ids)]));
    for (const collection of order) {
      const ids = some.get(collection);
      if (places && !ids) continue;
      const params = new Params();
      const chosen = ids ? ` AND r.id IN (SELECT value FROM ${params.each([...ids])})` : "";
      const now = this.home.query(`SELECT r.id AS id FROM ${table(collection)} r WHERE r.kept IS NULL AND r.deleted_at IS NULL${chosen} AND ${this.isShut(collection, params)}`, params).map((r) => String(r.id));
      for (let i = 0; i < now.length; i += AT_ONCE) this.store(tx, collection, now.slice(i, i + AT_ONCE));
      add(closed, collection, now);
      if (places) for (const { child, via } of now.length ? bonds.filter((b) => b.parent === collection) : [])
        add(some, child, db.all(`SELECT id FROM ${table(child)} r WHERE ${column(bp, child, "r", via)} IN (SELECT value FROM json_each(?)) AND r.kept IS NULL AND r.deleted_at IS NULL`, JSON.stringify(now)).map((r) => String(r.id)));
    }
    return closed;
  }

  /** Stores what these go on showing. What is closed with them shows the same before and after, so it does not matter which comes first. */
  private store(tx: string, collection: string, ids: string[]) {
    const { blueprint: bp } = this.home;
    const params = new Params();
    const fields = [...staysOf(bp).get(collection)!.keys()];
    const paths = this.pathsFrom(collection);
    const { values, needs, from: under } = computeAll([...fields, ...paths], scope({ blueprint: bp, params, now: new Date(0), row: { collection, alias: "r" } }));
    // A Durable Object takes 32 values in one function.
    const together = (start: string, list: string[]) => Array.from({ length: Math.ceil(list.length / 12) }, (_, i) => list.slice(i * 12, i * 12 + 12)).reduce((sql, part) => `json_insert(${sql},${part.join(",")})`, `'${start}'`);
    const from = JSON.stringify(Object.fromEntries([...staysOf(bp).get(collection)!].filter(([, beyond]) => beyond.length).map(([name, beyond]) => [name, [...new Set(beyond.map((b) => `${partedAt(bp, collection, b.way).traced ? "" : ALL}${b.collection}`))]])));
    const as = together("{}", fields.map((name, i) => `'$.${name}',${values[i]}`));
    const of = together("[]", paths.map((_, i) => `'$[#]',${values[fields.length + i]}`));
    const rows = `(SELECT ${needs} FROM ${table(collection)} r WHERE r.id IN (SELECT value FROM ${params.each(ids)}) LIMIT -1)`;
    this.home.query(`UPDATE ${table(collection)} SET kept = n.kept FROM (SELECT r.id AS id, json_object('by',${params.add(tx)},'as',json(${as}),'of',json(${of}),'from',json(${params.add(from)}),'read',json(${params.add(JSON.stringify(sourcesOf(bp, collection)))})) AS kept FROM ${under(rows)} r LIMIT -1) n WHERE ${table(collection)}.id = n.id`, params);
  }

  /** The references that values of closed records go along from here to others that are not closed with them. */
  private pathsFrom(collection: string): string[] {
    const { blueprint: bp } = this.home;
    const found = new Set<string>();
    for (const [name, fields] of staysOf(bp))
      for (const { way } of [...fields.values()].flat()) {
        const { at, along, traced } = partedAt(bp, name, way);
        if (traced && at === collection) along.forEach((_, i) => found.add(along.slice(0, i + 1).join(".")));
      }
    return [...found];
  }

  // ---- What else concerns closed records ----

  /**
   * Takes the words of records that are erased for good, or of some of their fields, out of what closed ones keep, now and in what openings noted. Goes by where
   * each value came from when it was closed, whatever its formula says by now. Numbers stay: worked out again, a price corrected since would come into a sent
   * bill. Belongs before the records themselves go, because what they are closed with is found through them.
   */
  without(collection: string, ids: string[], fields?: Data): void {
    const { blueprint: bp, db } = this.home;
    const { bonds, order } = groupsOf(bp);
    const any = db.all("SELECT 1 FROM opened LIMIT 1").length > 0;
    if (!order.length && !any) return;
    const loose = `"${ALL}${collection}"`;
    const [list, start] = [JSON.stringify(ids), commonStart(ids)];
    const lost = fields && new Set(Object.keys(fields).map((f) => `${collection}.${f}`));
    /** together: it is one of these, or closed together with one, so a value can hold their words without coming from beyond. */
    const clean = (text: unknown, together: boolean): string | null => {
      const kept = JSON.parse(String(text)) as Kept;
      const gone = Object.keys(kept.as ?? {}).filter((name) => wordy(kept.as[name])
        && (together || !kept.from || kept.from[name]?.some((c) => c === collection || c === `${ALL}${collection}`))
        && (!kept.read || !!kept.read[name]?.some((f) => (lost ? lost.has(f) : f.startsWith(`${collection}.`)))));
      for (const name of gone) delete kept.as[name];
      return gone.length ? JSON.stringify(kept) : null;
    };
    // Whoever closed with it one that names the record may have read it through that one.
    const near: Places = new Map();
    for (const name of order) add(near, name, db.all(`SELECT id FROM ${table(name)} WHERE kept IS NOT NULL AND (${namesOne("kept", "?1", "?2")} OR instr(kept, ?3) > 0)`, list, start, loose).map((r) => String(r.id)));
    const own: Places = new Map(closes(bp, collection) ? [[collection, new Set(ids)]] : []);
    const spread = (near: Places, list: Bond[], from: "child" | "parent") => {
      for (const { child, via, parent } of list) {
        const ids = near.get(from === "child" ? child : parent);
        if (!ids?.size) continue;
        const [c, p] = [table(child), column(bp, child, "r", via)];
        add(near, from === "child" ? parent : child, db.all(from === "child" ? `SELECT DISTINCT ${p} AS id FROM ${c} r WHERE r.id IN (SELECT value FROM json_each(?)) AND ${p} IS NOT NULL` : `SELECT r.id AS id FROM ${c} r WHERE ${p} IN (SELECT value FROM json_each(?)) AND r.kept IS NOT NULL`, JSON.stringify([...ids])).map((r) => String(r.id)));
      }
    };
    const down = order.flatMap((name) => bonds.filter((b) => b.child === name));
    for (const places of [near, own]) spread(places, [...down].reverse(), "child"), spread(places, down, "parent");
    for (const [name, ids] of own) add(near, name, ids);
    for (const [name, ids] of near) {
      const cleaned = db.all(`SELECT id, kept FROM ${table(name)} WHERE id IN (SELECT value FROM json_each(?)) AND kept IS NOT NULL`, JSON.stringify([...ids])).flatMap((r) => { const kept = clean(r.kept, !!own.get(name)?.has(String(r.id))); return kept ? [{ id: r.id, kept }] : []; });
      if (cleaned.length) db.all(`UPDATE ${table(name)} SET kept = j.value->>'kept' FROM json_each(?) j WHERE ${table(name)}.id = j.value->>'id'`, JSON.stringify(cleaned));
    }
    if (!any) return;
    // What was opened in one change was closed together, or may have been.
    const noted = db.all(`SELECT tx, collection, record, kept, EXISTS (SELECT 1 FROM opened o WHERE o.tx = n.tx AND o.collection = ?4 AND o.record IN (SELECT value FROM json_each(?1))) AS together FROM opened n
      WHERE tx IN (SELECT tx FROM opened WHERE ${namesOne("kept", "?1", "?2")} OR instr(kept, ?3) > 0 OR (collection = ?4 AND record IN (SELECT value FROM json_each(?1))))`, list, start, loose, collection);
    for (const r of noted) {
      const kept = clean(r.kept, r.together === 1);
      if (kept) db.all("UPDATE opened SET kept = ? WHERE tx = ? AND collection = ? AND record = ?", kept, r.tx!, r.collection!, r.record!);
    }
    if (fields) return void db.all(`UPDATE opened SET data = ${stripped("data", fields, "?3")} WHERE collection = ?1 AND record IN (SELECT value FROM json_each(?2)) AND ${hasOne("data", "?3")}`, collection, list, JSON.stringify(fields));
    // Its own row stays, without a word, so that taking back that opening still finds something missing. What it belonged to is an id.
    const ties = bonds.filter((b) => b.child === collection).map(({ via }) => `'$.${via}',data->'$.${via}'`);
    db.all(`UPDATE opened SET kept = '{}', data = ${ties.length ? `json_set('{}',${ties.map((t) => t.replace(/,(.*)$/, ",json($1)")).join(",")})` : "'{}'"} WHERE collection = ? AND record IN (SELECT value FROM json_each(?))`, collection, list);
  }

  /** A field gets another name, also in what is kept. */
  rename(collection: string, field: string, to: string): void {
    const { db } = this.home;
    const move = (col: string, path: string) => `CASE WHEN json_type(${col},'${path}.${field}') IS NULL THEN ${col} ELSE json_remove(json_set(${col},'${path}.${to}',json(${col}->'${path}.${field}')),'${path}.${field}') END`;
    const kept = ["$.as", "$.from", "$.read"].reduce((sql, path) => move(`(${sql})`, path), "kept");
    if (closes(this.home.blueprint, collection)) db.all(`UPDATE ${table(collection)} SET kept = ${kept} WHERE kept IS NOT NULL`);
    db.all(`UPDATE opened SET kept = ${kept}, data = ${move("data", "$")} WHERE collection = ?`, collection);
    // And where others have what was read from it.
    const [was, is] = [field, to].map((name) => `"${collection}.${name}"`) as [string, string];
    for (const place of [...staysOf(this.home.blueprint).keys()].map(table).concat("opened")) db.all(`UPDATE ${place} SET kept = json_set(kept, '$.read', json(replace(kept->'$.read', ?1, ?2))) WHERE kept IS NOT NULL AND instr(kept->'$.read', ?1) > 0`, was, is);
  }

  /** After a new blueprint, before links are looked for: opens what it does not close any more. */
  release(old: Blueprint): Places {
    const { blueprint: bp, db } = this.home;
    if (this.same(old)) return new Map();
    const opened = this.open(null);
    for (const collection of staysOf(old).keys())
      if (bp.collections[collection] && !closes(bp, collection)) add(opened, collection, db.all(`UPDATE ${table(collection)} SET kept = NULL WHERE kept IS NOT NULL RETURNING id`).map((r) => String(r.id)));
    return opened;
  }

  /** After a new blueprint, when links are found: closes what it closes. Says what was opened and closed, and where a new way of computing changes nothing. */
  renew(tx: Tx, old: Blueprint, opened: Places): { closed: Data[]; notes: string[]; lost: string[] } {
    const { blueprint: bp, db } = this.home;
    const shut = this.same(old) ? new Map<string, Set<string>>() : this.shut(tx.id, null);
    const closed = [...staysOf(bp).keys(), ...opened.keys()].filter((name, i, all) => all.indexOf(name) === i && (shut.has(name) || opened.has(name)))
      .map((collection) => ({ collection, ...(shut.has(collection) ? { closed: shut.get(collection)!.size } : {}), ...(opened.has(collection) ? { opened: opened.get(collection)!.size } : {}) }));
    const said = (from: Blueprint, collection: string, field: string) => {
      const params = new Params();
      return JSON.stringify([compile(field, scope({ blueprint: from, params, now: new Date(0), row: { collection, alias: "r" }, live: true, totals: () => null })), params.json]);
    };
    const notes = [...staysOf(bp)].flatMap(([collection, fields]) => {
      const other = [...fields.keys()].filter((field) => staysOf(old).get(collection)?.has(field) && said(old, collection, field) !== said(bp, collection, field));
      const count = other.length ? Number(db.all(`SELECT count(*) AS n FROM ${table(collection)} WHERE kept IS NOT NULL AND kept->>'$.by' != ?`, tx.id)[0]!.n) : 0;
      return count ? [`${count} closed records of ${collection} go on showing ${other.join(", ")} as it was when they were closed.`] : [];
    });
    const lost = [...opened].filter(([, ids]) => ids.size).map(([collection, { size }]) => `opens ${size} closed records of ${collection}, which then show other values than when they were closed`);
    for (const [collection, fields] of staysOf(old)) {
      const now = bp.collections[collection]?.fields;
      const moving = [...fields.keys()].filter((field) => now?.[field] && !staysOf(bp).get(collection)?.has(field));
      if (!moving.length || !closes(bp, collection)) continue;
      const count = Number(db.all(`SELECT count(*) AS n FROM ${table(collection)} WHERE kept IS NOT NULL AND kept->>'$.by' != ?`, tx.id)[0]!.n);
      if (count) lost.push(`lets ${moving.join(", ")} move in ${count} closed records of ${collection}`);
    }
    return { closed, notes, lost };
  }

  private same = (old: Blueprint) => alike(...([old, this.home.blueprint].map((bp) => Object.fromEntries(Object.entries(bp.collections).flatMap(([name, { lock }]) => (lock ? [[name, lock]] : [])))) as [Data, Data]));
}
