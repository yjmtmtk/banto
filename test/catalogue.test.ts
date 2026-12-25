import assert from "node:assert/strict";
import { test } from "node:test";
import { answer } from "../catalogue/answers.js";
import { ask, collect, drawn, exampleOf, shop } from "../catalogue/collect.ts";
import { type Lang, NOW } from "../catalogue/sample.ts";
import { KINDS, type Show } from "../src/plugins/view/kinds.ts";
import type { Data } from "../src/types.ts";

const DAY = 86_400_000;
const ids = (rows: Data[]) => rows.map((r) => String(r.id ?? JSON.stringify(r))).sort();

test("the catalogue shows every display, and answers like the workspace it was made from", () => {
  for (const lang of ["en", "ja"] as Lang[]) {
    const { workspace, files } = shop(lang);
    const made = collect(lang, { workspace, files });
    assert.deepEqual(made.kinds.map((k) => k.show), Object.keys(KINDS));
    for (const kind of made.kinds) {
      const card = drawn(workspace, exampleOf(kind.show as Show, lang));
      const { more } = workspace.shortcuts.answers({ id: "owner", name: "", role: "owner", kind: "person" }, card);
      assert.ok(kind.name && kind.good && kind.ask, kind.show);
      for (const [key, q] of Object.entries(card.data)) {
        const known = made.known[kind.answers[key]!]!;
        const input = q.input ?? {};
        if ("id" in input) { assert.ok(Object.keys(known.by!).length, `${kind.show}: ${key} opens nothing`); continue; }
        // The page cannot ask for the rest nor search beyond what it has, so all of it has to come at once.
        if (key !== `${kind.show}1` && ("after" in input || "q" in input)) { assert.ok(!more.includes(`${kind.show}1`), `${kind.show} has more than one answer holds`); continue; }
        assert.ok(known.rows!.length, `${kind.show}: ${key} has nothing to show`);
        if (!("from" in input)) continue;
        // Windows of time are cut out in the page. Wherever one turns to, it is what the workspace would say.
        for (const [from, long] of [[-60, 30], [-7, 7], [0, 1], [-3, 2], [5, 90]] as const) {
          const day = (n: number) => new Date(Date.parse(NOW.slice(0, 10)) + n * DAY).toISOString().slice(0, 10);
          const span = { from: day(from), to: day(from + long) };
          const real = ask(workspace, card, key, span);
          if (real.length < 200) assert.deepEqual(ids(answer(known, span)), ids(real), `${kind.show}, ${span.from} to ${span.to}`);
        }
      }
    }
  }
});
