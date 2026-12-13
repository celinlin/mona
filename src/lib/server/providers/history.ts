import "server-only";

import { httpGet, ProviderError } from "@/lib/server/providers/http";
import { provider } from "@/lib/server/providers/registry";
import { businessDaysBetween } from "@/lib/portfolio/calendar";
import type { DividendEvent, Issue, PricePoint, PriceSeries, SplitEvent } from "@/lib/portfolio/types";

/**
 * Daily price history from the (unofficial) Yahoo Finance chart endpoint.
 *
 * Yahoo conventions (relied upon by the engine):
 * - `indicators.quote[0].close` is adjusted for splits retroactively, NOT for dividends → `adjusted: true`.
 * - `indicators.adjclose[0].adjclose` is adjusted for splits and dividends.
 * - Timestamps are session times in UTC; the trading date is obtained with `meta.gmtoffset`.
 * Nothing is filled or interpolated: rows without a close are dropped and reported, suspicious points
 * (≤ 0, gaps, large moves, duplicates, still-open session) are kept and flagged.
 */

export const YAHOO_HISTORY_SOURCE = "Yahoo Finance (non officiel, différé)";
const USER_AGENT = "Mozilla/5.0 (mona personal research)";

export type HistoryRange = "1y" | "5y" | "max";

export function chartUrl(symbol: string, range: HistoryRange): string {
  return `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=1d&events=div,split`;
}

export async function fetchDailyHistory(symbol: string, opts: { range: HistoryRange }): Promise<PriceSeries> {
  if (!provider("yahoo").enabled())
    throw new ProviderError("yahoo", "Fournisseur de cours désactivé (MONA_DISABLE_YAHOO=1) — historique indisponible.");
  const url = chartUrl(symbol, opts.range);
  const res = await httpGet("yahoo", url, { headers: { "User-Agent": USER_AGENT } });
  let json: unknown;
  try {
    json = await res.json();
  } catch (e) {
    throw new ProviderError("yahoo", `Réponse illisible pour ${symbol} : ${(e as Error).message}`);
  }
  try {
    return parseChart(json, { url, retrievedAt: new Date().toISOString(), requestedSymbol: symbol });
  } catch (e) {
    throw new ProviderError("yahoo", (e as Error).message);
  }
}

type Num = number | null | undefined;
interface YahooChartJson {
  chart?: {
    result?: {
      meta?: {
        symbol?: string;
        currency?: string;
        gmtoffset?: number;
        currentTradingPeriod?: { regular?: { start?: number; end?: number } };
      };
      timestamp?: number[];
      indicators?: { quote?: { close?: Num[] }[]; adjclose?: { adjclose?: Num[] }[] };
      events?: {
        splits?: Record<string, { date?: number; numerator?: number; denominator?: number; splitRatio?: string }>;
        dividends?: Record<string, { date?: number; amount?: number }>;
      };
    }[] | null;
    error?: { code?: string; description?: string } | null;
  };
}

