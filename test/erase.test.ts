import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { diff } from "../src/diff.ts";
import { ObantoError } from "../src/errors.ts";
import { voice } from "../src/messages.ts";
import { fileBlobs } from "../src/node.ts";
import { available } from "../src/ops.ts";
import { keep } from "../src/rewind.ts";
import { shelve, unpack } from "../src/stacks.ts";
import { DAY } from "../src/time.ts";
import type { Blueprint, Data, Erase } from "../src/types.ts";
import { view } from "../src/view.ts";
import { dice } from "./dice.ts";
import { banto, inUse, open, owner, refuses } from "./helpers.ts";

const WORD = "Canary";
const LEFT: Erase = { when: "leftOn < add(today(), -12, 'months')", wait: "3d" };
const office = (erase: Erase | null = LEFT, more: Data = {}): Data => ({
  name: "Office", timezone: "Asia/Tokyo",
  collections: {
    people: {
      ...(erase ? { erase } : {}), search: true,
      fields: { name: { type: "text", required: true }, phone: { type: "text", label: "Phone" }, memo: { type: "markdown" }, photo: { type: "file" }, plan: { type: "file" }, leftOn: { type: "date" }, rank: { type: "number" }, hello: { type: "formula", expr: "'Hello ' & name" }, paid: { type: "rollup", from: "bills", via: "who", op: "sum", field: "total" } },
    },
    bills: {
      lock: { when: "sent == true", except: ["paid"] },
      fields: { no: { type: "number" }, who: { type: "ref", to: "people" }, total: { type: "number" }, sent: { type: "boolean" }, paid: { type: "boolean" }, to: { type: "formula", expr: "'To ' & who.name" }, call: { type: "formula", expr: "'Call ' & who.phone" } },
    },
    teams: { fields: { title: { type: "text" }, members: { type: "ref", to: "people", multiple: true } } },
    ...((more.collections as Data | undefined) ?? {}),
  },
  ...Object.fromEntries(Object.entries(more).filter(([k]) => k !== "collections")),
});
type Shop = ReturnType<typeof open>;
/** Lets days go by, one after the other, as a computer that is on would have them. */
function days(s: Shop, n: number) {
  for (let i = 0; i < n; i++) {
    s.advance(DAY);
    for (let round = 0; round < 50; round++) { s.workspace.tick(); if (!s.workspace.busy) break; }
  }
}
const person = (s: Shop, data: Data = {}): string => s.do(owner, "create", { collection: "people", data: { name: `${WORD} One`, phone: `${WORD}-1`, memo: `about ${WORD}`, leftOn: "2020-01-01", rank: 3, ...data } }).record.id;
const there = (s: Shop, collection: string, id: string) => s.db.all(`SELECT data FROM c_${collection} WHERE id = ?`, id)[0];
/** Every table that has the word somewhere, whatever it is for. */
const holding = (s: Shop, word = WORD) => s.db.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'p:%' AND name NOT IN ('blueprints')")
  .flatMap(({ name }) => s.db.all(`SELECT * FROM "${String(name)}"`).filter((r) => JSON.stringify(r).includes(word)).map((r) => `${String(name)}: ${JSON.stringify(r)}`));

