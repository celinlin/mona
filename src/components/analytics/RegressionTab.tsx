"use client";
import { useMemo, useState } from "react";
import { Play } from "lucide-react";
import { ResponsiveContainer, ScatterChart, Scatter, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine, ZAxis } from "recharts";
import { compute } from "@/lib/analytics/compute";
import type { OlsResult } from "@/lib/analytics/stats";
import { sourceRef } from "@/lib/analytics/importer";
import type { Dataset, RowRef } from "@/lib/analytics/types";
import { useAnalysis } from "./useNumeric";
import { ScopeLine } from "./StatsTab";
import { Busy, ColumnPicker, ColumnSelect, Field, Notice, Placeholder, Stat, btnPrimary, fmtInt, fmtNum, fmtP } from "./controls";

const RESID_MAX = 5000;

export function RegressionTab({ ds, onGoToRow }: { ds: Dataset; onGoToRow: (r: RowRef) => void }) {
  const numeric = ds.columns.filter((c) => c.numeric);
  const [y, setY] = useState(numeric[0]?.name ?? "");
  const [xs, setXs] = useState<string[]>(numeric[1] ? [numeric[1].name] : []);
  const a = useAnalysis<OlsResult>();
  const xList = xs.filter((x) => x !== y);
  const run = () => a.run(ds, [y, ...xList], (d) => compute.ols(d.cols[0], d.cols.slice(1), xList));

  const resid = useMemo(() => {
    if (!a.result || !a.data) return [];
    const r = a.result;
    const out: { x: number; y: number; row: number }[] = [];
    for (let i = 0; i < r.rows.length && out.length < RESID_MAX; i++) out.push({ x: r.fitted[i], y: r.residuals[i], row: a.data.rowIds[r.rows[i]] });
    return out;
  }, [a.result, a.data]);

  const r = a.result;
  const eq = r ? `${y} = ${r.coefficients.map((c, i) => (i === 0 ? fmtNum(c.estimate) : `${c.estimate < 0 ? "−" : "+"} ${fmtNum(Math.abs(c.estimate))} × ${c.name}`)).join(" ")}` : "";

  return (
    <div className="flex flex-col gap-4 min-w-0">
      <div className="grid grid-cols-1 md:grid-cols-[220px_minmax(0,1fr)] gap-4">
        <Field label="Variable expliquée (y)"><ColumnSelect columns={ds.columns} value={y} onChange={setY} /></Field>
        <div className="flex flex-col gap-1 min-w-0">
          <span className="text-[11.5px] font-medium text-ink-2 uppercase tracking-wide">Variables explicatives (x), max. 10</span>
          <ColumnPicker columns={ds.columns.filter((c) => c.name !== y)} value={xList} onChange={setXs} max={10} />
        </div>
      </div>
      <div><button className={btnPrimary} onClick={run} disabled={!y || !xList.length || a.status === "loading"}><Play size={13} /> Estimer (MCO)</button></div>
      {a.status === "loading" && <Busy>Estimation par moindres carrés (décomposition QR)…</Busy>}
      {a.error && <Notice tone="error">{a.error}</Notice>}
      {a.status === "idle" && <Placeholder title="Régression linéaire (MCO)">Moindres carrés ordinaires avec constante, résolus par décomposition QR de Householder. Les lignes avec une valeur manquante dans y ou un x sont exclues (et comptées).</Placeholder>}
      {r && a.data && (
        <div className="flex flex-col gap-4 min-w-0">
          {r.warnings.length > 0 && <div className="flex flex-col gap-1.5">{r.warnings.map((w) => <Notice key={w} tone="warn">{w}</Notice>)}</div>}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-x-4 gap-y-3 border border-line rounded-md bg-surface px-4 py-3">
            <Stat label="n utilisé" value={fmtInt(r.n)} sub={r.dropped ? `${fmtInt(r.dropped)} ligne(s) exclue(s)` : "aucune exclusion"} />
            <Stat label="R²" value={fmtNum(r.r2, 4)} />
            <Stat label="R² ajusté" value={fmtNum(r.adjR2, 4)} />
            <Stat label="Erreur-type rés." value={fmtNum(r.sigma)} />
            <Stat label="F" value={fmtNum(r.fStat, 3)} sub={`ddl ${r.k - 1} ; ${r.df}`} />
            <Stat label="p (F)" value={fmtP(r.fP)} />
            <Stat label="Paramètres" value={fmtInt(r.k)} sub="constante incluse" />
          </div>
          <div className="text-[12.5px] font-mono text-ink-2 break-words">{eq}</div>
          <div className="overflow-x-auto scroll-thin border border-line rounded-md bg-surface">
            <table className="text-[12.5px] min-w-full">
              <thead className="bg-surface-2">
                <tr>
                  <th className="sticky left-0 z-10 bg-surface-2 text-left font-medium px-3 py-2 border-r border-line min-w-[140px]">Coefficient</th>
                  <th className="text-right font-medium px-3 py-2">Estimation</th>
                  <th className="text-right font-medium px-3 py-2">Erreur-type</th>
                  <th className="text-right font-medium px-3 py-2">t</th>
                  <th className="text-right font-medium px-3 py-2">p</th>
                  <th className="text-right font-medium px-3 py-2" title="Facteur d'inflation de la variance : ≥ 5 modéré, ≥ 10 fort">VIF</th>
                </tr>
              </thead>
              <tbody>
                {r.coefficients.map((c) => (
                  <tr key={c.name} className="border-t border-line">
                    <td className="sticky left-0 bg-surface px-3 py-1.5 border-r border-line max-w-[220px] truncate font-medium">{c.name}</td>
                    <td className="text-right px-3 py-1.5 num">{fmtNum(c.estimate, 6)}</td>
                    <td className="text-right px-3 py-1.5 num text-ink-2">{fmtNum(c.se, 6)}</td>
                    <td className="text-right px-3 py-1.5 num">{fmtNum(c.t, 3)}</td>
                    <td className={`text-right px-3 py-1.5 num ${c.p != null && c.p < 0.05 ? "font-medium" : "text-ink-2"}`}>{fmtP(c.p)}</td>
                    <td className={`text-right px-3 py-1.5 num ${c.vif != null && c.vif >= 10 ? "text-down" : c.vif != null && c.vif >= 5 ? "text-warn" : "text-ink-3"}`}>{c.vif == null ? "—" : fmtNum(c.vif, 2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ScopeLine ds={ds} data={a.data} />
          <div className="min-w-0">
            <div className="eyebrow mb-2">Résidus en fonction des valeurs ajustées</div>
            <div className="h-[280px] border border-line rounded-md bg-surface p-2">
              <ResponsiveContainer width="100%" height="100%">
                <ScatterChart margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
                  <CartesianGrid stroke="var(--grid)" />
                  <XAxis type="number" dataKey="x" name="Ajusté" tick={{ fill: "var(--ink-3)", fontSize: 11 }} tickLine={false} axisLine={{ stroke: "var(--line-strong)" }} domain={["auto", "auto"]} tickFormatter={(v: number) => fmtNum(v, 2)} />
                  <YAxis type="number" dataKey="y" name="Résidu" tick={{ fill: "var(--ink-3)", fontSize: 11 }} tickLine={false} axisLine={false} width={56} domain={["auto", "auto"]} tickFormatter={(v: number) => fmtNum(v, 2)} />
                  <ZAxis range={[18, 18]} />
                  <ReferenceLine y={0} stroke="var(--ink-3)" strokeDasharray="4 3" />
                  <Tooltip cursor={{ strokeDasharray: "3 3" }} content={({ active, payload }) => {
                    const p = active && payload?.[0]?.payload as { x: number; y: number; row: number } | undefined;
                    return p ? <div className="panel !rounded-md px-2.5 py-1.5 text-[12px]"><div className="text-ink-3">{sourceRef(ds, p.row)}</div><div className="num">ajusté {fmtNum(p.x)} · résidu {fmtNum(p.y)}</div></div> : null;
                  }} />
                  <Scatter data={resid} fill="var(--s1)" fillOpacity={0.6} isAnimationActive={false} onClick={(d: { payload?: { row?: number } }) => d.payload?.row != null && onGoToRow({ datasetId: ds.id, row: d.payload.row, column: y })} style={{ cursor: "pointer" }} />
                </ScatterChart>
              </ResponsiveContainer>
            </div>
            <div className="text-[11px] text-ink-3 mt-1.5">
              Un nuage sans structure autour de 0 est attendu ; un entonnoir suggère une hétéroscédasticité, une courbe une relation non linéaire. {resid.length < r.n ? `${fmtInt(resid.length)} premiers points affichés sur ${fmtInt(r.n)}. ` : ""}Cliquez un point pour ouvrir sa ligne source.
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
