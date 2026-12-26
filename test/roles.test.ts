import assert from "node:assert/strict";
import { test } from "node:test";
import { ObantoError } from "../src/errors.ts";
import type { Actor, Data } from "../src/types.ts";
import { Workspace } from "../src/workspace.ts";
import { dice } from "./dice.ts";
import { banto, inUse, open, owner, refuses } from "./helpers.ts";

/**
 * Somebody with several roles. In made-up workspaces they see of every record what any one of their roles shows of that record, and nothing else: what they
 * ask is asked again of a second workspace that holds only that, where nothing is hidden, and the answers have to be the same. And they change what one of
 * their roles alone may change. ROLES=2000 runs more, FROM starts at a seed.
 */
const COUNT = Number(process.env.ROLES ?? 24);
const FROM = Number(process.env.FROM ?? 1);
const NUMBERS = ["a", "b", "c"];
const COMPUTED = ["d", "e"];
const FIELDS = [...NUMBERS, "word", "team", "up", ...COMPUTED];

function made(seed: number) {
  const { upTo, one, chance } = dice(seed);
  const some = <T>(list: readonly T[], p = 0.5) => list.filter(() => chance(p));
  const where = () => one(["a > 2", "b < 3", "team == actor.id", "has(team, actor.id)", "up.a > 1", "empty(c)", "word == 'red'", "d > 4"]);
  const right = (fields: string[]) => ({ ...(chance(0.7) ? { where: where().replace("team ==", "c > 1 and word !=") } : {}), ...(chance(0.8) ? { fields: some(fields).length ? some(fields, 0.6) : ["a"] } : {}) });
  const full = (r: Data) => ({ ...r, ...(Array.isArray(r.fields) && !r.fields.length ? { fields: ["a"] } : {}) });
  const stored = FIELDS.filter((f) => !COMPUTED.includes(f));
  const role = (): Data => ({
    can: Object.fromEntries(["things", "others"].filter((c) => c === "things" || chance(0.7)).map((c) => [c, {
      ...(chance(0.9) ? { read: full(right(FIELDS)) } : {}),
      ...(chance(0.7) ? { update: { ...full(right(stored)), ...(chance(0.3) ? { ask: chance(0.5) ? true : "a > 3" } : {}) } } : {}),
      ...(chance(0.5) ? { create: full(right(stored)) } : {}),
      ...(chance(0.4) ? { delete: chance(0.5) ? true : { where: where().replace("team ==", "c > 1 and word !=") } } : {}),
    }])),
    run: some(["raise", "mark"]).reduce((all, name) => ({ ...all, [name]: chance(0.5) ? true : { where: "a > 2", ...(chance(0.5) ? { ask: true } : {}) } }), {}),
  });
  const fields = (to: string) => ({
    a: { type: "number" }, b: { type: "number" }, c: { type: "number" }, word: { type: "text" }, team: { type: "member", multiple: true }, up: { type: "ref", to },
    d: { type: "formula", expr: "a + b" }, e: { type: "rollup", from: to, via: "up", op: one(["count", "sum"]), field: "b" },
  });
  const collections: Data = { things: { fields: fields("others") }, others: { fields: fields("things") } };
  for (const c of Object.values(collections) as { fields: { e: Data } }[]) if (c.fields.e.op === "count") delete c.fields.e.field;
  const roles = Object.fromEntries(["r0", "r1", "r2"].map((r) => [r, role()]));
  const actions = { raise: { on: "things", steps: [{ set: { a: "=a + 1" } }] }, mark: { on: "things", input: { word: { type: "text" } }, steps: [{ set: { word: "=input.word" } }] } };
  return { upTo, one, chance, some, blueprint: { name: "x", collections, roles, actions } };
}

const PLAIN = (to: string) => ({ a: { type: "number" }, b: { type: "number" }, c: { type: "number" }, word: { type: "text" }, team: { type: "member", multiple: true }, up: { type: "ref", to }, d: { type: "number" }, e: { type: "number" }, ghost: { type: "boolean" } });

