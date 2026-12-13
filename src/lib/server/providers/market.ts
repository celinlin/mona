import "server-only";
import { q, one, tx, nowIso } from "../db";
import { crossCheck, outlierScore, validateObservation } from "@/lib/verification";
import { recordCheck } from "../verify/checks";
import { httpGet, ProviderError } from "./http";
import { provider } from "./registry";

export type Instrument = { symbol: string; name: string; category: "index" | "commodity" | "crypto" | "volatility" | "sector"; region?: string };

export const INSTRUMENTS: Instrument[] = [
  { symbol: "^GSPC", name: "S&P 500", category: "index", region: "US" },
  { symbol: "^IXIC", name: "Nasdaq Composite", category: "index", region: "US" },
  { symbol: "^DJI", name: "Dow Jones", category: "index", region: "US" },
  { symbol: "^FCHI", name: "CAC 40", category: "index", region: "Europe" },
  { symbol: "^STOXX50E", name: "Euro Stoxx 50", category: "index", region: "Europe" },
  { symbol: "^GDAXI", name: "DAX", category: "index", region: "Europe" },
  { symbol: "^FTSE", name: "FTSE 100", category: "index", region: "Europe" },
  { symbol: "^N225", name: "Nikkei 225", category: "index", region: "Asie" },
  { symbol: "^HSI", name: "Hang Seng", category: "index", region: "Asie" },
  { symbol: "^VIX", name: "VIX", category: "volatility", region: "US" },
  { symbol: "GC=F", name: "Or (future)", category: "commodity" },
  { symbol: "SI=F", name: "Argent (future)", category: "commodity" },
  { symbol: "BZ=F", name: "Brent (future)", category: "commodity" },
  { symbol: "CL=F", name: "WTI (future)", category: "commodity" },
  { symbol: "HG=F", name: "Cuivre (future)", category: "commodity" },
  { symbol: "NG=F", name: "Gaz naturel (future)", category: "commodity" },
  { symbol: "BTC-USD", name: "Bitcoin", category: "crypto" },
  { symbol: "ETH-USD", name: "Ether", category: "crypto" },
  { symbol: "SOL-USD", name: "Solana", category: "crypto" },
  { symbol: "XLK", name: "Technologie (ETF XLK)", category: "sector", region: "US" },
  { symbol: "XLF", name: "Finance (ETF XLF)", category: "sector", region: "US" },
  { symbol: "XLV", name: "Santé (ETF XLV)", category: "sector", region: "US" },
  { symbol: "XLE", name: "Énergie (ETF XLE)", category: "sector", region: "US" },
  { symbol: "XLY", name: "Conso. discrétionnaire (ETF XLY)", category: "sector", region: "US" },
  { symbol: "XLP", name: "Conso. de base (ETF XLP)", category: "sector", region: "US" },
  { symbol: "XLI", name: "Industrie (ETF XLI)", category: "sector", region: "US" },
  { symbol: "XLU", name: "Services publics (ETF XLU)", category: "sector", region: "US" },
  { symbol: "XLB", name: "Matériaux (ETF XLB)", category: "sector", region: "US" },
  { symbol: "XLRE", name: "Immobilier (ETF XLRE)", category: "sector", region: "US" },
  { symbol: "XLC", name: "Communication (ETF XLC)", category: "sector", region: "US" },
];

export type Quote = {
  symbol: string;
  provider: string;
  name: string;
  category: string;
  currency: string | null;
  value: number | null;
  prev_close: number | null;
  change: number | null;
  change_pct: number | null;
  as_of: string | null;
  retrieved_at: string;
  latency: string;
  latency_note: string | null;
  source_url: string | null;
  spark: [number, number][] | null;
  verification: string;
  verification_note: string | null;
};

