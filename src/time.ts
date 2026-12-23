const formatters = new Map<string, Intl.DateTimeFormat>();

function parts(at: Date, zone: string) {
  let format = formatters.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(zone, format);
  }
  return Object.fromEntries(format.formatToParts(at).map((p) => [p.type, p.value]));
}

/** Minutes the zone's clock is ahead of UTC at that moment. */
export function offsetMinutes(at: Date, zone: string): number {
  const p = parts(at, zone);
  const local = Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!);
  return Math.round((local - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

export function localDate(at: Date, zone: string): string {
  const p = parts(at, zone);
  return `${p.year}-${p.month}-${p.day}`;
}

/** A moment as the workspace's clock shows it, such as 2027-05-01 10:00. It can be sent back like that. */
export function localTime(at: Date, zone: string): string {
  const p = parts(at, zone);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

export function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const at = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(value);
}

/**
 * Turns a time into ISO 8601 in UTC, so that text order is time order.
 * Without an offset it is read as local time in the workspace's time zone.
 */
export function normalizeDateTime(value: string, zone: string): string | null {
  // A date and then nothing where the time should be, as when an empty field was joined to it.
  if (/^\S{10}[T ]\s*$/.test(value)) return null;
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(:\d{2}(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(
    value.trim(),
  );
  if (!m || !isDate(m[1]!)) return null;
  const clock = `${m[1]}T${m[2] ?? "00:00"}${m[3] ?? ":00"}`;
  if (m[4]) {
    const zoned = m[4] === "Z" ? "Z" : `${m[4].slice(0, 3)}:${m[4].slice(-2)}`;
    const at = new Date(clock + zoned);
    return Number.isNaN(at.getTime()) ? null : at.toISOString();
  }
  const asUtc = new Date(`${clock}Z`);
  if (Number.isNaN(asUtc.getTime())) return null;
  // Around a daylight saving change, compute again with the offset after the shift.
  const first = new Date(asUtc.getTime() - offsetMinutes(asUtc, zone) * 60_000);
  return new Date(asUtc.getTime() - offsetMinutes(first, zone) * 60_000).toISOString();
}

const UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/** "15m" "2h" "-3d" "1w" in milliseconds. */
export function duration(text: string): number | null {
  const m = /^([+-]?\d{1,6})([mhdw])$/.exec(text.trim());
  return m ? Number(m[1]) * UNIT_MS[m[2] as keyof typeof UNIT_MS] : null;
}
