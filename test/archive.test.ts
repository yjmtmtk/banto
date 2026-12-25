import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDb } from "../src/node.ts";
import { call, callAndWait } from "../src/ops.ts";
import { PLUGINS } from "../src/plugins.ts";
import { keep } from "../src/rewind.ts";
import { filter, mayHold, shelve } from "../src/stacks.ts";
import type { Blobs } from "../src/store.ts";
import { DAY } from "../src/time.ts";
import type { Actor, Data } from "../src/types.ts";
import { ARCHIVED, FORMAT } from "../src/version.ts";
import { Workspace } from "../src/workspace.ts";
import { dice } from "./dice.ts";
import { banto, inUse, open, owner, refuses } from "./helpers.ts";

const PUBLIC: Actor = { id: "public", name: "", role: "public", kind: "public" };
const blueprint = {
  name: "x", timezone: "Asia/Tokyo",
  collections: {
    orders: { title: "name", fields: { name: { type: "text" }, slug: { type: "text", unique: true }, state: { type: "select", options: ["new", "sent"] }, cost: { type: "number" }, count: { type: "rollup", from: "lines", via: "order", op: "count" } } },
    lines: { fields: { order: { type: "ref", to: "orders", required: true }, qty: { type: "number" }, note: { type: "text" } } },
    secrets: { fields: { text: { type: "text" } } },
  },
  actions: { sell: { input: { name: { type: "text" }, n: { type: "number" } }, steps: [{ create: "orders", as: "o", set: { name: "=input.name" } }, { create: "lines", set: { order: "=o.id", qty: "=input.n" } }, { create: "lines", set: { order: "=o.id", qty: 1 } }] } },
  roles: {
    staff: { journal: true, can: { orders: { read: { fields: ["name", "state"] }, create: true, update: true }, lines: { read: { where: "qty > 2" }, create: true, update: true } }, run: { sell: true } },
    clerk: { undo: true, can: { orders: true, lines: true }, run: { sell: true } },
    public: { can: { orders: { read: { where: "state == 'sent'" } } } },
  },
  plugins: { site: {} },
};

/** A store in memory. */
function shelfOf() {
  const kept = new Map<string, Uint8Array>();
  const store = { fails: false, reads: 0, wrong: false };
  const blobs = {
    name: "own",
    put: async (id: string, body: Uint8Array) => { if (store.fails) throw new Error("full"); kept.set(id, body); },
    get: async (id: string) => (store.reads++, store.wrong ? kept.values().next().value : kept.get(id)) ?? null,
    delete: async (id: string) => void kept.delete(id),
  } as unknown as Blobs;
  return { kept, blobs, store };
}

/** Opens a copy of the database as it is, with a store of its own. */
function twin(from: { db: { all(sql: string, ...p: any[]): unknown } }, now: () => Date, rows = 40) {
  const folder = mkdtempSync(join(tmpdir(), "banto-archive-"));
  from.db.all("VACUUM INTO ?", join(folder, "x.db"));
  const db = openDb(join(folder, "x.db"));
  const workspace = new Workspace(db, now, PLUGINS);
  const place = shelfOf();
  workspace.shelf.useStores({ blobs: place.blobs });
  workspace.stacks.limits = { rows, stay: 5 };
  return {
    db, workspace, ...place, folder,
    go: (actor: Actor, op: string, input: Data = {}) => callAndWait(workspace, actor, op, input) as Promise<any>,
    async shelve() {
      workspace.stacks.replan();
      await shelve(workspace, place.blobs);
    },
    end: () => (db.close(), rmSync(folder, { recursive: true, force: true })),
  };
}
const rowsIn = (db: { all(sql: string, ...p: any[]): any[] }, table: string) => Number(db.all(`SELECT count(*) n FROM ${table}`)[0]!.n);
/** Both answers, or both refusals. */
const outcome = async (run: () => unknown) => { try { return JSON.parse(JSON.stringify(await run())) as Data; } catch (e) { return { refused: (e as Error).message }; } };

