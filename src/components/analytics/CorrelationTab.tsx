"use client";
import { useMemo, useState } from "react";
import { Play } from "lucide-react";
import { ResponsiveContainer, ScatterChart, Scatter, XAxis, YAxis, CartesianGrid, Tooltip, ZAxis } from "recharts";
import { compute } from "@/lib/analytics/compute";
import type { CorrMatrix } from "@/lib/analytics/stats";
import { sourceRef } from "@/lib/analytics/importer";
import type { Dataset, RowRef } from "@/lib/analytics/types";
import { useAnalysis } from "./useNumeric";
import { ScopeLine } from "./StatsTab";
import { Busy, ColumnPicker, Notice, Placeholder, btnPrimary, fmtInt, fmtNum, fmtP } from "./controls";

type Both = { pearson: CorrMatrix; spearman: CorrMatrix };

/** Diverging palette: negative → red (--down), positive → blue (--info), 0 → neutral surface. */
export function divergingColor(v: number | null): { bg: string; fg: string } {
  if (v == null || !Number.isFinite(v)) return { bg: "var(--surface-2)", fg: "var(--ink-3)" };
  const a = Math.min(1, Math.abs(v));
  // capped at 62 % so the ink token stays readable on top in both light and dark themes
  const pct = Math.round(a * 62);
  const hue = v >= 0 ? "var(--info)" : "var(--down)";
  return { bg: `color-mix(in oklab, ${hue} ${pct}%, var(--surface))`, fg: "var(--ink)" };
}

const SCATTER_MAX = 5000;