type YChart = {
  chart: {
    result?: {
      meta: { currency?: string; regularMarketPrice?: number; regularMarketTime?: number; exchangeName?: string; instrumentType?: string; longName?: string; shortName?: string };
      timestamp?: number[];
      indicators: { quote: { close: (number | null)[] }[] };
    }[];
    error?: { description?: string } | null;
  };
};

/** Delayed quote + 3-month daily closes. Returns null when the provider is disabled. */
export async function fetchYahoo(symbol: string, range = "3mo") {
  if (!provider("yahoo").enabled()) return null;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=1d`;
  const res = await httpGet("yahoo", url, { headers: { "User-Agent": "Mozilla/5.0 (mona personal research)" } });
  const j = (await res.json()) as YChart;
  const r = j.chart.result?.[0];
  if (!r) throw new ProviderError("yahoo", j.chart.error?.description ?? `Aucune donnée pour ${symbol}`);
  const closes = r.indicators.quote[0]?.close ?? [];
  const ts = r.timestamp ?? [];
  const pts: [number, number][] = [];
  ts.forEach((t, i) => {
    const c = closes[i];
    if (c != null && Number.isFinite(c)) pts.push([t * 1000, c]);
  });
  const price = r.meta.regularMarketPrice ?? pts.at(-1)?.[1] ?? null;
  const marketTime = r.meta.regularMarketTime ? r.meta.regularMarketTime * 1000 : pts.at(-1)?.[0] ?? null;
  // previous close = last daily close strictly before the session of regularMarketTime
  let prev: number | null = null;
  if (marketTime) {
    const day = new Date(marketTime).toISOString().slice(0, 10);
    for (let i = pts.length - 1; i >= 0; i--) {
      if (new Date(pts[i][0]).toISOString().slice(0, 10) < day) {
        prev = pts[i][1];
        break;
      }
    }
  }
  return {
    price,
    prev,
    currency: r.meta.currency ?? null,
    asOf: marketTime ? new Date(marketTime).toISOString() : null,
    name: r.meta.longName ?? r.meta.shortName ?? symbol,
    exchange: r.meta.exchangeName ?? null,
    spark: pts,
    url: `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}`,
  };
}

// ------------------------- Official macro & FX (FRED, ECB) -------------------------

export type MacroDef = {
  cadence: "daily" | "monthly";
  id: string;
  provider: string; // "fred" | "ecb" | fallback label
  key: string; // FRED series id or ECB flow/key
  title: string;
  units: string;
  frequency: string;
  category: "rates" | "inflation" | "labour" | "fx";
  transform?: "yoy"; // computed deterministically from an index
  sourceUrl: string;
};

export const MACRO: MacroDef[] = [
  { id: "US10Y", provider: "fred", key: "DGS10", title: "États-Unis — taux à 10 ans", units: "%", cadence: "daily", frequency: "Quotidienne", category: "rates", sourceUrl: "https://fred.stlouisfed.org/series/DGS10" },
  { id: "US2Y", provider: "fred", key: "DGS2", title: "États-Unis — taux à 2 ans", units: "%", cadence: "daily", frequency: "Quotidienne", category: "rates", sourceUrl: "https://fred.stlouisfed.org/series/DGS2" },
  { id: "US3M", provider: "fred", key: "DGS3MO", title: "États-Unis — taux à 3 mois", units: "%", cadence: "daily", frequency: "Quotidienne", category: "rates", sourceUrl: "https://fred.stlouisfed.org/series/DGS3MO" },
  { id: "EFFR", provider: "fred", key: "DFF", title: "Fed — taux directeur (effectif)", units: "%", cadence: "daily", frequency: "Quotidienne", category: "rates", sourceUrl: "https://fred.stlouisfed.org/series/DFF" },
  { id: "ECBDFR", provider: "ecb", key: "FM/D.U2.EUR.4F.KR.DFR.LEV", title: "BCE — taux directeur (dépôt)", units: "%", cadence: "daily", frequency: "Quotidienne", category: "rates", sourceUrl: "https://data.ecb.europa.eu/data/datasets/FM/FM.D.U2.EUR.4F.KR.DFR.LEV" },
  { id: "EA10Y", provider: "ecb", key: "YC/B.U2.EUR.4F.G_N_A.SV_C_YM.SR_10Y", title: "Zone euro — taux à 10 ans (États notés AAA)", units: "%", cadence: "daily", frequency: "Quotidienne", category: "rates", sourceUrl: "https://data.ecb.europa.eu/data/datasets/YC" },
  { id: "EA2Y", provider: "ecb", key: "YC/B.U2.EUR.4F.G_N_A.SV_C_YM.SR_2Y", title: "Zone euro — taux à 2 ans (États notés AAA)", units: "%", cadence: "daily", frequency: "Quotidienne", category: "rates", sourceUrl: "https://data.ecb.europa.eu/data/datasets/YC" },
  { id: "USCPI", provider: "fred", key: "CPIAUCSL", title: "Inflation aux États-Unis (sur 1 an)", units: "%", cadence: "monthly", frequency: "Mensuelle", category: "inflation", transform: "yoy", sourceUrl: "https://fred.stlouisfed.org/series/CPIAUCSL" },
  { id: "USCORE", provider: "fred", key: "CPILFESL", title: "Inflation sous-jacente aux États-Unis (hors énergie et alimentation, sur 1 an)", units: "%", cadence: "monthly", frequency: "Mensuelle", category: "inflation", transform: "yoy", sourceUrl: "https://fred.stlouisfed.org/series/CPILFESL" },
  { id: "EAHICP", provider: "ecb", key: "ICP/M.U2.N.000000.4.ANR", title: "Inflation en zone euro (sur 1 an)", units: "%", cadence: "monthly", frequency: "Mensuelle", category: "inflation", sourceUrl: "https://data.ecb.europa.eu/data/datasets/ICP" },
  { id: "USUNRATE", provider: "fred", key: "UNRATE", title: "Taux de chômage aux États-Unis", units: "%", cadence: "monthly", frequency: "Mensuelle", category: "labour", sourceUrl: "https://fred.stlouisfed.org/series/UNRATE" },
  { id: "EURUSD", provider: "ecb", key: "EXR/D.USD.EUR.SP00.A", title: "Euro / dollar (EUR/USD)", units: "USD pour 1 EUR", cadence: "daily", frequency: "Quotidienne (≈16h CET)", category: "fx", sourceUrl: "https://data.ecb.europa.eu/data/datasets/EXR" },
  { id: "EURGBP", provider: "ecb", key: "EXR/D.GBP.EUR.SP00.A", title: "Euro / livre sterling (EUR/GBP)", units: "GBP pour 1 EUR", cadence: "daily", frequency: "Quotidienne (≈16h CET)", category: "fx", sourceUrl: "https://data.ecb.europa.eu/data/datasets/EXR" },
  { id: "EURJPY", provider: "ecb", key: "EXR/D.JPY.EUR.SP00.A", title: "Euro / yen (EUR/JPY)", units: "JPY pour 1 EUR", cadence: "daily", frequency: "Quotidienne (≈16h CET)", category: "fx", sourceUrl: "https://data.ecb.europa.eu/data/datasets/EXR" },
  { id: "EURCHF", provider: "ecb", key: "EXR/D.CHF.EUR.SP00.A", title: "Euro / franc suisse (EUR/CHF)", units: "CHF pour 1 EUR", cadence: "daily", frequency: "Quotidienne (≈16h CET)", category: "fx", sourceUrl: "https://data.ecb.europa.eu/data/datasets/EXR" },
  { id: "EURCNY", provider: "ecb", key: "EXR/D.CNY.EUR.SP00.A", title: "Euro / yuan (EUR/CNY)", units: "CNY pour 1 EUR", cadence: "daily", frequency: "Quotidienne (≈16h CET)", category: "fx", sourceUrl: "https://data.ecb.europa.eu/data/datasets/EXR" },
];

function since(years: number) {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() - years);
  return d.toISOString().slice(0, 10);
}

/**
 * Official fallbacks when FRED is unreachable (FRED refuses some cloud hosts):
 * BLS for CPI / unemployment, New York Fed for EFFR. Treasury yields fall back to
 * Yahoo's CBOE yield indices (non-official, flagged in the source label).
 */
const FALLBACK: Record<string, { label: string; url: string; fetch: (from: string) => Promise<[string, number][]> }> = {
  CPIAUCSL: { label: "BLS (CPI-U, non CVS)", url: "https://www.bls.gov/cpi/", fetch: () => fetchBls("CUUR0000SA0") },
  CPILFESL: { label: "BLS (CPI-U hors alimentation et énergie, non CVS)", url: "https://www.bls.gov/cpi/", fetch: () => fetchBls("CUUR0000SA0L1E") },
  UNRATE: { label: "BLS (CPS)", url: "https://www.bls.gov/cps/", fetch: () => fetchBls("LNS14000000") },
  DFF: { label: "Federal Reserve Bank of New York (EFFR)", url: "https://www.newyorkfed.org/markets/reference-rates/effr", fetch: () => fetchNyFed() },
  DGS10: { label: "Yahoo Finance ^TNX (indice CBOE, non officiel)", url: "https://finance.yahoo.com/quote/%5ETNX", fetch: () => fetchYahooYield("^TNX") },
  DGS3MO: { label: "Yahoo Finance ^IRX (indice CBOE, non officiel)", url: "https://finance.yahoo.com/quote/%5EIRX", fetch: () => fetchYahooYield("^IRX") },
};

async function fetchBls(series: string): Promise<[string, number][]> {
  const res = await httpGet("bls", `https://api.bls.gov/publicAPI/v1/timeseries/data/${series}`, { headers: { "User-Agent": "mona personal research" } });
  const j = (await res.json()) as { status: string; Results?: { series: { data: { year: string; period: string; value: string }[] }[] } };
  if (j.status !== "REQUEST_SUCCEEDED" || !j.Results) throw new Error("BLS indisponible (quota quotidien ?)");
  return j.Results.series[0].data
    .filter((d) => /^M(0[1-9]|1[0-2])$/.test(d.period))
    .map((d) => [`${d.year}-${d.period.slice(1)}-01`, Number(d.value)] as [string, number])
    .filter(([, v]) => Number.isFinite(v))
    .sort((a, b) => a[0].localeCompare(b[0]));
}

