import assert from "node:assert/strict";
import { test } from "node:test";
import { handle } from "../src/http.ts";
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
  assert.ok(t.do(banto, "apply", { patch: { plugins: { site: { pages: { "/": { ask: null } } } } } }).asked);
  assert.ok(!t.do(banto, "apply", { patch: { plugins: { site: { pages: { "/about": { html: "b" } } } } } }).asked);
  assert.equal(t.do(banto, "blueprint", { path: "plugins.site.pages./about" }).value.html, "b");
});

test("files: pictures in published text are public; unused ones go after 7 days", () => {
  const t = open(preset("news"));
  const add = (id: string, by = owner) => t.workspace.addFile(by, { id, name: `${id}.png`, type: "image/png", size: 3 });
  ["file_a", "file_b", "file_c", "file_d", "file_e"].forEach((id) => add(id));
  const id = write(t, { title: "a", body: "![写真](/files/file_a)", image: "file_b" });
  t.do(owner, "apply", { patch: { plugins: { site: { pages: { "/": { html: "<img src='/files/file_c'>" } } } } } });
  const visitor = { id: "public", name: "", role: "public", kind: "public" as const };
  refuses("not_found", () => t.workspace.file(visitor, "file_a"));
  t.do(owner, "publish", { id });
  for (const f of ["file_a", "file_b", "file_c"]) assert.equal(t.workspace.file(visitor, f).id, f);
  const writer = t.member("w", "writer");
  t.do(writer, "create", { collection: "news", data: { title: "x", body: "/files/file_d" } });
  refuses("not_found", () => t.workspace.file(writer, "file_d"));
  t.do(owner, "delete", { collection: "news", id });
  assert.ok(t.workspace.nextWake()! > t.clock.now.getTime());
  const gone = () => t.workspace.goneFiles().map((f) => f.id);
  t.advance(8 * 86_400_000);
  t.workspace.tick();
  assert.deepEqual(gone(), ["file_e"], "never used");
  t.advance(84 * 86_400_000);
  t.workspace.tick();
  assert.deepEqual(gone().sort(), ["file_a", "file_b", "file_e"], "90 days after their record was deleted; a page and a text that only mentions one keep theirs");
});

test("a page on another site is checked against this workspace: names, what visitors may see, and what forms send", () => {
  const t = open(preset("news"));
  const check = (text: string) => t.do(banto, "check", { text }) as { ok: boolean; problems: string[] };
  const script = '<script src="https://workspace.example/banto.js" defer></script>';
  const list = (inner: string, more = "") => `<!doctype html><ul data-banto="news" ${more}>${inner}</ul>${script}`;
  assert.deepEqual(check(list("<template><li>{title} {publishAt|date}</li></template>", 'data-sort="-publishAt" data-limit="3"')), { ok: true, problems: [] });
  assert.match(check("<p>Hello</p>").problems[0]!, /Nothing here uses Banto/);
  assert.match(check('<ul data-banto="news"><template>{title}</template></ul>').problems.join(), /does not load banto\.js/);
  assert.match(check(list("<li>{title}</li>")).problems.join(), /<template>/);
  assert.match(check(list("<template>{headline}</template>")).problems.join(), /news has no field headline/);
  assert.match(check(list("<template>{title}</template>", "data-where=\"nope == 'x'\"")).problems.join(), /nope/);
  assert.match(check(`<ul data-banto="inquiries"><template>{name}</template></ul>${script}`).problems.join(), /cannot read inquiries/);
  const fields = Object.entries(t.workspace.blueprint.collections.inquiries!.fields).filter(([, f]) => f.required).map(([n]) => `<input name="${n}">`).join("");
  assert.deepEqual(check(`<form data-banto-create="inquiries">${fields}</form>${script}`).problems, []);
  assert.match(check(`<form data-banto-create="inquiries">${fields}<input name="fax"></form>${script}`).problems.join(), /takes no "fax"/);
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
  const { key } = t.workspace.newKey("form", "server of the site", "all", null);
  const send = async (op: string, body: Data, as?: string) =>
    (await handle(new Request(`${site}/api/${op}`, { method: "POST", headers: { "Content-Type": "application/json", ...(as ? { Authorization: `Bearer ${as}` } : {}) }, body: JSON.stringify(body) }), { workspace: t.workspace, blobs: null })).status;
  const data = { name: "Tanaka", text: "Hello" };
  assert.equal(await send("create", { collection: "inquiries", data }, key), 200);
  assert.equal(await send("create", { collection: "inquiries", data }), 401);
  assert.equal(await send("create", { collection: "inquiries", data: { ...data, state: "done" } }, key), 403);
  for (const [op, body] of [["find", { collection: "inquiries" }], ["create", { collection: "news", data: { title: "x" } }], ["blueprint", {}], ["journal", {}], ["members", {}]] as const)
    assert.ok([403, 404].includes(await send(op, body, key)), op);
});
