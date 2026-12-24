import assert from "node:assert/strict";
import { test } from "node:test";
import { columnsOf } from "../src/expr.ts";
import { openDb } from "../src/node.ts";
import { call } from "../src/ops.ts";
import { PLUGINS } from "../src/plugins.ts";
import type { Data } from "../src/types.ts";
import { Workspace } from "../src/workspace.ts";
import { open, owner } from "./helpers.ts";

type Opened = ReturnType<typeof open>;
const inTable = (s: Opened, name: string) => s.db.all("SELECT name, hidden FROM pragma_table_xinfo(?) WHERE hidden > 0 ORDER BY name", `c_${name}`).map((r) => `${String(r.name).slice(2)}${r.hidden === 2 ? " read" : ""}`);
const values = (s: Opened, input: Data, field: string) => s.do(owner, "find", input).records.map((r: Data) => r[field]);

test("each field with one short value has a column, and the others are read from the record", () => {
  const s = open({ name: "x", collections: { others: { fields: { name: { type: "text" } } }, things: { fields: {
    title: { type: "text" }, story: { type: "text", maxLength: 50_000 }, body: { type: "markdown" }, n: { type: "number" }, yes: { type: "boolean" }, day: { type: "date" },
    other: { type: "ref", to: "others" }, several: { type: "ref", to: "others", multiple: true }, kinds: { type: "select", options: ["a", "b"], multiple: true },
    lines: { type: "list", fields: { a: { type: "text" } } }, twice: { type: "formula", expr: "n * 2" },
  } } } });
  assert.deepEqual(inTable(s, "things"), ["day", "n", "other", "title", "yes"]);
  s.do(owner, "create", { collection: "things", records: [{ title: "a", story: "long", body: "# b", n: 1, yes: true, kinds: ["a"] }, { title: "b", n: 2, yes: false }] });
  for (const [where, found] of [["yes", ["a"]], ["not yes", ["b"]], ["story == 'long'", ["a"]], ["contains(body, '#')", ["a"]], ["has(kinds, 'a')", ["a"]], ["twice > 2", ["b"]], ["empty(story) and n == 2", ["b"]]] as const)
    assert.deepEqual(values(s, { collection: "things", where }, "title"), found, where);
  assert.strictEqual(s.do(owner, "find", { collection: "things", where: "yes" }).records[0].yes, true);
});

test("a field that comes back has what it held, one with another type says what does not fit, and a new name keeps the values", () => {
  const s = open({ name: "x", collections: { things: { fields: { a: { type: "text" }, b: { type: "number" } } } } });
  const patch = (fields: Data, more: Data = {}) => s.do(owner, "apply", { patch: { collections: { things: { fields } } }, ...more });
  s.do(owner, "create", { collection: "things", records: [{ a: "1", b: 7 }, { a: "x", b: 8 }] });
  patch({ b: null });
  patch({ b: { type: "number" } });
  assert.deepEqual(values(s, { collection: "things", sort: "-b" }, "b"), [8, 7]);
  assert.match(JSON.stringify(patch({ a: { type: "number" } }).misfits), /a: .*number/);
  assert.deepEqual(values(s, { collection: "things", where: "b == 7" }, "b"), [7]);
  s.do(owner, "apply", { rename: { "things.b": "c" }, patch: {} });
  assert.deepEqual(values(s, { collection: "things", where: "c > 7" }, "c"), [8]);
  // To SQLite these are one column.
  patch({ C: { type: "number" } });
  s.do(owner, "create", { collection: "things", data: { c: 1, C: 100 } });
  assert.deepEqual([values(s, { collection: "things", where: "C == 100" }, "c"), values(s, { collection: "things", where: "c == 1" }, "C")], [[1], [100]]);
  patch({ c: null });
  assert.deepEqual(values(s, { collection: "things", where: "C == 100" }, "C"), [100]);
});

