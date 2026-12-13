import "server-only";
import { one } from "../db";
import type { SourceRef } from "@/lib/ai-types";
import { loadCompany, seriesFor, filingsFor, sectorRelevance, type CompanyRow } from "../fundamentals/service";
import type { Point, Provenance, SeriesMap } from "../fundamentals/normalize";
import { CONCEPT_BY_KEY } from "../fundamentals/concepts";
import { DERIVED_BY_KEY } from "../fundamentals/metrics";
import { ensureTickerDirectory } from "../providers/sec";

/** Numbered source registry shared by the whole answer. */
export class Sources {
  list: SourceRef[] = [];
  private byKey = new Map<string, number>();
  /** every numeric value that appeared in evidence — used to verify the final answer */
  numbers: number[] = [];
  add(key: string, s: Omit<SourceRef, "id">): number {
    const hit = this.byKey.get(key);
    if (hit) return hit;
    const id = this.list.length + 1;
    this.list.push({ id, ...s });
    this.byKey.set(key, id);
    return id;
  }
  note(...vals: (number | null | undefined)[]) {
    for (const v of vals) if (v != null && Number.isFinite(v)) this.numbers.push(v);
  }
}

const ALIASES: Record<string, string> = {
  microsoft: "MSFT", alphabet: "GOOGL", google: "GOOGL", amazon: "AMZN", apple: "AAPL", nvidia: "NVDA", asml: "ASML",
  meta: "META", facebook: "META", tesla: "TSLA", netflix: "NFLX", sanofi: "SNY", totalenergies: "TTE", total: "TTE", sap: "SAP",
  "novo nordisk": "NVO", shell: "SHEL", unilever: "UL", "berkshire": "BRK-B", jpmorgan: "JPM", "jp morgan": "JPM", visa: "V",
  mastercard: "MA", broadcom: "AVGO", amd: "AMD", intel: "INTC", oracle: "ORCL", salesforce: "CRM", adobe: "ADBE", tsmc: "TSM",
  "taiwan semiconductor": "TSM", "coca-cola": "KO", pepsico: "PEP", "procter": "PG", "johnson & johnson": "JNJ", pfizer: "PFE",
  "eli lilly": "LLY", lilly: "LLY", walmart: "WMT", costco: "COST", "l'oréal": "LRLHY", stellantis: "STLA", "arm": "ARM",
  astrazeneca: "AZN", bp: "BP", hsbc: "HSBC", ubs: "UBS", "deutsche bank": "DB", ferrari: "RACE", spotify: "SPOT",
};
/** Companies the user may name that are not SEC filers — we must say so rather than guess. */
export const NON_SEC = ["lvmh", "hermès", "hermes", "kering", "airbus", "schneider", "safran", "bnp", "axa", "danone", "essilorluxottica", "dassault", "vinci", "siemens", "allianz", "nestlé", "nestle", "roche", "novartis", "infineon", "adyen", "prosus", "inditex", "iberdrola", "engie", "orange", "michelin", "capgemini", "pernod", "hermès"];

const STOP_TICKERS = new Set(["A", "I", "ROE", "ROA", "ROIC", "FCF", "EPS", "BPA", "PER", "CA", "EV", "EBIT", "EBITDA", "USA", "US", "UE", "IA", "AI", "DCF", "WACC", "CEO", "CFO", "PDF", "GAAP", "IFRS", "TTM", "FY", "Q", "ETF", "BCE", "ECB", "FED", "CAPEX", "OPEX", "BFR", "PIB", "GDP", "CPI", "HICP", "SEC", "AMF", "ESG", "IPO", "M&A", "LBO", "PE", "PB", "P", "B", "VS", "ET", "OU", "LE", "LA", "DE", "DU", "EN", "UN", "IT", "ON", "OR", "AT", "BE", "SO", "NOW", "ALL", "ARE", "ANY", "ONE"]);

export async function detectCompanies(text: string, hint?: string): Promise<{ tickers: string[]; nonSec: string[] }> {
  await ensureTickerDirectory();
  const out: string[] = [];
  if (hint) out.push(hint.toUpperCase());
  const lower = text.toLowerCase();
  for (const [name, t] of Object.entries(ALIASES)) {
    if (new RegExp(`(^|[^a-zà-ü])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-zà-ü]|$)`).test(lower)) out.push(t);
  }
  for (const tok of text.match(/\b[A-Z][A-Z0-9.\-]{0,5}\b/g) ?? []) {
    if (STOP_TICKERS.has(tok)) continue;
    if (await one("select 1 from ticker_directory where ticker = $1", [tok])) out.push(tok);
  }
  const nonSec = NON_SEC.filter((n) => new RegExp(`(^|[^a-zà-ü])${n}([^a-zà-ü]|$)`).test(lower));
  return { tickers: [...new Set(out)].slice(0, 6), nonSec: [...new Set(nonSec)] };
}

