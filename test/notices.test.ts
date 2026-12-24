import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import { test } from "node:test";
import { handle } from "../src/http.ts";
import { work } from "../src/work.ts";
import { encrypt, servesPush } from "../src/push.ts";
import type { Data } from "../src/types.ts";
import { banto, device, inUse, open, owner, refuses } from "./helpers.ts";

const b64 = (data: Uint8Array) => Buffer.from(data).toString("base64url");
const site = "https://w.example";

/** Stands in for the browser of a phone, with the keys that open what is sent to it. */
function phone(host = "web.push.apple.com") {
  const own = createECDH("prime256v1");
  own.generateKeys();
  const auth = randomBytes(16);
  const endpoint = `https://${host}/${b64(randomBytes(8))}`;
  return {
    subscription: { endpoint, keys: { p256dh: own.getPublicKey("base64url"), auth: b64(auth) } },
    read(body: Uint8Array) {
      const data = Buffer.from(body);
      const [salt, theirs] = [data.subarray(0, 16), data.subarray(21, 86)];
      const base = Buffer.from(hkdfSync("sha256", own.computeSecret(theirs), auth, Buffer.concat([Buffer.from("WebPush: info\0"), own.getPublicKey(), theirs]), 32));
      const open = createDecipheriv("aes-128-gcm", Buffer.from(hkdfSync("sha256", base, salt, "Content-Encoding: aes128gcm\0", 16)), Buffer.from(hkdfSync("sha256", base, salt, "Content-Encoding: nonce\0", 12)));
      open.setAuthTag(data.subarray(-16));
      const plain = Buffer.concat([open.update(data.subarray(86, -16)), open.final()]);
      assert.equal(plain.at(-1), 2);
      return JSON.parse(plain.subarray(0, -1).toString()).notification as { title: string; body: string; navigate: string; tag: string };
    },
  };
}

/** A workspace, and what the push services got. status is what they answer. */
function started(blueprint: Data, start?: string) {
  const t = open(blueprint, start);
  t.workspace.base = site;
  const sent: { url: string; headers: Record<string, string>; body: Uint8Array }[] = [];
  const service = { status: 201 };
  const backend = { workspace: t.workspace, blobs: null } as never;
  const ask = async (body: Data) => (await (await handle(new Request(`${site}/notify`, { method: "POST", headers: { "Content-Type": "application/json", "User-Agent": "iPhone", "Accept-Language": "ja" }, body: JSON.stringify(body) }), backend)).json()) as any;
  const register = async (member = "owner") => {
    const key = device(site);
    const secret = t.workspace.people.newKey(member, "invitation", "join", 3).key;
    const join = async (body: Data) => (await (await handle(new Request(`${site}/join`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), backend)).json()) as any;
    await join({ key: secret, passkey: key.create((await join({ key: secret })).challenge) });
    return key;
  };
  return {
    ...t, sent, service, ask, register,
    round: async () => {
      sent.length = 0;
      do await work(backend, {}, (async (url: string, init: RequestInit) => {
        sent.push({ url, headers: init.headers as Record<string, string>, body: init.body as Uint8Array });
        return new Response(null, { status: service.status });
      }) as unknown as typeof fetch); while (t.workspace.busy);
    },
    on: async (key: ReturnType<typeof device>, to = phone()) => {
      const answer = await ask({ subscription: to.subscription, passkey: key.get((await ask({})).challenge) });
      assert.equal(answer.on, true, JSON.stringify(answer));
      return { ...to, secret: answer.device as string };
    },
  };
}

const shop = {
  name: "Works", timezone: "Asia/Tokyo",
  collections: {
    ovens: { fields: { name: { type: "text" }, temp: { type: "number" } } },
    bills: { fields: { tenant: { type: "text" }, due: { type: "date" }, paid: { type: "boolean", default: false } } },
    visits: { fields: { patient: { type: "text" }, at: { type: "datetime" }, staff: { type: "member" } } },
  },
  actions: {
    hot: { on: "ovens", steps: [{ tell: "owner", title: "=target.name & ' is at ' & target.temp" }] },
    late: { on: "bills", steps: [{ tell: "owner", title: "='Rent late: ' & target.tenant", text: "='Due ' & target.due", once: "=target.id" }] },
    tomorrow: { steps: [{ tell: "owner", title: "Tomorrow", list: { from: "visits", where: "date(at) == today('+1d')", sort: "at", line: "=time(at) & ' ' & patient" } }] },
    secret: { on: "visits", steps: [{ tell: "owner", title: "=target.patient", text: "called", hidden: true }] },
  },
  when: { hot: { on: ["ovens.create", "ovens.update"], if: "temp > 200 and (before.temp == null or before.temp <= 200)", run: "hot" } },
  jobs: { late: { at: "09:00", run: "late", where: "not paid and days(due, today()) >= 5" }, tomorrow: { at: "17:00", run: "tomorrow" } },
};

