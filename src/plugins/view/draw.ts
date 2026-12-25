import { fail } from "../../errors.ts";
import type { CardDesk } from "../../plugin.ts";
import type { Question } from "../../shortcuts.ts";
import { type Collection, type Data, type Field, isSystemField } from "../../types.ts";
import { VIEW } from "./assets.gen.ts";

/** What every AI reads in the description of show_view. The guide says the rest. */
export const HOW = [
  'One or more displays, from top to bottom: [{ "show": "numbers", "of": "orders", "where": "month(day) == month(today())", "measures": { "Sales": "sum(total)", "Orders": "count()" } }, { "show": "table", "of": "orders", "sort": "-day" }].',
  "show is one of:",
  "table (records in rows) and cards (one block each, image: a file field for a picture on top): fields, sort, limit.",
  "numbers (large figures): measures.",
  'bars and line (line for time): by is what to group by, such as "month(day)" or "customer", and measures.',
  "board (a column for each state): by is a select field, fields.",
  "calendar (a month): by is a date field, fields.",
  "of is the collection, where a condition, title a heading, unit what follows a number. Write titles and the names in measures in the language of the person. Labels, names of references and everything of a record on a tap come by themselves. More: guide with the topic view.",
].join(" ");

const KINDS = ["table", "cards", "numbers", "bars", "line", "board", "calendar"] as const;
type Show = (typeof KINDS)[number];
/** What each takes besides show, of, where and title. */
const TAKES: Record<Show, string[]> = {
  table: ["fields", "sort", "limit"], cards: ["fields", "sort", "limit", "image"], numbers: ["measures", "unit"],
  bars: ["by", "measures", "unit", "sort", "limit"], line: ["by", "measures", "unit", "limit"], board: ["by", "fields", "sort", "limit"], calendar: ["by", "fields"],
};
const EACH = ["show", "of", "where", "title"];
const SHOWS_MAX = 6;
const LINES_MAX = 3;
const NUMBERS_MAX = 8;
const LIMIT_MAX = 200;
/** How many come unless limit says so. */
const LIMIT = { table: 100, cards: 60, board: 200, bars: 12, line: 62, columns: 24 };

/** What the page needs to know of a field to show it. */
interface Shown {
  name: string;
  label: string | null;
  type: string;
  labels?: Record<string, string>;
  /** Of a list: what its lines hold. */
  fields?: Shown[];
}
const about = (name: string, field: Field | undefined): Shown => ({
  name, label: field?.label ?? (isSystemField(name) ? null : name), type: field?.type ?? (/At$/.test(name) ? "datetime" : /By$/.test(name) ? "member" : "text"),
  ...(field?.type === "select" && field.labels ? { labels: field.labels } : {}),
  ...(field?.type === "list" ? { fields: Object.entries(field.fields).map(([n, f]) => about(n, f)) } : {}),
});

/** A month or a day is a time: it goes by the calendar, and a gap in it is worth seeing. */
const isTime = (by: string, def: Collection) => /^(month|year|date)\(.*\)$/.test(by) || def.fields[by]?.type === "date";

/** Turns what an AI wrote into questions and a page. Everything it leaves out is chosen here, from the blueprint and what this reader may read. */
export function draw(desk: CardDesk<unknown>, view: unknown): { data: Record<string, Question>; html: string; wide: boolean } {
  if (!Array.isArray(view) || !view.length || view.length > SHOWS_MAX) return fail("invalid", `view is a list of 1 to ${SHOWS_MAX} displays`, HOW);
  const data: Record<string, Question> = {};
  const views = view.map((one, i) => display(desk, one, i, data));
  const spec = JSON.stringify({ zone: desk.zone, today: desk.today, views }).replace(/</g, "\\u003c");
  return { data, html: `<main></main><script type="application/json" id="view">${spec}</script><script>${VIEW}</script>`, wide: views.some((v) => ["table", "board", "calendar", "line"].includes(String(v.show))) || views.length > 1 };
}

