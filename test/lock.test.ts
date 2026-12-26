import assert from "node:assert/strict";
import { test } from "node:test";
import { ObantoError } from "../src/errors.ts";
import { openDb } from "../src/node.ts";
import { call, callAndWait } from "../src/ops.ts";
import type { Blobs } from "../src/store.ts";
import type { Blueprint, Data } from "../src/types.ts";
import { Workspace } from "../src/workspace.ts";
import { dice } from "./dice.ts";
import { as, assertTotals, banto, open, owner, refuses } from "./helpers.ts";

/** Made-up workspaces in which nothing closed may change, whatever is tried. LOCKS=300 runs more of them, and a failure names the seed. */
const COUNT = Number(process.env.LOCKS ?? 12);
const FROM = Number(process.env.FROM ?? 1);

type Rec = Data & { id: string };
type Books = Record<string, Map<string, Rec>>;
/** What goes on moving in a closed bill, and what the engine writes beside every change. */
const MOVES = ["paidOn", "paid", "late", "visits", "seen", "version", "updatedAt", "updatedBy"];
const LINKS = [
  undefined,
  { match: "customer == this.customer and month == this.month", make: true },
  { match: "customer == this.customer and month == this.month and sentOn == null", sort: "-createdAt" },
];

const shop = (link: number, lock: Data | null = { when: "sentOn != null", with: ["orders.bill", "lines.order"], except: ["paidOn"] }): Data => ({
  name: "Shop", timezone: "Asia/Tokyo",
  collections: {
    products: { fields: { name: { type: "text" }, price: { type: "number" }, tags: { type: "json" } } },
    customers: { fields: { name: { type: "text" }, owed: { type: "rollup", from: "bills", via: "customer", op: "sum", field: "total" }, bought: { type: "rollup", from: "orders", via: "customer", op: "sum", field: "amount" } } },
    bills: { ...(lock ? { lock } : {}), fields: {
      customer: { type: "ref", to: "customers" }, month: { type: "text" }, sentOn: { type: "date" }, paidOn: { type: "date" }, note: { type: "text" },
      count: { type: "rollup", from: "orders", via: "bill", op: "count" }, total: { type: "rollup", from: "orders", via: "bill", op: "sum", field: "amount" }, most: { type: "rollup", from: "orders", via: "bill", op: "max", field: "price" },
      who: { type: "formula", expr: "customer.name" }, text: { type: "formula", expr: "who & ': ' & total" },
      paid: { type: "formula", expr: "paidOn != null" }, late: { type: "formula", expr: "sentOn < today()" }, visits: { type: "rollup", from: "visits", via: "bill", op: "count" }, seen: { type: "formula", expr: "visits > 0 and total > 0" },
    } },
    orders: { fields: {
      customer: { type: "ref", to: "customers" }, month: { type: "text" }, product: { type: "ref", to: "products" }, qty: { type: "number" }, note: { type: "text" },
      bill: { type: "ref", to: "bills", ...LINKS[link] },
      what: { type: "formula", expr: "product.name" }, price: { type: "formula", expr: "product.price" }, dear: { type: "formula", expr: "price > 5" },
      extra: { type: "rollup", from: "lines", via: "order", op: "sum", field: "cost" }, amount: { type: "formula", expr: "price * qty + extra" },
    } },
    lines: { fields: { order: { type: "ref", to: "orders" }, product: { type: "ref", to: "products" }, qty: { type: "number" }, cost: { type: "formula", expr: "qty * product.price" } } },
    visits: { fields: { bill: { type: "ref", to: "bills" } } },
  },
  actions: {
    // They write with the rights of the blueprint, and one sets off another.
    correct: { on: "products", input: { price: { type: "number" }, to: { type: "date" } }, steps: [{ set: { price: "=input.price" } }, { update: "orders", where: "product == target.id and qty > 4", set: { note: "corrected" } }] },
    send: { on: "bills", input: { on: { type: "date" }, note: { type: "text" } }, steps: [{ if: "input.note != null", set: { note: "=input.note" } }, { set: { sentOn: "=input.on" } }] },
    move: { on: "orders", input: { to: { type: "ref", to: "customers" }, month: { type: "text" } }, steps: [{ set: { customer: "=input.to", month: "=input.month" } }] },
    mark: { on: "orders", steps: [{ if: "note != 'm'", set: { note: "m" } }] },
  },
  when: { marked: { on: "orders.create", if: "qty == 7", run: "mark" } },
});

