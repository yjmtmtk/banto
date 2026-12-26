import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { PART, partSize, tidy } from "../src/files.ts";
import { type Backend, handle } from "../src/http.ts";
import { fileBlobs, localKeys, openLocal } from "../src/node.ts";
import { call } from "../src/ops.ts";
import { type Blobs, places, s3 } from "../src/store.ts";
import { exportTo } from "../src/transfer.ts";
import type { Actor, Data } from "../src/types.ts";
import { cli, as, banto, inUse, open, owner, refuses } from "./helpers.ts";
import { DAY } from "../src/time.ts";

const folder = mkdtempSync(join(tmpdir(), "obanto-files-"));

/** Stands in for an S3-compatible store with versions, such as Backblaze B2. */
const bucket = new Map<string, { version: string; body: Buffer; gone?: boolean }[]>();
const pending = new Map<string, Map<number, Buffer>>();
let store: Server;
let broken = false;
let settings = { endpoint: "", bucket: "workspace files", keyId: "id", key: "secret", prefix: "banto" };
before(async () => {
  store = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url!, "http://s3");
    const name = decodeURIComponent(url.pathname);
    const send = (status: number, text: string | Buffer = "", headers: Record<string, string> = {}) => res.writeHead(status, headers).end(text);
    if (broken) return send(503, "<Error><Code>SlowDown</Code></Error>");
    if (!/^AWS4-HMAC-SHA256 Credential=id\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/.test(req.headers.authorization ?? "")) return send(403, "<Error><Code>AccessDenied</Code></Error>");
    if (req.method === "PUT" && Number(req.headers["content-length"]) !== body.length) return send(411, "<Error><Code>MissingContentLength</Code></Error>");
    const id = url.searchParams.get("uploadId");
    const versions = bucket.get(name) ?? [];
    const keep = (content: Buffer) => bucket.set(name, [...versions, { version: randomBytes(6).toString("hex"), body: content }]);
    if (req.method === "POST" && url.searchParams.has("uploads")) {
      const token = randomBytes(6).toString("hex");
      pending.set(token, new Map());
      return send(200, `<R><UploadId>${token}</UploadId></R>`);
    }
    if (id) {
      const parts = pending.get(id);
      if (!parts) return send(404, "<Error><Code>NoSuchUpload</Code></Error>");
      if (req.method === "PUT") {
        parts.set(Number(url.searchParams.get("partNumber")), body);
        return send(200, "", { ETag: `"p${url.searchParams.get("partNumber")}"` });
      }
      pending.delete(id);
      if (req.method === "DELETE") return send(204);
      const order = [...String(body).matchAll(/<PartNumber>(\d+)<\/PartNumber><ETag>"p(\d+)"<\/ETag>/g)].map((m) => (assert.equal(m[1], m[2]), Number(m[1])));
      keep(Buffer.concat(order.map((n) => parts.get(n)!)));
      return send(200, "<R/>");
    }
    if (req.method === "PUT") return keep(body), send(200);
    const last = versions.at(-1);
    if (req.method === "DELETE") {
      const version = url.searchParams.get("versionId");
      if (version) bucket.set(name, versions.filter((v) => v.version !== version));
      // By name alone it is only hidden.
      else bucket.set(name, [...versions, { version: randomBytes(6).toString("hex"), body: Buffer.alloc(0), gone: true }]);
      if (version && !bucket.get(name)!.length) bucket.delete(name);
      return send(204);
    }
    if (url.searchParams.has("versions")) {
      const all = [...bucket].map(([key, list]) => [key.replace("/workspace files/", ""), list] as const).filter(([key]) => key.startsWith(url.searchParams.get("prefix") ?? ""));
      return send(200, `<ListVersionsResult>${all.flatMap(([key, list]) => list.map((v) => `<${v.gone ? "DeleteMarker" : "Version"}><Key>${key}</Key><VersionId>${v.version}</VersionId></${v.gone ? "DeleteMarker" : "Version"}>`)).join("")}</ListVersionsResult>`);
    }
    if (!last || last.gone) return send(404);
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? "") ?? [];
    return send(from ? 206 : 200, from ? last.body.subarray(Number(from), Number(to) + 1) : last.body);
  });
  await new Promise<void>((r) => store.listen(0, "127.0.0.1", r));
  settings.endpoint = `http://127.0.0.1:${(store.address() as { port: number }).port}`;
});
after(() => {
  store.close();
  rmSync(folder, { recursive: true });
});