test("somebody with several roles sees what one of them shows, record by record, and changes what one of them may change", () => {
  let [compared, gated, allowed, asked] = [0, 0, 0, 0];
  for (let seed = FROM; seed < FROM + COUNT; seed++) {
    const { upTo, one, chance, some, blueprint } = made(seed);
    const s = open(blueprint);
    for (const id of ["me", "ann", "ben"]) s.member(id, "r0");
    const held = some(["r0", "r1", "r2"], 0.75);
    if (held.length < 2) held.splice(0, 9, "r1", "r2");
    s.do(owner, "save_member", { id: "me", name: "me", roles: held });
    const me: Actor = { id: "me", name: "me", role: held[0]!, roles: held, kind: "person" };
    const singles = held.map((role): Actor => ({ id: "me", name: "me", role, kind: "person" }));
    const ids: Record<string, string[]> = { things: [], others: [] };
    const values = (c: string, p = 0.8): Data => ({
      ...Object.fromEntries(NUMBERS.filter(() => chance(p)).map((n) => [n, upTo(6)])), ...(chance(p) ? { word: one(["red", "green", "blue"]) } : {}), ...(chance(p) ? { team: some(["me", "ann", "ben"]) } : {}),
      ...(chance(p) && ids[c === "things" ? "others" : "things"]!.length ? { up: one(ids[c === "things" ? "others" : "things"]!) } : {}),
    });
    for (let i = 0; i < 24; i++) {
      const c = one(["things", "others"]);
      ids[c]!.push(s.do(owner, "create", { collection: c, data: values(c) }).record.id);
    }
    const trying = (who: Actor, op: string, input: Data): { code: string; answer: any } => {
      try {
        const answer = s.do(who, op, input);
        return { code: answer.state === "waiting" ? "waiting" : "ok", answer };
      } catch (e) {
        if (!(e instanceof ObantoError)) throw e;
        return { code: e.code, answer: null };
      }
    };
    const about = (more: unknown) => `seed ${seed}: ${JSON.stringify(more)} with ${JSON.stringify(held.map((r) => (blueprint.roles as Data)[r]))}`;

    // What each role shows of each record, laid over one another.
    const twin = open({ name: "twin", collections: { things: { fields: PLAIN("others") }, others: { fields: PLAIN("things") } } });
    for (const id of ["me", "ann", "ben"]) twin.do(owner, "save_member", { id, name: id, role: "owner" });
    const shown: Record<string, Map<string, Data>> = { things: new Map(), others: new Map() };
    const twins = new Map<string, string>();
    for (const c of ["things", "others"]) {
      const views = singles.map((who) => trying(who, "find", { collection: c, limit: 100 }).answer?.records as Data[] | undefined);
      if (views.every((v) => !v)) continue;
      for (const id of ids[c]!) {
        const parts = views.flatMap((v) => v?.filter((r) => r.id === id) ?? []);
        if (parts.length) shown[c]!.set(id, Object.assign({}, ...parts));
        if (parts.length > 1 || (parts.length === 1 && views.filter(Boolean).length > 1)) gated++;
      }
    }
    for (const c of ["things", "others"]) for (const id of ids[c]!) {
      const view = shown[c]!.get(id);
      const { a, b, c: third, word, team, d, e } = view ?? {};
      const keep = Object.fromEntries(Object.entries({ a, b, c: third, word, team, d, e }).filter(([, v]) => v !== undefined));
      twins.set(id, twin.do(owner, "create", { collection: c, data: { ...keep, ghost: !view } }).record.id);
    }
    for (const c of ["things", "others"]) for (const [id, view] of shown[c]!) if (view.up) twin.do(owner, "update", { collection: c, id: twins.get(id), data: { up: twins.get(String(view.up)) } });
    const back = new Map([...twins].map(([a, b]) => [b, a]));

    for (const c of ["things", "others"]) {
      const reads = shown[c]!.size || singles.some((who) => trying(who, "find", { collection: c, limit: 1 }).code === "ok");
      if (!reads) {
        assert.ok(["forbidden", "not_found"].includes(trying(me, "find", { collection: c }).code), about(c));
        continue;
      }
      const seen = trying(me, "find", { collection: c, limit: 100 }).answer.records as Data[];
      const clean = (r: Data) => Object.fromEntries(Object.entries(r).sort(([a], [b]) => (a < b ? -1 : 1)));
      assert.deepEqual(new Map(seen.map((r) => [r.id, clean(r)])), new Map([...shown[c]!].map(([id, r]) => [id, clean(r)])), about(c));
      for (const [id, r] of shown[c]!) assert.deepEqual(clean(s.do(me, "get", { collection: c, id }).record), clean(r), about(id));
      // Names of fields that no role shows are refused, so only what is shown somewhere is asked about.
      const names = FIELDS.filter((f) => trying(me, "find", { collection: c, fields: [f], limit: 1 }).code === "ok");
      const plain = names.filter((f) => ["a", "b", "c", "d", "e"].includes(f));
      const far = names.includes("up") ? ["a", "b", "d"].filter((f) => trying(me, "find", { collection: c, where: `up.${f} == 1`, limit: 1 }).code === "ok").map((f) => `up.${f}`) : [];
      const term = () => {
        const x = [...plain, ...far];
        const kinds = [
          ...(x.length ? [() => `${one(x)} ${one(["==", "!=", "<", ">="])} ${upTo(7)}`, () => `empty(${one(x)})`, () => `${one(x)} ${one(["==", "<", "!="])} ${one(x)}`, () => `if(${one(x)} > 2, ${one(x)}, 1) > 1`] : []),
          ...(names.includes("word") ? [() => `word ${one(["==", "!="])} 'red'`, () => "empty(word)", () => "contains(word, 'e')"] : []),
          ...(names.includes("team") ? [() => `has(team, '${one(["me", "ann"])}')`, () => "empty(team)"] : []),
          ...(names.includes("up") ? [() => "empty(up)"] : []),
        ];
        return kinds.length ? one(kinds)() : null;
      };
      for (let i = 0; i < 12; i++) {
        const [first, second] = [term(), term()];
        const condition = first && second ? one([first, `${first} and ${second}`, `${first} or ${second}`, `not (${first})`]) : undefined;
        const search = names.includes("word") && chance(0.2) ? one(["re", "gre", "blue"]) : undefined;
        const ask = { collection: c, ...(condition ? { where: condition } : {}), ...(search ? { search } : {}) };
        const same = { ...ask, where: condition ? `(${condition}) and ghost == false` : "ghost == false" };
        compared++;
        const sort = plain.length && chance(0.7) ? `${chance(0.5) ? "-" : ""}${one(plain)}` : undefined;
        const all: Data[] = [];
        let cursor: string | undefined;
        do {
          const page = s.do(me, "find", { ...ask, ...(sort ? { sort } : {}), limit: 5, ...(cursor ? { cursor } : {}) });
          all.push(...page.records);
          cursor = page.next ?? undefined;
        } while (cursor);
        const should = twin.do(owner, "find", { ...same, limit: 100 }).records as Data[];
        assert.deepEqual(all.map((r) => r.id).sort(), should.map((r) => back.get(String(r.id))).sort(), about({ ask, sort }));
        if (sort) {
          const key = all.map((r) => (r[sort.replace("-", "")] as number | null | undefined) ?? -Infinity);
          assert.deepEqual(key, [...key].sort((a, b) => (sort[0] === "-" ? b - a : a - b) || 0), about({ ask, sort }));
        }
        const group = some([...names.filter((f) => f !== "team"), ...far], 0.3).slice(0, 2);
        const measures = { n: "count()", ...(plain.length ? { sum: `sum(${one(plain)})`, top: `max(${one(plain)})` } : {}) };
        const rows = (found: Data[], map: (v: unknown) => unknown) => found.map((r) => JSON.stringify(Object.entries(r).map(([k, v]) => [k, k === "up" ? map(v) : v]).sort())).sort();
        if (search) continue;
        const summed = { ...(group.length ? { group } : {}), measures };
        assert.deepEqual(rows(s.do(me, "summarize", { ...ask, ...summed }).rows, (v) => v), rows(twin.do(owner, "summarize", { ...same, ...summed }).rows, (v) => (v ? back.get(String(v)) : v)), about({ ask, summed }));
      }
    }

    // A change goes through when one of the roles alone lets it through.
    for (let i = 0; i < 25; i++) {
      const c = one(["things", "others"]);
      const data = some(["a", "b", "c", "word", "team"], 0.35).reduce((d, n) => ({ ...d, [n]: n === "word" ? one(["red", "blue"]) : n === "team" ? some(["me", "ann"]) : upTo(6) }), {});
      const [op, input] = one([
        () => ["update", { collection: c, id: one(ids[c]!), data }], () => ["update", { collection: c, id: one(ids[c]!), data }], () => ["create", { collection: c, data }],
        () => ["delete", { collection: c, id: one(ids[c]!) }], () => ["raise", { id: one(ids.things!) }], () => ["mark", { id: one(ids.things!), word: "red" }],
      ] as (() => [string, Data])[])();
      const attempt = (who: Actor) => {
        const stop = {};
        let code = "";
        try {
          s.db.tx(() => { code = trying(who, op, input).code; throw stop; });
        } catch (e) { if (e !== stop) throw e; }
        return code;
      };
      const each = singles.map(attempt);
      const expected = each.includes("ok") ? "ok" : each.includes("waiting") ? "waiting" : "no";
      const code = attempt(me);
      if (expected === "ok") allowed++;
      if (expected === "waiting") asked++;
      assert.equal(["ok", "waiting"].includes(code) ? code : "no", expected, `${about({ op, input })}: ${each.join(", ")}, together ${code}`);
    }
  }
  assert.ok(compared > COUNT && gated > COUNT && allowed > COUNT && asked > COUNT / 10, JSON.stringify({ compared, gated, allowed, asked }));
});

