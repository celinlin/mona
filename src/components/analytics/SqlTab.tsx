"use client";
import { useEffect, useMemo, useState } from "react";
import { Download, History, Play, Trash2 } from "lucide-react";
import { runQuery, exportCsv, type QueryResult } from "@/lib/analytics/duckdb";
import { LIMITS, cleanDuckError } from "@/lib/analytics/importer";
import { quoteIdent, ROW_COL } from "@/lib/analytics/sql";
import { sqlHistoryStore } from "@/lib/analytics/persist";
import type { Dataset, RowRef } from "@/lib/analytics/types";
import { VirtualTable } from "./VirtualTable";
import { Busy, Notice, Placeholder, btn, btnPrimary, fmtInt } from "./controls";
import { downloadBytes } from "./DataTab";

type HistItem = { sql: string; at: number; ok: boolean; rows?: number; ms?: number };

export function SqlTab({ datasets, active, persist, onGoToRow }: { datasets: Dataset[]; active: Dataset | null; persist: boolean; onGoToRow: (r: RowRef) => void }) {
  const [sql, setSql] = useState(() => (active ? `SELECT *\nFROM ${active.table}\nLIMIT 100` : "SELECT 42 AS reponse"));
  const [res, setRes] = useState<QueryResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [lastSql, setLastSql] = useState<string | null>(null);
  const [history, setHistory] = useState<HistItem[]>([]);

  useEffect(() => {
    if (persist) setHistory(sqlHistoryStore.load().map((s) => ({ sql: s, at: 0, ok: true })));
  }, [persist]);

  const pushHistory = (h: HistItem) => {
    setHistory((prev) => {
      const next = [h, ...prev.filter((p) => p.sql !== h.sql)].slice(0, 50);
      if (persist) sqlHistoryStore.save(next.map((x) => x.sql));
      return next;
    });
  };

  const run = async () => {
    const q = sql.trim().replace(/;+\s*$/, "");
    if (!q || running) return;
    setRunning(true);
    setErr(null);
    try {
      const r = await runQuery(q, LIMITS.displayRows);
      setRes(r);
      setLastSql(q);
      pushHistory({ sql: q, at: Date.now(), ok: true, rows: r.rows.length, ms: r.elapsedMs });
    } catch (e) {
      setErr(cleanDuckError(e));
      setRes(null);
      pushHistory({ sql: q, at: Date.now(), ok: false });
    } finally {
      setRunning(false);
    }
  };

  // a result can be linked to source rows when it exposes __row and reads a single dataset
  const linked = useMemo(() => {
    if (!res || !lastSql) return null;
    const idx = res.columns.findIndex((c) => c.name === ROW_COL);
    if (idx < 0) return null;
    const used = datasets.filter((d) => new RegExp(`(^|[^\\w])"?${d.table}"?($|[^\\w])`, "i").test(lastSql));
    return used.length === 1 ? { ds: used[0], idx } : null;
  }, [res, lastSql, datasets]);

  const doExport = async () => {
    if (!lastSql) return;
    try {
      downloadBytes(await exportCsv(lastSql), "resultat_requete.csv");
    } catch (e) {
      setErr(`Export impossible (seules les requêtes SELECT s'exportent) : ${cleanDuckError(e)}`);
    }
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_260px] gap-4 min-w-0">
      <div className="flex flex-col gap-3 min-w-0">
        <div className="border border-line rounded-md bg-surface overflow-hidden focus-within:border-ink-3">
          <textarea
            value={sql}
            onChange={(e) => setSql(e.target.value)}
            onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); run(); } }}
            spellCheck={false}
            aria-label="Requête SQL"
            rows={7}
            className="w-full block resize-y bg-transparent px-3 py-2.5 font-mono text-[12.5px] leading-[1.6] outline-none min-h-[120px]"
          />
          <div className="flex flex-wrap items-center gap-2 border-t border-line px-2 py-1.5 bg-surface-2">
            <button className={btnPrimary} onClick={run} disabled={running}><Play size={13} /> {running ? "Exécution…" : "Exécuter"}</button>
            <span className="text-[11.5px] text-ink-3 hidden sm:inline">Ctrl/⌘ + Entrée · dialecte DuckDB · exécuté localement</span>
            {res && lastSql && <button className={`${btn} ml-auto`} onClick={doExport}><Download size={13} /> Exporter CSV</button>}
          </div>
        </div>
        {err && <Notice tone="error"><span className="font-mono text-[12px] whitespace-pre-wrap">{err}</span></Notice>}
        {running && !res && <Busy>Exécution dans DuckDB…</Busy>}
        {res && (
          <>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-3 num">
              <span>{fmtInt(res.rows.length)}{res.truncated ? "+" : ""} ligne(s) · {res.columns.length} colonne(s)</span>
              <span>{res.elapsedMs < 1000 ? `${Math.round(res.elapsedMs)} ms` : `${(res.elapsedMs / 1000).toFixed(2)} s`}</span>
              {linked ? <span>Cliquez une ligne pour l’ouvrir dans sa source ({linked.ds.fileName}{linked.ds.sheet ? ` › ${linked.ds.sheet}` : ""}).</span> : <span>Incluez la colonne <code className="font-mono">__row</code> d’une seule table pour relier les résultats à leur ligne source.</span>}
            </div>
            {res.truncated && <Notice tone="warn">Résultat tronqué à {fmtInt(LIMITS.displayRows)} lignes à l’affichage. L’export CSV contient la totalité.</Notice>}
            {res.columns.length === 0 ? (
              <Notice>Instruction exécutée (aucun résultat tabulaire).</Notice>
            ) : (
              <VirtualTable
                columns={res.columns.map((c, i) => ({ key: `${i}:${c.name}`, label: c.name, type: c.type, numeric: c.numeric }))}
                rows={res.rows}
                height="min(56vh, 560px)"
                onRowClick={linked ? (row) => { const r = row[linked.idx]; if (typeof r === "number") onGoToRow({ datasetId: linked.ds.id, row: r }); } : undefined}
                emptyText="La requête ne renvoie aucune ligne."
              />
            )}
          </>
        )}
        {!res && !err && !running && <Placeholder title="Interrogez vos tables en SQL">Les tables importées sont listées à droite. Les requêtes s’exécutent dans DuckDB, dans votre navigateur ; rien n’est envoyé.</Placeholder>}
      </div>

      <aside className="flex flex-col gap-4 min-w-0">
        <div>
          <div className="eyebrow mb-1.5">Tables</div>
          {datasets.length === 0 ? <div className="text-[12px] text-ink-3">Aucune table.</div> : (
            <ul className="flex flex-col gap-1">
              {datasets.map((d) => (
                <li key={d.id}>
                  <button className="text-left w-full text-[12.5px] font-mono hover:text-accent truncate" title={`Insérer ${d.table}`} onClick={() => setSql(`SELECT *\nFROM ${d.table}\nLIMIT 100`)}>{d.table}</button>
                  <div className="text-[11px] text-ink-3 truncate">{d.columns.slice(0, 6).map((c) => c.name).join(", ")}{d.columns.length > 6 ? "…" : ""}</div>
                </li>
              ))}
            </ul>
          )}
          <div className="text-[11px] text-ink-3 mt-2">Nom de colonne avec espaces : entre guillemets doubles, ex. {quoteIdent("Chiffre d'affaires")}.</div>
        </div>
        <div className="min-w-0">
          <div className="flex items-center justify-between mb-1.5">
            <div className="eyebrow flex items-center gap-1"><History size={11} /> Historique</div>
            {history.length > 0 && <button className="text-[11px] text-ink-3 hover:text-down inline-flex items-center gap-1" onClick={() => { setHistory([]); sqlHistoryStore.clear(); }}><Trash2 size={11} /> Vider</button>}
          </div>
          {history.length === 0 ? <div className="text-[12px] text-ink-3">Vos requêtes apparaîtront ici{persist ? "" : " (non conservées après fermeture)"}.</div> : (
            <ul className="flex flex-col divide-y divide-line border border-line rounded-md max-h-[320px] overflow-y-auto scroll-thin">
              {history.map((h, i) => (
                <li key={i}>
                  <button onClick={() => setSql(h.sql)} className="w-full text-left px-2 py-1.5 hover:bg-surface-2">
                    <div className="font-mono text-[11.5px] truncate">{h.sql.replace(/\s+/g, " ")}</div>
                    <div className={`text-[10.5px] num ${h.ok ? "text-ink-3" : "text-down"}`}>{h.ok ? (h.rows != null ? `${fmtInt(h.rows)} ligne(s) · ${Math.round(h.ms ?? 0)} ms` : "enregistrée") : "erreur"}</div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}
