import assert from "node:assert/strict";
import { test } from "node:test";
import { handle } from "../src/http.ts";
import { lines } from "../src/lines.ts";
import { work } from "../src/work.ts";
import type { Blobs } from "../src/store.ts";
import type { Data } from "../src/types.ts";
import { as, banto, inUse, open, owner, preset, refuses } from "./helpers.ts";

const news = () => {
  const s = open(preset("news"));
  const make = (data: Data) => s.do(banto, "create", { collection: "news", data }).record.id as string;
  const live = (data: Data) => {
    const id = make(data);
    s.do(owner, "publish", { id });
    return id;
  };
  const web = (path: string, init?: RequestInit & { blobs?: Blobs }) => handle(new Request(`https://workspace.test${path}`, init), { workspace: s.workspace, blobs: init?.blobs ?? null });
  const page = async (path: string) => (await web(path)).text();
  return { ...s, make, live, web, page };
};

test("history, comparing and going back to a chosen version", () => {
  const s = news();
  const long = Array.from({ length: 30 }, (_, i) => `${i} 行目の文章です。これはとても長い記事です。`);
  const id = s.live({ title: "夏祭り", body: long.join("\n") });
  s.do(banto, "update", { collection: "news", id, data: { title: "夏まつり", body: long.with(10, "書き直した行").join("\n") }, reason: "表記" });
  s.do(banto, "update", { collection: "news", id, data: { category: "催し" } });

  const { versions, current } = s.do(owner, "history", { collection: "news", id });
  assert.equal(current, 4);
  assert.deepEqual(versions.map((v: Data) => v.version), [4, 3, 2, 1]);
  assert.equal(versions[1].reason, "表記");
  assert.deepEqual(versions[1].changed.title, { before: "夏祭り", after: "夏まつり" });
  assert.ok(versions[1].changed.body.after.length < 130);
  assert.equal(s.do(owner, "history", { collection: "news", id, limit: 2 }).next, 3);
  assert.deepEqual(s.do(owner, "history", { collection: "news", id, limit: 2, before: 3 }).versions.map((v: Data) => v.version), [2, 1]);
  assert.equal(s.do(owner, "history", { collection: "news", id, version: 1 }).record.title, "夏祭り");
  const { changed } = s.do(owner, "history", { collection: "news", id, version: 2, compare: 0 });
  assert.deepEqual(Object.keys(changed).sort(), ["body", "category", "title"]);
  assert.match(changed.body.lines, /^ {2}…\n {2}9 .*\n- 10 .*\n\+ 書き直した行\n {2}11 .*\n {2}…$/);

  // The text goes back. The state stays published, though version 1 was a draft.
  const back = s.do(banto, "restore", { collection: "news", id, version: 1 });
  assert.equal(back.record.title, "夏祭り");
  assert.equal(back.record.state, "published");
  assert.ok(back.kept.includes("state"));
  assert.equal(back.record.version, 5);
  s.do(owner, "undo", { change: back.change });
  assert.equal(s.do(owner, "get", { collection: "news", id }).record.title, "夏まつり");
  refuses("not_found", () => s.do(owner, "restore", { collection: "news", id, version: 99 }));
});

test("only whoever may change a record reads its history, and only the fields they may read", () => {
  const s = open({
    name: "x", collections: { docs: { fields: { title: { type: "text" }, secret: { type: "text" }, owner: { type: "text" } } } },
    roles: {
      editor: { can: { docs: { read: { fields: ["title", "owner"] }, update: { where: "owner == actor.id" } } } },
      reader: { can: { docs: { read: true } } },
    },
  });
  const [mine, other] = ["ann", "bob"].map((o) => s.do(owner, "create", { collection: "docs", data: { title: "a", secret: "s", owner: o } }).record.id);
  s.do(owner, "update", { collection: "docs", id: mine, data: { title: "b", secret: "t" } });
  const ann = s.member("ann", "editor");
  const { versions } = s.do(ann, "history", { collection: "docs", id: mine });
  assert.deepEqual(versions[0].changed, { title: { before: "a", after: "b" } });
  assert.equal(JSON.stringify(s.do(ann, "history", { collection: "docs", id: mine, version: 1 })).includes("secret"), false);
  refuses("forbidden", () => s.do(ann, "history", { collection: "docs", id: other }));
  refuses("forbidden", () => s.do(as("reader"), "history", { collection: "docs", id: mine }));
  // Going back leaves alone what they cannot read or write.
  const back = s.do(ann, "restore", { collection: "docs", id: mine, version: 1 });
  assert.deepEqual(back.kept, ["secret"]);
  assert.equal(s.do(owner, "get", { collection: "docs", id: mine }).record.secret, "t");
});

