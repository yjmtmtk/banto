import assert from "node:assert/strict";
import { test } from "node:test";
import { diff } from "../src/diff.ts";
import { grantOf, readable, writtenOut } from "../src/rights.ts";
import { PUBLIC } from "../src/actors.ts";
import type { Actor, Blueprint, Data } from "../src/types.ts";
import { dice } from "./dice.ts";
import { inUse, banto, open, owner, refuses } from "./helpers.ts";

/** What a role sees: what was there when true was written, and what it was given since. SHOWN=2000 runs more made-up workspaces, FROM starts at a seed. */
const COUNT = Number(process.env.SHOWN ?? 60);
const FROM = Number(process.env.FROM ?? 1);
const text = { type: "text" };

const funeral = (): Data => ({
  name: "W",
  collections: {
    cases: { fields: { name: text, cost: { type: "number" }, price: { type: "number" }, margin: { type: "formula", expr: "price - cost" }, gifts: { type: "rollup", from: "gifts", via: "of", op: "sum", field: "sum" } } },
    gifts: { fields: { of: { type: "ref", to: "cases" }, sum: { type: "number" } } },
    wishes: { fields: { text: { ...text, required: true }, done: { type: "boolean" } } },
  },
  roles: {
    staff: { can: { cases: true } },
    helper: { can: { cases: { read: { where: "name != 'x'" }, update: { fields: ["name"] } } } },
    clerk: { can: { cases: { read: { fields: ["name"] }, create: true } } },
    boss: { can: { "*": true } },
    auditor: { can: { cases: { read: "*" }, gifts: { read: { where: "sum > 1", fields: "*" } } } },
    public: { can: { wishes: { create: true } } },
  },
});

test("a new field shows only to whom it is given", () => {
  const s = open(funeral());
  const go = (op: string, input: Data = {}, who: Actor = owner) => s.do(who, op, input) as any;
  const [staff, helper, clerk, boss, auditor] = ["staff", "helper", "clerk", "boss", "auditor"].map((r) => s.member(r, r)) as Actor[];
  const roles = () => go("blueprint").blueprint.roles;
  assert.deepEqual(roles().staff.can.cases, { read: { fields: ["name", "cost", "price", "margin", "createdAt", "createdBy", "updatedAt", "updatedBy"] }, create: true, update: true, delete: true });
  assert.deepEqual([roles().auditor.can.cases.read, roles().boss.can, roles().public.can.wishes], ["*", { "*": true }, { create: { fields: ["text", "done"] } }]);
  const { id } = go("create", { collection: "cases", data: { name: "a", cost: 5, price: 9 } }).record;
  go("create", { collection: "gifts", data: { of: id, sum: 7 } });
  const sees = (who: Actor) => Object.keys(go("get", { collection: "cases", id }, who).record);
  assert.ok(!sees(staff!).includes("gifts") && sees(staff!).includes("margin"));
  // The one who may not read what it is made of hears nothing. Who changes it is told.
  const added = go("apply", { patch: { collections: { cases: { fields: { offerings: { type: "number" } } }, wishes: { fields: { mail: text } } } } }, banto);
  assert.deepEqual([added.state, added.notShown], [undefined, { "cases.offerings": ["staff", "helper", "clerk"], "wishes.mail": ["public"] }]);
  go("update", { collection: "cases", id, data: { offerings: 3 } });
  assert.deepEqual([staff, helper, clerk, boss, auditor].map((who) => sees(who!).includes("offerings")), [false, false, false, true, true]);
  refuses("forbidden", () => go("update", { collection: "cases", id, data: { offerings: 4 } }, staff));
  refuses("forbidden", () => go("create", { collection: "wishes", data: { text: "b", mail: "c" } }, PUBLIC));
  assert.ok(!JSON.stringify([go("describe", {}, staff), go("changes", {}, boss).changes.length ? go("history", { collection: "cases", id }, staff) : 0]).includes("offerings"));
  // Given together with the field it asks nobody. Given later, when something may be in it, it does.
  const more = { patch: { collections: { cases: { fields: { room: text } }, wishes: { fields: { phone: text } } } }, show: { "cases.room": ["staff"], "wishes.phone": ["public"] } };
  const shown = go("apply", more, banto);
  assert.deepEqual([shown.state, shown.notShown], [undefined, { "cases.room": ["helper", "clerk"] }]);
  assert.ok(sees(staff!).includes("room") && go("describe", { collection: "cases" }, staff).collections.cases.fields.room);
  go("update", { collection: "cases", id, data: { room: "blue" } }, staff);
  go("create", { collection: "wishes", data: { text: "b", phone: "1" } }, PUBLIC);
  assert.equal(go("apply", { show: { "cases.offerings": ["staff"] } }, banto).state, "waiting");
  assert.equal(go("plan", { patch: { roles: { staff: { can: { cases: true } } } } }, banto).needsApproval, true);
  // What was hidden does not come back shown under its old name.
  go("apply", { patch: { collections: { cases: { fields: { offerings: null } } } } }, banto);
  const back = { patch: { collections: { cases: { fields: { offerings: { type: "number" } } } } }, show: { "cases.offerings": ["staff"] } };
  assert.equal(go("plan", back, banto).needsApproval, true);
  assert.equal(go("plan", { patch: back.patch }, banto).needsApproval, false);
  // What somebody saw before does.
  const gone = go("apply", { patch: { collections: { cases: { fields: { room: null } } } } }, banto);
  assert.ok(!roles().staff.can.cases.read.fields.includes("room"));
  assert.equal(go("undo", { change: gone.change }, banto).state, undefined);
  assert.equal(go("get", { collection: "cases", id }, staff).record.room, "blue");
  go("apply", { rename: { "cases.room": "hall" } }, banto);
  assert.equal(go("get", { collection: "cases", id }, staff).record.hall, "blue");
  refuses("invalid", () => go("plan", { patch: {}, show: { "cases.nothing": ["staff"] } }));
  refuses("invalid", () => go("plan", { patch: {}, show: { "cases.hall": ["nobody"] } }));
  refuses("invalid", () => go("plan", { patch: {}, show: { "gifts.sum": ["staff"] } }));
  // One star for a whole collection.
  go("apply", { patch: { roles: { chief: { can: { cases: "*", wishes: "*" } }, all: { can: { "*": "*" } } } } });
  assert.deepEqual([roles().chief.can.cases, roles().all.can], [{ read: "*", create: true, update: true, delete: true }, { "*": true }]);
  // The same sent again is no change.
  assert.deepEqual(go("plan", { blueprint: go("blueprint").blueprint }).changes, []);
});

