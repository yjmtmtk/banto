import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { leading, rolesOf, voiceOf, workOf } from "./actors.ts";
import { Arrival, type Ledge } from "./arrival.ts";
import { type Books, Imports } from "./batches.ts";
import { beforeVar, DAY_FIELDS, EMPTY, isExpression, listOf, sorted } from "./blueprint.ts";
import { add, type Entry, changesOf, differing, type Glimpse, isChange, KEEP_REQUESTS_MS, type Need, type Places, reasons, type Tx, Undone, type WriteOptions } from "./change.ts";
import { Changes } from "./changes.ts";
import { Copy, type Hull } from "./copy.ts";
import { type Basis, Design } from "./design.ts";
import { liftAsks } from "./diff.ts";
import { Drafts, type Stage } from "./drafts.ts";
import { Eraser, type Ground } from "./eraser.ts";
import { Expiry, type Ledger } from "./expiry.ts";
import { ObantoError, fail, failTo, refuse } from "./errors.ts";
import { actorVar, column, columnsOf, compile, condition, daysOf, isCondition, isLong, listed, namedField, namesTurned, needsOf, type Node, pathsOf, rowsIn, type Scope, scope, summed, SYSTEM_COLUMNS, table, computeAll, valuesOf, type Work, type Var } from "./expr.ts";
import { fieldValue, fromSql, type Lookup, type Problem, record as checkRecord } from "./fields.ts";
import { newId, newSecret, same, sha256, signed } from "./ids.ts";
import { assertShape, EXPORT_PAGE, exportColumns } from "./imports.ts";
import { JOB_BATCH, Jobs, type Works } from "./jobs.ts";
import { type Call, Events, type Scene } from "./events.ts";
import { alike, canonical, listIn } from "./json.ts";
import { Listing, type Window } from "./listing.ts";
import { Links, type Ties, writtenIn } from "./links.ts";
import { closes, Locks, type Vault } from "./locks.ts";
import { toHtml } from "./markdown.ts";
import { type Messages, voice } from "./messages.ts";
import { Overlaps, type Reader, type Subject } from "./overlap.ts";
import { type Archive, Past } from "./past.ts";
import { type House, People } from "./people.ts";
import { type Home, LINES_MAX, NOTICE_MAX, Phones } from "./phones.ts";
import { Post, type Sender } from "./post.ts";
import { beforehand, restsOnHidden, usesOf } from "./reach.ts";
import { AGENT_LIMIT, asksFree, BUILTIN_ROLES, grantOf, parseLimit, runOf, type Sight, showsWhen, sightOf, tightest, writtenOut } from "./rights.ts";
import { createCollections, createSystem, formerly, namesOf, KEYED, rowOf, stagesOf, SYSTEM_TABLES } from "./schema.ts";
import { type Counter, Requests, ROLE } from "./requests.ts";
import { type Lookout, Similar } from "./similar.ts";
import { buildSearch, indexRecord, searching, searchWaits, spell, spelled } from "./search.ts";
import { type Keeper, Shelf } from "./shelf.ts";
import { type Cellar, Stacks } from "./stacks.ts";
import { type Bound, Cold, type Page, type Store } from "./cold.ts";
import { Since, type Witness } from "./since.ts";
import { type Broke, Broken, measure, placeOf } from "./worse.ts";
import { lengthOf, openHours, timeOf } from "./spans.ts";
import { type Db, packed, PAGE_MAX, Params, recall, remember, sqlScalar, type SqlRow, type SqlValue } from "./sql.ts";
import { type Counter as Desk, Reads, shownBy, THROUGH } from "./reads.ts";
import { type Room, Team } from "./team.ts";
import { type Stead, Trial } from "./trial.ts";
import { DAY, clockChanges, isDate, localDate, localTime, normalizeDateTime } from "./time.ts";
import {
  type Action,
  type Actor,
  type Blueprint,
  type Data,
  type Field,
  type Grant,
  isComputed,
  isFound, isOpen,
  type Role,
  type Row,
  type Step,
  isSystemField,
  SYSTEM_FIELDS,
  type Trigger,
  type Unique,
  type Verb,
} from "./types.ts";
import { FORMAT, MOVED } from "./version.ts";

/** What nobody can take back once it is done, and what hands out a way in, which an AI would see in the conversation. An answer alone is not enough for these. */

type Record_ = { id: string } & Data;
class Rollback extends Error {
  readonly tx: Tx;
  constructor(tx: Tx) {
    super("rollback");
    this.tx = tx;
  }
}

/** One thing summarize computes, such as sum(price * qty). */
const MEASURE = /^\s*(count|sum|avg|min|max)\s*\(([\s\S]*)\)\s*$/;
/** How many references a title is looked for along. Each is one more question. */
const TITLE_STEPS = 3;

const PAGE = 50;

/** What a name in the blueprint stands for: a role where there is one of this name, else the id of a member. In an expression that holds for a name written there. */
const roleOrMember = (bp: Blueprint, name: string) => (Object.hasOwn(bp.roles ?? {}, name) || BUILTIN_ROLES.includes(name) ? `${ROLE}${name}` : name);

/** The members an expression gives: one, or all of a field that holds several. Text that only looks like a list is nobody's id. */
function idsIn(value: SqlValue | string[] | undefined): string[] {
  if (value == null || Array.isArray(value)) return value ?? [];
  const found = String(value).startsWith("[") ? listIn(String(value)) : value;
  return (Array.isArray(found) ? found : [found]).filter((id) => id != null).map(String);
}

/** The actions that ran in a change that waits for a person, or in the one it makes ready. */
const waitsIn = ({ readies, ...tx }: Tx) => [readies, tx].find((one) => one?.asks.length)?.subjects;

/** From this many records on that have the value looked for, a page is found sooner along the order of the list. */
const FEW = 5000;
/** How many records around a tried change show what it does to their computed fields. */
const TOTALS_MAX = 50;
/** How many closed records a change names that stay as they were. */
const STAYED_SHOWN = 20;
/** How many records with a broken rule an answer names. */
const STILL_SHOWN = 20;
/** Each more makes the query longer for every row, and anyone may ask. */
const SORT_MAX = 9;
const GROUP_MAX = 5;
const MEASURE_MAX = 20;
/** A question with no more than this is answered at any size. */
const SIMPLE: Work = { steps: 30, walks: 3 };
/** How long one question may take. The estimate was measured with 60,000 records of 180 to 18,000 characters. */
const VISITOR_S = 1;
const MEMBER_S = 10;
/** All visitors together, in a minute. Simple questions go on. */
const VISITORS_S = 15;
/** One page, with all its lists. */
const PAGE_S = 3;
/** What one file of the archive counts as, with unpacking and reading its lines. */
const FILE_S = 0.03;
/** What takes no longer is not turned away, however much visitors asked for. */
const QUICK_S = 0.002;

/** Only the owner decides these, whatever else a role may approve. */

const STEP_MAX = 1000;
const DAYS_MAX = 400;
const FREE_DAYS = 400;
/** How many rooms, people or machines one question about free time looks at. */
const FREE_CHOICES = 100;
/** How often changes can set off further changes, one after the other. */
const ROUNDS_MAX = 10;
const PUBLIC_LIMIT = "30/minute";
const TIDY_MS = 10 * 60_000;

/** What a write answers. Where records are shown, it is worked out once the change is complete. */
type Reply = Data | (() => Data);


/** The keys of an order, and the id last, so that records alike in the rest always stand the same way: the newest first when it goes down. */
const orderOf = (sort: string): { name: string; desc: boolean }[] => {
  const keys = sorted(sort).map((key) => ({ name: key.replace(/^-/, ""), desc: key.startsWith("-") }));
  return keys.some((k) => k.name === "id") ? keys : [...keys, { name: "id", desc: keys.at(-1)?.desc ?? false }];
};

/**
 * A workspace. One per database.
 *
 * Every write goes through write(). One call is one transaction: rules, journal and outgoing messages
 * are committed together or not at all. It is synchronous, so nothing can come in between.
 */
export class Workspace {
  readonly db: Db;
  /** Where the store that keeps a history is in it, as long as nothing was written since. Whoever runs the workspace sets it. See rewind.ts. */
  mark: string | null = null;
  /** Only peek() swaps it, for the time of one synchronous call. */
  private clock: () => Date;
  private loaded: { rev: number; blueprint: Blueprint } | null = null;

  constructor(db: Db, clock: () => Date = () => new Date()) {
    let depth = 0;
    this.db = {
      ...db,
      tx: (fn) => {
        depth++;
        try {
          return db.tx(fn);
        } catch (e) {
          // What was kept for a zone went back with everything else, and so did what was read of the blueprint.
          this.zones.clear();
          this.known = null;
          throw e;
        } finally {
          if (!--depth) this.mark = null;
        }
      },
    };
    this.clock = clock;
    createSystem(db);
    // Indexes differ between versions. Opening with a newer version adds the missing ones.
    if (this.rev) db.tx(() => createCollections(db, this.blueprint));
    this.upgrade();
  }

  /** How its data is laid out, see version.ts. */
  get format() {
    return Number(recall(this.db, "format") ?? 1);
  }

  /** Brings a workspace from an earlier version up to date, once. A confirmation the owner decided on must not silently stop working. */
  private upgrade() {
    const { format } = this;
    if (format > MOVED) fail("refused", "This workspace was last used with a newer version of Obanto", "Bring this copy up to date: obanto upgrade");
    if (format >= FORMAT) return;
    this.db.tx(() => {
      const at = this.clock().toISOString();
      const next = format < 2 && this.rev ? liftAsks(this.blueprint) : null;
      if (next)
        this.db.all("INSERT INTO blueprints(rev,at,by,reason,body) VALUES(?,?,?,?,?)", this.rev + 1, at, "system", "Moved confirmations from roles to actions, so that they apply to banto too", JSON.stringify(next));
      this.forget();
      if (format < 3) this.shelf.relink(at);
      remember(this.db, "format", String(FORMAT));
    });
    this.forget();
  }

  // ---- Its parts ----

  /** What the parts may ask of the workspace. Each says in an interface which of it, so that it can be read without the rest. */
  private readonly own = ((on: Workspace) => ({
    get db() { return on.db; },
    get name() { return on.blueprint.name; },
    get blueprint() { return on.blueprint; },
    get rev() { return on.rev; },
    get since() { return on.since; },
    get zone() { return on.zone; },
    get base() { return on.base; },
    get phones() { return on.phones; },
    get shelf() { return on.shelf; },
    get jobs() { return on.jobs; },
    get links() { return on.links; },
    get locks() { return on.locks; },
    get drafts() { return on.drafts; },
    get imports() { return on.imports; },
    get changes() { return on.changes; },
    get requests() { return on.requests; },
    get past() { return on.past; },
    similarTo: (tx) => on.similar.pairs(tx),
    get stacks() { return on.stacks; },
    get cold() { return on.cold; },
    get archived() { return on.archived; },
    get people() { return on.people; },
    get eraser() { return on.eraser; },
    get design() { return on.design; },
    get post() { return on.post; },
    time: () => on.clock(),
    sign: (text) => on.sign(text),
    wake: () => on.wake?.(),
    more: () => { on.busy = true; },
    forget: () => on.forget(),
    get trying() { return void on.rev, on.trying; },
    readAgain: () => void (on.known = null),
    used: () => on.design.used(),

    member: (id) => on.people.member(id),
    speaks: (member) => on.people.speaks(member),
    asNow: (who) => on.asNow(who),
    roles: (actor) => on.roles(actor),
    isOwner: (actor) => on.isOwner(actor),
    runsWorkspace: (actor) => on.runsWorkspace(actor),
    grants: (...given) => on.grants(...given),
    runGrants: (...given) => on.runGrants(...given),
    sight: (...given) => on.sight(...given),
    fitting: (...given) => on.fitting(...given),
    sees: (...given) => on.sees(...given),
    need: (...given) => on.need(...given),
    readable: (...given) => on.readable(...given),
    writable: (...given) => on.writable(...given),
    exempt: (...given) => on.requests.exempt(...given),
    mayDecide: (...given) => on.requests.mayDecide(...given),
    waitsFor: (c) => on.requests.waitsFor(c),
    countWrite: (...given) => on.countWrite(...given),

    query: (...given) => on.query(...given),
    evaluate: (...given) => on.evaluate(...given),
    holds: (...given) => on.holds(...given),
    over: (...given) => on.over(...given),
    few: (...given) => on.few(...given),
    collection: (name) => on.collection(name),
    action: (name) => on.action(name),
    select: (...given) => on.select(...given),
    visible: (actor, collection, id) => on.visible(actor, collection, id),
    quotes: (...given) => on.quotes(...given),
    raw: (...given) => on.raw(...given),
    rowsFor: (...given) => on.rowsFor(...given),
    titlesOf: (...given) => on.titlesOf(...given),
    glimpse: (actor: Actor, changes: Data[], stored?: boolean, counts?: (i: number) => boolean) => on.glimpse(actor, changes, stored, counts),
    changesIn: (...given) => on.past.changesIn(...given),
    file: (...given) => on.shelf.get(...given),

    write: (...given) => on.write(...given),
    begin: (...given) => on.begin(...given),
    bearing: (run) => on.bearing(run),
    lookup: (actor) => on.lookup(actor),
    valid: (actor, fields, input) => on.checked(fields, input, on.lookup(actor), "badInput"),
    cleaned: (...given) => on.cleaned(...given),
    createOne: (...given) => on.createOne(...given),
    put: (...given) => on.put(...given),
    make: (...given) => on.make(...given),
    repoint: (...given) => on.repoint(...given),
    putBack: (...given) => on.past.putBack(...given),
    weigh: (...given) => on.past.weigh(...given),
    apply: (...given) => on.design.apply(...given),
    enforce: (...given) => on.enforce(...given),
    store: (...given) => on.store(...given),
    target: (...given) => on.target(...given),
    after: (...given) => on.after(...given),
    judge: (tx, collection, id, data, written) => (on.judge(tx, collection, id, data), on.apartOf(tx, collection, id, data, written)),
    unless: (...given) => on.unless(...given),
    rolesGiven: () => on.people.rolesGiven(),
    peopleNamed: (bp, name) => on.peopleOf([roleOrMember(bp, name)]),
    settle: (tx) => on.settle(tx),
    commit: (tx) => on.commit(tx),
    previewOf: (tx) => on.previewOf(tx),
    peek: (...given) => on.peek(...given),
    redo: (...given) => on.redo(...given),
    net: (tx) => on.net(tx),
    assertSame: (...given) => on.requests.assertSame(...given),
    perform: (...given) => on.requests.perform(...given),
    concluded: (...given) => on.concluded(...given),
    approves: (...given) => on.requests.approves(...given),
    lastBy: (...given) => on.past.lastBy(...given),
    undoneBy: (tx) => on.past.undoneBy(tx),
    mayUndo: (actor) => on.past.mayUndo(actor),
    previewFor: (...given) => on.previewFor(...given),
    namesIn: (...given) => on.namesIn(...given),
    wordsFor: (...given) => on.wordsFor(...given),
    handed: (...given) => on.handed(...given),
    run: (...given) => on.run(...given),
    aside: (...given) => on.aside(...given),
    get events() { return on.events; },
    get reads() { return on.reads; },
    get expiry() { return on.expiry; },
    toldOf: (...given) => on.requests.toldOf(...given),
    count: (actor, collection, where) => on.summarize(actor, { collection, ...(where ? { where } : {}) }).rows[0]?.count as number,

    opName: (op) => on.opName(op),
    decidedSince: (...given) => on.requests.decidedSince(...given),
    waitingFor: (...given) => on.requests.waitingFor(...given),
    prepared: (actor) => on.drafts.those(actor),
    sharesPrepared: (...given) => on.drafts.shared(...given),
    importsSince: (...given) => on.imports.since(...given),
    leave: (role, text) => on.team.leave(role, text),
    tell: (...given) => on.team.tell(...given),
    settled: (about) => on.team.settled(about),
    settleMessage: (...given) => on.post.settle(...given),
    retryJob: (name, job) => on.jobs.retry(name, job) && (on.wake?.(), true),
    get copy() { return on.copy; },
    get trial() { return on.trial; },
    get arrival() { return on.arrival; },
  }) satisfies Reader & Witness & Home & House & Keeper & Sender & Works & Books & Room & Stage & Ground & Archive & Basis & Ties & Vault & Counter & Window & Cellar & Store & Scene & Desk & Ledger & Lookout & Hull & Stead & Ledge)(this);

  readonly changes = new Changes(this.own);
  readonly requests = new Requests(this.own);
  readonly similar = new Similar(this.own);
  readonly listing = new Listing(this.own);
  readonly links = new Links(this.own);
  readonly locks = new Locks(this.own);
  readonly people = new People(this.own);
  readonly shelf = new Shelf(this.own);
  readonly phones = new Phones(this.own);
  readonly post = new Post(this.own);
  readonly jobs = new Jobs(this.own);
  readonly imports = new Imports(this.own);
  readonly events = new Events(this.own);
  readonly team = new Team(this.own);
  readonly reads = new Reads(this.own);
  readonly drafts = new Drafts(this.own);
  readonly eraser = new Eraser(this.own);
  readonly expiry = new Expiry(this.own);
  readonly past = new Past(this.own);
  readonly stacks = new Stacks(this.own);
  readonly cold = new Cold(this.own);
  readonly since = new Since(this.own);
  readonly design = new Design(this.own);
  /** The copies made of this workspace, and what this one does if it is one. */
  readonly trial = new Trial(this.own);
  readonly copy = new Copy(this.own);
  /** What is under way into this workspace while it is still empty. */
  readonly arrival = new Arrival(this.own);
  private readonly overlaps = new Overlaps(this.own);

  // ---- Blueprint ----

  /**
   * Asked for dozens of times in one operation, so it is read once and kept until the operation gives way to the next.
   * Another process may change the blueprint in between, so it is not kept longer.
   */
  get rev(): number {
    if (this.known === null) {
      // Which collections have records in the archive is needed as often, and whether there is a trial, so they come along.
      const row = this.db.all("SELECT coalesce(max(rev),0) n, (SELECT value FROM meta WHERE key = 'trial') trial, (SELECT group_concat(DISTINCT collection) FROM cold WHERE back IS NULL) away FROM blueprints")[0]!;
      this.known = Number(row.n);
      this.trying = row.trial as string | null;
      this.away = new Set(row.away === null ? [] : String(row.away).split(","));
      queueMicrotask(() => (this.known = null));
    }
    return this.known;
  }
  private known: number | null = null;
  private away = new Set<string>();
  private trying: string | null = null;
  /** The collections with records in the archive. */
  get archived(): ReadonlySet<string> {
    return void this.rev, this.away;
  }

  private forget() {
    this.loaded = null;
    this.known = null;
  }

  get blueprint(): Blueprint {
    const rev = this.rev;
    if (this.loaded?.rev !== rev) {
      const row = this.db.all("SELECT body FROM blueprints WHERE rev = ?", rev)[0];
      this.loaded = { rev, blueprint: row ? writtenOut(JSON.parse(String(row.body)) as Blueprint) : EMPTY };
    }
    return this.loaded.blueprint;
  }

  private get zone() {
    return this.blueprint.timezone ?? "UTC";
  }

  private collection(name: unknown) {
    const all = this.blueprint.collections;
    if (typeof name !== "string" || !Object.hasOwn(all, name))
      return fail("not_found", `There is no collection "${String(name)}"`, "Call describe to see the collections you can use.");
    return all[name]!;
  }

  private action(name: unknown): Action {
    const all = this.blueprint.actions ?? {};
    if (typeof name !== "string" || !Object.hasOwn(all, name))
      return fail("not_found", `There is no action "${String(name)}"`, "Call describe to see the actions you can use.");
    return all[name]!;
  }

  // ---- Permissions ----

  /** The roles somebody has, as the blueprint has them now. Those it does not have, such as owner, are left out. */
  roles(actor: Actor): Role[] {
    const roles = this.blueprint.roles ?? {};
    return rolesOf(actor).flatMap((name) => (Object.hasOwn(roles, name) ? roles[name]! : []));
  }

  private isOwner = (actor: Actor) => actor.role === "owner" || actor.role === "system";
  private runsWorkspace = (actor: Actor) => this.isOwner(actor) || actor.role === "banto";

  /** What each of their roles lets them do with a collection. Whatever writes needs one of these that allows it as a whole. */
  grants(actor: Actor, collection: string, verb: Verb): Grant[] {
    if (this.runsWorkspace(actor)) return [{}];
    return this.roles(actor).flatMap((role) => grantOf(role, collection, verb) ?? []);
  }

