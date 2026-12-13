/**
 * Data Verification Engine — pure, deterministic rules (shared by server and UI).
 * A value is never "true because an API returned it": each one carries a verification status.
 */
export type VerificationStatus =
  | "primary" // single official/primary source (issuer filing, central bank, statistical office)
  | "secondary" // single secondary source (aggregator, unofficial endpoint)
  | "cross_checked" // ≥2 independent sources agree within tolerance
  | "calculated" // computed by mona's deterministic engine from sourced inputs
  | "estimate" // estimate (never produced by mona itself)
  | "conflicting" // sources disagree beyond tolerance: both values are shown
  | "stale" // last valid value older than the expected refresh cadence
  | "unavailable";

export const STATUS_LABEL: Record<VerificationStatus, string> = {
  primary: "Source primaire",
  secondary: "Source secondaire",
  cross_checked: "Donnée recoupée",
  calculated: "Donnée calculée",
  estimate: "Estimation",
  conflicting: "Donnée contradictoire",
  stale: "Donnée obsolète",
  unavailable: "Donnée indisponible",
};

export type Issue = { check: string; severity: "warn" | "fail"; message: string };

export type Observation = {
  value: number | null;
  unit?: string | null;
  currency?: string | null;
  observedAt?: string | null; // date the value refers to
  publishedAt?: string | null;
  retrievedAt: string;
};

const ISO = /^\d{4}-\d\d-\d\d(T.*)?$/;

/** Schema, type, date-coherence and unit checks for one observation. */
export function validateObservation(o: Observation, opts: { expectCurrency?: string | null; allowNegative?: boolean; now?: number } = {}): Issue[] {
  const issues: Issue[] = [];
  const now = opts.now ?? Date.now();
  if (o.value === null || o.value === undefined) issues.push({ check: "missing", severity: "fail", message: "Valeur manquante" });
  else if (typeof o.value !== "number" || !Number.isFinite(o.value)) issues.push({ check: "schema", severity: "fail", message: "Valeur non numérique" });
  else if (!opts.allowNegative && o.value < 0) issues.push({ check: "schema", severity: "warn", message: "Valeur négative inattendue" });
  if (!o.retrievedAt || !ISO.test(o.retrievedAt)) issues.push({ check: "date", severity: "fail", message: "Date de récupération invalide" });
  if (o.observedAt) {
    if (!ISO.test(o.observedAt)) issues.push({ check: "date", severity: "fail", message: "Date d'observation invalide" });
    else if (Date.parse(o.observedAt) > now + 36 * 3600e3) issues.push({ check: "date", severity: "fail", message: "Date d'observation dans le futur" });
    else if (o.retrievedAt && Date.parse(o.observedAt) > Date.parse(o.retrievedAt) + 36 * 3600e3)
      issues.push({ check: "date", severity: "warn", message: "Observation postérieure à la récupération" });
  }
  if (opts.expectCurrency && o.currency && o.currency !== opts.expectCurrency)
    issues.push({ check: "unit", severity: "fail", message: `Devise ${o.currency} au lieu de ${opts.expectCurrency}` });
  return issues;
}

/** Robust outlier test on day-over-day changes (MAD-based z-score). Outliers are flagged for review, never deleted. */
export function outlierScore(history: number[], value: number): { z: number | null; isOutlier: boolean } {
  const xs = history.filter((x) => Number.isFinite(x));
  if (xs.length < 10) return { z: null, isOutlier: false };
  const rets: number[] = [];
  for (let i = 1; i < xs.length; i++) if (xs[i - 1] !== 0) rets.push(xs[i] / xs[i - 1] - 1);
  const last = xs[xs.length - 1];
  if (!last) return { z: null, isOutlier: false };
  const r = value / last - 1;
  const sorted = [...rets].sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  const mad = [...rets.map((x) => Math.abs(x - med))].sort((a, b) => a - b)[Math.floor(rets.length / 2)];
  if (!mad) return { z: null, isOutlier: false };
  const z = (0.6745 * (r - med)) / mad;
  return { z, isOutlier: Math.abs(z) > 8 };
}

