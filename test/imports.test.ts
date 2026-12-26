import assert from "node:assert/strict";
import { test } from "node:test";
import iconv from "iconv-lite";
import Papa from "papaparse";
import { csvStream, runImports } from "../src/imports.ts";
import { callAndWait } from "../src/ops.ts";
import { voice } from "../src/messages.ts";
import type { Blobs } from "../src/store.ts";
import type { Actor, Data } from "../src/types.ts";
import { view } from "../src/view.ts";
import { Workspace } from "../src/workspace.ts";
import { banto, open, owner, refuses } from "./helpers.ts";

const blueprint = {
  name: "取り込み", timezone: "Asia/Tokyo",
  collections: {
    customers: {
      label: "顧客",
      fields: {
        code: { type: "text", label: "顧客番号", unique: true }, name: { type: "text", label: "氏名", required: true }, phone: { type: "text", label: "電話" },
        since: { type: "date", label: "登録日" }, state: { type: "select", options: ["on", "off"], labels: { on: "有効", off: "停止" }, default: "on" },
        secret: { type: "text" }, points: { type: "number", locked: true }, spent: { type: "rollup", from: "sales", via: "customer", op: "sum", field: "amount" },
      },
    },
    sales: { label: "売上", fields: { customer: { type: "ref", to: "customers", label: "顧客", required: true }, amount: { type: "number", label: "金額", required: true }, on: { type: "date", label: "日付" } }, rules: [{ check: "amount < 1000000", message: "百万円以上は入れられません" }] },
  },
  roles: {
    clerk: { can: { customers: { read: { fields: ["code", "name"], where: "state == 'on'" }, create: true, update: { where: "state == 'on'" } }, sales: true }, upload: true },
    reader: { can: { customers: "read" } },
  },
};

function setup(more: Data = {}) {
  const s = open({ ...blueprint, ...more });
  const kept = new Map<string, Uint8Array>();
  const blobs = { name: "own", get: async (id: string) => kept.get(id) ?? null } as unknown as Blobs;
  const attach = (workspace: Workspace) => ((workspace.shelf.places = [blobs]), workspace);
  attach(s.workspace);
  let n = 0;
  return {
    ...s, kept, attach,
    // biome-ignore lint: tests do not need the exact shape of results
    go: (actor: Actor, op: string, input: Data = {}) => callAndWait(s.workspace, actor, op, input) as Promise<any>,
    file: (content: string | Uint8Array, by: Actor = banto, name = "a.csv") => {
      const id = `file_t${++n}`;
      const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
      kept.set(id, bytes);
      s.workspace.shelf.add(by, { id, name, type: "text/csv", size: bytes.byteLength }, "own");
      return id;
    },
    export: async (actor: Actor, input: Data) => {
      const { path } = (await callAndWait(s.workspace, actor, "export_csv", input)) as { path: string };
      const { actor: who, query } = s.workspace.exported(path.split("/")[3]!);
      return new Uint8Array(await new Response(csvStream(s.workspace, who, query)).arrayBuffer());
    },
    count: (collection: string) => s.do(owner, "summarize", { collection }).rows[0].count as number,
  };
}

test("an AI looks, tries, imports, and takes all of it back at once", async () => {
  const s = setup();
  const file = s.file(iconv.encode('顧客番号,氏名,電話,登録日,state,メモ\r\n001,"佐藤, 花子",0901234567,令和8年12月23日,停止,x\r\n002,髙橋,,2026/1/5,,\r\n', "cp932"));
  const look = await s.go(banto, "read_csv", { file, collection: "customers" });
  assert.equal(look.encoding, "shift_jis");
  assert.equal(look.rows, 2);
  assert.deepEqual(look.columns, { 顧客番号: "code", 氏名: "name", 電話: "phone", 登録日: "since", state: "state" });
  assert.deepEqual(look.notMatched, ["メモ"]);

  const trial = await s.go(banto, "import_csv", { file, collection: "customers", preview: true });
  assert.deepEqual([trial.preview, trial.created, trial.state], [true, 2, "done"]);
  assert.equal(s.count("customers"), 0);

  const done = await s.go(banto, "import_csv", { file, collection: "customers", reason: "移行" });
  assert.deepEqual([done.state, done.created, done.ignoredColumns], ["done", 2, ["メモ"]]);
  const [a, b] = s.do(owner, "find", { collection: "customers", sort: "code" }).records;
  assert.deepEqual([a.name, a.phone, a.since, a.state], ["佐藤, 花子", "0901234567", "2026-12-23", "off"]);
  assert.deepEqual([b.name, b.phone, b.state], ["髙橋", null, "on"]);
  const journal = s.do(owner, "changes", { change: done.change });
  assert.deepEqual([journal.records.length, journal.op, journal.reason], [2, "import_csv", "移行"]);

  const back = await s.go(banto, "undo", { change: done.change });
  assert.deepEqual([back.state, back.returned], ["done", 2]);
  assert.equal(s.count("customers"), 0);
  await assert.rejects(s.go(banto, "undo", { change: done.change }), /undone already/);
  // The undo can be undone, like any other.
  assert.equal((await s.go(banto, "undo", { change: back.change })).returned, 2);
  assert.equal(s.count("customers"), 2);
});

