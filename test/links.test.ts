import assert from "node:assert/strict";
import { test } from "node:test";
import { ObantoError } from "../src/errors.ts";
import { openDb } from "../src/node.ts";
import { call } from "../src/ops.ts";
import type { Blueprint, Data } from "../src/types.ts";
import { dice } from "./dice.ts";
import { Workspace } from "../src/workspace.ts";
import { assertTotals, banto, open, owner, refuses } from "./helpers.ts";

/** Made-up workspaces whose links are worked out a second time here, without the engine. LINKS=300 runs more of them, and a failure names the seed. */
const COUNT = Number(process.env.LINKS ?? 24);
const FROM = Number(process.env.FROM ?? 1);

type Rec = Data & { id: string };
type Books = Record<string, Map<string, Rec>>;
interface Match { match: string; sort?: string; fits: (books: Books, trip: Rec, rate: Rec) => boolean }

const region = (b: Books, id: unknown) => b.regions!.get(String(id))?.name ?? null;
const total = (b: Books, trip: Rec) => [...b.lines!.values()].filter((l) => l.trip === trip.id).reduce((n, l) => n + Number(l.qty ?? 0), 0);
const upTo = (a: unknown, b: unknown) => a != null && b != null && String(a) <= String(b);
const same = (a: unknown, b: unknown) => a != null && a === b;
const MATCHES: Match[] = [
  { match: "room == this.room and since <= this.day", sort: "-since", fits: (_, t, r) => same(r.room, t.room) && upTo(r.since, t.day) },
  // What it hangs on is in another record, and so is where to begin.
  { match: "region == this.customer.region and since <= this.day", sort: "-since", fits: (b, t, r) => same(r.region, b.customers!.get(String(t.customer))?.region) && upTo(r.since, t.day) },
  { match: "region.name == this.customer.regionName and room == this.room", sort: "price", fits: (b, t, r) => same(r.room, t.room) && region(b, r.region) === region(b, b.customers!.get(String(t.customer))?.region) },
  // A total of other records.
  { match: "this.room == room and low <= this.total", sort: "-low", fits: (b, t, r) => same(r.room, t.room) && r.low != null && Number(r.low) <= total(b, t) },
  { match: "kind == 'x' and since <= this.day", sort: "-since", fits: (_, t, r) => r.kind === "x" && upTo(r.since, t.day) },
  { match: "room == this.room and (kind == 'x' or price > this.n)", fits: (_, t, r) => same(r.room, t.room) && (r.kind === "x" || (r.price != null && t.n != null && Number(r.price) > Number(t.n))) },
  // Nothing of the trip decides here, so nothing but its coming says that it needs one.
  { match: "kind == 'x'", sort: "-since", fits: (_, _t, r) => r.kind === "x" },
  { match: "since == date(this.at)", sort: "price,-low", fits: (_, t, r) => t.at != null && r.since === String(t.at).slice(0, 10) },
];

function company({ match, sort }: Match, more: { usual?: string; sheets: boolean }): Data {
  return {
    name: "Trips", timezone: "UTC",
    collections: {
      regions: { fields: { name: { type: "text" } } },
      customers: { fields: { region: { type: "ref", to: "regions" }, regionName: { type: "formula", expr: "region.name" } } },
      rooms: { fields: { name: { type: "text" } } },
      rates: { ...(more.usual ? { sort: more.usual } : {}), fields: { room: { type: "ref", to: "rooms" }, region: { type: "ref", to: "regions" }, since: { type: "date" }, kind: { type: "select", options: ["x", "y"] }, low: { type: "number" }, price: { type: "number" } } },
      specials: { fields: { rate: { type: "ref", to: "rates" }, note: { type: "text" } } },
      lines: { fields: { trip: { type: "ref", to: "trips" }, qty: { type: "number" } } },
      trips: { fields: {
        customer: { type: "ref", to: "customers" }, room: { type: "ref", to: "rooms" }, day: { type: "date" }, at: { type: "datetime" }, n: { type: "number" },
        month: { type: "formula", expr: "month(day)" }, total: { type: "rollup", from: "lines", via: "trip", op: "sum", field: "qty" },
        rate: { type: "ref", to: "rates", match, ...(sort ? { sort } : {}) },
        special: { type: "ref", to: "specials", match: "rate == this.rate" },
        price: { type: "formula", expr: "rate.price" },
        ...(more.sheets ? { sheet: { type: "ref", to: "sheets", match: "customer == this.customer and month == this.month", make: true } } : {}),
      } },
      ...(more.sheets ? {
        sheets: { fields: { customer: { type: "ref", to: "customers" }, month: { type: "text" }, year: { type: "ref", to: "years", match: "year == year(this.month & '-01') and customer == this.customer", make: true }, trips: { type: "rollup", from: "trips", via: "sheet", op: "count" }, sum: { type: "rollup", from: "trips", via: "sheet", op: "sum", field: "price" } } },
        years: { fields: { customer: { type: "ref", to: "customers" }, year: { type: "text" }, trips: { type: "rollup", from: "sheets", via: "year", op: "sum", field: "trips" } } },
      } : {}),
    },
  };
}

