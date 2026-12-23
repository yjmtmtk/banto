import { BantoError, fail } from "./errors.ts";
import { actorVar, compile, type Scope, scope, type Var } from "./expr.ts";
import { type Problem, record } from "./fields.ts";
import { Params } from "./sql.ts";
import type { AnyPlugin, PluginChange } from "./plugin.ts";
import { duration, offsetMinutes } from "./time.ts";
import {
  type Action,
  type Blueprint,
  type Collection,
  type Data,
  type Field,
  type Grant,
  isComputed,
  isSystemField,
  type Job,
  type Permission,
  type Role,
  type Step,
  type Verb,
} from "./types.ts";

export const EMPTY: Blueprint = { name: "新しい店", collections: {} };
export const VERBS: Verb[] = ["read", "create", "update", "delete"];
/** 設計図に書かなくても必ずある役割。owner は旦那（人）、banto は番頭（AI）。 */
export const BUILTIN_ROLES = ["owner", "banto", "system"];

const NAME = /^[a-z][a-z0-9_]{0,39}$/;
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
/** 操作の名前は MCP の道具の名前にもなるので、標準の道具と重ねられない。 */
export const RESERVED = new Set([
  "describe", "find", "get", "summarize", "create", "update", "delete", "run", "journal", "undo",
  "asks", "decide", "plan", "apply", "blueprint", "members", "save_member", "issue_key", "revoke_key",
  "purge", "dump", "load", "files", "file_link", "upload", "messages", "help", "invite", "join", "ask", "open",
]);

type Shape = Record<string, "string" | "boolean" | "number" | "object" | "array" | "any">;
const COMMON: Shape = {
  type: "string", label: "string", description: "string", required: "boolean", default: "any",
  unique: "boolean", locked: "boolean",
};
const FIELD_SHAPES: Record<Field["type"], Shape> = {
  text: { maxLength: "number", pattern: "string" },
  markdown: { maxLength: "number", pattern: "string" },
  number: { integer: "boolean", min: "number", max: "number" },
  boolean: {}, date: {}, datetime: {}, member: {}, json: {},
  select: { options: "array", labels: "object", multiple: "boolean" },
  ref: { to: "string", multiple: "boolean" },
  file: { accept: "array", multiple: "boolean" },
  list: { fields: "object" },
  formula: { expr: "string" },
  rollup: { from: "string", via: "string", op: "string", field: "string", where: "string" },
};

const kindOf = (value: unknown) =>
  Array.isArray(value) ? "array" : value === null ? "null" : typeof value;

/**
 * 設計図の検査。間違いを 1 つずつ返すと AI が何往復もするので、見つけたものを全部返す。
 * 式はここで一度 SQL に変換し、存在しない名前や書き間違いを、動かす前に見つける。
 */
