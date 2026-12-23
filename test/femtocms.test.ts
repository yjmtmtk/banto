import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { openLocal } from "../src/node.ts";
import { call } from "../src/ops.ts";
import { PUBLIC } from "../src/workspace.ts";
import type { Data } from "../src/types.ts";
import { owner, refuses } from "./helpers.ts";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

test("a site from femtocms moves in: shape, entries, files, references, and who sees what", () => {
  const folder = mkdtempSync(join(tmpdir(), "banto-femtocms-"));
  try {
    mkdirSync(join(folder, "old", "media"), { recursive: true });
    writeFileSync(join(folder, "old", "media", "m_aaaaaaaaaaaa-sea.png"), "png");
    const entry = (id: string, collection: string, data: Data, more: Data = {}) => ({ id: `e_${id.padEnd(12, "0")}`, collection, slug: null, status: "published", data, createdAt: "2025-01-01T00:00:00.000Z", updatedAt: "2025-02-01T00:00:00.000Z", publishedAt: "2025-01-02T00:00:00.000Z", unpublishAt: null, ...more });
    writeFileSync(join(folder, "old", "data.json"), JSON.stringify({
      format: "femtocms-export", version: 1, exportedAt: "2026-12-01T00:00:00Z", site: "https://old.example",
      collections: [
        { name: "blog-posts", label: "Blog", public: true, href: "/blog/{slug}", fields: [
          { name: "title", type: "text", required: true, maxLength: 80 }, { name: "body", type: "markdown" }, { name: "photo", type: "image" }, { name: "state", type: "text" },
          { name: "author", type: "reference", collection: "people" }, { name: "related", type: "reference", collection: "blog-posts", multiple: true },
          { name: "rows", type: "list", fields: [{ name: "label", type: "text" }, { name: "who", type: "reference", collection: "people" }] },
        ] },
        { name: "people", fields: [{ name: "name", type: "text", unique: true }] },
        { name: "events", public: true, fields: [{ name: "title", type: "text" }] },
        { name: "seats", fields: [{ name: "event", type: "reference", collection: "events", required: true }, { name: "count", type: "number", integer: true, balance: { by: "event", min: 0 } }] },
      ],
      entries: [
        entry("p1", "blog-posts", { title: "One", body: "![sea](https://old.example/media/m_aaaaaaaaaaaa/sea.png?v=2) and /media/m_zzzzzzzzzzzz/x", photo: "m_aaaaaaaaaaaa", state: "kept", author: "e_w10000000000", related: ["e_p20000000000"], rows: [{ label: "a", who: "e_w10000000000" }] }, { slug: "one" }),
        entry("p2", "blog-posts", { title: "Two", related: ["e_p10000000000"] }, { slug: "two", status: "draft", publishedAt: null, createdAt: "2025-03-01T00:00:00.000Z" }),
        entry("w1", "people", { name: "Aya" }),
        entry("v1", "events", { title: "Boat" }),
        entry("s1", "seats", { event: "e_v10000000000", count: 5 }), entry("s2", "seats", { event: "e_v10000000000", count: -3 }),
      ],
      media: [{ id: "m_aaaaaaaaaaaa", filename: "sea.png", mimeType: "image/png", size: 3, private: false, url: "https://old.example/media/m_aaaaaaaaaaaa/sea.png" }],
      users: [{ name: "Owner" }, { name: "Ken" }], keys: [],
    }));
    const workspace = join(folder, "new");
    const banto = (...args: string[]) => execFileSync(process.execPath, [cli, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    banto("init", workspace);
    const out = JSON.parse(banto("import", join(folder, "old"), "--owner", "--dir", workspace));
    assert.deepEqual([out.collections, out.records, out.files], [4, 6, 1]);
    assert.ok(out.notes.some((n: string) => n.includes("/blog/{slug}")) && out.notes.some((n: string) => n.includes("Ken")));

    const local = openLocal(workspace);
    const all = (collection: string, who = owner) => call(local.workspace, who, "find", { collection, sort: "addedAt" }) as { records: any[] };
    const [one, two] = all("blog_posts").records;
    assert.match(one.body, new RegExp(`^!\\[sea\\]\\(/files/${one.photo}\\) and /media/m_z`));
    const [aya] = all("people").records;
    assert.deepEqual([one.author, one.rows[0].who, one.related, two.related, one.state_, one.addedAt], [aya.id, aya.id, [two.id], [one.id], "kept", "2025-01-01T00:00:00.000Z"]);
    assert.deepEqual((call(local.workspace, PUBLIC, "find", { collection: "blog_posts" }) as any).records.map((r: any) => r.title), ["One"], "drafts stay hidden");
    assert.ok(local.workspace.canOpen(PUBLIC, one.photo));
    refuses("not_found", () => call(local.workspace, PUBLIC, "find", { collection: "people" }));
    const [boat] = all("events").records;
    assert.equal(boat.seats_count, 2);
    refuses("refused", () => call(local.workspace, owner, "create", { collection: "seats", data: { event: boat.id, count: -3 } }));
    local.close();
    assert.throws(() => banto("import", join(folder, "old"), "--owner", "--dir", workspace), /already has/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