test("a record goes for good once its condition has held for a while, and not a word of it stays", () => {
  const s = open(office());
  const [gone, stays, corrected] = [person(s), person(s, { name: "Bob", phone: "1", memo: "x", leftOn: null }), person(s, { name: "Cleo", phone: "2", memo: "y" })];
  s.do(owner, "update", { collection: "people", id: gone, data: { rank: 4 }, reason: `${WORD} asked` });
  s.do(owner, "delete", { collection: "people", id: gone });
  s.do(owner, "undo", { change: s.db.all("SELECT tx FROM journal ORDER BY seq DESC LIMIT 1")[0]!.tx });
  s.workspace.tick();
  const waiting = s.do(owner, "erasures").erasures[0];
  assert.deepEqual([waiting.waiting, waiting.records.map((r: Data) => r.id).sort()], [2, [gone, corrected].sort()]);
  assert.equal(Date.parse(waiting.records[0].goes) - Date.parse(waiting.records[0].dueSince), 3 * DAY);
  days(s, 2);
  assert.ok(there(s, "people", gone), "still waiting");
  // Whoever corrects it in time keeps it, and if it is due again, the time begins anew.
  s.do(owner, "update", { collection: "people", id: corrected, data: { leftOn: null } });
  days(s, 2);
  assert.equal(there(s, "people", gone), undefined);
  assert.deepEqual(holding(s), []);
  assert.ok(there(s, "people", stays) && there(s, "people", corrected));
  s.do(owner, "update", { collection: "people", id: corrected, data: { leftOn: "2020-01-01" } });
  days(s, 3);
  assert.ok(there(s, "people", corrected));
  days(s, 2);
  assert.equal(there(s, "people", corrected), undefined);
  assert.equal(s.do(owner, "find", { collection: "people", search: "Cleo" }).records.length, 0);
  assert.equal(s.db.all('SELECT count(*) n FROM "n:people:"')[0]!.n, 1, "the index for search forgets too");
  // What is left says that it happened, and by which rule.
  const said = s.db.all("SELECT actor, reason, after FROM journal WHERE op = 'erase'");
  assert.deepEqual(said.map((r) => JSON.parse(String(r.after)).purged), [`people/${gone}`, `people/${corrected}`]);
  assert.match(String(said[0]!.reason), /leftOn </);
  assert.ok(!JSON.stringify(s.do(banto, "catch_up")).includes('"erase"'), "and it is no news");
});

test("only some fields go, also out of what was before, and the rest of the record stays with its figures", () => {
  const s = open(office({ ...LEFT, fields: ["name", "phone", "memo", "photo"], instead: { name: "(erased)" } }, { hooks: { news: { on: ["people.update", "people.delete"], url: "https://example.com/x", body: { id: "=id", name: "=name" } } } }));
  const file = (id: string) => (s.workspace.shelf.add(owner, { id, name: `${WORD}.png`, type: "image/png", size: 1 }), id);
  const id = person(s, { photo: file("file_face"), plan: file("file_plan"), memo: `![x](/files/file_inmemo) ${WORD}` });
  file("file_inmemo"), file("file_old");
  s.do(owner, "update", { collection: "people", id, data: { photo: "file_old" } });
  s.do(owner, "update", { collection: "people", id, data: { photo: "file_face", rank: 5, phone: `${WORD}-2` } });
  const bill = s.do(owner, "create", { collection: "bills", data: { no: 1, who: id, total: 700 } }).record.id;
  s.do(owner, "update", { collection: "bills", id: bill, data: { sent: true } });
  assert.equal(s.do(owner, "get", { collection: "bills", id: bill }).record.to, `To ${WORD} One`);
  const version = s.do(owner, "get", { collection: "people", id }).record.version;
  s.db.all("DELETE FROM outbox");
  days(s, 5);
  const now = s.do(owner, "get", { collection: "people", id }).record;
  assert.deepEqual([now.name, now.phone ?? null, now.memo ?? null, now.photo ?? null, now.plan, now.rank, now.paid, now.hello, now.version], ["(erased)", null, null, null, "file_plan", 5, 700, "Hello (erased)", version]);
  s.db.all("UPDATE files SET name = 'x' WHERE id = 'file_plan'");
  assert.deepEqual(holding(s), []);
  assert.deepEqual(s.db.all("SELECT id FROM files WHERE gone = 0").map((r) => r.id), ["file_plan"], "files of these fields went with them, former ones too");
  // The bill that was sent goes on without the name, and keeps its figure.
  assert.deepEqual([s.do(owner, "get", { collection: "bills", id: bill }).record.to, s.do(owner, "get", { collection: "bills", id: bill }).record.total], ["To (erased)", 700]);
  assert.deepEqual(s.db.all("SELECT body FROM outbox").map((r) => JSON.parse(String(r.body))), [{ id, name: "(erased)" }], "other systems hear of it, once");
  // Its history goes on, and undo brings nothing back.
  const history = s.do(owner, "history", { collection: "people", id });
  assert.ok(!JSON.stringify(history).includes(WORD) && history.versions.length >= 3);
  s.do(owner, "restore", { collection: "people", id, version: 1 });
  assert.deepEqual([s.do(owner, "get", { collection: "people", id }).record.name, s.do(owner, "get", { collection: "people", id }).record.rank], ["(erased)", 3]);
  assert.deepEqual(holding(s), []);
  // Somebody writes it in again: it waits again, and goes again.
  s.do(owner, "update", { collection: "people", id, data: { phone: `${WORD}-3` } });
  days(s, 3);
  assert.equal(s.do(owner, "get", { collection: "people", id }).record.phone, `${WORD}-3`);
  days(s, 2);
  assert.deepEqual(holding(s), []);
  // Anything else that is written leaves it erased, and what came and went in between does not.
  const waits = () => (days(s, 1), s.do(owner, "erasures").erasures[0].records.map((r: Data) => r.id));
  s.do(owner, "update", { collection: "people", id, data: { rank: 6 } });
  assert.deepEqual(waits(), []);
  for (const phone of [`${WORD}-4`, null]) s.do(owner, "update", { collection: "people", id, data: { phone } });
  assert.deepEqual(waits(), [id]);
  days(s, 4);
  assert.deepEqual([holding(s), waits()], [[], []]);
  // Deleted, it goes as a whole.
  s.do(owner, "delete", { collection: "bills", id: s.do(owner, "create", { collection: "bills", data: { no: 2 } }).record.id });
});