export function validate(input: unknown, plugins: readonly AnyPlugin[] = []): Blueprint {
  const problems: Problem[] = [];
  const bad = (field: string, message: string) => void problems.push({ field, message });

  function shape(at: string, value: unknown, allowed: Shape, need: string[] = []): value is Data {
    if (kindOf(value) !== "object") {
      bad(at || "設計図", "オブジェクトが必要です");
      return false;
    }
    let ok = true;
    const data = value as Data;
    for (const [key, v] of Object.entries(data)) {
      const want = Object.hasOwn(allowed, key) ? allowed[key] : undefined;
      if (!want) {
        bad(at ? `${at}.${key}` : key, `この設定はありません（使えるもの: ${Object.keys(allowed).join(", ")}）`);
        ok = false;
      } else if (want !== "any" && kindOf(v) !== want) {
        bad(at ? `${at}.${key}` : key, `${want} が必要です`);
        ok = false;
      }
    }
    for (const key of need)
      if (data[key] === undefined) {
        bad(at ? `${at}.${key}` : key, "必須です");
        ok = false;
      }
    return ok;
  }
  const entries = (at: string, value: unknown, pattern: RegExp): [string, unknown][] => {
    if (value === undefined) return [];
    if (kindOf(value) !== "object") {
      bad(at, "オブジェクトが必要です");
      return [];
    }
    return Object.entries(value as Data).filter(([name]) => {
      if (pattern.test(name)) return true;
      bad(`${at}.${name}`, "名前は英字で始まる英数字と _ で 40 文字までです。表示名は label に書きます");
      return false;
    });
  };

  shape("", input, {
    name: "string", description: "string", timezone: "string", collections: "object",
    actions: "object", roles: "object", hooks: "object", jobs: "object", plugins: "object", agentLimit: "string", session: "string", sessionMax: "string",
  }, ["name", "collections"]);
  if (kindOf((input as Data | null)?.collections) !== "object") throwProblems(problems);
  const bp = structuredClone(input) as unknown as Blueprint;
  try {
    offsetMinutes(new Date(), bp.timezone ?? "UTC");
  } catch {
    bad("timezone", `「${bp.timezone}」という地域はありません（例: Asia/Tokyo）`);
    bp.timezone = "UTC";
  }

  function fieldsShape(at: string, fields: unknown, where: "collection" | "input" | "list") {
    for (const [name, value] of entries(at, fields, FIELD_NAME)) {
      const path = `${at}.${name}`;
      if (/^(and|or|not|in|true|false|null)$/.test(name)) {
        bad(path, "式の中で使う言葉なので、項目名にはできません");
        continue;
      }
      if (where === "input" && ["id", "version", "reason", "requestId", "preview"].includes(name)) {
        bad(path, "どの操作も最初から受け取る引数と同じ名前です");
        continue;
      }
      if (where === "collection" && isSystemField(name)) {
        bad(path, "番頭が自動で付ける項目と同じ名前です");
        continue;
      }
      const type = (value as Data | null)?.type as Field["type"];
      if (typeof type !== "string" || !Object.hasOwn(FIELD_SHAPES, type)) {
        bad(`${path}.type`, `型は ${Object.keys(FIELD_SHAPES).join(" / ")} のどれかです`);
        continue;
      }
      if (!shape(path, value, { ...COMMON, ...FIELD_SHAPES[type] })) continue;
      const field = value as unknown as Field;
      if (where !== "collection" && (isComputed(field) || field.unique || field.locked))
        bad(path, "formula, rollup, unique, locked は、コレクションの項目にだけ使えます");
      if (isComputed(field) && (field.required || field.unique || field.locked || field.default !== undefined))
        bad(path, "計算項目に required, unique, locked, default は付けられません");
      if (field.type === "select" && (!field.options?.length || field.options.some((o) => typeof o !== "string")))
        bad(`${path}.options`, "文字列の選択肢が 1 つ以上必要です");
      if (field.type === "select" && Object.entries(field.labels ?? {}).some(([o, l]) => !field.options?.includes(o) || typeof l !== "string"))
        bad(`${path}.labels`, "選択肢と、その表示名の組が必要です");
      if ((field.type === "ref" && !bp.collections[field.to]) || (field.type === "rollup" && !bp.collections[field.from]))
        bad(path, `コレクション「${field.type === "ref" ? field.to : field.from}」はありません`);
      if (field.type === "formula" && !field.expr) bad(`${path}.expr`, "必須です");
      if (field.type === "list") {
        if (where === "list") bad(path, "list の中に list は置けません");
        else fieldsShape(`${path}.fields`, field.fields ?? null, "list");
      }
      if ("pattern" in field && field.pattern) {
        try {
          if (field.pattern.length > 200) throw new Error();
          new RegExp(field.pattern, "u");
        } catch {
          bad(`${path}.pattern`, "200 文字までの正規表現が必要です");
        }
      }
      if (field.default !== undefined && !isExpression(field.default)) {
        const found: Problem[] = [];
        record({ v: { ...field, required: false } as Field }, { v: field.default }, { zone: bp.timezone ?? "UTC" }, found);
        if (found[0]) bad(`${path}.default`, found[0].message);
      }
    }
  }
  const checksShape = (at: string, list: unknown) => {
    if (list === undefined) return;
    if (!Array.isArray(list)) return bad(at, "配列が必要です");
    list.forEach((c, i) => shape(`${at}[${i}]`, c, { check: "string", message: "string" }, ["check", "message"]));
  };

  for (const [name, value] of entries("collections", bp.collections, NAME)) {
    const at = `collections.${name}`;
    if (!shape(at, value, {
      label: "string", description: "string", fields: "object", rules: "array", unique: "array", sort: "string", ask: "object", faceId: "boolean",
    }, ["fields"])) continue;
    const c = value as unknown as Collection;
    if (c.ask && shape(`${at}.ask`, c.ask, { create: "any", update: "any", delete: "any" }))
      for (const [verb, ask] of Object.entries(c.ask)) if (ask !== true && typeof ask !== "string") bad(`${at}.ask.${verb}`, "true か式が必要です");
    fieldsShape(`${at}.fields`, c.fields, "collection");
    checksShape(`${at}.rules`, c.rules);
    c.unique?.forEach((set, i) => {
      if (!Array.isArray(set) || !set.length || set.some((f) => !c.fields[f] || isComputed(c.fields[f]!)))
        bad(`${at}.unique[${i}]`, "このコレクションの項目名の配列が必要です");
    });
    for (const key of (c.sort ?? "").split(",").filter(Boolean)) {
      const field = key.trim().replace(/^-/, "");
      if (!c.fields[field] && !isSystemField(field)) bad(`${at}.sort`, `${field} という項目はありません`);
    }
  }
  for (const [name, value] of entries("actions", bp.actions, NAME)) {
    const at = `actions.${name}`;
    if (RESERVED.has(name)) bad(at, "標準の道具と同じ名前です");
    if (!shape(at, value, {
      label: "string", description: "string", on: "string", input: "object", require: "array", ask: "any", faceId: "boolean", steps: "array",
    }, ["steps"])) continue;
    const a = value as unknown as Action;
    if (a.ask !== undefined && a.ask !== true && typeof a.ask !== "string") bad(`${at}.ask`, "true か式が必要です");
    if (a.on !== undefined && !bp.collections[a.on]) bad(`${at}.on`, `コレクション「${a.on}」はありません`);
    if (a.input) fieldsShape(`${at}.input`, a.input, "input");
    checksShape(`${at}.require`, a.require);
    a.steps.forEach((step, i) => {
      const path = `${at}.steps[${i}]`;
      if (!shape(path, step, {
        if: "string", each: "string", set: "object", create: "string", as: "string", update: "string",
        delete: "any", where: "string",
      })) return;
      const s = step as Step;
      const targets = [s.create, s.update, typeof s.delete === "string" ? s.delete : undefined];
      if ([s.create, s.update, s.delete].filter((v) => v !== undefined).length > 1)
        bad(path, "create, update, delete は 1 つの手順に 1 つだけです");
      for (const t of targets)
        if (t !== undefined && !bp.collections[t]) bad(path, `コレクション「${t}」はありません`);
      const other = s.update !== undefined || typeof s.delete === "string";
      if (other !== (s.where !== undefined)) bad(`${path}.where`, "where は、別のコレクションを update / delete するときに必須です");
      if (!other && s.create === undefined && !a.on) bad(path, "対象の 1 件を変えるには、操作に on が必要です");
      if (s.create === undefined && !s.update && !s.delete && !s.set) bad(path, "この手順は何もしません");
      if (s.delete !== undefined && (s.set || (s.delete !== true && typeof s.delete !== "string")))
        bad(path, "delete は true かコレクション名で、set とは一緒に使えません");
      if (s.as !== undefined && (s.create === undefined || s.each || !FIELD_NAME.test(s.as)))
        bad(`${path}.as`, "as は、each のない create で使う名前です");
    });
  }
  const permission = (at: string, value: unknown, collection: Collection | null) => {
    if (typeof value === "boolean" || value === "ask") return;
    if (!shape(at, value, { where: "string", fields: "array", ask: "any" })) return;
    const g = value as Grant;
    if (g.ask !== undefined && g.ask !== true && typeof g.ask !== "string") bad(`${at}.ask`, "true か式が必要です");
    for (const f of g.fields ?? [])
      if (collection && !collection.fields[f] && !isSystemField(f)) bad(`${at}.fields`, `${f} という項目はありません`);
  };
  for (const [name, value] of entries("roles", bp.roles, NAME)) {
    const at = `roles.${name}`;
    if (BUILTIN_ROLES.includes(name)) bad(at, "owner, banto, system は最初からある役割で、変えられません");
    if (!shape(at, value, {
      label: "string", description: "string", can: "object", run: "object", approve: "any",
      journal: "boolean", undo: "boolean", upload: "boolean", limit: "string",
    })) continue;
    const role = value as unknown as Role;
    for (const [c, grants] of Object.entries(role.can ?? {})) {
      const collection = bp.collections[c];
      if (c !== "*" && !collection) bad(`${at}.can.${c}`, "このコレクションはありません");
      if (typeof grants === "boolean" || grants === "read") continue;
      if (!shape(`${at}.can.${c}`, grants, { read: "any", create: "any", update: "any", delete: "any" })) continue;
      for (const [verb, p] of Object.entries(grants)) {
        permission(`${at}.can.${c}.${verb}`, p, collection ?? null);
        if (c === "*" && typeof p === "object") bad(`${at}.can.*.${verb}`, "* には true, false, \"ask\" だけを書けます");
      }
      if (typeof grants.read === "object" && grants.read.ask) bad(`${at}.can.${c}.read`, "読み取りは伺いにできません");
      if (grants.read === "ask") bad(`${at}.can.${c}.read`, "読み取りは伺いにできません");
    }
    for (const [a, p] of Object.entries(role.run ?? {})) {
      if (a !== "*" && !bp.actions?.[a]) bad(`${at}.run.${a}`, "この操作はありません");
      permission(`${at}.run.${a}`, p, null);
      if (typeof p === "object" && p.fields) bad(`${at}.run.${a}.fields`, "操作に fields は使えません");
    }
    if (role.approve !== undefined && typeof role.approve !== "boolean" && !Array.isArray(role.approve))
      bad(`${at}.approve`, "true か、コレクションと操作の名前の配列が必要です");
    if (role.limit !== undefined && !parseLimit(role.limit)) bad(`${at}.limit`, "10/minute のように書きます（second minute hour day）");
  }
  for (const key of ["session", "sessionMax"] as const) {
    const ms = typeof bp[key] === "string" ? duration(bp[key]) : 0;
    if (ms === null || ms < 0 || ms > SESSION_MAX_MS) bad(key, "8h のように、0m から 7d までで書きます");
  }
  if (typeof bp.agentLimit === "string" && !parseLimit(bp.agentLimit)) bad("agentLimit", "1000/hour のように書きます（second minute hour day）");
  for (const [name, value] of entries("hooks", bp.hooks, NAME)) {
    const at = `hooks.${name}`;
    if (!shape(at, value, { on: "any", when: "string", url: "string", body: "any" }, ["on", "url"])) continue;
    const url = (value as Data).url as string;
    if (!/^https?:\/\//.test(url) && !/^\$[A-Z][A-Z0-9_]*$/.test(url))
      bad(`${at}.url`, "http(s) の URL か、環境変数を指す $名前 が必要です");
    for (const event of [(value as Data).on].flat()) {
      const [head, verb, more] = String(event).split(".");
      const known =
        (head === "run" && bp.actions?.[verb!]) || event === "ask.create" ||
        (bp.collections[head!] && ["create", "update", "delete"].includes(verb!));
      if (!known || more) bad(`${at}.on`, `「${event}」という出来事はありません（例: bookings.create, run.cancel_booking, ask.create）`);
    }
  }
  for (const [name, value] of entries("jobs", bp.jobs, NAME)) {
    const at = `jobs.${name}`;
    if (!shape(at, value, { every: "string", run: "string", where: "string" }, ["every", "run"])) continue;
    const job = value as { every: string; run: string; where?: string };
    if ((duration(job.every) ?? 0) < 60_000) bad(`${at}.every`, "1m 以上の間隔が必要です（例: 15m, 1h, 1d）");
    const action = bp.actions?.[job.run];
    if (!action) bad(`${at}.run`, "この操作はありません");
    else if (!!action.on !== (job.where !== undefined)) bad(`${at}.where`, "対象を持つ操作には where が必要で、持たない操作には書けません");
  }
  for (const [name, config] of entries("plugins", bp.plugins, NAME)) {
    const plugin = plugins.find((p) => p.name === name);
    if (!plugin) bad(`plugins.${name}`, `この部品は入っていません（使えるもの: ${plugins.map((p) => p.name).join(", ") || "なし"}）`);
    else if (kindOf(config) !== "object") bad(`plugins.${name}`, "オブジェクトが必要です");
    // 台帳の形が崩れていると、部品は安心して設定を調べられない。
    else if (!problems.length) plugin.check(config as Data, bp, (at, message) => bad(`plugins.${name}${at ? `.${at}` : ""}`, message));
  }
  // 形が崩れたまま式を調べても、二次的な間違いが並ぶだけになる。
  if (problems.length) throwProblems(problems);
  expressions(bp, bad);
  if (problems.length) throwProblems(problems);
  return bp;
}

const throwProblems = (problems: Problem[]): never =>
  fail("invalid", `設計図に ${problems.length} 件の間違いがあります`, "details の場所をすべて直して、もう一度送ってください。", problems);

export const isExpression = (value: unknown): value is string =>
  typeof value === "string" && value.startsWith("=");

function expressions(bp: Blueprint, bad: (field: string, message: string) => void) {
  const now = new Date();
  const someone = actorVar({ id: "x", name: "x", role: "x", kind: "agent" });
  const attempt = (at: string, source: string, make: Partial<Scope>) => {
    try {
      compile(source, scope({ blueprint: bp, params: new Params(), now, ...make }));
    } catch (e) {
      if (!(e instanceof BantoError)) throw e;
      bad(at, e.hint ? `${e.message}（${e.hint}）` : e.message);
    }
  };
  const row = (collection: string) => ({ row: { collection, alias: "r" } });
  const values = (at: string, set: Data, fields: Record<string, Field>, make: Partial<Scope>) => {
    for (const [name, value] of Object.entries(set)) {
      const field = fields[name];
      if (!field) bad(`${at}.${name}`, `この項目はありません（ある項目: ${Object.keys(fields).join(", ")}）`);
      else if (isComputed(field)) bad(`${at}.${name}`, "計算項目には書き込めません");
      else if (isExpression(value)) attempt(`${at}.${name}`, value.slice(1), make);
      else {
        const found: Problem[] = [];
        record({ v: { ...field, required: false } as Field }, { v: value }, { zone: bp.timezone ?? "UTC" }, found);
        if (found[0]) bad(`${at}.${name}`, `${found[0].message}（式は "=" で始めます）`);
      }
    }
  };

  for (const [name, c] of Object.entries(bp.collections)) {
    const at = `collections.${name}`;
    for (const [f, field] of Object.entries(c.fields)) {
      if (isExpression(field.default)) attempt(`${at}.fields.${f}.default`, field.default.slice(1), { vars: { actor: someone } });
      if (field.type === "rollup") {
        const via = bp.collections[field.from]!.fields[field.via];
        if (via?.type !== "ref" || via.to !== name || via.multiple)
          bad(`${at}.fields.${f}.via`, `${field.from} の中で ${name} を指す ref の項目が必要です`);
        if (!["count", "sum", "min", "max"].includes(field.op)) bad(`${at}.fields.${f}.op`, "count, sum, min, max のどれかです");
        else if ((field.op !== "count") !== (field.field !== undefined))
          bad(`${at}.fields.${f}.field`, "sum, min, max には必須で、count には書けません");
      }
      if (isComputed(field)) attempt(`${at}.fields.${f}`, f, row(name));
    }
    c.rules?.forEach((r, i) => attempt(`${at}.rules[${i}].check`, r.check, row(name)));
    for (const [verb, ask] of Object.entries(c.ask ?? {}))
      if (typeof ask === "string") attempt(`${at}.ask.${verb}`, ask, { vars: { actor: someone, before: beforeVar(c, null) }, ...row(name) });
  }
  for (const [name, a] of Object.entries(bp.actions ?? {})) {
    const at = `actions.${name}`;
    const input: Var = { kind: "value", value: {}, fields: a.input ?? {} };
    const vars: Record<string, Var> = { actor: someone, input };
    if (a.on) vars.target = { kind: "row", collection: a.on, id: null };
    const own = a.on ? row(a.on) : {};
    a.require?.forEach((r, i) => attempt(`${at}.require[${i}].check`, r.check, { vars, ...own }));
    if (typeof a.ask === "string") attempt(`${at}.ask`, a.ask, { vars, ...own });
    for (const [f, field] of Object.entries(a.input ?? {}))
      if (isExpression(field.default)) attempt(`${at}.input.${f}.default`, field.default.slice(1), { vars: { actor: someone } });
    a.steps.forEach((step, i) => {
      const path = `${at}.steps[${i}]`;
      const local = { ...vars };
      if (step.each) {
        const m = /^input\.(\w+)$/.exec(step.each);
        const field = m ? a.input?.[m[1]!] : undefined;
        if (field?.type === "list") local.item = { kind: "value", value: {}, fields: field.fields };
        else bad(`${path}.each`, "input. に続けて、list 型の入力の名前が必要です");
      }
      if (step.if) attempt(`${path}.if`, step.if, { vars: local, ...own });
      const other = step.update ?? (typeof step.delete === "string" ? step.delete : undefined);
      if (other) attempt(`${path}.where`, step.where!, { vars: local, ...row(other) });
      const into = step.create ?? step.update ?? a.on;
      if (step.set && into)
        values(`${path}.set`, step.set, bp.collections[into]!.fields, {
          vars: local,
          ...(step.create ? {} : row(into)),
        });
      if (step.as) vars[step.as] = { kind: "row", collection: step.create!, id: null };
    });
  }
  for (const [name, role] of Object.entries(bp.roles ?? {})) {
    const at = `roles.${name}`;
    const vars = { actor: someone };
    for (const [c, grants] of Object.entries(role.can ?? {}))
      if (typeof grants === "object")
        for (const [verb, p] of Object.entries(grants))
          if (typeof p === "object") {
            if (p.where) attempt(`${at}.can.${c}.${verb}.where`, p.where, { vars, ...row(c) });
            if (typeof p.ask === "string") attempt(`${at}.can.${c}.${verb}.ask`, p.ask, { vars, ...row(c) });
          }
    for (const [a, p] of Object.entries(role.run ?? {}))
      if (typeof p === "object") {
        const action = bp.actions?.[a];
        const make: Partial<Scope> = {
          vars: { ...vars, input: { kind: "value", value: {}, fields: action?.input ?? {} } },
          ...(action?.on ? row(action.on) : {}),
        };
        if (p.where && !action?.on) bad(`${at}.run.${a}.where`, "where は、対象（on）を持つ操作にだけ使えます");
        else if (p.where) attempt(`${at}.run.${a}.where`, p.where, make);
        if (typeof p.ask === "string") attempt(`${at}.run.${a}.ask`, p.ask, make);
      }
  }
  for (const [name, hook] of Object.entries(bp.hooks ?? {})) {
    for (const event of [hook.on].flat()) {
      const [head, verb] = event.split(".") as [string, string];
      const on = head === "run" ? bp.actions?.[verb]?.on : event === "ask.create" ? undefined : head;
      const make: Partial<Scope> = { vars: { actor: someone, ...(event === "ask.create" ? { ask: ASK } : {}) }, ...(on ? row(on) : {}) };
      if (hook.when) attempt(`hooks.${name}.when`, hook.when, make);
      walk(hook.body, (e) => attempt(`hooks.${name}.body`, e.slice(1), make));
    }
  }
  for (const [name, job] of Object.entries(bp.jobs ?? {})) {
    const on = bp.actions?.[job.run]?.on;
    if (job.where && on) attempt(`jobs.${name}.where`, job.where, row(on));
  }
}

function walk(value: unknown, visit: (expression: string) => void) {
  if (isExpression(value)) visit(value);
  else if (value && typeof value === "object") for (const v of Object.values(value)) walk(v, visit);
}

/** 暴走の歯止め。ふつうの仕事では届かず、同じことを繰り返す AI は 1 時間のうちに止まる。まとめて 500 件作るのも 1 回と数える。 */
export const AGENT_LIMIT = "1000/hour";
export const SESSION = "8h";
export const SESSION_MAX = "24h";
const SESSION_MAX_MS = 7 * 86_400_000;

/** 上限を緩めているか。回数か、時間あたりの速さの、どちらかでも増えるなら緩めている。 */
function looser(before = AGENT_LIMIT, after = AGENT_LIMIT) {
  const [a, b] = [parseLimit(before)!, parseLimit(after)!];
  return b.count > a.count || b.count / b.ms > a.count / a.ms;
}

export function parseLimit(text: string): { count: number; ms: number } | null {
  const m = /^(\d{1,6})\/(second|minute|hour|day)$/.exec(text);
  if (!m || !Number(m[1])) return null;
  return { count: Number(m[1]), ms: { second: 1000, minute: 60_000, hour: 3_600_000, day: 86_400_000 }[m[2]!]! };
}

/** 省略した書き方を、いつも同じ形にそろえる。null は「できない」。 */
export function normalizePermission(p: Permission | undefined): Grant | null {
  if (!p) return null;
  if (p === true) return {};
  if (p === "ask") return { ask: true };
  return p;
}

/** RFC 7396 の差分。null を書いた場所は消える。 */
export function mergePatch(target: unknown, patch: unknown): unknown {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return patch;
  const base: Data =
    target !== null && typeof target === "object" && !Array.isArray(target) ? { ...(target as Data) } : {};
  for (const [key, value] of Object.entries(patch as Data)) {
    if (["__proto__", "constructor", "prototype"].includes(key)) continue;
    if (value === null) delete base[key];
    else base[key] = mergePatch(base[key], value);
  }
  return base;
}

export type Change = PluginChange;

const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
/** キーの並びに左右されない JSON。 */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

/** 承認の伺いを知らせる通知の中で、ask.url のように使える値。 */
export const ASK: Var = {
  kind: "value", value: {},
  fields: { id: { type: "text" }, url: { type: "text" }, title: { type: "text" }, reason: { type: "text" } },
};

/** 変える前の値。before.price のように使う。 */
export const beforeVar = (c: Collection, data: Data | null): Var => ({
  kind: "value", value: data ?? {}, fields: Object.fromEntries(Object.entries(c.fields).filter(([, f]) => !isComputed(f))),
});

/** 役割にだけ付いた確認の条件。番頭には役割の条件が効かないので、店の人の思い込みとずれやすい。 */
export function askNotes(bp: Blueprint): string[] {
  const notes: string[] = [];
  for (const [name, role] of Object.entries(bp.roles ?? {})) {
    const who = role.label ?? name;
    for (const [action, p] of Object.entries(role.run ?? {}))
      if (typeof p === "object" && typeof p.ask === "string" && !bp.actions?.[action]?.ask)
        notes.push(`「${bp.actions?.[action]?.label ?? action}」の確認（${p.ask}）は「${who}」にだけ効き、番頭には効かない。番頭にも確かめさせるなら、actions.${action}.ask に書く。`);
    for (const [collection, can] of Object.entries(role.can ?? {}))
      if (typeof can === "object")
        for (const verb of ["create", "update", "delete"] as const) {
          const p = can[verb];
          if (typeof p === "object" && typeof p.ask === "string" && !bp.collections[collection]?.ask?.[verb])
            notes.push(`${collection} の ${verb} の確認（${p.ask}）は「${who}」にだけ効き、番頭には効かない。番頭にも確かめさせるなら、collections.${collection}.ask.${verb} に書く。`);
        }
  }
  return notes;
}

/**
 * 役割に付いた条件つきの確認を、操作そのものへ移す。
 * はじめの版では役割にしか書けなかったので、そのままだと、店の人が決めた確認が番頭には効かない。
 */
export function liftAsks(bp: Blueprint): Blueprint | null {
  const next = structuredClone(bp);
  const found = new Map<string, string[]>();
  for (const role of Object.values(next.roles ?? {}))
    for (const [name, p] of Object.entries(role.run ?? {})) {
      if (typeof p !== "object" || typeof p.ask !== "string" || !bp.actions?.[name] || bp.actions[name]!.ask) continue;
      found.set(name, [...new Set([...(found.get(name) ?? []), p.ask])]);
      const { ask: _, ...rest } = p;
      role.run![name] = Object.keys(rest).length ? rest : true;
    }
  for (const [name, asks] of found) next.actions![name]!.ask = asks.length === 1 ? asks[0]! : asks.map((a) => `(${a})`).join(" or ");
  return found.size ? next : null;
}

/** 本人を確かめる決まりそのものを緩める変更。これだけは、開いている間でも、もう 1 度端末で確かめる。 */
export const loosensProof = (changes: Change[]) => changes.some((c) => c.careful && (
  c.path === "session" || c.path === "sessionMax" || c.path.endsWith(".faceId") || ((c.before as Data | null)?.faceId === true && (c.after as Data | null)?.faceId !== true)));

/** 承認の条件が付いた操作と、それが書く項目。ここを変えられると、承認が抜け道だらけになる。 */
function guarded(bp: Blueprint) {
  const actions = new Set(
    Object.entries(bp.actions ?? {})
      .filter(([name, a]) => a.ask || Object.values(bp.roles ?? {}).some((r) => {
        const p = r.run?.[name];
        return p === "ask" || (typeof p === "object" && !!p.ask);
      }))
      .map(([name]) => name),
  );
  const written = (action: Action) =>
    action.steps.flatMap((s) => Object.keys(s.set ?? {}).map((f) => `${s.create ?? s.update ?? action.on}.${f}`));
  const asked = new Set(Object.entries(bp.collections).filter(([, c]) => c.ask).map(([name]) => name));
  const touches = (action: Action | undefined) =>
    !!action?.steps.some((s) => asked.has(String(s.create ?? s.update ?? (typeof s.delete === "string" ? s.delete : action.on))));
  for (const [name, a] of Object.entries(bp.actions ?? {})) if (a.faceId) actions.add(name);
  return { actions, written, touches, fields: new Set([...actions].flatMap((name) => written(bp.actions![name]!))) };
}

type Ask = true | string | undefined;
/** 確認の条件を、きつくしただけか。言い切れるものだけを true にし、分からないものは緩めたとみなす。 */
export function tighter(before: Ask, after: Ask): boolean {
  if (same(before ?? null, after ?? null) || !before || after === true) return true;
  if (before === true || !after) return false;
  // or はいちばん弱く結び付くので、頭が同じなら、条件は増えただけ。
  if (after.startsWith(`${before} or `) || after.startsWith(`(${before}) or `)) return true;
  const [a, b] = [before, after].map((x) => /^([\w.]+)\s*([<>]=?)\s*(\d+(?:\.\d+)?)$/.exec(x.trim()));
  if (!a || !b || a[1] !== b[1] || a[2] !== b[2]) return false;
  return a[2]!.startsWith(">") ? Number(b[3]) <= Number(a[3]) : Number(b[3]) >= Number(a[3]);
}

function narrowerGrant(before: Grant | null, after: Grant | null): boolean {
  if (!after) return true;
  if (!before) return false;
  const fields = !before.fields || (!!after.fields && after.fields.every((f) => before.fields!.includes(f)));
  return fields && (!before.where || before.where === after.where) && tighter(before.ask, after.ask);
}

/** 役割にできることを、減らしただけか。 */
function narrower(before: Role, after: Role): boolean {
  const verbs = ["read", "create", "update", "delete"] as const;
  const keys = (a: object = {}, b: object = {}) => new Set(["*", ...Object.keys(a), ...Object.keys(b)]);
  const pick = <T>(map: Record<string, T> | undefined, key: string) => (map && Object.hasOwn(map, key) ? map[key] : map?.["*"]);
  const can = (role: Role, key: string, verb: (typeof verbs)[number]) => {
    const p = pick(role.can, key);
    return p === "read" ? (verb === "read" ? {} : null) : normalizePermission(typeof p === "object" ? p[verb] : p);
  };
  const approve = !after.approve || before.approve === true
    || (Array.isArray(before.approve) && Array.isArray(after.approve) && after.approve.every((x) => (before.approve as string[]).includes(x)));
  return approve
    && (["journal", "undo", "upload"] as const).every((k) => !after[k] || before[k])
    && (before.limit === after.limit || (!!before.limit && !!after.limit && !looser(before.limit, after.limit)))
    && [...keys(before.run, after.run)].every((k) => narrowerGrant(normalizePermission(pick(before.run, k)), normalizePermission(pick(after.run, k))))
    && [...keys(before.can, after.can)].every((k) => verbs.every((v) => narrowerGrant(can(before, k, v), can(after, k, v))));
}

/**
 * careful は、人の承認が要る変更。元に戻せる変更は任せ、次の 2 つだけを止める。
 * 外へ出たら戻せないもの（公開の範囲、通知の宛先）と、AI が自分への歯止めを外すもの（役割、承認の条件）。
 */
export function diff(before: Blueprint, after: Blueprint, plugins: readonly AnyPlugin[] = []): Change[] {
  const changes: Change[] = [];
  const guard = guarded(before);
  const plain = (field: unknown) => ({ ...(field as Data | undefined), label: null, description: null });
  const words = (value: Data) => {
    if (!value || typeof value !== "object") return value;
    const { label: _, description: __, labels: ___, ...rest } = value;
    return rest;
  };
  type Judge = (kind: Change["kind"], name: string, before: unknown, after: unknown) => boolean;
  function section(at: string, a: Record<string, unknown> = {}, b: Record<string, unknown> = {}, careful: Judge, inner?: (name: string, path: string, a: Data, b: Data) => void) {
    for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const path = `${at}.${name}`;
      if (!(name in a)) changes.push({ path, kind: "add", careful: careful("add", name, undefined, b[name]) });
      else if (!(name in b)) changes.push({ path, kind: "remove", careful: careful("remove", name, a[name], undefined) });
      else if (same(a[name], b[name])) continue;
      else if (inner) inner(name, path, a[name] as Data, b[name] as Data);
      else {
        const wordsOnly = same(words(a[name] as Data), words(b[name] as Data));
        changes.push({ path, kind: "change", careful: !wordsOnly && careful("change", name, a[name], b[name]) });
      }
    }
  }
  for (const key of ["name", "description", "timezone"] as const)
    if (before[key] !== after[key]) changes.push({ path: key, kind: before[key] ? "change" : "add", careful: false });

  if (before.agentLimit !== after.agentLimit)
    changes.push({ path: "agentLimit", kind: !before.agentLimit ? "add" : !after.agentLimit ? "remove" : "change", careful: looser(before.agentLimit, after.agentLimit) });

  for (const [key, usual] of [["session", SESSION], ["sessionMax", SESSION_MAX]] as const)
    if (before[key] !== after[key])
      changes.push({ path: key, kind: !before[key] ? "add" : !after[key] ? "remove" : "change", careful: duration(after[key] ?? usual)! > duration(before[key] ?? usual)! });

  const holds = (collection: string) => [...guard.fields].some((f) => f.startsWith(`${collection}.`));
  section("collections", before.collections, after.collections, (kind, name) => kind === "remove" && (holds(name) || !!before.collections[name]!.ask || !!before.collections[name]!.faceId), (collection, path, a, b) => {
    section(`${path}.fields`, a.fields as Data, b.fields as Data, (kind, field, old, now) =>
      kind !== "add" && !same(plain(old), plain(now)) && Object.values((a.ask as Collection["ask"]) ?? {}).some((ask) => typeof ask === "string" && new RegExp(`\\b${field}\\b`).test(ask)) ||
      kind !== "add" && guard.fields.has(`${collection}.${field}`) && !!(old as Field).locked && !(now as Field | undefined)?.locked);
    const rest = ({ fields: _, ...c }: Data) => c;
    for (const key of new Set([...Object.keys(rest(a)), ...Object.keys(rest(b))]))
      if (!same(a[key], b[key]))
        changes.push({ path: `${path}.${key}`, kind: a[key] === undefined ? "add" : b[key] === undefined ? "remove" : "change", careful: (key === "faceId" && !!a.faceId) || key === "ask" && !(["create", "update", "delete"] as const).every((v) => tighter((a.ask as Collection["ask"])?.[v], (b.ask as Collection["ask"])?.[v])) });
  });
  // 定期実行は人に尋ねずに動くので、確認の付いた台帳に届く道を、黙って作らせない。
  const scheduled = new Set([before, after].flatMap((bp) => Object.values(bp.jobs ?? {}).map((j) => j.run)));
  // 確認を足すだけ、きつくするだけなら、人を待たせない。
  const onlyTighter = (old: unknown, now: unknown) =>
    !!old && !!now && same({ ...words(old as Data), ask: null, faceId: null }, { ...words(now as Data), ask: null, faceId: null }) && (!(old as Action).faceId || !!(now as Action).faceId) && tighter((old as Action).ask, (now as Action).ask);
  section("actions", before.actions as Data, after.actions as Data, (_, name, old, now) => !onlyTighter(old, now) && (
    guard.actions.has(name) || (scheduled.has(name) && guard.touches(now as Action | undefined)) || (!!now && guard.written(now as Action).some((f) => guard.fields.has(f)))));
  section("roles", before.roles as Data, after.roles as Data, (kind, name, old, now) => (kind === "change" && !narrower(old as Role, now as Role)) || (kind === "add" && name === "public"));
  section("hooks", before.hooks as Data, after.hooks as Data, (kind) => kind !== "remove");
  section("jobs", before.jobs as Data, after.jobs as Data, (kind, _, __, now) => kind !== "remove" && (guard.actions.has((now as Job).run) || guard.touches(after.actions?.[(now as Job).run])));
  const at = (bp: Blueprint, path: string) => path.split(".").reduce<unknown>((v, key) => (v as Data | undefined)?.[key], bp);
  const parts: Change[] = [...new Set([...Object.keys(before.plugins ?? {}), ...Object.keys(after.plugins ?? {})])].flatMap((name) => {
    const [old, now] = [before.plugins?.[name] ?? null, after.plugins?.[name] ?? null];
    if (same(old, now)) return [];
    const own = plugins.find((p) => p.name === name)?.changes?.(old, now);
    if (own) return own.map((c) => ({ ...c, path: `plugins.${name}${c.path ? `.${c.path}` : ""}` }));
    return [{ path: `plugins.${name}`, kind: !old ? "add" as const : !now ? "remove" as const : "change" as const, careful: true, before: old, after: now }];
  });
  return [
    ...changes.map((c) => (c.careful ? { ...c, before: at(before, c.path) ?? null, after: at(after, c.path) ?? null } : c)),
    ...parts,
  ];
}
