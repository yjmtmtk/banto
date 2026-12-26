import { STAMPS } from "./rights.ts";
import { alike } from "./json.ts";
import type { Messages, Voice } from "./messages.ts";
import { lossOf, WAIT } from "./expiry.ts";
import { DAY, duration } from "./time.ts";
import type { Blueprint, Data, Erase } from "./types.ts";
import { inWords, type Named, namesAt } from "./words.ts";
import type { Workspace } from "./workspace.ts";

/**
 * One request, in words a person can read. The page, the confirmation inside a conversation,
 * and screens built by whoever runs Obanto all use this.
 * Every value is plain text for display. Never treat it as HTML.
 */
export interface Row {
  label: string;
  /** null when it was empty before, or when the record is new. */
  before: string | null;
  /** null when the value goes away. */
  after: string | null;
  /** The same thing as it is written in the blueprint, when before and after put a condition into words. Show it too. */
  code?: string;
}
interface View {
  title: string;
  /** Values named by the condition that asked for this confirmation, such as the amount of a refund. */
  key: Row[];
  /** title is empty when the heading of the page already says it. */
  sections: { title: string; rows: Row[]; note?: string }[];
  /** Fields that only record the current time. Not hidden, but kept out of the way. */
  stamps: Row[];
}
export type Slip = ReturnType<Workspace["requests"]["slip"]>;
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
  if (/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(text)) return moment(text, slip.workspace.timezone, speak);
  return safe(def?.labels?.[text] ?? slip.names?.[text] ?? text);
}

export const moment = (iso: string, timeZone: string, { locale }: Voice) =>
  new Intl.DateTimeFormat(locale, { timeZone, year: "numeric", month: "short", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso));

type Term = { from?: string; until?: string } | undefined;
/** A role with from when and until when it holds. Both are as the clock of the workspace shows them. */
function termed(role: string, term: Term, { t, locale }: Voice): string {
  const day = (text: string) => new Intl.DateTimeFormat(locale, { timeZone: "UTC", year: "numeric", month: "short", day: "numeric", weekday: "short", ...(text.length > 10 ? { hour: "numeric", minute: "2-digit" } : {}) } as Intl.DateTimeFormatOptions).format(new Date(text.length > 10 ? `${text.replace(" ", "T")}Z` : text));
  const { from, until } = term ?? {};
  const parts = [...(from ? [t("termFrom", { day: day(from) })] : []), ...(until ? [t(until.length > 10 ? "termUntil" : "termThrough", { day: day(until) })] : [])];
  return parts.length ? t("termed", { role, term: parts.join(t("termJoin")) }) : role;
}

function row(name: string, def: Def | undefined, before: Data | null, after: Data | null, slip: Slip, speak: Voice): Row {
  return {
    label: named(name, def).label,
    before: before && !(after && empty(before[name])) ? value(def, before[name], slip, speak) : null,
    after: after ? value(def, after[name], slip, speak) : null,
  };
}

/** The places where two JSON values differ, at the finest grain. */
function leaves(a: unknown, b: unknown, path = ""): [string, unknown, unknown][] {
  if (alike(a, b)) return [];
  const [x, y] = [a ?? (map(b) ? {} : a), b ?? (map(a) ? {} : b)];
  const open = (v: unknown): v is Data => !!v && typeof v === "object" && !Array.isArray(v);
  if (!open(x) || !open(y)) return [[path, a, b]];
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].flatMap((k) => leaves(x[k], y[k], path ? `${path}.${k}` : k));
}

const map = (v: unknown): v is Data => !!v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length > 0;
const tidy = (v: unknown) => safe(v).replace(/[\p{C}\s]+/gu, " ").replace(/[「」“”]/g, "'").trim().slice(0, 40);

