/**
 * Portfolio analytics engine — pure functions, no I/O, deterministic.
 *
 * Formula choices (also summarised in the report / UI tooltips):
 * - Average cost: weighted-average cost ("PRU"), buy fees capitalised into cost; sell fees reduce proceeds.
 *   Realised P&L on a sale = (qty × price − fees) − averageCost × qty. Average cost is unchanged by sells.
 * - Splits: quantity × ratio, average cost ÷ ratio, cost basis unchanged.
 * - Same-day transactions are processed in input order (stable sort by date).
 * - Valuation uses the last valid close on/before asOf, at most N business days old (default 5), and the
 *   last FX rate on/before asOf under the same limit. Split-adjusted closes are un-adjusted with the series'
 *   split events so that they match the actual quantities held. No interpolation, no estimates.
 * - TWR: daily chain-linking r_t = (V_t + Out_t) / (V_{t−1} + In_t) − 1, i.e. external inflows are assumed
 *   at the start of the day and outflows at the end of the day. TWR = Π(1 + r_t) − 1.
 * - MWR: XIRR, Actual/365, Newton–Raphson then bisection fallback; null when no root is found.
 * - Volatility: sample standard deviation (n − 1) of daily LOG returns × √252 by default (option: simple).
 *   Beta / correlation / tracking error / Sharpe use SIMPLE returns computed between consecutive common dates.
 * - Max drawdown: min over t of V_t / max_{s≤t} V_s − 1 on a level series (use a wealth index for portfolios
 *   with flows).
 * - Concentration: HHI = Σ wᵢ² on valued positions (cash excluded by default), top-5 weight.
 */
import {
  DEFAULT_MAX_STALE_BUSINESS_DAYS,
  addDays,
  alignCommon,
  alignForwardFill,
  businessDayRange,
  businessDaysBetween,
  daysBetween,
  isISODate,
  lastIndexOnOrBefore,
} from "./calendar";
import type {
  AllocationDimension,
  AllocationResult,
  CashBalance,
  CashFlow,
  ConcentrationResult,
  DrawdownResult,
  FlowMode,
  FxSeries,
  FxUsed,
  ISODate,
  InstrumentMetadata,
  Issue,
  Metric,
  PortfolioValuePoint,
  PortfolioValueSeries,
  Position,
  PositionsResult,
  PriceSeries,
  PriceUsed,
  RiskFreeSeries,
  SeriesPoint,
  Transaction,
  ValuedLine,
  Valuation,
  XirrResult,
} from "./types";

export * from "./calendar";

export const UNKNOWN_BUCKET = "Non renseigné";
export const CASH_BUCKET = "Liquidités";
export const TRADING_DAYS_PER_YEAR = 252;
const EPS = 1e-9;

/* ================================================================== transactions → positions */

const NEEDS_TICKER = new Set(["buy", "sell", "dividend", "split"]);

/** Validates transactions; invalid ones are returned as issues and must be ignored by callers. */
export function validateTransactions(transactions: readonly Transaction[]): { valid: Transaction[]; issues: Issue[] } {
  const valid: Transaction[] = [];
  const issues: Issue[] = [];
  const seen = new Set<string>();
  for (const t of transactions) {
    const bad = (msg: string) => issues.push({ severity: "error", code: "invalid_transaction", message: `Transaction ignorée : ${msg}`, ref: t.id });
    if (seen.has(t.id)) {
      bad(`identifiant en double (${t.id})`);
      continue;
    }
    seen.add(t.id);
    if (!isISODate(t.date)) bad(`date invalide (${t.date})`);
    else if (!t.currency || typeof t.currency !== "string") bad("devise manquante");
    else if (NEEDS_TICKER.has(t.type) && !t.ticker) bad("ticker manquant");
    else if (![t.quantity, t.price, t.fees].every((x) => typeof x === "number" && Number.isFinite(x))) bad("valeur numérique invalide");
    else if (t.fees < 0) bad("frais négatifs");
    else if (t.price < 0) bad("prix négatif");
    else if ((t.type === "buy" || t.type === "sell" || t.type === "split") && !(t.quantity > 0)) bad("quantité (ou ratio) doit être > 0");
    else if ((t.type === "deposit" || t.type === "withdrawal" || t.type === "dividend") && t.quantity * t.price < 0) bad("montant négatif");
    else valid.push(t);
  }
  return { valid, issues };
}

function sortStable(tx: readonly Transaction[]): Transaction[] {
  return tx.map((t, i) => [t, i] as const).sort((a, b) => (a[0].date < b[0].date ? -1 : a[0].date > b[0].date ? 1 : a[1] - b[1])).map((x) => x[0]);
}

/** Cash effect of a (valid) transaction, in its currency. */
export function cashEffect(t: Transaction): number {
  const gross = t.quantity * t.price;
  switch (t.type) {
    case "buy":
      return -(gross + t.fees);
    case "sell":
    case "dividend":
    case "deposit":
      return gross - t.fees;
    case "withdrawal":
      return -(gross + t.fees);
    case "fee":
      return -t.fees;
    case "split":
      return 0;
  }
}

/**
 * Builds positions from all transactions dated on/before `asOf` (weighted-average cost method).
 * A sell larger than the quantity held, or a transaction in a different currency than the position,
 * is rejected (issue of severity "error") rather than silently adjusted.
 */
