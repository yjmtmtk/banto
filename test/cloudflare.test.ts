import assert from "node:assert/strict";
import { createECDH, createHmac } from "node:crypto";
import { test } from "node:test";
import type { Data } from "../src/types.ts";
import { fileURLToPath } from "node:url";
import iconv from "iconv-lite";
import { convertV4MiniflareOptions, Miniflare, Response as Reply } from "miniflare";
import { bundled } from "./worker.ts";
import { device, open, owner, preset } from "./helpers.ts";

test("the same workspace runs on workerd, the Cloudflare runtime", async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    ...(await bundled(fileURLToPath(new URL("../src/cloudflare.ts", import.meta.url)))), compatibilityDate: "2026-12-01", compatibilityFlags: ["nodejs_compat"],
    durableObjects: { WORKSPACE: { className: "ObantoWorkspace", useSQLite: true } }, r2Buckets: ["FILES"], bindings: { OBANTO_SETUP: "0123456789abcdef-setup" },
  }));
  try {
    const url = "http://workspace.example";
    const post = async (op: string, body: unknown, key?: string) => {
      const res = await mf.dispatchFetch(`${url}/api/${op}`, { method: "POST", headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify(body) });
      return { status: res.status, body: (await res.json()) as any };
    };
    assert.equal((await post("open", {}, "wrong")).status, 401);
    const keys = (await post("open", {}, "0123456789abcdef-setup")).body;
    assert.equal((await post("open", {}, "0123456789abcdef-setup")).status, 409);
    const applied = await post("apply", { blueprint: preset("booking") }, keys.owner);
    assert.equal(applied.body.revision, 1, JSON.stringify(applied.body));
    const session = (await post("create", { collection: "sessions", data: { title: "a", startsAt: "2099-01-01", capacity: 5, price: 3000 } }, keys.banto)).body.record.id;
    const results = await Promise.all(Array.from({ length: 9 }, (_, i) => post("book", { session, name: `客${i}`, seats: 1 })));
    assert.equal(results.filter((r) => r.status === 200).length, 5, "up to capacity, even all at once");
    assert.equal((await post("find", { collection: "sessions", where: "left == 0" }, keys.banto)).body.records.length, 1);
    assert.equal((await post("find", { collection: "sessions", where: "title == null and left == 0" }, keys.banto)).body.records.length, 0);
    const booking = (await post("find", { collection: "bookings", sort: "name" }, keys.banto)).body.records[0].id;
    await post("delete", { collection: "bookings", id: booking }, keys.banto);
    const asked = (await post("purge", { collection: "bookings", id: booking }, keys.banto)).body.change;
    const at = async (path: string, body: unknown) => (await (await mf.dispatchFetch(url + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json()) as any;
    const phone = device(url);
    const invite = keys.join.split("#")[1];
    await at("/join", { key: invite, passkey: phone.create((await at("/join", { key: invite })).challenge) });
    const done = { body: await at(`/ask/${asked}`, { answer: "approve", passkey: phone.get((await at(`/ask/${asked}`, {})).challenges.approve) }) };
    assert.equal(done.body.state, "done");
    assert.match(keys.join, /^http:\/\/workspace\.example\/join#obnt_/);
    const renamed = await post("apply", { rename: { "bookings.note": "memo" }, patch: { actions: { book: { steps: [{ create: "bookings", as: "booking", set: { session: "=input.session", name: "=input.name", seats: "=input.seats" } }] } }, roles: { staff: { can: { bookings: { update: { fields: ["name"] } } } } } } }, keys.owner);
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    const file = await mf.dispatchFetch(`${url}/api/files?name=a.png`, { method: "POST", headers: { "Content-Type": "image/png", Authorization: `Bearer ${keys.banto}` }, body: "png" });
    const id = ((await file.json()) as any).file.id;
    assert.equal(await (await mf.dispatchFetch(`${url}/files/${id}`, { headers: { Authorization: `Bearer ${keys.owner}` } })).text(), "png");
    // Links find their record, and a month that is missing is made.
    await post("apply", { patch: { collections: {
      prices: { fields: { kind: { type: "text" }, since: { type: "date" }, price: { type: "number" } } },
      months: { lock: { when: "sent == true", with: ["sales.month"] }, fields: { sent: { type: "boolean" }, month: { type: "text" }, total: { type: "rollup", from: "sales", via: "month", op: "sum", field: "amount" } } },
      sales: { fields: { kind: { type: "text" }, day: { type: "date" }, price: { type: "ref", to: "prices", match: "kind == this.kind and since <= this.day", sort: "-since" }, amount: { type: "formula", expr: "price.price" }, month: { type: "ref", to: "months", match: "month == month(this.day)", make: true } } },
    } } }, keys.owner);
    const sale = (await post("create", { collection: "sales", records: Array.from({ length: 60 }, (_, i) => ({ kind: "a", day: `2027-0${1 + (i % 2)}-10` })) }, keys.banto)).body.ids[0];
    await post("create", { collection: "prices", records: [{ kind: "a", since: "2026-01-01", price: 1 }, { kind: "a", since: "2027-02-01", price: 2 }] }, keys.banto);
    assert.deepEqual((await post("find", { collection: "months", sort: "month" }, keys.banto)).body.records.map((r: any) => r.total), [30, 60]);
    assert.equal((await post("get", { collection: "sales", id: sale }, keys.banto)).body.record.version, 2);
    // Somebody with several roles sees in each record what one of them shows, and hears what goes to a group they are in.
    await post("apply", { patch: { roles: { early: { can: { sales: { read: { where: "day < '2027-02-01'", fields: ["kind", "day"] } } } }, kinds: { can: { sales: { read: { fields: ["kind"] } } } } }, collections: { crews: { fields: { who: { type: "member", multiple: true } } } }, actions: { call_crew: { on: "crews", steps: [{ tell: "early", title: "Hello" }] } } } }, keys.owner);
    await post("save_member", { id: "ann", name: "Ann", roles: ["kinds", "early"] }, keys.owner);
    const ann = (await post("issue_key", { member: "ann" }, keys.owner)).body.key;
    const seen = (await post("find", { collection: "sales", limit: 100 }, ann)).body.records;
    assert.deepEqual([seen.length, seen.filter((r: any) => "day" in r).length], [60, 30]);
    assert.equal((await post("find", { collection: "sales", where: "day == '2027-02-10'" }, ann)).body.records.length, 0);
    const crew = (await post("create", { collection: "crews", data: { who: ["ann", "owner"] } }, keys.owner)).body.record.id;
    assert.equal((await post("find", { collection: "crews", where: "has(who, 'ann')" }, keys.owner)).body.records.length, 1);
    assert.deepEqual((await post("call_crew", { id: crew }, keys.owner)).body.told.map((t: any) => t.member), ["ann"]);
    // Who read what is written down once a day, and too many are refused. A total does not count, a line that stands for one record does.
    await post("apply", { patch: { collections: { notes: { reads: { limit: 3, tell: 2 }, fields: { t: { type: "text" }, n: { type: "number" } } } }, roles: { kinds: { can: { notes: true } } } } }, keys.owner);
    await post("create", { collection: "notes", records: [1, 2, 3, 4].map((n) => ({ t: `t${n}`, n })) }, keys.owner);
    assert.equal((await post("find", { collection: "notes", limit: 2 }, ann)).body.records.length, 2);
    assert.equal((await post("summarize", { collection: "notes", measures: { n: "sum(n)" } }, ann)).body.rows[0].n, 10);
    assert.equal((await post("summarize", { collection: "notes", group: ["t"] }, ann)).status, 429);
    assert.equal((await post("find", { collection: "notes", limit: 2 }, ann)).status, 200);
    assert.deepEqual((await post("reads", { by: "ann" }, keys.owner)).body.days.map((d: any) => [d.records, d.stopped]), [[2, 1]]);
    assert.equal((await post("reads", { collection: "notes", day: (await post("reads", {}, keys.owner)).body.days[0].day }, keys.owner)).body.records.length, 2);
    // What is closed keeps what it shows.
    const january = (await post("find", { collection: "months", sort: "month" }, keys.banto)).body.records[0].id;
    await post("update", { collection: "months", id: january, data: { sent: true } }, keys.banto);
    assert.deepEqual((await post("create", { collection: "prices", data: { kind: "a", since: "2027-01-05", price: 9 } }, keys.banto)).body.stayed.map((s: any) => [s.collection, s.records]), [["sales", 30]]);
    assert.deepEqual((await post("find", { collection: "months", sort: "month" }, keys.banto)).body.records.map((r: any) => r.total), [30, 60]);
    assert.equal((await post("update", { collection: "sales", id: sale, data: { day: "2027-02-10" } }, keys.banto)).status, 409);
    // The index for search is made of the SQLite that comes with workerd.
    await post("apply", { patch: { collections: { articles: { fields: { title: { type: "text" }, body: { type: "markdown" } } } } } }, keys.owner);
    await post("create", { collection: "articles", records: [{ title: "a", body: "冬の温泉まつり" }, { title: "b", body: "花火" }] }, keys.banto);
    // However it is written. The same number is found with and without what stands between its digits.
    await post("apply", { patch: { collections: { guests: { similar: ["name", "phone"], fields: { name: { type: "text" }, phone: { type: "text" } } } } } }, keys.owner);
    await post("create", { collection: "guests", data: { name: "㈱ヤマダ 商店", phone: "03-1234-5678" } }, keys.banto);
    for (const search of ["ﾔﾏﾀﾞ商店", "やまだ", "0312345678"]) assert.equal((await post("find", { collection: "guests", search }, keys.banto)).body.records.length, 1, search);
    assert.deepEqual((await post("create", { collection: "guests", data: { name: "ﾔﾏﾀﾞ商店", phone: "0312345678" } }, keys.banto)).body.similar.map((s: any) => [s.title, s.same]), [["㈱ヤマダ 商店", ["name", "phone"]]]);
    const hit = (await post("find", { collection: "articles", search: "温泉" }, keys.banto)).body;
    assert.deepEqual(hit.records?.map((r: any) => r.title), ["a"], JSON.stringify(hit));
    // Trying prepared changes nests one transaction in another, which workerd must take back alone.
    const art = hit.records[0].id;
    assert.match((await post("get", { collection: "articles", id: art, html: true }, keys.banto)).body.record.body, /^<p>/);
    const { change: prepared } = (await post("prepare", { steps: [{ op: "update", collection: "articles", id: art, data: { title: "later" } }] }, keys.banto)).body as any;
    assert.equal((await post("get", { collection: "articles", id: art }, keys.banto)).body.record.title, "a");
    assert.equal((await post("changes", { change: prepared }, keys.banto)).body.steps[0].before.title, "a");
    const link = (await post("preview_link", { change: prepared }, keys.banto)).body;
    assert.match(await (await mf.dispatchFetch(link.url)).text(), /later/);
    await post("release", { change: prepared }, keys.banto);
    assert.equal((await post("get", { collection: "articles", id: art }, keys.banto)).body.record.title, "later");
    // For a site made elsewhere: a list by an index for a filter and its order, and an earlier address.
    const made = await post("apply", { patch: { collections: { goods: { index: [["kind", "-price"]], fields: { kind: { type: "text" }, slug: { type: "text", unique: true }, price: { type: "number" }, sizes: { type: "list", fields: { size: { type: "text" } } } } } }, roles: { public: { can: { goods: "read" } } } } }, keys.owner);
    assert.equal(made.status, 200, JSON.stringify(made.body));
    await post("create", { collection: "goods", records: [{ kind: "a", slug: "one", price: 1 }, { kind: "a", slug: "two", price: 2, sizes: [{ size: "S" }, { size: "M" }] }] }, keys.banto);
    const reads = async (query: string) => { const r = await mf.dispatchFetch(`${url}/api/${query}`); return { status: r.status, kept: r.headers.get("Cache-Control"), body: await r.json() as any }; };
    const list = await reads(`find?collection=goods&where=${encodeURIComponent("kind == 'a'")}&sort=-price`);
    assert.deepEqual([list.kept, list.body.records.map((r: any) => r.price)], ["public, max-age=15", [2, 1]]);
    await post("update", { collection: "goods", id: list.body.records[1].id, data: { slug: "first" } }, keys.banto);
    const moved = (await reads("get?collection=goods&field=slug&value=one")).body;
    assert.deepEqual([moved.moved, moved.record.slug], [true, "first"]);
    assert.equal((await reads("get?collection=goods&field=slug&value=none")).status, 404);
    // What waits for somebody, with who they are in a cookie.
    const waiting = async (body: unknown, Cookie = "") => mf.dispatchFetch(`${url}/notify`, { method: "POST", headers: { "Content-Type": "application/json", Origin: url, Cookie }, body: JSON.stringify(body) });
    const entered = await waiting({ enter: true, passkey: phone.get(((await (await waiting({})).json()) as any).enter) });
    assert.ok(Array.isArray(((await entered.json()) as any).waits));
    assert.ok(((await (await waiting({}, entered.headers.get("Set-Cookie")!.split(";")[0])).json()) as any).waits);
    // A cursor that holds what the reader may not see is sealed, by the crypto of workerd.
    await post("apply", { patch: { collections: { articles: { sort: "-body" } }, roles: { public: { can: { articles: { read: { fields: ["title"] } } } } } } }, keys.owner);
    const first = (await post("find", { collection: "articles", limit: 1 })).body as any;
    assert.doesNotMatch(Buffer.from(first.next, "base64url").toString(), /花火|温泉/);
    assert.notEqual((await post("find", { collection: "articles", limit: 1, cursor: first.next })).body.records[0].title, first.records[0].title);
    await post("apply", { patch: { collections: { stays: { fields: { kind: { type: "text" }, from: { type: "date" }, to: { type: "date" } }, noOverlap: [{ by: ["kind"], from: "from", to: "to", max: 2, message: "full" }] } } } }, keys.owner);
    for (const day of ["01", "02"]) await post("create", { collection: "stays", data: { kind: "a", from: `2027-05-${day}`, to: "2027-05-04" } }, keys.banto);
    assert.equal((await post("create", { collection: "stays", data: { kind: "a", from: "2027-05-03", to: "2027-05-04" } }, keys.banto)).body.error.code, "refused");
    assert.deepEqual((await post("free_time", { collection: "stays", by: { kind: "a" }, from: "2027-05-01", to: "2027-05-05" }, keys.banto)).body.free.map((f: any) => [f.from, f.left]), [["2027-05-01", 1], ["2027-05-04", 2]]);
    // Values of a field with several are kept by triggers.
    await post("apply", { patch: { collections: { articles: { fields: { marks: { type: "select", options: ["new", "hot"], multiple: true } } } } } }, keys.owner);
    await post("update", { collection: "articles", id: art, data: { marks: ["new", "hot"] } }, keys.banto);
    assert.equal((await post("update", { collection: "articles", id: art, data: { marks: ["hot"] } }, keys.banto)).status, 200);
    for (const [mark, count] of [["hot", 1], ["new", 0]]) assert.equal((await post("find", { collection: "articles", where: `has(marks, '${mark}')` }, keys.banto)).body.records.length, count);
    const shown = (await post("summarize", { collection: "articles", measures: { a: "max(round(94 * 8.25 / 100, 2))", b: "max(add('2026-12-31', 2, 'months'))", c: "max('' & round(7, 0))" } }, keys.banto)).body;
    assert.deepEqual(shown.rows, [{ a: 7.76, b: "2027-02-28", c: "7" }], JSON.stringify(shown));
    // More fields than a table or a row takes there, and values that are worked out from many of them.
    const wide = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`f${i}`, { type: "number" }]));
    const worked = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`s${i}`, { type: "formula", expr: `if(f${i} > 3, f${i} * 2, f${i + 1}) + round(f${i} / 3, 2) + f149` }]));
    assert.equal((await post("apply", { patch: { collections: { wide: { fields: { ...wide, ...worked } } } } }, keys.owner)).status, 200);
    await post("create", { collection: "wide", data: Object.fromEntries(Object.keys(wide).map((name, i) => [name, i])) }, keys.banto);
    const all = (await post("find", { collection: "wide", where: "f149 == 149 and s3 > 1", sort: "-f59,f148" }, keys.banto)).body;
    assert.deepEqual([all.records?.[0].f149, all.records?.[0].s3], [149, 154], JSON.stringify(all).slice(0, 500));
    const added = (await post("summarize", { collection: "wide", group: ["f148"], measures: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`m${i}`, `sum(s${i + 20})`])) }, keys.banto)).body;
    assert.equal(added.rows?.[0].m0, 195.67, JSON.stringify(added));
    // Large files go to R2 in parts and play from the middle.
    const film = new Uint8Array(16 * 1024 * 1024 + 5).map((_, i) => i % 251);
    const files = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
      mf.dispatchFetch(url + path, { method, headers: { Authorization: `Bearer ${keys.banto}`, ...headers }, ...(body === undefined ? {} : { body: body as string }) });
    const begun = (await (await files("POST", "/api/uploads", JSON.stringify({ name: "f.mp4", type: "video/mp4", size: film.length }), { "Content-Type": "application/json" })).json()) as any;
    for (const n of [2, 1]) {
      const sent = await files("PUT", `/api/uploads/${begun.upload}/${n}`, film.slice((n - 1) * begun.partSize, n * begun.partSize));
      assert.equal(sent.status, 200, await sent.text());
    }
    assert.equal((await files("POST", `/api/uploads/${begun.upload}`)).status, 200);
    const middle = await files("GET", `/files/${begun.upload}`, undefined, { Range: "bytes=16777210-16777219" });
    assert.deepEqual([middle.status, [...new Uint8Array(await middle.arrayBuffer())]], [206, [...film.slice(16777210, 16777220)]]);
    const { tables } = (await post("dump", {}, keys.owner)).body;
    assert.ok(tables.includes("c_bookings"));
    assert.equal((await mf.dispatchFetch(`${url}/ask/${asked}`)).status, 200);
  } finally {
    await mf.dispose();
  }
});

