import { BantoError, fail, failTo } from "./errors.ts";
import type { Var } from "./expr.ts";
import { newId } from "./ids.ts";
import { active, type AnyPlugin, type Reach } from "./plugin.ts";
import type { Db, SqlRow } from "./sql.ts";
import { localDate } from "./time.ts";
import type { Actor, Blueprint, Data, Field, Grant, Role, Verb } from "./types.ts";

/** What this needs of the workspace. */
export interface Desk {
  readonly db: Db;
  readonly blueprint: Blueprint;
  readonly plugins: readonly AnyPlugin[];
  readonly zone: string;
  time(): Date;
  member(id: string): Actor | null;
  role(actor: Actor): Role | null;
  /** The id of the person someone works for: their own, and for the AI of the workspace itself the owner. */
  personOf(actor: Actor): string;
  runsWorkspace(actor: Actor): boolean;
  grant(actor: Actor, collection: string, verb: Verb): Grant | null;
  runGrant(actor: Actor, action: string): Grant | null;
  /** Names of the fields they can read. */
  readable(actor: Actor, collection: string): Set<string>;
  /** What the records are called that these ones point to, as far as this reader may know. */
  namesIn(changes: Data[], reader: Actor): Record<string, string>;
  find(actor: Actor, input: Data, vars: Record<string, Var>): { records: Data[]; next: unknown };
  summarize(actor: Actor, input: Data, vars: Record<string, Var>): { rows: Data[] };
  /** Checks what someone typed against the types of the fields. */
  valid(actor: Actor, fields: Record<string, Field>, input: Data): Data;
  /** The versions of one that somebody still has to agree to. */
  awaited(id: string): number[];
}

/** One question a card asks. The page can only choose the values of input, never the question. */
export interface Question {
  collection: string;
  where?: string;
  /** The name of an input that holds words to search for. */
  search?: string;
  sort?: string;
  limit?: number;
  fields?: string[];
  expand?: string[];
  group?: string | string[];
  measures?: Record<string, string>;
  /** References and members that come as { id, name } instead of an id. */
  names?: string[];
  /** Not read when the card opens, only once its page asks with banto.load. */
  later?: boolean;
  /** Markdown fields come as HTML. */
  html?: boolean;
  input?: Record<string, Field>;
}
/** What an AI made: a page, what it reads and what it may do. */
export interface Card {
  title: string;
  html: string;
  data: Record<string, Question>;
  does: string[];
  wide?: boolean;
  /** A plugin made it, and it shows pictures of the servers in reaches(), or reads from there. Whatever an AI wrote never has this. */
  pictures?: boolean;
  /** Written instead of html, data and does: what a plugin makes the card from when somebody opens it. */
  view?: unknown;
}
/** What is on record about one, besides the card. roles is set when it is shared, owner when it is somebody's own. */
interface Shortcut {
  id: string;
  title: string;
  version: number;
  at: string;
  by: string;
  owner: string | null;
  roles: string[] | null;
  /** For a shared one, which of somebody's own it was made from, and which version. For one's own, the shared one it goes to. */
  source: string | null;
  sourceVersion: number | null;
  /** One that was only made to look at: it is not on the dashboard, opens by its link, and is gone after this. */
  until: string | null;
}
/** What a person sees before a shortcut is shared. It is also what is done once they agree. */
export interface Offer {
  id: string;
  title: string;
  source: string;
  version: number;
  for: string[];
  forNames: string[];
  /** Who has the one it takes the place of. Taking it from them is as much a decision as giving it. */
  had: string[];
  losesNames: string[];
  reads: string[];
  does: { op: string; what: string }[];
  again: boolean;
}

const HTML_MAX = 100_000;
const DATA_MAX = 12;
const DOES_MAX = 20;
const ROWS_MAX = 200;
const OWN_MAX = 60;
const VERSIONS = 20;
const TITLE_MAX = 60;
/** How long one that was only made to look at stays, and how many of them one person has. */
const SHOWN_DAYS = 7;
const SHOWN_MAX = 100;
const VIEW_MAX = 20_000;
const WRITES = ["create", "update", "delete"] as const;
/** Before the name of a role, among the subjects of a request. */
const FOR = "shortcut:";
const KEYS: Record<string, (v: unknown) => boolean> = (() => {
  const text = (v: unknown) => typeof v === "string";
  const texts = (v: unknown) => Array.isArray(v) && v.every(text);
  const map = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v);
  return {
    collection: text, where: text, search: text, sort: text, limit: (v: unknown) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= ROWS_MAX,
    fields: texts, expand: texts, names: texts, group: (v: unknown) => text(v) || texts(v), later: (v: unknown) => typeof v === "boolean", html: (v: unknown) => typeof v === "boolean", measures: (v: unknown) => map(v) && Object.values(v as Data).every(text), input: map,
  };
})();

