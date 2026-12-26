import assert from "node:assert/strict";
import { createECDH } from "node:crypto";
import { test } from "node:test";
import { handle } from "../src/http.ts";
import { type ErrorCode, STATUS } from "../src/errors.ts";
import { heard, voice } from "../src/messages.ts";
import { createSystem } from "../src/schema.ts";
import type { Data } from "../src/types.ts";
import { device, open, owner, refuses } from "./helpers.ts";

const site = "https://w.example";
const cafe = {
  name: "Cafe",
  collections: {
    items: { label: "Goods", fields: { name: { type: "text", required: true }, stock: { type: "number", default: 0 }, cost: { type: "number" }, kind: { type: "select", options: ["food", "drink"] } } },
    counts: { fields: { item: { type: "ref", to: "items" }, n: { type: "number", min: 0 } } },
  },
  actions: {
    count: { label: "Count", on: "items", input: { n: { type: "number", min: 0, label: "Number" } }, steps: [{ set: { stock: "=input.n" } }] },
    waste: { on: "items", ask: true, steps: [{ set: { stock: "=0" } }] },
  },
  roles: {
    staff: { label: "Staff", can: { items: { read: { fields: ["name", "stock", "kind"] } }, counts: { create: true } }, run: { count: true, waste: true } },
    manager: { can: { items: { read: true, update: true }, counts: { read: true, create: true } }, run: { count: true, waste: true }, approve: true },
    helper: { can: { items: { read: true } }, run: { count: true }, approve: true },
  },
} as const;

function cafeOpen() {
  const t = open(cafe as unknown as Data);
  t.workspace.base = site;
  const [ken, mori, aoi] = [t.member("ken", "staff"), t.member("mori", "manager"), t.member("aoi", "helper")];
  for (const [name, stock, kind] of [["Milk", 3, "drink"], ["Bread", 5, "food"], ["Tea", 0, "drink"]] as const) t.do(owner, "create", { collection: "items", data: { name, stock, kind, cost: 100 } });
  return { ...t, ken, mori, aoi, agent: (a: typeof ken) => ({ ...a, kind: "agent" as const }) };
}

