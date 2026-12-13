import "server-only";
import { one, q, tx, placeholders } from "../db";
import { httpGet, secUserAgent } from "./http";
import { ALL_CONCEPTS } from "../fundamentals/concepts";
import { recordCheck } from "../verify/checks";

const H = () => ({ "User-Agent": secUserAgent(), Accept: "application/json" });
const pad = (cik: string | number) => String(cik).padStart(10, "0");

export const secFilingUrl = (cik: string | number, accession: string, doc?: string) => {
  const base = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession.replace(/-/g, "")}`;
  return doc ? `${base}/${doc}` : `${base}/${accession}-index.htm`;
};

/** Insert many rows with one statement per batch (Postgres max 65535 params). */
export async function batchInsert(t: { query: (s: string, p?: unknown[]) => Promise<unknown[]> }, table: string, cols: string[], rows: unknown[][], suffix = "") {
  const per = Math.max(1, Math.floor(60000 / cols.length));
  for (let i = 0; i < rows.length; i += per) {
    const chunk = rows.slice(i, i + per);
    const values = chunk.map((_, r) => `(${placeholders(cols.length, r * cols.length + 1)})`).join(",");
    await t.query(`insert into ${table} (${cols.join(",")}) values ${values} ${suffix}`, chunk.flat());
  }
}

/** Refresh the SEC ticker directory (≈10k listed issuers) and detect ticker changes for known companies. */
export async function syncTickerDirectory(): Promise<number> {
  const res = await httpGet("sec", "https://www.sec.gov/files/company_tickers_exchange.json", { headers: H() });
  const json = (await res.json()) as { fields: string[]; data: [number, string, string, string][] };
  const rows = json.data.filter((d) => d[2]).map(([cik, name, ticker, exchange]) => [ticker.toUpperCase(), pad(cik), name, exchange ?? null]);
  const seen = new Set<string>();
  const uniq = rows.filter((r) => (seen.has(r[0] as string) ? false : (seen.add(r[0] as string), true)));
  await tx(async (t) => {
    await batchInsert(t, "ticker_directory", ["ticker", "cik", "name", "exchange"], uniq, "on conflict (ticker) do update set cik = excluded.cik, name = excluded.name, exchange = excluded.exchange");
  });
  // ticker changes: a tracked company whose ticker no longer maps to its CIK
  const moved = await q<{ id: number; cik: string; ticker: string; new_ticker: string | null }>(
    `select c.id, c.cik, c.ticker, (select d.ticker from ticker_directory d where d.cik = c.cik order by length(d.ticker) limit 1) new_ticker
     from companies c where not exists (select 1 from ticker_directory d where d.ticker = c.ticker and d.cik = c.cik)`,
  );
  for (const m of moved) {
    if (!m.new_ticker) continue;
    await q("update companies set ticker = $1, previous_tickers = previous_tickers || to_jsonb($2::text) where id = $3", [m.new_ticker, m.ticker, m.id]);
    await recordCheck("fundamentals", m.cik, "ticker_change", "warn", `Changement de ticker détecté : ${m.ticker} → ${m.new_ticker} (même CIK ${m.cik}).`);
  }
  return uniq.length;
}

export async function ensureTickerDirectory() {
  const n = (await one<{ n: number }>("select count(*)::int n from ticker_directory"))?.n ?? 0;
  return n > 0 ? n : syncTickerDirectory();
}

type Submissions = {
  cik: string;
  name: string;
  tickers: string[];
  exchanges: string[];
  sic: string;
  sicDescription: string;
  fiscalYearEnd: string;
  stateOfIncorporation: string;
  website?: string;
  addresses?: { business?: { country?: string; stateOrCountryDescription?: string } };
  filings: { recent: { accessionNumber: string[]; filingDate: string[]; reportDate: string[]; form: string[]; primaryDocument: string[]; primaryDocDescription: string[]; items: string[] } };
};

/** Creates/updates company profile + recent filings. Returns company id. */
export async function syncCompanyProfile(cik: string): Promise<number> {
  const res = await httpGet("sec", `https://data.sec.gov/submissions/CIK${pad(cik)}.json`, { headers: H() });
  const s = (await res.json()) as Submissions;
  const dirTicker = await one<{ ticker: string }>("select ticker from ticker_directory where cik = $1 order by length(ticker) limit 1", [pad(cik)]);
  const ticker = (s.tickers?.[0] ?? dirTicker?.ticker ?? pad(cik)).toUpperCase();
  const country = s.addresses?.business?.country ?? s.addresses?.business?.stateOrCountryDescription ?? null;
  const row = await one<{ id: number }>(
    `insert into companies (cik, ticker, name, exchange, sic, sic_description, country, state_of_incorporation, fiscal_year_end, website, filings_retrieved_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now())
     on conflict (cik) do update set ticker = excluded.ticker, name = excluded.name, exchange = excluded.exchange, sic = excluded.sic,
       sic_description = excluded.sic_description, country = excluded.country, state_of_incorporation = excluded.state_of_incorporation,
       fiscal_year_end = excluded.fiscal_year_end, website = excluded.website, filings_retrieved_at = now()
     returning id`,
    [pad(cik), ticker, s.name, s.exchanges?.[0] ?? null, s.sic || null, s.sicDescription || null, country, s.stateOfIncorporation || null, s.fiscalYearEnd || null, s.website || null],
  );
  const id = row!.id;
  const r = s.filings.recent;
  const rows: unknown[][] = [];
  for (let i = 0; i < r.accessionNumber.length; i++) {
    rows.push([
      r.accessionNumber[i],
      id,
      r.form[i],
      r.filingDate[i],
      r.reportDate[i] || null,
      r.primaryDocument[i] || null,
      r.primaryDocDescription[i] || null,
      r.items[i] || null,
      secFilingUrl(cik, r.accessionNumber[i], r.primaryDocument[i] || undefined),
    ]);
  }
  await tx((t) =>
    batchInsert(t, "filings", ["accession", "company_id", "form", "filing_date", "report_date", "primary_document", "description", "items", "url"], rows, "on conflict (accession) do nothing"),
  );
  return id;
}