/** What an open record shows, worked out without the engine. What is closed goes in as it is shown. */
function shown(b: Books, shut: (collection: string, r: Rec) => boolean, today: string) {
  const all = (c: string, fits: (r: Rec) => boolean) => [...b[c]!.values()].filter(fits);
  const sum = (list: Rec[], f: string) => list.reduce((n, r) => n + Number(r[f] ?? 0), 0);
  const of = (c: string, id: unknown) => b[c]!.get(String(id));
  const times = (x: unknown, y: unknown) => (x == null || y == null ? null : Number(x) * Number(y));
  const put = (c: string, make: (r: Rec) => Data) => { for (const r of b[c]!.values()) Object.assign(r, shut(c, r) ? Object.fromEntries(Object.entries(make(r)).filter(([k]) => MOVES.includes(k))) : make(r)); };
  put("lines", (l) => ({ cost: times(l.qty, of("products", l.product)?.price) }));
  put("orders", (o) => {
    const p = of("products", o.product);
    const extra = sum(all("lines", (l) => l.order === o.id), "cost");
    const base = times(p?.price, o.qty);
    return { what: p?.name ?? null, price: p?.price ?? null, dear: p?.price == null ? null : Number(p.price) > 5, extra, amount: base === null ? null : base + extra };
  });
  put("bills", (r) => {
    const orders = all("orders", (o) => o.bill === r.id);
    const total = sum(orders, "amount");
    const prices = orders.flatMap((o) => (o.price == null ? [] : [Number(o.price)]));
    const who = of("customers", r.customer)?.name ?? null;
    return { count: orders.length, total, most: prices.length ? Math.max(...prices) : null, who, text: `${who ?? ""}: ${total}`, paid: r.paidOn != null, late: r.sentOn == null ? null : String(r.sentOn) < today, visits: all("visits", (v) => v.bill === r.id).length, seen: null };
  });
  for (const r of b.bills!.values()) r.seen = Number(r.visits) > 0 && Number(r.total) > 0;
  for (const c of b.customers!.values()) Object.assign(c, { owed: sum(all("bills", (r) => r.customer === c.id), "total"), bought: sum(all("orders", (o) => o.customer === c.id), "amount") });
}