function display(desk: CardDesk<unknown>, one: unknown, i: number, data: Record<string, Question>): Data {
  const at = `view ${i + 1}`;
  const bad = (message: string, hint?: string): never => fail("invalid", `${at}: ${message}`, hint);
  if (!one || typeof one !== "object" || Array.isArray(one)) return bad('is an object, such as { "show": "table", "of": "orders" }');
  const given = one as Data;
  const show = given.show as Show;
  if (!KINDS.includes(show)) return bad("show says how it looks", `You can use: ${KINDS.join(", ")}`);
  for (const key of Object.keys(given)) if (!EACH.includes(key) && !TAKES[show].includes(key)) return bad(`${show} takes no ${key}`, `It takes: ${[...EACH, ...TAKES[show]].join(", ")}`);
  for (const key of ["of", "where", "title", "by", "sort", "image"]) if (given[key] !== undefined && typeof given[key] !== "string") return bad(`${key} is a text`);
  const collection = String(given.of ?? "");
  const def = Object.hasOwn(desk.blueprint.collections, collection) ? desk.blueprint.collections[collection]! : undefined;
  const readable = desk.readable(collection);
  if (!def || !readable.size) return bad(`of: there is no collection "${collection}" you can read`, `You can use: ${Object.keys(desk.blueprint.collections).filter((c) => desk.readable(c).size).join(", ") || "none"}`);
  const limit = (usual: number) => {
    const n = given.limit ?? usual;
    return Number.isInteger(n) && (n as number) >= 1 && (n as number) <= LIMIT_MAX ? (n as number) : bad(`limit is 1 to ${LIMIT_MAX}`);
  };
  const field = (name: string, key: string): Shown => {
    if (!readable.has(name) || (!Object.hasOwn(def.fields, name) && !isSystemField(name))) return bad(`${key}: there is no field "${name}" in ${collection}`, `You can use: ${Object.keys(def.fields).filter((f) => readable.has(f)).join(", ")}`);
    return about(name, def.fields[name]);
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
    return { key, one: `one${i + 1}`, all };
  };
  /** The fields to show: those that are named, or else what names the record and a few that are short. */
  const chosen = (few: number, without: string[] = []): Shown[] => {
    if (given.fields !== undefined) {
      if (!Array.isArray(given.fields) || !given.fields.length || !given.fields.every((f) => typeof f === "string")) return bad("fields is a list of names");
      return given.fields.map((f) => field(f as string, "fields"));
    }
    const short = Object.entries(def.fields).filter(([n, f]) => readable.has(n) && !without.includes(n) && !["markdown", "json", "list", "file"].includes(f.type));
    const title = short.find(([n]) => n === def.title) ?? short.find(([, f]) => f.type === "text") ?? short[0];
    const found = [...(title ? [title] : []), ...short.filter((s) => s !== title)].slice(0, few).map(([n, f]) => about(n, f));
    return found.length ? found : [field("id", "fields")];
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

  if (show === "table" || show === "cards") {
    const image = given.image === undefined ? null : field(given.image as string, "image");
    if (image && image.type !== "file") return bad(`image: ${image.name} is no file`);
    const fields = chosen(show === "table" ? 6 : 4);
    const asked = records([...fields, ...(image ? [image] : [])], { ...(given.sort === undefined ? {} : { sort: given.sort as string }), limit: limit(LIMIT[show]), search: "q", input: { q: { type: "text" } } });
    return { ...said, ...asked, fields, ...beyond(fields, asked.key), ...(image ? { image: image.name } : {}) };
  }
  if (show === "board") {
    const by = given.by === undefined ? Object.keys(def.fields).find((f) => readable.has(f) && def.fields[f]!.type === "select") : (given.by as string);
    const own = by === undefined ? bad("by is the select field whose values are the columns") : field(by, "by");
    const select = def.fields[own.name];
    if (select?.type !== "select" || select.multiple) return bad(`by: ${own.name} is no field where one of several values is chosen`);
    const fields = chosen(3, [own.name]);
    return { ...said, ...records([...fields, own], { ...(given.sort === undefined ? {} : { sort: given.sort as string }), limit: limit(LIMIT.board) }), fields, by: own.name, columns: select.options.map((o) => ({ value: o, label: select.labels?.[o] ?? o })) };
  }
  if (show === "calendar") {
    const by = given.by === undefined ? Object.keys(def.fields).find((f) => readable.has(f) && ["date", "datetime"].includes(def.fields[f]!.type)) : (given.by as string);
    const day = by === undefined ? bad("by is the date field") : field(by, "by");
    if (day.type !== "date" && day.type !== "datetime") return bad(`by: ${day.name} is no date`);
    const fields = chosen(2, [day.name]);
    const [year, month] = desk.today.split("-").map(Number) as [number, number];
    const first = (add: number) => new Date(Date.UTC(year, month - 1 + add, 1)).toISOString().slice(0, 10);
    return { ...said, ...records([...fields, day], {
      where: `${given.where === undefined ? "" : `(${String(given.where)}) and `}${day.name} >= input.from and ${day.name} < input.to`,
      sort: day.name, limit: LIMIT_MAX, input: { from: { type: "date", default: first(0) }, to: { type: "date", default: first(1) } },
    }), fields, by: day.name, timed: day.type === "datetime" };
  }

  const measures = (given.measures ?? { count: "count()" }) as Record<string, string>;
  const wanted = measures && typeof measures === "object" && !Array.isArray(measures) ? Object.keys(measures) : [];
  const most = show === "numbers" ? NUMBERS_MAX : show === "line" ? LINES_MAX : 1;
  if (!wanted.length || !Object.values(measures).every((m) => typeof m === "string")) return bad('measures is written like { "Sales": "sum(total)" }');
  if (wanted.length > most) return bad(`${show} takes ${most === 1 ? "one measure" : `at most ${most} measures`}`, "Add another display for the others.");
  const { unit } = given;
  if (unit !== undefined && typeof unit !== "string" && !(unit && typeof unit === "object" && !Array.isArray(unit) && Object.entries(unit).every(([k, v]) => wanted.includes(k) && typeof v === "string"))) return bad('unit is a text, or one for each measure, such as { "Sales": "USD" }');
  const key = `${show}${i + 1}`;
  // What only counts or adds has nothing where there is no record. An average or a largest one is not known there.
  const shown = wanted.map((name) => ({ name, label: name === "count" && given.measures === undefined ? null : name, unit: (typeof unit === "string" ? unit : (unit as Record<string, string> | undefined)?.[name]) ?? "", sums: /^\s*(count|sum)\(/.test(measures[name]!) }));
  if (show === "numbers") {
    data[key] = { ...base, measures };
    return { ...said, key, measures: shown };
  }
  const by = String(given.by ?? "").trim();
  if (!by) return bad(`${show} needs by: what to group by`, 'Such as "month(day)", "customer" or "state".');
  if (wanted.includes(by)) return bad("by and a measure have the same name");
  // Only its own fields are looked up here. Anything longer is an expression, which the question itself checks.
  const group = /^\w+$/.test(by) ? field(by, "by") : { name: by, label: null, type: /^weekday\(/.test(by) ? "weekday" : "text" };
  const time = isTime(by, def);
  if (show === "line" && !time) return bad(`by: a line is for what changes with time, such as "month(day)"`, "For anything else use bars.");
  data[key] = {
    ...base, group: by, measures, ...names([group]),
    // Of a time the latest count, of anything else the largest.
    sort: (given.sort as string | undefined) ?? (time ? `-${by}` : group.type === "weekday" ? by : `-${wanted[0]}`),
    limit: limit(show === "line" ? LIMIT.line : time ? LIMIT.columns : LIMIT.bars),
  };
  return { ...said, key, by: group, time, ...(given.sort === undefined && time ? { turn: true } : {}), measures: shown };
}
