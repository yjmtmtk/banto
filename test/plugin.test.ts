import assert from "node:assert/strict";
import { test } from "node:test";
import { handle } from "../src/http.ts";
import type { Plugin } from "../src/plugin.ts";
import { PLUGINS } from "../src/plugins.ts";
import type { Data } from "../src/types.ts";
import { banto, open, owner, preset, refuses } from "./helpers.ts";

const get = async (t: ReturnType<typeof open>, path: string) => {
  const res = await handle(new Request(`https://shop.example${path}`), { shop: t.shop, blobs: null });
  return { status: res.status, headers: res.headers, text: await res.text() };
};

test("芯だけの店: 部品がなくても、台帳も操作も伺いも動く", async () => {
  const t = open(preset("booking"), undefined, []);
  assert.equal(t.do(banto, "describe").plugins, undefined);
  assert.match((await get(t, "/")).text, /AI からつないで/);
  assert.equal((await get(t, "/banto.js")).status, 404);
  const wrong = refuses("invalid", () => t.do(banto, "apply", { patch: { plugins: { site: {} } } }));
  assert.match(JSON.stringify(wrong.details), /この部品は入っていません/);
});

test("部品は、設計図に書いた店でだけ働き、消せば止まる。データは消えない", async () => {
  const t = open(preset("booking"));
  assert.ok(t.do(banto, "describe").plugins.canAdd.site);
  assert.match(t.do(banto, "blueprint", { guide: true }).guide, /`site`/);
  assert.match(t.do(banto, "blueprint", { plugin: "site" }).guide, /data-banto/);
  assert.equal((await get(t, "/banto.js")).status, 404);
  assert.ok(!t.do(banto, "apply", { patch: { plugins: { site: { pages: { "/": { title: "店", html: "<h1>ようこそ</h1>" } } } } } }).asked);
  assert.match((await get(t, "/")).text, /ようこそ/);
  assert.deepEqual(t.do(banto, "describe").plugins.site.pages, ["/（店）"]);
  t.do(banto, "apply", { patch: { plugins: { site: null } } });
  assert.match((await get(t, "/")).text, /AI からつないで/);
  t.do(banto, "apply", { revision: 2 });
  assert.match((await get(t, "/")).text, /ようこそ/);
});

test("部品は、芯の場所を奪えず、見えないデータを読めず、必ず切り離して動く", async () => {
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
  const wrong = refuses("invalid", () => t.do(banto, "apply", { patch: { plugins: { greedy: { word: 1 } } } }));
  assert.equal((wrong.details as Data[])[0]!.field, "plugins.greedy.word");
  assert.ok(t.do(banto, "apply", { patch: { plugins: { greedy: { word: "x" } } } }).asked, "変更点を説明しない部品は、いつも人に確かめる");
  t.do(owner, "apply", { patch: { plugins: { greedy: { word: "x" } } } });
  const own = await get(t, "/anything");
  assert.match(own.headers.get("Content-Security-Policy")!, /^sandbox (?!.*allow-same-origin)/);
  assert.equal(own.headers.get("Set-Cookie"), null);
  for (const path of ["/join", "/ask/ask_x", "/api/describe", "/person.js", "/health"]) assert.ok(!(await get(t, path)).text.includes("<script>x"), path);
  assert.equal((await get(t, "/peek")).status, 403);
});
