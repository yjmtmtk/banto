import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDb } from "../src/node.ts";
import { call } from "../src/ops.ts";
import { ACCESS, aim, alarmFor, GOES_BACK, keep, type Kept, moment, pieces, since } from "../src/rewind.ts";
import { Workspace } from "../src/workspace.ts";
import type { Data } from "../src/types.ts";
import { banto, open, owner, refuses } from "./helpers.ts";

const blueprint = {
  name: "x", timezone: "Asia/Tokyo",
  collections: {
    guests: { fields: { name: { type: "text" }, photo: { type: "file" } } },
    visits: { fields: { guest: { type: "ref", to: "guests" }, note: { type: "text" }, tags: { type: "select", options: ["a", "b"], multiple: true } } },
  },
  actions: { sweep: { steps: [{ create: "visits", set: { note: "swept" } }] } },
  jobs: { night: { at: "03:00", run: "sweep" } },
  hooks: { out: { on: ["guests.create"], url: "https://elsewhere.example/" } },
  roles: { staff: { can: { guests: "read" } } },
};

/** Cloudflare gives back the database as it was. Here a copy of the file does. */
function travel() {
  const s = open(blueprint);
  const folder = mkdtempSync(join(tmpdir(), "obanto-rewind-"));
  const path = join(folder, "then.db");
  let to = "";
  return {
    s, stay: () => ((to = s.clock.now.toISOString()), s.db.all("VACUUM INTO ?", path), s.advance(60_000)),
    back: () => {
      const kept = JSON.parse(pieces(keep(s.db, { token: "t1", at: s.clock.now.toISOString(), to: moment(s.db, to, s.clock.now), undo: "u" })).join("")) as Kept;
      const db = openDb(path);
      const workspace = new Workspace(db, () => new Date(s.clock.now));
      workspace.eraser.afterReturn(kept);
      return { db, workspace, do: (op: string, input: Data = {}, actor = owner) => call(workspace, actor, op, input) as any };
    },
    since: () => since(s.db, aim(s.db, to).seq),
    end: () => rmSync(folder, { recursive: true, force: true }),
  };
}

test("every table is either kept as it is now, or it is decided what becomes of it", () => {
  const made = [...readFileSync(new URL("../src/schema.ts", import.meta.url), "utf8").matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]!);
  assert.deepEqual([...new Set(made)].sort(), [...ACCESS, ...Object.keys(GOES_BACK)].sort());
});

