import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { handle } from "../src/http.ts";
import { asAgent, handleMcp } from "../src/mcp.ts";
import { VIEW } from "../src/plugins/view/assets.gen.ts";
import { KINDS, PURPOSES, type Show } from "../src/plugins/view/kinds.ts";
import type { Actor, Data } from "../src/types.ts";
import { banto, device, open, owner, refuses } from "./helpers.ts";

const site = "https://w.example";
const trade = {
  name: "Trade", timezone: "Asia/Tokyo", plugins: { view: {} },
  collections: {
    customers: { fields: { name: { type: "text" }, margin: { type: "number", label: "Secret margin" } } },
    orders: {
      sort: "-day",
      fields: {
        title: { type: "text", label: "What" }, customer: { type: "ref", to: "customers", label: "Customer" }, day: { type: "date" }, at: { type: "datetime" },
        total: { type: "number", label: "Total" }, state: { type: "select", options: ["new", "sent"], labels: { new: "Fresh", sent: "Gone" } },
        cost: { type: "number", label: "Secret cost" }, note: { type: "markdown" }, by: { type: "member" }, photo: { type: "file" },
      },
    },
    diary: { fields: { text: { type: "text" } } },
  },
  roles: {
    staff: { can: { customers: { read: { fields: ["name"] } }, orders: { read: { fields: ["title", "customer", "day", "at", "total", "state", "note", "by"] } } }, shortcuts: ["staff"] },
    driver: { can: { orders: { read: { fields: ["title"] } } } },
  },
};

function shop(blueprint: Data = trade) {
  const t = open(blueprint);
  t.workspace.base = site;
  const [ken, lee, dan] = [t.member("ken", "staff"), t.member("lee", "staff"), t.member("dan", "driver")];
  const customer = t.do(owner, "create", { collection: "customers", data: { name: "Aoba", margin: 9 } }).record.id as string;
  const today = t.workspace.blueprint.timezone ? new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(t.clock.now) : "";
  for (const [title, total, state] of [["Miso", 100, "new"], ["Soy", 300, "sent"]] as const) t.do(owner, "create", { collection: "orders", data: { title, total, state, customer, day: today, at: `${today}T10:00`, cost: 7, note: "**soon** <b>x</b>", by: "ken" } });
  const pages = (who: string) => {
    const phone = device(site);
    let cookie = "";
    const send = async (path: string, body: Data) => {
      const answer = await handle(new Request(site + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: site, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) }), { workspace: t.workspace, blobs: null } as never);
      cookie = answer.headers.get("Set-Cookie")?.split(";")[0] ?? cookie;
      return (await answer.json()) as any;
    };
    return {
      board: (body: Data) => send("/dashboard", body),
      enter: async (body: Data = {}) => {
        const key = t.workspace.people.newKey(who, "invitation", "join", 3).key;
        await send("/join", { key, passkey: phone.create((await send("/join", { key })).challenge) });
        return send("/dashboard", { ...body, passkey: phone.get((await send("/dashboard", {})).challenge) });
      },
    };
  };
  const show = (who: Actor, view: Data[], more: Data = {}) => t.do(asAgent(who), "show_view", { title: "Look", view, ...more });
  return { ...t, ken, lee, dan, today, customer, pages, show };
}
const table = { show: "table", of: "orders" };