test("a text differs line by line", () => {
  assert.deepEqual(lines("a\nb\nc", "a\nx\nc").map((l) => l.kind + l.text), [" a", "-b", "+x", " c"]);
  assert.deepEqual(lines("a", "a\nb").map((l) => l.kind + l.text), [" a", "+b"]);
  assert.equal(lines("x\n".repeat(5000), "y\n".repeat(5000)).length, 10_001);
});

test("prepared changes wait, are seen through the link, and are released together", async () => {
  const s = news();
  const id = s.live({ title: "夏祭り", body: "7月20日です" });
  const made = s.do(banto, "prepare", { name: "延期", steps: [
    { op: "update", collection: "news", id, data: { title: "夏祭り（延期）", body: "8月3日に延期します" } },
    { op: "create", collection: "news", data: { title: "お詫び", body: "ごめんなさい" } },
  ] });
  const extra = made.steps[1].id;
  // Nothing changed for anybody else.
  assert.equal(s.do(owner, "get", { collection: "news", id }).record.title, "夏祭り");
  assert.equal(s.do(owner, "changes", { state: "done" }).changes.some((e: Data) => e.op === "prepare"), false);
  const early = s.do(banto, "preview_link", { change: made.change });
  assert.deepEqual(early.hidden, [{ collection: "news", id: extra }], "a draft would stay invisible");
  s.do(banto, "prepare", { change: made.change, steps: [{ op: "publish", id: extra }, { op: "update", collection: "news", id, data: { title: "夏祭りは延期" } }] });
  const set = s.do(owner, "changes", { change: made.change });
  assert.equal(set.steps.length, 3, "the same record is changed once");
  assert.deepEqual(set.steps[0].before, { title: "夏祭り", body: "7月20日です" });

  const { path, hidden } = s.do(banto, "preview_link", { change: made.change }) as { path: string; hidden?: Data[] };
  assert.equal(hidden, undefined);
  /** What the site shows, from the workspace or from the preview. */
  const titles = async (base = "") => ((await (await s.web(`${base}/api/find`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ collection: "news" }) })).json()) as any).records.map((r: Data) => r.title).sort();
  const base = path;
  assert.deepEqual(await titles(base), ["お詫び", "夏祭りは延期"], "a site that asks there shows its pages as they will be");
  assert.deepEqual(await titles(), ["夏祭り"]);
  const shown = await s.web(path);
  assert.match(await shown.text(), /<del>夏祭り<\/del> <ins>夏祭りは延期<\/ins>/);
  assert.match(shown.headers.get("Cache-Control")!, /no-store/);
  assert.equal((await s.web(`${path}/news/${extra}`)).status, 404);
  // A form can be tried, and nothing is kept.
  const sent = await s.web(`${base}/api/create`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ collection: "inquiries", data: { name: "客", email: "a@example.com", message: "テスト" } }) });
  assert.equal(sent.status, 200);
  assert.equal(s.do(owner, "find", { collection: "inquiries" }).records.length, 0);
  // It is a visitor's view, whatever is asked.
  assert.notEqual((await s.web(`${base}/api/members`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 200);
  assert.equal((await s.web(`${base.slice(0, -1)}${base.endsWith("x") ? "y" : "x"}/`)).status, 404);

  const done = s.do(owner, "release", { change: made.change });
  assert.equal(done.records, 2);
  assert.ok((await titles()).includes("お詫び"));
  assert.equal((await s.web(path)).status, 404, "the link ends with the release");
  // Undoing it brings the prepared changes back too.
  const { preparedAgain } = s.do(owner, "undo", { change: done.change });
  assert.notEqual(preparedAgain, made.change, "the first one stays what was done");
  assert.deepEqual(await titles(), ["夏祭り"]);
  s.do(owner, "release", { change: preparedAgain });
  assert.ok((await titles()).includes("お詫び"));
});

