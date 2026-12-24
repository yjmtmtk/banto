import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { validate } from "../src/blueprint.ts";
import { PLUGINS } from "../src/plugins.ts";
import { PUBLIC } from "../src/actors.ts";
import type { Actor, Blueprint } from "../src/types.ts";
import { banto, open, owner, preset, refuses } from "./helpers.ts";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const JAPANESE = /[\u3041-\u3096\u30a1-\u30fa\u4e00-\u9fff]/;

test("presets come in English and Japanese, and do the same", () => {
  const names = readdirSync(new URL("../blueprints", import.meta.url)).filter((n) => n.endsWith(".json"));
  assert.deepEqual(names, readdirSync(new URL("../blueprints/ja", import.meta.url)));
  for (const name of names) {
    const [en, ja] = [`blueprints/${name}`, `blueprints/ja/${name}`].map((p) => validate(JSON.parse(read(p)), PLUGINS));
    assert.equal(JAPANESE.test(JSON.stringify(en)), false, name);
    const shape = (bp: Blueprint) => JSON.stringify([
      Object.entries(bp.collections).map(([n, c]) => [n, Object.entries(c.fields).map(([f, d]) => [f, d.type])]),
      Object.entries(bp.actions ?? {}).map(([n, a]) => [n, a.steps.length, a.require?.length]), Object.keys(bp.roles ?? {}),
    ]);
    assert.equal(shape(en!), shape(ja!), name);
  }
});

test("a visitor reads what is wrong with a form in their language; programs always get English", () => {
  const t = open(preset("news"));
  const send = (actor: Actor) => refuses("invalid", () => t.do(actor, "create", { collection: "inquiries", data: { name: "x".repeat(81), message: "hi" } })).message;
  assert.equal(send({ ...PUBLIC, lang: "ja" }), "作成できません（お名前: 80 文字までです（いま 81 文字） / メール: 入れてください）");
  assert.equal(send({ ...PUBLIC, lang: "de" }), "Cannot create (お名前: can have at most 80 characters (this has 81) / メール: is required)");
  assert.equal(send({ ...banto, lang: "ja" }), send(owner));
  const visitor: Actor = { ...PUBLIC, lang: "ja", origin: "1.2.3.4" };
  for (let i = 0; i < 10; i++) t.do(visitor, "create", { collection: "inquiries", data: { name: "x", email: "a@b.c", message: "hi" } });
  refuses("too_many", () => t.do(visitor, "create", { collection: "inquiries", data: { name: "x", email: "a@b.c", message: "hi" } }), /秒後にもう一度/);
});

test("what AIs and programs read is in English", () => {
  const t = open();
  const seen = JSON.stringify([t.do({ ...owner, name: "Owner" }, "describe"), t.do(owner, "members")]);
  assert.equal(JAPANESE.test(seen), false, seen);
  // Words for people are in messages.ts, those that show a page's data in the site plugin, and csv.ts knows how people write yes and no.
  const people = /^(messages|csv|.*assets\.gen|plugins\/site\/pages)\.ts$/;
  for (const path of readdirSync(new URL("../src", import.meta.url), { recursive: true }) as string[])
    if (path.endsWith(".ts") && !people.test(path)) assert.equal(JAPANESE.test(read(`src/${path}`)), false, path);
});
