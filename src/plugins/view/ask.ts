import { fail } from "../../errors.ts";
import { isCondition, timeOf } from "../../expr.ts";
import type { CardDesk } from "../../plugin.ts";
import type { Question } from "../../shortcuts.ts";
import { type Data, type Field, isSystemField } from "../../types.ts";
import { EACH, KINDS, type Show, usage } from "./kinds.ts";

const TEXTS = ["of", "where", "title", "by", "sort", "image", "image2", "split", "across", "from", "to", "until", "lane", "color", "span", "after", "x", "y", "route", "size", "parent", "row", "column", "open", "high", "close", "icon", "code", "sum"];
const WITH_MAX = 4;
export const LIMIT_MAX = 200;

/** What the page needs to know of a field to show it. */
export interface Shown {
  name: string;
  label: string | null;
  type: string;
  labels?: Record<string, string>;
  /** Of a select: its values in their order, which decides their colors. */
  options?: string[];
  /** Of a list: what its lines hold. */
  fields?: Shown[];
}
export const about = (name: string, field: Field | undefined): Shown => ({
  name, label: field?.label ?? (isSystemField(name) ? null : name), type: field?.type ?? (/At$/.test(name) ? "datetime" : /By$/.test(name) ? "member" : "text"),
  ...(field?.type === "select" ? { options: field.options, ...(field.labels ? { labels: field.labels } : {}) } : {}),
  ...(field?.type === "list" ? { fields: Object.entries(field.fields).map(([n, f]) => about(n, f)) } : {}),
});

/** A month or a day is a time: it goes by the calendar, and a gap in it is worth seeing. A month is often kept as text, and then its pattern tells. */
function isTime(by: string, desk: CardDesk<unknown>, collection: string): boolean {
  const field = desk.blueprint.collections[collection]!.fields[by];
  if (field?.type === "text") return !!field.pattern && ["2026-12", "2026-12-01"].some((v) => fits(field.pattern!, v)) && !fits(field.pattern, "x");
  return /^(month|year|date)\(.*\)$/.test(field?.type === "formula" ? field.expr.trim() : by) || timeOf(by, desk.blueprint, collection) === "date";
}
const fits = (pattern: string, value: string) => new RegExp(`^(?:${pattern})$`, "u").test(value);

