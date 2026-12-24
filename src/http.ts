import { BantoError, fail } from "./errors.ts";
import { spoken, voice } from "./messages.ts";
import { handleFiles, keep, tidy } from "./files.ts";
import { runImports } from "./imports.ts";
import { contentOf, genuine, wayOf } from "./inbox.ts";
import { sha256 } from "./ids.ts";
import { asAgent, type Extras, handleMcp } from "./mcp.ts";
import { handleOauth } from "./oauth.ts";
import { available, call, callAndWait, DEEP, deeper, linked, SAFE } from "./ops.ts";
import { handlePerson } from "./person.ts";
import { push } from "./push.ts";
import { PAGES, type Pages } from "./pages.ts";
import { handlePreview } from "./preview.ts";
import { handleDashboard } from "./dashboard.ts";
import { active, apart, CORE_PATH } from "./plugin.ts";
import { PUBLIC } from "./actors.ts";
import type { Workspace } from "./workspace.ts";
import { type Blobs, OWN } from "./store.ts";
import type { Actor, Data } from "./types.ts";
import { FORMAT, VERSION } from "./version.ts";

export interface Backend {
  workspace: Workspace;
  /** Where new files go. */
  blobs: Blobs | null;
  /** Other stores that still hold files. Their files move to blobs, bit by bit. */
  others?: Blobs[];
  /** What is wrong with the settings of the store. */
  problem?: string;
  /** What visitors' writes are counted by. Only whoever runs it knows whether to trust a value set by a proxy. */
  origin?: string;
  /** A secret to open a new workspace from afar, once. */
  setup?: string;
  /** A secret whoever runs the server sets when the owner lost every device and key. It registers one device at /join, once. */
  recover?: string;
  /** Environment variables, for the secrets that services sign with. */
  secrets?: Record<string, string | undefined>;
  /** How the pages people see look. The default is src/pages.ts. */
  pages?: Pages;
}

const JSON_MAX = 2 * 1024 * 1024;
const LOAD_MAX = 64 * 1024 * 1024;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Mcp-Method, Mcp-Name, MCP-Protocol-Version, Mcp-Session-Id, Range, If-Range",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id, Accept-Ranges, Content-Range, Content-Length, ETag",
  "Access-Control-Max-Age": "86400",
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Banto-Version": VERSION, ...CORS, ...headers },
  });

