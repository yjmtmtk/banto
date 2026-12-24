import assert from "node:assert/strict";
import { test } from "node:test";
import { keptOf } from "../src/expr.ts";
import type { Data } from "../src/types.ts";
import { dice } from "./dice.ts";
import { assertTotals, banto, open, owner, refuses } from "./helpers.ts";

/**
 * Totals are kept as records are written. helpers.ts compares each with counting afresh after everything any test does.
 * Here records of many shapes are written, moved, deleted and brought back in any order. TOTALS=500 runs more workspaces, and FROM starts at one.
 */
const COUNT = Number(process.env.TOTALS ?? 25);
const FROM = Number(process.env.FROM ?? 1);

const number = { type: "number" };
const ref = (to: string) => ({ type: "ref", to });
const formula = (expr: string) => ({ type: "formula", expr });
const total = (from: string, via: string, op: string, field?: string, where?: string) => ({ type: "rollup", from, via, op, ...(field ? { field } : {}), ...(where ? { where } : {}) });

test(`${COUNT} made-up workspaces keep every total as counting gives it, to the last digit`, () => {
  let kept = 0;
  for (let seed = FROM; seed < FROM + COUNT; seed++) {
    const d = dice(seed);
    const some = (from: string, fields: string[], places = ["up"]) => Object.fromEntries(Array.from({ length: 1 + d.upTo(6) }, (_, i) => {
      const op = d.one(["sum", "sum", "count", "min", "max"]);
      const where = d.one([undefined, undefined, `${d.one(fields)} > ${d.upTo(9) - 4}`, "state == 'a'", "not empty(note)", "state != 'b' and a != null", "month(day) == '2027-01'"]);
      return [`${from}${i}`, total(from, d.one(places), op, op === "count" ? undefined : d.one([...fields, "a * b", "a / 3", ...(op === "sum" ? [] : ["day", "createdAt", "note"])]), where)];
    }));
    const own = { a: number, b: number, state: { type: "select", options: ["a", "b"] }, note: { type: "text" }, day: { type: "date" }, net: formula("a - b"), part: formula("if(a > b, a / 7, b)") };
    const lows = { ...own, up: ref("mids"), other: ref("mids"), next: ref("lows"), ...some("lows", ["a", "net"], ["next"]) };
    const mids = { ...own, up: ref("tops"), ...some("lows", ["a", "b", "net", "part"], ["up", "other"]) };
    const from = Object.keys(mids).filter((name) => /^lows/.test(name));
    const tops = { ...own, ...some("mids", ["a", "net", ...from, `coalesce(${d.one(from)}, 0) + a`]) };
    const t = open({ name: "t", timezone: d.one(["UTC", "Asia/Tokyo"]), collections: { tops: { fields: tops }, mids: { fields: mids }, lows: { fields: lows } } }, "2027-01-01T00:00:00Z");
    kept += keptOf(t.workspace.blueprint).size;
    const names = ["tops", "mids", "lows"];
    const ids: Record<string, string[]> = { tops: [], mids: [], lows: [] };
    const digits = d.one([0, 2, 5, 15]);
    const amount = () => d.one([null, 0, 1e15, -4e15, ...Array.from({ length: 30 }, () => Number(((d.upTo(2_000_000) - 1_000_000) / 7).toFixed(digits)))]);
    const data = (name: string): Data => Object.fromEntries(Object.entries({
      a: amount(), b: amount(), state: d.one(["a", "b", null]), note: d.one(["x", "", "ÿ", null]), day: d.one([null, "2027-01-05", "2027-02-01"]),
      ...(name === "mids" ? { up: d.one([null, ...ids.tops!]) } : name === "lows" ? { up: d.one([null, ...ids.mids!]), other: d.one([null, ...ids.mids!]), next: d.one([null, ...ids.lows!]) } : {}),
    }).filter(() => d.chance(0.7)));
    const done: string[] = [];
    for (let i = 0; i < 60; i++) {
      const name = d.one(names);
      const id = d.one([...ids[name]!, ""]);
      t.advance(60_000);
      const [op, input] = d.one<[string, Data]>([
        ["create", { collection: name, records: [data(name), data(name)] }], ["create", { collection: name, records: [data(name)] }], ["update", { collection: name, id, data: data(name) }], ["update", { collection: name, id, data: data(name) }],
        ["delete", { collection: name, id }], ["restore", { collection: name, id }], ["undo", { change: d.one([...done, ""]) }], ["purge", { collection: name, id }], ["update", { collection: name, id, data: data(name), preview: true }],
      ]);
      try {
        const got = t.do(owner, op, input);
        if (op === "create") ids[name]!.push(...((got.ids as string[]) ?? [got.record.id]));
        if (got.change) done.push(got.change);
      } catch (e) {
        // What is refused, such as deleting what others refer to, has to leave the totals alone too.
        if ((e as { code?: string }).code === undefined || (e as { code?: string }).code === "ERR_ASSERTION") throw new Error(`seed ${seed}, ${op}`, { cause: e });
      }
    }
    // Another definition of a total is counted anew, and so are those made of it.
    t.do(owner, "apply", { patch: { collections: { mids: { fields: { [d.one(from)]: { op: "count", field: null, where: d.one([null, "a > 2"]) } } } } } });
  }
  assert.ok(kept > COUNT * 5, `only ${kept} were kept`);
});