export function buildPositions(transactions: readonly Transaction[], asOf: ISODate): PositionsResult {
  if (!isISODate(asOf)) throw new Error(`asOf invalide : ${asOf}`);
  const { valid, issues } = validateTransactions(transactions);
  const used = sortStable(valid.filter((t) => t.date <= asOf));
  const book = new Map<string, Position>();
  const cash = new Map<string, number>();
  let ignored = transactions.length - valid.length;
  let usedCount = 0;

  const get = (t: Transaction): Position => {
    let p = book.get(t.ticker);
    if (!p) {
      p = {
        ticker: t.ticker,
        currency: t.currency,
        quantity: 0,
        averageCost: null,
        costBasis: 0,
        realizedPnl: 0,
        dividends: 0,
        feesPaid: 0,
        firstTradeDate: t.date,
        lastTransactionDate: t.date,
        transactionIds: [],
        issues: [],
      };
      book.set(t.ticker, p);
    }
    return p;
  };
  const reject = (t: Transaction, code: string, message: string, p?: Position) => {
    const issue: Issue = { severity: "error", code, message: `Transaction ignorée : ${message}`, ref: t.id };
    issues.push(issue);
    p?.issues.push(issue);
    ignored++;
  };

  for (const t of used) {
    if (t.type === "deposit" || t.type === "withdrawal" || t.type === "fee") {
      cash.set(t.currency, (cash.get(t.currency) ?? 0) + cashEffect(t));
      usedCount++;
      continue;
    }
    const existing = book.get(t.ticker);
    if (existing && existing.currency !== t.currency) {
      reject(t, "currency_mismatch", `devise ${t.currency} différente de celle de la position ${t.ticker} (${existing.currency})`, existing);
      continue;
    }
    if (t.type === "sell" && (!existing || existing.quantity + EPS < t.quantity)) {
      reject(t, "oversell", `vente de ${t.quantity} ${t.ticker} supérieure à la quantité détenue (${existing?.quantity ?? 0})`, existing);
      continue;
    }
    if (t.type === "split" && (!existing || existing.quantity <= EPS)) {
      const issue: Issue = { severity: "info", code: "split_without_position", message: `Division d'action ${t.ticker} sans position détenue : sans effet`, ref: t.id };
      issues.push(issue);
      existing?.issues.push(issue);
      usedCount++;
      continue;
    }
    const p = get(t);
    switch (t.type) {
      case "buy": {
        p.costBasis += t.quantity * t.price + t.fees;
        p.quantity += t.quantity;
        p.averageCost = p.costBasis / p.quantity;
        p.feesPaid += t.fees;
        break;
      }
      case "sell": {
        const avg = p.averageCost ?? 0; // quantity > 0 guaranteed above, so averageCost is set
        p.realizedPnl += t.quantity * t.price - t.fees - avg * t.quantity;
        p.feesPaid += t.fees;
        p.quantity -= t.quantity;
        if (p.quantity <= EPS) {
          p.quantity = 0;
          p.costBasis = 0;
          p.averageCost = null;
        } else p.costBasis = avg * p.quantity;
        break;
      }
      case "dividend":
        p.dividends += t.quantity * t.price - t.fees;
        break;
      case "split":
        p.quantity *= t.quantity;
        p.averageCost = p.averageCost === null ? null : p.averageCost / t.quantity;
        break;
    }
    p.lastTransactionDate = t.date;
    p.transactionIds.push(t.id);
    cash.set(t.currency, (cash.get(t.currency) ?? 0) + cashEffect(t));
    usedCount++;
  }

  const positions = [...book.values()].sort((a, b) => a.ticker.localeCompare(b.ticker));
  return {
    asOf,
    positions,
    openPositions: positions.filter((p) => p.quantity > 0),
    cash: [...cash.entries()].map(([currency, amount]) => ({ currency, amount })).sort((a, b) => a.currency.localeCompare(b.currency)),
    issues,
    basedOn: {
      transactionsUsed: usedCount,
      transactionsIgnored: ignored,
      method: "Coût moyen pondéré (frais d'achat inclus), traitement chronologique, ordre de saisie pour un même jour",
    },
  };
}

/* ================================================================== prices & FX lookups */

/** Minor currency units quoted by some exchanges (e.g. LSE in pence). */
const MINOR_UNITS: Record<string, [string, number]> = {
  GBp: ["GBP", 100],
  GBX: ["GBP", 100],
  ZAc: ["ZAR", 100],
  ZAC: ["ZAR", 100],
  ILA: ["ILS", 100],
};

/** Returns the major currency and the divisor to apply to a quoted amount. */
export function normalizeCurrency(ccy: string): { currency: string; divisor: number } {
  const m = MINOR_UNITS[ccy];
  return m ? { currency: m[0], divisor: m[1] } : { currency: ccy.toUpperCase(), divisor: 1 };
}

export type Lookup<T> = { ok: true; value: T } | { ok: false; reason: string };

/**
 * Price per share on/before `asOf` in the series' major currency. Points flagged non_positive or intraday
 * are skipped (never used). If the series is split-adjusted, the close is multiplied by the ratios of the
 * splits dated after the price date, to match the actual number of shares held on that date.
 */
export function priceOn(series: PriceSeries | undefined, asOf: ISODate, maxStale = DEFAULT_MAX_STALE_BUSINESS_DAYS): Lookup<PriceUsed> {
  if (!series) return { ok: false, reason: "cours indisponible (aucune série de cours)" };
  let i = lastIndexOnOrBefore(series.points, asOf);
  while (i >= 0) {
    const p = series.points[i];
    const unusable = !(p.close > 0) || !Number.isFinite(p.close) || p.flags?.includes("non_positive") || p.flags?.includes("intraday");
    if (!unusable) break;
    i--;
  }
  if (i < 0) return { ok: false, reason: `cours indisponible (aucun cours valide au plus tard le ${asOf})` };
  const p = series.points[i];
  const age = businessDaysBetween(p.date, asOf);
  if (age > maxStale) return { ok: false, reason: `cours indisponible (dernier cours le ${p.date}, plus de ${maxStale} jours ouvrés avant le ${asOf})` };
  let splitFactor = 1;
  if (series.adjusted) for (const s of series.events.splits) if (s.date > p.date && s.ratio > 0) splitFactor *= s.ratio;
  const { currency, divisor } = normalizeCurrency(series.currency);
  return {
    ok: true,
    value: {
      date: p.date,
      rawClose: p.close,
      splitFactor,
      price: (p.close * splitFactor) / divisor,
      currency,
      source: series.source,
      ageBusinessDays: age,
      stale: p.date !== asOf,
    },
  };
}

