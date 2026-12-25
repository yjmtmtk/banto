import { fail } from "../../errors.ts";
import { timeOf } from "../../expr.ts";
import type { CardDesk } from "../../plugin.ts";
import type { Question } from "../../shortcuts.ts";
import { type Data, type Field, isSystemField } from "../../types.ts";
import { VIEW } from "./assets.gen.ts";

/** What every AI reads in the description of show_view. The guide says the rest. */
export const HOW = [
  'One or more displays, from top to bottom: [{ "show": "numbers", "of": "orders", "where": "month(day) == month(today())", "measures": { "Sales": "sum(total)", "Orders": "count()" } }, { "show": "table", "of": "orders", "sort": "-day" }].',
  "show is one of:",
  "table (records in rows) and cards (one block each, image: a file field for a picture on top): fields, sort, limit.",
  'record (one record in full, where says which) with the records that belong to it: with, such as ["lines", "payments"].',
  "feed (newest first, with long text and pictures): by is a date field, fields.",
  'numbers (large figures): measures, and than to compare: { "Last month": "month(day) == month(add(today(), -1, \'months\'))" }, a name and the condition that stands in for where.',
  'bars and line (line for time): by is what to group by, such as "month(day)" or "customer", measures, and split for a second thing to group by, such as "shop".',
  "matrix (figures by two things): by for the rows, across for the columns, measures.",
  "progress (how much of a goal): value is a number field, goal a number field or a number.",
  "board (a column for each state): by is a select field, fields.",
  "calendar (a month): by is a date field, to or until for what takes several days, fields.",
  "week (seven days by the hour): from and to are time fields.",
  "gantt (bars over time): from and to (the last day) or until (free again from then on), lane for whom or what the bars belong to, such as a room, a person or a machine; span is day, week, month, quarter or year; value and goal fill the bars as progress does, after is the reference to what has to be done before.",
  "color, in calendar, week and gantt, is a select field.",
  "of is the collection, where a condition, title a heading, unit what follows a number. Write titles and the names in measures in the language of the person. Labels, names of references and everything of a record on a tap come by themselves. More: guide with the topic view.",
].join(" ");

const KINDS = ["table", "cards", "record", "feed", "numbers", "bars", "line", "matrix", "progress", "board", "calendar", "week", "gantt"] as const;
type Show = (typeof KINDS)[number];
/** What each takes besides show, of, where and title. */
const TAKES: Record<Show, string[]> = {
  table: ["fields", "sort", "limit", "with"], cards: ["fields", "sort", "limit", "image", "with"], record: ["sort", "limit", "with"], feed: ["by", "fields", "limit", "with"],
  numbers: ["measures", "unit", "than"], bars: ["by", "split", "measures", "unit", "sort", "limit"], line: ["by", "split", "measures", "unit", "limit"], matrix: ["by", "across", "measures", "unit", "limit"],
  progress: ["value", "goal", "unit", "fields", "sort", "limit", "with"], board: ["by", "fields", "sort", "limit", "with"], calendar: ["by", "to", "until", "color", "fields", "with"],
  week: ["from", "to", "color", "fields", "with"], gantt: ["from", "to", "until", "lane", "span", "color", "value", "goal", "after", "fields", "with"],
};
const EACH = ["show", "of", "where", "title"];
const TEXTS = ["of", "where", "title", "by", "sort", "image", "split", "across", "value", "from", "to", "until", "lane", "color", "span", "after"];
const SHOWS_MAX = 6;
const LINES_MAX = 3;
const NUMBERS_MAX = 8;
const WITH_MAX = 4;
const LIMIT_MAX = 200;
/** How many come unless limit says so. */
const LIMIT = { table: 100, cards: 60, record: 1, feed: 50, progress: 60, board: 200, bars: 12, line: 62, columns: 24, moments: 200, matrix: 50 };
const RECORDS_MAX = 20;
/** Groups of two things at once: as many as a question gives. The page cuts them. */
const CELLS_MAX = 999;
/** With more lanes than this, only those that have something in them are shown. */
const LANES_MAX = 50;

