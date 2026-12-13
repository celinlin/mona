"use client";
import { useState } from "react";
import { Play } from "lucide-react";
import { compute } from "@/lib/analytics/compute";
import type { OutlierMethod, OutlierResult } from "@/lib/analytics/stats";
import { sourceRef } from "@/lib/analytics/importer";
import type { Dataset, RowRef } from "@/lib/analytics/types";
import { useAnalysis } from "./useNumeric";
import { ScopeLine } from "./StatsTab";
import { VirtualTable } from "./VirtualTable";
import { Busy, ColumnSelect, Field, Notice, Placeholder, Stat, btnPrimary, fmtInt, fmtNum, input } from "./controls";

const METHODS: { id: OutlierMethod; label: string; def: number; help: string }[] = [
  { id: "zscore", label: "z-score", def: 3, help: "|x − moyenne| / écart-type > seuil. Sensible aux valeurs extrêmes elles-mêmes (effet de masque)." },
  { id: "iqr", label: "IQR (Tukey)", def: 1.5, help: "x < Q1 − k·IQR ou x > Q3 + k·IQR. Robuste, sans hypothèse de normalité." },
  { id: "mad", label: "MAD", def: 3.5, help: "z modifié = 0,6745 (x − médiane) / MAD > seuil (Iglewicz & Hoaglin). Très robuste." },
];

export function AnomaliesTab({ ds, onGoToRow }: { ds: Dataset; onGoToRow: (r: RowRef) => void }) {
  const [col, setCol] = useState(ds.columns.find((c) => c.numeric)?.name ?? "");
  const [method, setMethod] = useState<OutlierMethod>("iqr");
  const [thr, setThr] = useState<string>("1.5");
  const a = useAnalysis<OutlierResult>();
  const m = METHODS.find((x) => x.id === method)!;
  const thrNum = Number(thr.replace(",", "."));
  const run = () => a.run(ds, [col], (d) => compute.outliers(d.cols[0], method, Number.isFinite(thrNum) && thrNum > 0 ? thrNum : m.def));
  const r = a.result;

  return (
    <div className="flex flex-col gap-4 min-w-0">
      <div className="flex flex-wrap gap-3 items-end">
        <Field label="Colonne"><ColumnSelect columns={ds.columns} value={col} onChange={setCol} /></Field>
        <Field label="Méthode">
          <div className="inline-flex border border-line rounded-md overflow-hidden text-[12.5px]" role="radiogroup">
            {METHODS.map((x) => (
              <button key={x.id} role="radio" aria-checked={method === x.id} onClick={() => { setMethod(x.id); setThr(String(x.def)); }} className={`h-8 px-3 ${method === x.id ? "bg-ink text-bg" : "bg-surface hover:bg-surface-2"}`}>{x.label}</button>
            ))}
          </div>
        </Field>
        <Field label={method === "iqr" ? "k" : "Seuil"}><input className={`${input} w-20 num`} inputMode="decimal" value={thr} onChange={(e) => setThr(e.target.value)} /></Field>
        <button className={btnPrimary} onClick={run} disabled={!col || a.status === "loading"}><Play size={13} /> Détecter</button>
      </div>
      <div className="text-[12px] text-ink-3">{m.help}</div>
      {a.status === "loading" && <Busy>Recherche des valeurs atypiques…</Busy>}
      {a.error && <Notice tone="error">{a.error}</Notice>}
      {a.status === "idle" && <Placeholder title="Valeurs atypiques">Chaque valeur signalée est accompagnée de son score, du motif et d’un lien vers sa ligne source. Une valeur atypique n’est pas forcément une erreur.</Placeholder>}
      {r && a.data && (
        <div className="flex flex-col gap-3 min-w-0">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-3 border border-line rounded-md bg-surface px-4 py-3">
            <Stat label="Valeurs analysées" value={fmtInt(r.count)} />
            <Stat label="Manquantes (exclues)" value={fmtInt(r.missing)} />
            <Stat label="Signalées" value={fmtInt(r.outliers.length)} sub={r.count ? `${((r.outliers.length / r.count) * 100).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} %` : undefined} />
            <Stat label="Bornes" value={r.bounds ? `${fmtNum(r.bounds[0])} … ${fmtNum(r.bounds[1])}` : "—"} />
          </div>
          {r.note && <Notice tone="warn">{r.note}</Notice>}
          {r.outliers.length > 0 ? (
            <VirtualTable
              columns={[
                { key: "row", label: ds.format === "xlsx" ? "Ligne" : "N°", numeric: true },
                { key: "value", label: col, numeric: true, width: 140 },
                { key: "score", label: method === "iqr" ? "Écart / IQR" : "Score", numeric: true, width: 110 },
                { key: "reason", label: "Motif", width: 440 },
                { key: "src", label: "Source", width: 320 },
              ]}
              rows={r.outliers.map((o) => [a.data!.rowIds[o.index], o.value, Number.isFinite(o.score) ? Number(o.score.toFixed(3)) : null, o.reason, sourceRef(ds, a.data!.rowIds[o.index], col)])}
              onRowClick={(row) => typeof row[0] === "number" && onGoToRow({ datasetId: ds.id, row: row[0], column: col })}
              height={Math.min(480, 40 + r.outliers.length * 30 + 4)}
            />
          ) : (
            !r.note && <Notice>Aucune valeur au-delà du seuil.</Notice>
          )}
          {r.outliers.length > 0 && <div className="text-[11.5px] text-ink-3">Triées par score absolu décroissant. Cliquez une ligne pour l’ouvrir dans l’onglet Données.</div>}
          <ScopeLine ds={ds} data={a.data} />
        </div>
      )}
    </div>
  );
}