/** Months of ordinary work. */
function lived(seed: number, count: number) {
  const s = open(blueprint, "2026-01-01T00:00:00.000Z");
  inUse(s.workspace);
  const { upTo, one: pick } = dice(seed);
  const roll = () => upTo(1e6) / 1e6;
  const people = [owner, banto, s.member("sato", "staff"), s.member("ken", "clerk")];
  const orders: string[] = [], lines: string[] = [], txs: string[] = [];
  for (let i = 0; i < count; i++) {
    s.advance(roll() * 2 * (300 / count) * DAY);
    const actor = pick(people);
    const what = roll();
    try {
      let r: any;
      if (!orders.length || what < 0.2) orders.push((r = s.do(actor, "create", { collection: "orders", data: { name: `n${i}`, ...(actor.id === "sato" ? {} : { slug: `s${i}` }) } })).record.id);
      else if (what < 0.35) r = s.do(actor, "sell", { name: `sold ${i}`, n: i % 7 });
      else if (what < 0.5) lines.push((r = s.do(actor, "create", { collection: "lines", data: { order: pick(orders), qty: i % 5, note: `note ${i}` } })).record.id);
      else if (what < 0.75) r = s.do(pick([owner, banto, people[3]!]), "update", { collection: "orders", id: pick(orders), data: pick([{ slug: `s${i}` }, { state: "sent" }, { state: "new" }, { cost: i }, { name: `m${i}` }]) });
      else if (what < 0.85 && lines.length) r = s.do(owner, "delete", { collection: "lines", id: pick(lines) });
      else if (what < 0.92) r = s.do(owner, "undo", { change: pick(txs) });
      else r = s.do(owner, "create", { collection: "secrets", data: { text: `t${i}` } });
      txs.push(r.change);
    } catch (e) {
      if (!("code" in (e as object))) throw e;
    }
  }
  return { s, people, orders, lines, txs, pick };
}