const media = {
  name: "Studio",
  collections: {
    cuts: { fields: { title: { type: "text", required: true }, film: { type: "file" }, stills: { type: "file", multiple: true }, memo: { type: "text" }, body: { type: "markdown" } } },
    contracts: { keepFiles: "forever", fields: { title: { type: "text", required: true }, pdf: { type: "file", required: true } } },
  },
  roles: {
    editor: { can: { cuts: true }, upload: "40mb" },
    guest: { can: { cuts: { read: { fields: ["title", "memo"] } } } },
    public: { can: { cuts: { read: { where: "title == 'open'" } } }, upload: true },
  },
};

let made = 0;
function studio(blobs: Blobs = fileBlobs(join(folder, `s${made++}`)), others: Blobs[] = []) {
  const s = open(media);
  const backend: Backend = { workspace: s.workspace, blobs, others };
  s.workspace.shelf.stores = [blobs, ...others].map((b) => b.name);
  call(s.workspace, owner, "save_member", { id: "ed", role: "editor" });
  call(s.workspace, owner, "save_member", { id: "boss", role: "banto", kind: "agent" });
  const keys = { ed: s.workspace.people.newKey("ed", "t", "all", null).key, boss: s.workspace.people.newKey("boss", "t", "all", null).key };
  const http = async (method: string, path: string, key: keyof typeof keys | "" | `up_${string}`, body?: Uint8Array | string, headers: Record<string, string> = {}) => {
    const res = await handle(new Request(`http://workspace.example${path}`, {
      method, headers: { ...(key ? { Authorization: `Bearer ${keys[key as "ed"] ?? key}` } : {}), ...(body === undefined ? {} : { "Content-Length": String(Buffer.byteLength(body)) }), ...headers }, ...(body === undefined ? {} : { body: body as BodyInit }),
    }), backend);
    const bytes = Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, bytes, json: (/json/.test(res.headers.get("Content-Type") ?? "") ? JSON.parse(String(bytes)) : null) as any };
  };
  return {
    ...s, backend, http,
    start: (name: string, size: number, key: "ed" | "boss" | "" | `up_${string}` = "boss", mark = "1") => http("POST", "/api/uploads", key, JSON.stringify({ name, type: "video/mp4", size, mark }), { "Content-Type": "application/json" }),
    send: async (body: Uint8Array | string, key: "ed" | "boss" | "" = "boss", name = "a.mp4", type = "video/mp4") => (await http("POST", `/api/files?name=${name}`, key, body, { "Content-Type": type })).json,
    tidy: () => tidy(backend),
    has: async (id: string) => (await blobs.get(id)) !== null,
  };
}

const film = randomBytes(PART * 2 + 12345);
const cut = (n: number, size: number) => film.subarray((n - 1) * size, n * size);

