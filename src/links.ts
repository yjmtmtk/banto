import { add, changesOf, differing, type Entry, isChange, type Places, type Tx } from "./change.ts";
import { fail } from "./errors.ts";
import { belongs, column, columnsOf, compile, condition, type Hop, holdsSeveral, type Node, parse, pathsOf, type Scope, scope, table, type Way } from "./expr.ts";
import { fromSql } from "./fields.ts";
import { closes, closing } from "./locks.ts";
import { alike } from "./json.ts";
import { type Db, Params, type SqlRow } from "./sql.ts";
import { type Blueprint, type Data, type Field, isComputed, isFound, isSystemField } from "./types.ts";

/**
 * References that find their record by themselves: the price of the day, the bill of the month. The blueprint says with match what it takes, and the id
 * is stored in the field like any other. What match reads, on either side and behind references, is known from compiling it. So when a record changes,
 * only those it can concern are looked at again, all at once.
 *
 * In SQL the record that has the link is r, and the one it looks for t0.
 */

/** How often links and what they set off may move each other before it is taken for endless. */
const ROUNDS_MAX = 10;
/** How many ids go into one statement. A Durable Object takes 2 MB as one value. */
const AT_ONCE = 20_000;
/** How many links one change may move. Each of them is a version of its record. */
const MOVED_MAX = 50_000;

type FoundRef = Field & { type: "ref"; match: string };
/** One part of a match: the field has to be what source gives. */
interface Same { field: string; source: Node }
/** What a match reads in one kind of place. */
interface Read { way: Way; collection: string; fields: Set<string> }
export interface Link { collection: string; field: string; def: FoundRef; same: Same[]; /** Whether match says nothing else. */ only: boolean; reads: Read[] }

const nameOf = (l: Pick<Link, "collection" | "field">) => `${l.collection}.${l.field}`;
const several = (field: Field | undefined) => !!field && "multiple" in field && !!field.multiple;
/** A stored field with one short value, by which a record is found quickly. */
const plain = (bp: Blueprint, collection: string, field: string) => columnsOf(bp, collection).has(field);

/** What a match compares with ==, where all of it has to hold. */
function comparedIn(bp: Blueprint, { to, match }: FoundRef): { same: Same[]; only: boolean } {
  const same: Same[] = [];
  let only = true;
  const walk = (n: Node): void => {
    if (n.t === "binary" && n.op === "and") return walk(n.left), walk(n.right);
    const found = n.t === "binary" && n.op === "==" ? [[n.left, n.right], [n.right, n.left]].flatMap(([a, b]) => {
      const [field, ...rest] = a!.t === "path" ? a!.path : [];
      const def = field === undefined ? undefined : bp.collections[to]?.fields[field];
      const names = pathsOf(b!);
      if (rest.length || (field !== "id" && (!def || isComputed(def) || several(def) || def.type === "list" || def.type === "json"))) return [];
      return names.some(([head]) => head !== "this") || (b!.t === "lit" && b!.v === null) ? [] : [{ field: field!, source: b! }];
    }) : [];
    if (found[0]) same.push(found[0]);
    else only = false;
  };
  walk(parse(match));
  return { same, only };
}

/** What the expressions of a link can name. */
export const linkScope = ({ collection, def }: Pick<Link, "collection" | "def">): Pick<Scope, "row" | "vars"> => ({
  row: { collection: def.to, alias: "t0" }, vars: { this: { kind: "row", collection, id: null, alias: "r" } },
});

const sortedBy = (sort: string | undefined) => (sort ?? "").split(",").map((k) => k.trim()).filter(Boolean);
/** The first by sort, then by the usual order of the collection, then the oldest: always the same one. */
function orderIn(bp: Blueprint, { to, sort }: FoundRef): string[] {
  const seen = new Set<string>();
  return [...sortedBy(sort), ...sortedBy(bp.collections[to]!.sort), "createdAt", "id"].filter((key) => {
    const name = key.replace(/^-/, "");
    return !seen.has(name) && seen.add(name);
  });
}

