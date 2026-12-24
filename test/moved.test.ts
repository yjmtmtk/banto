import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { runImports } from "../src/imports.ts";
import { openDb } from "../src/node.ts";
import { call, callAndWait } from "../src/ops.ts";
import { PLUGINS } from "../src/plugins.ts";
import type { Blobs } from "../src/store.ts";
import type { Actor, Data } from "../src/types.ts";
import { Workspace } from "../src/workspace.ts";
import { as, assertTotals, banto, open, owner, refuses } from "./helpers.ts";

/**
 * A workspace the way 0.19.1 left it: requests that wait, were approved, declined and taken back, sets that are prepared, planned and asked about,
 * one import that is done and one that stopped after 400 of 900 rows. The ids are in the file beside it.
 */
const fixture = (name: string) => new URL(`./fixtures/workspace-0.19.1.${name}`, import.meta.url);
const was = JSON.parse(readFileSync(fixture("json"), "utf8")) as Record<string, string> & { ids: string[]; journal: number };
const [cup, vase, bowl, plate, lamp, desk] = was.ids;
const [ann, hal] = [as("staff", "ann"), as("head", "hal")];

function before(now = "2026-12-23T01:00:00Z") {
  const path = join(mkdtempSync(join(tmpdir(), "banto-moved-")), "workspace.db");
  writeFileSync(path, gunzipSync(readFileSync(fixture("db.gz"))));
  const clock = { now: new Date(now) };
  const db = openDb(path);
  const attach = () => {
    const made = new Workspace(db, () => new Date(clock.now), PLUGINS);
    const rows = new TextEncoder().encode(["name,code", ...Array.from({ length: 900 }, (_, i) => `b ${i},b${i}`)].join("\n"));
    made.shelf.places = [{ name: "own", get: async (id: string) => (id === "file_b" ? rows : null) } as unknown as Blobs];
    return made;
  };
  const workspace = attach();
  const go = (actor: Actor, op: string, input: Data = {}) => call(workspace, actor, op, input) as any;
  return { db, clock, workspace, attach, go, item: (id: string) => go(owner, "find", { collection: "items", where: `id == '${id}'` }).records[0] };
}
const tables = (db: ReturnType<typeof openDb>) => db.all("SELECT name FROM sqlite_master WHERE name IN ('asks', 'prepared', 'imports')").length;

test("a workspace from before opens with everything that was open, under the same ids, and the journal stays as it was", () => {
  const s = before();
  assert.equal(tables(s.db), 0);
  assert.equal(s.db.all("SELECT count(*) n FROM journal")[0]!.n, was.journal);
  const state = (id: string) => { const c = s.go(owner, "changes", { change: id }); return [c.change, c.last ?? c.state]; };
  for (const [name, expected] of Object.entries({ waiting: "waiting", approved: "done", declined: "declined", withdrawn: "withdrawn", deleting: "waiting", prepared: "prepared", planned: "planned", set: "waiting", timed: "waiting", released: "done", imported: "done", half: "running" }))
    assert.deepEqual(state(was[name]!), [was[name], expected], name);
  // One change where there were two, and both ids lead to it.
  assert.deepEqual([state(was.setAsk!)[0], state(was.timedAsk!)[0]], [was.set, was.timed]);
  assert.deepEqual([state(was.releasedTx!), state(was.undo!)], [[was.releasedTx, "done"], [was.undo, "done"]]);
  assert.equal(s.go(owner, "changes", { change: was.approved }).approvedBy, "hal");
  assert.deepEqual(s.go(owner, "changes", { change: was.declined }).note, "too cheap");
  // Opened again, nothing is taken over a second time.
  const count = s.db.all("SELECT count(*) n FROM changes")[0]!.n;
  s.attach();
  assert.equal(s.db.all("SELECT count(*) n FROM changes")[0]!.n, count);
  // Who sees what is as it was, too.
  const seen = (who: Actor) => (s.go(who, "changes").changes as Data[]).filter((c) => c.state !== "done").map((c) => c.change).sort();
  assert.deepEqual(seen(ann), [was.waiting, was.prepared].sort());
  assert.deepEqual(seen(owner), [was.waiting, was.deleting, was.prepared, was.planned, was.set, was.timed, was.half].sort());
  assert.equal(JSON.stringify(s.go(ann, "changes")).includes("hush"), false);
});