/** Counts while reading instead of trusting the declared length. */
export async function readBody(request: Request, max: number): Promise<Uint8Array> {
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
  if (size > max) fail("too_large", `At most ${max < 1024 * 1024 ? `${Math.floor(max / 1024)} KB` : `${Math.floor(max / 1024 / 1024)} MB`}`);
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

function fromQuery(workspace: Workspace, actor: Actor, name: string, query: URLSearchParams): Data {
  const schemas = available(workspace, actor).find((o) => o.name === name)?.input ?? {};
  return Object.fromEntries(
    [...query].map(([key, value]) => {
      const type = schemas[key]?.type;
      if (type === "integer" || type === "number") return [key, Number(value)];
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
    if (!(e instanceof BantoError)) console.error(e);
    return refusal(e instanceof BantoError ? e : new BantoError("internal", "Something went wrong inside Banto"));
  }

  function refusal(e: BantoError) {
    // Browsers say which language somebody reads. For them there is a text to show beside what programs read.
    const lang = request.headers.get("Accept-Language");
    const wait = e.code === "too_many" ? /\d+/.exec(e.hint ?? "")?.[0] : undefined;
    return json(lang && lang !== "*" ? spoken(e, voice(lang, backend.pages?.languages)) : e.toJSON(), e.status, {
      ...(e.code === "unauthorized" ? { "WWW-Authenticate": `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource"` } : {}),
      ...(wait ? { "Retry-After": wait } : {}),
    });
  }
}

/** Until a new store has passed its check, files go on to the place the platform gives. */
function settled(backend: Backend): Backend {
  const { workspace, blobs, others = [] } = backend;
  const own = others.find((b) => b.name === OWN);
  return blobs && own && workspace.shelf.unproven === blobs.name ? { ...backend, blobs: own, others: [blobs, ...others.filter((b) => b !== own)] } : backend;
}

async function route(request: Request, url: URL, given: Backend): Promise<Response> {
  const backend = settled(given);
  const { workspace, blobs, origin, setup, recover, pages = PAGES } = backend;
  const path = url.pathname;
  workspace.shelf.places = [blobs, ...(backend.others ?? [])].filter((b) => b !== null);
  const lang = request.headers.get("Accept-Language");
  const visitor: Actor = { ...PUBLIC, visit: { seconds: 0 }, ...(origin ? { origin } : {}), ...(lang ? { lang } : {}) };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  // A page of a site may have this address too. Only what is sent goes to the inbox.
  if (request.method === "POST" && path.startsWith("/inbox/")) return receive(request, path.slice(7), backend);
  if (!CORE_PATH.test(path))
    for (const { plugin, config } of active(workspace.plugins, workspace.blueprint)) {
      const answer = await plugin.fetch?.({ config, blueprint: workspace.blueprint, visit: (op, input) => call(workspace, visitor, op, input) as Data, former: (...of) => workspace.former(visitor, ...of) }, request, url);
      if (answer) return apart(answer);
    }
  if (path === "/" && request.method === "GET")
    return new Response(`${workspace.blueprint.name}\n\nThis is a Banto workspace. It has no admin screen. Connect an AI and talk to it.\nMCP: ${url.origin}/mcp\n`, { headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" } });
  // Whoever sets the workspace up can see here whether their file store works. Nothing about it that is secret.
  if (path === "/health") return json({ ok: true, version: VERSION, format: FORMAT, ...(workspace.shelf.unproven || workspace.shelf.problem ? { files: workspace.shelf.problem ?? "checking the store" } : {}) });
  const preview = await handlePreview(request, url, backend, visitor, () => readJson(request, JSON_MAX), json);
  if (preview) return preview;

  const person = await handlePerson(workspace, request, url, () => readJson(request, 64 * 1024), pages, recover);
  if (person) return person;
  const dashboard = await handleDashboard(workspace, request, url, () => readJson(request, JSON_MAX), pages);
  if (dashboard) return dashboard;
  const oauth = await handleOauth(workspace, request, url, pages, origin);
  if (oauth) return oauth;

  const header = request.headers.get("Authorization");
  const key = header?.startsWith("Bearer ") ? header.slice(7).trim() : null;
  if (path === "/api/open" && request.method === "POST") {
    if (!setup || setup.length < 16 || !key || sha256(key) !== sha256(setup)) fail("unauthorized", "The setup secret is wrong");
    const { invite, ...keys } = workspace.people.open();
    workspace.base = url.origin;
    return json({ ...keys, join: `${url.origin}/join#${invite}` });
  }
  const files = (actor: Actor, open: boolean) => handleFiles(request, url, backend, actor, () => readJson(request, 64 * 1024), json, open);
  // A link for sending files opens nothing else.
  if (key?.startsWith("up_")) {
    const actor = workspace.shelf.uploader(key);
    if (path === "/api/uploads" && request.method === "GET") return json({ workspace: workspace.blueprint.name, max: workspace.shelf.uploadMax(actor) });
    return (/^\/api\/(files$|uploads(\/|$))/.test(path) ? await files(actor, false) : null) ?? fail("forbidden", "This link is only for sending files");
  }
  const known = key ? workspace.people.authenticate(key) : null;
  if (known?.scope === "join") fail("forbidden", "This is an invitation. It only registers a device at /join");
  if (known?.scope === "dashboard") fail("forbidden", "This only opens the dashboard");
  // On one's own computer the address is whatever the caller wrote. Links in messages to others go by those who run the workspace.
  if (known && ["owner", "banto"].includes(known.actor.role)) workspace.base = url.origin;
  if (header && !known) fail("unauthorized", "Send it as Authorization: Bearer <key>");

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
          const body = new Uint8Array(typeof text === "string" ? Buffer.from(text) : Buffer.from(base64 as string, "base64"));
          return keep(workspace, blobs, actor, name, type, body, body.byteLength);
        },
      } : {}),
    };
    const reply = await handleMcp(workspace, known.actor, await readJson(request, JSON_MAX), extras, (n) => request.headers.get(n));
    return reply.body ? json(reply.body, reply.status, reply.session ? { "Mcp-Session-Id": reply.session } : {}) : new Response(null, { status: reply.status, headers: CORS });
  }

  // Keys given through OAuth are for MCP only. They do not open the API, where they would act as the person. The one of the command line acts as an AI there too.
  if (known && !["all", "cli"].includes(known.scope)) fail("forbidden", "This key only works for MCP");
  const actor: Actor = known ? (known.scope === "cli" ? asAgent(known.actor) : known.actor) : visitor;
  const signed = (path.startsWith("/files/") && url.searchParams.has("sign")) || path.startsWith("/files/csv/");
  if (!known && !signed && !workspace.role(actor)) fail("unauthorized", "A key is needed", "Add Authorization: Bearer <key>.");
  if (/^\/(api\/)?(files|uploads)(\/|$)/.test(path) && !(path === "/api/files" && request.method === "GET")) {
    const answer = await files(actor, !known);
    if (answer) {
      for (const [name, value] of Object.entries(CORS)) if (!answer.headers.has(name)) answer.headers.set(name, value);
      return answer;
    }
  }

  const op = /^\/api\/([a-z][a-z0-9_]*)$/.exec(path)?.[1];
  if (!op) return fail("not_found", "There is nothing here", "Operations are at /api/<name>. GET /api/describe lists them.");
  if (request.method === "GET" && !SAFE.has(op)) return json({ error: { code: "invalid", message: "Use POST for this operation" } }, 405, { Allow: "POST" });
  if (request.method !== "GET" && request.method !== "POST") return json({ error: { code: "invalid", message: "Use GET or POST" } }, 405, { Allow: "GET, POST" });
  const large = op === "load" && available(workspace, actor).some((o) => o.name === op);
  const input = request.method === "GET" ? fromQuery(workspace, actor, op, url.searchParams) : await readJson(request, large ? LOAD_MAX : JSON_MAX);
  const result = (await callAndWait(workspace, actor, op, input)) as Data;
  return json(!known && result.asked ? result : linked(result, url.origin), result.asked ? 202 : 200, !known && request.method === "GET" ? { "Cache-Control": "public, max-age=15" } : {});
}

