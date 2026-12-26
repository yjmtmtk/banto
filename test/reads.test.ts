import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Backend, handle } from "../src/http.ts";
import { fileBlobs } from "../src/node.ts";
import { available, call, type Op } from "../src/ops.ts";
import { DAY } from "../src/time.ts";
import type { Actor, Data } from "../src/types.ts";
import { as, attempts, banto, inUse, open, owner, refuses } from "./helpers.ts";

const shop = (reads: unknown = { limit: { "*": 5, call: 8, banto: 6 }, tell: 4 }): Data => ({
  name: "Shop", timezone: "Asia/Tokyo",
  collections: {
    customers: { reads, sort: "name", fields: { name: { type: "text", required: true }, tel: { type: "text" }, area: { type: "select", options: ["n", "s"] }, points: { type: "number" }, born: { type: "date" } } },
    orders: { sort: "no", fields: { no: { type: "number" }, customer: { type: "ref", to: "customers" }, tel: { type: "formula", expr: "customer.tel" }, total: { type: "number" } } },
    alarms: { fields: { who: { type: "text" }, records: { type: "number" }, stopped: { type: "boolean" }, ai: { type: "boolean" } } },
  },
  actions: {
    alarm: { input: { who: { type: "text" }, records: { type: "number" }, stopped: { type: "boolean" }, ai: { type: "boolean" } }, steps: [{ create: "alarms", set: { who: "=input.who", records: "=input.records", stopped: "=input.stopped", ai: "=input.ai" } }] },
    greet: { on: "customers", steps: [{ set: { points: "=coalesce(points, 0) + 1" } }] },
  },
  when: { much: { on: "customers.read_much", run: "alarm", input: { who: "=happened.member", records: "=happened.records", stopped: "=happened.stopped", ai: "=happened.ai" } } },
  roles: {
    staff: { can: { customers: { read: true, create: true, update: true }, orders: true }, run: { greet: true } },
    call: { can: { customers: "read" } },
    lead: { can: { customers: "read" }, journal: true },
    till: { can: { orders: "read" }, journal: true },
  },
});
function start(reads?: unknown) {
  const s = open(shop(reads));
  const ids = s.do(owner, "create", { collection: "customers", records: Array.from({ length: 20 }, (_, i) => ({ name: `c${String(i).padStart(2, "0")}`, tel: `090-${i}`, area: i % 2 ? "n" : "s", points: i, born: `19${50 + i}-01-01` })) }).ids as string[];
  s.do(owner, "create", { collection: "orders", records: ids.map((customer, i) => ({ no: i, customer, total: 100 * i })) });
  const staff = s.member("mika", "staff");
  const counted = (actor: Actor) => s.do(owner, "reads", { by: actor.id }).days.reduce((n: number, d: Data) => n + Number(d.records), 0) as number;
  const find = (actor: Actor, limit: number, more: Data = {}) => s.do(actor, "find", { collection: "customers", limit, ...more }).records as Data[];
  return { ...s, ids, staff, counted, find };
}

test("a record counts once a day for whoever reads it, and too many are refused before any is shown", () => {
  const s = start();
  s.find(s.staff, 3);
  s.find(s.staff, 3);
  s.do(s.staff, "get", { collection: "customers", id: s.ids[1] });
  assert.equal(s.counted(s.staff), 3);
  const e = refuses("too_many", () => s.find(s.staff, 6), /up to 5 different records of customers a day, and this would be 3 more after 3 today/);
  assert.match(e.hint!, /2 are left/);
  assert.equal(s.counted(s.staff), 3, "nothing was shown");
  s.find(s.staff, 5);
  refuses("too_many", () => s.do(s.staff, "get", { collection: "customers", id: s.ids[9] }));
  // Work goes on with what was read, what is counted, and what one makes.
  s.find(s.staff, 5);
  assert.deepEqual(s.do(s.staff, "summarize", { collection: "customers", group: ["area"], measures: { n: "count()", p: "sum(points)", oldest: "min(born)" } }).rows.map((r: Data) => r.n), [10, 10]);
  const made = s.do(s.staff, "create", { collection: "customers", data: { name: "new", tel: "1" } });
  assert.equal(made.record.tel, "1");
  assert.equal(s.do(s.staff, "find", { collection: "customers", limit: 9, fields: ["id"] }).records.length, 9, "ids say nothing");
  // A day of the workspace, not of UTC.
  s.advance(14 * 3_600_000);
  refuses("too_many", () => s.find(s.staff, 6));
  s.advance(3_600_000);
  assert.equal(s.find(s.staff, 5).length, 5);
});

