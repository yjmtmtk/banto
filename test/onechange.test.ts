import assert from "node:assert/strict";
import { test } from "node:test";
import { callAndWait } from "../src/ops.ts";
import type { Blobs } from "../src/store.ts";
import type { Actor, Data } from "../src/types.ts";
import { as, banto, open, owner, refuses } from "./helpers.ts";

/** A change is one per record, however many steps wrote it. Whatever tells of it goes by that. */
const shop = {
  name: "Shop",
  collections: {
    notes: { fields: { text: { type: "text", required: true }, state: { type: "text" }, seen: { type: "number" } } },
    log: { fields: { line: { type: "text" } } },
    counters: { fields: { n: { type: "number", default: 0 } } },
  },
  actions: {
    twice: { on: "notes", steps: [{ set: { state: "a" } }, { set: { state: "b" } }] },
    mark: { on: "notes", steps: [{ set: { state: "marked" } }] },
    write: { on: "notes", input: { from: { type: "text" } }, steps: [{ create: "log", set: { line: "=input.from & '>' & target.state" } }] },
    bye: { input: { note: { type: "text" } }, steps: [{ create: "log", set: { line: "=input.note" } }] },
    passing: { on: "notes", steps: [{ create: "log", as: "l", set: { line: "gone" } }, { delete: "log", where: "id == l.id" }, { set: { state: "done" } }] },
    count: { steps: [{ update: "counters", where: "true", set: { n: "=n + 1" } }] },
  },
  hooks: { out: { on: ["notes.create", "notes.update", "log.create", "log.delete"], url: "https://example.com/hook" } },
};
const lines = (s: ReturnType<typeof open>) => (s.do(owner, "find", { collection: "log", sort: "createdAt" }).records as Data[]).map((r) => r.line);
const note = (s: ReturnType<typeof open>) => s.do(owner, "create", { collection: "notes", data: { text: "x" } }).record.id as string;

test("a record written twice in one change is one change in the preview, the journal, the messages and the version", () => {
  const s = open(shop);
  const id = note(s);
  const shown = s.do(banto, "twice", { id, preview: true }).changes as Data[];
  assert.equal(shown.length, 1);
  assert.match(JSON.stringify(shown), /"b"/);
  assert.doesNotMatch(JSON.stringify(shown), /"a"/);
  const { change: tx } = s.do(banto, "twice", { id });
  assert.equal(s.db.all("SELECT 1 FROM journal WHERE tx = ?", tx).length, 1);
  assert.equal(s.do(owner, "get", { collection: "notes", id }).record.version, 2);
  assert.equal(s.db.all("SELECT 1 FROM outbox").length, 2, "one for each change");
  s.do(owner, "undo", { change: tx });
  assert.equal(s.do(owner, "get", { collection: "notes", id }).record.state, null);
});

test("what comes and goes within one change was never there", () => {
  const s = open(shop);
  const id = note(s);
  const { change: tx } = s.do(owner, "passing", { id });
  assert.deepEqual(s.db.all("SELECT collection FROM journal WHERE tx = ?", tx).map((r) => r.collection), ["notes"]);
  assert.equal(s.db.all("SELECT 1 FROM c_log").length, 0);
});

test("when hears of what another one wrote to a record just made, as an update from how it was made", () => {
  const s = open({ ...shop, when: {
    a_mark: { on: "notes.create", run: "mark" },
    b_write: { on: "notes.update", if: "before.state == null and state == 'marked'", run: "write", input: { from: "=coalesce(before.state, 'new')" } },
  } });
  note(s);
  assert.deepEqual(lines(s), ["new>marked"]);
});

test("when on delete knows the record, its id included", () => {
  const s = open({ ...shop, when: { gone: { on: "notes.delete", run: "bye", input: { note: "=id & ' ' & text" } } } });
  const id = note(s);
  s.do(owner, "delete", { collection: "notes", id });
  assert.deepEqual(lines(s), [`${id} x`]);
});