test("a new field does not write a large table anew, and is found and sorted all the same", () => {
  const s = open({ name: "x", collections: { groups: { fields: { all: { type: "rollup", from: "things", via: "group", op: "sum", field: "n" } } }, things: { fields: { group: { type: "ref", to: "groups" }, n: { type: "number" } } } } });
  const { id } = s.do(owner, "create", { collection: "groups", data: {} }).record;
  for (let i = 0; i < 3; i++) s.do(owner, "create", { collection: "things", records: Array.from({ length: 400 }, (_, n) => ({ group: id, n })) });
  const rows = () => s.db.all("SELECT total_changes() n")[0]!.n as number;
  const before = rows();
  s.do(owner, "apply", { patch: { collections: { things: { fields: { late: { type: "text", unique: true } } } } } });
  assert.ok(rows() - before < 100, `${rows() - before} rows written`);
  assert.deepEqual(inTable(s, "things"), ["group", "late read", "n"]);
  s.do(owner, "create", { collection: "things", data: { group: id, n: 5, late: "x" } });
  assert.deepEqual(values(s, { collection: "things", where: "late == 'x'" }, "n"), [5]);
  assert.throws(() => s.do(owner, "create", { collection: "things", data: { late: "x" } }), { code: "refused" });
  assert.equal(values(s, { collection: "groups" }, "all")[0], 3 * (399 * 200) + 5);
});

test("a collection with more fields than a table takes works", () => {
  const many = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`f${i}`, { type: i % 2 ? "number" : "text" }]));
  const sums = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`s${i}`, { type: "formula", expr: `if(f${2 * i + 1} > 3, f${2 * i + 1} * 2, f${2 * i + 3}) + round(f${2 * i + 1} / 3, 2) + f149` }]));
  const s = open({ name: "x", collections: { wide: { fields: { ...many, ...sums } } } });
  assert.equal(columnsOf(s.workspace.blueprint, "wide").size, 60);
  const data = Object.fromEntries(Object.keys(many).map((name, i) => [name, i % 2 ? i : `t${i}`]));
  const { record } = s.do(owner, "create", { collection: "wide", data });
  assert.deepEqual([record.f149, record.f148, record.s0], [149, "t148", 152.33]);
  for (const where of ["f149 == 149", "f148 == 't148'", "f1 == 1 and s0 > 100"]) assert.equal(values(s, { collection: "wide", where, sort: "-f147,f146" }, "f1")[0], 1, where);
  assert.deepEqual(s.do(owner, "summarize", { collection: "wide", group: ["f148"], measures: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`m${i}`, `sum(s${i})`])) }).rows[0].m0, 152.33);
});

test("a workspace whose tables have no such columns gets them when it opens, with everything as it was", () => {
  const db = openDb(":memory:");
  const made = () => new Workspace(db, () => new Date("2026-12-23T00:00:00Z"), PLUGINS);
  const first = made();
  first.people.open();
  const run = (w: Workspace, op: string, input: Data) => call(w, owner, op, input) as any;
  run(first, "apply", { blueprint: { name: "x", collections: {
    groups: { fields: { name: { type: "text" }, total: { type: "rollup", from: "things", via: "group", op: "sum", field: "n" }, most: { type: "rollup", from: "things", via: "group", op: "max", field: "n" } } },
    things: { sort: "-n", fields: { group: { type: "ref", to: "groups" }, n: { type: "number" }, tags: { type: "select", options: ["a", "b"], multiple: true } } },
  } } });
  const { id } = run(first, "create", { collection: "groups", data: { name: "g" } }).record;
  run(first, "create", { collection: "things", records: [{ group: id, n: 1.1, tags: ["a"] }, { group: id, n: 2.2, tags: ["a", "b"] }, { n: 3 }] });
  run(first, "delete", { collection: "things", id: run(first, "create", { collection: "things", data: { group: id, n: 9 } }).record.id });
  const answers = (w: Workspace) => [["find", { collection: "things" }], ["find", { collection: "things", where: "has(tags, 'b')" }], ["find", { collection: "groups" }], ["dump", { table: "c_things" }]].map(([op, input]) => run(w, op as string, input as Data));
  const before = answers(first);
  // As an earlier version made them.
  const triggers = db.all("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'");
  for (const { name } of triggers) db.all(`DROP TRIGGER "${name}"`);
  const own = "id, version, created_at, created_by, updated_at, updated_by, deleted_at, data";
  for (const name of ["groups", "things"]) {
    db.all(`CREATE TABLE old (id TEXT PRIMARY KEY, version INTEGER NOT NULL, created_at TEXT NOT NULL, created_by TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, deleted_at TEXT, data TEXT NOT NULL)`);
    db.all(`INSERT INTO old(${own}) SELECT ${own} FROM "c_${name}" ORDER BY rowid`);
    db.all(`DROP TABLE "c_${name}"`);
    db.all(`ALTER TABLE old RENAME TO "c_${name}"`);
    db.all(`CREATE INDEX "i_${name}__recent" ON "c_${name}"(created_at DESC, id DESC)`);
  }
  for (const { sql } of triggers) db.all(String(sql).replaceAll(/(\w+)\."f:(\w+)"/g, "json_extract($1.data,'$.$2')"));
  db.all(`CREATE INDEX "i_things__sort" ON "c_things"(json_extract(data,'$.n') DESC, id DESC)`);
  const next = made();
  assert.deepEqual(answers(next), before);
  assert.equal(db.all("SELECT count(*) n FROM pragma_table_xinfo('c_things') WHERE hidden = 3")[0]!.n, 2);
  run(next, "create", { collection: "things", data: { group: id, n: 5, tags: ["b"] } });
  assert.deepEqual(run(next, "find", { collection: "groups" }).records.map((r: Data) => [r.total, r.most]), [[8.3, 5]]);
  assert.equal(run(next, "find", { collection: "things", where: "has(tags, 'b')" }).records.length, 2);
  // Opened again, nothing is left to do.
  const { all } = db;
  const written: string[] = [];
  new Workspace({ ...db, all: (sql, ...params) => (/^(CREATE|DROP|ALTER|INSERT|DELETE)/.test(sql) && !sql.includes("IF NOT EXISTS") && written.push(sql), all(sql, ...params)) }, () => new Date("2026-12-23T00:00:00Z"), PLUGINS);
  assert.deepEqual(written, []);
});

