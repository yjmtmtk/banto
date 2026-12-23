import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { work } from "../src/http.ts";
import { localKeys, openLocal, serve } from "../src/node.ts";
import { call } from "../src/ops.ts";
import type { Data } from "../src/types.ts";
import { banto, device, owner, preset, refuses } from "./helpers.ts";

const folder = mkdtempSync(join(tmpdir(), "banto-"));
const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
let local: ReturnType<typeof openLocal>;
let running: Awaited<ReturnType<typeof serve>>;
let keys: { owner: string; banto: string; invite: string };
let session = "";

const post = async (path: string, body: unknown, key?: string, headers: Record<string, string> = {}) => {
  const res = await fetch(running.url + path, {
    method: "POST", redirect: "manual",
    headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}), ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: (text && /json/.test(res.headers.get("Content-Type") ?? "") ? JSON.parse(text) : text) as any };
};

before(async () => {
  local = openLocal(folder, true);
  keys = localKeys(folder);
  running = await serve(local, { every: 1e8 });
  const bp = preset("booking");
  bp.roles!.staff!.upload = true;
  bp.collections.sessions!.fields.photo = { type: "file", accept: ["image/*"] };
  bp.collections.sessions!.fields.about = { type: "markdown" };
  bp.roles!.public!.limit = "1000/minute";
  (bp.roles!.public!.can!.sessions as any).read.fields.push("photo", "about");
  call(local.workspace, owner, "apply", { blueprint: bp });
  session = (call(local.workspace, owner, "create", { collection: "sessions", data: { title: "a", startsAt: "2099-01-01", capacity: 10, price: 3000 } }) as any).record.id;
});
after(async () => {
  await running.stop();
  local.close();
  rmSync(folder, { recursive: true });
});

test("HTTP: keys, what is public, GET and POST", async () => {
  assert.equal((await post("/api/find", { collection: "bookings" })).status, 404);
  assert.equal((await post("/api/journal", {})).status, 401);
  assert.equal((await post("/api/find", { collection: "sessions" }, "bnt_wrong")).status, 401);
  const seen = await fetch(`${running.url}/api/find?collection=sessions&where=${encodeURIComponent("left > 0")}&limit=1`);
  assert.equal(((await seen.json()) as any).records.length, 1);
  assert.equal((await fetch(`${running.url}/api/create?collection=sessions`)).status, 405);
  assert.equal((await post("/api/book", "{", undefined)).status, 422);
  assert.equal((await post("/api/book", "{}", undefined, { "Content-Type": "text/plain" })).status, 422);
  assert.equal((await post("/api/book", { session, name: "x".repeat(3 * 1024 * 1024), seats: 1 })).status, 413);
  assert.equal((await post("/api/toString", {}, keys.owner)).status, 404);
  assert.equal((await post("/api/book", { session, name: "山田", seats: "two" })).status, 422);
  const booked = await post("/api/book", { session, name: "山田", seats: "2" });
  assert.equal(booked.status, 200);
  assert.equal("record" in booked.body, false);
});

test("HTTP: a request returns 202 and the page to approve it on; the owner's key can decide", async () => {
  const made = await post("/api/save_member", { id: "new", role: "staff" }, keys.banto);
  assert.equal(made.status, 202);
  assert.equal(made.body.asked.url, `${running.url}/ask/${made.body.asked.id}`);
  assert.equal((await post("/api/decide", { id: made.body.asked.id, approve: true }, keys.banto)).status, 403);
  assert.equal((await post("/api/decide", { id: made.body.asked.id, approve: true }, keys.owner)).body.state, "approved");
});