test("a view is a link that opens for whoever signs in, each with their own rights, and not on the dashboard", async () => {
  const t = shop();
  const made = t.show(t.ken, [{ show: "numbers", of: "orders", measures: { Sales: "sum(total)" }, unit: "USD" }, table]);
  assert.deepEqual(made.view.rows, { numbers1: 1, table2: 2 });
  const { id } = made.view;
  assert.equal(made.path, `/dashboard?card=${id}`);
  const mine = t.pages("ken");
  assert.equal((await mine.board({ only: id })).cards, undefined, "nothing without signing in");
  const { cards: [card] } = await mine.enter({ only: id });
  assert.deepEqual(card.data.numbers1, [{ Sales: 400 }]);
  assert.deepEqual(card.data.table2[0].customer, { id: t.customer, name: "Aoba" });
  assert.equal(card.data.one2, undefined, "what a tap asks for waits for the tap");
  const [one] = (await mine.board({ only: id, card: id, load: "one2", input: { id: card.data.table2[0].id } })).rows;
  assert.match(one.note, /<strong>soon<\/strong> &lt;b&gt;/);
  assert.deepEqual([one.by, "cost" in one], [{ id: "ken", name: "ken" }, false]);
  assert.ok(!JSON.stringify(card).includes("Secret"), "not even the label of a field they may not read");
  assert.deepEqual((await mine.board({})).cards, [], "it is not on the dashboard");

  // A colleague with less gets less, by the same link.
  const other = await t.pages("dan").enter({ only: id });
  assert.match(other.cards[0].problem, /cannot be shown to you/);
  assert.ok(!JSON.stringify(other).includes("Customer") && !JSON.stringify(other).includes("Aoba"));
  const short = t.show(t.ken, [table]).view.id;
  const seen = (await t.pages("dan").enter({ only: short })).cards[0];
  assert.deepEqual(seen.data.table1.map((r: Data) => Object.keys(r).sort()), [["id", "title"], ["id", "title"]]);
  assert.ok(!JSON.stringify(seen).includes("Customer"));
  // Whoever it was not made for cannot take it apart or change it.
  for (const op of ["shortcuts", "save_shortcut", "share_shortcut", "remove_shortcut"]) refuses("not_found", () => t.do(t.lee, op, { id }));
  refuses("not_found", () => t.show(t.lee, [table], { id }));
});

test("a page an AI wrote opens for nobody else, whatever link they have", async () => {
  const t = shop();
  const id = t.do(t.ken, "save_shortcut", { title: "x", html: "<p>x</p>" }).shortcut.id;
  assert.equal((await t.pages("lee").enter({ only: id })).error.code, "not_found");
});

test("it goes after 7 days unless it is kept, and keeping it takes only its id", async () => {
  const t = shop();
  const [a, b] = [t.show(t.ken, [table]).view.id, t.show(t.ken, [table]).view.id];
  t.do(t.ken, "save_shortcut", { id: a });
  assert.deepEqual(t.workspace.shortcuts.of(t.ken).map((s) => s.id), [a]);
  refuses("refused", () => t.show(t.ken, [table], { id: a }));
  t.show(t.ken, [{ show: "cards", of: "orders" }], { id: b });
  assert.equal(t.do(t.ken, "shortcuts", { id: b }).shortcut.view[0].show, "cards", "changed under the same link");
  t.clock.now = new Date(t.clock.now.getTime() + 8 * 86_400_000);
  refuses("not_found", () => t.do(t.ken, "shortcuts", { id: b }));
  t.show(t.ken, [table]);
  assert.equal(t.db.all("SELECT count(*) n FROM shortcut_versions WHERE id = ?", b)[0]!.n, 0, "swept with the next one");
  const { shortcut } = t.do(t.ken, "share_shortcut", { id: a, for: ["staff"] });
  assert.deepEqual(t.workspace.shortcuts.of(t.lee).map((s) => s.id), [shortcut.id]);
  refuses("invalid", () => t.do(owner, "share_shortcut", { id: t.do(owner, "save_shortcut", { title: "Costs", view: [{ ...table, fields: ["cost"] }] }).shortcut.id, for: ["staff"] }), /cost.*staff/);
  // From a view to a page of its own and back.
  t.do(t.ken, "save_shortcut", { id: a, html: "<p>own</p>" });
  assert.equal(t.do(t.ken, "shortcuts", { id: a }).shortcut.view, undefined);
  t.do(t.ken, "save_shortcut", { id: a, view: [table] });
  assert.equal(t.do(t.ken, "shortcuts", { id: a }).shortcut.html, undefined);
  refuses("invalid", () => t.do(t.ken, "save_shortcut", { title: "x", view: [table], does: ["create orders"] }), /either view/);
});

test("nothing is written into the journal, and only so many are kept", () => {
  const t = shop();
  const before = t.db.all("SELECT count(*) n FROM journal")[0]!.n;
  const now = t.clock.now.getTime();
  for (let i = 0; i < 105; i++) { t.clock.now = new Date(now + i * 1000); t.show(t.ken, [table]); }
  assert.equal(t.db.all("SELECT count(*) n FROM shortcuts WHERE owner = 'ken'")[0]!.n, 100);
  assert.equal(t.db.all("SELECT count(*) n FROM journal")[0]!.n, before);
});

