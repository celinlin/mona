"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, Database, FileSpreadsheet, HardDrive, Lock, Trash2, Upload, X } from "lucide-react";
import { PageHeader } from "@/components/ui";
import { engineVersion } from "@/lib/analytics/duckdb";
import { ACCEPT, LIMITS, dropDataset, fmtBytes, importFile, uid, sourceRef } from "@/lib/analytics/importer";
import { clearFiles, deleteFile, listFiles, persistPref, saveFile, sqlHistoryStore, storageEstimate, MAX_PERSIST_BYTES } from "@/lib/analytics/persist";
import type { Dataset, RowRef } from "@/lib/analytics/types";
import { DataTab } from "./DataTab";
import { SqlTab } from "./SqlTab";
import { StatsTab } from "./StatsTab";
import { CorrelationTab } from "./CorrelationTab";
import { RegressionTab } from "./RegressionTab";
import { AnomaliesTab } from "./AnomaliesTab";
import { ProjectionTab } from "./ProjectionTab";
import { Busy, Notice, btn, fmtInt } from "./controls";

const TABS = [
  { id: "data", label: "Données", needs: true },
  { id: "sql", label: "SQL", needs: false },
  { id: "stats", label: "Statistiques", needs: true },
  { id: "corr", label: "Corrélation", needs: true },
  { id: "reg", label: "Régression", needs: true },
  { id: "anom", label: "Anomalies", needs: true },
  { id: "proj", label: "Projection & sensibilité", needs: false },
] as const;
type TabId = (typeof TABS)[number]["id"];

type Job = { id: string; name: string; message: string };

