import assert from "node:assert/strict";
import { test } from "node:test";
import { Workspace } from "../src/workspace.ts";
import { PLUGINS } from "../src/plugins.ts";
import { as, banto, open, owner, refuses } from "./helpers.ts";

const blueprint = {
  name: "a",
  collections: {
    tags: {
      fields: {
        name: { type: "text" },
        posts: { type: "rollup", from: "posts", via: "tags", op: "count" },
        views: { type: "rollup", from: "posts", via: "tags", op: "sum", field: "views", where: "open == true" },
      },
      rules: [{ check: "posts <= 3", message: "Three posts for a tag" }],
    },
    posts: {
      sort: "title",
      fields: {
        title: { type: "text" }, views: { type: "number", default: 1 }, open: { type: "boolean", default: true },
        tags: { type: "ref", to: "tags", multiple: true }, kinds: { type: "select", options: ["a", "b"], multiple: true },
      },
    },
  },
  roles: { reader: { can: { posts: { read: { where: "has(kinds, 'a')" } } } }, blind: { can: { posts: { read: { fields: ["title"] } } } } },
};

function setup() {
  const s = open(blueprint);
  const [x, y, z] = s.do(owner, "create", { collection: "tags", records: ["x", "y", "z"].map((name) => ({ name })) }).ids as [string, string, string];
  const [p, q] = s.do(owner, "create", { collection: "posts", records: [{ title: "p", tags: [x, y], kinds: ["a"] }, { title: "q", tags: [x], kinds: ["a", "b"], views: 5 }, { title: "r" }] }).ids as [string, string];
  const titles = (where: string, actor = owner) => s.do(actor, "find", { collection: "posts", where }).records.map((r: any) => r.title).join("");
  const tag = (id: string) => { const { posts, views } = s.do(owner, "get", { collection: "tags", id }).record; return [posts, views]; };
  /** The table of values holds what the records hold, whatever happened. */
  const same = () => {
    for (const field of ["tags", "kinds"]) {
      const held = s.db.all(`SELECT id, data FROM c_posts WHERE deleted_at IS NULL`).flatMap((r) => [...new Set((JSON.parse(String(r.data))[field] ?? []) as string[])].map((v) => `${v} ${r.id}`)).sort();
      assert.deepEqual(s.db.all(`SELECT value, id FROM "m:posts:${field}"`).map((r) => `${r.value} ${r.id}`).sort(), held);
    }
  };
  return { ...s, x, y, z, p, q, titles, tag, same };
}

test("records are found by one of several values, however they were written", () => {
  const s = setup();
  assert.equal(s.titles(`has(tags, '${s.x}')`), "pq");
  assert.equal(s.titles(`'${s.y}' in tags`), "p");
  assert.equal(s.titles(`not has(tags, '${s.y}')`), "qr");
  assert.equal(s.titles(`has(tags, '${s.z}') or has(kinds, 'b')`), "q");
  assert.equal(s.titles("has(tags, null)"), "");
  assert.equal(s.titles("has(tags, title)"), "");
  s.same();
  const changed = s.do(owner, "update", { collection: "posts", id: s.p, data: { tags: [s.z], kinds: null } }).change;
  assert.equal(s.titles(`has(tags, '${s.z}')`), "p");
  s.same();
  s.do(owner, "undo", { change: changed });
  s.same();
  const gone = s.do(owner, "delete", { collection: "posts", id: s.p }).change;
  assert.equal(s.titles(`has(tags, '${s.y}')`), "");
  s.same();
  s.do(owner, "undo", { change: gone });
  assert.equal(s.titles(`has(tags, '${s.y}')`), "p");
  s.do(owner, "restore", { collection: "posts", id: s.p, version: 1 });
  s.same();
  // Trying something leaves nothing behind.
  s.do(owner, "update", { collection: "posts", id: s.q, data: { tags: [s.z] }, preview: true });
  s.same();
  s.do(owner, "delete", { collection: "posts", id: s.p });
  s.do(owner, "purge", { collection: "posts", id: s.p });
  s.same();
  assert.equal(s.titles(`has(tags, '${s.x}')`), "q");
});

