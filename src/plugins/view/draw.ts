import { fail } from "../../errors.ts";
import { timeOf } from "../../expr.ts";
import type { CardDesk } from "../../plugin.ts";
import type { Question } from "../../shortcuts.ts";
import type { Data } from "../../types.ts";
import { about, type Ask, asking, LIMIT_MAX, type Shown } from "./ask.ts";
import { VIEW } from "./assets.gen.ts";
import { type Config, GO_ON, type Source, sourceOf } from "./sources.ts";
import { KINDS, PURPOSES, type Part, type Show } from "./kinds.ts";

/** What every AI reads in the description of show_view: what there is, by purpose. The guide, and the refusal of one that is written wrongly, say the rest. */
export const HOW = [
  'One or more displays, from top to bottom: [{ "show": "numbers", "of": "orders", "where": "month(day) == month(today())", "measures": { "Sales": "sum(total)", "Orders": "count()" } }, { "show": "table", "of": "orders", "sort": "-day" }].',
  `show is one of these. ${Object.entries(PURPOSES).map(([purpose, kinds]) => `For ${purpose}: ${Object.keys(kinds).join(", ")}.`).join(" ")}`,
  "of is the collection, where a condition, title a heading. Most often used: table and cards (fields, sort, limit), numbers (measures), bars (by, measures, split), line (by a time such as month(day), measures), board (by a select field), calendar (by a date field), gantt (from, to or until, lane).",
  "Write titles and the names in measures in the language of the person. Labels, names of references and everything of a record on a tap come by themselves. What each of the others takes: guide with the topic view.",
].join(" ");

const SHOWS_MAX = 6;
const LINES_MAX = 3;
const NUMBERS_MAX = 8;
const STEPS_MAX = 8;
const RECORDS_MAX = 20;
/** Groups of two things at once: as many as a question gives. The page cuts them. */
const CELLS_MAX = 999;
/** With more lanes than this, only those that have something in them are shown. */
const LANES_MAX = 50;

/** The days that are on the screen at first, from the first to the one after the last, for each span a person can choose. The page goes on from them. */
function spans(today: string): Record<string, [string, string]> {
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  const day = (month: number, date: number) => new Date(Date.UTC(y, m - 1 + month, date)).toISOString().slice(0, 10);
  const sunday = d - new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return { day: [today, day(0, d + 1)], week: [day(0, sunday), day(0, sunday + 7)], month: [day(0, sunday), day(0, sunday + 35)], quarter: [day(0, 1), day(3, 1)], year: [day(0, 1), day(12, 1)], calendar: [day(0, 1), day(1, 1)] };
}

/** Turns what an AI wrote into questions and a page. Everything it leaves out is chosen here, from the blueprint and what this reader may read. */
export function draw(desk: CardDesk<unknown>, view: unknown): { data: Record<string, Question>; html: string; wide: boolean; pictures: boolean } {
  if (!Array.isArray(view) || !view.length || view.length > SHOWS_MAX) return fail("invalid", `view is a list of 1 to ${SHOWS_MAX} displays`, HOW);
  const data: Record<string, Question> = {};
  const views = view.map((one, i) => { const a = asking(desk, one, i, data); return MAKE[a.show](a); });
  const kinds = views.map((v) => KINDS[v.show as Show]);
  const spec = JSON.stringify({ zone: desk.zone, today: desk.today, views }).replace(/</g, "\\u003c");
  // In the order they stand in assets.gen.ts, since some build on others.
  // The ground of a map is drawn only where the source gives no pictures of it.
  const drawn = views.some((v) => (v.source as Source | undefined)?.url === undefined && v.source);
  const parts = (Object.keys(VIEW) as (keyof typeof VIEW)[]).filter((p) => p === "core" || p === "page" || ((p !== "ground" || drawn) && kinds.some((k) => k.parts.includes(p as Part))));
  return { data, html: `<main></main><script type="application/json" id="view">${spec}</script><script>(() => {\n${parts.map((p) => VIEW[p]).join("\n")}})();</script>`, wide: views.length > 1 || kinds.some((k) => !k.narrow), pictures: views.some((v) => v.source !== undefined) };
}

const and = (a: Ask, more: string) => `${a.given.where === undefined ? "" : `(${String(a.given.where)}) and `}${more}`;
const sorted = (a: Ask): Partial<Question> => (a.given.sort === undefined ? {} : { sort: a.given.sort as string });
const searched = { search: "q", input: { q: { type: "text" } } } as const;
const unitOf = (a: Ask): string => (a.given.unit === undefined ? "" : typeof a.given.unit === "string" ? a.given.unit : a.bad("unit is a text"));
/** The first field of a kind that the reader may see. */
const first = (a: Ask, ...types: string[]) => Object.keys(a.def.fields).find((f) => a.readable.has(f) && types.includes(a.def.fields[f]!.type));

/* ---- Figures ---- */