function fxPointOn(s: FxSeries, asOf: ISODate, maxStale: number): Lookup<{ rate: number; date: ISODate; age: number }> {
  let i = lastIndexOnOrBefore(s.points, asOf);
  while (i >= 0 && !(s.points[i].rate > 0 && Number.isFinite(s.points[i].rate))) i--;
  if (i < 0) return { ok: false, reason: `aucun taux ${s.base}/${s.quote} au plus tard le ${asOf}` };
  const p = s.points[i];
  const age = businessDaysBetween(p.date, asOf);
  if (age > maxStale) return { ok: false, reason: `dernier taux ${s.base}/${s.quote} le ${p.date}, plus de ${maxStale} jours ouvrés avant le ${asOf}` };
  return { ok: true, value: { rate: p.rate, date: p.date, age } };
}

/** Direct (or inverted) rate from → to. */
function directFx(from: string, to: string, fx: readonly FxSeries[], asOf: ISODate, maxStale: number): Lookup<FxUsed> {
  const candidates: { s: FxSeries; inverted: boolean }[] = [];
  for (const s of fx) {
    const b = normalizeCurrency(s.base).currency;
    const q = normalizeCurrency(s.quote).currency;
    if (b === from && q === to) candidates.unshift({ s, inverted: false });
    else if (b === to && q === from) candidates.push({ s, inverted: true });
  }
  let reason = `aucune série ${from}/${to}`;
  for (const { s, inverted } of candidates) {
    const r = fxPointOn(s, asOf, maxStale);
    if (!r.ok) {
      reason = r.reason;
      continue;
    }
    return {
      ok: true,
      value: {
        from,
        to,
        rate: inverted ? 1 / r.value.rate : r.value.rate,
        date: r.value.date,
        source: s.source,
        inverted,
        via: null,
        ageBusinessDays: r.value.age,
        stale: r.value.date !== asOf,
      },
    };
  }
  return { ok: false, reason };
}

/**
 * Conversion rate from → to on/before asOf. Tries a direct or inverted series, then a cross through one
 * pivot currency (e.g. GBP→EUR→USD with ECB-style EUR-based series). The reported date is the older of the two legs.
 */
export function fxRateOn(from: string, to: string, fx: readonly FxSeries[], asOf: ISODate, maxStale = DEFAULT_MAX_STALE_BUSINESS_DAYS): Lookup<FxUsed> {
  const f = normalizeCurrency(from).currency;
  const t = normalizeCurrency(to).currency;
  if (f === t) return { ok: true, value: { from: f, to: t, rate: 1, date: null, source: null, inverted: false, via: null, ageBusinessDays: 0, stale: false } };
  const d = directFx(f, t, fx, asOf, maxStale);
  if (d.ok) return d;
  const pivots = new Set<string>();
  for (const s of fx) for (const c of [s.base, s.quote]) pivots.add(normalizeCurrency(c).currency);
  pivots.delete(f);
  pivots.delete(t);
  for (const p of [...pivots].sort()) {
    const a = directFx(f, p, fx, asOf, maxStale);
    if (!a.ok) continue;
    const b = directFx(p, t, fx, asOf, maxStale);
    if (!b.ok) continue;
    const older = (a.value.date ?? "") < (b.value.date ?? "") ? a.value : b.value;
    return {
      ok: true,
      value: {
        from: f,
        to: t,
        rate: a.value.rate * b.value.rate,
        date: older.date,
        source: [a.value.source, b.value.source].filter((x, i, arr) => x && arr.indexOf(x) === i).join(" + "),
        inverted: a.value.inverted || b.value.inverted,
        via: p,
        ageBusinessDays: Math.max(a.value.ageBusinessDays, b.value.ageBusinessDays),
        stale: a.value.stale || b.value.stale,
      },
    };
  }
  return { ok: false, reason: `taux de change indisponible (${f}→${t} : ${d.reason})` };
}

function toPriceMap(prices: Record<string, PriceSeries> | readonly PriceSeries[]): Record<string, PriceSeries> {
  if (!Array.isArray(prices)) return prices as Record<string, PriceSeries>;
  const m: Record<string, PriceSeries> = {};
  for (const s of prices as readonly PriceSeries[]) m[s.symbol] = s;
  return m;
}

/* ================================================================== valuation */

export interface ValuationOptions {
  maxStaleBusinessDays?: number;
  /** Cash balances to include as lines (cash-account mode). */
  cash?: readonly CashBalance[];
}

/**
 * Values open positions (quantity > 0) in `baseCurrency` as of `asOf`. A line whose price or FX rate is
 * unavailable gets value null with a reason, is excluded from weights and lowers `coverage.ratio`.
 * `prices` is keyed by position ticker (or an array of series matched on `symbol`).
 */
