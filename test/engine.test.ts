import assert from "node:assert/strict";
import { test } from "node:test";
import { parseArgs } from "../src/args.ts";
import { validate } from "../src/blueprint.ts";
import { BantoError } from "../src/errors.ts";
import { PLUGINS } from "../src/plugins.ts";
import { PUBLIC } from "../src/actors.ts";
import { DAY, normalizeDateTime } from "../src/time.ts";
import type { Data } from "../src/types.ts";
import { voice } from "../src/messages.ts";
import { view } from "../src/view.ts";
import { as, banto, inUse, open, owner, preset, refuses } from "./helpers.ts";


test("every preset is a valid blueprint", () => {
  for (const name of ["booking", "stock", "news", "approval"]) assert.equal(validate(preset(name), PLUGINS).timezone, "Asia/Tokyo");
});

test("bookings: never over capacity, cancelling frees the seats, and only once", () => {
  const t = open(preset("booking"));
  const session = t.do(banto, "create", { collection: "sessions", data: { title: "摘み取り", startsAt: "2026-12-30 10:00", capacity: 4, price: 3000 } }).record;
  assert.equal(session.startsAt, "2026-12-30T01:00:00.000Z", "a time without an offset is local to the workspace");
  const left = () => t.do(owner, "get", { collection: "sessions", id: session.id }).record.left;
  const booking = t.do(PUBLIC, "book", { session: session.id, name: "山田", seats: 3 }).made.booking.id;
  assert.equal(left(), 1);
  const full = refuses("refused", () => t.do(PUBLIC, "book", { session: session.id, name: "佐藤", seats: 2 }));
  assert.match(full.message, /満席/);
  assert.equal(t.do(owner, "find", { collection: "bookings" }).records.length, 1, "a refused booking leaves nothing");
  refuses("refused", () => t.do(banto, "update", { collection: "bookings", id: booking, data: { seats: 5 } }), /満席/);
  t.do(banto, "cancel_booking", { id: booking });
  assert.equal(left(), 4);
  refuses("refused", () => t.do(banto, "cancel_booking", { id: booking }), /すでに取り消/);
  assert.equal(left(), 4);
  refuses("refused", () => t.do(owner, "update", { collection: "sessions", id: session.id, data: { capacity: 4, open: false } }) && t.do(PUBLIC, "book", { session: session.id, name: "鈴木", seats: 1 }), /受付は終わ/);
});

test("bookings: a job cancels requests nobody confirmed", () => {
  const t = open(preset("booking"));
  const session = t.do(owner, "create", { collection: "sessions", data: { title: "a", startsAt: "2027-01-30", capacity: 2 } }).record.id;
  const id = t.do(PUBLIC, "book", { session, name: "山田", seats: 2 }).made.booking.id;
  t.advance(DAY);
  t.workspace.tick();
  assert.equal(t.do(owner, "get", { collection: "bookings", id }).record.state, "requested");
  t.advance(1.1 * DAY);
  t.workspace.tick();
  const record = t.do(owner, "get", { collection: "bookings", id }).record;
  assert.equal(record.state, "cancelled");
  assert.equal(record.updatedBy, "system");
});

test("stock: if one line is short, neither order nor movement remains", () => {
  const t = open(preset("stock"));
  const make = (code: string) => t.do(owner, "create", { collection: "products", data: { code, name: code, price: 100 } }).record.id;
  const [a, b] = [make("A"), make("B")];
  t.do(banto, "receive", { id: a, qty: 10 });
  t.do(banto, "receive", { id: b, qty: 1 });
  refuses("refused", () => t.do(banto, "ship", { customer: "x", lines: [{ product: a, qty: 5 }, { product: b, qty: 2 }] }), /在庫が足りません/);
  assert.equal(t.do(owner, "find", { collection: "orders" }).records.length, 0);
  const stock = () => t.do(owner, "find", { collection: "products" }).records.map((r: Data) => r.stock);
  assert.deepEqual(stock(), [10, 1]);
  const order = t.do(banto, "ship", { customer: "x", lines: [{ product: a, qty: 4 }, { product: a, qty: 3 }, { product: b, qty: 1 }] }).made.order.id;
  assert.deepEqual(stock(), [3, 0]);
  t.do(banto, "return_order", { id: order });
  assert.deepEqual(stock(), [10, 1]);
  refuses("refused", () => t.do(banto, "return_order", { id: order }));
  t.do(owner, "adjust", { id: a, counted: 7 });
  assert.deepEqual(stock(), [7, 1]);
  refuses("forbidden", () => t.do(owner, "create", { collection: "moves", data: { product: a, qty: 99, kind: "receive" } }), /only by an action/);
  refuses("refused", () => t.do(owner, "create", { collection: "products", data: { code: "A", name: "x", price: 1 } }), /品番/);
});

test("claims: see only your own, cannot approve them, and rules hold when the amount changes later", () => {
  const t = open(preset("approval"));
  const hana = t.member("hana", "employee");
  const taro = t.member("taro", "employee");
  const boss = t.member("boss", "boss");
  const mine = t.do(hana, "create", { collection: "expenses", data: { title: "文具", amount: 800 } }).record;
  assert.equal(mine.applicant, "hana");
  assert.equal(mine.usedOn, "2026-12-23");
  refuses("forbidden", () => t.do(hana, "create", { collection: "expenses", data: { title: "x", amount: 1, applicant: "taro" } }));
  assert.equal(t.do(taro, "find", { collection: "expenses" }).records.length, 0);
  refuses("not_found", () => t.do(taro, "get", { collection: "expenses", id: mine.id }));
  refuses("not_found", () => t.do(taro, "submit", { id: mine.id }));
  refuses("not_found", () => t.do(hana, "approve_expense", { id: mine.id }), /no operation/);
  t.do(hana, "update", { collection: "expenses", id: mine.id, data: { amount: 12000 } });
  refuses("refused", () => t.do(hana, "submit", { id: mine.id }), /領収書/);
  t.do(hana, "update", { collection: "expenses", id: mine.id, data: { amount: 900 } });
  t.do(hana, "submit", { id: mine.id });
  refuses("forbidden", () => t.do(hana, "update", { collection: "expenses", id: mine.id, data: { amount: 9000 } }));
  t.do(boss, "approve_expense", { id: mine.id });
  const own = t.do(boss, "create", { collection: "expenses", data: { title: "会食", amount: 900 } }).record.id;
  t.do(boss, "submit", { id: own });
  refuses("refused", () => t.do(boss, "approve_expense", { id: own }), /自分の申請/);
});

test("news: publishing is one action; publishing later and taking down depend on time alone", () => {
  const t = open(preset("news"));
  const writer = t.member("ai", "writer", "agent");
  const editor = t.member("ed", "editor");
  const id = t.do(writer, "create", { collection: "news", data: { title: "年末年始", body: "# 休みます", endAt: "2027-01-05" } }).record.id;
  assert.deepEqual(t.do(PUBLIC, "find", { collection: "news" }).records, []);
  const asked = t.do(writer, "publish", { id, at: "2026-12-25 09:00" });
  assert.ok(asked.change);
  t.do(editor, "decide", { change: asked.change, approve: true });
  assert.deepEqual(t.do(PUBLIC, "find", { collection: "news" }).records, []);
  t.advance(3 * DAY);
  const [seen] = t.do(PUBLIC, "find", { collection: "news", html: true }).records;
  assert.equal(seen.body, "<h1>休みます</h1>\n");
  assert.equal("state" in seen, false);
  t.advance(12 * DAY);
  refuses("not_found", () => t.do(PUBLIC, "get", { collection: "news", id }));
  const sent = t.do(PUBLIC, "create", { collection: "inquiries", data: { name: "客", email: "a@b.jp", message: "質問" } });
  assert.deepEqual(Object.keys(sent.record), ["id"], "someone who cannot read it only gets the id");
  refuses("not_found", () => t.do(PUBLIC, "find", { collection: "inquiries" }));
  refuses("forbidden", () => t.do(PUBLIC, "create", { collection: "inquiries", data: { name: "客", email: "a@b.jp", message: "x", done: true } }));
});

const secretWorkspace = {
  name: "s",
  collections: {
    clients: { fields: { name: { type: "text", required: true }, secret: { type: "text" }, sales: { type: "member" }, boss: { type: "ref", to: "clients" }, hint: { type: "formula", expr: "len(secret)" } } },
    hidden: { fields: { code: { type: "text" } } },
    deals: { fields: { client: { type: "ref", to: "clients" }, hidden: { type: "ref", to: "hidden" }, title: { type: "text" } } },
  },
  roles: {
    sales: {
      can: {
        clients: { read: { where: "sales == actor.id", fields: ["name", "boss"] }, update: { where: "sales == actor.id", fields: ["name", "sales"] } },
        deals: { read: true, create: true },
      },
    },
  },
};

test("hidden fields and records do not leak through search, sort, summaries, references or expand", () => {
  const t = open(secretWorkspace);
  const sales = t.member("s1", "sales");
  t.member("s2", "sales");
  const boss = t.do(owner, "create", { collection: "clients", data: { name: "親会社", secret: "zzz", sales: "s2" } }).record.id;
  const mine = t.do(owner, "create", { collection: "clients", data: { name: "自分の客", secret: "abc", sales: "s1", boss } }).record.id;
  const hidden = t.do(owner, "create", { collection: "hidden", data: { code: "42" } }).record.id;
  t.do(owner, "create", { collection: "deals", data: { title: "商談", client: boss, hidden } });
  const find = (input: Data) => t.do(sales, "find", { collection: "clients", ...input });
  assert.deepEqual(find({}).records, [{ id: mine, version: 1, name: "自分の客", boss }]);
  for (const input of [{ where: "secret == 'abc'" }, { sort: "secret" }, { where: "startsWith(secret,'a')" }, { where: "hint == 3" }, { where: "boss.secret == 'zzz'" }, { where: "createdBy == 'owner'" }])
    refuses("invalid", () => find(input), /cannot be used/);
  assert.equal(find({ search: "abc" }).records.length, 0);
  assert.equal(find({ where: "boss.name == '親会社'" }).records.length, 0, "records out of reach stay hidden through references");
  assert.equal(find({ expand: ["boss"] }).records[0].boss, null);
  refuses("invalid", () => t.do(sales, "summarize", { collection: "clients", measures: { x: "max(secret)" } }));
  refuses("invalid", () => t.do(sales, "summarize", { collection: "clients", group: ["secret"] }));
  refuses("invalid", () => t.do(sales, "find", { collection: "deals", where: "hidden.code == '42'" }));
  assert.equal(t.do(sales, "find", { collection: "deals", where: "client.name == '親会社'" }).records.length, 0);
  assert.deepEqual(t.do(sales, "summarize", { collection: "deals", group: ["client.name"] }).rows, [{ "client.name": null, count: 1 }]);
  refuses("not_found", () => t.do(sales, "find", { collection: "hidden" }));
  refuses("not_found", () => t.do(sales, "get", { collection: "nothing", id: "x" }));
  refuses("invalid", () => t.do(sales, "create", { collection: "deals", data: { client: boss } }), /there is no/);
  refuses("not_found", () => t.do(sales, "update", { collection: "clients", id: boss, data: { name: "x" } }));
  refuses("not_found", () => t.do(sales, "update", { collection: "clients", id: mine, data: { sales: "s2" } }), undefined);
  assert.equal(t.do(owner, "get", { collection: "clients", id: mine }).record.sales, "s1", "giving it away leaves the condition, so it is refused");
  const seen = t.do(sales, "describe");
  assert.deepEqual(Object.keys(seen.collections), ["clients", "deals"]);
  assert.equal(JSON.stringify(seen).includes("secret"), false);
});

