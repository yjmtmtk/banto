import assert from "node:assert/strict";
import { test } from "node:test";
import { openHours } from "../src/spans.ts";
import type { Data } from "../src/types.ts";
import { PUBLIC } from "../src/actors.ts";
import { banto, open, owner, refuses } from "./helpers.ts";

/** Hires bicycles by the hour, rooms of a kind by the night, and one hairdresser at a time. */
const blueprint = {
  name: "宿", timezone: "Asia/Tokyo",
  collections: {
    kinds: { fields: { name: { type: "text" }, count: { type: "number" }, beds: { type: "number" } } },
    stays: {
      fields: { kind: { type: "ref", to: "kinds", required: true }, guest: { type: "ref", to: "guests" }, from: { type: "date", required: true }, to: { type: "date", required: true }, rooms: { type: "number", default: 1 }, state: { type: "select", options: ["ok", "cancelled"], default: "ok" }, price: { type: "rollup", from: "nights", via: "stay", op: "sum", field: "price" } },
      noOverlap: [{ by: ["kind"], from: "from", to: "to", where: "state != 'cancelled'", max: "kind.count", amount: "rooms", message: "満室です" }],
    },
    nights: { fields: { stay: { type: "ref", to: "stays" }, on: { type: "date" }, number: { type: "number" }, price: { type: "number" } } },
    guests: { fields: { name: { type: "text" }, email: { type: "text", unique: true } } },
    staff: { sort: "name", fields: { name: { type: "text" }, account: { type: "member" } } },
    cuts: {
      fields: { staff: { type: "ref", to: "staff", required: true }, start: { type: "datetime", required: true }, minutes: { type: "number" }, end: { type: "formula", expr: "add(start, minutes, 'minutes')" }, state: { type: "select", options: ["ok", "cancelled"], default: "ok" } },
      noOverlap: [{ by: ["staff"], from: "start", to: "end", where: "state != 'cancelled'", message: "その時間は埋まっています" }],
    },
  },
  actions: {
    book: {
      input: { kind: { type: "ref", to: "kinds", required: true }, from: { type: "date", required: true }, to: { type: "date", required: true }, name: { type: "text" }, email: { type: "text" } },
      steps: [
        { create: "guests", as: "guest", unless: "email == input.email", set: { name: "=input.name", email: "=input.email" } },
        { create: "stays", as: "stay", set: { kind: "=input.kind", guest: "=guest.id", from: "=input.from", to: "=input.to" } },
        { each: "days(input.from, input.to)", create: "nights", set: { stay: "=stay.id", on: "=item.date", number: "=item.number", price: "=if(weekday(item.date) in [5, 6], 12000, 9000)" } },
      ],
    },
  },
  roles: {
    public: { can: { kinds: "read", staff: { read: { fields: ["name"] } }, stays: { free: true }, cuts: { free: true } }, run: { book: true } },
    stylist: { can: { cuts: { read: { where: "staff.account == actor.id" } }, staff: "read" } },
  },
};
const made = () => {
  const s = open(blueprint as never);
  const add = (collection: string, data: Data) => s.do(owner, "create", { collection, data }).record.id as string;
  return { ...s, add };
};

test("steps go through the lines of the record, and of what it refers to", () => {
  const line = { type: "list", fields: { part: { type: "text" }, qty: { type: "number" } } };
  const s = open({ name: "a", collections: { products: { fields: { parts: line } }, orders: { fields: { product: { type: "ref", to: "products" }, lines: line } }, moves: { fields: { part: { type: "text" }, qty: { type: "number" } } } },
    actions: {
      ship: { on: "orders", steps: [{ each: "target.lines", create: "moves", set: { part: "=item.part", qty: "=-item.qty" } }, { each: "target.product.parts", create: "moves", set: { part: "=item.part", qty: "=item.qty" } }] },
      build: { input: { product: { type: "ref", to: "products" }, count: { type: "number" } }, steps: [{ each: "input.product.parts", create: "moves", set: { part: "=item.part", qty: "=item.qty * input.count" } }] },
    } });
  const product = s.do(owner, "create", { collection: "products", data: { parts: [{ part: "bolt", qty: 4 }, { part: "nut", qty: 2 }] } }).record.id;
  const order = s.do(owner, "create", { collection: "orders", data: { product, lines: [{ part: "desk", qty: 1 }] } }).record.id;
  const empty = s.do(owner, "create", { collection: "orders", data: {} }).record.id;
  const moves = () => s.do(owner, "find", { collection: "moves" }).records.map((r: any) => `${r.part}${r.qty}`).sort();
  s.do(owner, "ship", { id: order });
  s.do(owner, "ship", { id: empty });
  assert.deepEqual(moves(), ["bolt4", "desk-1", "nut2"]);
  s.do(owner, "build", { product, count: 10 });
  assert.deepEqual(moves(), ["bolt4", "bolt40", "desk-1", "nut2", "nut20"]);
  for (const each of ["target.product", "target.nothing", "input.lines", "target.product.parts.part"])
    refuses("invalid", () => s.do(owner, "plan", { patch: { actions: { ship: { on: "orders", steps: [{ each, create: "moves", set: {} }] } } } }));
});

