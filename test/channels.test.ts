import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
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
import { owner, preset } from "./helpers.ts";

const folder = mkdtempSync(join(tmpdir(), "banto-"));
const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
let local: ReturnType<typeof openLocal>;
let running: Awaited<ReturnType<typeof serve>>;
let keys: { owner: string; banto: string };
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
  call(local.shop, owner, "apply", { blueprint: bp });
  session = (call(local.shop, owner, "create", { collection: "sessions", data: { title: "a", startsAt: "2099-01-01", capacity: 10, price: 3000 } }) as any).record.id;
});
after(async () => {
  await running.stop();
  local.close();
  rmSync(folder, { recursive: true });
});

test("HTTP: 鍵、公開の範囲、GET と POST の区別", async () => {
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
  assert.equal((await post("/api/book", { session, name: "山田", seats: "2" })).status, 422);
  const booked = await post("/api/book", { session, name: "山田", seats: 2 });
  assert.equal(booked.status, 200);
  assert.equal("record" in booked.body, false);
});

test("HTTP: 伺いは 202 と、承認の画面への場所を返す。持ち主の鍵なら決められる", async () => {
  const made = await post("/api/delete", { collection: "bookings", id: (await post("/api/find", { collection: "bookings" }, keys.banto)).body.records[0].id, reason: "重複" }, keys.banto);
  assert.equal(made.status, 202);
  assert.equal(made.body.asked.url, `${running.url}/desk#${made.body.asked.id}`);
  assert.equal((await post("/api/decide", { id: made.body.asked.id, approve: true }, keys.banto)).status, 404);
  assert.equal((await post("/api/decide", { id: made.body.asked.id, approve: true }, keys.owner)).body.state, "approved");
});

test("ファイル: 載せたレコードが見える人にだけ見える。HTML は開かせない", async () => {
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
  await post("/api/update", { collection: "sessions", id: session, data: { open: false } }, keys.banto);
  assert.equal((await fetch(`${running.url}/files/${png}`)).status, 404, "見えなくなったレコードの写真も、見えなくなる");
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
    for (const name of ["decide", "issue_key", "save_member", "dump", "load", "revoke_key"]) {
      assert.equal(names.includes(name), false, name);
      assert.equal((await client.callTool({ name, arguments: {} })).isError, true);
    }
    const me = (await client.callTool({ name: "describe", arguments: {} })).structuredContent as any;
    assert.deepEqual([me.you.role, me.you.kind], ["banto", "agent"]);
    const booked = (await client.callTool({ name: "book", arguments: { session, name: `客${mode}`, seats: 1, reason: "電話" } })).structuredContent as any;
    const asked = (await client.callTool({ name: "delete", arguments: { collection: "bookings", id: booked.made.booking.id } })).structuredContent as any;
    assert.match(asked.asked.url, /\/desk#ask_/);
    const full = await client.callTool({ name: "book", arguments: { session, name: "x", seats: 20 } });
    assert.equal(full.isError, true);
    assert.equal((full.structuredContent as any).error.code, "refused");
    const file = (await client.callTool({ name: "upload", arguments: { name: "a.txt", type: "text/plain", text: "こんにちは" } })).structuredContent as any;
    assert.equal(file.file.size, 15);
    await client.close();
  });

test("MCP: 版と見出しの食い違いを断る", async () => {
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

test("MCP（stdio）: 手元の店に、番頭としてつながる", async () => {
  const client = new Client({ name: "t", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, "mcp", "--dir", folder] }));
  const me = (await client.callTool({ name: "describe", arguments: {} })).structuredContent as any;
  assert.equal(me.you.role, "banto");
  await client.close();
});

test("OAuth: 人の鍵から、MCP 専用の鍵が渡る。code は 1 度しか使えない", async () => {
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
  assert.equal((await approve("bnt_bad")).status, 200, "間違った鍵では進まない");
  const done = await approve(keys.owner);
  assert.equal(done.status, 303);
  const to = new URL(done.headers.get("Location")!);
  assert.deepEqual([to.searchParams.get("state"), to.searchParams.get("iss")], ["s1", running.url]);
  const token = (code: string, v = verifier) =>
    fetch(meta.token_endpoint, { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: client, redirect_uri: redirect, code_verifier: v }) });
  const granted = (await (await token(to.searchParams.get("code")!)).json()) as any;
  assert.match(granted.access_token, /^bnt_/);
  assert.equal((await token(to.searchParams.get("code")!)).status, 400);
  assert.equal((await post("/api/asks", {}, granted.access_token)).status, 403, "人の窓口には入れない");
  const me = await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "describe", arguments: {} } }, granted.access_token);
  assert.equal(me.body.result.structuredContent.you.role, "banto");
  assert.equal((await approve(granted.access_token)).status, 200, "MCP の鍵から、さらに鍵は作れない");
  const other = new URL((await approve(keys.owner)).headers.get("Location")!).searchParams.get("code")!;
  assert.equal((await token(other, "w".repeat(50))).status, 400, "PKCE が違えば渡さない");
});

