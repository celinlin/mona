/**
 * Deterministic normalisation of raw XBRL facts into period series.
 *
 * Rules (documented in docs/DATA_INTEGRITY.md):
 *  - Duration buckets: annual = 340–390 days, quarter = 80–100 days, 9M YTD = 260–285 days.
 *  - For each period, candidate concepts are tried in priority order.
 *  - A period reported in several filings keeps the LATEST filed value; if it
 *    differs from the first published value the point is flagged `revision`.
 *  - Q4 is never invented: it is derived as FY − 9M YTD (or FY − Q1 − Q2 − Q3)
 *    and flagged `derived` with its formula and inputs.
 *  - TTM = sum of the last four contiguous quarters (flow) / latest balance (stock).
 *  - Only the company's reporting currency is used for monetary concepts;
 *    no silent FX conversion happens here.
 */
import { CONCEPTS, type ConceptDef } from "./concepts";

export type FactRow = {
  taxonomy: string;
  concept: string;
  unit: string;
  value: number;
  period_start: string | null;
  period_end: string;
  form: string | null;
  accession: string;
  filed: string;
  fp?: string | null;
};

export type ReportedProv = {
  kind: "reported";
  source: string;
  concept: string;
  unit: string;
  form: string | null;
  accession: string;
  filed: string;
  url: string;
  periodStart: string | null;
  periodEnd: string;
  revision?: { originalValue: number; originalAccession: string; originalFiled: string; originalForm: string | null };
};
export type InputRef = { metric: string; label: string; period: string; value: number; unit: string; provenance: Provenance | null };
export type CalcProv = {
  kind: "derived" | "calculated";
  formula: string;
  inputs: InputRef[];
  assumptions?: string[];
};
export type Provenance = ReportedProv | CalcProv;

export type Point = {
  period: string; // FY2025 | Q3 FY2025 | TTM Q3 FY2025
  periodEnd: string;
  fiscalYear: number;
  quarter?: number;
  value: number | null;
  provenance: Provenance | null;
};
export type Granularity = "annual" | "quarterly" | "ttm";
export type SeriesMap = Record<string, Point[]>;

const DAY = 86400e3;
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

type Ctx = {
  cik: string;
  currency: string | null;
  fyeMMDD: string;
  /** provenance label and filing link; defaults to SEC EDGAR */
  source?: string;
  urlFor?: (accession: string) => string;
};

export function filingUrl(cik: string, accession: string) {
  return `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession.replace(/-/g, "")}/${accession}-index.htm`;
}

/** Fiscal year label for a fiscal year-end date (52/53-week years ending in the first days of January belong to the previous year). */
export function fiscalYearOf(fyEnd: string): number {
  const d = new Date(fyEnd + "T00:00:00Z");
  const y = d.getUTCFullYear();
  return d.getUTCMonth() === 0 && d.getUTCDate() <= 7 ? y - 1 : y;
}

/** First fiscal year-end on/after `date` given the company's FYE (MMDD). Tolerates 52/53-week drift of ±10 days. */
export function fiscalYearEndFor(date: string, fyeMMDD: string): string {
  const mm = Number(fyeMMDD.slice(0, 2)) || 12;
  const dd = Number(fyeMMDD.slice(2, 4)) || 31;
  const t = Date.parse(date);
  for (const y of [new Date(t).getUTCFullYear() - 1, new Date(t).getUTCFullYear(), new Date(t).getUTCFullYear() + 1]) {
    const cand = Date.UTC(y, mm - 1, Math.min(dd, 28 + 3));
    if (cand >= t - 10 * DAY) return new Date(cand).toISOString().slice(0, 10);
  }
  return date;
}

export function quarterInfo(periodEnd: string, fyeMMDD: string) {
  const fyEnd = fiscalYearEndFor(periodEnd, fyeMMDD);
  const fy = fiscalYearOf(fyEnd);
  const monthsToFyEnd = Math.round(days(periodEnd, fyEnd) / 30.44);
  const q = Math.min(4, Math.max(1, 4 - Math.round(monthsToFyEnd / 3)));
  return { fy, q };
}

function unitOk(def: ConceptDef, unit: string, ctx: Ctx) {
  if (def.unit === "shares") return unit === "shares";
  if (def.unit === "per_share") return unit.endsWith("/shares") && (!ctx.currency || unit.startsWith(ctx.currency));
  return /^[A-Z]{3}$/.test(unit) && (!ctx.currency || unit === ctx.currency);
}

