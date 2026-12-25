import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { handle } from "../src/http.ts";
import { asAgent } from "../src/mcp.ts";
import { localKeys, openLocal } from "../src/node.ts";
import { type ErrorCode, STATUS } from "../src/errors.ts";
import { heard, voice } from "../src/messages.ts";
import { call } from "../src/ops.ts";
import { createSystem } from "../src/schema.ts";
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
    helper: { can: { items: { read: true } }, run: { count: true }, approve: true },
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
    const who = (key: string) => local.workspace.people.authenticate(key).actor;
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
  const asked = t.do(t.agent(t.ken), "share_shortcut", { id, for: ["staff"] });
  assert.ok(asked);
  assert.deepEqual(t.do(t.mori, "changes", { state: "waiting" }).changes.map((a: Data) => a.youCanDecide), [true]);
  assert.equal(t.workspace.requests.offered(t.mori, asked.change).source, id);
  // approve: true is about other things.
  refuses("not_found", () => t.workspace.requests.offered(t.aoi, asked.change));
  assert.ok(!(t.do(t.aoi, "changes", { state: "waiting" }).changes as Data[]).some((a) => a.youCanDecide));
  // What Ken changes meanwhile is not what was asked.
  t.do(t.ken, "save_shortcut", { id, title: "Something else" });
  t.do(t.mori, "decide", { change: asked.change, approve: true });
  const lee = t.member("lee", "staff");
  const [shared] = t.do(lee, "shortcuts").shortcuts;
  assert.deepEqual([shared.title, shared.for], ["Stock", ["staff"]]);
  assert.equal(t.workspace.shortcuts.of(t.aoi).length, 0);
  assert.equal(t.do(t.mori, "shortcuts").shortcuts.length, 1, "who decides about it can look after it");
  // Ken has a newer one of his own beside it. Shared again, it takes the place of the other, and one is enough.
  assert.equal(t.workspace.shortcuts.of(t.ken).length, 2);
  const again = t.do(t.agent(t.ken), "share_shortcut", { id });
  t.do(t.mori, "decide", { change: again.change, approve: true });
  assert.deepEqual(t.workspace.shortcuts.of(t.ken).map((s) => [s.id, s.title]), [[shared.id, "Something else"]]);
  refuses("forbidden", () => t.do(lee, "remove_shortcut", { id: shared.id }));
  t.do(t.mori, "remove_shortcut", { id: shared.id });
  assert.equal(t.workspace.shortcuts.of(lee).length, 0);
});

test("the owner entrusts it once, and only for the roles named", () => {
  const t = cafeOpen();
  const id = t.mine(t.mori);
  assert.ok(t.do(t.agent(t.mori), "share_shortcut", { id, for: ["staff"] }).shortcut, "nobody is asked");
  assert.ok(t.do(t.agent(t.mori), "share_shortcut", { id, for: ["staff", "helper"] }).state === "waiting");
  refuses("invalid", () => t.do(t.mori, "share_shortcut", { id, for: ["public"] }), /public/);
  refuses("invalid", () => t.do(t.mori, "share_shortcut", { id, for: ["nobody"] }), /nobody/);
  // Who may place them is a right, so an AI cannot give it.
  refuses("invalid", () => t.do(owner, "apply", { patch: { roles: { manager: { shortcuts: ["cook"] } } } }));
});

test("taking one from somebody is decided by who may give it to them", () => {
  const t = cafeOpen();
  const { shortcut } = t.do(owner, "share_shortcut", { id: t.do(owner, "save_shortcut", card).shortcut.id, for: ["staff", "manager"] });
  const copy = t.do(t.ken, "save_shortcut", { id: shortcut.id, title: "Mine" }).shortcut.id;
  const asked = t.do(t.agent(t.ken), "share_shortcut", { id: copy, for: ["staff"] });
  refuses("not_found", () => t.workspace.requests.offered(t.mori, asked.change));
  assert.deepEqual(t.workspace.requests.offered(owner, asked.change).losesNames, ["manager"]);
  assert.ok(t.do(t.agent(t.mori), "share_shortcut", { id: shortcut.id, for: ["staff"] }).state === "waiting", "nor at once by who places for the staff alone");
  // What was agreed to is what they saw, also in who loses it.
  t.do(owner, "share_shortcut", { id: shortcut.id, for: ["staff", "manager", "helper"] });
  refuses("conflict", () => t.do(owner, "decide", { change: asked.change, approve: true }));
});

