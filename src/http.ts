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

/** Where file contents live: a folder on Node, R2 on Cloudflare. */
export interface Blobs {
  put(id: string, body: Uint8Array, type: string): Promise<void>;
  get(id: string): Promise<ReadableStream | Uint8Array | null>;
  delete(id: string): Promise<void>;
}
export interface Backend {
  shop: Shop;
  blobs: Blobs | null;
  /** What visitors' writes are counted by. Only whoever runs it knows whether to trust a value set by a proxy. */
  origin?: string;
  /** A secret to open a new shop from afar, once. */
  setup?: string;
  /** How the pages people see look. The default is src/pages.ts. */
  pages?: Pages;
}

const JSON_MAX = 2 * 1024 * 1024;
const LOAD_MAX = 64 * 1024 * 1024;
const FILE_MAX = 20 * 1024 * 1024;
/** Operations that work with GET. None of them changes anything. */
const SAFE = new Set(["describe", "find", "get", "summarize", "asks", "journal", "blueprint", "members", "messages", "file_link"]);
/** Types a browser may open in place. HTML and SVG would run with the rights of the shop's pages. */
const INLINE = /^(image\/(png|jpeg|gif|webp|avif)|application\/pdf|audio\/|video\/|text\/plain)/;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Mcp-Method, Mcp-Name, MCP-Protocol-Version, Mcp-Session-Id",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id",
  "Access-Control-Max-Age": "86400",
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...CORS, ...headers },
  });

/** Counts while reading instead of trusting the declared length. */
async function readBody(request: Request, max: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    // Cutting off hides the reason from the sender. If it is only a little over, read to the end and throw it away.
    if (size > max * 4) {
      await reader.cancel();
      break;
    }
    if (size <= max) chunks.push(value);
  }
  if (size > max) fail("too_large", `At most ${Math.floor(max / 1024 / 1024)} MB`);
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body;
}