const firm = (): Data => ({
  name: "Firm",
  collections: {
    orders: { fields: { title: { type: "text" }, amount: { type: "number" }, cost: { type: "number" }, by: { type: "member" }, team: { type: "member", multiple: true } } },
    accidents: { fields: { what: { type: "text" }, watch: { type: "member", multiple: true }, state: { type: "text", default: "new" } } },
  },
  actions: {
    discount: { on: "orders", input: { to: { type: "number" } }, ask: true, approver: "=target.team", steps: [{ set: { amount: "=input.to" } }] },
    close: { on: "accidents", ask: true, approver: "safety", steps: [{ set: { state: "closed" } }] },
    report: { on: "accidents", steps: [{ tell: "safety", title: "='Accident: ' & target.what" }] },
    warn: { on: "accidents", steps: [{ tell: "=target.watch", title: "Look" }] },
  },
  roles: {
    sales: { label: "Sales", limit: "100/hour", can: { orders: { read: { where: "by == actor.id" }, create: true, update: { where: "by == actor.id", fields: ["title", "amount"] } }, accidents: { create: true } }, run: { discount: true, report: true, warn: true, close: true } },
    safety: { label: "Safety committee", can: { accidents: true }, undo: true, journal: true },
    books: { limit: "5/hour", can: { orders: { read: { fields: ["amount", "cost"] } } } },
    drivers: { label: "Drivers" },
  },
});

