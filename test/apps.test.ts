import assert from "node:assert/strict";
import { createHash, createPublicKey, createVerify } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { localKeys, openLocal, serve } from "../src/node.ts";
import { call } from "../src/ops.ts";
import type { Data } from "../src/types.ts";
import { as, device, inUse, open, owner, refuses } from "./helpers.ts";

const folder = mkdtempSync(join(tmpdir(), "obanto-apps-"));
let local: ReturnType<typeof openLocal>;
let web: Awaited<ReturnType<typeof serve>>;
const phones: Record<string, ReturnType<typeof device>> = {};
const back = "https://sales.example/callback";
const shop = {
  name: "Shop",
  collections: { deals: { fields: { name: { type: "text" }, amount: { type: "number" }, cost: { type: "number" }, off: { type: "number", default: 0 } } } },
  actions: { discount: { on: "deals", label: "Discount", input: { off: { type: "number" } }, ask: "input.off > 10", steps: [{ set: { off: "=input.off" } }] } },
  roles: { sales: { label: "Sales team", can: { deals: { read: { fields: ["name", "amount", "off"] }, update: { fields: ["name"] } } }, run: { discount: true } }, store: { can: { deals: "read" } } },
  apps: { sales: { label: "Sales board", returns: [back], roles: ["sales"], work: true }, wiki: { returns: ["https://wiki.example/cb"] } },
};
const post = async (path: string, body: unknown, key?: string) => {
  const res = await fetch(web.url + path, { method: "POST", headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
};
const verifier = "v".repeat(50);
const query = (more: Record<string, string> = {}) => new URLSearchParams({
  client_id: "sales", redirect_uri: back, response_type: "code", scope: "openid profile", state: "s1", nonce: "n1", code_challenge_method: "S256",
  code_challenge: createHash("sha256").update(verifier).digest("base64url"), ...more,
});
/** Somebody opens the page where they sign in, and answers it with their device. */
async function enter(who: string, more: Record<string, string> = {}) {
  const asked = query(more);
  const html = await (await fetch(`${web.url}/oauth/authorize?${asked}`)).text();
  const challenge = /data-prove="([^"]+)"/.exec(html)![1]!.replace(/&#(\d+);/g, (_, c) => String.fromCharCode(Number(c)));
  const done = await fetch(`${web.url}/oauth/authorize`, { method: "POST", redirect: "manual", body: new URLSearchParams([...asked, ["passkey", JSON.stringify(phones[who]!.get(challenge))], ["decision", "yes"]]) });
  return { html, status: done.status, text: await done.text(), to: done.headers.get("Location") ? new URL(done.headers.get("Location")!) : null };
}
const swap = async (code: string, more: Record<string, string> = {}) => {
  const res = await fetch(`${web.url}/oauth/token`, { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: "sales", redirect_uri: back, code_verifier: verifier, ...more }) });
  return { status: res.status, body: (await res.json()) as any };
};
const keyOf = async (who: string, more: Record<string, string> = {}) => (await swap((await enter(who, more)).to!.searchParams.get("code")!, { ...(more.client_id ? { client_id: more.client_id } : {}), ...(more.redirect_uri ? { redirect_uri: more.redirect_uri } : {}) })).body;
const wiki = { client_id: "wiki", redirect_uri: "https://wiki.example/cb" };
const change = (patch: Data) => call(local.workspace, owner, "apply", { patch });

before(async () => {
  local = openLocal(folder, true);
  web = await serve(local, { every: 1e8 });
  call(local.workspace, owner, "apply", { blueprint: shop as unknown as Data });
  call(local.workspace, owner, "create", { collection: "deals", data: { name: "Chairs", amount: 100, cost: 60 } });
  for (const [id, role] of [["owner", "owner"], ["aya", "sales"], ["ken", "store"]] as const) {
    if (id !== "owner") local.workspace.people.save({ id: "chg_a", actor: owner, notes: [], now: new Date() } as any, { id, name: id.toUpperCase(), role, kind: "person" });
    phones[id] = device(web.url);
    const key = id === "owner" ? localKeys(folder).owner : local.workspace.people.newKey(id, "invitation", "join", 1).key;
    await post("/join", { key, passkey: phones[id]!.create((await post("/join", { key })).body.challenge) });
  }
});
after(async () => {
  await web.stop();
  local.close();
  rmSync(folder, { recursive: true });
});