test("what rests on something a role may not read is left out of true, and said", () => {
  const bp = funeral() as { roles: Record<string, Data> };
  bp.roles.staff = { can: { cases: "read" } };
  const s = open();
  const plan = s.do(owner, "plan", { blueprint: bp }) as { notes: string[] };
  assert.ok(plan.notes.some((n) => n.startsWith("staff does not see gifts of cases, because it rests on gifts.sum") && n.includes('show {"cases.gifts":["staff"]}')), plan.notes.join("\n"));
  s.do(owner, "apply", { blueprint: bp, show: { "cases.gifts": ["staff"] } });
  assert.equal(readable(s.workspace.blueprint.roles!.staff!, "cases", "gifts"), "all");
  // A form that lacks something it needs.
  const { notes } = s.do(owner, "apply", { patch: { collections: { wishes: { fields: { day: { type: "date", required: true } } } } } }) as { notes: string[] };
  assert.ok(notes.includes("public cannot create in wishes, because day is required and the role does not see it."));
  assert.ok(!(s.do(owner, "apply", { patch: { description: "x" } }).notes ?? []).some((n: string) => /cannot create/.test(n)));
});

test("a workspace from before reads true as what was there, computed fields included", () => {
  const s = open(funeral());
  s.db.all("UPDATE blueprints SET body = json_set(body, '$.roles.staff', json(?))", JSON.stringify({ can: { cases: true } }));
  s.workspace["forget"]();
  const staff = s.member("staff", "staff");
  const { id } = s.do(owner, "create", { collection: "cases", data: { name: "a" } }).record;
  assert.ok("gifts" in s.do(staff, "get", { collection: "cases", id }).record);
  assert.deepEqual(s.do(owner, "plan", { patch: {} }).changes, []);
  s.do(banto, "apply", { patch: { collections: { cases: { fields: { secret: text } } } } });
  const kept = grantOf(s.workspace.blueprint.roles!.staff, "cases", "read")!.fields!;
  assert.deepEqual([kept.includes("gifts"), kept.includes("secret")], [true, false]);
});

