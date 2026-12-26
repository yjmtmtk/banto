import assert from "node:assert/strict";
import { test } from "node:test";
import { PUBLIC } from "../src/actors.ts";
import { ObantoError } from "../src/errors.ts";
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
        [op, input] = ["undo", { change: tx, leaveChanged }];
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
        if (answer.change) {
          const mine = new Map<string, [Rec | null, Rec | null]>();
          for (const id of new Set([...live.keys(), ...next.keys()])) {
            const [before, after] = [live.get(id) ?? null, next.get(id) ?? null];
            if (same(before, after)) continue;
            mine.set(id, [before, after]);
            versions.set(id, [...(versions.get(id) ?? []), after]);
          }
          changes.set(String(answer.change), mine);
        }
        live.clear();
        for (const [id, r] of next) live.set(id, r);
        for (const [id, r] of now) assert.equal(r.version, versions.get(id)!.length, `${what}: version of ${id}`);
      } catch (e) {
        if (!(e instanceof ObantoError)) throw e;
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
  const refused = refuses("conflict", () => go("undo", { change: twice.change }), /1 of 3 records have changed since/);
  assert.match(refused.hint!, /the other 2/);
  const { at, ...way } = (refused.details as any).inTheWay[0].fields.qty;
  assert.deepEqual(way, { was: 2, now: 7, by: "cleo", change: later.change });
  assert.ok(at);
  assert.deepEqual([(refused.details as any).records, (refused.details as any).free], [1, 2]);
  const tried = go("undo", { change: twice.change, leaveChanged: true, preview: true });
  assert.equal(tried.changes.length, 2);
  const back = go("undo", { change: twice.change, leaveChanged: true });
  assert.deepEqual([back.records, back.left, back.leftAsTheyAre[0].id], [2, 1, one]);
  const now = () => Object.fromEntries((go("find", { collection: "orders" }).records as Data[]).map((r) => [r.name, [r.qty, r.note ?? null]]));
  assert.deepEqual(now(), { one: [7, null], two: [1, "x"], three: [1, null] });

  // What they may not read they may still write, and no answer tells what is in it, not by its silence either.
  go("update", { collection: "orders", id: three, data: { cost: 987654321, qty: 3 } });
  const clerk = as("clerk", "cleo");
  const blind = (cost: number) => refuses("conflict", () => go("update", { collection: "orders", id: three, version: 1, data: { cost }, preview: true }, clerk), /cost of/);
  for (const n of [98, 987654321]) assert.equal(JSON.stringify(blind(n).details), JSON.stringify([{ collection: "orders", id: three, title: "three", hidden: true }]));
  const beside = go("update", { collection: "orders", id: three, version: 3, data: { note: "n" } }, clerk);
  assert.equal(beside.meanwhile[0].fields.qty.now, 3);
  assert.equal(beside.meanwhile[0].hidden, true);
  // A number as long as this one stands in no id and no time by chance.
  assert.equal(JSON.stringify(beside.meanwhile).includes("987654321"), false);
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
  const { change: tx } = go("double", { id: one });
  const gone = go("update", { collection: "orders", id: one, data: { bill: null } });
  go("update", { collection: "bills", id: bill, data: { sentOn: "2027-01-01" } });
  refuses("conflict", () => go("undo", { change: gone.change }), /closed/);
  go("undo", { change: go("changes", { state: "done", limit: 1 }).changes[0].change });
  go("undo", { change: gone.change });
  go("update", { collection: "bills", id: bill, data: { sentOn: "2027-01-01" } });
  const refused = refuses("conflict", () => go("undo", { change: tx }));
  assert.deepEqual((refused.details as any).inTheWay, [{ collection: "orders", id: one, title: "in", closed: true }]);
  assert.equal(go("undo", { change: tx, leaveChanged: true }).records, 1);
  assert.deepEqual(go("find", { collection: "orders", sort: "name" }).records.map((r: Data) => r.qty), [2, 1]);
});

