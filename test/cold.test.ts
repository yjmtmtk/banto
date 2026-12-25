import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { handle } from "../src/http.ts";
import { csvStream, runImports } from "../src/imports.ts";
import { openDb } from "../src/node.ts";
import { call, callAndWait } from "../src/ops.ts";
import { PLUGINS } from "../src/plugins.ts";
import { keep } from "../src/rewind.ts";
import { shelve } from "../src/stacks.ts";
import type { Blobs } from "../src/store.ts";
import { DAY } from "../src/time.ts";
import { createTotals } from "../src/totals.ts";
import type { Actor, Blueprint, Data } from "../src/types.ts";
import { work } from "../src/work.ts";
import { Workspace } from "../src/workspace.ts";
import { dice } from "./dice.ts";
import { banto, open, owner } from "./helpers.ts";

const blueprint = {
  name: "x", timezone: "Asia/Tokyo",
  collections: {
    customers: { fields: { name: { type: "text" }, vip: { type: "boolean" }, open: { type: "rollup", from: "lines", via: "customer", op: "sum", field: "amount", where: "bill == null" }, bought: { type: "rollup", from: "orders", via: "customer", op: "sum", field: "net" } } },
    products: { fields: { name: { type: "text" }, price: { type: "number" }, stock: { type: "rollup", from: "moves", via: "product", op: "sum", field: "qty" } }, rules: [{ check: "stock >= -1000", message: "out of stock" }] },
    orders: { fields: { customer: { type: "ref", to: "customers" }, day: { type: "date" }, net: { type: "rollup", from: "lines", via: "order", op: "sum", field: "amount" }, count: { type: "rollup", from: "lines", via: "order", op: "count" } } },
    bills: { fields: { customer: { type: "ref", to: "customers" }, total: { type: "rollup", from: "lines", via: "bill", op: "sum", field: "amount" }, half: { type: "formula", expr: "total / 2" } } },
    lines: { sort: "-day", fields: { order: { type: "ref", to: "orders" }, customer: { type: "ref", to: "customers" }, product: { type: "ref", to: "products" }, day: { type: "date" }, at: { type: "datetime" }, qty: { type: "number" }, price: { type: "number" }, amount: { type: "formula", expr: "qty * price" }, bill: { type: "ref", to: "bills" }, tags: { type: "select", options: ["a", "b", "c"], multiple: true }, done: { type: "boolean" }, note: { type: "text" } } },
    moves: { fields: { product: { type: "ref", to: "products" }, order: { type: "ref", to: "orders" }, qty: { type: "number" }, kind: { type: "select", options: ["in", "out"] } } },
  },
  actions: {
    sell: { input: { customer: { type: "ref", to: "customers" }, product: { type: "ref", to: "products" }, qty: { type: "number" }, day: { type: "date" } }, steps: [
      { create: "orders", as: "o", set: { customer: "=input.customer", day: "=input.day" } },
      { create: "lines", set: { order: "=o.id", customer: "=input.customer", product: "=input.product", qty: "=input.qty", price: "=input.product.price", day: "=input.day", at: "=now()", tags: ["a"] } },
      { create: "lines", set: { order: "=o.id", customer: "=input.customer", product: "=input.product", qty: 1, price: 0.1, day: "=input.day" } },
      { create: "moves", set: { product: "=input.product", order: "=o.id", qty: "=-input.qty", kind: "out" } }] },
    bill: { on: "customers", input: { until: { type: "date" } }, steps: [{ create: "bills", as: "b", set: { customer: "=target.id" } }, { update: "lines", where: "customer == target.id and bill == null and day <= input.until", set: { bill: "=b.id" } }] },
    unbill: { on: "bills", steps: [{ update: "lines", where: "bill == target.id", set: { bill: null } }] },
    note_first: { on: "orders", input: { note: { type: "text" } }, steps: [{ find: "lines", as: "l", where: "order == target.id", sort: "qty" }, { if: "l.id != null", update: "lines", where: "id == l.id", set: { note: "=input.note" } }], answer: { n: "=target.count" } },
  },
  roles: {
    staff: { journal: true, undo: true, can: { orders: true, lines: { read: { where: "qty > 1", fields: ["order", "day", "qty", "amount", "product"] }, update: true }, products: true, customers: true }, run: { sell: true, note_first: true } },
    rep: { can: { lines: { read: { where: "customer.vip and day >= '2026-02-01'" } }, customers: true } },
  },
};
const RULE = { archive: { records: { lines: { after: "30d", when: "bill != null" }, moves: { after: "30d" } } } };

