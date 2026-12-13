/**
 * Pure parsing of ESEF annual reports in xBRL-JSON (as served by filings.xbrl.org).
 * Only undimensioned facts of the reporting entity are kept (consolidated totals), exactly as published.
 */
export type EsefFact = { taxonomy: string; concept: string; unit: string; value: number; periodStart: string | null; periodEnd: string };

const DAY = 86400e3;
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/**
 * xBRL-JSON periods: "2024-01-01T00:00:00/2025-01-01T00:00:00" (duration, end exclusive) or "2025-01-01T00:00:00"
 * (instant at the start of that day = balance at the end of the previous day). Returns inclusive calendar dates.
 */
export function parsePeriod(p: string): { start: string | null; end: string } | null {
  const toEnd = (s: string) => {
    const m = /^(\d{4}-\d\d-\d\d)(?:T(\d\d):(\d\d):(\d\d))?$/.exec(s.trim());
    if (!m) return null;
    const t = Date.parse(`${m[1]}T00:00:00Z`);
    if (!Number.isFinite(t)) return null;
    const midnight = !m[2] || (m[2] === "00" && m[3] === "00" && m[4] === "00");
    // a bare date is already inclusive; a midnight timestamp is the start of the following day
    return m[2] && midnight ? isoDay(t - DAY) : m[1];
  };
  if (p.includes("/")) {
    const [a, b] = p.split("/");
    const sm = /^(\d{4}-\d\d-\d\d)/.exec(a.trim());
    const end = toEnd(b);
    if (!sm || !end || sm[1] > end) return null;
    return { start: sm[1], end };
  }
  const end = toEnd(p);
  return end ? { start: null, end } : null;
}

/** "iso4217:EUR" → "EUR", "iso4217:EUR/xbrli:shares" → "EUR/shares", "xbrli:shares" → "shares". */
export function parseUnit(u: string | undefined): string | null {
  if (!u) return null;
  const clean = (x: string) => x.replace(/^iso4217:/, "").replace(/^xbrli:/, "");
  const parts = u.split("/").map(clean);
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return `${parts[0]}/${parts[1]}`;
  return null;
}

const CORE_DIMS = new Set(["concept", "entity", "period", "unit", "language", "noteId"]);

export function parseXbrlJson(json: unknown, lei: string, wanted: Set<string>): { facts: EsefFact[]; rejected: number } {
  const facts: EsefFact[] = [];
  let rejected = 0;
  const all = (json as { facts?: Record<string, { value?: unknown; dimensions?: Record<string, string> }> })?.facts;
  if (!all || typeof all !== "object") return { facts, rejected };
  const seen = new Set<string>();
  for (const f of Object.values(all)) {
    const d = f?.dimensions;
    if (!d?.concept || !wanted.has(d.concept)) continue;
    // keep the consolidated total only: no axis/member dimensions
    if (Object.keys(d).some((k) => !CORE_DIMS.has(k))) continue;
    if (d.entity && !d.entity.toUpperCase().endsWith(lei.toUpperCase())) continue;
    const value = typeof f.value === "number" ? f.value : Number(f.value);
    const period = d.period ? parsePeriod(d.period) : null;
    const unit = parseUnit(d.unit);
    if (!Number.isFinite(value) || !period || !unit) {
      rejected++;
      continue;
    }
    const [taxonomy, concept] = d.concept.split(":");
    const key = `${d.concept}|${unit}|${period.start}|${period.end}`;
    if (seen.has(key)) continue; // the same fact is often tagged several times in one report
    seen.add(key);
    facts.push({ taxonomy, concept, unit, value, periodStart: period.start, periodEnd: period.end });
  }
  return { facts, rejected };
}
