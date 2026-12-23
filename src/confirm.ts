import { createHmac, timingSafeEqual } from "node:crypto";
import { canonical } from "./blueprint.ts";
import { newSecret } from "./ids.ts";
import type { Voice } from "./messages.ts";
import type { Shop } from "./shop.ts";
import { type Row, view } from "./view.ts";

/**
 * 会話の中で、人に確かめる。
 * 尋ねる文はここで作り、AI には作らせない。人が答えるのは、台帳に書き留めた 1 件の変化に対してだけ。
 */
const LIVE_MS = 15 * 60_000;
/** これより早い「断る」は、人が読んだのではなく、アプリが見せられなかったものとみなす。 */
const TOO_FAST_MS = 1500;
/** 会話の中で読みきれる長さ。超えるものは、ページで見てもらう。 */
const MESSAGE_MAX = 1200;

/** A value may be text a stranger wrote. Line breaks, invisible characters and quotes must not let it pass for our question. */
const clean = (v: unknown) => String(v).replace(/[\p{C}\p{Z}\s]+/gu, " ").replace(/[「」“”]/g, "'").trim();
/** The quotes in a heading are ours: view() has already taken them out of the values. */
const heading = (v: string) => v.replace(/[\p{C}\p{Z}\s]+/gu, " ").trim();

/** The question shown inside a conversation, or null when it is too long to read there or part of it is hidden. */
export function question(slip: ReturnType<Shop["slip"]>, speak: Voice): string | null {
  if (slip.hidden || !slip.changes) return null;
  const { t } = speak;
  const stop = speak.lang === "ja" ? "。" : ". ";
  /** Everything but a plain number is quoted. */
  const say = (v: string | null) => (v === null || v === t("none") ? t("none") : /^-?[\d.,\s]+( [^\s\d]{1,4})?$/.test(v) ? v : t("quote", { v: clean(v) }));
  const phrase = (r: Row) => said(r) + (r.code ? ` (${t("asWritten", { code: clean(r.code) })})` : "");
  const said = (r: Row) => r.before === null || r.after === null
    ? t("is", { label: clean(r.label), value: say(r.after ?? r.before) })
    : t("fromTo", { label: clean(r.label), before: say(r.before), after: say(r.after) });
  const v = view(slip, speak);
  const rows = (list: Row[]) => list.map(phrase).join(t("comma"));
  const text = [
    heading(v.title),
    rows(v.key),
    ...v.sections.map((s) => [heading(s.title), rows(s.rows)].filter(Boolean).join(": ")),
    v.stamps.length ? t("stamps", { fields: v.stamps.map((r) => clean(r.label)).join(t("comma")) }) : "",
    slip.reason ? t("aiSays", { reason: t("quote", { v: clean(slip.reason) }) }) : "",
    t("runsAtOnce"),
  ].filter(Boolean).join(stop);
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
