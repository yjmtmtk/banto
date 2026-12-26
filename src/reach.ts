import { expressions, isExpression } from "./blueprint.ts";
import { asksFree, readable, runOf, writes, writtenOut } from "./rights.ts";
import { type Action, type Blueprint, isComputed, isFound, type Role } from "./types.ts";

/** What an expression at a place depends on. How is told in Scope.reads. */
interface Use { at: string; collection: string; field: string; how: "own" | "other" | "used"; asked: boolean }

/** What all expressions of a blueprint depend on: the fields, and the places where the time zone matters. */
export function usesOf(bp: Blueprint) {
  const fields: Use[] = [];
  const zoned = new Set<string>();
  const given = new Set<string>();
  const places = new Set<string>();
  const silent: string[] = [];
  expressions(bp, (at, why) => at.endsWith(".tell") && silent.push(`${at} reaches nobody: ${why}`), (at) => {
    places.add(at);
    const chosen = /^actions\.\w+\.(require|steps\[\d+\]\.(if|where)$)|^collections\.\w+\.(rules|noOverlap|lock)/.test(at);
    return { chosen, reads: (collection, field, how, asked) => fields.push({ at, collection, field, how, asked }), zoned: () => zoned.add(at), given: () => given.add(at) };
  });
  return { fields, zoned, given, places, silent };
}

export type Uses = ReturnType<typeof usesOf>;