test("a key updates what exists, and what reads the same is left alone", async () => {
  const s = setup();
  s.do(owner, "create", { collection: "customers", records: [{ code: "1", name: "古い", phone: "03" }, { code: "2", name: "同じ" }] });
  const input = { collection: "customers", key: "code", columns: { No: "code", 名前: "name", 電話: "phone" } };
  const one = await s.go(banto, "import_csv", { ...input, file: s.file("No,名前,電話\n1,新しい,\n2,同じ,\n3,追加,06\n") });
  assert.deepEqual([one.created, one.updated, one.unchanged], [1, 1, 1]);
  assert.equal("notRun" in one, false);
  s.do(owner, "apply", { patch: { actions: { greet: { on: "customers", steps: [] } }, when: { greeting: { on: "customers.create", run: "greet" }, change: { on: "customers.update", run: "greet" } } } });
  assert.deepEqual((await s.go(banto, "import_csv", { ...input, preview: true, file: s.file("No,名前,電話\n4,四,\n") })).notRun, ["greeting"]);
  assert.equal(s.do(owner, "find", { collection: "customers", where: "code == '1'" }).records[0].phone, "03", "an empty cell changes nothing");
  await s.go(banto, "import_csv", { ...input, clear: true, file: s.file("No,名前,電話\n1,新しい,\n") });
  assert.equal(s.do(owner, "find", { collection: "customers", where: "code == '1'" }).records[0].phone, null);
  const only = await s.go(banto, "import_csv", { ...input, create: false, file: s.file("No,名前\n1,あ\n9,い\n"), columns: { No: "code", 名前: "name" } });
  assert.deepEqual(only.problems, [{ line: 3, problem: "There is no record with this No" }]);
  await assert.rejects(s.go(banto, "import_csv", { ...input, key: "name", file: s.file("a\n") }), /unique: true/);
});

test("what does not fit is listed by line, and nothing is saved unless the rest may go in", async () => {
  const s = setup();
  s.do(owner, "create", { collection: "customers", records: [{ code: "001", name: "佐藤" }, { code: "002", name: "鈴木" }] });
  const text = '売上一覧\n日付,顧客,金額\nR8.12.1,001,"1,200円"\n12/3,009,abc\n"2026/12/4",002,△500\n2026/12/5,001,1000000\n,,\n2026/12/6,001,1,200\n';
  const input = { file: s.file(text), collection: "sales", header: 2 };
  const bad = await s.go(banto, "import_csv", input);
  assert.equal(bad.state, "failed");
  assert.deepEqual(bad.problems.map((p: Data) => [p.line, p.column, p.problem]), [
    [4, "日付", "has no year"],
    [4, "金額", "is not a number"],
    [4, "顧客", "is not the code of any record in customers"],
    [6, undefined, "百万円以上は入れられません"],
    [7, "顧客", "is required"], [7, "金額", "is required"],
    [8, undefined, "has 4 cells, but there are 3 headings. A cell with a comma in it needs quotes"],
  ]);
  assert.equal(s.count("sales"), 0);
  const some = await s.go(banto, "import_csv", { ...input, skip: true });
  assert.deepEqual([some.state, some.created, some.misfits], ["done", 2, 4]);
  assert.deepEqual(s.do(owner, "find", { collection: "sales", sort: "on" }).records.map((r: Data) => [r.on, r.amount]), [["2026-12-01", 1200], ["2026-12-04", -500]]);
  for (const [more, message] of [
    [{ columns: { 日付: "on", 無い: "amount" } }, /no column "無い"/], [{ columns: { 日付: "when" } }, /no field "when"/], [{ columns: { 金額: "amount" } }, /customer/],
    [{ columns: { 顧客: "customer.spent" } }, /cannot find a record/], [{ header: 99 }, /ends before line 99/],
  ] as const) {
    const failed = await s.go(banto, "import_csv", { ...input, ...more });
    assert.equal(failed.state, "failed");
    assert.match(failed.because, message);
  }
});

