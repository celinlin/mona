import { describe, expect, it, beforeAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { buildFrameSpec, fetchFrames, lastCompleteYear, parseFrameJson, type FrameFetcher, type FramesResult } from "@/lib/server/screener/frames";
import { buildRecords, type ScreenerDataset, type ScreenerRecord } from "@/lib/server/screener/compute";
import { applyFilters, validateFilters, type ScreenerFilter } from "@/lib/server/screener/filters";
import { metadataFromFrameLocations, parseScreenerQuery } from "@/lib/server/screener/nl";
import { percentileRank, scoreUniverse, SCORE_DISCLAIMER } from "@/lib/server/screener/score";

// FAKE values (tests only) — see tests/fixtures/screener/frames.json
const fixture = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures/screener/frames.json"), "utf8")) as {
  _errors: string[];
  frames: Record<string, unknown>;
};
const calls: string[] = [];
const fixtureFetcher: FrameFetcher = async (url) => {
  calls.push(url);
  const key = url.replace("https://data.sec.gov/api/xbrl/frames/us-gaap/", "").replace(/\.json$/, "");
  if (fixture._errors.includes(key)) throw Object.assign(new Error("HTTP 500"), { status: 500 });
  const body = fixture.frames[key];
  if (!body) throw Object.assign(new Error("HTTP 404"), { status: 404 });
  return body;
};

let result: FramesResult;
let ds: ScreenerDataset;
const rec = (cik: number) => ds.records.find((r) => r.cik === cik)!;

beforeAll(async () => {
  const spec = buildFrameSpec({ lastYear: 2025 });
  result = await fetchFrames(spec, { fetcher: fixtureFetcher });
  ds = buildRecords(result, { now: new Date("2026-12-13T00:00:00Z") });
});

describe("frames spec & fetching", () => {
  it("builds a bounded spec: 3 years, 30 calls, instant aligned on last year end", () => {
    const spec = buildFrameSpec({ lastYear: 2025 });
    expect(spec.years).toEqual([2023, 2024, 2025]);
    expect(spec.instantPeriod).toBe("CY2025Q4I");
    expect(spec.callCount).toBe(30);
    expect(spec.requests.some((r) => r.url === "https://data.sec.gov/api/xbrl/frames/us-gaap/EarningsPerShareDiluted/USD-per-shares/CY2024.json")).toBe(true);
    expect(lastCompleteYear(new Date("2026-12-13"))).toBe(2025);
    expect(lastCompleteYear(new Date("2026-02-10"))).toBe(2024);
  });

  it("one failing frame does not abort the others; per-frame status reported", () => {
    expect(calls.length).toBe(30);
    expect(result.summary).toMatchObject({ calls: 30, ok: 27, notFound: 2, failed: 1 });
    const gp = result.frames.find((f) => f.request.concept === "GrossProfit" && f.request.period === "CY2025")!;
    expect(gp.status).toBe("error");
    expect(result.frames.find((f) => f.request.concept === "LongTermDebtNoncurrent")!.status).toBe("not_found");
  });

  it("parses SEC frame payloads with provenance and skips malformed rows", () => {
    const spec = buildFrameSpec({ lastYear: 2025 });
    const req = spec.requests.find((r) => r.concept === "Revenues" && r.period === "CY2024")!;
    const p = parseFrameJson(
      { taxonomy: "us-gaap", tag: "Revenues", ccp: "CY2024", uom: "USD", pts: 2, data: [{ accn: "0000000000-25-000001", cik: 9, entityName: "X", loc: "US-DE", start: "2024-01-01", end: "2024-12-31", val: 5 }, { cik: "bad" }] },
      req,
    );
    expect(p.values).toHaveLength(1);
    expect(p.invalidRows).toBe(1);
    expect(p.values[0].provenance).toMatchObject({ concept: "Revenues", unit: "USD", period: "CY2024", accn: "0000000000-25-000001", filed: null, frameUrl: req.url });
  });
});