for (const where of ["folder", "S3"])
  test(`a large file (${where}): in parts, in any order, going on after a stop, and played from the middle`, async () => {
    const s = studio(where === "S3" ? s3(settings) : undefined);
    const begun = (await s.start("film.mp4", film.length)).json;
    assert.deepEqual([begun.partSize, begun.parts, begun.have], [PART, 3, []]);
    const at = `/api/uploads/${begun.upload}`;
    assert.equal((await s.http("PUT", `${at}/3`, "boss", cut(3, PART))).status, 200);
    assert.equal((await s.http("PUT", `${at}/1`, "boss", cut(1, PART))).status, 200);
    assert.equal((await s.http("PUT", `${at}/2`, "boss", "short")).status, 422);
    assert.equal((await s.http("PUT", `${at}/4`, "boss", "x")).status, 422);
    assert.deepEqual((await s.http("POST", at, "boss")).json.error.details, { missing: [2] });
    // Only the one who began it can go on, and starting the same file again finds it.
    assert.equal((await s.http("PUT", `${at}/2`, "ed", cut(2, PART))).status, 404);
    const again = (await s.start("film.mp4", film.length)).json;
    assert.deepEqual([again.upload, again.have], [begun.upload, [1, 3]]);
    assert.notEqual((await s.start("film.mp4", film.length, "boss", "2")).json.upload, begun.upload);
    await s.http("PUT", `${at}/2`, "boss", cut(2, PART));
    const { file } = (await s.http("POST", at, "boss")).json;
    assert.deepEqual([file.id, file.size], [begun.upload, film.length]);
    assert.equal((await s.http("POST", at, "boss")).json.file.id, file.id, "a lost answer can be asked for again");

    const get = (range?: string, headers: Record<string, string> = {}) => s.http("GET", `/files/${file.id}`, "boss", undefined, { ...(range ? { Range: range } : {}), ...headers });
    const whole = await get();
    assert.ok(whole.bytes.equals(film));
    assert.equal(whole.headers.get("Accept-Ranges"), "bytes");
    const middle = await get(`bytes=${PART - 5}-${PART + 4}`);
    assert.equal(middle.status, 206);
    assert.ok(middle.bytes.equals(film.subarray(PART - 5, PART + 5)));
    assert.equal(middle.headers.get("Content-Range"), `bytes ${PART - 5}-${PART + 4}/${film.length}`);
    assert.ok((await get("bytes=-7")).bytes.equals(film.subarray(-7)));
    assert.equal((await get("bytes=0-1")).bytes.length, 2);
    assert.equal((await get(`bytes=${film.length}-`)).status, 416);
    assert.equal((await get("bytes=0-1", { "If-Range": '"other"' })).status, 200);
    assert.equal((await get(undefined, { "If-None-Match": whole.headers.get("ETag")! })).status, 304);
    assert.equal((await s.http("HEAD", `/files/${file.id}`, "boss")).headers.get("Content-Length"), String(film.length));
  });

test("sizes: no limit for members, what the role says for others, and a small one for visitors", async () => {
  const s = studio();
  inUse(s.workspace);
  const TB = 1024 ** 4;
  assert.equal((await s.start("raw.mov", TB / 2)).status, 200);
  assert.ok(partSize(TB / 2) * 10_000 > TB / 2);
  assert.equal((await s.start("raw.mov", 41 * 1024 ** 2, "ed")).status, 413);
  assert.equal((await s.start("raw.mov", 40 * 1024 ** 2, "ed")).status, 200);
  assert.equal((await s.start("raw.mov", 21 * 1024 ** 2, "")).status, 413);
  assert.equal((await s.send("hello", "")).file.size, 5);
  assert.match((await s.http("POST", "/api/files?name=a", "", "x", { "Content-Length": "30000000", "Accept-Language": "ja" })).json.error.message, /大きすぎます/);
  // Visitors cannot fill the store with files that nothing uses.
  for (let i = 0; i < 100; i++) s.db.all("INSERT INTO files(id,name,type,size,by,at) VALUES(?,?,?,?,?,?)", `file_x${i}`, "x", "a/b", 20 * 1024 ** 2, "public", "2026-01-01");
  assert.equal((await s.start("a", 10, "")).status, 429);
  refuses("invalid", () => s.do(owner, "apply", { patch: { roles: { editor: { upload: "big" } } } }));
  assert.ok(s.do(banto, "apply", { patch: { roles: { editor: { upload: true } } } }).state === "waiting", "an AI giving a role more asks");
  assert.ok(s.do(banto, "apply", { patch: { roles: { editor: { upload: "10mb" } } } }).revision);
});