test("a member takes several roles, and one role again replaces them", () => {
  const s = open(firm());
  const save = (input: Data) => s.do(owner, "save_member", input).member;
  assert.deepEqual(save({ id: "ann", name: "Ann", roles: ["sales", "safety"] }), { id: "ann", name: "Ann", role: "sales", roles: ["sales", "safety"], kind: "person", disabled: false });
  assert.deepEqual(save({ id: "ann", name: "Anna" }).roles, ["sales", "safety"]);
  const ann = s.workspace.people.member("ann")!;
  assert.deepEqual([ann.role, ann.roles, s.do(ann, "describe").you.roles], ["sales", ["sales", "safety"], ["sales", "safety"]]);
  assert.deepEqual(s.do(owner, "members").members.find((m: Data) => m.id === "ann").roles, ["sales", "safety"]);
  assert.deepEqual(save({ id: "ann", role: "sales" }), { id: "ann", name: "Anna", role: "sales", kind: "person", disabled: false });
  assert.equal(s.workspace.people.member("ann")!.roles, undefined);
  assert.equal(save({ id: "ann", roles: ["safety", "safety"] }).roles, undefined);
  for (const no of [{ role: "sales", roles: ["safety"] }, { roles: [] }, { roles: ["sales", "nobody"] }, { roles: ["owner", "banto"] }]) refuses("invalid", () => save({ id: "ann", ...no }));
  assert.equal(s.workspace.people.member("ann")!.role, "safety");
  // The owner can be in a group too, and is the owner first of all.
  assert.deepEqual(save({ id: "owner", roles: ["safety", "owner"] }).roles, ["owner", "safety"]);
  refuses("refused", () => save({ id: "owner", roles: ["safety", "sales"] }));
  const [one, two] = s.do(owner, "invite", { people: [{ member: "ben", name: "Ben", roles: ["sales", "drivers"] }, { member: "kim", name: "Kim", role: "sales" }] }).people;
  assert.ok(one.key && two.key);
  assert.deepEqual([s.workspace.people.member("ben")!.roles, s.workspace.people.member("kim")!.roles], [["sales", "drivers"], undefined]);
  // Giving somebody a role asks for approval as before, and the person sees every one of them.
  inUse(s.workspace);
  const asked = s.do(banto, "save_member", { id: "kim", roles: ["sales", "safety"] });
  assert.equal(asked.state, "waiting");
  assert.ok(JSON.stringify(s.do(owner, "changes", { change: asked.change })).includes("safety"));
  s.do(owner, "decide", { change: asked.change, approve: true });
  assert.deepEqual(s.workspace.people.member("kim")!.roles, ["sales", "safety"]);
});

