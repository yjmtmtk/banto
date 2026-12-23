import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { localKeys, openLocal, serve } from "../src/node.ts";
import { call } from "../src/ops.ts";
import { device, owner, preset } from "./helpers.ts";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const folder = mkdtempSync(join(tmpdir(), "banto-login-"));
const away = mkdtempSync(join(tmpdir(), "banto-away-"));
let local: ReturnType<typeof openLocal>;
let web: Awaited<ReturnType<typeof serve>>;
let phone: ReturnType<typeof device>;

const send = async (path: string, body: unknown, key?: string) => {
  const res = await fetch(web.url + path, { method: "POST", headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
};
const form = async (path: string, values: Record<string, string>) => {
  const res = await fetch(web.url + path, { method: "POST", body: new URLSearchParams(values) });
  const text = await res.text();
  return { status: res.status, text, body: (text.startsWith("{") ? JSON.parse(text) : null) as any };
};
/** The command line on another computer: its own home, no shop in the folder. */
const run = (...args: string[]) =>
  new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const env = { ...process.env, BANTO_HOME: join(away, "home"), BROWSER: "none" };
    delete (env as any).BANTO_URL;
    delete (env as any).BANTO_KEY;
    const child = spawn(process.execPath, [cli, ...args], { cwd: away, env, stdio: ["ignore", "pipe", "pipe"] });
    let [out, err] = ["", ""];
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code, out, err }));
  });
const saved = () => JSON.parse(readFileSync(join(away, "home", "shops.json"), "utf8"));
/** The person opens the link on their phone. */
const approve = async (code: string, by = phone) => {
  const html = await (await fetch(`${web.url}/oauth/device?code=${code}`)).text();
  const challenge = /data-prove="([^"]+)"/.exec(html)![1]!.replace(/&#(\d+);/g, (_, c) => String.fromCharCode(Number(c)));
  return { html, done: await form(`/oauth/device?code=${code}`, { passkey: JSON.stringify(by.get(challenge)), decision: "yes" }) };
};

before(async () => {
  local = openLocal(folder, true);
  web = await serve(local, { every: 1e8 });
  call(local.shop, owner, "apply", { blueprint: preset("booking") });
  phone = device(web.url);
  const key = localKeys(folder).owner;
  await send("/join", { key, passkey: phone.create((await send("/join", { key })).body.challenge) });
});
after(async () => {
  await web.stop();
  local.close();
  for (const path of [folder, away]) rmSync(path, { recursive: true });
});

test("login: a link, a face, and the command line works as an AI", async () => {
  const none = await run("describe");
  assert.match(none.err, /There is no shop/);

  const first = await run("login", web.url);
  const code = /Code: (\S+)/.exec(first.out)![1]!;
  assert.match(first.out, new RegExp(`/oauth/device\\?code=${code}`));
  const again = await run("login", web.url);
  assert.ok(again.out.includes(code), "running it early shows the same link");
  assert.match((await run("find", "sessions", "--shop", web.url)).err, /Not logged in/);

  const { html, done } = await approve(code);
  assert.ok(html.includes(code) && html.includes("Banto CLI"));
  assert.equal(html.includes("<li>If you connect with Face ID"), false, "does not promise answers in the conversation");
  assert.equal(done.status, 200);
  assert.equal((await fetch(`${web.url}/oauth/device?code=${code}`)).status, 404, "a link works once");

  const last = await run("login", web.url);
  assert.match(last.out, /Logged in/);
  const { key } = saved()[web.url];
  for (const { out, err } of [first, again, last]) assert.equal((out + err).includes(key) || /bnt_|device_/.test(out + err), false, "no secret is printed");
  assert.equal(statSync(join(away, "home", "shops.json")).mode & 0o777, 0o600);

  assert.equal(JSON.parse((await run("describe")).out).you.role, "banto", "the only shop needs no name");
  const { record } = JSON.parse((await run("create", "sessions", "title=Clay", "startsAt=2099-01-01", "capacity=4", "price=30")).out);
  assert.equal(record.title, "Clay");

  // The owner's permission does not make it the owner.
  assert.match((await run("dump", "--owner")).err, /never as the owner/);
  assert.notEqual((await send("/api/dump", {}, key)).status, 200);
  const asked = await send("/api/issue_key", { member: "banto" }, key);
  assert.equal(asked.status, 202);
  assert.notEqual((await send("/api/decide", { id: asked.body.asked.id, approve: true }, key)).status, 200);

  // Approving what it asked does not open the conversation either: the AI can read this key.
  const slip = (await send(`/ask/${asked.body.asked.id}`, {})).body;
  assert.equal(slip.session, null);
  await send(`/ask/${asked.body.asked.id}`, { answer: "approve", passkey: phone.get(slip.challenges.approve) });
  assert.equal(local.shop.db.all("SELECT count(*) n FROM sessions")[0]!.n, 0);

  // Logging in again leaves no old key behind, and logging out ends it at the shop.
  await approve(/Code: (\S+)/.exec((await run("login", web.url)).out)![1]!);
  await run("login", web.url);
  const next = saved()[web.url].key;
  assert.notEqual(next, key);
  assert.equal((await send("/api/describe", {}, key)).status, 401);
  assert.match((await run("logout")).out, /no longer works/);
  assert.equal((await send("/api/describe", {}, next)).status, 401);
  assert.deepEqual(saved(), {});
});

test("login: what must not work", async () => {
  const start = async () => (await form("/oauth/device", { client_name: "<b>x</b>" })).body;
  const token = (device_code: string) => form("/oauth/token", { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code });
  const a = await start();
  assert.equal((await token(a.device_code)).body.error, "authorization_pending");
  assert.equal((await token(a.user_code)).body.error, "expired_token", "the code people see is not the secret");
  assert.equal((await fetch(a.verification_uri_complete)).headers.get("X-Frame-Options"), "DENY");
  const wrong = await approve(a.user_code, device(web.url));
  assert.equal(wrong.html.includes("<b>x"), false);
  assert.match(wrong.done.text, /couldn’t confirm/);
  // A face shown for one link does not open another.
  const b = await start();
  const html = await (await fetch(b.verification_uri_complete)).text();
  const forB = /data-prove="([^"]+)"/.exec(html)![1]!.replace(/&#(\d+);/g, (_, c) => String.fromCharCode(Number(c)));
  assert.match((await form(`/oauth/device?code=${a.user_code}`, { passkey: JSON.stringify(phone.get(forB)) })).text, /couldn’t confirm/);
  assert.equal((await token(a.device_code)).body.error, "authorization_pending");
  // A person's key works too, before a device is registered. The key of an AI does not.
  assert.match((await form(`/oauth/device?code=${a.user_code}`, { key: localKeys(folder).owner })).text, /Connected/);
  const { access_token } = (await token(a.device_code)).body;
  assert.equal((await token(a.device_code)).body.error, "expired_token", "a sign-in gives one key");
  assert.match((await form(`/oauth/device?code=${b.user_code}`, { key: access_token })).text, /couldn’t confirm/);
  // Only keys from a sign-in can be given back this way.
  await form("/oauth/revoke", { token: localKeys(folder).owner });
  assert.equal((await send("/api/describe", {}, localKeys(folder).owner)).status, 200);
  assert.match((await run("login", "http://shop.example.com")).err, /Use an https URL/);
});