test("a refusal quotes nothing that goes by what one may not read", () => {
  const s = open({
    name: "W",
    collections: {
      boxes: { fields: { name: text, room: { type: "number" }, sum: { type: "rollup", from: "items", via: "box", op: "sum", field: "n" } }, rules: [{ check: "sum <= room", message: "It is full" }] },
      items: {
        fields: { box: { type: "ref", to: "boxes" }, n: { type: "number" }, code: text, sent: { type: "boolean" }, secret: { type: "number" } },
        rules: [{ check: "n < 50", message: "Too many" }, { check: "empty(secret) or n != secret", message: "Not this" }],
        unique: [{ fields: ["code"], where: "empty(secret)", message: "Twice" }], lock: { when: "sent and empty(secret)", message: "Sent" },
      },
    },
    actions: { take: { on: "items", require: [{ check: "box.room > 100", message: "Too small" }, { check: "n > 1000", message: "Too few" }], steps: [{ set: { n: 1 } }] }, look: { steps: [{ find: "boxes", as: "x", where: "room > 9000", message: "None" }] } },
    roles: { staff: { can: { items: { read: { fields: ["box", "n", "code", "sent"] }, create: true, update: true } }, run: { "*": true } } },
  });
  const staff = s.member("staff", "staff");
  const box = s.do(owner, "create", { collection: "boxes", data: { name: "b", room: 20 } }).record.id;
  const item = (data: Data) => s.do(owner, "create", { collection: "items", data }).record.id;
  const [seven, sent] = [item({ box, n: 7, secret: 9, code: "a" }), item({ n: 1, code: "z", sent: true })];
  item({ n: 1, code: "u" });
  const hint = (who: Actor, op: string, input: Data) => { try { s.do(who, op, input); } catch (e) { return `${(e as Error).message}|${(e as { hint?: string }).hint ?? ""}`; } return "went through"; };
  const tries: [string, Data, string, string][] = [
    ["update", { collection: "items", id: seven, data: { n: 30 } }, "It is full", "sum <= room"],
    ["update", { collection: "items", id: seven, data: { n: 9 } }, "Not this", "secret"],
    ["create", { collection: "items", data: { n: 1, code: "u" } }, "Twice", "secret"],
    ["update", { collection: "items", id: sent, data: { n: 2 } }, "Sent", "secret"],
    ["take", { id: seven }, "Too small", "box.room"],
    ["look", {}, "None", "9000"],
  ];
  for (const [op, input, message, words] of tries) {
    const [all, some] = [hint(owner, op, input), hint(staff, op, input)];
    assert.ok(all.startsWith(message) && all.includes(words), all);
    assert.ok(some.startsWith(message) && !some.includes(words) && !some.includes("boxes"), some);
  }
  // What goes by what they read is quoted as before.
  assert.ok(hint(staff, "update", { collection: "items", id: seven, data: { n: 60 } }).includes("Rule of items: n < 50"));
  assert.ok(!JSON.stringify(s.do(staff, "describe")).includes("secret"));
});