test("a change made meanwhile is not overwritten without knowing", () => {
  const s = news();
  const id = s.live({ title: "a", body: "b" });
  const { change: prepared } = s.do(banto, "prepare", { steps: [{ op: "update", collection: "news", id, data: { title: "c" } }] });
  s.do(owner, "update", { collection: "news", id, data: { category: "催し" } });
  assert.equal(s.do(owner, "changes", { change: prepared }).conflicts, undefined, "another field does not matter");
  s.do(owner, "update", { collection: "news", id, data: { title: "z" } });
  assert.match(s.do(owner, "changes", { change: prepared }).conflicts[0], /title/);
  refuses("conflict", () => s.do(owner, "release", { change: prepared }), /title .*changed/);
  s.do(banto, "prepare", { change: prepared, steps: [{ op: "update", collection: "news", id, data: { title: "c" } }] });
  s.do(owner, "release", { change: prepared });
  assert.deepEqual([s.do(owner, "get", { collection: "news", id }).record].map((r: Data) => [r.title, r.category]), [["c", "催し"]]);
  refuses("invalid", () => s.do(banto, "prepare", { steps: [{ op: "update", collection: "news", id, data: { nothing: 1 } }] }));
  refuses("invalid", () => s.do(banto, "prepare", { steps: [{ op: "undo", tx: "x" }] }));
});

test("a price list switches at midnight, with the approval given beforehand", async () => {
  const s = open({
    name: "p", timezone: "Asia/Tokyo",
    collections: { prices: { ask: { update: "before.yen != yen" }, fields: { name: { type: "text" }, yen: { type: "number", label: "価格（円）" } } } },
    roles: { staff: { can: { prices: true } } },
  });
  const ids = ["並", "上"].map((name, i) => s.do(owner, "create", { collection: "prices", data: { name, yen: 1000 * (i + 1) } }).record.id);
  const staff = s.member("jiro", "staff");
  const { change: prepared, needsApproval } = s.do(staff, "prepare", { name: "春の価格", steps: ids.map((id, i) => ({ op: "update", collection: "prices", id, data: { yen: 1100 * (i + 1) } })) });
  assert.ok(needsApproval.length);
  const asked = s.do(staff, "release", { change: prepared, at: "2027-04-01T00:00", reason: "値上げ" });
  assert.ok(asked.change);
  const slip = s.workspace.requests.slip(asked.change, owner);
  assert.equal(slip.changes!.filter((c: Data) => c.collection === "prices").length, 2, "the person sees the prices");
  // The question ends when the time comes.
  assert.equal(s.workspace.nextWake(), Date.parse("2027-03-31T15:00:00Z"));
  s.do(owner, "decide", { change: asked.change, approve: true });
  assert.equal(s.do(staff, "changes", { change: prepared }).releaseAt, "2027-03-31T15:00:00.000Z");
  assert.equal(s.workspace.nextWake(), Date.parse("2027-03-31T15:00:00Z"));
  const yen = () => s.do(staff, "find", { collection: "prices", sort: "yen" }).records.map((r: Data) => r.yen);
  assert.deepEqual(yen(), [1000, 2000]);
  s.clock.now = new Date("2027-03-31T14:59:00Z");
  s.workspace.tick();
  assert.deepEqual(yen(), [1000, 2000]);
  s.clock.now = new Date("2027-03-31T15:00:01Z");
  await work({ workspace: s.workspace, blobs: null }, {});
  assert.deepEqual(yen(), [1100, 2200]);
  const [entry] = s.do(owner, "changes", { state: "done", limit: 1 }).changes;
  assert.equal(entry.by, "jiro");
  assert.equal(entry.approvedBy, "owner");
  assert.equal(entry.reason, "値上げ");
  assert.equal(s.workspace.nextWake(), null);

  // What was approved is what happens. A change after the plan needs a new one, and a clash leaves a note.
  const again = s.do(staff, "prepare", { steps: [{ op: "update", collection: "prices", id: ids[0], data: { yen: 1 } }] }).change;
  const ask = s.do(staff, "release", { change: again, at: "2027-05-01" }).change;
  s.do(staff, "prepare", { change: again, steps: [{ op: "update", collection: "prices", id: ids[0], data: { yen: 2 } }] });
  refuses("conflict", () => s.do(owner, "decide", { change: ask, approve: true }));
  s.do(owner, "release", { change: again, at: "2027-05-01" });
  s.do(owner, "update", { collection: "prices", id: ids[0], data: { yen: 5 } });
  s.clock.now = new Date("2027-05-02T00:00:00Z");
  s.workspace.tick();
  assert.deepEqual(yen(), [5, 2200]);
  assert.match(s.do(staff, "catch_up").notes[0].text, /could not be released.*yen/);
});

