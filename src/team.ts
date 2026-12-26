import type { Reads } from "./reads.ts";
import { rolesOf, workOf } from "./actors.ts";
import type { Importing } from "./batches.ts";
import { change, type Glimpse, type Tx, type WriteOptions } from "./change.ts";
import { IMPORTED } from "./changes.ts";
import { fail } from "./errors.ts";
import { newId } from "./ids.ts";
import { type Db, PAGE_MAX, type SqlRow } from "./sql.ts";
import { DAY, duration, HOUR } from "./time.ts";
import { writtenIn } from "./links.ts";
import type { Past } from "./past.ts";
import type { Sight } from "./rights.ts";
import type { Actor, Blueprint, Data, Grant, Role, Row, Verb } from "./types.ts";

/** How far back the first look of a connection goes. */
const FIRST_LOOK_MS = 3 * DAY;
/**
 * The last entry of the journal before a moment. The times go up with the numbers, so halving finds it in some twenty steps. Going back from
 * the end would read all that was done since, for everyone who comes new.
 */
const BEFORE = `WITH RECURSIVE cut(low, high) AS (
  SELECT (SELECT min(seq) FROM journal) - 1, (SELECT max(seq) FROM journal)
  UNION ALL
  SELECT iif(j.at < ?1, (low + high + 1) / 2, low), iif(j.at < ?1, high, j.seq - 1)
    FROM cut CROSS JOIN journal j ON j.seq = (SELECT max(seq) FROM journal WHERE seq <= (low + high + 1) / 2) WHERE low < high
) SELECT low n FROM cut WHERE low >= high`;
/** Lines and notes in one catch-up. It has to stay short, because it uses up the AI's context. */
const NEWS_MAX = 15;
export const NOTE_MAX = 600;
const HOLD_MAX_MS = 8 * HOUR;

/** What this needs of the workspace. */
export interface Room {
  readonly db: Db;
  readonly reads: Reads;
  readonly blueprint: Blueprint;
  readonly past: Past;
  time(): Date;
  runsWorkspace(actor: Actor): boolean;
  roles(actor: Actor): Role[];
  grants(actor: Actor, collection: string, verb: Verb): Grant[];
  sight(actor: Actor, collection: string): Sight | null;
  need(actor: Actor, collection: string, verb: Verb): Grant[];
  raw(collection: string, id: unknown): Row | null;
  visible(actor: Actor, collection: string, id: string): Data | null;
  titlesOf(reader: Actor | null, list: { collection: string; data: Data }[]): string[];
  glimpse(actor: Actor, changes: Data[], brief?: boolean): (Glimpse | null)[];
  write(actor: Actor, op: string, input: Data, options: WriteOptions, fn: (tx: Tx) => Data, approver?: string | null): Data;
  prepared(actor: Actor): Data[];
  importsSince(from: string, work: string): Importing[];
  decidedSince(from: string, connection: string): Data[];
  waitingFor(actor: Actor, connection: string): Data[];
}

/** Several who work here at once, each in a conversation of their own: what the others did meanwhile, the notes they leave, and who has taken what. */
export class Team {
  private readonly home: Room;
  constructor(home: Room) {
    this.home = home;
  }
  private get db() {
    return this.home.db;
  }

