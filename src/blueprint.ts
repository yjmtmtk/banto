import { BantoError, fail } from "./errors.ts";
import { actorVar, compile, daysOf, type Node, parse, sentVar, type Scope, scope, computeAll, namesNobody, type Var } from "./expr.ts";
import { SIGNATURES } from "./inbox.ts";
import { scheduleProblems } from "./schedule.ts";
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
  type Inbox,
  type Job,
  type Permission,
  type Role,
  type Signature,
  type Step,
  type Trigger,
  type Verb,
  type When,
} from "./types.ts";

export const EMPTY: Blueprint = { name: "New workspace", collections: {} };
export const VERBS: Verb[] = ["read", "create", "update", "delete"];
/** Roles that always exist. owner is the person in charge, banto is the AI that runs the workspace for them. */
export const BUILTIN_ROLES = ["owner", "banto", "system"];
/** Whether a role runs an action, asking or not. */
const runs = (role: Role, action: string) => !!role.run && !!(Object.hasOwn(role.run, action) ? role.run[action] : role.run["*"]);

const NAME = /^[a-z][a-z0-9_]{0,39}$/;
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
/** Action names become MCP tool names too, so they cannot repeat the standard ones. */
export const RESERVED = new Set([
  "describe", "openapi", "check", "guide", "hook_secret", "shortcuts", "save_shortcut", "share_shortcut", "remove_shortcut", "find", "get", "summarize", "free_time", "create", "update", "delete", "run", "journal", "undo",
  "asks", "decide", "plan", "apply", "blueprint", "members", "save_member", "issue_key", "revoke_key",
  "purge", "history", "restore", "prepare", "prepared", "preview", "preview_link", "release", "dump", "load", "files", "file_link", "upload", "upload_link", "uploads", "delete_file", "catch_up", "note", "messages", "retry", "help", "invite", "join", "ask", "open",
]);

const INDEX_MAX = 8;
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
 * Checks a blueprint. Returns every mistake at once, because one at a time costs an AI many round trips.
 * Expressions are compiled to SQL here, so unknown names and typos are found before anything runs.
 */
