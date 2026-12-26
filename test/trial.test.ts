import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { hear } from "../src/hear.ts";
import { handle } from "../src/http.ts";
import { ObantoError } from "../src/errors.ts";
import { type Clash, merge } from "../src/merge.ts";
import { openDb } from "../src/node.ts";
import { available, callAndWait } from "../src/ops.ts";
import { keep, type Kept } from "../src/rewind.ts";
import { DAY } from "../src/time.ts";
import type { Actor, Data } from "../src/types.ts";
import { Workspace } from "../src/workspace.ts";
import { dice } from "./dice.ts";
import { as, assertTotals, banto, device, inUse, open, owner } from "./helpers.ts";

const WORD = "Canary";
const office = (more: Data = {}): Data => ({
  name: "Office", timezone: "Asia/Tokyo",
  collections: {
    customers: { search: true, fields: { name: { type: "text", required: true, label: "Name" }, tel: { type: "text" }, born: { type: "date" }, secret: { type: "text" }, photo: { type: "file" }, sum: { type: "rollup", from: "quotes", via: "customer", op: "sum", field: "total" } } },
    quotes: {
      lock: { when: "state == 'sent'", except: ["memo"] },
      fields: { customer: { type: "ref", to: "customers" }, total: { type: "number" }, state: { type: "select", options: ["draft", "sent"], default: "draft" }, memo: { type: "text" }, to: { type: "formula", expr: "customer.name" } },
    },
  },
  actions: { send: { on: "quotes", steps: [{ set: { state: "sent" } }] } },
  roles: { staff: { can: { customers: { read: { fields: ["name", "sum"] }, create: true }, quotes: true }, run: { "*": {} } } },
  hooks: { out: { url: "https://example.com/hook", on: ["quotes.create"] } },
  ...more,
});

/** A workspace with a place for copies in memory. What passes between them is text, as on Cloudflare. */
function shop(blueprint: Data = office(), start?: string) {
  const s = open(blueprint, start);
  const copies = new Map<string, { workspace: Workspace; db: ReturnType<typeof openDb> }>();
  const heard: string[] = [];
  s.workspace.trial.place = (token) => ({
    hear: async (message) => {
      heard.push(message);
      let copy = copies.get(token);
      if (!copy) {
        if (JSON.parse(message).do !== "begin") return '{"gone":true}';
        const db = openDb(":memory:");
        copies.set(token, (copy = { db, workspace: new Workspace(db, () => new Date(s.clock.now)) }));
      }
      const answer = await hear(copy.workspace, message, undefined);
      if (!["begin", "take"].includes(JSON.parse(message).do)) assertTotals(copy.db, copy.workspace.blueprint);
      return answer;
    },
    end: async () => void copies.delete(token),
  });
  const run = async (actor: Actor, op: string, input: Data = {}) => (await callAndWait(s.workspace, actor, op, input, true)) as any;
  return { ...s, copies, heard, run, copy: () => [...copies.values()].at(-1)!, inside: async (actor: Actor, op: string, input: Data = {}) => (await run(actor, "in_trial", { op, input })).answer };
}
type Shop = ReturnType<typeof shop>;
const ask = (s: Shop, request: Request) => handle(request, { workspace: s.workspace, blobs: null, origin: null } as never);
async function no(code: string, fn: () => Promise<unknown>, message?: RegExp): Promise<ObantoError> {
  const e = await fn().then((x) => assert.fail(`expected ${code}, got ${JSON.stringify(x)}`), (e: unknown) => e);
  assert.ok(e instanceof ObantoError, String((e as Error).stack));
  assert.equal(e.code, code, `${e.message} ${JSON.stringify(e.details ?? "")}`);
  if (message) assert.match(e.message, message);
  return e;
}
const customer = (s: Shop, data: Data = {}): string => s.do(owner, "create", { collection: "customers", data: { name: `${WORD} One`, tel: `${WORD}-1`, secret: `${WORD}-2`, ...data } }).record.id;
const rowsOf = (db: { all: (sql: string) => Data[] }, sql: string) => JSON.parse(JSON.stringify(db.all(sql)));
const twoStage: Data = { collections: { quotes: { fields: { checked: { type: "boolean" } } } }, actions: { look_over: { on: "quotes", steps: [{ set: { checked: true } }] }, send: { require: [{ check: "target.checked", message: "Somebody has to check it first" }] } } };