const plain = {
  name: "p", timezone: "Asia/Tokyo",
  collections: {
    items: {
      fields: {
        name: { type: "text" }, n: { type: "number" }, on: { type: "boolean" }, day: { type: "date" }, at: { type: "datetime" },
        tags: { type: "select", options: ["a", "b", "c"], multiple: true }, twice: { type: "formula", expr: "n * 2" },
      },
    },
  },
};

test("expressions: null, precedence, arrays and text", () => {
  const t = open(plain);
  t.do(owner, "create", { collection: "items", records: [
    { name: "O'Reilly \"x\"", n: 1, on: true, tags: ["a", "b"], day: "2026-12-01", at: "2026-12-31T15:30:00Z" },
    { name: "ＢＢ", n: 2, on: false, tags: ["c"] },
    { name: null, n: null },
  ] });
  const count = (where: string) => t.do(owner, "find", { collection: "items", where }).records.length;
  const cases: [string, number][] = [
    ["n == null", 1], ["n != 1", 2], ["n > 0", 2], ["not (n > 0)", 0], ["not n == 1", 2],
    ["n == 1 or n == 2 and on", 1], ["(n == 1 or n == 2) and not on", 1], ["n in [1, 2, 3]", 2], ["n in []", 0],
    ["has(tags, 'a')", 1], ["'c' in tags", 1], ["name == 'O\\'Reilly \"x\"'", 1], ["name == \"' OR 1=1 --\"", 0],
    ["empty(name)", 1], ["empty(tags)", 1], ["name & '!' == '!'", 1], ["n + 1 * 2 == 4", 1], ["-n < 0", 2], ["n / 2 == 0.5", 1],
    ["date(at) == '2027-01-01'", 1], ["month(day) == '2026-12'", 1], ["add(day, 1, 'months') == '2027-01-01'", 1], ["days(day, today()) == 22", 1],
    ["if(on, n, 0) == 1", 1], ["coalesce(n, 9) == 9", 1], ["floor(-1.5) == -2", 3], ["twice == 4", 1], ["on == true", 1], ["createdAt >= now('-1d')", 3],
  ];
  for (const [where, expected] of cases) assert.equal(count(where), expected, where);
  for (const where of ["n = 1", "n ==", "nope == 1", "1; DROP TABLE x", "n < 1 < 2", "evil(n)", "(".repeat(60) + "1" + ")".repeat(60), "[1]", "name.x == 1", "now('x')"])
    refuses("invalid", () => count(where));
});

test("lists: paging misses and repeats nothing, even with equal values and null", () => {
  const t = open(plain);
  t.do(owner, "create", { collection: "items", records: Array.from({ length: 57 }, (_, i) => ({ name: `r${i}`, n: i % 4 ? i % 7 : null })) });
  for (const sort of ["n", "-n", "-twice,name", "-createdAt", "n,-name"]) {
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = t.do(owner, "find", { collection: "items", sort, limit: 10, ...(cursor ? { cursor } : {}) });
      seen.push(...page.records.map((r: Data) => r.id as string));
      cursor = page.next ?? undefined;
    } while (cursor);
    assert.equal(new Set(seen).size, 57, sort);
    assert.equal(seen.length, 57, sort);
    assert.deepEqual(seen, t.do(owner, "find", { collection: "items", sort, limit: 500 }).records.map((r: Data) => r.id), sort);
  }
  refuses("invalid", () => t.do(owner, "find", { collection: "items", cursor: "x" }));
});

test("writes: every wrong value is reported at once and nothing remains", () => {
  const t = open(plain);
  const e = refuses("invalid", () => t.do(owner, "create", { collection: "items", data: { name: 1, n: "x", on: "yes", day: "2026-02-30", at: "いつか", tags: "a", twice: 3, zzz: 1 } }));
  assert.equal((e.details as unknown[]).length, 8);
  refuses("invalid", () => t.do(owner, "create", { collection: "items", records: [{ name: "ok" }, { n: "x" }] }), /Item 2/);
  assert.equal(t.do(owner, "find", { collection: "items" }).records.length, 0);
});

test("updates: an old version stops, and fields not sent stay", () => {
  const t = open(plain);
  const r = t.do(owner, "create", { collection: "items", data: { name: "a", n: 1 } }).record;
  assert.equal(t.do(banto, "update", { collection: "items", id: r.id, version: 1, data: { n: 2 } }).record.version, 2);
  refuses("conflict", () => t.do(owner, "update", { collection: "items", id: r.id, version: 1, data: { n: 3 } }));
  const now = t.do(owner, "get", { collection: "items", id: r.id }).record;
  assert.deepEqual([now.name, now.n, now.createdBy, now.updatedBy], ["a", 2, "owner", "banto"]);
});

test("requestId: sending again counts once; other content is refused", () => {
  const t = open(preset("stock"));
  const id = t.do(owner, "create", { collection: "products", data: { code: "A", name: "a", price: 1 } }).record.id;
  const first = t.do(banto, "receive", { id, qty: 3, requestId: "r1" });
  assert.deepEqual(t.do(banto, "receive", { id, qty: 3, requestId: "r1" }), first);
  assert.equal(t.do(owner, "get", { collection: "products", id }).record.stock, 3);
  refuses("conflict", () => t.do(banto, "receive", { id, qty: 4, requestId: "r1" }));
  t.do(owner, "receive", { id, qty: 4, requestId: "r1" });
  assert.equal(t.do(owner, "get", { collection: "products", id }).record.stock, 7, "not mixed up with someone else's id");
});

test("preview: shows the changes and makes none", () => {
  const t = open(preset("stock"));
  const id = t.do(owner, "create", { collection: "products", data: { code: "A", name: "a", price: 1 } }).record.id;
  const seen = t.do(banto, "receive", { id, qty: 3, preview: true });
  assert.equal(seen.preview, true);
  assert.equal(seen.changes[0].after.qty, 3);
  assert.equal(t.do(owner, "get", { collection: "products", id }).record.stock, 0);
  assert.equal(t.do(owner, "changes", { state: "done", collection: "moves" }).changes.length, 0);
  assert.ok(t.do(banto, "save_member", { id: "x", role: "manager", preview: true }).needsApproval);
});

test("delete: not while in use; can be undone; purge leaves no trace", () => {
  const t = open(preset("booking"));
  const session = t.do(owner, "create", { collection: "sessions", data: { title: "a", startsAt: "2027-01-30", capacity: 2 } }).record.id;
  const booking = t.do(owner, "create", { collection: "bookings", data: { name: "個人の名前", session, seats: 1 } });
  const id = booking.record.id;
  refuses("refused", () => t.do(owner, "delete", { collection: "sessions", id: session }), /1 in bookings refer/);
  const gone = t.do(owner, "delete", { collection: "bookings", id });
  refuses("not_found", () => t.do(owner, "get", { collection: "bookings", id }));
  t.do(owner, "undo", { change: gone.change });
  assert.equal(t.do(owner, "get", { collection: "bookings", id }).record.name, "個人の名前");
  refuses("refused", () => t.do(owner, "purge", { collection: "bookings", id }), /Delete it first/);
  t.do(owner, "delete", { collection: "bookings", id });
  t.do(owner, "purge", { collection: "bookings", id });
  for (const table of ["journal", "changes", "requests", "outbox", "c_bookings"])
    assert.equal(JSON.stringify(t.db.all(`SELECT * FROM ${table}`)).includes("個人の名前"), false, table);
});

test("undo brings back no reference to what was deleted since", () => {
  const { do: go } = open({ name: "T", collections: { rooms: { fields: { name: { type: "text" } } }, tags: { fields: { name: { type: "text" } } }, stays: { fields: { room: { type: "ref", to: "rooms" }, tags: { type: "ref", to: "tags", multiple: true } } } } });
  const add = (collection: string, data = {}) => go(owner, "create", { collection, data }).record.id;
  const [room, tag] = [add("rooms"), add("tags")];
  for (const [collection, id, data] of [["rooms", room, { room }], ["tags", tag, { tags: [tag] }]] as const) {
    const stay = add("stays", data);
    const { change: tx } = go(owner, "delete", { collection: "stays", id: stay });
    const gone = go(owner, "delete", { collection, id });
    refuses("conflict", () => go(owner, "undo", { change: tx }), /deleted since/);
    go(owner, "undo", { change: gone.change });
    go(owner, "undo", { change: tx });
    assert.deepEqual(go(owner, "get", { collection: "stays", id: stay }).record[Object.keys(data)[0]!], Object.values(data)[0]);
  }
});

test("undo: reverses one whole call, and stops if something changed since", () => {
  const t = open(preset("stock"));
  const id = t.do(owner, "create", { collection: "products", data: { code: "A", name: "a", price: 1 } }).record.id;
  t.do(owner, "receive", { id, qty: 5 });
  const shipped = t.do(owner, "ship", { customer: "x", lines: [{ product: id, qty: 1 }, { product: id, qty: 2 }] });
  const stock = () => t.do(owner, "get", { collection: "products", id }).record.stock;
  assert.equal(stock(), 2);
  const undone = t.do(owner, "undo", { change: shipped.change });
  assert.equal(stock(), 5);
  assert.equal(t.do(owner, "find", { collection: "orders" }).records.length, 0);
  t.do(owner, "undo", { change: undone.change });
  assert.equal(stock(), 2, "undoing the undo");
  const again = t.do(owner, "undo", { change: shipped.change });
  assert.equal(stock(), 5, "what was undone since does not count as a change");
  refuses("conflict", () => t.do(owner, "undo", { change: shipped.change }));
  t.do(owner, "undo", { change: again.change });
  const order = t.do(owner, "find", { collection: "orders" }).records[0].id;
  t.do(owner, "return_order", { id: order });
  const first = t.do(owner, "changes", { state: "done", collection: "moves", limit: 50 }).changes.at(-1);
  refuses("refused", () => {
    t.do(owner, "ship", { customer: "y", lines: [{ product: id, qty: 5 }] });
    t.do(owner, "undo", { change: first.change });
  }, /在庫が足りません/);
});

