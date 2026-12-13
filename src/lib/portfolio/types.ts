/**
 * Portfolio analytics — shared types.
 *
 * Conventions (apply to every module under src/lib/portfolio):
 * - Dates are ISO calendar dates "YYYY-MM-DD" (no time zone; the exchange's local trading date).
 * - Rates/returns are decimals (0.05 = 5 %).
 * - Missing data is never replaced by 0: a value that cannot be computed is `null` and comes with a
 *   human-readable `reason` (French, shown in the UI).
 * - Every result carries `basedOn`: what it was computed from (sources, dates, observation counts).
 */

export type ISODate = string;

export type TransactionType = "buy" | "sell" | "dividend" | "split" | "deposit" | "withdrawal" | "fee";

/**
 * A ledger entry entered by the user.
 *
 * Field semantics by type:
 * - buy / sell   : `quantity` shares at `price` (instrument currency), `fees` charged on top (buy) or deducted (sell).
 * - dividend     : gross cash = quantity × price (e.g. shares held × dividend per share); net = gross − fees
 *                  (use `fees` for withholding tax). Does not change quantity or average cost.
 * - split        : `quantity` = split ratio = new shares per old share (2 for a 2-for-1, 0.1 for a 1-for-10
 *                  reverse split). `price` and `fees` are ignored. Cost basis is unchanged.
 * - deposit / withdrawal : external cash flow of quantity × price − fees in `currency`
 *                  (enter quantity = amount, price = 1). `ticker` is ignored (may be "").
 * - fee          : account-level cost equal to `fees` (quantity/price ignored).
 */
export interface Transaction {
  id: string;
  ticker: string;
  type: TransactionType;
  date: ISODate;
  quantity: number;
  price: number;
  currency: string;
  fees: number;
}

export type IssueSeverity = "info" | "warning" | "error";

export interface Issue {
  severity: IssueSeverity;
  code: string;
  message: string;
  /** Transaction id, ticker or date concerned, when applicable. */
  ref?: string;
}

/** Holding of one instrument, built from transactions only (no market data). */
export interface Position {
  ticker: string;
  /** Currency of the transactions (instrument/trading currency). */
  currency: string;
  /** Shares held after all transactions on/before asOf, split-adjusted. */
  quantity: number;
  /** Weighted-average cost per share, buy fees included, in `currency`. null when quantity is 0. */
  averageCost: number | null;
  /** quantity × averageCost (0 when the position is closed). */
  costBasis: number;
  /** Σ over sells of (net proceeds − averageCost × quantity sold), in `currency`. */
  realizedPnl: number;
  /** Net dividends received (gross − withholding/fees), in `currency`. */
  dividends: number;
  /** Fees paid on buys and sells of this instrument (already embedded in cost / proceeds). */
  feesPaid: number;
  /** Date of the first transaction recorded for this ticker. */
  firstTradeDate: ISODate;
  lastTransactionDate: ISODate;
  /** Ids of the transactions that produced this position, in processing order. */
  transactionIds: string[];
  issues: Issue[];
}

export interface CashBalance {
  currency: string;
  /** Running balance from all cash-affecting transactions (may be negative when deposits are not recorded). */
  amount: number;
}

export interface PositionsResult {
  asOf: ISODate;
  positions: Position[];
  /** Positions with quantity > 0 only. */
  openPositions: Position[];
  cash: CashBalance[];
  issues: Issue[];
  basedOn: {
    transactionsUsed: number;
    transactionsIgnored: number;
    method: string;
  };
}

/* ------------------------------------------------------------------ market data */

export type PriceFlag =
  /** close ≤ 0 or not finite: kept for transparency, never used for valuation. */
  | "non_positive"
  /** More than N business days since the previous point (suspicious gap in the history). */
  | "gap_before"
  /** |daily move| above threshold with no split event on that date. */
  | "large_move"
  /** Several provider rows for the same date; the last one was kept. */
  | "duplicate_date"
  /** Point belongs to a session still open at retrieval time: not a closing price. */
  | "intraday";

export interface PricePoint {
  date: ISODate;
  /**
   * Closing price in `PriceSeries.currency`. If `PriceSeries.adjusted` is true the close is already
   * adjusted for SPLITS that happened after `date` (Yahoo convention), never for dividends.
   */
  close: number;
  /** Close adjusted for splits AND dividends (total-return proxy), or null if the provider gives none. */
  adjClose: number | null;
  flags?: PriceFlag[];
}

export interface SplitEvent {
  /** Ex-date: first session trading on the new basis. */
  date: ISODate;
  numerator: number;
  denominator: number;
  /** numerator / denominator = new shares per old share. */
  ratio: number;
}

export interface DividendEvent {
  /** Ex-date. */
  date: ISODate;
  /** Cash per share in the series currency. */
  amount: number;
}

export interface PriceSeries {
  symbol: string;
  /** Currency of the closes as quoted (may be a minor unit such as "GBp"). */
  currency: string;
  /** Sorted ascending by date, unique dates. */
  points: PricePoint[];
  source: string;
  url?: string;
  /** ISO timestamp of retrieval. */
  retrievedAt: string;
  /** true when `close` is split-adjusted retroactively (see PricePoint.close). */
  adjusted: boolean;
  events: { splits: SplitEvent[]; dividends: DividendEvent[] };
  quality?: { issues: Issue[]; droppedRows: number };
}

/** rate = units of `quote` for 1 unit of `base` (e.g. base EUR, quote USD, rate 1.08). */
export interface FxPoint {
  date: ISODate;
  rate: number;
}