function linkOf(bp: Blueprint, collection: string, field: string, def: FoundRef, more: Partial<Scope> = {}): Link {
  const reads = new Map<string, Read>();
  const trail = {
    ways: new Map<string, Way>(),
    hear: (way: Way, at: string, name: string) => {
      const key = JSON.stringify([way, at]);
      if (!reads.has(key)) reads.set(key, { way, collection: at, fields: new Set() });
      reads.get(key)!.fields.add(name);
    },
  };
  const s = scope({ blueprint: bp, params: new Params(), now: new Date(0), ...linkScope({ collection, def }), trail, ...more });
  condition(def.match, s);
  for (const key of orderIn(bp, def)) compile(key.replace(/^-/, ""), s);
  return { collection, field, def, ...comparedIn(bp, def), reads: [...reads.values()] };
}

/** What it takes to find a link, told in full. Where that reads the same, nothing moves. */
function said(bp: Blueprint, link: Link): string {
  const params = new Params();
  return JSON.stringify([bestOf(bp, link, params, { now: new Date(0), totals: () => null }), params.json, !!link.def.make]);
}
/** Whether t0 fits r. What is empty fits nothing. */
function fitsIn(bp: Blueprint, link: Link, params: Params, more: Partial<Scope> = {}): string {
  const there = link.same.map(({ field }) => ` AND ${column(bp, link.def.to, "t0", field)} IS NOT NULL`).join("");
  return `t0.deleted_at IS NULL AND (${condition(link.def.match, inside(bp, link, params, more))})${there}`;
}
/** In a query about r: the id of the record it belongs to. */
function bestOf(bp: Blueprint, link: Link, params: Params, more: Partial<Scope> = {}): string {
  const s = inside(bp, link, params, more);
  const order = orderIn(bp, link.def).map((key) => `${compile(key.replace(/^-/, ""), s)}${key.startsWith("-") ? " DESC" : ""}`);
  return `(SELECT t0.id FROM ${table(link.def.to)} t0 WHERE ${fitsIn(bp, link, params, more)} ORDER BY ${order.join(", ")} LIMIT 1)`;
}
// It never looks at the clock.
const inside = (blueprint: Blueprint, link: Link, params: Params, more: Partial<Scope>) => scope({ blueprint, params, now: new Date(0), prepared: true, ...linkScope(link), ...more });

const known = new WeakMap<Blueprint, Link[]>();
/** The links of a blueprint, those that others hang on first. */
export function linksOf(bp: Blueprint): Link[] {
  const there = known.get(bp);
  if (there) return there;
  const all = Object.entries(bp.collections).flatMap(([collection, { fields }]) =>
    Object.entries(fields).flatMap(([field, def]) => (isFound(def) ? [linkOf(bp, collection, field, def)] : [])));
  const done: Link[] = [];
  const visit = (link: Link, way: Link[]) => {
    if (done.includes(link) || way.includes(link)) return;
    for (const other of all) if (hangsOn(link, other)) visit(other, [...way, link]);
    done.push(link);
  };
  for (const link of all) visit(link, []);
  known.set(bp, done);
  return done;
}
const hangsOn = (link: Link, other: Link) => link.reads.some((r) => r.collection === other.collection && r.fields.has(other.field));

