import "server-only";
/**
 * Opportunity Research Score — a relative, percentile-based research aid
 * computed within the screened universe. Not a prediction, not advice.
 */
import { z } from "zod";
import { METRIC_BY_KEY, type MetricKey, type MetricValue, type ScreenerRecord } from "./compute";

export const SCORE_DISCLAIMER =
  "Le score de recherche d'opportunité est un classement relatif (rangs centiles au sein de l'univers filtré) calculé uniquement à partir des données publiées disponibles. Ce n'est ni une prédiction de performance, ni une recommandation d'achat ou de vente, ni un conseil en investissement.";

export type ComponentKey = "quality" | "growth" | "profitability" | "balanceSheet" | "valuation";
export const COMPONENT_KEYS: ComponentKey[] = ["quality", "growth", "profitability", "balanceSheet", "valuation"];

export const WeightsSchema = z
  .object({
    quality: z.number().min(0),
    growth: z.number().min(0),
    profitability: z.number().min(0),
    balanceSheet: z.number().min(0),
    valuation: z.number().min(0),
  })
  .refine((w) => COMPONENT_KEYS.some((k) => w[k] > 0), { message: "Au moins un poids doit être > 0." });
export type ScoreWeights = z.infer<typeof WeightsSchema>;

export const DEFAULT_WEIGHTS: ScoreWeights = { quality: 0.25, growth: 0.2, profitability: 0.25, balanceSheet: 0.15, valuation: 0.15 };

type ValuationMetric = "earnings_yield" | "fcf_yield";
type ScoreMetric = MetricKey | ValuationMetric;

/** metrics per component and direction ("higher" = better) */
export const COMPONENT_METRICS: Record<ComponentKey, { metric: ScoreMetric; better: "higher" | "lower" }[]> = {
  quality: [
    { metric: "roe", better: "higher" },
    { metric: "roa", better: "higher" },
    { metric: "fcf_margin", better: "higher" },
  ],
  growth: [
    { metric: "revenue_growth_yoy", better: "higher" },
    { metric: "revenue_cagr_2y", better: "higher" },
  ],
  profitability: [
    { metric: "gross_margin", better: "higher" },
    { metric: "operating_margin", better: "higher" },
    { metric: "net_margin", better: "higher" },
  ],
  balanceSheet: [
    { metric: "debt_to_equity", better: "lower" },
    { metric: "liabilities_to_assets", better: "lower" },
  ],
  valuation: [
    { metric: "earnings_yield", better: "higher" },
    { metric: "fcf_yield", better: "higher" },
  ],
};

export type MarketCapInput = { value: number; asOf: string; source: string };

export type MetricScore = { metric: ScoreMetric; value: number; percentile: number; better: "higher" | "lower"; n: number; inputs?: MetricValue["inputs"]; marketCap?: MarketCapInput };

export type ComponentScore = {
  score: number | null;
  /** weight requested by the caller (normalised to sum 1 over all components) */
  weightRequested: number;
  /** weight effectively applied for this record after renormalisation (0 if excluded) */
  weightApplied: number;
  metrics: MetricScore[];
  reason?: string;
};

export type ScoredRecord = {
  cik: number;
  entityName: string;
  score: number | null;
  reason?: string;
  components: Record<ComponentKey, ComponentScore>;
  notes: string[];
};

export type ScoreResult = {
  disclaimer: string;
  universeSize: number;
  weightsRequested: ScoreWeights;
  valuationIncluded: boolean;
  notes: string[];
  results: ScoredRecord[];
};

/** Mid-rank percentile in [0, 100]: (below + ½·equal) / n; a single value → 50. */
export function percentileRank(value: number, sorted: number[]): number {
  let below = 0;
  let equal = 0;
  for (const v of sorted) {
    if (v < value) below++;
    else if (v === value) equal++;
  }
  return sorted.length ? ((below + 0.5 * equal) / sorted.length) * 100 : 50;
}

