import { createHmac, timingSafeEqual } from "node:crypto";
import { fail } from "./errors.ts";
import { sha256 } from "./ids.ts";
import type { Data, Inbox, Signature } from "./types.ts";

/** What other services send in. Who sent it is proven before anything in it is looked at. */

/** pairs: t=…,v1=… in one header. listed: v1,… v1,… with a key in base64. */
interface Known extends Signature { form?: "pairs" | "listed"; each?: string; once?: string }

const pairs = (header: string, id?: string): Known => ({ header, form: "pairs", signed: "{timestamp}.{body}", ...(id ? { id } : {}) });
const standard = (prefix: string): Known => ({ header: `${prefix}-signature`, form: "listed", encoding: "base64", signed: "{id}.{timestamp}.{body}", timestamp: `${prefix}-timestamp`, id: `${prefix}-id` });

export const SIGNATURES: Record<string, Known> = {
  stripe: { ...pairs("Stripe-Signature"), once: "id" },
  line: { header: "X-Line-Signature", encoding: "base64", each: "events", once: "webhookEventId" },
  github: { header: "X-Hub-Signature-256", prefix: "sha256=", id: "X-GitHub-Delivery" },
  slack: { header: "X-Slack-Signature", prefix: "v0=", signed: "v0:{timestamp}:{body}", timestamp: "X-Slack-Request-Timestamp", once: "event_id" },
  /** standardwebhooks.com, which many services follow. */
  standard: standard("webhook"),
  svix: standard("svix"),
  /** The hooks of another Banto. */
  banto: pairs("Banto-Signature", "Banto-Message"),
};

export const wayOf = (inbox: Inbox): Known => {
  const known: Known = typeof inbox.verify === "string" ? SIGNATURES[inbox.verify]! : inbox.verify;
  return { ...known, ...(inbox.each ? { each: inbox.each } : {}), ...(inbox.once ? { once: inbox.once } : {}) };
};

/** An old notice could have been listened to and sent again. */
const LATE = 5 * 60_000;

const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

/** The id of a notice. When the signature says nothing about the id, anyone could send a copy under another one, so proof is what the signature is of. */
export interface Mark { id: string | null; proof: string | null }

/** Whether the service sent exactly this, just now. If so, what the notice is known by. */
export function genuine(way: Known, secret: string, headers: Headers, body: Uint8Array, now: Date): Mark | null {
  const given = headers.get(way.header) ?? "";
  if (!given || !secret) return null;
  const id = way.id ? headers.get(way.id) : null;
  if (way.token) return same(sha256(given.replace(/^Bearer /i, "")), sha256(secret)) ? { id, proof: null } : null;
  let time = way.timestamp ? (headers.get(way.timestamp) ?? "") : "";
  let marks = [given];
  if (way.form === "pairs") {
    const parts = given.split(",").map((p) => [p.slice(0, p.indexOf("=")).trim(), p.slice(p.indexOf("=") + 1).trim()] as const);
    time = parts.find(([k]) => k === "t")?.[1] ?? "";
    marks = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  } else if (way.form === "listed") marks = given.split(" ").filter((m) => m.startsWith("v1,")).map((m) => m.slice(3));
  else if (way.prefix) {
    if (!given.startsWith(way.prefix)) return null;
    marks = [given.slice(way.prefix.length)];
  }
  if (way.signed?.includes("{timestamp}")) {
    const number = Number(time);
    const at = !time ? NaN : Number.isNaN(number) ? Date.parse(time) : number > 1e11 ? number : number * 1000;
    if (!(Math.abs(now.getTime() - at) <= LATE)) return null;
  }
  const key = way.form === "listed" ? Buffer.from(secret.replace(/^whsec_/, ""), "base64") : secret;
  const mac = createHmac(way.algorithm ?? "sha256", key);
  // The body goes in as the bytes that came. Turned into text and back, some would differ.
  for (const part of (way.signed ?? "{body}").split(/(\{body\}|\{timestamp\}|\{id\})/))
    mac.update(part === "{body}" ? body : part === "{timestamp}" ? time : part === "{id}" ? (id ?? "") : part);
  const encoding = way.encoding ?? "hex";
  const right = mac.digest(encoding);
  if (!marks.some((mark) => same(encoding === "hex" ? mark.toLowerCase() : mark, right))) return null;
  return { id, proof: way.id && !way.signed?.includes("{id}") ? right : null };
}

/** JSON, or what a form sends. */
export function contentOf(type: string, body: Uint8Array): Data {
  const text = new TextDecoder().decode(body);
  if (type.toLowerCase().startsWith("application/x-www-form-urlencoded")) return Object.fromEntries(new URLSearchParams(text));
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object") return value as Data;
  } catch {}
  return fail("invalid", "What was sent is not JSON");
}