/** Always shows the original name too, because a label alone can be misleading. */
function blueprint(changes: { path: string; kind: string; careful: boolean; before?: unknown; after?: unknown }[], slip: Slip, speak: Voice): View["sections"] {
  const { t } = speak;
  const [old, next] = slip.designs ?? [];
  const show = {
    label: (def: Named) => tidy(named("", def).label),
    value: (def: Named, v: unknown) => (typeof v === "number" ? `${v.toLocaleString(speak.locale, { maximumFractionDigits: 20 })}${named("", def).unit}` : tidy(v)),
  };
  const words = (path: string[], source: string) => {
    const [a, b] = [old, next].map((bp) => (bp && namesAt(path, bp)) || null);
    if (!a && !b) return null;
    return inWords(source, (p) => {
      const [x, y] = [a?.(p) ?? null, b?.(p) ?? null];
      // A field renamed or relabelled in the same change would make the two sides read differently.
      return x && y && !alike(x, y) ? null : (y ?? x);
    }, speak, show);
  };
  const raw = (path: string[], v: unknown) => {
    if (v === null || v === undefined) return t("none");
    if (v === "*") return t("everyField");
    if (typeof v !== "boolean") return v === "ask" ? t("askPerson") : safe(typeof v === "string" ? v : JSON.stringify(v));
    if (path[0] !== "roles" && path.includes("ask")) return t(v ? "always" : "none");
    return path.at(-1) === "ask" ? t(v ? "always" : "none") : path.at(-1) === "faceId" ? t(v ? "yes" : "no") : t(v ? "allow" : "deny");
  };
  /** What a role sees, by the names of the fields. Two long lists side by side hide the one that is new, so then only what differs is said. */
  const listed = (path: string[], a: unknown, b: unknown): { before: string | null; after: string } | null => {
    if (path[0] !== "roles" || path.at(-1) !== "fields") return null;
    const label = (f: unknown) => { const own = (next ?? old)?.collections[path[3]!]?.fields[String(f)]?.label ?? old?.collections[path[3]!]?.fields[String(f)]?.label; return safe(own ? `${own} (${String(f)})` : f); };
    const say = (v: unknown) => (Array.isArray(v) ? [...(STAMPS.every((f) => v.includes(f)) ? [...v.filter((f) => !STAMPS.includes(String(f))).map(label), t("allStamps")] : v.map(label))].join(t("comma")) : v === "*" ? t("everyField") : t("none"));
    if (!Array.isArray(a) || !Array.isArray(b)) return { before: say(a), after: say(b) };
    const [more, less] = [b.filter((f) => !a.includes(f)), a.filter((f) => !b.includes(f))];
    return { before: null, after: [more.length ? t("listMore", { v: say(more) }) : "", less.length ? t("listLess", { v: say(less) }) : ""].filter(Boolean).join(" / ") || say(b) };
  };
  const line = (at: string[], path: string, a: unknown, b: unknown): Row => {
    const full = [...at, ...(path ? path.split(".") : [])];
    const last = full.at(-1)!;
    const label = word(speak, "term", path) ?? (at.at(-1) === "ask" ? word(speak, "op", path) : undefined) ?? (path && word(speak, "term", last) ? t("part", { kind: word(speak, "term", last)!, label: "", name: safe(path) }) : path ? safe(path) : (word(speak, "term", last) ?? t("whole")));
    const plain = { label, ...(listed(full, a, b) ?? { before: raw(full, a), after: raw(full, b) }) };
    const [x, y] = [a, b].map((v) => (typeof v === "string" ? words(full, v) : null));
    // Both sides in words, or neither: a sentence next to an expression is harder to compare than two expressions.
    if ((typeof a === "string" && !x) || (typeof b === "string" && !y) || (!x && !y) || x === y) return plain;
    const code = [a, b].filter((v) => typeof v === "string").map(safe).join(" → ");
    return { label, before: x ?? plain.before, after: y ?? plain.after, code };
  };
  /** What a collection erases by itself, with all that is so where nothing is said, and the fields by their names. */
  const told = ([collection = "", key, ...more]: string[], v: unknown, bp: Blueprint | undefined): unknown => {
    if (!map(v) || more.length || (key ?? "erase") !== "erase") return v;
    if (key === undefined) return map(v.erase) ? { ...v, erase: told([collection, "erase"], v.erase, bp) } : v;
    const { when, wait, deleted } = v as Erase;
    const fields = lossOf(v as Erase);
    const days = (text: string) => t("dayCount", { n: (duration(text)! / DAY).toLocaleString(speak.locale, { maximumFractionDigits: 1 }) });
    const label = (f: string) => show.label({ label: bp?.collections[collection]?.fields[f]?.label ?? f });
    return {
      ...(when === undefined ? {} : { when, wait: days(wait ?? WAIT), goes: fields ? Object.entries(fields).map(([f, to]) => (to === null ? label(f) : t("eraseField", { field: label(f), v: tidy(to) }))).join(t("comma")) : t("eraseWhole") }),
      ...(deleted === undefined ? {} : { deleted: days(deleted) }),
    };
  };
  const rest = changes.filter((c) => !c.careful).length;
  const list = changes.filter((c) => c.careful).map((c) => {
    const at = c.path.split(".");
    const [part = "", ...name] = at;
    const kind = word(speak, "part", part) ?? part;
    const label = (c.before as Def | null)?.label ?? (c.after as Def | null)?.label;
    const what = name.length ? t("part", { kind, label: label ? quote(label, speak) : "", name: safe(name.join(".")) }).replace(/ {2,}/g, " ") : kind;
    // Something new or removed is listed item by item too, not as one block of JSON.
    const [before, after] = [c.before ?? (map(c.after) ? {} : null), c.after ?? (map(c.before) ? {} : null)].map((v, i) => (part === "collections" ? told(name, v, i ? next : old) : v));
    return { title: t(c.kind as Verb, { what }), rows: leaves(before, after).map(([path, a, b]) => {
      const row = line(at, path, a, b);
      return map(c.after) && c.before == null ? { ...row, before: null } : map(c.before) && c.after == null ? { ...row, after: null } : row;
    }) };
  });
  return rest ? [...list, { title: t("others", { n: rest }), rows: [] }] : list;
}

