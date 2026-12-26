import { HOUR } from "./time.ts";
import type { Workspace } from "./workspace.ts";

/**
 * Notices on the phone, with the Web Push of the browser (RFC 8030, 8291 and 8292). The text is encrypted for the one device,
 * so the push service of Apple, Google, Mozilla or Microsoft that carries it cannot read it.
 */
export interface Device {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** Where browsers have their messages sent. A device cannot make the server write to anywhere else. */
const SERVICES = /^(fcm\.googleapis\.com|([\w-]+\.)+(push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com))$/;
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/;
/** How long the service keeps it for a phone that is off. */
const KEEP_S = 3 * 86_400;

export const servesPush = (endpoint: unknown, site: string): boolean => {
  if (typeof endpoint !== "string" || endpoint.length > 2000 || !URL.canParse(endpoint)) return false;
  const { protocol, hostname, port, username } = new URL(endpoint);
  return !username && ((protocol === "https:" && !port && SERVICES.test(hostname)) || (LOCAL.test(site) && LOCAL.test(hostname)));
};

const utf8 = new TextEncoder();
const bytes = (text: string) => new Uint8Array(Buffer.from(text, "base64url"));
const text = (data: ArrayBuffer | Uint8Array) => Buffer.from(data as Uint8Array).toString("base64url");
const CURVE = { name: "ECDH", namedCurve: "P-256" };
type Pair = { publicKey: CryptoKey; privateKey: CryptoKey };

async function derive(key: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, length: number) {
  const base = await crypto.subtle.importKey("raw", key, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, base, length * 8));
}
const joined = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));

/** The body of one message for one device. salt and pair are given only to check the example of the standard. */
export async function encrypt(device: Pick<Device, "p256dh" | "auth">, message: string, salt = crypto.getRandomValues(new Uint8Array(16)), pair?: Pair) {
  const own = pair ?? ((await crypto.subtle.generateKey(CURVE, true, ["deriveBits"])) as Pair);
  const theirs = bytes(device.p256dh);
  const mine = new Uint8Array((await crypto.subtle.exportKey("raw", own.publicKey)) as ArrayBuffer);
  const peer = await crypto.subtle.importKey("raw", theirs, CURVE, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: peer } as unknown as Parameters<SubtleCrypto["deriveBits"]>[0], own.privateKey, 256));
  const base = await derive(shared, bytes(device.auth), joined(utf8.encode("WebPush: info\0"), theirs, mine), 32);
  const key = await crypto.subtle.importKey("raw", await derive(base, salt, utf8.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["encrypt"]);
  const iv = await derive(base, salt, utf8.encode("Content-Encoding: nonce\0"), 12);
  // 2 marks the last part, and there is only one.
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, joined(utf8.encode(message), new Uint8Array([2])));
  return joined(salt, new Uint8Array([0, 0, 16, 0, mine.length]), mine, new Uint8Array(sealed));
}

const SIGN = { name: "ECDSA", namedCurve: "P-256" };

/** The key that a workspace shows to push services. A device only takes messages signed with the one it was turned on with. */
export async function pushKey(workspace: Workspace): Promise<{ jwk: JsonWebKey; publicKey: string }> {
  let kept = workspace.phones.pushKey();
  if (!kept) {
    const pair = (await crypto.subtle.generateKey(SIGN, true, ["sign", "verify"])) as Pair;
    kept = workspace.phones.pushKey(JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey)))!;
  }
  const jwk = JSON.parse(kept) as JsonWebKey;
  return { jwk, publicKey: text(joined(new Uint8Array([4]), bytes(jwk.x!), bytes(jwk.y!))) };
}

const signed = new WeakMap<Workspace, Map<string, { header: string; until: number }>>();

/** Apple asks not to sign anew more than once an hour. */
async function authorization(workspace: Workspace, endpoint: string) {
  const { origin } = new URL(endpoint);
  const known = signed.get(workspace) ?? new Map<string, { header: string; until: number }>();
  signed.set(workspace, known);
  const { jwk, publicKey } = await pushKey(workspace);
  const last = known.get(origin);
  if (last && last.until > Date.now() && last.header.endsWith(publicKey)) return last.header;
  const key = await crypto.subtle.importKey("jwk", jwk, SIGN, false, ["sign"]);
  // Apple takes only an https: or mailto: address of the sender.
  const sub = workspace.base.startsWith("https://") ? workspace.base : "https://github.com/yjmtmtk/obanto";
  const part = (value: object) => text(utf8.encode(JSON.stringify(value)));
  const claim = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: origin, exp: Math.floor((Date.now() + 12 * HOUR) / 1000), sub })}`;
  const header = `vapid t=${claim}.${text(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8.encode(claim)))}, k=${publicKey}`;
  known.set(origin, { header, until: Date.now() + 6 * HOUR });
  return header;
}

/** Hands one message to the push service of a device. gone means that the person turned notices off there, or removed the page. */
export async function push(workspace: Workspace, device: Device, message: string, send: typeof fetch): Promise<{ error: string | null; gone?: boolean }> {
  const response = await send(device.endpoint, {
    method: "POST",
    headers: { "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: String(KEEP_S), Urgency: "high", Authorization: await authorization(workspace, device.endpoint) },
    body: await encrypt(device, message),
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  await response.body?.cancel();
  if (response.status === 404 || response.status === 410) return { error: "Notices are turned off on this device", gone: true };
  return { error: response.status >= 300 ? `HTTP ${response.status}` : null };
}
