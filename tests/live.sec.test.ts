import { describe, expect, it } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";

// Live integration test against SEC EDGAR. Run with: LIVE=1 npx vitest run tests/live.sec.test.ts
const live = process.env.LIVE === "1";
describe.skipIf(!live)("SEC EDGAR live integration", () => {
  process.env.MONA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "mona-live-"));
  process.env.MONA_DB = "memory";
  delete process.env.DATABASE_URL;
  it.each(["MSFT", "ASML", "NVDA", "JPM"])("loads and normalises %s", async (t) => {
    const svc = await import("@/lib/server/fundamentals/service");
    const { latest } = await import("@/lib/server/fundamentals/metrics");
    const c = await svc.loadCompany(t);
    expect(c).toBeTruthy();
    const a = await svc.seriesFor(c!, "annual");
    const ttm = await svc.seriesFor(c!, "ttm");
    const out: Record<string, unknown> = { t, cur: c!.reporting_currency, tax: c!.taxonomy, fye: c!.fiscal_year_end, years: a.revenue?.map((p) => p.period).join(",") };
    for (const k of ["revenue", "operating_income", "net_income", "eps_diluted", "fcf", "operating_margin", "roic", "roe", "net_debt", "total_debt", "cash", "equity", "shares_outstanding", "gross_margin", "capex", "d_and_a"]) {
      const p = latest(a[k]);
      out[k] = p ? `${p.period}=${typeof p.value === "number" ? +p.value.toPrecision(4) : p.value}` : "—";
    }
    out.ttmRevenue = latest(ttm.revenue)?.period + "=" + latest(ttm.revenue)?.value;
    console.log(JSON.stringify(out));
    expect(a.revenue?.length ?? 0).toBeGreaterThan(3);
  }, 90000);
});