test("one that is shared is changed as a copy, which then takes its place", () => {
  const t = cafeOpen();
  const { shortcut } = t.do(t.mori, "share_shortcut", { id: t.mine(t.mori), for: ["staff"] });
  const copy = t.do(t.ken, "save_shortcut", { id: shortcut.id, title: "Better" });
  assert.equal(copy.shortcut.changes, shortcut.id);
  assert.equal(t.do(t.ken, "save_shortcut", { id: shortcut.id, title: "Better still" }).shortcut.id, copy.shortcut.id, "one copy, not one each time");
  assert.equal(t.workspace.shortcuts.open(t.member("lee", "staff"), shortcut.id).shortcut.title, "Stock");
  const asked = t.do(t.agent(t.ken), "share_shortcut", { id: copy.shortcut.id });
  t.do(t.mori, "decide", { change: asked.change, approve: true });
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
      const key = t.workspace.people.newKey(member, "invitation", "join", 3).key;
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
  assert.match(first.set!, /Path=\/;/);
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
  assert.equal((await ask({ do: "count", input: { id: milk, n: 9 } })).state, undefined);
  assert.match((await ask({ do: "count", input: { id: milk, n: -1 } })).error.message, /Number.*0/);
  for (const other of ["update items", "save_member", "create items", "decide"]) assert.equal((await ask({ do: other, input: { id: milk, data: { stock: 1 } } })).error.code, "forbidden");
  // The collection comes from the card, whatever the page sends.
  await ask({ do: "create counts", input: { collection: "items", data: { item: milk, n: 1 } } });
  assert.equal(t.do(owner, "find", { collection: "counts" }).records.length, 1);
  assert.equal((await b.board({ fresh: true })).cards[0].html, undefined);
  const { asked, result } = await ask({ do: "waste", input: { id: milk } });
  assert.deepEqual([result, asked.url.startsWith("/ask/"), asked.yours], [{ change: result.change, state: "waiting" }, true, false]);
  assert.equal(t.do(owner, "get", { collection: "items", id: milk }).record.stock, 9, "a card confirms no more than an AI would");
  assert.match(JSON.stringify(t.do(owner, "changes", { state: "done", limit: 3 })), /Stock/, "the journal names the shortcut");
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
  const other = t.workspace.people.newKey("ken", "AI", "mcp", 1).key;
  assert.ok((await b.send("/dashboard", {}, { Cookie: `banto-in=${other}` })).body.challenge);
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
  const asked = t.do(t.agent(t.ken), "share_shortcut", { id: t.mine(), for: ["staff"] });
  const b = browser(t);
  await b.enter("mori");
  const board = await b.board();
  assert.deepEqual([board.cards.length, board.waits.length, board.waits[0].url], [0, 1, `/ask/${asked.change}?next=/dashboard`]);
  const { cards: [shown] } = await b.board({ try: asked.change });
  const item = shown.data.items[0];
  assert.ok((await b.board({ try: asked.change, card: shown.id, do: "count", input: { id: item.id, n: 99 } })).result);
  assert.equal(t.do(owner, "get", { collection: "items", id: item.id }).record.stock, 5);
  assert.equal((await b.board({ try: asked.change, card: shown.id, send: true })).error.code, "refused");
  const other = browser(t);
  await other.enter("aoi");
  assert.equal((await other.board({ try: asked.change })).error.code, "not_found");
});

test("the frame of a card is closed to everything but its page", async () => {
  const b = browser(cafeOpen());
  const [frame, page] = [await b.send("/dashboard/card"), await b.send("/dashboard")];
  const policy = frame.headers.get("Content-Security-Policy")!;
  assert.match(policy, /sandbox allow-scripts allow-forms;.*default-src 'none'/);
  assert.doesNotMatch(policy, /allow-same-origin|connect-src|allow-popups|allow-top/);
  assert.match(page.headers.get("Content-Security-Policy")!, /frame-src https:\/\/w\.example\/dashboard\/card;/, "so a card cannot lead its frame elsewhere");
});

