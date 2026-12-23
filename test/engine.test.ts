import assert from "node:assert/strict";
import { test } from "node:test";
import { validate } from "../src/blueprint.ts";
import { BantoError } from "../src/errors.ts";
import { PLUGINS } from "../src/plugins.ts";
import { PUBLIC } from "../src/shop.ts";
import { normalizeDateTime } from "../src/time.ts";
import type { Data } from "../src/types.ts";
import { as, banto, open, owner, preset, refuses } from "./helpers.ts";

const DAY = 86_400_000;

test("付属のひな形は、すべて正しい設計図である", () => {
  for (const name of ["booking", "stock", "news", "approval"]) assert.equal(validate(preset(name), PLUGINS).timezone, "Asia/Tokyo");
});

test("予約: 満席を超えず、取り消すと席が戻り、二重には取り消せない", () => {
  const t = open(preset("booking"));
  const session = t.do(banto, "create", { collection: "sessions", data: { title: "摘み取り", startsAt: "2026-12-30 10:00", capacity: 4, price: 3000 } }).record;
  assert.equal(session.startsAt, "2026-12-30T01:00:00.000Z", "時差のない日時は、店の地域の時刻");
  const left = () => t.do(owner, "get", { collection: "sessions", id: session.id }).record.left;
  const booking = t.do(PUBLIC, "book", { session: session.id, name: "山田", seats: 3 }).made.booking.id;
  assert.equal(left(), 1);
  const full = refuses("refused", () => t.do(PUBLIC, "book", { session: session.id, name: "佐藤", seats: 2 }));
  assert.match(full.message, /満席/);
  assert.equal(t.do(owner, "find", { collection: "bookings" }).records.length, 1, "断った予約は残らない");
  refuses("refused", () => t.do(banto, "update", { collection: "bookings", id: booking, data: { seats: 5 } }), /満席/);
  t.do(banto, "cancel_booking", { id: booking });
  assert.equal(left(), 4);
  refuses("refused", () => t.do(banto, "cancel_booking", { id: booking }), /すでに取り消/);
  assert.equal(left(), 4);
  refuses("refused", () => t.do(owner, "update", { collection: "sessions", id: session.id, data: { capacity: 4, open: false } }) && t.do(PUBLIC, "book", { session: session.id, name: "鈴木", seats: 1 }), /受付は終わ/);
});

test("予約: 確定しない申し込みは、定期実行が取り消す", () => {
  const t = open(preset("booking"));
  const session = t.do(owner, "create", { collection: "sessions", data: { title: "a", startsAt: "2027-01-30", capacity: 2 } }).record.id;
  const id = t.do(PUBLIC, "book", { session, name: "山田", seats: 2 }).made.booking.id;
  t.advance(DAY);
  t.shop.tick();
  assert.equal(t.do(owner, "get", { collection: "bookings", id }).record.state, "requested");
  t.advance(1.1 * DAY);
  t.shop.tick();
  const record = t.do(owner, "get", { collection: "bookings", id }).record;
  assert.equal(record.state, "cancelled");
  assert.equal(record.updatedBy, "system");
});

test("在庫: 明細のどれか 1 つでも足りなければ、注文も出庫も残らない", () => {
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
  refuses("forbidden", () => t.do(owner, "create", { collection: "moves", data: { product: a, qty: 99, kind: "receive" } }), /直接変えられません/);
  refuses("refused", () => t.do(owner, "create", { collection: "products", data: { code: "A", name: "x", price: 1 } }), /code/);
});

test("申請: 自分の分だけが見え、自分では承認できず、決まりは途中で変わった金額も守る", () => {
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
  refuses("not_found", () => t.do(hana, "approve_expense", { id: mine.id }), /操作/);
  t.do(hana, "update", { collection: "expenses", id: mine.id, data: { amount: 12000 } });
  refuses("refused", () => t.do(hana, "submit", { id: mine.id }), /領収書/);
  t.do(hana, "update", { collection: "expenses", id: mine.id, data: { amount: 900 } });
  t.do(hana, "submit", { id: mine.id });
  refuses("not_found", () => t.do(hana, "update", { collection: "expenses", id: mine.id, data: { amount: 9000 } }));
  t.do(boss, "approve_expense", { id: mine.id });
  const own = t.do(boss, "create", { collection: "expenses", data: { title: "会食", amount: 900 } }).record.id;
  t.do(boss, "submit", { id: own });
  refuses("refused", () => t.do(boss, "approve_expense", { id: own }), /自分の申請/);
});

