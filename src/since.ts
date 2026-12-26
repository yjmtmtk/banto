import { type Entry, type Glimpse, type Tx } from "./change.ts";
import { fail } from "./errors.ts";
import { sha256 } from "./ids.ts";
import { alike, canonical } from "./json.ts";
import { apart } from "./links.ts";
import type { Db, SqlRow, SqlValue } from "./sql.ts";
import type { Actor, Blueprint, Data, Row } from "./types.ts";

/** How many records an answer names. */
const SHOWN = 20;
/** Among so many rows of the journal, and so long, something sent twice is looked for. */
const LATELY = 50;
const TWICE_MS = 600_000;
export const LATELY_SAID = `SELECT tx, at FROM (SELECT tx, at, actor, said FROM journal ORDER BY seq DESC LIMIT ${LATELY}) WHERE said = ? AND actor = ? AND at >= ? LIMIT 5`;

/** Something that changed since somebody read it, wrote it or prepared a change to it. */
export interface Later {
  collection: string;
  record: string;
  /** The version they went by. */
  version: number;
  /** What it held then and what it holds now. null where there was none or it is deleted. */
  was: Data | null;
  is: Data | null;
  /** The fields that count here. */
  fields: string[];
  /** It is closed, and only that stands in the way. */
  closed?: boolean;
}

/**
 * Which of these fields somebody else changed since, so that writing them now would undo what they did. Where it says already what is to be written,
 * nothing is lost. Only of what the writer may read, though: trying one value after another would tell them the one it holds.
 */
export const inTheWay = (fields: string[], was: Data, is: Data, wanted: Data, may?: Set<string> | null) =>
  fields.filter((n) => !alike(is[n], was[n]) && ((may && !may.has(n)) || !alike(is[n], wanted[n])));

/** What this needs of the workspace. */
export interface Witness {
  readonly db: Db;
  readonly blueprint: Blueprint;
  runsWorkspace(actor: Actor): boolean;
  mayUndo(actor: Actor): boolean;
  readable(actor: Actor, collection: string): Set<string>;
  sees(actor: Actor, collection: string, id: string): Set<string>;
  glimpse(actor: Actor, changes: Data[], brief?: boolean): (Glimpse | null)[];
  undoneBy(tx: string): string | null;
}

/** What others changed since: whether it stands in the way of a change, and who did what, for the one who hears of it. */
export class Since {
  private readonly home: Witness;
  constructor(home: Witness) {
    this.home = home;
  }

  /** What a record held at a version, or null when that is not known. */
  at(collection: string, id: string, version: unknown): Data | null {
    const row = this.home.db.all("SELECT after FROM journal WHERE collection = ? AND record = ? AND version = ? ORDER BY seq DESC LIMIT 1", collection, id, version as SqlValue)[0];
    return row?.after ? (JSON.parse(String(row.after)) as Data) : null;
  }

  /** What the journal keeps of a change that made a record, to know it if it is sent again. A visitor hears nothing of it, so nothing is kept. */
  said(tx: Tx, entries: Entry[]): string | null {
    const makes = tx.op === "create" || tx.op.startsWith("run.");
    return makes && tx.input && tx.actor.kind !== "public" && entries.some((e) => !e.before) ? sha256(canonical([tx.op, tx.input])) : null;
  }

  /**
   * The same sent by the same member a moment ago. Two equal sales are nothing unusual, so it is saved like any other and only named. Whoever sent it twice
   * by mistake, because the first answer never came, can take one back.
   */
  twice(tx: Tx, said: string | null): Data {
    const from = new Date(tx.now.getTime() - TWICE_MS).toISOString();
    const last = said && this.home.db.all(LATELY_SAID, said, tx.actor.id, from).find((r) => !this.home.undoneBy(String(r.tx)));
    return last ? { alike: { change: last.tx, at: last.at }, aboutAlike: `You sent exactly this a moment ago too, and both are saved. If one was a mistake, ${this.home.mayUndo(tx.actor) ? "take it back with undo" : "tell whoever may undo"}.` } : {};
  }

