import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { gzipSync } from "node:zlib";
import { api, connect } from "../src/connect.ts";
import { openLocal } from "../src/node.ts";
import { VIEW } from "../src/plugins/view/assets.gen.ts";
import { mapCommand } from "../src/plugins/view/command.ts";
import { areaOf, type Box, region, stretches, tileId } from "../src/plugins/view/region.ts";
import { send } from "../src/transfer.ts";
import type { Data } from "../src/types.ts";
import { refuses } from "./helpers.ts";

/** The whole world down to zoom 6, as OpenFreeMap would publish it: a tile says which it is, and the north is one and the same sea. */
const DEEPEST = 6;
const said = (z: number, x: number, y: number) => (z > 3 && y < 2 ? "sea" : `${z}/${x}/${y}`);
const world = (() => {
  const varint = (list: number[]) => Uint8Array.from(list.flatMap((v) => { const out: number[] = []; while (v > 127) { out.push((v % 128) + 128); v = Math.floor(v / 128); } return [...out, v]; }));
  type Line = { id: number; run: number; length: number; at: number };
  const directory = (lines: Line[]) => gzipSync(varint([lines.length, ...lines.map((l, i) => l.id - (lines[i - 1]?.id ?? 0)), ...lines.map((l) => l.run), ...lines.map((l) => l.length), ...lines.map((l) => l.at + 1)]));
  const tiles: { id: number; text: string }[] = [];
  for (let z = 0; z <= DEEPEST; z++) for (let x = 0; x < 2 ** z; x++) for (let y = 0; y < 2 ** z; y++) tiles.push({ id: tileId(z, x, y), text: said(z, x, y) });
  tiles.sort((a, b) => a.id - b.id);
  const [data, places, lines]: [Buffer[], Map<string, Line>, Line[]] = [[], new Map(), []];
  let end = 0;
  for (const { id, text } of tiles) {
    let known = places.get(text);
    if (!known) { const packed = gzipSync(text); data.push(packed); places.set(text, (known = { id, run: 1, length: packed.length, at: end })); end += packed.length; }
    const last = lines.at(-1);
    if (last && last.at === known.at) last.run++;
    else lines.push({ ...known, id, run: 1 });
  }
  const [leaves, lead]: [Buffer[], Line[]] = [[], []];
  let long = 0;
  for (let i = 0; i < lines.length; i += 300) { const leaf = directory(lines.slice(i, i + 300)); lead.push({ id: lines[i]!.id, run: 0, length: leaf.length, at: long }); leaves.push(leaf); long += leaf.length; }
  const [root, meta] = [directory(lead), gzipSync("{}")];
  const head = Buffer.alloc(127);
  head.write("PMTiles");
  head[7] = 3;
  [127, root.length, 127 + root.length, meta.length, 127 + root.length + meta.length, long, 127 + root.length + meta.length + long, end, tiles.length, lines.length, places.size].forEach((n, i) => head.writeBigUInt64LE(BigInt(n), 8 + i * 8));
  [1, 2, 2, 1, 0, DEEPEST].forEach((n, i) => (head[96 + i] = n));
  return new Uint8Array(Buffer.concat([head, root, meta, ...leaves, ...data]));
})();
const slice = (bytes: Uint8Array) => async (from: number, length: number) => bytes.slice(from, from + length);

/** How the page reads such a file, from the script that it gets. */
const script = VIEW.ground.slice(VIEW.ground.indexOf("const asked ="), VIEW.ground.indexOf("const GROUND ="));
const reader = (address: string, get: typeof fetch) => new Function("fetch", `${script}; return filed;`)(get)(address) as (z: number, x: number, y: number) => Promise<ArrayBuffer | null>;
const text = (bytes: ArrayBuffer | null) => bytes && new TextDecoder().decode(bytes);
const ranged = (bytes: Uint8Array): typeof fetch => async (_, init) => {
  const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get("Range")!)!;
  return new Response(bytes.slice(Number(from), Number(to) + 1) as BodyInit, { status: 206, headers: { "Content-Range": `bytes ${from}-${to}/${bytes.length}` } });
};

test("the tiles of an area are found as stretches of the curve", () => {
  const boxes: Box[] = [[5, 40, 60, 70], [-120, -30, -100, 10]];
  for (const z of [0, 1, 4, 6]) {
    const wide = 2 ** z;
    const inside = (x: number, y: number) => boxes.some(([w, s, e, n]) => {
      const lat = (at: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * at) / wide))) * 180) / Math.PI;
      return (x / wide) * 360 - 180 <= e && ((x + 1) / wide) * 360 - 180 > w && lat(y) >= s && lat(y + 1) < n;
    });
    const wanted: number[] = [];
    for (let x = 0; x < wide; x++) for (let y = 0; y < wide; y++) if (inside(x, y)) wanted.push(tileId(z, x, y));
    assert.deepEqual(stretches(z, boxes).flatMap(([from, to]) => Array.from({ length: to - from }, (_, i) => from + i)), wanted.sort((a, b) => a - b));
  }
  // As the format has it.
  assert.deepEqual([tileId(0, 0, 0), tileId(1, 0, 0), tileId(1, 0, 1), tileId(1, 1, 1), tileId(1, 1, 0), tileId(2, 0, 0)], [0, 1, 2, 3, 4, 5]);
});