function twin(from: { db: { all(sql: string, ...p: any[]): unknown } }, now: () => Date, rows: number) {
  const folder = mkdtempSync(join(tmpdir(), "banto-cold-"));
  from.db.all("VACUUM INTO ?", join(folder, "x.db"));
  const db = openDb(join(folder, "x.db"));
  const workspace = new Workspace(db, now, PLUGINS);
  const kept = new Map<string, Uint8Array>();
  const store = { reads: 0 };
  const blobs = {
    name: "own", put: async (id: string, body: Uint8Array) => void kept.set(id, body),
    get: async (id: string) => (store.reads++, kept.get(id) ?? null), delete: async (id: string) => void kept.delete(id),
  } as unknown as Blobs;
  workspace.shelf.useStores({ blobs });
  workspace.cold.limits = { rows };
  return {
    db, workspace, kept, store, blobs,
    go: (actor: Actor, op: string, input: Data = {}) => callAndWait(workspace, actor, op, input) as Promise<any>,
    shelve: () => (workspace.cold.replan(), shelve(workspace, blobs)),
    end: () => (db.close(), rmSync(folder, { recursive: true, force: true })),
  };
}
type Twin = ReturnType<typeof twin>;
const rows = (db: Twin["db"], what: string) => Number(db.all(`SELECT count(*) n FROM ${what}`)[0]!.n);
/** New ids and times of their own differ, so they are left out where something was made. */
const outcome = async (run: () => unknown, made = false) => {
  try {
    const text = JSON.stringify(await run());
    return JSON.parse(made ? text.replace(/"\w+_[0-9a-z]{21}"/g, '"id"') : text) as any;
  } catch (e) { if (!("code" in (e as object))) throw e; return { refused: (e as Error).message }; }
};

function lived(seed: number, count: number) {
  const s = open(blueprint, "2026-01-01T00:00:00.000Z");
  const { upTo, one } = dice(seed);
  const ids = (r: any) => r.ids as string[];
  const customers = ids(s.do(owner, "create", { collection: "customers", records: Array.from({ length: 6 }, (_, i) => ({ name: `c${i}`, vip: i % 2 === 0 })) }));
  const products = ids(s.do(owner, "create", { collection: "products", records: Array.from({ length: 5 }, (_, i) => ({ name: `p${i}`, price: 10.1 * i + 0.2 })) }));
  s.do(owner, "create", { collection: "moves", records: products.map((product) => ({ product, qty: 5000, kind: "in" })) });
  const txs: string[] = [], people = [owner, banto, s.member("sato", "staff"), s.member("rin", "rep")];
  for (let i = 0; i < count; i++) {
    s.advance((150 / count) * DAY);
    const day = new Date(s.clock.now).toISOString().slice(0, 10);
    const r: any = i % 12 === 11 ? s.do(owner, "bill", { id: one(customers), until: day }) : s.do(owner, "sell", { customer: one(customers), product: one(products), qty: 1 + upTo(5), day });
    txs.push(r.change);
  }
  const of = (c: string) => s.db.all(`SELECT id FROM c_${c}`).map((r) => String(r.id));
  return { s, customers, products, orders: of("orders"), bills: of("bills"), lines: of("lines"), moves: of("moves"), txs, people, one, upTo };
}