async function fetchNyFed(): Promise<[string, number][]> {
  const res = await httpGet("nyfed", "https://markets.newyorkfed.org/api/rates/unsecured/effr/last/250.json");
  const j = (await res.json()) as { refRates: { effectiveDate: string; percentRate: number }[] };
  return j.refRates.map((r) => [r.effectiveDate, r.percentRate] as [string, number]).sort((a, b) => a[0].localeCompare(b[0]));
}

async function fetchYahooYield(symbol: string): Promise<[string, number][]> {
  const q = await fetchYahoo(symbol, "1y");
  if (!q) throw new Error("fournisseur de cours désactivé");
  return q.spark.map(([t, v]) => [new Date(t).toISOString().slice(0, 10), +v.toFixed(3)] as [string, number]);
}

async function fetchFred(id: string, from: string): Promise<[string, number][]> {
  const res = await httpGet("fred", `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${from}`, { headers: { "User-Agent": "Mozilla/5.0 (mona personal research)" }, timeoutMs: 8000, retries: 0 });
  const text = await res.text();
  return text
    .split("\n")
    .slice(1)
    .map((l) => l.split(","))
    .filter(([d, v]) => d && v && v !== "." && v.trim() !== "")
    .map(([d, v]) => [d, Number(v)] as [string, number])
    .filter(([, v]) => Number.isFinite(v));
}