describe("compute: records", () => {
  it("revenue concept fallback is per company and recorded", () => {
    expect(rec(1001).revenueConcept).toBe("RevenueFromContractWithCustomerExcludingAssessedTax");
    expect(rec(1002).revenueConcept).toBe("Revenues");
    // GAMMA reports both in 2025: priority concept wins
    expect(rec(1003).revenueConcept).toBe("RevenueFromContractWithCustomerExcludingAssessedTax");
    expect(rec(1003).metrics.revenue.value).toBe(500e6);
    expect(rec(1004).metrics.revenue.value).toBeNull();
    expect(rec(1004).metrics.revenue.reason).toMatch(/non publié/);
  });

  it("growth & CAGR, including non-positive base and mixed concepts", () => {
    expect(rec(1001).metrics.revenue_growth_yoy.value).toBeCloseTo(0.1, 10);
    expect(rec(1001).metrics.revenue_cagr_2y.value).toBeCloseTo(0.1, 10);
    expect(rec(1002).metrics.revenue_growth_yoy.value).toBeCloseTo(220 / 180 - 1, 10);
    expect(rec(1002).metrics.revenue_cagr_2y.value).toBeCloseTo(Math.sqrt(1.1) - 1, 10);
    // GAMMA: y/y ok; 2023 base = 0 (Revenues fallback) → CAGR null with reason, concept mix noted
    expect(rec(1003).metrics.revenue_growth_yoy.value).toBeCloseTo(0.25, 10);
    const c = rec(1003).metrics.revenue_cagr_2y;
    expect(c.value).toBeNull();
    expect(c.reason).toMatch(/≤ 0/);
    expect(c.inputs.map((i) => i.concept)).toEqual(["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax"]);
    expect(c.notes?.[0]).toMatch(/Concepts de CA différents/);
  });

  it("ratios: ROE requires positive equity, missing debt is null (never 0)", () => {
    const a = rec(1001).metrics;
    expect(a.roe.value).toBeCloseTo(0.2);
    expect(a.roa.value).toBeCloseTo(0.05);
    expect(a.debt_to_equity.value).toBeCloseTo(0.3);
    expect(a.net_cash.value).toBe(20e6);
    expect(a.fcf.value).toBe(30e6);
    expect(a.fcf_margin.value).toBeCloseTo(30 / 121);
    expect(a.operating_margin.value).toBeCloseTo(30 / 121);
    const b = rec(1002).metrics;
    expect(b.roe.value).toBeNull();
    expect(b.roe.reason).toMatch(/Capitaux propres ≤ 0/);
    expect(b.net_margin.value).toBeLessThan(0);
    const g = rec(1003).metrics;
    expect(g.debt_to_equity.value).toBeNull();
    expect(g.net_cash.value).toBeNull();
    expect(g.fcf.value).toBeNull(); // no capex published
    expect(g.fcf.reason).toMatch(/CAPEX/);
  });

  it("failed frame yields null with a download-failure reason", () => {
    expect(rec(1001).metrics.gross_margin.value).toBeNull();
    expect(rec(1001).metrics.gross_margin.reason).toMatch(/échec de téléchargement/);
  });

  it("keeps provenance per input and documents calendar alignment", () => {
    const roe = rec(1001).metrics.roe;
    expect(roe.period).toBe("CY2025 / CY2025Q4I");
    expect(roe.inputs).toHaveLength(2);
    expect(roe.inputs[0]).toMatchObject({ input: "net_income", concept: "NetIncomeLoss", period: "CY2025", accn: "0000000000-26-001001", start: "2025-01-01", end: "2025-12-31" });
    expect(roe.inputs[1].frameUrl).toBe("https://data.sec.gov/api/xbrl/frames/us-gaap/StockholdersEquity/USD/CY2025Q4I.json");
    expect(ds.methodNote).toMatch(/Alignement calendaire/);
    expect(ds.frames.find((f) => f.status === "error")).toBeTruthy();
  });

  it("completeness score counts available metrics", () => {
    expect(rec(1001).completeness.score).toBeGreaterThan(rec(1004).completeness.score);
    expect(rec(1004).completeness.missing).toContain("revenue");
  });
});

