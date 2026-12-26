import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handle } from "../src/http.ts";
import { openLocal, serve } from "../src/node.ts";
import { call } from "../src/ops.ts";
import { clockChanges, DAY, HOUR, neverChanges, normalizeDateTime, offsetMinutes } from "../src/time.ts";
import { nextRun, passed } from "../src/schedule.ts";
import type { Data, Job } from "../src/types.ts";
import { as, banto, inUse, open, owner, refuses } from "./helpers.ts";


test("schedules: times of day, weekdays, month ends and the clocks changing", () => {
  const list = (job: Partial<Job>, from: string, zone: string, count: number) => {
    const found: string[] = [];
    for (let at = new Date(from); found.length < count; ) found.push((at = nextRun({ run: "x", ...job }, at, zone)).toISOString().slice(0, 16));
    return found;
  };
  const tokyo = "Asia/Tokyo";
  assert.deepEqual(list({ at: "09:00" }, "2026-12-23T00:00:00Z", tokyo, 2), ["2026-12-24T00:00", "2026-12-25T00:00"], "at the very time it goes to the next");
  assert.deepEqual(list({ at: ["18:00", "09:00"], days: "mon-fri" }, "2026-12-25T01:00:00Z", tokyo, 3), ["2026-12-25T09:00", "2026-12-28T00:00", "2026-12-28T09:00"]);
  assert.deepEqual(list({ at: "00:00", days: "last" }, "2027-01-01T00:00:00Z", "UTC", 3), ["2027-01-31T00:00", "2027-02-28T00:00", "2027-03-31T00:00"]);
  assert.deepEqual(list({ at: "00:00", days: "31" }, "2027-01-31T00:00:00Z", "UTC", 2), ["2027-02-28T00:00", "2027-03-31T00:00"], "a short month ends earlier");
  assert.deepEqual(list({ at: "12:00", days: ["2nd tue", "last fri"] }, "2027-01-01T00:00:00Z", "UTC", 3), ["2027-01-12T12:00", "2027-01-29T12:00", "2027-02-09T12:00"]);
  assert.deepEqual(list({ at: "00:00", days: "last weekday" }, "2027-01-01T00:00:00Z", "UTC", 5).map((d) => d.slice(5, 10)), ["01-29", "02-26", "03-31", "04-30", "05-31"]);
  assert.deepEqual(list({ at: "12:00", days: "04-01" }, "2027-04-01T12:00:00Z", "UTC", 1), ["2028-04-01T12:00"]);
  assert.deepEqual(list({ at: "12:00", days: "fri-mon" }, "2027-01-01T13:00:00Z", "UTC", 4).map((d) => d.slice(8, 10)), ["02", "03", "04", "08"]);
  // 2:30 does not exist on 14 March 2027 in New York, and comes twice on 7 November.
  assert.deepEqual(list({ at: "02:30" }, "2027-03-13T08:00:00Z", "America/New_York", 2).map((d) => d.slice(0, 10)), ["2027-03-14", "2027-03-15"]);
  assert.equal(list({ at: "01:30" }, "2027-11-06T12:00:00Z", "America/New_York", 2)[1]!.slice(0, 10), "2027-11-08", "once a day, also when an hour repeats");
  assert.deepEqual(list({ at: "00:00" }, "2027-09-04T12:00:00Z", "America/Santiago", 2), ["2027-09-05T04:00", "2027-09-06T03:00"], "a midnight that is skipped is the first moment of its day");
  assert.equal(normalizeDateTime("2027-03-14 02:30", "America/New_York"), "2027-03-14T07:30:00.000Z");
  assert.equal(normalizeDateTime("2027-11-07 01:30", "America/New_York"), "2027-11-07T05:30:00.000Z");
  assert.equal(normalizeDateTime("2027-10-31 00:30", "Europe/London"), "2027-10-30T23:30:00.000Z");
  assert.deepEqual([neverChanges("Asia/Tokyo"), neverChanges("UTC"), neverChanges("Africa/Casablanca"), neverChanges("Australia/Lord_Howe")], [true, true, false, false]);
  for (const zone of ["America/Santiago", "Australia/Lord_Howe", "Africa/Casablanca", "Europe/London"]) {
    const changes = clockChanges(zone);
    for (let at = Date.UTC(2020, 0, 1); at < Date.UTC(2030, 0, 1); at += 13 * DAY + 5 * HOUR) {
      const text = new Date(at).toISOString();
      assert.equal(changes.findLast((c) => c.since <= text)!.minutes, offsetMinutes(new Date(at), zone), `${zone} ${text}`);
      const day = text.slice(0, 10);
      assert.equal(new Date(Date.parse(day) - changes.findLast((c) => c.local <= day)!.minutes * 60_000).toISOString(), normalizeDateTime(day, zone), `${zone} ${day}`);
    }
  }
  assert.deepEqual(passed({ run: "x", at: "00:00", days: "1" }, new Date("2026-05-01"), new Date("2026-10-15"), "UTC"), { last: new Date("2026-10-01"), before: 5 });
  assert.deepEqual(passed({ run: "x", every: "1h" }, new Date("2026-05-01T00:00Z"), new Date("2026-05-01T05:30Z"), "UTC"), { last: new Date("2026-05-01T05:00Z"), before: 5 });
});