export interface ParseChartOptions {
  url?: string;
  /** ISO timestamp of retrieval; used to detect a session still open (intraday last point). */
  retrievedAt?: string;
  requestedSymbol?: string;
  /** Flag a point preceded by more than this many business days without data. Default 5. */
  gapBusinessDays?: number;
  /** Flag |close/prev − 1| above this (without a split that day). Default 0.5. */
  largeMoveThreshold?: number;
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/** Pure parser of a Yahoo v8 chart response into a PriceSeries. Throws on an error payload / no result. */
export function parseChart(json: unknown, opts: ParseChartOptions = {}): PriceSeries {
  const j = json as YahooChartJson;
  const r = j?.chart?.result?.[0];
  if (!r) throw new Error(j?.chart?.error?.description ?? `Aucune donnée d'historique${opts.requestedSymbol ? ` pour ${opts.requestedSymbol}` : ""}`);
  const meta = r.meta ?? {};
  const offset = isNum(meta.gmtoffset) ? meta.gmtoffset : 0;
  const toDate = (unix: number) => new Date((unix + offset) * 1000).toISOString().slice(0, 10);
  const issues: Issue[] = [];
  const gapLimit = opts.gapBusinessDays ?? 5;
  const moveLimit = opts.largeMoveThreshold ?? 0.5;
  const symbol = meta.symbol ?? opts.requestedSymbol ?? "";

  if (!meta.currency) issues.push({ severity: "error", code: "missing_currency", message: "Devise absente de la réponse : la série ne peut pas être convertie" });
  if (!isNum(meta.gmtoffset)) issues.push({ severity: "warning", code: "missing_gmtoffset", message: "Décalage horaire absent : dates calculées en UTC" });

  const splits: SplitEvent[] = Object.values(r.events?.splits ?? {})
    .filter((s) => isNum(s.date) && isNum(s.numerator) && isNum(s.denominator) && s.numerator > 0 && s.denominator > 0)
    .map((s) => ({ date: toDate(s.date as number), numerator: s.numerator as number, denominator: s.denominator as number, ratio: (s.numerator as number) / (s.denominator as number) }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  const dividends: DividendEvent[] = Object.values(r.events?.dividends ?? {})
    .filter((d) => isNum(d.date) && isNum(d.amount))
    .map((d) => ({ date: toDate(d.date as number), amount: d.amount as number }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  const splitDates = new Set(splits.map((s) => s.date));

  const ts = r.timestamp ?? [];
  const closes = r.indicators?.quote?.[0]?.close ?? [];
  const adj = r.indicators?.adjclose?.[0]?.adjclose;
  if (!adj) issues.push({ severity: "info", code: "no_adjclose", message: "Pas de cours ajustés (dividendes) dans la réponse" });

  const points: PricePoint[] = [];
  const lastTs: number[] = [];
  let dropped = 0;
  for (let i = 0; i < ts.length; i++) {
    if (!isNum(ts[i])) {
      dropped++;
      continue;
    }
    const date = toDate(ts[i]);
    const c = closes[i];
    if (c === null || c === undefined) {
      dropped++;
      issues.push({ severity: "warning", code: "missing_close", message: `Pas de cours de clôture le ${date} (ligne ignorée)`, ref: date });
      continue;
    }
    const a = adj?.[i];
    const p: PricePoint = { date, close: c, adjClose: isNum(a) ? a : null };
    const flags = new Set<NonNullable<PricePoint["flags"]>[number]>();
    if (!isNum(c) || c <= 0) {
      flags.add("non_positive");
      issues.push({ severity: "warning", code: "non_positive", message: `Cours ${c} le ${date} : conservé mais signalé, jamais utilisé`, ref: date });
    }
    const prev = points.at(-1);
    if (prev && prev.date === date) {
      flags.add("duplicate_date");
      issues.push({ severity: "info", code: "duplicate_date", message: `Plusieurs lignes pour le ${date} : la dernière est conservée`, ref: date });
      points.pop();
      lastTs.pop();
    }
    const before = points.at(-1);
    if (before && before.date > date) {
      issues.push({ severity: "warning", code: "unordered", message: `Horodatage non chronologique le ${date} (ligne ignorée)`, ref: date });
      dropped++;
      continue;
    }
    if (before) {
      const gap = businessDaysBetween(before.date, date);
      if (gap > gapLimit) {
        flags.add("gap_before");
        issues.push({ severity: "warning", code: "gap", message: `Trou de ${gap} jours ouvrés entre le ${before.date} et le ${date}`, ref: date });
      }
      if (before.close > 0 && c > 0 && Math.abs(c / before.close - 1) > moveLimit && !splitDates.has(date)) {
        flags.add("large_move");
        issues.push({ severity: "warning", code: "large_move", message: `Variation de ${((c / before.close - 1) * 100).toFixed(1)} % le ${date} sans division d'action déclarée`, ref: date });
      }
    }
    if (flags.size) p.flags = [...flags];
    points.push(p);
    lastTs.push(ts[i]);
  }

  // Last point of a session still open at retrieval time is not a close.
  const reg = meta.currentTradingPeriod?.regular;
  const retrievedMs = opts.retrievedAt ? Date.parse(opts.retrievedAt) : NaN;
  const last = points.at(-1);
  if (last && reg && isNum(reg.start) && isNum(reg.end) && Number.isFinite(retrievedMs)) {
    const t = lastTs.at(-1) as number;
    if (t >= reg.start && retrievedMs < reg.end * 1000) {
      last.flags = [...(last.flags ?? []), "intraday"];
      issues.push({ severity: "info", code: "intraday", message: `Séance du ${last.date} non clôturée lors de la récupération : point signalé, non utilisé comme clôture`, ref: last.date });
    }
  }

  if (dropped && !issues.some((i) => i.code === "missing_close")) issues.push({ severity: "warning", code: "dropped_rows", message: `${dropped} ligne(s) ignorée(s)` });

  return {
    symbol,
    currency: meta.currency ?? "",
    points,
    source: YAHOO_HISTORY_SOURCE,
    url: opts.url,
    retrievedAt: opts.retrievedAt ?? "",
    adjusted: true,
    events: { splits, dividends },
    quality: { issues, droppedRows: dropped },
  };
}