describe("filters", () => {
  it("validates metric/op/unit with zod", () => {
    expect(validateFilters([{ metric: "roe", op: ">", value: 15, unit: "pct" }]).ok).toBe(true);
    const bad = validateFilters([{ metric: "roe", op: ">", value: 15, unit: "ratio" }, { metric: "nope", op: ">", value: 1, unit: "pct" }]);
    expect(bad.ok).toBe(false);
    expect(validateFilters([{ metric: "roe", op: "between", value: 5, unit: "pct" }]).ok).toBe(false);
  });

  it("counts missing data separately instead of silently failing", () => {
    const filters: ScreenerFilter[] = [
      { metric: "net_margin", op: ">", value: 0, unit: "pct" },
      { metric: "debt_to_equity", op: "<", value: 0.5, unit: "ratio" },
    ];
    const r = applyFilters(ds.records, filters);
    expect(r.items.map((x) => x.cik)).toEqual([1001]);
    expect(r.matched).toBe(1);
    expect(r.rejected).toBe(1); // BETA: negative margin
    expect(r.missingData.label).toBe("données manquantes");
    expect(r.missingData.count).toBe(2); // GAMMA (no debt), DELTA (no revenue)
    expect(r.missingData.byMetric.debt_to_equity).toBe(2);
    expect(r.missingData.byMetric.net_margin).toBe(1);
    expect(r.universe).toBe(4);
  });

  it("sorts with nulls last and paginates", () => {
    const r = applyFilters(ds.records, [], { sort: { metric: "revenue", dir: "desc" }, pageSize: 2, page: 2 });
    expect(r.pageCount).toBe(2);
    expect(r.items.map((x) => x.cik)).toEqual([1001, 1004]);
  });

  it("country filter needs metadata; unknown country counts as missing", () => {
    const metadata = metadataFromFrameLocations(ds.records);
    const r = applyFilters(ds.records, [], { country: { in: ["GB"], metadata } });
    expect(r.items.map((x) => x.cik)).toEqual([1002]);
    expect(r.missingData.byMetric.country).toBe(1); // DELTA loc "-"
  });
});

describe("natural language → filters", () => {
  const sig = (fs: ScreenerFilter[]) => fs.map((f) => `${f.metric}${f.op}${f.value}`).sort();

  it("FR: rentables, croissance régulière, faible endettement", () => {
    const r = parseScreenerQuery("entreprises rentables, croissance régulière, faible endettement");
    expect(sig(r.filters)).toEqual(sig([
      { metric: "net_margin", op: ">", value: 0, unit: "pct" },
      { metric: "operating_margin", op: ">", value: 0, unit: "pct" },
      { metric: "revenue_cagr_2y", op: ">", value: 5, unit: "pct" },
      { metric: "debt_to_equity", op: "<", value: 0.5, unit: "ratio" },
    ]));
    const cagr = r.explanation.find((e) => e.filter.metric === "revenue_cagr_2y")!;
    expect(cagr.triggers).toEqual(["croissance régulière"]);
    expect(r.explanation.find((e) => e.filter.metric === "debt_to_equity")!.triggers).toEqual(["faible endettement"]);
    expect(r.unsupported).toEqual([]);
    expect(r.ignored).toEqual([]);
    expect(validateFilters(r.filters).ok).toBe(true);
  });

  it("FR: forte rentabilité du capital → ROE > 15 % (not operating margin)", () => {
    const r = parseScreenerQuery("forte rentabilité du capital");
    expect(sig(r.filters)).toEqual(["roe>15"]);
  });

  it("grandes capitalisations is unsupported with an explanation", () => {
    const r = parseScreenerQuery("grandes capitalisations rentables");
    expect(r.unsupported).toHaveLength(1);
    expect(r.unsupported[0].text).toBe("grandes capitalisations");
    expect(r.unsupported[0].reason).toMatch(/Capitalisation boursière/);
    expect(sig(r.filters)).toEqual(["net_margin>0", "operating_margin>0"]);
  });

  it("geography: unsupported without metadata, country filter with metadata", () => {
    const a = parseScreenerQuery("sociétés européennes peu endettées");
    expect(a.unsupported.map((u) => u.text)).toEqual(["européennes"]);
    expect(a.country).toBeUndefined();
    expect(sig(a.filters)).toEqual(["debt_to_equity<0.5"]);
    const b = parseScreenerQuery("sociétés européennes peu endettées", { metadata: { "1002": { country: "GB" } } });
    expect(b.unsupported).toEqual([]);
    expect(b.country?.in).toContain("GB");
    expect(b.country?.triggers).toEqual(["européennes"]);
  });

  it("EN + explicit numeric conditions + sector/valuation unsupported", () => {
    const r = parseScreenerQuery("profitable fast-growing tech companies with ROE above 20% and debt-to-equity < 0.3, undervalued");
    expect(sig(r.filters)).toEqual(sig([
      { metric: "roe", op: ">", value: 20, unit: "pct" },
      { metric: "debt_to_equity", op: "<", value: 0.3, unit: "ratio" },
      { metric: "net_margin", op: ">", value: 0, unit: "pct" },
      { metric: "operating_margin", op: ">", value: 0, unit: "pct" },
      { metric: "revenue_cagr_2y", op: ">", value: 15, unit: "pct" },
    ]));
    expect(r.unsupported.map((u) => u.text).sort()).toEqual(["tech", "undervalued"]);
  });

  it("merges duplicates keeping the stricter bound", () => {
    const r = parseScreenerQuery("très rentables et rentables");
    expect(r.filters.find((f) => f.metric === "operating_margin")!.value).toBe(15);
    expect(r.filters.filter((f) => f.metric === "operating_margin")).toHaveLength(1);
  });
});

