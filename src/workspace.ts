import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  ASK,
  canonical,
  DAY_FIELDS,
  VERBS,
  type Change,
  diff,
  EMPTY,
  isExpression,
  mergePatch,
  normalizePermission,
  AGENT_LIMIT,
  askNotes,
  silentTells,
  newlySeen,
  holdsBack,
  loosensProof,
  SESSION,
  SESSION_MAX,
  beforeVar,
  liftAsks,
  sorted,
  listOf,
  fileSize,
  keepMs,
  parseLimit,
  validate,
  wellNamed,
  asksFree,
  BUILTIN_ROLES,
  grantOf,
} from "./blueprint.ts";
import { BantoError, type ErrorCode, fail, failTo, refuse, type Say } from "./errors.ts";
import { active, type AnyPlugin } from "./plugin.ts";
import { actorVar, column, compile, condition, daysOf, isCondition, isLong, listed, namedField, pathsOf, type Scope, scope, sentVar, summed, table, computeAll, valuesOf, type Work, type Var } from "./expr.ts";
import { type Messages, voice } from "./messages.ts";
import { fieldValue, fromSql, type Lookup, type Problem, record as checkRecord } from "./fields.ts";
import { cellText, plain } from "./csv.ts";
import { newId, newSecret, sha256 } from "./ids.ts";
import { BATCH, assertShape, EXPORT_PAGE, exportColumns, type Counts, type ImportRow, type Memory, type Problem as Misfit, type Target } from "./imports.ts";
import { lines } from "./lines.ts";
import { toHtml } from "./markdown.ts";
import { type Home, LINES_MAX, NOTICE_MAX, Phones, type Waiting } from "./phones.ts";
import { type Kept, putBack } from "./rewind.ts";
import { type Blobs, type Content, OWN } from "./store.ts";
import { Overlaps, type Reader, type Subject } from "./overlap.ts";
import { type Desk, type Offer, Shortcuts } from "./shortcuts.ts";
import { buildSearch, candidates, indexRecord, rereadSearch, searchWaits } from "./search.ts";
import { COPIES, createCollections, createSystem, formerly, stagesOf, SYSTEM_TABLES } from "./schema.ts";
import { type Db, Params, sqlScalar, type SqlRow, type SqlValue } from "./sql.ts";
import { DAY, lengthOf, openHours, timeOf } from "./spans.ts";
import { nextRun, noticed, passed } from "./schedule.ts";
import { type Mark, wayOf } from "./inbox.ts";
import { clockChanges, duration, isDate, localDate, localTime, normalizeDateTime } from "./time.ts";
import {
  type Action,
  type Actor,
  type Blueprint,
  type Data,
  type Field,
  type Grant,
  isComputed,
  type Kind,
  type Job,
  type Role,
  type Row,
  type Step,
  SYSTEM_FIELDS,
  type Trigger,
  type Unique,
  type Verb,
} from "./types.ts";
import { FORMAT } from "./version.ts";

/** One change. null in before means it did not exist, in after that it was deleted. */
export interface Entry {
  collection: string;
  record: string;
  version: number;
  before: Data | null;
  after: Data | null;
}
/** A passkey on a device, an answer in the conversation, or a key. */
/** How we know that a person decided: their device, an answer in the conversation or a press on the page after their device had shown them lately, or a key. */
export type Proof = "faceId" | "chat" | "page" | "key";
/** What nobody can take back once it is done, and what hands out a way in, which an AI would see in the conversation. An answer alone is not enough for these. */
const FOR_GOOD = ["purge", "delete_file", "issue_key", "invite"];
interface Tally {
  tries: number;
  done: number;
  failed: number;
  broken: boolean;
}
interface Tx {
  id: string;
  now: Date;
  actor: Actor;
  /** Who prepared it, when somebody else releases it. */
  author?: Actor;
  op: string;
  reason: string | null;
  /** Who approved the request. When set, nothing asks again. */
  approver: string | null;
  /** How we knew it was them. */
  proof?: Proof;
  /** One change for each record, however many steps wrote it: from what it was to what it is now. Whatever tells of the change goes by this. */
  entries: Map<string, Entry>;
  /** The records as they were before all of it. */
  was: Map<string, Row>;
  asks: Need[];
  subjects: Set<string>;
  events: { event: string; collection?: string; record?: string }[];
  /** Records written since the blueprint last looked at what a change sets off. */
  fresh: Set<string>;
  /** What else a preview should say. */
  more?: Data;
  /** Whom it tells what, for a preview. */
  told: Data[];
  /** What waits until the change is complete, with all it set off: a notice that tells of it, a confirmation that looks at it. */
  last: (() => void)[];
  /** What the changes set off (when), by name, for which records it already ran, and how new records were when it first looked. */
  ran: { names: Set<string>; done: Set<string>; made: Map<string, Data> };
  /** Nothing is set off: an undo takes back what was, and an import brings in what already exists. */
  quiet?: boolean;
  /** Hooks hear nothing of it. */
  silent?: boolean;
  /** Changes that are not records (blueprint, members). The journal keeps a summary. */
  notes: Data[];
  /** Changes that a person should see before approving, though they happen later. */
  shown: Data[];
  /** Planned earlier. A record that an AI has taken meanwhile does not stop it. */
  due?: boolean;
  /** Locked fields that an import of older records fills. */
  fills?: readonly string[];
  /** For a try: what the action would answer, and the computed fields around the change. */
  answer?: Data | undefined;
  around?: { places: { collection: string; id: string }[]; after: Map<string, Data> };
}
/** Something a person has to approve. by is who alone may, besides the owner: a member or a role, null when there is nobody else. Without it, the roles say who. */
export interface Need {
  why: string;
  by?: string | null;
}
const reasons = (asks: Need[]) => [...new Set(asks.map((n) => n.why))];
const sameNeed = (n: Need) => canonical([n.why, n.by]);
/** Each only once. */
export const distinct = (asks: Need[]) => [...new Map(asks.map((n) => [sameNeed(n), n])).values()];

export interface WriteOptions {
  reason?: string;
  requestId?: string;
  preview?: boolean;
  /** Whoever tries this in the place of the actor. It counts as theirs. */
  triedBy?: Actor;
}
export type Record_ = { id: string } & Data;
/** One write that waits in a prepared set. */
export interface Planned {
  /** create, update, delete, or run.<action>. */
  op: string;
  input: Data;
  /** The id a new record will have, given at once so that later changes can refer to it. */
  id?: string;
  who: Actor;
  /** What the fields held when they were prepared. If one is different at the release, someone else changed it meanwhile. */
  was?: Data;
  version?: number;
  /** What a person must approve because of the role of whoever prepared it. */
  asks?: Need[];
}
interface Prepared {
  id: string;
  name: string | null;
  at: string;
  updatedAt: string;
  actor: string;
  role: string;
  via: string | null;
  changes: Planned[];
  releaseAt: string | null;
  /** approved is what the person saw, when someone had to approve it. */
  releaser: { who: Actor; approver: string | null; reason: string | null; approved?: { now: string; rows: Data[] } } | null;
  error: string | null;
}
/** What a preview link shows: a prepared set, a time, or both. */
export interface Look {
  token: string;
  set: string | null;
  actor: Actor;
  at: Date;
  /** Shows what changes, field by field, instead of the pages of a plugin. */
  list: boolean;
}
interface AskRow {
  id: string;
  at: string;
  actor: Actor;
  op: string;
  subject: string[];
  input: Data;
  reason: string | null;
  why: string[];
  /** Who alone may approve, besides the owner: one for each reason. ANY_ROLE where the roles say it. null in all when they always do. */
  named: (string | null)[] | null;
  preview: Data[];
  basis: { now: string; entries: Entry[]; rev: number };
  state: string;
  decidedBy: string | null;
  decidedAt: string | null;
  proof: string | null;
  note: string | null;
  result: unknown;
  /** Of one that failed: how a person hears why. */
  say: Say | undefined;
}

/** One CSV import, or one undo of it, and how far it is. */
export interface Importing {
  id: string;
  at: string;
  kind: "import" | "undo";
  actor: Actor;
  collection: string;
  /** What was asked for, and what was found out about the file. */
  input: Data;
  reason: string | null;
  /** checking, waiting (for a person), running, returning (taking back); then checked, misfits, done or failed. */
  state: string;
  total: number | null;
  done: number;
  counts: Counts;
  problems: Misfit[];
  tx: string;
  /** The transaction an undo takes back, or the one that takes back an import that broke off. */
  other: string | null;
  cursor: number | null;
  ask: string | null;
  approver: string | null;
  proof: Proof | null;
  error: string | null;
  tries: number;
  finishedAt: string | null;
}
const IMPORT_TRIES = 20;

const rowOf = (r: SqlRow): Row => ({
  id: String(r.id),
  version: Number(r.version),
  createdAt: String(r.created_at),
  createdBy: String(r.created_by),
  updatedAt: String(r.updated_at),
  updatedBy: String(r.updated_by),
  deletedAt: r.deleted_at === null ? null : String(r.deleted_at),
  data: JSON.parse(String(r.data)) as Data,
});

class Rollback extends Error {
  readonly tx: Tx;
  constructor(tx: Tx) {
    super("rollback");
    this.tx = tx;
  }
}

/** The first records that could not go back, and why. */
const whyLeft = (left: Misfit[]) => left.slice(0, 100).map(({ record, problem }) => ({ record, problem }));

/** Ends a transaction that was only to look. */
class Undone extends Error {}

/** One thing summarize computes, such as sum(price * qty). */
const MEASURE = /^\s*(count|sum|avg|min|max)\s*\(([\s\S]*)\)\s*$/;

const PREPARED_MAX = 200;
const LOOK_DAYS = 7;
const LOOK_DAYS_MAX = 30;
const PAGE = 50;
/** How many records of a collection a new blueprint is held against. */
const SURVEY_MAX = 5000;
const PAGE_MAX = 500;

/** Stands for whoever a role lets approve, beside others who are named. No id or role can look like it. */
const ANY_ROLE = "*";
/** Before the name of a role, where the id of a member could stand as well. */
const ROLE = "role:";
/** What a name in the blueprint stands for: a role where there is one of this name, else the id of a member. An expression gives an id. */
const roleOrMember = (bp: Blueprint, name: string) => (Object.hasOwn(bp.roles ?? {}, name) || BUILTIN_ROLES.includes(name) ? `${ROLE}${name}` : name);

/** Records of an import that are tried before it is taken back. A trial is one step, and nobody else can be served during it. */
const TRY_BACK = 5000;
/** From this many records on that have the value looked for, a page is found sooner along the order of the list. */
const FEW = 5000;
/** How many records around a tried change show what it does to their computed fields. */
const TOTALS_MAX = 50;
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
/** What takes no longer is not turned away, however much visitors asked for. */
const QUICK_S = 0.002;
/** Only the owner decides these, whatever else a role may approve. */
const ASK_STATES = ["waiting", "approved", "declined", "withdrawn", "failed", "all"];
const OWNER_ONLY = new Set(["apply", "save_member", "invite", "issue_key", "revoke_key"]);
const STEP_MAX = 1000;
/** How many records one purge erases, and how many people one invite takes. A person looks through them before approving. */
const PURGE_MAX = 100;
const INVITE_MAX = 20;
const DAYS_MAX = 400;
const FREE_DAYS = 400;
/** How many rooms, people or machines one question about free time looks at. */
const FREE_CHOICES = 100;
const KEEP_REQUESTS_MS = 30 * 86_400_000;
/** Records a job works on in one round. */
const JOB_BATCH = 200;
/** How often changes can set off further changes, one after the other. */
const ROUNDS_MAX = 10;
/** After about 25 days of every six hours a job gives up, before what it already did for that time is forgotten. */
const TRIES_MAX = 100;
/** When a notice that was refused is tried again: seven hours in all. */
const RETRY_MS = [60_000, 600_000, 3_600_000, 6 * 3_600_000];
const UNUSED_FILE_MS = 7 * 86_400_000;
const PUBLIC_LIMIT = "30/minute";
export const PUBLIC: Actor = { id: "public", name: "Visitor", role: "public", kind: "public" };
/** The language an error is written in: that of whoever reads the answer themself, else English. */
const voiceOf = (actor: Actor | null) => voice(actor?.kind === "public" || actor?.onPage ? actor.lang : "en");
const SYSTEM_ACTOR: Actor = { id: "system", name: "Scheduled job", role: "system", kind: "system" };
/** How far back the first look of a connection goes. */
const FIRST_LOOK_MS = 3 * 86_400_000;
/** Lines and notes in one catch-up. It has to stay short, because it uses up the AI's context. */
const NEWS_MAX = 15;
const NOTE_MAX = 600;
/** Visitors send small files unless the role says otherwise, and what no record uses may not pile up. */
const PUBLIC_FILE = 20 * 1024 * 1024;
const PUBLIC_UNUSED = 1024 ** 3;
const UPLOAD_MS = 6 * 86_400_000;
const showSize = (bytes: number) => {
  const step = Math.min(4, Math.floor(Math.log2(Math.max(bytes, 1)) / 10));
  return `${Math.round((bytes / 1024 ** step) * 10) / 10} ${["B", "KB", "MB", "GB", "TB"][step]}`;
};
const sender = (actor: Actor) => (actor.kind === "public" ? "public" : actor.id);
interface Use {
  field: string;
  file: string;
  kind: "field" | "text" | "mention";
}
const mentions = (value: unknown): string[] => {
  const text = typeof value === "string" ? value : value && typeof value === "object" ? JSON.stringify(value) : "";
  return text.includes("file_") ? [...new Set(text.match(/\bfile_\w+/g) ?? [])] : [];
};
/** Messages sent at the same time. */
const MESSAGE_BATCH = 20;
const TIDY_MS = 10 * 60_000;
const HOLD_MAX_MS = 8 * 3_600_000;
/** The fields in which two states of a record differ. */
const differing = (a: Data | null | undefined, b: Data | null | undefined) =>
  [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])].filter((n) => canonical(a?.[n] ?? null) !== canonical(b?.[n] ?? null));
/** A row of the journal, as a change. */
const change = (r: SqlRow): Data => ({ collection: r.collection, record: r.record, before: r.before ? JSON.parse(String(r.before)) : null, after: r.after ? JSON.parse(String(r.after)) : null, reason: r.reason });
/** Of several rows of the journal about one record in one transaction, the last. */
const LAST_IN_TX = "NOT EXISTS (SELECT 1 FROM journal l WHERE l.collection = j.collection AND l.record = j.record AND l.tx = j.tx AND l.seq > j.seq)";
/** What came and went is no change, and neither is what ends up as it was. */
const isChange = ({ before, after }: { before: Data | null; after: Data | null }) => (before && after ? differing(before, after).length > 0 : Boolean(before || after));
/** One change for each record, from a list that can have several of it, the oldest first. */
const netOf = (list: Entry[]): Entry[] => {
  const found = new Map<string, Entry>();
  for (const e of list) {
    const first = found.get(`${e.collection}/${e.record}`);
    found.set(`${e.collection}/${e.record}`, first ? { ...e, version: first.version, before: first.before } : e);
  }
  return [...found.values()].filter(isChange);
};
/** The changes of a transaction. */
const changesOf = (tx: Tx) => [...tx.entries.values()].filter(isChange);

/** What a write answers. Where records are shown, it is worked out once the change is complete. */
type Reply = Data | (() => Data);
interface Glimpse { before: Data | null; after: Data | null; changed: string[]; /** Something else changed too, which this reader may not read. */ partly: boolean; title: string; reason: string | null }

