import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  alignForwardFill,
  allocation,
  annualizedVolatility,
  benchmarkStats,
  buildPositions,
  businessDaysBetween,
  concentration,
  flowAdjustedReturns,
  fxRateOn,
  maxDrawdown,
  moneyWeightedReturn,
  portfolioValueSeries,
  priceOn,
  sharpeRatio,
  timeWeightedReturn,
  valuePortfolio,
  xirr,
  UNKNOWN_BUCKET,
} from "@/lib/portfolio/engine";
import type { FxSeries, PriceSeries, SeriesPoint, Transaction } from "@/lib/portfolio/types";
import { chartUrl, parseChart } from "@/lib/server/providers/history";

// All values below are hand-made test inputs (fictional tickers), not market data.
let n = 0;
const tx = (p: Partial<Transaction> & Pick<Transaction, "type" | "date">): Transaction => ({
  id: `t${++n}`,
  ticker: "AAA",
  quantity: 0,
  price: 0,
  currency: "EUR",
  fees: 0,
  ...p,
});
const series = (symbol: string, currency: string, pts: [string, number][], extra: Partial<PriceSeries> = {}): PriceSeries => ({
  symbol,
  currency,
  points: pts.map(([date, close]) => ({ date, close, adjClose: null })),
  source: "test",
  retrievedAt: "2024-12-31T00:00:00Z",
  adjusted: false,
  events: { splits: [], dividends: [] },
  ...extra,
});
const levels = (vals: number[], start = 1): SeriesPoint[] => vals.map((value, i) => ({ date: `2024-01-${String(start + i).padStart(2, "0")}`, value }));

describe("buildPositions", () => {
  it("weighted average cost with partial sell (fees in cost, realised P&L)", () => {
    const r = buildPositions(
      [
        tx({ type: "buy", date: "2024-01-02", quantity: 10, price: 100, fees: 10 }),
        tx({ type: "buy", date: "2024-02-01", quantity: 10, price: 120 }),
        tx({ type: "sell", date: "2024-03-01", quantity: 5, price: 130, fees: 5 }),
        tx({ type: "buy", date: "2025-01-01", quantity: 99, price: 1 }), // after asOf: ignored
      ],
      "2024-12-31",
    );
    const p = r.positions[0];
    expect(p.quantity).toBe(15);
    expect(p.averageCost).toBeCloseTo(110.5, 10); // (1010 + 1200) / 20
    expect(p.costBasis).toBeCloseTo(1657.5, 10);
    expect(p.realizedPnl).toBeCloseTo(92.5, 10); // 650 − 5 − 5 × 110.5
    expect(p.feesPaid).toBe(15);
    expect(r.cash).toEqual([{ currency: "EUR", amount: -1565 }]);
    expect(r.basedOn.transactionsUsed).toBe(3);
  });

  it("split adjusts quantity and average cost, not cost basis", () => {
    const r = buildPositions(
      [
        tx({ type: "buy", date: "2024-01-02", quantity: 10, price: 100 }),
        tx({ type: "split", date: "2024-06-10", quantity: 2 }),
        tx({ type: "sell", date: "2024-07-01", quantity: 5, price: 60 }),
      ],
      "2024-12-31",
    );
    const p = r.positions[0];
    expect(p.quantity).toBe(15);
    expect(p.averageCost).toBe(50);
    expect(p.costBasis).toBe(750);
    expect(p.realizedPnl).toBe(50); // 300 − 5 × 50
  });

  it("rejects oversell and invalid rows explicitly, closes position to null average cost", () => {
    const r = buildPositions(
      [
        tx({ type: "buy", date: "2024-01-02", quantity: 10, price: 100 }),
        tx({ id: "bad-sell", type: "sell", date: "2024-01-03", quantity: 11, price: 100 }),
        tx({ id: "bad-date", type: "buy", date: "2024-13-01", quantity: 1, price: 1 }),
        tx({ type: "sell", date: "2024-01-04", quantity: 10, price: 90 }),
      ],
      "2024-12-31",
    );
    expect(r.issues.map((i) => i.ref)).toEqual(expect.arrayContaining(["bad-sell", "bad-date"]));
    expect(r.positions[0].quantity).toBe(0);
    expect(r.positions[0].averageCost).toBeNull();
    expect(r.positions[0].realizedPnl).toBe(-100);
    expect(r.openPositions).toHaveLength(0);
    expect(r.basedOn.transactionsIgnored).toBe(2);
  });
});

