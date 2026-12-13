import "server-only";
/**
 * Pure screener computations: frames → one record per CIK.
 * Conventions follow fundamentals/metrics.ts (same F helpers): a missing or
 * non-meaningful input yields `value: null` + `reason`, never 0.
 */
import { F } from "@/lib/server/fundamentals/metrics";
import { FRAME_INPUTS, type FetchedFrame, type FrameProvenance, type FrameSpec, type FrameStatus, type InputKey } from "./frames";

export type MetricUnit = "pct" | "ratio" | "usd" | "usd_per_share";

export type MetricKey =
  | "revenue"
  | "revenue_growth_yoy"
  | "revenue_cagr_2y"
  | "gross_margin"
  | "operating_margin"
  | "net_margin"
  | "roe"
  | "roa"
  | "debt_to_equity"
  | "liabilities_to_assets"
  | "net_cash"
  | "fcf"
  | "fcf_margin"
  | "eps_diluted"
  | "net_income";

export type MetricDef = {
  key: MetricKey;
  label: string;
  unit: MetricUnit;
  formula: string;
  better?: "higher" | "lower";
};

/** pct metrics are stored as fractions (0.15 = 15 %). */
export const SCREENER_METRICS: MetricDef[] = [
  { key: "revenue", label: "Chiffre d'affaires (dernière année)", unit: "usd", formula: "CA publié de la dernière année civile complète", better: "higher" },
  { key: "revenue_growth_yoy", label: "Croissance du CA sur 1 an", unit: "pct", formula: "CA(N) / CA(N−1) − 1 (si CA(N−1) > 0)", better: "higher" },
  { key: "revenue_cagr_2y", label: "TCAM du CA sur 2 ans", unit: "pct", formula: "(CA(N) / CA(N−2))^(1/2) − 1 (si les deux > 0)", better: "higher" },
  { key: "gross_margin", label: "Marge brute", unit: "pct", formula: "Marge brute publiée / CA", better: "higher" },
  { key: "operating_margin", label: "Marge opérationnelle", unit: "pct", formula: "Résultat opérationnel / CA", better: "higher" },
  { key: "net_margin", label: "Marge nette", unit: "pct", formula: "Résultat net / CA", better: "higher" },
  { key: "roe", label: "ROE", unit: "pct", formula: "Résultat net(N) / Capitaux propres de clôture (si > 0)", better: "higher" },
  { key: "roa", label: "ROA", unit: "pct", formula: "Résultat net(N) / Total actif de clôture", better: "higher" },
  { key: "debt_to_equity", label: "Dette LT / capitaux propres", unit: "ratio", formula: "Dette long terme / Capitaux propres (si > 0)", better: "lower" },
  { key: "liabilities_to_assets", label: "Dettes totales / actif", unit: "ratio", formula: "Total passif (Liabilities) / Total actif", better: "lower" },
  { key: "net_cash", label: "Trésorerie nette", unit: "usd", formula: "Trésorerie − Dette long terme", better: "higher" },
  { key: "fcf", label: "Free cash-flow", unit: "usd", formula: "Cash-flow opérationnel − |CAPEX|", better: "higher" },
  { key: "fcf_margin", label: "Marge de FCF", unit: "pct", formula: "FCF / CA", better: "higher" },
  { key: "eps_diluted", label: "BPA dilué", unit: "usd_per_share", formula: "BPA dilué publié", better: "higher" },
  { key: "net_income", label: "Résultat net", unit: "usd", formula: "Résultat net publié", better: "higher" },
];
export const METRIC_KEYS = SCREENER_METRICS.map((m) => m.key) as [MetricKey, ...MetricKey[]];
export const METRIC_BY_KEY = Object.fromEntries(SCREENER_METRICS.map((m) => [m.key, m])) as Record<MetricKey, MetricDef>;

export type InputUsed = {
  input: InputKey;
  value: number;
} & Pick<FrameProvenance, "concept" | "unit" | "period" | "accn" | "start" | "end" | "filed" | "frameUrl">;

export type MetricValue = {
  value: number | null;
  /** why the value is null (never filled with 0) */
  reason?: string;
  formula: string;
  /** frames period(s) the metric refers to, e.g. "CY2025" or "CY2025 / CY2025Q4I" */
  period: string | null;
  inputs: InputUsed[];
  notes?: string[];
};

