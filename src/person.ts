import { createHash, createPublicKey, createVerify } from "node:crypto";
import { CONFIRM, NOTIFY, PERSON } from "./assets.gen.ts";
import { BantoError, fail, failTo } from "./errors.ts";
import { newSecret, same, sha256 } from "./ids.ts";
import { heard, lasting, spoken, type Voice, voice } from "./messages.ts";
import { linked } from "./ops.ts";
import type { Pages } from "./pages.ts";
import { type Device, pushKey, servesPush } from "./push.ts";
import { escape, json } from "./reply.ts";
import type { Actor, Data } from "./types.ts";
import { moment, view } from "./view.ts";
import type { Workspace } from "./workspace.ts";

/**
 * Where a person decides. There is no admin screen: only one confirmation at a time, and registering a device.
 *
 * The person is checked with the passkey on their device (Face ID, a fingerprint, a PIN, a security key). The signature is tied to
 * which request they answered and how, so an AI that only knows the link, or a signature made for
 * another answer, cannot decide anything. This holds whatever page asks for it.
 */
const LIVE_MS = 15 * 60_000;
const decode = (text: unknown) => Buffer.from(String(text ?? ""), "base64url");
const digest = (data: Uint8Array | string) => createHash("sha256").update(data).digest();

const seal = (workspace: Workspace, purpose: string, nonce: string, until: string) =>
  workspace.sign(`prove:${purpose}:${nonce}:${until}`);

/** A challenge tied to its purpose (which request, which answer), good for 15 minutes. Nothing is stored until it is used. */
export function challenge(workspace: Workspace, purpose: string): string {
  const nonce = newSecret("n");
  const until = String(Date.now() + LIVE_MS);
  return `${nonce}.${until}.${seal(workspace, purpose, nonce, until)}`;
}

function spend(workspace: Workspace, purpose: string, text: string) {
  const [nonce = "", until = "", sign = ""] = text.split(".");
  if (!same(seal(workspace, purpose, nonce, until), sign) || !(Number(until) > Date.now()))
    failTo("expired", "unauthorized", "The challenge is not valid or has expired");
  const id = sha256(nonce);
  if (workspace.db.all("SELECT 1 FROM oauth WHERE id = ?", id).length) failTo("used", "unauthorized", "The challenge has already been used");
  workspace.db.all("INSERT INTO oauth(id,kind,body,expires_at) VALUES(?,'used','{}',?)", id, new Date(Number(until)).toISOString());
}

/** What registering and answering have in common: the place, that the person was verified, then the challenge. */
function inspect(workspace: Workspace, url: URL, origins: readonly string[], purpose: string, type: "webauthn.get" | "webauthn.create", passkey: Data) {
  const clientData = decode(passkey.clientData);
  const authData = decode(passkey.authData);
  let client: Data = {};
  try {
    client = JSON.parse(clientData.toString()) as Data;
  } catch {
    // Refused by the check below.
  }
  const present = 0x01;
  const verified = 0x04;
  if (client.type !== type || !origins.includes(String(client.origin)) || client.crossOrigin === true || authData.length < 37 ||
    !authData.subarray(0, 32).equals(digest(url.hostname)) || (authData[32]! & present) === 0 || (authData[32]! & verified) === 0)
    failTo("unproven", "unauthorized", "The person could not be verified");
  spend(workspace, purpose, decode(client.challenge).toString());
  return { clientData, authData };
}

/** Checks the signature of a registered device and says whose it is. origins are the sites it may be made on. */
export function proven(workspace: Workspace, url: URL, purpose: string, passkey: unknown, origins: readonly string[] = [url.origin]): Actor {
  if (!passkey || typeof passkey !== "object") return failTo("unproven", "unauthorized", "A passkey is required");
  const p = passkey as Data;
  const known = workspace.people.passkey(String(p.id), url.hostname);
  if (!known) return failTo("unregistered", "unauthorized", "This device is not registered");
  const { clientData, authData } = inspect(workspace, url, origins, purpose, "webauthn.get", p);
  const key = createPublicKey({ key: Buffer.from(known.publicKey, "base64url"), format: "der", type: "spki" });
  if (!createVerify("SHA256").update(Buffer.concat([authData, digest(clientData)])).verify(key, decode(p.signature)))
    return failTo("unproven", "unauthorized", "The person could not be verified");
  return known.actor;
}