test("what several roles allow is told and counted together", () => {
  const s = open(firm());
  const on = (roles: string[], id = "ann"): Actor => (s.do(owner, "save_member", { id, name: id, roles }), s.workspace.people.member(id)!);
  const ann = on(["sales", "books"]);
  const { collections, notes } = s.do(ann, "describe");
  assert.deepEqual(collections.orders.can.read.length, 2);
  assert.ok(notes.some((n: string) => n.startsWith("You have several roles")));
  assert.ok(!s.do(on(["sales"], "kim"), "describe").notes.some((n: string) => n.startsWith("You have several roles")));
  const mine = s.do(ann, "create", { collection: "orders", data: { title: "mine", amount: 5, by: "ann" } }).record;
  const other = s.do(owner, "create", { collection: "orders", data: { title: "theirs", amount: 7, cost: 3, by: "kim" } }).record.id;
  // What a record does not show is missing there, not empty.
  assert.deepEqual(s.do(ann, "find", { collection: "orders", sort: "amount" }).records.map((r: Data) => ["title", "amount", "cost", "team"].filter((f) => f in r)), [["title", "amount", "cost", "team"], ["amount", "cost"]]);
  // Reading comes from one role and writing from another. The change has to be right for the one that writes.
  assert.ok("cost" in mine);
  refuses("forbidden", () => s.do(ann, "update", { collection: "orders", id: other, data: { amount: 1 } }));
  refuses("forbidden", () => s.do(ann, "update", { collection: "orders", id: mine.id, data: { cost: 1 } }));
  s.do(ann, "update", { collection: "orders", id: mine.id, data: { amount: 6 } });
  // The tightest limit holds, or another role would be a way around it.
  s.do(ann, "update", { collection: "orders", id: mine.id, data: { amount: 7 } });
  refuses("too_many", () => s.do(ann, "update", { collection: "orders", id: mine.id, data: { amount: 8 } }));
  // Any of their roles lets them into an app.
  s.do(owner, "apply", { patch: { apps: { board: { returns: ["https://board.example/back"], roles: ["books"] } } } });
  assert.deepEqual([ann, on(["sales"], "kim")].map((who) => s.workspace.people.mayEnter(who, "board")), [true, false]);
  // A condition can ask for a role.
  s.do(owner, "apply", { patch: { roles: { drivers: { can: { orders: { read: { where: "has(actor.roles, 'safety')" } } } } } } });
  assert.deepEqual([["drivers"], ["drivers", "safety"]].map((roles) => s.do(on(roles, "max"), "find", { collection: "orders" }).records.length), [0, 2]);
});

