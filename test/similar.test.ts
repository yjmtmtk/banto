import assert from "node:assert/strict";
import { test } from "node:test";
import { fold, keyOf, lower, needleOf } from "../src/fold.ts";
import { openDb } from "../src/node.ts";
import { call, callAndWait } from "../src/ops.ts";
import { MARK } from "../src/search.ts";
import type { Blobs } from "../src/store.ts";
import type { Actor, Data } from "../src/types.ts";
import { Workspace } from "../src/workspace.ts";
import { dice } from "./dice.ts";
import { as, assertSpelled, banto, inUse, open, owner, refuses } from "./helpers.ts";

/** Ways to write the same. Each line is one thing. */
const SAME = [
  ["ヤマダ", "ﾔﾏﾀﾞ", "やまだ", "ヤマダ"],
  ["山田商店", "山田 商店", "山田　商店", "山田・商店"],
  ["渡辺", "渡邊", "渡邉"],
  ["斉藤", "齋藤", "斎藤", "齊藤"],
  ["高崎", "髙﨑", "高\u{fa11}"],
  ["キャノン", "キヤノン", "ｷｬﾉﾝ"],
  ["関ケ原", "関ヶ原"],
  ["iPhoneケース", "ｉＰｈｏｎｅ ケース", "IPHONE ケース"],
  ["Café Müller", "cafe muller", "CAFÉ MÜLLER", "Cafe\u0301 Mu\u0308ller"],
  ["O'Brien", "O’Brien", "o'brien"],
  ["葛城", "葛\u{e0100}城"],
  ["𠮷野家", "吉野家"],
];

test("a search finds what is written another way", () => {
  for (const indexed of [false, true]) {
    const s = open({ name: "x", collections: { people: { search: indexed, sort: "name", fields: { name: { type: "text" }, phone: { type: "text" }, kind: { type: "select", options: ["ホテル", "旅館"], multiple: true } } } } });
    const names = (search: string) => s.do(owner, "find", { collection: "people", search, limit: 100 }).records.map((r: Data) => r.name).sort();
    for (const ways of SAME) s.do(owner, "create", { collection: "people", records: ways.map((name) => ({ name })) });
    for (const ways of SAME) for (const way of ways) assert.deepEqual(names(way), [...ways].sort(), `${way} ${indexed}`);
    assert.deepEqual(names(" 山田商店　"), [...SAME[1]!].sort(), "spaces around it are a slip");
    s.do(owner, "create", { collection: "people", records: [{ name: "a", phone: "03-1234-5678" }, { name: "b", phone: "0312345678" }, { name: "c", phone: "（03）1234 5678" }, { name: "d", phone: "〒100-0001" }, { name: "e", kind: ["ホテル"] }] });
    for (const search of ["0312345678", "03-1234-5678", "03 1234 5678", "０３ー１２３４ー５６７８", "+0312345678"]) assert.deepEqual(names(search), ["a", "b", "c"], search);
    assert.deepEqual([names("1000001"), names("100-0001"), names("1234-5678"), names("ﾎﾃﾙ")], [["d"], ["d"], ["a", "b", "c"], ["e"]]);
    // Few digits are found as they are written, or 1-2 would find every 12.
    assert.deepEqual([names("1234"), names("1-2"), names("31"), names("4-5678")], [["a", "b", "c"], [], ["b"], ["a"]]);
    // Words in other scripts are not run together.
    s.do(owner, "create", { collection: "people", data: { name: "but enter" } });
    assert.deepEqual([names("tent"), names("t e"), names("%"), names("ない")], [[], ["but enter"], [], []]);
  }
});

test("whatever was found by the letters as they stand is still found", () => {
  const { upTo, one } = dice(7);
  const letters = [..."aBcé ß12-3・ー々ヤヴャやゃ渡邊辺。　", "𠮷", " ", "(", "'", "’"];
  for (let i = 0; i < 3000; i++) {
    const text = Array.from({ length: 12 }, () => one(letters)).join("");
    const chars = [...text];
    const from = upTo(chars.length);
    const part = chars.slice(from, from + 1 + upTo(6)).join("");
    if (!fold(part).trim()) continue;
    assert.ok(fold(text).includes(needleOf(part)), JSON.stringify([text, part, fold(text), needleOf(part)]));
    assert.equal(fold(fold(text)), fold(text), text);
    if (/^[\x00-\x7f]*$/.test(text)) assert.equal(fold(text), lower(text));
  }
});

