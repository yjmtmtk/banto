import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { api, type Request_ } from "../src/connect.ts";
import { handle } from "../src/http.ts";
import { exportTo, importFrom } from "../src/transfer.ts";
import type { SqlRow } from "../src/sql.ts";
import type { Data } from "../src/types.ts";
import { work } from "../src/work.ts";
import { Workspace } from "../src/workspace.ts";
import { assertSpelled, assertTotals, banto, inUse, open, owner, refuses } from "./helpers.ts";

const blueprint: Data = {
  name: "Office", timezone: "Asia/Tokyo",
  collections: {
    customers: { similar: ["name"], fields: { name: { type: "text" }, tags: { type: "select", options: ["a", "b"], multiple: true }, sum: { type: "rollup", from: "quotes", via: "customer", op: "sum", field: "total" }, most: { type: "rollup", from: "quotes", via: "customer", op: "max", field: "total" } } },
    quotes: { search: true, lock: { when: "state == 'sent'" }, fields: { customer: { type: "ref", to: "customers" }, total: { type: "number" }, state: { type: "select", options: ["draft", "sent"], default: "draft" }, to: { type: "formula", expr: "customer.name" }, memo: { type: "text" } } },
  },
  jobs: { night: { at: "03:00", run: "sweep" } },
  actions: { sweep: { steps: [{ create: "customers", set: { name: "swept" } }] } },
};
type Tables = Record<string, SqlRow[]>;
type Shop = ReturnType<typeof open>;
function office(quotes = 60, memo = "") {
  const s = open(blueprint);
  inUse(s.workspace);
  s.do(owner, "save_member", { id: "mika", name: "Mika", role: "owner", kind: "person" });
  const ids = s.do(banto, "create", { collection: "customers", records: Array.from({ length: 12 }, (_, n) => ({ name: `ﾔﾏﾀﾞ ${n}`, tags: n % 2 ? ["a"] : ["a", "b"] })) }).ids as string[];
  for (let at = 0; at < quotes; at += 500)
    s.do(banto, "create", { collection: "quotes", records: Array.from({ length: Math.min(500, quotes - at) }, (_, n) => ({ customer: ids[n % 11], total: (at + n) / 4, memo: `${memo}${at + n}`, state: n % 3 ? "draft" : "sent" })) });
  s.do(banto, "delete", { collection: "customers", id: ids[11]! });
  return s;
}
const dumped = (s: Shop): Tables => Object.fromEntries((s.do(owner, "dump").tables as string[]).map((table) => {
  const rows: SqlRow[] = [];
  for (let offset: number | null = 0; offset !== null; ) {
    const page = s.do(owner, "dump", { table, offset }) as { rows: SqlRow[]; next: number | null };
    rows.push(...page.rows);
    offset = page.next;
  }
  return [table, rows];
}));
/** Everything in the database, but for the insides of indexes, which differ by the order things came in. */
const whole = (s: Shop) => {
  while (s.workspace.nextWake() === s.clock.now.getTime()) s.workspace.tick();
  return s.db.all("SELECT name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE 'p:%' ORDER BY name").map(({ name, sql }) => [name, sql, String(sql).startsWith("CREATE TABLE") ? s.db.all(`SELECT * FROM "${String(name)}"`).map((r) => JSON.stringify(r)).sort() : null]);
};
const inParts = (tables: Tables, size: number): Tables[] => {
  const parts: Tables[] = [{}];
  let n = 0;
  for (const [name, rows] of Object.entries(tables)) for (const row of rows) {
    if (n++ && n % size === 0) parts.push({});
    (parts.at(-1)![name] ??= []).push(row);
  }
  return parts;
};

test("a workspace that comes in parts is the same as one that comes at once, and nothing counts before the last", async () => {
  const from = office();
  const tables = dumped(from);
  const once = open();
  assert.deepEqual(once.do(owner, "load", { tables }), { loaded: 72, revision: 1 });
  const parts = inParts(tables, 23);
  assert.ok(parts.length > 6);
  const s = open();
  const send = (n: number, more: Data = {}) => call(s, { tables: parts[n - 1] ?? {}, run: "one", part: n, ...(n === parts.length ? { last: true } : {}), ...more });
  for (let n = 1; n < parts.length; n++) {
    assert.deepEqual(send(n), { part: n });
    // An answer that got lost, a stranger in between, and a part too many.
    if (n % 2) assert.deepEqual(send(n), { part: n });
    refuses("conflict", () => send(n, { run: "two", part: n + 1 }));
    refuses("conflict", () => send(n + 2, { part: n + 2 }));
    assert.equal(s.workspace.rev, 0);
    assert.deepEqual(Object.keys(s.workspace.blueprint.collections), []);
    assert.ok(!(s.do(owner, "members").members as Data[]).some((m) => m.id === "mika"));
    const before = s.db.all("SELECT count(*) n FROM journal")[0]!.n;
    s.advance(60_000);
    await work({ workspace: s.workspace, blobs: null } as never, {}, () => assert.fail("nothing is sent"));
    assert.equal(s.db.all("SELECT count(*) n FROM journal")[0]!.n, before);
    assert.ok(s.workspace.nextWake()! > s.clock.now.getTime());
    // Whoever runs it may start it anew in between.
    if (n === 4) new Workspace(s.db, () => new Date(s.clock.now));
  }
  assert.deepEqual(send(parts.length), { loaded: 72, revision: 1 });
  assert.equal(s.workspace.arrival.on, false);
  for (const one of [once, s]) assertTotals(one.db, one.workspace.blueprint);
  once.advance(s.clock.now.getTime() - once.clock.now.getTime());
  const [a, b] = [whole(once), whole(s)];
  assertSpelled(s.db, s.workspace.blueprint);
  // Each has first keys and secrets of its own.
  for (const [i, row] of a.entries()) if (!["keys", "meta"].includes(String(row[0]))) assert.deepEqual(b[i], row);
  assert.equal(a.length, b.length);
  assert.equal(s.do(banto, "find", { collection: "customers", search: "ヤマダ 3" }).records.length, 1);
  refuses("refused", () => send(1), /already has a blueprint/);
});
const call = (s: Shop, input: Data) => s.do(owner, "load", input);

