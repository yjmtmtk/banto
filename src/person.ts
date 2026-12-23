import { createHash, createHmac, createPublicKey, createVerify, timingSafeEqual } from "node:crypto";
import { PERSON } from "./assets.gen.ts";
import { fail } from "./errors.ts";
import { newSecret, sha256 } from "./ids.ts";
import { linked } from "./ops.ts";
import type { Shop } from "./shop.ts";
import type { Actor, Data } from "./types.ts";

/**
 * 人が決めるための窓口。管理画面はなく、あるのは 1 件だけの承認と、端末の登録だけ。
 *
 * 本人だと確かめるのは、端末のパスキー（Face ID や指紋）。署名は「どの伺いに、どう答えたか」に結び付くので、
 * リンクを知っているだけの AI や、別の答えに使い回した署名では、何も決められない。
 */
const LIVE_MS = 15 * 60_000;
const decode = (text: unknown) => Buffer.from(String(text ?? ""), "base64url");
const digest = (data: Uint8Array | string) => createHash("sha256").update(data).digest();

const seal = (shop: Shop, purpose: string, nonce: string, until: string) =>
  createHmac("sha256", shop.hookSecret).update(`prove:${purpose}:${nonce}:${until}`).digest("base64url");

/** 目的（どの伺いを、どうするか）に結び付いた、15 分だけ使える合言葉。使うまでは何も保存しない。 */
export function challenge(shop: Shop, purpose: string): string {
  const nonce = newSecret("n");
  const until = String(Date.now() + LIVE_MS);
  return `${nonce}.${until}.${seal(shop, purpose, nonce, until)}`;
}

function spend(shop: Shop, purpose: string, text: string) {
  const [nonce = "", until = "", sign = ""] = text.split(".");
  const right = Buffer.from(seal(shop, purpose, nonce, until));
  const given = Buffer.from(sign);
  if (right.length !== given.length || !timingSafeEqual(right, given) || !(Number(until) > Date.now()))
    fail("unauthorized", "時間が経ったため、もう一度やり直してください");
  const id = sha256(nonce);
  if (shop.db.all("SELECT 1 FROM oauth WHERE id = ?", id).length) fail("unauthorized", "この確認は、もう使われています");
  shop.db.all("INSERT INTO oauth(id,kind,body,expires_at) VALUES(?,'used','{}',?)", id, new Date(Number(until)).toISOString());
}

/** 端末からの答えのうち、登録と確認に共通する部分。場所、本人の確認が済んだこと、合言葉の順に見る。 */
function inspect(shop: Shop, url: URL, purpose: string, type: "webauthn.get" | "webauthn.create", passkey: Data) {
  const clientData = decode(passkey.clientData);
  const authData = decode(passkey.authData);
  let client: Data = {};
  try {
    client = JSON.parse(clientData.toString()) as Data;
  } catch {
    // 下の検査で断る
  }
  const present = 0x01;
  const verified = 0x04;
  if (client.type !== type || client.origin !== url.origin || client.crossOrigin === true || authData.length < 37 ||
    !authData.subarray(0, 32).equals(digest(url.hostname)) || (authData[32]! & present) === 0 || (authData[32]! & verified) === 0)
    fail("unauthorized", "本人の確認ができませんでした");
  spend(shop, purpose, decode(client.challenge).toString());
  return { clientData, authData };
}

/** 登録した端末の署名を確かめ、誰かを返す。 */
export function proven(shop: Shop, url: URL, purpose: string, passkey: unknown): Actor {
  if (!passkey || typeof passkey !== "object") return fail("unauthorized", "本人の確認が必要です");
  const p = passkey as Data;
  const known = shop.passkey(String(p.id), url.hostname);
  if (!known) return fail("unauthorized", "この端末は、まだ登録されていません");
  const { clientData, authData } = inspect(shop, url, purpose, "webauthn.get", p);
  const key = createPublicKey({ key: Buffer.from(known.publicKey, "base64url"), format: "der", type: "spki" });
  if (!createVerify("SHA256").update(Buffer.concat([authData, digest(clientData)])).verify(key, decode(p.signature)))
    return fail("unauthorized", "本人の確認ができませんでした");
  return known.actor;
}

function register(shop: Shop, url: URL, secret: string, member: Actor, passkey: Data) {
  const { authData } = inspect(shop, url, `join:${member.id}`, "webauthn.create", passkey);
  const id = String(passkey.id);
  const length = authData.length > 55 ? authData.readUInt16BE(53) : 0;
  if (!length || authData.subarray(55, 55 + length).toString("base64url") !== id) fail("invalid", "端末からの返事が読めません");
  try {
    const key = createPublicKey({ key: decode(passkey.publicKey), format: "der", type: "spki" });
    if (!["ec", "rsa"].includes(key.asymmetricKeyType ?? "")) throw new Error("type");
  } catch {
    fail("invalid", "この端末の種類には、まだ対応していません");
  }
  return shop.addPasskey(member, { id, publicKey: decode(passkey.publicKey).toString("base64url"), site: url.hostname, label: "端末" }, secret);
}

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });

export async function handlePerson(shop: Shop, request: Request, url: URL, read: () => Promise<unknown>): Promise<Response | null> {
  const path = url.pathname;
  if (path === "/person.js" && request.method === "GET")
    return new Response(PERSON, { headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" } });

  if (path === "/join") {
    if (request.method === "GET") return page("端末の登録", "<p>読み込んでいます…</p>", { name: "join" });
    if (request.method !== "POST") return null;
    const input = (await read()) as Data;
    const secret = String(input.key ?? "");
    const { actor, scope } = shop.authenticate(secret);
    if (actor.kind !== "person" || !["all", "join"].includes(scope)) return fail("forbidden", "端末を登録できるのは、人の鍵か招待だけです");
    if (input.passkey) return json(register(shop, url, secret, actor, input.passkey as Data));
    return json({ name: actor.name, shop: shop.blueprint.name, user: digest(`${url.hostname}:${actor.id}`).toString("base64url"), challenge: challenge(shop, `join:${actor.id}`) });
  }

  const id = /^\/ask\/([\w-]+)$/.exec(path)?.[1];
  if (!id) return null;
  if (request.method === "GET") return page("確認", "<p>読み込んでいます…</p>", { name: "ask" });
  if (request.method !== "POST") return null;
  const input = (await read()) as Data;
  const answer = input.answer;
  if (answer === undefined)
    return json({ ...shop.slip(id, null), challenges: Object.fromEntries(["view", "approve", "decline"].map((a) => [a, challenge(shop, `${id}:${a}`)])) });
  if (answer !== "view" && answer !== "approve" && answer !== "decline") return fail("invalid", "answer が正しくありません");
  const person = proven(shop, url, `${id}:${answer}`, input.passkey);
  if (answer === "view") return json({ ...shop.slip(id, person), full: true });
  const note = typeof input.note === "string" && input.note ? { note: input.note.slice(0, 500) } : {};
  const done = shop.decide(person, { id, approve: answer === "approve", ...note }, "faceId");
  if (answer === "approve") shop.startAfter(id, person);
  return json({ state: done.state, ...(done.result ? { result: linked(done.result as Data, url.origin) } : {}) });
}

export const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function page(title: string, body: string, options: { name?: "ask" | "join" | "connect"; status?: number; target?: URL } = {}): Response {
  const { name, status = 200, target } = options;
  const action = target ? ` ${target.host ? target.origin : target.protocol}` : "";
  return new Response(
    `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex"><title>${title}</title>
<style>:root{--paper:#fdfdfb;--back:#e6e9e4;--ink:#1c2126;--dim:#636b73;--line:#d4d8d3;--ai:#1c3557;--shu:#bf3a20}
@media(prefers-color-scheme:dark){:root{--paper:#1b2026;--back:#101418;--ink:#e8eae7;--dim:#9ba4ad;--line:#343b43;--ai:#2f5b91;--shu:#f0826a}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--back);color:var(--ink);font:16px/1.75 system-ui,-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif;overflow-wrap:anywhere}
main{background:var(--paper);width:min(460px,calc(100vw - 24px));margin:12px;padding:26px 24px max(24px,env(safe-area-inset-bottom));border-radius:14px}
h1{font-size:22px;line-height:1.4;margin:0 0 4px}h2{font-size:15px;margin:0 0 6px}p{margin:8px 0}ul{padding-left:1.2em;font-size:15px}
.shop,.sub{color:var(--dim);font-size:14px;margin:0}.end{margin-top:18px;text-align:center}a{color:inherit}
.reason{margin:16px 0;font-size:17px}section{border-top:1px solid var(--line);padding:14px 0 6px;margin-top:14px}
dl{display:grid;grid-template-columns:minmax(76px,max-content) 1fr;gap:4px 16px;margin:0}dt{color:var(--dim);font-size:15px}dd{margin:0;white-space:pre-wrap}
del{color:var(--dim);margin-right:8px}ins{text-decoration:none;font-weight:650}
input:not([type=hidden]){display:block;width:100%;padding:11px 12px;margin-top:4px;font:inherit;color:inherit;background:transparent;border:1px solid var(--line);border-radius:8px}label{display:block;font-size:14px}
.row{display:flex;gap:10px;margin-top:16px}button{flex:1;font:inherit;min-height:48px;padding:8px 16px;border:1px solid var(--line);background:none;color:inherit;border-radius:10px;cursor:pointer}.go{background:var(--ai);color:#fff;border-color:var(--ai);font-weight:650}button:disabled{opacity:.5}
:focus-visible{outline:3px solid var(--ai);outline-offset:2px}.bad{color:var(--shu)}.bad:empty{display:none}.done{font-size:18px}code{display:block;font:14px/1.6 ui-monospace,Menlo,monospace;border:1px solid var(--line);border-radius:8px;padding:10px 12px}summary{cursor:pointer;color:var(--dim);font-size:14px;margin-top:16px}</style>
<body data-page="${name ?? ""}"><main>${body}</main>${name ? '<script src="/person.js" defer></script>' : ""}</body></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": `default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; form-action 'self'${action}; frame-ancestors 'none'; base-uri 'none'`,
      },
    },
  );
}