test("a copy has the same records, works on its own, and only its rules come back", async () => {
  const s = shop();
  s.member("sato", "staff");
  const one = customer(s);
  const quote = s.do(owner, "create", { collection: "quotes", data: { customer: one, total: 100 } }).record.id;
  s.do(owner, "delete", { collection: "customers", id: customer(s, { name: "Gone" }) });
  const started = await s.run(banto, "start_trial", { reason: "two stages" });
  assert.equal(started.state ?? started.trial.state, "ready", JSON.stringify(started));
  for (const c of ["customers", "quotes"]) assert.deepEqual(rowsOf(s.copy().db, `SELECT * FROM c_${c} ORDER BY id`), rowsOf(s.db, `SELECT * FROM c_${c} ORDER BY id`));
  assert.equal((await s.inside(banto, "find", { collection: "customers", search: WORD })).records.length, 1);
  assert.equal((await s.run(banto, "describe")).trial !== undefined, true);

  await s.inside(banto, "apply", { patch: twoStage });
  const before = JSON.stringify(rowsOf(s.db, "SELECT * FROM c_quotes"));
  await no("refused", () => s.inside(as("staff", "sato"), "send", { id: quote }), /check it first/);
  await s.inside(as("staff", "sato"), "look_over", { id: quote });
  await s.inside(as("staff", "sato"), "send", { id: quote });
  const extra = await s.inside(banto, "create", { collection: "quotes", data: { customer: one, total: 7 } });
  assert.ok(extra.record.id);
  assert.equal((await s.inside(banto, "get", { collection: "customers", id: one })).record.sum, 107);
  assert.equal(JSON.stringify(rowsOf(s.db, "SELECT * FROM c_quotes")), before, "the real records stay");
  assert.equal(s.do(banto, "describe").actions.look_over, undefined);

  const stands = await s.run(banto, "in_trial");
  assert.ok(JSON.stringify(stands).includes("look_over"), JSON.stringify(stands));
  assert.ok(JSON.stringify(await s.run(banto, "apply", { fromTrial: true, preview: true, reason: "look" })).includes("look_over"));
  assert.equal(s.workspace.rev, 1);
  const plan = await s.run(banto, "plan", { fromTrial: true });
  assert.ok(JSON.stringify(plan).includes("look_over"));
  const done = await s.run(banto, "apply", { fromTrial: true });
  assert.equal(done.revision, 2, JSON.stringify(done));
  assert.ok(s.workspace.blueprint.actions!.look_over);
  assert.equal(JSON.stringify(rowsOf(s.db, "SELECT id, data FROM c_quotes")), JSON.stringify(JSON.parse(before).map(({ id, data }: Data) => ({ id, data }))));
  await no("refused", () => s.run(as("staff", "sato"), "send", { id: quote }), /check it first/);
  assert.deepEqual((await s.run(owner, "end_trial")).changes ?? [], []);
  assert.equal(s.copies.size, 0);
  await no("not_found", () => s.run(banto, "in_trial"));
  assert.equal(s.db.all("SELECT 1 FROM sqlite_master WHERE name LIKE 't:%'").length, 0);
});

test("nothing leaves a copy: no message, no notice, no key, no file", async () => {
  const s = shop(office({ actions: { ring: { on: "quotes", steps: [{ tell: "staff", title: "Hello" }] } } }));
  const one = customer(s);
  s.workspace.db.all("DELETE FROM outbox");
  await s.run(banto, "start_trial");
  const quote = (await s.inside(banto, "create", { collection: "quotes", data: { customer: one, total: 1 } })).record.id;
  await s.inside(banto, "ring", { id: quote });
  const { workspace } = s.copy();
  assert.deepEqual(workspace.post.due(), []);
  assert.equal(s.copy().db.all("SELECT 1 FROM outbox WHERE state = 'waiting'").length + s.copy().db.all("SELECT 1 FROM notices WHERE state = 'waiting'").length, 0);
  const messages = await s.inside(banto, "messages");
  assert.equal(messages.held.length, 1, JSON.stringify(messages));
  for (const op of ["issue_key", "invite", "dump", "load", "export_csv", "import_csv", "file_link", "upload_link", "start_trial", "in_trial", "end_trial", "hook_secret"])
    assert.equal((await no("refused", () => s.inside(owner, op, { member: "banto", collection: "quotes", id: quote, name: "a", hook: "out", op: "find", data: {}, csv: "a" }).then((x) => x))).code, "refused", op);
  assert.ok(!available(workspace, owner).some((o) => o.name === "issue_key" || o.name === "in_trial"));
  assert.ok(!("trial" in (await s.inside(banto, "describe"))));
  // It wakes for its own jobs only.
  assert.ok(workspace.nextWake()! > s.clock.now.getTime());
});

