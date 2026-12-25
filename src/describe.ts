import { fail } from "./errors.ts";
import { FUNCTIONS } from "./expr.ts";
import { active } from "./plugin.ts";
import { askNotes } from "./reach.ts";
import { STAMPS } from "./rights.ts";
import { type Actor, type Data, type Field, type Grant, isOpen } from "./types.ts";
import type { Workspace } from "./workspace.ts";

/** The workspace as this member sees it. Collections, fields and actions out of sight are not even named. */
export function describe(workspace: Workspace, actor: Actor, only?: string) {
  const bp = workspace.blueprint;
  const collections: Record<string, Data> = {};
  for (const [name, c] of Object.entries(bp.collections)) {
    if (only && name !== only) continue;
    const verbs = (["read", "create", "update", "delete"] as const).map((v) => [v, workspace.grant(actor, name, v)] as const).filter(([, g]) => g);
    // The rule for bookings, for whoever may ask when something is free.
    const free = workspace.bookable(actor).includes(name);
    const by = free ? c.noOverlap!.flatMap((r) => r.by ?? []) : [];
    if (!verbs.length && !free) continue;
    const readable = workspace.readable(actor, name);
    const writes = verbs.some(([v]) => v === "create" || v === "update");
    const fields = Object.fromEntries(
      Object.entries(c.fields)
        .filter(([f, def]) => readable.has(f) || by.includes(f) || verbs.some(([v, g]) => (v === "create" || v === "update") && isOpen(def) && (!g!.fields || g!.fields.includes(f))))
        .map(([f, def]) => [f, short(def)]),
    );
    collections[name] = {
      ...(c.label ? { label: c.label } : {}),
      ...(c.description ? { description: c.description } : {}),
      ...(c.single ? { single: true } : {}),
      ...(writes && c.lock ? { lock: workspace.quotes(actor, `collections.${name}.lock.when`) ? c.lock : { ...c.lock, when: undefined } } : {}),
      fields,
      can: { ...Object.fromEntries(verbs.map(([v, g]) => [v, allowance(g!, v === "read" ? [...Object.keys(fields), ...STAMPS] : v === "delete" ? [] : Object.keys(fields).filter((f) => isOpen(c.fields[f]!)))])), ...(free ? { free: true } : {}) },
      ...(c.ask ? { ask: c.ask } : {}),
      ...(writes && (c.rules?.length || c.noOverlap?.length || c.unique?.length) ? { rules: [...[...(c.rules ?? []), ...(c.noOverlap ?? [])].map((r) => r.message), ...(c.unique ?? []).map((u) => (Array.isArray(u) ? { fields: u } : u)).map((u) => u.message ?? `${u.fields.join(" + ")} must be unique${u.where ? ` where ${u.where}` : ""}`)] } : {}),
    };
  }
  if (only && !collections[only]) fail("not_found", `There is no collection "${only}"`, `You can use: ${Object.keys(describe(workspace, actor).collections).join(", ")}`);
  const actions = Object.fromEntries(
    Object.entries(bp.actions ?? {}).flatMap(([name, a]) => {
      const grant = workspace.runGrant(actor, name);
      if (!grant || (only && a.on !== only)) return [];
      return [[name, {
        ...(a.label ? { label: a.label } : {}),
        ...(a.description ? { description: a.description } : {}),
        ...(a.on ? { on: a.on } : {}),
        ...(a.input ? { input: Object.fromEntries(Object.entries(a.input).map(([n, f]) => [n, short(f)])) } : {}),
        ...(a.answer ? { answers: Object.keys(a.answer) } : {}),
        ...(a.require?.length ? { requires: a.require.map((r) => r.message) } : {}),
        ...(grant.ask || a.ask ? { ask: [grant.ask, a.ask].filter(Boolean).length > 1 ? [grant.ask, a.ask] : (grant.ask ?? a.ask) } : {}),
      }]];
    }),
  );
  return {
    workspace: { name: bp.name, ...(bp.description ? { description: bp.description } : {}), timezone: bp.timezone ?? "UTC", now: workspace.now() },
    you: { id: actor.id, name: actor.name, role: actor.role, kind: actor.kind, ...(actor.kind === "agent" && workspace.people.sessionOf(actor.connection) ? { confirmsInChatUntil: workspace.people.sessionOf(actor.connection)!.until } : {}) },
    collections,
    actions,
    ...(!only && ["owner", "banto"].includes(actor.role) ? Object.fromEntries((["jobs", "when", "inbox", "apps"] as const).filter((k) => Object.keys(bp[k] ?? {}).length).map((k) => [k, bp[k]])) : {}),
    ...(!only && ["owner", "banto"].includes(actor.role) && askNotes(bp).length ? { attention: askNotes(bp) } : {}),
    ...(!only && workspace.plugins.length && ["owner", "banto"].includes(actor.role) ? { plugins: plugins(workspace) } : {}),
    ...(only ? {} : {
      notes: [
        "Times come back as ISO 8601 in UTC. A time sent without an offset is read in the workspace's time zone.",
        "Only actions can change locked fields. formula and rollup are computed, and a ref with match finds its record by itself.",
        ...(Object.values(collections).some((c) => c.lock) ? ["A record whose lock.when is true is closed, with the records that point to it through lock.with: only the fields in lock.except change, and what it shows stays as it was."] : []),
        "Anything with ask becomes a request, and does not run until a person approves it.",
      ],
      expressions: `Compare with == != < <= > >=, combine with and or not, in ['a','b'], arithmetic, & joins text. Follow references like session.title. Functions: ${FUNCTIONS.join(" / ")}`,
    }),
  };
}

/** The plugins in use, and when to add the others. */
function plugins(workspace: Workspace): Data {
  const using = active(workspace.plugins, workspace.blueprint);
  const others = workspace.plugins.filter((p) => !using.some((u) => u.plugin === p));
  return {
    ...Object.fromEntries(using.map(({ plugin, config }) => [plugin.name, { ...plugin.describe?.(config), ...(workspace.base ? { url: workspace.base } : {}) }])),
    ...(others.length ? { canAdd: Object.fromEntries(others.map((p) => [p.name, p.summary])) } : {}),
  };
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
