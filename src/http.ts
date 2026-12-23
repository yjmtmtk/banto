import { BantoError, fail } from "./errors.ts";
import { newId, sha256 } from "./ids.ts";
import { type Extras, handleMcp } from "./mcp.ts";
import { handleOauth } from "./oauth.ts";
import { available, call, callAndWait, linked } from "./ops.ts";
import { handlePerson } from "./person.ts";
import { PAGES, type Pages } from "./pages.ts";
import { active, apart, CORE_PATH } from "./plugin.ts";
import { PUBLIC, type Shop } from "./shop.ts";
import type { Actor, Data } from "./types.ts";

/** ファイルの中身の置き場所。Node ではフォルダ、Cloudflare では R2。 */
export interface Blobs {
  put(id: string, body: Uint8Array, type: string): Promise<void>;
  get(id: string): Promise<ReadableStream | Uint8Array | null>;
  delete(id: string): Promise<void>;
}
export interface Backend {
  shop: Shop;
  blobs: Blobs | null;
  /** 訪問者の書き込みを数える単位。前段のプロキシが付けた値を信じてよいかは、動かす側が知っている。 */
  origin?: string;
  /** まだ開いていない店を、離れた場所から 1 度だけ開くための合言葉。 */
  setup?: string;
  /** How the pages people see look. The default is src/pages.ts. */
  pages?: Pages;
}

const JSON_MAX = 2 * 1024 * 1024;
const LOAD_MAX = 64 * 1024 * 1024;
const FILE_MAX = 20 * 1024 * 1024;
/** GET で呼べる操作。どれも何も変えない。 */
const SAFE = new Set(["describe", "find", "get", "summarize", "asks", "journal", "blueprint", "members", "messages", "file_link"]);
/** ブラウザがその場で開いてよい種類。HTML や SVG は、店のページの権限で動いてしまうので開かせない。 */
const INLINE = /^(image\/(png|jpeg|gif|webp|avif)|application\/pdf|audio\/|video\/|text\/plain)/;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Mcp-Method, Mcp-Name, MCP-Protocol-Version",
  "Access-Control-Expose-Headers": "WWW-Authenticate",
  "Access-Control-Max-Age": "86400",
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...CORS, ...headers },
  });

/** 宣言された長さを信じずに、読みながら数える。 */
async function readBody(request: Request, max: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    // 途中で切ると、送っている側には断った理由が届かない。少し多いだけなら、捨てながら最後まで受け取る。
    if (size > max * 4) {
      await reader.cancel();
      break;
    }
    if (size <= max) chunks.push(value);
  }
  if (size > max) fail("too_large", `${Math.floor(max / 1024 / 1024)} MB までです`);
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body;
}

