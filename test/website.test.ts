import assert from "node:assert/strict";
import { test } from "node:test";
import { handle } from "../src/http.ts";
import { call } from "../src/ops.ts";
import type { Data } from "../src/types.ts";
import { Workspace } from "../src/workspace.ts";
import { banto, inUse, open, owner, preset, refuses } from "./helpers.ts";

/** What a website made elsewhere gets, and what it may send. */
const visitor = { id: "public", name: "", role: "public", kind: "public" as const };
const send = async (t: ReturnType<typeof open>, op: string, body: Data, key?: string, more: Data = {}) => {
  const res = await handle(new Request(`https://workspace.example/api/${op}`, { method: "POST", headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}), ...more }, body: JSON.stringify(body) }), { workspace: t.workspace, blobs: null, origin: "1.1.1.1" });
  return { status: res.status, headers: res.headers, body: (await res.json()) as any };
};

test("a website hears only what is public, with what it needs to show it", async () => {
  const t = open(preset("news"));
  const write = (data: Data) => t.do(owner, "create", { collection: "news", data }).record.id as string;
  const shown = write({ title: "<b>冬の</b>営業", body: "**年末**は休みます。\n\n<script>alert(1)</script>" });
  const draft = write({ title: "まだ秘密", body: "x" });
  t.do(owner, "publish", { id: shown });
  const list = await send(t, "find", { collection: "news", html: true });
  assert.equal(list.headers.get("Access-Control-Allow-Origin"), "*");
  assert.deepEqual(list.body.records.map((r: Data) => r.id), [shown]);
  const [record] = list.body.records;
  assert.deepEqual(list.body.html, ["body"]);
  assert.match(record.body, /<strong>年末<\/strong>は休みます/);
  assert.ok(!record.body.includes("<script>") && record.title === "<b>冬の</b>営業" && !("state" in record));
  assert.equal(list.body.zone, "Asia/Tokyo");
  assert.equal((await send(t, "get", { collection: "news", id: draft })).status, 404);
  assert.equal((await send(t, "find", { collection: "inquiries" })).status, 404);
});

test("the way to write a value into a condition is the one the guide says", () => {
  const t = open({ name: "x", collections: { a: { fields: { name: { type: "text" } } } } });
  const guide = t.do(banto, "guide", { topic: "rest" }).guide as string;
  assert.match(guide, /with `\\'` for a quote and `\\\\` for a backslash/);
  for (const name of ["it's", "a\\b", "' or 1 == 1 or '", "\\'"]) {
    t.do(owner, "create", { collection: "a", data: { name } });
    assert.deepEqual(t.do(owner, "find", { collection: "a", where: `name == '${name.replace(/[\\']/g, "\\$&")}'` }).records.map((r: Data) => r.name), [name]);
  }
  t.do(owner, "create", { collection: "a", data: { name: "ABC" } });
  assert.equal(t.do(owner, "find", { collection: "a", where: "contains(name, 'abc')" }).records.length, 1);
});

test("the guide's key for a form sends that form and nothing else, and visitors cannot go around it", async () => {
  const t = open({ name: "x", collections: { inquiries: { fields: { name: { type: "text" }, text: { type: "text" }, state: { type: "text", default: "new" } } }, news: { fields: { title: { type: "text" } } } } });
  const role = /`("contact_form": .*)`\. All visitors/.exec(t.do(banto, "guide", { topic: "rest" }).guide)![1]!;
  t.do(owner, "apply", { patch: { roles: JSON.parse(`{${role}}`) } });
  t.do(owner, "save_member", { id: "form", name: "Form", role: "contact_form", kind: "agent" });
  const { key } = t.workspace.people.newKey("form", "server of the site", "all", null);
  const data = { name: "Tanaka", text: "Hello" };
  assert.equal((await send(t, "create", { collection: "inquiries", data }, key)).status, 200);
  assert.equal((await send(t, "create", { collection: "inquiries", data })).status, 401);
  assert.equal((await send(t, "create", { collection: "inquiries", data: { ...data, state: "done" } }, key)).status, 403);
  for (const [op, body] of [["find", { collection: "inquiries" }], ["create", { collection: "news", data: { title: "x" } }], ["blueprint", {}], ["members", {}]] as const)
    assert.ok([403, 404].includes((await send(t, op, body, key)).status), op);
  assert.deepEqual(t.do({ id: "form", name: "Form", role: "contact_form", kind: "agent" }, "changes").changes, [], "nothing of what was done");
});

