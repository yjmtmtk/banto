import assert from "node:assert/strict";
import { test } from "node:test";
import { BantoError } from "../src/errors.ts";
import type { Actor, Data } from "../src/types.ts";
import { banto, open, owner } from "./helpers.ts";

/**
 * Made-up workspaces, each used in made-up ways. Whatever they do, some things have to hold, and nobody has to think of the case first.
 * RANDOM=2000 runs more of them. A failure names the seed, and FROM starts there.
 */
const COUNT = Number(process.env.RANDOM ?? 60);
const FROM = Number(process.env.FROM ?? 1);

function dice(seed: number) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const upTo = (n: number) => Math.floor(next() * n);
  return { upTo, one: <T>(list: readonly T[]) => list[upTo(list.length)]!, chance: (p: number) => next() < p };
}
type Dice = ReturnType<typeof dice>;

const STATES = ["new", "open", "done"];
/** Orders with lines, a stock they draw on, and a log. What sets off what, and which rules hold, differs each time. */
function company(d: Dice): Data {
  const condition = (names: string[]) => d.one([`${d.one(names)} > ${d.upTo(5)}`, `state == '${d.one(STATES)}'`, `state != '${d.one(STATES)}' or ${d.one(names)} < ${d.upTo(9)}`, "note != null"]);
  const assign = () => Object.fromEntries([
    ["state", d.one([...STATES, "=if(n > 3, 'done', state)"])], ["n", d.one(["=n + 1", "=n * 1.1", `=${d.upTo(9)}`, "=max(n - 2, 0)"])], ["note", d.one(["=state & n", "=null", "x", "=coalesce(note, id)"])],
  ].filter(() => d.chance(0.5)).concat([["n", "=n + 0.1"]]));
  const step = () => d.one<Data>([
    { set: assign() }, { set: assign(), if: condition(["n", "total"]) },
    { create: "log", as: `l${d.upTo(1000)}`, set: { of: "=target.id", line: "=target.state & ' ' & target.total" } },
    { create: "lines", set: { of: "=target.id", qty: "=target.n", item: "=target.item" }, ...(d.chance(0.5) ? { unless: "of == target.id" } : {}) },
    { update: "lines", where: "of == target.id", set: { qty: d.one(["=qty + 1", "=qty * 0.5", "=target.n"]) } },
    { delete: "lines", where: `of == target.id and qty > ${d.upTo(6)}` },
    { update: "items", where: "id == target.item", set: { count: "=count + 1" } },
  ]);
  const steps = () => Array.from({ length: 1 + d.upTo(3) }, step);
  const when = Object.fromEntries(Array.from({ length: d.upTo(4) }, (_, i) => [`w${i}`, {
    on: d.one(["orders.create", "orders.update", ["orders.create", "orders.update"]]), run: d.one(["a0", "a1", "a2"]),
    ...(d.chance(0.5) ? { if: d.one([condition(["n", "total"]), "before.state != state", "before.n < n"]) } : {}),
  }]));
  return {
    name: "Random", timezone: d.one(["UTC", "Asia/Tokyo", "America/New_York"]),
    collections: {
      items: { fields: { name: { type: "text", unique: d.chance(0.5) }, count: { type: "number", default: 0 }, sold: { type: "rollup", from: "lines", via: "item", op: "sum", field: "qty" }, left: { type: "formula", expr: "20 - sold" } },
        ...(d.chance(0.5) ? { rules: [{ check: "left >= 0", message: "sold out" }] } : {}) },
      orders: { fields: {
        item: { type: "ref", to: "items" }, state: { type: "select", options: STATES, default: "new" }, n: { type: "number", default: d.one([0, "=item.count", 2.5]) }, note: { type: "text" },
        total: { type: "rollup", from: "lines", via: "of", op: d.one(["sum", "max"]), field: "qty", ...(d.chance(0.3) ? { where: "qty > 1" } : {}) }, share: { type: "formula", expr: "n / total" }, day: { type: "date" }, until: { type: "date" },
      }, ...(d.chance(0.5) ? { rules: [{ check: d.one(["n < 30", "total == null or total < 40"]), message: "too much" }] } : {}),
        ...(d.chance(0.4) ? { noOverlap: [{ by: ["item"], from: "day", to: "until", message: "taken", ...(d.chance(0.5) ? { max: 2 } : {}) }] } : {}) },
      lines: { fields: { of: { type: "ref", to: "orders" }, item: { type: "ref", to: "items" }, qty: { type: "number", required: true } } },
      log: { fields: { of: { type: "text" }, line: { type: "text" } } },
    },
    actions: Object.fromEntries([0, 1, 2].map((i) => [`a${i}`, { on: "orders", steps: steps(), answer: { n: "=target.n", total: "=target.total" }, ...(d.chance(0.2) ? { require: [{ check: "state != 'done'", message: "done" }] } : {}) }])),
    when,
  };
}