/** The pages as a browser uses them. */
function browser(t: ReturnType<typeof cafeOpen>) {
  const backend = { workspace: t.workspace, blobs: null } as never;
  let cookie = "";
  const send = async (path: string, body?: Data, headers: Record<string, string> = {}) => {
    const answer = await handle(new Request(site + path, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", Origin: site, "Accept-Language": "ja", ...(cookie ? { Cookie: cookie } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) }), backend);
    const set = answer.headers.get("Set-Cookie");
    if (set) cookie = set.split(";")[0]!;
    return { status: answer.status, headers: answer.headers, set, body: (answer.headers.get("Content-Type") ?? "").includes("json") ? ((await answer.json()) as any) : await answer.text() };
  };
  const phone = device(site);
  const list = async (body: Data = {}) => (await send("/notify", body)).body;
  const open = async () => send("/notify", { enter: true, passkey: phone.get((await send("/notify", {}, { Cookie: "" })).body.enter) });
  return {
    send, phone, list, open,
    cookie: () => cookie,
    enter: async (member: string) => {
      const key = t.workspace.people.newKey(member, "invitation", "join", 3).key;
      await send("/join", { key, passkey: phone.create((await send("/join", { key })).body.challenge) });
      return open();
    },
  };
}

test("what waits for a person stands on one page, once their device showed who they are", async () => {
  const t = cafeOpen();
  const item = t.do(owner, "find", { collection: "items", where: "stock > 4" }).records[0].id;
  const { change } = t.do(t.agent(t.ken), "waste", { id: item });
  const b = browser(t);
  const before = await b.list();
  assert.deepEqual([before.registered, before.waits, typeof before.enter], [false, undefined, "string"], "nobody hears what waits before that");
  const first = await b.enter("mori");
  assert.match(first.set!, /HttpOnly; SameSite=Strict; Secure/);
  assert.match(first.set!, /Path=\/;/);
  assert.deepEqual(first.body.waits, [{ url: `/ask/${change}?next=/notify`, what: "waste", from: "ken" }]);
  assert.deepEqual((await b.list()).waits.length, 1);
  const k = browser(t);
  assert.deepEqual((await k.enter("ken")).body.waits, [], "not to somebody who may not decide it");
  // An icon or a link from before goes on working.
  const old = await b.send("/dashboard?card=sc_1");
  assert.deepEqual([old.status, old.headers.get("Location")], [302, "/notify"]);
});

test("turning on notices shows who somebody is as well, so one check does both", async () => {
  const t = cafeOpen();
  const b = browser(t);
  await b.enter("mori");
  await b.list({ leave: true });
  assert.equal((await b.list()).waits, undefined);
  const own = createECDH("prime256v1");
  own.generateKeys();
  const subscription = { endpoint: "https://web.push.apple.com/abc", keys: { p256dh: own.getPublicKey("base64url"), auth: "BTBZMqHH6r4Tts7J_aSIgg" } };
  assert.equal((await b.list({ subscription, passkey: b.phone.get((await b.list()).challenge) })).on, true);
  assert.deepEqual((await b.list()).waits, []);
});

test("being signed in on the page opens nothing else, and ends with the device", async () => {
  const t = cafeOpen();
  const b = browser(t);
  await b.enter("ken");
  const key = b.cookie().split("=")[1]!;
  for (const path of ["/api/describe", "/mcp"]) assert.equal((await b.send(path, {}, { Authorization: `Bearer ${key}` })).status, 403);
  assert.equal((await b.send("/api/find", { collection: "items" })).status, 401, "the cookie alone is no key");
  for (const Origin of ["https://evil.example", "null", ""]) {
    assert.equal((await b.send("/notify", {}, { Origin })).body.waits, undefined);
    for (const body of [{ enter: true, passkey: b.phone.get((await b.send("/notify", {}, { Cookie: "" })).body.enter) }, { leave: true }]) assert.equal((await b.send("/notify", body, { Origin })).status, 403);
  }
  // A key for something else is nobody here, and a challenge of another page does not open this one.
  const other = t.workspace.people.newKey("ken", "AI", "mcp", 1).key;
  assert.ok((await b.send("/notify", {}, { Cookie: `obanto-in=${other}` })).body.enter);
  assert.ok((await b.send("/notify", { enter: true, passkey: b.phone.get((await b.list()).challenge) }, { Cookie: "" })).body.error);

  t.do(owner, "save_member", { id: "ken", role: "staff", disabled: true });
  assert.ok((await b.list()).enter, "a member who left is out at once");
  t.do(owner, "save_member", { id: "ken", role: "staff", disabled: false });
  await b.open();
  assert.ok((await b.list()).waits);
  const kept = b.cookie();
  assert.ok((await b.list({ leave: true })).enter);
  assert.ok((await b.send("/notify", {}, { Cookie: kept })).body.enter, "signed out is over for good");
  await b.open();
  const [passkey] = t.db.all("SELECT id FROM passkeys WHERE member = 'ken'");
  t.do(owner, "revoke_key", { id: passkey!.id });
  assert.ok((await b.list()).enter, "a lost phone is out as well");
});

/** Whatever goes wrong, a person reads it in their language. Two English words in a row are none. Labels and messages of this workspace are single words or Japanese. */
const foreign = /[A-Za-z]{2,}\s+[a-z]{2,}/;

test("every kind of error has words for a person, in every language", () => {
  for (const lang of ["en", "ja"])
    for (const code of Object.keys(STATUS) as ErrorCode[]) {
      const text = heard({ code }, voice(lang));
      assert.ok(text.length > 5 && !text.includes("undefined"), `${lang} ${code}`);
      if (lang === "ja") assert.doesNotMatch(text, foreign);
    }
});

test("a refusal is in the language of whoever reads it, or in the words of the workspace", async () => {
  const t = cafeOpen();
  t.do(owner, "apply", { patch: {
    collections: { items: { rules: [{ check: "stock <= 50", message: "50 個まで" }], unique: [["name"]] } },
    actions: {
      take: { on: "items", require: [{ check: "stock > 0", message: "売り切れ" }], steps: [{ set: { stock: "=stock - 1" } }] },
      add: { input: { name: { type: "text", required: true } }, steps: [{ create: "items", set: { name: "=input.name" } }] },
      twice: { input: { name: { type: "text" } }, steps: [{ create: "items", set: { name: "=input.name" } }], ask: true },
    },
    roles: { staff: { run: { take: true, add: true, twice: true }, can: { counts: { create: true, read: true, delete: true }, items: { delete: true } }, limit: "40/hour" } },
  } });
  const b = browser(t);
  const Authorization = `Bearer ${t.workspace.people.newKey("ken", "app", "all", 1).key}`;
  const say = async (op: string, body: Data) => (await b.send(`/api/${op}`, body, { Authorization })).body;
  const [milk, tea] = ["Milk", "Tea"].map((name) => t.do(owner, "find", { collection: "items", where: `name == '${name}'` }).records[0].id);
  const n = t.do(owner, "create", { collection: "counts", data: { item: milk, n: 1 } }).record.id;
  const hear = async (op: string, body: Data) => {
    const { error } = await say(op, body);
    assert.ok(error?.text, `${op} ${JSON.stringify(body)} was not refused`);
    assert.doesNotMatch(error.text, foreign, JSON.stringify(body));
    return error.text as string;
  };
  assert.match(await hear("count", { id: milk, n: 60 }), /50 個まで/);
  assert.match(await hear("take", { id: tea }), /売り切れ/);
  assert.match(await hear("add", { name: "Tea" }), /すでに|もう/);
  assert.match(await hear("delete", { collection: "items", id: milk }), /使われている/);
  assert.match(await hear("take", { id: milk, version: 99 }), /変更がありました/);
  for (const [op, body] of [
    ["take", { id: "gone" }], ["take", {}], ["add", {}], ["take", { id: milk, x: 1 }], ["delete", { collection: "counts", id: "gone" }],
    ["create", { collection: "counts", records: [{ item: milk }, { item: "gone" }] }], ["create", { collection: "counts", data: { nothing: 1 } }],
    ["save_member", {}], ["nothing", {}], ["find", { collection: "gone" }],
  ] as const) await hear(op, body);
  t.do(owner, "delete", { collection: "counts", id: n });
  // One that failed after a request says why on its page.
  const page = `/ask/${t.do(t.agent(t.ken), "twice", { name: "New" }).change}`;
  t.do(owner, "create", { collection: "items", data: { name: "New" } });
  const o = browser(t);
  await o.enter("owner");
  assert.doesNotMatch((await o.send(page, { answer: "approve", open: true })).body.error.text, foreign);
  assert.match((await o.send(page, {})).body.problem, /New|同じ/);
  for (let i = 0; i < 45; i++) await say("count", { id: tea, n: i });
  assert.match(await hear("count", { id: tea, n: 1 }), /秒/);
});

test("after the device showed a person, a press decides for as long as in the conversation, but not what cannot be undone", async () => {
  const t = cafeOpen();
  const ken = t.agent(t.ken);
  const item = t.do(owner, "find", { collection: "items", where: "stock > 4" }).records[0].id;
  const waits = () => `/ask/${t.do(ken, "waste", { id: item }).change}`;
  const b = browser(t);
  await b.enter("mori");
  const view = async (path: string) => (await b.send(path, {})).body;
  const press = async (path: string, headers: Record<string, string> = {}, answer = "approve") => (await b.send(path, { answer, open: true }, headers)).body;

  const first = waits();
  assert.deepEqual([(await view(first)).open, (await view(first)).challenges, (await press(first)).state], [true, undefined, "done"]);
  assert.equal(t.do(owner, "changes", { state: "done", limit: 5 }).changes.find((e: Data) => e.op === "run.waste").proof, "page");
  assert.equal((await press(waits(), {}, "decline")).state, "declined");

  // Not from anywhere else: another site, or without the cookie.
  const two = waits();
  for (const headers of [{ Origin: "https://evil.example" }, { Origin: "null" }, { Origin: "" }, { Cookie: "" }] as Record<string, string>[]) {
    assert.equal((await press(two, headers)).error?.code, "unauthorized");
    assert.equal((await b.send(two, {}, headers)).body.open, undefined);
  }
  // Not by somebody who may not decide it.
  const k = browser(t);
  await k.enter("ken");
  assert.equal((await k.send(two, { answer: "approve", open: true })).body.error.code, "unauthorized");
  assert.equal((await k.send(two, {})).body.open, undefined);

  // What the workspace marked, what is gone for good and what gives a way in ask the device every time.
  t.do(owner, "apply", { patch: { actions: { waste: { faceId: true } } } });
  assert.equal((await view(two)).open, undefined);
  assert.equal((await press(two)).error.code, "unauthorized");
  t.do(owner, "apply", { patch: { actions: { waste: { faceId: null } } } });
  const o = browser(t);
  await o.enter("owner");
  const tea = t.do(owner, "find", { collection: "items", where: "name == 'Tea'" }).records[0].id;
  t.do(owner, "delete", { collection: "items", id: tea });
  const banto = { id: "banto", name: "Banto", role: "banto", kind: "agent" } as const;
  for (const [op, input] of [["purge", { collection: "items", id: tea }], ["invite", { member: "ken" }], ["issue_key", { member: "ken" }]] as const) {
    const path = `/ask/${t.do(banto, op, input).change}`;
    assert.equal((await o.send(path, {})).body.open, undefined, op);
    assert.equal((await o.send(path, { answer: "approve", open: true })).body.error.code, "unauthorized", op);
  }

  // It ends 8 hours after the last answer, however long the browser stays signed in, and the device opens it again.
  const three = waits();
  t.advance(7 * 3_600_000);
  assert.equal((await press(waits())).state, "done", "the answer extends it");
  t.advance(7 * 3_600_000);
  assert.equal((await view(three)).open, true);
  t.advance(2 * 3_600_000);
  const closed = await view(three);
  assert.equal(closed.open, undefined);
  assert.equal((await press(three)).error.code, "unauthorized");
  assert.ok((await b.list()).waits, "the list itself is still open");
  assert.equal((await b.send(three, { answer: "approve", passkey: b.phone.get(closed.challenges.approve) })).body.state, "done");
  assert.equal((await press(waits())).state, "done");
  const four = waits();
  t.do(t.mori, "end_session", {});
  assert.equal((await view(four)).open, undefined, "Lock it now ends it here too");
  // The AI in the folder of the workspace works for the owner, so it closes theirs.
  const five = waits();
  assert.equal((await o.send("/notify", { enter: true, passkey: o.phone.get((await o.send("/notify", {}, { Cookie: "" })).body.enter) }, { Cookie: "" })).status, 200);
  assert.equal((await o.send(five, {})).body.open, true);
  assert.ok(t.do(banto, "end_session", {}).ended > 0);
  assert.equal((await o.send(five, {})).body.open, undefined);
});

test("a workspace that had shortcuts goes on: they stay where they are, and nothing stands in the way", async () => {
  const t = cafeOpen();
  // As 0.35.0 left it: a table with a card, what a role said of them, and a request to share one.
  t.db.all("CREATE TABLE shortcuts (id TEXT PRIMARY KEY, title TEXT)");
  t.db.all("INSERT INTO shortcuts VALUES('sc_1', 'Stock')");
  const item = t.do(owner, "find", { collection: "items", where: "stock > 4" }).records[0].id;
  const { change } = t.do(t.agent(t.ken), "waste", { id: item });
  t.db.all("UPDATE changes SET steps = ?, shown = ?, subject = ? WHERE id = ?", JSON.stringify([{ op: "share_shortcut", input: { id: "sc_1", for: ["staff"] } }]), JSON.stringify([{ shortcut: { id: "sc_1", title: "Stock", for: ["staff"], forNames: ["Staff"], reads: [], does: [] } }]), JSON.stringify(["shortcut:staff"]), change);
  const old = structuredClone(t.workspace.blueprint);
  old.roles!.manager!.shortcuts = ["staff", "gone"];
  t.db.all("UPDATE blueprints SET body = ? WHERE rev = (SELECT max(rev) FROM blueprints)", JSON.stringify(old));
  createSystem(t.db);
  assert.equal(t.db.all("SELECT count(*) n FROM shortcuts")[0]!.n, 1);

  const o = browser(t);
  assert.deepEqual((await o.enter("owner")).body.waits.map((w: Data) => w.url), [`/ask/${change}?next=/notify`]);
  assert.match(JSON.stringify((await o.send(`/ask/${change}`, {})).body.sections), /Stock/);
  assert.match((await o.send(`/ask/${change}`, { answer: "approve", open: true })).body.error.text, /ショートカットがありません/);
  assert.deepEqual((await o.list()).waits, [], "it is over then");

  assert.match(JSON.stringify(t.do(owner, "apply", { patch: { description: "x" } }).notes), /no shortcuts any more.*roles\.manager\.shortcuts/);
  refuses("invalid", () => t.do(owner, "apply", { patch: { roles: { helper: { shortcuts: true } } } }), /mistake/);
  assert.notEqual(t.do({ id: "banto", name: "Banto", role: "banto", kind: "agent" }, "apply", { patch: { roles: { manager: { shortcuts: null } } } }).state, "waiting", "nobody has to be asked about what does nothing");
  assert.equal(t.workspace.blueprint.roles!.manager!.shortcuts, undefined);
});
