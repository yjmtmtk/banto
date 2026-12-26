import type { Entry, Need, Proof } from "./change.ts";
import { fail, type Say } from "./errors.ts";
import { commonStart, type Db, namesOne, type SqlRow, type SqlValue } from "./sql.ts";
import type { Actor, Data } from "./types.ts";

/** One change that does not end with the call that made it: it is prepared, waits for a person, is planned for a time, or runs for a while. */

/**
 * How a change stands. prepared: put together, nobody was asked yet. waiting: for a person. planned: for a time. running: it goes on by itself.
 * The others are ends. done is in the journal, under the same id.
 */
export const STATES = ["prepared", "waiting", "planned", "running", "done", "declined", "withdrawn", "failed"] as const;
export type State = (typeof STATES)[number];
/** What still goes on, or waits for somebody. */
export const OPEN = ["prepared", "waiting", "planned", "running"] as const satisfies State[];
/** The states this work has. What it does not have, never happens. */
const MOVES: Record<State, readonly State[]> = {
  prepared: ["waiting", "planned", "done"],
  waiting: ["waiting", "prepared", "planned", "running", "done", "declined", "withdrawn", "failed"],
  planned: ["prepared", "waiting", "planned", "done"],
  running: ["waiting", "done", "failed"],
  done: [], declined: [], withdrawn: [], failed: [],
};

/** One write of a change. */
export interface Step {
  /** create, update, delete, run.<action>, or whatever else can wait for a person. */
  op: string;
  input: Data;
  /** The id a new record will have, given at once so that later steps can refer to it. */
  id?: string;
  who: Actor;
  /** What the fields held when they were prepared. If one is different at the release, someone else changed it meanwhile. */
  was?: Data;
  version?: number;
  /** What a person must approve because of the role of whoever prepared it. */
  asks?: Need[];
}

/** What has to come out in the end, because a person saw it: whole records, or for a later time only what changes in them. */
export interface Basis {
  now: string;
  entries?: Entry[];
  rows?: Data[];
  /** What it leaves broken. */
  still?: Data[];
  /** The revision of the blueprint. */
  rev?: number;
}

export interface Change {
  /** A number that grows, for pages of a list. */
  n: number;
  id: string;
  /** What it is called in the journal. The same, but for those from before 0.21.0. */
  tx: string;
  /** one: a call that has to be approved. set: put together with prepare. import: an import, or the undo of one, which takes a while. */
  kind: "one" | "set" | "import";
  state: State;
  at: string;
  updatedAt: string;
  /** Who put it together. */
  actor: Actor;
  name: string | null;
  steps: Step[];

  /** How often a person was asked. Whoever answers says which of them they saw. */
  round: number;
  /** Who wants it done, now or at its time. */
  asker: Actor | null;
  askedAt: string | null;
  reason: string | null;
  subject: string[];
  why: string[];
  /** Who alone may approve, besides the owner: one for each reason. ANY_ROLE where the roles say it. null in all when they always do. */
  named: (string | string[] | null)[] | null;
  /** What the person sees. */
  shown: Data[];
  basis: Basis | null;

  decidedBy: string | null;
  decidedAt: string | null;
  proof: Proof | null;
  note: string | null;
  /** How the last try to do it ended, when it is prepared again. */
  ended: State | null;

  /** When it is to run, or to go on. */
  due: string | null;
  /** How far an import is. */
  work: Data | null;
  /** Another transaction it is about: the one an undo takes back, or the one that takes back an import that broke off. */
  other: string | null;
  result: Data | null;
  error: string | null;
  /** How a person hears why it failed. */
  say: Say | null;
  finishedAt: string | null;
}
export type Patch = Partial<Omit<Change, "n" | "id" | "state">>;

/** What it does, by the name of the operation. */
export const opOf = (c: Pick<Change, "kind" | "steps">) => (c.kind === "set" ? "release" : c.steps[0]!.op);
/** How it stands for whoever asked: a set that was declined is prepared again, and they have to hear that. */
export const outcome = (c: Change): State => (c.state === "prepared" && c.ended ? c.ended : c.state);