test("the same key or unique value twice is found however far apart", async () => {
  const s = setup();
  const rows = Array.from({ length: 700 }, (_, i) => `${i},客${i}`);
  rows[650] = "3,別の人";
  const file = s.file(`code,name\n${rows.join("\n")}\n`);
  for (const key of [{}, { key: "code" }]) {
    const { problems, misfits } = await s.go(banto, "import_csv", { file, collection: "customers", ...key });
    assert.equal(misfits, 1);
    assert.equal(problems[0].line, 652);
    assert.match(problems[0].problem, /line 5/);
  }
  const skipped = await s.go(banto, "import_csv", { file, collection: "customers", key: "code", skip: true });
  assert.deepEqual([skipped.created, skipped.updated, skipped.misfits], [699, 0, 1]);
});

test("an import goes on where it was after a stop, and is taken back when it cannot end", async () => {
  const s = setup();
  const file = s.file(`code,name\n${Array.from({ length: 1000 }, (_, i) => `${i},客${i}`).join("\n")}\n`);
  const begin = () => (s.workspace.imports.start(banto, { file, collection: "customers", key: "code" }, {}) as { change: string }).change;
  const id = begin();
  const states: string[] = [];
  for (let i = 0; i < 40 && s.workspace.imports.status(owner, id).state === "running"; i++) {
    // No time at all: one batch, then stop. Another process takes over while it is written.
    const running = s.workspace.imports.status(owner, id).doing === "writing";
    const next = running ? s.attach(new Workspace(s.db, () => s.clock.now)) : s.workspace;
    await runImports(next, 0);
    states.push(`${String(s.workspace.imports.status(owner, id).doing ?? "done")} ${s.count("customers")}`);
  }
  assert.ok(states.includes("writing 400") && states.at(-1) === "done 1000", states.join());
  await s.go(banto, "undo", { change: s.workspace.imports.status(owner, id).change });

  const broken = begin();
  while (s.count("customers") < 400) await runImports(s.workspace, 0);
  s.do(owner, "create", { collection: "customers", data: { code: "999", name: "先に入った人" } });
  s.do(owner, "apply", { patch: { collections: { customers: { rules: [{ check: "code != '777'", message: "777 は使えません" }] } } } });
  while (s.workspace.imports.status(owner, broken).state === "running") await runImports(s.workspace, 0);
  const end = s.workspace.imports.status(owner, broken);
  assert.equal(end.state, "failed");
  assert.match(String(end.because), /Line 779 .*777 は使えません/);
  assert.equal(s.count("customers"), 1);
});

test("undo leaves what others changed or used since, when told to", async () => {
  const s = setup();
  const { change: tx } = await s.go(banto, "import_csv", { file: s.file(`code,name\n${Array.from({ length: 300 }, (_, i) => `${i},客${i}`).join("\n")}`), collection: "customers" });
  const [a, b] = s.do(owner, "find", { collection: "customers", where: "code in ['5', '250']", sort: "code" }).records;
  s.do(owner, "update", { collection: "customers", id: a.id, data: { phone: "1" } });
  await assert.rejects(s.go(banto, "undo", { change: tx }), /1 of 300 records have changed since/);
  s.do(owner, "create", { collection: "sales", data: { customer: b.id, amount: 1 } });
  const back = await s.go(banto, "undo", { change: tx, leaveChanged: true });
  assert.deepEqual([back.returned, back.left], [298, 2]);
  assert.deepEqual(back.problems.map((p: Data) => p.problem).sort(), ["Cannot delete: 1 in sales refer to it", "It has changed since in what this wrote"]);
  assert.equal(s.count("customers"), 2);
});

test("roles hold for every row, and for whose file it is", async () => {
  const s = setup();
  const [clerk, reader] = [s.member("c", "clerk"), s.member("r", "reader")];
  s.do(owner, "create", { collection: "customers", records: [{ code: "1", name: "見える" }, { code: "2", name: "見えない", state: "off" }] });
  await assert.rejects(s.go(clerk, "read_csv", { file: s.file("a,b\n1,2") }), /no file/);
  await assert.rejects(s.go(reader, "import_csv", { file: s.file("a\n", reader), collection: "customers" }), /cannot use/);
  const input = { collection: "customers", key: "code" };
  const denied = await s.go(clerk, "import_csv", { ...input, file: s.file("顧客番号,氏名\n1,x\n2,y\n", clerk) });
  assert.deepEqual(denied.problems, [{ line: 3, problem: "You may not change the record with this 顧客番号" }]);
  for (const heading of ["points", "secret", "spent"]) {
    const { state, because } = await s.go(clerk, "import_csv", { ...input, columns: { a: "code", b: heading }, file: s.file("a,b\n1,2\n", clerk) });
    assert.equal(state, "failed");
    assert.match(because, /may not write|only by an action|is computed|no field/);
  }
  const { change: id } = await s.go(clerk, "import_csv", { ...input, file: s.file("顧客番号,氏名\n1,x\n", clerk) });
  await assert.rejects(s.go(reader, "changes", { change: id }), /no change/);
  await assert.rejects(s.go(s.member("d", "clerk"), "changes", { change: id }), /no change/);
});