test("an import with hooks can be taken back with all it set off, also what several rows wrote", async () => {
  const s = open({ ...shop, when: { a: { on: "notes.create", run: "mark" }, b: { on: "notes.create", run: "count" } } });
  const counter = s.do(owner, "create", { collection: "counters", data: {} }).record.id as string;
  const bytes = new TextEncoder().encode(`text\n${Array.from({ length: 450 }, (_, i) => `n${i}`).join("\n")}`);
  s.workspace.shelf.places = [{ name: "own", get: async () => bytes } as unknown as Blobs];
  s.workspace.shelf.add(banto, { id: "file_1", name: "a.csv", type: "text/csv", size: bytes.byteLength }, "own");
  const go = (op: string, input: Data) => callAndWait(s.workspace, banto, op, input) as Promise<Data>;
  const count = () => s.do(owner, "get", { collection: "counters", id: counter }).record.n;
  const done = await go("import_csv", { file: "file_1", collection: "notes", hooks: true });
  assert.deepEqual([done.state, done.created, count()], ["done", 450, 450]);
  const back = await go("undo", { change: done.change });
  assert.deepEqual([back.state, back.returned, count()], ["done", 451, 0]);
  assert.equal(s.do(owner, "summarize", { collection: "notes" }).rows[0].count, 0);
  const again = await go("undo", { change: back.change });
  assert.deepEqual([again.state, count()], ["done", 450]);
});

test("a request from before one record was one change still goes through", () => {
  const s = open({ ...shop, actions: { ...shop.actions, twice: { ...shop.actions.twice, ask: true } } });
  const id = note(s);
  const ask = s.do(banto, "twice", { id });
  const [row] = s.db.all("SELECT basis FROM changes WHERE id = ?", ask.change) as { basis: string }[];
  const basis = JSON.parse(row!.basis) as { entries: Data[] };
  const [only] = basis.entries as [Data];
  const between = { ...(only.after as Data), state: "a" };
  basis.entries = [{ ...only, after: between }, { ...only, before: between, version: Number(only.version) + 1 }];
  s.db.all("UPDATE changes SET basis = ? WHERE id = ?", JSON.stringify(basis), ask.change);
  s.do(owner, "decide", { change: ask.change, approve: true });
  assert.equal(s.do(owner, "get", { collection: "notes", id }).record.state, "b");
});

test("decimals come out as on paper", () => {
  const n = { type: "number" };
  const s = open({ name: "x", collections: {
    bills: { fields: { total: n, paid: { type: "rollup", from: "payments", via: "bill", op: "sum", field: "amount" }, left: { type: "formula", expr: "total - paid" }, tax: { type: "formula", expr: "paid * 1.1" },
      rate: { type: "formula", expr: "total * 0.00000000012" }, none: n, empty: { type: "formula", expr: "total + none" }, rest: { type: "formula", expr: "total * 10 % 3" } },
      rules: [{ check: "paid <= total", message: "Too much" }] },
    payments: { fields: { bill: { type: "ref", to: "bills" }, amount: n } },
  } });
  const pay = (total: number, ...amounts: number[]) => {
    const bill = s.do(owner, "create", { collection: "bills", data: { total } }).record.id;
    for (const amount of amounts) s.do(owner, "create", { collection: "payments", data: { bill, amount } });
    const { paid, left, tax, rate, empty, rest } = s.do(owner, "get", { collection: "bills", id: bill }).record;
    return { paid, left, tax, rate, empty, rest };
  };
  assert.deepEqual(pay(0.3, 0.1, 0.2), { paid: 0.3, left: 0, tax: 0.33, rate: 3.6e-11, empty: null, rest: 0 });
  assert.deepEqual(pay(935.3, 0.1, 0.2, 935), { paid: 935.3, left: 0, tax: 1028.83, rate: 1.12236e-7, empty: null, rest: 2 });
  assert.equal(pay(12345678.3, 12345678.2).left, 0.1);
  assert.deepEqual(s.do(owner, "summarize", { collection: "payments", where: "amount < 1000", measures: { sum: "sum(amount)", more: "sum(amount * 1.1)", mean: "avg(amount)" } }).rows, [{ sum: 935.6, more: 1029.16, mean: 187.12 }]);
});

