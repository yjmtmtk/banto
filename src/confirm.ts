import { createHmac, timingSafeEqual } from "node:crypto";
import { canonical } from "./blueprint.ts";
import { newSecret } from "./ids.ts";
import type { Shop } from "./shop.ts";
import type { Data } from "./types.ts";

/**
 * 会話の中で、人に確かめる。
 * 尋ねる文はここで作り、AI には作らせない。人が答えるのは、台帳に書き留めた 1 件の変化に対してだけ。
 */
const LIVE_MS = 15 * 60_000;
/** これより早い「断る」は、人が読んだのではなく、アプリが見せられなかったものとみなす。 */
const TOO_FAST_MS = 1500;
/** 会話の中で読みきれる長さ。超えるものは、ページで見てもらう。 */
const MESSAGE_MAX = 1200;

const KINDS: Record<string, string> = { create: "作る", update: "変える", delete: "消す", add: "足す", change: "変える", remove: "消す" };
/** 値は、よその人が書いた文かもしれない。改行や見えない文字で、尋ねる文のふりをさせない。 */
const clean = (v: unknown) => String(v).replace(/[\p{C}\p{Z}\s]+/gu, " ").replace(/[「」]/g, "'").trim();

type Slip = ReturnType<Shop["slip"]>;

function value(field: Data | undefined, v: unknown, slip: Slip): string {
  if (v === null || v === undefined || v === "") return "なし";
  if (typeof v === "boolean") return v ? "はい" : "いいえ";
  if (typeof v === "number") return v.toLocaleString("ja-JP");
  if (typeof v === "object") return `「${clean(JSON.stringify(v))}」`;
  const text = String(v);
  if (/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(text)) return new Intl.DateTimeFormat("ja-JP", { timeZone: slip.shop.timezone, dateStyle: "medium", timeStyle: "short" }).format(new Date(text));
  return `「${clean((field?.labels as Record<string, string> | undefined)?.[text] ?? slip.names?.[text] ?? text)}」`;
}

function line(change: Data, slip: Slip): string {
  if (change.changes) {
    const parts = change.changes as { path: string; kind: string; careful: boolean; before?: unknown; after?: unknown }[];
    const rest = parts.filter((p) => !p.careful).length;
    return [
      ...parts.filter((p) => p.careful).map((p) => `設計図の ${p.path} を${KINDS[p.kind]}: ${leaves(p.before, p.after).map(([at, a, b]) => `${at ? `${at} を ` : ""}${raw(a)} から ${raw(b)} に`).join("、")}`),
      ...(rest ? [`ほかに、元に戻せる変更が ${rest} 件`] : []),
    ].join("。");
  }
  const member = change.member as Data | undefined;
  if (member?.id) return `名前 ${raw(member.name)}（${raw(member.id)}）、役割 ${raw(member.role)}、種類 ${member.kind === "agent" ? "AI・プログラム" : "人"}${member.disabled ? "、停止する" : ""}`;
  if (change.revokedKey) return `${raw(change.member)} の鍵 ${raw(change.revokedKey)} を使えなくする`;
  if (change.purged) return `${raw(change.purged)} を、帳簿の中身も含めて消す。元には戻せない`;
  if (!change.collection) return clean(JSON.stringify(change));
  const def = (slip.words?.[String(change.collection)] ?? { label: change.collection, fields: {} }) as { label: string; fields: Record<string, Data> };
  const [before, after] = [change.before, change.after] as (Data | null)[];
  const fields = Object.keys(after ?? before ?? {}).filter((n) => (before && after) || (after ?? before)![n] !== null).map((n) => {
    const f = def.fields[n];
    const name = String(f?.label ?? n);
    return before && after ? `${name}を${value(f, before[n], slip)}から${value(f, after[n], slip)}に` : `${name} ${value(f, (after ?? before)![n], slip)}`;
  });
  return `${def.label}${change.title ? `「${clean(change.title)}」` : ""}を${KINDS[String(change.kind)]}: ${fields.join("、")}`;
}

const raw = (v: unknown) => (v === null || v === undefined ? "なし" : clean(typeof v === "string" ? v : JSON.stringify(v)));
function leaves(a: unknown, b: unknown, path = ""): [string, unknown, unknown][] {
  if (canonical(a ?? null) === canonical(b ?? null)) return [];
  const map = (v: unknown): v is Data => !!v && typeof v === "object" && !Array.isArray(v);
  if (!map(a) || !map(b)) return [[path, a, b]];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => leaves(a[k], b[k], path ? `${path}.${k}` : k));
}

/** 会話の中で見せる文。読みきれないとき、頼んだ側に見せない内容があるときは null。 */
export function question(slip: Slip): string | null {
  if (slip.hidden || !slip.changes) return null;
  const text = `${slip.title}。${(slip.changes as Data[]).map((c) => line(c, slip)).join("。")}。${slip.reason ? `AI の説明: 「${clean(slip.reason)}」。` : ""}認めると、すぐに実行します。`;
  return text.length > MESSAGE_MAX ? null : text;
}

export type Mode = "form" | "url";
/** 誰の、どの接続の、どの呼び出しへの、どの伺いか。1 つでも違えば使えない。 */
const seal = (shop: Shop, parts: string[], call: unknown) =>
  createHmac("sha256", shop.hookSecret).update(`confirm:${parts.join(":")}:${canonical(call)}`).digest("base64url");

export function issue(shop: Shop, ask: string, mode: Mode, connection: string, call: unknown): string {
  const parts = [ask, mode, String(Date.now()), newSecret("n")];
  return [...parts, seal(shop, [...parts, connection], call)].join(".");
}

export function redeem(shop: Shop, state: unknown, connection: string, call: unknown): { ask: string; mode: Mode; fast: boolean; expired: boolean } | null {
  const [ask = "", mode = "", at = "", nonce = "", sign = ""] = String(state).split(".");
  const [right, given] = [Buffer.from(seal(shop, [ask, mode, at, nonce, connection], call)), Buffer.from(sign)];
  if (right.length !== given.length || !timingSafeEqual(right, given)) return null;
  const age = Date.now() - Number(at);
  return { ask, mode: mode as Mode, fast: age < TOO_FAST_MS, expired: age > LIVE_MS };
}