/** Checks what a link says, while a blueprint is checked. Whether its expressions can be read has been tried by then. */
export function checkLinks(bp: Blueprint, bad: (at: string, message: string) => void) {
  const links = Object.entries(bp.collections).flatMap(([collection, { fields }]) => Object.entries(fields).flatMap(([field, def]) => {
    if (!isFound(def)) return [];
    const at = `collections.${collection}.fields.${field}`;
    let clock = false;
    let link: Link;
    try {
      link = linkOf(bp, collection, field, def, { clock: () => void (clock = true) });
    } catch {
      return [];
    }
    if (clock) bad(`${at}.match`, "cannot look at the clock, because a link moves when a record changes, not when time passes. Compare with a date of the record, such as this.day");
    if (!link.same.length) bad(`${at}.match`, `needs a comparison with == that names a stored field of ${def.to} and what it has to be, such as "customer == this.customer", so that it is found quickly. The fields of this record begin with this.`);
    if (def.make) {
      const target = bp.collections[def.to]!.fields;
      if (!link.only) bad(`${at}.make`, 'goes with a match that only says field == expression, joined by and, such as "customer == this.customer and month == month(this.day)", because these become the fields of what is made');
      const set = new Set(link.same.map((s) => s.field));
      if (set.has("id")) bad(`${at}.make`, "cannot choose an id");
      if (set.size < link.same.length) bad(`${at}.match`, "names a field twice, so what is made could not be both");
      for (const name of set) if (isFound(target[name])) bad(`${at}.make`, `cannot fill ${name} of ${def.to}, because it is found by itself`);
      for (const [name, f] of Object.entries(target)) if (f.required && f.default === undefined && !set.has(name)) bad(`${at}.make`, `could not fill ${name} of ${def.to}, which is required. Give it a default, or name it in match`);
    }
    return [link];
  }));
  const circle = (way: Link[]): Link[] | null => {
    for (const other of links) {
      if (!hangsOn(way.at(-1)!, other)) continue;
      if (way.includes(other)) return other === way[0] ? way : null;
      const found = circle([...way, other]);
      if (found) return found;
    }
    return null;
  };
  for (const link of links) {
    const way = circle([link]);
    if (way) bad(`collections.${link.collection}.fields.${link.field}.match`, `hangs on itself: ${[...way, link].map(nameOf).join(", ")}. A link cannot depend on what it decides`);
  }
}

/** The indexes by which links are found: from the record to what fits it, and back. */
export function indexesFor(bp: Blueprint): { collection: string; keys: string[] }[] {
  return linksOf(bp).flatMap(({ collection, def, same }) => {
    const { fields } = bp.collections[def.to]!;
    const there = (at: string, name: string) => {
      const f = bp.collections[at]!.fields[name]!;
      return !!f.unique || ((f.type === "ref" || f.type === "select" || f.type === "member") && !f.multiple);
    };
    const compared = [...new Set(same.map((s) => s.field))].filter((f) => plain(bp, def.to, f));
    const order: string[] = [];
    for (const key of sortedBy(def.sort)) {
      const name = key.replace(/^-/, "");
      if (compared.includes(name) || (fields[name] ? !plain(bp, def.to, name) : !isSystemField(name))) break;
      order.push(key);
    }
    const own = ownIn(bp, { collection, same });
    return [
      ...(compared.length && (order.length || compared.length > 1 || !there(def.to, compared[0]!)) && !same.some((s) => s.field === "id") ? [{ collection: def.to, keys: [...compared, ...order] }] : []),
      ...(own.length && !own.some((f) => there(collection, f)) ? [{ collection, keys: own }] : []),
    ];
  });
}
/** The stored fields of the record itself that match compares. */
const ownIn = (bp: Blueprint, { collection, same }: Pick<Link, "collection" | "same">) =>
  [...new Set(same.flatMap(({ source: n }) => (n.t === "path" && n.path.length === 2 && plain(bp, collection, n.path[1]!) ? [n.path[1]!] : [])))];

/** What somebody wrote in a record, and the links it found, which are nobody's doing. */
export function apart(bp: Blueprint, collection: string, data: Data): { own: Data; links: Data } {
  const fields = bp.collections[collection]?.fields ?? {};
  const [own, links] = [false, true].map((found) => Object.fromEntries(Object.entries(data).filter(([name]) => (Object.hasOwn(fields, name) && isFound(fields[name])) === found))) as [Data, Data];
  return { own, links };
}
/** Whether nothing but links moved. */
export const onlyMoved = (bp: Blueprint, { collection, before, after }: Pick<Entry, "collection" | "before" | "after">) =>
  !!before && !!after && isChange({ before, after }) && differing(before, after).every((n) => isFound(bp.collections[collection]?.fields[n]));