/** A notice from another service. It says to the sender only what the sender needs. */
async function receive(request: Request, name: string, { workspace, secrets = {} }: Backend): Promise<Response> {
  const all = workspace.blueprint.inbox ?? {};
  const inbox = Object.hasOwn(all, name) ? all[name]! : fail("not_found", "There is nothing here");
  const body = await readBody(request, JSON_MAX);
  const secret = secrets[inbox.secret.slice(1)];
  if (!secret) return json({ error: { code: "refused", message: "This inbox is not ready yet: its secret is not set" } }, 503);
  const way = wayOf(inbox);
  const mark = genuine(way, secret, request.headers, body, workspace.time());
  if (!mark) {
    workspace.post.turnedAway.set(name, { at: workspace.time().toISOString(), because: request.headers.has(way.header) ? "The signature was not right, or too old" : `The header ${way.header} was not there` });
    return json({ error: { code: "unauthorized", message: "The signature is not right, or too old" } }, 401);
  }
  const sent = contentOf(request.headers.get("Content-Type") ?? "", body);
  if (deeper(sent, DEEP)) return fail("invalid", `What was sent is nested more than ${DEEP} levels deep`);
  // Slack asks once whether the address is ours.
  if (inbox.verify === "slack" && sent.type === "url_verification") return json({ challenge: sent.challenge });
  return json(workspace.post.receive(name, sent, mark));
}

/** Why a message was not sent, in words of our own. */
class Unsent extends Error {}

/** Sends queued messages and clears files that can go. Whoever runs the workspace calls it regularly. */
export async function work(backend: Backend, secrets: Record<string, string | undefined>, send: typeof fetch = fetch) {
  const { workspace } = backend;
  workspace.tick();
  const twins = new Map<string, number>();
  await Promise.all(
    workspace.post.due().map(async (message) => {
      let error: string | null = null;
      let gone = false;
      const notice = message.url.startsWith("push:");
      try {
        if (notice) {
          const to = workspace.phones.toDevice(message);
          if (!to) return workspace.phones.dropMessage(message.id);
          ({ error, gone = false } = await push(workspace, to.device, to.message, send));
          return workspace.phones.settleNotice(message, error, gone);
        }
        const url = message.url.startsWith("$") ? secrets[message.url.slice(1)] : message.url;
        if (!url) throw new Unsent(`The environment variable ${message.url.slice(1)} is not set`);
        if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) throw new Unsent("The address is not an http(s) URL");
        // The same words twice at once get different times, and so different signatures. Otherwise the second would look like a copy.
        const words = `${message.hook} ${message.body}`;
        const before = twins.get(words) ?? 0;
        twins.set(words, before + 1);
        const at = Math.floor(Date.now() / 1000) - before;
        const response = await send(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Banto-Message": message.id, "Banto-Signature": `t=${at},v1=${await sign(workspace.post.secretOf(message.hook), `${at}.${message.body}`)}` },
          body: message.body,
          redirect: "manual",
          signal: AbortSignal.timeout(10_000),
        });
        await response.body?.cancel();
        if (response.status >= 300) error = `HTTP ${response.status}`;
      } catch (e) {
        // The text of other errors can hold the address, and with it a secret.
        error = e instanceof Unsent ? e.message : e instanceof Error && e.name === "TimeoutError" ? "No answer within 10 seconds" : "Could not connect";
      }
      if (notice) workspace.phones.settleNotice(message, error, gone);
      else workspace.post.settle(message.id, message.attempts, error);
    }),
  );
  await runImports(workspace);
  workspace.busy ||= workspace.imports.next() !== null;
  await tidy(backend);
}

async function sign(secret: string, text: string) {
  const bytes = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", bytes.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Buffer.from(await crypto.subtle.sign("HMAC", key, bytes.encode(text))).toString("hex");
}