test("as many at once as there are, counted at the busiest moment", () => {
  const s = made();
  const kind = s.add("kinds", { name: "和室", count: 2 });
  const other = s.add("kinds", { name: "洋室", count: 1 });
  const stay = (from: string, to: string, more: Data = {}) => s.add("stays", { kind, from: `2027-05-${from}`, to: `2027-05-${to}`, ...more });
  stay("01", "03");
  stay("03", "05");
  const long = stay("02", "04");
  stay("01", "02"), stay("04", "06");
  refuses("refused", () => stay("02", "03"), /満室/);
  try {
    stay("01", "09");
  } catch (e) {
    assert.match((e as { hint: string }).hint, /At most 2 .* From 2027-05-01, 2 are taken and this needs 1/);
  }
  stay("02", "03", { kind: other });
  s.do(owner, "update", { collection: "stays", id: long, data: { state: "cancelled" } });
  stay("02", "03");
  refuses("refused", () => s.do(owner, "update", { collection: "stays", id: long, data: { state: "ok" } }));
  refuses("refused", () => stay("20", "21", { rooms: 3 }));
  stay("20", "21", { rooms: 2 });
  refuses("refused", () => stay("20", "21"));
  refuses("refused", () => stay("20", "21", { rooms: 0 }));
  refuses("refused", () => stay("21", "21"));
  refuses("refused", () => s.add("stays", { kind: s.add("kinds", { name: "?" }), from: "2027-05-01", to: "2027-05-02" }));
  // Both in one call count too.
  refuses("refused", () => s.do(owner, "create", { collection: "stays", records: [1, 2, 3].map(() => ({ kind, from: "2027-06-01", to: "2027-06-02" })) }));

  const wrong = (rule: Data) => refuses("invalid", () => s.do(owner, "plan", { patch: { collections: { stays: { noOverlap: [{ by: ["kind"], from: "from", to: "to", message: "x", ...rule }] } } } }));
  wrong({ max: "rooms" });
  wrong({ max: "kind.nothing" });
  wrong({ amount: "rooms" });
  wrong({ max: 2, amount: "state" });
});