interface Grouping {
  /** How many come unless limit says so. */
  few: number;
  /** by is a time. */
  over?: true;
  split?: "may" | "must";
  /** How many measures it takes, and must have. */
  most?: number;
  least?: number;
  /** Only what adds up makes sense. */
  sums?: boolean;
  /** All of it is asked for too, to show what is left. */
  whole?: true;
}
/** Figures by one thing, or by two. */
function grouped(a: Ask, { few, over: timely, split: may, most = 1, least = 1, sums = false, whole }: Grouping): Data {
  const { given, bad, def, desk, data, key } = a;
  const { measures, wanted, shown } = a.amounts(most, sums);
  if (wanted.length < least) return bad(`${a.show} needs ${least} measures`);
  const { by, time } = a.group("by");
  const moments = timely && timeOf(by.name, desk.blueprint, a.collection) === "datetime";
  if (timely && !time && !moments && !["text", "formula", "rollup", "number"].includes(def.fields[by.name]?.type ?? "")) return bad(`by: ${a.show === "line" ? "a line" : a.show} is for what changes with time, such as "month(day)"`, "For anything else use bars.");
  const over = time || !!timely;
  const count = a.limit(moments ? LIMIT_MAX : timely ? few : over && !whole ? 24 : few);
  // Of a time the latest count, of anything else the largest.
  const sort = (given.sort as string | undefined) ?? (over && !whole ? `-${by.name}` : over || by.type === "weekday" ? by.name : `-${wanted[0]}`);
  const turn = given.sort === undefined && over ? { turn: true } : {};
  const made = { ...a.said, key, by, time: over, limit: count, ...(moments ? { moments } : {}), ...turn, measures: shown };
  if (may && (may === "must" || given.split !== undefined)) {
    const split = a.group("split").by;
    if (split.name === by.name) return bad("by and split are the same");
    if (!shown[0]!.sums && !["line", "sparks", "bump", "radar"].includes(a.show)) return bad("the parts of a bar add up, so with split it takes sum or count", "For an average take a line, or a matrix.");
    if (sort.replace(/^-/, "") === split.name) return bad("sort goes by by, or by the measure");
    data[key] = { ...a.base, group: [by.name, split.name], measures, ...a.names([by, split]), sort, limit: CELLS_MAX };
    return { ...made, split };
  }
  data[key] = { ...a.base, group: by.name, measures, ...a.names([by]), sort, limit: count };
  if (!whole) return made;
  // What is left of the whole is shown too, however many that are.
  data[`whole${a.i + 1}`] = { ...a.base, measures };
  return { ...made, whole: `whole${a.i + 1}` };
}
/** The same question for another time, under the name a person gave to it. */
function than(a: Ask, more: Partial<Question>): { than: { key: string; label: string } } {
  const { given } = a;
  const [[label, where] = [], ...others] = given.than && typeof given.than === "object" ? Object.entries(given.than) : [];
  if (!label || typeof where !== "string" || others.length) return a.bad('than is written like { "Last month": "month(day) == month(add(today(), -1, \'months\'))" }');
  const key = `than${a.i + 1}`;
  a.data[key] = { collection: a.collection, where, ...more };
  return { than: { key, label } };
}
/** Then and now, for each. */
function moved(a: Ask, few: number): Data {
  if (a.given.than === undefined) return a.bad(`${a.show} needs than: the time to compare with`);
  const made = grouped(a, { few, sums: true });
  const { collection: _, where: __, ...same } = a.data[a.key]!;
  return { ...made, ...than(a, { ...same, limit: LIMIT_MAX }) };
}
/** Figures by two things that have names of their own. */
function crossed(a: Ask, sums: boolean): Data {
  const { measures, shown } = a.amounts(1, sums);
  const { by, time } = a.group("by");
  const across = a.group("across");
  if (across.by.name === by.name) return a.bad("by and across are the same");
  // The latest months and days first, in case there are more than fit.
  a.data[a.key] = { ...a.base, group: [by.name, across.by.name], measures, ...a.names([by, across.by]), ...(across.time || time ? { sort: `-${(across.time ? across : { by }).by.name}` } : {}), limit: CELLS_MAX };
  return { ...a.said, key: a.key, by, time, across: across.by, acrossTime: across.time, limit: a.limit(50), measures: shown };
}
/** One of several steps or values, in the order given. */
function stepsOf(a: Ask): { by: Shown; steps: string[] } {
  const name = (a.given.by as string | undefined) ?? first(a, "select") ?? a.bad(`${a.show} needs by: a select field`);
  const by = a.field(name, "by");
  const own = a.def.fields[by.name];
  if (own?.type !== "select" || own.multiple) return a.bad(`by: ${by.name} is no field where one of several values is chosen`);
  const steps = a.given.steps ?? own.options;
  if (!Array.isArray(steps) || !steps.length || steps.length > STEPS_MAX || new Set(steps).size < steps.length || !steps.every((o) => own.options.includes(o as string))) return a.bad(`steps is a list of up to ${STEPS_MAX} values of ${by.name}, in their order`, `You can use: ${own.options.join(", ")}`);
  return { by, steps: steps as string[] };
}
/** The hour of a moment, found by halves, so that a row is looked at five times and not 24. */
const hourOf = (at: string, low = 0, high = 24): string => {
  if (high - low === 1) return String(low);
  const middle = (low + high) >> 1;
  return `if(time(${at}) < '${String(middle).padStart(2, "0")}:00', ${hourOf(at, low, middle)}, ${hourOf(at, middle, high)})`;
};
/** Places on a map that has them all: whatever they are called is found by the page. */
function region(a: Ask): Data {
  const { measures, shown } = a.amounts(1, true);
  const { by } = a.group("by");
  a.data[a.key] = { ...a.base, group: by.name, measures, ...a.names([by]), sort: `-${Object.keys(measures)[0]}`, limit: LIMIT_MAX };
  return { ...a.said, key: a.key, by, measures: shown };
}