test("who may do what is one with the real workspace, until the trial changes it", async () => {
  const s = shop();
  const sato = s.member("sato", "staff");
  const one = customer(s);
  await s.run(banto, "start_trial");
  const seen = await s.inside(sato, "get", { collection: "customers", id: one });
  assert.ok(!JSON.stringify(seen).includes(`${WORD}-`), JSON.stringify(seen));
  await no("forbidden", () => s.run(sato, "start_trial"));
  await no("forbidden", () => s.run(sato, "apply", { fromTrial: true }));
  await no("unauthorized", () => s.inside(as("public", "x", "public" as never), "find", { collection: "customers" }));
  // The rules tried may name what a role does not see.
  assert.equal((await s.run(sato, "in_trial")).changes, undefined);
  assert.ok((await s.run(banto, "in_trial")).changes);
  // Whoever comes later or goes, does so there too.
  const mori = s.member("mori", "staff");
  await s.inside(mori, "find", { collection: "quotes" });
  s.do(owner, "save_member", { id: "mori", disabled: true });
  await no("forbidden", () => s.inside(mori, "find", { collection: "quotes" }));
  await s.inside(owner, "save_member", { id: "sato", role: "owner" });
  assert.equal((await s.inside(sato, "get", { collection: "customers", id: one })).record.secret, `${WORD}-2`);
  assert.equal(s.db.all("SELECT role FROM members WHERE id = 'sato'")[0]!.role, "staff");
});

test("fields left out never reach the copy, not even as a total or a name of a file", async () => {
  const s = shop();
  const one = customer(s, { born: "1990-01-01" });
  const quote = s.do(owner, "create", { collection: "quotes", data: { customer: one, total: 4711 } }).record.id;
  s.do(owner, "send", { id: quote });
  await no("invalid", () => s.run(banto, "start_trial", { blank: ["customers.nope"] }));
  await no("invalid", () => s.run(banto, "start_trial", { blank: ["customers.sum"] }));
  await s.run(banto, "start_trial", { blank: ["customers.name", "customers.tel", "customers.secret", "customers.born", "quotes.total"] });
  const sent = s.heard.join("");
  for (const word of [WORD, "1990-01-01", "4711"]) assert.ok(!sent.includes(word), `${word} went over`);
  const got = (await s.inside(banto, "get", { collection: "quotes", id: quote })).record;
  assert.match(got.to, /^Name \d+$/);
  // What is written meanwhile stays out as well, since nothing goes over any more.
  customer(s);
  assert.ok(!s.heard.join("").includes(WORD));
});

test("others go on writing while the copy is made", async () => {
  const s = shop();
  const ids = Array.from({ length: 2500 }, (_, i) => ({ name: `c${i}`, tel: `${i}` }));
  for (let i = 0; i < ids.length; i += 500) s.do(owner, "create", { collection: "customers", records: ids.slice(i, i + 500) });
  const place = s.workspace.trial.place!;
  let n = 0;
  s.workspace.trial.place = (token) => ({ ...place(token), hear: async (message) => {
    const answer = await place(token).hear(message);
    if (n++ < 12) {
      const id = customer(s, { name: `late ${n}`, tel: "x" });
      s.do(owner, "create", { collection: "quotes", data: { customer: id, total: n } });
      const [first, second] = s.db.all("SELECT id FROM c_customers WHERE deleted_at IS NULL AND data->>'name' GLOB 'c*' ORDER BY id LIMIT 2");
      s.do(owner, "delete", { collection: "customers", id: first!.id });
      s.do(owner, "update", { collection: "customers", id: second!.id, data: { name: `other ${n}` } });
    }
    // The blueprint changes on the way: it begins anew.
    if (n === 4) s.do(owner, "apply", { patch: { collections: { customers: { fields: { more: { type: "text" } } } } } });
    return answer;
  } });
  await s.run(banto, "start_trial");
  for (const c of ["customers", "quotes"]) assert.deepEqual(rowsOf(s.copy().db, `SELECT * FROM c_${c} ORDER BY id`), rowsOf(s.db, `SELECT * FROM c_${c} ORDER BY id`));
  await s.workspace.trial.go();
  assert.equal(s.copies.size, 1);
  assert.equal((await s.inside(banto, "find", { collection: "customers", search: "other 12" })).records.length, 1);
});

