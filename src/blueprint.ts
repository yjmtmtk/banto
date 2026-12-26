import { RECORDS_MIN, staysHere } from "./cold.ts";
import { JOURNAL_MIN } from "./stacks.ts";
import { ObantoError, fail } from "./errors.ts";
import { actorVar, compile, computeAll, daysOf, namesNobody, scope, type Scope, sentVar, type Var } from "./expr.ts";
import { type Problem, record } from "./fields.ts";
import { SIGNATURES } from "./inbox.ts";
import { BUILTIN_ROLES, fileSize, parseLimit } from "./rights.ts";
import { scheduleProblems } from "./schedule.ts";
import { Params } from "./sql.ts";
import { DAY, duration, MINUTE, offsetMinutes } from "./time.ts";
import { checkLinks, linkScope } from "./links.ts";
import { eventOf, happenedVar, kindOfWhen, KINDS } from "./events.ts";
import { checkLocks } from "./locks.ts";
import { redirectable } from "./address.ts";
import { alike } from "./json.ts";
import { type Action, type App, type Blueprint, type Collection, type Data, type Field, type Grant, type Inbox, isComputed, isFound, isSystemField, type Job, type ReadLimits, type Role, type Signature, type Step, type Trigger, type When } from "./types.ts";

export const EMPTY: Blueprint = { name: "New workspace", collections: {} };

const NAME = /^[a-z][a-z0-9_]{0,39}$/;
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
/** Action names become MCP tool names too, so they cannot repeat the standard ones. */
const RESERVED = new Set([
  "describe", "openapi", "check", "guide", "hook_secret", "find", "get", "summarize", "free_time", "create", "update", "delete", "run", "journal", "undo",
  // Those from before 0.21.0 stay taken: whoever still calls them hears what they are called now.
  "changes", "import_status", "asks", "decide", "plan", "apply", "blueprint", "members", "reads", "erasures", "save_member", "issue_key", "revoke_key",
  "purge", "history", "restore", "prepare", "prepared", "preview", "preview_link", "release", "dump", "load", "files", "file_link", "upload", "upload_link", "uploads", "delete_file", "catch_up", "note", "messages", "retry", "help", "invite", "join", "ask", "open", "start_trial", "in_trial", "end_trial",
]);