test("random workspaces: every link is where a count without the engine puts it, whatever was written, taken back or set up anew", () => {
  let moved = 0;
  for (let seed = FROM; seed < FROM + COUNT; seed++) {
    const d = dice(seed);
    let rule = d.one(MATCHES);
    let more = { ...(d.chance(0.4) ? { usual: d.one(["price", "-since,kind"]) } : {}), sheets: d.chance(0.6) };
    const blueprint = () => company(rule, more) as unknown as Blueprint;
    const { workspace, db, clock, do: act } = open(blueprint());
    const go = (op: string, input: Data) => act(owner, op, input) as Data;
    let again = false;
    const books = (): Books => Object.fromEntries(Object.keys(workspace.blueprint.collections).map((c) => [c, new Map(db.all(`SELECT id, created_at, data FROM "c_${c}" WHERE deleted_at IS NULL`).map((r) => [String(r.id), { ...(JSON.parse(String(r.data)) as Data), id: String(r.id), createdAt: String(r.created_at) } as Rec]))]));
    const value = { null: -1, string: 1, number: 0 } as Record<string, number>;
    const compare = (a: unknown, b: unknown) => (a ?? null) === (b ?? null) ? 0 : a == null ? value.null! : b == null ? 1 : a < b ? -1 : 1;
    const first = (list: Rec[], sort: string) => list.sort((a, b) => {
      for (const key of [...sort.split(","), "createdAt", "id"].filter(Boolean)) {
        const name = key.replace("-", "");
        const by = compare(a[name], b[name]) * (key[0] === "-" ? -1 : 1);
        if (by) return by;
      }
      return 0;
    })[0]?.id ?? null;
    const check = (what: string) => {
      const b = books();
      for (const trip of b.trips!.values()) {
        const rate = first([...b.rates!.values()].filter((r) => rule.fits(b, trip, r)), [rule.sort, more.usual].filter(Boolean).join());
        assert.equal(trip.rate ?? null, rate, `seed ${seed}, ${what}: rate of ${trip.id}`);
        assert.equal(trip.special ?? null, first([...b.specials!.values()].filter((s) => same(s.rate, rate)), ""), `seed ${seed}, ${what}: special of ${trip.id}`);
        if (more.sheets) {
          const sheet = first([...b.sheets!.values()].filter((s) => same(s.customer, trip.customer) && same(s.month, trip.day == null ? null : String(trip.day).slice(0, 7))), "");
          assert.equal(trip.sheet ?? null, sheet, `seed ${seed}, ${what}: sheet of ${trip.id}`);
          assert.ok(sheet || trip.customer == null || trip.day == null, `seed ${seed}, ${what}: no sheet for ${trip.id}`);
        }
      }
      for (const sheet of more.sheets ? b.sheets!.values() : []) assert.equal(sheet.year ?? null, first([...b.years!.values()].filter((y) => same(y.customer, sheet.customer) && same(y.year, sheet.month == null ? null : String(sheet.month).slice(0, 4))), ""), `seed ${seed}, ${what}: year of ${sheet.id}`);
      if (more.sheets && !again) {
        // Found or made, never twice. Only undoing an undo can bring one back beside the one made since.
        const keys = [...b.sheets!.values()].map((s) => `${s.customer} ${s.month}`);
        assert.equal(new Set(keys).size, keys.length, `seed ${seed}, ${what}: a sheet twice`);
      }
      assertTotals(db, workspace.blueprint);
    };
    const day = () => `2027-0${1 + d.upTo(3)}-0${1 + d.upTo(9)}`;
    const some = (c: string) => { const ids = [...books()[c]!.keys()]; return ids.length && d.chance(0.92) ? d.one(ids) : null; };
    const make: Record<string, () => Data> = {
      regions: () => ({ name: d.one(["n", "s", "e"]) }), customers: () => ({ region: some("regions") }), rooms: () => ({ name: "r" }),
      rates: () => ({ room: some("rooms"), region: some("regions"), since: d.chance(0.95) ? day() : null, kind: d.one(["x", "y"]), low: d.upTo(8), price: d.upTo(9) }),
      specials: () => ({ rate: some("rates") }), lines: () => ({ trip: some("trips"), qty: d.upTo(5) }),
      trips: () => ({ customer: some("customers"), room: some("rooms"), day: d.chance(0.95) ? day() : null, at: d.chance(0.9) ? `${day()}T1${d.upTo(9)}:00:00Z` : null, n: d.upTo(9) }),
      sheets: () => ({ customer: some("customers"), month: day().slice(0, 7) }), years: () => ({ customer: some("customers"), year: d.one(["2026", "2027"]) }),
    };
    const kinds = () => ["trips", "trips", "trips", "trips", "trips", "rates", "rates", "lines", "customers", "specials", "regions", "rooms", ...(more.sheets ? ["sheets", "years"] : [])];
    for (const c of ["regions", "regions", "rooms", "rooms", "customers", "customers", "rates"]) go("create", { collection: c, data: make[c]!() });
    const txs: string[] = [];
    const undos = new Set<unknown>();
    for (let i = 0; i < 45; i++) {
      if (d.chance(0.6)) clock.now = new Date(clock.now.getTime() + 1000);
      const c = d.one(kinds());
      const id = some(c);
      const part = () => { const all = make[c]!(); const keys = Object.keys(all).filter(() => d.chance(0.5)); return Object.fromEntries(keys.map((k) => [k, all[k]])); };
      const [op, input] = d.one<() => [string, Data]>([
        () => ["create", { collection: c, data: make[c]!() }],
        () => ["create", { collection: c, records: Array.from({ length: 1 + d.upTo(6) }, () => make[c]!()) }],
        () => (id ? ["update", { collection: c, id, data: part() }] : ["create", { collection: c, data: make[c]!() }]),
        () => (id ? ["update", { collection: c, id, data: part() }] : ["create", { collection: c, data: make[c]!() }]),
        () => (id ? ["delete", { collection: c, id }] : ["create", { collection: c, data: make[c]!() }]),
        () => (txs.length ? ["undo", { change: d.one(txs) }] : ["create", { collection: "trips", data: make.trips!() }]),
        () => { if (d.chance(0.6)) return ["create", { collection: c, data: make[c]!() }]; rule = d.one(MATCHES); more = { ...more, sheets: more.sheets || d.chance(0.5) }; return ["apply", { blueprint: blueprint() }]; },
      ])();
      const before = JSON.stringify([...Object.entries(books())].map(([n, m]) => [n, [...m.values()]]));
      const was = db.all("SELECT count(*) n FROM journal WHERE collection = 'trips'")[0]!.n;
      try {
        if (op !== "apply") go(op, { ...input, preview: true });
        assert.equal(JSON.stringify([...Object.entries(books())].map(([n, m]) => [n, [...m.values()]])), before);
        const { change: tx } = go(op, input);
        if (typeof tx === "string" && op !== "apply") txs.push(tx);
        // Somebody who writes them can bring in what is there already.
        if (input.collection === "sheets") again = true;
        if (op === "undo") again ||= undos.has(input.change), undos.add(tx);
      } catch (e) {
        if (!(e instanceof ObantoError) || e.code === "internal") throw e;
      }
      moved += Number(db.all("SELECT count(*) n FROM journal WHERE collection = 'trips'")[0]!.n) - Number(was);
      check(`${i} ${op} ${JSON.stringify(input).slice(0, 300)}`);
    }
  }
  assert.ok(moved > COUNT * 20);
});