export function valuePortfolio(
  positions: readonly Position[],
  prices: Record<string, PriceSeries> | readonly PriceSeries[],
  fx: readonly FxSeries[],
  baseCurrency: string,
  asOf: ISODate,
  opts: ValuationOptions = {},
): Valuation {
  const maxStale = opts.maxStaleBusinessDays ?? DEFAULT_MAX_STALE_BUSINESS_DAYS;
  const priceMap = toPriceMap(prices);
  const base = normalizeCurrency(baseCurrency).currency;
  const lines: ValuedLine[] = [];
  const issues: Issue[] = [];

  for (const pos of positions) {
    if (!(pos.quantity > 0)) continue;
    const series = priceMap[pos.ticker];
    const pr = priceOn(series, asOf, maxStale);
    const line: ValuedLine = { kind: "position", ticker: pos.ticker, quantity: pos.quantity, value: null, reason: null, weight: null, price: null, fx: null, currency: series ? normalizeCurrency(series.currency).currency : normalizeCurrency(pos.currency).currency, position: pos };
    if (!pr.ok) {
      line.reason = pr.reason;
    } else {
      line.price = pr.value;
      if (normalizeCurrency(pos.currency).currency !== pr.value.currency)
        issues.push({ severity: "info", code: "currency_differs", message: `${pos.ticker} : devise des transactions (${pos.currency}) ≠ devise de cotation (${pr.value.currency}) ; valorisation dans la devise de cotation`, ref: pos.ticker });
      const r = fxRateOn(pr.value.currency, base, fx, asOf, maxStale);
      if (!r.ok) line.reason = r.reason;
      else {
        line.fx = r.value;
        line.value = pos.quantity * pr.value.price * r.value.rate;
      }
    }
    lines.push(line);
  }

  for (const c of opts.cash ?? []) {
    if (Math.abs(c.amount) < EPS) continue;
    const { currency, divisor } = normalizeCurrency(c.currency);
    const line: ValuedLine = { kind: "cash", ticker: `CASH:${currency}`, quantity: c.amount / divisor, value: null, reason: null, weight: null, price: null, fx: null, currency };
    const r = fxRateOn(currency, base, fx, asOf, maxStale);
    if (!r.ok) line.reason = r.reason;
    else {
      line.fx = r.value;
      line.value = line.quantity * r.value.rate;
      if (c.amount < 0) issues.push({ severity: "warning", code: "negative_cash", message: `Solde de liquidités ${currency} négatif (${c.amount}) : dépôts probablement non saisis`, ref: line.ticker });
    }
    lines.push(line);
  }

  const valued = lines.filter((l) => l.value !== null);
  const totalValued = valued.reduce((s, l) => s + (l.value as number), 0);
  if (totalValued > 0) for (const l of valued) l.weight = (l.value as number) / totalValued;
  const missing = lines.filter((l) => l.value === null).map((l) => ({ ticker: l.ticker, reason: l.reason as string }));
  for (const m of missing) issues.push({ severity: "warning", code: "unvalued_line", message: `${m.ticker} : ${m.reason}`, ref: m.ticker });

  return {
    asOf,
    baseCurrency: base,
    lines,
    totalValued,
    coverage: { ratio: lines.length ? valued.length / lines.length : 1, valued: valued.length, total: lines.length, missing },
    issues,
    basedOn: {
      maxStaleBusinessDays: maxStale,
      priceSources: uniq(valued.map((l) => l.price?.source).filter((x): x is string => !!x)),
      fxSources: uniq(valued.map((l) => l.fx?.source).filter((x): x is string => !!x)),
    },
  };
}

/* ================================================================== portfolio value series & flows */

/** External flow of a transaction for the given flow mode, in its currency (+ = into the portfolio). */
export function externalFlow(t: Transaction, mode: FlowMode): { inflow: number; outflow: number } {
  const gross = t.quantity * t.price;
  if (mode === "securities-only") {
    switch (t.type) {
      case "buy":
        return { inflow: gross + t.fees, outflow: 0 };
      case "sell":
      case "dividend":
        return { inflow: 0, outflow: gross - t.fees };
      case "fee":
        return { inflow: t.fees, outflow: 0 };
      default:
        return { inflow: 0, outflow: 0 };
    }
  }
  if (t.type === "deposit") return { inflow: gross, outflow: 0 };
  if (t.type === "withdrawal") return { inflow: 0, outflow: gross };
  return { inflow: 0, outflow: 0 };
}

export interface ValueSeriesOptions {
  start: ISODate;
  end: ISODate;
  flowMode?: FlowMode;
  maxStaleBusinessDays?: number;
}

/**
 * Daily (Mon–Fri) portfolio value in base currency with the external flows attributed to each date.
 * Flows dated on a non-business day are attributed to the next business day in the range.
 * A day's value is null (with reason) unless every held line could be valued: partial totals would
 * distort returns.
 */