test("お知らせ: 公開は 1 つの操作。予約公開と掲載終了は、時刻だけで決まる", () => {
  const t = open(preset("news"));
  const writer = t.member("ai", "writer", "agent");
  const editor = t.member("ed", "editor");
  const id = t.do(writer, "create", { collection: "news", data: { title: "年末年始", body: "# 休みます", endAt: "2027-01-05" } }).record.id;
  assert.deepEqual(t.do(PUBLIC, "find", { collection: "news" }).records, []);
  const asked = t.do(writer, "publish", { id, at: "2026-12-25 09:00" }).asked;
  assert.ok(asked.id);
  t.do(editor, "decide", { id: asked.id, approve: true });
  assert.deepEqual(t.do(PUBLIC, "find", { collection: "news" }).records, []);
  t.advance(3 * DAY);
  const [seen] = t.do(PUBLIC, "find", { collection: "news", html: true }).records;
  assert.equal(seen.body, "<h1>休みます</h1>");
  assert.equal("state" in seen, false);
  t.advance(12 * DAY);
  refuses("not_found", () => t.do(PUBLIC, "get", { collection: "news", id }));
  const sent = t.do(PUBLIC, "create", { collection: "inquiries", data: { name: "客", email: "a@b.jp", message: "質問" } });
  assert.deepEqual(Object.keys(sent.record), ["id"], "読めない人には id だけを返す");
  refuses("not_found", () => t.do(PUBLIC, "find", { collection: "inquiries" }));
  refuses("forbidden", () => t.do(PUBLIC, "create", { collection: "inquiries", data: { name: "客", email: "a@b.jp", message: "x", done: true } }));
});