test("both changed: what does not touch comes together, what does is named", async () => {
  const s = shop();
  customer(s);
  await s.run(banto, "start_trial");
  await s.inside(banto, "apply", { patch: twoStage });
  await s.inside(banto, "apply", { rename: { "customers.tel": "phone" }, patch: { collections: { customers: { fields: { phone: { type: "text", label: "Phone" } } } } } });
  s.do(owner, "apply", { patch: { collections: { customers: { fields: { mail: { type: "text" } } } } } });
  await s.run(banto, "apply", { fromTrial: true });
  const { fields } = s.workspace.blueprint.collections.customers!;
  assert.ok(fields.mail && fields.phone && !fields.tel);
  assert.equal(s.db.all("SELECT data FROM c_customers").every((r) => JSON.parse(String(r.data)).phone === `${WORD}-1`), true);
  assert.ok(s.workspace.blueprint.actions!.look_over);
  // Taking over once more has nothing to do, and further changes go on from there.
  await s.inside(banto, "apply", { patch: { collections: { quotes: { fields: { memo: { type: "text", label: "Memo A" } } } } } });
  s.do(owner, "apply", { patch: { collections: { quotes: { fields: { memo: { type: "text", label: "Memo B" } } } } } });
  const e = await no("conflict", () => s.run(banto, "apply", { fromTrial: true }));
  const said = JSON.stringify(e.toJSON());
  assert.ok(said.includes("Memo A") && said.includes("Memo B") && said.includes("memo"), said);
  s.do(owner, "apply", { patch: { collections: { quotes: { fields: { memo: { type: "text", label: "Memo A" } } } } } });
  await no("invalid", () => s.run(banto, "apply", { fromTrial: true, patch: {} }));
});

test("what is erased goes from the copy too, before anybody reads there again", async () => {
  const s = shop();
  const one = customer(s, { name: "Zorro" });
  await s.run(banto, "start_trial");
  await s.inside(banto, "update", { collection: "customers", id: one, data: { tel: "Zorro's" } });
  s.do(owner, "delete", { collection: "customers", id: one });
  s.do(owner, "purge", { collection: "customers", id: one });
  await no("not_found", () => s.inside(owner, "get", { collection: "customers", id: one }));
  const { db } = s.copy();
  const left = db.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'p:%'").flatMap(({ name }) => db.all(`SELECT * FROM "${String(name)}"`).filter((r) => JSON.stringify(r).includes("Zorro")).map(() => name));
  assert.deepEqual(left, []);
});

test("what somebody reads in the copy counts with what they read outside", async () => {
  const s = shop(office({ roles: { staff: { can: { customers: { read: {} }, quotes: true } } }, collections: { customers: { reads: { limit: { "*": 3 } }, fields: { name: { type: "text" }, tel: { type: "text" }, secret: { type: "text" } } }, quotes: { fields: { total: { type: "number" } } } }, actions: {}, hooks: {} }));
  const sato = s.member("sato", "staff");
  const ids = Array.from({ length: 6 }, (_, i) => customer(s, { name: `n${i}` }));
  await s.run(banto, "start_trial");
  await s.run(sato, "get", { collection: "customers", id: ids[0]! });
  await s.inside(sato, "get", { collection: "customers", id: ids[1]! });
  await s.run(sato, "get", { collection: "customers", id: ids[2]! });
  await no("too_many", () => s.inside(sato, "get", { collection: "customers", id: ids[3]! })).catch((e) => { throw e; });
  await no("too_many", () => s.run(sato, "get", { collection: "customers", id: ids[4]! }));
  await s.inside(sato, "get", { collection: "customers", id: ids[0]! });
});