test("an app made elsewhere hears who signed in, in a form that anyone can check", async () => {
  const meta = (await (await fetch(`${web.url}/.well-known/openid-configuration`)).json()) as any;
  const { html, to } = await enter("aya");
  assert.ok(html.includes("Sales board") && html.includes("sales.example"));
  for (const [button] of html.matchAll(/<button type="button"[^>]*>/g)) assert.match(button, / disabled/, "a button that needs the script waits for it, or a quick press is lost");
  assert.deepEqual([to!.origin + to!.pathname, to!.searchParams.get("state"), to!.searchParams.get("iss")], [back, "s1", web.url]);
  const { body } = await swap(to!.searchParams.get("code")!);
  assert.equal(body.expires_in, 86_400);
  const [head, claims, signature] = body.id_token.split(".");
  const read = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());
  const { keys } = (await (await fetch(meta.jwks_uri)).json()) as any;
  assert.deepEqual([keys.length, keys[0].kid, keys[0].d], [1, read(head).kid, undefined], "only the half everyone may have");
  assert.ok(createVerify("RSA-SHA256").update(`${head}.${claims}`).verify(createPublicKey({ key: keys[0], format: "jwk" }), signature, "base64url"));
  const { iss, aud, sub, nonce, name, role, role_name, exp, iat } = read(claims);
  assert.deepEqual([iss, aud, sub, nonce, name, role, role_name, exp - iat], [web.url, "sales", "aya", "n1", "AYA", "sales", "Sales team", 600]);
  const me = (await (await fetch(meta.userinfo_endpoint, { headers: { Authorization: `Bearer ${body.access_token}` } })).json()) as any;
  assert.deepEqual(me, { sub: "aya", name: "AYA", preferred_username: "aya", role: "sales", role_name: "Sales team", roles: ["sales"] });
  assert.equal((await swap(to!.searchParams.get("code")!)).status, 400, "a code works once");
});

test("nobody gets in who may not, and nothing is sent to another address", async () => {
  const wrong = await enter("ken");
  assert.deepEqual([wrong.status, wrong.to], [403, null]);
  for (const more of [{ redirect_uri: "https://evil.example/callback" }, { redirect_uri: `${back}/x` }, { client_id: "nothing" }, { client_id: "constructor" }, { code_challenge_method: "plain" }] as Record<string, string>[])
    assert.equal((await fetch(`${web.url}/oauth/authorize?${query(more)}`, { redirect: "manual" })).status, 400, JSON.stringify(more));
  // An AI may have a key of the person. It is not the person.
  const byKey = await fetch(`${web.url}/oauth/authorize`, { method: "POST", redirect: "manual", body: new URLSearchParams([...query(), ["key", localKeys(folder).owner], ["decision", "yes"]]) });
  assert.equal(byKey.status, 200);
  assert.match(await byKey.text(), /couldn’t confirm/);
  const silent = await fetch(`${web.url}/oauth/authorize?${query({ prompt: "none" })}`, { redirect: "manual" });
  assert.equal(new URL(silent.headers.get("Location")!).searchParams.get("error"), "login_required");
  const code = (await enter("aya")).to!.searchParams.get("code")!;
  assert.equal((await swap(code, { client_id: "wiki" })).status, 400, "a code is for one app");
  assert.equal((await swap((await enter("aya")).to!.searchParams.get("code")!, { code_verifier: "w".repeat(50) })).status, 400);
});

test("with work it reads and writes as the person may, and what needs a yes waits for one", async () => {
  const { access_token: key } = await keyOf("aya");
  const { records } = (await post("/api/find", { collection: "deals" }, key)).body;
  assert.deepEqual([records[0].name, "cost" in records[0]], ["Chairs", false]);
  assert.equal((await post("/api/update", { collection: "deals", id: records[0].id, data: { amount: 1 } }, key)).status, 403);
  assert.equal((await post("/api/discount", { id: records[0].id, off: 5 }, key)).status, 200);
  const asked = await post("/api/discount", { id: records[0].id, off: 50 }, key);
  assert.equal(asked.status, 202);
  assert.ok(asked.body.url.startsWith(`${web.url}/ask/`));
  assert.notEqual((await post("/api/decide", { change: asked.body.change, approve: true }, key)).status, 200);
  const slip = (await post(`/ask/${asked.body.change}`, {})).body;
  assert.match(slip.from, /^AYA \(in Sales board\)/, "whoever decides sees which app it came from, and that no AI asked");
  assert.equal((await post(`/ask/${asked.body.change}`, { answer: "approve", passkey: phones.owner!.get(slip.challenges.approve) })).body.state, "done");
  assert.equal((await post("/api/get", { collection: "deals", id: records[0].id }, key)).body.record.off, 50);
  const { changes } = call(local.workspace, owner, "changes", { state: "done", collection: "deals", id: records[0].id }) as any;
  const hers = changes.filter((c: any) => c.by === "aya");
  assert.equal(hers.length, 2);
  assert.ok(hers.every((c: any) => c.via === "Sales board" && !c.viaAi), JSON.stringify(hers));
});