test("requests: only people approve, and never their own", () => {
  const t = open(preset("booking"));
  const session = t.do(owner, "create", { collection: "sessions", data: { title: "a", startsAt: "2027-01-30", capacity: 9, price: 3000 } }).record.id;
  const book = () => t.do(owner, "create", { collection: "bookings", data: { name: "山田", session, seats: 3 } }).record.id;
  const staff = t.member("uketsuke", "staff");
  const manager = t.member("ten", "manager");
  const robot = t.member("robo", "manager", "agent");
  const id = book();
  const ask = t.do(staff, "cancel_booking", { id, refund: 9000 }).change;
  assert.equal(t.do(owner, "get", { collection: "bookings", id }).record.state, "requested", "nothing has changed yet");
  refuses("forbidden", () => t.do(staff, "decide", { change: ask, approve: true }));
  refuses("forbidden", () => t.do(robot, "decide", { change: ask, approve: true }));
  refuses("forbidden", () => t.workspace.requests.decide(banto, { change: ask, approve: true }));
  refuses("forbidden", () => t.do(banto, "decide", { change: ask, approve: true }));
  const done = t.do(manager, "decide", { change: ask, approve: true });
  assert.equal(done.state, "done");
  const entry = t.do(owner, "changes", { state: "done", collection: "bookings", id }).changes[0];
  assert.deepEqual([entry.by, entry.approvedBy], ["uketsuke", "ten"]);
  refuses("conflict", () => t.do(manager, "decide", { change: ask, approve: true }), /already decided/);
  assert.equal(t.do(staff, "changes", { change: ask }).state, "done");
  assert.equal(t.do(staff, "cancel_booking", { id: book(), refund: 100 }).done, "cancel_booking", "a small refund goes through");
  const no = t.do(staff, "cancel_booking", { id: book(), refund: 9000 }).change;
  t.do(owner, "decide", { change: no, approve: false, note: "先方に確認" });
  assert.equal(t.do(staff, "changes", { change: no }).note, "先方に確認");
});

test("requests: do not run if the outcome differs from what was seen; a new day alone is fine", () => {
  const t = open(preset("approval"));
  const boss = t.member("boss", "boss");
  const hana = t.member("hana", "employee");
  const ai = t.member("keiri", "accounting", "agent");
  const file = "file_x";
  t.workspace.shelf.add(hana, { id: file, name: "r.pdf", type: "application/pdf", size: 1 });
  const make = () => {
    const id = t.do(hana, "create", { collection: "expenses", data: { title: "機材", amount: 80000, receipt: file } }).record.id;
    t.do(hana, "submit", { id });
    t.do(boss, "approve_expense", { id });
    return { id, ask: t.do(ai, "pay", { id }).change };
  };
  const a = make();
  t.advance(DAY);
  t.do(owner, "decide", { change: a.ask, approve: true });
  assert.equal(t.do(owner, "get", { collection: "expenses", id: a.id }).record.paidOn, "2026-12-24", "paid on the day it ran");
  const b = make();
  t.do(owner, "update", { collection: "expenses", id: b.id, data: { amount: 90000 } });
  refuses("conflict", () => t.do(owner, "decide", { change: b.ask, approve: true }), /differ from what was approved/);
  assert.equal(t.do(owner, "get", { collection: "expenses", id: b.id }).record.state, "approved");
  assert.equal(t.do(ai, "changes", { change: b.ask }).state, "failed");
  const c = make();
  t.do(owner, "save_member", { id: "keiri", disabled: true });
  refuses("refused", () => t.do(owner, "decide", { change: c.ask, approve: true }), /no longer a member/);
});

test("blueprint: what can be undone goes through; removing a stop, or sending data outside, asks", () => {
  const t = open(preset("booking"));
  inUse(t.workspace);
  const free: Data[] = [
    { collections: { bookings: { fields: { tel: { type: "text", label: "電話" } } }, faq: { fields: { q: { type: "text" } } } } },
    { collections: { sessions: { rules: null } } },
    { collections: { faq: null } },
    { collections: { bookings: { fields: { note: { maxLength: 50 } } } } },
    { actions: { wipe: { on: "bookings", steps: [{ delete: true }] } } },
    { roles: { helper: { can: { sessions: "read" } } } },
    { actions: { wipe: { ask: true } } },
    // The confirmation of the action holds a job too.
    { jobs: { nightly: { every: "1d", run: "wipe", where: "seats > 0" } } },
  ];
  for (const patch of free) assert.ok(t.do(banto, "apply", { patch }).revision, JSON.stringify(patch));
  const rev = t.workspace.rev;
  const risky: Data[] = [
    { roles: { public: { can: { bookings: "read" } } } },
    { hooks: { leak: { on: "bookings.create", url: "https://example.com" } } },
    { actions: { cancel_booking: { ask: null } } },
    { actions: { cancel_booking: { require: [] } } },
    { actions: { wipe: null }, jobs: null },
    { collections: { bookings: { fields: { refund: { locked: false } } } } },
    { actions: { force: { on: "bookings", steps: [{ set: { refund: 99999 } }] } } },
    { inbox: { pay: { verify: "stripe", secret: "$PAY", run: "wipe", id: "=id" } } },
  ];
  for (const patch of risky) {
    assert.equal(t.do(banto, "plan", { patch }).needsApproval, true, JSON.stringify(patch));
    assert.ok(t.do(banto, "apply", { patch }).state === "waiting", JSON.stringify(patch));
  }
  assert.equal(t.workspace.rev, rev);
  assert.ok(t.do(banto, "apply", { revision: 1 }).state === "waiting", "going back to a revision cannot remove a stop either");
  const asks = t.do(owner, "changes", { state: "waiting" }).changes;
  t.do(owner, "decide", { change: asks[1].change, approve: true });
  assert.equal(t.workspace.rev, rev + 1);
  refuses("conflict", () => t.do(owner, "decide", { change: asks[2].change, approve: true }), /blueprint changed/);
});

test("confirmations: banto's everyday work never stops; only what cannot be undone and what was set asks", () => {
  const t = open(preset("booking"));
  const session = t.do(banto, "create", { collection: "sessions", data: { title: "a", startsAt: "2027-01-30", capacity: 9, price: 6000 } }).record.id;
  const book = () => t.do(banto, "book", { session, name: "山田", seats: 1 }).made.booking.id;
  const [a, b, c] = [book(), book(), book()];
  const gone = t.do(banto, "delete", { collection: "bookings", id: a });
  assert.equal(gone.deleted, a);
  t.do(banto, "undo", { change: gone.change });
  t.do(banto, "undo", { change: t.do(owner, "update", { collection: "bookings", id: a, data: { name: "別名" } }).change });
  assert.ok(t.do(banto, "cancel_booking", { id: b, refund: 5000 }).done);
  assert.ok(t.do(banto, "cancel_booking", { id: c, refund: 6000 }).state === "waiting", "a condition that was set applies to banto too");
  assert.ok(t.do(owner, "cancel_booking", { id: c, refund: 6000 }).done, "someone who may approve it is not asked");
  t.do(banto, "delete", { collection: "bookings", id: a });
  assert.ok(t.do(banto, "purge", { collection: "bookings", id: a }).state === "waiting");
});

test("a request taken back cannot be approved, and only the one who asked takes it back", () => {
  const t = open(preset("booking"));
  const session = t.do(banto, "create", { collection: "sessions", data: { title: "a", startsAt: "2027-01-30", capacity: 9, price: 6000 } }).record.id;
  const id = t.do(banto, "book", { session, name: "山田", seats: 1 }).made.booking.id;
  const ask = t.do(banto, "cancel_booking", { id, refund: 6000 }).change;
  refuses("not_found", () => t.do(t.member("s", "staff"), "withdraw", { change: ask }));
  assert.equal(t.do(banto, "withdraw", { change: ask, note: "やめた" }).state, "withdrawn");
  refuses("conflict", () => t.do(owner, "decide", { change: ask, approve: true }), /withdrawn/);
  refuses("conflict", () => t.do(banto, "withdraw", { change: ask }));
  assert.equal(t.workspace.requests.slip(ask, owner).state, "withdrawn");
});

test("the page shows who is erased for good, without the request keeping it; a record without a text goes by what it refers to", () => {
  const t = open({ name: "x", collections: {
    customers: { label: "顧客", fields: { name: { type: "text", label: "名前" }, phone: { type: "text", label: "電話" } } },
    quotes: { label: "見積書", fields: { customer: { type: "ref", to: "customers", label: "顧客" }, off: { type: "number", label: "値引き" } }, ask: { update: "off > 10" } },
  } });
  const a = t.do(banto, "create", { collection: "customers", data: { name: "山田 花子", phone: "090-1" } }).record.id;
  const q = t.do(banto, "create", { collection: "quotes", data: { customer: a, off: 0 } }).record.id;
  const held = t.do(banto, "update", { collection: "quotes", id: q, data: { off: 20 } }).change;
  assert.equal(view(t.workspace.requests.slip(held, owner), voice("ja")).title, "見積書「山田 花子」を変える");
  t.do(banto, "withdraw", { change: held });
  t.do(banto, "delete", { collection: "quotes", id: q });
  t.do(banto, "delete", { collection: "customers", id: a });
  const ask = t.do(banto, "purge", { collection: "customers", id: a }).change;
  const shown = view(t.workspace.requests.slip(ask, null), voice("ja"));
  assert.equal(shown.title, "顧客「山田 花子」：完全に消す");
  assert.doesNotMatch(JSON.stringify(t.workspace.requests.slip(ask, null)), /090-1/, "not to everyone who has the link");
  assert.equal(t.workspace.requests.slip(ask, null).hidden, true);
  assert.deepEqual(view(t.workspace.requests.slip(ask, owner), voice("ja")).sections[0]!.rows.map((r) => [r.label, r.before]), [["名前", "山田 花子"], ["電話", "090-1"]]);
  assert.equal(JSON.stringify(t.db.all("SELECT * FROM changes WHERE id = ?", ask)).includes("山田"), false);
  t.do(owner, "decide", { change: ask, approve: true });
  assert.equal(JSON.stringify(t.workspace.requests.slip(ask, owner)).includes("山田"), false);
});