/** ARCHIVE=20 tries that many made-up histories. FROM says where to begin. */
const FROM = Number(process.env.FROM ?? 7);
for (let seed = FROM; seed < FROM + Number(process.env.ARCHIVE ?? 1); seed++) test(`whatever is asked, a workspace with an archive answers like one that keeps everything (${seed})`, async () => {
  const { s, people, orders, txs, pick } = lived(seed, 400);
  const now = () => new Date(s.clock.now);
  s.advance(5 * DAY);
  s.do(owner, "apply", { patch: { archive: { journal: "90d" } } });
  const [a, b] = [twin(s, now), twin(s, now)];
  try {
    const all = rowsIn(a.db, "journal");
    await b.shelve();
    assert.ok(rowsIn(b.db, "stacks") >= 4 && rowsIn(b.db, "journal") < all / 1.5, `${rowsIn(b.db, "stacks")} files, ${rowsIn(b.db, "journal")} of ${all} rows left`);
    assert.equal(b.db.all("SELECT sum(count) n FROM stacks")[0]!.n, all - rowsIn(b.db, "journal"));
    /** All pages, however they are cut. */
    const pages = async (t: typeof a, actor: Actor, op: string, input: Data, key: string) => {
      const found: Data[] = [];
      let more: unknown;
      for (let n = 0; n < 200; n++) {
        const r = (await outcome(() => t.go(actor, op, { ...input, ...(more ? { before: more } : {}) }))) as any;
        if (r.refused) return r;
        found.push(...r[key]);
        if (!(more = r.next)) return found;
      }
      assert.fail("no end of pages");
    };
    const same = async (actor: Actor, op: string, input: Data, key: string) => {
      const [x, y] = [await pages(a, actor, op, input, key), await pages(b, actor, op, input, key)];
      assert.deepEqual(y, x, `${actor.id} ${op} ${JSON.stringify(input)}`);
      return x as Data[];
    };
    const everyone = [...people, PUBLIC];
    let seen = 0;
    for (const actor of everyone) {
      for (const id of orders.slice(0, 40)) {
        seen += (await same(actor, "history", { collection: "orders", id, limit: 3 }, "versions")).length ?? 0;
        await same(actor, "changes", { state: "done", collection: "orders", id, limit: 2 }, "changes");
        for (const input of [{ version: 1 }, { version: 2, compare: 1 }, { version: 1, compare: 0 }, { version: 99 }])
          assert.deepEqual(await outcome(() => b.go(actor, "history", { collection: "orders", id, ...input })), await outcome(() => a.go(actor, "history", { collection: "orders", id, ...input })));
      }
      for (const input of [{}, { by: "ken" }, { collection: "lines" }, { by: "sato", collection: "orders" }]) await same(actor, "changes", { state: "done", limit: 30, ...input }, "changes");
      for (const change of [...txs.slice(0, 120), "tx_nothing", "tx_0000000000000000000000"])
        assert.deepEqual(await outcome(() => b.go(actor, "changes", { change })), await outcome(() => a.go(actor, "changes", { change })), `${actor.id} ${change}`);
    }
    assert.ok(seen > 200 && b.store.reads > 300 && !a.store.reads);
    // Earlier addresses lead on.
    const addresses = s.db.all("SELECT DISTINCT before->>'$.slug' v FROM journal WHERE collection = 'orders' AND before->>'$.slug' IS NOT after->>'$.slug'").map((r) => String(r.v));
    let led = 0;
    for (const value of addresses) {
      const to = a.workspace.former(PUBLIC, "orders", "slug", value);
      if (to) led++;
      assert.equal(b.workspace.former(PUBLIC, "orders", "slug", value), to);
    }
    if (seed === 7) assert.ok(led > 2 && rowsIn(b.db, "former") > 5);
    // Reading left nothing behind.
    assert.equal(b.db.all("SELECT sum(count) n FROM stacks")[0]!.n, all - rowsIn(b.db, "journal"));
    // Taking back and going back works on what is in the archive.
    let done = 0;
    for (let i = 0; i < 120; i++) {
      const [actor, change, id] = [pick(people), pick(txs), pick(orders)];
      const [op, input] = i % 2 ? ["undo", { change, leaveChanged: true }] as const : ["restore", { collection: "orders", id, version: 1 + (i % 3) }] as const;
      const [x, y] = [await outcome(() => a.go(actor, op, input)), await outcome(() => b.go(actor, op, input))];
      const plain = (r: any) => JSON.stringify(r).replace(/tx_\w+/g, (id) => (txs.includes(id) ? id : "tx"));
      assert.equal(plain(y), plain(x), `${actor.id} ${op} ${JSON.stringify(input)}`);
      if (x.change) done++;
      const state = (t: typeof a) => ["orders", "lines"].map((c) => t.db.all(`SELECT id, version, data, deleted_at IS NULL alive FROM c_${c} ORDER BY id`));
      assert.deepEqual(state(b), state(a));
    }
    assert.ok(done > 15, `${done} went through`);
  } finally {
    a.end(), b.end();
  }
});

test("nothing moves without a rule or a store, and nothing goes before the file is safe", async () => {
  const { s } = lived(3, 120);
  const t = twin(s, () => new Date(s.clock.now), 30);
  try {
    const all = rowsIn(t.db, "journal");
    s.advance(400 * DAY);
    await t.shelve();
    assert.equal(rowsIn(t.db, "journal"), all, "no rule");
    assert.equal(t.workspace.stacks.nextWake(), null);
    for (const journal of ["1d", "89d", "year", 5]) refuses("invalid", () => call(t.workspace, owner, "apply", { patch: { archive: { journal } } }));
    assert.equal((call(t.workspace, banto, "apply", { patch: { archive: { journal: "365d" } } }) as Data).state, undefined, "asks nobody");
    await shelve(t.workspace, null);
    assert.equal(rowsIn(t.db, "stacks"), 0, "no store");
    t.store.fails = true;
    const { error } = console;
    console.error = () => {};
    await t.shelve();
    assert.equal(rowsIn(t.db, "journal"), all + 1);
    assert.match(String(t.workspace.shelf.problem), /full/);
    assert.ok(t.workspace.stacks.nextWake()! > s.clock.now.getTime() + 60_000, "rests a while");
    [t.store.fails, t.store.wrong] = [false, true];
    t.kept.set("other", new Uint8Array([1]));
    t.workspace.shelf.rest(null);
    await t.shelve();
    console.error = error;
    assert.equal(rowsIn(t.db, "journal"), all + 1, "what came back was something else");
    t.store.wrong = false;
    t.workspace.shelf.rest(null);
    // Erased between writing the file and taking the rows out.
    const id = String(t.db.all("SELECT record FROM journal WHERE collection = 'secrets' ORDER BY seq LIMIT 1")[0]!.record);
    const load = t.workspace.stacks.next()!;
    call(t.workspace, owner, "delete", { collection: "secrets", id });
    call(t.workspace, owner, "purge", { collection: "secrets", id });
    assert.equal(t.workspace.stacks.settle(load, { id: "file_x", size: 1 }, "own"), false);
    await t.shelve();
    assert.ok(rowsIn(t.db, "journal") < all / 2);
    // The rest goes once it has waited long enough, and the workspace knows when to look.
    const next = t.workspace.stacks.nextWake()!;
    assert.ok(next > s.clock.now.getTime());
  } finally {
    t.end();
  }
});

