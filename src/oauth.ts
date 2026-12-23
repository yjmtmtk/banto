import { createHash } from "node:crypto";
import { newSecret, sha256 } from "./ids.ts";
import { challenge as prove, escape, page, proven } from "./person.ts";
import { lasting, voice } from "./messages.ts";
import type { Pages } from "./pages.ts";
import type { Shop } from "./shop.ts";
import type { Data } from "./types.ts";

/**
 * The entrance for AIs whose settings take no key, such as claude.ai and ChatGPT.
 * The person proves who they are, with Face ID or, before any device is registered, their key. The AI gets a key of its own that expires and only works for MCP.
 */
const CODE_MS = 5 * 60_000;
const CLIENT_MS = 365 * 86_400_000;
const KEY_DAYS = 90;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" },
  });
const problem = (error: string, description: string, status = 400) => json({ error, error_description: description }, status);

const loopback = (url: URL) => url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
function redirectable(uri: unknown): uri is string {
  if (typeof uri !== "string" || uri.length > 500 || !URL.canParse(uri)) return false;
  const url = new URL(uri);
  if (url.hash || url.username) return false;
  // Desktop apps use schemes of their own, such as cursor://. Only the ones that run inside a page are refused.
  return url.protocol === "https:" || loopback(url) || (/^[a-z][a-z0-9+.-]+:$/.test(url.protocol) && !/^(http|javascript|data|vbscript|file|blob|about):$/.test(url.protocol));
}
/** Desktop apps listen on a different port every time (RFC 8252). */
function matches(registered: string, asked: string) {
  if (registered === asked) return true;
  const a = new URL(registered);
  const b = new URL(asked);
  return loopback(a) && loopback(b) && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search;
}

const put = (shop: Shop, kind: string, secret: string, body: Data, ms: number) =>
  shop.db.all("INSERT INTO oauth(id,kind,body,expires_at) VALUES(?,?,?,?)", sha256(secret), kind, JSON.stringify(body), new Date(Date.now() + ms).toISOString());
function read(shop: Shop, kind: string, secret: string): Data | null {
  const row = shop.db.all("SELECT body FROM oauth WHERE id = ? AND kind = ? AND expires_at > ?", sha256(secret), kind, new Date().toISOString())[0];
  return row ? (JSON.parse(String(row.body)) as Data) : null;
}

