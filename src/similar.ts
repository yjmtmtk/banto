import type { Tx } from "./change.ts";
import { table } from "./expr.ts";
import { keyOf } from "./fold.ts";
import type { Reads } from "./reads.ts";
import { keyIn } from "./search.ts";
import type { Db } from "./sql.ts";
import type { Actor, Blueprint, Data } from "./types.ts";

/**
 * Says when a record was written that looks like one that is there, for the collections that name the fields to go by in similar.
 *
 * It holds nothing up. Two customers may well have the same name, and whether they are one is for whoever wrote it to judge, with both at hand. What looks
 * the same is what has the same key (keyOf() in fold.ts), which an index finds, so a hundred thousand records take no longer than ten. Only what the writer
 * may read is named, and by a field that shows to them there, so nobody learns from an answer that somebody is a customer.
 */

/** How many an answer names. */
const SHOWN = 20;
/** How many with the same key are looked at. With more, such as "unknown", the key says nothing. */
const EACH = 10;

/** What this needs of the workspace. */
export interface Lookout {
  readonly db: Db;
  readonly blueprint: Blueprint;
  readonly reads: Reads;
  rowsFor(limited: Actor | null, collection: string, ids: string[]): { id: string; data: Data }[];
  titlesOf(reader: Actor | null, list: { collection: string; data: Data; may?: Set<string> }[]): string[];
  runsWorkspace(actor: Actor): boolean;
  sight(actor: Actor, collection: string): unknown;
}
/** A record that was written, one that looks like it, and the fields in which it does. */
export interface Pair { collection: string; record: string; like: string; same: string[]; title: string }

export class Similar {
  private readonly home: Lookout;
  constructor(home: Lookout) {
    this.home = home;
  }

  /** What a change wrote that looks like something else the writer may read. Of two that are both new, the later one is named. */
  pairs(tx: Tx): Pair[] {
    const { blueprint: bp, db } = this.home;
    // A visitor is told nothing about others, and what is taken back or put back was there before.
    if (tx.actor.kind === "public" || tx.actor.kind === "system" || tx.op === "undo" || tx.op === "restore") return [];
    const reader = this.home.runsWorkspace(tx.actor) ? null : tx.actor;
    const wrote = [...tx.entries.values()].filter((e) => e.after && bp.collections[e.collection]?.similar?.length);
    return [...Map.groupBy(wrote, (e) => e.collection)].flatMap(([collection, entries]) => {
      if (reader && !this.home.sight(reader, collection)) return [];
      const order = new Map(entries.map((e, i) => [e.record, i]));
      const found = new Map<string, { record: string; like: string; same: string[] }>();
      for (const field of bp.collections[collection]!.similar!) {
        const keyed = entries.flatMap(({ record, before, after }) => {
          const [was, is] = [before, after].map((data) => (typeof data?.[field] === "string" ? keyOf(data[field]) : null));
          return is && is !== was ? [[record, is] as const] : [];
        });
        if (!keyed.length) continue;
        const sql = `SELECT j.value AS key, (SELECT json_group_array(id) FROM (SELECT r.id AS id FROM ${table(collection)} r WHERE ${keyIn("r", field)} = j.value AND r.deleted_at IS NULL LIMIT ${EACH + 1})) AS ids FROM json_each(?) j`;
        const by = new Map(db.all(sql, JSON.stringify([...new Set(keyed.map(([, key]) => key))])).map((r) => [String(r.key), JSON.parse(String(r.ids)) as string[]]));
        for (const [record, key] of keyed)
          for (const like of by.get(key) ?? []) {
            if (like === record || (order.get(like) ?? -1) > order.get(record)!) continue;
            const pair = found.get(`${record} ${like}`) ?? { record, like, same: [] };
            pair.same.push(field);
            found.set(`${record} ${like}`, pair);
          }
      }
      if (!found.size) return [];
      const rows = this.home.rowsFor(reader, collection, [...new Set([...found.values()].map((p) => p.like))]);
      const titles = this.home.titlesOf(reader, rows.map(({ data }) => ({ collection, data, ...(reader ? { may: new Set(Object.keys(data)) } : {}) })));
      const seen = new Map(rows.map((row, i) => [row.id, { data: row.data, title: titles[i]! }]));
      return [...found.values()].flatMap(({ record, like, same }) => {
        const other = seen.get(like);
        const shown = same.filter((field) => other && Object.hasOwn(other.data, field));
        return shown.length ? [{ collection, record, like, same: shown, title: other!.title }] : [];
      });
    });
  }

  /** The same for an answer. */
  told(tx: Tx): Data {
    const all = this.pairs(tx);
    if (!all.length) return {};
    // One that matches in more fields is more likely the same.
    const list = [...all].sort((a, b) => b.same.length - a.same.length).slice(0, SHOWN);
    // That it has the same name or number is something of what is in it.
    for (const { collection, like } of list) this.home.reads.gave(collection, [like]);
    return {
      similar: list.map(({ collection, record, like, same, title }) => ({ collection, record, like, ...(title ? { title } : {}), same })),
      aboutSimilar: `${all.length > SHOWN ? `${SHOWN} of ${all.length}. ` : ""}${ABOUT}`,
    };
  }
}
/** The same of an import: how many of its rows, and the first of them. */
export interface Twins { rows: number; first: Data[] }
export const noTwins = (): Twins => ({ rows: 0, first: [] });
export const joined = (a: Twins, b: Twins): Twins => ({ rows: a.rows + b.rows, first: [...a.first, ...b.first].slice(0, SHOWN) });
/** What one batch found. lines says on which line of the file a new record is. A trial is taken back batch by batch, so there only what was there before counts. */
export function twinsOf(pairs: Pair[], lines: Map<string, number>, trial: boolean): Twins {
  const list = trial ? pairs.filter((p) => !lines.has(p.like)) : pairs;
  const first = list.map(({ record, like, same }) => ({ line: lines.get(record) ?? null, ...(trial ? {} : { record }), like, same }));
  return { rows: new Set(list.map((p) => p.record)).size, first: first.slice(0, SHOWN) };
}
export const toldTwins = ({ rows, first }: Twins): Data => (rows ? { similar: first, aboutSimilar: `${rows} ${rows === 1 ? "row looks" : "rows look"} like a record that was there${first.length < rows ? ", and these are the first" : ""}. ${ABOUT}` } : {});

const ABOUT = "like is a record that was there and has the same in these fields, apart from how it is written. Nothing was held up. Look at both: if they are clearly not the same, go on and say nothing. If they are or may be, tell the person, so that there are not two of one.";
