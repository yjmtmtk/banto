import assert from "node:assert/strict";
import { test } from "node:test";
import { height } from "../src/height.ts";
import type { Data } from "../src/types.ts";
import { banto, open, owner, refuses } from "./helpers.ts";
import { dice } from "./dice.ts";

/**
 * Made-up computed fields on top of each other, in a collection, up a reference and down a sum, against the same reckoning in JavaScript.
 * helpers.ts holds every statement to the limits of a Durable Object. DEEP=2000 runs more, and FROM starts at a seed.
 */
const COUNT = Number(process.env.DEEP ?? 80);
const FROM = Number(process.env.FROM ?? 1);
const NAMES = ["tops", "mids", "lows"];

type Row = Data & { id: string; up: string | null };
type Reckon = (row: Row) => number;

test(`${COUNT} made-up piles of computed fields give what they should`, () => {
  let refused = 0;
  for (let seed = FROM; seed < FROM + COUNT; seed++) {
    const d = dice(seed);
    const collections = Object.fromEntries(NAMES.map((name, i) => [name, { fields: { a: { type: "number", default: 0 }, b: { type: "number", default: 0 }, ...(i ? { up: { type: "ref", to: NAMES[i - 1] } } : {}) } as Data }]));
    const rows: Row[][] = [[], [], []];
    const reckon: Record<string, Reckon>[] = NAMES.map(() => ({ a: (r) => Number(r.a), b: (r) => Number(r.b) }));
    // Later ones like to build on the latest, so the pile gets high.
    const pick = (level: number) => { const names = Object.keys(reckon[level]!); return d.chance(0.7) ? names.at(-1)! : d.one(names); };
    const part = (level: number): [string, Reckon] => {
      if (level && d.chance(0.25)) {
        const name = pick(level - 1);
        const of = reckon[level - 1]![name]!;
        return [`coalesce(up.${name}, 0)`, (r) => { const above = rows[level - 1]!.find((x) => x.id === r.up); return above ? of(above) : 0; }];
      }
      const name = pick(level);
      return d.chance(0.2) ? [String(level + 2), () => level + 2] : [name, reckon[level]![name]!];
    };
    const formula = (level: number, depth: number): [string, Reckon] => {
      if (!depth) return part(level);
      const [[x, fx], [y, fy], [z, fz]] = [formula(level, depth - 1), part(level), part(level)];
      return d.one<() => [string, Reckon]>([
        () => [`(${x} + ${y})`, (r) => fx(r) + fy(r)], () => [`(${x} - ${y})`, (r) => fx(r) - fy(r)],
        () => [`floor(${x} / 3)`, (r) => Math.floor(fx(r) / 3)], () => [`round(${x} * 2, 0)`, (r) => fx(r) * 2],
        () => [`if(${x} > ${y}, ${y}, ${z})`, (r) => (fx(r) > fy(r) ? fy(r) : fz(r))],
        () => [`if(${x} == ${y} or ${y} < ${z}, 1, ${x})`, (r) => (fx(r) === fy(r) || fy(r) < fz(r) ? 1 : fx(r))],
      ])();
    };
    for (let k = 0, n = 4 + d.upTo(14); k < n; k++) {
      const level = d.upTo(3);
      const fields = collections[NAMES[level]!]!.fields;
      if (level < 2 && d.chance(0.35)) {
        const [name, only] = [pick(level + 1), pick(level + 1)];
        const [of, when] = [reckon[level + 1]![name]!, reckon[level + 1]![only]!];
        const [count, some] = [d.chance(0.3), d.chance(0.4)];
        fields[`x${k}`] = { type: "rollup", from: NAMES[level + 1], via: "up", op: count ? "count" : "sum", ...(count ? {} : { field: name }), ...(some ? { where: `${only} > 3` } : {}) };
        reckon[level]![`x${k}`] = (r) => rows[level + 1]!.filter((x) => x.up === r.id && (!some || when(x) > 3)).reduce((sum, x) => sum + (count ? 1 : of(x)), 0);
      } else {
        const [expr, of] = formula(level, 1 + d.upTo(3));
        fields[`x${k}`] = { type: "formula", expr };
        reckon[level]![`x${k}`] = of;
      }
    }
    let t: ReturnType<typeof open>;
    try {
      t = open({ name: "deep", collections });
    } catch (e) {
      assert.match(JSON.stringify((e as { details: unknown }).details), /too large to compute|too many steps|more than 12 computed/, `seed ${seed}`);
      refused++;
      continue;
    }
    NAMES.forEach((name, level) => {
      for (let i = 0; i < 2 + level * 2; i++) {
        const data = { a: d.upTo(30) - 9, b: d.upTo(30) - 9, ...(level && d.chance(0.85) ? { up: d.one(rows[level - 1]!).id } : {}) };
        rows[level]!.push({ up: null, ...data, id: t.do(owner, "create", { collection: name, data }).record.id });
      }
    });
    NAMES.forEach((name, level) => {
      const found = t.do(banto, "find", { collection: name }).records as Row[];
      const field = pick(level);
      const some = t.do(banto, "find", { collection: name, where: `${field} > 4`, sort: `-${field}` }).records as Row[];
      assert.equal(some.length, rows[level]!.filter((r) => reckon[level]![field]!(r) > 4).length, `seed ${seed}: ${name} where ${field} > 4`);
      // Every field by one of the others, since what an index holds decides how SQLite goes about it.
      for (const [field, of] of Object.entries(reckon[level]!)) {
        const by = d.one([...Object.keys(reckon[level]!), ...(level ? ["up"] : [])]);
        const groups = new Map<unknown, number[]>();
        for (const r of rows[level]!) { const key = by === "up" ? r.up : reckon[level]![by]!(r) + 0; groups.set(key, [...(groups.get(key) ?? []), of(r)]); }
        const [op, total] = d.one<[string, (n: number[]) => number]>([["max", (n) => Math.max(...n)], ["min", (n) => Math.min(...n)], ["sum", (n) => n.reduce((sum, x) => sum + x, 0)], ["count", (n) => n.length]]);
        // One at a time: what is asked for twice goes another way.
        const { rows: got } = t.do(banto, "summarize", { collection: name, group: [by], measures: { m: `${op}(${field})` } }) as { rows: Data[] };
        assert.deepEqual(Object.fromEntries(got.map((r) => [String(r[by]), r.m])), Object.fromEntries([...groups].map(([key, n]) => [String(key), total(n) + 0])), `seed ${seed}: ${name} ${op}(${field}) by ${by}`);
      }
      for (const [field, of] of Object.entries(reckon[level]!))
        for (const row of rows[level]!) assert.equal(found.find((r) => r.id === row.id)![field] ?? null, of(row) + 0, `seed ${seed}: ${name}.${field}`);
    });
  }
  assert.ok(refused <= COUNT / 50, `${refused} of ${COUNT} refused`);
});