test("what runs by itself runs on workerd too", async () => {
  const pushed: { url: string; length: number; signed: boolean }[] = [];
  const mf = new Miniflare(convertV4MiniflareOptions({
    ...(await bundled(fileURLToPath(new URL("../src/cloudflare.ts", import.meta.url)))), compatibilityDate: "2026-12-01", compatibilityFlags: ["nodejs_compat"],
    durableObjects: { WORKSPACE: { className: "ObantoWorkspace", useSQLite: true } }, r2Buckets: ["FILES"], bindings: { OBANTO_SETUP: "0123456789abcdef-setup", GITHUB_SECRET: "gh" },
    outboundService: async (request) => {
      pushed.push({ url: request.url, length: (await request.arrayBuffer()).byteLength, signed: /^vapid t=[\w-]+\.[\w-]+\.[\w-]{86}, k=/.test(request.headers.get("Authorization") ?? "") });
      return new Reply(null, { status: 201 });
    },
  }));
  try {
    const url = "http://workspace.example";
    const post = async (op: string, body: unknown, key: string) =>
      (await (await mf.dispatchFetch(`${url}/api/${op}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: JSON.stringify(body) })).json()) as any;
    const keys = await post("open", {}, "0123456789abcdef-setup");
    await post("apply", { blueprint: {
      name: "a", timezone: "Asia/Tokyo",
      collections: { news: { fields: { text: { type: "text" }, seen: { type: "number", default: 0 } } } },
      actions: { ring: { steps: [{ tell: "owner", title: "x", text: "='at ' & time('2027-01-01T15:00:00Z')", once: "a", list: { from: "news", where: "true", sort: "-text", line: "=text" } }] }, hear: { input: { text: { type: "text" } }, steps: [{ create: "news", set: { text: "=input.text" } }] }, count: { on: "news", steps: [{ set: { seen: "=seen + 1" } }] } },
      jobs: { nightly: { at: "03:00", days: ["last", "2nd tue"], run: "count", where: "seen > 0 and createdAt < job.due" } },
      when: { first: { on: "news.create", if: "before.text == null and text != null", run: "count" } },
      inbox: { push: { verify: "github", secret: "$GITHUB_SECRET", if: "len(commits.0.id) > 1", run: "hear", input: { text: "=commits.0.id & sent.ref" } } },
    } }, keys.owner);
    const body = JSON.stringify({ ref: "/main", commits: [{ id: "abc" }] });
    const send = async (key: string) => {
      const answer = await mf.dispatchFetch(`${url}/inbox/push`, { method: "POST", headers: { "X-Hub-Signature-256": `sha256=${createHmac("sha256", key).update(body).digest("hex")}`, "X-GitHub-Delivery": "1" }, body });
      return [answer.status, await answer.json()];
    };
    assert.equal((await send("no"))[0], 401);
    assert.deepEqual(await send("gh"), [200, { received: 1, done: 1 }]);
    assert.deepEqual(await send("gh"), [200, { received: 1, again: 1 }]);
    const [news] = (await post("find", { collection: "news" }, keys.banto)).records;
    assert.deepEqual([news.text, news.seen], ["abc/main", 1]);
    const sums = await post("summarize", { collection: "news", measures: { h: "max(round(days(date(createdAt), createdAt) * 24))", at: "max(add('2027-01-10', 9, 'hours'))", r: "max(replace(text, '/', ''))" } }, keys.banto);
    assert.deepEqual([sums.rows[0].h < 25, sums.rows[0].at, sums.rows[0].r], [true, "2027-01-10T00:00:00.000Z", "abcmain"]);
    await post("apply", { patch: { timezone: "Europe/London" } }, keys.owner);
    assert.deepEqual((await post("summarize", { collection: "news", measures: { s: "max(time('2027-07-01T08:00:00.000Z'))", w: "max(time('2027-01-01T08:00:00.000Z'))", a: "max(add('2027-07-01', 9, 'hours'))", d: "max(add('2027-10-28T08:00:00.000Z', 7, 'days'))", m: "max(add('2027-01-31T09:00:00.000Z', 1, 'months'))" } }, keys.banto)).rows, [{ s: "09:00", w: "08:00", a: "2027-07-01T08:00:00.000Z", d: "2027-11-04T09:00:00.000Z", m: "2027-02-28T09:00:00.000Z" }]);
    // A sum by a sum: sorted for the groups and read from an index, which is where SQLite loses the record under a subquery.
    const number = { type: "number" };
    await post("apply", { patch: { timezone: "Asia/Tokyo", collections: {
      customers: { fields: { owes: { type: "rollup", from: "trips", via: "customer", op: "sum", field: "left" } } }, payments: { fields: { trip: { type: "ref", to: "trips" }, amount: number } },
      trips: { fields: { customer: { type: "ref", to: "customers" }, price: number, people: number, paid: { type: "rollup", from: "payments", via: "trip", op: "sum", field: "amount" }, share: { type: "formula", expr: "floor(price * people / 5)" }, left: { type: "formula", expr: "price * people - paid" } } },
    } } }, keys.owner);
    await post("create", { collection: "trips", records: [100, 200, 300].map((price) => ({ price, people: 2 })) }, keys.owner);
    assert.deepEqual((await post("summarize", { collection: "trips", group: ["paid"], measures: { m: "max(share)" } }, keys.banto)).rows, [{ paid: 0, m: 120 }]);
    // Totals of totals set off one trigger after another, five deep, and a collection may add up itself. Whatever is taken back leaves them right.
    const up = (to: string) => ({ type: "ref", to });
    const sum = (from: string, field: string) => ({ type: "rollup", from, via: "up", op: "sum", field });
    await post("apply", { patch: { collections: {
      tree: { fields: { up: up("tree"), n: number, below: sum("tree", "n"), under: sum("tree", "below"), most: { type: "rollup", from: "tree", via: "up", op: "max", field: "n" } }, rules: [{ check: "below < 100", message: "full" }] },
      ...Object.fromEntries([0, 1, 2, 3, 4, 5].map((i) => [`level${i}`, { fields: { up: up(`level${Math.max(0, i - 1)}`), n: number, ...(i < 5 ? { all: sum(`level${i + 1}`, i < 4 ? "coalesce(n, 0) + all" : "n") } : {}) } }])),
    } } }, keys.owner);
    const make = async (collection: string, data: Data) => (await post("create", { collection, data }, keys.owner)).record?.id as string;
    let last = "";
    const levels: string[] = [];
    for (let i = 0; i < 6; i++) levels.push((last = await make(`level${i}`, { n: 0.1, ...(last ? { up: last } : {}) })));
    await post("update", { collection: "level5", id: last, data: { n: 0.2 } }, keys.owner);
    assert.equal((await post("get", { collection: "level0", id: levels[0] }, keys.banto)).record.all, 0.6);
    const root = await make("tree", { n: 1 });
    const [left, right] = [await make("tree", { n: 10, up: root }), await make("tree", { n: 20.5, up: root })];
    const leaf = await make("tree", { n: 7.25, up: left });
    const seen = async () => { const r = (await post("get", { collection: "tree", id: root }, keys.banto)).record; return [r.below, r.under, r.most]; };
    assert.deepEqual(await seen(), [30.5, 7.25, 20.5]);
    const { change: tx } = await post("update", { collection: "tree", id: right, data: { up: null } }, keys.owner);
    assert.deepEqual(await seen(), [10, 7.25, 10]);
    assert.equal(await make("tree", { n: 95, up: root }), undefined, "too much");
    await post("undo", { change: tx }, keys.owner);
    await post("delete", { collection: "tree", id: leaf }, keys.owner);
    assert.deepEqual(await seen(), [30.5, 0, 20.5]);
    const { told } = await post("ring", {}, keys.banto);
    assert.deepEqual([told, (await post("ring", {}, keys.banto)).told], [[{ member: "owner", state: "nobody" }], undefined]);
    assert.equal((await post("messages", {}, keys.banto)).notices[0].text, "at 00:00\nabc/main");
    // Turning a phone on, encrypting and signing for it.
    const page = async (path: string, body: unknown) => (await (await mf.dispatchFetch(`${url}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json()) as any;
    const phone = device(url);
    const opened = await page("/join", { key: keys.owner });
    await page("/join", { key: keys.owner, passkey: phone.create(opened.challenge) });
    const own = createECDH("prime256v1");
    own.generateKeys();
    const { key, challenge } = await page("/notify", {});
    assert.equal(Buffer.from(key, "base64url").length, 65);
    const on = await page("/notify", { subscription: { endpoint: "https://web.push.apple.com/abc", keys: { p256dh: own.getPublicKey("base64url"), auth: "BTBZMqHH6r4Tts7J_aSIgg" } }, passkey: phone.get(challenge) });
    assert.equal(on.on, true, JSON.stringify(on));
    for (let i = 0; i < 50 && !pushed.length; i++) await new Promise((next) => setTimeout(next, 100));
    assert.deepEqual([pushed[0]!.url, pushed[0]!.length > 150, pushed[0]!.signed], ["https://web.push.apple.com/abc", true, true]);
    // A request of somebody else rings by itself, seconds later.
    await post("apply", { patch: { roles: { clerk: { can: { news: { read: true, create: { ask: true } } } } } } }, keys.owner);
    await post("save_member", { id: "zoe", role: "clerk" }, keys.owner);
    const { key: zoe } = await post("issue_key", { member: "zoe" }, keys.owner);
    pushed.length = 0;
    assert.ok((await post("create", { collection: "news", data: { text: "q" } }, zoe)).state === "waiting");
    for (let i = 0; i < 200 && !pushed.length; i++) await new Promise((next) => setTimeout(next, 100));
    assert.equal(pushed.length, 1);
    assert.equal((await post("messages", {}, keys.banto)).notices[0].title, "Please decide: Create records");
    const { jobs, inbox } = await post("messages", {}, keys.banto);
    assert.match(jobs[0].nextAt, /T18:00:00.000Z$/);
    assert.match(inbox[0].lastRefused.because, /signature/);
    assert.deepEqual([inbox.length, inbox[0].name, inbox[0].url], [1, "push", `${url}/inbox/push`]);
  } finally {
    await mf.dispose();
  }
});

test("a CSV file goes in and out on workerd, in Shift_JIS too", async () => {
  const rows = Number(process.env.CSV_ROWS ?? 1200);
  const mf = new Miniflare(convertV4MiniflareOptions({
    ...(await bundled(fileURLToPath(new URL("../src/cloudflare.ts", import.meta.url)))), compatibilityDate: "2026-12-01", compatibilityFlags: ["nodejs_compat"],
    durableObjects: { WORKSPACE: { className: "ObantoWorkspace", useSQLite: true } }, r2Buckets: ["FILES"], bindings: { OBANTO_SETUP: "0123456789abcdef-setup" },
  }));
  try {
    const url = "http://workspace.example";
    const post = async (op: string, body: unknown, key: string) =>
      (await (await mf.dispatchFetch(`${url}/api/${op}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: JSON.stringify(body) })).json()) as any;
    const keys = await post("open", {}, "0123456789abcdef-setup");
    await post("apply", { blueprint: { name: "a", timezone: "Asia/Tokyo", collections: { customers: { label: "顧客", fields: { code: { type: "text", unique: true, label: "番号" }, name: { type: "text", label: "氏名" }, since: { type: "date", label: "登録日" } } }, taken: { fields: { what: { type: "text" }, rows: { type: "number" } } }, joined: { fields: { who: { type: "text" } } } },
      actions: { note_taken: { input: { what: { type: "text" }, rows: { type: "number" } }, steps: [{ create: "taken", set: { what: "=input.what", rows: "=input.rows" } }] }, note_joined: { input: { who: { type: "text" } }, steps: [{ create: "joined", set: { who: "=input.who" } }] } },
      when: { export: { on: "customers.export", run: "note_taken", input: { what: "=happened.from", rows: "=happened.rows" } }, join: { on: "member.join", run: "note_joined", input: { who: "=happened.name" } } } } }, keys.owner);
    const send = async (text: string) => {
      const body = iconv.encode(text, "cp932");
      return ((await (await mf.dispatchFetch(`${url}/api/files?name=a.csv`, { method: "POST", headers: { "Content-Type": "text/csv", Authorization: `Bearer ${keys.banto}` }, body })).json()) as any).file.id;
    };
    const end = async (status: any) => {
      while (status.message?.startsWith("Still running")) status = await post("changes", { change: status.change }, keys.banto);
      return status;
    };
    const lines = Array.from({ length: rows }, (_, i) => `${String(i).padStart(6, "0")},髙橋 ${i},令和8年12月${1 + (i % 28)}日`);
    const bad = await send(`番号,氏名,登録日\n${lines[0]}\n1,"改\n行",12/3\n`);
    assert.deepEqual((await end(await post("import_csv", { file: bad, collection: "customers" }, keys.banto))).problems, [{ line: 3, column: "登録日", value: "12/3", problem: "has no year" }]);
    const file = await send(`番号,氏名,登録日\n${lines.join("\n")}\n`);
    const begun = Date.now();
    const done = await end(await post("import_csv", { file, collection: "customers", key: "code" }, keys.banto));
    assert.deepEqual([done.state, done.created], ["done", rows], JSON.stringify(done));
    if (process.env.CSV_ROWS) console.log(`import ${Date.now() - begun} ms`);
    const link = await post("export_csv", { collection: "customers", sort: "code", columns: { 番号: "code", 氏名: "name", 登録日: "since" }, encoding: "shift_jis" }, keys.banto);
    const out = await mf.dispatchFetch(link.url);
    assert.match(out.headers.get("Content-Disposition")!, /^attachment; filename\*=UTF-8''%E9%A1%A7%E5%AE%A2-\d{4}-\d\d-\d\d\.csv$/);
    const text = iconv.decode(Buffer.from(await out.arrayBuffer()), "cp932").trimEnd().split("\r\n");
    assert.equal(text.length, rows + 1);
    assert.equal(text[1], "000000,髙橋 0,2026-12-01");
    // What goes out sets off its action before it goes, and what happened to the members runs by itself, on the alarm,
    // also while one request follows another.
    assert.deepEqual((await post("find", { collection: "taken" }, keys.owner)).records.map((r: any) => [r.what, r.rows]), [["customers", rows]]);
    await post("save_member", { id: "ann", name: "Ann", role: "banto", kind: "agent" }, keys.owner);
    let joined: any[] = [];
    for (let i = 0; i < 50 && !joined.length; i++) {
      await new Promise((done) => setTimeout(done, 100));
      joined = (await post("find", { collection: "joined" }, keys.owner)).records;
    }
    assert.deepEqual(joined.map((r) => r.who), ["Ann"]);
    assert.equal((await end(await post("undo", { change: done.change }, keys.owner))).returned, rows);
    if (process.env.CSV_ROWS) console.log(`all ${Date.now() - begun} ms`);
  } finally {
    await mf.dispose();
  }
});

test("only whoever holds the Cloudflare account can take a workspace back", async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    ...(await bundled(fileURLToPath(new URL("../src/cloudflare.ts", import.meta.url)))), compatibilityDate: "2026-12-01", compatibilityFlags: ["nodejs_compat"],
    durableObjects: { WORKSPACE: { className: "ObantoWorkspace", useSQLite: true } }, bindings: { OBANTO_SETUP: "0123456789abcdef-setup", OBANTO_REWIND: "0123456789abcdef-rewind" },
  }));
  try {
    const post = async (path: string, body: unknown, key: string) => {
      const res = await mf.dispatchFetch(`http://workspace.example${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
      return { status: res.status, body: (await res.json()) as any };
    };
    const [secret, to] = ["0123456789abcdef-rewind", new Date().toISOString()];
    assert.match((await post("/api/rewind", { to }, secret)).body.error.message, /no workspace here yet/);
    const keys = (await post("/api/open", {}, "0123456789abcdef-setup")).body;
    for (const key of [keys.owner, keys.banto, "wrong"]) assert.equal((await post("/api/rewind", { to }, key)).status, 401);
    assert.deepEqual((await post("/api/rewind", {}, secret)).body, { last: null });
    assert.match((await post("/api/rewind", { back: true }, secret)).body.error.message, /never went back/);
    // workerd on a computer keeps no history. It says so, and the workspace goes on.
    const now = new Date().toISOString();
    assert.match((await post("/api/rewind", { to: now, token: "t" }, secret)).body.error.message, /no copy of that moment/);
    await post("/api/apply", { blueprint: preset("booking") }, keys.owner);
    assert.deepEqual((await post("/api/find", { collection: "sessions" }, keys.banto)).body.records, []);
  } finally {
    await mf.dispose();
  }
});

test("old rows of the journal move to R2 on workerd, and are read, taken back and erased there", async () => {
  // Made elsewhere, because the clock of workerd cannot be moved.
  const s = open({ name: "x", archive: { journal: "90d" }, collections: { a: { fields: { t: { type: "text" }, u: { type: "text" } } } } }, "2026-01-01T00:00:00.000Z");
  const ids: string[] = [];
  for (let i = 0; i < 14; i++) ids.push(...s.do(owner, "create", { collection: "a", records: Array.from({ length: 500 }, (_, n) => ({ t: `こんにちは ${i} ${n}`, u: "x".repeat(200) })) }).ids), s.advance(3_600_000);
  const change = s.do(owner, "update", { collection: "a", id: ids[0], data: { t: "二つ目" } }).change;
  s.do(owner, "create", { collection: "a", records: Array.from({ length: 200 }, () => ({ t: "later" })) });
  const tables: Record<string, unknown[]> = {};
  for (const table of (s.do(owner, "dump") as { tables: string[] }).tables)
    for (let offset: number | null = 0; offset !== null; ) {
      const page = s.do(owner, "dump", { table, offset }) as { rows: unknown[]; next: number | null };
      (tables[table] ??= []).push(...page.rows);
      offset = page.next;
    }
  // Its own keys go on working there.
  delete tables.keys;
  const mf = new Miniflare(convertV4MiniflareOptions({
    ...(await bundled(fileURLToPath(new URL("../src/cloudflare.ts", import.meta.url)))), compatibilityDate: "2026-12-01", compatibilityFlags: ["nodejs_compat"],
    durableObjects: { WORKSPACE: { className: "ObantoWorkspace", useSQLite: true } }, r2Buckets: ["FILES"], bindings: { OBANTO_SETUP: "0123456789abcdef-setup" },
  }));
  try {
    const url = "http://workspace.example";
    let key = "0123456789abcdef-setup";
    const post = async (op: string, body: unknown) => (await (await mf.dispatchFetch(`${url}/api/${op}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: JSON.stringify(body) })).json()) as any;
    key = (await post("open", {})).owner;
    const loaded = await post("load", { tables });
    assert.equal(loaded.loaded, 7200, JSON.stringify(loaded));
    const bucket = await mf.getR2Bucket("FILES");
    for (let i = 0; i < 100 && !(await bucket.list()).objects.length; i++) await new Promise((r) => setTimeout(r, 200));
    await new Promise((r) => setTimeout(r, 1500));
    const count = (await bucket.list()).objects.length;
    assert.ok(count >= 1, "a file arrived");
    const past = await post("history", { collection: "a", id: ids[0] });
    assert.deepEqual(past.versions?.map((v: any) => v.version), [2, 1], JSON.stringify(past));
    assert.equal((await post("history", { collection: "a", id: ids[0], version: 1 })).record.t, "こんにちは 0 0");
    assert.equal((await post("undo", { change })).undone, change);
    assert.equal((await post("get", { collection: "a", id: ids[0] })).record.t, "こんにちは 0 0");
    const old = (await bucket.list()).objects.map((o) => o.key);
    await post("delete", { collection: "a", id: ids[0] });
    const asked = await post("purge", { collection: "a", id: ids[0] });
    assert.ok(asked.purged, JSON.stringify(asked));
    for (let i = 0; i < 50 && (await bucket.list()).objects.some((o) => o.key === old[0]); i++) await new Promise((r) => setTimeout(r, 200));
    const left = (await bucket.list()).objects.map((o) => o.key);
    assert.ok(!left.includes(old[0]!) && left.length === count, `${old} became ${left}`);
    assert.equal((await post("history", { collection: "a", id: ids[1] })).versions.length, 1);
  } finally {
    await mf.dispose();
  }
});

test("records move to R2 on workerd, and are counted, found and changed as before", async () => {
  const s = open({
    name: "x", archive: { records: { lines: { after: "30d", when: "paid" } } },
    collections: { orders: { fields: { n: { type: "number" }, sum: { type: "rollup", from: "lines", via: "order", op: "sum", field: "amount" } } }, lines: { fields: { order: { type: "ref", to: "orders" }, day: { type: "date" }, qty: { type: "number" }, amount: { type: "formula", expr: "qty * 1.1" }, paid: { type: "boolean" }, tags: { type: "select", options: ["a", "b"], multiple: true } } } },
  }, "2026-01-01T00:00:00.000Z");
  const orders = s.do(owner, "create", { collection: "orders", records: Array.from({ length: 20 }, (_, n) => ({ n })) }).ids as string[];
  const lines: string[] = [];
  for (let i = 0; i < 14; i++) lines.push(...s.do(owner, "create", { collection: "lines", records: Array.from({ length: 500 }, (_, n) => ({ order: orders[n % 20], day: `2026-01-${10 + i}`, qty: 1 + (n % 7), paid: i < 12, tags: ["a"] })) }).ids);
  const [sums, january] = [s.do(owner, "find", { collection: "orders", sort: "n" }).records, s.do(owner, "summarize", { collection: "lines", where: "day <= '2026-01-14'", measures: { n: "count()", s: "sum(amount)" } }).rows];
  const tables: Record<string, unknown[]> = {};
  for (const table of (s.do(owner, "dump") as { tables: string[] }).tables)
    for (let offset: number | null = 0; offset !== null; ) {
      const page = s.do(owner, "dump", { table, offset }) as { rows: unknown[]; next: number | null };
      (tables[table] ??= []).push(...page.rows);
      offset = page.next;
    }
  delete tables.keys;
  const mf = new Miniflare(convertV4MiniflareOptions({
    ...(await bundled(fileURLToPath(new URL("../src/cloudflare.ts", import.meta.url)))), compatibilityDate: "2026-12-01", compatibilityFlags: ["nodejs_compat"],
    durableObjects: { WORKSPACE: { className: "ObantoWorkspace", useSQLite: true } }, r2Buckets: ["FILES"], bindings: { OBANTO_SETUP: "0123456789abcdef-setup" },
  }));
  try {
    let key = "0123456789abcdef-setup";
    const post = async (op: string, body: unknown) => (await (await mf.dispatchFetch(`http://workspace.example/api/${op}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: JSON.stringify(body) })).json()) as any;
    key = (await post("open", {})).owner;
    const loaded = await post("load", { tables });
    assert.equal(loaded.loaded, 7020, JSON.stringify(loaded));
    const bucket = await mf.getR2Bucket("FILES");
    for (let i = 0; i < 100 && !(await bucket.list()).objects.length; i++) await new Promise((r) => setTimeout(r, 200));
    await new Promise((r) => setTimeout(r, 2000));
    const left = (await post("dump", { table: "cold" })).rows;
    assert.equal(left.reduce((n: number, r: any) => n + r.count, 0), 6000, JSON.stringify(left).slice(0, 300));
    assert.deepEqual((await post("find", { collection: "orders", sort: "n" })).records, sums);
    assert.deepEqual((await post("summarize", { collection: "lines", where: "day <= '2026-01-14'", measures: { n: "count()", s: "sum(amount)" } })).rows, january);
    assert.equal((await post("summarize", { collection: "lines", where: "has(tags, 'a')" })).rows[0].count, 7000);
    const { change } = await post("update", { collection: "lines", id: lines[0], data: { qty: 101 } });
    assert.ok(change);
    assert.equal((await post("get", { collection: "orders", id: orders[0] })).record.sum, Math.round((sums[0].sum + 110) * 10) / 10);
    await post("undo", { change });
    assert.deepEqual((await post("find", { collection: "orders", sort: "n" })).records, sums);
  } finally {
    await mf.dispose();
  }
});

test("a trial has an object of its own on workerd, and goes with it", async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    ...(await bundled(fileURLToPath(new URL("../src/cloudflare.ts", import.meta.url)))), compatibilityDate: "2026-12-01", compatibilityFlags: ["nodejs_compat"],
    durableObjects: { WORKSPACE: { className: "ObantoWorkspace", useSQLite: true } }, r2Buckets: ["FILES"], bindings: { OBANTO_SETUP: "0123456789abcdef-setup" },
  }));
  try {
    let key = "0123456789abcdef-setup";
    const post = async (op: string, body: unknown, trial = "") => (await (await mf.dispatchFetch(`http://workspace.example${trial}/api/${op}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: JSON.stringify(body) })).json()) as any;
    key = (await post("open", {})).banto;
    await post("apply", { blueprint: { name: "x", collections: { orders: { fields: { n: { type: "number" }, sum: { type: "rollup", from: "lines", via: "order", op: "sum", field: "qty" } } }, lines: { search: true, fields: { order: { type: "ref", to: "orders" }, qty: { type: "number" }, what: { type: "text" } } } } } });
    const orders = (await post("create", { collection: "orders", records: Array.from({ length: 20 }, (_, n) => ({ n })) })).ids as string[];
    for (let i = 0; i < 6; i++) await post("create", { collection: "lines", records: Array.from({ length: 500 }, (_, n) => ({ order: orders[n % 20], qty: 1 + (n % 7), what: `陶芸 ${i}-${n}` })) });
    const started = await post("start_trial", { days: 3 });
    assert.equal(started.trial?.state, "ready", JSON.stringify(started));
    assert.deepEqual((await post("find", { collection: "orders", sort: "n" }, "/trial")).records, (await post("find", { collection: "orders", sort: "n" })).records);
    assert.equal((await post("find", { collection: "lines", search: "陶芸 3-77" }, "/trial")).records.length, 1);
    await post("apply", { patch: { collections: { orders: { fields: { note: { type: "text" } } } } } }, "/trial");
    await post("update", { collection: "orders", id: orders[0], data: { note: "tried" } }, "/trial");
    const outcomes = await Promise.all(Array.from({ length: 8 }, (_, n) => post("create", { collection: "orders", data: { n: 100 + n } }, n % 2 ? "/trial" : "")));
    assert.ok(outcomes.every((o) => o.record), JSON.stringify(outcomes));
    assert.equal((await post("find", { collection: "orders", where: "n >= 100" })).records.length, 4);
    assert.ok((await post("apply", { fromTrial: true })).revision, "the rules come over");
    assert.equal((await post("get", { collection: "orders", id: orders[0] })).record.note, null);
    assert.equal((await post("end_trial", {})).ended, true);
    assert.equal((await post("find", { collection: "orders" }, "/trial")).error.code, "not_found");
    assert.equal((await post("start_trial", {})).trial.state, "ready");
    assert.equal((await post("get", { collection: "orders", id: orders[0] }, "/trial")).record.note, null);
  } finally {
    await mf.dispose();
  }
});