/** What the page needs to know of a field to show it. */
interface Shown {
  name: string;
  label: string | null;
  type: string;
  labels?: Record<string, string>;
  /** Of a select: its values in their order, which decides their colors. */
  options?: string[];
  /** Of a list: what its lines hold. */
  fields?: Shown[];
}
const about = (name: string, field: Field | undefined): Shown => ({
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

/** The days that are on the screen at first, from the first to the one after the last, for each span a person can choose. The page goes on from them. */
function spans(today: string): Record<string, [string, string]> {
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  const day = (month: number, date: number) => new Date(Date.UTC(y, m - 1 + month, date)).toISOString().slice(0, 10);
  const sunday = d - new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return { day: [today, day(0, d + 1)], week: [day(0, sunday), day(0, sunday + 7)], month: [day(0, sunday), day(0, sunday + 35)], quarter: [day(0, 1), day(3, 1)], year: [day(0, 1), day(12, 1)], calendar: [day(0, 1), day(1, 1)] };
}

/** Turns what an AI wrote into questions and a page. Everything it leaves out is chosen here, from the blueprint and what this reader may read. */
export function draw(desk: CardDesk<unknown>, view: unknown): { data: Record<string, Question>; html: string; wide: boolean } {
  if (!Array.isArray(view) || !view.length || view.length > SHOWS_MAX) return fail("invalid", `view is a list of 1 to ${SHOWS_MAX} displays`, HOW);
  const data: Record<string, Question> = {};
  const views = view.map((one, i) => display(desk, one, i, data));
  const spec = JSON.stringify({ zone: desk.zone, today: desk.today, views }).replace(/</g, "\\u003c");
  return { data, html: `<main></main><script type="application/json" id="view">${spec}</script><script>${VIEW}</script>`, wide: views.some((v) => !["cards", "numbers", "bars", "progress"].includes(String(v.show))) || views.length > 1 };
}

function display(desk: CardDesk<unknown>, one: unknown, i: number, data: Record<string, Question>): Data {
  const at = `view ${i + 1}`;
  const bad = (message: string, hint?: string): never => fail("invalid", `${at}: ${message}`, hint);
  if (!one || typeof one !== "object" || Array.isArray(one)) return bad('is an object, such as { "show": "table", "of": "orders" }');
  const given = one as Data;
  const show = given.show as Show;
  if (!KINDS.includes(show)) return bad("show says how it looks", `You can use: ${KINDS.join(", ")}`);
  for (const key of Object.keys(given)) if (!EACH.includes(key) && !TAKES[show].includes(key)) return bad(`${show} takes no ${key}`, `It takes: ${[...EACH, ...TAKES[show]].join(", ")}`);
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
      const { of, by, fields, sort, ...rest } = (typeof entry === "string" ? { of: entry } : (entry ?? {})) as Data;
      if (Object.keys(rest).length || typeof of !== "string" || [by, sort].some((v) => v !== undefined && typeof v !== "string")) return bad('with takes names of collections, or { "of": "payments", "by": "invoice", "fields": ["day", "amount"], "sort": "-day" }');
      const may = desk.readable(of);
      const theirs = may.size ? desk.blueprint.collections[of]!.fields : {};
      const refs = Object.keys(theirs).filter((f) => may.has(f) && theirs[f]!.type === "ref" && (theirs[f] as { to: string }).to === collection);
      const ref = by === undefined ? refs[0] : refs.find((f) => f === by);
      if (!ref) return bad(`with: ${by === undefined ? `no field of "${of}" that you can read` : `${String(by)} is no field of "${of}" that`} refers to ${collection}`);
      const shown = chosen(5, [ref], fields, of);
      const key = `with${i + 1}x${n + 1}`;
      const own = theirs[ref] as { multiple?: boolean };
      data[key] = { collection: of, where: own.multiple ? `has(${ref}, input.id)` : `${ref} == input.id`, ...(sort === undefined ? {} : { sort: sort as string }), limit: 100, later: true, input: { id: { type: "text" } }, fields: shown.map((f) => f.name), ...names(shown) };
      return { key, label: desk.blueprint.collections[of]!.label ?? of, fields: shown };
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

  /** How much of what is reached. */
  const goals = () => {
    const number = (name: unknown, key: string) => (typeof name === "string" && ["number", "formula", "rollup"].includes(field(name, key).type) ? name : bad(`${show} needs ${key}: a number field${key === "goal" ? " or a number" : ""}`));
    const value = number(given.value, "value");
    const goal = typeof given.goal === "number" ? given.goal : number(given.goal, "goal");
    return { value, goal, both: [value, ...(typeof goal === "string" ? [goal] : [])].map((n) => about(n, def.fields[n])) };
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
  if (show === "record") {
    if (given.limit !== undefined && !((given.limit as number) <= RECORDS_MAX)) return bad(`limit is 1 to ${RECORDS_MAX}`);
    const fields = chosen(1);
    return { ...said, ...records(fields, { ...(given.sort === undefined ? {} : { sort: given.sort as string }), limit: limit(LIMIT.record) }), fields };
  }
  if (show === "feed") {
    const by = given.by === undefined && !Object.keys(def.fields).some((f) => readable.has(f) && ["date", "datetime"].includes(def.fields[f]!.type)) && readable.has("createdAt") ? { name: "createdAt", datetime: true } : timed("by");
    const long = Object.entries(def.fields).filter(([n, f]) => readable.has(n) && ["markdown", "file"].includes(f.type)).map(([n, f]) => about(n, f));
    const fields = given.fields === undefined ? [...chosen(3, [by.name]), ...long] : chosen(0);
    const asked = records([...fields, about(by.name, def.fields[by.name])], { sort: `-${by.name}`, limit: limit(LIMIT.feed), html: true, search: "q", input: { q: { type: "text" } } });
    return { ...said, ...asked, fields, by: by.name, timed: by.datetime, ...beyond(fields, asked.key) };
  }
  if (show === "progress") {
    const { value, goal, both } = goals();
    const fields = chosen(1, [value]);
    const asked = records([...fields, ...both], { ...(given.sort === undefined ? {} : { sort: given.sort as string }), limit: limit(LIMIT.progress), search: "q", input: { q: { type: "text" } } });
    if (given.unit !== undefined && typeof given.unit !== "string") return bad("unit is a text");
    return { ...said, ...asked, fields, value, goal, unit: given.unit ?? "", ...beyond(fields, asked.key) };
  }
  if (show === "calendar" || show === "week" || show === "gantt") {
    const from = timed(show === "calendar" ? "by" : "from");
    if (given.to !== undefined && given.until !== undefined) return bad("take either to, the last day, or until, when it is free again");
    const end = given.to !== undefined ? "to" : given.until !== undefined ? "until" : null;
    const to = end && timed(end);
    if (show === "gantt" && !to) return bad("gantt needs to, the last day or the end, or until, when it is free again", "What has only one day goes on a calendar.");
    if (show === "week" && !from.datetime) return bad(`from: ${from.name} has no time of day`, "Days without a time go on a calendar.");
    if (to && show === "week" && !to.datetime) return bad(`to: ${to.name} has no time of day`);
    const time = [from, ...(to ? [to] : [])].map((f) => about(f.name, def.fields[f.name]));
    const fields = chosen(2, [...time.map((f) => f.name), ...(typeof given.lane === "string" ? [given.lane] : [])]);
    const all = spans(desk.today);
    const own = show === "calendar" ? ["calendar"] : show === "week" ? ["week"] : [...(from.datetime ? ["day"] : []), "week", "month", "quarter", "year"];
    const span = (given.span as string | undefined) ?? (show !== "gantt" ? show : from.datetime ? "day" : "month");
    if (!own.includes(span)) return bad(`span is ${own.join(", ")}`);
    const pick = (key: "lane" | "color") => {
      if (given[key] === undefined) return null;
      const one = field(given[key] as string, key);
      const its = def.fields[one.name];
      if (key === "color" ? its?.type !== "select" || its.multiple : ["markdown", "json", "list", "file", "date", "datetime"].includes(one.type)) return bad(`${key}: ${one.name} is no ${key === "color" ? "field where one of several values is chosen" : "field that says whom or what it belongs to"}`);
      return one;
    };
    const [lane, color] = [pick("lane"), pick("color")];
    const done = given.value === undefined && given.goal === undefined ? null : goals();
    const after = given.after === undefined ? null : field(given.after as string, "after");
    const before = after && def.fields[after.name];
    if (before && (before.type !== "ref" || before.to !== collection)) return bad(`after: ${after.name} does not refer to ${collection}`, "It leads from a task to the ones that have to be done before.");
    // A room without a booking is worth seeing too, so the lanes are asked for themselves.
    const at = lane && def.fields[lane.name];
    if (at?.type === "ref" && desk.readable(at.to).size) {
      const title = chosen(1, [], undefined, at.to)[0]!.name;
      data[`lanes${i + 1}`] = { collection: at.to, limit: LANES_MAX, fields: [title], ...(desk.blueprint.collections[at.to]!.sort ? {} : { sort: title }) };
    }
    // One that goes on at the first moment on the screen belongs to it. One without an end goes on.
    const during = to ? ` and (empty(${to.name}) or ${to.name} ${end === "until" || to.datetime ? ">" : ">="} input.from)` : ` and ${from.name} >= input.from`;
    return { ...said, ...records([...fields, ...time, ...(lane ? [lane] : []), ...(color ? [color] : []), ...(done?.both ?? []), ...(after ? [after] : [])], {
      where: `${given.where === undefined ? "" : `(${String(given.where)}) and `}${from.name} < input.to${during}`,
      // From the last one back: what is looked at is near today, and what was long ago is most of what there is.
      sort: `-${from.name}`, limit: LIMIT_MAX, input: { from: { type: "date", default: all[span]![0] }, to: { type: "date", default: all[span]![1] } },
    }), fields, by: from.name, timed: from.datetime, span, spans: Object.fromEntries(own.map((s) => [s, all[s]])), ...(to ? { to: to.name, whole: end === "to" && !to.datetime } : {}), ...(lane ? { lane, ...(data[`lanes${i + 1}`] ? { lanes: `lanes${i + 1}` } : {}) } : {}), ...(color ? { color } : {}), ...(done ? { value: done.value, goal: done.goal } : {}), ...(after ? { after: after.name } : {}) };
  }

  const measures = (given.measures ?? { count: "count()" }) as Record<string, string>;
  const wanted = measures && typeof measures === "object" && !Array.isArray(measures) ? Object.keys(measures) : [];
  const most = show === "numbers" ? NUMBERS_MAX : show === "line" && given.split === undefined ? LINES_MAX : 1;
  if (!wanted.length || !Object.values(measures).every((m) => typeof m === "string")) return bad('measures is written like { "Sales": "sum(total)" }');
  if (wanted.length > most) return bad(`${show} takes ${most === 1 ? "one measure" : `at most ${most} measures`}`, "Add another display for the others.");
  const { unit } = given;
  if (unit !== undefined && typeof unit !== "string" && !(unit && typeof unit === "object" && !Array.isArray(unit) && Object.entries(unit).every(([k, v]) => wanted.includes(k) && typeof v === "string"))) return bad('unit is a text, or one for each measure, such as { "Sales": "USD" }');
  const key = `${show}${i + 1}`;
  // What only counts or adds has nothing where there is no record. An average or a largest one is not known there.
  const shown = wanted.map((name) => ({ name, label: name === "count" && given.measures === undefined ? null : name, unit: (typeof unit === "string" ? unit : (unit as Record<string, string> | undefined)?.[name]) ?? "", sums: /^\s*(count|sum)\(/.test(measures[name]!) }));
  if (show === "numbers") {
    data[key] = { ...base, measures };
    if (given.than === undefined) return { ...said, key, measures: shown };
    const [[name, where] = [], ...others] = given.than && typeof given.than === "object" ? Object.entries(given.than) : [];
    if (!name || typeof where !== "string" || others.length) return bad('than is written like { "Last month": "month(day) == month(add(today(), -1, \'months\'))" }');
    data[`than${i + 1}`] = { collection, where, measures };
    return { ...said, key, measures: shown, than: { key: `than${i + 1}`, label: name } };
  }
  /** What to group by. Only its own fields are looked up here. Anything longer is an expression, which the question itself checks. */
  const group = (key: "by" | "split" | "across"): { by: Shown & { options?: string[] }; time: boolean } => {
    let by = String(given[key] ?? "").trim();
    if (!by) return bad(`${show} needs ${key}: what to group by`, 'Such as "month(day)", "customer" or "state".');
    if (wanted.includes(by)) return bad(`${key} and a measure have the same name`);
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
  const { by, time } = group("by");
  if (show === "matrix") {
    const across = group("across");
    if (across.by.name === by.name) return bad("by and across are the same");
    // The latest months and days first, in case there are more than fit.
    data[key] = { ...base, group: [by.name, across.by.name], measures, ...names([by, across.by]), ...(across.time || time ? { sort: `-${(across.time ? across : { by }).by.name}` } : {}), limit: CELLS_MAX };
    return { ...said, key, by, time, across: across.by, acrossTime: across.time, limit: limit(LIMIT.matrix), measures: shown };
  }
  const moments = show === "line" && timeOf(by.name, desk.blueprint, collection) === "datetime";
  if (show === "line" && !time && !moments && !["text", "formula", "rollup", "number"].includes(def.fields[by.name]?.type ?? "")) return bad(`by: a line is for what changes with time, such as "month(day)"`, "For anything else use bars.");
  const over = time || show === "line";
  const count = limit(moments ? LIMIT.moments : show === "line" ? LIMIT.line : over ? LIMIT.columns : LIMIT.bars);
  // Of a time the latest count, of anything else the largest.
  const sort = (given.sort as string | undefined) ?? (over ? `-${by.name}` : by.type === "weekday" ? by.name : `-${wanted[0]}`);
  const turn = given.sort === undefined && over ? { turn: true } : {};
  if (given.split !== undefined) {
    const split = group("split").by;
    if (split.name === by.name) return bad("by and split are the same");
    if (show === "bars" && !shown[0]!.sums) return bad("the parts of a bar add up, so with split it takes sum or count", "For an average take a line, or a matrix.");
    if (sort.replace(/^-/, "") === split.name) return bad("sort goes by by, or by the measure");
    data[key] = { ...base, group: [by.name, split.name], measures, ...names([by, split]), sort, limit: CELLS_MAX };
    return { ...said, key, by, time: over, split, limit: count, ...(moments ? { moments } : {}), ...turn, measures: shown };
  }
  data[key] = { ...base, group: by.name, measures, ...names([by]), sort, limit: count };
  return { ...said, key, by, time: over, ...(moments ? { moments } : {}), ...turn, measures: shown };
}