test("when one row needs a person, one request covers the whole file", async () => {
  const s = setup();
  s.do(owner, "apply", { patch: { collections: { customers: { ask: { create: "name == '社長'" } } } } });
  const file = s.file("code,name\n1,田中\n2,社長\n");
  const held = await s.go(banto, "import_csv", { file, collection: "customers", reason: "名簿" });
  assert.equal(held.state, "waiting");
  assert.equal(s.count("customers"), 0);
  const shown = view(s.workspace.requests.slip(held.change, owner), voice("ja"));
  assert.equal(shown.title, "CSV ファイルを取り込む");
  assert.deepEqual(shown.sections[0]!.rows.map((r) => [r.label, r.after]), [["ファイル", "a.csv"], ["入れる先", "顧客"], ["新しく作る記録", "2"]]);
  s.do(owner, "decide", { change: held.change, approve: true });
  const done = await s.go(banto, "changes", { change: held.change, wait: 20 });
  assert.deepEqual([done.state, done.created], ["done", 2]);
  assert.equal(s.do(owner, "changes", { change: done.change }).approvedBy, "owner");
  // An AI does not take back on its own what a person approved.
  const undo = await s.go(banto, "undo", { change: done.change });
  assert.ok(undo.change);
  s.do(owner, "decide", { change: undo.change, approve: true });
  await runImports(s.workspace);
  assert.equal(s.count("customers"), 0);

  const again = await s.go(banto, "import_csv", { file, collection: "customers" });
  s.do(owner, "decide", { change: again.change, approve: false });
  assert.equal((await s.go(banto, "changes", { change: again.change })).state, "declined");
  const changed = await s.go(banto, "import_csv", { file, collection: "customers", key: "code" });
  s.do(owner, "create", { collection: "customers", data: { code: "1", name: "x" } });
  s.do(owner, "decide", { change: changed.change, approve: true });
  assert.match((await s.go(banto, "changes", { change: changed.change, wait: 20 })).because, /differ from what was approved/);

  // The numbers of rows stay the same here, but not what is in them.
  const other = await s.go(banto, "import_csv", { file: s.file("code,name\n8,社長\n"), collection: "customers" });
  s.do(owner, "apply", { patch: { collections: { customers: { fields: { phone: { default: "090" } } } } } });
  s.do(owner, "decide", { change: other.change, approve: true });
  assert.match((await s.go(banto, "changes", { change: other.change, wait: 20 })).because, /differ from what was approved/);
  // Neither what is filled in by the time nor the day itself is a way to change it.
  const timed = await s.go(banto, "import_csv", { file: s.file("code,name\n7,社長\n"), collection: "customers" });
  s.do(owner, "apply", { patch: { collections: { customers: { fields: { phone: { default: "=if(now() > '2000-01-01', '1', '2')" } } } } } });
  s.do(owner, "decide", { change: timed.change, approve: true });
  assert.match((await s.go(banto, "changes", { change: timed.change, wait: 20 })).because, /differ from what was approved/);
  s.do(owner, "apply", { patch: { collections: { customers: { fields: { since: { default: "=today()" } } } } } });
  const day = await s.go(banto, "import_csv", { file: s.file("code,name\n9,社長\n"), collection: "customers" });
  s.advance(86_400_000);
  s.do(owner, "decide", { change: day.change, approve: true });
  assert.equal((await s.go(banto, "changes", { change: day.change, wait: 20 })).state, "done", "the day it is filled in on may differ");
});

test("every 500 rows count as one write, sending a call again does not import twice, and others hear one line", async () => {
  const s = setup({ agentLimit: "3/hour" });
  const names = (n: number, from = 0) => `code,name\n${Array.from({ length: n }, (_, i) => `${from + i},客`).join("\n")}`;
  const large = await s.go(banto, "import_csv", { file: s.file(names(1501)), collection: "customers" });
  assert.equal(large.state, "failed");
  assert.match(large.because, /counts as 3 writes/);
  const input = { file: s.file(names(1000)), collection: "customers", requestId: "x" };
  const first = await s.go(banto, "import_csv", input);
  assert.equal(first.created, 1000);
  s.advance(3_600_000);
  assert.equal((await s.go(banto, "import_csv", input)).change, first.change);
  assert.equal(s.count("customers"), 1000);
  const news = s.workspace.team.catchUp({ ...banto, connection: "other", work: "other" }) as { changes: Data[] };
  assert.deepEqual(news.changes.filter((c) => c.op === "import_csv").map((c) => c.count), [1000]);
});