/** What to call a device in the list of members, so that the right one can be stopped when it is lost. */
export function deviceName(agent: string, apart: boolean): string {
  const found = [[/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android"], [/Windows/, "Windows"], [/Macintosh/, "Mac"], [/CrOS/, "Chromebook"], [/Linux/, "Linux"]].find(([test]) => (test as RegExp).test(agent))?.[1] as string | undefined;
  return apart ? `phone or security key${found ? `, added on ${found}` : ""}` : (found ?? "device");
}

function register(workspace: Workspace, url: URL, secret: string, member: Actor, passkey: Data, agent: string) {
  const { authData } = inspect(workspace, url, [url.origin], `join:${member.id}`, "webauthn.create", passkey);
  const id = String(passkey.id);
  const length = authData.length > 55 ? authData.readUInt16BE(53) : 0;
  if (!length || authData.subarray(55, 55 + length).toString("base64url") !== id) failTo("device", "invalid", "The reply from the device could not be read");
  try {
    const key = createPublicKey({ key: decode(passkey.publicKey), format: "der", type: "spki" });
    if (!["ec", "rsa"].includes(key.asymmetricKeyType ?? "")) throw new Error("type");
  } catch {
    failTo("device", "invalid", "This kind of key is not supported");
  }
  return workspace.people.addPasskey(member, { id, publicKey: decode(passkey.publicKey).toString("base64url"), site: url.hostname, label: deviceName(agent, passkey.apart === true) }, secret);
}

const COOKIE = "banto-in";
export const cookie = (url: URL, value: string, seconds: number) => `${COOKIE}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Strict${url.protocol === "https:" ? "; Secure" : ""}`;
/** The key a browser keeps of somebody who opened the dashboard. A cookie goes along with whatever is sent, so only our own pages count. */
export function signedIn(workspace: Workspace, request: Request, url: URL): { person: Actor; connection: string; key: string } | null {
  const key = request.headers.get("Origin") === url.origin ? new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`).exec(request.headers.get("Cookie") ?? "")?.[1] : undefined;
  if (!key) return null;
  try {
    const { actor: { id, name, role, kind, connection }, scope } = workspace.people.authenticate(key);
    return scope === "dashboard" ? { person: { id, name, role, kind }, connection: connection!, key } : null;
  } catch (e) {
    if (e instanceof BantoError) return null;
    throw e;
  }
}
export const script = (body: string) =>
  new Response(body, { headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff", "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin" } });

/** What a page needs to show one request. docs/pages.md describes it; keep the two in step. */
function shown(workspace: Workspace, url: URL, id: string, person: Actor | null, speak: Voice) {
  const slip = workspace.requests.slip(id, person);
  const waiting = slip.state === "waiting";
  return {
    id: slip.id,
    // Goes back with the answer: a change can be asked about again, with other contents.
    round: slip.round,
    state: slip.state,
    lang: speak.lang,
    workspace: slip.workspace.name,
    from: speak.t(slip.by.app ? "fromApp" : slip.by.kind === "agent" ? "fromAi" : slip.by.kind === "system" ? "fromItself" : "from", { name: slip.by.name, app: slip.by.app ?? "", time: moment(slip.at, slip.workspace.timezone, speak) }),
    reason: slip.reason,
    ...view(slip, speak),
    hidden: slip.hidden,
    session: slip.session ? lasting(slip.session, speak) : null,
    registered: workspace.people.hasPasskeys(url.hostname),
    ...(waiting ? { changes: slip.changes } : {}),
    ...(slip.problem ? { problem: heard(slip.problem, speak) } : {}),
    ...(waiting && slip.op === "share_shortcut" ? { tryAt: `/dashboard?try=${slip.id}` } : {}),
  };
}

export async function handlePerson(workspace: Workspace, request: Request, url: URL, read: () => Promise<unknown>, pages: Pages, recover?: string): Promise<Response | null> {
  const path = url.pathname;
  const get = request.method === "GET";
  if (path === "/person.js" && get) return script(PERSON);
  if (path === "/confirm.js" && get) return script(CONFIRM);
  if (path === "/notify.js" && get) return script(NOTIFY);
  // An iPhone takes notices only from a page on its home screen, and that needs this. The one icon opens the dashboard, with everything on it.
  if (path === "/notify.webmanifest" && get)
    return new Response(JSON.stringify({ id: "/dashboard", name: workspace.blueprint.name, start_url: "/dashboard", scope: "/", display: "standalone" }), { headers: { "Content-Type": "application/manifest+json", "Cache-Control": "no-cache" } });
  // Lets a passkey made here be used on the other sites the installer named.
  if (path === "/.well-known/webauthn" && get && pages.origins?.length) return json({ origins: [url.origin, ...pages.origins] });

  if (path === "/upload" && get) {
    const speak = voice(request.headers.get("Accept-Language"), pages.languages);
    return page(speak.t("uploadTitle"), `<p>${escape(speak.t("loading"))}</p>`, { name: "upload", speak, pages });
  }
  const id = /^\/ask\/([\w-]+)$/.exec(path)?.[1];
  if (!id && path !== "/join" && path !== "/notify") return null;
  const accept = request.headers.get("Accept-Language");
  const speak = voice(accept, pages.languages);
  const from = request.headers.get("Origin") ?? "";
  const origins = [url.origin, ...(pages.origins ?? [])];
  const cors: Record<string, string> = id && pages.origins?.includes(from) ? { "Access-Control-Allow-Origin": from, Vary: "Origin" } : {};
  if (get) {
    if (id && pages.ask) return pages.ask(request, id);
    if (path === "/notify") return page(speak.t("noticeTitle"), `<p>${escape(speak.t("loading"))}</p>`, { name: "notify", speak, pages, app: workspace.blueprint.name });
    return page(speak.t(id ? "confirmTitle" : "joinTitle"), `<p>${escape(speak.t("loading"))}</p>`, { name: id ? "ask" : "join", speak, pages });
  }
  if (request.method !== "POST") return null;
  try {
    return json(id ? await decide(id) : path === "/notify" ? await notify() : await join(), 200, cors);
  } catch (e) {
    if (!(e instanceof BantoError)) throw e;
    return json(spoken(e, speak), e.status, cors);
  }

  /** Turns notices on or off for one device, and shows one that came. Only to the person it is for. */
  async function notify() {
    const input = (await read()) as Data;
    const site = { workspace: workspace.blueprint.name, registered: workspace.people.hasPasskeys(url.hostname) };
    const device = typeof input.device === "string" ? workspace.phones.device(input.device) : null;
    const to = (): Omit<Device, "id"> => {
      const s = (input.subscription ?? {}) as { endpoint?: unknown; keys?: Data };
      const [p256dh, auth] = [String(s.keys?.p256dh ?? ""), String(s.keys?.auth ?? "")];
      if (!servesPush(s.endpoint, url.hostname) || decode(p256dh).length !== 65 || decode(auth).length !== 16) return failTo("noticePlace", "invalid", "This browser takes messages at a place Banto does not know");
      return { endpoint: String(s.endpoint), p256dh, auth };
    };
    if (typeof input.id === "string") {
      const purpose = `notice:${input.id.slice(0, 80)}`;
      const reader = input.passkey ? proven(workspace, url, purpose, input.passkey) : (device?.member ?? null);
      const notice = workspace.phones.notice(input.id);
      if (!reader || (notice?.hidden && !input.passkey)) return { ...site, challenge: challenge(workspace, purpose) };
      if (!notice || notice.member !== reader.id) return failTo("noticeGone", "not_found", "There is no such notice for this person");
      return { ...site, notice: { title: notice.title, text: notice.text, time: moment(notice.at, workspace.blueprint.timezone ?? "UTC", speak), ...(notice.asks.length ? { asks: notice.asks } : {}) } };
    }
    if (device && input.off === true) {
      workspace.phones.dropDevice(device.id);
      return { ...site, on: false };
    }
    if (device && input.subscription) workspace.phones.moveDevice(device.id, to());
    if (device) return { ...site, on: true };
    if (input.subscription && input.passkey) {
      const place = to();
      const person = proven(workspace, url, "notify", input.passkey);
      workspace.people.speaks(person.id, accept);
      const secret = workspace.phones.addDevice(person, String((input.passkey as Data).id), deviceName(request.headers.get("User-Agent") ?? "", false), place);
      workspace.phones.greet(person.id, speak.t("noticeFirst"));
      return { ...site, on: true, device: secret };
    }
    return { ...site, on: false, key: (await pushKey(workspace)).publicKey, challenge: challenge(workspace, "notify") };
  }

  async function join() {
    const input = (await read()) as Data;
    // The device that was just registered makes the link for the second one.
    if (input.another === true) {
      const person = proven(workspace, url, "another", input.passkey);
      return { url: `${url.origin}/join#${workspace.people.newKey(person.id, "second device", "join", 3).key}` };
    }
    const secret = String(input.key ?? "");
    const lost = recover && recover.length >= 16 && sha256(secret) === sha256(recover);
    const { actor, scope } = lost ? { actor: workspace.people.recovering(secret), scope: "all" } : workspace.people.authenticate(secret);
    if (actor.kind !== "person" || !["all", "join"].includes(scope)) return failTo("joinPerson", "forbidden", "Only a person's key or an invitation can register a device");
    workspace.people.speaks(actor.id, accept);
    if (input.passkey) {
      const done = register(workspace, url, secret, actor, input.passkey as Data, request.headers.get("User-Agent") ?? "");
      if (lost) workspace.people.recovered(secret);
      return { ...done, ...(workspace.people.passkeysOf(actor.id, url.hostname) === 1 ? { another: challenge(workspace, "another") } : {}) };
    }
    return { name: actor.name, workspace: workspace.blueprint.name, user: digest(`${url.hostname}:${actor.id}`).toString("base64url"), challenge: challenge(workspace, `join:${actor.id}`) };
  }

  async function decide(id: string) {
    const input = (await read()) as Data;
    const answer = input.answer;
    const round = Number(input.round ?? 1);
    const here = signedIn(workspace, request, url);
    // The device showed them here lately, so a press is enough, as an answer in the conversation is.
    const open = here && workspace.requests.pressable(id, here.person, here.connection) ? here : null;
    if (answer === undefined && open) return { ...(await workspace.stacks.reaching(() => shown(workspace, url, id, open.person, speak))), session: null, open: true, full: true };
    if (answer === undefined) {
      const view = await workspace.stacks.reaching(() => shown(workspace, url, id, null, speak));
      return { ...view, site: url.hostname, challenges: Object.fromEntries(["view", "approve", "decline"].map((a) => [a, challenge(workspace, `${id}:${view.round}:${a}`)])) };
    }
    if (answer !== "view" && answer !== "approve" && answer !== "decline") return fail("invalid", "answer must be view, approve or decline");
    const pressed = input.open === true ? (answer !== "view" && open) || failTo("expired", "unauthorized", "The device has to show the person again") : null;
    const person = pressed ? pressed.person : proven(workspace, url, `${id}:${round}:${answer}`, input.passkey, origins);
    if (!pressed && here?.person.id === person.id) workspace.people.startSession(person, here.connection, person.id);
    workspace.people.speaks(person.id, accept);
    if (answer === "view") return { ...(await workspace.stacks.reaching(() => shown(workspace, url, id, person, speak))), full: true };
    const note = typeof input.note === "string" && input.note ? { note: input.note.slice(0, 500) } : {};
    const done = await workspace.stacks.reaching(() => workspace.requests.decide(person, { change: id, round, approve: answer === "approve", ...note }, pressed ? "page" : "faceId"));
    if (pressed) workspace.people.answered(pressed.connection);
    else if (answer === "approve") workspace.requests.startAfter(id, person);
    return { state: done.state, ...(done.result ? { result: linked(done.result as Data, url.origin) } : {}) };
  }
}