test("who sees prepared changes, and that a prepared file stays", async () => {
  const s = open({
    name: "p",
    collections: { items: { fields: { name: { type: "text" }, photo: { type: "file" }, openAt: { type: "datetime" }, who: { type: "text" } } } },
    roles: {
      public: { can: { items: { read: { where: "openAt <= now()", fields: ["name", "photo"] } } } },
      staff: { can: { items: true }, upload: true },
      partner: { can: { items: { read: { where: "who == actor.id" }, create: true, update: true } } },
    },
  });
  const [a, b, c, d] = [s.member("a", "staff"), s.member("b", "staff"), s.member("c", "partner"), s.member("d", "partner")];
  s.workspace.shelf.add(a, { id: "file_pic", name: "p.png", type: "image/png", size: 3 });
  const { change: prepared } = s.do(a, "prepare", { steps: [{ op: "create", collection: "items", data: { name: "新", photo: "file_pic", openAt: "2027-01-10" } }] });
  s.advance(30 * 86_400_000);
  s.workspace.tick();
  assert.equal(s.db.all("SELECT gone FROM files")[0]!.gone, 0);
  assert.equal(s.do(b, "changes", { state: "prepared" }).changes.length, 1, "a colleague sees it");
  assert.equal(s.workspace.shelf.canOpen(b, "file_pic"), true);
  assert.equal(s.do(c, "changes", { state: "prepared" }).changes.length, 0);
  refuses("not_found", () => s.do(c, "release", { change: prepared }));
  const own = s.do(c, "prepare", { steps: [{ op: "create", collection: "items", data: { name: "x", who: "c" } }] }).change;
  refuses("not_found", () => s.do(d, "changes", { change: own }), /no change/);
  // Another time shows what is planned, so it is only for those who may read it all.
  refuses("forbidden", () => s.do(c, "preview_link", { at: "2030-01-01" }));
  s.clock.now = new Date("2026-12-24T00:00:00Z");
  const blobs = { name: "own", get: async () => new Uint8Array([1, 2, 3]) } as unknown as Blobs;
  // What a site gets that asks at the address of the preview.
  const at = async (path: string) => (await (await handle(new Request(`https://x.test${path}/api/find`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ collection: "items" }) }), { workspace: s.workspace, blobs })).json() as any).records;
  const now = s.do(b, "preview_link", { change: prepared });
  assert.deepEqual([await at(now.path), now.hidden.length], [[], 1], "it opens later");
  const later = s.do(b, "preview_link", { change: prepared, at: "2027-01-11" });
  const [item] = await at(later.path);
  assert.deepEqual([item.name, item.photo, later.hidden], ["新", "file_pic", undefined]);
  const picture = await handle(new Request(`https://x.test${later.path}/files/file_pic`), { workspace: s.workspace, blobs });
  assert.equal(picture.status, 200);
  assert.equal((await handle(new Request("https://x.test/files/file_pic"), { workspace: s.workspace, blobs })).status, 404);
  // Only a time has nothing to compare, but a site can ask there too.
  const alone = s.do(b, "preview_link", { at: "2027-01-11" });
  assert.deepEqual([(await handle(new Request(`https://x.test${alone.path}`), { workspace: s.workspace, blobs })).status, await at(alone.path)], [404, []]);
  s.do(b, "release", { change: prepared });
  s.do(a, "withdraw", { change: s.do(a, "prepare", { steps: [{ op: "create", collection: "items", data: { name: "y" } }] }).change });
  // Erasing a record erases it here too.
  const id = s.do(a, "find", { collection: "items" }).records[0].id;
  s.do(a, "prepare", { steps: [{ op: "update", collection: "items", id, data: { name: "個人名" } }] });
  s.do(owner, "delete", { collection: "items", id });
  s.do(owner, "purge", { collection: "items", id });
  assert.equal(JSON.stringify(s.db.all("SELECT * FROM changes")).includes("個人名"), false);
});