test("made-up blueprints: nobody sees a field they were not given", () => {
  let hidden = 0, given = 0, asked = 0;
  for (let seed = FROM; seed < FROM + COUNT; seed++) {
    const d = dice(seed);
    const names = ["a", "b", "c", "d", "e", "f"];
    const forms = [true, "read", { read: true }, { read: true, update: true }, { read: { where: "a != 'x'" }, create: true }, { read: { fields: ["a"] }, update: true }, { create: true }, { read: "*" }, { read: { where: "a != 'x'", fields: "*" } }];
    const fields = () => Object.fromEntries(names.filter((n) => n === "a" || d.chance(0.5)).map((n) => [n, text]));
    const first = { things: { fields: fields() }, others: { fields: fields() } };
    const s = open({ name: "W", collections: first, roles: { r1: { can: { things: d.one(forms) } }, r2: { can: { things: d.one(forms), others: d.one(forms) } }, r3: { can: { "*": d.one([true, "read"]) } } } } as Data);
    // The model: what each role sees or fills in, by name.
    type Known = { all: boolean; fields: Set<string> };
    const model = new Map<string, Known>();
    const place = (role: string, c: string) => `${role} ${c}`;
    const now = () => s.workspace.blueprint;
    const learn = (role: string, c: string, form: unknown) => {
      const there = Object.keys(now().collections[c]!.fields);
      const read = form === true || form === "read" ? true : (form as Data).read ?? (form as Data).create;
      const list = typeof read === "object" ? (read as Data).fields : read === "*" ? "*" : undefined;
      model.set(place(role, c), { all: list === "*", fields: new Set(Array.isArray(list) ? list as string[] : there) });
    };
    const forms0 = (JSON.parse(String(s.db.all("SELECT body FROM blueprints")[0]!.body)) as Blueprint).roles!;
    for (const [r, role] of Object.entries(forms0)) for (const [c, form] of Object.entries(role.can ?? {})) if (c !== "*") learn(r, c, form);
    for (let i = 0; i < 12; i++) {
      const c = d.one(["things", "others"]);
      const there = Object.keys(now().collections[c]!.fields);
      const pick = d.upTo(5);
      const f = d.one(names);
      let input: Data;
      let after = () => {};
      if (pick <= 1 && !there.includes(f)) {
        const to = ["r1", "r2"].filter((r) => model.has(place(r, c)) && d.chance(0.4));
        input = { patch: { collections: { [c]: { fields: { [f]: text } } } }, ...(to.length ? { show: { [`${c}.${f}`]: to } } : {}) };
        after = () => { for (const r of to) model.get(place(r, c))!.fields.add(f); given += to.length; };
      } else if (pick === 2 && there.includes(f) && f !== "a") {
        input = { patch: { collections: { [c]: { fields: { [f]: null } } } } };
        after = () => { for (const r of ["r1", "r2"]) model.get(place(r, c))?.fields.delete(f); };
      } else if (pick === 3 && there.includes(f) && f !== "a" && there.length < names.length) {
        const to = names.find((n) => !there.includes(n))!;
        input = { rename: { [`${c}.${f}`]: to }, patch: {} };
        after = () => { for (const r of ["r1", "r2"]) { const m = model.get(place(r, c)); if (m?.fields.delete(f)) m.fields.add(to); } };
      } else if (pick === 4) {
        const [r, form] = [d.one(["r1", "r2"]), d.one(forms)];
        input = { patch: { roles: { [r]: { can: { [c]: null } } } } };
        s.do(owner, "apply", input);
        model.delete(place(r, c));
        input = { patch: { roles: { [r]: { can: { [c]: form } } } } };
        after = () => learn(r, c, form);
      } else continue;
      const before = now();
      s.do(owner, "apply", input);
      after();
      const bp = now();
      if (diff(before, bp).some((x) => x.careful)) asked++;
      assert.equal(writtenOut(bp), bp, "stored as it is read");
      for (const role of ["r1", "r2"]) for (const [col, { fields: all }] of Object.entries(bp.collections)) for (const name of Object.keys(all)) {
        const m = model.get(place(role, col));
        const sees = (["read", "create", "update"] as const).some((v) => { const g = grantOf(bp.roles![role], col, v); return g && (!g.fields || g.fields.includes(name)); });
        assert.equal(sees, !!m && (m.all || m.fields.has(name)), `seed ${seed}, step ${i}: ${role} and ${col}.${name}, after ${JSON.stringify(input)}`);
        if (!sees) hidden++;
      }
      assert.equal(readable(bp.roles!.r3!, c, Object.keys(bp.collections[c]!.fields)[0]!), "all");
    }
  }
  assert.ok(hidden > COUNT && given > COUNT / 2 && asked > 0, JSON.stringify({ hidden, given, asked }));
});

