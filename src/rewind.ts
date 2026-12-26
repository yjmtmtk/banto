import { notAgain } from "./changes.ts";
import { fail } from "./errors.ts";
import type { Rename } from "./merge.ts";
import { stacksAfter } from "./stacks.ts";
import { type Db, namedBefore, type SqlRow } from "./sql.ts";
import { DAY } from "./time.ts";
import type { Data } from "./types.ts";

/**
 * Taking the whole database back to an earlier moment. Only Cloudflare keeps such a history, and only whoever holds the Cloudflare account may use it.
 * What people entered goes back. What must not come alive again does not: who may come in, what was erased for good, what was already sent.
 * So before the database goes back, what is needed for that is written down outside of it, and afterwards Workspace.returned() applies it.
 * Everything here reads plain tables, because a workspace that cannot be opened any more has to be taken back too.
 */
export interface Kept {
  /** One for each time, so that nothing is applied twice. */
  token: string;
  /** When it went back, and to where. */
  at: string;
  to: string;
  /** Leads to just before, for the one who wants it undone. */
  undo: string;
  /** The last numbers given out. They are never given out again, because others remember them. */
  seq: number;
  rev: number;
  /** Who may come in, and with what, as it is now. */
  tables: Record<string, SqlRow[]>;
  meta: SqlRow[];
  erased: string[];
  /** Records of which only some fields went, by the names those had at the moment to go back to. Missing from versions before 0.41.0. */
  emptied?: { what: string; fields: Data }[];
  /** Files sent since. Their contents stay in the store, so they need a row to be cleaned up by. */
  files: SqlRow[];
  /** The files of the archive. Missing from versions before it. */
  stacks?: SqlRow[];
  cold?: SqlRow[];
  /** Files whose contents are gone. */
  gone: SqlRow[];
  /** Files in a store other than the workspace's own. */
  stores: Record<string, string[]>;
}

/** Access goes by these. An old copy of them would let in who was shut out, and shut out who came since. */
export const ACCESS = ["members", "keys", "passkeys", "devices", "oauth", "proofs"];
/** Every other table, and what becomes of it. A new table belongs in one of the two; a test asks for it. */
export const GOES_BACK: Record<string, string> = {
  cold: "like stacks", carried: "goes back with the records",
  stacks: "goes back, but files written since wait to be cleared, and rewritten ones stay so", former: "goes back with the journal", marks: "goes back", opened: "goes back with the journal", journal: "goes back, but its numbers go on", blueprints: "goes back, as a revision of its own", meta: "goes back, but for SETTINGS",
  files: "goes back, but for what the store has or no longer has", uploads: "goes back; the store refuses what is no longer there", upload_parts: "the same", links: "goes back", file_uses: "goes back",
  changes: "goes back; what waited is withdrawn, what was planned for since is prepared again, and an import goes on", outbox: "goes back; what waited is not sent", notices: "the same", inbox: "goes back; what waited is not dealt with again",
  jobs: "planned anew", sessions: "emptied, so everyone shows their device again",
  requests: "goes back with what it is about", notes: "goes back", seen: "goes back", rates: "goes back", reads: "goes back", read_days: "the same", erasures: "goes back, and what was erased since is erased again", offsets: "the same at any time", arriving: "goes back; what never came to its end is cleared away", touched: "emptied, and a copy for a trial that was being made begins anew",
};
/** trial and trials_over: a trial goes on, and one that ended has to be cleared away. */
const SETTINGS = ["recovered", "push_key", "sign_key", "hook_secret", "base", "files_store", "trial", "trials_over"];

/** The last number in the journal at a moment. at grows with seq, so this reads no more than what came after. */
export const after = (db: Db, to: string) => Number(db.all("SELECT seq FROM journal WHERE at <= ? ORDER BY seq DESC LIMIT 1", to)[0]?.seq ?? 0);

/** Cloudflare finds a moment by the clock only roughly. */
const ROUGHLY = 60_000;

/**
 * Where to stop. The workspace notes its place in the history of Cloudflare before each change, so it can go to just before the first one that is
 * to go away. mark is null where there is no such note close by, and then the clock has to do. seq is the last number that stays.
 */
export function aim(db: Db, to: string): { seq: number; mark: string | null } {
  const seq = after(db, to);
  const next = db.all("SELECT seq FROM journal WHERE seq > ? ORDER BY seq LIMIT 1", seq)[0];
  const found = next && db.all("SELECT seq, at, mark FROM marks WHERE seq <= ? ORDER BY seq DESC LIMIT 1", next.seq!)[0];
  // Of changes in one moment only some have a note. A few too many go rather than one too few.
  const near = found && (found.seq === next.seq || Date.parse(String(found.at)) > Date.parse(to) - ROUGHLY);
  return near ? { seq: Number(found.seq) - 1, mark: String(found.mark) } : { seq, mark: null };
}