/** What comes out to someone at one place of the blueprint: the stored fields they may not read, and the computed ones those come through. */
interface Reach { hidden: Set<string>; between: { place: string; fields: Set<string> }[] }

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
  /** What an expression depends on. Where a link leads tells of everything it was found by, so that counts as well. */
  const usedAt = (place: string, way: string[] = []): Use[] => way.includes(place) ? [] : (at.get(place) ?? []).flatMap((use) => {
    const linked = isFound(bp.collections[use.collection]!.fields[use.field]);
    return [use, ...(linked ? usedAt(`collections.${use.collection}.fields.${use.field}`, [...way, place]).map((u) => ({ ...u, asked: true })) : [])];
  });
  const found = new Map<string, Map<string, Reach>>();
  const comes = (to: string, place: string, people: readonly Role[]) => {
    if (!found.has(to)) found.set(to, new Map());
    // The first of two rules is not the same one once another stands before it.
    const name = place.replace(/\[\d+\]/g, "");
    const reach: Reach = found.get(to)!.get(name) ?? { hidden: new Set(), between: [] };
    for (const { collection, field, how, asked } of usedAt(place)) {
      const own = `${collection}.${field}`;
      if (isComputed(bp.collections[collection]!.fields[field]!)) {
        const inner = `collections.${collection}.fields.${field}`;
        reach.between.push({ place: inner, fields: new Set(usedAt(inner).map((u) => `${u.collection}.${u.field}`)) });
        continue;
      }
      if (isFound(bp.collections[collection]!.fields[field])) {
        const inner = `collections.${collection}.fields.${field}`;
        if (inner !== place) reach.between.push({ place: inner, fields: new Set(usedAt(inner).map((u) => `${u.collection}.${u.field}`)) });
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
    || usedAt(place).some((u) => writes(bp, role, u.collection, u.field) || filled.get(`${u.collection}.${u.field}`)?.some((a) => runOf(role, a)));
  for (const [name, role] of Object.entries(roles)) {
    const to = `role ${name}`;
    found.set(to, new Map());
    for (const [c, { fields }] of Object.entries(bp.collections))
      for (const f of Object.keys(fields)) if ((isComputed(fields[f]!) || isFound(fields[f])) && readable(role, c, f)) comes(to, `collections.${c}.fields.${f}`, [role]);
    for (const [a, action] of actions) {
      if (!runOf(role, a)) continue;
      for (const key of Object.keys(action.answer ?? {})) comes(to, `actions.${a}.answer.${key}`, [role]);
      const refuses = (place: string) => { if (action.answer || chooses(place, role)) comes(to, place, [role]); };
      action.require?.forEach((_, i) => refuses(`actions.${a}.require[${i}].check`));
      action.steps.forEach((_, i) => { for (const key of ["if", "where", "each.where"]) refuses(`actions.${a}.steps[${i}].${key}`); });
    }
    for (const [c, { rules, noOverlap, lock }] of Object.entries(bp.collections)) {
      rules?.forEach((_, i) => { if (chooses(`collections.${c}.rules[${i}].check`, role)) comes(to, `collections.${c}.rules[${i}].check`, [role]); });
      if (lock && chooses(`collections.${c}.lock.when`, role)) comes(to, `collections.${c}.lock.when`, [role]);
      if (asksFree(bp, role, c)) noOverlap?.forEach((_, i) => { for (const key of ["from", "to", "where", "max"]) comes(to, `collections.${c}.noOverlap[${i}].${key}`, [role]); });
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
 * a condition there. Other numbers in a condition are not: prices and points change every day. roles are those of before, with what is new and shown to them.
 */
export function newlyReached(before: Blueprint, was: Uses, after: Blueprint, roles: Record<string, Role>) {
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
    /** Something hidden comes out through this field. */
    place: (collection: string, field: string) => through.has(`collections.${collection}.fields.${field}`),
    /** This field is what comes out. */
    field: (collection: string, field: string) => fields.has(`${collection}.${field}`),
    under: (path: string) => [...through].some((place) => place.startsWith(`${path}.`)),
    any: fields.size > 0,
  };
}

/** Actions that ask a person, and the fields they write. If these could change freely, confirmations would be full of ways around. */
export function guarded(bp: Blueprint, uses: Uses) {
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
  // What a confirmation, a condition of a role or of what is erased by itself is computed from decides as much as the condition itself.
  const asks = new Set<string>();
  const shows = new Set<string>();
  const [asked, shown] = [/^(collections|actions)\.\w+\.(ask|approver)\b|^roles\..*\.ask$/, /^roles\..*\.where$|^collections\.\w+\.erase\.when$/];
  for (const { at, collection, field } of uses.fields)
    if (asked.test(at)) asks.add(`${collection}.${field}`);
    else if (shown.test(at)) shows.add(`${collection}.${field}`);
  // What day it is there decides whatever looks at the date, and what was stored by it.
  const dated = uses.zoned.size > 0 && [...uses.places].some((at) => asked.test(at) || shown.test(at));
  return { actions, written, asks, shows, dated, fields: new Set([...actions].flatMap((name) => written(bp.actions![name]!))) };
}

/** Whether renaming this field could free its name for one that no longer stops anyone. */
export function holdsBack(bp: Blueprint, path: string): boolean {
  const { asks, shows, fields } = guarded(bp, usesOf(bp));
  const [collection, name] = path.split(".") as [string, string];
  const seen = !!bp.collections[collection]?.ask || [...asks, ...fields].some((f) => f.startsWith(`${collection}.`));
  // Without a label, the page shows the name itself.
  return asks.has(path) || shows.has(path) || (seen && !bp.collections[collection]?.fields[name]?.label) || (fields.has(path) && !!bp.collections[collection]?.fields[name]?.locked);
}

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
    return roles.filter(([, role]) => part === "collections" || runOf(role, name!)).flatMap(([who, role]) => {
      const by = writes(bp, role, collection, field) ? "can write" : fills(`${collection}.${field}`).filter((a) => runOf(role, a)).map((a) => `can fill with ${a}`)[0];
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

/**
 * Writes out what true stands for in a blueprint somebody sends. A computed field or a link that rests on something the role does not read is left out:
 * it would tell of that. The notes say so. Where a role names it, it was meant.
 */
export function spelledOut(bp: Blueprint): { bp: Blueprint; notes: string[] } {
  const whole = writtenOut(bp);
  if (whole === bp) return { bp, notes: [] };
  const found = reaches(whole, usesOf(whole), whole.roles!);
  const rests = new Map<string, { role: string; collection: string; fields: string[]; on: Set<string> }>();
  const out = writtenOut(bp, (role, collection, field) => {
    const hidden = found.get(`role ${role}`)?.get(`collections.${collection}.fields.${field}`)?.hidden;
    if (!hidden) return false;
    const key = `${role} ${collection}`;
    const one = rests.get(key) ?? { role, collection, fields: [], on: new Set() };
    rests.set(key, one);
    one.fields.push(field);
    for (const f of hidden) one.on.add(f.replace(" in a condition", ""));
    return true;
  });
  return { bp: out, notes: [...rests.values()].map(({ role, collection, fields, on }) =>
    `${role} does not see ${fields.join(", ")} of ${collection}, because ${fields.length > 1 ? "they rest" : "it rests"} on ${[...on].join(", ")}, which this role may not read. To show ${fields.length > 1 ? "them" : "it"} all the same: show ${JSON.stringify(Object.fromEntries(fields.map((f) => [`${collection}.${f}`, [role]])))}`) };
}

/** Whether a condition of the blueprint goes by something that none of these roles may read, so that quoting it would tell what there is. */
export function restsOnHidden(uses: Uses, bp: Blueprint, roles: Role[], place: string): boolean {
  return uses.fields.some((u) => u.at === place && bp.collections[u.collection]?.fields[u.field] && !roles.some((role) => readable(role, u.collection, u.field)));
}

/**
 * What somebody may be told of a change that still waits for a person: not what is worked out from fields they may not read, or a try would show what the
 * confirmation is there for. Taken together over the actions that ran, because what one step writes the next one reads. Whether something is written at all is
 * told, as a refusal would tell it.
 */
export function beforehand(bp: Blueprint, uses: Uses, roles: Role[], ran: ReadonlySet<string>) {
  const at = Map.groupBy(uses.fields, (use) => use.at);
  /** Stored fields and handed in values that hold something hidden, as "collection.field" and "input of action". */
  const held = new Set<string>();
  const hides = (place: string) => (at.get(place) ?? []).some(({ collection, field, how }) => {
    if (held.has(`${collection}.${field}`)) return true;
    const def = bp.collections[collection]?.fields[field];
    // Of a computed one, what it is computed from was heard too. What only leads somewhere is no value.
    if (!def || isComputed(def) || how === "used") return false;
    const may = roles.map((role) => readable(role, collection, field));
    return !may.includes("all") && (how === "other" || roles.length > 1 || !may.includes("some"));
  });
  const flows: { to: string; hidden: () => boolean; /** Only new records get it from there. */ fresh?: boolean }[] = [];
  for (const [c, { fields }] of Object.entries(bp.collections))
    for (const [f, def] of Object.entries(fields)) {
      const place = `collections.${c}.fields.${f}`;
      if (isFound(def)) flows.push({ to: `${c}.${f}`, hidden: () => hides(place) });
      if (isExpression(def.default)) flows.push({ to: `${c}.${f}`, fresh: true, hidden: () => hides(`${place}.default`) });
    }
  const handed = (action: string) => `input of ${action}`;
  for (const [w, when] of Object.entries(bp.when ?? {}))
    for (const name of Object.keys(when.input ?? {})) flows.push({ to: handed(when.run), hidden: () => ran.has(when.run) && hides(`when.${w}.input.${name}`) });
  for (const name of ran) {
    const action = bp.actions?.[name];
    if (!action) continue;
    for (const f of Object.keys(action.input ?? {})) flows.push({ to: handed(name), hidden: () => hides(`actions.${name}.input.${f}.default`) });
    action.steps.forEach((step, i) => {
      const place = `actions.${name}.steps[${i}]`;
      const lines = typeof step.each === "string";
      for (const f of Object.keys(step.set ?? {}))
        flows.push({ to: `${step.create ?? step.update ?? action.on}.${f}`, hidden: () => hides(`${place}.set.${f}`) || (lines && hides(`${place}.each`)) || (held.has(handed(name)) && (lines || uses.given.has(`${place}.set.${f}`))) });
    });
  }
  for (let before = -1; before < held.size; ) {
    before = held.size;
    for (const { to, hidden } of flows) if (!held.has(to) && hidden()) held.add(to);
  }
  const later = new Set(flows.filter((f) => !f.fresh && f.hidden()).map((f) => f.to));
  return {
    field: (collection: string, field: string, fresh: boolean) => {
      const def = bp.collections[collection]?.fields[field];
      return !(def && isComputed(def) ? hides(`collections.${collection}.fields.${field}`) : (fresh ? held : later).has(`${collection}.${field}`));
    },
    answer: (action: string, key: string) => !hides(`actions.${action}.answer.${key}`) && !(held.has(handed(action)) && uses.given.has(`actions.${action}.answer.${key}`)),
  };
}