test("random workspaces: what is closed shows the same whatever is tried, and everything else is as a count without the engine has it", () => {
  let [stood, shuts, opens, held, back] = [0, 0, 0, 0, 0];
  for (let seed = FROM; seed < FROM + COUNT; seed++) {
    const d = dice(seed);
    const link = d.upTo(LINKS.length);
    let lock: Data | null = d.chance(0.9) ? { when: "sentOn != null", with: ["orders.bill", "lines.order"], except: ["paidOn"] } : null;
    const { workspace, db, clock, do: act } = open(shop(link, lock) as unknown as Blueprint);
    const go = (op: string, input: Data, who = owner) => act(who, op, input) as Data;
    const FIELDS = Object.fromEntries(Object.entries(workspace.blueprint.collections).map(([c, { fields }]) => [c, ["id", ...Object.keys(fields)]]));
    const books = (): Books => Object.fromEntries(Object.keys(FIELDS).map((c) => [c, new Map((go("find", { collection: c, limit: 500, fields: FIELDS[c] }).records as Rec[]).map((r) => [r.id, r]))]));
    const today = () => new Date(clock.now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
    const over = (b: Books) => (c: string, r: Rec | undefined): boolean => !!lock && !!r && (c === "bills" ? r.sentOn != null : c === "orders" ? over(b)("bills", b.bills!.get(String(r.bill))) : c === "lines" ? over(b)("orders", b.orders!.get(String(r.order))) : false);
    const some = (b: Books, c: string) => { const all = [...b[c]!.values()]; const shut = d.chance(0.4) ? all.filter((r) => over(b)(c, r)) : []; const ids = (shut.length ? shut : all).map((r) => r.id); return ids.length && d.chance(0.95) ? d.one(ids) : null; };
    const day = () => `2026-12-2${d.upTo(9)}`;
    const make = (b: Books, c: string): Data => ({
      products: () => ({ name: d.one(["tea", "rice", "salt"]), price: d.chance(0.95) ? d.upTo(12) : null, tags: d.chance(0.5) ? ["x"] : [] }), customers: () => ({ name: d.one(["Ann", "Bo", "Cy"]) }),
      bills: () => ({ customer: some(b, "customers"), month: d.one(["2026-11", "2026-12"]), sentOn: d.chance(0.25) ? day() : null, paidOn: d.chance(0.2) ? day() : null, note: d.one(["a", "b"]) }),
      orders: () => ({ customer: some(b, "customers"), month: d.one(["2026-11", "2026-12"]), product: some(b, "products"), qty: d.upTo(9), note: d.one(["a", "b"]), ...(link ? {} : { bill: some(b, "bills") }) }),
      lines: () => ({ order: some(b, "orders"), product: some(b, "products"), qty: d.upTo(5) }), visits: () => ({ bill: some(b, "bills") }),
    } as Record<string, () => Data>)[c]!();
    let now = books();
    for (const c of ["products", "products", "products", "customers", "customers", "bills", "bills", "bills", ...Array<string>(12).fill("orders"), ...Array<string>(6).fill("lines")]) {
      try { go("create", { collection: c, data: { ...make(now, c), ...(c === "bills" ? { sentOn: null } : {}) } }); } catch (e) { if (!(e instanceof ObantoError)) throw e; }
      now = books();
    }
    const txs: string[] = [];
    /** What closed records showed before a change opened them. */
    const opened = new Map<string, Map<string, Rec>>();
    for (let i = 0; i < 50; i++) {
      if (d.chance(0.5)) clock.now = new Date(clock.now.getTime() + (d.chance(0.1) ? 86400_000 : 1000));
      const was = books();
      const c = d.one(["bills", "bills", "bills", "orders", "orders", "orders", "orders", "lines", "lines", "products", "products", "customers", "visits"]);
      const id = some(was, c);
      const part = (c: string) => { const all = make(was, c); return Object.fromEntries(Object.entries(all).filter(() => d.chance(0.35))); };
      const write = (): [string, Data] => id && d.chance(0.8) ? ["update", { collection: c, id, data: part(c) }] : ["create", { collection: c, data: make(was, c) }];
      const bill = some(was, "bills");
      const [op, input] = d.one<() => [string, Data]>([
        write, write, write, write,
        () => (bill ? ["update", { collection: "bills", id: bill, data: { sentOn: was.bills!.get(bill)!.sentOn == null || d.chance(0.2) ? day() : null } }] : write()),
        () => ["create", { collection: c, records: Array.from({ length: 1 + d.upTo(4) }, () => make(was, c)) }],
        () => (id ? ["delete", { collection: c, id }] : write()),
        () => (txs.length ? ["undo", { change: d.one(txs.slice(-12)) }] : write()),
        // What was opened last, though something else may have come since.
        () => { const last = [...opened].filter(([, m]) => m.size).at(-1); return last ? ["undo", { change: last[0] }] : write(); },
        () => (id ? ["restore", { collection: c, id, version: 1 }] : write()),
        () => { const p = some(was, "products"); return p ? ["correct", { id: p, price: d.upTo(12) }] : write(); },
        () => (bill ? ["send", { id: bill, on: d.chance(0.8) ? day() : null, ...(d.chance(0.3) ? { note: "sent" } : {}) }] : write()),
        () => { const o = some(was, "orders"); return o ? ["move", { id: o, to: some(was, "customers"), month: "2026-12" }] : write(); },
        () => ["prepare", { steps: [write(), write()].map(([op, input]) => ({ op, ...input })) }],
        () => { if (d.chance(0.6)) return write(); lock = lock && d.chance(0.5) ? null : { when: d.one(["sentOn != null", "sentOn != null and month != null"]), with: ["orders.bill", "lines.order"], except: d.one([["paidOn"], ["paidOn", "note"]]) }; return ["apply", { blueprint: shop(link, lock) }]; },
      ])();
      const what = `seed ${seed}, ${i} ${op} ${JSON.stringify(input).slice(0, 300)}`;
      const overWas = op === "apply" ? () => false : over(was);
      if (op !== "apply" && op !== "prepare") {
        try { go(op, { ...input, preview: true }); } catch (e) { if (!(e instanceof ObantoError) || e.code === "internal") throw e; }
        assert.deepEqual(books(), was, `${what}: the preview left something`);
      }
      let done = "";
      try {
        const { change: tx } = op === "prepare" ? go("release", { change: go(op, input).change }) : go(op, input);
        if (typeof tx === "string" && op !== "apply") txs.push(done = tx);
      } catch (e) {
        if (!(e instanceof ObantoError) || e.code === "internal") throw e;
        if (/ is closed/.test(e.hint ?? "")) held++;
        if (op === "apply") lock = (workspace.blueprint.collections.bills!.lock as unknown as Data | undefined) ?? null;
      }
      now = books();
      const overNow = over(now);
      const free = (r: Rec | undefined) => r && Object.fromEntries(Object.entries(r).filter(([k]) => !MOVES.includes(k) && !((lock?.except as string[] | undefined) ?? []).includes(k)));
      const model: Books = Object.fromEntries(Object.entries(now).map(([c, m]) => [c, new Map([...m].map(([id, r]) => [id, { ...r }]))]));
      const before = done && op === "undo" ? opened.get(String(input.change)) : undefined;
      const kept = (c: string, r: Rec) => overNow(c, r) && (overWas(c, was[c]!.get(r.id)) || !!before?.has(`${c}/${r.id}`));
      // An opening taken back leaves everything as it was shown before it, whatever was corrected meanwhile.
      for (const [place, r] of before ?? []) { const [c, id] = place.split("/") as [string, string]; if (overNow(c, now[c]!.get(id))) assert.deepEqual(free(now[c]!.get(id)), free(r), `${what}: ${place} is not as it was`), back++; }
      if (done) { const mine = new Map<string, Rec>(); for (const c of ["bills", "orders", "lines"]) for (const r of was[c]!.values()) if (overWas(c, r) && !overNow(c, now[c]!.get(r.id))) mine.set(`${c}/${r.id}`, r); opened.set(done, mine); }
      for (const c of ["bills", "orders", "lines"]) {
        for (const r of now[c]!.values()) {
          if (before?.has(`${c}/${r.id}`)) continue;
          if (kept(c, r)) assert.deepEqual(free(r), free(was[c]!.get(r.id)), `${what}: a closed one of ${c} changed`), stood++;
          else if (overNow(c, r)) shuts++;
        }
        for (const r of was[c]!.values()) {
          if (!overWas(c, r) || overNow(c, now[c]!.get(r.id))) continue;
          opens++;
          // It was opened, with nothing else in that change. Only taking back what closed it takes the rest along.
          if (op === "undo") continue;
          assert.ok(now[c]!.has(r.id), `${what}: a closed one of ${c} is gone`);
          const own = (x: Rec) => Object.fromEntries(Object.entries(workspace.blueprint.collections[c]!.fields).filter(([f, def]) => !["formula", "rollup"].includes(def.type) && !("match" in def) && !["sentOn", "paidOn", "month"].includes(f)).map(([f]) => [f, x[f]]));
          if (!((lock?.except as string[] | undefined) ?? []).includes("note")) assert.deepEqual(own(now[c]!.get(r.id)!), own(r), `${what}: opened and changed at once`);
        }
      }
      if (op !== "apply") {
        // Closing alone takes nothing out of it.
        if (lock && op === "update" && input.collection === "bills" && Object.keys(input.data as Data).join() === "sentOn") for (const o of was.orders!.values()) if (o.bill === input.id && now.bills!.get(String(input.id))!.sentOn != null) assert.equal(now.orders!.get(o.id)!.bill, input.id, `${what}: ${o.id} left when its bill was closed`);
        for (const o of now.orders!.values()) if (overWas("bills", was.bills!.get(String(o.bill))) && overNow("bills", now.bills!.get(String(o.bill)))) assert.equal(was.orders!.get(o.id)?.bill, o.bill, `${what}: ${o.id} came into a closed bill`);
        shown(model, kept, today());
        for (const c of Object.keys(now)) for (const [id, r] of model[c]!) assert.deepEqual(now[c]!.get(id), r, `${what}: ${c} ${id}`);
      }
      // Nothing is kept for what is open, and everything closed says who closed it.
      for (const c of lock ? ["bills", "orders", "lines"] : []) for (const r of db.all(`SELECT id, kept FROM "c_${c}" WHERE deleted_at IS NULL`)) assert.equal(r.kept !== null, overNow(c, now[c]!.get(String(r.id))), `${what}: ${c} ${r.id} is marked wrong`);
      assertTotals(db, workspace.blueprint);
    }
  }
  assert.ok(stood > COUNT * 90 && shuts > COUNT * 6 && opens > COUNT && held > COUNT * 4 && back > COUNT / 3, JSON.stringify({ stood, shuts, opens, held, back }));
});

/** An open bill of Ann's for December with one order, and what else there is. */
const ready = (more: (bp: any) => void = () => {}) => {
  const bp = shop(1) as any;
  Object.assign(bp.collections, { contacts: { fields: { name: { type: "text" }, fee: { type: "number" } } } });
  bp.collections.customers.fields.contact = { type: "ref", to: "contacts" };
  Object.assign(bp.collections.bills.fields, { contact: { type: "formula", expr: "customer.contact.name" }, fee: { type: "formula", expr: "customer.contact.fee" }, big: { type: "formula", expr: "total > 100" } });
  more(bp);
  const s = open(bp);
  const go = (op: string, input: Data, who = owner) => s.do(who, op, input);
  const add = (collection: string, data: Data): string => go("create", { collection, data }).record.id;
  const get = (collection: string, id: string) => go("find", { collection, where: `id == '${id}'`, fields: ["id", ...Object.keys(s.workspace.blueprint.collections[collection]!.fields)] }).records[0];
  const contact = add("contacts", { name: "Kim", fee: 5 });
  const [ann, tea, rice] = [add("customers", { name: "Ann", contact }), add("products", { name: "tea", price: 10 }), add("products", { name: "rice", price: 50 })];
  const order = add("orders", { customer: ann, month: "2026-12", product: tea, qty: 3 });
  const line = add("lines", { order, product: rice, qty: 1 });
  const bill = get("orders", order).bill as string;
  const send = (sentOn: unknown = "2026-12-23") => go("update", { collection: "bills", id: bill, data: { sentOn } });
  return { ...s, bp, go, add, get, contact, ann, tea, rice, order, line, bill, send };
};

test("whoever writes hears what is closed and how it is opened, and whoever changes something beside it what stayed", () => {
  const { go, get, send, bill, order, line, tea, ann, add } = ready((bp) => { bp.roles = { clerk: { can: { products: true, orders: true } }, office: { can: { products: true, bills: "read", orders: "read" } } }; });
  send();
  const refused = refuses("refused", () => go("update", { collection: "orders", id: order, data: { qty: 4 } }), /締めて|closed/);
  assert.match(refused.hint!, new RegExp(`"${bill}" in bills is closed where sentOn != null. Of it, only paidOn can change. To open it, change sentOn`));
  for (const [op, input] of [
    ["update", { collection: "bills", id: bill, data: { sentOn: "2026-12-24" } }], ["update", { collection: "bills", id: bill, data: { sentOn: null, note: "x" } }], ["delete", { collection: "bills", id: bill }],
    ["delete", { collection: "lines", id: line }], ["create", { collection: "lines", data: { order, qty: 1 } }], ["move", { id: order, to: ann, month: "2027-01" }], ["create", { collection: "orders", data: { customer: ann, month: "2026-12" } }],
  ] as [string, Data][]) refuses("refused", () => go(op, input), /closed/);
  go("update", { collection: "bills", id: bill, data: { paidOn: "2026-12-24" } });
  assert.deepEqual([get("bills", bill).paid, get("bills", bill).total], [true, 80]);
  // Who cannot see bills is told no more than that it belongs to something closed.
  assert.match(refuses("refused", () => go("update", { collection: "orders", id: order, data: { qty: 4 } }, as("clerk"))).hint!, /^The record of bills it belongs to is closed/);

  const price = (n: number, who = owner) => go("update", { collection: "products", id: tea, data: { price: n } }, who);
  assert.deepEqual(price(11).stayed, [{ collection: "bills", records: 1, ids: [bill] }, { collection: "orders", records: 1, ids: [order] }]);
  assert.deepEqual(price(12, as("clerk", "c")).stayed.map((s: Data) => s.collection), ["orders"]);
  assert.equal(price(12).stayed, undefined);
  assert.deepEqual([get("bills", bill).total, get("bills", bill).most, get("orders", order).price], [80, 10, 10]);
  assert.equal(go("find", { collection: "orders", where: "price == 10" }).records.length, 1);
  assert.equal(go("summarize", { collection: "orders", measures: { n: "sum(amount)" } }).rows[0].n, 80);
  // Opened again, it follows again. Closed again, it stays as it is by then.
  send(null);
  assert.deepEqual([get("bills", bill).total, get("bills", bill).most], [86, 12]);
  send();
  price(1);
  assert.equal(get("bills", bill).total, 86);
  assert.ok(add("orders", { customer: ann, month: "2027-01", product: tea, qty: 1 }));
});

test("an action cannot open, change and close in one go, and what one change makes and closes is complete", () => {
  const { go, get, send, bill, order, tea, ann, add } = ready((bp) => {
    bp.actions.fix = { on: "bills", steps: [{ set: { sentOn: null } }, { update: "orders", where: "bill == target.id", set: { qty: 9 } }, { set: { sentOn: "=today()" } }] };
    bp.actions.again = { on: "bills", steps: [{ set: { sentOn: null } }, { set: { sentOn: "=today()" } }] };
    bp.actions.sell = { input: { customer: { type: "ref", to: "customers" }, product: { type: "ref", to: "products" } }, steps: [{ create: "bills", as: "b", set: { customer: "=input.customer", month: "2027-05", sentOn: "=today()" } }, { create: "orders", as: "o", set: { customer: "=input.customer", month: "2027-05", product: "=input.product", qty: 2 } }, { update: "orders", where: "id == o.id", set: { qty: 3 } }], answer: { bill: "=b.id" } };
  });
  send("2026-12-22");
  refuses("refused", () => go("fix", { id: bill }), /closed/);
  refuses("refused", () => go("again", { id: bill }), /closed/);
  assert.deepEqual([get("bills", bill).sentOn, get("orders", order).qty], ["2026-12-22", 3]);
  const sold = go("sell", { customer: ann, product: tea });
  const cash = go("find", { collection: "bills", where: "month == '2027-05'" }).records[0];
  assert.equal(cash.total, 30);
  refuses("refused", () => add("orders", { customer: ann, month: "2027-05", product: tea, qty: 1 }), /closed/);
  // Closed from its first moment on, it was never open, so taking back its making would delete what is closed.
  refuses("conflict", () => go("undo", { change: sold.change }), /closed/);
  go("update", { collection: "bills", id: cash.id, data: { sentOn: null } });
  for (const [collection, id] of [["orders", go("find", { collection: "orders", where: "month == '2027-05'" }).records[0].id], ["bills", cash.id]]) go("delete", { collection, id });
  assert.equal(go("find", { collection: "bills", where: "month == '2027-05'" }).records.length, 0);
});

test("a bill found by a match that asks for an open one keeps its orders when it closes, and what comes later goes into the next", () => {
  const { go, get, send, bill, order, ann, tea, add, workspace } = ready((bp) => {
    bp.collections.orders.fields.bill = { type: "ref", to: "bills", ...LINKS[2] };
    bp.actions.next = { on: "bills", steps: [{ set: { sentOn: "=today()" } }, { create: "bills", set: { customer: "=target.customer", month: "=target.month" } }] };
  });
  assert.equal(bill, null);
  const [first] = [add("bills", { customer: ann, month: "2026-12" })];
  assert.equal(get("orders", order).bill, first);
  go("next", { id: first });
  assert.deepEqual([get("orders", order).bill, get("bills", first).total, get("bills", first).count], [first, 80, 1]);
  const later = add("orders", { customer: ann, month: "2026-12", product: tea, qty: 1 });
  const second = get("orders", later).bill;
  assert.ok(second && second !== first);
  // A blueprint that brings both at once leaves the orders of old bills where they are.
  const bp = structuredClone(workspace.blueprint) as any;
  const { lock } = bp.collections.bills;
  delete bp.collections.bills.lock;
  bp.collections.orders.fields.bill = { type: "ref", to: "bills" };
  go("apply", { blueprint: bp });
  bp.collections.bills.lock = lock;
  bp.collections.orders.fields.bill = { type: "ref", to: "bills", ...LINKS[2] };
  go("apply", { blueprint: bp });
  assert.deepEqual([get("orders", order).bill, get("orders", later).bill], [first, second]);
  assert.ok(send);
});

test("undo and restore do not get into what is closed, but the closing itself can be taken back", () => {
  const { go, get, send, bill, order, add, ann, tea } = ready();
  const grown = go("update", { collection: "orders", id: order, data: { qty: 5 } });
  const other = add("orders", { customer: ann, month: "2026-12", product: tea, qty: 1 });
  const gone = go("delete", { collection: "orders", id: other });
  const sent = send();
  refuses("conflict", () => go("undo", { change: grown.change }), /closed/);
  refuses("conflict", () => go("undo", { change: gone.change }), /closed/);
  refuses("refused", () => go("restore", { collection: "orders", id: order, version: 1 }), /closed/);
  const back = go("undo", { change: sent.change });
  assert.equal(get("bills", bill).sentOn, null);
  go("undo", { change: back.change });
  refuses("conflict", () => go("undo", { change: grown.change }), /closed/);
  go("undo", { change: go("changes", { state: "done" }).changes[0].change });
  go("undo", { change: grown.change });
  assert.equal(get("bills", bill).total, 80);
});

test("undo does not delete what was closed as it was made, nor what was made with it, but an import goes as a whole", () => {
  const t = open({
    name: "x",
    collections: {
      bills: { lock: { when: "on != null", with: ["lines.bill"], message: "Sent" }, fields: { n: { type: "number" }, on: { type: "date" } } },
      lines: { fields: { bill: { type: "ref", to: "bills" }, what: { type: "text" } } },
      calls: { fields: { bill: { type: "ref", to: "bills" }, done: { type: "boolean" } } },
    },
    actions: {
      issue: { on: "calls", steps: [{ create: "bills", as: "bill", set: { n: 1, on: "=today()" } }, { create: "lines", set: { bill: "=bill.id", what: "call" } }, { set: { bill: "=bill.id", done: true } }] },
      send: { on: "bills", steps: [{ create: "lines", set: { bill: "=target.id", what: "stamp" } }, { set: { on: "=today()" } }] },
    },
  });
  const go = (op: string, input: Data) => t.do(owner, op, input);
  const make = (collection: string, data: Data) => go("create", { collection, data });
  const count = (collection: string) => go("find", { collection }).records.length;

  const born = make("bills", { n: 5, on: "2026-12-01" });
  for (const preview of [true, false]) refuses("conflict", () => go("undo", { change: born.change, preview }), /closed/);
  const issued = go("issue", { id: make("calls", {}).record.id });
  refuses("conflict", () => go("undo", { change: issued.change }), /2 of 3 records have changed since in what this wrote, or are closed/);
  assert.deepEqual([count("bills"), count("lines")], [2, 1]);
  assert.equal(go("undo", { change: issued.change, leaveChanged: true }).left, 2);

  // Opened first, it goes. What was open before it was closed goes back to that, with what came in the same change.
  go("update", { collection: "bills", id: born.record.id, data: { on: null } });
  go("delete", { collection: "bills", id: born.record.id });
  const draft = make("bills", { n: 7 }).record.id;
  go("undo", { change: go("send", { id: draft }).change });
  assert.equal(go("get", { collection: "bills", id: draft }).record.on, null);
  assert.equal(count("lines"), 1);
});

test("an opening that is taken back shows again what was sent, and not what is corrected by now", () => {
  const { go, get, add, send, bill, order, line, tea, rice, ann, workspace } = ready((bp) => {
    bp.collections.orders.fields.rate = { type: "ref", to: "products", match: "name == this.tag", sort: "-price" };
    bp.collections.orders.fields.tag = { type: "text", default: "tea" };
  });
  send();
  const sent = [get("bills", bill), get("orders", order), get("lines", line)];
  const shows = () => [get("bills", bill), get("orders", order), get("lines", line)];
  go("update", { collection: "products", id: tea, data: { price: 99, name: "green" } });
  const other = add("products", { name: "tea", price: 100 });
  const open = send(null);
  assert.deepEqual([get("bills", bill).total, get("orders", order).rate], [347, other]);
  const again = go("undo", { change: open.change });
  assert.deepEqual(shows(), sent);
  // And that taken back opens it, and once more. A name of a field may change in between.
  const third = go("undo", { change: again.change });
  assert.equal(get("bills", bill).total, 347);
  const bp = structuredClone(workspace.blueprint) as any;
  bp.collections.lines.fields.worth = bp.collections.lines.fields.cost;
  delete bp.collections.lines.fields.cost;
  bp.collections.orders.fields.extra.field = "worth";
  go("apply", { blueprint: bp, rename: { "lines.cost": "worth" } });
  go("update", { collection: "products", id: rice, data: { price: 1 } });
  go("undo", { change: third.change });
  assert.deepEqual([shows()[0], shows()[1], get("lines", line).worth], [sent[0], sent[1], sent[2].cost]);
  // Something in it that changed or came since would not fit what was sent.
  const late = send(null);
  const change = go("update", { collection: "orders", id: order, data: { qty: 4 } });
  refuses("conflict", () => go("undo", { change: late.change }), /changed since/);
  go("undo", { change: change.change });
  const more = add("orders", { customer: ann, month: "2026-12", product: tea, qty: 1 });
  refuses("conflict", () => go("undo", { change: late.change }), /came later/);
  go("delete", { collection: "orders", id: more });
  go("undo", { change: late.change });
  assert.deepEqual(shows()[0], sent[0]);
});

test("what an opening noted forgets with a purge, also when the formula says something else by now", () => {
  const { go, get, send, bill, ann, contact, add, db } = ready();
  send();
  const sent = get("bills", bill);
  go("update", { collection: "customers", id: ann, data: { contact: add("contacts", { name: "Lee", fee: 7 }) } });
  const open = send(null);
  go("undo", { change: open.change });
  assert.equal(get("bills", bill).contact, "Kim");
  go("apply", { patch: { collections: { bills: { fields: { contact: { expr: "customer.name" } } } } } });
  go("delete", { collection: "contacts", id: contact });
  go("purge", { collection: "contacts", id: contact, reason: "asked for it" });
  for (const table of ["c_bills", "opened"]) assert.ok(!db.all(`SELECT * FROM ${table}`).some((r) => JSON.stringify(r).includes("Kim")), table);
  assert.deepEqual([get("bills", bill).total, get("bills", bill).fee], [sent.total, sent.fee]);
});

test("what is purged goes out of what closed records keep, but no number moves", () => {
  const { go, get, send, bill, ann, contact, add, db } = ready();
  send();
  go("update", { collection: "contacts", id: contact, data: { fee: 9, name: "Kim B" } });
  assert.deepEqual([get("bills", bill).contact, get("bills", bill).fee], ["Kim", 5]);
  // The customer gets another one, and the first is to be forgotten.
  go("update", { collection: "customers", id: ann, data: { contact: add("contacts", { name: "Lee", fee: 7 }), name: "Ann M" } });
  const before = get("bills", bill);
  go("delete", { collection: "contacts", id: contact });
  go("purge", { collection: "contacts", id: contact, reason: "asked for it" });
  assert.deepEqual(get("bills", bill), { ...before, contact: "Lee" });
  assert.deepEqual([before.fee, before.who, before.total], [5, "Ann", 80]);
  assert.ok(!db.all('SELECT kept FROM c_bills').some((r) => String(r.kept).includes("Kim")));
});

test("a new blueprint closes what is settled already, opens what is not any more, and moves nothing that was closed", () => {
  const { go, get, bill, order, send, bp, tea, workspace } = ready((bp) => { delete bp.collections.bills.lock; });
  send();
  const lock = { when: "sentOn != null", with: ["orders.bill", "lines.order"], except: ["paidOn"] };
  const change = (collections: Data) => ({ patch: { collections } });
  assert.deepEqual(go("plan", change({ bills: { lock } })).closed, [{ collection: "bills", closed: 1 }, { collection: "orders", closed: 1 }, { collection: "lines", closed: 1 }]);
  go("apply", change({ bills: { lock } }));
  go("update", { collection: "products", id: tea, data: { price: 20 } });
  assert.equal(get("bills", bill).total, 80);
  // Another formula is for what is still open, and says so. A new field is worked out as it is now.
  const plan = go("plan", change({ orders: { fields: { amount: { type: "formula", expr: "price * qty" }, twice: { type: "formula", expr: "price * 2" } } } }));
  assert.match(JSON.stringify(plan), /1 closed records of orders go on showing amount as it was/);
  go("apply", change({ orders: { fields: { amount: { type: "formula", expr: "price * qty" }, twice: { type: "formula", expr: "price * 2" } } } }));
  assert.deepEqual([get("orders", order).amount, get("orders", order).twice, get("bills", bill).total], [80, 20, 80]);
  // A field gets another name, and keeps its value.
  const now = structuredClone(workspace.blueprint) as any;
  now.collections.orders.fields.cost = now.collections.orders.fields.price;
  delete now.collections.orders.fields.price;
  Object.assign(now.collections.orders.fields, { dear: { type: "formula", expr: "cost > 5" }, amount: { type: "formula", expr: "cost * qty" }, twice: { type: "formula", expr: "cost * 2" } });
  now.collections.bills.fields.most.field = "cost";
  go("apply", { blueprint: now, rename: { "orders.price": "cost" } });
  assert.equal(get("orders", order).cost, 10);
  assert.deepEqual(go("apply", change({ bills: { lock: null } })).closed, [{ collection: "bills", opened: 1 }, { collection: "orders", opened: 1 }, { collection: "lines", opened: 1 }]);
  assert.deepEqual([get("bills", bill).total, get("orders", order).cost], [60, 20]);
  assert.ok(bp);
});

test("taking a lock off what is closed asks a person, and changing one that holds nothing asks nobody", () => {
  const { go, get, send, bill, tea } = ready();
  const change = (lock: Data | null, more: Data = {}) => go("apply", { patch: { collections: { bills: { lock, ...more } } } }, banto);
  assert.equal(change({ except: ["paidOn", "note"] }).state, undefined);
  send();
  go("update", { collection: "products", id: tea, data: { price: 99 } });
  assert.match(JSON.stringify(change(null)), /opens 1 closed records of bills/);
  assert.match(JSON.stringify(change({ when: "sentOn != null and paidOn != null" })), /opens 1 closed/);
  assert.match(JSON.stringify(change({ with: ["orders.bill"] })), /opens 1 closed records of lines/);
  assert.match(JSON.stringify(change({}, { fields: { text: { expr: "who & today()" } } })), /lets text move in 1 closed/);
  assert.equal(get("bills", bill).total, 80);
  assert.equal(change({ except: ["paidOn"] }).state, undefined);
});

test("whoever may not read what stayed does not hear which records hang on it", () => {
  const { go, send, tea } = ready((bp) => { bp.roles = { staff: { can: { products: true, orders: { read: { fields: ["qty", "note"] } }, bills: { read: { fields: ["month", "text"] } } } } }; });
  send();
  assert.deepEqual(go("update", { collection: "products", id: tea, data: { price: 11 } }, as("staff")).stayed.map((s: Data) => s.collection), ["bills"]);
  assert.equal(go("update", { collection: "products", id: tea, data: { name: "green" } }, as("staff")).stayed, undefined);
});

test("mistakes in a lock are told when the blueprint is checked", () => {
  const { go } = ready();
  const bad = (lock: Data, message: RegExp, collection = "bills") => {
    const e = refuses("invalid", () => go("plan", { patch: { collections: { [collection]: { lock } } } }));
    assert.match(JSON.stringify(e.details), message);
  };
  bad({ when: "sentOn < today()" }, /lock\.when.*clock/);
  bad({ when: "total > 5" }, /only use fields that are written.*total/);
  bad({ when: "customer.name != null" }, /only use fields that are written.*customers\.name/);
  bad({ when: "true" }, /has to use a field/);
  bad({ when: "sent" }, /no field sent/);
  bad({ when: "sentOn != null", with: ["orders.customer"] }, /with\[0\].*ref to/);
  bad({ when: "sentOn != null", with: ["lines.order"] }, /with\[0\].*ref to/);
  bad({ when: "sentOn != null", with: ["orders.nope"] }, /with\[0\].*ref to/);
  bad({ when: "sentOn != null", except: ["total"] }, /except\[0\].*nobody/);
  bad({ when: "sentOn != null", except: ["nope"] }, /except\[0\].*no field/);
  bad({ when: "sentOn != null", whit: [] }, /no such setting/);
});

test("a moved workspace keeps what is closed as it was", () => {
  const { go, get, send, bill, order, tea, workspace } = ready();
  send();
  go("update", { collection: "products", id: tea, data: { price: 99 } });
  const other = new Workspace(openDb(":memory:"));
  const run = (op: string, input: Data) => call(other, owner, op, input) as any;
  run("load", { tables: Object.fromEntries((go("dump", {}).tables as string[]).map((table) => [table, go("dump", { table }).rows])) });
  assert.deepEqual(run("get", { collection: "bills", id: bill }).record.total, get("bills", bill).total);
  refuses("refused", () => run("update", { collection: "orders", id: order, data: { qty: 4 } }), /closed/);
  assertTotals(other.db, workspace.blueprint);
});

test("an import of thousands is one change: it brings in what is closed with what belongs to it, and is taken back whole", async () => {
  const s = ready((bp) => { bp.collections.orders.fields.bill = { type: "ref", to: "bills" }; bp.collections.bills.fields.code = { type: "text", unique: true }; });
  const kept = new Map<string, Uint8Array>();
  s.workspace.shelf.places = [{ name: "own", get: async (id: string) => kept.get(id) ?? null } as unknown as Blobs];
  const go = (op: string, input: Data) => callAndWait(s.workspace, owner, op, input) as Promise<any>;
  const bring = (id: string, content: string, collection: string, more: Data = {}) => {
    kept.set(id, new TextEncoder().encode(content));
    s.workspace.shelf.add(owner, { id, name: `${id}.csv`, type: "text/csv", size: content.length }, "own");
    return go("import_csv", { file: id, collection, ...more });
  };
  const month = "2027-08";
  const bills = await bring("file_1", `code,month,sentOn\n${Array.from({ length: 1200 }, (_, i) => `b${i},${month},${i % 2 ? "2026-12-01" : ""}`).join("\n")}\n`, "bills");
  assert.equal(bills.created, 1200);
  // Again, with another month for all of them. Those that were sent are closed since, so none of it is done.
  const again = await bring("file_2", `code,month\n${Array.from({ length: 1200 }, (_, i) => `b${i},2027-09`).join("\n")}\n`, "bills", { key: "code" }).catch((e: ObantoError) => e);
  assert.match(JSON.stringify(again), /closed/);
  assert.equal(s.go("summarize", { collection: "bills", where: "month == '2027-09'" }).rows[0]?.count ?? 0, 0);
  // What is closed is there to look at, and goes with the import that brought it.
  assert.equal(s.db.all("SELECT count(*) n FROM c_bills WHERE kept IS NOT NULL")[0]!.n, 600);
  const open = s.go("find", { collection: "bills", where: "month == '2027-08' and sentOn == null", limit: 1 }).records[0];
  s.add("orders", { bill: open.id, qty: 1 });
  const back = await go("undo", { change: bills.change });
  // Its order came later, so that one stays. The closed ones went as they came.
  assert.deepEqual([back.returned, back.left], [1199, 1]);
  assert.deepEqual(s.go("find", { collection: "bills", where: "month == '2027-08'" }).records.map((r: Data) => r.id), [open.id]);
});

test("closing a bill of 300, a late price and a write beside it ask no more questions than with three", () => {
  const [few, many] = [3, 300].map((n) => {
    const s = ready();
    const { go, ann, tea, bill, send } = s;
    go("create", { collection: "orders", records: Array.from({ length: n }, () => ({ customer: ann, month: "2026-12", product: tea, qty: 1 })) });
    const all = s.db.all;
    let asked = 0;
    s.db.all = (sql, ...p) => { if (!/^EXPLAIN/.test(sql)) asked++; return all(sql, ...p); };
    const counts = [() => send(), () => go("update", { collection: "products", id: tea, data: { price: 11 } }), () => refuses("refused", () => go("update", { collection: "bills", id: bill, data: { note: "x" } })), () => send(null)].map((f) => { asked = 0; f(); return asked; });
    s.db.all = all;
    return counts;
  });
  assert.ok(many!.every((n, i) => n <= few![i]! + 2), JSON.stringify([few, many]));
});

test("to close, to open, to refuse and to notice what stayed, no table is read from end to end", () => {
  const s = ready();
  const { go, bill, order, line, tea, ann, contact, send, db } = s;
  const all = db.all;
  const slow: string[] = [];
  db.all = (sql, ...p) => {
    if (/^\s*(SELECT|UPDATE)/.test(sql)) for (const { detail } of all(`EXPLAIN QUERY PLAN ${sql}`)) if (/^SCAN (r|p|t\d+|c_\w+)\b(?! .*VIRTUAL)/.test(String(detail))) slow.push(`${detail}: ${sql}`);
    return all(sql, ...p);
  };
  send();
  go("update", { collection: "products", id: tea, data: { price: 11, name: "green" } });
  go("update", { collection: "contacts", id: contact, data: { name: "Kim B" } });
  for (const [collection, id] of [["orders", order], ["lines", line], ["bills", bill]] as const) refuses("refused", () => go("delete", { collection, id }));
  refuses("refused", () => go("create", { collection: "orders", data: { customer: ann, month: "2026-12" } }), /closed/);
  send(null);
  db.all = all;
  assert.deepEqual(slow, []);
});
