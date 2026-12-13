import "server-only";
import { one, q, tx } from "../db";
import { httpGet } from "./http";
import { batchInsert } from "./sec";
import { ALL_CONCEPTS } from "../fundamentals/concepts";
import { recordCheck } from "../verify/checks";
import { parseXbrlJson } from "./esef-parse";

/**
 * European listed companies — annual reports in the ESEF format (mandatory XBRL tagging of IFRS consolidated
 * statements for issuers listed on EU/EEA regulated markets, plus UK filings), read from the public registry run by
 * XBRL International (filings.xbrl.org). Values are stored exactly as tagged by the issuer; nothing is estimated.
 * Coverage limits are shown to the user: Germany and Switzerland are not in the registry, reports appear weeks or
 * months after publication, and only annual figures exist (no quarters).
 */
const BASE = "https://filings.xbrl.org";
const UA = { "User-Agent": "mona-research (personal non-commercial research)", Accept: "application/vnd.api+json, application/json" };
export const LEI_RE = /^[A-Z0-9]{18}[0-9]{2}$/;
export const esefViewerUrl = (viewer: string | null | undefined, fxo: string) => (viewer ? `${BASE}${viewer}` : `${BASE}/filing/${encodeURIComponent(fxo)}`);

type ApiFiling = {
  id: string;
  attributes: { fxo_id: string; period_end: string; country: string; date_added?: string; published?: string | null; error_count?: number | null; json_url?: string | null; viewer_url?: string | null };
  relationships?: { entity?: { data?: { id: string } } };
};
type ApiPage = { data: ApiFiling[]; included?: { type: string; id: string; attributes: { identifier: string; name: string } }[]; links?: { next?: string | null } };

const leiOf = (fxo: string) => fxo.split("-")[0].toUpperCase();

/**
 * Directory of issuers present in the registry (≈ 28 000 reports, 500 per page). The registry is slow, so the sync is
 * resumable: every page is saved as soon as it is read, and a run stops at its time budget and returns the next page.
 */
export async function syncEuDirectory({ startPage = 1, budgetMs = 10 * 60e3, onPage }: { startPage?: number; budgetMs?: number; onPage?: (next: number) => Promise<void> } = {}): Promise<{ items: number; nextPage: number | null }> {
  const t0 = Date.now();
  let items = 0;
  for (let page = startPage; page <= 400; page++) {
    if (Date.now() - t0 > budgetMs) return { items, nextPage: page };
    const url =
      `${BASE}/api/filings?include=entity&page%5Bsize%5D=500&page%5Bnumber%5D=${page}` +
      `&fields%5Bfiling%5D=fxo_id,period_end,country,entity&fields%5Bentity%5D=name,identifier`;
    const res = await httpGet("esef", url, { headers: UA, timeoutMs: 90000, retries: 3 });
    const json = (await res.json()) as ApiPage;
    const names = new Map((json.included ?? []).filter((e) => e.type === "entity").map((e) => [e.id, e.attributes]));
    const issuers = new Map<string, { name: string; country: string; latest: string; n: number }>();
    for (const f of json.data ?? []) {
      const a = f.attributes;
      if (!a?.fxo_id || !/^\d{4}-\d\d-\d\d$/.test(a.period_end ?? "")) continue;
      const ent = names.get(f.relationships?.entity?.data?.id ?? "");
      const lei = (ent?.identifier ?? leiOf(a.fxo_id)).toUpperCase();
      if (!LEI_RE.test(lei)) continue;
      const cur = issuers.get(lei);
      if (!cur) issuers.set(lei, { name: (ent?.name ?? lei).trim(), country: a.country, latest: a.period_end, n: 1 });
      else {
        cur.n++;
        if (a.period_end >= cur.latest) Object.assign(cur, { latest: a.period_end, country: a.country, name: ent?.name?.trim() || cur.name });
      }
    }
    if (issuers.size) {
      const rows = [...issuers].map(([lei, v]) => [lei, v.name, v.country, v.latest, v.n]);
      await tx((t) =>
        batchInsert(
          t,
          "eu_issuers",
          ["lei", "name", "country", "latest_period", "filings_count"],
          rows,
          `on conflict (lei) do update set
             name = case when excluded.latest_period >= eu_issuers.latest_period then excluded.name else eu_issuers.name end,
             country = case when excluded.latest_period >= eu_issuers.latest_period then excluded.country else eu_issuers.country end,
             latest_period = greatest(eu_issuers.latest_period, excluded.latest_period),
             filings_count = greatest(eu_issuers.filings_count, excluded.filings_count), updated_at = now()`,
        ),
      );
      items += rows.length;
    }
    if (!json.links?.next || !json.data?.length) return { items, nextPage: null };
    await onPage?.(page + 1);
  }
  return { items, nextPage: null };
}