/* ---- Records ---- */

/** Records in the order asked for, with a search. */
function rows(a: Ask, { fields, more = [], limit, html }: { fields: Shown[]; more?: (Shown | null)[]; limit: number; html?: true }, sort: Partial<Question> = sorted(a)): Data {
  const asked = a.records([...fields, ...more.filter((f) => f !== null)], { ...sort, limit: a.limit(limit), ...searched, ...(html ? { html } : {}) });
  return { ...a.said, ...asked, fields, ...a.beyond(fields, asked.key) };
}
const image = (a: Ask, key = "image", need = false): Shown | null => {
  const name = (a.given[key] as string | undefined) ?? (need ? first(a, "file") ?? a.bad(`${a.show} needs ${key}: a file field`) : undefined);
  if (name === undefined) return null;
  const one = a.field(name, key);
  return one.type === "file" ? one : a.bad(`${key}: ${one.name} is no file`);
};
/** What the headings are. */
const headed = (a: Ask): { by: Shown | null; sort: Partial<Question> } => {
  if (a.given.by === undefined) return { by: null, sort: sorted(a) };
  const by = a.field(a.given.by as string, "by");
  if (["markdown", "json", "list", "file"].includes(by.type)) return a.bad(`by: ${by.name} is no field to group by`);
  return { by, sort: sorted(a) };
};
/** A list with headings, whatever its lines look like. */
function under(a: Ask, few: number, more: (Shown | null)[] = [], html?: true): Data {
  const { by, sort } = headed(a);
  const fields = html ? [...a.chosen(1, by ? [by.name] : []), ...(a.given.fields ? [] : long(a))] : a.chosen(few, [...(by ? [by.name] : []), ...more.filter((f) => f !== null).map((f) => f.name)]);
  const all = html && a.given.fields ? a.chosen(0) : fields;
  return { ...rows(a, { fields: all, more: [by, ...more], limit: 100, ...(html ? { html } : {}) }, sort), ...(by ? { by } : {}) };
}
/** Markdown and files. */
const long = (a: Ask) => Object.entries(a.def.fields).filter(([n, f]) => a.readable.has(n) && ["markdown", "file"].includes(f.type)).map(([n, f]) => about(n, f));
/** By their dates, from the first to come or from the last that was. */
function dated(a: Ask, from: "today" | "all", down = false): Data {
  const by = a.timed("by");
  const color = a.given.color === undefined ? null : a.states("color");
  const fields = a.chosen(3, [by.name, ...(color ? [color.name] : [])]);
  const asked = a.records([...fields, about(by.name, a.def.fields[by.name]), ...(color ? [color] : [])], {
    sort: (a.given.sort as string | undefined) ?? `${down ? "-" : ""}${by.name}`, limit: a.limit(100), where: and(a, `${by.name} ${from === "today" ? ">= today()" : "!= null"}`),
  });
  return { ...a.said, ...asked, fields, by: by.name, timed: by.datetime, ...(color ? { color } : {}) };
}
const numeric = (a: Ask, key: string): number | Shown | null => (a.given[key] === undefined ? null : typeof a.given[key] === "number" ? (a.given[key] as number) : a.number(key));
const nameOf = (one: number | Shown | null) => (one !== null && typeof one === "object" ? one.name : one);
/** The field that leads to the one a record stands under. */
function parentOf(a: Ask): Shown {
  const refers = (f: string) => { const own = a.def.fields[f]; return own?.type === "ref" && own.to === a.collection && !own.multiple; };
  const name = (a.given.parent as string | undefined) ?? Object.keys(a.def.fields).find((f) => a.readable.has(f) && refers(f)) ?? a.bad(`${a.show} needs parent: a field that refers to ${a.collection}, to the one it stands under`);
  const parent = a.field(name, "parent");
  return refers(name) ? parent : a.bad(`parent: ${name} does not refer to one record of ${a.collection}`);
}
function family(a: Ask): Data {
  const parent = parentOf(a);
  const [value, picture] = [a.given.value === undefined ? null : a.number("value"), image(a)];
  const fields = a.chosen(a.show === "tree" ? 3 : 2, [parent.name, ...(value ? [value.name] : [])]);
  return { ...a.said, ...a.everyone([...fields, parent, ...(value ? [value] : []), ...(picture ? [picture] : [])]), fields, parent: parent.name, ...(value ? { value: value.name, unit: unitOf(a) } : {}), ...(picture ? { image: picture.name } : {}) };
}
/** What has to be done before: a field that refers to records of the same collection. */
function before(a: Ask): Shown | null {
  if (a.given.after === undefined) return null;
  const after = a.field(a.given.after as string, "after");
  const own = a.def.fields[after.name];
  return own?.type === "ref" && own.to === a.collection ? after : a.bad(`after: ${after.name} does not refer to ${a.collection}`, "It leads from a task to the ones that have to be done before.");
}
/** Numbers of each record, by group, all of them. */
function spread(a: Ask): Data {
  const value = a.number("value");
  const by = a.given.by === undefined ? null : a.field(a.given.by as string, "by");
  const fields = a.chosen(1, [value.name]);
  return { ...a.said, ...a.everyone([...fields, value, ...(by ? [by] : [])]), fields, value: value.name, unit: unitOf(a), ...(by ? { by } : {}) };
}
const points = (a: Ask, more: Shown[] = []): Data => {
  const [x, y] = [a.number("x"), a.number("y")];
  const [size, color] = [a.given.size === undefined ? null : a.number("size"), a.given.color === undefined ? null : a.states("color")];
  const fields = a.chosen(2, [x.name, y.name, ...(color ? [color.name] : []), ...(size ? [size.name] : [])]);
  return { ...a.said, ...a.everyone([...fields, x, y, ...more, ...(size ? [size] : []), ...(color ? [color] : [])]), fields, x, y, ...(size ? { size } : {}), ...(color ? { color } : {}) };
};

