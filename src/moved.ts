import { addChange, type Basis, type Change, type State, type Step } from "./changes.ts";
import type { Entry } from "./change.ts";
import { newId } from "./ids.ts";
import type { Db, SqlRow, SqlValue } from "./sql.ts";
import type { Actor, Data } from "./types.ts";

/** Until 0.20.0 requests, prepared changes and imports had a table each. */
const BEFORE = ["asks", "prepared", "imports"] as const;
export type Before = Record<(typeof BEFORE)[number], SqlRow[]>;

const json = <T = Data>(v: SqlValue | undefined): T | null => (v == null ? null : (JSON.parse(String(v)) as T));
const ASKED: Record<string, State> = { waiting: "waiting", approved: "done", declined: "declined", withdrawn: "withdrawn", failed: "failed" };
/** What an operation takes was called otherwise. */
const RENAMED: Record<string, string> = { undo: "tx", release: "id" };

/** What a request brings along, whether it stands for itself or is about a set or an import. */
function askedFor(r: SqlRow): Partial<Change> {
  const { tx: _, import: __, say, ...result } = json<Data & { say?: Change["say"] }>(r.result) ?? {};
  const preview = json<Data[]>(r.preview)!;
  const basis = json<{ now: string; entries: Entry[]; rev?: number; still?: Data[] }>(r.basis)!;
  const planned = r.op === "release" ? (preview.find((p) => p.scheduled)?.scheduled as { at: string } | undefined)?.at : undefined;
  const shown = preview.map((p) => (p.scheduled ? { ...p, scheduled: (({ id, mark: _, ...rest }) => ({ change: id, ...rest }))(p.scheduled as Data) } : p));
  const seen: Basis = planned === undefined ? basis : { now: planned, rows: preview.filter((p) => p.collection || p.stillBroken), ...(basis.rev === undefined ? {} : { rev: basis.rev }) };
  return {
    round: 1, asker: json<Actor>(r.actor)!, askedAt: String(r.at), reason: r.reason as string | null, subject: json<string[]>(r.subject)!, why: json<string[]>(r.why)!,
    named: json<string[]>(r.named), shown, basis: seen, decidedBy: r.decided_by as string | null, decidedAt: r.decided_at as string | null,
    proof: (r.proof ?? null) as Change["proof"], note: r.note as string | null, result: r.result == null ? null : result, say: say ?? null,
    ...(planned !== undefined && r.state === "waiting" ? { due: planned } : {}),
  };
}

/** Puts them where all changes are now. Their ids stay, and where two became one, both lead to it. */
export function takeOver(db: Db, { asks, prepared, imports }: Before) {
  const requests = new Map(asks.map((r) => [String(r.id), r]));
  const found: { at: string; add: () => void }[] = [];
  const add = (change: Parameters<typeof addChange>[1], former: string | null = null) => found.push({ at: change.at, add: () => addChange(db, change, former) });
  const freshTx = (at: string) => newId("tx", Date.parse(at));
  const ends = (state: State, at: SqlValue | undefined) => (["prepared", "waiting", "planned", "running"].includes(state) ? null : String(at));

  for (const r of prepared) {
    const [id, at] = [String(r.id), String(r.at)];
    const steps = json<Step[]>(r.changes)!;
    const actor = steps.find((s) => s.who.id === r.actor)?.who ?? { id: String(r.actor), name: String(r.actor), role: String(r.role), kind: r.via ? "agent" : "person" } as Actor;
    const base = {
      id, kind: "set" as const, at, updatedAt: String(r.updated_at), actor: { ...actor, role: String(r.role), ...(r.via ? { app: String(r.via) } : {}) }, name: r.name as string | null, steps,
      ...(r.error ? { error: String(r.error), ended: "failed" as const } : {}),
    };
    if (r.done_at) {
      add({ ...base, state: "done", tx: String(r.tx), finishedAt: String(r.done_at) });
      continue;
    }
    // The last one that asked for its release stands for all of them.
    const waiting = [...requests.values()].filter((q) => q.op === "release" && q.state === "waiting" && json(q.input)?.id === id).sort((a, b) => (String(a.id) < String(b.id) ? 1 : -1))[0];
    const releaser = json<{ who: Actor; approver: string | null; reason: string | null; approved?: Basis }>(r.releaser);
    if (r.release_at)
      add({ ...base, state: "planned", tx: freshTx(at), due: String(r.release_at), asker: releaser!.who, reason: releaser!.reason, decidedBy: releaser!.approver, basis: releaser!.approved ?? null });
    else if (waiting) {
      requests.delete(String(waiting.id));
      add({ ...base, state: "waiting", tx: freshTx(at), ...askedFor(waiting) }, String(waiting.id));
    } else add({ ...base, state: "prepared", tx: freshTx(at) });
  }

  for (const r of imports) {
    const at = String(r.at);
    const actor = json<Actor>(r.actor)!;
    const ask = r.ask ? requests.get(String(r.ask)) : undefined;
    if (ask) requests.delete(String(ask.id));
    const phase = String(r.state);
    // One whose request was turned down kept waiting in its own table.
    const state: State = phase === "waiting" ? (ask ? (ASKED[String(ask.state)] ?? "failed") : "failed") : ["checking", "running", "returning"].includes(phase) ? "running" : ["done", "checked"].includes(phase) ? "done" : "failed";
    const asked = ask ? askedFor(ask) : {};
    add({
      id: String(r.id), kind: "import", tx: String(r.tx), at, actor, asker: actor, reason: r.reason as string | null, ...asked, result: null, state,
      steps: [{ op: r.kind === "undo" ? "undo" : "import_csv", input: json(r.input)!, who: actor }],
      decidedBy: (r.approver ?? asked.decidedBy ?? null) as string | null, proof: (r.proof ?? asked.proof ?? null) as Change["proof"],
      work: { phase: phase === "running" ? "writing" : phase, collection: r.collection, total: r.total, done: r.done, counts: json(r.counts), problems: json<Data[]>(r.problems), cursor: r.cursor, tries: r.tries }, other: r.other as string | null,
      due: r.next_at as string | null, error: r.error as string | null, finishedAt: ends(state, r.finished_at ?? ask?.decided_at ?? at),
    }, ask ? String(ask.id) : null);
  }

  for (const r of requests.values()) {
    const at = String(r.at);
    // Of several questions about one release only the last one can still be answered.
    const state = r.op === "release" && r.state === "waiting" ? "withdrawn" : (ASKED[String(r.state)] ?? "failed");
    const input = json(r.input)!;
    const old = RENAMED[String(r.op)];
    const { [old ?? ""]: about, ...rest } = input;
    const asked = askedFor(r);
    add({
      id: String(r.id), kind: "one", tx: (json(r.result)?.tx as string | undefined) ?? freshTx(at), at, actor: asked.asker!, state, ...asked,
      steps: [{ op: String(r.op), input: old && about !== undefined ? { change: about, ...rest } : input, who: asked.asker! }],
      finishedAt: ends(state, r.decided_at ?? at),
    });
  }
  // Their numbers go by when each began.
  for (const { add } of found.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))) add();
}

/** Once, when a workspace from before opens. Its journal stays as it is, so this takes no longer than there are requests. */
export function gather(db: Db) {
  const there = new Set(db.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('asks', 'prepared', 'imports')").map((r) => String(r.name)));
  if (!there.size) return;
  takeOver(db, Object.fromEntries(BEFORE.map((name) => [name, there.has(name) ? db.all(`SELECT * FROM ${name}`) : []])) as Before);
  for (const name of there) db.all(`DROP TABLE ${name}`);
}