async function fetchEcb(key: string, from: string): Promise<[string, number][]> {
  const [flow, k] = key.split("/");
  const res = await httpGet("ecb", `https://data-api.ecb.europa.eu/service/data/${flow}/${k}?startPeriod=${from.slice(0, 7)}&format=csvdata`, { headers: { "User-Agent": "mona personal research" } });
  const lines = (await res.text()).trim().split("\n");
  const head = lines[0].split(",");
  const iT = head.indexOf("TIME_PERIOD");
  const iV = head.indexOf("OBS_VALUE");
  return lines
    .slice(1)
    .map((l) => l.split(","))
    .filter((c) => c[iV] !== "" && c[iV] !== undefined)
    .map((c) => [c[iT].length === 7 ? `${c[iT]}-01` : c[iT], Number(c[iV])] as [string, number])
    .filter(([, v]) => Number.isFinite(v));
}

/** YoY % from a monthly index, matched on calendar month (no interpolation). */
export function yoyFromIndex(obs: [string, number][]): [string, number][] {
  const m = new Map(obs.map(([d, v]) => [d.slice(0, 7), v]));
  const out: [string, number][] = [];
  for (const [d, v] of obs) {
    const y = `${Number(d.slice(0, 4)) - 1}${d.slice(4, 7)}`;
    const p = m.get(y);
    if (p) out.push([d, +(100 * (v / p - 1)).toFixed(3)]);
  }
  return out;
}