test("a blueprint that could never keep a record is not taken, and a search without text finds nothing", () => {
  const days = { fields: { d: { type: "date" }, n: { type: "number" } } };
  refuses("invalid", () => open({ name: "x", collections: { days: { ...days, noOverlap: [{ from: "d", to: "d", message: "full" }] } } }));
  const s = open({ name: "x", collections: { days } });
  s.do(owner, "create", { collection: "days", data: { d: "2027-01-01", n: 1 } });
  assert.deepEqual(s.do(owner, "find", { collection: "days", search: "x" }).records, []);
});

test("another order of names is a change, and plan says who sees a new field", () => {
  const s = open({ ...shop, roles: { staff: { label: "Staff", can: { notes: { read: { where: "state == 'open'" } }, log: { read: { fields: ["line"] } } } }, boss: { can: { notes: "read" } } } });
  const { blueprint } = s.do(owner, "blueprint") as { blueprint: Data & { actions: Record<string, Data>; when?: Data } };
  const turned = structuredClone(blueprint);
  turned.actions = Object.fromEntries(Object.entries(turned.actions).reverse());
  assert.deepEqual(s.do(owner, "plan", { blueprint: turned }).changes.map((c: Data) => c.path), ["actions"]);
  const input = { a: { type: "text" }, b: { type: "text" } };
  s.do(owner, "apply", { patch: { actions: { form: { input, steps: [{ create: "log", set: { line: "=input.a" } }] } } } });
  const other = structuredClone(s.do(owner, "blueprint").blueprint) as typeof blueprint;
  other.actions.form!.input = { b: input.b, a: input.a };
  s.do(owner, "apply", { blueprint: other });
  assert.deepEqual(Object.keys(s.do(owner, "blueprint").blueprint.actions.form.input), ["b", "a"]);
  const more = { collections: { notes: { fields: { secret: { type: "text" } } }, log: { fields: { more: { type: "text" } } } } };
  const plan = s.do(owner, "plan", { patch: more });
  assert.deepEqual(plan.notShown, { "notes.secret": ["staff", "boss"], "log.more": ["staff"] });
  assert.ok(!plan.notes?.some((n: string) => /will see/.test(n)));
  // Whoever sends all of it with true shows what is new.
  const whole = structuredClone(s.do(owner, "blueprint").blueprint);
  whole.collections.notes.fields.secret = { type: "text" };
  whole.roles.boss.can.notes = "read";
  assert.ok(s.do(owner, "plan", { blueprint: whole }).notes.some((n: string) => n.startsWith("boss will see the new field notes.secret")));
});

test("records written together stay in the order they were written", () => {
  const s = open(shop);
  const records = Array.from({ length: 60 }, (_, i) => ({ text: `${i}` }));
  s.do(owner, "create", { collection: "notes", records });
  assert.deepEqual((s.do(owner, "find", { collection: "notes", sort: "createdAt", limit: 100 }).records as Data[]).map((r) => r.text), records.map((r) => r.text));
});

test("a moved workspace finds words as before", () => {
  const from = open({ name: "x", collections: { p: { search: true, fields: { t: { type: "text" } } } } });
  from.do(owner, "create", { collection: "p", data: { t: "番頭さん" } });
  const tables = Object.fromEntries((from.do(owner, "dump").tables as string[]).map((table) => [table, from.do(owner, "dump", { table }).rows]));
  const to = open();
  to.do(owner, "load", { tables });
  const found = () => to.do(owner, "find", { collection: "p", search: "番頭" }).records.length;
  assert.equal(found(), 1);
  to.workspace.tick();
  assert.equal(found(), 1);
});

