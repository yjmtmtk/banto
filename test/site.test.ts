import assert from "node:assert/strict";
import { test } from "node:test";
import { handle } from "../src/http.ts";
import { serve } from "../src/node.ts";
import type { Data } from "../src/types.ts";
import { banto, inUse, open, owner, preset, refuses } from "./helpers.ts";

const site = "https://workspace.example";
const visit = async (t: ReturnType<typeof open>, path: string, headers: Record<string, string> = {}) => {
  const res = await handle(new Request(site + path, { headers }), { workspace: t.workspace, blobs: null });
  return { status: res.status, headers: res.headers, text: await res.text() };
};
const write = (t: ReturnType<typeof open>, data: Data) => t.do(owner, "create", { collection: "news", data }).record.id as string;

test("pages: only what is public, as HTML search engines can read", async () => {
  const t = open(preset("news"));
  const shown = write(t, { title: "<b>冬の</b> {id} 営業", body: "**年末**は休みます。\n\n<script>alert(1)</script>" });
  const draft = write(t, { title: "まだ秘密", body: "x" });
  t.do(owner, "publish", { id: shown });
  const top = await visit(t, "/");
  assert.equal(top.status, 200);
  assert.match(top.text, /<time>2026\/12\/23<\/time> <a href='?"?\/news\/news_/);
  assert.match(top.text, /&#60;b&#62;冬の&#60;\/b&#62; \{id\} 営業/, "marks inside a value are not read again");
  assert.ok(!top.text.includes("まだ秘密") && !top.text.includes("お知らせはありません") && !top.text.includes("<template"));
  const one = await visit(t, `/news/${shown}`);
  assert.match(one.text, /<strong>年末<\/strong>は休みます/);
  assert.ok(!one.text.includes("<script>alert"));
  assert.ok(!one.text.includes("<img"), "nothing without a picture");
  assert.match(one.text, /<title>&#60;b&#62;冬の.*｜お知らせのあるサイト<\/title>/);
  assert.match(one.text, /<meta name="description" content="年末は休みます。/);
  assert.match(one.text, new RegExp(`<link rel="canonical" href="${site}/news/${shown}">`));
  assert.equal((await visit(t, `/news/${draft}`)).status, 404);
  assert.equal((await visit(t, "/nothing")).status, 404);
  assert.equal((await visit(t, "/contact/")).headers.get("Location"), "/contact");
  assert.match((await visit(t, "/contact")).text, /<script src="\/banto\.js" defer>/);
  assert.equal((await visit(t, "/", { "If-None-Match": top.headers.get("ETag")! })).status, 304);
  const map = (await visit(t, "/sitemap.xml")).text;
  assert.ok(map.includes(`<loc>${site}/news/${shown}</loc>`) && !map.includes(draft) && !map.includes("feed.xml"));
  assert.match((await visit(t, "/robots.txt")).text, /Sitemap: https:\/\/workspace\.example\/sitemap\.xml/);
  const rss = (await visit(t, "/feed.xml")).text;
  assert.ok(rss.includes(`<link>${site}/news/${shown}</link>`) && !rss.includes("まだ秘密"));
  assert.match(rss, /<pubDate>Wed, 23 Dec 2026 00:00:00 GMT<\/pubDate>/);
});

test("pages: isolated from approvals, and cannot replace the confirmation page", async () => {
  const t = open(preset("news"));
  const top = await visit(t, "/");
  const sandbox = top.headers.get("Content-Security-Policy")!;
  assert.match(sandbox, /^sandbox /);
  assert.ok(!sandbox.includes("allow-same-origin"));
  for (const path of ["/ask/x", "/join", "/api", "/mcp", "/oauth/authorize", "/files/x"])
    refuses("invalid", () => t.do(banto, "apply", { patch: { plugins: { site: { pages: { [path]: { html: "x" } } } } } }));
  assert.match((await visit(t, "/join")).headers.get("Content-Security-Policy")!, /default-src 'none'/);
});

test("pages: mistakes show, with their place, before publishing", () => {
  const t = open(preset("news"));
  const wrong = refuses("invalid", () => t.do(banto, "plan", { patch: { plugins: { site: { pages: {
    "/a": { html: "<ul data-banto='newz'><template>{title}</template></ul>" },
    "/b": { html: "<ul data-banto='news' data-where='titel == 1'><template>{titlee}</template></ul>" },
    "/c/{id}": { of: "news", html: "{title|big}" },
    "/d/{id}": { html: "x" },
  } } } } }));
  const all = JSON.stringify(wrong.details);
  for (const word of ["newz", "titel", "titlee", "big", "/d/"]) assert.ok(all.includes(word), word);
  const plan = t.do(banto, "plan", { patch: { plugins: { site: { pages: { "/e": { html: "<ul data-banto='inquiries'><template>{name}</template></ul>" }, "/f/{id}": { of: "news", html: "{endAt}" } } } } } });
  assert.equal(plan.needsApproval, false);
  assert.equal(plan.notes.length, 2, "says when it uses data visitors cannot see");
});

test("pages: a value used in a list's condition cannot rewrite the expression", async () => {
  const t = open({
    name: "店", collections: {
      makers: { fields: { name: { type: "text" }, slug: { type: "text", unique: true } } },
      items: { fields: { name: { type: "text" }, maker: { type: "ref", to: "makers" }, link: { type: "text" } } },
    },
    roles: { public: { can: { makers: "read", items: "read" } } },
    plugins: { site: { pages: { "/makers/{slug}": { of: "makers", html: "<h1>{name}</h1><ul data-banto='items' data-where=\"maker.name == '{name}'\"><template><li><a href='{link}'>{name}</a> {maker.name}</li></template></ul>" } } } },
  });
  // Quotes are replaced too, so '{name}' and {name} both work.
  const [a, b] = ["x' or 1 == 1 or 'a' == '", "普通"].map((name, i) => t.do(owner, "create", { collection: "makers", data: { name, slug: ["a", "日本"][i] } }).record.id);
  t.do(owner, "create", { collection: "items", records: [{ name: "一", maker: a, link: "javascript:alert(1)" }, { name: "二", maker: b, link: "https://example.com/?a=1&b=2" }] });
  const one = (await visit(t, "/makers/a")).text;
  assert.ok(one.includes("一</a>") && !one.includes("二</a>"), one);
  assert.match(one, /<a href="#">一/);
  const two = (await visit(t, `/makers/${encodeURIComponent("日本")}`)).text;
  assert.match(two, /<a href="https:\/\/example\.com\/\?a=1&#38;b=2">二<\/a> 普通/);
});

test("pages: only a page with ask is confirmed when it changes", () => {
  const t = open(preset("news"));
  inUse(t.workspace);
  t.do(banto, "apply", { patch: { plugins: { site: { pages: { "/": { ask: true }, "/about": { html: "a" } } } } } });
  assert.ok(t.do(banto, "apply", { patch: { plugins: { site: { pages: { "/": { ask: null } } } } } }).state === "waiting");
  assert.notEqual(t.do(banto, "apply", { patch: { plugins: { site: { pages: { "/about": { html: "b" } } } } } }).state, "waiting");
  assert.equal(t.do(banto, "blueprint", { path: "plugins.site.pages./about" }).value.html, "b");
});

test("files: pictures in published text are public; unused ones go after 7 days", () => {
  const t = open(preset("news"));
  const add = (id: string, by = owner) => t.workspace.shelf.add(by, { id, name: `${id}.png`, type: "image/png", size: 3 });
  ["file_a", "file_b", "file_c", "file_d", "file_e"].forEach((id) => add(id));
  const id = write(t, { title: "a", body: "![写真](/files/file_a)", image: "file_b" });
  t.do(owner, "apply", { patch: { plugins: { site: { pages: { "/": { html: "<img src='/files/file_c'>" } } } } } });
  const visitor = { id: "public", name: "", role: "public", kind: "public" as const };
  refuses("not_found", () => t.workspace.shelf.get(visitor, "file_a"));
  t.do(owner, "publish", { id });
  for (const f of ["file_a", "file_b", "file_c"]) assert.equal(t.workspace.shelf.get(visitor, f).id, f);
  const writer = t.member("w", "writer");
  t.do(writer, "create", { collection: "news", data: { title: "x", body: "/files/file_d" } });
  refuses("not_found", () => t.workspace.shelf.get(writer, "file_d"));
  t.do(owner, "delete", { collection: "news", id });
  assert.ok(t.workspace.nextWake()! > t.clock.now.getTime());
  const gone = () => t.workspace.shelf.gone().map((f) => f.id);
  t.advance(8 * 86_400_000);
  t.workspace.tick();
  assert.deepEqual(gone(), ["file_e"], "never used");
  t.advance(84 * 86_400_000);
  t.workspace.tick();
  assert.deepEqual(gone().sort(), ["file_a", "file_b", "file_e"], "90 days after their record was deleted; a page and a text that only mentions one keep theirs");
});

test("a page on another site is checked against this workspace: names, what visitors may see, and what forms send", () => {
  const t = open(preset("news"));
  const check = (text: string) => t.do(banto, "check", { text }) as { ok: boolean; problems: string[]; notes?: string[] };
  const script = '<script src="https://workspace.example/banto.js" defer></script>';
  const list = (inner: string, more = "") => `<!doctype html><ul data-banto="news" ${more}>${inner}</ul>${script}`;
  assert.deepEqual(check(list("<template><li>{title} {publishAt|date}</li></template>", 'data-sort="-publishAt" data-limit="3"')), { ok: true, problems: [] });
  assert.match(check("<p>Hello</p>").problems[0]!, /Nothing here uses Banto/);
  // Without the script it can only be right with /draw, unless something is sent.
  const drawn = check('<ul data-banto="news"><template>{title}</template></ul>');
  assert.ok(drawn.ok && /right when.*\/draw.*Otherwise nothing shows/.test(drawn.notes!.join()));
  assert.match(check(list("<li>{title}</li>")).problems.join(), /<template>/);
  assert.match(check(list("<template>{headline}</template>")).problems.join(), /news has no field headline/);
  assert.match(check(list("<template>{title}</template>", "data-where=\"nope == 'x'\"")).problems.join(), /nope/);
  assert.match(check(`<ul data-banto="inquiries"><template>{name}</template></ul>${script}`).problems.join(), /cannot read inquiries/);
  const fields = Object.entries(t.workspace.blueprint.collections.inquiries!.fields).filter(([, f]) => f.required).map(([n]) => `<input name="${n}">`).join("");
  assert.deepEqual(check(`<form data-banto-create="inquiries">${fields}</form>${script}`).problems, []);
  assert.match(check(`<form data-banto-create="inquiries">${fields}<input name="fax"></form>${script}`).problems.join(), /takes no "fax"/);
  assert.match(check(`<form data-banto-create="inquiries">${fields}</form>`).problems.join(), /does not load banto\.js/);
  assert.match(check(`<form data-banto-create="inquiries"></form>${script}`).problems.join(), /requires/);
  assert.match(check(`<form data-banto-create="news">${fields}</form>${script}`).problems.join(), /may not create in news/);
  assert.match(check(`<form data-banto-run="vanish"></form>${script}`).problems.join(), /no such action/);
  // The pages of the workspace itself hear the same.
  assert.match(t.do(banto, "plan", { patch: { plugins: { site: { pages: { "/x": { html: "<form data-banto-run='vanish'></form>" } } } } } }).notes.join(), /\/x: the form names vanish/);
  assert.equal(t.do(banto, "guide").topics.site, "site");
  assert.match(t.do(banto, "guide", { topic: "import" }).guide, /^# Bring records in/);
  refuses("not_found", () => t.do(banto, "guide", { topic: "x" }));
});

test("the guide's key for a form sends that form and nothing else, and visitors cannot go around it", async () => {
  const t = open({ name: "x", collections: { inquiries: { fields: { name: { type: "text" }, text: { type: "text" }, state: { type: "text", default: "new" } } }, news: { fields: { title: { type: "text" } } } } });
  const role = /`("contact_form": .*)`\. All visitors/.exec(t.do(banto, "guide", { topic: "site" }).guide)![1]!;
  t.do(owner, "apply", { patch: { roles: JSON.parse(`{${role}}`) } });
  t.do(owner, "save_member", { id: "form", name: "Form", role: "contact_form", kind: "agent" });
  const { key } = t.workspace.people.newKey("form", "server of the site", "all", null);
  const send = async (op: string, body: Data, as?: string) =>
    (await handle(new Request(`${site}/api/${op}`, { method: "POST", headers: { "Content-Type": "application/json", ...(as ? { Authorization: `Bearer ${as}` } : {}) }, body: JSON.stringify(body) }), { workspace: t.workspace, blobs: null })).status;
  const data = { name: "Tanaka", text: "Hello" };
  assert.equal(await send("create", { collection: "inquiries", data }, key), 200);
  assert.equal(await send("create", { collection: "inquiries", data }), 401);
  assert.equal(await send("create", { collection: "inquiries", data: { ...data, state: "done" } }, key), 403);
  for (const [op, body] of [["find", { collection: "inquiries" }], ["create", { collection: "news", data: { title: "x" } }], ["blueprint", {}], ["members", {}]] as const)
    assert.ok([403, 404].includes(await send(op, body, key)), op);
  assert.deepEqual(t.do({ id: "form", name: "Form", role: "contact_form", kind: "agent" }, "changes").changes, [], "nothing of what was done");
});

const shop = () => {
  const t = open({
    name: "Tools", timezone: "Asia/Tokyo",
    collections: {
      makers: { fields: { name: { type: "text" }, phone: { type: "text" } } },
      tags: { fields: { name: { type: "text" } } },
      tools: { sort: "code", fields: {
        code: { type: "text", unique: true }, name: { type: "text" }, note: { type: "markdown" }, price: { type: "number" },
        state: { type: "select", options: ["on", "off"], labels: { on: "In stock", off: "Sold out" } },
        colours: { type: "select", options: ["r", "g"], labels: { r: "Red", g: "Green" }, multiple: true },
        photos: { type: "file", multiple: true }, maker: { type: "ref", to: "makers" }, tags: { type: "ref", to: "tags", multiple: true },
        sizes: { type: "list", fields: { size: { type: "text" }, price: { type: "number" }, kind: { type: "select", options: ["s"], labels: { s: "Small" } } } },
      } },
    },
    plugins: { site: {} },
    roles: { public: { can: { tools: "read", tags: "read", makers: { read: { fields: ["name"] } } } } },
  });
  const make = (collection: string, data: Data) => t.do(owner, "create", { collection, data }).record.id as string;
  const [maker, a, b] = [make("makers", { name: "Oak", phone: "1" }), make("tags", { name: "new" }), make("tags", { name: "<b>" })];
  const saw = make("tools", { code: "s1", name: "Saw", note: "**Sharp**\n\n![x](/files/file_z)", price: 0, state: "on", colours: ["r", "g"], maker, tags: [a, b], sizes: [{ size: "10 cm", price: 1200, kind: "s" }, { size: "20 cm" }] });
  make("tools", { code: "s2", name: "Axe", price: 900, state: "off" });
  return { t, saw };
};
const draw = async (t: ReturnType<typeof open>, html: string, path = "") => {
  const res = await handle(new Request(`${site}/draw${path}`, { method: "POST", body: html }), { workspace: t.workspace, blobs: null });
  return { status: res.status, headers: res.headers, text: await res.text() };
};

test("inside one record: what repeats, what is empty, and the words of an option", async () => {
  const { t } = shop();
  const html = `<table data-if="sizes"><tr data-each="sizes"><td>{item.size}</td><td data-if="item.price">{item.price|number}</td><td data-if="!item.price">ask</td><td>{item.kind|label} {name}</td></tr></table>`
    + `<i data-each="tags">{item.name},</i><b data-each="colours">{item|label};</b><u>{state|label}/{state}/{colours|label}</u><s data-if="!sizes">one size</s><em>{maker.name}{maker.phone}</em><p data-if="!price">free</p>`;
  const saw = '<table><tr><td>10 cm</td><td>1,200</td><td>Small Saw</td></tr><tr><td>20 cm</td><td>ask</td><td> Saw</td></tr></table>'
    + '<i>new,</i><i>&#60;b&#62;,</i><b>Red;</b><b>Green;</b><u>In stock/on/Red, Green</u><em>Oak</em><p>free</p>';
  const axe = "<u>Sold out/off/</u><s>one size</s><em></em>";
  assert.equal((await draw(t, `<main data-banto="tools"><template>${html}</template></main>`)).text, `<main>${saw}${axe}</main>`);
  // A page about one record, by a field of it, and one of the workspace's own.
  assert.equal((await draw(t, html, "/tools/code/s1")).text, saw);
  t.do(owner, "apply", { patch: { plugins: { site: { pages: { "/t/{code}": { of: "tools", html } } } } } });
  assert.ok((await visit(t, "/t/s1")).text.includes(saw) && (await visit(t, "/t/s2")).text.includes(axe));
});

test("mistakes in what repeats show before publishing", () => {
  const { t } = shop();
  const plan = (html: string) => t.do(owner, "plan", { patch: { plugins: { site: { pages: { "/": { html: `<ul data-banto="tools"><template>${html}</template></ul>` } } } } } }) as { notes?: string[] };
  const bad = (html: string) => (refuses("invalid", () => plan(html)).details as { message: string }[]).map((d) => d.message).join();
  assert.match(bad(`<li data-each="name">{item}</li>`), /holds several/);
  assert.match(bad(`<li data-each="sizes">{item.weight}</li>`), /there is no weight in one of sizes/);
  assert.match(bad(`<li data-each="tags">{item.nome}</li>`), /there is no nome/);
  assert.match(bad(`<li>{sizes.weight}</li>`), /no weight in sizes/);
  assert.match(bad(`<li data-if="!prise">x</li>`), /no field prise/);
  assert.match(bad(`<li>{item}</li>`), /no field item/);
  assert.match(plan(`<img src="{photos|file}">`).notes!.join(), /photos of tools holds several.*data-each="photos"/);
  assert.ok(!plan(`<div data-if="photos"><img data-each="photos" src="{item|file}"></div>{colours|label}`).notes);
  // The browser has to be told what to read along; a server that draws knows.
  const elsewhere = '<div data-banto="tools"><template>{maker.name}<i data-each="tags">{item.name}</i></template></div><script src="https://workspace.example/banto.js"></script>';
  assert.match(t.do(banto, "check", { text: elsewhere }).problems.join(), /data-expand="maker,tags"/);
  assert.deepEqual(t.do(banto, "check", { text: "<h1>{name}</h1>", of: "tools" }).problems, []);
  assert.match(t.do(banto, "check", { text: "<h1>{nam}</h1>", of: "tools" }).problems.join(), /no field nam/);
});

test("a site with a server of its own gets its HTML back with the data in, and nothing else in it changes", async () => {
  const { t, saw } = shop();
  const frame = (list: string) => `<!DOCTYPE html>\n<html lang='en'><head><title>A &amp; B</title><script>let a = {name: 1}</script></head><body class=x onclick="go({name})">\n<svg viewBox="0 0 1 1"><path d="M0"/><linearGradient id=a /><path d='M1' /></svg><a href=/news/>News</a>${list}<br/><p>{name} {"a":1}</p></body></html>\n`;
  assert.equal((await draw(t, frame(""))).text, frame(""), "without marks it comes back as it was");
  const list = (inner: string) => `<ul class="l"${inner}</ul>`;
  const drawn = await draw(t, frame(list(` data-banto="tools" data-where="state == 'on'"><template><li><a href="/tools/{code}">{name}</a><div data-html="note"></div></li></template><li data-empty>None</li>`)));
  assert.equal(drawn.text, frame(list(`><li><a href="/tools/s1">Saw</a><div><p><strong>Sharp</strong></p>\n<p><img src="${site}/files/file_z" alt="x" loading="lazy"></p>\n</div></li>`)));
  assert.match(drawn.headers.get("Content-Security-Policy")!, /^sandbox/, "whoever posts HTML here cannot act as the workspace");
  // The record by its id, a value in the address of the page, and a file with the address of the workspace.
  assert.equal((await draw(t, `<title>{name}</title>`, `/tools/id/${saw}`)).text, "<title>Saw</title>");
  assert.equal((await draw(t, `<b data-banto="tools" data-id="?id"><template>{name}</template></b>`, `?id=${saw}`)).text, "<b>Saw</b>");
  assert.equal((await draw(t, "{name|file}", "/tools/code/s2")).text, `${site}/files/Axe`);
  // What visitors cannot see is not there, and a value cannot become part of a condition.
  assert.equal((await draw(t, "{phone}", "/makers/phone/1")).status, 404);
  assert.equal((await draw(t, "x", `/tools/code/${encodeURIComponent("' or 1 == 1 or '")}`)).status, 404);
  assert.equal((await draw(t, "x", "/nothing/id/1")).status, 404);
  // Whatever stands in the page, it is drawn or refused, never broken.
  const nest = "<div>".repeat(60_000) + "{name}" + "</div>".repeat(60_000);
  assert.equal((await draw(t, nest, "/tools/code/s1")).text, nest.replace("{name}", "Saw"));
  assert.equal((await draw(t, '<b data-banto="tools"><template>{tags.0.name} {sizes.0.kind|label}</template></b>', "")).text, "<b>new Small </b>");
  assert.equal((await draw(t, "x".repeat(2_000_001))).status, 413);
});

test("a short day, and what several have, with commas between", async () => {
  const { t } = shop();
  const list = (inner: string) => `<ul data-banto="tools" data-where="code == 's1'"><template>${inner}</template></ul>`;
  t.do(owner, "check", { text: list("{tags.name}") });
  const names = (await draw(t, list(`<b data-each="tags">{item.name}|</b>`))).text.replace(/<[^>]+>/g, "").split("|").filter(Boolean);
  assert.ok(names.length > 1);
  assert.equal((await draw(t, list("{tags.name}"))).text.replace(/<[^>]+>/g, ""), names.join(", "));
  assert.match((await draw(t, list("{createdAt|day}"))).text, /<ul>(Dec 23|23 Dec|12月23日)/);
});

test("loops in loops do not make a page without end", async () => {
  const { t } = shop();
  t.do(owner, "create", { collection: "tools", data: { code: "z", sizes: Array.from({ length: 100 }, () => ({ size: "x".repeat(50) })) } });
  const deep = (n: number): string => (n ? `<p data-each="sizes">${deep(n - 1)}</p>` : "{item.size}");
  const started = performance.now();
  assert.ok((await draw(t, deep(8), "/tools/code/z")).text.length < 10_000_000);
  assert.ok(performance.now() - started < 3000);
});

test("the guide's server for a site made with other tools works as written", async () => {
  const t = open({ name: "x", collections: { news: { fields: { slug: { type: "text", unique: true }, title: { type: "text" } } } }, plugins: { site: {} }, roles: { public: { can: { news: "read" } } } });
  t.do(owner, "create", { collection: "news", data: { slug: "opening", title: "We open" } });
  const code = /```js\n([\s\S]+?)```/.exec(t.do(banto, "guide", { topic: "site" }).guide)![1]!;
  const server = (await import(`data:text/javascript,${encodeURIComponent(code)}`)).default;
  const files: Record<string, string> = { "/": '<ul data-banto="news"><template><li>{title}</li></template></ul>', "/news/record": "<title>{title}</title>" };
  let up = true;
  const env = {
    ASSETS: { fetch: async (url: URL) => (files[url.pathname] ? new Response(files[url.pathname], { headers: { "Content-Type": "text/html" } }) : new Response("", { status: 404 })) },
    BANTO: { fetch: async (url: string, init: RequestInit) => { if (!up) throw new Error("down"); return handle(new Request(url, init), { workspace: t.workspace, blobs: null }); } },
  };
  const get = async (path: string) => { const res = await server.fetch(new Request(`https://my-site.example${path}`), env); return `${res.status} ${await res.text()}`; };
  assert.equal(await get("/"), "200 <ul><li>We open</li></ul>");
  assert.equal(await get("/news/opening?x=1"), "200 <title>We open</title>");
  assert.match(await get("/news/none"), /^404/);
  up = false;
  assert.equal(await get("/"), `200 ${files["/"]}`);
});

test("a list without an answer never says that nothing is there", async () => {
  const t = open({ name: "x", collections: { posts: { fields: { no: { type: "number" }, text: { type: "text" } } }, hidden: { fields: { a: { type: "text" } } } }, plugins: { site: { pages: {
    "/": { html: '<ul data-banto="posts" data-where="text == \'none\'"><template>{text}</template><li data-empty>Nothing</li></ul>' }, "/n/{no}": { of: "posts", html: "<b>{text}</b>" },
  } } }, roles: { public: { can: { posts: "read" } } } });
  t.do(owner, "create", { collection: "posts", data: { no: 12, text: "a" } });
  assert.match((await visit(t, "/n/12")).text, /<b>a<\/b>/);
  for (const other of ["/n/012", "/n/13", "/n/x"]) assert.equal((await visit(t, other)).status, 404);
  assert.match((await visit(t, "/")).text, /Nothing/);
  const list = '<ul data-banto="posts" data-where="text == \'none\'"><template>{text}</template><li data-empty>Nothing</li></ul>';
  // Grown to 100,000 records, where every such list reads them all.
  t.db.all("WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM k WHERE i<100000) INSERT INTO c_posts SELECT 'p'||i, version, created_at, created_by, updated_at, updated_by, deleted_at, data FROM c_posts, k");
  t.advance(61_000);
  // As if this computer were slower.
  t.workspace.db.cost = () => 0.1;
  const started = performance.now();
  const many = await draw(t, list.repeat(60));
  assert.equal(many.status, 413);
  assert.match(many.text, /One page asks for more/);
  assert.ok(performance.now() - started < 6000);
  t.workspace.db.cost = () => 0.0001;
  assert.equal((await draw(t, '<i data-banto="posts" data-limit="1"><template>{text}</template></i>'.repeat(40))).status, 200, "what stops after a page is quick, however many there are");
  assert.equal((await draw(t, '<i data-banto="hidden"><template>{a}</template></i>')).status, 422);
  assert.equal((await draw(t, '<i data-banto="posts" data-where="nope == 1"><template>{text}</template></i>')).status, 422);
  // When all visitors together have asked for too much.
  t.workspace.db.cost = () => 0.1;
  let busy = await draw(t, list);
  for (let i = 0; i < 400 && busy.status === 200; i++) busy = await draw(t, list);
  assert.equal(busy.status, 429);
  assert.equal(busy.headers.get("Retry-After"), "60");
  const page = await visit(t, "/");
  assert.equal(page.status, 503);
  assert.equal(page.headers.get("Cache-Control"), "no-store");
  assert.ok(!page.text.includes("Nothing"));
  t.advance(61_000);
  assert.equal((await visit(t, "/")).status, 200);
});

/** A site with 5 notices, two to a page. */
function going(more = "<li data-more-row><a data-more>More</a></li>") {
  const t = open({ name: "x", collections: { posts: { sort: "no", fields: { no: { type: "number" }, slug: { type: "text", unique: true }, open: { type: "boolean", default: true } } } }, plugins: { site: { pages: {
    "/": { html: `<ul id="all" data-banto="posts" data-limit="2"><li>head</li><template><li>{no}</li></template>${more}<li data-empty>None</li></ul><ol data-banto="posts" data-sort="-no" data-limit="3"><template><li>{no}</li></template><a data-more href="/old">Go on</a></ol>` },
    "/p/{slug}": { of: "posts", html: "<b>{no}</b>" },
  } } }, roles: { public: { can: { posts: { read: { where: "open" } } } } } } as Data);
  t.do(owner, "create", { collection: "posts", records: [1, 2, 3, 4, 5].map((no) => ({ no, slug: `s${no}` })) });
  return t;
}
const items = (html: string, tag: string) => [...new RegExp(`<${tag}.*?</${tag}>`, "s").exec(html)![0].matchAll(/<li>(\d)<\/li>/g)].map((m) => Number(m[1]));
const further = (html: string, n: number) => ([...html.matchAll(/<a data-more[^>]* href="([^"]*)"/g)][n]?.[1] ?? "").replace(/&#38;/g, "&");

test("a list goes on with a link, without a script, each list for itself", async () => {
  const t = going();
  const first = (await visit(t, "/?utm_source=x&a=1")).text;
  assert.deepEqual([items(first, "ul"), items(first, "ol")], [[1, 2], [5, 4, 3]]);
  assert.match(first, /<ul id="all" data-list="more"><li>head<\/li><!--records--><li>1<\/li><li>2<\/li><li data-more-row><a data-more href="\?a=1&#38;more=[\w-]+/);
  assert.match(first, /<script src="\/banto\.js" defer>/);
  assert.ok(further(first, 0).endsWith("#all") && !first.includes("utm_") && !first.includes("/old"));
  const second = (await visit(t, `/${further(first, 0)}`)).text;
  assert.deepEqual([items(second, "ul"), items(second, "ol")], [[3, 4], [5, 4, 3]]);
  // The other list goes on, and this one stays where it is.
  const both = (await visit(t, `/${further(second, 1)}`)).text;
  assert.deepEqual([items(both, "ul"), items(both, "ol")], [[3, 4], [2, 1]]);
  const third = (await visit(t, `/${further(second, 0)}`)).text;
  assert.deepEqual(items(third, "ul"), [5]);
  assert.ok(!third.includes("data-more-row"), "nothing follows, so there is no link");
  assert.deepEqual(items((await visit(t, "/?more=nonsense")).text, "ul"), [1, 2], "a link that no longer fits begins again");
  const html = '<p data-banto="posts" data-limit="4"><template>{no}</template><a data-more>More</a></p>';
  const drawn = await draw(t, html);
  assert.match(drawn.text, /^<p data-list="more"><!--records-->1234<a data-more href="\?more=[\w-]+">More<\/a><\/p>$/);
  assert.equal((await draw(t, html, further(drawn.text, 0))).text, '<p data-list="more"><!--records-->5</p>');
  for (const [wrong, says] of [["<button data-more>x</button>", /write it on a link/], ["", null]] as const) {
    const page = { html: `<ul data-banto="posts"><template><i data-banto="posts"><template>{no}</template>${wrong ? "" : "<a data-more>x</a>"}</i></template>${wrong}</ul>` };
    const e = refuses("invalid", () => t.do(owner, "plan", { patch: { plugins: { site: { pages: { "/w": page } } } } }));
    assert.match(JSON.stringify(e.details ?? e.message), says ?? /inside another cannot go on/);
  }
});

test("an earlier address leads to the record as it is now, and only to what visitors may see", async () => {
  const t = going();
  const id = (no: number) => t.do(owner, "find", { collection: "posts", where: `no == ${no}` }).records[0].id as string;
  const to = async (path: string) => { const r = await visit(t, path); return `${r.status} ${r.headers.get("Location") ?? ""}`.trim(); };
  const set = (no: number, data: Data) => t.do(owner, "update", { collection: "posts", id: id(no), data });
  set(1, { slug: "zwei drei" });
  set(1, { slug: "last" });
  assert.equal(await to("/p/s1"), "301 /p/last");
  assert.equal(await to("/p/zwei%20drei?a=1"), "301 /p/last?a=1", "in one step, whatever it was in between");
  assert.equal(await to("/p/never"), "404");
  const answer = await draw(t, "<b>{no}</b>", "/posts/slug/s1");
  assert.deepEqual([answer.status, answer.headers.get("Banto-Moved")], [404, "last"]);
  set(1, { slug: "冬" });
  assert.equal(await to("/p/s1"), `301 /p/${encodeURIComponent("冬")}`);
  assert.equal((await draw(t, "", "/posts/slug/s1")).headers.get("Banto-Moved"), encodeURIComponent("冬"));
  // Whoever has the address now is shown.
  set(2, { slug: "s1" });
  assert.match((await visit(t, "/p/s1")).text, /<b>2<\/b>/);
  // What is hidden or gone says nothing, not even that it was there.
  set(3, { slug: "secret", open: false });
  assert.equal(await to("/p/s3"), "404");
  assert.equal((await draw(t, "", "/posts/slug/s3")).headers.get("Banto-Moved"), null);
  // What it was called as a draft does not come out later, but what it was called in public still counts when it was renamed as a draft.
  const draft = t.do(owner, "create", { collection: "posts", data: { no: 7, slug: "working-title", open: false } }).record.id;
  for (const data of [{ slug: "public" }, { open: true }, { open: false }, { slug: "final" }, { open: true }]) t.do(owner, "update", { collection: "posts", id: draft, data });
  assert.equal(await to("/p/working-title"), "404");
  assert.equal(await to("/p/public"), "301 /p/final");
  // A slash in a value belongs to the value.
  t.do(owner, "update", { collection: "posts", id: draft, data: { slug: "a/b" } });
  assert.match((await visit(t, "/p/a%2Fb")).text, /<b>7<\/b>/);
  assert.equal(await to("/p/final"), "301 /p/a%2Fb");
  assert.equal(await to("/p/a%2Fb/"), "301 /p/a%2Fb");
  assert.equal(await to("/p/a/b"), "404");
  assert.match((await visit(t, "/sitemap.xml")).text, /\/p\/a%2Fb</);
  set(4, { slug: "gone" });
  t.do(owner, "delete", { collection: "posts", id: id(4) });
  assert.equal(await to("/p/s4"), "404");
  // Taken back, the old address is the right one again.
  const { change: tx } = set(5, { slug: "typo" });
  t.do(owner, "undo", { change: tx });
  assert.equal(await to("/p/typo"), "301 /p/s5");
  assert.match((await visit(t, "/p/s5")).text, /<b>5<\/b>/);
  // Fields that no address goes by keep their past to themselves.
  assert.equal(t.workspace.former({ id: "public", name: "", role: "public", kind: "public" }, "posts", "no", "1"), null);
  t.do(owner, "apply", { patch: { plugins: { site: null } } });
  assert.equal(t.db.all("SELECT 1 FROM sqlite_master WHERE name LIKE 'i!_journal%' ESCAPE '!'").length, 0);
});

test("pages for everyone are drawn once, and any change makes them new", async () => {
  const t = going();
  const { url, stop } = await serve({ workspace: t.workspace, blobs: null as never }, { every: 1e9 });
  try {
    let drawn = 0;
    const { db } = t.workspace;
    const all = db.all;
    db.all = (sql, ...p) => (/FROM "?c_posts/.test(sql) && drawn++, all(sql, ...p));
    const get = async (path: string, headers: Record<string, string> = {}, method = "GET") => {
      const before = drawn;
      const r = await fetch(url + path, { headers, method, redirect: "manual" });
      return { status: r.status, text: await r.text(), etag: r.headers.get("ETag")!, asked: drawn > before };
    };
    const first = await get("/");
    assert.ok(first.asked);
    for (const path of ["/", "/?utm_source=a&fbclid=1"]) {
      const again = await get(path);
      assert.deepEqual([again.asked, again.text], [false, first.text]);
    }
    assert.deepEqual([(await get("/", { "If-None-Match": first.etag })).status, (await get("/", {}, "HEAD")).text], [304, ""]);
    assert.ok((await get("/?x=1")).asked, "another address is another page");
    assert.ok((await get("/", { "Cache-Control": "no-cache" })).asked);
    assert.ok((await get("/", { Authorization: "Bearer x" })).asked);
    for (const path of ["/p/never", "/api/find?collection=posts"]) assert.ok((await get(path)).asked && (await get(path)).asked, `${path} is asked each time`);
    t.do(owner, "delete", { collection: "posts", id: t.do(owner, "find", { collection: "posts" }).records[0].id });
    assert.deepEqual(items((await get("/")).text, "ul"), [2, 3]);
    t.do(owner, "apply", { patch: { plugins: { site: { pages: { "/": { html: "new" } } } } } });
    assert.match((await get("/")).text, /new/);
  } finally {
    await stop();
  }
});