/** The changes that somebody made, or something they ran. What only followed asks for no right and no confirmation, and neither does what a link made, as it made it. */
export const writtenIn = (bp: Blueprint, tx: Tx): Entry[] =>
  changesOf(tx).filter((e) => {
    const made = e.before ? undefined : tx.made.get(`${e.collection}/${e.record}`);
    return made && e.after ? !alike(apart(bp, e.collection, made).own, apart(bp, e.collection, e.after).own) : !onlyMoved(bp, e);
  });

/** What this needs of the workspace. */
export interface Ties {
  readonly db: Db;
  readonly blueprint: Blueprint;
  query(sql: string, params: Params): SqlRow[];
  /** Makes a record with the rights of the blueprint. */
  make(tx: Tx, collection: string, data: Data): string;
  /** Points records to others, as new versions of them. */
  repoint(tx: Tx, collection: string, field: string, moves: { id: string; to: string | null }[]): void;
}

/** From records at the end of a way, back along it to those it began at. */
export function back(db: Db, bp: Blueprint, hops: Hop[], from: string[]): string[] {
  const given = "IN (SELECT value FROM json_each(?))";
  let ids = [...new Set(from)];
  for (const hop of hops.toReversed()) {
    if (!ids.length) return [];
    const sql = "ref" in hop ? `SELECT r.id AS id FROM ${table(hop.from)} r WHERE ${column(bp, hop.from, "r", hop.ref)} ${given} AND r.deleted_at IS NULL`
      : holdsSeveral(bp.collections[hop.of]!.fields[hop.via])
        ? `SELECT DISTINCT j.value AS id FROM ${table(hop.of)} r, json_each(r.data,'$.${hop.via}') j WHERE r.id ${given} AND r.deleted_at IS NULL`
        : `SELECT DISTINCT ${column(bp, hop.of, "r", hop.via)} AS id FROM ${table(hop.of)} r WHERE r.id ${given} AND r.deleted_at IS NULL AND ${column(bp, hop.of, "r", hop.via)} IS NOT NULL`;
    ids = db.all(sql, JSON.stringify(ids)).map((r) => String(r.id));
  }
  return ids;
}

/** Where a link is and where it belongs. A closed record keeps its own, and so does one that is about to be closed with where it is. */
interface Hit { id: string; was: string | null; now: string | null; closed: number; closing: number }
/** Records of the collection that has the link. bare stands for one that is not stored yet. */
interface Source { rows: (params: Params) => string; bare?: boolean }

export class Links {
  private readonly home: Ties;
  constructor(home: Ties) {
    this.home = home;
  }

  /** Lets every link go where it belongs after what was written so far. Whatever looks at records in the middle of a change calls this first. */
  follow(tx: Tx): void {
    const links = linksOf(this.home.blueprint);
    if (!links.length) return void (tx.loose.length = 0);
    for (let round = 0; ; round++) {
      let news = false;
      for (const link of links) {
        const [name, from] = [nameOf(link), tx.linked.get(nameOf(link)) ?? 0];
        if (from === tx.loose.length) continue;
        news = true;
        const written = tx.loose.slice(from);
        tx.linked.set(name, tx.loose.length);
        this.look(tx, link, written);
      }
      if (!news) break;
      if (round === ROUNDS_MAX) fail("refused", `Links set each other off without end: ${links.map(nameOf).join(", ")}`, "One of them makes records that another makes records for.");
    }
    tx.loose.length = 0;
    tx.linked.clear();
  }