test("plan counts the records whose next change would be refused, as well as values of another kind", () => {
  const s = open({ name: "x", collections: { p: { fields: { t: { type: "text" }, a: { type: "date" }, b: { type: "date" }, z: { type: "number" } } } } });
  for (const _ of [1, 2]) s.do(owner, "create", { collection: "p", data: { t: "x", a: "2027-01-01", b: "2027-01-05", z: -1 } });
  const misfits = (p: Data) => {
    const planned = s.do(owner, "plan", { patch: { collections: { p } } }).misfits as Data[];
    assert.deepEqual(s.do(owner, "apply", { patch: { collections: { p } }, preview: true }).misfits ?? planned, planned);
    return planned.map((m) => [m.problem, m.count]);
  };
  assert.deepEqual(misfits({ rules: [{ check: "z >= 0", message: "Below zero" }] }), [["Below zero", 2]]);
  assert.deepEqual(misfits({ noOverlap: [{ from: "a", to: "b", message: "Taken" }] }), [["Taken", 2]]);
  assert.deepEqual(misfits({ noOverlap: [{ from: "a", to: "b", max: 2, message: "Taken" }] }), []);
  assert.equal(misfits({ fields: { t: { type: "text", unique: true } } })[0]![1], 2);
  assert.deepEqual(misfits({ fields: { t: { type: "number" } } }).map(([, count]) => count), [2]);
  assert.deepEqual(misfits({ label: "Things" }), []);
  assert.equal(s.do(owner, "blueprint").revision, 1, "nothing of it stays");
});

test("every argument is held against its whole shape", () => {
  const s = open(shop);
  for (const [op, input] of [["files", { limit: 0 }], ["files", { limit: -1 }], ["summarize", { collection: "notes", measures: {} }], ["summarize", { collection: "notes", measures: { a: 1 } }], ["find", { collection: "notes", as: {} }],
    ["plan", { patch: {}, rename: { "notes.text": {} } }], ["plan", { patch: { collections: { notes: 1.5 } } }], ["plan", { patch: { collections: { notes: { fields: "x" } } } }]] as [string, Data][]) refuses("invalid", () => s.do(owner, op, input));
});

test("whatever picks one record or lists several goes by the usual order of the collection", () => {
  const s = open({ name: "x", collections: { p: { sort: "-since", fields: { since: { type: "date" }, kind: { type: "text" } } }, log: { fields: { line: { type: "text" } } } }, actions: {
    look: { steps: [{ find: "p", where: "kind == 'a'", as: "x" }], answer: { since: "=x.since" } },
    make: { steps: [{ create: "p", as: "x", unless: "kind == 'a'", set: { kind: "a" } }], answer: { since: "=x.since" } },
    list: { steps: [{ tell: "owner", title: "Days", list: { from: "p", where: "kind == 'a'", line: "=since" } }] },
  } });
  for (const since of ["2027-01-02", "2027-01-03", "2027-01-01"]) s.do(owner, "create", { collection: "p", data: { since, kind: "a" } });
  assert.equal(s.do(owner, "look").answer.since, "2027-01-03");
  assert.equal(s.do(owner, "make").answer.since, "2027-01-03");
  assert.equal(s.do(owner, "list", { preview: true }).notices[0].text, "2027-01-03\n2027-01-02\n2027-01-01");
});