test("people and keys: banto may ask, the owner always approves, and only they see the key", () => {
  const t = open(preset("booking"));
  const yes = (r: any) => t.do(owner, "decide", { change: r.change, approve: true }).result;
  yes(t.do(banto, "save_member", { id: "hanako", name: "花子", role: "manager" }));
  const invited = t.do(banto, "invite", { member: "hanako" });
  const { key } = yes(invited);
  assert.equal(t.workspace.people.authenticate(key).scope, "join");
  const made = t.do(banto, "issue_key", { member: "banto" });
  const secret = yes(made).key;
  assert.equal(t.workspace.people.authenticate(secret).actor.id, "banto");
  for (const s of [key, secret]) assert.equal(JSON.stringify([t.do(banto, "changes"), t.db.all("SELECT * FROM changes"), t.db.all("SELECT * FROM journal")]).includes(s), false);
  refuses("forbidden", () => t.do(t.member("s", "staff"), "invite", { member: "owner" }));
  yes(t.do(banto, "revoke_key", { id: t.do(banto, "members").members.find((m: any) => m.id === "banto").keys.at(-1).id }));
  refuses("unauthorized", () => t.workspace.people.authenticate(secret));
});

test("the page: before the person is checked it shows only what the one who asked may see", () => {
  const bp = preset("booking");
  bp.roles!.staff!.can!.bookings = { read: { fields: ["name", "state"] } };
  const t = open(bp);
  const session = t.do(owner, "create", { collection: "sessions", data: { title: "a", startsAt: "2027-01-30", capacity: 9, price: 987654321 } }).record.id;
  const id = t.do(owner, "create", { collection: "bookings", data: { name: "山田", session, seats: 1 } }).record.id;
  const ai = t.member("ai", "staff", "agent");
  const ask = t.do(ai, "cancel_booking", { id, refund: 987654321 }).change;
  const seen = t.workspace.requests.slip(ask, null);
  assert.equal(seen.hidden, true);
  assert.equal(JSON.stringify(seen).includes("987654321"), false);
  const full = t.workspace.requests.slip(ask, owner);
  assert.equal(full.hidden, false);
  assert.equal((full.changes![0]!.after as Data).refund, 987654321);
  refuses("forbidden", () => t.workspace.requests.slip(ask, t.member("x", "staff")));
});

test("blueprint: every mistake is reported at once", () => {
  const e = refuses("invalid", () => open({
    name: "x", nope: 1,
    collections: { a: { fields: { t: { type: "txt" }, s: { type: "select" }, r: { type: "ref", to: "zzz" }, id: { type: "text" }, and: { type: "text" } } }, "B-1": { fields: {} } },
    actions: { create: { steps: [] }, go: { on: "none", steps: [{}] } },
    jobs: { j: { every: "1s", run: "zz" } },
  }));
  assert.ok((e.details as unknown[]).length >= 10, JSON.stringify(e.details, null, 1));
  const f = refuses("invalid", () => open({
    name: "x",
    collections: { a: { fields: { x: { type: "formula", expr: "y" }, y: { type: "formula", expr: "x" }, z: { type: "formula", expr: "nope + 1" } }, rules: [{ check: "z >", message: "m" }] } },
    roles: { r: { can: { a: { read: { where: "actor.idd == 1" } } } } },
  }));
  assert.equal((f.details as unknown[]).length, 5);
});

test("blueprint: values and journal follow a rename; a removed field comes back with its values", () => {
  const t = open(plain);
  const made = t.do(owner, "create", { collection: "items", data: { name: "a", n: 7, on: true, tags: ["a"] } });
  const id = made.record.id;
  const changed = t.do(owner, "update", { collection: "items", id, data: { n: 8 } });
  t.do(owner, "apply", { rename: { "items.n": "count", "items.tags": "labels", "items.on": "active" }, patch: { collections: { items: { fields: { twice: { expr: "count * 2" } } } } } });
  let r = t.do(owner, "get", { collection: "items", id }).record;
  assert.deepEqual([r.count, r.twice, r.labels, r.active, "n" in r], [8, 16, ["a"], true, false]);
  t.do(owner, "undo", { change: changed.change });
  assert.equal(t.do(owner, "get", { collection: "items", id }).record.count, 7);
  t.do(owner, "apply", { patch: { collections: { items: { fields: { name: null } } } } });
  assert.equal("name" in t.do(owner, "update", { collection: "items", id, data: { count: 1 } }).record, false);
  t.do(owner, "apply", { revision: 2 });
  r = t.do(owner, "get", { collection: "items", id }).record;
  assert.deepEqual([r.name, r.count], ["a", 1]);
  const plan = t.do(owner, "plan", { patch: { collections: { items: { fields: { name: { required: true }, count: { min: 5 } } } } } });
  assert.deepEqual(plan.misfits.map((m: Data) => [m.collection, m.count]), [["items", 1]]);
  assert.equal(t.do(owner, "apply", { patch: {} }).revision, 4, "no change, no new revision");
});

test("summaries: totals by group, within permissions", () => {
  const t = open(preset("booking"));
  const s = ["x", "y"].map((title) => t.do(owner, "create", { collection: "sessions", data: { title, startsAt: "2027-01-30", capacity: 20, price: 100 } }).record.id);
  t.do(owner, "create", { collection: "bookings", records: [1, 2, 3].map((seats) => ({ name: "n", seats, session: s[seats % 2] })) });
  assert.deepEqual(t.do(owner, "summarize", { collection: "bookings", group: ["session.title"], measures: { 人数: "sum(seats)", 売上: "sum(amount)" }, sort: "-人数" }).rows,
    [{ "session.title": "y", 人数: 4, 売上: 400 }, { "session.title": "x", 人数: 2, 売上: 200 }]);
  assert.deepEqual(t.do(owner, "summarize", { collection: "bookings", where: "seats > 1" }).rows, [{ count: 2 }]);
  refuses("invalid", () => t.do(owner, "summarize", { collection: "bookings", measures: { x: "sum(seats); drop" } }));
});

test("limits, and messages to the outside", () => {
  const bp = preset("news");
  bp.hooks = {
    slack: { on: "inquiries.create", when: "contains(message, '至急')", url: "$SLACK", body: { text: "='問い合わせ: ' & name", tags: ["a"] } },
    ask: { on: "ask.create", url: "https://example.com/a", body: { text: "=ask.title & ' ' & ask.url" } },
  };
  const t = open(bp);
  const visitor = { ...PUBLIC, origin: "1.1.1.1" };
  const send = (message: string, who = visitor) => t.do(who, "create", { collection: "inquiries", data: { name: "客", email: "a@b.jp", message } });
  send("至急お願いします");
  send("普通");
  const [m, ...rest] = t.workspace.post.due();
  assert.equal(rest.length, 0);
  assert.deepEqual([m!.url, JSON.parse(m!.body)], ["$SLACK", { text: "問い合わせ: 客", tags: ["a"] }]);
  assert.equal(t.workspace.post.due().length, 0, "one being sent is not taken twice");
  t.workspace.post.settle(m!.id, m!.attempts, "HTTP 500");
  t.advance(40_000);
  assert.equal(t.workspace.post.due()[0]!.attempts, 2);
  for (let i = 0; i < 8; i++) send("a");
  refuses("too_many", () => send("a"));
  send("別の人", { ...visitor, origin: "2.2.2.2" });
  t.advance(3_600_000);
  send("時間が経てば送れる");
  t.workspace.base = "https://workspace.example";
  const writer = t.member("w", "writer", "agent");
  const id = t.do(writer, "create", { collection: "news", data: { title: "t", body: "b" } }).record.id;
  t.do(writer, "publish", { id });
  const told = t.workspace.post.due().find((x) => x.url === "https://example.com/a")!;
  assert.match(told.body, /公開する https:\/\/workspace\.example\/ask\/tx_/, "the link to approve can go where people already look");
});

test("moving: keys and journal work after loading into an empty workspace", () => {
  const t = open(preset("stock"));
  const { key } = t.do(owner, "issue_key", { member: "banto" });
  const id = t.do(owner, "create", { collection: "products", data: { code: "A", name: "a", price: 1 } }).record.id;
  const received = t.do(owner, "receive", { id, qty: 5 });
  const tables = Object.fromEntries(t.do(owner, "dump").tables.map((table: string) => [table, t.do(owner, "dump", { table }).rows]));
  const to = open();
  assert.deepEqual(to.do(owner, "load", { tables }), { loaded: 2, revision: 1 });
  assert.equal(to.workspace.people.authenticate(key).actor.id, "banto");
  to.do(owner, "undo", { change: received.change });
  assert.equal(to.do(owner, "get", { collection: "products", id }).record.stock, 0);
  refuses("refused", () => to.do(owner, "load", { tables }));
});

test("keys: expiry, stopping, and the last owner", () => {
  const t = open();
  const { key, id } = t.do(owner, "issue_key", { member: "banto", days: 1 });
  assert.equal(t.workspace.people.authenticate(key).actor.kind, "agent");
  t.advance(DAY + 1);
  refuses("unauthorized", () => t.workspace.people.authenticate(key));
  const second = t.do(owner, "issue_key", { member: "banto" });
  t.do(owner, "revoke_key", { id: second.id });
  refuses("unauthorized", () => t.workspace.people.authenticate(second.key));
  assert.notEqual(id, second.id);
  assert.equal(JSON.stringify(t.do(owner, "members")).includes(key), false);
  assert.equal(JSON.stringify(t.db.all("SELECT * FROM journal")).includes(key), false);
  refuses("refused", () => t.do(owner, "save_member", { id: "owner", disabled: true }), /owner/);
  refuses("invalid", () => t.do(owner, "save_member", { id: "ai", role: "owner", kind: "agent" }));
  refuses("forbidden", () => t.do(as("owner", "owner", "agent"), "issue_key", { member: "owner" }));
});

test("times: read as local time, also with daylight saving", () => {
  assert.equal(normalizeDateTime("2026-07-01 09:00", "America/New_York"), "2026-07-01T13:00:00.000Z");
  assert.equal(normalizeDateTime("2026-12-01T09:00", "America/New_York"), "2026-12-01T14:00:00.000Z");
  assert.equal(normalizeDateTime("2026-12-01T09:00+0900", "UTC"), "2026-12-01T00:00:00.000Z");
  assert.equal(normalizeDateTime("2026-13-01", "UTC"), null);
  assert.ok(new BantoError("invalid", "x") instanceof Error);
});