/** What stands in a window of time that the page moves. */
function windowed(a: Ask): Data {
  const { show, given, def, bad, data, i } = a;
  const by = ["calendar", "planner", "attendance"].includes(show);
  const from = a.timed(by ? "by" : "from");
  if (given.to !== undefined && given.until !== undefined) return bad("take either to, the last day, or until, when it is free again");
  const end = given.to !== undefined ? "to" : given.until !== undefined ? "until" : null;
  const to = end && a.timed(end);
  if (show === "gantt" && !to) return bad("gantt needs to, the last day or the end, or until, when it is free again", "What has only one day goes on a calendar.");
  const hourly = show === "week" || show === "day";
  if (hourly && !from.datetime) return bad(`from: ${from.name} has no time of day`, "Days without a time go on a calendar.");
  if (to && hourly && !to.datetime) return bad(`to: ${to.name} has no time of day`);
  const time = [from, ...(to ? [to] : [])].map((f) => about(f.name, def.fields[f.name]));
  const pick = (key: "lane" | "color") => {
    if (given[key] === undefined) return null;
    const one = a.field(given[key] as string, key);
    const its = def.fields[one.name];
    if (key === "color" && (show === "attendance" || show === "year")) return a.states("color");
    if (key === "color" ? its?.type !== "select" || its.multiple : ["markdown", "json", "list", "file", "date", "datetime"].includes(one.type)) return bad(`${key}: ${one.name} is no ${key === "color" ? "field where one of several values is chosen" : "field that says whom or what it belongs to"}`);
    return one;
  };
  const [lane, color] = [pick("lane"), pick("color")];
  if (["planner", "attendance", "day"].includes(show) && !lane) return bad(`${show} needs lane: the field that says whose or what's it is`);
  if (show === "attendance" && !color) return bad("attendance needs color: a select or yes/no field that says what each day was");
  const without = [...time.map((f) => f.name), ...(lane ? [lane.name] : []), ...(show === "planner" && color ? [color.name] : [])];
  const fields = a.chosen(show === "planner" ? 1 : 2, without);
  const all = spans(a.desk.today);
  const own = show === "gantt" ? [...(from.datetime ? ["day"] : []), "week", "month", "quarter", "year"] : show === "planner" ? ["week", "calendar"] : show === "attendance" ? ["calendar", "week"] : [show];
  const asked = given.span === "month" && own.includes("calendar") ? "calendar" : (given.span as string | undefined);
  const span = asked ?? (show === "gantt" ? (from.datetime ? "day" : "month") : own[0]!);
  if (!own.includes(span)) return bad(`span is ${own.join(", ").replace("calendar", "month")}`);
  const done = given.value === undefined && given.goal === undefined ? null : a.goals();
  const after = before(a);
  // A room without a booking is worth seeing too, so the lanes are asked for themselves.
  const at = lane && def.fields[lane.name];
  if (at?.type === "ref" && a.desk.readable(at.to).size) {
    const title = a.chosen(1, [], undefined, at.to)[0]!.name;
    data[`lanes${i + 1}`] = { collection: at.to, limit: LANES_MAX, fields: [title], ...(a.desk.blueprint.collections[at.to]!.sort ? {} : { sort: title }) };
  }
  // One that goes on at the first moment on the screen belongs to it. One without an end goes on.
  const during = to ? ` and (empty(${to.name}) or ${to.name} ${end === "until" || to.datetime ? ">" : ">="} input.from)` : ` and ${from.name} >= input.from`;
  return { ...a.said, ...a.records([...fields, ...time, ...(lane ? [lane] : []), ...(color ? [color] : []), ...(done?.both ?? []), ...(after ? [after] : [])], {
    where: and(a, `${from.name} < input.to${during}`),
    // From the last one back: what is looked at is near today, and what was long ago is most of what there is.
    sort: `-${from.name}`, limit: LIMIT_MAX, input: { from: { type: "date", default: all[span]![0] }, to: { type: "date", default: all[span]![1] } },
  }), fields, by: from.name, timed: from.datetime, span, spans: Object.fromEntries(own.map((s) => [s, all[s]])), ...(to ? { to: to.name, whole: end === "to" && !to.datetime } : {}), ...(lane ? { lane, ...(data[`lanes${i + 1}`] ? { lanes: `lanes${i + 1}` } : {}) } : {}), ...(color ? { color } : {}), ...(done ? { value: done.value, goal: done.goal } : {}), ...(after ? { after: after.name } : {}) };
}

