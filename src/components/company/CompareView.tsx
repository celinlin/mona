"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { X, AlertTriangle, NotebookPen } from "lucide-react";
import type { CompactSeries, MetricMeta } from "@/lib/server/fundamentals/view";
import { fmt, type Kind } from "@/lib/format";
import { CompanySearch } from "./CompanySearch";
import { SeriesChart, Legend } from "../charts";
import { useShell } from "../Shell";

export type CompareCompany = { ticker: string; name: string; currency: string | null; fye: string | null; taxonomy: string | null; sic: string | null; profile: string; notRelevant: Record<string, string>; series: CompactSeries };

const DEFAULT = ["revenue", "revenue_growth", "operating_margin", "fcf_margin", "roic", "net_debt_to_ebitda"];

export function CompareView({ companies, catalog, errors }: { companies: CompareCompany[]; catalog: MetricMeta[]; errors: string[] }) {
  const router = useRouter();
  const { askAssistant, signedIn } = useShell();
  const demo = !signedIn;
  const [metrics, setMetrics] = useState<string[]>(DEFAULT);
  const [years, setYears] = useState(5);
  const [saved, setSaved] = useState(false);
  const meta = useMemo(() => Object.fromEntries(catalog.map((m) => [m.key, m])), [catalog]);
  const tickers = companies.map((c) => c.ticker);
  const go = (t: string[]) => router.push(`/companies/compare?t=${t.join(",")}`);

  const stats = (c: CompareCompany, k: string) => {
    const s = c.series;
    const vals = (s.values[k] ?? []).map((v, i) => ({ v, p: s.periods[i] })).filter((x) => x.v != null).slice(-years) as { v: number; p: string }[];
    if (!vals.length) return null;
    const last = vals[vals.length - 1];
    const avg = vals.reduce((a, b) => a + b.v, 0) / vals.length;
    const sd = vals.length > 1 ? Math.sqrt(vals.reduce((a, b) => a + (b.v - avg) ** 2, 0) / (vals.length - 1)) : null;
    const cagr = meta[k]?.kind === "currency" && vals.length > 1 && vals[0].v > 0 && last.v > 0 ? (last.v / vals[0].v) ** (1 / (vals.length - 1)) - 1 : null;
    return { last, avg, sd, cagr, n: vals.length, first: vals[0] };
  };

  const limits: string[] = [];
  if (new Set(companies.map((c) => c.fye)).size > 1) limits.push("Dates de clôture différentes : un « FY » ne couvre pas les mêmes mois selon la société.");
  if (new Set(companies.map((c) => c.currency)).size > 1) limits.push(`Devises différentes (${[...new Set(companies.map((c) => c.currency))].join(", ")}) : comparez les ratios, pas les montants absolus (aucune conversion implicite).`);
  if (new Set(companies.map((c) => c.taxonomy)).size > 1) limits.push("Référentiels US GAAP et IFRS mélangés : définitions de résultat opérationnel et de dette non strictement identiques.");
  if (new Set(companies.map((c) => c.profile)).size > 1) limits.push(`Profils sectoriels différents (${[...new Set(companies.map((c) => c.profile))].join(" / ")}).`);

  const labels = [...new Set(companies.flatMap((c) => c.series.periods))].sort().slice(-years);

  const save = async () => {
    const lines = metrics.map((k) => `${meta[k]?.label} : ${companies.map((c) => `${c.ticker} ${fmt(stats(c, k)?.last.v, meta[k]?.kind as Kind, c.currency)}`).join(" · ")}`);
    await fetch("/api/journal", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "note", title: `Comparaison ${tickers.join(", ")}`, body: `${lines.join("\n")}\n\nLimites : ${limits.join(" ") || "aucune majeure"}\nLien : /companies/compare?t=${tickers.join(",")}\nSources : SEC EDGAR XBRL et rapports annuels ESEF, ratios mona..`, attachments: [{ type: "comparison", tickers, metrics }] }) });
    setSaved(true);
  };

  return (
    <div className="space-y-8">
      <div className="grid lg:grid-cols-[1fr_auto] gap-3 items-start">
        <CompanySearch onPick={(t) => !tickers.includes(t) && go([...tickers, t])} placeholder="Ajouter une société…" />
        <div className="flex gap-2">
          <button onClick={() => askAssistant(`Compare ${tickers.join(", ")} sur la croissance, la rentabilité et la valorisation`, { label: tickers.join(" · ") })} disabled={tickers.length < 2} className="inline-flex items-center gap-1.5 h-14 px-4 rounded-md bg-ink text-bg text-[13.5px] disabled:opacity-40">Analyser</button>
          {!demo && <button onClick={save} disabled={!tickers.length || saved} className="inline-flex items-center gap-1.5 h-14 px-4 rounded-md border border-line bg-surface text-[13.5px]"><NotebookPen size={15} />{saved ? "Enregistrée" : "Enregistrer"}</button>}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {companies.map((c) => (
          <span key={c.ticker} className="inline-flex items-center gap-2 h-8 pl-3 pr-1.5 rounded-full border border-line bg-surface text-[13px]">
            <Link href={`/companies/${c.ticker}`} className="font-mono hover:text-accent">{c.ticker}</Link>
            <span className="text-ink-3 truncate max-w-[160px]">{c.name}</span>
            <button onClick={() => go(tickers.filter((t) => t !== c.ticker))} aria-label={`Retirer ${c.ticker}`} className="p-1 rounded-full hover:bg-surface-2"><X size={12} /></button>
          </span>
        ))}
      </div>
      {errors.map((e) => <div key={e} className="text-[13px] text-down">{e}</div>)}
      {limits.length > 0 && <div className="rounded-md bg-warn-soft text-warn px-3.5 py-2.5 text-[13px] space-y-1">{limits.map((l) => <div key={l} className="flex gap-2"><AlertTriangle size={14} className="shrink-0 mt-0.5" />{l}</div>)}</div>}

      {companies.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex rounded-md border border-line p-0.5 bg-surface">{[3, 5, 10].map((y) => <button key={y} onClick={() => setYears(y)} className={`h-7 px-2.5 rounded-md text-[12.5px] ${years === y ? "bg-ink text-bg" : "text-ink-2"}`}>{y} ans</button>)}</div>
            <select onChange={(e) => { if (e.target.value && !metrics.includes(e.target.value)) setMetrics([...metrics, e.target.value]); e.target.value = ""; }} className="h-9 px-2.5 rounded-md border border-line bg-surface text-[13px]" defaultValue="">
              <option value="">+ Ajouter un indicateur</option>
              {catalog.filter((m) => !metrics.includes(m.key)).map((m) => <option key={m.key} value={m.key}>{m.group} — {m.label}</option>)}
            </select>
          </div>
          <div className="overflow-x-auto scroll-thin border border-line rounded-md bg-surface">
            <table className="w-full text-[13px] num">
              <thead>
                <tr className="border-b border-line">
                  <th className="sticky left-0 z-10 bg-surface text-left px-3 py-2 font-medium text-ink-2 min-w-[200px]">Indicateur</th>
                  {companies.map((c) => <th key={c.ticker} className="text-right px-3 py-2 font-medium whitespace-nowrap">{c.ticker}<div className="text-[10.5px] text-ink-3 font-normal">{c.currency} · clôt. {c.fye ? `${c.fye.slice(2)}/${c.fye.slice(0, 2)}` : "?"}</div></th>)}
                </tr>
              </thead>
              <tbody>
                {metrics.map((k) => {
                  const m = meta[k];
                  const all = companies.map((c) => (c.notRelevant[k] ? null : stats(c, k)));
                  const lastVals = all.map((s) => s?.last.v).filter((v): v is number => v != null);
                  const best = m?.better && lastVals.length > 1 ? (m.better === "higher" ? Math.max(...lastVals) : Math.min(...lastVals)) : null;
                  return (
                    <tr key={k} className="border-b border-line last:border-0 align-top">
                      <td className="sticky left-0 z-10 bg-surface px-3 py-2">
                        <div className="flex items-center justify-between gap-2"><span title={`${m?.explain}${m?.formula ? `\n${m.formula}` : ""}`}>{m?.label}</span><button onClick={() => setMetrics(metrics.filter((x) => x !== k))} className="text-ink-3 hover:text-ink" aria-label="Retirer"><X size={12} /></button></div>
                        <div className="text-[10.5px] text-ink-3">dernier exercice · moyenne {years} ans{m?.kind === "currency" ? " · TCAM" : ""}</div>
                      </td>
                      {companies.map((c, i) => {
                        const s = all[i];
                        if (c.notRelevant[k]) return <td key={c.ticker} className="px-3 py-2 text-right text-ink-3" title={c.notRelevant[k]}>n. p.</td>;
                        if (!s) return <td key={c.ticker} className="px-3 py-2 text-right text-ink-3">—</td>;
                        return (
                          <td key={c.ticker} className="px-3 py-2 text-right whitespace-nowrap">
                            <div className={s.last.v === best ? "font-semibold" : ""}>{fmt(s.last.v, m.kind as Kind, c.currency)}<span className="text-[10.5px] text-ink-3 ml-1">{s.last.p}</span></div>
                            <div className="text-[11px] text-ink-3">moy. {fmt(s.avg, m.kind as Kind, c.currency)}{s.cagr != null ? ` · ${fmt(s.cagr, "pct")}/an` : ""}{s.n < years ? ` · ${s.n} ex.` : ""}</div>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="text-[11.5px] text-ink-3">En gras : meilleure valeur selon le sens de l’indicateur (constat, pas un jugement d’investissement). n. p. = non pertinent pour le secteur. Sources : SEC EDGAR (sociétés américaines et étrangères cotées aux États-Unis) et rapports annuels ESEF (sociétés européennes) ; ratios calculés par le moteur mona.. Les sociétés sont comparées dans leur propre devise de publication : les montants ne sont pas convertis, les ratios restent comparables.</p>
          <div className="grid md:grid-cols-2 gap-8">
            {metrics.filter((k) => meta[k]?.kind !== "currency" || new Set(companies.map((c) => c.currency)).size === 1).map((k) => (
              <section key={k}>
                <div className="flex items-center justify-between mb-1"><h3 className="text-[13px] font-semibold">{meta[k]?.label}</h3><Legend series={companies.map((c) => ({ name: c.ticker }))} /></div>
                <SeriesChart labels={labels} kind={meta[k]?.kind as Kind} currency={companies[0]?.currency} height={200} compactAxis series={companies.map((c) => ({ key: c.ticker, name: c.ticker, type: "line" as const, values: labels.map((p) => { const i = c.series.periods.indexOf(p); return i >= 0 && !c.notRelevant[k] ? c.series.values[k]?.[i] ?? null : null; }) }))} />
              </section>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