test("reading the journal shows no more of a record's history than of the record", () => {
  const s = open({ name: "a", collections: { jobs: { fields: { title: { type: "text" }, cost: { type: "number" }, mine: { type: "member" } } } },
    roles: { clerk: { can: { jobs: { read: { fields: ["title", "mine"], where: "mine == actor.id" }, update: { fields: ["title"] } } }, journal: true }, auditor: { can: { jobs: { read: true, update: { fields: ["title"] } } }, journal: true } } });
  const ann = s.member("ann", "clerk");
  const make = (mine?: string) => {
    const { id } = s.do(owner, "create", { collection: "jobs", data: { title: "x", cost: 111, ...(mine ? { mine } : {}) } }).record;
    s.do(owner, "update", { collection: "jobs", id, data: { title: "y", cost: 222 } });
    return id;
  };
  const [own, other] = [make("ann"), make()];
  for (const input of [{}, { version: 1 }, { version: 1, compare: 0 }]) {
    assert.equal(/cost|111|222/.test(JSON.stringify(s.do(ann, "history", { collection: "jobs", id: own, ...input }))), false);
    refuses("not_found", () => s.do(ann, "history", { collection: "jobs", id: other, ...input }));
  }
  assert.equal(s.do(s.member("bob", "auditor"), "history", { collection: "jobs", id: other, version: 1 }).record.cost, 111, "who reads all of it still sees all of it");
});