test("one of several people is enough to approve", () => {
  const s = open(firm());
  inUse(s.workspace);
  const on = (id: string, ...roles: string[]): Actor => (s.do(owner, "save_member", { id, name: id, roles }), s.workspace.people.member(id)!);
  const [ann, ben, kim, max] = [on("ann", "sales"), on("ben", "drivers"), on("kim", "sales", "safety"), on("max", "drivers")];
  const order = (team: string[]) => s.do(owner, "create", { collection: "orders", data: { amount: 9, by: "ann", team } }).record.id;
  const asked = s.do(ann, "discount", { id: order(["ben", "kim", "ann"]), to: 5 });
  assert.deepEqual([asked.state, asked.approvers, asked.approver], ["waiting", ["ben", "kim"], undefined]);
  const decides = (who: Actor, change: string) => (s.do(who, "changes", { state: "waiting" }).changes as Data[]).some((c) => c.change === change && c.youCanDecide);
  assert.deepEqual([ann, ben, kim, max, owner].map((who) => decides(who, asked.change)), [false, true, true, false, true]);
  refuses("not_found", () => s.do(max, "decide", { change: asked.change, approve: true }));
  assert.equal(s.do(ben, "decide", { change: asked.change, approve: true }).state, "done");
  refuses("conflict", () => s.do(kim, "decide", { change: asked.change, approve: false }));
  // With nobody but the one who asks, the owner is left. With one more it is that one.
  assert.equal(s.do(ann, "discount", { id: order(["ann"]), to: 5 }).approver, "owner");
  assert.equal(s.do(ann, "discount", { id: order(["ann", "max"]), to: 5 }).approver, "max");
  // A group is a role somebody has beside their own.
  const accident = s.do(owner, "create", { collection: "accidents", data: { what: "ladder" } }).record.id;
  const close = s.do(on("eva", "sales", "safety"), "close", { id: accident });
  assert.equal(close.approver, "safety");
  assert.deepEqual([ann, kim, owner].map((who) => decides(who, close.change)), [false, true, true]);
  // Two reasons with an approver each go to whoever is named in both.
  const both = s.do(ann, "prepare", { name: "both", steps: [{ op: "discount", id: order(["ben", "kim"]), to: 1 }, { op: "discount", id: order(["kim", "max"]), to: 2 }] });
  const sent = s.do(ann, "release", { change: both.change });
  assert.deepEqual([sent.state, sent.approver], ["waiting", "kim"]);
  assert.deepEqual([ben, kim, max].map((who) => decides(who, sent.change)), [false, true, false]);
});

