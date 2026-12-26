import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { localKeys, openLocal, serve } from "../src/node.ts";
import { call } from "../src/ops.ts";
import type { Actor, Data } from "../src/types.ts";
import { as, banto, open, owner, preset, refuses } from "./helpers.ts";

const MINUTE = 60_000;
const claude: Actor = { ...banto, connection: "key_a", app: "Claude Code #aaaa", work: "key_a/1" };
const codex: Actor = { ...banto, connection: "key_b", app: "Codex", work: "key_b/1" };

function studio() {
  const workspace = open(preset("booking"));
  const session = workspace.do(owner, "create", { collection: "sessions", data: { title: "藍染め", startsAt: "2027-01-10T10:00:00+09:00", capacity: 6, price: 6000, open: true } }).record.id as string;
  workspace.do(claude, "catch_up");
  workspace.do(codex, "catch_up");
  return { ...workspace, session };
}

test("the journal tells apart two AIs of the same member, and the workspace keeps the place of each", () => {
  const s = studio();
  s.do(claude, "update", { collection: "sessions", id: s.session, data: { capacity: 8 }, reason: "広い部屋に変更" });
  assert.equal(s.do(owner, "changes", { state: "done", limit: 1 }).changes[0].via, "Claude Code #aaaa");
  const news = s.do(codex, "catch_up");
  assert.equal(news.changes.length, 1);
  assert.deepEqual([news.changes[0].by, news.changes[0].via, news.changes[0].reason, news.changes[0].records], ["banto", "Claude Code #aaaa", "広い部屋に変更", [{ id: s.session, title: "藍染め", fields: ["capacity"] }]]);
  assert.equal(s.do(codex, "catch_up").changes, undefined);
  // Its own changes are not news, and a new conversation goes on where the connection stopped.
  assert.equal(s.do(claude, "catch_up").changes, undefined);
  assert.equal(s.do({ ...codex, work: "key_b/2" }, "catch_up").changes, undefined);
});

test("many changes stay short", () => {
  const s = studio();
  for (let i = 0; i < 40; i++) s.do(claude, "book", { session: s.do(claude, "create", { collection: "sessions", data: { title: `回${i}`, startsAt: "2027-02-01T10:00:00+09:00", capacity: 2, price: 1000, open: true } }).record.id, name: "客", seats: 1 });
  const news = s.do(codex, "catch_up");
  assert.ok(news.changes.length <= 15);
  assert.ok(JSON.stringify(news).length < 4000, String(JSON.stringify(news).length));
  assert.ok(news.changes.some((c: Data) => c.count === 40));
});

test("a note stays on its record until someone closes it", () => {
  const s = studio();
  const { note } = s.do(claude, "note", { collection: "sessions", id: s.session, text: "料金の確認が残っている" });
  const [seen] = s.do(codex, "catch_up").notes;
  assert.deepEqual([seen.note, seen.text, seen.title, seen.via], [note, "料金の確認が残っている", "藍染め", "Claude Code #aaaa"]);
  assert.equal(s.do(codex, "note", { note, take: "30m" }).note, note);
  s.do(codex, "note", { note, done: true });
  assert.equal(s.do(claude, "catch_up").notes, undefined);
  refuses("not_found", () => s.do(codex, "note", { note, done: true }));
  refuses("invalid", () => s.do(codex, "note", { text: "x".repeat(601) }));
  refuses("invalid", () => s.do(codex, "note", { collection: "sessions", id: s.session, take: "2d" }));
  refuses("invalid", () => s.do(codex, "note", {}));
});