const club = (job: Data = {}, more: Data = {}) => ({
  name: "Club", timezone: "Asia/Tokyo",
  collections: {
    members: { fields: { name: { type: "text", required: true }, active: { type: "boolean", default: true } } },
    fees: { fields: { member: { type: "ref", to: "members", required: true }, month: { type: "text", required: true }, amount: { type: "number", required: true } } },
  },
  actions: { charge: { on: "members", input: { month: { type: "text", required: true } }, steps: [{ create: "fees", set: { member: "=target.id", month: "=input.month", amount: 3000 } }] } },
  jobs: { fees: { at: "09:00", days: "1", run: "charge", where: "active", input: { month: "=month(job.due)" }, ...job } },
  ...more,
});
const months = (t: ReturnType<typeof open>) => (t.do(owner, "find", { collection: "fees", sort: "month", limit: 500 }).records as Data[]).map((f) => f.month);
/** Runs all rounds that follow at once. */
const round = (t: ReturnType<typeof open>) => { do t.workspace.tick(); while (t.workspace.busy); };

test("jobs: run at their time, once for each record, and know when they were due", () => {
  const t = open(club(), "2026-12-23T00:00:00Z");
  t.do(owner, "create", { collection: "members", records: Array.from({ length: 450 }, (_, i) => ({ name: `m${i}`, active: i !== 7 })) });
  assert.equal(new Date(t.workspace.nextWake()!).toISOString(), "2027-01-01T00:00:00.000Z", "9 in the morning in Tokyo, and nothing before that");
  round(t);
  assert.equal(months(t).length, 0);
  t.clock.now = new Date("2027-01-01T00:00:02Z");
  round(t);
  assert.equal(t.do(owner, "summarize", { collection: "fees", group: ["month"], measures: { n: "count()" } }).rows[0].n, 449, "more than one round holds");
  round(t);
  assert.equal(t.do(owner, "summarize", { collection: "fees" }).rows[0].count, 449);
  assert.equal(t.do(banto, "messages").jobs[0].nextAt, "2027-02-01T00:00:00.000Z");
  assert.equal(t.do(banto, "catch_up").notes, undefined, "nothing to say when all is well");
});

test("jobs: what passed while nothing ran is made up for once, each time, or not at all", () => {
  const after = (missed?: string) => {
    const t = open(club(missed ? { missed } : {}), "2026-04-23T00:00:00Z");
    t.do(owner, "create", { collection: "members", data: { name: "a" } });
    t.clock.now = new Date("2026-10-15T00:00:00Z");
    round(t);
    return { t, months: months(t), notes: (t.do(banto, "catch_up").notes ?? []) as Data[] };
  };
  const once = after();
  assert.deepEqual(once.months, ["2026-10"]);
  assert.match(String(once.notes[0]!.text), /should have run 6 times from 2026-05-01 09:00 to .*ran once.*"each"/);
  assert.equal(once.t.do(banto, "messages").jobs[0].nextAt, "2026-11-01T00:00:00.000Z");
  const each = after("each");
  assert.deepEqual(each.months, ["2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10"]);
  assert.equal(each.notes.length, 1);
  assert.match(String(each.notes[0]!.text), /should have run 6 times from 2026-05-01 09:00 to 2026-10-01 09:00.*once for each/, "said once, with all of them");
  const late = after("2h");
  assert.deepEqual(late.months, [], "they said it need not");
  assert.match(String(late.notes[0]!.text), /should have run 6 times from 2026-05-01 09:00 to 2026-10-01 09:00.*did not run.*2h/);
  const some = after("20d");
  assert.deepEqual(some.months, ["2026-10"]);
  assert.match(String(some.notes[0]!.text), /should have run 6 times.*ran once, for 2026-10-01 09:00.*left out/, "the ones before are not passed over in silence");
  late.t.clock.now = new Date("2026-11-01T01:00:00Z");
  round(late.t);
  assert.deepEqual(late.t.workspace.db.all("SELECT count(*) n FROM c_fees")[0]!.n, 1, "an hour late is not too late");
});