export function portfolioValueSeries(
  transactions: readonly Transaction[],
  prices: Record<string, PriceSeries> | readonly PriceSeries[],
  fx: readonly FxSeries[],
  baseCurrency: string,
  opts: ValueSeriesOptions,
): PortfolioValueSeries {
  const mode = opts.flowMode ?? "securities-only";
  const maxStale = opts.maxStaleBusinessDays ?? DEFAULT_MAX_STALE_BUSINESS_DAYS;
  const dates = businessDayRange(opts.start, opts.end);
  const final = buildPositions(transactions, opts.end);
  const rejected = new Set(final.issues.filter((i) => i.severity === "error" && i.ref).map((i) => i.ref as string));
  const { valid } = validateTransactions(transactions);
  const flowTx = sortStable(valid.filter((t) => !rejected.has(t.id) && t.date <= opts.end));
  const issues: Issue[] = [...final.issues];
  const points: PortfolioValuePoint[] = [];
  let prev = addDays(opts.start, -1);
  let k = 0;
  while (k < flowTx.length && flowTx[k].date <= prev) k++;

  for (const date of dates) {
    const book = buildPositions(transactions, date);
    const val = valuePortfolio(book.positions, prices, fx, baseCurrency, date, { maxStaleBusinessDays: maxStale, cash: mode === "cash-account" ? book.cash : undefined });
    let inflow: number | null = 0;
    let outflow: number | null = 0;
    const reasons: string[] = [];
    for (; k < flowTx.length && flowTx[k].date <= date; k++) {
      const t = flowTx[k];
      const f = externalFlow(t, mode);
      if (!f.inflow && !f.outflow) continue;
      const r = fxRateOn(t.currency, baseCurrency, fx, t.date, maxStale);
      if (!r.ok) {
        reasons.push(`flux ${t.id} : ${r.reason}`);
        inflow = outflow = null;
        continue;
      }
      if (inflow !== null && outflow !== null) {
        const { divisor } = normalizeCurrency(t.currency);
        inflow += (f.inflow / divisor) * r.value.rate;
        outflow += (f.outflow / divisor) * r.value.rate;
      }
    }
    const complete = val.coverage.ratio === 1;
    if (!complete) reasons.push(...val.coverage.missing.map((m) => `${m.ticker} : ${m.reason}`));
    points.push({ date, value: complete ? val.totalValued : null, inflow, outflow, coverage: val.coverage.ratio, reason: reasons.length ? reasons.join(" ; ") : null });
    prev = date;
  }
  return {
    baseCurrency: normalizeCurrency(baseCurrency).currency,
    flowMode: mode,
    points,
    issues,
    basedOn: {
      start: opts.start,
      end: opts.end,
      calendar: "Jours ouvrés lundi–vendredi (sans calendrier de jours fériés)",
      maxStaleBusinessDays: maxStale,
      flowConvention: "Entrées en début de journée, sorties en fin de journée",
    },
  };
}

/* ================================================================== returns */

export interface FlowPoint {
  date: ISODate;
  value: number | null;
  inflow?: number | null;
  outflow?: number | null;
}

export interface PeriodReturns {
  returns: SeriesPoint[];
  reason: string | null;
  skipped: ISODate[];
}

/**
 * Flow-neutral daily returns: r_t = (V_t + Out_t) / (V_{t−1} + In_t) − 1.
 * Days where the portfolio is empty before and after (denominator and numerator 0) are skipped.
 * Any null value / flow makes the whole result null (reason given) — no gap is bridged silently.
 */
export function flowAdjustedReturns(points: readonly FlowPoint[]): PeriodReturns {
  const returns: SeriesPoint[] = [];
  const skipped: ISODate[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.value === null) return { returns: [], skipped, reason: `valeur manquante le ${p.date}` };
    if (p.inflow === null || p.outflow === null) return { returns: [], skipped, reason: `flux non convertible le ${p.date}` };
    if (i === 0) continue;
    const prevV = points[i - 1].value as number;
    const den = prevV + (p.inflow ?? 0);
    const num = p.value + (p.outflow ?? 0);
    if (Math.abs(den) < EPS) {
      if (Math.abs(num) < EPS) {
        skipped.push(p.date);
        continue;
      }
      return { returns: [], skipped, reason: `rendement indéfini le ${p.date} (base nulle mais valeur ${num})` };
    }
    if (den < 0) return { returns: [], skipped, reason: `base négative le ${p.date}` };
    returns.push({ date: p.date, value: num / den - 1 });
  }
  return { returns, skipped, reason: null };
}

/** Time-weighted return over the whole series (chain-linked), annualised only if the span ≥ 365 days. */
export function timeWeightedReturn(points: readonly FlowPoint[]): Metric & { annualized: number | null; annualizedReason: string | null } {
  const start = points[0]?.date ?? null;
  const end = points.at(-1)?.date ?? null;
  const basedOn = { start, end, periods: 0, method: "Chaînage quotidien (V_t + sorties) / (V_{t−1} + entrées) − 1" };
  if (points.length < 2) return { value: null, reason: "au moins deux dates nécessaires", basedOn, annualized: null, annualizedReason: null };
  const pr = flowAdjustedReturns(points);
  if (pr.reason) return { value: null, reason: pr.reason, basedOn, annualized: null, annualizedReason: null };
  if (!pr.returns.length) return { value: null, reason: "aucune période avec capital investi", basedOn, annualized: null, annualizedReason: null };
  const growth = pr.returns.reduce((g, r) => g * (1 + r.value), 1);
  const value = growth - 1;
  basedOn.periods = pr.returns.length;
  const span = daysBetween(start as string, end as string);
  const annualized = span >= 365 ? Math.pow(growth, 365 / span) - 1 : null;
  return { value, reason: null, basedOn, annualized, annualizedReason: annualized === null ? "période inférieure à un an : non annualisé" : null };
}

/** Wealth index (starts at 1 on the first date) from flow-adjusted returns. */
export function wealthIndex(points: readonly FlowPoint[]): { points: SeriesPoint[]; reason: string | null } {
  if (!points.length) return { points: [], reason: "série vide" };
  const pr = flowAdjustedReturns(points);
  if (pr.reason) return { points: [], reason: pr.reason };
  const out: SeriesPoint[] = [{ date: points[0].date, value: 1 }];
  let w = 1;
  for (const r of pr.returns) {
    w *= 1 + r.value;
    out.push({ date: r.date, value: w });
  }
  return { points: out, reason: null };
}

/* ---------------------------------------------------------------- XIRR */

function yearFrac(d0: ISODate, d: ISODate) {
  return daysBetween(d0, d) / 365;
}

/**
 * Money-weighted return (XIRR, Actual/365): the rate r with Σ aᵢ / (1 + r)^tᵢ = 0.
 * Newton–Raphson from `guess`; if it diverges or leaves (−1, ∞), bisection on a bracketed root.
 * Returns null when flows lack both signs or no root is found. With several sign changes the equation
 * may have several roots; the one found is reported (limitation).
 */
