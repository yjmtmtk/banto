import assert from "node:assert/strict";
import { test } from "node:test";
import { BantoError } from "../src/errors.ts";
import type { Actor, Data } from "../src/types.ts";
import { dice } from "./dice.ts";
import { banto, open, owner, refuses } from "./helpers.ts";

/**
 * What others changed since: undo, `version` and prepared changes, field by field. SINCE=2000 runs more made-up workspaces, FROM starts at a seed.
 */
const COUNT = Number(process.env.SINCE ?? 60);
const FROM = Number(process.env.FROM ?? 1);
const as = (role: string, id = role): Actor => ({ id, name: id, role, kind: "person" });

type Rec = Record<string, unknown>;
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const FIELDS = ["a", "b", "tags", "of"];
const pick = (r: Data): Rec => Object.fromEntries(FIELDS.filter((n) => r[n] != null).map((n) => [n, r[n]]));

test("made-up changes: undo and version go by field, as a model without the engine has it", () => {
  let [undone, blocked, partly, meanwhile, late, again] = [0, 0, 0, 0, 0, 0];
  for (let seed = FROM; seed < FROM + COUNT; seed++) {
    const d = dice(seed);
    const s = open({
      name: "W",
      collections: { things: { fields: { a: { type: "number" }, b: { type: "text" }, tags: { type: "select", options: ["x", "y"], multiple: true }, of: { type: "ref", to: "things" }, twice: { type: "formula", expr: "a * 2" } } } },
      actions: { bump: { on: "things", steps: [{ set: { a: "=coalesce(a, 0) + 1" } }, { create: "things", set: { b: "z", of: "=target.id" } }] } },
    });
    const go = (op: string, input: Data) => s.do(owner, op, input) as any;
    const live = new Map<string, Rec>();
    const versions = new Map<string, (Rec | null)[]>();
    /** For each change, what it did to each record. */
    const changes = new Map<string, Map<string, [Rec | null, Rec | null]>>();
    const value = (): Rec => ({ a: d.one([null, 1, 2, 3]), b: d.one([null, "p", "q"]), tags: d.one([null, ["x"], ["x", "y"]]), of: live.size && d.chance(0.3) ? d.one([...live.keys()]) : null });
    const part = (): Rec => { const all = Object.entries(value()).filter(() => d.chance(0.45)); return Object.fromEntries(all.length ? all : [["a", d.upTo(5)]]); };
    const with_ = (r: Rec, more: Rec) => pick({ ...r, ...more });

    for (let i = 0; i < 40; i++) {
      s.advance(1000);
      const ids = [...live.keys()];
      const id = ids.length ? d.one(ids) : "";
      const next = new Map(live);
      const wants = () => d.chance(0.5) ? 0 : d.upTo(3);
      /** null: it has to be refused as a conflict. */
      let expected: Map<string, Rec> | null = next;
      let told: string[] | null = null;
      let named: string[] | null = null;
      let op: string, input: Data;
      const kind = d.upTo(10);
      if (!ids.length || kind <= 2) {
        const data = value();
        [op, input] = ["create", { collection: "things", data }];
      } else if (kind <= 5) {
        const data = part();
        const version = Math.max(1, versions.get(id)!.length - wants());
        [op, input] = ["update", { collection: "things", id, version, data }];
        const [then, now] = [versions.get(id)![version - 1], live.get(id)!];
        const others = (names: string[]) => names.filter((n) => !same(then?.[n], now[n]));
        if (!then && version !== versions.get(id)!.length) expected = null;
        else {
          const way = others(Object.keys(data)).filter((n) => !same(now[n], data[n]));
          if (way.length) { expected = null; named = way; }
          else { told = others(FIELDS.filter((n) => !(n in data))); next.set(id, with_(now, data)); }
        }
      } else if (kind === 6) {
        const some = ids.filter(() => d.chance(0.5)).slice(0, 5);
        const records = (some.length ? some : [id]).map((id) => ({ id, data: part() }));
        [op, input] = ["update", { collection: "things", records }];
        for (const r of records) next.set(r.id, with_(live.get(r.id)!, r.data));
      } else if (kind === 7) {
        [op, input] = ["delete", { collection: "things", id }];
        next.delete(id);
      } else if (kind === 8) {
        [op, input] = ["bump", { id }];
        next.set(id, with_(live.get(id)!, { a: Number(live.get(id)!.a ?? 0) + 1 }));
      } else {
        const tx = d.one([...changes.keys()].slice(-10));
        const leaveChanged = d.chance(0.5);
        [op, input] = ["undo", { tx, leaveChanged }];
        let [free, ways] = [0, 0];
        for (const [id, [before, after]] of changes.get(tx)!) {
          const now = live.get(id) ?? null;
          if (before && after && now) {
            const wrote = FIELDS.filter((n) => !same(before[n], after[n]));
            if (wrote.some((n) => !same(now[n], after[n]) && !same(now[n], before[n]))) ways++;
            else if (wrote.some((n) => !same(now[n], before[n]))) { free++; next.set(id, with_(now, Object.fromEntries(wrote.map((n) => [n, before[n] ?? null])))); }
          } else if (same(now, before)) continue;
          else if (same(now, after)) { free++; if (before) next.set(id, before); else next.delete(id); }
          else ways++;
        }
        if (!free || (ways && !leaveChanged)) expected = null;
        if (ways) expected ? partly++ : blocked++;
        else if (!free) again++;
        else undone++;
      }
      const what = `seed ${seed}, ${i} ${op} ${JSON.stringify(input)}`;
      const stands = () => new Map((go("find", { collection: "things", limit: 500 }).records as Data[]).map((r) => [String(r.id), r]));
      try {
        const answer = go(op, input);
        assert.ok(expected, `${what}: should have been refused`);
        const now = stands();
        if (op === "create") next.set(answer.record.id, pick(input.data as Data));
        if (op === "bump") { const made = [...now.keys()].find((id) => !next.has(id))!; next.set(made, { b: "z", of: id }); }
        assert.deepEqual(new Map([...now].sort().map(([id, r]) => [id, pick(r)])), new Map([...next].sort()), what);
        for (const r of now.values()) assert.equal(r.twice ?? null, r.a == null ? null : Number(r.a) * 2, what);
        if (told) { assert.deepEqual(Object.keys(answer.meanwhile?.[0]?.fields ?? {}).sort(), told.sort(), what); if (told.length) meanwhile++; }
        if (answer.tx) {
          const mine = new Map<string, [Rec | null, Rec | null]>();
          for (const id of new Set([...live.keys(), ...next.keys()])) {
            const [before, after] = [live.get(id) ?? null, next.get(id) ?? null];
            if (same(before, after)) continue;
            mine.set(id, [before, after]);
            versions.set(id, [...(versions.get(id) ?? []), after]);
          }
          changes.set(String(answer.tx), mine);
        }
        live.clear();
        for (const [id, r] of next) live.set(id, r);
        for (const [id, r] of now) assert.equal(r.version, versions.get(id)!.length, `${what}: version of ${id}`);
      } catch (e) {
        if (!(e instanceof BantoError)) throw e;
        assert.ok(!expected || [...next.values()].some((r) => r.of && !next.has(String(r.of))), `${what}: ${e.message}`);
        if (named && op === "update") { assert.equal(e.code, "conflict", what); assert.deepEqual(Object.keys((e.details as any)[0].fields).sort(), named.sort(), what); late++; }
        assert.deepEqual(new Map([...stands()].map(([id, r]) => [id, pick(r)])), live, `${what}: a refusal leaves everything`);
      }
    }
  }
  assert.ok(undone > COUNT && blocked > COUNT / 3 && partly > COUNT / 20 && meanwhile > COUNT / 3 && late > COUNT / 3 && again > COUNT / 30, JSON.stringify({ undone, blocked, partly, meanwhile, late, again }));
});