test("a chain of calculations as in any quotation, and expressions as long as they may be", () => {
  const number = { type: "number", default: 0 };
  const formula = (expr: string) => ({ type: "formula", expr });
  const quote = {
    discount: number, rate: { type: "number", default: 10 }, subtotal: { type: "rollup", from: "lines", via: "quote", op: "sum", field: "amount" },
    off: formula("round(subtotal * coalesce(discount, 0) / 100, 0)"), net: formula("subtotal - off"), tax: formula("floor(net * rate / 100)"), total: formula("net + tax"),
  };
  const lines = { quote: { type: "ref", to: "quotes" }, qty: number, price: number, amount: formula("floor(qty * price)") };
  const t = open({ name: "q", collections: { quotes: { fields: quote }, lines: { fields: lines } } });
  const { id } = t.do(owner, "create", { collection: "quotes", data: { discount: 5 } }).record;
  t.do(owner, "create", { collection: "lines", records: [{ quote: id, qty: 3, price: 1234 }, { quote: id, qty: 1.5, price: 333 }] });
  const { subtotal, off, net, tax, total } = t.do(banto, "find", { collection: "quotes", where: "total > 0", sort: "total" }).records[0];
  assert.deepEqual([subtotal, off, net, tax, total], [4201, 210, 3991, 399, 4390]);
  const many = (n: number, by: string, what: (i: number) => string) => Array.from({ length: n }, (_, i) => what(i)).join(by);
  t.do(owner, "apply", { patch: { collections: { quotes: { fields: { text: formula(many(40, " & ", () => "discount")), plus: formula(many(200, " + ", () => "rate")), ifs: formula(`${many(35, "", (i) => `if(rate == ${i}, ${i * 2}, `)}0${")".repeat(35)}`) } } } } });
  const seen = t.do(banto, "find", { collection: "quotes", where: many(100, " or ", (i) => `rate == ${i}`) }).records[0];
  assert.deepEqual([seen.text, seen.plus, seen.ifs], ["5".repeat(40), 2000, 20]);
  refuses("invalid", () => t.do(banto, "find", { collection: "quotes", where: many(60, " or ", (i) => `total + tax + net > ${i} + off`) }), /too large|too many/);
});

test("sums that look at each other through references, as real workspaces have them", () => {
  const formula = (expr: string) => ({ type: "formula", expr });
  const [number, ref] = [{ type: "number", default: 0 }, (to: string) => ({ type: "ref", to })];
  const sum = (from: string, via: string, field: string) => ({ type: "rollup", from, via, op: "sum", field });
  // Half the price for every child but the first, from days that are worked out from the calendar in the clock of a place where it changes.
  const day = (name: string) => `date(${name}) >= add(date(year(date(${name})) & '-03-31'), 0 - (weekday(year(date(${name})) & '-03-31') % 7), 'days') and date(${name}) < add(date(year(date(${name})) & '-10-31'), 0 - (weekday(year(date(${name})) & '-10-31') % 7), 'days')`;
  const children = { family: ref("families"), code: { type: "number" }, start: { type: "datetime" }, price: number, active: formula("month(start) <= month(today())"),
    fee: formula("if(active, if(code == family.first, price, round(price / 2)), 0)"), summer: formula(day("start")) };
  const families = { top: { type: "rollup", from: "children", via: "family", op: "max", field: "price", where: "active" },
    first: { type: "rollup", from: "children", via: "family", op: "min", field: "code", where: "active and price == family.top" }, total: sum("children", "family", "fee") };
  // What is missing at each of three levels, down a list of parts that lists its own parts.
  const need = (level: number, of: string) => formula(`qty * if(maker.level == ${level}, max(0, ${of} - maker.stock), 0)`);
  const parts = { level: number, stock: number, ordered: sum("orders", "part", "qty"), from3: sum("uses", "part", "pull3"), from2: sum("uses", "part", "pull2"), from1: sum("uses", "part", "pull1"),
    need: formula("ordered + from3 + from2 + from1"), short: formula("max(0, need - stock)") };
  const uses = { part: ref("parts"), maker: ref("parts"), qty: number, pull3: need(3, "maker.ordered"), pull2: need(2, "maker.ordered + maker.from3"), pull1: need(1, "maker.ordered + maker.from3 + maker.from2") };
  const t = open({ name: "x", timezone: "Europe/London", collections: {
    families: { fields: families }, children: { fields: children }, parts: { fields: parts }, uses: { fields: uses }, orders: { fields: { part: ref("parts"), qty: number } } } });
  const make = (collection: string, records: Data[]) => t.do(owner, "create", { collection, records }).ids as string[];
  const [family] = make("families", [{}]);
  make("children", [{ code: 1, price: 100 }, { code: 2, price: 300 }, { code: 3, price: 300 }, { code: 4, price: 900, start: "2027-07-01T00:00:00Z" }].map((c) => ({ start: "2026-02-01T00:00:00Z", ...c, family })));
  assert.deepEqual(t.do(banto, "find", { collection: "children", where: "fee >= 0", sort: "code" }).records.map((r: Data) => [r.fee, r.summer]), [[50, false], [300, false], [150, false], [0, true]]);
  const [bike, wheel, spoke, wire] = make("parts", [{ level: 3 }, { level: 2, stock: 5 }, { level: 1, stock: 10 }, { level: 0, stock: 1 }]);
  make("uses", [{ maker: bike, part: wheel, qty: 2 }, { maker: wheel, part: spoke, qty: 30 }, { maker: spoke, part: wire, qty: 2 }]);
  make("orders", [{ part: bike, qty: 10 }, { part: spoke, qty: 5 }]);
  assert.deepEqual(t.do(banto, "find", { collection: "parts", where: "short > 0", sort: "-short" }).records.map((r: Data) => r.short), [889, 445, 15, 10]);
  assert.deepEqual(t.do(banto, "summarize", { collection: "families", measures: { all: "sum(total)", top: "max(total + first)" } }).rows, [{ all: 500, top: 502 }]);
  const { rows } = t.do(banto, "summarize", { collection: "parts", group: ["short"], measures: { n: "count()", sum: "sum(short)", most: "max(short)", mean: "avg(short)" }, where: "short > 0", sort: "-sum" });
  assert.deepEqual(rows, [889, 445, 15, 10].map((v) => ({ short: v, n: 1, sum: v, most: v, mean: v })));
});

test("height counts as SQLite does", () => {
  for (const [sql, high] of [["a", 2], ["(a + b)", 3], ["((a + b) * c)", 4], ["coalesce(a,(b || c),0)", 4], ["(SELECT sum(t.a) FROM t WHERE t.b IS 1)", 8], ["(SELECT x FROM (SELECT (((a + 1) + 1) + 1) AS x LIMIT 1))", 7], ["'(((' ", 2]] as const) assert.equal(height(sql), high, sql);
});
