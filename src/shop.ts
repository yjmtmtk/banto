import { createHmac, timingSafeEqual } from "node:crypto";
import {
  ASK,
  canonical,
  type Change,
  diff,
  EMPTY,
  isExpression,
  mergePatch,
  normalizePermission,
  AGENT_LIMIT,
  askNotes,
  loosensProof,
  SESSION,
  SESSION_MAX,
  beforeVar,
  liftAsks,
  parseLimit,
  validate,
} from "./blueprint.ts";
import { BantoError, fail, failTo } from "./errors.ts";
import { active, type AnyPlugin } from "./plugin.ts";
import { actorVar, column, compile, type Scope, scope, table, type Var } from "./expr.ts";
import { fromSql, type Lookup, type Problem, record as checkRecord } from "./fields.ts";
import { newId, newSecret, sha256 } from "./ids.ts";
import { toHtml } from "./markdown.ts";
import { createCollections, createSystem, SYSTEM_TABLES } from "./schema.ts";
import { type Db, Params, type SqlRow, type SqlValue } from "./sql.ts";
import { duration, localDate } from "./time.ts";
import {
  type Action,
  type Actor,
  type Blueprint,
  type Data,
  type Field,
  type Grant,
  isComputed,
  type Kind,
  type Role,
  type Row,
  type Step,
  SYSTEM_FIELDS,
  type Verb,
} from "./types.ts";

/** 1 件の変化。before / after が null なのは「まだない」または「消した」。 */
export interface Entry {
  collection: string;
  record: string;
  version: number;
  before: Data | null;
  after: Data | null;
}
/** 端末のパスキー、会話の中の答え、鍵。 */
export type Proof = "faceId" | "chat" | "key";
interface Tx {
  id: string;
  now: Date;
  actor: Actor;
  op: string;
  reason: string | null;
  /** 伺いを認めた人。入っていれば、伺いの判定を通り越す。 */
  approver: string | null;
  /** 何で本人だと確かめたか。 */
  proof?: Proof;
  entries: Entry[];
  asks: string[];
  subjects: Set<string>;
  created: Set<string>;
  events: { event: string; collection?: string; record?: string }[];
  /** レコード以外の変更（設計図、メンバー）。帳簿には要約だけを残す。 */
  notes: Data[];
}
export interface WriteOptions {
  reason?: string;
  requestId?: string;
  preview?: boolean;
}
export type Record_ = { id: string } & Data;
interface AskRow {
  id: string;
  at: string;
  actor: Actor;
  op: string;
  subject: string[];
  input: Data;
  reason: string | null;
  why: string[];
  preview: Data[];
  basis: { now: string; entries: Entry[]; rev: number };
  state: string;
  decidedBy: string | null;
  decidedAt: string | null;
  proof: string | null;
  note: string | null;
  result: unknown;
}

class Rollback extends Error {
  readonly tx: Tx;
  constructor(tx: Tx) {
    super("rollback");
    this.tx = tx;
  }
}

const PAGE = 50;
const PAGE_MAX = 500;
const STEP_MAX = 1000;
const KEEP_REQUESTS_MS = 30 * 86_400_000;
const UNUSED_FILE_MS = 7 * 86_400_000;
const PUBLIC_LIMIT = "30/minute";
export const PUBLIC: Actor = { id: "public", name: "訪問者", role: "public", kind: "public" };
const SYSTEM_ACTOR: Actor = { id: "system", name: "定期実行", role: "system", kind: "system" };
const MEMBER_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/**
 * 店。データベース 1 つに 1 つ。
 *
 * 書き込みはすべて write() を通る。1 回の呼び出しが 1 つの取引（tx）で、決まりの検査、帳簿、
 * 通知の予約までを一緒に確定するか、まとめて無かったことにする。処理は同期なので途中に何も割り込まない。
 */
export class Shop {
  readonly db: Db;
  private readonly clock: () => Date;
  /** この店で使える部品。働くのは、設計図に書いたものだけ。 */
  readonly plugins: readonly AnyPlugin[];
  private loaded: { rev: number; blueprint: Blueprint } | null = null;

  constructor(db: Db, clock: () => Date = () => new Date(), plugins: readonly AnyPlugin[] = []) {
    this.db = db;
    this.clock = clock;
    this.plugins = plugins;
    createSystem(db);
    // 索引の作り方は版で変わる。新しい版で開いたときに、足りない索引を足す。
    if (this.rev) db.tx(() => createCollections(db, this.blueprint));
    this.upgrade();
  }

  /** 前の版で開いた店を、1 度だけ、いまの決まりに合わせる。店の人が決めた確認を、黙って効かなくしない。 */
  private upgrade() {
    if (this.db.all("SELECT 1 FROM meta WHERE key = 'format'").length) return;
    this.db.tx(() => {
      const next = this.rev ? liftAsks(this.blueprint) : null;
      if (next)
        this.db.all("INSERT INTO blueprints(rev,at,by,reason,body) VALUES(?,?,?,?,?)", this.rev + 1, this.clock().toISOString(), "system", "役割に付いていた確認の条件を、番頭にも効くように操作へ移した", JSON.stringify(next));
      this.db.all("INSERT INTO meta(key,value) VALUES('format','2')");
    });
    this.loaded = null;
  }

  // ---- 設計図 ----

  get rev(): number {
    return Number(this.db.all("SELECT coalesce(max(rev),0) n FROM blueprints")[0]!.n);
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
      return fail("not_found", `コレクション「${String(name)}」はありません`, "describe で、使えるコレクションを確認してください。");
    return all[name]!;
  }

  private action(name: unknown): Action {
    const all = this.blueprint.actions ?? {};
    if (typeof name !== "string" || !Object.hasOwn(all, name))
      return fail("not_found", `操作「${String(name)}」はありません`, "describe で、使える操作を確認してください。");
    return all[name]!;
  }

  // ---- 権限 ----

  role(actor: Actor): Role | null {
    const roles = this.blueprint.roles ?? {};
    return Object.hasOwn(roles, actor.role) ? roles[actor.role]! : null;
  }

  private isOwner = (actor: Actor) => actor.role === "owner" || actor.role === "system";
  private runsShop = (actor: Actor) => this.isOwner(actor) || actor.role === "banto";

  grant(actor: Actor, collection: string, verb: Verb): Grant | null {
    if (this.isOwner(actor)) return {};
    if (actor.role === "banto") return {};
    const can = this.role(actor)?.can ?? {};
    const grants = Object.hasOwn(can, collection) ? can[collection] : can["*"];
    if (grants === undefined || typeof grants === "boolean") return grants ? {} : null;
    if (grants === "read") return verb === "read" ? {} : null;
    return normalizePermission(grants[verb]);
  }

  runGrant(actor: Actor, action: string): Grant | null {
    if (this.runsShop(actor)) return {};
    const run = this.role(actor)?.run ?? {};
    return normalizePermission(Object.hasOwn(run, action) ? run[action] : run["*"]);
  }

  private need(actor: Actor, collection: string, verb: Verb): Grant {
    this.collection(collection);
    const grant = this.grant(actor, collection, verb);
    if (grant) return grant;
    // 読めない人には、コレクションがあること自体を伝えない。
    if (!this.grant(actor, collection, "read"))
      return fail("not_found", `コレクション「${collection}」はありません`, "describe で、使えるコレクションを確認してください。");
    const words = { read: "読む", create: "作る", update: "変える", delete: "消す" };
    return fail("forbidden", `「${collection}」を${words[verb]}権限がありません`, "describe で、できることを確認してください。");
  }

  /** 読める項目の名前。fields の指定がなければすべて。 */
  readable(actor: Actor, collection: string): Set<string> {
    const grant = this.grant(actor, collection, "read");
    if (!grant) return new Set();
    const all = [...Object.keys(this.collection(collection).fields), ...Object.keys(SYSTEM_FIELDS)];
    return new Set(grant.fields ? ["id", "version", ...grant.fields] : all);
  }

  /** 利用者が書いた式のための範囲。読めない項目は使えず、参照先にも権限が掛かる。 */
  private userScope(actor: Actor, collection: string, alias: string, params: Params, now: Date): Scope {
    const s: Scope = scope({
      blueprint: this.blueprint,
      params,
      now,
      row: { collection, alias },
      vars: { actor: actorVar(actor) },
      guard: (c, field) => {
        if (!this.readable(actor, c).has(field))
          fail("invalid", `${c}.${field} は使えません`, "describe で、読める項目を確認してください。");
      },
      policy: (c, a) => this.policy(actor, c, "read", a, params, now, s.state),
    });
    return s;
  }

  private policy(
    actor: Actor, collection: string, verb: Verb, alias: string, params: Params, now: Date, state?: Scope["state"],
  ): string | null {
    const grant = this.grant(actor, collection, verb);
    if (!grant) return "0";
    if (!grant.where) return null;
    return compile(
      grant.where,
      scope({
        blueprint: this.blueprint,
        params,
        now,
        row: { collection, alias },
        vars: { actor: actorVar(actor) },
        ...(state ? { state } : {}),
      }),
    );
  }

  // ---- 読む ----

  /** 式から作った SQL を実行する。値を 1 つも使わない式もある。 */
  private query(sql: string, params: Params): SqlRow[] {
    return params.values.length ? this.db.all(sql, params.json) : this.db.all(sql);
  }

  /** 式を 1 件に当てて、値を返す。レコードを見ない式なら collection は不要。 */
  private evaluate(sources: string[], make: (params: Params) => Scope, record?: { collection: string; id: string }): SqlValue[] {
    if (!sources.length) return [];
    const params = new Params();
    const s = make(params);
    const values = sources.map((source, i) => `${compile(source, s)} AS v${i}`).join(", ");
    const from = record ? ` FROM ${table(record.collection)} r WHERE r.id = ${params.add(record.id)}` : "";
    const row = this.query(`SELECT ${values}${from}`, params)[0];
    return sources.map((_, i) => row?.[`v${i}`] ?? null);
  }

  private raw(collection: string, id: unknown): Row | null {
    const r = this.db.all(`SELECT * FROM ${table(collection)} WHERE id = ?`, String(id))[0];
    return r
      ? {
          id: String(r.id),
          version: Number(r.version),
          createdAt: String(r.created_at),
          createdBy: String(r.created_by),
          updatedAt: String(r.updated_at),
          updatedBy: String(r.updated_by),
          deletedAt: r.deleted_at === null ? null : String(r.deleted_at),
          data: JSON.parse(String(r.data)) as Data,
        }
      : null;
  }

  /** 権限を掛けて読む、ただ 1 つの場所。一覧、単件、参照の展開、書き込み後の応答がすべてここを通る。 */
  private select(
    actor: Actor, collection: string, clause: (params: Params, s: Scope) => { where: string; extra?: string; order?: string }, options: { html?: boolean } = {},
  ): (Record_ & { $sort?: SqlValue[] })[] {
    const fields = this.collection(collection).fields;
    const readable = this.readable(actor, collection);
    const params = new Params();
    const now = this.clock();
    const s = this.userScope(actor, collection, "r", params, now);
    const system = Object.keys(SYSTEM_FIELDS).filter((f) => readable.has(f));
    const visible = Object.entries(fields).filter(([name]) => readable.has(name));
    const columns = [
      ...system.map((f) => `${column("r", f)} AS "${f}"`),
      ...visible.filter(([, f]) => isComputed(f)).map(([name]) => `${compile(name, s)} AS "x_${name}"`),
    ];
    const policy = this.policy(actor, collection, "read", "r", params, now, s.state);
    const { where, extra = "", order = "" } = clause(params, s);
    const rows = this.query(
      `SELECT ${columns.join(", ")}, r.data AS "$data"${extra} FROM ${table(collection)} r` +
        ` WHERE r.deleted_at IS NULL${policy ? ` AND (${policy})` : ""} AND (${where})${order}`,
      params,
    );
    return rows.map((row) => {
      const data = JSON.parse(String(row.$data)) as Data;
      const out: Record_ & { $sort?: SqlValue[] } = { id: String(row.id) };
      for (const f of system) out[f] = row[f];
      for (const [name, field] of visible) {
        const value = isComputed(field) ? fromSql(field, row[`x_${name}`]) : (data[name] ?? null);
        out[name] = options.html && field.type === "markdown" && typeof value === "string" ? toHtml(value) : value;
      }
      const keys = Object.keys(row).filter((k) => k.startsWith("$s"));
      if (keys.length) Object.defineProperty(out, "$sort", { value: keys.map((k) => row[k]!), enumerable: false });
      return out;
    });
  }

