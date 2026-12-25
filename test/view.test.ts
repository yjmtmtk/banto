import assert from "node:assert/strict";
import { test } from "node:test";
import { handle } from "../src/http.ts";
import { asAgent, handleMcp } from "../src/mcp.ts";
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
  no([{ show: "pie", of: "orders" }], /show says/);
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