test("limits go by role, the tightest of several, and never stop the owner in person", () => {
  const s = start();
  const call = s.member("ken", "call");
  s.find(call, 8);
  refuses("too_many", () => s.find(call, 9));
  const both: Actor = { ...as("call", "both"), roles: ["call", "staff"] };
  s.do(owner, "save_member", { id: "both", name: "both", roles: ["call", "staff"] });
  assert.equal(s.find(both, 8).length, 8, "a role without a number of its own loosens nothing and tightens nothing");
  assert.equal(s.find(owner, 20).length, 20);
  // The AI of the owner is banto, and what the owner reads is not taken from it.
  const ai: Actor = { ...banto, id: "owner", app: "Claude" };
  s.do(owner, "create", { collection: "customers", records: Array.from({ length: 7 }, (_, i) => ({ name: `a${i}` })) });
  s.find(ai, 6);
  refuses("too_many", () => s.find(ai, 7));
  const days = s.do(owner, "reads", { by: "owner" }).days;
  assert.deepEqual(days.map((d: Data) => [d.ai ?? false, d.records, d.stopped ?? 0]), [[false, 20, 0], [true, 6, 1]]);
  assert.deepEqual(s.do(s.staff, "describe").collections.customers.reads, { recorded: true, perDay: 5, left: 5 });
  assert.equal(s.do(owner, "describe").collections.customers.reads.perDay, undefined);
});

test("what comes by another way counts as well: references, formulas, groups, history, answers and refusals", () => {
  const ways: [string, number, Data][] = [
    ["find", 3, { collection: "orders", expand: ["customer"], fields: ["no"], limit: 3 }],
    ["find", 3, { collection: "orders", limit: 3 }],
    ["find", 0, { collection: "orders", fields: ["no", "customer", "total"], limit: 3 }],
    ["summarize", 5, { collection: "orders", where: "no < 5", group: ["customer.name"], measures: { t: "sum(total)" } }],
    ["summarize", 5, { collection: "orders", where: "no < 5", group: ["tel"], measures: { t: "sum(total)" } }],
    ["summarize", 0, { collection: "orders", group: ["customer"], measures: { t: "sum(total)" } }],
    ["summarize", 0, { collection: "orders", group: ["customer.area"], measures: { t: "sum(total)" } }],
    ["summarize", 1, { collection: "customers", where: "points == 3", measures: { t: "max(tel)" } }],
    ["summarize", 4, { collection: "customers", where: "points < 4", group: ["tel"] }],
    ["update", 1, { collection: "customers", id: "$", data: { points: 9 } }],
    ["update", 1, { collection: "customers", id: "$", data: { tel: "" }, preview: true }],
    ["history", 1, { collection: "customers", id: "$" }],
    ["greet", 1, { id: "$" }],
    ["changes", 0, { state: "done" }],
  ];
  for (const [op, count, input] of ways) {
    const s = start();
    s.do(s.staff, op, input.id ? { ...input, id: s.ids[7] } : input);
    assert.equal(s.counted(s.staff), count, `${op} ${JSON.stringify(input)}`);
  }
  const s = start();
  const e = refuses("invalid", () => s.do(s.staff, "summarize", { collection: "customers", group: ["area"], measures: { t: "max(tel)" } }));
  assert.match(e.hint!, /find with sort/);
  refuses("too_many", () => s.do(s.staff, "summarize", { collection: "customers", group: ["name"] }));
  // Who may not read customers is not shown their numbers through a formula, unless the role names the field. Then it counts, and nobody hears of customers.
  const till = s.member("t", "till");
  assert.equal(s.do(till, "find", { collection: "orders" }).records.length, 20);
  s.do(owner, "apply", { patch: { roles: { till: { can: { orders: { read: { fields: ["no", "tel"] } } } } } } });
  assert.doesNotMatch(refuses("too_many", () => s.do(till, "find", { collection: "orders" })).message, /customers/);
});