test("jobs: a new schedule counts at once, the same one keeps its time, and one refusal is told once", () => {
  const t = open(club({ at: undefined, days: undefined, every: "1d" }), "2026-12-23T00:00:00Z");
  const next = () => t.do(banto, "messages").jobs[0].nextAt;
  assert.equal(next(), "2026-12-24T00:00:00.000Z");
  t.advance(HOUR);
  t.do(owner, "apply", { patch: { jobs: { fees: { where: "active == true" } } } });
  assert.equal(next(), "2026-12-24T00:00:00.000Z");
  t.do(owner, "apply", { patch: { jobs: { fees: { every: "2h" } } } });
  assert.equal(next(), "2026-12-23T03:00:00.000Z");
  t.do(owner, "apply", { patch: { collections: { fees: { rules: [{ check: "amount < 1000", message: "Too much" }] } } } });
  t.do(owner, "create", { collection: "members", records: [{ name: "a" }, { name: "b" }] });
  for (let i = 0; i < 3; i++) (t.advance(2 * HOUR), round(t));
  const notes = t.do(banto, "catch_up").notes;
  assert.equal(notes.length, 1);
  assert.match(notes[0].text, /fees for .* 2 of 2 did not go through: .*Too much/);
  t.do(owner, "apply", { patch: { collections: { fees: { rules: null } } } });
  t.advance(2 * HOUR);
  round(t);
  assert.equal(t.do(banto, "catch_up").notes, undefined, "the note goes when it works again");
  assert.equal(next(), "2026-12-23T11:00:00.000Z");
  refuses("invalid", () => t.do(owner, "apply", { patch: { jobs: { fees: { at: "09:00" } } } }));
  for (const bad of [{ days: "mon" }, { every: null, at: "9:00" }, { every: null, at: "09:00", days: "tues" }, { every: null, at: "09:00", days: "32" }, { missed: "never" }, { input: {} }, { input: { month: "=job.when" } }])
    refuses("invalid", () => t.do(owner, "apply", { patch: { jobs: { fees: { ...bad, ...("input" in bad ? { input: { month: null, ...bad.input } } : {}) } } } }));
});

test("jobs: a time when nothing worked is tried again, without doing twice what did work", () => {
  const t = open(club({ missed: "each" }, { collections: { ...club().collections, rates: { fields: { amount: { type: "number" } } } } }), "2026-12-23T00:00:00Z");
  /** Without the one that says that two months are caught up. */
  const notes = () => ((t.do(banto, "catch_up").notes ?? []) as Data[]).map((n) => String(n.text)).filter((text) => !text.includes("once for each"));
  const [a] = t.do(owner, "create", { collection: "members", records: [{ name: "a" }, { name: "b" }] }).ids;
  const rule = (check: string | null) => t.do(owner, "apply", { patch: { collections: { fees: { rules: check && [{ check, message: "No rate yet" }] } } } });
  rule("amount < 1000");
  t.clock.now = new Date("2027-02-02T00:00:00Z");
  round(t);
  assert.match(notes()[0]!, /fees for 2027-01-01 09:00 did not work and is tried again at 2027-02-02 09:01.*No rate yet/);
  // Only one of the two is refused now, which is everyday life: the next month follows, and nobody pays twice.
  rule(`member != '${a}'`);
  t.advance(60_000);
  round(t);
  assert.deepEqual(months(t), ["2027-01", "2027-02"]);
  assert.match(notes()[0]!, /1 of 2 did not go through/);
  refuses("not_found", () => t.do(banto, "retry", { id: "fees" }));

  // Not the fault of a record: held for as long as it takes, and the part that worked is not repeated.
  rule(null);
  t.do(owner, "apply", { patch: { actions: { charge: { steps: [{ create: "fees", set: { member: "=target.id", month: "=input.month", amount: "=if(target.name == 'b' and input.month == '2027-03', null, 1)" } }] } } } });
  t.clock.now = new Date("2027-03-01T00:00:00Z");
  round(t);
  assert.equal(months(t).filter((m) => m === "2027-03").length, 1);
  for (let i = 0; i < 12; i++) (t.advance(7 * HOUR), round(t));
  assert.equal(months(t).filter((m) => m === "2027-03").length, 1);
  t.do(owner, "apply", { patch: { actions: { charge: { steps: [{ create: "fees", set: { member: "=target.id", month: "=input.month", amount: 2 } }] } } } });
  t.do(banto, "retry", { id: "fees" });
  round(t);
  assert.equal(months(t).filter((m) => m === "2027-03").length, 2);
  assert.deepEqual(notes(), []);
  assert.equal(t.do(banto, "messages").jobs[0].nextAt, "2027-04-01T00:00:00.000Z");
});