test("通知: 署名を付けて送り、失敗したら後で送り直す", async () => {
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
  call(local.shop, owner, "apply", { patch: { hooks: { tell: { on: "run.book", url: "$TELL", body: { text: "=actor.name & ' が予約'" } } } } });
  await post("/api/book", { session, name: "通知", seats: 1 });
  await work(local, { TELL: url });
  assert.equal((call(local.shop, owner, "messages", {}) as any).messages[0].error, "HTTP 500");
  status = 200;
  local.shop.db.all("UPDATE outbox SET next_at = '2000'");
  await work(local, { TELL: url });
  assert.equal((call(local.shop, owner, "messages", {}) as any).messages[0].state, "sent");
  assert.equal(got.length, 2);
  assert.deepEqual(JSON.parse(got[1]!.body), { text: "訪問者 が予約" });
  const [, at, v1] = /^t=(\d+),v1=(\w+)$/.exec(got[1]!.signature)!;
  const { createHmac } = await import("node:crypto");
  assert.equal(createHmac("sha256", local.shop.hookSecret).update(`${at}.${got[1]!.body}`).digest("hex"), v1);
  receiver.close();
});

test("CLI: 型を補い、間違いは終了コード 1 と標準エラーに出す", () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args, "--dir", folder], { encoding: "utf8" });
  const made = JSON.parse(run("create", "sessions", "title=CLI", "startsAt=2099-02-01 10:00", "capacity=3", "open=false", "-m", "試し").stdout);
  assert.deepEqual([made.record.capacity, made.record.open], [3, false]);
  assert.equal(JSON.parse(run("find", "sessions", "--where", "title == 'CLI'").stdout).records.length, 1);
  assert.equal(JSON.parse(run("journal", "sessions", made.record.id).stdout).entries[0].reason, "試し");
  const asked = JSON.parse(run("delete", "sessions", made.record.id).stdout).asked.id;
  const refused = run("approve", asked);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /not_found/);
  assert.equal(JSON.parse(run("approve", asked, "--owner").stdout).state, "approved");
  assert.match(run("blueprint", "--guide").stdout, /# 設計図の書き方/);
});

test("2 つのプロセスが同時に予約しても、定員を超えない", async () => {
  const id = (call(local.shop, owner, "create", { collection: "sessions", data: { title: "競争", startsAt: "2099-01-01", capacity: 5 } }) as any).record.id;
  const script = `import { openLocal } from ${JSON.stringify(new URL("../src/node.ts", import.meta.url).href)};
    const { shop } = openLocal(${JSON.stringify(folder)}); let n = 0;
    for (let i = 0; i < 10; i++) try { shop.run({ id: "banto", name: "b", role: "banto", kind: "agent" }, { action: "book", input: { session: ${JSON.stringify(id)}, name: "x", seats: 1 } }, {}); n++; } catch (e) { if (e.code !== "refused") throw e; }
    console.log(n);`;
  const counts = await Promise.all([0, 1, 2].map(() => new Promise<number>((resolve) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (c) => (out += c)).on("end", () => resolve(Number(out)));
  })));
  assert.equal(counts.reduce((a, b) => a + b), 5);
});