const shop = () => open({
  name: "W",
  collections: {
    bills: { fields: { sentOn: { type: "date" }, total: { type: "rollup", from: "orders", via: "bill", op: "sum", field: "qty" } }, lock: { when: "sentOn != null", with: ["orders.bill"] } },
    orders: { fields: { name: { type: "text" }, qty: { type: "number" }, note: { type: "text" }, cost: { type: "number" }, bill: { type: "ref", to: "bills" } } },
  },
  actions: { double: { on: "orders", steps: [{ update: "orders", where: "qty > 0", set: { qty: "=qty * 2" } }] } },
  roles: { clerk: { can: { orders: { read: { fields: ["name", "qty", "note"] }, update: { fields: ["name", "qty", "note", "cost"] } }, bills: "read" } }, blind: { can: { orders: { update: true } } } },
} as Data);

test("whoever is refused hears what stands in the way, by whom and in which change, and only what they may read", () => {
  const s = shop();
  const go = (op: string, input: Data, who = owner) => s.do(who, op, input) as any;
  const [one, two, three] = ["one", "two", "three"].map((name) => go("create", { collection: "orders", data: { name, qty: 1, cost: 5 } }).record.id as string) as [string, string, string];
  const twice = go("double", { id: one });
  const later = go("update", { collection: "orders", id: one, data: { qty: 7 } }, as("clerk", "cleo"));
  go("update", { collection: "orders", id: two, data: { note: "x" } }, as("clerk", "cleo"));
  const refused = refuses("conflict", () => go("undo", { tx: twice.tx }), /1 of 3 records have changed since/);
  assert.match(refused.hint!, /the other 2/);
  const { at, ...way } = (refused.details as any).inTheWay[0].fields.qty;
  assert.deepEqual(way, { was: 2, now: 7, by: "cleo", tx: later.tx });
  assert.ok(at);
  assert.deepEqual([(refused.details as any).records, (refused.details as any).free], [1, 2]);
  const tried = go("undo", { tx: twice.tx, leaveChanged: true, preview: true });
  assert.equal(tried.changes.length, 2);
  const back = go("undo", { tx: twice.tx, leaveChanged: true });
  assert.deepEqual([back.records, back.left, back.leftAsTheyAre[0].id], [2, 1, one]);
  const now = () => Object.fromEntries((go("find", { collection: "orders" }).records as Data[]).map((r) => [r.name, [r.qty, r.note ?? null]]));
  assert.deepEqual(now(), { one: [7, null], two: [1, "x"], three: [1, null] });

  // What they may not read they may still write, and no answer tells what is in it, not by its silence either.
  go("update", { collection: "orders", id: three, data: { cost: 99, qty: 3 } });
  const clerk = as("clerk", "cleo");
  const blind = (cost: number) => refuses("conflict", () => go("update", { collection: "orders", id: three, version: 1, data: { cost }, preview: true }, clerk), /cost of/);
  for (const n of [98, 99]) assert.equal(JSON.stringify(blind(n).details), JSON.stringify([{ collection: "orders", id: three, title: "three", hidden: true }]));
  const beside = go("update", { collection: "orders", id: three, version: 3, data: { note: "n" } }, clerk);
  assert.equal(beside.meanwhile[0].fields.qty.now, 3);
  assert.equal(beside.meanwhile[0].hidden, true);
  assert.equal(JSON.stringify(beside).includes("99"), false);
  assert.equal(go("update", { collection: "orders", id: three, version: 5, data: { note: "m" } }, clerk).meanwhile, undefined);
  // Deleting goes by all of it, and so does a version nobody knows.
  refuses("conflict", () => go("delete", { collection: "orders", id: three, version: 5 }));
  refuses("conflict", () => go("update", { collection: "orders", id: three, version: 77, data: { note: "m" } }));
});

