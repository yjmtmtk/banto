import assert from "node:assert/strict";
import { test } from "node:test";
import { handle } from "../src/http.ts";
import type { Actor, Data } from "../src/types.ts";
import { heard, voice } from "../src/messages.ts";
import { view } from "../src/view.ts";
import { Workspace } from "../src/workspace.ts";
import { DAY, HOUR } from "../src/time.ts";
import { dice } from "./dice.ts";
import { banto, device, inUse, open, owner, refuses } from "./helpers.ts";

/** Roles that hold only for a time. TERMS=2000 makes up more members, FROM starts at a seed. */
const COUNT = Number(process.env.TERMS ?? 60);
const FROM = Number(process.env.FROM ?? 1);

const firm = (): Data => ({
  name: "Firm", timezone: "Asia/Tokyo",
  collections: { orders: { fields: { title: { type: "text" }, by: { type: "member" } } }, heard: { fields: { on: { type: "text" }, who: { type: "text" }, before: { type: "text" }, now: { type: "text" }, by: { type: "text" } } } },
  actions: {
    close: { on: "orders", ask: true, approver: "support", steps: [{ set: { title: "closed" } }] },
    warn: { on: "orders", steps: [{ tell: "support", title: "Look" }] },
    hand: { on: "orders", ask: true, approver: "=target.by", steps: [{ set: { title: "handed" } }] },
    hear: { input: { on: { type: "text" }, who: { type: "text" }, before: { type: "text" }, now: { type: "text" }, by: { type: "text" } }, steps: [{ create: "heard", set: { on: "=input.on", who: "=input.who", before: "=input.before", now: "=input.now", by: "=input.by" } }] },
  },
  when: Object.fromEntries(["join", "leave", "change"].map((on) => [on, { on: `member.${on}`, run: "hear", input: { on, who: "=happened.member", before: "=if(has(happened.before, 'support'), 'support', '')", now: "=happened.role", by: "=happened.by" } }])),
  roles: {
    support: { label: "Support", approve: true, can: { orders: { read: true, update: true } }, run: { warn: true, close: true } },
    sales: { label: "Sales", can: { orders: "read" }, run: { close: true, hand: true } },
  },
  apps: { board: { returns: ["https://board.example/back"], roles: ["support"] } },
});
/** Noon in Tokyo on 23 December 2026. */
const start = () => {
  const s = open(firm(), "2026-12-23T03:00:00.000Z");
  const to = (at: string) => void (s.clock.now = new Date(at));
  const save = (input: Data) => s.do(owner, "save_member", input).member;
  const key = (member: string): string => s.do(owner, "issue_key", { member }).key;
  const heard = () => (s.do(owner, "find", { collection: "heard", sort: "id" }).records as Data[]).map((r) => [r.on, r.who, r.before ?? "", r.now ?? "", r.by].join(" "));
  const listed = (id: string) => (s.do(owner, "members").members as Data[]).find((m) => m.id === id)!;
  return { ...s, to, save, key, heard, listed, member: (id: string) => s.workspace.people.member(id) };
};

test("a role ends at the end of its last day, to the moment, with nothing running", () => {
  const s = start();
  assert.deepEqual(s.save({ id: "ann", name: "Ann", role: "support", terms: { support: { until: "2027-03-31" } } }), { id: "ann", name: "Ann", role: "support", terms: { support: { until: "2027-03-31" } }, kind: "person", disabled: false });
  const key = s.key("ann");
  const app = s.workspace.people.appKey("ann", "board").key;
  const link = s.workspace.exportCsv(s.member("ann")!, { collection: "orders" }).path as string;
  const token = link.split("/")[3]!;
  assert.ok(s.workspace.exported(token).actor);
  s.to("2027-03-31T14:59:59.999Z");
  assert.equal(s.workspace.people.authenticate(key).actor.role, "support");
  s.to("2027-03-31T15:00:00.000Z");
  assert.equal(s.member("ann"), null);
  for (const one of [key, app]) refuses("unauthorized", () => s.workspace.people.authenticate(one));
  refuses("not_found", () => s.do(owner, "find", { collection: "orders", as: "ann" }));
  assert.deepEqual([s.listed("ann").role, s.listed("ann").terms], [null, { support: { until: "2027-03-31" } }]);
  // No way back in but through the owner.
  refuses("not_found", () => s.key("ann"));
  refuses("refused", () => s.do(owner, "invite", { member: "ann" }));
  // Prolonged, and the same key works again.
  s.save({ id: "ann", terms: { support: { until: "2027-04-30 18:00" } } });
  assert.equal(s.workspace.people.authenticate(key).actor.role, "support");
  assert.deepEqual(s.listed("ann").terms, { support: { until: "2027-04-30 18:00" } });
  s.to("2027-04-30T09:00:00.000Z");
  refuses("unauthorized", () => s.workspace.people.authenticate(key));
});