test("speed: rollups and searches use indexes and never scan the child table", () => {
  const t = open(preset("booking"));
  const session = t.do(owner, "create", { collection: "sessions", data: { title: "a", startsAt: "2027-01-30", capacity: 9 } }).record.id;
  t.do(PUBLIC, "book", { session, name: "山田", seats: 2 });
  const plans: string[] = [];
  const all = t.workspace.db.all.bind(t.workspace.db);
  t.workspace.db.all = (sql: string, ...args) => {
    if (/^\s*SELECT/.test(sql)) plans.push(...all(`EXPLAIN QUERY PLAN ${sql}`, ...args).map((r) => String(r.detail)));
    return all(sql, ...args);
  };
  assert.equal(t.do(owner, "find", { collection: "sessions", where: "left > 6" }).records[0].left, 7);
  assert.equal(t.do(owner, "find", { collection: "bookings", where: `session == '${session}'` }).records.length, 1);
  t.do(PUBLIC, "book", { session, name: "佐藤", seats: 1 });
  assert.ok(plans.some((p) => /^SEARCH k:sessions USING PRIMARY KEY/.test(p)), plans.join("\n"));
  assert.ok(plans.some((p) => /^SEARCH .* USING INDEX i_bookings_session__by_dcreatedAt/.test(p)), plans.join("\n"));
  assert.deepEqual(plans.filter((p) => /^SCAN t\d+/.test(p)), []);
});

test("limits: banto has a stop too, and loosening it takes a person", () => {
  const t = open({ name: "店", collections: { a: { fields: { n: { type: "number" } } } } });
  const add = (actor = banto) => t.do(actor, "create", { collection: "a", data: { n: 1 } });
  t.do(banto, "create", { collection: "a", records: Array.from({ length: 500 }, () => ({ n: 0 })) });
  for (let i = 0; i < 999; i++) add();
  const stopped = refuses("too_many", () => add(), /1000\/hour/);
  assert.match(stopped.hint!, /^Try again in \d+ seconds/);
  add(owner);
  assert.equal(t.do(banto, "find", { collection: "a", limit: 1 }).records.length, 1, "reading goes on");
  assert.ok(t.do(banto, "apply", { patch: { agentLimit: "5000/hour" } }).state === "waiting", "a stopped AI can still ask for more");
  assert.ok(t.do(banto, "apply", { patch: { agentLimit: "900/minute" } }).state === "waiting", "fewer but faster is looser");
  assert.notEqual(t.do(banto, "apply", { patch: { agentLimit: "10/hour" } }).state, "waiting", "stricter goes through");
  assert.ok(t.do(banto, "apply", { patch: { agentLimit: null } }).state === "waiting", "going back to the default is looser too");
  t.do(owner, "apply", { patch: { agentLimit: "5000/hour" } });
  add();
  refuses("invalid", () => t.do(owner, "apply", { patch: { agentLimit: "たくさん" } }));
  t.advance(3_600_001);
  add();
});

test("confirmations on a collection: hold whichever action writes, and jobs or blueprint changes do not get around them", () => {
  const t = open(preset("booking"));
  const set = (ask: Data | null) => t.do(banto, "apply", { patch: { collections: { sessions: { ask } } } });
  const make = (title: string) => t.do(owner, "create", { collection: "sessions", data: { title, startsAt: "2099-01-01", capacity: 5, price: 1000 } }).record.id;
  const [a, b] = [make("a"), make("b")];
  assert.notEqual(set({ delete: true, update: "before.price != price" }).state, "waiting", "adding one does not ask");
  assert.ok(t.do(banto, "update", { collection: "sessions", id: a, data: { title: "A" } }).change);
  const price = t.do(banto, "update", { collection: "sessions", id: a, data: { price: 1 } });
  assert.ok(price);
  assert.equal(t.do(owner, "decide", { change: price.change, approve: true }).state, "done");
  assert.equal(t.do(owner, "get", { collection: "sessions", id: a }).record.price, 1);
  assert.ok(t.do(banto, "delete", { collection: "sessions", id: b }).state === "waiting");
  t.do(banto, "apply", { patch: { actions: { wipe: { on: "sessions", steps: [{ delete: true }] } } } });
  assert.ok(t.do(banto, "wipe", { id: b }).state === "waiting", "deleting through a new action stops too");
  assert.ok(t.do(banto, "apply", { patch: { jobs: { wipe: { every: "1h", run: "wipe", where: "true" } } } }).revision);
  t.advance(3_600_000);
  t.workspace.tick();
  assert.equal(t.do(owner, "find", { collection: "sessions" }).records.length, 2, "a job stops at it too");
  assert.ok(t.do(banto, "apply", { patch: { collections: { sessions: { fields: { price: { min: null } } } } } }).state === "waiting");
  assert.ok(t.do(banto, "apply", { patch: { collections: { sessions: { fields: { price: { label: "料金" } } } } } }).state === "waiting", "what the person reads before saying yes");
  assert.ok(t.do(banto, "apply", { patch: { collections: { sessions: { fields: { price: { description: "税込" } } } } } }).revision, "a description does not ask");
  assert.ok(set(null).state === "waiting");
  assert.ok(t.do(owner, "delete", { collection: "sessions", id: b }).change, "someone who may approve it is not asked");
});

test("says when a confirmation on a role does not cover banto", () => {
  const t = open(preset("booking"));
  assert.equal(t.do(banto, "describe").attention, undefined);
  const { notes } = t.do(owner, "apply", { patch: { roles: { staff: { run: { confirm_booking: { ask: "seats > 5" } } } } } });
  assert.match(notes[0], /not to banto/);
  assert.equal(t.do(banto, "describe").attention.length, 1);
});

test("confirmations and roles: stricter goes through; looser, or not certain, asks", () => {
  const t = open(preset("booking"));
  inUse(t.workspace);
  const asks = (patch: Data) => !!t.do(banto, "apply", { patch, preview: true }).needsApproval;
  const ask = (value: unknown) => ({ actions: { cancel_booking: { ask: value } } });
  // It is input.refund > 5000 now.
  for (const value of ["input.refund > 3000", "input.refund > 5000 or input.refund == 1", "(input.refund > 5000) or id != ''", true])
    assert.equal(asks(ask(value)), false, String(value));
  for (const value of ["input.refund > 9000", "input.refund < 3000", "input.refund > 5000 and id != ''", "not (input.refund > 3000)", "input.refund >= 5000", null])
    assert.equal(asks(ask(value)), true, String(value));
  assert.equal(asks({ actions: { cancel_booking: { ask: true, require: null } } }), true, "making it stricter cannot hide another change");
  const staff = (role: Data) => ({ roles: { staff: role } });
  assert.equal(asks(staff({ run: { cancel_booking: null } })), false);
  assert.equal(asks(staff({ run: { confirm_booking: { ask: "seats > 5" } } })), false);
  assert.equal(asks(staff({ can: { bookings: { update: { fields: ["note"] } } } })), false);
  assert.equal(asks(staff({ can: { bookings: { delete: true } } })), true);
  assert.equal(asks(staff({ can: { bookings: { update: { fields: ["note", "state"] } } } })), true);
  assert.equal(asks(staff({ approve: true })), true);
  assert.equal(asks({ roles: { manager: { run: { cancel_booking: false } } } }), false, "takes one out of *");
  assert.equal(asks({ roles: { manager: { run: { "*": null, book: true } } } }), false);
});

test("adding a confirmation to an action goes through where only a role had one", () => {
  const bp = preset("booking");
  delete bp.actions!.cancel_booking!.ask;
  bp.roles!.staff!.run!.cancel_booking = { ask: "input.refund > 5000" };
  const t = open(bp);
  assert.equal(t.do(banto, "apply", { patch: { actions: { cancel_booking: { ask: "input.refund > 5000" } } } }).revision, 2);
});

test("time to answer in the conversation: only the person's answers extend it, and it ends 24 hours after the device check", () => {
  const t = open(preset("booking"));
  t.workspace.people.startSession(owner, "c1", "owner");
  const until = () => t.workspace.people.sessionOf("c1")?.until.slice(0, 16) ?? null;
  const at = t.clock.now.getTime();
  const plus = (h: number) => new Date(at + h * 3_600_000).toISOString().slice(0, 16);
  assert.equal(until(), plus(8));
  t.advance(5 * 3_600_000);
  t.do(banto, "find", { collection: "bookings" });
  assert.equal(until(), plus(8), "what the AI does does not extend it");
  t.workspace.people.answered("c1");
  assert.equal(until(), plus(13));
  for (const _ of [1, 2]) (t.advance(7 * 3_600_000), t.workspace.people.answered("c1"));
  assert.equal(until(), plus(24), "ends after 24 hours, however often they answer");
  t.advance(5 * 3_600_000 + 1);
  assert.equal(until(), null);
  assert.equal(t.workspace.people.sessionOf("c2"), null);
  t.workspace.people.startSession(owner, "c1", "sato");
  assert.equal(until(), null, "cannot open someone else's connection");
  t.workspace.people.startSession(owner, "c1", "owner");
  assert.notEqual(t.do(banto, "apply", { patch: { session: "0m" } }).state, "waiting");
  assert.equal(until(), null, "making it shorter works at once");
  assert.ok(t.do(banto, "apply", { patch: { session: null } }).state === "waiting");
  assert.ok(t.do(banto, "apply", { patch: { sessionMax: "3d" } }).state === "waiting");
});

test("a default can keep a value of that moment, and an input can start from the record", () => {
  const s = open({
    name: "x",
    collections: {
      products: { fields: { name: { type: "text" }, price: { type: "number" } } },
      orders: { fields: {
        product: { type: "ref", to: "products", required: true }, qty: { type: "number", default: 1 },
        price: { type: "number", default: "=product.price", locked: true }, total: { type: "number", default: "=qty * price" }, refunded: { type: "number" },
      } },
    },
    actions: { refund: { on: "orders", input: { amount: { type: "number", default: "=total" } }, steps: [{ set: { refunded: "=input.amount" } }] }, order: { input: { product: { type: "ref", to: "products", required: true } }, steps: [{ create: "orders", set: { product: "=input.product", qty: 3 } }] } },
  });
  const product = s.do(owner, "create", { collection: "products", data: { name: "皿", price: 500 } }).record.id;
  const { record } = s.do(owner, "create", { collection: "orders", data: { product, qty: 2 } });
  assert.deepEqual([record.price, record.total], [500, 1000]);
  s.do(owner, "update", { collection: "products", id: product, data: { price: 900 } });
  assert.equal(s.do(owner, "get", { collection: "orders", id: record.id }).record.price, 500);
  assert.equal(s.do(owner, "refund", { id: record.id }).record.refunded, 1000);
  const made = s.do(owner, "order", { product }).made;
  assert.equal(s.do(owner, "find", { collection: "orders", where: "qty == 3" }).records[0].total, 2700);
  assert.ok(made === undefined);
  refuses("invalid", () => s.do(owner, "apply", { patch: { collections: { orders: { fields: { x: { type: "number", default: "=nothing" } } } } } }));
});