describe("opportunity research score", () => {
  const recs = () => ds.records.filter((r) => r.cik !== 1004);

  it("percentile ranks use mid-rank", () => {
    expect(percentileRank(2, [1, 2, 3])).toBeCloseTo(50);
    expect(percentileRank(3, [1, 2, 3])).toBeCloseTo((2.5 / 3) * 100);
    expect(percentileRank(5, [5])).toBe(50);
  });

  it("excludes valuation without market caps and renormalises weights", () => {
    const s = scoreUniverse(recs());
    expect(s.disclaimer).toBe(SCORE_DISCLAIMER);
    expect(s.disclaimer).toMatch(/ni une prédiction/);
    expect(s.valuationIncluded).toBe(false);
    expect(s.notes[0]).toMatch(/Valorisation exclue/);
    const alpha = s.results.find((r) => r.cik === 1001)!;
    expect(alpha.components.valuation.weightApplied).toBe(0);
    const applied = (["quality", "growth", "profitability", "balanceSheet"] as const).reduce((t, k) => t + alpha.components[k].weightApplied, 0);
    expect(applied).toBeCloseTo(1, 3);
    expect(alpha.components.quality.metrics.find((m) => m.metric === "roe")!.inputs?.[0].concept).toBe("NetIncomeLoss");
    expect(alpha.score).not.toBeNull();
  });

  it("includes valuation when market caps are provided, with the data used", () => {
    const caps = { "1001": { value: 400e6, asOf: "2026-12-01", source: "test" }, "1003": { value: 2000e6, asOf: "2026-12-01", source: "test" } };
    const s = scoreUniverse(recs(), { marketCaps: caps, weights: { valuation: 0.3 } });
    expect(s.valuationIncluded).toBe(true);
    const alpha = s.results.find((r) => r.cik === 1001)!;
    expect(alpha.components.valuation.score).not.toBeNull();
    expect(alpha.components.valuation.metrics[0].marketCap?.source).toBe("test");
    const beta = s.results.find((r) => r.cik === 1002)!;
    expect(beta.components.valuation.score).toBeNull();
    expect(beta.components.valuation.weightApplied).toBe(0);
    expect(beta.notes.join(" ")).toMatch(/valuation/);
  });

  it("lower-is-better metrics are inverted", () => {
    const s = scoreUniverse(recs());
    const de = (cik: number) => s.results.find((r) => r.cik === cik)!.components.balanceSheet.metrics.find((m) => m.metric === "debt_to_equity");
    expect(de(1001)!.percentile).toBe(50); // only ALPHA has a D/E (BETA equity < 0, GAMMA no debt)
    const la = (cik: number) => s.results.find((r) => r.cik === cik)!.components.balanceSheet.metrics.find((m) => m.metric === "liabilities_to_assets")!.percentile;
    expect(la(1001)).toBeGreaterThan(la(1002)); // 0.5 vs 1.1
  });

  it("rejects invalid weights", () => {
    expect(() => scoreUniverse(recs(), { weights: { quality: -1 } })).toThrow();
  });
});

// type sanity
const _r: ScreenerRecord | undefined = undefined;
void _r;