/** What new rules would erase as things are now, by the names of a few records. */
function due(erases: Data[], slip: Slip, speak: Voice): View["sections"] {
  const { t } = speak;
  if (!erases.length) return [];
  const rows = erases.map((one): Row => {
    const collection = String(one.collection);
    const such = (one.titles as string[] | undefined)?.filter(Boolean).slice(0, 3).map((title) => quote(title, speak)).join(t("comma"));
    const count = (n: unknown) => ({ n: Number(n).toLocaleString(speak.locale), such: such ? t("erasesSuch", { v: such }) : "" });
    const said = [
      ...(one.due ? [t("erasesNow", { ...count(one.due), day: new Intl.DateTimeFormat(speak.locale, { timeZone: slip.workspace.timezone, year: "numeric", month: "short", day: "numeric" }).format(new Date(String(one.from))) })] : []),
      ...(one.deleted ? [t("erasesOld", one.due ? { ...count(one.deleted), such: "" } : count(one.deleted))] : []),
    ];
    return { label: safe((slip.designs?.[1] ?? slip.designs?.[0])?.collections[collection]?.label ?? collection), before: null, after: said.join(" / ") || t("erasesNone") };
  });
  return [{ title: t("erases"), rows, note: t("erasesNote") }];
}

function section(c: Data, slip: Slip, stamps: Row[], speak: Voice): View["sections"] {
  const { t } = speak;
  const only = (label: keyof Messages, after: unknown): Row => ({ label: t(label), before: null, after: safe(after) });
  if (c.changes) return [...blueprint(c.changes as Parameters<typeof blueprint>[0], slip, speak), ...due((c.erases ?? []) as Data[], slip, speak)];
  if (c.purged) {
    if (!c.collection) return [{ title: t("purged"), rows: [only("content", c.purged)], note: t("purgedNote") }];
    const { purged: _, ...gone } = c;
    return section(gone, slip, stamps, speak).map((s) => ({ ...s, title: t("actionOn", { action: t("op_purge"), title: s.title }), note: t("purgedNote") }));
  }
  // Something the reader has no part in. The page says that there is more.
  if (c.kind && !c.collection) return [];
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
    return [{ title: c.kind ? t(c.kind as Verb, { what }) : what, rows }];
  }
  const member = c.member as Data | undefined;
  if (member?.id)
    return [{
      title: t("member"),
      rows: [only("memberName", `${String(member.name)} (${String(member.id)})`), only("role", ((member.roles as string[] | undefined) ?? [member.role]).flatMap((role) => [(member.terms as Data | undefined)?.[String(role)]].flat().map((term) => termed(String(role), term as Term, speak))).join(", ")), only("kind", t(member.kind === "agent" ? "agent" : "person")), ...(member.disabled ? [only("state", t("disabled"))] : [])],
    }];
  // Of an earlier version. Its title is all there is left to say.
  if (c.shortcut) return [{ title: "", rows: [only("memberName", (c.shortcut as Data).title)] }];
  if (c.invited) return [{ title: t(c.added ? "invitedNew" : "invited"), rows: [only("memberName", c.name), only("role", c.terms ? (c.terms as { role: string; from?: string; until?: string }[]).map((one) => termed(safe(one.role), one, speak)).join(", ") : c.role)], note: t("invitedNote") }];
  if (c.issuedKey) return [{ title: t("newKey"), rows: [only("keyFor", c.member)], note: t("newKeyNote") }];
  if (c.revokedKey) return [{ title: t("oldKey"), rows: [only("keyFor", c.member), only("key", c.revokedKey)] }];
  if (c.scheduled) return [{ title: t("scheduled"), rows: [...((c.scheduled as Data).name ? [only("memberName", (c.scheduled as Data).name)] : []), { label: t("scheduledAt"), before: null, after: moment(String((c.scheduled as Data).at), slip.workspace.timezone, speak) }] }];
  if (c.deletedFile) return [{ title: t("fileDeleted"), rows: [only("file", c.size ? `${String(c.name)} (${String(c.size)})` : c.deletedFile), ...(c.stillNamed ? [only("content", t("fileStillNamed", { n: Number(c.stillNamed) }))] : [])], note: t("fileDeletedNote") }];
  if (c.stillBroken) return [{ title: t("stillBroken"), rows: (c.stillBroken as Data[]).map((one) => only("content", [one.title || one.id, one.message].join(": "))), note: t("stillBrokenNote") }];
  if (c.imported) {
    const { file, collection, ...counts } = c.imported as Data;
    const count = (label: keyof Messages, n: unknown) => (n ? [only(label, Number(n).toLocaleString(speak.locale))] : []);
    const { created, updated, misfits, returned, left, tried, of, locked } = counts;
    const fields = slip.words?.[String(collection)]?.fields;
    return [{ title: t("imported"), rows: [only("file", file), only("into", slip.words?.[String(collection)]?.label ?? collection), ...count("rowsNew", created), ...count("rowsChanged", updated), ...count("rowsLeft", misfits), ...count("rowsBack", returned), ...count("rowsStay", left), ...(tried ? [only("rowsTried", t("rowsTriedOf", { n: Number(tried).toLocaleString(speak.locale), of: Number(of).toLocaleString(speak.locale) }))] : []), ...(Array.isArray(locked) ? [only("rowsLocked", locked.map((n) => fields?.[n]?.label ?? n).join(speak.t("comma")))] : [])], ...(returned === undefined ? { note: t("importedNote") } : {}) }];
  }
  return [{ title: t("content"), rows: [only("content", JSON.stringify(c))] }];
}

/** Whether a condition that asked for this names the field. Text inside quotes does not count. */
const mentions = (why: string[], name: string) => why.some((w) => new RegExp(`(^|[^\\w.])(before\\.|input\\.)?${name}\\b`).test(w.replace(/'[^']*'|"[^"]*"/g, "")));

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