  runGrants(actor: Actor, action: string): Grant[] {
    if (this.runsWorkspace(actor)) return [{}];
    return this.roles(actor).flatMap((role) => runOf(role, action) ?? []);
  }

  /** What they see of a collection, all their roles together. null when it is not there for them. */
  sight(actor: Actor, collection: string): Sight | null {
    return sightOf(this.grants(actor, collection, "read"));
  }

  /** Those whose row conditions a record meets. */
  private fitting(grants: Grant[], make: (params: Params) => Scope, record?: Subject): Grant[] {
    const wheres = grants.flatMap((g) => g.where ?? []);
    if (!wheres.length) return grants;
    const met = this.evaluate(wheres, make, record);
    let i = 0;
    return grants.filter((g) => !g.where || met[i++] === 1);
  }

  private need(actor: Actor, collection: string, verb: Verb): Grant[] {
    this.collection(collection);
    const grants = this.grants(actor, collection, verb);
    if (grants.length) return grants;
    // Someone who cannot read it is not told that it exists.
    if (!this.grants(actor, collection, "read").length)
      return fail("not_found", `There is no collection "${collection}"`, "Call describe to see the collections you can use.");
    const words = { read: "read", create: "create in", update: "update", delete: "delete from" };
    return fail("forbidden", `You may not ${words[verb]} "${collection}"`, "Call describe to see what you can do.");
  }

  /**
   * Names of the fields they can read, some of them perhaps only in some records. Whoever hands out what is in a record asks sees() or select(), which
   * know it for each.
   */
  readable(actor: Actor, collection: string): Set<string> {
    const sight = this.sight(actor, collection);
    if (!sight) return new Set();
    const all = [...Object.keys(this.collection(collection).fields), ...Object.keys(SYSTEM_FIELDS)];
    return new Set(sight.fields ? ["id", "version", ...sight.fields] : all);
  }
  /** Those they read in every record they see. */
  private everywhere(actor: Actor, collection: string): Set<string> {
    const [all, sight] = [this.readable(actor, collection), this.sight(actor, collection)];
    return sight?.shows.size ? new Set([...all].filter((f) => !showsWhen(sight, f))) : all;
  }
  /** Those they read in this record as it is now. */
  sees(actor: Actor, collection: string, id: string): Set<string> {
    return this.sight(actor, collection)?.shows.size ? new Set([...this.everywhere(actor, collection), ...Object.keys(this.visible(actor, collection, id) ?? {})]) : this.readable(actor, collection);
  }

  /**
   * Whether a refusal may quote what the blueprint says at this place, and name the collection it is about. Not to somebody who may not read all it goes by:
   * they hear the message of the rule and no more.
   */
  quotes(actor: Actor, place: string, about?: string): boolean {
    if (this.runsWorkspace(actor)) return true;
    return (!about || !!this.sight(actor, about)) && !restsOnHidden(this.usesNow(), this.blueprint, this.roles(actor), place);
  }
  private uses: { of: Blueprint; uses: ReturnType<typeof usesOf> } | null = null;
  private usesNow() {
    const bp = this.blueprint;
    if (this.uses?.of !== bp) this.uses = { of: bp, uses: usesOf(bp) };
    return this.uses.uses;
  }

  /** What somebody hears of a change that a person has yet to approve, by the actions that ran in it. null when they may see all of it. */
  private ahead(actor: Actor, ran: Set<string> | undefined) {
    return !ran || this.runsWorkspace(actor) ? null : beforehand(this.blueprint, this.usesNow(), this.roles(actor), ran);
  }

  /** The scope for expressions a caller wrote. Fields they cannot read do not work, and permissions apply to references too. */
  private userScope(actor: Actor, collection: string, alias: string, params: Params, now: Date): Scope {
    const others = new Set<string>();
    this.expected = 0;
    const s: Scope = scope({
      blueprint: this.blueprint,
      params,
      now,
      row: { collection, alias },
      vars: { actor: actorVar(actor) },
      ...(this.runsWorkspace(actor) ? {} : { reads: (c, _, how) => { if (how === "other" || c !== collection) others.add(c); }, weighs: (work) => this.limitWork(actor, collection, others, work) }),
      guard: (c, field) => {
        if (!this.readable(actor, c).has(field))
          fail("invalid", `${c}.${field} cannot be used`, "Call describe to see the fields you can read.");
      },
      policy: (c, a) => this.policy(actor, c, a, params, now, s.state),
      ...(rolesOf(actor).length > 1 ? { shows: this.showsIn(actor, params, now) } : {}),
      lookups: actor.kind === "public" ? 15 : 60,
    });
    return s;
  }

  /**
   * One database answers one question after the other, so nobody may hold it for long. How long a question takes is estimated from what it does for
   * each record, how much is in one, and how many there are. A simple one is answered at any size. What it really
   * took counts afterwards, see asked().
   */
  private limitWork(actor: Actor, collection: string, others: ReadonlySet<string>, { steps, walks }: Work) {
    const visitor = actor.kind === "public";
    const simple = steps <= SIMPLE.steps && walks <= SIMPLE.walks;
    if (simple && !(visitor && walks)) return;
    const { records } = this.sizeOf(collection);
    const long = [collection, ...others].reduce((sum, c) => sum + this.sizeOf(c).length, 0);
    const seconds = (records * (steps * 0.1 + walks * (0.7 + long * 0.0016))) / 1e6;
    if (!simple && seconds > (visitor ? VISITOR_S : MEMBER_S))
      fail("too_large", `This would take about ${Math.ceil(seconds)} seconds with the records in ${collection}, and everyone else would wait`, "Ask for less at once: fewer functions, or one part after the other. To find words, use search.");
    this.expected = records ? seconds / records : 0;
  }

  /**
   * Every question of a visitor for records. What it took is counted, by the page and by the minute, and once that is too much, only what is known
   * to be quick is still answered.
   */
  private asked(actor: Actor, collection: string, sql: string, params: Params): SqlRow[] {
    if (actor.kind !== "public") return this.query(sql, params);
    const { visitors, quick, expected } = this;
    // What is known to be quick goes on.
    if (!quick.has(sql)) this.allowed(actor);
    const rows = this.query(sql, params);
    const seconds = this.db.cost?.(() => this.sizeOf(collection).length, expected) ?? 0;
    visitors.seconds += seconds;
    if (actor.visit) actor.visit.seconds += seconds;
    if (seconds > QUICK_S) quick.delete(sql);
    else if (quick.size < 500) quick.add(sql);
    return rows;
  }
  private allowed(actor: Actor) {
    const { visitors } = this;
    const now = this.clock().getTime();
    if (now - visitors.since >= 60_000) Object.assign(visitors, { since: now, seconds: 0 });
    if (visitors.seconds > VISITORS_S) fail("too_many", "Visitors have asked for a lot at once", "Try again in 60 seconds, or ask for less.");
    if ((actor.visit?.seconds ?? 0) > PAGE_S)
      fail("too_large", "One page asks for more than can be answered without keeping everyone else waiting", "Show fewer lists on it, or give the collection an index for what they filter and sort by.");
  }

  /** Reading files of the archive counts as well, and a visitor gets no more of them than fit into the time of a page. */
  private fetching(actor: Actor, files: number) {
    if (actor.kind !== "public") return;
    this.allowed(actor);
    this.visitors.seconds += files * FILE_S;
    if (actor.visit) actor.visit.seconds += files * FILE_S;
  }
  private readonly quick = new Set<string>();
  /** The seconds limitWork() expects for each record that the question being put together looks at. */
  private expected = 0;

  /** About how many records there are, and how long one is. It need not be exact, so it is looked up once a minute. */
  private sizeOf(collection: string): { records: number; length: number } {
    const now = this.clock().getTime();
    const known = this.sizes.get(collection);
    if (known && now - known.at < 60_000) return known;
    const row = this.db.all(`SELECT (SELECT max(rowid) FROM ${table(collection)}) records, (SELECT avg(length(data)) FROM (SELECT data FROM ${table(collection)} ORDER BY rowid DESC LIMIT 20)) length`)[0]!;
    const size = { at: now, records: Number(row.records), length: Number(row.length) };
    this.sizes.set(collection, size);
    return size;
  }
  private sizes = new Map<string, { at: number; records: number; length: number }>();

  /** What questions of all visitors together took within the minute, as estimated. It is not worth a write. */
  private visitors = { since: 0, seconds: 0 };

  /** Whether few enough records have a value to begin with them. Popular ones are found soon along the order of the list. */
  private few = (collection: string, field: string, value: string | number) =>
    Number(this.db.all(`SELECT count(*) n FROM (SELECT 1 FROM ${valuesOf(this.blueprint, collection, field)} WHERE value = ? LIMIT ${FEW + 1})`, value)[0]!.n) <= FEW;

  /** Which records they see. null is all of them. */
  private policy(
    actor: Actor, collection: string, alias: string, params: Params, now: Date, state?: Scope["state"], few?: Scope["few"], bare = false, bounds?: Scope["bounds"],
  ): string | null {
    const sight = this.sight(actor, collection);
    if (!sight) return "0";
    return sight.where ? this.met(sight.where, actor, collection, alias, params, now, state, few, bare, bounds) : null;
  }

  /** In which of the records they see a field shows, for one that does not in all of them. */
  private showsIn(actor: Actor, params: Params, now: Date, bare = false): NonNullable<Scope["shows"]> {
    const sights = new Map<string, Sight | null>();
    const known = new Map<string, string>();
    return (collection, alias, field) => {
      if (!sights.has(collection)) sights.set(collection, this.sight(actor, collection));
      const sight = sights.get(collection);
      const when = sight && showsWhen(sight, field);
      if (!when) return null;
      const key = `${collection} ${alias} ${JSON.stringify(when)}`;
      if (!known.has(key)) known.set(key, this.met(when, actor, collection, alias, params, now, undefined, undefined, bare));
      return known.get(key)!;
    };
  }

  /** A row condition of the blueprint, for the record of this alias. */
  private met(
    where: string | Node, actor: Actor, collection: string, alias: string, params: Params, now: Date, state?: Scope["state"], few?: Scope["few"], bare = false, bounds?: Scope["bounds"],
  ): string {
    return condition(
      where,
      scope({
        blueprint: this.blueprint,
        params,
        now,
        row: { collection, alias },
        vars: { actor: actorVar(actor) },
        ...(state ? { state } : {}),
        ...(few ? { few } : {}),
        ...(bare ? { bare: alias } : {}),
        ...(bounds ? { bounds } : {}),
      }),
    );
  }

  time = () => this.clock();

  /** The time where the workspace is, with the day of the week, for AIs that have no clock of their own. */
  now(): string {
    const local = localTime(this.clock(), this.zone);
    return `${local} (${new Date(local.slice(0, 10)).toLocaleDateString("en", { weekday: "long", timeZone: "UTC" })})`;
  }

  // ---- Reading ----

  /** Runs SQL made from expressions. Some use no values at all. */
  private query(sql: string, params: Params): SqlRow[] {
    for (const [, zone] of sql.includes("FROM offsets z") ? sql.matchAll(/FROM offsets z WHERE z\.zone = '([^']+)'/g) : []) if (!this.zones.has(zone!)) this.keepOffsets(zone!);
    return sql.includes("?1") ? this.db.all(sql, params.json) : this.db.all(sql);
  }

  private readonly zones = new Set<string>();
  /** When the clocks of a zone change, for the expressions. Governments change their minds, so it is made anew every year. */
  private keepOffsets(zone: string) {
    const year = this.clock().getUTCFullYear();
    // The mark sorts after every date.
    if (!this.db.all("SELECT 1 FROM offsets WHERE zone = ? AND since = '~' AND minutes = ?", zone, year).length) {
      this.db.all("DELETE FROM offsets WHERE zone = ?", zone);
      this.db.all("INSERT INTO offsets(zone,since,local,minutes) SELECT ?1, j.value->>'since', j.value->>'local', j.value->>'minutes' FROM json_each(?2) j", zone, JSON.stringify([...clockChanges(zone), { since: "~", local: "~", minutes: year }]));
    }
    this.zones.add(zone);
  }

  /** What an expression about a record of this collection can name. For SQL that calls the record r. */
  private over = (collection: string, now: Date, vars: Record<string, Var> = {}, alias = "r") => (params: Params): Scope =>
    scope({ blueprint: this.blueprint, params, now, vars, row: { collection, alias } });

  /** Computes expressions for one record, or for the data of one that is not stored yet. No record is needed when they do not look at one. */
  private evaluate(sources: (string | Node)[], make: (params: Params) => Scope, record?: Subject): SqlValue[] {
    if (!sources.length) return [];
    const params = new Params();
    const stored = record && "id" in record && !record.was;
    const { values, needs, from } = computeAll(sources, { ...make(params), ...(stored ? {} : { bare: "r" }) });
    const rows = !record ? "(SELECT 1)" : "id" in record
      ? `(SELECT ${record.was ? `id, version, created_at, created_by, updated_at, updated_by, deleted_at, ${params.add(JSON.stringify(record.was))} AS data` : needs} FROM ${table(record.collection)} r WHERE id = ${params.add(record.id)} LIMIT 1)`
      : `(SELECT NULL AS id, 1 AS version, ${params.add(record.at)} AS created_at, ${params.add(record.by)} AS created_by, ${params.add(record.at)} AS updated_at, ${params.add(record.by)} AS updated_by, NULL AS deleted_at, ${params.add(JSON.stringify(record.data))} AS data LIMIT 1)`;
    const row = this.query(`SELECT ${values.map((value, i) => `${value} AS v${i}`).join(", ")} FROM ${from(rows)} r`, params)[0];
    return sources.map((_, i) => row?.[`v${i}`] ?? null);
  }

  /** Whether a condition is true. One that comes out empty is not. */
  private holds = (condition: string | Node, ...rest: [make: (params: Params) => Scope, record?: Subject]) => this.evaluate([condition], ...rest)[0] === 1;

  private raw(collection: string, id: unknown): Row | null {
    const read = () => this.db.all(`SELECT ${needsOf([])} FROM ${table(collection)} r WHERE id = ?`, String(id))[0];
    const r = read() ?? this.cold.reach(collection, () => [{ field: "id", op: "==", values: [String(id)] }], read);
    return r ? rowOf(r) : null;
  }

