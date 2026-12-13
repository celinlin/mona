"use client";
import { useEffect, useState } from "react";
import type { Quote, MacroLatest } from "@/lib/server/providers/market";
import { Sparkline, PriceChart, SeriesChart } from "../charts";
import { SourceTag } from "../ui";
import { StatusTag } from "../Verification";
import { AskButton } from "../AskButton";
import { price, signedPct, dateFr } from "@/lib/format";

const CATS: { id: string; label: string }[] = [
  { id: "index", label: "Indices" },
  { id: "sector", label: "Secteurs US (ETF)" },
  { id: "commodity", label: "Matières premières" },
  { id: "crypto", label: "Cryptoactifs" },
  { id: "volatility", label: "Volatilité" },
];
const RANGES: [string, string][] = [["1mo", "1M"], ["6mo", "6M"], ["1y", "1A"], ["5y", "5A"], ["max", "Max"]];

/** Today's move expressed in standard deviations of the recent daily returns (descriptive, not predictive). */
function zScore(q: Quote) {
  if (!q.spark || q.change_pct == null) return null;
  const pts = q.spark;
  const r: number[] = [];
  for (let i = 1; i < pts.length - 1; i++) r.push(pts[i][1] / pts[i - 1][1] - 1);
  if (r.length < 5) return null;
  const m = r.reduce((a, b) => a + b, 0) / r.length;
  const sd = Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1));
  return sd ? q.change_pct / sd : null;
}

const providerLabel = (p: string) => (p === "fred" ? "FRED" : p === "ecb" ? "BCE" : p.split(" (")[0]);
const tone = (v: number | null | undefined) => (v == null ? "text-ink-3" : v >= 0 ? "text-up" : "text-down");

type Hist = { spark: [number, number][]; currency: string | null; asOf: string | null; name: string; disabled?: boolean };