  /** The records whose link can go elsewhere after this, and where it goes. */
  private look(tx: Tx, link: Link, written: Tx["loose"]) {
    const name = nameOf(link);
    const changed = new Map<string, { id: string; before: Data | null; after: Data | null }[]>();
    const own = new Set<string>();
    const seen = new Set<string>();
    for (const { key, before, by } of written) {
      // What it made itself is linked already.
      if (seen.has(key) || by === name) continue;
      seen.add(key);
      const { collection, record, after } = tx.entries.get(key)!;
      if (!isChange({ before, after })) continue;
      // A new record looks for its own, also where match reads nothing of it.
      if (collection === link.collection && !before) own.add(record);
      if (!link.reads.some((r) => r.collection === collection)) continue;
      changed.set(collection, [...(changed.get(collection) ?? []), { id: record, before, after }]);
    }
    if (!changed.size && !own.size) return;
    const others = new Set<string>();
    for (const read of link.reads) {
      const some = (changed.get(read.collection) ?? []).filter(({ before, after }) => !before || !after || [...read.fields].some((f) => (isSystemField(f) ? !/^(id|created)/.test(f) : isChange({ before: { v: before[f] }, after: { v: after[f] } }))));
      if (some.length) for (const id of this.concerned(read, some)) (read.way.base === "r" ? own : others).add(id);
    }
    const all = new Set([...own, ...this.near(link, [...others])]);
    // Deleting what would be made again is refused, because something refers to it. One that no longer fits is left to whom it fits.
    if (all.size) this.move(tx, link, all, new Set((changed.get(link.def.to) ?? []).filter((c) => !c.after && !own.has(c.id)).map((c) => c.id)), own);
  }

  /** Looks for the links of these records again, all of them. */
  again(tx: Tx, places: Places): void {
    for (const link of linksOf(this.home.blueprint)) if (places.has(link.collection)) this.move(tx, link, places.get(link.collection)!);
    this.follow(tx);
  }

  /** Lets the links of these records go where they belong. */
  private move(tx: Tx, link: Link, all: Set<string>, deleted: Set<string> = new Set(), own: Set<string> = all) {
    const name = nameOf(link);
    if (all.size > MOVED_MAX) fail("too_large", `This would look for ${name} again in ${all.size} records at once`, `At most ${MOVED_MAX} can follow one change. Narrow what match compares.`);
    const found = parts([...all], AT_ONCE).flatMap((ids) => this.where(link, byIds(link, ids)));
    add(tx.stayed, name, found.filter((h) => h.closed && h.now !== h.was).map((h) => h.id));
    const hits = found.filter((h) => !h.closed && !(h.closing && !own.has(h.id)));
    if (link.def.make) {
      for (const h of hits) if (!h.now && !own.has(h.id) && h.was && deleted.has(h.was)) h.now = h.was;
      const missing = hits.filter((h) => !h.now);
      const made = missing.length ? this.make(tx, link, byIds(link, missing.map((h) => h.id))) : [];
      if (made.length) {
        const now = new Map(this.where(link, byIds(link, missing.map((h) => h.id))).map((h) => [h.id, h.now]));
        for (const h of missing) h.now = now.get(h.id) ?? null;
        assertUsed(link, made, new Set(now.values()));
      }
    }
    const moves = hits.filter((h) => h.now !== h.was).map((h) => ({ id: h.id, to: h.now }));
    if (moves.length) this.home.repoint(tx, link.collection, link.field, moves);
  }

  /** From records that changed, back along the way an expression took to them, to those it was about. */
  private concerned({ way }: Read, changed: { id: string; before: Data | null; after: Data | null }[]): string[] {
    const { blueprint: bp } = this.home;
    const hops = [...way.hops];
    let ids = changed.map((c) => c.id);
    const last = hops.at(-1);
    // What a total no longer counts, or counts now, shows only in the change itself.
    if (last && "of" in last) {
      hops.pop();
      ids = changed.flatMap(({ before, after }) => [before, after].flatMap((d) => [d?.[last.via] ?? []].flat() as string[]));
    }
    return back(this.home.db, bp, hops, ids);
  }