const STYLE = `:root{--paper:#fdfdfb;--back:#e6e9e4;--ink:#1c2126;--dim:#626a72;--line:#d4d8d3;--main:#1c3557;--on-main:#fff;--alert:#bf3a20;--radius:14px;--font:system-ui,-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif}
@media(prefers-color-scheme:dark){:root{--paper:#1b2026;--back:#101418;--ink:#e8eae7;--dim:#9ba4ad;--line:#343b43;--main:#2f5b91;--alert:#f0826a}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--back);color:var(--ink);font:16px/1.7 var(--font);overflow-wrap:anywhere}
main{background:var(--paper);width:min(460px,calc(100vw - 24px));margin:12px;padding:26px 24px max(24px,env(safe-area-inset-bottom));border-radius:var(--radius)}
h1{font-size:23px;line-height:1.4;margin:2px 0 4px;text-wrap:balance}h2{font-size:15px;margin:0 0 6px}p{margin:8px 0;text-wrap:pretty}ul{padding-left:1.2em;font-size:15px}
.logo{display:block;max-width:160px;max-height:44px;margin:0 0 16px}.workspace,.sub{color:var(--dim);font-size:14px;margin:0}dl+.sub{margin-top:10px}.back{display:inline-block;padding:10px 12px 10px 0;margin:-14px 0 6px;text-decoration:none;color:var(--dim)}.back::before{content:"‹ "}a{color:inherit}
.key{margin:20px 0 4px;display:grid;gap:12px}.key dt{font-size:14px}.key dd{font-size:32px;line-height:1.25;font-weight:700;font-variant-numeric:tabular-nums}.key del{font-size:18px;font-weight:400}
.text{white-space:pre-wrap}ol{padding-left:1.4em}.reason{margin:18px 0 4px;padding:2px 0 2px 14px;border-left:3px solid var(--line)}section{border-top:1px solid var(--line);padding:14px 0 6px;margin-top:16px}
dl{display:grid;grid-template-columns:minmax(76px,max-content) 1fr;gap:4px 16px;margin:0}dl.key{grid-template-columns:1fr;gap:0}dt{color:var(--dim);font-size:15px}dd{margin:0;white-space:pre-wrap}
.wide{grid-column:1/-1}dd.wide>*{display:block}dd small{margin-top:4px;color:var(--dim);font-size:12px;overflow-wrap:anywhere}del{color:var(--dim);margin-right:8px}ins{text-decoration:none;font-weight:650}.stamps{margin-top:10px;font-size:13px}
input:not([type=hidden]){display:block;width:100%;padding:11px 12px;margin-top:4px;font:inherit;color:inherit;background:transparent;border:1px solid var(--line);border-radius:8px}label{display:block;font-size:14px}.note{margin-top:20px!important}
.row{display:flex;gap:10px;margin-top:16px}button,.button{flex:1;font:inherit;min-height:48px;padding:8px 16px;border:1px solid var(--line);background:none;color:inherit;border-radius:10px;cursor:pointer;text-align:center;text-decoration:none}.go{background:var(--main);color:var(--on-main);border-color:var(--main);font-weight:650}button:disabled{opacity:.5}
.after{margin-top:14px;font-size:13px;line-height:1.6}.after+.after{margin-top:6px}
:focus-visible{outline:3px solid var(--main);outline-offset:2px}.bad{color:var(--alert)}.bad:empty{display:none}.done{font-size:18px}code{display:block;font:14px/1.6 ui-monospace,Menlo,monospace;border:1px solid var(--line);border-radius:8px;padding:10px 12px}.big{font-size:26px;letter-spacing:.08em;text-align:center;margin:18px 0 8px}summary{cursor:pointer;color:var(--dim);font-size:14px;margin-top:16px}`;