const secretShop = {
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

test("見えない項目と行は、検索、並べ替え、集計、参照、展開のどこからも漏れない", () => {
  const t = open(secretShop);
  const sales = t.member("s1", "sales");
  t.member("s2", "sales");
  const boss = t.do(owner, "create", { collection: "clients", data: { name: "親会社", secret: "zzz", sales: "s2" } }).record.id;
  const mine = t.do(owner, "create", { collection: "clients", data: { name: "自分の客", secret: "abc", sales: "s1", boss } }).record.id;
  const hidden = t.do(owner, "create", { collection: "hidden", data: { code: "42" } }).record.id;
  t.do(owner, "create", { collection: "deals", data: { title: "商談", client: boss, hidden } });
  const find = (input: Data) => t.do(sales, "find", { collection: "clients", ...input });
  assert.deepEqual(find({}).records, [{ id: mine, version: 1, name: "自分の客", boss }]);
  for (const input of [{ where: "secret == 'abc'" }, { sort: "secret" }, { where: "startsWith(secret,'a')" }, { where: "hint == 3" }, { where: "boss.secret == 'zzz'" }, { where: "createdBy == 'owner'" }])
    refuses("invalid", () => find(input), /使えません/);
  assert.equal(find({ search: "abc" }).records.length, 0);
  assert.equal(find({ where: "boss.name == '親会社'" }).records.length, 0, "担当外の相手は、たどっても見えない");
  assert.equal(find({ expand: ["boss"] }).records[0].boss, null);
  refuses("invalid", () => t.do(sales, "summarize", { collection: "clients", measures: { x: "max(secret)" } }));
  refuses("invalid", () => t.do(sales, "summarize", { collection: "clients", group: ["secret"] }));
  refuses("invalid", () => t.do(sales, "find", { collection: "deals", where: "hidden.code == '42'" }));
  assert.equal(t.do(sales, "find", { collection: "deals", where: "client.name == '親会社'" }).records.length, 0);
  assert.deepEqual(t.do(sales, "summarize", { collection: "deals", group: ["client.name"] }).rows, [{ "client.name": null, count: 1 }]);
  refuses("not_found", () => t.do(sales, "find", { collection: "hidden" }));
  refuses("not_found", () => t.do(sales, "get", { collection: "nothing", id: "x" }));
  refuses("invalid", () => t.do(sales, "create", { collection: "deals", data: { client: boss } }), /見つかりません/);
  refuses("not_found", () => t.do(sales, "update", { collection: "clients", id: boss, data: { name: "x" } }));
  refuses("not_found", () => t.do(sales, "update", { collection: "clients", id: mine, data: { sales: "s2" } }), undefined);
  assert.equal(t.do(owner, "get", { collection: "clients", id: mine }).record.sales, "s1", "手放す更新も、条件から外れるので通らない");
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

test("式: null、優先順位、配列、文字の扱い", () => {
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

test("一覧: 途中に同じ値や null があっても、抜けも重なりもなくページをめくれる", () => {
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

test("書き込み: 型の間違いは全部まとめて返り、何も残らない", () => {
  const t = open(plain);
  const e = refuses("invalid", () => t.do(owner, "create", { collection: "items", data: { name: 1, n: "x", on: "yes", day: "2026-02-30", at: "いつか", tags: "a", twice: 3, zzz: 1 } }));
  assert.equal((e.details as unknown[]).length, 8);
  refuses("invalid", () => t.do(owner, "create", { collection: "items", records: [{ name: "ok" }, { n: "x" }] }), /2 件目/);
  assert.equal(t.do(owner, "find", { collection: "items" }).records.length, 0);
});

test("更新: version が古ければ止まり、触らない項目は変わらない", () => {
  const t = open(plain);
  const r = t.do(owner, "create", { collection: "items", data: { name: "a", n: 1 } }).record;
  assert.equal(t.do(banto, "update", { collection: "items", id: r.id, version: 1, data: { n: 2 } }).record.version, 2);
  refuses("conflict", () => t.do(owner, "update", { collection: "items", id: r.id, version: 1, data: { n: 3 } }));
  const now = t.do(owner, "get", { collection: "items", id: r.id }).record;
  assert.deepEqual([now.name, now.n, now.createdBy, now.updatedBy], ["a", 2, "owner", "banto"]);
});

test("requestId: 送り直しは 1 回分。違う内容での使い回しは断る", () => {
  const t = open(preset("stock"));
  const id = t.do(owner, "create", { collection: "products", data: { code: "A", name: "a", price: 1 } }).record.id;
  const first = t.do(banto, "receive", { id, qty: 3, requestId: "r1" });
  assert.deepEqual(t.do(banto, "receive", { id, qty: 3, requestId: "r1" }), first);
  assert.equal(t.do(owner, "get", { collection: "products", id }).record.stock, 3);
  refuses("conflict", () => t.do(banto, "receive", { id, qty: 4, requestId: "r1" }));
  t.do(owner, "receive", { id, qty: 4, requestId: "r1" });
  assert.equal(t.do(owner, "get", { collection: "products", id }).record.stock, 7, "別の人の番号とは混ざらない");
});

test("preview: 変化を見せるだけで、何も変えない", () => {
  const t = open(preset("stock"));
  const id = t.do(owner, "create", { collection: "products", data: { code: "A", name: "a", price: 1 } }).record.id;
  const seen = t.do(banto, "receive", { id, qty: 3, preview: true });
  assert.equal(seen.preview, true);
  assert.equal(seen.changes[0].after.qty, 3);
  assert.equal(t.do(owner, "get", { collection: "products", id }).record.stock, 0);
  assert.equal(t.do(owner, "journal", { collection: "moves" }).entries.length, 0);
  assert.ok(t.do(banto, "save_member", { id: "x", role: "manager", preview: true }).needsApproval);
});

test("消す: 使われているものは消せない。消したものは戻せて、purge すると跡形も残らない", () => {
  const t = open(preset("booking"));
  const session = t.do(owner, "create", { collection: "sessions", data: { title: "a", startsAt: "2027-01-30", capacity: 2 } }).record.id;
  const booking = t.do(owner, "create", { collection: "bookings", data: { name: "個人の名前", session, seats: 1 } });
  const id = booking.record.id;
  refuses("refused", () => t.do(owner, "delete", { collection: "sessions", id: session }), /1 件が使っている/);
  const gone = t.do(owner, "delete", { collection: "bookings", id });
  refuses("not_found", () => t.do(owner, "get", { collection: "bookings", id }));
  t.do(owner, "undo", { tx: gone.tx });
  assert.equal(t.do(owner, "get", { collection: "bookings", id }).record.name, "個人の名前");
  refuses("refused", () => t.do(owner, "purge", { collection: "bookings", id }), /先に delete/);
  t.do(owner, "delete", { collection: "bookings", id });
  t.do(owner, "purge", { collection: "bookings", id });
  for (const table of ["journal", "asks", "requests", "outbox", "c_bookings"])
    assert.equal(JSON.stringify(t.db.all(`SELECT * FROM ${table}`)).includes("個人の名前"), false, table);
});

test("取り消し: 操作 1 回分を丸ごと戻す。その後に動いていれば止まる", () => {
  const t = open(preset("stock"));
  const id = t.do(owner, "create", { collection: "products", data: { code: "A", name: "a", price: 1 } }).record.id;
  t.do(owner, "receive", { id, qty: 5 });
  const shipped = t.do(owner, "ship", { customer: "x", lines: [{ product: id, qty: 1 }, { product: id, qty: 2 }] });
  const stock = () => t.do(owner, "get", { collection: "products", id }).record.stock;
  assert.equal(stock(), 2);
  const undone = t.do(owner, "undo", { tx: shipped.tx });
  assert.equal(stock(), 5);
  assert.equal(t.do(owner, "find", { collection: "orders" }).records.length, 0);
  t.do(owner, "undo", { tx: undone.tx });
  assert.equal(stock(), 2, "取り消しの取り消し");
  refuses("conflict", () => t.do(owner, "undo", { tx: shipped.tx }));
  const order = t.do(owner, "find", { collection: "orders" }).records[0].id;
  t.do(owner, "return_order", { id: order });
  const first = t.do(owner, "journal", { collection: "moves", limit: 50 }).entries.at(-1);
  refuses("refused", () => {
    t.do(owner, "ship", { customer: "y", lines: [{ product: id, qty: 5 }] });
    t.do(owner, "undo", { tx: first.tx });
  }, /在庫が足りません/);
});

test("伺い: 認めるのは人だけ。自分の依頼は自分で認められない", () => {
  const t = open(preset("booking"));
  const session = t.do(owner, "create", { collection: "sessions", data: { title: "a", startsAt: "2027-01-30", capacity: 9, price: 3000 } }).record.id;
  const book = () => t.do(owner, "create", { collection: "bookings", data: { name: "山田", session, seats: 3 } }).record.id;
  const staff = t.member("uketsuke", "staff");
  const manager = t.member("ten", "manager");
  const robot = t.member("robo", "manager", "agent");
  const id = book();
  const ask = t.do(staff, "cancel_booking", { id, refund: 9000 }).asked.id;
  assert.equal(t.do(owner, "get", { collection: "bookings", id }).record.state, "requested", "まだ何も変わっていない");
  refuses("not_found", () => t.do(staff, "decide", { id: ask, approve: true }));
  refuses("not_found", () => t.do(robot, "decide", { id: ask, approve: true }));
  refuses("forbidden", () => t.shop.decide(banto, { id: ask, approve: true }));
  refuses("not_found", () => t.do(banto, "decide", { id: ask, approve: true }));
  const done = t.do(manager, "decide", { id: ask, approve: true });
  assert.equal(done.state, "approved");
  const entry = t.do(owner, "journal", { collection: "bookings", id }).entries[0];
  assert.deepEqual([entry.by, entry.approvedBy], ["uketsuke", "ten"]);
  refuses("conflict", () => t.do(manager, "decide", { id: ask, approve: true }), /もう決まって/);
  assert.equal(t.do(staff, "asks", { id: ask }).asks[0].state, "approved");
  assert.equal(t.do(staff, "cancel_booking", { id: book(), refund: 100 }).done, "cancel_booking", "小さな返金は、そのまま通る");
  const no = t.do(staff, "cancel_booking", { id: book(), refund: 9000 }).asked.id;
  t.do(owner, "decide", { id: no, approve: false, note: "先方に確認" });
  assert.equal(t.do(staff, "asks", { id: no }).asks[0].note, "先方に確認");
});

test("伺い: 見た内容と違う結果になるなら、認めても実行しない。日付をまたぐだけなら通す", () => {
  const t = open(preset("approval"));
  const boss = t.member("boss", "boss");
  const hana = t.member("hana", "employee");
  const ai = t.member("keiri", "accounting", "agent");
  const file = "file_x";
  t.shop.addFile(hana, { id: file, name: "r.pdf", type: "application/pdf", size: 1 });
  const make = () => {
    const id = t.do(hana, "create", { collection: "expenses", data: { title: "機材", amount: 80000, receipt: file } }).record.id;
    t.do(hana, "submit", { id });
    t.do(boss, "approve_expense", { id });
    return { id, ask: t.do(ai, "pay", { id }).asked.id };
  };
  const a = make();
  t.advance(DAY);
  t.do(owner, "decide", { id: a.ask, approve: true });
  assert.equal(t.do(owner, "get", { collection: "expenses", id: a.id }).record.paidOn, "2026-12-24", "支払日は、実行した日");
  const b = make();
  t.do(owner, "update", { collection: "expenses", id: b.id, data: { amount: 90000 } });
  refuses("conflict", () => t.do(owner, "decide", { id: b.ask, approve: true }), /認めた内容と違う/);
  assert.equal(t.do(owner, "get", { collection: "expenses", id: b.id }).record.state, "approved");
  assert.equal(t.do(ai, "asks", { id: b.ask }).asks[0].state, "failed");
  const c = make();
  t.do(owner, "save_member", { id: "keiri", disabled: true });
  refuses("refused", () => t.do(owner, "decide", { id: c.ask, approve: true }), /メンバーではありません/);
});

test("設計図: 戻せる変更は番頭に任せ、歯止めを外すものと、外へ出たら戻せないものだけを聞く", () => {
  const t = open(preset("booking"));
  const free: Data[] = [
    { collections: { bookings: { fields: { tel: { type: "text", label: "電話" } } }, faq: { fields: { q: { type: "text" } } } } },
    { collections: { sessions: { rules: null } } },
    { collections: { faq: null } },
    { collections: { bookings: { fields: { note: { maxLength: 50 } } } } },
    { actions: { wipe: { on: "bookings", steps: [{ delete: true }] } } },
    { roles: { helper: { can: { sessions: "read" } } } },
    { actions: { wipe: { ask: true } } },
  ];
  for (const patch of free) assert.ok(t.do(banto, "apply", { patch }).revision, JSON.stringify(patch));
  const rev = t.shop.rev;
  const risky: Data[] = [
    { roles: { public: { can: { bookings: "read" } } } },
    { hooks: { leak: { on: "bookings.create", url: "https://example.com" } } },
    { actions: { cancel_booking: { ask: null } } },
    { actions: { cancel_booking: { require: [] } } },
    { actions: { wipe: null } },
    { collections: { bookings: { fields: { refund: { locked: false } } } } },
    { actions: { force: { on: "bookings", steps: [{ set: { refund: 99999 } }] } } },
    { jobs: { nightly: { every: "1d", run: "wipe", where: "seats > 0" } } },
  ];
  for (const patch of risky) {
    assert.equal(t.do(banto, "plan", { patch }).needsApproval, true, JSON.stringify(patch));
    assert.ok(t.do(banto, "apply", { patch }).asked, JSON.stringify(patch));
  }
  assert.equal(t.shop.rev, rev);
  assert.ok(t.do(banto, "apply", { revision: 1 }).asked, "前の版に戻すふりをして、歯止めを外すこともできない");
  const asks = t.do(owner, "asks").asks;
  t.do(owner, "decide", { id: asks[1].id, approve: true });
  assert.equal(t.shop.rev, rev + 1);
  refuses("conflict", () => t.do(owner, "decide", { id: asks[2].id, approve: true }), /設計図が変わりました/);
});

test("確認の数: 番頭の普段の仕事は止めない。戻せないことと、決めておいたことだけを聞く", () => {
  const t = open(preset("booking"));
  const session = t.do(banto, "create", { collection: "sessions", data: { title: "a", startsAt: "2027-01-30", capacity: 9, price: 6000 } }).record.id;
  const book = () => t.do(banto, "book", { session, name: "山田", seats: 1 }).made.booking.id;
  const [a, b, c] = [book(), book(), book()];
  const gone = t.do(banto, "delete", { collection: "bookings", id: a });
  assert.equal(gone.deleted, a);
  t.do(banto, "undo", { tx: gone.tx });
  t.do(banto, "undo", { tx: t.do(owner, "update", { collection: "bookings", id: a, data: { name: "別名" } }).tx });
  assert.ok(t.do(banto, "cancel_booking", { id: b, refund: 5000 }).done);
  assert.ok(t.do(banto, "cancel_booking", { id: c, refund: 6000 }).asked, "決めておいた条件は、番頭にも効く");
  assert.ok(t.do(owner, "cancel_booking", { id: c, refund: 6000 }).done, "承認できる人が自分でするなら、聞かない");
  t.do(banto, "delete", { collection: "bookings", id: a });
  assert.ok(t.do(banto, "purge", { collection: "bookings", id: a }).asked);
});

test("人と鍵: 番頭に頼めるが、必ず持ち主が認める。鍵は認めた人にだけ見える", () => {
  const t = open(preset("booking"));
  const yes = (r: any) => t.do(owner, "decide", { id: r.asked.id, approve: true }).result;
  yes(t.do(banto, "save_member", { id: "hanako", name: "花子", role: "manager" }));
  const invited = t.do(banto, "invite", { member: "hanako" });
  const { key } = yes(invited);
  assert.equal(t.shop.authenticate(key).scope, "join");
  const made = t.do(banto, "issue_key", { member: "banto" });
  const secret = yes(made).key;
  assert.equal(t.shop.authenticate(secret).actor.id, "banto");
  for (const s of [key, secret]) assert.equal(JSON.stringify([t.do(banto, "asks", { state: "all" }), t.db.all("SELECT * FROM asks"), t.db.all("SELECT * FROM journal")]).includes(s), false);
  refuses("not_found", () => t.do(t.member("s", "staff"), "invite", { member: "owner" }));
  yes(t.do(banto, "revoke_key", { id: t.do(banto, "members").members.find((m: any) => m.id === "banto").keys.at(-1).id }));
  refuses("unauthorized", () => t.shop.authenticate(secret));
});

test("承認のページ: 頼んだ側に見せてよい範囲だけを、本人の確認の前に出す", () => {
  const bp = preset("booking");
  bp.roles!.staff!.can!.bookings = { read: { fields: ["name", "state"] } };
  const t = open(bp);
  const session = t.do(owner, "create", { collection: "sessions", data: { title: "a", startsAt: "2027-01-30", capacity: 9, price: 9000 } }).record.id;
  const id = t.do(owner, "create", { collection: "bookings", data: { name: "山田", session, seats: 1 } }).record.id;
  const ai = t.member("ai", "staff", "agent");
  const ask = t.do(ai, "cancel_booking", { id, refund: 9000 }).asked.id;
  const seen = t.shop.slip(ask, null);
  assert.equal(seen.hidden, true);
  assert.equal(JSON.stringify(seen).includes("9000"), false);
  const full = t.shop.slip(ask, owner);
  assert.equal(full.hidden, false);
  assert.equal((full.changes![0]!.after as Data).refund, 9000);
  refuses("forbidden", () => t.shop.slip(ask, t.member("x", "staff")));
});

test("設計図: 間違いは全部まとめて返る", () => {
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

test("設計図: 改名しても値と帳簿がついてくる。消した項目は、書き戻せば値も戻る", () => {
  const t = open(plain);
  const made = t.do(owner, "create", { collection: "items", data: { name: "a", n: 7, on: true, tags: ["a"] } });
  const id = made.record.id;
  const changed = t.do(owner, "update", { collection: "items", id, data: { n: 8 } });
  t.do(owner, "apply", { rename: { "items.n": "count", "items.tags": "labels", "items.on": "active" }, patch: { collections: { items: { fields: { twice: { expr: "count * 2" } } } } } });
  let r = t.do(owner, "get", { collection: "items", id }).record;
  assert.deepEqual([r.count, r.twice, r.labels, r.active, "n" in r], [8, 16, ["a"], true, false]);
  t.do(owner, "undo", { tx: changed.tx });
  assert.equal(t.do(owner, "get", { collection: "items", id }).record.count, 7);
  t.do(owner, "apply", { patch: { collections: { items: { fields: { name: null } } } } });
  assert.equal("name" in t.do(owner, "update", { collection: "items", id, data: { count: 1 } }).record, false);
  t.do(owner, "apply", { revision: 2 });
  r = t.do(owner, "get", { collection: "items", id }).record;
  assert.deepEqual([r.name, r.count], ["a", 1]);
  const plan = t.do(owner, "plan", { patch: { collections: { items: { fields: { name: { required: true }, count: { min: 5 } } } } } });
  assert.deepEqual(plan.misfits.map((m: Data) => [m.collection, m.count]), [["items", 1]]);
  assert.equal(t.do(owner, "apply", { patch: {} }).revision, 4, "変わらないなら版は進まない");
});

test("集計: まとまりごとの合計が、権限の範囲で出る", () => {
  const t = open(preset("booking"));
  const s = ["x", "y"].map((title) => t.do(owner, "create", { collection: "sessions", data: { title, startsAt: "2027-01-30", capacity: 20, price: 100 } }).record.id);
  t.do(owner, "create", { collection: "bookings", records: [1, 2, 3].map((seats) => ({ name: "n", seats, session: s[seats % 2] })) });
  assert.deepEqual(t.do(owner, "summarize", { collection: "bookings", group: ["session.title"], measures: { 人数: "sum(seats)", 売上: "sum(amount)" }, sort: "-人数" }).rows,
    [{ "session.title": "y", 人数: 4, 売上: 400 }, { "session.title": "x", 人数: 2, 売上: 200 }]);
  assert.deepEqual(t.do(owner, "summarize", { collection: "bookings", where: "seats > 1" }).rows, [{ count: 2 }]);
  refuses("invalid", () => t.do(owner, "summarize", { collection: "bookings", measures: { x: "sum(seats); drop" } }));
});

test("回数の制限と、外への通知", () => {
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
  const [m, ...rest] = t.shop.dueMessages();
  assert.equal(rest.length, 0);
  assert.deepEqual([m!.url, JSON.parse(m!.body)], ["$SLACK", { text: "問い合わせ: 客", tags: ["a"] }]);
  assert.equal(t.shop.dueMessages().length, 0, "配送中のものは、二重に取り出さない");
  t.shop.settleMessage(m!.id, m!.attempts, "HTTP 500");
  t.advance(40_000);
  assert.equal(t.shop.dueMessages()[0]!.attempts, 2);
  for (let i = 0; i < 8; i++) send("a");
  refuses("too_many", () => send("a"));
  send("別の人", { ...visitor, origin: "2.2.2.2" });
  t.advance(3_600_000);
  send("時間が経てば送れる");
  t.shop.base = "https://shop.example";
  const writer = t.member("w", "writer", "agent");
  const id = t.do(writer, "create", { collection: "news", data: { title: "t", body: "b" } }).record.id;
  t.do(writer, "publish", { id });
  const told = t.shop.dueMessages().find((x) => x.url === "https://example.com/a")!;
  assert.match(told.body, /公開する https:\/\/shop\.example\/ask\/ask_/, "承認のリンクを、いつもの連絡先に届けられる");
});

test("引っ越し: 書き出して空の店に読み込むと、鍵も帳簿もそのまま動く", () => {
  const t = open(preset("stock"));
  const { key } = t.do(owner, "issue_key", { member: "banto" });
  const id = t.do(owner, "create", { collection: "products", data: { code: "A", name: "a", price: 1 } }).record.id;
  const received = t.do(owner, "receive", { id, qty: 5 });
  const tables = Object.fromEntries(t.do(owner, "dump").tables.map((table: string) => [table, t.do(owner, "dump", { table }).rows]));
  const to = open();
  assert.deepEqual(to.do(owner, "load", { tables }), { loaded: 2, revision: 1 });
  assert.equal(to.shop.authenticate(key).actor.id, "banto");
  to.do(owner, "undo", { tx: received.tx });
  assert.equal(to.do(owner, "get", { collection: "products", id }).record.stock, 0);
  refuses("refused", () => to.do(owner, "load", { tables }));
});

test("鍵: 期限、停止、最後の持ち主", () => {
  const t = open();
  const { key, id } = t.do(owner, "issue_key", { member: "banto", days: 1 });
  assert.equal(t.shop.authenticate(key).actor.kind, "agent");
  t.advance(DAY + 1);
  refuses("unauthorized", () => t.shop.authenticate(key));
  const second = t.do(owner, "issue_key", { member: "banto" });
  t.do(owner, "revoke_key", { id: second.id });
  refuses("unauthorized", () => t.shop.authenticate(second.key));
  assert.notEqual(id, second.id);
  assert.equal(JSON.stringify(t.do(owner, "members")).includes(key), false);
  assert.equal(JSON.stringify(t.db.all("SELECT * FROM journal")).includes(key), false);
  refuses("refused", () => t.do(owner, "save_member", { id: "owner", disabled: true }), /owner/);
  refuses("invalid", () => t.do(owner, "save_member", { id: "ai", role: "owner", kind: "agent" }));
  refuses("forbidden", () => t.do(as("owner", "owner", "agent"), "issue_key", { member: "owner" }));
});

test("日時: 夏時間のある地域でも、その地の時刻として読む", () => {
  assert.equal(normalizeDateTime("2026-07-01 09:00", "America/New_York"), "2026-07-01T13:00:00.000Z");
  assert.equal(normalizeDateTime("2026-12-01T09:00", "America/New_York"), "2026-12-01T14:00:00.000Z");
  assert.equal(normalizeDateTime("2026-12-01T09:00+0900", "UTC"), "2026-12-01T00:00:00.000Z");
  assert.equal(normalizeDateTime("2026-13-01", "UTC"), null);
  assert.ok(new BantoError("invalid", "x") instanceof Error);
});

test("速さ: 集計と検索は索引で引き、子の表を総なめしない", () => {
  const t = open(preset("booking"));
  const session = t.do(owner, "create", { collection: "sessions", data: { title: "a", startsAt: "2027-01-30", capacity: 9 } }).record.id;
  t.do(PUBLIC, "book", { session, name: "山田", seats: 2 });
  const plans: string[] = [];
  const all = t.shop.db.all.bind(t.shop.db);
  t.shop.db.all = (sql: string, ...args) => {
    if (/^\s*SELECT/.test(sql)) plans.push(...all(`EXPLAIN QUERY PLAN ${sql}`, ...args).map((r) => String(r.detail)));
    return all(sql, ...args);
  };
  assert.equal(t.do(owner, "find", { collection: "sessions", where: "left > 6" }).records[0].left, 7);
  assert.equal(t.do(owner, "find", { collection: "bookings", where: `session == '${session}'` }).records.length, 1);
  t.do(PUBLIC, "book", { session, name: "佐藤", seats: 1 });
  assert.ok(plans.some((p) => /^SEARCH t\d+ USING COVERING INDEX i_bookings__session_for_/.test(p)), plans.join("\n"));
  assert.ok(plans.some((p) => /^SEARCH .* USING INDEX i_bookings__session_for_/.test(p)), plans.join("\n"));
  assert.deepEqual(plans.filter((p) => /^SCAN t\d+/.test(p)), []);
});

test("上限: 番頭にも暴走の歯止めがあり、緩めるには人が要る", () => {
  const t = open({ name: "店", collections: { a: { fields: { n: { type: "number" } } } } });
  const add = (actor = banto) => t.do(actor, "create", { collection: "a", data: { n: 1 } });
  t.do(banto, "create", { collection: "a", records: Array.from({ length: 500 }, () => ({ n: 0 })) });
  for (let i = 0; i < 999; i++) add();
  const stopped = refuses("too_many", () => add(), /1000\/hour/);
  assert.match(stopped.hint!, /^\d+ 秒後/);
  add(owner);
  assert.equal(t.do(banto, "find", { collection: "a", limit: 1 }).records.length, 1, "読むのは止めない");
  assert.ok(t.do(banto, "apply", { patch: { agentLimit: "5000/hour" } }).asked, "止まった後でも、緩める依頼は出せる");
  assert.ok(t.do(banto, "apply", { patch: { agentLimit: "900/minute" } }).asked, "回数が減っても、速くなるなら緩めている");
  assert.ok(!t.do(banto, "apply", { patch: { agentLimit: "10/hour" } }).asked, "きつくするのは任せる");
  assert.ok(t.do(banto, "apply", { patch: { agentLimit: null } }).asked, "外して元の値に戻すのも、緩めること");
  t.do(owner, "apply", { patch: { agentLimit: "5000/hour" } });
  add();
  refuses("invalid", () => t.do(owner, "apply", { patch: { agentLimit: "たくさん" } }));
  t.advance(3_600_001);
  add();
});

test("台帳の確認: どの操作を通っても効き、定期実行や設計図の変更ですり抜けられない", () => {
  const t = open(preset("booking"));
  const set = (ask: Data | null) => t.do(banto, "apply", { patch: { collections: { sessions: { ask } } } });
  const make = (title: string) => t.do(owner, "create", { collection: "sessions", data: { title, startsAt: "2099-01-01", capacity: 5, price: 1000 } }).record.id;
  const [a, b] = [make("a"), make("b")];
  assert.ok(!set({ delete: true, update: "before.price != price" }).asked, "付けるのは、尋ねずにできる");
  assert.ok(t.do(banto, "update", { collection: "sessions", id: a, data: { title: "A" } }).tx);
  const price = t.do(banto, "update", { collection: "sessions", id: a, data: { price: 1 } }).asked;
  assert.ok(price);
  assert.equal(t.do(owner, "decide", { id: price.id, approve: true }).state, "approved");
  assert.equal(t.do(owner, "get", { collection: "sessions", id: a }).record.price, 1);
  assert.ok(t.do(banto, "delete", { collection: "sessions", id: b }).asked);
  t.do(banto, "apply", { patch: { actions: { wipe: { on: "sessions", steps: [{ delete: true }] } } } });
  assert.ok(t.do(banto, "wipe", { id: b }).asked, "操作を足して消そうとしても、止まる");
  assert.ok(t.do(banto, "apply", { patch: { jobs: { wipe: { every: "1h", run: "wipe", where: "true" } } } }).asked);
  assert.ok(t.do(banto, "apply", { patch: { collections: { sessions: { fields: { price: { min: null } } } } } }).asked);
  assert.ok(t.do(banto, "apply", { patch: { collections: { sessions: { fields: { price: { label: "料金" } } } } } }).revision, "見出しを直すだけなら聞かない");
  assert.ok(set(null).asked);
  assert.ok(t.do(owner, "delete", { collection: "sessions", id: b }).tx, "自分で認められる人には聞かない");
});

test("役割にだけ付いた確認は、番頭には効かないと知らせる", () => {
  const t = open(preset("booking"));
  assert.equal(t.do(banto, "describe").attention, undefined);
  const { notes } = t.do(owner, "apply", { patch: { roles: { staff: { run: { confirm_booking: { ask: "seats > 5" } } } } } });
  assert.match(notes[0], /番頭には効かない/);
  assert.equal(t.do(banto, "describe").attention.length, 1);
});

test("確認や役割は、きつくするだけなら尋ねず、緩めるときと、言い切れないときに尋ねる", () => {
  const t = open(preset("booking"));
  const asks = (patch: Data) => !!t.do(banto, "apply", { patch, preview: true }).needsApproval;
  const ask = (value: unknown) => ({ actions: { cancel_booking: { ask: value } } });
  // いまは input.refund > 5000
  for (const value of ["input.refund > 3000", "input.refund > 5000 or input.refund == 1", "(input.refund > 5000) or id != ''", true])
    assert.equal(asks(ask(value)), false, String(value));
  for (const value of ["input.refund > 9000", "input.refund < 3000", "input.refund > 5000 and id != ''", "not (input.refund > 3000)", "input.refund >= 5000", null])
    assert.equal(asks(ask(value)), true, String(value));
  assert.equal(asks({ actions: { cancel_booking: { ask: true, require: null } } }), true, "きつくするふりをして、ほかも変えることはできない");
  const staff = (role: Data) => ({ roles: { staff: role } });
  assert.equal(asks(staff({ run: { cancel_booking: null } })), false);
  assert.equal(asks(staff({ run: { confirm_booking: { ask: "seats > 5" } } })), false);
  assert.equal(asks(staff({ can: { bookings: { update: { fields: ["note"] } } } })), false);
  assert.equal(asks(staff({ can: { bookings: { delete: true } } })), true);
  assert.equal(asks(staff({ can: { bookings: { update: { fields: ["note", "state"] } } } })), true);
  assert.equal(asks(staff({ approve: true })), true);
  assert.equal(asks({ roles: { manager: { run: { cancel_booking: false } } } }), false, "* から 1 つ除く");
  assert.equal(asks({ roles: { manager: { run: { "*": null, book: true } } } }), false);
});

test("役割にだけ確認が付いた店でも、操作に確認を足すのは尋ねずに通る", () => {
  const bp = preset("booking");
  delete bp.actions!.cancel_booking!.ask;
  bp.roles!.staff!.run!.cancel_booking = { ask: "input.refund > 5000" };
  const t = open(bp);
  assert.equal(t.do(banto, "apply", { patch: { actions: { cancel_booking: { ask: "input.refund > 5000" } } } }).revision, 2);
});

test("会話の中で答えられる時間: 人が答えたときだけ延び、端末での確認から 24 時間で終わる", () => {
  const t = open(preset("booking"));
  t.shop.startSession(owner, "c1", "owner");
  const until = () => t.shop.sessionOf("c1")?.until.slice(0, 16) ?? null;
  const at = t.clock.now.getTime();
  const plus = (h: number) => new Date(at + h * 3_600_000).toISOString().slice(0, 16);
  assert.equal(until(), plus(8));
  t.advance(5 * 3_600_000);
  t.do(banto, "find", { collection: "bookings" });
  assert.equal(until(), plus(8), "AI が働いても延びない");
  t.shop.answered("c1");
  assert.equal(until(), plus(13));
  for (const _ of [1, 2]) (t.advance(7 * 3_600_000), t.shop.answered("c1"));
  assert.equal(until(), plus(24), "答え続けていても、24 時間で終わる");
  t.advance(5 * 3_600_000 + 1);
  assert.equal(until(), null);
  assert.equal(t.shop.sessionOf("c2"), null);
  t.shop.startSession(owner, "c1", "sato");
  assert.equal(until(), null, "ほかの人の接続は開けない");
  t.shop.startSession(owner, "c1", "owner");
  assert.ok(!t.do(banto, "apply", { patch: { session: "0m" } }).asked);
  assert.equal(until(), null, "短くすれば、すぐに効く");
  assert.ok(t.do(banto, "apply", { patch: { session: null } }).asked);
  assert.ok(t.do(banto, "apply", { patch: { sessionMax: "3d" } }).asked);
});