/**
 * Compares two independent sources for the same quantity. `tolerance` is relative (e.g. 0.002 = 0.2 %)
 * or absolute for rates (`absTolerance`, e.g. 0.05 percentage point). Method differences (reference rate at
 * 16:00 CET vs. market quote) must be reflected in the tolerance and explained in `methodNote`.
 */
export function crossCheck(
  a: { value: number; source: string; at?: string | null },
  b: { value: number; source: string; at?: string | null },
  opts: { tolerance?: number; absTolerance?: number; methodNote?: string },
): { status: "cross_checked" | "conflicting"; diff: number; relDiff: number | null; message: string } {
  const diff = b.value - a.value;
  const relDiff = a.value !== 0 ? diff / Math.abs(a.value) : null;
  const ok = opts.absTolerance !== undefined ? Math.abs(diff) <= opts.absTolerance : relDiff !== null && Math.abs(relDiff) <= (opts.tolerance ?? 0.005);
  const fmt = (x: number) => x.toLocaleString("fr-FR", { maximumFractionDigits: 4 });
  const message = ok
    ? `Recoupé : ${a.source} ${fmt(a.value)} / ${b.source} ${fmt(b.value)}${opts.methodNote ? ` (${opts.methodNote})` : ""}`
    : `Divergence : ${a.source} ${fmt(a.value)}${a.at ? ` (${a.at.slice(0, 10)})` : ""} vs ${b.source} ${fmt(b.value)}${b.at ? ` (${b.at.slice(0, 10)})` : ""}${opts.methodNote ? ` — ${opts.methodNote}` : ""}`;
  return { status: ok ? "cross_checked" : "conflicting", diff, relDiff, message };
}

/** Freshness against the expected cadence of a series. */
export function staleness(observedAt: string | null | undefined, cadence: "intraday" | "daily" | "monthly" | "quarterly" | "annual", now = Date.now()) {
  if (!observedAt) return { stale: true, ageDays: null as number | null };
  const ageDays = (now - Date.parse(observedAt)) / 86400e3;
  const limit = { intraday: 4, daily: 10, monthly: 105, quarterly: 200, annual: 500 }[cadence];
  return { stale: ageDays > limit, ageDays };
}

/** Accounting identities on one balance sheet / income statement period (tolerance 2 %). */
export function accountingChecks(p: {
  assets?: number | null;
  liabilities?: number | null;
  equity?: number | null;
  equityInclNci?: number | null;
  revenue?: number | null;
  costOfRevenue?: number | null;
  grossProfit?: number | null;
  cash?: number | null;
}): Issue[] {
  const out: Issue[] = [];
  const near = (a: number, b: number, tol = 0.02) => Math.abs(a - b) <= tol * Math.max(Math.abs(a), Math.abs(b), 1);
  const eq = p.equityInclNci ?? p.equity;
  if (p.assets != null && p.liabilities != null && eq != null && !near(p.assets, p.liabilities + eq))
    out.push({ check: "accounting", severity: "warn", message: "Actif ≠ passif + capitaux propres (écart > 2 %) — intérêts minoritaires ou capitaux temporaires possibles" });
  if (p.revenue != null && p.costOfRevenue != null && p.grossProfit != null && !near(p.revenue - p.costOfRevenue, p.grossProfit))
    out.push({ check: "accounting", severity: "warn", message: "Marge brute ≠ CA − coût des ventes (écart > 2 %)" });
  if (p.cash != null && p.assets != null && p.cash > p.assets) out.push({ check: "accounting", severity: "fail", message: "Trésorerie supérieure au total de l'actif" });
  return out;
}

/** Detects a probable stock split / reverse split from consecutive share counts. */
export function detectSplit(prevShares: number | null | undefined, shares: number | null | undefined): { ratio: number; message: string } | null {
  if (!prevShares || !shares) return null;
  const r = shares / prevShares;
  for (const k of [2, 3, 4, 5, 8, 10, 20]) {
    if (Math.abs(r - k) / k < 0.04) return { ratio: k, message: `Nombre d'actions × ${k} : division d'actions probable (comparer les données brutes et ajustées)` };
    if (Math.abs(r - 1 / k) * k < 0.04) return { ratio: 1 / k, message: `Nombre d'actions ÷ ${k} : regroupement d'actions probable` };
  }
  return null;
}