const rent = (more: Data = {}): Data => ({
  name: "Rent", timezone: "Asia/Tokyo",
  collections: {
    customers: { fields: { name: { type: "text" }, discount: { type: "number" } } },
    rooms: { fields: { name: { type: "text" } } },
    rates: { fields: { room: { type: "ref", to: "rooms" }, since: { type: "date" }, price: { type: "number" }, secret: { type: "text" } } },
    bills: { fields: { customer: { type: "ref", to: "customers", required: true, locked: true }, month: { type: "text", locked: true }, number: { type: "text", default: "=customer.name & '/' & month" }, total: { type: "rollup", from: "stays", via: "bill", op: "sum", field: "fixed" } } },
    stays: { fields: {
      room: { type: "ref", to: "rooms" }, customer: { type: "ref", to: "customers" }, day: { type: "date" }, note: { type: "text" },
      rate: { type: "ref", to: "rates", match: "room == this.room and since <= this.day", sort: "-since" },
      price: { type: "formula", expr: "rate.price" }, fixed: { type: "number", default: "=rate.price" },
      bill: { type: "ref", to: "bills", match: "customer == this.customer and month == month(this.day)", make: true },
      number: { type: "text", default: "=bill.number" },
    }, rules: [{ check: "customer == null or rate != null", message: "No price for that day" }] },
    ...(more.collections as Data | undefined),
  },
  ...Object.fromEntries(Object.entries(more).filter(([k]) => k !== "collections")),
});
const inn = (more: Data = {}) => {
  const bp = rent(more) as any;
  const s = open(bp);
  const go = (op: string, input: Data, who = owner) => s.do(who, op, input);
  const add = (collection: string, data: Data, who = owner): string => go("create", { collection, data }, who).record.id;
  const get = (collection: string, id: string) => go("get", { collection, id }).record ?? go("get", { collection, id });
  const [a, b] = [add("rooms", { name: "A" }), add("rooms", { name: "B" })];
  const ann = add("customers", { name: "Ann" });
  const first = add("rates", { room: a, since: "2027-01-01", price: 100, secret: "s1" });
  return { ...s, bp, go, add, get, a, b, ann, first };
};

