/**
 * File → DuckDB table(s). Everything happens in the browser: CSV/TSV/Parquet/JSON are read
 * by DuckDB (in its worker) straight from the File handle; XLSX is parsed in xlsx.worker.ts.
 */
import { ensureExtension, exec, queryRows, registerBuffer, registerFileHandle, dropFile, runQuery } from "./duckdb";
import { quoteIdent, quoteLiteral, tableNameFor, isNumericType, ROW_COL } from "./sql";
import type { ColumnInfo, Dataset, RejectedLine, SourceFormat } from "./types";
import type { XlsxWorkerResponse, XlsxSheetOut } from "./xlsx.worker";

export const LIMITS = {
  /** CSV / TSV / JSON / Parquet: materialised in DuckDB-WASM memory (≈ 4 Go max adressables) */
  tabularBytes: 512 * 1024 * 1024,
  xlsxBytes: 50 * 1024 * 1024,
  xlsxRowsPerSheet: 1_048_576,
  /** rows displayed in a grid (export always covers the full result) */
  displayRows: 50_000,
  /** rows loaded for statistics */
  analysisRows: 1_000_000,
  /** below this size CSV type detection reads the whole file (no rejected rows due to sampling) */
  fullSniffBytes: 64 * 1024 * 1024,
};

export const ACCEPT = ".csv,.tsv,.txt,.parquet,.json,.jsonl,.ndjson,.xlsx,.xlsm";

export function detectFormat(name: string): SourceFormat | null {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (ext === "csv" || ext === "txt") return "csv";
  if (ext === "tsv") return "tsv";
  if (ext === "parquet") return "parquet";
  if (ext === "json" || ext === "jsonl" || ext === "ndjson") return "json";
  if (ext === "xlsx" || ext === "xlsm") return "xlsx";
  return null;
}