test("a field of a closed bill loses its words only where they came from a field that went", () => {
  const s = open(office({ ...LEFT, fields: ["phone"] }));
  const id = person(s, { name: "Dora", memo: "" });
  const bill = s.do(owner, "create", { collection: "bills", data: { no: 1, who: id, total: 700, sent: true } }).record.id;
  s.do(owner, "update", { collection: "people", id, data: { name: "Dora Married" } });
  days(s, 5);
  const now = s.do(owner, "get", { collection: "bills", id: bill }).record;
  assert.deepEqual([now.to, now.call], ["To Dora", "Call "], "the name stays as it was when the bill was sent");
  assert.deepEqual(holding(s), []);
});

test("what others refer to stays and is told, until they go or let go of it", () => {
  const s = open(office());
  const [id, member] = [person(s), person(s, { name: "Eve" })];
  const bill = s.do(owner, "create", { collection: "bills", data: { no: 1, who: id, total: 5 } }).record.id;
  const team = s.do(owner, "create", { collection: "teams", data: { title: "A", members: [member] } }).record.id;
  days(s, 5);
  assert.ok(there(s, "people", id) && there(s, "people", member));
  const [note] = s.db.all("SELECT text FROM notes WHERE id = 'note_erase_people' AND done_at IS NULL");
  assert.match(String(note?.text), /^2 records of people should be erased by now, but (bills\.who|teams\.members) refers to them/);
  assert.equal(s.do(owner, "erasures", { collection: "people" }).erasures[0].stay.count, 2);
  s.do(owner, "delete", { collection: "teams", id: team });
  // With a rule of its own, what refers to it goes first, in the same pass.
  s.do(owner, "apply", { patch: { collections: { bills: { erase: { when: "total == 5", wait: "1d" } } } } });
  days(s, 3);
  assert.deepEqual([there(s, "people", id), there(s, "people", member), there(s, "bills", bill)], [undefined, undefined, undefined]);
  assert.equal(s.db.all("SELECT 1 FROM notes WHERE id = 'note_erase_people' AND done_at IS NULL").length, 0);
});

test("a closed record goes when its time is up, and deleted ones go some days after", () => {
  const s = open(office({ deleted: "30d" }, {}));
  s.do(owner, "apply", { patch: { collections: { bills: { erase: { when: "no < 10", wait: "1d" } } } } });
  const bill = s.do(owner, "create", { collection: "bills", data: { no: 1, total: 5, sent: true } }).record.id;
  const id = person(s);
  s.do(owner, "delete", { collection: "people", id });
  days(s, 3);
  assert.equal(there(s, "bills", bill), undefined);
  days(s, 26);
  assert.ok(there(s, "people", id), "can still be undone");
  days(s, 3);
  assert.equal(there(s, "people", id), undefined);
  assert.deepEqual(holding(s), []);
});