export type EuIssuer = { lei: string; name: string; country: string | null; ticker: string | null; exchange: string | null; latest_period: string | null };

export async function searchEuIssuers(query: string, limit = 8) {
  const t = query.trim();
  if (!t) return [];
  const up = t.toUpperCase();
  return q<EuIssuer & { company_id: number | null }>(
    `select e.lei, e.name, e.country, e.ticker, e.exchange, e.latest_period::text, c.id as company_id
     from eu_issuers e left join companies c on c.cik = 'LEI:' || e.lei
     where e.lei = $1 or upper(e.ticker) = $1 or upper(e.ticker) like $2 or upper(e.name) like $3
     order by (e.lei = $1 or upper(e.ticker) = $1) desc, (upper(e.name) like $2) desc, e.latest_period desc nulls last, e.name
     limit $4`,
    [up, `${up.replace(/[\\%_]/g, "")}%`, `%${up.replace(/[\\%_]/g, "")}%`, limit],
  );
}

// ─────────────────────────── listing symbol (for quotes and a readable URL) ───────────────────────────
/** Yahoo exchange codes of each country's main regulated market(s). */
const HOME: Record<string, string[]> = {
  FR: ["PAR"], NL: ["AMS"], BE: ["BRU"], PT: ["LIS"], IE: ["ISE"], IT: ["MIL"], ES: ["MCE"], FI: ["HEL"], SE: ["STO"],
  DK: ["CPH"], NO: ["OSL"], GB: ["LSE"], AT: ["VIE"], PL: ["WSE"], GR: ["ATH"], LU: ["LUX", "PAR", "AMS", "BRU"],
  EE: ["TAL"], LV: ["RIS"], LT: ["LIT"], IS: ["ICE"], CZ: ["PRA"], HU: ["BUD"], SI: ["LJU"], HR: ["ZAG"], RO: ["BVB"], BG: ["BUL"], CY: ["CYS"], MT: ["MLT"],
};
export const EXCHANGE_LABEL: Record<string, string> = {
  PAR: "Euronext Paris", AMS: "Euronext Amsterdam", BRU: "Euronext Bruxelles", LIS: "Euronext Lisbonne", ISE: "Euronext Dublin", MIL: "Euronext Milan",
  OSL: "Euronext Oslo", MCE: "Bourse de Madrid", HEL: "Nasdaq Helsinki", STO: "Nasdaq Stockholm", CPH: "Nasdaq Copenhague", LSE: "London Stock Exchange",
  VIE: "Bourse de Vienne", WSE: "Bourse de Varsovie", ATH: "Bourse d'Athènes", LUX: "Bourse de Luxembourg", TAL: "Nasdaq Tallinn", RIS: "Nasdaq Riga",
  LIT: "Nasdaq Vilnius", ICE: "Nasdaq Islande", PRA: "Bourse de Prague", BUD: "Bourse de Budapest",
};

const LEGAL = /\b(S\.?A\.?|SE|S\.?P\.?A\.?|N\.?V\.?|AB|ASA|A\/S|OYJ|PLC|AG|SPA|SOCIETE ANONYME|SOCIETAS EUROPAEA|\(PUBL\)|PUBL|HOLDING|GROUP|GROUPE|LIMITED|LTD)\b\.?/gi;
export function nameVariants(name: string): string[] {
  const n = name.replace(/\s+/g, " ").trim();
  const core = n.replace(LEGAL, " ").replace(/[,.]/g, " ").replace(/\s+/g, " ").trim();
  const first = core.split(" ")[0];
  return [...new Set([n, core, first.length >= 3 ? first : ""].filter(Boolean))];
}