export function scoreUniverse(
  records: ScreenerRecord[],
  opts: { weights?: Partial<ScoreWeights>; marketCaps?: Record<string, MarketCapInput | undefined>; minComponents?: number } = {},
): ScoreResult {
  const weights = WeightsSchema.parse({ ...DEFAULT_WEIGHTS, ...opts.weights });
  const minComponents = opts.minComponents ?? 2;
  const notes: string[] = [];
  const caps = opts.marketCaps ?? {};
  const valuationIncluded = weights.valuation > 0 && Object.values(caps).some((c) => c && c.value > 0);
  if (!valuationIncluded) {
    notes.push(
      weights.valuation > 0
        ? "Valorisation exclue : aucune capitalisation boursière / aucun cours fourni (les frames SEC n'en contiennent pas). Les autres poids sont renormalisés pour totaliser 100 %."
        : "Valorisation exclue (poids 0).",
    );
  }
  const totalW = COMPONENT_KEYS.reduce((s, k) => s + weights[k], 0);
  const requested = Object.fromEntries(COMPONENT_KEYS.map((k) => [k, weights[k] / totalW])) as ScoreWeights;

  // value extraction (with valuation derived from caller-provided market caps)
  const valueOf = (r: ScreenerRecord, m: ScoreMetric): { value: number; inputs?: MetricValue["inputs"]; marketCap?: MarketCapInput } | null => {
    if (m === "earnings_yield" || m === "fcf_yield") {
      const cap = caps[String(r.cik)];
      if (!cap || !(cap.value > 0)) return null;
      const num = m === "earnings_yield" ? r.metrics.net_income : r.metrics.fcf;
      if (num.value == null) return null;
      return { value: num.value / cap.value, inputs: num.inputs, marketCap: cap };
    }
    const mv = r.metrics[m];
    return mv?.value == null ? null : { value: mv.value, inputs: mv.inputs };
  };

  // universe distributions
  const dist = new Map<ScoreMetric, number[]>();
  for (const k of COMPONENT_KEYS) {
    for (const { metric } of COMPONENT_METRICS[k]) {
      const xs: number[] = [];
      for (const r of records) {
        const v = valueOf(r, metric);
        if (v) xs.push(v.value);
      }
      dist.set(metric, xs.sort((a, b) => a - b));
    }
  }

  const results: ScoredRecord[] = records.map((r) => {
    const components = {} as Record<ComponentKey, ComponentScore>;
    const recNotes: string[] = [];
    for (const k of COMPONENT_KEYS) {
      const metrics: MetricScore[] = [];
      if (k === "valuation" && !valuationIncluded) {
        components[k] = { score: null, weightRequested: requested[k], weightApplied: 0, metrics, reason: "Aucune capitalisation boursière fournie." };
        continue;
      }
      for (const { metric, better } of COMPONENT_METRICS[k]) {
        const v = valueOf(r, metric);
        if (!v) continue;
        const xs = dist.get(metric)!;
        const p = percentileRank(v.value, xs);
        metrics.push({ metric, value: v.value, percentile: Math.round((better === "lower" ? 100 - p : p) * 10) / 10, better, n: xs.length, inputs: v.inputs, marketCap: v.marketCap });
      }
      const score = metrics.length ? Math.round((metrics.reduce((s, x) => s + x.percentile, 0) / metrics.length) * 10) / 10 : null;
      components[k] = {
        score,
        weightRequested: requested[k],
        weightApplied: 0,
        metrics,
        reason: score == null ? (k === "valuation" ? "Capitalisation ou résultat/FCF indisponible pour cette société." : "Aucune donnée disponible pour cette composante.") : undefined,
      };
    }
    const avail = COMPONENT_KEYS.filter((k) => components[k].score != null && weights[k] > 0);
    const wSum = avail.reduce((s, k) => s + requested[k], 0);
    if (avail.length < minComponents || wSum <= 0) {
      return { cik: r.cik, entityName: r.entityName, score: null, reason: `Moins de ${minComponents} composantes calculables.`, components, notes: recNotes };
    }
    for (const k of avail) components[k].weightApplied = Math.round((requested[k] / wSum) * 10000) / 10000;
    const missing = COMPONENT_KEYS.filter((k) => weights[k] > 0 && components[k].score == null && !(k === "valuation" && !valuationIncluded));
    if (missing.length) recNotes.push(`Composantes sans données (${missing.join(", ")}) exclues ; poids renormalisés.`);
    const score = avail.reduce((s, k) => s + (components[k].score as number) * (requested[k] / wSum), 0);
    return { cik: r.cik, entityName: r.entityName, score: Math.round(score * 10) / 10, components, notes: recNotes };
  });

  results.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.entityName.localeCompare(b.entityName));
  notes.push("Rangs centiles calculés au sein de l'univers fourni : un score dépend de l'échantillon et n'est pas comparable d'un filtrage à l'autre.");
  return { disclaimer: SCORE_DISCLAIMER, universeSize: records.length, weightsRequested: requested, valuationIncluded, notes, results };
}

/** Labels for UI */
export const SCORE_METRIC_LABEL = (m: ScoreMetric) =>
  m === "earnings_yield" ? "Rendement bénéficiaire (RN / capitalisation)" : m === "fcf_yield" ? "Rendement FCF (FCF / capitalisation)" : METRIC_BY_KEY[m].label;