test("an export has what the caller may read, and comes back in without a change", async () => {
  const s = setup();
  const [clerk] = [s.member("c", "clerk")];
  const names = ["=HYPERLINK(1)", '改行\nと"引用"', "+81", "普通、の", "'=x"];
  const ids = s.do(owner, "create", { collection: "customers", records: Array.from({ length: 2300 }, (_, i) => ({ code: String(i).padStart(5, "0"), name: names[i % 5], secret: "秘", since: "2026-12-23", state: i % 2 ? "on" : "off" })).slice(0, 500) }).ids;
  for (let at = 500; at < 2300; at += 450) s.do(owner, "create", { collection: "customers", records: Array.from({ length: 450 }, (_, i) => ({ code: String(at + i).padStart(5, "0"), name: names[i % 5] })) });
  s.do(owner, "create", { collection: "sales", records: [{ customer: ids[0], amount: -1200, on: "2026-12-01" }, { customer: ids[3], amount: 3 }] });
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await s.export(owner, { collection: "customers" }));
  assert.ok(text.startsWith("\ufeffid,顧客番号,氏名,電話,登録日,state,secret,points,spent\r\n"));
  const rows = Papa.parse<string[]>(text.slice(1).trimEnd()).data;
  assert.equal(rows.length, 2301);
  assert.ok(rows.flat().every((c) => !/^[=@]|^\+\d/.test(c)), "nothing runs as a formula");
  const columns = { id: "id", 顧客番号: "code", 氏名: "name", 登録日: "since", state: "state" };
  const same = await s.go(owner, "import_csv", { file: s.file(text), collection: "customers", key: "id", columns });
  assert.deepEqual([same.unchanged, same.updated], [2300, 0]);

  const sales = await s.export(owner, { collection: "sales", columns: { 氏名: "customer.name", 番号: "customer", 金額: "amount" }, sort: "amount", encoding: "shift_jis" });
  assert.equal(iconv.decode(Buffer.from(sales), "cp932"), `氏名,番号,金額\r\n'=HYPERLINK(1),${ids[0]},-1200\r\n普通、の,${ids[3]},3\r\n`);
  const seen = Papa.parse<string[]>(new TextDecoder().decode(await s.export(clerk, { collection: "customers" })).trimEnd()).data;
  assert.deepEqual(seen[0], ["id", "顧客番号", "氏名"]);
  assert.equal(seen.length - 1, s.do(owner, "summarize", { collection: "customers", where: "state == 'on'" }).rows[0].count);
  await assert.rejects(s.export(clerk, { collection: "customers", columns: { x: "secret" } }), /no field "secret"/);
  await assert.rejects(s.export(clerk, { collection: "customers", where: "secret == 'x'" }), /secret/);
  // The link stops with its time, and with the one who made it.
  const { path } = await s.go(clerk, "export_csv", { collection: "customers" });
  const token = path.split("/")[3];
  assert.ok(s.workspace.exported(token));
  refuses("not_found", () => s.workspace.exported(`${token.slice(0, -2)}xx`));
  s.do(owner, "save_member", { id: "c", role: "clerk", disabled: true });
  refuses("not_found", () => s.workspace.exported(token));
  s.do(owner, "save_member", { id: "c", role: "clerk", disabled: false });
  s.advance(16 * 60_000);
  refuses("not_found", () => s.workspace.exported(token));
});

test("what comes in from a file finds its links, and taking it back takes along what was made for it", async () => {
  const s = setup();
  await s.go(owner, "apply", { patch: { collections: {
    months: { fields: { customer: { type: "ref", to: "customers" }, month: { type: "text" }, total: { type: "rollup", from: "sales", via: "month", op: "sum", field: "amount" } } },
    sales: { fields: { month: { type: "ref", to: "months", label: "月", match: "customer == this.customer and month == month(this.on)", make: true } } },
  } } });
  for (const code of ["a", "b"]) s.do(owner, "create", { collection: "customers", data: { code, name: code } });
  const rows = Array.from({ length: 1200 }, (_, i) => `${i % 2 ? "a" : "b"},${i},2027-0${1 + (i % 3)}-05,x`);
  const file = s.file(["顧客,金額,日付,月", ...rows].join("\n"));
  const look = await s.go(banto, "read_csv", { file, collection: "sales" });
  assert.ok(look.notMatched.includes("月"));
  const columns = { 顧客: "customer.code", 金額: "amount", 日付: "on" };
  await assert.rejects(s.go(banto, "import_csv", { file, collection: "sales", columns: { ...columns, 月: "month" } }).then((r) => { if (r.state === "failed") throw new Error(JSON.stringify(r)); }), /by itself/);
  const { change: id } = await s.go(banto, "import_csv", { file, collection: "sales", columns });
  await runImports(s.workspace);
  assert.deepEqual([s.count("sales"), s.count("months")], [1200, 6]);
  const months = s.do(owner, "find", { collection: "months" }).records as Data[];
  assert.equal(months.reduce((n, m) => n + Number(m.total), 0), (1199 * 1200) / 2);
  // One more by hand. Its month stays when the rest goes.
  s.do(owner, "create", { collection: "sales", data: { customer: months[0]!.customer, amount: 7, on: `${months[0]!.month}-20` } });
  const tx = s.db.all("SELECT tx FROM changes WHERE id = ?", id)[0]!.tx;
  await s.go(owner, "undo", { change: tx });
  await runImports(s.workspace);
  assert.deepEqual([s.count("sales"), s.count("months")], [1, 1]);
});