  /** The fields someone may read of a record, or null for those who read all. */
  may = (actor: Actor, collection: string, id: string) => (this.home.runsWorkspace(actor) ? null : this.home.sees(actor, collection, id));

  /**
   * Somebody writes some fields of a record, going by an earlier version of it. What others changed in the same fields refuses that. What they changed
   * beside them does not, but whoever writes may have decided by it, so it is noted for the answer. A link that followed by itself is not somebody's change.
   */
  write(tx: Tx, collection: string, row: Row, version: unknown, wanted: Data): void {
    if (version === undefined || version === row.version) return;
    const then = this.at(collection, row.id, version);
    if (!then) return fail("conflict", `It changed after you read it (version is now ${row.version})`, "Read it again with get, look at your change, then send it.");
    const { blueprint: bp } = this.home;
    const [was, is] = [apart(bp, collection, then).own, apart(bp, collection, row.data).own];
    const one = { collection, record: row.id, version: Number(version), was, is };
    const names = Object.keys(wanted);
    const fields = inTheWay(names, was, is, wanted, this.may(tx.actor, collection, row.id));
    if (fields.length)
      fail("conflict", `${fields.join(", ")} of "${row.id}" changed after you read it (version is now ${row.version})`, "details says to what and by whom. Look at your change again, then send it with the new version.", this.told(tx.actor, [{ ...one, fields }]));
    const beside = [...new Set([...Object.keys(was), ...Object.keys(is)])].filter((n) => !names.includes(n) && !alike(was[n], is[n]));
    if (beside.length) tx.since.push({ ...one, fields: beside });
  }

  /** For the answer: what others changed beside what was written. */
  beside(tx: Tx): Data {
    if (!tx.since.length || tx.actor.kind === "public") return {};
    return { meanwhile: this.told(tx.actor, tx.since), aboutMeanwhile: `Others changed these after you read them${tx.since.length > SHOWN ? ` (${SHOWN} of ${tx.since.length})` : ""}. It is saved. If you decided by one of them, look again.` };
  }

  /** Who changed what, from what to what, as far as this reader may see it. Of the rest only that something changed. */
  told(actor: Actor, list: Later[]): Data[] {
    const some = list.slice(0, SHOWN);
    const seen = this.home.glimpse(actor, some.map(({ collection, record, was, is }) => ({ collection, record, before: was, after: is })));
    return some.map(({ collection, record, version, is, fields, closed }, i) => {
      const part = seen[i];
      if (!part) return this.home.blueprint.collections[collection] && this.home.readable(actor, collection).size ? { collection, hidden: true } : { hidden: true };
      const open = fields.filter((n) => part.changed.includes(n));
      const by = (sql: string, ...params: SqlValue[]) => who(this.home.db.all(`SELECT tx, at, actor, via FROM journal WHERE collection = ? AND record = ? AND version > ? AND ${sql} ORDER BY seq DESC LIMIT 1`, collection, record, version, ...params)[0]);
      return {
        collection, id: record, ...(part.title ? { title: part.title } : {}),
        ...(closed ? { closed: true } : {}),
        ...(!is ? { deleted: by("after IS NULL") }
          : open.length ? { fields: Object.fromEntries(open.map((n) => [n, { was: short(part.before?.[n]), now: short(part.after?.[n]), ...by("before->?4 IS NOT after->?4", `$.${n}`) }])) } : {}),
        ...(is && open.length < fields.length ? { hidden: true } : {}),
      };
    });
  }
}

const who = (r: SqlRow | undefined): Data => (r ? { by: r.actor, ...(r.via ? { via: r.via } : {}), at: r.at, change: r.tx } : {});
/** A long text would fill the context of an AI that only wants to know that it changed. */
export const short = (v: unknown) => (typeof v === "string" && v.length > 100 ? `${v.slice(0, 100)}… (${v.length} characters)` : (v ?? null));