test("a trial ends by itself, and says so before if its rules would be lost", async () => {
  const s = shop();
  customer(s);
  const { trial } = await s.run(banto, "start_trial", { days: 10 });
  assert.ok(trial);
  await s.inside(banto, "apply", { patch: twoStage });
  await s.workspace.trial.go();
  assert.ok(!s.db.all("SELECT text FROM notes WHERE done_at IS NULL").some((r) => String(r.text).includes("ends by itself")));
  s.advance(8 * DAY);
  await s.workspace.trial.go();
  assert.ok(s.db.all("SELECT text FROM notes WHERE done_at IS NULL").some((r) => String(r.text).includes("ends by itself")));
  await s.run(banto, "start_trial", { days: 20 });
  assert.ok(!s.db.all("SELECT text FROM notes WHERE done_at IS NULL").some((r) => String(r.text).includes("ends by itself")));
  await no("refused", () => s.run(banto, "start_trial"));
  s.advance(5 * DAY);
  await s.workspace.trial.go();
  assert.equal(s.copies.size, 1);
  assert.equal(s.copy().workspace.copy.about!.until, "2027-01-20T00:00:00.000Z");
  s.advance(16 * DAY);
  await no("not_found", () => s.run(banto, "in_trial", { op: "describe" }));
  await s.workspace.trial.go();
  assert.equal(s.copies.size, 0);
  assert.equal(s.workspace.trial.nextWake(), null);
  assert.ok(!available(s.workspace, banto).some((o) => o.name === "end_trial"));
});

