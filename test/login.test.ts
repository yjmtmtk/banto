import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { hasLocal, localKeys, openLocal, serve } from "../src/node.ts";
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
/** The command line on another computer: its own home, no workspace in the folder. */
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
const saved = () => JSON.parse(readFileSync(join(away, "home", "workspaces.json"), "utf8"));
/** The person opens the link on their phone. */
const approve = async (code: string, by = phone) => {
  const html = await (await fetch(`${web.url}/oauth/device?code=${code}`)).text();
  const challenge = /data-prove="([^"]+)"/.exec(html)![1]!.replace(/&#(\d+);/g, (_, c) => String.fromCharCode(Number(c)));
  return { html, done: await form(`/oauth/device?code=${code}`, { passkey: JSON.stringify(by.get(challenge)), decision: "yes" }) };
};

before(async () => {
  local = openLocal(folder, true);
  web = await serve(local, { every: 1e8 });
  call(local.workspace, owner, "apply", { blueprint: preset("booking") });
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
  assert.match(none.err, /There is no workspace/);

  const first = await run("login", web.url);
  const code = /Code: (\S+)/.exec(first.out)![1]!;
  assert.match(first.out, new RegExp(`/oauth/device\\?code=${code}`));
  const again = await run("login", web.url);
  assert.ok(again.out.includes(code) && again.out.includes("--wait"), "running it early shows the same link");
  const waiting = run("login", web.url, "--wait");
  assert.match((await run("find", "sessions", "--workspace", web.url)).err, /Not logged in/);

  const { html, done } = await approve(code);
  assert.ok(html.includes(code) && html.includes("Banto CLI"));
  assert.equal(html.includes("<li>If you connect with Face ID"), false, "does not promise answers in the conversation");
  assert.equal(done.status, 200);
  assert.equal((await fetch(`${web.url}/oauth/device?code=${code}`)).status, 404, "a link works once");

  const last = await waiting;
  assert.match(last.out, /Logged in/);
  const { key } = saved()[web.url];
  for (const { out, err } of [first, again, last]) assert.equal((out + err).includes(key) || /bnt_|device_/.test(out + err), false, "no secret is printed");
  assert.equal(statSync(join(away, "home", "workspaces.json")).mode & 0o777, 0o600);

  assert.equal(last.code, 0);
  assert.equal(JSON.parse((await run("describe")).out).you.role, "banto", "the only workspace needs no name");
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
  assert.equal(local.workspace.db.all("SELECT count(*) n FROM sessions")[0]!.n, 0);

  // The command line waits for a decision too.
  const held = await run("save_member", "id=aya", "name=Aya", "role=staff");
  assert.equal(held.code, 2, "whoever chains commands stops here");
  const id = JSON.parse(held.out).asked.id;
  assert.ok(held.err.includes(`wait ${id} --workspace ${web.url}`));
  const outcome = run("wait", id);
  const second = (await send(`/ask/${id}`, {})).body;
  await send(`/ask/${id}`, { answer: "approve", passkey: phone.get(second.challenges.approve) });
  const { code: ended, out } = await outcome;
  assert.deepEqual([ended, JSON.parse(out).state], [0, "approved"]);

  // An import begins with the yes, and what is chained behind it counts on all rows.
  call(local.workspace, owner, "apply", { patch: { collections: { sessions: { ask: { create: true } } } } });
  writeFileSync(join(away, "many.csv"), `title,startsAt,capacity,price\n${Array.from({ length: 6000 }, (_, i) => `S${i},2099-01-01,4,30`).join("\n")}\n`);
  const { file } = JSON.parse((await run("upload", join(away, "many.csv"))).out);
  const large = JSON.parse((await run("import_csv", file.id ?? file, "sessions")).out);
  const both = run("wait", large.asked.id);
  const third = (await send(`/ask/${large.asked.id}`, {})).body;
  await send(`/ask/${large.asked.id}`, { answer: "approve", passkey: phone.get(third.challenges.approve) });
  const whole = JSON.parse((await both).out);
  assert.deepEqual([whole.state, whole.result.state, whole.result.created], ["approved", "done", 6000]);

  // Logging in again leaves no old key behind, and logging out ends it at the workspace.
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
  // Declining tells the AI at once.
  const c = await start();
  assert.match((await fetch(`${web.url}/oauth/device?code=${c.user_code}`, { method: "POST", body: new URLSearchParams([["decision", "yes"], ["decision", "no"]]) }).then((x) => x.text())), /Declined/);
  assert.equal((await token(c.device_code)).body.error, "access_denied");
  // A person's key works too, before a device is registered. The key of an AI does not.
  assert.match((await form(`/oauth/device?code=${a.user_code}`, { key: localKeys(folder).owner })).text, /Connected/);
  const { access_token } = (await token(a.device_code)).body;
  assert.equal((await token(a.device_code)).body.error, "expired_token", "a sign-in gives one key");
  assert.match((await form(`/oauth/device?code=${b.user_code}`, { key: access_token })).text, /couldn’t confirm/);
  // Only keys from a sign-in can be given back this way.
  await form("/oauth/revoke", { token: localKeys(folder).owner });
  assert.equal((await send("/api/describe", {}, localKeys(folder).owner)).status, 200);
  assert.match((await run("login", "http://workspace.example.com")).err, /Use an https URL/);
});

