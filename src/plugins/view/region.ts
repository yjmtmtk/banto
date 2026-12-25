import { fail } from "../../errors.ts";

/**
 * A copy of the map for a workspace of its own. OpenFreeMap publishes the whole world as one file every week, in a form (PMTiles 3) made to be read
 * in pieces. From it an area is put together as a file of the same form: only what belongs to it is ever fetched.
 */
const PUBLISHED = "https://btrfs.openfreemap.com/";
/** West, south, east and north, in degrees. */
export type Box = [number, number, number, number];
/** Without its neighbours, as far as boxes can do that. */
const JAPAN: Box[] = [[122.8, 23.9, 131.4, 28.5], [128.4, 28.5, 132.2, 34.8], [130.7, 30, 137, 37.6], [136, 32.4, 142.2, 41.6], [139.2, 41.2, 149, 45.7], [140, 24, 142.5, 28], [153.9, 24.2, 154.1, 24.4], [136, 20.3, 136.2, 20.5]];
/** So far out everybody gets the whole world, so that nobody looks at a map that ends. */
const WORLD_TO = 4;
const HEADER = 127;
/** The header and the first directory come with the first request, so they fit into this. */
const FIRST = 16_384;
/** What lies between two pieces is fetched along with them when it is less than this: that is faster than asking twice. */
const GAP = 128 * 1024;
/** So as not to take more than one's share of a server that is free. */
const AT_ONCE = 4;

/** What was meant: japan, the world, or boxes. */
export function areaOf(words: string[]): Box[] | "world" {
  const boxes = words.flatMap((word): Box[] => {
    if (word === "japan") return JAPAN;
    if (word === "world") return [[-180, -90, 180, 90]];
    const box = word.split(",").map(Number) as Box;
    const [west, south, east, north] = box;
    if (box.length !== 4 || box.some((n) => !Number.isFinite(n)) || west >= east || south >= north || west < -180 || east > 180 || south < -90 || north > 90) return fail("invalid", `"${word}" is no area`, "Write japan, world, or west,south,east,north in degrees, such as 139.5,35.5,140,35.9. Several with spaces between them.");
    return [box];
  });
  return words.includes("world") ? "world" : boxes;
}

/** Reads from a file somewhere, such as one on another server. */
export type Read = (from: number, length: number) => Promise<Uint8Array>;
export interface Published {
  /** The day of it, such as 20270131. */
  day: string;
  size: number;
  read: Read;
}
/** The newest one there is. */
export async function newest(get: typeof fetch = fetch): Promise<Published> {
  const again = async (path: string, init: RequestInit = {}): Promise<Response> => {
    for (let wait = 1000; ; wait *= 2) {
      const res = await get(PUBLISHED + path, init).catch(() => null);
      if (res?.ok) return res;
      if (wait > 16_000 || (res && res.status < 500 && res.status !== 429)) return fail("refused", `OpenFreeMap does not give its map now${res ? ` (${res.status})` : ""}`, "Try again later. What has arrived stays.");
      await new Promise((next) => setTimeout(next, wait));
    }
  };
  const list = (await (await again("files.txt")).text()).split("\n");
  const path = list.filter((l) => /^areas\/planet\/\d{8}_\w+\/tiles\.pmtiles$/.test(l) && list.includes(l.replace("tiles.pmtiles", "done"))).sort().at(-1) ?? fail("refused", "OpenFreeMap publishes no map to copy now", "Try again later.");
  const read: Read = async (from, length) => {
    const res = await again(path, { headers: { Range: `bytes=${from}-${from + length - 1}` } });
    // Whoever takes no notice of the range would send all of it.
    if (res.status !== 206) { await res.body?.cancel(); return fail("refused", "OpenFreeMap does not give parts of its map now", "Try again later."); }
    return new Uint8Array(await res.arrayBuffer());
  };
  const probe = await again(path, { headers: { Range: "bytes=0-0" } });
  await probe.arrayBuffer();
  return { day: path.split("/")[2]!.slice(0, 8), size: Number(probe.headers.get("Content-Range")?.split("/")[1]), read };
}

const through = async (bytes: Uint8Array, by: CompressionStream | DecompressionStream) => new Uint8Array(await new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(by)).arrayBuffer());
const gunzip = (bytes: Uint8Array) => through(bytes, new DecompressionStream("gzip"));
const gzip = (bytes: Uint8Array) => through(bytes, new CompressionStream("gzip"));