test("a write is done although its answer comes without the record", () => {
  const s = start();
  s.find(s.staff, 5);
  const done = s.do(s.staff, "update", { collection: "customers", id: s.ids[9], data: { points: 77 }, reason: "x" });
  assert.equal(done.record, undefined);
  assert.ok(done.change);
  assert.match(done.withheld, /comes without what is in the records/);
  assert.equal(s.do(owner, "get", { collection: "customers", id: s.ids[9] }).record.points, 77);
  const id = { requestId: "r1" };
  s.do(s.staff, "update", { collection: "customers", id: s.ids[8], data: { points: 1 }, ...id });
  assert.equal(s.do(s.staff, "update", { collection: "customers", id: s.ids[8], data: { points: 1 }, ...id }).record, undefined, "nor when it is sent again");
  refuses("too_many", () => s.do(s.staff, "update", { collection: "customers", id: s.ids[10], data: { tel: "" }, preview: true }));
  // One already read comes whole.
  assert.equal(s.do(s.staff, "update", { collection: "customers", id: s.ids[1], data: { points: 5 } }).record.points, 5);
});

test("somebody hears once a day of many, and once of a refusal", () => {
  const s = start();
  const heard = () => (s.workspace.tick(), s.do(owner, "find", { collection: "alarms", sort: "createdAt" }).records.map((r: Data) => [r.who, r.records, r.stopped, r.ai]));
  s.find(s.staff, 3);
  assert.deepEqual(heard(), []);
  s.find(s.staff, 4);
  s.find(s.staff, 5);
  assert.deepEqual(heard(), [["mika", 4, false, false]]);
  for (const _ of [1, 2]) refuses("too_many", () => s.find(s.staff, 9));
  assert.deepEqual(heard(), [["mika", 4, false, false], ["mika", 5, true, false]]);
  assert.equal(s.do(owner, "reads").days.find((d: Data) => d.by === "mika").stopped, 2);
  s.advance(DAY);
  s.find(s.staff, 5);
  assert.equal(heard().length, 3);
});

test("who read a record, and what somebody read on a day, is for those who read what others did", () => {
  const s = start();
  s.find({ ...s.staff, kind: "agent", app: "Claude" }, 3);
  s.find(owner, 1);
  const lead = s.member("lead", "lead");
  assert.deepEqual(s.do(lead, "reads", { collection: "customers", id: s.ids[0] }).reads.map((r: Data) => [r.by, r.ai, r.via, r.day]).sort(), [["mika", true, "Claude", "2026-12-23"], ["owner", undefined, undefined, "2026-12-23"]]);
  const first = s.do(lead, "reads", { collection: "customers", day: "2026-12-23", limit: 2 });
  const rest = s.do(lead, "reads", { collection: "customers", day: "2026-12-23", limit: 2, cursor: first.next });
  assert.deepEqual([...first.records, ...rest.records].map((r: Data) => r.by), ["mika", "mika", "mika", "owner"]);
  assert.equal(rest.next, null);
  refuses("forbidden", () => s.do(s.staff, "reads"));
  // Whoever sees some of the records does not learn of the others.
  s.do(owner, "apply", { patch: { roles: { some: { can: { customers: { read: { where: "area == 'n'" } } }, journal: true } } } });
  assert.deepEqual(s.do(s.member("so", "some"), "reads").days, []);
  refuses("not_found", () => s.do(s.member("t", "till"), "reads", { collection: "customers" }), /./);
  assert.deepEqual(s.do(as("till", "t"), "reads").days, []);
  // It is kept for a year, also after the record is gone.
  s.do(owner, "delete", { collection: "orders", id: s.do(owner, "find", { collection: "orders", where: "no == 0" }).records[0].id });
  s.do(owner, "delete", { collection: "customers", id: s.ids[0] });
  s.advance(364 * DAY);
  s.workspace.tick();
  assert.equal(s.do(lead, "reads", { collection: "customers", id: s.ids[0] }).reads.length, 2);
  s.advance(2 * DAY);
  s.workspace.tick();
  assert.equal(s.do(lead, "reads", { collection: "customers", id: s.ids[0] }).reads.length, 0);
  assert.deepEqual(s.do(lead, "reads", { from: "2026-01-01" }).days, []);
});

