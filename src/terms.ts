import { fail } from "./errors.ts";
import { alike } from "./json.ts";
import type { Data } from "./types.ts";
import { DAY, isDate, localDate, localTime, normalizeDateTime } from "./time.ts";

/**
 * Roles somebody has only for a time. A role is there from its first moment to its last because whoever asks who a member is works it out by the clock,
 * not because something takes it away in time: after a stop, or with a job that failed, nobody has more than they were given.
 *
 * The columns role and roles hold what has neither beginning nor end, and terms holds all of them. So an engine from before 0.42.0, which does not know
 * terms, gives somebody less than they have, and never a role for ever that was to end.
 */
/** A role can be there several times, with a gap in between: for somebody who is away and comes back. */
export interface Span { role: string; from: string | null; until: string | null }
interface Term { from?: string; until?: string }
/** At most this many of one role. */
const SPANS = 20;

/** What a row of members says of the roles somebody has, had, or will have. The main one is first. */
export function spansOf(row: Data): Span[] {
  if (row.terms) return (JSON.parse(String(row.terms)) as [string, string | null, string | null][]).map(([role, from, until]) => ({ role, from, until }));
  return (row.roles ? (JSON.parse(String(row.roles)) as string[]) : [String(row.role)]).map((role) => ({ role, from: null, until: null }));
}
const limited = ({ from, until }: Span) => from !== null || until !== null;
export const ended = ({ until }: Span, at: string) => until !== null && until <= at;
/** The roles that hold at a moment. */
export const inEffect = (spans: Span[], at: string): string[] => spans.filter((s) => !ended(s, at) && (s.from === null || s.from <= at)).map((s) => s.role);
/** Whether there is still one that holds, or will. */
export const lasting = (spans: Span[], at: string) => spans.some((s) => !ended(s, at));
/** When it is next different. */
export const nextTurn = (spans: Span[], at: string): string | null => spans.flatMap(({ from, until }) => [from, until]).filter((t): t is string => t !== null && t > at).sort()[0] ?? null;

/** The columns of a row. */
export function stored(spans: Span[], at: string) {
  const always = spans.filter((s) => !limited(s)).map((s) => s.role);
  return {
    role: always[0] ?? "", roles: always.length > 1 ? JSON.stringify(always) : null,
    ...(spans.some(limited) ? { terms: JSON.stringify(spans.map(({ role, from, until }) => [role, from, until])), turnsAt: nextTurn(spans, at) } : { terms: null, turnsAt: null }),
  };
}

/** SQL about a row m of members: whether a role with a term holds at the moment that is the parameter at, and is among what more says. */
export const holdsNow = (at: string, more = "") =>
  `EXISTS (SELECT 1 FROM json_each(m.terms) t WHERE (t.value->>1 IS NULL OR t.value->>1 <= ${at}) AND (t.value->>2 IS NULL OR t.value->>2 > ${at})${more && ` AND t.value->>0 ${more}`})`;
/** Rows an earlier version changed since. It writes role and roles only, and these no longer say what terms does. */
export const FORGOTTEN = `terms IS NOT NULL AND CASE role WHEN '' THEN '[]' ELSE coalesce(roles, json_array(role)) END
  IS NOT (SELECT json_group_array(t.value->>0) FROM json_each(terms) t WHERE t.value->>1 IS NULL AND t.value->>2 IS NULL)`;

const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
const dayBefore = (at: string, zone: string) => localDate(new Date(Date.parse(at) - 1), zone);

const text = (at: string, last: boolean, zone: string) => {
  const day = last ? dayBefore(at, zone) : localDate(new Date(at), zone);
  return moment(day, last, zone) === at ? day : localTime(new Date(at), zone);
};
/** When the first of these roles begins that does not hold yet, as it is said. null when none of them comes. */
export function comesBack(spans: Span[], roles: string[], at: string, zone: string): string | null {
  const from = spans.filter((s) => s.from !== null && s.from > at && roles.includes(s.role)).map((s) => s.from!).sort()[0];
  return from === undefined ? null : text(from, false, zone);
}