async function readJson(request: Request, max: number): Promise<unknown> {
  // application/json を求めると、他のサイトのフォームからは送れなくなる。
  if (!(request.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json"))
    fail("invalid", "Content-Type: application/json で送ってください");
  const text = new TextDecoder().decode(await readBody(request, max));
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return fail("invalid", "本文が JSON として読めません");
  }
}

function fromQuery(shop: Shop, actor: Actor, name: string, query: URLSearchParams): Data {
  const schemas = available(shop, actor).find((o) => o.name === name)?.input ?? {};
  return Object.fromEntries(
    [...query].map(([key, value]) => {
      const type = schemas[key]?.type;
      if (type === "integer") return [key, Number(value)];
      if (type === "boolean") return [key, value === "true" || value === "1"];
      if (type === "array") return [key, value.split(",").map((v) => v.trim()).filter(Boolean)];
      if (type === "object") {
        try {
          return [key, JSON.parse(value)];
        } catch {
          return fail("invalid", `${key} は JSON で書いてください`);
        }
      }
      return [key, value];
    }),
  );
}

export async function handle(request: Request, backend: Backend): Promise<Response> {
  const url = new URL(request.url);
  try {
    return await route(request, url, backend);
  } catch (e) {
    if (!(e instanceof BantoError)) {
      console.error(e);
      return json({ error: { code: "internal", message: "番頭の中で問題が起きました" } }, 500);
    }
    const wait = e.code === "too_many" ? /\d+/.exec(e.hint ?? "")?.[0] : undefined;
    return json(e.toJSON(), e.status, {
      ...(e.code === "unauthorized" ? { "WWW-Authenticate": `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource"` } : {}),
      ...(wait ? { "Retry-After": wait } : {}),
    });
  }
}

async function route(request: Request, url: URL, { shop, blobs, origin, setup, pages = PAGES }: Backend): Promise<Response> {
  const path = url.pathname;
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (!CORE_PATH.test(path))
    for (const { plugin, config } of active(shop.plugins, shop.blueprint)) {
      const answer = await plugin.fetch?.({ config, blueprint: shop.blueprint, visit: (op, input) => call(shop, { ...PUBLIC, ...(origin ? { origin } : {}) }, op, input) as Data }, request, url);
      if (answer) return apart(answer);
    }
  if (path === "/" && request.method === "GET")
    return new Response(`${shop.blueprint.name}\n\nここは Banto（番頭）の店です。管理画面はありません。AI からつないで、会話で使います。\nMCP: ${url.origin}/mcp\n`, { headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" } });
  if (path === "/health") return json({ ok: true });

  const person = await handlePerson(shop, request, url, () => readJson(request, 64 * 1024), pages);
  if (person) return person;
  const oauth = await handleOauth(shop, request, url, pages);
  if (oauth) return oauth;

  const header = request.headers.get("Authorization");
  const key = header?.startsWith("Bearer ") ? header.slice(7).trim() : null;
  if (path === "/api/open" && request.method === "POST") {
    if (!setup || setup.length < 16 || !key || sha256(key) !== sha256(setup)) fail("unauthorized", "合言葉が違います");
    const { invite, ...keys } = shop.open();
    return json({ ...keys, join: `${url.origin}/join#${invite}` });
  }
  const known = key ? shop.authenticate(key) : null;
  if (known?.scope === "join") fail("forbidden", "これは招待です。/join で端末を登録するためにだけ使えます");
  if (known) shop.base = url.origin;
  if (header && !known) fail("unauthorized", "Authorization: Bearer <鍵> の形で送ってください");

  const upload = async (actor: Actor, name: string, type: string, read: () => Promise<Uint8Array>) => {
    if (!blobs) return fail("refused", "この店には、ファイルの置き場所が用意されていません");
    // 権限と回数を先に見る。断る相手の大きな本文は、読まない。
    shop.assertUpload(actor);
    const body = await read();
    const file = { id: newId("file"), name: name.replace(/[\u0000-\u001f\\/]/g, "_") || "file", type: /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type.toLowerCase() : "application/octet-stream", size: body.byteLength };
    await blobs.put(file.id, body, file.type);
    return shop.addFile(actor, file);
  };

  if (path === "/mcp") {
    if (request.method !== "POST") return json({ error: { code: "invalid", message: "POST で送ってください" } }, 405, { Allow: "POST" });
    const from = request.headers.get("Origin");
    const local = (host: string) => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(host);
    if (from && local(url.hostname) && !(URL.canParse(from) && local(new URL(from).hostname))) return json({ error: { code: "forbidden", message: "この Origin からは使えません" } }, 403);
    if (!known) return fail("unauthorized", "鍵が必要です");
    const extras: Extras = {
      base: url.origin,
      languages: pages.languages,
      ...(blobs ? {
        upload: (actor: Actor, input: Data) => {
          const { name, type, text, base64 } = input as Record<string, unknown>;
          if (typeof name !== "string" || typeof type !== "string" || (typeof text === "string") === (typeof base64 === "string"))
            return fail("invalid", "name と type、それに text か base64 のどちらか 1 つが必要です");
          return upload(actor, name, type, async () => new Uint8Array(typeof text === "string" ? Buffer.from(text) : Buffer.from(base64 as string, "base64")));
        },
      } : {}),
    };
    const reply = await handleMcp(shop, known.actor, await readJson(request, JSON_MAX), extras, (n) => request.headers.get(n));
    return reply.body ? json(reply.body, reply.status) : new Response(null, { status: reply.status, headers: CORS });
  }

  // OAuth で渡した鍵は AI の窓口専用。人として振る舞える API には入れない。
  if (known && known.scope !== "all") fail("forbidden", "この鍵は MCP 専用です");
  const actor: Actor = known?.actor ?? { ...PUBLIC, ...(origin ? { origin } : {}) };
  const file = request.method === "GET" ? /^\/files\/([\w-]+)$/.exec(path) : null;
  const signed = file ? url.searchParams.get("sign") : null;
  if (!known && !signed && !shop.role(actor)) fail("unauthorized", "鍵が必要です", "Authorization: Bearer <鍵> を付けてください。");

  if (path === "/api/files" && request.method === "POST")
    return json(await upload(actor, url.searchParams.get("name") ?? "file", request.headers.get("Content-Type") ?? "", () => readBody(request, FILE_MAX)));
  // 引っ越しの受け取り。台帳にある番号に、まだない中身だけを入れられる。
  const arriving = request.method === "PUT" ? /^\/api\/files\/([\w-]+)$/.exec(path)?.[1] : undefined;
  if (arriving) {
    const body = await readBody(request, FILE_MAX);
    const info = shop.awaits(actor, arriving, body.byteLength);
    if (!blobs) return fail("refused", "この店には、ファイルの置き場所が用意されていません");
    const there = await blobs.get(info.id);
    if (there instanceof ReadableStream) await there.cancel();
    if (!there) await blobs.put(info.id, body, info.type);
    return json({ file: info, stored: !there });
  }
  if (file) {
    const info = signed ? shop.linkedFile(file[1]!, Number(url.searchParams.get("until")), signed) : shop.file(actor, file[1]!);
    const body = await blobs?.get(info.id);
    if (!body) return fail("not_found", "ファイルの中身が見つかりません");
    return new Response(body as BodyInit, {
      headers: {
        "Content-Type": info.type, "Content-Length": String(info.size), "X-Content-Type-Options": "nosniff",
        "Content-Disposition": `${INLINE.test(info.type) ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(info.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
        "Content-Security-Policy": "default-src 'none'; sandbox", "Cache-Control": known || signed ? "private, no-store" : "public, max-age=60",
        "Cross-Origin-Resource-Policy": "cross-origin", ...CORS,
      },
    });
  }

  const op = /^\/api\/([a-z][a-z0-9_]*)$/.exec(path)?.[1];
  if (!op) return fail("not_found", "この場所には何もありません", "操作は /api/<操作の名前> です。GET /api/describe で一覧を見られます。");
  if (request.method === "GET" && !SAFE.has(op)) return json({ error: { code: "invalid", message: "この操作は POST で送ってください" } }, 405, { Allow: "POST" });
  if (request.method !== "GET" && request.method !== "POST") return json({ error: { code: "invalid", message: "GET か POST で送ってください" } }, 405, { Allow: "GET, POST" });
  const input = request.method === "GET" ? fromQuery(shop, actor, op, url.searchParams) : await readJson(request, op === "load" ? LOAD_MAX : JSON_MAX);
  const result = (await callAndWait(shop, actor, op, input)) as Data;
  return json(linked(result, url.origin), result.asked ? 202 : 200, !known && request.method === "GET" ? { "Cache-Control": "public, max-age=15" } : {});
}

/** 溜まった通知を送り、消してよいファイルを片付ける。動かす側が、定期的に呼ぶ。 */
export async function work({ shop, blobs }: Backend, secrets: Record<string, string | undefined>, send: typeof fetch = fetch) {
  shop.tick();
  await Promise.all(
    shop.dueMessages().map(async (message) => {
      let error: string | null = null;
      try {
        const url = message.url.startsWith("$") ? secrets[message.url.slice(1)] : message.url;
        if (!url) throw new Error(`環境変数 ${message.url.slice(1)} がありません`);
        const at = Math.floor(Date.now() / 1000);
        const response = await send(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Banto-Message": message.id, "Banto-Signature": `t=${at},v1=${await sign(shop.hookSecret, `${at}.${message.body}`)}` },
          body: message.body,
          redirect: "manual",
          signal: AbortSignal.timeout(10_000),
        });
        await response.body?.cancel();
        if (response.status >= 300) error = `HTTP ${response.status}`;
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
      }
      shop.settleMessage(message.id, message.attempts, error);
    }),
  );
  for (const id of shop.goneFiles()) {
    await blobs?.delete(id);
    shop.forgetFile(id);
  }
}

async function sign(secret: string, text: string) {
  const bytes = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", bytes.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Buffer.from(await crypto.subtle.sign("HMAC", key, bytes.encode(text))).toString("hex");
}