export async function handleOauth(shop: Shop, request: Request, url: URL, pages: Pages): Promise<Response | null> {
  const issuer = url.origin;
  const path = url.pathname;
  if (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp")
    return json({ resource: `${issuer}/mcp`, authorization_servers: [issuer], bearer_methods_supported: ["header"], resource_name: shop.blueprint.name });
  if (path === "/.well-known/oauth-authorization-server")
    return json({
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      authorization_response_iss_parameter_supported: true,
    });

  if (path === "/oauth/register" && request.method === "POST") {
    const body = (await request.json().catch(() => null)) as Data | null;
    const uris = body?.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every(redirectable))
      return problem("invalid_redirect_uri", "redirect_uris must be https, loopback http, or an app scheme");
    const count = Number(shop.db.all("SELECT count(*) n FROM oauth WHERE kind = 'client'")[0]!.n);
    if (count > 5000) return problem("temporarily_unavailable", "too many clients", 503);
    const id = newSecret("client");
    const name = typeof body?.client_name === "string" ? body.client_name.slice(0, 80) : "Unnamed app";
    put(shop, "client", id, { name, uris }, CLIENT_MS);
    return json({ client_id: id, client_name: name, redirect_uris: uris, token_endpoint_auth_method: "none", grant_types: ["authorization_code"], response_types: ["code"] }, 201);
  }

  if (path === "/oauth/authorize" && (request.method === "GET" || request.method === "POST")) {
    const form = request.method === "POST" ? new URLSearchParams(await request.text()) : url.searchParams;
    const accept = request.headers.get("Accept-Language");
    const speak = voice(accept, pages.languages);
    const t = (...args: Parameters<typeof speak.t>) => escape(speak.t(...args));
    const wrong = (why: "connectUnknown" | "connectMethod") => page(speak.t("connectBad"), `<h1>${t("connectBad")}</h1><p>${t(why)}</p>`, { status: 400, speak, pages });
    const clientId = form.get("client_id") ?? "";
    const redirect = form.get("redirect_uri") ?? "";
    const client = read(shop, "client", clientId);
    // Send nothing to an address until it has been checked.
    if (!client || !redirectable(redirect) || !(client.uris as string[]).some((u) => matches(u, redirect)))
      return wrong("connectUnknown");
    const challenge = form.get("code_challenge") ?? "";
    if (form.get("response_type") !== "code" || form.get("code_challenge_method") !== "S256" || !/^[\w-]{43}$/.test(challenge))
      return wrong("connectMethod");
    const back = (values: Record<string, string>) => {
      const to = new URL(redirect);
      for (const [k, v] of Object.entries({ ...values, iss: issuer })) to.searchParams.set(k, v);
      if (form.get("state")) to.searchParams.set("state", form.get("state")!);
      return new Response(null, { status: 303, headers: { Location: to.href, "Cache-Control": "no-store" } });
    };
    let notice = "";
    const device = shop.hasPasskeys(url.hostname);
    if (request.method === "POST") {
      if (form.get("decision") === "no") return back({ error: "access_denied" });
      try {
        const passkey = form.get("passkey");
        const { actor, scope } = passkey ? { actor: proven(shop, url, `connect:${challenge}`, JSON.parse(passkey)), scope: "all" } : shop.authenticate((form.get("key") ?? "").trim());
        if (scope !== "all") throw new Error("scope");
        shop.speaks(actor.id, accept);
        const code = newSecret("code");
        put(shop, "code", code, { member: actor.id, proven: !!passkey, client: clientId, name: client.name, redirect, challenge }, CODE_MS);
        return back({ code });
      } catch {
        notice = t("connectFailed");
      }
    }
    const keep = ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state"]
      .map((n) => (form.get(n) === null ? "" : `<input type="hidden" name="${n}" value="${escape(form.get(n)!)}">`)).join("");
    const days = lasting(`${KEY_DAYS}d`, speak);
    return page(
      speak.t("connectTitle"),
      `<h1>${t("connectTitle")}</h1><p>${t("connectAsk", { app: String(client.name), shop: shop.blueprint.name })}</p>
       <p class="sub">${t("connectBack", { host: new URL(redirect).host || new URL(redirect).protocol })}</p>
       <ul><li>${t("connectRole")}</li><li>${t("connectNoApprove")}</li>${device && shop.sessionMs ? `<li>${t("connectSession", { time: lasting(shop.sessionText, speak) })}</li>` : ""}<li>${t("connectDays", { days })}</li></ul>
       <p class="bad" role="alert">${notice}</p><form method="post" action="/oauth/authorize">${keep}<input type="hidden" name="passkey"><input type="hidden" name="decision" value="yes">
       ${device ? `<div class="row"><button type="button" class="go" data-prove="${prove(shop, `connect:${challenge}`)}">${t("connectProve")}</button></div><details><summary>${t("connectKey")}</summary>` : ""}
       <label>${t("connectKeyLabel")}<input name="key" type="password" autocomplete="off" placeholder="bnt_…"></label>
       <div class="row"><button${device ? "" : ' class="go"'}>${t("connectKey")}</button></div>${device ? "</details>" : ""}</form>`,
      { name: "connect", target: new URL(redirect), speak, pages },
    );
  }

  if (path === "/oauth/token" && request.method === "POST") {
    const form = new URLSearchParams(await request.text());
    if (form.get("grant_type") !== "authorization_code") return problem("unsupported_grant_type", "authorization_code only");
    const secret = form.get("code") ?? "";
    // Reading a code deletes it. It never works twice, whether or not it succeeds.
    const code = shop.db.tx(() => {
      const found = read(shop, "code", secret);
      shop.db.all("DELETE FROM oauth WHERE id = ? AND kind = 'code'", sha256(secret));
      return found;
    });
    const verifier = form.get("code_verifier") ?? "";
    if (!code || code.client !== form.get("client_id") || code.redirect !== form.get("redirect_uri") ||
      createHash("sha256").update(verifier).digest("base64url") !== code.challenge)
      return problem("invalid_grant", "the code is not valid");
    if (!shop.member(String(code.member))) return problem("invalid_grant", "the member is gone");
    const { id, key } = shop.newKey(String(code.member), `${String(code.name)} (MCP)`, "mcp", KEY_DAYS);
    // A device check while connecting counts as the one at the start of the work.
    if (code.proven) shop.startSession(shop.member(String(code.member))!, id, String(code.member));
    return json({ access_token: key, token_type: "Bearer", expires_in: KEY_DAYS * 86_400 });
  }
  return null;
}