test("a new record has its links at once, also for its defaults, and what is missing is made once", () => {
  const { go, get, db, a, ann, first } = inn();
  const { record } = go("create", { collection: "stays", data: { room: a, customer: ann, day: "2027-03-05" } });
  assert.deepEqual([record.rate, record.price, record.fixed, record.number], [first, 100, 100, "Ann/2027-03"]);
  assert.deepEqual([record.version, get("bills", record.bill).total], [1, 100]);
  // Nobody has to know of the bill, so its fields may be locked. Many at once share it.
  const people = go("create", { collection: "customers", records: Array.from({ length: 5 }, (_, i) => ({ name: `c${i}` })) }).ids as string[];
  go("create", { collection: "stays", records: Array.from({ length: 200 }, (_, i) => ({ room: a, customer: people[i % 5], day: `2027-0${1 + (i % 3)}-1${i % 10}` })) });
  assert.equal(db.all("SELECT count(*) n FROM c_bills")[0]!.n, 1 + 15);
  // Where a part is empty there is nothing to make.
  assert.equal(go("create", { collection: "stays", data: { room: a, day: "2027-03-05" } }).record.bill, null);
});

test("a rule holds for a record whose link moved, and nobody writes a link", () => {
  const { go, add, get, a, ann, first } = inn();
  const stay = add("stays", { room: a, customer: ann, day: "2027-03-05" });
  refuses("refused", () => go("delete", { collection: "rates", id: first }), /No price/);
  refuses("refused", () => go("update", { collection: "rates", id: first, data: { since: "2027-04-01" } }), /No price/);
  const later = add("rates", { room: a, since: "2027-02-01", price: 90 });
  assert.deepEqual([get("stays", stay).rate, get("stays", stay).fixed], [later, 100]);
  go("delete", { collection: "rates", id: first });
  for (const value of [first, null]) {
    refuses("invalid", () => go("update", { collection: "stays", id: stay, data: { rate: value } }), /by itself/);
    refuses("invalid", () => go("create", { collection: "stays", data: { rate: value } }), /by itself/);
  }
  // It would be made again, so it can only go with what uses it.
  refuses("refused", () => go("delete", { collection: "bills", id: get("stays", stay).bill }), /1 in stays refer/);
});