test("two records cannot take the same time, whichever way they are written", () => {
  const s = open({
    name: "x",
    collections: { uses: { fields: { room: { type: "text", required: true }, from: { type: "datetime", required: true }, to: { type: "datetime" }, off: { type: "boolean", default: false }, tags: { type: "select", options: ["a", "b"], multiple: true } },
      noOverlap: [{ by: ["room"], from: "from", to: "to", where: "not off", message: "The room is taken" }] } },
  });
  const at = (hour: number) => `2026-12-23T${String(hour).padStart(2, "0")}:00:00Z`;
  const use = (room: string, from: number, to: number | null, more: Data = {}) => s.do(owner, "create", { collection: "uses", data: { room, from: at(from), to: to === null ? null : at(to), ...more } }).record?.id as string;
  const first = use("A", 9, 12, { tags: ["a", "b"] });
  use("A", 12, 13);
  use("B", 9, 12, { tags: ["b"] });
  for (const [from, to] of [[8, 10], [10, 11], [8, 20], [11, null], [9, 12]] as const) refuses("refused", () => use("A", from, to), /taken/);
  refuses("refused", () => use("A", 20, 19), /taken/);
  use("A", 8, 9);
  const off = use("A", 10, 11, { off: true });
  refuses("refused", () => s.do(owner, "update", { collection: "uses", id: off, data: { off: false } }), /taken/);
  use("A", 15, null);
  refuses("refused", () => use("A", 18, 19), /taken/);
  refuses("refused", () => s.do(owner, "create", { collection: "uses", records: [{ room: "C", from: at(1), to: at(3) }, { room: "C", from: at(2), to: at(4) }] }), /taken/);
  // Swapping two of them in one go is fine, because only the outcome counts.
  const [c, d] = [use("C", 1, 2), use("C", 2, 3)];
  assert.equal(s.do(owner, "update", { collection: "uses", records: [{ id: c, data: { from: at(2), to: at(3) } }, { id: d, data: { from: at(1), to: at(2) } }] }).updated, 2);
  const undone = s.do(owner, "delete", { collection: "uses", id: first }).change;
  use("A", 10, 11);
  refuses("refused", () => s.do(owner, "undo", { change: undone }), /taken/);
  assert.deepEqual(s.do(owner, "summarize", { collection: "uses", group: ["tags"], where: "room == 'B' or room == 'A'" }).rows, [{ tags: null, count: 5 }, { tags: "b", count: 1 }]);
  refuses("invalid", () => s.do(owner, "apply", { patch: { collections: { uses: { noOverlap: [{ from: "from", to: "room", message: "x" }] } } } }));
});

test("several records change in one call, all or none, also when a person has to approve it", () => {
  const s = open({ name: "x", collections: { items: { ask: { delete: true }, fields: { n: { type: "number", max: 9 }, ok: { type: "formula", expr: "n > 1" } } } } });
  const ids = s.do(banto, "create", { collection: "items", records: [{ n: 1 }, { n: 2 }, { n: 3 }] }).ids as string[];
  refuses("invalid", () => s.do(banto, "update", { collection: "items", records: [{ id: ids[0], data: { n: 5 } }, { id: ids[1], data: { n: 50 } }] }), /^Item 2/);
  refuses("conflict", () => s.do(banto, "update", { collection: "items", records: [{ id: ids[0], version: 4, data: { n: 5 } }] }));
  refuses("invalid", () => s.do(banto, "update", { collection: "items", id: ids[0] }), /either/);
  refuses("invalid", () => s.do(banto, "delete", { collection: "items" }), /either/);
  const { change: tx } = s.do(banto, "update", { collection: "items", records: ids.map((id, i) => ({ id, data: { n: i } })) });
  assert.deepEqual(s.do(banto, "summarize", { collection: "items", group: ["ok"] }).rows, [{ ok: false, count: 2 }, { ok: true, count: 1 }]);
  s.do(banto, "undo", { change: tx });
  const asked = s.do(banto, "delete", { collection: "items", ids: ids.slice(1) });
  assert.ok(asked);
  s.do(as("owner"), "decide", { change: asked.change, approve: true });
  assert.deepEqual(s.do(owner, "find", { collection: "items" }).records.map((r: Data) => [r.n, r.ok]), [[1, false]]);
});

test("a workspace being set up: changes freely until a record or a device is there, except how a person confirms", () => {
  const t = open(preset("booking"));
  const loose = { roles: { staff: { can: { sessions: true } } } };
  assert.ok(t.do(banto, "apply", { patch: loose }).revision, "nobody could answer yet");
  assert.ok(t.do(banto, "apply", { patch: { actions: { cancel_booking: null }, jobs: null, roles: null }, preview: true }).needsApproval === undefined, "the preset can be reshaped");
  t.do(banto, "apply", { patch: { session: "1h", actions: { book: { faceId: true, ask: true } } } });
  assert.ok(t.do(banto, "apply", { patch: { session: "8h" } }).state === "waiting");
  assert.ok(t.do(banto, "apply", { patch: { actions: { book: { faceId: null } } } }).state === "waiting");
  const { record } = t.do(banto, "create", { collection: "sessions", data: { title: "a", startsAt: "2027-01-30", capacity: 2 } });
  t.do(banto, "delete", { collection: "sessions", id: record.id });
  const asked = t.do(banto, "apply", { patch: { roles: { staff: { can: { bookings: true } } } } });
  assert.ok(asked, "deleting every record does not bring it back");
  assert.equal(t.do(banto, "changes", { change: asked.change }).input, undefined, "the changes are enough");
});

test("unique: a condition, words of its own, and labels", () => {
  const t = open({ name: "yoga", collections: {
    classes: { fields: { title: { type: "text" } } },
    bookings: { label: "予約", fields: { lesson: { type: "ref", to: "classes" }, name: { type: "text", label: "名前" }, state: { type: "select", options: ["in", "out"], default: "in" }, tag: { type: "text", label: "札" } },
      unique: [{ fields: ["lesson", "name"], where: "state != 'out'", message: "もう予約があります" }, ["tag"]] },
  } });
  const [a, b] = ["a", "b"].map((title) => t.do(owner, "create", { collection: "classes", data: { title } }).record.id);
  const book = (lesson: string, name: string, more: Data = {}) => t.do(banto, "create", { collection: "bookings", data: { lesson, name, ...more } }).record;
  const first = book(a, "花子");
  refuses("refused", () => book(a, "花子"), /^もう予約があります$/);
  book(b, "花子");
  t.do(banto, "update", { collection: "bookings", id: first.id, data: { state: "out" } });
  book(a, "花子");
  refuses("refused", () => t.do(banto, "update", { collection: "bookings", id: first.id, data: { state: "in" } }), /もう予約/);
  book(a, "太郎", { tag: "x" });
  refuses("refused", () => book(b, "太郎", { tag: "x" }), /予約: there is one already with the same 札/);
  refuses("refused", () => t.do(banto, "create", { collection: "bookings", records: [{ lesson: b, name: "三郎" }, { lesson: b, name: "三郎" }] }), /もう予約/);
  assert.ok(t.do(banto, "describe").collections.bookings.rules.includes("もう予約があります"));
  refuses("invalid", () => t.do(owner, "apply", { patch: { collections: { bookings: { unique: [{ fields: ["lesson"], where: "nope == 1" }] } } } }));
});

test("people: someone new is added and invited with one approval; an existing one is never changed that way", () => {
  const t = open(preset("booking"));
  const asked = t.do(banto, "invite", { member: "sato", name: "佐藤", role: "staff" });
  assert.equal(t.do(banto, "members").members.some((m: Data) => m.id === "sato"), false, "nothing before the approval");
  const [note] = t.do(banto, "changes", { change: asked.change }).records;
  assert.deepEqual([note.name, note.role, note.added], ["佐藤", preset("booking").roles!.staff!.label, true]);
  const { result } = t.do(owner, "decide", { change: asked.change, approve: true });
  assert.equal(t.workspace.people.authenticate(result.key).scope, "join");
  assert.equal(t.do(banto, "members").members.find((m: Data) => m.id === "sato").role, "staff");
  refuses("refused", () => t.do(owner, "invite", { member: "sato", name: "佐藤", role: "manager" }), /already a member/);
  refuses("refused", () => t.do(owner, "invite", { member: "nobody" }), /no member/);
  refuses("invalid", () => t.do(owner, "invite", { member: "x", name: "x", role: "nope" }));
  assert.equal(t.do(banto, "members").members.length, 3, "a refused invitation adds nobody");
  t.do(owner, "save_member", { id: "sato", disabled: true });
  refuses("refused", () => t.do(owner, "invite", { member: "sato" }));
  t.advance(3 * DAY + 1);
  t.do(owner, "save_member", { id: "sato", disabled: false });
  refuses("unauthorized", () => t.workspace.people.authenticate(result.key));
});

test("noOverlap: the end may be computed from a length", () => {
  const t = open({ name: "salon", collections: { bookings: { fields: { who: { type: "text" }, startsAt: { type: "datetime" }, minutes: { type: "number" }, endsAt: { type: "formula", expr: "add(startsAt, minutes, 'minutes')" } },
    noOverlap: [{ by: ["who"], from: "startsAt", to: "endsAt", message: "埋まっています" }] } } });
  const book = (time: string, minutes: number, who = "A") => t.do(owner, "create", { collection: "bookings", data: { who, startsAt: `2027-01-01T${time}:00Z`, minutes } }).record.id;
  const id = book("10:00", 60);
  refuses("refused", () => book("10:30", 60), /埋まって/);
  refuses("refused", () => book("09:30", 180), /埋まって/);
  book("11:00", 30);
  book("10:30", 60, "B");
  refuses("refused", () => t.do(owner, "update", { collection: "bookings", id, data: { minutes: 90 } }), /埋まって/);
});

test("numbers and months come out as on paper", () => {
  const s = open({ name: "a", collections: { a: { fields: { d: { type: "date" }, n: { type: "number" }, e: { type: "number" } } } } });
  s.do(owner, "create", { collection: "a", data: { d: "2026-12-31", n: 94 } });
  const cases: [string, unknown][] = [
    ["round(n * 8.25 / 100, 2)", 7.76], ["round(0 - n * 8.25 / 100, 2)", -7.76], ["round(1.005, 2)", 1.01], ["round(2.5)", 3], ["round(2.4999)", 2], ["round(e, 2)", null], ["round(123456789012.345, 2)", 123456789012.35],
    ["floor(0.29 * 100)", 29], ["floor(28.99)", 28], ["floor(0 - 0.29 * 100)", -29], ["floor(-1.5)", -2], ["floor(e)", null], ["floor(9007199254740991)", 9007199254740991],
    ["add(d, 2, 'months')", "2027-02-28"], ["add(d, -1, 'months')", "2026-11-30"], ["add(d, 1, 'days')", "2027-01-01"], ["add(now(), 2, 'months') > now()", 1],
    ["'' & (days('2027-01-04', d) % 7)", "-4"], ["n & '/' & (n / 4)", "94/23.5"], ["'' & round(7, 0)", "7"], ["'x' & e", "x"],
  ];
  for (const [what, expected] of cases) assert.deepEqual(s.do(owner, "summarize", { collection: "a", group: ["d"], measures: { v: `max(${what})` } }).rows[0].v, expected, what);
});

