"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { Star, StarOff, Download, ExternalLink, FileDown, Info, AlertTriangle, TableIcon, BarChart3 } from "lucide-react";
import type { CompactSeries, MetricMeta, Valuation, VerificationIssue } from "@/lib/server/fundamentals/view";
import type { CompanyRow } from "@/lib/server/fundamentals/service";
import { fmt, dateFr, price, signedPct, type Kind } from "@/lib/format";
import { SeriesChart, Legend, PriceChart } from "../charts";
import { Badge, SourceTag } from "../ui";
import { useShell } from "../Shell";
import { StatusTag } from "../Verification";
import { ProvenanceDrawer, type ProvRequest } from "./Provenance";
import { JournalPanel, type JournalEntry } from "../journal/JournalPanel";
import { ImportFilingButton } from "./ImportFilingButton";

type G = "annual" | "quarterly" | "ttm";
type Filing = { accession: string; form: string; filing_date: string; report_date: string | null; primary_document: string | null; description: string | null; items: string | null; url: string; label: string };
type Doc = { id: number; filename: string; doc_type: string | null; fiscal_year: number | null; status: string; page_count: number | null; created_at: string };

const TABS = ["Vue d’ensemble", "Santé financière", "Graphiques", "Valorisation", "Contrôles", "Publications", "Documents", "Journal"] as const;
const PRIVATE_TABS = new Set(["Documents", "Journal"]);

const STATEMENTS: { title: string; keys: string[] }[] = [
  { title: "Compte de résultat", keys: ["revenue", "revenue_growth", "cost_of_revenue", "gross_profit", "gross_margin", "rnd", "operating_income", "operating_margin", "ebitda", "ebitda_margin", "interest_expense", "pretax_income", "income_tax", "net_income", "net_margin", "net_income_growth", "eps_basic", "eps_diluted", "eps_growth", "shares_diluted"] },
  { title: "Bilan", keys: ["total_assets", "current_assets", "cash", "st_investments", "current_liabilities", "total_liabilities", "short_term_debt", "long_term_debt", "total_debt", "net_debt", "equity", "current_ratio", "debt_to_equity", "net_debt_to_ebitda", "interest_coverage", "shares_outstanding"] },
  { title: "Flux de trésorerie", keys: ["cfo", "capex", "capex_to_revenue", "fcf", "fcf_margin", "cash_conversion", "d_and_a", "sbc", "dividends_paid", "buybacks", "shareholder_returns", "payout_ratio"] },
  { title: "Rentabilité du capital", keys: ["roe", "roa", "roic"] },
];

function kindOf(m?: MetricMeta): Kind {
  return (m?.kind ?? "number") as Kind;
}

/** Deterministic break detection on a displayed series: |z| of period changes > 2.2, or a sign flip. */
function detectBreaks(values: (number | null)[], periods: string[], isRatio: boolean) {
  const changes: { i: number; c: number }[] = [];
  for (let i = 1; i < values.length; i++) {
    const a = values[i - 1];
    const b = values[i];
    if (a == null || b == null) continue;
    changes.push({ i, c: isRatio ? b - a : a !== 0 ? (b - a) / Math.abs(a) : 0 });
  }
  const out: { period: string; reason: string }[] = [];
  if (changes.length >= 4) {
    const m = changes.reduce((s, x) => s + x.c, 0) / changes.length;
    const sd = Math.sqrt(changes.reduce((s, x) => s + (x.c - m) ** 2, 0) / (changes.length - 1));
    for (const x of changes) if (sd > 0 && Math.abs((x.c - m) / sd) > 2.2) out.push({ period: periods[x.i], reason: `variation atypique (${((x.c - m) / sd).toFixed(1)} écarts-types)` });
  }
  for (let i = 1; i < values.length; i++) {
    const a = values[i - 1];
    const b = values[i];
    if (a != null && b != null && Math.sign(a) !== Math.sign(b) && a !== 0 && b !== 0) out.push({ period: periods[i], reason: b < 0 ? "passage en négatif" : "retour en positif" });
  }
  return out;
}