test("a link that moves is seen in the preview, the journal and the versions, and undo leaves everything in its place", () => {
  const { go, add, get, a, ann } = inn();
  const one = go("create", { collection: "stays", data: { room: a, customer: ann, day: "2027-03-05" } });
  const input = { collection: "rates", data: { room: a, since: "2027-03-01", price: 70 } };
  const before = get("stays", one.record.id);
  const { changes } = go("create", { ...input, preview: true });
  assert.deepEqual(changes.map((c: Data) => [c.collection, c.kind, Object.keys(c.after as Data)]).slice(1), [["stays", "update", ["rate"]]]);
  assert.deepEqual(get("stays", one.record.id), before);
  const late = go("create", input);
  assert.equal(get("stays", one.record.id).price, 70);
  assert.equal(go("history", { collection: "stays", id: one.record.id }).versions.length, 2);
  // Someone writes to the record since. The price can still be taken back, and so can the stay.
  go("update", { collection: "stays", id: one.record.id, data: { note: "late" } });
  go("undo", { change: late.change });
  assert.deepEqual([get("stays", one.record.id).price, get("stays", one.record.id).note], [100, "late"]);
  const two = go("create", { collection: "stays", data: { room: a, customer: ann, day: "2027-03-06" } });
  add("rates", { room: a, since: "2027-03-02", price: 60 });
  go("undo", { change: two.change });
  // The bill came with the first stay, and the third still needs it.
  const three = add("stays", { room: a, customer: ann, day: "2027-03-07" });
  refuses("conflict", () => go("undo", { change: one.change }), /changed since/);
  go("restore", { collection: "stays", id: one.record.id, version: 1 });
  assert.equal(get("stays", one.record.id).price, 60);
  assert.equal(get("stays", three).bill, get("stays", one.record.id).bill);
});

test("undo of the record a bill was made for leaves the bill to the others, and takes the last one along", () => {
  const { go, get, db, a, ann } = inn();
  const stay = () => go("create", { collection: "stays", data: { room: a, customer: ann, day: "2027-03-05" } });
  const [one, two] = [stay(), stay()];
  go("undo", { change: one.change });
  assert.equal(get("bills", two.record.bill).total, 100);
  go("undo", { change: two.change });
  assert.equal(db.all("SELECT count(*) n FROM c_bills WHERE deleted_at IS NULL")[0]!.n, 1);
  const only = go("create", { collection: "stays", data: { room: a, customer: ann, day: "2027-05-05" } });
  go("undo", { change: only.change });
  assert.equal(db.all("SELECT count(*) n FROM c_bills WHERE deleted_at IS NULL")[0]!.n, 1);
});

test("the steps of an action, what it sets off and the conditions of a role see links as they are by then", () => {
  const s = inn({
    collections: { log: { fields: { line: { type: "text" } } } },
    actions: {
      book: { input: { room: { type: "ref", to: "rooms" }, customer: { type: "ref", to: "customers" }, day: { type: "date" } }, steps: [
        { create: "stays", as: "stay", set: { room: "=input.room", customer: "=input.customer", day: "=input.day" } },
        { create: "log", set: { line: "=stay.bill.number & ' ' & stay.price" } },
      ], answer: { price: "=stay.price" } },
      jot: { on: "stays", steps: [{ create: "log", set: { line: "='moved to ' & target.rate.price" } }] },
    },
    when: { moved: { on: "stays.update", if: "before.rate != rate", run: "jot" } },
    roles: { desk: { can: { rooms: "read", stays: { read: { fields: ["day", "room"] }, create: { where: "rate.price < 200" } } }, run: { book: true } } },
  });
  const desk = s.member("d", "desk");
  const lines = () => s.db.all("SELECT data FROM c_log ORDER BY rowid").map((r) => JSON.parse(String(r.data)).line);
  assert.equal(s.go("book", { room: s.a, customer: s.ann, day: "2027-03-05" }, desk).answer.price, 100);
  assert.deepEqual(lines(), ["Ann/2027-03 100"]);
  s.add("rates", { room: s.a, since: "2027-03-02", price: 250 });
  assert.deepEqual(lines(), ["Ann/2027-03 100", "moved to 250"]);
  s.go("create", { collection: "stays", data: { room: s.a, day: "2027-03-01" } }, desk);
  refuses("forbidden", () => s.go("create", { collection: "stays", data: { room: s.a, day: "2027-03-03" } }, desk));
});

