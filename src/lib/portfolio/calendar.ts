/**
 * Calendar & alignment helpers (pure).
 *
 * Business days = Monday–Friday. No exchange holiday calendar is applied: a holiday simply has no
 * observation and is handled by the forward-fill limit below (documented limitation).
 */
import type { AlignedPoint, ISODate, SeriesPoint } from "./types";

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

export const DEFAULT_MAX_STALE_BUSINESS_DAYS = 5;

export function isISODate(s: unknown): s is ISODate {
  if (typeof s !== "string") return false;
  const m = ISO_RE.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

/** Days since 1970-01-01 (UTC calendar arithmetic, no time zone effects). */
export function dayNumber(d: ISODate): number {
  const m = ISO_RE.exec(d);
  if (!m) throw new Error(`Date invalide : ${d}`);
  return Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY_MS;
}

export function fromDayNumber(n: number): ISODate {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

export function addDays(d: ISODate, n: number): ISODate {
  return fromDayNumber(dayNumber(d) + n);
}

/** Calendar days from a to b (b − a). */
export function daysBetween(a: ISODate, b: ISODate): number {
  return dayNumber(b) - dayNumber(a);
}

/** 0 = Sunday … 6 = Saturday. */
export function dayOfWeek(d: ISODate): number {
  return (((dayNumber(d) + 4) % 7) + 7) % 7; // 1970-01-01 was a Thursday
}

export function isBusinessDay(d: ISODate): boolean {
  const w = dayOfWeek(d);
  return w !== 0 && w !== 6;
}

/** Number of weekdays among day numbers [0, n) (n may be negative). */
function weekdaysBefore(n: number): number {
  const weeks = Math.floor(n / 7);
  const rem = n - weeks * 7;
  let c = weeks * 5;
  for (let k = 0; k < rem; k++) {
    const w = (4 + k) % 7;
    if (w !== 0 && w !== 6) c++;
  }
  return c;
}

/**
 * Business days in the half-open interval (from, to]. Friday → Monday = 1, same day = 0.
 * Negative when to < from.
 */
export function businessDaysBetween(from: ISODate, to: ISODate): number {
  const a = dayNumber(from);
  const b = dayNumber(to);
  return weekdaysBefore(b + 1) - weekdaysBefore(a + 1);
}

/** All Monday–Friday dates in [start, end]. */
export function businessDayRange(start: ISODate, end: ISODate): ISODate[] {
  const out: ISODate[] = [];
  for (let n = dayNumber(start), e = dayNumber(end); n <= e; n++) {
    const d = fromDayNumber(n);
    if (isBusinessDay(d)) out.push(d);
  }
  return out;
}

/** Index of the last element with date ≤ target in an ascending array, or −1. */
export function lastIndexOnOrBefore<T extends { date: ISODate }>(points: readonly T[], target: ISODate): number {
  let lo = 0;
  let hi = points.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].date <= target) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/**
 * Forward-fill `series` onto `dates`: each target takes the last observation on/before it, but only if
 * that observation is at most `maxBusinessDays` business days old; otherwise the value is null.
 * Never interpolates and never back-fills (no value before the first observation).
 */
export function alignForwardFill(
  series: readonly SeriesPoint[],
  dates: readonly ISODate[],
  maxBusinessDays = DEFAULT_MAX_STALE_BUSINESS_DAYS,
): AlignedPoint[] {
  const sorted = isSorted(series) ? series : [...series].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return dates.map((date) => {
    const i = lastIndexOnOrBefore(sorted, date);
    if (i < 0) return { date, value: null, sourceDate: null, ageBusinessDays: null, stale: false };
    const obs = sorted[i];
    const age = businessDaysBetween(obs.date, date);
    if (age > maxBusinessDays) return { date, value: null, sourceDate: obs.date, ageBusinessDays: age, stale: true };
    return { date, value: obs.value, sourceDate: obs.date, ageBusinessDays: age, stale: obs.date !== date };
  });
}

/** Pairs of values on dates present in both series (exact date match, no filling). */
export function alignCommon(a: readonly SeriesPoint[], b: readonly SeriesPoint[]): { date: ISODate; a: number; b: number }[] {
  const mb = new Map(b.map((p) => [p.date, p.value]));
  const out: { date: ISODate; a: number; b: number }[] = [];
  for (const p of a) {
    const v = mb.get(p.date);
    if (v !== undefined) out.push({ date: p.date, a: p.value, b: v });
  }
  return out.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
}

function isSorted(s: readonly { date: ISODate }[]) {
  for (let i = 1; i < s.length; i++) if (s[i - 1].date > s[i].date) return false;
  return true;
}