const COLUMNS: Record<keyof Omit<Change, "n">, [column: string, json: boolean]> = {
  id: ["id", false], tx: ["tx", false], kind: ["kind", false], state: ["state", false], at: ["at", false], updatedAt: ["updated_at", false],
  actor: ["actor", true], name: ["name", false], steps: ["steps", true], round: ["round", false], asker: ["asker", true], askedAt: ["asked_at", false],
  reason: ["reason", false], subject: ["subject", true], why: ["why", true], named: ["named", true], shown: ["shown", true], basis: ["basis", true],
  decidedBy: ["decided_by", false], decidedAt: ["decided_at", false], proof: ["proof", false], note: ["note", false], ended: ["ended", false],
  due: ["due", false], work: ["work", true], other: ["other", false], result: ["result", true], error: ["error", false], say: ["say", true], finishedAt: ["finished_at", false],
};
const NONE: Record<string, unknown> = { subject: [], why: [], shown: [] };
const names = Object.keys(COLUMNS) as (keyof typeof COLUMNS)[];

export const readChange = (r: SqlRow): Change =>
  ({ n: Number(r.n), ...Object.fromEntries(names.map((name) => {
    const [column, json] = COLUMNS[name];
    const value = r[column] ?? null;
    return [name, value === null ? (NONE[name] ?? null) : json ? JSON.parse(String(value)) : value];
  })) }) as unknown as Change;

const written = (values: Data): [string[], SqlValue[]] => {
  const known = Object.keys(values).filter((name) => Object.hasOwn(COLUMNS, name) && values[name] !== undefined) as (keyof typeof COLUMNS)[];
  return [known.map((name) => COLUMNS[name][0]), known.map((name) => (COLUMNS[name][1] && values[name] !== null ? JSON.stringify(values[name]) : (values[name] as SqlValue)))];
};

/** Puts one in. former is an id it had before, which links still use. */
export function addChange(db: Db, change: Patch & { id: string; state: State; at: string; kind: Change["kind"]; actor: Actor; steps: Step[] }, former: string | null = null) {
  const [columns, values] = written({ tx: change.id, updatedAt: change.at, ...change });
  db.all(`INSERT INTO changes(former, ${columns.join(", ")}) VALUES(?${", ?".repeat(columns.length)})`, former, ...values);
}

const list = (states: readonly State[]) => states.map((s) => `'${s}'`).join(", ");
/** For what is looked for all the time: what waits, and what is due. */
export const CHANGE_INDEXES = [
  "changes_tx ON changes(tx)",
  "changes_former ON changes(former) WHERE former IS NOT NULL",
  "changes_open ON changes(state) WHERE finished_at IS NULL",
  "changes_due ON changes(due) WHERE due IS NOT NULL",
  "changes_decided ON changes(decided_at) WHERE decided_at IS NOT NULL",
  "changes_import ON changes(finished_at) WHERE kind = 'import'",
];
/** The transactions of imports, which may have written very many records each. */
export const IMPORTED = "(SELECT tx FROM changes WHERE kind = 'import' UNION SELECT other FROM changes WHERE kind = 'import' AND other IS NOT NULL)";

const cleared: Patch = { subject: [], why: [], named: null, shown: [], basis: null, due: null };

/** The table of these changes. How one stands is written here and nowhere else, so whatever happens to it goes by MOVES. */
export class Changes {
  private readonly home: { readonly db: Db; time(): Date };
  constructor(home: Changes["home"]) {
    this.home = home;
  }
  private get db() {
    return this.home.db;
  }