test("what only follows asks nobody, needs no right, and stops at no record that somebody holds", () => {
  const s = inn({ roles: { office: { can: { rooms: "read", rates: { read: { fields: ["room"] }, create: { fields: ["room", "since", "price"] } } } } } });
  const stay = s.add("stays", { room: s.a, customer: s.ann, day: "2027-03-05" });
  s.go("apply", { patch: { collections: { stays: { ask: { create: true, update: true } }, bills: { ask: { create: true } } } } });
  const office = s.member("o", "office", "agent");
  const other = s.member("p", "office", "agent");
  s.db.all("INSERT INTO notes(id,at,actor,role,collection,record,holder,holder_name,held_until) VALUES('n','2026','x','x','stays',?,?,'P','2030')", stay, other.id);
  assert.equal(s.go("create", { collection: "rates", data: { room: s.a, since: "2027-03-01", price: 10 } }, office).state, undefined);
  assert.equal(s.get("stays", stay).price, 10);
  s.db.all("DELETE FROM notes");
  // Whoever changes what the link goes by changes the record, and is asked. The bill that is made for it asks nothing more.
  const asked = s.go("update", { collection: "stays", id: stay, data: { day: "2027-06-01" } }, banto);
  assert.deepEqual(asked.why, ["update in stays"]);
  s.go("decide", { change: asked.change, approve: true });
  assert.equal(s.get("bills", s.get("stays", stay).bill).number, "Ann/2027-06");
});

test("what somebody writes into a record that a link made asks like any other, and one that no longer fits is left", () => {
  const bills = { ask: { create: true }, fields: { ...(rent().collections as any).bills.fields, discount: { type: "number" }, customer: { type: "ref", to: "customers" } } };
  const steps = [{ create: "stays", set: { room: "=input.room", customer: "=input.customer", day: "=input.day" }, as: "stay" }];
  const input = { room: { type: "ref", to: "rooms" }, customer: { type: "ref", to: "customers" }, day: { type: "date" } };
  const s = inn({ collections: { bills }, actions: { plain: { input, steps }, cheap: { input, steps: [...steps, { update: "bills", where: "id == stay.bill", set: { discount: 50 } }] } } });
  const given = { room: s.a, customer: s.ann, day: "2027-03-05" };
  assert.equal(s.go("plain", { ...given, day: "2027-02-05" }, banto).state, undefined);
  assert.deepEqual(s.go("cheap", given, banto).why, ["create in bills"]);

  const { made } = s.go("plain", given);
  const { bill } = s.get("stays", made.stay.id);
  const { change: tx } = s.go("update", { collection: "bills", id: bill, data: { customer: s.add("customers", { name: "Bob" }) } });
  const next = s.get("stays", made.stay.id).bill;
  assert.notEqual(next, bill);
  assert.deepEqual([s.get("bills", next).customer, s.get("bills", next).month, s.get("bills", bill).total], [s.ann, "2027-03", 0]);
  s.go("undo", { change: tx });
  assert.equal(s.get("bills", s.get("stays", made.stay.id).bill).total, 100);
});

