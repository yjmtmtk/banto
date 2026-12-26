import { validate } from "./blueprint.ts";
import type { Tx, WriteOptions } from "./change.ts";
import type { Arrival } from "./arrival.ts";
import type { Copy } from "./copy.ts";
import type { Expiry } from "./expiry.ts";
import { type Change, diff, loosensProof } from "./diff.ts";
import { ObantoError, fail } from "./errors.ts";
import { namesSaid, table } from "./expr.ts";
import { type Problem, record as checkRecord } from "./fields.ts";
import type { Jobs } from "./jobs.ts";
import { alike, mergePatch } from "./json.ts";
import type { Links } from "./links.ts";
import type { Locks } from "./locks.ts";
import type { Phones } from "./phones.ts";
import type { Post } from "./post.ts";
import { askNotes, holdsBack, silentTells, spelledOut, type Uses, usesOf } from "./reach.ts";
import { blindTo, cannotCreate, grantOf, readable, showTo, writtenOut } from "./rights.ts";
import { createCollections } from "./schema.ts";
import { renameSearch } from "./search.ts";
import type { Shelf } from "./shelf.ts";
import type { Db } from "./sql.ts";
import type { Cold } from "./cold.ts";
import type { Stacks } from "./stacks.ts";
import { type Actor, type Blueprint, type Data, isComputed, isFound, isSystemField } from "./types.ts";

/** How many records of a collection a new blueprint is held against. */
const SURVEY_MAX = 5000;

