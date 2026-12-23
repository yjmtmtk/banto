import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { handle } from "../src/http.ts";
import { asAgent } from "../src/mcp.ts";
import { localKeys, openLocal } from "../src/node.ts";
import { call } from "../src/ops.ts";
import type { Data } from "../src/types.ts";
import { as, device, open, owner, refuses } from "./helpers.ts";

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
    manager: { can: { items: { read: true, update: true }, counts: { read: true, create: true } }, run: { count: true, waste: true }, approve: true, shortcuts: ["staff"] },
    helper: { can: { items: { read: true } }, approve: true },
  },
} as const;
const card = { title: "Stock", html: "<p>stock</p><script>banto.show((d) => 1)</script>", data: { items: { collection: "items", sort: "name", fields: ["name", "stock"] } }, does: ["count"] };

function cafeOpen() {
  const t = open(cafe as unknown as Data);
  t.workspace.base = site;
  const [ken, mori, aoi] = [t.member("ken", "staff"), t.member("mori", "manager"), t.member("aoi", "helper")];
  for (const [name, stock, kind] of [["Milk", 3, "drink"], ["Bread", 5, "food"], ["Tea", 0, "drink"]] as const) t.do(owner, "create", { collection: "items", data: { name, stock, kind, cost: 100 } });
  const agent = (a: typeof ken) => ({ ...a, kind: "agent" as const });
  return { ...t, ken, mori, aoi, agent, mine: (a = ken, more: Data = {}) => t.do(agent(a), "save_shortcut", { ...card, ...more }).shortcut.id as string };
}

test("one's own is seen by nobody else, keeps its versions and can go back", () => {
  const t = cafeOpen();
  const id = t.mine();
  assert.deepEqual(t.do(t.ken, "shortcuts").shortcuts.map((s: Data) => [s.id, s.own, s.title]), [[id, true, "Stock"]]);
  for (const who of [owner, t.mori]) {
    assert.deepEqual(t.do(who, "shortcuts").shortcuts, []);
    refuses("not_found", () => t.do(who, "shortcuts", { id }));
    refuses("not_found", () => t.do(who, "save_shortcut", { id, title: "x" }));
    refuses("not_found", () => t.do(who, "share_shortcut", { id, for: ["staff"] }));
    refuses("not_found", () => t.do(who, "remove_shortcut", { id }));
  }
  t.do(t.ken, "save_shortcut", { id, title: "Count" });
  assert.deepEqual(t.do(t.ken, "shortcuts", { id }).shortcut.does, ["count"], "what is left out stays");
  t.do(t.ken, "save_shortcut", { id, version: 1 });
  const now = t.do(t.ken, "shortcuts", { id });
  assert.deepEqual([now.shortcut.title, now.shortcut.version, now.versions.length], ["Stock", 3, 3]);
  for (let i = 0; i < 25; i++) t.do(t.ken, "save_shortcut", { id, title: `v${i}` });
  assert.equal(t.do(t.ken, "shortcuts", { id }).versions.length, 20);
  t.do(t.ken, "remove_shortcut", { id });
  assert.deepEqual(t.do(t.ken, "shortcuts").shortcuts, []);
  refuses("unauthorized", () => t.do({ ...as("public"), kind: "public" }, "shortcuts"));
});

test("what the AI of the workspace makes is the owner's", async () => {
  const dir = mkdtempSync(join(tmpdir(), "banto-cards-"));
  const local = openLocal(dir, true);
  try {
    call(local.workspace, owner, "apply", { blueprint: cafe as unknown as Data });
    const keys = localKeys(dir);
    const who = (key: string) => local.workspace.authenticate(key).actor;
    const made = call(local.workspace, who(keys.banto), "save_shortcut", card) as { shortcut: { id: string } };
    assert.deepEqual(local.workspace.shortcuts.of(who(keys.owner)).map((s) => s.id), [made.shortcut.id]);
    // It goes on with it as well, whichever of the two keys the owner's AI has.
    call(local.workspace, asAgent(who(keys.owner)), "save_shortcut", { id: made.shortcut.id, title: "New" });
    call(local.workspace, who(keys.banto), "save_shortcut", { id: made.shortcut.id, title: "Newer" });
    assert.deepEqual(local.workspace.shortcuts.of(who(keys.owner)).map((s) => s.title), ["Newer"]);
  } finally {
    local.close();
    rmSync(dir, { recursive: true });
  }
});

