import assert from "node:assert/strict";
import { test } from "node:test";
import { call, callAndWait } from "../src/ops.ts";
import { COLUMNS, pack, textOf } from "../src/stacks.ts";
import type { Blobs } from "../src/store.ts";
import type { Data } from "../src/types.ts";
import { COPIES, NO_COPIES } from "../src/schema.ts";
import { as, banto, inUse, open, owner } from "./helpers.ts";

/**
 * A record leaves its words in many places. The test takes one through all of them, erases it for good, and looks for its words in
 * every table of the database, so a new place is found without anyone adding it here.
 */
test("a purge leaves the words of a record nowhere", async () => {
  const s = open({
    name: "x",
    collections: {
      people: { similar: ["name"], lock: { when: "shut == true" }, fields: { shut: { type: "boolean" }, hello: { type: "formula", expr: "'Hello ' & name" }, name: { type: "text" }, code: { type: "text", unique: true }, state: { type: "text", locked: true }, memo: { type: "markdown" }, doc: { type: "file" }, tags: { type: "select", options: ["a", "b"], multiple: true } } },
      other: { fields: { t: { type: "text" } } },
    },
    actions: {
      careful: { on: "people", input: { words: { type: "text" } }, ask: true, steps: [{ set: { memo: "=input.words" } }] },
      add: { input: { words: { type: "text" } }, ask: "input.words != 'free'", steps: [{ create: "people", set: { name: "=input.words" }, as: "made" }] },
      same: { on: "people", ask: true, steps: [{ set: { memo: "=target.memo" } }] },
      tells: { on: "people", steps: [{ set: { state: "told" } }, { tell: "owner", title: "=name", text: "=memo" }] },
      came: { input: { who: { type: "text" } }, steps: [{ create: "people", set: { name: "=input.who" } }] },
      late: { on: "people", input: { who: { type: "text" } }, require: [{ check: "name == 'nobody'", message: "No" }], steps: [{ set: { name: "=input.who" } }] },
      stops: { on: "people", require: [{ check: "name == 'nobody'", message: "No" }], steps: [{ set: { state: "x" } }] },
    },
    jobs: { hourly: { every: "1h", run: "stops", where: "name != null" } },
    hooks: { news: { on: ["people.create", "people.update"], url: "https://example.com/x", body: { text: "='About ' & name" } } },
    inbox: {
      made: { verify: { header: "X-Token", token: true }, secret: "$A", once: "n", run: "came", input: { who: "=who" } },
      late: { verify: { header: "X-Token", token: true }, secret: "$A", once: "n", run: "late", id: "=person", input: { who: "=who" } },
    },
  });
  inUse(s.workspace);
  const kept = new Map<string, Uint8Array>();
  s.workspace.shelf.places = [{ name: "own", get: async (id: string) => kept.get(id) ?? null } as unknown as Blobs];
  const file = (id: string, name: string, content: string) => {
    kept.set(id, new TextEncoder().encode(content));
    s.workspace.shelf.add(owner, { id, name, type: "text/csv", size: content.length }, "own");
    return id;
  };
  const go = (op: string, input: Data, who = banto) => callAndWait(s.workspace, who, op, input) as Promise<any>;
  const approve = (asked: Data) => call(s.workspace, owner, "decide", { change: asked.change, approve: true });
  const WORD = "Canary";
  const texts = Object.fromEntries(s.db.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((r) => [String(r.name), true]));
  /** Every table that has the word somewhere. */
  const holding = () => Object.keys(texts).filter((name) => {
    try {
      return s.db.all(`SELECT * FROM "${name}"`).some((r) => new RegExp(WORD, "i").test(JSON.stringify(r)));
    } catch {
      return false;
    }
  });
  const ids: string[] = [];
  const keep = (id: string) => (ids.push(id), id);

  // Written, sent again with a mark, changed, told, noted, and with a file whose name says it.
  const first = keep(s.do(banto, "create", { collection: "people", requestId: "r1", reason: `${WORD} came by`, data: { name: `${WORD} One`, code: `${WORD}-1`, memo: `${WORD} says h\u00e9llo`, tags: ["a"], doc: file("file_one", `${WORD}.pdf`, "x") } }).record.id);
  s.do(banto, "tells", { id: first });
  // Closed, and opened again.
  for (const shut of [true, false]) s.do(banto, "update", { collection: "people", id: first, data: { shut } });
  s.do(banto, "same", { id: first, reason: `Look at ${WORD}` });
  s.do(banto, "note", { collection: "people", id: first, text: `Call ${WORD}` });
  s.do(banto, "update", { collection: "people", id: first, data: { name: `${WORD} Two` }, requestId: "r2" });
  // A message that went out, one that did not get through, and one that waits.
  const [sent, failed] = s.db.all("SELECT id FROM outbox WHERE hook = 'news' ORDER BY id");
  s.workspace.post.settle(String(sent!.id), 1, null);
  s.workspace.post.settle(String(failed!.id), 9, `400 ${WORD} is not welcome`);
  // Approved, declined, withdrawn, and still waiting. An approved new record has another id than in the request.
  approve(s.do(banto, "careful", { id: first, words: `${WORD} approved` }));
  s.do(owner, "decide", { change: s.do(banto, "careful", { id: first, words: `${WORD} declined` }).change, approve: false, note: `Not ${WORD}` });
  s.do(banto, "withdraw", { change: s.do(banto, "careful", { id: first, words: `${WORD} withdrawn` }).change });
  s.do(banto, "careful", { id: first, words: `${WORD} waiting` });
  approve(s.do(banto, "add", { words: `${WORD} by request` }));
  // Prepared: released, and waiting.
  const plan = (data: Data) => s.do(banto, "prepare", { steps: [{ op: "create", collection: "people", data }, { op: "update", collection: "people", id: first, data: { memo: `${WORD} planned` } }] }).change;
  const released = s.do(banto, "release", { change: plan({ name: `${WORD} released` }) });
  if (released.state === "waiting") approve(released);
  plan({ name: "Somebody else" });
  // From a file: tried with problems, brought in with problems, and brought in with a person's yes.
  const rows = `name,code,state\n${WORD} Three,${WORD}-3,in\n${WORD} Four,${WORD}-1,in\n`;
  await go("import_csv", { file: file("file_a", "a.csv", rows), collection: "people", skip: true, preview: true });
  await go("import_csv", { file: file("file_b", "b.csv", rows), collection: "people", skip: true, columns: { name: "name", code: "code" }, data: { memo: `${WORD} from a file` } });
  const asked = (await go("import_csv", { file: file("file_c", "c.csv", rows.replaceAll("-3", "-5").replaceAll("-1", "-6")), collection: "people" })) as Data;
  if (asked.state === "waiting") approve(asked);
  await new Promise((r) => setTimeout(r, 50));
  await go("read_csv", { file: "file_c" });
  // From another service: done, and one that cannot be dealt with.
  s.workspace.post.receive("made", { n: 1, who: `${WORD} sent` }, { id: null, proof: null });
  s.workspace.post.receive("late", { n: 2, who: `${WORD} sent`, person: first }, { id: null, proof: null });
  s.advance(2 * 3_600_000);
  s.workspace.tick();
  s.do(as("banto", "banto", "agent"), "catch_up");

  // Part of it has moved to the archive, with what the record was called before.
  const lines = s.db.all(`SELECT ${COLUMNS.join()} FROM journal WHERE seq <= (SELECT min(seq) + 3 FROM journal WHERE record = ?) ORDER BY seq`, first);
  const load = { first: Number(lines[0]!.seq), last: Number(lines.at(-1)!.seq), lines, text: textOf(lines) };
  kept.set("file_archive", await pack(load.text));
  assert.ok(load.text.includes(WORD) && s.workspace.stacks.settle(load, { id: "file_archive", size: 1 }, "own"));
  s.db.all("INSERT INTO former VALUES(1,'people',?,'name',?,1,'2026-01-01','{}')", first, `${WORD} One`);

  const before = holding();
  for (const r of s.db.all(`SELECT id FROM c_people`)) if (!ids.includes(String(r.id))) keep(String(r.id));
  s.do(owner, "delete", { collection: "people", ids, reason: `${WORD} asked us to` });
  const { stillInFiles } = s.do(owner, "purge", { records: ids.map((id) => ({ collection: "people", id })) });
  const tables = Object.keys(texts).filter((name) => !name.startsWith("c_") && !name.includes(":"));
  assert.deepEqual(tables.filter((name) => !(COPIES as readonly string[]).includes(name) && !Object.hasOwn(NO_COPIES, name)), [], "say in schema.ts whether these keep words of records");
  assert.deepEqual(COPIES.filter((name) => !before.includes(name)), [], "the record left no word here, so nothing was tested");
  const left = holding().map((name) => s.db.all(`SELECT * FROM "${name}"`).filter((r) => new RegExp(WORD, "i").test(JSON.stringify(r))).map((r) => `${name}: ${JSON.stringify(Object.fromEntries(Object.entries(r).filter(([, v]) => new RegExp(WORD, "i").test(String(v)))))}`));
  assert.deepEqual(left.flat(), []);
  assert.deepEqual(stillInFiles.sort(), ["file_b", "file_c"]);
  // The file of the archive is written anew without it. The old one goes.
  const stained = s.workspace.stacks.stained()!;
  const text = await s.workspace.stacks.cleaned(stained);
  assert.ok(!text.includes(WORD) && text.split("\n").length === lines.length);
  s.workspace.stacks.replace(stained, text, { id: "file_anew", size: 1 }, "own");
  assert.equal(s.workspace.stacks.stained(), null);
  assert.equal(s.db.all("SELECT gone FROM files WHERE id = 'file_archive'")[0]!.gone, 1);
});