describe("valuation", () => {
  const positions = buildPositions(
    [
      tx({ ticker: "AAA", type: "buy", date: "2024-01-02", quantity: 10, price: 90 }),
      tx({ ticker: "BBB", type: "buy", date: "2024-01-02", quantity: 10, price: 40, currency: "USD" }),
      tx({ ticker: "CCC", type: "buy", date: "2024-01-02", quantity: 6, price: 100 }),
      tx({ ticker: "DDD", type: "buy", date: "2024-01-02", quantity: 1, price: 1000, currency: "JPY" }),
      tx({ ticker: "EEE", type: "buy", date: "2024-01-02", quantity: 1, price: 10 }),
    ],
    "2024-03-01",
  ).positions;
  const prices = {
    AAA: series("AAA", "EUR", [["2024-03-01", 100]]),
    BBB: series("BBB", "USD", [["2024-02-29", 50]]),
    CCC: series("CCC", "EUR", [["2024-03-01", 100]]),
    DDD: series("DDD", "JPY", [["2024-03-01", 1000]]),
    // EEE: no series at all
  };
  const fx: FxSeries[] = [{ base: "EUR", quote: "USD", points: [{ date: "2024-03-01", rate: 1.25 }], source: "BCE (test)" }];
  const v = valuePortfolio(positions, prices, fx, "EUR", "2024-03-01");
  const line = (t: string) => v.lines.find((l) => l.ticker === t)!;

  it("values in base currency with price and FX provenance", () => {
    expect(line("AAA").value).toBe(1000);
    expect(line("BBB").value).toBeCloseTo(400, 10); // 10 × 50 USD / 1.25
    expect(line("BBB").price).toMatchObject({ date: "2024-02-29", stale: true, ageBusinessDays: 1 });
    expect(line("BBB").fx).toMatchObject({ from: "USD", to: "EUR", date: "2024-03-01", inverted: true, source: "BCE (test)" });
    expect(line("BBB").fx!.rate).toBeCloseTo(0.8, 12);
    expect(v.totalValued).toBeCloseTo(2000, 10);
    expect(line("AAA").weight).toBeCloseTo(0.5, 12);
  });

  it("missing FX / price → null + reason, excluded from weights, coverage ratio", () => {
    expect(line("DDD").value).toBeNull();
    expect(line("DDD").reason).toMatch(/^taux de change indisponible/);
    expect(line("DDD").weight).toBeNull();
    expect(line("EEE").value).toBeNull();
    expect(line("EEE").reason).toMatch(/^cours indisponible/);
    expect(v.coverage).toMatchObject({ valued: 3, total: 5, ratio: 0.6 });
    expect(v.coverage.missing.map((m) => m.ticker).sort()).toEqual(["DDD", "EEE"]);
  });

  it("allocation with unknown bucket, currency allocation, HHI and top-5", () => {
    const meta = { AAA: { sector: "Technologie", country: "France" }, BBB: { country: "États-Unis" } };
    const sec = allocation(v, meta, "sector");
    expect(sec.buckets.map((b) => [b.key, b.weight])).toEqual([
      ["Technologie", 0.5],
      [UNKNOWN_BUCKET, expect.closeTo(0.5, 12)],
    ]);
    expect(sec.buckets[1].tickers).toEqual(["BBB", "CCC"]);
    const cur = allocation(v, meta, "currency");
    expect(cur.buckets.find((b) => b.key === "USD")!.weight).toBeCloseTo(0.2, 12);
    expect(cur.coverage.ratio).toBe(0.6);
    const c = concentration(v);
    expect(c.hhi).toBeCloseTo(0.25 + 0.04 + 0.09, 12);
    expect(c.hhiPoints).toBeCloseTo(3800, 8);
    expect(c.top5Weight).toBeCloseTo(1, 12);
    expect(c.top5[0]).toEqual({ ticker: "AAA", weight: 0.5 });
  });

  it("stale price beyond limit is not used; split-adjusted closes are un-adjusted; GBp → GBP", () => {
    const s = series("X", "EUR", [["2024-01-01", 10]]);
    expect(priceOn(s, "2024-01-08").ok).toBe(true); // 5 business days
    const r = priceOn(s, "2024-01-09");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/^cours indisponible/);
    const adj = series("Y", "GBp", [["2024-06-04", 51], ["2024-06-07", 52]], { adjusted: true, events: { splits: [{ date: "2024-06-07", numerator: 2, denominator: 1, ratio: 2 }], dividends: [] } });
    const before = priceOn(adj, "2024-06-05");
    expect(before.ok && before.value).toMatchObject({ rawClose: 51, splitFactor: 2, price: 1.02, currency: "GBP" });
    const after = priceOn(adj, "2024-06-07");
    expect(after.ok && after.value).toMatchObject({ splitFactor: 1, price: 0.52 });
  });

  it("FX cross through a pivot currency", () => {
    const fx2: FxSeries[] = [
      { base: "EUR", quote: "USD", points: [{ date: "2024-03-01", rate: 1.25 }], source: "BCE" },
      { base: "EUR", quote: "GBP", points: [{ date: "2024-02-29", rate: 0.5 }], source: "BCE" },
    ];
    const r = fxRateOn("GBP", "USD", fx2, "2024-03-01");
    expect(r.ok && r.value).toMatchObject({ via: "EUR", date: "2024-02-29" });
    expect(r.ok && r.value.rate).toBeCloseTo(2.5, 12);
  });
});