test("a key is the same for what looks the same, and another one for the rest", () => {
  const same = [
    ["株式会社山田商店", "山田商店", "㈱山田 商店", "山田商店(株)", "山田商店 御中", "（株）山田商店"],
    ["Yamada Shoten Co., Ltd.", "YAMADA SHOTEN", "Shoten Yamada", "Yamada Shoten, Inc."],
    ["03-1234-5678", "0312345678", "（03）1234 5678"], ["Taro@Example.com", "taro@example.com "], ["Smith, John", "john smith"],
  ];
  const keys = same.map((ways) => new Set(ways.map(keyOf)));
  assert.deepEqual(keys.map((k) => k.size), keys.map(() => 1), JSON.stringify(keys.map((k) => [...k])));
  assert.equal(new Set(keys.flatMap((k) => [...k])).size, same.length);
  assert.notEqual(keyOf("a.b@example.com"), keyOf("ab@example.com"));
  assert.notEqual(keyOf("12 34"), keyOf("34 12"));
  assert.deepEqual([keyOf("-"), keyOf(" "), keyOf("株式会社")], [null, null, "株式会社"]);
});

const people = { similar: ["name", "phone"], fields: { name: { type: "text" }, phone: { type: "text" }, area: { type: "text" }, note: { type: "text" } } };

test("whoever writes what looks like something there hears of it, and it is saved", () => {
  const s = open({ name: "x", collections: { people } });
  const add = (data: Data, more: Data = {}) => s.do(banto, "create", { collection: "people", data, ...more });
  const first = add({ name: "株式会社ヤマダ", phone: "03-1234-5678" });
  assert.equal(first.similar, undefined);
  const id = first.record.id;
  const second = add({ name: "ﾔﾏﾀﾞ", phone: "0312345678" });
  assert.deepEqual(second.similar, [{ collection: "people", record: second.record.id, like: id, title: "株式会社ヤマダ", same: ["name", "phone"] }]);
  assert.match(second.aboutSimilar, /Nothing was held up/);
  assert.equal(add({ name: "ヤマモト" }).similar, undefined);
  // What was the same before is not said again. What becomes the same is.
  const other = add({ name: "鈴木" }).record.id;
  const change = (data: Data) => s.do(banto, "update", { collection: "people", id: other, data });
  assert.equal(change({ note: "x" }).similar, undefined);
  const moved = change({ phone: "03 1234 5678" });
  assert.deepEqual(moved.similar.map((p: Data) => [p.like, p.same]).sort(), [[id, ["phone"]], [second.record.id, ["phone"]]].sort());
  assert.equal(change({ note: "y" }).similar, undefined);
  assert.equal(s.do(banto, "undo", { change: moved.change }).similar, undefined);
  // A deleted one is not there. A preview says it too, and of two that are new one is named.
  for (const gone of [id, second.record.id]) s.do(banto, "delete", { collection: "people", id: gone });
  assert.equal(add({ name: "やまだ" }, { preview: true }).similar, undefined);
  const two = s.do(banto, "create", { collection: "people", records: [{ name: "Sato Ken" }, { name: "KEN SATO" }] });
  assert.deepEqual(two.similar.map((p: Data) => [p.record, p.like]), [[two.ids[1], two.ids[0]]]);
  assert.equal(add({ name: "Ken Sato" }, { preview: true }).similar.length, 2);
  // Many of the same say nothing more than a few.
  s.do(banto, "create", { collection: "people", records: Array.from({ length: 100 }, () => ({ name: "不明" })) });
  assert.ok(add({ name: "不明" }).similar.length <= 20);
});