test("watching less asks a person, watching more does not", () => {
  const s = start();
  inUse(s.workspace);
  const set = (reads: unknown) => s.do(banto, "apply", { patch: { collections: { customers: { reads } }, ...(reads ? {} : { when: { much: null } }) }, preview: true }).needsApproval !== undefined;
  for (const less of [null, { limit: { "*": 6 } }, { tell: null }, { tell: 9 }, { keep: "30d" }, { limit: null }, { limit: { call: 9 } }]) assert.equal(set(less), true, JSON.stringify(less));
  for (const more of [{ limit: { "*": 4 } }, { tell: 2 }, { keep: "800d" }, { limit: { staff: 2 } }]) assert.equal(set(more), false, JSON.stringify(more));
  assert.ok(s.do(banto, "apply", { patch: { collections: { customers: null, orders: null }, when: { much: null }, actions: { greet: null }, roles: { staff: null, call: null, lead: null, till: null } }, preview: true }).needsApproval);
  for (const [reads, about] of [[{ limit: 0 }, /limit/], [{ limit: { nobody: 3 } }, /nobody/], [{ limit: { owner: 3 } }, /owner/], [{ keep: "1h" }, /keep/], [{ much: 1 }, /much/], [false, /reads/]] as const)
    assert.match(JSON.stringify(refuses("invalid", () => s.do(owner, "apply", { patch: { collections: { alarms: { reads } } } })).details), about);
  refuses("invalid", () => s.do(owner, "apply", { patch: { collections: { customers: { reads: null } } } }));
});

test("a file is refused as a whole, before any of it is sent, and counts when it goes out", async () => {
  const s = start();
  const backend: Backend = { workspace: s.workspace, blobs: fileBlobs(mkdtempSync(join(tmpdir(), "obanto-reads-"))) };
  const load = async (path: string) => { const res = await handle(new Request(`http://shop.test${path}`), backend); return { status: res.status, text: await res.text() }; };
  refuses("too_many", () => s.do(s.staff, "export_csv", { collection: "customers" }));
  const few = s.do(s.staff, "export_csv", { collection: "customers", where: "points < 4" });
  assert.equal(s.counted(s.staff), 0, "a link hands out nothing");
  assert.equal((await load(few.path)).text.trim().split("\r\n").length, 5);
  assert.equal(s.counted(s.staff), 4);
  assert.equal((await load(few.path)).status, 200, "again is no more");
  const others = s.do(s.staff, "export_csv", { collection: "customers", where: "points > 15" });
  const refused = await load(others.path);
  assert.equal(refused.status, 429);
  assert.doesNotMatch(refused.text, /090-/);
  const through = s.do(s.staff, "export_csv", { collection: "orders", columns: { Tel: "customer.tel" } });
  assert.equal((await load(through.path)).status, 429, "customers through their orders");
  assert.equal((await load(s.do(owner, "export_csv", { collection: "customers" }).path)).status, 200);
  assert.equal(s.counted(owner), 20);
  s.do(owner, "dump", { table: "c_customers" });
});