test("every display asks for the right thing, and says what is wrong with it", async () => {
  const t = shop();
  const data = async (one: Data) => {
    const { view: { id } } = t.show(owner, [one]);
    const { card } = t.workspace.shortcuts.open(owner, id);
    return Object.values(t.workspace.shortcuts.answers(owner, t.workspace.shortcuts.drawn(owner, card)).data)[0]!;
  };
  assert.deepEqual(await data({ show: "bars", of: "orders", by: "customer", measures: { Sales: "sum(total)" } }), [{ customer: { id: t.customer, name: "Aoba" }, Sales: 400 }]);
  assert.deepEqual((await data({ show: "bars", of: "orders", by: "state", measures: { Sales: "sum(total)" } })).map((r) => r.state), ["sent", "new"], "the largest first");
  assert.deepEqual(await data({ show: "line", of: "orders", by: "month(day)" }), [{ "month(day)": t.today.slice(0, 7), count: 2 }]);
  assert.equal((await data({ show: "board", of: "orders" })).length, 2);
  assert.equal((await data({ show: "calendar", of: "orders", by: "at", where: "total > 100 or total < 0" })).length, 1);
  const no = (view: unknown, message: RegExp, who: Actor = t.ken) => refuses("invalid", () => t.do(who, "show_view", { title: "x", view } as Data), message);
  no([], /1 to 6/);
  no([{ show: "cube", of: "orders" }], /show says/);
  no([{ show: "table", of: "diary" }], /no collection "diary" you can read/);
  no([{ ...table, fields: ["cost"] }], /no field "cost"/);
  no([{ ...table, by: "state" }], /table takes no by/);
  no([{ ...table, where: "cost > 1" }], /cost/);
  no([{ ...table, limit: 1000 }], /1 to 200/);
  no([{ show: "numbers", of: "orders", measures: { x: "sum(cost)" } }], /cost/);
  no([{ show: "bars", of: "orders" }], /needs by/);
  no([{ show: "line", of: "orders", by: "customer" }], /changes with time/);
  no([{ show: "board", of: "orders", by: "title" }], /one of several/);
  no([{ show: "calendar", of: "orders", by: "title" }], /no date/);
  no([{ show: "cards", of: "orders", image: "title" }], /no file/);
  refuses("invalid", () => t.do(t.ken, "show_view", { title: "x" }), /view says/);
});

test("a search finds what people see in the row: words, the name of a customer, the label of a state", () => {
  const t = shop();
  const ask = (who: Actor, name: string, input: Data) => t.workspace.shortcuts.ask(who, t.workspace.shortcuts.drawn(who, t.workspace.shortcuts.open(who, id).card), name, input).rows.map((r) => r.title);
  const { id } = t.show(t.ken, [{ ...table, where: "total > 0 or total < 0", fields: ["title", "customer", "state"] }]).view;
  assert.deepEqual(ask(t.ken, "table1", { q: "mis" }), ["Miso"]);
  assert.deepEqual(ask(t.ken, "find1", { q: "aob" }).sort(), ["Miso", "Soy"]);
  assert.deepEqual(ask(t.ken, "find1", { q: "Gone", s1: "sent" }), ["Soy"]);
  assert.deepEqual(ask(t.ken, "find1", { q: "nothing" }), []);
});

test("what stands in a title or a label cannot leave its place in the page", () => {
  const t = shop();
  const { view: { id } } = t.show(owner, [{ ...table, title: "</script><script>alert(1)</script>" }]);
  const { html } = t.workspace.shortcuts.drawn(owner, t.workspace.shortcuts.open(owner, id).card);
  assert.equal(html.match(/<script/g)!.length, 2);
});

test("only where the plugin is in use, and one that was kept says so once it is gone", async () => {
  const { plugins: _, ...without } = trade;
  const t = shop(without);
  const tools = async (who: Actor) => ((await handleMcp(t.workspace, who, { jsonrpc: "2.0", id: 1, method: "tools/list" })).body!.result as { tools: { name: string; inputSchema: any }[] }).tools;
  assert.ok(!(await tools(t.ken)).some((o) => o.name === "show_view"));
  assert.match(t.do(banto, "describe").plugins.canAdd.view, /see something on a screen/);
  refuses("invalid", () => t.do(t.ken, "save_shortcut", { title: "x", view: [table] }), /plugin/);
  assert.notEqual(t.do(banto, "apply", { patch: { plugins: { view: {} } } }).state, "waiting", "nobody has to be asked");
  assert.match((await tools(t.ken)).find((o) => o.name === "show_view")!.inputSchema.properties.view.description, /calendar/);
  assert.match(t.do(t.ken, "guide", { topic: "view" }).guide, /show_view/);
  t.do(t.ken, "save_shortcut", { title: "Kept", view: [table] });
  refuses("invalid", () => t.do(banto, "apply", { patch: { plugins: { view: { color: "red" } } } }));
  assert.match(JSON.stringify(t.do(banto, "apply", { patch: { plugins: { view: null } } })), /\\"Kept\\"/);
  assert.match((await t.pages("ken").enter()).cards[0].problem, /cannot be shown/);
});

