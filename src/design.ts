import { validate, isExpression } from "./blueprint.ts";
import type { Tx, WriteOptions } from "./change.ts";
import { type Change, diff, loosensProof } from "./diff.ts";
import { BantoError, fail } from "./errors.ts";
import { table } from "./expr.ts";
import { type Problem, record as checkRecord } from "./fields.ts";
import type { Jobs } from "./jobs.ts";
import { alike, mergePatch } from "./json.ts";
import type { Links } from "./links.ts";
import type { Locks } from "./locks.ts";
import type { Phones } from "./phones.ts";
import { active, type AnyPlugin } from "./plugin.ts";
import type { Post } from "./post.ts";
import { askNotes, holdsBack, newlySeen, silentTells } from "./reach.ts";
import { createCollections } from "./schema.ts";
import type { Shelf } from "./shelf.ts";
import type { Shortcuts } from "./shortcuts.ts";
import type { Db } from "./sql.ts";
import { type Actor, type Blueprint, type Data, isComputed, isFound } from "./types.ts";

/** How many records of a collection a new blueprint is held against. */
const SURVEY_MAX = 5000;

/** What this needs of the workspace. */
export interface Basis {
  readonly db: Db;
  readonly blueprint: Blueprint;
  readonly rev: number;
  readonly zone: string;
  readonly base: string;
  readonly plugins: readonly AnyPlugin[];
  readonly shelf: Shelf;
  readonly jobs: Jobs;
  readonly links: Links;
  readonly locks: Locks;
  readonly post: Post;
  readonly phones: Phones;
  readonly shortcuts: Shortcuts;
  member(id: string): Actor | null;
  /** The people a role or the id of a member stands for, as this blueprint has it. */
  peopleNamed(bp: Blueprint, name: string): { id: string; phone: boolean }[];
  /** The fields of a blueprint that addresses go by. */
  namesOf(bp: Blueprint): { collection: string; field: string }[];
  /** Reads the blueprint again. */
  forget(): void;
  isOwner(actor: Actor): boolean;
  runsWorkspace(actor: Actor): boolean;
  write(actor: Actor, op: string, input: Data, options: WriteOptions, fn: (tx: Tx) => Data, approver?: string | null): Data;
  begin(actor: Actor, op: string, reason?: string | null, approver?: string | null): Tx;
  peek<T>(fn: () => T, at?: Date): T;
  /** Refuses a record that breaks a rule of its collection. */
  judge(tx: Tx, collection: string, id: string, data: Data, written: boolean): void;
}

/** Changing the blueprint: what a new one changes, who has to agree, what no longer fits, and earlier ones. */
export class Design {
  private readonly home: Basis;
  constructor(home: Basis) {
    this.home = home;
  }

  private notesOn(bp: Blueprint) {
    const unset = Object.entries(bp.inbox ?? {}).filter(([, i]) => this.home.post.hasSecret?.(i.secret.slice(1)) === false)
      .map(([name, i]) => `The inbox ${name} refuses everything until the environment variable ${i.secret.slice(1)} is set on the server. The sender's address for it is ${this.home.base}/inbox/${name}`);
    const told = [...new Set(Object.values(bp.actions ?? {}).flatMap((a) => a.steps.flatMap((s) => (s.tell && !isExpression(s.tell) ? [s.tell] : []))))];
    const silent = told.flatMap((to) => {
      const people = this.home.peopleNamed(bp, to);
      return !people.length ? [`tell names "${to}", but no person has this id or role`] : people.filter((p) => !p.phone).slice(0, 20).map((p) => this.home.phones.noPhone(p.id));
    });
    const lost = Object.entries({ ...bp.collections, ...bp.actions }).flatMap(([name, { approver }]) =>
      approver && !isExpression(approver) && !this.home.peopleNamed(bp, approver).length ? [`The approver of ${name} is "${approver}", but no person has this id or role, so only the owner can approve`] : []);
    return [...askNotes(bp), ...unset, ...lost, ...silentTells(bp), ...new Set(silent), ...active(this.home.plugins, bp).flatMap(({ plugin, config }) => plugin.notes?.(config, bp) ?? [])];
  }