describe("returns", () => {
  it("TWR chain-links around a mid-period deposit", () => {
    const pts = [
      { date: "2024-01-01", value: 100, inflow: 0, outflow: 0 },
      { date: "2024-01-02", value: 110, inflow: 0, outflow: 0 },
      { date: "2024-01-03", value: 231, inflow: 100, outflow: 0 }, // 231 / (110 + 100) − 1 = 10 %
    ];
    const r = timeWeightedReturn(pts);
    expect(r.value).toBeCloseTo(0.21, 12);
    expect(r.annualized).toBeNull();
    expect(r.annualizedReason).toMatch(/non annualisé/);
  });

  it("full sale: outflow at end of day keeps the return meaningful", () => {
    const r = flowAdjustedReturns([
      { date: "2024-01-01", value: 100, inflow: 0, outflow: 0 },
      { date: "2024-01-02", value: 0, inflow: 0, outflow: 105 },
    ]);
    expect(r.returns[0].value).toBeCloseTo(0.05, 12);
  });

  it("TWR is null with reason when a value is missing", () => {
    const r = timeWeightedReturn([
      { date: "2024-01-01", value: 100 },
      { date: "2024-01-02", value: null },
      { date: "2024-01-03", value: 110 },
    ]);
    expect(r.value).toBeNull();
    expect(r.reason).toContain("2024-01-02");
  });

  it("value series from transactions (securities-only flows) gives the same TWR", () => {
    const prices = { AAA: series("AAA", "EUR", [["2024-01-01", 100], ["2024-01-02", 110], ["2024-01-03", 121]]) };
    const s = portfolioValueSeries(
      [tx({ type: "buy", date: "2024-01-01", quantity: 1, price: 100 }), tx({ type: "buy", date: "2024-01-03", quantity: 1, price: 110 })],
      prices,
      [],
      "EUR",
      { start: "2024-01-01", end: "2024-01-03" },
    );
    expect(s.points.map((p) => p.value)).toEqual([100, 110, 242]);
    expect(s.points[2].inflow).toBe(110);
    expect(timeWeightedReturn(s.points).value).toBeCloseTo(0.21, 12);
    const mwr = moneyWeightedReturn(s.points);
    expect(mwr.rate).not.toBeNull();
  });

  it("XIRR: Excel documentation example and an exact one-year case", () => {
    const r = xirr([
      { date: "2008-01-01", amount: -10000 },
      { date: "2008-03-01", amount: 2750 },
      { date: "2008-10-30", amount: 4250 },
      { date: "2009-02-15", amount: 3250 },
      { date: "2009-04-01", amount: 2750 },
    ]);
    expect(r.rate).toBeCloseTo(0.373362535, 7);
    expect(r.method).toBe("newton");
    const one = xirr([
      { date: "2020-01-01", amount: -1000 },
      { date: "2021-01-01", amount: 1100 },
    ]);
    expect(one.rate).toBeCloseTo(Math.pow(1.1, 365 / 366) - 1, 10); // 366 days, Actual/365
  });

  it("XIRR is null when flows have a single sign; bisection fallback when Newton is thrown off", () => {
    expect(xirr([{ date: "2020-01-01", amount: -1 }, { date: "2021-01-01", amount: -1 }]).rate).toBeNull();
    const r = xirr(
      [
        { date: "2020-01-01", amount: -1000 },
        { date: "2021-01-01", amount: 1100 },
      ],
      { guess: -0.99 },
    );
    expect(r.rate).toBeCloseTo(Math.pow(1.1, 365 / 366) - 1, 8);
  });
});

