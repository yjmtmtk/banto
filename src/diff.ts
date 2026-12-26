import { keepMs, SESSION, SESSION_MAX } from "./blueprint.ts";
import { alike, canonical } from "./json.ts";
import { watchesOut } from "./events.ts";
import { erasesMore } from "./expiry.ts";
import { guarded, newlyReached, type Uses, usesOf } from "./reach.ts";
import { watchesLess } from "./reads.ts";
import { grantOf, looser, narrower, readable, runOf, tighter } from "./rights.ts";
import { duration } from "./time.ts";
import { type Action, type Blueprint, type Collection, type Data, type Field, isComputed, isFound, type Role, type Trigger, type When } from "./types.ts";

export interface Change {
  path: string;
  kind: "add" | "change" | "remove";
  careful: boolean;
  before?: unknown;
  after?: unknown;
}

/** Changes that loosen how we make sure it is the person. These need the device again, even while the session is open. */
export const loosensProof = (changes: Change[]) => changes.some((c) => c.careful && (
  c.path === "session" || c.path === "sessionMax" || c.path.endsWith(".faceId") || ((c.before as Data | null)?.faceId === true && (c.after as Data | null)?.faceId !== true)));

/**
 * careful marks changes that need a person. Changes that can be undone go through; only two kinds stop:
 * what cannot be taken back once outside (what is public, where messages go), and an AI loosening its own limits (roles, confirmations).
 * held are the roles that members have. Adding one of these back gives them something at once. known are fields there were before and that this role did not see then: they can hold something.
 */