test("a move that broke off is forgotten: by a new one, by whoever begins here themselves, and after a day", () => {
  const parts = inParts(dumped(office()), 40);
  const half = () => {
    const s = open();
    for (const [i, tables] of parts.slice(0, -1).entries()) call(s, { tables, run: "one", part: i + 1 });
    return s;
  };
  const nothing = (s: Shop) => {
    assert.equal(s.workspace.arrival.on, false);
    for (const { name } of s.db.all("SELECT name FROM sqlite_master WHERE type = 'table'"))
      if (!["members", "keys", "sqlite_sequence", "sqlite_stat1"].includes(String(name))) assert.doesNotMatch(JSON.stringify(s.db.all(`SELECT * FROM "${String(name)}"`)), /ﾔﾏﾀﾞ|Mika|quotes/, String(name));
  };
  const small = open({ name: "Small", collections: { quotes: { fields: { other: { type: "text" } } } } });
  small.do(banto, "create", { collection: "quotes", data: { other: "x" } });

  const again = half();
  assert.deepEqual(call(again, { tables: dumped(small) }), { loaded: 1, revision: 1 });
  assert.equal(again.do(banto, "find", { collection: "quotes" }).records[0].other, "x");
  assert.doesNotMatch(JSON.stringify(dumped(again)), /ﾔﾏﾀﾞ/);

  const own = half();
  own.do(owner, "plan", { blueprint: { name: "Own", collections: { quotes: { fields: { other: { type: "text" } } } } } });
  assert.equal(own.workspace.arrival.on, true, "trying changes nothing");
  own.do(owner, "apply", { blueprint: { name: "Own", collections: { quotes: { fields: { other: { type: "text" } } } } } });
  assert.equal(own.do(banto, "find", { collection: "quotes" }).records.length, 0);
  assert.doesNotMatch(JSON.stringify(dumped(own)), /ﾔﾏﾀﾞ|Mika/);

  const left = half();
  assert.equal(left.workspace.nextWake(), left.clock.now.getTime() + 86_400_000);
  left.advance(86_400_000);
  left.workspace.tick();
  nothing(left);

  refuses("invalid", () => call(open(), { tables: { c_quotes: [{ id: "x" }] } }), /after the blueprint/);
  refuses("invalid", () => call(open(), { tables: {}, part: 2 }), /run/);
});

test("export and import: however much there is, no line and no request holds it all", async () => {
  const folder = mkdtempSync(join(tmpdir(), "obanto-arrival-"));
  const path = join(folder, "w.json");
  const through = (s: Shop) => {
    const { key } = s.workspace.people.newKey("owner", "test", "all", 1);
    const sizes: number[] = [];
    const request: Request_ = (to, init) => {
      if (to === "/api/load") sizes.push(String(init?.body).length);
      return handle(new Request(`https://office.example${to}`, { ...init, headers: { ...(init?.headers as Record<string, string>), Authorization: `Bearer ${key}` } }), { workspace: s.workspace, blobs: null, origin: null } as never);
    };
    return { request, sizes };
  };
  try {
    const from = office(3000, "x".repeat(1000));
    await exportTo(through(from).request, path);
    const text = readFileSync(path, "utf8");
    const lines = text.trim().split("\n");
    assert.ok(Math.max(...lines.map((l) => l.length)) < 1_500_000, "a line is one page");
    const to = open();
    const { request, sizes } = through(to);
    assert.deepEqual(await importFrom(request, path), { loaded: 3012, revision: 1, files: 0 });
    assert.ok(sizes.length > 1 && Math.max(...sizes) < 4_500_000, sizes.join());
    assert.equal(to.do(banto, "summarize", { collection: "quotes" }).rows[0].count, 3000);
    assertTotals(to.db, to.workspace.blueprint);
    // Bringing a workspace online goes on with the files when this much was done.
    assert.equal((await importFrom(request, path, true)).loaded, 0);
    await assert.rejects(importFrom(request, path), /already has a blueprint/);

    // Cut off anywhere, it is none.
    writeFileSync(path, `${lines.slice(0, -4).join("\n")}\n`);
    const cut = open();
    await assert.rejects(importFrom(through(cut).request, path), /cut off/);
    writeFileSync(path, lines.join("\n").slice(0, lines[0]!.length >> 1));
    await assert.rejects(importFrom(through(cut).request, path), /cut off/);
    assert.equal(cut.workspace.rev, 0);

    // As it was written until 0.44.0.
    writeFileSync(path, `${JSON.stringify({ obanto: 1, tables: dumped(from) })}\n`);
    const old = through(cut);
    assert.equal((await importFrom(old.request, path)).loaded, 3012);
    assert.ok(old.sizes.length > 1);
    // One that fits goes as before, so that an earlier version takes it too.
    writeFileSync(path, `${JSON.stringify({ obanto: 1, tables: dumped(office(10)) })}\n`);
    const few = through(open());
    await importFrom(few.request, path);
    assert.equal(few.sizes.length, 1);
    await assert.rejects(api(few.request, "load", { tables: {} }), /already/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