export interface FxSeries {
  base: string;
  quote: string;
  points: FxPoint[];
  source: string;
  retrievedAt?: string;
}

/** Annualized risk-free rate series (decimal, e.g. €STR 0.039), used for Sharpe only. */
export interface RiskFreeSeries {
  name: string;
  source: string;
  points: { date: ISODate; annualRate: number }[];
}

/* ------------------------------------------------------------------ valuation */

export interface PriceUsed {
  date: ISODate;
  /** Close as stored in the series. */
  rawClose: number;
  /** Product of split ratios undone because the series is split-adjusted retroactively (1 if none). */
  splitFactor: number;
  /** Price per share actually used, in `currency` (major unit). */
  price: number;
  /** Currency of `price` after minor-unit normalisation (GBp → GBP). */
  currency: string;
  source: string;
  /** Business days between price date and asOf (0 = same day). */
  ageBusinessDays: number;
  stale: boolean;
}

export interface FxUsed {
  from: string;
  to: string;
  /** Multiply an amount in `from` by `rate` to get `to`. */
  rate: number;
  /** null for identity (same currency). */
  date: ISODate | null;
  source: string | null;
  inverted: boolean;
  /** Pivot currency when the rate is a cross (from→via→to), else null. */
  via: string | null;
  ageBusinessDays: number;
  stale: boolean;
}

export interface ValuedLine {
  kind: "position" | "cash";
  ticker: string;
  quantity: number;
  /** Value in base currency, or null if a price or FX rate is unavailable. */
  value: number | null;
  reason: string | null;
  /** value / total valued, null when value is null (excluded from weights). */
  weight: number | null;
  price: PriceUsed | null;
  fx: FxUsed | null;
  /** Currency of exposure (price currency after normalisation, or cash currency). */
  currency: string;
  position?: Position;
}

export interface Valuation {
  asOf: ISODate;
  baseCurrency: string;
  lines: ValuedLine[];
  /** Σ of valued lines only. Never includes an estimate for unvalued lines. */
  totalValued: number;
  coverage: {
    /** valued lines / lines (1 when there are no lines). */
    ratio: number;
    valued: number;
    total: number;
    missing: { ticker: string; reason: string }[];
  };
  issues: Issue[];
  basedOn: { maxStaleBusinessDays: number; priceSources: string[]; fxSources: string[] };
}

/* ------------------------------------------------------------------ series & metrics */

export interface SeriesPoint {
  date: ISODate;
  value: number;
}

export interface AlignedPoint {
  date: ISODate;
  value: number | null;
  /** Date of the observation actually used (forward-filled from), null if none. */
  sourceDate: ISODate | null;
  ageBusinessDays: number | null;
  /** true when value comes from an earlier date (forward-filled within the limit). */
  stale: boolean;
}

export interface PortfolioValuePoint {
  date: ISODate;
  /** Total value in base currency, null when any held line could not be valued that day. */
  value: number | null;
  /** External flow in base currency attributed to this date (+ = money in), null if not convertible. */
  inflow: number | null;
  outflow: number | null;
  coverage: number;
  reason: string | null;
}

export interface PortfolioValueSeries {
  baseCurrency: string;
  flowMode: FlowMode;
  points: PortfolioValuePoint[];
  issues: Issue[];
  basedOn: { start: ISODate; end: ISODate; calendar: string; maxStaleBusinessDays: number; flowConvention: string };
}

/**
 * - "securities-only": the portfolio is the set of securities; buys (+fees) are inflows, sells (net) and
 *   dividends (net) are outflows, account fees are inflows that buy nothing. Use when cash is not tracked.
 * - "cash-account": the portfolio is securities + cash balances; only deposits/withdrawals are external flows.
 */
export type FlowMode = "securities-only" | "cash-account";

export interface Metric<T = number> {
  value: T | null;
  reason: string | null;
  basedOn: Record<string, unknown>;
}

export interface DrawdownResult {
  value: number | null;
  reason: string | null;
  peakDate: ISODate | null;
  troughDate: ISODate | null;
  /** First date the previous peak is regained, null if not recovered. */
  recoveryDate: ISODate | null;
  basedOn: { observations: number; start: ISODate | null; end: ISODate | null };
}

export interface CashFlow {
  date: ISODate;
  /** Investor perspective: contribution < 0, withdrawal / terminal value > 0. */
  amount: number;
}

export interface XirrResult {
  rate: number | null;
  reason: string | null;
  method: "newton" | "bisection" | null;
  iterations: number;
  basedOn: { flows: number; first: ISODate | null; last: ISODate | null; dayCount: "Actual/365" };
}

export interface InstrumentMetadata {
  sector?: string | null;
  country?: string | null;
  region?: string | null;
  name?: string | null;
}

export type AllocationDimension = "sector" | "country" | "region" | "currency";

export interface AllocationBucket {
  key: string;
  value: number;
  weight: number;
  tickers: string[];
}

export interface AllocationResult {
  dimension: AllocationDimension;
  buckets: AllocationBucket[];
  totalValued: number;
  coverage: Valuation["coverage"];
  basedOn: { asOf: ISODate; baseCurrency: string; metadataProvidedFor: number; unknownBucket: string };
}

export interface ConcentrationResult {
  /** Σ wᵢ² over valued lines, in [0, 1]. null if nothing valued. */
  hhi: number | null;
  /** HHI × 10 000 (antitrust scale). */
  hhiPoints: number | null;
  /** 1 / HHI. */
  effectiveNumber: number | null;
  /** Sum of the 5 largest weights. */
  top5Weight: number | null;
  top5: { ticker: string; weight: number }[];
  reason: string | null;
  coverage: Valuation["coverage"];
}