test("of several roles only the one ends, and one can begin later", () => {
  const s = start();
  const roles = () => { const m = s.member("ann"); return m && (m.roles ?? [m.role]); };
  s.save({ id: "ann", roles: ["support", "sales"], terms: { support: { from: "2027-01-10", until: "2027-01-20" } } });
  assert.deepEqual(roles(), ["sales"]);
  s.to("2027-01-09T14:59:59.999Z");
  assert.deepEqual(roles(), ["sales"]);
  s.to("2027-01-09T15:00:00.000Z");
  assert.deepEqual(roles(), ["support", "sales"]);
  assert.deepEqual(s.do(s.member("ann")!, "describe").you.roles, ["support", "sales"]);
  // What is left out stays: another name changes no term, and until alone leaves from.
  assert.deepEqual(s.save({ id: "ann", name: "Anna" }).terms, { support: { from: "2027-01-10", until: "2027-01-20" } });
  assert.deepEqual(s.save({ id: "ann", terms: { support: { until: "2027-01-31" } } }).terms, { support: { from: "2027-01-10", until: "2027-01-31" } });
  s.to("2027-01-31T15:00:00.000Z");
  assert.deepEqual(roles(), ["sales"]);
  // Giving it again without a word about its end would do nothing, or give it for ever.
  refuses("invalid", () => s.save({ id: "ann", roles: ["sales", "support"] }), /ended/);
  assert.equal(s.save({ id: "ann", roles: ["sales", "support"], terms: { support: null } }).terms, undefined);
  assert.deepEqual(roles(), ["sales", "support"]);
  for (const terms of [{ nobody: { until: "2027-12-31" } }, { support: { until: "2027-01-31" } }, { support: { from: "2027-05-01", until: "2027-04-01" } }, { support: { until: "soon" } }, { support: { untill: "2027-12-31" } }, { support: {} }, { support: "2027-12-31" }, { support: { until: 5 } }])
    refuses("invalid", () => s.save({ id: "ann", terms }));
  assert.deepEqual(roles(), ["sales", "support"]);
  // Another role in its place has nothing to do with the term of the one before.
  s.save({ id: "ann", role: "support", terms: { support: { until: "2027-12-31" } } });
  assert.equal(s.save({ id: "ann", role: "sales" }).terms, undefined);
  assert.equal(s.save({ id: "ann", role: "support" }).terms, undefined);
});