  /** The blueprint that is sent: all of it, a patch, or an earlier revision. */
  next(input: Data): Blueprint {
    if (input.revision !== undefined) {
      const row = this.home.db.all("SELECT body FROM blueprints WHERE rev = ?", Number(input.revision))[0];
      if (!row) return fail("not_found", `There is no revision ${String(input.revision)} of the blueprint`);
      return validate(JSON.parse(String(row.body)), this.home.plugins);
    }
    if (!input.blueprint === !input.patch) return fail("invalid", "Send either blueprint (all of it) or patch (what changes)");
    if (this.home.rev && typeof input.blueprint === "object" && !("name" in input.blueprint!))
      return fail("invalid", "blueprint is all of it, and this has no name, so it looks like a part", "Send what changes in patch. On the command line: --patch @file.json");
    const base = this.renamed(this.home.blueprint, (input.rename as Record<string, string> | undefined) ?? {});
    return validate(input.blueprint ?? mergePatch(base, input.patch), this.home.plugins);
  }

  /** Renames fields in the current blueprint first, so that patch can use the new names. */
  private renamed(bp: Blueprint, rename: Record<string, string>): Blueprint {
    const out = structuredClone(bp);
    for (const [from, to] of Object.entries(rename)) {
      const [collection, field] = from.split(".") as [string, string];
      const fields = out.collections[collection]?.fields;
      if (!fields?.[field] || !/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(to) || fields[to])
        return fail("invalid", `Cannot rename "${from}" to "${to}"`, 'Write a field that exists and a name that does not, like {"customers.tel": "phone"}.');
      out.collections[collection]!.fields = Object.fromEntries(
        Object.entries(fields).map(([n, f]) => [n === field ? to : n, f]));
    }
    return out;
  }

  private changesTo(next: Blueprint, rename: Record<string, string>): Change[] {
    return [
      ...Object.entries(rename).map(([from, to]): Change => ({ path: `collections.${from.replace(".", ".fields.")} → ${to}`, kind: "change", careful: holdsBack(this.home.blueprint, from) })),
      ...diff(this.renamed(this.home.blueprint, rename), next, this.home.plugins, new Set(this.home.db.all("SELECT DISTINCT role FROM members").map((r) => String(r.role)))),
    ];
  }

  /** How many records do not fit the blueprint that was just installed: values of another kind, and rules that refuse their next change. Neither stops the new blueprint. */
  private misfits(tx: Tx, old: Blueprint): Data[] {
    return Object.entries(this.home.blueprint.collections).flatMap(([collection, c]) => {
      if (!old.collections[collection] || alike(old.collections[collection], c)) return [];
      const stored = Object.fromEntries(Object.entries(c.fields).filter(([, f]) => !isComputed(f) && !isFound(f)));
      const found = new Map<string, { count: number; example: string }>();
      const note = (problem: string, example: string) => found.set(problem, { example, ...found.get(problem), count: (found.get(problem)?.count ?? 0) + 1 });
      // The newest are the ones people still work with.
      const rows = this.home.db.all(`SELECT id, version, data FROM ${table(collection)} WHERE deleted_at IS NULL ORDER BY id DESC LIMIT ${SURVEY_MAX + 1}`);
      for (const row of rows.slice(0, SURVEY_MAX)) {
        const [id, data] = [String(row.id), JSON.parse(String(row.data)) as Data];
        const problems: Problem[] = [];
        const held = Object.fromEntries(Object.entries(data).filter(([name]) => Object.hasOwn(stored, name)));
        const kept = checkRecord(stored, held, { zone: this.home.zone }, problems);
        // Writing it would tidy it. Until then no condition finds it and no sum counts it.
        for (const name of Object.keys(held))
          if (!problems.some((p) => p.field === name) && !alike(held[name], kept[name])) problems.push({ field: name, message: `is kept in another form than ${stored[name]!.type} is, so conditions and sums miss it. Writing the same value again with update puts it right` });
        for (const p of problems) note(`${p.field}: ${p.message}`, id);
        try {
          const as = { collection, record: id, version: Number(row.version), before: null, after: data };
          // Closed days are not counted: what was booked before them may stay.
          this.home.judge({ ...tx, op: "undo", entries: new Map([[`${collection}/${id}`, as]]) }, collection, id, data, true);
        } catch (e) {
          if (!(e instanceof BantoError)) throw e;
          note(e.message, id);
        }
      }
      const only = rows.length > SURVEY_MAX ? { lookedAt: `the newest ${SURVEY_MAX} records` } : {};
      return [...found].map(([problem, hit]) => ({ collection, problem, ...hit, ...only }));
    });
  }