describe("risk", () => {
  it("annualised volatility (sample stdev × √252), log and simple", () => {
    const l = levels([100, 110, 99]);
    expect(annualizedVolatility(l, { kind: "simple", minObservations: 2 }).value).toBeCloseTo(2.244994432064365, 10);
    expect(annualizedVolatility(l, { minObservations: 2 }).value).toBeCloseTo(2.252522969955067, 10);
    const few = annualizedVolatility(l);
    expect(few.value).toBeNull();
    expect(few.reason).toMatch(/observations insuffisantes/);
  });

  it("max drawdown with peak, trough and recovery dates", () => {
    const d = maxDrawdown(levels([100, 120, 90, 100, 130, 117]));
    expect(d.value).toBeCloseTo(-0.25, 12);
    expect(d).toMatchObject({ peakDate: "2024-01-02", troughDate: "2024-01-03", recoveryDate: "2024-01-05" });
    expect(maxDrawdown(levels([1, 2, 3])).value).toBe(0);
  });

  it("beta / correlation vs identical series = 1, TE = 0; doubled returns → beta 2; min observations", () => {
    const rets = [0.01, -0.02, 0.015, 0.003, -0.007, 0.012, -0.004, 0.008];
    const mk = (k: number) => {
      let v = 100;
      return levels([100, ...rets.map((r) => (v *= 1 + k * r))]);
    };
    const a = mk(1);
    const s = benchmarkStats(a, a, { minObservations: 5 });
    expect(s.beta.value).toBeCloseTo(1, 12);
    expect(s.correlation.value).toBeCloseTo(1, 12);
    expect(s.trackingError.value).toBeCloseTo(0, 12);
    expect(benchmarkStats(mk(2), a, { minObservations: 5 }).beta.value).toBeCloseTo(2, 12);
    const short = benchmarkStats(a, a.slice(0, 3), { minObservations: 5 });
    expect(short.beta.value).toBeNull();
    expect(short.beta.reason).toMatch(/insuffisantes/);
  });

  it("Sharpe is null without a risk-free series, computed with one", () => {
    const l = levels([100, 101, 100.5, 102, 103]);
    const none = sharpeRatio(l, null, { minObservations: 2 });
    expect(none.value).toBeNull();
    expect(none.reason).toMatch(/taux sans risque/);
    const rf = { name: "test", source: "test", points: [{ date: "2023-12-29", annualRate: 0 }] };
    const s = sharpeRatio(l, rf, { minObservations: 2 });
    const r = [0.01, 100.5 / 101 - 1, 102 / 100.5 - 1, 103 / 102 - 1];
    const m = r.reduce((x, y) => x + y) / 4;
    const sd = Math.sqrt(r.reduce((x, y) => x + (y - m) ** 2, 0) / 3);
    expect(s.value).toBeCloseTo((m / sd) * Math.sqrt(252), 10);
  });
});