async function readJson(request: Request, max: number): Promise<unknown> {
  // Requiring application/json keeps out forms on other sites.
  if (!(request.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json"))
    fail("invalid", "Send it with Content-Type: application/json");
  const text = new TextDecoder().decode(await readBody(request, max));
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return fail("invalid", "The body is not valid JSON");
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
          return fail("invalid", `${key} must be JSON`);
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
      return json({ error: { code: "internal", message: "Something went wrong inside Banto" } }, 500);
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
  const lang = request.headers.get("Accept-Language");
  const visitor: Actor = { ...PUBLIC, ...(origin ? { origin } : {}), ...(lang ? { lang } : {}) };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (!CORE_PATH.test(path))
    for (const { plugin, config } of active(shop.plugins, shop.blueprint)) {
      const answer = await plugin.fetch?.({ config, blueprint: shop.blueprint, visit: (op, input) => call(shop, visitor, op, input) as Data }, request, url);
      if (answer) return apart(answer);
    }
  if (path === "/" && request.method === "GET")
    return new Response(`${shop.blueprint.name}\n\nThis is a Banto shop. It has no admin screen. Connect an AI and talk to it.\nMCP: ${url.origin}/mcp\n`, { headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" } });
  if (path === "/health") return json({ ok: true });

  const person = await handlePerson(shop, request, url, () => readJson(request, 64 * 1024), pages);
  if (person) return person;
  const oauth = await handleOauth(shop, request, url, pages);
  if (oauth) return oauth;

  const header = request.headers.get("Authorization");
  const key = header?.startsWith("Bearer ") ? header.slice(7).trim() : null;
  if (path === "/api/open" && request.method === "POST") {
    if (!setup || setup.length < 16 || !key || sha256(key) !== sha256(setup)) fail("unauthorized", "The setup secret is wrong");
    const { invite, ...keys } = shop.open();
    return json({ ...keys, join: `${url.origin}/join#${invite}` });
  }
  const known = key ? shop.authenticate(key) : null;
  if (known?.scope === "join") fail("forbidden", "This is an invitation. It only registers a device at /join");
  if (known) shop.base = url.origin;
  if (header && !known) fail("unauthorized", "Send it as Authorization: Bearer <key>");

  const upload = async (actor: Actor, name: string, type: string, read: () => Promise<Uint8Array>) => {
    if (!blobs) return fail("refused", "This shop has nowhere to keep files");
    // Permissions and limits first. Do not read a large body only to refuse it.
    shop.assertUpload(actor);
    const body = await read();
    const file = { id: newId("file"), name: name.replace(/[\u0000-\u001f\\/]/g, "_") || "file", type: /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type.toLowerCase() : "application/octet-stream", size: body.byteLength };
    await blobs.put(file.id, body, file.type);
    return shop.addFile(actor, file);
  };

  if (path === "/mcp") {
    if (request.method !== "POST") return json({ error: { code: "invalid", message: "Use POST" } }, 405, { Allow: "POST" });
    const from = request.headers.get("Origin");
    const local = (host: string) => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(host);
    if (from && local(url.hostname) && !(URL.canParse(from) && local(new URL(from).hostname))) return json({ error: { code: "forbidden", message: "This Origin is not allowed" } }, 403);
    if (!known) return fail("unauthorized", "A key is needed");
    const extras: Extras = {
      base: url.origin,
      languages: pages.languages,
      session: request.headers.get("Mcp-Session-Id"),
      ...(blobs ? {
        upload: (actor: Actor, input: Data) => {
          const { name, type, text, base64 } = input as Record<string, unknown>;
          if (typeof name !== "string" || typeof type !== "string" || (typeof text === "string") === (typeof base64 === "string"))
            return fail("invalid", "Send name and type, and either text or base64");
          return upload(actor, name, type, async () => new Uint8Array(typeof text === "string" ? Buffer.from(text) : Buffer.from(base64 as string, "base64")));
        },
      } : {}),
    };
    const reply = await handleMcp(shop, known.actor, await readJson(request, JSON_MAX), extras, (n) => request.headers.get(n));
    return reply.body ? json(reply.body, reply.status, reply.session ? { "Mcp-Session-Id": reply.session } : {}) : new Response(null, { status: reply.status, headers: CORS });
  }

  // Keys given through OAuth are for MCP only. They do not open the API, where they would act as the person.
  if (known && known.scope !== "all") fail("forbidden", "This key only works for MCP");
  const actor: Actor = known?.actor ?? visitor;
  const file = request.method === "GET" ? /^\/files\/([\w-]+)$/.exec(path) : null;
  const signed = file ? url.searchParams.get("sign") : null;
  if (!known && !signed && !shop.role(actor)) fail("unauthorized", "A key is needed", "Add Authorization: Bearer <key>.");

  if (path === "/api/files" && request.method === "POST")
    return json(await upload(actor, url.searchParams.get("name") ?? "file", request.headers.get("Content-Type") ?? "", () => readBody(request, FILE_MAX)));
  // Receiving files in a move: only for ids on record whose content is missing.
  const arriving = request.method === "PUT" ? /^\/api\/files\/([\w-]+)$/.exec(path)?.[1] : undefined;
  if (arriving) {
    const body = await readBody(request, FILE_MAX);
    const info = shop.awaits(actor, arriving, body.byteLength);
    if (!blobs) return fail("refused", "This shop has nowhere to keep files");
    const there = await blobs.get(info.id);
    if (there instanceof ReadableStream) await there.cancel();
    if (!there) await blobs.put(info.id, body, info.type);
    return json({ file: info, stored: !there });
  }
  if (file) {
    const info = signed ? shop.linkedFile(file[1]!, Number(url.searchParams.get("until")), signed) : shop.file(actor, file[1]!);
    const body = await blobs?.get(info.id);
    if (!body) return fail("not_found", "The content of the file is missing");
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
  if (!op) return fail("not_found", "There is nothing here", "Operations are at /api/<name>. GET /api/describe lists them.");
  if (request.method === "GET" && !SAFE.has(op)) return json({ error: { code: "invalid", message: "Use POST for this operation" } }, 405, { Allow: "POST" });
  if (request.method !== "GET" && request.method !== "POST") return json({ error: { code: "invalid", message: "Use GET or POST" } }, 405, { Allow: "GET, POST" });
  const input = request.method === "GET" ? fromQuery(shop, actor, op, url.searchParams) : await readJson(request, op === "load" ? LOAD_MAX : JSON_MAX);
  const result = (await callAndWait(shop, actor, op, input)) as Data;
  return json(linked(result, url.origin), result.asked ? 202 : 200, !known && request.method === "GET" ? { "Cache-Control": "public, max-age=15" } : {});
}

/** Sends queued messages and clears files that can go. Whoever runs the shop calls it regularly. */
export async function work({ shop, blobs }: Backend, secrets: Record<string, string | undefined>, send: typeof fetch = fetch) {
  shop.tick();
  await Promise.all(
    shop.dueMessages().map(async (message) => {
      let error: string | null = null;
      try {
        const url = message.url.startsWith("$") ? secrets[message.url.slice(1)] : message.url;
        if (!url) throw new Error(`The environment variable ${message.url.slice(1)} is not set`);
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