test("numbers the workspace gives go on over a whole file", async () => {
  const s = setup({ collections: {
    series: { fields: { last: { type: "rollup", from: "invoices", via: "series", op: "max", field: "no" } } },
    invoices: { fields: { series: { type: "ref", to: "series" }, amount: { type: "number" }, no: { type: "number", default: "=coalesce(series.last, 0) + 1", unique: true, locked: true } } },
  }, roles: {} });
  const series = s.do(owner, "create", { collection: "series", data: {} }).record.id;
  const file = s.file(`amount\n${Array.from({ length: 450 }, (_, i) => i).join("\n")}\n`);
  const done = await s.go(banto, "import_csv", { file, collection: "invoices", data: { series } });
  assert.equal(done.state, "done", JSON.stringify(done));
  const [last] = s.do(owner, "find", { collection: "invoices", sort: "-no", limit: 1 }).records;
  assert.deepEqual([last.no, last.amount], [450, 449]);
});

test("older records come with their locked states, when a person agrees", async () => {
  const s = setup({ collections: { orders: { fields: { no: { type: "text", unique: true }, state: { type: "select", options: ["new", "paid"], default: "new", locked: true } } } }, roles: { staff: { can: { orders: true }, upload: true } } });
  const text = "no,state\n1,paid\n2,new\n";
  const input = { collection: "orders", columns: { no: "no", state: "state" } };
  const left = await s.go(banto, "import_csv", { collection: "orders", file: s.file(text), preview: true });
  assert.deepEqual([left.ignoredColumns, left.lockedColumns], [["state"], { state: "state" }], "says why a column that fits was left out");
  // While the workspace is being set up, nobody has to answer.
  assert.equal((await s.go(banto, "import_csv", { ...input, file: s.file(text), preview: true })).needsApproval, undefined);
  s.do(owner, "create", { collection: "orders", data: { no: "0" } });
  const asked = await s.go(banto, "import_csv", { ...input, file: s.file(text) });
  assert.ok(asked.state === "waiting", JSON.stringify(asked));
  assert.match(asked.why.join(), /fills state/);
  assert.deepEqual(s.do(owner, "changes", { state: "waiting" }).changes[0].records[0].imported.locked, ["state"]);
  const done = await s.go(owner, "import_csv", { ...input, file: s.file(text) });
  assert.equal(done.state, "done", JSON.stringify(done));
  assert.deepEqual(s.do(owner, "find", { collection: "orders", sort: "no" }).records.map((r: any) => r.state), ["new", "paid", "new"]);
  assert.match((await s.go(owner, "import_csv", { ...input, key: "no", file: s.file(text) })).because, /only be filled in new records/);
  s.do(owner, "save_member", { id: "s", role: "staff" });
  const staff = { id: "s", name: "s", role: "staff", kind: "person" as const };
  const denied = await s.go(staff, "import_csv", { ...input, file: s.file(text, staff) });
  assert.match(String(denied.because), /only by an action/, JSON.stringify(denied));
});

test("a problem many rows share is listed once", async () => {
  const s = setup({ collections: { orders: { fields: { state: { type: "select", options: ["new"] }, n: { type: "number" } } } }, roles: {} });
  const file = s.file(`state,n\n${Array.from({ length: 300 }, (_, i) => `old${i % 12},${i === 250 ? "x" : 1}`).join("\n")}\n`);
  const { problems, misfits } = await s.go(banto, "import_csv", { file, collection: "orders" });
  assert.equal(misfits, 300);
  assert.equal(problems.length, 2);
  assert.deepEqual([problems[0].line, problems[0].rows, problems[0].lines.length, problems[0].values.length], [2, 300, 10, 10]);
});