/** Lines of a directory: which tile, how many after it are the same, and where it lies. A run of 0 leads to another directory. */
interface Entry { id: number; run: number; length: number; offset: number }
function entriesOf(bytes: Uint8Array): Entry[] {
  let p = 0;
  const number = () => { let v = 0, by = 1, c: number; do { c = bytes[p++]!; v += (c & 127) * by; by *= 128; } while (c > 127); return v; };
  const out: Entry[] = Array.from({ length: number() }, () => ({ id: 0, run: 0, length: 0, offset: 0 }));
  let id = 0;
  for (const e of out) e.id = id += number();
  for (const e of out) e.run = number();
  for (const e of out) e.length = number();
  let end = 0;
  for (const e of out) { const at = number(); e.offset = at ? at - 1 : end; end = e.offset + e.length; }
  return out;
}
function bytesOf(entries: Entry[]): Uint8Array {
  const out: number[] = [];
  const number = (v: number) => { while (v > 127) { out.push((v % 128) + 128); v = Math.floor(v / 128); } out.push(v); };
  number(entries.length);
  entries.forEach((e, i) => number(e.id - (entries[i - 1]?.id ?? 0)));
  for (const e of entries) number(e.run);
  for (const e of entries) number(e.length);
  entries.forEach((e, i) => { const before = entries[i - 1]; number(before && before.offset + before.length === e.offset ? 0 : e.offset + 1); });
  return Uint8Array.from(out);
}
const NUMBERS = ["root", "rootLength", "meta", "metaLength", "leaves", "leavesLength", "data", "dataLength", "addressed", "entries", "contents"] as const;
type Header = Record<(typeof NUMBERS)[number], number>;
function headerOf(bytes: Uint8Array): Header {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  // Version 3, directories and tiles packed with gzip, tiles of vectors.
  if (new TextDecoder().decode(bytes.subarray(0, 7)) !== "PMTiles" || bytes[7] !== 3 || bytes[97] !== 2 || bytes[98] !== 2 || bytes[99] !== 1) return fail("refused", "OpenFreeMap publishes its map in another form now", "A newer Banto may know it: banto upgrade.");
  return Object.fromEntries(NUMBERS.map((name, i) => [name, Number(view.getBigUint64(8 + i * 8, true))])) as Header;
}