export const KEY_METRICS = [
  "revenue", "revenue_growth", "gross_margin", "operating_margin", "net_margin", "net_income", "eps_diluted",
  "cfo", "capex", "fcf", "fcf_margin", "cash_conversion", "roic", "roe", "net_debt", "net_debt_to_ebitda", "shareholder_returns",
];

export const metricLabel = (k: string) => CONCEPT_BY_KEY[k]?.label ?? DERIVED_BY_KEY[k]?.label ?? k;
export const metricKind = (k: string): "currency" | "pct" | "x" | "per_share" | "number" => {
  const c = CONCEPT_BY_KEY[k];
  if (c) return c.unit === "currency" ? "currency" : c.unit === "per_share" ? "per_share" : "number";
  const dk = DERIVED_BY_KEY[k]?.kind;
  return dk === "currency" || dk === "pct" || dk === "x" || dk === "per_share" ? dk : "number";
};

export type CompanyEvidence = {
  company: CompanyRow;
  series: SeriesMap;
  periods: string[]; // selected annual periods (ascending)
  sourceOf: (p: Point, metric?: string) => number[];
  relevance: ReturnType<typeof sectorRelevance>;
  revisions: string[];
  ttm: SeriesMap;
};

function provSources(src: Sources, company: CompanyRow, prov: Provenance | null, depth = 0): number[] {
  if (!prov) return [];
  if (prov.kind === "reported") {
    return [
      src.add(`sec:${prov.accession}`, {
        kind: "sec",
        label: `${company.ticker} · ${prov.form ?? "dépôt"} déposé le ${prov.filed} (SEC EDGAR, accession ${prov.accession})`,
        href: prov.url,
        asOf: prov.filed,
      }),
    ];
  }
  if (depth > 1) return [];
  return [...new Set(prov.inputs.flatMap((i) => provSources(src, company, i.provenance, depth + 1)))];
}

export async function companyEvidence(ticker: string, src: Sources, years = 5): Promise<CompanyEvidence | null> {
  const company = await loadCompany(ticker);
  if (!company) return null;
  const series = await seriesFor(company, "annual");
  const ttm = await seriesFor(company, "ttm");
  const allPeriods = [...new Set((series.revenue ?? series.net_income ?? []).map((p) => p.period))];
  const periods = allPeriods.slice(-years);
  const revisions: string[] = [];
  for (const k of KEY_METRICS) {
    for (const p of series[k] ?? []) {
      if (!periods.includes(p.period)) continue;
      src.note(p.value);
      if (p.provenance?.kind === "reported" && p.provenance.revision) revisions.push(`${metricLabel(k)} ${p.period} : publié ${p.provenance.revision.originalValue.toLocaleString("fr-FR")} puis révisé à ${p.value?.toLocaleString("fr-FR")}`);
    }
  }
  for (const k of KEY_METRICS) {
    const d = DERIVED_BY_KEY[k];
    if (d) src.add(`calc:${k}`, { kind: "calc", label: `Calcul mona. — ${d.label}`, formula: d.formula });
  }
  return {
    company,
    series,
    ttm,
    periods,
    sourceOf: (p, metric?: string) => {
      const ids = provSources(src, company, p.provenance);
      if (metric && DERIVED_BY_KEY[metric]) ids.unshift(src.add(`calc:${metric}`, { kind: "calc", label: `Calcul mona. — ${DERIVED_BY_KEY[metric].label}`, formula: DERIVED_BY_KEY[metric].formula }));
      return ids;
    },
    relevance: sectorRelevance(company.sic),
    revisions,
  };
}

export function value(series: SeriesMap, k: string, period: string) {
  return series[k]?.find((p) => p.period === period);
}

export async function recentFilings(companyId: number, n = 6) {
  return (await filingsFor(companyId, 40)).filter((f) => ["10-K", "10-Q", "20-F", "8-K", "6-K", "40-F"].includes(f.form)).slice(0, n);
}

/** Extract an explicit year window like "entre 2020 et 2026", "sur 10 ans", "dix dernières années". */
export function yearWindow(q: string): { years: number; from?: number; to?: number } {
  const between = q.match(/(?:entre|from|de)\s+(20\d{2}|19\d{2})\s+(?:et|and|à|to)\s+(20\d{2})/i);
  if (between) return { years: Number(between[2]) - Number(between[1]) + 1, from: Number(between[1]), to: Number(between[2]) };
  const words: Record<string, number> = { trois: 3, cinq: 5, sept: 7, dix: 10, quinze: 15, vingt: 20, three: 3, five: 5, ten: 10, twenty: 20 };
  const m = q.match(/(\d{1,2}|trois|cinq|sept|dix|quinze|vingt|three|five|ten|twenty)\s+(?:dernières\s+|derniers\s+|last\s+)?(?:ans|années|years|exercices)/i) ?? q.match(/(?:sur|over|les|the)\s+(\d{1,2}|trois|cinq|dix|vingt)\s+(?:dernières\s+)?(?:ans|années|years)/i);
  if (m) {
    const n = Number(m[1]) || words[m[1].toLowerCase()] || 5;
    return { years: Math.min(20, Math.max(2, n)) };
  }
  return { years: 5 };
}
