import assert from "node:assert/strict";
import { test } from "node:test";
import { openDb } from "../src/node.ts";
import { hear } from "../src/hear.ts";
import { csvStream } from "../src/imports.ts";
import { call, callAndWait } from "../src/ops.ts";
import type { Blobs } from "../src/store.ts";
import { formerly } from "../src/schema.ts";
import { Workspace } from "../src/workspace.ts";
import type { Actor, Data } from "../src/types.ts";
import { banto, owner, preset } from "./helpers.ts";

/**
 * Timings differ between machines, so this looks at what the database is asked instead:
 * how many statements an operation needs, and whether any of them reads a whole table that grows with the workspace.
 */
const GROWS = /\b(erasures|reads|read_days|c_\w+|k:\w+|journal|files|links|file_uses|asks|requests|outbox|notes|notices|r)\b/;
/** Read whole on purpose. */
const FINE = [
  /FROM \(SELECT NULL AS id/, // one row that is not stored yet
  /^(DELETE FROM (asks|requests|notes|outbox)|UPDATE notices SET .*) WHERE .*instr\(/, // erasing for good, which a person approves each time
  /^UPDATE outbox SET body = '' WHERE state = 'sent'/, // the same
  /^DELETE FROM (requests|outbox|notes) WHERE /, // cleaning up, every ten minutes
  /^SELECT \(SELECT max\(rowid\) FROM/, // how large a collection is, from its last 20 records, once a minute
  /^SELECT count\(\*\) AS m0 FROM "c_\w+" r WHERE r.deleted_at IS NULL LIMIT 1000$/, // how many an export has, which then reads them all
  /^SELECT count\(\*\) n, coalesce\(sum\(size\)/, // how much space files take
];

function workspace() {
  const inner = openDb(":memory:");
  let log: string[] | null = null;
  const clock = { now: new Date("2026-12-23T00:00:00Z") };
  const made = new Workspace({ all: (sql, ...p) => (log?.push(sql), inner.all(sql, ...p)), tx: inner.tx }, () => new Date(clock.now));
  made.people.open();
  return {
    workspace: made, clock, all: inner.all,
    do: (actor: Actor, op: string, input: Data = {}) => call(made, actor, op, input) as any,
    /** Runs it and returns how many statements it took. Fails when one reads a growing table from end to end. */
    watch: async (what: string, run: () => unknown) => {
      // The blueprint is looked up once per operation, so let the last one end first.
      await Promise.resolve();
      log = [];
      await run();
      const statements = log;
      log = null;
      for (const sql of new Set(statements)) {
        const text = sql.replace(/\s+/g, " ").trim();
        if (!/^(SELECT|DELETE|UPDATE|INSERT|WITH)/.test(text) || FINE.some((f) => f.test(text))) continue;
        const plan = inner.all(`EXPLAIN QUERY PLAN ${sql}`);
        // The limits of one row inside expressions say nothing about how much is read.
        const stops = / LIMIT /.test(text.replace(/ LIMIT -?1\)/g, ")"));
        for (const { detail, parent } of plan) {
          // To give one page in order it would read everything that matches first, however many there are.
          // Not so for what a list of ids or a window of rows has narrowed down already, or where all of them are counted anyway.
          if (stops && /^USE TEMP B-TREE FOR .*ORDER BY$/.test(String(detail)) && /FROM "c_/.test(text) && !/r\.id IN \(|r\.rowid <= |OVER \(\)/.test(text)) assert.fail(`${what} sorts all that match: ${text}`);
          const read = /^SCAN (.*)$/.exec(String(detail))?.[1];
          // Rows computed just before, whose own reading has its place in the plan.
          if (plan.some((p) => p.parent === parent && /^(CO-ROUTINE|MATERIALIZE) /.test(String(p.detail)) && String(p.detail).split(" ")[1] === read)) continue;
          // Going along an index and stopping after a page is not reading everything. Going back through the journal until something fits may be.
          if (!read || !GROWS.test(read) || (stops && (/USING (COVERING )?INDEX/.test(read) || /FROM journal( j)? ORDER BY (j\.)?seq DESC/.test(text)))) continue;
          assert.fail(`${what} reads all of ${read}: ${text}`);
        }
      }
      return statements.length;
    },
  };
}

test("no everyday operation reads a whole table or asks once per row", async () => {
  const s = workspace();
  s.do(owner, "apply", { blueprint: preset("booking") });
  const sessions = s.do(owner, "create", { collection: "sessions", records: Array.from({ length: 60 }, (_, i) => ({ title: `体験${i}`, startsAt: `2027-01-01T${String(i % 24).padStart(2, "0")}:00:00Z`, capacity: 90, price: 3000, open: true })) }).ids as string[];
  s.do(owner, "create", { collection: "bookings", records: Array.from({ length: 300 }, (_, i) => ({ session: sessions[i % 60], name: `客${i}`, seats: 1 })) });
  const id = s.do(owner, "find", { collection: "bookings", limit: 1 }).records[0].id;
  const visitor: Actor = { id: "public", name: "", role: "public", kind: "public" };
  const clerk: Actor = { id: "clerk", name: "", role: "staff", kind: "person" };
  const ai = { ...banto, connection: "k", work: "k" };
  s.do(owner, "apply", { patch: { actions: { ring: { on: "sessions", steps: [{ tell: "owner", title: "=target.title", once: "=target.id", list: { from: "bookings", where: "session == target.id", line: "=name" } }] } } } });
  s.do(ai, "describe");
  let tx = "";
  let set = "";
  const limits: [string, number, () => unknown][] = [
    ["describe", 3, () => s.do(ai, "describe")],
    ["find", 2, () => s.do(ai, "find", { collection: "bookings" })],
    // The size of the collection is looked up once a minute for visitors.
    ["find in the usual order, with seats left", 3, () => s.do(visitor, "find", { collection: "sessions" })],
    ["find by a reference", 2, () => s.do(ai, "find", { collection: "bookings", where: `session == '${sessions[3]}'` })],
    ["find by a state", 2, () => s.do(ai, "find", { collection: "bookings", where: "state == 'cancelled'" })],
    ["find with what it refers to", 3, () => s.do(ai, "find", { collection: "bookings", expand: ["session"] })],
    ["get", 2, () => s.do(ai, "get", { collection: "bookings", id })],
    ["book", 12, () => s.do(visitor, "book", { session: sessions[1], name: "山田", seats: 2 })],
    ["update", 12, () => (tx = s.do(ai, "update", { collection: "bookings", id, data: { note: "窓側" } }).change)],
    ["undo", 18, () => s.do(ai, "undo", { change: tx })],
    ["changes", 8, () => s.do(ai, "changes")],
    ["journal", 6, () => s.do(ai, "changes", { state: "done" })],
    ["one's own part of the journal", 8, () => s.do(clerk, "changes", { state: "done" })],
    ["journal of a collection", 6, () => s.do(ai, "changes", { state: "done", collection: "sessions" })],
    ["journal of a record", 6, () => s.do(ai, "changes", { state: "done", collection: "bookings", id })],
    ["history", 4, () => s.do(ai, "history", { collection: "bookings", id })],
    ["comparing versions", 4, () => s.do(ai, "history", { collection: "bookings", id, version: 1, compare: 0 })],
    ["restore", 14, () => s.do(ai, "restore", { collection: "bookings", id, version: 2 })],
    ["prepare", 30, () => (set = s.do(ai, "prepare", { steps: [{ op: "update", collection: "bookings", id, data: { note: "通路側" } }] }).change)],
    ["prepared", 16, () => s.do(ai, "changes", { change: set })],
    ["preview_link", 25, () => s.do(ai, "preview_link", { change: set })],
    ["release", 25, () => s.do(ai, "release", { change: set })],
    ["catch_up after 300 changes", 11, () => s.do(ai, "catch_up")],
    ["asks", 5, () => s.do(owner, "changes", { state: "waiting" })],
    ["files", 5, () => s.do(ai, "files")],
    ["delete", 10, () => s.do(ai, "delete", { collection: "bookings", id })],
    ["purge", 21, () => s.do(owner, "purge", { collection: "bookings", id })],
    ["telling a person", 14, () => s.do(ai, "ring", { id: sessions[2] })],
    ["messages", 9, () => s.do(ai, "messages")],
    ["the regular round", 24, () => s.workspace.tick()],
    ["the next wake", 8, () => s.workspace.nextWake()],
  ];
  // Once a minute, a read also looks whether a job is late.
  assert.ok((await s.watch("late jobs", () => s.workspace.jobs.overdue())) <= 2);
  for (const [what, most, run] of limits) {
    const count = await s.watch(what, run);
    assert.ok(count <= most, `${what} took ${count} statements, more than ${most}`);
  }
  s.do(owner, "apply", { patch: { collections: { uses: { fields: { room: { type: "text" }, from: { type: "datetime" }, to: { type: "datetime" } }, noOverlap: [{ by: ["room"], from: "from", to: "to", message: "taken" }] } } } });
  // Somebody with two roles, one of which shows everything of some records and the other a little of all.
  s.do(owner, "apply", { patch: { roles: { mine: { can: { bookings: { read: { where: "name == actor.name" }, update: { where: "name == actor.name" } } } }, desk: { can: { bookings: { read: { fields: ["name", "seats"] } } } } } } });
  const both: Actor = { id: "both", name: "山田", role: "mine", roles: ["mine", "desk"], kind: "person" };
  const theirs = s.do(owner, "find", { collection: "bookings", where: "name == '山田'", limit: 1 }).records[0].id;
  // The place where the next page begins says when that record was made, which they do not see, so it is sealed with a key.
  assert.ok(await s.watch("find with two roles", () => s.do(both, "find", { collection: "bookings" })) <= 3);
  assert.ok(await s.watch("find by what only one of two roles shows", () => s.do(both, "find", { collection: "bookings", where: `session == '${sessions[1]}'` })) <= 2);
  assert.ok(await s.watch("update with two roles", () => s.do(both, "update", { collection: "bookings", id: theirs, data: { note: "x" } })) <= 13);
  const hour = (n: number) => new Date(1.8e12 + n * 3_600_000).toISOString();
  s.do(owner, "create", { collection: "uses", records: Array.from({ length: 300 }, (_, i) => ({ room: `r${i % 3}`, from: hour(i), to: hour(i + 3) })) });
  assert.ok(await s.watch("taking a room", () => s.do(ai, "create", { collection: "uses", data: { room: "r1", from: hour(400), to: hour(401) } })) <= 12);
  s.do(owner, "apply", { patch: { collections: {
    rooms: { fields: { name: { type: "text" }, count: { type: "number" } } },
    nights: { fields: { room: { type: "ref", to: "rooms" }, from: { type: "datetime" }, to: { type: "datetime" }, state: { type: "text", default: "ok" } }, noOverlap: [{ by: ["room"], from: "from", to: "to", where: "state == 'ok'", max: "room.count", message: "full" }] },
    turns: { fields: { room: { type: "ref", to: "rooms" }, from: { type: "datetime" }, minutes: { type: "number" }, to: { type: "formula", expr: "add(from, minutes, 'minutes')" } }, noOverlap: [{ by: ["room"], from: "from", to: "to", message: "taken" }] },
  } } });
  const rooms = s.do(owner, "create", { collection: "rooms", records: Array.from({ length: 40 }, (_, i) => ({ name: `r${i}`, count: 4 })) }).ids as string[];
  s.do(owner, "create", { collection: "nights", records: Array.from({ length: 300 }, (_, i) => ({ room: rooms[i % 40], from: hour(i), to: hour(i + 9) })) });
  s.do(owner, "create", { collection: "turns", records: Array.from({ length: 300 }, (_, i) => ({ room: rooms[i % 40], from: hour(i), minutes: 60 })) });
  assert.ok(await s.watch("taking one of several rooms", () => s.do(ai, "create", { collection: "nights", data: { room: rooms[1], from: hour(100), to: hour(101) } })) <= 13);
  for (const collection of ["nights", "turns"])
    assert.ok(await s.watch(`free times in ${collection}`, () => s.do(ai, "free_time", { collection, from: hour(0), to: hour(200), length: "2h" })) <= 5);
  s.do(owner, "apply", { patch: { collections: {
    closures: { fields: { room: { type: "ref", to: "rooms" }, from: { type: "date" }, to: { type: "date" } } },
    nights: { noOverlap: [{ by: ["room"], from: "from", to: "to", where: "state == 'ok'", max: "room.count", message: "full", closed: { in: "closures", from: "from", to: "to" } }] },
  } } });
  s.do(owner, "create", { collection: "closures", records: Array.from({ length: 300 }, (_, i) => ({ from: hour(24 * i - 9000).slice(0, 10), room: rooms[i % 40] })) });
  assert.ok(await s.watch("taking one of several rooms with closed days", () => s.do(ai, "create", { collection: "nights", data: { room: rooms[1], from: hour(100), to: hour(101) } })) <= 14);
  assert.ok(await s.watch("free times with closed days", () => s.do(ai, "free_time", { collection: "nights", from: hour(0), to: hour(200), length: "2h" })) <= 6);
  assert.ok(await s.watch("trying a booking", () => s.do(ai, "create", { collection: "bookings", data: { session: sessions[4], name: "x", seats: 1 }, preview: true })) <= 16);
  s.do(owner, "apply", { patch: { collections: {
    tags: { fields: { name: { type: "text" }, posts: { type: "rollup", from: "posts", via: "tags", op: "count" }, views: { type: "rollup", from: "posts", via: "tags", op: "sum", field: "views" } } },
    posts: { fields: { tags: { type: "ref", to: "tags", multiple: true }, views: { type: "number" } } },
  } } });
  const tags = s.do(owner, "create", { collection: "tags", records: Array.from({ length: 40 }, (_, i) => ({ name: `t${i}` })) }).ids as string[];
  s.do(owner, "create", { collection: "posts", records: Array.from({ length: 300 }, (_, i) => ({ tags: [tags[i % 39], tags[(i + 7) % 39]], views: i })) });
  s.workspace.jobs.overdue();
  assert.ok(await s.watch("find by one of several values", () => s.do(ai, "find", { collection: "posts", where: `has(tags, '${tags[3]}')` })) <= 3);
  assert.ok(await s.watch("counting by one of several values", () => s.do(ai, "summarize", { collection: "posts", where: `has(tags, '${tags[3]}')` })) <= 3);
  assert.ok(await s.watch("sums over several values", () => s.do(ai, "find", { collection: "tags" })) <= 2);
  assert.ok(await s.watch("deleting what several values could refer to", () => s.do(ai, "delete", { collection: "tags", id: tags[39] })) <= 10);
  const many = await s.watch("create 100", () => s.do(ai, "create", { collection: "bookings", records: Array.from({ length: 100 }, (_, i) => ({ session: sessions[i % 3], name: "x", seats: 1 })) }));
  assert.ok(many <= 3 * 100 + 20, `creating 100 records took ${many} statements`);
});

test("a record that looks like others is found by an index, for a hundred new ones as for one, and their words are read at the record", async () => {
  const s = workspace();
  s.do(owner, "apply", { blueprint: { name: "x", collections: { people: { similar: ["name", "phone"], fields: { name: { type: "text" }, phone: { type: "text" } } } }, roles: { staff: { can: { people: { create: true, read: { where: "phone != 'x'" } } } } } } });
  const of = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ name: `ヤマダ${i + from}`, phone: `03-${1000 + i + from}-5678` }));
  s.do(owner, "create", { collection: "people", records: of(300) });
  const ai = { ...banto, connection: "k", work: "k" };
  const clerk: Actor = { id: "clerk", name: "", role: "staff", kind: "person" };
  for (const [i, who] of [ai, clerk].entries()) {
    s.do(who, "create", { collection: "people", data: { name: "x" } });
    const one = await s.watch("creating one", () => assert.equal(s.do(who, "create", { collection: "people", data: { name: `ﾔﾏﾀﾞ${i + 7}`, phone: `03100${i + 7}5678` } }).similar.length, 1));
    const none = await s.watch("creating one like no other", () => assert.equal(s.do(who, "create", { collection: "people", data: { name: `new ${who.id}` } }).similar, undefined));
    assert.ok(none <= 11 && one <= none + 3, `${none} ${one}`);
  }
  // 50 of them have a twin, the others have none.
  const many = (from: number) => s.watch("creating many", () => assert.ok(s.do(ai, "create", { collection: "people", records: of(100, from) }).similar));
  const few = await s.watch("creating a few", () => s.do(ai, "create", { collection: "people", records: of(2, 40) }));
  const hundred = await many(250);
  assert.ok(hundred <= few + 98, `${few} ${hundred}`);
  assert.ok(await s.watch("find in kana", () => assert.equal(s.do(ai, "find", { collection: "people", search: "やまだ7", limit: 5 }).records.length, 5)) <= 3);
});

test("search: an index narrows down, and the outcome is the same as without it", async () => {
  const s = workspace();
  const text = { fields: { title: { type: "text" }, body: { type: "markdown" }, secret: { type: "text" } } };
  s.do(owner, "apply", { blueprint: { name: "n", collections: { news: { ...text, sort: "title" }, plain: { ...text, search: false } }, roles: { reader: { can: { news: { read: { fields: ["title", "body"] } } } } } } });
  const words = ["温泉", "Hot spring", "花火大会", "冬季休業", "a-b", "ＡＢＣ", "𠮷野家", "が ぎ", "2027年", "🎆祭", "ÀÉ"];
  const records = Array.from({ length: 80 }, (_, i) => ({ title: `お知らせ ${i}`, body: `${words[i % words.length]} と ${words[(i * 7) % words.length]}`, secret: i === 5 ? "合言葉" : null }));
  for (const collection of ["news", "plain"]) s.do(owner, "create", { collection, records });
  const reader: Actor = { id: "r", name: "", role: "reader", kind: "person" };
  const titles = (collection: string, search: string) => s.do(owner, "find", { collection, search, limit: 100, sort: "title" }).records.map((r: Data) => r.title);
  const same = () => {
    for (const search of ["温泉", "泉", "花火大会", "火大", "spring", "SPRING", "hot spring", "お知らせ 7", "a-b", "-", "ＡＢ", "𠮷野", "野家", "年", "🎆", "🎆祭", "ÀÉ", "がぎ", "が ぎ", "ない言葉", "7"])
      assert.deepEqual(titles("news", search), titles("plain", search), search);
  };
  same();
  assert.equal(titles("news", "合言葉").length, 1);
  assert.equal(s.do(reader, "find", { collection: "news", search: "合言葉" }).records.length, 0, "a field out of reach is not searched");
  // It follows changes, deletions and undo.
  const { id } = s.do(owner, "find", { collection: "news", search: "お知らせ 11" }).records[0];
  s.do(owner, "update", { collection: "news", id, data: { body: "陶芸教室" } });
  assert.deepEqual(titles("news", "陶芸"), ["お知らせ 11"]);
  const { change: tx } = s.do(owner, "delete", { collection: "news", id });
  assert.deepEqual(titles("news", "陶芸"), []);
  s.do(owner, "undo", { change: tx });
  assert.deepEqual(titles("news", "陶芸"), ["お知らせ 11"]);
  // Turned on later, it reads in what is there little by little. Until then search works without it.
  s.do(owner, "apply", { patch: { collections: { plain: { search: true, fields: { more: { type: "text" } } } } } });
  s.do(owner, "update", { collection: "news", id, data: { body: words[0] } });
  s.do(owner, "update", { collection: "plain", id: s.do(owner, "find", { collection: "plain", search: "お知らせ 11" }).records[0].id, data: { body: words[0] } });
  same();
  assert.ok(s.workspace.nextWake()! <= s.clock.now.getTime());
  do s.workspace.tick(); while (s.workspace.busy);
  same();
  assert.ok(await s.watch("search", () => s.do(owner, "find", { collection: "plain", search: "陶芸" })) <= 5);
  s.do(owner, "apply", { patch: { collections: { plain: { search: false } } } });
  assert.equal(s.all("SELECT name FROM sqlite_master WHERE name LIKE '%plain:%'").length, 0);
});

test("a CSV file goes in with a few questions for a batch, not for a row", async () => {
  const s = workspace();
  s.do(owner, "apply", { blueprint: { name: "a", collections: {
    customers: { fields: { code: { type: "text", unique: true }, name: { type: "text" }, spent: { type: "rollup", from: "sales", via: "customer", op: "sum", field: "amount" } }, rules: [{ check: "spent < 1000000000", message: "too much" }] },
    sales: { fields: { no: { type: "text", unique: true }, customer: { type: "ref", to: "customers" }, amount: { type: "number" } } },
  } } });
  s.do(owner, "create", { collection: "customers", records: Array.from({ length: 50 }, (_, i) => ({ code: `c${i}`, name: `${i}` })) });
  const content = new Map<string, Uint8Array>();
  s.workspace.shelf.places = [{ name: "own", get: async (id: string) => content.get(id) ?? null } as unknown as Blobs];
  const file = (id: string, text: string) => {
    content.set(id, new TextEncoder().encode(text));
    s.workspace.shelf.add(banto, { id, name: "a.csv", type: "text/csv", size: content.get(id)!.length }, "own");
    return { file: id, collection: "sales", key: "no", columns: { no: "no", customer: "customer.code", amount: "amount" } };
  };
  const rows = (n: number, more = 0) => `no,customer,amount\n${Array.from({ length: n }, (_, i) => `${i},c${i % 50},${i + more}`).join("\n")}`;
  const run = (op: string, input: Data) => async () => { const r = (await callAndWait(s.workspace, banto, op, input)) as Data; assert.equal(r.state ?? "done", "done", JSON.stringify(r)); last = r; };
  let last: Data = {};
  await s.watch("read_csv", run("read_csv", { file: file("f0", rows(400)).file, collection: "sales" }));
  const first = await s.watch("import_csv", run("import_csv", file("f1", rows(400))));
  // Each record is stored, put in the journal and checked for being unique, once in the trial and once for real.
  assert.ok(first <= 400 * 6 + 700, `${first} statements for 400 new records`);
  const same = await s.watch("import_csv without a change", run("import_csv", file("f2", rows(400))));
  // One for each different customer in a batch.
  assert.ok(same <= 140, `${same} statements when nothing changes`);
  await s.watch("import_csv that updates", run("import_csv", file("f3", rows(400, 1))));
  await s.watch("undo of an import", run("undo", { change: last.change }));
  await s.watch("catch_up after it", () => s.workspace.team.catchUp({ ...banto, connection: "z", work: "z" }));
  await s.watch("export", async () => {
    const { path } = s.do(banto, "export_csv", { collection: "sales" });
    const { actor, query } = s.workspace.exported(path.split("/")[3]);
    assert.equal((await new Response(csvStream(s.workspace, actor, query)).text()).split("\r\n").length, 402);
  });
});

test("a filter and an order together are found by one index, without sorting", () => {
  const db = openDb(":memory:");
  let last = "";
  const made = new Workspace({ all: (sql, ...p) => ((last = sql), db.all(sql, ...p)), tx: db.tx }, () => new Date("2026-12-23T00:00:00Z"));
  made.people.open();
  const run = (op: string, input: Data) => call(made, owner, op, input) as any;
  const kind = { type: "select", options: ["a", "b"] };
  run("apply", { blueprint: { name: "x", collections: {
    parts: { sort: "-top,code", index: [["group", "code"], ["kind", "-price", "code"], ["-createdAt", "code"], ["top", "price"]], fields: { code: { type: "text" }, group: { type: "text" }, kind, top: { type: "boolean" }, price: { type: "number" } } },
    plain: { fields: { kind } },
  } } });
  run("create", { collection: "parts", records: Array.from({ length: 200 }, (_, i) => ({ code: `c${i}`, group: `g${i % 9}`, kind: "ab"[i % 2], price: i % 7 })) });
  const plan = (input: Data) => {
    run("find", { limit: 5, ...input });
    return db.all(`EXPLAIN QUERY PLAN ${last}`).map((r) => String(r.detail)).join(" / ");
  };
  for (const input of [
    { collection: "parts", where: "kind == 'a'" }, { collection: "plain", where: "kind == 'a'" },
    { collection: "parts", where: "group == 'g1' and code != 'c1'", sort: "code" }, { collection: "parts", where: "group == 'g1'", sort: "-code" },
    { collection: "parts", where: "kind == 'a' and group != 'g1'", sort: "-price,code" }, { collection: "parts", sort: "-createdAt,code" },
  ]) assert.doesNotMatch(plan(input), /TEMP B-TREE/, JSON.stringify(input));
  // A yes/no field alone, as people write it.
  for (const where of ["top", "top and price > 3", "top == true"]) assert.match(plan({ collection: "parts", where, sort: "price" }), /SEARCH r USING INDEX i_parts_x_top_price/, where);
  // An earlier address is found without going through the journal.
  run("apply", { patch: { collections: { plain: { fields: { slug: { type: "text", unique: true } } } }, roles: { public: { can: { plain: "read" } } } } });
  made.former({ id: "public", name: "", role: "public", kind: "public" }, "plain", "slug", "x");
  const [now, before] = formerly("plain", "slug").map((sql) => db.all(`EXPLAIN QUERY PLAN ${sql}`).map((r) => String(r.detail)).join());
  assert.match(now!, /^SEARCH journal USING INDEX i_journal__was_plain\.slug/);
  assert.match(before!, /^SEARCH former USING INDEX former_value/);
  // Taken out of the blueprint, it is gone, and a mistake in one is said.
  run("apply", { patch: { collections: { parts: { index: null } } } });
  assert.match(plan({ collection: "parts", where: "group == 'g1'", sort: "code" }), /TEMP B-TREE/);
  assert.throws(() => run("apply", { patch: { collections: { parts: { index: [["nope"]] } } } }), /mistake/);
});

test("the page of what belongs to one record, or is in one state, comes without sorting, whatever else the field serves", () => {
  for (const name of ["approval", "booking", "news", "stock"]) {
    const blueprint = preset(name);
    const db = openDb(":memory:");
    let last = "";
    const made = new Workspace({ all: (sql, ...p) => ((last = sql), db.all(sql, ...p)), tx: db.tx });
    made.people.open();
    call(made, owner, "apply", { blueprint });
    for (const [collection, { fields }] of Object.entries(blueprint.collections))
      for (const [field, def] of Object.entries(fields)) {
        if (!["ref", "select", "member"].includes(def.type) || ("multiple" in def && def.multiple)) continue;
        call(made, owner, "find", { collection, where: `${field} == 'x'` });
        const plan = db.all(`EXPLAIN QUERY PLAN ${last}`).map((r) => String(r.detail)).join(" / ");
        assert.doesNotMatch(plan, /TEMP B-TREE/, `${name}: ${collection} by ${field}`);
      }
  }
});

test("what belongs to one record and is still open is looked for at that record, not among all that is open", () => {
  const db = openDb(":memory:");
  let last = "";
  const made = new Workspace({ all: (sql, ...p) => ((last = sql), db.all(sql, ...p)), tx: db.tx });
  made.people.open();
  const state = { type: "select", options: ["open", "sent"] };
  call(made, owner, "apply", { blueprint: { name: "x", collections: {
    customers: { fields: { name: { type: "text" } } }, bills: { fields: { name: { type: "text" } } },
    lines: { sort: "-date", index: [["date"], ["state", "date"]], fields: { bill: { type: "ref", to: "bills" }, state, customer: { type: "ref", to: "customers" }, date: { type: "date" }, note: { type: "text" } } },
  } } });
  for (const open of ["bill == null", "null == bill", "state == 'open'", "state == null"])
    for (const more of ["", " and date >= '2026-01-01' and date <= '2026-01-31'", " and note != 'x'"])
      for (const where of [`customer == 'c' and ${open}${more}`, `${open} and customer == 'c'${more}`]) {
        call(made, owner, "find", { collection: "lines", where });
        assert.match(String(db.all(`EXPLAIN QUERY PLAN ${last}`).map((r) => r.detail).find((d) => / r /.test(String(d)))), /SEARCH r USING INDEX \S+ \(f:customer=\?/, where);
      }
  // Alone, it still has its index.
  for (const where of ["bill == null", "state == 'open'"]) {
    call(made, owner, "find", { collection: "lines", where });
    assert.match(db.all(`EXPLAIN QUERY PLAN ${last}`).map((r) => r.detail).join(), /SEARCH r USING INDEX/, where);
  }
});

test("the end of a change asks the same number of questions for many records as for a few, and the refusal is about the first", () => {
  const db = openDb(":memory:");
  let asked: string[] = [];
  const made = new Workspace({ all: (sql, ...p) => (asked.push(sql), db.all(sql, ...p)), tx: db.tx }, () => new Date("2026-12-23T00:00:00Z"));
  made.people.open();
  const run = (op: string, input: Data) => ((asked = []), call(made, owner, op, input) as any);
  run("apply", { blueprint: { name: "x", collections: {
    parts: { fields: { code: { type: "text", unique: true }, group: { type: "text" }, open: { type: "boolean" }, left: { type: "rollup", from: "moves", via: "part", op: "sum", field: "qty" } }, unique: [{ fields: ["group"], where: "open" }], rules: [{ check: "left >= 0", message: "not enough" }] },
    moves: { fields: { part: { type: "ref", to: "parts" }, qty: { type: "number" } }, rules: [{ check: "qty != 0", message: "zero" }] },
  } } });
  const parts: string[] = run("create", { collection: "parts", records: Array.from({ length: 400 }, (_, i) => ({ code: `c${i}` })) }).ids;
  const reads = (count: number) => {
    const { ids } = run("create", { collection: "moves", records: parts.slice(0, count).map((part) => ({ part, qty: 1 })) });
    // Each record is written by itself, and what it refers to is looked up when it is.
    const made = asked.filter((sql) => /^\s*SELECT/.test(sql) && !/^SELECT 1 FROM "c_\w+" WHERE id = \?/.test(sql)).length;
    run("delete", { collection: "moves", ids });
    return [made, asked.filter((sql) => /^\s*SELECT/.test(sql) && !/WHERE id = \?/.test(sql)).length];
  };
  const [few, many] = [reads(10), reads(400)];
  assert.deepEqual(many, few);
  const refused = (op: string, input: Data) => {
    try {
      run(op, input);
    } catch (e: any) {
      return e.message;
    }
    return null;
  };
  const moves = (...some: [number, number][]) => refused("create", { collection: "moves", records: some.map(([i, qty]) => ({ part: parts[i], qty })) });
  assert.deepEqual([moves([0, 1], [1, -1], [2, 0]), moves([0, 1], [2, 0], [1, -1])], ["not enough", "zero"]);
  const set = (...some: [number, Data][]) => refused("update", { collection: "parts", records: some.map(([i, data]) => ({ id: parts[i], data })) });
  assert.match(set([1, { group: "a", open: true }], [2, { group: "b", open: true }], [3, { code: "c9" }], [4, { group: "b", open: true }]), /group/);
  assert.match(set([1, { group: "a", open: true }], [3, { code: "c9" }], [4, { group: "a" }]), /code/);
  assert.equal(set([1, { group: "a", open: true }], [2, { group: "a" }], [3, { code: "c4" }], [4, { code: "c3" }], [5, { code: "" }], [6, { code: "" }]), null);
  run("create", { collection: "moves", data: { part: parts[7], qty: 1 } });
  assert.match(refused("delete", { collection: "parts", ids: parts.slice(5, 9) }), /1 in moves refer to it/);
  assert.equal(refused("delete", { collection: "parts", ids: [parts[5], parts[6], parts[8]] }), null);
});

test("the rows of one change are found by it alone, however large the collection is", () => {
  const db = openDb(":memory:");
  const asked: string[] = [];
  const all: typeof db.all = (sql, ...params) => {
    if (/journal/.test(sql) && /^\s*(SELECT|WITH)/.test(sql)) asked.push(...db.all(`EXPLAIN QUERY PLAN ${sql}`, ...params).map((r) => String(r.detail)));
    return db.all(sql, ...params);
  };
  const made = new Workspace({ all, tx: db.tx }, () => new Date("2026-12-23T00:00:00Z"));
  made.people.open();
  call(made, owner, "apply", { blueprint: { name: "x", collections: { items: { fields: { title: { type: "text" } } } } } });
  call(made, owner, "create", { collection: "items", data: { title: "a" } });
  asked.length = 0;
  for (const more of [{}, { collection: "items" }, { by: "owner" }, { collection: "items", by: "owner" }]) call(made, owner, "changes", { state: "done", ...more });
  const inside = asked.filter((d) => /^(SEARCH|SCAN) [lsnm]\b/.test(d));
  assert.ok(inside.length > 8, asked.join("\n"));
  for (const d of inside) assert.match(d, /journal_tx/);
});

test("taking down what goes out costs a few questions, and nothing where nobody listens", async () => {
  const s = workspace();
  const blueprint = (when: Data): Data => ({
    name: "Shop",
    collections: {
      customers: { fields: { name: { type: "text" }, contract: { type: "file" } } },
      taken: { index: [["file", "by", "createdAt"]], fields: { file: { type: "text" }, by: { type: "text" }, rows: { type: "number" } } },
    },
    actions: { take: { input: { file: { type: "text" }, by: { type: "text" }, rows: { type: "number" } }, steps: [{ create: "taken", unless: "input.file != null and file == input.file and by == input.by and createdAt > now('-1h')", set: { file: "=input.file", by: "=input.by", rows: "=input.rows" } }] } },
    when,
  });
  s.do(owner, "apply", { blueprint: blueprint({}) });
  for (let i = 0; i < 10; i++) s.workspace.shelf.add(owner, { id: `file_${i}`, name: "c.pdf", type: "application/pdf", size: 1 });
  s.do(owner, "create", { collection: "customers", records: Array.from({ length: 500 }, (_, i) => ({ name: `c${i}`, contract: `file_${i % 10}` })) });
  s.do(owner, "create", { collection: "taken", records: Array.from({ length: 500 }, (_, i) => ({ file: `file_${i % 10}`, by: `m${i}` })) });
  const file = { id: "file_1", name: "c.pdf" };
  const open = () => s.workspace.events.opening(owner, file, { link: false });
  const take = () => s.workspace.events.exporting(owner, { collection: "customers" }, {});
  // One of them looks up the blueprint.
  assert.ok((await s.watch("opening a file nobody watches", open)) <= 1);
  assert.ok((await s.watch("an export nobody watches", take)) <= 1);
  s.do(owner, "apply", { blueprint: blueprint({ out: { on: ["customers.open", "customers.export"], run: "take", input: { file: "=happened.file", by: "=actor.id", rows: "=happened.rows" } } }) });
  const [first, again, exported] = [await s.watch("opening a file", open), await s.watch("opening it again", open), await s.watch("an export", take)];
  assert.ok(first <= 25 && again <= 12 && exported <= 25, `${first}, ${again}, ${exported}`);
});

test("writing down who reads costs a few questions, none when it was read before, and nothing where nobody wants it", async () => {
  const s = workspace();
  const reads = (value: unknown) => s.do(owner, "apply", { patch: { collections: { customers: { reads: value } } } });
  s.do(owner, "apply", { blueprint: { name: "Shop", collections: { customers: { sort: "name", fields: { name: { type: "text" }, n: { type: "number" } } } } } });
  s.do(owner, "create", { collection: "customers", records: Array.from({ length: 500 }, (_, i) => ({ name: `c${i}`, n: i })) });
  const find = (limit = 200) => () => s.do(banto, "find", { collection: "customers", limit });
  const plain = await s.watch("find", find());
  reads({ limit: 400, tell: 100 });
  const [first, again, more, refused] = [await s.watch("find", find()), await s.watch("find again", find()), await s.watch("find more", find(300)), await s.watch("find too many", () => assert.throws(find(500)))];
  assert.ok(plain <= 2 && first <= plain + 6 && again <= plain + 1 && more <= plain + 4 && refused <= plain + 5, `${plain}, ${first}, ${again}, ${more}, ${refused}`);
  for (const input of [{}, { by: "banto" }, { collection: "customers", id: "x" }, { collection: "customers", day: "2026-12-23" }]) assert.ok(await s.watch("reads", () => s.do(owner, "reads", input)) <= 3);
  s.workspace.reads.sweep(new Date("2030-01-01"));
  assert.ok(await s.watch("letting go of what is old", () => s.workspace.reads.sweep(new Date("2030-01-01"))) <= 3);
  reads(null);
  assert.ok(await s.watch("find", find()) <= plain);
});

test("looking for whose time is up goes along the rows a window at a time, and erasing asks for a batch, not for a record", async () => {
  const s = workspace();
  s.do(owner, "apply", { blueprint: { name: "Office", collections: {
    people: { search: true, erase: { when: "leftOn < today()", wait: "1d", deleted: "30d" }, fields: { name: { type: "text" }, leftOn: { type: "date" }, paid: { type: "rollup", from: "bills", via: "who", op: "sum", field: "total" } } },
    bills: { sort: "total", fields: { who: { type: "ref", to: "people" }, total: { type: "number" } } },
  } } });
  for (let k = 0; k < 2; k++) s.do(owner, "create", { collection: "people", records: Array.from({ length: 450 }, (_, i) => ({ name: `p${i}`, leftOn: i % 2 ? "2020-01-01" : null })) });
  s.workspace.expiry.limits.window = 1000;
  // The rows are gone through by their number, from where the last round ended.
  const first = await s.watch("a round that finds many", () => s.workspace.expiry.round());
  while (s.workspace.expiry.round());
  assert.ok(await s.watch("nothing to look at yet", () => s.workspace.expiry.round()) <= 2);
  s.clock.now = new Date(s.clock.now.getTime() + 2 * 86_400_000);
  const count = () => Number(s.all("SELECT count(*) AS n FROM c_people")[0]!.n);
  const many = await s.watch("a round that erases", () => s.workspace.expiry.round());
  assert.equal(count(), 700, "200 at a time");
  s.workspace.expiry.round();
  const few = await s.watch("a round that erases the last", () => s.workspace.expiry.round());
  assert.equal(count(), 450);
  assert.ok(first <= 8 && many <= few + 1 && many <= 60, `${first}, ${many}, ${few}`);
  assert.ok(await s.watch("erasures", () => s.do(owner, "erasures")) <= 6);
});

test("a trial takes records over a page at a time, and passing work on to it costs a few questions", async () => {
  const s = workspace();
  const copy = new Workspace(openDb(":memory:"), () => new Date(s.clock.now));
  s.workspace.trial.place = () => ({ hear: (message) => hear(copy, message, undefined), end: async () => {} });
  s.do(owner, "apply", { blueprint: { name: "Shop", collections: { customers: { sort: "name", reads: { limit: 9000 }, fields: { name: { type: "text" }, sum: { type: "rollup", from: "orders", via: "customer", op: "sum", field: "n" } } }, orders: { fields: { n: { type: "number" }, customer: { type: "ref", to: "customers" } } } } } });
  for (let i = 0; i < 6; i++) s.do(owner, "create", { collection: "customers", records: Array.from({ length: 500 }, (_, n) => ({ name: `c${i} ${n}` })) });
  const whole = await s.watch("start_trial", () => callAndWait(s.workspace, owner, "start_trial", {}, true));
  assert.equal(copy.db.all("SELECT count(*) n FROM c_customers")[0]!.n, 3000);
  const inside = (op: string, input: Data) => () => callAndWait(s.workspace, banto, "in_trial", { op, input }, true);
  const counts = [await s.watch("find in a trial", inside("find", { collection: "orders" })), await s.watch("reads in a trial", inside("find", { collection: "customers", limit: 200 }))];
  const plain = await s.watch("find", () => s.do(banto, "find", { collection: "orders" }));
  // Whether there is a trial at all costs nothing.
  assert.ok(whole <= 170 && counts[0]! <= 10 && counts[1]! <= 16 && plain <= 3, `${whole}, ${counts.join()}, ${plain}`);
});