test("permissions hold for several values", () => {
  const s = setup();
  assert.equal(s.titles("true", as("reader")), "pq");
  assert.equal(s.titles("has(kinds, 'b')", as("reader")), "q");
  refuses("invalid", () => s.titles("has(tags, 'x')", as("blind")));
  assert.deepEqual(s.do(owner, "summarize", { collection: "posts", where: "has(kinds, 'a')", measures: { n: "count()", v: "sum(views)" } }).rows, [{ n: 2, v: 6 }]);
  // Counting alone gives the same, for whoever asks.
  const count = (where: string, actor = owner) => s.do(actor, "summarize", { collection: "posts", where }).rows[0].count;
  assert.deepEqual([count("has(kinds, 'a')"), count(`'${s.x}' in tags`), count("has(kinds, 'none')"), count("has(kinds, 'b')", as("reader"))], [2, 2, 0, 1]);
  s.do(owner, "update", { collection: "posts", id: s.p, data: { kinds: ["b"] } });
  assert.deepEqual([count("has(kinds, 'b')"), count("has(kinds, 'b')", as("reader"))], [2, 1]);
  refuses("invalid", () => count("has(kinds, 'a')", as("blind")));
});

test("a record can be counted by each of the records it refers to, and what is used stays", () => {
  const s = setup();
  assert.deepEqual([s.tag(s.x), s.tag(s.y), s.tag(s.z)], [[2, 6], [1, 1], [0, 0]]);
  s.do(owner, "update", { collection: "posts", id: s.q, data: { open: false } });
  assert.deepEqual(s.tag(s.x), [2, 1]);
  // The rules of every record that counts it are checked.
  s.do(owner, "create", { collection: "posts", data: { title: "s", tags: [s.z, s.x] } });
  refuses("refused", () => s.do(owner, "create", { collection: "posts", data: { title: "t", tags: [s.z, s.x] } }), /Three posts/);
  refuses("refused", () => s.do(owner, "delete", { collection: "tags", id: s.y }), /1 in posts/);
  s.do(owner, "update", { collection: "posts", id: s.p, data: { tags: [s.x] } });
  s.do(owner, "delete", { collection: "tags", id: s.y });
});

test("changing the blueprint or the version of Banto keeps the values right", () => {
  const s = setup();
  s.do(owner, "apply", { patch: { collections: { posts: { fields: { sorts: { type: "select", options: ["a", "b"], multiple: true } } } }, roles: { reader: null } }, rename: { "posts.kinds": "sorts" } });
  assert.equal(s.db.all(`SELECT name FROM sqlite_master WHERE name LIKE 'm:posts:kinds%'`).length, 0);
  assert.equal(s.titles("has(sorts, 'b')"), "q");
  // An earlier version left no such tables. They are made on opening.
  for (const { type, name } of s.db.all(`SELECT type, name FROM sqlite_master WHERE name LIKE 'm:%' ORDER BY type DESC`)) s.db.all(`DROP ${type} IF EXISTS "${name}"`);
  new Workspace(s.db, () => new Date(s.clock.now), PLUGINS);
  assert.equal(s.db.all(`SELECT count(*) n FROM "m:posts:tags"`)[0]!.n, 3);
  assert.equal(s.titles(`has(tags, '${s.x}')`), "pq");
  // So are triggers it wrote differently.
  s.db.all(`DROP TRIGGER "m:posts:tags:changed"`);
  s.db.all(`CREATE TRIGGER "m:posts:tags:changed" AFTER UPDATE ON c_posts BEGIN SELECT 1; END`);
  const triggers = () => s.db.all("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name");
  new Workspace(s.db, () => new Date(s.clock.now), PLUGINS);
  const made = triggers();
  assert.doesNotMatch(JSON.stringify(made), /SELECT 1;/);
  new Workspace(s.db, () => new Date(s.clock.now), PLUGINS);
  assert.deepEqual(triggers(), made);
  s.do(banto, "update", { collection: "posts", id: s.p, data: { tags: [] } });
  assert.equal(s.titles(`has(tags, '${s.x}')`), "q");
});