test("a field keeps its address when its file is replaced, and undo brings the old one back", async () => {
  const s = studio();
  const [one, two] = [(await s.send("one")).file.id, (await s.send("two!")).file.id];
  const { record } = s.do(owner, "create", { collection: "cuts", data: { title: "open", film: one } });
  const path = `/files/cuts/${record.id}/film`;
  const first = await s.http("GET", path, "");
  assert.equal(String(first.bytes), "one");
  assert.match(first.headers.get("Cache-Control")!, /no-cache/);
  const { change: tx } = s.do(owner, "update", { collection: "cuts", id: record.id, data: { film: two } });
  assert.equal(String((await s.http("GET", path, "", undefined, { "If-None-Match": first.headers.get("ETag")! })).bytes), "two!");
  s.do(owner, "undo", { change: tx });
  assert.equal(String((await s.http("GET", path, "")).bytes), "one");
  s.do(owner, "update", { collection: "cuts", id: record.id, data: { title: "closed" } });
  assert.equal((await s.http("GET", path, "")).status, 404);
  for (const bad of [`/files/cuts/${record.id}/title`, "/files/cuts/none/film", "/files/none/x/film"]) assert.equal((await s.http("GET", bad, "boss")).status, 404);
});

test("a file stays while anything uses it, then for 90 days, and coming back into use stops the time", async () => {
  const s = studio();
  const add = async (name: string) => (await s.send(name, "boss", name)).file.id as string;
  const [shared, plain, page, never, paper, twice] = [await add("shared"), await add("plain"), await add("page"), await add("never"), await add("paper"), await add("twice")];
  const make = (data: Data, collection = "cuts") => s.do(owner, "create", { collection, data }).record.id as string;
  const [a, b] = [make({ title: "a", film: shared }), make({ title: "b", stills: [shared, twice] })];
  const c = make({ title: "c", memo: `see ${plain} for this` });
  const d = make({ title: "d", pdf: paper }, "contracts");
  s.do(owner, "apply", { patch: { description: `See /files/${page}` } });
  const pass = async (days: number) => {
    s.advance(days * DAY);
    s.workspace.tick();
    await s.tidy();
  };
  // A mention in plain text keeps the file, but does not show it to those who read the text.
  const guest = s.member("g", "guest");
  refuses("not_found", () => s.workspace.shelf.get(guest, plain));
  await pass(8);
  assert.deepEqual([await s.has(never), await s.has(plain), await s.has(page)], [false, true, true]);
  s.do(owner, "delete", { collection: "cuts", id: a });
  s.do(owner, "delete", { collection: "contracts", id: d });
  const { change: tx } = s.do(owner, "delete", { collection: "cuts", id: b });
  s.do(owner, "delete", { collection: "cuts", id: c });
  await pass(60);
  s.do(owner, "undo", { change: tx });
  await pass(60);
  assert.deepEqual([await s.has(shared), await s.has(twice), await s.has(plain), await s.has(page), await s.has(paper)], [true, true, false, true, true]);
  // Nothing uses them any more: the time runs from now, not from the first deletion.
  s.do(owner, "update", { collection: "cuts", id: b, data: { stills: [twice] } });
  s.do(owner, "apply", { patch: { description: null } });
  const unused = s.do(banto, "files", { unused: true });
  assert.ok(unused.files.some((f: Data) => f.id === shared && f.deletedAfter));
  await pass(89);
  assert.ok(await s.has(shared));
  const change = s.do(owner, "update", { collection: "cuts", id: b, data: { stills: null } }).change;
  await pass(2);
  assert.deepEqual([await s.has(shared), await s.has(page), await s.has(twice)], [false, false, true]);
  await pass(90);
  // The rest of the earlier version comes back, and the answer says which file did not.
  const back = s.do(owner, "undo", { change: change });
  assert.deepEqual([back.lost[0].file, back.lost[0].name, typeof back.lost[0].deletedAt], [twice, "twice", "string"]);
  assert.match(refuses("not_found", () => s.workspace.shelf.get(owner, twice)).message, /was deleted on 2027-/);
  assert.ok(await s.has(paper), "contracts keep their files forever");
  assert.ok(s.do(banto, "apply", { patch: { collections: { contracts: { keepFiles: "30d" } } } }).state === "waiting", "keeping files for less asks");
  s.do(owner, "apply", { patch: { collections: { contracts: { keepFiles: "30d" } } } });
  await pass(1);
  assert.equal(await s.has(paper), false);
});