export const uid = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`).replace(/-/g, "").slice(0, 16);

const dec1 = (v: number) => v.toLocaleString("fr-FR", { maximumFractionDigits: 1 });
export const fmtBytes = (n: number) => (n >= 1024 ** 3 ? `${dec1(n / 1024 ** 3)} Go` : n >= 1024 ** 2 ? `${dec1(n / 1024 ** 2)} Mo` : n >= 1024 ? `${Math.round(n / 1024)} Ko` : `${n} o`);

async function profile(table: string): Promise<{ columns: ColumnInfo[]; rowCount: number }> {
  const desc = await queryRows<{ column_name: string; column_type: string }>(`DESCRIBE ${quoteIdent(table)}`);
  const cols = desc.filter((d) => d.column_name !== ROW_COL);
  const parts = [`count(*) AS "n"`, ...cols.map((c, i) => `count(*) - count(${quoteIdent(c.column_name)}) AS "c${i}"`)];
  const [counts] = await queryRows<Record<string, number>>(`SELECT ${parts.join(", ")} FROM ${quoteIdent(table)}`);
  return {
    rowCount: Number(counts.n),
    columns: cols.map((c, i) => ({ name: c.column_name, type: c.column_type, numeric: isNumericType(c.column_type), nulls: Number(counts[`c${i}`]) })),
  };
}

async function readRejects(rej: string): Promise<{ list: RejectedLine[]; count: number }> {
  try {
    const [{ n }] = await queryRows<{ n: number }>(`SELECT count(*) AS n FROM ${rej}`);
    const list = await queryRows<{ line: number | null; column_name: string | null; error_message: string }>(`SELECT line, column_name, error_message FROM ${rej} ORDER BY line LIMIT 200`);
    return { count: Number(n), list: list.map((r) => ({ line: r.line == null ? null : Number(r.line), column: r.column_name, message: String(r.error_message) })) };
  } catch {
    return { count: 0, list: [] };
  }
}

function readerFor(format: SourceFormat, src: string, size: number, rejects?: { table: string; scan: string }): string {
  const lit = quoteLiteral(src);
  if (format === "parquet") return `read_parquet(${lit})`;
  if (format === "json") return `read_json_auto(${lit})`;
  const opts = ["header = true", "auto_detect = true"];
  if (format === "tsv") opts.push("delim = '\\t'");
  if (size <= LIMITS.fullSniffBytes) opts.push("sample_size = -1");
  if (rejects) opts.push("store_rejects = true", `rejects_table = '${rejects.table}'`, `rejects_scan = '${rejects.scan}'`);
  return `read_csv(${lit}, ${opts.join(", ")})`;
}

export type ImportProgress = (message: string) => void;

/** Import one file; returns one dataset (or one per sheet for XLSX). */
export async function importFile(file: File, fileId: string, taken: string[], onProgress: ImportProgress = () => {}): Promise<{ datasets: Dataset[]; skipped: string[] }> {
  const format = detectFormat(file.name);
  if (!format) throw new Error(`« ${file.name} » : format non pris en charge (CSV, TSV, Parquet, JSON, XLSX).`);
  if (format === "xlsx") {
    if (file.size > LIMITS.xlsxBytes) throw new Error(`« ${file.name} » fait ${fmtBytes(file.size)} : la limite pour un classeur Excel est ${fmtBytes(LIMITS.xlsxBytes)}. Exportez la feuille en CSV ou Parquet.`);
    return importXlsx(file, fileId, taken, onProgress);
  }
  if (file.size > LIMITS.tabularBytes) throw new Error(`« ${file.name} » fait ${fmtBytes(file.size)} : la limite est ${fmtBytes(LIMITS.tabularBytes)} par fichier dans le navigateur.`);
  const t0 = performance.now();
  const table = tableNameFor(file.name, taken);
  const src = `src_${fileId}.${format === "tsv" ? "tsv" : format}`;
  onProgress(`Lecture de « ${file.name} » (${fmtBytes(file.size)})…`);
  if (format === "parquet" || format === "json") await ensureExtension(format);
  await registerFileHandle(src, file);
  const warnings: string[] = [];
  let rejected: { list: RejectedLine[]; count: number } = { list: [], count: 0 };
  try {
    const create = (reader: string) => exec(`CREATE TABLE ${quoteIdent(table)} AS SELECT CAST(row_number() OVER () AS BIGINT) AS ${quoteIdent(ROW_COL)}, * FROM ${reader}`);
    if (format === "csv" || format === "tsv") {
      const rej = { table: `rej_${fileId}`, scan: `rejscan_${fileId}` };
      try {
        await create(readerFor(format, src, file.size, rej));
        rejected = await readRejects(rej.table);
      } catch (e) {
        if (!/store_rejects|rejects_/i.test(String(e))) throw e;
        await create(readerFor(format, src, file.size));
      } finally {
        await exec(`DROP TABLE IF EXISTS ${rej.table}; DROP TABLE IF EXISTS ${rej.scan}`).catch(() => {});
      }
      if (file.size > LIMITS.fullSniffBytes) warnings.push(`Types détectés sur un échantillon (fichier > ${fmtBytes(LIMITS.fullSniffBytes)}) : les lignes incompatibles sont rejetées et listées.`);
    } else {
      await create(readerFor(format, src, file.size));
    }
  } catch (e) {
    throw new Error(`Import de « ${file.name} » impossible : ${cleanDuckError(e)}`);
  } finally {
    await dropFile(src);
  }
  onProgress(`Profil des colonnes de « ${file.name} »…`);
  const { columns, rowCount } = await profile(table);
  const headerless = (format === "csv" || format === "tsv") && columns.length > 0 && columns.every((c) => /^column\d+$/.test(c.name));
  if (headerless) warnings.push("Aucune ligne d'en-tête détectée : colonnes nommées column0, column1…");
  if (rejected.count) warnings.push(`${rejected.count.toLocaleString("fr-FR")} ligne(s) rejetée(s) à la lecture (voir le détail) : elles ne figurent pas dans la table.`);
  const exactLines = (format === "csv" || format === "tsv") && rejected.count === 0;
  return {
    skipped: [],
    datasets: [{
      id: uid(), fileId, table, fileName: file.name, sheet: null, format, sizeBytes: file.size, rowCount, columns,
      rowLabel: format === "parquet" ? "n° d'enregistrement Parquet" : format === "json" ? "n° d'enregistrement JSON" : "n° d'enregistrement CSV",
      rowToSourceLine: exactLines ? (headerless ? 0 : 1) : null,
      warnings, rejected: rejected.list, rejectedCount: rejected.count, truncatedRows: 0, loadMs: performance.now() - t0, persisted: false,
    }],
  };
}

function parseInWorker(buffer: ArrayBuffer, onProgress: ImportProgress): Promise<XlsxSheetOut[]> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL("./xlsx.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent<XlsxWorkerResponse>) => {
      const m = e.data;
      if (m.type === "progress") onProgress(m.message);
      else {
        w.terminate();
        if (m.type === "done") resolve(m.sheets);
        else reject(new Error(m.message));
      }
    };
    w.onerror = (e) => { w.terminate(); reject(new Error(e.message || "Le worker XLSX a échoué (mémoire insuffisante ?)")); };
    w.postMessage({ buffer, maxRowsPerSheet: LIMITS.xlsxRowsPerSheet }, [buffer]);
  });
}

async function importXlsx(file: File, fileId: string, taken: string[], onProgress: ImportProgress): Promise<{ datasets: Dataset[]; skipped: string[] }> {
  const t0 = performance.now();
  onProgress(`Décompression de « ${file.name} »…`);
  const sheets = await parseInWorker(await file.arrayBuffer(), onProgress);
  const datasets: Dataset[] = [];
  const skipped: string[] = [];
  const names = [...taken];
  for (let i = 0; i < sheets.length; i++) {
    const s = sheets[i];
    if (!s.header.length) { skipped.push(`${file.name} › ${s.name} (feuille vide)`); continue; }
    const table = tableNameFor(file.name, names, s.name);
    names.push(table);
    const src = `src_${fileId}_${i}.csv`;
    onProgress(`Chargement de la feuille « ${s.name} » dans DuckDB…`);
    await registerBuffer(src, s.csv);
    const cols = [`${quoteLiteral(ROW_COL)}: 'BIGINT'`, ...s.header.map((h, j) => `${quoteLiteral(h)}: '${s.types[j]}'`)].join(", ");
    try {
      await exec(`CREATE TABLE ${quoteIdent(table)} AS SELECT * FROM read_csv(${quoteLiteral(src)}, header = true, auto_detect = false, delim = ',', quote = '"', escape = '"', columns = {${cols}}, dateformat = '%Y-%m-%d', timestampformat = '%Y-%m-%d %H:%M:%S', null_padding = true)`);
    } catch (e) {
      throw new Error(`Feuille « ${s.name} » : ${cleanDuckError(e)}`);
    } finally {
      await dropFile(src);
    }
    const { columns, rowCount } = await profile(table);
    const warnings: string[] = [];
    if (s.truncatedRows) warnings.push(`${s.truncatedRows.toLocaleString("fr-FR")} ligne(s) au-delà de la limite de ${LIMITS.xlsxRowsPerSheet.toLocaleString("fr-FR")} non importées.`);
    if (s.errors) warnings.push(`${s.errors.toLocaleString("fr-FR")} cellule(s) en erreur Excel (#N/A, #DIV/0!…) importée(s) comme valeurs manquantes.`);
    if (s.formulas) warnings.push(`${s.formulas.toLocaleString("fr-FR")} formule(s) : valeurs telles qu'enregistrées par Excel, non recalculées.`);
    if (s.mixedColumns.length) warnings.push(`Colonnes mêlant nombres et texte, importées en texte : ${s.mixedColumns.slice(0, 6).join(", ")}${s.mixedColumns.length > 6 ? "…" : ""}.`);
    if (s.headerRow == null) warnings.push("Pas de ligne d'en-tête textuelle : colonnes nommées d'après les lettres Excel (A, B, C…).");
    datasets.push({
      id: uid(), fileId, table, fileName: file.name, sheet: s.name, format: "xlsx", sizeBytes: file.size, rowCount, columns,
      rowLabel: "ligne Excel", rowToSourceLine: 0, warnings, rejected: [], rejectedCount: 0, truncatedRows: s.truncatedRows,
      loadMs: performance.now() - t0, persisted: false,
    });
  }
  if (!datasets.length && !skipped.length) skipped.push(`${file.name} (aucune feuille de calcul)`);
  return { datasets, skipped };
}

export async function dropDataset(table: string): Promise<void> {
  await exec(`DROP TABLE IF EXISTS ${quoteIdent(table)}`);
}

export function cleanDuckError(e: unknown): string {
  const s = e instanceof Error ? e.message : String(e);
  return s.replace(/^(Error: )+/, "").replace(/\s+LINE \d+:[\s\S]*$/, "").trim();
}

/** Human-readable pointer to a cell in the source file. */
export function sourceRef(ds: Pick<Dataset, "fileName" | "sheet" | "rowLabel" | "rowToSourceLine">, row?: number | null, column?: string | null): string {
  const parts = [ds.fileName];
  if (ds.sheet) parts.push(`feuille « ${ds.sheet} »`);
  if (row != null) parts.push(ds.rowToSourceLine != null ? `ligne ${row + ds.rowToSourceLine}` : `${ds.rowLabel} ${row}`);
  if (column) parts.push(`colonne « ${column} »`);
  return parts.join(" › ");
}

export async function countRows(table: string, where: string | null): Promise<number> {
  const r = await runQuery(`SELECT count(*) FROM ${quoteIdent(table)}${where ? ` WHERE ${where}` : ""}`, 1);
  return Number(r.rows[0]?.[0] ?? 0);
}