type Bucket = "annual" | "quarter" | "ytd9" | "instant" | null;
function bucketOf(f: FactRow): Bucket {
  if (!f.period_start) return "instant";
  const n = days(f.period_start, f.period_end);
  if (n >= 340 && n <= 390) return "annual";
  if (n >= 80 && n <= 100) return "quarter";
  if (n >= 260 && n <= 285) return "ytd9";
  return null;
}

type Picked = { value: number; prov: ReportedProv };

/** For one concept, group facts per (start,end) and keep latest filed, flagging revisions. */
function pickPerPeriod(facts: FactRow[], ctx: Ctx, def: ConceptDef) {
  const groups = new Map<string, FactRow[]>();
  for (const f of facts) {
    if (!unitOk(def, f.unit, ctx)) continue;
    const k = `${f.period_start ?? ""}|${f.period_end}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(f);
  }
  const out = new Map<string, { bucket: Bucket; start: string | null; end: string; picked: Picked }>();
  for (const [k, arr] of groups) {
    arr.sort((a, b) => a.filed.localeCompare(b.filed) || a.accession.localeCompare(b.accession));
    const first = arr[0];
    const last = arr[arr.length - 1];
    const prov: ReportedProv = {
      kind: "reported",
      source: ctx.source ?? "SEC EDGAR · XBRL",
      concept: `${last.taxonomy}:${last.concept}`,
      unit: last.unit,
      form: last.form,
      accession: last.accession,
      filed: last.filed,
      url: ctx.urlFor ? ctx.urlFor(last.accession) : filingUrl(ctx.cik, last.accession),
      periodStart: last.period_start,
      periodEnd: last.period_end,
    };
    const tol = Math.max(Math.abs(first.value) * 0.001, 1e-9);
    if (first.accession !== last.accession && Math.abs(first.value - last.value) > tol) {
      prov.revision = { originalValue: first.value, originalAccession: first.accession, originalFiled: first.filed, originalForm: first.form };
    }
    out.set(k, { bucket: bucketOf(last), start: last.period_start, end: last.period_end, picked: { value: last.value, prov } });
  }
  return out;
}

type Raw = { annual: Map<string, Picked & { start: string | null }>; quarter: Map<string, Picked & { start: string | null }>; ytd9: Map<string, Picked & { start: string | null }>; instant: Map<string, Picked> };

/** Merge candidates by priority: a period is filled by the first candidate reporting it. */
function rawSeries(def: ConceptDef, byConcept: Map<string, FactRow[]>, ctx: Ctx): Raw {
  const raw: Raw = { annual: new Map(), quarter: new Map(), ytd9: new Map(), instant: new Map() };
  const take = (concept: string) => {
    const facts = byConcept.get(concept);
    if (!facts) return;
    for (const { bucket, start, end, picked } of pickPerPeriod(facts, ctx, def).values()) {
      if (!bucket) continue;
      const m = raw[bucket] as Map<string, Picked & { start?: string | null }>;
      // de-dupe periods whose end dates differ by a few days for the same bucket
      if (!m.has(end)) m.set(end, { ...picked, start });
    }
  };
  for (const c of def.candidates) take(c);
  return raw;
}

function sumSeries(def: ConceptDef, byConcept: Map<string, FactRow[]>, ctx: Ctx, parts: string[]): Raw | null {
  const subs = parts.map((p) => rawSeries({ ...def, candidates: [p] }, byConcept, ctx));
  const res: Raw = { annual: new Map(), quarter: new Map(), ytd9: new Map(), instant: new Map() };
  let any = false;
  for (const b of ["annual", "quarter", "ytd9", "instant"] as const) {
    const first = subs[0][b] as Map<string, Picked & { start?: string | null }>;
    for (const [end, p0] of first) {
      const ps = subs.map((s) => (s[b] as Map<string, Picked>).get(end));
      if (ps.some((p) => !p)) continue;
      any = true;
      (res[b] as Map<string, unknown>).set(end, {
        value: ps.reduce((s, p) => s + p!.value, 0),
        start: p0.start,
        prov: {
          ...p0.prov,
          concept: parts.join(" + "),
        },
      });
    }
  }
  return any ? res : null;
}

function mkInput(metric: string, label: string, period: string, value: number, unit: string, provenance: Provenance | null): InputRef {
  return { metric, label, period, value, unit, provenance };
}

export type NormalizedFundamentals = {
  currency: string | null;
  annual: SeriesMap;
  quarterly: SeriesMap;
  ttm: SeriesMap;
  coverage: { firstYear: number | null; lastYear: number | null; lastPeriodEnd: string | null; lastFiled: string | null };
};

export function normalizeFacts(facts: FactRow[], ctx: Ctx): NormalizedFundamentals {
  const byConcept = new Map<string, FactRow[]>();
  for (const f of facts) {
    const k = `${f.taxonomy}:${f.concept}`;
    (byConcept.get(k) ?? byConcept.set(k, []).get(k)!).push(f);
  }
  const annual: SeriesMap = {};
  const quarterly: SeriesMap = {};
  const ttm: SeriesMap = {};
  const unitLabel = (def: ConceptDef) => (def.unit === "currency" ? ctx.currency ?? "" : def.unit === "per_share" ? `${ctx.currency ?? ""}/action` : "actions");

  for (const def of CONCEPTS) {
    let raw = rawSeries(def, byConcept, ctx);
    if (def.sumOf) {
      for (const parts of def.sumOf) {
        const s = sumSeries(def, byConcept, ctx, parts);
        if (!s) continue;
        // a sum of components takes precedence for periods where all components exist (e.g. IFRS capex PP&E + intangibles)
        for (const b of ["annual", "quarter", "ytd9", "instant"] as const) {
          for (const [k, v] of s[b] as Map<string, Picked>) (raw[b] as Map<string, Picked>).set(k, v);
        }
      }
      raw = { ...raw };
    }

    if (def.flow === "instant") {
      const pts = [...raw.instant.entries()].sort((a, b) => a[0].localeCompare(b[0]));
      const annualPts: Point[] = [];
      const qPts: Point[] = [];
      for (const [end, p] of pts) {
        const fyEnd = fiscalYearEndFor(end, ctx.fyeMMDD);
        const isFyEnd = Math.abs(days(end, fyEnd)) <= 10;
        const { fy, q } = quarterInfo(end, ctx.fyeMMDD);
        if (isFyEnd) annualPts.push({ period: `FY${fy}`, periodEnd: end, fiscalYear: fy, value: p.value, provenance: p.prov });
        qPts.push({ period: `Q${q} FY${fy}`, periodEnd: end, fiscalYear: fy, quarter: q, value: p.value, provenance: p.prov });
      }
      annual[def.key] = dedupePeriods(annualPts);
      quarterly[def.key] = dedupePeriods(qPts.filter((p) => monthAligned(p.periodEnd, ctx.fyeMMDD)));
      ttm[def.key] = quarterly[def.key].map((p) => ({ ...p, period: `TTM ${p.period}` }));
      continue;
    }

    // Duration metrics
    const annualPts: Point[] = [...raw.annual.entries()]
      .map(([end, p]) => {
        const fy = fiscalYearOf(end);
        return { period: `FY${fy}`, periodEnd: end, fiscalYear: fy, value: p.value, provenance: p.prov as Provenance };
      })
      .sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
    annual[def.key] = dedupePeriods(annualPts);

    const q = new Map<string, Point>();
    for (const [end, p] of raw.quarter) {
      const { fy, q: qi } = quarterInfo(end, ctx.fyeMMDD);
      q.set(`${fy}-${qi}`, { period: `Q${qi} FY${fy}`, periodEnd: end, fiscalYear: fy, quarter: qi, value: p.value, provenance: p.prov });
    }
    // Derive Q4 = FY − 9M YTD, or FY − (Q1+Q2+Q3); never for per-share or share-count metrics (non additive)
    if (def.unit === "currency") {
      for (const a of annualPts) {
        const key = `${a.fiscalYear}-4`;
        if (q.has(key) || a.value == null) continue;
        const ytd = [...raw.ytd9.entries()].find(([end, p]) => {
          const qi = quarterInfo(end, ctx.fyeMMDD);
          return qi.fy === a.fiscalYear && qi.q === 3 && p.start && Math.abs(days(p.start, (a.provenance as ReportedProv).periodStart ?? p.start)) <= 10;
        });
        if (ytd) {
          const [end9, p9] = ytd;
          q.set(key, {
            period: `Q4 FY${a.fiscalYear}`,
            periodEnd: a.periodEnd,
            fiscalYear: a.fiscalYear,
            quarter: 4,
            value: a.value - p9.value,
            provenance: {
              kind: "derived",
              formula: `${def.label} Q4 = exercice ${a.period} − cumul 9 mois au ${end9}`,
              inputs: [
                mkInput(def.key, def.label, a.period, a.value, unitLabel(def), a.provenance),
                mkInput(def.key, `${def.label} (9 mois)`, `9M ${end9}`, p9.value, unitLabel(def), p9.prov),
              ],
            },
          });
          continue;
        }
        const parts = [1, 2, 3].map((i) => q.get(`${a.fiscalYear}-${i}`));
        if (parts.every((p) => p && p.value != null)) {
          q.set(key, {
            period: `Q4 FY${a.fiscalYear}`,
            periodEnd: a.periodEnd,
            fiscalYear: a.fiscalYear,
            quarter: 4,
            value: a.value - parts.reduce((s, p) => s + (p!.value as number), 0),
            provenance: {
              kind: "derived",
              formula: `${def.label} Q4 = ${a.period} − (Q1 + Q2 + Q3)`,
              inputs: [
                mkInput(def.key, def.label, a.period, a.value, unitLabel(def), a.provenance),
                ...parts.map((p) => mkInput(def.key, def.label, p!.period, p!.value as number, unitLabel(def), p!.provenance)),
              ],
            },
          });
        }
      }
    }
    const qPts = [...q.values()].sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
    quarterly[def.key] = qPts;

    // TTM: four contiguous quarters (per-share: sum of quarterly EPS, flagged approximation)
    const t: Point[] = [];
    if (def.unit !== "shares") {
      for (let i = 3; i < qPts.length; i++) {
        const win = qPts.slice(i - 3, i + 1);
        const contiguous = win.every((p, j) => j === 0 || Math.abs(days(win[j - 1].periodEnd, p.periodEnd) - 91) <= 20);
        if (!contiguous || win.some((p) => p.value == null)) continue;
        t.push({
          period: `TTM ${qPts[i].period}`,
          periodEnd: qPts[i].periodEnd,
          fiscalYear: qPts[i].fiscalYear,
          quarter: qPts[i].quarter,
          value: win.reduce((s, p) => s + (p.value as number), 0),
          provenance: {
            kind: "calculated",
            formula: `${def.label} TTM = somme des 4 derniers trimestres`,
            inputs: win.map((p) => mkInput(def.key, def.label, p.period, p.value as number, unitLabel(def), p.provenance)),
            assumptions: def.unit === "per_share" ? ["Le BPA TTM est la somme des BPA trimestriels publiés (approximation : le nombre d'actions varie d'un trimestre à l'autre)."] : undefined,
          },
        });
      }
    } else {
      t.push(...qPts.map((p) => ({ ...p, period: `TTM ${p.period}` })));
    }
    ttm[def.key] = t;
  }

  const allEnds = Object.values(annual).flat().map((p) => p.periodEnd);
  const qEnds = Object.values(quarterly).flat().map((p) => p.periodEnd);
  const years = Object.values(annual).flat().map((p) => p.fiscalYear);
  return {
    currency: ctx.currency,
    annual,
    quarterly,
    ttm,
    coverage: {
      firstYear: years.length ? Math.min(...years) : null,
      lastYear: years.length ? Math.max(...years) : null,
      lastPeriodEnd: [...allEnds, ...qEnds].sort().pop() ?? null,
      lastFiled: facts.map((f) => f.filed).sort().pop() ?? null,
    },
  };
}

function monthAligned(end: string, fyeMMDD: string) {
  // keep balance-sheet instants that fall on a fiscal quarter end (±10 days)
  const fyEnd = fiscalYearEndFor(end, fyeMMDD);
  const off = days(end, fyEnd);
  const r = off % 91;
  return r <= 12 || r >= 79;
}

function dedupePeriods(pts: Point[]): Point[] {
  const m = new Map<string, Point>();
  for (const p of pts) {
    const prev = m.get(p.period);
    if (!prev || p.periodEnd > prev.periodEnd) m.set(p.period, p);
  }
  return [...m.values()].sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
}