test("jobs: figures say when work that was due has not run yet", () => {
  const t = open(club(), "2026-12-23T00:00:00Z");
  t.do(owner, "create", { collection: "members", data: { name: "a" } });
  assert.equal(t.do(banto, "summarize", { collection: "fees" }).overdue, undefined);
  t.clock.now = new Date("2027-01-01T00:02:00Z");
  assert.match(t.do(banto, "summarize", { collection: "fees" }).overdue, /\(fees\)/);
  round(t);
  assert.deepEqual(t.do(banto, "summarize", { collection: "fees" }), { rows: [{ count: 1 }] });
});

test("jobs: what was due while nothing ran is done before the first answer", async () => {
  const folder = mkdtempSync(join(tmpdir(), "obanto-late-"));
  const local = openLocal(folder, true);
  call(local.workspace, owner, "apply", { blueprint: club() });
  call(local.workspace, owner, "create", { collection: "members", records: Array.from({ length: 450 }, () => ({ name: "a" })) });
  local.workspace.db.all("UPDATE jobs SET own_at = '2026-01-01T00:00:00.000Z'");
  const { stop } = await serve(local, { port: 0 });
  assert.deepEqual(call(local.workspace, owner, "summarize", { collection: "fees" }), { rows: [{ count: 450 }] });
  await stop();
});

test("computed fields: however many there are, a blueprint that was accepted can be read", () => {
  const sums = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`c${i}`, { type: "formula", expr: `owner.n + round(floor(round(n * 1.123456 + n * 2.123456 + n * 3.123456 + n * ${i}.55555))) + len(month(add(coalesce(day, today()), 1, 'months')))` }]));
  const t = open({ name: "a", collections: { p: { fields: { n: { type: "number" }, day: { type: "date" }, owner: { type: "ref", to: "p" }, ...sums } } } });
  t.do(owner, "create", { collection: "p", data: { n: 1 } });
  assert.equal(t.do(banto, "find", { collection: "p", where: "c1 == null or c2 > 0", sort: "c3" }).records.length, 1);
  refuses("invalid", () => t.do(banto, "find", { collection: "p", where: Array(61).fill("owner.n == 1").join(" or ") }), /too many/);
  // Each fits by itself, but a record needs them all.
  const heavy = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`h${i}`, { type: "formula", expr: Array.from({ length: 14 }, (_, k) => `floor(owner.n * ${i}.${k + 1})`).join(" + ") }]));
  refuses("invalid", () => t.do(owner, "apply", { patch: { collections: { p: { fields: heavy } } } }), /blueprint has/);
});

test("jobs: an action that asks waits for a person, is not asked twice, and a no is respected", () => {
  const t = open(club({ at: undefined, days: undefined, every: "1h" }));
  t.do(owner, "apply", { patch: { actions: { charge: { ask: true } } } });
  const [a, b] = t.do(owner, "create", { collection: "members", records: [{ name: "a" }, { name: "b" }] }).ids;
  for (let i = 0; i < 3; i++) (t.advance(HOUR), round(t));
  const asks = t.do(owner, "changes", { state: "waiting" }).changes as Data[];
  assert.equal(asks.length, 2);
  assert.equal(months(t).length, 0);
  const of = (id: string) => (t.db.all("SELECT id FROM changes WHERE steps->>'$[0].input.id' = ?", id)[0]!.id as string);
  assert.equal(t.do(owner, "decide", { change: of(a), approve: true }).state, "done");
  assert.equal(months(t).length, 1);
  t.do(owner, "decide", { change: of(b), approve: false });
  t.do(owner, "update", { collection: "members", id: a, data: { active: false } });
  t.advance(HOUR);
  round(t);
  assert.equal(t.db.all("SELECT 1 FROM changes WHERE state = 'waiting'").length, 0, "nobody is asked again about the same thing");
  t.do(owner, "update", { collection: "members", id: b, data: { name: "B" } });
  t.advance(HOUR);
  round(t);
  assert.equal(t.db.all("SELECT 1 FROM changes WHERE state = 'waiting'").length, 1, "now it is another thing");
});

const stock = (when: Data, more: Data = {}) => ({
  name: "Stock",
  collections: {
    products: { fields: { name: { type: "text" }, stock: { type: "number", default: 10, min: 0 }, note: { type: "text" } } },
    orders: { fields: { product: { type: "ref", to: "products" }, qty: { type: "number" }, by: { type: "text" } } },
  },
  actions: {
    order: { on: "products", input: { qty: { type: "number", required: true } }, steps: [{ create: "orders", set: { product: "=target.id", qty: "=input.qty", by: "=actor.id" } }] },
    mark: { on: "products", steps: [{ set: { note: "=coalesce(note, '') & 'x'" } }] },
    copy: { on: "products", steps: [{ create: "products", set: { name: "=target.name" } }] },
    log: { input: { text: { type: "text" } }, steps: [{ create: "orders", set: { by: "=input.text" } }] },
    ...((more.actions as Data) ?? {}),
  },
  roles: { seller: { can: { products: true } } },
  when,
});
const low = { on: "products.update", if: "before.stock >= 5 and stock < 5", run: "order", input: { qty: "=20 - stock" } };

