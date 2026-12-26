import { createHash, createPublicKey, createVerify } from "node:crypto";
import { CONFIRM, NOTIFY, PERSON } from "./assets.gen.ts";
import { ObantoError, fail, failTo } from "./errors.ts";
import { newSecret, same, sha256 } from "./ids.ts";
import { opOf } from "./changes.ts";
import { heard, lasting, type Messages, spoken, type Voice, voice } from "./messages.ts";
import { linked } from "./ops.ts";
import type { Pages } from "./pages.ts";
import type { Proof } from "./change.ts";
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
  if (!known && workspace.people.shutOut(String(p.id), url.hostname)) return failTo("notIn", "unauthorized", "This device belongs to somebody who may not come in now");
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

const COOKIE = "obanto-in";
/** How many requests the page lists at once. The others move up. */
const WAITS_MAX = 20;
const cookie = (url: URL, value: string, seconds: number) => `${COOKIE}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Strict${url.protocol === "https:" ? "; Secure" : ""}`;
const SIGNED_IN_DAYS = 30;
/**
 * The key a browser keeps of somebody who showed there who they are. A cookie goes along with whatever is sent, so only our own pages count.
 * Its scope is called dashboard, after the page there was until 0.35.0, so that nobody has to come in again.
 */
function signedIn(workspace: Workspace, request: Request, url: URL): { person: Actor; connection: string; key: string } | null {
  const key = request.headers.get("Origin") === url.origin ? new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`).exec(request.headers.get("Cookie") ?? "")?.[1] : undefined;
  if (!key) return null;
  try {
    const { actor: { id, name, role, roles, kind, connection }, scope } = workspace.people.authenticate(key);
    return scope === "dashboard" ? { person: { id, name, role, ...(roles ? { roles } : {}), kind }, connection: connection!, key } : null;
  } catch (e) {
    if (e instanceof ObantoError) return null;
    throw e;
  }
}
export const script = (body: string) =>
  new Response(body, { headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff", "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin" } });

/** What a page needs to show one request. docs/pages.md describes it; keep the two in step. */
export function shown(workspace: Workspace, id: string, person: Actor | null, speak: Voice): Data {
  const slip = workspace.requests.slip(id, person);
  const waiting = slip.state === "waiting";
  return {
    id: slip.id,
    // Goes back with the answer: a change can be asked about again, with other contents.
    round: slip.round,
    state: slip.state,
    lang: speak.lang,
    workspace: slip.workspace.name,
    from: speak.t(slip.by.outside ? "fromOutside" : slip.by.app ? "fromApp" : slip.by.kind === "agent" ? "fromAi" : slip.by.kind === "system" ? "fromItself" : "from", { name: slip.by.name, app: slip.by.app ?? "", time: moment(slip.at, slip.workspace.timezone, speak) }),
    reason: slip.reason,
    ...view(slip, speak),
    hidden: slip.hidden,
    session: slip.session ? lasting(slip.session, speak) : null,
    ...(workspace.copy.about ? { trial: speak.t("trialNote") } : {}),
    ...(waiting ? { changes: slip.changes } : {}),
    ...(slip.problem ? { problem: heard(slip.problem, speak) } : {}),
  };
}

export async function handlePerson(workspace: Workspace, request: Request, url: URL, read: () => Promise<unknown>, pages: Pages, recover?: string): Promise<Response | null> {
  const path = url.pathname;
  const get = request.method === "GET";
  if (path === "/person.js" && get) return script(PERSON);
  if (path === "/confirm.js" && get) return script(CONFIRM);
  if (path === "/notify.js" && get) return script(NOTIFY);
  // An iPhone takes notices only from a page on its home screen, and that needs this. The id is the one of earlier versions, so that an icon somebody has stays the same app.
  if (path === "/notify.webmanifest" && get)
    return new Response(JSON.stringify({ id: "/dashboard", name: workspace.blueprint.name, start_url: "/notify", scope: "/", display: "standalone" }), { headers: { "Content-Type": "application/manifest+json", "Cache-Control": "no-cache" } });
  // Icons and links from before 0.36.0.
  if (path === "/dashboard" && get) return new Response(null, { status: 302, headers: { Location: "/notify", "Cache-Control": "no-store" } });
  // Lets a passkey made here be used on the other sites the installer named.
  if (path === "/.well-known/webauthn" && get && pages.origins?.length) return json({ origins: [url.origin, ...pages.origins] });

  if (path === "/upload" && get) {
    const speak = voice(request.headers.get("Accept-Language"), pages.languages);
    return page(speak.t("uploadTitle"), `<p>${escape(speak.t("loading"))}</p>`, { name: "upload", speak, pages });
  }
  const [, trial, id] = /^\/(trial\/)?ask\/([\w-]+)$/.exec(path) ?? [];
  if (!id && path !== "/join" && path !== "/notify") return null;
  const accept = request.headers.get("Accept-Language");
  const speak = voice(accept, pages.languages);
  const from = request.headers.get("Origin") ?? "";
  const origins = [url.origin, ...(pages.origins ?? [])];
  const cors: Record<string, string> = id && pages.origins?.includes(from) ? { "Access-Control-Allow-Origin": from, Vary: "Origin" } : {};
  if (get) {
    if (id && !trial && pages.ask) return pages.ask(request, id);
    if (path === "/notify") return page(speak.t("waitsTitle"), `<p>${escape(speak.t("loading"))}</p>`, { name: "notify", speak, pages, app: workspace.blueprint.name });
    return page(speak.t(id ? "confirmTitle" : "joinTitle"), `<p>${escape(speak.t("loading"))}</p>`, { name: id ? "ask" : "join", speak, pages });
  }
  if (request.method !== "POST") return null;
  let signed = "";
  try {
    return json(id ? await decide(id) : path === "/notify" ? await notify() : await join(), 200, signed ? { ...cors, "Set-Cookie": signed } : cors);
  } catch (e) {
    if (!(e instanceof ObantoError)) throw e;
    return json(spoken(e, speak), e.status, cors);
  }

  /** The device showed this person here. What waits for them can then be answered with a press, for as long as an answer in the conversation would do. */
  function signIn(person: Actor): Actor {
    const { id, key } = workspace.people.newKey(person.id, deviceName(request.headers.get("User-Agent") ?? "", false), "dashboard", SIGNED_IN_DAYS);
    const before = signedIn(workspace, request, url);
    if (before) workspace.people.endKey(before.key);
    workspace.people.startSession(person, id, person.id);
    signed = cookie(url, key, SIGNED_IN_DAYS * 86_400);
    return person;
  }

  /** What waits for a person, and the notices on this device: turns them on or off, and shows one that came. Only to the person it is for. */
  async function notify() {
    const input = (await read()) as Data;
    const here = signedIn(workspace, request, url);
    /** Each opens the page of that one request. Until somebody shows who they are, how they can. */
    const called = (op: string, name = workspace.opName(op)) => speak.all[`op_${op}` as keyof Messages] ?? name;
    const waiting = async (person: Actor | undefined) => (person
      ? { waits: [
          ...workspace.requests.forThem(person).map((c) => ({ url: `/ask/${c.id}?next=/notify`, what: called(opOf(c)), from: c.asker!.name })),
          ...(await workspace.trial.waits(person)).map((c) => ({ url: `/trial/ask/${c.id}?next=/notify`, what: speak.t("trialWaits", { what: called(c.op, c.name) }), from: c.from })),
        ].slice(0, WAITS_MAX) }
      : { enter: challenge(workspace, "waits"), days: SIGNED_IN_DAYS });
    const site = { workspace: workspace.blueprint.name, registered: workspace.people.hasPasskeys(url.hostname) };
    if (input.enter === true || input.leave === true) {
      // Only our own page may sign somebody in or out.
      if (from !== url.origin) return fail("forbidden", "This only answers its own page");
      if (input.enter === true) {
        const person = proven(workspace, url, "waits", input.passkey);
        workspace.people.speaks(person.id, accept);
        return { ...site, ...await waiting(signIn(person)) };
      }
      if (here) workspace.people.endKey(here.key);
      signed = cookie(url, "", 0);
      return { ...site, ...await waiting(undefined) };
    }
    const device = typeof input.device === "string" ? workspace.phones.device(input.device) : null;
    const to = (): Omit<Device, "id"> => {
      const s = (input.subscription ?? {}) as { endpoint?: unknown; keys?: Data };
      const [p256dh, auth] = [String(s.keys?.p256dh ?? ""), String(s.keys?.auth ?? "")];
      if (!servesPush(s.endpoint, url.hostname) || decode(p256dh).length !== 65 || decode(auth).length !== 16) return failTo("noticePlace", "invalid", "This browser takes messages at a place Obanto does not know");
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
    if (device) return { ...site, on: true, ...await waiting(here?.person) };
    if (input.subscription && input.passkey) {
      const place = to();
      const person = proven(workspace, url, "notify", input.passkey);
      workspace.people.speaks(person.id, accept);
      if (from === url.origin) signIn(person);
      const secret = workspace.phones.addDevice(person, String((input.passkey as Data).id), deviceName(request.headers.get("User-Agent") ?? "", false), place);
      workspace.phones.greet(person.id, speak.t("noticeFirst"));
      return { ...site, on: true, device: secret };
    }
    return { ...site, on: false, key: (await pushKey(workspace)).publicKey, challenge: challenge(workspace, "notify"), ...await waiting(here?.person) };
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
      return { ...done, ...(workspace.people.member(actor.id) && workspace.people.passkeysOf(actor.id, url.hostname) === 1 ? { another: challenge(workspace, "another") } : {}) };
    }
    return { name: actor.name, workspace: workspace.blueprint.name, user: digest(`${url.hostname}:${actor.id}`).toString("base64url"), challenge: challenge(workspace, `join:${actor.id}`) };
  }

  async function decide(id: string) {
    const input = (await read()) as Data;
    const answer = input.answer;
    const round = Number(input.round ?? 1);
    const here = signedIn(workspace, request, url);
    const { requests, stacks } = workspace;
    // A request in a trial stands in the copy. Who somebody is, is known here, and a signature for one is none for the other.
    const at = trial
      ? { purpose: `trial:${id}`, pressable: workspace.trial.pressable, shown: (person: Actor | null) => workspace.trial.shown(id, person, accept), decide: workspace.trial.decide }
      : {
          purpose: id, pressable: requests.pressable.bind(requests), shown: (person: Actor | null) => stacks.reaching(() => shown(workspace, id, person, speak)),
          decide: (person: Actor, input: Data, proof: Proof) => stacks.reaching(() => requests.decide(person, input, proof)),
        };
    const look = async (person: Actor | null) => ({ ...(await at.shown(person)), registered: workspace.people.hasPasskeys(url.hostname), ...(trial ? { session: null } : {}) });
    // The device showed them here lately, so a press is enough, as an answer in the conversation is.
    const open = here && (await at.pressable(id, { ...here.person, connection: here.connection }, here.connection)) ? here : null;
    if (answer === undefined && open) return { ...(await look(open.person)), session: null, open: true, full: true };
    if (answer === undefined) {
      const view = await look(null);
      return { ...view, site: url.hostname, challenges: Object.fromEntries(["view", "approve", "decline"].map((a) => [a, challenge(workspace, `${at.purpose}:${(view as Data).round}:${a}`)])) };
    }
    if (answer !== "view" && answer !== "approve" && answer !== "decline") return fail("invalid", "answer must be view, approve or decline");
    const pressed = input.open === true ? (answer !== "view" && open) || failTo("expired", "unauthorized", "The device has to show the person again") : null;
    const person = pressed ? pressed.person : proven(workspace, url, `${at.purpose}:${round}:${answer}`, input.passkey, origins);
    if (!pressed && here?.person.id === person.id) workspace.people.startSession(person, here.connection, person.id);
    workspace.people.speaks(person.id, accept);
    if (answer === "view") return { ...(await look(person)), full: true };
    const note = typeof input.note === "string" && input.note ? { note: input.note.slice(0, 500) } : {};
    const done = await at.decide(person, { change: id, round, approve: answer === "approve", ...note }, pressed ? "page" : "faceId");
    if (pressed) workspace.people.answered(pressed.connection);
    else if (answer === "approve" && !trial) requests.startAfter(id, person);
    return { state: done.state, ...(done.result ? { result: linked(done.result as Data, url.origin) } : {}) };
  }
}


/**
 * All text is measured in --t: what the reader set on their device, times what the installer chose. Lengths in px are only hairlines and floors.
 * An iPhone tells its text size through one font only, and a Mac answers to the same name with something small, so that is asked for on phones alone.
 * On a phone the page is one sheet from edge to edge, with the buttons (.foot) at the thumb; a long one ends with them, after everything there is to read.
 */
const STYLE = `:root{--paper:#fff;--back:#eceef2;--ink:#14181f;--dim:#5b6370;--line:#dfe2e8;--main:#1d3f78;--on-main:#fff;--alert:#b3341c;--good:#23734a;--radius:14px;--font:system-ui,-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif;--scale:1;color-scheme:light dark}
@media(prefers-color-scheme:dark){:root{--paper:#171a20;--back:#0c0e12;--ink:#eceef1;--dim:#a0a8b4;--line:#2f343d;--main:#3a6bb4;--alert:#f28d76;--good:#6fc795}}
@supports(-webkit-touch-callout:default){html{font:-apple-system-body}}
:root{--t:calc(1rem*var(--scale));--small:calc(var(--t)*.875);--fill:color-mix(in srgb,var(--main) 7%,var(--paper));--press:color-mix(in srgb,var(--main) 13%,var(--paper));--edge:max(20px,env(safe-area-inset-left),env(safe-area-inset-right));--inner:calc(var(--radius)*.8)}
*{box-sizing:border-box;min-width:0}body{margin:0;background:var(--paper);color:var(--ink);font:var(--t)/1.65 var(--font);overflow-wrap:anywhere;word-break:auto-phrase;-webkit-text-size-adjust:100%;text-size-adjust:100%}
main{display:flex;flex-direction:column;min-height:100vh;min-height:100svh;padding:max(20px,env(safe-area-inset-top)) var(--edge) max(20px,env(safe-area-inset-bottom))}#page{flex:1;display:flex;flex-direction:column;container-type:inline-size}.foot{margin-top:auto;padding-top:calc(var(--t)*1.5)}
h1{font-size:max(var(--t),min(calc(var(--t)*1.625),8vw));line-height:1.35;letter-spacing:-.01em;margin:calc(var(--t)*.25) 0;text-wrap:balance}h2{font-size:var(--t);line-height:1.5;margin:0 0 calc(var(--t)*.5)}p{margin:calc(var(--t)*.5) 0;text-wrap:pretty}
.logo{display:block;align-self:flex-start;max-width:min(100%,calc(var(--t)*10));max-height:calc(var(--t)*2.75);margin:0 0 var(--t)}.workspace,.sub{color:var(--dim);font-size:var(--small);line-height:1.6;margin:0}.workspace{font-weight:600}dl+.sub{margin-top:calc(var(--t)*.5)}a{color:inherit}
.back{align-self:flex-start;display:flex;align-items:center;min-height:44px;margin:-10px 0 4px;text-decoration:none;color:var(--dim)}.back::before{content:"";width:.5em;height:.5em;margin:0 .4em 0 .15em;border:solid;border-width:0 0 2px 2px;rotate:45deg}
.key{margin:var(--t) 0 0}.key dd+dt{margin-top:calc(var(--t)*.75)}.key dd{font-size:max(calc(var(--t)*1.1),min(calc(var(--t)*2.75),13vw));line-height:1.2;font-weight:700;letter-spacing:-.02em;font-variant-numeric:tabular-nums}.key ins{font-weight:inherit}.key del{font-size:.5em;font-weight:400;letter-spacing:0}.unit{font-size:.55em;letter-spacing:0;margin-left:.2em}
.said{margin:calc(var(--t)*1.25) 0 0;padding:calc(var(--t)*.75) var(--t);background:var(--fill);border-radius:var(--radius)}.said p{margin:0}.said .reason{margin-top:calc(var(--t)*.25);white-space:pre-wrap}
.text{white-space:pre-wrap}ol{padding-left:1.4em;margin:calc(var(--t)*.5) 0}ol li+li{margin-top:calc(var(--t)*.5)}ul{list-style:none;padding:0;margin:var(--t) 0 0}li{line-height:1.55}ul li{padding:calc(var(--t)*.625) 0;border-top:1px solid var(--line)}section{margin-top:calc(var(--t)*1.5)}
dl{display:grid;grid-template-columns:fit-content(50%) 1fr;margin:0}dl.key{grid-template-columns:1fr}dt{color:var(--dim);font-size:var(--small);padding-right:var(--t)}dd{margin:0;white-space:pre-wrap}section dl>*{padding-block:calc(var(--t)*.625);border-top:1px solid var(--line);line-height:calc(var(--t)*1.55)}
.wide{grid-column:1/-1}section dd.wide{border:0;padding-top:0}dd.wide>*{display:block}dd small{margin-top:4px;color:var(--dim);font-size:var(--small)}@container(max-width:15rem){section dl{grid-template-columns:1fr}section dl>dd{border:0;padding-top:0}section dl>dt{padding-bottom:0}}
del{color:var(--dim)}del:not(:only-child){text-decoration:none}ins{text-decoration:none;font-weight:650}del+ins::before{content:"→";color:var(--dim);font-weight:400;margin:0 .45em}dd.wide del+ins::before{margin-left:0}
label{display:block;font-size:var(--small)}input:not([type=hidden]){display:block;width:100%;min-height:calc(var(--t)*3);padding:calc(var(--t)*.625) calc(var(--t)*.875);margin-top:4px;font:inherit;font-size:max(16px,var(--t));color:inherit;background:var(--paper);border:1px solid color-mix(in srgb,var(--ink) 45%,var(--paper));border-radius:var(--inner)}::placeholder{color:var(--dim);opacity:1}
.row{display:flex;flex-wrap:wrap;gap:calc(var(--t)*.625);margin-top:var(--t)}button,.button{flex:1 1 0;min-width:fit-content;display:grid;place-items:center;font:inherit;line-height:1.4;font-weight:600;min-height:max(48px,calc(var(--t)*3.25));padding:calc(var(--t)*.5) var(--t);border:0;background:var(--press);color:inherit;border-radius:var(--inner);cursor:pointer;text-align:center;text-decoration:none}.go{background:var(--main);color:var(--on-main)}button:disabled{opacity:.5;cursor:default}
[hidden]{display:none!important}nav{margin-top:var(--t)}nav a{display:grid;grid-template-columns:1fr auto;align-items:center;column-gap:var(--t);padding:calc(var(--t)*.75) 0;border-top:1px solid var(--line);text-decoration:none;line-height:1.5}nav b,nav small{grid-column:1}nav small{color:var(--dim);font-size:var(--small)}nav a::after{content:"";grid-area:1/2/span 2;width:.55em;height:.55em;margin-right:3px;border:solid var(--main);border-width:2px 2px 0 0;rotate:45deg}
@media(hover:hover){button:hover:enabled,.button:hover{filter:brightness(.94)}}.after{margin-top:calc(var(--t)*.75)}.after+.after{margin-top:calc(var(--t)*.25)}
:focus-visible{outline:3px solid var(--main);outline-offset:2px}.bad{padding:calc(var(--t)*.625) calc(var(--t)*.875);margin:calc(var(--t)*.75) 0 0;border-radius:var(--inner);color:var(--alert);background:color-mix(in srgb,var(--alert) 9%,var(--paper))}.bad:empty{display:none}.trial{margin:calc(var(--t)*.5) 0;padding:calc(var(--t)*.5) calc(var(--t)*.875);border:2px dashed var(--main);border-radius:var(--inner);font-size:var(--small)}
.mark{flex:none;width:calc(var(--t)*3.5);height:calc(var(--t)*3.5);margin:calc(var(--t)*2) 0 calc(var(--t)*.5);border-radius:50%;display:grid;place-items:center;background:var(--fill);color:var(--dim)}.mark::before{content:"";width:32%;border-top:3px solid}.mark.yes{background:var(--main);color:var(--on-main)}.mark.yes::before{width:22%;height:42%;border:solid;border-width:0 3px 3px 0;rotate:45deg;translate:0 -12%}
code{display:block;font:var(--small)/1.6 ui-monospace,Menlo,monospace;background:var(--fill);border-radius:var(--inner);padding:calc(var(--t)*.75) var(--t)}.big{font-size:calc(var(--t)*1.6);letter-spacing:.08em;text-align:center;margin:var(--t) 0 calc(var(--t)*.5)}details{margin-top:calc(var(--t)*.75)}summary{cursor:pointer;color:var(--dim);font-size:var(--small);padding:calc(var(--t)*.6) 0}
@media(min-width:600px){body{display:grid;place-items:center;min-height:100vh;background:var(--back)}main{width:min(calc(var(--t)*29),calc(100vw - 32px));min-height:0;margin:24px 0;background:var(--paper);padding:calc(var(--t)*2);border-radius:calc(var(--radius)*1.3)}}`;

/** Words the script on the page needs. JSON inside HTML, so "<" must not close the element. */
const words = (speak: Voice) => JSON.stringify(speak.all).replace(/</g, "\\u003c");

export function page(title: string, body: string, options: { speak: Voice; pages: Pages; name?: "ask" | "join" | "connect" | "upload" | "notify"; app?: string; status?: number; target?: URL }): Response {
  const { name, app, status = 200, target, speak, pages } = options;
  const action = target ? ` ${target.host ? target.origin : target.protocol}` : "";
  // Pictures and fonts from elsewhere are allowed only when the installer added their own look.
  const own = pages.css || pages.logo ? " https: data:" : "";
  return new Response(
    `<!doctype html><html lang="${escape(speak.lang)}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="text-scale" content="scale"><meta name="robots" content="noindex"><title>${escape(title)}</title>${app === undefined ? "" : `<link rel="manifest" href="/notify.webmanifest"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="${escape(app)}">`}
<style>${STYLE}</style>${pages.css ? `<style>${pages.css.replace(/<\//g, "<\\/")}</style>` : ""}
<body data-page="${name ?? ""}">${`<main>${pages.logo ? `<img class="logo" src="${escape(pages.logo.src)}" alt="${escape(pages.logo.alt)}">` : ""}<div id="page">${body}</div></main>`}${name ? `<script type="application/json" id="words">${words(speak)}</script><script type="module" src="/person.js"></script>` : ""}</body></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", Vary: "Accept-Language", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": `default-src 'none'; script-src 'self'; connect-src 'self';${app === undefined ? "" : " manifest-src 'self';"} style-src 'unsafe-inline'${own ? " https:" : ""};${own ? ` img-src${own}; font-src${own};` : ""} form-action 'self'${action}; frame-ancestors 'none'; base-uri 'none'`,
      },
    },
  );
}