/** COLD=20 tries that many made-up histories. FROM says where to begin. */
const FROM = Number(process.env.FROM ?? 3);
for (let seed = FROM; seed < FROM + Number(process.env.COLD ?? 2); seed++) test(`records in the archive are read and written as if they had never left (${seed})`, async () => {
  const w = lived(seed, 240);
  const { s, one, upTo, people } = w;
  s.do(owner, "apply", { patch: RULE });
  s.advance(5 * DAY);
  const now = () => new Date(s.clock.now);
  const [a, b] = [twin(s, now, 40), twin(s, now, 40)];
  try {
    const before = [rows(b.db, "c_lines"), rows(b.db, "c_moves")] as const;
    await b.shelve();
    assert.ok(rows(b.db, "cold") >= 6 && rows(b.db, "c_lines") < before[0] * 0.8 && rows(b.db, "c_moves") < before[1] * 0.6, `${rows(b.db, "cold")} files, ${rows(b.db, "c_lines")} of ${before[0]} lines`);
    /** From when on each makes changes of its own. */
    let later = false;
    const same = async (actor: Actor, op: string, input: Data, made = false) => {
      const [x, y] = (await Promise.all([a, b].map((t) => outcome(() => t.go(actor, op, input), made)))).map((r) => (later ? JSON.parse(JSON.stringify(r).replace(/"tx_\w+"/g, '"tx"')) : r));
      assert.deepEqual(y, x, `${actor.id} ${op} ${JSON.stringify(input)}`);
      return x;
    };
    const day = () => new Date(Date.parse("2026-01-01") + upTo(155) * DAY).toISOString().slice(0, 10);
    const where = (): string | undefined => one([
      () => undefined, () => `order == '${one(w.orders)}'`, () => `day >= '${day()}'`, () => `'${day()}' > day and qty >= ${upTo(5)}`, () => `customer == '${one(w.customers)}' and day < '${day()}'`,
      () => `bill == null`, () => `bill != null and amount > 20`, () => `product in ['${one(w.products)}', '${one(w.products)}'] and not done`, () => `at > '${day()}'`, () => `has(tags, 'a') and customer.vip`,
      () => `day == '${day()}' or qty == 3`, () => `createdAt >= '${day()}'`, () => `id == '${one(w.lines)}'`, () => `order.day <= '${day()}'`, () => `day >= '2026-02' and day < '2026-03'`, () => `price == 0.1`, () => "note == null",
    ])();
    const questions = async (n: number) => {
      for (let i = 0; i < n; i++) {
        const actor = one(people);
        const cond = where();
        const input = { collection: "lines", ...(cond ? { where: cond } : {}) };
        const sort = one(["-day", "day", "qty", "-createdAt", "amount", "bill", "-bill", "order,-qty", undefined] as (string | undefined)[]);
        let cursor: unknown;
        for (let page = 0; page < 6; page++) {
          const r = await same(actor, "find", { ...input, ...(sort ? { sort } : {}), limit: one([3, 25, 100]), ...(cursor ? { cursor } : {}) });
          if (!(cursor = r.next)) break;
        }
        await same(actor, "summarize", { ...input, measures: { n: "count()", s: "sum(amount)", m: "max(day)" }, ...(i % 2 ? { group: one([["product"], ["month(day)"], ["customer", "bill"]]) } : {}) });
        await same(actor, "get", { collection: "lines", id: one(w.lines) });
        await same(actor, "history", { collection: one(["lines", "moves"]), id: one([...w.lines, ...w.moves]) });
        await same(actor, "changes", { change: one(w.txs) });
        await same(actor, "summarize", { collection: "moves", group: ["product"], measures: { s: "sum(qty)" } });
      }
    };
    const totals = async () => { for (const collection of ["customers", "products", "orders", "bills"]) await same(owner, "find", { collection, limit: 500, sort: "id" }); };
    await questions(40);
    await totals();
    assert.ok(b.store.reads > 50 && !a.store.reads);
    // Reading left nothing behind.
    assert.equal(rows(b.db, "c_lines") + Number(b.db.all("SELECT sum(count) n FROM cold WHERE collection = 'lines'")[0]!.n), before[0]);
    let done = 0;
    later = true;
    for (let i = 0; i < 60; i++) {
      s.advance(3_600_000);
      const [op, input] = one([
        () => ["update", { collection: "lines", id: one(w.lines), data: { qty: upTo(9), ...(i % 3 ? {} : { bill: null }) } }],
        () => ["update", { collection: "lines", records: [one(w.lines.slice(0, 90)), one(w.lines.slice(90))].map((id) => ({ id, data: { note: `n${i}` } })) }],
        () => ["delete", { collection: "lines", id: one(w.lines) }],
        () => ["delete", { collection: one(["products", "orders", "bills"]), id: one([...w.products, ...w.orders, ...w.bills]) }],
        () => ["undo", { change: one(w.txs), leaveChanged: true }],
        () => ["unbill", { id: one(w.bills) }],
        () => ["note_first", { id: one(w.orders), input: { note: `first ${i}` } }],
        () => ["restore", { collection: "lines", id: one(w.lines), version: 1 }],
        () => ["update", { collection: "products", id: one(w.products), data: { price: upTo(100) } }],
      ] as (() => [string, Data])[])();
      const r = await same(one([owner, owner, banto, people[2]!]), op, { ...input, ...(i % 4 ? {} : { preview: true }) }, true);
      if (!r.refused) done++;
      if (i % 15 === 14) await b.shelve(), await totals(), await questions(4);
    }
    assert.ok(done > 20, `${done} changes`);
    await totals();
    // Counted anew, the totals are what they were.
    const kept = () => b.db.all(`SELECT * FROM "k:products" ORDER BY id`).concat(b.db.all(`SELECT * FROM "k:orders" ORDER BY id`));
    const were = kept();
    for (const { name } of b.db.all("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'k:%'")) b.db.all(`DROP TRIGGER "${name}"`);
    createTotals(b.db, b.workspace.blueprint as Blueprint);
    const round = (list: Data[]) => list.filter((r) => Object.entries(r).some(([k, v]) => k !== "id" && v)).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === "number" ? Number(v.toFixed(6)) : v])));
    assert.deepEqual(round(kept()), round(were));
    // Another name reaches the files. And without the rule everything comes home.
    for (const t of [a, b]) await t.go(owner, "apply", { rename: { "lines.day": "on" }, patch: { collections: { lines: { sort: "-on" } }, actions: { sell: null, bill: null }, roles: { rep: null, staff: { run: { sell: null }, can: { lines: { read: { fields: ["order", "qty"] } } } } } } });
    await same(owner, "find", { collection: "lines", where: "on < '2026-02-10'", sort: "on,id", limit: 500 });
    await assert.rejects(() => b.go(owner, "apply", { patch: { collections: { orders: { fields: { most: { type: "rollup", from: "lines", via: "order", op: "sum", field: "qty" } } } } } }), /in the archive/);
    for (const t of [a, b]) await t.go(owner, "apply", { patch: { archive: null } });
    await b.shelve();
    assert.equal(rows(b.db, "cold WHERE back IS NULL"), 0);
    assert.equal(rows(b.db, "carried"), 0);
    for (const c of Object.keys(blueprint.collections)) assert.deepEqual(b.db.all(`SELECT id, version, data FROM c_${c} ORDER BY id`).length, a.db.all(`SELECT id FROM c_${c}`).length, c);
    const reads = b.store.reads;
    await same(owner, "summarize", { collection: "lines", group: ["product"], measures: { s: "sum(amount)" } });
    assert.equal(b.store.reads, reads);
  } finally {
    a.end();
    b.end();
  }
});

