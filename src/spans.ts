import { duration, localDate, normalizeDateTime } from "./time.ts";
import { tidied } from "./expr.ts";

/** Arithmetic on stretches of time, for bookings of what there are several of. Times are milliseconds; an end that is not set yet is Infinity. */
export interface Span {
  from: number;
  to: number;
  amount: number;
}
export interface Gap {
  from: number;
  to: number;
  /** How many are left all the way through. */
  left: number;
}

export const DAY = 86_400_000;
export const timeOf = (value: unknown): number => (value === null || value === undefined ? Infinity : Date.parse(String(value)));

/** How much is taken from each moment on. Before the first one, nothing is. */
function levels(spans: readonly Span[]): { at: number; used: number }[] {
  const changes = new Map<number, number>();
  for (const { from, to, amount } of spans) {
    if (!(to > from)) continue;
    changes.set(from, (changes.get(from) ?? 0) + amount);
    if (to !== Infinity) changes.set(to, (changes.get(to) ?? 0) - amount);
  }
  let used = 0;
  return [...changes].sort(([a], [b]) => a - b).map(([at, change]) => ({ at, used: (used = tidied(used + change)) }));
}

/** The most that is taken at one moment between from and to, and when that begins. */
export function busiest(spans: readonly Span[], from: number, to: number): { used: number; at: number } {
  let most = { used: 0, at: from };
  for (const { at, used } of levels(spans.map((s) => ({ ...s, from: Math.max(s.from, from), to: Math.min(s.to, to) })))) if (used > most.used) most = { used, at };
  return most;
}

/** Where amount more fits under most for at least length, inside the windows. The windows follow each other. */
export function gaps(spans: readonly Span[], most: number, amount: number, windows: readonly { from: number; to: number }[], length: number, count: number): Gap[] {
  const found: Gap[] = [];
  const steps = levels(spans);
  let next = 0;
  let used = 0;
  for (const window of windows) {
    let open: Gap | null = null;
    const close = (at: number) => {
      if (open && at - open.from >= length) found.push({ ...open, to: at });
      open = null;
    };
    const look = (at: number) => {
      const left = most - used;
      if (left < amount) close(at);
      else if (!open) open = { from: at, to: at, left };
      else open.left = Math.min(open.left, left);
    };
    for (; next < steps.length && steps[next]!.at <= window.from; next++) used = steps[next]!.used;
    look(window.from);
    for (; next < steps.length && steps[next]!.at < window.to; next++) {
      used = steps[next]!.used;
      look(steps[next]!.at);
    }
    close(window.to);
    if (found.length >= count) return found.slice(0, count);
  }
  return found;
}

/** The hours a place is open on each day between two moments, by its own clock. days counts from 1 on Monday. An end at or before the beginning is on the next day. */
export function openHours(from: number, to: number, hours: { open: string; close: string; days?: number[] }, zone: string): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  const at = (date: string, clock: string) => Date.parse(normalizeDateTime(`${date}T${clock}`, zone)!);
  const day = (date: string, n: number) => new Date(Date.parse(date) + n * DAY).toISOString().slice(0, 10);
  // From the day before, because its hours may reach over midnight.
  for (let date = day(localDate(new Date(from), zone), -1); at(date, "00:00") < to; date = day(date, 1)) {
    if (hours.days && !hours.days.includes(((new Date(date).getUTCDay() + 6) % 7) + 1)) continue;
    const window = { from: Math.max(from, at(date, hours.open)), to: Math.min(to, hours.close === "24:00" || hours.close <= hours.open ? at(day(date, 1), hours.close === "24:00" ? "00:00" : hours.close) : at(date, hours.close)) };
    if (window.to > window.from) out.push(window);
  }
  return out;
}

/** "90m", "2h" or "3d" in milliseconds, or null. */
export function lengthOf(text: string): number | null {
  const ms = duration(text);
  return ms !== null && ms > 0 ? ms : null;
}