test("a notice reaches each person once, whichever of their roles it is for", () => {
  const s = open(firm());
  const on = (id: string, ...roles: string[]): Actor => (s.do(owner, "save_member", { id, name: id, roles }), s.workspace.people.member(id)!);
  const ann = on("ann", "sales");
  on("ben", "safety", "sales"), on("kim", "drivers", "safety"), on("max", "drivers");
  const id = s.do(owner, "create", { collection: "accidents", data: { what: "ladder", watch: ["ann", "max", "kim"] } }).record.id;
  const told = () => s.db.all("SELECT member FROM notices ORDER BY member").map((r) => r.member);
  s.do(ann, "report", { id });
  assert.deepEqual(told(), ["ben", "kim"]);
  s.db.all("DELETE FROM notices");
  s.do(ann, "warn", { id });
  assert.deepEqual(told(), ["ann", "kim", "max"]);
});

test("two rights that belong together come from one role", () => {
  const s = open(firm());
  const on = (id: string, ...roles: string[]): Actor => (s.do(owner, "save_member", { id, name: id, roles }), s.workspace.people.member(id)!);
  const [ann, ben] = [on("ann", "sales", "safety"), on("ben", "sales")];
  const order = s.do(ann, "create", { collection: "orders", data: { title: "a", amount: 1, by: "ann" } });
  const accident = s.do(ben, "create", { collection: "accidents", data: { what: "ladder" } });
  const changes = (who: Actor) => (s.do(who, "changes", { state: "done" }).changes as Data[]).map((c) => c.change);
  // The journal of safety is about accidents. Of orders they see what they did themselves.
  const theirs = s.do(owner, "create", { collection: "orders", data: { title: "b", amount: 1, by: "ann" }, reason: "quietly" });
  assert.deepEqual([order, accident, theirs].map((c) => changes(ann).includes(c.change)), [true, true, false]);
  assert.deepEqual([order, accident, theirs].map((c) => changes(ben).includes(c.change)), [false, false, false]);
  assert.ok(!JSON.stringify(s.do(ann, "catch_up")).includes("quietly"));
  assert.ok(s.do(ann, "history", { collection: "orders", id: order.record.id }).versions.length);
  // Undoing belongs to safety, and so to what safety may do.
  refuses("forbidden", () => s.do(ann, "undo", { change: order.change }));
  const mine = s.do(ann, "create", { collection: "accidents", data: { what: "stairs" } });
  assert.ok(s.do(ann, "undo", { change: mine.change }).change);
  // Nor a field that only the other role writes.
  s.do(owner, "apply", { patch: { roles: { safety: { can: { orders: { update: { fields: ["title"] } } } } } } });
  const [title, amount] = [{ title: "c" }, { amount: 2 }].map((data) => s.do(ann, "update", { collection: "orders", id: order.record.id, data }).change);
  refuses("forbidden", () => s.do(ann, "undo", { change: amount }));
  assert.ok(s.do(ann, "undo", { change: title }).change);
});

test("what somebody with several roles prepared is for others with as many", () => {
  const s = open(firm());
  const on = (id: string, ...roles: string[]): Actor => ({ ...(s.do(owner, "save_member", { id, name: id, roles }), s.workspace.people.member(id)!), connection: id });
  const [ann, ben, kim] = [on("ann", "sales", "safety"), on("ben", "sales"), on("kim", "safety", "drivers", "sales")];
  const { change } = s.do(ann, "prepare", { name: "set", steps: [{ op: "create", collection: "accidents", data: { what: "x" } }] });
  const sees = (who: Actor) => (s.do(who, "changes", { state: "prepared" }).changes as Data[]).some((c) => c.change === change);
  assert.deepEqual([ann, ben, kim].map(sees), [true, false, true]);
  const plain = s.do(ben, "prepare", { name: "plain", steps: [{ op: "create", collection: "accidents", data: { what: "y" } }] }).change;
  assert.ok((s.do(ann, "changes", { state: "prepared" }).changes as Data[]).some((c) => c.change === plain));
  // The owner looks as that person, with all they have.
  const seen = s.do(owner, "describe", { as: "ann" });
  assert.deepEqual([seen.you.roles, Object.keys(seen.collections)], [["sales", "safety"], ["orders", "accidents"]]);
});