test("approval: only the person with a registered device decides, once, the request they saw, with that answer", async () => {
  const phone = device(running.url);
  const { invite } = keys;
  assert.equal((await post("/api/find", { collection: "sessions" }, invite)).status, 403, "an invitation does not open the workspace");
  assert.equal((await post("/mcp", { jsonrpc: "2.0", id: 1, method: "ping" }, invite)).status, 403);
  assert.equal((await post("/join", { key: keys.banto })).status, 403, "an AI's key cannot register a device");
  const who = (await post("/join", { key: invite })).body;
  assert.equal((await post("/join", { key: invite, passkey: phone.create(who.challenge) })).status, 200);
  assert.equal((await post("/join", { key: invite })).status, 401, "an invitation works once");

  const ask = async () => (await post("/api/save_member", { id: `m${randomBytes(3).toString("hex")}`, role: "staff", reason: "増員" }, keys.banto)).body.asked;
  const { url, id } = await ask();
  assert.equal(url, `${running.url}/ask/${id}`);
  assert.match((await fetch(url)).headers.get("Content-Security-Policy")!, /script-src 'self'/);
  const slip = (await post(`/ask/${id}`, {})).body;
  assert.deepEqual([slip.state, slip.reason, slip.hidden], ["waiting", "増員", false]);
  const say = (answer: string, passkey: unknown) => post(`/ask/${id}`, { answer, passkey });
  const { approve, decline } = slip.challenges;
  assert.equal((await say("approve", undefined)).status, 401);
  assert.equal((await say("approve", device(running.url).get(approve))).status, 401, "a device that is not registered");
  assert.equal((await say("approve", phone.get(decline))).status, 401, "a signature to decline cannot approve");
  assert.equal((await say("approve", phone.get(approve, 1))).status, 401, "the device did not check the person");
  assert.equal((await say("approve", phone.get(approve, 5, "https://evil.example"))).status, 401, "a signature made on another site");
  assert.equal((await say("approve", { ...phone.get(approve), signature: "AAAA" })).status, 401);
  const other = await ask();
  assert.equal((await post(`/ask/${other.id}`, { answer: "approve", passkey: phone.get(approve) })).status, 401, "does not work for another request");
  assert.equal((await post(`/ask/${id}`, {})).body.state, "waiting");
  const again = (await post(`/ask/${id}`, {})).body.challenges.approve;
  assert.equal((await say("approve", phone.get(again))).body.state, "approved");
  assert.equal((await say("approve", phone.get(again))).status, 401, "a signature works once");
  const no = (await post(`/ask/${other.id}`, {})).body.challenges.decline;
  assert.equal((await post(`/ask/${other.id}`, { answer: "decline", passkey: phone.get(no) })).body.state, "declined");

  const invited = (await post("/api/invite", { member: "owner" }, keys.banto)).body;
  assert.equal(JSON.stringify(invited).includes("/join#"), false, "the AI does not see the invitation link");
  const c = (await post(`/ask/${invited.asked.id}`, {})).body.challenges.approve;
  assert.match((await post(`/ask/${invited.asked.id}`, { answer: "approve", passkey: phone.get(c) })).body.result.url, /\/join#bnt_/);
});

test("there is no admin screen", async () => {
  assert.match(await (await fetch(running.url)).text(), /no admin screen/);
  assert.equal((await fetch(`${running.url}/desk`)).status, 404);
  assert.equal((await fetch(`${running.url}/admin`)).status, 404);
});

test("files: seen by whoever sees the record that uses them; HTML does not open in place", async () => {
  const send = (name: string, type: string, key: string | null) =>
    fetch(`${running.url}/api/files?name=${encodeURIComponent(name)}`, { method: "POST", headers: { "Content-Type": type, ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: "data" });
  assert.equal((await send("a.png", "image/png", null)).status, 403);
  const png = ((await (await send("写真.png", "image/png", keys.banto)).json()) as any).file.id;
  const html = ((await (await send("a.html", "text/html", keys.banto)).json()) as any).file.id;
  assert.equal((await fetch(`${running.url}/files/${png}`)).status, 404);
  const wrong = await post("/api/update", { collection: "sessions", id: session, data: { photo: html } }, keys.banto);
  assert.equal(wrong.status, 422);
  await post("/api/update", { collection: "sessions", id: session, data: { photo: png } }, keys.banto);
  const open = await fetch(`${running.url}/files/${png}`);
  assert.equal(await open.text(), "data");
  assert.equal(open.headers.get("X-Content-Type-Options"), "nosniff");
  const page = await fetch(`${running.url}/files/${html}`, { headers: { Authorization: `Bearer ${keys.owner}` } });
  assert.match(page.headers.get("Content-Disposition")!, /^attachment/);
  const link = (await post("/api/file_link", { id: html }, keys.banto)).body.url;
  assert.equal(await (await fetch(link)).text(), "data", "a link for a person opens without a key");
  assert.equal((await fetch(link.replace(html, png))).status, 404, "does not work for another file");
  assert.equal((await fetch(link.replace(/until=\d+/, "until=9999999999999"))).status, 404);
  await post("/api/update", { collection: "sessions", id: session, data: { open: false } }, keys.banto);
  assert.equal((await fetch(`${running.url}/files/${png}`)).status, 404, "the picture goes out of sight with its record");
  await post("/api/update", { collection: "sessions", id: session, data: { open: true } }, keys.banto);
});

for (const mode of ["legacy", "auto"] as const)
  test(`MCP（${mode}）: 公式の SDK からつながり、持ち主の鍵でも AI としてしか動けない`, async () => {
    const client = new Client({ name: "t", version: "1" }, mode === "auto" ? { versionNegotiation: { mode: "auto" } } : {});
    await client.connect(new StreamableHTTPClientTransport(new URL(`${running.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${keys.owner}` } } }));
    assert.equal(client.getNegotiatedProtocolVersion(), mode === "auto" ? "2026-07-28" : "2025-11-25");
    assert.match(client.getInstructions() ?? "", /体験予約の店/);
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const name of ["describe", "find", "book", "cancel_booking", "apply", "upload"]) assert.ok(names.includes(name), name);
    for (const name of ["decide", "dump", "load"]) {
      assert.equal(names.includes(name), false, name);
      assert.equal((await client.callTool({ name, arguments: {} })).isError, true);
    }
    const me = (await client.callTool({ name: "describe", arguments: {} })).structuredContent as any;
    assert.deepEqual([me.you.role, me.you.kind], ["banto", "agent"]);
    const booked = (await client.callTool({ name: "book", arguments: { session, name: `客${mode}`, seats: 1, reason: "電話" } })).structuredContent as any;
    const asked = (await client.callTool({ name: "issue_key", arguments: { member: "banto" } })).structuredContent as any;
    assert.match(asked.asked.url, /\/ask\/ask_/);
    const full = await client.callTool({ name: "book", arguments: { session, name: "x", seats: 20 } });
    assert.equal(full.isError, true);
    assert.equal((full.structuredContent as any).error.code, "refused");
    const file = (await client.callTool({ name: "upload", arguments: { name: "a.txt", type: "text/plain", text: "こんにちは" } })).structuredContent as any;
    assert.equal(file.file.size, 15);
    await client.close();
  });