const rowOf = (r: SqlRow): Shortcut => ({
  id: String(r.id), title: String(r.title), version: Number(r.version), at: String(r.at), by: String(r.by),
  owner: r.owner as string | null, roles: r.roles ? (JSON.parse(String(r.roles)) as string[]) : null,
  source: r.source as string | null, sourceVersion: r.source_version as number | null, until: (r.until as string | null) ?? null,
});

/**
 * Pages an AI made that people use without an AI: somebody's own, and those shared with a role.
 *
 * Banto holds no screen of its own here. It keeps what the AIs made, says what each may read and do, and does that with the rights of
 * whoever opens it. A page names its questions and writes beforehand. So a person who agrees to share one sees all it can do,
 * and Banto can tell which ones a change to the blueprint breaks.
 */
export class Shortcuts {
  private readonly on: Desk;
  constructor(on: Desk) {
    this.on = on;
  }

  private rows = (where: string, ...params: (string | number)[]) => this.on.db.all(`SELECT * FROM shortcuts WHERE gone = 0 AND ${where}`, ...params).map(rowOf).filter((s) => !s.until || s.until > this.on.time().toISOString());
  private one = (id: string) => this.rows("id = ?", id)[0];
  private keeps = (actor: Actor) => actor.role === "owner" || actor.role === "banto";

  /** What this person has: their own, and those shared with their role. The owner's AI sees the owner's. */
  of(actor: Actor): Shortcut[] {
    const role = actor.role === "banto" ? "owner" : actor.role;
    const shared = this.rows("owner IS NULL ORDER BY title, id").filter((s) => s.roles!.includes(role));
    // While their own is the same as the shared one made from it, one is enough.
    const own = this.rows("owner = ? AND until IS NULL ORDER BY title, id", this.on.personOf(actor)).filter((s) => !shared.some((x) => x.source === s.id && x.sourceVersion === s.version));
    return [...shared, ...own];
  }

  /** Somebody else's own is nobody's business, so it is not there. */
  private reached(actor: Actor, id: unknown): Shortcut {
    const found = this.one(String(id));
    if (found && (found.owner === this.on.personOf(actor) || (!found.owner && (this.keeps(actor) || found.roles!.includes(actor.role) || this.mayPlace(actor, found.roles!))))) return found;
    return fail("not_found", `There is no shortcut "${String(id)}"`, "shortcuts lists the ones you can use.");
  }

  /**
   * One this person can use on their dashboard, or a view whose link they have. A link to a view may be passed on: nobody can guess it, a plugin made
   * its page, and whoever opens it reads with their own rights. A page an AI wrote is only for those it was given to.
   */
  open(actor: Actor, id: string): { shortcut: Shortcut; card: Card } {
    const shortcut = this.one(id);
    const card = shortcut && this.card(shortcut.id, shortcut.version);
    if (!card || (card.view === undefined && !this.of(actor).some((s) => s.id === id))) return failTo("cardGone", "not_found", "This shortcut is no longer there");
    return { shortcut, card };
  }

  /** The card as this person gets it: what a plugin makes of a view, for them. */
  drawn(actor: Actor, card: Card): Card {
    if (card.view === undefined) return card;
    const { plugin, config } = this.drawer() ?? fail("refused", "No plugin that draws views is in use here", this.canDraw());
    const { blueprint, zone } = this.on;
    const made = plugin.cards!.draw({
      config, blueprint, zone, today: localDate(this.on.time(), zone),
      readable: (collection) => (Object.hasOwn(blueprint.collections, collection) ? this.on.readable(actor, collection) : new Set()),
    }, card.view);
    return { ...card, ...made, does: [], wide: card.wide ?? made.wide ?? false };
  }
  /** What a card of a plugin may reach beyond what every card may. */
  reaches(): Reach {
    const { plugin, config } = this.drawer() ?? {};
    return plugin?.cards!.reaches?.(config) ?? { pictures: [], reads: [] };
  }
  private drawer = () => active(this.on.plugins, this.on.blueprint).find(({ plugin }) => plugin.cards);
  private canDraw = () => {
    const names = this.on.plugins.filter((p) => p.cards).map((p) => p.name);
    return names.length ? `The owner's AI adds one with apply: { "patch": { "plugins": { "${names[0]}": {} } } }. Without it, write html and data.` : "Write html and data instead.";
  };