export function validate(input: unknown, plugins: readonly AnyPlugin[] = []): Blueprint {
  const problems: Problem[] = [];
  const bad = (field: string, message: string) => void problems.push({ field, message });

  function shape(at: string, value: unknown, allowed: Shape, need: string[] = []): value is Data {
    if (kindOf(value) !== "object") {
      bad(at || "blueprint", "must be an object");
      return false;
    }
    let ok = true;
    const data = value as Data;
    for (const [key, v] of Object.entries(data)) {
      const want = Object.hasOwn(allowed, key) ? allowed[key] : undefined;
      if (!want) {
        bad(at ? `${at}.${key}` : key, `there is no such setting (you can use: ${Object.keys(allowed).join(", ")})`);
        ok = false;
      } else if (want !== "any" && kindOf(v) !== want) {
        bad(at ? `${at}.${key}` : key, `must be ${want}${want === "array" && typeof v === "string" ? `, such as ${JSON.stringify([v])}` : ""}`);
        ok = false;
      }
    }
    for (const key of need)
      if (data[key] === undefined) {
        bad(at ? `${at}.${key}` : key, "is required");
        ok = false;
      }
    return ok;
  }
  const entries = (at: string, value: unknown, pattern: RegExp): [string, unknown][] => {
    if (value === undefined) return [];
    if (kindOf(value) !== "object") {
      bad(at, "must be an object");
      return [];
    }
    return Object.entries(value as Data).filter(([name]) => {
      if (pattern.test(name)) return true;
      bad(`${at}.${name}`, `names start with a ${pattern === NAME ? "lowercase letter and use lowercase letters" : "letter and use letters"}, digits and _, up to 40 characters. Put the display name in label`);
      return false;
    });
  };

  shape("", input, {
    name: "string", description: "string", timezone: "string", collections: "object",
    actions: "object", roles: "object", hooks: "object", jobs: "object", when: "object", inbox: "object", plugins: "object", agentLimit: "string", session: "string", sessionMax: "string", keepFiles: "string",
  }, ["name", "collections"]);
  if (kindOf((input as Data | null)?.collections) !== "object") throwProblems(problems);
  const bp = structuredClone(input) as unknown as Blueprint;
  try {
    offsetMinutes(new Date(), bp.timezone ?? "UTC");
  } catch {
    bad("timezone", `there is no time zone "${bp.timezone}" (such as Asia/Tokyo)`);
    bp.timezone = "UTC";
  }

  function fieldsShape(at: string, fields: unknown, where: "collection" | "input" | "list") {
    for (const [name, value] of entries(at, fields, FIELD_NAME)) {
      const path = `${at}.${name}`;
      if (/^(and|or|not|in|true|false|null)$/.test(name)) {
        bad(path, "is a word used in expressions, so a field cannot have this name");
        continue;
      }
      if (where === "input" && ["id", "version", "reason", "requestId", "preview"].includes(name)) {
        bad(path, "every action already takes an argument with this name");
        continue;
      }
      if (where === "collection" && isSystemField(name)) {
        bad(path, "Banto adds a field with this name to every record");
        continue;
      }
      const type = (value as Data | null)?.type as Field["type"];
      if (typeof type !== "string" || !Object.hasOwn(FIELD_SHAPES, type)) {
        bad(`${path}.type`, `must be one of ${Object.keys(FIELD_SHAPES).join(" / ")}`);
        continue;
      }
      if (!shape(path, value, { ...COMMON, ...FIELD_SHAPES[type] })) continue;
      const field = value as unknown as Field;
      if (where !== "collection" && (isComputed(field) || field.unique || field.locked))
        bad(path, "formula, rollup, unique and locked only work on fields of a collection");
      if (isComputed(field) && (field.required || field.unique || field.locked || field.default !== undefined))
        bad(path, "a computed field cannot be required, unique or locked, or have a default");
      if (field.type === "select" && (!field.options?.length || field.options.some((o) => typeof o !== "string")))
        bad(`${path}.options`, "needs at least one option, as text");
      if (field.type === "select" && Object.entries(field.labels ?? {}).some(([o, l]) => !field.options?.includes(o) || typeof l !== "string"))
        bad(`${path}.labels`, "must map options to their display names");
      if ((field.type === "ref" && !bp.collections[field.to]) || (field.type === "rollup" && !bp.collections[field.from]))
        bad(path, `there is no collection "${field.type === "ref" ? field.to : field.from}"`);
      if (field.type === "formula" && !field.expr) bad(`${path}.expr`, "is required");
      if (field.type === "list") {
        if (where === "list") bad(path, "a list cannot contain a list");
        else fieldsShape(`${path}.fields`, field.fields ?? null, "list");
      }
      if ("pattern" in field && field.pattern) {
        try {
          if (field.pattern.length > 200) throw new Error();
          new RegExp(field.pattern, "u");
        } catch {
          bad(`${path}.pattern`, "must be a regular expression of up to 200 characters");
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
    if (!Array.isArray(list)) return bad(at, "must be an array");
    list.forEach((c, i) => shape(`${at}[${i}]`, c, { check: "string", message: "string" }, ["check", "message"]));
  };

  // Everything below looks into them.
  const before = problems.length;
  for (const [name, c] of Object.entries(bp.collections)) for (const [what, part] of [["", c], [".fields", c?.fields]] as const) if (kindOf(part) !== "object") { bad(`collections.${name}${what}`, "must be an object"); break; }
  if (problems.length > before) throwProblems(problems);
  const asksIn = (p: unknown) => p === "ask" || !!(p as Grant | undefined)?.ask;
  const approverShape = (at: string, approver: string | undefined, asked: boolean) => {
    if (approver === undefined) return;
    if (!isExpression(approver) && !/^[a-z0-9][a-z0-9_-]*$/.test(approver)) bad(`${at}.approver`, `is the id of a member, a role, or an expression that gives an id, such as "=${/^[\w.]+$/.test(approver) ? approver : "target.team.head"}"`);
    if (!asked) bad(`${at}.approver`, "goes with ask. Without one, nobody is asked");
  };
  for (const [name, value] of entries("collections", bp.collections, NAME)) {
    const at = `collections.${name}`;
    if (!shape(at, value, {
      label: "string", description: "string", fields: "object", rules: "array", unique: "array", noOverlap: "array", sort: "string", index: "array", single: "boolean", ask: "object", approver: "string", faceId: "boolean", keepFiles: "string", search: "boolean",
    }, ["fields"])) continue;
    const c = value as unknown as Collection;
    if (c.ask && shape(`${at}.ask`, c.ask, { create: "any", update: "any", delete: "any" }))
      for (const [verb, ask] of Object.entries(c.ask)) if (ask !== true && typeof ask !== "string") bad(`${at}.ask.${verb}`, "must be true or an expression");
    approverShape(at, c.approver, !!c.ask || Object.values(bp.roles ?? {}).some((r) => Object.values((r?.can?.[name] ?? {}) as Data).some(asksIn)));
    fieldsShape(`${at}.fields`, c.fields, "collection");
    checksShape(`${at}.rules`, c.rules);
    c.unique?.forEach((entry, i) => {
      if (!Array.isArray(entry) && !shape(`${at}.unique[${i}]`, entry, { fields: "array", where: "string", message: "string" }, ["fields"])) return;
      const set = Array.isArray(entry) ? entry : entry.fields;
      if (!Array.isArray(set) || !set.length || set.some((f) => !c.fields[f] || isComputed(c.fields[f]!)))
        bad(`${at}.unique[${i}]`, "must be an array of this collection's field names, or { fields, where, message }");
    });
    if (Array.isArray(c.noOverlap)) c.noOverlap.forEach((rule, i) => {
      const path = `${at}.noOverlap[${i}]`;
      if (!shape(path, rule, { by: "array", from: "string", to: "string", where: "string", message: "string", max: "any", amount: "string", closed: "object" }, ["from", "to", "message"])) return;
      if (rule.by?.some((f) => !c.fields[f] || isComputed(c.fields[f]!) || "multiple" in c.fields[f]! && c.fields[f].multiple)) bad(`${path}.by`, "must be an array of this collection's field names, with one value each");
      const [from, to] = [c.fields[rule.from]?.type, c.fields[rule.to]?.type];
      if ((to !== "formula" && from !== to) || (from !== "date" && from !== "datetime")) bad(path, "from must be a date or datetime field, and to a field of the same type, or a formula that gives one");
      else if (rule.from === rule.to) bad(`${path}.to`, `must be another field than from: what ends as it starts takes no time. For one a day, use "unique": [["${[...(rule.by ?? []), rule.from].join('", "')}"]]`);
      if (rule.max !== undefined) {
        if (typeof rule.max !== "string" && !(typeof rule.max === "number" && rule.max >= 0)) bad(`${path}.max`, "must be a number or an expression, such as kind.count");
        if (to === "formula") bad(`${path}.to`, "must be a stored field with max, so that a busy calendar stays fast. Give that field a default such as =add(startsAt, minutes, 'minutes')");
      }
      if (rule.closed && shape(`${path}.closed`, rule.closed, { in: "string", from: "string", to: "string", message: "string" }, ["in", "from"])) {
        const other = bp.collections[rule.closed.in]?.fields;
        const types = [rule.closed.from, rule.closed.to].filter((n) => n !== undefined).map((n) => other?.[n]?.type);
        if (!other) bad(`${path}.closed.in`, `there is no collection "${rule.closed.in}"`);
        else if (types.some((t) => t !== types[0] || (t !== "date" && (t !== "datetime" || from === "date")))) bad(`${path}.closed`, from === "date" ? "from and to must be date fields there, because days are booked here" : "from and to must both be date fields, or both datetime fields, of that collection");
        else if (types[0] === "datetime" && !rule.closed.to) bad(`${path}.closed.to`, "is required with times. Only days can do without");
      }
      if (rule.amount !== undefined && (rule.max === undefined || c.fields[rule.amount]?.type !== "number")) bad(`${path}.amount`, "must be a number field of this collection, and goes with max");
    });
    if ((c.index?.length ?? 0) > INDEX_MAX) bad(`${at}.index`, `takes up to ${INDEX_MAX}, because each makes every change a little slower`);
    c.index?.forEach((set, i) => {
      const plain = (f: unknown) => {
        const field = typeof f === "string" ? f.replace(/^-/, "") : "";
        const def = Object.hasOwn(c.fields, field) ? c.fields[field] : undefined;
        return def ? !isComputed(def) && !["markdown", "json", "list"].includes(def.type) && !("multiple" in def && def.multiple) : isSystemField(field);
      };
      if (!Array.isArray(set) || !set.length || set.length > 6 || !set.every(plain) || new Set(set.map((f) => f.replace(/^-/, ""))).size < set.length)
        bad(`${at}.index[${i}]`, 'must be up to 6 stored fields with one value each: first those compared with ==, then the order, such as ["group", "-price"]');
    });
    for (const key of (c.sort ?? "").split(",").filter(Boolean)) {
      const field = key.trim().replace(/^-/, "");
      if (!c.fields[field] && !isSystemField(field)) bad(`${at}.sort`, `there is no field ${field}`);
    }
  }
  for (const [name, value] of entries("actions", bp.actions, NAME)) {
    const at = `actions.${name}`;
    if (RESERVED.has(name)) bad(at, "is the name of a standard tool");
    if (!shape(at, value, {
      label: "string", description: "string", on: "string", input: "object", require: "array", ask: "any", approver: "string", faceId: "boolean", steps: "array", answer: "object",
    }, ["steps"])) continue;
    const a = value as unknown as Action;
    approverShape(at, a.approver, !!a.ask || Object.values(bp.roles ?? {}).some((r) => asksIn(r?.run?.[name] ?? r?.run?.["*"])));
    if (a.ask !== undefined && a.ask !== true && typeof a.ask !== "string") bad(`${at}.ask`, "must be true or an expression");
    if (a.on !== undefined && !bp.collections[a.on]) bad(`${at}.on`, `there is no collection "${a.on}"`);
    if (a.input) fieldsShape(`${at}.input`, a.input, "input");
    checksShape(`${at}.require`, a.require);
    a.steps.forEach((step, i) => {
      const path = `${at}.steps[${i}]`;
      if (!shape(path, step, {
        if: "string", each: "any", set: "object", create: "string", unless: "string", as: "string", update: "string",
        delete: "any", where: "string", find: "string", sort: "string", message: "string",
        tell: "string", title: "string", text: "string", list: "object", once: "string", hidden: "boolean",
      })) return;
      const s = step as Step;
      if (s.each !== undefined && typeof s.each !== "string") {
        if (!shape(`${path}.each`, s.each, { from: "string", where: "string", sort: "string" }, ["from"])) return;
        if (!bp.collections[s.each.from]) return bad(`${path}.each.from`, `there is no collection "${s.each.from}"`);
      }
      if (s.tell !== undefined) {
        for (const key of ["set", "create", "unless", "as", "update", "delete", "where", "find", "sort", "message"] as const)
          if (s[key] !== undefined) bad(`${path}.${key}`, "does not go with tell. Write another step");
        if (!s.title) bad(`${path}.title`, "is required with tell");
        if (!s.tell) bad(`${path}.tell`, 'is the id of a member, a role, or an expression that gives the id, such as "=staff.account"');
        if (s.list !== undefined && shape(`${path}.list`, s.list, { from: "string", where: "string", line: "string", sort: "string" }, ["from", "where", "line"]) && !bp.collections[s.list.from])
          bad(`${path}.list.from`, `there is no collection "${s.list.from}"`);
        return;
      }
      for (const key of ["title", "text", "list", "once", "hidden"] as const) if (s[key] !== undefined) bad(`${path}.${key}`, "goes with tell");
      const targets = [s.create, s.find, s.update, typeof s.delete === "string" ? s.delete : undefined];
      if ([s.create, s.find, s.update, s.delete].filter((v) => v !== undefined).length > 1)
        bad(path, "a step has only one of create, find, update and delete");
      for (const t of targets)
        if (t !== undefined && !bp.collections[t]) bad(path, `there is no collection "${t}"`);
      const other = s.update !== undefined || s.find !== undefined || typeof s.delete === "string";
      if (other !== (s.where !== undefined)) bad(`${path}.where`, "is required when, and only when, a step finds, updates or deletes in another collection");
      if (!other && s.create === undefined && !a.on) bad(path, "the action needs on to change its own record");
      if (s.create === undefined && !s.find && !s.update && !s.delete && !s.set) bad(path, "this step does nothing");
      if (s.delete !== undefined && (s.set || (s.delete !== true && typeof s.delete !== "string")))
        bad(path, "delete is true or a collection name, and cannot be combined with set");
      if (s.unless !== undefined && s.create === undefined) bad(`${path}.unless`, "goes with create");
      if (s.find !== undefined && (s.set || s.each || !s.as)) bad(path, "find takes where, as, sort and message, without set and each");
      for (const key of ["message", "sort"] as const) if (s[key] !== undefined && s.find === undefined) bad(`${path}.${key}`, "goes with find");
      if (s.as !== undefined && ((s.create === undefined && s.find === undefined) || s.each || !FIELD_NAME.test(s.as)))
        bad(`${path}.as`, "as names the record of a create or find without each");
    });
  }
  const permission = (at: string, value: unknown, collection: Collection | null) => {
    if (typeof value === "boolean" || value === "ask") return;
    if (!shape(at, value, { where: "string", fields: "array", ask: "any" })) return;
    const g = value as Grant;
    if (g.ask !== undefined && g.ask !== true && typeof g.ask !== "string") bad(`${at}.ask`, "must be true or an expression");
    for (const f of g.fields ?? [])
      if (collection && !collection.fields[f] && !isSystemField(f)) bad(`${at}.fields`, `there is no field ${f}`);
  };
  for (const [name, value] of entries("roles", bp.roles, NAME)) {
    const at = `roles.${name}`;
    if (BUILTIN_ROLES.includes(name)) bad(at, "owner, banto and system are built in and cannot be changed");
    if (!shape(at, value, {
      label: "string", description: "string", can: "object", run: "object", approve: "any",
      journal: "boolean", undo: "boolean", upload: "any", limit: "string", shortcuts: "any",
    })) continue;
    const role = value as unknown as Role;
    for (const [c, grants] of Object.entries(role.can ?? {})) {
      const collection = bp.collections[c];
      if (c !== "*" && !collection) bad(`${at}.can.${c}`, "there is no such collection");
      if (typeof grants === "boolean" || grants === "read") continue;
      if (!shape(`${at}.can.${c}`, grants, { read: "any", create: "any", update: "any", delete: "any", free: "boolean" })) continue;
      if (grants.free && c !== "*" && !collection?.noOverlap?.length) bad(`${at}.can.${c}.free`, "works on a collection with noOverlap");
      for (const [verb, p] of Object.entries(grants)) {
        if (verb === "free") continue;
        permission(`${at}.can.${c}.${verb}`, p, collection ?? null);
        if (c === "*" && typeof p === "object") bad(`${at}.can.*.${verb}`, "* only takes true, false or \"ask\"");
      }
      if (typeof grants.read === "object" && grants.read.ask) bad(`${at}.can.${c}.read`, "reading cannot ask a person");
      if (grants.read === "ask") bad(`${at}.can.${c}.read`, "reading cannot ask a person");
    }
    for (const [a, p] of Object.entries(role.run ?? {})) {
      if (a !== "*" && !bp.actions?.[a]) bad(`${at}.run.${a}`, "there is no such action");
      permission(`${at}.run.${a}`, p, null);
      if (typeof p === "object" && p.fields) bad(`${at}.run.${a}.fields`, "fields does not work on actions");
    }
    if (role.approve !== undefined && typeof role.approve !== "boolean" && !Array.isArray(role.approve))
      bad(`${at}.approve`, "must be true or an array of collection and action names");
    if (role.shortcuts !== undefined && typeof role.shortcuts !== "boolean" && !Array.isArray(role.shortcuts)) bad(`${at}.shortcuts`, "must be true or an array of roles");
    else if (Array.isArray(role.shortcuts)) for (const r of role.shortcuts) if (r === "public" || !Object.hasOwn(bp.roles ?? {}, r)) bad(`${at}.shortcuts`, `there is no role "${String(r)}" with people who sign in${r === "owner" ? ". What the owner sees, the owner says" : ""}`);
    if (role.upload !== undefined && typeof role.upload !== "boolean" && fileSize(role.upload) === null) bad(`${at}.upload`, "is true, or the largest file, such as 50mb or 2gb");
    if (role.limit !== undefined && !parseLimit(role.limit)) bad(`${at}.limit`, "is written like 10/minute (second minute hour day)");
  }
  for (const [at, value] of [["keepFiles", bp.keepFiles], ...Object.entries(bp.collections).map(([n, c]) => [`collections.${n}.keepFiles`, c?.keepFiles])] as [string, unknown][])
    if (typeof value === "string" && !(keepMs(value) >= 86_400_000)) bad(at, "is written like 90d, at least 1d, or forever");
  for (const key of ["session", "sessionMax"] as const) {
    const ms = typeof bp[key] === "string" ? duration(bp[key]) : 0;
    if (ms === null || ms < 0 || ms > SESSION_MAX_MS) bad(key, "is written like 8h, from 0m to 7d");
  }
  if (typeof bp.agentLimit === "string" && !parseLimit(bp.agentLimit)) bad("agentLimit", "is written like 1000/hour (second minute hour day)");
  for (const [name, value] of entries("hooks", bp.hooks, NAME)) {
    const at = `hooks.${name}`;
    if (!shape(at, value, { on: "any", when: "string", url: "string", body: "any" }, ["on", "url"])) continue;
    const url = (value as Data).url as string;
    if (!/^https?:\/\//.test(url) && !/^\$[A-Z][A-Z0-9_]*$/.test(url))
      bad(`${at}.url`, "must be an http(s) URL or $NAME for an environment variable");
    if (url.startsWith("$BANTO_")) bad(`${at}.url`, "cannot be a setting of Banto itself. Use another name, such as $HOOK_URL");
    for (const event of [(value as Data).on].flat()) {
      const [head, verb, more] = String(event).split(".");
      const known =
        (head === "run" && bp.actions?.[verb!]) || event === "ask.create" ||
        (bp.collections[head!] && ["create", "update", "delete"].includes(verb!));
      if (!known || more) bad(`${at}.on`, `there is no event "${event}" (such as bookings.create, run.cancel_booking, ask.create)`);
    }
  }
  for (const [name, value] of entries("jobs", bp.jobs, NAME)) {
    const at = `jobs.${name}`;
    if (!shape(at, value, { every: "string", at: "any", days: "any", missed: "string", run: "string", where: "string", input: "object" }, ["run"])) continue;
    const job = value as unknown as Job;
    for (const [key, message] of scheduleProblems(job)) bad(key ? `${at}.${key}` : at, message);
    const action = bp.actions?.[job.run];
    if (!action) bad(`${at}.run`, "there is no such action");
    else if (!!action.on !== (job.where !== undefined)) bad(`${at}.where`, "is required for an action with on, and not allowed without");
  }
  /** An action on a record needs to know which. */
  const targeted = (at: string, run: string, id: string | undefined, own?: string[]) => {
    const action = bp.actions?.[run];
    if (!action) bad(`${at}.run`, "there is no such action");
    else if (!action.on && id !== undefined) bad(`${at}.id`, `is not allowed, because ${run} does not work on a record`);
    else if (action.on && id === undefined && !own?.every((c) => c === action.on)) bad(`${at}.id`, `is required: which record of ${action.on}, such as "=customer"`);
    if (id !== undefined && !isExpression(id)) bad(`${at}.id`, 'is an expression and starts with "="');
  };
  for (const [name, value] of entries("when", bp.when, NAME)) {
    const at = `when.${name}`;
    if (!shape(at, value, { on: "any", if: "string", run: "string", id: "string", input: "object" }, ["on", "run"])) continue;
    const { on, run, id } = value as unknown as When;
    const places: string[] = [];
    for (const event of [on].flat()) {
      const [collection, verb, more] = String(event).split(".");
      if (!bp.collections[collection!] || !["create", "update", "delete"].includes(verb!) || more) bad(`${at}.on`, `there is no change "${event}" (such as bookings.create)`);
      else places.push(collection!);
      if (verb === "delete" && id === undefined && bp.actions?.[run]?.on) bad(`${at}.id`, "is required: a record that was just deleted cannot be worked on");
    }
    if (new Set(places).size > 1) bad(`${at}.on`, "must be about one collection. Write one entry for each");
    targeted(at, run, id, places);
  }
  for (const [name, value] of entries("inbox", bp.inbox, NAME)) {
    const at = `inbox.${name}`;
    if (!shape(at, value, { verify: "any", secret: "string", if: "string", each: "string", once: "string", run: "string", id: "string", input: "object" }, ["verify", "secret", "run"])) continue;
    const { verify, secret, run, id, each } = value as unknown as Inbox;
    if (!/^\$[A-Z][A-Z0-9_]*$/.test(secret) || secret.startsWith("$BANTO_")) bad(`${at}.secret`, "is $NAME for an environment variable, never the secret itself, and not a setting of Banto");
    if (typeof verify === "string") {
      if (!Object.hasOwn(SIGNATURES, verify)) bad(`${at}.verify`, `must be one of ${Object.keys(SIGNATURES).join(", ")}, or a description such as { "header": "X-Signature", "encoding": "hex" }`);
    } else if (shape(`${at}.verify`, verify, { header: "string", algorithm: "string", encoding: "string", prefix: "string", signed: "string", timestamp: "string", id: "string", token: "boolean" }, ["header"])) {
      const v = verify as unknown as Signature;
      if (v.algorithm && !["sha256", "sha1", "sha512"].includes(v.algorithm)) bad(`${at}.verify.algorithm`, "must be sha256, sha1 or sha512");
      if (v.encoding && !["hex", "base64"].includes(v.encoding)) bad(`${at}.verify.encoding`, "must be hex or base64");
      for (const key of ["header", "timestamp", "id"] as const) if (v[key] !== undefined && !/^[A-Za-z0-9-]+$/.test(v[key])) bad(`${at}.verify.${key}`, "must be the name of a header");
      if (v.token) for (const key of ["prefix", "algorithm", "encoding", "signed", "timestamp"] as const) if (v[key] !== undefined) bad(`${at}.verify.${key}`, "does nothing with token: the header holds the secret itself");
      if (v.signed !== undefined && !v.signed.includes("{body}")) bad(`${at}.verify.signed`, "must contain {body}, or anyone could change what was sent");
      if (v.signed?.includes("{timestamp}") && !v.timestamp) bad(`${at}.verify.timestamp`, "is required for {timestamp} in signed");
      if (v.timestamp && !v.signed?.includes("{timestamp}")) bad(`${at}.verify.signed`, "must contain {timestamp}, or anyone could change the time");
      if (v.signed?.includes("{id}") && !v.id) bad(`${at}.verify.id`, "is required for {id} in signed");
    }
    if (each !== undefined && !/^[A-Za-z_]\w*(\.\w+)*$/.test(each)) bad(`${at}.each`, "is the name of a list in what is sent, such as events");
    targeted(at, run, id);
  }
  for (const [name, config] of entries("plugins", bp.plugins, NAME)) {
    const plugin = plugins.find((p) => p.name === name);
    if (!plugin) bad(`plugins.${name}`, `this plugin is not installed (you can use: ${plugins.map((p) => p.name).join(", ") || "none"})`);
    else if (kindOf(config) !== "object") bad(`plugins.${name}`, "must be an object");
    // A plugin cannot check its settings against broken collections.
    else if (!problems.length) plugin.check(config as Data, bp, (at, message) => bad(`plugins.${name}${at ? `.${at}` : ""}`, message));
  }
  // Compiling expressions over a broken shape would only list follow-on mistakes.
  if (problems.length) throwProblems(problems);
  expressions(bp, bad);
  if (problems.length) throwProblems(problems);
  return bp;
}

const throwProblems = (problems: Problem[]): never =>
  fail("invalid", `The blueprint has ${problems.length} ${problems.length === 1 ? "mistake" : "mistakes"}`, "Fix every place in details, then send it again.", problems);

export const isExpression = (value: unknown): value is string =>
  typeof value === "string" && value.startsWith("=");

/** Names become part of SQL. Everything else in a blueprint from elsewhere can wait until someone changes it. */
export function wellNamed(bp: Blueprint) {
  for (const [name, c] of Object.entries(bp?.collections ?? {}))
    for (const [text, pattern] of [[name, NAME], ...Object.keys(c?.fields ?? {}).map((f) => [f, FIELD_NAME] as const)] as const)
      if (!pattern.test(text)) fail("invalid", `"${text.slice(0, 80)}" in ${name.slice(0, 80)} is no name for a collection or a field`);
}

/** What an expression at a place depends on. How is told in Scope.reads. */
interface Use { at: string; collection: string; field: string; how: "own" | "other" | "used"; asked: boolean }
/** What all expressions of a blueprint depend on: the fields, and the places where the time zone matters. */
function usesOf(bp: Blueprint) {
  const fields: Use[] = [];
  const zoned = new Set<string>();
  const given = new Set<string>();
  const places = new Set<string>();
  const silent: string[] = [];
  expressions(bp, (at, why) => at.endsWith(".tell") && silent.push(`${at} reaches nobody: ${why}`), (at) => {
    places.add(at);
    const chosen = /^actions\.\w+\.(require|steps\[\d+\]\.(if|where)$)|^collections\.\w+\.(rules|noOverlap)/.test(at);
    return { chosen, reads: (collection, field, how, asked) => fields.push({ at, collection, field, how, asked }), zoned: () => zoned.add(at), given: () => given.add(at) };
  });
  return { fields, zoned, given, places, silent };
}
type Uses = ReturnType<typeof usesOf>;

/** hears gives, for each place with an expression, what is to hear about it. */
function expressions(bp: Blueprint, bad: (field: string, message: string) => void, hears?: (at: string) => Pick<Scope, "reads" | "zoned" | "given" | "chosen">) {
  const now = new Date();
  const someone = actorVar({ id: "x", name: "x", role: "x", kind: "agent" });
  const trying = (at: string, run: () => unknown): boolean => {
    try {
      run();
      return true;
    } catch (e) {
      if (!(e instanceof BantoError)) throw e;
      bad(at, e.hint ? `${e.message} (${e.hint})` : e.message);
      return false;
    }
  };
  const attempt = (at: string, source: string, make: Partial<Scope>) =>
    trying(at, () => compile(source, scope({ blueprint: bp, params: new Params(), now, strict: true, ...hears?.(at), ...make })));
  const row = (collection: string) => ({ row: { collection, alias: "r" } });
  /** An expression that gives the id of a member. A notice to nobody does no harm, so it is only told, see silentTells. */
  const person = (at: string, value: string, vars: Record<string, Var>, on?: string) => trying(at, () => {
    compile(value.slice(1), scope({ blueprint: bp, params: new Params(), now, strict: true, ...hears?.(at), vars, ...(on ? row(on) : {}) }));
    const why = namesNobody(value.slice(1), bp, on, vars);
    if (why && (hears || !at.endsWith(".tell"))) bad(at, why);
  });
  /** What something that runs by itself hands to its action. */
  const given = (at: string, trigger: Trigger & { id?: string }, make: Partial<Scope>) => {
    const fields = bp.actions?.[trigger.run]?.input ?? {};
    if (trigger.id) attempt(`${at}.id`, trigger.id.slice(1), make);
    values(`${at}.input`, trigger.input ?? {}, fields, make);
    for (const [name, field] of Object.entries(fields))
      if (field.required && field.default === undefined && trigger.input?.[name] === undefined) bad(`${at}.input.${name}`, `is required by ${trigger.run}`);
  };
  const values = (at: string, set: Data, fields: Record<string, Field>, make: Partial<Scope>) => {
    for (const [name, value] of Object.entries(set)) {
      const field = fields[name];
      if (!field) bad(`${at}.${name}`, `there is no such field (fields: ${Object.keys(fields).join(", ")})`);
      else if (isComputed(field)) bad(`${at}.${name}`, "a computed field cannot be written");
      else if (isExpression(value)) attempt(`${at}.${name}`, value.slice(1), make);
      else {
        const found: Problem[] = [];
        record({ v: { ...field, required: false } as Field }, { v: value }, { zone: bp.timezone ?? "UTC" }, found);
        if (found[0]) bad(`${at}.${name}`, `${found[0].message} (an expression starts with "=")`);
      }
    }
  };

  for (const [name, c] of Object.entries(bp.collections)) {
    const at = `collections.${name}`;
    const computed: string[] = [];
    for (const [f, field] of Object.entries(c.fields)) {
      if (isExpression(field.default)) attempt(`${at}.fields.${f}.default`, field.default.slice(1), { vars: { actor: someone }, ...row(name) });
      if (field.type === "rollup") {
        const via = bp.collections[field.from]!.fields[field.via];
        if (via?.type !== "ref" || via.to !== name)
          bad(`${at}.fields.${f}.via`, `must be a ref field in ${field.from} that points to ${name}`);
        if (!["count", "sum", "min", "max"].includes(field.op)) bad(`${at}.fields.${f}.op`, "must be count, sum, min or max");
        else if ((field.op !== "count") !== (field.field !== undefined))
          bad(`${at}.fields.${f}.field`, "is required for sum, min and max, and not allowed for count");
      }
      if (isComputed(field) && attempt(`${at}.fields.${f}`, f, row(name))) computed.push(f);
    }
    // Reading a record computes all of them at once, so together they have to fit too.
    if (!hears && computed.length) trying(`${at}.fields`, () => computeAll(computed, scope({ blueprint: bp, params: new Params(), now, strict: true, ...row(name) })));
    c.rules?.forEach((r, i) => attempt(`${at}.rules[${i}].check`, r.check, row(name)));
    c.unique?.forEach((u, i) => { if (!Array.isArray(u) && u.where) attempt(`${at}.unique[${i}].where`, u.where, row(name)); });
    c.noOverlap?.forEach((rule, i) => { 
      if (rule.where) attempt(`${at}.noOverlap[${i}].where`, rule.where, row(name));
      if (hears) for (const end of ["from", "to"] as const) if (rule[end]) attempt(`${at}.noOverlap[${i}].${end}`, rule[end], row(name));
      if (typeof rule.max !== "string") return;
      const others = new Set<string>();
      const place = `${at}.noOverlap[${i}].max`;
      attempt(place, rule.max, { ...row(name), reads: (c, f, how, asked) => {
        hears?.(place).reads?.(c, f, how, asked);
        if (c === name && !rule.by?.includes(f)) others.add(f);
      } });
      if (others.size) bad(place, `can only use the fields in by, because all records with the same ones share it. It uses ${[...others].join(", ")}`);
    });
    for (const [verb, ask] of Object.entries(c.ask ?? {}))
      if (typeof ask === "string") attempt(`${at}.ask.${verb}`, ask, { vars: { actor: someone, before: beforeVar(c, null) }, ...row(name) });
    if (isExpression(c.approver)) person(`${at}.approver`, c.approver, { actor: someone, before: beforeVar(c, null) }, name);
  }
  for (const [name, a] of Object.entries(bp.actions ?? {})) {
    const at = `actions.${name}`;
    const input: Var = { kind: "value", value: {}, fields: a.input ?? {} };
    const vars: Record<string, Var> = { actor: someone, input };
    if (a.on) vars.target = { kind: "row", collection: a.on, id: null };
    const own = a.on ? row(a.on) : {};
    a.require?.forEach((r, i) => attempt(`${at}.require[${i}].check`, r.check, { vars, ...own }));
    if (typeof a.ask === "string") attempt(`${at}.ask`, a.ask, { vars, ...own });
    if (isExpression(a.approver)) person(`${at}.approver`, a.approver, vars, a.on);
    for (const [f, field] of Object.entries(a.input ?? {}))
      if (isExpression(field.default)) attempt(`${at}.input.${f}.default`, field.default.slice(1), { vars: { actor: someone, ...(vars.target ? { target: vars.target } : {}) }, ...own });
    a.steps.forEach((step, i) => {
      const path = `${at}.steps[${i}]`;
      const local = { ...vars };
      if (typeof step.each === "object") {
        const { from, where, sort } = step.each;
        if (where) attempt(`${path}.each.where`, where, { vars, ...row(from) });
        for (const key of sorted(sort)) attempt(`${path}.each.sort`, key.replace(/^-/, ""), row(from));
        local.item = { kind: "row", collection: from, id: null };
      } else if (step.each) {
        const field = listOf(bp, a, step.each);
        const days = field ? null : spanOf(step.each);
        if (field && !step.each.startsWith("input.")) attempt(`${path}.each`, step.each, { vars, ...own });
        for (const end of days ?? []) attempt(`${path}.each`, end, { vars, ...own });
        if (field) local.item = { kind: "value", value: {}, fields: field.fields };
        else if (days) local.item = { kind: "value", value: {}, fields: DAY_FIELDS };
        else bad(`${path}.each`, "must be a list, such as input.lines, target.lines or input.product.parts, or days(from, to), or records, such as { \"from\": \"members\", \"where\": \"active\" }");
      }
      if (step.if) attempt(`${path}.if`, step.if, { vars: local, ...own });
      if (step.unless && step.create) attempt(`${path}.unless`, step.unless, { vars: local, ...row(step.create) });
      const other = step.find ?? step.update ?? (typeof step.delete === "string" ? step.delete : undefined);
      if (other) attempt(`${path}.where`, step.where!, { vars: local, ...row(other) });
      if (step.find) for (const key of sorted(step.sort)) attempt(`${path}.sort`, key.replace(/^-/, ""), row(step.find));
      if (isExpression(step.tell)) person(`${path}.tell`, step.tell, local, a.on);
      for (const key of ["title", "text", "once"] as const) {
        const value = step[key];
        if (isExpression(value)) attempt(`${path}.${key}`, value.slice(1), { vars: local, ...own });
      }
      if (step.list) {
        const { from, where, line, sort } = step.list;
        attempt(`${path}.list.where`, where, { vars: local, ...row(from) });
        if (isExpression(line)) attempt(`${path}.list.line`, line.slice(1), { vars: local, ...row(from) });
        for (const key of sorted(sort)) attempt(`${path}.list.sort`, key.replace(/^-/, ""), row(from));
      }
      const into = step.create ?? step.update ?? a.on;
      if (step.set && into)
        values(`${path}.set`, step.set, bp.collections[into]!.fields, {
          vars: local,
          ...(step.create ? {} : row(into)),
        });
      if (step.as) vars[step.as] = { kind: "row", collection: (step.create ?? step.find)!, id: null };
    });
    for (const [key, value] of Object.entries(a.answer ?? {})) if (isExpression(value)) attempt(`${at}.answer.${key}`, value.slice(1), { vars, ...own });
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
        if (p.where && !action?.on) bad(`${at}.run.${a}.where`, "where only works on an action with on");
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
    const make = { vars: JOB_VARS, ...(on ? row(on) : {}) };
    if (job.where && on) attempt(`jobs.${name}.where`, job.where, make);
    given(`jobs.${name}`, job, make);
  }
  for (const [name, when] of Object.entries(bp.when ?? {})) {
    const collection = [when.on].flat()[0]!.split(".")[0]!;
    const make = { vars: { actor: someone, before: beforeVar(bp.collections[collection]!, null) }, ...row(collection) };
    if (when.if) attempt(`when.${name}.if`, when.if, make);
    given(`when.${name}`, when, make);
  }
  for (const [name, inbox] of Object.entries(bp.inbox ?? {})) {
    const sent = sentVar({}, new Params());
    const make = { sent, vars: { sent } };
    if (inbox.if) attempt(`inbox.${name}.if`, inbox.if, make);
    if (inbox.once) attempt(`inbox.${name}.once`, inbox.once, make);
    given(`inbox.${name}`, inbox, make);
  }
}

/** What the expressions of a job know about it: the time it was due, also when it runs later. */
const JOB_VARS: Record<string, Var> = { job: { kind: "value", value: {}, fields: { due: { type: "datetime" } } } };

/** What item. is in a step that repeats over days: the date, and which one it is, from 1. */
export const DAY_FIELDS: Record<string, Field> = { date: { type: "date" }, number: { type: "number" } };
export const sorted = (sort: string | undefined) => (sort ?? "").split(",").map((k) => k.trim()).filter(Boolean);

/** The list that "each" goes through: of the input, of the record, or of a record that one of them refers to. */
export function listOf(bp: Blueprint, action: Action, each: string): (Field & { type: "list" }) | null {
  const [from, ...names] = each.split(".");
  let fields = from === "input" ? action.input : from === "target" && action.on ? bp.collections[action.on]?.fields : undefined;
  let found: Field | undefined;
  for (const [i, name] of names.entries()) {
    found = fields && Object.hasOwn(fields, name) ? fields[name] : undefined;
    fields = found?.type === "ref" && !found.multiple ? bp.collections[found.to]?.fields : undefined;
    if (!found || (i < names.length - 1 && !fields)) return null;
  }
  return found?.type === "list" ? found : null;
}

const spanOf = (each: string) => {
  try {
    return daysOf(each);
  } catch {
    return null;
  }
};

function walk(value: unknown, visit: (expression: string) => void) {
  if (isExpression(value)) visit(value);
  else if (value && typeof value === "object") for (const v of Object.values(value)) walk(v, visit);
}

/** A stop for runaway programs. Ordinary work never gets there; an AI stuck in a loop stops within the hour. Creating 500 records at once counts as one. */
export const AGENT_LIMIT = "1000/hour";
export const SESSION = "8h";
export const SESSION_MAX = "24h";
const SESSION_MAX_MS = 7 * 86_400_000;

/** Whether a limit gets looser: either the count or the rate goes up. */
function looser(before = AGENT_LIMIT, after = AGENT_LIMIT) {
  const [a, b] = [parseLimit(before)!, parseLimit(after)!];
  return b.count > a.count || b.count / b.ms > a.count / a.ms;
}

export function parseLimit(text: string): { count: number; ms: number } | null {
  const m = /^(\d{1,6})\/(second|minute|hour|day)$/.exec(text);
  if (!m || !Number(m[1])) return null;
  return { count: Number(m[1]), ms: { second: 1000, minute: 60_000, hour: 3_600_000, day: 86_400_000 }[m[2]!]! };
}

/** Turns the short forms into one shape. null means not allowed. */
export function normalizePermission(p: Permission | undefined): Grant | null {
  if (!p) return null;
  if (p === true) return {};
  if (p === "ask") return { ask: true };
  return p;
}

/** A patch as in RFC 7396. null removes the place it is written. */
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
/** JSON that does not depend on the order of keys. */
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

/** Values such as ask.url in the messages about a request. */
export const ASK: Var = {
  kind: "value", value: {},
  fields: { id: { type: "text" }, url: { type: "text" }, title: { type: "text" }, reason: { type: "text" } },
};

/** Values before the change, such as before.price. */
export const beforeVar = (c: Collection, data: Data | null): Var => ({
  kind: "value", value: data ?? {}, fields: Object.fromEntries(Object.entries(c.fields).filter(([, f]) => !isComputed(f))),
});

/** Approvers that whoever asks can choose, by what they hand in or by a field they write. A confirmation somebody can send to a friend is none. */
function chosenApprovers(bp: Blueprint): string[] {
  const named = Object.values({ ...bp.actions, ...bp.collections }).some((d) => isExpression(d.approver));
  if (!named) return [];
  const uses = usesOf(bp);
  const place = /^(collections|actions)\.(\w+)\.approver$/;
  const handed = [...uses.given].filter((at) => place.test(at)).map((at) => `${at} names whom the one who asks chooses, so they could pick anyone. Take it from a record they cannot change.`);
  const roles = Object.entries(bp.roles ?? {});
  /** The actions that put something handed in into this field. */
  const fills = (field: string) => Object.entries(bp.actions ?? {}).filter(([a, action]) =>
    action.steps.some((s, i) => Object.keys(s.set ?? {}).some((f) => `${s.create ?? s.update ?? action.on}.${f}` === field && uses.given.has(`actions.${a}.steps[${i}].set.${f}`)))).map(([a]) => a);
  const written = uses.fields.flatMap(({ at, collection, field }) => {
    const [, part, name] = place.exec(at) ?? [];
    if (!part) return [];
    return roles.filter(([, role]) => part === "collections" || runs(role, name!)).flatMap(([who, role]) => {
      const by = writes(bp, role, collection, field) ? "can write" : fills(`${collection}.${field}`).filter((a) => runs(role, a)).map((a) => `can fill with ${a}`)[0];
      return by ? [`${at} reads ${field} of ${collection}, which the role ${who} ${by}, so whoever has it could choose who approves. Take it from a record they cannot change.`] : [];
    });
  });
  return [...new Set([...handed, ...written])];
}

/** Notices that no member can ever get. */
export const silentTells = (bp: Blueprint): string[] =>
  Object.values(bp.actions ?? {}).some((a) => a.steps.some((s) => isExpression(s.tell))) ? usesOf(bp).silent : [];

/** What is easy to get wrong with confirmations: one set only on a role does not apply to banto, and an approver can be one that the asker chooses. */
export function askNotes(bp: Blueprint): string[] {
  const notes = chosenApprovers(bp);
  for (const [name, role] of Object.entries(bp.roles ?? {})) {
    const who = role.label ?? name;
    for (const [action, p] of Object.entries(role.run ?? {}))
      if (typeof p === "object" && typeof p.ask === "string" && !bp.actions?.[action]?.ask)
        notes.push(`The confirmation of "${bp.actions?.[action]?.label ?? action}" (${p.ask}) applies only to "${who}", not to banto. To make banto ask too, put it in actions.${action}.ask.`);
    for (const [collection, can] of Object.entries(role.can ?? {}))
      if (typeof can === "object")
        for (const verb of ["create", "update", "delete"] as const) {
          const p = can[verb];
          if (typeof p === "object" && typeof p.ask === "string" && !bp.collections[collection]?.ask?.[verb])
            notes.push(`The confirmation of ${verb} in ${collection} (${p.ask}) applies only to "${who}", not to banto. To make banto ask too, put it in collections.${collection}.ask.${verb}.`);
        }
  }
  return notes;
}

/** Who sees new fields because their role does not say which fields it reads. Someone who may read only some of the records rarely should. */
export function newlySeen(changes: Change[], bp: Blueprint): string[] {
  return changes.flatMap(({ kind, path }) => {
    const [, collection, field] = /^collections\.(\w+)\.fields\.(\w+)$/.exec(path) ?? [];
    if (kind !== "add" || !field) return [];
    const who = Object.entries(bp.roles ?? {}).filter(([name, role]) => {
      const can = role.can?.[collection!] ?? role.can?.["*"];
      const read = can === "read" ? {} : normalizePermission(typeof can === "object" ? can.read : can);
      return read && !read.fields && (read.where || name === "public");
    });
    return who.length ? [`${who.map(([name, role]) => role.label ?? name).join(", ")} will see the new field ${collection}.${field}, because can.${collection}.read names no fields. To keep it from them, list there the fields they may see.`] : [];
  });
}

/**
 * Moves conditional confirmations from roles to the action itself.
 * The first version only had them on roles, so a confirmation the owner decided on would not apply to banto.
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

/** Changes that loosen how we make sure it is the person. These need the device again, even while the session is open. */
export const loosensProof = (changes: Change[]) => changes.some((c) => c.careful && (
  c.path === "session" || c.path === "sessionMax" || c.path.endsWith(".faceId") || ((c.before as Data | null)?.faceId === true && (c.after as Data | null)?.faceId !== true)));

/** Actions that ask a person, and the fields they write. If these could change freely, confirmations would be full of ways around. */
function guarded(bp: Blueprint, uses: Uses) {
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
  for (const [name, a] of Object.entries(bp.actions ?? {})) if (a.faceId) actions.add(name);
  // What a confirmation or a condition of a role is computed from decides as much as the condition itself.
  const asks = new Set<string>();
  const shows = new Set<string>();
  const [asked, shown] = [/^(collections|actions)\.\w+\.(ask|approver)\b|^roles\..*\.ask$/, /^roles\..*\.where$/];
  for (const { at, collection, field } of uses.fields)
    if (asked.test(at)) asks.add(`${collection}.${field}`);
    else if (shown.test(at)) shows.add(`${collection}.${field}`);
  // What day it is there decides whatever looks at the date, and what was stored by it.
  const dated = uses.zoned.size > 0 && [...uses.places].some((at) => asked.test(at) || shown.test(at));
  return { actions, written, asks, shows, dated, fields: new Set([...actions].flatMap((name) => written(bp.actions![name]!))) };
}

/** What a role may read of a field: in every record, in some only, or not at all. */
function readable(role: Role, collection: string, field: string): "all" | "some" | null {
  const read = grantOf(role, collection, "read");
  return !read || (read.fields && !read.fields.includes(field)) ? null : read.where ? "some" : "all";
}

/** What comes out to someone at one place of the blueprint: the stored fields they may not read, and the computed ones those come through. */
interface Reach { hidden: Set<string>; between: { place: string; fields: Set<string> }[] }

const allOf = (role: Role | null | undefined, collection: string) => (role?.can && Object.hasOwn(role.can, collection) ? role.can[collection] : role?.can?.["*"]);

/** What a role may do with a collection. The one place that reads it from the blueprint. */
export function grantOf(role: Role | null | undefined, collection: string, verb: Verb): Grant | null {
  const can = allOf(role, collection);
  if (can === "read") return verb === "read" ? {} : null;
  return normalizePermission(typeof can === "object" ? can[verb] : can);
}

/** Whether a role may ask when something is free. Whoever sees every booking could work it out anyway. */
export function asksFree(role: Role | null | undefined, collection: string): boolean {
  const [can, read] = [allOf(role, collection), grantOf(role, collection, "read")];
  return (!!read && !read.where && !read.fields) || (typeof can === "object" && can.free === true);
}

/** Whether a role may write a field directly, and so choose what is in it. */
function writes(bp: Blueprint, role: Role, collection: string, name: string): boolean {
  const field = bp.collections[collection]?.fields[name];
  const grants = (["create", "update"] as const).map((verb) => grantOf(role, collection, verb));
  return !!field && !field.locked && !isComputed(field) && grants.some((g) => g && (!g.fields || g.fields.includes(name)));
}

/**
 * The stored fields that reach people who may not read them. Expressions of a blueprint are computed with its own rights, so what comes out of them
 * can hold more than the one it comes out to may see. A condition tells of a value too: enough of them give all of it. Everyone something comes out
 * to is listed here, and nowhere else: each role, with the computed fields it reads and the answers of the actions it runs, those a notice goes to,
 * and the receiver of a hook. A refusal is an answer where the one who gets it chooses what the field is compared with: a few tries give the value.
 *
 * What is not here: a refusal that compares nothing of theirs, because it says one thing, and an ask at each new rule would only be in the way. And
 * what an action writes into a field that others read, because that is a change like any other, in the journal, and can be undone.
 */
function reaches(bp: Blueprint, uses: Uses, roles: Record<string, Role>): Map<string, Map<string, Reach>> {
  const at = new Map<string, Use[]>();
  for (const use of uses.fields) {
    if (use.how === "used" || !bp.collections[use.collection]?.fields[use.field]) continue;
    at.set(use.at, [...(at.get(use.at) ?? []), use]);
  }
  const found = new Map<string, Map<string, Reach>>();
  const comes = (to: string, place: string, people: readonly Role[]) => {
    if (!found.has(to)) found.set(to, new Map());
    // The first of two rules is not the same one once another stands before it.
    const name = place.replace(/\[\d+\]/g, "");
    const reach: Reach = found.get(to)!.get(name) ?? { hidden: new Set(), between: [] };
    for (const { collection, field, how, asked } of at.get(place) ?? []) {
      const own = `${collection}.${field}`;
      if (isComputed(bp.collections[collection]!.fields[field]!)) {
        const inner = `collections.${collection}.fields.${field}`;
        reach.between.push({ place: inner, fields: new Set(at.get(inner)?.map((u) => `${u.collection}.${u.field}`)) });
        continue;
      }
      const may = people.map((role) => readable(role, collection, field));
      const others = may.length > 0 && !may.includes(null);
      if (!others || (how === "other" && may.includes("some"))) reach.hidden.add(`${own}${others ? " of others" : ""}${asked ? " in a condition" : ""}`);
    }
    if (reach.hidden.size) found.get(to)!.set(name, reach);
  };
  const actions = Object.entries(bp.actions ?? {});
  /** The fields that an action fills with something handed in, and which actions do. */
  const filled = new Map<string, string[]>();
  for (const [a, action] of actions)
    action.steps.forEach((step, i) => {
      for (const f of Object.keys(step.set ?? {}))
        if (uses.given.has(`actions.${a}.steps[${i}].set.${f}`)) {
          const field = `${step.create ?? step.update ?? action.on}.${f}`;
          filled.set(field, [...(filled.get(field) ?? []), a]);
        }
    });
  /** Whether they choose what is compared there: what they hand in, or a field they write, themselves or through an action. */
  const chooses = (place: string, role: Role) => uses.given.has(place)
    || !!at.get(place)?.some((u) => writes(bp, role, u.collection, u.field) || filled.get(`${u.collection}.${u.field}`)?.some((a) => runs(role, a)));
  for (const [name, role] of Object.entries(roles)) {
    const to = `role ${name}`;
    found.set(to, new Map());
    for (const [c, { fields }] of Object.entries(bp.collections))
      for (const f of Object.keys(fields)) if (isComputed(fields[f]!) && readable(role, c, f)) comes(to, `collections.${c}.fields.${f}`, [role]);
    for (const [a, action] of actions) {
      if (!runs(role, a)) continue;
      for (const key of Object.keys(action.answer ?? {})) comes(to, `actions.${a}.answer.${key}`, [role]);
      const refuses = (place: string) => { if (action.answer || chooses(place, role)) comes(to, place, [role]); };
      action.require?.forEach((_, i) => refuses(`actions.${a}.require[${i}].check`));
      action.steps.forEach((_, i) => { for (const key of ["if", "where", "each.where"]) refuses(`actions.${a}.steps[${i}].${key}`); });
    }
    for (const [c, { rules, noOverlap }] of Object.entries(bp.collections)) {
      rules?.forEach((_, i) => { if (chooses(`collections.${c}.rules[${i}].check`, role)) comes(to, `collections.${c}.rules[${i}].check`, [role]); });
      if (asksFree(role, c)) noOverlap?.forEach((_, i) => { for (const key of ["from", "to", "where", "max"]) comes(to, `collections.${c}.noOverlap[${i}].${key}`, [role]); });
    }
  }
  for (const [a, action] of actions)
    action.steps.forEach((step, i) => {
      if (!step.tell || step.tell === "owner") return;
      const to = Object.hasOwn(roles, step.tell) ? [roles[step.tell]!] : Object.values(roles);
      for (const key of ["if", "title", "text", "each.where", "list.where", "list.line"]) comes(`notice to ${step.tell}`, `actions.${a}.steps[${i}].${key}`, to);
    });
  for (const name of Object.keys(bp.hooks ?? {})) comes(`hook ${name}`, `hooks.${name}.body`, []);
  return found;
}

/**
 * Which stored fields newly come out somewhere, and through which computed ones. New is a field that did not come out at this place, or only stood in
 * a condition there. Other numbers in a condition are not: prices and points change every day.
 */
function newlyReached(before: Blueprint, was: Uses, after: Blueprint) {
  const roles = before.roles ?? {};
  // With the same roles on both sides, because more rights for a role ask by themselves. So do a new hook and a new notice.
  const old = reaches(before, was, roles);
  const fields = new Set<string>();
  const through = new Set<string>();
  for (const [to, places] of reaches(after, usesOf(after), roles))
    for (const [place, { hidden, between }] of old.has(to) ? places : []) {
      const known = old.get(to)!.get(place)?.hidden;
      const fresh = [...hidden].filter((f) => !known?.has(f) && !known?.has(f.replace(" in a condition", ""))).map((f) => f.split(" ")[0]!);
      if (!fresh.length) continue;
      through.add(place);
      for (const f of fresh) fields.add(f);
      for (const inner of between) if (fresh.some((f) => inner.fields.has(f))) through.add(inner.place);
    }
  return {
    through: (collection: string, field: string) => fields.has(`${collection}.${field}`) || through.has(`collections.${collection}.fields.${field}`),
    under: (path: string) => [...through].some((place) => place.startsWith(`${path}.`)),
    any: fields.size > 0,
  };
}

/** Whether renaming this field could free its name for one that no longer stops anyone. */
export function holdsBack(bp: Blueprint, path: string): boolean {
  const { asks, shows, fields } = guarded(bp, usesOf(bp));
  const [collection, name] = path.split(".") as [string, string];
  const seen = !!bp.collections[collection]?.ask || [...asks, ...fields].some((f) => f.startsWith(`${collection}.`));
  // Without a label, the page shows the name itself.
  return asks.has(path) || shows.has(path) || (seen && !bp.collections[collection]?.fields[name]?.label) || (fields.has(path) && !!bp.collections[collection]?.fields[name]?.locked);
}

type Ask = true | string | undefined;
/** Whether a confirmation only got stricter. True only when certain; anything else counts as looser. */
export function tighter(before: Ask, after: Ask): boolean {
  if (same(before ?? null, after ?? null) || !before || after === true) return true;
  return before !== true && !!after && follows(before, after);
}

/** Whether the second condition holds wherever the first does. True only when that shows from how they are written. */
function follows(first: string, second: string): boolean {
  let nodes: Node[];
  try {
    nodes = [parse(first), parse(second)];
  } catch {
    return false;
  }
  const known = new Map<Node, Map<Node, boolean>>();
  const judge = (a: Node, b: Node): boolean => {
    if (same(a, b)) return true;
    if (a.t === "binary" && a.op === "or") return holds(a.left, b) && holds(a.right, b);
    if (b.t === "binary" && b.op === "and") return holds(a, b.left) && holds(a, b.right);
    if (b.t === "binary" && b.op === "or" && (holds(a, b.left) || holds(a, b.right))) return true;
    if (a.t === "binary" && a.op === "and") return holds(a.left, b) || holds(a.right, b);
    if (a.t !== "binary" || b.t !== "binary" || a.op !== b.op || !/^[<>]/.test(a.op) || !same(a.left, b.left)) return false;
    const [x, y] = [a.right, b.right].map((n) => (n.t === "lit" && typeof n.v === "number" ? n.v : NaN)) as [number, number];
    return a.op.startsWith(">") ? x >= y : x <= y;
  };
  const holds = (a: Node, b: Node): boolean => {
    const of = known.get(a) ?? new Map<Node, boolean>();
    known.set(a, of);
    if (!of.has(b)) of.set(b, judge(a, b));
    return of.get(b)!;
  };
  return holds(nodes[0]!, nodes[1]!);
}

function narrowerGrant(before: Grant | null, after: Grant | null): boolean {
  if (!after) return true;
  if (!before) return false;
  const fields = !before.fields || (!!after.fields && after.fields.every((f) => before.fields!.includes(f)));
  return fields && (!before.where || (!!after.where && follows(after.where, before.where))) && tighter(before.ask, after.ask);
}

/** How long the content of a file stays after its last use ends. */
export const KEEP_FILES = "90d";
export const keepMs = (text: string | undefined) => (text === "forever" ? Infinity : duration(text ?? KEEP_FILES)!);

/** "50mb" in bytes. */
export function fileSize(text: unknown): number | null {
  const m = /^(\d{1,4}(?:\.\d+)?)\s*([kmgt])b$/i.exec(typeof text === "string" ? text.trim() : "");
  return m ? Math.floor(Number(m[1]) * 1024 ** ("kmgt".indexOf(m[2]!.toLowerCase()) + 1)) : null;
}

const uploads = (role: Role) => (role.upload === true ? Infinity : fileSize(role.upload) ?? 0);

/** Whether a role can only do less. */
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
  const free = (role: Role, key: string) => {
    const p = pick(role.can, key);
    const read = can(role, key, "read");
    return (typeof p === "object" && !!p.free) || (!!read && !read.where && !read.fields);
  };
  const placed = !after.shortcuts || before.shortcuts === true || (Array.isArray(before.shortcuts) && Array.isArray(after.shortcuts) && after.shortcuts.every((r) => (before.shortcuts as string[]).includes(r)));
  return approve && placed
    && [...keys(before.can, after.can)].every((k) => !free(after, k) || free(before, k))
    && (["journal", "undo"] as const).every((k) => !after[k] || before[k])
    && uploads(after) <= uploads(before)
    && (before.limit === after.limit || (!!before.limit && !!after.limit && !looser(before.limit, after.limit)))
    && [...keys(before.run, after.run)].every((k) => narrowerGrant(normalizePermission(pick(before.run, k)), normalizePermission(pick(after.run, k))))
    && [...keys(before.can, after.can)].every((k) => verbs.every((v) => narrowerGrant(can(before, k, v), can(after, k, v))));
}

/**
 * careful marks changes that need a person. Changes that can be undone go through; only two kinds stop:
 * what cannot be taken back once outside (what is public, where messages go), and an AI loosening its own limits (roles, confirmations).
 * held are the roles that members have. Adding one of these back gives them something at once.
 */
export function diff(before: Blueprint, after: Blueprint, plugins: readonly AnyPlugin[] = [], held: ReadonlySet<string> = new Set()): Change[] {
  const changes: Change[] = [];
  const uses = usesOf(before);
  const guard = guarded(before, uses);
  const plain = (field: unknown) => ({ ...(field as Data | undefined), label: null, description: null });
  const words = (value: Data) => {
    if (!value || typeof value !== "object") return value;
    const { label: _, description: __, labels: ___, ...rest } = value;
    return rest;
  };
  const names = (map: Record<string, unknown> = {}) => Object.entries(map).map(([key, v]) => String((v as Data | undefined)?.label ?? key));
  const options = (field: unknown) => ((field as { options?: string[] } | undefined)?.options ?? []).map((o) => [o, (field as { labels?: Record<string, string> }).labels?.[o] ?? o] as const);
  const twice = (list: readonly string[]) => new Set(list).size < list.length;
  /** A person who confirms reads the names of fields and choices, so other names could make the page say something else than what happens. */
  function misled(path: string, name: string, a: Record<string, unknown>, b: Record<string, unknown>): boolean {
    const [part, collection = ""] = path.split(".");
    if (part === "actions") {
      const said = (action: unknown) => canonical([(action as Data).label ?? name, Object.entries(((action as Data).input ?? {}) as Data).map(([n, f]) => [n, (f as Data).label ?? n, options(f)])]);
      // Another input is judged with the action itself. The same inputs under other names are not.
      return guard.actions.has(name) && !!b[name] && same(Object.keys((a[name] as Action).input ?? {}), Object.keys((b[name] as Action).input ?? {})) && said(a[name]) !== said(b[name]);
    }
    if (part !== "collections" || !(holds(collection) || before.collections[collection]?.ask)) return false;
    const [old, now] = [a[name], b[name]] as (Data | undefined)[];
    if (!now) return false;
    if (twice(names(b)) && !twice(names(a))) return true;
    if (!old) return false;
    const known = new Map(options(old));
    return (old.label ?? name) !== (now.label ?? name) || options(now).some(([o, label]) => known.has(o) && known.get(o) !== label)
      || (twice(options(now).map(([, label]) => label)) && !twice([...known.values()]));
  }
  // The order of names means something: in what order people read and fill in, and which of two things set off comes first.
  const order = (a: Data, b: Data) => Object.keys(a).filter((k) => Object.hasOwn(b, k)).join();
  const reordered = (a: Data, b: Data) => order(a, b) !== order(b, a);
  /** The same in every way, the order of fields and inputs included, however deep they are. */
  const equal = (a: unknown, b: unknown): boolean => same(a, b) && ordered(a) === ordered(b);
  const ordered = (value: unknown, key = ""): string =>
    !value || typeof value !== "object" ? "" : `${["fields", "input", "answer"].includes(key) ? Object.keys(value).join() : ""}(${Object.keys(value).sort().map((k) => ordered((value as Data)[k], k)).join()})`;
  type Judge = (kind: Change["kind"], name: string, before: unknown, after: unknown) => boolean;
  function section(at: string, a: Record<string, unknown> = {}, b: Record<string, unknown> = {}, careful: Judge, inner?: (name: string, path: string, a: Data, b: Data) => void) {
    for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const path = `${at}.${name}`;
      if (!(name in a)) changes.push({ path, kind: "add", careful: careful("add", name, undefined, b[name]) || misled(path, name, a, b) });
      else if (!(name in b)) changes.push({ path, kind: "remove", careful: careful("remove", name, a[name], undefined) });
      else if (inner) inner(name, path, a[name] as Data, b[name] as Data);
      else if (!equal(a[name], b[name])) {
        const wordsOnly = same(words(a[name] as Data), words(b[name] as Data));
        changes.push({ path, kind: "change", careful: (!wordsOnly && careful("change", name, a[name], b[name])) || misled(path, name, a, b) });
      }
    }
    if (reordered(a, b)) changes.push({ path: at, kind: "change", careful: false });
  }
  for (const key of ["name", "description", "timezone"] as const)
    if (before[key] !== after[key]) changes.push({ path: key, kind: before[key] ? "change" : "add", careful: key === "timezone" && guard.dated });

  if (before.agentLimit !== after.agentLimit)
    changes.push({ path: "agentLimit", kind: !before.agentLimit ? "add" : !after.agentLimit ? "remove" : "change", careful: looser(before.agentLimit, after.agentLimit) });

  if (before.keepFiles !== after.keepFiles)
    changes.push({ path: "keepFiles", kind: !before.keepFiles ? "add" : !after.keepFiles ? "remove" : "change", careful: keepMs(after.keepFiles) < keepMs(before.keepFiles) });
  for (const [key, usual] of [["session", SESSION], ["sessionMax", SESSION_MAX]] as const)
    if (before[key] !== after[key])
      changes.push({ path: key, kind: !before[key] ? "add" : !after[key] ? "remove" : "change", careful: duration(after[key] ?? usual)! > duration(before[key] ?? usual)! });

  const reached = newlyReached(before, uses, after);
  /** A field that shows someone what they may not read, or that now leads to other records which do. */
  const exposes = (collection: string, name: string, old: Field | undefined, now: Field | undefined) =>
    !!now && !same(plain(old), plain(now)) && (reached.through(collection, name) || (reached.any && now.type === "ref" && old?.type === "ref" && old.to !== now.to));
  const holds = (collection: string) => [...guard.fields, ...guard.asks].some((f) => f.startsWith(`${collection}.`));
  section("collections", before.collections, after.collections, (kind, name) => kind === "remove"
    ? holds(name) || !!before.collections[name]!.ask || !!before.collections[name]!.faceId
    : !!after.collections[name]!.approver || Object.entries(after.collections[name]!.fields).some(([f, field]) => exposes(name, f, undefined, field)), (collection, path, a, b) => {
    section(`${path}.fields`, a.fields as Data, b.fields as Data, (kind, field, old, now) =>
      exposes(collection, field, old as Field | undefined, now as Field | undefined) ||
      kind !== "add" && !same(plain(old), plain(now)) && guard.asks.has(`${collection}.${field}`) ||
      // A choice more in a stored field shows nothing by itself. A new formula does, and so does what a record without a value gets.
      kind !== "add" && !same(plain(old), plain(now)) && guard.shows.has(`${collection}.${field}`) && (isComputed(old as Field) || !now || (old as Field).type !== (now as Field).type || !same((old as Field).default ?? null, (now as Field).default ?? null)) ||
      kind !== "add" && guard.fields.has(`${collection}.${field}`) && !!(old as Field).locked && !(now as Field | undefined)?.locked);
    const rest = ({ fields: _, ...c }: Data) => c;
    for (const key of new Set([...Object.keys(rest(a)), ...Object.keys(rest(b))]))
      if (!same(a[key], b[key]))
        changes.push({ path: `${path}.${key}`, kind: a[key] === undefined ? "add" : b[key] === undefined ? "remove" : "change", careful: reached.under(`${path}.${key}`) || key === "approver" || (key === "faceId" && !!a.faceId) || (key === "keepFiles" && keepMs((b.keepFiles ?? after.keepFiles) as string) < keepMs((a.keepFiles ?? before.keepFiles) as string)) || key === "ask" && !(["create", "update", "delete"] as const).every((v) => tighter((a.ask as Collection["ask"])?.[v], (b.ask as Collection["ask"])?.[v])) });
  });
  // Adding a confirmation or making one stricter does not keep anyone waiting.
  const onlyTighter = (old: unknown, now: unknown) =>
    !!old && !!now && same({ ...words(old as Data), ask: null, faceId: null }, { ...words(now as Data), ask: null, faceId: null }) && (!(old as Action).faceId || !!(now as Action).faceId) && tighter((old as Action).ask, (now as Action).ask);
  // An answer is computed with the rights of the blueprint, so a new one can show what the role cannot read.
  const tells = (name: string, old: Action | undefined, now: Action | undefined) => !!now?.answer && !same([old?.answer ?? null, old?.steps ?? null, old?.require ?? null], [now.answer, now.steps, now.require ?? null])
    && Object.values(before.roles ?? {}).some((r) => r.run && (Object.hasOwn(r.run, name) ? r.run[name] : r.run["*"]));
  // So is a notice. What the owner gets, the owner could see anyway.
  const others = (old: Action | undefined, now: Action | undefined) => !!now?.steps.some((s) => s.tell && s.tell !== "owner") && !same(old?.steps ?? null, now.steps);
  section("actions", before.actions as Data, after.actions as Data, (_, name, old, now) => !onlyTighter(old, now) && (
    // It says who may approve, with or without a right of their role.
    (old as Action | undefined)?.approver !== (now as Action | undefined)?.approver ||
    others(old as Action | undefined, now as Action | undefined) ||
    tells(name, old as Action | undefined, now as Action | undefined) || (!!now && reached.under(`actions.${name}`)) ||
    guard.actions.has(name) || (!!now && guard.written(now as Action).some((f) => guard.fields.has(f)))));
  section("roles", before.roles as Data, after.roles as Data, (kind, name, old, now) => (kind === "change" && !narrower(old as Role, now as Role)) || (kind === "add" && (name === "public" || (held.has(name) && !narrower({}, now as Role)))));
  // A confirmation of the action or of a collection holds whatever sets it off. One that only a role has would be gone around.
  const unasked = (now: unknown) => !!now && guard.actions.has((now as Trigger).run) && !after.actions?.[(now as Trigger).run]?.ask;
  section("hooks", before.hooks as Data, after.hooks as Data, (kind) => kind !== "remove");
  section("jobs", before.jobs as Data, after.jobs as Data, (_, __, ___, now) => unasked(now));
  section("when", before.when as Data, after.when as Data, (_, __, ___, now) => unasked(now));
  section("inbox", before.inbox as Data, after.inbox as Data, (kind) => kind !== "remove");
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