  /** The records that are linked to one of these, or that one of these fits now. */
  private near(link: Link, others: string[]): string[] {
    if (!others.length) return [];
    const { blueprint: bp } = this.home;
    const params = new Params();
    const [own, to, at] = [table(link.collection), table(link.def.to), column(bp, link.collection, "r", link.field)];
    const ids = params.each(others);
    // Without a stored field to go by, they are found by where they are linked now: to a record with the same values, or to none.
    const by = ownIn(bp, link).length ? "" : ` AND r.id IN (SELECT x.id FROM ${own} x WHERE ${column(bp, link.collection, "x", link.field)} IS NULL UNION ALL SELECT x.id FROM ${own} x WHERE ${column(bp, link.collection, "x", link.field)} IN (SELECT s.id FROM ${to} s WHERE ${link.same.map(({ field }) => `${column(bp, link.def.to, "s", field)} IS ${column(bp, link.def.to, "t0", field)}`).join(" AND ")}))`;
    return this.home.query(
      `SELECT r.id AS id FROM ${own} r WHERE ${at} IN (SELECT value FROM ${ids}) AND r.deleted_at IS NULL` +
      ` UNION ALL SELECT r.id AS id FROM ${ids} j CROSS JOIN ${to} t0 ON t0.id = j.value CROSS JOIN ${own} r WHERE r.deleted_at IS NULL AND ${fitsIn(bp, link, params)}${by}`, params).map((r) => String(r.id));
  }

  /** Where the links of these records are and where they belong. */
  private where(link: Link, source: Source): Hit[] {
    const params = new Params();
    const more: Partial<Scope> = source.bare ? { bare: "r" } : {};
    const now = bestOf(this.home.blueprint, link, params, more);
    const was = source.bare ? "NULL" : column(this.home.blueprint, link.collection, "r", link.field);
    const closed = !source.bare && closes(this.home.blueprint, link.collection) ? "r.kept IS NOT NULL" : "0";
    return this.home.query(`SELECT r.id AS id, ${was} AS was, ${now} AS now, ${closed} AS closed, ${source.bare ? "0" : stays(this.home.blueprint, link, params)} AS closing FROM ${source.rows(params)}`, params) as unknown as Hit[];
  }

  /** Makes what these records need and does not exist, each once. Where a part is empty, there is nothing to make. */
  private make(tx: Tx, link: Link, source: Source): string[] {
    const { blueprint: bp } = this.home;
    const params = new Params();
    const s = inside(bp, link, params, source.bare ? { bare: "r" } : {});
    const { fields } = bp.collections[link.def.to]!;
    const values = link.same.map(({ source: from }) => compile(from, { ...s, state: { ...s.state } }));
    const rows = this.home.query(`SELECT DISTINCT ${values.map((v, i) => `${v} AS v${i}`).join(", ")} FROM ${source.rows(params)}`, params);
    const done = new Set<string>();
    const made: string[] = [];
    for (const row of rows) {
      const data = Object.fromEntries(link.same.map(({ field }, i) => [field, fromSql(fields[field], row[`v${i}`])]));
      if (Object.values(data).some((v) => v === null || v === "")) continue;
      const id = this.home.make(tx, link.def.to, data);
      const key = `${link.def.to}/${id}`;
      const after = tx.entries.get(key)!.after!;
      const same = JSON.stringify(link.same.map(({ field }) => after[field] ?? null));
      if (done.has(same)) fail("refused", `${nameOf(link)} would make the same record of ${link.def.to} twice`, "Two values that match tells apart are stored as one. Bring them into one form in match, such as lower(this.code) or date(this.at).");
      done.add(same);
      made.push(id);
      tx.made.set(key, after);
      tx.loose.at(-1)!.by = nameOf(link);
    }
    return made;
  }

  /** The record that one not stored yet will be linked to, for a default that reads something from there. */
  preset(tx: Tx, collection: string, field: string, seen: { data: Data; at: string; by: string }): string | null {
    const link = linksOf(this.home.blueprint).find((l) => l.collection === collection && l.field === field)!;
    const source: Source = { bare: true, rows: (params) => `(SELECT NULL AS id, 1 AS version, ${params.add(seen.at)} AS created_at, ${params.add(seen.by)} AS created_by, ${params.add(seen.at)} AS updated_at, ${params.add(seen.by)} AS updated_by, NULL AS deleted_at, ${params.add(JSON.stringify(seen.data))} AS data) r` };
    const now = this.where(link, source)[0]!.now;
    return now ?? (link.def.make && this.make(tx, link, source).length ? this.where(link, source)[0]!.now : null);
  }