test("a trial does not refuse a row for what comes far above it in the file", async () => {
  const s = open({ name: "a", collections: {
    goods: { fields: { name: { type: "text", unique: true }, stock: { type: "rollup", from: "moves", via: "good", op: "sum", field: "n" } }, rules: [] },
    moves: { fields: { good: { type: "ref", to: "goods" }, n: { type: "number" }, left: { type: "formula", expr: "1" } }, rules: [{ check: "good.stock >= 0", message: "Not enough stock" }] },
  } });
  const kept = new Map<string, Uint8Array>();
  s.workspace.shelf.places = [{ name: "own", get: async (id: string) => kept.get(id) ?? null } as unknown as Blobs];
  s.do(owner, "create", { collection: "goods", data: { name: "tea" } });
  const go = (file: string, rows: string[], preview: boolean) => {
    const bytes = new TextEncoder().encode(`good,n\n${rows.join("\n")}\n`);
    if (!kept.has(file)) s.workspace.shelf.add(banto, { id: file, name: "a.csv", type: "text/csv", size: bytes.byteLength }, "own");
    kept.set(file, bytes);
    // biome-ignore lint: tests do not need the exact shape of results
    return callAndWait(s.workspace, banto, "import_csv", { file, collection: "moves", preview }) as Promise<any>;
  };
  const rows = ["tea,500", ...Array.from({ length: 299 }, () => "tea,-1")];
  const trial = await go("file_1", rows, true);
  assert.deepEqual([trial.created, trial.problems], [300, undefined], JSON.stringify(trial));
  assert.ok(trial.unsure.length > 0 && trial.aboutUnsure);
  assert.equal((await go("file_1", rows, false)).created, 300);
  assert.equal(s.do(owner, "find", { collection: "goods" }).records[0].stock, 201);

  // What really does not fit stops the import, and all of it is taken back.
  const bad = await go("file_2", ["tea,1", ...Array.from({ length: 299 }, () => "tea,-1")], false).catch((e) => e);
  assert.match(JSON.stringify([bad, bad.message]), /Not enough stock/);
  assert.equal(s.do(owner, "summarize", { collection: "moves" }).rows[0].count, 300);
});

test("the preview of taking back an import says what the undo then does", async () => {
  const s = setup({
    collections: {
      a: { fields: { n: { type: "number", unique: true }, m: { type: "number" } }, ask: { delete: "before.n == 299" } },
      b: { fields: { a: { type: "ref", to: "a" } } },
    }, roles: {},
  });
  const imported = async (rows: number, m = (i: number) => i) =>
    (await s.go(banto, "import_csv", { file: s.file(["n,m", ...Array.from({ length: rows }, (_, i) => `${i},${m(i)}`)].join("\n")), collection: "a", key: "n" })).change as string;
  const at = (i: number) => s.do(owner, "find", { collection: "a", where: `n == ${i}` }).records[0].id as string;
  const compare = async (tx: string, returned: number, left: number, gone = returned) => {
    const trial = (await s.go(banto, "undo", { change: tx, preview: true, leaveChanged: true })).changes[0].imported;
    assert.deepEqual([trial.returned, trial.left ?? 0], [returned, left]);
    const before = s.count("a");
    const asked = await s.go(banto, "undo", { change: tx, leaveChanged: true });
    if (asked.state === "waiting") assert.deepEqual((s.workspace.requests.slip(asked.change, owner).changes as Data[])[0]!.imported, trial, "a person is told the same");
    const id = asked.change;
    if (asked.state === "waiting") s.do(owner, "decide", { change: id, approve: true });
    while (s.workspace.imports.status(owner, id).state === "running") await runImports(s.workspace, 0);
    const end = s.workspace.imports.status(owner, id);
    assert.deepEqual([end.returned, end.left ?? 0, end.problems], [returned, left, trial.problems]);
    assert.equal(before - s.count("a"), gone);
  };
  await compare(await imported(250), 250, 0);
  const tx = await imported(300);
  s.do(owner, "create", { collection: "b", data: { a: at(3) } });
  s.do(owner, "create", { collection: "b", data: { a: at(290) } });
  s.do(owner, "update", { collection: "a", id: at(7), data: { m: 1 } });
  s.do(owner, "create", { collection: "b", data: { a: at(299) } });
  await compare(tx, 296, 4);
  // What a rule made since no longer allows stays too.
  await imported(10);
  const changed = await imported(10, () => 100);
  s.do(owner, "apply", { patch: { collections: { a: { rules: [{ check: "m >= 5", message: "Too small" }] } } } });
  await compare(changed, 5, 5, 0);
});