test("an empty journal is not a new workspace: the blueprint still asks", async () => {
  const s = open({ name: "x", collections: { a: { fields: { t: { type: "text" } } } }, roles: { staff: { can: { a: "read" } } } }, "2026-01-01T00:00:00.000Z");
  s.do(owner, "create", { collection: "a", data: { t: "x" } });
  s.do(owner, "apply", { patch: { archive: { journal: "90d" } } });
  const t = twin(s, () => new Date(s.clock.now));
  try {
    t.workspace.stacks.limits.stay = 0;
    const wider = { patch: { roles: { staff: { can: { a: true } } } } };
    assert.equal(call(t.workspace, banto, "apply", { ...wider, preview: true }) && (call(t.workspace, banto, "apply", { ...wider, preview: true }) as any).needsApproval?.length > 0, true);
    s.advance(200 * DAY);
    await t.shelve();
    assert.equal(rowsIn(t.db, "journal"), 0);
    assert.equal((call(t.workspace, banto, "apply", wider) as Data).state, "waiting");
  } finally {
    t.end();
  }
});

test("a new name of a field and a purge reach what is in the archive", async () => {
  const s = open(blueprint, "2026-01-01T00:00:00.000Z");
  const make = (name: string) => s.do(owner, "create", { collection: "orders", data: { name, slug: name, state: "sent" } }).record.id;
  const [kim, lee] = [make("Kim"), make("Lee")];
  for (let i = 0; i < 10; i++) for (const id of [kim, lee]) s.do(owner, "update", { collection: "orders", id, reason: `reason ${i}`, data: { name: `${id === kim ? "Kim" : "Lee"} ${i}`, slug: `${id === kim ? "kim" : "lee"}-${i}` } });
  s.do(owner, "apply", { patch: { archive: { journal: "90d" } } });
  s.advance(200 * DAY);
  const t = twin(s, () => new Date(s.clock.now), 8);
  try {
    await t.shelve();
    assert.ok(rowsIn(t.db, "stacks") >= 2);
    call(t.workspace, owner, "apply", { patch: { collections: { orders: { title: "who", fields: { name: null, who: { type: "text" } } }  }, roles: { staff: { can: { orders: { read: { fields: ["who", "state"] } } } } }, actions: { sell: { steps: [{ create: "orders", as: "o", set: { who: "=input.name" } }] } } }, rename: { "orders.name": "who" } });
    const old = await t.go(owner, "history", { collection: "orders", id: lee, version: 1 });
    assert.equal(old.record.who, "Lee");
    assert.equal(old.record.name, undefined);
    // Going back to it writes the field by its new name.
    await t.go(owner, "restore", { collection: "orders", id: lee, version: 1 });
    assert.equal((await t.go(owner, "get", { collection: "orders", id: lee })).record.who, "Lee");

    call(t.workspace, owner, "delete", { collection: "orders", id: kim });
    const files = [...t.kept.keys()];
    call(t.workspace, owner, "purge", { collection: "orders", id: kim });
    // At once in every answer, and a moment later in the files.
    const list = JSON.stringify((await t.go(owner, "changes", { state: "done", limit: 200 })).changes);
    assert.ok(!list.includes("Kim") && !list.includes("kim-") && list.includes("Lee"));
    assert.equal(t.workspace.stacks.nextWake(), s.clock.now.getTime());
    await t.shelve();
    assert.equal(t.workspace.stacks.stained(), null);
    for (const { id, store } of t.workspace.shelf.gone()) assert.equal(store, "own"), await t.blobs.delete(id), t.workspace.shelf.forget(id);
    const { gunzipSync } = await import("node:zlib");
    const text = [...t.kept.values()].map((f) => gunzipSync(f).toString()).join("\n");
    assert.ok(!/kim/i.test(text) && text.includes("Lee"));
    assert.ok([...t.kept.keys()].some((f) => !files.includes(f)));
    assert.equal((await t.go(owner, "history", { collection: "orders", id: lee, version: 2 })).record.who, "Lee 0");
    // Nobody deletes the archive like any other file.
    refuses("refused", () => call(t.workspace, owner, "delete_file", { id: [...t.kept.keys()][0]! }), /archive/);
    t.workspace.shelf.sweep(new Date(s.clock.now.getTime() + 9999 * DAY));
    assert.equal(t.workspace.shelf.gone().length, 0, "unused files go, the archive stays");
    assert.ok((await t.go(owner, "files", {})).files.every((f: any) => f.usedIn[0].archive));
  } finally {
    t.end();
  }
});

