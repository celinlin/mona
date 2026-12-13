import "server-only";
import { one, q } from "../db";
import { staleness } from "@/lib/verification";
import { recordCheck } from "./checks";
import { MACRO } from "../providers/market";

/** Retention (days) for operational tables — keeps the free database tier within quota. */
export const RETENTION = { raw_ingest: 30, data_checks: 90, sync_runs: 90, provider_usage: 180, news_articles: 120 };

/** Daily data-quality job: freshness, provenance coverage, retention. */
export async function runDataQuality() {
  let flagged = 0;
  // market quotes: stale when the observation is older than 4 days (weekends included); crypto 1 day
  const quotes = await q<{ symbol: string; category: string; as_of: string | null; verification: string }>("select symbol, category, as_of, verification from market_quotes");
  for (const m of quotes) {
    const limitDays = m.category === "crypto" ? 1 : 4;
    const old = !m.as_of || Date.now() - Date.parse(m.as_of) > limitDays * 86400e3;
    if (old && m.verification !== "stale") {
      await q("update market_quotes set verification = 'stale', verification_note = $1 where symbol = $2", [`Dernière cotation valide : ${m.as_of?.slice(0, 10) ?? "inconnue"} — actualisation en échec`, m.symbol]);
      await recordCheck("market", m.symbol, "stale", "warn", "Cotation non actualisée depuis plus de " + limitDays + " jour(s)");
      flagged++;
    }
  }
  // macro series: cadence-aware staleness
  for (const m of MACRO) {
    const last = await one<{ date: string }>("select max(date)::text as date from macro_observations where series_id = $1", [m.id]);
    const s = staleness(last?.date ?? null, m.cadence);
    if (s.stale) {
      await q("update macro_series set verification = 'stale', verification_note = $1 where series_id = $2", [
        `Dernière observation publiée par la source : ${last?.date ?? "aucune"}`,
        m.id,
      ]);
      flagged++;
    }
  }
  // retention
  for (const [table, days] of Object.entries(RETENTION)) {
    const col = table === "provider_usage" ? "day" : table === "sync_runs" ? "started_at" : table === "news_articles" ? "fetched_at" : table === "raw_ingest" ? "fetched_at" : "created_at";
    await q(`delete from ${table} where ${col} < now() - ($1 || ' days')::interval`, [String(days)]);
  }
  return { status: "ok" as const, message: `${flagged} série(s) signalée(s) obsolète(s)`, items: flagged };
}

export type HealthStats = {
  provenance: { label: string; total: number; withSource: number }[];
  coverage: { label: string; value: number }[];
  checks: { status: string; n: number }[];
  recentIssues: { domain: string; subject: string; check_type: string; status: string; message: string; created_at: string }[];
  usage: { provider: string; day: string; calls: number; errors: number }[];
  dbBytes: number | null;
  documentsBytes: number | null;
};

export async function healthStats(): Promise<HealthStats> {
  const pct = async (label: string, sql: string) => ({ label, ...((await one<{ total: number; withSource: number }>(sql)) ?? { total: 0, withSource: 0 }) });
  const provenance = await Promise.all([
    pct("Faits XBRL (accession SEC)", `select count(*)::int total, count(*) filter (where accession is not null and filed is not null)::int "withSource" from facts`),
    pct("Cotations (fournisseur + URL + date)", `select count(*)::int total, count(*) filter (where source_url is not null and as_of is not null)::int "withSource" from market_quotes`),
    pct("Séries macro (fournisseur + URL)", `select count(*)::int total, count(*) filter (where source_url is not null and provider is not null)::int "withSource" from macro_series`),
    pct("Actualités (URL + éditeur)", `select count(*)::int total, count(*) filter (where url is not null and source is not null)::int "withSource" from news_articles`),
    pct("Dépôts SEC (URL)", `select count(*)::int total, count(*) filter (where url is not null)::int "withSource" from filings`),
  ]);
  const n = async (sql: string) => (await one<{ n: number }>(sql))?.n ?? 0;
  const coverage = [
    { label: "Émetteurs dans l'annuaire SEC", value: await n("select count(*)::int n from ticker_directory") },
    { label: "Sociétés avec faits XBRL chargés", value: await n("select count(*)::int n from companies where facts_retrieved_at is not null") },
    { label: "Sociétés dans l'univers du screener", value: await n("select count(*)::int n from screener_records") },
    { label: "Instruments de marché suivis", value: await n("select count(*)::int n from market_quotes") },
    { label: "Séries macroéconomiques", value: await n("select count(*)::int n from macro_series") },
    { label: "Articles d'actualité (120 j)", value: await n("select count(*)::int n from news_articles") },
  ];
  const checks = await q<{ status: string; n: number }>("select status, count(*)::int n from data_checks where created_at > now() - interval '7 days' group by status");
  const recentIssues = await q<HealthStats["recentIssues"][number]>(
    "select domain, subject, check_type, status, message, created_at from data_checks where status <> 'pass' order by id desc limit 25",
  );
  const usage = await q<HealthStats["usage"][number]>(`select provider, day::text as "day", calls, errors from provider_usage where day >= current_date - 6 order by 2 desc, provider`);
  let dbBytes: number | null = null;
  try {
    dbBytes = (await one<{ n: number }>("select pg_database_size(current_database())::bigint n"))?.n ?? null;
  } catch {
    dbBytes = null;
  }
  const documentsBytes = (await one<{ n: number }>("select coalesce(sum(size),0)::bigint n from documents"))?.n ?? 0;
  return { provenance, coverage, checks, recentIssues, usage, dbBytes, documentsBytes };
}
