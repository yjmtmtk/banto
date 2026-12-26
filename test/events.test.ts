import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Backend, handle } from "../src/http.ts";
import { fileBlobs } from "../src/node.ts";
import { DAY, HOUR } from "../src/time.ts";
import type { Actor, Data } from "../src/types.ts";
import { banto, inUse, open, owner, refuses } from "./helpers.ts";

/** A shop that takes down who exported customers and who opened a contract. The records cannot be changed, and go after a year. */
const shop = (more: Data = {}): Data => ({
  name: "Shop", timezone: "Asia/Tokyo",
  collections: {
    customers: { label: "Customers", fields: { name: { type: "text", required: true, unique: true }, tel: { type: "text" }, contract: { type: "file" }, secret: { type: "text" } } },
    orders: { fields: { customer: { type: "ref", to: "customers" }, total: { type: "number" } } },
    taken: {
      index: [["file", "by", "createdAt"]],
      lock: { when: "old != true" },
      fields: {
        by: { type: "text" }, ai: { type: "boolean" }, app: { type: "text" }, how: { type: "text" }, what: { type: "text" }, where: { type: "text" }, columns: { type: "text" }, rows: { type: "number" },
        file: { type: "text" }, customer: { type: "ref", to: "customers" }, reason: { type: "text" }, link: { type: "boolean" }, old: { type: "boolean", locked: true },
      },
    },
  },
  actions: {
    log_export: {
      input: { by: { type: "text" }, ai: { type: "boolean" }, app: { type: "text" }, how: { type: "text" }, what: { type: "text" }, where: { type: "text" }, columns: { type: "text" }, rows: { type: "number" }, why: { type: "text" }, link: { type: "boolean" } },
      steps: [{ create: "taken", set: Object.fromEntries(["by", "ai", "app", "how", "what", "where", "columns", "rows", "link"].map((n) => [n, `=input.${n}`]).concat([["reason", "=input.why"]])) }],
    },
    log_open: {
      on: "customers", input: { file: { type: "text" }, by: { type: "text" }, link: { type: "boolean" } },
      steps: [{ create: "taken", unless: "file == input.file and by == input.by and createdAt > now('-1h')", set: { how: "file", what: "customers", file: "=input.file", by: "=input.by", link: "=input.link", customer: "=target.id" } }],
    },
    expire: { on: "taken", require: [{ check: "createdAt < now('-365d')", message: "Not a year yet" }], steps: [{ set: { old: true } }] },
    drop: { on: "taken", require: [{ check: "old", message: "Not a year yet" }], steps: [{ delete: true }] },
  },
  jobs: { expire: { every: "1d", run: "expire", where: "createdAt < now('-365d')" }, drop: { every: "1d", run: "drop", where: "old" } },
  when: {
    exported: { on: "customers.export", run: "log_export", input: { by: "=actor.id", ai: "=actor.kind == 'agent'", app: "=happened.app", how: "=happened.how", what: "=happened.from", where: "=happened.where", columns: "=happened.columns", rows: "=happened.rows", why: "=happened.reason", link: "=happened.link" } },
    opened: { on: "customers.open", run: "log_open", input: { file: "=happened.file", by: "=actor.id", link: "=happened.link" } },
  },
  roles: {
    staff: { can: { customers: { read: { fields: ["name", "tel", "contract"] }, update: true }, orders: true }, undo: true, upload: true },
    lead: { can: { customers: "read", taken: "read" } },
    public: { can: { customers: { read: { where: "name == 'Open'", fields: ["name", "contract"] } } } },
  },
  ...more,
});

function start(more?: Data) {
  const s = open(shop(more));
  const backend: Backend = { workspace: s.workspace, blobs: fileBlobs(mkdtempSync(join(tmpdir(), "obanto-leaving-"))) };
  const staff = s.member("mika", "staff");
  const key = s.do(owner, "issue_key", { member: "mika" }).key as string;
  const http = async (method: string, path: string, headers: Record<string, string> = {}, body?: string) => {
    const res = await handle(new Request(`http://shop.test${path}`, { method, headers: { ...headers, ...(body === undefined ? {} : { "Content-Length": String(body.length) }) }, ...(body === undefined ? {} : { body }) }), backend);
    return { status: res.status, headers: res.headers, text: await res.text() };
  };
  const mine = { Authorization: `Bearer ${key}` };
  const log = () => s.do(owner, "find", { collection: "taken", sort: "createdAt" }).records as Data[];
  const file = async (body = "the contract") => (JSON.parse((await http("POST", "/api/files?name=c.txt", { ...mine, "Content-Type": "text/plain" }, body)).text) as { file: { id: string } }).file.id;
  return { ...s, http, mine, log, file, staff };
}
const agent = (actor: Actor, app = "Claude"): Actor => ({ ...actor, kind: "agent", app });