export function xirr(flows: readonly CashFlow[], opts: { guess?: number; tolerance?: number; maxIterations?: number } = {}): XirrResult {
  const fl = [...flows].filter((f) => f.amount !== 0).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const basedOn = { flows: fl.length, first: fl[0]?.date ?? null, last: fl.at(-1)?.date ?? null, dayCount: "Actual/365" as const };
  const fail = (reason: string, iterations = 0): XirrResult => ({ rate: null, reason, method: null, iterations, basedOn });
  if (fl.some((f) => !isISODate(f.date) || !Number.isFinite(f.amount))) return fail("flux invalide");
  if (!fl.some((f) => f.amount > 0) || !fl.some((f) => f.amount < 0)) return fail("il faut au moins un flux positif et un flux négatif");
  if (basedOn.first === basedOn.last) return fail("tous les flux à la même date");
  const d0 = fl[0].date;
  const t = fl.map((f) => yearFrac(d0, f.date));
  const a = fl.map((f) => f.amount);
  const scale = a.reduce((s, x) => s + Math.abs(x), 0);
  const npv = (r: number) => a.reduce((s, x, i) => s + x / Math.pow(1 + r, t[i]), 0);
  const dnpv = (r: number) => a.reduce((s, x, i) => s - (t[i] * x) / Math.pow(1 + r, t[i] + 1), 0);
  const tol = opts.tolerance ?? 1e-10;
  const maxIt = opts.maxIterations ?? 100;

  let r = opts.guess ?? 0.1;
  for (let it = 1; it <= maxIt; it++) {
    const f = npv(r);
    const d = dnpv(r);
    if (!Number.isFinite(f) || !Number.isFinite(d) || d === 0) break;
    const next = r - f / d;
    if (!Number.isFinite(next) || next <= -1) break;
    if (Math.abs(next - r) < tol) {
      if (Math.abs(npv(next)) <= 1e-7 * scale) return { rate: next, reason: null, method: "newton", iterations: it, basedOn };
      break;
    }
    r = next;
  }

  // Bisection fallback: find a sign change on (−1, 1e6].
  let lo = -0.999999;
  let flo = npv(lo);
  let hi = NaN;
  for (const cand of [0, 0.1, 0.5, 1, 2, 5, 10, 100, 1000, 1e6]) {
    const fc = npv(cand);
    if (Number.isFinite(fc) && Number.isFinite(flo) && Math.sign(fc) !== Math.sign(flo)) {
      hi = cand;
      break;
    }
    if (Number.isFinite(fc)) {
      lo = cand;
      flo = fc;
    }
  }
  if (!Number.isFinite(hi)) return fail("non convergent : aucun changement de signe de la VAN trouvé", maxIt);
  let it = 0;
  for (; it < 300 && hi - lo > 1e-12; it++) {
    const mid = (lo + hi) / 2;
    const fm = npv(mid);
    if (fm === 0) {
      lo = hi = mid;
      break;
    }
    if (Math.sign(fm) === Math.sign(flo)) {
      lo = mid;
      flo = fm;
    } else hi = mid;
  }
  const root = (lo + hi) / 2;
  if (Math.abs(npv(root)) > 1e-6 * scale) return fail("non convergent", it);
  return { rate: root, reason: null, method: "bisection", iterations: it, basedOn };
}

/**
 * MWR of a value series: −V_0 at the first date, −inflow / +outflow on later dates, +V_end at the end.
 * Null when any value or flow is missing.
 */
export function moneyWeightedReturn(points: readonly FlowPoint[]): XirrResult {
  const empty: XirrResult = { rate: null, reason: null, method: null, iterations: 0, basedOn: { flows: 0, first: null, last: null, dayCount: "Actual/365" } };
  if (points.length < 2) return { ...empty, reason: "au moins deux dates nécessaires" };
  const flows: CashFlow[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.value === null) return { ...empty, reason: `valeur manquante le ${p.date}` };
    if (i === 0) {
      flows.push({ date: p.date, amount: -p.value });
      continue;
    }
    if (p.inflow === null || p.outflow === null) return { ...empty, reason: `flux non convertible le ${p.date}` };
    const net = (p.outflow ?? 0) - (p.inflow ?? 0);
    if (net) flows.push({ date: p.date, amount: net });
  }
  const last = points.at(-1)!;
  flows.push({ date: last.date, amount: last.value as number });
  const merged = new Map<string, number>();
  for (const f of flows) merged.set(f.date, (merged.get(f.date) ?? 0) + f.amount);
  return xirr([...merged.entries()].map(([date, amount]) => ({ date, amount })));
}

/* ================================================================== risk */

export type ReturnKind = "log" | "simple";

/** Returns between consecutive points. Null (with reason) if a level is ≤ 0 or not finite. */
export function returnsFromLevels(levels: readonly SeriesPoint[], kind: ReturnKind = "simple"): { returns: SeriesPoint[]; reason: string | null } {
  const out: SeriesPoint[] = [];
  for (let i = 0; i < levels.length; i++) {
    if (!(levels[i].value > 0) || !Number.isFinite(levels[i].value)) return { returns: [], reason: `niveau non positif le ${levels[i].date}` };
    if (i === 0) continue;
    const ratio = levels[i].value / levels[i - 1].value;
    out.push({ date: levels[i].date, value: kind === "log" ? Math.log(ratio) : ratio - 1 });
  }
  return { returns: out, reason: null };
}

function mean(x: readonly number[]) {
  return x.reduce((s, v) => s + v, 0) / x.length;
}