/* ---- What each of them asks for ---- */

const MAKE: Record<Show, (a: Ask) => Data> = {
  numbers: (a) => {
    const { measures, shown } = a.amounts(NUMBERS_MAX);
    a.data[a.key] = { ...a.base, measures };
    return { ...a.said, key: a.key, measures: shown, ...(a.given.than === undefined ? {} : than(a, { measures })) };
  },
  gauge: (a) => {
    const { measures, wanted, shown } = a.amounts(1);
    const { goal } = a.given;
    if (typeof goal !== "number" && typeof goal !== "string") return a.bad("gauge needs goal: a number, or an expression such as sum(budget)");
    a.data[a.key] = { ...a.base, measures: { ...measures, ...(typeof goal === "string" ? { [`${wanted[0]} goal`]: goal } : {}) } };
    return { ...a.said, key: a.key, measures: shown, goal: typeof goal === "string" ? `${wanted[0]} goal` : goal };
  },
  countdown: (a) => dated(a, "today"),
  bars: (a) => grouped(a, { few: 12, split: "may" }),
  columns: (a) => grouped(a, { few: 12, split: "may" }),
  dumbbell: (a) => grouped(a, { few: 12, most: 2, least: 2 }),
  targets: (a) => grouped(a, { few: 12, most: 2, least: 2 }),
  movers: (a) => moved(a, 60),
  slope: (a) => moved(a, 12),
  podium: (a) => grouped(a, { few: 10 }),
  pareto: (a) => grouped(a, { few: 30, sums: true, whole: true }),
  radar: (a) => grouped(a, { few: 8, split: "may" }),
  pyramid: (a) => grouped(a, { few: 24, split: "must", sums: true }),
  likert: (a) => grouped(a, { few: 20, split: "must", sums: true }),
  pictogram: (a) => {
    const { icon = "●", step } = a.given;
    if ([...(icon as string)].length > 4) return a.bad("icon is one sign, such as 🍎");
    if (step !== undefined && !(typeof step === "number" && step > 0)) return a.bad("step is how much one picture stands for");
    return { ...grouped(a, { few: 10, sums: true }), icon, ...(step === undefined ? {} : { step }) };
  },
  bubbles: (a) => grouped(a, { few: 24, sums: true }),
  words: (a) => grouped(a, { few: 60, sums: true }),
  matrix: (a) => crossed(a, false),
  pie: (a) => grouped(a, { few: 6, sums: true, whole: true }),
  waffle: (a) => grouped(a, { few: 6, sums: true, whole: true }),
  treemap: (a) => grouped(a, { few: 40, split: "may", sums: true }),
  sunburst: (a) => grouped(a, { few: 7, split: "must", sums: true }),
  mosaic: (a) => grouped(a, { few: 8, split: "must", sums: true }),
  waterfall: (a) => {
    if (a.given.by !== undefined) return grouped(a, { few: 10, sums: true, whole: true });
    const { measures, shown } = a.amounts(NUMBERS_MAX);
    a.data[a.key] = { ...a.base, measures };
    return { ...a.said, key: a.key, measures: shown };
  },
  line: (a) => grouped(a, { few: 62, over: true, split: "may", most: a.given.split === undefined ? LINES_MAX : 1 }),
  area: (a) => grouped(a, { few: 62, over: true, split: "may", sums: true }),
  shares: (a) => grouped(a, { few: 24, over: true, split: "must", sums: true }),
  cumulative: (a) => {
    if (a.given.goal !== undefined && typeof a.given.goal !== "number") return a.bad("goal is a number");
    return { ...grouped(a, { few: 62, over: true, split: "may", sums: true }), ...(a.given.goal === undefined ? {} : { goal: a.given.goal }) };
  },
  years: (a) => {
    const by = a.timed("by");
    const { measures, shown } = a.amounts(1);
    const month = `month(${by.name})`;
    a.data[a.key] = { ...a.base, group: month, measures, sort: `-${month}`, limit: 48 };
    return { ...a.said, key: a.key, by: { name: month, label: about(by.name, a.def.fields[by.name]).label, type: "text" }, time: true, measures: shown };
  },
  control: (a) => grouped(a, { few: 62, over: true }),
  candles: (a) => {
    const by = a.timed("by");
    const four = ["open", "high", "low", "close"].map((k) => a.number(k));
    const [open, high, low, close] = four.map((f) => f.name);
    return { ...a.said, ...a.records([about(by.name, a.def.fields[by.name]), ...four], { sort: `-${by.name}`, limit: 90 }), fields: [about(by.name, a.def.fields[by.name])], by: by.name, open, high, low, close, unit: unitOf(a) };
  },
  sparks: (a) => grouped(a, { few: 24, over: true, split: "must" }),
  bump: (a) => grouped(a, { few: 12, over: true, split: "must" }),
  heatmap: (a) => {
    const by = a.timed("by");
    const { measures, shown } = a.amounts(1, true);
    const day = by.datetime ? `date(${by.name})` : by.name;
    const [y, m] = a.desk.today.split("-").map(Number) as [number, number];
    const month = (n: number) => new Date(Date.UTC(y, m + n, 1)).toISOString().slice(0, 10);
    // In halves, since a question gives no more than 200 days.
    a.data[a.key] = { ...a.base, group: day, measures, sort: `-${day}`, limit: LIMIT_MAX, where: and(a, `${by.name} >= input.from and ${by.name} < input.to`), input: { from: { type: "date", default: month(-6) }, to: { type: "date", default: month(0) } } };
    return { ...a.said, key: a.key, by: { name: day, label: null, type: "date" }, window: [month(-12), month(0)], measures: shown };
  },
  punchcard: (a) => {
    const by = a.timed("by");
    if (!by.datetime) return a.bad(`by: ${by.name} has no time of day`);
    const { measures, shown } = a.amounts(1, true);
    const [weekday, hour] = [`weekday(${by.name})`, hourOf(by.name)];
    a.data[a.key] = { ...a.base, group: [weekday, hour], measures, limit: CELLS_MAX };
    return { ...a.said, key: a.key, weekday, hour, measures: shown };
  },
  cohort: (a) => {
    const { from } = a.given;
    if (typeof from !== "string" || !timeOf(from, a.desk.blueprint, a.collection)) return a.bad("cohort needs from: the first date of each, such as customer.joined");
    const by = a.timed("by");
    const { measures, shown } = a.amounts(1, true);
    const [start, later] = [`month(${from})`, `floor(days(${from}, ${by.name}) / 30.44)`];
    a.data[a.key] = { ...a.base, where: and(a, `${from} != null and ${by.name} >= ${from}`), group: [start, later], measures, sort: `-${start}`, limit: CELLS_MAX };
    return { ...a.said, key: a.key, by: { name: start, label: null, type: "text" }, across: later, measures: shown };
  },
  histogram: (a) => {
    const by = String(a.given.by ?? "").trim() || a.bad("histogram needs by: a number field");
    const one = /^\w+$/.test(by) ? a.field(by, "by") : null;
    if (one && !["number", "formula", "rollup"].includes(one.type)) return a.bad(`by: ${by} is no number`);
    const { step } = a.given;
    if (typeof step !== "number" || !(step > 0)) return a.bad("histogram needs step: how wide each column is, such as 10 for ages", "summarize with min and max tells what there is. Ten to twenty columns read well.");
    const { measures, shown } = a.amounts(1, true);
    const group = `floor((${by}) / ${step})`;
    a.data[a.key] = { ...a.base, group, measures, sort: group, limit: LIMIT_MAX };
    return { ...a.said, key: a.key, by: { name: group, label: one?.label ?? by, type: "text" }, step, time: true, measures: shown };
  },
  boxes: spread,
  strip: spread,
  scatter: (a) => points(a),
  funnel: (a) => {
    const { by, steps } = stepsOf(a);
    if (steps.length < 2) return a.bad("steps needs at least 2 values");
    const { measures, shown } = a.amounts(1, true);
    a.data[a.key] = { ...a.base, group: by.name, measures, limit: LIMIT_MAX };
    return { ...a.said, key: a.key, by, steps, measures: shown };
  },
  sankey: (a) => crossed(a, true),
  flow: (a) => {
    const after = before(a) ?? a.bad("flow needs after: the field that refers to what comes before");
    const color = a.given.color === undefined ? null : a.states("color");
    const fields = a.chosen(2, [after.name, ...(color ? [color.name] : [])]);
    return { ...a.said, ...a.everyone([...fields, after, ...(color ? [color] : [])]), fields, after: after.name, ...(color ? { color } : {}) };
  },
  table: (a) => rows(a, { fields: a.chosen(6), limit: 100 }),
  cards: (a) => { const picture = image(a); return { ...rows(a, { fields: a.chosen(4), more: [picture], limit: 60 }), ...(picture ? { image: picture.name } : {}) }; },
  list: (a) => under(a, 3),
  record: (a) => {
    if (a.given.limit !== undefined && !((a.given.limit as number) <= RECORDS_MAX)) return a.bad(`limit is 1 to ${RECORDS_MAX}`);
    const fields = a.chosen(1);
    return { ...a.said, ...a.records(fields, { ...sorted(a), limit: a.limit(1) }), fields };
  },
  paper: (a) => {
    const fields = a.chosen(1);
    const made = a.records(fields, { limit: 1 });
    const lines = (made as { with?: { fields: Shown[] }[] }).with ?? [];
    if (a.given.sum !== undefined && !lines.some((w) => w.fields.some((f) => f.name === a.given.sum))) return a.bad(`sum: ${String(a.given.sum)} is no field of the lines in with`);
    return { ...a.said, ...made, fields, unit: unitOf(a), ...(a.given.sum === undefined ? {} : { sum: a.given.sum }) };
  },
  compare: (a) => {
    if (a.given.limit !== undefined && !((a.given.limit as number) <= 6)) return a.bad("limit is 1 to 6");
    const fields = a.chosen(12);
    return { ...a.said, ...a.records(fields, { ...sorted(a), limit: a.limit(4), html: true }), fields };
  },
  feed: (a) => {
    const by = a.given.by === undefined && !first(a, "date", "datetime") && a.readable.has("createdAt") ? { name: "createdAt", datetime: true } : a.timed("by");
    const fields = a.given.fields === undefined ? [...a.chosen(3, [by.name]), ...long(a)] : a.chosen(0);
    return { ...rows(a, { fields, more: [about(by.name, a.def.fields[by.name])], limit: 50, html: true }, { sort: `-${by.name}` }), by: by.name, timed: by.datetime };
  },
  history: (a) => {
    if (!Array.isArray(a.given.with) || !a.given.with.length) return a.bad('history needs with: the collections that refer to it, such as ["calls", "orders"]');
    const fields = a.chosen(1);
    return { ...a.said, ...a.records(fields, { limit: 1 }), fields };
  },
  timeline: (a) => dated(a, "all"),
  contacts: (a) => { const picture = image(a); return { ...under(a, 5, [picture]), ...(picture ? { image: picture.name } : {}) }; },
  menu: (a) => {
    const [value, picture] = [a.number("value"), image(a)];
    return { ...under(a, 2, [value, picture]), value: value.name, unit: unitOf(a), ...(picture ? { image: picture.name } : {}) };
  },
  reviews: (a) => {
    const value = a.number("value");
    const { measures } = { measures: { average: `avg(${value.name})`, count: "count()" } };
    a.data[`whole${a.i + 1}`] = { ...a.base, measures };
    const fields = a.given.fields === undefined ? a.chosen(3, [value.name]) : a.chosen(0);
    return { ...rows(a, { fields, more: [value], limit: 30, html: true }), value: value.name, whole: `whole${a.i + 1}` };
  },
  faq: (a) => under(a, 1, [], true),
  gallery: (a) => { const picture = image(a, "image", true)!; return { ...rows(a, { fields: a.chosen(2), more: [picture], limit: 60 }), image: picture.name }; },
  slides: (a) => {
    const [picture, { step }] = [image(a), a.given];
    if (step !== undefined && !(typeof step === "number" && step >= 2)) return a.bad("step is the seconds until the next one, 2 or more");
    const fields = a.chosen(4);
    return { ...a.said, ...a.records([...fields, ...(picture ? [picture] : [])], { ...sorted(a), limit: a.limit(50), html: true }), fields, ...(picture ? { image: picture.name } : {}), ...(step === undefined ? {} : { step }) };
  },
  pairs: (a) => {
    const [one, two] = [image(a, "image", true)!, image(a, "image2") ?? a.bad("pairs needs image2: the picture from afterwards")];
    return { ...rows(a, { fields: a.chosen(2), more: [one, two], limit: 20 }), image: one.name, image2: two.name };
  },
  board: (a) => {
    const { by } = stepless(a);
    const fields = a.chosen(3, [by.name]);
    return { ...a.said, ...a.records([...fields, by], { ...sorted(a), limit: a.limit(200) }), fields, by: by.name, columns: by.options!.map((o) => ({ value: o, label: by.labels?.[o] ?? o })) };
  },
  swimlanes: (a) => {
    const { by } = stepless(a);
    const lane = a.field((a.given.lane as string | undefined) ?? a.bad("swimlanes needs lane: the field that says whose or what's it is"), "lane");
    const fields = a.chosen(1, [by.name, lane.name]);
    return { ...a.said, ...a.records([...fields, by, lane], { ...sorted(a), limit: LIMIT_MAX }), fields, by, lane };
  },
  progress: (a) => {
    const { value, goal, both } = a.goals();
    return { ...rows(a, { fields: a.chosen(1, [value]), more: both, limit: 60 }), value, goal, unit: unitOf(a) };
  },
  checklist: (a) => {
    const name = (a.given.value as string | undefined) ?? first(a, "boolean") ?? a.bad("checklist needs value: the yes/no field that says it is done");
    const value = a.states("value", name);
    if (value.type !== "boolean") return a.bad(`value: ${name} is no yes/no field`);
    return { ...under(a, 3, [value]), value: value.name };
  },
  deadlines: (a) => dated(a, "all"),
  levels: (a) => {
    const value = a.number("value");
    const [low, goal] = [numeric(a, "low"), numeric(a, "goal")];
    if (low === null) return a.bad("levels needs low: the least there should be, a number field or a number");
    const fields = a.chosen(1, [value.name, ...[low, goal].map(nameOf).filter((n): n is string => typeof n === "string")]);
    const more = [value, ...[low, goal].filter((f): f is Shown => f !== null && typeof f === "object")];
    return { ...a.said, ...a.everyone([...fields, ...more]), fields, value: value.name, low: nameOf(low), ...(goal === null ? {} : { goal: nameOf(goal) }), unit: unitOf(a) };
  },
  plan: (a) => {
    if (a.given.color === undefined) return a.bad("plan needs color: a select or yes/no field that says how each one stands");
    const color = a.states("color");
    const { by } = headed(a);
    if ((a.given.row === undefined) !== (a.given.column === undefined)) return a.bad("row and column go together");
    const at = a.given.row === undefined ? null : { row: a.number("row"), column: a.number("column") };
    const fields = a.chosen(1, [color.name, ...(by ? [by.name] : []), ...(at ? [at.row.name, at.column.name] : [])]);
    return { ...a.said, ...a.everyone([...fields, color, ...(by ? [by] : []), ...(at ? [at.row, at.column] : [])]), fields, color, ...(by ? { by } : {}), ...(at ? { row: at.row.name, column: at.column.name } : {}) };
  },
  queue: (a) => {
    const { by, steps } = stepsOf(a);
    const fields = a.chosen(1, [by.name]);
    return { ...a.said, ...a.records([...fields, by], { ...sorted(a), limit: LIMIT_MAX, where: and(a, `(${steps.map((o) => `${by.name} == ${JSON.stringify(o)}`).join(" or ")})`) }), fields, by, steps };
  },
  calendar: windowed,
  agenda: (a) => dated(a, "today"),
  year: windowed,
  week: windowed,
  day: windowed,
  planner: windowed,
  attendance: windowed,
  timetable: (a) => {
    const by = a.number("by");
    const row = a.field((a.given.row as string | undefined) ?? a.bad("timetable needs row: the hour or period"), "row");
    const color = a.given.color === undefined ? null : a.states("color");
    const fields = a.chosen(3, [by.name, row.name, ...(color ? [color.name] : [])]);
    return { ...a.said, ...a.records([...fields, by, row, ...(color ? [color] : [])], { limit: LIMIT_MAX }), fields, by: by.name, row, ...(color ? { color } : {}) };
  },
  gantt: windowed,
  tree: family,
  org: family,
  mindmap: family,
  network: (a) => crossed(a, true),
  japan: region,
  usa: region,
  map: (a) => {
    const source = sourceOf(a.desk.config as Config) ?? a.bad("map needs a source for its background", GO_ON);
    const route = a.given.route === undefined ? null : a.field(a.given.route as string, "route");
    if (route && !["number", "date", "datetime", "text", "formula", "rollup"].includes(route.type)) return a.bad(`route: ${route.name} gives no order`);
    return { ...points(a, route ? [route] : []), source, ...(route ? { route: route.name } : {}) };
  },
  places: (a) => points(a),
  labels: (a) => {
    const code = a.field((a.given.code as string | undefined) ?? a.bad("labels needs code: the field that goes into the code"), "code");
    const value = a.given.value === undefined ? null : a.number("value");
    return { ...rows(a, { fields: a.chosen(2, value ? [value.name] : []), more: [code, value], limit: 60 }), code: code.name, ...(value ? { value: value.name, unit: unitOf(a) } : {}) };
  },
  ticket: (a) => {
    const [code, picture] = [a.field((a.given.code as string | undefined) ?? a.bad("ticket needs code: the field that goes into the code"), "code"), image(a)];
    const fields = a.chosen(5);
    return { ...a.said, ...a.records([...fields, code, ...(picture ? [picture] : [])], { ...sorted(a), limit: a.limit(1) }), fields, code: code.name, ...(picture ? { image: picture.name } : {}) };
  },
};
/** The select field whose values are the columns, with all of them. */
function stepless(a: Ask): { by: Shown } {
  const name = (a.given.by as string | undefined) ?? first(a, "select") ?? a.bad("by is the select field whose values are the columns");
  const by = a.field(name, "by");
  const own = a.def.fields[by.name];
  return own?.type === "select" && !own.multiple ? { by } : a.bad(`by: ${by.name} is no field where one of several values is chosen`);
}