test("devices: a second one from the first, names to tell them apart, and a way back when all are lost", async () => {
  const dir = mkdtempSync(join(tmpdir(), "banto-devices-"));
  const mine = openLocal(dir, true);
  const site = await serve(mine, { every: 1e8 });
  const secret = "recover-me-0123456789";
  const go = async (body: unknown, agent = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0)") => {
    const res = await fetch(`${site.url}/join`, { method: "POST", headers: { "Content-Type": "application/json", "User-Agent": agent }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };
  const add = async (key: string, by = device(site.url), agent?: string, apart = false) => go({ key, passkey: { ...by.create((await go({ key })).body.challenge), apart } }, agent);
  try {
    const first = device(site.url);
    const { another } = (await add(localKeys(dir).invite, first)).body;
    assert.equal((await go({ another: true, passkey: device(site.url).get(another) })).status, 401, "only a registered device");
    const { url } = (await go({ another: true, passkey: first.get(another) })).body;
    assert.equal((await go({ another: true, passkey: first.get(another) })).status, 401, "once");
    const second = await add(url.split("#")[1], undefined, "Mozilla/5.0 (Macintosh)", true);
    assert.equal(second.body.another, undefined, "suggested only for the second");
    const labels = () => mine.workspace.db.all("SELECT label FROM passkeys ORDER BY rowid").map((r) => r.label);
    assert.deepEqual(labels(), ["iPhone", "phone or security key, added on Mac"]);

    // Everything is lost. Without the setting, a guess does nothing.
    assert.equal((await go({ key: secret })).status, 401);
    process.env.BANTO_RECOVER = secret;
    assert.equal((await go({ key: `${secret}x` })).status, 401);
    assert.equal((await add(secret, undefined, "Mozilla/5.0 (Windows NT 10.0)")).status, 200);
    assert.deepEqual(labels()[2], "Windows");
    assert.match((await go({ key: secret })).body.error.message, /already used/);
    assert.equal((await fetch(`${site.url}/api/describe`, { method: "POST", headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" }, body: "{}" })).status, 401, "it opens nothing else");
  } finally {
    delete process.env.BANTO_RECOVER;
    await site.stop();
    mine.close();
    rmSync(dir, { recursive: true });
  }
});

test("folders and logins from before the name workspace go on working", async () => {
  const dir = mkdtempSync(join(tmpdir(), "banto-before-"));
  const [path, other] = [join(dir, "place"), join(dir, "other")];
  mkdirSync(other);
  openLocal(path, true).close();
  renameSync(join(path, ".banto", "workspace.db"), join(path, ".banto", "shop.db"));
  assert.ok(hasLocal(path));
  const again = openLocal(path, true);
  assert.equal(again.created, false);
  again.close();
  assert.equal(existsSync(join(path, ".banto", "workspace.db")), false);

  const key = localKeys(folder).banto;
  mkdirSync(join(away, "home"), { recursive: true });
  rmSync(join(away, "home", "workspaces.json"), { force: true });
  writeFileSync(join(away, "home", "shops.json"), JSON.stringify({ [web.url]: { key, until: "2099-01-01T00:00:00.000Z" } }));
  assert.equal(JSON.parse((await run("describe")).out).you.role, "banto");
  rmSync(dir, { recursive: true });
});