test("a person agrees once, when a rule is set or reaches further", () => {
  const base = office(null) as unknown as Blueprint;
  const careful = (a: Erase | null, b: Erase | null) => {
    const [x, y] = [a, b].map((erase) => office(erase) as unknown as Blueprint) as [Blueprint, Blueprint];
    return diff(x, y).some((c) => c.careful);
  };
  const some: Erase = { ...LEFT, fields: ["phone"] };
  for (const [a, b, asks] of [
    [null, LEFT, true], [LEFT, null, false], [LEFT, { ...LEFT, wait: "2d" }, true], [LEFT, { ...LEFT, wait: "9d" }, false], [LEFT, { when: LEFT.when! }, false], [{ when: LEFT.when! }, LEFT, true],
    [LEFT, { ...LEFT, when: "leftOn != null" }, true], [some, LEFT, true], [LEFT, some, false], [some, { ...some, fields: ["phone", "memo"] }, true], [{ ...some, fields: ["phone", "memo"] }, some, false],
    [some, { ...some, instead: { phone: "x" } }, true], [LEFT, { ...LEFT, deleted: "30d" }, true], [{ deleted: "30d" }, { deleted: "20d" }, true], [{ deleted: "30d" }, { deleted: "40d" }, false], [LEFT, { deleted: "30d" }, true],
  ] as [Erase | null, Erase | null, boolean][]) assert.equal(careful(a, b), asks, JSON.stringify([a, b]));
  // What the condition rests on decides as much as the condition.
  const over = (expr: string) => ({ ...base, collections: { ...base.collections, people: { ...base.collections.people!, erase: { when: "old" }, fields: { ...base.collections.people!.fields, old: { type: "formula", expr } } } } }) as Blueprint;
  assert.ok(diff(over("rank > 5"), over("rank > 1")).some((c) => c.careful));

  const s = open(office(null));
  inUse(s.workspace);
  const ids = [person(s, { memo: "" }), person(s, { name: "Fay", memo: "" })];
  const patch = { patch: { collections: { people: { erase: { ...LEFT, deleted: "30d", fields: ["name", "phone"], instead: { name: "(erased)" } } } } } };
  const plan = s.do(banto, "plan", patch);
  assert.deepEqual([plan.needsApproval, plan.erases[0].due, plan.erases[0].deleted, plan.erases[0].sample], [true, 2, 0, ids]);
  const asked = s.do(banto, "apply", patch);
  assert.equal(asked.state, "waiting");
  const texts = Object.fromEntries((["en", "ja"] as const).map((lang) => [lang, JSON.stringify(view(s.workspace.requests.slip(asked.change, owner), voice(lang)))]));
  for (const part of ["Due now: 2", `${WORD} One`, "Fay", "3 days", "name, replaced by", "Phone", "30 days", "cannot be undone"]) assert.ok(texts.en!.includes(part), `${part} in ${texts.en}`);
  for (const part of ["いま当てはまるのは2件", "3日", "「(erased)」に置き換え", "消えます"]) assert.ok(texts.ja!.includes(part), `${part} in ${texts.ja}`);
  days(s, 5);
  assert.ok(s.do(owner, "get", { collection: "people", id: ids[0] }).record.phone, "nothing goes before the yes");
  // More came meanwhile. The rule is the same, so the yes still holds.
  person(s, { name: "Gus", memo: "" });
  s.do(owner, "decide", { change: asked.change, approve: true });
  days(s, 5);
  assert.deepEqual(holding(s), []);
  // Nothing of the names is in the journal of the change itself, and taking the rule away asks nobody.
  assert.equal(s.do(banto, "apply", { patch: { collections: { people: { erase: null } } } }).revision, 3);
  assert.equal(s.workspace.expiry.nextWake(), null);
  assert.deepEqual(s.db.all("SELECT * FROM erasures"), []);
});

test("a rule that cannot work is refused with a reason", () => {
  const says = (erase: unknown, message: RegExp, more: Data = {}) => (refuses("invalid", () => open(office(erase as Erase, more)), undefined).details as any[]).some((d) => message.test(`${d.field} ${d.message}`)) || assert.fail(`${String(message)}`);
  says({}, /needs when/);
  says({ when: "leftOn <" }, /erase\.when/);
  says({ when: "nothing == 1" }, /erase\.when/);
  says({ when: "true", wait: "1h" }, /at least 1d/);
  says({ deleted: "x" }, /at least 1d/);
  says({ deleted: "3d", wait: "3d" }, /goes with when/);
  says({ when: "true", fields: [] }, /names no field/);
  says({ when: "true", fields: ["name"] }, /is required/);
  says({ when: "true", fields: ["hello"] }, /written by nobody/);
  says({ when: "true", fields: ["nope"] }, /no field nope/);
  says({ when: "true", instead: { name: "x" } }, /goes with fields/);
  says({ when: "true", fields: ["phone"], instead: { memo: "x" } }, /goes with a field named/);
  says({ when: "true", fields: ["photo"], instead: { photo: "file_x" } }, /only be emptied/);
  says({ when: "true", fields: ["phone"], instead: { phone: "=name" } }, /An expression could/);
  says({ when: "true", fields: ["rank"], instead: { rank: "many" } }, /rank/);
  says({ whenn: "true" }, /whenn/);
});