test("a collection made in the same change is given like a new field, but not to everybody outside", () => {
  const s = open(funeral());
  s.member("staff", "staff");
  inUse(s.workspace);
  const plan = (patch: Data) => s.do(banto, "plan", { patch }) as Data;
  const fields = { room: { type: "text" }, on: { type: "date" } };
  const give = (role: string, more: Data = {}) => ({ collections: { cleanings: { fields: { ...fields, ...more } } }, roles: { [role]: { can: { cleanings: true } } } });
  assert.equal(plan(give("staff")).needsApproval, false);
  assert.equal(plan(give("public")).needsApproval, true);
  // What it tells of something hidden still asks, whether by a field or by which records they get.
  const secret = { collections: { ...give("staff").collections, cases: { fields: { secret: text } } }, roles: { staff: { can: { cleanings: { read: true } } } } };
  assert.equal(plan(secret).needsApproval, false);
  const of = { of: { type: "ref", to: "gifts" } };
  const told = plan({ collections: { cleanings: { fields: { ...fields, ...of, sum: { type: "formula", expr: "of.sum" } } } }, roles: { staff: { can: { cleanings: { read: { fields: ["room", "sum"] } } } } } });
  assert.equal(told.needsApproval, true);
  assert.equal(plan({ ...give("staff", of), roles: { staff: { can: { cleanings: { read: { where: "of.sum > 3" } } } } } }).needsApproval, true);
  // One that was there before can hold something.
  s.do(owner, "apply", { patch: { collections: { cleanings: { fields } } } });
  s.do(owner, "apply", { patch: { collections: { cleanings: null } } });
  assert.equal(plan(give("staff")).needsApproval, true);
});

test("which records are one's own tells nobody anything, whatever field says so", () => {
  const s = open({ name: "x", collections: { drivers: { fields: { name: text, account: { type: "member" }, code: text, boss: { type: "member" }, team: { type: "member", multiple: true } } } }, roles: { driver: { can: { drivers: { read: { fields: ["name"] } } } } } });
  s.member("dan", "driver");
  inUse(s.workspace);
  const asks = (where: string) => s.do(banto, "plan", { patch: { collections: { tours: { fields: { driver: { type: "ref", to: "drivers" }, day: { type: "date" } } } }, roles: { driver: { can: { tours: { read: { where } } } } } } }).needsApproval as boolean;
  for (const where of ["driver.account == actor.id", "day != null and (driver.account == actor.id or has(driver.team, actor.id))", "not driver.boss==actor.id"]) assert.equal(asks(where), false, where);
  for (const where of ["driver.code == 'x'", "driver.account == actor.id or driver.code == 'x'", "driver.name & driver.code == actor.id", "driver.account == actor.id & driver.code", "driver.account == driver.boss", "driver.account != null"]) assert.equal(asks(where), true, where);
});

test("a new field that a confirmation goes by says that the records without it ask", () => {
  const s = open({ name: "x", collections: { jobs: { fields: { n: { type: "number" } } } }, actions: { bill: { on: "jobs", steps: [{ set: { n: 1 } }] } } });
  s.do(owner, "create", { collection: "jobs", data: { n: 2 } });
  const notes = (more: Data) => String(s.do(owner, "plan", { patch: { collections: { jobs: { fields: { odd: { type: "boolean", default: false } } } }, ...more } }).notes);
  assert.match(notes({ actions: { bill: { ask: "odd" } } }), /1 that exist are empty there.*actions\.bill\.ask goes by it/);
  assert.doesNotMatch(notes({}), /goes by it/);
});

test("why names what shows something hidden, not what else is new", () => {
  const s = open(funeral());
  s.member("clerk", "clerk");
  inUse(s.workspace);
  const { changes } = s.do(banto, "plan", { patch: { collections: { cases: { fields: { allergy: text, alert: { type: "formula", expr: "if(allergy != null, 'look', '')" } } } } }, show: { "cases.alert": ["clerk"] } }) as { changes: Data[] };
  assert.deepEqual(changes.filter((c) => c.careful).map((c) => c.path), ["collections.cases.fields.alert"]);
  const { notes } = s.do(banto, "plan", { patch: { collections: { cases: { fields: { room: text } } }, roles: { public: { can: { cases: { read: { fields: ["name", "room"] } } } } } } }) as { notes?: string[] };
  assert.ok(notes?.some((n) => n.startsWith("Everybody, without a key, can read cases.room")));
});