/** The dashboard is as wide as its cards. The frame is ours, what is inside a card is not. */
const BOARD = `body.board{place-items:start center}.board main{width:min(1160px,100%);margin:0;background:none;padding:max(16px,env(safe-area-inset-top)) 14px max(24px,env(safe-area-inset-bottom))}
.board #page>header{display:flex;align-items:center;gap:10px;margin-bottom:14px}.board #page>header>div{flex:1}.board #page>header .button,.board footer button{flex:none;min-height:40px;font-size:14px;padding:6px 12px;display:grid;place-items:center}
.board footer{margin-top:24px;display:grid;justify-content:center}.board h1{margin:0}.trying{padding:10px 14px;border-radius:10px;background:var(--main);color:var(--on-main)}nav:empty{display:none}nav{display:grid;gap:8px;margin-bottom:14px;padding:14px;border-radius:var(--radius);background:var(--paper)}nav .button{text-align:left;display:grid;align-items:center}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr));gap:14px;align-items:start}.cards .wide{grid-column:1/-1}article{background:var(--paper);border-radius:var(--radius);overflow:hidden}
article header{display:flex;align-items:baseline;gap:8px;padding:14px 16px 4px}article h2{flex:1;margin:0;font-size:17px}article header small{color:var(--dim)}article .bad{margin:0 16px 8px;font-size:14px}iframe{display:block;width:100%;height:80px;border:0;color-scheme:light dark}
dialog{border:0;border-radius:var(--radius);padding:22px;max-width:min(420px,calc(100vw - 32px));background:var(--paper);color:var(--ink)}dialog h2{font-size:18px}dialog::backdrop{background:#0008}.button{display:grid;place-items:center}`;