test("the newest change of the blueprint can be undone, with the questions of any other, and a new name goes back too", () => {
  const s = shop();
  const go = (op: string, input: Data, who: Actor = owner) => s.do(who, op, input) as any;
  const id = go("create", { collection: "orders", data: { name: "a" } }).record.id;
  const added = go("apply", { patch: { collections: { orders: { fields: { size: { type: "text" } } } } } });
  go("update", { collection: "orders", id, data: { size: "L" } });
  const renamed = go("apply", { patch: {}, rename: { "orders.size": "width" } });
  refuses("refused", () => go("undo", { change: added.change }), /only on the newest/);
  assert.equal(go("undo", { change: renamed.change }).undone, renamed.change);
  assert.equal(go("get", { collection: "orders", id }).record.size, "L");
  // An AI has to ask before a role reads more, also when it did before.
  const wide = go("apply", { patch: { roles: { clerk: { can: { orders: { read: { fields: ["name"] } } } } } } });
  assert.ok(go("undo", { change: wide.change }, banto).state === "waiting");
  assert.ok(go("undo", { change: wide.change }).revision);
  const last = go("apply", { patch: { name: "V" } });
  const once = go("undo", { change: last.change, requestId: "r" });
  assert.deepEqual(go("undo", { change: last.change, requestId: "r" }), once);
});

test("prepared changes go by field too, and say what others did beside them", () => {
  const s = shop();
  const go = (op: string, input: Data, who: Actor = owner) => s.do(who, op, input) as any;
  const id = go("create", { collection: "orders", data: { name: "a", qty: 2 } }).record.id;
  go("update", { collection: "orders", id, data: { note: "new" } });
  const { change: prepared, meanwhile } = go("prepare", { steps: [{ op: "update", collection: "orders", id, version: 1, data: { qty: 5 } }] });
  assert.equal(meanwhile[0].fields.note.now, "new");
  refuses("conflict", () => go("prepare", { steps: [{ op: "update", collection: "orders", id, version: 1, data: { note: "old" } }] }), /note of/);
  // Somebody already wrote the same: nothing is lost.
  go("update", { collection: "orders", id, data: { qty: 5, name: "b" } });
  go("release", { change: prepared });
  assert.equal(go("get", { collection: "orders", id }).record.name, "b");
});