/** What this needs of the workspace. */
export interface Basis {
  readonly db: Db;
  readonly blueprint: Blueprint;
  readonly rev: number;
  readonly zone: string;
  readonly base: string;
  readonly shelf: Shelf;
  readonly jobs: Jobs;
  readonly links: Links;
  readonly locks: Locks;
  readonly stacks: Stacks;
  readonly cold: Cold;
  readonly expiry: Expiry;
  readonly post: Post;
  readonly phones: Phones;
  readonly copy: Copy;
  readonly arrival: Arrival;
  member(id: string): Actor | null;
  /** Every role that somebody has or will have. */
  rolesGiven(): Set<string>;
  /** The people a role or the id of a member stands for, as this blueprint has it. */
  peopleNamed(bp: Blueprint, name: string): { id: string; phone: boolean }[];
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
    const told = [...new Set(Object.values(bp.actions ?? {}).flatMap((a) => a.steps.flatMap((s) => namesSaid(s.tell))))];
    const silent = told.flatMap((to) => {
      const people = this.home.peopleNamed(bp, to);
      return !people.length ? [`tell names "${to}", but no person has this id or role`] : people.filter((p) => !p.phone).slice(0, 20).map((p) => this.home.phones.noPhone(p.id));
    });
    const lost = Object.entries({ ...bp.collections, ...bp.actions }).flatMap(([name, { approver }]) =>
      namesSaid(approver).filter((who) => !this.home.peopleNamed(bp, who).length).map((who) => `The approver of ${name} is "${who}", but no person has this id or role, so only the owner can approve`));
    const idle = Object.keys(bp.plugins ?? {}).map((name) => `Obanto has no plugins any more, so plugins.${name} does nothing. Take it out: { "patch": { "plugins": { "${name}": null } } }`);
    idle.push(...Object.entries(bp.roles ?? {}).filter(([, role]) => role.shortcuts !== undefined).map(([name]) => `Obanto has no shortcuts any more, so roles.${name}.shortcuts does nothing. Take it out: { "patch": { "roles": { "${name}": { "shortcuts": null } } } }`));
    return [...askNotes(bp), ...idle, ...unset, ...lost, ...silentTells(bp), ...new Set(silent)];
  }

  /** The blueprint that is sent: all of it, a patch, or an earlier revision. As it will be stored, with what the roles read written out. */
  next = (input: Data): Blueprint => this.sent(input).next;

  private sent(input: Data): { next: Blueprint; notes: string[] } {
    const { bp, notes } = input.revision === undefined ? spelledOut(this.written(input)) : { bp: validate(this.revision(Number(input.revision)), this.revision(Number(input.revision))), notes: [] };
    const next = input.show ? structuredClone(bp) : bp;
    for (const [path, roles] of Object.entries((input.show ?? {}) as Record<string, unknown>)) {
      const [collection = "", field = ""] = path.split(".");
      const def = Object.hasOwn(next.collections, collection) ? next.collections[collection]! : null;
      if (!def || !Object.hasOwn(def.fields, field)) return fail("invalid", `show: there is no field "${path}"`, 'Write a field and the roles that are to see it, like {"orders.note": ["staff"]}.');
      for (const name of Array.isArray(roles) ? roles.map(String) : [String(roles)]) {
        if (["owner", "banto"].includes(name)) continue;
        const role = Object.hasOwn(next.roles ?? {}, name) ? next.roles![name]! : fail("invalid", `show: there is no role "${name}"`, `The roles are: ${Object.keys(next.roles ?? {}).join(", ")}`);
        if (!showTo(role, collection, def, field)) return fail("invalid", `show: the role "${name}" does not read ${collection}`, `Give it can.${collection} first.`);
      }
    }
    return { next, notes };
  }

  private written(input: Data): Blueprint {
    // rename and show say enough by themselves.
    const patch = input.patch ?? (!input.blueprint && (input.rename || input.show) ? {} : undefined);
    if (!input.blueprint === !patch) return fail("invalid", "Send either blueprint (all of it) or patch (what changes)");
    if (this.home.rev && typeof input.blueprint === "object" && !("name" in input.blueprint!))
      return fail("invalid", "blueprint is all of it, and this has no name, so it looks like a part", "Send what changes in patch. On the command line: --patch @file.json");
    const rename = (input.rename as Record<string, string> | undefined) ?? {};
    const base = this.renamed(this.home.blueprint, rename);
    return validate(this.withoutGone((input.blueprint ?? mergePatch(base, patch)) as Blueprint, rename), this.home.blueprint);
  }

  /** What was removed goes out of what the roles read, too. What was never there is a mistake, and stays for validate() to name. */
  private withoutGone(bp: Blueprint, rename: Record<string, string> = {}): Blueprint {
    const old = this.home.blueprint.collections;
    return listsIn(bp, (collection, name) => {
      const fields = bp.collections?.[collection]?.fields;
      if (!fields || Object.hasOwn(fields, name) || !Object.hasOwn(old[collection]?.fields ?? {}, name)) return name;
      const to = rename[`${collection}.${name}`];
      return to && Object.hasOwn(fields, to) ? to : null;
    });
  }

  /** Renames fields in the current blueprint first, so that patch can use the new names. */
  renamed(bp: Blueprint, rename: Record<string, string>): Blueprint {
    const out = structuredClone(bp);
    for (const [from, to] of Object.entries(rename)) {
      const [collection, field] = from.split(".") as [string, string];
      const fields = out.collections[collection]?.fields;
      if (!fields?.[field] || !/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(to) || fields[to])
        return fail("invalid", `Cannot rename "${from}" to "${to}"`, 'Write a field that exists and a name that does not, like {"customers.tel": "phone"}.');
      out.collections[collection]!.fields = Object.fromEntries(
        Object.entries(fields).map(([n, f]) => [n === field ? to : n, f]));
    }
    const now = (collection: string, name: string) => rename[`${collection}.${name}`] ?? name;
    return listsIn(plainIn(out, now), now);
  }

  /** Whether a field of this name was in the blueprint before, and this role did not see it. Records and the journal can still hold what was in it. */
  private wasHidden = (collection: string, field: string, role: string) => {
    const row = this.home.db.all("SELECT body FROM blueprints WHERE json_type(body, ?) IS NOT NULL ORDER BY rev DESC LIMIT 1", `$.collections."${collection}".fields."${field}"`)[0];
    const then = row && writtenOut(JSON.parse(String(row.body)) as Blueprint);
    return !!then && !(then.roles?.[role] && readable(then.roles[role], collection, field));
  };

  /** What this would change, one line for each. */
  changesTo(next: Blueprint, rename: Record<string, string>): Change[] {
    return [
      ...Object.entries(rename).map(([from, to]): Change => ({ path: `collections.${from.replace(".", ".fields.")} → ${to}`, kind: "change", careful: holdsBack(this.home.blueprint, from) })),
      ...diff(this.before(next, rename), next, this.home.rolesGiven(), this.wasHidden),
    ];
  }

  /** The blueprint of now as next is compared with it: with the names next has, and without what it removes in what the roles read. */
  private before(next: Blueprint, rename: Record<string, string>): Blueprint {
    return listsIn(this.renamed(this.home.blueprint, rename), (collection, name) => {
      const fields = next.collections[collection]?.fields;
      return !fields || Object.hasOwn(fields, name) || isSystemField(name) ? name : null;
    });
  }

  /** Who does not see what is new, for whoever has to decide it. true written again shows it, which is worth a word too. */
  private newFields(changes: Change[], old: Blueprint, next: Blueprint, input: Data): Data {
    const added = changes.flatMap(({ kind, path }) => {
      const [, collection, field] = /^collections\.(\w+)\.fields\.(\w+)$/.exec(path) ?? [];
      return kind === "add" && field ? [{ collection: collection!, field }] : [];
    });
    const known = (names: string[]) => names.filter((name) => Object.hasOwn(old.roles ?? {}, name));
    const hidden = added.map(({ collection, field }) => [`${collection}.${field}`, known(blindTo(next, collection, field))] as const).filter(([, roles]) => roles.length);
    const sent = input.blueprint as Blueprint | undefined;
    const seen = !sent ? [] : added.flatMap(({ collection, field }) => {
      const who = known(Object.keys(next.roles ?? {})).filter((name) => grantOf(old.roles![name], collection, "read") && grantOf(sent.roles?.[name], collection, "read")?.fields === undefined
        && !(input.show as Record<string, string[]> | undefined)?.[`${collection}.${field}`]?.includes(name) && grantOf(next.roles![name], collection, "read")?.fields?.includes(field));
      return who.length ? [`${who.join(", ")} will see the new field ${collection}.${field}, because the blueprint you sent says true there. To keep it from them, list there the fields they may see.`] : [];
    });
    // A slip here would be seen by everybody, and nobody was asked.
    const open = added.filter(({ collection, field }) => old.roles?.public && grantOf(next.roles?.public, collection, "read") && readable(next.roles!.public!, collection, field)).map((a) => `${a.collection}.${a.field}`);
    if (open.length) seen.push(`Everybody, without a key, can read ${open.join(", ")} from now on.`);
    return {
      ...(hidden.length ? { notShown: Object.fromEntries(hidden), aboutNotShown: "These roles work with the collection and do not see the new field. If they should, send show with the same content." } : {}),
      ...(seen.length ? { notes: seen } : {}),
    };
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
          if (!(e instanceof ObantoError)) throw e;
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
    let uses: Uses | undefined;
    /** Where a confirmation goes by the field, being empty means that a person is asked. */
    const asked = (collection: string, field: string) => {
      const at = [...new Set((uses ??= usesOf(next)).fields.filter((u) => u.collection === collection && u.field === field && /(^|\.)ask(\.\w+)?$/.test(u.at)).map((u) => u.at))];
      return at.length ? ` ${at.join(" and ")} ${at.length > 1 ? "go" : "goes"} by it, and a condition that comes out empty asks a person, so until then these records may ask every time.` : "";
    };
    return [...open, ...changes.flatMap(({ kind, path }) => {
      const [, collection, field] = /^collections\.(\w+)\.fields\.(\w+)$/.exec(path) ?? [];
      if (kind !== "add" || !field || next.collections[collection!]!.fields[field]!.default === undefined || !this.home.blueprint.collections[collection!]) return [];
      const { locked } = next.collections[collection!]!.fields[field]!;
      // A field that was there before and was taken out still has what it held.
      const count = Number(this.home.db.all(`SELECT count(*) n FROM ${table(collection!)} WHERE deleted_at IS NULL AND data->>'$.${field}' IS NULL`)[0]!.n);
      return count ? [`The default of ${collection}.${field} is only for new records. ${count} that exist are empty there. If they should have a value, ${locked ? "an action has to set it, because the field is locked" : "fill them with update"}.${asked(collection!, field)}`] : [];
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

  /** Whether anything was ever written, or a device registered. A copy has what others wrote. */
  used = () => this.home.copy.about !== null || this.home.db.all("SELECT 1 FROM journal WHERE collection IS NOT NULL LIMIT 1").length > 0 || this.home.stacks.any() || this.home.db.all("SELECT 1 FROM passkeys LIMIT 1").length > 0;

  apply(actor: Actor, input: Data, options: WriteOptions) {
    if (!this.home.runsWorkspace(actor)) fail("forbidden", "You may not change the blueprint");
    return this.home.write(actor, "apply", input, options, (tx) => {
      const base = input.baseRevision;
      if (base !== undefined && base !== this.home.rev)
        fail("conflict", `The blueprint is already at revision ${this.home.rev}`, "Read it again with blueprint.");
      const done = this.install(tx, input);
      // Said now, while it can still be put right, and not only once a person has agreed.
      if (done.notes) tx.more = { notes: done.notes };
      return done;
    });
  }

  install(tx: Tx, input: Data): Data {
    const { next, notes: left } = this.sent(input);
    const rename = (input.rename as Record<string, string> | undefined) ?? {};
    const changes = this.changesTo(next, rename);
    const { notes: seen = [], ...shown } = this.newFields(changes, this.home.blueprint, next, input) as { notes?: string[] };
    const stuck = new Set(this.home.rev ? cannotCreate(this.home.blueprint) : []);
    const notes = [...seen, ...left, ...cannotCreate(next).filter((n) => !stuck.has(n)), ...this.unfilled(changes, next), ...this.notesOn(next)];
    if (!changes.length) return { revision: this.home.rev, changes, misfits: [], ...shown, ...(notes.length ? { notes } : {}) };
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
      renameSearch(this.home.db, this.home.blueprint.collections[collection], collection);
      for (const col of ["before", "after"])
        this.home.db.all(`UPDATE journal SET ${col} = ${move(col)} WHERE collection = ? AND ${has(col)}`, collection);
      this.home.stacks.rename(collection, field, to);
      this.home.cold.rename(collection, field, to);
      this.home.db.all("UPDATE links SET field = ? WHERE collection = ? AND field = ?", to, collection, field);
      this.home.db.all("UPDATE OR IGNORE links SET field = ? WHERE collection = ? AND field = ?", `~${to}`, collection, `~${field}`);
    }
    const rev = this.home.rev + 1;
    const body = JSON.stringify(next);
    if (Buffer.byteLength(body) > 1_500_000) fail("too_large", "The blueprint can be at most 1.5 MB, pages included", "Upload pictures and large parts as files and use them as /files/<id>.");
    // Whoever begins here themselves does not wait for a move that broke off.
    this.home.arrival.drop();
    this.home.db.all("INSERT INTO blueprints(rev,at,by,reason,body) VALUES(?,?,?,?,?)", rev, tx.now.toISOString(), tx.actor.id, tx.reason, body);
    this.home.cold.fits(old, next);
    createCollections(this.home.db, next);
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
    if (changes.some((c) => c.path === "archive")) this.home.stacks.replan(), this.home.cold.replan();
    this.home.expiry.replan(old);
    // Nobody is asked again when it happens, so whoever agrees has to see now what the rules would take.
    const erases = this.home.expiry.survey(Object.keys(next.collections).filter((c) => changes.some(({ path, careful }) => path.startsWith(`collections.${c}.erase`) || path === `collections.${c}` || (careful && path.startsWith("collections.")))));
    for (const name of Object.keys(old.collections)) if (old.collections[name]!.erase && !next.collections[name]) notes.push(`The records of ${name} stay in the database without being seen, and nothing erases them any more. If they should go for good, bring the collection back and purge them first.`);
    const misfits = this.misfits(tx, old);
    tx.notes.push({ blueprint: rev, changes, ...(erases.length ? { erases } : {}), ...(links.length ? { links } : {}), ...(closed.length ? { closed } : {}), ...(misfits.length ? { misfits } : {}) });
    return { revision: rev, changes, ...(erases.length ? { erases } : {}), ...(links.length ? { links } : {}), ...(closed.length ? { closed } : {}), misfits, ...shown, ...(notes.length ? { notes } : {}) };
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
    return writtenOut(JSON.parse(String(row.body)) as Blueprint);
  }
}

/** Goes through the fields that the roles of a blueprint list, and puts another name or nothing in their place. It may not have been checked yet. */
function listsIn(bp: Blueprint, name: (collection: string, field: string) => string | null): Blueprint {
  const each = <T>(value: T, fn: (key: string, inner: any) => unknown): T =>
    value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fn(k, v)])) as T : value;
  if (!bp || typeof bp !== "object" || !bp.roles) return bp;
  return { ...bp, roles: each(bp.roles, (_, role) => role && typeof role === "object" && role.can ? { ...role, can: each(role.can, (collection, can) => each(can, (_, p) =>
    p && typeof p === "object" && Array.isArray(p.fields) ? { ...p, fields: p.fields.flatMap((f: unknown) => (typeof f === "string" ? name(collection, f) ?? [] : [f])) } : p)) } : role) };
}