  /**
   * What others did since this connection last looked, short enough to read at the start of any work.
   * The workspace keeps the place, so an AI has nothing to remember.
   */
  catchUp(actor: Actor): Data {
    const now = this.home.time();
    const work = workOf(actor) ?? actor.id;
    const connection = actor.connection ?? work;
    // A new conversation goes on from where the last one on this connection looked.
    const last = this.db.all("SELECT seq, at FROM seen WHERE work = ?1 OR connection = ?2 ORDER BY work = ?1 DESC, seq DESC LIMIT 1", work, connection)[0];
    const from = String(last?.at ?? new Date(now.getTime() - FIRST_LOOK_MS).toISOString());
    const seq = last ? Number(last.seq) : Number(this.db.all(BEFORE, from)[0]?.n ?? 0);
    const end = Number(this.db.all("SELECT max(seq) n FROM journal")[0]?.n ?? 0);
    const rows = this.db.all(
      `SELECT * FROM journal WHERE seq > ? AND seq <= ? AND work IS NOT ? AND op NOT IN ('start_session','end_session','erase')
        AND tx NOT IN ${IMPORTED} ORDER BY seq DESC LIMIT ${PAGE_MAX}`, seq, end, work);
    const keeper = this.home.runsWorkspace(actor);
    const lines = new Map<string, Data & { records?: Data[]; seen?: Map<unknown, Data> }>();
    let setup = false;
    // Names and fields only, never what is in them.
    const told = this.home.reads.aside(() => this.home.glimpse(actor, rows.map(change), true));
    // The reason is for whoever reads the journal, of what the same role sees.
    const reader = this.home.past.reader(actor);
    const said = reader === actor ? told : reader && this.home.reads.aside(() => this.home.glimpse(reader, rows.map(change), true));
    // What came and went meanwhile is no news. The rows come newest first.
    const lives = new Map<unknown, { gone: boolean; born: boolean }>();
    for (const [i, r] of rows.entries()) {
      const part = told[i];
      if (part) lives.set(r.record, { gone: lives.get(r.record)?.gone ?? !part.after, born: !part.before });
    }
    for (const [i, r] of rows.entries()) {
      const collection = r.collection as string | null;
      const { by, via, op } = { by: r.actor, via: r.via, op: r.op };
      if (!collection) {
        setup ||= op === "apply";
        if (keeper) lines.set(String(r.seq), { at: r.at, by, ...(via ? { via } : {}), op, ...(r.reason ? { reason: r.reason } : {}) });
        continue;
      }
      if (!this.home.blueprint.collections[collection]) continue;
      const part = told[i];
      if (!part || (part.before && part.after && !part.changed.length)) continue;
      const life = lives.get(r.record)!;
      if (life.gone && life.born) continue;
      const { before: b, after: a, changed: fields, title: name } = part;
      const reason = said?.[i]?.reason ?? null;
      const key = JSON.stringify([by, via, op, collection, reason]);
      const line = lines.get(key) ?? { at: r.at, by, ...(via ? { via } : {}), op, ...(reason ? { reason: String(reason).slice(0, 200) } : {}), collection, records: [], seen: new Map<unknown, Data>() };
      const known = line.seen!.get(r.record);
      if (!known) {
        const entry = { id: r.record, ...(name ? { title: name } : {}), ...(!b ? { new: true } : !a ? { deleted: true } : { fields }) };
        line.seen!.set(r.record, entry);
        if (line.records!.length < 3) line.records!.push(entry);
      } else if (known.fields) {
        // An action can go on with a record that was just made or changed. The rows come newest first.
        if (b) known.fields = [...new Set([...fields, ...(known.fields as string[])])];
        else {
          delete known.fields;
          known.new = true;
        }
      }
      lines.set(key, line);
    }
    // An import may have written a hundred thousand records. It is one line.
    for (const job of this.home.importsSince(from, work)) {
      const sight = this.home.blueprint.collections[job.collection] ? this.home.sight(actor, job.collection) : null;
      if (!sight || sight.where) continue;
      lines.set(job.id, { at: job.finishedAt, by: job.actor.id, ...(job.actor.app ? { via: job.actor.app } : {}), op: job.kind === "undo" ? "undo" : "import_csv", ...(job.reason && keeper ? { reason: job.reason } : {}), collection: job.collection, records: [], count: job.counts.created + job.counts.updated });
    }
    const all = [...lines.values()].map(({ seen, ...line }) => ({ ...line, ...(seen && seen.size > line.records!.length ? { count: seen.size } : {}) }));
    const decided = this.home.decidedSince(from, connection);
    const waiting = this.home.waitingFor(actor, connection);
    const notes = this.openNotes(actor);
    const prepared = this.home.prepared(actor);
    this.db.all("INSERT INTO seen(work,connection,seq,at) VALUES(?1,?2,?3,?4) ON CONFLICT(work) DO UPDATE SET seq = ?3, at = ?4", work, connection, end, now.toISOString());
    return {
      since: from,
      ...(all.length ? { changes: all.slice(0, NEWS_MAX) } : {}),
      ...(all.length > NEWS_MAX || rows.length === PAGE_MAX ? { more: "There are older changes too." } : {}),
      ...(setup ? { blueprint: "The blueprint changed. Fields and actions may differ from what you read before." } : {}),
      ...(decided.length ? { decided } : {}),
      ...(waiting.length ? { waiting: waiting.slice(0, NEWS_MAX) } : {}),
      ...(waiting.length > NEWS_MAX ? { moreWaiting: waiting.length - NEWS_MAX } : {}),
      ...(prepared.length ? { prepared: prepared.slice(0, NEWS_MAX).map(({ change, state, name, by, releaseAt, failed }) => ({ change, ...(state === "prepared" ? {} : { state }), ...(name ? { name } : {}), by, ...(releaseAt ? { releaseAt } : {}), ...(failed ? { failed } : {}) })) } : {}),
      ...(notes.length ? { notes: notes.slice(0, NEWS_MAX) } : {}),
      ...(notes.length > NEWS_MAX ? { moreNotes: notes.length - NEWS_MAX } : {}),
    };
  }

