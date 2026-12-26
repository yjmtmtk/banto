import assert from "node:assert/strict";
import { test } from "node:test";
import { mergePatch } from "../src/json.ts";
import { handle } from "../src/http.ts";
import { work } from "../src/work.ts";
import type { Data } from "../src/types.ts";
import { PUBLIC } from "../src/actors.ts";
import { banto, inUse, open, owner, refuses } from "./helpers.ts";

/** Ways around permissions and confirmations that once worked. Each stays closed. */
const made = (bp: unknown) => {
  const t = open(structuredClone(bp) as never);
  inUse(t.workspace);
  return t;
};
const change = (t: ReturnType<typeof open>, collections: Data, more: Data = {}) => t.do(banto, "apply", { patch: { collections }, ...more });

test("visitors see nothing of each other's requests", () => {
  const t = made({
    name: "x", collections: { wishes: { fields: { name: { type: "text" }, phone: { type: "text" } } } },
    actions: { wish: { ask: true, input: { name: { type: "text" }, phone: { type: "text" } }, steps: [{ create: "wishes", set: { name: "=input.name", phone: "=input.phone" } }] } },
    roles: { public: { run: { wish: true } } },
  });
  const { change: id } = t.do(PUBLIC, "wish", { name: "山田", phone: "090" });
  for (const input of [{}, { state: "waiting" }]) assert.deepEqual(t.do(PUBLIC, "changes", input).changes, []);
  assert.deepEqual(t.do(PUBLIC, "changes", { change: id }), { change: id, state: "waiting" });
  const own = t.do(banto, "purge", { collection: "wishes", id: (t.do(owner, "decide", { change: id, approve: true }), del(t)) }).change;
  refuses("not_found", () => t.do(PUBLIC, "changes", { change: own }));
});
const del = (t: ReturnType<typeof open>) => {
  const { id } = t.do(owner, "find", { collection: "wishes" }).records[0];
  t.do(owner, "delete", { collection: "wishes", id });
  return id;
};