/** The blueprint with other names of fields, wherever a field stands by its name alone. What stands in an expression, whoever renames writes anew. */
function plainIn(bp: Blueprint, name: (collection: string, field: string) => string): Blueprint {
  const order = (c: string, sort: string) => sort.split(",").map((k) => k.replace(/^(\s*-?)([^\s]+)/, (_, minus: string, f: string) => minus + name(c, f))).join(",");
  const sorted = <T extends { sort?: string }>(c: string | undefined, one: T): T => (c && one.sort !== undefined ? { ...one, sort: order(c, one.sort) } : one);
  const all = (c: string, list: string[]) => list.map((f) => order(c, f));
  const some = <T extends object>(c: string, one: T, keys: (keyof T)[]): T => ({ ...one, ...Object.fromEntries(keys.filter((k) => typeof one[k] === "string").map((k) => [k, name(c, one[k] as string)])) });
  const collections = Object.fromEntries(Object.entries(bp.collections).map(([c, def]) => [c, {
    ...sorted(c, some(c, def, ["title"])),
    fields: Object.fromEntries(Object.entries(def.fields).map(([f, field]) => [f, field.type === "rollup" ? some(field.from, field, ["via", "field"]) : field.type === "ref" ? sorted(field.to, field) : field])),
    ...(def.erase?.fields ? { erase: { ...def.erase, fields: all(c, def.erase.fields), ...(def.erase.instead ? { instead: Object.fromEntries(Object.entries(def.erase.instead).map(([f, v]) => [name(c, f), v])) } : {}) } } : {}),
    ...(def.similar ? { similar: all(c, def.similar) } : {}),
    ...(def.index ? { index: def.index.map((one) => all(c, one)) } : {}),
    ...(def.unique ? { unique: def.unique.map((u) => (Array.isArray(u) ? all(c, u) : { ...u, fields: all(c, u.fields) })) } : {}),
    ...(def.noOverlap ? { noOverlap: def.noOverlap.map((o) => ({ ...some(c, o, ["from", "to", "amount"]), ...(o.by ? { by: all(c, o.by) } : {}), ...(o.closed ? { closed: some(o.closed.in, o.closed, ["from", "to"]) } : {}) })) } : {}),
    ...(def.lock ? { lock: {
      ...def.lock, ...(def.lock.except ? { except: all(c, def.lock.except) } : {}),
      ...(def.lock.with ? { with: def.lock.with.map((w) => { const [from = "", via = ""] = w.split("."); return `${from}.${name(from, via)}`; }) } : {}),
    } } : {}),
  }]));
  const actions = bp.actions && Object.fromEntries(Object.entries(bp.actions).map(([a, action]) => [a, {
    ...action, steps: action.steps.map((s) => {
      const to = s.create ?? s.update ?? action.on;
      return {
        ...sorted(s.find, s),
        ...(s.set && to && bp.collections[to] ? { set: Object.fromEntries(Object.entries(s.set).map(([f, v]) => [name(to, f), v])) } : {}),
        ...(s.each && typeof s.each === "object" ? { each: sorted(s.each.from, s.each) } : {}), ...(s.list ? { list: sorted(s.list.from, s.list) } : {}),
      };
    }),
  }]));
  return { ...bp, collections, ...(actions ? { actions } : {}) } as Blueprint;
}