test("a remark added later does not take over what a record is called", () => {
  const s = open({
    name: "x",
    collections: {
      pets: { fields: { name: { ...text, required: true } } },
      stays: { fields: { pet: { type: "ref", to: "pets" }, nights: { type: "number" }, remark: text } },
      calls: { fields: { pet: { type: "ref", to: "pets" }, about: { ...text, required: true } } },
      codes: { fields: { code: text, pet: { type: "ref", to: "pets" } } },
    },
  });
  const pet = s.do(owner, "create", { collection: "pets", data: { name: "Koko" } }).record.id;
  const title = (collection: string, data: Data) => s.do(owner, "changes", { change: s.do(owner, "create", { collection, data }).change }).records[0].title;
  assert.deepEqual(
    [title("stays", { pet, remark: "often here" }), title("stays", { remark: "nobody" }), title("calls", { pet, about: "Lost" }), title("codes", { pet, code: "A1" })],
    ["Koko", "nobody", "Lost", "A1"]);
  // A meal of a stay goes by the pet as well, and whoever writes the blueprint can say better.
  s.do(owner, "apply", { patch: { collections: { meals: { fields: { stay: { type: "ref", to: "stays" }, n: { type: "number" } } }, orders: { title: "who", fields: { series: { type: "ref", to: "codes" }, who: text, pet: { type: "ref", to: "pets" } } } } } });
  const stay = s.do(owner, "create", { collection: "stays", data: { pet, remark: "often here" } }).record.id;
  const series = s.do(owner, "create", { collection: "codes", data: { code: "2027" } }).record.id;
  assert.deepEqual([title("meals", { stay, n: 1 }), title("orders", { series, who: "Lin", pet }), title("orders", { series, pet })], ["Koko", "Lin", "2027"]);
  s.do(owner, "apply", { patch: { collections: { orders: { title: "pet" } } } });
  assert.equal(title("orders", { series, who: "Lin", pet }), "Koko");
  for (const no of ["nothing", "nights"]) refuses("invalid", () => s.do(owner, "plan", { patch: { collections: { stays: { title: no } } } }));
});

test("a new name reaches every place that names the field by itself", () => {
  const s = open({
    name: "x",
    collections: {
      rooms: { fields: { name: text, total: { type: "rollup", from: "stays", via: "room", op: "sum", field: "beds" } } },
      shut: { fields: { first: { type: "date" }, last: { type: "date" } } },
      bills: { fields: { state: text }, lock: { when: "state == 'sent'", with: ["stays.bill"] } },
      stays: {
        title: "guest", sort: "-from,guest", index: [["guest", "-from"]], unique: [["guest", "from"], { fields: ["room", "guest"], message: "no" }],
        noOverlap: [{ by: ["room"], from: "from", to: "till", max: 3, amount: "beds", message: "full", closed: { in: "shut", from: "first", to: "last" } }],
        fields: { room: { type: "ref", to: "rooms" }, guest: text, from: { type: "date" }, till: { type: "date" }, beds: { type: "number" }, bill: { type: "ref", to: "bills" }, note: text },
        lock: { when: "note == 'done'", except: ["note"] },
      },
    },
    actions: { book: { input: { who: text }, steps: [{ create: "stays", set: { guest: "=input.who", beds: 1 } }, { find: "stays", where: "note == null", sort: "-guest", as: "one" }] } },
    roles: { staff: { can: { stays: { read: { fields: ["guest", "room"] } } } } },
  });
  // Every stored field but those that stand in an expression, all at once, and nothing of them is left.
  const names = ["stays.room", "stays.guest", "stays.from", "stays.till", "stays.beds", "stays.bill", "shut.first", "shut.last"];
  s.do(owner, "apply", { rename: Object.fromEntries(names.map((n) => [n, `${n.split(".")[1]}New`])) });
  const { collections, actions, roles } = s.do(owner, "blueprint").blueprint;
  const left = JSON.stringify([Object.values(collections).map((c) => ({ ...(c as Data), noOverlap: null })), actions.book.steps, roles]).match(/\b(room|guest|till|beds|bill)\b/g);
  assert.equal(left, null);
  assert.deepEqual(collections.stays.noOverlap[0], { by: ["roomNew"], from: "fromNew", to: "tillNew", max: 3, amount: "bedsNew", message: "full", closed: { in: "shut", from: "firstNew", to: "lastNew" } });
  assert.deepEqual([collections.stays.sort, collections.stays.title, collections.bills.lock.with], ["-fromNew,guestNew", "guestNew", ["stays.billNew"]]);
  s.do(owner, "book", { who: "Lin" });
  assert.equal(s.do(owner, "find", { collection: "stays" }).records[0].guestNew, "Lin");
});