test("made-up changes under rules that came later: what held goes on holding, and nothing broken is further from its rule", () => {
  let [borne, better, refused] = [0, 0, 0];
  type Part = { source: string; far: (r: Data) => number | null; reads: string[] };
  const amount = (r: Data) => Number(r.sum ?? 0);
  const n = (v: unknown) => (v == null ? null : Number(v));
  const minus = (a: number | null, b: number | null) => (a === null || b === null ? null : a - b);
  // How far each is from holding, above 0 where it is broken. null: nobody can say.
  const PARTS: Part[] = [
    { source: "sum <= max", reads: ["sum", "max"], far: (r) => minus(amount(r), n(r.max)) },
    { source: "score >= 3", reads: ["score"], far: (r) => minus(3, n(r.score)) },
    { source: "day <= '2027-01-05'", reads: ["day"], far: (r) => (r.day ? Number(String(r.day).slice(8)) - 5 : null) },
    { source: "kind == 'x'", reads: ["kind"], far: (r) => (r.kind === "x" ? 0 : null) },
    { source: "not empty(day)", reads: ["day"], far: (r) => (r.day ? 0 : 1) },
  ];
  for (let seed = FROM; seed < FROM + COUNT; seed++) {
    const d = dice(seed);
    const blueprint = (rules: Data[], unique: unknown[]) => ({
      name: "W",
      collections: {
        boxes: { fields: { max: { type: "number" }, score: { type: "number" }, day: { type: "date" }, kind: { type: "text" }, code: { type: "text" }, sum: { type: "rollup", from: "things", via: "box", op: "sum", field: "n" } }, ...(rules.length ? { rules } : {}), ...(unique.length ? { unique } : {}) },
        things: { fields: { n: { type: "number" }, box: { type: "ref", to: "boxes" } } },
      },
      actions: { shift: { on: "things", input: { to: { type: "ref", to: "boxes" }, score: { type: "number" } }, steps: [{ update: "boxes", where: "id == input.to", set: { score: "=input.score" } }, { set: { box: "=input.to" } }] } },
    });
    const s = open(blueprint([], []));
    const go = (op: string, input: Data) => s.do(d.one([owner, banto]), op, input) as any;
    const box = () => ({ max: d.one([null, 5, 10]), score: d.one([null, 1, 2, 3, 4]), day: d.one([null, "2027-01-02", "2027-01-07", "2027-01-09"]), kind: d.one([null, "x", "y"]), code: d.one([null, "c", "d"]) });
    const boxes: string[] = go("create", { collection: "boxes", records: Array.from({ length: 5 }, box) }).ids;
    const things: string[] = go("create", { collection: "things", records: Array.from({ length: 8 }, () => ({ n: d.upTo(6), box: d.one(boxes) })) }).ids;
    const chosen = PARTS.filter(() => d.chance(0.4));
    const some = chosen.length ? chosen : [d.one(PARTS)];
    const joint = d.one(["and", "or"]);
    const unique = d.chance(0.4);
    go("apply", { blueprint: blueprint([{ check: some.map((p) => p.source).join(` ${joint} `), message: "no" }], unique ? [["code"]] : []) });
    const all = (c: string) => new Map((go("find", { collection: c, limit: 100 }).records as Data[]).map((r) => [String(r.id), r]));
    const holds = (p: Part, r: Data) => { const far = p.far(r); return far !== null && far <= 0; };
    const keeps = (r: Data) => (joint === "and" ? some.every((p) => holds(p, r)) : some.some((p) => holds(p, r)));
    const fine = (p: Part, was: Data, is: Data) => {
      if (holds(p, is)) return true;
      if (holds(p, was)) return false;
      const [a, b] = [p.far(was), p.far(is)];
      return p.reads.every((name) => same(was[name], is[name])) || (a !== null && b !== null && b <= a);
    };
    const twins = (m: Map<string, Data>, r: Data) => r.code != null && [...m.values()].some((o) => o.id !== r.id && o.code === r.code);
    for (let i = 0; i < 25; i++) {
      s.advance(1000);
      const [was, moved] = [all("boxes"), all("things")];
      const part = (r: Data) => Object.fromEntries(Object.entries(r).filter(() => d.chance(0.35)));
      const one = d.one(boxes);
      const [op, input] = d.one<() => [string, Data]>([
        () => ["update", { collection: "boxes", id: one, data: part(box()) }], () => ["update", { collection: "boxes", records: boxes.filter(() => d.chance(0.5)).map((id) => ({ id, data: part(box()) })) }],
        () => ["update", { collection: "things", id: d.one(things), data: { n: d.upTo(6) } }], () => ["update", { collection: "things", id: d.one(things), data: { box: d.one(boxes) } }],
        () => ["shift", { id: d.one(things), to: one, score: d.upTo(4) }],
      ])();
      if (Array.isArray(input.records) && !input.records.length) continue;
      const what = `seed ${seed}, ${i} ${some.map((p) => p.source).join(` ${joint} `)} ${op} ${JSON.stringify(input)}`;
      /** What it would be, counted by hand. */
      const next = new Map([...was].map(([id, r]) => [id, { ...r }]));
      const things2 = new Map([...moved].map(([id, r]) => [id, { ...r }]));
      if (op === "shift") { next.get(one)!.score = input.score; things2.get(String(input.id))!.box = one; }
      else for (const { id, data } of (input.records ?? [input]) as { id: string; data: Data }[]) Object.assign((input.collection === "boxes" ? next : things2).get(id)!, data);
      for (const [id, r] of next) { const mine = [...things2.values()].filter((t) => t.box === id); r.sum = mine.length ? mine.reduce((sum, t) => sum + Number(t.n), 0) : was.get(id)!.sum == null ? null : 0; }
      const touched = [...next.keys()].filter((id) => !same({ ...next.get(id), sum: amount(next.get(id)!) }, { ...was.get(id), sum: amount(was.get(id)!) }) || [...things2].some(([t, r]) => !same(r, moved.get(t)) && [r.box, moved.get(t)!.box].includes(id)));
      const left = touched.filter((id) => !keeps(next.get(id)!));
      const bad = left.filter((id) => keeps(was.get(id)!) || !some.every((p) => fine(p, was.get(id)!, next.get(id)!)));
      const same2 = unique ? touched.filter((id) => twins(next, next.get(id)!) && !(twins(was, was.get(id)!) && same(was.get(id)!.code, next.get(id)!.code))) : [];
      const asked = [all("boxes"), all("things")];
      let answer: any = null;
      try {
        answer = go(op, input);
      } catch (e) {
        if (!(e instanceof ObantoError) || e.code !== "refused") throw e;
        assert.ok(bad.length || same2.length, `${what}: refused though nothing is worse: ${e.message}`);
        assert.deepEqual([all("boxes"), all("things")], asked, `${what}: a refusal leaves everything`);
        refused++;
        continue;
      }
      assert.deepEqual([bad, same2], [[], []], `${what}: should have been refused`);
      const now = all("boxes");
      for (const id of boxes) for (const name of ["max", "score", "day", "kind", "code"]) assert.ok(same(now.get(id)![name], next.get(id)![name]), `${what}: ${id} ${name}`);
      const told = ((answer.stillBroken ?? []) as Data[]).filter((b) => b.message === "no").map((b) => b.id).sort();
      assert.deepEqual(told, left.sort(), `${what}: says what is still broken`);
      if (left.length) borne++;
      if (left.some((id) => some.some((p) => (p.far(next.get(id)!) ?? 0) < (p.far(was.get(id)!) ?? 0)))) better++;
    }
  }
  assert.ok(borne > COUNT && better > COUNT / 6 && refused > COUNT, JSON.stringify({ borne, better, refused }));
});