test("whoever signs in, an app never touches the workspace itself", async () => {
  const { access_token: key } = await keyOf("owner");
  assert.equal((await post("/api/find", { collection: "deals" }, key)).body.records[0].cost, 60);
  for (const [op, input] of Object.entries({ apply: { patch: { name: "x" } }, blueprint: {}, members: {}, issue_key: { member: "aya" }, invite: { member: "aya" }, dump: {}, purge: { collection: "deals", id: "x" }, undo: { change: "x" }, decide: { change: "x", approve: true } }))
    assert.equal((await post(`/api/${op}`, input, key)).status, 403, op);
  assert.equal((await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }, key)).status, 403);
  const paths = Object.keys(((await (await fetch(`${web.url}/api/openapi`, { headers: { Authorization: `Bearer ${key}` } })).json()) as any).paths);
  assert.equal(paths.some((p) => /apply|members|dump/.test(p)), false, paths.join());
  const only = await keyOf("aya", wiki);
  assert.equal((await post("/api/find", { collection: "deals" }, only.access_token)).status, 403, "without work it only hears who that is");
});

test("it ends at once: for one person, for a role, for the app, and by itself", async () => {
  const works = async (key: string) => (await post("/api/describe", {}, key)).status === 200;
  const keys = [(await keyOf("aya")).access_token, (await keyOf("aya")).access_token, (await keyOf("owner")).access_token];
  await fetch(`${web.url}/oauth/revoke`, { method: "POST", body: new URLSearchParams({ token: keys[0] }) });
  assert.deepEqual(await Promise.all(keys.map(works)), [false, true, true]);
  change({ apps: { sales: { roles: ["store"] } } });
  assert.deepEqual(await Promise.all(keys.map(works)), [false, false, true]);
  change({ apps: { sales: { roles: ["sales"], work: null } } });
  assert.deepEqual(await Promise.all(keys.map(works)), [false, false, false]);
  change({ apps: { sales: { work: true, stay: "8h" } } });
  assert.deepEqual(await Promise.all(keys.map(works)), [false, true, true]);
  assert.equal((await keyOf("aya")).expires_in, 28_800);
  change({ apps: { sales: null } });
  assert.deepEqual(await Promise.all(keys.map(works)), [false, false, false]);
});

test("letting an app in, or changing one, asks a person. Taking one out does not", () => {
  const t = open(shop as unknown as Data);
  inUse(t.workspace);
  const banto = { ...as("banto"), kind: "agent" as const };
  const asks = (patch: Data) => (t.do(banto, "apply", { patch }) as Data).state === "waiting";
  assert.ok(asks({ apps: { crm: { returns: ["https://crm.example/cb"] } } }));
  assert.ok(asks({ apps: { wiki: { work: true } } }));
  assert.ok(asks({ apps: { wiki: { label: "Sales board" } } }));
  assert.ok(asks({ apps: { wiki: { returns: ["https://evil.example/cb"] } } }));
  assert.equal(asks({ apps: { wiki: null } }), false);
  for (const returns of [[], ["http://sales.example/cb"], ["javascript:alert(1)"], ["https://a.example/#x"], "https://a.example"])
    refuses("invalid", () => t.do(owner, "apply", { patch: { apps: { bad: { returns } } } }));
  refuses("invalid", () => t.do(owner, "apply", { patch: { apps: { bad: { returns: [back], stay: "1y" } } } }));
  refuses("invalid", () => t.do(owner, "apply", { patch: { apps: { bad: { returns: [back], roles: ["nobody"] } } } }));
});
