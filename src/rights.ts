import { type Node, parse, pathsOf } from "./expr.ts";
import { alike } from "./json.ts";
import { DAY, HOUR } from "./time.ts";
import { type Blueprint, type Collection, type Grant, isOpen, type Permission, type Role, type Verb } from "./types.ts";

export const VERBS: Verb[] = ["read", "create", "update", "delete"];

/** Roles that always exist. owner is the person in charge, banto is the AI that runs the workspace for them. */
export const BUILTIN_ROLES = ["owner", "banto", "system"];

/** Turns the short forms into one shape. null means not allowed. */
function normalizePermission(p: Permission | undefined): Grant | null {
  if (!p) return null;
  if (p === true || p === "*") return {};
  if (p === "ask") return { ask: true };
  const { fields, ...rest } = p;
  return fields === undefined || fields === "*" ? rest : { ...rest, fields };
}

/** What a role says about one thing, or about everything. */
const said = <T>(map: Record<string, T> | undefined, name: string): T | undefined => (map && Object.hasOwn(map, name) ? map[name] : map?.["*"]);

/** What a role may do with a collection. The one place that reads it from the blueprint. */
export function grantOf(role: Role | null | undefined, collection: string, verb: Verb): Grant | null {
  const can = said(role?.can, collection);
  if (can === "*") return {};
  if (can === "read") return verb === "read" ? {} : null;
  if (typeof can !== "object") return normalizePermission(can);
  const grant = normalizePermission(can[verb]);
  // Whoever writes without a list of their own writes what they see.
  const seen = grant && !grant.fields && (verb === "create" || verb === "update") && !everything(can[verb]) ? normalizePermission(can.read)?.fields : undefined;
  return seen ? { ...grant, fields: seen } : grant;
}

const either = (wheres: string[]): string | Node => (wheres.length === 1 ? wheres[0]! : wheres.map(parse).reduce((left, right) => ({ t: "binary", op: "or", left, right })));

/** What somebody sees of a collection. where is which records. A field in shows is seen only in those where the condition there holds, the others in all of them. */
export interface Sight {
  where?: string | Node;
  fields?: string[];
  shows: ReadonlyMap<string, string | Node | null>;
}
const ALWAYS: Sight["shows"] = new Map();

/**
 * What several roles let somebody read, added up record by record: of each, the fields of those roles that let them read this one. Adding up the records and
 * the fields apart would show the price one role sees in some records in all those another role sees without it.
 */
export function sightOf(grants: Grant[]): Sight | null {
  const [first] = grants;
  if (!first) return null;
  if (grants.length === 1) return { ...first, shows: ALWAYS };
  const conditions = (some: Grant[]) => (some.every((g) => g.where) ? [...new Set(some.map((g) => g.where!))] : null);
  const all = conditions(grants);
  const fields = grants.every((g) => g.fields) ? [...new Set(grants.flatMap((g) => g.fields!))] : undefined;
  const shows = new Map<string, string | Node | null>();
  // One that names no fields stands for all there are, and those are not known here, so it says so under "*". null is always.
  for (const name of new Set(grants.flatMap((g) => g.fields ?? ["*"]))) {
    const own = conditions(grants.filter((g) => !g.fields || g.fields.includes(name)));
    shows.set(name, own && own.length !== all?.length ? either(own) : null);
  }
  return { ...(all ? { where: either(all) } : {}), ...(fields ? { fields } : {}), shows: [...shows.values()].some(Boolean) ? shows : ALWAYS };
}
/** The condition under which a field is seen, or undefined when it is in every record they see. */
export const showsWhen = ({ shows }: Sight, field: string): string | Node | null =>
  (!shows.size || field === "id" || field === "version" ? null : (shows.has(field) ? shows.get(field) : shows.get("*")) ?? null);

const everything = (p: Permission | undefined) => p === "*" || (typeof p === "object" && p.fields === "*");

/** What a role that reads all fields of a collection reads, besides the id and the version, which everybody does. */
export const STAMPS = ["createdAt", "createdBy", "updatedAt", "updatedBy"];
const allOf = (c: Collection) => [...Object.keys(c.fields), ...STAMPS];

/**
 * A blueprint in which each role says which fields it reads. true means the fields there are, so one that is added later is seen by nobody it was not given
 * to. This is how a blueprint is stored, and one stored before is read like this. hides leaves out a field where true was written.
 */
export function writtenOut(bp: Blueprint, hides: (role: string, collection: string, field: string) => boolean = () => false): Blueprint {
  let changed = false;
  const roles = Object.fromEntries(Object.entries(bp.roles ?? {}).map(([name, role]) => [name, {
    ...role,
    ...(role.can ? { can: Object.fromEntries(Object.entries(role.can).map(([c, can]) => {
      const def = bp.collections[c];
      if (c === "*" && can === "*") {
        changed = true;
        return [c, true];
      }
      if (c === "*" || !can || !def) return [c, can];
      const whole = can === "*" ? { read: "*" as const, create: true, update: true, delete: true } : can === true ? { read: true, create: true, update: true, delete: true } : can === "read" ? { read: true } : can;
      const listed = (p: Permission | undefined, fields: () => string[]): Permission | undefined =>
        !p || p === "*" || (typeof p === "object" && p.fields) ? p : { ...(p === true ? {} : p === "ask" ? { ask: true as const } : p), fields: fields() };
      const read = listed(whole.read, () => allOf(def).filter((f) => !hides(name, c, f)));
      const out = { ...whole, ...(read ? { read } : {}) };
      // A form for visitors shows nothing, and takes the fields there are now.
      if (!read) for (const verb of ["create", "update"] as const) {
        const p = listed(whole[verb], () => Object.keys(def.fields).filter((f) => isOpen(def.fields[f]!)));
        if (p) out[verb] = p;
      }
      if (alike(out, can)) return [c, can];
      changed = true;
      return [c, out];
    })) } : {}),
  }]));
  return changed ? { ...bp, roles } : bp;
}