export function AnalyticsWorkspace() {
  const [datasets, setDatasets] = useState<Dataset[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>("data");
  const [visited, setVisited] = useState<Set<TabId>>(new Set(["data"]));
  const [focus, setFocus] = useState<RowRef | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [errors, setErrors] = useState<{ tone: "error" | "warn"; text: string }[]>([]);
  const [persist, setPersist] = useState(false);
  const [estimate, setEstimate] = useState<{ usage: number; quota: number } | null>(null);
  const [engine, setEngine] = useState<{ status: "idle" | "loading" | "ready" | "error"; version?: string; error?: string }>({ status: "idle" });
  const [drag, setDrag] = useState(false);
  const [showWarn, setShowWarn] = useState(false);
  const files = useRef(new Map<string, File>());
  const tables = useRef<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const restored = useRef(false);

  const active = datasets.find((d) => d.id === activeId) ?? null;

  const ensureEngine = useCallback(async () => {
    setEngine((e) => (e.status === "ready" ? e : { status: "loading" }));
    try {
      const v = await engineVersion();
      setEngine({ status: "ready", version: v });
      return true;
    } catch (e) {
      setEngine({ status: "error", error: e instanceof Error ? e.message : String(e) });
      return false;
    }
  }, []);

  const refreshEstimate = useCallback(() => { storageEstimate().then(setEstimate); }, []);

  const ingest = useCallback(async (list: File[], opts: { fileIds?: string[]; persist: boolean }) => {
    if (!list.length) return;
    if (!(await ensureEngine())) return;
    for (let i = 0; i < list.length; i++) {
      const file = list[i];
      const fileId = opts.fileIds?.[i] ?? uid();
      const job: Job = { id: fileId, name: file.name, message: "En attente…" };
      setJobs((j) => [...j, job]);
      try {
        const { datasets: got, skipped } = await importFile(file, fileId, tables.current, (message) => setJobs((j) => j.map((x) => (x.id === fileId ? { ...x, message } : x))));
        files.current.set(fileId, file);
        let persisted = false;
        if (opts.persist) {
          try {
            if (!opts.fileIds) await saveFile(fileId, file);
            persisted = true;
          } catch (e) {
            setErrors((er) => [...er, { tone: "warn", text: e instanceof Error ? e.message : String(e) }]);
          }
        }
        tables.current.push(...got.map((d) => d.table));
        setDatasets((d) => [...d, ...got.map((x) => ({ ...x, persisted }))]);
        if (got[0]) setActiveId((cur) => cur ?? got[0].id);
        if (skipped.length) setErrors((er) => [...er, { tone: "warn", text: `Ignoré : ${skipped.join(" ; ")}` }]);
      } catch (e) {
        setErrors((er) => [...er, { tone: "error", text: e instanceof Error ? e.message : String(e) }]);
      } finally {
        setJobs((j) => j.filter((x) => x.id !== fileId));
      }
    }
    refreshEstimate();
  }, [ensureEngine, refreshEstimate]);

  // restore files kept on this device
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    const on = persistPref.get();
    setPersist(on);
    refreshEstimate();
    if (!on) return;
    listFiles()
      .then((stored) => {
        if (!stored.length) return;
        const fl = stored.map((s) => new File([s.blob], s.name, { type: s.type, lastModified: s.lastModified }));
        return ingest(fl, { fileIds: stored.map((s) => s.id), persist: true });
      })
      .catch((e) => setErrors((er) => [...er, { tone: "error", text: `Restauration impossible : ${e instanceof Error ? e.message : String(e)}` }]));
  }, [ingest, refreshEstimate]);

  const onFiles = (fl: FileList | null) => {
    if (!fl?.length) return;
    ingest(Array.from(fl), { persist });
  };

  const togglePersist = async () => {
    if (!persist) {
      persistPref.set(true);
      setPersist(true);
      const ids = new Set<string>();
      for (const d of datasets) ids.add(d.fileId);
      const failed: string[] = [];
      for (const id of ids) {
        const f = files.current.get(id);
        if (f) await saveFile(id, f).catch((e) => failed.push(e instanceof Error ? e.message : String(e)));
      }
      setDatasets((ds) => ds.map((d) => ({ ...d, persisted: (files.current.get(d.fileId)?.size ?? Infinity) <= MAX_PERSIST_BYTES })));
      if (failed.length) setErrors((er) => [...er, ...failed.map((text) => ({ tone: "warn" as const, text }))]);
    } else {
      if (datasets.some((d) => d.persisted) && !window.confirm("Ne plus conserver les fichiers sur cet appareil ? Les copies enregistrées dans ce navigateur seront supprimées (les tables restent ouvertes jusqu’à la fermeture de la page).")) return;
      persistPref.set(false);
      setPersist(false);
      await clearFiles().catch(() => {});
      sqlHistoryStore.clear();
      setDatasets((ds) => ds.map((d) => ({ ...d, persisted: false })));
    }
    refreshEstimate();
  };

  const removeDataset = async (d: Dataset) => {
    await dropDataset(d.table).catch(() => {});
    tables.current = tables.current.filter((t) => t !== d.table);
    setDatasets((prev) => {
      const next = prev.filter((x) => x.id !== d.id);
      if (!next.some((x) => x.fileId === d.fileId)) {
        files.current.delete(d.fileId);
        deleteFile(d.fileId).catch(() => {});
      }
      return next;
    });
    if (activeId === d.id) setActiveId(datasets.find((x) => x.id !== d.id)?.id ?? null);
    if (focus?.datasetId === d.id) setFocus(null);
    refreshEstimate();
  };

  const clearAll = async () => {
    if (!window.confirm("Tout effacer ? Les tables ouvertes, les fichiers conservés sur cet appareil et l’historique SQL seront supprimés.")) return;
    for (const d of datasets) await dropDataset(d.table).catch(() => {});
    tables.current = [];
    files.current.clear();
    await clearFiles().catch(() => {});
    sqlHistoryStore.clear();
    setDatasets([]);
    setActiveId(null);
    setFocus(null);
    setErrors([]);
    refreshEstimate();
  };

  const goTab = (t: TabId) => {
    setTab(t);
    setVisited((v) => (v.has(t) ? v : new Set(v).add(t)));
  };
  const goToRow = useCallback((r: RowRef) => {
    setActiveId(r.datasetId);
    setFocus(r);
    setTab("data");
    setVisited((v) => (v.has("data") ? v : new Set(v).add("data")));
  }, []);

  const persistedBytes = (() => {
    const ids = new Set(datasets.filter((d) => d.persisted).map((d) => d.fileId));
    let n = 0;
    for (const id of ids) n += files.current.get(id)?.size ?? 0;
    return n;
  })();

  return (
    <div className="max-w-[1480px] mx-auto">
      <PageHeader
        eyebrow="Analytics"
        title="Atelier d’analyse"
        sub={<>Importez des tableaux (CSV, TSV, Parquet, JSON, Excel) et analysez-les : SQL, statistiques, corrélations, régressions, anomalies, projections. <span className="inline-flex items-center gap-1 text-ink"><Lock size={12} className="shrink-0" /> Tout s’exécute dans votre navigateur : vos fichiers ne quittent pas cet appareil.</span></>}
        right={<EngineBadge engine={engine} />}
      />

      <div className="grid grid-cols-1 lg:grid-cols-[272px_minmax(0,1fr)] gap-6 items-start">
        {/* ───────── left: import + datasets ───────── */}
        <aside className="flex flex-col gap-4 min-w-0 lg:sticky lg:top-4">
          <div
            onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); setDrag(false); onFiles(e.dataTransfer.files); }}
            className={`border border-dashed rounded-md px-4 py-5 text-center transition-colors ${drag ? "border-accent bg-accent-soft" : "border-line-strong bg-surface"}`}
          >
            <Upload size={18} className="mx-auto text-ink-3" />
            <div className="text-[13px] mt-2">Déposez des fichiers ici</div>
            <button className={`${btn} mt-2`} onClick={() => inputRef.current?.click()}>Choisir des fichiers</button>
            <input ref={inputRef} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
            <div className="text-[11px] text-ink-3 mt-2 leading-snug">CSV, TSV, Parquet, JSON ≤ {fmtBytes(LIMITS.tabularBytes)} · Excel .xlsx ≤ {fmtBytes(LIMITS.xlsxBytes)} (chaque feuille devient une table)</div>
          </div>

          <div className="border border-line rounded-md bg-surface px-3 py-2.5 flex flex-col gap-2">
            <label className="flex items-start gap-2 cursor-pointer">
              <input type="checkbox" checked={persist} onChange={togglePersist} className="mt-0.5" />
              <span className="min-w-0">
                <span className="text-[13px] font-medium flex items-center gap-1"><HardDrive size={12} /> Conserver sur cet appareil</span>
                <span className="block text-[11.5px] text-ink-3 leading-snug">Copie des fichiers dans ce navigateur (IndexedDB) pour les rouvrir plus tard. Rien n’est envoyé à un serveur. Limite {fmtBytes(MAX_PERSIST_BYTES)} par fichier.</span>
              </span>
            </label>
            {(persist || estimate) && (
              <div className="text-[11px] text-ink-3 num">
                {persist && <>Conservé : {fmtBytes(persistedBytes)}</>}
                {estimate && estimate.quota > 0 && <>{persist ? " · " : ""}Stockage du site : {fmtBytes(estimate.usage)} / {fmtBytes(estimate.quota)}</>}
              </div>
            )}
          </div>

          {jobs.map((j) => (
            <div key={j.id} className="border border-line rounded-md px-3 py-2 bg-surface">
              <div className="text-[12.5px] font-medium truncate">{j.name}</div>
              <Busy>{j.message}</Busy>
            </div>
          ))}
          {errors.map((e, i) => (
            <Notice key={i} tone={e.tone} onClose={() => setErrors((er) => er.filter((_, k) => k !== i))}>{e.text}</Notice>
          ))}

          <div className="min-w-0">
            <div className="flex items-center justify-between mb-1.5">
              <div className="eyebrow">Jeux de données {datasets.length > 0 && <span className="num">({datasets.length})</span>}</div>
              {datasets.length > 0 && <button onClick={clearAll} className="text-[11.5px] text-ink-3 hover:text-down inline-flex items-center gap-1"><Trash2 size={11} /> Tout effacer</button>}
            </div>
            {datasets.length === 0 ? (
              <div className="text-[12px] text-ink-3">Aucun fichier importé.</div>
            ) : (
              <ul className="flex flex-col gap-1 max-h-[232px] overflow-y-auto scroll-thin lg:max-h-none lg:overflow-visible">
                {datasets.map((d) => {
                  const on = d.id === activeId;
                  return (
                    <li key={d.id} className={`group rounded-md border ${on ? "border-ink bg-surface" : "border-transparent hover:bg-surface-2"}`}>
                      <div className="flex items-start gap-2 px-2.5 py-2">
                        <button className="flex-1 min-w-0 text-left" onClick={() => setActiveId(d.id)} aria-current={on}>
                          <div className="flex items-center gap-1.5 text-[13px] font-medium min-w-0">
                            {d.format === "xlsx" ? <FileSpreadsheet size={13} className="shrink-0 text-ink-3" /> : <Database size={13} className="shrink-0 text-ink-3" />}
                            <span className="font-mono text-[12.5px] truncate">{d.table}</span>
                          </div>
                          <div className="text-[11px] text-ink-3 truncate mt-0.5">{d.fileName}{d.sheet ? ` › ${d.sheet}` : ""}</div>
                          <div className="text-[11px] text-ink-3 num mt-0.5">
                            {fmtInt(d.rowCount)} l. × {d.columns.length} col. · {fmtBytes(d.sizeBytes)}
                            {d.persisted && <> · conservé</>}
                            {(d.warnings.length > 0) && <span className="text-warn"> · {d.warnings.length} avert.</span>}
                          </div>
                        </button>
                        <button onClick={() => removeDataset(d)} aria-label={`Retirer ${d.table}`} className="p-1 text-ink-3 hover:text-down opacity-70 group-hover:opacity-100"><X size={13} /></button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>

        {/* ───────── main ───────── */}
        <div className="min-w-0 flex flex-col gap-4">
          {active && (
            <div className="flex flex-col gap-2 min-w-0">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h2 className="display text-[24px] leading-tight truncate max-w-full">{active.sheet ?? active.fileName}</h2>
                <div className="text-[12px] text-ink-3 num">
                  {sourceRef(active)} · table <code className="font-mono text-ink-2">{active.table}</code> · {fmtInt(active.rowCount)} lignes · {active.columns.length} colonnes · {active.columns.reduce((s, c) => s + c.nulls, 0).toLocaleString("fr-FR")} valeurs manquantes · importé en {(active.loadMs / 1000).toFixed(1)} s
                </div>
              </div>
              {(active.warnings.length > 0 || active.rejected.length > 0) && (
                <div className="border border-warn/40 bg-warn-soft rounded-md">
                  <button onClick={() => setShowWarn((v) => !v)} className="w-full flex items-center gap-2 px-3 py-2 text-[12.5px] text-left" aria-expanded={showWarn}>
                    <AlertTriangle size={13} className="text-warn shrink-0" />
                    <span className="flex-1 min-w-0 truncate">{active.warnings[0] ?? "Lignes rejetées à l’import"}{active.warnings.length > 1 ? ` (+${active.warnings.length - 1})` : ""}</span>
                    <ChevronDown size={13} className={`shrink-0 transition-transform ${showWarn ? "rotate-180" : ""}`} />
                  </button>
                  {showWarn && (
                    <div className="px-3 pb-3 flex flex-col gap-2 text-[12.5px]">
                      <ul className="list-disc pl-5 flex flex-col gap-0.5">{active.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
                      {active.rejected.length > 0 && (
                        <div className="overflow-x-auto scroll-thin border border-line rounded-md bg-surface max-h-[220px]">
                          <table className="w-full text-[12px] min-w-[480px]">
                            <thead className="bg-surface-2 sticky top-0"><tr><th className="text-left font-medium px-2 py-1">Ligne du fichier</th><th className="text-left font-medium px-2 py-1">Colonne</th><th className="text-left font-medium px-2 py-1">Erreur</th></tr></thead>
                            <tbody>{active.rejected.map((r, i) => <tr key={i} className="border-t border-line"><td className="px-2 py-1 num">{r.line ?? "—"}</td><td className="px-2 py-1">{r.column ?? "—"}</td><td className="px-2 py-1 text-ink-2">{r.message}</td></tr>)}</tbody>
                          </table>
                          {active.rejectedCount > active.rejected.length && <div className="px-2 py-1 text-[11px] text-ink-3">{active.rejected.length} premières sur {fmtInt(active.rejectedCount)}.</div>}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="border-b border-line overflow-x-auto scroll-thin -mx-4 px-4 lg:mx-0 lg:px-0" role="tablist" aria-label="Outils d’analyse">
            <div className="flex gap-1 min-w-max">
              {TABS.map((t) => (
                <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => goTab(t.id)} className={`h-9 px-3 text-[13px] border-b-2 -mb-px whitespace-nowrap ${tab === t.id ? "border-accent text-ink font-medium" : "border-transparent text-ink-2 hover:text-ink"}`}>{t.label}</button>
              ))}
            </div>
          </div>

          <div className="min-w-0 relative">
            {TABS.filter((t) => visited.has(t.id)).map((t) => (
              // inactive panels stay mounted (results kept) but out of layout; not display:none so charts keep a width
              <div key={t.id} role="tabpanel" aria-hidden={tab !== t.id} inert={tab !== t.id} data-active={tab === t.id} className={tab === t.id ? "" : "invisible absolute inset-x-0 top-0 h-0 overflow-hidden pointer-events-none"}>
                {t.needs && !active ? (
                  <EmptyWorkspace engine={engine.status} />
                ) : t.id === "data" && active ? (
                  <DataTab key={active.id} ds={active} focus={focus?.datasetId === active.id ? { row: focus.row, column: focus.column } : null} onClearFocus={() => setFocus(null)} />
                ) : t.id === "sql" ? (
                  <SqlTab datasets={datasets} active={active} persist={persist} onGoToRow={goToRow} />
                ) : t.id === "stats" && active ? (
                  <StatsTab key={active.id} ds={active} />
                ) : t.id === "corr" && active ? (
                  <CorrelationTab key={active.id} ds={active} onGoToRow={goToRow} />
                ) : t.id === "reg" && active ? (
                  <RegressionTab key={active.id} ds={active} onGoToRow={goToRow} />
                ) : t.id === "anom" && active ? (
                  <AnomaliesTab key={active.id} ds={active} onGoToRow={goToRow} />
                ) : t.id === "proj" ? (
                  <ProjectionTab ds={active} />
                ) : null}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function EngineBadge({ engine }: { engine: { status: string; version?: string; error?: string } }) {
  const txt = engine.status === "ready" ? `Moteur local DuckDB ${engine.version ?? ""} · prêt` : engine.status === "loading" ? "Chargement du moteur local…" : engine.status === "error" ? "Moteur indisponible" : "Moteur local DuckDB · chargé à la demande";
  return (
    <div className={`text-[11.5px] num flex items-center gap-1.5 ${engine.status === "error" ? "text-down" : "text-ink-3"}`} title={engine.error}>
      <span className={`inline-block w-1.5 h-1.5 rounded-full ${engine.status === "ready" ? "bg-up" : engine.status === "error" ? "bg-down" : "bg-ink-3"}`} />
      {txt}
    </div>
  );
}

function EmptyWorkspace({ engine }: { engine: string }) {
  return (
    <div className="border border-dashed border-line-strong rounded-md px-6 py-10 max-w-2xl">
      <div className="display text-[22px]">Aucun jeu de données</div>
      <p className="text-[13.5px] text-ink-2 mt-2">Importez un ou plusieurs fichiers depuis le panneau de gauche. Chaque fichier (ou chaque feuille Excel) devient une table interrogeable, avec son schéma, ses types détectés et le décompte des valeurs manquantes.</p>
      <ul className="text-[12.5px] text-ink-2 mt-3 flex flex-col gap-1 list-disc pl-5">
        <li>Calculs déterministes et testés (pas de génération par IA) ; chaque résultat renvoie à sa ligne source.</li>
        <li>Les valeurs manquantes restent manquantes : elles sont exclues et comptées, jamais remplacées par zéro.</li>
        <li>Le moteur (DuckDB-WASM, ~35 Mo) est servi par ce site et mis en cache par le navigateur ; il ne contacte aucun service externe.</li>
      </ul>
      {engine === "error" && <div className="mt-4"><Notice tone="error">Le moteur DuckDB n’a pas pu démarrer. Vérifiez que les fichiers /duckdb/*.wasm sont présents (npm run postinstall) et que le navigateur prend en charge WebAssembly.</Notice></div>}
    </div>
  );
}