test("that a change reaches what somebody may not read is said once, not how many there are", () => {
  const t = open({ name: "x", collections: { a: { fields: { n: { type: "text" } } }, h: { fields: { of: { type: "ref", to: "a" }, z: { type: "number" } } } },
    actions: { go: { on: "a", steps: [{ update: "h", where: "of == target.id", set: { z: "=z + 1" } }, { set: { n: "done" } }] } }, roles: { staff: { can: { a: "read" }, run: { go: true } } } });
  const id = t.do(owner, "create", { collection: "a", data: { n: "x" } }).record.id;
  for (let i = 0; i < 4; i++) t.do(owner, "create", { collection: "h", data: { of: id, z: i } });
  const { changes } = t.do(as("staff"), "go", { id, preview: true });
  assert.deepEqual(changes.map((c: Data) => [c.collection, c.kind]), [[undefined, "update"], ["a", "update"]]);
  assert.equal(t.do(owner, "go", { id, preview: true }).changes.length, 5);
});

test("when: runs with the change, is taken back with it, and stops it when it cannot run", () => {
  const t = open(stock({ low }));
  const seller = as("seller");
  const id = t.do(owner, "create", { collection: "products", data: { name: "A" } }).record.id;
  const set = (stock: number, extra: Data = {}) => t.do(seller, "update", { collection: "products", id, data: { stock }, ...extra });
  const orders = () => t.do(owner, "find", { collection: "orders" }).records as Data[];
  assert.equal(set(6).alsoRan, undefined);
  assert.deepEqual(set(3, { preview: true }).changes[1], { kind: "create", before: null, after: null }, "a role hears no more of it than it may read");
  assert.equal(orders().length, 0);
  const done = set(3);
  assert.deepEqual(done.alsoRan, ["low"]);
  assert.deepEqual(orders().map((o) => [o.product, o.qty, o.by]), [[id, 17, "seller"]], "the role itself may not make orders");
  set(2);
  assert.equal(orders().length, 1, "only when it falls below");
  t.do(owner, "undo", { change: t.db.all("SELECT tx FROM journal ORDER BY seq DESC LIMIT 1")[0]!.tx });
  t.do(owner, "undo", { change: done.change });
  assert.equal(orders().length, 0);
  assert.equal(t.do(owner, "get", { collection: "products", id }).record.stock, 6, "and the undo sets nothing off");
  t.do(owner, "apply", { patch: { collections: { orders: { rules: [{ check: "qty < 5", message: "Too many" }] } } } });
  refuses("refused", () => set(1), /Too many/);
  assert.equal(t.do(owner, "get", { collection: "products", id }).record.stock, 6);
});

test("when: circles end, new records without end are refused, deletions and other records work", () => {
  const mark = (on: string) => ({ on, run: "mark" });
  const t = open(stock({ a: mark("products.update"), b: { ...mark("products.update"), if: "contains(note, 'x')" } }));
  const id = t.do(owner, "create", { collection: "products", data: { name: "A" } }).record.id;
  const done = t.do(owner, "update", { collection: "products", id, data: { name: "B" } });
  assert.deepEqual(done.alsoRan, ["a", "b"]);
  assert.equal(t.do(owner, "get", { collection: "products", id }).record.note, "xx", "each once");
  t.do(owner, "apply", { patch: { when: { a: { on: "products.create", run: "copy" }, b: null } } });
  refuses("refused", () => t.do(owner, "create", { collection: "products", data: { name: "C" } }), /more than 10 times in a row/);
  assert.equal(t.do(owner, "summarize", { collection: "products" }).rows[0].count, 1);
  t.do(owner, "apply", { patch: { when: { a: { on: "products.delete", run: "log", input: { text: "='gone: ' & name & before.stock" } } } } });
  t.do(owner, "delete", { collection: "products", id });
  assert.equal(t.do(owner, "find", { collection: "orders" }).records[0].by, "gone: B10");
  refuses("invalid", () => t.do(owner, "apply", { patch: { when: { a: { on: "products.delete", run: "mark", input: null } } } }));
  refuses("invalid", () => t.do(owner, "apply", { patch: { when: { a: { on: "orders.create", run: "mark", input: null } } } }));
  t.do(owner, "apply", { patch: { when: { a: { on: "orders.create", if: "product != null", run: "mark", id: "=product", input: null } } } });
  const p = t.do(owner, "create", { collection: "products", data: { name: "D" } }).record.id;
  t.do(owner, "create", { collection: "orders", data: { product: p } });
  assert.equal(t.do(owner, "get", { collection: "products", id: p }).record.note, "x");
});