test("random workspaces: a preview tells what comes, an answer is what is there, the journal leads there, and undo leads back", () => {
  for (let seed = FROM; seed < FROM + COUNT; seed++) {
    const d = dice(seed);
    const blueprint = company(d);
    const s = open(blueprint);
    const tables = Object.keys(blueprint.collections as Data);
    const say = (what: string, more?: unknown) => `seed ${seed}: ${what} ${JSON.stringify(more) ?? ""}`;
    /** All records as the owner reads them, computed fields too. */
    const all = () => Object.fromEntries(tables.flatMap((collection) => (s.do(owner, "find", { collection, limit: 500, sort: "id" }).records as Data[]).map((r) => [`${collection}/${r.id}`, r])));
    const bare = (records: Record<string, Data>) => Object.fromEntries(Object.entries(records).map(([key, { version: _, updatedAt: __, updatedBy: ___, ...r }]) => [key, r]));
    const ids = (collection: string) => (s.do(owner, "find", { collection, limit: 500 }).records as Data[]).map((r) => r.id as string);
    for (const name of ["a", "b"]) s.do(owner, "create", { collection: "items", data: { name } });

    for (let i = 0; i < 25; i++) {
      s.advance(1000 * d.upTo(5000));
      const actor: Actor = d.one([owner, banto]);
      const order = () => ({ item: d.one(ids("items")), state: d.one(STATES), ...(d.chance(0.5) ? { n: d.upTo(80) / 10 } : {}), ...(d.chance(0.5) ? { day: `2027-01-${10 + d.upTo(9)}`, until: `2027-01-${20 + d.upTo(9)}` } : {}) });
      const some = ids("orders");
      const [op, input] = d.one<[string, () => Data]>([
        ["create", () => ({ collection: "orders", data: order() })], ["create", () => ({ collection: "orders", records: [order(), order()] })],
        ["create", () => ({ collection: "lines", data: { of: d.one(some), item: d.one(ids("items")), qty: d.upTo(70) / 10 } })],
        ["update", () => ({ collection: "orders", id: d.one(some), data: order() })], ["delete", () => ({ collection: d.one(["orders", "lines"]), id: d.one(some) })],
        ...["a0", "a1", "a2"].map((name): [string, () => Data] => [name, () => ({ id: d.one(some) })]),
      ]);
      if (!some.length && op !== "create") continue;
      const given = input();
      const before = all();
      const tryIt = (more: Data = {}) => {
        try {
          return { done: s.do(actor, op, { ...given, ...more }) as Data };
        } catch (e) {
          assert.ok(e instanceof BantoError && e.code !== "internal", say("breaks", [op, given, String((e as Error).stack)]));
          return { refused: `${e.code} ${e.message}` };
        }
      };
      const shown = tryIt({ preview: true });
      assert.deepEqual(all(), before, say("a preview leaves nothing behind", [op, given]));
      const real = tryIt();
      assert.equal(real.refused, shown.refused, say("preview and change agree", [op, given]));
      const after = all();
      if (!real.done) {
        assert.deepEqual(after, before, say("a refusal leaves nothing behind", [op, given]));
        continue;
      }
      const { tx } = real.done;
      if (!tx) continue;

      const said = (shown.done!.changes as Data[]).map((c) => `${c.collection}/${c.id ?? c.record}`);
      assert.equal(new Set(said).size, said.length, say("a preview names each record once", said));
      const moved = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => before[key]?.version !== after[key]?.version);
      const known = said.filter((key) => before[key]).sort();
      assert.deepEqual(known, moved.filter((key) => before[key]).sort(), say("a preview names what changes", [op, given]));
      assert.equal(said.length, moved.length, say("and how many are new", [op, given]));

      for (const record of [real.done.record, ...((real.done.records as Data[] | undefined) ?? [])].filter(Boolean) as Data[]) assert.deepEqual(record, after[`orders/${record.id}`] ?? after[`lines/${record.id}`], say("an answer is what is there", [op, given]));
      if (real.done.answer) { const { n, total } = after[`orders/${given.id}`] ?? { n: null, total: null }; assert.deepEqual(real.done.answer, { n, total }, say("so is that of an action", [op, given])); }

      const written = s.db.all("SELECT collection, record, before, after FROM journal WHERE tx = ?", String(tx));
      assert.deepEqual(written.map((r) => `${r.collection}/${r.record}`).sort(), moved.sort(), say("the journal has each record once", [op, given]));
      for (const row of written) {
        const key = `${row.collection}/${row.record}`;
        const now = row.after == null ? null : (JSON.parse(String(row.after)) as Data);
        assert.equal(now === null, !after[key], say("the journal knows what is gone", key));
        for (const [name, value] of Object.entries(now ?? {})) assert.deepEqual(after[key]![name], value, say("the journal has what is there", [key, name]));
      }

      if (!d.chance(0.4)) continue;
      const back = s.do(owner, "undo", { tx });
      assert.deepEqual(bare(all()), bare(before), say("undo leads back", [op, given]));
      if (d.chance(0.5)) continue;
      s.do(owner, "undo", { tx: back.tx });
      assert.deepEqual(bare(all()), bare(after), say("and undoing that leads forth", [op, given]));
    }
  }
});