test("a card says beforehand what it reads and does, and that has to work for the person", () => {
  const t = cafeOpen();
  const no = (more: Data, message: RegExp, code = "invalid") => refuses(code, () => t.do(t.ken, "save_shortcut", { ...card, ...more }), message);
  no({ data: { items: { collection: "items", fields: ["cost"] } } }, /cost/);
  no({ data: { items: { collection: "items", where: "cost > 1" } } }, /cost/);
  no({ data: { items: { collection: "counts" } } }, /counts/);
  no({ data: { items: { collection: "items", where: "stock > input.least" } } }, /least/);
  no({ data: { items: { collection: "items", as: "owner" } } }, /no such key/);
  no({ data: { more: { collection: "items" } } }, /more/);
  no({ data: { items: { collection: "items", search: "q" } } }, /no input q/);
  no({ does: ["update items"] }, /not allowed/);
  no({ does: ["vanish"] }, /no action "vanish"/);
  no({ does: ["save_member"] }, /save_member/);
  no({ html: "é".repeat(60_000) }, /100 KB/, "too_large");
  no({ title: "" }, /title/);
  const notes = t.do(t.ken, "save_shortcut", { ...card, html: `<script src="https://x.example/a.js"></script><script>fetch("/x"); banto.load("nothing"); banto.do("waste")</script>` }).notes.join("\n");
  for (const word of [/other sites/, /fetch/, /"nothing"/, /"waste"/]) assert.match(notes, word);
});

test("sharing asks whoever decides about these roles, and shares what they saw", () => {
  const t = cafeOpen();
  const id = t.mine();
  const { asked } = t.do(t.agent(t.ken), "share_shortcut", { id, for: ["staff"] });
  assert.ok(asked);
  assert.deepEqual(t.do(t.mori, "asks").asks.map((a: Data) => a.youCanDecide), [true]);
  assert.equal(t.workspace.offered(t.mori, asked.id).source, id);
  // approve: true is about other things.
  refuses("not_found", () => t.workspace.offered(t.aoi, asked.id));
  assert.ok(!(t.do(t.aoi, "asks").asks as Data[]).some((a) => a.youCanDecide));
  // What Ken changes meanwhile is not what was asked.
  t.do(t.ken, "save_shortcut", { id, title: "Something else" });
  t.do(t.mori, "decide", { id: asked.id, approve: true });
  const lee = t.member("lee", "staff");
  const [shared] = t.do(lee, "shortcuts").shortcuts;
  assert.deepEqual([shared.title, shared.for], ["Stock", ["staff"]]);
  assert.equal(t.workspace.shortcuts.of(t.aoi).length, 0);
  assert.equal(t.do(t.mori, "shortcuts").shortcuts.length, 1, "who decides about it can look after it");
  // Ken has a newer one of his own beside it. Shared again, it takes the place of the other, and one is enough.
  assert.equal(t.workspace.shortcuts.of(t.ken).length, 2);
  const again = t.do(t.agent(t.ken), "share_shortcut", { id });
  t.do(t.mori, "decide", { id: again.asked.id, approve: true });
  assert.deepEqual(t.workspace.shortcuts.of(t.ken).map((s) => [s.id, s.title]), [[shared.id, "Something else"]]);
  refuses("forbidden", () => t.do(lee, "remove_shortcut", { id: shared.id }));
  t.do(t.mori, "remove_shortcut", { id: shared.id });
  assert.equal(t.workspace.shortcuts.of(lee).length, 0);
});

test("the owner entrusts it once, and only for the roles named", () => {
  const t = cafeOpen();
  const id = t.mine(t.mori);
  assert.ok(t.do(t.agent(t.mori), "share_shortcut", { id, for: ["staff"] }).shortcut, "nobody is asked");
  assert.ok(t.do(t.agent(t.mori), "share_shortcut", { id, for: ["staff", "helper"] }).asked);
  refuses("invalid", () => t.do(t.mori, "share_shortcut", { id, for: ["public"] }), /public/);
  refuses("invalid", () => t.do(t.mori, "share_shortcut", { id, for: ["nobody"] }), /nobody/);
  // Who may place them is a right, so an AI cannot give it.
  refuses("invalid", () => t.do(owner, "apply", { patch: { roles: { manager: { shortcuts: ["cook"] } } } }));
});

test("taking one from somebody is decided by who may give it to them", () => {
  const t = cafeOpen();
  const { shortcut } = t.do(owner, "share_shortcut", { id: t.do(owner, "save_shortcut", card).shortcut.id, for: ["staff", "manager"] });
  const copy = t.do(t.ken, "save_shortcut", { id: shortcut.id, title: "Mine" }).shortcut.id;
  const { asked } = t.do(t.agent(t.ken), "share_shortcut", { id: copy, for: ["staff"] });
  refuses("not_found", () => t.workspace.offered(t.mori, asked.id));
  assert.deepEqual(t.workspace.offered(owner, asked.id).losesNames, ["manager"]);
  assert.ok(t.do(t.agent(t.mori), "share_shortcut", { id: shortcut.id, for: ["staff"] }).asked, "nor at once by who places for the staff alone");
  // What was agreed to is what they saw, also in who loses it.
  t.do(owner, "share_shortcut", { id: shortcut.id, for: ["staff", "manager", "helper"] });
  refuses("conflict", () => t.do(owner, "decide", { id: asked.id, approve: true }));
});