export async function syncMarketQuotes(): Promise<{ ok: number; errors: string[]; rejected: number }> {
  const errors: string[] = [];
  let ok = 0;
  let rejected = 0;
  if (!provider("yahoo").enabled()) return { ok, rejected, errors: ["Fournisseur de cours désactivé (MONA_DISABLE_YAHOO=1) — configurez un fournisseur sous licence."] };
  const one_ = async (inst: Instrument) => {
    try {
      const qt = await fetchYahoo(inst.symbol);
      if (!qt || qt.price == null) throw new Error("cours indisponible");
      const issues = validateObservation({ value: qt.price, observedAt: qt.asOf, retrievedAt: nowIso(), currency: qt.currency });
      if (issues.some((i) => i.severity === "fail")) {
        rejected++;
        await recordCheck("market", inst.symbol, issues[0].check, "fail", `Cotation rejetée : ${issues.map((i) => i.message).join(" ; ")}`);
        return; // the last valid value stays in place with its real date
      }
      const hist = qt.spark.map((p) => p[1]).slice(0, -1);
      const out = outlierScore(hist, qt.price);
      const verification = "secondary";
      let note: string | null = "Source unique non officielle (Yahoo Finance, différé)";
      if (out.isOutlier) {
        note = `Variation atypique (score robuste ${out.z?.toFixed(1)}) — à examiner, non supprimée`;
        await recordCheck("market", inst.symbol, "outlier", "warn", note, { z: out.z, price: qt.price });
      }
      const change = qt.prev != null ? qt.price - qt.prev : null;
      await q(
        `insert into market_quotes (symbol, provider, name, category, currency, value, prev_close, change, change_pct, as_of, retrieved_at, latency, latency_note, source_url, spark, verification, verification_note)
         values ($1,'yahoo',$2,$3,$4,$5,$6,$7,$8,$9,now(),'delayed',$10,$11,$12::jsonb,$13,$14)
         on conflict (symbol) do update set value = excluded.value, prev_close = excluded.prev_close, change = excluded.change, change_pct = excluded.change_pct,
           as_of = excluded.as_of, retrieved_at = excluded.retrieved_at, latency_note = excluded.latency_note, source_url = excluded.source_url, spark = excluded.spark,
           currency = excluded.currency, verification = excluded.verification, verification_note = excluded.verification_note`,
        [
          inst.symbol,
          inst.name,
          inst.category,
          qt.currency,
          qt.price,
          qt.prev,
          change,
          change != null && qt.prev ? change / qt.prev : null,
          qt.asOf,
          inst.category === "crypto" ? "Cotation continue, différée de quelques minutes" : "Différé (≈15–20 min selon la place) ou clôture",
          qt.url,
          JSON.stringify(qt.spark.slice(-66)),
          verification,
          note,
        ],
      );
      ok++;
    } catch (e) {
      errors.push(`${inst.name} : ${(e as Error).message}`);
    }
  };
  for (let i = 0; i < INSTRUMENTS.length; i += 6) await Promise.all(INSTRUMENTS.slice(i, i + 6).map(one_));
  return { ok, errors, rejected };
}