test("a request in the copy is answered on a page of its own, with the device known here", async () => {
  const s = shop(office({ actions: { big: { on: "quotes", ask: true, steps: [{ set: { memo: "done" } }] } } }));
  const one = customer(s);
  const quote = s.do(owner, "create", { collection: "quotes", data: { customer: one, total: 1 } }).record.id;
  const site = "https://office.example";
  s.workspace.base = site;
  const key = s.workspace.people.newKey("owner", "phone", "join", 1).key;
  const send = async (path: string, body: unknown, head: Record<string, string> = {}) => {
    const res = await ask(s, new Request(site + path, { method: "POST", headers: { "Content-Type": "application/json", ...head }, body: JSON.stringify(body) }));
    return { status: res.status, body: (await res.json()) as any, cookie: res.headers.get("Set-Cookie") };
  };
  const phone = device(site);
  const { body: { challenge } } = await send("/join", { key });
  assert.equal((await send("/join", { key, passkey: phone.create(challenge) })).status, 200);
  await s.run(banto, "start_trial");
  const asked = await s.inside({ ...banto, connection: "c1" }, "big", { id: quote });
  assert.match(asked.url, /^https:\/\/office\.example\/trial\/ask\//, JSON.stringify(asked));
  const path = new URL(asked.url).pathname;
  assert.deepEqual((await s.run(banto, "describe")).trial.waiting.map((w: Data) => w.url), [asked.url]);
  const page = await ask(s, new Request(site + path));
  assert.equal(page.status, 200);
  const first = await send(path, {}, { "Accept-Language": "ja" });
  assert.match(first.body.trial, /お試し/);
  assert.equal((await send(path.replace("/trial", ""), {})).body.challenges, undefined);
  // A signature for one is none for the other.
  const view = await send(path, { answer: "view", passkey: phone.get(first.body.challenges.view) });
  assert.equal(view.body.full, true, JSON.stringify(view.body));
  const done = await send(path, { answer: "approve", passkey: phone.get(first.body.challenges.approve) });
  assert.equal(done.body.state, "done", JSON.stringify(done.body));
  assert.equal((await s.inside(banto, "get", { collection: "quotes", id: quote })).record.memo, "done");
  assert.equal(s.do(banto, "get", { collection: "quotes", id: quote }).record.memo, null);
});

test("a program works in the trial at another address, with the key it has", async () => {
  const s = shop();
  const one = customer(s);
  const { key } = s.do(owner, "issue_key", { member: "banto" });
  const send = async (path: string, body: unknown, bearer = key) => {
    const res = await ask(s, new Request(`https://office.example${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(body) }));
    return { status: res.status, body: (await res.json()) as any };
  };
  assert.equal((await send("/trial/api/find", { collection: "customers" })).status, 404);
  await s.run(banto, "start_trial");
  const found = await send("/trial/api/get", { collection: "customers", id: one });
  assert.equal(found.body.record.id, one, JSON.stringify(found));
  assert.equal(found.body.inTrial, true);
  assert.notEqual((await send("/trial/api/get", { collection: "customers", id: one }, "")).status, 200);
});

test("going back to an earlier moment keeps the trial apart", async () => {
  const s = shop();
  inUse(s.workspace);
  customer(s);
  await s.run(banto, "start_trial");
  assert.equal(s.workspace.trial.on, true);
  // The copy vanished: it says so, and a new one can begin.
  s.copies.clear();
  await no("refused", () => s.inside(banto, "describe"), /gone/);
  await s.run(owner, "end_trial");
  await s.run(banto, "start_trial");
  await s.inside(banto, "find", { collection: "customers" });
});

test("a database that went back to while a copy was being made does not go on listening", async () => {
  const s = shop();
  inUse(s.workspace);
  customer(s);
  const folder = mkdtempSync(join(tmpdir(), "obanto-trial-"));
  try {
    for (const [n, ended] of [false, true].entries()) {
      s.workspace.trial.start(banto, {}, {});
      const to = s.clock.now.toISOString();
      const path = join(folder, `${n}.db`);
      s.db.all("VACUUM INTO ?", path);
      s.advance(60_000);
      await s.workspace.trial.go();
      assert.equal((await s.run(owner, "in_trial")).trial.state, "ready");
      if (ended) await s.run(owner, "end_trial");
      const then = openDb(path);
      const triggers = () => then.all("SELECT count(*) n FROM sqlite_master WHERE type = 'trigger' AND name LIKE 't:%'")[0]!.n;
      assert.ok(Number(triggers()) > 0);
      const workspace = new Workspace(then, () => new Date(s.clock.now));
      workspace.eraser.afterReturn(JSON.parse(JSON.stringify(keep(s.db, { token: "t1", at: s.clock.now.toISOString(), to, undo: "u" }))) as Kept);
      assert.deepEqual([triggers(), workspace.trial.on, workspace.trial.copying], [0, !ended, false]);
      if (!ended) await s.run(owner, "end_trial");
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("whatever only one side changed comes along, and what both changed alike is no conflict", () => {
  const words = ["a", "b", "c", "d", "e"];
  for (let seed = 0; seed < 3000; seed++) {
    const roll = dice(seed);
    const tree = (deep: number): Data => Object.fromEntries(words.flatMap((w) => (roll.upTo(3) ? [[w, deep && roll.upTo(2) ? tree(deep - 1) : roll.upTo(4)]] : [])));
    const change = (t: Data): Data => Object.fromEntries([...words.flatMap((w): [string, unknown][] => {
      if (!roll.upTo(5)) return roll.upTo(2) ? [] : [[w, 10 + roll.upTo(3)]];
      if (!Object.hasOwn(t, w)) return [];
      return [[w, typeof t[w] === "object" ? change(t[w] as Data) : t[w]]];
    })]);
    const before = tree(2);
    const [real, trial] = [change(before), change(before)];
    const same = (a: unknown, b: unknown) => assert.deepEqual(a, b, `seed ${seed}`);
    const go = (b: Data, r: Data, t: Data) => { const clashes: Clash[] = []; return { is: merge(b, r, t, clashes), clashes: clashes.length }; };
    same(go(before, real, before), { is: real, clashes: 0 });
    same(go(before, before, trial), { is: trial, clashes: 0 });
    same(go(before, real, real), { is: real, clashes: 0 });
    // Which of the two comes first makes no difference, unless both want the same place.
    const [one, other] = [go(before, real, trial), go(before, trial, real)];
    same(one.clashes, other.clashes);
    if (!one.clashes) same(one.is, other.is);
  }
  const clashes: Clash[] = [];
  const lists = merge({ options: ["a", "b"], sort: "x" }, { options: ["a", "b", "c"], sort: "x" }, { options: ["b", "d"], sort: "y" }, clashes) as Data;
  assert.deepEqual([[...(lists.options as string[])].sort(), lists.sort, clashes], [["b", "c", "d"], "y", []]);
});
