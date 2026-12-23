import { canonical } from "./blueprint.ts";
import type { Messages, Voice } from "./messages.ts";
import type { Shop } from "./shop.ts";
import type { Data } from "./types.ts";

/**
 * One request, in words a person can read. The page, the confirmation inside a conversation,
 * and screens built by whoever runs Banto all use this.
 * Every value is plain text for display. Never treat it as HTML.
 */
export interface Row {
  label: string;
  /** null when it was empty before, or when the record is new. */
  before: string | null;
  /** null when the value goes away. */
  after: string | null;
}
export interface View {
  title: string;
  /** Values named by the condition that asked for this confirmation, such as the amount of a refund. */
  key: Row[];
  /** title is empty when the heading of the page already says it. */
  sections: { title: string; rows: Row[]; note?: string }[];
  /** Fields that only record the current time. Not hidden, but kept out of the way. */
  stamps: Row[];
}
type Slip = ReturnType<Shop["slip"]>;
type Def = { label?: string; type?: string; labels?: Record<string, string>; fields?: Record<string, Def> };

/** Characters that change the reading direction could make one value look like another. */
const safe = (v: unknown) => String(v).replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "");
/** Quotes text that someone else may have written, so it cannot pass for our own words. */
const quote = (v: unknown, { t }: Voice) => t("quote", { v: safe(v).replace(/[\p{C}\s]+/gu, " ").replace(/[「」“”]/g, "'").trim().slice(0, 40) });
type Verb = "create" | "update" | "delete" | "add" | "change" | "remove";
const word = (speak: Voice, prefix: "op" | "part" | "term", name: string): string | undefined => speak.all[`${prefix}_${name}` as keyof Messages];

const empty = (v: unknown) => v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length);

/** Splits "Refund (USD)" and 11000 into "Refund" and "11,000 USD". */
function named(name: string, def: Def | undefined): { label: string; unit: string } {
  const label = def?.label ?? name;
  const m = def?.type === "number" || def?.type === "formula" || def?.type === "rollup" ? /^(.+?) ?[（(]([^（()）]{1,4})[）)]$/.exec(label) : null;
  return m ? { label: safe(m[1]), unit: ` ${m[2]}` } : { label: safe(label), unit: "" };
}

function value(def: Def | undefined, v: unknown, slip: Slip, speak: Voice): string {
  const { t, locale } = speak;
  if (empty(v)) return t("none");
  if (Array.isArray(v)) return v.map((x) => value(def, x, slip, speak)).join(t("comma"));
  if (typeof v === "boolean") return t(v ? "yes" : "no");
  if (typeof v === "number") return `${v.toLocaleString(locale)}${named("", def).unit}`;
  if (typeof v === "object") return Object.entries(v as Data).map(([n, x]) => value(def?.fields?.[n], x, slip, speak)).join(" / ");
  const text = String(v);
  if (/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(text)) return moment(text, slip.shop.timezone, speak);
  return safe(def?.labels?.[text] ?? slip.names?.[text] ?? text);
}

export const moment = (iso: string, timeZone: string, { locale }: Voice) =>
  new Intl.DateTimeFormat(locale, { timeZone, year: "numeric", month: "short", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso));

function row(name: string, def: Def | undefined, before: Data | null, after: Data | null, slip: Slip, speak: Voice): Row {
  return {
    label: named(name, def).label,
    before: before && !(after && empty(before[name])) ? value(def, before[name], slip, speak) : null,
    after: after ? value(def, after[name], slip, speak) : null,
  };
}

/** The places where two JSON values differ, at the finest grain. */
function leaves(a: unknown, b: unknown, path = ""): [string, unknown, unknown][] {
  if (canonical(a ?? null) === canonical(b ?? null)) return [];
  const map = (v: unknown): v is Data => !!v && typeof v === "object" && !Array.isArray(v);
  if (!map(a) || !map(b)) return [[path, a, b]];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => leaves(a[k], b[k], path ? `${path}.${k}` : k));
}

/** Always shows the original name too, because a label alone can be misleading. */
function blueprint(changes: { path: string; kind: string; careful: boolean; before?: unknown; after?: unknown }[], speak: Voice): View["sections"] {
  const { t } = speak;
  const raw = (v: unknown) =>
    v === null || v === undefined ? t("none") : v === true ? t("allow") : v === false ? t("deny") : v === "ask" ? t("askPerson") : safe(typeof v === "string" ? v : JSON.stringify(v));
  const rest = changes.filter((c) => !c.careful).length;
  const list = changes.filter((c) => c.careful).map((c) => {
    const [part = "", ...name] = c.path.split(".");
    const kind = word(speak, "part", part) ?? part;
    const label = (c.before as Def | null)?.label ?? (c.after as Def | null)?.label;
    const what = name.length ? t("part", { kind, label: label ? quote(label, speak) : "", name: safe(name.join(".")) }).replace(/ {2,}/g, " ") : kind;
    return {
      title: t(c.kind as Verb, { what }),
      rows: leaves(c.before, c.after).map(([path, a, b]) => ({ label: word(speak, "term", path) ?? (path ? safe(path) : t("whole")), before: raw(a), after: raw(b) })),
    };
  });
  return rest ? [...list, { title: t("others", { n: rest }), rows: [] }] : list;
}

