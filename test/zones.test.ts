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

test("a time means the same wherever it is written: made-up conditions, against the same worked out here", () => {
  let seed = Number(process.env.FROM ?? 1);
  const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
  for (const zone of ["Asia/Tokyo", "Europe/London", "America/New_York", "Asia/Kathmandu"]) {
    const s = open({ name: "x", timezone: zone, collections: { p: { fields: { at: { type: "datetime" }, d: { type: "date" }, n: { type: "number" }, start: { type: "formula", expr: "coalesce(at, '2027-06-02 09:00')" } } } } });
    const utc = (text: string) => Date.parse(normalizeDateTime(text, zone)!);
    const days = ["2027-06-01", "2027-06-02", "2027-06-03"];
    const times = days.flatMap((d) => [`${d} 00:00`, `${d} 09:00`, `${d} 23:30`]);
    const records = Array.from({ length: 12 }, (_, n) => ({ n, at: n % 5 ? pick(times) : null, d: n % 4 ? pick(days) : null }));
    s.do(owner, "create", { collection: "p", records });
    type Row = (typeof records)[number];
    /** An expression that gives a moment, or a day standing for its beginning, and what it is for a record. */
    type Made = [string, (r: Row) => number | null];
    const moment = (deep: number): Made => {
      const [a, b] = deep ? [moment(deep - 1), moment(deep - 1)] : [];
      if (a && b) {
        const k = pick([0, 3, 7, 20]);
        const all = (r: Row, of: (...n: number[]) => number) => { const [x, y] = [a[1](r), b[1](r)]; return x === null || y === null ? null : of(x, y); };
        return pick<Made>([
          [`if(n > ${k}, ${a[0]}, ${b[0]})`, (r) => (r.n > k ? a : b)[1](r)],
          [`coalesce(${a[0]}, ${b[0]})`, (r) => a[1](r) ?? b[1](r)],
          [`max(${a[0]}, ${b[0]})`, (r) => all(r, Math.max)],
          [`min(${a[0]}, ${b[0]})`, (r) => all(r, Math.min)],
        ]);
      }
      const [t, d] = [pick(times), pick(days)];
      const iso = new Date(utc(t)).toISOString();
      return pick<Made>([
        ["at", (r) => (r.at ? utc(r.at) : null)], ["start", (r) => utc(r.at ?? "2027-06-02 09:00")], ["d", (r) => (r.d ? utc(r.d) : null)],
        [`'${pick([t, t.replace(" ", "T"), `${t}:00`, iso, iso.replace(".000", "")])}'`, () => utc(t)], [`'${d}'`, () => utc(d)],
        [`date('${t}')`, () => utc(t.slice(0, 10))], [`add('${t}', 2, 'hours')`, () => utc(t) + 2 * HOUR], [`add('${d}', 1, 'days')`, () => utc(d) + DAY],
        [`add(if(n > 5, '${t}', '${d}'), 0, 'hours')`, (r) => utc(r.n > 5 ? t : d)], [`add(coalesce(d, '${t}'), 1, 'hours')`, (r) => utc(r.d ?? t) + HOUR],
      ]);
    };
    const tests: Record<string, (a: number | null, b: number | null) => boolean> = {
      "==": (a, b) => a === b, "!=": (a, b) => a !== b, "<": (a, b) => a !== null && b !== null && a < b, ">=": (a, b) => a !== null && b !== null && a >= b,
    };
    for (let i = 0; i < Number(process.env.RANDOM ?? 150); i++) {
      // One side is a moment for sure. Of two that could each be a day, days are compared.
      const [a, b] = [moment(pick([0, 1, 2])), moment(pick([0, 1, 2]))];
      const op = pick(Object.keys(tests));
      const [left, right] = random() < 0.5 ? [`max(${a[0]}, '2020-01-01 00:00', at)`, b[0]] : [`coalesce(at, ${a[0]})`, b[0]];
      const value = (r: Row) => { const at = r.at ? utc(r.at) : null; const x = a[1](r); return left.startsWith("max") ? (at === null || x === null ? null : Math.max(at, x)) : at ?? x; };
      const where = `${left} ${op} ${right}`;
      const found = (s.do(owner, "find", { collection: "p", where, sort: "n", limit: 50 }).records as Data[]).map((r) => r.n);
      assert.deepEqual(found, records.filter((r) => tests[op]!(value(r), b[1](r))).map((r) => r.n), `${zone}: ${where}`);
    }
  }
});

test("a time by the clock of the workspace means the same wherever it is written: sent, joined from parts, or read by a default", () => {
  for (const [zone, first, second] of [["Asia/Tokyo", "2028-04-13T03:30:00.000Z", "2028-04-13T05:00:00.000Z"], ["America/New_York", "2028-04-13T16:30:00.000Z", "2028-04-13T18:00:00.000Z"]] as const) {
    const s = open({ name: "x", timezone: zone, collections: {
      t: { fields: { day: { type: "date" }, hour: { type: "text" }, s: { type: "datetime" }, e: { type: "datetime", default: "=add(s, 90, 'minutes')" }, on: { type: "date", default: "=date(e)" },
        joined: { type: "formula", expr: "day & ' ' & hour" }, ends: { type: "formula", expr: "add(joined, 90, 'minutes')" }, at: { type: "formula", expr: "time(day & ' ' & hour)" }, before: { type: "formula", expr: "day & ' ' & hour < e" } } },
    }, actions: { put: {
      input: { date: { type: "date" }, time: { type: "text" } }, require: [{ check: "input.date & ' ' & input.time > now()", message: "past" }],
      steps: [{ create: "t", as: "made", set: { day: "=input.date", hour: "=input.time", s: "=input.date & ' ' & input.time" } }, { find: "t", as: "same", where: "s == input.date & ' ' & input.time", message: "not found" }],
      answer: { end: "=add(input.date & ' ' & input.time, 90, 'minutes')", day: "=date(input.date & ' ' & input.time)", word: "=coalesce(made.e, 'none' & '')" } } } });
    for (const sent of ["2028-04-13 12:30", "2028-04-13T12:30:00", first, zone === "Asia/Tokyo" ? "2028-04-13T12:30:00+09:00" : "2028-04-13T12:30-0400"]) {
      const { record } = s.do(owner, "create", { collection: "t", data: { s: sent } });
      assert.deepEqual([record.s, record.e, record.on], [first, second, "2028-04-13"], `${zone} ${sent}`);
    }
    const { answer } = s.do(owner, "put", { date: "2028-04-13", time: "12:30" });
    assert.deepEqual(answer, { end: second, day: "2028-04-13", word: second });
    const made = s.do(owner, "find", { collection: "t", where: "hour == '12:30'" }).records[0];
    assert.deepEqual([made.s, made.e, made.ends, made.at, made.before], [first, second, second, "12:30", true]);
    // The clock decides, not the letters: 23:50 today is after now in one zone and before it in another.
    refuses("refused", () => s.do(owner, "put", { date: "2020-01-01", time: "09:00" }));
    // A day that does not exist is no time, not the day after.
    s.db.all("UPDATE c_t SET data = json_set(data, '$.day', '2027-02-29')");
    const none = s.do(owner, "find", { collection: "t", where: "hour == '12:30'" }).records[0];
    assert.deepEqual([none.joined, none.ends, none.at], ["2027-02-29 12:30", null, null]);
  }
});