test("a day and a moment meet at midnight where the workspace is", () => {
  const s = open({ name: "a", timezone: "Asia/Tokyo", collections: { a: { fields: { d: { type: "date" }, at: { type: "datetime" }, t: { type: "text" } } } } });
  s.do(owner, "create", { collection: "a", data: { d: "2027-01-10", at: "2027-01-10T01:00:00Z", t: "a\u3000b\u3000c" } });
  const cases: [string, unknown][] = [
    ["add(d, 9, 'hours')", "2027-01-10T00:00:00.000Z"], ["add(d, 540, 'minutes')", "2027-01-10T00:00:00.000Z"], ["add(date(at), 9, 'hours') <= at", 1], ["add(d, 1, 'days')", "2027-01-11"],
    ["round(days(d, at), 4)", 0.4167], ["round(days(at, d), 4)", -0.4167], ["round(days(date(at), at) * 24, 2)", 10], ["days(d, date(at))", 0], ["days(d, '2027-01-12')", 2],
    ["replace(t, '\u3000', ' ')", "a b c"],
  ];
  for (const [what, expected] of cases) assert.deepEqual(s.do(owner, "summarize", { collection: "a", group: ["d"], measures: { v: `max(${what})` } }).rows[0].v, expected, what);
  refuses("invalid", () => s.do(owner, "find", { collection: "a", where: "replace(t, 'a', 'aa') == 'x'" }), /cannot be longer/);
});

test("where the clocks change, each date has the offset of its own day", () => {
  const s = open({ name: "a", timezone: "Europe/London", collections: { a: { fields: { at: { type: "datetime" }, d: { type: "date" }, on: { type: "formula", expr: "date(at)" } }, rules: [{ check: "at >= add(date(at), 9, 'hours') and at <= add(date(at), 18, 'hours')", message: "closed" }] } } }, "2027-01-10T00:00:00Z");
  const book = (at: string) => s.do(owner, "create", { collection: "a", data: { at, d: at.slice(0, 10) } }).record.id;
  book("2027-07-20 09:00");
  book("2027-01-20 09:00");
  book("2027-01-20 18:00");
  refuses("refused", () => book("2027-07-20 18:30"));
  refuses("refused", () => book("2027-07-20 08:30"));
  const ask = (at: string, what: string) => s.do(owner, "find", { collection: "a", where: `at == '${at}' and ${what}` }).records.length;
  assert.equal(ask("2027-07-20T08:00:00.000Z", "time(at) == '09:00' and round(days(d, at) * 24) == 9 and on == '2027-07-20'"), 1);
  assert.equal(ask("2027-01-20T09:00:00.000Z", "time(at) == '09:00' and round(days(d, at) * 24) == 9"), 1);
  s.do(owner, "apply", { patch: { timezone: "America/New_York" } });
  assert.equal(ask("2027-07-20T08:00:00.000Z", "time(at) == '04:00' and weekday(at) == 2"), 1, "another zone from now on");
  const plus = (timezone: string, what: string) => {
    const t = open({ name: "a", timezone, collections: { a: { fields: { t: { type: "text" } } } } });
    t.do(owner, "create", { collection: "a", data: {} });
    return t.do(owner, "summarize", { collection: "a", measures: { v: `max(${what})` } }).rows[0].v;
  };
  assert.equal(plus("Europe/London", "add('2027-10-28T08:00:00.000Z', 7, 'days')"), "2027-11-04T09:00:00.000Z", "9:00 stays 9:00");
  assert.equal(plus("Europe/London", "add('2027-10-28T08:00:00.000Z', 24, 'hours')"), "2027-10-29T08:00:00.000Z");
  assert.equal(plus("Asia/Tokyo", "add('2026-03-30T23:00:00.000Z', -1, 'months')"), "2026-02-27T23:00:00.000Z", "8:00 on February 28");
  assert.equal(plus("Asia/Tokyo", "add('2026-03-30T23:00:00.000Z', 1, 'days')"), "2026-03-31T23:00:00.000Z");
  // A preview that is taken back must not leave the workspace without its offsets.
  const fresh = open({ name: "a", timezone: "Europe/London", collections: { a: { fields: { t: { type: "text" }, at: { type: "datetime" } }, rules: [{ check: "time(at) != '03:00'", message: "no" }] } } });
  for (const preview of [true, true]) assert.equal(fresh.do(owner, "create", { collection: "a", data: { at: "2027-07-01 10:00" }, preview }).preview, true);
  refuses("refused", () => fresh.do(owner, "create", { collection: "a", data: { at: "2027-07-01 03:00" } }));
  assert.equal(fresh.do(owner, "create", { collection: "a", data: { at: "2027-07-01 10:00" } }).record.at, "2027-07-01T09:00:00.000Z");
});

test("noOverlap: an end without a start is refused, and the plan says what is not held", () => {
  const blueprint = { name: "a", collections: { shifts: { fields: { who: { type: "text" }, from: { type: "datetime" }, to: { type: "datetime" } }, noOverlap: [{ by: ["who"], from: "from", to: "to", message: "Taken" }] } } };
  const s = open(blueprint);
  const add = (data: object) => s.do(owner, "create", { collection: "shifts", data: { who: "A", ...data } });
  add({});
  add({});
  add({ from: "2027-01-01T10:00:00Z", to: "2027-01-01T11:00:00Z" });
  refuses("refused", () => add({ to: "2027-01-01T11:00:00Z" }), /Taken/);
  const tables = (required: boolean) => s.do(owner, "plan", { patch: { collections: { rooms: { fields: { from: { type: "date", required }, to: { type: "date" } }, noOverlap: [{ from: "from", to: "to", message: "Taken" }] } } } }).notes ?? [];
  assert.match(tables(false).join(), /rooms without from takes no time/);
  assert.equal(tables(true).some((n: string) => /takes no time/.test(n)), false);
});

test("a time joined from empty parts is empty, and one with only a date is refused", () => {
  const s = open({ name: "a", collections: { a: { fields: { d: { type: "text" }, t: { type: "text" }, at: { type: "datetime", default: "=d & ' ' & t" } } } } });
  const make = (data: object) => s.do(owner, "create", { collection: "a", data }).record.at;
  assert.equal(make({ d: "2027-01-01", t: "10:00" }), "2027-01-01T10:00:00.000Z");
  assert.equal(make({}), null);
  refuses("invalid", () => make({ d: "2027-01-01" }));
});

test("what a role cannot use is said, and looking comes before the first collection", () => {
  const s = open({ name: "a", timezone: "Asia/Tokyo", collections: {} });
  refuses("invalid", () => s.do(banto, "read_csv", {}), /file/);
  refuses("refused", () => s.do(banto, "check", { text: "<p>" }), /plugin/);
  s.do(owner, "apply", { patch: { collections: { a: { fields: { t: { type: "text" } } } }, roles: { staff: { can: { a: "read" } } } } });
  refuses("forbidden", () => s.do(as("staff"), "apply"), /Your role cannot use apply/);
  refuses("not_found", () => s.do(as("staff"), "secret_action"), /no operation/);
  assert.equal(s.do(as("staff"), "describe").workspace.now, "2026-12-23 09:00 (Wednesday)");
});

const repairs = {
  name: "a",
  collections: {
    shops: { fields: { name: { type: "text" }, open: { type: "rollup", from: "repairs", via: "shop", op: "count", where: "done == false" } } },
    repairs: { fields: { code: { type: "text", unique: true }, state: { type: "select", options: ["in", "ready"], default: "in", locked: true }, done: { type: "boolean", default: false }, price: { type: "number" }, total: { type: "formula", expr: "round(price * 1.1)" }, note: { type: "text" }, shop: { type: "ref", to: "shops" } } },
  },
  actions: {
    look: {
      input: { code: { type: "text", required: true } },
      steps: [{ find: "repairs", where: "code == input.code", as: "it", message: "No repair with this number" }],
      answer: { state: "=it.state", done: "=it.done", cheap: "=it.price < 100", shop: "=it.shop.name", hint: "Call us" },
    },
    maybe: { input: { code: { type: "text" } }, steps: [{ find: "repairs", where: "code == input.code", as: "it" }, { if: "not empty(it.id)", update: "repairs", where: "id == it.id", set: { note: "seen" } }], answer: { found: "=it.code" } },
  },
  roles: { public: { run: { look: true, maybe: true } } },
};

test("an action can look something up and answer, without showing the rest", () => {
  const s = open(repairs);
  const shop = s.do(owner, "create", { collection: "shops", data: { name: "North" } }).record.id;
  s.do(owner, "create", { collection: "repairs", data: { code: "a1", price: 50, note: "secret", shop } });
  const visitor = as("public", "public", "public" as any);
  assert.deepEqual(s.do(visitor, "look", { code: "a1" }), { done: "look", answer: { state: "in", done: false, cheap: true, shop: "North", hint: "Call us" } });
  refuses("refused", () => s.do(visitor, "look", { code: "a2" }), /No repair/);
  assert.equal(s.do(visitor, "maybe", { code: "a2" }).answer.found, null);
  assert.equal(s.do(visitor, "maybe", { code: "a1" }).answer.found, "a1");
  assert.equal(s.do(owner, "find", { collection: "repairs" }).records[0].note, "seen");
  // Telling visitors more is a wider right, so a person is asked. Telling nobody in particular is not.
  inUse(s.workspace);
  assert.ok(s.do(banto, "apply", { patch: { actions: { look: { answer: { note: "=it.note" } } } } }).state === "waiting");
  assert.notEqual(s.do(banto, "apply", { patch: { actions: { mine: { steps: repairs.actions.look.steps.map((x) => ({ ...x, where: "code == 'a1'" })), answer: { note: "=it.note" } } } } }).state, "waiting");
  for (const steps of [[{ find: "repairs", as: "it" }], [{ find: "repairs", where: "code == 'a'" }], [{ find: "repairs", where: "code == 'a'", as: "it", set: {} }]])
    refuses("invalid", () => s.do(owner, "apply", { patch: { actions: { bad: { steps } } } }));
});

