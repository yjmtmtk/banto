import { duration, localDate, normalizeDateTime } from "./time.ts";
import type { Job } from "./types.ts";

/** When jobs run. Every time is computed from the schedule itself, so nothing has to look every minute. */

const WEEK = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const NTH = ["1st", "2nd", "3rd", "4th", "last"];
const DAY = 86_400_000;

type OnDay = (day: { weekday: number; date: number; month: number; length: number }) => boolean;

/** One entry of days: mon, mon-fri, 25, last, 2nd tue, last fri, or 04-01 for once a year. null when it is none of these. */
function dayOf(text: string): OnDay | null {
  const week = /^([a-z]{3})(?:-([a-z]{3}))?$/.exec(text);
  if (week) {
    const [from, to] = [WEEK.indexOf(week[1]!), WEEK.indexOf(week[2] ?? week[1]!)];
    if (from < 0 || to < 0) return null;
    return ({ weekday }) => (from <= to ? weekday >= from && weekday <= to : weekday >= from || weekday <= to);
  }
  // The last day of the month that is not a Saturday or Sunday.
  if (text === "last weekday") return ({ weekday, date, length }) => weekday < 5 && (date === length || (weekday === 4 && date > length - 3));
  if (text === "last") return ({ date, length }) => date === length;
  const nth = /^(1st|2nd|3rd|4th|last) ([a-z]{3})$/.exec(text);
  if (nth) {
    const [n, on] = [NTH.indexOf(nth[1]!), WEEK.indexOf(nth[2]!)];
    if (on < 0) return null;
    return ({ weekday, date, length }) => weekday === on && (n === 4 ? date > length - 7 : Math.ceil(date / 7) === n + 1);
  }
  const each = /^(?:(\d{2})-)?(\d{1,2})$/.exec(text);
  if (!each) return null;
  const [inMonth, wanted] = [each[1] === undefined ? 0 : Number(each[1]), Number(each[2])];
  if (wanted < 1 || wanted > 31 || (each[1] !== undefined && (inMonth < 1 || inMonth > 12))) return null;
  // The 31st of a shorter month is its last day.
  return ({ date, month, length }) => (!inMonth || month === inMonth) && date === Math.min(wanted, length);
}

const listOf = <T>(value: T | T[] | undefined): T[] => (value === undefined ? [] : [value].flat() as T[]);

/** What is wrong with the schedule of a job, by the setting. */
export function scheduleProblems(job: Job): [string, string][] {
  const found: [string, string][] = [];
  if ((job.every === undefined) === (job.at === undefined)) return [["", 'needs either every (such as "15m") or at (such as "09:00")']];
  if (job.every !== undefined && (duration(job.every) ?? 0) < 60_000) found.push(["every", "must be 1m or longer (such as 15m, 1h, 1d)"]);
  const times = listOf(job.at);
  if (job.at !== undefined && (!times.length || times.some((t) => typeof t !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(t)))) found.push(["at", 'is a time of day such as "09:00", or several in a list']);
  const days = listOf(job.days);
  if (job.days !== undefined && job.at === undefined) found.push(["days", "only goes with at"]);
  else if (job.days !== undefined && (!days.length || days.some((d) => typeof d !== "string" || !dayOf(d)))) found.push(["days", 'is made of "mon-fri", "sat", "25" (of the month), "last" (day of the month), "last weekday", "2nd tue", "last fri" and "04-01" (once a year), or a list of these such as ["mon", "thu"]']);
  if (job.missed !== undefined && !["once", "each"].includes(job.missed) && !((duration(job.missed) ?? 0) > 0)) found.push(["missed", 'is "once", "each", or how late it may still run, such as "2h"']);
  return found;
}

/** The first time after this one. */
export function nextRun(job: Job, after: Date, zone: string): Date {
  if (job.every) return new Date(after.getTime() + duration(job.every)!);
  const rules = listOf(job.days).map((d) => dayOf(d)!);
  const times = [...listOf(job.at)].sort();
  const first = Date.parse(localDate(after, zone));
  // The rarest is once a year.
  for (let i = 0; i <= 367; i++) {
    const day = new Date(first + i * DAY);
    const [year, month] = [day.getUTCFullYear(), day.getUTCMonth()];
    const facts = { weekday: (day.getUTCDay() + 6) % 7, date: day.getUTCDate(), month: month + 1, length: new Date(Date.UTC(year, month + 1, 0)).getUTCDate() };
    if (rules.length && !rules.some((rule) => rule(facts))) continue;
    for (const time of times) {
      const at = Date.parse(normalizeDateTime(`${day.toISOString().slice(0, 10)}T${time}`, zone)!);
      if (at > after.getTime()) return new Date(at);
    }
  }
  throw new Error("A schedule without a next time");
}

/** Of the times from due until now: the last one, and how many came before it. */
export function passed(job: Job, due: Date, now: Date, zone: string): { last: Date; before: number } {
  if (job.every) {
    const every = duration(job.every)!;
    const before = Math.max(0, Math.floor((now.getTime() - due.getTime()) / every));
    return { last: new Date(due.getTime() + before * every), before };
  }
  let [last, before] = [due, 0];
  for (let next = nextRun(job, last, zone); next <= now; next = nextRun(job, last, zone)) [last, before] = [next, before + 1];
  return { last, before };
}

/** Whether people would notice that one run is missing. Nobody misses one of every ten minutes. */
export const noticed = (job: Job) => !job.every || duration(job.every)! >= DAY;

/** When a job or a notice that was refused is tried again: seven hours in all. */
export const RETRY_MS = [60_000, 600_000, 3_600_000, 6 * 3_600_000];