test("the journal tells nothing of hidden records, fields and settings, and a purge reaches the request", () => {
  const s = open({ name: "a", collections: { jobs: { fields: { title: { type: "text" }, cost: { type: "number" }, mine: { type: "member" } } } },
    actions: { add: { input: { title: { type: "text" } }, ask: true, steps: [{ create: "jobs", set: { title: "=input.title" } }] } },
    roles: { clerk: { can: { jobs: { read: { fields: ["title", "mine"], where: "mine == actor.id" }, update: { fields: ["title"] } } }, journal: true } } });
  const ann = s.member("ann", "clerk");
  const own = s.do(owner, "create", { collection: "jobs", data: { title: "x", mine: "ann" }, reason: "opened" }).record.id;
  s.do(owner, "create", { collection: "jobs", data: { title: "z" }, reason: "other secret" });
  s.do(owner, "update", { collection: "jobs", id: own, data: { cost: 900 }, reason: "fee secret" });
  s.do(owner, "update", { collection: "jobs", id: own, data: { cost: 950, title: "y" }, reason: "both secret" });
  s.do(owner, "apply", { patch: { name: "b" }, reason: "setting secret" });
  const seen = s.do(ann, "changes", { state: "done" });
  assert.deepEqual(seen.changes.map((e: Data) => [(e.records as Data[])[0]!.id, e.reason]), [[own, undefined], [own, "opened"]]);
  assert.equal(/secret|900|950/.test(JSON.stringify([seen, s.do(ann, "history", { collection: "jobs", id: own }), s.do(ann, "catch_up")])), false);
  assert.equal(s.do(ann, "changes", { state: "done", limit: 1 }).next !== null, true, "pages go on past what is hidden");

  // The owner looks as ann, and ann cannot look as the owner.
  assert.deepEqual(s.do(banto, "changes", { state: "done", as: "ann" }).changes, seen.changes);
  assert.deepEqual(Object.keys(s.do(banto, "find", { collection: "jobs", as: "ann", fields: ["title"] }).records[0]), ["id", "title"]);
  refuses("forbidden", () => s.do(ann, "find", { collection: "jobs", as: "owner" }));
  refuses("forbidden", () => s.do(banto, "find", { collection: "jobs", as: "public" }));
  refuses("invalid", () => s.do(ann, "find", { collection: "jobs", fields: ["cost"] }));

  const asked = s.do(banto, "add", { title: "Yamada" });
  s.do(owner, "decide", { change: asked.change, approve: true });
  const id = s.do(owner, "find", { collection: "jobs", where: "title == 'Yamada'" }).records[0].id;
  s.do(owner, "delete", { collection: "jobs", id });
  s.do(owner, "purge", { collection: "jobs", id });
  for (const { name } of s.db.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%:%'")) assert.equal(JSON.stringify(s.db.all(`SELECT * FROM "${name}"`)).includes("Yamada"), false, String(name));
});

test("several purged or invited with one approval, and no message keeps the words", () => {
  const s = open({ name: "a", collections: { people: { fields: { name: { type: "text" } } }, pets: { fields: { name: { type: "text" }, of: { type: "ref", to: "people" } } } },
    hooks: { say: { on: ["people.create", "pets.create"], url: "https://x.example/", body: { text: "='New: ' & name" } } }, roles: { nurse: { can: { pets: "read" } } } } as Data);
  const person = s.do(owner, "create", { collection: "people", data: { name: "Yamada" } }).record.id;
  s.advance(5);
  const pet = s.do(owner, "create", { collection: "pets", data: { name: "Pochi", of: person } }).record.id;
  s.advance(5);
  s.do(owner, "create", { collection: "pets", data: { name: "Tama" } });
  assert.match(JSON.stringify(s.db.all("SELECT * FROM outbox")), /Yamada.*Pochi.*Tama/);
  // One that has arrived keeps no words.
  s.workspace.post.settle(String(s.db.all("SELECT id FROM outbox WHERE body LIKE '%Yamada%'")[0]!.id), 1, null);
  assert.equal(JSON.stringify(s.db.all("SELECT * FROM outbox")).includes("Yamada"), false);
  s.advance(5);
  s.do(owner, "delete", { collection: "pets", id: pet });
  s.do(owner, "delete", { collection: "people", id: person });
  for (const bad of [{}, { records: [] }, { collection: "pets" }, { records: [{ id: pet }] }, { collection: "pets", id: pet, records: [{ collection: "pets", id: pet }] }]) refuses("invalid", () => s.do(owner, "purge", bad));
  const asked = s.do(banto, "purge", { records: [{ collection: "pets", id: pet }, { collection: "people", id: person }] });
  s.do(owner, "decide", { change: asked.change, approve: true });
  for (const { name } of s.db.all("SELECT name FROM sqlite_master WHERE type = 'table'")) assert.equal(/Yamada|Pochi/.test(JSON.stringify(s.db.all(`SELECT * FROM "${name}"`))), false, String(name));
  assert.match(JSON.stringify(s.db.all("SELECT * FROM outbox")), /Tama/);

  const people = [{ member: "ann", name: "Ann", role: "nurse" }, { member: "bob", name: "Bob", role: "nurse" }];
  refuses("invalid", () => s.do(banto, "invite", { people: [people[0], people[0]] }));
  const waiting = s.do(banto, "invite", { people }).change;
  const done = s.do(owner, "decide", { change: waiting, approve: true }).result;
  assert.deepEqual(done.people.map((p: Data) => [p.member, /^obnt_/.test(String(p.key))]), [["ann", true], ["bob", true]]);
  assert.equal(JSON.stringify([s.db.all("SELECT * FROM changes"), s.db.all("SELECT * FROM journal"), s.do(banto, "changes", { state: "waiting" })]).includes("obnt_"), false, "the links are only for who approved");
  // The role changed while it waited.
  const later = s.do(banto, "invite", { people: [{ member: "cat", name: "Cat", role: "nurse" }] }).change;
  s.do(owner, "apply", { patch: { roles: { nurse: { can: { people: "read" } } } } });
  refuses("conflict", () => s.do(owner, "decide", { change: later, approve: true }));
});

test("a formula that shows visitors what they may not read asks a person", () => {
  const fields = (extra: Data) => ({ patch: { collections: { c: { fields: extra } } } });
  const s = open({ name: "a", collections: { c: { fields: { name: { type: "text" }, phone: { type: "text", locked: true }, shown: { type: "formula", expr: "inner" }, inner: { type: "formula", expr: "name" }, seats: { type: "rollup", from: "d", via: "c", op: "count" } } },
    d: { fields: { c: { type: "ref", to: "c" }, n: { type: "number" } } } }, roles: { public: { can: { c: { read: { fields: ["name", "shown", "seats"] } } } } } } as Data);
  inUse(s.workspace);
  const asks = (extra: Data) => s.do(banto, "plan", fields(extra)).needsApproval;
  assert.equal(asks({ shown: { expr: "phone" } }), true);
  assert.equal(asks({ inner: { expr: "name & phone" } }), true, "also through another formula");
  assert.equal(asks({ shown: { expr: "upper(name)" } }), false);
  assert.equal(asks({ own: { type: "formula", expr: "phone" } }), false, "visitors do not see this one");
  assert.equal(asks({ seats: { type: "rollup", from: "d", via: "c", op: "sum", field: "n" } }), true, "of a single record, the sum is the value");
  assert.equal(asks({ seats: { type: "rollup", from: "d", via: "c", op: "max", field: "n" } }), true);

  // The preview of going back says what stays.
  const id = s.do(owner, "create", { collection: "c", data: { name: "x" } }).record.id;
  s.db.all("UPDATE c_c SET data = json_set(data, '$.phone', '1') WHERE id = ?", id);
  s.do(owner, "update", { collection: "c", id, data: { name: "y" } });
  assert.deepEqual(s.do(owner, "restore", { collection: "c", id, version: 1, preview: true }).kept, ["phone"]);
});

test("trying as someone else says what they would hear, saves nothing and counts as one's own", () => {
  const s = open({ name: "a", collections: {
    bosses: { fields: { name: { type: "text" } } },
    claims: { fields: { n: { type: "number", required: true }, by: { type: "member", default: "=actor.id", locked: true }, boss: { type: "ref", to: "bosses" }, cost: { type: "number", default: 7 } }, rules: [{ check: "n < 1000", message: "Too much" }] },
  }, actions: {
    pay: { on: "claims", label: "Pay", require: [{ check: "n > 10", message: "Too little to pay" }], steps: [{ set: { cost: 9 } }] },
    send: { input: { n: { type: "number" }, as: { type: "text" } }, steps: [{ create: "claims", set: { n: "=input.n" } }] },
    ring: { input: { n: { type: "number" } }, ask: "input.n > 100", steps: [{ create: "claims", set: { n: "=input.n" } }] },
  }, roles: {
    staff: { can: { claims: { read: { fields: ["n", "by"], where: "by == actor.id" }, create: true, update: { fields: ["n"], where: "by == actor.id" } } }, run: { pay: true, ring: true }, limit: "5/hour" },
    public: { run: { ring: true }, limit: "5/hour" },
  } } as Data);
  const ann = s.member("ann", "staff");
  s.member("ben", "staff");
  const visitor = { id: "public", name: "Visitor", role: "public", kind: "public" } as const;
  const mine = s.do(owner, "create", { collection: "claims", data: { n: 5 } }).record.id;
  const heard = (run: () => Data) => { try { const r = run(); return r.state === "waiting" ? "waiting" : "done"; } catch (e) { return `${(e as { code: string }).code} ${(e as Error).message}`; } };
  const tries: [string, Data][] = [
    ["create", { collection: "claims", data: { n: 5 } }], ["create", { collection: "claims", data: { n: 5000 } }], ["create", { collection: "claims", data: { n: 1, by: "ben" } }],
    ["update", { collection: "claims", id: mine, data: { n: 6 } }], ["delete", { collection: "claims", id: mine }], ["create", { collection: "bosses", data: { name: "x" } }],
    ["pay", { id: mine }], ["ring", { n: 5 }], ["ring", { n: 500 }],
  ];
  const all = () => JSON.stringify([s.do(owner, "find", { collection: "claims" }), s.do(owner, "changes", { state: "waiting" })]);
  for (const [name, input] of tries)
    for (const [who, id] of [[ann, "ann"], [visitor, "public"]] as const) {
      const before = all();
      let trial: Data = {};
      const said = heard(() => (trial = s.do(banto, name, { ...input, as: id })).needsApproval ? { state: "waiting" } : trial);
      assert.equal(all(), before, "nothing was saved");
      if (Object.keys(trial).length) {
        assert.deepEqual([trial.preview, (trial.seenAs as Data).id], [true, id]);
        assert.equal(JSON.stringify(trial).includes('"cost"'), false, "no more than they may read");
      }
      s.db.all("DELETE FROM rates");
      const real = heard(() => s.do(who, name, input));
      if (said.startsWith("forbidden") && said.includes("cannot use")) assert.match(real, /^(forbidden|unauthorized)/);
      else assert.equal(said, real, `${name} as ${id}`);
    }
  s.db.all("DELETE FROM rates");
  for (let i = 0; i < 9; i++) s.do(banto, "create", { collection: "claims", data: { n: 1 }, as: "ann" });
  s.do(ann, "create", { collection: "claims", data: { n: 1 } });
  refuses("forbidden", () => s.do(ann, "create", { collection: "claims", data: { n: 1 }, as: "ben" }));
  // An action may have a field of this name. Then it is that field.
  assert.ok(s.do(banto, "send", { n: 1, as: "ann" }).change);
});