test("what stays broken is said where a person decides, and the approval is for that", () => {
  const s = open({
    name: "W",
    collections: {
      caps: { fields: { max: { type: "number" }, sum: { type: "rollup", from: "items", via: "cap", op: "sum", field: "n" } } },
      items: { fields: { name: { type: "text" }, n: { type: "number" }, cap: { type: "ref", to: "caps" } }, ask: { update: true } },
    },
    roles: { clerk: { can: { items: true } }, all: { can: { items: true, caps: "read" } } },
  });
  const go = (op: string, input: Data, who: Actor = owner) => s.do(who, op, input) as any;
  const cap = go("create", { collection: "caps", data: { max: 5 } }).record.id;
  const id = go("create", { collection: "items", data: { name: "pen", n: 9, cap } }).record.id;
  const rule = (check: string) => go("apply", { patch: { collections: { items: { rules: [{ check, message: "too many" }] }, caps: { rules: [{ check: "sum <= max", message: "over" }] } } } });
  rule("n <= 3");
  const clerk = s.member("cleo", "clerk");
  const asked = go("update", { collection: "items", id, data: { n: 8 } }, clerk);
  const shown = s.workspace.requests.slip(asked.change, owner) as any;
  assert.deepEqual(shown.changes.filter((c: Data) => c.stillBroken).flatMap((c: any) => c.stillBroken.map((b: Data) => [b.title, b.message])).sort(), [["", "over"], ["pen", "too many"]]);
  go("decide", { change: asked.change, approve: true });
  assert.equal(go("get", { collection: "items", id }).record.n, 8);
  // Now something else is broken than what was shown.
  const next = go("update", { collection: "items", id, data: { n: 7 } }, clerk);
  go("update", { collection: "caps", id: cap, data: { max: 7 } });
  refuses("conflict", () => go("decide", { change: next.change, approve: true }));
  go("update", { collection: "caps", id: cap, data: { max: 8 } });
  rule("n <= 3 and name != 'x'");
  s.db.all("UPDATE \"c_caps\" SET data = json_set(data, '$.max', 6)");
  // Who may not read it hears nothing of it.
  const tried = (who: Actor) => go("update", { collection: "items", id, data: { n: 7 }, preview: true }, who).stillBroken.map((b: Data) => b.collection);
  assert.deepEqual([tried(clerk), tried(s.member("al", "all")).sort()], [["items"], ["caps", "items"]]);
  // Prepared changes are borne like any other. An import is not.
  const { change: prepared, problem } = go("prepare", { steps: [{ op: "update", collection: "items", id, data: { n: 7 } }] });
  assert.equal(problem, undefined);
  assert.equal(go("release", { change: prepared }).stillBroken.length, 2);
});