test("what is erased for good leaves the files of the archive too, and whoever cannot wait is told so", async () => {
  const w = lived(5, 60);
  const { s } = w;
  s.do(owner, "update", { collection: "lines", id: w.lines[0]!, data: { note: "unforgettable" } });
  s.do(owner, "apply", { patch: RULE });
  s.advance(40 * DAY);
  const b = twin(s, () => new Date(s.clock.now), 40);
  const words = () => [...b.kept.values()].map((body) => gunzipSync(body).toString()).filter((text) => text.includes("unforgettable")).length;
  try {
    await b.go(owner, "apply", { patch: { archive: { records: { lines: { when: "qty > 0" } } } } });
    await b.shelve();
    assert.equal(words(), 1);
    assert.throws(() => call(b.workspace, owner, "get", { collection: "lines", id: w.lines[0]! }), /archive/);
    assert.throws(() => call(b.workspace, owner, "summarize", { collection: "lines" }), /archive/);
    // Deleting brings it back, purging clears the file.
    await b.go(owner, "delete", { collection: "lines", id: w.lines[0]! });
    await b.go(owner, "purge", { collection: "lines", id: w.lines[0]! });
    await b.shelve();
    // A file that goes is cleared soon after.
    for (const { id } of b.db.all("SELECT id FROM files WHERE gone = 1")) b.kept.delete(String(id));
    assert.equal(words(), 0);
    assert.equal((await b.go(owner, "summarize", { collection: "lines" })).rows[0].count, w.lines.length - 1);
    // Looking through all of them does not write what no index needs.
    const asked: string[] = [];
    const { db } = b.workspace as unknown as { db: { all: (sql: string, ...p: any[]) => any[] } }, { all } = db;
    db.all = (sql, ...p) => (asked.push(sql), all(sql, ...p));
    await b.go(owner, "summarize", { collection: "lines", measures: { s: "sum(amount)" } });
    db.all = all;
    assert.ok(asked.some((q) => /INTO "c:beside"/.test(q)) && !asked.some((q) => /INTO "c_lines"/.test(q)), asked.join("\n"));
    assert.equal(b.db.all("SELECT 1 FROM sqlite_master WHERE name = 'c:beside'").length, 0);
  } finally {
    b.end();
  }
});