  private visible(actor: Actor, collection: string, id: string, options: { html?: boolean } = {}): Record_ | null {
    if (!this.grant(actor, collection, "read")) return null;
    return this.select(actor, collection, (p) => ({ where: `r.id = ${p.add(id)}` }), options)[0] ?? null;
  }

  private expand(actor: Actor, collection: string, records: Record_[], names: string[] | undefined) {
    const fields = this.collection(collection).fields;
    for (const name of names ?? []) {
      const field = Object.hasOwn(fields, name) ? fields[name] : undefined;
      if (field?.type !== "ref" || !this.readable(actor, collection).has(name)) {
        fail("invalid", `${name} は参照の項目ではないので、展開できません`);
        return;
      }
      const ids = [...new Set(records.flatMap((r) => (r[name] ?? []) as string | string[]))];
      const found = new Map(
        ids.length && this.grant(actor, field.to, "read")
          ? this.select(actor, field.to, (p) => ({ where: `r.id IN (SELECT value FROM ${p.each(ids)})` })).map((r) => [r.id, r])
          : [],
      );
      // 見えない相手は、いないものとして返す。
      for (const r of records) {
        const value = r[name];
        r[name] = Array.isArray(value)
          ? value.map((id) => found.get(id)).filter(Boolean)
          : value == null ? null : (found.get(value as string) ?? null);
      }
    }
  }

  find(actor: Actor, input: Data) {
    const { collection, where, search, expand, html } = input as {
      collection: string; where?: string; search?: string; expand?: string[]; html?: boolean;
    };
    this.need(actor, collection, "read");
    const limit = Math.min(Math.max(1, Number(input.limit ?? PAGE)), PAGE_MAX);
    const def = this.collection(collection);
    const readable = this.readable(actor, collection);
    const sort = ((input.sort as string | undefined) ?? def.sort ?? "-createdAt")
      .split(",").map((k) => k.trim()).filter(Boolean)
      .map((key) => ({ name: key.replace(/^-/, ""), desc: key.startsWith("-") }));
    if (!sort.some((k) => k.name === "id")) sort.push({ name: "id", desc: sort.at(-1)?.desc ?? false });
    const after = input.cursor === undefined ? null : readCursor(String(input.cursor), sort.length);

    const rows = this.select(
      actor, collection,
      (p, s) => {
        // 並び順の既定値は設計図のもの。利用者の指定だけを、読める項目に限る。
        const { guard: _, ...trusted } = s;
        const keys = sort.map((k) => compile(k.name, input.sort === undefined ? trusted : s));
        const conditions = ["1"];
        if (where) conditions.push(`(${compile(where, s)})`);
        if (search) {
          const texts = Object.entries(def.fields).filter(
            ([name, f]) => readable.has(name) && ["text", "markdown", "select"].includes(f.type),
          );
          const needle = `lower(${p.add(search)})`;
          conditions.push(`(${texts.map(([name]) => `instr(lower(${column("r", name)}),${needle}) > 0`).join(" OR ") || "0"})`);
        }
        if (after) {
          const clauses = keys.map((key, i) => {
            const same = keys.slice(0, i).map((k, j) => `${k} IS ${p.add(after[j])}`);
            const v = after[i];
            // SQLite では null がいちばん小さい。
            const beyond = sort[i]!.desc
              ? v === null ? "0" : `(${key} < ${p.add(v)} OR ${key} IS NULL)`
              : v === null ? `${key} IS NOT NULL` : `${key} > ${p.add(v)}`;
            return `(${[...same, beyond].join(" AND ")})`;
          });
          conditions.push(`(${clauses.join(" OR ")})`);
        }
        const order = keys.map((k, i) => `${k} ${sort[i]!.desc ? "DESC" : "ASC"}`).join(", ");
        const extra = keys.map((k, i) => `, ${k} AS "$s${i}"`).join("");
        return { where: conditions.join(" AND "), extra, order: ` ORDER BY ${order} LIMIT ${limit + 1}` };
      },
      { html: html === true },
    );
    const more = rows.length > limit;
    const records = rows.slice(0, limit);
    const cursor = more ? writeCursor(records.at(-1)!.$sort!) : null;
    this.expand(actor, collection, records, expand);
    return { records: records as Record_[], next: cursor, ...(html ? { html: this.htmlFields(actor, collection) } : {}) };
  }

  get(actor: Actor, input: Data) {
    const { collection, id, expand, html } = input as { collection: string; id: string; expand?: string[]; html?: boolean };
    this.need(actor, collection, "read");
    const found = this.visible(actor, collection, id, { html: html === true });
    if (!found) return fail("not_found", `${collection} に「${id}」は見つかりません`);
    this.expand(actor, collection, [found], expand);
    return { record: found, ...(html ? { html: this.htmlFields(actor, collection) } : {}) };
  }

  /** html を頼まれたとき、HTML に直した項目の名前。ほかの項目は、ただの文字として扱ってもらう。 */
  private htmlFields(actor: Actor, collection: string) {
    const readable = this.readable(actor, collection);
    return Object.entries(this.collection(collection).fields).filter(([n, f]) => f.type === "markdown" && readable.has(n)).map(([n]) => n);
  }

  summarize(actor: Actor, input: Data) {
    const { collection, where } = input as { collection: string; where?: string };
    this.need(actor, collection, "read");
    const groups = [input.group ?? []].flat() as string[];
    const measures = (input.measures as Record<string, string> | undefined) ?? { count: "count()" };
    const params = new Params();
    const now = this.clock();
    const s = this.userScope(actor, collection, "r", params, now);
    const names = [...groups, ...Object.keys(measures)];
    const columns = [
      ...groups.map((g, i) => `${compile(g, s)} AS g${i}`),
      ...Object.values(measures).map((m, i) => {
        const call = /^\s*(count|sum|avg|min|max)\s*\(([\s\S]*)\)\s*$/.exec(String(m));
        if (!call || (!call[2]!.trim() && call[1] !== "count"))
          return fail("invalid", `集計「${m}」を読めません`, "count(), sum(amount), avg(price * qty) のように書きます。");
        const inner = call[2]!.trim();
        return `${call[1]}(${inner ? compile(inner, s) : "*"}) AS m${i}`;
      }),
    ];
    const policy = this.policy(actor, collection, "read", "r", params, now, s.state);
    const filter = where ? ` AND (${compile(where, s)})` : "";
    const sort = String(input.sort ?? "");
    const wanted = names.indexOf(sort.replace(/^-/, ""));
    if (sort && wanted < 0) fail("invalid", `並べ替えに使えるのは ${names.join(", ")} です`);
    const rows = this.query(
      `SELECT ${columns.join(", ")} FROM ${table(collection)} r WHERE r.deleted_at IS NULL${policy ? ` AND (${policy})` : ""}${filter}` +
        (groups.length ? ` GROUP BY ${groups.map((_, i) => i + 1).join(",")}` : "") +
        (names.length && (groups.length || sort) ? ` ORDER BY ${sort ? `${wanted + 1}${sort.startsWith("-") ? " DESC" : ""}` : "1"}` : "") +
        ` LIMIT 1000`,
      params,
    );
    return { rows: rows.map((row) => Object.fromEntries(Object.values(row).map((v, i) => [names[i]!, v]))) };
  }

  // ---- 書く: 取引の枠 ----

  /**
   * すべての書き込みの入口。fn の中で起きたことを、確定するか、下見だけして戻すか、伺いに回す。
   */
  write(actor: Actor, op: string, input: Data, options: WriteOptions, fn: (tx: Tx) => Data): Data {
    this.countWrite(actor, op);
    const key = options.requestId;
    const hash = key ? sha256(canonical([op, input])) : "";
    if (key && !options.preview) {
      const known = this.db.all("SELECT hash, response FROM requests WHERE actor = ? AND id = ?", actor.id, key)[0];
      if (known) {
        if (known.hash !== hash)
          fail("conflict", "同じ requestId が、違う内容ですでに使われています", "新しい依頼には、新しい requestId を付けてください。");
        return JSON.parse(String(known.response)) as Data;
      }
    }
    const remember = (response: Data) => {
      if (key)
        this.db.all("INSERT INTO requests(actor,id,hash,response,at) VALUES(?,?,?,?,?)", actor.id, key, hash, JSON.stringify(response), this.clock().toISOString());
    };
    const begin = (approver: string | null = null): Tx => ({
      id: newId("tx", this.clock().getTime()),
      now: this.clock(),
      actor,
      op,
      reason: options.reason ?? null,
      approver,
      entries: [], asks: [], subjects: new Set(), created: new Set(), events: [], notes: [],
    });
    try {
      return this.db.tx(() => {
        const tx = begin();
        const result = fn(tx);
        this.settle(tx);
        if (options.preview || tx.asks.length) throw new Rollback(tx);
        const response = tx.entries.length || tx.notes.length ? { ...result, tx: tx.id } : result;
        this.commit(tx);
        remember(response);
        return response;
      });
    } catch (e) {
      // 戻した取引の中で読んだ設計図を、覚えたままにしない。
      this.loaded = null;
      if (!(e instanceof Rollback)) throw e;
      const { tx } = e;
      const changes = this.previewOf(tx);
      if (options.preview)
        return {
          preview: true,
          ...(tx.asks.length ? { needsApproval: tx.asks } : {}),
          changes: this.runsShop(actor) ? changes : changes.map((c) => this.previewFor(actor, c)),
        };
      return this.db.tx(() => {
        const id = newId("ask", tx.now.getTime());
        const basis = { now: tx.now.toISOString(), entries: tx.entries, rev: this.rev };
        const { origin: _, ...who } = actor;
        this.db.all(
          "INSERT INTO asks(id,at,actor,op,subject,input,reason,why,preview,basis,state) VALUES(?,?,?,?,?,?,?,?,?,?,'waiting')",
          id, tx.now.toISOString(), JSON.stringify(who), op, JSON.stringify([...tx.subjects]), JSON.stringify(input),
          tx.reason, JSON.stringify(tx.asks), JSON.stringify(changes), JSON.stringify(basis),
        );
        this.enqueue({ ...tx, events: [{ event: "ask.create" }] }, { id, url: `${this.base}/ask/${id}`, title: this.opName(op), reason: tx.reason });
        const response = {
          asked: { id, why: tx.asks },
          message: "まだ何も変えていません。人の承認を待っています。承認されると、この内容で実行されます。",
        };
        remember(response);
        return response;
      });
    }
  }

  private countWrite(actor: Actor, op = "") {
    const own = this.role(actor)?.limit;
    const agent = actor.kind === "agent";
    const limit = own ?? (actor.kind === "public" ? PUBLIC_LIMIT : agent ? (this.blueprint.agentLimit ?? AGENT_LIMIT) : undefined);
    const rule = limit ? parseLimit(limit) : null;
    if (!rule) return;
    // 設計図の変更だけは別に数える。止まった後でも、上限を変える依頼は出せるように。
    const key = `${actor.id}:${agent && op === "apply" ? "apply" : (actor.origin ?? "")}`;
    const now = this.clock().getTime();
    const row = this.db.all(
      `INSERT INTO rates(key,since,count) VALUES(?1,?2,1) ON CONFLICT(key) DO UPDATE SET
        count = CASE WHEN since <= ?2 - ?3 THEN 1 ELSE count + 1 END, since = CASE WHEN since <= ?2 - ?3 THEN ?2 ELSE since END
       RETURNING count, since`,
      key, now, rule.ms,
    )[0]!;
    if (Number(row.count) > rule.count) {
      const wait = Math.ceil((Number(row.since) + rule.ms - now) / 1000);
      fail("too_many", `書き込みは ${limit} までです`, `${wait} 秒後にやり直してください。${agent ? "同じことを繰り返していないか、人に確かめてください。たくさん作るときは、records で 1 度に 500 件まで送れます。" : ""}`);
    }
  }