test("when: a confirmation of the action holds the whole change", () => {
  const t = open(stock({ low }));
  t.do(owner, "apply", { patch: { actions: { order: { ask: "input.qty > 15" } } } });
  const id = t.do(owner, "create", { collection: "products", data: { name: "A" } }).record.id;
  const asked = t.do(banto, "update", { collection: "products", id, data: { stock: 1 } });
  assert.ok(asked);
  assert.equal(t.do(owner, "get", { collection: "products", id }).record.stock, 10);
  t.do(owner, "decide", { change: asked.change, approve: true });
  assert.equal(t.do(owner, "find", { collection: "orders" }).records[0].qty, 19);
  assert.equal(t.do(owner, "get", { collection: "products", id }).record.stock, 1);
});

const pay = {
  name: "Pay",
  collections: { bookings: { fields: { code: { type: "text" }, paid: { type: "number", default: 0 }, times: { type: "number", default: 0 } } } },
  actions: {
    paid: { on: "bookings", input: { amount: { type: "number", required: true } }, steps: [{ set: { paid: "=input.amount", times: "=times + 1" } }] },
    hear: { input: { text: { type: "text" } }, steps: [{ create: "bookings", set: { code: "=input.text" } }] },
  },
  inbox: {
    stripe: { verify: "stripe", secret: "$STRIPE_SECRET", if: "type == 'payment.succeeded'", run: "paid", id: "=data.object.metadata.booking", input: { amount: "=data.object.amount / 100" } },
    line: { verify: "line", secret: "$LINE_SECRET", if: "type == 'message'", run: "hear", input: { text: "=message.text & ' to ' & sent.destination" } },
    github: { verify: "github", secret: "$GITHUB_SECRET", run: "hear", input: { text: "=commits.0.id" } },
    slack: { verify: "slack", secret: "$SLACK_SECRET", run: "hear", input: { text: "=event.text" } },
    other: { verify: "obanto", secret: "$OTHER_SECRET", run: "hear", input: { text: "=a" } },
    standard: { verify: "standard", secret: "$STANDARD_SECRET", run: "hear", input: { text: "=a" } },
    own: { verify: { header: "X-Token", token: true }, secret: "$OWN_SECRET", once: "n", run: "hear", input: { text: "=n" } },
  },
};
const secrets = { STRIPE_SECRET: "whsec_a", LINE_SECRET: "line", GITHUB_SECRET: "gh", SLACK_SECRET: "sl", OTHER_SECRET: "bt", STANDARD_SECRET: `whsec_${Buffer.from("standard").toString("base64")}`, OWN_SECRET: "open sesame" };