test("one that is shared is changed as a copy, which then takes its place", () => {
  const t = cafeOpen();
  const { shortcut } = t.do(t.mori, "share_shortcut", { id: t.mine(t.mori), for: ["staff"] });
  const copy = t.do(t.ken, "save_shortcut", { id: shortcut.id, title: "Better" });
  assert.equal(copy.shortcut.changes, shortcut.id);
  assert.equal(t.do(t.ken, "save_shortcut", { id: shortcut.id, title: "Better still" }).shortcut.id, copy.shortcut.id, "one copy, not one each time");
  assert.equal(t.workspace.shortcuts.open(t.member("lee", "staff"), shortcut.id).shortcut.title, "Stock");
  const { asked } = t.do(t.agent(t.ken), "share_shortcut", { id: copy.shortcut.id });
  t.do(t.mori, "decide", { id: asked.id, approve: true });
  assert.deepEqual(t.workspace.shortcuts.of(as("staff", "lee")).map((s) => [s.id, s.title]), [[shortcut.id, "Better still"]]);
});

test("a change to the blueprint names the shortcuts it breaks", () => {
  const t = cafeOpen();
  const id = t.mine();
  t.do(t.mori, "share_shortcut", { id: t.mine(t.mori, { title: "All" }), for: ["staff"] });
  const change = { patch: { roles: { staff: { run: { count: null } } } } };
  for (const op of ["plan", "apply"]) {
    const notes = JSON.stringify(t.do(owner, op, change));
    assert.match(notes, /shared shortcut \\"All\\"/);
    assert.match(notes, /own shortcut of ken \\"Stock\\"/);
  }
  assert.ok(t.do(t.ken, "shortcuts").shortcuts.find((s: Data) => s.id === id).broken);
});

/** The dashboard as a browser uses it. */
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
  return {
    send, phone,
    board: async (body: Data = {}) => (await send("/dashboard", body)).body,
    cookie: () => cookie,
    enter: async (member: string) => {
      const key = t.workspace.newKey(member, "invitation", "join", 3).key;
      await send("/join", { key, passkey: phone.create((await send("/join", { key })).body.challenge) });
      return send("/dashboard", { passkey: phone.get((await send("/dashboard", {})).body.challenge) });
    },
  };
}

test("people enter with their device, and the card does only what it said", async () => {
  const t = cafeOpen();
  const id = t.mine(t.ken, { does: ["count", "waste", "create counts"], data: { ...card.data, by: { collection: "items", where: "stock >= input.least", search: "q", input: { least: { type: "number", default: 1, min: 0, label: "Least" }, q: { type: "text" } } } } });
  const b = browser(t);
  assert.equal((await b.board()).registered, false);
  const first = await b.enter("ken");
  assert.match(first.set!, /HttpOnly; SameSite=Strict; Secure/);
  assert.match(first.set!, /Path=\/dashboard;/);
  const [shown] = first.body.cards;
  assert.deepEqual([shown.id, shown.data.items.map((i: Data) => [i.name, i.stock, i.cost]), shown.data.by.length], [id, [["Bread", 5, undefined], ["Milk", 3, undefined], ["Tea", 0, undefined]], 2]);
  const ask = (more: Data) => b.board({ card: id, ...more });
  assert.deepEqual((await ask({ load: "by", input: { least: 4 } })).rows.map((r: Data) => r.name), ["Bread"]);
  assert.deepEqual((await ask({ load: "by", input: { q: "Milk" } })).rows.map((r: Data) => r.name), ["Milk"]);
  assert.match((await ask({ load: "by", input: { least: "many" } })).error.message, /Least/);
  assert.equal((await ask({ load: "by", input: { least: -1 } })).error.code, "invalid");
  assert.ok((await ask({ load: "by", input: { where: "true" } })).error);
  assert.equal((await ask({ load: "constructor" })).error.code, "not_found");

  const milk = shown.data.items[1].id;
  assert.equal((await ask({ do: "count", input: { id: milk, n: 9 } })).asked, undefined);
  assert.match((await ask({ do: "count", input: { id: milk, n: -1 } })).error.message, /Number.*0/);
  for (const other of ["update items", "save_member", "create items", "decide"]) assert.equal((await ask({ do: other, input: { id: milk, data: { stock: 1 } } })).error.code, "forbidden");
  // The collection comes from the card, whatever the page sends.
  await ask({ do: "create counts", input: { collection: "items", data: { item: milk, n: 1 } } });
  assert.equal(t.do(owner, "find", { collection: "counts" }).records.length, 1);
  assert.equal((await b.board({ fresh: true })).cards[0].html, undefined);
  const { asked, result } = await ask({ do: "waste", input: { id: milk } });
  assert.deepEqual([result, asked.url.startsWith("/ask/"), asked.yours], [{ asked: true }, true, false]);
  assert.equal(t.do(owner, "get", { collection: "items", id: milk }).record.stock, 9, "a card confirms no more than an AI would");
  assert.match(JSON.stringify(t.do(owner, "journal", { limit: 3 })), /Stock/, "the journal names the shortcut");
});