type FactUnit = { start?: string; end: string; val: number; accn: string; fy?: number; fp?: string; form?: string; filed: string; frame?: string };
type CompanyFacts = { facts: Record<string, Record<string, { label?: string; units: Record<string, FactUnit[]> }>> };

/** Downloads XBRL companyfacts and stores the concepts mona maps (raw, unaltered). Returns row count. */
export async function syncCompanyFacts(companyId: number): Promise<number> {
  const c = await one<{ cik: string }>("select cik from companies where id = $1", [companyId]);
  if (!c) throw new Error(`Société ${companyId} inconnue`);
  const res = await httpGet("sec", `https://data.sec.gov/api/xbrl/companyfacts/CIK${pad(c.cik)}.json`, { headers: H(), timeoutMs: 45000 });
  const json = (await res.json()) as CompanyFacts;
  const wanted = new Set(ALL_CONCEPTS);
  const taxCount: Record<string, number> = {};
  const curCount: Record<string, number> = {};
  const rows: unknown[][] = [];
  let rejected = 0;
  for (const [taxo, concepts] of Object.entries(json.facts ?? {})) {
    for (const [concept, body] of Object.entries(concepts)) {
      if (!wanted.has(`${taxo}:${concept}`)) continue;
      for (const [unit, arr] of Object.entries(body.units)) {
        for (const f of arr) {
          // schema validation: numeric value, ISO dates, accession present
          if (typeof f.val !== "number" || !Number.isFinite(f.val) || !/^\d{4}-\d\d-\d\d$/.test(f.end) || !f.accn || !/^\d{4}-\d\d-\d\d$/.test(f.filed)) {
            rejected++;
            continue;
          }
          if (f.start && f.start > f.end) {
            rejected++;
            continue;
          }
          rows.push([companyId, taxo, concept, body.label ?? null, unit, f.val, f.start ?? null, f.end, f.fy ?? null, f.fp ?? null, f.form ?? null, f.accn, f.filed, f.frame ?? null]);
          if (taxo !== "dei") taxCount[taxo] = (taxCount[taxo] ?? 0) + 1;
          if (/^[A-Z]{3}$/.test(unit)) curCount[unit] = (curCount[unit] ?? 0) + 1;
        }
      }
    }
  }
  const taxonomy = Object.entries(taxCount).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const currency = Object.entries(curCount).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  await tx(async (t) => {
    await t.query("delete from facts where company_id = $1", [companyId]);
    await batchInsert(t, "facts", ["company_id", "taxonomy", "concept", "label", "unit", "value", "period_start", "period_end", "fy", "fp", "form", "accession", "filed", "frame"], rows);
    await t.query("update companies set taxonomy = $1, reporting_currency = $2, facts_retrieved_at = now() where id = $3", [taxonomy, currency, companyId]);
  });
  if (rejected) await recordCheck("fundamentals", c.cik, "schema", "warn", `${rejected} fait(s) XBRL rejeté(s) : valeur non numérique, date invalide ou période incohérente.`);
  return rows.length;
}

export async function searchDirectory(query: string, limit = 12) {
  const t = query.trim().toUpperCase();
  if (!t) return [];
  return q<{ ticker: string; cik: string; name: string; exchange: string | null; company_id: number | null }>(
    `select d.ticker, d.cik, d.name, d.exchange, c.id as company_id
     from ticker_directory d left join companies c on c.cik = d.cik
     where d.ticker = $1 or d.ticker like $2 or upper(d.name) like $3
     order by (d.ticker = $1) desc, (d.ticker like $2) desc, length(d.ticker), d.name
     limit $4`,
    [t, `${t}%`, `%${t}%`, limit],
  );
}

/** Resolve ticker → company id, loading profile + facts from SEC on first access or when stale. */
export async function ensureCompany(ticker: string, { refreshAfterHours = 24 } = {}): Promise<number | null> {
  await ensureTickerDirectory();
  const T = ticker.toUpperCase();
  let row = await one<{ id: number; cik: string; facts_retrieved_at: string | null }>("select id, cik, facts_retrieved_at from companies where ticker = $1", [T]);
  if (row?.cik.startsWith("LEI:")) {
    const { ensureEuCompany } = await import("./esef");
    return ensureEuCompany(row.cik.slice(4));
  }
  if (!row) {
    const dir = await one<{ cik: string }>("select cik from ticker_directory where ticker = $1", [T]);
    if (!dir) return null;
    row = await one<{ id: number; cik: string; facts_retrieved_at: string | null }>("select id, cik, facts_retrieved_at from companies where cik = $1", [dir.cik]);
    if (!row) {
      const id = await syncCompanyProfile(dir.cik);
      row = { id, cik: dir.cik, facts_retrieved_at: null };
    }
  }
  const stale = !row.facts_retrieved_at || Date.now() - Date.parse(row.facts_retrieved_at) > refreshAfterHours * 3600e3;
  if (stale) {
    try {
      if (row.facts_retrieved_at) await syncCompanyProfile(row.cik);
      await syncCompanyFacts(row.id);
    } catch (e) {
      // keep serving the last stored version if the refresh fails; the failure is visible in the Data Health center
      if (!row.facts_retrieved_at) throw e;
      await recordCheck("fundamentals", row.cik, "stale", "warn", `Actualisation SEC impossible : ${(e as Error).message}. Dernière version conservée.`);
    }
  }
  return row.id;
}
