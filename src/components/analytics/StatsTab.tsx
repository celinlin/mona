"use client";
import { useState } from "react";
import { Play } from "lucide-react";
import { compute } from "@/lib/analytics/compute";
import type { Descriptive } from "@/lib/analytics/stats";
import { sourceRef, LIMITS } from "@/lib/analytics/importer";
import type { Dataset } from "@/lib/analytics/types";
import { useAnalysis, type NumericData } from "./useNumeric";
import { Busy, ColumnPicker, Notice, Placeholder, SourceLine, btnPrimary, fmtInt, fmtNum } from "./controls";

const COLS: { key: keyof Descriptive; label: string; int?: boolean; title?: string }[] = [
  { key: "count", label: "n", int: true, title: "Valeurs numériques exploitables" },
  { key: "missing", label: "Manquants", int: true, title: "null / non numériques — exclus, jamais remplacés par 0" },
  { key: "mean", label: "Moyenne" },
  { key: "median", label: "Médiane" },
  { key: "stdev", label: "Écart-type", title: "Écart-type d'échantillon (n − 1)" },
  { key: "min", label: "Min" },
  { key: "q1", label: "Q1", title: "Premier quartile (interpolation linéaire, type 7)" },
  { key: "q3", label: "Q3", title: "Troisième quartile (type 7)" },
  { key: "max", label: "Max" },
  { key: "skewness", label: "Asymétrie", title: "Coefficient d'asymétrie ajusté G1 (Excel SKEW) ; n ≥ 3" },
  { key: "kurtosis", label: "Aplatissement", title: "Kurtosis en excès G2 (Excel KURT) ; n ≥ 4" },
];

export function ScopeLine({ ds, data }: { ds: Dataset; data: NumericData }) {
  return (
    <SourceLine>
      Source : {sourceRef(ds)} · table <code className="font-mono">{ds.table}</code> · colonnes {data.names.map((n) => `« ${n} »`).join(", ")} · {fmtInt(data.rowIds.length)} ligne(s) lue(s)
      {data.truncated ? ` sur ${fmtInt(data.total)} (limite d’analyse : ${fmtInt(LIMITS.analysisRows)} premières lignes)` : ""}. Calcul déterministe exécuté localement.
    </SourceLine>
  );
}

export function StatsTab({ ds }: { ds: Dataset }) {
  const [sel, setSel] = useState<string[]>(() => ds.columns.filter((c) => c.numeric).slice(0, 6).map((c) => c.name));
  const a = useAnalysis<Descriptive[]>();
  const run = () => a.run(ds, sel, (d) => compute.descriptive(d.cols));

  return (
    <div className="flex flex-col gap-4 min-w-0">
      <div className="flex flex-col gap-2">
        <div className="eyebrow">Colonnes numériques</div>
        <ColumnPicker columns={ds.columns} value={sel} onChange={setSel} />
        <div><button className={btnPrimary} onClick={run} disabled={!sel.length || a.status === "loading"}><Play size={13} /> Calculer</button></div>
      </div>
      {a.status === "loading" && <Busy>Lecture des colonnes et calcul…</Busy>}
      {a.error && <Notice tone="error">{a.error}</Notice>}
      {a.status === "idle" && <Placeholder title="Statistiques descriptives">Choisissez une ou plusieurs colonnes numériques puis lancez le calcul. Les valeurs manquantes sont exclues et comptées.</Placeholder>}
      {a.result && a.data && (
        <div className="min-w-0">
          {a.data.truncated && <div className="mb-2"><Notice tone="warn">Analyse limitée aux {fmtInt(LIMITS.analysisRows)} premières lignes sur {fmtInt(a.data.total)}.</Notice></div>}
          <div className="overflow-x-auto scroll-thin border border-line rounded-md bg-surface">
            <table className="text-[12.5px] min-w-full">
              <thead className="bg-surface-2">
                <tr>
                  <th className="sticky left-0 z-10 bg-surface-2 text-left font-medium px-3 py-2 border-r border-line min-w-[140px]">Variable</th>
                  {COLS.map((c) => <th key={c.key} title={c.title} className="text-right font-medium px-3 py-2 whitespace-nowrap">{c.label}</th>)}
                </tr>
              </thead>
              <tbody>
                {a.result.map((d, i) => (
                  <tr key={a.data!.names[i]} className="border-t border-line">
                    <td className="sticky left-0 bg-surface px-3 py-1.5 border-r border-line max-w-[220px] truncate font-medium" title={a.data!.names[i]}>{a.data!.names[i]}</td>
                    {COLS.map((c) => {
                      const v = d[c.key] as number | null;
                      return <td key={c.key} className={`text-right px-3 py-1.5 num whitespace-nowrap ${c.key === "missing" && v ? "text-warn" : ""}`}>{c.int ? fmtInt(v ?? 0) : fmtNum(v)}</td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ScopeLine ds={ds} data={a.data} />
        </div>
      )}
    </div>
  );
}
