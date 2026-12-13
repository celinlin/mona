import "server-only";
import { asUser, q } from "./db";
import { fetchDailyHistory, type HistoryRange } from "./providers/history";
import {
  allocation,
  annualizedVolatility,
  benchmarkStats,
  buildPositions,
  concentration,
  maxDrawdown,
  moneyWeightedReturn,
  portfolioValueSeries,
  timeWeightedReturn,
  validateTransactions,
  valuePortfolio,
  wealthIndex,
} from "@/lib/portfolio/engine";
import type { FxSeries, InstrumentMetadata, Issue, PriceSeries, SeriesPoint, Transaction } from "@/lib/portfolio/types";

// SEC "business address" codes: US states are two letters; other countries use EDGAR codes.
const US_STATES = new Set("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR".split(" "));
function countryLabel(c: string | null): string | null {
  if (!c) return null;
  return US_STATES.has(c.toUpperCase()) ? "États-Unis" : c;
}

export type TxRow = Transaction & { note: string | null };

export async function listTransactions(userId: string): Promise<TxRow[]> {
  const rows = await asUser(userId, (t) =>
    t.query<{ id: number; ticker: string; type: Transaction["type"]; date: string; quantity: number | null; price: number | null; currency: string; fees: number; note: string | null }>(
      "select id, ticker, type, date, quantity, price, currency, fees, note from portfolio_transactions where user_id = $1 order by date, id",
      [userId],
    ),
  );
  return rows.map((r) => ({ id: String(r.id), ticker: r.ticker, type: r.type, date: r.date, quantity: r.quantity ?? 0, price: r.price ?? 0, currency: r.currency, fees: r.fees ?? 0, note: r.note }));
}

// ---------------------------------------------------------------- market data (cached per process)

const histCache = new Map<string, { at: number; series?: PriceSeries; error?: string }>();
const HIST_TTL = 6 * 3600_000;

async function history(symbol: string, range: HistoryRange): Promise<{ series?: PriceSeries; error?: string }> {
  const key = `${symbol}|${range}`;
  const hit = histCache.get(key);
  if (hit && Date.now() - hit.at < HIST_TTL) return hit;
  let v: { at: number; series?: PriceSeries; error?: string };
  try {
    v = { at: Date.now(), series: await fetchDailyHistory(symbol, { range }) };
  } catch (e) {
    v = { at: Date.now(), error: (e as Error).message };
  }
  histCache.set(key, v);
  return v;
}

function rangeFor(start: string): HistoryRange {
  const days = (Date.now() - Date.parse(start)) / 86400e3;
  return days < 360 ? "1y" : days < 5 * 365 - 10 ? "5y" : "max";
}

/** EUR-based reference rates published by the ECB, as stored by the macro job (no other source). */
async function ecbFx(): Promise<FxSeries[]> {
  const rows = await q<{ series_id: string; date: string; value: number; retrieved_at: string }>(
    `select o.series_id, o.date, o.value, s.retrieved_at from macro_observations o join macro_series s on s.series_id = o.series_id
     where o.series_id in ('EURUSD','EURGBP','EURJPY','EURCHF','EURCNY') order by o.series_id, o.date`,
  );
  const by = new Map<string, FxSeries>();
  for (const r of rows) {
    const quote = r.series_id.slice(3);
    if (!by.has(quote)) by.set(quote, { base: "EUR", quote, points: [], source: "BCE — taux de référence", retrievedAt: r.retrieved_at });
    by.get(quote)!.points.push({ date: r.date, rate: r.value });
  }
  return [...by.values()];
}

export type PortfolioReport = Awaited<ReturnType<typeof portfolioReport>>;

/**
 * Deterministic portfolio analysis from the user's own ledger. Missing prices or FX rates are reported,
 * never estimated: an unvalued line lowers the coverage and blocks the metrics that would need it.
 */
export async function portfolioReport(userId: string, baseCurrency = "EUR", benchmark = "^GSPC") {
  const txs = await listTransactions(userId);
  const today = new Date().toISOString().slice(0, 10);
  const { issues: txIssues } = validateTransactions(txs);
  const pos = buildPositions(txs, today);
  if (!txs.length) return { txs, positions: pos, valuation: null, series: null, metrics: null, allocation: null, concentration: null, issues: [] as Issue[], dataErrors: [] as string[], baseCurrency, benchmark };
  const start = txs[0].date;
  const tickers = [...new Set(txs.filter((t) => t.ticker && !["deposit", "withdrawal", "fee"].includes(t.type)).map((t) => t.ticker))];
  const range = rangeFor(start);
  const dataErrors: string[] = [];
  const prices: Record<string, PriceSeries> = {};
  await Promise.all(
    [...tickers, benchmark].map(async (s) => {
      const h = await history(s, range);
      if (h.series) prices[s] = h.series;
      else dataErrors.push(`${s} : ${h.error ?? "historique indisponible"}`);
    }),
  );
  const fx = await ecbFx();
  const valuation = valuePortfolio(pos.positions, prices, fx, baseCurrency, today);
  const series = portfolioValueSeries(txs, prices, fx, baseCurrency, { start, end: today, flowMode: "securities-only" });
  const flowPts = series.points;
  const twr = timeWeightedReturn(flowPts);
  const mwr = moneyWeightedReturn(flowPts);
  const wi = wealthIndex(flowPts);
  const vol = wi.reason ? null : annualizedVolatility(wi.points);
  const dd = wi.reason ? null : maxDrawdown(wi.points);
  const bench: SeriesPoint[] = prices[benchmark]?.points.filter((p) => p.date >= start).map((p) => ({ date: p.date, value: p.adjClose ?? p.close })) ?? [];
  const beta = wi.reason || !bench.length ? null : benchmarkStats(wi.points, bench);
  const meta: Record<string, InstrumentMetadata> = {};
  if (tickers.length) {
    const rows = await q<{ ticker: string; name: string; sic_description: string | null; country: string | null }>(
      `select ticker, name, sic_description, country from companies where ticker = any($1)`,
      [tickers],
    );
    for (const r of rows) meta[r.ticker] = { name: r.name, sector: r.sic_description, country: countryLabel(r.country) };
  }
  return {
    txs,
    positions: pos,
    valuation,
    series: { points: flowPts.map((p) => ({ date: p.date, value: p.value })), wealth: wi.points, wealthReason: wi.reason, bench },
    metrics: { twr, mwr, vol, dd, beta, wealthReason: wi.reason },
    allocation: { sector: allocation(valuation, meta, "sector"), currency: allocation(valuation, meta, "currency"), country: allocation(valuation, meta, "country") },
    concentration: concentration(valuation),
    issues: [...txIssues, ...pos.issues, ...valuation.issues, ...series.issues].filter((x, i, a) => a.findIndex((y) => y.message === x.message) === i),
    dataErrors,
    baseCurrency,
    benchmark,
  };
}
