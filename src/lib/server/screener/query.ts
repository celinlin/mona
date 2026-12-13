import "server-only";
import { loadScreenerUniverse, type ScreenerMeta } from "./ingest";
import { applyFilters, validateFilters, type ScreenerFilter, type SortSpec, describeFilter } from "./filters";
import { metadataFromFrameLocations, parseScreenerQuery, type NlResult } from "./nl";
import { scoreUniverse, SCORE_DISCLAIMER, COMPONENT_KEYS, type ScoreWeights, type ComponentKey } from "./score";
import { METRIC_KEYS, type MetricKey, type ScreenerRecord } from "./compute";

type Universe = Awaited<ReturnType<typeof loadScreenerUniverse>>;
let cache: { at: number; u: Universe } | null = null;
async function universe(): Promise<Universe> {
  if (cache && Date.now() - cache.at < 10 * 60_000) return cache.u;
  const u = await loadScreenerUniverse();
  cache = { at: Date.now(), u };
  return u;
}

export type ScreenerParams = { q?: string; f?: string; sort?: string; dir?: string; page?: string; w?: string; all?: string } & Partial<Record<`w_${ComponentKey}`, string>>;

export type ScreenerRow = {
  cik: number;
  ticker: string | null;
  name: string;
  loc: string | null;
  completeness: ScreenerRecord["completeness"];
  metrics: Record<string, { value: number | null; period: string | null; reason?: string; inputs: { concept: string; period: string; filed: string | null; accn: string; frameUrl: string; value: number }[] }>;
  score: number | null;
  scoreReason?: string;
  components: Record<ComponentKey, { score: number | null; weightApplied: number; reason?: string }>;
};

export const REVENUE_FLOOR: ScreenerFilter = { metric: "revenue", op: ">=", value: 50e6, unit: "usd" };

export async function runScreener(p: ScreenerParams) {
  const u = await universe();
  const meta: ScreenerMeta | null = u.meta;
  const countryMeta = metadataFromFrameLocations(u.records.map((r) => ({ cik: r.cik, loc: r.loc })));
  let nl: NlResult | null = null;
  let filters: ScreenerFilter[] = [];
  const errors: string[] = [];
  if (p.f) {
    try {
      const v = validateFilters(JSON.parse(p.f));
      if (v.ok) filters = v.filters;
      else errors.push(...v.errors);
    } catch {
      errors.push("Filtres illisibles");
    }
  }
  if (p.q?.trim()) {
    nl = parseScreenerQuery(p.q.slice(0, 300), { metadata: countryMeta });
    if (!p.f) filters = nl.filters;
  }
  let weights: Partial<ScoreWeights> | undefined;
  const wForm = COMPONENT_KEYS.filter((k) => p[`w_${k}`] != null && p[`w_${k}`] !== "");
  if (wForm.length) weights = Object.fromEntries(wForm.map((k) => [k, Math.max(0, Math.min(1, Number(p[`w_${k}`]) || 0))]));
  else if (p.w) {
    try {
      weights = JSON.parse(p.w);
    } catch {
      errors.push("Pondérations illisibles");
    }
  }
  const sortMetric = p.sort && (p.sort === "score" || p.sort === "entityName" || p.sort === "completeness" || (METRIC_KEYS as string[]).includes(p.sort)) ? p.sort : "score";
  const dir = p.dir === "asc" ? "asc" : "desc";
  const country = nl?.country ? { in: nl.country.in, metadata: countryMeta } : undefined;
  // Default size floor: without it, shells and micro-caps with near-zero revenue dominate ratio rankings
  // (margins of several thousand %). Visible as a removable criterion; skipped when the user sets a revenue filter.
  const floor = p.all !== "1" && !filters.some((f) => f.metric === "revenue");
  const effective: ScreenerFilter[] = floor ? [...filters, REVENUE_FLOOR] : filters;
  // filter everything first (no pagination), then score the filtered universe, then sort & paginate
  const all = applyFilters(u.records, effective, { country, pageSize: 1_000_000, page: 1, sort: sortMetric === "score" ? undefined : ({ metric: sortMetric, dir } as SortSpec) });
  let scored;
  try {
    scored = scoreUniverse(all.items, { weights });
  } catch (e) {
    errors.push(`Pondérations invalides : ${(e as Error).message}`);
    scored = scoreUniverse(all.items);
  }
  const byCik = new Map(scored.results.map((s) => [s.cik, s]));
  let items = all.items;
  if (sortMetric === "score") items = [...items].sort((a, b) => (byCik.get(b.cik)?.score ?? -1) - (byCik.get(a.cik)?.score ?? -1) || a.entityName.localeCompare(b.entityName));
  const pageSize = 50;
  const page = Math.max(1, Math.min(Number(p.page) || 1, Math.max(1, Math.ceil(items.length / pageSize))));
  const tickers = new Map(u.records.map((r) => [r.cik, r.ticker]));
  const rows: ScreenerRow[] = items.slice((page - 1) * pageSize, page * pageSize).map((r) => {
    const s = byCik.get(r.cik);
    return {
      cik: r.cik,
      ticker: tickers.get(r.cik) ?? null,
      name: r.entityName,
      loc: r.loc,
      completeness: r.completeness,
      metrics: Object.fromEntries(
        Object.entries(r.metrics).map(([k, m]) => [k, { value: m.value, period: m.period, reason: m.reason, inputs: m.inputs.map((i) => ({ concept: i.concept, period: i.period, filed: i.filed, accn: i.accn, frameUrl: i.frameUrl, value: i.value })) }]),
      ),
      score: s?.score ?? null,
      scoreReason: s?.reason,
      components: Object.fromEntries(Object.entries(s?.components ?? {}).map(([k, c]) => [k, { score: c.score, weightApplied: c.weightApplied, reason: c.reason }])) as ScreenerRow["components"],
    };
  });
  return {
    rows,
    total: items.length,
    universe: u.records.length,
    page,
    pageCount: Math.max(1, Math.ceil(items.length / pageSize)),
    missingData: all.missingData,
    rejected: all.rejected,
    filters,
    criteria: filters.map(describeFilter),
    floor: floor ? describeFilter(REVENUE_FLOOR) : null,
    nl,
    errors,
    sort: sortMetric as MetricKey | "score" | "entityName" | "completeness",
    dir,
    score: { disclaimer: SCORE_DISCLAIMER, notes: scored.notes, weights: scored.weightsRequested },
    meta: meta ? { years: meta.years, lastYear: meta.lastYear, instantPeriod: meta.instantPeriod, methodNote: meta.methodNote, framesOk: meta.frames.filter((f) => f.status === "ok").length, framesTotal: meta.frames.length } : null,
    computedAt: u.computedAt,
  };
}
export type ScreenerResult = Awaited<ReturnType<typeof runScreener>>;