  /** Whoever may read a record reads its notes. A note on nothing in particular stays with the writer's role and those who run the workspace. */
  private openNotes(actor: Actor, only?: { collection: string; record: string }): Data[] {
    const now = this.home.time().toISOString();
    const rows = this.db.all(
      `SELECT * FROM notes WHERE done_at IS NULL AND (text IS NOT NULL OR held_until > ?1)${only ? " AND collection = ?2 AND record = ?3" : ""} ORDER BY id DESC LIMIT 200`,
      now, ...(only ? [only.collection, only.record] : []));
    return rows.filter((r) => this.seesNote(actor, r)).map((r) => {
      const collection = r.collection as string | null;
      const row = collection && this.home.blueprint.collections[collection] ? this.home.raw(collection, r.record) : null;
      const [title] = row ? this.home.titlesOf(actor, [{ collection: collection!, data: row.data }]) : [];
      const held = r.held_until && String(r.held_until) > now;
      return {
        note: r.id, at: r.at, by: r.actor, ...(r.via ? { via: r.via } : {}), ...(r.text ? { text: r.text } : {}),
        ...(collection ? { collection, id: r.record, ...(title ? { title } : {}) } : {}),
        ...(held ? { taken: { by: r.holder === workOf(actor) ? "you" : r.holder_name, until: r.held_until } } : {}),
      };
    });
  }

  private seesNote(actor: Actor, row: SqlRow): boolean {
    if (this.home.runsWorkspace(actor)) return true;
    if (!row.collection) return rolesOf(actor).includes(String(row.role));
    return !!this.home.blueprint.collections[String(row.collection)] && this.home.visible(actor, String(row.collection), String(row.record)) !== null;
  }

  /** Leaves a note, takes work so that nobody else does it too, or closes either. One row is both the note and the hold. */
  note(actor: Actor, input: Data, options: WriteOptions): Data {
    const { text, collection, id, note, take, done, over } = input as { text?: string; collection?: string; id?: string; note?: string; take?: string; done?: boolean; over?: boolean };
    const hold = take === undefined ? null : duration(take);
    if (take !== undefined && (hold === null || hold < 0 || hold > HOLD_MAX_MS)) fail("invalid", "take is written like 30m, from 0m to 8h");
    if (text !== undefined && (!text.trim() || text.length > NOTE_MAX)) fail("invalid", `text needs 1 to ${NOTE_MAX} characters`, "Put longer content in a record and point to it.");
    if (!collection !== !id) fail("invalid", "Send collection and id together");
    if (note && collection) fail("invalid", "Send either note, or collection and id");
    if (!note && text === undefined && take === undefined && !done) fail("invalid", "Send text to leave a note, take to take work, or done to finish");
    return this.home.write(actor, "note", input, options, (tx) => {
      const now = tx.now.toISOString();
      const me = workOf(actor) ?? actor.id;
      const name = `${actor.id}${actor.kind === "agent" && actor.app ? ` through ${actor.app}` : ""}`;
      const until = hold ? new Date(tx.now.getTime() + hold).toISOString() : null;
      if (collection && (!this.home.need(actor, collection, "read") || !this.home.visible(actor, collection, id!))) return fail("not_found", `There is no "${id}" in ${collection}`);
      const find = (): SqlRow | undefined => {
        if (note) return this.db.all("SELECT * FROM notes WHERE id = ? AND done_at IS NULL", note)[0];
        if (!collection || (take === undefined && !done)) return undefined;
        return this.db.all("SELECT * FROM notes WHERE collection = ? AND record = ? AND done_at IS NULL AND held_until > ? LIMIT 1", collection, id!, now)[0];
      };
      const row = find();
      if (note && (!row || !this.seesNote(actor, row))) return fail("not_found", `There is no open note "${note}"`);
      if (!row && (done || hold === 0)) return fail("not_found", "Nothing here is taken", "Pass the id of the note to close it.");
      const held = row?.held_until && String(row.held_until) > now ? row : null;
      // Work can also be taken through the record a note is about.
      const other = held && held.holder !== me ? held : row?.collection && hold ? this.heldBy(String(row.collection), String(row.record), me) : null;
      if (other && !over && (take !== undefined || done))
        fail("conflict", `This is taken by ${String(other.holder_name)} until ${String(other.held_until)}${other.text ? `: ${String(other.text)}` : ""}`, "Do something else, or ask the person. Pass over: true only when they tell you to take it over.");
      if (other && over) {
        tx.notes.push({ takenOver: other.id, from: other.holder_name });
        if (other.id !== row?.id) this.db.all("UPDATE notes SET held_until = NULL WHERE id = ?", other.id!);
      }
      const key = row ? String(row.id) : newId("note", tx.now.getTime());
      if (!row)
        this.db.all("INSERT INTO notes(id,at,actor,role,via,text,collection,record) VALUES(?,?,?,?,?,?,?,?)",
          key, now, actor.id, actor.role, actor.kind === "agent" ? (actor.app ?? null) : null, text ?? null, collection ?? null, id ?? null);
      else if (text !== undefined)
        this.db.all("UPDATE notes SET text = ?, actor = ?, role = ?, via = ?, at = ? WHERE id = ?", text, actor.id, actor.role, actor.kind === "agent" ? (actor.app ?? null) : null, now, key);
      if (take !== undefined) this.db.all("UPDATE notes SET holder = ?, holder_name = ?, held_until = ? WHERE id = ?", hold ? me : null, hold ? name : null, until, key);
      // Letting go of work that never had a note leaves nothing to read.
      if (done || (hold === 0 && !row!.text && text === undefined)) {
        this.db.all("UPDATE notes SET done_at = ?, held_until = NULL WHERE id = ?", now, key);
        return { note: key, done: true };
      }
      const about = row?.collection ? { collection: String(row.collection), record: String(row.record) } : collection ? { collection, record: id! } : null;
      const also = hold && about ? this.openNotes(actor, about).filter((n) => n.note !== key) : [];
      return {
        note: key,
        ...(until ? { takenUntil: until } : {}),
        ...(until && held?.holder === me && !note ? { already: `This connection already had it, since ${String(held.at)}. If that was not you in this conversation, another conversation is on it: leave it alone.` } : {}),
        ...(also.length ? { notes: also } : {}),
      };
    });
  }