/** Words the script on the page needs. JSON inside HTML, so "<" must not close the element. */
const words = (speak: Voice) => JSON.stringify(speak.all).replace(/</g, "\\u003c");

export function page(title: string, body: string, options: { speak: Voice; pages: Pages; name?: "ask" | "join" | "connect" | "upload" | "notify" | "dashboard"; app?: string; status?: number; target?: URL; /** The one page that may stand in a frame here. */ frame?: string }): Response {
  const { name, app, status = 200, target, frame, speak, pages } = options;
  const action = target ? ` ${target.host ? target.origin : target.protocol}` : "";
  // Pictures and fonts from elsewhere are allowed only when the installer added their own look.
  const own = pages.css || pages.logo ? " https: data:" : "";
  return new Response(
    `<!doctype html><html lang="${escape(speak.lang)}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex"><title>${escape(title)}</title>${app === undefined ? "" : `<link rel="manifest" href="/notify.webmanifest"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="${escape(app)}">`}
<style>${STYLE}${name === "dashboard" ? BOARD : ""}</style>${pages.css ? `<style>${pages.css.replace(/<\//g, "<\\/")}</style>` : ""}
<body data-page="${name ?? ""}">${`<main>${pages.logo ? `<img class="logo" src="${escape(pages.logo.src)}" alt="${escape(pages.logo.alt)}">` : ""}<div id="page">${body}</div></main>`}${name ? `<script type="application/json" id="words">${words(speak)}</script><script type="module" src="/${name === "dashboard" ? name : "person"}.js"></script>` : ""}</body></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", Vary: "Accept-Language", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": `default-src 'none'; script-src 'self'; connect-src 'self';${app === undefined ? "" : " manifest-src 'self';"}${frame ? ` frame-src ${frame};` : ""} style-src 'unsafe-inline'${own ? " https:" : ""};${own ? ` img-src${own}; font-src${own};` : ""} form-action 'self'${action}; frame-ancestors 'none'; base-uri 'none'`,
      },
    },
  );
}