async function yahooSearch(term: string) {
  const res = await httpGet("yahoo", `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(term)}&quotesCount=10&newsCount=0&listsCount=0`, {
    headers: { "User-Agent": "Mozilla/5.0 (mona personal research)" },
    retries: 1,
  });
  const j = (await res.json()) as { quotes?: { symbol?: string; exchange?: string; quoteType?: string; longname?: string; shortname?: string }[] };
  return (j.quotes ?? []).filter((x) => x.quoteType === "EQUITY" && x.symbol && x.exchange);
}

/** Finds the issuer's listing on its home market. Only an exact home-exchange equity match is accepted. */
export async function resolveListing(lei: string, name: string, country: string | null): Promise<{ symbol: string; exchange: string } | null> {
  // home market first; issuers of a Euronext country are often listed on another Euronext market (Airbus: NL → Paris)
  const EURONEXT = ["PAR", "AMS", "BRU", "LIS", "ISE", "MIL", "OSL"];
  const base = HOME[country ?? ""] ?? [];
  const home = base.some((x) => EURONEXT.includes(x)) ? [...new Set([...base, ...EURONEXT])] : base;
  if (!home.length) return null;
  const pick = (quotes: Awaited<ReturnType<typeof yahooSearch>>) => {
    for (const ex of home) {
      const m = quotes.find((x) => x.exchange === ex);
      if (m) return { symbol: m.symbol!.toUpperCase(), exchange: ex };
    }
    return null;
  };
  // a network/quota failure must not be remembered as "no listing": it is reported to the caller, which retries later
  let answered = 0;
  let lastErr: unknown = null;
  const search = async (term: string) => {
    try {
      const r = await yahooSearch(term);
      answered++;
      return r;
    } catch (e) {
      lastErr = e;
      return [];
    }
  };
  for (const v of nameVariants(name)) {
    const hit = pick(await search(v));
    if (hit) return hit;
  }
  // fallback: the issuer's own ISINs (GLEIF), home-country codes first — bonds simply return no equity
  try {
    const res = await httpGet("gleif", `https://api.gleif.org/api/v1/lei-records/${lei}/isins?page%5Bsize%5D=100`, { headers: { Accept: "application/vnd.api+json" }, retries: 1 });
    const j = (await res.json()) as { data?: { attributes: { isin: string } }[] };
    const isins = (j.data ?? []).map((d) => d.attributes.isin).filter((i) => i.startsWith(country ?? "??")).slice(0, 4);
    for (const isin of isins) {
      const hit = pick(await search(isin));
      if (hit) return hit;
    }
  } catch {
    /* GLEIF unavailable: the name searches above remain the answer */
  }
  if (!answered && lastErr) throw lastErr;
  return null;
}

// ─────────────────────────── one issuer: reports → raw facts ───────────────────────────
async function listFilings(lei: string): Promise<ApiFiling[]> {
  const url =
    `${BASE}/api/filings?filter%5Bentity.identifier%5D=${lei}&sort=-period_end&page%5Bsize%5D=40` +
    `&fields%5Bfiling%5D=fxo_id,period_end,country,date_added,published,error_count,json_url,viewer_url`;
  const res = await httpGet("esef", url, { headers: UA, timeoutMs: 30000, retries: 3 });
  const j = (await res.json()) as ApiPage;
  return (j.data ?? []).filter((f) => f.attributes?.json_url && /^\d{4}-\d\d-\d\d$/.test(f.attributes.period_end));
}

/** One report per fiscal year: the most recently added version (corrections replace earlier ones), then fewest errors. */
export function pickReports(filings: ApiFiling["attributes"][], max = 3): ApiFiling["attributes"][] {
  const byYear = new Map<string, ApiFiling["attributes"]>();
  for (const f of filings) {
    const cur = byYear.get(f.period_end);
    const score = (x: ApiFiling["attributes"]) => `${x.date_added ?? ""}|${String(999 - Math.min(999, x.error_count ?? 0)).padStart(3, "0")}`;
    if (!cur || score(f) > score(cur)) byYear.set(f.period_end, f);
  }
  const years = [...byYear.values()].sort((a, b) => b.period_end.localeCompare(a.period_end));
  // each annual report also carries the previous year: every other year gives the longest history for the fewest downloads
  return years.filter((_, i) => i % 2 === 0).slice(0, max);
}

