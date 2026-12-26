import { sha256 } from "./ids.ts";
import type { Actor, Data } from "./types.ts";
import type { Workspace } from "./workspace.ts";

/** Who somebody is, for an app made elsewhere, signed so that the app can check it by itself (OpenID Connect). */
const RSA = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
/** Only for the moment of signing in. How long the app keeps somebody in is its own matter. */
const TOKEN_S = 600;
const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** RS256 is what every library can check. The key is made the first time an app needs it. */
async function signKey(workspace: Workspace): Promise<JsonWebKey> {
  let kept = workspace.people.signKey();
  if (!kept) {
    const pair = (await crypto.subtle.generateKey({ ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, ["sign", "verify"])) as { privateKey: CryptoKey };
    kept = workspace.people.signKey(JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey)))!;
  }
  return JSON.parse(kept) as JsonWebKey;
}
const nameOf = (jwk: JsonWebKey) => sha256(jwk.n!).slice(0, 16);

/** The half of the key that everyone may have. */
export async function keysOf(workspace: Workspace): Promise<Data> {
  const jwk = await signKey(workspace);
  return { keys: [{ kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", use: "sig", kid: nameOf(jwk) }] };
}

/** All that an app hears of a person. */
export const givenTo = (workspace: Workspace, { id, name, role, roles }: Actor): Data => ({
  sub: id, name, preferred_username: id, role, role_name: workspace.blueprint.roles?.[role]?.label ?? role, roles: roles ?? [role],
});

export async function signedAs(workspace: Workspace, person: Actor, to: { iss: string; aud: string; at: number; nonce?: string | undefined }): Promise<string> {
  const jwk = await signKey(workspace);
  const now = Math.floor(Date.now() / 1000);
  const body = `${encoded({ alg: "RS256", typ: "JWT", kid: nameOf(jwk) })}.${encoded({ iss: to.iss, aud: to.aud, iat: now, exp: now + TOKEN_S, auth_time: Math.floor(to.at / 1000), ...(to.nonce ? { nonce: to.nonce } : {}), ...givenTo(workspace, person) })}`;
  const key = await crypto.subtle.importKey("jwk", jwk, RSA, false, ["sign"]);
  return `${body}.${Buffer.from(await crypto.subtle.sign(RSA.name, key, Buffer.from(body))).toString("base64url")}`;
}
