import { createHash } from "node:crypto";
import { newSecret, sha256 } from "./ids.ts";
import type { Shop } from "./shop.ts";
import type { Data } from "./types.ts";

/**
 * claude.ai や ChatGPT のような、鍵を設定に書けない AI のための入口。
 * 人が自分の鍵を 1 度だけ画面に入れると、AI には MCP でしか使えない、期限つきの別の鍵が渡る。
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
const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const loopback = (url: URL) => url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
function redirectable(uri: unknown): uri is string {
  if (typeof uri !== "string" || uri.length > 500 || !URL.canParse(uri)) return false;
  const url = new URL(uri);
  if (url.hash || url.username) return false;
  // 端末のアプリは cursor:// のような独自の宛先を使う。画面の中で動く種類だけを除く。
  return url.protocol === "https:" || loopback(url) || (/^[a-z][a-z0-9+.-]+:$/.test(url.protocol) && !/^(http|javascript|data|vbscript|file|blob|about):$/.test(url.protocol));
}
/** 端末のアプリは、待ち受けるポートを起動のたびに変える（RFC 8252）。 */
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

export async function handleOauth(shop: Shop, request: Request, url: URL): Promise<Response | null> {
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
    const name = typeof body?.client_name === "string" ? body.client_name.slice(0, 80) : "名前のないアプリ";
    put(shop, "client", id, { name, uris }, CLIENT_MS);
    return json({ client_id: id, client_name: name, redirect_uris: uris, token_endpoint_auth_method: "none", grant_types: ["authorization_code"], response_types: ["code"] }, 201);
  }

  if (path === "/oauth/authorize" && (request.method === "GET" || request.method === "POST")) {
    const form = request.method === "POST" ? new URLSearchParams(await request.text()) : url.searchParams;
    const clientId = form.get("client_id") ?? "";
    const redirect = form.get("redirect_uri") ?? "";
    const client = read(shop, "client", clientId);
    // 宛先が確かめられないうちは、そこへ何も送らない。
    if (!client || !redirectable(redirect) || !(client.uris as string[]).some((u) => matches(u, redirect)))
      return page("つなげません", `<p>このアプリは、まだ登録されていないか、戻り先が登録と違います。アプリの側で、接続をやり直してください。</p>`, 400);
    const challenge = form.get("code_challenge") ?? "";
    if (form.get("response_type") !== "code" || form.get("code_challenge_method") !== "S256" || !/^[\w-]{43}$/.test(challenge))
      return page("つなげません", "<p>アプリの接続の方式（PKCE S256）が合いません。</p>", 400);
    const back = (values: Record<string, string>) => {
      const to = new URL(redirect);
      for (const [k, v] of Object.entries({ ...values, iss: issuer })) to.searchParams.set(k, v);
      if (form.get("state")) to.searchParams.set("state", form.get("state")!);
      return new Response(null, { status: 303, headers: { Location: to.href, "Cache-Control": "no-store" } });
    };
    let notice = "";
    if (request.method === "POST") {
      if (form.get("decision") === "no") return back({ error: "access_denied" });
      try {
        const { actor, scope } = shop.authenticate((form.get("key") ?? "").trim());
        if (scope !== "all") throw new Error("scope");
        const code = newSecret("code");
        put(shop, "code", code, { member: actor.id, client: clientId, name: client.name, redirect, challenge }, CODE_MS);
        return back({ code });
      } catch {
        notice = `<p class="bad">この鍵では入れません。もう一度確かめてください。</p>`;
      }
    }
    const keep = ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state"]
      .map((n) => (form.get(n) === null ? "" : `<input type="hidden" name="${n}" value="${escape(form.get(n)!)}">`)).join("");
    return page(
      "AI をつなぐ",
      `<p><b>${escape(String(client.name))}</b> が「${escape(shop.blueprint.name)}」につなごうとしています。</p>
       <p class="sub">戻り先: ${escape(new URL(redirect).host || new URL(redirect).protocol)}</p>
       <ul><li>できることは、あなたの役割の範囲までです。</li><li>つないだ AI が、伺いを認めることはできません。</li><li>接続は ${KEY_DAYS} 日で切れます。帳場からいつでも止められます。</li></ul>
       ${notice}<form method="post" action="/oauth/authorize">${keep}
       <label>あなたの鍵<input name="key" type="password" autocomplete="off" placeholder="bnt_…" autofocus></label>
       <div class="row"><button name="decision" value="no">やめる</button><button class="go" name="decision" value="yes">つなぐ</button></div></form>`,
      200,
      new URL(redirect),
    );
  }

  if (path === "/oauth/token" && request.method === "POST") {
    const form = new URLSearchParams(await request.text());
    if (form.get("grant_type") !== "authorization_code") return problem("unsupported_grant_type", "authorization_code only");
    const secret = form.get("code") ?? "";
    // 取り出すと同時に消す。同じ code は、成否にかかわらず 2 度使えない。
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
    const { key } = shop.newKey(String(code.member), `${String(code.name)}（MCP）`, "mcp", KEY_DAYS);
    return json({ access_token: key, token_type: "Bearer", expires_in: KEY_DAYS * 86_400 });
  }
  return null;
}

function page(title: string, body: string, status = 200, target?: URL): Response {
  const action = target ? ` ${target.host ? target.origin : target.protocol}` : "";
  return new Response(
    `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f3efe6;color:#26221c;font:16px/1.8 system-ui,"Hiragino Sans","Noto Sans JP",sans-serif}
main{background:#fffdf8;border-top:6px solid #1f3a5f;padding:28px 32px;max-width:420px;margin:16px;box-shadow:0 1px 8px #0001}h1{font-size:20px;margin:0 0 8px}ul{padding-left:1.2em;font-size:14px}.sub{color:#6d6558;font-size:13px;margin-top:-8px}
.bad{color:#a8322a}label{display:block;font-size:14px}input[type=password]{display:block;width:100%;box-sizing:border-box;padding:10px;font:inherit;border:1px solid #b9b0a0;border-radius:4px;background:#fff}
.row{display:flex;gap:8px;justify-content:flex-end;margin-top:18px}button{font:inherit;padding:8px 20px;border:1px solid #b9b0a0;background:none;border-radius:4px;cursor:pointer}.go{background:#1f3a5f;color:#fff;border-color:#1f3a5f}</style>
<main><h1>${title}</h1>${body}</main></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'${action}; frame-ancestors 'none'; base-uri 'none'`,
      },
    },
  );
}
