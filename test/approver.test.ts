import assert from "node:assert/strict";
import { test } from "node:test";
import type { Data } from "../src/types.ts";
import { banto, inUse, open, owner, refuses } from "./helpers.ts";

const company = () => {
  const t = open({
    name: "x",
    collections: {
      teams: { fields: { name: { type: "text" }, head: { type: "member" } } },
      staff: { fields: { account: { type: "member", unique: true }, team: { type: "ref", to: "teams" } } },
      claims: { fields: { n: { type: "number" }, by: { type: "ref", to: "staff", locked: true }, state: { type: "text", default: "new", locked: true } }, ask: { delete: true }, approver: "=by.team.head" },
      log: { fields: { n: { type: "number" } }, ask: { create: "n > 500" } },
    },
    actions: {
      file: { input: { n: { type: "number" }, by: { type: "ref", to: "staff" } }, steps: [{ create: "claims", as: "it", set: { n: "=input.n", by: "=input.by" } }] },
      settle: { on: "claims", ask: true, approver: "=by.team.head", steps: [{ set: { state: "paid" } }, { create: "log", set: { n: "=target.n" } }] },
      close: { on: "claims", ask: true, approver: "books", steps: [{ set: { state: "closed" } }] },
    },
    roles: {
      staff: { can: { claims: { read: true, delete: true } }, run: { settle: true, close: true } },
      head: { can: { claims: { read: true } }, run: { settle: true }, approve: true },
      books: { can: { claims: "read" } },
    },
  } as Data);
  inUse(t.workspace);
  return t;
};

test("a request goes to the one person it names, and nobody else but the owner", () => {
  const { do: run, member } = company();
  const [ann, ben, sato, ito, kei] = [member("ann", "staff"), member("ben", "staff"), member("sato", "head"), member("ito", "head"), member("kei", "books")];
  const team = (head: string | null) => run(owner, "create", { collection: "teams", data: { head } }).record.id as string;
  const [a, b, none] = [team("sato"), team("ito"), team(null)];
  const person = (account: string, of: string) => run(owner, "create", { collection: "staff", data: { account, team: of } }).record.id as string;
  const staff: Record<string, string> = { ann: person("ann", a), ben: person("ben", b), sato: person("sato", a), kei: person("kei", none) };
  const claim = (by: string, n = 5) => run(owner, "file", { n, by: staff[by] }).made.it.id as string;
  const waiting = (who: typeof ann) => run(who, "asks").asks.filter((x: Data) => x.youCanDecide).map((x: Data) => x.id);

  // The head of the one who asks, not the other head, although their role may approve anything.
  const one = run(ann, "settle", { id: claim("ann") }).asked;
  assert.equal(one.approver, "sato");
  assert.deepEqual([ann, ben, sato, ito, kei, owner].map((who) => waiting(who).includes(one.id)), [false, false, true, false, false, true]);
  refuses("not_found", () => run(ito, "decide", { id: one.id, approve: true }));
  refuses("forbidden", () => run(ann, "decide", { id: one.id, approve: true }));
  assert.equal(run(sato, "decide", { id: one.id, approve: true }).state, "approved");

  // Nobody approves their own, neither at once nor later, nor through their AI. Then only the owner is left. So where nobody is named, or they left.
  for (const [who, id] of [[sato, claim("sato")], [{ ...sato, kind: "agent" as const }, claim("sato", 6)], [ben, claim("kei")]] as const) {
    const { asked } = run(who, "settle", { id });
    assert.equal(asked.approver, "owner");
    for (const other of [sato, ito, kei]) assert.throws(() => run(other, "decide", { id: asked.id, approve: true }), /You cannot decide|There is no request/);
    assert.equal(run(owner, "decide", { id: asked.id, approve: true }).state, "approved");
  }
  run(owner, "save_member", { id: "ito", disabled: true });
  assert.equal(run(ben, "settle", { id: claim("ben") }).asked.approver, "owner");

  // A role, with no right to approve of its own. A collection, whichever way the record goes.
  const two = run(ann, "close", { id: claim("ann", 7) }).asked;
  assert.equal(run(kei, "decide", { id: two.id, approve: false }).state, "declined");
  const mine = claim("ann", 8);
  const three = run(ann, "delete", { collection: "claims", id: mine }).asked;
  assert.equal(three.approver, "sato");
  assert.equal(run(sato, "decide", { id: three.id, approve: true }).state, "approved");
  // Several with different heads are for the owner alone.
  assert.equal(run(ann, "delete", { collection: "claims", ids: [claim("ann", 9), claim("kei", 9)] }).asked.approver, "owner");

  // Another reason in the same request keeps its own way: here the role says who.
  const big = run(ann, "settle", { id: claim("ann", 900) }).asked;
  assert.equal(big.why.length, 2);
  assert.equal(run(sato, "decide", { id: big.id, approve: true }).state, "approved");
  run(owner, "apply", { patch: { roles: { head: { approve: null } } } });
  const more = run(ann, "settle", { id: claim("ann", 901) }).asked;
  refuses("not_found", () => run(sato, "decide", { id: more.id, approve: true }));
  // The owner needs nobody.
  assert.equal(run(owner, "settle", { id: claim("ann", 10) }).asked, undefined);
});

test("who may approve does not change without a person, and choosing one's own approver is pointed out", () => {
  const t = company();
  const asks = (patch: Data) => t.do(banto, "plan", { patch }).needsApproval ?? false;
  t.member("sato", "head");
  assert.equal(asks({ actions: { settle: { approver: "sato" } } }), true);
  assert.equal(asks({ actions: { settle: { approver: null } } }), true);
  assert.equal(asks({ collections: { claims: { approver: "=by.account" } } }), true);
  assert.equal(asks({ actions: { fresh: { on: "claims", ask: true, approver: "sato", steps: [{ set: { state: "x" } }] } } }), true);
  assert.equal(asks({ collections: { more: { fields: { n: { type: "number" } }, ask: { create: true }, approver: "sato" } } }), true);
  const notes = (patch: Data) => (t.do(banto, "plan", { patch }).notes ?? []).filter((n: string) => n.includes("choose"));
  assert.equal(notes({}).length, 0);
  assert.match(notes({ roles: { staff: { can: { staff: true } } } })[0], /reads team of staff, which the role staff can write/);
  assert.match(notes({ actions: { settle: { input: { who: { type: "member" } }, approver: "=input.who" } } })[0], /whom the one who asks chooses/);
});