const INDEX_MAX = 8;
/** The same for the fields of similar. */
const SIMILAR_MAX = 5;
type Shape = Record<string, "string" | "boolean" | "number" | "object" | "array" | "any">;
const COMMON: Shape = {
  type: "string", label: "string", description: "string", required: "boolean", default: "any",
  unique: "boolean", locked: "boolean",
};
const FIELD_SHAPES: Record<Field["type"], Shape> = {
  text: { maxLength: "number", pattern: "string" },
  markdown: { maxLength: "number", pattern: "string" },
  number: { integer: "boolean", min: "number", max: "number" },
  boolean: {}, date: {}, datetime: {}, json: {},
  select: { options: "array", labels: "object", multiple: "boolean" },
  ref: { to: "string", multiple: "boolean", match: "string", sort: "string", make: "boolean" },
  member: { multiple: "boolean" },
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
export function validate(input: unknown, had?: Blueprint): Blueprint {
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
    actions: "object", roles: "object", hooks: "object", jobs: "object", when: "object", inbox: "object", apps: "object", plugins: "object", agentLimit: "string", session: "string", sessionMax: "string", keepFiles: "string", archive: "object",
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
        bad(path, "Obanto adds a field with this name to every record");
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
      if (field.type === "ref" && field.match === undefined) for (const key of ["sort", "make"] as const) if (field[key] !== undefined) bad(`${path}.${key}`, "goes with match");
      if (isFound(field)) {
        if (where !== "collection") bad(`${path}.match`, "only works in the fields of a collection");
        if (!field.match.trim()) bad(`${path}.match`, "is empty. Say which record of to it is, such as \"customer == this.customer\"");
        for (const key of ["multiple", "default", "required"] as const) if (field[key] !== undefined) bad(`${path}.${key}`, key === "required" ? `does not go with match, which finds nothing when nothing fits. Refuse that with a rule: { "check": "${name} != null", "message": "…" }` : `does not go with match, because nobody writes this field${key === "default" ? ". For a first value that people may change, use default without match" : ""}`);
      }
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
  function eraseShape(at: string, c: Collection) {
    const rule = c.erase!;
    if (!shape(at, c.erase, { when: "string", wait: "string", fields: "array", instead: "object", deleted: "string" })) return;
    if (rule.when === undefined && rule.deleted === undefined) bad(at, `needs when, a condition such as "leftOn < add(today(), -60, 'months')", or deleted, such as "30d", for records that were deleted`);
    for (const key of ["wait", "deleted"] as const) if (rule[key] !== undefined && !((duration(rule[key]) ?? 0) >= DAY)) bad(`${at}.${key}`, "is written like 30d, at least 1d");
    for (const key of ["wait", "fields"] as const) if (rule[key] !== undefined && rule.when === undefined) bad(`${at}.${key}`, "goes with when");
    if (rule.when !== undefined && c.single && !rule.fields) bad(at, "would erase the only record. Name the fields to empty in fields");
    if (rule.instead !== undefined && !rule.fields) bad(`${at}.instead`, "goes with fields");
    if (!Array.isArray(rule.fields)) return;
    if (!rule.fields.length) bad(`${at}.fields`, "names no field. Leave it out to erase whole records");
    const alone = (f: string) => c.fields[f]!.unique || (Array.isArray(c.unique) && c.unique.some((u) => ((Array.isArray(u) ? u : u?.fields) ?? []).includes(f)));
    const instead = (kindOf(rule.instead) === "object" ? rule.instead : {}) as Data;
    for (const f of rule.fields) {
      const field = Object.hasOwn(c.fields, f) ? c.fields[f] : undefined;
      if (!field) bad(`${at}.fields`, `there is no field ${f}`);
      else if (isComputed(field) || isFound(field)) bad(`${at}.fields`, `${f} is written by nobody. Name the fields it comes from`);
      else if (field.required && !Object.hasOwn(instead, f)) bad(`${at}.fields`, `${f} is required, so it cannot be empty. Say what stands there afterwards: "instead": { "${f}": "(erased)" }`);
    }
    for (const [f, value] of Object.entries(instead)) {
      const path = `${at}.instead.${f}`;
      const field = Object.hasOwn(c.fields, f) ? c.fields[f] : undefined;
      if (!rule.fields.includes(f) || !field) bad(path, "goes with a field named in fields");
      else if (isExpression(value)) bad(path, "is a fixed value. An expression could bring back what is to go");
      else if (["ref", "member", "file"].includes(field.type)) bad(path, `a ${field.type} can only be emptied`);
      else if (alone(f)) bad(path, "is unique, so several records cannot have the same value there. Let it be emptied");
      else {
        const found: Problem[] = [];
        const kept = record({ v: field }, { v: value }, { zone: bp.timezone ?? "UTC" }, found);
        if (found[0]) bad(path, found[0].message);
        else instead[f] = kept.v;
      }
    }
  }
  for (const [name, value] of entries("collections", bp.collections, NAME)) {
    const at = `collections.${name}`;
    if (!shape(at, value, {
      label: "string", description: "string", fields: "object", rules: "array", unique: "array", noOverlap: "array", sort: "string", title: "string", index: "array", single: "boolean", lock: "object", ask: "object", approver: "string", faceId: "boolean", keepFiles: "string", search: "boolean", similar: "array", reads: "any", erase: "object",
    }, ["fields"])) continue;
    const c = value as unknown as Collection;
    if (c.ask && shape(`${at}.ask`, c.ask, { create: "any", update: "any", delete: "any" }))
      for (const [verb, ask] of Object.entries(c.ask)) if (ask !== true && typeof ask !== "string") bad(`${at}.ask.${verb}`, "must be true or an expression");
    approverShape(at, c.approver, !!c.ask || Object.values(bp.roles ?? {}).some((r) => Object.values((r?.can?.[name] ?? {}) as Data).some(asksIn)));
    fieldsShape(`${at}.fields`, c.fields, "collection");
    if (c.reads !== undefined && (c.reads as unknown) !== true && shape(`${at}.reads`, c.reads, { limit: "any", tell: "number", keep: "string" })) {
      const { limit, tell, keep } = c.reads as ReadLimits;
      const count = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 1;
      if (limit !== undefined && !count(limit)) {
        if (!limit || typeof limit !== "object" || Array.isArray(limit) || !Object.values(limit).every(count)) bad(`${at}.reads.limit`, 'is how many different records a day, such as 300, or by role: { "*": 300, "banto": 2000 }');
        else for (const role of Object.keys(limit)) if (role !== "*" && role !== "banto" && (role === "public" || !Object.hasOwn(bp.roles ?? {}, role))) bad(`${at}.reads.limit.${role}`, role === "owner" ? "the owner in person is never stopped. For their AI, use banto" : role === "public" ? "what visitors read is open to all, and is not counted" : "there is no such role");
      }
      if (tell !== undefined && !count(tell)) bad(`${at}.reads.tell`, "is a whole number, 1 or more");
      if (keep !== undefined && !((duration(keep) ?? 0) >= DAY)) bad(`${at}.reads.keep`, "is written like 365d, at least 1d");
    }
    if (c.erase !== undefined) eraseShape(`${at}.erase`, c);
    checksShape(`${at}.rules`, c.rules);
    if (c.lock && shape(`${at}.lock`, c.lock, { when: "string", with: "array", except: "array", message: "string" }, ["when"])) {
      // What belongs to it may in turn have what belongs to that: the orders of a bill, and the lines of those orders.
      const inside = new Set([name, ...(c.lock.with ?? []).map((w) => String(w).split(".")[0]!)]);
      c.lock.with?.forEach((w, i) => {
        const [from, via, ...more] = String(w).split(".") as [string, string];
        const other = Object.hasOwn(bp.collections, from) ? bp.collections[from]?.fields : undefined;
        const field = other && Object.hasOwn(other, via ?? "") ? other[via] : undefined;
        if (more.length || field?.type !== "ref" || field.multiple || !inside.has(field.to)) bad(`${at}.lock.with[${i}]`, `must be a collection and its ref to ${[...inside].join(" or ")}, such as "orders.bill"`);
      });
      c.lock.except?.forEach((f, i) => {
        const field = Object.hasOwn(c.fields, f) ? c.fields[f] : undefined;
        if (!field || isComputed(field) || isFound(field)) bad(`${at}.lock.except[${i}]`, field ? "is written by nobody. Name fields that people write" : `there is no field ${f}`);
      });
    }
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
    c.similar?.forEach((name, i) => {
      if (typeof name !== "string" || !Object.hasOwn(c.fields, name) || c.fields[name]!.type !== "text") bad(`${at}.similar[${i}]`, "must be a text field of this collection");
      else if (c.similar!.indexOf(name) < i) bad(`${at}.similar[${i}]`, `names ${name} twice`);
    });
    if ((c.similar?.length ?? 0) > SIMILAR_MAX) bad(`${at}.similar`, `takes up to ${SIMILAR_MAX}, because each makes every change a little slower`);
    const named = c.title === undefined ? undefined : Object.hasOwn(c.fields, c.title) ? c.fields[c.title]! : null;
    if (named === null) bad(`${at}.title`, `there is no field ${c.title}`);
    else if ( named && named.type !== "text" && (named.type !== "ref" || named.multiple)) bad(`${at}.title`, "must be a text field of this collection, or a ref to one record");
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
    if (typeof value === "boolean" || value === "ask" || (value === "*" && /\.(read|create|update)$/.test(at) && collection)) return;
    if (!shape(at, value, { where: "string", fields: "any", ask: "any" })) return;
    const g = value as Grant;
    if (g.ask !== undefined && g.ask !== true && typeof g.ask !== "string") bad(`${at}.ask`, "must be true or an expression");
    if (g.fields === undefined || (g.fields as unknown) === "*") return;
    if (!Array.isArray(g.fields)) return bad(`${at}.fields`, 'must be an array of field names, or "*" for all, also those that come later');
    for (const f of g.fields)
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
      if (typeof grants === "boolean" || grants === "read" || grants === "*") continue;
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
    // Until 0.35.0 there were shortcuts. Like the settings of plugins, what a role says about them may stay as it was.
    if (role.shortcuts !== undefined && !alike(role.shortcuts, had?.roles?.[name]?.shortcuts ?? null)) bad(`${at}.shortcuts`, "there are no shortcuts any more. What people use without an AI is an app made outside: see the guide rest");
    if (role.upload !== undefined && typeof role.upload !== "boolean" && fileSize(role.upload) === null) bad(`${at}.upload`, "is true, or the largest file, such as 50mb or 2gb");
    if (role.limit !== undefined && !parseLimit(role.limit)) bad(`${at}.limit`, "is written like 10/minute (second minute hour day)");
  }
  for (const [at, value] of [["keepFiles", bp.keepFiles], ...Object.entries(bp.collections).map(([n, c]) => [`collections.${n}.keepFiles`, c?.keepFiles])] as [string, unknown][])
    if (typeof value === "string" && !(keepMs(value) >= DAY)) bad(at, "is written like 90d, at least 1d, or forever");
  if (bp.archive !== undefined && shape("archive", bp.archive, { journal: "string", records: "object" }) && bp.archive.journal !== undefined && !((duration(bp.archive.journal) ?? 0) >= JOURNAL_MIN))
    bad("archive.journal", "is written like 365d, at least 90d");
  for (const [name, value] of entries("archive.records", bp.archive?.records, NAME)) {
    const at = `archive.records.${name}`;
    if (!shape(at, value, { after: "string", when: "string" }, ["after"])) continue;
    if (!((duration((value as { after: string }).after) ?? 0) >= RECORDS_MIN)) bad(`${at}.after`, "is written like 90d, at least 30d");
  }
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
    if (url.startsWith("$OBANTO_")) bad(`${at}.url`, "cannot be a setting of Obanto itself. Use another name, such as $HOOK_URL");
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
    if (!shape(at, value, { on: "any", if: "string", run: "string", id: "string", input: "object", after: "string" }, ["on", "run"])) continue;
    const { on, run, id, after } = value as unknown as When;
    const action = bp.actions?.[run];
    const places: string[] = [];
    const sorts = new Set<string>();
    for (const event of [on].flat()) {
      const [collection, verb, more] = String(event).split(".");
      const other = eventOf(String(event));
      if (other ? other.collection !== undefined && !bp.collections[other.collection] : !bp.collections[collection!] || !["create", "update", "delete"].includes(verb!) || more) {
        bad(`${at}.on`, `there is no event "${event}" (such as bookings.create, bookings.export, ${Object.values(KINDS).flatMap((k) => ("within" in k ? [] : k.events)).join(", ")})`);
        continue;
      }
      sorts.add(other?.kind ?? "change");
      if (!other || other.collection) places.push(collection!);
      if (verb === "delete" && !other && id === undefined && action?.on) bad(`${at}.id`, "is required: a record that was just deleted cannot be worked on");
      if (other && !other.record && id === undefined && action?.on) bad(`${at}.id`, `is required: ${event} is not about one record of ${action.on}`);
      if (other?.kind === "reading") {
        const reads = bp.collections[collection!]!.reads;
        if (typeof reads !== "object" || (reads.limit === undefined && reads.tell === undefined)) bad(`${at}.on`, `never happens: collections.${collection} needs reads with tell or limit`);
      }
      if (action?.ask && other?.kind === "out") bad(`${at}.run`, `asks a person, and nobody can wait for that while something is being ${verb === "open" ? "opened" : "exported"}. Refuse it with require, or run an action without ask`);
      if (action?.ask && other?.kind === "ask") bad(`${at}.run`, "asks a person itself, and that could go on without end. Run an action without ask");
    }
    if (sorts.size > 1) bad(`${at}.on`, "has events of different kinds, which know different things. Write one entry for each");
    if (new Set(places).size > 1) bad(`${at}.on`, "must be about one collection. Write one entry for each");
    const waits = [on].flat().every((e) => e === "ask.wait");
    if (waits ? !(after && duration(after)! >= MINUTE && duration(after)! <= 90 * DAY) : after !== undefined) bad(`${at}.after`, waits ? 'is required: how long it has waited by then, such as "3d". 1m to 90d' : "only goes with ask.wait");
    if (!action || (sorts.size === 1 && places.length)) targeted(at, run, id, places);
    else if (id !== undefined || !action.on) targeted(at, run, id);
  }
  for (const [name, value] of entries("inbox", bp.inbox, NAME)) {
    const at = `inbox.${name}`;
    if (!shape(at, value, { verify: "any", secret: "string", if: "string", each: "string", once: "string", run: "string", id: "string", input: "object" }, ["verify", "secret", "run"])) continue;
    const { verify, secret, run, id, each } = value as unknown as Inbox;
    if (!/^\$[A-Z][A-Z0-9_]*$/.test(secret) || secret.startsWith("$OBANTO_")) bad(`${at}.secret`, "is $NAME for an environment variable, never the secret itself, and not a setting of Obanto");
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
  for (const [name, value] of entries("apps", bp.apps, NAME)) {
    const at = `apps.${name}`;
    if (!shape(at, value, { label: "string", description: "string", returns: "array", roles: "array", work: "boolean", stay: "string" }, ["returns"])) continue;
    const { returns, roles, stay } = value as unknown as App;
    if (!returns.length || returns.length > 10 || !returns.every(redirectable)) bad(`${at}.returns`, 'is a list of up to 10 full addresses the app takes people back at, such as ["https://app.example.com/callback"]. https, http://localhost, or the scheme of an app on a phone');
    for (const r of roles ?? []) if (r === "public" || !Object.hasOwn(bp.roles ?? {}, r)) bad(`${at}.roles`, `there is no role "${String(r)}" with people who sign in${r === "owner" ? ". The owner may always sign in" : ""}`);
    if (stay !== undefined && !(duration(stay) !== null && duration(stay)! >= MINUTE && duration(stay)! <= 90 * DAY)) bad(`${at}.stay`, 'is how long a sign-in lasts, such as "8h" or "30d". 90d at most');
  }
  // Until 0.34.0 there were plugins. Settings of one do nothing now. As they were, they must not stand in the way of every other change.
  for (const [name, config] of entries("plugins", bp.plugins, NAME)) if (!Object.hasOwn(had?.plugins ?? {}, name) || !alike(config, had!.plugins![name])) bad(`plugins.${name}`, "there are no plugins any more. A website or an app is made outside and uses the API: see the guide rest");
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

/** hears gives, for each place with an expression, what is to hear about it. */
export function expressions(bp: Blueprint, bad: (field: string, message: string) => void, hears?: (at: string) => Pick<Scope, "reads" | "zoned" | "given" | "chosen">) {
  const now = new Date();
  const someone = actorVar({ id: "x", name: "x", role: "x", kind: "agent" });
  const trying = (at: string, run: () => unknown): boolean => {
    try {
      run();
      return true;
    } catch (e) {
      if (!(e instanceof ObantoError)) throw e;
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
      else if (isFound(field)) bad(`${at}.${name}`, "it finds its record by itself with match, so nothing can write it");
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
      if (isFound(field)) {
        const place = `${at}.fields.${f}`;
        const make = linkScope({ collection: name, def: field });
        if (trying(`${place}.match`, () => compile(field.match, scope({ blueprint: bp, params: new Params(), now, strict: true, ...hears?.(place), ...make }))))
          for (const key of sorted(field.sort)) attempt(hears ? place : `${place}.sort`, key.replace(/^-/, ""), make);
      }
      if (isComputed(field) && attempt(`${at}.fields.${f}`, f, row(name))) computed.push(f);
    }
    // Reading a record computes all of them at once, so together they have to fit too.
    if (!hears && computed.length) trying(`${at}.fields`, () => computeAll(computed, scope({ blueprint: bp, params: new Params(), now, strict: true, ...row(name) })));
    c.rules?.forEach((r, i) => attempt(`${at}.rules[${i}].check`, r.check, row(name)));
    if (c.lock) attempt(`${at}.lock.when`, c.lock.when, row(name));
    if (c.erase?.when !== undefined) attempt(`${at}.erase.when`, c.erase.when, row(name));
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
  if (!hears) checkLinks(bp, bad);
  if (!hears) checkLocks(bp, bad);
  for (const [name, rule] of Object.entries(bp.archive?.records ?? {})) {
    const why = staysHere(bp, name);
    if (why && !hears) bad(`archive.records.${name}`, `cannot be: ${why}`);
    if (rule?.when && bp.collections[name]) attempt(`archive.records.${name}.when`, rule.when, row(name));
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
    const kind = kindOfWhen(when);
    const make: Partial<Scope> = kind === null
      ? { vars: { actor: someone, before: beforeVar(bp.collections[collection]!, null) }, ...row(collection) }
      // Only when all of them are about a record do its fields have a name here.
      : { vars: { happened: happenedVar(kind), ...(kind === "out" ? { actor: someone } : {}) }, ...([when.on].flat().every((e) => eventOf(e)!.record) ? row(collection) : {}) };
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

export const SESSION = "8h";
export const SESSION_MAX = "24h";
const SESSION_MAX_MS = 7 * DAY;

/** Values such as ask.url in the messages about a request. */
export const ASK: Var = {
  kind: "value", value: {},
  fields: { id: { type: "text" }, url: { type: "text" }, title: { type: "text" }, reason: { type: "text" } },
};

/** Values before the change, such as before.price. */
export const beforeVar = (c: Collection, data: Data | null): Var => ({
  kind: "value", value: data ?? {}, fields: Object.fromEntries(Object.entries(c.fields).filter(([, f]) => !isComputed(f))),
});

/** How long the content of a file stays after its last use ends. */
const KEEP_FILES = "90d";
export const keepMs = (text: string | undefined) => (text === "forever" ? Infinity : duration(text ?? KEEP_FILES)!);