  /** 伺いに見せる変化。変わった項目だけを、前と後で並べる。 */
  private previewOf(tx: Tx): Data[] {
    return [
      ...tx.notes,
      ...tx.entries.map((e) => {
        const names = [...new Set([...Object.keys(e.before ?? {}), ...Object.keys(e.after ?? {})])];
        const changed = names.filter((n) => canonical(e.before?.[n] ?? null) !== canonical(e.after?.[n] ?? null));
        const pick = (d: Data | null) => (d ? Object.fromEntries(changed.map((n) => [n, d[n] ?? null])) : null);
        return {
          collection: e.collection,
          record: e.record,
          kind: !e.before ? "create" : !e.after ? "delete" : "update",
          title: this.titleOf(e.collection, e.after ?? e.before ?? {}),
          before: pick(e.before),
          after: pick(e.after),
        };
      }),
    ];
  }

  private previewFor(actor: Actor, change: Data): Data {
    if (!change.collection) return change;
    const readable = this.readable(actor, change.collection as string);
    const pick = (d: unknown) =>
      d ? Object.fromEntries(Object.entries(d as Data).filter(([name]) => readable.has(name))) : null;
    const { title: _, ...rest } = change;
    return { ...rest, before: pick(change.before), after: pick(change.after) };
  }

  /** 変化の中に出てくる参照の id に、人が読める名前を付ける。id だけでは、認めてよいか判断できない。 */
  private namesIn(changes: Data[]): Record<string, string> {
    const names: Record<string, string> = {};
    const look = (fields: Record<string, Field>, data: Data) => {
      for (const [name, value] of Object.entries(data)) {
        const field = fields[name];
        if (field?.type === "list" && Array.isArray(value)) for (const item of value) look(field.fields, item as Data);
        if (field?.type !== "ref" || !this.blueprint.collections[field.to]) continue;
        for (const id of [value ?? []].flat() as string[]) {
          const row = names[id] === undefined ? this.raw(field.to, id) : null;
          if (row) names[id] = this.titleOf(field.to, row.data) || id;
        }
      }
    };
    for (const c of changes)
      for (const side of [c.before, c.after])
        if (side && typeof c.collection === "string") look(this.blueprint.collections[c.collection]?.fields ?? {}, side as Data);
    return names;
  }

  titleOf(collection: string, data: Data): string {
    const fields = this.blueprint.collections[collection]?.fields ?? {};
    const name = Object.keys(fields).find((n) => fields[n]!.type === "text" && typeof data[n] === "string" && data[n]);
    return name ? String(data[name]).slice(0, 80) : "";
  }

  // ---- 書く: 1 件 ----

  private put(tx: Tx, collection: string, id: string, before: Row | null, after: Data | null): number {
    const live = before && !before.deletedAt ? before.data : null;
    const version = (before?.version ?? 0) + 1;
    const at = tx.now.toISOString();
    this.db.all(
      `INSERT INTO ${table(collection)}(id,version,created_at,created_by,updated_at,updated_by,deleted_at,data) VALUES(?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET version=excluded.version, updated_at=excluded.updated_at,
         updated_by=excluded.updated_by, deleted_at=excluded.deleted_at, data=excluded.data`,
      id, version, at, tx.actor.id, at, tx.actor.id, after ? null : at, JSON.stringify(after ?? before?.data ?? {}),
    );
    if (!before) tx.created.add(id);
    tx.entries.push({ collection, record: id, version, before: live, after });
    tx.subjects.add(collection);
    tx.events.push({ event: `${collection}.${!live ? "create" : !after ? "delete" : "update"}`, collection, record: id });

    const linked = new Set(this.db.all("DELETE FROM links WHERE collection = ? AND record = ? RETURNING field, file", collection, id).map((l) => `${l.field}/${l.file}`));
    if (after)
      for (const { field, file, inText } of this.filesIn(collection, after)) {
        // 本文に番号を書くだけで、見えないはずのファイルを公開できてはいけない。
        if (inText && !linked.has(`${field}/${file}`) && !(this.db.all("SELECT 1 FROM files WHERE id = ?", file).length && this.canOpen(tx.actor, file))) continue;
        this.db.all("INSERT OR IGNORE INTO links(collection,record,field,file) VALUES(?,?,?,?)", collection, id, field, file);
        this.db.all("UPDATE files SET used = 1 WHERE id = ? AND used IS NULL", file);
      }
    return version;
  }

  /** レコードが載せているファイル。file の項目と、Markdown の本文に書いた /files/<id>。 */
  private filesIn(collection: string, data: Data) {
    return Object.entries(this.blueprint.collections[collection]?.fields ?? {}).flatMap(([field, def]) =>
      def.type === "file" ? ([data[field] ?? []].flat() as string[]).map((file) => ({ field, file: String(file), inText: false }))
      : def.type === "markdown" && typeof data[field] === "string" ? [...data[field].matchAll(/\/files\/(file_\w+)/g)].map((m) => ({ field, file: m[1]!, inText: true }))
      : []);
  }

  private lookup(actor: Actor | null): Lookup {
    const exists = (sql: string, ...params: SqlValue[]) => this.db.all(sql, ...params).length > 0;
    return {
      zone: this.zone,
      record: (to, id) =>
        actor && !this.runsShop(actor)
          ? this.visible(actor, to, id) !== null
          : exists(`SELECT 1 FROM ${table(to)} WHERE id = ? AND deleted_at IS NULL`, id),
      member: (id) => exists("SELECT 1 FROM members WHERE id = ?", id),
      file: (id, accept) => {
        const file = this.db.all("SELECT type, name, by FROM files WHERE id = ? AND gone = 0", id)[0];
        if (!file || (actor && !this.canOpen(actor, id))) return `ファイル「${id}」は見つかりません`;
        const type = String(file.type);
        const ok = !accept?.length || accept.some((a) =>
          a.startsWith(".") ? String(file.name).toLowerCase().endsWith(a.toLowerCase())
          : a.endsWith("/*") ? type.startsWith(a.slice(0, -1)) : a === type);
        return ok ? null : `受け付けるのは ${accept!.join(", ")} です（${type}）`;
      },
    };
  }

  private checked(fields: Record<string, Field>, data: Data, look: Lookup, what: string): Data {
    const problems: Problem[] = [];
    const clean = checkRecord(fields, data, look, problems);
    if (problems.length)
      fail("invalid", `${what}（${problems.slice(0, 3).map((p) => `${fields[p.field]?.label ?? p.field}: ${p.message}`).join(" / ")}）`, "details の項目を直してください。", problems);
    return clean;
  }

  /**
   * 送られた項目だけを検査して重ねる。触っていない項目は、参照先が見えない人の更新でもそのまま通る。
   * 設計図から消えた項目の値も、見せないだけで捨てない。
   */
  private store(tx: Tx, collection: string, before: Row, changes: Data, look: Lookup): number {
    const fields = Object.fromEntries(
      Object.entries(this.collection(collection).fields).map(([name, f]) => [name, name in changes ? f : ({ ...f, required: false } as Field)]),
    );
    const clean = this.checked(fields, changes, look, "変更できません");
    return this.put(tx, collection, before.id, before, { ...before.data, ...clean });
  }

  private withDefaults(tx: Tx, fields: Record<string, Field>, data: Data): Data {
    const out = { ...data };
    const make = (params: Params) =>
      scope({ blueprint: this.blueprint, params, now: tx.now, vars: { actor: actorVar(tx.actor) } });
    for (const [name, field] of Object.entries(fields)) {
      if (out[name] !== undefined || field.default === undefined) continue;
      out[name] = isExpression(field.default)
        ? fromSql(field, this.evaluate([field.default.slice(1)], make)[0])
        : field.default;
    }
    return out;
  }

  /** 利用者が直接書ける項目かどうか。 */
  private writable(actor: Actor, collection: string, grant: Grant, data: Data) {
    const fields = this.collection(collection).fields;
    const readable = this.readable(actor, collection);
    for (const name of Object.keys(data)) {
      const field = Object.hasOwn(fields, name) ? fields[name] : undefined;
      const hidden = grant.fields ? !grant.fields.includes(name) : !this.runsShop(actor) && field && readable.size > 0 && !readable.has(name);
      if (hidden)
        fail("forbidden", `${name} は書けません`, grant.fields ? `書ける項目: ${grant.fields.join(", ")}` : undefined);
      if (field?.locked) {
        const actions = Object.entries(this.blueprint.actions ?? {})
          .filter(([a, def]) => def.on === collection && this.runGrant(actor, a) && def.steps.some((s) => !s.create && !s.update && s.set && name in s.set))
          .map(([a]) => a);
        fail("forbidden", `${name} は直接変えられません。操作で変えます`, actions.length ? `使える操作: ${actions.join(", ")}` : undefined);
      }
    }
  }

  /** 行の条件と伺いの条件を、変えた後の姿に当てる。 */
  private enforce(tx: Tx, collection: string, id: string, verb: Verb, grant: Grant) {
    const make = (params: Params) =>
      scope({ blueprint: this.blueprint, params, now: tx.now, row: { collection, alias: "r" }, vars: { actor: actorVar(tx.actor) } });
    if (grant.where && this.evaluate([grant.where], make, { collection, id })[0] !== 1) {
      if (verb === "create") fail("forbidden", `この内容の ${collection} を作る権限がありません`);
      fail("not_found", `${collection} に「${id}」は見つかりません`);
    }
    this.maybeAsk(tx, grant, `${collection} の${{ read: "閲覧", create: "作成", update: "変更", delete: "削除" }[verb]}`, make, { collection, id });
  }

  private maybeAsk(tx: Tx, grant: Grant, what: string, make: (p: Params) => Scope, record?: { collection: string; id: string }) {
    if (!grant.ask || tx.approver) return;
    // 条件が計算できないときは、通さずに人へ回す。
    if (typeof grant.ask === "string") {
      const answer = this.evaluate([grant.ask], make, record)[0];
      if (answer === 0) return;
      tx.asks.push(`${what}（${grant.ask}）`);
    } else tx.asks.push(what);
  }

  private createOne(tx: Tx, collection: string, data: Data): string {
    const grant = this.need(tx.actor, collection, "create");
    this.writable(tx.actor, collection, grant, data);
    const fields = this.collection(collection).fields;
    const look = this.lookup(tx.actor);
    const clean = this.checked(fields, this.withDefaults(tx, fields, data), look, "作成できません");
    const id = newId(collection.slice(0, 4).replace(/_/g, ""), tx.now.getTime());
    this.put(tx, collection, id, null, clean);
    this.enforce(tx, collection, id, "create", grant);
    return id;
  }

  /** 書いた後の姿を返す。読む権限がない人（公開フォームなど）には、id だけを返す。 */
  private after(actor: Actor, collection: string, id: string): Record_ {
    return this.visible(actor, collection, id) ?? { id };
  }

  create(actor: Actor, input: Data, options: WriteOptions) {
    const { collection, data, records } = input as { collection: string; data?: Data; records?: Data[] };
    if (!data === !records) fail("invalid", "data か records の、どちらか 1 つが必要です");
    if (records && (!records.length || records.length > PAGE_MAX)) fail("invalid", `records は 1〜${PAGE_MAX} 件です`);
    return this.write(actor, "create", input, options, (tx) => {
      if (data) return { record: this.after(actor, collection, this.createOne(tx, collection, data)) };
      const ids = records!.map((r, i) => {
        try {
          return this.createOne(tx, collection, r);
        } catch (e) {
          if (e instanceof BantoError) return fail(e.code, `${i + 1} 件目: ${e.message}`, `${e.hint ?? ""}1 件も保存していません。`, e.details);
          throw e;
        }
      });
      return { created: ids.length, ids };
    });
  }

  /** 変えたり消したりする 1 件を、権限を確かめて取り出す。 */
  private target(tx: Tx, collection: string, id: string, version: unknown, grant: Grant): Row {
    const row = this.raw(collection, id);
    const make = (params: Params) =>
      scope({ blueprint: this.blueprint, params, now: tx.now, row: { collection, alias: "r" }, vars: { actor: actorVar(tx.actor) } });
    if (!row || row.deletedAt || (grant.where && this.evaluate([grant.where], make, { collection, id })[0] !== 1))
      return fail("not_found", `${collection} に「${id}」は見つかりません`);
    if (version !== undefined && version !== row.version)
      fail("conflict", `読んだ後に変わっています（いまの version は ${row.version}）`, "get で読み直し、変更を見直してから送ってください。");
    return row;
  }

