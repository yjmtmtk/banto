import { createHash } from "node:crypto";
import { newCode, newSecret, sha256 } from "./ids.ts";
import { challenge as prove, escape, page, proven } from "./person.ts";
import { lasting, type Voice, voice } from "./messages.ts";
import type { Pages } from "./pages.ts";
import type { Shop } from "./shop.ts";
import type { Actor, Data } from "./types.ts";

/**
 * The entrance for AIs whose settings take no key, such as claude.ai and ChatGPT.
 * The person proves who they are, with Face ID or, before any device is registered, their key. The AI gets a key of its own that expires and only works for MCP.
 *
 * The command line comes in here too, by the device flow (RFC 8628): it shows a link, and the person may open it on any device, such as the phone
 * that is registered. Its key also works for the API, but everywhere as an AI, and it never answers confirmations.
 */
const CODE_MS = 5 * 60_000;
const CLIENT_MS = 365 * 86_400_000;
const DEVICE_MS = 10 * 60_000;
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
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

const said = (speak: Voice) => (...args: Parameters<Voice["t"]>) => escape(speak.t(...args));

/** The button to decline comes after the hidden answer of the form. */
const refuses = (form: URLSearchParams) => form.getAll("decision").at(-1) === "no";

/** Who answered the page: a registered device, or a person's own key. */
function whose(shop: Shop, url: URL, form: URLSearchParams, purpose: string, accept: string | null): { actor: Actor; passkey: boolean } {
  const passkey = form.get("passkey");
  const { actor, scope } = passkey ? { actor: proven(shop, url, purpose, JSON.parse(passkey)), scope: "all" } : shop.authenticate((form.get("key") ?? "").trim());
  if (scope !== "all") throw new Error("scope");
  shop.speaks(actor.id, accept);
  return { actor, passkey: !!passkey };
}