test("going back in time: the archive fits the journal again, also when files were written anew since", async () => {
  const { s, orders } = lived(5, 150);
  s.do(owner, "apply", { patch: { archive: { journal: "90d" } } });
  s.advance(5 * DAY);
  const now = () => new Date(s.clock.now);
  const t = twin(s, now, 10);
  let back: ReturnType<typeof twin> | undefined;
  try {
    // Some of it is in the archive at the moment the database goes back to.
    const limit = t.workspace.stacks.limits;
    await t.shelve();
    const before = rowsIn(t.db, "stacks");
    const then = now().toISOString();
    back = twin(t, now, limit.rows);
    for (const [id, body] of t.kept) back.kept.set(id, body);
    // Since then more moved, and one was erased.
    s.advance(25 * DAY);
    const gone = orders.find((id) => t.db.all("SELECT 1 FROM c_orders WHERE id = ? AND deleted_at IS NULL", id).length && !t.db.all("SELECT 1 FROM c_lines WHERE data->>'$.order' = ? AND deleted_at IS NULL", id).length)!;
    call(t.workspace, owner, "delete", { collection: "orders", id: gone });
    call(t.workspace, owner, "purge", { collection: "orders", id: gone });
    await t.shelve();
    assert.ok(rowsIn(t.db, "stacks") > before);
    for (const { id } of t.workspace.shelf.gone()) await t.blobs.delete(id), t.workspace.shelf.forget(id);
    // The store is as it is now, the database as it was then.
    back.kept.clear();
    for (const [id, body] of t.kept) back.kept.set(id, body);
    back.workspace.eraser.afterReturn(JSON.parse(JSON.stringify(keep(t.db, { token: "t", at: now().toISOString(), to: then, undo: "u" }))));
    assert.equal(rowsIn(back.db, "stacks WHERE back IS NULL"), before);
    assert.equal(rowsIn(back.db, "stacks WHERE back IS NOT NULL"), rowsIn(t.db, "stacks") - before);
    const pages = async (w: ReturnType<typeof twin>) => {
      const found: string[] = [];
      for (let next: unknown; ; ) {
        const r = await w.go(owner, "changes", { state: "done", limit: 100, ...(next ? { before: next } : {}) });
        found.push(...r.changes.map((c: Data) => c.change));
        if (!(next = r.next)) return found;
      }
    };
    const [was, is] = [await pages(t), await pages(back)];
    assert.equal(new Set(is).size, is.length, "nothing twice");
    assert.deepEqual(is.slice(1), was.slice(was.length - is.length + 1), "and nothing missing");
    assert.ok(!JSON.stringify((await outcome(() => back!.go(owner, "history", { collection: "orders", id: gone })))).includes("version"));
    // It moves again, and once it is certain that nobody goes forth again, the files left over go.
    await back.shelve();
    assert.equal((await pages(back)).length, is.length);
    s.advance(32 * DAY);
    back.workspace.tick();
    assert.equal(rowsIn(back.db, "stacks WHERE back IS NOT NULL"), 0);
    assert.ok(back.workspace.shelf.gone().length > 0);
  } finally {
    t.end(), back?.end();
  }
});