const isoDate = (s: string | null | undefined) => (s && /^\d{4}-\d\d-\d\d/.test(s) ? s.slice(0, 10) : null);

/**
 * Loads (or refreshes) an issuer. Reports already stored are never downloaded twice; a time budget keeps the request
 * under the serverless limit — the remaining years are fetched on the next visit.
 */
export async function ensureEuCompany(lei: string, { refreshAfterHours = 24 * 7, budgetMs = 40000 } = {}): Promise<number | null> {
  const L = lei.toUpperCase();
  if (!LEI_RE.test(L)) return null;
  const t0 = Date.now();
  const cik = `LEI:${L}`;
  let row = await one<{ id: number; facts_retrieved_at: string | null; filings_retrieved_at: string | null; ticker: string }>(
    "select id, facts_retrieved_at, filings_retrieved_at, ticker from companies where cik = $1",
    [cik],
  );
  // filings_retrieved_at is set only once every selected report is stored, so an interrupted load resumes next visit
  const fresh = row?.filings_retrieved_at && Date.now() - Date.parse(row.filings_retrieved_at) < refreshAfterHours * 3600e3;
  if (row && fresh) return row.id;
  const dir = await one<EuIssuer & { ticker_checked_at: string | null }>("select lei, name, country, ticker, exchange, latest_period::text, ticker_checked_at from eu_issuers where lei = $1", [L]);
  let filings: ApiFiling[];
  try {
    filings = await listFilings(L);
  } catch (e) {
    if (row?.facts_retrieved_at) {
      await recordCheck("fundamentals", cik, "stale", "warn", `Registre ESEF injoignable : ${(e as Error).message}. Dernière version conservée.`);
      return row.id;
    }
    throw e;
  }
  if (!filings.length) return row?.id ?? null;
  const latest = filings[0].attributes;
  const name = dir?.name ?? L;
  const country = latest.country ?? dir?.country ?? null;

  // listing symbol: looked up once a month at most
  let ticker = dir?.ticker ?? null;
  let exchange = dir?.exchange ?? null;
  // listing symbol: re-checked monthly once found, daily while not found, and at the next visit after a failure
  const recheckDays = dir?.ticker ? 30 : 1;
  if (!dir?.ticker_checked_at || Date.now() - Date.parse(dir.ticker_checked_at) > recheckDays * 86400e3) {
    let hit: Awaited<ReturnType<typeof resolveListing>> | undefined;
    try {
      hit = await resolveListing(L, name, country);
    } catch (e) {
      await recordCheck("fundamentals", cik, "stale", "warn", `Recherche de la cotation impossible : ${(e as Error).message}. Nouvel essai à la prochaine visite.`);
    }
    if (hit) [ticker, exchange] = [hit.symbol, hit.exchange];
    if (hit !== undefined) await q(
      `insert into eu_issuers (lei, name, country, ticker, exchange, latest_period, filings_count, ticker_checked_at) values ($1,$2,$3,$4,$5,$6,$7, now())
       on conflict (lei) do update set ticker = excluded.ticker, exchange = excluded.exchange, ticker_checked_at = now()`,
      [L, name, country, ticker, exchange, latest.period_end, filings.length],
    );
  }
  const fye = latest.period_end.slice(5, 7) + latest.period_end.slice(8, 10);
  const up = await one<{ id: number }>(
    `insert into companies (cik, ticker, name, exchange, country, fiscal_year_end, source, lei)
     values ($1,$2,$3,$4,$5,$6,'esef',$7)
     on conflict (cik) do update set ticker = excluded.ticker, name = excluded.name, exchange = excluded.exchange, country = excluded.country,
       fiscal_year_end = excluded.fiscal_year_end, source = 'esef', lei = excluded.lei
     returning id`,
    [cik, ticker ?? L, name, exchange ? EXCHANGE_LABEL[exchange] ?? exchange : null, country, fye, L],
  );
  const id = up!.id;
  row = { id, facts_retrieved_at: row?.facts_retrieved_at ?? null, filings_retrieved_at: null, ticker: ticker ?? L };

  // every report version is listed (provenance), facts come from the chosen ones
  await tx((t) =>
    batchInsert(
      t,
      "filings",
      ["accession", "company_id", "form", "filing_date", "report_date", "description", "url"],
      filings.map((f) => [f.attributes.fxo_id, id, "ESEF", isoDate(f.attributes.published) ?? isoDate(f.attributes.date_added) ?? f.attributes.period_end, f.attributes.period_end, "Rapport financier annuel (ESEF)", esefViewerUrl(f.attributes.viewer_url, f.attributes.fxo_id)]),
      "on conflict (accession) do update set url = excluded.url, filing_date = excluded.filing_date",
    ),
  );
  const have = new Set((await q<{ accession: string }>("select distinct accession from facts where company_id = $1", [id])).map((r) => r.accession));
  const wanted = new Set(ALL_CONCEPTS.filter((c) => c.startsWith("ifrs-full:")));
  let rejected = 0;
  let pending = 0;
  const errors: string[] = [];
  const picked = pickReports(filings.map((x) => x.attributes));
  for (const f of picked) {
    if (have.has(f.fxo_id)) continue;
    if (Date.now() - t0 > budgetMs) {
      pending++;
      continue;
    }
    try {
      const res = await httpGet("esef", `${BASE}${f.json_url}`, { headers: UA, timeoutMs: Math.max(10000, budgetMs - (Date.now() - t0) + 10000), retries: 1 });
      const parsed = parseXbrlJson(await res.json(), L, wanted);
      rejected += parsed.rejected;
      const filed = isoDate(f.published) ?? isoDate(f.date_added) ?? f.period_end;
      const rows = parsed.facts.map((x) => [id, x.taxonomy, x.concept, null, x.unit, x.value, x.periodStart, x.periodEnd, null, "FY", "ESEF", f.fxo_id, filed, null]);
      const cur: Record<string, number> = {};
      for (const x of parsed.facts) if (/^[A-Z]{3}$/.test(x.unit)) cur[x.unit] = (cur[x.unit] ?? 0) + 1;
      const currency = Object.entries(cur).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      await tx(async (t) => {
        await t.query("delete from facts where company_id = $1 and accession = $2", [id, f.fxo_id]);
        await batchInsert(t, "facts", ["company_id", "taxonomy", "concept", "label", "unit", "value", "period_start", "period_end", "fy", "fp", "form", "accession", "filed", "frame"], rows);
        // the most recent report sets the reporting currency
        const latestReport = f.fxo_id === picked[0]?.fxo_id;
        await t.query(
          "update companies set taxonomy = 'ifrs-full', reporting_currency = case when $1 or reporting_currency is null then coalesce($2, reporting_currency) else reporting_currency end, facts_retrieved_at = now() where id = $3",
          [latestReport, currency, id],
        );
      });
      row.facts_retrieved_at = new Date().toISOString();
    } catch (e) {
      errors.push(`${f.period_end} : ${(e as Error).message}`);
    }
  }
  // reports skipped for time are fetched at the next visit; a failed report is retried 6 hours later, not on every visit
  if (!pending) {
    const retryInH = errors.length ? Math.min(6, refreshAfterHours) : refreshAfterHours;
    await q("update companies set filings_retrieved_at = now() - ($1 || ' hours')::interval where id = $2", [String(refreshAfterHours - retryInH), id]);
  }
  if (rejected) await recordCheck("fundamentals", cik, "schema", "warn", `${rejected} fait(s) ESEF rejeté(s) : valeur non numérique ou période invalide.`);
  if (errors.length) await recordCheck("fundamentals", cik, "stale", "warn", `Rapport(s) ESEF non chargé(s) : ${errors.join(" · ").slice(0, 400)}`);
  if (!row.facts_retrieved_at && errors.length) throw new Error(errors[0]);
  return id;
}

/** Resolves a URL parameter (listing symbol, LEI) to an ESEF issuer's LEI, or null. */
export async function euLeiFor(param: string): Promise<string | null> {
  const P = param.toUpperCase();
  if (LEI_RE.test(P)) return P;
  const c = await one<{ lei: string }>("select lei from companies where ticker = $1 and source = 'esef' and lei is not null limit 1", [P]);
  if (c) return c.lei;
  const e = await one<{ lei: string }>("select lei from eu_issuers where upper(ticker) = $1 order by latest_period desc nulls last limit 1", [P]);
  return e?.lei ?? null;
}