const works = {
  name: "Works", timezone: "Asia/Tokyo", plugins: { view: {} },
  collections: {
    groups: { fields: { name: { type: "text" } } },
    rooms: { label: "Rooms", fields: { code: { type: "text" }, group: { type: "ref", to: "groups" }, kind: { type: "select", options: ["big", "small"], labels: { big: "Large", small: "Little" }, label: "Kind" } } },
    stays: {
      fields: {
        note: { type: "text" }, guest: { type: "text", label: "Guest" }, room: { type: "ref", to: "rooms", label: "Room" }, from: { type: "date" }, to: { type: "date" }, at: { type: "datetime" }, end: { type: "datetime" },
        price: { type: "number" }, goal: { type: "number" }, month: { type: "text", pattern: "\\d{4}-\\d{2}" }, last: { type: "formula", expr: "add(from, 2, 'days')" }, state: { type: "select", options: ["on", "off"] }, before: { type: "ref", to: "stays" },
      },
      title: "guest",
    },
    paid: { label: "Payments", fields: { stay: { type: "ref", to: "stays" }, day: { type: "date" }, amount: { type: "number" }, secret: { type: "text" } } },
  },
  roles: { staff: { can: { stays: { read: true }, paid: { read: { fields: ["day", "amount"] } } } } },
};
/** A workspace with rooms and stays, and what one display asks and gets. */
function inn() {
  const t = open(works);
  const group = t.do(owner, "create", { collection: "groups", data: { name: "North" } }).record.id;
  const rooms = ["101", "102"].map((code) => t.do(owner, "create", { collection: "rooms", data: { code, group, kind: "big" } }).record.id as string);
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(t.clock.now);
  const day = (n: number) => new Date(Date.parse(`${today}T00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const stay = (guest: string, data: Data) => t.do(owner, "create", { collection: "stays", data: { guest, room: rooms[0], price: 10, goal: 40, month: today.slice(0, 7), state: "on", ...data } }).record.id as string;
  const card = (one: Data, who: Actor = owner) => { const { id } = t.do(who, "show_view", { title: "x", view: [one] }).view; return t.workspace.shortcuts.drawn(who, t.workspace.shortcuts.open(who, id).card); };
  const ask = (one: Data, name: string, input: Data = {}, who: Actor = owner) => t.workspace.shortcuts.ask(who, card(one, who), name, input).rows;
  return { ...t, rooms, today, day, stay, card, ask };
}

test("a Gantt chart gets whatever touches its window: to counts as the last day, until is free again, and without an end it goes on", () => {
  const t = inn();
  t.stay("long ago", { from: t.day(-90), to: t.day(-60) });
  t.stay("ends today", { from: t.day(-3), to: t.day(0) });
  t.stay("goes on", { from: t.day(-90) });
  t.stay("begins later", { from: t.day(1), to: t.day(4) });
  const names = (one: Data, input: Data) => t.ask({ show: "gantt", of: "stays", from: "from", lane: "room", ...one }, "gantt1", input).map((r) => r.guest).sort();
  const day = { from: t.day(0), to: t.day(1) };
  assert.deepEqual(names({ to: "to" }, day), ["ends today", "goes on"]);
  assert.deepEqual(names({ until: "to" }, day), ["goes on"]);
  assert.deepEqual(names({ to: "last" }, { from: t.day(-1), to: t.day(0) }), ["ends today"], "a computed day will do");
  assert.deepEqual(t.ask({ show: "gantt", of: "stays", from: "from", to: "to", lane: "room" }, "lanes1").map((r) => r.code), ["101", "102"], "a room without a stay has its row too");
  t.stay("at ten", { from: t.day(0), at: `${t.today}T10:00`, end: `${t.today}T11:00` });
  assert.deepEqual(t.ask({ show: "week", of: "stays", from: "at", to: "end" }, "week1").map((r) => r.guest), ["at ten"]);
  assert.equal(t.ask({ show: "calendar", of: "stays", by: "last" }, "calendar1", { from: t.day(3), to: t.day(4) }).length, 1);
});

test("a record comes with those that belong to it, and only what the reader may see of them", () => {
  const t = inn();
  const id = t.stay("Ada", { from: t.day(0) });
  t.do(owner, "create", { collection: "paid", records: [{ stay: id, amount: 5, day: t.day(0) }, { amount: 7 }] });
  const one = { show: "record", of: "stays", with: ["paid"] };
  assert.deepEqual(t.ask(one, "with1x1", { id }).map((r) => r.amount), [5]);
  assert.match(t.card(one).html, /"label":"Payments"/);
  const staff = t.member("sam", "staff");
  refuses("invalid", () => t.card(one, staff), /refers to stays/);
  refuses("invalid", () => t.card({ show: "record", of: "stays", with: ["rooms"] }), /refers to stays/);
  // Neither the rooms nor their names are for them.
  assert.equal(t.card({ show: "gantt", of: "stays", from: "from", to: "to", lane: "room" }, staff).data.lanes1, undefined);
  assert.deepEqual(t.ask({ show: "gantt", of: "stays", from: "from", to: "to", lane: "room" }, "gantt1", {}, staff)[0]!.room, { id: t.rooms[0], name: "" });
  refuses("invalid", () => t.card({ show: "bars", of: "stays", by: "room.kind" }, staff));
});

test("figures by two things, over months that are kept as text, and by what stands in another record", () => {
  const t = inn();
  t.stay("a", { price: 10 }); t.stay("b", { price: 30, room: t.rooms[1], state: "off" });
  const sales = { of: "stays", measures: { Sales: "sum(price)" } };
  const month = t.today.slice(0, 7);
  assert.deepEqual(t.ask({ show: "matrix", by: "state", across: "month", ...sales }, "matrix1").map((r) => [r.state, r.month, r.Sales]).sort(), [["off", month, 30], ["on", month, 10]]);
  assert.match(t.card({ show: "bars", by: "month", split: "room", ...sales }).html, /"time":true/);
  assert.deepEqual(t.ask({ show: "bars", by: "month", split: "room", ...sales }, "bars1").map((r) => (r.room as Data).name).sort(), ["101", "102"]);
  assert.match(t.card({ show: "bars", by: "room.kind", ...sales }).html, /"label":"Kind".*"big":"Large"/);
  assert.deepEqual(t.ask({ show: "bars", by: "room.group", ...sales }, "bars1"), [{ "room.group.name": "North", Sales: 40 }]);
  assert.deepEqual(t.ask({ show: "progress", of: "stays", value: "price", goal: "goal", sort: "price" }, "progress1").map((r) => [r.guest, r.price, r.goal]), [["a", 10, 40], ["b", 30, 40]]);
  assert.equal(t.ask({ show: "line", of: "stays", by: "createdAt" }, "line1").reduce((n, r) => n + Number(r.count), 0), 2);
  assert.equal(t.ask({ show: "feed", of: "stays" }, "feed1").length, 0 + 2);
  const no = (one: Data, message: RegExp) => refuses("invalid", () => t.card({ of: "stays", ...one }), message);
  no({ show: "gantt", from: "from" }, /needs to/);
  no({ show: "gantt", from: "guest", to: "to" }, /no date/);
  no({ show: "gantt", from: "from", to: "to", span: "day" }, /span is week/);
  no({ show: "gantt", from: "from", to: "to", color: "guest" }, /one of several/);
  no({ show: "week", from: "from" }, /no time of day/);
  no({ show: "matrix", by: "state" }, /needs across/);
  no({ show: "bars", by: "state", split: "room", measures: { x: "avg(price)" } }, /add up/);
  no({ show: "progress", value: "guest", goal: 3 }, /number/);
  no({ show: "progress", value: "price" }, /needs goal/);
  no({ show: "record", limit: 21 }, /1 to 20/);
  no({ show: "gantt", from: "from", to: "to", value: "price" }, /needs goal/);
  no({ show: "gantt", from: "from", to: "to", after: "room" }, /does not refer to stays/);
  no({ show: "gantt", from: "from", to: "to", after: "guest" }, /does not refer to stays/);
  no({ show: "numbers", than: "last month" }, /than is written/);
  no({ show: "numbers", than: { a: "price > 1", b: "price > 2" } }, /than is written/);
});

test("figures beside those of another time, a calendar of what takes several days, and work that follows on other work", () => {
  const t = inn();
  const first = t.stay("a", { price: 10, from: t.day(-3), to: t.day(0) });
  t.stay("b", { price: 30, from: t.day(0), to: t.day(2), before: first });
  const compared = { show: "numbers", of: "stays", where: `from >= '${t.day(0)}'`, than: { Before: `from < '${t.day(0)}'` }, measures: { Sales: "sum(price)" } };
  assert.deepEqual([t.ask(compared, "numbers1"), t.ask(compared, "than1")], [[{ Sales: 30 }], [{ Sales: 10 }]]);
  const day = { from: t.day(0), to: t.day(1) };
  const names = (one: Data) => t.ask({ show: "calendar", of: "stays", by: "from", ...one }, "calendar1", day).map((r) => r.guest).sort();
  assert.deepEqual([names({}), names({ to: "to" }), names({ until: "to" })], [["b"], ["a", "b"], ["b"]]);
  const plan = t.ask({ show: "gantt", of: "stays", from: "from", to: "to", value: "price", goal: "goal", after: "before" }, "gantt1");
  assert.deepEqual(plan.map((r) => [r.guest, r.price, r.goal, (r.before as Data | undefined)?.id]).sort(), [["a", 10, 40, undefined], ["b", 30, 40, first]]);
  assert.match(t.card({ show: "table", of: "stays", fields: ["guest", "state"] }).html, /"options":\["on","off"\]/);
});

test("a map with streets needs a source, and only its page may reach it", async () => {
  const pins = { show: "map", of: "stays", x: "price", y: "goal", route: "from" };
  const t = inn();
  t.stay("a", {});
  refuses("invalid", () => t.card(pins), /needs a source/);
  const set = (map: unknown) => t.do(banto, "apply", { patch: { plugins: { view: { map } } } });
  assert.notEqual(set("gsi").state, "waiting", "one that is known asks nobody");
  t.workspace.base = site;
  const frame = async (path: string) => (await handle(new Request(site + path), { workspace: t.workspace, blobs: null } as never)).headers.get("Content-Security-Policy")!;
  const gsi = "https://cyberjapandata.gsi.go.jp";
  assert.equal(t.card(pins).pictures, true);
  assert.equal(t.card({ show: "places", of: "stays", x: "price", y: "goal" }).pictures, false);
  assert.ok((await frame("/dashboard/card?pictures")).includes(`/files/ ${gsi};`));
  assert.ok(!(await frame("/dashboard/card?pictures")).includes("connect-src"), "pictures are shown, and nothing is read");
  assert.ok(!t.card(pins).html.includes("function tileOf"), "what draws the ground is only there where it is needed");
  const world = "https://tiles.openfreemap.org";
  assert.notEqual(set(true).state, "waiting");
  assert.ok((await frame("/dashboard/card?pictures")).includes(`; connect-src ${world};`));
  assert.ok(t.card(pins).html.includes("function tileOf"));
  set({ file: "file_abc" });
  assert.ok((await frame("/dashboard/card?pictures")).includes(`; connect-src ${site}/files/file_abc;`));
  for (const server of [gsi, world, "connect-src"]) assert.ok(!(await frame("/dashboard/card")).includes(server), "not the page of an AI, nor any other display");
  set("gsi");
  // One an AI wrote cannot say so of itself.
  refuses("invalid", () => t.do(owner, "save_shortcut", { title: "x", html: "<p>x</p>", pictures: true }));
  const url = "https://tiles.example/{z}/{x}/{y}.png";
  for (const wrong of ["osm", false, {}, { file: "x y" }, { file: "file_a", max: 3 }, { url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png", credit: "x" }, { url }, { url: "http://tiles.example/{z}/{x}/{y}.png", credit: "x" }, { url: "https://*.example/{z}/{x}/{y}.png", credit: "x" }, { url: "https://a.example https://b.example/{z}/{x}/{y}.png", credit: "x" }, { url: "https://{x}.example/{z}/{y}.png", credit: "x" }, { url: "https://tiles.example/map.png", credit: "x" }, { url, credit: "x", max: 40 }, { url, credit: "x", more: 1 }]) refuses("invalid", () => set(wrong));
  assert.equal(set({ url, credit: "© Example" }).state, "waiting", "a server that an AI chose is for a person to decide");
});

/** A workspace with a field of every sort, and each display once, with all that it needs. */
const all = {
  name: "All", timezone: "Asia/Tokyo", plugins: { view: { map: true } },
  collections: {
    shops: { fields: { name: { type: "text" }, opened: { type: "date" }, pref: { type: "text" } } },
    things: {
      fields: {
        name: { type: "text" }, shop: { type: "ref", to: "shops" }, state: { type: "select", options: ["a", "b", "c"] }, ok: { type: "boolean" }, day: { type: "date" }, end: { type: "date" }, at: { type: "datetime" }, till: { type: "datetime" },
        n: { type: "number" }, m: { type: "number" }, o: { type: "number" }, p: { type: "number" }, weekday: { type: "number" }, up: { type: "ref", to: "things" }, photo: { type: "file" }, later: { type: "file" }, text: { type: "markdown" }, secret: { type: "number", label: "Hidden label" },
      },
    },
    lines: { fields: { thing: { type: "ref", to: "things" }, day: { type: "date" }, n: { type: "number" } } },
  },
  roles: { staff: { can: { shops: { read: true }, things: { read: { fields: ["name", "shop", "state", "ok", "day", "end", "at", "till", "n", "m", "o", "p", "weekday", "up", "photo", "later", "text"] } }, lines: { read: true } } } },
};
const sum = { measures: { N: "sum(n)" } };
const two = { measures: { N: "sum(n)", M: "sum(m)" } };
const then = { than: { Before: "n < 3" } };
const EVERY: Record<Show, Data> = {
  numbers: then, gauge: { goal: "sum(m)" }, countdown: {}, bars: { by: "shop", split: "state" }, columns: { by: "state" }, dumbbell: { by: "shop", ...two }, targets: { by: "shop", ...two }, movers: { by: "shop", ...then }, slope: { by: "shop", ...then },
  podium: { by: "shop" }, pareto: { by: "shop" }, radar: { by: "state", split: "shop" }, pyramid: { by: "state", split: "ok" }, likert: { by: "shop", split: "state" }, pictogram: { by: "state", icon: "🍎", step: 2 }, bubbles: { by: "shop" }, words: { by: "name" }, matrix: { by: "shop", across: "month(day)" },
  pie: { by: "state" }, waffle: { by: "state" }, treemap: { by: "state", split: "shop" }, sunburst: { by: "state", split: "shop" }, mosaic: { by: "state", split: "shop" }, waterfall: { measures: { In: "sum(n)", Out: "sum(-m)" } },
  line: { by: "month(day)" }, area: { by: "month(day)", split: "state" }, shares: { by: "month(day)", split: "state" }, cumulative: { by: "day", goal: 9 }, years: { by: "day" }, control: { by: "day", measures: { N: "avg(n)" } }, candles: { by: "day", open: "n", high: "m", low: "o", close: "p" },
  sparks: { by: "month(day)", split: "shop" }, bump: { by: "month(day)", split: "shop" }, heatmap: { by: "at" }, punchcard: { by: "at" }, cohort: { from: "shop.opened", by: "day" },
  histogram: { by: "n", step: 2 }, boxes: { by: "state", value: "n" }, strip: { by: "state", value: "n" }, scatter: { x: "n", y: "m", size: "o", color: "state" },
  funnel: { by: "state", steps: ["a", "b"] }, sankey: { by: "shop", across: "state" }, flow: { after: "up", color: "ok" },
  table: {}, cards: { image: "photo" }, list: { by: "state" }, record: { with: ["lines"] }, paper: { with: ["lines"], sum: "n" }, compare: {}, feed: { by: "day" }, history: { with: ["lines"] }, timeline: { by: "day", color: "state" }, contacts: { by: "shop" }, menu: { value: "n" }, reviews: { value: "n" }, faq: {}, gallery: {}, slides: { step: 5 }, pairs: { image: "photo", image2: "later" },
  board: {}, swimlanes: { by: "state", lane: "shop" }, progress: { value: "n", goal: "m" }, checklist: {}, deadlines: { by: "day" }, levels: { value: "n", low: "m", goal: 9 }, plan: { color: "ok", by: "shop", row: "n", column: "m" }, queue: { by: "state", steps: ["a", "b"] },
  calendar: { by: "day", to: "end" }, agenda: { by: "at" }, year: { from: "day", to: "end", color: "state" }, week: { from: "at", to: "till" }, day: { from: "at", to: "till", lane: "shop" }, planner: { by: "day", lane: "shop", color: "state" }, attendance: { by: "day", lane: "shop", color: "ok" }, timetable: { by: "weekday", row: "n" }, gantt: { from: "day", to: "end", after: "up" },
  tree: { value: "n" }, org: {}, mindmap: { parent: "up" }, network: { by: "shop", across: "state" }, map: { x: "n", y: "m", route: "at", color: "state" }, japan: { by: "shop.pref", ...sum }, usa: { by: "shop.pref" }, places: { x: "n", y: "m" }, labels: { code: "id" }, ticket: { code: "name" },
};

test("all displays ask only for what the reader may read, and every one of their questions has an answer", () => {
  const t = open(all);
  const staff = t.member("sam", "staff");
  const shop = t.do(owner, "create", { collection: "shops", data: { name: "North", opened: "2026-01-05", pref: "Tokyo" } }).record.id;
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(t.clock.now);
  let up: string | undefined;
  for (let i = 0; i < 6; i++) {
    const thing = { name: `T${i}`, shop, state: "abc"[i % 3], ok: i % 2 === 0, day: today, end: today, at: `${today}T10:00`, till: `${today}T11:00`, n: i, m: i + 1, o: 1, p: 2, weekday: i, secret: 987654321, ...(up ? { up } : {}) };
    up = t.do(owner, "create", { collection: "things", data: thing }).record.id as string;
    t.do(owner, "create", { collection: "lines", data: { thing: up, day: today, n: i } });
  }
  const { shortcuts } = t.workspace;
  for (const [show, more] of Object.entries(EVERY)) {
    // What is chosen for one reader is not written down for the others.
    const written = { show, of: "things", ...more };
    const before = structuredClone(written);
    t.do(staff, "show_view", { title: "x", view: [written] });
    assert.deepEqual(written, before, show);
    const card = shortcuts.drawn(staff, shortcuts.open(staff, t.do(staff, "show_view", { title: "x", view: [{ show, of: "things", ...more }] }).view.id).card);
    const said = JSON.stringify([shortcuts.answers(staff, card), Object.entries(card.data).map(([key, q]) => {
      const rows = shortcuts.ask(staff, card, key, Object.fromEntries(Object.keys(q.input ?? {}).filter((k) => !["from", "to"].includes(k)).map((k) => [k, { q: "T", id: up!, after: "0" }[k] ?? "a"]))).rows;
      if (key.startsWith(show)) assert.ok(rows.length, `${show} finds something`);
      return rows;
    })]);
    assert.ok(!said.includes("problem"), `${show}: ${said.slice(0, 300)}`);
    assert.ok(!/987654321|Hidden label/.test(said + card.html), show);
    // Whatever takes a number takes no hidden one either.
    for (const key of ["value", "n", "by", "x", "open", "low", "goal", "row", "size"]) if (key in more) refuses("invalid", () => t.do(staff, "show_view", { title: "x", view: [{ show, of: "things", ...more, [key]: "secret" }] }));
    // The page brings what it needs, and only that.
    const { parts } = KINDS[show as Show];
    for (const [part, code] of Object.entries(VIEW)) assert.equal(card.html.includes(code), ["core", "page", ...parts].includes(part as never), `${show} and ${part}`);
  }
});

test("both guides name every display with what it takes, under what it is for", () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const [en, ja] = [read("docs/plugins/view.md"), read("docs/ja/plugins/view.md")];
  const rows = (text: string) => [...text.matchAll(/^\| `(\w+)` \| (.*) \| (.*) \|$/gm)].map((m) => ({ show: m[1]!, say: m[2]!, takes: m[3]!.match(/\w+/g) })).filter((r) => r.show !== "show");
  const own = Object.entries(KINDS).map(([show, { say, takes }]) => ({ show, say, takes: [...takes] }));
  assert.deepEqual(rows(en), own);
  assert.deepEqual(rows(ja).map(({ show, takes }) => ({ show, takes })), own.map(({ show, takes }) => ({ show, takes })));
  assert.deepEqual([...en.matchAll(/^### (.*)$/gm)].map((m) => m[1]!.toLowerCase()).slice(0, -1), Object.keys(PURPOSES));
});