  find(id: string): Change | null {
    // Whatever has an id of today never had another.
    const row = this.db.all("SELECT * FROM changes WHERE id = ?", id)[0] ?? (id.startsWith("tx_") ? undefined : this.db.all("SELECT * FROM changes WHERE former IS NOT NULL AND former = ?", id)[0]);
    return row ? readChange(row) : null;
  }
  one(id: string): Change {
    return this.find(id) ?? fail("not_found", `There is no change "${id}"`);
  }
  /** What the journal calls it. */
  txOf = (id: string) => this.find(id)?.tx ?? id;
  /** Those that ended as this transaction. More than one only from before 0.21.0. */
  of(tx: string): Change[] {
    return this.db.all("SELECT * FROM changes WHERE tx = ? ORDER BY n", tx).map(readChange);
  }

  private rows(where: string, ...values: SqlValue[]): Change[] {
    return this.db.all(`SELECT * FROM changes WHERE ${where}`, ...values).map(readChange);
  }
  /** Those that stand like this, the newest first. */
  inState(states: readonly State[], limit = 200, before = Number.MAX_SAFE_INTEGER): Change[] {
    // Of those that ended there may be many. The open ones are few, and have an index of their own.
    const open = states.every((s) => (OPEN as readonly State[]).includes(s));
    return this.rows(`${open ? "finished_at IS NULL AND " : "+"}state IN (${list(states)}) AND n < ? ORDER BY ${open ? "+" : ""}n DESC LIMIT ?`, before, limit);
  }
  /** What was going on in imports when the workspace moved. */
  under(kind: Change["kind"]): Change[] {
    return this.rows("finished_at IS NULL AND state = 'running' AND kind = ? ORDER BY n", kind);
  }
  /** What waits for a person, the one asked last first. since: only what was asked from then on. */
  waiting(since = "", limit = 200): Change[] {
    return this.rows("finished_at IS NULL AND state = 'waiting' AND asked_at >= ? ORDER BY asked_at DESC, n DESC LIMIT ?", since, limit);
  }
  /** What was decided since. */
  decided(since: string, connection: string, limit: number): Change[] {
    return this.rows("decided_at > ? AND json_extract(asker, '$.connection') = ? AND proof IS NOT 'chat' AND proof IS NOT NULL ORDER BY decided_at DESC LIMIT ?", since, connection, limit);
  }
  /** What the workspace itself asked for with this operation, and nobody answered yet, or somebody said no since then. */
  byItself(op: string, since: string): Change[] {
    const own = "kind = 'one' AND json_extract(steps, '$[0].op') = ? AND json_extract(asker, '$.kind') = 'system'";
    return [...this.rows(`finished_at IS NULL AND state = 'waiting' AND ${own}`, op), ...this.rows(`decided_at > ? AND state = 'declined' AND ${own}`, since, op)];
  }
  /** The imports that ended since, the newest first. */
  imported(since: string, limit: number): Change[] {
    return this.rows("kind = 'import' AND finished_at > ? AND state = 'done' ORDER BY finished_at DESC LIMIT ?", since, limit);
  }
  /** The first whose time has come, also one that still waits for a yes to it. */
  due(kind: Change["kind"], at: string): Change | null {
    return this.rows("due <= ? AND state IN ('planned', 'waiting', 'running') AND kind = ? ORDER BY due, n LIMIT 1", at, kind)[0] ?? null;
  }
  nextDue(): string | null {
    return (this.db.all("SELECT min(due) at FROM changes WHERE due IS NOT NULL AND state IN ('planned', 'waiting', 'running')")[0]?.at as string | null) ?? null;
  }

  add(change: Parameters<typeof addChange>[1]) {
    addChange(this.db, change);
  }

  /** Writes what is known about it by now. It stands as it did. */
  note(id: string, values: Patch) {
    const [columns, given] = written(values as Data);
    if (columns.length) this.db.all(`UPDATE changes SET ${columns.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`, ...given, id);
  }