/** The roles that work with a collection without seeing a field of it: those that read it, or fill in a form for it. */
export const blindTo = (bp: Blueprint, collection: string, field: string): string[] => Object.entries(bp.roles ?? {}).flatMap(([name, role]) => {
  const grants = grantOf(role, collection, "read") ?? (isOpen(bp.collections[collection]!.fields[field]!) ? (grantOf(role, collection, "create") ?? grantOf(role, collection, "update")) : null);
  return grants?.fields && !grants.fields.includes(field) ? [name] : [];
});

/** Adds a field to what a role reads or, where it reads nothing, to what it fills in. Answers whether it works with the collection at all. */
export function showTo(role: Role, collection: string, def: Collection, field: string): boolean {
  const can = role.can?.[collection];
  if (typeof can !== "object") return !!said(role.can, collection);
  const order = allOf(def);
  let there = false;
  for (const verb of can.read ? (["read"] as const) : (["create", "update"] as const)) {
    const p = can[verb];
    there ||= !!p;
    if (typeof p === "object" && Array.isArray(p.fields) && !p.fields.includes(field))
      can[verb] = { ...p, fields: [...p.fields, field].sort((a, b) => order.indexOf(a) - order.indexOf(b)) };
  }
  return there;
}

/** Collections in which a role may create and yet cannot, because a field that is required is not one it fills in. */
export const cannotCreate = (bp: Blueprint): string[] => Object.entries(bp.roles ?? {}).flatMap(([name, role]) => Object.entries(bp.collections).flatMap(([c, { fields }]) => {
  const may = grantOf(role, c, "create")?.fields;
  const lacks = may ? Object.keys(fields).filter((f) => isOpen(fields[f]!) && fields[f]!.required && fields[f]!.default === undefined && !may.includes(f)) : [];
  return lacks.length ? [`${role.label ?? name} cannot create in ${c}, because ${lacks.join(" and ")} is required and the role does not see it.`] : [];
}));

/** Whether a role may ask when something is free. Whoever sees of every booking what the rule goes by could work it out anyway. */
export function asksFree(bp: Blueprint, role: Role | null | undefined, collection: string): boolean {
  const [can, read] = [said(role?.can, collection), grantOf(role, collection, "read")];
  if (typeof can === "object" && can.free === true) return true;
  if (!read || read.where) return false;
  const { fields: known = {}, noOverlap = [] } = bp.collections[collection] ?? {};
  return !read.fields || noOverlap.every((r) => [r.from, r.to, r.amount, ...(r.by ?? []), ...[r.where, r.max].flatMap((e) => (typeof e === "string" ? pathsOf(e).map(([first]) => first) : []))]
    .every((f) => f === undefined || !Object.hasOwn(known, f) || read.fields!.includes(f)));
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
  return !!field && isOpen(field) && grants.some((g) => g && (!g.fields || g.fields.includes(name)));
}

/** Whether and how a role runs an action. The one place that reads it from the blueprint. */
export const runOf = (role: Role | null | undefined, action: string): Grant | null => normalizePermission(said(role?.run, action));

/** What several roles ask before they allow something: nobody is asked where one of them does not. */
export function askOf(grants: Grant[]): Grant["ask"] {
  const asks = [...new Set(grants.map((g) => g.ask))];
  if (asks.some((ask) => !ask)) return undefined;
  const when = asks.filter((ask) => typeof ask === "string");
  return when.length > 1 ? when.map((ask) => `(${ask})`).join(" and ") : when[0] ?? true;
}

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

/** Of several limits, the one that lets the fewest through over time. */
export const tightest = (limits: string[]): string | undefined => {
  const rate = (limit: string) => { const { count, ms } = parseLimit(limit)!; return count / ms; };
  return limits.reduce<string | undefined>((a, b) => (a === undefined || rate(b) < rate(a) ? b : a), undefined);
};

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

/** Whether a role can only do less. Each comes with the blueprint it is in. */
export function narrower([was, before]: [Blueprint, Role], [is, after]: [Blueprint, Role]): boolean {
  const keys = (a: object = {}, b: object = {}) => new Set(["*", ...Object.keys(a), ...Object.keys(b)]);
  const within = (a: boolean | string[] | undefined, b: boolean | string[] | undefined) => !b || a === true || (Array.isArray(a) && Array.isArray(b) && b.every((x) => a.includes(x)));
  return within(before.approve, after.approve)
    && [...keys(before.can, after.can)].every((k) => !asksFree(is, after, k) || asksFree(was, before, k))
    && (["journal", "undo"] as const).every((k) => !after[k] || before[k])
    && uploads(after) <= uploads(before)
    && (before.limit === after.limit || (!!before.limit && !!after.limit && !looser(before.limit, after.limit)))
    && [...keys(before.run, after.run)].every((k) => narrowerGrant(runOf(before, k), runOf(after, k)))
    && [...keys(before.can, after.can)].every((k) => VERBS.every((v) => narrowerGrant(grantOf(before, k, v), grantOf(after, k, v))));
}