const workOf = (actor: Actor) => actor.work ?? actor.connection ?? null;
const MEMBER_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/** The name an app gives itself. People see it next to requests, so it gets no room to say more than a name. */
export const appName = (name: string) => name.replace(/[\p{C}\p{Z}\s]+/gu, " ").replace(/[^\p{L}\p{N} ._#-]/gu, "").trim().slice(0, 30);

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
  /** Plugins this workspace may use. Only those in the blueprint do anything. */
  readonly plugins: readonly AnyPlugin[];
  private loaded: { rev: number; blueprint: Blueprint } | null = null;

  constructor(db: Db, clock: () => Date = () => new Date(), plugins: readonly AnyPlugin[] = []) {
    let depth = 0;
    this.db = {
      ...db,
      tx: (fn) => {
        depth++;
        try {
          return db.tx(fn);
        } catch (e) {
          // What was kept for a zone went back with everything else.
          this.zones.clear();
          throw e;
        } finally {
          if (!--depth) this.mark = null;
        }
      },
    };
    this.clock = clock;
    this.plugins = plugins;
    createSystem(db);
    // Indexes differ between versions. Opening with a newer version adds the missing ones.
    if (this.rev) db.tx(() => createCollections(db, this.blueprint, this.names()));
    this.upgrade();
  }

  /** Brings a workspace from an earlier version up to date, once. A confirmation the owner decided on must not silently stop working. */
  private upgrade() {
    const format = Number(this.db.all("SELECT value FROM meta WHERE key = 'format'")[0]?.value ?? 1);
    if (format > FORMAT) fail("refused", "This workspace was last used with a newer version of Banto", "Bring this copy up to date: banto upgrade");
    if (format === FORMAT) return;
    this.db.tx(() => {
      const at = this.clock().toISOString();
      const next = format < 2 && this.rev ? liftAsks(this.blueprint) : null;
      if (next)
        this.db.all("INSERT INTO blueprints(rev,at,by,reason,body) VALUES(?,?,?,?,?)", this.rev + 1, at, "system", "Moved confirmations from roles to actions, so that they apply to banto too", JSON.stringify(next));
      this.forget();
      if (this.db.all("SELECT 1 FROM files LIMIT 1").length) {
        // Links used to cover less. Files that nothing uses start their time now, not in the past.
        for (const collection of Object.keys(this.blueprint.collections))
          for (const row of this.db.all(`SELECT id, data FROM ${table(collection)} WHERE deleted_at IS NULL AND instr(data, 'file_') > 0`)) {
            const id = String(row.id);
            for (const { field, file, kind } of this.filesIn(collection, JSON.parse(String(row.data)) as Data))
              if (kind === "mention" || !this.db.all("SELECT 1 FROM links WHERE collection = ? AND record = ? AND field = ? AND file = ?", collection, id, field, file).length)
                this.db.all("INSERT OR IGNORE INTO links(collection,record,field,file) VALUES(?,?,?,?)", collection, id, kind === "text" ? `~${field}` : field, file);
          }
        for (const row of this.db.all("SELECT collection, record, before, after FROM journal WHERE collection IS NOT NULL AND (instr(after, 'file_') OR instr(before, 'file_'))"))
          for (const file of mentions([row.before, row.after]))
            this.db.all("INSERT OR IGNORE INTO file_uses(file,collection,record) VALUES(?,?,?)", file, row.collection!, row.record!);
        this.useBlueprint(at);
        this.db.all("UPDATE files SET used = 1 WHERE EXISTS(SELECT 1 FROM file_uses WHERE file = files.id)");
        for (const { id } of this.db.all("SELECT id FROM files WHERE gone = 0")) this.weigh(String(id), at);
      }
      this.db.all("INSERT OR REPLACE INTO meta(key,value) VALUES('format',?)", String(FORMAT));
    });
    this.forget();
  }

  private useBlueprint(at: string) {
    this.useFiles("", "blueprint", mentions(this.blueprint).map((file) => ({ field: "~", file, kind: "mention" })), at, null);
  }

  // ---- Blueprint ----

  /**
   * Asked for dozens of times in one operation, so it is read once and kept until the operation gives way to the next.
   * Another process may change the blueprint in between, so it is not kept longer.
   */
  get rev(): number {
    if (this.known === null) {
      this.known = Number(this.db.all("SELECT coalesce(max(rev),0) n FROM blueprints")[0]!.n);
      queueMicrotask(() => (this.known = null));
    }
    return this.known;
  }
  private known: number | null = null;

  private forget() {
    this.loaded = null;
    this.known = null;
  }

  get blueprint(): Blueprint {
    const rev = this.rev;
    if (this.loaded?.rev !== rev) {
      const row = this.db.all("SELECT body FROM blueprints WHERE rev = ?", rev)[0];
      this.loaded = { rev, blueprint: row ? (JSON.parse(String(row.body)) as Blueprint) : EMPTY };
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

  role(actor: Actor): Role | null {
    const roles = this.blueprint.roles ?? {};
    return Object.hasOwn(roles, actor.role) ? roles[actor.role]! : null;
  }

  private isOwner = (actor: Actor) => actor.role === "owner" || actor.role === "system";
  private runsWorkspace = (actor: Actor) => this.isOwner(actor) || actor.role === "banto";

  grant(actor: Actor, collection: string, verb: Verb): Grant | null {
    if (this.isOwner(actor)) return {};
    if (actor.role === "banto") return {};
    return grantOf(this.role(actor), collection, verb);
  }

  runGrant(actor: Actor, action: string): Grant | null {
    if (this.runsWorkspace(actor)) return {};
    const run = this.role(actor)?.run ?? {};
    return normalizePermission(Object.hasOwn(run, action) ? run[action] : run["*"]);
  }

  private need(actor: Actor, collection: string, verb: Verb): Grant {
    this.collection(collection);
    const grant = this.grant(actor, collection, verb);
    if (grant) return grant;
    // Someone who cannot read it is not told that it exists.
    if (!this.grant(actor, collection, "read"))
      return fail("not_found", `There is no collection "${collection}"`, "Call describe to see the collections you can use.");
    const words = { read: "read", create: "create in", update: "update", delete: "delete from" };
    return fail("forbidden", `You may not ${words[verb]} "${collection}"`, "Call describe to see what you can do.");
  }

  /** Names of the fields they can read. All of them unless fields is set. */
  readable(actor: Actor, collection: string): Set<string> {
    const grant = this.grant(actor, collection, "read");
    if (!grant) return new Set();
    const all = [...Object.keys(this.collection(collection).fields), ...Object.keys(SYSTEM_FIELDS)];
    return new Set(grant.fields ? ["id", "version", ...grant.fields] : all);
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
      policy: (c, a) => this.policy(actor, c, "read", a, params, now, s.state),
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
    const now = this.clock().getTime();
    if (now - visitors.since >= 60_000) Object.assign(visitors, { since: now, seconds: 0 });
    // What is known to be quick goes on.
    if (!quick.has(sql)) {
      if (visitors.seconds > VISITORS_S) fail("too_many", "Visitors have asked for a lot at once", "Try again in 60 seconds, or ask for less.");
      if ((actor.visit?.seconds ?? 0) > PAGE_S)
        fail("too_large", "One page asks for more than can be answered without keeping everyone else waiting", "Show fewer lists on it, or give the collection an index for what they filter and sort by.");
    }
    const rows = this.query(sql, params);
    const seconds = this.db.cost?.(() => this.sizeOf(collection).length, expected) ?? 0;
    visitors.seconds += seconds;
    if (actor.visit) actor.visit.seconds += seconds;
    if (seconds > QUICK_S) quick.delete(sql);
    else if (quick.size < 500) quick.add(sql);
    return rows;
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
    Number(this.db.all(`SELECT count(*) n FROM (SELECT 1 FROM ${valuesOf(collection, field)} WHERE value = ? LIMIT ${FEW + 1})`, value)[0]!.n) <= FEW;

  private policy(
    actor: Actor, collection: string, verb: Verb, alias: string, params: Params, now: Date, state?: Scope["state"], few?: Scope["few"],
  ): string | null {
    const grant = this.grant(actor, collection, verb);
    if (!grant) return "0";
    if (!grant.where) return null;
    return condition(
      grant.where,
      scope({
        blueprint: this.blueprint,
        params,
        now,
        row: { collection, alias },
        vars: { actor: actorVar(actor) },
        ...(state ? { state } : {}),
        ...(few ? { few } : {}),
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
  private readonly overlaps = new Overlaps(((on: Workspace) => ({
    get blueprint() { return on.blueprint; },
    get zone() { return on.zone; },
    query: (sql, params) => on.query(sql, params),
    evaluate: (...given) => on.evaluate(...given),
    holds: (...given) => on.holds(...given),
    over: (...given) => on.over(...given),
  }) satisfies Reader)(this));
  readonly phones = new Phones(((on: Workspace) => ({
    get db() { return on.db; },
    get name() { return on.blueprint.name; },
    get base() { return on.base; },
    time: () => on.time(),
    member: (id) => on.member(id),
    speaks: (member) => on.speaks(member),
    mayDecide: (person, ask) => on.mayDecide(person, ask),
    opName: (op) => on.opName(op),
    tell: (about, text) => void on.tell(about, text),
    settled: (about) => void on.settled(about),
    settleMessage: (id, attempts, error) => void on.settleMessage(id, attempts, error),
  }) satisfies Home)(this));

  readonly shortcuts = new Shortcuts(((on: Workspace) => ({
    get db() { return on.db; },
    get blueprint() { return on.blueprint; },
    time: () => on.time(),
    member: (id) => on.member(id),
    role: (actor) => on.role(actor),
    personOf: (actor) => on.personOf(actor),
    grant: (...given) => on.grant(...given),
    runGrant: (...given) => on.runGrant(...given),
    find: (actor, input, vars) => on.find(actor, input, undefined, vars),
    summarize: (actor, input, vars) => on.summarize(actor, input, vars),
    checked: (actor, fields, input) => on.checked(fields, input, on.lookup(actor), "badInput"),
    awaited: (id) => on.db.all("SELECT preview FROM asks WHERE state = 'waiting' AND op = 'share_shortcut'")
      .flatMap((r) => (JSON.parse(String(r.preview)) as { shortcut?: Offer }[]).flatMap(({ shortcut }) => (shortcut?.source === id ? [shortcut.version] : []))),
  }) satisfies Desk)(this));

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
  private evaluate(sources: string[], make: (params: Params) => Scope, record?: Subject): SqlValue[] {
    if (!sources.length) return [];
    const params = new Params();
    const s = make(params);
    const { values, from } = computeAll(sources, s);
    const rows = !record ? "(SELECT 1)" : "id" in record
      ? `(SELECT ${record.was ? `id, version, created_at, created_by, updated_at, updated_by, deleted_at, ${params.add(JSON.stringify(record.was))} AS data` : "*"} FROM ${table(record.collection)} WHERE id = ${params.add(record.id)} LIMIT 1)`
      : `(SELECT NULL AS id, 1 AS version, ${params.add(record.at)} AS created_at, ${params.add(record.by)} AS created_by, ${params.add(record.at)} AS updated_at, ${params.add(record.by)} AS updated_by, NULL AS deleted_at, ${params.add(JSON.stringify(record.data))} AS data LIMIT 1)`;
    const row = this.query(`SELECT ${values.map((value, i) => `${value} AS v${i}`).join(", ")} FROM ${from(rows)} r`, params)[0];
    return sources.map((_, i) => row?.[`v${i}`] ?? null);
  }

  /** Whether a condition is true. One that comes out empty is not. */
  private holds = (condition: string, ...rest: [make: (params: Params) => Scope, record?: Subject]) => this.evaluate([condition], ...rest)[0] === 1;

  private raw(collection: string, id: unknown): Row | null {
    const r = this.db.all(`SELECT * FROM ${table(collection)} WHERE id = ?`, String(id))[0];
    return r ? rowOf(r) : null;
  }

  /** The one place that reads with permissions. Lists, single records, expanded references and the answer after a write all come through here. */
  private select(
    actor: Actor, collection: string, clause: (params: Params, s: Scope) => { where: string; extra?: string; order?: string }, options: { html?: boolean; list?: boolean; limit?: number; only?: string[] | undefined; vars?: Record<string, Var> } = {},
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
    Object.assign(s.vars, options.vars);
    const system = Object.keys(SYSTEM_FIELDS).filter((f) => readable.has(f));
    const visible = Object.entries(fields).filter(([name]) => readable.has(name));
    // The limit is for what a caller writes. The computed fields are the workspace's own, and a record always has to be readable.
    const { guard: _, ...own } = s;
    const computed = visible.filter(([, f]) => isComputed(f)).map(([name]) => name);
    const { values, from } = computeAll(computed, own);
    Object.assign(s.state, { lookups: 0, size: 0, length: 0, steps: 0, walks: 0 });
    const policy = this.policy(actor, collection, "read", "r", params, now, s.state, s.few);
    const { where, extra = "", order = "" } = clause(params, s);
    const yesNo = new Set(visible.filter(([, f]) => f.type === "formula" && isCondition(f.expr, this.blueprint, collection)).map(([name]) => name));
    // The rows are chosen and put in order first. Only for those that come out is anything computed.
    const chosen = `(SELECT r.*${extra} FROM ${table(collection)} r WHERE r.deleted_at IS NULL${policy ? ` AND (${policy})` : ""} AND (${where})${order || " LIMIT -1"})`;
    const sorts = [...extra.matchAll(/ AS ("\$s\d+")/g)].map((m) => m[1]!);
    const columns = [...system.map((f) => `${column("r", f)} AS "${f}"`), ...computed.map((name, i) => `${values[i]} AS "x_${name}"`), 'r.data AS "$data"', ...sorts];
    const sql = `SELECT ${columns.join(", ")} FROM ${from(chosen)} r`;
    const rows = this.asked(actor, collection, sql, params);
    return rows.map((row) => {
      const data = JSON.parse(String(row.$data)) as Data;
      const out: Record_ & { $sort?: SqlValue[] } = { id: String(row.id) };
      for (const f of system) out[f] = row[f];
      for (const [name, field] of visible) {
        const value = yesNo.has(name) ? row[`x_${name}`] === null ? null : row[`x_${name}`] === 1 : isComputed(field) ? fromSql(field, row[`x_${name}`]) : (data[name] ?? null);
        out[name] = options.html && field.type === "markdown" && typeof value === "string" ? toHtml(value) : value;
      }
      const keys = Object.keys(row).filter((k) => k.startsWith("$s"));
      if (keys.length) Object.defineProperty(out, "$sort", { value: keys.map((k) => row[k]!), enumerable: false });
      return out;
    });
  }

  private visible(actor: Actor, collection: string, id: string, options: { html?: boolean; only?: string[] | undefined } = {}): Record_ | null {
    if (!this.grant(actor, collection, "read")) return null;
    return this.select(actor, collection, (p) => ({ where: `r.id = ${p.add(id)}` }), options)[0] ?? null;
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
        ids.length && this.grant(actor, field.to, "read")
          ? this.select(actor, field.to, (p) => ({ where: `r.id IN (SELECT value FROM ${p.each(ids)})` })).map((r) => [r.id, r])
          : [],
      );
      // What they cannot see is returned as if it were not there.
      for (const r of records) {
        const value = r[name];
        r[name] = Array.isArray(value)
          ? value.map((id) => found.get(id)).filter(Boolean)
          : value == null ? null : (found.get(value as string) ?? null);
      }
    }
  }

  find(actor: Actor, input: Data, limit = Math.min(Math.max(1, Number(input.limit ?? PAGE)), PAGE_MAX), vars: Record<string, Var> = {}) {
    const { collection, where, search, expand, html } = input as {
      collection: string; where?: string; search?: string; expand?: string[]; html?: boolean;
    };
    this.need(actor, collection, "read");
    const def = this.collection(collection);
    const readable = this.readable(actor, collection);
    const sort = orderOf((input.sort as string | undefined) ?? def.sort ?? "-createdAt");
    if (sort.length > SORT_MAX) return fail("invalid", `sort takes at most ${SORT_MAX - 1} fields`);
    // The usual order may go by a field this reader cannot see. Then the cursor, which holds its value, is sealed.
    const sealed = sort.every((k) => readable.has(k.name)) ? null : `${collection}:${sort.map((k) => `${k.desc}${k.name}`).join()}`;
    const after = input.cursor === undefined ? null : readCursor(String(input.cursor), sort.length, sealed === null ? null : { key: this.hookSecret, about: sealed });

    const rows = this.select(
      actor, collection,
      (p, s) => {
        // The default order comes from the blueprint. Only the caller's own order is limited to fields they can read.
        const { guard: _, ...trusted } = s;
        const extra = sort.map((k, i) => `, ${compile(k.name, input.sort === undefined ? trusted : s)} AS "$s${i}"`).join("");
        const keys = sort.map((_, i) => `"$s${i}"`);
        const conditions = ["1"];
        if (where) conditions.push(`(${condition(where, s)})`);
        if (search) {
          const texts = Object.entries(def.fields).filter(
            ([name, f]) => readable.has(name) && ["text", "markdown", "select"].includes(f.type),
          );
          const near = candidates(this.db, def, collection, search);
          if (near) conditions.push(`r.id IN (SELECT value FROM json_each(${p.add(JSON.stringify(near))}))`);
          else {
            // Common words are found soon. Now and then all records are gone through.
            s.state.walks++;
            s.weighs?.(s.state);
          }
          const needle = `lower(${p.add(search)})`;
          conditions.push(`(${texts.map(([name]) => `instr(lower(${column("r", name)}),${needle}) > 0`).join(" OR ") || "0"})`);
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
        return { where: conditions.join(" AND "), extra, order: ` ORDER BY ${order} LIMIT ${limit + 1}` };
      },
      { html: html === true, list: true, limit: limit + 1, only: input.fields ? [...(input.fields as string[]), ...(expand ?? [])] : undefined, vars },
    );
    const more = rows.length > limit;
    const records = rows.slice(0, limit);
    const cursor = more ? writeCursor(records.at(-1)!.$sort!, sealed === null ? null : { key: this.hookSecret, about: sealed }) : null;
    this.expand(actor, collection, records, expand);
    return { records: records as Record_[], next: cursor, ...(html ? this.showing(actor, collection, expand) : {}) };
  }

  /** The fields by which a plugin finds records. */
  private names(bp: Blueprint = this.blueprint) {
    return active(this.plugins, bp).flatMap(({ plugin, config }) => plugin.names?.(config, bp) ?? []);
  }

  /** The record that had this value here before, if this reader may see it now, could see it then, and it has another one now. */
  former(actor: Actor, collection: string, field: string, value: string): string | null {
    if (!this.names().some((n) => n.collection === collection && n.field === field) || !this.grant(actor, collection, "read") || !this.readable(actor, collection).has(field)) return null;
    const ids = new Set(this.db.all(formerly(collection, field), value).map((r) => String(r.record)));
    for (const id of ids) {
      const now = this.visible(actor, collection, id, { only: [field] })?.[field];
      if (typeof now === "string" && now && now !== value && this.wasSeen(actor, collection, id, field, value)) return id;
    }
    return null;
  }

  /** Whether this reader could see the record while it had this value. What a draft was called stays among those who wrote it. */
  private wasSeen(actor: Actor, collection: string, id: string, field: string, value: string): boolean {
    const { where } = this.grant(actor, collection, "read")!;
    // Each state it was in ended with an entry. Whatever was going to show by itself, at a time set before, had shown by then.
    return !where || this.db.all(stagesOf(field), collection, id, value).some(({ at, before }) =>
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
    const { collection, id, expand, html } = input as { collection: string; id: string; expand?: string[]; html?: boolean };
    this.need(actor, collection, "read");
    const found = this.visible(actor, collection, id, { html: html === true, only: input.fields ? [...(input.fields as string[]), ...(expand ?? [])] : undefined });
    if (!found) return fail("not_found", `There is no "${id}" in ${collection}`);
    this.expand(actor, collection, [found], expand);
    return { record: found, ...(html ? this.showing(actor, collection, expand) : {}) };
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
    for (const [name, field] of own) if (field.type === "ref" && expand.includes(name) && this.grant(actor, field.to, "read")) collect(seen(field.to), `${name}.`);
    return { html: own.filter(([, f]) => f.type === "markdown").map(([n]) => n), labels, zone: this.zone };
  }

  summarize(actor: Actor, input: Data, vars: Record<string, Var> = {}) {
    const { collection, where } = input as { collection: string; where?: string };
    this.need(actor, collection, "read");
    const groups = [input.group ?? []].flat() as string[];
    if (groups.length > GROUP_MAX || new Set(groups.map((g) => g.trim())).size < groups.length) return fail("invalid", `group takes up to ${GROUP_MAX} different things`);
    const measures = (input.measures as Record<string, string> | undefined) ?? { count: "count()" };
    if (Object.keys(measures).length > MEASURE_MAX) fail("invalid", `measures takes up to ${MEASURE_MAX} at once`, "Ask again for the others.");
    const params = new Params();
    const now = this.clock();
    const s = this.userScope(actor, collection, "r", params, now);
    s.few = this.few;
    Object.assign(s.vars, vars);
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
    const valueOf = (source: string, within = false) => {
      const again = asked.filter((other) => other === source).length > 1;
      if (!again) return compile(source, s, within);
      const known = seen.get(source);
      if (known) return known;
      const sql = compile(source, s);
      const name = sql.includes("SELECT") || isLong(sql) ? `"$m${shared.push(sql) - 1}"` : sql;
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
        const sql = `${call[1]}(${inner ? valueOf(inner, /sum|avg/.test(call[1]!)) : "*"})`;
        return `${/sum|avg/.test(call[1]!) ? summed(inner, collection, this.blueprint, sql) : sql} AS m${i}`;
      }),
    ];
    const policy = this.policy(actor, collection, "read", "r", params, now, s.state, s.few);
    const filter = where ? ` AND (${condition(where, s)})` : "";
    const sort = String(input.sort ?? "");
    const wanted = names.indexOf(sort.replace(/^-/, ""));
    if (sort && wanted < 0) fail("invalid", `You can sort by ${names.join(", ")}`);
    // How many have one tag: the table of values knows, and nobody who asks is kept from some of the records.
    const quick = where && !policy && !groups.length && columns.every((c) => c.startsWith("count(*)")) ? listed(where, s) : null;
    const chosen = ` WHERE r.deleted_at IS NULL${policy ? ` AND (${policy})` : ""}${filter}`;
    const source = shared.length ? `(SELECT r.*, ${shared.map((sql, i) => `${sql} AS "$m${i}"`).join(", ")} FROM ${table(collection)} r${chosen} LIMIT -1) r` : `${table(collection)} r`;
    const sql =
      `SELECT ${columns.join(", ")} FROM ` + (quick ?? `${source}${keys.map((g, i) => several[i] ? ` LEFT JOIN json_each(${g}) e${i}` : "").join("")}${shared.length ? "" : chosen}`) +
        (groups.length ? ` GROUP BY ${groups.map((_, i) => i + 1).join(",")}` : "") +
        (names.length && (groups.length || sort) ? ` ORDER BY ${sort ? `${wanted + 1}${sort.startsWith("-") ? " DESC" : ""}` : "1"}` : "") +
        ` LIMIT 1000`;
    const rows = this.asked(actor, collection, sql, params);
    return { rows: rows.map((row) => Object.fromEntries(Object.values(row).map((v, i) => [names[i]!, yesNo[i] && v !== null ? v === 1 : v]))) };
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
        return JSON.parse(String(known.response)) as Data;
      }
    }
    const remember = (response: Data) => {
      if (key)
        this.db.all("INSERT INTO requests(actor,id,hash,response,at) VALUES(?,?,?,?,?)", actor.id, key, hash, JSON.stringify(response), this.clock().toISOString());
    };
    try {
      return this.db.tx(() => {
        const tx = this.begin(actor, op, options.reason, approver);
        const { result, around } = this.concluded(tx, fn(tx));
        if (options.preview) {
          tx.answer = result.answer as Data | undefined;
          const places = [...around, ...this.readersOf(around)];
          tx.around = { places, after: this.totalsOf(actor, places) };
        }
        if (options.preview || tx.asks.length) throw new Rollback(tx);
        const alsoRan = tx.ran.names.size && actor.kind !== "public" ? { alsoRan: [...tx.ran.names] } : {};
        const response = changesOf(tx).length || tx.notes.length ? { ...result, ...alsoRan, tx: tx.id } : result;
        this.commit(tx);
        remember(response);
        return response;
      });
    } catch (e) {
      // Do not keep a blueprint read inside a transaction that was rolled back.
      this.forget();
      if (!(e instanceof Rollback)) throw e;
      const { tx } = e;
      const changes = this.previewOf(tx);
      if (options.preview)
        return {
          preview: true,
          ...(tx.asks.length ? { needsApproval: reasons(tx.asks), ...this.namedIn(tx.asks) } : {}),
          changes: this.runsWorkspace(actor) ? changes : this.previewFor(actor, changes),
          ...this.moved(actor, tx),
          ...(tx.answer ? { answer: tx.answer } : {}),
          ...tx.more,
          ...(tx.told.length && this.runsWorkspace(actor) ? { notices: tx.told.map(({ sent: _, ...n }) => n) } : {}),
        };
      return this.db.tx(() => {
        const id = newId("ask", tx.now.getTime());
        const basis = { now: tx.now.toISOString(), entries: changesOf(tx), rev: this.rev };
        const { origin: _, ...who } = actor;
        const named = tx.asks.some((n) => n.by !== undefined) ? [...new Set(tx.asks.map((n) => (n.by === undefined ? ANY_ROLE : n.by)))] : null;
        this.db.all(
          "INSERT INTO asks(id,at,actor,op,subject,input,reason,why,preview,basis,named,state) VALUES(?,?,?,?,?,?,?,?,?,?,?,'waiting')",
          id, tx.now.toISOString(), JSON.stringify(who), op, JSON.stringify([...tx.subjects]), JSON.stringify(input),
          tx.reason, JSON.stringify(reasons(tx.asks)), JSON.stringify(changes), JSON.stringify(basis), named ? JSON.stringify(named) : null,
        );
        this.enqueue({ ...tx, events: [{ event: "ask.create" }] }, { id, url: `${this.base}/ask/${id}`, title: this.opName(op), reason: tx.reason });
        this.phones.ringFor({ actor, op, subject: [...tx.subjects], named }, tx.now);
        const response = {
          // A visitor can ask with the id how it stands. The condition is the business of the workspace.
          asked: actor.kind === "public" ? { id } : { id, why: reasons(tx.asks), ...this.namedIn(tx.asks), ...this.notYours(actor, { actor, op, subject: [...tx.subjects], named }) },
          message: "Nothing has changed yet. This waits for a person to approve it, and then runs exactly as shown.",
        };
        remember(response);
        return response;
      });
    }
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
          for (const row of this.db.all(`SELECT id FROM ${table(collection)} r WHERE r.deleted_at IS NULL AND ${column("r", name)} = ? LIMIT ${TOTALS_MAX}`, id)) {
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
      if (!names.length || !this.grant(actor, collection, "read")) continue;
      const ids = some.filter((p) => p.collection === collection).map((p) => p.id);
      for (const r of this.select(actor, collection, (p) => ({ where: `r.id IN (SELECT value FROM ${p.each(ids)})` })))
        found.set(`${collection}/${r.id}`, Object.fromEntries(names.filter((n) => n in r).map((n) => [n, r[n]])));
    }
    return found;
  }

  /** What a tried change does to computed fields: totals, seats left, balances. */
  private moved(actor: Actor, { around }: Tx): Data {
    if (!around?.after.size) return {};
    const before = this.totalsOf(actor, around.places);
    const computed = around.places.flatMap(({ collection, id }) => {
      const [old, now] = [before.get(`${collection}/${id}`), around.after.get(`${collection}/${id}`)];
      const names = Object.keys(now ?? {}).filter((n) => canonical(old?.[n] ?? null) !== canonical(now![n] ?? null));
      const pick = (d: Data) => Object.fromEntries(names.map((n) => [n, d[n] ?? null]));
      return names.length ? [{ collection, record: id, before: old ? pick(old) : null, after: pick(now!) }] : [];
    });
    return computed.length ? { computed, ...(around.places.length > TOTALS_MAX ? { computedOf: `${TOTALS_MAX} of the ${around.places.length} records around this change` } : {}) } : {};
  }

  private begin(actor: Actor, op: string, reason: string | null = null, approver: string | null = null): Tx {
    const now = this.clock();
    return { id: newId("tx", now.getTime()), now, actor, op, reason, approver, entries: new Map(), was: new Map(), fresh: new Set(), ran: { names: new Set(), done: new Set(), made: new Map() }, asks: [], subjects: new Set(), events: [], notes: [], shown: [], told: [], last: [] };
  }

  private countWrite(actor: Actor, op = "", count = 1) {
    const own = this.role(actor)?.limit;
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

  private previewFor(actor: Actor, changes: Data[]): Data[] {
    const seen = this.glimpse(actor, changes);
    return changes.map((change, i) => {
      if (!change.collection) return change;
      const part = seen[i];
      // A collection they have nothing to do with is not there for them, so it is not named either.
      const known = this.blueprint.collections[String(change.collection)] && (["read", "create", "update", "delete"] as const).some((v) => this.grant(actor, String(change.collection), v));
      if (!part) return { ...(known ? { collection: change.collection } : {}), kind: change.kind, before: null, after: null };
      return { ...change, title: part.title, before: part.before, after: part.after };
    });
  }

  /**
   * What someone sees of changes to records, whether they are in the journal, waiting to be approved, prepared, or just tried. Every
   * answer that tells of a change gets it here, so that none can show more than the reader may read. null stands for a change they do
   * not hear of. stored says that the changes have happened, rather than being planned.
   */
  private glimpse(actor: Actor, changes: Data[], stored = false): (Glimpse | null)[] {
    const all = this.runsWorkspace(actor);
    const seen = all ? null : this.seenIn(actor, changes, stored);
    // A planned change holds only what changes, and the record is called by all of it.
    const whole = new Map<string, Data>();
    const parts = stored ? [] : changes.filter((c, i) => c.before && c.after && this.blueprint.collections[String(c.collection)] && (!seen || seen.has(i)));
    for (const collection of new Set(parts.map((c) => String(c.collection))))
      for (const { id, data } of this.rowsFor(null, collection, parts.filter((c) => c.collection === collection).map((c) => String(c.record)))) whole.set(id, data);
    const titles = this.titlesOf(actor, changes.map((c, i) => ({ collection: seen && !seen.has(i) ? "" : String(c.collection), data: { ...whole.get(String(c.record)), ...((c.after ?? c.before) as Data | null) } })));
    return changes.map((c, i) => {
      if (seen && !seen.has(i)) return null;
      const may = all ? null : this.readable(actor, String(c.collection));
      const pick = (d: unknown) => (d ? (may ? Object.fromEntries(Object.entries(d as Data).filter(([n]) => may.has(n))) : (d as Data)) : null);
      const [before, after] = [pick(c.before), pick(c.after)];
      const changed = differing(before, after);
      // What was written about a change can tell what the hidden part of it was.
      const partly = !!may && differing(c.before as Data | null, c.after as Data | null).some((n) => !may.has(n));
      if (stored && partly && before && after && !changed.length) return null;
      return { before, after, changed, partly, title: titles[i]!, reason: partly ? null : ((c.reason as string | null | undefined) ?? null) };
    });
  }

  /** Which of the changes are about records this reader may see: as they are now, or for new ones, as they will be. */
  private seenIn(actor: Actor, changes: Data[], stored = false): Set<number> {
    const seen = new Set<number>();
    const wanted = new Map<string, number[]>();
    changes.forEach((c, i) => {
      if (!c.collection) return;
      const grant = this.blueprint.collections[String(c.collection)] && this.grant(actor, String(c.collection), "read");
      if (grant && !grant.where) seen.add(i);
      else if (grant) wanted.set(String(c.collection), [...(wanted.get(String(c.collection)) ?? []), i]);
    });
    for (const [collection, list] of wanted)
      for (const fresh of [false, true]) {
        const some = list.filter((i) => (!stored && !changes[i]!.before) === fresh);
        if (!some.length) continue;
        const params = new Params();
        const now = this.clock();
        const [at, by] = [now.toISOString(), actor.id];
        const from = fresh
          ? `(SELECT json_extract(j.value,'$.id') AS id, 1 AS version, ${params.add(at)} AS created_at, ${params.add(by)} AS created_by, ${params.add(at)} AS updated_at, ${params.add(by)} AS updated_by, NULL AS deleted_at, json_extract(j.value,'$.data') AS data FROM ${params.each(some.map((i) => ({ id: changes[i]!.record, data: changes[i]!.after ?? {} })))} j) r WHERE 1`
          : `${table(collection)} r WHERE r.deleted_at IS NULL AND r.id IN (SELECT value FROM ${params.each(some.map((i) => changes[i]!.record))})`;
        const policy = this.policy(actor, collection, "read", "r", params, now);
        const found = new Set(this.query(`SELECT r.id AS id FROM ${from}${policy ? ` AND (${policy})` : ""}`, params).map((r) => r.id));
        for (const i of some) if (found.has(String(changes[i]!.record))) seen.add(i);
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
      if (limited && !this.grant(limited, to, "read")) continue;
      const rows = this.rowsFor(limited, to, [...ids]);
      const titles = this.titlesOf(limited, rows.map(({ data }) => ({ collection: to, data })));
      rows.forEach((row, i) => { if (titles[i] || !limited) names[row.id] = titles[i] || row.id; });
    }
    return names;
  }

  /**
   * What records are called, wherever they are named. One without a text of its own goes by the first record it refers to, such as the
   * customer of a quote. For a reader, only from what they may read, there too. null is for the workspace itself.
   */
  private titlesOf(reader: Actor | null, list: { collection: string; data: Data }[]): string[] {
    const limited = reader && !this.runsWorkspace(reader) ? reader : null;
    const may = new Map<string, Set<string>>();
    const own = (collection: string, data: Data): string => {
      if (!limited) return this.titleOf(collection, data);
      if (!may.has(collection)) may.set(collection, this.blueprint.collections[collection] ? this.readable(limited, collection) : new Set());
      return this.titleOf(collection, data, may.get(collection));
    };
    const titles = list.map(({ collection, data }) => own(collection, data));
    const wanted = new Map<string, Map<string, number[]>>();
    list.forEach(({ collection, data }, i) => {
      if (titles[i]) return;
      const [name, field] = Object.entries(this.blueprint.collections[collection]?.fields ?? {}).find(([n, f]) => f.type === "ref" && !f.multiple && data[n] && (may.get(collection)?.has(n) ?? true)) ?? [];
      if (field?.type !== "ref" || !this.blueprint.collections[field.to] || (limited && !this.grant(limited, field.to, "read"))) return;
      const of = wanted.get(field.to) ?? new Map<string, number[]>();
      of.set(String(data[name!]), [...(of.get(String(data[name!])) ?? []), i]);
      wanted.set(field.to, of);
    });
    for (const [to, of] of wanted)
      for (const row of this.rowsFor(limited, to, [...of.keys()])) for (const i of of.get(row.id)!) titles[i] = own(to, row.data);
    return titles;
  }

  /** Records by their ids, deleted ones too. For a reader, only those they may see. */
  private rowsFor(limited: Actor | null, collection: string, ids: string[]): { id: string; data: Data }[] {
    const params = new Params();
    const where = `r.id IN (SELECT value FROM ${params.each(ids)})`;
    const policy = limited && this.policy(limited, collection, "read", "r", params, this.clock());
    return this.query(`SELECT r.id AS id, r.data AS data FROM ${table(collection)} r WHERE ${where}${limited ? ` AND r.deleted_at IS NULL${policy ? ` AND (${policy})` : ""}` : ""}`, params)
      .map((row) => ({ id: String(row.id), data: JSON.parse(String(row.data)) as Data }));
  }

  private titleOf(collection: string, data: Data, may?: Set<string>): string {
    const fields = this.blueprint.collections[collection]?.fields ?? {};
    const name = Object.keys(fields).find((n) => fields[n]!.type === "text" && typeof data[n] === "string" && data[n] && (may?.has(n) ?? true));
    return name ? String(data[name]).slice(0, 80) : "";
  }

  // ---- Writing: one record ----

  private put(tx: Tx, collection: string, id: string, before: Row | null, after: Data | null): number {
    const live = before && !before.deletedAt ? before.data : null;
    const key = `${collection}/${id}`;
    const known = tx.entries.get(key);
    const at = tx.now.toISOString();
    tx.subjects.add(collection);
    const uses = after ? this.filesIn(collection, after) : [];
    const use = () => {
      if (before || uses.length) this.useFiles(collection, id, uses, at, { by: tx.author ? [tx.actor, tx.author] : [tx.actor], again: tx.op === "undo" || tx.op === "restore" });
    };
    if (!known && before && live && after && !isChange({ before: live, after })) {
      use();
      return before.version;
    }
    const version = known?.version ?? (before?.version ?? 0) + 1;
    if (before && !tx.was.has(key)) tx.was.set(key, before);
    this.db.all(
      `INSERT INTO ${table(collection)}(id,version,created_at,created_by,updated_at,updated_by,deleted_at,data) VALUES(?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET version=excluded.version, updated_at=excluded.updated_at,
         updated_by=excluded.updated_by, deleted_at=excluded.deleted_at, data=excluded.data`,
      id, version, at, tx.actor.id, at, tx.actor.id, after ? null : at, JSON.stringify(after ?? before?.data ?? {}),
    );
    indexRecord(this.db, this.blueprint.collections[collection], collection, id, live, after);
    tx.entries.set(key, { collection, record: id, version, before: known ? known.before : live, after });
    tx.fresh.add(key);
    use();
    return version;
  }

  /** The files a record uses. A field of type file and /files/<id> in Markdown also show the file to whoever may read the field; any other mention only keeps it. */
  private filesIn(collection: string, data: Data): Use[] {
    const fields = this.blueprint.collections[collection]?.fields ?? {};
    return Object.entries(data).flatMap(([field, value]): Use[] => {
      const type = fields[field]?.type;
      if (type === "file") return ([value ?? []].flat() as unknown[]).map((file) => ({ field, file: String(file), kind: "field" }));
      const shown = type === "markdown" && typeof value === "string" ? [...value.matchAll(/\/files\/(file_\w+)/g)].map((m) => m[1]!) : [];
      return [...shown.map((file): Use => ({ field, file, kind: "text" })), ...mentions(value).filter((f) => !shown.includes(f)).map((file): Use => ({ field: `~${field}`, file, kind: "mention" }))];
    });
  }

  /** Records what uses which file. A file nothing uses starts its way out at that moment; using it again calls it back. */
  private useFiles(collection: string, record: string, uses: Use[], at: string, writers: { by: Actor[]; again: boolean } | null) {
    const old = this.db.all("DELETE FROM links WHERE collection = ? AND record = ? RETURNING field, file", collection, record);
    const linked = new Set(old.map((l) => `${l.field}/${l.file}`));
    for (const { field, file, kind } of uses) {
      // Writing an id into a text must not publish a file the writer cannot see. It counts as a mention, and stays one when
      // somebody else changes the record or brings the text back, until someone who may open the file writes it in anew.
      const mark = [file, `~${collection}`, `${record}/${field}`] as const;
      const hidden = kind === "text" && writers !== null && !linked.has(`${field}/${file}`) && (linked.has(`~${field}/${file}`)
        || (writers.again && this.db.all("SELECT 1 FROM file_uses WHERE file = ? AND collection = ? AND record = ?", ...mark).length > 0)
        || !this.db.all("SELECT 1 FROM files WHERE id = ?", file).length || !writers.by.every((actor) => this.canOpen(actor, file)));
      if (hidden) this.db.all("INSERT OR IGNORE INTO file_uses(file,collection,record) VALUES(?,?,?)", ...mark);
      else if (kind === "text" && writers) this.db.all("DELETE FROM file_uses WHERE file = ? AND collection = ? AND record = ?", ...mark);
      this.db.all("INSERT OR IGNORE INTO links(collection,record,field,file) VALUES(?,?,?,?)", collection, record, hidden ? `~${field}` : field, file);
      // Also what earlier versions used, so that nothing ever has to search the journal for it.
      this.db.all("INSERT OR IGNORE INTO file_uses(file,collection,record) VALUES(?,?,?)", file, collection, record);
    }
    for (const file of new Set([...uses.map((u) => u.file), ...old.map((l) => String(l.file))])) this.weigh(file, at);
  }

  /** Decides until when a file stays. */
  private weigh(id: string, at: string) {
    const row = this.db.all("SELECT used, free_at FROM files WHERE id = ? AND gone = 0", id)[0];
    if (!row) return;
    if (this.db.all("SELECT 1 FROM links WHERE file = ? LIMIT 1", id).length) {
      this.db.all("UPDATE files SET used = 1, free_at = NULL, due_at = NULL WHERE id = ?", id);
      return;
    }
    const free = String(row.free_at ?? at);
    // With several collections, the one that keeps files longest decides.
    const { keepFiles, collections } = this.blueprint;
    const users = this.db.all("SELECT DISTINCT collection FROM file_uses WHERE file = ? AND collection != '' AND collection NOT LIKE '~%'", id).map((r) => keepMs(collections[String(r.collection)]?.keepFiles ?? keepFiles));
    const keep = !row.used ? UNUSED_FILE_MS : users.length ? Math.max(...users) : keepMs(keepFiles);
    this.db.all("UPDATE files SET free_at = ?, due_at = ? WHERE id = ?", free, keep === Infinity ? null : new Date(Date.parse(free) + keep).toISOString(), id);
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
        if (!file || (actor && !this.canOpen(actor, id))) return speak.t("noFile", { id });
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
    const [plain, needy] = [later.filter(([, , e]) => !own.some((f) => words(e).has(f))), later.filter(([, , e]) => own.some((f) => words(e).has(f)))];
    const record = on?.id ? { collection: on.collection, id: on.id } : undefined;
    this.evaluate(plain.map(([, , e]) => e), make, record).forEach((value, i) => (out[plain[i]![0]] = made(plain[i]![1], value)));
    // One after another, and first the ones that others use, wherever they stand in the blueprint.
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
      out[name] = made(field, this.evaluate([source], make, { data: seen, at: tx.now.toISOString(), by: tx.actor.id })[0]);
      settle(name);
    }
    return out;
  }

  /** Whether the caller may write these fields directly. */
  private writable(actor: Actor, collection: string, grant: Grant, data: Data) {
    const fields = this.collection(collection).fields;
    const readable = this.readable(actor, collection);
    for (const name of Object.keys(data)) {
      const field = Object.hasOwn(fields, name) ? fields[name] : undefined;
      const hidden = grant.fields ? !grant.fields.includes(name) : !this.runsWorkspace(actor) && field && readable.size > 0 && !readable.has(name);
      if (hidden)
        fail("forbidden", `You may not write ${name}`, grant.fields ? `You can write: ${grant.fields.join(", ")}` : undefined);
      if (field?.locked) {
        const actions = Object.entries(this.blueprint.actions ?? {})
          .filter(([a, def]) => this.runGrant(actor, a) && def.steps.some((s) => s.set && name in s.set && (s.create === collection || (def.on === collection && !s.create && !s.update))))
          .map(([a]) => a);
        fail("forbidden", `${name} cannot be changed directly, only by an action`, actions.length ? `Actions you can use: ${actions.join(", ")}` : undefined);
      }
    }
  }

  /** Applies row conditions and confirmations to the record as it will be. */
  private enforce(tx: Tx, collection: string, id: string, verb: Verb, grant: Grant) {
    const make = this.over(collection, tx.now, { actor: actorVar(tx.actor) });
    if (grant.where && !this.holds(grant.where, make, { collection, id })) {
      if (verb === "create") fail("forbidden", `You may not create this in ${collection}`);
      fail("not_found", `There is no "${id}" in ${collection}`);
    }
    // Something the change sets off can still fill in what the condition looks at. Of what is deleted, nothing is left to look at then.
    const judge = () => this.maybeAsk(tx, { ...grant, approver: this.collection(collection).approver }, `${verb} in ${collection}`, make, { collection, id, was: tx.entries.get(`${collection}/${id}`)?.before ?? null });
    if (verb === "delete") judge();
    else if (grant.ask)
      tx.last.push(() => {
        const change = tx.entries.get(`${collection}/${id}`);
        if (change && isChange(change)) judge();
      });
  }

  private maybeAsk(tx: Tx, grant: { ask?: Grant["ask"]; approver?: string | undefined }, what: string, make: (p: Params) => Scope, record?: { collection: string; id: string; was?: Data | null }) {
    if (!grant.ask || tx.approver) return;
    const { was: _, ...asItIs } = record ?? { collection: "", id: "" };
    // When the condition cannot be computed, ask a person.
    if (typeof grant.ask === "string" && this.evaluate([grant.ask], make, record && asItIs)[0] === 0) return;
    tx.asks.push({ why: typeof grant.ask === "string" ? `${what} (${grant.ask})` : what, ...(grant.approver ? { by: this.approverOf(grant.approver, tx.actor, make, record) } : {}) });
  }

  /** Who alone may approve besides the owner, going by the record as it was: a change does not choose who decides about it. null when nobody is there, or only the one who asks: nobody approves their own. */
  private approverOf(approver: string, asker: Actor, make: (p: Params) => Scope, record?: Subject): string | null {
    return this.unless(asker, isExpression(approver) ? this.evaluate([approver.slice(1)], make, record)[0] : roleOrMember(this.blueprint, approver));
  }

  private unless = (asker: Actor, by: SqlValue | undefined): string | null => (by != null && this.peopleOf(String(by)).some((p) => p.id !== asker.id) ? String(by) : null);

  /** The people a member id, or what roleOrMember() gives, stands for. */
  private peopleOf(who: string): { id: string; phone: boolean }[] {
    const role = who.startsWith(ROLE);
    return this.db.all(`SELECT id, EXISTS (SELECT 1 FROM devices WHERE member = m.id) AS phone FROM members m WHERE disabled = 0 AND kind = 'person' AND ${role ? "role" : "id"} = ? ORDER BY created_at LIMIT 100`, role ? who.slice(ROLE.length) : who)
      .map((r) => ({ id: String(r.id), phone: r.phone === 1 }));
  }

  /** Whom an AI can say it waits for. */
  private namedIn(asks: Need[]): Data {
    const by = [...new Set(asks.flatMap((n) => (n.by === undefined ? [] : [n.by?.replace(ROLE, "") ?? "owner"])))];
    if (!by.length) return {};
    const approver = by.length === 1 ? by[0]! : "owner";
    const name = this.blueprint.roles?.[approver]?.label ?? this.member(approver)?.name;
    return { approver, ...(name && name !== approver ? { approverName: name } : {}) };
  }

  /** An AI whose person cannot decide has nobody to show a link to, and waits for nothing. */
  private notYours(actor: Actor, ask: Waiting): Data {
    return actor.kind !== "agent" || this.forPerson(actor, ask) ? {} : { yourPersonCanDecide: false, note: "Someone else decides this, not the person you work for. Tell them that it waits and for whom, and do not wait yourself. news in describe says later how it ended." };
  }

  private createOne(tx: Tx, collection: string, data: Data, look = this.lookup(tx.actor), id = newId(collection.slice(0, 4).replace(/_/g, ""), tx.now.getTime())): string {
    const grant = this.need(tx.actor, collection, "create");
    this.writable(tx.actor, collection, grant, tx.fills?.length ? Object.fromEntries(Object.entries(data).filter(([n]) => !tx.fills!.includes(n))) : data);
    const fields = this.collection(collection).fields;
    const clean = this.filled(tx, fields, data, { collection }, look, "notCreated");
    this.put(tx, collection, id, null, clean);
    this.enforce(tx, collection, id, "create", grant);
    return id;
  }

  /** Returns the record as written. Someone who cannot read it, such as a public form, only gets the id. */
  private after(actor: Actor, collection: string, id: string): Record_ {
    return this.visible(actor, collection, id) ?? { id };
  }

  /** Ends a write, with all it set off. Only then is there an answer, so that it tells how things ended up. */
  private concluded(tx: Tx, reply: Reply) {
    const around = this.settle(tx);
    const sent = tx.told.filter((n) => n.sent).map(({ member, state }) => ({ member, state }));
    return { result: { ...(typeof reply === "function" ? reply() : reply), ...(sent.length && this.runsWorkspace(tx.actor) ? { told: sent } : {}) } as Data, around };
  }

  create(actor: Actor, input: Data, options: WriteOptions) {
    const { collection, data, records } = input as { collection: string; data?: Data; records?: Data[] };
    if (!data === !records) fail("invalid", "Send either data or records");
    if (records && (!records.length || records.length > PAGE_MAX)) fail("invalid", `records takes 1 to ${PAGE_MAX} items`);
    return this.write(actor, "create", input, options, (tx) => {
      if (data) {
        const id = this.createOne(tx, collection, data);
        return () => ({ record: this.after(actor, collection, id) });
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
        if (e instanceof BantoError && items.length > 1) return fail(e.code, `Item ${i + 1}: ${e.message}`, `${e.hint ? `${e.hint} ` : ""}Nothing was saved.`, e.details, e.say);
        throw e;
      }
    });
  }

  /** Whoever cannot see a record is not told that it exists. Whoever can hears why they may not change it. */
  private outOfReach(actor: Actor, collection: string, id: string, where: string): never {
    if (id && this.visible(actor, collection, id)) return fail("forbidden", `You may not do this with "${id}" as it is now`, `Your role can when: ${where}`);
    return fail("not_found", `There is no "${id}" in ${collection}`);
  }

  /** Fetches the record to change or delete, with permissions. */
  private target(tx: Tx, collection: string, id: string, version: unknown, grant: Grant): Row {
    const row = this.raw(collection, id);
    const make = this.over(collection, tx.now, { actor: actorVar(tx.actor) });
    if (!row || row.deletedAt) return fail("not_found", `There is no "${id}" in ${collection}`);
    if (grant.where && !this.holds(grant.where, make, { collection, id })) return this.outOfReach(tx.actor, collection, id, grant.where);
    if (version !== undefined && version !== row.version)
      fail("conflict", `It changed after you read it (version is now ${row.version}${this.lastBy(collection, id)})`, "Read it again with get, look at your change, then send it.");
    return row;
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
    const grant = this.need(tx.actor, collection, op);
    const items = ((input.records ?? (input.ids as string[] | undefined)?.map((id) => ({ id })) ?? [input]) as { id: string; version?: number; data?: Data }[]);
    if (!items.length || items.length > PAGE_MAX) fail("invalid", `One call takes 1 to ${PAGE_MAX} records`);
    const look = this.lookup(tx.actor);
    return this.each(items, ({ id, version, data, ...rest }) => {
      if (input.records && (typeof id !== "string" || !data || typeof data !== "object" || Array.isArray(data) || Object.keys(rest).length)) fail("invalid", "Each of records is { id, data } and may have version");
      const row = this.target(tx, collection, id, version, grant);
      if (op === "update") {
        this.writable(tx.actor, collection, grant, data!);
        this.store(tx, collection, row, data!, look);
      }
      this.enforce(tx, collection, id, op, grant);
      if (op === "delete") this.put(tx, collection, id, row, null);
      return id;
    });
  }

  // ---- Writing: actions ----

  run(actor: Actor, input: Data, options: WriteOptions) {
    const { action, id, version } = input as { action: string; id?: string; version?: number };
    return this.write(actor, `run.${action}`, input, options, (tx) => {
      const grant = this.runGrant(actor, action);
      if (!grant) return fail("not_found", `There is no action "${action}"`, "Call describe to see the actions you can use.");
      return this.perform(tx, action, grant, id, version, (input.input as Data | undefined) ?? {});
    });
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

  /** The records a step works on. Never only a part of them. */
  private matching(collection: string, where: string | undefined, make: (params: Params) => Scope, sort?: string): string[] {
    const params = new Params();
    const s = make(params);
    const chosen = where ? ` AND (${condition(where, { ...s, few: this.few })})` : "";
    const ids = this.query(`SELECT r.id FROM ${table(collection)} r WHERE r.deleted_at IS NULL${chosen} ORDER BY ${this.orderBy(collection, s, sort)} LIMIT ${STEP_MAX + 1}`, params);
    if (ids.length > STEP_MAX) fail("too_large", `One step can work on at most ${STEP_MAX} records of ${collection}`, "Do a part at a time, with a narrower where. What is already done should no longer match.");
    return ids.map((r) => String(r.id));
  }

  private linesOf(each: string, input: Data, make: () => (params: Params) => Scope, record?: { collection: string; id: string }): Data[] {
    const [from, name, further] = each.split(".");
    if (from === "input" && !further) return (input[name!] as Data[] | null) ?? [];
    const found = this.evaluate([each], make(), record)[0];
    return found == null ? [] : (JSON.parse(String(found)) as Data[]);
  }

  private perform(tx: Tx, name: string, grant: Grant, id: string | undefined, version: unknown, given: Data): () => Data {
    const action = this.action(name);
    tx.subjects.add(name);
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
      this.target(tx, on, id, undefined, {});
      record = { collection: on, id };
      vars.target = { kind: "row", collection: on, id };
    } else if (id !== undefined) fail("invalid", `The action "${name}" does not take an id`);
    const make = (extra: Record<string, Var> = {}, row = on) => (params: Params) =>
      scope({
        blueprint: this.blueprint, params, now: tx.now, vars: { ...vars, ...extra },
        ...(row ? { row: { collection: row, alias: "r" } } : {}),
      });
    if (grant.where && !this.holds(grant.where, make(), record))
      return this.outOfReach(tx.actor, on!, id!, grant.where);
    if (record && version !== undefined) this.target(tx, record.collection, record.id, version, {});
    for (const rule of action.require ?? [])
      if (!this.holds(rule.check, make(), record)) refuse(rule.message, `Condition: ${rule.check}`);
    this.maybeAsk(tx, { ...grant, approver: action.approver }, action.label ?? name, make(), record);
    // A confirmation on the action itself applies to banto too. Someone who may approve it is not asked again.
    if (action.ask && !this.exempt(tx.actor, name, action.approver))
      this.maybeAsk(tx, { ask: action.ask, approver: action.approver }, action.label ?? name, make(), record);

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
        this.step(tx, step, i, record, make, extra, (as, collection, created) => {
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
      else work(step, i);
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
    tx: Tx, step: Step, index: number, target: { collection: string; id: string } | undefined,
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
        const params = new Params();
        const s = make(extra, step.create)(params);
        const where = condition(step.unless, s);
        const there = this.query(`SELECT r.id FROM ${table(step.create)} r WHERE r.deleted_at IS NULL AND (${where}) ORDER BY ${this.orderBy(step.create, s)} LIMIT 1`, params)[0];
        if (there) return void (step.as && name(step.as, step.create, String(there.id)));
      }
      const fields = this.collection(step.create).fields;
      const data = this.filled(tx, fields, values(step.create, set), { collection: step.create }, look, "notCreated");
      const id = newId(step.create.slice(0, 4).replace(/_/g, ""), tx.now.getTime());
      this.put(tx, step.create, id, null, data);
      if (step.as) name(step.as, step.create, id);
      return;
    }
    if (step.find) {
      const params = new Params();
      const s = make(extra, step.find)(params);
      const where = condition(step.where!, { ...s, few: this.few });
      const order = this.orderBy(step.find, s, step.sort);
      const there = this.query(`SELECT r.id FROM ${table(step.find)} r WHERE r.deleted_at IS NULL AND (${where}) ORDER BY ${order} LIMIT 1`, params)[0];
      if (!there && step.message) refuse(step.message, `No record in ${step.find} where ${step.where}`);
      return name(step.as!, step.find, there ? String(there.id) : null);
    }
    const other = step.update ?? (typeof step.delete === "string" ? step.delete : undefined);
    let targets = target ? [target] : [];
    if (other) targets = this.matching(other, step.where, make(extra, other), "createdAt").map((id) => ({ collection: other, id }));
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
    const formulas = parts.map((p) => (isExpression(p) ? p.slice(1) : null));
    const values = this.evaluate(formulas.map((f) => f ?? "null"), make(extra), record);
    const [to, title, text, once] = parts.map((p, i) => (formulas[i] === null ? (p ?? null) : values[i] === null ? null : String(values[i])));
    const lines: string[] = [];
    const records = record ? [record.id] : [];
    if (step.list) {
      const { from, where, line, sort } = step.list;
      const params = new Params();
      const s = make(extra, from)(params);
      const shown = isExpression(line) ? compile(line.slice(1), s) : params.add(line);
      const order = this.orderBy(from, s, sort);
      const rows = this.query(`SELECT r.id AS id, ${shown} AS line, count(*) OVER () AS n FROM ${table(from)} r WHERE r.deleted_at IS NULL AND (${condition(where, { ...s, few: this.few })}) ORDER BY ${order} LIMIT ${LINES_MAX}`, params);
      // Nothing on the list is nothing to tell.
      if (!rows.length) return;
      lines.push(...rows.map((r) => String(r.line ?? "")));
      if (Number(rows[0]!.n) > rows.length) lines.push(`+ ${Number(rows[0]!.n) - rows.length}`);
      records.push(...rows.map((r) => String(r.id)));
    }
    if (to === null) return;
    const people = this.peopleOf(isExpression(step.tell) ? String(to) : roleOrMember(this.blueprint, String(to)));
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
    for (let round = 0; tx.fresh.size; round++) {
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
          this.perform(tx, when.run, {}, !on ? undefined : when.id ? id : record, undefined, input);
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
    this.setOff(tx);
    for (const act of tx.last.splice(0)) act();
    this.assertFree(tx);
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
    for (let i = 0; i < queue.length; i++) {
      const { collection, id } = queue[i]!;
      const key = `${collection}/${id}`;
      const row = written.has(key) ? { data: written.get(key)! } : this.raw(collection, id);
      if (!row) continue;
      if (!row.data || ("deletedAt" in row && row.deletedAt)) {
        this.assertUnreferenced(collection, id);
        continue;
      }
      parents(collection, row.data);
      this.judge(tx, collection, id, row.data, written.has(key));
    }
    for (const [key, e] of tx.entries) {
      const was = tx.was.get(key);
      if (was && !was.deletedAt && e.after && !isChange(e)) this.db.all(`UPDATE ${table(e.collection)} SET version = ?, updated_at = ?, updated_by = ? WHERE id = ?`, was.version, was.updatedAt, was.updatedBy, e.record);
    }
    return queue;
  }

  /** Whether a record as it is stored now keeps the rules of its collection. written tells whether this change wrote it. */
  private judge(tx: Tx, collection: string, id: string, data: Data, written: boolean) {
    const def = this.blueprint.collections[collection]!;
    const rules = def.rules ?? [];
    const answers = this.evaluate(
      rules.map((r) => r.check),
      this.over(collection, tx.now),
      { collection, id },
    );
    answers.forEach((answer, n) => {
      if (answer === 1) return;
      const broken = new BantoError("refused", rules[n]!.message, `Rule of ${collection}: ${rules[n]!.check}. Nothing was saved.`, undefined, { words: rules[n]!.message });
      broken.tables = compile(rules[n]!.check, this.over(collection, tx.now)(new Params()));
      throw broken;
    });
    const uniques: Unique[] = [
      ...Object.entries(def.fields).filter(([, f]) => f.unique).map(([name]) => ({ fields: [name] })),
      ...(def.unique ?? []).map((u) => (Array.isArray(u) ? { fields: u } : u)),
      // The same with nothing in common.
      ...(def.single ? [{ fields: [] }] : []),
    ];
    for (const { fields: set, where: only, message } of uniques) {
      const values = set.map((name) => data[name] ?? null);
      if (values.some((v) => v === null || v === "")) continue;
      const make = this.over(collection, tx.now);
      if (only && !this.holds(only, make, { collection, id })) continue;
      const params = new Params();
      const where = set.map((name, n) => `${column("r", name)} IS ${params.add(sqlScalar(values[n]))}`).join(" AND ");
      const clash = this.query(
        `SELECT 1 FROM ${table(collection)} r WHERE r.deleted_at IS NULL AND ${where || "1"} AND r.id != ${params.add(id)}${only ? ` AND (${condition(only, make(params))})` : ""} LIMIT 1`, params);
      if (clash.length) {
        const speak = voiceOf(tx.actor);
        if (!set.length) return fail("refused", speak.t("single", { what: def.label ?? collection }), `${collection} is single: change the one there is with update, without id.`, undefined, { entry: "single", values: { what: def.label ?? collection } });
        const values = { what: def.label ?? collection, fields: set.map((name) => def.fields[name]!.label ?? name).join(speak.t("comma")) };
        fail("refused", message ?? speak.t("taken", values), `In ${collection}, ${set.join(" + ")} must be unique${only ? ` where ${only}` : ""}. Nothing was saved. The one that exists: find with where on ${set.length > 1 ? "these fields" : "this field"}.`, undefined, message ? { words: message } : { entry: "taken", values });
      }
    }
    // A record nobody wrote still moves when its length is summed up from others.
    for (const rule of def.noOverlap ?? []) if (written || rule.where || isComputed(def.fields[rule.to]!)) this.overlaps.assertApart({ now: tx.now, undo: tx.op === "undo", before: tx.entries.get(`${collection}/${id}`)?.before ?? null, inTheWay: (other) => this.inTheWay(tx.actor, collection, other) }, collection, id, data, rule);
  }

  /** The record in the way, for those who may read it. */
  private inTheWay = (actor: Actor, collection: string, id: string) => (this.visible(actor, collection, id) ? ` by "${id}" in ${collection}` : "");
  /** Whether they may ask when something is free: whoever sees all its records, and roles that say so. */
  private mayAskFree(actor: Actor, collection: string): boolean {
    if (!this.blueprint.collections[collection]?.noOverlap?.length) return false;
    return this.runsWorkspace(actor) || asksFree(this.role(actor), collection);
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
      this.titlesOf(actor, found.records.map((data) => ({ collection: left.to, data }))).forEach((title, i) => names.set(found.records[i]!.id, title));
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

  private assertUnreferenced(collection: string, id: string) {
    for (const [name, c] of Object.entries(this.blueprint.collections))
      for (const [field, def] of Object.entries(c.fields)) {
        if (def.type !== "ref" || def.to !== collection) continue;
        const using = def.multiple ? `${valuesOf(name, field)} WHERE value = ?` : `${table(name)} r WHERE r.deleted_at IS NULL AND ${column("r", field)} = ?`;
        const count = Number(this.db.all(`SELECT count(*) n FROM ${using}`, id)[0]!.n);
        if (count) fail("refused", `Cannot delete: ${count} in ${name} refer to it`, `Change ${field} in ${name} or delete those first.`, undefined, { entry: "error_inUse" });
      }
  }

  /** Confirmations on a collection. They look at every record that ends up changed, whichever way it was written, so there is no way around. */
  private askForRows(tx: Tx) {
    if (tx.approver) return;
    const asked = new Set<string>();
    for (const { collection, record, before, after } of changesOf(tx)) {
      const def = this.blueprint.collections[collection];
      if (!def?.ask) continue;
      const verb = !before ? "create" : !after ? "delete" : "update";
      const ask = def.ask[verb];
      if (!ask || (!def.approver && asked.has(`${collection}.${verb}`)) || this.exempt(tx.actor, collection, def.approver)) continue;
      const count = tx.asks.length;
      this.maybeAsk(tx, { ask, approver: def.approver }, `${verb} in ${collection}`, this.over(collection, tx.now, { actor: actorVar(tx.actor), before: beforeVar(def, before) }), { collection, id: record, was: before });
      if (tx.asks.length > count) asked.add(`${collection}.${verb}`);
    }
  }

  private commit(tx: Tx) {
    // Whoever commits has to have asked first. What only shows halfway through long work is not done without an answer.
    if (tx.asks.length && !tx.approver) fail("refused", `A person has to approve this first: ${reasons(tx.asks).join(", ")}`);
    const at = tx.now.toISOString();
    let marked = !this.mark;
    const log = (e: Partial<Entry> & { after?: unknown }) => {
      const [row] = this.db.all(
        "INSERT INTO journal(tx,at,actor,approver,op,collection,record,version,before,after,reason,agent,proof,via,work) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING seq",
        tx.id, at, tx.actor.id, tx.approver, tx.op, e.collection ?? null, e.record ?? null, e.version ?? null,
        e.before ? JSON.stringify(e.before) : null, e.after ? JSON.stringify(e.after) : null, tx.reason, tx.actor.kind === "agent" ? 1 : null, tx.proof ?? null, tx.actor.kind === "agent" ? (tx.actor.app ?? null) : null, workOf(tx.actor),
      );
      if (!marked) this.db.all("INSERT INTO marks(seq,at,mark) VALUES(?,?,?)", row!.seq!, at, this.mark);
      [marked, this.mark] = [true, null];
    };
    for (const note of tx.notes) log({ after: note });
    const entries = changesOf(tx);
    for (const entry of entries) log(entry);
    // What came and went within one change was never there.
    for (const { collection, record, before, after } of tx.entries.values())
      if (!before && !after) {
        this.db.all(`DELETE FROM ${table(collection)} WHERE id = ?`, record);
        this.db.all("DELETE FROM file_uses WHERE collection = ? AND record = ?", collection, record);
      }
    this.enqueue({ ...tx, events: tx.silent ? [] : [...entries.map(({ collection, record, before, after }) => ({ event: `${collection}.${!before ? "create" : !after ? "delete" : "update"}`, collection, record })), ...tx.events] });
  }

  // ---- Requests ----

  private readAsk(id: string): AskRow | null {
    const r = this.db.all("SELECT * FROM asks WHERE id = ?", id)[0];
    if (!r) return null;
    const json = (v: SqlValue | undefined) => (v == null ? null : JSON.parse(String(v)));
    const { say, ...rest } = (json(r.result) ?? {}) as Data & { say?: Say };
    const result = r.result == null ? null : rest;
    return {
      id: String(r.id), at: String(r.at), actor: json(r.actor), op: String(r.op), subject: json(r.subject),
      input: json(r.input), reason: r.reason as string | null, why: json(r.why), named: json(r.named), preview: json(r.preview),
      basis: json(r.basis), state: String(r.state), decidedBy: r.decided_by as string | null,
      decidedAt: r.decided_at as string | null, proof: r.proof as string | null, note: r.note as string | null, result, say,
    };
  }

  /**
   * Whether this person may approve it. An AI never can, whatever its role.
   * Nobody approves their own request, except one their own AI made for them.
   */
  private mayDecide(actor: Actor, ask: Pick<AskRow, "actor" | "op" | "subject" | "named">): boolean {
    if (actor.role !== "owner" && ask.actor.id === actor.id && ask.actor.kind === "person") return false;
    // Whoever decides these could give themselves or others any right.
    if (OWNER_ONLY.has(ask.op)) return actor.role === "owner" && actor.kind === "person";
    if (!ask.named || this.isOwner(actor)) return this.approves(actor, ask.subject);
    // Each reason has its own approver, and one person answers them all.
    return actor.kind === "person" && ask.actor.id !== actor.id
      && ask.named.every((by) => (by === ANY_ROLE ? this.approves(actor, ask.subject) : by !== null && [actor.id, `${ROLE}${actor.role}`].includes(by)));
  }

  /** Whether this person, or the one an AI works for, may decide it. An AI has to know what waits for its person, or they never hear of it. */
  private forPerson(actor: Actor, ask: Waiting): boolean {
    return this.mayDecide(actor.kind === "agent" ? { ...actor, kind: "person", role: actor.role === "banto" ? "owner" : actor.role } : actor, ask);
  }

  /** Whoever could approve it is not asked. Where one person decides, everyone else is, whatever their role may approve. */
  private exempt(actor: Actor, subject: string, approver: string | undefined): boolean {
    return approver ? actor.kind === "person" && this.isOwner(actor) : this.approves(actor, [subject]);
  }

  private approves(actor: Actor, subject: string[]): boolean {
    if (actor.kind !== "person") return false;
    if (actor.role === "owner") return true;
    const place = this.shortcuts.decides(actor, subject);
    if (place !== null) return place;
    const approve = this.role(actor)?.approve;
    return approve === true || (Array.isArray(approve) && subject.length > 0 && subject.every((s) => approve.includes(s)));
  }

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

  /** One request for the confirmation page. Without person, only what the one who asked may see, and whether something was left out. */
  slip(id: string, person: Actor | null) {
    const ask = this.readAsk(id);
    if (!ask) return failTo("noAsk", "not_found", "There is no such request");
    const full = person !== null && this.mayDecide(person, ask);
    if (person && !full) return failTo("notYours", "forbidden", "You cannot decide this request");
    const by = ask.actor.kind === "public" ? ask.actor : (this.member(ask.actor.id, ask.actor.kind) ?? ask.actor);
    const preview = ask.state === "waiting" ? ask.preview.map((c) => this.withLost(c, full)) : ask.preview;
    const seen = full || this.runsWorkspace({ ...by, role: ask.actor.role }) ? preview : this.previewFor(by, preview);
    const bp = this.blueprint;
    const words = this.wordsFor(preview);
    const hidden = !full && (ask.op === "purge" || canonical(seen) !== canonical(preview));
    return {
      id: ask.id, state: ask.state, at: ask.at, reason: ask.reason,
      ...(ask.op.startsWith("run.") ? { action: this.opName(ask.op) } : {}),
      by: { name: ask.actor.name, kind: ask.actor.kind, ...(ask.actor.kind === "agent" && ask.actor.app ? { app: ask.actor.app } : {}) }, workspace: { name: bp.name, timezone: this.zone },
      op: ask.op, why: ask.why, now: ask.basis.now, target: ask.input.id as string | undefined,
      ...(ask.op.startsWith("run.") && !hidden ? { given: { input: (ask.input.input as Data | undefined) ?? {}, fields: bp.actions?.[ask.op.slice(4)]?.input ?? {} } } : {}),
      ...(ask.state === "waiting" ? { changes: seen.map((c) => this.withFile(c)), names: this.namesIn(seen, full ? undefined : { ...by, role: ask.actor.role }), words } : {}),
      ...(ask.state === "waiting" && ask.op === "apply" ? { designs: this.designs(ask.input) } : {}),
      // Only who works with this AI goes on in its conversation, not another who decides. The page does not know yet who looks at it.
      ...(ask.state === "waiting" && (person ? person.id === ask.actor.id : this.forPerson(ask.actor, ask)) && ask.actor.connection && this.sessionMs && !this.sessionOf(ask.actor.connection) && !this.keptInFile(ask.actor.connection) ? { session: this.sessionText } : {}),
      hidden,
      ...(ask.state === "failed" ? { problem: { code: ((ask.result as Data).error as Data).code as ErrorCode, say: ask.say } } : {}),
    };
  }

  /** The name of a file to be deleted is looked up when shown, so that the request does not keep it. */
  private withFile(change: Data): Data {
    if (!change.deletedFile) return change;
    const row = this.db.all("SELECT name, size FROM files WHERE id = ?", String(change.deletedFile))[0];
    return { ...change, name: row?.name || change.deletedFile, size: showSize(Number(row?.size ?? 0)) };
  }

  /** What will be erased for good is looked up when shown too, so that the request does not keep it. Somebody wants it gone, so only the one who decides sees more than the title. */
  private withLost(change: Data, full: boolean): Data {
    const [collection = "", record = ""] = typeof change.purged === "string" ? change.purged.split("/") : [];
    const row = this.blueprint.collections[collection] ? this.raw(collection, record) : null;
    return row ? { ...change, collection, record, title: this.titlesOf(null, [{ collection, data: row.data }])[0], ...(full ? { before: row.data, after: null } : {}) } : change;
  }

  /** The blueprint now and after the change, so that conditions can be put into words with the labels of their fields. */
  private designs(input: Data): Blueprint[] {
    try {
      return [this.blueprint, this.next(input)];
    } catch {
      return [this.blueprint]; // It can no longer be applied as it is. Approving will say why.
    }
  }

  opName(op: string): string {
    if (op.startsWith("run.")) return this.blueprint.actions?.[op.slice(4)]?.label ?? op.slice(4);
    return voice("en").all[`op_${op}` as keyof Messages] ?? op;
  }

  asks(actor: Actor, input: Data) {
    if (actor.kind === "public") {
      // All visitors are one member, so what one of them sent must not reach the next. Whoever has the id hears how it ended.
      const ask = input.id === undefined ? null : this.readAsk(String(input.id));
      if (input.id !== undefined && ask?.actor.kind !== "public") return fail("not_found", `There is no request "${String(input.id)}"`);
      return { asks: ask ? [{ id: ask.id, state: ask.state, ...(ask.note ? { note: ask.note } : {}) }] : [] };
    }
    const state = (input.state as string | undefined) ?? (input.id ? undefined : "waiting");
    if (state && !ASK_STATES.includes(state)) return fail("invalid", `There is no state "${state}"`, `You can use: ${ASK_STATES.join(", ")}`);
    const rows = input.id
      ? this.db.all("SELECT id FROM asks WHERE id = ?", String(input.id))
      : state === "all"
        ? this.db.all("SELECT id FROM asks ORDER BY id DESC LIMIT 200")
        : this.db.all("SELECT id FROM asks WHERE state = ? ORDER BY id DESC LIMIT 200", state!);
    const asks = rows.map((r) => this.readAsk(String(r.id))!).flatMap((ask): Data[] => {
      const [decides, person] = [this.mayDecide(actor, ask), this.forPerson(actor, ask)];
      const [all, own] = [decides || this.runsWorkspace(actor), ask.actor.id === actor.id];
      if (!all && !own && !person) return [];
      const { basis: _, actor: by, preview, proof, input, say: __, ...rest } = ask;
      if (!all && !own) {
        // The AI of whoever decides sees of it what they may read elsewhere. All of it is on the page, where they decide.
        const { id, at, op, state } = rest;
        const changes = this.previewFor(actor, preview);
        return [{ id, at, op, state, by: { id: by.id, name: by.name, kind: by.kind }, changes, names: this.namesIn(changes, actor), youCanDecide: false, ...this.handOver(ask) }];
      }
      return [{
        ...rest,
        // The changes say it already, in fewer words than a whole blueprint.
        ...(ask.op === "apply" ? {} : { input }),
        ...(proof ? { proof } : {}),
        by: { id: by.id, name: by.name, kind: by.kind, ...(by.kind === "agent" && by.app ? { via: by.app } : {}) },
        ...(decides || this.runsWorkspace(actor) ? { changes: preview, names: this.namesIn(preview) } : {}),
        youCanDecide: decides && ask.state === "waiting",
        ...(!decides && person ? this.handOver(ask) : {}),
      }];
    });
    if (input.id && !asks.length) fail("not_found", `There is no request "${String(input.id)}"`);
    return { asks };
  }

  /** What an AI needs to pass a request on to its person. */
  private handOver = ({ id, state }: { id: string; state: string }) => (state === "waiting" ? { yourPersonCanDecide: true, url: `${this.base}/ask/${id}` } : {});

  /** Whether a device check opened this connection. It belongs to the connection, not the person. The length is counted when read, so making it shorter works at once. */
  sessionOf(connection: string | undefined): { member: string; until: string } | null {
    const row = connection ? this.db.all("SELECT member, proven_at, answered_at FROM sessions WHERE connection = ?", connection)[0] : undefined;
    if (!row) return null;
    const until = Math.min(Date.parse(String(row.answered_at)) + this.sessionMs, Date.parse(String(row.proven_at)) + duration(this.blueprint.sessionMax ?? SESSION_MAX)!);
    return until > this.clock().getTime() ? { member: String(row.member), until: new Date(until).toISOString() } : null;
  }

  get sessionMs(): number {
    return Math.min(duration(this.blueprint.session ?? SESSION)!, duration(this.blueprint.sessionMax ?? SESSION_MAX)!);
  }

  get sessionText(): string {
    const { session = SESSION, sessionMax = SESSION_MAX } = this.blueprint;
    return duration(session)! <= duration(sessionMax)! ? session : sessionMax;
  }

  /** The language a member last used on our pages. A confirmation inside a conversation has no browser to ask. */
  speaks(member: string, accept?: string | null): string {
    if (accept) this.db.all("UPDATE members SET lang = ?1 WHERE id = ?2 AND lang IS NOT ?1", accept.slice(0, 200), member);
    return String(this.db.all("SELECT lang FROM members WHERE id = ?", member)[0]?.lang ?? "");
  }

  /** Lets a connection answer in the conversation for a while, only if the device and the connection belong to the same person. */
  startSession(person: Actor, connection: string, member: string) {
    if (person.kind !== "person" || person.id !== member || !this.sessionMs || this.keptInFile(connection)) return;
    const now = this.clock();
    const at = now.toISOString();
    this.db.tx(() => {
      this.db.all("INSERT INTO sessions(connection,member,proven_at,answered_at) VALUES(?1,?2,?3,?3) ON CONFLICT(connection) DO UPDATE SET member = ?2, proven_at = ?3, answered_at = ?3", connection, member, at);
      this.db.all("INSERT INTO journal(tx,at,actor,op,after,proof) VALUES(?,?,?,'start_session',?,'faceId')", newId("tx", now.getTime()), at, member, JSON.stringify({ connection }));
    });
  }

  /** The command line keeps its key in a file the AI can read, so an answer over that connection proves nothing. */
  private keptInFile(connection: string): boolean {
    return this.db.all("SELECT 1 FROM keys WHERE id = ? AND scope = 'cli'", connection).length > 0;
  }

  /** The person answered in the conversation. Only this extends the time, never what the AI does. */
  answered(connection: string) {
    this.db.all("UPDATE sessions SET answered_at = ? WHERE connection = ?", this.clock().toISOString(), connection);
  }

  /** Approving on the page opens the connection that asked. */
  startAfter(id: string, person: Actor) {
    const by = this.readAsk(id)?.actor;
    if (by?.connection) this.startSession(person, by.connection, by.id);
  }

  /** The id of the person someone works for: their own, and for the AI of the workspace itself the owner. What belongs to a person is looked up by this. */
  personOf(actor: Actor): string {
    return actor.role === "banto" && this.member(actor.id)?.kind === "agent" ? this.head().id : actor.id;
  }

  /** Closes every open connection of the person, the dashboard too. It only makes things stricter, so an AI may do it. */
  endSession(actor: Actor): Data {
    return this.db.tx(() => {
      const ended = this.db.all("DELETE FROM sessions WHERE member IN (?, ?) RETURNING connection", actor.id, this.personOf(actor)).length;
      const now = this.clock();
      if (ended) this.db.all("INSERT INTO journal(tx,at,actor,op,after,agent) VALUES(?,?,?,'end_session',?,?)", newId("tx", now.getTime()), now.toISOString(), actor.id, JSON.stringify({ ended }), actor.kind === "agent" ? 1 : null);
      return { ended, message: "The next confirmation starts with the person's device." };
    });
  }

  /** Whether this person may answer this request in the conversation of this connection. */
  chatty(id: string, person: Actor, connection: string | undefined): boolean {
    return !!connection && this.readAsk(id)?.actor.connection === connection && this.pressable(id, person, connection);
  }

  /** Whether an answer is enough, without the device: it showed the person here lately, and this is nothing that asks for it every time. */
  pressable(id: string, person: Actor, connection: string): boolean {
    const ask = this.readAsk(id);
    if (!ask || ask.state !== "waiting" || !this.mayDecide(person, ask)) return false;
    return this.sessionMs > 0 && this.sessionOf(connection)?.member === person.id && !FOR_GOOD.includes(ask.op) && !this.needsDevice(ask);
  }

  /** Whether only a device proves the person here, however lately they answered. */
  private needsDevice(ask: AskRow): boolean {
    const bp = this.blueprint;
    return ask.subject.some((s) => bp.actions?.[s]?.faceId || bp.collections[s]?.faceId) || ask.preview.some((c) => Array.isArray(c.changes) && loosensProof(c.changes as Change[]));
  }

  mayAnswer(id: string, person: Actor): boolean {
    const ask = this.readAsk(id);
    return ask?.state === "waiting" && this.mayDecide(person, ask);
  }

  /** Whoever asked may take it back. It only stops something, so nobody has to confirm. */
  withdraw(actor: Actor, id: string, note: string | null): Data {
    return this.db.tx(() => {
      const ask = this.readAsk(id);
      if (!ask || (ask.actor.id !== actor.id && !this.runsWorkspace(actor))) return fail("not_found", `There is no request "${id}"`);
      if (ask.actor.id !== actor.id) return fail("forbidden", `${ask.actor.name} asked for this`, "Only the one who asked can take it back. The person can decline it on its page.");
      if (ask.state !== "waiting") return fail("conflict", `This request is already decided (${ask.state})`);
      this.db.all("UPDATE asks SET state = 'withdrawn', decided_by = ?, decided_at = ?, note = ? WHERE id = ?", actor.id, this.clock().toISOString(), note, id);
      return { ask: id, state: "withdrawn", message: "Nobody can approve it any more. Nothing changed." };
    });
  }

  decide(actor: Actor, input: Data, proof: Proof = "key"): Data {
    const { id, approve, note } = input as { id: string; approve: boolean; note?: string };
    const ask = this.readAsk(id);
    if (!ask || (!this.mayDecide(actor, ask) && ask.actor.id !== actor.id && !this.runsWorkspace(actor)))
      return failTo("noAsk", "not_found", `There is no request "${id}"`);
    if (!this.mayDecide(actor, ask))
      return failTo("notYours", "forbidden", "You cannot decide this request", actor.kind === "person" ? undefined : "Only a person can decide. Ask the one in charge.");
    if (ask.state !== "waiting") return failTo("decided", "conflict", `This request is already decided (${ask.state})`);
    // A key can lie in a file. Where the device was asked for, it does not take the place of one.
    if (approve && proof === "key" && this.needsDevice(ask) && this.db.all("SELECT 1 FROM passkeys WHERE member = ? LIMIT 1", actor.id).length)
      fail("forbidden", "This needs the person's device", `Open the page of the request: /ask/${id}`);
    const settle = (state: string, result: unknown = null) =>
      this.db.all(
        "UPDATE asks SET proof=?, state=?, decided_by=?, decided_at=?, note=?, result=? WHERE id=?",
        proof, state, actor.id, this.clock().toISOString(), note ?? null, result === null ? null : JSON.stringify(result), id,
      );
    if (!approve) {
      this.db.tx(() => settle("declined"));
      return { ask: id, state: "declined" };
    }
    try {
      return this.db.tx(() => {
        const as = ask.actor.kind === "system" ? SYSTEM_ACTOR : this.asNow(ask.actor) ?? fail("refused", "The one who asked is no longer a member of this workspace");
        const tx: Tx = { ...this.begin(as, ask.op, ask.reason, actor.id), proof };
        const { result } = this.concluded(tx, this.replay(tx, ask));
        this.assertSame(ask, tx);
        this.commit(tx);
        // A new key is shown to the approver once, and never kept where the AI that asked could read it.
        const kept = ({ key: _, ...rest }: Data): Data => rest;
        settle("approved", { ...kept(result), ...(Array.isArray(result.people) ? { people: (result.people as Data[]).map(kept) } : {}), tx: tx.id });
        return { ask: id, state: "approved", result: { ...result, tx: tx.id } };
      });
    } catch (e) {
      this.forget();
      if (!(e instanceof BantoError) || e.code === "internal") throw e;
      // It cannot run as approved. Close the request and leave the reason for the one who asked.
      this.db.tx(() => settle("failed", { ...e.toJSON(), say: e.say }));
      throw new BantoError(e.code, `It could not run: ${e.message}`, "Nothing changed. If it is still needed, ask again.", e.details, e.say);
    }
  }

  /** Someone who wrote earlier, with the role they have now. null when they are no longer a member. */
  private asNow(who: Actor): Actor | null {
    const now = who.kind === "public" ? who : this.member(who.id, who.kind);
    // The owner's AI asks as banto, and it runs as banto too.
    return now && { ...now, role: who.role === "banto" && now.role === "owner" ? "banto" : now.role, ...(who.app ? { app: who.app } : {}), ...(who.connection ? { connection: who.connection } : {}), ...(who.work ? { work: who.work } : {}) };
  }

  private replay(tx: Tx, ask: AskRow): Reply {
    const { input } = ask;
    // The person approved this role as it was then.
    if ((ask.op === "invite" || ask.op === "save_member") && ask.basis.rev !== this.rev)
      for (const { role } of (input.people as Data[] | undefined) ?? [input])
        if (typeof role === "string" && canonical((ask.basis.rev ? this.revision(ask.basis.rev).roles?.[role] : null) ?? null) !== canonical(this.blueprint.roles?.[role] ?? null))
          return fail("conflict", `What the role "${role}" may do changed after this was asked`);
    if (ask.op.startsWith("run.") || ["create", "update", "delete"].includes(ask.op)) return this.redo(tx, ask.op, input);
    switch (ask.op) {
      case "share_shortcut":
        return this.placeShortcut(tx, { had: [], losesNames: [], ...(ask.preview[0]!.shortcut as Omit<Offer, "had" | "losesNames">) });
      case "restore":
        return this.bringBack(tx, input);
      case "release":
        return input.at ? this.schedule(tx, input, ask.preview) : this.carryOut(tx, String(input.id));
      case "undo":
        return this.revert(tx, input.tx as string, input.leaveChanged === true);
      case "import_csv":
        return this.approvedImport(tx, String(input.import));
      case "purge":
        return this.eraseAll(tx, input);
      case "delete_file":
        return this.dropFile(tx, String(input.id));
      case "save_member":
        return this.keepMember(tx, input);
      case "invite":
        return this.keepInvites(tx, input);
      case "issue_key":
        return this.keepKey(tx, input);
      case "revoke_key":
        return this.dropKey(tx, input);
      case "apply":
        if (ask.basis.rev !== this.rev) return fail("conflict", "The blueprint changed after this was asked");
        return this.install(tx, input);
      default:
        return fail("internal", `This cannot be a request: ${ask.op}`);
    }
  }

  /** One write to records, the way its operation does it. */
  private redo(tx: Tx, op: string, input: Data, made?: string): Reply {
    if (op.startsWith("run.")) {
      const action = op.slice(4);
      const grant = this.runGrant(tx.actor, action) ?? fail("refused", `${tx.actor.id} may not run ${action}`);
      return this.perform(tx, action, grant, input.id as string | undefined, input.version, (input.input as Data | undefined) ?? {});
    }
    const collection = input.collection as string;
    if (op === "create") {
      const look = this.lookup(tx.actor);
      return { ids: ((input.records as Data[] | undefined) ?? [input.data as Data]).map((d) => this.createOne(tx, collection, d, look, made)) };
    }
    const ids = this.change(tx, op as "update" | "delete", input);
    return op === "delete" ? { deleted: ids.length > 1 ? ids.length : ids[0]! } : { id: ids[0]! };
  }

  /** Whether what happens now is what the person saw. Only times and new ids may differ. */
  private assertSame(ask: AskRow, tx: Tx) {
    const ids = (entries: Entry[]) => entries.filter((e) => e.version === 1).map((e) => e.record);
    // A request from before 0.8.7 can have several changes of one record.
    const [before, after] = [netOf(ask.basis.entries), changesOf(tx)];
    this.assertAlike([before, new Date(ask.basis.now), ids(before)], [after, tx.now, ids(after)]);
  }

  /** The same for a release at a time, where only what changes counts and not what else happened to a record since. */
  private assertAsApproved(approved: { now: string; rows: Data[] }, tx: Tx) {
    const rows = this.net(tx);
    const ids = (list: Data[]) => list.filter((r) => r.kind === "create").map((r) => String(r.record));
    this.assertAlike([bare(approved.rows), new Date(approved.now), ids(approved.rows)], [bare(rows), tx.now, ids(rows)]);
  }

  private assertAlike([before, then, first]: [unknown, Date, string[]], [after, now, second]: [unknown, Date, string[]]) {
    const [oldIds, newIds] = [[...new Set(first)], [...new Set(second)]];
    const equal = (a: unknown, b: unknown): boolean => {
      if (a === b) return true;
      if (typeof a === "string" && typeof b === "string") {
        const at = oldIds.indexOf(a);
        if (at >= 0) return newIds[at] === b;
        if (/^\d{4}-\d{2}-\d{2}T/.test(a) && /^\d{4}-\d{2}-\d{2}T/.test(b))
          return Date.parse(a) - then.getTime() === Date.parse(b) - now.getTime();
        return a === localDate(then, this.zone) && b === localDate(now, this.zone);
      }
      if (!a || !b || typeof a !== "object" || typeof b !== "object") return (a ?? null) === (b ?? null);
      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      return Array.isArray(a) === Array.isArray(b) && [...keys].every((k) => equal((a as Data)[k], (b as Data)[k]));
    };
    if (!equal(before, after))
      failTo("changed", "conflict", "The data changed after this was asked, so the result would differ from what was approved");
  }

  // ---- Journal ----

  journal(actor: Actor, input: Data) {
    if (!this.runsWorkspace(actor) && !this.role(actor)?.journal) fail("forbidden", "You may not read the journal");
    const { collection, id, tx, by, before } = input as { collection?: string; id?: string; tx?: string; by?: string; before?: number };
    const limit = Math.min(Math.max(1, Number(input.limit ?? PAGE)), PAGE_MAX);
    const where: string[] = [];
    const params: SqlValue[] = [];
    const add = (sql: string, value: SqlValue | undefined) => {
      if (value === undefined) return;
      where.push(sql);
      params.push(value);
    };
    add("collection = ?", collection);
    add("record = ?", id);
    add("tx = ?", tx);
    add("actor = ?", by);
    add("seq < ?", before);
    // Reading the journal shows who did what, not more of the records than this member may read anyway.
    const all = this.runsWorkspace(actor);
    if (!all) add("collection IN (SELECT value FROM json_each(?))", JSON.stringify(Object.keys(this.blueprint.collections).filter((c) => this.grant(actor, c, "read"))));
    const rows = this.db.all(
      `SELECT * FROM journal${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY seq DESC LIMIT ${limit + 1}`, ...params);
    const page = rows.slice(0, limit).map((r) => ({ r, collection: r.collection, record: r.record, before: r.before ? (JSON.parse(String(r.before)) as Data) : null, after: r.after ? (JSON.parse(String(r.after)) as Data) : null }));
    const seen = this.glimpse(actor, page.map(({ r, ...c }) => ({ ...c, reason: r.reason })), true);
    const entries = page.flatMap(({ r }, i) => {
      const part = seen[i];
      if (!part) return [];
      const pick = (d: Data | null) => (d ? Object.fromEntries(part.changed.map((n) => [n, d[n] ?? null])) : null);
      return [{
        seq: Number(r.seq), tx: r.tx, at: r.at, by: r.actor, ...(r.agent ? { viaAi: true } : {}), ...(r.via ? { via: r.via } : {}),
        ...(r.approver ? { approvedBy: r.approver } : {}),
        ...(r.proof ? { proof: r.proof } : {}),
        op: r.op,
        ...(part.reason ? { reason: part.reason } : {}),
        ...(r.collection
          ? { collection: r.collection, id: r.record, title: part.title, version: r.version, before: pick(part.before), after: pick(part.after) }
          : { note: part.after }),
      }];
    });
    return { entries, names: this.namesIn(entries, actor), next: rows.length > limit ? Number(page.at(-1)!.r.seq) : null };
  }

  private lastBy(collection: string, id: string): string {
    const last = this.db.all("SELECT actor, via FROM journal WHERE collection = ? AND record = ? ORDER BY seq DESC LIMIT 1", collection, id)[0];
    return last ? `, last changed by ${String(last.actor)}${last.via ? ` through ${String(last.via)}` : ""}` : "";
  }

  // ---- Working together ----

  /**
   * What others did since this connection last looked, short enough to read at the start of any work.
   * The workspace keeps the place, so an AI has nothing to remember.
   */
  catchUp(actor: Actor): Data {
    const now = this.clock();
    const work = workOf(actor) ?? actor.id;
    const connection = actor.connection ?? work;
    // A new conversation goes on from where the last one on this connection looked.
    const last = this.db.all("SELECT seq, at FROM seen WHERE work = ?1 OR connection = ?2 ORDER BY work = ?1 DESC, seq DESC LIMIT 1", work, connection)[0];
    const from = String(last?.at ?? new Date(now.getTime() - FIRST_LOOK_MS).toISOString());
    const seq = last ? Number(last.seq) : Number(this.db.all("SELECT seq n FROM journal WHERE at < ? ORDER BY seq DESC LIMIT 1", from)[0]?.n ?? 0);
    const end = Number(this.db.all("SELECT max(seq) n FROM journal")[0]?.n ?? 0);
    const rows = this.db.all(
      `SELECT * FROM journal WHERE seq > ? AND seq <= ? AND work IS NOT ? AND op NOT IN ('start_session','end_session')
        AND tx NOT IN (SELECT tx FROM imports UNION SELECT other FROM imports WHERE other IS NOT NULL) ORDER BY seq DESC LIMIT ${PAGE_MAX}`, seq, end, work);
    const keeper = this.runsWorkspace(actor);
    const lines = new Map<string, Data & { records?: Data[]; seen?: Map<unknown, Data> }>();
    let setup = false;
    const told = this.glimpse(actor, rows.map(change), true);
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
      if (!this.blueprint.collections[collection]) continue;
      const part = told[i];
      if (!part || (part.before && part.after && !part.changed.length)) continue;
      const life = lives.get(r.record)!;
      if (life.gone && life.born) continue;
      const { before: b, after: a, changed: fields, title: name } = part;
      const reason = keeper || this.role(actor)?.journal ? part.reason : null;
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
    for (const r of this.db.all("SELECT * FROM imports WHERE finished_at > ? AND state = 'done' AND json_extract(actor,'$.work') IS NOT ? ORDER BY finished_at DESC LIMIT 20", from, work)) {
      const job = this.readImport(r);
      const grant = this.blueprint.collections[job.collection] ? this.grant(actor, job.collection, "read") : null;
      if (!grant || grant.where) continue;
      lines.set(job.id, { at: job.finishedAt, by: job.actor.id, ...(job.actor.app ? { via: job.actor.app } : {}), op: job.kind === "undo" ? "undo" : "import_csv", ...(job.reason && keeper ? { reason: job.reason } : {}), collection: job.collection, records: [], count: job.counts.created + job.counts.updated });
    }
    const all = [...lines.values()].map(({ seen, ...line }) => ({ ...line, ...(seen && seen.size > line.records!.length ? { count: seen.size } : {}) }));
    const decided = this.db.all("SELECT id FROM asks WHERE decided_at > ? AND json_extract(actor,'$.connection') = ? AND proof IS NOT 'chat' ORDER BY id DESC LIMIT 5", from, connection)
      .map((r) => this.readAsk(String(r.id))!)
      .map((ask) => ({ id: ask.id, request: this.opName(ask.op), state: ask.state, ...(ask.note ? { note: ask.note } : {}) }));
    // What waits for the person this AI works for, but what it asked them itself.
    const waiting = actor.kind !== "agent" ? [] : this.db.all("SELECT id FROM asks WHERE state = 'waiting' ORDER BY id DESC LIMIT 200")
      .map((r) => this.readAsk(String(r.id))!).filter((ask) => ask.actor.connection !== connection && this.forPerson(actor, ask));
    const notes = this.openNotes(actor);
    const { prepared } = this.prepared(actor) as { prepared: Data[] };
    this.db.all("INSERT INTO seen(work,connection,seq,at) VALUES(?1,?2,?3,?4) ON CONFLICT(work) DO UPDATE SET seq = ?3, at = ?4", work, connection, end, now.toISOString());
    return {
      since: from,
      ...(all.length ? { changes: all.slice(0, NEWS_MAX) } : {}),
      ...(all.length > NEWS_MAX || rows.length === PAGE_MAX ? { more: "There are older changes too." } : {}),
      ...(setup ? { blueprint: "The blueprint changed. Fields and actions may differ from what you read before." } : {}),
      ...(decided.length ? { decided } : {}),
      ...(waiting.length ? { waiting: waiting.slice(0, NEWS_MAX).map((ask) => ({ id: ask.id, request: this.opName(ask.op), by: ask.actor.name, at: ask.at, ...this.handOver(ask) })) } : {}),
      ...(waiting.length > NEWS_MAX ? { moreWaiting: waiting.length - NEWS_MAX } : {}),
      ...(prepared.length ? { prepared: prepared.slice(0, NEWS_MAX).map(({ id, name, by, releaseAt, failed }) => ({ id, ...(name ? { name } : {}), by, ...(releaseAt ? { releaseAt } : {}), ...(failed ? { failed } : {}) })) } : {}),
      ...(notes.length ? { notes: notes.slice(0, NEWS_MAX) } : {}),
      ...(notes.length > NEWS_MAX ? { moreNotes: notes.length - NEWS_MAX } : {}),
    };
  }

  /** Whoever may read a record reads its notes. A note on nothing in particular stays with the writer's role and those who run the workspace. */
  private openNotes(actor: Actor, only?: { collection: string; record: string }): Data[] {
    const now = this.clock().toISOString();
    const rows = this.db.all(
      `SELECT * FROM notes WHERE done_at IS NULL AND (text IS NOT NULL OR held_until > ?1)${only ? " AND collection = ?2 AND record = ?3" : ""} ORDER BY id DESC LIMIT 200`,
      now, ...(only ? [only.collection, only.record] : []));
    return rows.filter((r) => this.seesNote(actor, r)).map((r) => {
      const collection = r.collection as string | null;
      const row = collection && this.blueprint.collections[collection] ? this.raw(collection, r.record) : null;
      const [title] = row ? this.titlesOf(actor, [{ collection: collection!, data: row.data }]) : [];
      const held = r.held_until && String(r.held_until) > now;
      return {
        note: r.id, at: r.at, by: r.actor, ...(r.via ? { via: r.via } : {}), ...(r.text ? { text: r.text } : {}),
        ...(collection ? { collection, id: r.record, ...(title ? { title } : {}) } : {}),
        ...(held ? { taken: { by: r.holder === workOf(actor) ? "you" : r.holder_name, until: r.held_until } } : {}),
      };
    });
  }

  private seesNote(actor: Actor, row: SqlRow): boolean {
    if (this.runsWorkspace(actor)) return true;
    if (!row.collection) return row.role === actor.role;
    return !!this.blueprint.collections[String(row.collection)] && this.visible(actor, String(row.collection), String(row.record)) !== null;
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
    return this.write(actor, "note", input, options, (tx) => {
      const now = tx.now.toISOString();
      const me = workOf(actor) ?? actor.id;
      const name = `${actor.id}${actor.kind === "agent" && actor.app ? ` through ${actor.app}` : ""}`;
      const until = hold ? new Date(tx.now.getTime() + hold).toISOString() : null;
      if (collection && (!this.need(actor, collection, "read") || !this.visible(actor, collection, id!))) return fail("not_found", `There is no "${id}" in ${collection}`);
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
    return this.db.all("SELECT * FROM notes WHERE collection = ? AND record = ? AND done_at IS NULL AND held_until > ? AND holder IS NOT ? LIMIT 1", collection, record, this.clock().toISOString(), me)[0] ?? null;
  }

  /** An AI cannot write to a record that another AI has taken. People, visitors and jobs are never held up. */
  private assertFree(tx: Tx) {
    if (tx.actor.kind !== "agent" || tx.approver || tx.due || !tx.entries.size) return;
    const taken = this.db.all("SELECT * FROM notes WHERE done_at IS NULL AND held_until > ? AND holder IS NOT ?", this.clock().toISOString(), workOf(tx.actor) ?? tx.actor.id);
    if (!taken.length) return;
    for (const { collection, record } of tx.entries.values()) {
      const held = taken.find((n) => n.collection === collection && n.record === record);
      if (held)
        fail("conflict", `"${record}" in ${collection} is taken by ${String(held.holder_name)} until ${String(held.held_until)}`, "Do something else, or ask the person. If they tell you to go on, call note with take and over: true.");
    }
  }

  undo(actor: Actor, input: Data, options: WriteOptions) {
    const id = String(input.tx);
    if (!this.runsWorkspace(actor) && !this.role(actor)?.undo) fail("forbidden", "You may not undo");
    return this.write(actor, "undo", input, options, (tx) => {
      const first = this.db.all("SELECT actor, approver FROM journal WHERE tx = ? LIMIT 1", id)[0];
      const own = first?.actor === actor.id;
      if (!first || (!own && !this.runsWorkspace(actor))) return fail("not_found", `There is no transaction "${id}"`);
      // An undo is in the journal and can be undone too. Only what a person approved is not reversed without asking.
      if (!this.isOwner(actor) && first.approver) {
        // Whoever alone could approve it is the one to ask before it is taken back.
        const row = this.db.all("SELECT named FROM asks WHERE state = 'approved' AND json_extract(result, '$.tx') = ?", id)[0];
        for (const by of row?.named ? (JSON.parse(String(row.named)) as (string | null)[]) : [ANY_ROLE]) tx.asks.push({ why: "undoing what a person approved", ...(by === ANY_ROLE ? {} : { by: this.unless(actor, by) }) });
      }
      // What people have read does not come back with the records, and they may act on it.
      const told = this.runsWorkspace(actor) ? this.db.all("SELECT member, title, state FROM notices WHERE tx = ? AND title IS NOT NULL ORDER BY at LIMIT 20", id) : [];
      if (told.length) tx.more = { alreadyTold: told, aboutTold: "These notices went out with it, or are on their way (waiting), and are not taken back. Tell the person, so that nobody acts on them." };
      return { ...this.revert(tx, id, input.leaveChanged === true), ...tx.more };
    });
  }

  private revert(tx: Tx, id: string, leave = false): Data {
    const imported = this.db.all("SELECT * FROM imports WHERE tx = ?", id)[0];
    if (imported) return this.returnImport(tx, imported, leave);
    if (this.db.all("SELECT 1 FROM journal WHERE tx = ? AND collection IS NULL LIMIT 1", id).length)
      return fail("refused", "undo does not work on the blueprint or members", "To go back to an earlier blueprint, pass its number as revision to apply.");
    const changes = this.changesIn(id);
    // What was released can be corrected and released again.
    const again = this.db.all("UPDATE prepared SET done_at = NULL, tx = NULL WHERE tx = ? RETURNING *", id)[0];
    if (again) this.holdFiles(String(again.id), this.readPrepared(again).changes, tx.now.toISOString());
    const lost: Data[] = [];
    for (const { collection: name, record, version, before, after } of changes) {
      const collection = String(name);
      if (!this.blueprint.collections[collection]) return fail("refused", `The blueprint no longer has the collection "${collection}"`);
      const row = this.raw(collection, record);
      // What changed and was taken back since is as it was.
      const still = row && canonical(row.deletedAt ? null : row.data) === canonical(after ? JSON.parse(String(after)) : null);
      if (!row || (row.version !== version && !still))
        return fail("conflict", `"${record}" in ${collection} has changed since`, "Undo the newer transactions first, or correct it with update.");
      this.put(tx, collection, row.id, row, before ? this.restorable(collection, JSON.parse(String(before)) as Data, lost) : null);
    }
    return { undone: id, records: changes.length, ...(again ? { prepared: again.id } : {}), ...(lost.length ? { lost } : {}) };
  }

  /** What a transaction did to each record, from first to last, the newest first. An import writes in batches, so what one of them wrote another can go on with. */
  private changesIn(id: string, below = Number.MAX_SAFE_INTEGER, limit = -1): SqlRow[] {
    return this.db.all(
      `SELECT j.seq, j.collection, j.record, j.version, j.after, (SELECT f.before FROM journal f WHERE f.collection = j.collection AND f.record = j.record AND f.tx = j.tx ORDER BY f.seq LIMIT 1) AS before
        FROM journal j WHERE j.tx = ? AND j.seq < ? AND ${LAST_IN_TX} ORDER BY j.seq DESC LIMIT ?`, id, below, limit);
  }

  /** Earlier content, without files whose content is gone. Everything else comes back, and the answer says what did not. */
  private restorable(collection: string, data: Data, lost: Data[]): Data {
    const result = { ...data };
    for (const [field, def] of Object.entries(this.blueprint.collections[collection]!.fields)) {
      if (def.type !== "file" || !result[field]) continue;
      const kept = this.standing(field, result[field], lost);
      if (def.multiple) result[field] = kept;
      else if (!kept.length) delete result[field];
      if (def.required && !kept.length) fail("refused", `The file in ${field} no longer exists, and ${field} cannot be empty`, "Put the other values back with update, and choose another file.");
    }
    return result;
  }

  private standing(field: string, value: unknown, lost: Data[]): string[] {
    return ([value ?? []].flat() as string[]).filter((id) => {
      const row = this.db.all("SELECT name, gone, gone_at FROM files WHERE id = ?", id)[0];
      if (row && !row.gone) return true;
      lost.push({ field, file: id, ...(row?.name ? { name: row.name } : {}), ...(row?.gone_at ? { deletedAt: row.gone_at } : {}) });
      return false;
    });
  }

  // ---- Versions of a record ----

  /** Every version is in the journal. Whoever may change a record reads its history, in the fields they may read. */
  history(actor: Actor, input: Data): Data {
    const { collection, id, version, compare, before } = input as { collection: string; id: string; version?: number; compare?: number; before?: number };
    const all = this.runsWorkspace(actor);
    if (!all) this.need(actor, collection, "read");
    this.collection(collection);
    const row = this.raw(collection, id);
    // Nobody sees more records or fields here than they may read now, whatever else their role allows.
    if (!row || (!all && !this.visible(actor, collection, id))) return fail("not_found", `There is no "${id}" in ${collection}`);
    if (!all && !this.role(actor)?.journal && !this.mayChange(actor, collection, row))
      return fail("forbidden", `You may read "${id}", but not its history`, "The history is for whoever may change the record, or read the journal.");
    const readable = all ? null : this.readable(actor, collection);
    const pick = (data: Data) => Object.fromEntries(Object.entries(data).filter(([name]) => (readable?.has(name) ?? true) && Object.hasOwn(this.collection(collection).fields, name)));
    const who = (r: SqlRow, reason = this.glimpse(actor, [change(r)], true)[0]?.reason) => ({ at: r.at, by: r.actor, ...(r.via ? { via: r.via } : {}), ...(r.approver ? { approvedBy: r.approver } : {}), op: r.op, ...(reason ? { reason } : {}), tx: r.tx });

    if (version === undefined) {
      if (compare !== undefined) return fail("invalid", "compare goes with version");
      const limit = Math.min(Math.max(1, Number(input.limit ?? 20)), PAGE_MAX);
      const rows = this.db.all(`SELECT * FROM journal WHERE collection = ? AND record = ?${before ? " AND version < ?" : ""} ORDER BY seq DESC LIMIT ${limit + 1}`, collection, id, ...(before ? [before] : []));
      const short = (v: unknown) => (typeof v === "string" && v.length > 100 ? `${v.slice(0, 100)}… (${v.length} characters)` : (v ?? null));
      const seen = this.glimpse(actor, rows.slice(0, limit).map(change), true);
      const versions = rows.slice(0, limit).map((r, i) => {
        // The number of a version goes on also when all that changed is hidden, or the versions would seem to have gaps.
        const [b, a] = [seen[i]?.before, seen[i]?.after].map((d) => (d ? pick(d) : null));
        return {
          version: r.version, ...who(r, seen[i]?.reason), ...(!r.before ? { new: true } : !r.after ? { deleted: true } : {}),
          ...(a && b ? { changed: Object.fromEntries(differing(b, a).map((n) => [n, { before: short(b[n]), after: short(a[n]) }])) } : {}),
        };
      });
      return { current: row.version, versions, next: rows.length > limit ? rows[limit - 1]!.version : null };
    }
    const read = (n: number) => {
      if (n === 0 || n === row.version) return { data: pick(row.data), about: { version: row.version, current: true } };
      const { data, entry } = this.versionOf(collection, id, n);
      return { data: pick(data), about: { version: n, ...who(entry) } };
    };
    const one = read(version);
    if (compare === undefined) {
      const lost: Data[] = [];
      for (const [name, def] of Object.entries(this.collection(collection).fields)) if (def.type === "file") this.standing(name, one.data[name], lost);
      return { ...one.about, record: { id, ...one.data }, ...(lost.length ? { goneFiles: lost } : {}) };
    }
    const two = read(compare);
    return {
      from: one.about, to: two.about,
      changed: Object.fromEntries(differing(one.data, two.data).map((name) => {
        const [a, b] = [one.data[name] ?? null, two.data[name] ?? null];
        // For a long text, only the lines that differ. The rest would fill the AI's context.
        return [name, typeof a === "string" && typeof b === "string" && a.length + b.length > 400 ? { lines: lines(a, b).map((l) => `${l.kind} ${l.text}`).join("\n") } : { from: a, to: b }];
      })),
    };
  }

  private versionOf(collection: string, id: string, version: number): { data: Data; entry: SqlRow } {
    const entry = this.db.all("SELECT * FROM journal WHERE collection = ? AND record = ? AND version = ?", collection, id, version)[0];
    if (!entry) return fail("not_found", `"${id}" has no version ${version}`, "history lists the versions.");
    if (!entry.after) return fail("refused", `Version ${version} is where it was deleted`, "Choose the one before it.");
    return { data: JSON.parse(String(entry.after)) as Data, entry };
  }

  private mayChange(actor: Actor, collection: string, row: Row): boolean {
    const grant = this.grant(actor, collection, "update");
    if (!grant || !grant.where) return !!grant;
    // Someone's own record stays theirs to look back on, also once it is approved or published.
    if (row.createdBy === actor.id && this.visible(actor, collection, row.id)) return true;
    return !row.deletedAt && this.holds(grant.where, this.over(collection, this.clock(), { actor: actorVar(actor) }), { collection, id: row.id });
  }

  /** Puts a record back to an earlier version, as a new version. Later changes stay in the history, and undo works on it. */
  restore(actor: Actor, input: Data, options: WriteOptions) {
    return this.write(actor, "restore", input, options, (tx) => this.bringBack(tx, input));
  }

  private bringBack(tx: Tx, input: Data): Reply {
    const { collection, id, version } = input as { collection: string; id: string; version: number };
    const grant = this.need(tx.actor, collection, "update");
    if (this.runsWorkspace(tx.actor) && this.raw(collection, id)?.deletedAt) {
      const last = this.db.all("SELECT tx FROM journal WHERE collection = ? AND record = ? ORDER BY seq DESC LIMIT 1", collection, id)[0];
      fail("refused", "It is deleted", `Bring it back first, with undo of ${String(last?.tx)}.`);
    }
    const row = this.target(tx, collection, id, undefined, grant);
    const { data } = this.versionOf(collection, id, version);
    const lost: Data[] = [];
    const kept: string[] = [];
    const changes: Data = {};
    for (const [name, def] of Object.entries(this.collection(collection).fields)) {
      if (isComputed(def) || canonical(data[name] ?? null) === canonical(row.data[name] ?? null)) continue;
      let value = data[name] ?? null;
      if (def.type === "file" && value !== null) {
        const there = this.standing(name, value, lost);
        // With nothing left of the old one, the file it has now is better than none.
        if (!there.length) continue;
        if (def.multiple) value = there;
      }
      try {
        // A state or an approval only changes through its action, also when going back.
        this.writable(tx.actor, collection, grant, { [name]: value });
        changes[name] = value;
      } catch (e) {
        if (!(e instanceof BantoError)) throw e;
        kept.push(name);
      }
    }
    if (Object.keys(changes).length) {
      // They point to records it pointed to before, which this person need not see.
      this.store(tx, collection, row, changes, { ...this.lookup(tx.actor), record: this.lookup(null).record! });
      this.enforce(tx, collection, id, "update", grant);
    }
    tx.more = {
      ...(kept.length ? { kept, note: "The fields in kept stay as they are now, because only an action or someone else may change them." } : {}),
      ...(lost.length ? { lost } : {}),
    };
    return () => ({ record: this.after(tx.actor, collection, id), restored: version, changed: Object.keys(changes), ...tx.more });
  }

  // ---- Prepared changes ----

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

  /** Does the changes one by one: as whoever prepared each, to look, or as the one who releases them. */
  private carry(tx: Tx, changes: Planned[], how: { authors?: boolean; clashes?: string[]; fresh?: Map<Planned, Set<string>> } = {}) {
    changes.forEach((c, i) => {
      const what = `Change ${i + 1} (${c.op.replace("run.", "")})`;
      const actor = how.authors ? this.asNow(c.who) : tx.actor;
      if (!actor) return fail("refused", `${what}: whoever prepared it is no longer a member`, "Drop it, or prepare it again.");
      try {
        const collection = c.input.collection as string;
        const row = c.was || c.version !== undefined ? this.raw(collection, c.input.id) : null;
        const fresh = how.fresh?.get(c);
        if (row && fresh) {
          if (c.op === "delete") c.version = row.version;
          else for (const name of fresh) c.was![name] = row.data[name] ?? null;
        }
        const clash = !row ? [] : c.op === "delete" ? (row.version === c.version ? [] : ["the record"]) : Object.keys(c.was!).filter((n) => canonical(row.data[n] ?? null) !== canonical(c.was![n] ?? null));
        if (clash.length) {
          const text = `${clash.join(", ")} of "${row!.id}" changed after this was prepared${this.lastBy(collection, row!.id)}`;
          if (!how.clashes) fail("conflict", text, "Look at both with prepared, then prepare those fields again with the value you want, or drop the change.");
          else how.clashes.push(`${what}: ${text}`);
        }
        const asks = tx.asks.length;
        this.redo({ ...tx, actor, ...(how.authors ? {} : { author: this.asNow(c.who) ?? PUBLIC }) }, c.op, c.input, c.id);
        if (fresh) {
          c.asks = tx.asks.slice(asks);
          if (!c.asks.length) delete c.asks;
        }
        // A confirmation meant for the one who prepared it does not go away because someone else releases it.
        if (!how.authors && !tx.approver && c.asks && c.who.id !== tx.actor.id && !this.isOwner(tx.actor) && (c.asks.some((n) => n.by !== undefined) || !this.approves(tx.actor, [collection ?? c.op.slice(4)]))) tx.asks.push(...c.asks);
      } catch (e) {
        if (!(e instanceof BantoError)) throw e;
        throw new BantoError(e.code, `${what}: ${e.message}`, e.hint, e.details, e.say);
      }
    });
  }

  /** What would happen if they were released now, or at a time. */
  private trial(actor: Actor, changes: Planned[], how: { authors?: boolean; clashes?: string[]; fresh?: Map<Planned, Set<string>> }, at?: Date): { tx: Tx; problem: string | null } {
    return this.peek(() => {
      const tx = this.begin(actor, "release");
      tx.due = true;
      this.carry(tx, changes, how);
      try {
        this.settle(tx);
        return { tx, problem: null };
      } catch (e) {
        if (!(e instanceof BantoError)) throw e;
        return { tx, problem: e.message };
      }
    }, at);
  }

  private readPrepared(r: SqlRow): Prepared {
    return {
      id: String(r.id), name: r.name as string | null, at: String(r.at), updatedAt: String(r.updated_at), actor: String(r.actor), role: String(r.role), via: r.via as string | null,
      changes: JSON.parse(String(r.changes)) as Planned[], releaseAt: r.release_at as string | null,
      releaser: r.releaser ? (JSON.parse(String(r.releaser)) as Prepared["releaser"]) : null, error: r.error as string | null,
    };
  }

  /** Those who run the workspace, whoever prepared it, and their role, unless that role sees only some of the records. */
  private sharesPrepared(actor: Actor, p: Prepared): boolean {
    if (actor.kind === "public") return false;
    if (this.runsWorkspace(actor) || p.actor === actor.id) return true;
    return p.role === actor.role && p.changes.every((c) => {
      const collection = c.op.startsWith("run.") ? this.blueprint.actions?.[c.op.slice(4)]?.on : String(c.input.collection);
      return !collection || !this.grant(actor, collection, "read")?.where;
    });
  }

  private preparedOf(actor: Actor | null, id: string): Prepared {
    const row = this.db.all("SELECT * FROM prepared WHERE id = ? AND done_at IS NULL", id)[0];
    const p = row && this.readPrepared(row);
    return p && (!actor || this.sharesPrepared(actor, p)) ? p : fail("not_found", `There are no prepared changes "${id}"`, "prepared lists them. Released ones are gone from it, and undo of the release brings them back.");
  }

  /** What is prepared and waits to be released. */
  prepared(actor: Actor, input: Data = {}): Data {
    if (input.id === undefined) {
      const sets = this.db.all("SELECT * FROM prepared WHERE done_at IS NULL ORDER BY id DESC LIMIT 100").map((r) => this.readPrepared(r)).filter((p) => this.sharesPrepared(actor, p));
      return { prepared: sets.map((p) => ({ ...this.aboutPrepared(p), changes: p.changes.length })) };
    }
    const p = this.preparedOf(actor, String(input.id));
    const clashes: string[] = [];
    let problem: string | null;
    let asks: Need[] = [];
    try {
      const { tx, problem: found } = this.trial(actor, p.changes, { authors: true, clashes }, this.releaseTime(p));
      [problem, asks] = [found, tx.asks];
    } catch (e) {
      if (!(e instanceof BantoError)) throw e;
      problem = e.message;
    }
    const seen = this.glimpse(actor, p.changes.map((c) => ({ collection: c.input.collection, record: c.id ?? c.input.id, before: c.was ?? null, after: c.input.data ?? null })));
    return {
      ...this.aboutPrepared(p),
      changes: p.changes.map((c, i) => {
        const part = seen[i];
        const { input: given, ...rest } = c.op.startsWith("run.") ? { ...c.input, ...(c.input.input as Data) } as Data : c.input;
        const mine = c.who.id === actor.id;
        // Whoever wrote it knows what they wrote, but not what was there. Others of the role see neither where they may not read.
        return {
          n: i + 1, op: c.op.replace("run.", ""), ...rest, ...(c.input.data && !mine ? { data: part?.after ?? {} } : {}), ...(c.id ? { id: c.id } : {}),
          ...(c.was && part?.before ? { before: part.before } : {}), by: c.who.id,
        };
      }),
      ...(asks.length ? { needsApproval: reasons(asks) } : {}),
      ...(clashes.length ? { conflicts: clashes } : {}),
      ...(problem ? { problem } : {}),
    };
  }

  private aboutPrepared(p: Prepared): Data {
    return { id: p.id, ...(p.name ? { name: p.name } : {}), at: p.at, by: p.actor, ...(p.via ? { via: p.via } : {}), ...(p.updatedAt === p.at ? {} : { updatedAt: p.updatedAt }), ...(p.releaseAt ? { releaseAt: p.releaseAt } : {}), ...(p.error ? { failed: p.error } : {}) };
  }

  private releaseTime(p: Prepared): Date | undefined {
    return p.releaseAt && Date.parse(p.releaseAt) > this.clock().getTime() ? new Date(p.releaseAt) : undefined;
  }

  /** Files that only a prepared change uses must stay as well. */
  private holdFiles(id: string, changes: Planned[], at: string) {
    // Those who share the changes may open the files in them, but only what one of those who wrote them could open.
    const open = (file: string) => changes.some((c) => mentions(c).includes(file) && this.canOpen(this.asNow(c.who) ?? PUBLIC, file));
    this.useFiles("", id, [...new Set(mentions(changes))].map((file) => ({ field: open(file) ? "changes" : "~changes", file, kind: "mention" })), at, null);
  }

  /** Puts changes aside, to be looked at and released together. They are tried at once, so mistakes show now and not at the release. */
  prepare(actor: Actor, input: Data, options: WriteOptions): Data {
    const { id, name, changes = [], drop, discard } = input as { id?: string; name?: string; changes?: { op: string; input: Data }[]; drop?: number[]; discard?: boolean };
    const known = id === undefined ? null : this.preparedOf(actor, id);
    if (!known && !changes.length) return fail("invalid", "Send changes, such as [{ \"op\": \"update\", \"collection\": \"…\", \"id\": \"…\", \"data\": {…} }]");
    if (name !== undefined && (!name.trim() || name.length > 80)) fail("invalid", "name needs 1 to 80 characters");
    if (discard)
      return this.write(actor, "prepare", input, options, (tx) => {
        this.db.all("DELETE FROM prepared WHERE id = ?", known!.id);
        this.holdFiles(known!.id, [], tx.now.toISOString());
        return { discarded: known!.id };
      });
    for (const n of drop ?? []) if (!known || !Number.isInteger(n) || n < 1 || n > known.changes.length) fail("invalid", `There is no change ${n}`);
    let list = (known?.changes ?? []).filter((_, i) => !drop?.includes(i + 1));
    const fresh = new Map<Planned, Set<string>>();
    const { id: by, name: called, role, kind, app } = actor;
    const who: Actor = { id: by, name: called, role, kind, ...(app ? { app } : {}) };
    const add = (c: Planned, fields: string[] = []) => {
      list.push(c);
      fresh.set(c, new Set(fields));
    };
    for (const { op, input: { version, ...given } } of changes) {
      if (op === "create") {
        const collection = String(given.collection);
        if (!given.data === !given.records) fail("invalid", "Send either data or records");
        for (const data of (given.records as Data[] | undefined) ?? [given.data as Data])
          add({ op, input: { collection, data }, id: newId(collection.slice(0, 4).replace(/_/g, ""), this.clock().getTime()), who });
        continue;
      }
      if (op.startsWith("run.")) {
        add({ op, input: { ...given, ...(version === undefined ? {} : { version }) }, who });
        continue;
      }
      const touches = (c: Planned) => c.id === given.id || (c.input.id === given.id && (c.op.startsWith("run.") || c.input.collection === given.collection));
      const last = list.findLast(touches);
      if (version !== undefined && !last) {
        const row = this.raw(String(given.collection), given.id);
        if (row && row.version !== version) fail("conflict", `It changed after you read it (version is now ${row.version}${this.lastBy(String(given.collection), row.id)})`, "Read it again with get.");
      }
      if (op === "delete") {
        // Something that only exists here needs no deleting.
        if (list.some((c) => c.id === given.id)) list = list.filter((c) => !touches(c));
        else add({ op, input: given, version: 0, who });
        continue;
      }
      const data = given.data as Data;
      if (last?.op === "create" || (last?.op === "update" && last.who.id === actor.id)) {
        last.input = { ...last.input, data: { ...(last.input.data as Data), ...data } };
        fresh.set(last, new Set([...(fresh.get(last) ?? []), ...Object.keys(data)]));
      } else add({ op, input: given, was: {}, who }, Object.keys(data));
    }
    if (!list.length) return fail("invalid", "Nothing is left", "To throw the prepared changes away, pass discard: true.");
    if (list.length > PREPARED_MAX) return fail("too_large", `At most ${PREPARED_MAX} changes fit together`);
    const clashes: string[] = [];
    let tx: Tx | null = null;
    let problem: string | null;
    try {
      ({ tx, problem } = this.trial(actor, list, { authors: true, clashes, fresh }));
    } catch (e) {
      // Dropping one must work even while another cannot run.
      if (!(e instanceof BantoError) || changes.length) throw e;
      problem = e.message;
    }
    return this.write(actor, "prepare", input, options, (own) => {
      const at = own.now.toISOString();
      const key = known?.id ?? newId("prep", own.now.getTime());
      if (tx) own.shown.push(...this.net(tx));
      this.db.all(
        `INSERT INTO prepared(id,name,at,updated_at,actor,role,via,changes) VALUES(?1,?2,?3,?3,?4,?5,?6,?7)
         ON CONFLICT(id) DO UPDATE SET name = coalesce(?2, name), updated_at = ?3, changes = ?7, release_at = NULL, releaser = NULL, error = NULL`,
        key, name?.trim() ?? null, at, actor.id, actor.role, actor.kind === "agent" ? (actor.app ?? null) : null, JSON.stringify(list));
      this.holdFiles(key, list, at);
      const entries = tx ? changesOf(tx) : [];
      const seen = this.glimpse(actor, entries as unknown as Data[]);
      const titles = new Map(entries.map((e, i) => [e.record, seen[i]?.title]));
      return {
        prepared: key,
        changes: list.map((c, i) => {
          const record = c.id ?? c.input.id;
          return { n: i + 1, op: c.op.replace("run.", ""), ...(c.input.collection ? { collection: c.input.collection } : {}), ...(record ? { id: record } : {}), ...(titles.get(String(record)) ? { title: titles.get(String(record)) } : {}) };
        }),
        ...(tx?.asks.length ? { needsApproval: reasons(tx.asks) } : {}),
        ...(clashes.length ? { conflicts: clashes } : {}),
        ...(problem ? { problem, note: "It is kept, but it cannot be released like this." } : {}),
        ...(known?.releaseAt ? { unscheduled: "It was planned to be released at a time. Since it changed, plan that again." } : {}),
      };
    });
  }

  /** One change for each record, from what it was to what it becomes. */
  private net = (tx: Tx): Data[] => this.previewOf({ ...tx, notes: [], shown: [] });

  /** Does all prepared changes in one transaction, now or at a time. */
  release(actor: Actor, input: Data, options: WriteOptions): Data {
    const p = this.preparedOf(actor, String(input.id));
    if (input.cancel)
      return this.write(actor, "release", input, options, (tx) => {
        if (!p.releaseAt) return fail("refused", "It is not planned for a time");
        this.db.all("UPDATE prepared SET release_at = NULL, releaser = NULL WHERE id = ?", p.id);
        tx.notes.push({ canceled: p.id, ...(p.name ? { name: p.name } : {}) });
        return { canceled: p.id };
      });
    return this.write(actor, "release", input, options, (tx) => (input.at === undefined ? this.carryOut(tx, p.id) : this.schedule(tx, input)));
  }

  private carryOut(tx: Tx, id: string): Data {
    const p = this.preparedOf(null, id);
    this.carry(tx, p.changes);
    this.db.all("UPDATE prepared SET done_at = ?, tx = ?, release_at = NULL, releaser = NULL, error = NULL WHERE id = ?", tx.now.toISOString(), tx.id, id);
    this.holdFiles(id, [], tx.now.toISOString());
    return { released: id, records: tx.entries.size };
  }

  private schedule(tx: Tx, input: Data, seen?: Data[]): Data {
    const p = this.preparedOf(null, String(input.id));
    const at = normalizeDateTime(String(input.at), this.zone);
    if (!at) return fail("invalid", "at is a time such as 2027-04-01T00:00");
    if (Date.parse(at) <= tx.now.getTime()) return fail("invalid", "at has already passed", "Leave it out to release now.");
    const { tx: then, problem } = this.trial(tx.actor, p.changes, {}, new Date(at));
    if (problem) return fail("refused", problem);
    // Only what was approved may happen, so the approval is for this content.
    const mark = sha256(canonical([p.changes, at]));
    if (seen && !seen.some((p) => (p.scheduled as Data | undefined)?.mark === mark)) return fail("conflict", "The prepared changes are not the same as when this was asked");
    if (!tx.approver) tx.asks.push(...distinct(then.asks));
    for (const subject of then.subjects) tx.subjects.add(subject);
    tx.notes.push({ scheduled: { id: p.id, ...(p.name ? { name: p.name } : {}), at, mark } });
    const rows = this.net(then);
    if (seen) this.assertAsApproved({ now: at, rows: seen.filter((p) => p.collection) }, then);
    tx.shown.push(...rows);
    const { id, name, role, kind, app } = tx.actor;
    this.db.all("UPDATE prepared SET release_at = ?, releaser = ?, error = NULL WHERE id = ?", at, JSON.stringify({ who: { id, name, role, kind, ...(app ? { app } : {}) }, approver: tx.approver, reason: tx.reason, ...(seen ? { approved: { now: at, rows } } : {}) }), p.id);
    return { scheduled: p.id, at };
  }

  /** Releases what was planned for now. If it cannot, it stays prepared and a note tells the next one who works here. */
  private releaseDue(r: SqlRow, now: Date) {
    const p = this.readPrepared(r);
    let error = "";
    try {
      const who = this.asNow(p.releaser!.who) ?? fail("refused", "Whoever planned it is no longer a member");
      const result = this.write(who, "release", { id: p.id }, p.releaser!.reason ? { reason: p.releaser!.reason } : {}, (tx) => {
        tx.due = true;
        const done = this.carryOut(tx, p.id);
        this.settle(tx);
        if (p.releaser!.approved) this.assertAsApproved(p.releaser!.approved, tx);
        return done;
      }, p.releaser!.approver);
      if (!result.asked) return;
      error = "A person must approve it first.";
    } catch (e) {
      if (!(e instanceof BantoError)) throw e;
      error = e.message;
    }
    this.db.all("UPDATE prepared SET release_at = NULL, releaser = NULL, error = ? WHERE id = ?", error, p.id);
    this.db.all("INSERT INTO notes(id,at,actor,role,text) VALUES(?,?,?,?,?)", newId("note", now.getTime()), now.toISOString(), "system", p.role, `The prepared changes ${p.name ?? ""} (${p.id}) were planned for ${p.releaseAt}, but could not be released: ${error}`.slice(0, NOTE_MAX));
  }

  // ---- Looking before the release ----

  /** Someone who does not run the workspace could see what is planned for later by choosing a time. Only for those who may read it anyway. */
  private seesAhead(actor: Actor): boolean {
    return this.runsWorkspace(actor) || Object.keys(this.blueprint.collections).every((c) => {
      if (!this.grant(PUBLIC, c, "read")?.where) return true;
      const own = this.grant(actor, c, "read");
      return !!own && !own.where;
    });
  }

  /** A link that shows the workspace to anyone who has it, as a visitor would see it then. */
  lookLink(actor: Actor, input: Data): { look: Look; until: string } {
    const p = input.id === undefined ? null : this.preparedOf(actor, String(input.id));
    if (!p && input.at === undefined) return fail("invalid", "Send id for prepared changes, at for a time, or both");
    const days = Number(input.days ?? LOOK_DAYS);
    if (days < 1 || days > LOOK_DAYS_MAX) return fail("invalid", `days goes from 1 to ${LOOK_DAYS_MAX}`);
    const at = input.at === undefined ? null : (normalizeDateTime(String(input.at), this.zone) ?? fail("invalid", "at is a time such as 2027-04-01T00:00"));
    if (at && !this.seesAhead(actor)) return fail("forbidden", "You may not look at another time", "Your role does not read everything that visitors will see then.");
    if (input.changes && !p) return fail("invalid", "changes goes with id");
    const until = this.clock().getTime() + days * 86_400_000;
    const body = [`${input.changes ? "pc" : "pv"}_${p?.id ?? "-"}`, actor.id, until.toString(36), at ? Date.parse(at).toString(36) : "0"].join(".");
    return { look: this.look(`${body}.${this.lookSign(body)}`), until: new Date(until).toISOString() };
  }

  private lookSign = (body: string) => createHmac("sha256", this.hookSecret).update(`look:${body}`).digest("base64url").slice(0, 32);

  /** Reads a preview link. It ends with its time, with the release, and when whoever made it leaves. */
  look(token: string): Look {
    const [, body = "", kind, set, member = "", until = "", at = ""] = /^(p([vc])_(-|prep_\w+)\.([\w-]+)\.([0-9a-z]+)\.([0-9a-z]+))\./.exec(token) ?? [];
    const [right, given] = [Buffer.from(this.lookSign(body)), Buffer.from(token.slice(body.length + 1))];
    const actor = body && right.length === given.length && timingSafeEqual(right, given) && Number.parseInt(until, 36) > this.clock().getTime() ? this.member(member) : null;
    const row = set?.startsWith("prep_") ? this.db.all("SELECT * FROM prepared WHERE id = ? AND done_at IS NULL", set)[0] : null;
    if (!actor || (set !== "-" && !row)) return failTo("previewEnded", "not_found", "This preview has ended");
    const planned = row && this.seesAhead(actor) ? this.releaseTime(this.readPrepared(row)) : undefined;
    return { token, set: row ? String(row.id) : null, actor, at: at !== "0" ? new Date(Number.parseInt(at, 36)) : (planned ?? this.clock()), list: kind === "c" };
  }

  /** Runs fn in the workspace as the link shows it. Whatever fn writes is gone afterwards, so a form can be tried. */
  inside<T>(look: Look, fn: (records: { collection: string; id: string }[]) => T): T {
    return this.peek(() => {
      const tx = this.begin(look.actor, "release", null, look.actor.id);
      if (look.set) this.carry(tx, this.preparedOf(null, look.set).changes, { authors: true, clashes: [] });
      return fn(changesOf(tx).filter((e) => e.after).map((e) => ({ collection: e.collection, id: e.record })));
    }, look.at);
  }

  /** What a set changes, for a page that shows it to a person. */
  comparison(look: Look) {
    const p = this.preparedOf(null, look.set!);
    return this.peek(() => {
      const tx = this.begin(look.actor, "release", null, look.actor.id);
      this.carry(tx, p.changes, { authors: true, clashes: [] });
      const changes = this.runsWorkspace(look.actor) ? this.net(tx) : this.previewFor(look.actor, this.net(tx));
      return { name: p.name, releaseAt: p.releaseAt, op: "release", why: [] as string[], now: tx.now.toISOString(), workspace: { name: this.blueprint.name, timezone: this.zone }, changes, names: this.namesIn(changes, look.actor), words: this.wordsFor(changes) };
    }, look.at);
  }

  /** Removes one file for good, wherever it is used and from every earlier version. The journal keeps only that it happened. */
  deleteFile(actor: Actor, input: Data, options: WriteOptions) {
    return this.write(actor, "delete_file", input, options, (tx) => {
      const id = String(input.id);
      const row = this.db.all("SELECT by, used FROM files WHERE id = ? AND gone = 0", id)[0];
      const slip = row?.by === sender(actor) && !row.used;
      if (!row || (!slip && !this.runsWorkspace(actor))) return fail("not_found", `There is no file "${id}"`);
      // Something sent by mistake and never used can go without asking.
      if (!slip && !this.isOwner(actor)) tx.asks.push({ why: "deleting for good" });
      return this.dropFile(tx, id);
    });
  }

  private dropFile(tx: Tx, id: string): Data {
    this.fileInfo(id);
    const links = this.db.all("SELECT DISTINCT collection, record FROM links WHERE file = ? AND collection != ''", id);
    let removed = 0;
    for (const { collection: c, record } of links) {
      const collection = String(c);
      const row = this.raw(collection, record);
      const fields = Object.entries(this.blueprint.collections[collection]?.fields ?? {});
      const data = row && { ...row.data };
      for (const [name, def] of fields) {
        if (!data || def.type !== "file" || ![data[name] ?? []].flat().includes(id)) continue;
        const rest = ([data[name]].flat() as string[]).filter((f) => f !== id);
        if (def.required && !rest.length) fail("refused", `${collection}/${String(record)} needs this file`, "Put another file in its place first.");
        if (rest.length) data[name] = rest;
        else delete data[name];
      }
      if (row && canonical(data) !== canonical(row.data)) {
        this.put(tx, collection, row.id, row, data);
        removed++;
      }
    }
    // Texts and pages may still name it. They show nothing in its place.
    const named = this.db.all("SELECT 1 FROM links WHERE file = ?", id).length;
    this.db.all("UPDATE files SET gone = 1, name = '' WHERE id = ?", id);
    tx.subjects.add("files");
    this.db.scrub?.();
    tx.notes.push({ deletedFile: id, ...(named ? { stillNamed: named } : {}) });
    return { deleted: id, ...(removed ? { removedFrom: removed } : {}), ...(named ? { stillNamed: named } : {}) };
  }

  /** For when the content must go from the journal too, such as erasing personal data. Cannot be undone. */
  purge(actor: Actor, input: Data, options: WriteOptions) {
    if (!this.runsWorkspace(actor)) fail("forbidden", "You may not purge");
    return this.write(actor, "purge", input, options, (tx) => {
      if (!this.isOwner(actor)) tx.asks.push({ why: "deleting for good" });
      return this.eraseAll(tx, input);
    });
  }

  private eraseAll(tx: Tx, input: Data): Data {
    const all = (input.records ?? [input]) as Data[];
    if (input.records !== undefined && (input.id !== undefined || input.collection !== undefined)) return fail("invalid", "Send either collection and id, or records");
    if (!all.length || all.length > PURGE_MAX) return fail("invalid", `records takes 1 to ${PURGE_MAX}`);
    if (all.some((r) => typeof r?.collection !== "string" || typeof r.id !== "string")) return fail("invalid", "purge needs collection and id, or records with both for each");
    const sources = new Set<string>();
    const purged = all.map((r) => this.erase(tx, r.collection as string, r.id as string, sources));
    this.db.scrub?.();
    return {
      purged: input.records ? purged : purged[0],
      ...(sources.size ? { stillInFiles: [...sources], note: "The files they were imported from still have them, along with others. delete_file removes such a file." } : {}),
    };
  }

  /** Called once after the whole database went back to an earlier moment, before anything else happens. See rewind.ts. */
  returned(kept: Kept) {
    this.db.tx(() => {
      const last = this.db.all("SELECT at FROM journal ORDER BY seq DESC LIMIT 1")[0]?.at ?? null;
      putBack(this.db, kept);
      // As a change of its own, so that no number of a revision stands for two blueprints.
      const at = this.clock().toISOString();
      if (this.rev && kept.rev > this.rev) this.db.all("INSERT INTO blueprints(rev,at,by,reason,body) SELECT ?,?,'system',?,body FROM blueprints WHERE rev = ?", kept.rev + 1, at, `As it was at ${kept.to}`, this.rev);
      this.forget();
      for (const file of kept.files) this.weigh(String(file.id), at);
      if (this.rev) this.planJobs(this.blueprint, this.clock());
      const tx = this.begin(SYSTEM_ACTOR, "rewind", `The workspace went back to ${kept.to}`);
      tx.silent = true;
      tx.notes.push({ rewound: kept.to });
      const sources = new Set<string>();
      for (const what of kept.erased) {
        const [collection, id] = what.split("/") as [string, string];
        if (this.db.all("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", `c_${collection}`).length) this.erase(tx, collection, id, sources, true);
      }
      this.db.scrub?.();
      this.commit(tx);
      this.db.all("INSERT OR REPLACE INTO meta(key,value) VALUES('rewound',?)", JSON.stringify({ token: kept.token, at: kept.at, to: kept.to, undo: kept.undo, last }));
    });
    this.forget();
  }

  /** again: it was erased before, and an older copy of the database brought it back, perhaps from when it was in use. */
  private erase(tx: Tx, collection: string, id: string, sources: Set<string>, again = false): string {
    if (!again) this.collection(collection);
    const row = this.raw(collection, id);
    if (!row && !again) return fail("not_found", `There is no "${id}" in ${collection}`);
    if (row && !row.deletedAt && !again) return fail("refused", "Delete it first", "delete can be undone. purge cannot.");
    // Earlier versions of the record may have used other files. They go too.
    this.db.all("DELETE FROM file_uses WHERE collection = ? AND record >= ? AND record < ?", `~${collection}`, `${id}/`, `${id}0`);
    const files = this.db.all("DELETE FROM file_uses WHERE collection = ? AND record = ? RETURNING file", collection, id);
    if (again) this.db.all("DELETE FROM links WHERE collection = ? AND record = ?", collection, id);
    this.db.all(`DELETE FROM ${table(collection)} WHERE id = ?`, id);
    // What a person approved ran again, with ids of its own. Such a request is known by the transaction it became, or the file it brought in.
    const made = JSON.stringify(this.db.all("SELECT DISTINCT tx FROM journal WHERE collection = ? AND record = ?", collection, id).map((r) => r.tx));
    const asked: SqlRow[] = [];
    // The request that is running this purge stays, because its result is written to it.
    const drop = "DELETE FROM asks WHERE (state != 'waiting' OR op != 'purge') AND";
    // One for each table that schema.ts says holds words of records. A test looks into all tables for what is left.
    const clear: Record<(typeof COPIES)[number], () => void> = {
      journal: () => this.db.all("UPDATE journal SET before = NULL, after = NULL, reason = NULL WHERE collection = ? AND record = ?", collection, id),
      asks: () => {
        asked.push(...this.db.all(`${drop} (instr(basis, ?1) > 0 OR instr(input, ?1) > 0) RETURNING at`, id));
        asked.push(...this.db.all(`${drop} EXISTS (SELECT 1 FROM json_each(?) j WHERE instr(result, j.value) > 0) RETURNING at`, made));
        asked.push(...this.db.all("DELETE FROM asks WHERE id IN (SELECT ask FROM imports WHERE tx IN (SELECT value FROM json_each(?))) RETURNING at", made));
      },
      imports: () => {
        for (const { file } of this.db.all(`UPDATE imports SET problems = '[]', input = json_remove(input, '$.data', '$.unsure') WHERE tx IN (SELECT value FROM json_each(?))
          RETURNING (SELECT f.id FROM files f WHERE f.id = json_extract(input,'$.file') AND f.gone = 0) AS file`, made)) if (file) sources.add(String(file));
      },
      requests: () => this.db.all("DELETE FROM requests WHERE instr(response, ?) > 0", id),
      notes: () => this.db.all("DELETE FROM notes WHERE record = ?1 OR instr(text, ?1) > 0", id),
      outbox: () => {
        // What was sent by versions before 0.8.3 still has its words.
        this.db.all("UPDATE outbox SET body = '' WHERE state = 'sent' AND hook != '' AND body != ''");
        // A message may hold its words without its id. Then it is known by the record or the moment it was about. One still waiting is not sent any more.
        this.db.all("DELETE FROM outbox WHERE record = ?1 OR instr(body, ?1) > 0 OR (hook != '' AND state != 'sent' AND at IN (SELECT at FROM journal WHERE collection = ?2 AND record = ?1 UNION ALL SELECT value FROM json_each(?3)))", id, collection, JSON.stringify(asked.map((r) => r.at)));
      },
      notices: () => this.db.all("UPDATE notices SET title = NULL, text = NULL, records = NULL WHERE title IS NOT NULL AND instr(records, ?) > 0", id),
      inbox: () => this.db.all("DELETE FROM inbox WHERE body IS NOT NULL AND instr(body, ?) > 0", id),
      prepared: () => {
        for (const r of this.db.all("SELECT * FROM prepared WHERE instr(changes, ?1) > 0 OR instr(releaser, ?1) > 0", id)) {
          const rest = this.readPrepared(r).changes.filter((c) => !JSON.stringify(c).includes(id));
          if (rest.length && !r.done_at) this.db.all("UPDATE prepared SET changes = ?, release_at = NULL, releaser = NULL WHERE id = ?", JSON.stringify(rest), r.id!);
          else this.db.all("DELETE FROM prepared WHERE id = ?", r.id!);
          if (!r.done_at) this.holdFiles(String(r.id), rest, tx.now.toISOString());
        }
      },
      files: () => {
        for (const { file } of files)
          // What something else uses, now or in an earlier version, stays with the usual time.
          this.db.all(`UPDATE files SET gone = 1, name = '' WHERE id = ?1 AND NOT EXISTS(SELECT 1 FROM links WHERE file = ?1)
            AND NOT EXISTS(SELECT 1 FROM file_uses WHERE file = ?1)`, file!);
      },
    };
    for (const name of COPIES) clear[name]();
    tx.subjects.add(collection);
    tx.notes.push({ purged: `${collection}/${id}` });
    return id;
  }

  // ---- Changing the blueprint ----

  private next(input: Data): Blueprint {
    if (input.revision !== undefined) {
      const row = this.db.all("SELECT body FROM blueprints WHERE rev = ?", Number(input.revision))[0];
      if (!row) return fail("not_found", `There is no revision ${String(input.revision)} of the blueprint`);
      return validate(JSON.parse(String(row.body)), this.plugins);
    }
    if (!input.blueprint === !input.patch) return fail("invalid", "Send either blueprint (all of it) or patch (what changes)");
    if (this.rev && typeof input.blueprint === "object" && !("name" in input.blueprint!))
      return fail("invalid", "blueprint is all of it, and this has no name, so it looks like a part", "Send what changes in patch. On the command line: --patch @file.json");
    const base = this.renamed(this.blueprint, (input.rename as Record<string, string> | undefined) ?? {});
    return validate(input.blueprint ?? mergePatch(base, input.patch), this.plugins);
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
      ...Object.entries(rename).map(([from, to]): Change => ({ path: `collections.${from.replace(".", ".fields.")} → ${to}`, kind: "change", careful: holdsBack(this.blueprint, from) })),
      ...diff(this.renamed(this.blueprint, rename), next, this.plugins, new Set(this.db.all("SELECT DISTINCT role FROM members").map((r) => String(r.role)))),
    ];
  }

  /** How many records do not fit the blueprint that was just installed: values of another kind, and rules that refuse their next change. Neither stops the new blueprint. */
  private misfits(tx: Tx, old: Blueprint): Data[] {
    return Object.entries(this.blueprint.collections).flatMap(([collection, c]) => {
      if (!old.collections[collection] || canonical(old.collections[collection]) === canonical(c)) return [];
      const stored = Object.fromEntries(Object.entries(c.fields).filter(([, f]) => !isComputed(f)));
      const found = new Map<string, { count: number; example: string }>();
      const note = (problem: string, example: string) => found.set(problem, { example, ...found.get(problem), count: (found.get(problem)?.count ?? 0) + 1 });
      // The newest are the ones people still work with.
      const rows = this.db.all(`SELECT id, version, data FROM ${table(collection)} WHERE deleted_at IS NULL ORDER BY id DESC LIMIT ${SURVEY_MAX + 1}`);
      for (const row of rows.slice(0, SURVEY_MAX)) {
        const [id, data] = [String(row.id), JSON.parse(String(row.data)) as Data];
        const problems: Problem[] = [];
        const held = Object.fromEntries(Object.entries(data).filter(([name]) => Object.hasOwn(stored, name)));
        const kept = checkRecord(stored, held, { zone: this.zone }, problems);
        // Writing it would tidy it. Until then no condition finds it and no sum counts it.
        for (const name of Object.keys(held))
          if (!problems.some((p) => p.field === name) && canonical(held[name] ?? null) !== canonical(kept[name] ?? null)) problems.push({ field: name, message: `is kept in another form than ${stored[name]!.type} is, so conditions and sums miss it. Writing the same value again with update puts it right` });
        for (const p of problems) note(`${p.field}: ${p.message}`, id);
        try {
          const as = { collection, record: id, version: Number(row.version), before: null, after: data };
          // Closed days are not counted: what was booked before them may stay.
          this.judge({ ...tx, op: "undo", entries: new Map([[`${collection}/${id}`, as]]) }, collection, id, data, true);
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
      if (kind !== "add" || !field || next.collections[collection!]!.fields[field]!.default === undefined || !this.blueprint.collections[collection!]) return [];
      const { locked } = next.collections[collection!]!.fields[field]!;
      // A field that was there before and was taken out still has what it held.
      const count = Number(this.db.all(`SELECT count(*) n FROM ${table(collection!)} WHERE deleted_at IS NULL AND data->>'$.${field}' IS NULL`)[0]!.n);
      return count ? [`The default of ${collection}.${field} is only for new records. ${count} that exist are empty there. If they should have a value, ${locked ? "an action has to set it, because the field is locked" : "fill them with update"}.`] : [];
    })];
  }

  plan(actor: Actor, input: Data) {
    if (!this.runsWorkspace(actor)) fail("forbidden", "You may not change the blueprint");
    // The same code as apply, taken back, so that it cannot promise anything else.
    return this.peek(() => {
      const { rev } = this;
      const tx = this.begin(actor, "apply", null, null);
      const { revision: _, ...found } = this.install(tx, input);
      return { revision: rev, ...found, needsApproval: tx.asks.length > 0 };
    });
  }

  /**
   * While a workspace is being set up there is nothing to protect, and nobody could answer: no record was ever written, and no device
   * is registered. Until then the blueprint changes freely, except for how a person confirms, which someone asked for.
   */
  private needsOwner(changes: Change[]) {
    if (this.rev === 0 || !changes.some((c) => c.careful)) return false;
    return this.used() || loosensProof(changes);
  }

  private used = () => this.db.all("SELECT 1 FROM journal WHERE collection IS NOT NULL LIMIT 1").length > 0 || this.db.all("SELECT 1 FROM passkeys LIMIT 1").length > 0;

  apply(actor: Actor, input: Data, options: WriteOptions) {
    if (!this.runsWorkspace(actor)) fail("forbidden", "You may not change the blueprint");
    return this.write(actor, "apply", input, options, (tx) => {
      const base = input.baseRevision;
      if (base !== undefined && base !== this.rev)
        fail("conflict", `The blueprint is already at revision ${this.rev}`, "Read it again with blueprint.");
      return this.install(tx, input);
    });
  }

  private install(tx: Tx, input: Data): Data {
    const next = this.next(input);
    const rename = (input.rename as Record<string, string> | undefined) ?? {};
    const changes = this.changesTo(next, rename);
    const notes = [...newlySeen(changes, next), ...this.unfilled(changes, next), ...this.notesOn(next)];
    if (!changes.length) return { revision: this.rev, changes, misfits: [], ...(notes.length ? { notes } : {}) };
    const old = this.renamed(this.blueprint, rename);
    if (!this.isOwner(tx.actor) && !tx.approver && this.needsOwner(changes))
      tx.asks.push(...changes.filter((c) => c.careful).map((c) => ({ why: `blueprint: ${c.kind} ${c.path}` })));
    for (const [from, to] of Object.entries(rename)) {
      const [collection, field] = from.split(".") as [string, string];
      const move = (col: string) =>
        `json_remove(json_set(${col},'$.${to}',json(${col}->'$.${field}')),'$.${field}')`;
      const has = (col: string) => `json_type(${col},'$.${field}') IS NOT NULL`;
      this.db.all(`UPDATE ${table(collection)} SET data = ${move("data")} WHERE ${has("data")}`);
      for (const col of ["before", "after"])
        this.db.all(`UPDATE journal SET ${col} = ${move(col)} WHERE collection = ? AND ${has(col)}`, collection);
      this.db.all("UPDATE links SET field = ? WHERE collection = ? AND field = ?", to, collection, field);
      this.db.all("UPDATE OR IGNORE links SET field = ? WHERE collection = ? AND field = ?", `~${to}`, collection, `~${field}`);
    }
    const rev = this.rev + 1;
    const body = JSON.stringify(next);
    if (Buffer.byteLength(body) > 1_500_000) fail("too_large", "The blueprint can be at most 1.5 MB, pages included", "Upload pictures and large parts as files and use them as /files/<id>.");
    this.db.all("INSERT INTO blueprints(rev,at,by,reason,body) VALUES(?,?,?,?,?)", rev, tx.now.toISOString(), tx.actor.id, tx.reason, body);
    createCollections(this.db, next, this.names(next));
    this.db.all("DELETE FROM jobs WHERE name NOT IN (SELECT value FROM json_each(?))", JSON.stringify(Object.keys(next.jobs ?? {})));
    this.planJobs(next, tx.now);
    this.forget();
    this.useBlueprint(tx.now.toISOString());
    if (changes.some((c) => c.path.endsWith("keepFiles")))
      for (const { id } of this.db.all("SELECT id FROM files WHERE gone = 0 AND free_at IS NOT NULL")) this.weigh(String(id), tx.now.toISOString());
    const misfits = this.misfits(tx, old);
    notes.push(...this.shortcuts.broken((id) => this.member(id)));
    tx.notes.push({ blueprint: rev, changes, ...(misfits.length ? { misfits } : {}) });
    return { revision: rev, changes, misfits, ...(notes.length ? { notes } : {}) };
  }

  readBlueprint(actor: Actor, input: Data) {
    if (!this.runsWorkspace(actor)) fail("forbidden", "You may not read the blueprint");
    if (typeof input.path === "string") {
      const from = input.revision === undefined ? this.blueprint : this.revision(Number(input.revision));
      // A name can contain "." (/feed.xml). If all the rest is a name, use it.
      let value: unknown = from;
      for (let rest = input.path; rest && value !== undefined; ) {
        const own = (key: string) => value !== null && typeof value === "object" && Object.hasOwn(value, key);
        const key = own(rest) ? rest : rest.split(".")[0]!;
        value = own(key) ? (value as Data)[key] : undefined;
        rest = rest.slice(key.length + 1);
      }
      if (value === undefined) return fail("not_found", `The blueprint has no ${input.path}`);
      return { revision: input.revision ?? this.rev, path: input.path, value };
    }
    if (input.revision === undefined) {
      const history = this.db.all("SELECT rev, at, by, reason FROM blueprints ORDER BY rev DESC LIMIT 20");
      return { revision: this.rev, blueprint: this.blueprint, history };
    }
    return { revision: Number(input.revision), blueprint: this.revision(Number(input.revision)) };
  }

  private revision(rev: number): Blueprint {
    const row = this.db.all("SELECT body FROM blueprints WHERE rev = ?", rev)[0];
    if (!row) return fail("not_found", `There is no revision ${rev} of the blueprint`);
    return JSON.parse(String(row.body)) as Blueprint;
  }

  // ---- Members and keys ----

  member(id: string, as?: Kind): Actor | null {
    const r = this.db.all("SELECT * FROM members WHERE id = ? AND disabled = 0", id)[0];
    return r ? { id: String(r.id), name: String(r.name), role: String(r.role), kind: as ?? (String(r.kind) as Kind) } : null;
  }

  private onlyOwner(actor: Actor) {
    if (actor.role !== "owner" || actor.kind !== "person") fail("forbidden", "Only the owner, a person, can manage members and keys");
  }

  members(actor: Actor) {
    if (!this.runsWorkspace(actor)) fail("forbidden", "You may not see the members");
    const keys = this.db.all(`SELECT id, member, label, scope, created_at, expires_at, revoked_at FROM keys
      UNION ALL SELECT id, member, label, 'device', created_at, NULL, NULL FROM passkeys ORDER BY created_at`);
    return {
      members: this.db.all("SELECT * FROM members ORDER BY created_at, id").map((m) => ({
        id: m.id, name: m.name, role: m.role, kind: m.kind, ...(m.disabled ? { disabled: true } : {}),
        keys: keys.filter((k) => k.member === m.id).map((k) => ({
          id: k.id, label: k.label, scope: k.scope, createdAt: k.created_at,
          ...(k.expires_at ? { expiresAt: k.expires_at } : {}), ...(k.revoked_at ? { revokedAt: k.revoked_at } : {}),
        })),
      })),
    };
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
    return this.entrust(actor, "save_member", input, options, (tx) => this.keepMember(tx, input));
  }

  private keepMember(tx: Tx, input: Data): Data {
    const member = this.putMember(input);
    tx.notes.push({ member });
    return { member, ...(member.kind === "person" && !member.disabled ? this.unnamed(member.id) : {}) };
  }

  /**
   * A role may only reach records through one that names the member, such as staff.account == actor.id. Until that one does, the
   * member sees nothing, and nobody would know why.
   */
  private unnamed(id: string): { attention?: string[] } {
    const { collections } = this.blueprint;
    const { can = {}, run = {} } = this.role(this.member(id) ?? PUBLIC) ?? {};
    const wheres = [
      ...Object.entries(can).flatMap(([c, g]) => (typeof g === "object" ? VERBS.map((v) => [c, normalizePermission(g[v])?.where] as const) : [])),
      ...Object.entries(run).map(([a, p]) => [this.blueprint.actions?.[a]?.on ?? "", normalizePermission(p)?.where] as const),
    ];
    const missing = new Set<string>();
    for (const [from, where] of wheres)
      for (const [, path] of (where ?? "").matchAll(/(?<![\w.])([A-Za-z_][\w.]*)\s*==\s*actor\.id\b/g)) {
        const steps = path!.split(".");
        const last = steps.pop()!;
        const place = steps.reduce<string | undefined>((c, step) => {
          const field = c === undefined ? undefined : collections[c]?.fields[step];
          return field?.type === "ref" ? field.to : undefined;
        }, from);
        const field = place === undefined ? undefined : collections[place]?.fields[last];
        // A task may have nobody yet. Someone's own record is what is looked for: it is reached through a reference, or there is one for each.
        if (field?.type !== "member" || !(steps.length || field.unique)) continue;
        if (!this.db.all(`SELECT 1 FROM ${table(place!)} r WHERE r.deleted_at IS NULL AND ${column("r", last)} = ? LIMIT 1`, id).length) missing.add(`${place}.${last}`);
      }
    return missing.size ? { attention: [...missing].map((at) => `The role of "${id}" depends on ${at}, and no record there names "${id}" yet, so they will not see what is theirs. Create that record, or set ${at} to "${id}" on the one that is them.`) } : {};
  }

  // ---- Shortcuts ----

  /** One's own is seen by nobody else and does only what they may do anyway, so nobody is asked and the journal has nothing to tell. */
  saveShortcut(actor: Actor, input: Data, options: WriteOptions) {
    return this.write(actor, "save_shortcut", input, options, () => this.shortcuts.save(actor, input));
  }

  shareShortcut(actor: Actor, input: Data, options: WriteOptions) {
    return this.write(actor, "share_shortcut", input, options, (tx) => {
      const offer = this.shortcuts.offer(actor, input);
      if (!this.shortcuts.mayPlace(actor, this.shortcuts.concerned(offer))) tx.asks.push({ why: this.opName("share_shortcut") });
      return this.placeShortcut(tx, offer);
    });
  }

  private placeShortcut(tx: Tx, offer: Offer): Data {
    for (const subject of this.shortcuts.subjects(this.shortcuts.concerned(offer))) tx.subjects.add(subject);
    tx.notes.push({ shortcut: offer });
    return this.shortcuts.place(tx.actor, offer);
  }

  /** What someone who decides about a shared one can try first: the card they were asked about. */
  offered(person: Actor, ask: string): Offer {
    const row = this.readAsk(ask);
    if (row?.op !== "share_shortcut" || row.state !== "waiting" || !this.mayDecide(person, row)) return failTo("noAsk", "not_found", "There is no such request");
    return row.preview[0]!.shortcut as Offer;
  }

  removeShortcut(actor: Actor, input: Data, options: WriteOptions) {
    return this.write(actor, "remove_shortcut", input, options, (tx) => {
      const { id, title, roles } = this.shortcuts.remove(actor, input);
      if (roles) tx.notes.push({ removedShortcut: id, title, for: roles });
      return { removed: id };
    });
  }

  /** Invites a person. Makes the secret of a link that registers one device and expires. */
  invite(actor: Actor, input: Data, options: WriteOptions) {
    const { requestId: _, ...rest } = options;
    return this.entrust(actor, "invite", input, rest, (tx) => this.keepInvites(tx, input));
  }

  /** One person, or several with one approval. Each gets a link of their own. */
  private keepInvites(tx: Tx, input: Data): Data {
    const people = input.people as Data[] | undefined;
    if (!people) return input.member === undefined ? fail("invalid", "invite needs member, or people") : this.keepInvite(tx, input);
    if (input.member !== undefined || input.name !== undefined || input.role !== undefined) return fail("invalid", "Send either member or people");
    if (!people.length || people.length > INVITE_MAX) return fail("invalid", `people takes 1 to ${INVITE_MAX}`);
    if (people.some((p) => typeof p?.member !== "string") || new Set(people.map((p) => p.member)).size < people.length) return fail("invalid", "Each of people needs a member of its own");
    return { people: people.map((p) => this.keepInvite(tx, p)) };
  }

  private keepInvite(tx: Tx, input: Data): Data {
    const id = String(input.member);
    const about = () => this.unnamed(id);
    const there = this.db.all("SELECT 1 FROM members WHERE id = ?", id).length > 0;
    if (there && (input.name !== undefined || input.role !== undefined)) return fail("refused", `"${id}" is already a member`, "For another person choose another id. To invite this one again, send only member. To change them, use save_member.");
    if (!there && input.role === undefined) return fail("refused", `There is no member "${id}"`, "For someone new, send name and role too.");
    if (!there) this.putMember({ id, name: input.name, role: input.role, kind: "person" });
    const member = this.member(id);
    if (member?.kind !== "person") return fail("refused", "Only a person who has not been stopped can be invited", "An AI or a program gets a key with issue_key.");
    const key = this.newKey(member.id, "invitation", "join", 3);
    tx.notes.push({ invited: key.id, member: member.id, name: member.name, role: this.blueprint.roles?.[member.role]?.label ?? member.role, ...(there ? {} : { added: true }) });
    return { ...key, member: member.id, name: member.name, invite: true, ...about() };
  }

  private putMember(input: Data) {
    const id = String(input.id);
    if (!MEMBER_ID.test(id) || ["public", "system"].includes(id)) fail("invalid", "A member id uses lowercase letters, digits, - and _, up to 40 characters");
    const old = this.db.all("SELECT * FROM members WHERE id = ?", id)[0];
    const role = String(input.role ?? old?.role ?? "");
    const kind = String(input.kind ?? old?.kind ?? "person");
    const disabled = input.disabled ?? Boolean(old?.disabled);
    if (!["person", "agent"].includes(kind)) fail("invalid", "kind is person, or agent for an AI or a program");
    if (!["owner", "banto"].includes(role) && !Object.hasOwn(this.blueprint.roles ?? {}, role))
      fail("invalid", `There is no role "${role}"`, `Roles you can use: ${["owner", "banto", ...Object.keys(this.blueprint.roles ?? {})].join(", ")}`);
    if (role === "owner" && kind === "agent") fail("invalid", "An AI cannot be owner", "The role of the AI that runs the workspace is banto.");
    const member = { id, name: String(input.name ?? old?.name ?? id).slice(0, 100), role, kind, disabled: disabled === true };
    this.db.all(
      `INSERT INTO members(id,name,role,kind,disabled,created_at) VALUES(?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET name=excluded.name, role=excluded.role, kind=excluded.kind, disabled=excluded.disabled`,
      id, member.name, role, kind, member.disabled ? 1 : 0, this.clock().toISOString(),
    );
    if (!this.db.all("SELECT 1 FROM members WHERE role = 'owner' AND disabled = 0").length)
      fail("refused", "This would leave the workspace without an owner");
    return member;
  }

  issueKey(actor: Actor, input: Data, options: WriteOptions) {
    const { requestId: _, ...rest } = options; // the key itself must not stay in requests
    return this.entrust(actor, "issue_key", input, rest, (tx) => this.keepKey(tx, input));
  }

  private keepKey(tx: Tx, input: Data): Data {
    const days = input.days === undefined ? null : Number(input.days);
    const key = this.newKey(String(input.member), (input.label as string) ?? null, "all", days);
    tx.notes.push({ issuedKey: key.id, member: input.member });
    return { ...key, message: "This key is shown only now." };
  }

  newKey(member: string, label: string | null, scope: "all" | "mcp" | "cli" | "join" | "dashboard", days: number | null) {
    if (!this.member(member)) return fail("not_found", `There is no member "${member}"`);
    const id = newId("key", this.clock().getTime());
    const secret = newSecret("bnt");
    const now = this.clock();
    this.db.all(
      "INSERT INTO keys(id,member,hash,label,scope,created_at,expires_at) VALUES(?,?,?,?,?,?,?)",
      id, member, sha256(secret), label, scope, now.toISOString(),
      days === null ? null : new Date(now.getTime() + days * 86_400_000).toISOString(),
    );
    return { id, key: secret };
  }

  revokeKey(actor: Actor, input: Data, options: WriteOptions) {
    return this.entrust(actor, "revoke_key", input, options, (tx) => this.dropKey(tx, input));
  }

  /** An AI gives back the key it got through a sign-in. Whoever holds the key may end it; other keys are left alone. */
  endKey(secret: string) {
    const row = this.db.all("UPDATE keys SET revoked_at = ? WHERE hash = ? AND scope IN ('mcp', 'cli', 'dashboard') AND revoked_at IS NULL RETURNING id", this.clock().toISOString(), sha256(secret))[0];
    if (row) this.db.all("DELETE FROM sessions WHERE connection = ?", String(row.id));
  }

  /** Keys and registered devices are both stopped here. */
  private dropKey(tx: Tx, input: Data): Data {
    const id = String(input.id);
    const row = this.db.all("UPDATE keys SET revoked_at = coalesce(revoked_at, ?) WHERE id = ? RETURNING member", this.clock().toISOString(), id)[0]
    const device = row ? undefined : this.db.all("DELETE FROM passkeys WHERE id = ? RETURNING member, created_at", id)[0];
    if (device) {
      this.db.all("DELETE FROM devices WHERE passkey = ?", id);
      // Nobody kept which device a dashboard was opened with either.
      this.db.all("UPDATE keys SET revoked_at = ? WHERE member = ? AND scope = 'dashboard' AND revoked_at IS NULL", this.clock().toISOString(), device.member!);
    }
    const member = (row ?? device)?.member;
    if (member === undefined) return fail("not_found", `There is no key "${id}"`);
    // Nobody kept which device opened a conversation, so all of this person start again with a device.
    this.db.all("DELETE FROM sessions WHERE connection = ?1 OR member = ?2", id, device ? member : null);
    tx.notes.push({ revokedKey: id, member });
    const left = device ? this.db.all("SELECT id, label FROM keys WHERE member = ? AND scope IN ('mcp', 'cli') AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?) AND created_at >= ? ORDER BY created_at DESC LIMIT 50", member, tx.now.toISOString(), device.created_at!) : [];
    return { revoked: id, ...(left.length ? { connections: left, message: "The AI connections in connections were made since this device was registered, and keep working. If the device was lost or taken, stop the ones that were on it with revoke_key." } : {}) };
  }

  /** Registered devices (passkeys). site is where it was registered; it does not work once the workspace has moved. */
  addPasskey(member: Actor, passkey: { id: string; publicKey: string; site: string; label: string }, invite: string) {
    if (member.kind !== "person") return fail("forbidden", "Only a person can register a device");
    return this.db.tx(() => {
      if (this.db.all("SELECT 1 FROM passkeys WHERE id = ?", passkey.id).length) failTo("joinedAlready", "refused", "This device is already registered");
      this.db.all("INSERT INTO passkeys(id,member,public_key,site,label,created_at) VALUES(?,?,?,?,?,?)",
        passkey.id, member.id, passkey.publicKey, passkey.site, passkey.label.slice(0, 80), this.clock().toISOString());
      // An invitation works once.
      this.db.all("UPDATE keys SET revoked_at = ? WHERE hash = ? AND scope = 'join'", this.clock().toISOString(), sha256(invite));
      // The first device ends every other link that was made to register it. They are still in conversations.
      if (this.db.all("SELECT 1 FROM passkeys WHERE member = ? LIMIT 2", member.id).length === 1) this.db.all("UPDATE keys SET revoked_at = ? WHERE member = ? AND scope = 'join' AND revoked_at IS NULL", this.clock().toISOString(), member.id);
      return { registered: member.name };
    });
  }

  passkey(id: string, site: string): { publicKey: string; actor: Actor } | null {
    const row = this.db.all("SELECT member, public_key FROM passkeys WHERE id = ? AND site = ?", id, site)[0];
    const actor = row ? this.member(String(row.member)) : null;
    return row && actor ? { publicKey: String(row.public_key), actor } : null;
  }

  // ---- Devices, keys and where it is ----

  passkeysOf(member: string, site: string): number {
    return Number(this.db.all("SELECT count(*) n FROM passkeys WHERE member = ? AND site = ?", member, site)[0]!.n);
  }

  /** The first owner, whom the AI of the workspace itself works for. */
  private head(): Actor {
    return this.member(String(this.db.all("SELECT id FROM members WHERE role = 'owner' AND disabled = 0 ORDER BY created_at LIMIT 1")[0]?.id)) ?? fail("refused", "This workspace is not open yet");
  }

  /** Whoever runs the server can let the owner back in, by setting a secret there. Each secret works once. */
  recovering(secret: string): Actor {
    if (this.db.all("SELECT 1 FROM meta WHERE key = 'recovered' AND value = ?", sha256(secret)).length) failTo("recovered", "unauthorized", "This recovery secret was already used");
    return this.head();
  }
  recovered(secret: string) {
    this.db.all("INSERT INTO meta(key,value) VALUES('recovered',?1) ON CONFLICT(key) DO UPDATE SET value = ?1", sha256(secret));
  }

  hasPasskeys(site: string) {
    return this.db.all("SELECT 1 FROM passkeys WHERE site = ? LIMIT 1", site).length > 0;
  }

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
    return String(this.db.all("SELECT value FROM meta WHERE key = 'base'")[0]?.value ?? "");
  }
  set base(url: string) {
    if (url === this.lastBase) return;
    this.lastBase = url;
    if (url !== this.base) this.db.all("INSERT INTO meta(key,value) VALUES('base',?1) ON CONFLICT(key) DO UPDATE SET value = ?1", url);
  }

  /** The key decides who it is. What a request says about itself does not count. */
  authenticate(secret: string): { actor: Actor; scope: string } {
    const row = this.db.all("SELECT id, member, scope, label FROM keys WHERE hash = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)", sha256(secret), this.clock().toISOString())[0];
    const actor = row ? this.member(String(row.member)) : null;
    if (!row || !actor) return failTo("badKey", "unauthorized", "This key does not work", "Check that it is right and has not expired.");
    return { actor: { ...actor, connection: String(row.id), ...(row.label ? { app: appName(String(row.label).replace(/ ?[(（]MCP[)）]$/, "")) } : {}) }, scope: String(row.scope) };
  }

  /** Makes the keys of the owner and banto, once. */
  open(owner = "Owner"): { owner: string; banto: string; invite: string } {
    return this.db.tx(() => {
      if (this.db.all("SELECT 1 FROM members LIMIT 1").length) fail("refused", "This workspace is already open");
      this.putMember({ id: "owner", name: owner, role: "owner", kind: "person" });
      this.putMember({ id: "banto", name: "Banto", role: "banto", kind: "agent" });
      return { owner: this.newKey("owner", "first key", "all", null).key, banto: this.newKey("banto", "first key", "all", null).key, invite: this.newKey("owner", "first invitation", "join", 3).key };
    });
  }

  get isOpen() {
    return this.db.all("SELECT 1 FROM members LIMIT 1").length > 0;
  }

  // ---- Files ----

  canUpload(actor: Actor) {
    return this.uploadMax(actor) !== 0;
  }

  /** The largest file this actor may send. 0 is none, null has no limit. */
  uploadMax(actor: Actor): number | null {
    if (this.runsWorkspace(actor)) return null;
    const may = this.role(actor)?.upload;
    if (!may) return 0;
    return may === true ? (actor.kind === "public" ? PUBLIC_FILE : null) : fileSize(may);
  }

  private mayNotUpload = (): never => fail("forbidden", "You may not upload files", "The role needs upload: true in the blueprint, or the largest file, such as \"50mb\".");

  assertUpload(actor: Actor, size: number) {
    const max = this.uploadMax(actor);
    if (max === 0) this.mayNotUpload();
    if (max !== null && size > max) fail("too_large", voiceOf(actor).t("fileTooLarge", { size: showSize(max) }), undefined, undefined, { entry: "fileTooLarge", values: { size: showSize(max) } });
    if (actor.kind === "public") {
      const waiting = this.db.all("SELECT (SELECT coalesce(sum(size), 0) FROM files WHERE by = 'public' AND used IS NULL AND gone = 0) + (SELECT coalesce(sum(size), 0) FROM uploads WHERE by = 'public') n")[0]!.n;
      if (Number(waiting) + size > PUBLIC_UNUSED) fail("too_many", voice(actor.lang).t("filesFull"), "Uploads by visitors that no record uses are cleared after 7 days.", undefined, { entry: "filesFull" });
    }
    this.countWrite(actor);
  }

  addFile(actor: Actor, file: { id: string; name: string; type: string; size: number }, store = OWN) {
    this.db.all("INSERT INTO files(id,name,type,size,by,at,store) VALUES(?,?,?,?,?,?,?)", file.id, file.name, file.type, file.size, sender(actor), this.clock().toISOString(), store);
    this.weigh(file.id, this.clock().toISOString());
    return { file: { id: file.id, name: file.name, type: file.type, size: file.size } };
  }

  /** An upload in parts that has not ended, by its id or by what is being sent. */
  upload(actor: Actor, which: string | { file: { name: string; type: string; size: number }; mark: string }) {
    const by = sender(actor);
    // Visitors all look the same, so they can only go on with an id.
    if (typeof which !== "string" && (!which.mark || by === "public")) return null;
    return this.uploadOf(typeof which === "string"
      ? this.db.all("SELECT * FROM uploads WHERE id = ? AND by = ? AND kind != 'move'", which, by)[0]
      : this.db.all("SELECT * FROM uploads WHERE by = ? AND name = ? AND type = ? AND size = ? AND mark = ? AND kind = 'new'", by, which.file.name, which.file.type, which.file.size, which.mark)[0]);
  }

  /** A file on its way from one store to another. */
  moving = (id: string) => this.uploadOf(this.db.all("SELECT * FROM uploads WHERE id = ? AND kind = 'move'", id)[0]);

  private uploadOf(r: SqlRow | undefined) {
    if (!r) return null;
    const parts = new Map(this.db.all("SELECT n, tag FROM upload_parts WHERE upload = ?", r.id!).map((p) => [Number(p.n), String(p.tag)]));
    return { id: String(r.id), size: Number(r.size), partSize: Number(r.part_size), token: String(r.token), store: String(r.store), parts };
  }

  beginUpload(actor: Actor | null, u: { id: string; name: string; type: string; size: number; partSize: number; token: string; store: string; kind: "new" | "restore" | "move"; mark: string }) {
    this.db.all("INSERT OR REPLACE INTO uploads(id,name,type,size,by,at,part_size,token,store,kind,mark) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
      u.id, u.name, u.type, u.size, actor ? sender(actor) : "", this.clock().toISOString(), u.partSize, u.token, u.store, u.kind, u.mark);
    this.db.all("DELETE FROM upload_parts WHERE upload = ?", u.id);
  }

  addPart(id: string, n: number, tag: string) {
    this.db.all("INSERT OR REPLACE INTO upload_parts(upload,n,tag) SELECT id, ?, ? FROM uploads WHERE id = ?", n, tag, id);
  }

  endUpload(id: string) {
    this.db.all("DELETE FROM uploads WHERE id = ?", id);
    this.db.all("DELETE FROM upload_parts WHERE upload = ?", id);
  }

  finishUpload(actor: Actor, id: string): Data {
    return this.db.tx(() => {
      const row = this.db.all("SELECT * FROM uploads WHERE id = ?", id)[0];
      // Two answers to the same last request: the first one did the work.
      if (!row) return { file: this.fileInfo(id) };
      this.endUpload(id);
      if (row.kind === "restore") {
        this.placed(id, String(row.store));
        return { file: this.fileInfo(id), stored: true };
      }
      return this.addFile(actor, { id, name: String(row.name), type: String(row.type), size: Number(row.size) }, String(row.store));
    });
  }

  owns(actor: Actor, id: string) {
    return this.db.all("SELECT 1 FROM files WHERE id = ? AND by = ? AND gone = 0", id, sender(actor)).length > 0;
  }

  /** A link with which someone sends files from any browser, for a day. What arrives belongs to the one who made the link. */
  uploadLink(actor: Actor) {
    if (!this.canUpload(actor)) this.mayNotUpload();
    const until = this.clock().getTime() + 86_400_000;
    return {
      path: `/upload#up_${actor.id}.${until}.${this.uploadSign(actor.id, until)}`, hours: 24,
      message: "Give this link to the person. They choose files there. When they say it is done, call files to get the ids.",
    };
  }

  private uploadSign = (member: string, until: number) => createHmac("sha256", this.hookSecret).update(`upload:${member}:${until}`).digest("base64url");

  uploader(link: string): Actor {
    const [, id = "", until = "", sign = ""] = /^up_([\w-]+)\.(\d+)\.([\w-]+)$/.exec(link) ?? [];
    const [right, given] = [Buffer.from(this.uploadSign(id, Number(until))), Buffer.from(sign)];
    const actor = Number(until) > this.clock().getTime() && right.length === given.length && timingSafeEqual(right, given) ? this.member(id) : null;
    return actor ?? failTo("linkEnded", "unauthorized", "This link no longer works");
  }

  /** What is stored: everything for those who run the workspace, their own uploads for others. */
  files(actor: Actor, input: Data): Data {
    const all = this.runsWorkspace(actor);
    if (!all && !this.canUpload(actor)) this.mayNotUpload();
    const limit = Math.min(Number(input.limit ?? 20), PAGE_MAX);
    const mine = all ? "" : " AND by = ?1";
    const who = all ? [] : [sender(actor)];
    const free = "NOT EXISTS(SELECT 1 FROM links WHERE file = files.id)";
    const rows = this.db.all(
      `SELECT * FROM files WHERE gone = 0${mine}${input.unused ? ` AND ${free}` : ""}${input.before ? ` AND id < ?${who.length + 1}` : ""} ORDER BY ${input.largest ? "size DESC, id DESC" : "id DESC"} LIMIT ${limit + 1}`,
      ...who, ...(input.before ? [String(input.before)] : []));
    const total = this.db.all(`SELECT count(*) n, coalesce(sum(size), 0) bytes, coalesce(sum(CASE WHEN ${free} THEN size END), 0) unused FROM files WHERE gone = 0${mine}`, ...who)[0]!;
    const left = all && this.stores.length ? this.db.all(`SELECT count(*) n, coalesce(sum(size), 0) bytes FROM files WHERE gone = 0 AND ${this.elsewhere}`)[0]! : null;
    return {
      files: rows.slice(0, limit).map((r) => ({
        id: r.id, name: r.name, type: r.type, size: r.size, at: r.at, by: r.by, ...(r.due_at ? { deletedAfter: r.due_at } : {}),
        usedIn: this.db.all("SELECT collection, record, field FROM links WHERE file = ? LIMIT 5", r.id!).filter((l) => all || (l.collection && this.visible(actor, String(l.collection), String(l.record)))).map((l) => (l.collection ? { collection: l.collection, id: l.record, field: String(l.field).replace("~", "") } : l.record === "blueprint" ? { blueprint: true } : { prepared: l.record })),
      })),
      ...(rows.length > limit && !input.largest ? { next: rows[limit - 1]!.id } : {}),
      total: { count: total.n, bytes: total.bytes, unusedBytes: total.unused },
      ...(left && Number(left.n) ? { moving: { count: left.n, bytes: left.bytes, } } : {}),
      ...(all && this.filesError ? { problem: this.filesError } : {}),
    };
  }

  /** A file is visible to whoever can read the field that uses it, and to the one who uploaded it. */
  canOpen(actor: Actor, id: string): boolean {
    if (this.runsWorkspace(actor)) return true;
    const own = this.db.all("SELECT by, at FROM files WHERE id = ?", id)[0];
    if (this.shown(id)) return true;
    const links = this.db.all("SELECT collection, record, field FROM links WHERE file = ?", id);
    if (own?.by === actor.id && (actor.kind !== "public" || !links.length)) return true;
    return links.some((l) => {
      const collection = String(l.collection);
      if (!collection && String(l.record).startsWith("prep_")) {
        if (l.field !== "changes") return false;
        const row = this.db.all("SELECT * FROM prepared WHERE id = ?", l.record!)[0];
        return !!row && this.sharesPrepared(actor, this.readPrepared(row));
      }
      return this.blueprint.collections[collection] !== undefined &&
        this.readable(actor, collection).has(String(l.field)) && this.visible(actor, collection, String(l.record)) !== null;
    });
  }

  /** Files a plugin shows to everyone, such as pictures on a page of the site. */
  private shown(id: string) {
    return active(this.plugins, this.blueprint).some(({ plugin, config }) => plugin.shows?.(config, id));
  }

  private notesOn(bp: Blueprint) {
    const unset = Object.entries(bp.inbox ?? {}).filter(([, i]) => this.hasSecret?.(i.secret.slice(1)) === false)
      .map(([name, i]) => `The inbox ${name} refuses everything until the environment variable ${i.secret.slice(1)} is set on the server. The sender's address for it is ${this.base}/inbox/${name}`);
    const told = [...new Set(Object.values(bp.actions ?? {}).flatMap((a) => a.steps.flatMap((s) => (s.tell && !isExpression(s.tell) ? [s.tell] : []))))];
    const silent = told.flatMap((to) => {
      const people = this.peopleOf(roleOrMember(bp, to));
      return !people.length ? [`tell names "${to}", but no person has this id or role`] : people.filter((p) => !p.phone).slice(0, 20).map((p) => this.phones.noPhone(p.id));
    });
    const lost = Object.entries({ ...bp.collections, ...bp.actions }).flatMap(([name, { approver }]) =>
      approver && !isExpression(approver) && !this.peopleOf(roleOrMember(bp, approver)).length ? [`The approver of ${name} is "${approver}", but no person has this id or role, so only the owner can approve`] : []);
    return [...askNotes(bp), ...unset, ...lost, ...silentTells(bp), ...new Set(silent), ...active(this.plugins, bp).flatMap(({ plugin, config }) => plugin.notes?.(config, bp) ?? [])];
  }

  private fileInfo(id: string) {
    const r = this.db.all("SELECT * FROM files WHERE id = ?", id)[0];
    if (r?.gone) return fail("not_found", `The file "${id}" was deleted${r.gone_at ? ` on ${String(r.gone_at).slice(0, 10)}` : ""}`);
    return r ? { id, name: String(r.name), type: String(r.type), size: Number(r.size), store: String(r.store ?? OWN) } : fail("not_found", `There is no file "${id}"`);
  }

  file(actor: Actor, id: string) {
    if (!this.db.all("SELECT 1 FROM files WHERE id = ?", id).length || !this.canOpen(actor, id)) return fail("not_found", `There is no file "${id}"`);
    return this.fileInfo(id);
  }

  /** The file a field holds now. The address stays when the file is replaced, and undo brings the old one back. */
  fileAt(actor: Actor, collection: string, record: string, field: string) {
    const def = Object.hasOwn(this.blueprint.collections, collection) ? this.blueprint.collections[collection]!.fields[field] : undefined;
    const row = def?.type === "file" && this.readable(actor, collection).has(field) ? this.visible(actor, collection, record) : null;
    const id = [row?.[field] ?? []].flat()[0];
    return id ? this.fileInfo(String(id)) : fail("not_found", "There is no file here");
  }

  /** A link for a person. A browser without a key can open this one file. Long enough to watch a film, short enough to forget. */
  fileLink(actor: Actor, id: string) {
    const { name, type } = this.file(actor, id);
    const minutes = /^(audio|video)\//.test(type) ? 240 : 15;
    const until = this.clock().getTime() + minutes * 60_000;
    return { name, type, path: `/files/${id}?until=${until}&sign=${this.fileSign(id, until)}`, minutes };
  }

  private fileSign = (id: string, until: number) => createHmac("sha256", this.hookSecret).update(`file:${id}:${until}`).digest("base64url");

  linkedFile(id: string, until: number, sign: string) {
    const right = Buffer.from(this.fileSign(id, until));
    const given = Buffer.from(sign);
    if (!(until > this.clock().getTime()) || right.length !== given.length || !timingSafeEqual(right, given))
      return fail("not_found", "This link no longer works");
    return this.file(SYSTEM_ACTOR, id);
  }

  /** Clears what nothing has used for its whole time. A request still waiting for an answer keeps its files a little longer. */
  private sweepFiles(now: Date) {
    for (const { id } of this.db.all("SELECT id FROM files WHERE gone = 0 AND due_at <= ? LIMIT 50", now.toISOString()))
      if (this.db.all("SELECT 1 FROM asks WHERE state = 'waiting' AND (instr(input, ?1) OR instr(basis, ?1)) LIMIT 1", id!).length)
        this.db.all("UPDATE files SET due_at = ? WHERE id = ?", new Date(now.getTime() + 86_400_000).toISOString(), id!);
      else this.db.all("UPDATE files SET gone = 1 WHERE id = ?", id!);
  }

  // Where contents are. The one in use comes first. Set by whoever runs the workspace, never by the blueprint.
  stores: string[] = [];
  /** What is wrong with the settings of the file store. */
  storeProblem: string | null = null;
  /** A store that has a check, and has not passed it yet. Until then files stay where they were going. */
  unproven: string | null = null;

  /** Says where files go. The workspace itself never talks to a store. */
  useStores({ blobs, others = [], problem }: { blobs: Blobs | null; others?: Blobs[]; problem?: string }) {
    this.places = [blobs, ...others].filter((b) => b !== null);
    this.stores = [blobs, ...others].filter((b) => b !== null).map((b) => b.name);
    this.storeProblem = problem ?? null;
    this.unproven = blobs?.check && this.db.all("SELECT value FROM meta WHERE key = 'files_store'")[0]?.value !== blobs.name ? blobs.name : null;
  }
  /** Where the contents of files are, for work that reads them. */
  places: Blobs[] = [];
  async content({ id, store }: { id: string; store: string }): Promise<Content> {
    const body = await this.places.find((p) => p.name === store)?.get(id);
    return body ?? fail("not_found", "The content of the file is missing");
  }
  proven(name: string) {
    this.db.all("INSERT OR REPLACE INTO meta(key,value) VALUES('files_store',?)", name);
    this.unproven = null;
  }


  private get elsewhere() {
    return `coalesce(store, '${OWN}') IN (${this.stores.slice(1).map((n) => `'${n.replace(/'/g, "''")}'`).join(",") || "NULL"})`;
  }
  private get reachable() {
    return `coalesce(store, '${OWN}') IN ('',${this.stores.map((n) => `'${n.replace(/'/g, "''")}'`).join(",") || `'${OWN}'`})`;
  }

  goneFiles() {
    return this.db.all(`SELECT id, coalesce(store, '${OWN}') store FROM files WHERE gone = 1 AND ${this.reachable} LIMIT 100`).map((r) => ({ id: String(r.id), store: String(r.store) }));
  }

  forgetFile(id: string) {
    this.db.all("UPDATE files SET gone = 2, due_at = NULL, gone_at = ? WHERE id = ? AND gone = 1", this.clock().toISOString(), id);
  }

  /** Stores drop unfinished uploads after 7 days, so forget them a little earlier. */
  staleUploads() {
    return this.db.all("SELECT id, store, token FROM uploads WHERE at < ? AND kind != 'move' LIMIT 100", new Date(this.clock().getTime() - UPLOAD_MS).toISOString())
      .map((r) => ({ id: String(r.id), store: String(r.store), token: String(r.token) }));
  }

  misplaced() {
    if (this.stores.length < 2) return null;
    const r = this.db.all(`SELECT *, coalesce(store, '${OWN}') place FROM files WHERE gone = 0 AND ${this.elsewhere} LIMIT 1`)[0];
    return r ? { id: String(r.id), name: String(r.name), type: String(r.type), size: Number(r.size), store: String(r.place) } : null;
  }

  /** Records where the content is now. false when the file is gone. */
  placed(id: string, store: string) {
    return this.db.all("UPDATE files SET store = ? WHERE id = ? AND gone = 0 RETURNING id", store, id).length > 0;
  }

  // After a store fails, wait ten minutes instead of trying every few seconds.
  private get filesMeta() {
    const row = this.db.all("SELECT value FROM meta WHERE key = 'files_rest'")[0];
    return row ? (JSON.parse(String(row.value)) as { until: number; problem: string }) : null;
  }
  get filesError() {
    return this.storeProblem ?? this.filesMeta?.problem ?? null;
  }
  filesRest() {
    return (this.filesMeta?.until ?? 0) > this.clock().getTime();
  }
  restFiles(problem: string | null) {
    if (problem === null) this.db.all("DELETE FROM meta WHERE key = 'files_rest'");
    else this.db.all("INSERT OR REPLACE INTO meta(key,value) VALUES('files_rest',?)", JSON.stringify({ until: this.clock().getTime() + 600_000, problem }));
  }

  // ---- Messages and jobs ----

  /** Messages are queued in the same transaction as the change. There is never one without the other. */
  private enqueue(tx: Pick<Tx, "events" | "now" | "actor" | "id">, ask?: Data) {
    const hooks = Object.entries(this.blueprint.hooks ?? {});
    if (!hooks.length) return;
    for (const { event, collection, record } of tx.events)
      for (const [name, hook] of hooks) {
        if (![hook.on].flat().includes(event)) continue;
        const target = collection && record ? { collection, id: record } : undefined;
        const make = (params: Params) =>
          scope({
            blueprint: this.blueprint, params, now: tx.now, vars: { actor: actorVar(tx.actor), ...(ask ? { ask: { ...ASK, value: ask } as Var } : {}) },
            ...(target ? { row: { collection: target.collection, alias: "r" } } : {}),
          });
        if (hook.when && !this.holds(hook.when, make, target)) continue;
        const fill = (value: unknown): unknown => {
          if (isExpression(value)) return this.evaluate([value.slice(1)], make, target)[0];
          if (Array.isArray(value)) return value.map(fill);
          if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v)]));
          return value;
        };
        const at = tx.now.toISOString();
        const body = hook.body === undefined
          ? { event, at, by: tx.actor.id, ...(target ? { collection, id: record } : {}), ...(ask ? { ask } : {}) }
          : fill(hook.body);
        this.db.all(
          "INSERT INTO outbox(id,at,hook,url,body,next_at,state,record) VALUES(?,?,?,?,?,?,'waiting',?)",
          newId("msg", tx.now.getTime()), at, name, hook.url, JSON.stringify(body), at, record ?? null,
        );
      }
  }

  /** What the receiver of one hook checks signatures with. Knowing it says nothing about the others, or about what the workspace signs for itself. */
  secretOf(hook: string): string {
    return `whs_${createHmac("sha256", this.hookSecret).update(`hook:${hook}`).digest("base64url")}`;
  }

  /** Signs everything of this workspace: links, confirmations, uploads. Never leaves it. */
  get hookSecret(): string {
    const known = this.db.all("SELECT value FROM meta WHERE key = 'hook_secret'")[0];
    if (known) return String(known.value);
    const secret = newSecret("whs");
    this.db.all("INSERT INTO meta(key,value) VALUES('hook_secret',?)", secret);
    return secret;
  }

  dueMessages() {
    // The next attempt is set when a message is taken, so delivery goes on after 2 minutes even if we stop halfway.
    const now = this.clock();
    const due = this.db.tx(() =>
      this.db.all(
        `UPDATE outbox SET attempts = attempts + 1, next_at = ? WHERE id IN
          (SELECT id FROM outbox WHERE state = 'waiting' AND next_at <= ? ORDER BY next_at LIMIT ${MESSAGE_BATCH}) RETURNING id, hook, url, body, attempts`,
        new Date(now.getTime() + 120_000).toISOString(), now.toISOString(),
      ),
    );
    // More may be due already, and a notice to a person could stand behind a long import.
    if (due.length === MESSAGE_BATCH) this.busy = true;
    return due.map((r) => ({ id: String(r.id), hook: String(r.hook), url: String(r.url), body: String(r.body), attempts: Number(r.attempts) }));
  }

  settleMessage(id: string, attempts: number, error: string | null) {
    const wait = Math.min(30_000 * 4 ** (attempts - 1), 6 * 3_600_000);
    // Once it has arrived, nobody needs its words here. It could name anyone.
    if (error === null) this.db.all("UPDATE outbox SET state = 'sent', error = NULL, body = CASE WHEN hook = '' THEN body ELSE '' END WHERE id = ?", id);
    else if (attempts >= 8) this.db.all("UPDATE outbox SET state = 'failed', error = ? WHERE id = ?", error, id);
    else this.db.all("UPDATE outbox SET next_at = ?, error = ? WHERE id = ?", new Date(this.clock().getTime() + wait).toISOString(), error, id);
  }

  messages(actor: Actor) {
    if (!this.runsWorkspace(actor)) fail("forbidden", "You may not see the messages");
    const { jobs = {}, inbox = {} } = this.blueprint;
    const bare = (row: Data) => Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null));
    return {
      messages: this.named(this.db.all("SELECT id, at, hook, record, state, attempts, next_at AS nextAt, error FROM outbox WHERE hook != '' ORDER BY id DESC LIMIT 100")),
      notices: this.db.all("SELECT id, at, member, title, text, state FROM notices WHERE title IS NOT NULL ORDER BY at DESC LIMIT 50"),
      phones: { turnOn: `${this.base}/notify`, on: this.db.all("SELECT member, label, at FROM devices ORDER BY at LIMIT 100") },
      ...(Object.keys(jobs).length ? { jobs: this.db.all("SELECT name, coalesce(own_at, next_at) AS nextAt, last_at AS lastAt, error FROM jobs ORDER BY name").map(bare) } : {}),
      ...(Object.keys(inbox).length ? {
        inbox: Object.entries(inbox).map(([name, { secret }]) => ({ name, url: `${this.base}/inbox/${name}`, ...(this.turnedAway.has(name) ? { lastRefused: this.turnedAway.get(name) } : {}), ...(this.hasSecret?.(secret.slice(1)) === false ? { missing: `The environment variable ${secret.slice(1)} is not set, so everything is refused` } : {}) })),
        received: this.db.all("SELECT id, name, at, state, attempts, next_at AS nextAt, error FROM inbox ORDER BY at DESC LIMIT 50").map(bare),
      } : {}),
    };
  }

  /** Messages with what the record they are about is called. */
  private named(rows: Data[]): Data[] {
    const open = new Set(rows.map((r) => r.record as string).filter(Boolean));
    const found: { collection: string; id: string; data: Data }[] = [];
    // The hook says only the id. One look by id into each collection, until all are found.
    for (const collection of Object.keys(this.blueprint.collections)) {
      if (!open.size) break;
      for (const row of this.rowsFor(null, collection, [...open])) if (open.delete(row.id)) found.push({ collection, ...row });
    }
    const titles = this.titlesOf(null, found);
    const known = new Map(found.map((r, i) => [r.id as unknown, { collection: r.collection, ...(titles[i] ? { title: titles[i] } : {}) }]));
    return rows.map(({ record, ...row }) => ({ ...row, ...(record ? { ...known.get(record), record } : {}) }));
  }

  /** The last notice each inbox refused, so that a wrong secret can be told from silence. Only in memory: anyone can send, and nothing of theirs is stored. */
  readonly turnedAway = new Map<string, { at: string; because: string }>();

  /** Says whether an environment variable is set. Its value is for the one who sends or checks. */
  hasSecret: ((name: string) => boolean) | null = null;

  /** Tries again at once what failed for good or waits for its next try. */
  retry(actor: Actor, id: string): Data {
    if (!this.runsWorkspace(actor)) fail("forbidden", "You may not see the messages");
    const now = this.clock().toISOString();
    if (this.db.all("UPDATE outbox SET state = 'waiting', attempts = 0, next_at = ? WHERE id = ? AND state != 'sent' RETURNING id", now, id).length) return { id, message: "It goes out again now." };
    const told = this.db.all("SELECT member FROM notices WHERE id = ? AND title IS NOT NULL AND state != 'sent'", id)[0];
    if (told) {
      const state = this.db.tx(() => {
        this.db.all("DELETE FROM outbox WHERE state != 'sent' AND body = ?", JSON.stringify({ notice: id }));
        return this.phones.dispatch(id, String(told.member));
      });
      return { id, state, message: state === "nobody" ? this.phones.noPhone(String(told.member)) : "It goes out again now." };
    }
    const notice = this.db.all("UPDATE inbox SET state = 'waiting', attempts = 0, next_at = ? WHERE id = ? AND body IS NOT NULL RETURNING id", now, id)[0];
    const job = notice ? undefined : this.blueprint.jobs?.[id];
    if (job && this.db.all("SELECT 1 FROM jobs WHERE name = ? AND due IS NOT NULL", id).length) {
      this.wait(id, job, this.clock());
      this.wake?.();
      return { id, message: "It runs again within seconds. messages shows how it went." };
    }
    if (!notice) return fail("not_found", `Nothing that failed has the id "${id}"`, "messages lists what did.");
    return { id, ...this.take(id) };
  }

  // ---- What other services send ----

  /**
   * Takes in a notice that was proven to be genuine. It is kept before its action runs, so whatever goes wrong with the action, nothing is lost,
   * and the sender need not send it again. The same notice twice runs once.
   */
  receive(name: string, sent: Data, mark: Mark): Data {
    const inbox = this.blueprint.inbox?.[name] ?? fail("not_found", "There is nothing here");
    const way = wayOf(inbox);
    const list = way.each ? way.each.split(".").reduce<unknown>((v, key) => (v as Data | undefined)?.[key], sent) : [sent];
    if (!Array.isArray(list)) return fail("invalid", `There is no list ${way.each} in what was sent`);
    if (list.length > PAGE_MAX) return fail("too_large", `One notice can hold up to ${PAGE_MAX}`);
    const now = this.clock();
    const count: Record<string, number> = {};
    const found = mark.id ?? sha256(canonical(sent));
    if (mark.proof) {
      const proof = `${name}:${mark.proof}`;
      this.db.all("INSERT OR IGNORE INTO proofs(id,notice,at) VALUES(?,?,?)", proof, found, now.toISOString());
      // Another Banto that did send the same twice in one second sends it again, and signs the new time. Whoever only has a copy cannot.
      if (this.db.all("SELECT notice FROM proofs WHERE id = ?", proof)[0]!.notice !== found)
        return fail("conflict", "Exactly this was already sent under another id", "If it is new, sign and send it again.");
    }
    list.forEach((item: unknown, i) => {
      const make = this.sees(item, sent, now);
      const [fits, own] = this.evaluate([inbox.if ?? "true", way.once ?? "null"], make);
      let state = "ignored";
      if (fits === 1) {
        const key = own === null || own === undefined || own === "" ? `${found}${way.each ? `:${i}` : ""}` : String(own);
        const id = `${name}:${key.length > 100 ? sha256(key) : key}`;
        // Set for later in case we stop halfway.
        const fresh = this.db.all("INSERT OR IGNORE INTO inbox(id,name,at,body,state,next_at) VALUES(?,?,?,?,'waiting',?) RETURNING id", id, name, now.toISOString(), JSON.stringify(way.each ? [item, sent] : [item]), new Date(now.getTime() + RETRY_MS[0]!).toISOString());
        state = fresh.length ? String(this.take(id).state) : "again";
      }
      count[state] = (count[state] ?? 0) + 1;
    });
    return { received: list.length, ...count };
  }

  /** What was sent, by its own names, and as sent. when it is one of several. */
  private sees = (item: unknown, sent: unknown, now: Date) => (params: Params) => {
    const one = sentVar(item, params);
    return scope({ blueprint: this.blueprint, params, now, sent: one, vars: { sent: item === sent ? one : sentVar(sent, params) } });
  };

  /** Runs the action for one notice. If it is refused, it tries again by itself for some hours, because what it is about may only come later. */
  private take(id: string): Data {
    const row = this.db.all("SELECT * FROM inbox WHERE id = ?", id)[0]!;
    const inbox = this.blueprint.inbox?.[String(row.name)];
    const now = this.clock();
    try {
      if (!inbox) return fail("not_found", `The blueprint no longer has the inbox ${String(row.name)}`);
      const [item, sent = item] = JSON.parse(String(row.body)) as unknown[];
      const { id: record, input } = this.handed(inbox, this.sees(item, sent, now));
      const result = this.run(SYSTEM_ACTOR, { action: inbox.run, ...(record ? { id: record } : {}), input }, { reason: `Inbox ${String(row.name)}`, requestId: `inbox:${id}` });
      // What was in it is in the records now. Only the mark stays, to know a copy by.
      this.db.all("UPDATE inbox SET state = ?, body = NULL, error = NULL, next_at = NULL WHERE id = ?", result.asked ? "asked" : "done", id);
      this.settled(`inbox_${id}`);
      return { state: result.asked ? "asked" : "done" };
    } catch (e) {
      if (!(e instanceof BantoError)) throw e;
      const attempts = Number(row.attempts) + 1;
      const wait = RETRY_MS[attempts - 1];
      const state = wait ? "waiting" : "failed";
      this.db.all("UPDATE inbox SET state = ?, error = ?, attempts = ?, next_at = ? WHERE id = ?", state, e.message, attempts, wait ? new Date(now.getTime() + wait).toISOString() : null, id);
      if (!wait) this.tell(`inbox_${id}`, `What came to the inbox ${String(row.name)} at ${String(row.at)} could not be dealt with: ${e.message} Its id is ${id}. Once the cause is gone, retry runs it again.`);
      return { state, error: e.message };
    }
  }

  /** Leaves word for the next one who works here. One matter is one note, however often it comes up. */
  private tell(about: string, text: string) {
    const now = this.clock().toISOString();
    this.db.all("INSERT INTO notes(id,at,actor,role,text) VALUES(?1,?2,'system','system',?3) ON CONFLICT(id) DO UPDATE SET at = ?2, text = ?3, done_at = NULL", `note_${about}`, now, text.slice(0, NOTE_MAX));
  }

  private settled(about: string) {
    this.db.all("UPDATE notes SET done_at = ? WHERE id = ? AND done_at IS NULL", this.clock().toISOString(), `note_${about}`);
  }

  // ---- Jobs ----

  /** Gives each job its next time. A job whose schedule is the same keeps the one it has. */
  private planJobs(bp: Blueprint, now: Date) {
    this.onTime = 0;
    const zone = bp.timezone ?? "UTC";
    for (const [name, job] of Object.entries(bp.jobs ?? {})) {
      const schedule = canonical([job.every ?? null, job.at ?? null, job.days ?? null, job.every ? null : zone, ...(job.input ? ["input"] : [])]);
      const known = this.db.all("SELECT schedule FROM jobs WHERE name = ?", name)[0];
      if (known && (known.schedule === schedule || known.schedule === null)) this.db.all("UPDATE jobs SET schedule = ? WHERE name = ?", schedule, name);
      else {
        this.db.all("INSERT OR REPLACE INTO jobs(name,next_at,schedule) VALUES(?,'',?)", name, schedule);
        this.wait(name, job, nextRun(job, now, zone));
      }
    }
  }

  /**
   * Sets when a job goes on. Versions before 0.7 know only every, run and where, and going back to one is possible. A job with more than that
   * keeps its time in own_at, so that such a version leaves it alone instead of running it over and over.
   */
  private wait(name: string, job: Job, until: Date) {
    const [at, own] = [until.toISOString(), !!(job.at || job.input)];
    this.db.all("UPDATE jobs SET next_at = ?, own_at = ? WHERE name = ?", own ? "9999" : at, own ? at : null, name);
  }

  /** One round of a job: up to 200 records. Where it stopped is kept, so the next round goes on from there. */
  private work(name: string, job: Job, row: SqlRow, now: Date): number {
    const zone = this.zone;
    let due = new Date(String(row.due ?? row.own_at ?? row.next_at));
    // tries is how often this time was tried before. The rest adds up over the rounds of one try.
    const tally = row.tally ? (JSON.parse(String(row.tally)) as Tally) : { tries: 0, done: 0, failed: 0, broken: false };
    const late = job.missed && !["once", "each"].includes(job.missed) ? duration(job.missed)! : Infinity;
    if (!row.due && job.missed === "each") {
      const { last, before } = passed(job, due, now, zone);
      // Said when it begins to catch up. What it ran since then came after this time was due.
      if (before && noticed(job) && !(row.last_at && String(row.last_at) > due.toISOString()))
        this.tell(`missed_${name}`, `The job ${name} should have run ${before + 1} times from ${localTime(due, zone)} to ${localTime(last, zone)}, while Banto was not running. It runs now, once for each, so what it makes is dated later than it should be.`);
    } else if (!row.due) {
      const { last, before } = passed(job, due, now, zone);
      const runs = now.getTime() - last.getTime() <= late;
      if ((before || !runs) && noticed(job))
        this.tell(`missed_${name}`, [
          `The job ${name} should have run ${before ? `${before + 1} times from ${localTime(due, zone)} to` : "at"} ${localTime(last, zone)}, while Banto was not running.`,
          runs ? `It ran once, for ${localTime(last, zone)}.` : `It did not run, because missed allows no more than ${job.missed}.`,
          late === Infinity ? 'If each time counts, such as a monthly fee, do what is missing by hand and set missed to "each".' : `If what was left out is still needed, run ${job.run} by hand. If this comes often, choose a time when Banto runs, or a longer missed.`,
        ].join(" "));
      if (!runs) {
        this.wait(name, job, nextRun(job, last, zone));
        return 1;
      }
      due = last;
    }
    const at = due.toISOString();
    const vars: Record<string, Var> = { job: { kind: "value", value: { due: at }, fields: { due: { type: "datetime" } } } };
    const on = this.action(job.run).on;
    const make = (params: Params) => scope({ blueprint: this.blueprint, params, now, vars, ...(on ? { row: { collection: on, alias: "r" } } : {}) });
    let found: SqlRow[] = [{ id: null }];
    if (on) {
      const params = new Params();
      const where = condition(job.where!, { ...make(params), few: this.few });
      // The + keeps SQLite from walking along the ids where an index on the condition finds the few it needs.
      found = this.query(`SELECT r.id, r.updated_at FROM ${table(on)} r WHERE r.deleted_at IS NULL AND +r.id > ${params.add(row.after ?? "")} AND (${where}) ORDER BY +r.id LIMIT ${JOB_BATCH}`, params);
    }
    // A person who has not answered yet, or said no to a record that is still the same, is not asked again.
    const held = this.db.all(
      `SELECT json_extract(input,'$.id') id, json_extract(input,'$.input') input, state, decided_at FROM asks WHERE state = 'waiting' AND op = ?1 AND json_extract(actor,'$.kind') = 'system'
        UNION ALL SELECT json_extract(input,'$.id'), json_extract(input,'$.input'), state, decided_at FROM asks WHERE decided_at > ?2 AND state = 'declined' AND op = ?1 AND json_extract(actor,'$.kind') = 'system'`,
      `run.${job.run}`, new Date(now.getTime() - KEEP_REQUESTS_MS).toISOString());
    const errors: string[] = (row.after && row.error ? [String(row.error)] : []);
    for (const { id, updated_at } of found) {
      try {
        const { input } = this.handed(job, make, id === null ? undefined : { collection: on!, id: String(id) });
        const same = held.length && held.some((h) => h.id === id && canonical(JSON.parse(String(h.input ?? "{}"))) === canonical(input) && (h.state === "waiting" || (id !== null && String(h.decided_at) > String(updated_at))));
        if (same) continue;
        const requestId = `job:${name}:${at}:${String(id ?? "")}`;
        // Done in an earlier try.
        if (!this.db.all("SELECT 1 FROM requests WHERE actor = ? AND id = ?", SYSTEM_ACTOR.id, requestId).length)
          this.run(SYSTEM_ACTOR, { action: job.run, ...(id === null ? {} : { id }), input }, { reason: `Job ${name}`, requestId });
        tally.done++;
      } catch (e) {
        if (!(e instanceof BantoError)) throw e;
        tally.failed++;
        // A rule that says no to one record is everyday life. Anything else is not about the record.
        tally.broken ||= e.code !== "refused";
        if (errors.length < 5) errors.push(`${String(id ?? job.run)}: ${e.message}`);
      }
    }
    const error = errors.join(" / ") || null;
    if (on && found.length === JOB_BATCH) {
      this.db.all("UPDATE jobs SET due = ?, after = ?, error = ?, tally = ? WHERE name = ?", at, found.at(-1)!.id!, error, JSON.stringify(tally), name);
      this.wait(name, job, now);
      return JOB_BATCH;
    }
    // When nothing worked or something is broken, this time is not given up. What did work is not done again.
    if (noticed(job) && error && (tally.broken || !tally.done)) {
      const wait = RETRY_MS[tally.tries] ?? (job.missed === "each" && tally.broken && tally.tries < TRIES_MAX ? RETRY_MS.at(-1) : undefined);
      if (wait && now.getTime() + wait - due.getTime() <= late) {
        this.db.all("UPDATE jobs SET due = ?, after = NULL, error = ?, tally = ? WHERE name = ?", at, error, JSON.stringify({ tries: tally.tries + 1, done: 0, failed: 0, broken: false }), name);
        this.tell(`job_${name}`, `The job ${name} for ${localTime(due, zone)} did not work and is tried again at ${localTime(new Date(now.getTime() + wait), zone)}. Once the cause is gone, retry with the id ${name} runs it at once. ${error}`);
        this.wait(name, job, new Date(now.getTime() + wait));
        return found.length + 1;
      }
    }
    const next = nextRun(job, due, zone);
    this.db.all("UPDATE jobs SET last_at = ?, due = NULL, after = NULL, tally = NULL, error = ? WHERE name = ?", now.toISOString(), error, name);
    this.wait(name, job, next);
    if (error) this.tell(`job_${name}`, `The job ${name} for ${localTime(due, zone)} ran, but ${tally.failed} of ${tally.done + tally.failed} did not go through${noticed(job) && !tally.done ? ", and it is not tried again" : ""}: ${error}`);
    else if (row.error || row.last_at === null) this.settled(`job_${name}`);
    return found.length + 1;
  }

  /**
   * What is due first, of planned releases, jobs and the inbox, and how to do it. After a computer was off, a price planned for midnight
   * has to be there before the bill of 9:00, as if it had been on. At the same time, a release goes first.
   */
  private firstDue(now: Date): (() => number) | null {
    const at = now.toISOString();
    let first: { at: number; run: () => number } | null = null;
    const offer = (when: number, run: () => number) => { if (!first || when < first.at) first = { at: when, run }; };
    const release = this.db.all("SELECT * FROM prepared WHERE done_at IS NULL AND release_at <= ? ORDER BY release_at, at, id LIMIT 1", at)[0];
    if (release) offer(Date.parse(String(release.release_at)), () => (this.releaseDue(release, now), 1));
    const rows = new Map(this.db.all("SELECT * FROM jobs WHERE coalesce(own_at, next_at) <= ?", at).map((r) => [String(r.name), r]));
    for (const [name, job] of rows.size ? Object.entries(this.blueprint.jobs ?? {}) : []) {
      const row = rows.get(name);
      if (!row) continue;
      const due = new Date(String(row.own_at ?? row.next_at));
      // One that stopped halfway goes on first. One run for several times stands at the last of them.
      const when = row.after ? new Date(String(row.due)) : row.due || job.missed === "each" ? due : passed(job, due, now, this.zone).last;
      offer(when.getTime(), () => this.work(name, job, row, now));
    }
    const inbox = this.db.all("SELECT id, next_at FROM inbox WHERE next_at <= ? ORDER BY next_at LIMIT 1", at)[0];
    if (inbox) offer(Date.parse(String(inbox.next_at)), () => (this.take(String(inbox.id)), 1));
    return (first as { run: () => number } | null)?.run ?? null;
  }

  /** Does what is due, in the order it was due. Each record is its own transaction, so one refusal does not stop the rest. */
  tick() {
    const now = this.clock();
    this.busy = false;
    for (let done = 0; ; ) {
      const next = this.firstDue(now);
      if (!next) break;
      // The rest comes in the next round, soon, so that people in between do not wait.
      if (done >= JOB_BATCH) { this.busy = true; break; }
      done += next();
    }
    this.busy = buildSearch(this.db, 200) || this.busy;
    // Nothing here is urgent, so it does not run every few seconds.
    if (now.getTime() < this.tidied + TIDY_MS && now.getTime() >= this.tidied) return;
    this.tidied = now.getTime();
    const old = new Date(now.getTime() - KEEP_REQUESTS_MS).toISOString();
    this.db.all("DELETE FROM requests WHERE at < ?", old);
    this.db.all("DELETE FROM outbox WHERE state != 'waiting' AND at < ?", old);
    this.db.all("DELETE FROM oauth WHERE expires_at < ?", now.toISOString());
    // The history itself ends after 30 days.
    this.db.all("DELETE FROM marks WHERE seq IN (SELECT seq FROM (SELECT seq, at FROM marks ORDER BY seq LIMIT 1000) WHERE at < ?)", new Date(now.getTime() - 31 * 86_400_000).toISOString());
    this.db.all("DELETE FROM sessions WHERE proven_at < ?", new Date(now.getTime() - 7 * 86_400_000).toISOString());
    this.db.all("DELETE FROM rates WHERE since < ?", now.getTime() - 86_400_000);
    // That something was told stays, so that it is never told twice.
    this.db.all("DELETE FROM notices WHERE at < ? AND title IS NOT NULL AND (once IS NULL OR substr(once, 1, 1) = '+')", old);
    this.db.all("UPDATE notices SET title = NULL, text = NULL, records = NULL WHERE at < ? AND title IS NOT NULL", old);
    this.db.all("DELETE FROM notes WHERE done_at < ?1 OR (text IS NULL AND held_until < ?1)", old);
    this.db.all("DELETE FROM prepared WHERE done_at < ?", old);
    // What did not fit was shown with its content, and nobody needs that for long.
    this.db.all("UPDATE imports SET problems = '[]' WHERE finished_at < ? AND problems != '[]'", new Date(now.getTime() - 7 * 86_400_000).toISOString());
    this.db.all("DELETE FROM imports WHERE state != 'done' AND at < ?", old);
    // Long enough to know a copy that comes late. Stripe sends again for 30 days.
    for (const what of ["inbox WHERE next_at IS NULL AND", "proofs WHERE"]) this.db.all(`DELETE FROM ${what} at < ?`, new Date(now.getTime() - 90 * 86_400_000).toISOString());
    this.db.all("DELETE FROM seen WHERE at < ?", new Date(now.getTime() - 90 * 86_400_000).toISOString());
    this.sweepFiles(now);
  }

  private tidied = 0;
  /** true while more is due than one round takes: an index, jobs, messages, an import. Call work again soon. */
  busy = false;

  private onTime = 0;

  /** Jobs whose time has passed and that have not run yet, as in the first moments after a stop. Sums may still change until they have. */
  overdue(): string[] {
    const now = this.clock().getTime();
    if (!this.blueprint.jobs || now < this.onTime) return [];
    const late = this.db.all("SELECT name FROM jobs WHERE coalesce(own_at, next_at) <= ? ORDER BY name", new Date(now - 60_000).toISOString()).map((r) => String(r.name));
    // Reads ask this every time, so that all is well is remembered for a minute.
    if (!late.length) this.onTime = now + 60_000;
    return late;
  }

  /** When a tick or a delivery is next needed. On Cloudflare the workspace wakes itself then. */
  nextWake(): number | null {
    const row = this.db.all(
      "SELECT min(at) at FROM (SELECT min(coalesce(own_at, next_at)) at FROM jobs UNION ALL SELECT min(next_at) FROM outbox WHERE state = 'waiting' UNION ALL SELECT min(release_at) FROM prepared WHERE done_at IS NULL UNION ALL SELECT min(next_at) FROM imports WHERE next_at IS NOT NULL UNION ALL SELECT min(next_at) FROM inbox WHERE next_at IS NOT NULL)",
    )[0];
    const due = this.db.all("SELECT min(due_at) at FROM files WHERE gone = 0")[0]?.at;
    const parts = this.db.all("SELECT min(at) at FROM uploads WHERE kind != 'move'")[0]?.at;
    const files = this.goneFiles().length > 0 || this.misplaced() !== null || this.unproven !== null;
    const times = [...(searchWaits(this.db) ? [this.clock().getTime()] : []), ...(files ? [Math.max(this.clock().getTime(), this.filesMeta?.until ?? 0)] : []), ...(parts ? [Date.parse(String(parts)) + UPLOAD_MS + 1000] : []), ...(row?.at ? [Date.parse(String(row.at))] : []), ...(due ? [Date.parse(String(due)) + 1000] : [])];
    return times.length ? Math.min(...times) : null;
  }

  // ---- CSV ----

  private readImport(r: SqlRow): Importing {
    const json = (v: SqlValue | undefined) => JSON.parse(String(v));
    return {
      id: String(r.id), at: String(r.at), kind: r.kind as Importing["kind"], actor: json(r.actor), collection: String(r.collection), input: json(r.input),
      reason: r.reason as string | null, state: String(r.state), total: r.total === null ? null : Number(r.total), done: Number(r.done), counts: json(r.counts), problems: json(r.problems),
      tx: String(r.tx), other: r.other as string | null, cursor: r.cursor === null ? null : Number(r.cursor), ask: r.ask as string | null, approver: r.approver as string | null, proof: r.proof as Proof | null,
      error: r.error as string | null, tries: Number(r.tries), finishedAt: r.finished_at as string | null,
    };
  }

  private importing(id: string): Importing {
    const row = this.db.all("SELECT * FROM imports WHERE id = ?", id)[0];
    return row ? this.readImport(row) : fail("not_found", `There is no import "${id}"`);
  }

  /** What is due next. next_at is empty for what is finished or waits for a person. */
  nextImport(): Importing | null {
    const row = this.db.all("SELECT * FROM imports WHERE next_at <= ? ORDER BY next_at LIMIT 1", this.clock().toISOString())[0];
    return row ? this.readImport(row) : null;
  }

  private setImport(id: string, values: Record<string, SqlValue | object>) {
    const names = Object.keys(values);
    this.db.all(`UPDATE imports SET ${names.map((n) => `${n} = ?`).join(", ")} WHERE id = ?`, ...names.map((n) => (values[n] !== null && typeof values[n] === "object" ? JSON.stringify(values[n]) : (values[n] as SqlValue))), id);
  }

  private closeImport(id: string, state: string, more: Record<string, SqlValue | object> = {}) {
    this.setImport(id, { state, next_at: null, finished_at: this.clock().toISOString(), ...more });
  }

  private addImport(tx: Tx, kind: Importing["kind"], collection: string, input: Data, state: string, more: Record<string, SqlValue> = {}): string {
    const { origin: _, ...who } = tx.actor;
    const id = newId("imp", tx.now.getTime());
    const at = tx.now.toISOString();
    this.db.all(
      "INSERT INTO imports(id,at,kind,actor,collection,input,reason,state,counts,problems,tx,next_at) VALUES(?,?,?,?,?,?,?,?,?,'[]',?,?)",
      id, at, kind, JSON.stringify({ ...who, work: workOf(tx.actor) }), collection, JSON.stringify(input), tx.reason, state, JSON.stringify({ created: 0, updated: 0, same: 0, misfits: 0 }), tx.id, at);
    this.setImport(id, more.approver === undefined ? { ...more, approver: tx.approver, proof: tx.proof ?? null } : more);
    this.wake?.();
    return id;
  }
  /** Set where nothing looks for work by itself, so that an import goes on even if whoever began it hangs up. */
  wake?: () => void;

  /** Whether they may import into it at all. Every row is checked again when it is written. */
  assertImport(actor: Actor, collection: string, key?: string, create = true) {
    if (!key || create) this.need(actor, collection, "create");
    if (key) this.need(actor, collection, "update");
    this.collection(collection);
  }

  /** Puts an import in line. The rows are read outside of any transaction, because reading a file takes time. */
  importCsv(actor: Actor, input: Data, options: WriteOptions): Data {
    const { collection, columns, key, data } = input as { collection: string; columns?: Data; key?: string; data?: Data };
    assertShape(input);
    this.assertImport(actor, collection, key, input.create !== false);
    const { fields } = this.collection(collection);
    if (key !== undefined && key !== "id" && !(Object.hasOwn(fields, key) && fields[key]!.unique))
      fail("invalid", `key must be id or a field with unique: true${Object.hasOwn(fields, key) ? `, and ${key} is not unique` : ""}`, `You can use: ${["id", ...Object.entries(fields).filter(([, f]) => f.unique).map(([n]) => n)].join(", ")}`);
    if (columns && key && !Object.values(columns).includes(key)) fail("invalid", `No column goes to the key ${key}`);
    const { name } = this.file(actor, String(input.file));
    const preview = options.preview === true;
    const { preview: _, requestId, ...rest } = options;
    // A trial leaves nothing behind that a second call with the same mark could mistake for the real one.
    return this.write(actor, "import_csv", input, preview || !requestId ? rest : { ...rest, requestId }, (tx) => {
      if (data) this.checked(Object.fromEntries(Object.keys(data).filter((n) => Object.hasOwn(fields, n)).map((n) => [n, fields[n]!])), data, this.lookup(actor), "badInput");
      return { import: this.addImport(tx, "import", collection, { ...input, name, ...(preview ? { preview } : {}) }, "checking") };
    });
  }

  importer(job: Importing): Actor {
    return this.asNow(job.actor) ?? fail("refused", "The one who asked is no longer a member of this workspace");
  }

  /** Counted and understood. From here on only rows can be wrong. */
  beginImport(id: string, actor: Actor, targets: Target[], found: { total: number } & Data): Importing {
    const { total, ...more } = found;
    const { collection, input } = this.importing(id);
    const given = [...targets.map((t) => t.name).filter((n) => n !== "id"), ...Object.keys((input.data as Data | undefined) ?? {})];
    const { key } = input as { key?: string };
    if (targets.some((t) => t.name === "id") && key !== "id") fail("invalid", "Records get their id here. A column of ids only works with key: id, to change records that exist", "Leave it out of columns.");
    if (key && !targets.some((t) => t.name === key)) fail("invalid", `No column goes to the key ${key}`);
    const fields = this.collection(collection).fields;
    for (const name of given) if (Object.hasOwn(fields, name) && isComputed(fields[name]!)) fail("invalid", `${name} is computed and cannot be imported`, "Leave it out of columns.");
    // Records from before Banto come with their states and settled amounts. After that, only actions change those.
    const fills = this.runsWorkspace(actor) ? given.filter((n) => Object.hasOwn(fields, n) && fields[n]!.locked) : [];
    if (fills.length && key) fail("forbidden", `${fills.join(", ")} can only be filled in new records`, "Only actions change it later. Leave it out of columns, or leave out key when every row is a new record.");
    for (const verb of [...(!key || input.create !== false ? ["create" as const] : []), ...(key ? ["update" as const] : [])])
      this.writable(actor, collection, this.need(actor, collection, verb), Object.fromEntries(given.filter((n) => !fills.includes(n)).map((n) => [n, null])));
    if (!key || input.create !== false) {
      const missing = Object.entries(fields).filter(([n, f]) => f.required && f.default === undefined && !given.includes(n)).map(([n]) => n);
      if (missing.length && !key) fail("invalid", `Every new record needs ${missing.join(", ")}, and no column goes there`, "Add it to columns, or give every row the same value with data.");
    }
    this.setImport(id, { total, input: { ...input, ...more, ...(fills.length ? { fills, ...(this.isOwner(actor) || !this.used() ? {} : { fillsAsk: true }) } : {}) } });
    return this.importing(id);
  }

  importProgress(id: string, done: number) {
    this.setImport(id, { done });
  }

  /** The unique field people know a record by, for a reference in a file. null when there is none they can read. */
  handle(actor: Actor, collection: string): string | null {
    const readable = this.readable(actor, collection);
    return Object.entries(this.blueprint.collections[collection]?.fields ?? {}).find(([n, f]) => f.unique && f.type === "text" && readable.has(n))?.[0] ?? null;
  }

  /** A field that can find one record among many. Without unique: true there is no index, so only in a small collection. */
  findable(actor: Actor, collection: string, name: string): Field {
    const { fields } = this.collection(collection);
    const field = Object.hasOwn(fields, name) && this.readable(actor, collection).has(name) ? fields[name]! : fail("invalid", `There is no field "${name}" in ${collection}`);
    if (isComputed(field) || !["text", "number", "date", "select"].includes(field.type)) fail("invalid", `${collection}.${name} cannot find a record`, "Use a text, number, date or select field.");
    if (!field.unique && this.db.all(`SELECT 1 FROM ${table(collection)} LIMIT 1 OFFSET 10000`).length) fail("invalid", `${collection} is too large to look through ${name}, which is not unique`, "Give the field unique: true, or use another one.");
    return field;
  }

  /** Looks up everything a batch refers to with one query for each column, whatever the number of rows. */
  private findRefs(actor: Actor, targets: Target[], rows: ImportRow[], known: Memory["refs"]) {
    for (const { name, heading, field, via } of targets) {
      if (!via) continue;
      const many = !!field && "multiple" in field && field.multiple;
      const as = (v: unknown) => `${name}:${JSON.stringify(v)}`;
      const wanted = [...new Set(rows.flatMap((r) => (r.refs[name] ?? []).filter((v) => !known.has(as(v)))))];
      if (wanted.length) {
        for (const v of wanted) known.set(as(v), null);
        const met = new Set<string>();
        for (const found of this.select(actor, via.collection, (p, s) => ({ where: `${compile(via.name, s)} IN (SELECT value FROM ${p.each(wanted)})` }))) {
          const at = as(found[via.name]);
          known.set(at, met.has(at) ? "" : found.id);
          met.add(at);
        }
      }
      for (const row of rows) {
        const values = row.refs[name];
        if (!values) continue;
        const ids = values.map((v) => {
          const id = known.get(as(v));
          if (!id) row.problems.push({ line: row.line, column: heading, value: String(v).slice(0, 60), problem: id === "" ? `is the ${via.name} of several records in ${via.collection}` : `is not the ${via.name} of any record in ${via.collection}` });
          return id;
        });
        row.data[name] = many ? ids : ids[0];
      }
    }
  }

  /**
   * Tries or writes one batch. done is null for a trial, which is always taken back.
   * A batch goes in as one. Only when something in it is refused, it goes row by row to find out which.
   */
  importRows(job: Importing, actor: Actor, targets: Target[], rows: ImportRow[], memory: Memory, done: number | null): { counts: Counts; problems: Misfit[]; asks: Need[]; shown: Data[]; go: boolean; content: string; unsure: Misfit[] } {
    const { collection, input } = job;
    const def = this.collection(collection);
    const { key, create = true, clear = false } = input as { key?: string; create?: boolean; clear?: boolean };
    const constants = (input.data as Data | undefined) ?? {};
    const headings = new Map(targets.map((t) => [t.name, t.heading]));
    const creates = this.grant(actor, collection, "create");
    this.findRefs(actor, targets, rows, memory.refs);
    const found = new Map<unknown, Row>();
    if (key) {
      const keys = rows.map((r) => r.key).filter((k) => k !== undefined) as SqlValue[];
      for (const r of this.db.all(`SELECT r.* FROM ${table(collection)} r WHERE r.deleted_at IS NULL AND ${key === "id" ? "r.id" : column("r", key)} IN (SELECT value FROM json_each(?))`, JSON.stringify(keys))) {
        const row = rowOf(r);
        found.set(key === "id" ? row.id : row.data[key], row);
      }
    }
    const grant = key ? this.need(actor, collection, "update") : {};
    // A number the workspace gives itself, such as the next one of a series, starts again with every batch of a trial, since each is taken back.
    const given = new Set([...targets.map((t) => t.name), ...Object.keys(constants)]);
    const uniques = done === null ? [...Object.entries(def.fields).filter(([, f]) => f.unique).map(([n]) => [n]), ...(def.unique ?? []).flatMap((u) => (Array.isArray(u) ? [u] : u.where ? [] : [u.fields]))].filter((set) => set.some((n) => given.has(n))) : [];

    const one = (tx: Tx, row: ImportRow, look: Lookup): "created" | "updated" | "same" => {
      const old = key ? found.get(row.key) : undefined;
      if (key && row.key === undefined) return fail("invalid", `${headings.get(key)} is empty, and it is the key`);
      if (!old) {
        if (key === "id") return fail("not_found", `There is no "${String(row.key)}" in ${collection}`);
        if (key && (!create || !creates)) return fail("not_found", `There is no record with this ${headings.get(key)}`);
        this.createOne(tx, collection, { ...constants, ...row.data }, look);
        return "created";
      }
      if (grant.where) {
        const make = this.over(collection, tx.now, { actor: actorVar(actor) });
        if (!this.holds(grant.where, make, { collection, id: old.id })) return fail("forbidden", `You may not change the record with this ${headings.get(key!)}`);
      }
      const clean = this.cleaned(collection, { ...constants, ...row.data, ...(clear ? Object.fromEntries(row.blank.map((n) => [n, null])) : {}) }, look);
      // A file shows less than the record holds, such as seconds and spaces. What reads the same in a file is no change.
      const changed = Object.entries(clean).filter(([n, v]) => canonical(v ?? null) !== canonical(old.data[n] ?? null) && plain(cellText(def.fields[n], v, this.zone)) !== plain(cellText(def.fields[n], old.data[n], this.zone)));
      if (!changed.length) return "same";
      this.put(tx, collection, old.id, old, { ...old.data, ...Object.fromEntries(changed) });
      this.enforce(tx, collection, old.id, "update", grant);
      return "updated";
    };

    const problems = rows.flatMap((r) => r.problems);
    const good = rows.filter((r) => !r.problems.length);
    // Both trials, the one before a person is asked and the one after, count from the same moment, so they only differ when something changed.
    const trial = done === null;
    const attempt = (careful: boolean) => {
      const tx: Tx = { ...this.begin(actor, "import_csv", job.reason, job.approver), id: job.tx, ...(trial ? { now: new Date(job.at) } : {}), ...(job.proof ? { proof: job.proof } : {}), quiet: !input.hooks, silent: !input.hooks, fills: (input.fills as string[] | undefined) ?? [] };
      if (input.fillsAsk && !job.approver) tx.asks.push({ why: `fills ${tx.fills!.join(", ")} in ${collection}, which only actions change otherwise` });
      const look = this.lookup(actor);
      const counts: Counts = { created: 0, updated: 0, same: 0, misfits: 0 };
      const misfits: Misfit[] = [];
      const met: [string, number][] = [];
      const unsure: Misfit[] = [];
      const fresh = (part: Tx, line: number) => {
        for (const { after } of part.entries.values())
          for (const names of after ? uniques : []) {
            const values = names.map((n) => after![n] ?? null);
            if (values.some((v) => v === null || v === "")) continue;
            const mark = JSON.stringify([names, values]);
            const before = memory.seen.get(mark);
            if (before !== undefined) fail("refused", `The same ${names.map((n) => headings.get(n) ?? n).join(" and ")} is on line ${before}, and it must be unique`);
            met.push([mark, line]);
          }
      };
      for (const row of good) {
        const part = this.partOf(tx);
        const count = met.length;
        try {
          const kind = careful
            ? this.db.tx(() => {
                const kind = one(part, row, look);
                fresh(part, row.line);
                this.settle(part);
                return kind;
              })
            : one(part, row, look);
          if (!careful) fresh(part, row.line);
          counts[kind]++;
          this.join(tx, part);
        } catch (e) {
          if (!careful || !(e instanceof BantoError)) throw e;
          met.length = count;
          // Such as stock that a batch before this one would have brought in. The import itself sees it.
          if (trial && memory.position && e.tables?.includes(table(collection))) {
            unsure.push(...this.misfit(e, row, targets));
            counts[key && found.has(row.key) ? "updated" : "created"]++;
            continue;
          }
          misfits.push(...this.misfit(e, row, targets));
          counts.misfits++;
        }
      }
      if (!careful) this.settle(tx);
      return { tx, counts, misfits, met, unsure, content: trial ? this.contentOf(changesOf(tx)) : "" };
    };
    const run = (slow: boolean): ReturnType<typeof attempt> => {
      let out!: ReturnType<typeof attempt>;
      try {
        this.db.tx(() => {
          out = attempt(slow);
          if (trial) throw new Undone();
          if (job.approver && input.design !== this.rev) fail("conflict", "The blueprint changed while this ran, so the result would differ from what was approved");
          const { tx, counts } = out;
          if (tx.asks.length) fail("conflict", "The data changed after the trial, and now a person has to approve this");
          counts.misfits += rows.length - good.length;
          if (counts.misfits && !input.skip) throw new Undone();
          this.commit(tx);
          const before = this.importing(job.id).counts;
          this.setImport(job.id, { done, tries: 0, counts: Object.fromEntries(Object.entries(before).map(([n, v]) => [n, v + counts[n as keyof Counts]])) });
        });
      } catch (e) {
        this.forget();
        if (!(e instanceof Undone)) throw e;
      }
      return out;
    };
    const out = this.orSlowly(run);
    const { tx, counts, misfits, met } = out;
    if (trial) counts.misfits += rows.length - good.length;
    for (const [mark, line] of met) memory.seen.set(mark, line);
    const all = [...problems, ...misfits].sort((a, b) => a.line - b.line);
    const go = trial || !counts.misfits || !!input.skip;
    const { content } = out;
    if (!go) this.breakImport(job.id, `Line ${all[0]!.line} does not fit: ${all[0]!.problem}`);
    return { counts, problems: all, asks: tx.asks, shown: trial ? this.previewOf({ ...tx, entries: new Map([...tx.entries].slice(0, 5)) }) : [], go, content, unsure: out.unsure };
  }

  /** What a batch would write, in short, to compare it with what a person approved. Only the ids of new records differ each time. */
  private contentOf(entries: Entry[]): string {
    return sha256(canonical(entries.map((e) => [e.before ? e.record : null, e.after])));
  }

  /** One line of many, which can be taken back without the others. */
  private partOf = (tx: Tx): Tx => ({ ...tx, entries: new Map(), fresh: new Set(), events: [], last: [] });

  private join(tx: Tx, part: Tx) {
    for (const [key, e] of part.entries) {
      const known = tx.entries.get(key);
      tx.entries.set(key, known ? { ...e, before: known.before } : e);
      if (part.fresh.has(key)) tx.fresh.add(key);
    }
    tx.events.push(...part.events);
    tx.last.push(...part.last);
  }

  /** All at once, or one by one when something is refused. */
  private orSlowly<T>(run: (slow: boolean) => T): T {
    try {
      return run(false);
    } catch (e) {
      if (!(e instanceof BantoError) || e.code === "internal") throw e;
      return run(true);
    }
  }

  /** What a refusal says about one line, with the headings of the file instead of the names of the fields. */
  private misfit(e: BantoError, row: ImportRow, targets: Target[]): Misfit[] {
    const details = Array.isArray(e.details) ? (e.details as { field?: string; message?: string }[]).filter((d) => d?.field && d.message) : [];
    if (!details.length) return [{ line: row.line, problem: e.message }];
    return details.map(({ field, message }) => {
      const name = field!.replace(/[[.].*$/, "");
      const value = row.data[name];
      const target = targets.find((t) => t.name === name);
      // Names stand in a file more often than ids.
      const byId = target?.field?.type === "ref" && !target.via && value ? `. This column is read as ids. To find the record by one of its fields, map it to ${name}.<field>` : "";
      return { line: row.line, column: target?.heading ?? name, ...(value === undefined || value === null ? {} : { value: String(value).slice(0, 60) }), problem: `${message!}${byId}` };
    });
  }

  /** The trial is over. Decides whether anything is written, and whether a person has to say yes first. */
  triedImport(id: string, { counts, problems, unsure, asks, shown, content }: { counts: Counts; problems: Misfit[]; unsure: Misfit[]; asks: Need[]; shown: Data[]; content: string }, stopped: boolean) {
    const job = this.importing(id);
    const { input } = job;
    const actor = this.importer(job);
    if (counts.misfits && !input.skip) return this.closeImport(id, "misfits", { counts, problems, ...(stopped ? { error: `Stopped looking after ${counts.misfits} rows that do not fit` } : {}) });
    if (input.preview) return this.closeImport(id, "checked", { counts, problems, input: { ...input, ...(unsure.length ? { unsure } : {}), ...(asks.length ? { asks: reasons(asks) } : {}) } });
    if (job.approver && (canonical(input.tried) !== canonical(counts) || input.content !== content || input.design !== this.rev)) return this.closeImport(id, "failed", { error: "The data changed after this was asked, so the result would differ from what was approved" });
    if (!counts.created && !counts.updated) return this.closeImport(id, "done", { counts, problems });
    this.db.tx(() => {
      if (asks.length && !job.approver) {
        const { columns, key, data, file, name } = input;
        const { asked } = this.write(actor, "import_csv", { import: id, file, collection: job.collection, columns, key, data }, job.reason ? { reason: job.reason } : {}, (tx) => {
          tx.asks.push(...asks);
          tx.subjects.add(job.collection);
          tx.shown.push({ imported: { file: name, collection: job.collection, ...counts, ...(input.fills ? { locked: input.fills } : {}) } }, ...shown);
          return {};
        }) as { asked: { id: string } };
        return this.setImport(id, { state: "waiting", next_at: null, ask: asked.id, counts, problems, input: { ...input, tried: counts, content, design: this.rev } });
      }
      // The call itself was the first.
      const writes = Math.ceil(job.total! / PAGE_MAX) - 1;
      if (writes && !job.approver) this.countWrite(actor, "import_csv", writes);
      this.setImport(id, { state: "running", done: 0, problems, input: { ...input, tried: counts, design: this.rev }, counts: { created: 0, updated: 0, same: 0, misfits: 0 } });
    });
  }

  private approvedImport(tx: Tx, id: string): Data {
    const job = this.importing(id);
    if (job.state !== "waiting") return fail("conflict", "This import is no longer waiting");
    this.setImport(id, { state: "checking", done: 0, approver: tx.approver, proof: tx.proof ?? null, next_at: tx.now.toISOString() });
    this.wake?.();
    tx.id = job.tx;
    return { import: id, message: "It runs now. Call import_status to hear how it ends." };
  }

  endImport(id: string) {
    this.closeImport(id, "done");
  }

  /** Stops, and takes back what was already written. */
  private breakImport(id: string, error: string) {
    const { done } = this.importing(id);
    if (!done) return this.closeImport(id, "failed", { error });
    this.setImport(id, { state: "returning", error, other: newId("tx", this.clock().getTime()), next_at: this.clock().toISOString() });
  }

  /** A refusal ends an import. Anything else, such as a store that does not answer, is tried again for a while. */
  troubledImport(id: string, e: unknown) {
    this.forget();
    const { state, tries } = this.importing(id);
    const refused = e instanceof BantoError && e.code !== "internal";
    const error = refused ? [e.message, e.hint].filter(Boolean).join(". ") : "Something went wrong inside Banto";
    if (!refused && tries < IMPORT_TRIES) return this.setImport(id, { tries: tries + 1, next_at: new Date(this.clock().getTime() + Math.min(60, 2 ** tries) * 1000).toISOString() });
    if (state === "running") this.breakImport(id, error);
    else this.closeImport(id, "failed", { error });
  }

  /** Undoing an import takes as long as the import, so it goes the same way, a batch at a time. */
  private returnImport(tx: Tx, row: SqlRow, leave: boolean): Data {
    const job = this.readImport(row);
    if (job.state !== "done") return fail("conflict", "This import has not ended yet", "Wait for it with import_status, then undo it.");
    if (!this.blueprint.collections[job.collection]) return fail("refused", `The blueprint no longer has the collection "${job.collection}"`);
    const total = Number(this.db.all(`SELECT count(*) n FROM journal j WHERE j.tx = ? AND ${LAST_IN_TX}`, job.tx)[0]!.n);
    if (!total) return fail("not_found", "This import changed nothing");
    const changed = Number(this.db.all(`SELECT count(*) n FROM journal j JOIN ${table(job.collection)} r ON r.id = j.record WHERE j.tx = ? AND j.collection = '${job.collection}' AND ${LAST_IN_TX} AND r.version != j.version`, job.tx)[0]!.n);
    if (changed === total) return fail("conflict", "Every record has changed since, or it was undone already");
    if (changed && !leave) return fail("conflict", `${changed} of ${total} records have changed since`, "Undo the newer transactions first, or pass leaveChanged: true to take back all the others.");
    tx.subjects.add(job.collection);
    if (!tx.approver) {
      const { asks, ...trial } = this.tryBack(tx, job.tx, total);
      tx.asks.push(...asks);
      tx.shown.push({ imported: { file: job.input.name, collection: job.collection, ...trial } });
    }
    return { import: this.addImport(tx, "undo", job.collection, { name: job.input.name }, "returning", { other: job.tx, total }) };
  }

  /**
   * What taking back an import would do and what a person has to say first. It happens in batches later, when nobody can be asked any more,
   * so the same batches run now and are thrown away. Of a very long import only the newest records are tried, and the rest asks wherever a confirmation could apply.
   */
  private tryBack(tx: Tx, imported: string, total: number): Data & { asks: Need[] } {
    const asks: Need[] = [];
    const left: Misfit[] = [];
    let [tried, below] = [0, Number.MAX_SAFE_INTEGER];
    this.peek(() => {
      while (tried < Math.min(total, TRY_BACK)) {
        const rows = this.changesIn(imported, below, BATCH);
        this.orSlowly((slow) => this.db.tx(() => {
          const trial: Tx = { ...this.partOf(tx), asks: [], was: new Map(), id: newId("tx", tx.now.getTime()) };
          left.push(...this.takeBack(trial, rows, slow, false));
          asks.push(...trial.asks);
        }));
        tried += rows.length;
        below = Number(rows.at(-1)!.seq);
      }
    });
    return {
      returned: tried - left.length, ...(tried < total ? { tried, of: total } : {}), ...(left.length ? { left: left.length, problems: whyLeft(left) } : {}),
      asks: distinct([...asks, ...(tried < total ? this.asksPossible(tx.actor, imported) : [])]),
    };
  }

  /** Every confirmation that taking this back could need. */
  private asksPossible(actor: Actor, imported: string): Need[] {
    const verbs = this.db.all(`SELECT DISTINCT collection, CASE WHEN before IS NULL THEN 'delete' WHEN after IS NULL THEN 'create' ELSE 'update' END AS verb FROM journal WHERE tx = ?`, imported);
    return verbs.flatMap((r) => {
      const [collection, verb] = [String(r.collection), String(r.verb) as Verb & "create"];
      const ask = this.blueprint.collections[collection]?.ask?.[verb];
      const approver = this.blueprint.collections[collection]?.approver;
      // Whoever would decide each of them is not looked up for so many.
      return !ask || this.exempt(actor, collection, approver) ? [] : [{ why: `${verb} in ${collection}${typeof ask === "string" ? ` (${ask})` : ""}`, ...(approver ? { by: null } : {}) }];
    });
  }

  /** Puts back what these rows of the journal changed. slow goes one by one and leaves what cannot go back. answered refuses what a person would have to be asked about now. */
  private takeBack(tx: Tx, rows: SqlRow[], slow: boolean, answered: boolean): Misfit[] {
    const left: Misfit[] = [];
    const back = (part: Tx, r: SqlRow) => {
      const collection = String(r.collection);
      const row = this.raw(collection, r.record!);
      if (!row || row.version !== r.version) return fail("conflict", "It has changed since");
      this.put(part, collection, row.id, row, r.before ? this.restorable(collection, JSON.parse(String(r.before)) as Data, []) : null);
    };
    if (!slow) {
      for (const r of rows) back(tx, r);
      this.settle(tx);
      return left;
    }
    for (const r of rows) {
      const part = { ...this.partOf(tx), asks: [] as Need[] };
      try {
        this.db.tx(() => {
          back(part, r);
          this.settle(part);
          if (answered && part.asks.length) fail("refused", `A person has to approve this now: ${reasons(part.asks).join(", ")}`);
        });
        this.join(tx, part);
        tx.asks.push(...part.asks);
      } catch (e) {
        if (!(e instanceof BantoError)) throw e;
        left.push({ line: 0, record: String(r.record), problem: e.message });
      }
    }
    return left;
  }

  /** Takes back one batch, the newest first. true while there is more. What others have used or changed since stays, and is listed. */
  takeBackImport(id: string): boolean {
    const job = this.importing(id);
    if (job.state !== "returning") return false;
    const undo = job.kind === "undo";
    const [from, as] = undo ? [job.other!, job.tx] : [job.tx, job.other!];
    const rows = this.changesIn(from, job.cursor ?? undefined, BATCH);
    if (!rows.length) {
      this.closeImport(id, undo ? "done" : "failed");
      return false;
    }
    const actor = this.importer(job);
    this.orSlowly((slow) => this.db.tx(() => {
      const tx: Tx = { ...this.begin(actor, "undo", undo ? job.reason : "The import broke off", job.approver), id: as, ...(job.proof ? { proof: job.proof } : {}) };
      const left = this.takeBack(tx, rows, slow, undo && !job.approver);
      tx.silent = true;
      // What broke off was never whole. Nobody is asked whether it may go.
      if (!undo) tx.asks.length = 0;
      this.commit(tx);
      const { counts, problems } = job;
      this.setImport(id, {
        cursor: Number(rows.at(-1)!.seq), done: undo ? job.done + rows.length : job.done, tries: 0,
        ...(undo ? { counts: { ...counts, updated: counts.updated + tx.entries.size, misfits: counts.misfits + left.length } } : {}), problems: [...problems, ...left].slice(0, 100),
      });
    }));
    return true;
  }

  /** How far it is, and what became of it. unfinished is true while it goes on by itself. */
  importStatus(actor: Actor, id: string): Data & { unfinished: boolean } {
    const job = this.importing(id);
    if (job.actor.id !== actor.id && !this.runsWorkspace(actor)) return fail("not_found", `There is no import "${id}"`);
    const { state, counts, input, total, done, error, problems, collection, kind } = job;
    const ask = state === "waiting" ? this.readAsk(job.ask!) : null;
    const base = { import: id, collection, ...(input.name ? { file: input.name } : {}) };
    const unfinished = ["checking", "running", "returning"].includes(state);
    if (kind === "undo") {
      const { updated: returned, misfits: left } = counts;
      return { ...base, unfinished, state: unfinished ? "undoing" : state, undone: job.other, records: returned, ...(unfinished ? { of: total } : {}), ...(left ? { left, problems: whyLeft(problems) } : {}), ...(state === "done" ? { tx: job.tx } : {}), ...(error ? { because: error } : {}) };
    }
    // An import sets nothing off unless told to. Whoever counts on it, such as for a bill with every order, has to hear that.
    const silent = input.hooks ? [] : Object.entries(this.blueprint.when ?? {}).filter(([, { on }]) => [on].flat().some((event) => (event === `${collection}.create` && counts.created) || (event === `${collection}.update` && counts.updated))).map(([name]) => name);
    const seen = {
      ...(silent.length ? { notRun: silent, aboutNotRun: `These entries of when do not run for what is imported. If they should, ${["done", "undone"].includes(state) ? "take the import back and send it again" : "send it again"} with hooks: true, which also sends the messages of hooks.` } : {}),
      ...(state === "checking" ? {} : { created: counts.created, updated: counts.updated, ...(counts.same ? { unchanged: counts.same } : {}), ...(counts.misfits ? { misfits: counts.misfits } : {}) }),
      ...(problems.length ? { problems } : {}),
      ...((input.ignored as string[] | undefined)?.length ? { ignoredColumns: input.ignored } : {}),
      ...(Object.keys((input.locked as Data | undefined) ?? {}).length ? { lockedColumns: input.locked, about: "Usually only actions write the fields in lockedColumns, so those columns were left out. To bring them into new records, name every column in columns. A person then approves it once." } : {}),
      ...(state === "checked" && input.unsure ? { unsure: input.unsure, aboutUnsure: "These rows break a rule only without the rows far above them, which a trial does not keep. The import itself checks them in order, and takes everything back if one does not fit." } : {}),
      ...(input.used ? { columns: input.used } : {}),
    };
    if (unfinished) return { ...base, unfinished, state: state === "returning" ? "taking back" : state, rows: total, done, ...(error ? { because: error } : {}) };
    if (ask?.state === "waiting") return { ...base, unfinished, state, asked: { id: ask.id, why: ask.why, ...this.namedIn((ask.named ?? []).flatMap((by) => (by === ANY_ROLE ? [] : [{ why: "", by }]))), ...this.notYours(ask.actor, ask) }, ...seen, message: "Every row was tried and nothing has changed yet. This waits for a person to approve it, and then runs." };
    if (ask) return { ...base, unfinished, state: ask.state, ...(ask.note ? { note: ask.note } : {}), message: "Nothing changed." };
    if (state === "failed") return { ...base, unfinished, state, because: error, ...(problems.length ? { problems } : {}), message: "Nothing is left of it." };
    if (state === "misfits") return { ...base, unfinished, state, rows: total, misfits: counts.misfits, ...(error ? { stopped: error } : {}), ...seen, message: "Nothing was saved. Correct the file, columns or the settings and try again, or pass skip: true to bring in the rows that fit." };
    if (state === "checked") return { ...base, unfinished, preview: true, rows: total, ...seen, ...(input.asks ? { needsApproval: input.asks } : {}), message: "Nothing has changed. This is what it would do." };
    return { ...base, unfinished, state, rows: total, ...seen, ...(counts.created + counts.updated ? { tx: job.tx } : {}) };
  }

  /** A link to a file made at the moment it is opened, with what the caller may read then. */
  exportCsv(actor: Actor, input: Data): Data {
    assertShape(input);
    const { collection, columns, where, search, sort, encoding } = input as Record<string, unknown> & { collection: string };
    this.need(actor, collection, "read");
    const names = exportColumns(this, actor, collection, columns);
    const query = { collection, columns: Object.fromEntries(names.map((c) => [c.heading, c.via ? `${c.name}.${c.via.name}` : c.name])), ...(where ? { where } : {}), ...(search ? { search } : {}), ...(sort ? { sort } : {}), ...(encoding ? { encoding } : {}) };
    // Mistakes in the conditions show now, to the AI, and not to the person who opens the link.
    this.find(actor, query, 1);
    const rows = search ? undefined : (this.summarize(actor, { collection, ...(where ? { where } : {}) }).rows[0]?.count as number);
    const minutes = 15;
    const { id, name, role, kind } = actor;
    const body = Buffer.from(JSON.stringify({ who: { id, name, role, kind }, query, until: this.clock().getTime() + minutes * 60_000 })).toString("base64url");
    if (body.length > 12_000) fail("too_large", "The columns and conditions are too long for a link", "Use fewer columns or shorter headings.");
    const file = `${(this.collection(collection).label ?? collection).replace(/[\\/:*?"<>|\s]+/g, "-")}-${localDate(this.clock(), this.zone)}.csv`;
    return { ...(rows === undefined ? {} : { rows }), headings: names.map((c) => c.heading), path: `/files/csv/${body}.${this.exportSign(body)}/${encodeURIComponent(file)}`, minutes };
  }

  private exportSign = (body: string) => createHmac("sha256", this.hookSecret).update(`csv:${body}`).digest("base64url");

  /** Reads a link to a CSV file. Whoever made it must still be a member, and gets what they may read now. */
  exported(token: string): { actor: Actor; query: Data } {
    const [body = "", sign = ""] = token.split(".");
    const [right, given] = [Buffer.from(this.exportSign(body)), Buffer.from(sign)];
    const signed = right.length === given.length && timingSafeEqual(right, given) ? (JSON.parse(Buffer.from(body, "base64url").toString()) as { who: Actor; query: Data; until: number }) : null;
    const actor = signed && signed.until > this.clock().getTime() ? this.asNow(signed.who) : null;
    return actor ? { actor, query: signed!.query } : failTo("linkEnded", "not_found", "This link no longer works");
  }

  exportPage(actor: Actor, query: Data) {
    return this.find(actor, query, EXPORT_PAGE);
  }

  // ---- Moving ----

  /** Whether to accept a file that is on record but whose content has not arrived yet. */
  awaits(actor: Actor, id: string, size?: number) {
    this.onlyOwner(actor);
    const { store, ...info } = this.fileInfo(id);
    if (size !== undefined && info.size !== size) fail("invalid", `The file size differs from the record (${info.size} on record, ${size} received)`);
    return { ...info, missing: store === "" };
  }

  dump(actor: Actor, input: Data) {
    this.onlyOwner(actor);
    const tables = [...SYSTEM_TABLES, ...Object.keys(this.blueprint.collections).map((c) => `c_${c}`)];
    if (input.table === undefined) return { tables };
    if (!tables.includes(String(input.table) as never)) return fail("not_found", "There is no such table");
    const offset = Math.max(0, Math.trunc(Number(input.offset ?? 0)));
    const rows = this.db.all(`SELECT * FROM "${String(input.table)}" ORDER BY rowid LIMIT ${PAGE_MAX} OFFSET ${offset}`);
    return { table: input.table, rows, next: rows.length === PAGE_MAX ? offset + PAGE_MAX : null };
  }

  /** Only loads into an empty workspace. The hashes of the keys move too, so the keys people have keep working. */
  load(actor: Actor, input: Data) {
    this.onlyOwner(actor);
    const tables = input.tables as Record<string, SqlRow[]>;
    const done = this.db.tx(() => {
      const busy = this.rev > 0;
      if (busy) return fail("refused", "Cannot load into a workspace that already has a blueprint", "Start with a new workspace.");
      const insert = (name: string, rows: SqlRow[]) => {
        const known = new Set(this.db.all(`SELECT name FROM pragma_table_info(?)`, name).map((r) => String(r.name)));
        for (const row of rows) {
          const columns = Object.keys(row);
          if (columns.some((c) => !known.has(c))) fail("invalid", `${name} has an unknown column`);
          this.db.all(`INSERT OR REPLACE INTO "${name}"(${columns.map((c) => `"${c}"`).join(",")}) VALUES(${columns.map(() => "?").join(",")})`, ...columns.map((c) => row[c]!));
        }
      };
      if (Number((tables.meta ?? []).find((r) => r.key === "format")?.value ?? 1) > FORMAT) fail("refused", "This export comes from a newer version of Banto", "Bring this copy up to date first: banto upgrade");
      // It was accepted where it comes from, perhaps before Banto grew stricter. As in an upgrade, only a change is judged again.
      for (const row of tables.blueprints ?? []) wellNamed(JSON.parse(String(row.body)));
      for (const name of SYSTEM_TABLES) insert(name, tables[name] ?? []);
      this.db.all("UPDATE files SET store = ''");
      this.db.all("DELETE FROM meta WHERE key IN ('files_rest', 'files_store') OR key LIKE 'search:%'");
      this.forget();
      if (!(tables.meta ?? []).some((r) => r.key === "format")) this.db.all("DELETE FROM meta WHERE key = 'format'");
      createCollections(this.db, this.blueprint, this.names());
      let records = 0;
      for (const c of Object.keys(this.blueprint.collections)) {
        const rows = tables[`c_${c}`] ?? [];
        insert(`c_${c}`, rows);
        records += rows.length;
      }
      rereadSearch(this.db);
      this.planJobs(this.blueprint, this.clock());
      return { loaded: records };
    });
    this.upgrade();
    return { ...done, revision: this.rev };
  }
}

/** Rows of a preview without their titles, which may change by themselves. */
const bare = (rows: Data[]) => rows.map(({ title: _, ...row }) => row);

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