export function diff(before: Blueprint, after: Blueprint, held: ReadonlySet<string> = new Set(), known: (collection: string, field: string, role: string) => boolean = () => false): Change[] {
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
      return guard.actions.has(name) && !!b[name] && alike(Object.keys((a[name] as Action).input ?? {}), Object.keys((b[name] as Action).input ?? {})) && said(a[name]) !== said(b[name]);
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
  const equal = (a: unknown, b: unknown): boolean => alike(a, b) && ordered(a) === ordered(b);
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
        const wordsOnly = alike(words(a[name] as Data), words(b[name] as Data));
        changes.push({ path, kind: "change", careful: (!wordsOnly && careful("change", name, a[name], b[name])) || misled(path, name, a, b) });
      }
    }
    if (reordered(a, b)) changes.push({ path: at, kind: "change", careful: false });
  }
  const kindOf = (old: unknown, now: unknown) => (!old ? "add" : !now ? "remove" : "change");
  const single: { [key in "name" | "description" | "timezone" | "agentLimit" | "keepFiles" | "session" | "sessionMax"]: () => boolean } = {
    name: () => false,
    description: () => false,
    timezone: () => guard.dated,
    agentLimit: () => looser(before.agentLimit, after.agentLimit),
    keepFiles: () => keepMs(after.keepFiles) < keepMs(before.keepFiles),
    session: () => duration(after.session ?? SESSION)! > duration(before.session ?? SESSION)!,
    sessionMax: () => duration(after.sessionMax ?? SESSION_MAX)! > duration(before.sessionMax ?? SESSION_MAX)!,
  };
  for (const [key, careful] of Object.entries(single) as [keyof typeof single, () => boolean][])
    if (before[key] !== after[key]) changes.push({ path: key, kind: kindOf(before[key], after[key]), careful: careful() });

  // Where it is kept changes nothing about what is there or who may see it.
  if (!alike(before.archive, after.archive)) changes.push({ path: "archive", kind: kindOf(before.archive, after.archive), careful: false });

  // Showing a field that is new holds nothing back: there is nothing in it yet. What comes out through a computed one is judged as such.
  const usesAfter = usesOf({ ...after, roles: apartFromSelf(after.roles) });
  const shown = Object.fromEntries(Object.entries(before.roles ?? {}).map(([name, role]) => [name, withNew(name, role, after.roles?.[name], before, after, usesAfter, (c, f) => known(c, f, name))]));
  const reached = newlyReached(before, uses, after, shown);
  /** A field that shows someone what they may not read, or that now leads to other records which do. */
  const exposes = (collection: string, name: string, old: Field | undefined, now: Field | undefined) =>
    !!now && !alike(plain(old), plain(now)) && (reached.place(collection, name) || ((!!old || isComputed(now) || isFound(now)) && reached.field(collection, name)) || (reached.any && now.type === "ref" && old?.type === "ref" && old.to !== now.to));
  const holds = (collection: string) => [...guard.fields, ...guard.asks].some((f) => f.startsWith(`${collection}.`));
  /** What takes down who took what, and where it is kept. It is there to watch, the AI included, so loosening it is a matter for a person. */
  const watched = new Set(Object.values(before.when ?? {}).filter(watchesOut).map((w) => w.run));
  const watching = new Set([...watched].flatMap((name) => before.actions?.[name]?.steps.flatMap((s) => s.create ?? []) ?? []));
  section("collections", before.collections, after.collections, (kind, name) => kind === "remove"
    ? watching.has(name) || !!before.collections[name]!.reads || holds(name) || !!before.collections[name]!.ask || !!before.collections[name]!.faceId
    : !!after.collections[name]!.approver || !!after.collections[name]!.erase || Object.entries(after.collections[name]!.fields).some(([f, field]) => exposes(name, f, undefined, field)), (collection, path, a, b) => {
    section(`${path}.fields`, a.fields as Data, b.fields as Data, (kind, field, old, now) =>
      exposes(collection, field, old as Field | undefined, now as Field | undefined) ||
      kind !== "add" && !alike(plain(old), plain(now)) && guard.asks.has(`${collection}.${field}`) ||
      // A choice more in a stored field shows nothing by itself. A new formula does, and so does what a record without a value gets.
      kind !== "add" && !alike(plain(old), plain(now)) && guard.shows.has(`${collection}.${field}`) && (isComputed(old as Field) || !now || (old as Field).type !== (now as Field).type || !alike((old as Field).default ?? null, (now as Field).default ?? null) || isFound(old as Field) || isFound(now as Field)) ||
      kind !== "add" && guard.fields.has(`${collection}.${field}`) && !!(old as Field).locked && !(now as Field | undefined)?.locked);
    const rest = ({ fields: _, ...c }: Data) => c;
    for (const key of new Set([...Object.keys(rest(a)), ...Object.keys(rest(b))]))
      if (!alike(a[key], b[key]))
        changes.push({ path: `${path}.${key}`, kind: a[key] === undefined ? "add" : b[key] === undefined ? "remove" : "change", careful: reached.under(`${path}.${key}`) || key === "approver" || (key === "reads" && watchesLess(before, after, collection)) || (key === "erase" && erasesMore(before, after, collection)) || (key === "lock" && !!a.lock && watching.has(collection)) || (key === "faceId" && !!a.faceId) || (key === "keepFiles" && keepMs((b.keepFiles ?? after.keepFiles) as string) < keepMs((a.keepFiles ?? before.keepFiles) as string)) || key === "ask" && !(["create", "update", "delete"] as const).every((v) => tighter((a.ask as Collection["ask"])?.[v], (b.ask as Collection["ask"])?.[v])) });
  });
  // Adding a confirmation or making one stricter does not keep anyone waiting.
  const onlyTighter = (old: unknown, now: unknown) =>
    !!old && !!now && alike({ ...words(old as Data), ask: null, faceId: null }, { ...words(now as Data), ask: null, faceId: null }) && (!(old as Action).faceId || !!(now as Action).faceId) && tighter((old as Action).ask, (now as Action).ask);
  // An answer is computed with the rights of the blueprint, so a new one can show what the role cannot read.
  const tells = (name: string, old: Action | undefined, now: Action | undefined) => !!now?.answer && !alike([old?.answer ?? null, old?.steps ?? null, old?.require ?? null], [now.answer, now.steps, now.require ?? null])
    && Object.values(before.roles ?? {}).some((r) => runOf(r, name));
  // So is a notice. What the owner gets, the owner could see anyway.
  const others = (old: Action | undefined, now: Action | undefined) => !!now?.steps.some((s) => s.tell && s.tell !== "owner") && !alike(old?.steps ?? null, now.steps);
  section("actions", before.actions as Data, after.actions as Data, (_, name, old, now) => !onlyTighter(old, now) && (
    // It says who may approve, with or without a right of their role.
    (old as Action | undefined)?.approver !== (now as Action | undefined)?.approver ||
    others(old as Action | undefined, now as Action | undefined) ||
    tells(name, old as Action | undefined, now as Action | undefined) || (!!now && reached.under(`actions.${name}`)) ||
    (!!old && watched.has(name)) ||
    guard.actions.has(name) || (!!now && guard.written(now as Action).some((f) => guard.fields.has(f)))));
  section("roles", before.roles as Data, after.roles as Data, (kind, name, old, now) => (kind === "change" && (!narrower([before, shown[name]!], [after, now as Role]))) || (kind === "add" && (name === "public" || (held.has(name) && !narrower([before, {}], [after, now as Role])))));
  // A confirmation of the action or of a collection holds whatever sets it off. One that only a role has would be gone around.
  const unasked = (now: unknown) => !!now && guard.actions.has((now as Trigger).run) && !after.actions?.[(now as Trigger).run]?.ask;
  section("hooks", before.hooks as Data, after.hooks as Data, (kind) => kind !== "remove");
  section("jobs", before.jobs as Data, after.jobs as Data, (_, __, ___, now) => unasked(now));
  section("when", before.when as Data, after.when as Data, (_, __, old, now) => unasked(now) || (!!old && watchesOut(old as When)));
  section("inbox", before.inbox as Data, after.inbox as Data, (kind) => kind !== "remove");
  // Its name stands on the page where people sign in, so another name is a matter for a person too.
  section("apps", before.apps as unknown as Data, after.apps as unknown as Data, (kind) => kind !== "remove", (_, path, a, b) => { if (!equal(a, b)) changes.push({ path, kind: "change", careful: true }); });
  const at = (bp: Blueprint, path: string) => path.split(".").reduce<unknown>((v, key) => (v as Data | undefined)?.[key], bp);
  const parts: Change[] = [...new Set([...Object.keys(before.plugins ?? {}), ...Object.keys(after.plugins ?? {})])].flatMap((name) => {
    const [old, now] = [before.plugins?.[name] ?? null, after.plugins?.[name] ?? null];
    if (alike(old, now)) return [];
    // Taking one out changes nothing, so nobody needs to look.
    return [{ path: `plugins.${name}`, kind: kindOf(old, now), careful: now !== null, before: old, after: now }];
  });
  return [
    ...changes.map((c) => (c.careful ? { ...c, before: at(before, c.path) ?? null, after: at(after, c.path) ?? null } : c)),
    ...parts,
  ];
}