test("the same sent twice is saved twice, and only its sender hears of it", () => {
  const s = open({
    name: "W",
    collections: { sales: { fields: { item: { type: "text" }, n: { type: "number" } } }, logs: { fields: { text: { type: "text" } } } },
    actions: {
      sell: { input: { item: { type: "text" } }, steps: [{ create: "sales", set: { item: "=input.item" } }] },
      count: { on: "sales", steps: [{ set: { n: "=coalesce(target.n, 0) + 1" } }] },
      big: { input: { item: { type: "text" } }, ask: true, steps: [{ create: "sales", set: { item: "=input.item" } }] },
    },
    roles: { clerk: { undo: true, can: { sales: true }, run: { sell: true, count: true, big: true } }, public: { can: { logs: { create: true } }, run: { sell: true } } },
  });
  const clerk = s.member("cleo", "clerk");
  const go = (op: string, input: Data, who: Actor = clerk) => s.do(who, op, input) as any;
  const pen = { collection: "sales", data: { item: "pen", n: 1 } };
  const first = go("create", pen);
  assert.equal(first.alike, undefined);
  const second = go("create", { collection: "sales", data: { n: 1, item: "pen" } });
  assert.deepEqual([second.alike, go("find", { collection: "sales" }).records.length], [{ change: first.change, at: s.clock.now.toISOString() }, 2]);
  assert.equal(go("create", { ...pen, data: { item: "pen", n: 2 } }).alike, undefined, "not the same");
  assert.equal(go("create", pen, owner).alike, undefined, "somebody else");
  // What was taken back is not there twice.
  go("undo", { change: second.change });
  go("undo", { change: first.change });
  const third = go("create", pen);
  assert.equal(third.alike, undefined);
  // The same call again is not another one.
  const once = go("create", { collection: "sales", data: { item: "cup" }, requestId: "r1" });
  assert.deepEqual(go("create", { collection: "sales", data: { item: "cup" }, requestId: "r1" }), once);
  assert.equal(go("create", { collection: "sales", data: { item: "cup" }, requestId: "r2" }).alike.change, once.change);
  // An action counts if it makes a record. One that adds up may well run again.
  const sold = go("sell", { item: "ink" });
  assert.equal(go("sell", { item: "ink" }).alike.change, sold.change);
  const { id } = third.record;
  go("count", { id });
  assert.equal(go("count", { id }).alike, undefined);
  assert.equal(go("sell", { item: "ink" }, PUBLIC).alike, undefined);
  assert.equal(go("sell", { item: "ink" }, PUBLIC).alike, undefined);
  // Also what a person approved.
  const asked = go("big", { item: "tv" });
  go("decide", { change: asked.change, approve: true }, owner);
  const again = go("big", { item: "tv" });
  assert.equal(again.state, "waiting");
  assert.equal(go("decide", { change: again.change, approve: true }, owner).state, "done");
  s.advance(601_000);
  assert.equal(go("create", pen).alike, undefined, "long ago");
  assert.ok(s.db.all("SELECT count(*) n FROM journal WHERE said IS NOT NULL")[0]!.n);
  assert.ok(!JSON.stringify(go("changes", {}, owner)).includes("said"));
  // What is erased cannot be guessed from what is left of it.
  go("delete", { collection: "sales", id });
  go("purge", { collection: "sales", id }, owner);
  assert.equal(s.db.all("SELECT count(*) n FROM journal WHERE said IS NOT NULL AND tx = ?", third.change)[0]!.n, 0);
});