  private heldBy(collection: string, record: string, me: string | null): SqlRow | null {
    return this.db.all("SELECT * FROM notes WHERE collection = ? AND record = ? AND done_at IS NULL AND held_until > ? AND holder IS NOT ? LIMIT 1", collection, record, this.home.time().toISOString(), me)[0] ?? null;
  }

  /** An AI cannot write to a record that another AI has taken. People, visitors and jobs are never held up. */
  assertFree(tx: Tx) {
    if (tx.actor.kind !== "agent" || tx.approver || tx.due || !tx.entries.size) return;
    const taken = this.db.all("SELECT * FROM notes WHERE done_at IS NULL AND held_until > ? AND holder IS NOT ?", this.home.time().toISOString(), workOf(tx.actor) ?? tx.actor.id);
    if (!taken.length) return;
    for (const { collection, record } of writtenIn(this.home.blueprint, tx)) {
      const held = taken.find((n) => n.collection === collection && n.record === record);
      if (held)
        fail("conflict", `"${record}" in ${collection} is taken by ${String(held.holder_name)} until ${String(held.held_until)}`, "Do something else, or ask the person. If they tell you to go on, call note with take and over: true.");
    }
  }

  /** Leaves a note from the workspace itself for the next one with this role. */
  leave(role: string, text: string) {
    const now = this.home.time();
    this.db.all("INSERT INTO notes(id,at,actor,role,text) VALUES(?,?,'system',?,?)", newId("note", now.getTime()), now.toISOString(), role, text.slice(0, NOTE_MAX));
  }

  /** Leaves word for the next one who works here. One matter is one note, however often it comes up. */
  tell(about: string, text: string) {
    const now = this.home.time().toISOString();
    this.db.all("INSERT INTO notes(id,at,actor,role,text) VALUES(?1,?2,'system','system',?3) ON CONFLICT(id) DO UPDATE SET at = ?2, text = ?3, done_at = NULL", `note_${about}`, now, text.slice(0, NOTE_MAX));
  }

  settled(about: string) {
    this.db.all("UPDATE notes SET done_at = ? WHERE id = ? AND done_at IS NULL", this.home.time().toISOString(), `note_${about}`);
  }
}