  card(id: string, version: number): Card {
    const row = this.on.db.all("SELECT body FROM shortcut_versions WHERE id = ? AND version = ?", id, version)[0];
    return row ? (JSON.parse(String(row.body)) as Card) : fail("not_found", `There is no version ${version} of "${id}"`);
  }

  list(actor: Actor, input: Data): Data {
    if (input.id === undefined && input.as !== undefined) {
      const other = this.other(actor, String(input.as));
      const theirs = this.of(other);
      const own = theirs.filter((s) => s.owner).length;
      // What somebody made for themselves only they see.
      return { shortcuts: theirs.filter((s) => !s.owner).map((s) => ({ ...this.brief(s), ...this.trouble(s, other) })), ...(own ? { theirOwn: own } : {}), seenAs: { id: other.id, role: other.role } };
    }
    if (input.id === undefined) {
      const mine = new Set(this.of(actor).map((s) => s.id));
      const all = this.rows("owner = ?1 OR owner IS NULL ORDER BY title, id", this.on.personOf(actor)).filter((s) => s.owner || mine.has(s.id) || this.keeps(actor) || this.mayPlace(actor, s.roles!));
      return { shortcuts: all.map((s) => ({ ...this.brief(s), ...this.trouble(s, actor) })) };
    }
    const found = this.reached(actor, input.id);
    const version = Number(input.version ?? found.version);
    return {
      shortcut: { ...this.brief(found), version, ...shownCard(this.card(found.id, version)), ...this.trouble(found, actor) },
      ...(input.as === undefined ? {} : { seen: this.seenBy(actor, String(input.as), this.card(found.id, version)) }),
      versions: this.on.db.all("SELECT version, at, by FROM shortcut_versions WHERE id = ? ORDER BY version DESC", found.id).map((r) => ({ version: r.version, at: r.at, by: r.by })),
    };
  }

  private other(actor: Actor, id: string): Actor {
    if (!this.keeps(actor)) return fail("forbidden", "Only the owner and banto can look as someone else");
    return this.on.member(id) ?? fail("not_found", `There is no member "${id}"`, "members lists them.");
  }

  /** What a card shows somebody else, for whoever may read everything anyway. */
  private seenBy(actor: Actor, id: string, card: Card): Data {
    const other = this.other(actor, id);
    const broken = this.wrongWith(card, [other]);
    const { data, more } = broken.length && card.view !== undefined ? { data: {}, more: [] } : this.answers(other, this.drawn(other, card));
    return { as: other.id, role: other.role, data, more, ...(broken.length ? { broken } : {}) };
  }

  private brief = (s: Shortcut): Data => ({ id: s.id, title: s.title, ...(s.roles ? { for: s.roles } : { own: true }), ...(s.until ? { until: s.until } : {}), version: s.version, updatedAt: s.at, by: s.by });
  private trouble(s: Shortcut, actor: Actor): Data {
    const wrong = this.wrongWith(this.card(s.id, s.version), s.roles ? s.roles.map(asRole) : [actor]);
    return wrong.length ? { broken: wrong } : {};
  }

  /** Makes or changes one's own. One that is shared is left as it is, and a copy of one's own is changed. */
  save(actor: Actor, input: Data): Data {
    const person = this.on.personOf(actor);
    const from = input.id === undefined ? null : this.reached(actor, input.id);
    const own = from && !from.owner ? this.rows("owner = ? AND source = ?", person, from.id)[0] ?? null : from;
    const base = from ? this.card(from.id, Number(input.version ?? from.version)) : null;
    const card = this.shaped(this.edited(base, input));
    const wrong = this.wrongWith(card, [actor]);
    if (wrong.length) return fail("invalid", `The shortcut does not work yet: ${wrong.join(" / ")}`, "Nothing was saved.");
    if ((!own || own.until) && this.rows("owner = ? AND until IS NULL", person).length >= OWN_MAX) return fail("refused", `One person can have at most ${OWN_MAX} shortcuts`, "Remove one with remove_shortcut first.");
    const id = own?.id ?? newId("sc", this.on.time().getTime());
    const version = this.keep(actor, id, card, { owner: person, roles: null, source: from && !from.owner ? from.id : (own?.source ?? null), sourceVersion: null });
    const notes = remarks(card);
    return { shortcut: { id, title: card.title, version, own: true, ...(from && !from.owner ? { changes: from.id } : {}) }, ...(notes.length ? { notes } : {}), path: "/dashboard" };
  }