test("somebody who is away and comes back has the role twice, with a gap", () => {
  const s = start();
  const away = { support: [{ until: "2027-05-31" }, { from: "2027-09-01" }] };
  assert.deepEqual(s.save({ id: "ann", name: "Ann", roles: ["support", "sales"], terms: { ...away, sales: { until: "2027-05-31" } } }).terms, { ...away, sales: { until: "2027-05-31" } });
  const key = s.key("ann");
  s.to("2027-05-31T15:00:00.000Z");
  assert.equal(s.member("ann"), null);
  assert.deepEqual(s.workspace.people.among([], ["support"]), []);
  s.workspace.tick();
  // While they are away it can still be sent back as it is shown, and what is not sent stays.
  assert.deepEqual(s.save({ id: "ann", name: "Anna", roles: ["support"] }).terms, away);
  assert.deepEqual(s.save({ id: "ann", terms: away }).terms, away);
  s.to("2027-08-31T15:00:00.000Z");
  s.workspace.tick();
  assert.equal(s.workspace.people.authenticate(key).actor.role, "support");
  assert.deepEqual(s.heard().map((l) => l.split(" ")[0]), ["join", "leave", "join"]);
  const two = [{ until: "2027-10-31" }, { from: "2027-12-01", until: "2027-12-31" }];
  s.save({ id: "ann", terms: { support: two } });
  for (const bad of [{ until: "2028-01-31" }, [], [{}], [{ until: "2027-10-31" }, { from: "2027-10-31" }], [{ from: "2027-10-01" }, { from: "2027-12-01" }], [{ until: "2027-02-01" }], Array.from({ length: 21 }, () => ({ until: "2028-01-01" }))])
    refuses("invalid", () => s.save({ id: "ann", terms: { support: bad } }));
  assert.deepEqual(s.listed("ann").terms, { support: two });
  assert.equal(s.save({ id: "ann", terms: { support: null } }).terms, undefined);
  // Whoever approves reads all of it, and so does whoever approves an invitation.
  inUse(s.workspace);
  for (const [op, input] of [["save_member", { id: "ben" }], ["invite", { member: "ben", name: "Ben" }]] as const) {
    const { change } = s.do(banto, op, { ...input, role: "support", terms: { support: two } });
    const rows = view(s.workspace.requests.slip(change, owner), voice("en")).sections[0]!.rows;
    assert.match(String(rows.find((r) => r.label === voice("en").t("role"))!.after), /through Sun, Oct 31, 2027\), [Ss]upport \(from Wed, Dec 1, 2027 through/);
  }
});

test("what somebody asked for before they went away waits until they are back", () => {
  const s = start();
  inUse(s.workspace);
  s.do(owner, "apply", { patch: { roles: { guest: { can: { orders: "read" } } } } });
  const gone = [{ until: "2026-12-31" }, { from: "2027-02-01" }];
  s.save({ id: "ann", role: "support", terms: { support: gone } });
  // One who is still in, but without the role it takes.
  s.save({ id: "ben", roles: ["guest", "sales"], terms: { sales: gone } });
  s.save({ id: "kim", role: "sales", terms: { sales: { until: "2026-12-31" } } });
  const asked = ["ann", "ben", "kim"].map((who) => {
    const id = s.do(owner, "create", { collection: "orders", data: { title: "a" } }).record.id as string;
    return { id, change: s.do(s.member(who)!, "close", { id }).change as string };
  });
  const { change: no } = s.do(s.member("ann")!, "close", { id: asked[0]!.id });
  s.to("2027-01-10T00:00:00.000Z");
  const yes = (change: string) => s.do(owner, "decide", { change, approve: true });
  for (const { change } of asked.slice(0, 2)) {
    const e = refuses("conflict", () => yes(change), /away, so it cannot run before 2027-02-01/);
    assert.equal(heard(e, voice("ja")), "頼んだ人は今お休みです。2027-02-01から認められます。断るのは今でもできます。");
    assert.equal(s.do(owner, "changes", { change }).state, "waiting");
  }
  assert.equal(s.do(owner, "decide", { change: no, approve: false }).state, "declined");
  refuses("refused", () => yes(asked[2]!.change), /no longer a member/);
  assert.equal(s.do(owner, "changes", { change: asked[2]!.change }).state, "failed");
  s.to("2027-02-01T00:00:00.000Z");
  for (const { id, change } of asked.slice(0, 2)) {
    assert.equal(yes(change).state, "done");
    assert.equal(s.do(owner, "get", { collection: "orders", id }).record.title, "closed");
  }
  // What members shows can be sent back, also when all of it is over.
  const over = s.listed("kim").terms;
  assert.deepEqual(s.save({ id: "kim", name: "Kim", terms: over }).terms, over);
});

test("the workspace keeps an owner without an end, beside whom one can stand in for a while", () => {
  const s = start();
  refuses("refused", () => s.save({ id: "owner", terms: { owner: { until: "2027-12-31" } } }));
  s.save({ id: "ann", roles: ["sales", "owner"], terms: { owner: { until: "2026-12-31" } } });
  assert.equal(s.member("ann")!.role, "owner");
  assert.equal(s.workspace.people.owner().id, "owner");
  refuses("refused", () => s.save({ id: "owner", role: "sales" }));
  s.to("2027-01-01T00:00:00.000Z");
  assert.deepEqual([s.member("ann")!.role, s.member("ann")!.roles], ["sales", undefined]);
  refuses("forbidden", () => s.do(s.member("ann")!, "members"));
});