  /** The one way from one state to the next. Two who come at the same time cannot both do it: whoever comes second finds it elsewhere. */
  move(from: Pick<Change, "id" | "state" | "kind">, to: State, values: Patch = {}) {
    if (!MOVES[from.state].includes(to)) return fail("conflict", `This change is ${from.state} and cannot become ${to}`);
    const now = this.home.time().toISOString();
    const ends = !(OPEN as readonly State[]).includes(to);
    const [columns, given] = written({ ...(to === "prepared" ? cleared : {}), ...(ends ? { due: null, finishedAt: now } : {}), ...values, state: to } as Data);
    const moved = this.db.all(`UPDATE changes SET ${columns.map((c) => `${c} = ?`).join(", ")} WHERE id = ? AND state = ? RETURNING n`, ...given, from.id, from.state);
    if (!moved.length) fail("conflict", "Somebody else dealt with this change just now", "Look at it again with changes.");
  }

  /** What was only prepared can go without a trace. */
  drop(c: Change) {
    if (c.state !== "prepared") fail("conflict", `This change is ${c.state}`);
    this.db.all("DELETE FROM changes WHERE id = ?", c.id);
  }

  /** Clears what nobody needs any more: how an import went that did not come to anything, and what was in a set that was done long ago. */
  tidy(old: string, week: string) {
    this.db.all("UPDATE changes SET steps = '[]' WHERE kind = 'set' AND finished_at < ? AND steps != '[]'", old);
    // What did not fit was shown with its content.
    this.db.all("UPDATE changes SET work = json_set(work, '$.problems', json('[]')) WHERE kind = 'import' AND finished_at < ? AND json_array_length(work, '$.problems') > 0", week);
    this.db.all("DELETE FROM changes WHERE kind = 'import' AND finished_at < ? AND (state != 'done' OR json_extract(work, '$.phase') = 'checked')", old);
  }

  /**
   * Takes out whatever holds the words of records that are erased for good. made are the transactions that wrote them. Answers when somebody was asked about
   * them, which files they were imported from, and which sets hold less now.
   */
  without(ids: string[], made: string[]): { asked: string[]; files: string[]; sets: Change[] } {
    const out: ReturnType<Changes["without"]> = { asked: [], files: [], sets: [] };
    const holds = ["steps", "shown", "basis", "result", "work", "error"].map((c) => namesOne(c, "?1", "?2")).join(" OR ");
    for (const c of this.rows(`tx IN (SELECT value FROM json_each(?3)) OR ${holds}`, JSON.stringify(ids), commonStart(ids), JSON.stringify(made))) {
      const op = opOf(c);
      // The one that is running this very purge stays, because its result is written to it.
      if (op === "purge" && c.state === "waiting") continue;
      if (c.askedAt) out.asked.push(c.askedAt);
      if (c.kind === "import" && c.state !== "waiting") {
        const [{ input: { data: _, unsure: __, ...input }, ...step }] = c.steps as [Step];
        if (made.includes(c.tx) && input.file) out.files.push(String(input.file));
        this.note(c.id, { steps: [{ ...step, input }], work: { ...c.work, problems: [] }, shown: [], basis: null, result: null });
        continue;
      }
      const steps = c.kind === "set" && c.state !== "done" ? c.steps.filter((s) => { const text = JSON.stringify(s); return !ids.some((id) => text.includes(id)); }) : [];
      if (c.kind === "set" && c.state !== "done") out.sets.push({ ...c, steps });
      if (!steps.length) this.db.all("DELETE FROM changes WHERE id = ?", c.id);
      else if (c.state === "prepared") this.note(c.id, { ...cleared, steps, error: null, say: null, note: null, ended: null });
      else this.move(c, "prepared", { steps, error: null, say: null, note: null, ended: null });
    }
    return out;
  }
}

/** After the whole database went back to an earlier moment, whatever waited or was due then has long been dealt with. Once more would reach people twice. */
export function notAgain(db: Db, at: string, why: string) {
  const back = "state = 'prepared', ended = 'failed', due = NULL, basis = NULL";
  db.all(`UPDATE changes SET ${back}, error = ?1 WHERE kind = 'set' AND (state = 'waiting' OR (state = 'planned' AND due <= ?2))`, why, at);
  db.all("UPDATE changes SET state = 'withdrawn', decided_by = 'system', decided_at = ?2, note = ?1, finished_at = ?2 WHERE state = 'waiting'", why, at);
}
