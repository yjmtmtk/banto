import { fail } from "./errors.ts";
import { FUNCTIONS } from "./expr.ts";
import { alike } from "./json.ts";
import { askNotes } from "./reach.ts";
import { askOf, STAMPS } from "./rights.ts";
import { type Actor, type Data, type Field, type Grant, isOpen } from "./types.ts";
import type { Workspace } from "./workspace.ts";

/** The workspace as this member sees it. Collections, fields and actions out of sight are not even named. */
export function describe(workspace: Workspace, actor: Actor, only?: string) {
  const bp = workspace.blueprint;
  const collections: Record<string, Data> = {};
  for (const [name, c] of Object.entries(bp.collections)) {
    if (only && name !== only) continue;
    const verbs = (["read", "create", "update", "delete"] as const).map((v) => [v, workspace.grants(actor, name, v)] as const).filter(([, given]) => given.length);
    // The rule for bookings, for whoever may ask when something is free.
    const free = workspace.bookable(actor).includes(name);
    const by = free ? c.noOverlap!.flatMap((r) => r.by ?? []) : [];
    if (!verbs.length && !free) continue;
    const readable = workspace.readable(actor, name);
    const writes = verbs.some(([v]) => v === "create" || v === "update");
    const fields = Object.fromEntries(
      Object.entries(c.fields)
        .filter(([f, def]) => readable.has(f) || by.includes(f) || verbs.some(([v, given]) => (v === "create" || v === "update") && isOpen(def) && given.some((g) => !g.fields || g.fields.includes(f))))
        .map(([f, def]) => [f, short(def)]),
    );
    collections[name] = {
      ...(c.label ? { label: c.label } : {}),
      ...(c.description ? { description: c.description } : {}),
      ...(c.single ? { single: true } : {}),
      ...(writes && c.similar?.some((f) => readable.has(f)) ? { similar: c.similar.filter((f) => readable.has(f)) } : {}),
      ...(writes && c.lock ? { lock: workspace.quotes(actor, `collections.${name}.lock.when`) ? c.lock : { ...c.lock, when: undefined } } : {}),
      ...(writes && c.erase ? { erase: workspace.quotes(actor, `collections.${name}.erase.when`) ? c.erase : { ...c.erase, when: undefined } } : {}),
      ...(workspace.reads.about(actor, name) ? { reads: workspace.reads.about(actor, name) } : {}),
      fields,
      can: { ...Object.fromEntries(verbs.map(([v, given]) => [v, allowances(given, v === "read" ? [...Object.keys(fields), ...STAMPS] : v === "delete" ? [] : Object.keys(fields).filter((f) => isOpen(c.fields[f]!)))])), ...(free ? { free: true } : {}) },
      ...(c.ask ? { ask: c.ask } : {}),
      ...(writes && (c.rules?.length || c.noOverlap?.length || c.unique?.length) ? { rules: [...[...(c.rules ?? []), ...(c.noOverlap ?? [])].map((r) => r.message), ...(c.unique ?? []).map((u) => (Array.isArray(u) ? { fields: u } : u)).map((u) => u.message ?? `${u.fields.join(" + ")} must be unique${u.where ? ` where ${u.where}` : ""}`)] } : {}),
    };
  }
  if (only && !collections[only]) fail("not_found", `There is no collection "${only}"`, `You can use: ${Object.keys(describe(workspace, actor).collections).join(", ")}`);
  const actions = Object.fromEntries(
    Object.entries(bp.actions ?? {}).flatMap(([name, a]) => {
      const grants = workspace.runGrants(actor, name);
      if (!grants.length || (only && a.on !== only)) return [];
      const asks = [askOf(grants), a.ask].filter(Boolean);
      return [[name, {
        ...(a.label ? { label: a.label } : {}),
        ...(a.description ? { description: a.description } : {}),
        ...(a.on ? { on: a.on } : {}),
        ...(a.input ? { input: Object.fromEntries(Object.entries(a.input).map(([n, f]) => [n, short(f)])) } : {}),
        ...(a.answer ? { answers: Object.keys(a.answer) } : {}),
        ...(a.require?.length ? { requires: a.require.map((r) => r.message) } : {}),
        ...(asks.length ? { ask: asks.length > 1 ? asks : asks[0] } : {}),
      }]];
    }),
  );
  return {
    workspace: { name: bp.name, ...(bp.description ? { description: bp.description } : {}), timezone: bp.timezone ?? "UTC", now: workspace.now() },
    you: { id: actor.id, name: actor.name, role: actor.role, ...(actor.roles ? { roles: actor.roles } : {}), kind: actor.kind, ...(actor.kind === "agent" && workspace.people.sessionOf(actor.connection) ? { confirmsInChatUntil: workspace.people.sessionOf(actor.connection)!.until } : {}) },
    collections,
    actions,
    ...(!only && ["owner", "banto"].includes(actor.role) ? Object.fromEntries((["jobs", "when", "inbox", "apps"] as const).filter((k) => Object.keys(bp[k] ?? {}).length).map((k) => [k, bp[k]])) : {}),
    ...(!only && ["owner", "banto"].includes(actor.role) && askNotes(bp).length ? { attention: askNotes(bp) } : {}),
    ...(only ? {} : {
      notes: [
        "Times come back as ISO 8601 in UTC. A time sent without an offset is read in the workspace's time zone.",
        "Only actions can change locked fields. formula and rollup are computed, and a ref with match finds its record by itself.",
        ...(Object.values(collections).some((c) => c.lock) ? ["A record whose lock.when is true is closed, with the records that point to it through lock.with: only the fields in lock.except change, and what it shows stays as it was."] : []),
        ...(actor.roles ? ["You have several roles. A list under can has what each of them allows. You see what any of them shows, so a field may be missing in some records. A change has to be allowed as a whole by one of them."] : []),
        "Anything with ask becomes a request, and does not run until a person approves it.",
      ],
      expressions: `Compare with == != < <= > >=, combine with and or not, in ['a','b'], arithmetic, & joins text. Follow references like session.title. Functions: ${FUNCTIONS.join(" / ")}`,
    }),
  };
}

/** What each of several roles allows, unless one allows everything. */
function allowances(grants: Grant[], all: string[]): true | Data | Data[] {
  const each = grants.map((g) => allowance(g, all));
  const some = each.filter((a, i): a is Data => a !== true && !each.slice(0, i).some((b) => alike(a, b)));
  return each.includes(true) ? true : some.length > 1 ? some : some[0]!;
}

/** all are the fields that this is about. Whoever may do so with each of them needs no list, and others only those of them. */
function allowance(grant: Grant, all: string[]): true | Data {
  const out: Data = {};
  if (grant.where) out.where = grant.where;
  if (grant.fields && !all.every((f) => grant.fields!.includes(f))) out.fields = grant.fields.filter((f) => all.includes(f));
  if (grant.ask) out.ask = grant.ask;
  return Object.keys(out).length ? out : true;
}

function short(field: Field): Data {
  if (field.type === "formula" || field.type === "rollup")
    return { type: "computed", ...(field.label ? { label: field.label } : {}), ...(field.description ? { description: field.description } : {}) };
  if (field.type === "list") return { ...field, fields: Object.fromEntries(Object.entries(field.fields).map(([n, f]) => [n, short(f)])) };
  return { ...field };
}