test("a request keeps the version it was made for, however often the maker goes on", () => {
  const t = cafeOpen();
  const id = t.mine();
  const asked = t.do(t.agent(t.ken), "share_shortcut", { id, for: ["staff"] });
  for (let n = 0; n < 25; n++) t.do(t.ken, "save_shortcut", { id, title: `Stock ${n}` });
  t.do(t.mori, "decide", { change: asked.change, approve: true });
  const lee = t.member("lee", "staff");
  assert.equal(t.workspace.shortcuts.of(lee)[0]!.title, "Stock");
  t.do(t.ken, "save_shortcut", { id, title: "Last" });
  assert.equal(t.db.all("SELECT count(*) n FROM shortcut_versions WHERE id = ?", id)[0]!.n, 20, "afterwards it goes as the others do");
});

test("one that does not work for a role is not shared with it, neither at once nor when it is agreed", () => {
  const t = cafeOpen();
  const secret = t.do(owner, "save_shortcut", { ...card, data: { items: { collection: "items", where: "cost > 1" } } }).shortcut.id;
  refuses("invalid", () => t.do(owner, "share_shortcut", { id: secret, for: ["staff"] }), /cost.*staff/);
  assert.equal(t.workspace.shortcuts.of(t.ken).length, 0);
  const asked = t.do(t.agent(t.ken), "share_shortcut", { id: t.mine(), for: ["staff"] });
  t.do(owner, "apply", { patch: { roles: { staff: { run: { count: null } } } } });
  assert.throws(() => t.do(t.mori, "decide", { change: asked.change, approve: true }));
  assert.equal(t.workspace.shortcuts.of(t.member("lee", "staff")).length, 0);
});

test("a changed one leaves no copy behind, and the owner sees what it shows somebody else", () => {
  const t = cafeOpen();
  const { shortcut } = t.do(owner, "share_shortcut", { id: t.do(owner, "save_shortcut", card).shortcut.id, for: ["staff"] });
  for (const title of ["B", "C", "D"]) t.do(owner, "share_shortcut", { id: t.do(owner, "save_shortcut", { id: shortcut.id, title }).shortcut.id });
  assert.deepEqual(t.do(owner, "shortcuts").shortcuts.map((s: Data) => [s.id, s.title]), [[shortcut.id, "D"]]);
  // Whoever would be left with nothing keeps their own.
  const own = t.mine(t.mori, { title: "For staff" });
  t.do(owner, "apply", { patch: { roles: { manager: { shortcuts: null } } } });
  for (let n = 0; n < 2; n++) t.do(owner, "decide", { change: t.do(t.agent(t.mori), "share_shortcut", { id: own, for: ["staff"] }).change, approve: true });
  assert.equal(t.workspace.shortcuts.of(t.mori)[0]!.id, own);

  // Nor does a yes to an earlier version take what the maker did since.
  t.do(owner, "apply", { patch: { roles: { manager: { shortcuts: ["staff"] } } } });
  const copy = t.do(t.ken, "save_shortcut", { id: shortcut.id, title: "E" }).shortcut.id;
  const asked = t.do(t.agent(t.ken), "share_shortcut", { id: copy });
  t.do(t.ken, "save_shortcut", { id: copy, title: "F" });
  t.do(t.mori, "decide", { change: asked.change, approve: true });
  assert.deepEqual([shortcut.id, copy].map((id) => t.do(t.ken, "shortcuts", { id }).shortcut.title), ["E", "F"]);

  const mine = t.do(owner, "save_shortcut", { ...card, data: { items: { collection: "items", sort: "name" } } }).shortcut.id;
  const { seen } = t.do(owner, "shortcuts", { id: mine, as: "ken" });
  assert.deepEqual([seen.data.items[0].name, "cost" in seen.data.items[0], seen.broken], ["Bread", false, undefined]);
  refuses("forbidden", () => t.do(t.mori, "shortcuts", { id: own, as: "ken" }));
  // Without an id, what they find on their dashboard. What they made for themselves is only counted.
  const theirs = t.do(owner, "shortcuts", { as: "ken" });
  assert.deepEqual([theirs.seenAs.id, theirs.shortcuts.every((c: Data) => c.for), theirs.shortcuts.length + (theirs.theirOwn ?? 0)], ["ken", true, t.do(t.ken, "shortcuts").shortcuts.filter((c: Data) => c.own || (c.for as string[]).includes("staff")).length]);
  refuses("not_found", () => t.do(owner, "shortcuts", { as: "nobody" }));
  refuses("forbidden", () => t.do(t.mori, "shortcuts", { as: "ken" }));
});