test("what was closed since stands in the way of an undo, and is left out when told to", () => {
  const s = shop();
  const go = (op: string, input: Data) => s.do(owner, op, input) as any;
  const bill = go("create", { collection: "bills", data: {} }).record.id;
  const [one] = go("create", { collection: "orders", records: [{ name: "in", qty: 1, bill }, { name: "out", qty: 1 }] }).ids;
  const { tx } = go("double", { id: one });
  const gone = go("update", { collection: "orders", id: one, data: { bill: null } });
  go("update", { collection: "bills", id: bill, data: { sentOn: "2027-01-01" } });
  refuses("conflict", () => go("undo", { tx: gone.tx }), /closed/);
  go("undo", { tx: go("journal", { limit: 1 }).entries[0].tx });
  go("undo", { tx: gone.tx });
  go("update", { collection: "bills", id: bill, data: { sentOn: "2027-01-01" } });
  const refused = refuses("conflict", () => go("undo", { tx }));
  assert.deepEqual((refused.details as any).inTheWay, [{ collection: "orders", id: one, title: "in", closed: true }]);
  assert.equal(go("undo", { tx, leaveChanged: true }).records, 1);
  assert.deepEqual(go("find", { collection: "orders", sort: "name" }).records.map((r: Data) => r.qty), [2, 1]);
});

test("the newest change of the blueprint can be undone, with the questions of any other, and a new name goes back too", () => {
  const s = shop();
  const go = (op: string, input: Data, who: Actor = owner) => s.do(who, op, input) as any;
  const id = go("create", { collection: "orders", data: { name: "a" } }).record.id;
  const added = go("apply", { patch: { collections: { orders: { fields: { size: { type: "text" } } } } } });
  go("update", { collection: "orders", id, data: { size: "L" } });
  const renamed = go("apply", { patch: {}, rename: { "orders.size": "width" } });
  refuses("refused", () => go("undo", { tx: added.tx }), /only on the newest/);
  assert.equal(go("undo", { tx: renamed.tx }).undone, renamed.tx);
  assert.equal(go("get", { collection: "orders", id }).record.size, "L");
  // An AI has to ask before a role reads more, also when it did before.
  const wide = go("apply", { patch: { roles: { clerk: { can: { orders: { read: { fields: ["name"] } } } } } } });
  assert.ok(go("undo", { tx: wide.tx }, banto).asked);
  assert.ok(go("undo", { tx: wide.tx }).revision);
  const last = go("apply", { patch: { name: "V" } });
  const once = go("undo", { tx: last.tx, requestId: "r" });
  assert.deepEqual(go("undo", { tx: last.tx, requestId: "r" }), once);
});

test("prepared changes go by field too, and say what others did beside them", () => {
  const s = shop();
  const go = (op: string, input: Data, who: Actor = owner) => s.do(who, op, input) as any;
  const id = go("create", { collection: "orders", data: { name: "a", qty: 2 } }).record.id;
  go("update", { collection: "orders", id, data: { note: "new" } });
  const { prepared, meanwhile } = go("prepare", { changes: [{ op: "update", collection: "orders", id, version: 1, data: { qty: 5 } }] });
  assert.equal(meanwhile[0].fields.note.now, "new");
  refuses("conflict", () => go("prepare", { changes: [{ op: "update", collection: "orders", id, version: 1, data: { note: "old" } }] }), /note of/);
  // Somebody already wrote the same: nothing is lost.
  go("update", { collection: "orders", id, data: { qty: 5, name: "b" } });
  go("release", { id: prepared });
  assert.equal(go("get", { collection: "orders", id }).record.name, "b");
});