/** Sample standard deviation (n − 1). */
export function sampleStdev(x: readonly number[]): number | null {
  if (x.length < 2) return null;
  const m = mean(x);
  return Math.sqrt(x.reduce((s, v) => s + (v - m) ** 2, 0) / (x.length - 1));
}

function sampleCov(x: readonly number[], y: readonly number[]) {
  const mx = mean(x);
  const my = mean(y);
  let s = 0;
  for (let i = 0; i < x.length; i++) s += (x[i] - mx) * (y[i] - my);
  return s / (x.length - 1);
}

export interface RiskOptions {
  minObservations?: number;
  periodsPerYear?: number;
}

/**
 * Annualised volatility = sample stdev of daily returns × √periodsPerYear.
 * Default: LOG returns (time-additive, symmetric), 252 periods, at least 20 returns.
 * Returns are taken between consecutive points as given (a gap counts as one period).
 */
export function annualizedVolatility(levels: readonly SeriesPoint[], opts: RiskOptions & { kind?: ReturnKind } = {}): Metric {
  const kind = opts.kind ?? "log";
  const ppy = opts.periodsPerYear ?? TRADING_DAYS_PER_YEAR;
  const minObs = opts.minObservations ?? 20;
  const r = returnsFromLevels(levels, kind);
  const basedOn = { observations: r.returns.length, minObservations: minObs, returns: kind, periodsPerYear: ppy, estimator: "écart-type échantillon (n−1) × √périodes", start: levels[0]?.date ?? null, end: levels.at(-1)?.date ?? null };
  if (r.reason) return { value: null, reason: r.reason, basedOn };
  if (r.returns.length < Math.max(2, minObs)) return { value: null, reason: `observations insuffisantes (${r.returns.length} < ${Math.max(2, minObs)})`, basedOn };
  return { value: (sampleStdev(r.returns.map((x) => x.value)) as number) * Math.sqrt(ppy), reason: null, basedOn };
}

/** Maximum drawdown on a level series (prices or wealth index). Value ≤ 0 (e.g. −0.25 = −25 %). */
export function maxDrawdown(levels: readonly SeriesPoint[]): DrawdownResult {
  const basedOn = { observations: levels.length, start: levels[0]?.date ?? null, end: levels.at(-1)?.date ?? null };
  const res: DrawdownResult = { value: null, reason: null, peakDate: null, troughDate: null, recoveryDate: null, basedOn };
  if (levels.length < 2) return { ...res, reason: "au moins deux observations nécessaires" };
  if (levels.some((l) => !(l.value > 0))) return { ...res, reason: "niveau non positif dans la série" };
  let peakIdx = 0;
  let worst = 0;
  let wPeak = -1;
  let wTrough = -1;
  for (let i = 1; i < levels.length; i++) {
    if (levels[i].value > levels[peakIdx].value) peakIdx = i;
    const dd = levels[i].value / levels[peakIdx].value - 1;
    if (dd < worst) {
      worst = dd;
      wPeak = peakIdx;
      wTrough = i;
    }
  }
  if (wTrough < 0) return { ...res, value: 0 };
  let recovery: ISODate | null = null;
  for (let i = wTrough + 1; i < levels.length; i++)
    if (levels[i].value >= levels[wPeak].value) {
      recovery = levels[i].date;
      break;
    }
  return { ...res, value: worst, peakDate: levels[wPeak].date, troughDate: levels[wTrough].date, recoveryDate: recovery };
}

export interface BenchmarkStats {
  beta: Metric;
  correlation: Metric;
  trackingError: Metric;
  observations: number;
  basedOn: { commonDates: number; start: ISODate | null; end: ISODate | null; returns: "simple"; minObservations: number; periodsPerYear: number };
}

/**
 * Beta, correlation and annualised tracking error vs a benchmark. Both level series are aligned on their
 * COMMON dates only (no filling), then simple returns are computed between consecutive common dates.
 * beta = cov(a, b) / var(b); correlation = cov / (σa σb); TE = stdev(a − b) × √ppy. Null below minObservations.
 */
export function benchmarkStats(asset: readonly SeriesPoint[], benchmark: readonly SeriesPoint[], opts: RiskOptions = {}): BenchmarkStats {
  const minObs = opts.minObservations ?? 20;
  const ppy = opts.periodsPerYear ?? TRADING_DAYS_PER_YEAR;
  const common = alignCommon(asset, benchmark);
  const ra = returnsFromLevels(common.map((c) => ({ date: c.date, value: c.a })), "simple");
  const rb = returnsFromLevels(common.map((c) => ({ date: c.date, value: c.b })), "simple");
  const n = ra.returns.length;
  const basedOn = { commonDates: common.length, start: common[0]?.date ?? null, end: common.at(-1)?.date ?? null, returns: "simple" as const, minObservations: minObs, periodsPerYear: ppy };
  const mb = { observations: n, ...basedOn };
  const nul = (reason: string): Metric => ({ value: null, reason, basedOn: mb });
  const reason = ra.reason ?? rb.reason ?? (n < Math.max(2, minObs) ? `observations communes insuffisantes (${n} < ${Math.max(2, minObs)})` : null);
  if (reason) return { beta: nul(reason), correlation: nul(reason), trackingError: nul(reason), observations: n, basedOn };
  const x = ra.returns.map((r) => r.value);
  const y = rb.returns.map((r) => r.value);
  const cov = sampleCov(x, y);
  const sx = sampleStdev(x) as number;
  const sy = sampleStdev(y) as number;
  const te = (sampleStdev(x.map((v, i) => v - y[i])) as number) * Math.sqrt(ppy);
  return {
    beta: sy > 0 ? { value: cov / (sy * sy), reason: null, basedOn: mb } : nul("variance du benchmark nulle"),
    correlation: sx > 0 && sy > 0 ? { value: cov / (sx * sy), reason: null, basedOn: mb } : nul("variance nulle"),
    trackingError: { value: te, reason: null, basedOn: mb },
    observations: n,
    basedOn,
  };
}