export type ScreenerRecord = {
  cik: number;
  entityName: string;
  /** declared business address from frames ("US-CA", "CN-"…), not the listing country */
  loc: string | null;
  /** revenue concept used for the latest year (null if no revenue) */
  revenueConcept: string | null;
  metrics: Record<MetricKey, MetricValue>;
  completeness: { score: number; available: number; total: number; missing: MetricKey[] };
};

export type FrameStatusSummary = { url: string; key: InputKey; concept: string; period: string; status: FrameStatus; values: number; error?: string };

export type ScreenerDataset = {
  generatedAt: string;
  years: number[];
  lastYear: number;
  instantPeriod: string;
  methodNote: string;
  frames: FrameStatusSummary[];
  records: ScreenerRecord[];
};

export const METHOD_NOTE = [
  "Source unique : API SEC EDGAR XBRL « frames » (us-gaap, USD) — une valeur par société, concept et période.",
  "Alignement calendaire : les périodes « CYAAAA » regroupent l'exercice dont la durée (≈ 365 j ± 30) s'aligne au mieux sur l'année civile ; pour un exercice décalé (ex. clôture en mai ou septembre), la valeur « CY2025 » peut correspondre à un exercice fiscal différent. Les dates start/end réelles sont conservées dans chaque provenance.",
  "Bilan : instant « CYAAAAQ4I » (≈ 31 décembre de la dernière année), capitaux propres et actifs de clôture (pas de moyenne d'ouverture/clôture).",
  "Dette : uniquement la dette long terme (LongTermDebt, sinon LongTermDebtNoncurrent) ; la dette court terme n'est pas incluse. Une société sans dette déclarée a une trésorerie nette et un ratio d'endettement « données manquantes », jamais 0.",
  "Chiffre d'affaires : RevenueFromContractWithCustomerExcludingAssessedTax, sinon Revenues, choisi par société ; le concept utilisé est indiqué.",
  "Non couvert : sociétés publiant en IFRS ou dans une autre devise que l'USD, valorisation (aucun cours), secteur, date de dépôt (absente des frames).",
].join(" ");

type Fact = { value: number; prov: FrameProvenance; key: InputKey; priority: number };

/** key → period → cik → facts by concept priority */
type Index = Map<InputKey, Map<string, Map<number, Fact[]>>>;

function buildIndex(frames: FetchedFrame[]) {
  const idx: Index = new Map();
  const names = new Map<number, { entityName: string; loc: string | null; end: string }>();
  for (const f of frames) {
    if (f.status !== "ok") continue;
    const byPeriod = idx.get(f.request.key) ?? new Map<string, Map<number, Fact[]>>();
    idx.set(f.request.key, byPeriod);
    const byCik = byPeriod.get(f.request.period) ?? new Map<number, Fact[]>();
    byPeriod.set(f.request.period, byCik);
    for (const v of f.values) {
      const list = byCik.get(v.cik) ?? [];
      list.push({ value: v.value, prov: v.provenance, key: f.request.key, priority: f.request.priority });
      byCik.set(v.cik, list);
      // keep the most recent name/location seen
      const prev = names.get(v.cik);
      if (!prev || v.provenance.end >= prev.end) names.set(v.cik, { entityName: v.entityName, loc: v.loc, end: v.provenance.end });
    }
  }
  for (const byPeriod of idx.values()) for (const byCik of byPeriod.values()) for (const l of byCik.values()) l.sort((a, b) => a.priority - b.priority);
  return { idx, names };
}

const used = (f: Fact): InputUsed => ({
  input: f.key,
  value: f.value,
  concept: f.prov.concept,
  unit: f.prov.unit,
  period: f.prov.period,
  accn: f.prov.accn,
  start: f.prov.start,
  end: f.prov.end,
  filed: f.prov.filed,
  frameUrl: f.prov.frameUrl,
});

const LABEL: Record<InputKey, string> = Object.fromEntries(FRAME_INPUTS.map((d) => [d.key, d.label])) as Record<InputKey, string>;