test("an export is taken down when the file is sent, with who asked for it and what went out", async () => {
  const s = start();
  s.do(banto, "create", { collection: "customers", records: [{ name: "Sato", tel: "1", secret: "x" }, { name: "Kato", tel: "2" }] });
  const { path } = s.do(agent(s.staff), "export_csv", { collection: "customers", where: "name == 'Sato'", columns: { Name: "name", Tel: "tel" }, reason: "New year cards" });
  assert.equal(s.log().length, 0, "a link alone takes nothing out");
  assert.equal((await s.http("HEAD", path)).status, 200);
  assert.equal(s.log().length, 0);
  assert.match((await s.http("GET", path)).text, /Sato,1/);
  const [one, ...none] = s.log();
  assert.equal(none.length, 0);
  assert.partialDeepStrictEqual(one, { by: "mika", ai: true, app: "Claude", how: "csv", what: "customers", where: "name == 'Sato'", columns: "name, tel", rows: 1, reason: "New year cards", link: true, createdBy: "mika" });
  await s.http("GET", path);
  assert.equal(s.log().length, 2, "sent twice, taken down twice");
  assert.equal((await s.http("GET", path.replace(/\.[\w-]+\//, ".wrong/"))).status, 404);
  assert.equal(s.log().length, 2);
  // Those who may read it find it, with who did it. The others do not know there is such a thing.
  assert.equal(s.do(s.member("lead", "lead"), "find", { collection: "taken", where: "what == 'customers' and rows >= 1" }).records.length, 2);
  refuses("not_found", () => s.do(s.staff, "find", { collection: "taken" }));
});

test("customers read through another collection, and the whole workspace, count as well", async () => {
  const s = start();
  const { id } = s.do(banto, "create", { collection: "customers", data: { name: "Sato", tel: "1" } }).record;
  s.do(banto, "create", { collection: "orders", data: { customer: id, total: 5 } });
  await s.http("GET", s.do(s.staff, "export_csv", { collection: "orders", columns: { Total: "total" } }).path);
  assert.equal(s.log().length, 0);
  await s.http("GET", s.do(s.staff, "export_csv", { collection: "orders", columns: { Tel: "customer.tel" } }).path);
  assert.partialDeepStrictEqual(s.log(), [{ what: "orders", columns: "customer.tel", by: "mika" }]);
  s.do(owner, "dump", { table: "c_orders" });
  s.do(owner, "dump", { table: "c_customers" });
  s.do(owner, "dump", { table: "c_customers", offset: 1 });
  s.do(owner, "dump", { table: "c_customers", offset: 500 });
  assert.deepEqual(s.log().slice(1).map((r) => [r.how, r.what, r.by, r.link]), [["dump", "customers", "owner", false], ["dump", "customers", "owner", false]]);
});

test("a file opened is taken down once for an hour, however it is read", async () => {
  const s = start();
  const file = await s.file();
  await s.http("GET", `/files/${file}`, s.mine);
  assert.equal(s.log().length, 0, "nothing uses it yet");
  const { id } = s.do(banto, "create", { collection: "customers", data: { name: "Sato", contract: file } }).record;
  const got = await s.http("GET", `/files/${file}`, s.mine);
  assert.equal(got.text, "the contract");
  assert.partialDeepStrictEqual(s.log(), [{ how: "file", file, by: "mika", customer: id, link: false }]);
  for (const range of ["bytes=0-2", "bytes=3-5", "bytes=6-"]) assert.equal((await s.http("GET", `/files/customers/${id}/contract`, { ...s.mine, Range: range })).status, 206);
  assert.equal(s.log().length, 1);
  s.advance(2 * HOUR);
  assert.equal((await s.http("GET", `/files/${file}`, { ...s.mine, "If-None-Match": got.headers.get("ETag")! })).status, 304);
  assert.equal(s.log().length, 1, "nothing went out");
  await s.http("GET", `/files/${file}`, { ...s.mine, Range: "bytes=1-" });
  assert.equal(s.log().length, 2, "all but the first byte counts too");
});

test("a link to a file names who made it", async () => {
  const s = start();
  const file = await s.file();
  s.do(banto, "create", { collection: "customers", data: { name: "Sato", contract: file } });
  const { path } = s.do(agent(s.staff), "file_link", { id: file });
  assert.equal(s.log().length, 0);
  assert.equal((await s.http("GET", path)).status, 200);
  assert.partialDeepStrictEqual(s.log(), [{ by: "mika", link: true, createdBy: "mika" }]);
  const other = Buffer.from(JSON.stringify({ id: "owner", name: "x", role: "owner", kind: "person" })).toString("base64url");
  assert.equal((await s.http("GET", path.replace(/by=[\w-]+/, `by=${other}`))).status, 404, "nobody can put it on somebody else");
});

test("what visitors may open sets nothing off", async () => {
  const s = start();
  const file = await s.file();
  const { id } = s.do(banto, "create", { collection: "customers", data: { name: "Open", contract: file } }).record;
  assert.equal((await s.http("GET", `/files/customers/${id}/contract`)).status, 200);
  assert.equal(s.log().length, 0);
});

test("when it cannot be taken down, nothing goes out", async () => {
  const s = start();
  const file = await s.file();
  s.do(banto, "create", { collection: "customers", data: { name: "Sato", contract: file } });
  s.do(owner, "apply", { patch: { actions: {
    log_export: { require: [{ check: "input.why != null", message: "Say what it is for" }] },
    log_open: { require: [{ check: "input.by != 'mika'", message: "Not for Mika" }] },
  } } });
  const refused = await s.http("GET", s.do(s.staff, "export_csv", { collection: "customers" }).path);
  assert.equal(refused.status, 409);
  assert.match(refused.text, /Say what it is for/);
  assert.doesNotMatch(refused.text, /Sato/);
  const shut = await s.http("GET", `/files/${file}`, s.mine);
  assert.match(shut.text, /Not for Mika/);
  assert.doesNotMatch(shut.text, /the contract/);
  assert.equal(s.log().length, 0);
  assert.equal((await s.http("GET", s.do(s.staff, "export_csv", { collection: "customers", reason: "Cards" }).path)).status, 200);
});

test("nobody changes or deletes what was taken down, and after a year it goes by itself", async () => {
  const s = start();
  s.do(banto, "create", { collection: "customers", data: { name: "Sato" } });
  await s.http("GET", s.do(s.staff, "export_csv", { collection: "customers" }).path);
  const [{ id }] = s.log() as [{ id: string }];
  const change = s.do(owner, "changes", { collection: "taken" }).changes[0].change as string;
  for (const who of [owner, banto]) {
    refuses("refused", () => s.do(who, "update", { collection: "taken", id, data: { by: "someone" } }));
    refuses("refused", () => s.do(who, "delete", { collection: "taken", id }));
    refuses("refused", () => s.do(who, "undo", { change }));
    refuses("refused", () => s.do(who, "expire", { id }));
    refuses("refused", () => s.do(who, "drop", { id }));
  }
  refuses("refused", () => s.do(s.staff, "undo", { change }));
  s.advance(200 * DAY);
  for (let i = 0; i < 3; i++) s.workspace.tick();
  assert.equal(s.log().length, 1);
  s.advance(170 * DAY);
  for (let i = 0; i < 6; i++) { s.workspace.tick(); s.advance(DAY); }
  assert.equal(s.log().length, 0);
});

test("an AI needs a person to stop or loosen it, not to begin", () => {
  const s = start({ when: {} });
  inUse(s.workspace);
  const asks = (patch: Data) => s.do(banto, "plan", { patch }).needsApproval as unknown;
  const { exported } = shop().when as Data;
  assert.ok(!asks({ when: { exported } }));
  s.do(banto, "apply", { patch: { when: { exported } } });
  assert.ok(asks({ when: { exported: null } }));
  assert.ok(asks({ when: { exported: { if: "false" } } }));
  assert.ok(asks({ actions: { log_export: { steps: [] } } }));
  assert.ok(asks({ collections: { taken: { lock: null } } }));
  assert.ok(!asks({ collections: { taken: { label: "Taken out" } } }));
});

test("a blueprint with a mistake in it says so", () => {
  const s = start();
  const no = (patch: Data, message: RegExp) => assert.match(JSON.stringify(refuses("invalid", () => s.do(owner, "plan", { patch })).toJSON()), message);
  no({ when: { exported: { on: ["customers.export", "customers.create"] } } }, /different kinds/);
  no({ when: { exported: { on: "customers.read" } } }, /customers\.read/);
  no({ when: { exported: { run: "log_open" } } }, /is not about one record of customers/);
  no({ when: { exported: { if: "name == 'x'" } } }, /name/);
  no({ when: { exported: { if: "happened.nothing == 1" } } }, /nothing/);
  no({ actions: { log_export: { ask: true } } }, /asks a person/);
});

// ---- What has happened ----

const said = { type: "text" };
/** Takes down whatever happened, as text. */
const office = (when: Data, more: Data = {}): Data => ({
  name: "Office",
  collections: {
    log: { fields: { text: said } }, tasks: { fields: { name: { type: "text" }, who: { type: "member" } } },
    bills: { fields: { name: { type: "text" }, total: { type: "number" } } },
  },
  actions: {
    jot: { input: { text: said }, steps: [{ create: "log", set: { text: "=input.text" } }] },
    pay: { label: "Pay", on: "bills", ask: "true", steps: [{ set: { total: 0 } }] },
    broken: { on: "bills", require: [{ check: "total > 100", message: "Too small" }], steps: [{ set: { total: 0 } }] },
    hand_over: { input: { from: { type: "member" }, to: { type: "member" } }, steps: [{ update: "tasks", where: "who == input.from", set: { who: "=input.to" } }] },
  },
  roles: { staff: { can: { bills: true, tasks: true }, run: { pay: true } }, lead: { can: { bills: true }, approve: true } },
  when, ...more,
});
const logged = (s: ReturnType<typeof open>) => (s.do(owner, "find", { collection: "log", sort: "createdAt" }).records as Data[]).map((r) => r.text);

test("a request that is declined, and one that waits too long", () => {
  const s = open(office({
    declined: { on: "ask.decline", run: "jot", input: { text: "=happened.what & ' for ' & happened.by & ' declined by ' & happened.decidedBy & ': ' & happened.note" } },
    late: { on: "ask.wait", after: "3d", if: "happened.by != 'lead'", run: "jot", input: { text: "=happened.what & ' waits: ' & happened.reason & ' ' & happened.url" } },
  }));
  s.workspace.base = "https://x.test";
  const [mika, lead] = [s.member("mika", "staff"), s.member("lead", "lead")];
  const bill = (name: string) => s.do(banto, "create", { collection: "bills", data: { name, total: 5 } }).record.id as string;
  const [a, b, c] = ["a", "b", "c"].map(bill);
  const ask = (id: string) => s.do(mika, "pay", { id, reason: `bill ${id === a ? "a" : id === b ? "b" : "c"}` }).change as string;
  const [first, second] = [ask(a!), ask(b!)];
  s.do(mika, "pay", { id: c!, preview: true });
  s.workspace.tick();
  assert.deepEqual(logged(s), []);
  s.do(lead, "decide", { change: first, approve: false, note: "not yet" });
  s.workspace.tick();
  assert.deepEqual(logged(s), ["Pay for mika declined by lead: not yet"]);
  assert.equal(s.workspace.nextWake()! - s.clock.now.getTime(), 3 * DAY, "nothing looks at the clock until then");
  s.advance(3 * DAY);
  s.workspace.tick();
  assert.deepEqual(logged(s).slice(1), [`Pay waits: bill b https://x.test/ask/${second}`], "the declined one waits no more");
  s.advance(10 * DAY);
  s.workspace.tick();
  assert.equal(logged(s).length, 2, "once");
  assert.equal(s.do(owner, "changes", { change: second }).state, "waiting");
});

test("what is told of a request says which record it is about, as it is called now", () => {
  const s = open(office({ declined: { on: "ask.decline", run: "jot", input: { text: "=happened.what & ': ' & coalesce(happened.collection, '-') & ' ' & coalesce(happened.title, '-') & ' ' & coalesce(happened.record, '-')" } } }, {
    actions: {
      jot: { input: { text: { type: "text" } }, steps: [{ create: "log", set: { text: "=input.text" } }] },
      pay: { on: "bills", ask: true, steps: [{ set: { total: 1 } }, { create: "tasks", set: { title: "More" } }] },
      enter: { ask: true, steps: [{ create: "bills", set: { name: "New", total: 5 } }] },
      all: { ask: true, steps: [{ update: "bills", where: "total > 0", set: { total: 2 } }] },
    },
    collections: { bills: { ask: { delete: true }, fields: { name: { type: "text" }, total: { type: "number" } } }, tasks: { fields: { title: { type: "text" } } }, log: { fields: { text: { type: "text" } } } },
    roles: { staff: { can: { bills: true, tasks: true }, run: { pay: true, enter: true, all: true } }, lead: { can: { bills: true }, approve: true } },
  }));
  const [mika, lead] = [s.member("mika", "staff"), s.member("lead", "lead")];
  const [a] = ["a", "b"].map((name) => s.do(owner, "create", { collection: "bills", data: { name, total: 5 } }).record.id as string);
  const declined = (op: string, input: Data, before = () => {}) => {
    const { change } = s.do(mika, op, input);
    before();
    s.do(lead, "decide", { change, approve: false });
    s.workspace.tick();
    return logged(s).at(-1);
  };
  assert.equal(declined("pay", { id: a }, () => s.do(owner, "update", { collection: "bills", id: a, data: { name: "Renamed" } })), `pay: bills Renamed ${a}`);
  assert.match(String(declined("enter", {})), /^enter: bills New \w+/);
  assert.equal(declined("all", {}), "all: - - -");
  assert.match(String(declined("delete", { collection: "bills", id: a })), new RegExp(`: bills Renamed ${a}$`));
});

test("an export that needs a reason goes out with one", () => {
  const s = open(office({ out: { on: "bills.export", run: "note_out", input: { why: "=happened.reason" } } }, {
    actions: { note_out: { input: { why: { type: "text" } }, require: [{ check: "input.why != null", message: "Say why" }], steps: [{ create: "log", set: { text: "=input.why" } }] } },
    roles: {},
  }));
  s.do(owner, "create", { collection: "bills", data: { name: "a", total: 5 } });
  assert.throws(() => s.do(owner, "dump", { table: "c_bills" }), /Say why/);
  assert.equal(s.do(owner, "dump", { table: "c_bills", reason: "moving" }).rows.length, 1);
  assert.deepEqual(logged(s), ["moving"]);
});

test("a job that fails is told of once, until it has worked again", () => {
  const s = open(office({ failed: { on: "work.fail", run: "jot", input: { text: "=happened.kind & ' ' & happened.name & ': ' & happened.error" } } }, { jobs: { nightly: { every: "1d", run: "broken", where: "total > 0" } } }));
  const { id } = s.do(banto, "create", { collection: "bills", data: { name: "x", total: 5 } }).record;
  const day = () => { for (let i = 0; i < 4; i++) { s.advance(DAY / 4); s.workspace.tick(); s.workspace.tick(); } };
  day(); day(); day();
  assert.equal(logged(s).length, 1);
  assert.match(String(logged(s)[0]), /^job nightly: .*Too small/);
  s.do(banto, "update", { collection: "bills", id, data: { total: 200 } });
  day(); day();
  s.do(banto, "update", { collection: "bills", id, data: { total: 5 } });
  day(); day();
  assert.equal(logged(s).length, 2);
});

test("a service that is gone is told of once, though what tells of it sends to it as well", () => {
  const s = open(office({ failed: { on: "work.fail", run: "jot", input: { text: "=happened.kind & ' ' & happened.name & ': ' & happened.error" } } }, { hooks: { chat: { on: ["bills.create", "log.create"], url: "https://chat.test" } } }));
  let up = false;
  const round = () => {
    for (let i = 0; i < 40; i++) {
      s.workspace.tick();
      for (const m of s.workspace.post.due()) s.workspace.post.settle(m.id, m.attempts, up ? null : "Could not connect");
      s.advance(6 * HOUR);
    }
  };
  s.do(banto, "create", { collection: "bills", records: [{ name: "a" }, { name: "b" }] });
  round();
  assert.deepEqual(logged(s), ["hook chat: Could not connect"]);
  up = true;
  s.do(banto, "create", { collection: "bills", data: { name: "c" } });
  round();
  up = false;
  s.do(banto, "create", { collection: "bills", data: { name: "d" } });
  round();
  assert.equal(logged(s).length, 2);
});

test("an event whose own action fails is tried again, then told of, and never goes round in circles", () => {
  const s = open(office({
    joined: { on: "member.join", run: "broken", id: "='none'" },
    failed: { on: "work.fail", run: "jot", input: { text: "=happened.kind & ' ' & happened.name" } },
  }));
  const round = () => { for (let i = 0; i < 12; i++) { s.workspace.tick(); s.advance(3 * HOUR); } };
  s.member("mika", "staff");
  assert.equal(s.workspace.people.member("mika")?.role, "staff", "whoever joined has joined");
  round();
  assert.deepEqual(logged(s), ["when joined"]);
  s.do(owner, "apply", { patch: { actions: { jot: { require: [{ check: "false", message: "No" }] } } } });
  s.member("kei", "staff");
  round(); round();
  const { events } = s.do(owner, "messages") as { events: { when: string; state: string }[] };
  assert.deepEqual(events.map((e) => `${e.when} ${e.state}`).sort(), ["failed done", "failed failed", "joined failed", "joined failed"], "the failure of what tells of failures is not told of");
});

test("members who join, change roles, leave and come back", () => {
  const s = open(office({
    all: { on: ["member.join", "member.leave", "member.change"], run: "jot", input: { text: "=happened.member & ' ' & happened.role & ' ' & if(has(happened.before, 'staff'), 'was staff', 'new') & ' by ' & happened.by" } },
    gone: { on: "member.leave", if: "has(happened.before, 'staff')", run: "hand_over", input: { from: "=happened.member", to: "owner" } },
  }));
  s.member("mika", "staff");
  s.do(banto, "create", { collection: "tasks", data: { name: "Call", who: "mika" } });
  s.do(owner, "save_member", { id: "mika", name: "Mika" });
  s.do(owner, "save_member", { id: "nobody", role: "staff", preview: true });
  s.do(owner, "save_member", { id: "mika", role: "lead" });
  s.do(owner, "save_member", { id: "mika", role: "staff" });
  s.do(owner, "save_member", { id: "mika", disabled: true });
  s.do(owner, "invite", { member: "mika2", name: "Mika", role: "lead" });
  s.workspace.tick();
  assert.deepEqual(logged(s).sort(), ["mika lead was staff by owner", "mika staff new by owner", "mika staff new by owner", "mika staff was staff by owner", "mika2 lead new by owner"]);
  assert.equal(s.do(owner, "find", { collection: "tasks" }).records[0].who, "owner");
  // An AI only asks for it, and until the yes nothing has happened.
  inUse(s.workspace);
  const { change } = s.do(banto, "save_member", { id: "yuki", role: "staff" });
  s.workspace.tick();
  assert.equal(logged(s).length, 5);
  s.do(owner, "decide", { change, approve: true });
  s.workspace.tick();
  assert.equal(logged(s).length, 6);
});

test("events in a blueprint that cannot be", () => {
  const no = (when: Data, message: RegExp) => assert.match(JSON.stringify(refuses("invalid", () => open(office({ x: when }))).toJSON()), message);
  no({ on: "ask.wait", run: "jot" }, /how long it has waited/);
  no({ on: "ask.decline", after: "3d", run: "jot" }, /only goes with ask\.wait/);
  no({ on: "ask.decline", run: "pay", id: "=happened.change" }, /without end/);
  no({ on: ["ask.decline", "member.join"], run: "jot" }, /different kinds/);
  no({ on: "member.join", run: "broken" }, /is required/);
  no({ on: "member.gone", run: "jot" }, /member\.join, member\.leave/);
  no({ on: "work.fail", if: "happened.member == 'x'", run: "jot" }, /member/);
  no({ on: "bills.create.more", run: "jot" }, /there is no event/);
});