  /** A default is for new records. Those that exist stay empty, and sums and conditions would quietly leave them out. */
  private unfilled(changes: Change[], next: Blueprint): string[] {
    const touched = [...new Set(changes.map((c) => c.path.split(".")).filter(([part]) => part === "collections").map(([, name]) => name!))];
    const open = touched.flatMap((name) => (next.collections[name]?.noOverlap ?? []).filter((r) => !next.collections[name]!.fields[r.from]!.required && !new RegExp(`\\b${r.from}\\b`).test(r.where ?? ""))
      .map((r) => `A record of ${name} without ${r.from} takes no time, so noOverlap does not hold it. Make ${r.from} required if it should always.`));
    return [...open, ...changes.flatMap(({ kind, path }) => {
      const [, collection, field] = /^collections\.(\w+)\.fields\.(\w+)$/.exec(path) ?? [];
      if (kind !== "add" || !field || next.collections[collection!]!.fields[field]!.default === undefined || !this.home.blueprint.collections[collection!]) return [];
      const { locked } = next.collections[collection!]!.fields[field]!;
      // A field that was there before and was taken out still has what it held.
      const count = Number(this.home.db.all(`SELECT count(*) n FROM ${table(collection!)} WHERE deleted_at IS NULL AND data->>'$.${field}' IS NULL`)[0]!.n);
      return count ? [`The default of ${collection}.${field} is only for new records. ${count} that exist are empty there. If they should have a value, ${locked ? "an action has to set it, because the field is locked" : "fill them with update"}.`] : [];
    })];
  }

  plan(actor: Actor, input: Data) {
    if (!this.home.runsWorkspace(actor)) fail("forbidden", "You may not change the blueprint");
    // The same code as apply, taken back, so that it cannot promise anything else.
    return this.home.peek(() => {
      const { rev } = this.home;
      const tx = this.home.begin(actor, "apply", null, null);
      const { revision: _, ...found } = this.install(tx, input);
      return { revision: rev, ...found, needsApproval: tx.asks.length > 0 };
    });
  }

  /**
   * While a workspace is being set up there is nothing to protect, and nobody could answer: no record was ever written, and no device
   * is registered. Until then the blueprint changes freely, except for how a person confirms, which someone asked for.
   */
  private needsOwner(changes: Change[]) {
    if (this.home.rev === 0 || !changes.some((c) => c.careful)) return false;
    return this.used() || loosensProof(changes);
  }

  /** Whether anything was ever written, or a device registered. */
  used = () => this.home.db.all("SELECT 1 FROM journal WHERE collection IS NOT NULL LIMIT 1").length > 0 || this.home.db.all("SELECT 1 FROM passkeys LIMIT 1").length > 0;

  apply(actor: Actor, input: Data, options: WriteOptions) {
    if (!this.home.runsWorkspace(actor)) fail("forbidden", "You may not change the blueprint");
    return this.home.write(actor, "apply", input, options, (tx) => {
      const base = input.baseRevision;
      if (base !== undefined && base !== this.home.rev)
        fail("conflict", `The blueprint is already at revision ${this.home.rev}`, "Read it again with blueprint.");
      return this.install(tx, input);
    });
  }