test("an expression cannot grow into one that keeps the workspace busy", () => {
  const t = made({
    name: "x", collections: { posts: { fields: { title: { type: "text" }, tags: { type: "select", options: ["a", "b"], multiple: true }, at: { type: "datetime" } } } }, roles: { public: { can: { posts: "read" } } },
  });
  t.do(owner, "create", { collection: "posts", data: { title: "12345", at: "2027-01-30T00:00:00Z" } });
  const started = performance.now();
  for (const f of ["floor(#)", "date(#)", "month(#)", "add(#, 1, 'days')", "add('2027-01-01', #, 'days')", "coalesce(#, #)", "-#", "not #"])
    for (const depth of [3, 12, 38, 300]) {
      let where = "title";
      for (let i = 0; i < depth && where.length < 1900; i++) where = f.replace(/#/g, () => where);
      try {
        t.do(PUBLIC, "find", { collection: "posts", where: `len(${where}) > 0` });
      } catch (e) {
        assert.equal((e as { code: string }).code, "invalid", `${f} ${depth}`);
      }
    }
  assert.ok(performance.now() - started < 3000);
  const left = (expression: string) => t.do(PUBLIC, "find", { collection: "posts", where: expression }).records.length;
  assert.equal(left("floor(floor(floor(-(2.5)))) == -3"), 1, "and the result stays right");
  assert.equal(left("floor(add(date(add(at, 1, 'days')), 1, 'days') == '2027-02-01') == 1"), 1);
  refuses("invalid", () => t.do(PUBLIC, "find", { collection: "posts", sort: Array(50).fill("title").join() }));
  refuses("invalid", () => t.do(PUBLIC, "summarize", { collection: "posts", group: Array(5).fill("tags") }));
});

test("a role that members have does not come back wider without a person, and only the owner decides who gets in", () => {
  const t = made({ name: "x", collections: { a: { fields: { n: { type: "number" } } } }, roles: { staff: { can: { a: "read" } }, lead: { can: { a: "read" }, approve: true } } });
  t.member("sato", "staff");
  const lead = t.member("abe", "lead");
  t.do(banto, "apply", { patch: { roles: { staff: null } } });
  assert.ok(t.do(banto, "apply", { patch: { roles: { staff: { can: { "*": true } } } } }).state === "waiting");
  assert.ok(t.do(banto, "apply", { revision: 1 }).state === "waiting" || t.do(banto, "apply", { revision: 2 }).state === "waiting", "nor by going back");
  assert.ok(t.do(banto, "apply", { patch: { roles: { fresh: { can: { a: "read" } } } } }).revision, "a role nobody has is free");
  const id = t.do(banto, "invite", { member: "x", name: "x", role: "fresh" }).change;
  refuses("not_found", () => t.do(lead, "decide", { change: id, approve: true }));
  t.do(banto, "apply", { patch: { roles: { fresh: null } } });
  t.do(banto, "apply", { patch: { roles: { fresh: { can: { "*": true } } } } });
  refuses("conflict", () => t.do(owner, "decide", { change: id, approve: true }), /changed after this was asked/);
});

test("what a confirmation or a condition is computed from does not change without a person", () => {
  const bp = {
    name: "x", collections: {
      orders: { fields: { title: { type: "text" }, price: { type: "number" }, base: { type: "formula", expr: "price * 1" }, total: { type: "formula", expr: "base + 0" }, state: { type: "select", options: ["open", "paid"], locked: true, default: "open" }, who: { type: "ref", to: "people" } } },
      people: { fields: { name: { type: "text" }, vip: { type: "formula", expr: "name == 'a'" }, spent: { type: "rollup", from: "orders", via: "who", op: "sum", field: "price" } } },
      pays: { fields: { who: { type: "ref", to: "people" }, amount: { type: "number" } }, ask: { create: "who.spent > 100" } },
      posts: { fields: { title: { type: "text" }, live: { type: "formula", expr: "title == 'x'" }, kind: { type: "select", options: ["a"] } } },
    },
    actions: { refund: { on: "orders", ask: "total >= 100 and not who.vip", steps: [{ set: { state: "paid" } }] } },
    roles: { public: { can: { posts: { read: { where: "live and kind == 'a'" } } } } },
  };
  const asks = (collections: Data, more: Data = {}) => change(made(bp), collections, more).state === "waiting";
  assert.ok(asks({ orders: { fields: { base: { expr: "0" } } } }), "two formulas away");
  assert.ok(asks({ people: { fields: { vip: { expr: "true" } } } }), "through a reference");
  assert.ok(asks({ people: { fields: { spent: { where: "price < 0" } } } }), "through a rollup");
  assert.ok(asks({ posts: { fields: { live: { expr: "true" } } } }), "what visitors see");
  assert.ok(asks({ orders: { fields: { state: { type: "text" } } } }, { rename: { "orders.state": "old" } }), "a new field under the name of a locked one");
  assert.ok(!asks({ posts: { fields: { kind: { options: ["a", "b"] } } } }), "one more choice shows nothing by itself");
  assert.ok(!asks({ orders: { fields: { note: { type: "text" } } } }));
  assert.ok(asks({}, { rename: { "orders.title": "heading" } }), "the name shown where a confirmation applies");
  assert.ok(!asks({ news: { fields: { a: { type: "text", label: "A" } } } }));
});

test("a release at a time does what was approved, or nothing", () => {
  const start = () => {
    const t = made({
      name: "x", collections: { orders: { fields: { price: { type: "number" }, note: { type: "text" }, at: { type: "datetime" } } }, payouts: { fields: { amount: { type: "number" }, at: { type: "datetime" } } } },
      actions: { payout: { on: "orders", ask: true, steps: [{ create: "payouts", set: { amount: "=target.price", at: "=now()" } }, { set: { at: "=now()" } }] } },
    });
    const order = t.do(banto, "create", { collection: "orders", data: { price: 100 } }).record.id;
    const set = t.do(banto, "prepare", { steps: [{ op: "payout", id: order }] }).change;
    const at = "2026-12-23T01:00:00Z";
    const { change: id } = t.do(banto, "release", { change: set, at });
    const end = () => {
      t.advance(3_700_000);
      t.workspace.tick();
      return t.do(owner, "find", { collection: "payouts" }).records.map((r: Data) => r.amount);
    };
    return { t, order, id, end };
  };
  const calm = start();
  calm.t.do(owner, "decide", { change: calm.id, approve: true });
  calm.t.do(banto, "update", { collection: "orders", id: calm.order, data: { note: "something else" } });
  assert.deepEqual(calm.end(), [100]);
  const late = start();
  late.t.do(owner, "decide", { change: late.id, approve: true });
  late.t.do(banto, "update", { collection: "orders", id: late.order, data: { price: 999 } });
  assert.deepEqual(late.end(), []);
  const early = start();
  early.t.do(banto, "update", { collection: "orders", id: early.order, data: { price: 999 } });
  refuses("conflict", () => early.t.do(owner, "decide", { change: early.id, approve: true }));
});

test("messages tell nothing of the server's settings", async () => {
  const bp = (url: string) => ({ name: "x", collections: { a: { fields: { t: { type: "text" } } } }, hooks: { h: { on: "a.create", url } } });
  refuses("invalid", () => made(bp("$OBANTO_FILES")));
  for (const [secret, says] of [["not-a-url-SECRET", /not an http/], ["https://127.0.0.1:1/SECRET", /Could not connect/]] as const) {
    const t = made(bp("$HOOK_URL"));
    t.do(owner, "create", { collection: "a", data: { t: "x" } });
    await work({ workspace: t.workspace, blobs: null } as never, { HOOK_URL: secret });
    const [message] = t.do(banto, "messages").messages;
    assert.match(message.error, says);
    assert.doesNotMatch(message.error, /SECRET/);
  }
});

test("rows and names out of sight stay so in cursors, previews and requests", async () => {
  const t = made({
    name: "x", collections: {
      tasks: { sort: "-secret", fields: { title: { type: "text" }, who: { type: "text" }, secret: { type: "text" }, customer: { type: "ref", to: "customers" } } },
      customers: { fields: { name: { type: "text" } } },
    },
    actions: { bump: { steps: [{ update: "tasks", where: "title != ''", set: { title: "=title & '!'" } }, { create: "tasks", set: { title: "mine too", who: "=actor.id" } }] }, own: { on: "tasks", ask: true, steps: [{ set: { title: "z", customer: "=input.customer" } }], input: { customer: { type: "text" } } } },
    roles: { staff: { can: { tasks: { read: { where: "who == actor.id", fields: ["title", "who", "customer"] } } }, run: { bump: true, own: { where: "who == actor.id" } } } },
  });
  const staff = t.member("sato", "staff");
  const customer = t.do(owner, "create", { collection: "customers", data: { name: "HIDDEN CUSTOMER" } }).record.id;
  const boss = t.do(owner, "create", { collection: "tasks", data: { title: "OF THE BOSS", who: "boss" } }).record.id;
  for (const n of [1, 2, 3]) t.do(owner, "create", { collection: "tasks", data: { title: `mine ${n}`, who: "sato", secret: `SECRET ${n}` } });
  const seen: string[] = [];
  for (let cursor: string | undefined; ; ) {
    const page = t.do(staff, "find", { collection: "tasks", limit: 1, ...(cursor ? { cursor } : {}) });
    seen.push(...page.records.map((r: Data) => String(r.title)));
    if (!page.next) break;
    assert.doesNotMatch(Buffer.from(page.next, "base64url").toString(), /SECRET/);
    cursor = page.next;
  }
  assert.deepEqual(seen, ["mine 3", "mine 2", "mine 1"]);
  const forged = Buffer.from(JSON.stringify(["SECRET 2", "z"])).toString("base64url");
  refuses("invalid", () => t.do(staff, "find", { collection: "tasks", limit: 1, cursor: forged }));

  const { changes } = t.do(staff, "bump", { preview: true });
  assert.equal(changes.length, 5);
  assert.doesNotMatch(JSON.stringify(changes), /BOSS|SECRET/);
  assert.equal(changes.filter((c: Data) => c.record).length, 4, "their own, and the one it makes");
  refuses("not_found", () => t.do(staff, "own", { id: boss, version: 99, customer }));

  const mine = t.do(staff, "find", { collection: "tasks", limit: 1 }).records[0].id;
  const { change: id } = t.do(staff, "own", { id: mine, customer });
  const page = await (await handle(new Request(`https://x.example/ask/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }), { workspace: t.workspace, blobs: null } as never)).text();
  assert.doesNotMatch(page, /HIDDEN/);
  assert.match(JSON.stringify(t.workspace.requests.slip(id, owner)), /HIDDEN/, "the one who decides sees it");
});

test("strangers cannot fill up the places where apps connect, nor move the links of the workspace", async () => {
  const t = made({ name: "x", collections: { a: { fields: { t: { type: "text" } } } }, roles: { staff: { can: { a: true } } } });
  const send = (path: string, body: string, from: string, type = "application/json", base = "https://x.example", key = "") =>
    handle(new Request(base + path, { method: "POST", headers: { "Content-Type": type, ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body }), { workspace: t.workspace, blobs: null, origin: from } as never);
  const app = JSON.stringify({ redirect_uris: ["https://a.example/"] });
  let last = 0;
  for (let i = 0; i < 40; i++) last = (await send("/oauth/register", app, `2001:db8:1:2::${i}`)).status;
  assert.equal(last, 429);
  assert.equal((await send("/oauth/register", app, "192.0.2.1")).status, 201);
  assert.equal((await send("/oauth/register", JSON.stringify({ redirect_uris: ["https://a.example/"], client_name: "x".repeat(400_000) }), "192.0.2.1")).status, 413);
  const left = Number(t.db.all("SELECT count(*) n FROM oauth WHERE kind = 'client' AND expires_at > ?", new Date(Date.now() + 2 * 3_600_000).toISOString())[0]!.n);
  assert.equal(left, 0, "an app nobody connected with is soon forgotten");

  t.member("sato", "staff");
  const [boss, staff] = ["owner", "sato"].map((member) => t.do(owner, "issue_key", { member }).key as string);
  await send("/api/describe", "{}", "", undefined, undefined, boss);
  await send("/api/describe", "{}", "", undefined, "https://evil.example", staff);
  assert.equal(t.workspace.base, "https://x.example");
});

test("a file somebody cannot open does not open through a record that others change, bring back or release", () => {
  const t = made({
    name: "x", collections: { posts: { fields: { title: { type: "text" }, body: { type: "markdown" } } }, notes: { fields: { title: { type: "text" }, file: { type: "file" } } } },
    roles: { writer: { can: { posts: true } }, public: { can: { posts: "read" } } },
  });
  const writer = t.member("sato", "writer");
  const file = "file_1mag35600v670qbe27mbw";
  t.workspace.shelf.add(owner, { id: file, name: "private.pdf", type: "application/pdf", size: 1 }, "own");
  t.do(owner, "create", { collection: "notes", data: { title: "private", file } });
  const shown = () => t.workspace.shelf.canOpen(PUBLIC, file);
  const made1 = t.do(writer, "create", { collection: "posts", data: { title: "a", body: `![](/files/${file})` } });
  const id = made1.record.id;
  assert.equal(shown(), false);
  t.do(banto, "update", { collection: "posts", id, data: { title: "b" } });
  assert.equal(shown(), false, "after an edit of another field");
  const gone = t.do(banto, "delete", { collection: "posts", id });
  t.do(banto, "undo", { change: gone.change });
  assert.equal(shown(), false, "after an undo");
  t.do(banto, "update", { collection: "posts", id, data: { body: "" } });
  t.do(banto, "restore", { collection: "posts", id, version: 1 });
  assert.equal(shown(), false, "after going back to an earlier version");
  t.do(banto, "update", { collection: "posts", id, data: { body: "" } });
  const plan = t.do(writer, "prepare", { name: "p", steps: [{ op: "update", collection: "posts", id, data: { body: `/files/${file}` } }] });
  assert.equal(t.workspace.shelf.canOpen(writer, file), false, "naming it in prepared changes opens nothing either");
  t.do(owner, "release", { change: plan.change });
  assert.equal(shown(), false, "after somebody else released it");
  t.do(owner, "update", { collection: "posts", id, data: { body: "" } });
  t.do(owner, "update", { collection: "posts", id, data: { body: `/files/${file}` } });
  assert.equal(shown(), true, "written by someone who may open it");
});

test("names cannot be exchanged under a confirmation, and the time zone it counts by does not change by itself", () => {
  const t = made({
    name: "x", collections: { pay: { fields: { state: { type: "select", options: ["yes", "no"], labels: { yes: "OK", no: "NO" } }, fee: { type: "number", label: "Fee" }, total: { type: "number", label: "Total" }, on: { type: "date" }, memo: { type: "text" } }, ask: { update: "on < today()" } }, free: { fields: { s: { type: "select", options: ["a", "b"] } } } },
  });
  assert.ok(change(t, { pay: { fields: { state: { labels: { yes: "NO", no: "OK" } } } } }).state === "waiting");
  assert.ok(change(t, { pay: { fields: { fee: { label: "Total" }, total: { label: "Fee" } } } }).state === "waiting");
  assert.ok(t.do(banto, "apply", { patch: { timezone: "Asia/Tokyo" } }).state === "waiting");
  // One step at a time is no way around it.
  assert.ok(change(t, { pay: { fields: { fee: { label: "tmp" } } } }).state === "waiting");
  assert.ok(change(t, { pay: { fields: { extra: { type: "number", label: "Fee" } } } }).state === "waiting");
  assert.ok(change(t, { pay: { fields: { state: { options: ["yes", "no", "maybe"], labels: { maybe: "OK" } } } } }).state === "waiting");
  assert.ok(t.do(banto, "apply", { patch: {}, rename: { "pay.memo": "Fee" } }).state === "waiting");
  assert.ok(change(t, { pay: { fields: { state: { options: ["yes", "no", "later"], labels: { later: "Later" } }, note: { type: "text" }, fee: { description: "for us" } } }, free: { fields: { s: { label: "S", labels: { a: "b" } } } } }).revision);
});

test("a device that is stopped closes what it opened, and a key does not take its place", () => {
  const t = made({ name: "x", collections: { a: { faceId: true, ask: { create: true }, fields: { t: { type: "text" } } } } });
  const { id: connection } = t.workspace.people.newKey("owner", "Claude (MCP)", "mcp", 30);
  t.workspace.people.startSession(owner, connection, "owner");
  const { change: id } = t.do(banto, "create", { collection: "a", data: { t: "x" } });
  refuses("forbidden", () => t.do(owner, "decide", { change: id, approve: true }), /device/);
  assert.equal(t.do(owner, "decide", { change: id, approve: false }).state, "declined");
  const done = t.do(owner, "revoke_key", { id: "k" });
  assert.deepEqual(done.connections.map((c: Data) => c.id), [connection]);
  assert.equal(t.workspace.people.sessionOf(connection), null);
});

test("one question cannot cost more than a few would, and the journal shows no more than its reader may read", async () => {
  const t = made({
    name: "x", collections: {
      customers: { fields: { name: { type: "text" }, secret: { type: "text" }, tags: { type: "select", options: ["a", "b"], multiple: true }, areas: { type: "select", options: ["a", "b"], multiple: true }, total: { type: "rollup", from: "orders", via: "customer", op: "count" } } },
      orders: { fields: { customer: { type: "ref", to: "customers" }, who: { type: "text" } } }, salaries: { fields: { amount: { type: "number" } } },
    },
    roles: { public: { can: { customers: { read: { fields: ["name", "tags", "areas", "total"] } } } }, staff: { journal: true, can: { customers: { read: { fields: ["name"] } }, orders: { read: { where: "who == actor.id" } } } } },
  });
  const ask = (input: Data) => t.do(PUBLIC, "summarize", { collection: "customers", ...input });
  refuses("invalid", () => ask({ measures: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`m${i}`, "count()"])) }));
  refuses("invalid", () => ask({ measures: Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`m${i}`, `sum(total + ${i})`])) }));
  refuses("invalid", () => ask({ group: ["tags", "areas"] }));
  refuses("invalid", () => ask({ where: Array(20).fill("total > 1").join(" and ") }));
  assert.equal(ask({ group: ["tags"], measures: { n: "sum(total)" }, where: "total >= 0" }).rows.length, 0);
  let deep: unknown = 1;
  for (let i = 0; i < 5000; i++) deep = [deep];
  refuses("invalid", () => t.do(banto, "create", { collection: "customers", data: { name: deep } }), /levels/);

  t.do(owner, "create", { collection: "customers", data: { name: "SEEN", secret: "HIDDEN" } });
  t.do(owner, "create", { collection: "salaries", data: { amount: 987654321 } });
  t.do(owner, "create", { collection: "orders", data: { who: "boss-HIDDEN" } });
  t.do(owner, "create", { collection: "orders", data: { who: "sato" } });
  const text = JSON.stringify(t.do(t.member("sato", "staff"), "changes", { state: "done" }));
  assert.match(text, /SEEN/);
  assert.match(text, /"who":"sato"/);
  assert.doesNotMatch(text, /HIDDEN|987654321/);

  const big = await handle(new Request("https://x.example/api/load", { method: "POST", headers: { "Content-Type": "application/json" }, body: new Uint8Array(3 * 1024 * 1024) }), { workspace: t.workspace, blobs: null } as never);
  assert.equal(big.status, 413, "nobody without the right gets 64 MB read");
});

test("whatever comes out to someone and however a field gets into it, one they may not read asks a person", () => {
  const read = { read: { fields: ["name", "info", "boss"] } };
  /** Where the field info comes out, each to people who may not read salary. */
  const places: Record<string, Data> = {
    members: { roles: { staff: { can: { staff: read } } } },
    visitors: { roles: { public: { can: { staff: read } } } },
    answers: { roles: { public: { can: { staff: { read: { fields: ["name", "boss"] } } }, run: { say: true } } }, actions: { say: { on: "staff", steps: [{ set: { n: 1 } }], answer: { x: "=target.info" } } } },
    refusals: { roles: { public: { can: { staff: { read: { fields: ["name", "boss"] } } }, run: { say: true } } }, actions: { say: { on: "staff", input: { q: { type: "text" } }, require: [{ check: "info > input.q", message: "No" }], steps: [{ set: { n: 1 } }] } } },
    searches: { roles: { public: { can: { staff: { read: { fields: ["name", "boss"] } } }, run: { say: true } } }, actions: { say: { input: { q: { type: "text" } }, steps: [{ find: "staff", as: "x", where: "info > input.q", message: "No" }] } } },
    rules: { roles: { clerk: { can: { staff: { read: { fields: ["name", "boss"] }, update: { fields: ["name"] } } } } } },
    freeTimes: { roles: { public: { can: { staff: { read: { fields: ["name", "boss"] }, free: true } } } } },
    titles: { roles: { clerk: { can: { staff: { read: { fields: ["name", "boss"] } } } } }, actions: { tell: { on: "staff", steps: [{ tell: "clerk", title: "=info" }] } } },
    texts: { roles: { clerk: { can: { staff: { read: { fields: ["name", "boss"] } } } } }, actions: { tell: { on: "staff", steps: [{ tell: "=boss", title: "A", text: "=target.info" }] } } },
    lists: { roles: { clerk: { can: { staff: { read: { fields: ["name", "boss"] } } } } }, actions: { tell: { steps: [{ tell: "clerk", title: "A", list: { from: "staff", where: "true", line: "=info" } }] } } },
    chosen: { roles: { clerk: { can: { staff: { read: { fields: ["name", "boss"] } } } } }, actions: { tell: { steps: [{ tell: "clerk", title: "A", list: { from: "staff", where: "info == 'x'", line: "=name" } }] } } },
    repeats: { roles: { clerk: { can: { staff: { read: { fields: ["name", "boss"] } } } } }, actions: { tell: { steps: [{ each: { from: "staff" }, tell: "clerk", title: "=item.info" }] } } },
    chosenEach: { roles: { clerk: { can: { staff: { read: { fields: ["name", "boss"] } } } } }, actions: { tell: { steps: [{ each: { from: "staff", where: "info == 'x'" }, tell: "clerk", title: "=item.name" }] } } },
    hooks: { hooks: { out: { on: "staff.update", url: "https://out.example/x", body: { deep: [{ i: "=info" }] } } } },
  };
  const formula = (expr: string) => ({ type: "formula", expr });
  /** How salary gets into info. The second field is one between. */
  const ways: Record<string, Data> = {
    itself: { info: formula("name & salary") },
    between: { inner: formula("name & salary") },
    condition: { info: formula("if(salary > 10, name, '')") },
    another: { info: formula("name & boss.salary") },
    sum: { info: { type: "rollup", from: "staff", via: "boss", op: "sum", field: "salary", expr: null } },
    max: { info: { type: "rollup", from: "staff", via: "boss", op: "max", field: "inner", expr: null }, inner: formula("salary") },
    fresh: { more: formula("salary"), info: formula("more") },
    swapped: { extra: formula("salary") },
    counted: { info: { type: "rollup", from: "staff", via: "boss", op: "count", where: "salary > 10", expr: null } },
    countedBetween: { inner: { type: "rollup", from: "staff", via: "boss", op: "count", where: "extra == 'x'", expr: null }, extra: formula("salary") },
  };
  const harmless: Data[] = [{ info: formula("lower(name)") }, { inner: formula("upper(name) & name") }, { info: { type: "rollup", from: "staff", via: "boss", op: "count", expr: null } }, { apart: formula("salary") }, { salary: { label: "Pay" } }];
  for (const [place, more] of Object.entries(places)) {
    const t = made({ name: "x", collections: { staff: { fields: {
      name: { type: "text" }, from: { type: "date" }, to: { type: "date" }, n: { type: "number" }, salary: { type: "number" }, boss: { type: "ref", to: "staff" }, extra: formula("name"), inner: formula("name & extra"), info: formula("inner"),
    }, ...(place === "rules" ? { rules: [{ check: "name != info", message: "No" }] } : {}), ...(place === "freeTimes" ? { noOverlap: [{ by: ["boss"], from: "from", to: "to", where: "info != 'x'", message: "No" }] } : {}) } }, ...more });
    const plan = (fields: Data) => t.do(banto, "plan", { patch: { collections: { staff: { fields } } } });
    for (const [way, fields] of Object.entries(ways)) assert.equal(plan(fields).needsApproval, true, `${way} to ${place}`);
    for (const fields of harmless) assert.ok(!plan(fields).needsApproval, `${JSON.stringify(fields)} to ${place}`);
    // A person agreed to show which side of a line it is on. Moving the line is daily work. The value itself is something else, except where it is only compared with 'x'.
    t.do(owner, "apply", { patch: { collections: { staff: { fields: { inner: formula("if(salary > 5000, 'high', 'low')") } } } } });
    assert.equal(plan({ inner: formula("'' & salary") }).needsApproval ?? false, !place.startsWith("chosen"), `more to ${place}`);
    assert.equal(plan({ inner: formula("if(salary > 0, extra, '') & salary") }).needsApproval ?? false, !place.startsWith("chosen"), `both to ${place}`);
    assert.ok(!plan({ inner: formula("if(salary > 6000, 'very high', if(salary > 3000, 'high', 'low'))") }).needsApproval, `another line to ${place}`);
    assert.ok(!plan({ info: formula("inner & inner") }).needsApproval, `around it to ${place}`);
    assert.ok(!plan({ inner: { label: "Range" }, extra: formula("name & name") }).needsApproval, `beside it to ${place}`);
  }

  // The place itself can look at the field.
  const looks = made({ name: "x", collections: {
    rooms: { fields: { name: { type: "text" }, secret: { type: "number" } } },
    stays: { fields: { room: { type: "ref", to: "rooms" }, from: { type: "date" }, to: { type: "date" }, vip: { type: "boolean" }, n: { type: "number" } }, noOverlap: [{ by: ["room"], from: "from", to: "to", message: "No" }], rules: [{ check: "n >= 0", message: "No" }] } },
    actions: { look: { input: { q: { type: "number" } }, steps: [{ find: "rooms", as: "x", where: "name == 'A'", message: "No" }] } },
    roles: { public: { can: { rooms: { read: { fields: ["name"] } }, stays: { free: true, create: { fields: ["n", "room"] } } }, run: { look: true } } } });
  const change = (patch: Data) => !!looks.do(banto, "plan", { patch }).needsApproval;
  const overlap = (more: Data) => ({ collections: { stays: { noOverlap: [{ by: ["room"], from: "from", to: "to", message: "No", ...more }] } } });
  const rules = (...checks: string[]) => ({ collections: { stays: { rules: checks.map((check) => ({ check, message: "No" })) } } });
  const find = (where: string) => ({ actions: { look: { steps: [{ find: "rooms", as: "x", where, message: "No" }] } } });
  assert.deepEqual([overlap({ max: "room.secret" }), overlap({ where: "vip" }), overlap({ max: 2 })].map(change), [true, true, false]);
  assert.deepEqual([rules("n < room.secret"), rules("n >= 0", "from <= to"), rules("empty(room.name) or n > 1", "n >= 0"), rules("vip or empty(vip)")].map(change), [true, false, false, false]);
  assert.deepEqual([find("name == 'A' and secret > input.q"), find("name == 'A' and secret > 5"), find("name == input.q")].map(change), [true, false, false]);

  // Someone who writes a field chooses what is compared as well, and whoever sees every booking may ask when something is free.
  const member = made({ name: "x", collections: {
    rooms: { fields: { secret: { type: "number" } } },
    emp: { fields: { name: { type: "text" }, n: { type: "number" }, half: formula("n * 1"), salary: { type: "number" }, room: { type: "ref", to: "rooms" }, from: { type: "date" }, to: { type: "date" }, hired: { type: "date" }, left: { type: "date" } }, noOverlap: [{ by: ["room"], from: "from", to: "to", message: "No" }] },
    stays: { fields: { room: { type: "ref", to: "rooms" }, from: { type: "date" }, to: { type: "date" } }, noOverlap: [{ by: ["room"], from: "from", to: "to", message: "No" }] } },
    actions: { put: { on: "emp", input: { q: { type: "date" } }, steps: [{ set: { left: "=input.q", hired: "=today()" } }] }, look: { on: "emp", steps: [{ find: "emp", as: "x", where: "name == 'A'", message: "No" }] } },
    roles: { staff: { can: { emp: { read: { fields: ["name", "n", "from", "to"] }, free: true, update: { fields: ["n"] } }, stays: "read" }, run: { look: true, put: true } } } });
  const says = (patch: Data) => !!member.do(banto, "plan", { patch }).needsApproval;
  assert.deepEqual([{ require: [{ check: "n < salary", message: "No" }] }, { steps: [{ find: "emp", as: "x", where: "salary > n", message: "No" }] }, { require: [{ check: "salary > 0", message: "No" }] }].map((look) => says({ actions: { look } })), [true, true, false]);
  assert.deepEqual(["coalesce(half, 0) < salary", "salary > 0 or empty(left)", "from <= to", "salary > 0 or empty(hired)"].map((check) => says({ collections: { emp: { rules: [{ check, message: "No" }] } } })), [true, true, false, false]);
  assert.deepEqual([{ from: "hired", to: "left" }, { from: "from", to: "to", max: 2 }].map((o) => says({ collections: { emp: { noOverlap: [{ by: ["room"], message: "No", ...o }] } } })), [true, false]);
  assert.ok(says({ collections: { stays: { noOverlap: [{ by: ["room"], from: "from", to: "to", max: "room.secret", message: "No" }] } } }));

  // Agreeing to one field is not agreeing to a second one beside it. Many together would give the value.
  const wide = made({ name: "x", collections: { teams: { fields: { name: { type: "text" }, rich: { type: "rollup", from: "staff", via: "team", op: "count", where: "pay > 5000" } } }, staff: { fields: { team: { type: "ref", to: "teams" }, pay: { type: "number" } } } },
    roles: { staff: { can: { teams: "read" } } } });
  wide.do(owner, "apply", { patch: { roles: { staff: { can: { teams: { read: { fields: ["name", "rich"] } } } } } } });
  const second = (name: string, where: string) => wide.do(banto, "plan", { ...(name === "rich" ? {} : { show: { [`teams.${name}`]: ["staff"] } }), patch: { collections: { teams: { fields: { [name]: { type: "rollup", from: "staff", via: "team", op: "count", where } } } } } }).needsApproval;
  assert.equal(second("poor", "pay < 1000"), true);
  assert.ok(!second("rich", "pay > 6000"));

  // Someone who reads only their own records does not get those of others.
  const own = made({ name: "x", collections: { teams: { fields: { name: { type: "text" } } }, staff: { fields: { team: { type: "ref", to: "teams" }, pay: { type: "number" }, twice: formula("pay") } } },
    roles: { staff: { can: { teams: "read", staff: { read: { where: "id == actor.id" } } } } } });
  const asks = (patch: Data, show?: Data) => !!own.do(banto, "plan", { patch, ...(show ? { show } : {}) }).needsApproval;
  assert.ok(!asks({ collections: { staff: { fields: { twice: { expr: "pay * 2" } } } } }));
  assert.ok(!asks({ collections: { teams: { fields: { people: { type: "rollup", from: "staff", via: "team", op: "count" } } } } }, { "teams.people": ["staff"] }));
  const most = { collections: { teams: { fields: { most: { type: "rollup", from: "staff", via: "team", op: "max", field: "twice" } } } } };
  assert.deepEqual([asks(most), asks(most, { "teams.most": ["staff"] })], [false, true]);
  assert.ok(!asks({ collections: { teams: { fields: { code: { type: "text" } } } } }));

  // What is created without the field gets the default, and with it who sees it.
  const sees = made({ name: "x", collections: { posts: { fields: { state: { type: "select", options: ["draft", "out"], default: "draft" }, text: { type: "text" } } } }, roles: { public: { can: { posts: { read: { where: "state == 'out'" } } } } } });
  assert.ok(sees.do(banto, "plan", { patch: { collections: { posts: { fields: { state: { default: "out" } } } } } }).needsApproval);
  assert.ok(!sees.do(banto, "plan", { patch: { collections: { posts: { fields: { text: { default: "out" } } } } } }).needsApproval);
});

test("a default may point to what its writer cannot see, and what they send may not", () => {
  const t = made({ name: "x", collections: {
    series: { fields: { name: { type: "text" }, last: { type: "rollup", from: "req", via: "series", op: "max", field: "no" } } },
    people: { fields: { name: { type: "text" }, sec: { type: "ref", to: "series" }, photo: { type: "file" } } },
    req: { fields: { p: { type: "ref", to: "people" }, open: { type: "ref", to: "series" }, series: { type: "ref", to: "series", locked: true, default: "=p.sec" }, photo: { type: "file", default: "=p.photo" }, no: { type: "number", locked: true, default: "=coalesce(series.last, 0) + 1" } } },
  }, actions: { file: { input: { p: { type: "ref", to: "people" } }, steps: [{ create: "req", set: { p: "=input.p" } }] } },
  roles: { staff: { undo: true, can: { req: true, people: { read: { fields: ["name"] } } }, run: { file: true } } } });
  const staff = { id: "s", name: "s", role: "staff", kind: "person" as const };
  const series = t.do(owner, "create", { collection: "series", data: { name: "A" } }).record.id;
  const photo = "0".repeat(32);
  t.workspace.shelf.add(owner, { id: photo, name: "a.png", type: "image/png", size: 1 }, "own");
  const p = t.do(owner, "create", { collection: "people", data: { name: "P", sec: series, photo } }).record.id;
  const id = t.do(staff, "create", { collection: "req", data: { p } }).record.id;
  t.do(staff, "file", { p });
  assert.deepEqual(t.do(owner, "find", { collection: "req", sort: "no" }).records.map((r: Data) => [r.series, r.no]), [[series, 1], [series, 2]]);
  refuses("invalid", () => t.do(staff, "create", { collection: "req", data: { p, open: series } }), /there is no/i);
  t.do(owner, "update", { collection: "req", id, data: { open: series } });
  t.do(owner, "update", { collection: "req", id, data: { open: null } });
  assert.equal(t.do(staff, "restore", { collection: "req", id, version: 2 }).record.open, series, "it pointed there before");
});

test("a condition of a role that lets in less goes through, anything uncertain asks", () => {
  const roles = (where: string) => ({ staff: { can: { p: { read: { where } } } } });
  const goes = (from: string, to: string) => {
    const t = made({ name: "x", collections: { p: { fields: { a: { type: "text" }, b: { type: "boolean" }, n: { type: "number" } } } }, roles: roles(from) });
    return !t.do(banto, "plan", { patch: { roles: roles(to) } }).needsApproval;
  };
  for (const [from, to] of [["(a == actor.id or b) and n > 1", "a == actor.id and n > 1"], ["a == actor.id", "n > 1 and a == actor.id"], ["n > 1", "n > 5 and b"], ["a == 'x' or b", "b"]] as const) {
    assert.ok(goes(from, to), `${from} to ${to}`);
    assert.ok(!goes(to, from), `${to} to ${from}`);
  }
  for (const [from, to] of [["a == actor.id", "a == 'x'"], ["not (a == 'x' or b)", "not b"], ["a == actor.id and b", "a == actor.id or b"], ["n > 1", "n >= 1"], ["n < 5", "n < 6"]] as const) assert.ok(!goes(from, to), `${from} to ${to}`);
  // Chains as long as they may be are looked at quickly.
  const chain = (op: string) => Array.from({ length: 120 }, (_, i) => `n == ${i}`).join(` ${op} `);
  assert.ok(!goes(chain("and"), `${chain("or")} and b`));
});

test("a patch cannot reach behind the blueprint", () => {
  for (const name of ["__proto__", "constructor", "prototype"]) {
    const made = mergePatch({ roles: {} }, JSON.parse(`{ "${name}": { "ask": 1 }, "roles": { "${name}": { "ask": 1 } } }`)) as { roles: object };
    assert.deepEqual([made, Object.getPrototypeOf(made) === Object.prototype, Object.getPrototypeOf(made.roles) === Object.prototype], [{ roles: {} }, true, true]);
  }
});

test("the time zone does not change by itself when any confirmation goes by the clock, however it says so", () => {
  for (const ask of ["time(at) > '18:00'", "weekday(at) > 5", "days(at, today()) > 3", "year(now()) > '2000'", "at < '2027-01-01'", "today() > '2020-01-01'", "late", "month(at) == '2027-01'"]) {
    const t = made({ name: "x", collections: { p: { fields: { at: { type: "datetime" }, ...(ask === "late" ? { late: { type: "formula", expr: "time(at) > '20:00'" } } : {}) }, ask: { update: ask } } } });
    assert.ok(t.do(banto, "plan", { patch: { timezone: "Asia/Tokyo" } }).needsApproval, ask);
  }
  for (const [ask, more] of [["n > 3", "n"], ["days(at, now()) > 3", "len(name)"]] as const) {
    const t = made({ name: "x", collections: { p: { fields: { n: { type: "number" }, at: { type: "datetime" }, name: { type: "text" }, more: { type: "formula", expr: more } }, ask: { update: ask } } } });
    assert.ok(!t.do(banto, "plan", { patch: { timezone: "Asia/Tokyo" } }).needsApproval, more);
  }
});

test("a question that would keep everyone waiting is turned away before it begins", () => {
  const t = made({ name: "x", collections: {
    pages: { fields: { text: { type: "markdown" } } },
    posts: { fields: { name: { type: "text" }, text: { type: "text" }, at: { type: "datetime" }, n: { type: "number" }, page: { type: "ref", to: "pages" } } },
  }, roles: { public: { can: { posts: "read", pages: "read" }, limit: "1000/minute" }, staff: { can: { posts: "read" } } } });
  const page = t.do(owner, "create", { collection: "pages", data: { text: "word ".repeat(3000) } }).record.id;
  t.do(owner, "create", { collection: "posts", data: { name: "a", text: "lorem ".repeat(300), at: "2027-01-01T00:00:00Z", n: 1, page } });
  const several = (n: number, one: (i: number) => string) => Array.from({ length: n }, (_, i) => one(i)).join(" or ");
  const heavy: Data[] = [
    { where: several(40, (i) => `contains(text, '#${i}')`) },
    { where: several(40, (i) => `weekday(add(at, ${i}, 'days')) == 9`) },
    { where: several(8, (i) => `contains(page.text, '#${i}')`) },
    { where: several(40, (i) => `(name & text) == '${i}'`) },
  ];
  const spread = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`m${i}`, `sum(if(contains(text, '#${i}') or contains(text, '%${i}'), 1, 0))`]));
  // With few records nothing of this takes long.
  for (const q of heavy) t.do(PUBLIC, "find", { collection: "posts", ...q });
  t.do(PUBLIC, "summarize", { collection: "posts", measures: spread });
  const columns = t.db.all("SELECT name FROM pragma_table_info('c_posts')").map((c) => (c.name === "id" ? "'p'||i" : `"${String(c.name)}"`));
  t.db.all(`WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM k WHERE i<20000) INSERT INTO c_posts SELECT ${columns.join()} FROM c_posts, k`);
  t.advance(61_000);
  // What a question took is measured. Here, all that come back with nothing took long.
  const { all } = t.workspace.db;
  let found = 0;
  Object.assign(t.workspace.db, { cost: () => (found ? 0 : 0.5), all: (...a: Parameters<typeof all>) => { const rows = all(...a); found = rows.length; return rows; } });
  const first = { collection: "posts", limit: 1 };
  const early = { collection: "posts", limit: 5, where: "n < 5" };
  for (let i = 0; i < 5; i++) [first, early].forEach((q) => t.do(PUBLIC, "find", q));
  const some = { collection: "posts", where: several(10, (i) => `contains(text, '#${i}')`) };
  refuses("too_many", () => { for (let i = 0; i < 40; i++) t.do(PUBLIC, "find", some); });
  assert.equal(t.do(PUBLIC, "find", first).records.length, 1, "what is known to be quick goes on");
  refuses("too_many", () => t.do(PUBLIC, "find", { collection: "posts", limit: 2, where: "n < 7" }));
  t.advance(61_000);
  t.do(PUBLIC, "find", some);
  refuses("too_many", () => { for (let i = 0; i < 1000; i++) t.do(PUBLIC, "find", { collection: "posts", where: "contains(text, 'zz')" }); });
  for (let i = 0; i < 100; i++) t.do(PUBLIC, "find", early);
  t.advance(61_000);
  t.do(PUBLIC, "find", { collection: "posts", where: "n > 5 and n < len(today())" });
  // What finds no index reads everything, and counts when it is repeated without end.
  refuses("too_many", () => { for (let i = 0; i < 1000; i++) t.do(PUBLIC, "find", { collection: "posts", where: "n > 5 and n < len(today())" }); });
  t.advance(61_000);
  for (const q of heavy) refuses("too_large", () => t.do(PUBLIC, "find", { collection: "posts", ...q }), /seconds/);
  refuses("too_large", () => t.do(PUBLIC, "summarize", { collection: "posts", measures: spread }), /seconds/);
  assert.equal(t.do(PUBLIC, "find", { collection: "posts", where: "contains(text, 'zzz') or page.id == 'x'" }).records.length, 0);
  assert.equal(t.do(PUBLIC, "find", { collection: "posts", where: `name in [${Array.from({ length: 200 }, (_, i) => `'${i}'`).join()}]` }).records.length, 0);
});

test("before a person agrees, whoever asks sees what comes of it only as far as they could work it out", async () => {
  const t = open({
    name: "x",
    collections: {
      clients: { fields: { name: { type: "text" }, income: { type: "number" } } },
      intros: { fields: { client: { type: "ref", to: "clients" }, n: { type: "number" }, ok: { type: "date", locked: true }, note: { type: "text", locked: true }, more: { type: "text", locked: true }, twice: { type: "formula", expr: "if(ok != null, n * 2, n)" }, shown: { type: "formula", expr: "if(ok != null, client.income, null)" } } },
      papers: { fields: { about: { type: "text" }, sum: { type: "number" } } },
    },
    actions: {
      tell_income: { on: "intros", ask: true, steps: [{ set: { ok: "=today()", note: "='It is ' & client.income" } }, { set: { more: "=note & '!'" } }], answer: { income: "=client.income", twice: "=twice", thanks: "Noted" } },
      write_down: { on: "intros", input: { words: { type: "text", default: "='' & target.client.income" } }, ask: true, steps: [{ create: "papers", set: { about: "=input.words", sum: "=target.n" } }] },
      at_once: { on: "intros", steps: [{ set: { ok: "=today()" } }] },
    },
    roles: { adviser: { can: { clients: { read: { fields: ["name"] } }, intros: { read: true, update: { fields: ["n"] } }, papers: "read" }, run: { tell_income: true, write_down: true, at_once: true } } },
  });
  inUse(t.workspace);
  const sano = t.member("sano", "adviser");
  const client = t.do(owner, "create", { collection: "clients", data: { name: "Ann", income: 4321 } }).record.id;
  const id = t.do(owner, "create", { collection: "intros", data: { client, n: 5 } }).record.id;
  t.do(owner, "apply", { patch: { roles: { adviser: { can: { intros: { read: { fields: ["client", "n", "ok", "note", "more", "twice", "shown"] } } } } } } });
  const quiet = (answer: unknown) => (assert.doesNotMatch(JSON.stringify(answer), /4321/), answer as any);

  const tried = quiet(t.do(sano, "tell_income", { id, preview: true }));
  assert.deepEqual(tried.changes[0].after, { ok: tried.changes[0].after.ok });
  assert.deepEqual([tried.computed, tried.answer], [[{ collection: "intros", record: id, before: { twice: 5 }, after: { twice: 10 } }], { twice: 10, thanks: "Noted" }]);
  assert.equal(quiet(t.do(sano, "write_down", { id, preview: true })).changes[0].after.sum, 5);
  // Whoever would decide sees all of it, and so does whoever needs nobody.
  assert.match(JSON.stringify(t.do(owner, "tell_income", { id, preview: true })), /4321/);
  assert.equal(t.do(sano, "at_once", { id, preview: true }).computed[0].after.shown, 4321);

  // The same however it is put together, and on the pages that need no sign-in.
  const steps = [{ op: "tell_income", id }];
  quiet(t.do(sano, "prepare", { steps, preview: true }));
  const { change } = quiet(t.do(sano, "prepare", { name: "all", steps }));
  quiet(t.do(sano, "changes", { change }));
  quiet(t.do(sano, "release", { change, preview: true }));
  quiet(t.do(sano, "release", { change, at: "2030-01-01T00:00", preview: true }));
  const { path } = t.do(sano, "preview_link", { change });
  quiet(t.workspace.drafts.comparison(t.workspace.drafts.look(String(path).split("/")[2]!)));
  const asked = quiet(t.do(sano, "tell_income", { id }));
  quiet(t.do(sano, "changes", { change: asked.change }));
  assert.equal(quiet(t.workspace.requests.slip(asked.change, null)).hidden, true);
  assert.match(JSON.stringify(t.workspace.requests.slip(asked.change, owner)), /4321/);
  t.do(owner, "decide", { change: asked.change, approve: true });
  assert.equal(t.do(sano, "get", { collection: "intros", id }).record.shown, 4321);
});

test("a name that a waiting step takes from a hidden field is not told before a person agreed", async () => {
  const t = open({
    name: "x",
    collections: {
      people: { fields: { name: { type: "text" }, secret: { type: "text" } } },
      jobs: { title: "memo", fields: { who: { type: "ref", to: "people" }, memo: { type: "text" }, next: { type: "ref", to: "jobs" } } },
      calls: { fields: { job: { type: "ref", to: "jobs" }, n: { type: "number" } } },
    },
    actions: { mark: { on: "jobs", ask: true, steps: [{ set: { memo: "='' & who.secret" } }, { create: "calls", as: "made", set: { job: "=target.id", n: 1 } }] } },
    roles: { staff: { can: { people: { read: { fields: ["name"] } }, jobs: { read: true, create: true, update: true }, calls: { read: true, create: true } }, run: { mark: true } } },
  });
  inUse(t.workspace);
  const mi = t.member("mi", "staff");
  const who = t.do(owner, "create", { collection: "people", data: { name: "Ann", secret: "Zorro" } }).record.id;
  const id = t.do(owner, "create", { collection: "jobs", data: { who, memo: "Old" } }).record.id;
  const quiet = (answer: unknown) => (assert.doesNotMatch(JSON.stringify(answer), /Zorro/), answer as any);
  const page = (change: string) => t.workspace.drafts.comparison(t.workspace.drafts.look(String(t.do(mi, "preview_link", { change }).path).split("/")[2]!)) as any;

  quiet(t.do(mi, "mark", { id, preview: true }));
  const { change } = quiet(t.do(mi, "prepare", { steps: [{ op: "mark", id }] }));
  const seen = quiet(page(change));
  assert.deepEqual([seen.changes[0].title, seen.names[id]], ["Old", "Old"], "it goes by what it is called now");
  quiet(t.do(mi, "changes", { change }));
  quiet(t.do(mi, "release", { change, preview: true }));
  quiet(t.workspace.requests.slip(quiet(t.do(mi, "mark", { id })).change, null));

  // A record that is only planned has its name from the plan.
  const both = t.do(mi, "prepare", { steps: [{ op: "create", collection: "jobs", data: { memo: "Brand new" } }] });
  const made = page(both.change).changes[0].record;
  const more = t.do(mi, "prepare", { change: both.change, steps: [{ op: "create", collection: "calls", data: { job: made, n: 2 } }] });
  assert.equal(page(more.change).names[made], "Brand new");
});

test("whoever may not read the journal finds what they did themselves, by collection and record too, and nothing of what they may not see", () => {
  const t = open({ name: "x", collections: { a: { fields: { n: { type: "text" } } }, b: { fields: { n: { type: "text" } } } }, roles: { staff: { can: { a: { read: true, create: true }, b: { create: true } } } } });
  const staff = t.member("mi", "staff");
  const [mine, hidden] = ["a", "b"].map((collection) => t.do(staff, "create", { collection, data: { n: "x" } }));
  const theirs = t.do(owner, "create", { collection: "a", data: { n: "y" } });
  const found = (input: Data) => t.do(staff, "changes", input).changes.map((c: Data) => c.change);
  assert.deepEqual([{}, { collection: "a" }, { collection: "a", id: mine!.record.id }, { collection: "a", id: theirs.record.id }, { collection: "b" }, { collection: "b", id: hidden!.record.id }].map(found),
    [[mine!.change], [mine!.change], [mine!.change], [], [], []]);
});