test("a form is refused in the visitor's language, field by field, and 30 a minute are heard from one address, refused ones too", async () => {
  const bp = preset("news");
  delete (bp.roles as Data & { public: Data }).public.limit;
  const t = open(bp);
  const form = (data: Data) => send(t, "create", { collection: "inquiries", data }, undefined, { "Accept-Language": "ja" });
  const wrong = await form({ name: "客", email: "x", message: "a" });
  assert.equal(wrong.status, 422);
  assert.match(wrong.body.error.message, /[ぁ-ん]/);
  assert.deepEqual(wrong.body.error.details.map((d: Data) => d.field), ["email"]);
  const answers: number[] = [];
  for (let i = 0; i < 30; i++) answers.push((await form({ name: "客", email: "a@b.jp", message: "a" })).status);
  assert.deepEqual([answers.filter((s) => s === 200).length, answers.at(-1)], [29, 429]);
});

test("files: pictures in published text are public; unused ones go after 7 days", () => {
  const t = open(preset("news"));
  const add = (id: string, by = owner) => t.workspace.shelf.add(by, { id, name: `${id}.png`, type: "image/png", size: 3 });
  ["file_a", "file_b", "file_d", "file_e"].forEach((id) => add(id));
  const { id } = t.do(owner, "create", { collection: "news", data: { title: "a", body: "![写真](/files/file_a)", image: "file_b" } }).record;
  refuses("not_found", () => t.workspace.shelf.get(visitor, "file_a"));
  t.do(owner, "publish", { id });
  for (const f of ["file_a", "file_b"]) assert.equal(t.workspace.shelf.get(visitor, f).id, f);
  const writer = t.member("w", "writer");
  t.do(writer, "create", { collection: "news", data: { title: "x", body: "/files/file_d" } });
  refuses("not_found", () => t.workspace.shelf.get(writer, "file_d"));
  t.do(owner, "delete", { collection: "news", id });
  assert.ok(t.workspace.nextWake()! > t.clock.now.getTime());
  const gone = () => t.workspace.shelf.gone().map((f) => f.id);
  t.advance(8 * 86_400_000);
  t.workspace.tick();
  assert.deepEqual(gone(), ["file_e"], "never used");
  t.advance(84 * 86_400_000);
  t.workspace.tick();
  assert.deepEqual(gone().sort(), ["file_a", "file_b", "file_e"], "90 days after their record was deleted; a text that only mentions one keeps it");
});

test("what a workspace still says of a plugin stands in nobody's way, and nothing new can wait there", async () => {
  const t = open(preset("news"));
  t.do(owner, "create", { collection: "news", data: { title: "a" } });
  // As a workspace from before looks: written while the plugin was there.
  const old = { ...t.workspace.blueprint, plugins: { site: { pages: { "/": { html: "<h1>Hello</h1>" } } } } };
  t.db.all("INSERT INTO blueprints(rev,at,by,reason,body) VALUES(?,?,?,?,?)", t.workspace.rev + 1, t.clock.now.toISOString(), "owner", null, JSON.stringify(old));
  const workspace = new Workspace(t.db, () => t.clock.now);
  inUse(workspace);
  const act = (input: Data) => call(workspace, banto, "apply", input) as Data;
  const before = workspace.rev;
  const top = await handle(new Request("https://x.test/"), { workspace, blobs: null });
  assert.match(await top.text(), /Connect an AI/);
  assert.equal(((call(workspace, banto, "find", { collection: "news" }) as Data).records as Data[]).length, 1);
  assert.match(JSON.stringify(act({ patch: { description: "x" } }).notes), /no plugins any more.*plugins\.site/);
  assert.equal(workspace.blueprint.description, "x");
  refuses("invalid", () => act({ patch: { plugins: { other: {} } } }));
  refuses("invalid", () => act({ patch: { plugins: { site: { pages: { "/": null } } } } }));
  assert.notEqual(act({ patch: { plugins: { site: null } } }).state, "waiting", "nobody has to be asked about what does nothing");
  assert.deepEqual(workspace.blueprint.plugins ?? {}, {});
  const back = act({ revision: before });
  assert.equal(back.state, "waiting", "an earlier blueprint that had it can come back, once a person has seen what is in it");
});