test("names that differ only in case, or are used inside, work wherever the database has a name for them", () => {
  const pick = { type: "select", options: ["x", "y"] };
  const several = { ...pick, multiple: true };
  const total = (field?: string) => ({ type: "rollup", from: "things", via: "group", op: field ? "sum" : "count", ...(field ? { field } : {}) });
  const s = open({ name: "x", collections: {
    groups: { fields: { c: total("n"), C: total(), p: total("n"), s: total("N"), v: total(), v0: total("n"), x: { type: "rollup", from: "things", via: "Group", op: "max", field: "n" }, ID: total("N") } },
    things: { index: [["state", "n"], ["State", "n"]], fields: { state: pick, State: pick, tags: several, Tags: several, n: { type: "number" }, N: { type: "number", unique: true }, group: { type: "ref", to: "groups" }, Group: { type: "ref", to: "groups" } } },
  } });
  const group = s.do(owner, "create", { collection: "groups", data: {} }).record.id;
  s.do(owner, "create", { collection: "things", records: [{ state: "x", State: "y", tags: ["x"], Tags: ["y"], n: 1, N: 10, group }, { state: "y", State: "x", tags: ["y"], Tags: ["x"], n: 2, N: 20, group, Group: group }] });
  const found = (where: string) => values(s, { collection: "things", where }, "n");
  assert.deepEqual([found("state == 'x'"), found("State == 'x'"), found("has(tags, 'x')"), found("has(Tags, 'x')"), found("N == 10"), found("n == 1")], [[1], [2], [1], [2], [1], [1]]);
  const of = (name: string) => s.do(owner, "get", { collection: "groups", id: group }).record[name];
  assert.deepEqual(["c", "C", "p", "s", "v", "v0", "x", "ID"].map(of), [3, 2, 3, 30, 2, 3, 2, 30]);
  // Another order, one renamed to what only the case tells apart, one taken out and one added.
  const { Tags, tags, state, State, ...rest } = s.workspace.blueprint.collections.things!.fields;
  s.do(owner, "apply", { blueprint: { ...s.workspace.blueprint, collections: { ...s.workspace.blueprint.collections, things: { ...s.workspace.blueprint.collections.things, fields: { ...rest, Tags, tags, State, state } } } } });
  assert.deepEqual([found("state == 'x'"), found("State == 'x'"), found("has(tags, 'x')"), found("has(Tags, 'x')")], [[1], [2], [1], [2]]);
  s.do(owner, "apply", { patch: { collections: { groups: { fields: { c: null } }, things: { index: null, fields: { state: null, tags: null } } } } });
  s.do(owner, "apply", { rename: { "things.State": "STATE", "things.Tags": "TAGS" }, patch: {} });
  assert.deepEqual([found("STATE == 'x'"), found("has(TAGS, 'x')"), of("C")], [[2], [2], 2]);
});