/**
 * Sharpe ratio = mean(r_t − rf_t) / stdev(r_t − rf_t) × √ppy, simple daily returns.
 * rf_t = annual rate known on the previous date (forward-filled ≤ maxStale business days) / ppy.
 * Null when no risk-free series is supplied — the rate is never assumed.
 */
export function sharpeRatio(levels: readonly SeriesPoint[], riskFree: RiskFreeSeries | null | undefined, opts: RiskOptions & { maxStaleBusinessDays?: number } = {}): Metric {
  const ppy = opts.periodsPerYear ?? TRADING_DAYS_PER_YEAR;
  const minObs = opts.minObservations ?? 20;
  const maxStale = opts.maxStaleBusinessDays ?? DEFAULT_MAX_STALE_BUSINESS_DAYS;
  const basedOn: Record<string, unknown> = { riskFree: riskFree ? `${riskFree.name} (${riskFree.source})` : null, returns: "simple", periodsPerYear: ppy, minObservations: minObs };
  if (!riskFree) return { value: null, reason: "aucune série de taux sans risque fournie : ratio de Sharpe non calculé", basedOn };
  const r = returnsFromLevels(levels, "simple");
  if (r.reason) return { value: null, reason: r.reason, basedOn };
  const rfPts = [...riskFree.points].sort((a, b) => (a.date < b.date ? -1 : 1)).map((p) => ({ date: p.date, value: p.annualRate }));
  const prevDates = levels.slice(0, -1).map((l) => l.date);
  const rf = alignForwardFill(rfPts, prevDates, maxStale);
  const ex: number[] = [];
  for (let i = 0; i < r.returns.length; i++) {
    if (rf[i].value === null) return { value: null, reason: `taux sans risque indisponible le ${prevDates[i]}`, basedOn };
    ex.push(r.returns[i].value - (rf[i].value as number) / ppy);
  }
  basedOn.observations = ex.length;
  if (ex.length < Math.max(2, minObs)) return { value: null, reason: `observations insuffisantes (${ex.length} < ${Math.max(2, minObs)})`, basedOn };
  const sd = sampleStdev(ex) as number;
  if (!(sd > 0)) return { value: null, reason: "écart-type des rendements excédentaires nul", basedOn };
  return { value: (mean(ex) / sd) * Math.sqrt(ppy), reason: null, basedOn };
}

/* ================================================================== allocation & concentration */

function bucketOf(line: ValuedLine, dim: AllocationDimension, meta: Record<string, InstrumentMetadata>): string {
  if (dim === "currency") return line.currency || UNKNOWN_BUCKET;
  if (line.kind === "cash") return CASH_BUCKET;
  const v = meta[line.ticker]?.[dim];
  return typeof v === "string" && v.trim() ? v.trim() : UNKNOWN_BUCKET;
}

/**
 * Allocation of the valued lines by sector / country / region (from caller-provided metadata; missing →
 * "Non renseigné", never guessed) or by currency of exposure. Unvalued lines are excluded; see `coverage`.
 * Buckets are sorted by value descending, the "Non renseigné" bucket always last.
 */
export function allocation(valuation: Valuation, metadata: Record<string, InstrumentMetadata>, dimension: AllocationDimension): AllocationResult {
  const m = new Map<string, { value: number; tickers: string[] }>();
  for (const l of valuation.lines) {
    if (l.value === null) continue;
    const k = bucketOf(l, dimension, metadata);
    const b = m.get(k) ?? { value: 0, tickers: [] };
    b.value += l.value;
    b.tickers.push(l.ticker);
    m.set(k, b);
  }
  const total = valuation.totalValued;
  const buckets = [...m.entries()]
    .map(([key, b]) => ({ key, value: b.value, weight: total > 0 ? b.value / total : 0, tickers: b.tickers.sort() }))
    .sort((a, b) => Number(a.key === UNKNOWN_BUCKET) - Number(b.key === UNKNOWN_BUCKET) || b.value - a.value || a.key.localeCompare(b.key));
  return {
    dimension,
    buckets,
    totalValued: total,
    coverage: valuation.coverage,
    basedOn: { asOf: valuation.asOf, baseCurrency: valuation.baseCurrency, metadataProvidedFor: Object.keys(metadata).length, unknownBucket: UNKNOWN_BUCKET },
  };
}

/** Herfindahl–Hirschman index and top-5 weight over valued positions (weights renormalised). */
export function concentration(valuation: Valuation, opts: { includeCash?: boolean } = {}): ConcentrationResult {
  const lines = valuation.lines.filter((l) => l.value !== null && (opts.includeCash || l.kind === "position") && (l.value as number) > 0);
  const total = lines.reduce((s, l) => s + (l.value as number), 0);
  if (!lines.length || !(total > 0))
    return { hhi: null, hhiPoints: null, effectiveNumber: null, top5Weight: null, top5: [], reason: "aucune ligne valorisée", coverage: valuation.coverage };
  const w = lines.map((l) => ({ ticker: l.ticker, weight: (l.value as number) / total })).sort((a, b) => b.weight - a.weight || a.ticker.localeCompare(b.ticker));
  const hhi = w.reduce((s, x) => s + x.weight * x.weight, 0);
  const top5 = w.slice(0, 5);
  return { hhi, hhiPoints: hhi * 10_000, effectiveNumber: 1 / hhi, top5Weight: top5.reduce((s, x) => s + x.weight, 0), top5, reason: null, coverage: valuation.coverage };
}

function uniq<T>(x: T[]): T[] {
  return [...new Set(x)];
}