test("text that looks like a list names nobody, and stops nothing", () => {
  const s = open({ name: "t", collections: { notes: { fields: { to: { type: "text" } } } },
    actions: { pay: { on: "notes", ask: true, approver: "=target.to", steps: [{ set: { to: "x" } }] }, warn: { on: "notes", steps: [{ tell: "=target.to", title: "hi" }] } },
    roles: { clerk: { can: { notes: true }, run: { pay: true, warn: true } } } });
  s.do(owner, "save_member", { id: "ann", role: "clerk" });
  const ann = s.workspace.people.member("ann")!;
  for (const to of ["[urgent] ann", "[1, null]", "[]"]) {
    const { id } = s.do(owner, "create", { collection: "notes", data: { to } }).record;
    assert.equal(s.do(ann, "pay", { id }).approver, "owner", to);
    assert.equal(s.do(ann, "warn", { id }).done, "warn", to);
  }
  assert.equal(s.db.all("SELECT * FROM notices").length, 0);
});

test("what was written while a field took one value counts as one of several, until it is written anew", () => {
  const s = open({ name: "t", collections: {
    teams: { fields: { lead: { type: "member" }, kind: { type: "select", options: ["a", "b"] } } },
    jobs: { fields: { team: { type: "ref", to: "teams" }, n: { type: "number" } } } },
    roles: { some: { can: { teams: { read: { where: "has(lead, actor.id)", fields: ["lead"] } } } }, all: { can: { teams: { read: { fields: ["kind"] } } } }, both: { can: { teams: "read", jobs: { read: { where: "has(team.lead, actor.id)" } } } } } });
  const save = (id: string, ...roles: string[]): Actor => (s.do(owner, "save_member", { id, name: id, roles }), s.workspace.people.member(id)!);
  const [ann, ben, kim] = [save("ann", "some"), save("ben", "some", "all"), save("kim", "both", "some")];
  for (const lead of ["ann", "ben", "kim", null]) {
    const { id } = s.do(owner, "create", { collection: "teams", data: { lead, kind: "a" } }).record;
    s.do(owner, "create", { collection: "jobs", data: { team: id, n: 1 } });
  }
  s.do(owner, "apply", { patch: { collections: { teams: { fields: { lead: { multiple: true }, kind: { multiple: true } } } } } });
  s.do(owner, "create", { collection: "teams", data: { lead: ["ann", "ben"], kind: ["a", "b"] } });
  const groups = (who: Actor, by: string) => Object.fromEntries((s.do(who, "summarize", { collection: "teams", group: [by], measures: { n: "count()" } }).rows as Data[]).map((r) => [String(r[by]), r.n]));
  assert.deepEqual(groups(owner, "lead"), { null: 1, ann: 2, ben: 2, kim: 1 });
  assert.deepEqual(groups(owner, "kind"), { a: 5, b: 1 });
  assert.deepEqual(groups(ben, "lead"), { null: 3, ann: 1, ben: 2 });
  const count = (who: Actor, collection: string, where?: string) => s.do(who, "find", { collection, ...(where ? { where } : {}) }).records.length;
  assert.deepEqual([count(ann, "teams"), count(ben, "teams"), count(ben, "teams", "has(lead, 'ben')"), count(kim, "jobs"), count(owner, "jobs", "has(team.lead, 'ann')")], [2, 5, 2, 1, 1]);
});

test("a role given by an earlier version, which knows only one, takes the place of all", () => {
  const s = open(firm());
  s.do(owner, "save_member", { id: "ann", roles: ["sales", "safety"] });
  s.do(owner, "save_member", { id: "ben", roles: ["sales", "safety"] });
  s.db.all("UPDATE members SET role = 'drivers' WHERE id = 'ann'");
  const again = new Workspace(s.db);
  assert.deepEqual([again.people.member("ann")!, again.people.member("ben")!].map((m) => [m.role, m.roles]), [["drivers", undefined], ["sales", ["sales", "safety"]]]);
});