  /** What is sent, over what was there. A view takes the place of a page and the other way round. */
  private edited(base: Card | null, input: Data): Data {
    const sent = Object.fromEntries(["title", "html", "data", "does", "wide", "view"].filter((k) => input[k] !== undefined).map((k) => [k, input[k]]));
    const { title, wide, view, ...page } = base ?? ({} as Partial<Card>);
    const viewed = sent.view !== undefined || (view !== undefined && !["html", "data", "does"].some((k) => k in sent));
    const kept = viewed ? { title, wide, view } : { title, wide, ...(view === undefined ? page : {}) };
    return { ...Object.fromEntries(Object.entries(kept).filter(([, v]) => v !== undefined)), ...sent };
  }

  /** Makes a view to look at now, or changes one. It is not on the dashboard. save_shortcut with its id keeps it. */
  show(actor: Actor, input: Data): Data {
    const person = this.on.personOf(actor);
    const now = this.on.time();
    const before = input.id === undefined ? null : this.one(String(input.id));
    if (before !== null && before?.owner !== person) return fail("not_found", `There is no view "${String(input.id)}"`, "Leave id out to make a new one.");
    if (before && !before.until) return fail("refused", "This one is kept on the dashboard", "Change it with save_shortcut, or leave id out to make a new one.");
    if (!before && input.view === undefined) return fail("invalid", "view says what to show", "guide with the topic view says how to write it.");
    const card = this.shaped(this.edited(before && this.card(before.id, before.version), input));
    const wrong = this.wrongWith(card, [actor]);
    if (wrong.length) return fail("invalid", `This cannot be shown yet: ${wrong.join(" / ")}`, "Nothing was made.");
    const id = before?.id ?? newId("sc", now.getTime());
    const until = new Date(now.getTime() + SHOWN_DAYS * 86_400_000).toISOString();
    this.keep(actor, id, card, { owner: person, roles: null, source: null, sourceVersion: null, until });
    const over = this.on.db.all("SELECT id FROM shortcuts WHERE owner = ?1 AND until IS NOT NULL AND (until <= ?2 OR id NOT IN (SELECT id FROM shortcuts WHERE owner = ?1 AND until IS NOT NULL ORDER BY until DESC, id DESC LIMIT ?3))", person, now.toISOString(), SHOWN_MAX).map((r) => String(r.id));
    if (over.length) for (const [table, column] of [["shortcut_versions", "id"], ["shortcuts", "id"]]) this.on.db.all(`DELETE FROM ${table} WHERE ${column} IN (SELECT value FROM json_each(?))`, JSON.stringify(over));
    // How much it shows, so that nobody is sent to an empty page unawares.
    const { data, more } = this.answers(actor, this.drawn(actor, card));
    return {
      view: { id, title: card.title, until, rows: Object.fromEntries(Object.entries(data).map(([name, rows]) => [name, more.includes(name) ? `${rows.length}+` : rows.length])) },
      message: "Give this link to the person. It opens once their device shows it is them, and always shows the records as they are then, as far as the one who opens it may read them.",
      path: `/dashboard?card=${id}`,
    };
  }

  private keep(actor: Actor, id: string, card: Card, about: Pick<Shortcut, "owner" | "roles" | "source" | "sourceVersion"> & { until?: string }): number {
    const at = this.on.time().toISOString();
    const version = Number(this.on.db.all("SELECT max(version) AS v FROM shortcut_versions WHERE id = ?", id)[0]?.v ?? 0) + 1;
    this.on.db.all("INSERT INTO shortcut_versions(id,version,at,by,body) VALUES(?,?,?,?,?)", id, version, at, actor.id, JSON.stringify(card));
    this.on.db.all("DELETE FROM shortcut_versions WHERE id = ? AND version <= ? AND version NOT IN (SELECT value FROM json_each(?))", id, version - VERSIONS, JSON.stringify(this.on.awaited(id)));
    this.on.db.all(
      `INSERT INTO shortcuts(id,title,version,at,by,owner,roles,source,source_version,until,gone) VALUES(?,?,?,?,?,?,?,?,?,?,0)
       ON CONFLICT(id) DO UPDATE SET title=excluded.title, version=excluded.version, at=excluded.at, by=excluded.by, roles=excluded.roles, source=excluded.source, source_version=excluded.source_version, until=excluded.until, gone=0`,
      id, card.title, version, at, actor.id, about.owner, about.roles ? JSON.stringify(about.roles) : null, about.source, about.sourceVersion, about.until ?? null);
    return version;
  }