test("the archive forgets too: files of the journal and of records, whole records and single fields", async () => {
  for (const fields of [undefined, { name: "(erased)", phone: null }] as (Data | undefined)[]) {
    const s = open({
      name: "x", archive: { journal: "90d", records: { visits: { after: "30d" } } },
      collections: { visits: { fields: { name: { type: "text" }, phone: { type: "text" }, on: { type: "date" }, n: { type: "number" } } }, keep: { fields: { t: { type: "text" } } } },
    });
    const { workspace } = s;
    workspace.cold.limits.rows = 10;
    workspace.stacks.limits = { rows: 10, stay: 5 };
    workspace.expiry.limits.window = 7;
    const blobs = fileBlobs(mkdtempSync(join(tmpdir(), "erase-")));
    workspace.shelf.useStores({ blobs });
    const day = async (n: number) => {
      for (let i = 0; i < n; i++) {
        s.advance(DAY);
        for (let round = 0; round < 60; round++) { await workspace.stacks.reaching(() => workspace.tick()); await shelve(workspace, blobs); if (!workspace.busy) break; }
      }
    };
    const ids: string[] = [];
    for (let i = 0; i < 40; i++) ids.push(s.do(owner, "create", { collection: "visits", data: { name: `${i % 4 ? "Zed" : WORD} ${i}`, phone: `${i % 4 ? "" : WORD}${i}`, on: i % 4 ? "2026-12-01" : "2020-01-01", n: i } }).record.id);
    for (const id of ids.slice(0, 20)) s.do(owner, "update", { collection: "visits", id, data: { n: 100 } });
    await day(130);
    assert.ok(workspace.archived.has("visits") && workspace.stacks.any(), "both are in use");
    assert.ok(s.db.all("SELECT 1 FROM cold WHERE instr(ranges, ?)", WORD).length, "what a file has at least and at most is a word too");
    // One field has another name by now, and one that is new has its former name.
    s.do(owner, "apply", { rename: { "visits.phone": "tel" }, patch: { collections: { visits: { fields: { phone: { type: "text" } } } } } });
    s.do(owner, "apply", { patch: { collections: { visits: { erase: { when: "on < '2025-01-01'", wait: "2d", ...(fields ? { fields: ["name", "tel"], instead: { name: "(erased)" } } : {}) } } } } });
    await day(25);
    assert.deepEqual(holding(s), []);
    for (const { id } of s.db.all("SELECT id FROM files WHERE gone = 0")) assert.ok(!(await unpack((await blobs.get(String(id)))!)).includes(WORD), "a file still has it");
    const left = (await workspace.stacks.reaching(() => s.workspace.find(owner, { collection: "visits", limit: 100 }))).records;
    assert.equal(left.length, fields ? 40 : 30);
    assert.equal(left.reduce((n: number, r: Data) => n + Number(r.n), 0), left.reduce((n: number, r: Data) => n + (ids.indexOf(String(r.id)) < 20 ? 100 : ids.indexOf(String(r.id))), 0));
    if (fields) assert.deepEqual(left.filter((r: Data) => r.name === "(erased)").map((r: Data) => r.tel ?? null), Array(10).fill(null));
    assert.ok(left.some((r: Data) => String(r.tel) === "39"), "the others keep theirs");
  }
});