test("taken work: other AIs wait, people do not, and it ends by itself", () => {
  const s = studio();
  const at = { collection: "sessions", id: s.session };
  const change = { ...at, data: { capacity: 9 } };
  s.do(claude, "note", { ...at, take: "30m", text: "定員を見直し中" });
  refuses("conflict", () => s.do(codex, "note", { ...at, take: "30m" }), /Claude Code #aaaa until .*定員を見直し中/);
  refuses("conflict", () => s.do(codex, "update", change), /taken by banto through Claude Code/);
  // Leaving a note does not need the work to be free.
  s.do(codex, "note", { ...at, text: "看板も直す" });
  s.do(claude, "update", change);
  s.do(owner, "update", { ...at, data: { capacity: 10 } });
  s.do(as("public", "guest", "public"), "book", { session: s.session, name: "客", seats: 1 });
  s.advance(31 * MINUTE);
  s.do(codex, "update", change);
  assert.equal(s.do(codex, "note", { ...at, take: "10m" }).notes.length, 2);
  // Only one of them has it, and only when told may the other take it over.
  refuses("conflict", () => s.do(claude, "note", { ...at, take: "10m" }));
  s.do(claude, "note", { ...at, take: "10m", over: true });
  refuses("conflict", () => s.do(codex, "update", { ...at, data: { capacity: 8 } }));
  s.do(claude, "note", { ...at, take: "0m" });
  s.do(codex, "update", change);
});

test("a taken record holds through a note about it and through actions, and a rehearsal says so too", () => {
  const s = studio();
  const at = { collection: "sessions", id: s.session };
  s.do(owner, "book", { session: s.session, name: "客", seats: 1 });
  const booking = s.do(owner, "find", { collection: "bookings" }).records[0].id;
  s.do(claude, "note", { collection: "bookings", id: booking, take: "30m" });
  refuses("conflict", () => s.do(codex, "cancel_booking", { id: booking, refund: 0 }));
  s.do(codex, "book", { session: s.session, name: "別", seats: 1 });
  const { note } = s.do(owner, "note", { ...at, text: "写真を足す" });
  s.do(claude, "note", { ...at, take: "30m" });
  refuses("conflict", () => s.do(codex, "note", { note, take: "30m" }));
});

test("others are told only what their role may read", () => {
  const s = studio();
  const staff = { ...s.member("aya", "staff", "agent"), connection: "key_c", work: "key_c" };
  s.do(staff, "catch_up");
  s.do(claude, "update", { collection: "sessions", id: s.session, data: { capacity: 7 }, reason: "内緒の理由" });
  s.do(claude, "note", { text: "店主だけの話" });
  s.do(owner, "apply", { patch: { description: "x" } });
  const news = s.do(staff, "catch_up");
  assert.equal(news.changes.length, 1);
  assert.equal(JSON.stringify(news).includes("内緒"), false);
  assert.equal(JSON.stringify(news).includes("店主だけ"), false);
  assert.match(news.blueprint, /changed/);
  refuses("not_found", () => s.do(staff, "note", { collection: "nothing", id: "x", text: "a" }));
  for (const op of ["catch_up", "note"]) assert.throws(() => s.do(as("public", "guest", "public"), op, { text: "a" }));
});

test("purging a record takes its notes along", () => {
  const s = studio();
  s.do(claude, "note", { collection: "sessions", id: s.session, text: "個人の話" });
  s.do(owner, "delete", { collection: "sessions", id: s.session });
  s.do(owner, "purge", { collection: "sessions", id: s.session });
  assert.equal(s.db.all("SELECT * FROM notes").length, 0);
});

// ---- Real connections ----

const folder = mkdtempSync(join(tmpdir(), "obanto-"));
let local: ReturnType<typeof openLocal>;
let running: Awaited<ReturnType<typeof serve>>;
before(async () => {
  local = openLocal(folder, true);
  running = await serve(local, { every: 1e8 });
  call(local.workspace, owner, "apply", { blueprint: preset("booking") });
});
after(async () => {
  await running.stop();
  rmSync(folder, { recursive: true });
});

async function connect(name: string, modern: boolean) {
  const client = new Client({ name, version: "1" }, modern ? { versionNegotiation: { mode: "auto" } } : {});
  await client.connect(new StreamableHTTPClientTransport(new URL(`${running.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${localKeys(folder).banto}` } } }));
  return {
    close: () => client.close(),
    do: async (tool: string, args: Data = {}) => (await client.callTool({ name: tool, arguments: args })).structuredContent as any,
  };
}

for (const modern of [false, true])
  test(`two apps with one key at the same time (${modern ? "2026-07-28" : "2025-11-25"})`, async () => {
    const [a, b] = await Promise.all([connect("claude-code", modern), connect("codex", modern)]);
    await Promise.all([a.do("describe"), b.do("describe")]);
    const { record: { id } } = await a.do("create", { collection: "sessions", data: { title: "陶芸", startsAt: "2027-03-01T10:00:00+09:00", capacity: 4, price: 5000, open: true } });
    const at = { collection: "sessions", id };
    // Both reach for the same work at once. Exactly one gets it.
    const got = await Promise.all([a.do("note", { ...at, take: "30m" }), b.do("note", { ...at, take: "30m" })]);
    assert.equal(got.filter((r) => r.takenUntil).length, 1);
    assert.equal(got.filter((r) => r.error?.code === "conflict").length, 1);
    const [holder, other] = got[0].takenUntil ? [a, b] : [b, a];
    assert.equal((await other.do("update", { ...at, data: { capacity: 5 } })).error.code, "conflict");
    assert.equal((await holder.do("update", { ...at, data: { capacity: 5 } })).record.capacity, 5);
    await holder.do("note", { ...at, text: "次は写真", take: "0m" });
    const { news } = await other.do("describe");
    assert.ok(news.notes.some((n: Data) => n.text === "次は写真"), JSON.stringify(news));
    assert.match(news.changes.at(-1)?.via ?? news.changes[0].via, holder === a ? /^claude-code/ : /^codex/);
    await holder.do("note", { note: news.notes.find((n: Data) => n.text === "次は写真").note, done: true });
    await Promise.all([a.close(), b.close()]);
  });
