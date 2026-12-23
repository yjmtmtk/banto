import { createHash, randomBytes, randomInt } from "node:crypto";

const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

/** Ids that sort by creation. 9 characters of time, then 12 random ones (60 bits). */
export function newId(prefix: string, now = Date.now()): string {
  let time = "";
  for (let n = now, i = 0; i < 9; i++, n = Math.floor(n / 32)) time = ALPHABET[n % 32] + time;
  return `${prefix}_${time}${Array.from(randomBytes(12), (b) => ALPHABET[b % 32]).join("")}`;
}

/** A short code a person compares by eye. No vowels, so it spells nothing, and no letters that look alike. */
export const newCode = () => Array.from({ length: 9 }, (_, i) => (i === 4 ? "-" : "BCDFGHJKLMNPQRSTVWXZ"[randomInt(20)])).join("");

export const newSecret = (prefix: string) => `${prefix}_${randomBytes(32).toString("base64url")}`;
export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