test("requests wait for those whose role holds now, and what was named before does not help who is out", () => {
  const s = start();
  inUse(s.workspace);
  s.save({ id: "ann", role: "support", terms: { support: { until: "2026-12-31" } } });
  s.save({ id: "ben", role: "sales" });
  s.save({ id: "kim", role: "support", terms: { support: { from: "2027-02-01" } } });
  const id = s.do(owner, "create", { collection: "orders", data: { title: "a", by: "ann" } }).record.id;
  const told = () => s.db.all("SELECT member FROM notices").map((r) => r.member);
  s.do(owner, "warn", { id });
  assert.deepEqual(told(), ["ann"]);
  const [ann, ben] = [s.member("ann")!, s.member("ben")!];
  const [close, hand] = [s.do(ben, "close", { id }), s.do(ben, "hand", { id })];
  assert.deepEqual([close.approver, hand.approver], ["support", "ann"]);
  assert.equal(s.do(ann, "changes", { state: "waiting" }).changes.filter((c: Data) => c.youCanDecide).length, 2);
  s.to("2027-01-05T03:00:00.000Z");
  assert.equal(s.member("ann"), null);
  // The owner can always decide. A new request goes to nobody who is out or not yet in.
  assert.equal(s.do(owner, "decide", { change: hand.change, approve: true }).state, "done");
  assert.deepEqual([s.do(ben, "hand", { id }).approver, s.do(ben, "close", { id }).approver], ["owner", "owner"]);
  s.db.all("DELETE FROM notices");
  s.do(owner, "warn", { id });
  assert.deepEqual(told(), []);
  s.to("2027-02-01T03:00:00.000Z");
  s.do(owner, "warn", { id });
  assert.deepEqual(told(), ["kim"]);
});

test("what somebody asked for is not done once their role has ended", () => {
  const s = start();
  inUse(s.workspace);
  s.save({ id: "ann", role: "support", terms: { support: { until: "2026-12-31" } } });
  s.save({ id: "ben", role: "support", terms: { support: { until: "2027-01-31" } } });
  s.save({ id: "cat", roles: ["support", "sales"], terms: { support: [{ until: "2026-12-31" }, { from: "2027-02-01" }] } });
  const ids = ["ann", "ben", "cat"].map((who) => {
    const id = s.do(owner, "create", { collection: "orders", data: { title: "a" } }).record.id;
    const planned = s.do(s.member(who)!, "prepare", { name: who, steps: [{ op: "update", collection: "orders", id, data: { title: "b" } }] });
    const sent = s.do(s.member(who)!, "release", { change: planned.change, at: "2027-01-05T00:00:00+09:00" });
    if (sent.state === "waiting") s.do(owner, "decide", { change: sent.change, approve: true });
    return id;
  });
  s.to("2027-01-06T03:00:00.000Z");
  s.workspace.tick();
  assert.deepEqual(ids.map((id) => s.do(owner, "get", { collection: "orders", id }).record.title), ["a", "b", "a"]);
  // One who only lacks that role for a while: the note says from when on it would go.
  assert.match(JSON.stringify(s.db.all("SELECT * FROM notes")), /cat[^}]*could not be released[^}]*has a role that begins again on 2027-02-01/);
});