test("the session of the dashboard opens nothing else, and ends with the device", async () => {
  const t = cafeOpen();
  const id = t.mine();
  const b = browser(t);
  await b.enter("ken");
  const key = b.cookie().split("=")[1]!;
  for (const path of ["/api/describe", "/mcp"]) assert.equal((await b.send(path, {}, { Authorization: `Bearer ${key}` })).status, 403);
  assert.equal((await b.send("/api/find", { collection: "items" })).status, 401, "the cookie alone is no key");
  for (const Origin of ["https://evil.example", "null", ""]) assert.equal((await b.send("/dashboard", { card: id, load: "items" }, { Origin })).status, 403);
  // A key for something else is no session here.
  const other = t.workspace.newKey("ken", "AI", "mcp", 1).key;
  assert.ok((await b.send("/dashboard", {}, { Cookie: `banto=${other}` })).body.challenge);
  // A challenge of another page does not open this one.
  const wrong = (await b.send("/notify", {})).body.challenge;
  assert.ok((await b.send("/dashboard", { passkey: b.phone.get(wrong) }, { Cookie: "" })).body.error);

  t.do(owner, "save_member", { id: "ken", role: "staff", disabled: true });
  assert.ok((await b.board()).challenge, "a member who left is out at once");
  t.do(owner, "save_member", { id: "ken", role: "staff", disabled: false });
  await b.send("/dashboard", { passkey: b.phone.get((await b.board()).challenge ?? (await b.send("/dashboard", {}, { Cookie: "" })).body.challenge) });
  assert.ok((await b.board()).cards);
  const kept = b.cookie();
  assert.equal((await b.board({ off: true })).signedOut, true);
  assert.ok((await b.send("/dashboard", {}, { Cookie: kept })).body.challenge, "signed out is over for good");
  await b.send("/dashboard", { passkey: b.phone.get((await b.board()).challenge) });
  const [passkey] = t.db.all("SELECT id FROM passkeys WHERE member = 'ken'");
  t.do(owner, "revoke_key", { id: passkey!.id });
  assert.ok((await b.board()).challenge, "a lost phone is out as well");
});

test("whoever is asked can try the card, and nothing is saved", async () => {
  const t = cafeOpen();
  const { asked } = t.do(t.agent(t.ken), "share_shortcut", { id: t.mine(), for: ["staff"] });
  const b = browser(t);
  await b.enter("mori");
  const board = await b.board();
  assert.deepEqual([board.cards.length, board.waits.length, board.waits[0].url], [0, 1, `/ask/${asked.id}?next=/dashboard`]);
  const { cards: [shown] } = await b.board({ try: asked.id });
  const item = shown.data.items[0];
  assert.ok((await b.board({ try: asked.id, card: shown.id, do: "count", input: { id: item.id, n: 99 } })).result);
  assert.equal(t.do(owner, "get", { collection: "items", id: item.id }).record.stock, 5);
  assert.equal((await b.board({ try: asked.id, card: shown.id, send: true })).error.code, "refused");
  const other = browser(t);
  await other.enter("aoi");
  assert.equal((await other.board({ try: asked.id })).error.code, "not_found");
});

test("the frame of a card is closed to everything but its page", async () => {
  const b = browser(cafeOpen());
  const [frame, page] = [await b.send("/dashboard/card"), await b.send("/dashboard")];
  const policy = frame.headers.get("Content-Security-Policy")!;
  assert.match(policy, /sandbox allow-scripts allow-forms;.*default-src 'none'/);
  assert.doesNotMatch(policy, /allow-same-origin|connect-src|allow-popups|allow-top/);
  assert.match(page.headers.get("Content-Security-Policy")!, /frame-src https:\/\/w\.example\/dashboard\/card;/, "so a card cannot lead its frame elsewhere");
});