test("only records that nothing else hangs on can go to the archive", () => {
  const why = (patch: Data, name = "lines") => {
    const s = open(blueprint);
    try { s.do(owner, "apply", { patch: { ...patch, archive: { records: { [name]: { after: "60d" } } } } }); return ""; }
    catch (e) { return JSON.stringify(e); }
  };
  assert.equal(why({}), "");
  assert.match(why({}, "orders"), /refers to it/);
  assert.match(why({ collections: { orders: { fields: { last: { type: "rollup", from: "lines", via: "order", op: "max", field: "day" } } } } }), /its max/);
  assert.match(why({ collections: { lines: { unique: [["order", "product"]] } } }), /unique/);
  assert.match(why({ collections: { lines: { search: true } } }), /search/);
  assert.match(why({ collections: { lines: { lock: { when: "bill != null" } } } }), /lock/);
  assert.match(why({ collections: { orders: { fields: { today: { type: "rollup", from: "lines", via: "order", op: "count", where: "day == today()" } } } } }), /each time/);
});

test("jobs, imports, exports and visitors have the archive too, and a store that fails stops nothing else", async () => {
  const w = lived(7, 120);
  const { s } = w;
  s.do(owner, "apply", { patch: { ...RULE, actions: { mark: { on: "lines", steps: [{ set: { note: "seen" } }] } }, roles: { public: { can: { lines: { read: { fields: ["day", "qty"] } } } } } } });
  s.advance(40 * DAY);
  // The clock goes on while files are read.
  let ms = 0;
  const b = twin(s, () => new Date(s.clock.now.getTime() + (ms += 7)), 40);
  const get = b.blobs.get;
  const all = Number(b.db.all("SELECT count(*) n FROM c_lines")[0]!.n);
  const round = async () => { b.workspace.shelf.rest(null); await work({ workspace: b.workspace, blobs: b.blobs, origin: null } as never, {}); };
  try {
    await b.shelve();
    const away = () => Number(b.db.all("SELECT coalesce(sum(count - json_array_length(out)), 0) n FROM cold WHERE collection = 'lines'")[0]!.n);
    const moved = away();
    assert.ok(moved > 50);
    // A condition with the clock in it is asked twice without being another one.
    assert.equal((await b.go(owner, "summarize", { collection: "lines", where: "createdAt < now()" })).rows[0].count, all);

    const visitor = async (op: string, input: Data) => (await (await handle(new Request(`http://x.example/api/${op}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }), { workspace: b.workspace, blobs: b.blobs, origin: null } as never)).json()) as any;
    assert.equal((await visitor("summarize", { collection: "lines" })).rows[0].count, all);
    const asked = [];
    for (let i = 0; i < 200; i++) asked.push((await visitor("summarize", { collection: "lines", where: `qty > ${i / 1000}` })).error?.code);
    assert.ok(asked.includes("too_many") && !asked[0], "what visitors read of the archive counts");

    const csv = await new Response(csvStream(b.workspace, owner, { collection: "lines", columns: { id: "id", "数": "qty" } })).text();
    assert.equal(csv.trim().split(/\r?\n/).length, all + 1);

    const old = b.db.all("SELECT json_group_array(id) ids FROM c_lines")[0]!.ids as string;
    const some = w.lines.filter((id) => !old.includes(id)).slice(0, 30);
    b.kept.set("file_a", new TextEncoder().encode(`id,note\n${some.map((id) => `${id},imported`).join("\n")}`));
    b.db.all("INSERT INTO files(id,name,type,size,by,at,store,used) VALUES('file_a','a.csv','text/csv',?,'owner',?,'own',1)", b.kept.get("file_a")!.length, s.clock.now.toISOString());
    const { change } = await b.go(owner, "import_csv", { file: "file_a", collection: "lines", key: "id", create: false });
    await runImports(b.workspace);
    const done = await b.go(owner, "changes", { change });
    assert.equal(done.state, "done", JSON.stringify(done));
    assert.equal((await b.go(owner, "summarize", { collection: "lines", where: "note == 'imported'" })).rows[0].count, 30);
    assert.equal(away(), moved - 30);
    await b.go(owner, "undo", { change });
    await runImports(b.workspace);
    assert.equal((await b.go(owner, "summarize", { collection: "lines", where: "note == 'imported'" })).rows[0].count, 0);

    await b.go(owner, "apply", { patch: { jobs: { look: { every: "1d", run: "mark", where: "createdAt < now() and note == null and bill != null" } } } });
    s.advance(DAY + 60_000);
    b.blobs.get = async () => { throw new Error("no connection"); };
    const { error } = console;
    console.error = () => {};
    await round();
    console.error = error;
    assert.match(String(b.db.all("SELECT error FROM jobs")[0]!.error), /could not be read/);
    b.blobs.get = get;
    s.advance(DAY);
    for (let i = 0; i < 4; i++) await round();
    const { rows: [left] } = await b.go(owner, "summarize", { collection: "lines", where: "bill != null", group: ["note"] });
    assert.equal(left.note, "seen", JSON.stringify([left, b.db.all("SELECT * FROM jobs")]));
  } finally {
    b.end();
  }
});

test("records in the archive come along when the database goes back in time", async () => {
  const w = lived(9, 100);
  const { s } = w;
  s.do(owner, "apply", { patch: RULE });
  s.advance(40 * DAY);
  const now = () => new Date(s.clock.now);
  const t = twin(s, now, 40);
  let back: Twin | undefined;
  try {
    // At the moment it goes back to, some are in the archive, and since then one came back, one was erased for good, and more moved.
    await t.go(owner, "apply", { patch: { archive: { records: { lines: { after: "120d" } } } } });
    await t.shelve();
    const ask = (x: Twin) => x.go(owner, "find", { collection: "lines", limit: 500, sort: "id" });
    const was = (await ask(t)).records as Data[];
    const then = now().toISOString();
    back = twin(t, now, 40);
    s.advance(DAY);
    const there = t.db.all("SELECT json_group_array(id) ids FROM c_lines")[0]!.ids as string;
    const [one, gone] = w.lines.filter((id) => !there.includes(id)) as [string, string];
    await t.go(owner, "update", { collection: "lines", id: one, data: { note: "later" } });
    await t.go(owner, "delete", { collection: "lines", id: gone });
    await t.go(owner, "purge", { collection: "lines", id: gone });
    await t.go(owner, "apply", { patch: { archive: { records: { lines: { after: "30d" } } } } });
    s.advance(10 * DAY);
    await t.shelve();
    assert.ok(rows(t.db, "cold") > rows(back.db, "cold"));
    for (const { id } of t.workspace.shelf.gone()) await t.blobs.delete(String(id)), t.workspace.shelf.forget(id);
    for (const [id, body] of t.kept) back.kept.set(id, body);
    back.workspace.eraser.afterReturn(JSON.parse(JSON.stringify(keep(t.db, { token: "t", at: now().toISOString(), to: then, undo: "u" }))));
    assert.deepEqual((await ask(back)).records, was.filter((r) => r.id !== gone));
    await assert.rejects(() => back!.go(owner, "get", { collection: "lines", id: gone }), /no|not/);
    await back.shelve();
    assert.deepEqual((await ask(back)).records, was.filter((r) => r.id !== gone));
  } finally {
    t.end(), back?.end();
  }
});