  // ---- Sharing ----

  /** Whether they may put one in front of these roles without asking. The owner says so once, in shortcuts of the role. */
  mayPlace(actor: Actor, roles: string[]): boolean {
    if (this.keeps(actor)) return true;
    const may = this.on.role(actor)?.shortcuts;
    return roles.length > 0 && !roles.includes("owner") && (may === true || (Array.isArray(may) && roles.every((r) => may.includes(r))));
  }
  subjects = (roles: string[]) => roles.map((r) => FOR + r);
  /** Whether a request is about sharing one, and then whether this person may agree. */
  decides(actor: Actor, subjects: string[]): boolean | null {
    return subjects.length && subjects.every((s) => s.startsWith(FOR)) ? this.mayPlace(actor, subjects.map((s) => s.slice(FOR.length))) : null;
  }

  /** What sharing would do. Nothing is changed yet. */
  offer(actor: Actor, input: Data): Offer {
    const own = this.reached(actor, input.id);
    const known = own.source ? this.one(own.source) : undefined;
    const roles = [...new Set((input.for as string[] | undefined) ?? known?.roles ?? own.roles ?? [])];
    const names = this.on.blueprint.roles ?? {};
    if (!roles.length) return fail("invalid", "for takes the roles that get it", `You can use: ${["owner", ...Object.keys(names).filter((r) => r !== "public")].join(", ")}`);
    for (const r of roles) if (r !== "owner" && (r === "public" || !Object.hasOwn(names, r))) return fail("invalid", `There is no role "${r}" with people who sign in`, `You can use: ${["owner", ...Object.keys(names).filter((n) => n !== "public")].join(", ")}`);
    const card = this.drawn(actor, this.card(own.id, own.version));
    const again = own.owner ? known : own;
    const had = again?.roles ?? [];
    const nameOf = (r: string) => (r === "owner" ? "owner" : (names[r]?.label ?? r));
    return {
      id: again?.id ?? newId("sc", this.on.time().getTime()), title: card.title, source: own.id, version: own.version,
      for: roles, forNames: roles.map(nameOf), had, losesNames: had.filter((r) => !roles.includes(r)).map(nameOf),
      reads: [...new Set(Object.values(card.data).map((q) => this.labelOf(q.collection)))],
      does: card.does.map((d) => { const [op, collection] = parts(d); return collection ? { op, what: this.labelOf(collection) } : { op: "run", what: this.on.blueprint.actions?.[d]?.label ?? d }; }),
      again: !!again,
    };
  }
  private labelOf = (collection: string) => this.on.blueprint.collections[collection]?.label ?? collection;

  /** Everyone it concerns: who gets it, and who has the one it replaces. */
  concerned = (offer: Offer) => [...new Set([...offer.for, ...offer.had])];

  place(actor: Actor, offer: Offer): Data {
    const now = this.one(offer.id)?.roles ?? [];
    if ([...now].sort().join() !== [...offer.had].sort().join()) return fail("conflict", "Who has this shortcut changed after this was asked");
    const own = this.one(offer.source);
    // One that was shared before may go to other roles as it is.
    const same = own && !own.owner;
    const card = own ? this.card(own.id, offer.version) : fail("conflict", "The shortcut was removed after this was asked");
    const wrong = this.wrongWith(card, offer.for.map(asRole));
    if (wrong.length) return fail("invalid", `The shortcut does not work for everyone who would get it: ${wrong.join(" / ")}`, "Nothing was shared. Change the shortcut or the role, or share it only with the roles it works for.");
    const kept = same ? { source: own.source, sourceVersion: own.sourceVersion } : { source: offer.source, sourceVersion: offer.version };
    const version = this.keep(actor, offer.id, card, { owner: null, roles: offer.for, ...kept });
    // The copy a shared one was changed in has done its work, unless its maker went on with it or would have none left.
    const maker = own?.owner ? this.on.member(own.owner) : null;
    const done = offer.again && own?.version === offer.version && maker && (offer.for.includes(maker.role) || this.mayPlace(maker, offer.for));
    if (!same) this.on.db.all("UPDATE shortcuts SET source = ?, gone = ? WHERE id = ?", offer.id, done ? 1 : 0, offer.source);
    return { shortcut: { id: offer.id, title: offer.title, for: offer.for, version } };
  }