test("the encryption gives what the standard (RFC 8291) shows", async () => {
  const pub = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
  const raw = Buffer.from(pub, "base64url");
  const curve = { name: "ECDH", namedCurve: "P-256" };
  const jwk = { kty: "EC", crv: "P-256", x: b64(raw.subarray(1, 33)), y: b64(raw.subarray(33)) };
  const pair = {
    publicKey: await crypto.subtle.importKey("jwk", jwk, curve, true, []),
    privateKey: await crypto.subtle.importKey("jwk", { ...jwk, d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw" }, curve, true, ["deriveBits"]),
  };
  const body = await encrypt({ p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
    "When I grow up, I want to be a watermelon", new Uint8Array(Buffer.from("DGv6ra1nlYgDCS1FRnbzlw", "base64url")), pair);
  assert.equal(b64(body), "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
});

test("a phone is turned on with its passkey, hears once per oven and bill, and gets lists", async () => {
  const t = started(shop, "2027-01-14T00:00:00Z");
  const key = await t.register();
  assert.match(t.do(banto, "plan", { patch: {} }).notes.join(), /owner reach no phone.*https:\/\/w\.example\/notify/);
  assert.ok((await t.ask({ subscription: phone().subscription, passkey: { id: "x" } })).error);
  assert.ok((await t.ask({ subscription: phone("evil.example").subscription, passkey: key.get((await t.ask({})).challenge) })).error, "only to the services of browsers");
  const { subscription, read, secret } = await t.on(key);
  await t.round();
  assert.equal(read(t.sent[0]!.body).title, "これから、ここに知らせが届きます");
  const { headers } = t.sent[0]!;
  const [, token, shown] = /^vapid t=(\S+), k=(\S+)$/.exec(headers.Authorization!)!;
  const [head, claim, signature] = token!.split(".");
  const spki = Buffer.concat([Buffer.from("3059301306072a8648ce3d020106082a8648ce3d030107034200", "hex"), Buffer.from(shown!, "base64url")]);
  assert.ok(verify("sha256", Buffer.from(`${head}.${claim}`), { key: createPublicKey({ key: spki, format: "der", type: "spki" }), dsaEncoding: "ieee-p1363" }, Buffer.from(signature!, "base64url")));
  assert.deepEqual([JSON.parse(Buffer.from(claim!, "base64url").toString()).aud, JSON.parse(Buffer.from(claim!, "base64url").toString()).sub], ["https://web.push.apple.com", site]);
  assert.equal(JSON.stringify(t.do(banto, "plan", { patch: {} }).notes ?? []).includes("no phone"), false);

  // The oven: once when it goes over, not while it stays, again after it cooled.
  const oven = t.do(owner, "create", { collection: "ovens", data: { name: "A", temp: 180 } }).record.id;
  const heat = async (temp: number) => {
    t.do(owner, "update", { collection: "ovens", id: oven, data: { temp } });
    await t.round();
    return t.sent.map((s) => read(s.body).title);
  };
  assert.deepEqual(await heat(210), ["A is at 210"]);
  assert.equal(t.sent[0]!.url, subscription.endpoint);
  assert.deepEqual([await heat(220), await heat(190), await heat(205)], [[], [], ["A is at 205"]]);
  const before = t.do(banto, "messages").notices.length;
  assert.deepEqual(t.do(owner, "hot", { id: oven, preview: true }).notices, [{ member: "owner", title: "A is at 205", state: "waiting" }]);
  assert.equal(t.do(banto, "create", { collection: "ovens", data: { name: "B", temp: 300 }, preview: true }).notices[0].title, "B is at 300");
  assert.equal(t.do(banto, "messages").notices.length, before, "a try tells nobody");
  // Taking back a change does not take back what people have read.
  const { change: tx } = t.do(owner, "update", { collection: "ovens", id: oven, data: { temp: 190 } });
  assert.equal(t.do(banto, "undo", { change: tx, preview: true }).alreadyTold, undefined);
  t.do(banto, "undo", { change: tx });
  t.do(owner, "update", { collection: "ovens", id: oven, data: { temp: 190 } });
  const hot = t.do(owner, "update", { collection: "ovens", id: oven, data: { temp: 230 } }).change;
  await t.round();
  for (const preview of [true, false]) assert.deepEqual(t.do(banto, "undo", { change: hot, preview }).alreadyTold.map((n: Data) => ({ ...n })), [{ member: "owner", title: "A is at 230", state: "sent" }]);

  // Rent: one for each tenant, never again the next day.
  t.do(owner, "create", { collection: "bills", records: [{ tenant: "Sato", due: "2027-01-10" }, { tenant: "Abe", due: "2027-01-12" }, { tenant: "Ito", due: "2027-01-01", paid: true }] });
  const visits = t.do(owner, "create", { collection: "visits", records: [{ patient: "Mori", at: "2027-01-16T06:30:00Z" }, { patient: "Kato", at: "2027-01-16T00:00:00Z" }, { patient: "Later", at: "2027-01-17T00:00:00Z" }] }).ids;
  const days: string[][] = [];
  for (let day = 15; day < 19; day++) {
    t.clock.now = new Date(`2027-01-${day}T00:00:05Z`);
    await t.round();
    days.push(t.sent.map((s) => read(s.body).title));
  }
  assert.deepEqual(days.flat().filter((d) => /Rent/.test(d)), ["Rent late: Sato", "Rent late: Abe"]);

  t.clock.now = new Date("2027-01-15T08:00:05Z");
  t.do(banto, "tomorrow");
  await t.round();
  assert.equal(read(t.sent.at(-1)!.body).body, "09:00 Kato\n15:30 Mori");

  // The page shows it to this phone only, and what is hidden after a check.
  const { tag, navigate } = read(t.sent.at(-1)!.body);
  assert.equal(navigate, `${site}/notify?id=${tag}`);
  assert.equal((await t.ask({ id: tag, device: secret })).notice.text, "09:00 Kato\n15:30 Mori");
  assert.equal((await t.ask({ id: tag })).notice, undefined);
  t.do(owner, "secret", { id: visits[0] });
  await t.round();
  const hidden = read(t.sent[0]!.body);
  assert.deepEqual([hidden.title, hidden.body], ["Works から知らせがあります", ""]);
  const locked = await t.ask({ id: hidden.tag, device: secret });
  assert.equal(locked.notice, undefined);
  assert.equal((await t.ask({ id: hidden.tag, passkey: key.get(locked.challenge) })).notice.title, "Mori");

  // What is purged is gone from the notices too.
  t.do(owner, "delete", { collection: "visits", id: visits[0] });
  t.workspace.db.all("DELETE FROM passkeys");
  t.do(owner, "purge", { collection: "visits", id: visits[0] });
  assert.equal(JSON.stringify(t.do(banto, "messages")).includes("Mori"), false);
});

test("a phone that cannot be reached: tried again, then said", async () => {
  const t = started(shop);
  const oven = t.do(owner, "create", { collection: "ovens", data: { name: "A", temp: 100 } }).record.id;
  const ring = () => t.do(owner, "hot", { id: oven });
  const notes = () => JSON.stringify(t.do(banto, "describe").catchUp ?? t.do(banto, "catch_up"));
  const state = () => t.do(banto, "messages").notices[0].state;
  ring();
  assert.equal(state(), "nobody");
  assert.match(notes(), /reach no phone/);
  const key = await t.register();
  const first = await t.on(key);
  t.do(banto, "retry", { id: t.do(banto, "messages").notices.at(-1).id });
  await t.round();
  assert.deepEqual(t.sent.map((s) => first.read(s.body).title).sort(), ["A is at 100", "これから、ここに知らせが届きます"]);

  t.service.status = 503;
  ring();
  await t.round();
  assert.equal(state(), "waiting");
  t.service.status = 201;
  t.advance(60_000);
  await t.round();
  assert.equal(state(), "sent");

  t.service.status = 410;
  ring();
  await t.round();
  assert.equal(state(), "failed");
  assert.match(notes(), /iPhone of owner takes no notices/);
  assert.equal(t.do(banto, "messages").phones.on.length, 0);
  assert.equal((await t.ask({ device: first.secret })).on, false);

  // Losing the passkey stops the notices that were turned on with it.
  t.service.status = 201;
  await t.on(key);
  const device = t.do(owner, "members").members.find((m: Data) => m.id === "owner").keys.find((k: Data) => k.scope === "device");
  t.do(owner, "revoke_key", { id: device.id });
  assert.equal(t.do(banto, "messages").phones.on.length, 0);
});

test("a loop does not ring all night, and a refused change tells nobody", async () => {
  const t = started({ ...shop, collections: { ...shop.collections, ovens: { ...shop.collections.ovens, rules: [{ check: "temp < 500", message: "broken" }] } } });
  const device = await t.on(await t.register());
  await t.round();
  refuses("refused", () => t.do(owner, "create", { collection: "ovens", data: { name: "X", temp: 900 } }));
  await t.round();
  assert.equal(t.sent.length, 0);
  t.do(owner, "create", { collection: "ovens", records: Array.from({ length: 60 }, (_, i) => ({ name: `o${i}`, temp: 300 })) });
  let count = 0;
  for (let i = 0; i < 6; i++) { await t.round(); count += t.sent.length; }
  assert.equal(count, 29, "30 in an hour, the first one included");
  // The rest come as one, a minute later, and again only after an hour.
  t.advance(61_000);
  await t.round();
  assert.equal(t.sent.length, 1);
  const { title, body } = device.read(t.sent[0]!.body);
  assert.equal(title, "ほかに 31 件の知らせ");
  assert.match(body, /^o29 is at 300\n/);
  const last = t.do(owner, "create", { collection: "ovens", data: { name: "late", temp: 300 } }).record.id;
  t.advance(10 * 60_000);
  await t.round();
  assert.equal(t.sent.length, 0);
  t.advance(55 * 60_000);
  await t.round();
  assert.deepEqual(t.sent.map((s) => [device.read(s.body).title, device.read(s.body).body]), [["ほかに 1 件の知らせ", "late is at 300"]]);
  t.do(owner, "delete", { collection: "ovens", id: last });
  t.workspace.db.all("DELETE FROM passkeys");
  t.do(owner, "purge", { collection: "ovens", id: last });
  assert.equal(JSON.stringify(t.workspace.db.all("SELECT * FROM notices")).includes("late is"), false);
  assert.equal(t.do(banto, "messages").notices.filter((n: Data) => n.state === "summed").length >= 30, true);
});

test("notices for others ask a person, and mistakes are found early", () => {
  const t = open(shop);
  inUse(t.workspace);
  const tell = (step: Data) => ({ patch: { actions: { late: { on: "bills", steps: [{ title: "x", ...step }] } } } });
  assert.equal(t.do(banto, "plan", tell({ tell: "owner" })).needsApproval, false);
  assert.equal(t.do(banto, "plan", tell({ tell: "clerk" })).needsApproval, true);
  assert.match(t.do(banto, "plan", tell({ tell: "clerk" })).notes.join(), /no person has this id or role/);
  for (const step of [{ tell: "owner", title: "=nothing" }, { tell: "owner", set: { paid: true } }, { tell: "owner", list: { from: "visits", where: "x == 1", line: "a" } }, { tell: "owner", list: { from: "none", where: "true", line: "a" } }, { once: "a" }, { tell: "owner", text: 5 }])
    refuses("invalid", () => t.do(banto, "plan", tell(step)));
  assert.equal(servesPush("https://fcm.googleapis.com/fcm/send/x", "w.example"), true);
  for (const bad of ["http://fcm.googleapis.com/x", "https://googleapis.com.evil.example/x", "https://evilpush.apple.com/x", "https://storage.googleapis.com/bucket/x", "https://fcm.googleapis.com:8443/x", "http://127.0.0.1/x", 5]) assert.equal(servesPush(bad, "w.example"), false, String(bad));
  assert.equal(servesPush("http://127.0.0.1:9/x", "localhost"), true);
});

test("a request from outside the conversation rings those who may approve it, and several come as one", async () => {
  const t = started({
    name: "Works", collections: { bills: { fields: { tenant: { type: "text" }, sent: { type: "boolean" } } } },
    actions: { send: { label: "督促", on: "bills", ask: true, steps: [{ set: { sent: true } }] } },
    jobs: { send: { every: "1h", run: "send", where: "sent == null" } },
    roles: { clerk: { can: { bills: true }, run: { send: true } }, chief: { can: { bills: "read" }, approve: ["send", "bills"] } },
  });
  const [ann, bob] = [t.member("ann", "clerk"), t.member("bob", "chief")];
  // Time goes on while a request is being written, as it does outside of tests.
  const inner = t.workspace as unknown as { clock: () => Date };
  const real = inner.clock;
  inner.clock = () => { const now = real(); t.advance(1); return now; };
  const [mine, bobs, anns] = [await t.on(await t.register()), await t.on(await t.register("bob")), await t.on(await t.register("ann"))];
  await t.round();
  const add = (tenant: string) => t.do(owner, "create", { collection: "bills", data: { tenant, sent: tenant === "job" ? null : false } }).record.id;
  const heard = async (ms: number) => {
    t.advance(ms);
    await t.round();
    return t.sent.map((s) => [mine, bobs, anns].flatMap((p, i) => { try { const n = p.read(s.body); return [[i, n.title, n.body, n.navigate]]; } catch { return []; } })[0]!).sort();
  };
  t.do(banto, "send", { id: add("a") });
  assert.deepEqual(await heard(11_000), [], "their own conversation");
  const asked = t.do(ann, "send", { id: add("b") });
  assert.deepEqual(await heard(1_000), []);
  const link = `${site}/ask/${asked.change}`;
  assert.deepEqual(await heard(10_000), [[0, "確認のお願い: 督促", "ann", link], [1, "確認のお願い: 督促", "ann", link]]);

  // Answered before it goes out: nothing to say, and the phones stay on.
  const early = t.do(ann, "send", { id: add("c") }).change;
  assert.deepEqual(await heard(60_000), [], "not again so soon");
  t.do(bob, "decide", { change: early, approve: true });
  assert.deepEqual(await heard(600_000), []);
  assert.equal(t.do(banto, "messages").phones.on.length, 3);

  add("job");
  t.do(ann, "send", { id: add("d") });
  assert.equal(t.do(owner, "changes", { state: "waiting" }).changes.length >= 2, true);
  t.advance(3_600_000);
  t.workspace.tick();
  const rung = await heard(700_000);
  assert.deepEqual(rung.map((r) => r[0]), [0, 1]);
  assert.match(String(rung[0]![1]), /確認を待つ依頼が 2 件/);
  const id = new URL(String(rung[0]![3])).searchParams.get("id");
  assert.equal((await t.ask({ id, device: mine.secret })).notice.asks.length, 2);
});

test("a purge before a notice goes out does not turn the phone off", async () => {
  const t = started(shop);
  await t.on(await t.register());
  await t.round();
  const oven = t.do(owner, "create", { collection: "ovens", data: { name: "A", temp: 100 } }).record.id;
  t.do(owner, "hot", { id: oven });
  t.do(owner, "delete", { collection: "ovens", id: oven });
  t.workspace.db.all("UPDATE notices SET title = NULL, text = NULL WHERE instr(records, ?) > 0", oven);
  await t.round();
  assert.equal(t.sent.length, 0);
  assert.equal(t.do(banto, "messages").phones.on.length, 1);
});

test("while more messages are due than one round sends, the next round comes at once", async () => {
  const t = open({ name: "x", collections: { a: { fields: { n: { type: "number" } } } }, hooks: { h: { on: "a.create", url: "https://example.com/h" } } });
  t.do(owner, "create", { collection: "a", records: Array.from({ length: 45 }, (_, n) => ({ n })) });
  let sent = 0;
  const round = () => work({ workspace: t.workspace, blobs: null } as never, {}, (async () => (sent++, new Response(null))) as never);
  let rounds = 0;
  do { await round(); rounds++; } while (t.workspace.busy && rounds < 9);
  assert.deepEqual([sent, rounds], [45, 3]);
});

test("messages names the record a hook was about", async () => {
  const t = open({ name: "x", collections: { other: { fields: { n: { type: "number" } } }, orders: { fields: { no: { type: "text" } } } }, hooks: { h: { on: "orders.create", url: "https://example.com/h" } } });
  const { id } = t.do(owner, "create", { collection: "orders", data: { no: "A-12" } }).record;
  await work({ workspace: t.workspace, blobs: null } as never, {}, (async () => new Response(null, { status: 503 })) as never);
  const { collection, record, title, error, state } = t.do(owner, "messages").messages[0];
  assert.deepEqual({ collection, record, title, error, state }, { collection: "orders", record: id, title: "A-12", error: "HTTP 503", state: "waiting" });
});