test("deleting one file for good: at once, everywhere, with one question unless it was never used", async () => {
  const s = studio();
  const boss: Actor = as("banto", "boss", "agent");
  const slip = (await s.send("oops", "boss", "salary.pdf")).file.id;
  assert.equal(s.do(boss, "delete_file", { id: slip }).deleted, slip);
  const id = (await s.send("secret", "boss", "Taro.mp4")).file.id;
  const link = s.do(boss, "file_link", { id }).path;
  const record = s.do(owner, "create", { collection: "cuts", data: { title: "open", film: id, stills: [id] } }).record.id;
  const asked = s.do(boss, "delete_file", { id });
  const shown = s.workspace.requests.slip(asked.change, owner).changes!;
  assert.equal((shown.find((c) => c.deletedFile) as Data).name, "Taro.mp4");
  assert.deepEqual([(shown.find((c) => c.record) as Data).before, (shown.find((c) => c.record) as Data).after], [{ film: id, stills: [id] }, { film: null, stills: null }]);
  s.do(owner, "decide", { change: asked.change, approve: true });
  assert.equal((await s.http("GET", link, "")).status, 404);
  assert.equal((await s.http("GET", `/files/${id}`, "boss")).status, 404);
  await s.tidy();
  assert.equal(await s.has(id), false);
  assert.equal(s.do(owner, "get", { collection: "cuts", id: record }).record.film, null);
  for (const table of ["files", "journal", "changes", "uploads", "requests"]) assert.equal(JSON.stringify(s.db.all(`SELECT * FROM ${table}`)).includes("Taro"), false, `${table} does not keep the name`);
  const pdf = (await s.send("x")).file.id;
  s.do(owner, "create", { collection: "contracts", data: { title: "c", pdf } });
  refuses("refused", () => s.do(owner, "delete_file", { id: pdf }), /needs this file/);
  // An editor can take back only what they sent and nothing used.
  const ed = as("editor", "ed");
  refuses("not_found", () => s.do(ed, "delete_file", { id: pdf }));
  assert.ok(s.do(ed, "delete_file", { id: (await s.send("y", "ed")).file.id }).deleted);
});

test("purging a record also deletes files that only its earlier versions had, but not what others still need", async () => {
  const s = studio();
  const [old, now, other] = [(await s.send("old")).file.id, (await s.send("now")).file.id, (await s.send("other")).file.id];
  const id = s.do(owner, "create", { collection: "cuts", data: { title: "a", film: old, stills: [other] } }).record.id;
  s.do(owner, "update", { collection: "cuts", id, data: { film: now } });
  const b = s.do(owner, "create", { collection: "cuts", data: { title: "b", film: other } }).record.id;
  const { change: tx } = s.do(owner, "update", { collection: "cuts", id: b, data: { film: null } });
  s.do(owner, "delete", { collection: "cuts", id });
  s.do(owner, "purge", { collection: "cuts", id });
  await s.tidy();
  assert.deepEqual([await s.has(old), await s.has(now), await s.has(other)], [false, false, true]);
  s.do(owner, "undo", { change: tx });
  assert.equal(s.do(owner, "get", { collection: "cuts", id: b }).record.film, other);
});