  remove(actor: Actor, input: Data): Shortcut {
    const found = this.reached(actor, input.id);
    if (!found.owner && !this.mayPlace(actor, found.roles!)) return fail("forbidden", "This shortcut is shared, and your role may not take it away");
    this.on.db.all("UPDATE shortcuts SET gone = 1 WHERE id = ?", found.id);
    return found;
  }

  // ---- Using ----

  /** The answers to every question that needs nothing typed first. One that does not work leaves the others alone. */
  answers(actor: Actor, card: Card): { data: Record<string, Data[]>; more: string[]; problem?: BantoError } {
    const data: Record<string, Data[]> = {};
    const more: string[] = [];
    let problem: BantoError | undefined;
    for (const [name, { later }] of Object.entries(card.data)) {
      if (later) continue;
      try {
        const got = this.ask(actor, card, name, {});
        data[name] = got.rows;
        if (got.more) more.push(name);
      } catch (e) {
        if (!(e instanceof BantoError)) throw e;
        data[name] = [];
        problem ??= e;
      }
    }
    return { data, more, ...(problem ? { problem } : {}) };
  }

  ask(actor: Actor, card: Card, name: string, input: Data): { rows: Data[]; more: boolean } {
    const q = Object.hasOwn(card.data, name) ? card.data[name]! : fail("not_found", `This shortcut has no data called "${name}"`, `It has: ${Object.keys(card.data).join(", ")}`);
    return this.run(actor, q, input);
  }

  private run(actor: Actor, q: Question, given: Data, dry = false): { rows: Data[]; more: boolean } {
    const fields = Object.fromEntries(Object.entries(q.input ?? {}).map(([n, f]) => [n, { ...f, required: false } as Field]));
    const known = Object.fromEntries(Object.entries(given).filter(([, v]) => v !== null && v !== undefined && v !== ""));
    const value = this.on.valid(actor, fields, { ...Object.fromEntries(Object.entries(fields).flatMap(([n, f]) => ("default" in f && f.default !== undefined ? [[n, f.default]] : []))), ...known });
    const vars: Record<string, Var> = { input: { kind: "value", value, fields } };
    // Tried without a record, a question is still read in full.
    const where = dry ? { where: `false and (${q.where ?? "true"})` } : q.where ? { where: q.where } : {};
    const fieldsOf = this.on.blueprint.collections[q.collection]?.fields ?? {};
    const readable = q.names?.length ? this.on.readable(actor, q.collection) : null;
    for (const name of q.names ?? []) if (!readable!.has(name) || (!/^(createdBy|updatedBy)$/.test(name) && !["ref", "member"].includes(fieldsOf[name]?.type ?? ""))) return fail("invalid", `names: ${name} is no reference or member you can read`);
    if (q.group !== undefined || q.measures) {
      const { rows } = this.on.summarize(actor, { collection: q.collection, ...where, ...(q.group ? { group: q.group } : {}), ...(q.measures ? { measures: q.measures } : {}), ...(q.sort ? { sort: q.sort } : {}) }, vars);
      return { rows: this.named(actor, q, rows.slice(0, q.limit ?? ROWS_MAX)), more: rows.length > (q.limit ?? ROWS_MAX) };
    }
    const words = q.search && typeof value[q.search] === "string" ? { search: value[q.search] } : {};
    const { records, next } = this.on.find(actor, { collection: q.collection, ...where, ...words, limit: q.limit ?? 50, ...(q.sort ? { sort: q.sort } : {}), ...(q.fields ? { fields: q.fields } : {}), ...(q.expand ? { expand: q.expand } : {}), ...(q.html ? { html: true } : {}) }, vars);
    return { rows: this.named(actor, q, records), more: !!next };
  }

