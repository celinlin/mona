"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Columns3, Download, ListTree, X } from "lucide-react";
import { runQuery, exportCsv, type QueryResult } from "@/lib/analytics/duckdb";
import { buildFilterClause, quoteIdent, ROW_COL } from "@/lib/analytics/sql";
import { LIMITS, countRows, cleanDuckError, sourceRef } from "@/lib/analytics/importer";
import type { Dataset } from "@/lib/analytics/types";
import { VirtualTable, type Sort, type VCol } from "./VirtualTable";
import { Busy, Notice, btn, fmtInt } from "./controls";

export function downloadBytes(bytes: Uint8Array | string, name: string, type = "text/csv;charset=utf-8") {
  const blob = new Blob([bytes as BlobPart], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function DataTab({ ds, focus, onClearFocus }: { ds: Dataset; focus: { row: number; column?: string } | null; onClearFocus: () => void }) {
  const [visible, setVisible] = useState<string[]>(() => ds.columns.map((c) => c.name));
  const [sort, setSort] = useState<Sort>(null);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [debounced, setDebounced] = useState<Record<string, string>>({});
  const [res, setRes] = useState<QueryResult | null>(null);
  const [count, setCount] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [chooser, setChooser] = useState(false);
  const [schema, setSchema] = useState(false);
  const reqId = useRef(0);

  // jump to a source row requested from another tab
  useEffect(() => {
    if (focus) {
      const f = { [ROW_COL]: `= ${focus.row}` };
      setFilters(f);
      setDebounced(f);
      if (focus.column && !visible.includes(focus.column)) setVisible((v) => [...v, focus.column!]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(filters), 300);
    return () => clearTimeout(t);
  }, [filters]);

  const colInfo = useMemo(() => new Map(ds.columns.map((c) => [c.name, c])), [ds.columns]);
  const shown = useMemo(() => ds.columns.filter((c) => visible.includes(c.name)).map((c) => c.name), [ds.columns, visible]);

  const where = useMemo(() => {
    const parts = Object.entries(debounced)
      .map(([k, v]) => buildFilterClause(k, v, k === ROW_COL || !!colInfo.get(k)?.numeric))
      .filter(Boolean);
    return parts.length ? parts.join(" AND ") : null;
  }, [debounced, colInfo]);

  const baseSql = useMemo(() => {
    const cols = [ROW_COL, ...shown].map(quoteIdent).join(", ");
    const order = sort ? `${quoteIdent(sort.key)} ${sort.dir === "asc" ? "ASC" : "DESC"} NULLS LAST, ${quoteIdent(ROW_COL)}` : quoteIdent(ROW_COL);
    return `SELECT ${cols} FROM ${quoteIdent(ds.table)}${where ? ` WHERE ${where}` : ""} ORDER BY ${order}`;
  }, [shown, sort, where, ds.table]);

  useEffect(() => {
    const id = ++reqId.current;
    setLoading(true);
    setErr(null);
    Promise.all([runQuery(baseSql, LIMITS.displayRows), countRows(ds.table, where)])
      .then(([r, n]) => {
        if (id !== reqId.current) return;
        setRes(r);
        setCount(n);
      })
      .catch((e) => id === reqId.current && setErr(cleanDuckError(e)))
      .finally(() => id === reqId.current && setLoading(false));
  }, [baseSql, where, ds.table]);

  const vcols: VCol[] = useMemo(() => [
    { key: ROW_COL, label: ds.format === "xlsx" ? "Ligne" : "N°", numeric: true, type: ds.rowLabel },
    ...shown.map((n) => ({ key: n, label: n, type: colInfo.get(n)?.type, numeric: colInfo.get(n)?.numeric })),
  ], [shown, colInfo, ds.format, ds.rowLabel]);

  const doExport = async () => {
    setExporting(true);
    try {
      const sql = `SELECT ${[ROW_COL, ...shown].map(quoteIdent).join(", ")} FROM ${quoteIdent(ds.table)}${where ? ` WHERE ${where}` : ""}${sort ? ` ORDER BY ${quoteIdent(sort.key)} ${sort.dir.toUpperCase()} NULLS LAST` : ` ORDER BY ${quoteIdent(ROW_COL)}`}`;
      downloadBytes(await exportCsv(sql), `${ds.table}${where ? "_filtre" : ""}.csv`);
    } catch (e) {
      setErr(cleanDuckError(e));
    } finally {
      setExporting(false);
    }
  };

  const activeFilters = Object.entries(filters).filter(([, v]) => v.trim());
  const focusRow = focus?.row;

  return (
    <div className="flex flex-col gap-3 min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <button className={btn} onClick={() => setChooser((v) => !v)} aria-expanded={chooser}><Columns3 size={13} /> Colonnes <span className="text-ink-3 num">{shown.length}/{ds.columns.length}</span></button>
          {chooser && (
            <div className="absolute z-30 mt-1 w-[260px] max-h-[320px] overflow-y-auto scroll-thin panel !rounded-md p-2 shadow-[var(--shadow)]">
              <div className="flex justify-between text-[11.5px] text-ink-3 px-1 pb-1.5 border-b border-line mb-1">
                <button className="hover:text-ink" onClick={() => setVisible(ds.columns.map((c) => c.name))}>Toutes</button>
                <button className="hover:text-ink" onClick={() => setVisible([])}>Aucune</button>
                <button className="hover:text-ink" onClick={() => setChooser(false)}>Fermer</button>
              </div>
              {ds.columns.map((c) => (
                <label key={c.name} className="flex items-center gap-2 px-1 py-1 text-[12.5px] rounded hover:bg-surface-2 cursor-pointer">
                  <input type="checkbox" checked={visible.includes(c.name)} onChange={() => setVisible((v) => (v.includes(c.name) ? v.filter((x) => x !== c.name) : [...v, c.name]))} />
                  <span className="truncate flex-1">{c.name}</span>
                  <span className="text-[10.5px] text-ink-3 uppercase">{c.type.split("(")[0]}</span>
                </label>
              ))}
            </div>
          )}
        </div>
        <button className={btn} onClick={() => setSchema((v) => !v)} aria-expanded={schema}><ListTree size={13} /> Schéma</button>
        <button className={btn} onClick={doExport} disabled={exporting || !shown.length}><Download size={13} /> {exporting ? "Export…" : "Exporter CSV"}</button>
        {activeFilters.length > 0 && (
          <button className={btn} onClick={() => { setFilters({}); setDebounced({}); onClearFocus(); }}><X size={13} /> Effacer les filtres</button>
        )}
        <div className="ml-auto text-[12px] text-ink-3 num">
          {count != null && (where ? <>{fmtInt(count)} / {fmtInt(ds.rowCount)} lignes filtrées</> : <>{fmtInt(ds.rowCount)} lignes</>)}
        </div>
      </div>

      {focusRow != null && (
        <Notice onClose={() => { setFilters({}); setDebounced({}); onClearFocus(); }}>
          Ligne source : <strong>{sourceRef(ds, focusRow, focus?.column)}</strong>
        </Notice>
      )}

      {schema && <SchemaPanel ds={ds} />}

      {err && <Notice tone="error">{err}</Notice>}
      {res?.truncated && (
        <Notice tone="warn">Affichage limité aux {fmtInt(LIMITS.displayRows)} premières lignes{count != null ? ` sur ${fmtInt(count)}` : ""}. Filtrez ou exportez en CSV pour obtenir la totalité (l’export n’est pas tronqué).</Notice>
      )}
      {loading && !res ? (
        <Busy>Lecture de la table…</Busy>
      ) : res ? (
        <div className={loading ? "opacity-60 transition-opacity" : ""}>
          <VirtualTable
            columns={vcols}
            rows={res.rows}
            sort={sort}
            onSort={setSort}
            filters={filters}
            onFilter={(k, v) => setFilters((f) => ({ ...f, [k]: v }))}
            highlightRow={focusRow != null ? (r) => r[0] === focusRow : undefined}
            highlightCol={focus?.column}
            height="min(62vh, 640px)"
            firstColLabel={ds.rowLabel}
            emptyText={where ? "Aucune ligne ne correspond aux filtres." : "Table vide."}
          />
        </div>
      ) : null}
      <div className="text-[11.5px] text-ink-3">
        Filtres : texte = « contient » ; colonnes numériques : <span className="num">&gt; 10</span>, <span className="num">&lt;= 2,5</span>, <span className="num">= 3</span>, <span className="num">10..20</span> ; <span className="num">null</span> / <span className="num">!null</span> pour les valeurs manquantes. Première colonne : {ds.rowLabel}{ds.rowToSourceLine ? ` (ligne du fichier = n° + ${ds.rowToSourceLine})` : ""}.
      </div>
    </div>
  );
}

function SchemaPanel({ ds }: { ds: Dataset }) {
  return (
    <div className="border border-line rounded-md bg-surface overflow-x-auto scroll-thin">
      <table className="w-full text-[12.5px] min-w-[520px]">
        <thead className="bg-surface-2 text-ink-2">
          <tr>
            <th className="text-left font-medium px-3 py-1.5 sticky left-0 bg-surface-2">Colonne</th>
            <th className="text-left font-medium px-3 py-1.5">Type détecté</th>
            <th className="text-right font-medium px-3 py-1.5">Valeurs manquantes</th>
            <th className="text-right font-medium px-3 py-1.5">% manquant</th>
            <th className="text-left font-medium px-3 py-1.5 w-[30%]"><span className="sr-only">Barre</span></th>
          </tr>
        </thead>
        <tbody>
          {ds.columns.map((c) => {
            const pct = ds.rowCount ? c.nulls / ds.rowCount : 0;
            return (
              <tr key={c.name} className="border-t border-line">
                <td className="px-3 py-1.5 sticky left-0 bg-surface max-w-[260px] truncate">{c.name}</td>
                <td className="px-3 py-1.5 text-ink-2 font-mono text-[11.5px]">{c.type}</td>
                <td className="px-3 py-1.5 text-right num">{fmtInt(c.nulls)}</td>
                <td className={`px-3 py-1.5 text-right num ${pct > 0.2 ? "text-warn" : "text-ink-2"}`}>{(pct * 100).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} %</td>
                <td className="px-3 py-1.5"><div className="h-1.5 bg-surface-2 rounded-sm overflow-hidden"><div className="h-full bg-ink-3" style={{ width: `${pct * 100}%` }} /></div></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