/** The page that asks a person whether an AI may connect. */
function permission(shop: Shop, o: { app: string; about: string; action: string; keep: string; purpose: string; device: boolean; chats: boolean; notice: string; target?: URL; speak: Voice; pages: Pages }) {
  const t = said(o.speak);
  return page(
    o.speak.t("connectTitle"),
    `<h1>${t("connectTitle")}</h1><p>${t("connectAsk", { app: o.app, shop: shop.blueprint.name })}</p>${o.about}
     <ul><li>${t("connectRole")}</li><li>${t("connectNoApprove")}</li>${o.device && o.chats && shop.sessionMs ? `<li>${t("connectSession", { time: lasting(shop.sessionText, o.speak) })}</li>` : ""}<li>${t("connectDays", { days: lasting(`${KEY_DAYS}d`, o.speak) })}</li></ul>
     <p class="bad" role="alert">${o.notice}</p><form method="post" action="${o.action}">${o.keep}<input type="hidden" name="passkey"><input type="hidden" name="decision" value="yes">
     ${o.device ? `<div class="row"><button name="decision" value="no">${t("decline")}</button><button type="button" class="go" data-prove="${prove(shop, o.purpose)}">${t("connectProve")}</button></div><details><summary>${t("connectKey")}</summary>` : ""}
     <label>${t("connectKeyLabel")}<input name="key" type="password" autocomplete="off" placeholder="bnt_…"></label>
     <div class="row">${o.device ? "" : `<button name="decision" value="no">${t("decline")}</button>`}<button${o.device ? "" : ' class="go"'}>${t("connectKey")}</button></div>${o.device ? "</details>" : ""}</form>`,
    { name: "connect", ...(o.target ? { target: o.target } : {}), speak: o.speak, pages: o.pages },
  );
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
      device_authorization_endpoint: `${issuer}/oauth/device`,
      revocation_endpoint: `${issuer}/oauth/revoke`,
      grant_types_supported: ["authorization_code", DEVICE_GRANT],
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
    const t = said(speak);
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
      if (refuses(form)) return back({ error: "access_denied" });
      try {
        const { actor, passkey } = whose(shop, url, form, `connect:${challenge}`, accept);
        const code = newSecret("code");
        put(shop, "code", code, { member: actor.id, proven: passkey, client: clientId, name: client.name, redirect, challenge }, CODE_MS);
        return back({ code });
      } catch {
        notice = t("connectFailed");
      }
    }
    const keep = ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state"]
      .map((n) => (form.get(n) === null ? "" : `<input type="hidden" name="${n}" value="${escape(form.get(n)!)}">`)).join("");
    return permission(shop, {
      app: String(client.name), about: `<p class="sub">${t("connectBack", { host: new URL(redirect).host || new URL(redirect).protocol })}</p>`,
      action: "/oauth/authorize", keep, purpose: `connect:${challenge}`, device, chats: true, notice, target: new URL(redirect), speak, pages,
    });
  }

  if (path === "/oauth/device" && request.method === "POST" && !url.searchParams.has("code")) {
    const form = new URLSearchParams(await request.text());
    if (Number(shop.db.all("SELECT count(*) n FROM oauth WHERE kind = 'device'")[0]!.n) > 1000) return problem("temporarily_unavailable", "too many are waiting, try again in ten minutes", 503);
    const secret = newSecret("device");
    const code = newCode();
    put(shop, "device", secret, { code }, DEVICE_MS);
    put(shop, "ask", code, { name: (form.get("client_name") || "Banto CLI").slice(0, 80) }, DEVICE_MS);
    const at = `${issuer}/oauth/device`;
    return json({ device_code: secret, user_code: code, verification_uri: at, verification_uri_complete: `${at}?code=${code}`, expires_in: DEVICE_MS / 1000, interval: 2 });
  }
  if (path === "/oauth/device" && (request.method === "GET" || request.method === "POST")) {
    const accept = request.headers.get("Accept-Language");
    const speak = voice(accept, pages.languages);
    const t = said(speak);
    const code = (url.searchParams.get("code") ?? "").toUpperCase();
    const asked = read(shop, "ask", code);
    if (!asked || asked.member || asked.declined) return page(speak.t("connectBad"), `<h1>${t("connectBad")}</h1><p>${t("connectEnded")}</p>`, { status: 404, speak, pages });
    let notice = "";
    if (request.method === "POST") {
      const form = new URLSearchParams(await request.text());
      const settle = (answer: Data) => shop.db.all("UPDATE oauth SET body = ? WHERE id = ? AND kind = 'ask'", JSON.stringify({ ...asked, ...answer }), sha256(code));
      if (refuses(form)) {
        settle({ declined: true });
        return page(speak.t("done_declined"), `<h1>${t("done_declined")}</h1><p>${t("close")}</p>`, { speak, pages });
      }
      try {
        const { actor } = whose(shop, url, form, `connect:${code}`, accept);
        settle({ member: actor.id });
        return page(speak.t("connectDone"), `<h1>${t("connectDone")}</h1><p>${t("connectGoBack")}</p>`, { speak, pages });
      } catch {
        notice = t("connectFailed");
      }
    }
    return permission(shop, {
      app: String(asked.name), about: `<code class="big">${escape(code)}</code><p>${t("connectCode")}</p>`, action: `/oauth/device?code=${code}`, keep: "", purpose: `connect:${code}`,
      device: shop.hasPasskeys(url.hostname), chats: false, notice, speak, pages,
    });
  }

  if (path === "/oauth/revoke" && request.method === "POST") {
    shop.endKey(new URLSearchParams(await request.text()).get("token") ?? "");
    return json({});
  }

  if (path === "/oauth/token" && request.method === "POST") {
    const form = new URLSearchParams(await request.text());
    if (form.get("grant_type") === DEVICE_GRANT) {
      const secret = form.get("device_code") ?? "";
      const asked = shop.db.tx(() => {
        const code = read(shop, "device", secret)?.code;
        const found = code ? read(shop, "ask", String(code)) : null;
        if (found?.member || found?.declined) shop.db.all("DELETE FROM oauth WHERE id IN (?, ?)", sha256(secret), sha256(String(code)));
        return found;
      });
      if (!asked) return problem("expired_token", "the code has expired or was used");
      if (asked.declined) return problem("access_denied", "the person declined");
      if (!asked.member) return problem("authorization_pending", "the person has not answered yet");
      if (!shop.member(String(asked.member))) return problem("invalid_grant", "the member is gone");
      return json({ access_token: shop.newKey(String(asked.member), String(asked.name), "cli", KEY_DAYS).key, token_type: "Bearer", expires_in: KEY_DAYS * 86_400 });
    }
    if (form.get("grant_type") !== "authorization_code") return problem("unsupported_grant_type", "authorization_code or device_code");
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
