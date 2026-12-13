import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { accountingChecks, crossCheck, detectSplit, outlierScore, staleness, validateObservation } from "@/lib/verification";

/**
 * Failure modes required by the spec: provider outage, quota reached, contradictory sources,
 * invalid observations. Network is always mocked here — no real provider is called.
 */
process.env.MONA_DB = "memory";
delete process.env.DATABASE_URL;
delete process.env.MONA_DISABLE_YAHOO;

type DbMod = typeof import("@/lib/server/db");
let db: DbMod;

beforeAll(async () => {
  db = await import("@/lib/server/db");
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const yahooChart = (symbol: string, points: [string, number][]) => ({
  chart: {
    result: [
      {
        meta: { currency: "USD", symbol, regularMarketPrice: points.at(-1)![1], regularMarketTime: Date.parse(points.at(-1)![0] + "T16:00:00Z") / 1000 },
        timestamp: points.map(([d]) => Date.parse(d + "T16:00:00Z") / 1000),
        indicators: { quote: [{ close: points.map(([, v]) => v) }] },
      },
    ],
    error: null,
  },
});

describe("verification rules (pure)", () => {
  it("rejects missing, non-numeric and future-dated values; flags currency mismatch", () => {
    const now = Date.parse("2026-12-13T12:00:00Z");
    expect(validateObservation({ value: null, retrievedAt: "2026-12-13T12:00:00Z" }, { now })[0]).toMatchObject({ check: "missing", severity: "fail" });
    expect(validateObservation({ value: Number.NaN, retrievedAt: "2026-12-13T12:00:00Z" }, { now })[0]).toMatchObject({ check: "schema", severity: "fail" });
    expect(validateObservation({ value: 10, observedAt: "2027-02-01", retrievedAt: "2026-12-13T12:00:00Z" }, { now })[0]).toMatchObject({ check: "date", severity: "fail" });
    expect(validateObservation({ value: 10, currency: "EUR", retrievedAt: "2026-12-13T12:00:00Z" }, { now, expectCurrency: "USD" })[0]).toMatchObject({ check: "unit" });
    expect(validateObservation({ value: 10, observedAt: "2026-12-12", retrievedAt: "2026-12-13T12:00:00Z" }, { now })).toEqual([]);
  });

  it("flags outliers without deleting them, and needs enough history", () => {
    const calm = Array.from({ length: 40 }, (_, i) => 100 + Math.sin(i) * 0.5);
    expect(outlierScore(calm, 100.3).isOutlier).toBe(false);
    expect(outlierScore(calm, 160).isOutlier).toBe(true);
    expect(outlierScore([1, 2, 3], 100)).toEqual({ z: null, isOutlier: false });
  });

  it("cross-checks two sources with explicit tolerance", () => {
    expect(crossCheck({ value: 1.1, source: "BCE" }, { value: 1.103, source: "Yahoo" }, { tolerance: 0.006 }).status).toBe("cross_checked");
    const c = crossCheck({ value: 1.1, source: "BCE", at: "2026-12-11" }, { value: 1.2, source: "Yahoo", at: "2026-12-11" }, { tolerance: 0.006 });
    expect(c.status).toBe("conflicting");
    expect(c.message).toMatch(/Divergence : BCE 1,1 \(2026-12-11\) vs Yahoo 1,2/);
    expect(crossCheck({ value: 4.1, source: "FRED" }, { value: 4.2, source: "^TNX" }, { absTolerance: 0.06 }).status).toBe("conflicting");
  });

  it("marks stale data by cadence and treats unknown dates as stale", () => {
    const now = Date.parse("2026-12-13T00:00:00Z");
    expect(staleness("2026-12-10", "daily", now).stale).toBe(false);
    expect(staleness("2026-11-20", "daily", now).stale).toBe(true);
    expect(staleness("2026-10-01", "monthly", now).stale).toBe(false);
    expect(staleness(null, "daily", now)).toEqual({ stale: true, ageDays: null });
  });

  it("checks accounting identities and detects splits", () => {
    expect(accountingChecks({ assets: 100, liabilities: 60, equity: 40 })).toEqual([]);
    expect(accountingChecks({ assets: 100, liabilities: 60, equity: 20 })[0].check).toBe("accounting");
    expect(accountingChecks({ assets: 100, cash: 150 })[0].severity).toBe("fail");
    expect(detectSplit(1000, 4000)?.ratio).toBe(4);
    expect(detectSplit(1000, 100)?.ratio).toBeCloseTo(0.1);
    expect(detectSplit(1000, 1050)).toBeNull();
  });
});

describe("provider failures", () => {
  it("quota reached: no request is sent and the error says so", async () => {
    const { httpGet, DAILY_QUOTA } = await import("@/lib/server/providers/http");
    await db.q("insert into provider_usage (provider, day, calls, errors) values ('bls', current_date, $1, 0) on conflict (provider, day) do update set calls = excluded.calls", [DAILY_QUOTA.bls]);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(httpGet("bls", "https://api.bls.gov/publicAPI/v1/timeseries/data/X")).rejects.toMatchObject({ code: "quota", message: expect.stringMatching(/Quota API atteint/) });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("outage: the last valid value is kept with its real date, and the run is logged as failed", async () => {
    await db.q(
      `insert into market_quotes (symbol, provider, name, category, currency, value, as_of, retrieved_at, latency, verification)
       values ('^GSPC','yahoo','S&P 500','index','USD', 6000, '2026-12-10T21:00:00Z', '2026-12-10T21:05:00Z', 'delayed', 'secondary')
       on conflict (symbol) do update set value = 6000, as_of = '2026-12-10T21:00:00Z'`,
    );
    vi.stubGlobal("fetch", vi.fn(async () => new Response("Service Unavailable", { status: 503 })));
    const { runJob } = await import("@/lib/server/jobs/runner");
    const r = await runJob("market_quotes", "schedule");
    expect(r.status).toBe("error");
    const row = await db.one<{ value: number; as_of: string }>("select value, as_of from market_quotes where symbol = '^GSPC'");
    expect(row).toEqual({ value: 6000, as_of: "2026-12-10T21:00:00.000Z" });
    const run = await db.one<{ status: string; message: string }>("select status, message from sync_runs where job = 'market_quotes' order by id desc limit 1");
    expect(run?.status).toBe("error");
    expect(run?.message).toMatch(/503/);
  }, 120_000);

  it("contradictory sources: the series is marked « contradictoire » with both values", async () => {
    await db.q(
      `insert into macro_series (series_id, provider, title, units, frequency, category, source_url, retrieved_at, verification)
       values ('EURUSD','ecb','EUR/USD','USD','daily','fx','https://data.ecb.europa.eu', now(), 'primary')
       on conflict (series_id) do update set verification = 'primary', provider = 'ecb'`,
    );
    await db.q("insert into macro_observations (series_id, date, value) values ('EURUSD','2026-12-11', 1.10) on conflict do nothing");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("EURUSD%3DX") || String(url).includes("EURUSD=X")) return Response.json(yahooChart("EURUSD=X", [["2026-12-10", 1.19], ["2026-12-11", 1.2]]));
        return Response.json(yahooChart("^TNX", []), { status: 404 });
      }),
    );
    const { crossChecks } = await import("@/lib/server/providers/market");
    await crossChecks();
    const s = await db.one<{ verification: string; verification_note: string }>("select verification, verification_note from macro_series where series_id = 'EURUSD'");
    expect(s?.verification).toBe("conflicting");
    expect(s?.verification_note).toMatch(/BCE 1,1 .* vs Yahoo EURUSD=X 1,2/);
    const chk = await db.one<{ status: string }>("select status from data_checks where domain = 'macro' and subject = 'EURUSD' and check_type = 'cross_source' order by id desc limit 1");
    expect(chk?.status).toBe("warn");
  });
});

describe("data health center", () => {
  it("computes health statistics on the real schema", async () => {
    const { healthStats, runDataQuality } = await import("@/lib/server/verify/quality");
    await runDataQuality();
    const h = await healthStats();
    expect(h.provenance.length).toBeGreaterThan(3);
    expect(h.usage.some((u) => u.provider === "bls")).toBe(true);
    expect(h.recentIssues.some((i) => i.subject === "EURUSD")).toBe(true);
  });
});