test("nobody hears of a record or a field they may not read", () => {
  const s = open({ name: "x", collections: { people }, roles: {
    north: { can: { people: { create: true, read: { where: "area == 'north'" }, update: true } } },
    blind: { can: { people: { create: { fields: ["name", "phone"] }, read: { fields: ["name"] } } } },
    drop: { can: { people: { create: true } } },
    public: { can: { people: { create: { fields: ["name", "phone"] }, read: true } } },
  } });
  s.do(owner, "create", { collection: "people", records: [{ name: "山田", phone: "0312345678", area: "south" }, { name: "佐藤", phone: "0312340000", area: "north" }] });
  const told = (who: Actor, data: Data) => s.do(who, "create", { collection: "people", data }).similar?.map((p: Data) => [p.title, p.same]);
  assert.equal(told(s.member("n", "north"), { name: "山田", area: "x" }), undefined);
  assert.deepEqual(told(as("north", "n"), { name: "佐 藤", area: "x" }), [["佐藤", ["name"]]]);
  assert.equal(told(s.member("b", "blind"), { phone: "03-1234-0000" }), undefined, "not by a field that is hidden");
  assert.equal(told(s.member("d", "drop"), { name: "山田" }), undefined);
  assert.equal(told({ id: "public", name: "", role: "public", kind: "public" }, { name: "山田" }), undefined);
  assert.deepEqual(s.do(as("blind", "b"), "describe").collections.people.similar, ["name"]);
  // With two roles, only where the field shows.
  s.do(owner, "apply", { patch: { roles: { part: { can: { people: { read: { where: "area == 'south'", fields: ["phone"] }, create: { fields: ["name", "phone"] } } } } } } });
  s.do(owner, "save_member", { id: "two", name: "two", roles: ["blind", "part"] });
  const two: Actor = { ...as("blind", "two"), roles: ["blind", "part"] };
  assert.deepEqual([told(two, { phone: "0312345678" }), told(two, { phone: "0312340000" })], [[["山田", ["phone"]]], undefined]);
});

test("a search finds nothing by a field that is hidden, however it is written", () => {
  for (const search of [true, false]) {
    const s = open({ name: "x", collections: { people: { ...people, search } }, roles: { staff: { can: { people: { read: { fields: ["name"] } } } } } });
    s.do(owner, "create", { collection: "people", data: { name: "ヤマダ", note: "ヒミツ", phone: "03-1234-5678" } });
    const count = (word: string) => s.do(as("staff"), "find", { collection: "people", search: word }).records.length;
    assert.deepEqual([count("やまだ"), count("ひみつ"), count("ﾋﾐﾂ"), count("0312345678")], [1, 0, 0, 0]);
  }
});

test("the name of a similar record counts as read", () => {
  const s = open({ name: "x", collections: { people: { ...people, reads: { limit: 1 } } } });
  s.do(owner, "create", { collection: "people", records: [{ name: "山田" }, { name: "佐藤" }] });
  assert.equal(s.do(banto, "create", { collection: "people", data: { name: "山 田" } }).similar.length, 1);
  assert.equal(s.db.all("SELECT 1 FROM reads WHERE member = 'banto'").length >= 1, true);
});

test("a person is asked with it, and what is wrong in the blueprint is said", () => {
  const s = open({ name: "x", collections: { people: { ...people, ask: { create: true } } } });
  inUse(s.workspace);
  s.do(owner, "create", { collection: "people", data: { name: "山田" } });
  const asked = s.do(banto, "create", { collection: "people", data: { name: "山 田" } });
  assert.deepEqual([asked.state, asked.similar.length], ["waiting", 1]);
  for (const similar of [["nope"], ["name", "name"], "name", ["area", "n"]]) refuses("invalid", () => s.do(owner, "apply", { patch: { collections: { people: { similar, fields: { n: { type: "number" } } } } } }));
  // It follows a field to its new name.
  s.do(owner, "apply", { rename: { "people.name": "title" } });
  assert.deepEqual(s.workspace.blueprint.collections.people!.similar, ["title", "phone"]);
  const found = () => s.do(owner, "find", { collection: "people", search: "やまだ" }).records.length;
  s.do(owner, "create", { collection: "people", data: { title: "ヤマダ" } });
  do s.workspace.tick(); while (s.workspace.busy);
  assert.equal(found(), 1);
  assert.equal(s.do(owner, "create", { collection: "people", data: { title: "山田" } }).similar.length, 1);
});