test("what the blueprint computes is the workspace's own: it says yes or no, does not count as asked for, and only a real circle is one", () => {
  const f = (expr: string) => ({ type: "formula", expr });
  const link = { type: "ref", to: "p" };
  const ups = Array.from({ length: 5 }, (_, i) => `up${i}`);
  const t = open({ name: "x", collections: { p: { fields: {
    name: { type: "text" }, n: { type: "number", default: 5 }, flag: { type: "boolean", default: true }, ...Object.fromEntries(ups.map((u) => [u, link])),
    deep: f(Array.from({ length: 5 }, (_, i) => ups.map((u) => `coalesce(${u}.n, ${i})`).join(" + ")).join(" + ")), more: f("deep + deep + deep"),
    a: f("if(n > 3, n > 4, false)"), b: f("flag"), c: f("coalesce(up0.flag, a)"), d: f("if(flag, 1, false)"), e: f("not b"),
  } } } });
  const id = t.do(owner, "create", { collection: "p", data: { name: "A" } }).record.id;
  const { a, b, c, d, e } = t.do(owner, "get", { collection: "p", id }).record;
  assert.deepEqual([a, b, c, d, e], [true, true, true, 1, false]);
  assert.deepEqual(t.do(owner, "summarize", { collection: "p", group: ["c"] }).rows, [{ c: true, count: 1 }]);
  assert.equal(t.do(owner, "find", { collection: "p", where: "more > 0", sort: "more" }).records.length, 1, "75 references are inside, and the caller asked for one field");
  refuses("invalid", () => t.do(owner, "find", { collection: "p", where: Array.from({ length: 61 }, () => "up0.n == 1").join(" or ") }), /too many references/);
  const plan = (fields: Data) => () => t.do(owner, "plan", { patch: { collections: { p: { fields } } } });
  const chain = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`s${i}`, f(i ? `s${i - 1} + 1` : "n")]));
  plan(chain(12))();
  assert.match(JSON.stringify(refuses("invalid", plan(chain(13))).details), /more than 12 computed fields inside each other/);
  assert.match(JSON.stringify(refuses("invalid", plan({ x: f("y + 1"), y: f("up0.x") })).details), /refers to itself \(It goes p\.x, p\.y, p\.x/);
});

test("a value that a new type would keep in another form is counted, because no condition finds it until it is written again", () => {
  const type = (d: string) => ({ name: "x", timezone: "Asia/Tokyo", collections: { p: { fields: { d: { type: d } } } } });
  for (const [from, to, value, where] of [["date", "datetime", "2027-02-21", "d == '2027-02-21'"], ["text", "datetime", "2027-02-21 08:30", "d == '2027-02-21 08:30'"], ["text", "number", "12", "d == 12"]] as const) {
    const t = open(type(from));
    const id = t.do(owner, "create", { collection: "p", data: { d: value } }).record.id;
    const { misfits } = t.do(owner, "apply", { blueprint: type(to) });
    assert.match(misfits[0].problem, /another form/);
    assert.equal(misfits[0].count, 1);
    t.do(owner, "update", { collection: "p", id, data: { d: value } });
    assert.equal(t.do(owner, "find", { collection: "p", where }).records.length, 1);
    assert.deepEqual(t.do(owner, "apply", { patch: { collections: { p: { label: "P" } } } }).misfits, []);
  }
});

test("what AIs kept writing works: not in, and sort in a step that looks up", () => {
  const t = open({ name: "x", collections: { prices: { fields: { since: { type: "date" }, price: { type: "number" } } } },
    actions: { now: { steps: [{ find: "prices", where: "price > 0", sort: "-since", as: "p" }], answer: { price: "=p.price" } } } });
  t.do(owner, "create", { collection: "prices", records: [{ since: "2027-01-01", price: 1 }, { since: "2027-03-01", price: 3 }, { since: "2027-02-01", price: 2 }] });
  assert.equal(t.do(owner, "now", {}).answer.price, 3);
  const prices = (where: string) => t.do(owner, "find", { collection: "prices", where, sort: "price" }).records.map((r: Data) => r.price);
  assert.deepEqual(prices("price not in [1, 2]"), [3]);
  assert.deepEqual(prices("price > 1 and price not in [2] or price == 1"), [1, 3]);
  assert.deepEqual(prices("not price in [1]"), [2, 3]);
  refuses("invalid", () => prices("price not 3"));
});

