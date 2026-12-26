import assert from "node:assert/strict";
import { test } from "node:test";
import type { ObantoError } from "../src/errors.ts";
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

test("an expression can name roles and members, by what it is about", () => {
  const { do: run, member } = company();
  const [ann, sato] = [member("ann", "staff"), member("sato", "head")];
  member("kei", "books");
  const claim = (n: number) => run(owner, "file", { n }).made.it.id as string;
  const set = (approver: string) => run(owner, "apply", { patch: { actions: { settle: { approver } } } });
  set("=if(n > 100, 'head', coalesce(by.account, 'kei'))");
  assert.equal(run(ann, "settle", { id: claim(5) }).approver, "kei");
  const large = run(ann, "settle", { id: claim(500) });
  assert.equal(large.approver, "head");
  assert.equal(run(sato, "decide", { change: large.change, approve: true }).state, "done");
  // A name that is nobody's is told at once, and leaves it to the owner.
  assert.match((set("=if(n > 100, 'heads', by.account)").notes as string[]).join(), /The approver of settle is "heads", but no person has this id or role/);
  assert.equal(run(ann, "settle", { id: claim(600) }).approver, "owner");
});

test("a request goes to the one person it names, and nobody else but the owner", () => {
  const { do: run, member } = company();
  const [ann, ben, sato, ito, kei] = [member("ann", "staff"), member("ben", "staff"), member("sato", "head"), member("ito", "head"), member("kei", "books")];
  const team = (head: string | null) => run(owner, "create", { collection: "teams", data: { head } }).record.id as string;
  const [a, b, none] = [team("sato"), team("ito"), team(null)];
  const person = (account: string, of: string) => run(owner, "create", { collection: "staff", data: { account, team: of } }).record.id as string;
  const staff: Record<string, string> = { ann: person("ann", a), ben: person("ben", b), sato: person("sato", a), kei: person("kei", none) };
  const claim = (by: string, n = 5) => run(owner, "file", { n, by: staff[by] }).made.it.id as string;
  const waiting = (who: typeof ann) => run(who, "changes", { state: "waiting" }).changes.filter((x: Data) => x.youCanDecide).map((x: Data) => x.id);

  // The head of the one who asks, not the other head, although their role may approve anything.
  const one = run(ann, "settle", { id: claim("ann") });
  assert.equal(one.approver, "sato");
  assert.deepEqual([ann, ben, sato, ito, kei, owner].map((who) => waiting(who).includes(one.id)), [false, false, true, false, false, true]);
  refuses("not_found", () => run(ito, "decide", { change: one.change, approve: true }));
  refuses("forbidden", () => run(ann, "decide", { change: one.change, approve: true }));
  assert.equal(run(sato, "decide", { change: one.change, approve: true }).state, "done");

  // Nobody approves their own, neither at once nor later, nor through their AI. Then only the owner is left. So where nobody is named, or they left.
  for (const [who, id] of [[sato, claim("sato")], [{ ...sato, kind: "agent" as const }, claim("sato", 6)], [ben, claim("kei")]] as const) {
    const asked = run(who, "settle", { id });
    assert.equal(asked.approver, "owner");
    for (const other of [sato, ito, kei]) assert.throws(() => run(other, "decide", { change: asked.change, approve: true }), /You cannot decide|There is no request/);
    assert.equal(run(owner, "decide", { change: asked.change, approve: true }).state, "done");
  }
  run(owner, "save_member", { id: "ito", disabled: true });
  assert.equal(run(ben, "settle", { id: claim("ben") }).approver, "owner");

  // A role, with no right to approve of its own. A collection, whichever way the record goes.
  const two = run(ann, "close", { id: claim("ann", 7) });
  assert.equal(run(kei, "decide", { change: two.change, approve: false }).state, "declined");
  const mine = claim("ann", 8);
  const three = run(ann, "delete", { collection: "claims", id: mine });
  assert.equal(three.approver, "sato");
  assert.equal(run(sato, "decide", { change: three.change, approve: true }).state, "done");
  // Several with different heads are for the owner alone.
  assert.equal(run(ann, "delete", { collection: "claims", ids: [claim("ann", 9), claim("kei", 9)] }).approver, "owner");

  // Another reason in the same request keeps its own way: here the role says who.
  const big = run(ann, "settle", { id: claim("ann", 900) });
  assert.equal(big.why.length, 2);
  assert.equal(run(sato, "decide", { change: big.change, approve: true }).state, "done");
  run(owner, "apply", { patch: { roles: { head: { approve: null } } } });
  const more = run(ann, "settle", { id: claim("ann", 901) });
  refuses("not_found", () => run(sato, "decide", { change: more.change, approve: true }));
  // The owner needs nobody.
  assert.equal(run(owner, "settle", { id: claim("ann", 10) }).state, undefined);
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

test("taking back what one person approved goes to the same person", () => {
  const { do: run, member } = company();
  const [ann, sato, ito] = [member("ann", "staff"), member("sato", "head"), member("ito", "head")];
  const team = run(owner, "create", { collection: "teams", data: { head: "sato" } }).record.id;
  const by = run(owner, "create", { collection: "staff", data: { account: "ann", team } }).record.id;
  const paid = () => {
    const ask = run(ann, "settle", { id: run(owner, "file", { n: 5, by }).made.it.id });
    run(sato, "decide", { change: ask.change, approve: true });
    return ask.change as string;
  };
  const back = run(banto, "undo", { change: paid() });
  assert.equal(back.approver, "sato");
  refuses("not_found", () => run(ito, "decide", { change: back.change, approve: true }));
  assert.equal(run(sato, "decide", { change: back.change, approve: true }).state, "done");
  assert.equal(run(owner, "undo", { change: paid() }).state, undefined);
});

test("a name is a role where there is one, and what an expression gives is a member", () => {
  const { do: run, member } = company();
  // A member whose id is the name of a role, and the other way round.
  const [ann, books, kei] = [member("ann", "staff"), member("books", "staff"), member("kei", "books")];
  const claim = (account: string, head: string) => {
    const team = run(owner, "create", { collection: "teams", data: { head } }).record.id;
    return run(owner, "file", { n: 5, by: run(owner, "create", { collection: "staff", data: { account, team } }).record.id }).made.it.id;
  };
  const one = claim("ann", "books");
  const close = run(ann, "close", { id: one });
  assert.equal(close.approver, "books");
  refuses("not_found", () => run(books, "decide", { change: close.change, approve: true }));
  assert.equal(run(kei, "decide", { change: close.change, approve: true }).state, "done");
  const settle = run(ann, "settle", { id: one });
  assert.equal(settle.approver, "books");
  refuses("not_found", () => run(kei, "decide", { change: settle.change, approve: true }));
  assert.equal(run(books, "decide", { change: settle.change, approve: true }).state, "done");
  // The same for whom a notice goes to.
  run(owner, "apply", { patch: { actions: { ring: { input: { who: { type: "member" } }, steps: [{ tell: "=input.who", title: "one" }, { tell: "books", title: "all" }] } } } });
  run(owner, "ring", { who: "books" });
  const got = run(owner, "messages").notices.map((n: Data) => `${n.member} ${n.title}`).sort();
  assert.deepEqual(got, ["books one", "kei all"]);
});

test("an approver who could never be anyone is refused, and one who is nobody yet is told", () => {
  const { do: run } = company();
  const why = (patch: Data) => {
    try {
      return run(owner, "plan", { patch }).notes?.join("\n") ?? "";
    } catch (error) {
      return JSON.stringify((error as ObantoError).details);
    }
  };
  const settle = (approver: string) => ({ actions: { settle: { approver } } });
  assert.match(why(settle("=by.team")), /by\.team is a ref to teams, not a member\. Use by\.team\.head/);
  assert.match(why(settle("=target.n")), /target\.n is a number, not a member/);
  assert.match(why(settle("=coalesce(by.team, 'sato')")), /not a member/);
  assert.match(why(settle("by.team.head")), /such as \\"=by\.team\.head\\"/);
  assert.match(why({ actions: { settle: { ask: null } } }), /goes with ask/);
  assert.match(why({ collections: { claims: { ask: null } } }), /goes with ask/);
  assert.match(why(settle("nobody")), /no person has this id or role/);
  assert.match(why({ actions: { ring: { on: "claims", steps: [{ tell: "=by.team", title: "x" }] } } }), /ring\.steps\[0\]\.tell reaches nobody: by\.team is a ref/);
  assert.equal(why(settle("=coalesce(by.team.head, 'sato')")).includes("not a member"), false);
  // A role's own ask is one too.
  assert.equal(why({ actions: { settle: { ask: null } }, roles: { staff: { run: { settle: "ask" } } } }).includes("goes with ask"), false);
});

test("an action that fills in the approver with what it is handed is pointed out", () => {
  const { do: run } = company();
  const notes = run(owner, "plan", { patch: { actions: { settle: { approver: "=target.boss" }, choose: { on: "claims", input: { who: { type: "member" } }, steps: [{ set: { boss: "=input.who" } }] } }, collections: { claims: { fields: { boss: { type: "member", locked: true } } } }, roles: { staff: { run: { choose: true } } } } }).notes;
  assert.match(notes.join("\n"), /reads boss of claims, which the role staff can fill with choose/);
});

test("the AI of whoever decides knows what waits for its person", () => {
  const { do: run, member, workspace } = company();
  workspace.base = "https://w.example";
  const [ann, sato, ito] = [member("ann", "staff"), member("sato", "head"), member("ito", "head")];
  const team = run(owner, "create", { collection: "teams", data: { head: "sato" } }).record.id;
  const by = run(owner, "create", { collection: "staff", data: { account: "ann", team } }).record.id;
  const ai = (who: typeof ann, connection = who.id) => ({ ...who, kind: "agent" as const, connection });
  const asked = run(ai(ann), "settle", { id: run(owner, "file", { n: 5, by }).made.it.id });
  const [seen] = run(ai(sato), "changes", { state: "waiting" }).changes;
  assert.deepEqual([seen.change, seen.youCanDecide, seen.yourPersonCanDecide, seen.url], [asked.change, false, true, `https://w.example/ask/${asked.change}`]);
  assert.deepEqual((workspace.team.catchUp(ai(sato)).waiting as Data[]).map((w: Data) => [w.change, w.by, w.url]), [[asked.change, "ann", seen.url]]);
  assert.deepEqual(run(ai(ito), "changes", { state: "waiting" }).changes, [], "not the other head");
  assert.equal(workspace.requests.slip(asked.change, sato).session, undefined, "it is the conversation of somebody else");
  assert.equal(workspace.requests.slip(asked.change, null).session, undefined, "nor before anyone showed who they are");
  assert.equal(workspace.team.catchUp(ai(ito)).waiting, undefined);
  assert.equal(workspace.team.catchUp(ai(ann)).waiting, undefined, "nor the one who asked");
  assert.equal((workspace.team.catchUp({ ...ai(owner), role: "banto" }).waiting as Data[]).length, 1);
  refuses("forbidden", () => run(ai(sato), "decide", { change: asked.change, approve: true }));
  run(sato, "decide", { change: asked.change, approve: true });
  assert.equal(workspace.team.catchUp(ai(sato)).waiting, undefined);
});

test("whoever asks hears who decides, and that their AI has nothing to wait for", () => {
  const { do: run, member } = company();
  const ann = member("ann", "staff");
  member("sato", "head");
  run(owner, "save_member", { id: "sato", name: "Ms. Sato" });
  const team = run(owner, "create", { collection: "teams", data: { head: "sato" } }).record.id;
  const by = run(owner, "create", { collection: "staff", data: { account: "ann", team } }).record.id;
  const file = () => run(owner, "file", { n: 5, by }).made.it.id;
  const asked = run({ ...ann, kind: "agent" }, "settle", { id: file() });
  assert.deepEqual([asked.approver, asked.approverName, asked.yourPersonCanDecide], ["sato", "Ms. Sato", false]);
  assert.equal(run(ann, "settle", { id: file() }).yourPersonCanDecide, undefined);
  refuses("invalid", () => run(ann, "changes", { state: "bogus" }), /bogus/);
});

test("a change does not choose who decides about it", () => {
  const t = open({
    name: "x",
    collections: {
      vans: { fields: { driver: { type: "member" }, km: { type: "number" } }, ask: { update: "driver != before.driver", delete: true }, approver: "=driver" },
    },
    actions: { take_over: { on: "vans", steps: [{ set: { driver: "=actor.id" } }] }, scrap: { on: "vans", steps: [{ set: { driver: "=actor.id" } }, { delete: true }] } },
    roles: { staff: { can: { vans: { read: true, create: true, update: true, delete: true } }, run: { take_over: true, scrap: true } } },
  } as Data);
  inUse(t.workspace);
  const [ann, ben] = [t.member("ann", "staff"), t.member("ben", "staff")];
  const van = t.do(owner, "create", { collection: "vans", data: { driver: "ben" } }).record.id;
  for (const [op, input] of [["take_over", { id: van }], ["update", { collection: "vans", id: van, data: { driver: "ann" } }], ["scrap", { id: van }], ["delete", { collection: "vans", id: van }]] as const)
    assert.equal(t.do(ann, op, input).approver, "ben", op);
  assert.equal(t.do(ben, "decide", { change: t.do(ann, "take_over", { id: van }).change, approve: true }).state, "done");
  assert.equal(t.do(owner, "get", { collection: "vans", id: van }).record.driver, "ann");
});

test("a change of the blueprint that waits says at once what is odd about it", () => {
  const t = company();
  const patch = { actions: { close: { approver: "takase" } } };
  const { notes } = t.do(banto, "plan", { patch });
  assert.match(notes.join(), /takase/);
  const asked = t.do(banto, "apply", { patch });
  assert.deepEqual([asked.state, asked.notes], ["waiting", notes]);
});

test("whoever tries something as another member hears who would be told, and that member does not", () => {
  const t = open({ name: "x", collections: { shifts: { fields: { who: { type: "member" }, day: { type: "date" } } } }, actions: { move: { on: "shifts", steps: [{ set: { day: "2027-01-02" } }, { tell: "=target.who", title: "Your shift moved" }] } }, roles: { staff: { can: { shifts: "read" }, run: { move: true } } } });
  const [ann] = [t.member("ann", "staff"), t.member("ben", "staff")];
  const id = t.do(owner, "create", { collection: "shifts", data: { who: "ben", day: "2027-01-01" } }).record.id;
  for (const who of [owner, banto]) assert.deepEqual(t.do(who, "move", { id, as: "ann" }).notices.map((n: Data) => [n.member, n.title]), [["ben", "Your shift moved"]]);
  assert.equal(t.do(ann, "move", { id, preview: true }).notices, undefined);
});