test("what was erased is erased again when the whole database goes back, also under the names fields had then", () => {
  for (const fields of [undefined, { name: "(erased)", tel: null }] as (Data | undefined)[]) {
    const s = open(office(null));
    const [id, later] = [person(s), person(s, { name: "Hal", phone: "9", memo: "", leftOn: null })];
    s.advance(60_000);
    const to = s.workspace.now();
    const copy = Object.fromEntries(s.db.all("SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'c\\_%' ESCAPE '\\' OR name IN ('journal','blueprints','meta','former','opened','changes','links','file_uses','erasures','files','jobs'))").map((r) => [String(r.name), s.db.all(`SELECT * FROM "${String(r.name)}"`)]));
    s.advance(60_000);
    s.do(owner, "apply", { rename: { "people.phone": "tel" }, patch: { collections: { bills: { fields: { call: { type: "formula", expr: "'Call ' & who.tel" } } }, people: { erase: { ...LEFT, wait: "1d", ...(fields ? { fields: ["name", "tel", "memo"], instead: { name: "(erased)" } } : {}) } } } } });
    days(s, 3);
    assert.deepEqual(holding(s), []);
    const kept = keep(s.db, { token: "t", at: s.workspace.now(), to, undo: "" });
    assert.deepEqual(fields ? kept.emptied : kept.erased, fields ? [{ what: `people/${id}`, fields: { name: "(erased)", phone: null, memo: null } }] : [`people/${id}`]);
    // As the database was then.
    s.db.all("DROP TABLE c_people");
    const old = open(office(null));
    for (const [name, rows] of Object.entries(copy)) {
      old.db.all(`DELETE FROM "${name}"`);
      for (const row of rows) {
        const names = Object.keys(row).filter((n) => !n.startsWith("f:"));
        old.db.all(`INSERT INTO "${name}"(${names.join()}) VALUES(${names.map(() => "?").join()})`, ...names.map((n) => row[n]!));
      }
    }
    old.clock.now = new Date(s.clock.now);
    old.workspace.eraser.afterReturn(kept);
    assert.deepEqual(holding(old), []);
    assert.equal(old.do(owner, "get", { collection: "people", id: later }).record.name, "Hal");
    if (fields) assert.deepEqual([old.do(owner, "get", { collection: "people", id }).record.name, old.do(owner, "get", { collection: "people", id }).record.rank], ["(erased)", 3]);
    else assert.equal(there(old, "people", id), undefined);
  }
});

test("many go in small steps, and only those who run the workspace look", () => {
  const s = open(office(LEFT, { roles: { staff: { can: { people: true } } } }));
  s.workspace.expiry.limits.window = 100;
  for (let part = 0; part < 3; part++) s.do(owner, "create", { collection: "people", records: Array.from({ length: 250 }, (_, i) => ({ name: `n${i}`, leftOn: i % 5 ? "2020-01-01" : null, rank: i })) });
  const staff = s.member("mika", "staff");
  assert.ok(!available(s.workspace, staff).some((o) => o.name === "erasures") && available(s.workspace, banto).some((o) => o.name === "erasures"));
  days(s, 5);
  assert.equal(s.db.all("SELECT count(*) n FROM c_people")[0]!.n, 150);
  assert.ok(Math.max(...s.db.all("SELECT count(*) n FROM journal WHERE op = 'erase' GROUP BY tx").map((r) => Number(r.n))) <= 200);
});

/**
 * People, bills with lines that close with them, teams, notes, requests and undos in any order, while rules and names of fields change. Each value has a
 * word of its own. In the end nothing has the words of what went, and what was not due has all of them.
 */