/** The moment itself, or why the database cannot go there. */
export function moment(db: Db, to: unknown, now: Date): string {
  const date = new Date(String(to));
  if (typeof to !== "string" || Number.isNaN(date.getTime())) return fail("invalid", "to is a moment, such as 2027-01-31T09:30:00+09:00");
  if (date.getTime() > now.getTime()) return fail("invalid", "That moment is still to come");
  if (now.getTime() - date.getTime() > 30 * DAY) return fail("invalid", "Cloudflare keeps the last 30 days");
  const began = db.all("SELECT min(created_at) at FROM members")[0]?.at;
  if (!began || String(began) > date.toISOString()) return fail("invalid", `The workspace did not exist yet. It began ${String(began)}`);
  return date.toISOString();
}

/** What would go away: what has a higher number, but for what went back and forth. */
export function since(db: Db, from: number) {
  const count = (sql: string) => Number(db.all(sql, from)[0]!.n);
  return {
    changes: count("SELECT count(DISTINCT tx) n FROM journal WHERE seq > ? AND op != 'rewind'"),
    people: db.all(`SELECT coalesce(m.name, j.actor) name, j.changes FROM (SELECT actor, count(DISTINCT tx) changes FROM journal WHERE seq > ? AND op != 'rewind' GROUP BY actor) j
      LEFT JOIN members m ON m.id = j.actor ORDER BY j.changes DESC LIMIT 50`, from),
    collections: db.all("SELECT collection, count(DISTINCT record) records FROM journal WHERE seq > ? AND collection IS NOT NULL GROUP BY collection ORDER BY 2 DESC LIMIT 50", from),
    settings: Number(db.all("SELECT count(*) n FROM journal WHERE seq > ? AND collection IS NULL AND json_extract(after,'$.blueprint') IS NOT NULL", from)[0]!.n),
    first: db.all("SELECT at FROM journal WHERE seq > ? AND op != 'rewind' ORDER BY seq LIMIT 1", from)[0]?.at ?? null,
    last: db.all("SELECT at FROM journal WHERE seq > ? AND op != 'rewind' ORDER BY seq DESC LIMIT 1", from)[0]?.at ?? null,
  };
}

/** The fields that got another name after a number of the journal, in the order it happened. */
export const renamesSince = (db: Db, from: number): (Rename & { seq: number })[] =>
  db.all("SELECT j.seq, c.value->>'path' AS path FROM journal j, json_each(j.after, '$.changes') c WHERE j.seq > ? AND j.collection IS NULL AND json_extract(j.after,'$.blueprint') IS NOT NULL AND instr(c.value->>'path', ' → ') > 0 ORDER BY j.seq", from)
    .flatMap(({ seq, path }) => { const [, collection, was, is] = /^collections\.(\w+)\.fields\.(\w+) → (\w+)$/.exec(String(path)) ?? []; return is ? [{ seq: Number(seq), collection: collection!, from: was!, to: is }] : []; });

/** What records lost of their fields since. Each field had another name then if it was renamed between that moment and the erasing. */
function emptiedSince(db: Db, from: number, to: number): NonNullable<Kept["emptied"]> {
  const rows = db.all("SELECT seq, after FROM journal WHERE seq > ? AND collection IS NULL AND json_extract(after,'$.purged') IS NOT NULL AND json_extract(after,'$.fields') IS NOT NULL ORDER BY seq", from);
  if (!rows.length) return [];
  const renames = renamesSince(db, to);
  return rows.map(({ seq, after }) => {
    const { purged, fields } = JSON.parse(String(after)) as { purged: string; fields: Data };
    return { what: purged, fields: namedBefore(fields, renames.filter((r) => r.seq < Number(seq) && r.collection === purged.split("/")[0]).map((r) => [r.from, r.to])) };
  });
}

/** An alarm rings within seconds. One this far behind is only what the database says, such as after it went back. */
const LOST_MS = 60_000;
/** When to set the alarm for what is due at next, or null when the one that is set does. What is overdue comes in a second, and one request after another does not put it off. */
export function alarmFor(next: number, set: number | null, now: number): number | null {
  const at = Math.max(next, now + 1000);
  return set === null || at < set || set < now - LOST_MS ? at : null;
}