export function buildRecords(input: { spec: FrameSpec; frames: FetchedFrame[] }, opts: { now?: Date } = {}): ScreenerDataset {
  const { spec, frames } = input;
  const { idx, names } = buildIndex(frames);
  const years = [...spec.years].sort((a, b) => a - b);
  const N = years[years.length - 1];
  const inst = spec.instantPeriod;
  const failedKeys = new Set(frames.filter((f) => f.status === "error").map((f) => `${f.request.key}|${f.request.period}`));

  const ciks = new Set<number>();
  for (const byPeriod of idx.values()) for (const byCik of byPeriod.values()) for (const c of byCik.keys()) ciks.add(c);

  const records: ScreenerRecord[] = [];
  for (const cik of [...ciks].sort((a, b) => a - b)) {
    const raw = (key: InputKey, period: string) => idx.get(key)?.get(period)?.get(cik) ?? [];
    const missingReason = (key: InputKey, period: string) =>
      failedKeys.has(`${key}|${period}`)
        ? `${LABEL[key]} (${period}) indisponible : échec de téléchargement du frame.`
        : `${LABEL[key]} non publié(e) pour ${period} dans les frames SEC (USD).`;

    /** single-concept or priority lookup */
    const get = (key: InputKey, period: string): Fact | undefined => raw(key, period)[0];

    // ---- revenue: choose the concept per company, keep it stable across years when possible
    const revPrimary = (() => {
      const latest = raw("revenue", `CY${N}`)[0];
      if (latest) return latest.prov.concept;
      for (const y of [...years].reverse()) {
        const f = raw("revenue", `CY${y}`)[0];
        if (f) return f.prov.concept;
      }
      return null;
    })();
    const revenue = (y: number): Fact | undefined => {
      const list = raw("revenue", `CY${y}`);
      return list.find((f) => f.prov.concept === revPrimary) ?? list[0];
    };

    const m = {} as Record<MetricKey, MetricValue>;
    const def = (k: MetricKey) => METRIC_BY_KEY[k];
    const nul = (k: MetricKey, reason: string, period: string | null, inputs: InputUsed[] = []): MetricValue => ({ value: null, reason, formula: def(k).formula, period, inputs });
    const ok = (k: MetricKey, value: number | null, period: string, inputs: InputUsed[], reasonIfNull: string, notes?: string[]): MetricValue =>
      value == null || !Number.isFinite(value)
        ? { value: null, reason: reasonIfNull, formula: def(k).formula, period, inputs, notes }
        : { value, formula: def(k).formula, period, inputs, notes: notes && notes.length ? notes : undefined };

    const pN = `CY${N}`;
    const rN = revenue(N);
    const rN1 = revenue(N - 1);
    const rN2 = revenue(N - 2);
    const revNote = (fs: (Fact | undefined)[]) => {
      const cs = new Set(fs.filter(Boolean).map((f) => f!.prov.concept));
      return cs.size > 1 ? [`Concepts de CA différents selon l'année (${[...cs].join(", ")}) : comparabilité à vérifier.`] : [];
    };

    m.revenue = rN ? ok("revenue", rN.value, pN, [used(rN)], "") : nul("revenue", missingReason("revenue", pN), pN);

    // growth y/y
    if (!rN || !rN1) m.revenue_growth_yoy = nul("revenue_growth_yoy", !rN ? missingReason("revenue", pN) : missingReason("revenue", `CY${N - 1}`), `CY${N - 1}→${pN}`, [rN, rN1].filter(Boolean).map((f) => used(f!)));
    else m.revenue_growth_yoy = ok("revenue_growth_yoy", F.growth(rN.value, rN1.value), `CY${N - 1}→${pN}`, [used(rN1), used(rN)], "CA de l'année précédente ≤ 0 : croissance non significative.", revNote([rN, rN1]));

    // 2-year CAGR
    if (years.length < 3) m.revenue_cagr_2y = nul("revenue_cagr_2y", "Moins de 3 années civiles chargées.", null);
    else if (!rN || !rN2) m.revenue_cagr_2y = nul("revenue_cagr_2y", !rN ? missingReason("revenue", pN) : missingReason("revenue", `CY${N - 2}`), `CY${N - 2}→${pN}`, [rN, rN2].filter(Boolean).map((f) => used(f!)));
    else m.revenue_cagr_2y = ok("revenue_cagr_2y", F.cagr(rN2.value, rN.value, 2), `CY${N - 2}→${pN}`, [used(rN2), used(rN)], "TCAM non calculable : une des deux extrémités est ≤ 0.", revNote([rN, rN2]));

    // margins (latest year)
    const margin = (k: MetricKey, key: InputKey) => {
      const a = get(key, pN);
      if (!a) return nul(k, missingReason(key, pN), pN, rN ? [used(rN)] : []);
      if (!rN) return nul(k, missingReason("revenue", pN), pN, [used(a)]);
      return ok(k, F.margin(a.value, rN.value), pN, [used(a), used(rN)], "CA ≤ 0 : marge non significative.");
    };
    m.gross_margin = margin("gross_margin", "gross_profit");
    m.operating_margin = margin("operating_margin", "operating_income");
    m.net_margin = margin("net_margin", "net_income");

    // returns & balance sheet
    const ni = get("net_income", pN);
    const eq = get("equity", inst);
    const assets = get("total_assets", inst);
    const liab = get("total_liabilities", inst);
    const cash = get("cash", inst);
    const ltd = get("long_term_debt", inst);
    const mixed = `${pN} / ${inst}`;

    const pair = (k: MetricKey, a: Fact | undefined, aKey: InputKey, aPer: string, b: Fact | undefined, bKey: InputKey, bPer: string, fn: (x: number, y: number) => number | null, nullReason: string, notes?: string[]) => {
      if (!a) return nul(k, missingReason(aKey, aPer), mixed, b ? [used(b)] : []);
      if (!b) return nul(k, missingReason(bKey, bPer), mixed, [used(a)]);
      return ok(k, fn(a.value, b.value), aPer === bPer ? aPer : mixed, [used(a), used(b)], nullReason, notes);
    };
    const positiveDenom = (x: number, y: number) => (y > 0 ? x / y : null);
    m.roe = pair("roe", ni, "net_income", pN, eq, "equity", inst, positiveDenom, "Capitaux propres ≤ 0 : ROE non significatif.", ["Capitaux propres de clôture (pas de moyenne)."]);
    m.roa = pair("roa", ni, "net_income", pN, assets, "total_assets", inst, positiveDenom, "Total actif ≤ 0.");
    m.debt_to_equity = pair("debt_to_equity", ltd, "long_term_debt", inst, eq, "equity", inst, positiveDenom, "Capitaux propres ≤ 0 : ratio non significatif.", ["Dette long terme uniquement (dette CT exclue)."]);
    m.liabilities_to_assets = pair("liabilities_to_assets", liab, "total_liabilities", inst, assets, "total_assets", inst, positiveDenom, "Total actif ≤ 0.");
    m.net_cash = pair("net_cash", cash, "cash", inst, ltd, "long_term_debt", inst, (c, d) => c - d, "", ["Trésorerie − dette long terme (dette CT exclue)."]);

    // cash flow
    const cfo = get("cfo", pN);
    const capex = get("capex", pN);
    m.fcf = pair("fcf", cfo, "cfo", pN, capex, "capex", pN, F.fcf, "");
    if (m.fcf.value == null) m.fcf_margin = nul("fcf_margin", m.fcf.reason ?? "FCF indisponible.", pN, m.fcf.inputs);
    else if (!rN) m.fcf_margin = nul("fcf_margin", missingReason("revenue", pN), pN, m.fcf.inputs);
    else m.fcf_margin = ok("fcf_margin", F.margin(m.fcf.value, rN.value), pN, [...m.fcf.inputs, used(rN)], "CA ≤ 0 : marge non significative.");

    const eps = get("eps_diluted", pN);
    m.eps_diluted = eps ? ok("eps_diluted", eps.value, pN, [used(eps)], "") : nul("eps_diluted", missingReason("eps_diluted", pN), pN);
    m.net_income = ni ? ok("net_income", ni.value, pN, [used(ni)], "") : nul("net_income", missingReason("net_income", pN), pN);

    const missing = METRIC_KEYS.filter((k) => m[k].value == null);
    const total = METRIC_KEYS.length;
    const nm = names.get(cik);
    records.push({
      cik,
      entityName: nm?.entityName ?? "",
      loc: nm?.loc ?? null,
      revenueConcept: rN?.prov.concept ?? null,
      metrics: m,
      completeness: { score: Math.round(((total - missing.length) / total) * 1000) / 1000, available: total - missing.length, total, missing },
    });
  }

  return {
    generatedAt: (opts.now ?? new Date()).toISOString(),
    years,
    lastYear: N,
    instantPeriod: inst,
    methodNote: METHOD_NOTE,
    frames: frames.map((f) => ({ url: f.request.url, key: f.request.key, concept: f.request.concept, period: f.request.period, status: f.status, values: f.values.length, error: f.error })),
    records,
  };
}

/** ISO-like country prefix of a frames `loc` ("US-CA" → "US", "CN-" → "CN"), null when unknown. */
export function countryFromLoc(loc: string | null | undefined): string | null {
  if (!loc) return null;
  const c = loc.split("-")[0]?.trim().toUpperCase();
  return c && /^[A-Z0-9]{2}$/.test(c) ? c : null;
}