  /** Puts what a reference is called beside its id. An empty name is one this reader may not know, or that is gone. */
  private named(actor: Actor, q: Question, rows: Data[]): Data[] {
    if (!q.names?.length || !rows.length) return rows;
    const fields = this.on.blueprint.collections[q.collection]!.fields;
    const names = this.on.namesIn(rows.map((row) => ({ collection: q.collection, after: Object.fromEntries(q.names!.map((n) => [n, row[n] ?? null])) })), actor);
    const members = new Map<string, string>();
    // What members are called only those who run the workspace see. Others see the id, as everywhere.
    const known = (id: string) => this.on.runsWorkspace(actor) || id === this.on.personOf(actor);
    const nameOf = (field: string, id: string) => {
      if (fields[field]?.type === "ref") return names[id] ?? "";
      if (!members.has(id)) members.set(id, (known(id) && this.on.member(id)?.name) || id);
      return members.get(id)!;
    };
    const both = (field: string, value: unknown): unknown => (Array.isArray(value) ? value.map((v) => both(field, v)) : typeof value === "string" ? { id: value, name: nameOf(field, value) } : value);
    return rows.map((row) => ({ ...row, ...Object.fromEntries(q.names!.filter((n) => n in row).map((n) => [n, both(n, row[n])])) }));
  }

  /** The operation behind something a card does, with its input. */
  static write(card: Card, name: string, input: Data): { op: string; input: Data } {
    if (!card.does.includes(name)) return fail("forbidden", `This shortcut may not do "${name}"`, `It may do: ${card.does.join(", ") || "nothing"}`);
    const [op, collection] = parts(name);
    return collection ? { op, input: { ...input, collection } } : { op: name, input };
  }

  // ---- Checking ----

  private shaped(input: Data): Card {
    const { title, html, data = {}, does = [], wide = false, view } = input as Partial<Card>;
    if (typeof title !== "string" || !title.trim() || title.length > TITLE_MAX) return fail("invalid", `title is 1 to ${TITLE_MAX} characters`);
    if (view !== undefined) {
      if (html !== undefined || input.data !== undefined || does.length) return fail("invalid", "Send either view, or html with data and does", "A view only shows. For buttons and forms write html.");
      if (Buffer.byteLength(JSON.stringify(view)) > VIEW_MAX) return fail("too_large", `view can be at most ${VIEW_MAX / 1000} KB`);
      return { title: title.trim(), html: "", data: {}, does: [], ...(input.wide === undefined ? {} : { wide: wide === true }), view } as Card;
    }
    if (typeof html !== "string" || !html.trim()) return fail("invalid", "html is what the card shows", "shortcuts with guide: true says how to write one.");
    if (Buffer.byteLength(html) > HTML_MAX) return fail("too_large", `html can be at most ${HTML_MAX / 1000} KB`, "Upload pictures as files and show them with banto.file.");
    if (Object.keys(data).length > DATA_MAX || does.length > DOES_MAX) return fail("invalid", `At most ${DATA_MAX} data and ${DOES_MAX} does`);
    for (const [name, q] of Object.entries(data)) {
      if (!/^[A-Za-z]\w{0,39}$/.test(name) || name === "more") return fail("invalid", `"${name}" cannot be the name of data`, "Letters, digits and _. more is taken.");
      if (!q || typeof q !== "object" || Array.isArray(q)) return fail("invalid", `data.${name} is { "collection": "…", "where": "…" }`);
      for (const [key, v] of Object.entries(q)) {
        const right = Object.hasOwn(KEYS, key) ? KEYS[key]! : null;
        if (!right) return fail("invalid", `data.${name}.${key}: there is no such key`, `You can use: ${Object.keys(KEYS).join(", ")}`);
        if (!right(v)) return fail("invalid", key === "limit" ? `data.${name}.limit is 1 to ${ROWS_MAX}` : `data.${name}.${key} is not in the right form`);
      }
      for (const [n, f] of Object.entries(q.input ?? {}))
        if (!f || typeof f !== "object" || !["text", "number", "boolean", "date", "datetime", "select", "ref", "member"].includes(f.type)) return fail("invalid", `data.${name}.input.${n} is a field, such as { "type": "text" }`);
      if (q.search !== undefined && !Object.hasOwn(q.input ?? {}, q.search)) return fail("invalid", `data.${name}.search is the name of an input that holds the words, and there is no input ${q.search}`);
    }
    if (!does.every((d) => typeof d === "string")) return fail("invalid", 'does lists what the card may do, such as "create orders" or the name of an action');
    return { title: title.trim(), html, data, does: [...new Set(does)], wide: wide === true };
  }