test("the person who approves reads the days, and a role that changed meanwhile is asked anew", () => {
  const s = start();
  inUse(s.workspace);
  const asked = s.do(banto, "save_member", { id: "ann", roles: ["support", "sales"], terms: { support: { from: "2027-01-10", until: "2027-03-31" }, sales: { until: "2027-03-31 18:00" } } });
  assert.equal(asked.state, "waiting");
  const role = (change: string, lang: string) => view(s.workspace.requests.slip(change, owner), voice(lang)).sections[0]!.rows.find((r) => r.label === voice(lang).t("role"))!.after;
  assert.equal(role(asked.change, "ja"), "support（2027年1月10日(日)から2027年3月31日(水)まで）, sales（2027年3月31日(水) 18:00まで）");
  assert.match(role(asked.change, "en")!, /^support \(from Sun, Jan 10, 2027 through Wed, Mar 31, 2027\), sales \(until Wed, Mar 31, 2027, 6:00\sPM\)$/);
  s.do(owner, "decide", { change: asked.change, approve: true });
  assert.equal(s.member("ann")!.role, "sales");
  const invited = s.do(banto, "invite", { member: "ben", name: "Ben", role: "support", terms: { support: { until: "2027-03-31" } } });
  assert.equal(role(invited.change, "ja"), "Support（2027年3月31日(水)まで）");
  // Prolonging asks as well, and what the role may do must still be what it was.
  const longer = s.do(banto, "save_member", { id: "ann", terms: { sales: { until: "2027-06-30" } } });
  assert.equal(longer.state, "waiting");
  s.do(owner, "apply", { patch: { roles: { sales: { can: { heard: "read" } } } } });
  refuses("conflict", () => s.do(owner, "decide", { change: longer.change, approve: true }));
});

