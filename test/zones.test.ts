import assert from "node:assert/strict";
import { test } from "node:test";
import { clockChanges, localTime, normalizeDateTime } from "../src/time.ts";
import type { Data } from "../src/types.ts";
import { open, owner, refuses } from "./helpers.ts";

/** Days and hours as SQLite computes them for a workspace, against the clocks of the world as Intl knows them. ZONES=all takes every zone there is. */
const ALL = Intl.supportedValuesOf("timeZone");
const ZONES = process.env.ZONES === "all" ? ALL
  : ["UTC", "Asia/Tokyo", "Asia/Kolkata", "Asia/Kathmandu", "Asia/Tehran", "Asia/Gaza", "Europe/London", "Europe/Dublin", "Europe/Moscow", "Europe/Istanbul", "Africa/Casablanca", "Africa/Cairo", "America/New_York", "America/St_Johns",
    "America/Santiago", "America/Havana", "America/Sao_Paulo", "Australia/Lord_Howe", "Australia/Adelaide", "Pacific/Apia", "Pacific/Chatham", "Pacific/Kiritimati", "Antarctica/Troll"];
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

test("dates, times and steps go by the clock on the wall, in every zone and around every change of the clocks", () => {
  const f = (expr: string) => ({ type: "formula", expr });
  for (const zone of ZONES) {
    const s = open({ name: "x", timezone: zone, collections: { t: { fields: {
      at: { type: "datetime" }, date: f("date(at)"), time: f("time(at)"), day: f("weekday(at)"), month: f("month(at)"),
      next: f("add(at, 1, 'days')"), later: f("add(at, 5, 'hours')"), months: f("add(at, 1, 'months')"), opens: f("add(date(at), 9, 'hours')"), since: f("days(date(at), at)"),
    } } } });
    const years = (t: string) => t > "2024" && t < "2029";
    const moments = [...clockChanges(zone).map((c) => c.since).filter(years).flatMap((t) => [-DAY, -5 * HOUR, -HOUR, -1000, 0, HOUR, 5 * HOUR].map((d) => Date.parse(t) + d)), ...[0, 40, 95, 200, 330].map((d) => Date.UTC(2027, 0, 1, 15, 30) + d * DAY)];
    const wall = (ms: number) => localTime(new Date(ms), zone);
    const moment = (text: string) => normalizeDateTime(text, zone)!;
    s.do(owner, "create", { collection: "t", records: moments.map((ms) => ({ at: new Date(ms).toISOString() })) });
    const rows = s.do(owner, "find", { collection: "t", limit: 500, sort: "createdAt" }).records as Data[];
    assert.equal(rows.length, moments.length);
    moments.forEach((ms, i) => {
      const { at, date, time, day, month, next, later, months, opens, since } = rows[i]!;
      const [today, clock] = wall(ms).split(" ") as [string, string];
      const seconds = new Date(ms).toISOString().slice(16);
      const onDay = (d: Date) => moment(`${d.toISOString().slice(0, 10)}T${clock}${seconds}`.replace("Z", ""));
      const [y, m, d] = today.split("-").map(Number) as [number, number, number];
      const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
      assert.deepEqual(
        { date, time, day, month, next, later, months, opens, since: Math.round(Number(since) * 1e6) },
        {
          date: today, time: clock, day: (new Date(today).getUTCDay() + 6) % 7 + 1, month: today.slice(0, 7), next: onDay(new Date(Date.UTC(y, m - 1, d + 1))), later: new Date(ms + 5 * HOUR).toISOString(),
          months: onDay(new Date(Date.UTC(y, m, Math.min(d, last)))), opens: new Date(Date.parse(moment(today)) + 9 * HOUR).toISOString(), since: Math.round(((ms - Date.parse(moment(today))) / DAY) * 1e6),
        },
        `${zone} ${at} is ${today} ${clock}`,
      );
      // What a person reads can be sent back. An hour that comes twice is taken as the first.
      const back = Date.parse(moment(wall(ms)));
      const minute = Math.floor(ms / 60_000) * 60_000;
      assert.ok(back === minute || (back < minute && wall(back) === wall(ms)), `${zone} ${wall(ms)}`);
    });
  }
});

test("a time written in a condition is read like one written to a field, and a day beside a moment is its beginning there", () => {
  const blueprint = { name: "x", timezone: "Asia/Tokyo", collections: {
    p: { fields: { at: { type: "datetime" }, d: { type: "date" }, late: { type: "formula", expr: "add(at, 30, 'minutes')" } } }, q: { fields: { p: { type: "ref", to: "p" }, last: { type: "text" } } },
  } };
  const s = open(blueprint, "2027-06-03T12:00:00Z");
  const p = s.do(owner, "create", { collection: "p", data: { at: "2027-06-03 20:00", d: "2027-06-03" } }).record.id;
  s.do(owner, "create", { collection: "q", data: { p } });
  const count = (collection: string, where: string) => s.do(owner, "find", { collection, where }).records.length;
  for (const where of ["at == '2027-06-03 20:00'", "at == '2027-06-03T20:00:00+09:00'", "at == '2027-06-03T11:00:00Z'", "'2027-06-03 20:00' == at", "at <= '2027-06-03 20:00'", "at < '2027-06-03 20:01'", "at in ['2027-06-03 20:00', '2027-06-04 20:00']",
    "at >= '2027-06-03'", "at < '2027-06-04'", "at >= '2027-06'", "at < '2027-07'", "at > today()", "d >= '2027'", "d == '2027-06-03'", "d < at", "late == '2027-06-03 20:30'", "max(at, d) == at", "days('2027-06-03 08:00', at) == 0.5", "add('2027-06-03 19:00', 1, 'hours') == at",
    "date('2027-06-03 20:00') == d", "d != null", "coalesce(at, now()) == '2027-06-03 20:00'"]) assert.equal(count("p", where), 1, where);
  for (const where of ["p.at == '2027-06-03 20:00'", "p.late > '2027-06-03 20:00'"]) assert.equal(count("q", where), 1, where);
  for (const where of ["at != '2027-06-03 20:00'", "at < '2027-06-03'", "at > '2027-06-03 20:00'"]) assert.equal(count("p", where), 0, where);
  for (const where of ["at == 'soon'", "d == '2027/06/03'", "d == '2027-6-3'", "d == '2027-06'", "at < '2027-06-03 25:00'", "days(d, 'x') > 1"]) refuses("invalid", () => count("p", where), /is not a (date|time)/);
  refuses("invalid", () => s.do(owner, "plan", { patch: { collections: { p: { rules: [{ check: "d > 'x'", message: "m" }] } } } }));
});