test("a visitor hears the message written for them, and nothing of the conditions behind it", () => {
  const t = open({ name: "x", collections: { s: { fields: { token: { type: "text" }, n: { type: "number", default: 1 }, limit: { type: "number", default: 5 } }, rules: [{ check: "n < limit * 2", message: "Too much" }] } },
    actions: {
      look: { input: { t: { type: "text" } }, steps: [{ find: "s", where: "token == input.t and limit > 3", as: "q", message: "Not known" }], answer: { n: "=q.n" } },
      bump: { on: "s", require: [{ check: "target.n < target.limit", message: "Full" }], steps: [{ set: { n: "=target.n + 5" } }] },
      over: { on: "s", steps: [{ set: { n: 99 } }] }, held: { on: "s", ask: "target.limit > 2", steps: [{ set: { n: 2 } }] },
    }, roles: { public: { run: { look: true, bump: true, over: true, held: true } } } });
  const visitor: Actor = { id: "public", name: "visitor", role: "public", kind: "public" };
  const id = t.do(owner, "create", { collection: "s", data: { token: "abc" } }).record.id;
  const heard = [refuses("refused", () => t.do(visitor, "look", { t: "x" }), /Not known/), refuses("refused", () => t.do(visitor, "over", { id }), /Too much/)].map((e) => e.toJSON());
  t.do(visitor, "bump", { id });
  heard.push(refuses("refused", () => t.do(visitor, "bump", { id }), /Full/).toJSON());
  const held = t.do(visitor, "held", { id });
  assert.deepEqual(Object.keys(held), ["change", "state", "message"], "it waits, and the condition is not told");
  assert.doesNotMatch(JSON.stringify([heard, held]), /limit|token|target/);
  assert.match(refuses("refused", () => t.do(owner, "bump", { id })).hint!, /target\.limit/, "whoever builds the workspace still hears it");
});

test("a preview shows what a record read through a reference does to the ones that read it", () => {
  const t = open({ name: "x", collections: { r: { fields: { v: { type: "number" }, prev: { type: "ref", to: "r" }, used: { type: "formula", expr: "v - prev.v" } } } } });
  const make = (data: Data) => t.do(owner, "create", { collection: "r", data }).record.id;
  const first = make({ v: 10 });
  const next = make({ v: 25, prev: first });
  assert.deepEqual(t.do(owner, "update", { collection: "r", id: first, data: { v: 9 }, preview: true }).computed, [{ collection: "r", record: next, before: { used: 15 }, after: { used: 16 } }]);
});

test("what ends as it was is no change: nobody is asked, nothing is set off, and the version stays", () => {
  const t = open({ name: "x", collections: { a: { fields: { n: { type: "number" }, c: { type: "boolean", default: true } }, ask: { update: "before.c" } }, log: { fields: { a: { type: "text" } } } },
    actions: { mark: { on: "a", steps: [{ create: "log", set: { a: "=target.id" } }] }, there_and_back: { on: "a", steps: [{ set: { n: "=target.n + 1" } }, { set: { n: "=target.n - 1" } }] } },
    when: { w: { on: "a.update", run: "mark" } }, roles: { clerk: { can: { a: { read: true, update: { ask: "n > 0" } } }, run: { there_and_back: true } } } });
  const { record } = t.do(owner, "create", { collection: "a", data: { n: 1 } });
  for (const [actor, op, input] of [[banto, "update", { collection: "a", id: record.id, data: { n: 1 } }], [banto, "there_and_back", { id: record.id }], [as("clerk"), "update", { collection: "a", id: record.id, data: { n: 1 } }], [as("clerk"), "there_and_back", { id: record.id }]] as const) {
    const done = t.do(actor, op, input);
    assert.equal(done.state, undefined, op);
    assert.equal(done.change, undefined, op);
    assert.deepEqual(done.record, record, op);
  }
  assert.equal(t.do(owner, "find", { collection: "log" }).records.length, 0);
  assert.equal(t.do(owner, "history", { collection: "a", id: record.id }).versions.length, 1);
  assert.ok(t.do(banto, "update", { collection: "a", id: record.id, data: { n: 2 } }).state === "waiting");
});