test("somebody can be invited and register a device before the first day, and gets in on it", async () => {
  const s = start();
  const site = "https://firm.example";
  const { key } = s.do(owner, "invite", { member: "ann", name: "Ann", role: "support", terms: { support: { from: "2026-12-24" } } });
  const post = async (path: string, body: Data, auth?: string) => {
    const r = await handle(new Request(`${site}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: site, ...(auth ? { Authorization: `Bearer ${auth}` } : {}) }, body: JSON.stringify(body) }), { workspace: s.workspace, blobs: null, origin: "1.2.3.4" } as never);
    return { status: r.status, body: (await r.json()) as Data };
  };
  assert.equal((await post("/api/find", { collection: "orders" }, key)).status, 403);
  const phone = device(site);
  const asked = await post("/join", { key });
  assert.equal(asked.body.name, "Ann");
  const done = await post("/join", { key, passkey: phone.create(String(asked.body.challenge)) });
  assert.deepEqual([done.status, done.body.another], [200, undefined], JSON.stringify(done.body));
  const enter = async () => post("/notify", { enter: true, passkey: phone.get(String((await post("/notify", {})).body.enter)) });
  const early = await enter();
  assert.equal(early.status, 401);
  assert.match(JSON.stringify(early.body), /not begun/);
  s.advance(DAY);
  assert.equal((await enter()).status, 200);
});

test("the journal and when hear of it once, also after a stop, and the clock is set for it", () => {
  const s = start();
  s.save({ id: "ann", roles: ["sales", "support"], terms: { support: { until: "2026-12-31" } } });
  s.save({ id: "ben", role: "support", terms: { support: { from: "2026-12-25", until: "2027-01-10" } } });
  s.save({ id: "kim", role: "support", terms: { support: { until: "2026-12-31" } }, disabled: true });
  s.workspace.tick();
  assert.deepEqual(s.heard(), ["join ann support sales owner"].map((l) => l.replace(" support ", "  ")));
  const turn = "2026-12-24T15:00:00.000Z";
  assert.equal(s.db.all("SELECT min(turns_at) at FROM members")[0]!.at, turn);
  assert.ok(s.workspace.nextWake()! <= Date.parse(turn));
  s.to(turn);
  s.workspace.tick();
  s.to("2027-01-01T00:00:00.000Z");
  s.workspace.tick(), s.workspace.tick();
  s.to("2027-02-01T00:00:00.000Z");
  s.workspace.tick();
  assert.deepEqual(s.heard().slice(1), ["join ben  support system", "change ann support sales system", "leave ben support support system"]);
  assert.equal(s.db.all("SELECT 1 FROM members WHERE turns_at IS NOT NULL").length, 0);
  assert.equal(s.db.all("SELECT 1 FROM journal WHERE op = 'member_term'").length, 3);
});

test("what changes before anybody noticed that a role ended is told with what was before", () => {
  const s = start();
  for (const id of ["ann", "ben"]) s.save({ id, role: "support", terms: { support: { until: "2026-12-31" } } });
  s.to("2027-01-01T00:00:00.000Z");
  s.save({ id: "ann", role: "sales" });
  s.save({ id: "ben", terms: { support: { until: "2027-01-31" } } });
  s.workspace.tick();
  assert.deepEqual(s.heard().slice(2), ["change ann support sales owner"]);
});

test("an earlier version gives less than was given, never more, and what it changes counts", () => {
  const s = start();
  s.save({ id: "ann", roles: ["support", "sales"], terms: { support: { until: "2027-03-31" } } });
  s.save({ id: "ben", role: "support", terms: { support: { until: "2027-03-31" } } });
  s.save({ id: "kim", roles: ["support", "sales"], terms: { support: { until: "2027-03-31" } } });
  const row = (id: string) => s.db.all("SELECT role, roles FROM members WHERE id = ?", id)[0];
  assert.deepEqual([{ ...row("ann") }, { ...row("ben") }], [{ role: "sales", roles: null }, { role: "", roles: null }]);
  s.db.all(`UPDATE members SET roles = '["sales","support"]' WHERE id = 'kim'`);
  const again = new Workspace(s.db, () => s.clock.now);
  assert.deepEqual(["ann", "ben", "kim"].map((id) => again.people.member(id)!.roles ?? again.people.member(id)!.role), [["support", "sales"], "support", ["sales", "support"]]);
  assert.deepEqual(["ann", "ben", "kim"].map((id) => s.db.all("SELECT terms FROM members WHERE id = ?", id)[0]!.terms === null), [false, false, true]);
});

test("whoever asks who somebody is gets the same answer at any moment", () => {
  const names = ["support", "sales"];
  for (let seed = FROM; seed < FROM + COUNT; seed++) {
    const { upTo, one, chance } = dice(seed);
    const s = start();
    const zero = s.clock.now.getTime();
    const plan = new Map<string, { role: string; from: number; until: number }[]>();
    for (let i = 0; i < 6; i++) {
      const id = `m${i}`;
      const spans = names.filter(() => chance(0.7)).flatMap((role) => { const from = chance(0.5) ? 1 + upTo(20) : -1; const until = chance(0.6) ? Math.max(from, 0) + 1 + upTo(20) : Infinity; const again = until + upTo(8); return [{ role, from, until }, ...(until < Infinity && chance(0.5) ? [{ role, from: again, until: again + 1 + upTo(9) }] : [])]; });
      if (!spans.length) continue;
      if (chance(0.5)) spans.reverse();
      const at = (h: number) => new Date(zero + h * HOUR).toISOString();
      const term = ({ from, until }: { from: number; until: number }) => ({ ...(from < 0 ? {} : { from: at(from) }), ...(until === Infinity ? {} : { until: at(until) }) });
      const terms = Object.fromEntries(names.flatMap((role): [string, unknown][] => { const own = spans.filter((x) => x.role === role); return own.length > 1 ? [[role, own.map(term)]] : own.length && Object.keys(term(own[0]!)).length ? [[role, term(own[0]!)]] : []; }));
      s.save({ id, roles: spans.map((x) => x.role), terms });
      plan.set(id, spans);
    }
    const ticks = chance(0.5);
    const seen = new Map<string, string>();
    for (let hour = 0; hour < 45; hour += 1 + upTo(3)) {
      s.to(new Date(zero + hour * HOUR + one([0, 1])).toISOString());
      if (ticks) s.workspace.tick();
      const holds = new Map([...plan].map(([id, spans]) => [id, spans.filter((x) => x.from <= hour && hour < x.until).map((x) => x.role)]));
      for (const [id, roles] of holds) {
        const m: Actor | null = s.member(id);
        assert.deepEqual(m ? (m.roles ?? [m.role]) : [], roles, `seed ${seed}, ${id} at ${hour}`);
        seen.set(id, roles.join());
      }
      for (const role of names) assert.deepEqual(s.workspace.people.among([], [role]).map((p) => p.id).sort(), [...holds].filter(([, r]) => r.includes(role)).map(([id]) => id).sort(), `seed ${seed}, ${role} at ${hour}`);
      assert.deepEqual(s.workspace.people.among([...plan.keys()], []).map((p) => p.id).sort(), [...holds].filter(([, r]) => r.length).map(([id]) => id).sort());
    }
  }
});