test("inbox: only what is genuine comes in, once, and what cannot be dealt with is kept and tried again", async () => {
  const t = open(pay);
  const post = async (name: string, body: string, headers: Record<string, string>) => {
    const answer = await handle(new Request(`http://localhost/inbox/${name}`, { method: "POST", body, headers: { "Content-Type": "application/json", ...headers } }), { workspace: t.workspace, blobs: null, secrets });
    return { status: answer.status, body: (await answer.json()) as Data };
  };
  const mac = (key: string | Buffer, text: string, form: "hex" | "base64" = "hex") => createHmac("sha256", key).update(text).digest(form);
  const seconds = () => Math.floor(t.clock.now.getTime() / 1000);
  const stripe = (body: string, at = seconds(), key = "whsec_a") => post("stripe", body, { "Stripe-Signature": `t=${at},v1=${"0".repeat(64)},v1=${mac(key, `${at}.${body}`)},v0=1,secret=whsec_*` });
  const booking = (id: string) => t.do(owner, "get", { collection: "bookings", id }).record;
  const id = t.do(owner, "create", { collection: "bookings", data: { code: "a" } }).record.id;
  const event = (n: string, booking: string, type = "payment.succeeded") => JSON.stringify({ id: n, type, data: { object: { amount: 120000, metadata: { booking } } } });

  assert.equal((await stripe(event("e0", id), seconds(), "wrong")).status, 401);
  assert.equal((await stripe(event("e0", id), seconds() - 600)).status, 401, "an old one may have been listened to");
  assert.equal((await post("stripe", event("e0", id), {})).status, 401);
  assert.equal((await post("nothing", "{}", {})).status, 404);
  assert.deepEqual((await stripe(event("e0", id, "other"))).body, { received: 1, ignored: 1 });
  assert.deepEqual((await stripe(event("e1", id))).body, { received: 1, done: 1 });
  assert.deepEqual((await stripe(event("e1", id))).body, { received: 1, again: 1 });
  assert.deepEqual([booking(id).paid, booking(id).times], [1200, 1]);
  assert.equal(t.db.all("SELECT body FROM inbox")[0]!.body, null, "what was sent is not kept once it is dealt with");
  assert.equal(t.do(banto, "changes", { state: "done", id }).changes[0].reason, "Inbox stripe");

  // The notice overtakes the booking.
  assert.deepEqual((await stripe(event("e2", "book_later"))).body, { received: 1, waiting: 1 });
  assert.match(t.do(banto, "messages").received[0].error, /book_later/);
  t.db.all("INSERT INTO c_bookings(id,version,created_at,created_by,updated_at,updated_by,deleted_at,data) SELECT 'book_later', 1, created_at, created_by, updated_at, updated_by, NULL, '{\"times\":0}' FROM c_bookings LIMIT 1");
  t.advance(61_000);
  round(t);
  assert.equal(booking("book_later").times, 1);
  await stripe(event("e3", "never"));
  for (let i = 0; i < 6; i++) (t.advance(7 * HOUR), round(t));
  const failed = t.do(banto, "messages").received.find((r: Data) => r.id === "stripe:e3");
  assert.equal(failed.state, "failed");
  assert.match(t.do(banto, "catch_up").notes[0].text, /stripe:e3/);
  assert.equal(t.do(banto, "retry", { id: "stripe:e3" }).state, "waiting");
  refuses("not_found", () => t.do(banto, "retry", { id: "stripe:e1" }));

  const line = JSON.stringify({ destination: "U1", events: [{ type: "message", webhookEventId: "w1", message: { text: "やあ" } }, { type: "follow", webhookEventId: "w2" }] });
  const signed = { "x-line-signature": mac("line", line, "base64") };
  assert.deepEqual((await post("line", line, signed)).body, { received: 2, done: 1, ignored: 1 });
  assert.deepEqual((await post("line", line, signed)).body, { received: 2, again: 1, ignored: 1 });
  const empty = '{"destination":"U1","events":[]}';
  assert.equal((await post("line", empty, { "x-line-signature": mac("line", empty, "base64") })).status, 200, "the check of the console");
  const push = JSON.stringify({ commits: [{ id: "c1" }] });
  assert.equal((await post("github", push, { "X-Hub-Signature-256": `sha256=${mac("gh", push)}`, "X-GitHub-Delivery": "d1" })).body.done, 1);
  // GitHub does not sign the id. The same under another one is a copy, whoever sends it.
  const copy = (id?: string) => post("github", push, { "X-Hub-Signature-256": `sha256=${mac("gh", push)}`, ...(id ? { "X-GitHub-Delivery": id } : {}) });
  assert.deepEqual([(await copy("d1")).body.again, (await copy("d2")).status, (await copy()).status], [1, 409, 409]);
  assert.equal((await post("github", `${"[".repeat(3000)}${"]".repeat(3000)}`, { "X-Hub-Signature-256": `sha256=${mac("gh", `${"[".repeat(3000)}${"]".repeat(3000)}`)}` })).status, 422);
  const other = (id: string, at = seconds()) => post("other", '{"a":"same"}', { "Obanto-Signature": `t=${at},v1=${mac("bt", `${at}.{"a":"same"}`)}`, "Obanto-Message": id });
  assert.deepEqual([(await other("m1")).body.done, (await other("m1")).body.again, (await other("m2")).status, (await other("m2", seconds() - 1)).body.done], [1, 1, 409, 1]);
  const slack = (body: string) => post("slack", body, { "X-Slack-Request-Timestamp": String(seconds()), "X-Slack-Signature": `v0=${mac("sl", `v0:${seconds()}:${body}`)}` });
  assert.deepEqual((await slack('{"type":"url_verification","challenge":"abc"}')).body, { challenge: "abc" });
  assert.equal((await slack('{"event_id":"E1","event":{"text":"hi"}}')).body.done, 1);
  assert.equal((await post("standard", '{"a":"s"}', { "webhook-id": "m1", "webhook-timestamp": String(seconds()), "webhook-signature": `v1,AAAA v1,${mac(Buffer.from("standard"), `m1.${seconds()}.{"a":"s"}`, "base64")}` })).body.done, 1);
  assert.equal((await post("own", "n=form", { "Content-Type": "application/x-www-form-urlencoded", "X-Token": "open sesame" })).body.done, 1);
  assert.equal((await post("own", "n=form", { "X-Token": "open" })).status, 401);
  assert.deepEqual(t.do(owner, "find", { collection: "bookings", where: "createdBy == 'system'", sort: "id" }).records.map((r: Data) => r.code).sort(), ["c1", "form", "hi", "s", "same", "same", "やあ to U1"].sort());
});