/** What has to outlive the way back. */
export function keep(db: Db, how: Pick<Kept, "token" | "at" | "to" | "undo">): Kept {
  const list = JSON.stringify(SETTINGS);
  // It may end up a little earlier than asked. To erase again what is erased already does no harm.
  const from = new Date(Date.parse(how.to) - 10 * ROUGHLY).toISOString();
  const stores: Kept["stores"] = {};
  for (const { id, store } of db.all("SELECT id, store FROM files WHERE store != '' AND gone != 2")) (stores[String(store)] ??= []).push(String(id));
  return {
    ...how,
    seq: Number(db.all("SELECT max(seq) n FROM journal")[0]?.n ?? 0),
    rev: Number(db.all("SELECT max(rev) n FROM blueprints")[0]?.n ?? 0),
    tables: Object.fromEntries(ACCESS.map((name) => [name, db.all(`SELECT * FROM ${name}`)])),
    meta: db.all("SELECT key, value FROM meta WHERE key IN (SELECT value FROM json_each(?))", list),
    erased: db.all("SELECT DISTINCT json_extract(after,'$.purged') what FROM journal WHERE seq > ? AND collection IS NULL AND json_extract(after,'$.purged') IS NOT NULL AND json_extract(after,'$.fields') IS NULL", after(db, from)).map((r) => String(r.what)),
    emptied: emptiedSince(db, after(db, from), after(db, how.to)),
    files: db.all("SELECT * FROM files WHERE at > ?", from),
    stacks: db.all("SELECT 1 FROM sqlite_master WHERE name = 'stacks'").length ? db.all("SELECT * FROM stacks") : [],
    cold: db.all("SELECT 1 FROM sqlite_master WHERE name = 'cold'").length ? db.all("SELECT * FROM cold") : [],
    // One erased for good has lost its name at once, and its contents soon after.
    gone: db.all("SELECT id, gone, gone_at, name FROM files WHERE gone_at > ? OR (gone = 1 AND name = '')", from),
    stores,
  };
}

/** Puts back what keep() wrote down, all but what needs the workspace itself. */
export function putBack(db: Db, kept: Kept) {
  const insert = (name: string, rows: SqlRow[], how = "INSERT") => {
    for (const row of rows) {
      const names = Object.keys(row);
      db.all(`${how} INTO ${name}(${names.map((n) => `"${n}"`).join()}) VALUES(${names.map(() => "?").join()})`, ...names.map((n) => row[n]!));
    }
  };
  for (const name of ACCESS) {
    db.all(`DELETE FROM ${name}`);
    insert(name, kept.tables[name]!);
  }
  db.all("DELETE FROM sessions");
  db.all("DELETE FROM meta WHERE key IN (SELECT value FROM json_each(?))", JSON.stringify(SETTINGS));
  insert("meta", kept.meta);
  db.all("UPDATE sqlite_sequence SET seq = max(seq, ?) WHERE name = 'journal'", kept.seq);

  insert("files", kept.files, "INSERT OR IGNORE");
  for (const { id, gone, gone_at, name } of kept.gone) db.all("UPDATE files SET gone = ?1, gone_at = ?2, name = CASE WHEN ?3 = '' THEN '' ELSE name END, due_at = NULL WHERE id = ?4", gone!, gone_at!, name!, id!);
  if (kept.stacks) stacksAfter(db, kept.stacks, kept.at);
  if (kept.cold) stacksAfter(db, kept.cold, kept.at, "cold");
  // One that was to go then may have been put to use since. Nothing goes before there was time to think again.
  const later = new Date(Date.parse(kept.at) + 7 * DAY).toISOString();
  db.all("UPDATE files SET due_at = ?1 WHERE gone = 0 AND due_at < ?1", later);
  const held = JSON.stringify(Object.values(kept.stores).flat());
  db.all("UPDATE files SET store = '' WHERE store != '' AND gone != 2 AND id NOT IN (SELECT value FROM json_each(?))", held);
  for (const [store, ids] of Object.entries(kept.stores)) db.all("UPDATE files SET store = ? WHERE id IN (SELECT value FROM json_each(?))", store, JSON.stringify(ids));

  // Whatever waited then has long been dealt with. Once more would reach people twice.
  const why = `The workspace went back to ${kept.to}, and this was not repeated`;
  db.all("DELETE FROM outbox WHERE state = 'waiting' AND hook = ''");
  db.all("UPDATE outbox SET state = 'failed', error = ? WHERE state = 'waiting'", why);
  db.all("UPDATE notices SET state = 'sent' WHERE state IN ('waiting', 'held')");
  db.all("UPDATE inbox SET state = 'failed', error = ?, next_at = NULL WHERE next_at IS NOT NULL", why);
  notAgain(db, kept.at, why);
  db.all("DELETE FROM jobs");
}

/** A value of a Durable Object holds 2 MB. */
const PIECE = 500_000;
export const pieces = (kept: Kept): string[] => {
  const text = JSON.stringify(kept);
  return Array.from({ length: Math.ceil(text.length / PIECE) }, (_, i) => text.slice(i * PIECE, (i + 1) * PIECE));
};