describe("alignment", () => {
  it("forward-fills at most N business days, flags stale, never back-fills", () => {
    const a = alignForwardFill([{ date: "2024-01-01", value: 1 }], ["2023-12-29", "2024-01-01", "2024-01-08", "2024-01-09"], 5);
    expect(a.map((p) => p.value)).toEqual([null, 1, 1, null]);
    expect(a.map((p) => p.stale)).toEqual([false, false, true, true]);
    expect(a[2].ageBusinessDays).toBe(5);
    expect(businessDaysBetween("2024-01-05", "2024-01-08")).toBe(1); // Fri → Mon
  });
});

describe("Yahoo history parser (offline fixture)", () => {
  const json = JSON.parse(readFileSync(path.join(__dirname, "fixtures/yahoo-chart-fake.json"), "utf8"));
  const s = parseChart(json, { url: chartUrl("FAKE.TEST", "1y"), retrievedAt: "2024-06-24T12:30:00Z" });
  const pt = (d: string) => s.points.find((p) => p.date === d);

  it("parses closes, adjclose, local dates and metadata", () => {
    expect(s.symbol).toBe("FAKE.TEST");
    expect(s.currency).toBe("EUR");
    expect(s.source).toBe("Yahoo Finance (non officiel, différé)");
    expect(s.url).toBe("https://query1.finance.yahoo.com/v8/finance/chart/FAKE.TEST?range=1y&interval=1d&events=div,split");
    expect(s.adjusted).toBe(true);
    expect(s.points.map((p) => p.date)).toEqual(["2024-06-03", "2024-06-04", "2024-06-06", "2024-06-07", "2024-06-20", "2024-06-21", "2024-06-24"]);
    expect(pt("2024-06-03")).toEqual({ date: "2024-06-03", close: 50, adjClose: 49 });
  });

  it("parses split and dividend events", () => {
    expect(s.events.splits).toEqual([{ date: "2024-06-07", numerator: 2, denominator: 1, ratio: 2 }]);
    expect(s.events.dividends).toEqual([{ date: "2024-06-20", amount: 0.5 }]);
  });

  it("flags rather than drops suspicious points; reports dropped null rows", () => {
    expect(pt("2024-06-06")!.flags).toContain("non_positive");
    expect(pt("2024-06-20")!.flags).toContain("gap_before");
    expect(pt("2024-06-21")!.flags).toContain("large_move");
    expect(pt("2024-06-24")!.close).toBe(92);
    expect(pt("2024-06-24")!.flags).toEqual(expect.arrayContaining(["duplicate_date", "intraday"]));
    expect(s.quality!.droppedRows).toBe(1);
    expect(s.quality!.issues.some((i) => i.code === "missing_close" && i.ref === "2024-06-05")).toBe(true);
  });

  it("engine skips flagged points and un-adjusts split-adjusted closes", () => {
    const p = priceOn(s, "2024-06-06"); // 06-06 is non_positive → falls back to 06-04
    expect(p.ok && p.value).toMatchObject({ date: "2024-06-04", rawClose: 51, splitFactor: 2, price: 102 });
    const last = priceOn(s, "2024-06-24"); // intraday point skipped
    expect(last.ok && last.value.date).toBe("2024-06-21");
  });

  it("throws on an error payload", () => {
    expect(() => parseChart({ chart: { result: null, error: { description: "No data found" } } })).toThrow("No data found");
  });
});