/** The number of a tile, along a curve that keeps neighbours together (Hilbert), after all tiles of the zooms before. */
export function tileId(z: number, x: number, y: number): number {
  let id = (4 ** z - 1) / 3;
  for (let s = 2 ** (z - 1); s >= 1; s /= 2) {
    const [right, down] = [x & s ? 1 : 0, y & s ? 1 : 0];
    id += s * s * ((3 * right) ^ down);
    if (!down) {
      if (right) { x = s - 1 - (x & (s - 1)); y = s - 1 - (y & (s - 1)); }
      [x, y] = [y, x];
    }
  }
  return id;
}
/** The numbers of all tiles of an area at one zoom, from the first of a stretch to the one after its last. */
export function stretches(z: number, boxes: Box[]): [number, number][] {
  const wide = 2 ** z;
  const across = (lon: number) => ((lon + 180) / 360) * wide;
  const down = (lat: number) => { const r = (Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180; return ((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * wide; };
  const tiles = boxes.map(([w, s, e, n]) => [Math.floor(across(w)), Math.floor(down(n)), Math.min(wide - 1, Math.floor(across(e))), Math.min(wide - 1, Math.floor(down(s)))]);
  const out: [number, number][] = [];
  // A square whose side is a power of two is one stretch of the curve. So only squares on the edge are taken apart.
  const square = (x: number, y: number, side: number): void => {
    const touching = tiles.filter(([l, t, r, b]) => x <= r! && x + side > l! && y <= b! && y + side > t!);
    if (!touching.length) return;
    if (side === 1 || touching.some(([l, t, r, b]) => x >= l! && x + side - 1 <= r! && y >= t! && y + side - 1 <= b!)) {
      const first = (4 ** z - 1) / 3;
      const at = tileId(z, x, y) - first;
      const from = first + at - (at % (side * side));
      out.push([from, from + side * side]);
      return;
    }
    const half = side / 2;
    for (const [dx, dy] of [[0, 0], [half, 0], [0, half], [half, half]] as const) square(x + dx, y + dy, half);
  };
  square(0, 0, wide);
  return joined(out);
}
const joined = (list: [number, number][]) => {
  const out: [number, number][] = [];
  for (const [from, to] of list.sort((a, b) => a[0] - b[0])) { const last = out.at(-1); if (last && from <= last[1]) last[1] = Math.max(last[1], to); else out.push([from, to]); }
  return out;
};
/** Does several things at a time, and gives what came of them in their order. */
async function together<T, R>(list: T[], work: (one: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (next < list.length) { const i = next++; out[i] = await work(list[i]!); } }));
  return out;
}
/** Pieces that lie near each other, as one request each. */
function requests<T extends { offset: number; length: number }>(pieces: T[]): { from: number; to: number; pieces: T[] }[] {
  const out: { from: number; to: number; pieces: T[] }[] = [];
  for (const piece of [...pieces].sort((a, b) => a.offset - b.offset)) {
    const last = out.at(-1);
    if (last && piece.offset - last.to < GAP && piece.offset - last.from < 16 * 1024 * 1024) { last.to = Math.max(last.to, piece.offset + piece.length); last.pieces.push(piece); }
    else out.push({ from: piece.offset, to: piece.offset + piece.length, pieces: [piece] });
  }
  return out;
}

/** The file of an area: how large it is, and how to read any part of it. Nothing but directories is fetched before somebody reads. */
export async function region(world: Pick<Published, "size" | "read">, area: Box[] | "world"): Promise<{ size: number; read: Read }> {
  if (area === "world") return world;
  const start = await world.read(0, FIRST);
  const header = headerOf(start);
  const wanted = joined(Array.from({ length: start[101]! + 1 }, (_, z) => stretches(z, z <= WORLD_TO ? [[-180, -90, 180, 90]] : area)).flat());
  /** Whether any of the tiles from one number to another is wanted. */
  const meets = (from: number, to: number) => { let [low, high] = [0, wanted.length]; while (low < high) { const middle = (low + high) >> 1; if (wanted[middle]![1] > from) high = middle; else low = middle + 1; } return low < wanted.length && wanted[low]![0] < to; };
  const found: Entry[] = [];
  let level = [entriesOf(await gunzip(start.subarray(header.root, header.root + header.rootLength)))];
  while (level.length) {
    const deeper: Entry[] = [];
    for (const entries of level) entries.forEach((e, i) => {
      // A directory goes up to where the next one begins. Of the last nobody knows, so it is read.
      if (e.run === 0) { if (meets(e.id, entries[i + 1]?.id ?? Number.POSITIVE_INFINITY)) deeper.push(e); }
      else if (meets(e.id, e.id + e.run)) found.push(e);
    });
    const read = await together(requests(deeper), async ({ from, to, pieces }) => {
      const bytes = await world.read(header.leaves + from, to - from);
      return Promise.all(pieces.map(async (e) => entriesOf(await gunzip(bytes.subarray(e.offset - from, e.offset - from + e.length)))));
    });
    level = read.flat();
  }
  found.sort((a, b) => a.id - b.id);

  // Tiles that are the same, such as those of the open sea, are there once.
  const places = new Map<number, number>();
  const pieces: { offset: number; length: number; at: number }[] = [];
  let length = 0;
  const entries = found.map((e) => {
    let at = places.get(e.offset);
    if (at === undefined) {
      places.set(e.offset, (at = length));
      const last = pieces.at(-1);
      if (last && last.offset + last.length === e.offset) last.length += e.length;
      else pieces.push({ offset: e.offset, length: e.length, at });
      length += e.length;
    }
    return { ...e, offset: at };
  });
  const meta = await world.read(header.meta, header.metaLength);
  const { root, leaves } = await directories(entries);
  const [metaAt, leavesAt] = [HEADER + root.length, HEADER + root.length + meta.length];
  const data = leavesAt + leaves.length;
  const head = new Uint8Array(data);
  head.set(start.subarray(0, HEADER));
  const numbers: Header = { root: HEADER, rootLength: root.length, meta: metaAt, metaLength: meta.length, leaves: leavesAt, leavesLength: leaves.length, data, dataLength: length, addressed: entries.reduce((n, e) => n + e.run, 0), entries: entries.length, contents: places.size };
  const view = new DataView(head.buffer);
  NUMBERS.forEach((name, i) => view.setBigUint64(8 + i * 8, BigInt(numbers[name]), true));
  head.set(root, HEADER);
  head.set(meta, metaAt);
  head.set(leaves, leavesAt);

  return {
    size: data + length,
    async read(from, long) {
      const out = new Uint8Array(long);
      if (from < data) out.set(head.subarray(from, Math.min(data, from + long)));
      const [first, end] = [from - data, from - data + long];
      const asked = pieces.filter((p) => p.at < end && p.at + p.length > first).map((p) => {
        const skip = Math.max(0, first - p.at);
        return { offset: p.offset + skip, length: Math.min(p.length, end - p.at) - skip, at: p.at + skip - first };
      });
      await together(requests(asked), async (r) => {
        const bytes = await world.read(header.data + r.from, r.to - r.from);
        for (const p of r.pieces) out.set(bytes.subarray(p.offset - r.from, p.offset - r.from + p.length), p.at);
      });
      return out;
    },
  };
}
/** Directories so large that the first one, which leads to the others, stays small. */
async function directories(entries: Entry[]): Promise<{ root: Uint8Array; leaves: Uint8Array }> {
  for (let many = 4096; ; many *= 2) {
    const [parts, lead]: [Uint8Array[], Entry[]] = [[], []];
    let offset = 0;
    for (let i = 0; i < entries.length; i += many) {
      const part = await gzip(bytesOf(entries.slice(i, i + many)));
      lead.push({ id: entries[i]!.id, run: 0, length: part.length, offset });
      parts.push(part);
      offset += part.length;
    }
    const root = await gzip(bytesOf(lead));
    if (root.length > FIRST - HEADER) continue;
    const leaves = new Uint8Array(offset);
    lead.forEach((l, i) => leaves.set(parts[i]!, l.offset));
    return { root, leaves };
  }
}
