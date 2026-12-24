import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

const written = (n: bigint, length: number) => Array.from({ length }, (_, i) => ALPHABET[Number((n >> BigInt(5 * (length - 1 - i))) & 31n)]).join("");
/** Asked for one by one, random numbers would take longer than writing the record they are for. None is used twice. */
let pool = Buffer.alloc(0);
const random = (bits: number) => {
  if (!pool.length) pool = randomBytes(1024);
  const taken = pool.readBigUInt64BE();
  pool = pool.subarray(8);
  return taken >> BigInt(64 - bits);
};
let last = { now: 0, rest: 0n };

/**
 * Ids that sort by creation. 9 characters of time, then 12 (60 bits) that nobody can guess. Those made in one millisecond go up from the first one,
 * by a random step, so that the lines of an order stay in the order they were written.
 */
export function newId(prefix: string, now = Date.now()): string {
  last = { now, rest: now === last.now ? last.rest + random(32) + 1n : random(59) };
  return `${prefix}_${written(BigInt(now), 9)}${written(last.rest, 12)}`;
}

/** A short code a person compares by eye. No vowels, so it spells nothing, and no letters that look alike. */
export const newCode = () => Array.from({ length: 9 }, (_, i) => (i === 4 ? "-" : "BCDFGHJKLMNPQRSTVWXZ"[randomInt(20)])).join("");

export const newSecret = (prefix: string) => `${prefix}_${randomBytes(32).toString("base64url")}`;
export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** What only whoever knows the secret can write under a text. */
export const signed = (secret: string, text: string) => createHmac("sha256", secret).update(text).digest("base64url");
/** Whether two secrets are the same, without telling by the time it takes how much of them is. */
export function same(a: string, b: string): boolean {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
}