test("a new match finds the links of what is there, a changed one moves them, and plan says how many", () => {
  const s = inn();
  const { stays } = s.bp.collections;
  const old = { ...stays, rules: [], fields: { ...stays.fields, rate: { type: "ref", to: "rates" }, bill: { type: "ref", to: "bills" } } };
  const plain = (JSON.parse(JSON.stringify(s.bp)) as any);
  plain.collections.stays = old;
  s.go("apply", { blueprint: plain });
  const ids = s.go("create", { collection: "stays", records: Array.from({ length: 30 }, (_, i) => ({ room: s.a, customer: s.ann, day: `2027-0${1 + (i % 3)}-05`, ...(i < 5 ? { rate: s.first } : {}) })) }).ids as string[];
  const planned = s.go("plan", { blueprint: s.bp });
  assert.deepEqual(planned.links, [{ link: "stays.rate", changed: 25 }, { link: "stays.bill", changed: 30, made: 3 }]);
  assert.equal(s.get("stays", ids[9]!).bill, null);
  s.go("apply", { blueprint: s.bp });
  assert.deepEqual([s.get("stays", ids[9]!).price, s.get("stays", ids[9]!).version], [100, 1]);
  assert.equal(s.go("plan", { patch: { collections: { stays: { label: "Stays" } } } }).links, undefined);
  // A formula that match reads counts too, wherever it is.
  s.go("apply", { patch: { collections: { rates: { fields: { from: { type: "formula", expr: "since" } } }, stays: { fields: { rate: { match: "room == this.room and from <= this.day" } } } } } });
  s.add("rates", { room: s.a, since: "2027-02-01", price: 50 });
  assert.deepEqual(s.go("plan", { patch: { collections: { rates: { fields: { from: { expr: "add(since, 1, 'months')" } } }, stays: { rules: null } } } }).links, [{ link: "stays.rate", changed: 20 }]);
});

test("mistakes in a match are told when the blueprint is checked", () => {
  const s = inn();
  const wrong = (field: string, def: Data, words: RegExp) => {
    const e = refuses("invalid", () => s.go("apply", { patch: { collections: { stays: { fields: { [field]: { default: null, multiple: null, ...def } } } } } }));
    assert.match(JSON.stringify(e.details), words);
  };
  const ref = { type: "ref", to: "rates" };
  wrong("x", { ...ref, match: "since <= this.day" }, /needs a comparison with ==/);
  wrong("x", { ...ref, match: "room == room and since <= this.day" }, /needs a comparison with ==/);
  wrong("x", { ...ref, match: "room == this.rom" }, /stays has no field rom/);
  wrong("x", { ...ref, match: "zimmer == this.room" }, /rates has no field zimmer/);
  wrong("x", { ...ref, match: "room == actor.id" }, /rates has no field actor/);
  wrong("x", { ...ref, match: "room == this.room and since <= today()" }, /clock/);
  wrong("x", { ...ref, match: "room == this.room", sort: "-sinse" }, /no field sinse/);
  wrong("x", { ...ref, sort: "since" }, /goes with match/);
  wrong("x", { ...ref, match: "room == this.room", multiple: true }, /multiple.*does not go with match/);
  wrong("x", { ...ref, match: "room == this.room", required: true }, /x != null/);
  wrong("x", { ...ref, match: "room == this.room and since <= this.day", make: true }, /only says field == expression/);
  wrong("x", { type: "ref", to: "bills", match: "month == month(this.day)", make: true }, /customer of bills, which is required/);
  wrong("x", { ...ref, match: "room == this.room and price == this.x.price" }, /hangs on itself/);
  // What it counts would hang on which bill it chose.
  wrong("bill", { type: "ref", to: "bills", match: "customer == this.customer and total < 9", make: null }, /hangs on itself/);
  const e = refuses("invalid", () => s.go("apply", { patch: { actions: { put: { on: "stays", steps: [{ set: { rate: "=null" } }] } } } }));
  assert.match(JSON.stringify(e.details), /by itself/);
});

