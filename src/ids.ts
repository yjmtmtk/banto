import { createHash, randomBytes } from "node:crypto";

const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

/** 作られた順に並ぶ id。前半 9 文字が時刻、後半 12 文字（60 ビット）が乱数。 */
export function newId(prefix: string, now = Date.now()): string {
  let time = "";
  for (let n = now, i = 0; i < 9; i++, n = Math.floor(n / 32)) time = ALPHABET[n % 32] + time;
  return `${prefix}_${time}${Array.from(randomBytes(12), (b) => ALPHABET[b % 32]).join("")}`;
}

export const newSecret = (prefix: string) => `${prefix}_${randomBytes(32).toString("base64url")}`;
export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
