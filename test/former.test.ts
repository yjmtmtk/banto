import assert from "node:assert/strict";
import { test } from "node:test";
import { handle } from "../src/http.ts";
import type { Actor, Data } from "../src/types.ts";
import { open, owner, refuses } from "./helpers.ts";

const visitor: Actor = { id: "public", name: "", role: "public", kind: "public" };

/** Five notices whose pages have an address each. Visitors see the open ones. */
function notices(can: Data = { posts: { read: { where: "open", fields: ["no", "slug", "text"] } } }) {
  const t = open({
    name: "x",
    collections: { posts: { sort: "no", fields: { no: { type: "number" }, slug: { type: "text", unique: true }, code: { type: "text", unique: true }, text: { type: "markdown" }, open: { type: "boolean", default: true } } } },
    roles: { public: { can }, staff: { can: { posts: true } } },
  } as Data);
  t.do(owner, "create", { collection: "posts", records: [1, 2, 3, 4, 5].map((no) => ({ no, slug: `s${no}`, code: `c${no}` })) });
  const id = (no: number) => t.do(owner, "find", { collection: "posts", where: `no == ${no}` }).records[0].id as string;
  return {
    ...t, id,
    set: (no: number, data: Data) => t.do(owner, "update", { collection: "posts", id: id(no), data }),
    /** What a site hears about an address: the number, and where it is now if it moved. */
    at: (value: string, actor = visitor) => {
      try {
        const { record, moved } = t.do(actor, "get", { collection: "posts", field: "slug", value });
        return moved ? `${record.no} moved to ${record.slug}` : String(record.no);
      } catch (e) {
        return (e as { code: string }).code;
      }
    },
  };
}

test("an earlier value leads to the record as it is now, and only to what the reader may see", () => {
  const t = notices();
  assert.equal(t.at("s1"), "1");
  t.set(1, { slug: "zwei drei" });
  t.set(1, { slug: "it's a \\ last" });
  assert.equal(t.at("it's a \\ last"), "1");
  assert.equal(t.at("s1"), "1 moved to it's a \\ last");
  assert.equal(t.at("zwei drei"), "1 moved to it's a \\ last", "in one step, whatever it was in between");
  assert.equal(t.at("never"), "not_found");
  assert.equal(t.at("' or 1 == 1 or '"), "not_found");
  // Whoever has the value now is shown.
  t.set(2, { slug: "s1" });
  assert.equal(t.at("s1"), "2");
  // Back to what it was: no way round in a circle.
  t.set(1, { slug: "zwei drei" });
  assert.equal(t.at("zwei drei"), "1");
  // What is hidden or gone says nothing, not even that it was there.
  t.set(3, { slug: "secret", open: false });
  assert.deepEqual([t.at("s3"), t.at("secret"), t.at("s3", owner)], ["not_found", "not_found", "3 moved to secret"]);
  t.set(4, { slug: "four" });
  t.do(owner, "delete", { collection: "posts", id: t.id(4) });
  assert.deepEqual([t.at("s4"), t.at("four")], ["not_found", "not_found"]);
  // What it was called as a draft does not come out later, but what it was called in public still counts when it was renamed as a draft.
  t.do(owner, "create", { collection: "posts", data: { no: 7, slug: "working-title", open: false } });
  for (const data of [{ slug: "public" }, { open: true }, { open: false }, { slug: "final" }, { open: true }]) t.set(7, data);
  assert.equal(t.at("working-title"), "not_found");
  assert.equal(t.at("public"), "7 moved to final");
  // Taking a new address back leaves the old one, and the one it had for a while leads there.
  const { change } = t.set(5, { slug: "typo" });
  t.do(owner, "undo", { change });
  assert.deepEqual([t.at("s5"), t.at("typo")], ["5", "5 moved to s5"]);
});

test("get by a value takes what get by id takes, and says what it cannot do", async () => {
  const t = notices();
  t.set(1, { slug: "new", text: "**a**" });
  const by = (input: Data, actor = visitor) => t.do(actor, "get", { collection: "posts", ...input });
  assert.deepEqual(by({ field: "slug", value: "s1", fields: ["slug"] }).record.slug, "new");
  const drawn = by({ field: "slug", value: "s1", html: true });
  assert.match(drawn.record.text, /<strong>a<\/strong>/);
  assert.ok(drawn.html.includes("text") && drawn.moved);
  assert.deepEqual(Object.keys(by({ field: "slug", value: "new" })), ["record"]);
  for (const input of [{ field: "slug" }, { value: "new" }, { field: "slug", value: "new", id: t.id(1) }, { field: "no", value: "1" }, { field: "nothing", value: "x" }]) refuses("invalid", () => by(input));
  // A field they may not read is not there for them, whatever its value.
  assert.equal(refuses("invalid", () => by({ field: "code", value: "c1" })).message, refuses("invalid", () => by({ field: "code", value: "x" })).message);
  assert.equal(by({ field: "code", value: "c1" }, owner).record.no, 1);
  refuses("invalid", () => by({}), /id/);
  // For a page, from anywhere, without a key.
  const over = async (query: string) => { const r = await handle(new Request(`https://x.test/api/get?collection=posts&field=slug&value=${query}`), { workspace: t.workspace, blobs: null }); return [r.status, ((await r.json()) as Data & { record?: Data; moved?: boolean }).moved, r.headers.get("Cache-Control")]; };
  assert.deepEqual(await over("s1"), [200, true, "public, max-age=15"]);
  assert.deepEqual((await over("new")).slice(0, 2), [200, undefined]);
  assert.equal((await over("none"))[0], 404);
});

test("the values before are kept ready only where visitors may read", () => {
  const indexes = (t: ReturnType<typeof notices>) => t.db.all("SELECT name FROM sqlite_master WHERE name LIKE 'i!_journal!_!_was%' ESCAPE '!'").length;
  const t = notices();
  assert.equal(indexes(t), 2);
  t.do(owner, "apply", { patch: { roles: { public: null } } });
  assert.equal(indexes(t), 0);
  t.set(1, { slug: "new" });
  assert.deepEqual([t.at("new", owner), t.at("s1", owner)], ["1", "not_found"]);
});

test("in a collection with one record, get by a value still goes by the value", () => {
  const t = open({ name: "x", collections: { about: { single: true, fields: { slug: { type: "text", unique: true }, field: { type: "text" } } } }, roles: { public: { can: { about: "read" } } } } as Data);
  t.do(owner, "create", { collection: "about", data: { slug: "a" } });
  assert.equal(t.do(visitor, "get", { collection: "about" }).record.slug, "a");
  assert.equal(t.do(visitor, "get", { collection: "about", field: "slug", value: "a" }).record.slug, "a");
  refuses("not_found", () => t.do(visitor, "get", { collection: "about", field: "slug", value: "b" }));
});