  /** What would not work for these people as the blueprint is now. */
  private wrongWith(written: Card, people: Actor[]): string[] {
    const found = people.flatMap((actor) => {
      const who = actor.id ? "" : ` (${actor.role})`;
      let card: Card;
      try {
        card = this.drawn(actor, written);
      } catch (e) {
        if (!(e instanceof BantoError)) throw e;
        return [`${e.message}${e.hint ? ` (${e.hint})` : ""}${who}`];
      }
      const reads = Object.entries(card.data).flatMap(([name, q]) => {
        try {
          this.run(actor, q, {}, true);
          return [];
        } catch (e) {
          if (!(e instanceof BantoError)) throw e;
          return [`data.${name}: ${e.message}${e.hint ? ` (${e.hint})` : ""}${who}`];
        }
      });
      const does = card.does.flatMap((d) => {
        const [op, collection] = parts(d);
        const there = collection ? Object.hasOwn(this.on.blueprint.collections, collection) : Object.hasOwn(this.on.blueprint.actions ?? {}, d);
        if (!there) return [`does: there is no ${collection ? `collection ${collection}` : `action "${d}"`}`];
        return (collection ? this.on.grant(actor, collection, op as Verb) : this.on.runGrant(actor, d)) ? [] : [`does: "${d}" is not allowed${who || " to you"}`];
      });
      return [...reads, ...does];
    });
    return [...new Set(found)];
  }

  /** The shortcuts that do not work with the blueprint as it is, for whoever changes it. */
  broken(member: (id: string) => Actor | null): string[] {
    return this.rows("until IS NULL ORDER BY owner IS NOT NULL, title LIMIT 500").flatMap((s) => {
      const people = s.roles ? s.roles.map(asRole) : [member(s.owner!)].filter((m) => m !== null);
      const wrong = people.length ? this.wrongWith(this.card(s.id, s.version), people) : [];
      return wrong.length ? [`The ${s.roles ? "shared shortcut" : `own shortcut of ${s.owner}`} "${s.title}" (${s.id}) does not work with this: ${wrong.slice(0, 3).join(" / ")}`] : [];
    });
  }
}

/** What an AI gets to see of one: the view alone where there is one, since the rest is made from it. */
const shownCard = (card: Card): Data => (card.view === undefined ? { ...card } : { title: card.title, view: card.view, ...(card.wide === undefined ? {} : { wide: card.wide }) });
/** Nobody in particular with a role. */
const asRole = (role: string): Actor => ({ id: "", name: "", role, kind: "person" });
const parts = (does: string): [string, string | undefined] => {
  const [op = "", collection] = does.split(" ");
  return collection && (WRITES as readonly string[]).includes(op) ? [op, collection] : [does, undefined];
};

/** What an AI that never sees the card on a screen would like to know. */
function remarks({ html, data, does, view }: Card): string[] {
  if (view !== undefined) return [];
  const code = html.replace(/<!--[\s\S]*?-->/g, "");
  const used = (call: string) => new Set([...code.matchAll(new RegExp(`banto\\.${call}\\(\\s*(["'\`])([^"'\`]+)\\1`, "g"))].map((m) => m[2]!));
  return [
    ...(/<(script|link|img|iframe)\b[^>]*\s(src|href)\s*=\s*["']?(https?:)?\/\//i.test(code) || /@import|url\(\s*["']?https?:/i.test(code) ? ["The card cannot load anything from other sites. Put scripts, styles and pictures into html itself, or upload pictures as files."] : []),
    ...(/\b(fetch|XMLHttpRequest|WebSocket|localStorage|sessionStorage)\b/.test(code) ? ["fetch, WebSocket and localStorage do not work in a card. Use banto.load and banto.do."] : []),
    ...(/\b(alert|confirm|prompt)\(/.test(code) ? ["alert, confirm and prompt do not work in a card. Show it in the card."] : []),
    ...(/<(iframe|frame|object|embed)\b|createElement\(\s*["'`](iframe|frame|object|embed)|RTCPeerConnection/i.test(code) ? ["A card has no use for frames or RTCPeerConnection, and they are a way out for what it shows. Leave them out."] : []),
    ...[...used("load")].filter((n) => !Object.hasOwn(data, n)).map((n) => `banto.load("${n}"): there is no data called ${n}`),
    ...[...used("do")].filter((n) => !does.includes(n)).map((n) => `banto.do("${n}"): it is not in does`),
    ...(!/banto\.(show|load)\(/.test(code) && Object.keys(data).length ? ["The card never reads its data. Call banto.show((data) => …)."] : []),
  ];
}
