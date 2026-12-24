import { type Node, parse } from "./expr.ts";
import { alike } from "./json.ts";
import { DAY, HOUR } from "./time.ts";
import { type Blueprint, type Grant, isComputed, type Permission, type Role, type Verb } from "./types.ts";

export const VERBS: Verb[] = ["read", "create", "update", "delete"];

/** Roles that always exist. owner is the person in charge, banto is the AI that runs the workspace for them. */
export const BUILTIN_ROLES = ["owner", "banto", "system"];

/** Turns the short forms into one shape. null means not allowed. */
function normalizePermission(p: Permission | undefined): Grant | null {
  if (!p) return null;
  if (p === true) return {};
  if (p === "ask") return { ask: true };
  return p;
}

/** What a role says about one thing, or about everything. */
const said = <T>(map: Record<string, T> | undefined, name: string): T | undefined => (map && Object.hasOwn(map, name) ? map[name] : map?.["*"]);

/** What a role may do with a collection. The one place that reads it from the blueprint. */
export function grantOf(role: Role | null | undefined, collection: string, verb: Verb): Grant | null {
  const can = said(role?.can, collection);
  if (can === "read") return verb === "read" ? {} : null;
  return normalizePermission(typeof can === "object" ? can[verb] : can);
}

/** Whether a role may ask when something is free. Whoever sees every booking could work it out anyway. */
export function asksFree(role: Role | null | undefined, collection: string): boolean {
  const [can, read] = [said(role?.can, collection), grantOf(role, collection, "read")];
  return (!!read && !read.where && !read.fields) || (typeof can === "object" && can.free === true);
}

/** What a role may read of a field: in every record, in some only, or not at all. */
export function readable(role: Role, collection: string, field: string): "all" | "some" | null {
  const read = grantOf(role, collection, "read");
  return !read || (read.fields && !read.fields.includes(field)) ? null : read.where ? "some" : "all";
}

/** Whether a role may write a field directly, and so choose what is in it. */
export function writes(bp: Blueprint, role: Role, collection: string, name: string): boolean {
  const field = bp.collections[collection]?.fields[name];
  const grants = (["create", "update"] as const).map((verb) => grantOf(role, collection, verb));
  return !!field && !field.locked && !isComputed(field) && grants.some((g) => g && (!g.fields || g.fields.includes(name)));
}

/** Whether and how a role runs an action. The one place that reads it from the blueprint. */
export const runOf = (role: Role | null | undefined, action: string): Grant | null => normalizePermission(said(role?.run, action));

/** "50mb" in bytes. */
export function fileSize(text: unknown): number | null {
  const m = /^(\d{1,4}(?:\.\d+)?)\s*([kmgt])b$/i.exec(typeof text === "string" ? text.trim() : "");
  return m ? Math.floor(Number(m[1]) * 1024 ** ("kmgt".indexOf(m[2]!.toLowerCase()) + 1)) : null;
}

const uploads = (role: Role) => (role.upload === true ? Infinity : fileSize(role.upload) ?? 0);

/** A stop for runaway programs. Ordinary work never gets there; an AI stuck in a loop stops within the hour. Creating 500 records at once counts as one. */
export const AGENT_LIMIT = "1000/hour";

export function parseLimit(text: string): { count: number; ms: number } | null {
  const m = /^(\d{1,6})\/(second|minute|hour|day)$/.exec(text);
  if (!m || !Number(m[1])) return null;
  return { count: Number(m[1]), ms: { second: 1000, minute: 60_000, hour: HOUR, day: DAY }[m[2]!]! };
}

/** Whether a limit gets looser: either the count or the rate goes up. */
export function looser(before = AGENT_LIMIT, after = AGENT_LIMIT) {
  const [a, b] = [parseLimit(before)!, parseLimit(after)!];
  return b.count > a.count || b.count / b.ms > a.count / a.ms;
}

type Ask = true | string | undefined;

/** Whether a confirmation only got stricter. True only when certain; anything else counts as looser. */
export function tighter(before: Ask, after: Ask): boolean {
  if (alike(before, after) || !before || after === true) return true;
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
    if (alike(a, b)) return true;
    if (a.t === "binary" && a.op === "or") return holds(a.left, b) && holds(a.right, b);
    if (b.t === "binary" && b.op === "and") return holds(a, b.left) && holds(a, b.right);
    if (b.t === "binary" && b.op === "or" && (holds(a, b.left) || holds(a, b.right))) return true;
    if (a.t === "binary" && a.op === "and") return holds(a.left, b) || holds(a.right, b);
    if (a.t !== "binary" || b.t !== "binary" || a.op !== b.op || !/^[<>]/.test(a.op) || !alike(a.left, b.left)) return false;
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

/** Whether a role can only do less. */
export function narrower(before: Role, after: Role): boolean {
  const keys = (a: object = {}, b: object = {}) => new Set(["*", ...Object.keys(a), ...Object.keys(b)]);
  const within = (a: boolean | string[] | undefined, b: boolean | string[] | undefined) => !b || a === true || (Array.isArray(a) && Array.isArray(b) && b.every((x) => a.includes(x)));
  return within(before.approve, after.approve) && within(before.shortcuts, after.shortcuts)
    && [...keys(before.can, after.can)].every((k) => !asksFree(after, k) || asksFree(before, k))
    && (["journal", "undo"] as const).every((k) => !after[k] || before[k])
    && uploads(after) <= uploads(before)
    && (before.limit === after.limit || (!!before.limit && !!after.limit && !looser(before.limit, after.limit)))
    && [...keys(before.run, after.run)].every((k) => narrowerGrant(runOf(before, k), runOf(after, k)))
    && [...keys(before.can, after.can)].every((k) => VERBS.every((v) => narrowerGrant(grantOf(before, k, v), grantOf(after, k, v))));
}