  /** Whether a record that a link would make again is still in use, so that taking back its making leaves it. */
  holds(collection: string, id: string): boolean {
    const { blueprint: bp } = this.home;
    return linksOf(bp).some((l) => l.def.make && l.def.to === collection
      && this.home.db.all(`SELECT 1 FROM ${table(l.collection)} r WHERE ${column(bp, l.collection, "r", l.field)} = ? AND r.deleted_at IS NULL LIMIT 1`, id).length > 0);
  }

  /** After a new blueprint: finds the links that are new, or look for something else than before. Like a renamed field, this makes no versions of the records. */
  renew(tx: Tx, old: Blueprint, opened: Places): Data[] {
    const { blueprint: bp } = this.home;
    const before = new Map(linksOf(old).map((l) => [nameOf(l), said(old, l)]));
    const moved: Link[] = [];
    return linksOf(bp).flatMap((link) => {
      if (before.get(nameOf(link)) === said(bp, link) && !opened.has(link.collection) && !moved.some((other) => hangsOn(link, other))) return [];
      const own = table(link.collection);
      const open = `${own} r WHERE r.deleted_at IS NULL${closes(bp, link.collection) ? " AND r.kept IS NULL" : ""}`;
      const live: Source = { rows: (params) => `${open} AND NOT ${stays(bp, link, params)}` };
      const lost: Source = { rows: (params) => `${live.rows(params)} AND ${bestOf(bp, link, params)} IS NULL` };
      const made = link.def.make ? this.make(tx, link, lost) : [];
      const params = new Params();
      const off = `(SELECT * FROM (SELECT r.id AS id, ${column(bp, link.collection, "r", link.field)} AS was, ${bestOf(bp, link, params)} AS now FROM ${live.rows(params)} LIMIT -1) WHERE was IS NOT now LIMIT -1)`;
      const count = Number(this.home.query(`SELECT count(*) AS n FROM ${off}`, params)[0]!.n);
      if (count) moved.push(link);
      if (count) this.home.query(`UPDATE ${own} SET data = CASE WHEN n.now IS NULL THEN json_remove(data,'$.${link.field}') ELSE json_set(data,'$.${link.field}',n.now) END FROM ${off} n WHERE ${own}.id = n.id`, params);
      if (made.length) assertUsed(link, made, new Set(this.home.db.all(`SELECT value AS id FROM json_each(?) j WHERE EXISTS (SELECT 1 FROM ${own} r WHERE ${column(bp, link.collection, "r", link.field)} = j.value)`, JSON.stringify(made)).map((r) => String(r.id))));
      return count ? [{ link: nameOf(link), changed: count, ...(made.length ? { made: made.length } : {}) }] : [];
    });
  }
}

/** Whether r stays where it is linked, because it belongs there and that is being closed. */
const stays = (bp: Blueprint, link: Link, params: Params) => !belongs(bp).has(nameOf(link)) ? "0"
  : `EXISTS (SELECT 1 FROM ${table(link.def.to)} p WHERE p.id = ${column(bp, link.collection, "r", link.field)} AND ${closing(bp, link.def.to, "p", params)})`;

/** What was made has to fit those it was made for, or the next change would make it again. */
function assertUsed(link: Link, made: string[], used: Set<string | null>) {
  if (made.some((id) => !used.has(id))) fail("refused", `${nameOf(link)} made a record of ${link.def.to} that does not fit what it was made for`, "A value is stored in another form than match compares. Bring it into the form of the field in match, such as date(this.at) for a date.");
}
const parts = <T>(list: T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
const byIds = (link: Link, ids: string[]): Source => ({ rows: (params) => `${params.each(ids)} j CROSS JOIN ${table(link.collection)} r ON r.id = j.value WHERE r.deleted_at IS NULL` });