test("it moves with the workspace, and visitors and workspaces without it are not concerned", () => {
  const s = start();
  s.find(s.staff, 3);
  const tables = Object.fromEntries((s.do(owner, "dump").tables as string[]).map((table) => [table, s.do(owner, "dump", { table }).rows]));
  const other = open();
  other.do(owner, "load", { tables });
  assert.equal(other.do(owner, "reads", { by: "mika" }).days[0].records, 3);
  const plain = open({ name: "p", collections: { a: { fields: { t: { type: "text" } } } }, roles: { public: { can: { a: "read" } } } });
  plain.do(owner, "create", { collection: "a", data: { t: "x" } });
  plain.do(banto, "find", { collection: "a" });
  assert.equal(plain.db.all("SELECT count(*) n FROM read_days")[0]!.n, 0);
  refuses("forbidden", () => plain.do(owner, "reads"));
  plain.do(owner, "apply", { patch: { collections: { a: { reads: { limit: 1 } } } } });
  plain.do(owner, "create", { collection: "a", data: { t: "y" } });
  assert.equal(plain.do({ id: "public", name: "", role: "public", kind: "public" }, "find", { collection: "a" }).records.length, 2);
});

/**
 * Every record holds a word of its own. Every operation is called with every argument there is a value for, and whatever word comes back has to be
 * on record as read. So a new way out of the workspace that nobody counted is found here by itself.
 */