test("a record is called the same everywhere: by its own text, or by what it refers to, as far as the reader may read", () => {
  const t = open({ name: "x", collections: {
    people: { fields: { name: { type: "text" }, hidden: { type: "boolean", default: false } } }, bookings: { fields: { who: { type: "ref", to: "people" }, n: { type: "number" } } },
  }, roles: {
    all: { can: { bookings: "read", people: "read" }, journal: true }, some: { can: { bookings: true, people: { read: { where: "not hidden" } } }, journal: true },
    none: { can: { bookings: "read" }, journal: true }, blind: { can: { bookings: { read: { fields: ["n"] } }, people: "read" }, journal: true },
  } });
  const [ann, bob] = t.do(owner, "create", { collection: "people", records: [{ name: "Ann" }, { name: "Bob", hidden: true }] }).ids;
  t.do(owner, "create", { collection: "bookings", data: { who: ann, n: 1 } });
  t.do(owner, "create", { collection: "bookings", data: { who: bob, n: 2 } });
  const called = (actor: Actor) => t.do(actor, "changes", { state: "done", collection: "bookings" }).changes.map((e: Data) => (e.records as Data[])[0]!.title || "");
  assert.deepEqual(called(owner), ["Bob", "Ann"]);
  assert.deepEqual(called(as("all")), ["Bob", "Ann"]);
  assert.deepEqual(called(as("some")), ["", "Ann"], "not the name of someone the role may not see");
  for (const role of ["none", "blind"]) assert.deepEqual(called(as(role)), ["", ""]);
  assert.equal(t.do(as("some"), "create", { collection: "bookings", data: { who: ann }, preview: true }).changes[0].title, "Ann");
});

test("a role hears of importing only when it may send the file", () => {
  const t = open({ name: "x", collections: { a: { fields: { n: { type: "number" } } } }, roles: { no: { can: { a: true } }, yes: { can: { a: true }, upload: true } } });
  const refused = (role: string) => { try { t.do(as(role), "import_csv", { file: "file_x", collection: "a" }); return ""; } catch (e) { return (e as Error).message; } };
  assert.match(refused("no"), /cannot use import_csv/);
  assert.doesNotMatch(refused("yes"), /cannot use/);
});

test("fewer rooms than before leave what is booked alone, as long as it takes no more", () => {
  const t = open({ name: "x", collections: {
    kinds: { fields: { count: { type: "number" } } },
    stays: { fields: { kind: { type: "ref", to: "kinds" }, from: { type: "date" }, to: { type: "date" }, n: { type: "number", default: 1 }, state: { type: "text", default: "on" }, note: { type: "text" } },
      noOverlap: [{ by: ["kind"], from: "from", to: "to", where: "state == 'on'", max: "kind.count", amount: "n", message: "Full" }] },
  } });
  const kind = t.do(owner, "create", { collection: "kinds", data: { count: 4 } }).record.id;
  const data = { kind, from: "2027-01-01", to: "2027-01-05", n: 2 };
  const [a, b] = t.do(owner, "create", { collection: "stays", records: [data, data] }).ids;
  const off = t.do(owner, "create", { collection: "stays", data: { ...data, state: "off" } }).record.id;
  t.do(owner, "update", { collection: "kinds", id: kind, data: { count: 2 } });
  const set = (id: string, data: Data) => () => t.do(owner, "update", { collection: "stays", id, data });
  for (const change of [{ note: "late" }, { to: "2027-01-04" }, { n: 1 }]) set(a, change)();
  for (const change of [{ to: "2027-01-06" }, { n: 2 }, { n: 0 }, { from: "2026-12-31" }]) refuses("refused", set(a, change), /Full/);
  refuses("refused", set(off, { state: "on" }), /Full/);
  const { change: tx } = set(b, { state: "off" })();
  set(a, { n: 2 })();
  refuses("refused", () => t.do(owner, "undo", { change: tx }), /Full/);
  refuses("refused", () => t.do(owner, "create", { collection: "stays", data }), /Full/);
  const { misfits } = t.do(owner, "plan", { patch: { collections: { stays: { noOverlap: [{ by: ["kind"], from: "from", to: "to", max: 1, amount: "n", message: "Full" }] } } } });
  assert.equal(misfits[0].count, 3, "whoever changes the rule hears of those over it");
});

