import assert from "node:assert/strict";
import { test } from "node:test";
import { inputSchema, available } from "../src/ops.ts";
import { banto, open, refuses } from "./helpers.ts";

const PUBLIC = { id: "public", name: "", role: "public", kind: "public" } as const;
const hours = () => open({
  name: "x",
  collections: {
    hours: { label: "Opening hours", single: true, fields: { open: { type: "text" }, busy: { type: "boolean", default: false } } },
    news: { fields: { title: { type: "text" } } },
    secret: { single: true, fields: { plan: { type: "text" } } },
  },
  actions: { rush: { on: "hours", steps: [{ set: { busy: true } }] } },
  roles: { public: { can: { hours: { read: { fields: ["open"] } } } } },
});

test("a collection with one record: no second one, and nobody has to know its id", () => {
  const t = hours();
  assert.match(refuses("not_found", () => t.do(banto, "update", { collection: "hours", data: { open: "9" } })).hint!, /create/);
  const { id } = t.do(banto, "create", { collection: "hours", data: { open: "9-17" } }).record;
  const second = refuses("refused", () => t.do(banto, "create", { collection: "hours", data: { open: "10-17" } }));
  assert.match(second.message, /Opening hours: there is only one/);
  refuses("refused", () => t.do(banto, "create", { collection: "hours", records: [{ open: "1" }] }));
  assert.equal(t.do(banto, "update", { collection: "hours", data: { open: "10-17" } }).record.open, "10-17");
  assert.deepEqual(t.do(PUBLIC, "get", { collection: "hours" }).record, { id, version: 2, open: "10-17" });
  assert.equal(refuses("invalid", () => t.do(PUBLIC, "get", { collection: "secret" })).message, refuses("invalid", () => t.do(PUBLIC, "get", { collection: "nothing" })).message);
  t.do(banto, "rush");
  assert.equal(t.do(banto, "get", { collection: "hours" }).record.busy, true);
  assert.equal(t.do(banto, "history", { collection: "hours" }).versions.length, 3);
  t.do(banto, "restore", { collection: "hours", version: 1 });
  assert.equal(t.do(banto, "get", { collection: "hours" }).record.open, "9-17");
  const set = t.do(banto, "prepare", { changes: [{ op: "update", collection: "hours", data: { open: "8" } }, { op: "rush" }] }).prepared;
  t.do(banto, "release", { id: set });
  assert.equal(t.do(banto, "get", { collection: "hours" }).record.open, "8");
  // Gone and back.
  const { tx } = t.do(banto, "delete", { collection: "hours" });
  t.do(banto, "create", { collection: "hours", data: { open: "new" } });
  refuses("refused", () => t.do(banto, "undo", { tx }));
  // Everywhere else the id is still needed.
  t.do(banto, "create", { collection: "news", data: { title: "a" } });
  assert.match(refuses("invalid", () => t.do(banto, "get", { collection: "news" })).message, /id: is required/);
  refuses("invalid", () => t.do(banto, "delete", { collection: "news" }));
  assert.equal(t.do(banto, "describe").collections.hours.single, true);
  assert.ok(!(inputSchema(available(t.workspace, banto).find((o) => o.name === "rush")!).required as string[] | undefined)?.includes("id"));
});

test("a collection becomes single: one that holds more is reported, and nothing is lost", () => {
  const t = hours();
  for (const title of ["a", "b"]) t.do(banto, "create", { collection: "news", data: { title } });
  const { misfits } = t.do(banto, "apply", { patch: { collections: { news: { single: true } } } });
  assert.match(misfits[0].problem, /there is only one/);
  assert.equal(t.do(banto, "find", { collection: "news" }).records.length, 2);
});