export async function syncMacro(): Promise<{ ok: number; errors: string[]; rejected: number }> {
  const errors: string[] = [];
  let ok = 0;
  let rejected = 0;
  await Promise.all(
    MACRO.map(async (m) => {
      try {
        const from = since(m.transform === "yoy" ? 4 : m.category === "fx" ? 2 : 3);
        let providerName: string = m.provider;
        let sourceUrl = m.sourceUrl;
        let verification = "primary";
        let note: string | null = null;
        let obs: [string, number][];
        if (m.provider === "fred") {
          try {
            obs = await fetchFred(m.key, from);
          } catch (e) {
            const fb = FALLBACK[m.key];
            if (!fb) throw e;
            obs = await fb.fetch(from);
            providerName = fb.label;
            sourceUrl = fb.url;
            if (fb.label.includes("non officiel")) {
              verification = "secondary";
              note = "FRED inaccessible : relais non officiel";
            } else note = "FRED inaccessible : source officielle de relais";
          }
        } else obs = await fetchEcb(m.key, from);
        if (m.transform === "yoy") obs = yoyFromIndex(obs);
        const valid = obs.filter(([d, v]) => /^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(v) && Date.parse(d) <= Date.now() + 36 * 3600e3);
        rejected += obs.length - valid.length;
        if (!valid.length) throw new Error("aucune observation valide");
        await tx(async (t) => {
          await t.query(
            `insert into macro_series (series_id, provider, title, units, frequency, category, source_url, transform, retrieved_at, verification, verification_note)
             values ($1,$2,$3,$4,$5,$6,$7,$8, now(), $9, $10)
             on conflict (series_id) do update set provider = excluded.provider, source_url = excluded.source_url, retrieved_at = now(),
               title = excluded.title, units = excluded.units, verification = excluded.verification, verification_note = excluded.verification_note`,
            [m.id, providerName, m.title, m.units, m.frequency, m.category, sourceUrl, m.transform ?? null, verification, note],
          );
          const recent = valid.slice(-800);
          const per = 1000;
          for (let i = 0; i < recent.length; i += per) {
            const chunk = recent.slice(i, i + per);
            const vals = chunk.map((_, k) => `($1, $${2 * k + 2}, $${2 * k + 3})`).join(",");
            await t.query(`insert into macro_observations (series_id, date, value) values ${vals} on conflict (series_id, date) do update set value = excluded.value`, [m.id, ...chunk.flat()]);
          }
        });
        ok++;
      } catch (e) {
        errors.push(`${m.title} : ${(e as Error).message}`);
      }
    }),
  );
  await crossChecks();
  return { ok, errors, rejected };
}

/**
 * Cross-source verification where two independent sources exist for the same quantity.
 * Divergences are recorded and shown, never silently resolved.
 */
