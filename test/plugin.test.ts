import assert from "node:assert/strict";
import { test } from "node:test";
import { handle } from "../src/http.ts";
import type { Plugin } from "../src/plugin.ts";
import { PLUGINS } from "../src/plugins.ts";
import { call } from "../src/ops.ts";
import { Workspace } from "../src/workspace.ts";
import type { Data } from "../src/types.ts";
import { banto, inUse, open, owner, preset, refuses } from "./helpers.ts";

const get = async (t: ReturnType<typeof open>, path: string) => {
  const res = await handle(new Request(`https://workspace.example${path}`), { workspace: t.workspace, blobs: null });
  return { status: res.status, headers: res.headers, text: await res.text() };
};

test("the core alone: collections, actions and requests work without plugins", async () => {
  const t = open(preset("booking"), undefined, []);
  assert.equal(t.do(banto, "describe").plugins, undefined);
  assert.match((await get(t, "/")).text, /Connect an AI/);
  assert.equal((await get(t, "/banto.js")).status, 404);
  const wrong = refuses("invalid", () => t.do(banto, "apply", { patch: { plugins: { site: {} } } }));
  assert.match(JSON.stringify(wrong.details), /not installed/);
});

test("a plugin works only where the blueprint has it, and stops when removed; data stays", async () => {
  const t = open(preset("booking"));
  assert.ok(t.do(banto, "describe").plugins.canAdd.site);
  assert.match(t.do(banto, "blueprint", { guide: true }).guide, /`site`/);
  assert.match(t.do(banto, "blueprint", { plugin: "site" }).guide, /data-banto/);
  assert.equal((await get(t, "/banto.js")).status, 404);
  assert.notEqual(t.do(banto, "apply", { patch: { plugins: { site: { pages: { "/": { title: "店", html: "<h1>ようこそ</h1>" } } } } } }).state, "waiting");
  assert.match((await get(t, "/")).text, /ようこそ/);
  assert.deepEqual(t.do(banto, "describe").plugins.site.pages, ["/（店）"]);
  t.do(banto, "apply", { patch: { plugins: { site: null } } });
  assert.match((await get(t, "/")).text, /Connect an AI/);
  t.do(banto, "apply", { revision: 2 });
  assert.match((await get(t, "/")).text, /ようこそ/);
});

test("a plugin cannot take paths of the core or read hidden data, and always runs isolated", async () => {
  const greedy: Plugin<{ word?: string }> = {
    name: "greedy", summary: "試験用", guide: "",
    check: (config, _, bad) => void (typeof config.word === "string" || bad("word", "文字が必要です")),
    fetch(host, _, url) {
      if (url.pathname === "/peek") {
        try {
          return Response.json(host.visit("find", { collection: "bookings" }));
        } catch (e) {
          return new Response((e as Error).message, { status: 403 });
        }
      }
      return new Response(`<script>${host.config.word}</script>`, { headers: { "Content-Type": "text/html", "Set-Cookie": "a=b", "Content-Security-Policy": "default-src *" } });
    },
  };
  const t = open(preset("booking"), undefined, [...PLUGINS, greedy]);
  inUse(t.workspace);
  const wrong = refuses("invalid", () => t.do(banto, "apply", { patch: { plugins: { greedy: { word: 1 } } } }));
  assert.equal((wrong.details as Data[])[0]!.field, "plugins.greedy.word");
  assert.ok(t.do(banto, "apply", { patch: { plugins: { greedy: { word: "x" } } } }).state === "waiting", "a plugin that does not explain its changes always asks");
  t.do(owner, "apply", { patch: { plugins: { greedy: { word: "x" } } } });
  const own = await get(t, "/anything");
  assert.match(own.headers.get("Content-Security-Policy")!, /^sandbox (?!.*allow-same-origin)/);
  assert.equal(own.headers.get("Set-Cookie"), null);
  for (const path of ["/join", "/ask/ask_x", "/api/describe", "/person.js", "/health"]) assert.ok(!(await get(t, path)).text.includes("<script>x"), path);
  assert.equal((await get(t, "/peek")).status, 403);
});

test("a plugin that Banto no longer has stands in nobody's way", async () => {
  const gone: Plugin = { name: "gone", summary: "", guide: "", check: () => {} };
  const old = open(preset("booking"), undefined, [...PLUGINS, gone]);
  old.do(banto, "apply", { patch: { plugins: { gone: { color: "red" } } } });
  inUse(old.workspace);
  const workspace = new Workspace(old.db, () => old.clock.now, PLUGINS);
  const act = (input: Data) => call(workspace, banto, "apply", input) as Data;
  const before = workspace.rev;
  assert.ok(call(workspace, banto, "describe", {}));
  assert.match(JSON.stringify(act({ patch: { description: "x" } }).notes), /plugin gone is not installed any more/);
  assert.equal(workspace.blueprint.description, "x");
  refuses("invalid", () => act({ patch: { plugins: { other: {} } } }));
  refuses("invalid", () => act({ patch: { plugins: { gone: { color: "blue" } } } }));
  assert.notEqual(act({ patch: { plugins: { gone: null } } }).state, "waiting", "nobody has to be asked about what does nothing");
  assert.deepEqual(workspace.blueprint.plugins ?? {}, {});
  refuses("invalid", () => act({ patch: { plugins: { gone: {} } } }));
  const back = act({ revision: before });
  assert.equal(back.state, "waiting", "an earlier blueprint that had it can come back, once a person has seen what would wait in it");
  call(workspace, owner, "decide", { change: back.change, approve: true });
  assert.equal(workspace.blueprint.description, old.workspace.blueprint.description);
});