export function CompanyWorkspace(props: {
  company: CompanyRow;
  series: Record<G, CompactSeries>;
  catalog: MetricMeta[];
  coverage: { firstYear: number | null; lastYear: number | null; lastPeriodEnd: string | null; lastFiled: string | null };
  valuation: Valuation;
  filings: Filing[];
  watch: { thesis_group: string; note: string | null } | null;
  documents: Doc[];
  journal: JournalEntry[];
  relevance: { profile: string; notRelevant: Record<string, string>; note?: string };
  checks: VerificationIssue[];
}) {
  const { company: c, series, catalog, valuation: v, relevance } = props;
  const [tab, setTab] = useState<(typeof TABS)[number]>("Vue d’ensemble");
  const [g, setG] = useState<G>("annual");
  const [win, setWin] = useState<number>(5);
  const [prov, setProv] = useState<ProvRequest | null>(null);
  const [watched, setWatched] = useState(!!props.watch);
  const { askAssistant, signedIn } = useShell();
  const demo = !signedIn;
  const meta = useMemo(() => Object.fromEntries(catalog.map((m) => [m.key, m])), [catalog]);
  const cur = c.reporting_currency;
  const esef = c.source === "esef";

  const s = series[g];
  const n = g === "annual" ? win : win * 4;
  const start = Math.max(0, s.periods.length - n);
  const periods = s.periods.slice(start);
  const val = (k: string, i: number) => s.values[k]?.[start + i] ?? null;
  const flag = (k: string, i: number) => s.flags[k]?.[start + i] ?? null;
  const openProv = (k: string, period: string) => setProv({ ticker: c.ticker, g, metric: k, period, label: meta[k]?.label ?? k, kind: kindOf(meta[k]), currency: cur });

  const A = series.annual;
  const T = series.ttm;
  const lastOf = (S: CompactSeries, k: string) => {
    const arr = S.values[k] ?? [];
    for (let i = arr.length - 1; i >= 0; i--) if (arr[i] != null) return { v: arr[i] as number, p: S.periods[i], end: S.periodEnds[i] };
    return null;
  };
  const lastA = (k: string) => lastOf(A, k);
  /** TTM only when it is at least as recent as the last fiscal year (never a stale TTM). */
  const lastT = (k: string) => {
    const t = lastOf(T, k);
    const a = lastOf(A, k);
    return t && (!a || t.end >= a.end) ? t : null;
  };
  const kpis = ["revenue", "revenue_growth", "operating_margin", "fcf", "roic", "net_debt", "net_income", "eps_diluted", "roe", "roa"]
    .filter((k) => !relevance.notRelevant[k] && (lastA(k) || lastT(k)))
    .slice(0, 6);

  const toggleWatch = async () => {
    const r = await fetch("/api/watchlist", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ticker: c.ticker, action: watched ? "remove" : "add" }) });
    if (r.ok) setWatched(!watched);
  };

  const Controls = (
    <div className="flex flex-wrap items-center gap-2">
      <div className="inline-flex rounded-md border border-line p-0.5 bg-surface" role="tablist" aria-label="Granularité">
        {(["annual", "quarterly", "ttm"] as G[]).map((x) => (
          <button key={x} role="tab" aria-selected={g === x} onClick={() => setG(x)} className={`h-7 px-2.5 rounded-md text-[12.5px] ${g === x ? "bg-ink text-bg" : "text-ink-2 hover:text-ink"}`}>{x === "annual" ? "Annuel" : x === "quarterly" ? "Trimestriel" : "TTM"}</button>
        ))}
      </div>
      <div className="inline-flex rounded-md border border-line p-0.5 bg-surface" aria-label="Fenêtre">
        {[3, 5, 10, 20].map((y) => (
          <button key={y} onClick={() => setWin(y)} className={`h-7 px-2.5 rounded-md text-[12.5px] ${win === y ? "bg-surface-3 text-ink" : "text-ink-2 hover:text-ink"}`}>{y} ans</button>
        ))}
      </div>
      <span className="text-[11.5px] text-ink-3">{periods.length ? `${periods[0]} → ${periods[periods.length - 1]}` : "aucune période"}</span>
    </div>
  );

  return (
    <div className="max-w-[1240px] mx-auto">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-5 mb-6">
        <div className="min-w-0">
          <div className="eyebrow flex flex-wrap items-center gap-2">
            <span className="font-mono normal-case tracking-normal text-[12px] text-ink">{c.ticker}</span>
            {c.exchange && <span>· {c.exchange}</span>}
            {c.sic_description && <span>· {c.sic_description}</span>}
          </div>
          <h1 className="display text-[36px] md:text-[44px] leading-[1.05] mt-1.5">{c.name}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-ink-2">
            {v.price != null && (
              <span className="num">
                <span className="text-[18px] text-ink">{price(v.price)}</span> {v.priceCurrency}
                {v.spark.length > 1 && <span className={`ml-2 ${v.price >= v.spark[0][1] ? "text-up" : "text-down"}`}>{signedPct(v.price / v.spark[0][1] - 1, 1)} sur 1 an</span>}
              </span>
            )}
            <span>Comptes en {cur ?? "?"} · {c.taxonomy === "ifrs-full" ? "IFRS" : "US GAAP"}</span>
            <span>Clôture {c.fiscal_year_end ? `${c.fiscal_year_end.slice(2)}/${c.fiscal_year_end.slice(0, 2)}` : "?"}</span>
          </div>
          <div className="mt-1.5"><SourceTag provider={esef ? "Rapport annuel ESEF · filings.xbrl.org" : "SEC EDGAR XBRL"} retrievedAt={c.facts_retrieved_at} latency={props.coverage.lastFiled ? `dernier dépôt intégré le ${dateFr(props.coverage.lastFiled)}` : undefined} /></div>
        </div>
        <div className="flex flex-wrap gap-2">
          {!demo && <button onClick={toggleWatch} className={`inline-flex items-center gap-1.5 h-9 px-3 rounded-md border text-[13px] transition-colors ${watched ? "border-accent text-accent bg-accent-soft" : "border-line bg-surface text-ink-2 hover:text-ink"}`}>
            {watched ? <Star size={14} className="fill-current" /> : <StarOff size={14} />} {watched ? "Suivie" : "Suivre"}
          </button>}
          <button onClick={() => askAssistant(`Analyse la situation financière de ${c.name} sur les dix dernières années`, { ticker: c.ticker, companyName: c.name })} className="inline-flex items-center gap-1.5 h-9 px-3 rounded-md bg-ink text-bg text-[13px] font-medium">
            Analyser
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="sticky top-14 z-20 -mx-4 lg:-mx-8 px-4 lg:px-8 bg-bg border-b border-line mb-7">
        <div className="flex gap-1 overflow-x-auto scroll-thin" role="tablist">
          {TABS.filter((t) => signedIn || !PRIVATE_TABS.has(t)).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`shrink-0 h-11 px-3 text-[13.5px] border-b-2 -mb-px transition-colors ${tab === t ? "border-accent text-ink font-medium" : "border-transparent text-ink-2 hover:text-ink"}`}>
              {t}
              {t === "Documents" && props.documents.length > 0 && <span className="ml-1.5 text-[11px] text-ink-3">{props.documents.length}</span>}
              {t === "Journal" && props.journal.length > 0 && <span className="ml-1.5 text-[11px] text-ink-3">{props.journal.length}</span>}
            </button>
          ))}
        </div>
      </div>

      {Object.keys(relevance.notRelevant).length > 0 && (
        <div className="mb-6 flex gap-2 text-[13px] rounded-md bg-info-soft text-info px-3.5 py-2.5">
          <Info size={15} className="shrink-0 mt-0.5" />
          <span>Profil « {relevance.profile} » : {Object.keys(relevance.notRelevant).length} ratios standards sont signalés comme non pertinents et remplacés par des indicateurs adaptés. {relevance.note}</span>
        </div>
      )}

      {tab === "Vue d’ensemble" && (
        <div className="space-y-10">
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-px bg-line border border-line rounded-md overflow-hidden">
            {kpis.map((k) => {
              const t = lastT(k);
              const a = lastA(k);
              const x = t ?? a;
              return (
                <button key={k} onClick={() => x && setProv({ ticker: c.ticker, g: t ? "ttm" : "annual", metric: k, period: x.p, label: meta[k]?.label ?? k, kind: kindOf(meta[k]), currency: cur })} className="bg-surface p-4 text-left hover:bg-surface-2 transition-colors">
                  <div className="text-[12px] text-ink-3 flex items-center gap-1">{meta[k]?.label}</div>
                  <div className="num text-[22px] mt-1 leading-tight">{x ? fmt(x.v, kindOf(meta[k]), cur) : "—"}</div>
                  <div className="text-[11px] text-ink-3 mt-0.5">{x?.p ?? "non publié"}</div>
                </button>
              );
            })}
          </div>

          <div className="grid lg:grid-cols-[1.3fr_1fr] gap-10">
            <div>
              <div className="flex items-center justify-between mb-2"><h2 className="text-[13px] font-semibold uppercase tracking-wide text-ink-2">Chiffre d’affaires et free cash-flow</h2><Legend series={[{ name: "Chiffre d'affaires" }, { name: "Free cash-flow" }]} /></div>
              <SeriesChart labels={A.periods.slice(-10)} kind="currency" currency={cur} series={[{ key: "revenue", name: "Chiffre d'affaires", values: (A.values.revenue ?? []).slice(-10) }, { key: "fcf", name: "Free cash-flow", values: (A.values.fcf ?? A.periods.map(() => null)).slice(-10), flags: (A.flags.fcf ?? []).slice(-10) }]} onPointClick={(k, p) => openProv(k, p)} />
              <div className="mt-6 flex items-center justify-between mb-2"><h2 className="text-[13px] font-semibold uppercase tracking-wide text-ink-2">Marges</h2><Legend series={["gross_margin", "operating_margin", "net_margin"].filter((k) => !relevance.notRelevant[k] && A.values[k]).map((k) => ({ name: meta[k].label }))} /></div>
              <SeriesChart labels={A.periods.slice(-10)} kind="pct" height={200} series={["gross_margin", "operating_margin", "net_margin"].filter((k) => !relevance.notRelevant[k] && A.values[k]).map((k) => ({ key: k, name: meta[k].label, values: A.values[k].slice(-10), type: "line" as const }))} onPointClick={(k, p) => openProv(k, p)} />
              <p className="text-[11.5px] text-ink-3 mt-2">Cliquez sur une barre ou un point pour afficher sa provenance. Barres atténuées : valeurs dérivées ou calculées.</p>
            </div>
            <div className="space-y-8">
              <section>
                <h2 className="text-[13px] font-semibold uppercase tracking-wide text-ink-2 mb-3">Profil</h2>
                <dl className="grid grid-cols-[130px_1fr] gap-y-2 text-[13.5px]">
                  {!esef && (<><dt className="text-ink-3">Activité (SIC)</dt><dd>{c.sic_description ?? "—"} {c.sic && <span className="text-ink-3">({c.sic})</span>}</dd></>)}
                  {c.exchange && (<><dt className="text-ink-3">Cotation</dt><dd>{c.exchange}</dd></>)}
                  <dt className="text-ink-3">{esef ? "Pays du rapport" : "Siège"}</dt><dd>{c.country ?? "—"}</dd>
                  {!esef && (<><dt className="text-ink-3">Constitution</dt><dd>{c.state_of_incorporation ?? "—"}</dd></>)}
                  <dt className="text-ink-3">Historique</dt><dd>{props.coverage.firstYear ? `FY${props.coverage.firstYear} → FY${props.coverage.lastYear}` : "—"}</dd>
                  {esef ? (<><dt className="text-ink-3">LEI</dt><dd className="font-mono text-[12.5px]">{c.lei}</dd></>) : (<><dt className="text-ink-3">CIK</dt><dd className="font-mono text-[12.5px]">{c.cik}</dd></>)}
                  {c.website && (<><dt className="text-ink-3">Site</dt><dd><a href={c.website.startsWith("http") ? c.website : `https://${c.website}`} target="_blank" rel="noreferrer" className="hover:text-accent">{c.website}</a></dd></>)}
                </dl>
              </section>
              <section className="rounded-md border border-line p-4 bg-surface">
                <h2 className="text-[14px] font-medium">Activité, segments, risques</h2>
                <p className="text-[13px] text-ink-2 mt-1.5 leading-relaxed">Source : rapport annuel, avec renvoi aux pages.</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {(() => {
                    const annual = props.filings.find((f) => ["10-K", "20-F", "40-F", "ESEF"].includes(f.form));
                    if (esef) return annual ? <a href={annual.url} target="_blank" rel="noreferrer" className="text-[12.5px] text-accent hover:underline">Lire le rapport annuel {annual.report_date?.slice(0, 4)} (visionneuse officielle ESEF)</a> : <span className="text-[12.5px] text-ink-3">Aucun rapport annuel trouvé.</span>;
                    if (demo) return <a href={annual?.url} target="_blank" rel="noreferrer" className="text-[12.5px] text-accent hover:underline">{annual ? `Lire le ${annual.form} sur SEC EDGAR` : "Aucun rapport annuel SEC trouvé."}</a>;
                    return annual ? <ImportFilingButton ticker={c.ticker} accession={annual.accession} label={`Importer le ${annual.form} du ${dateFr(annual.filing_date)}`} /> : <span className="text-[12.5px] text-ink-3">Aucun rapport annuel SEC trouvé.</span>;
                  })()}
                  {props.documents.length > 0 && <button onClick={() => askAssistant(`Résume le business model, les segments et les principaux risques de ${c.name}`, { ticker: c.ticker, documentIds: props.documents.map((d) => d.id), label: `${c.ticker} · ${props.documents.length} document(s)` })} className="inline-flex items-center gap-1.5 h-9 px-3 rounded-md border border-line text-[13px] hover:border-accent">Interroger les documents</button>}
                </div>
              </section>
              <section>
                <h2 className="text-[13px] font-semibold uppercase tracking-wide text-ink-2 mb-3">Dernières publications</h2>
                {props.filings.filter((f) => ["10-K", "10-Q", "20-F", "8-K", "6-K", "40-F", "ESEF"].includes(f.form)).slice(0, 5).map((f) => (
                  <a key={f.accession} href={f.url} target="_blank" rel="noreferrer" className="flex justify-between gap-3 py-2 border-b border-line last:border-0 text-[13px] hover:text-accent">
                    <span className="truncate">{f.label}</span><span className="text-ink-3 shrink-0">{dateFr(f.filing_date)}</span>
                  </a>
                ))}
              </section>
            </div>
          </div>
        </div>
      )}

      {tab === "Santé financière" && (
        <div className="space-y-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {Controls}
            <div className="flex gap-2">
              <a href={`/api/export?ticker=${c.ticker}&g=${g}`} className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-line text-[12.5px] hover:border-line-strong"><FileDown size={13} /> CSV</a>
              <a href={`/api/export?ticker=${c.ticker}&g=${g}&format=xlsx`} className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-line text-[12.5px] hover:border-line-strong"><Download size={13} /> Excel</a>
            </div>
          </div>
          <div className="flex flex-wrap gap-3 text-[11.5px] text-ink-3">
            <span><span className="inline-block w-1.5 h-1.5 rounded-full bg-info align-middle mr-1" />calculé</span>
            <span><span className="inline-block w-1.5 h-1.5 rounded-full bg-ink-3 align-middle mr-1" />dérivé (ex. Q4 = exercice − 9 mois)</span>
            <span><span className="inline-block w-1.5 h-1.5 rounded-full bg-warn align-middle mr-1" />révisé ou hypothèse</span>
            <span><span className="inline-block w-1.5 h-1.5 rounded-full bg-accent align-middle mr-1" />rupture détectée</span>
            <span>Cliquez sur une valeur pour voir sa source.</span>
          </div>
          {STATEMENTS.map((st) => {
            const rows = st.keys.filter((k) => s.values[k]?.some((x) => x != null));
            if (!rows.length) return null;
            return (
              <section key={st.title}>
                <h2 className="text-[13px] font-semibold uppercase tracking-wide text-ink-2 mb-2">{st.title}</h2>
                <div className="overflow-x-auto scroll-thin border border-line rounded-md bg-surface">
                  <table className="w-full text-[13px] num">
                    <thead>
                      <tr className="border-b border-line">
                        <th className="sticky left-0 z-10 bg-surface text-left font-medium text-ink-2 px-3 py-2 min-w-[210px]">{cur ? `En ${cur}` : ""}</th>
                        {periods.map((p) => <th key={p} className="text-right font-medium text-ink-2 px-3 py-2 whitespace-nowrap">{p}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((k) => {
                        const m = meta[k];
                        const nr = relevance.notRelevant[k];
                        const vals = periods.map((_, i) => val(k, i));
                        const breaks = new Set(detectBreaks(vals, periods, m?.kind === "pct" || m?.kind === "x").map((b) => b.period));
                        return (
                          <tr key={k} className="border-b border-line last:border-0 hover:bg-surface-2/60 group">
                            <td className="sticky left-0 z-10 bg-surface group-hover:bg-surface-2 px-3 py-1.5 whitespace-nowrap">
                              <span title={`${m?.explain ?? ""}${m?.formula ? `\nFormule : ${m.formula}` : ""}`} className={`${m?.formula ? "text-ink-2" : ""} ${nr ? "line-through decoration-ink-3" : ""} cursor-help`}>{m?.label ?? k}</span>
                              {nr && <span className="ml-1.5" title={nr}><Badge>n. p.</Badge></span>}
                            </td>
                            {periods.map((p, i) => {
                              const x = val(k, i);
                              const f = flag(k, i);
                              return (
                                <td key={p} className="text-right px-3 py-1.5 whitespace-nowrap">
                                  {x == null ? <span className="text-ink-3">—</span> : (
                                    <button onClick={() => openProv(k, p)} className={`hover:text-accent ${x < 0 ? "text-down" : ""} ${nr ? "text-ink-3" : ""}`}>
                                      {fmt(x, kindOf(m), cur)}
                                      {(f || breaks.has(p)) && <span className={`inline-block w-1.5 h-1.5 rounded-full ml-1 align-middle ${breaks.has(p) ? "bg-accent" : f === "C" ? "bg-info" : f === "D" ? "bg-ink-3" : "bg-warn"}`} />}
                                    </button>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            );
          })}
          {!periods.length && <p className="text-ink-3 text-[14px]">Aucune donnée {g === "quarterly" ? "trimestrielle" : g === "ttm" ? "TTM" : "annuelle"} disponible. {c.taxonomy === "ifrs-full" || ["20-F"].includes(props.filings[0]?.form) ? "Les émetteurs étrangers (20-F) ne publient en général que des comptes annuels en XBRL." : ""}</p>}
        </div>
      )}

      {tab === "Graphiques" && <ChartBuilder s={s} periods={periods} start={start} catalog={catalog} cur={cur} controls={Controls} onPoint={openProv} notRelevant={relevance.notRelevant} ticker={c.ticker} />}

      {tab === "Valorisation" && (
        <div className="grid lg:grid-cols-[1fr_1fr] gap-10">
          <section>
            <h2 className="text-[13px] font-semibold uppercase tracking-wide text-ink-2 mb-3">Multiples de marché</h2>
            {v.warnings.map((w, i) => <div key={i} className="flex gap-2 text-[12.5px] text-warn bg-warn-soft rounded-md px-3 py-2 mb-3"><AlertTriangle size={14} className="shrink-0 mt-0.5" />{w}</div>)}
            <div className="border border-line rounded-md overflow-hidden">
              {v.multiples.map((m) => (
                <div key={m.key} className="flex items-start justify-between gap-4 px-4 py-3 border-b border-line last:border-0 bg-surface">
                  <div className="min-w-0">
                    <div className={`text-[14px] ${m.notRelevant ? "text-ink-3 line-through" : ""}`}>{m.label}</div>
                    <div className="text-[11.5px] text-ink-3">{m.formula} · {m.basis}</div>
                    {(m.note || m.notRelevant) && <div className="text-[11.5px] text-warn mt-0.5">{m.notRelevant ?? m.note}</div>}
                  </div>
                  <div className="num text-[17px] shrink-0">{m.value == null ? "—" : m.key.includes("yield") ? fmt(m.value, "pct") : fmt(m.value, "x")}</div>
                </div>
              ))}
            </div>
            <dl className="grid grid-cols-[170px_1fr] gap-y-1.5 text-[13px] mt-4">
              <dt className="text-ink-3">Cours</dt><dd className="num">{v.price != null ? `${price(v.price)} ${v.priceCurrency}` : "—"} {v.asOf && <span className="text-ink-3">({dateFr(v.asOf, true)}, différé)</span>}</dd>
              <dt className="text-ink-3">Actions en circulation</dt><dd className="num">{v.sharesOutstanding ? `${fmt(v.sharesOutstanding.value, "shares")} au ${dateFr(v.sharesOutstanding.date)}` : "—"}</dd>
              <dt className="text-ink-3">Capitalisation</dt><dd className="num">{fmt(v.marketCap, "currency", v.priceCurrency)}</dd>
              <dt className="text-ink-3">Valeur d’entreprise</dt><dd className="num">{fmt(v.ev, "currency", v.priceCurrency)} <span className="text-ink-3 text-[11.5px]">= capi. + dette brute − trésorerie − placements CT</span></dd>
              {v.fx && (<><dt className="text-ink-3">Conversion</dt><dd className="num">{v.fx.pair} {v.fx.rate.toFixed(4)} (BCE, {v.fx.date})</dd></>)}
            </dl>
            <p className="text-[11.5px] text-ink-3 mt-4">Les multiples sont des constats à une date donnée, pas des recommandations. Pour des projections, utilisez Analyse de fichiers : chaque hypothèse y est saisie par vous et affichée comme telle.</p>
          </section>
          <section>
            <h2 className="text-[13px] font-semibold uppercase tracking-wide text-ink-2 mb-3">Cours sur 1 an</h2>
            {v.spark.length > 1 ? <PriceChart points={v.spark} height={240} currency={v.priceCurrency} /> : <p className="text-ink-3 text-[13px]">Historique de cours indisponible.</p>}
            <SourceTag provider="Yahoo Finance (non officiel)" asOf={v.asOf} latency="différé" />
          </section>
        </div>
      )}

      {tab === "Contrôles" && (
        <div className="max-w-3xl space-y-6">
          <p className="text-[13.5px] text-ink-2 leading-relaxed">
            Contrôles automatiques appliqués aux comptes publiés (dix derniers exercices) : cohérence actif = passif + capitaux propres, marge brute = CA − coût des ventes, valeurs négatives impossibles, divisions ou regroupements d&apos;actions, retraitements entre deux publications. Les valeurs signalées ne sont jamais supprimées : elles restent affichées avec leur source.
          </p>
          {props.checks.length === 0 ? (
            <p className="text-[14px]"><StatusTag status="primary" /> <span className="ml-2 text-ink-2">Aucune incohérence détectée sur les périodes disponibles.</span></p>
          ) : (
            <ul className="rule-t">
              {Object.entries(
                props.checks.reduce<Record<string, VerificationIssue[]>>((acc, x) => {
                  (acc[`${x.period}|${x.check}`] ??= []).push(x);
                  return acc;
                }, {}),
              ).map(([key, xs]) => {
                const [period, check] = key.split("|");
                const label = check === "restatement" ? "Retraitements" : check === "split" ? "Opération sur titres" : "Incohérence comptable";
                const strip = (m: string) => m.replace(/^Retraitement : /, "").replace(/^us-gaap:|^ifrs-full:/, "");
                return (
                  <li key={key} className="py-2.5 rule-b grid grid-cols-[80px_1fr] gap-3 text-[13.5px]">
                    <span className="num text-ink-3">{period}</span>
                    <div className="min-w-0">
                      <span className={xs.some((x) => x.severity === "fail") ? "text-down" : "text-warn"}>
                        {label}
                        {xs.length > 1 ? ` (${xs.length})` : ""}
                      </span>
                      {xs.length === 1 ? (
                        <span className="text-ink-2 break-words"> — {strip(xs[0].message)}</span>
                      ) : (
                        <details className="mt-1">
                          <summary className="cursor-pointer text-[12.5px] text-ink-2">
                            {check === "restatement" ? "Valeurs publiées puis modifiées dans un dépôt ultérieur (nouvelle norme, reclassement ou correction)" : "Voir le détail"}
                          </summary>
                          <ul className="mt-1 space-y-0.5 text-[12.5px] text-ink-2">
                            {xs.map((x, i) => (
                              <li key={i} className="break-words">{strip(x.message)}</li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {tab === "Publications" && (
        <div className="border border-line rounded-md overflow-hidden bg-surface">
          <div className="hidden md:grid grid-cols-[110px_1fr_120px_150px] gap-3 px-4 py-2 text-[12px] text-ink-3 border-b border-line"><span>Date</span><span>Publication</span><span>Période</span><span /></div>
          {props.filings.map((f) => (
            <div key={f.accession} className="grid md:grid-cols-[110px_1fr_120px_150px] gap-1 md:gap-3 px-4 py-2.5 border-b border-line last:border-0 text-[13.5px] items-center">
              <span className="text-ink-3 num">{f.filing_date}</span>
              <a href={f.url} target="_blank" rel="noreferrer" className="hover:text-accent truncate">{f.label} <span className="text-ink-3 text-[12px]">{f.description && f.description !== f.form ? `· ${f.description}` : ""}</span></a>
              <span className="text-ink-3 text-[12.5px]">{f.report_date ?? ""}</span>
              <span>{!demo && ["10-K", "10-Q", "20-F", "40-F", "8-K", "6-K"].includes(f.form) && f.primary_document && <ImportFilingButton ticker={c.ticker} accession={f.accession} label="Importer" small />}</span>
            </div>
          ))}
          <div className="px-4 py-2 text-[11.5px] text-ink-3">Source : {esef ? "registre ESEF de XBRL International (filings.xbrl.org)" : "SEC EDGAR"}, {props.filings.length} {esef ? "rapports" : "dépôts récents"}.</div>
        </div>
      )}

      {tab === "Documents" && (
        <div className="space-y-3">
          {props.documents.length ? props.documents.map((d) => (
            <Link key={d.id} href={`/research/documents/${d.id}`} className="flex items-center justify-between gap-3 px-4 py-3 rounded-md border border-line bg-surface hover:border-line-strong">
              <div className="min-w-0"><div className="text-[14px] truncate">{d.filename}</div><div className="text-[12px] text-ink-3">{[d.doc_type, d.fiscal_year, d.page_count && `${d.page_count} p.`].filter(Boolean).join(" · ")}</div></div>
              <Badge tone={d.status === "ready" ? "up" : d.status === "error" ? "down" : "warn"}>{d.status}</Badge>
            </Link>
          )) : <p className="text-[14px] text-ink-3">Aucun document associé. Importez un rapport depuis l’onglet Publications ou la bibliothèque — l’association à la société est automatique.</p>}
        </div>
      )}

      {tab === "Journal" && <JournalPanel companyId={c.id} entries={props.journal} companyName={c.name} />}

      <ProvenanceDrawer req={prov} onClose={() => setProv(null)} />
    </div>
  );
}

function ChartBuilder({ s, periods, start, catalog, cur, controls, onPoint, notRelevant, ticker }: { s: CompactSeries; periods: string[]; start: number; catalog: MetricMeta[]; cur: string | null; controls: React.ReactNode; onPoint: (k: string, p: string) => void; notRelevant: Record<string, string>; ticker: string }) {
  const [sel, setSel] = useState<string[]>(["revenue", "operating_income", "operating_margin", "net_margin"]);
  const [asTable, setAsTable] = useState(false);
  const available = catalog.filter((m) => s.values[m.key]?.some((v) => v != null));
  const chosen = sel.filter((k) => s.values[k]);
  // group by unit → small multiples (never two y-scales on one chart)
  const groups = new Map<string, string[]>();
  for (const k of chosen) {
    const kind = catalog.find((m) => m.key === k)?.kind ?? "number";
    (groups.get(kind) ?? groups.set(kind, []).get(kind)!).push(k);
  }
  const title: Record<string, string> = { currency: `Montants (${cur ?? ""})`, pct: "Pourcentages", x: "Multiples", per_share: "Par action", shares: "Nombre d’actions" };
  const { askAssistant } = useShell();
  return (
    <div className="grid lg:grid-cols-[260px_1fr] gap-8">
      <aside className="space-y-4">
        <div className="text-[12px] text-ink-3">Sélectionnez jusqu’à 6 séries. Les unités différentes sont tracées sur des graphiques distincts.</div>
        <div className="max-h-[60vh] overflow-y-auto scroll-thin pr-1 space-y-4">
          {[...new Set(available.map((m) => m.group))].map((grp) => (
            <div key={grp}>
              <div className="eyebrow mb-1.5">{grp}</div>
              {available.filter((m) => m.group === grp).map((m) => (
                <label key={m.key} className={`flex items-center gap-2 py-1 text-[13px] cursor-pointer ${notRelevant[m.key] ? "text-ink-3" : ""}`} title={notRelevant[m.key] ?? m.explain}>
                  <input type="checkbox" checked={sel.includes(m.key)} disabled={!sel.includes(m.key) && sel.length >= 6} onChange={(e) => setSel((x) => (e.target.checked ? [...x, m.key] : x.filter((y) => y !== m.key)))} className="accent-[var(--accent)]" />
                  {m.label}
                </label>
              ))}
            </div>
          ))}
        </div>
      </aside>
      <div className="min-w-0 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {controls}
          <div className="flex gap-2">
            <button onClick={() => setAsTable(!asTable)} className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-line text-[12.5px]">{asTable ? <BarChart3 size={13} /> : <TableIcon size={13} />}{asTable ? "Graphique" : "Tableau"}</button>
            <button onClick={() => askAssistant(`Compare l'évolution de ${chosen.map((k) => catalog.find((m) => m.key === k)?.label).join(", ")} pour ${ticker} et identifie les ruptures`, { ticker })} className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-line text-[12.5px]">Expliquer</button>
          </div>
        </div>
        {asTable ? (
          <div className="overflow-x-auto scroll-thin border border-line rounded-md bg-surface">
            <table className="w-full text-[13px] num">
              <thead><tr className="border-b border-line"><th className="sticky left-0 bg-surface text-left px-3 py-2 font-medium text-ink-2">Série</th>{periods.map((p) => <th key={p} className="text-right px-3 py-2 font-medium text-ink-2 whitespace-nowrap">{p}</th>)}</tr></thead>
              <tbody>{chosen.map((k) => { const m = catalog.find((x) => x.key === k)!; return <tr key={k} className="border-b border-line last:border-0"><td className="sticky left-0 bg-surface px-3 py-1.5 whitespace-nowrap">{m.label}</td>{periods.map((p, i) => <td key={p} className="text-right px-3 py-1.5"><button onClick={() => onPoint(k, p)} className="hover:text-accent">{fmt(s.values[k][start + i], m.kind as Kind, cur)}</button></td>)}</tr>; })}</tbody>
            </table>
          </div>
        ) : (
          [...groups.entries()].map(([kind, keys]) => {
            const breaks = keys.flatMap((k) => detectBreaks(periods.map((_, i) => s.values[k][start + i]), periods, kind === "pct" || kind === "x").map((b) => ({ ...b, k })));
            return (
              <section key={kind}>
                <div className="flex items-center justify-between mb-2"><h3 className="text-[13px] font-semibold uppercase tracking-wide text-ink-2">{title[kind] ?? kind}</h3><Legend series={keys.map((k) => ({ name: catalog.find((m) => m.key === k)!.label }))} /></div>
                <SeriesChart labels={periods} kind={kind as Kind} currency={cur} height={240} series={keys.map((k) => ({ key: k, name: catalog.find((m) => m.key === k)!.label, values: periods.map((_, i) => s.values[k][start + i]), flags: periods.map((_, i) => s.flags[k]?.[start + i] ?? null), type: kind === "currency" && keys.length <= 3 ? "bar" : "line" }))} onPointClick={onPoint} />
                {breaks.length > 0 && (
                  <ul className="mt-2 space-y-0.5 text-[12px] text-ink-2">
                    {breaks.map((b, i) => <li key={i}><span className="inline-block w-1.5 h-1.5 rounded-full bg-accent mr-1.5 align-middle" />{catalog.find((m) => m.key === b.k)?.label} · {b.period} : {b.reason}</li>)}
                  </ul>
                )}
              </section>
            );
          })
        )}
        {!chosen.length && <p className="text-ink-3 text-[14px]">Choisissez des séries à gauche.</p>}
        <p className="text-[11.5px] text-ink-3">Ruptures : détection statistique déterministe (variation &gt; 2,2 écarts-types de l’historique affiché, ou changement de signe). <ExternalLink size={10} className="inline" /> Données publiées par la société, ratios calculés par mona..</p>
      </div>
    </div>
  );
}