test("after going back, records are as they were, and what may not come alive again does not", () => {
  const t = travel();
  const { s } = t;
  const start = s.clock.now;
  try {
    const [anna, ben, cleo] = ["Anna", "Ben", "Cleo"].map((name) => (s.advance(1000), s.do(owner, "create", { collection: "guests", data: { name } }).record.id));
    s.advance(1000);
    const visit = s.do(owner, "create", { collection: "visits", data: { guest: anna, note: "for Anna", tags: ["a"] } }).record.id;
    s.do(owner, "delete", { collection: "guests", id: ben });
    s.member("mia", "staff");
    s.member("nils", "staff");
    const old = s.workspace.people.newKey("mia", "old", "all", 30).key;
    const stolen = s.workspace.people.newKey("nils", "stolen", "all", 30).key;
    s.db.all("INSERT INTO files(id,name,type,size,by,at,store) VALUES('file_old','a','text/plain',1,'owner',?,''),('file_moved','b','text/plain',1,'owner',?,'')", start.toISOString(), start.toISOString());
    s.db.all("INSERT INTO sessions VALUES('c','owner',?1,?1)", start.toISOString());
    const later = s.do(owner, "prepare", { steps: [{ op: "update", collection: "guests", id: cleo, data: { name: "Chloe" } }] }).change;
    s.do(owner, "release", { change: later, at: new Date(start.getTime() + 600_000).toISOString() });
    assert.equal(s.workspace.post.due().length, 3);
    s.advance(60_000);
    t.stay();

    // Since then: a mistake, people come and go, and two guests want to be forgotten, one of whom was still in use.
    s.advance(3_600_000);
    s.do(banto, "update", { collection: "guests", id: cleo, data: { name: "WRONG" } });
    s.do(owner, "delete", { collection: "visits", id: visit });
    s.do(owner, "delete", { collection: "guests", id: anna });
    s.do(owner, "purge", { collection: "guests", id: anna });
    s.do(owner, "purge", { collection: "guests", id: ben });
    s.do(owner, "save_member", { id: "nils", role: "staff", disabled: true });
    s.member("omar", "staff");
    const fresh = s.workspace.people.newKey("omar", "new", "all", 30).key;
    s.db.all("UPDATE keys SET revoked_at = ? WHERE label = 'old'", s.clock.now.toISOString());
    s.do(owner, "apply", { patch: { collections: { guests: { fields: { phone: { type: "text" } } } } } });
    s.db.all("UPDATE files SET gone = 2, gone_at = ? WHERE id = 'file_old'", s.clock.now.toISOString());
    s.db.all("UPDATE files SET store = 'b2' WHERE id = 'file_moved'");
    s.db.all("INSERT INTO files(id,name,type,size,by,at,store) VALUES('file_new','c','text/plain',1,'owner',?,'')", s.clock.now.toISOString());
    const revision = s.workspace.rev;
    const seq = Number(s.db.all("SELECT max(seq) n FROM journal")[0]!.n);
    const lost = t.since();
    assert.ok(lost.changes >= 7 && lost.settings === 1);
    assert.deepEqual(lost.people.map((p) => p.name).sort(), ["banto", "owner"].map((id) => s.db.all("SELECT name FROM members WHERE id = ?", id)[0]!.name).sort());

    const now = t.back();
    assert.equal(now.do("get", { collection: "guests", id: cleo }).record.name, "Cleo");
    const kept = now.do("get", { collection: "visits", id: visit }).record;
    assert.deepEqual([kept.note, kept.tags], ["for Anna", ["a"]]);
    // Erased for good stays erased, in every table.
    for (const id of [anna, ben]) refuses("not_found", () => now.do("get", { collection: "guests", id }));
    for (const { name } of now.db.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%'"))
      assert.ok(!JSON.stringify(now.db.all(`SELECT * FROM "${name}"`)).replaceAll("for Anna", "").includes("Anna"), `${name} still has the name`);
    // Access is as it is now.
    for (const key of [old, stolen]) refuses("unauthorized", () => now.workspace.people.authenticate(key));
    assert.equal(now.workspace.people.authenticate(fresh).actor.id, "omar");
    assert.equal(now.db.all("SELECT count(*) n FROM sessions")[0]!.n, 0);
    // Nothing goes out again, and what was due since then does not happen by itself.
    assert.equal(now.workspace.post.due().length, 0);
    assert.deepEqual(now.db.all("SELECT state, record FROM outbox").map((r) => ({ ...r })), [{ state: "failed", record: cleo }]);
    now.workspace.tick();
    assert.equal(now.do("find", { collection: "visits" }).records.length, 1);
    assert.equal(now.do("get", { collection: "guests", id: cleo }).record.name, "Cleo");
    assert.match(now.do("changes", { change: later }).error ?? JSON.stringify(now.do("changes", { change: later })), /went back/);
    assert.equal(now.db.all("SELECT coalesce(own_at, next_at) at FROM jobs")[0]!.at, "2026-12-23T18:00:00.000Z");
    // Files follow the store.
    const files = Object.fromEntries(now.db.all("SELECT id, gone, store, due_at FROM files").map((f) => [f.id, f]));
    assert.deepEqual([files.file_old!.gone, files.file_moved!.store, files.file_new!.gone], [2, "b2", 0]);
    assert.ok(files.file_new!.due_at);
    // Numbers go on, so nobody takes one thing for another.
    assert.ok(now.workspace.rev > revision && !now.workspace.blueprint.collections.guests!.fields.phone);
    const entry = now.do("changes", { state: "done", limit: 1 }).changes?.[0] ?? now.db.all("SELECT * FROM journal ORDER BY seq DESC LIMIT 1")[0];
    assert.equal(entry.op, "rewind");
    assert.ok(Number(now.db.all("SELECT min(seq) n FROM journal WHERE op = 'rewind'")[0]!.n) > seq);
    // It works on from there.
    now.do("create", { collection: "guests", data: { name: "Dora" } });
    now.do("apply", { patch: { collections: { guests: { fields: { mail: { type: "text" } } } } } });
    assert.equal(keep(now.db, { token: "t2", at: s.clock.now.toISOString(), to: start.toISOString(), undo: "v" }).erased.length, 2, "and it would stay erased the next time too");
  } finally {
    t.end();
  }
});

test("a moment that cannot be reached is refused in words", () => {
  const s = open(blueprint);
  const now = s.clock.now;
  s.advance(1000);
  for (const [to, words] of [["soon", /is a moment/], ["2030-01-01", /still to come/], ["2026-11-01", /30 days/], ["2026-12-22", /did not exist/]] as const)
    refuses("invalid", () => moment(s.db, to, new Date(now.getTime() + 2000)), words);
});

test("the workspace notes its place in the history before each change, so it can stop at the very one", () => {
  const s = open(blueprint);
  s.advance(5000);
  const add = (name: string, mark: string | null) => ((s.workspace.mark = mark), s.do(owner, "create", { collection: "guests", data: { name } }), s.advance(5000));
  const times: string[] = [];
  for (const mark of ["m1", "m2", null, null, "m5"]) times.push(s.clock.now.toISOString()), add("x", mark);
  const at = (n: number) => new Date(Date.parse(times[n]!) - 1000).toISOString();
  assert.equal(s.workspace.mark, null, "a place is only good until something is written");
  assert.deepEqual([0, 1, 2, 4].map((n) => aim(s.db, at(n)).mark), ["m1", "m2", "m2", "m5"]);
  assert.equal(since(s.db, aim(s.db, at(1)).seq).changes, 4);
  // What did not happen notes nothing, and a preview uses nothing up for good.
  s.workspace.mark = "m6";
  s.do(owner, "create", { collection: "guests", data: { name: "y" }, preview: true });
  assert.equal(s.db.all("SELECT count(*) n FROM marks")[0]!.n, 3);
  // Where the last note is long ago, the clock has to do.
  s.advance(600_000);
  add("z", null);
  assert.equal(aim(s.db, new Date(s.clock.now.getTime() - 10_000).toISOString()).mark, null);
});

test("an alarm that nobody goes by does not keep the workspace asleep", () => {
  const now = 1_000_000_000;
  assert.equal(alarmFor(now - 5000, null, now), now + 1000, "what is overdue comes in a second");
  assert.equal(alarmFor(now - 5000, now + 400, now), null, "and one request after another does not put it off");
  assert.equal(alarmFor(now - 5000, now - 3000, now), null, "it is about to ring");
  assert.equal(alarmFor(now + 9000, now + 500_000, now), now + 9000, "sooner than what is set");
  assert.equal(alarmFor(now + 9000, now - 600_000, now), now + 9000, "what is set is long over: it came back with the database");
});