test("what was only half sent is cleared, and nothing else in the bucket is touched", async () => {
  const place = s3(settings);
  const s = studio(place);
  bucket.set("/workspace files/mine.txt", [{ version: "1", body: Buffer.from("not Obanto's") }]);
  const begun = (await s.start("film.mp4", film.length)).json;
  await s.http("PUT", `/api/uploads/${begun.upload}/1`, "boss", cut(1, PART));
  // The content arrived, but the process ended before it was on record.
  s.workspace.shelf.beginUpload(owner, { id: "file_lost", name: "lost", type: "a/b", size: 1, partSize: 1, token: "", store: place.name, kind: "new", mark: "" });
  await place.put("file_lost", Buffer.from("x"), "a/b", 1);
  s.advance(5 * DAY);
  await s.tidy();
  assert.equal(pending.size > 0 && (await s.has("file_lost")), true, "an upload still running is left alone");
  s.advance(2 * DAY);
  await s.tidy();
  assert.equal(await s.has("file_lost"), false);
  assert.equal((await s.http("PUT", `/api/uploads/${begun.upload}/2`, "boss", cut(2, PART))).status, 404);
  assert.ok(bucket.has("/workspace files/mine.txt"));
});

test("moving to another store: files are served all along, and an outage only delays it", async () => {
  const disk = fileBlobs(join(folder, "move"));
  const s = studio(disk);
  const small = (await s.send("small")).file.id;
  const begun = (await s.start("film.mp4", film.length)).json;
  for (const n of [1, 2, 3]) await s.http("PUT", `/api/uploads/${begun.upload}/${n}`, "boss", cut(n, PART));
  await s.http("POST", `/api/uploads/${begun.upload}`, "boss");
  const { blobs, others } = places(disk, { OBANTO_FILES: JSON.stringify(settings) });
  Object.assign(s.backend, { blobs, others });
  const log = console.error;
  console.error = () => {};
  broken = true;
  await s.tidy();
  broken = false;
  console.error = log;
  assert.match(s.do(banto, "files", {}).problem, /503 SlowDown/);
  assert.ok(!JSON.stringify(s.do(banto, "files", {})).includes("secret"));
  assert.equal(String((await s.http("GET", `/files/${small}`, "boss")).bytes), "small");
  assert.ok(s.workspace.nextWake()! > s.clock.now.getTime());
  s.advance(11 * 60_000);
  // One part at a time: with no time left it stops and goes on later.
  await tidy(s.backend, 0);
  await s.tidy();
  assert.equal(s.do(banto, "files", {}).moving, undefined);
  assert.equal(await disk.get(small), null);
  assert.ok((await s.http("GET", `/files/${begun.upload}`, "boss")).bytes.equals(film));
  assert.ok(readdirSync(join(folder, "move")).every((f) => !f.includes("file_")));
  // And back again.
  Object.assign(s.backend, places(disk, { OBANTO_FILES_FROM: JSON.stringify(settings) }));
  await s.tidy();
  assert.ok((await s.http("GET", `/files/${begun.upload}`, "boss")).bytes.equals(film));
  assert.equal([...bucket.keys()].some((k) => k.includes(small)), false, "no version is left behind");
  // A mistake in the settings never closes the workspace, and never shows a value.
  const wrong = places(disk, { OBANTO_FILES: '{"endpoint":"https://x","bucket":"b","key":"hush"}' });
  assert.equal(wrong.blobs, disk);
  assert.equal(wrong.problem, "OBANTO_FILES needs keyId");
  assert.match(places(disk, { OBANTO_FILES: "endpoint: hush" }).problem!, /must be JSON/);
  assert.doesNotMatch(places(disk, { OBANTO_FILES: '{ "key": hush }' }).problem!, /hush/);
  // As a phone types it, and with the names the store shows.
  const typed = places(disk, { OBANTO_FILES: "{ “endpoint”: “s3.eu-central-003.backblazeb2.com”, “bucketName”: “b”, “keyID”: “x”, “applicationKey”: “y”, }" });
  assert.equal(typed.problem, undefined);
  assert.equal(typed.blobs!.name, "s3.eu-central-003.backblazeb2.com/b");
});