test("an area is a file of its own that the page can read", async () => {
  const { size, read } = await region({ size: world.length, read: slice(world) }, [[130, 30, 146, 46]]);
  assert.ok(size < world.length / 2, `${size} of ${world.length}`);
  // In parts of any size, as an upload takes them.
  const parts: Uint8Array[] = [];
  for (let at = 0; at < size; at += 1000) parts.push(await read(at, Math.min(1000, size - at)));
  const file = new Uint8Array(Buffer.concat(parts));
  assert.deepEqual(file, await read(0, size));
  const at = reader("/files/x", ranged(file));
  for (let z = 0; z <= DEEPEST; z++) for (let x = 0; x < 2 ** z; x++) for (let y = 0; y < 2 ** z; y++) {
    const here = text(await at(z, x, y));
    const wanted = z <= 4 || stretches(z, [[130, 30, 146, 46]]).some(([from, to]) => tileId(z, x, y) >= from && tileId(z, x, y) < to);
    if (wanted) assert.equal(here, said(z, x, y));
    else assert.ok(here === null || here === said(z, x, y));
  }
  assert.equal(await at(6, 5, 40), null, "far away there is nothing");
  // The world is the file as it is.
  assert.deepEqual(await (await region({ size: world.length, read: slice(world) }, "world")).read(0, world.length), world);
  for (const wrong of ["mars", "1,2,3", "5,0,4,1", "0,0,200,1", "0,x,1,2"]) refuses("invalid", () => areaOf([wrong]));
});

let folder = "";
let local: ReturnType<typeof openLocal>;
before(() => { folder = mkdtempSync(join(tmpdir(), "banto-map-")); local = openLocal(folder, true); local.close(); });
after(() => rmSync(folder, { recursive: true, force: true }));

test("banto map keeps a copy in the workspace, and takes it away again", async () => {
  const outside = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = async (to, init) => {
    asked.push(String(to));
    if (String(to).endsWith("files.txt")) return new Response("areas/planet/20260101_000000_pt/done\nareas/planet/20260101_000000_pt/tiles.pmtiles\nareas/planet/20260201_000000_pt/tiles.pmtiles\n");
    return ranged(world)(to, init);
  };
  const workspace = connect(folder, false);
  try {
    const run = async (line: string, yes = false) => (await mapCommand.run({ words: line.split(" ").filter(Boolean), yes, local: true, ask: (op, input) => api(workspace.request, op, input), send: (file) => send(workspace.request, file) })).answer as Data;
    const settings = async () => ((await api(workspace.request, "blueprint", {})).blueprint as { plugins?: { view?: Data } }).plugins?.view?.map;
    assert.equal((await run("")).map, "off");
    const told = await run("japan");
    assert.deepEqual([told.area, told.of], ["japan", "2026-01-01"], "one that is not complete yet does not count");
    assert.equal(await settings(), undefined, "asking how much it would be changes nothing");
    // From another provider to a copy: nothing of what stood there stays.
    await api(workspace.owner!, "apply", { patch: { plugins: { view: { map: { url: "https://tiles.example/{z}/{x}/{y}.png", credit: "x" } } } } });
    await run("japan", true);
    const { file, ...rest } = (await settings()) as { file: string };
    assert.deepEqual(rest, {});
    assert.match(String((await run("japan", true)).means), /newest/);
    // Anybody's browser reads it, as a card does: without a key, in parts.
    const open = (id: string) => workspace.local!.workspace.shelf.shown(id);
    assert.ok(open(file));
    const other = ((await send(workspace.request, { name: "pay.pdf", type: "application/pdf", size: 3, mark: "", read: async () => new Uint8Array(3) })).file as Data).id as string;
    await api(workspace.request, "apply", { patch: { plugins: { view: { map: { file: other } } } } });
    assert.ok(!open(other) && !open(file), "naming a file here does not open one that is no map");
    await api(workspace.request, "apply", { patch: { plugins: { view: { map: { file } } } } });
    await run("off");
    assert.equal(await settings(), true);
    assert.ok(!open(file));
    assert.ok(asked.every((to) => to.startsWith("https://btrfs.openfreemap.com/")));
  } finally {
    globalThis.fetch = outside;
    workspace.close();
  }
});