test("the page says that a shared one takes the place of the one people have", async () => {
  const t = cafeOpen();
  const { shortcut } = t.do(t.mori, "share_shortcut", { id: t.mine(t.mori), for: ["staff"] });
  const asked = t.do(t.agent(t.ken), "share_shortcut", { id: t.do(t.ken, "save_shortcut", { id: shortcut.id, title: "Better" }).shortcut.id });
  const first = t.do(t.agent(t.ken), "share_shortcut", { id: t.mine(), for: ["staff"] });
  const b = browser(t);
  assert.match(JSON.stringify((await b.send(`/ask/${asked.change}`, {})).body.sections), /入れ替わります/);
  assert.doesNotMatch(JSON.stringify((await b.send(`/ask/${first.change}`, {})).body.sections), /入れ替わります/);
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

test("a refusal on the dashboard is in the language of whoever reads it, or in the words of the workspace", async () => {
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
  const id = t.mine(t.ken, { does: ["count", "take", "add", "twice", "delete items", "delete counts", "create counts"] });
  const b = browser(t);
  await b.enter("ken");
  const [milk, tea] = ["Milk", "Tea"].map((name) => t.do(owner, "find", { collection: "items", where: `name == '${name}'` }).records[0].id);
  const n = t.do(owner, "create", { collection: "counts", data: { item: milk, n: 1 } }).record.id;
  const hear = async (body: Data) => {
    const { error } = await b.board({ card: id, ...body });
    assert.ok(error?.text, `${JSON.stringify(body)} was not refused`);
    assert.doesNotMatch(error.text, foreign, JSON.stringify(body));
    return error.text as string;
  };
  assert.match(await hear({ do: "count", input: { id: milk, n: 60 } }), /50 個まで/);
  assert.match(await hear({ do: "take", input: { id: tea } }), /売り切れ/);
  assert.match(await hear({ do: "add", input: { name: "Tea" } }), /すでに|もう/);
  assert.match(await hear({ do: "add", input: {} }), /入れてください/);
  assert.match(await hear({ do: "delete items", input: { id: milk } }), /使われている/);
  assert.match(await hear({ do: "take", input: { id: milk, version: 99 } }), /変更がありました/);
  for (const body of [
    { do: "take", input: { id: "gone" } }, { do: "take", input: {} }, { do: "take", input: { id: milk, x: 1 } }, { do: "delete counts", input: { id: "gone" } },
    { do: "create counts", input: { records: [{ item: milk }, { item: "gone" }] } }, { do: "create counts", input: { data: { nothing: 1 } } },
    { do: "save_member" }, { load: "nothing" }, { load: "items", input: [] }, {}, { file: "f_1" }, { send: true }, { card: "gone", load: "items" }, { try: "ask_1" },
  ]) await hear(body);
  t.do(owner, "delete", { collection: "counts", id: n });
  // One that stopped working says so on the card. One that failed after a request says why on its page.
  const { asked: ask } = await b.board({ card: id, do: "twice", input: { name: "New" } });
  t.do(owner, "create", { collection: "items", data: { name: "New" } });
  const o = browser(t);
  await o.enter("owner");
  const page = ask.url.split("?")[0];
  assert.doesNotMatch((await o.send(page, { answer: "approve", open: true })).body.error.text, foreign);
  assert.match((await o.send(page, {})).body.problem, /New|同じ/);
  for (let i = 0; i < 45; i++) await b.board({ card: id, do: "count", input: { id: tea, n: i } });
  assert.match(await hear({ do: "count", input: { id: tea, n: 1 } }), /秒/);
  t.do(owner, "apply", { patch: { roles: { staff: { can: { items: null } } } } });
  const { problem } = (await b.board()).cards.find((c: Data) => c.id === id);
  assert.ok(problem);
  assert.doesNotMatch(problem, foreign);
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

  // Not from anywhere else: another site, a card, or without the cookie.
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

  // It ends 8 hours after the last answer, however long the dashboard stays signed in, and the device opens it again.
  const three = waits();
  t.advance(7 * 3_600_000);
  assert.equal((await press(waits())).state, "done", "the answer extends it");
  t.advance(7 * 3_600_000);
  assert.equal((await view(three)).open, true);
  t.advance(2 * 3_600_000);
  const closed = await view(three);
  assert.equal(closed.open, undefined);
  assert.equal((await press(three)).error.code, "unauthorized");
  assert.ok((await b.board()).cards, "the dashboard itself is still open");
  assert.equal((await b.send(three, { answer: "approve", passkey: b.phone.get(closed.challenges.approve) })).body.state, "done");
  assert.equal((await press(waits())).state, "done");
  const four = waits();
  t.do(t.mori, "end_session", {});
  assert.equal((await view(four)).open, undefined, "Lock it now ends it here too");
  // The AI in the folder of the workspace works for the owner, so it closes theirs.
  const five = waits();
  assert.equal((await o.send("/dashboard", { passkey: o.phone.get((await o.send("/dashboard", {}, { Cookie: "" })).body.challenge) }, { Cookie: "" })).status, 200);
  assert.equal((await o.send(five, {})).body.open, true);
  assert.ok(t.do(banto, "end_session", {}).ended > 0);
  assert.equal((await o.send(five, {})).body.open, undefined);
});

test("references come with their names, Markdown as HTML, and what is for later only when it is asked for", async () => {
  const t = cafeOpen();
  const milk = t.do(owner, "find", { collection: "items", where: "name == 'Milk'" }).records[0].id;
  t.do(owner, "create", { collection: "counts", data: { item: milk, n: 2 } });
  const read = { collection: "counts", names: ["item"] };
  const id = t.do(t.mori, "save_shortcut", { ...card, data: { now: read, after: { ...read, later: true } } }).shortcut.id;
  const b = browser(t);
  const [shown] = (await b.enter("mori")).body.cards;
  assert.deepEqual([shown.data.now[0].item, shown.data.after], [{ id: milk, name: "Milk" }, undefined]);
  assert.equal((await b.board({ card: id, load: "after" })).rows[0].item.name, "Milk");
  assert.deepEqual((await b.board({ only: id })).cards.map((c: Data) => c.id), [id], "its link shows it alone");
  refuses("invalid", () => t.do(t.mori, "save_shortcut", { ...card, data: { now: { ...read, names: ["n"] } } }), /no reference or member/);
});

test("a card from the plugin view, which is gone, says so, and an AI can write it anew", async () => {
  const t = cafeOpen();
  const [id, other] = [t.mine(), t.mine(t.ken, { title: "Other" })];
  // As 0.27.0 to 0.33.0 left it: one that was kept, and one that was only looked at.
  t.db.all("ALTER TABLE shortcuts ADD COLUMN until TEXT");
  t.db.all("UPDATE shortcut_versions SET body = ? WHERE id = ?", JSON.stringify({ title: "Stock", html: "", data: {}, does: [], view: [{ show: "table", of: "items" }] }), id);
  const looked = t.mine(t.ken, { title: "Looked at" });
  t.db.all("UPDATE shortcuts SET until = '2099-01-01' WHERE id = ?", looked);
  createSystem(t.db);
  assert.deepEqual(t.db.all("SELECT id FROM shortcut_versions WHERE id = ?", looked), []);
  const b = browser(t);
  const { cards } = (await b.enter("ken")).body;
  assert.deepEqual(cards.map((c: Data) => [c.id, !!c.problem]), [[other, false], [id, true]]);
  assert.match(cards[1].problem, /AI に作ってもらって/);
  assert.equal((await b.board({ only: looked })).error.code, "not_found");
  const { shortcut } = t.do(t.ken, "shortcuts", { id });
  assert.deepEqual(shortcut.view, [{ show: "table", of: "items" }]);
  assert.match(shortcut.broken[0], /plugin view, which Banto no longer has/);
  assert.match(JSON.stringify(t.do(owner, "apply", { patch: { description: "x" } })), /does not work with this: It was made with the plugin view/);
  refuses("invalid", () => t.do(owner, "share_shortcut", { id: t.do(t.agent(t.ken), "save_shortcut", { id, title: "x" }).shortcut.id, for: ["staff"] }));
  t.do(t.agent(t.ken), "save_shortcut", { ...card, id });
  assert.deepEqual([t.do(t.ken, "shortcuts", { id }).shortcut.view, (await b.board()).cards.some((c: Data) => c.problem)], [undefined, false]);
});