test("MCP: refuses a version that does not match the header", async () => {
  const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28" };
  const send = (body: Data, headers: Record<string, string>) => post("/mcp", { jsonrpc: "2.0", id: 1, ...body }, keys.banto, headers);
  const good = { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": "describe" };
  const body = { method: "tools/call", params: { name: "describe", arguments: {}, _meta: meta } };
  assert.equal((await send(body, good)).status, 200);
  assert.equal((await send(body, { ...good, "Mcp-Name": "=?base64?ZGVzY3JpYmU=?=" })).status, 200);
  assert.equal((await send(body, { ...good, "Mcp-Name": "find" })).body.error.code, -32020);
  assert.equal((await send({ method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2030-01-01" } } }, {})).body.error.code, -32022);
  assert.equal((await send({ method: "nope", params: { _meta: meta } }, { ...good, "Mcp-Method": "nope" })).status, 404);
  const none = await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.equal(none.status, 401);
  assert.match(none.headers.get("WWW-Authenticate")!, /resource_metadata=/);
  assert.equal((await post("/mcp", { jsonrpc: "2.0", id: 1, method: "ping" }, keys.banto, { Origin: "https://evil.example" })).status, 403);
});

test("MCP over stdio: connects to a local workspace as banto", async () => {
  const client = new Client({ name: "t", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, "mcp", "--dir", folder] }));
  const me = (await client.callTool({ name: "describe", arguments: {} })).structuredContent as any;
  assert.equal(me.you.role, "banto");
  await client.close();
});

test("OAuth: a person's key gives a key for MCP only; a code works once", async () => {
  const meta = (await (await fetch(`${running.url}/.well-known/oauth-authorization-server`)).json()) as any;
  const redirect = "http://127.0.0.1:9999/cb";
  assert.equal((await post("/oauth/register", { redirect_uris: ["javascript:alert(1)"] })).status, 400);
  const client = (await post("/oauth/register", { client_name: "<b>Claude</b>", redirect_uris: [redirect] })).body.client_id;
  const verifier = "v".repeat(50);
  const query = new URLSearchParams({
    client_id: client, redirect_uri: redirect, response_type: "code", state: "s1", code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  const page = await fetch(`${meta.authorization_endpoint}?${query}`);
  const html = await page.text();
  assert.equal(html.includes("<b>Claude"), false);
  const bad = new URLSearchParams(query);
  bad.set("redirect_uri", "https://evil.example/cb");
  assert.equal((await fetch(`${meta.authorization_endpoint}?${bad}`, { redirect: "manual" })).status, 400);
  const approve = (key: string) => fetch(meta.authorization_endpoint, { method: "POST", redirect: "manual", body: new URLSearchParams([...query, ["key", key], ["decision", "yes"]]) });
  assert.equal((await approve("bnt_bad")).status, 200, "a wrong key goes nowhere");
  const done = await approve(keys.owner);
  assert.equal(done.status, 303);
  const to = new URL(done.headers.get("Location")!);
  assert.deepEqual([to.searchParams.get("state"), to.searchParams.get("iss")], ["s1", running.url]);
  const token = (code: string, v = verifier) =>
    fetch(meta.token_endpoint, { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: client, redirect_uri: redirect, code_verifier: v }) });
  const granted = (await (await token(to.searchParams.get("code")!)).json()) as any;
  assert.match(granted.access_token, /^bnt_/);
  assert.equal((await token(to.searchParams.get("code")!)).status, 400);
  assert.equal((await post("/api/asks", {}, granted.access_token)).status, 403, "does not open the API for people");
  const me = await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "describe", arguments: {} } }, granted.access_token);
  assert.equal(me.body.result.structuredContent.you.role, "banto");
  assert.equal((await approve(granted.access_token)).status, 200, "a key for MCP cannot make another key");
  const other = new URL((await approve(keys.owner)).headers.get("Location")!).searchParams.get("code")!;
  assert.equal((await token(other, "w".repeat(50))).status, 400, "nothing is given when PKCE does not match");
});