export async function crossChecks() {
  const pairs: { series: string; symbol: string; tolerance?: number; absTolerance?: number; note: string }[] = [
    { series: "EURUSD", symbol: "EURUSD=X", tolerance: 0.006, note: "taux de référence BCE (≈16h CET) vs cotation de marché à la même date" },
    { series: "US10Y", symbol: "^TNX", absTolerance: 0.06, note: "rendement Trésor US (FRED) vs indice CBOE ^TNX" },
  ];
  for (const p of pairs) {
    try {
      const qt = await fetchYahoo(p.symbol, "1mo");
      if (!qt || !qt.spark.length) continue;
      const days = new Map(qt.spark.map(([t, v]) => [new Date(t).toISOString().slice(0, 10), v]));
      const obs = await q<{ date: string; value: number }>("select date, value from macro_observations where series_id = $1 order by date desc limit 10", [p.series]);
      const match = obs.find((o) => days.has(o.date));
      const series = await one<{ provider: string }>("select provider from macro_series where series_id = $1", [p.series]);
      if (!match || !series) continue;
      const r = crossCheck(
        { value: match.value, source: series.provider === "fred" ? "FRED" : series.provider === "ecb" ? "BCE" : series.provider, at: match.date },
        { value: days.get(match.date)!, source: `Yahoo ${p.symbol}`, at: match.date },
        { tolerance: p.tolerance, absTolerance: p.absTolerance, methodNote: p.note },
      );
      // a relay source cannot cross-check itself
      if (series.provider.includes(p.symbol)) continue;
      await q("update macro_series set verification = $1, verification_note = $2 where series_id = $3 and verification in ('primary','cross_checked','conflicting')", [
        r.status,
        r.message,
        p.series,
      ]);
      await recordCheck("macro", p.series, "cross_source", r.status === "cross_checked" ? "pass" : "warn", r.message, { diff: r.diff });
    } catch {
      /* a failed cross-check leaves the primary status unchanged */
    }
  }
}

export async function getQuotes(): Promise<Quote[]> {
  return q<Quote>("select * from market_quotes");
}

export type MacroLatest = MacroDef & {
  value: number | null;
  date: string | null;
  prev: number | null;
  prevDate: string | null;
  retrievedAt: string | null;
  history: [string, number][];
  verification: string;
  verificationNote: string | null;
};

export async function getMacro(): Promise<MacroLatest[]> {
  const series = await q<{ series_id: string; retrieved_at: string; provider: string; source_url: string; verification: string; verification_note: string | null }>(
    "select series_id, retrieved_at, provider, source_url, verification, verification_note from macro_series",
  );
  const obs = await q<{ series_id: string; date: string; value: number }>(
    `select series_id, date, value from (select series_id, date, value, row_number() over (partition by series_id order by date desc) rn from macro_observations) x
     where rn <= 400 order by series_id, date`,
  );
  const bySeries = new Map<string, [string, number][]>();
  for (const o of obs) (bySeries.get(o.series_id) ?? bySeries.set(o.series_id, []).get(o.series_id)!).push([o.date, o.value]);
  return MACRO.map((m) => {
    const s = series.find((x) => x.series_id === m.id);
    const h = bySeries.get(m.id) ?? [];
    const last = h[h.length - 1];
    const prev = h[h.length - 2];
    return {
      ...m,
      provider: s?.provider ?? m.provider,
      sourceUrl: s?.source_url ?? m.sourceUrl,
      value: last?.[1] ?? null,
      date: last?.[0] ?? null,
      prev: prev?.[1] ?? null,
      prevDate: prev?.[0] ?? null,
      retrievedAt: s?.retrieved_at ?? null,
      history: h,
      verification: s ? s.verification : "unavailable",
      verificationNote: s?.verification_note ?? null,
    };
  });
}

/** ECB reference rate (currency units per 1 EUR) on or before a date — used for explicit FX conversions. */
export async function ecbRate(currency: string, onOrBefore?: string): Promise<{ rate: number; date: string } | null> {
  if (currency === "EUR") return { rate: 1, date: onOrBefore ?? "" };
  const row = await one<{ date: string; value: number }>(
    "select date, value from macro_observations where series_id = $1 and date <= $2 order by date desc limit 1",
    [`EUR${currency}`, onOrBefore ?? "9999-12-31"],
  );
  return row ? { rate: row.value, date: row.date } : null;
}