  update(actor: Actor, input: Data, options: WriteOptions) {
    const { collection, id, version, data } = input as { collection: string; id: string; version?: number; data: Data };
    return this.write(actor, "update", input, options, (tx) => {
      const grant = this.need(actor, collection, "update");
      const row = this.target(tx, collection, id, version, grant);
      this.writable(actor, collection, grant, data);
      this.store(tx, collection, row, data, this.lookup(actor));
      this.enforce(tx, collection, id, "update", grant);
      return { record: this.after(actor, collection, id) };
    });
  }

  delete(actor: Actor, input: Data, options: WriteOptions) {
    const { collection, id, version } = input as { collection: string; id: string; version?: number };
    return this.write(actor, "delete", input, options, (tx) => {
      const grant = this.need(actor, collection, "delete");
      const row = this.target(tx, collection, id, version, grant);
      this.enforce(tx, collection, id, "delete", grant);
      this.put(tx, collection, id, row, null);
      return { deleted: id };
    });
  }

  // ---- 書く: 操作 ----

  run(actor: Actor, input: Data, options: WriteOptions) {
    const { action, id, version } = input as { action: string; id?: string; version?: number };
    return this.write(actor, `run.${action}`, input, options, (tx) => {
      const grant = this.runGrant(actor, action);
      if (!grant) return fail("not_found", `操作「${action}」はありません`, "describe で、使える操作を確認してください。");
      return this.perform(tx, action, grant, id, version, (input.input as Data | undefined) ?? {});
    });
  }

  private perform(tx: Tx, name: string, grant: Grant, id: string | undefined, version: unknown, given: Data): Data {
    const action = this.action(name);
    tx.subjects.add(name);
    const fields = action.input ?? {};
    const input = this.checked(fields, this.withDefaults(tx, fields, given), { ...this.lookup(tx.actor), record: this.lookup(null).record! }, "入力が正しくありません");
    const vars: Record<string, Var> = {
      actor: actorVar(tx.actor),
      input: { kind: "value", value: input, fields },
    };
    const on = action.on;
    let record: { collection: string; id: string } | undefined;
    if (on) {
      if (!id) return fail("invalid", `操作「${name}」には、対象の ${on} の id が必要です`);
      // 行の条件は input も見られるので、target() には渡さず、ここで当てる。
      this.target(tx, on, id, version, {});
      record = { collection: on, id };
      vars.target = { kind: "row", collection: on, id };
    } else if (id !== undefined) fail("invalid", `操作「${name}」は、対象を取りません`);
    const make = (extra: Record<string, Var> = {}, row = on) => (params: Params) =>
      scope({
        blueprint: this.blueprint, params, now: tx.now, vars: { ...vars, ...extra },
        ...(row ? { row: { collection: row, alias: "r" } } : {}),
      });
    if (grant.where && this.evaluate([grant.where], make(), record)[0] !== 1)
      return fail("not_found", `${on} に「${id}」は見つかりません`);
    for (const rule of action.require ?? [])
      if (this.evaluate([rule.check], make(), record)[0] !== 1) fail("refused", rule.message, `条件: ${rule.check}`);
    this.maybeAsk(tx, grant, action.label ?? name, make(), record);
    // 操作そのものに付いた承認の条件は、番頭にも効く。自分で承認できる人が行うなら、改めて聞かない。
    if (action.ask && tx.actor.kind !== "system" && !this.approves(tx.actor, [name]))
      this.maybeAsk(tx, { ask: action.ask }, action.label ?? name, make(), record);

    const made: Record<string, Data> = {};
    action.steps.forEach((step, i) => {
      const items = step.each ? ((input[step.each.slice(6)] as Data[] | null) ?? []) : [null];
      for (const item of items) {
        const extra: Record<string, Var> = item
          ? { item: { kind: "value", value: item, fields: (fields[step.each!.slice(6)] as Field & { type: "list" }).fields } }
          : {};
        if (step.if && this.evaluate([step.if], make(extra), record)[0] !== 1) continue;
        this.step(tx, step, i, record, make, extra, (as, collection, created) => {
          vars[as] = { kind: "row", collection, id: created };
          made[as] = { collection, id: created };
        });
      }
    });
    tx.events.push({ event: `run.${name}`, ...(record ? { collection: record.collection, record: record.id } : {}) });
    return {
      done: name,
      ...(record ? { record: this.after(tx.actor, record.collection, record.id) } : {}),
      ...(Object.keys(made).length ? { made } : {}),
    };
  }