test("an import says how many of its rows look like what was there", async () => {
  const s = open({ name: "x", collections: { people } });
  const id = s.do(owner, "create", { collection: "people", data: { name: "山田 太郎" } }).record.id;
  const text = `name\n${["山田太郎", ...Array.from({ length: 450 }, (_, i) => `客${i}`), "佐藤", "佐 藤"].join("\n")}\n`;
  s.workspace.shelf.places = [{ name: "own", get: async () => new TextEncoder().encode(text) } as unknown as Blobs];
  s.workspace.shelf.add(banto, { id: "f", name: "a.csv", type: "text/csv", size: Buffer.byteLength(text) }, "own");
  const go = (more: Data) => callAndWait(s.workspace, banto, "import_csv", { file: "f", collection: "people", ...more }) as Promise<any>;
  const tried = await go({ preview: true });
  assert.deepEqual(tried.similar, [{ line: 2, like: id, same: ["name"] }]);
  const done = await go({});
  assert.equal(done.created, 453);
  assert.deepEqual(done.similar.map((p: Data) => p.line), [2, 454]);
  assert.match(done.aboutSimilar, /^2 rows look like/);
});

test("records from before are read in little by little, and an earlier version in between spoils nothing", () => {
  const db = openDb(":memory:");
  const start = () => new Workspace(db, () => new Date("2026-12-23T00:00:00Z"));
  let w = start();
  w.people.open();
  const go = (op: string, input: Data) => call(w, owner, op, input) as any;
  const settled = () => { do w.tick(); while (w.busy); assertSpelled(db, w.blueprint); };
  go("apply", { blueprint: { name: "x", collections: { people, news: { fields: { title: { type: "text" }, body: { type: "markdown" } } } } } });
  const id = go("create", { collection: "people", data: { name: "ヤマダ", phone: "1" } }).record.id;
  const page = go("create", { collection: "news", data: { title: "ニュース", body: "温泉 まつり" } }).record.id;
  const count = (collection: string, search: string) => go("find", { collection, search }).records.length;
  // What an earlier version does: it opens the workspace, takes away the indexes it does not know, and writes only data.
  for (const { name } of db.all("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?", MARK)) db.all(`DROP INDEX "${String(name)}"`);
  db.all("UPDATE c_people SET data = json_set(data, '$.name', 'スズキ') WHERE id = ?", id);
  db.all("UPDATE c_news SET data = json_set(data, '$.body', '花火 大会') WHERE id = ?", page);
  db.all("CREATE VIRTUAL TABLE \"s:news:\" USING fts5(t)");
  db.all("CREATE TABLE \"w:news:\" (n INTEGER PRIMARY KEY, id TEXT)");
  db.all("INSERT INTO meta VALUES('search:news','{}')");
  w = start();
  assert.equal(db.all("SELECT 1 FROM sqlite_master WHERE name LIKE 's:%' OR name LIKE 'w:%'").length, 0);
  // Until it is read in, a record is found as it is written, and never as it was.
  assert.deepEqual([count("people", "やまだ"), count("people", "スズキ"), count("news", "温泉"), count("news", "花火 大会")], [0, 1, 0, 1]);
  assert.ok(w.nextWake()! <= Date.parse("2026-12-23T00:00:00Z"));
  settled();
  assert.deepEqual([count("people", "ｽｽﾞｷ"), count("people", "やまだ"), count("news", "花火大会"), count("news", "温泉")], [1, 0, 1, 0]);
  assert.equal(go("create", { collection: "people", data: { name: "すずき" } }).similar.length, 1);
  // Opened again by this version, there is nothing to do.
  w = start();
  assert.equal(w.nextWake() === null || w.nextWake()! > Date.parse("2026-12-23T00:00:00Z"), true);
  db.close();
});