/** The terms of a member as they are said, and can be sent back: a day stands for all of it, so until is the last one. */
export function said(spans: Span[], zone: string): { terms?: Record<string, Term | Term[]> } {
  const terms: Record<string, Term | Term[]> = {};
  for (const { role, from, until } of spans.filter(limited)) {
    const term = { ...(from ? { from: text(from, false, zone) } : {}), ...(until ? { until: text(until, true, zone) } : {}) };
    terms[role] = terms[role] ? [terms[role], term].flat() : term;
  }
  return Object.keys(terms).length ? { terms } : {};
}
/** To the minute, as it is shown. */
const moment = (value: string, last: boolean, zone: string) => normalizeDateTime(last && isDate(value) ? nextDay(value) : value, zone)?.replace(/:\d\d\.\d+Z$/, ":00.000Z") ?? null;

/** The spans of roles, with what was sent as terms. What it leaves out stays as it was, and null takes it away. */
export function spansFor(roles: string[], named: boolean, old: Span[], terms: unknown, zone: string, now: Date): Span[] {
  const at = now.toISOString();
  const map = (v: unknown): v is Data => !!v && typeof v === "object" && !Array.isArray(v);
  if (terms !== undefined && !map(terms)) return fail("invalid", "terms says from when and until when, by role", 'Such as {"support": {"until": "2027-03-31"}}. A day counts as a whole.');
  const given = (terms ?? {}) as Data;
  const stray = Object.keys(given).find((role) => !roles.includes(role));
  if (stray !== undefined) return fail("invalid", `terms names "${stray}", which is not one of the roles`, `The roles are ${roles.join(", ")}. To add one, send all of them in roles.`);
  return roles.flatMap((role): Span[] => {
    const all = old.filter((s) => s.role === role);
    const was = all[0] ?? { role, from: null, until: null };
    if (!Object.hasOwn(given, role)) {
      // Nobody would see that a role given now does nothing.
      const last = all.at(-1) ?? was;
      if (named && !lasting([was, ...all], at)) return fail("invalid", `The role "${role}" ended for them on ${localTime(new Date(last.until!), zone)}`, `Say in terms until when it holds now, or null for no end: {"${role}": null}. Or leave it out of roles.`);
      return all.length ? all : [was];
    }
    const sent = given[role];
    if (sent === null) return [{ role, from: null, until: null }];
    if (Array.isArray(sent) ? !sent.length || sent.length > SPANS : all.length > 1)
      return fail("invalid", Array.isArray(sent) ? `terms of "${role}" takes 1 to ${SPANS} stretches of time` : `"${role}" holds for several stretches of time`, 'Send all of them, such as [{"until": "2027-05-31"}, {"from": "2027-09-01"}].');
    // A list says everything there is. One alone changes what it names.
    const spans = [sent].flat().map((one) => read(role, one, Array.isArray(sent) ? { role, from: null, until: null } : was));
    // Sent back as it is shown it changes nothing, also when all of it is over.
    if (!named && alike(spans, all)) return all;
    const left = spans.filter((s) => !ended(s, at)).sort((a, b) => ((a.from ?? "") < (b.from ?? "") ? -1 : 1));
    if (!left.length) return fail("invalid", `until of "${role}" has already passed`, "To end a role now, leave it out of roles. To stop somebody altogether, use disabled.");
    if (left.some((s, i) => i && (left[i - 1]!.until === null || left[i - 1]!.until! > s.from!))) return fail("invalid", `The times of "${role}" overlap`, "Each one begins after the one before has ended.");
    return left;
  });

  function read(role: string, sent: unknown, was: Span): Span {
    const unknown = map(sent) ? Object.keys(sent).find((k) => k !== "from" && k !== "until") : "";
    if (unknown !== undefined || !Object.keys(sent as Data).length) return fail("invalid", `terms of "${role}" takes from and until`, 'Such as {"until": "2027-03-31"}. null takes the limit away.');
    const time = (key: "from" | "until") => {
      const value = (sent as Data)[key];
      if (value === undefined) return was[key];
      if (value === null) return null;
      return (typeof value === "string" ? moment(value, key === "until", zone) : null) ?? fail("invalid", `${key} of "${role}" is a day such as 2027-03-31, or a time such as 2027-03-31 18:00`);
    };
    const span = { role, from: time("from"), until: time("until") };
    if (span.from && span.until && span.from >= span.until) return fail("invalid", `The role "${role}" would end before it begins`);
    return span;
  }
}