test("an entry too large to add up leaves the sum empty, and nothing behind when it goes", () => {
  const t = open({ name: "t", collections: { items: { fields: { stock: total("moves", "item", "sum", "qty") }, rules: [{ check: "stock < 100", message: "full" }] }, moves: { fields: { item: ref("items"), qty: number } } } });
  const item = t.do(owner, "create", { collection: "items", data: {} }).record.id;
  const add = (qty: number) => t.do(owner, "create", { collection: "moves", data: { item, qty } });
  const stock = () => t.do(banto, "get", { collection: "items", id: item }).record.stock;
  for (const qty of [0.1, 0.2, 2.35, -0.25]) add(qty);
  assert.equal(stock(), 2.4);
  refuses("refused", () => add(1e17), /full/);
  t.do(owner, "apply", { patch: { collections: { items: { rules: null } } } });
  const { id } = add(1e17).record;
  assert.equal(stock(), null);
  t.do(owner, "delete", { collection: "moves", id });
  assert.equal(stock(), 2.4);
});

test("which totals are kept: those that hang on their records alone", () => {
  const chain = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`c${i}`, { fields: { up: ref(`c${Math.max(0, i - 1)}`), n: { type: "number", default: 1 }, ...(i < 7 ? { all: total(`c${i + 1}`, "up", "sum", i < 6 ? "n + all" : "n") } : {}) } }]));
  const t = open({ name: "t", timezone: "Europe/London", collections: {
    ...chain,
    tree: { fields: { up: ref("tree"), n: number, below: total("tree", "up", "sum", "n"), under: total("tree", "up", "sum", "below") } },
    people: { fields: { name: { type: "text" }, late: total("tasks", "who", "count", undefined, "due < today()"), vip: total("tasks", "who", "count", undefined, "who.name == 'x'"), here: total("tasks", "who", "count", undefined, "month(at) == '2027-01'"),
      tagged: total("tasks", "all", "count"), done: total("tasks", "who", "count", undefined, "done"), last: total("tasks", "who", "max", "at") } },
    tasks: { fields: { who: ref("people"), all: { ...ref("people"), multiple: true }, due: { type: "date" }, at: { type: "datetime" }, done: { type: "boolean" } } },
  } });
  // Triggers set each other off, and a Durable Object allows ten in a row. A total over totals of its own collection would need the same trigger again.
  assert.deepEqual([...keptOf(t.workspace.blueprint).keys()].sort(), ["c2.all", "c3.all", "c4.all", "c5.all", "c6.all", "people.done", "people.last", "tree.below"]);
  let [c, up]: [Data[], string | null] = [[], null];
  for (let i = 0; i < 8; i++) c.push(t.do(owner, "create", { collection: `c${i}`, data: up ? { up } : {} }).record), (up = c[i]!.id as string);
  assert.equal(t.do(banto, "get", { collection: "c0", id: c[0]!.id }).record.all, 7);
  t.do(owner, "update", { collection: "c7", id: c[7]!.id, data: { n: 5 } });
  assert.equal(t.do(banto, "get", { collection: "c0", id: c[0]!.id }).record.all, 11);
  const node = (up: string | null, n: number) => t.do(owner, "create", { collection: "tree", data: { up, n } }).record.id;
  const root = node(null, 1), left = node(root, 10), right = node(root, 20), leaf = node(left, 300);
  const seen = () => { const r = t.do(banto, "get", { collection: "tree", id: root }).record; return [r.below, r.under]; };
  assert.deepEqual(seen(), [30, 300]);
  t.do(owner, "update", { collection: "tree", id: leaf, data: { up: right, n: 7 } });
  t.do(owner, "delete", { collection: "tree", id: left });
  assert.deepEqual(seen(), [20, 7]);
});

test("totals come into being and stay right whatever happens to the blueprint, also under an earlier version", () => {
  const fields = { item: ref("items"), qty: number, kind: { type: "text" } };
  const t = open({ name: "t", collections: { items: { fields: { name: { type: "text" } } }, moves: { fields } } });
  const [a, b] = t.do(owner, "create", { collection: "items", records: [{ name: "a" }, { name: "b" }] }).ids;
  t.do(owner, "create", { collection: "moves", records: Array.from({ length: 40 }, (_, i) => ({ item: i % 3 ? a : b, qty: i / 10, kind: i % 2 ? "in" : "out" })) });
  const apply = (items: Data, more: Data = {}) => t.do(owner, "apply", { patch: { collections: { items: { fields: items } } }, ...more });
  const get = (id = a) => t.do(banto, "get", { collection: "items", id }).record;
  apply({ stock: total("moves", "item", "sum", "qty"), most: total("moves", "item", "max", "qty") });
  assert.deepEqual([get().stock, get().most, get(b).stock], [50.7, 3.8, 27.3]);
  const tables = () => t.db.all("SELECT name, sql FROM sqlite_master WHERE name LIKE 'k:%' ORDER BY name").map((r) => String(r.sql));
  const before = tables();
  t.do(owner, "plan", { patch: { collections: { items: { fields: { stock: null } } } } });
  assert.deepEqual(tables(), before, "a plan leaves them alone");
  apply({ stock: total("moves", "item", "sum", "qty", "kind == 'in'") });
  assert.equal(get().stock, 25.3);
  apply({ stock: total("moves", "item", "sum", "amount", "way == 'in'"), most: total("moves", "item", "max", "amount") }, { rename: { "moves.qty": "amount", "moves.kind": "way" } });
  assert.deepEqual([get().stock, get().most], [25.3, 3.8]);
  // An earlier version knows nothing of them, but what it writes goes through the triggers.
  t.db.all(`UPDATE c_moves SET data = json_set(data, '$.amount', 100) WHERE json_extract(data, '$.way') = 'in' AND json_extract(data, '$.item') = ?`, b);
  assertTotals(t.db, t.workspace.blueprint);
  apply({ stock: null, most: null });
  assert.deepEqual(tables(), []);
});