test("a link for sending files opens nothing else", async () => {
  const s = studio();
  const link = s.do(as("banto", "boss", "agent"), "upload_link", {});
  const key = link.path.split("#")[1] as `up_${string}`;
  assert.deepEqual((await s.http("GET", "/api/uploads", key)).json, { workspace: "Studio", max: null });
  const { file } = (await s.http("POST", "/api/files?name=a.txt", key, "hi", { "Content-Type": "text/plain" })).json;
  assert.equal(s.do(as("banto", "boss", "agent"), "files", {}).files[0].id, file.id);
  for (const path of ["/api/find", "/api/describe", "/mcp"]) assert.equal((await s.http("POST", path, key, "{}", { "Content-Type": "application/json" })).status, 403);
  assert.equal((await s.http("GET", `/files/${file.id}`, key)).status, 403);
  assert.equal((await s.http("GET", "/api/uploads", `${key}x` as `up_${string}`)).status, 401);
  s.advance(25 * 3_600_000);
  assert.equal((await s.http("GET", "/api/uploads", key)).status, 401);
  assert.equal((await s.http("GET", "/upload", "")).status, 200);
});

test("a file for a person is there whole or not at all, and what was there before stays until then", async () => {
  const dir = mkdtempSync(join(tmpdir(), "obanto-whole-"));
  const path = join(dir, "x.json");
  const answers = (last: () => Response) => {
    let n = 0;
    return async () => (n++ ? (n === 2 ? Response.json({ rows: [{ id: "a" }], next: null }) : last()) : Response.json({ tables: ["c_a", "c_b"] }));
  };
  const refused = () => answers(() => Response.json({ error: { code: "refused", message: "Say why" } }, { status: 422 }));
  const cut = () => answers(() => { throw new TypeError("fetch failed"); });
  const fine = answers(() => Response.json({ rows: [], next: null }));
  for (const request of [refused, cut]) await assert.rejects(exportTo(request(), path));
  assert.deepEqual(readdirSync(dir), []);
  writeFileSync(path, "last week");
  await assert.rejects(exportTo(refused(), path));
  assert.deepEqual([readdirSync(dir), readFileSync(path, "utf8")], [["x.json"], "last week"]);
  await exportTo(fine, path);
  assert.deepEqual(readdirSync(dir), ["x.json"]);
  assert.match(readFileSync(path, "utf8"), /"end":true\}\n$/);
  rmSync(dir, { recursive: true });
});

test("CLI: a large file goes in and out, through an export too", () => {
  const [from, to] = [join(folder, "cli"), join(folder, "cli2")];
  const run = (dir: string, ...args: string[]) => {
    const done = spawnSync(process.execPath, [cli, "--dir", dir, "--owner", ...args], { encoding: "utf8", maxBuffer: 1e8 });
    assert.equal(done.status, 0, done.stderr);
    return done.stdout;
  };
  openLocal(from, true).close();
  openLocal(to, true).close();
  assert.ok(localKeys(from).owner);
  const path = join(folder, "film.mp4");
  writeFileSync(path, film);
  writeFileSync(join(folder, "bp.json"), JSON.stringify(media));
  run(from, "apply", join(folder, "bp.json"));
  const { file } = JSON.parse(run(from, "upload", path));
  assert.deepEqual([file.type, file.size], ["video/mp4", film.length]);
  const out = join(folder, "out.json");
  run(from, "export", out);
  assert.equal(JSON.parse(run(to, "import", out)).files, 1);
  const next = openLocal(to);
  try {
    assert.equal(next.workspace.shelf.get(owner, file.id).store, "own");
  } finally {
    next.close();
  }
  assert.equal(readdirSync(join(to, ".obanto", "files")).length, 1);
});