  /** The one place that reads with permissions. Lists, single records, expanded references and the answer after a write all come through here. */
  private select(
    actor: Actor, collection: string, clause: (params: Params, s: Scope) => { where: string; extra?: string; order?: string; ids?: string[]; page?: Page }, options: { html?: boolean; list?: boolean; limit?: number; only?: string[] | undefined } = {},
  ): (Record_ & { $sort?: SqlValue[] })[] {
    const fields = this.collection(collection).fields;
    const all = this.readable(actor, collection);
    const { only } = options;
    for (const name of only ?? []) if (!all.has(name)) fail("invalid", `There is no field "${name}" in ${collection}`, `${name.includes(".") ? "fields takes the record's own fields. To see what a reference leads to, use expand. " : ""}You can use: ${[...all].join(", ")}`);
    const readable = only ? new Set(["id", ...only]) : all;
    const params = new Params();
    const now = this.clock();
    const s = this.userScope(actor, collection, "r", params, now);
    if (options.list) s.few = this.few;
    const bounds: Bound[] = [];
    if (this.cold.has(collection)) s.bounds = (b) => void bounds.push(b);
    const system = Object.keys(SYSTEM_FIELDS).filter((f) => readable.has(f));
    const visible = Object.entries(fields).filter(([name]) => readable.has(name));
    // Fields that show in some of the records only, by the condition under which they do.
    const partly = new Map<string, string[]>();
    if (s.shows)
      for (const name of [...system, ...visible.map(([n]) => n)]) {
        const when = s.shows(collection, "r", name);
        if (when) partly.set(when, [...(partly.get(when) ?? []), name]);
      }
    const hides = [...partly.values()];
    // The limit is for what a caller writes. The computed fields are the workspace's own, and a record always has to be readable.
    const { guard: _, shows: __, policy: ___, ...own } = s;
    const computed = visible.filter(([, f]) => isComputed(f)).map(([name]) => name);
    // Whoever sees a formula that takes something from another record reads that one too.
    const others = this.reads.counts ? computed.flatMap((name) => [...shownBy(this.blueprint, collection, name)]).filter(([way]) => way) : [];
    const { values, needs, from } = computeAll([...computed, ...others.map(([way]) => way)], own);
    Object.assign(s.state, { lookups: 0, size: 0, length: 0, steps: 0, walks: 0 });
    const policy = this.policy(actor, collection, "r", params, now, s.state, s.few, false, s.bounds);
    const { where, extra = "", order = "", ids, page } = clause(params, s);
    const marks = [...partly.keys()].map((when, i) => `, (${when}) AS "$p${i}"`).join("");
    const yesNo = new Set(visible.filter(([, f]) => f.type === "formula" && isCondition(f.expr, this.blueprint, collection)).map(([name]) => name));
    // The rows are chosen and put in order first. Only for those that come out is anything computed.
    const chosen = `(SELECT ${needs}${extra}${marks} FROM ${table(collection)} r WHERE r.deleted_at IS NULL${policy ? ` AND (${policy})` : ""} AND (${where})${order || " LIMIT -1"})`;
    const sorts = [...extra.matchAll(/ AS ("\$s\d+")/g)].map((m) => m[1]!);
    const columns = [...system.map((f) => `${column(this.blueprint, collection, "r", f)} AS "${f}"`), ...computed.map((name, i) => `${values[i]} AS "x_${name}"`), ...others.map((_, i) => `${values[computed.length + i]} AS "$o${i}"`), 'r.data AS "$data"', ...sorts, ...hides.map((_, i) => `"$p${i}"`)];
    const sql = `SELECT ${columns.join(", ")} FROM ${from(chosen)} r`;
    const limits = () => [...this.cold.settle(bounds, params), ...(ids ? [{ field: "id", op: "==", values: ids }] : [])];
    // Most of them are here.
    const present = ids && this.cold.has(collection) && this.db.all(`SELECT count(*) n FROM ${table(collection)} WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids))[0]!.n === new Set(ids).size;
    const rows = present ? this.asked(actor, collection, sql, params) : this.cold.reach(collection, limits, () => this.asked(actor, collection, sql, params), page, (files) => this.fetching(actor, files));
    return rows.map((row) => {
      const data = JSON.parse(String(row.$data)) as Data;
      const out: Record_ & { $sort?: SqlValue[] } = { id: String(row.id) };
      for (const f of system) out[f] = row[f];
      for (const [name, field] of visible) {
        const value = yesNo.has(name) ? row[`x_${name}`] === null ? null : row[`x_${name}`] === 1 : isComputed(field) ? fromSql(field, row[`x_${name}`]) : (data[name] ?? null);
        out[name] = options.html && field.type === "markdown" && typeof value === "string" ? toHtml(value) : value;
      }
      hides.forEach((names, i) => { if (row[`$p${i}`] !== 1) for (const name of names) delete out[name]; });
      const keys = Object.keys(row).filter((k) => k.startsWith("$s"));
      if (others.length) Object.defineProperty(out, THROUGH, { value: others.map(([, { to }], i) => [to, row[`$o${i}`]]), enumerable: false });
      if (keys.length) Object.defineProperty(out, "$sort", { value: keys.map((k) => row[k]!), enumerable: false });
      return out;
    });
  }

  visible(actor: Actor, collection: string, id: string, options: { html?: boolean; only?: string[] | undefined } = {}): Record_ | null {
    if (!this.sight(actor, collection)) return null;
    return this.select(actor, collection, (p) => ({ where: `r.id = ${p.add(id)}`, ids: [String(id)] }), options)[0] ?? null;
  }

  private expand(actor: Actor, collection: string, records: Record_[], names: string[] | undefined) {
    const fields = this.collection(collection).fields;
    for (const name of new Set(names)) {
      const field = Object.hasOwn(fields, name) ? fields[name] : undefined;
      if (field?.type !== "ref" || !this.readable(actor, collection).has(name)) {
        fail("invalid", `${name} is not a reference, so it cannot be expanded`);
        return;
      }
      const ids = [...new Set(records.flatMap((r) => (r[name] ?? []) as string | string[]))];
      const found = new Map(
        ids.length && this.sight(actor, field.to)
          ? this.select(actor, field.to, (p) => ({ where: `r.id IN (SELECT value FROM ${p.each(ids)})`, ids })).map((r) => [r.id, r])
          : [],
      );
      this.reads.handed(field.to, found.values());
      // What they cannot see is returned as if it were not there.
      for (const r of records) {
        if (!Object.hasOwn(r, name)) continue;
        const value = r[name];
        r[name] = Array.isArray(value)
          ? value.map((id) => found.get(id)).filter(Boolean)
          : value == null ? null : (found.get(value as string) ?? null);
      }
    }
  }

  find(actor: Actor, input: Data, limit = Math.min(Math.max(1, Number(input.limit ?? PAGE)), PAGE_MAX)) {
    const { collection, where, search, expand, html } = input as {
      collection: string; where?: string; search?: string; expand?: string[]; html?: boolean;
    };
    this.need(actor, collection, "read");
    const def = this.collection(collection);
    const readable = this.readable(actor, collection);
    const sort = orderOf((input.sort as string | undefined) ?? def.sort ?? "-createdAt");
    if (sort.length > SORT_MAX) return fail("invalid", `sort takes at most ${SORT_MAX - 1} fields`);
    // The usual order may go by a field this reader cannot see, or not in every record. Then the cursor, which holds its value, is sealed.
    const everywhere = this.everywhere(actor, collection);
    const sealed = sort.every((k) => everywhere.has(k.name)) ? null : `${collection}:${sort.map((k) => `${k.desc}${k.name}`).join()}`;
    const after = input.cursor === undefined ? null : readCursor(String(input.cursor), sort.length, sealed === null ? null : { key: this.hookSecret, about: sealed });

    const rows = this.select(
      actor, collection,
      (p, s) => {
        // The default order comes from the blueprint. Only the caller's own order is limited to fields they can read.
        const { guard: _, shows: __, ...trusted } = s;
        const extra = sort.map((k, i) => `, ${compile(k.name, input.sort === undefined ? trusted : s)} AS "$s${i}"`).join("");
        const keys = sort.map((_, i) => `"$s${i}"`);
        const conditions = ["1"];
        if (where) conditions.push(`(${condition(where, s)})`);
        if (search) {
          const { near, fields, says } = searching(this.db, this.blueprint, collection, search, (value) => p.add(value));
          if (near) conditions.push(`r.id IN (SELECT value FROM json_each(${p.add(JSON.stringify(near))}))`);
          else {
            // Common words are found soon. Now and then all records are gone through.
            s.state.walks++;
            s.weighs?.(s.state);
          }
          conditions.push(`(${fields.filter((name) => readable.has(name)).map((name) => { const when = s.shows?.(collection, "r", name); return when ? `(${when}) AND (${says(name)})` : `(${says(name)})`; }).join(" OR ") || "0"})`);
        }
        if (after) {
          const clauses = keys.map((key, i) => {
            const same = keys.slice(0, i).map((k, j) => `${k} IS ${p.add(after[j])}`);
            const v = after[i];
            // null is the smallest value in SQLite.
            const beyond = sort[i]!.desc
              ? v === null ? "0" : `(${key} < ${p.add(v)} OR ${key} IS NULL)`
              : v === null ? `${key} IS NOT NULL` : `${key} > ${p.add(v)}`;
            return `(${[...same, beyond].join(" AND ")})`;
          });
          conditions.push(`(${clauses.join(" OR ")})`);
        }
        const order = keys.map((k, i) => `${k} ${sort[i]!.desc ? "DESC" : "ASC"}`).join(", ");
        // In an order by what shows only here and there, the values of the field do not say where a page begins.
        const inOrder = input.sort === undefined || everywhere.has(sort[0]!.name);
        if (inOrder && after && after[0] !== null && (isSystemField(sort[0]!.name) || columnsOf(this.blueprint, collection).has(sort[0]!.name))) s.bounds?.({ field: sort[0]!.name, op: sort[0]!.desc ? "<=" : ">=", sqls: [p.add(after[0])] });
        const last = (found: unknown) => { const rows = found as SqlRow[]; return rows.length > limit ? rows.at(-1)!.$s0 : undefined; };
        return { where: conditions.join(" AND "), extra, order: ` ORDER BY ${order} LIMIT ${limit + 1}`, ...(inOrder ? { page: { field: sort[0]!.name, desc: sort[0]!.desc, last } } : {}) };
      },
      { html: html === true, list: true, limit: limit + 1, only: input.fields ? [...(input.fields as string[]), ...(expand ?? [])] : undefined },
    );
    const more = rows.length > limit;
    const records = rows.slice(0, limit);
    const cursor = more ? writeCursor(records.at(-1)!.$sort!, sealed === null ? null : { key: this.hookSecret, about: sealed }) : null;
    this.reads.handed(collection, records);
    this.expand(actor, collection, records, expand);
    return { records: records as Record_[], next: cursor, ...(html ? this.showing(actor, collection, expand) : {}) };
  }

  /** The record that had this value here before, if this reader may see it now, could see it then, and it has another one now. */
  former(actor: Actor, collection: string, field: string, value: string): string | null {
    if (!namesOf(this.blueprint).some((n) => n.collection === collection && n.field === field) || !this.readable(actor, collection).has(field)) return null;
    const ids = new Set(formerly(collection, field).flatMap((sql) => this.db.all(sql, value)).map((r) => String(r.record)));
    for (const id of ids) {
      const now = this.visible(actor, collection, id, { only: [field] })?.[field];
      if (typeof now === "string" && now && now !== value && this.wasSeen(actor, collection, id, field, value)) return id;
    }
    return null;
  }

  /** Whether this reader could see the record while it had this value. What a draft was called stays among those who wrote it. */
  private wasSeen(actor: Actor, collection: string, id: string, field: string, value: string): boolean {
    const sight = this.sight(actor, collection)!;
    const where = showsWhen(sight, field) ?? sight.where;
    // Each state it was in ended with an entry. Whatever was going to show by itself, at a time set before, had shown by then.
    return !where || stagesOf(field).flatMap((sql) => this.db.all(sql, collection, id, value)).some(({ at, before }) =>
      this.holds(where, this.over(collection, new Date(String(at)), { actor: actorVar(actor) }), { collection, id, was: JSON.parse(String(before)) }));
  }

  /** Grows with every change. */
  get latest(): number {
    return Number(this.db.all("SELECT max(seq) AS seq FROM journal")[0]!.seq ?? 0);
  }

  /** The id of the one record of a collection with single, or null while there is none. undefined when the collection is another kind. */
  only(collection: string): string | null | undefined {
    if (!Object.hasOwn(this.blueprint.collections, collection) || !this.blueprint.collections[collection]!.single) return undefined;
    return (this.db.all(`SELECT id FROM ${table(collection)} WHERE deleted_at IS NULL LIMIT 1`)[0]?.id as string | undefined) ?? null;
  }

  get(actor: Actor, input: Data) {
    const { collection, id, field, value, expand, html } = input as { collection: string; id: string; field?: string; value?: string; expand?: string[]; html?: boolean };
    this.need(actor, collection, "read");
    if (field !== undefined || value !== undefined) return this.getBy(actor, input);
    const found = this.visible(actor, collection, id, { html: html === true, only: input.fields ? [...(input.fields as string[]), ...(expand ?? [])] : undefined });
    if (!found) return fail("not_found", `There is no "${id}" in ${collection}`);
    this.reads.handed(collection, [found]);
    this.expand(actor, collection, [found], expand);
    return { record: found, ...(html ? this.showing(actor, collection, expand) : {}) };
  }

  /** The record that has this value in a field only one can have it in, or else the one that had it before, with moved. A site finds the page of an address so, and where an old one leads. */
  private getBy(actor: Actor, { id, field, value, ...input }: Data): { record: Record_; moved?: true } {
    const collection = String(input.collection);
    if (id !== undefined || typeof field !== "string" || typeof value !== "string") return fail("invalid", "Give either id, or field and value");
    const def = Object.hasOwn(this.collection(collection).fields, field) ? this.collection(collection).fields[field]! : undefined;
    if (!def || !this.readable(actor, collection).has(field) || def.type !== "text" || !def.unique) return fail("invalid", `${field} is not a unique text field of ${collection} that you may read`, "For any other field, use find with where.");
    const { records: [record], next: _, ...shown } = this.find(actor, { ...input, where: `${field} == '${value.replace(/[\\']/g, "\\$&")}'`, limit: 1 });
    if (record) return { record, ...shown };
    const now = this.former(actor, collection, field, value);
    return now === null ? fail("not_found", `There is no record in ${collection} with this ${field}`) : { ...this.get(actor, { ...input, id: now }), moved: true };
  }

  /**
   * What a page needs to show the answer, when html was asked for: which fields are HTML now, while the rest is to be treated as plain text,
   * the words people chose for the options of a field, by its path such as state, product.kind or sizes.colour, and the zone its times are meant in.
   */
  private showing(actor: Actor, collection: string, expand: string[] = []) {
    const seen = (name: string) => {
      const readable = this.readable(actor, name);
      return Object.entries(this.collection(name).fields).filter(([n]) => readable.has(n));
    };
    const labels: Record<string, Record<string, string>> = {};
    const collect = (fields: [string, Field][], before = "") => {
      for (const [name, field] of fields) {
        if (field.type === "select" && field.labels) labels[before + name] = field.labels;
        if (field.type === "list") collect(Object.entries(field.fields), `${before}${name}.`);
      }
    };
    const own = seen(collection);
    collect(own);
    for (const [name, field] of own) if (field.type === "ref" && expand.includes(name) && this.sight(actor, field.to)) collect(seen(field.to), `${name}.`);
    return { html: own.filter(([, f]) => f.type === "markdown").map(([n]) => n), labels, zone: this.zone };
  }

  summarize(actor: Actor, input: Data) {
    const { collection, where } = input as { collection: string; where?: string };
    this.need(actor, collection, "read");
    const groups = [input.group ?? []].flat() as string[];
    if (groups.length > GROUP_MAX || new Set(groups.map((g) => g.trim())).size < groups.length) return fail("invalid", `group takes up to ${GROUP_MAX} different things`);
    const measures = (input.measures as Record<string, string> | undefined) ?? { count: "count()" };
    if (Object.keys(measures).length > MEASURE_MAX) fail("invalid", `measures takes up to ${MEASURE_MAX} at once`, "Ask again for the others.");
    const params = new Params();
    const now = this.clock();
    const s = this.userScope(actor, collection, "r", params, now);
    // Whether the table of values is asked which records have one of them.
    let values = false;
    s.few = (...of) => this.few(...of) && (values = true);
    const bounds: Bound[] = [];
    if (this.cold.has(collection)) s.bounds = (b) => void bounds.push(b);
    const names = [...groups, ...Object.keys(measures)];
    const fields = this.collection(collection).fields;
    // A field with several values counts once in the group of each value.
    const several = groups.map((g) => { const f = fields[g.trim()]; return !!f && "multiple" in f && !!f.multiple; });
    // Every value of one is paired with every value of the next.
    if (several.filter(Boolean).length > (actor.kind === "public" ? 1 : 2)) fail("invalid", "Only a few fields with several values can be grouped by at once", "Leave some out of group.");
    // What several of them look at, such as sum(total) and max(total), is computed once per record.
    const shared: string[] = [];
    const seen = new Map<string, string>();
    const asked = [...groups, ...Object.values(measures).map((m) => MEASURE.exec(String(m))?.[2] ?? "")].map((source) => source.trim());
    // In a grouped question so is whatever a measure looks up. SQLite loses the record under a subquery inside max() and the like
    // when it sorts for the groups and reads the fields from an index: the answer is null, or an error.
    const valueOf = (source: string, within = false, measured = false, by: Scope = s) => {
      const again = asked.filter((other) => other === source).length > 1;
      const known = seen.get(source);
      if (known) return known;
      const sql = compile(source, by, within && !again);
      const apart = sql.includes("SELECT") ? again || measured : again && isLong(sql);
      const name = apart ? `"$m${shared.push(sql) - 1}"` : sql;
      seen.set(source, name);
      return name;
    };
    const keys = groups.map((g) => valueOf(g.trim()));
    const yesNo = groups.map((g) => isCondition(g, this.blueprint, collection));
    const columns = [
      ...keys.map((g, i) => `${several[i] ? `e${i}.value` : g} AS g${i}`),
      ...Object.values(measures).map((m, i) => {
        const call = MEASURE.exec(String(m));
        if (!call || (!call[2]!.trim() && call[1] !== "count"))
          return fail("invalid", `Cannot read the measure "${m}"`, "Write it like count(), sum(amount) or avg(price * qty).");
        const inner = call[2]!.trim();
        const sql = `${call[1]}(${inner ? valueOf(inner, /sum|avg/.test(call[1]!), groups.length > 0) : "*"})`;
        return `${/sum|avg/.test(call[1]!) ? summed(inner, collection, this.blueprint, sql) : sql} AS m${i}`;
      }),
    ];
    // A line that stands for one record says what is in it, so it counts as read. guard is about what they asked for, not about this.
    const { guard: _, shows: __, weighs: ___, ...asker } = s;
    const { policy: ____, ...formula } = asker;
    const shown = this.reads.counts ? [...new Map(asked.filter(Boolean).flatMap((source) => [...shownBy(this.blueprint, collection, source)]))] : [];
    for (const [i, [way, { inside }]] of shown.entries()) {
      const id = valueOf(way || "id", false, true, { ...(inside ? formula : asker), state: { ...s.state } });
      // Whether the record itself is the only one, counting tells, which is quicker than comparing the ids of all.
      columns.push(...(way ? [`min(${id}) AS o${i}`, `max(${id}) AS p${i}`] : [`CASE count(*) WHEN 1 THEN ${id} END AS o${i}`, `CASE count(*) WHEN 1 THEN ${id} END AS p${i}`]));
    }
    const policy = this.policy(actor, collection, "r", params, now, s.state, s.few, false, s.bounds);
    const filter = where ? ` AND (${condition(where, s)})` : "";
    const sort = String(input.sort ?? "");
    const wanted = names.indexOf(sort.replace(/^-/, ""));
    if (sort && wanted < 0) fail("invalid", `You can sort by ${names.join(", ")}`);
    // How many have one tag: the table of values knows, and nobody who asks is kept from some of the records.
    const quick = where && !policy && !this.sight(actor, collection)!.shows.size && !groups.length && columns.every((c) => c.startsWith("count(*)")) ? listed(where, s) : null;
    const chosen = ` WHERE r.deleted_at IS NULL${policy ? ` AND (${policy})` : ""}${filter}`;
    const source = (from: string) => (shared.length ? `(SELECT ${needsOf(columns)}, ${shared.map((sql, i) => `${sql} AS "$m${i}"`).join(", ")} FROM ${from} r${chosen} LIMIT -1) r` : `${from} r`);
    const sql = (from: string) =>
      `SELECT ${columns.join(", ")} FROM ` + (quick ?? `${source(from)}${keys.map((g, i) => several[i] ? ` LEFT JOIN ${rowsIn(g)} e${i}` : "").join("")}${shared.length ? "" : chosen}`) +
        (groups.length ? ` GROUP BY ${groups.map((_, i) => i + 1).join(",")}` : "") +
        (names.length && (groups.length || sort) ? ` ORDER BY ${sort ? `${wanted + 1}${sort.startsWith("-") ? " DESC" : ""}` : "1"}` : "") +
        ` LIMIT 1000`;
    const rows = this.cold.over(collection, () => this.cold.settle(bounds, params), (from) => this.asked(actor, collection, sql(from), params), !values, (files) => this.fetching(actor, files));
    const extremes = Object.values(measures).flatMap((m, i) => (/^\s*(min|max)/.test(String(m)) ? [{ at: `m${i}`, of: shownBy(this.blueprint, collection, MEASURE.exec(String(m))![2]!) }] : []));
    for (const row of shown.length ? rows : []) {
      const single = shown.filter((_, i) => row[`o${i}`] !== null && row[`o${i}`] === row[`p${i}`]);
      for (const one of single) this.reads.gave(one[1].to, [row[`o${shown.indexOf(one)}`]]);
      for (const { at, of } of extremes) if ([...of.keys()].some((way) => !single.some((one) => one[0] === way))) this.reads.assertNoWords(row[at]);
    }
    return { rows: rows.map((row) => Object.fromEntries(Object.values(row).slice(0, names.length).map((v, i) => [names[i]!, yesNo[i] && v !== null ? v === 1 : v]))) };
  }

  // ---- Free times ----

  /** Whether they may ask when something is free: whoever sees all its records, and roles that say so. */
  private mayAskFree(actor: Actor, collection: string): boolean {
    if (!this.blueprint.collections[collection]?.noOverlap?.length) return false;
    return this.runsWorkspace(actor) || this.roles(actor).some((role) => asksFree(this.blueprint, role, collection));
  }
  /** Collections with times to ask for. */
  bookable = (actor: Actor): string[] => Object.keys(this.blueprint.collections).filter((c) => this.mayAskFree(actor, c));

  /** When something is free, by a rule in noOverlap: the same rule that refuses a booking. Only times and numbers come back, never who took them. */
  freeTime(actor: Actor, input: Data): Data {
    const name = String(input.collection);
    if (!this.mayAskFree(actor, name)) return fail("not_found", `There are no free times to ask for in "${name}"`, `You can use: ${this.bookable(actor).join(", ") || "none"}. A collection needs noOverlap, and a role that cannot read all of it needs "free": true.`);
    const def = this.collection(name);
    const given = (input.by as Data | undefined) ?? {};
    const rule = def.noOverlap![Number(input.rule ?? 1) - 1] ?? fail("invalid", `${name} has ${def.noOverlap!.length} rules in noOverlap`);
    const { by = [] } = rule;
    const strange = Object.keys(given).find((k) => !by.includes(k));
    if (strange) fail("invalid", `by has no ${strange}`, by.length ? `It takes ${by.join(", ")}.` : "This rule holds for the whole collection.");
    const now = this.clock();
    const daily = def.fields[rule.from]!.type === "date";
    const read = (value: unknown, what: string) => {
      const text = String(value);
      const found = daily ? (isDate(text) ? text : null) : normalizeDateTime(text, this.zone);
      return found ?? fail("invalid", `${what} is a ${daily ? "date, such as 2027-05-01" : "date or time, such as 2027-05-01 10:00"}`);
    };
    const start = input.from === undefined ? (daily ? localDate(now, this.zone) : now.toISOString()) : read(input.from, "from");
    // A day without a time includes that day.
    const until = read(input.to, "to");
    const through = isDate(String(input.to)) ? new Date(Date.parse(until) + DAY).toISOString() : until;
    const end = daily ? through.slice(0, 10) : through;
    const [first, last] = [timeOf(start), timeOf(end)];
    if (!(last > first)) fail("invalid", "to must be after from");
    const days = actor.kind === "public" ? FREE_DAYS / 4 : FREE_DAYS;
    if (last - first > days * DAY) fail("invalid", `One question covers at most ${days} days`);
    const length = input.length === undefined ? (daily ? DAY : 1) : lengthOf(String(input.length)) ?? fail("invalid", daily ? "length is written like 2d" : "length is written like 90m, 2h or 1d");
    if (daily && length % DAY) fail("invalid", "Days are booked here, so length is written like 2d");
    const amount = Number(input.amount ?? 1);
    if (!(amount > 0)) fail("invalid", "amount must be more than 0");
    const hours = input.hours as { open: string; close: string; days?: number[] } | undefined;
    if (hours) {
      const clock = (v: unknown) => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(v);
      if (daily) fail("invalid", "hours does not go with days");
      if (!clock(hours.open) || !clock(hours.close) || hours.open === "24:00" || Object.keys(hours).some((k) => !["open", "close", "days"].includes(k)) || (hours.days && !(Array.isArray(hours.days) && hours.days.every((d) => Number.isInteger(d) && d >= 1 && d <= 7))))
        fail("invalid", 'hours is written like { "open": "10:00", "close": "18:00", "days": [1, 2, 3, 4, 5] }, where 1 is Monday');
    }

    // Whatever by leaves open is looked at for each choice there is.
    const open = by.filter((n) => given[n] === undefined);
    if (open.length > 1) fail("invalid", `by needs all of ${by.join(", ")} but one`);
    const fixed = this.checked(Object.fromEntries(by.filter((n) => !open.includes(n)).map((n) => [n, def.fields[n]!])), given, this.lookup(actor), "badInput");
    const left = open[0] === undefined ? null : def.fields[open[0]]!;
    const names = new Map<string, string>();
    let choices: unknown[] = [null];
    let more = false;
    if (left?.type === "ref") {
      const found = this.find(actor, { collection: left.to, limit: FREE_CHOICES, ...(input.where === undefined ? {} : { where: input.where }) });
      more = found.next !== null;
      choices = found.records.map((r) => r.id);
      this.titlesOf(actor, found.records.map((data) => ({ collection: left.to, data, may: new Set(Object.keys(data)) }))).forEach((title, i) => names.set(found.records[i]!.id, title));
    } else if (left?.type === "select") choices = left.options;
    else if (left) return fail("invalid", `by needs ${open[0]}`);
    if (input.where !== undefined && left?.type !== "ref") fail("invalid", "where chooses among the records that by leaves open, and here is nothing to choose");

    const sets = choices.map((choice) => ({ ...fixed, ...(open.length ? { [open[0]!]: choice } : {}) }));
    const count = Math.min(Math.max(1, Number(input.limit ?? 20)), 200);
    const windows = hours ? openHours(first, last, hours, this.zone) : [{ from: first, to: last }];
    const show = (ms: number) => (daily ? new Date(ms).toISOString().slice(0, 10) : new Date(ms).toISOString());
    const free = this.overlaps.free(name, rule, now, { fixed, open: open[0], choices, sets, start, end, amount, windows, length, count })
      .map(({ set, gap }) => ({
        ...(by.length ? { by: set } : {}), ...(open.length && names.has(String(set[open[0]!])) ? { name: names.get(String(set[open[0]!])) } : {}),
        from: show(gap.from), to: show(gap.to), ...(rule.max === undefined ? {} : { left: gap.left }),
      }));
    return { free, ...(more ? { note: `Only the first ${FREE_CHOICES} of ${open[0]} were looked at. Choose with where or by.` } : {}) };
  }

  // ---- Writing: the transaction ----

  /**
   * Every write enters here. What happens in fn is committed, rolled back after a preview, or turned into a request.
   */
  write(actor: Actor, op: string, input: Data, options: WriteOptions, fn: (tx: Tx) => Reply, approver: string | null = null): Data {
    this.countWrite(options.triedBy ?? actor, op);
    const key = options.requestId;
    const hash = key ? sha256(canonical([op, input])) : "";
    if (key && !options.preview) {
      const known = this.db.all("SELECT hash, response FROM requests WHERE actor = ? AND id = ?", actor.id, key)[0];
      if (known) {
        if (known.hash !== hash)
          fail("conflict", "This requestId was already used with different content", "Use a new requestId for a new call.");
        const again = JSON.parse(String(known.response)) as Data;
        const from = input.collection ?? this.blueprint.actions?.[op.slice(4)]?.on;
        if (again.record && from) this.reads.handed(String(from), [again.record as Data]);
        return again;
      }
    }
    const remember = (response: Data) => {
      if (key)
        this.db.all("INSERT INTO requests(actor,id,hash,response,at) VALUES(?,?,?,?,?)", actor.id, key, hash, JSON.stringify(response), this.clock().toISOString());
    };
    try {
      return this.bearing((again) => this.db.tx(() => {
        const tx = again({ ...this.begin(actor, op, options.reason, approver), input });
        const { result, around } = this.concluded(tx, fn(tx));
        if (options.preview) {
          tx.answer = result.answer as Data | undefined;
          const places = [...around, ...this.readersOf(around)];
          tx.around = { places, after: this.totalsOf(actor, places) };
        }
        if (options.preview || tx.asks.length) throw new Rollback(tx);
        const alsoRan = tx.ran.names.size && actor.kind !== "public" ? { alsoRan: [...tx.ran.names] } : {};
        const saved = this.commit(tx);
        const response = changesOf(tx).length || tx.notes.length ? { change: tx.id, ...result, ...alsoRan, ...saved } : result;
        remember(response);
        return response;
      }));
    } catch (e) {
      // Do not keep a blueprint read inside a transaction that was rolled back.
      this.forget();
      if (!(e instanceof Rollback)) throw e;
      const { tx } = e;
      const changes = this.previewOf(tx);
      if (options.preview && this.runsWorkspace(actor)) this.reads.showed(changes);
      const waits = waitsIn(tx);
      const similar = this.similarFor(tx, waits);
      if (options.preview)
        return {
          preview: true,
          ...(tx.asks.length ? { needsApproval: reasons(tx.asks), ...this.requests.namedIn(tx.asks) } : {}),
          changes: this.runsWorkspace(actor) ? changes : this.previewFor(actor, changes, waits),
          ...this.moved(actor, tx, waits),
          ...this.answerFor(tx, waits),
          ...tx.more,
          ...this.stayedFor(tx),
          ...this.since.beside(tx),
          ...this.stillFor(tx),
          ...similar,
          ...(tx.told.length && this.runsWorkspace(actor) ? { notices: tx.told.map(({ sent: _, ...n }) => n) } : {}),
        };
      return this.db.tx(() => {
        const response = {
          ...this.requests.wait(tx, op, input, changes),
          ...this.since.beside(tx),
          ...this.stillFor(tx),
          ...similar,
          message: "Nothing has changed yet. This waits for a person to approve it, and then runs exactly as shown.",
        };
        remember(response);
        return response;
      });
    }
  }

  /**
   * Runs a change that may leave a rule broken that was broken before, if it makes it no worse. How it was is only known once the change is taken back, so
   * run has to leave nothing behind when it throws. It runs again at the same moment.
   */
  private bearing<T>(run: (again: (tx: Tx) => Tx) => T): T {
    const borne = new Set<string>();
    for (let now: Date | undefined; ; ) {
      try {
        return run((tx) => Object.assign(tx, { borne }, now && { now }));
      } catch (e) {
        if (!(e instanceof Broken)) throw e;
        this.forget();
        now = e.now;
        for (const one of e.list) {
          if (!one.bearable(one.ask(), one.after)) throw one.error;
          borne.add(placeOf(one));
        }
      }
    }
  }

  /** A record breaks a rule at the end of a change. */
  private breaks(tx: Tx, one: Omit<Broke, "after">): void {
    // What is new was never otherwise.
    const entry = tx.entries.get(`${one.collection}/${one.id}`);
    if (!tx.borne || (entry && !entry.before)) throw one.error;
    const place = placeOf(one);
    if (tx.borne.has(place)) tx.still.set(place, { collection: one.collection, id: one.id, message: one.message });
    else tx.broken.push({ ...one, after: one.ask() });
  }

  /** What stays broken as it was, for those who may read it. */
  private stillFor(tx: Tx): Data {
    const list = this.stillSeen(tx.actor, [...tx.still.values()]);
    return list.length ? { stillBroken: list.slice(0, STILL_SHOWN), aboutStillBroken: `${list.length > STILL_SHOWN ? `${STILL_SHOWN} of ${list.length}. ` : ""}These broke a rule before this change, and it made them no worse, so it is saved.` } : {};
  }
  private stillSeen<T extends { collection: string; id: string }>(actor: Actor, list: T[]): T[] {
    if (!list.length || actor.kind === "public") return [];
    const seen = this.glimpse(actor, list.map(({ collection, id }) => ({ collection, record: id, before: {}, after: {} })));
    return list.filter((_, i) => seen[i]);
  }

  /** Records whose computed fields read one of these through a reference, such as the reading after a meter reading. */
  private readersOf(places: { collection: string; id: string }[]): { collection: string; id: string }[] {
    const seen = new Set(places.map((p) => `${p.collection}/${p.id}`));
    const found: { collection: string; id: string }[] = [];
    for (const [collection, { fields }] of Object.entries(this.blueprint.collections)) {
      const through = new Set(Object.values(fields).flatMap((f) => (f.type === "formula" ? pathsOf(f.expr) : [])).filter((path) => path.length > 1).map(([name]) => name!));
      for (const name of through) {
        const field = fields[name];
        if (field?.type !== "ref") continue;
        for (const { id } of places.filter((p) => p.collection === field.to).slice(0, TOTALS_MAX))
          for (const row of this.db.all(`SELECT id FROM ${table(collection)} r WHERE r.deleted_at IS NULL AND ${column(this.blueprint, collection, "r", name)} = ? LIMIT ${TOTALS_MAX}`, id)) {
            const key = `${collection}/${String(row.id)}`;
            if (!seen.has(key)) found.push({ collection, id: String(row.id) });
            seen.add(key);
          }
      }
    }
    return found;
  }

  /** The computed fields of records around a change, as this reader sees them. */
  private totalsOf(actor: Actor, places: { collection: string; id: string }[]): Map<string, Data> {
    const found = new Map<string, Data>();
    const some = places.slice(0, TOTALS_MAX);
    for (const collection of new Set(some.map((p) => p.collection))) {
      const { fields } = this.collection(collection);
      const names = Object.keys(fields).filter((n) => isComputed(fields[n]!));
      if (!names.length || !this.sight(actor, collection)) continue;
      const ids = some.filter((p) => p.collection === collection).map((p) => p.id);
      for (const r of this.select(actor, collection, (p) => ({ where: `r.id IN (SELECT value FROM ${p.each(ids)})`, ids })))
        found.set(`${collection}/${r.id}`, Object.fromEntries(names.filter((n) => n in r).map((n) => [n, r[n]])));
    }
    return found;
  }

  /** What a tried change does to computed fields: totals, seats left, balances. */
  private moved(actor: Actor, { around, entries }: Tx, waits?: Set<string>): Data {
    if (!around?.after.size) return {};
    const may = this.ahead(actor, waits);
    /** What they come to see only by this change is not theirs before a person agrees. */
    const told = (place: string, collection: string, name: string, old: Data | undefined) => {
      if (!may) return true;
      const entry = entries.get(place);
      const fresh = !!entry && !entry.before;
      return (fresh || !!old && Object.hasOwn(old, name)) && may.field(collection, name, fresh);
    };
    const before = this.totalsOf(actor, around.places);
    for (const [place, data] of before) if (Object.keys(data).length) this.reads.gave(place.split("/")[0]!, [place.split("/")[1]]);
    const computed = around.places.flatMap(({ collection, id }) => {
      const [old, now] = [before.get(`${collection}/${id}`), around.after.get(`${collection}/${id}`)];
      const names = Object.keys(now ?? {}).filter((n) => !alike(old?.[n], now![n]) && told(`${collection}/${id}`, collection, n, old));
      const pick = (d: Data) => Object.fromEntries(names.map((n) => [n, d[n] ?? null]));
      return names.length ? [{ collection, record: id, before: old ? pick(old) : null, after: pick(now!) }] : [];
    });
    return computed.length ? { computed, ...(around.places.length > TOTALS_MAX ? { computedOf: `${TOTALS_MAX} of the ${around.places.length} records around this change` } : {}) } : {};
  }

  private begin(actor: Actor, op: string, reason: string | null = null, approver: string | null = null): Tx {
    const now = this.clock();
    return { id: newId("tx", now.getTime()), now, actor, op, reason, approver, entries: new Map(), was: new Map(), fresh: new Set(), loose: [], linked: new Map(), made: new Map(), unjudged: new Set(), opened: new Map(), stayed: new Map(), since: [], broken: [], still: new Map(), ran: { names: new Set(), done: new Set(), made: new Map() }, asks: [], subjects: new Set(), events: [], notes: [], shown: [], told: [], last: [] };
  }

  private countWrite(actor: Actor, op = "", count = 1) {
    // A limit is a brake, not a right, so of several the tightest holds, and a role without one loosens nothing.
    const own = tightest(this.roles(actor).flatMap((r) => r.limit ?? []));
    const agent = actor.kind === "agent";
    const limit = own ?? (actor.kind === "public" ? PUBLIC_LIMIT : agent ? (this.blueprint.agentLimit ?? AGENT_LIMIT) : undefined);
    const rule = limit ? parseLimit(limit) : null;
    if (!rule) return;
    // Changes to the blueprint count separately, so that a stopped AI can still ask for a higher limit.
    const key = `${actor.id}:${agent && op === "apply" ? "apply" : (actor.origin ?? "")}`;
    const now = this.clock().getTime();
    if (count > 1) {
      // A large import that does not fit must not use up what is left for others.
      const used = Number(this.db.all("SELECT count FROM rates WHERE key = ? AND since > ?", key, now - rule.ms)[0]?.count ?? 0);
      if (used + count > rule.count) fail("too_many", `This counts as ${count} writes, one for every ${PAGE_MAX} rows. Writes are limited to ${limit}, and ${used} are used`, "Try again later, split the file, or ask the person to raise the limit.");
    }
    const row = this.db.all(
      `INSERT INTO rates(key,since,count) VALUES(?1,?2,?4) ON CONFLICT(key) DO UPDATE SET
        count = CASE WHEN since <= ?2 - ?3 THEN ?4 ELSE count + ?4 END, since = CASE WHEN since <= ?2 - ?3 THEN ?2 ELSE since END
       RETURNING count, since`,
      key, now, rule.ms, count,
    )[0]!;
    if (Number(row.count) > rule.count) {
      const wait = Math.ceil((Number(row.since) + rule.ms - now) / 1000);
      // A visitor sees this on a form, so it says when to try again.
      const say = { entry: "tooOften", values: { n: wait } };
      if (actor.kind === "public") fail("too_many", voice(actor.lang).t("tooOften", { n: wait }), `Try again in ${wait} seconds.`, undefined, say);
      fail("too_many", `Writes are limited to ${limit}`, `Try again in ${wait} seconds.${agent ? " Check with the person whether you are repeating yourself. To create many records, send up to 500 at once in records." : ""}`, undefined, say);
    }
  }

  /** The changes shown in a request: only what changed, before and after. */
  private previewOf(tx: Tx): Data[] {
    const entries = changesOf(tx);
    const titles = this.titlesOf(null, entries.map((e) => ({ collection: e.collection, data: e.after ?? e.before ?? {} })));
    return [
      ...tx.notes,
      ...tx.shown,
      ...(tx.still.size ? [{ stillBroken: this.stillNamed([...tx.still.values()]) }] : []),
      ...entries.map((e, i) => {
        const changed = differing(e.before, e.after);
        const pick = (d: Data | null) => (d ? Object.fromEntries(changed.map((n) => [n, d[n] ?? null])) : null);
        return {
          collection: e.collection,
          record: e.record,
          kind: !e.before ? "create" : !e.after ? "delete" : "update",
          title: titles[i],
          before: pick(e.before),
          after: pick(e.after),
        };
      }),
    ];
  }

  private stillNamed(list: { collection: string; id: string; message: string }[]): Data[] {
    const rows = new Map(list.map(({ collection, id }) => [`${collection}/${id}`, { collection, data: this.raw(collection, id)?.data ?? {} }]));
    const titles = new Map(this.titlesOf(null, [...rows.values()]).map((title, i) => [[...rows.keys()][i]!, title]));
    return list.map((one) => ({ ...one, title: titles.get(`${one.collection}/${one.id}`) }));
  }

  /** The answer an action would give. */
  private answerFor({ actor, op, answer }: Tx, waits?: Set<string>): Data {
    const may = this.ahead(actor, waits);
    const told = answer && (may ? Object.fromEntries(Object.entries(answer).filter(([key]) => may.answer(op.slice(4), key))) : answer);
    return told && (Object.keys(told).length || !may) ? { answer: told } : {};
  }

  /** What it wrote that looks like something else. While it waits, only what they saw before, and by nothing they may not know yet. */
  private similarFor({ actor, similar, entries }: Tx, waits?: Set<string>): Data {
    const may = this.ahead(actor, waits);
    if (!may || !similar?.similar) return similar ?? {};
    const known = (similar.similar as { collection: string; record: string; like: string; same: string[] }[]).flatMap((one) => {
      const same = one.same.filter((f) => may.field(one.collection, f, !entries.get(`${one.collection}/${one.record}`)?.before));
      return same.length ? [{ ...one, same, id: one.like }] : [];
    });
    const list = this.stillSeen(actor, known).map(({ id: _, ...one }) => one);
    return list.length ? { ...similar, similar: list } : {};
  }

  /** ran is given for what still waits for a person: the actions that ran in it. */
  private previewFor(actor: Actor, all: Data[], ran?: Set<string>): Data[] {
    const may = this.ahead(actor, ran);
    const changes = !may ? all : all.map((change) => {
      if (!change.collection) return change;
      const told = (data: unknown) => data && Object.fromEntries(Object.entries(data).filter(([name]) => may.field(String(change.collection), name, !change.before)));
      return { ...change, before: told(change.before), after: told(change.after) };
    });
    const seen = this.glimpse(actor, changes);
    const unseen = new Set<string>();
    return changes.flatMap((change, i): Data[] => {
      if (change.stillBroken) {
        const list = this.stillSeen(actor, change.stillBroken as { collection: string; id: string }[]);
        return list.length ? [{ stillBroken: list }] : [];
      }
      if (!change.collection) return [change];
      const part = seen[i];
      // A collection they have nothing to do with is not there for them, so it is not named either.
      const known = this.blueprint.collections[String(change.collection)] && (["read", "create", "update", "delete"] as const).some((v) => this.grants(actor, String(change.collection), v).length);
      if (!part) {
        // That there is more is said once. How many they are would tell of records nobody showed them.
        const more = { ...(known ? { collection: change.collection } : {}), kind: change.kind, before: null, after: null };
        const said = JSON.stringify(more);
        return unseen.has(said) ? [] : (unseen.add(said), [more]);
      }
      return [{ ...change, title: part.title, before: part.before, after: part.after }];
    });
  }

  /**
   * What someone sees of changes to records, whether they are in the journal, waiting to be approved, prepared, or just tried. Every
   * answer that tells of a change gets it here, so that none can show more than the reader may read. null stands for a change they do
   * not hear of. stored says that the changes have happened, rather than being planned.
   */
  private glimpse(actor: Actor, changes: Data[], stored = false, counts?: (i: number) => boolean): (Glimpse | null)[] {
    const all = this.runsWorkspace(actor);
    const seen = all ? null : this.seenIn(actor, changes, stored);
    // A planned change holds only what changes, and the record is called by all of it.
    const whole = new Map<string, Data>();
    const parts = stored ? [] : changes.filter((c, i) => c.before && c.after && this.blueprint.collections[String(c.collection)] && (!seen || seen.has(i)));
    for (const collection of new Set(parts.map((c) => String(c.collection))))
      for (const { id, data } of this.rowsFor(null, collection, parts.filter((c) => c.collection === collection).map((c) => String(c.record)))) whole.set(id, data);
    const titles = this.titlesOf(actor, changes.map((c, i) => ({ collection: seen && !seen.has(i) ? "" : String(c.collection), may: seen?.get(i), data: { ...whole.get(String(c.record)), ...((c.after ?? c.before) as Data | null) } })));
    const back = stored ? null : this.reads.back(changes);
    const shows = counts ?? ((i: number) => stored || !!changes[i]!.before || back!.has(i));
    return changes.map((c, i) => {
      if (seen && !seen.has(i)) return null;
      const may = seen ? seen.get(i)! : null;
      const pick = (d: unknown) => (d ? (may ? Object.fromEntries(Object.entries(d as Data).filter(([n]) => may.has(n))) : (d as Data)) : null);
      const [before, after] = [pick(c.before), pick(c.after)];
      const changed = differing(before, after);
      // What was written about a change can tell what the hidden part of it was.
      const partly = !!may && differing(c.before as Data | null, c.after as Data | null).some((n) => !may.has(n));
      if (stored && partly && before && after && !changed.length) return null;
      if (c.collection && shows(i) && Object.keys(before ?? after ?? {}).length) this.reads.gave(String(c.collection), [c.record]);
      return { before, after, changed, partly, title: titles[i]!, reason: partly ? null : ((c.reason as string | null | undefined) ?? null) };
    });
  }

  /** Which of the changes are about records this reader may see, as they are now, or for new ones, as they will be, and which fields of each. */
  private seenIn(actor: Actor, changes: Data[], stored = false): Map<number, Set<string>> {
    const seen = new Map<number, Set<string>>();
    const wanted = new Map<string, number[]>();
    changes.forEach((c, i) => {
      if (!c.collection) return;
      const sight = this.blueprint.collections[String(c.collection)] && this.sight(actor, String(c.collection));
      if (sight && !sight.where) seen.set(i, this.everywhere(actor, String(c.collection)));
      if (sight && (sight.where || sight.shows.size)) wanted.set(String(c.collection), [...(wanted.get(String(c.collection)) ?? []), i]);
    });
    for (const [collection, list] of wanted) {
      const [always, some] = [this.everywhere(actor, collection), [...this.readable(actor, collection)]];
      for (const fresh of [false, true]) {
        const those = list.filter((i) => (!stored && !changes[i]!.before) === fresh);
        if (!those.length) continue;
        const params = new Params();
        const now = this.clock();
        const [at, by] = [now.toISOString(), actor.id];
        const from = fresh
          ? `(SELECT json_extract(j.value,'$.id') AS id, 1 AS version, ${params.add(at)} AS created_at, ${params.add(by)} AS created_by, ${params.add(at)} AS updated_at, ${params.add(by)} AS updated_by, NULL AS deleted_at, json_extract(j.value,'$.data') AS data FROM ${params.each(those.map((i) => ({ id: changes[i]!.record, data: changes[i]!.after ?? {} })))} j) r WHERE 1`
          : `${table(collection)} r WHERE r.deleted_at IS NULL AND r.id IN (SELECT value FROM ${params.each(those.map((i) => changes[i]!.record))})`;
        const policy = this.policy(actor, collection, "r", params, now, undefined, undefined, fresh);
        const shows = this.showsIn(actor, params, now, fresh);
        const whens = new Map(some.filter((f) => !always.has(f)).map((f) => [f, shows(collection, "r", f)!]));
        const conditions = [...new Set(whens.values())];
        const ask = () => this.query(`SELECT r.id AS id${conditions.map((when, i) => `, (${when}) AS p${i}`).join("")} FROM ${from}${policy ? ` AND (${policy})` : ""}`, params);
        const found = new Map((fresh ? ask() : this.ofIds(collection, those.map((i) => String(changes[i]!.record)), ask)).map((r) => [r.id, r]));
        for (const i of those) {
          const row = found.get(String(changes[i]!.record));
          if (row) seen.set(i, conditions.length ? new Set(some.filter((f) => always.has(f) || row[`p${conditions.indexOf(whens.get(f)!)}`] === 1)) : always);
        }
      }
    }
    return seen;
  }

  /** Names for the ids in the changes. Nobody can decide on an id alone. With reader, only what they may read anyway. */
  private namesIn(changes: Data[], reader?: Actor): Record<string, string> {
    const names: Record<string, string> = {};
    const wanted = new Map<string, Set<string>>();
    const look = (fields: Record<string, Field>, data: Data) => {
      for (const [name, value] of Object.entries(data)) {
        const field = fields[name];
        if (field?.type === "list" && Array.isArray(value)) for (const item of value) look(field.fields, item as Data);
        if (field?.type !== "ref" || !this.blueprint.collections[field.to]) continue;
        const ids = wanted.get(field.to) ?? new Set();
        for (const id of [value ?? []].flat() as string[]) ids.add(id);
        wanted.set(field.to, ids);
      }
    };
    for (const c of changes)
      for (const side of [c.before, c.after])
        if (side && typeof c.collection === "string") look(this.blueprint.collections[c.collection]?.fields ?? {}, side as Data);
    for (const [to, ids] of wanted) {
      const limited = reader && !this.runsWorkspace(reader) ? reader : null;
      if (limited && !this.sight(limited, to)) continue;
      const rows = this.rowsFor(limited, to, [...ids]);
      // What is only planned to be made is not there yet. The changes say what it will be.
      const there = new Set(rows.map((row) => row.id));
      for (const c of changes) if (c.collection === to && !c.before && c.after && ids.has(String(c.record)) && !there.has(String(c.record))) rows.push({ id: String(c.record), data: c.after as Data });
      const titles = this.titlesOf(limited, rows.map(({ data }) => ({ collection: to, data, ...(limited ? { may: new Set(Object.keys(data)) } : {}) })));
      rows.forEach((row, i) => { if (titles[i] || !limited) names[row.id] = titles[i] || row.id; });
    }
    return names;
  }

  /**
   * What records are called, wherever they are named. One that goes by another, such as a meal by the stay and that by its guest, is followed there, all of
   * a step in one question. For a reader, only from what they may read, there too: in may, or else what they read in every record. null is for the workspace
   * itself.
   */
  private titlesOf(reader: Actor | null, list: { collection: string; data: Data; may?: Set<string> | undefined }[]): string[] {
    const limited = reader && !this.runsWorkspace(reader) ? reader : null;
    const may = new Map<string, Set<string>>();
    const seen = (collection: string) => {
      if (!limited || !this.blueprint.collections[collection]) return undefined;
      if (!may.has(collection)) may.set(collection, this.everywhere(limited, collection));
      return may.get(collection);
    };
    const titles = list.map(() => "");
    let here = list.map(({ collection, data, may: own }, i) => ({ i, collection, data, own }));
    for (let far = 0; here.length; far++) {
      const wanted = new Map<string, Map<string, number[]>>();
      for (const { i, collection, data, own } of here) {
        const { text, to, id } = this.nameIn(collection, data, (limited && own) || seen(collection));
        // What was found on the way stays, in case there is nothing where it leads.
        if (text) titles[i] = text;
        if (!to || far === TITLE_STEPS || (limited && !this.sight(limited, to))) continue;
        const of = wanted.get(to) ?? new Map<string, number[]>();
        of.set(id!, [...(of.get(id!) ?? []), i]);
        wanted.set(to, of);
      }
      here = [...wanted].flatMap(([to, of]) => this.rowsFor(limited, to, [...of.keys()]).flatMap((row) => of.get(row.id)!.map((i) => ({ i, collection: to, data: row.data, own: limited ? new Set(Object.keys(row.data)) : undefined }))));
    }
    return titles;
  }

  /** Rows of these ids, to say more about something else. That is not worth a refusal, so whoever cannot wait for the archive goes without. */
  private ofIds = (collection: string, ids: string[], ask: () => SqlRow[]) => (this.stacks.waits ? this.cold.reach(collection, () => [{ field: "id", op: "==", values: ids }], ask) : ask());

  /** Records by their ids, deleted ones too. For a reader, only those they may see, and of each what they may read. */
  private rowsFor(limited: Actor | null, collection: string, ids: string[]): { id: string; data: Data }[] {
    const params = new Params();
    const where = `r.id IN (SELECT value FROM ${params.each(ids)})`;
    const now = this.clock();
    const policy = limited && this.policy(limited, collection, "r", params, now);
    const shows = limited && this.showsIn(limited, params, now);
    const may = limited && [...this.readable(limited, collection)].filter((f) => !isSystemField(f)).map((f) => [f, shows!(collection, "r", f)] as const);
    const conditions = [...new Set((may ?? []).flatMap(([, when]) => when ?? []))];
    const part = (row: SqlRow, data: Data): Data => (may ? Object.fromEntries(may.flatMap(([f, when]) => (Object.hasOwn(data, f) && (when === null || row[`p${conditions.indexOf(when)}`] === 1) ? [[f, data[f]]] : []))) : data);
    return this.ofIds(collection, ids, () => this.query(`SELECT r.id AS id, r.data AS data${conditions.map((when, i) => `, (${when}) AS p${i}`).join("")} FROM ${table(collection)} r WHERE ${where}${limited ? ` AND r.deleted_at IS NULL${policy ? ` AND (${policy})` : ""}` : ""}`, params))
      .map((row) => ({ id: String(row.id), data: part(row, JSON.parse(String(row.data)) as Data) }));
  }

  /**
   * What names a record: the field its collection says, or else the first text or reference. Of a text below a reference, only one the record cannot be
   * without counts: a remark says less than what the record belongs to. With to, the name is that of another record, and text what it is without one.
   */
  private nameIn(collection: string, data: Data, may: Set<string> | undefined): { text: string; to?: string; id?: string } {
    const def = this.blueprint.collections[collection];
    if (!def) return { text: "" };
    const filled = Object.entries(def.fields).filter(([n, f]) => typeof data[n] === "string" && data[n] && (may?.has(n) ?? true) && (f.type === "text" || (f.type === "ref" && !f.multiple && !!this.blueprint.collections[f.to])));
    const texts = filled.filter(([, f]) => f.type === "text");
    const short = (name: string | undefined) => (name ? String(data[name]).slice(0, 80) : "");
    const best = filled.find(([n]) => n === def.title) ?? (filled[0]?.[1].type === "ref" ? texts.find(([, f]) => f.required) : undefined) ?? filled[0];
    if (best?.[1].type === "ref") return { text: short(texts[0]?.[0]), to: best[1].to, id: String(data[best[0]]) };
    return { text: short(best?.[0]) };
  }

  // ---- Writing: one record ----

  private put(tx: Tx, collection: string, id: string, before: Row | null, after: Data | null): number {
    const live = before && !before.deletedAt ? before.data : null;
    const key = `${collection}/${id}`;
    const known = tx.entries.get(key);
    const at = tx.now.toISOString();
    tx.subjects.add(collection);
    const uses = after ? this.shelf.usedIn(collection, after) : [];
    const use = () => {
      if (before || uses.length) this.shelf.use(collection, id, uses, at, { by: tx.author ? [tx.actor, tx.author] : [tx.actor], again: tx.op === "undo" || tx.op === "restore" });
    };
    if (!known && before && live && after && !isChange({ before: live, after })) {
      use();
      return before.version;
    }
    // Whatever is written is in the database, so that everything after this finds it.
    if (before) this.cold.back(collection, [id]);
    const version = known?.version ?? (before?.version ?? 0) + 1;
    if (before && !tx.was.has(key)) tx.was.set(key, before);
    const def = this.blueprint.collections[collection];
    const speaks = spelled(def);
    const said = speaks && after ? spell(def, after) : null;
    this.db.all(
      `INSERT INTO ${table(collection)}(id,version,created_at,created_by,updated_at,updated_by,deleted_at,data${speaks ? ",plain" : ""}) VALUES(?,?,?,?,?,?,?,?${speaks ? ",?" : ""})
       ON CONFLICT(id) DO UPDATE SET version=excluded.version, updated_at=excluded.updated_at,
         updated_by=excluded.updated_by, deleted_at=excluded.deleted_at, data=excluded.data${speaks ? ", plain=excluded.plain" : ""}`,
      id, version, at, tx.actor.id, at, tx.actor.id, after ? null : at, JSON.stringify(after ?? before?.data ?? {}), ...(speaks ? [said?.plain ?? null] : []),
    );
    indexRecord(this.db, def, collection, id, live, after, said?.text ?? null);
    tx.entries.set(key, { collection, record: id, version, before: known ? known.before : live, after });
    tx.fresh.add(key);
    tx.unjudged.add(key);
    tx.loose.push({ key, before: live });
    use();
    return version;
  }

  /** Points records of a collection to others, as put() would, but all in one statement: a price entered late concerns hundreds. */
  private repoint(tx: Tx, collection: string, field: string, moves: { id: string; to: string | null }[]) {
    const at = tx.now.toISOString();
    const missing = moves.filter(({ id }) => !tx.entries.has(`${collection}/${id}`)).map(({ id }) => id);
    const rows = new Map(!missing.length ? [] : this.db.all(`SELECT ${needsOf([])} FROM ${table(collection)} r WHERE r.id IN (SELECT value FROM json_each(?))`, JSON.stringify(missing)).map((r) => [String(r.id), rowOf(r)]));
    tx.subjects.add(collection);
    const written = moves.map(({ id, to }) => {
      const key = `${collection}/${id}`;
      const known = tx.entries.get(key);
      const row = rows.get(id);
      const live = known ? known.after! : row!.data;
      const { [field]: _, ...rest } = live;
      const after: Data = to === null ? rest : { ...rest, [field]: to };
      const version = known?.version ?? row!.version + 1;
      if (row && !tx.was.has(key)) tx.was.set(key, row);
      tx.entries.set(key, { collection, record: id, version, before: known ? known.before : live, after });
      tx.fresh.add(key);
      tx.unjudged.add(key);
      tx.loose.push({ key, before: live });
      return [id, version, to];
    });
    for (let i = 0; i < written.length; i += PAGE_MAX)
      this.db.all(
        `UPDATE ${table(collection)} SET version = j.value->>1, updated_at = ?1, updated_by = ?2, data = iif(j.value->>2 IS NULL, json_remove(data,'$.${field}'), json_set(data,'$.${field}',j.value->>2)) FROM json_each(?3) j WHERE ${table(collection)}.id = j.value->>0`,
        at, tx.actor.id, JSON.stringify(written.slice(i, i + PAGE_MAX)));
  }

  /** Makes a record with the rights of the blueprint, for a step or a link. */
  private make(tx: Tx, collection: string, data: Data): string {
    const id = newId(collection.slice(0, 4).replace(/_/g, ""), tx.now.getTime());
    this.put(tx, collection, id, null, this.filled(tx, this.collection(collection).fields, data, { collection }, this.lookup(null), "notCreated"));
    return id;
  }

  private lookup(actor: Actor | null): Lookup {
    const exists = (sql: string, ...params: SqlValue[]) => this.db.all(sql, ...params).length > 0;
    // Hundreds of records often point at the same few.
    const found = new Set<string>();
    const speak = voiceOf(actor);
    return {
      zone: this.zone,
      speak,
      record: (to, id) => {
        const key = `${to}/${id}`;
        const there = found.has(key) || (actor && !this.runsWorkspace(actor)
          ? this.visible(actor, to, id) !== null
          : exists(`SELECT 1 FROM ${table(to)} WHERE id = ? AND deleted_at IS NULL`, id));
        if (there) found.add(key);
        return there;
      },
      member: (id) => exists("SELECT 1 FROM members WHERE id = ?", id),
      file: (id, accept) => {
        const file = this.db.all("SELECT type, name, by FROM files WHERE id = ? AND gone = 0", id)[0];
        if (!file || (actor && !this.shelf.canOpen(actor, id))) return speak.t("noFile", { id });
        const type = String(file.type);
        const ok = !accept?.length || accept.some((a) =>
          a.startsWith(".") ? String(file.name).toLowerCase().endsWith(a.toLowerCase())
          : a.endsWith("/*") ? type.startsWith(a.slice(0, -1)) : a === type);
        return ok ? null : speak.t("badFileType", { accept: accept!.join(", "), type });
      },
    };
  }

  private checked(fields: Record<string, Field>, data: Data, look: Lookup, what: "notCreated" | "notChanged" | "badInput", lookFor?: (name: string) => Lookup): Data {
    const { t } = look.speak!;
    const problems: Problem[] = [];
    const clean = checkRecord(fields, data, look, problems, "", lookFor);
    if (problems.length) {
      const list = problems.slice(0, 3).map((p) => `${fields[p.field]?.label ?? p.field}: ${p.message}`).join(" / ");
      fail("invalid", t("because", { what: t(what), problems: list }), "Fix the fields in details.", problems, { words: t("because", { what: t(what), problems: list }), lang: look.speak!.lang });
    }
    return clean;
  }

  /**
   * Checks only the fields that were sent. The rest passes as it is, even when the writer cannot see what it refers to.
   * Values of fields removed from the blueprint are kept, just not shown.
   */
  private store(tx: Tx, collection: string, before: Row, changes: Data, look: Lookup): number {
    return this.put(tx, collection, before.id, before, { ...before.data, ...this.cleaned(collection, changes, look) });
  }

  private cleaned(collection: string, changes: Data, look: Lookup): Data {
    const fields = Object.fromEntries(
      Object.entries(this.collection(collection).fields).map(([name, f]) => [name, name in changes ? f : ({ ...f, required: false } as Field)]),
    );
    return this.checked(fields, changes, look, "notChanged");
  }

  /**
   * What was sent, checked with the rights of the one who sent it, and the defaults for the rest. Those the workspace chose itself, so a default
   * may point to what this person cannot see, such as the series their number comes from.
   */
  private filled(tx: Tx, fields: Record<string, Field>, data: Data, on: { collection: string; id?: string } | null, look: Lookup, what: "notCreated" | "badInput"): Data {
    const all = this.withDefaults(tx, fields, data, on);
    const own = { ...this.lookup(null), speak: look.speak! };
    return this.checked(fields, all, look, what, (name) => (data[name] === undefined ? own : look));
  }

  /**
   * Fills in what was left out. A default of a record may use its other fields, to keep a value as it was at that moment,
   * such as the price on the day of the order. A default of an input may use the record the action is on.
   */
  private withDefaults(tx: Tx, fields: Record<string, Field>, data: Data, on: { collection: string; id?: string } | null): Data {
    const out = { ...data };
    // Defaults look at the others as they will be stored: a time by the clock of the workspace is a moment by then, and "3" from a form a number.
    const seen: Data = {};
    const settle = (name: string) => {
      const problems: Problem[] = [];
      const value = fields[name] ? fieldValue(fields[name], out[name], { zone: this.zone }, name, problems) : out[name];
      seen[name] = problems.length ? out[name] : value;
    };
    const vars = { actor: actorVar(tx.actor), ...(on?.id ? { target: { kind: "row", collection: on.collection, id: on.id } as Var } : {}) };
    const make = (params: Params) => scope({ blueprint: this.blueprint, params, now: tx.now, vars, ...(on ? { row: { collection: on.collection, alias: "r" } } : {}) });
    const later: [string, Field, string][] = [];
    const own = on && !on.id ? Object.keys(this.collection(on.collection).fields) : [];
    for (const [name, field] of Object.entries(fields)) {
      if (out[name] !== undefined || field.default === undefined) continue;
      if (!isExpression(field.default)) out[name] = field.default;
      else later.push([name, field, field.default.slice(1)]);
    }
    // Joined from parts that are all empty, a time is empty too.
    const made = (field: Field, value: SqlValue | undefined) => (["date", "datetime"].includes(field.type) && typeof value === "string" && !value.trim() ? null : fromSql(field, value));
    const words = (source: string) => new Set(source.replace(/'[^']*'|"[^"]*"/g, "").match(/[A-Za-z_]\w*/g));
    // Where a default reads something through a link, that is found first, though the record is not stored yet.
    const linked = own.filter((name) => isFound(fields[name]) && later.some(([, , e]) => words(e).has(name)));
    const [plain, needy] = [later.filter(([, , e]) => !own.some((f) => words(e).has(f))), later.filter(([, , e]) => own.some((f) => words(e).has(f)))];
    const record = on?.id ? { collection: on.collection, id: on.id } : undefined;
    this.evaluate(plain.map(([, , e]) => e), make, record).forEach((value, i) => (out[plain[i]![0]] = made(plain[i]![1], value)));
    // One after another, and first the ones that others use, wherever they stand in the blueprint.
    needy.push(...linked.map((name): (typeof needy)[number] => [name, fields[name]!, (fields[name] as { match: string }).match]));
    const line: typeof needy = [];
    const met = new Set<string>();
    const visit = (one: (typeof needy)[number]) => {
      if (met.has(one[0])) return;
      met.add(one[0]);
      const used = words(one[2]);
      for (const other of needy) if (used.has(other[0])) visit(other);
      line.push(one);
    };
    needy.forEach(visit);
    if (line.length) Object.keys(out).forEach(settle);
    for (const [name, field, source] of line) {
      if (isFound(field)) {
        seen[name] = this.links.preset(tx, on!.collection, name, { data: seen, at: tx.now.toISOString(), by: tx.actor.id });
        continue;
      }
      out[name] = made(field, this.evaluate([source], make, { data: seen, at: tx.now.toISOString(), by: tx.actor.id })[0]);
      settle(name);
    }
    return out;
  }

  /** Those that let the caller write all these fields directly. */
  private writable(actor: Actor, collection: string, grants: Grant[], data: Data): Grant[] {
    const fields = this.collection(collection).fields;
    const names = Object.keys(data);
    const may = grants.filter((g) => !g.fields || names.every((n) => g.fields!.includes(n)));
    for (const name of names) {
      const field = Object.hasOwn(fields, name) ? fields[name] : undefined;
      if (!may.length && !grants.some((g) => g.fields!.includes(name)))
        fail("forbidden", `You may not write ${name}`, `You can write: ${[...new Set(grants.flatMap((g) => g.fields!))].filter((f) => Object.hasOwn(fields, f) && isOpen(fields[f]!)).join(", ")}`);
      if (field?.locked) {
        const actions = Object.entries(this.blueprint.actions ?? {})
          .filter(([a, def]) => this.runGrants(actor, a).length && def.steps.some((s) => s.set && name in s.set && (s.create === collection || (def.on === collection && !s.create && !s.update))))
          .map(([a]) => a);
        fail("forbidden", `${name} cannot be changed directly, only by an action`, actions.length ? `Actions you can use: ${actions.join(", ")}` : undefined);
      }
    }
    if (!may.length) fail("forbidden", `You may not write ${names.join(", ")} together`, "None of your roles allows all of them. Write what goes with each role by itself.");
    return may;
  }

  /** Applies row conditions and confirmations to the record as it will be. */
  private enforce(tx: Tx, collection: string, id: string, verb: Verb, given: Grant[]) {
    const make = this.over(collection, tx.now, { actor: actorVar(tx.actor) });
    if (given.some((g) => g.where)) this.links.follow(tx);
    const grants = this.fitting(given, make, { collection, id });
    if (!grants.length) {
      if (verb === "create") fail("forbidden", `You may not create this in ${collection}`);
      fail("not_found", `There is no "${id}" in ${collection}`);
    }
    // Something the change sets off can still fill in what the condition looks at. Of what is deleted, nothing is left to look at then.
    const judge = () => this.maybeAsk(tx, grants.map((g) => g.ask), this.collection(collection).approver, `${verb} in ${collection}`, make, { collection, id, was: tx.entries.get(`${collection}/${id}`)?.before ?? null });
    if (verb === "delete") judge();
    else if (grants.every((g) => g.ask))
      tx.last.push(() => {
        const change = tx.entries.get(`${collection}/${id}`);
        if (change && isChange(change)) judge();
      });
  }

  /** asks is what each of those who allow it says about asking. One that does not ask is enough. */
  private maybeAsk(tx: Tx, asks: Grant["ask"][], approver: string | undefined, what: string, make: (p: Params) => Scope, record?: { collection: string; id: string; was?: Data | null }) {
    const [ask] = asks;
    if (!ask || asks.some((a) => !a) || tx.approver) return;
    const { was: _, ...asItIs } = record ?? { collection: "", id: "" };
    // When the condition cannot be computed, ask a person.
    if (this.evaluate(asks.filter((a) => typeof a === "string"), make, record && asItIs).includes(0)) return;
    tx.asks.push({ why: typeof ask === "string" ? `${what} (${ask})` : what, ...(approver ? { by: this.approverOf(approver, tx.actor, make, record) } : {}) });
  }

  /**
   * Who alone may approve besides the owner, going by the record as it was: a change does not choose who decides about it. Of several, one is enough. null
   * when nobody is there, or only the one who asks: nobody approves their own.
   */
  private approverOf(approver: string, asker: Actor, make: (p: Params) => Scope, record?: Subject): Need["by"] {
    return this.unless(asker, isExpression(approver) ? this.evaluate([this.whom(approver)], make, record)[0] : this.nameOf(approver));
  }

  private unless = (asker: Actor, by: SqlValue | string[] | undefined): NonNullable<Need["by"]> | null => {
    const them = idsIn(by).filter((who) => this.peopleOf([who]).some((p) => p.id !== asker.id));
    return them.length > 1 ? them : (them[0] ?? null);
  };

  private nameOf = (name: string) => roleOrMember(this.blueprint, name);
  private whom = (expression: string) => namesTurned(expression.slice(1), this.nameOf);

  /** The people that ids of members, or what roleOrMember() gives, stand for, each once. */
  private peopleOf(who: string[]): { id: string; phone: boolean }[] {
    const [roles, ids] = [who.filter((w) => w.startsWith(ROLE)).map((w) => w.slice(ROLE.length)), who.filter((w) => !w.startsWith(ROLE))];
    return this.people.among(ids, roles);
  }

  private createOne(tx: Tx, collection: string, data: Data, look = this.lookup(tx.actor), id = newId(collection.slice(0, 4).replace(/_/g, ""), tx.now.getTime())): string {
    const grants = this.writable(tx.actor, collection, this.need(tx.actor, collection, "create"), tx.fills?.length ? Object.fromEntries(Object.entries(data).filter(([n]) => !tx.fills!.includes(n))) : data);
    const fields = this.collection(collection).fields;
    const clean = this.filled(tx, fields, data, { collection }, look, "notCreated");
    this.put(tx, collection, id, null, clean);
    this.enforce(tx, collection, id, "create", grants);
    return id;
  }

  /** Returns the record as written. Someone who cannot read it, such as a public form, only gets the id. */
  private after(actor: Actor, collection: string, id: string): Record_ {
    const record = this.visible(actor, collection, id) ?? { id };
    this.reads.handed(collection, [record]);
    return record;
  }

  /** Ends a write, with all it set off. Only then is there an answer, so that it tells how things ended up. */
  private concluded(tx: Tx, reply: Reply) {
    const around = this.settle(tx);
    if (tx.basis) this.requests.assertSame(tx.basis, tx);
    tx.similar = this.similar.told(tx);
    const sent = tx.told.filter((n) => n.sent).map(({ member, state }) => ({ member, state }));
    return { result: { ...(typeof reply === "function" ? reply() : reply), ...(sent.length && this.runsWorkspace(tx.actor) ? { told: sent } : {}), ...this.stayedFor(tx), ...this.since.beside(tx), ...this.stillFor(tx), ...tx.similar } as Data, around };
  }

  /** Closed records that show something this changed, for those who may read them. They stay as they were, and whoever corrects a price may not expect it. */
  private stayedFor(tx: Tx): Data {
    const seen: Places = new Map();
    for (const [place, ids] of tx.op === "undo" ? [] : tx.stayed) {
      const [collection, field] = place.split(".") as [string, string];
      // Which records hang on something tells what is in them.
      if (this.everywhere(tx.actor, collection).has(field)) add(seen, collection, ids);
      else if (this.readable(tx.actor, collection).has(field)) add(seen, collection, new Set([...ids].slice(0, PAGE_MAX).filter((id) => this.sees(tx.actor, collection, id).has(field))));
    }
    const stayed = [...seen].flatMap(([collection, all]) => {
      const some = [...all].slice(0, PAGE_MAX);
      const ids = this.select(tx.actor, collection, (p) => ({ where: `r.id IN (SELECT value FROM ${p.each(some)})`, ids: some }), { only: [] }).map((r) => r.id);
      return ids.length ? [{ collection, records: this.runsWorkspace(tx.actor) ? all.size : ids.length, ids: ids.slice(0, STAYED_SHOWN) }] : [];
    });
    return stayed.length ? { stayed, aboutStayed: "These are closed, so they go on showing what they showed." } : {};
  }

  create(actor: Actor, input: Data, options: WriteOptions) {
    const { collection, data, records } = input as { collection: string; data?: Data; records?: Data[] };
    if (!data === !records) fail("invalid", "Send either data or records");
    if (records && (!records.length || records.length > PAGE_MAX)) fail("invalid", `records takes 1 to ${PAGE_MAX} items`);
    return this.write(actor, "create", input, options, (tx) => {
      if (data) {
        const id = this.createOne(tx, collection, data);
        // Whoever makes a record knows what is in it.
        return () => ({ record: this.visible(actor, collection, id) ?? { id } });
      }
      const look = this.lookup(actor);
      const ids = this.each(records!, (r) => this.createOne(tx, collection, r, look));
      return { created: ids.length, ids };
    });
  }

  /** All of them or none. A refusal says which one it was. */
  private each<T, R>(items: T[], run: (item: T) => R): R[] {
    return items.map((item, i) => {
      try {
        return run(item);
      } catch (e) {
        if (e instanceof ObantoError && items.length > 1) return fail(e.code, `Item ${i + 1}: ${e.message}`, `${e.hint ? `${e.hint} ` : ""}Nothing was saved.`, e.details, e.say);
        throw e;
      }
    });
  }

  /** Whoever cannot see a record is not told that it exists. Whoever can hears why they may not change it. */
  private outOfReach(actor: Actor, collection: string, id: string, grants: Grant[]): never {
    if (id && this.visible(actor, collection, id)) return fail("forbidden", `You may not do this with "${id}" as it is now`, `Your role can when: ${[...new Set(grants.map((g) => g.where))].join(", or when: ")}`);
    return fail("not_found", `There is no "${id}" in ${collection}`);
  }

  /** Fetches the record to change or delete, and which of the permissions hold for it. */
  private target(tx: Tx, collection: string, id: string, version: unknown, given: Grant[]): { row: Row; grants: Grant[] } {
    const row = this.raw(collection, id);
    const make = this.over(collection, tx.now, { actor: actorVar(tx.actor) });
    if (!row || row.deletedAt) return fail("not_found", `There is no "${id}" in ${collection}`);
    const grants = this.fitting(given, make, { collection, id });
    if (!grants.length) return this.outOfReach(tx.actor, collection, id, given);
    if (version !== undefined && version !== row.version)
      fail("conflict", `It changed after you read it (version is now ${row.version}${this.past.lastBy(collection, id)})`, "Read it again with get, look at your change, then send it.");
    return { row, grants };
  }

  update(actor: Actor, input: Data, options: WriteOptions) {
    const { collection, id, records } = input as { collection: string; id?: string; records?: unknown };
    if (!records === !id || !id !== !input.data) fail("invalid", "Send either id and data, or records");
    return this.write(actor, "update", input, options, (tx) => {
      const ids = this.change(tx, "update", input);
      return records ? { updated: ids.length } : () => ({ record: this.after(actor, collection, id!) });
    });
  }

  delete(actor: Actor, input: Data, options: WriteOptions) {
    if (!input.ids === !input.id) fail("invalid", "Send either id or ids");
    return this.write(actor, "delete", input, options, (tx) => {
      const ids = this.change(tx, "delete", input);
      return { deleted: input.ids ? ids.length : ids[0]! };
    });
  }

  /** Updates or deletes one record or several. Also how an approved request is carried out. */
  private change(tx: Tx, op: "update" | "delete", input: Data): string[] {
    const collection = input.collection as string;
    const may = this.need(tx.actor, collection, op);
    const items = ((input.records ?? (input.ids as string[] | undefined)?.map((id) => ({ id })) ?? [input]) as { id: string; version?: number; data?: Data }[]);
    if (!items.length || items.length > PAGE_MAX) fail("invalid", `One call takes 1 to ${PAGE_MAX} records`);
    const look = this.lookup(tx.actor);
    this.cold.back(collection, items.map((i) => String(i.id)));
    return this.each(items, ({ id, version, data, ...rest }) => {
      if (input.records && (typeof id !== "string" || !data || typeof data !== "object" || Array.isArray(data) || Object.keys(rest).length)) fail("invalid", "Each of records is { id, data } and may have version");
      const { row, grants: here } = this.target(tx, collection, id, op === "update" ? undefined : version, may);
      const grants = op === "update" ? this.writable(tx.actor, collection, here, data!) : here;
      if (op === "update") {
        const clean = this.cleaned(collection, data!, look);
        this.since.write(tx, collection, row, version, clean);
        this.put(tx, collection, id, row, { ...row.data, ...clean });
      }
      this.enforce(tx, collection, id, op, grants);
      if (op === "delete") this.put(tx, collection, id, row, null);
      return id;
    });
  }

  // ---- Writing: actions ----

  run(actor: Actor, input: Data, options: WriteOptions) {
    const { action, id, version } = input as { action: string; id?: string; version?: number };
    return this.write(actor, `run.${action}`, input, options, (tx) => {
      const grants = this.runGrants(actor, action);
      if (!grants.length) return fail("not_found", `There is no action "${action}"`, "Call describe to see the actions you can use.");
      return this.perform(tx, action, grants, id, version, (input.input as Data | undefined) ?? {});
    });
  }

  /** Runs actions the blueprint sets off beside something that is no change itself. All of them or none. Nobody is asked, and it is no write of theirs. */
  private aside(actor: Actor, op: string, reason: string | null, calls: (now: Date) => Call[]) {
    try {
      this.bearing((again) => this.db.tx(() => {
        const now = this.clock();
        const list = calls(now);
        if (!list.length) return;
        const tx = again(this.begin(actor, op, reason));
        for (const { action, id, input } of list) this.perform(tx, action, [{}], id, undefined, input);
        this.concluded(tx, {});
        if (tx.asks.length) fail("refused", `This would first need a person to approve: ${reasons(tx.asks).join(", ")}`);
        this.commit(tx);
      }));
    } catch (e) {
      this.forget();
      throw e;
    }
  }

  /** What a step repeats over, each as what item. stands for. Without each, once. */
  private itemsOf(each: Step["each"], action: Action, input: Data, make: (extra?: Record<string, Var>, row?: string) => (params: Params) => Scope, record?: { collection: string; id: string }): (Var | null)[] {
    if (!each) return [null];
    if (typeof each === "object") return this.matching(each.from, each.where, make({}, each.from), each.sort).map((id) => ({ kind: "row", collection: each.from, id }));
    const days = daysOf(each);
    const items = days ? this.datesOf(this.evaluate(days, make(), record), each) : this.linesOf(each, input, make, record);
    const fields = days ? DAY_FIELDS : listOf(this.blueprint, action, each)!.fields;
    return items.map((value) => ({ kind: "value", value, fields }));
  }

  /** Asks for records of a collection by a condition of the blueprint, those in the archive included. */
  private among<T>(collection: string, make: (params: Params) => Scope, ask: (params: Params, s: Scope, query: (sql: string) => SqlRow[]) => T): T {
    const params = new Params();
    const bounds: Bound[] = [];
    const s = { ...make(params), few: this.few, ...(this.cold.has(collection) ? { bounds: (b: Bound) => void bounds.push(b) } : {}) };
    return ask(params, s, (sql) => this.cold.reach(collection, () => this.cold.settle(bounds, params), () => this.query(sql, params)));
  }

  /** The records a step works on. Never only a part of them. */
  private matching(collection: string, where: string | undefined, make: (params: Params) => Scope, sort?: string): string[] {
    const ids = this.among(collection, make, (_, s, query) => query(`SELECT r.id FROM ${table(collection)} r WHERE r.deleted_at IS NULL${where ? ` AND (${condition(where, s)})` : ""} ORDER BY ${this.orderBy(collection, s, sort)} LIMIT ${STEP_MAX + 1}`));
    if (ids.length > STEP_MAX) fail("too_large", `One step can work on at most ${STEP_MAX} records of ${collection}`, "Do a part at a time, with a narrower where. What is already done should no longer match.");
    return ids.map((r) => String(r.id));
  }

  private linesOf(each: string, input: Data, make: () => (params: Params) => Scope, record?: { collection: string; id: string }): Data[] {
    const [from, name, further] = each.split(".");
    if (from === "input" && !further) return (input[name!] as Data[] | null) ?? [];
    const found = this.evaluate([each], make(), record)[0];
    return found == null ? [] : (JSON.parse(String(found)) as Data[]);
  }

  private perform(tx: Tx, name: string, rights: Grant[], id: string | undefined, version: unknown, given: Data): () => Data {
    const action = this.action(name);
    tx.subjects.add(name);
    this.links.follow(tx);
    const fields = action.input ?? {};
    const input = this.filled(tx, fields, given, action.on && id ? { collection: action.on, id } : null, { ...this.lookup(tx.actor), record: this.lookup(null).record! }, "badInput");
    const vars: Record<string, Var> = {
      actor: actorVar(tx.actor),
      input: { kind: "value", value: input, fields },
    };
    const on = action.on;
    let record: { collection: string; id: string } | undefined;
    if (on) {
      if (!id) return fail("invalid", `The action "${name}" needs the id of a record in ${on}`);
      // Row conditions here can also use input, so they apply here and not in target().
      this.target(tx, on, id, undefined, [{}]);
      record = { collection: on, id };
      vars.target = { kind: "row", collection: on, id };
    } else if (id !== undefined) fail("invalid", `The action "${name}" does not take an id`);
    const make = (extra: Record<string, Var> = {}, row = on) => (params: Params) =>
      scope({
        blueprint: this.blueprint, params, now: tx.now, vars: { ...vars, ...extra },
        ...(row ? { row: { collection: row, alias: "r" } } : {}),
      });
    const grants = this.fitting(rights, make(), record);
    if (!grants.length) return this.outOfReach(tx.actor, on!, id!, rights);
    if (record && version !== undefined) this.target(tx, record.collection, record.id, version, [{}]);
    for (const [i, rule] of (action.require ?? []).entries())
      if (!this.holds(rule.check, make(), record)) refuse(rule.message, this.quotes(tx.actor, `actions.${name}.require[${i}].check`) ? `Condition: ${rule.check}` : undefined);
    this.maybeAsk(tx, grants.map((g) => g.ask), action.approver, action.label ?? name, make(), record);
    // A confirmation on the action itself applies to banto too. Someone who may approve it is not asked again.
    if (action.ask && !this.requests.exempt(tx.actor, name, action.approver))
      this.maybeAsk(tx, [action.ask], action.approver, action.label ?? name, make(), record);

    const made: Record<string, Data> = {};
    const steps = action.steps;
    const work = (step: Step, i: number) => {
      for (const item of this.itemsOf(step.each, action, input, make, record)) {
        const extra: Record<string, Var> = item ? { item } : {};
        if (step.if && !this.holds(step.if, make(extra), record)) {
          // Later steps find its name empty, as after a find without a result.
          if (step.as && !Object.hasOwn(vars, step.as)) vars[step.as] = { kind: "row", collection: (step.create ?? step.find)!, id: null };
          continue;
        }
        if (step.tell) {
          this.notify(tx, name, step, make, extra, record);
          continue;
        }
        this.step(tx, step, i, `actions.${name}.steps[${i}]`, record, make, extra, (as, collection, created) => {
          vars[as] = { kind: "row", collection, id: created };
          if (step.find || created === null) return;
          // Whether it was there before is not for everyone to hear.
          if (!step.unless || this.visible(tx.actor, collection, created)) made[as] = { collection, id: created };
        });
      }
    };
    steps.forEach((step, i) => {
      // A notice at the end tells how things ended up. One before another change tells how they were.
      if (step.tell && steps.slice(i).every((s) => s.tell)) tx.last.push(() => work(step, i));
      else {
        work(step, i);
        // The next one sees the links as they are after this one.
        this.links.follow(tx);
      }
    });
    tx.events.push({ event: `run.${name}`, ...(record ? { collection: record.collection, record: record.id } : {}) });
    return () => {
      const answer = action.answer && this.answerOf(action.answer, make(), record, vars, on);
      return {
        done: name,
        ...(record ? { record: this.after(tx.actor, record.collection, record.id) } : {}),
        ...(Object.keys(made).length ? { made } : {}),
        ...(answer ? { answer } : {}),
      };
    };
  }

  /** What an action tells whoever ran it, as the fields it is made from would be shown. */
  private answerOf(answer: Data, make: (params: Params) => Scope, record: { collection: string; id: string } | undefined, vars: Record<string, Var>, on: string | undefined): Data {
    const named = Object.entries(answer).filter((e): e is [string, string] => isExpression(e[1]));
    const values = this.evaluate(named.map(([, e]) => e.slice(1)), make, record);
    return { ...answer, ...Object.fromEntries(named.map(([key, e], i) => {
      const known = namedField(e.slice(1), this.blueprint, on, vars);
      const yesNo = isCondition(e.slice(1), this.blueprint, on, vars);
      return [key, yesNo && values[i] !== null ? values[i] === 1 : known ? fromSql(known, values[i]) : values[i]];
    })) };
  }

  /** The days from one date up to, but not including, another: as many as days(a, b) says, such as the nights of a stay. */
  private datesOf([from, to]: SqlValue[], source: string): Data[] {
    if (typeof from !== "string" || typeof to !== "string") return fail("refused", `${source} needs two dates`);
    const [a, b] = [from, to].map((d) => Date.parse(d.length === 10 ? d : localDate(new Date(d), this.zone))) as [number, number];
    const count = Math.max(0, Math.round((b - a) / DAY));
    if (count > DAYS_MAX) fail("too_large", `One step can repeat over at most ${DAYS_MAX} days`);
    return Array.from({ length: count }, (_, i) => ({ date: new Date(a + i * DAY).toISOString().slice(0, 10), number: i + 1 }));
  }

  /** In the order asked for, or the usual one of the collection, or the oldest first. */
  private orderBy(collection: string, s: Scope, sort = this.collection(collection).sort ?? "createdAt"): string {
    return orderOf(sort).map((k) => `${compile(k.name, s)}${k.desc ? " DESC" : ""}`).join(", ");
  }

  private step(
    tx: Tx, step: Step, index: number, place: string, target: { collection: string; id: string } | undefined,
    make: (extra: Record<string, Var>, row?: string) => (params: Params) => Scope,
    extra: Record<string, Var>, name: (as: string, collection: string, id: string | null) => void,
  ) {
    // Steps run with the blueprint's rights, so they reach records the caller cannot see.
    const look = this.lookup(null);
    const values = (collection: string, set: Data, record?: { collection: string; id: string }): Data => {
      const fields = this.collection(collection).fields;
      const formulas = Object.entries(set).filter((e): e is [string, string] => isExpression(e[1]));
      const results = this.evaluate(formulas.map(([, e]) => e.slice(1)), make(extra, record?.collection), record);
      return {
        ...set,
        ...Object.fromEntries(formulas.map(([field], i) => [field, fromSql(fields[field], results[i])])),
      };
    };
    const set = step.set ?? {};
    if (step.create) {
      if (step.unless) {
        const there = this.among(step.create, make(extra, step.create), (_, s, query) => query(`SELECT r.id FROM ${table(step.create!)} r WHERE r.deleted_at IS NULL AND (${condition(step.unless!, s)}) ORDER BY ${this.orderBy(step.create!, s)} LIMIT 1`))[0];
        if (there) return void (step.as && name(step.as, step.create, String(there.id)));
      }
      const id = this.make(tx, step.create, values(step.create, set));
      if (step.as) name(step.as, step.create, id);
      return;
    }
    if (step.find) {
      const there = this.among(step.find, make(extra, step.find), (_, s, query) => query(`SELECT r.id FROM ${table(step.find!)} r WHERE r.deleted_at IS NULL AND (${condition(step.where!, s)}) ORDER BY ${this.orderBy(step.find!, s, step.sort)} LIMIT 1`))[0];
      if (!there && step.message) refuse(step.message, this.quotes(tx.actor, `${place}.where`, step.find) ? `No record in ${step.find} where ${step.where}` : undefined);
      return name(step.as!, step.find, there ? String(there.id) : null);
    }
    const other = step.update ?? (typeof step.delete === "string" ? step.delete : undefined);
    let targets = target ? [target] : [];
    if (other) targets = this.matching(other, step.where, make(extra, other), "createdAt").map((id) => ({ collection: other, id }));
    if (other) this.cold.back(other, targets.map((t) => t.id));
    for (const t of targets) {
      const row = this.raw(t.collection, t.id);
      if (!row || row.deletedAt) continue;
      if (step.delete) this.put(tx, t.collection, t.id, row, null);
      else this.store(tx, t.collection, row, values(t.collection, set, t), look);
    }
  }

  /** Leaves a notice for people's phones, in the same transaction as the change. Without the change there is no notice. */
  private notify(tx: Tx, action: string, step: Step, make: (extra: Record<string, Var>, row?: string) => (params: Params) => Scope, extra: Record<string, Var>, record?: { collection: string; id: string }): void {
    const parts = [step.tell, step.title, step.text, step.once];
    const formulas = parts.map((p, i) => (!isExpression(p) ? null : i ? p.slice(1) : this.whom(p)));
    const values = this.evaluate(formulas.map((f) => f ?? "null"), make(extra), record);
    const [to, title, text, once] = parts.map((p, i) => (formulas[i] === null ? (p ?? null) : values[i] === null ? null : String(values[i])));
    const lines: string[] = [];
    const records = record ? [record.id] : [];
    if (step.list) {
      const { from, where, line, sort } = step.list;
      const rows = this.among(from, make(extra, from), (params, s, query) => query(`SELECT r.id AS id, ${isExpression(line) ? compile(line.slice(1), s) : params.add(line)} AS line, count(*) OVER () AS n FROM ${table(from)} r WHERE r.deleted_at IS NULL AND (${condition(where, s)}) ORDER BY ${this.orderBy(from, s, sort)} LIMIT ${LINES_MAX}`));
      // Nothing on the list is nothing to tell.
      if (!rows.length) return;
      lines.push(...rows.map((r) => String(r.line ?? "")));
      if (Number(rows[0]!.n) > rows.length) lines.push(`+ ${Number(rows[0]!.n) - rows.length}`);
      records.push(...rows.map((r) => String(r.id)));
    }
    if (to === null) return;
    const people = this.peopleOf(isExpression(step.tell) ? idsIn(to) : [this.nameOf(String(to))]);
    const body = [text, lines.join("\n")].filter(Boolean).join("\n").slice(0, NOTICE_MAX);
    for (const { id } of people) {
      const state = this.phones.leave({ member: id, title: String(title ?? "").slice(0, 200), text: body, hidden: step.hidden === true, once: once ? `${action}:${once}` : null, records, tx: tx.id });
      tx.told.push({ member: id, title, ...(body ? { text: body } : {}), ...(step.hidden ? { hidden: true } : {}), state: state ?? "told before, so not again", sent: state !== null });
    }
  }

  // ---- Checks before the commit ----

  /**
   * Runs what the blueprint sets off when a record changes, inside the same transaction.
   * It sees each record as it was before all of it and as it is now, and runs at most once for one record, so a circle ends by itself.
   */
  private setOff(tx: Tx) {
    const all = Object.entries(this.blueprint.when ?? {});
    if (!all.length || tx.quiet || tx.op === "undo" || tx.op === "restore") return;
    const { ran } = tx;
    for (let round = 0; tx.fresh.size; this.along(tx), round++) {
      // Only new records can go on without end.
      if (round === ROUNDS_MAX) fail("refused", `${[...ran.names].join(", ")} set each other off more than ${ROUNDS_MAX} times in a row`, "Each makes a new record that sets off the next. If that should end, a condition in if ends it sooner. For a longer row, use one action with each. Nothing was saved.");
      const keys = [...tx.fresh];
      tx.fresh.clear();
      for (const key of keys) {
        const { collection, record, before: old, after } = tx.entries.get(key)!;
        // What is written to a new record after this first looked at it is an update, from how it was made.
        const before = old ?? ran.made.get(key) ?? null;
        if (!isChange({ before, after })) continue;
        if (!before) ran.made.set(key, after!);
        const event = `${collection}.${!before ? "create" : !after ? "delete" : "update"}`;
        for (const [name, when] of all) {
          if (![when.on].flat().includes(event) || ran.done.has(`${name} ${key}`)) continue;
          const def = this.collection(collection);
          const make = this.over(collection, tx.now, { actor: actorVar(tx.actor), before: beforeVar(def, before) });
          const row = { collection, id: record };
          if (when.if && !this.holds(when.if, make, row)) continue;
          ran.done.add(`${name} ${key}`);
          ran.names.add(name);
          const { id, input } = this.handed(when, make, row);
          const on = this.action(when.run).on;
          // The blueprint decides what follows, so whoever made the change needs no right to it.
          this.perform(tx, when.run, [{}], !on ? undefined : when.id ? id : record, undefined, input);
        }
      }
    }
  }

  /** The record and the input that something running by itself gives to its action. */
  private handed(trigger: Trigger & { id?: string }, make: (params: Params) => Scope, row?: Subject | undefined): { id?: string; input: Data } {
    const fields = this.action(trigger.run).input ?? {};
    const formulas = Object.entries(trigger.input ?? {}).filter((e): e is [string, string] => isExpression(e[1]));
    const [id, ...values] = this.evaluate([trigger.id?.slice(1) ?? "null", ...formulas.map(([, e]) => e.slice(1))], make, row);
    if (trigger.id && id === null) fail("refused", `There is no record to run ${trigger.run} on: ${trigger.id.slice(1)} is empty`);
    const given = Object.fromEntries(formulas.map(([name], i) => [name, fromSql(fields[name], values[i])]).filter(([, v]) => v !== null));
    const fixed = Object.fromEntries(Object.entries(trigger.input ?? {}).filter(([, v]) => !isExpression(v)));
    return { ...(id === null || id === undefined ? {} : { id: String(id) }), input: { ...fixed, ...given } };
  }

  /**
   * Checks the rules on the state at the end of the transaction, not on the way.
   * Also checks the parents that sum up a record, such as the session of a booking, so capacity and stock are protected the same way.
   */
  private settle(tx: Tx): { collection: string; id: string }[] {
    this.along(tx);
    this.setOff(tx);
    for (const act of tx.last.splice(0)) act();
    this.team.assertFree(tx);
    this.past.assertThere(tx);
    const all = this.blueprint.collections;
    const seen = new Set<string>();
    const queue: { collection: string; id: string }[] = [];
    const visit = (collection: string, id: unknown) => {
      const key = `${collection}/${String(id)}`;
      if (typeof id !== "string" || seen.has(key)) return;
      seen.add(key);
      queue.push({ collection, id });
    };
    const parents = (collection: string, data: Data | null) => {
      if (!data) return;
      for (const [name, c] of Object.entries(all))
        for (const field of Object.values(c.fields))
          if (field.type === "rollup" && field.from === collection) for (const id of [data[field.via]].flat()) visit(name, id);
    };
    // What was written and written back is as if nobody had touched it.
    const touched = [...tx.entries].filter(([, e]) => !e.before || !e.after || isChange(e));
    for (const [, e] of touched) {
      if (!all[e.collection]) continue;
      visit(e.collection, e.record);
      parents(e.collection, e.before);
      parents(e.collection, e.after);
    }
    this.askForRows(tx);
    // What this transaction wrote is at hand. Only the records around it need reading.
    const written = new Map(touched.map(([key, e]) => [key, e.after]));
    // First what was written, then what sums that up, and so on. Each time the database answers for all records of a collection at once. Only where
    // something is not in order are they gone through one by one, so the refusal is about the first of them and says what is wrong with it.
    for (let done = 0; done < queue.length; ) {
      const round = queue.slice(done);
      done = queue.length;
      const others = this.stored(round.filter(({ collection, id }) => !written.has(`${collection}/${id}`)));
      const states = round.flatMap(({ collection, id }) => {
        const key = `${collection}/${id}`;
        return written.has(key) ? [{ collection, id, data: written.get(key)!, written: true }] : others.has(key) ? [{ collection, id, data: others.get(key)!, written: false }] : [];
      });
      const [there, gone] = [states.filter((r) => r.data), states.filter((r) => !r.data)].map((some) => Map.groupBy(some, (r) => r.collection)) as [Map<string, typeof states>, Map<string, typeof states>];
      const fine = new Set([...there].filter(([name, some]) => some.length > 1 && this.allKeep(tx, name, some.map((r) => r.id))).map(([name]) => name));
      const free = new Set([...gone].filter(([name, some]) => some.length > 1 && !this.usersOf(name, some.map((r) => r.id)).length).map(([name]) => name));
      for (const { collection, id, data, written } of states) {
        if (!data) {
          if (!free.has(collection)) this.assertUnreferenced(collection, id);
          continue;
        }
        parents(collection, data);
        try {
          if (!fine.has(collection)) this.judge(tx, collection, id, data);
          this.apartOf(tx, collection, id, data, written);
        } catch (e) {
          if (!(e instanceof ObantoError) || !tx.broken.length) throw e;
          // What came first may be bearable or not. Only if it is, this is what the change is refused for.
          tx.broken.push({ collection, id, rule: "", ask: () => [], after: [], bearable: () => false, message: e.message, error: e });
          throw new Broken(tx);
        }
      }
    }
    for (const [key, e] of tx.entries) {
      const was = tx.was.get(key);
      if (was && !was.deletedAt && e.after && !isChange(e)) this.db.all(`UPDATE ${table(e.collection)} SET version = ?, updated_at = ?, updated_by = ? WHERE id = ?`, was.version, was.updatedAt, was.updatedBy, e.record);
    }
    if (tx.broken.length) throw new Broken(tx);
    this.locks.notice(tx);
    this.locks.close(tx);
    return queue;
  }

  /** Lets links follow, and holds what is closed. What is opened by it follows again too. */
  private along(tx: Tx) {
    if (tx.undoes && !tx.reclosed) this.locks.reclose(tx, tx.undoes);
    this.links.follow(tx);
    for (let opened = this.locks.judge(tx); opened.size; opened = this.locks.judge(tx)) this.links.again(tx, opened);
  }

  /** What records hold that are stored, null where one is deleted. */
  private stored(places: { collection: string; id: string }[]): Map<string, Data | null> {
    const found = new Map<string, Data | null>();
    for (const [collection, some] of Map.groupBy(places, (p) => p.collection))
      for (const r of this.db.all(`SELECT id, deleted_at, data FROM ${table(collection)} WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(some.map((p) => p.id))))
        found.set(`${collection}/${String(r.id)}`, r.deleted_at === null ? (JSON.parse(String(r.data)) as Data) : null);
    return found;
  }

  private uniquesOf(collection: string): Unique[] {
    const def = this.blueprint.collections[collection]!;
    return [
      ...Object.entries(def.fields).filter(([, f]) => f.unique).map(([name]) => ({ fields: [name] })),
      ...(def.unique ?? []).map((u) => (Array.isArray(u) ? { fields: u } : u)),
      // The same with nothing in common.
      ...(def.single ? [{ fields: [] }] : []),
    ];
  }

  /** Whether all of these records keep the rules and are unique where they have to be: what judge() asks of one, asked of many at once. */
  private allKeep(tx: Tx, collection: string, ids: string[]): boolean {
    const make = this.over(collection, tx.now);
    const rules = (this.blueprint.collections[collection]!.rules ?? []).map((r) => r.check);
    if (rules.length) {
      const params = new Params();
      const { values, needs, from } = computeAll(rules, make(params));
      const rows = `(SELECT ${needs} FROM ${table(collection)} r WHERE r.id IN (SELECT value FROM ${params.each(ids)}) LIMIT -1)`;
      if (this.query(`SELECT 1 FROM ${from(rows)} r WHERE ${values.map((value) => `(${value}) IS NOT 1`).join(" OR ")} LIMIT 1`, params).length) return false;
    }
    return this.uniquesOf(collection).every(({ fields, where }) => {
      const params = new Params();
      const own = this.over(collection, tx.now, {}, "x")(params);
      const same = fields.map((name) => {
        const [a, b] = ["r", "x"].map((alias) => column(this.blueprint, collection, alias, name));
        return ` AND ${b} IS NOT NULL AND ${b} != '' AND ${a} = ${b}`;
      }).join("");
      return !this.query(
        `SELECT 1 FROM ${params.each(ids)} j CROSS JOIN ${table(collection)} x ON x.id = j.value${where ? ` AND (${condition(where, own)})` : ""} CROSS JOIN ${table(collection)} r` +
        ` WHERE r.deleted_at IS NULL AND r.id != x.id${same}${where ? ` AND (${condition(where, make(params))})` : ""} LIMIT 1`, params).length;
    });
  }

  /** Whether a record as it is stored now keeps the rules of its collection. */
  private judge(tx: Tx, collection: string, id: string, data: Data) {
    const def = this.blueprint.collections[collection]!;
    const rules = def.rules ?? [];
    const answers = this.evaluate(
      rules.map((r) => r.check),
      this.over(collection, tx.now),
      { collection, id },
    );
    answers.forEach((answer, n) => {
      if (answer === 1) return;
      const { check, message } = rules[n]!;
      const error = new ObantoError("refused", message, this.quotes(tx.actor, `collections.${collection}.rules[${n}].check`, collection) ? `Rule of ${collection}: ${check}. Nothing was saved.` : "Nothing was saved.", undefined, { words: message });
      error.tables = compile(check, { ...this.over(collection, tx.now)(new Params()), totals: () => null });
      const { ask, bearable } = measure(check);
      this.breaks(tx, { collection, id, rule: String(n), ask: () => this.evaluate(ask, this.over(collection, tx.now), { collection, id }), bearable, message, error });
    });
    for (const unique of this.uniquesOf(collection)) {
      if (!this.taken(tx.now, collection, id, data, unique)) continue;
      const { fields: set, where: only, message } = unique;
      const speak = voiceOf(tx.actor);
      const what = def.label ?? collection;
      const values = { what, fields: set.map((name) => def.fields[name]!.label ?? name).join(speak.t("comma")) };
      const error = !set.length
        ? new ObantoError("refused", speak.t("single", { what }), `${collection} is single: change the one there is with update, without id.`, undefined, { entry: "single", values: { what } })
        : new ObantoError("refused", message ?? speak.t("taken", values), `In ${collection}, ${set.join(" + ")} must be unique${only && this.quotes(tx.actor, `collections.${collection}.unique[${def.unique!.findIndex((u) => u === unique)}].where`) ? ` where ${only}` : ""}. Nothing was saved. The one that exists: find with where on ${set.length > 1 ? "these fields" : "this field"}.`, undefined, message ? { words: message } : { entry: "taken", values });
      // Two that were the same before may both be changed in everything else.
      const reads = [...set.map((name) => [name]), ...(only ? pathsOf(only) : [])].map((path): Node => ({ t: "path", path }));
      const ask = () => [Number(this.taken(tx.now, collection, id, this.raw(collection, id)?.data ?? {}, unique)), ...this.evaluate(reads, this.over(collection, tx.now), { collection, id })];
      this.breaks(tx, { collection, id, rule: `unique ${set.join()} ${only ?? ""}`, ask, bearable: (before, after) => before.every((v, i) => v === after[i]), message: error.message, error });
    }
  }

  /** Whether another record has what only one may have. */
  private taken(now: Date, collection: string, id: string, data: Data, { fields: set, where: only }: Unique): boolean {
    const values = set.map((name) => data[name] ?? null);
    if (values.some((v) => v === null || v === "")) return false;
    const make = this.over(collection, now);
    if (only && !this.holds(only, make, { collection, id })) return false;
    const params = new Params();
    const where = set.map((name, n) => `${column(this.blueprint, collection, "r", name)} IS ${params.add(sqlScalar(values[n]))}`).join(" AND ");
    return this.query(
      `SELECT 1 FROM ${table(collection)} r WHERE r.deleted_at IS NULL AND ${where || "1"} AND r.id != ${params.add(id)}${only ? ` AND (${condition(only, make(params))})` : ""} LIMIT 1`, params).length > 0;
  }

  /** Whether it stays apart from others in time. written tells whether this change wrote it: one nobody wrote still moves when its length is summed up from others. */
  private apartOf(tx: Tx, collection: string, id: string, data: Data, written: boolean) {
    const def = this.blueprint.collections[collection]!;
    for (const rule of def.noOverlap ?? []) if (written || rule.where || isComputed(def.fields[rule.to]!)) this.overlaps.assertApart({ now: tx.now, undo: tx.op === "undo", before: tx.entries.get(`${collection}/${id}`)?.before ?? null, inTheWay: (other, where = collection) => this.inTheWay(tx.actor, where, other), quotes: (place) => this.quotes(tx.actor, place) }, collection, id, data, rule);
  }

  /** The record in the way, for those who may read it. */
  private inTheWay = (actor: Actor, collection: string, id: string) => (this.visible(actor, collection, id) ? ` by "${id}" in ${collection}` : "");

  /** Where records still refer to one of these. */
  private usersOf(collection: string, ids: string[]): { name: string; field: string; count: number }[] {
    const found: { name: string; field: string; count: number }[] = [];
    for (const [name, c] of Object.entries(this.blueprint.collections))
      for (const [field, def] of Object.entries(c.fields)) {
        if (def.type !== "ref" || def.to !== collection) continue;
        const wanted = "IN (SELECT value FROM json_each(?))";
        const using = def.multiple ? `${valuesOf(this.blueprint, name, field)} WHERE value ${wanted}` : `${table(name)} r WHERE r.deleted_at IS NULL AND ${column(this.blueprint, name, "r", field)} ${wanted}`;
        const count = this.cold.reach(name, () => [{ field, op: "==", values: ids }], () => Number(this.db.all(`SELECT count(*) n FROM ${using}`, JSON.stringify(ids))[0]!.n));
        if (count) found.push({ name, field, count });
      }
    return found;
  }

  private assertUnreferenced(collection: string, id: string) {
    const [first] = this.usersOf(collection, [id]);
    if (first) fail("refused", `Cannot delete: ${first.count} in ${first.name} refer to it`, `Change ${first.field} in ${first.name} or delete those first.`, undefined, { entry: "error_inUse" });
  }

  /** Confirmations on a collection. They look at every record that ends up changed, whichever way it was written, so there is no way around. */
  private askForRows(tx: Tx) {
    if (tx.approver) return;
    const asked = new Set<string>();
    for (const { collection, record, before, after } of writtenIn(this.blueprint, tx)) {
      const def = this.blueprint.collections[collection];
      if (!def?.ask) continue;
      const verb = !before ? "create" : !after ? "delete" : "update";
      const ask = def.ask[verb];
      if (!ask || (!def.approver && asked.has(`${collection}.${verb}`)) || this.requests.exempt(tx.actor, collection, def.approver)) continue;
      const count = tx.asks.length;
      this.maybeAsk(tx, [ask], def.approver, `${verb} in ${collection}`, this.over(collection, tx.now, { actor: actorVar(tx.actor), before: beforeVar(def, before) }), { collection, id: record, was: before });
      if (tx.asks.length > count) asked.add(`${collection}.${verb}`);
    }
  }

  /** Saves it. Answers what only shows now: that the same was sent a moment ago. */
  private commit(tx: Tx): Data {
    // Whoever commits has to have asked first. What only shows halfway through long work is not done without an answer.
    if (tx.asks.length && !tx.approver) fail("refused", `A person has to approve this first: ${reasons(tx.asks).join(", ")}`);
    const entries = changesOf(tx);
    // What a link made comes first, so that whoever takes the change back meets it last, when nothing refers to it any more.
    const [made, others] = [true, false].map((first) => entries.filter((e) => tx.made.has(`${e.collection}/${e.record}`) === first)) as [Entry[], Entry[]];
    const said = this.since.said(tx, entries);
    const twice = this.since.twice(tx, said);
    this.log(tx, [...tx.notes.map((after) => ({ after })), ...made, ...others], said);
    // What came and went within one change was never there.
    for (const { collection, record, before, after } of tx.entries.values())
      if (!before && !after) {
        this.db.all(`DELETE FROM ${table(collection)} WHERE id = ?`, record);
        this.db.all("DELETE FROM file_uses WHERE collection = ? AND record = ?", collection, record);
      }
    this.post.queue({ ...tx, events: tx.silent ? [] : [...entries.map(({ collection, record, before, after }) => ({ event: `${collection}.${!before ? "create" : !after ? "delete" : "update"}`, collection, record })), ...tx.events] });
    return twice;
  }

  /** Writes the journal, many lines at a time. */
  private log(tx: Tx, list: (Partial<Entry> & { after: Data | null })[], said: string | null = null) {
    const at = tx.now.toISOString();
    const rows = list.map((e) => [e.collection ?? null, e.record ?? null, e.version ?? null, e.before ? JSON.stringify(e.before) : null, e.after ? JSON.stringify(e.after) : null]);
    const common = [tx.id, at, tx.actor.id, tx.approver, tx.op, tx.reason, tx.actor.kind === "agent" && !tx.actor.outside ? 1 : null, tx.proof ?? null, tx.actor.kind === "agent" ? (tx.actor.app ?? null) : null, workOf(tx.actor)];
    let first = [tx.undoes ?? null, said];
    for (const part of packed(rows, (r) => r.reduce<number>((n, v) => n + String(v ?? "").length, 0))) {
      // One that is large takes more room inside a list than by itself.
      const [own, from] = part.length === 1 ? ["?13,?14,?15,?16,?17", ""] : ["j.value->>0,j.value->>1,j.value->>2,j.value->>3,j.value->>4", " FROM json_each(?13) j ORDER BY j.key"];
      // One row says for all of them what this takes back, and what was sent.
      const once = part.length === 1 ? "?11,?12" : "CASE WHEN j.key = 0 THEN ?11 END,CASE WHEN j.key = 0 THEN ?12 END";
      const written = this.db.all(
        `INSERT INTO journal(tx,at,actor,approver,op,reason,agent,proof,via,work,undoes,said,collection,record,version,before,after) SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,${once},${own}${from} RETURNING seq`,
        ...common, ...first, ...(part.length === 1 ? part[0]! : [JSON.stringify(part)]));
      if (this.mark) this.db.all("INSERT INTO marks(seq,at,mark) VALUES(?,?,?)", Math.min(...written.map((r) => Number(r.seq))), at, this.mark);
      this.mark = null;
      first = [null, null];
    }
  }

  /**
   * Runs fn and takes everything back, so that a question like "what if" gets the answer of the real engine.
   * fn must be synchronous. Nothing else can run in between.
   */
  private peek<T>(fn: () => T, at?: Date): T {
    const { clock } = this;
    let out: { value: T } | undefined;
    try {
      this.db.tx(() => {
        if (at) this.clock = () => new Date(at);
        out = { value: fn() };
        throw new Undone();
      });
    } catch (e) {
      if (!(e instanceof Undone)) throw e;
    } finally {
      this.clock = clock;
      this.forget();
    }
    return out!.value;
  }

  // ---- Requests ----

  /** What people call the fields in these changes. */
  private wordsFor(changes: Data[]) {
    const words: Record<string, { label: string; fields: Record<string, { label: string; type: string; labels?: Record<string, string> }> }> = {};
    for (const c of changes) {
      const name = String(c.collection ?? (c.imported as Data | undefined)?.collection);
      const def = this.blueprint.collections[name];
      if (def) words[name] = { label: def.label ?? String(c.collection), fields: Object.fromEntries(Object.entries(def.fields).map(([n, f]) => [n, { label: f.label ?? n, type: f.type, ...(f.type === "select" && f.labels ? { labels: f.labels } : {}) }])) };
    }
    return words;
  }

  opName(op: string): string {
    if (op.startsWith("run.")) return this.blueprint.actions?.[op.slice(4)]?.label ?? op.slice(4);
    return voice("en").all[`op_${op}` as keyof Messages] ?? op;
  }

  /** Someone who wrote earlier, with the role they have now. null when they are no longer a member. */
  private asNow(who: Actor): Actor | null {
    const now = who.kind === "public" ? who : this.people.member(who.id, who.kind);
    // The owner's AI asks as banto, and it runs as banto too.
    return now && { ...(who.role === "banto" && now.role === "owner" ? leading(now, "banto") : now), ...(who.app ? { app: who.app } : {}), ...(who.outside ? { outside: true as const } : {}), ...(who.connection ? { connection: who.connection } : {}), ...(who.work ? { work: who.work } : {}) };
  }

  /** One write to records, the way its operation does it. */
  private redo(tx: Tx, op: string, input: Data, made?: string): Reply {
    if (op.startsWith("run.")) {
      const action = op.slice(4);
      const grants = this.runGrants(tx.actor, action);
      if (!grants.length) return fail("refused", `${tx.actor.id} may not run ${action}`);
      return this.perform(tx, action, grants, input.id as string | undefined, input.version, (input.input as Data | undefined) ?? {});
    }
    const collection = input.collection as string;
    if (op === "create") {
      const look = this.lookup(tx.actor);
      return { ids: ((input.records as Data[] | undefined) ?? [input.data as Data]).map((d) => this.createOne(tx, collection, d, look, made)) };
    }
    const ids = this.change(tx, op as "update" | "delete", input);
    return op === "delete" ? { deleted: ids.length > 1 ? ids.length : ids[0]! } : { id: ids[0]! };
  }

  /** One change for each record, from what it was to what it becomes. */
  private net = (tx: Tx): Data[] => this.previewOf({ ...tx, notes: [], shown: [] });

  // ---- Members and keys ----

  private onlyOwner(actor: Actor) {
    if (actor.role !== "owner" || actor.kind !== "person") fail("forbidden", "Only the owner, a person, can manage members and keys");
  }

  /** banto can be asked to manage people and keys, but the owner always approves. An AI must not give itself or others more power. */
  private entrust(actor: Actor, op: string, input: Data, options: WriteOptions, fn: (tx: Tx) => Data) {
    if (actor.role !== "banto") this.onlyOwner(actor);
    return this.write(actor, op, input, options, (tx) => {
      if (actor.role === "banto") tx.asks.push({ why: this.opName(op) });
      return fn(tx);
    });
  }

  saveMember(actor: Actor, input: Data, options: WriteOptions) {
    return this.entrust(actor, "save_member", input, options, (tx) => this.people.save(tx, input));
  }

  /** Invites a person. Makes the secret of a link that registers one device and expires. */
  invite(actor: Actor, input: Data, options: WriteOptions) {
    const { requestId: _, ...rest } = options;
    return this.entrust(actor, "invite", input, rest, (tx) => this.people.invite(tx, input));
  }

  issueKey(actor: Actor, input: Data, options: WriteOptions) {
    const { requestId: _, ...rest } = options; // the key itself must not stay in requests
    return this.entrust(actor, "issue_key", input, rest, (tx) => this.people.issue(tx, input));
  }

  revokeKey(actor: Actor, input: Data, options: WriteOptions) {
    return this.entrust(actor, "revoke_key", input, options, (tx) => this.people.revoke(tx, input));
  }

  // ---- Where it is ----

  private lastBase = "";

  /** Whether this may happen once more. For the few things anyone can ask for without a key. */
  spare(what: string, from: string, count: number, ms: number): boolean {
    const now = this.clock().getTime();
    // One household or server has a whole block of IPv6 addresses.
    const place = from.includes(":") ? from.split(":").slice(0, 4).join(":") : from;
    const row = this.db.all(`INSERT INTO rates(key,since,count) VALUES(?1,?2,1) ON CONFLICT(key) DO UPDATE SET
        count = CASE WHEN since <= ?2 - ?3 THEN 1 ELSE count + 1 END, since = CASE WHEN since <= ?2 - ?3 THEN ?2 ELSE since END
       RETURNING count`, `${what}:${place}`, now, ms)[0]!;
    return Number(row.count) <= count;
  }

  /** Where the workspace is. Remembers the URL used by someone we know, to put links in messages. */
  get base(): string {
    return recall(this.db, "base") ?? "";
  }
  set base(url: string) {
    if (url === this.lastBase) return;
    this.lastBase = url;
    if (url !== this.base) remember(this.db, "base", url);
  }

  /** Signs everything of this workspace: links, confirmations, uploads. Never leaves it. */
  private get hookSecret(): string {
    const known = recall(this.db, "hook_secret");
    if (known) return known;
    const secret = newSecret("whs");
    remember(this.db, "hook_secret", secret);
    return secret;
  }

  sign = (text: string) => signed(this.hookSecret, text);

  // ---- What is due ----

  /**
   * What is due first, of planned releases, jobs and the inbox, and how to do it. After a computer was off, a price planned for midnight
   * has to be there before the bill of 9:00, as if it had been on. At the same time, a release goes first.
   */
  private firstDue(now: Date): (() => number) | null {
    const at = now.toISOString();
    let first: { at: number; run: () => number } | null = null;
    const offer = (when: number, run: () => number) => { if (!first || when < first.at) first = { at: when, run }; };
    for (const due of [this.drafts.due(now), ...this.jobs.due(now), this.post.again(at)]) if (due) offer(due.when, due.run);
    return (first as { run: () => number } | null)?.run ?? null;
  }

  /** Does what is due, in the order it was due. Each record is its own transaction, so one refusal does not stop the rest. */
  tick() {
    const now = this.clock();
    this.busy = false;
    // Of half a workspace nothing is due.
    if (this.arrival.on) return this.arrival.sweep();
    this.people.turn();
    for (let done = 0; ; ) {
      const next = this.firstDue(now);
      if (!next) break;
      // The rest comes in the next round, soon, so that people in between do not wait.
      if (done >= JOB_BATCH) { this.busy = true; break; }
      done += next();
    }
    this.busy = buildSearch(this.db, this.blueprint, 200) || this.busy;
    this.busy = this.expiry.round() || this.busy;
    // Nothing here is urgent, so it does not run every few seconds.
    if (now.getTime() < this.tidied + TIDY_MS && now.getTime() >= this.tidied) return;
    this.tidied = now.getTime();
    const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
    const old = ago(KEEP_REQUESTS_MS);
    this.db.all("DELETE FROM requests WHERE at < ?", old);
    this.db.all("DELETE FROM outbox WHERE state != 'waiting' AND at < ?", old);
    this.db.all("DELETE FROM oauth WHERE expires_at < ?", now.toISOString());
    // The history itself ends after 30 days.
    this.db.all("DELETE FROM marks WHERE seq IN (SELECT seq FROM (SELECT seq, at FROM marks ORDER BY seq LIMIT 1000) WHERE at < ?)", ago(31 * DAY));
    this.db.all("DELETE FROM sessions WHERE proven_at < ?", ago(7 * DAY));
    this.db.all("DELETE FROM rates WHERE since < ?", now.getTime() - DAY);
    // That something was told stays, so that it is never told twice.
    this.db.all("DELETE FROM notices WHERE at < ? AND title IS NOT NULL AND (once IS NULL OR substr(once, 1, 1) = '+')", old);
    this.db.all("UPDATE notices SET title = NULL, text = NULL, records = NULL WHERE at < ? AND title IS NOT NULL", old);
    this.db.all("DELETE FROM notes WHERE done_at < ?1 OR (text IS NULL AND held_until < ?1)", old);
    this.changes.tidy(old, ago(7 * DAY));
    // Long enough to know a copy that comes late. Stripe sends again for 30 days.
    for (const what of ["inbox WHERE next_at IS NULL AND", "proofs WHERE"]) this.db.all(`DELETE FROM ${what} at < ?`, ago(90 * DAY));
    this.db.all("DELETE FROM seen WHERE at < ?", ago(90 * DAY));
    this.shelf.sweep(now);
    this.stacks.sweep(now);
    this.cold.sweep(now);
    this.reads.sweep(now);
  }

  private tidied = 0;
  /** Set where nothing looks for work by itself, so that an import goes on even if whoever began it hangs up. */
  wake?: () => void;

  /** true while more is due than one round takes: an index, jobs, messages, an import. Call work again soon. */
  busy = false;

  /** When a tick or a delivery is next needed. On Cloudflare the workspace wakes itself then. */
  nextWake(): number | null {
    if (this.arrival.on) return this.arrival.nextWake();
    const row = this.db.all(
      "SELECT min(at) at FROM (SELECT min(coalesce(own_at, next_at)) at FROM jobs UNION ALL SELECT min(next_at) FROM outbox WHERE state = 'waiting' UNION ALL SELECT min(next_at) FROM inbox WHERE next_at IS NOT NULL UNION ALL SELECT min(turns_at) FROM members WHERE turns_at IS NOT NULL)",
    )[0];
    const change = this.changes.nextDue();
    const over = this.copy.over;
    if (over !== null) return Math.min(over, ...[...(change ? [change] : []), ...this.db.all("SELECT min(coalesce(own_at, next_at)) at FROM jobs UNION ALL SELECT min(next_at) FROM inbox WHERE next_at IS NOT NULL UNION ALL SELECT min(turns_at) FROM members WHERE turns_at IS NOT NULL").flatMap((r) => (r.at ? [String(r.at)] : []))].map(Date.parse), ...[this.expiry.nextWake() ?? []].flat());
    const times = [...(change ? [Date.parse(change)] : []), ...(searchWaits(this.db) ? [this.clock().getTime()] : []), ...(row?.at ? [Date.parse(String(row.at))] : []), ...this.shelf.nextWake(), ...[this.stacks.nextWake() ?? []].flat(), ...[this.cold.nextWake() ?? []].flat(), ...[this.expiry.nextWake() ?? []].flat(), ...[this.trial.nextWake() ?? []].flat()];
    return times.length ? Math.min(...times) : null;
  }

  // ---- Writing a CSV file ----

  /** A link to a file made at the moment it is opened, with what the caller may read then. */
  exportCsv(actor: Actor, input: Data): Data {
    assertShape(input);
    const { collection, columns, where, search, sort, encoding, reason } = input as Record<string, unknown> & { collection: string };
    this.need(actor, collection, "read");
    const names = exportColumns(this, actor, collection, columns);
    const query = { collection, columns: Object.fromEntries(names.map((c) => [c.heading, c.via ? `${c.name}.${c.via.name}` : c.name])), ...(where ? { where } : {}), ...(search ? { search } : {}), ...(sort ? { sort } : {}), ...(encoding ? { encoding } : {}) };
    // Mistakes in the conditions show now, to the AI, and not to the person who opens the link.
    this.reads.aside(() => this.find(actor, query, 1));
    const rows = search ? undefined : (this.summarize(actor, { collection, ...(where ? { where } : {}) }).rows[0]?.count as number);
    if (rows !== undefined) this.reads.fits(actor, collection, rows);
    const minutes = 15;
    const { id, name, role, kind, app } = actor;
    const body = Buffer.from(JSON.stringify({ who: { id, name, role, kind, ...(app ? { app } : {}) }, query, ...(reason ? { reason } : {}), until: this.clock().getTime() + minutes * 60_000 })).toString("base64url");
    if (body.length > 12_000) fail("too_large", "The columns, the conditions and the reason are too long for a link", "Use fewer columns or shorter headings.");
    const file = `${(this.collection(collection).label ?? collection).replace(/[\\/:*?"<>|\s]+/g, "-")}-${localDate(this.clock(), this.zone)}.csv`;
    return { ...(rows === undefined ? {} : { rows }), headings: names.map((c) => c.heading), path: `/files/csv/${body}.${this.exportSign(body)}/${encodeURIComponent(file)}`, minutes };
  }

  private exportSign = (body: string) => this.sign(`csv:${body}`);

  /** Reads a link to a CSV file. Whoever made it must still be a member, and gets what they may read now. */
  exported(token: string): { actor: Actor; query: Data; reason: string | null } {
    const [body = "", sign = ""] = token.split(".");
    const sent = same(this.exportSign(body), sign) ? (JSON.parse(Buffer.from(body, "base64url").toString()) as { who: Actor; query: Data; reason?: string; until: number }) : null;
    const actor = sent && sent.until > this.clock().getTime() ? this.asNow(sent.who) : null;
    return actor ? { actor, query: sent!.query, reason: sent!.reason ?? null } : failTo("linkEnded", "not_found", "This link no longer works");
  }

  exportPage(actor: Actor, query: Data) {
    return this.reads.during(actor, false, () => this.find(actor, query, EXPORT_PAGE));
  }

  // ---- Moving ----

  /** Whether to accept a file that is on record but whose content has not arrived yet. */
  awaits(actor: Actor, id: string, size?: number) {
    this.onlyOwner(actor);
    const { store, ...info } = this.shelf.info(id);
    if (size !== undefined && info.size !== size) fail("invalid", `The file size differs from the record (${info.size} on record, ${size} received)`);
    return { ...info, missing: store === "" };
  }

  dump(actor: Actor, input: Data) {
    this.onlyOwner(actor);
    const tables = [...SYSTEM_TABLES, ...Object.keys(this.blueprint.collections).map((c) => `c_${c}`)];
    if (input.table === undefined) return { tables };
    if (!tables.includes(String(input.table) as never)) return fail("not_found", "There is no such table");
    const offset = Math.max(0, Math.trunc(Number(input.offset ?? 0)));
    // Once for a table. It comes 500 rows at a time.
    if (offset < PAGE_MAX && String(input.table).startsWith("c_")) this.events.exporting(actor, { collection: String(input.table).slice(2) }, { how: "dump", reason: (input.reason as string | undefined) ?? null });
    // The columns of fields are made from data, there as here.
    const columns = String(input.table).startsWith("c_") ? [...SYSTEM_COLUMNS, ...(closes(this.blueprint, String(input.table).slice(2)) ? ["kept"] : [])].join(", ") : "*";
    const rows = this.db.all(`SELECT ${columns} FROM "${String(input.table)}"${input.table === "changes" ? " WHERE kind != 'import'" : ""} ORDER BY ${KEYED[String(input.table)] ?? "rowid"} LIMIT ${PAGE_MAX} OFFSET ${offset}`);
    if (String(input.table).startsWith("c_")) this.reads.gave(String(input.table).slice(2), rows.map((r) => r.id));
    return { table: input.table, rows, next: rows.length === PAGE_MAX ? offset + PAGE_MAX : null };
  }

  /** Only loads into an empty workspace, see arrival.ts. The hashes of the keys move too, so the keys people have keep working. */
  load(actor: Actor, input: Data) {
    this.onlyOwner(actor);
    const done = this.arrival.load(input as Parameters<Arrival["load"]>[0]);
    if (!this.rev) return done;
    this.upgrade();
    return { ...done, revision: this.rev };
  }
}

type Seal = { key: string; about: string } | null;
const sealKey = (key: string) => createHash("sha256").update(`cursor:${key}`).digest();
function writeCursor(values: SqlValue[], seal: Seal): string {
  const text = Buffer.from(JSON.stringify(values));
  if (!seal) return text.toString("base64url");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", sealKey(seal.key), iv).setAAD(Buffer.from(seal.about));
  const body = Buffer.concat([cipher.update(text), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}
function readCursor(text: string, size: number, seal: Seal): SqlValue[] {
  try {
    let body = Buffer.from(text, "base64url");
    if (seal) {
      const open = createDecipheriv("aes-256-gcm", sealKey(seal.key), body.subarray(0, 12), { authTagLength: 16 }).setAAD(Buffer.from(seal.about)).setAuthTag(body.subarray(12, 28));
      body = Buffer.concat([open.update(body.subarray(28)), open.final()]);
    }
    const values = JSON.parse(body.toString()) as SqlValue[];
    if (Array.isArray(values) && values.length === size && values.every((v) => v === null || ["string", "number"].includes(typeof v))) return values;
  } catch {
    // handled below
  }
  return fail("invalid", "The cursor is not right", "Pass next from the last answer unchanged, with the same sort.");
}
