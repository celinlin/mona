import "server-only";
import { one, q } from "../db";
import { normalizeFacts, type FactRow, type Granularity, type NormalizedFundamentals, type Point, type SeriesMap } from "./normalize";
import { computeDerived, sectorRelevance } from "./metrics";
import { ensureCompany } from "../providers/sec";

export type CompanyRow = {
  id: number;
  cik: string;
  ticker: string;
  name: string;
  exchange: string | null;
  sic: string | null;
  sic_description: string | null;
  country: string | null;
  state_of_incorporation: string | null;
  fiscal_year_end: string | null;
  taxonomy: string | null;
  reporting_currency: string | null;
  website: string | null;
  facts_retrieved_at: string | null;
  filings_retrieved_at: string | null;
  /** "sec" (EDGAR) or "esef" (European annual reports, filings.xbrl.org) */
  source?: string | null;
  lei?: string | null;
};

export async function getCompany(idOrTicker: number | string): Promise<CompanyRow | undefined> {
  return typeof idOrTicker === "number"
    ? one<CompanyRow>("select * from companies where id = $1", [idOrTicker])
    : one<CompanyRow>("select * from companies where ticker = $1", [idOrTicker.toUpperCase()]);
}

const cache = new Map<string, { at: string; data: NormalizedFundamentals }>();

export async function fundamentals(company: CompanyRow): Promise<NormalizedFundamentals> {
  const key = String(company.id);
  const hit = cache.get(key);
  if (hit && hit.at === company.facts_retrieved_at) return hit.data;
  const facts = await q<FactRow>("select taxonomy, concept, unit, value, period_start, period_end, form, accession, filed, fp from facts where company_id = $1", [company.id]);
  let esef: Pick<Parameters<typeof normalizeFacts>[1], "source" | "urlFor"> = {};
  if (company.source === "esef") {
    const urls = new Map((await q<{ accession: string; url: string }>("select accession, url from filings where company_id = $1", [company.id])).map((r) => [r.accession, r.url]));
    esef = { source: "Rapport annuel ESEF · filings.xbrl.org", urlFor: (a) => urls.get(a) ?? `https://filings.xbrl.org/filing/${encodeURIComponent(a)}` };
  }
  const data = normalizeFacts(facts, { cik: company.cik, currency: company.reporting_currency, fyeMMDD: company.fiscal_year_end ?? "1231", ...esef });
  cache.set(key, { at: company.facts_retrieved_at ?? "", data });
  return data;
}

export async function seriesFor(company: CompanyRow, g: Granularity): Promise<SeriesMap> {
  const f = await fundamentals(company);
  return computeDerived(g === "annual" ? f.annual : g === "quarterly" ? f.quarterly : f.ttm, g);
}

/** URL parameter → company: SEC ticker first, then European issuers (listing symbol such as MC.PA, or LEI). */
export async function loadCompany(ticker: string) {
  const { euLeiFor, ensureEuCompany } = await import("../providers/esef");
  const lei = await euLeiFor(ticker).catch(() => null);
  const id = lei ? await ensureEuCompany(lei) : await ensureCompany(ticker);
  if (!id) return null;
  return (await getCompany(id))!;
}

export async function filingsFor(companyId: number, limit = 60) {
  return q<{
    accession: string;
    form: string;
    filing_date: string;
    report_date: string | null;
    primary_document: string | null;
    description: string | null;
    items: string | null;
    url: string;
  }>(
    `select * from filings where company_id = $1
       and form in ('10-K','10-K/A','10-Q','10-Q/A','20-F','20-F/A','40-F','6-K','8-K','8-K/A','DEF 14A','S-1','424B4','SC 13D','SC 13G','ESEF')
     order by filing_date desc limit $2`,
    [companyId, limit],
  );
}

export { sectorRelevance };
export type { Point, SeriesMap, Granularity };