test("what a stricter Obanto would refuse today can still be moved", () => {
  const from = open({ name: "x", collections: { p: { fields: { from: { type: "date" }, to: { type: "date" } } } } });
  from.do(owner, "create", { collection: "p", data: { from: "2027-01-01" } });
  const tables = Object.fromEntries((from.do(owner, "dump").tables as string[]).map((table) => [table, from.do(owner, "dump", { table }).rows]));
  const change = (make: (bp: any) => void) => tables.blueprints!.map((row: Data) => { const bp = JSON.parse(row.body as string); make(bp); return { ...row, body: JSON.stringify(bp) }; });
  const to = open();
  refuses("invalid", () => to.do(owner, "load", { tables: { ...tables, blueprints: change((bp) => (bp.collections = { 'p" --': bp.collections.p })) } }), /no name/);
  to.do(owner, "load", { tables: { ...tables, blueprints: change((bp) => (bp.collections.p.noOverlap = [{ from: "from", to: "from" }])) } });
  assert.equal(to.do(owner, "find", { collection: "p" }).records.length, 1);
});

test("written and written back is as if nobody had touched it, also where what counts is read elsewhere", () => {
  const t = open({ name: "x", collections: {
    kinds: { fields: { count: { type: "number" }, open: { type: "boolean", default: true } } },
    stays: { fields: { kind: { type: "ref", to: "kinds" }, from: { type: "date" }, to: { type: "date" }, note: { type: "text" } },
      noOverlap: [{ by: ["kind"], from: "from", to: "to", where: "kind.open", max: "kind.count", message: "Full" }] },
  }, actions: { touch: { on: "stays", steps: [{ set: { note: "x" } }, { set: { note: "a" } }] } } });
  const kind = t.do(owner, "create", { collection: "kinds", data: { count: 2 } }).record.id;
  const data = { kind, from: "2027-01-01", to: "2027-01-05", note: "a" };
  const [id] = t.do(owner, "create", { collection: "stays", records: [data, data] }).ids;
  t.do(owner, "update", { collection: "kinds", id: kind, data: { count: 1 } });
  t.do(owner, "touch", { id });
  assert.equal(t.do(owner, "get", { collection: "stays", id }).record.version, 1);
});

test("a planned change is called by the whole record, and names nothing the reader has no part in", () => {
  const t = open({
    name: "x",
    collections: { people: { fields: { name: { type: "text" }, phone: { type: "text" }, pin: { type: "text" } } }, secrets: { fields: { t: { type: "text" } } } },
    actions: { both: { on: "people", steps: [{ set: { phone: "'1'" } }, { create: "secrets", set: { t: "'x'" } }] } },
    roles: { some: { can: { people: { read: { fields: ["name", "phone"] }, update: { fields: ["phone"] } } }, run: { both: true } }, blind: { can: { people: { read: { fields: ["phone"] }, update: { fields: ["phone"] } } } } },
  });
  const id = t.do(owner, "create", { collection: "people", data: { name: "Ann", phone: "2", pin: "9" } }).record.id;
  const update = { collection: "people", id, data: { phone: "090" }, preview: true };
  assert.equal(t.do(as("some"), "update", update).changes[0].title, "Ann");
  assert.equal(t.do(as("blind"), "update", update).changes[0].title, "090");
  const { changes } = t.do(as("some"), "both", { id, preview: true });
  assert.equal(JSON.stringify(changes).includes("secrets"), false);
  assert.equal(changes.length, 2);
});

test("what came and went meanwhile is no news", () => {
  const t = open({ name: "x", collections: { people: { fields: { name: { type: "text" } } } }, roles: {} });
  const ai = { ...as("banto", "owner", "agent"), connection: "a", work: "a" };
  t.workspace.team.catchUp(ai);
  const make = () => t.do(owner, "create", { collection: "people", data: { name: "Tom" } });
  const first = make();
  t.do(owner, "undo", { change: first.change });
  const second = make();
  const { changes } = t.workspace.team.catchUp(ai) as { changes: Data[] };
  assert.deepEqual(changes.map((c) => [c.op, (c.records as Data[]).map((r) => r.id)]), [["create", [second.record.id]]]);
});