  private step(
    tx: Tx, step: Step, index: number, target: { collection: string; id: string } | undefined,
    make: (extra: Record<string, Var>, row?: string) => (params: Params) => Scope,
    extra: Record<string, Var>, name: (as: string, collection: string, id: string) => void,
  ) {
    // 手順の中の更新は、設計図を書いた人の権限で行う。押した人の権限で見えない相手も扱える。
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
      const fields = this.collection(step.create).fields;
      const data = this.checked(fields, this.withDefaults(tx, fields, values(step.create, set)), look, `手順 ${index + 1} の ${step.create}`);
      const id = newId(step.create.slice(0, 4).replace(/_/g, ""), tx.now.getTime());
      this.put(tx, step.create, id, null, data);
      if (step.as) name(step.as, step.create, id);
      return;
    }
    const other = step.update ?? (typeof step.delete === "string" ? step.delete : undefined);
    let targets = target ? [target] : [];
    if (other) {
      const params = new Params();
      const where = compile(step.where!, make(extra, other)(params));
      const ids = this.query(
        `SELECT r.id FROM ${table(other)} r WHERE r.deleted_at IS NULL AND (${where}) ORDER BY r.created_at, r.id LIMIT ${STEP_MAX + 1}`,
        params,
      );
      if (ids.length > STEP_MAX) fail("too_large", `1 つの手順で変えられるのは ${STEP_MAX} 件までです`);
      targets = ids.map((r) => ({ collection: other, id: String(r.id) }));
    }
    for (const t of targets) {
      const row = this.raw(t.collection, t.id);
      if (!row || row.deletedAt) continue;
      if (step.delete) this.put(tx, t.collection, t.id, row, null);
      else this.store(tx, t.collection, row, values(t.collection, set, t), look);
    }
  }

  // ---- 確定の前の検査 ----

  /**
   * 取引の終わりの姿で、決まりを確かめる。途中の姿は問わない。
   * 書いた 1 件だけでなく、それを集計している親（予約に対する開催回など）も調べるので、定員や在庫も同じ仕組みで守れる。
   */
  private settle(tx: Tx) {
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
          if (field.type === "rollup" && field.from === collection) visit(name, data[field.via]);
    };
    for (const e of tx.entries) {
      if (!all[e.collection]) continue;
      visit(e.collection, e.record);
      parents(e.collection, e.before);
      parents(e.collection, e.after);
    }
    this.askForRows(tx);
    for (let i = 0; i < queue.length; i++) {
      const { collection, id } = queue[i]!;
      const row = this.raw(collection, id);
      if (!row) continue;
      if (row.deletedAt) {
        this.assertUnreferenced(collection, id);
        continue;
      }
      parents(collection, row.data);
      const def = all[collection]!;
      const rules = def.rules ?? [];
      const answers = this.evaluate(
        rules.map((r) => r.check),
        (params) => scope({ blueprint: this.blueprint, params, now: tx.now, row: { collection, alias: "r" } }),
        { collection, id },
      );
      answers.forEach((answer, n) => {
        if (answer !== 1)
          fail("refused", rules[n]!.message, `${collection} の決まり: ${rules[n]!.check}。何も保存していません。`);
      });
      const uniques = [
        ...Object.entries(def.fields).filter(([, f]) => f.unique).map(([name]) => [name]),
        ...(def.unique ?? []),
      ];
      for (const set of uniques) {
        const values = set.map((name) => row.data[name] ?? null);
        if (values.some((v) => v === null || v === "")) continue;
        const params = new Params();
        const where = set.map((name, n) => `${column("r", name)} IS ${params.add(sqlScalar(values[n]))}`).join(" AND ");
        const clash = this.query(
          `SELECT 1 FROM ${table(collection)} r WHERE r.deleted_at IS NULL AND ${where} AND r.id != ${params.add(id)} LIMIT 1`, params);
        if (clash.length) fail("refused", `${set.join(" と ")} が同じ ${collection} が、すでにあります`, "別の値にしてください。");
      }
    }
  }

  private assertUnreferenced(collection: string, id: string) {
    for (const [name, c] of Object.entries(this.blueprint.collections))
      for (const [field, def] of Object.entries(c.fields)) {
        if (def.type !== "ref" || def.to !== collection) continue;
        const match = def.multiple
          ? `EXISTS(SELECT 1 FROM json_each(coalesce(${column("r", field)},'[]')) j WHERE j.value = ?)`
          : `${column("r", field)} = ?`;
        const count = Number(this.db.all(`SELECT count(*) n FROM ${table(name)} r WHERE r.deleted_at IS NULL AND ${match}`, id)[0]!.n);
        if (count) fail("refused", `${name} の ${count} 件が使っているので、消せません`, `先に ${name} の ${field} を付け替えるか、消してください。`);
      }
  }

  /** 台帳に付いた確認。どの操作を通っても、最後に変わった 1 件ずつに当てるので、抜け道がない。 */
  private askForRows(tx: Tx) {
    if (tx.approver || tx.actor.kind === "system") return;
    const net = new Map<string, Entry>();
    for (const e of tx.entries) {
      const key = `${e.collection}/${e.record}`;
      net.set(key, { ...e, before: net.has(key) ? net.get(key)!.before : e.before });
    }
    const asked = new Set<string>();
    for (const { collection, record, before, after } of net.values()) {
      const def = this.blueprint.collections[collection];
      if (!def?.ask || (!before && !after)) continue;
      const verb = !before ? "create" : !after ? "delete" : "update";
      const ask = def.ask[verb];
      if (!ask || asked.has(`${collection}.${verb}`) || this.approves(tx.actor, [collection])) continue;
      const count = tx.asks.length;
      this.maybeAsk(tx, { ask }, `${def.label ?? collection}の${this.opName(verb)}`, (params) =>
        scope({ blueprint: this.blueprint, params, now: tx.now, row: { collection, alias: "r" }, vars: { actor: actorVar(tx.actor), before: beforeVar(def, before) } }), { collection, id: record });
      if (tx.asks.length > count) asked.add(`${collection}.${verb}`);
    }
  }

  private commit(tx: Tx) {
    const at = tx.now.toISOString();
    const log = (e: Partial<Entry> & { after?: unknown }) =>
      this.db.all(
        "INSERT INTO journal(tx,at,actor,approver,op,collection,record,version,before,after,reason,agent,proof) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
        tx.id, at, tx.actor.id, tx.approver, tx.op, e.collection ?? null, e.record ?? null, e.version ?? null,
        e.before ? JSON.stringify(e.before) : null, e.after ? JSON.stringify(e.after) : null, tx.reason, tx.actor.kind === "agent" ? 1 : null, tx.proof ?? null,
      );
    for (const note of tx.notes) log({ after: note });
    for (const entry of tx.entries) log(entry);
    this.enqueue(tx);
  }

  // ---- 伺い ----

  private readAsk(id: string): AskRow | null {
    const r = this.db.all("SELECT * FROM asks WHERE id = ?", id)[0];
    if (!r) return null;
    const json = (v: SqlValue | undefined) => (v == null ? null : JSON.parse(String(v)));
    return {
      id: String(r.id), at: String(r.at), actor: json(r.actor), op: String(r.op), subject: json(r.subject),
      input: json(r.input), reason: r.reason as string | null, why: json(r.why), preview: json(r.preview),
      basis: json(r.basis), state: String(r.state), decidedBy: r.decided_by as string | null,
      decidedAt: r.decided_at as string | null, proof: r.proof as string | null, note: r.note as string | null, result: json(r.result),
    };
  }

  /**
   * 認めてよい人か。AI は、どんな役割でも認められない。
   * 自分の依頼を自分で認めることもできない。ただし、自分の AI が代わりに出した依頼は、本人が認めてよい。
   */
  private mayDecide(actor: Actor, ask: AskRow): boolean {
    if (actor.role !== "owner" && ask.actor.id === actor.id && ask.actor.kind === "person") return false;
    return this.approves(actor, ask.subject);
  }

  private approves(actor: Actor, subject: string[]): boolean {
    if (actor.kind !== "person") return false;
    if (actor.role === "owner") return true;
    const approve = this.role(actor)?.approve;
    return approve === true || (Array.isArray(approve) && subject.length > 0 && subject.every((s) => approve.includes(s)));
  }

  /** 承認のページに出す 1 件。person がなければ、頼んだ側に見せてよい範囲だけを返し、隠した分があることを伝える。 */
  slip(id: string, person: Actor | null) {
    const ask = this.readAsk(id);
    if (!ask) return failTo("noAsk", "not_found", "この伺いは見つかりません");
    const full = person !== null && this.mayDecide(person, ask);
    if (person && !full) return failTo("notYours", "forbidden", "この伺いは、あなたには決められません");
    const by = ask.actor.kind === "public" ? ask.actor : (this.member(ask.actor.id, ask.actor.kind) ?? ask.actor);
    const seen = full || this.runsShop({ ...by, role: ask.actor.role }) ? ask.preview : ask.preview.map((c) => this.previewFor(by, c));
    const bp = this.blueprint;
    const words: Record<string, { label: string; fields: Record<string, { label: string; type: string; labels?: Record<string, string> }> }> = {};
    for (const c of ask.preview) {
      const def = bp.collections[String(c.collection)];
      if (def) words[String(c.collection)] = { label: def.label ?? String(c.collection), fields: Object.fromEntries(Object.entries(def.fields).map(([n, f]) => [n, { label: f.label ?? n, type: f.type, ...(f.type === "select" && f.labels ? { labels: f.labels } : {}) }])) };
    }
    const hidden = !full && canonical(seen) !== canonical(ask.preview);
    return {
      id: ask.id, state: ask.state, at: ask.at, reason: ask.reason,
      ...(ask.op.startsWith("run.") ? { action: this.opName(ask.op) } : {}),
      by: { name: ask.actor.name, kind: ask.actor.kind }, shop: { name: bp.name, timezone: this.zone },
      op: ask.op, why: ask.why, now: ask.basis.now, target: ask.input.id as string | undefined,
      ...(ask.op.startsWith("run.") && !hidden ? { given: { input: (ask.input.input as Data | undefined) ?? {}, fields: bp.actions?.[ask.op.slice(4)]?.input ?? {} } } : {}),
      ...(ask.state === "waiting" ? { changes: seen, names: this.namesIn(seen), words } : {}),
      ...(ask.state === "waiting" && ask.op === "apply" ? { designs: this.designs(ask.input) } : {}),
      ...(ask.state === "waiting" && ask.actor.connection && this.sessionMs && !this.sessionOf(ask.actor.connection) ? { session: this.sessionText } : {}),
      hidden,
      ...(ask.state === "failed" ? { problem: ((ask.result as Data).error as Data).message } : {}),
    };
  }

  /** The blueprint now and after the change, so that conditions can be put into words with the labels of their fields. */
  private designs(input: Data): Blueprint[] {
    try {
      return [this.blueprint, this.next(input)];
    } catch {
      return [this.blueprint]; // It can no longer be applied as it is. Approving will say why.
    }
  }

  private opName(op: string): string {
    if (op.startsWith("run.")) return this.blueprint.actions?.[op.slice(4)]?.label ?? op.slice(4);
    return { create: "作成", update: "変更", delete: "削除", undo: "取り消し", purge: "完全に消去", apply: "設計図の変更", save_member: "メンバーの登録", invite: "人を招く", issue_key: "鍵を作る", revoke_key: "鍵を止める" }[op] ?? op;
  }

  asks(actor: Actor, input: Data) {
    const state = (input.state as string | undefined) ?? (input.id ? undefined : "waiting");
    const rows = input.id
      ? this.db.all("SELECT id FROM asks WHERE id = ?", String(input.id))
      : state === "all"
        ? this.db.all("SELECT id FROM asks ORDER BY id DESC LIMIT 200")
        : this.db.all("SELECT id FROM asks WHERE state = ? ORDER BY id DESC LIMIT 200", state!);
    const asks = rows.map((r) => this.readAsk(String(r.id))!).flatMap((ask) => {
      const decides = this.mayDecide(actor, ask);
      if (!decides && ask.actor.id !== actor.id && !this.runsShop(actor)) return [];
      const { basis: _, actor: by, preview, proof, ...rest } = ask;
      return [{
        ...rest,
        ...(proof ? { proof } : {}),
        by: { id: by.id, name: by.name, kind: by.kind },
        ...(decides || this.runsShop(actor) ? { changes: preview, names: this.namesIn(preview) } : {}),
        youCanDecide: decides && ask.state === "waiting",
      }];
    });
    if (input.id && !asks.length) fail("not_found", `伺い「${String(input.id)}」は見つかりません`);
    return { asks };
  }

  /** 端末で本人を確かめた接続か。人ではなく、接続ごとに見る。長さは読むときに数えるので、縮めればすぐに効く。 */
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

  /** 本人を確かめた端末の持ち主と、接続の持ち主が同じときだけ、しばらく会話の中で答えられるようにする。 */
  startSession(person: Actor, connection: string, member: string) {
    if (person.kind !== "person" || person.id !== member || !this.sessionMs) return;
    const now = this.clock();
    const at = now.toISOString();
    this.db.tx(() => {
      this.db.all("INSERT INTO sessions(connection,member,proven_at,answered_at) VALUES(?1,?2,?3,?3) ON CONFLICT(connection) DO UPDATE SET member = ?2, proven_at = ?3, answered_at = ?3", connection, member, at);
      this.db.all("INSERT INTO journal(tx,at,actor,op,after,proof) VALUES(?,?,?,'start_session',?,'faceId')", newId("tx", now.getTime()), at, member, JSON.stringify({ connection }));
    });
  }

  /** 人が会話の中で答えた。延びるのはこのときだけで、AI が働いても延びない。 */
  answered(connection: string) {
    this.db.all("UPDATE sessions SET answered_at = ? WHERE connection = ?", this.clock().toISOString(), connection);
  }

  /** ページで伺いを認めたら、それを頼んだ接続を開く。 */
  startAfter(id: string, person: Actor) {
    const by = this.readAsk(id)?.actor;
    if (by?.connection) this.startSession(person, by.connection, by.id);
  }

  /** その人の、開いている接続をすべて閉じる。きつくするだけなので、AI からでも頼める。 */
  endSession(actor: Actor): Data {
    return this.db.tx(() => {
      const ended = this.db.all("DELETE FROM sessions WHERE member = ? RETURNING connection", actor.id).length;
      const now = this.clock();
      if (ended) this.db.all("INSERT INTO journal(tx,at,actor,op,after,agent) VALUES(?,?,?,'end_session',?,?)", newId("tx", now.getTime()), now.toISOString(), actor.id, JSON.stringify({ ended }), actor.kind === "agent" ? 1 : null);
      return { ended, message: "次の確認では、はじめに端末で本人を確かめます。" };
    });
  }

  /** この伺いに、この人が、この接続の会話の中で答えてよいか。 */
  chatty(id: string, person: Actor, connection: string | undefined): boolean {
    const ask = this.readAsk(id);
    if (!ask || ask.state !== "waiting" || !connection || ask.actor.connection !== connection || !this.mayDecide(person, ask)) return false;
    if (this.sessionOf(connection)?.member !== person.id || !this.sessionMs) return false;
    // 鍵や招待は、認めた人にだけ見せる。会話の中に出すと、AI にも渡ってしまう。
    if (ask.op === "issue_key" || ask.op === "invite") return false;
    const bp = this.blueprint;
    if (ask.subject.some((s) => bp.actions?.[s]?.faceId || bp.collections[s]?.faceId)) return false;
    return !ask.preview.some((c) => Array.isArray(c.changes) && loosensProof(c.changes as Change[]));
  }

  mayAnswer(id: string, person: Actor): boolean {
    const ask = this.readAsk(id);
    return ask?.state === "waiting" && this.mayDecide(person, ask);
  }

  decide(actor: Actor, input: Data, proof: Proof = "key"): Data {
    const { id, approve, note } = input as { id: string; approve: boolean; note?: string };
    const ask = this.readAsk(id);
    if (!ask || (!this.mayDecide(actor, ask) && ask.actor.id !== actor.id && !this.runsShop(actor)))
      return failTo("noAsk", "not_found", `伺い「${id}」は見つかりません`);
    if (!this.mayDecide(actor, ask))
      return failTo("notYours", "forbidden", "この伺いを決めることはできません", actor.kind === "person" ? undefined : "決められるのは人だけです。担当の人に頼んでください。");
    if (ask.state !== "waiting") return failTo("decided", "conflict", `この伺いは、もう決まっています（${ask.state}）`);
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
        const requester = ask.actor.kind === "public" ? ask.actor : this.member(ask.actor.id, ask.actor.kind);
        if (!requester) return fail("refused", "頼んだ人は、もうこの店のメンバーではありません");
        // 持ち主の AI は番頭として頼む。実行も番頭の立場で行う。
        const as: Actor = { ...requester, role: ask.actor.role === "banto" && requester.role === "owner" ? "banto" : requester.role };
        const tx: Tx = {
          id: newId("tx", this.clock().getTime()), now: this.clock(), actor: as, op: ask.op, reason: ask.reason,
          approver: actor.id, proof, entries: [], asks: [], subjects: new Set(), created: new Set(), events: [], notes: [],
        };
        const result = this.replay(tx, ask);
        this.settle(tx);
        this.assertSame(ask, tx);
        this.commit(tx);
        // 新しい鍵は、認めた人にだけ、この 1 度だけ見せる。頼んだ AI が後で読める場所には残さない。
        const { key, ...rest } = result;
        settle("approved", { ...rest, tx: tx.id });
        return { ask: id, state: "approved", result: { ...result, tx: tx.id } };
      });
    } catch (e) {
      this.loaded = null;
      if (!(e instanceof BantoError) || e.code === "internal") throw e;
      // 認めた内容のままでは実行できない。伺いを閉じ、理由を頼んだ側にも残す。
      this.db.tx(() => settle("failed", e.toJSON()));
      throw new BantoError(e.code, `実行できませんでした: ${e.message}`, "何も変えていません。必要なら、頼んだ側から改めて伺いを出してください。", e.details, e.say);
    }
  }

  private replay(tx: Tx, ask: AskRow): Data {
    const { input } = ask;
    if (ask.op.startsWith("run.")) {
      const action = ask.op.slice(4);
      const grant = this.runGrant(tx.actor, action) ?? fail("refused", "頼んだ人には、もうこの操作の権限がありません");
      return this.perform(tx, action, grant, input.id as string | undefined, input.version, (input.input as Data | undefined) ?? {});
    }
    const collection = input.collection as string;
    switch (ask.op) {
      case "create": {
        const ids = ((input.records as Data[] | undefined) ?? [input.data as Data]).map((d) => this.createOne(tx, collection, d));
        return { ids };
      }
      case "update": {
        const grant = this.need(tx.actor, collection, "update");
        const row = this.target(tx, collection, input.id as string, input.version, grant);
        this.writable(tx.actor, collection, grant, input.data as Data);
        this.store(tx, collection, row, input.data as Data, this.lookup(tx.actor));
        this.enforce(tx, collection, row.id, "update", grant);
        return { id: row.id };
      }
      case "delete": {
        const grant = this.need(tx.actor, collection, "delete");
        const row = this.target(tx, collection, input.id as string, input.version, grant);
        this.put(tx, collection, row.id, row, null);
        return { deleted: row.id };
      }
      case "undo":
        return this.revert(tx, input.tx as string);
      case "purge":
        return this.erase(tx, collection, input.id as string);
      case "save_member":
        return this.keepMember(tx, input);
      case "invite":
        return this.keepInvite(tx, input);
      case "issue_key":
        return this.keepKey(tx, input);
      case "revoke_key":
        return this.dropKey(tx, input);
      case "apply":
        if (ask.basis.rev !== this.rev) return fail("conflict", "伺いの後に、設計図が変わりました");
        return this.install(tx, input);
      default:
        return fail("internal", `伺いにできない操作です: ${ask.op}`);
    }
  }

  /** 人が見て認めた変化と、いま起きる変化が同じか。時刻と新しい id の違いだけを許す。 */
  private assertSame(ask: AskRow, tx: Tx) {
    const then = new Date(ask.basis.now);
    const ids = (entries: Entry[]) => [...new Set(entries.filter((e) => e.version === 1).map((e) => e.record))];
    const oldIds = ids(ask.basis.entries);
    const newIds = ids(tx.entries);
    const equal = (a: unknown, b: unknown): boolean => {
      if (a === b) return true;
      if (typeof a === "string" && typeof b === "string") {
        const at = oldIds.indexOf(a);
        if (at >= 0) return newIds[at] === b;
        if (/^\d{4}-\d{2}-\d{2}T/.test(a) && /^\d{4}-\d{2}-\d{2}T/.test(b))
          return Date.parse(a) - then.getTime() === Date.parse(b) - tx.now.getTime();
        return a === localDate(then, this.zone) && b === localDate(tx.now, this.zone);
      }
      if (!a || !b || typeof a !== "object" || typeof b !== "object") return (a ?? null) === (b ?? null);
      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      return Array.isArray(a) === Array.isArray(b) && [...keys].every((k) => equal((a as Data)[k], (b as Data)[k]));
    };
    if (!equal(ask.basis.entries, tx.entries))
      failTo("changed", "conflict", "伺いの後にデータが変わり、認めた内容と違う結果になります");
  }

  // ---- 帳簿 ----

  journal(actor: Actor, input: Data) {
    if (!this.runsShop(actor) && !this.role(actor)?.journal) fail("forbidden", "帳簿を見る権限がありません");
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
    const rows = this.db.all(
      `SELECT * FROM journal${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY seq DESC LIMIT ${limit + 1}`, ...params);
    const entries = rows.slice(0, limit).map((r) => {
      const b = r.before ? (JSON.parse(String(r.before)) as Data) : null;
      const a = r.after ? (JSON.parse(String(r.after)) as Data) : null;
      const changed = r.collection ? [...new Set([...Object.keys(b ?? {}), ...Object.keys(a ?? {})])].filter((n) => canonical(b?.[n] ?? null) !== canonical(a?.[n] ?? null)) : [];
      const pick = (d: Data | null) => (d ? Object.fromEntries(changed.map((n) => [n, d[n] ?? null])) : null);
      return {
        seq: Number(r.seq), tx: r.tx, at: r.at, by: r.actor, ...(r.agent ? { viaAi: true } : {}),
        ...(r.approver ? { approvedBy: r.approver } : {}),
        ...(r.proof ? { proof: r.proof } : {}),
        op: r.op,
        ...(r.reason ? { reason: r.reason } : {}),
        ...(r.collection
          ? { collection: r.collection, id: r.record, title: this.titleOf(String(r.collection), a ?? b ?? {}), version: r.version, before: pick(b), after: pick(a) }
          : { note: a }),
      };
    });
    return { entries, names: this.namesIn(entries), next: rows.length > limit ? entries.at(-1)!.seq : null };
  }

  undo(actor: Actor, input: Data, options: WriteOptions) {
    const id = String(input.tx);
    if (!this.runsShop(actor) && !this.role(actor)?.undo) fail("forbidden", "取り消す権限がありません");
    return this.write(actor, "undo", input, options, (tx) => {
      const first = this.db.all("SELECT actor, approver FROM journal WHERE tx = ? LIMIT 1", id)[0];
      const own = first?.actor === actor.id;
      if (!first || (!own && !this.runsShop(actor))) return fail("not_found", `取引「${id}」は見つかりません`);
      // 取り消しも帳簿に残り、もう一度戻せる。人が決めたことだけは、人に聞かずに覆さない。
      if (!this.isOwner(actor) && first.approver) tx.asks.push("人が認めた取引の取り消し");
      return this.revert(tx, id);
    });
  }

  private revert(tx: Tx, id: string): Data {
    const rows = this.db.all("SELECT * FROM journal WHERE tx = ? ORDER BY seq", id);
    if (!rows.length) return fail("not_found", `取引「${id}」は見つかりません`);
    if (rows.some((r) => !r.collection))
      return fail("refused", "設計図やメンバーの変更は、undo では戻せません", "設計図は apply の revision に前の番号を渡すと戻せます。");
    const spans = new Map<string, { first: SqlRow; last: SqlRow }>();
    for (const r of rows) {
      const key = `${r.collection}/${r.record}`;
      spans.set(key, { first: spans.get(key)?.first ?? r, last: r });
    }
    for (const { first, last } of spans.values()) {
      const collection = String(last.collection);
      if (!this.blueprint.collections[collection]) return fail("refused", `コレクション「${collection}」は、いまの設計図にありません`);
      const row = this.raw(collection, last.record);
      if (!row || row.version !== last.version)
        return fail("conflict", `${collection} の「${last.record}」は、その後さらに変わっています`, "新しい取引から順に取り消すか、update で直してください。");
      this.put(tx, collection, row.id, row, first.before ? (JSON.parse(String(first.before)) as Data) : null);
    }
    return { undone: id, records: spans.size };
  }

  /** 個人情報の消去など、帳簿からも中身を消す必要があるときに使う。戻せない。 */
  purge(actor: Actor, input: Data, options: WriteOptions) {
    if (!this.runsShop(actor)) fail("forbidden", "完全に消す権限がありません");
    return this.write(actor, "purge", input, options, (tx) => {
      if (!this.isOwner(actor)) tx.asks.push("戻せない消去");
      return this.erase(tx, input.collection as string, input.id as string);
    });
  }

  private erase(tx: Tx, collection: string, id: string): Data {
    this.collection(collection);
    const row = this.raw(collection, id);
    if (!row) return fail("not_found", `${collection} に「${id}」は見つかりません`);
    if (!row.deletedAt) return fail("refused", "先に delete で消してください", "delete は戻せます。purge は戻せません。");
    const files = this.filesIn(collection, row.data).map((f) => f.file).filter((f) => !this.shown(f));
    this.db.all(`DELETE FROM ${table(collection)} WHERE id = ?`, id);
    this.db.all("UPDATE journal SET before = NULL, after = NULL, reason = NULL WHERE collection = ? AND record = ?", collection, id);
    // いま認められようとしている purge の伺いだけは、結果を書き込むので残す。
    this.db.all("DELETE FROM asks WHERE (state != 'waiting' OR op != 'purge') AND instr(basis, ?) > 0", id);
    this.db.all("DELETE FROM requests WHERE instr(response, ?) > 0", id);
    this.db.all("DELETE FROM outbox WHERE instr(body, ?) > 0", id);
    for (const file of files)
      this.db.all("UPDATE files SET gone = 1 WHERE id = ?1 AND NOT EXISTS(SELECT 1 FROM links WHERE file = ?1)", file);
    tx.subjects.add(collection);
    tx.notes.push({ purged: `${collection}/${id}` });
    return { purged: id };
  }

  // ---- 設計図の変更 ----

  private next(input: Data): Blueprint {
    if (input.revision !== undefined) {
      const row = this.db.all("SELECT body FROM blueprints WHERE rev = ?", Number(input.revision))[0];
      if (!row) return fail("not_found", `設計図の ${String(input.revision)} 版はありません`);
      return validate(JSON.parse(String(row.body)), this.plugins);
    }
    if (!input.blueprint === !input.patch) return fail("invalid", "blueprint（全体）か patch（差分）の、どちらか 1 つが必要です");
    const base = this.renamed(this.blueprint, (input.rename as Record<string, string> | undefined) ?? {});
    return validate(input.blueprint ?? mergePatch(base, input.patch), this.plugins);
  }

  /** rename に書いた項目を、いまの設計図の上で先に改名する。patch は新しい名前で書ける。 */
  private renamed(bp: Blueprint, rename: Record<string, string>): Blueprint {
    const out = structuredClone(bp);
    for (const [from, to] of Object.entries(rename)) {
      const [collection, field] = from.split(".") as [string, string];
      const fields = out.collections[collection]?.fields;
      if (!fields?.[field] || !/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(to) || fields[to])
        return fail("invalid", `rename の「${from}」→「${to}」はできません`, '{"customers.tel": "phone"} のように、いまある項目と、まだない名前を書きます。');
      out.collections[collection]!.fields = Object.fromEntries(
        Object.entries(fields).map(([n, f]) => [n === field ? to : n, f]));
    }
    return out;
  }

  private survey(next: Blueprint, rename: Record<string, string>) {
    const changes: Change[] = [
      ...Object.entries(rename).map(([from, to]): Change => ({ path: `collections.${from.replace(".", ".fields.")} → ${to}`, kind: "change", careful: false })),
      ...diff(this.renamed(this.blueprint, rename), next, this.plugins),
    ];
    // すでにあるデータが新しい形に合わない件数。止めはしないが、次にその 1 件を書くときに直す必要がある。
    const misfits: Data[] = [];
    for (const [name, c] of Object.entries(next.collections)) {
      const old = this.blueprint.collections[name];
      if (!old || canonical(old) === canonical(c)) continue;
      const back = Object.fromEntries(Object.entries(rename).filter(([f]) => f.startsWith(`${name}.`)).map(([f, to]) => [f.split(".")[1]!, to]));
      const found = new Map<string, { count: number; example: string }>();
      for (const row of this.db.all(`SELECT id, data FROM ${table(name)} WHERE deleted_at IS NULL LIMIT 5000`)) {
        const data = Object.fromEntries(Object.entries(JSON.parse(String(row.data)) as Data)
          .map(([n, v]) => [back[n] ?? n, v] as const).filter(([n]) => c.fields[n] && !isComputed(c.fields[n]!)));
        const problems: Problem[] = [];
        checkRecord(c.fields, data, { zone: next.timezone ?? "UTC" }, problems);
        for (const p of problems) {
          const key = `${p.field}: ${p.message}`;
          const hit = found.get(key);
          if (hit) hit.count++;
          else found.set(key, { count: 1, example: String(row.id) });
        }
      }
      for (const [problem, hit] of found) misfits.push({ collection: name, problem, ...hit });
    }
    return { changes, misfits };
  }

  plan(actor: Actor, input: Data) {
    if (!this.runsShop(actor)) fail("forbidden", "設計図を変える権限がありません");
    const next = this.next(input);
    const { changes, misfits } = this.survey(next, (input.rename as Record<string, string>) ?? {});
    const notes = this.notesOn(next);
    return {
      revision: this.rev, changes, misfits, ...(notes.length ? { notes } : {}),
      needsApproval: !this.isOwner(actor) && this.needsOwner(changes),
    };
  }

  /** 空の店の最初の設計図は、守るものがまだないので、そのまま通す。 */
  private needsOwner(changes: Change[]) {
    return this.rev > 0 && changes.some((c) => c.careful);
  }

  apply(actor: Actor, input: Data, options: WriteOptions) {
    if (!this.runsShop(actor)) fail("forbidden", "設計図を変える権限がありません");
    return this.write(actor, "apply", input, options, (tx) => {
      const base = input.baseRevision;
      if (base !== undefined && base !== this.rev)
        fail("conflict", `設計図は、もう ${this.rev} 版に進んでいます`, "blueprint で読み直してください。");
      return this.install(tx, input);
    });
  }

  private install(tx: Tx, input: Data): Data {
    const next = this.next(input);
    const rename = (input.rename as Record<string, string> | undefined) ?? {};
    const { changes, misfits } = this.survey(next, rename);
    if (!changes.length) return { revision: this.rev, changes, misfits };
    if (!this.isOwner(tx.actor) && !tx.approver && this.needsOwner(changes))
      tx.asks.push(...changes.filter((c) => c.careful).map((c) => `設計図: ${c.path} を${{ add: "追加", change: "変更", remove: "削除" }[c.kind]}`));
    for (const [from, to] of Object.entries(rename)) {
      const [collection, field] = from.split(".") as [string, string];
      const move = (col: string) =>
        `json_remove(json_set(${col},'$.${to}',json(${col}->'$.${field}')),'$.${field}')`;
      const has = (col: string) => `json_type(${col},'$.${field}') IS NOT NULL`;
      this.db.all(`UPDATE ${table(collection)} SET data = ${move("data")} WHERE ${has("data")}`);
      for (const col of ["before", "after"])
        this.db.all(`UPDATE journal SET ${col} = ${move(col)} WHERE collection = ? AND ${has(col)}`, collection);
      this.db.all("UPDATE links SET field = ? WHERE collection = ? AND field = ?", to, collection, field);
    }
    const rev = this.rev + 1;
    const body = JSON.stringify(next);
    if (Buffer.byteLength(body) > 1_500_000) fail("too_large", "設計図は、ページを含めて 1.5 MB までです", "写真や大きな部品は upload でファイルにして、/files/<id> で使ってください。");
    this.db.all("INSERT INTO blueprints(rev,at,by,reason,body) VALUES(?,?,?,?,?)", rev, tx.now.toISOString(), tx.actor.id, tx.reason, body);
    createCollections(this.db, next);
    this.db.all("DELETE FROM jobs WHERE name NOT IN (SELECT value FROM json_each(?))", JSON.stringify(Object.keys(next.jobs ?? {})));
    for (const [name, job] of Object.entries(next.jobs ?? {}))
      this.db.all("INSERT OR IGNORE INTO jobs(name,next_at) VALUES(?,?)", name, new Date(tx.now.getTime() + duration(job.every)!).toISOString());
    tx.notes.push({ blueprint: rev, changes, ...(misfits.length ? { misfits } : {}) });
    const notes = this.notesOn(next);
    return { revision: rev, changes, misfits, ...(notes.length ? { notes } : {}) };
  }

  readBlueprint(actor: Actor, input: Data) {
    if (!this.runsShop(actor)) fail("forbidden", "設計図を見る権限がありません");
    if (typeof input.path === "string") {
      const from = input.revision === undefined ? this.blueprint : this.revision(Number(input.revision));
      // 名前に「.」が入ることもある（/feed.xml）。残り全部が名前なら、それを使う。
      let value: unknown = from;
      for (let rest = input.path; rest && value !== undefined; ) {
        const own = (key: string) => value !== null && typeof value === "object" && Object.hasOwn(value, key);
        const key = own(rest) ? rest : rest.split(".")[0]!;
        value = own(key) ? (value as Data)[key] : undefined;
        rest = rest.slice(key.length + 1);
      }
      if (value === undefined) return fail("not_found", `設計図に ${input.path} はありません`);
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
    if (!row) return fail("not_found", `設計図の ${rev} 版はありません`);
    return JSON.parse(String(row.body)) as Blueprint;
  }

  // ---- メンバーと鍵 ----

  member(id: string, as?: Kind): Actor | null {
    const r = this.db.all("SELECT * FROM members WHERE id = ? AND disabled = 0", id)[0];
    return r ? { id: String(r.id), name: String(r.name), role: String(r.role), kind: as ?? (String(r.kind) as Kind) } : null;
  }

  private onlyOwner(actor: Actor) {
    if (actor.role !== "owner" || actor.kind !== "person") fail("forbidden", "メンバーと鍵を扱えるのは、店の持ち主（owner の人）だけです");
  }

  members(actor: Actor) {
    if (!this.runsShop(actor)) fail("forbidden", "メンバーを見る権限がありません");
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

  /** 人と鍵のことは、番頭にも頼める。ただし、必ず持ち主が認める。自分や仲間の力を、AI だけで増やせないように。 */
  private entrust(actor: Actor, op: string, input: Data, options: WriteOptions, fn: (tx: Tx) => Data) {
    if (actor.role !== "banto") this.onlyOwner(actor);
    return this.write(actor, op, input, options, (tx) => {
      if (actor.role === "banto") tx.asks.push(this.opName(op));
      return fn(tx);
    });
  }

  saveMember(actor: Actor, input: Data, options: WriteOptions) {
    return this.entrust(actor, "save_member", input, options, (tx) => this.keepMember(tx, input));
  }

  private keepMember(tx: Tx, input: Data): Data {
    const member = this.putMember(input);
    tx.notes.push({ member });
    return { member };
  }

  /** 人を招く。渡すのは、端末を 1 台だけ登録できる、期限つきのリンクの元。 */
  invite(actor: Actor, input: Data, options: WriteOptions) {
    const { requestId: _, ...rest } = options;
    return this.entrust(actor, "invite", input, rest, (tx) => this.keepInvite(tx, input));
  }

  private keepInvite(tx: Tx, input: Data): Data {
    const member = this.member(String(input.member));
    if (member?.kind !== "person") return fail("refused", "招けるのは、登録した人だけです", "先に save_member で、kind を person にして登録してください。");
    const key = this.newKey(member.id, "招待", "join", 3);
    tx.notes.push({ invited: key.id, member: member.id, name: member.name, role: member.role });
    return { ...key, member: member.id, invite: true };
  }

  private putMember(input: Data) {
    const id = String(input.id);
    if (!MEMBER_ID.test(id) || ["public", "system"].includes(id)) fail("invalid", "メンバーの id は、小文字の英数字と - _ で 40 文字までです");
    const old = this.db.all("SELECT * FROM members WHERE id = ?", id)[0];
    const role = String(input.role ?? old?.role ?? "");
    const kind = String(input.kind ?? old?.kind ?? "person");
    const disabled = input.disabled ?? Boolean(old?.disabled);
    if (!["person", "agent"].includes(kind)) fail("invalid", "kind は person（人）か agent（AI やプログラム）です");
    if (!["owner", "banto"].includes(role) && !Object.hasOwn(this.blueprint.roles ?? {}, role))
      fail("invalid", `役割「${role}」はありません`, `使える役割: ${["owner", "banto", ...Object.keys(this.blueprint.roles ?? {})].join(", ")}`);
    if (role === "owner" && kind === "agent") fail("invalid", "AI を owner にはできません", "店を任せる AI の役割は banto です。");
    const member = { id, name: String(input.name ?? old?.name ?? id).slice(0, 100), role, kind, disabled: disabled === true };
    this.db.all(
      `INSERT INTO members(id,name,role,kind,disabled,created_at) VALUES(?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET name=excluded.name, role=excluded.role, kind=excluded.kind, disabled=excluded.disabled`,
      id, member.name, role, kind, member.disabled ? 1 : 0, this.clock().toISOString(),
    );
    if (!this.db.all("SELECT 1 FROM members WHERE role = 'owner' AND disabled = 0").length)
      fail("refused", "owner が 1 人もいなくなる変更はできません");
    return member;
  }

  issueKey(actor: Actor, input: Data, options: WriteOptions) {
    const { requestId: _, ...rest } = options; // 鍵の本文を requests に残さない
    return this.entrust(actor, "issue_key", input, rest, (tx) => this.keepKey(tx, input));
  }

  private keepKey(tx: Tx, input: Data): Data {
    const days = input.days === undefined ? null : Number(input.days);
    const key = this.newKey(String(input.member), (input.label as string) ?? null, "all", days);
    tx.notes.push({ issuedKey: key.id, member: input.member });
    return { ...key, message: "この鍵が表示されるのは、いまだけです。" };
  }

  newKey(member: string, label: string | null, scope: "all" | "mcp" | "join", days: number | null) {
    if (!this.member(member)) return fail("not_found", `メンバー「${member}」は見つかりません`);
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

  /** 鍵と、登録した端末は、どちらも同じ「鍵」として止める。 */
  private dropKey(tx: Tx, input: Data): Data {
    const id = String(input.id);
    const row = this.db.all("UPDATE keys SET revoked_at = coalesce(revoked_at, ?) WHERE id = ? RETURNING member", this.clock().toISOString(), id)[0]
      ?? this.db.all("DELETE FROM passkeys WHERE id = ? RETURNING member", id)[0];
    if (!row) return fail("not_found", `鍵「${id}」は見つかりません`);
    this.db.all("DELETE FROM sessions WHERE connection = ?", id);
    tx.notes.push({ revokedKey: id, member: row.member });
    return { revoked: id };
  }

  /** 登録した端末（パスキー）。site は登録した場所の名前で、店の引っ越し先では使えない。 */
  addPasskey(member: Actor, passkey: { id: string; publicKey: string; site: string; label: string }, invite: string) {
    if (member.kind !== "person") return fail("forbidden", "端末を登録できるのは、人だけです");
    return this.db.tx(() => {
      if (this.db.all("SELECT 1 FROM passkeys WHERE id = ?", passkey.id).length) failTo("joinedAlready", "refused", "この端末は、もう登録されています");
      this.db.all("INSERT INTO passkeys(id,member,public_key,site,label,created_at) VALUES(?,?,?,?,?,?)",
        passkey.id, member.id, passkey.publicKey, passkey.site, passkey.label.slice(0, 80), this.clock().toISOString());
      // 招待は 1 度だけ。
      this.db.all("UPDATE keys SET revoked_at = ? WHERE hash = ? AND scope = 'join'", this.clock().toISOString(), sha256(invite));
      return { registered: member.name };
    });
  }

  passkey(id: string, site: string): { publicKey: string; actor: Actor } | null {
    const row = this.db.all("SELECT member, public_key FROM passkeys WHERE id = ? AND site = ?", id, site)[0];
    const actor = row ? this.member(String(row.member)) : null;
    return row && actor ? { publicKey: String(row.public_key), actor } : null;
  }

  hasPasskeys(site: string) {
    return this.db.all("SELECT 1 FROM passkeys WHERE site = ? LIMIT 1", site).length > 0;
  }

  /** 店の場所。通知の中に承認のリンクを書くために、本人だと分かった相手が使った URL を覚える。 */
  get base(): string {
    return String(this.db.all("SELECT value FROM meta WHERE key = 'base'")[0]?.value ?? "");
  }
  set base(url: string) {
    if (url !== this.base) this.db.all("INSERT INTO meta(key,value) VALUES('base',?1) ON CONFLICT(key) DO UPDATE SET value = ?1", url);
  }

  /** 鍵から、誰かを決める。リクエストの中の名乗りは使わない。 */
  authenticate(secret: string): { actor: Actor; scope: string } {
    const row = this.db.all("SELECT id, member, scope FROM keys WHERE hash = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)", sha256(secret), this.clock().toISOString())[0];
    const actor = row ? this.member(String(row.member)) : null;
    if (!row || !actor) return failTo("badKey", "unauthorized", "この鍵は使えません", "鍵が正しいか、期限が切れていないかを確かめてください。");
    return { actor: { ...actor, connection: String(row.id) }, scope: String(row.scope) };
  }

  /** 最初の 1 回だけ、持ち主と番頭の鍵を作る。 */
  open(owner = "旦那"): { owner: string; banto: string; invite: string } {
    return this.db.tx(() => {
      if (this.db.all("SELECT 1 FROM members LIMIT 1").length) fail("refused", "この店は、もう開いています");
      this.putMember({ id: "owner", name: owner, role: "owner", kind: "person" });
      this.putMember({ id: "banto", name: "番頭", role: "banto", kind: "agent" });
      return { owner: this.newKey("owner", "最初の鍵", "all", null).key, banto: this.newKey("banto", "最初の鍵", "all", null).key, invite: this.newKey("owner", "最初の招待", "join", 3).key };
    });
  }

  get isOpen() {
    return this.db.all("SELECT 1 FROM members LIMIT 1").length > 0;
  }

  // ---- ファイル ----

  canUpload(actor: Actor) {
    return this.runsShop(actor) || this.role(actor)?.upload === true;
  }

  addFile(actor: Actor, file: { id: string; name: string; type: string; size: number }) {
    this.db.all("INSERT INTO files(id,name,type,size,by,at) VALUES(?,?,?,?,?,?)", file.id, file.name.slice(0, 200), file.type, file.size, actor.kind === "public" ? "public" : actor.id, this.clock().toISOString());
    return { file };
  }

  assertUpload(actor: Actor) {
    if (!this.canUpload(actor)) fail("forbidden", "ファイルを送る権限がありません");
    this.countWrite(actor);
  }

  /** ファイルは、それを載せているレコードの、その項目が読める人に見える。送った本人にも見える。 */
  canOpen(actor: Actor, id: string): boolean {
    if (this.runsShop(actor)) return true;
    const own = this.db.all("SELECT by, at FROM files WHERE id = ?", id)[0];
    if (this.shown(id)) return true;
    const links = this.db.all("SELECT collection, record, field FROM links WHERE file = ?", id);
    if (own?.by === actor.id && (actor.kind !== "public" || !links.length)) return true;
    return links.some((l) => {
      const collection = String(l.collection);
      return this.blueprint.collections[collection] !== undefined &&
        this.readable(actor, collection).has(String(l.field)) && this.visible(actor, collection, String(l.record)) !== null;
    });
  }

  /** 部品が見せているファイル。サイトのページに書いた写真など、誰にでも見えるもの。 */
  private shown(id: string) {
    return active(this.plugins, this.blueprint).some(({ plugin, config }) => plugin.shows?.(config, id));
  }

  private notesOn(bp: Blueprint) {
    return [...askNotes(bp), ...active(this.plugins, bp).flatMap(({ plugin, config }) => plugin.notes?.(config, bp) ?? [])];
  }

  file(actor: Actor, id: string) {
    const r = this.db.all("SELECT * FROM files WHERE id = ? AND gone = 0", id)[0];
    if (!r || !this.canOpen(actor, id)) return fail("not_found", `ファイル「${id}」は見つかりません`);
    return { id, name: String(r.name), type: String(r.type), size: Number(r.size) };
  }

  /** 人が見るための、15 分で切れるリンク。鍵を持たないブラウザでも、この 1 つだけが開ける。 */
  fileLink(actor: Actor, id: string) {
    const { name, type } = this.file(actor, id);
    const until = this.clock().getTime() + 15 * 60_000;
    return { name, type, path: `/files/${id}?until=${until}&sign=${this.fileSign(id, until)}`, minutes: 15 };
  }

  private fileSign = (id: string, until: number) => createHmac("sha256", this.hookSecret).update(`file:${id}:${until}`).digest("base64url");

  linkedFile(id: string, until: number, sign: string) {
    const right = Buffer.from(this.fileSign(id, until));
    const given = Buffer.from(sign);
    if (!(until > this.clock().getTime()) || right.length !== given.length || !timingSafeEqual(right, given))
      return fail("not_found", "このリンクは、もう使えません");
    return this.file(SYSTEM_ACTOR, id);
  }

  /**
   * 7 日たっても、どこにも載らなかったアップロードを片付ける。
   * 一度でも載ったものは、undo や前の版で戻せるように残す。調べるのは 1 つにつき 1 度だけ。
   */
  private sweepFiles(now: Date) {
    const old = new Date(now.getTime() - UNUSED_FILE_MS).toISOString();
    for (const row of this.db.all("SELECT id FROM files WHERE used IS NULL AND gone = 0 AND at < ? LIMIT 50", old)) {
      const id = String(row.id);
      const used = this.db.all(
        `SELECT 1 WHERE EXISTS(SELECT 1 FROM links WHERE file = ?1) OR EXISTS(SELECT 1 FROM blueprints WHERE instr(body, ?1))
         OR EXISTS(SELECT 1 FROM asks WHERE state = 'waiting' AND instr(input, ?1)) OR EXISTS(SELECT 1 FROM journal WHERE instr(after, ?1) OR instr(before, ?1))`, id,
      ).length > 0;
      this.db.all(used ? "UPDATE files SET used = 1 WHERE id = ?" : "UPDATE files SET gone = 1 WHERE id = ?", id);
    }
  }

  goneFiles(): string[] {
    return this.db.all("SELECT id FROM files WHERE gone = 1 LIMIT 100").map((r) => String(r.id));
  }

  forgetFile(id: string) {
    this.db.all("DELETE FROM files WHERE id = ? AND gone = 1", id);
  }

  // ---- 通知と定期実行 ----

  /** 通知は、変更と同じ取引の中で送信待ちに入れる。変更だけ、通知だけが残ることはない。 */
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
        if (hook.when && this.evaluate([hook.when], make, target)[0] !== 1) continue;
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
          "INSERT INTO outbox(id,at,hook,url,body,next_at,state) VALUES(?,?,?,?,?,?,'waiting')",
          newId("msg", tx.now.getTime()), at, name, hook.url, JSON.stringify(body), at,
        );
      }
  }

  get hookSecret(): string {
    const known = this.db.all("SELECT value FROM meta WHERE key = 'hook_secret'")[0];
    if (known) return String(known.value);
    const secret = newSecret("whs");
    this.db.all("INSERT INTO meta(key,value) VALUES('hook_secret',?)", secret);
    return secret;
  }

  dueMessages() {
    // 配送中に落ちても 2 分後に再開できるよう、取り出した時点で次の時刻を先に進める。
    const now = this.clock();
    return this.db.tx(() =>
      this.db.all(
        `UPDATE outbox SET attempts = attempts + 1, next_at = ? WHERE id IN
          (SELECT id FROM outbox WHERE state = 'waiting' AND next_at <= ? ORDER BY next_at LIMIT 20) RETURNING id, url, body, attempts`,
        new Date(now.getTime() + 120_000).toISOString(), now.toISOString(),
      ),
    ).map((r) => ({ id: String(r.id), url: String(r.url), body: String(r.body), attempts: Number(r.attempts) }));
  }

  settleMessage(id: string, attempts: number, error: string | null) {
    const wait = Math.min(30_000 * 4 ** (attempts - 1), 6 * 3_600_000);
    if (error === null) this.db.all("UPDATE outbox SET state = 'sent', error = NULL WHERE id = ?", id);
    else if (attempts >= 8) this.db.all("UPDATE outbox SET state = 'failed', error = ? WHERE id = ?", error, id);
    else this.db.all("UPDATE outbox SET next_at = ?, error = ? WHERE id = ?", new Date(this.clock().getTime() + wait).toISOString(), error, id);
  }

  messages(actor: Actor) {
    if (!this.runsShop(actor)) fail("forbidden", "通知の状況を見る権限がありません");
    return { messages: this.db.all("SELECT id, at, hook, state, attempts, next_at AS nextAt, error FROM outbox ORDER BY id DESC LIMIT 100") };
  }

  /** 期限の来た定期実行を進める。1 件ずつ別の取引にし、断られた 1 件が残りを止めないようにする。 */
  tick() {
    const now = this.clock();
    for (const due of this.db.all("SELECT name FROM jobs WHERE next_at <= ?", now.toISOString())) {
      const name = String(due.name);
      const job = this.blueprint.jobs?.[name];
      if (!job) continue;
      const on = this.blueprint.actions?.[job.run]?.on;
      let ids: (string | undefined)[] = [undefined];
      const errors: string[] = [];
      if (on) {
        const params = new Params();
        const where = compile(job.where!, scope({ blueprint: this.blueprint, params, now, row: { collection: on, alias: "r" } }));
        ids = this.query(`SELECT r.id FROM ${table(on)} r WHERE r.deleted_at IS NULL AND (${where}) LIMIT 200`, params).map((r) => String(r.id));
      }
      for (const id of ids) {
        try {
          this.run(SYSTEM_ACTOR, { action: job.run, ...(id ? { id } : {}) }, { reason: `定期実行 ${name}` });
        } catch (e) {
          if (!(e instanceof BantoError)) throw e;
          errors.push(`${id ?? job.run}: ${e.message}`);
        }
      }
      // 200 件で切れたときは、次の周期を待たずに続ける。条件が変わらない操作でも、休みなく回り続けないよう 1 分は空ける。
      const every = duration(job.every)!;
      const wait = ids.length === 200 && !errors.length ? Math.min(every, 60_000) : every;
      this.db.all("UPDATE jobs SET next_at = ?, error = ? WHERE name = ?", new Date(now.getTime() + wait).toISOString(), errors.slice(0, 5).join(" / ") || null, name);
    }
    const old = new Date(now.getTime() - KEEP_REQUESTS_MS).toISOString();
    this.db.all("DELETE FROM requests WHERE at < ?", old);
    this.db.all("DELETE FROM outbox WHERE state != 'waiting' AND at < ?", old);
    this.db.all("DELETE FROM oauth WHERE expires_at < ?", now.toISOString());
    this.db.all("DELETE FROM sessions WHERE proven_at < ?", new Date(now.getTime() - 7 * 86_400_000).toISOString());
    this.db.all("DELETE FROM rates WHERE since < ?", now.getTime() - 86_400_000);
    this.sweepFiles(now);
  }

  /** 次に tick や配送が必要になる時刻。Cloudflare ではこの時刻に自分を起こす。 */
  nextWake(): number | null {
    const row = this.db.all(
      "SELECT min(at) at FROM (SELECT min(next_at) at FROM jobs UNION ALL SELECT min(next_at) FROM outbox WHERE state = 'waiting' UNION ALL SELECT max(at) FROM (SELECT CASE WHEN count(*) THEN ? END at FROM files WHERE gone = 1))",
      this.clock().toISOString(),
    )[0];
    const upload = this.db.all("SELECT min(at) at FROM files WHERE used IS NULL AND gone = 0")[0]?.at;
    const times = [...(row?.at ? [Date.parse(String(row.at))] : []), ...(upload ? [Date.parse(String(upload)) + UNUSED_FILE_MS + 1000] : [])];
    return times.length ? Math.min(...times) : null;
  }

  // ---- 引っ越し ----

  /** 引っ越しで、台帳にはあるのに中身がまだないファイルを受け取ってよいか。 */
  awaits(actor: Actor, id: string, size: number) {
    this.onlyOwner(actor);
    const info = this.file(actor, id);
    if (info.size !== size) fail("invalid", `ファイルの大きさが台帳と違います（台帳は ${info.size}、届いたのは ${size}）`);
    return info;
  }

  dump(actor: Actor, input: Data) {
    this.onlyOwner(actor);
    const tables = [...SYSTEM_TABLES, ...Object.keys(this.blueprint.collections).map((c) => `c_${c}`)];
    if (input.table === undefined) return { tables };
    if (!tables.includes(String(input.table) as never)) return fail("not_found", "その表はありません");
    const offset = Math.max(0, Math.trunc(Number(input.offset ?? 0)));
    const rows = this.db.all(`SELECT * FROM "${String(input.table)}" ORDER BY rowid LIMIT ${PAGE_MAX} OFFSET ${offset}`);
    return { table: input.table, rows, next: rows.length === PAGE_MAX ? offset + PAGE_MAX : null };
  }

  /** 空の店にだけ読み込む。鍵の照合用の値も移るので、配った鍵は引っ越し先でもそのまま使える。 */
  load(actor: Actor, input: Data) {
    this.onlyOwner(actor);
    const tables = input.tables as Record<string, SqlRow[]>;
    const done = this.db.tx(() => {
      const busy = this.rev > 0;
      if (busy) return fail("refused", "すでに設計図のある店には読み込めません", "新しい店を用意してください。");
      const insert = (name: string, rows: SqlRow[]) => {
        const known = new Set(this.db.all(`SELECT name FROM pragma_table_info(?)`, name).map((r) => String(r.name)));
        for (const row of rows) {
          const columns = Object.keys(row);
          if (columns.some((c) => !known.has(c))) fail("invalid", `${name} に知らない列があります`);
          this.db.all(`INSERT OR REPLACE INTO "${name}"(${columns.map((c) => `"${c}"`).join(",")}) VALUES(${columns.map(() => "?").join(",")})`, ...columns.map((c) => row[c]!));
        }
      };
      for (const row of tables.blueprints ?? []) validate(JSON.parse(String(row.body)), this.plugins);
      for (const name of SYSTEM_TABLES) insert(name, tables[name] ?? []);
      this.loaded = null;
      if (!(tables.meta ?? []).some((r) => r.key === "format")) this.db.all("DELETE FROM meta WHERE key = 'format'");
      createCollections(this.db, this.blueprint);
      let records = 0;
      for (const c of Object.keys(this.blueprint.collections)) {
        const rows = tables[`c_${c}`] ?? [];
        insert(`c_${c}`, rows);
        records += rows.length;
      }
      for (const [name, job] of Object.entries(this.blueprint.jobs ?? {}))
        this.db.all("INSERT OR IGNORE INTO jobs(name,next_at) VALUES(?,?)", name, new Date(this.clock().getTime() + duration(job.every)!).toISOString());
      return { loaded: records };
    });
    this.upgrade();
    return { ...done, revision: this.rev };
  }
}

const sqlScalar = (value: unknown) => (typeof value === "boolean" ? Number(value) : typeof value === "object" ? JSON.stringify(value) : value);

const writeCursor = (values: SqlValue[]) => Buffer.from(JSON.stringify(values)).toString("base64url");
function readCursor(text: string, size: number): SqlValue[] {
  try {
    const values = JSON.parse(Buffer.from(text, "base64url").toString()) as SqlValue[];
    if (Array.isArray(values) && values.length === size && values.every((v) => v === null || ["string", "number"].includes(typeof v))) return values;
  } catch {
    // 下の案内に任せる
  }
  return fail("invalid", "cursor が正しくありません", "同じ sort で、前回の next をそのまま渡してください。");
}