test("free times come from the same rule, and tell nobody who is there", () => {
  const s = made();
  const kind = s.add("kinds", { name: "和室", count: 3, beds: 2 });
  const single = s.add("kinds", { name: "一人部屋", count: 1, beds: 1 });
  s.add("stays", { kind, from: "2027-05-02", to: "2027-05-05", rooms: 2 });
  s.add("stays", { kind, from: "2027-05-03", to: "2027-05-04" });
  s.add("stays", { kind: single, from: "2027-05-01", to: "2027-05-08" });
  const free = (input: Data, who = PUBLIC) => s.do(who, "free_time", { collection: "stays", from: "2027-05-01", to: "2027-05-08", ...input });
  assert.deepEqual(free({ by: { kind } }).free.map((f: Data) => [f.from, f.to, f.left]), [["2027-05-01", "2027-05-03", 1], ["2027-05-04", "2027-05-09", 1]]);
  assert.deepEqual(free({ by: { kind }, amount: 3 }).free.map((f: Data) => [f.from, f.to]), [["2027-05-01", "2027-05-02"], ["2027-05-05", "2027-05-09"]]);
  assert.deepEqual(free({ by: { kind }, length: "4d" }).free.length, 1);
  assert.deepEqual(free({}).free.map((f: Data) => f.name), ["和室", "和室", "一人部屋"]);
  assert.deepEqual(free({ where: "beds == 1", to: "2027-05-10" }).free.map((f: Data) => [f.name, f.from]), [["一人部屋", "2027-05-08"]]);

  const staff = [s.add("staff", { name: "A" }), s.add("staff", { name: "B" })];
  const cut = (who: number, start: string, minutes: number, more: Data = {}) => s.add("cuts", { staff: staff[who], start, minutes, ...more });
  cut(0, "2027-05-07 09:30", 60);
  cut(0, "2027-05-07 12:00", 90);
  cut(0, "2027-05-07 15:00", 60, { state: "cancelled" });
  cut(1, "2027-05-07 10:00", 480);
  const hours = { open: "10:00", close: "18:00", days: [1, 2, 3, 4, 5] };
  const at = (input: Data, who = PUBLIC) => s.do(who, "free_time", { collection: "cuts", from: "2027-05-07", to: "2027-05-10", length: "90m", hours, ...input }).free;
  const jst = (list: Data[]) => list.map((f) => [f.name, f.from, f.to].map((v) => (/T/.test(String(v)) ? new Date(Date.parse(String(v)) + 9 * 3_600_000).toISOString().slice(5, 16) : v)));
  assert.deepEqual(jst(at({})), [
    ["A", "05-07T10:30", "05-07T12:00"], ["A", "05-07T13:30", "05-07T18:00"], ["A", "05-10T10:00", "05-10T18:00"], ["B", "05-10T10:00", "05-10T18:00"],
  ], "Friday, then Monday");
  // Whatever it offers can be booked.
  const [first] = at({ by: { staff: staff[0] } });
  cut(0, first.from, 90);
  assert.equal(at({ by: { staff: staff[0] } }).some((f: Data) => f.from === first.from), false);

  assert.doesNotMatch(JSON.stringify(at({})), /cut|guest|id"/);
  refuses("invalid", () => at({ length: "soon" }));
  refuses("invalid", () => at({ to: "2029-01-01" }));
  refuses("invalid", () => at({ by: { start: "x" } }));
  refuses("invalid", () => at({ hours: { open: "25:00", close: "1" } }));
  refuses("invalid", () => at({ by: { staff: "staf_nobody" } }));
  refuses("forbidden", () => s.do(s.member("sato", "stylist"), "free_time", { collection: "cuts", to: "2027-05-10" }));
  assert.equal(s.do(PUBLIC, "describe").collections.stays.can.free, true);
  assert.equal("rooms" in s.do(PUBLIC, "describe").collections.stays.fields, false);
  assert.ok(s.do(banto, "free_time", { collection: "stays", to: "2027-01-01" }).free.length);
});

test("opening hours follow the clock of the workspace, also over midnight and when it changes", () => {
  const show = (list: { from: number; to: number }[]) => list.map((w) => [w.from, w.to].map((t) => new Date(t).toISOString().slice(5, 16)));
  const window = (from: string, to: string, hours: { open: string; close: string }, zone: string) => show(openHours(Date.parse(from), Date.parse(to), hours, zone));
  assert.deepEqual(window("2027-03-13T00:00:00Z", "2027-03-16T00:00:00Z", { open: "09:00", close: "17:00" }, "America/New_York"), [["03-13T14:00", "03-13T22:00"], ["03-14T13:00", "03-14T21:00"], ["03-15T13:00", "03-15T21:00"]]);
  assert.deepEqual(window("2027-05-01T00:00:00Z", "2027-05-02T00:00:00Z", { open: "20:00", close: "02:00" }, "UTC"), [["05-01T00:00", "05-01T02:00"], ["05-01T20:00", "05-02T00:00"]]);
  assert.deepEqual(window("2027-05-01T00:00:00Z", "2027-05-02T00:00:00Z", { open: "00:00", close: "24:00" }, "UTC"), [["05-01T00:00", "05-02T00:00"]]);
});

test("a step repeats over the nights of a stay, and makes a person only once", () => {
  const s = made();
  const kind = s.add("kinds", { name: "和室", count: 5 });
  const book = (more: Data = {}) => s.do(PUBLIC, "book", { kind, from: "2027-05-06", to: "2027-05-09", name: "山田", email: "a@example.com", ...more });
  const done = book();
  assert.equal(done.made?.guest, undefined, "a visitor does not hear whether the address was known");
  const nights = s.do(owner, "find", { collection: "nights", sort: "on" }).records;
  // The 6th is a Thursday.
  assert.deepEqual(nights.map((n: Data) => [n.on, n.number, n.price]), [["2027-05-06", 1, 9000], ["2027-05-07", 2, 12000], ["2027-05-08", 3, 12000]]);
  book({ name: "別名" });
  book({ email: "b@example.com" });
  assert.deepEqual(s.do(owner, "find", { collection: "guests", sort: "email" }).records.map((g: Data) => g.name), ["山田", "山田"]);
  assert.equal(new Set(s.do(owner, "find", { collection: "stays" }).records.map((r: Data) => r.guest)).size, 2);
  assert.ok(s.do(banto, "book", { kind, from: "2027-05-06", to: "2027-05-07", email: "b@example.com" }).made.guest);
  refuses("too_large", () => book({ to: "2029-05-09" }));
  refuses("invalid", () => s.do(owner, "plan", { patch: { actions: { book: { steps: [{ each: "days(input.from)", create: "nights", set: {} }] } } } }));
  refuses("invalid", () => s.do(owner, "plan", { patch: { actions: { book: { steps: [{ unless: "true", update: "nights", where: "true", set: {} }] } } } }));
  const [day] = s.do(owner, "find", { collection: "kinds", limit: 1 }).records;
  assert.ok(day);
  assert.deepEqual(s.do(owner, "summarize", { collection: "nights", group: ["weekday(on)"], sort: "weekday(on)" }).rows.map((r: Data) => r["weekday(on)"]), [4, 5, 6]);
});

test("answers say what an AI would otherwise miss", () => {
  const s = made();
  const staff = s.add("staff", { name: "A" });
  const role = { id: "aoki", name: "青木", role: "stylist" };
  assert.match(s.do(owner, "save_member", role).attention[0], /staff\.account.*"aoki"/);
  s.do(owner, "update", { collection: "staff", id: staff, data: { account: "aoki" } });
  assert.equal(s.do(owner, "save_member", role).attention, undefined);
  assert.match(s.do(owner, "invite", { member: "baba", name: "馬場", role: "stylist" }).attention[0], /"baba"/);

  const patch = { patch: { collections: { staff: { fields: { fee: { type: "number", default: 0 } } } } } };
  assert.match(s.do(owner, "plan", patch).notes[0], /staff\.fee.*1 that exist are empty/);
  assert.match(s.do(owner, "apply", patch).notes[0], /staff\.fee/);
  const id = s.add("cuts", { staff, start: "2027-05-07 10:00", minutes: 60 });
  const clash = (): Data => {
    try {
      s.add("cuts", { staff, start: "2027-05-07 10:30", minutes: 60 });
    } catch (e) {
      return e as never;
    }
    return assert.fail("it fits");
  };
  assert.equal(clash().hint, `Taken by "${id}" in cuts from 2027-05-07 10:00 (Asia/Tokyo) to 2027-05-07 11:00 (Asia/Tokyo). Nothing was saved.`);
});

test("a visit that grows through its lines cannot reach into the next one", () => {
  const s = open({
    name: "a",
    collections: {
      visits: {
        fields: {
          who: { type: "text" }, startsAt: { type: "datetime" }, minutes: { type: "rollup", from: "lines", via: "visit", op: "sum", field: "m" },
          endsAt: { type: "formula", expr: "add(startsAt, minutes, 'minutes')" },
        },
        noOverlap: [{ by: ["who"], from: "startsAt", to: "endsAt", where: "minutes > 0", message: "taken" }],
      },
      lines: { fields: { visit: { type: "ref", to: "visits" }, m: { type: "number" } } },
    },
  });
  const [a, b] = s.do(owner, "create", { collection: "visits", records: [{ who: "x", startsAt: "2027-01-04T10:00:00Z" }, { who: "x", startsAt: "2027-01-04T11:00:00Z" }] }).ids;
  s.do(owner, "create", { collection: "lines", records: [{ visit: a, m: 60 }, { visit: b, m: 60 }] });
  refuses("refused", () => s.do(owner, "create", { collection: "lines", data: { visit: a, m: 60 } }), /taken/);
  s.do(owner, "create", { collection: "lines", data: { visit: b, m: 60 } });
});

test("closed days hold for whom they name, refuse bookings, and are never called free", () => {
  const s = open({
    name: "a", timezone: "Asia/Tokyo",
    collections: {
      staff: { fields: { name: { type: "text" } }, sort: "name" },
      cuts: {
        fields: { staff: { type: "ref", to: "staff" }, at: { type: "datetime" }, until: { type: "datetime" } },
        noOverlap: [{ by: ["staff"], from: "at", to: "until", message: "taken", closed: { in: "closures", from: "first", to: "last", message: "closed" } }],
      },
      stays: {
        fields: { from: { type: "date" }, to: { type: "date" } },
        noOverlap: [{ from: "from", to: "to", max: 2, message: "full", closed: { in: "closures", from: "first", to: "last" } }],
      },
      closures: { fields: { staff: { type: "ref", to: "staff", multiple: true }, first: { type: "date" }, last: { type: "date" } } },
      visits: {
        fields: { at: { type: "datetime" }, until: { type: "datetime" } },
        noOverlap: [{ from: "at", to: "until", message: "taken", closed: { in: "breaks", from: "from", to: "to" } }],
      },
      breaks: { fields: { from: { type: "datetime" }, to: { type: "datetime" } } },
    },
  });
  const [x, y] = s.do(owner, "create", { collection: "staff", records: [{ name: "x" }, { name: "y" }] }).ids;
  s.do(owner, "create", { collection: "closures", records: [{ first: "2027-01-01", last: "2027-01-03" }, { first: "2027-01-05", staff: [x] }] });
  const cut = (staff: string, day: string, from: string, to: string) => s.do(owner, "create", { collection: "cuts", data: { staff, at: `${day} ${from}`, until: `${day} ${to}` } });
  refuses("refused", () => cut(y, "2027-01-03", "23:00", "23:30"), /closed/);
  cut(y, "2027-01-04", "00:00", "00:30");
  refuses("refused", () => cut(x, "2027-01-05", "10:00", "11:00"), /closed/);
  cut(y, "2027-01-05", "10:00", "11:00");
  const free = (input: any) => s.do(owner, "free_time", input).free;
  assert.deepEqual(free({ collection: "cuts", by: { staff: x }, from: "2027-01-01", to: "2027-01-06" }).map((f: any) => [f.from, f.to]), [["2027-01-03T15:00:00.000Z", "2027-01-04T15:00:00.000Z"], ["2027-01-05T15:00:00.000Z", "2027-01-06T15:00:00.000Z"]]);
  // Nights: the last closed day is closed too.
  refuses("refused", () => s.do(owner, "create", { collection: "stays", data: { from: "2027-01-03", to: "2027-01-04" } }), /full/);
  s.do(owner, "create", { collection: "stays", data: { from: "2027-01-04", to: "2027-01-05" } });
  assert.deepEqual(free({ collection: "stays", from: "2026-12-30", to: "2027-01-05" }).map((f: any) => [f.from, f.to, f.left]), [["2026-12-30", "2027-01-01", 2], ["2027-01-04", "2027-01-05", 1]].slice(0, 2));
  // Without an end, a break goes on.
  s.do(owner, "create", { collection: "breaks", data: { from: "2027-02-01 12:00" } });
  s.do(owner, "create", { collection: "visits", data: { at: "2027-02-01 11:00", until: "2027-02-01 12:00" } });
  refuses("refused", () => s.do(owner, "create", { collection: "visits", data: { at: "2027-03-01 11:00", until: "2027-03-01 12:00" } }), /taken/);
  assert.equal(free({ collection: "visits", from: "2027-02-02", to: "2027-02-05" }).length, 0);
});

test("a booking that a later closure covers can still be changed", () => {
  const s = open({ name: "a", collections: {
    closures: { fields: { first: { type: "date" }, last: { type: "date" } } },
    stays: { fields: { room: { type: "text" }, name: { type: "text" }, from: { type: "date" }, to: { type: "date" } }, noOverlap: [{ by: ["room"], from: "from", to: "to", message: "taken", closed: { in: "closures", from: "first", to: "last", message: "closed" } }] },
  } });
  const id = s.do(owner, "create", { collection: "stays", data: { room: "1", from: "2027-03-01", to: "2027-03-05" } }).record.id;
  s.do(owner, "create", { collection: "closures", data: { first: "2027-03-02", last: "2027-03-03" } });
  const set = (data: Data) => s.do(owner, "update", { collection: "stays", id, data });
  set({ name: "x" });
  refuses("refused", () => set({ to: "2027-03-06" }), /closed/);
  refuses("refused", () => set({ room: "2" }), /closed/);
  set({ to: "2027-03-04" });
  const { change: tx } = s.do(owner, "delete", { collection: "stays", id });
  refuses("refused", () => s.do(owner, "create", { collection: "stays", data: { room: "1", from: "2027-03-02", to: "2027-03-03" } }), /closed/);
  s.do(owner, "undo", { change: tx });
  assert.equal(s.do(owner, "get", { collection: "stays", id }).record.to, "2027-03-04");
});