export function MarketsView({ quotes, macro, initial }: { quotes: Quote[]; macro: MacroLatest[]; initial: string }) {
  const [sel, setSel] = useState(quotes.some((q) => q.symbol === initial) ? initial : quotes[0]?.symbol ?? initial);
  const [range, setRange] = useState("1y");
  const [hist, setHist] = useState<Hist | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [macroSel, setMacroSel] = useState("US10Y");
  useEffect(() => {
    let live = true;
    setHist(null);
    setErr(null);
    fetch(`/api/quote?symbol=${encodeURIComponent(sel)}&range=${range}`)
      .then((r) => r.json())
      .then((j) => {
        if (!live) return;
        if (j.error) setErr(j.error);
        else if (j.disabled) setErr("Source indisponible : le fournisseur de cours est désactivé sur cette instance.");
        else setHist(j);
      })
      .catch(() => live && setErr("Source indisponible"));
    return () => {
      live = false;
    };
  }, [sel, range]);
  const selQ = quotes.find((q) => q.symbol === sel);
  const ms = macro.find((m) => m.id === macroSel);
  return (
    <div className="space-y-14">
      <div className="grid grid-cols-1 lg:grid-cols-[1fr_380px] gap-10">
        <section className="min-w-0">
          <div className="flex flex-wrap items-end justify-between gap-3 mb-3">
            <div>
              <div className="text-[13px] text-ink-3">{selQ?.name ?? sel}</div>
              <div className="display text-[36px] num leading-tight">
                {selQ?.value != null ? price(selQ.value) : <span className="text-ink-3 text-[20px]">Donnée indisponible</span>} <span className="text-[15px] text-ink-3">{selQ?.currency}</span>
              </div>
              <div className={`num text-[14px] ${tone(selQ?.change_pct)}`}>
                {signedPct(selQ?.change_pct)} <span className="text-ink-3">vs clôture précédente</span>
              </div>
            </div>
            <div className="flex flex-col items-end gap-2">
              <div className="inline-flex rounded-md border border-line p-0.5">
                {RANGES.map(([r, l]) => (
                  <button key={r} onClick={() => setRange(r)} aria-pressed={range === r} className={`h-7 px-2.5 rounded text-[12px] ${range === r ? "bg-ink text-bg" : "text-ink-2 hover:text-ink"}`}>
                    {l}
                  </button>
                ))}
              </div>
              <AskButton variant="link" label="Que s'est-il passé ?" q={`Qu'est-ce qui explique l'évolution récente de ${selQ?.name ?? sel} ? Sépare les faits sourcés des interprétations.`} />
            </div>
          </div>
          {hist ? (
            <PriceChart points={hist.spark} height={300} currency={hist.currency} />
          ) : err ? (
            <div className="h-[300px] flex items-center justify-center border border-dashed border-line text-[13px] text-ink-2 px-6 text-center">{err}</div>
          ) : (
            <div className="skeleton h-[300px]" />
          )}
          <div className="flex flex-wrap items-center gap-3 mt-2">
            <SourceTag provider="Yahoo Finance (non officiel)" asOf={selQ?.as_of} retrievedAt={selQ?.retrieved_at} latency={selQ?.latency_note ?? "différé"} href={selQ?.source_url} />
            {selQ && <StatusTag status={selQ.verification} note={selQ.verification_note} />}
          </div>
        </section>
        <aside className="space-y-7 min-w-0">
          {CATS.map((c) => {
            const qs = quotes.filter((q) => q.category === c.id);
            if (!qs.length) return null;
            return (
              <div key={c.id}>
                <div className="eyebrow mb-1.5">{c.label}</div>
                {qs.map((q) => {
                  const z = c.id === "sector" ? zScore(q) : null;
                  const spark = (q.spark ?? []).slice(-30).map((p) => p[1]);
                  return (
                    <button key={q.symbol} onClick={() => setSel(q.symbol)} className={`w-full flex items-center gap-3 py-1.5 px-2 -mx-2 rounded text-left ${sel === q.symbol ? "bg-surface-2" : "hover:bg-surface-2/60"}`}>
                      <span className="flex-1 min-w-0 truncate text-[13px]">
                        {q.name}
                        {z != null && Math.abs(z) >= 2 && <span className="ml-1 text-[10.5px] text-warn" title="Variation du jour rapportée à l'écart-type des variations quotidiennes récentes">{z.toFixed(1)}σ</span>}
                        {q.verification !== "secondary" && q.verification !== "primary" && <span className="ml-1"><StatusTag status={q.verification} note={q.verification_note} compact /></span>}
                      </span>
                      <Sparkline points={spark} width={52} height={18} tone={q.change_pct == null ? "neutral" : q.change_pct >= 0 ? "up" : "down"} />
                      <span className="num text-[13px] w-20 text-right">{q.value != null ? price(q.value, q.value < 10 ? 3 : 2) : "—"}</span>
                      <span className={`num text-[12px] w-16 text-right ${tone(q.change_pct)}`}>{signedPct(q.change_pct)}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </aside>
      </div>

      <section>
        <h2 className="display text-[28px] mb-5">Taux, inflation & devises</h2>
        <div className="grid grid-cols-1 lg:grid-cols-[380px_1fr] gap-10">
          <div className="rule-t">
            {macro.map((m) => (
              <button key={m.id} onClick={() => setMacroSel(m.id)} className={`w-full flex items-center justify-between gap-3 px-2 py-2.5 text-left rule-b ${macroSel === m.id ? "bg-surface-2" : "hover:bg-surface-2/50"}`}>
                <div className="min-w-0">
                  <div className="text-[13px] truncate">{m.title}</div>
                  <div className="text-[11px] text-ink-3 flex flex-wrap gap-x-2">
                    <span>{providerLabel(m.provider)} · {m.date ? dateFr(m.date) : "Historique indisponible"}</span>
                    <StatusTag status={m.verification} note={m.verificationNote} compact />
                  </div>
                </div>
                <div className="num text-[13.5px] shrink-0">{m.value != null ? `${price(m.value, m.category === "fx" ? 4 : 2)}${m.units === "%" ? " %" : ""}` : <span className="text-ink-3 text-[12px]">Indisponible</span>}</div>
              </button>
            ))}
          </div>
          {ms && (
            <div className="min-w-0">
              <div className="text-[15px] font-medium">{ms.title}</div>
              <div className="text-[12px] text-ink-3 mb-3">
                {ms.units} · {ms.frequency}
                {ms.transform === "yoy" ? " · glissement annuel calculé à partir de l'indice publié" : ""}
              </div>
              {ms.history.length > 1 ? (
                <SeriesChart labels={ms.history.map((h) => h[0])} kind="number" height={300} series={[{ key: "v", name: ms.title, type: "line", values: ms.history.map((h) => h[1]) }]} />
              ) : (
                <div className="h-[300px] flex items-center justify-center border border-dashed border-line text-[13px] text-ink-2">Historique incomplet</div>
              )}
              <div className="flex flex-wrap items-center gap-3 mt-2">
                <SourceTag provider={ms.provider === "fred" ? "FRED, Federal Reserve Bank of St. Louis" : ms.provider === "ecb" ? "Banque centrale européenne" : ms.provider} asOf={ms.date} retrievedAt={ms.retrievedAt} href={ms.sourceUrl} />
                <StatusTag status={ms.verification} note={ms.verificationNote} />
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
