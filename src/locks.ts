import { voiceOf } from "./actors.ts";
import { add, changesOf, differing, type Places, type Tx } from "./change.ts";
import { fail } from "./errors.ts";
import { belongs, column, compile, computeAll, condition, scope, staysOf, table, type Way } from "./expr.ts";
import { alike } from "./json.ts";
import { back } from "./links.ts";
import { type Db, Params, type SqlRow } from "./sql.ts";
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
}

/** How many ids go into one statement. */
const AT_ONCE = 20_000;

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
    if (!by.size) return new Map();
    // An import that goes on in batches is one change. And what is taken back goes back to before it was closed.
    const held = (key: string) => by.has(key) && by.get(key) !== tx.id && by.get(key) !== tx.undoes;

    const loose: Places = new Map();
    const turned: Places = new Map();
    for (const { collection, record, before, after } of written) {
      const key = `${collection}/${record}`;
      const [was, is] = [parents(collection, before), parents(collection, after)];
      const joins = is.find((p) => held(`${p.collection}/${p.id}`) && !was.some((w) => w.via === p.via && w.id === p.id));
      if (held(key)) {
        const { fields, lock } = bp.collections[collection]!;
        const holder = was.find((p) => by.has(`${p.collection}/${p.id}`));
        // Its own condition can be made untrue, and some fields go on. What belongs to something else is opened with that.
        const free = holder ? [] : (lock?.except ?? []);
        const own = holder ? new Set<string>() : whenReads(bp, collection);
        const changed = after ? differing(before!, after).filter((name) => !free.includes(name) && !(tx.opened.has(key) && isFound(fields[name]))) : [];
        if (!after || changed.some((name) => !own.has(name))) this.refuse(tx.actor, holder ?? { collection, id: record });
        if (changed.length) add(turned, collection, [record]);
      }
      if (joins) this.refuse(tx.actor, joins);
      for (const p of [{ collection, id: record }, ...was, ...is]) if (by.has(`${p.collection}/${p.id}`)) add(loose, p.collection, [p.id]);
    }
    const opened = this.open(loose, [tx.id, tx.undoes ?? ""]);
    // What its condition reads changed, and it is closed all the same.
    for (const [collection, ids] of turned) for (const id of this.closedOf(collection, [...ids])) this.refuse(tx.actor, { collection, id });
    for (const [collection, ids] of opened) for (const id of ids) tx.opened.set(`${collection}/${id}`, by.get(`${collection}/${id}`) ?? "");
    return opened;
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
    const how = !lock || !visible ? "" : ` where ${lock.when}${lock.except?.length ? `. Of it, only ${lock.except.join(", ")} can change` : ""}. To open it, change ${[...whenReads(bp, collection)].join(" or ")} so that this is no longer so, in a change of its own`;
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
    const known = new Set<string>();
    const written = changesOf(tx).filter((e) => e.before && e.after);
    for (const [collection, fields] of written.length ? staysOf(bp) : [])
      for (const { way, collection: at, field } of [...fields.values()].flat()) {
        const key = JSON.stringify([way, field]);
        if (known.has(`${collection} ${key}`) || !known.add(`${collection} ${key}`)) continue;
        const ids = written.filter((e) => e.collection === at && !alike(e.before![field], e.after![field])).map((e) => e.record);
        if (ids.length) add(tx.stayed, collection, this.closedOf(collection, back(db, bp, way.hops, ids)));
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

  /** Opens those of these that need not be closed any more, and what belongs to them. What one of the given changes closed is opened in any case. Without places, looks at all. */
  private open(places: Places | null, by: string[] = []): Places {
    const { blueprint: bp, db } = this.home;
    const { bonds, order } = groupsOf(bp);
    const opened: Places = new Map();
    const some: Places = new Map([...(places ?? [])].map(([collection, ids]) => [collection, new Set(ids)]));
    for (const collection of order) {
      const ids = some.get(collection);
      if (places && !ids) continue;
      const params = new Params();
      const chosen = ids ? ` AND r.id IN (SELECT value FROM ${params.each([...ids])})` : "";
      const gone = this.home.query(`UPDATE ${table(collection)} SET kept = NULL WHERE id IN (SELECT r.id FROM ${table(collection)} r WHERE r.kept IS NOT NULL${chosen}` +
        ` AND (r.kept->>'$.by' IN (SELECT value FROM ${params.each(by)}) OR NOT ${this.isShut(collection, params)})) RETURNING id`, params).map((r) => String(r.id));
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
    const { values, needs, from } = computeAll([...fields, ...paths], scope({ blueprint: bp, params, now: new Date(0), row: { collection, alias: "r" } }));
    // A Durable Object takes 32 values in one function.
    const together = (start: string, list: string[]) => Array.from({ length: Math.ceil(list.length / 12) }, (_, i) => list.slice(i * 12, i * 12 + 12)).reduce((sql, part) => `json_insert(${sql},${part.join(",")})`, `'${start}'`);
    const as = together("{}", fields.map((name, i) => `'$.${name}',${values[i]}`));
    const of = together("[]", paths.map((_, i) => `'$[#]',${values[fields.length + i]}`));
    const rows = `(SELECT ${needs} FROM ${table(collection)} r WHERE r.id IN (SELECT value FROM ${params.each(ids)}) LIMIT -1)`;
    this.home.query(`UPDATE ${table(collection)} SET kept = n.kept FROM (SELECT r.id AS id, json_object('by',${params.add(tx)},'as',json(${as}),'of',json(${of})) AS kept FROM ${from(rows)} r LIMIT -1) n WHERE ${table(collection)}.id = n.id`, params);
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

  /** Takes the words of a record that is erased for good out of what closed ones keep. Only those values are worked out again. A number says nothing of anybody, and has to stay. */
  without(collection: string, id: string): void {
    const { blueprint: bp, db } = this.home;
    const holding = new Map([...staysOf(bp).keys()].map((name) => [name, db.all(`SELECT id FROM ${table(name)} WHERE kept IS NOT NULL AND instr(kept, ?) > 0`, id).map((r) => String(r.id))]));
    for (const [name, fields] of staysOf(bp))
      for (const [field, beyond] of fields)
        for (const { way } of beyond.filter((b) => b.collection === collection)) {
          const { within, at, traced } = partedAt(bp, name, way);
          const ids = traced ? back(db, bp, within, holding.get(at)!) : db.all(`SELECT id FROM ${table(name)} WHERE kept IS NOT NULL`).map((r) => String(r.id));
          if (ids.length) db.all(`UPDATE ${table(name)} SET kept = json_remove(kept,'$.as.${field}') WHERE id IN (SELECT value FROM json_each(?)) AND json_type(kept,'$.as.${field}') IN ('text','array','object')`, JSON.stringify(ids));
        }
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
  renew(tx: Tx, old: Blueprint, opened: Places): { closed: Data[]; notes: string[] } {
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
    return { closed, notes };
  }

  private same = (old: Blueprint) => alike(...([old, this.home.blueprint].map((bp) => Object.fromEntries(Object.entries(bp.collections).flatMap(([name, { lock }]) => (lock ? [[name, lock]] : [])))) as [Data, Data]));
}
