import { createHmac, timingSafeEqual } from "node:crypto";
import { canonical } from "./blueprint.ts";
import { newSecret } from "./ids.ts";
import type { Voice } from "./messages.ts";
import type { Workspace } from "./workspace.ts";
import { type Row, view } from "./view.ts";

/**
 * Asks a person inside the conversation.
 * The question is written here, never by the AI. The answer only counts for the one change on record.
 */
const LIVE_MS = 15 * 60_000;
/** A refusal faster than this came from an app that could not show the question, not from a person. */
const TOO_FAST_MS = 1500;
/** As long as can be read in a conversation. Anything longer goes to the page. */
const MESSAGE_MAX = 1200;

/** A value may be text a stranger wrote. Line breaks, invisible characters and quotes must not let it pass for our question. */
const clean = (v: unknown) => String(v).replace(/[\p{C}\p{Z}\s]+/gu, " ").replace(/[「」“”]/g, "'").trim();
/** The quotes in a heading are ours: view() has already taken them out of the values. */
const heading = (v: string) => v.replace(/[\p{C}\p{Z}\s]+/gu, " ").trim();

/** The question shown inside a conversation, or null when it is too long to read there or part of it is hidden. */
export function question(slip: ReturnType<Workspace["slip"]>, speak: Voice): string | null {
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
/** Ties an answer to one request, one connection and one call. If any differs, it does not count. */
const seal = (workspace: Workspace, parts: string[], call: unknown) =>
  createHmac("sha256", workspace.hookSecret).update(`confirm:${parts.join(":")}:${canonical(call)}`).digest("base64url");

export function issue(workspace: Workspace, ask: string, mode: Mode, connection: string, call: unknown): string {
  const parts = [ask, mode, String(Date.now()), newSecret("n")];
  return [...parts, seal(workspace, [...parts, connection], call)].join(".");
}

export function redeem(workspace: Workspace, state: unknown, connection: string, call: unknown): { ask: string; mode: Mode; fast: boolean; expired: boolean } | null {
  const [ask = "", mode = "", at = "", nonce = "", sign = ""] = String(state).split(".");
  const [right, given] = [Buffer.from(seal(workspace, [ask, mode, at, nonce, connection], call)), Buffer.from(sign)];
  if (right.length !== given.length || !timingSafeEqual(right, given)) return null;
  const age = Date.now() - Number(at);
  return { ask, mode: mode as Mode, fast: age < TOO_FAST_MS, expired: age > LIVE_MS };
}
