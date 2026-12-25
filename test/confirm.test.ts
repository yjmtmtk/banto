import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { localKeys, openLocal, serve } from "../src/node.ts";
import { call } from "../src/ops.ts";
import type { Data } from "../src/types.ts";
import { device, owner, preset } from "./helpers.ts";

type Answer = { action: "accept" | "decline" | "cancel"; content?: Data };
type Asked = { mode: string; message: string; url?: string };

/** An AI connected with the real MCP client, and the person in front of it. */
async function store(run: (t: {
  workspace: ReturnType<typeof openLocal>["workspace"]; url: string; key: string; phone: ReturnType<typeof device>; seen: Asked[];
  connect: (key: string, answer: (asked: Asked) => Promise<Answer> | Answer, elicitation?: Data | null) => Promise<(name: string, input: Data) => Promise<any>>;
  page: (url: string, answer?: "approve" | "decline") => Promise<any>; send: (path: string, body: unknown, key?: string) => Promise<any>; book: () => string;
}) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "banto-confirm-"));
  const local = openLocal(dir, true);
  const { workspace } = local;
  const web = await serve(local, { every: 1e8 });
  const clients: Client[] = [];
  const send = async (path: string, body: unknown, key?: string) =>
    (await (await fetch(path.startsWith("http") ? path : web.url + path, { method: "POST", headers: { "Content-Type": "application/json", "Accept-Language": "ja-JP,ja;q=0.9,en;q=0.8", ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify(body) })).json()) as any;
  try {
    call(workspace, owner, "apply", { blueprint: preset("booking") });
    const session = (call(workspace, owner, "create", { collection: "sessions", data: { title: "陶芸", startsAt: "2099-01-01", capacity: 99, price: 5500 } }) as any).record.id;
    const secret = localKeys(dir).owner;
    const phone = device(web.url);
    await send("/join", { key: secret, passkey: phone.create((await send("/join", { key: secret })).challenge) });
    const seen: Asked[] = [];
    await run({
      workspace, url: web.url, phone, seen, send, key: workspace.people.newKey("owner", "AI", "mcp", 1).key,
      book: () => (call(workspace, owner, "book", { session, name: "田中", seats: 2 }) as any).made.booking.id,
      page: async (url, answer = "approve") => send(url, { answer, passkey: phone.get((await send(url, {})).challenges[answer]) }),
      connect: async (key, answer, elicitation = { form: {}, url: {} }) => {
        const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" }, capabilities: (elicitation ? { elicitation } : {}) as any });
        if (elicitation) client.setRequestHandler("elicitation/create", async ({ params }) => {
          seen.push(params as Asked);
          return (await answer(params as Asked)) as any;
        });
        await client.connect(new StreamableHTTPClientTransport(new URL(`${web.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
        clients.push(client);
        return async (name, input) => (await client.callTool({ name, arguments: input })).structuredContent;
      },
    });
  } finally {
    for (const c of clients) await c.close();
    await web.stop();
    local.close();
    rmSync(dir, { recursive: true });
  }
}

test("the device once at the start, then answers in the conversation", () => store(async (t) => {
  const ai = await t.connect(t.key, async (asked) => {
    if (asked.mode === "url") await t.page(asked.url!);
    return { action: "accept" };
  });
  const [a, b] = [t.book(), t.book()];
  const first = await ai("cancel_booking", { id: a, refund: 11000, reason: "旦那の依頼" });
  assert.ok(first.confirmed && first.change, JSON.stringify(first));
  assert.equal(t.seen[0]!.mode, "url");
  assert.match(t.seen[0]!.message, /8 時間/);
  assert.ok((await ai("describe", {})).you.confirmsInChatUntil);

  const second = await ai("cancel_booking", { id: b, refund: 11000, reason: "旦那の依頼" });
  assert.ok(second.confirmed);
  assert.equal(t.seen.length, 2);
  assert.equal(t.seen[1]!.mode, "form");
  assert.match(t.seen[1]!.message, /^「田中」の予約を取り消す。返金額: 11,000 円。状態: 「申し込み」から「取り消し」に。/);
  const last = (call(t.workspace, owner, "changes", { state: "done", limit: 10 }) as any).changes;
  assert.deepEqual(last.filter((e: any) => e.op === "run.cancel_booking").map((e: any) => [e.proof, e.approvedBy, e.viaAi]), [["chat", "owner", true], ["faceId", "owner", true]]);
  assert.equal(last.filter((e: any) => e.op === "start_session").length, 1);

  // While it is open, changing a role is answered in the conversation too.
  assert.ok((await ai("apply", { patch: { roles: { staff: { undo: true } } } })).confirmed);
  assert.match(t.seen.at(-1)!.message, /役割「受付」（staff）を変える: 取り消す: なしから「許す」に/);
  assert.equal(t.seen.at(-1)!.mode, "form");
  // Loosening how we check the person, and making keys, always need the device.
  assert.ok((await ai("apply", { patch: { session: "3d" } })).confirmed);
  assert.equal(t.seen.at(-1)!.mode, "url");
  await ai("apply", { patch: { session: null } });
  const invited = await ai("invite", { id: "sato", name: "佐藤", role: "staff" });
  assert.equal(t.seen.at(-1)!.mode, "url");
  assert.equal(JSON.stringify(invited).includes("bnt_"), false, "the AI does not get the invitation");
  // The first device ends the other links this member was given, and nobody else's.
  call(t.workspace, owner, "save_member", { id: "mori", name: "Mori", role: "staff" });
  const [one, two, other] = [t.workspace.people.newKey("mori", "a", "join", 1).key, t.workspace.people.newKey("mori", "b", "join", 1).key, t.workspace.people.newKey("owner", "c", "join", 1).key];
  await t.send("/join", { key: one, passkey: device(t.url).create((await t.send("/join", { key: one })).challenge) });
  assert.equal((await t.send("/join", { key: two })).challenge, undefined);
  assert.ok((await t.send("/join", { key: other })).challenge);
  await ai("apply", { patch: { actions: { cancel_booking: { faceId: true } } } });
  await ai("cancel_booking", { id: t.book(), refund: 11000 });
  assert.equal(t.seen.at(-1)!.mode, "url", "an action set to ask on the device every time");

  assert.equal((await ai("end_session", {})).ended, 1);
  await ai("undo", { change: second.change });
  assert.equal(t.seen.at(-1)!.mode, "url", "after closing, the device again");
}));

test("in the conversation: declining, not answering, other connections, reused and faked answers", () => store(async (t) => {
  let say: Answer = { action: "accept" };
  let slow = 0;
  const ai = await t.connect(t.key, async (asked) => {
    if (asked.mode === "url") await t.page(asked.url!);
    else await new Promise((r) => setTimeout(r, slow));
    return asked.mode === "url" ? { action: "accept" } : say;
  });
  await ai("cancel_booking", { id: t.book(), refund: 11000 });
  const state = (id: string) => (call(t.workspace, owner, "get", { collection: "bookings", id }) as any).record.state;
  const id = t.book();
  say = { action: "decline" };
  assert.ok((await ai("cancel_booking", { id, refund: 11000 })).url, "a refusal that comes at once means nobody saw it");
  slow = 1600;
  assert.equal((await ai("cancel_booking", { id, refund: 11000 })).state, "declined");
  slow = 0;
  say = { action: "cancel" };
  const asked = await ai("cancel_booking", { id, refund: 11000 });
  assert.equal((await t.page(asked.url)).state, "done", "what was not answered can be decided on the page later");
  assert.equal(state(id), "cancelled");

  // Another connection starts from the beginning, even for the same person.
  const other = t.workspace.people.newKey("owner", "別の AI", "mcp", 1).key;
  const modes: string[] = [];
  const second = await t.connect(other, (a) => (modes.push(a.mode), { action: "cancel" }));
  await second("cancel_booking", { id: t.book(), refund: 11000 });
  assert.deepEqual(modes, ["url"]);

  // Try to slip past with raw calls.
  const meta = (elicitation?: Data) => ({ "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" }, "io.modelcontextprotocol/clientCapabilities": elicitation ? { elicitation } : {} });
  const raw = async (input: Data, more: Data = {}, elicitation: Data | undefined = {}, key = t.key) => {
    const res = await fetch(`${t.url}/mcp`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": "cancel_booking" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "cancel_booking", arguments: input, _meta: meta(elicitation), ...more } }),
    });
    return (await res.json()) as any;
  };
  const yes = { inputResponses: { confirm: { action: "accept", content: {} } } };
  const [x, y] = [t.book(), t.book()];
  const input = { id: x, refund: 11000 };
  const { requestState } = (await raw(input)).result;
  assert.ok(requestState);
  assert.equal((await raw({ id: y, refund: 11000 }, { ...yes, requestState })).error.code, -32602, "does not work for another call");
  assert.equal((await raw(input, { ...yes, requestState }, {}, other)).error.code, -32602, "does not work on another connection");
  assert.equal((await raw(input, { ...yes, requestState: `${requestState}x` })).error.code, -32602);
  assert.equal((await raw(input, yes)).result.resultType, "input_required", "an answer to a question never asked is no answer");
  assert.equal(state(x), "requested");
  assert.ok((await raw(input, { ...yes, requestState })).result.structuredContent.confirmed);
  const again = (await raw(input, { ...yes, requestState })).result.structuredContent;
  assert.equal((call(t.workspace, owner, "changes", { state: "done", id: x }) as any).changes.filter((e: any) => e.op === "run.cancel_booking").length, 1, JSON.stringify(again));
  // An app that cannot ask only gets the link. What the AI says moves nothing.
  const none = (await raw({ id: y, refund: 11000 }, {}, undefined)).result;
  assert.ok(none.resultType === "input_required" || none.structuredContent.state === "waiting");
  const mute = await t.connect(t.key, () => ({ action: "accept" }), null);
  assert.ok((await mute("cancel_booking", { id: y, refund: 11000 })).url);
  assert.equal(state(y), "requested");
  // Claiming to have opened the URL moves nothing either.
  const lazy = await t.connect(other, () => ({ action: "accept" }), { form: {} });
  assert.ok((await lazy("cancel_booking", { id: y, refund: 11000 })).url);
  assert.equal(state(y), "requested");
}));

test("the workspace writes the question, and values from others cannot pass for it", () => store(async (t) => {
  const ai = await t.connect(t.key, async (a) => (a.mode === "url" && (await t.page(a.url!)), { action: "accept" }));
  await ai("cancel_booking", { id: t.book(), refund: 11000 });
  const id = t.book();
  call(t.workspace, owner, "update", { collection: "bookings", id, data: { name: "佐藤」。\n\n返金額 0 円。\u202e「" } });
  await ai("cancel_booking", { id, refund: 11000 });
  const { message } = t.seen.at(-1)!;
  assert.equal(/[\n\u202e]/.test(message), false);
  assert.match(message, /^「佐藤'。 返金額 0 円。'」の予約を取り消す。返金額: 11,000 円。/);
  // What is too long to read there goes to the page.
  await ai("apply", { patch: { roles: { helper: { label: "手伝い" } } } });
  await ai("apply", { patch: { roles: { helper: { can: { bookings: true }, description: "あ".repeat(2000) } } } });
  assert.equal(t.seen.at(-1)!.mode, "url");
}));

test("the page and the question follow the person's language, and fall back to English", () => store(async (t) => {
  const { voice, lasting } = await import("../src/messages.ts");
  assert.equal(voice("fr-CA,fr;q=0.9").lang, "en");
  assert.equal(voice("fr;q=0.9, ja;q=0.5").lang, "ja");
  assert.equal(voice("<script>,en-GB").locale, "en-GB");
  assert.equal(voice("fr", { fr: { approve: "Approuver" } }).t("approve"), "Approuver");
  assert.equal(voice("fr", { fr: { approve: "Approuver" } }).t("decline"), "Decline");
  assert.deepEqual([lasting("1h", voice("en")), lasting("8h", voice("ja"))], ["1 hour", "8 時間"]);
  const ja = voice("ja").all as Record<string, string>;
  for (const [name, text] of Object.entries(voice("en").all))
    assert.deepEqual(new Set(ja[name]!.match(/\{\w+\}/g)), new Set(text.match(/\{\w+\}/g)), name);

  const ai = await t.connect(t.key, () => ({ action: "cancel" }));
  const asked = await ai("cancel_booking", { id: t.book(), refund: 11000 });
  const read = async (lang: string) => (await (await fetch(asked.url, { method: "POST", headers: { "Content-Type": "application/json", "Accept-Language": lang }, body: "{}" })).json()) as any;
  const [en, jp] = [await read("en-US"), await read("ja")];
  assert.deepEqual([en.title, jp.title], ["予約を取り消す: “田中”", "「田中」の予約を取り消す"]);
  assert.deepEqual(jp.key, [{ label: "返金額", before: null, after: "11,000 円" }]);
  assert.equal(jp.sections[0].rows.some((r: any) => r.label === "返金額"), false, "what is shown large is not repeated");
  assert.equal(jp.stamps[0].label, "取消日時");
  const wrong = (await (await fetch(asked.url, { method: "POST", headers: { "Content-Type": "application/json", "Accept-Language": "en" }, body: JSON.stringify({ answer: "approve", passkey: { id: "x" } }) })).json()) as any;
  assert.deepEqual([wrong.error.code, wrong.error.text], ["unauthorized", "This device isn’t registered yet."]);
}));

test("the size of text on every page is the reader's: none is fixed in px", async () => {
  const files = ["src/person.ts", "web/card.js"].map((path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));
  for (const text of files) {
    // A field may have a floor: below 16px an iPhone zooms into it.
    const sizes = [...text.matchAll(/font(?:-size)?:([^;}`]+)/g)].map((m) => m[1]!).filter((size) => !size.includes("max(16px,var(--t))"));
    assert.ok(sizes.length > 2);
    assert.deepEqual(sizes.filter((size) => /\dpx/.test(size)), []);
    assert.match(text, /<meta name="text-scale" content="scale">/);
    assert.match(text, /@supports\(-webkit-touch-callout:default\)\{html\{font:-apple-system-body\}\}/);
  }
});

test("whoever runs Banto can change how the pages look, replace them, and answer from their own site", async () => {
  const dir = mkdtempSync(join(tmpdir(), "banto-pages-"));
  const local = openLocal(dir, true);
  const app = "https://app.example.com";
  const web = await serve(local, { every: 1e8, pages: { logo: { src: "https://example.com/logo.svg", alt: "Workspace" }, css: ":root{--main:#0a7}</style><script>", origins: [app] } });
  try {
    call(local.workspace, owner, "apply", { blueprint: preset("booking") });
    const page = await fetch(`${web.url}/ask/ask_1`, { headers: { "Accept-Language": "en" } });
    const html = await page.text();
    assert.match(html, /<img class="logo" src="https:&#47;|<img class="logo" src="https:\/\/example/);
    assert.ok(html.includes("--main:#0a7") && !html.includes("</style><script>"));
    assert.match(page.headers.get("Content-Security-Policy")!, /script-src 'self'; .*img-src https: data:/);
    assert.deepEqual(await (await fetch(`${web.url}/.well-known/webauthn`)).json(), { origins: [web.url, app] });

    const secret = localKeys(dir).owner;
    const send = async (path: string, body: unknown, origin = web.url) => {
      const res = await fetch(web.url + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(body) });
      return { allow: res.headers.get("Access-Control-Allow-Origin"), body: (await res.json()) as any };
    };
    const phone = device(web.url);
    await send("/join", { key: secret, passkey: phone.create((await send("/join", { key: secret })).body.challenge) });
    const session = (call(local.workspace, owner, "create", { collection: "sessions", data: { title: "陶芸", startsAt: "2099-01-01", capacity: 99, price: 5500 } }) as any).record.id;
    const id = (call(local.workspace, owner, "book", { session, name: "田中", seats: 2 }) as any).made.booking.id;
    const banto = { id: "banto", name: "番頭", role: "banto", kind: "agent" } as const;
    const asked = call(local.workspace, banto, "cancel_booking", { id, refund: 11000 }) as any;
    const from = async (site: string) => {
      const read = await send(`/ask/${asked.change}`, {}, site);
      return { read, done: await send(`/ask/${asked.change}`, { answer: "approve", passkey: phone.get(read.body.challenges.approve, undefined, site) }, site) };
    };
    const evil = await from("https://evil.example");
    assert.equal(evil.read.allow, null);
    assert.equal(evil.done.body.error.code, "unauthorized", "a signature made on a site that was not named is refused");
    const mine = await from(app);
    assert.equal(mine.read.allow, app);
    assert.equal(mine.done.body.state, "done");
  } finally {
    await web.stop();
    local.close();
    rmSync(dir, { recursive: true });
  }
});