const RANDOM = Number(process.env.ERASE ?? 40);
test(`whatever happened before, what is due leaves no word and the rest is untouched (${RANDOM})`, async () => {
  for (let seed = 1; seed <= RANDOM; seed++) {
    const { upTo, one: pick, chance } = dice(seed);
    const int = (from: number, to: number) => from + upTo(to - from + 1);
    const fields = chance(0.6);
    const blueprint = office({ ...LEFT, wait: `${int(1, 4)}d`, ...(fields ? { fields: ["name", "phone", "memo"], instead: { name: "(erased)" } } : {}), ...(chance(0.5) ? { deleted: "2d" } : {}) }, {
      collections: { lines: { fields: { bill: { type: "ref", to: "bills" }, text: { type: "formula", expr: "bill.who.name & ' ' & bill.no" }, about: { type: "ref", to: "people" }, tel: { type: "formula", expr: "about.phone" } } } },
      actions: { careful: { on: "people", ask: true, input: { words: { type: "text" } }, steps: [{ set: { memo: "=input.words" } }] }, tells: { on: "people", steps: [{ set: { rank: 9 } }, { tell: "owner", title: "=name", text: "=memo" }] } },
      hooks: { news: { on: ["people.create", "people.update"], url: "https://example.com/x", body: { text: "='About ' & name" } } },
    });
    (blueprint.collections as any).bills.lock.with = ["lines.bill"];
    const s = open(blueprint);
    inUse(s.workspace);
    let n = 0;
    let phone = "phone";
    const word = () => `W${seed}x${++n}y`;
    const words = new Map<string, Set<string>>();
    const people: string[] = [];
    const bills: string[] = [];
    const say = (id: string) => { const w = word(); (words.get(id) ?? words.set(id, new Set()).get(id)!).add(w); return w; };
    const tried = (run: () => unknown) => { try { return run() as any; } catch (e) { if (!(e instanceof ObantoError)) throw e; return null; } };
    for (let step = 0; step < 45; step++) {
      const id = people.length ? pick(people) : "";
      const what = int(0, 15);
      if (what < 3 || !id) {
        const data = { name: word(), [phone]: word(), memo: word(), leftOn: null, rank: int(0, 9) };
        const made = s.do(owner, "create", { collection: "people", data, ...(chance(0.3) ? { requestId: word() } : {}) }).record.id;
        words.set(made, new Set([data.name, String(data[phone]), data.memo]));
        people.push(made);
      } else if (what < 6) tried(() => s.do(owner, "update", { collection: "people", id, data: { [pick(["name", phone, "memo"])]: say(id) }, reason: `for ${say(id)}` }));
      else if (what === 6) { const bill = tried(() => s.do(owner, "create", { collection: "bills", data: { no: n, who: id, total: int(1, 99) } })); if (bill) bills.push(bill.record.id); }
      else if (what === 7 && bills.length) tried(() => s.do(owner, "create", { collection: "lines", data: { bill: pick(bills), about: id } }));
      else if (what === 8 && bills.length) tried(() => s.do(owner, "update", { collection: "bills", id: pick(bills), data: { sent: chance(0.6) } }));
      else if (what === 9) tried(() => s.do(banto, "careful", { id, words: say(id) }));
      else if (what === 10) { tried(() => s.do(owner, "tells", { id })); tried(() => s.do(owner, "note", { collection: "people", id, text: say(id) })); }
      else if (what === 11) tried(() => s.do(owner, "undo", { change: pick(s.db.all("SELECT DISTINCT tx FROM journal WHERE collection IS NOT NULL ORDER BY seq DESC LIMIT 5")).tx }));
      else if (what === 12) tried(() => s.do(owner, "delete", { collection: "people", id }));
      else if (what === 13) tried(() => s.do(owner, "prepare", { steps: [{ op: "update", collection: "people", id, data: { memo: say(id) } }] }));
      else if (what === 14 && chance(0.4)) {
        const to = phone === "phone" ? "tel" : "phone";
        s.do(owner, "apply", { rename: { [`people.${phone}`]: to }, patch: { collections: { bills: { fields: { call: { type: "formula", expr: `'Call ' & who.${to}` } } }, lines: { fields: { tel: { type: "formula", expr: `about.${to}` } } } } } });
        phone = to;
      } else if (what === 15) days(s, 1);
    }
    const alive = () => new Map(s.db.all("SELECT id, data FROM c_people WHERE deleted_at IS NULL").map((r) => [String(r.id), JSON.parse(String(r.data)) as Data]));
    const before = alive();
    const due = [...before.keys()].filter(() => chance(0.5));
    for (const id of due) s.do(owner, "update", { collection: "people", id, data: { leftOn: "2020-01-01" } });
    days(s, 8);
    const used = new Set(s.db.all("SELECT data FROM c_bills WHERE deleted_at IS NULL UNION ALL SELECT data FROM c_lines WHERE deleted_at IS NULL").flatMap((r) => { const d = JSON.parse(String(r.data)) as Data; return [d.who, d.about]; }));
    const all = s.db.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'p:%'").map(({ name }) => `${String(name)}: ${JSON.stringify(s.db.all(`SELECT * FROM "${String(name)}"`))}`);
    const after = alive();
    for (const id of due) {
      const gone = fields || !used.has(id);
      if (gone) for (const w of words.get(id)!) for (const text of all) assert.ok(!text.includes(w), `seed ${seed}: ${w} of ${id} is still in ${text.slice(Math.max(0, text.indexOf(w) - 200), text.indexOf(w) + 60)} of ${text.split(":")[0]}`);
      assert.equal(after.has(id), fields || used.has(id), `seed ${seed}: ${id}`);
      if (fields) assert.deepEqual([after.get(id)!.rank, after.get(id)!.name], [before.get(id)!.rank, "(erased)"]);
    }
    for (const [id, data] of before) if (!due.includes(id)) assert.deepEqual(after.get(id), data, `seed ${seed}: nobody may touch ${id}`);
  }
});
