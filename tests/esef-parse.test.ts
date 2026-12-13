import { describe, expect, it } from "vitest";
import { parsePeriod, parseUnit, parseXbrlJson } from "../src/lib/server/providers/esef-parse";

const LEI = "IOG4E947OATN0KJYSD45";
const fact = (concept: string, period: string, unit: string, value: string, extra: Record<string, string> = {}) => ({
  value,
  dimensions: { concept, entity: `scheme:${LEI}`, period, unit, ...extra },
});

describe("ESEF xBRL-JSON parsing", () => {
  it("converts exclusive xBRL-JSON period ends to inclusive dates", () => {
    expect(parsePeriod("2024-01-01T00:00:00/2025-01-01T00:00:00")).toEqual({ start: "2024-01-01", end: "2024-12-31" });
    expect(parsePeriod("2025-01-01T00:00:00")).toEqual({ start: null, end: "2024-12-31" });
    expect(parsePeriod("2024-12-31")).toEqual({ start: null, end: "2024-12-31" });
    expect(parsePeriod("nonsense")).toBeNull();
  });
  it("normalises units", () => {
    expect(parseUnit("iso4217:EUR")).toBe("EUR");
    expect(parseUnit("iso4217:EUR/xbrli:shares")).toBe("EUR/shares");
    expect(parseUnit("xbrli:shares")).toBe("shares");
  });
  it("keeps undimensioned facts of the entity, dedupes repeats, skips segments", () => {
    const json = {
      facts: {
        a: fact("ifrs-full:Revenue", "2024-01-01T00:00:00/2025-01-01T00:00:00", "iso4217:EUR", "84683000000.0"),
        b: fact("ifrs-full:Revenue", "2024-01-01T00:00:00/2025-01-01T00:00:00", "iso4217:EUR", "84683000000.0"),
        c: fact("ifrs-full:Revenue", "2024-01-01T00:00:00/2025-01-01T00:00:00", "iso4217:EUR", "20000000000", { "ifrs-full:SegmentsAxis": "x:Fashion" }),
        d: fact("ifrs-full:Assets", "2025-01-01T00:00:00", "iso4217:EUR", "149190000000.0"),
        e: fact("ifrs-full:Revenue", "2024-01-01T00:00:00/2025-01-01T00:00:00", "iso4217:EUR", "not a number"),
        f: fact("ifrs-full:Unwanted", "2025-01-01T00:00:00", "iso4217:EUR", "1"),
      },
    };
    const { facts, rejected } = parseXbrlJson(json, LEI, new Set(["ifrs-full:Revenue", "ifrs-full:Assets"]));
    expect(rejected).toBe(1);
    expect(facts).toEqual([
      { taxonomy: "ifrs-full", concept: "Revenue", unit: "EUR", value: 84683000000, periodStart: "2024-01-01", periodEnd: "2024-12-31" },
      { taxonomy: "ifrs-full", concept: "Assets", unit: "EUR", value: 149190000000, periodStart: null, periodEnd: "2024-12-31" },
    ]);
  });
});

describe("ESEF report selection and naming", () => {
  it("keeps one report per year (latest correction) and every other year", async () => {
    const { pickReports, nameVariants } = await import("../src/lib/server/providers/esef");
    const f = (period_end: string, fxo: string, date_added: string, error_count = 0) => ({ fxo_id: fxo, period_end, country: "FR", date_added, error_count });
    const picked = pickReports([
      f("2024-12-31", "A-2024-0", "2025-03-01"),
      f("2024-12-31", "A-2024-1", "2025-04-01"),
      f("2023-12-31", "A-2023-0", "2024-03-01"),
      f("2022-12-31", "A-2022-0", "2023-03-01"),
      f("2021-12-31", "A-2021-0", "2022-03-01"),
      f("2020-12-31", "A-2020-0", "2021-03-01"),
      f("2019-12-31", "A-2019-0", "2020-03-01"),
    ]);
    expect(picked.map((x) => x.fxo_id)).toEqual(["A-2024-1", "A-2022-0", "A-2020-0"]);
    expect(nameVariants("LVMH MOET HENNESSY LOUIS VUITTON")).toContain("LVMH");
    expect(nameVariants("TotalEnergies SE")).toContain("TotalEnergies");
  });
});
