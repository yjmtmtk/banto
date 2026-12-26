import type { Imports } from "./batches.ts";
import { type Change, type Changes, OPEN, opOf, outcome, type State, STATES } from "./changes.ts";
import type { WriteOptions } from "./change.ts";
import type { Drafts } from "./drafts.ts";
import { fail } from "./errors.ts";
import type { Past } from "./past.ts";
import type { Requests } from "./requests.ts";
import { PAGE_MAX } from "./sql.ts";
import type { Actor, Data } from "./types.ts";

const PAGE = 50;

/** What this needs of the workspace. */
export interface Window {
  readonly changes: Changes;
  readonly requests: Requests;
  readonly drafts: Drafts;
  readonly imports: Imports;
  readonly past: Past;
  namesIn(changes: Data[], reader?: Actor): Record<string, string>;
}

/** All changes in one place: what is open, and what was done. Each part of one is seen by whoever may see that part, and one of which they see none is not there. */
export class Listing {
  private readonly home: Window;
  constructor(home: Window) {
    this.home = home;
  }

  /** One that did not end with its call. whole looks into it: whether it could be released as it is, how the rows of an import fared. */
  private entry(actor: Actor, c: Change, whole: boolean): Data | null {
    const ask = this.home.requests.part(actor, c);
    const set = c.kind === "set" ? this.home.drafts.part(actor, c, whole) : null;
    const run = c.kind === "import" ? this.home.imports.part(actor, c) : null;
    if (!ask && !set && !run) return null;
    // Whoever put a set together and whoever asks for its release may be two.
    const { askedBy, ...rest } = ask ?? {};
    const by = c.kind === "set" && set ? { by: c.actor.id, ...(c.actor.app ? { via: c.actor.app } : {}), ...(ask && c.round ? { askedBy: (askedBy as Data).id } : {}) } : askedBy ? { by: (askedBy as Data).id, byName: (askedBy as Data).name, ...((askedBy as Data).via ? { via: (askedBy as Data).via } : {}) } : { by: c.actor.id, ...(c.actor.app ? { via: c.actor.app } : {}) };
    return {
      change: c.id, state: c.state, ...(outcome(c) !== c.state ? { last: outcome(c) } : {}), at: c.kind === "set" ? c.at : (c.askedAt ?? c.at), op: opOf(c).replace(/^run\./, ""), ...by, ...rest, ...set, ...run,
      ...(rest.records ? { records: (rest.records as Data[]).map(named) } : {}),
    };
  }

  list(actor: Actor, input: Data): Data {
    if (input.change !== undefined) return this.one(actor, String(input.change));
    if (actor.kind === "public") return { changes: [] };
    const { state, collection, id, by, before } = input as { state?: State; collection?: string; id?: string; by?: string; before?: number };
    if (state !== undefined && !STATES.includes(state)) return fail("invalid", `There is no state "${state}"`, `You can use: ${STATES.join(", ")}`);
    const limit = Math.min(Math.max(1, Number(input.limit ?? PAGE)), PAGE_MAX);
    const isOpen = (OPEN as readonly string[]).includes(state ?? "");
    // By what they are shown, or the filter would tell what the entry does not.
    const wanted = (entry: Data) => (by === undefined || entry.by === by || entry.askedBy === by)
      && ((collection === undefined && id === undefined) || [entry, ...((entry.steps as Data[] | undefined) ?? []), ...((entry.records as Data[] | undefined) ?? [])].some((r) => (collection === undefined || r.collection === collection) && (id === undefined || r.id === id)));
    const entries = (list: Change[]) => list.flatMap((c) => { const entry = this.entry(actor, c, false); return entry && wanted(entry) ? [entry] : []; });
    const answer = (changes: Data[], next: number | null) => ({ changes, names: this.home.namesIn(changes.flatMap((c) => (c.records as Data[] | undefined) ?? []), actor), next });

    const open = state === undefined ? (before === undefined ? entries(this.home.changes.inState(OPEN)) : []) : isOpen ? entries(this.home.changes.inState([state])) : [];
    if (isOpen) return answer(open, null);
    if ((state ?? "done") === "done") {
      const { items, next } = this.home.past.done(actor, { limit, ...(collection === undefined ? {} : { collection }), ...(id === undefined ? {} : { id }), ...(by === undefined ? {} : { by }), ...(before === undefined ? {} : { before }) });
      // What others asked for and this person may decide is not in the part of the journal they read. The latest of it stands on the first page.
      const known = new Set(items.map((c) => c.change));
      const decided = before === undefined && this.home.past.reader(actor) !== actor ? entries(this.home.changes.inState(["done"], PAGE_MAX)).filter((c) => c.by !== actor.id && !known.has(c.change)).slice(0, limit) : [];
      const all = decided.length ? [...items, ...decided].sort((a, b) => String(b.decidedAt ?? b.at).localeCompare(String(a.decidedAt ?? a.at))) : items;
      return answer([...open, ...all], next);
    }
    const rows = this.home.changes.inState([state!], PAGE_MAX, before);
    const found: Data[] = [];
    let last: number | null = null;
    for (const c of rows) {
      if (found.length === limit) return answer([...open, ...found], last);
      found.push(...entries([c]));
      last = c.n;
    }
    return answer([...open, ...found], rows.length === PAGE_MAX ? last : null);
  }

  /** Ends one before it happens. What was put together is let go of step by step: first the question or the time, then all of it. */
  withdraw(actor: Actor, id: string, note: string | null, options: WriteOptions): Data {
    const c = this.home.changes.find(id);
    const shared = !!c && this.home.drafts.shares(actor, c);
    if (!c || (!shared && !this.entry(actor, c, false))) return fail("not_found", `There is no change "${id}"`, "What was done is taken back with undo.");
    if (c.state === "waiting") return options.preview ? { preview: true } : this.home.requests.recall(actor, c, shared, note);
    if ((c.state === "prepared" || c.state === "planned") && shared) return this.home.drafts.drop(actor, id, options);
    if (c.state === "running") return fail("conflict", "It is running and cannot be stopped", "Wait for its end with changes, then undo it.");
    return fail("conflict", `This is over already (${outcome(c)})`, c.state === "done" ? "undo takes it back." : undefined);
  }

  /** One of them, with everything about it. */
  one(actor: Actor, id: string): Data {
    const c = this.home.changes.find(id);
    const missing = () => fail("not_found", `There is no change "${id}"`);
    if (actor.kind === "public") {
      // All visitors are one member, so what one of them sent must not reach the next. Whoever has the id hears how it ended.
      if (!c?.round || c.asker?.kind !== "public") return missing();
      return { change: c.id, state: outcome(c), ...(c.note ? { note: c.note } : {}) };
    }
    const entry = c && this.entry(actor, c, true);
    const tx = c?.tx ?? id;
    const done = !c || c.state === "done" ? this.home.past.whole(actor, tx) : null;
    if (!entry && !done) return missing();
    const undoneBy = done || entry?.state === "done" ? this.home.past.undoneBy(tx) : null;
    const all = { ...entry, ...done, ...(entry ? { change: c!.id } : {}), ...(undoneBy ? { undoneBy } : {}) } as Data;
    return { ...all, names: this.home.namesIn((all.records as Data[] | undefined) ?? [], actor) };
  }
}

/** In an answer a record goes by its id, wherever it stands. */
const named = ({ record, ...row }: Data): Data => (record === undefined ? row : { ...(row.collection ? { collection: row.collection } : {}), id: record, ...row });