test("whatever shows what is in a record has it written down", () => {
  const s = open({
    name: "x", collections: {
      people: { reads: true, search: true, title: "name", fields: { name: { type: "text" }, tel: { type: "text", unique: true }, n: { type: "number" }, from: { type: "date" }, to: { type: "date" } }, noOverlap: [{ by: ["n"], from: "from", to: "to", message: "Taken" }] },
      visits: { reads: true, similar: ["what"], fields: { person: { type: "ref", to: "people" }, what: { type: "text" }, tel: { type: "formula", expr: "person.tel" }, twice: { type: "formula", expr: "tel & tel" } } },
      bills: { fields: { visit: { type: "ref", to: "visits" }, tel: { type: "formula", expr: "visit.twice" }, no: { type: "number" } } },
    },
    actions: { touch: { on: "people", steps: [{ set: { n: 5 } }] }, asked: { on: "people", ask: true, steps: [{ set: { tel: "=tel & 'x'" } }] } },
    roles: { staff: { can: { people: { read: true, create: true, update: true, delete: true, free: true }, visits: true, bills: true }, run: { "*": true }, journal: true, undo: true }, desk: { can: { bills: { read: { fields: ["no", "tel", "visit"] }, update: { fields: ["no"] } } }, journal: true } },
  });
  // The name says only what a record is called, which goes for a title and is no secret. The other words are.
  const people = [1, 2, 3, 4].map((n) => s.do(owner, "create", { collection: "people", data: { name: `N${n}`, tel: `wordP${n}w`, n, from: `2026-01-0${n}`, to: `2026-01-0${n + 1}` } }).record.id as string);
  const visits = people.map((person, n) => s.do(owner, "create", { collection: "visits", data: { person, what: `wordV${n + 1}w` } }).record.id as string);
  const bills = visits.map((visit, no) => s.do(owner, "create", { collection: "bills", data: { visit, no } }).record.id as string);
  s.do(owner, "update", { collection: "people", id: people[0], data: { n: 9 } });
  s.do(owner, "delete", { collection: "bills", id: bills[3] });
  s.do(owner, "delete", { collection: "visits", id: visits[3] });
  const gone = s.do(owner, "delete", { collection: "people", id: people[3] }).change;
  const prepared = s.do(banto, "prepare", { steps: [{ op: "update", collection: "people", id: people[1], data: { tel: "z" } }] }).change;
  inUse(s.workspace);
  const waiting = s.do(banto, "asked", { id: people[2] }).change;
  const known = new Map([...people.map((id, i) => [`wordP${i + 1}w`, `people/${id}`] as const), ...visits.map((id, i) => [`wordV${i + 1}w`, `visits/${id}`] as const)]);
  const txs = s.db.all("SELECT DISTINCT tx FROM journal").map((r) => String(r.tx));
  const values: Record<string, unknown[]> = {
    collection: ["people", "visits", "bills"], id: [people[0], people[1], people[3], visits[0], bills[0]], change: [...txs, prepared, waiting, gone], ids: [[people[0]], [people[1], people[2]]], version: [1, 2], compare: [0, 1],
    by: ["owner", { n: 1 }], before: [3, 9], limit: [1, 50], as: ["owner", "banto"], where: ["n > 1", "no > 0", "tel == 'wordP1w'"], search: ["word", "wordP"], sort: ["tel", "-n", "a"], fields: [["tel"], ["id"], ["name", "tel"]],
    expand: [["person"], ["visit"]], html: [true], group: [["tel"], ["person.tel"], ["n"], ["visit.person.tel"], ["person"], ["twice"]], measures: [{ a: "count()" }, { a: "max(tel)" }, { a: "min(visit.person.tel)", b: "count()" }, { a: "max(what)" }],
    data: [{ n: 6 }, { tel: "wordless" }, { what: "z" }, { tel: "wordP2w" }], records: [[{ id: people[0], data: { n: 7 } }, { id: people[1], data: { n: 8 } }], [{ tel: "q" }]],
    state: ["done", "waiting", "prepared"], from: ["2026-01-01"], to: ["2026-01-20"], day: ["2026-12-23"], field: ["tel"], value: ["wordP2w"], length: ["1d"], rule: [1], approve: [false], requestId: ["r"], preview: [true], reason: ["r"],
    leaveChanged: [true], steps: [[{ op: "update", collection: "people", id: people[0], data: { tel: "k" } }], [{ op: "touch", id: people[1] }]], drop: [[1]], note: ["x"], at: ["2027-01-01T00:00"], text: ["t"], take: ["1h"], done: [true], over: [true], name: ["n"], round: [1],
    amount: [1], hours: [{ open: "09:00", close: "10:00" }], columns: [{ t: "tel" }], encoding: ["utf-8"], cursor: ["x"], wait: [0], unused: [true], largest: [true], topic: ["start"], fromTrial: [true], days: [1], blank: [["people.tel"]], op: ["find"], input: [{ collection: "people" }],
  };
  const skip = new Set(["import_csv", "read_csv", "apply", "plan", "load", "save_member", "invite", "issue_key", "revoke_key", "members", "blueprint", "purge", "retry", "delete_file", "hook_secret", "dump", "preview_link", "openapi", "end_session", "start_trial"]);
  const missed = new Map<string, string>();
  const used = new Set<string>();
  for (const reader of [banto, { ...s.member("mika", "staff"), kind: "agent" as const }, s.member("rin", "desk")] as Actor[])
    for (const op of available(s.workspace, reader).filter((o: Op) => !skip.has(o.name))) {
      const all = [...attempts(op, values)];
      const step = Math.max(1, all.length / (Number(process.env.READS) || 400));
      for (let n = 0; n < all.length; n += step) {
        const input = all[Math.floor(n)]!;
        const back = {};
        try {
          s.db.tx(() => {
            let answer: string;
            try {
              answer = JSON.stringify(call(s.workspace, reader, op.name, input)) ?? "";
              used.add(op.name);
            } catch (e) { answer = `${(e as Error).message} ${JSON.stringify(e)}`; }
            const read = new Set(s.db.all("SELECT collection, record FROM reads WHERE member = ?", reader.id).map((r) => `${r.collection}/${r.record}`));
            // What somebody sent themselves tells them nothing.
            for (const [word] of answer.matchAll(/word[PV]\dw/g)) if (!JSON.stringify(input).includes(word) && !read.has(known.get(word as `wordP${number}w`)!)) missed.set(`${op.name} ${word[4]}`, `${reader.id} ${op.name} ${word} ${JSON.stringify(input)} ${answer.slice(0, 600)}`);
            throw back;
          });
        } catch (e) { if (e !== back) throw e; }
      }
    }
  assert.deepEqual([...missed.values()], []);
  for (const name of ["find", "get", "summarize", "history", "changes", "update", "touch", "prepare", "free_time", "undo", "restore"]) assert.ok(used.has(name), name);
});