function section(c: Data, slip: Slip, stamps: Row[], speak: Voice): View["sections"] {
  const { t } = speak;
  const only = (label: keyof Messages, after: unknown): Row => ({ label: t(label), before: null, after: safe(after) });
  if (c.changes) return blueprint(c.changes as Parameters<typeof blueprint>[0], speak);
  if (c.collection) {
    const def = slip.words?.[String(c.collection)];
    const [before, after] = [c.before, c.after] as (Data | null)[];
    const rows: Row[] = [];
    for (const n of Object.keys(after ?? before ?? {})) {
      if (!(before && after) && empty((after ?? before)![n])) continue;
      const f = def?.fields[n];
      (after && f?.type === "datetime" && after[n] === slip.now ? stamps : rows).push(row(n, f, before!, after!, slip, speak));
    }
    const what = t("record", { collection: safe(def?.label ?? c.collection), title: c.title ? quote(c.title, speak) : "" }).trim();
    return [{ title: t(c.kind as Verb, { what }), rows }];
  }
  const member = c.member as Data | undefined;
  if (member?.id)
    return [{
      title: t("member"),
      rows: [only("memberName", `${String(member.name)} (${String(member.id)})`), only("role", member.role), only("kind", t(member.kind === "agent" ? "agent" : "person")), ...(member.disabled ? [only("state", t("disabled"))] : [])],
    }];
  if (c.invited) return [{ title: t("invited"), rows: [only("memberName", c.name), only("role", c.role)], note: t("invitedNote") }];
  if (c.issuedKey) return [{ title: t("newKey"), rows: [only("keyFor", c.member)], note: t("newKeyNote") }];
  if (c.revokedKey) return [{ title: t("oldKey"), rows: [only("keyFor", c.member), only("key", c.revokedKey)] }];
  if (c.purged) return [{ title: t("purged"), rows: [only("content", c.purged)], note: t("purgedNote") }];
  return [{ title: t("content"), rows: [only("content", JSON.stringify(c))] }];
}

/** Whether a condition that asked for this names the field. Text inside quotes does not count. */
const mentions = (why: string[], name: string) => why.some((w) => new RegExp(`(^|[^\\w.])(before\\.)?${name}\\b`).test(w.replace(/'[^']*'|"[^"]*"/g, "")));

export function view(slip: Slip, speak: Voice): View {
  const { t } = speak;
  const changes = (slip.changes ?? []) as Data[];
  const stamps: Row[] = [];
  const sections = changes.flatMap((c) => section(c, slip, stamps, speak));
  const found: Row[] = [];
  const put = (r: Row) => void (found.some((k) => k.label === r.label && k.after === r.after) || found.push(r));
  for (const [name, def] of Object.entries(slip.given?.fields ?? {}))
    if (mentions(slip.why, `input\\.${name}`) && !empty(slip.given!.input[name])) put(row(name, def as Def, null, slip.given!.input, slip, speak));
  for (const c of changes)
    if (c.collection)
      for (const [name, def] of Object.entries(slip.words?.[String(c.collection)]?.fields ?? {}))
        if (mentions(slip.why, name) && name in ((c.after ?? c.before ?? {}) as Data)) put(row(name, def as Def, c.before as Data | null, c.after as Data | null, slip, speak));
  const key = found.slice(0, 4);

  const action = safe(slip.action ?? word(speak, "op", slip.op) ?? slip.op);
  const target = changes.find((c) => c.collection && c.record === slip.target);
  const label = target ? String(slip.words?.[String(target.collection)]?.label ?? "") : "";
  const records = changes.length > 0 && changes.every((c) => c.collection);
  const title =
    slip.action && target?.title ? t(label && action.startsWith(label) ? "actionOnNamed" : "actionOn", { action, title: quote(target.title, speak) })
    : !slip.action && records && slip.op !== "undo" && changes.length === 1 ? sections[0]!.title
    : !slip.action && records && changes.length > 1 ? t("several", { action, n: changes.length })
    : action;
  return {
    title,
    key,
    // What is already shown large is not repeated below.
    sections: sections.map((s) => ({ ...s, title: s.title === title || (sections.length === 1 && target && slip.action) ? "" : s.title, rows: s.rows.filter((r) => !key.some((k) => k.label === r.label && k.before === r.before && k.after === r.after)) })),
    stamps,
  };
}