test("an import that is in the archive is not taken back in half", async () => {
  const s = open(blueprint, "2026-01-01T00:00:00.000Z");
  s.do(owner, "apply", { patch: { archive: { journal: "90d" } } });
  const t = twin(s, () => new Date(s.clock.now), 50);
  try {
    const csv = `name\n${Array.from({ length: 330 }, (_, i) => `n${i}`).join("\n")}\n`;
    t.kept.set("file_a", new TextEncoder().encode(csv));
    t.workspace.shelf.add(owner, { id: "file_a", name: "a.csv", type: "text/csv", size: csv.length });
    const made = await t.go(owner, "import_csv", { file: "file_a", collection: "orders" });
    assert.equal(made.created, 330, JSON.stringify(made));
    s.advance(200 * DAY);
    t.workspace.stacks.limits.stay = 100;
    await t.shelve();
    assert.ok(rowsIn(t.db, "journal") >= 100 && rowsIn(t.db, "stacks") > 3);
    assert.match(String((await outcome(() => t.go(owner, "undo", { change: made.change }))).refused), /in the archive/);
    assert.equal(rowsIn(t.db, "c_orders WHERE deleted_at IS NULL"), 330);
    // Where nobody can wait for files, the answer says so instead of claiming there is nothing.
    refuses("refused", () => call(t.workspace, owner, "undo", { change: made.change }), /archive/);
  } finally {
    t.end();
  }
});

test("an engine that does not know the archive is kept out only once something is in it", async () => {
  const s = open(blueprint, "2026-01-01T00:00:00.000Z");
  s.do(owner, "apply", { patch: { archive: { journal: "90d" } } });
  s.do(owner, "create", { collection: "orders", records: Array.from({ length: 100 }, (_, i) => ({ name: `n${i}` })) });
  const t = twin(s, () => new Date(s.clock.now)), other = openDb(":memory:");
  try {
    await t.shelve();
    assert.equal(t.workspace.format, FORMAT, "the setting alone changes nothing");
    s.advance(200 * DAY);
    await t.shelve();
    assert.ok(rowsIn(t.db, "stacks") > 0);
    assert.equal(t.workspace.format, ARCHIVED);
    assert.equal(new Workspace(t.db, () => new Date(s.clock.now), PLUGINS).format, ARCHIVED, "opening it again leaves that");
    // An export takes it along.
    const tables: Record<string, unknown[]> = {};
    for (const table of (call(t.workspace, owner, "dump", {}) as { tables: string[] }).tables) tables[table] = (call(t.workspace, owner, "dump", { table }) as { rows: unknown[] }).rows;
    const there = new Workspace(other, () => new Date(s.clock.now), PLUGINS);
    call(there, owner, "load", { tables });
    assert.equal(there.format, ARCHIVED);
  } finally {
    t.end(), other.close();
  }
});

test("the filter never misses, and is rarely wrong", () => {
  const keys = Array.from({ length: 6000 }, (_, i) => `lines_${(i * 7919).toString(36).padStart(9, "0")}${i}`);
  const marks = Buffer.from(filter(keys.slice(0, 3000)), "base64");
  assert.ok(keys.slice(0, 3000).every((k) => mayHold(marks, k)));
  const wrong = keys.slice(3000).filter((k) => mayHold(marks, k)).length;
  assert.ok(wrong < 90, `${wrong} of 3000`);
});
