import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { device, preset } from "./helpers.ts";

test("the same workspace runs on workerd, the Cloudflare runtime", async () => {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL("../src/cloudflare.ts", import.meta.url))],
    bundle: true, format: "esm", write: false, external: ["cloudflare:*", "node:*"], target: "es2022",
  });
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: outputFiles[0]!.text, compatibilityDate: "2026-12-01", compatibilityFlags: ["nodejs_compat"],
    durableObjects: { SHOP: { className: "BantoShop", useSQLite: true } }, r2Buckets: ["FILES"], bindings: { BANTO_SETUP: "0123456789abcdef-setup" },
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
    const booking = (await post("find", { collection: "bookings", sort: "name" }, keys.banto)).body.records[0].id;
    await post("delete", { collection: "bookings", id: booking }, keys.banto);
    const asked = (await post("purge", { collection: "bookings", id: booking }, keys.banto)).body.asked.id;
    const at = async (path: string, body: unknown) => (await (await mf.dispatchFetch(url + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json()) as any;
    const phone = device(url);
    const invite = keys.join.split("#")[1];
    await at("/join", { key: invite, passkey: phone.create((await at("/join", { key: invite })).challenge) });
    const done = { body: await at(`/ask/${asked}`, { answer: "approve", passkey: phone.get((await at(`/ask/${asked}`, {})).challenges.approve) }) };
    assert.equal(done.body.state, "approved");
    assert.match(keys.join, /^http:\/\/workspace\.example\/join#bnt_/);
    const renamed = await post("apply", { rename: { "bookings.note": "memo" }, patch: { actions: { book: { steps: [{ create: "bookings", as: "booking", set: { session: "=input.session", name: "=input.name", seats: "=input.seats" } }] } }, roles: { staff: { can: { bookings: { update: { fields: ["name"] } } } } } } }, keys.owner);
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    const file = await mf.dispatchFetch(`${url}/api/files?name=a.png`, { method: "POST", headers: { "Content-Type": "image/png", Authorization: `Bearer ${keys.banto}` }, body: "png" });
    const id = ((await file.json()) as any).file.id;
    assert.equal(await (await mf.dispatchFetch(`${url}/files/${id}`, { headers: { Authorization: `Bearer ${keys.owner}` } })).text(), "png");
    // The index for search is made of the SQLite that comes with workerd.
    await post("apply", { patch: { collections: { articles: { fields: { title: { type: "text" }, body: { type: "markdown" } } } } } }, keys.owner);
    await post("create", { collection: "articles", records: [{ title: "a", body: "冬の温泉まつり" }, { title: "b", body: "花火" }] }, keys.banto);
    const hit = (await post("find", { collection: "articles", search: "温泉" }, keys.banto)).body;
    assert.deepEqual(hit.records?.map((r: any) => r.title), ["a"], JSON.stringify(hit));
    // Trying prepared changes nests one transaction in another, which workerd must take back alone.
    const art = hit.records[0].id;
    const { prepared } = (await post("prepare", { changes: [{ op: "update", collection: "articles", id: art, data: { title: "later" } }] }, keys.banto)).body as any;
    assert.equal((await post("get", { collection: "articles", id: art }, keys.banto)).body.record.title, "a");
    assert.equal((await post("prepared", { id: prepared }, keys.banto)).body.changes[0].before.title, "a");
    const link = (await post("preview_link", { id: prepared }, keys.banto)).body;
    assert.match(await (await mf.dispatchFetch(link.url)).text(), /later/);
    await post("release", { id: prepared }, keys.banto);
    assert.equal((await post("get", { collection: "articles", id: art }, keys.banto)).body.record.title, "later");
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