test("what waited from before is decided, released, taken back and run as it would have been", () => {
  const s = before();
  refuses("forbidden", () => s.go(ann, "decide", { change: was.waiting, approve: true }));
  assert.equal(s.go(hal, "decide", { change: was.waiting, approve: true }).state, "done");
  assert.equal(s.item(vase!).name, "Bob");
  refuses("conflict", () => s.go(hal, "decide", { change: was.waiting, approve: true }), /already decided/);
  // The link of a request leads to the set it was about.
  assert.equal(s.go(owner, "decide", { change: was.setAsk, approve: true }).state, "done");
  assert.equal(s.item(lamp!), undefined);
  assert.equal(s.go(owner, "decide", { change: was.timedAsk, approve: true }).state, "planned");
  assert.equal(s.go(owner, "decide", { change: was.deleting, approve: false }).state, "declined");
  assert.ok(s.item(desk!));
  assert.ok(s.go(ann, "release", { change: was.prepared }).change);
  assert.equal(s.item(cup!).price, 11);
  // What was sold with a yes from before is taken back with one again.
  assert.equal(s.go(banto, "undo", { change: was.approved }).state, "waiting");
  assert.equal(s.go(owner, "undo", { change: was.approved }).records, 1);
  assert.equal(s.item(bowl!).name, "bowl");
  assert.equal(s.go(owner, "undo", { change: was.releasedTx }).undone, was.releasedTx);
  assert.equal(s.item(plate!).name, "plate");
  // The planned ones run at their times.
  s.clock.now = new Date("2026-12-31T15:00:30Z");
  s.workspace.tick();
  assert.equal(s.item(plate!).price, 25);
  assert.equal(s.go(owner, "changes", { change: was.planned }).state, "done");
  assert.ok(s.item(cup!));
  s.clock.now = new Date("2027-03-31T15:00:30Z");
  s.workspace.tick();
  // Somebody changed the cup since the yes to throw it away, so it stays, and whoever asked hears why.
  assert.ok(s.item(cup!));
  const kept = s.go(banto, "changes", { change: was.timed });
  assert.deepEqual([kept.state, kept.last], ["prepared", "failed"]);
  assertTotals(s.db, s.workspace.blueprint);
});

test("an import that was half done goes on where it was, and is one change with what came before", async () => {
  const s = before();
  const count = () => s.go(owner, "summarize", { collection: "people" }).rows[0]?.count ?? 0;
  assert.equal(count(), 403);
  await runImports(s.workspace);
  const end = (await callAndWait(s.workspace, owner, "changes", { change: was.half, wait: 20 })) as Data;
  assert.deepEqual([end.state, end.created, count()], ["done", 900, 903]);
  const back = (await callAndWait(s.workspace, owner, "undo", { change: was.half })) as Data;
  assert.deepEqual([back.state, back.returned, count()], ["done", 900, 3]);
  const first = (await callAndWait(s.workspace, owner, "undo", { change: was.imported })) as Data;
  assert.deepEqual([first.returned, count()], [3, 0]);
});

test("an export from before comes in, with what was open in it", () => {
  const old = before();
  // The way an earlier version wrote it: the tables of then, without the imports, which need this very database.
  const dump = JSON.parse(gunzipSync(readFileSync(fixture("export.json.gz"))).toString()) as Data;
  old.db.close();
  const s = open();
  s.do(owner, "load", { tables: dump });
  const list = s.do(owner, "changes").changes as Data[];
  for (const id of [was.waiting, was.deleting, was.prepared, was.planned, was.set, was.timed]) assert.ok(list.some((c) => c.change === id), id);
  assert.equal(s.do(hal, "decide", { change: was.waiting, approve: true }).state, "done");
});