test("messages: signed, and sent again later when they fail", async () => {
  const got: { signature: string; body: string }[] = [];
  let status = 500;
  const receiver = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c)).on("end", () => {
      got.push({ signature: String(req.headers["banto-signature"]), body });
      res.writeHead(status).end();
    });
  });
  await new Promise<void>((r) => receiver.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(receiver.address() as { port: number }).port}/`;
  call(local.workspace, owner, "apply", { patch: { hooks: { tell: { on: "run.book", url: "$TELL", body: { text: "=actor.name & ' が予約'" } } } } });
  await post("/api/book", { session, name: "通知", seats: 1 });
  await work(local, { TELL: url });
  assert.equal((call(local.workspace, owner, "messages", {}) as any).messages[0].error, "HTTP 500");
  status = 200;
  local.workspace.db.all("UPDATE outbox SET next_at = '2000'");
  await work(local, { TELL: url });
  assert.equal((call(local.workspace, owner, "messages", {}) as any).messages[0].state, "sent");
  assert.equal(got.length, 2);
  assert.deepEqual(JSON.parse(got[1]!.body), { text: "Visitor が予約" });
  const [, at, v1] = /^t=(\d+),v1=(\w+)$/.exec(got[1]!.signature)!;
  const { createHmac } = await import("node:crypto");
  assert.equal(createHmac("sha256", (call(local.workspace, owner, "hook_secret", { hook: "tell" }) as any).secret).update(`${at}.${got[1]!.body}`).digest("hex"), v1);
  refuses("forbidden", () => call(local.workspace, banto, "hook_secret", { hook: "tell" }));
  receiver.close();
});

test("OpenAPI: describes what this member may use, and every reference in it leads somewhere", async () => {
  const get = async (key?: string) => (await (await fetch(running.url + "/api/openapi", key ? { headers: { Authorization: `Bearer ${key}` } } : {})).json()) as any;
  const [visitor, all] = [await get(), await get(keys.owner)];
  for (const doc of [visitor, all]) {
    assert.equal(doc.openapi, "3.1.0");
    for (const [, name] of JSON.stringify(doc).matchAll(/"#\/components\/schemas\/(\w+)"/g)) assert.ok(doc.components.schemas[name!], name);
    const ids = Object.values<any>(doc.paths).flatMap((p) => Object.values<any>(p).map((o) => o.operationId));
    assert.equal(new Set(ids).size, ids.length);
  }
  assert.ok(visitor.paths["/api/book"] && !visitor.paths["/api/update"] && !visitor.components.schemas.bookings, "not a word about what a visitor cannot see");
  const { left, price } = all.components.schemas.sessions.properties;
  assert.ok(left.readOnly && price.type.includes("null"));
  assert.ok(!all.components.schemas.sessions_create.properties.left);
  assert.deepEqual(all.components.schemas.sessions_create.required.includes("title"), true);
});

test("CLI: turns words into types; mistakes give exit code 1 and go to standard error", () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args, "--dir", folder], { encoding: "utf8" });
  const made = JSON.parse(run("create", "sessions", "title=CLI", "startsAt=2099-02-01 10:00", "capacity=3", "open=false", "-m", "試し").stdout);
  assert.deepEqual([made.record.capacity, made.record.open], [3, false]);
  assert.equal(JSON.parse(run("find", "sessions", "--where", "title == 'CLI'").stdout).records.length, 1);
  assert.equal(JSON.parse(run("journal", "sessions", made.record.id).stdout).entries[0].reason, "試し");
  assert.equal(JSON.parse(run("delete", "sessions", made.record.id).stdout).deleted, made.record.id);
  const asked = JSON.parse(run("purge", "sessions", made.record.id).stdout).asked.id;
  const refused = run("approve", asked);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Only a person can approve/);
  assert.equal(JSON.parse(run("approve", asked, "--owner").stdout).state, "approved");
  assert.match(run("blueprint", "--guide").stdout, /# Writing a blueprint/);
  assert.ok(Array.isArray(JSON.parse(run("files", "--unused").stdout).files));
  assert.equal("url" in JSON.parse(run("blueprint", "path=roles").stdout), false);
  assert.match(run("export").stderr, /--owner/);
  const list = join(folder, "list.json");
  writeFileSync(list, JSON.stringify([1, 2].map((n) => ({ title: `${n}`, startsAt: "2099-02-01 10:00", capacity: 3 }))));
  for (const way of [["--records", `@${list}`], [`records:=@${list}`], [`--records:=@${list}`]]) {
    const { ids } = JSON.parse(run("create", "sessions", ...way).stdout);
    assert.equal(ids.length, 2);
    run("delete", "sessions", `ids:=${JSON.stringify(ids)}`);
  }
  assert.match(run("create", "sessions", "--records", "@nowhere.json").stderr, /There is no file nowhere\.json/);
  const again = run("purge", "sessions", run("find", "sessions").stdout.match(/sess_\w+/)![0]);
  assert.match(again.stderr, /Delete it first/);
  const lost = spawnSync(process.execPath, [cli, "wait", "ask_nothing", "--dir", folder], { encoding: "utf8", timeout: 20_000 });
  assert.equal(lost.status, 1, "it ends when there is nothing to wait for");
});

test("what is erased for good is not left in the files of the database, nor in one from an earlier version", () => {
  const name = "Yamada-Hanako-7";
  for (const old of [false, true]) {
    const dir = mkdtempSync(join(tmpdir(), "banto-erase-"));
    let here = openLocal(dir, true);
    if (old) here.workspace.db.all("PRAGMA user_version = 0"), here.workspace.db.all("PRAGMA secure_delete = OFF");
    const act = (op: string, input: Data) => call(here.workspace, owner, op, input) as any;
    act("apply", { blueprint: { name: "x", collections: { people: { fields: { name: { type: "text" }, about: { type: "text" } } } } } });
    const id = act("create", { collection: "people", data: { name, about: `${name} `.repeat(120) } }).record.id;
    act("update", { collection: "people", id, data: { about: "short" } });
    act("create", { collection: "people", data: { name: "someone else" } });
    act("delete", { collection: "people", id });
    const found = () => readdirSync(join(dir, ".banto")).filter((f) => /\.db/.test(f) && readFileSync(join(dir, ".banto", f)).includes(name));
    assert.notEqual(found().length, 0);
    if (old) {
      // Erased before there was any cleaning: opening it with this version is enough.
      here.workspace.db.scrub = () => {};
      act("purge", { collection: "people", id });
      here.close();
      here = openLocal(dir);
    } else act("purge", { collection: "people", id });
    assert.deepEqual(found(), []);
    here.close();
    rmSync(dir, { recursive: true });
  }
});

test("two processes booking at once never go over capacity", async () => {
  const id = (call(local.workspace, owner, "create", { collection: "sessions", data: { title: "競争", startsAt: "2099-01-01", capacity: 5 } }) as any).record.id;
  const script = `import { openLocal } from ${JSON.stringify(new URL("../src/node.ts", import.meta.url).href)};
    const { workspace } = openLocal(${JSON.stringify(folder)}); let n = 0;
    for (let i = 0; i < 10; i++) try { workspace.run({ id: "banto", name: "b", role: "banto", kind: "agent" }, { action: "book", input: { session: ${JSON.stringify(id)}, name: "x", seats: 1 } }, {}); n++; } catch (e) { if (e.code !== "refused") throw e; }
    console.log(n);`;
  const counts = await Promise.all([0, 1, 2].map(() => new Promise<number>((resolve) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (c) => (out += c)).on("end", () => resolve(Number(out)));
  })));
  assert.equal(counts.reduce((a, b) => a + b), 5);
});

test("moving: an export has the files too, and opens as it is in another workspace", async () => {
  const photo = randomBytes(3000);
  const sent = await fetch(`${running.url}/api/files?name=a.png`, { method: "POST", headers: { "Content-Type": "image/png", Authorization: `Bearer ${keys.banto}` }, body: photo });
  const id = ((await sent.json()) as any).file.id;
  const next = mkdtempSync(join(tmpdir(), "banto-next-"));
  try {
    const run = (dir: string, ...args: string[]) => {
      const done = spawnSync(process.execPath, [cli, "--dir", dir, "--owner", ...args], { encoding: "utf8" });
      assert.equal(done.status, 0, done.stderr);
      return done.stdout;
    };
    const file = join(next, "out.json");
    run(folder, "export", file);
    openLocal(next, true).close();
    assert.ok(JSON.parse(run(next, "import", file)).files >= 1);
    const moved = openLocal(next);
    assert.deepEqual(Buffer.from(await new Response((await moved.blobs.get(id)) as BodyInit).arrayBuffer()), photo);
    assert.throws(() => moved.workspace.awaits(owner, id, 1), /file size/);
    moved.close();
  } finally {
    rmSync(next, { recursive: true });
  }
});

test("a workspace from an earlier version, with an AI the owner connected by passkey: a refund over the limit always asks the owner", async () => {
  const dir = mkdtempSync(join(tmpdir(), "banto-old-"));
  // Earlier versions only had confirmations on roles.
  const bp = preset("booking");
  delete bp.actions!.cancel_booking!.ask;
  bp.roles!.staff!.run!.cancel_booking = { ask: "input.refund > 5000" };
  const old = openLocal(dir, true);
  call(old.workspace, owner, "apply", { blueprint: bp });
  const s = (call(old.workspace, owner, "create", { collection: "sessions", data: { title: "陶芸", startsAt: "2099-01-01", capacity: 9, price: 5500 } }) as any).record.id;
  const [big, small] = [0, 1].map(() => (call(old.workspace, owner, "book", { session: s, name: "田中", seats: 2 }) as any).made.booking.id);
  old.workspace.db.all("DELETE FROM meta WHERE key = 'format'");
  old.close();

  const workspace = openLocal(dir);
  const web = await serve(workspace, { every: 1e8 });
  try {
    const send = async (path: string, body: unknown, key?: string) =>
      (await (await fetch(web.url + path, { method: "POST", headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify(body) })).json()) as any;
    const secret = localKeys(dir).owner;
    const phone = device(web.url);
    await send("/join", { key: secret, passkey: phone.create((await send("/join", { key: secret })).challenge) });

    // Connect the way claude.ai does.
    const redirect = "http://127.0.0.1:9999/cb";
    const client = (await send("/oauth/register", { client_name: "Claude", redirect_uris: [redirect] })).client_id;
    const verifier = "v".repeat(50);
    const query = new URLSearchParams({ client_id: client, redirect_uri: redirect, response_type: "code", state: "s", code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url") });
    const challenge = /data-prove="([^"]+)"/.exec(await (await fetch(`${web.url}/oauth/authorize?${query}`)).text())![1]!.replace(/&#(\d+);/g, (_, c) => String.fromCharCode(Number(c)));
    const allowed = await fetch(`${web.url}/oauth/authorize`, { method: "POST", redirect: "manual", body: new URLSearchParams([...query, ["passkey", JSON.stringify(phone.get(challenge))], ["decision", "yes"]]) });
    const code = new URL(allowed.headers.get("Location")!).searchParams.get("code")!;
    const { access_token } = (await (await fetch(`${web.url}/oauth/token`, { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: client, redirect_uri: redirect, code_verifier: verifier }) })).json()) as any;
    const tool = async (name: string, args: Data) => (await send("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, access_token)).result.structuredContent;

    assert.ok((await tool("cancel_booking", { id: small, refund: 5000 })).tx, "up to the limit it does not ask");
    const { asked } = await tool("cancel_booking", { id: big, refund: 11000, reason: "旦那の依頼" });
    assert.ok(asked.url.startsWith(`${web.url}/ask/`));
    assert.equal((await tool("get", { collection: "bookings", id: big })).record.state, "requested", "nothing has changed yet");
    assert.ok((await tool("apply", { patch: { actions: { cancel_booking: { ask: null } } } })).asked, "removing the confirmation asks the owner too");
    const slip = await send(`/ask/${asked.id}`, {});
    assert.equal((await tool("asks", { id: asked.id, wait: 1 })).asks[0].state, "waiting", "returns after a while when nobody decides");
    const waited = tool("asks", { id: asked.id, wait: 45 });
    const started = Date.now();
    assert.equal((await send(`/ask/${asked.id}`, { answer: "approve", passkey: phone.get(slip.challenges.approve) })).state, "approved");
    const [told] = (await waited).asks;
    assert.equal(told.state, "approved", "the AI notices the decision by itself");
    assert.ok(told.result && Date.now() - started < 3000);
    assert.equal((await tool("get", { collection: "bookings", id: big })).record.refund, 11000);
    const entry = (await tool("journal", { collection: "bookings", id: big })).entries[0];
    assert.deepEqual([entry.by, entry.viaAi, entry.approvedBy], ["owner", true, "owner"], "shows what the AI did and who approved");
    assert.equal(workspace.workspace.rev, 2, "brought up to date only once");
  } finally {
    await web.stop();
    workspace.close();
    rmSync(dir, { recursive: true });
  }
});