test("inbox: opening one takes a person, and mistakes in it are found before it is used", () => {
  const { inbox, ...rest } = pay;
  const t = open(rest);
  inUse(t.workspace);
  t.workspace.post.hasSecret = () => false;
  const set = (inbox: Data) => t.do(banto, "apply", { patch: { inbox: { x: inbox } } });
  const asked = set(inbox.stripe);
  assert.ok(asked);
  t.do(owner, "decide", { change: asked.change, approve: true });
  assert.match(t.do(banto, "messages").inbox[0].missing, /STRIPE_SECRET/);
  assert.notEqual(t.do(banto, "apply", { patch: { inbox: { x: null } } }).state, "waiting", "closing it does not");
  for (const bad of [
    { secret: "whsec_abc" }, { secret: "$OBANTO_SETUP" }, { verify: "strip" }, { id: undefined }, { run: "none" }, { input: {} }, { if: "type = 1" },
    { verify: { header: "X-S", signed: "{timestamp}" } }, { verify: { header: "X-S", timestamp: "X-T" } }, { verify: { header: "X S" } },
  ]) refuses("invalid", () => set({ ...inbox.stripe, ...bad }));
});

test("what was due while nothing ran is done in the order it was due", () => {
  const at = (time: string) => new Date(`2027-01-${time}:00+09:00`);
  const run = (stops: string[]) => {
    const t = open({ name: "a", timezone: "Asia/Tokyo",
      collections: { prices: { fields: { price: { type: "number" }, state: { type: "text" } } }, bills: { fields: { sum: { type: "number" }, kind: { type: "text" } } } },
      actions: { bill: { on: "prices", steps: [{ create: "bills", set: { sum: "=target.price", kind: "bill" } }] }, count: { on: "prices", steps: [{ create: "bills", set: { kind: "count" } }] }, close: { on: "prices", steps: [{ set: { state: "closed" } }] } },
      jobs: { a_close: { at: "10:00", run: "close", where: "state == 'open'" }, bill: { at: "09:00", run: "bill", where: "price > 0", missed: "each" }, z_count: { at: "08:00", run: "count", where: "state == 'open'" } } }, at("10T12:00").toISOString());
    const id = t.do(owner, "create", { collection: "prices", data: { price: 1000, state: "open" } }).record.id;
    const plan = (price: number, when: string) => t.do(owner, "release", { change: t.do(owner, "prepare", { name: String(price), steps: [{ op: "update", collection: "prices", id, data: { price } }] }).change, at: at(when).toISOString() });
    plan(1200, "12T00:00");
    for (const stop of stops) {
      t.clock.now = at(stop);
      do t.workspace.tick(); while (t.workspace.busy);
    }
    return t.do(owner, "find", { collection: "bills", limit: 50 }).records.map((r: Data) => `${r.kind} ${r.sum}`).sort();
  };
  const on = run(["11T08:00", "11T09:00", "11T10:00", "12T00:00", "12T09:00", "12T10:00", "13T09:30"]);
  assert.deepEqual(on, ["bill 1000", "bill 1200", "bill 1200", "count null"]);
  assert.deepEqual(run(["11T09:30", "13T09:30"]), on);
  assert.deepEqual(run(["13T09:30"]), ["bill 1000", "bill 1200", "bill 1200"].concat(run(["13T09:30"]).filter((b: string) => b.startsWith("count"))));
});

test("when: the answer shows the record as it ends up, and the news tell what is new", () => {
  const s = open({
    name: "x",
    collections: { sales: { fields: { grade: { type: "text" }, price: { type: "number", locked: true }, ten: { type: "formula", expr: "price * 10" } } } },
    actions: {
      priced: { on: "sales", steps: [{ set: { price: "=if(grade == 'A', 96, 73)" } }] },
      regrade: { on: "sales", input: { to: { type: "text" } }, steps: [{ set: { grade: "=input.to" } }], answer: { price: "=target.price" } },
    },
    when: { price: { on: ["sales.create", "sales.update"], run: "priced" } },
  });
  const made = s.do(owner, "create", { collection: "sales", data: { grade: "A" } }).record;
  assert.deepEqual([made.price, made.ten], [96, 960]);
  const news = s.do(as("banto", "banto", "agent"), "catch_up", {}).changes.filter((c: any) => c.collection === "sales");
  assert.deepEqual(news.map((c: any) => c.records), [[{ id: made.id, title: "A", new: true }]]);
  const changed = s.do(owner, "update", { collection: "sales", id: made.id, data: { grade: "B" } }).record;
  assert.deepEqual([changed.price, changed.version], [73, s.do(owner, "get", { collection: "sales", id: made.id }).record.version]);
  const ran = s.do(owner, "regrade", { id: made.id, to: "A" });
  assert.deepEqual([ran.record.price, ran.answer.price], [96, 96]);
  const gone = s.do(owner, "delete", { collection: "sales", id: made.id });
  assert.equal("record" in gone, false);
});