export function CorrelationTab({ ds, onGoToRow }: { ds: Dataset; onGoToRow: (r: RowRef) => void }) {
  const [sel, setSel] = useState<string[]>(() => ds.columns.filter((c) => c.numeric).slice(0, 8).map((c) => c.name));
  const [method, setMethod] = useState<"pearson" | "spearman">("pearson");
  const [pair, setPair] = useState<[number, number] | null>(null);
  const a = useAnalysis<Both>();
  const run = () => {
    setPair(null);
    a.run(ds, sel, async (d) => {
      const [pearson, spearman] = await Promise.all([compute.correlation(d.cols, "pearson"), compute.correlation(d.cols, "spearman")]);
      return { pearson, spearman };
    });
  };
  const m = a.result?.[method];
  const names = useMemo(() => a.data?.names ?? [], [a.data]);

  const scatter = useMemo(() => {
    if (!pair || !a.data) return null;
    const [i, j] = pair;
    const xs = a.data.cols[j], ys = a.data.cols[i];
    const pts: { x: number; y: number; row: number }[] = [];
    let total = 0;
    for (let k = 0; k < xs.length; k++) {
      const x = xs[k], y = ys[k];
      if (x == null || y == null) continue;
      total++;
      if (pts.length < SCATTER_MAX) pts.push({ x, y, row: a.data.rowIds[k] });
    }
    return { pts, total, x: names[j], y: names[i] };
  }, [pair, a.data, names]);

  const topPairs = useMemo(() => {
    if (!m) return [];
    const out: { i: number; j: number; r: number; n: number; p: number | null }[] = [];
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) if (m.r[i][j] != null) out.push({ i, j, r: m.r[i][j]!, n: m.n[i][j], p: m.p[i][j] });
    return out.sort((x, y) => Math.abs(y.r) - Math.abs(x.r)).slice(0, 8);
  }, [m, names]);

  return (
    <div className="flex flex-col gap-4 min-w-0">
      <div className="flex flex-col gap-2">
        <div className="eyebrow">Colonnes numériques (2 à 30)</div>
        <ColumnPicker columns={ds.columns} value={sel} onChange={setSel} max={30} />
        <div className="flex flex-wrap gap-2 items-center">
          <button className={btnPrimary} onClick={run} disabled={sel.length < 2 || a.status === "loading"}><Play size={13} /> Calculer</button>
          {a.result && (
            <div className="inline-flex border border-line rounded-md overflow-hidden text-[12.5px]" role="tablist">
              {(["pearson", "spearman"] as const).map((k) => (
                <button key={k} role="tab" aria-selected={method === k} onClick={() => setMethod(k)} className={`h-8 px-3 ${method === k ? "bg-ink text-bg" : "bg-surface hover:bg-surface-2"}`}>{k === "pearson" ? "Pearson" : "Spearman"}</button>
              ))}
            </div>
          )}
        </div>
      </div>
      {a.status === "loading" && <Busy>Calcul des matrices…</Busy>}
      {a.error && <Notice tone="error">{a.error}</Notice>}
      {a.status === "idle" && <Placeholder title="Matrice de corrélation">Pearson (linéaire) et Spearman (rangs, ex aequo traités par rangs moyens), avec suppression par paire : chaque coefficient indique son propre n.</Placeholder>}
      {m && a.data && (
        <div className="flex flex-col gap-4 min-w-0">
          <div className="overflow-x-auto scroll-thin border border-line rounded-md bg-surface">
            <table className="text-[12px] border-separate border-spacing-0">
              <thead>
                <tr>
                  <th className="sticky left-0 z-10 bg-surface px-2 py-2 min-w-[120px] border-b border-r border-line text-left font-medium text-ink-3">{method === "pearson" ? "r de Pearson" : "ρ de Spearman"}</th>
                  {names.map((n) => <th key={n} className="px-1 py-2 font-medium text-ink-2 border-b border-line min-w-[64px] max-w-[96px]"><div className="truncate" title={n}>{n}</div></th>)}
                </tr>
              </thead>
              <tbody>
                {names.map((rn, i) => (
                  <tr key={rn}>
                    <th className="sticky left-0 z-10 bg-surface px-2 py-1 text-left font-medium text-ink-2 border-r border-line max-w-[180px]"><div className="truncate" title={rn}>{rn}</div></th>
                    {names.map((cn, j) => {
                      const r = m.r[i][j];
                      const c = divergingColor(r);
                      const sel = pair && pair[0] === i && pair[1] === j;
                      return (
                        <td key={cn} className="p-0.5">
                          <button
                            onClick={() => i !== j && setPair([i, j])}
                            title={`${rn} × ${cn}\n${method === "pearson" ? "r" : "ρ"} = ${fmtNum(r, 4)} · n = ${m.n[i][j]}${i !== j ? ` · p = ${fmtP(m.p[i][j])}` : ""}`}
                            className={`w-full min-w-[60px] h-[46px] rounded-sm flex flex-col items-center justify-center num ${sel ? "outline outline-2 outline-ink" : ""}`}
                            style={{ background: c.bg, color: c.fg }}
                          >
                            <span className="text-[12.5px] font-medium">{r == null ? "—" : r.toFixed(2).replace("-", "−")}</span>
                            <span className="text-[10px] opacity-80">n={fmtInt(m.n[i][j])}</span>
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11.5px] text-ink-3">
            <span>−1</span>
            <div className="flex h-2.5 w-[180px] rounded-sm overflow-hidden" aria-hidden>
              {Array.from({ length: 21 }, (_, k) => -1 + k * 0.1).map((v) => <div key={v} className="flex-1" style={{ background: divergingColor(v).bg }} />)}
            </div>
            <span>+1</span>
            <span>Rouge : relation négative · bleu : positive · neutre : ≈ 0. « — » : non calculable (variable constante ou n &lt; 2). Cliquez une case pour le nuage de points.</span>
          </div>
          <ScopeLine ds={ds} data={a.data} />

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <div className="min-w-0">
              <div className="eyebrow mb-2">Paires les plus corrélées</div>
              <div className="overflow-x-auto scroll-thin border border-line rounded-md">
                <table className="w-full text-[12.5px] min-w-[360px]">
                  <thead className="bg-surface-2 text-ink-2"><tr><th className="text-left font-medium px-2 py-1.5">Paire</th><th className="text-right font-medium px-2 py-1.5">{method === "pearson" ? "r" : "ρ"}</th><th className="text-right font-medium px-2 py-1.5">n</th><th className="text-right font-medium px-2 py-1.5">p</th></tr></thead>
                  <tbody>
                    {topPairs.map((p) => (
                      <tr key={`${p.i}-${p.j}`} className="border-t border-line hover:bg-surface-2 cursor-pointer" onClick={() => setPair([p.i, p.j])}>
                        <td className="px-2 py-1.5 max-w-[220px] truncate">{names[p.i]} × {names[p.j]}</td>
                        <td className={`px-2 py-1.5 text-right num ${p.r < 0 ? "text-down" : "text-info"}`}>{fmtNum(p.r, 3)}</td>
                        <td className="px-2 py-1.5 text-right num">{fmtInt(p.n)}</td>
                        <td className="px-2 py-1.5 text-right num text-ink-2">{fmtP(p.p)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="text-[11px] text-ink-3 mt-1.5">p bilatérale (test t, df = n − 2 ; approximation pour Spearman). Corrélation n’implique pas causalité.</div>
            </div>
            <div className="min-w-0">
              {scatter ? (
                <>
                  <div className="eyebrow mb-2">{scatter.y} (vertical) × {scatter.x} (horizontal)</div>
                  <div className="h-[280px] border border-line rounded-md bg-surface p-2">
                    <ResponsiveContainer width="100%" height="100%">
                      <ScatterChart margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
                        <CartesianGrid stroke="var(--grid)" />
                        <XAxis type="number" dataKey="x" name={scatter.x} tick={{ fill: "var(--ink-3)", fontSize: 11 }} tickLine={false} axisLine={{ stroke: "var(--line-strong)" }} domain={["auto", "auto"]} tickFormatter={(v: number) => fmtNum(v, 2)} />
                        <YAxis type="number" dataKey="y" name={scatter.y} tick={{ fill: "var(--ink-3)", fontSize: 11 }} tickLine={false} axisLine={false} width={56} domain={["auto", "auto"]} tickFormatter={(v: number) => fmtNum(v, 2)} />
                        <ZAxis range={[18, 18]} />
                        <Tooltip cursor={{ strokeDasharray: "3 3" }} content={({ active, payload }) => {
                          const p = active && payload?.[0]?.payload as { x: number; y: number; row: number } | undefined;
                          return p ? <div className="panel !rounded-md px-2.5 py-1.5 text-[12px]"><div className="text-ink-3">{sourceRef(ds, p.row)}</div><div className="num">{scatter.x} = {fmtNum(p.x)} · {scatter.y} = {fmtNum(p.y)}</div></div> : null;
                        }} />
                        <Scatter data={scatter.pts} fill="var(--s1)" fillOpacity={0.6} isAnimationActive={false} onClick={(d: { payload?: { row?: number } }) => d.payload?.row != null && onGoToRow({ datasetId: ds.id, row: d.payload.row })} style={{ cursor: "pointer" }} />
                      </ScatterChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="text-[11px] text-ink-3 mt-1.5">{fmtInt(scatter.pts.length)} point(s){scatter.total > scatter.pts.length ? ` affichés sur ${fmtInt(scatter.total)} (les ${fmtInt(SCATTER_MAX)} premiers)` : ""}. Cliquez un point pour ouvrir sa ligne source.</div>
                </>
              ) : (
                <Placeholder title="Nuage de points">Cliquez une case de la matrice ou une paire pour afficher la relation et repérer les points atypiques.</Placeholder>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