test("taking back an import asks what taking back each of its records would ask", async () => {
  const n = { n: { type: "number" }, closed: { type: "boolean", default: true } };
  const s = setup({ collections: { a: { fields: n, ask: { delete: "before.closed and before.n > 1" } } }, roles: {} });
  const imported = async (...numbers: number[]) => (await s.go(banto, "import_csv", { file: s.file(["n", ...numbers].join("\n")), collection: "a" })).change as string;
  assert.equal((await s.go(banto, "undo", { change: await imported(0, 1) })).state, "done", "the condition meets none of them");
  assert.equal(s.count("a"), 0);
  const tx = await imported(1, 2, 3);
  assert.equal((await s.go(banto, "undo", { change: tx, preview: true })).needsApproval.length, 1);
  const asked = await s.go(banto, "undo", { change: tx });
  await runImports(s.workspace, 0);
  assert.equal(s.count("a"), 3, "nothing happens before the answer");
  s.do(owner, "decide", { change: asked.change, approve: true });
  while (s.count("a")) await runImports(s.workspace, 0);
  // Of a very long one not every record is tried first. It asks where a confirmation could apply.
  const long = await imported(...Array.from({ length: 5001 }, () => 0));
  assert.ok((await s.go(banto, "undo", { change: long })).state === "waiting");
  assert.equal((await s.go(owner, "undo", { change: long })).state, "done");
  assert.equal(s.count("a"), 0);
});

/** Everything of a workspace, put into an empty one. */
function moved(from: ReturnType<typeof setup>, without: (change: Data) => boolean = () => false) {
  const tables = Object.fromEntries((from.do(owner, "dump").tables as string[]).map((table) => {
    const rows: Data[] = [];
    for (let offset: number | null = 0; offset !== null; ) {
      const page = from.do(owner, "dump", { table, offset }) as { rows: Data[]; next: number | null };
      rows.push(...page.rows);
      offset = page.next;
    }
    return [table, table === "changes" ? rows.filter((r) => !without(r)) : rows];
  }));
  const to = open();
  to.workspace.shelf.places = from.workspace.shelf.places;
  to.advance(from.clock.now.getTime() - to.clock.now.getTime());
  to.do(owner, "load", { tables });
  return { ...to, go: (actor: Actor, op: string, input: Data = {}) => callAndWait(to.workspace, actor, op, input) as Promise<any> };
}

test("an import that moved to another workspace is taken back there as an import", async () => {
  const s = setup();
  const file = s.file(`code,name\n${Array.from({ length: 700 }, (_, n) => `c${n},n${n}`).join("\n")}\n`);
  const { change } = await s.go(banto, "import_csv", { file, collection: "customers" });
  const customer = s.do(owner, "find", { collection: "customers", where: "code == 'c3'" }).records[0].id;
  s.do(owner, "create", { collection: "sales", data: { customer, amount: 5 } });
  // With what is known of it, and as versions before 0.44.5 wrote it.
  for (const lost of [false, true]) {
    const to = moved(s, (c) => lost && c.kind === "import");
    if (!lost) assert.deepEqual(to.do(owner, "changes", { change }), s.do(owner, "changes", { change }));
    const trial = (await to.go(banto, "undo", { change, preview: true })).changes;
    assert.deepEqual([trial.length, trial[0].imported.returned, trial[0].imported.left], [1, 699, 1]);
    const back = await to.go(banto, "undo", { change });
    assert.deepEqual([back.state, back.returned, back.left], ["done", 699, 1]);
    const again = moved({ ...s, ...to } as never, (c) => lost && c.kind === "import");
    assert.equal((await again.go(banto, "undo", { change: back.change })).returned, 699);
    assert.equal(again.do(owner, "summarize", { collection: "customers" }).rows[0].count, 700);
  }
});

test("an import that was going on when the workspace moved ends there whole or not at all", async () => {
  const s = setup();
  const file = s.file(`code,name\n${Array.from({ length: 1000 }, (_, n) => `c${n},n${n}`).join("\n")}\n`);
  s.workspace.imports.start(banto, { file, collection: "customers", key: "code" }, {});
  const some = () => s.count("customers");
  for (let i = 0; i < 500 && !some(); i++) await runImports(s.workspace, 0);
  assert.ok(some() > 0 && some() < 1000, String(some()));
  const to = moved(s);
  for (let i = 0; i < 20; i++) await runImports(to.workspace);
  assert.equal(to.do(owner, "summarize", { collection: "customers" }).rows[0]?.count ?? 0, 0);
  const [{ state, because }] = to.do(owner, "changes", { state: "failed" }).changes;
  assert.deepEqual([state, because], ["failed", "The workspace moved while this was going on. Import the file again"]);
  for (let i = 0; i < 20; i++) await runImports(s.workspace);
  assert.equal(some(), 1000, "where it came from it goes on");
});