test("a match that shows a role what it may not read asks a person, like a formula would", () => {
  const roles = { desk: { can: { stays: "read", rates: { read: { fields: ["room", "since", "price"] } } } } };
  const s = inn({ roles });
  s.member("d", "desk");
  s.add("stays", { room: s.a, customer: s.ann, day: "2027-03-05" });
  const field = (match: string, sort = "-since") => s.go("apply", { patch: { collections: { stays: { fields: { rate: { match, sort } } } } }, preview: true }, banto).needsApproval;
  assert.equal(field("room == this.room and since < this.day"), undefined);
  assert.deepEqual(field("room == this.room and secret == this.note"), ["blueprint: change collections.stays.fields.rate"]);
  assert.deepEqual(field("room == this.room", "secret"), ["blueprint: change collections.stays.fields.rate"]);
  // Through another field that reads where it leads.
  s.go("apply", { patch: { roles: { desk: { can: { stays: { read: { fields: ["day", "late"] } } } } }, collections: { stays: { fields: { late: { type: "formula", expr: "rate != null" } } } } } });
  assert.deepEqual(field("room == this.room and secret == this.note"), ["blueprint: change collections.stays.fields.rate"]);
});

test("a late price for 300 stays, and 300 stays that need new bills, ask no more questions than for three", () => {
  const db = openDb(":memory:");
  let asked: string[] = [];
  const workspace = new Workspace({ all: (sql, ...p) => (asked.push(sql), db.all(sql, ...p)), tx: db.tx }, () => new Date("2026-12-23T00:00:00Z"));
  workspace.people.open();
  const run = (op: string, input: Data) => ((asked = []), call(workspace, owner, op, input) as any);
  run("apply", { blueprint: JSON.parse(JSON.stringify(rent()).replace(',"default":"=rate.price"', "").replace(',"default":"=bill.number"', "")) });
  const [few, many] = [3, 300].map((n) => {
    const add = (collection: string, data: Data): string => run("create", { collection, data }).record.id;
    const [room, customer] = [add("rooms", {}), add("customers", {})];
    add("rates", { room, since: "2027-01-01", price: 1 });
    run("create", { collection: "stays", records: Array.from({ length: n }, () => ({ room, customer, day: "2027-02-03" })) });
    // Each record is written by itself, and what it refers to is looked up when it is.
    const created = asked.filter((sql) => !/^\s*INSERT INTO "c_stays"|^SELECT 1 FROM "c_\w+" WHERE id = \?/.test(sql)).length;
    add("rates", { room, since: "2027-02-01", price: 2 });
    assert.equal(db.all(`SELECT count(*) n FROM c_stays r JOIN c_rates t ON t.id = r."f:rate" WHERE t."f:price" = 2 AND t."f:room" = ?`, room)[0]!.n, n);
    return [created, asked.length];
  }) as [number[], number[]];
  assert.deepEqual(many, few);
});

test("whatever a match hangs on, no table is read from end to end to find what it concerns", () => {
  for (const rule of MATCHES) {
    const db = openDb(":memory:");
    let slow: string[] = [];
    const workspace = new Workspace({ all: (sql, ...p) => {
      if (/^\s*(SELECT|UPDATE)/.test(sql)) for (const { detail } of db.all(`EXPLAIN QUERY PLAN ${sql}`)) if (/^SCAN (r|t0|x|s|c_\w+)\b(?! .*VIRTUAL)/.test(String(detail))) slow.push(`${detail}: ${sql}`);
      return db.all(sql, ...p);
    }, tx: db.tx }, undefined);
    workspace.people.open();
    const run = (op: string, input: Data) => call(workspace, owner, op, input) as any;
    run("apply", { blueprint: company(rule, { sheets: true }) });
    const add = (collection: string, data: Data): string => run("create", { collection, data }).record.id;
    const [region, room] = [add("regions", { name: "n" }), add("rooms", {})];
    slow = [];
    const customer = add("customers", { region });
    const trip = add("trips", { customer, room, day: "2027-02-03", at: "2027-02-03 10:00", n: 1 });
    const rate = add("rates", { room, region, since: "2027-02-01", kind: "x", low: 1, price: 3 });
    run("update", { collection: "rates", id: rate, data: { price: 4, low: 0 } });
    run("update", { collection: "regions", id: region, data: { name: "s" } });
    add("lines", { trip, qty: 2 });
    run("delete", { collection: "trips", id: run("create", { collection: "trips", data: { room } }).record.id });
    assert.deepEqual(slow, [], rule.match);
  }
});