/** Whether something names whoever asks. The whole comparison, so that nothing is joined to what is compared. */
const SELF = /(?<=^|\(|\band\s|\bor\s|\bnot\s)\s*(?:[A-Za-z_][\w.]*\s*==\s*actor\.id|has\(\s*[A-Za-z_][\w.]*\s*,\s*actor\.id\s*\))(?=\s*(?:$|\)|and\b|or\b))/g;
/** The roles without the comparisons that tell somebody only what is theirs, such as driver.account == actor.id. They give away no field, whatever it is. */
const apartFromSelf = (roles: Blueprint["roles"] = {}): Record<string, Role> => Object.fromEntries(Object.entries(roles).map(([name, role]) => [name, {
  ...role, can: Object.fromEntries(Object.entries(role.can ?? {}).map(([c, can]) => [c, typeof can !== "object" ? can
    : Object.fromEntries(Object.entries(can).map(([verb, p]) => [verb, typeof (p as Data)?.where === "string" ? { ...(p as Data), where: String((p as Data).where).replace(SELF, " true") } : p]))])),
} as Role]));

/** A role as it was, with the fields and collections that are new and that it gets. A collection for everyone outside is another matter. */
function withNew(name: string, role: Role, now: Role | undefined, before: Blueprint, after: Blueprint, uses: Uses, known: (collection: string, field: string) => boolean): Role {
  if (!now) return role;
  // Which records somebody gets tells of whatever the condition goes by.
  const tells = (c: string) => uses.fields.some((u) => u.at.startsWith(`roles.${name}.can.${c}.`) && after.collections[u.collection]?.fields[u.field] && !(u.collection === c ? readable(now, c, u.field) : readable(now, u.collection, u.field) === "all"));
  const made = name === "public" ? [] : Object.entries(now.can ?? {}).filter(([c]) => after.collections[c] && !before.collections[c] && !Object.keys(after.collections[c].fields).some((f) => known(c, f)) && !tells(c));
  if (!role.can && !made.length) return role;
  return { ...role, can: Object.fromEntries([...made, ...Object.entries(role.can ?? {}).map(([c, can]) => {
    if (typeof can !== "object" || !before.collections[c] || !after.collections[c]) return [c, can];
    const fresh = Object.keys(after.collections[c].fields).filter((f) => !before.collections[c]!.fields[f] && !known(c, f));
    return [c, { ...can, ...Object.fromEntries((["read", "create", "update"] as const).flatMap((verb) => {
      const p = can[verb];
      const more = fresh.filter((f) => grantOf(now, c, verb)?.fields?.includes(f));
      return typeof p === "object" && Array.isArray(p.fields) && more.length ? [[verb, { ...p, fields: [...p.fields, ...more] }]] : [];
    })) }] as const;
  })]) };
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