/** What one display says, looked up in the blueprint: what the makers in draw.ts are made of. */
export type Ask = ReturnType<typeof asking>;
export function asking(desk: CardDesk<unknown>, one: unknown, i: number, data: Record<string, Question>) {
  const at = `view ${i + 1}`;
  if (!one || typeof one !== "object" || Array.isArray(one)) return fail("invalid", `${at}: is an object, such as { "show": "table", "of": "orders" }`);
  const given = one as Data;
  const show = given.show as Show;
  if (typeof show !== "string" || !Object.hasOwn(KINDS, show)) return fail("invalid", `${at}: show says how it looks`, `You can use: ${Object.keys(KINDS).join(", ")}`);
  const bad = (message: string, hint?: string): never => fail("invalid", `${at}: ${message}`, hint ?? usage(show));
  const { takes } = KINDS[show];
  for (const key of Object.keys(given)) if (!EACH.includes(key) && !takes.includes(key)) return bad(`${show} takes no ${key}`);
  for (const key of TEXTS) if (given[key] !== undefined && typeof given[key] !== "string") return bad(`${key} is a text`);
  const collection = String(given.of ?? "");
  const def = Object.hasOwn(desk.blueprint.collections, collection) ? desk.blueprint.collections[collection]! : undefined;
  const readable = desk.readable(collection);
  if (!def || !readable.size) return bad(`of: there is no collection "${collection}" you can read`, `You can use: ${Object.keys(desk.blueprint.collections).filter((c) => desk.readable(c).size).join(", ") || "none"}`);
  const limit = (usual: number) => {
    const n = given.limit ?? usual;
    return Number.isInteger(n) && (n as number) >= 1 && (n as number) <= LIMIT_MAX ? (n as number) : bad(`limit is 1 to ${LIMIT_MAX}`);
  };
  const field = (name: string, key: string, of = collection): Shown => {
    const { fields } = desk.blueprint.collections[of]!;
    const may = desk.readable(of);
    if (!may.has(name) || (!Object.hasOwn(fields, name) && !isSystemField(name))) return bad(`${key}: there is no field "${name}" in ${of}`, `You can use: ${Object.keys(fields).filter((f) => may.has(f)).join(", ")}`);
    return about(name, fields[name]);
  };
  /** A field with a day or a moment in it, one that is computed too. */
  const timed = (key: string): { name: string; datetime: boolean } => {
    const name = (given[key] as string | undefined) ?? (key === "by" ? Object.keys(def.fields).find((f) => readable.has(f) && ["date", "datetime"].includes(def.fields[f]!.type)) : undefined);
    if (name === undefined) return bad(`${show} needs ${key}: a date or time field`);
    field(name, key);
    const kind = timeOf(name, desk.blueprint, collection);
    return kind ? { name, datetime: kind === "datetime" } : bad(`${key}: ${name} is no date`);
  };
  const base = { collection, ...(given.where === undefined ? {} : { where: given.where as string }) };
  const said = { show, title: given.title ?? null };
  const names = (fields: Shown[]) => { const own = fields.filter((f) => f.type === "ref" || f.type === "member").map((f) => f.name); return own.length ? { names: own } : {}; };
  /** What is asked for a question on records, and once somebody taps one of them, on all of it. */
  const records = (fields: Shown[], more: Partial<Question>) => {
    const key = `${show}${i + 1}`;
    data[key] = { ...base, fields: [...new Set(fields.map((f) => f.name))], ...names(fields), ...more };
    const all = Object.keys(def.fields).filter((f) => readable.has(f) && def.fields[f]!.type !== "json").map((f) => about(f, def.fields[f]));
    data[`one${i + 1}`] = { collection, where: "id == input.id", sort: "id", limit: 1, later: true, html: true, input: { id: { type: "text" } }, fields: all.map((f) => f.name), ...names(all) };
    const own = belongs();
    return { key, one: `one${i + 1}`, all, ...(own.length ? { with: own } : {}) };
  };
  /** Where every one counts, and not only the first ones: the page goes on asking from the last id it has. */
  const everyone = (fields: Shown[]) => {
    const asked = records(fields, { sort: "id", limit: LIMIT_MAX });
    data[`rest${i + 1}`] = { ...data[asked.key]!, where: `${given.where === undefined ? "" : `(${String(given.where)}) and `}id > input.after`, input: { after: { type: "text" } }, later: true };
    return { ...asked, rest: `rest${i + 1}` };
  };
  /** The fields to show: those that are named, or else what names the record and a few that are short. */
  const chosen = (few: number, without: string[] = [], asked = given.fields, of = collection): Shown[] => {
    if (asked !== undefined) {
      if (!Array.isArray(asked) || !asked.length || !asked.every((f) => typeof f === "string")) return bad("fields is a list of names");
      return asked.map((f) => field(f as string, "fields", of));
    }
    const { fields, title: named } = desk.blueprint.collections[of]!;
    const may = desk.readable(of);
    const short = Object.entries(fields).filter(([n, f]) => may.has(n) && !without.includes(n) && !["markdown", "json", "list", "file"].includes(f.type));
    // Without a title, the first word or name in it: for a stay that is the guest rather than the note at the end.
    const title = short.find(([n]) => n === named) ?? short.find(([, f]) => f.type === "text" || (f.type === "ref" && !f.multiple)) ?? short[0];
    const found = [...(title ? [title] : []), ...short.filter((s) => s !== title)].slice(0, few).map(([n, f]) => about(n, f));
    return found.length ? found : [about("id", undefined)];
  };
  /** The records of other collections that point to one: the lines of an invoice, the visits of a patient. Read once somebody opens it. */
  const belongs = (): Data[] => {
    const asked = given.with ?? [];
    if (!Array.isArray(asked) || asked.length > WITH_MAX) return bad(`with is a list of at most ${WITH_MAX} collections`);
    return asked.map((entry, n) => {
      const { of, by, fields, sort, on, ...rest } = (typeof entry === "string" ? { of: entry } : (entry ?? {})) as Data;
      if (Object.keys(rest).length || typeof of !== "string" || (on !== undefined && show !== "history") || [by, sort, on].some((v) => v !== undefined && typeof v !== "string")) return bad('with takes names of collections, or { "of": "payments", "by": "invoice", "fields": ["day", "amount"], "sort": "-day" }', show === "history" ? "on is the date or time field that says when it happened." : undefined);
      const may = desk.readable(of);
      const theirs = may.size ? desk.blueprint.collections[of]!.fields : {};
      const refs = Object.keys(theirs).filter((f) => may.has(f) && theirs[f]!.type === "ref" && (theirs[f] as { to: string }).to === collection);
      const ref = by === undefined ? refs[0] : refs.find((f) => f === by);
      if (!ref) return bad(`with: ${by === undefined ? `no field of "${of}" that you can read` : `${String(by)} is no field of "${of}" that`} refers to ${collection}`);
      const when = show === "history" ? ((on as string | undefined) ?? Object.keys(theirs).find((f) => may.has(f) && timeOf(f, desk.blueprint, of)) ?? (may.has("createdAt") ? "createdAt" : undefined)) : null;
      if (when === undefined || (when && (!field(when, "with", of) || !timeOf(when, desk.blueprint, of)))) return bad(`with: ${when ?? `nothing in "${of}" that you can read`} says no day`, "on names the date or time field.");
      const shown = chosen(when ? 4 : 5, [ref, ...(when ? [when] : [])], fields, of);
      const key = `with${i + 1}x${n + 1}`;
      const own = theirs[ref] as { multiple?: boolean };
      data[key] = { collection: of, where: own.multiple ? `has(${ref}, input.id)` : `${ref} == input.id`, ...(sort === undefined ? (when ? { sort: `-${when}` } : {}) : { sort: sort as string }), limit: 100, later: true, input: { id: { type: "text" } }, fields: [...new Set([...shown.map((f) => f.name), ...(when ? [when] : [])])], ...names(shown) };
      return { key, label: desk.blueprint.collections[of]!.label ?? of, fields: shown, ...(when ? { on: when } : {}) };
    });
  };

  /**
   * The search of the workspace looks through what is written in a record. People also type what they see there: the name of a customer, the label of a state.
   * So those are asked for too, in a question of their own, since the first one has an index and this one goes from record to record.
   */
  const beyond = (fields: Shown[], key: string): Data => {
    const found: string[] = [];
    const input: Record<string, Field> = { q: { type: "text" } };
    const labelled: Record<string, string> = {};
    for (const { name } of fields) {
      const own = def.fields[name];
      if (own?.type === "select" && own.labels) {
        const one = `s${found.length}`;
        input[one] = { type: "text" };
        labelled[name] = one;
        found.push(own.multiple ? `(not empty(input.${one}) and has(${name}, input.${one}))` : `(not empty(input.${one}) and ${name} == input.${one})`);
      }
      if (own?.type !== "ref" || own.multiple) continue;
      const to = desk.blueprint.collections[own.to]!;
      const texts = Object.entries(to.fields).filter(([n, f]) => f.type === "text" && desk.readable(own.to).has(n)).map(([n]) => n);
      const title = texts.find((n) => n === to.title) ?? texts[0];
      if (title) found.push(`contains(lower(${name}.${title}), lower(input.q))`);
    }
    if (!found.length) return {};
    const { search: _, input: __, where, ...same } = data[key]!;
    data[`find${i + 1}`] = { ...same, where: `${where === undefined ? "" : `(${where}) and `}(${found.join(" or ")})`, input, later: true };
    return { find: `find${i + 1}`, labelled };
  };

  /** A field that says how something stands: one of several values, or yes and no. */
  const states = (key: string, name = given[key] as string): Shown => {
    const one = field(name, key);
    const own = def.fields[one.name];
    if (own?.type === "select" && !own.multiple) return one;
    return own && isCondition(one.name, desk.blueprint, collection) ? { ...one, type: "boolean" } : bad(`${key}: ${one.name} is no field where one of several values is chosen, nor yes or no`);
  };
  /** How much of what is reached. */
  const goals = () => {
    const number = (name: unknown, key: string) => (typeof name === "string" && ["number", "formula", "rollup"].includes(field(name, key).type) ? name : bad(`${show} needs ${key}: a number field${key === "goal" ? " or a number" : ""}`));
    const value = number(given.value, "value");
    const goal = typeof given.goal === "number" ? given.goal : number(given.goal, "goal");
    return { value, goal, both: [value, ...(typeof goal === "string" ? [goal] : [])].map((n) => about(n, def.fields[n])) };
  };

  const number = (key: string): Shown => {
    const one = given[key] === undefined ? bad(`${show} needs ${key}: a number field`) : field(given[key] as string, key);
    return ["number", "formula", "rollup"].includes(one.type) ? one : bad(`${key}: ${one.name} is no number`);
  };
  /** What is counted or added up, under the names a person reads. */
  const amounts = (most: number, together = false) => {
    const measures = (given.measures ?? { count: "count()" }) as Record<string, string>;
    const wanted = measures && typeof measures === "object" && !Array.isArray(measures) ? Object.keys(measures) : [];
    if (!wanted.length || !Object.values(measures).every((m) => typeof m === "string")) return bad('measures is written like { "Sales": "sum(total)" }');
    if (wanted.length > most) return bad(`${show} takes ${most === 1 ? "one measure" : `at most ${most} measures`}`, "Add another display for the others.");
    const { unit } = given;
    if (unit !== undefined && typeof unit !== "string" && !(unit && typeof unit === "object" && !Array.isArray(unit) && Object.entries(unit).every(([k, v]) => wanted.includes(k) && typeof v === "string"))) return bad('unit is a text, or one for each measure, such as { "Sales": "USD" }');
    // What only counts or adds has nothing where there is no record. An average or a largest one is not known there.
    const shown = wanted.map((name) => ({ name, label: name === "count" && given.measures === undefined ? null : name, unit: (typeof unit === "string" ? unit : (unit as Record<string, string> | undefined)?.[name]) ?? "", sums: /^\s*(count|sum)\(/.test(measures[name]!) }));
    if (together && !shown[0]!.sums) return bad(`${show} puts figures together, so it takes sum or count`);
    return { measures, wanted, shown };
  };
  /** What to group by. Only its own fields are looked up here. Anything longer is an expression, which the question itself checks. */
  const group = (key: string): { by: Shown & { options?: string[] }; time: boolean } => {
    let by = String(given[key] ?? "").trim();
    if (!by) return bad(`${show} needs ${key}: what to group by`, 'Such as "month(day)", "customer" or "state".');
    if (Object.hasOwn((given.measures ?? {}) as Data, by)) return bad(`${key} and a measure have the same name`);
    if (/^\w+$/.test(by)) return { by: { ...field(by, key) }, time: isTime(by, desk, collection) };
    // One of a record that this one refers to, such as product.group: it has a label and names there.
    const steps = by.split(".");
    let own: Field | undefined;
    if (steps.every((s) => /^\w+$/.test(s))) {
      let of = collection;
      own = steps.reduce<Field | undefined>((_, step) => { const may = desk.readable(of).has(step); const found = may ? desk.blueprint.collections[of]!.fields[step] : undefined; if (found?.type === "ref") of = found.to; return found; }, undefined);
      if (own?.type === "ref") { by += `.${chosen(1, [], undefined, own.to)[0]!.name}`; own = { ...own, type: "text" } as unknown as Field; }
    }
    return { by: { ...about(by, own), label: own?.label ?? null, ...(own ? {} : { type: /^weekday\(/.test(by) ? "weekday" : "text" }) }, time: isTime(by, desk, collection) };
  };
  return { desk, given, show, said, base, data, i, collection, def, readable, key: `${show}${i + 1}`, bad, limit, field, timed, names, records, everyone, chosen, beyond, states, goals, number, amounts, group };
}