  install(tx: Tx, input: Data): Data {
    const next = this.next(input);
    const rename = (input.rename as Record<string, string> | undefined) ?? {};
    const changes = this.changesTo(next, rename);
    const notes = [...newlySeen(changes, next), ...this.unfilled(changes, next), ...this.notesOn(next)];
    if (!changes.length) return { revision: this.home.rev, changes, misfits: [], ...(notes.length ? { notes } : {}) };
    const old = this.renamed(this.home.blueprint, rename);
    if (!this.home.isOwner(tx.actor) && !tx.approver && this.needsOwner(changes))
      tx.asks.push(...changes.filter((c) => c.careful).map((c) => ({ why: `blueprint: ${c.kind} ${c.path}` })));
    for (const [from, to] of Object.entries(rename)) {
      const [collection, field] = from.split(".") as [string, string];
      const move = (col: string) =>
        `json_remove(json_set(${col},'$.${to}',json(${col}->'$.${field}')),'$.${field}')`;
      const has = (col: string) => `json_type(${col},'$.${field}') IS NOT NULL`;
      this.home.locks.rename(collection, field, to);
      this.home.db.all(`UPDATE ${table(collection)} SET data = ${move("data")} WHERE ${has("data")}`);
      for (const col of ["before", "after"])
        this.home.db.all(`UPDATE journal SET ${col} = ${move(col)} WHERE collection = ? AND ${has(col)}`, collection);
      this.home.db.all("UPDATE links SET field = ? WHERE collection = ? AND field = ?", to, collection, field);
      this.home.db.all("UPDATE OR IGNORE links SET field = ? WHERE collection = ? AND field = ?", `~${to}`, collection, `~${field}`);
    }
    const rev = this.home.rev + 1;
    const body = JSON.stringify(next);
    if (Buffer.byteLength(body) > 1_500_000) fail("too_large", "The blueprint can be at most 1.5 MB, pages included", "Upload pictures and large parts as files and use them as /files/<id>.");
    this.home.db.all("INSERT INTO blueprints(rev,at,by,reason,body) VALUES(?,?,?,?,?)", rev, tx.now.toISOString(), tx.actor.id, tx.reason, body);
    createCollections(this.home.db, next, this.home.namesOf(next));
    this.home.db.all("DELETE FROM jobs WHERE name NOT IN (SELECT value FROM json_each(?))", JSON.stringify(Object.keys(next.jobs ?? {})));
    this.home.jobs.plan(next, tx.now);
    this.home.forget();
    const opened = this.home.locks.release(old);
    const links = this.home.links.renew(tx, old, opened);
    const { closed, notes: kept, lost } = this.home.locks.renew(tx, old, opened);
    notes.push(...kept);
    // What was closed shows something else from here on, and going back to the earlier blueprint does not bring it back.
    if (!this.home.isOwner(tx.actor) && !tx.approver) tx.asks.push(...lost.map((why) => ({ why: `blueprint: ${why}` })));
    this.home.shelf.useBlueprint(tx.now.toISOString());
    if (changes.some((c) => c.path.endsWith("keepFiles"))) this.home.shelf.weighFree(tx.now.toISOString());
    const misfits = this.misfits(tx, old);
    notes.push(...this.home.shortcuts.broken((id) => this.home.member(id)));
    tx.notes.push({ blueprint: rev, changes, ...(links.length ? { links } : {}), ...(closed.length ? { closed } : {}), ...(misfits.length ? { misfits } : {}) });
    return { revision: rev, changes, ...(links.length ? { links } : {}), ...(closed.length ? { closed } : {}), misfits, ...(notes.length ? { notes } : {}) };
  }

  read(actor: Actor, input: Data) {
    if (!this.home.runsWorkspace(actor)) fail("forbidden", "You may not read the blueprint");
    if (typeof input.path === "string") {
      const from = input.revision === undefined ? this.home.blueprint : this.revision(Number(input.revision));
      // A name can contain "." (/feed.xml). If all the rest is a name, use it.
      let value: unknown = from;
      for (let rest = input.path; rest && value !== undefined; ) {
        const own = (key: string) => value !== null && typeof value === "object" && Object.hasOwn(value, key);
        const key = own(rest) ? rest : rest.split(".")[0]!;
        value = own(key) ? (value as Data)[key] : undefined;
        rest = rest.slice(key.length + 1);
      }
      if (value === undefined) return fail("not_found", `The blueprint has no ${input.path}`);
      return { revision: input.revision ?? this.home.rev, path: input.path, value };
    }
    if (input.revision === undefined) {
      const history = this.home.db.all("SELECT rev, at, by, reason FROM blueprints ORDER BY rev DESC LIMIT 20");
      return { revision: this.home.rev, blueprint: this.home.blueprint, history };
    }
    return { revision: Number(input.revision), blueprint: this.revision(Number(input.revision)) };
  }

  revision(rev: number): Blueprint {
    const row = this.home.db.all("SELECT body FROM blueprints WHERE rev = ?", rev)[0];
    if (!row) return fail("not_found", `There is no revision ${rev} of the blueprint`);
    return JSON.parse(String(row.body)) as Blueprint;
  }
}