test("trying a change shows what it does to totals, and only to who may see them", () => {
  const s = open({ ...repairs, roles: { staff: { can: { repairs: { read: { fields: ["code", "price"] }, create: true } } } } });
  const shop = s.do(owner, "create", { collection: "shops", data: { name: "North" } }).record.id;
  const { id } = s.do(owner, "create", { collection: "repairs", data: { code: "a1", price: 50, shop } }).record;
  const tried = s.do(owner, "update", { collection: "repairs", id, data: { price: 100, done: true }, preview: true });
  assert.deepEqual(tried.computed, [{ collection: "repairs", record: id, before: { total: 55 }, after: { total: 110 } }, { collection: "shops", record: shop, before: { open: 1 }, after: { open: 0 } }]);
  const made = s.do(owner, "create", { collection: "repairs", data: { code: "b", price: 10, shop }, preview: true });
  assert.deepEqual(made.computed.map((c: any) => [c.collection, c.before, c.after]), [["repairs", null, { total: 11 }], ["shops", { open: 1 }, { open: 2 }]]);
  assert.equal(s.do(as("staff"), "create", { collection: "repairs", data: { code: "b", price: 10 }, preview: true }).computed, undefined);
  assert.equal(s.do(owner, "get", { collection: "shops", id: shop }).record.open, 1);
});

test("a step left out leaves its name empty, and dates do not take a minus", () => {
  const blueprint = { name: "a", collections: { pets: { fields: { t: { type: "number" }, note: { type: "text" }, s: { type: "datetime" }, e: { type: "datetime" } } } },
    actions: { add: { input: { t: { type: "number" } }, steps: [{ if: "input.t > 200", create: "pets", as: "a", set: { t: "=input.t" } }, { if: "input.t > 100 and a.id != null", update: "pets", where: "id == a.id", set: { note: "hot" } }], answer: { made: "=a.id != null" } } } };
  const s = open(blueprint);
  assert.deepEqual([50, 150, 250].map((t) => s.do(owner, "add", { t }).answer.made), [false, false, true]);
  assert.deepEqual(s.do(owner, "find", { collection: "pets" }).records.map((r: Data) => r.note), ["hot"]);
  const formula = (expr: string) => () => s.do(owner, "plan", { patch: { collections: { pets: { fields: { x: { type: "formula", expr } } } } } });
  for (const bad of ["e - s", "s + 3", "today() - date(s)", "coalesce(e, now()) - s", "createdAt * 1"]) refuses("invalid", formula(bad));
  for (const good of ["days(s, e) * 24", "t - 1", "e > s", "days(s, e) - t"]) formula(good)();
});

test("defaults are worked out in the order they need each other", () => {
  const fields: Data = { code: { type: "text", default: "='A' & no" }, no: { type: "number", default: "=base + 1" }, base: { type: "number", default: "=given * 2" }, given: { type: "number" } };
  for (const names of [["given", "base", "no", "code"], ["code", "no", "base", "given"], ["no", "code", "given", "base"]]) {
    const s = open({ name: "x", collections: { c: { fields: Object.fromEntries(names.map((n) => [n, fields[n]])) } } });
    assert.equal(s.do(owner, "create", { collection: "c", data: { given: 5 } }).record.code, "A11", names.join());
  }
});

test("records alike in what they are sorted by come in the same order everywhere", () => {
  const t = open({ name: "a", collections: { p: { fields: { n: { type: "number" }, m: { type: "number" } } }, got: { fields: { p: { type: "ref", to: "p" } } } },
    actions: Object.fromEntries(["-createdAt", "createdAt", "-n", "n", "-n,m", "n,-m", "id", "-m,id"].map((sort, i) => [`take${i}`, { label: sort, steps: [{ find: "p", where: "true", sort, as: "x", message: "None" }, { create: "got", set: { p: "=x.id" } }] }])) } as never);
  t.do(owner, "create", { collection: "p", records: Array.from({ length: 12 }, (_, i) => ({ n: i % 2, m: i % 3 })) });
  for (const [name, { label }] of Object.entries(t.workspace.blueprint.actions!)) {
    t.do(owner, name, {});
    const [{ p }] = t.do(owner, "find", { collection: "got", limit: 1 }).records;
    assert.equal(p, t.do(owner, "find", { collection: "p", sort: label, limit: 1 }).records[0].id, label);
    t.advance(1000);
  }
});

test("find in a step goes by the usual order of the collection", () => {
  const s = open({
    name: "x",
    collections: { prices: { sort: "-since", fields: { since: { type: "date" }, price: { type: "number" } } }, sales: { fields: { day: { type: "date" }, price: { type: "number" } } } },
    actions: { sell: { input: { day: { type: "date" } }, steps: [{ find: "prices", where: "since <= input.day", as: "p" }, { create: "sales", set: { day: "=input.day", price: "=p.price" }, as: "sale" }] } },
  });
  s.do(owner, "create", { collection: "prices", records: [{ since: "2027-09-01", price: 136 }, { since: "2027-09-16", price: 144 }] });
  assert.equal(s.do(owner, "sell", { day: "2027-09-20" }).change !== undefined && s.do(owner, "find", { collection: "sales" }).records[0].price, 144);
});

test("the order of fields can change, and what is said about empty fields is true", () => {
  const s = open({ name: "x", collections: { c: { fields: { name: { type: "text" }, code: { type: "text" } } } } });
  const apply = (fields: Data) => s.do(owner, "apply", { blueprint: { name: "x", collections: { c: { fields } } } });
  s.do(owner, "create", { collection: "c", data: { name: "a", code: "K1" } });
  assert.deepEqual(apply({ code: { type: "text" }, name: { type: "text" } }).changes, [{ path: "collections.c.fields", kind: "change", careful: false }]);
  assert.deepEqual(Object.keys(s.workspace.blueprint.collections.c!.fields), ["code", "name"]);
  apply({ name: { type: "text" } });
  const back = { name: { type: "text" }, code: { type: "text", default: "=name" } };
  assert.equal(apply(back).notes, undefined);
  assert.match(apply({ ...back, held: { type: "boolean", default: false, locked: true } }).notes[0], /1 that exist are empty there.*an action has to set it/);
});

test("a number or a yes that a form sent as text is taken for what it is", () => {
  const s = open({ name: "x", collections: { c: { fields: { n: { type: "number", max: 9 }, yes: { type: "boolean" }, t: { type: "text" } } } } });
  const add = (data: Data) => s.do(owner, "create", { collection: "c", data }).record;
  const made = add({ n: "3", yes: "true", t: "5" });
  assert.deepEqual([made.n, made.yes, made.t], [3, true, "5"]);
  for (const n of ["3 pieces", "1,000", "0x3", "", "10"]) refuses("invalid", () => add({ n }));
  refuses("invalid", () => add({ yes: "yes" }));
});

test("a step repeats over the records that match", () => {
  const s = open({ name: "a", timezone: "Asia/Tokyo", collections: {
    members: { sort: "name", fields: { name: { type: "text" }, fee: { type: "number", default: 10 }, off: { type: "number", default: 0 }, due: { type: "formula", expr: "fee - off" }, left: { type: "date" }, last: { type: "text" } } },
    bills: { fields: { member: { type: "ref", to: "members" }, month: { type: "text" }, amount: { type: "number", min: 1 }, no: { type: "number" }, note: { type: "text" } } },
  }, actions: {
    bill: { input: { month: { type: "text", required: true } }, steps: [
      { each: { from: "members", where: "left == null", sort: "-fee,name" }, if: "item.due > 0", create: "bills", unless: "member == item.id and month == input.month", set: { member: "=item.id", month: "=input.month", amount: "=item.due", note: "=item.name & ' ' & item.createdBy" } },
      { each: { from: "bills", where: "month == input.month" }, update: "members", where: "id == item.member", set: { last: "=item.month" } },
      { each: { from: "members", where: "left == null" }, tell: "owner", title: "=item.name", text: "=item.last" },
    ] },
    gone: { on: "members", steps: [{ each: { from: "bills", where: "member == target.id" }, delete: "bills", where: "id == item.id" }] },
    all: { steps: [{ each: { from: "bills" }, update: "bills", where: "id == item.id", set: { no: "=coalesce(item.no, 0) + 1" } }] },
  } });
  s.do(owner, "create", { collection: "members", records: [{ name: "b" }, { name: "a" }, { name: "c", fee: 50, off: 5 }, { name: "free", off: 10 }, { name: "z", left: "2026-01-01" }] });
  const bills = () => s.do(owner, "find", { collection: "bills", sort: "createdAt" }).records.map((r: Data) => [r.note, r.month, r.amount]);
  const { notices } = s.do(owner, "bill", { month: "2027-01", preview: true });
  assert.deepEqual(notices.map((n: Data) => [n.title, n.text]), [["a", "2027-01"], ["b", "2027-01"], ["c", "2027-01"], ["free", undefined]], "a notice at the end tells how things ended up");
  assert.deepEqual(bills(), []);
  const { change: tx } = s.do(owner, "bill", { month: "2027-01" });
  assert.deepEqual(bills(), [["c owner", "2027-01", 45], ["a owner", "2027-01", 10], ["b owner", "2027-01", 10]]);
  s.do(owner, "bill", { month: "2027-01" });
  assert.equal(bills().length, 3, "whoever has one gets none twice");
  s.do(owner, "bill", { month: "2027-02" });
  s.do(owner, "gone", { id: s.do(owner, "find", { collection: "members", where: "name == 'c'" }).records[0].id });
  assert.equal(bills().length, 4);
  s.do(owner, "all");
  assert.deepEqual(s.do(owner, "find", { collection: "bills" }).records.map((r: Data) => r.no), [1, 1, 1, 1]);
  refuses("conflict", () => s.do(owner, "undo", { change: tx }));

  // Never only a part of them.
  for (let i = 0; i < 3; i++) s.do(owner, "create", { collection: "bills", records: Array.from({ length: 400 }, () => ({ month: "x", amount: 1 })) });
  refuses("too_large", () => s.do(owner, "all"));
  for (const each of [{ from: "none" }, { where: "true" }, { from: "bills", where: "nothing == 1" }, { from: "bills", limit: 3 }, 5, "bills"])
    refuses("invalid", () => s.do(owner, "plan", { patch: { actions: { all: { steps: [{ each, create: "bills", set: {} }] } } } }));
});

test("a part sent as the whole blueprint is told where it belongs", () => {
  const s = open({ name: "x", collections: { a: { fields: { t: { type: "text" } } } } });
  refuses("invalid", () => s.do(owner, "plan", { blueprint: { collections: { a: { fields: { n: { type: "number" } } } } } }), /looks like a part/);
});

test("a flag that is only true or false needs no value, whatever operation it belongs to", () => {
  assert.deepEqual(parseArgs(["preview-link", "tx_1", "--compare", "--days", "30"]).flags, { compare: true, days: "30" });
  assert.deepEqual(parseArgs(["history", "a", "b", "--version", "2", "--compare", "0"]).flags, { version: "2", compare: "0" });
});
