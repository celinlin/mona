/**
 * DuckDB-WASM, self-hosted (public/duckdb/, copied by scripts/copy-duckdb.mjs).
 * Instantiated lazily, client-side only, inside DuckDB's own Web Worker.
 * No network access at runtime: no CDN, no remote extension download.
 */
import type { AsyncDuckDB, AsyncDuckDBConnection } from "@duckdb/duckdb-wasm";
import { quoteIdent, ROW_COL } from "./sql";

export type Cell = string | number | boolean | null;
export type ResultColumn = { name: string; type: string; numeric: boolean };
export type QueryResult = { columns: ResultColumn[]; rows: Cell[][]; truncated: boolean; elapsedMs: number };

type Engine = { db: AsyncDuckDB; conn: AsyncDuckDBConnection; mod: typeof import("@duckdb/duckdb-wasm"); version: string };

let enginePromise: Promise<Engine> | null = null;

function assetUrl(file: string) {
  return new URL(`/duckdb/${file}`, window.location.origin).toString();
}

export function getEngine(): Promise<Engine> {
  if (typeof window === "undefined") return Promise.reject(new Error("DuckDB ne s'exécute que dans le navigateur."));
  if (!enginePromise) {
    enginePromise = (async () => {
      const mod = await import("@duckdb/duckdb-wasm/dist/duckdb-browser.mjs");
      const bundle = await mod.selectBundle({
        mvp: { mainModule: assetUrl("duckdb-mvp.wasm"), mainWorker: assetUrl("duckdb-browser-mvp.worker.js") },
        eh: { mainModule: assetUrl("duckdb-eh.wasm"), mainWorker: assetUrl("duckdb-browser-eh.worker.js") },
      });
      const worker = new Worker(bundle.mainWorker!);
      const db = new mod.AsyncDuckDB(new mod.VoidLogger(), worker);
      await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
      await db.open({ query: { castBigIntToDouble: true, castDecimalToDouble: true } });
      const conn = await db.connect();
      // Extensions (parquet, json) are self-hosted under /duckdb/extensions (downloaded at install time by
      // scripts/copy-duckdb.mjs). Point every extension repository at our own origin: never extensions.duckdb.org.
      const repo = new URL("/duckdb/extensions", window.location.origin).toString().replace(/'/g, "");
      for (const s of [`SET custom_extension_repository = '${repo}'`, `SET autoinstall_extension_repository = '${repo}'`]) {
        try { await conn.query(s); } catch { /* setting absent in this build */ }
      }
      const version = await db.getVersion().catch(() => "?");
      return { db, conn, mod, version };
    })().catch((e) => {
      enginePromise = null;
      throw e;
    });
  }
  return enginePromise;
}

/* Serialize statements on the single connection. */
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: (e: Engine) => Promise<T>): Promise<T> {
  const run = chain.then(() => getEngine()).then(fn);
  chain = run.catch(() => undefined);
  return run;
}

/* ───────────── Arrow → plain JS ───────────── */

type ArrowType = { typeId: number; unit?: number; toString(): string };
type ArrowField = { name: string; type: ArrowType };
type ArrowVector = { get(i: number): unknown; length: number };
type ArrowBatch = { numRows: number; schema: { fields: ArrowField[] }; getChildAt(i: number): ArrowVector | null };

const pad = (n: number) => String(n).padStart(2, "0");
function isoDate(ms: number) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
function isoDateTime(ms: number) {
  const d = new Date(ms);
  const frac = d.getUTCMilliseconds();
  return `${isoDate(ms)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}${frac ? `.${String(frac).padStart(3, "0")}` : ""}`;
}

function friendlyType(t: ArrowType): string {
  switch (t.typeId) {
    case 2: return "INTEGER";
    case 3: return "DOUBLE";
    case 5: case 20: return "VARCHAR";
    case 6: return "BOOLEAN";
    case 7: return "DECIMAL";
    case 8: return "DATE";
    case 9: return "TIME";
    case 10: return "TIMESTAMP";
    case 11: case 18: return "INTERVAL";
    case 12: case 16: return "LIST";
    case 13: return "STRUCT";
    case 17: return "MAP";
    default: return t.toString().toUpperCase();
  }
}

function convert(v: unknown, t: ArrowType): Cell {
  if (v == null) return null;
  switch (t.typeId) {
    case 8: return typeof v === "number" ? isoDate(v) : String(v);
    case 10: return typeof v === "number" ? isoDateTime(v) : String(v);
  }
  if (typeof v === "number" || typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "bigint") return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  if (v instanceof Date) return isoDateTime(v.getTime());
  if (v instanceof Uint8Array) return `<binaire ${v.length} o>`;
  try {
    const j = (v as { toJSON?: () => unknown }).toJSON ? (v as { toJSON: () => unknown }).toJSON() : v;
    return JSON.stringify(j, (_, x) => (typeof x === "bigint" ? x.toString() : x));
  } catch {
    return String(v);
  }
}

function collect(batches: ArrowBatch[], fields: ArrowField[], cap: number): Cell[][] {
  const rows: Cell[][] = [];
  for (const b of batches) {
    const vecs = fields.map((_, i) => b.getChildAt(i));
    for (let r = 0; r < b.numRows && rows.length < cap; r++) {
      const row = new Array<Cell>(fields.length);
      for (let c = 0; c < fields.length; c++) row[c] = convert(vecs[c]?.get(r), fields[c].type);
      rows.push(row);
    }
    if (rows.length >= cap) break;
  }
  return rows;
}

/** Run SQL; reads at most `cap` rows (streamed), reports truncation. */
export function runQuery(sql: string, cap = 50_000): Promise<QueryResult> {
  return serial(async ({ conn }) => {
    const t0 = performance.now();
    const reader = await conn.send(sql, true);
    const batches: ArrowBatch[] = [];
    let fields: ArrowField[] = [];
    let n = 0;
    let truncated = false;
    for await (const batch of reader as unknown as AsyncIterable<ArrowBatch>) {
      if (!fields.length) fields = batch.schema.fields;
      if (n >= cap) { truncated = true; break; }
      batches.push(batch);
      n += batch.numRows;
    }
    if (!fields.length) fields = ((reader as unknown as { schema?: { fields: ArrowField[] } }).schema?.fields) ?? [];
    if (n > cap) truncated = true;
    if (truncated) { try { await conn.cancelSent(); } catch { /* already finished */ } }
    const rows = collect(batches, fields, cap);
    return {
      columns: fields.map((f) => { const type = friendlyType(f.type); return { name: f.name, type, numeric: ["INTEGER", "DOUBLE", "DECIMAL"].includes(type) }; }),
      rows,
      truncated,
      elapsedMs: performance.now() - t0,
    };
  });
}

/** Full materialisation for small internal queries. */
export async function queryRows<T = Record<string, Cell>>(sql: string): Promise<T[]> {
  const r = await runQuery(sql, 1_000_000);
  return r.rows.map((row) => Object.fromEntries(r.columns.map((c, i) => [c.name, row[i]])) as T);
}

const loadedExt = new Set<string>();
/** Load a self-hosted extension (parquet, json) once. */
export function ensureExtension(name: "parquet" | "json"): Promise<void> {
  if (loadedExt.has(name)) return Promise.resolve();
  return serial(async ({ conn }) => {
    try {
      await conn.query(`LOAD ${name}`);
      loadedExt.add(name);
    } catch (e) {
      throw new Error(`Extension DuckDB « ${name} » introuvable sur ce serveur (/duckdb/extensions). Lancez « node scripts/copy-duckdb.mjs » avec accès réseau à l'installation. Détail : ${e instanceof Error ? e.message : String(e)}`);
    }
  });
}

export function exec(sql: string): Promise<void> {
  return serial(async ({ conn }) => { await conn.query(sql); });
}

export async function registerFileHandle(name: string, file: File): Promise<void> {
  const { db, mod } = await getEngine();
  await db.registerFileHandle(name, file, mod.DuckDBDataProtocol.BROWSER_FILEREADER, true);
}
export async function registerBuffer(name: string, bytes: Uint8Array): Promise<void> {
  const { db } = await getEngine();
  await db.registerFileBuffer(name, bytes);
}
export async function dropFile(name: string): Promise<void> {
  const { db } = await getEngine();
  try { await db.dropFile(name); } catch { /* not registered */ }
}

/** COPY a query to CSV inside DuckDB and return the bytes (no row cap). */
export function exportCsv(sql: string): Promise<Uint8Array> {
  return serial(async ({ conn, db }) => {
    const name = `export_${Date.now()}.csv`;
    await conn.query(`COPY (${sql}) TO '${name}' (HEADER, DELIMITER ',')`);
    const buf = await db.copyFileToBuffer(name);
    try { await db.dropFile(name); } catch { /* noop */ }
    return buf;
  });
}

export async function engineVersion(): Promise<string> {
  return (await getEngine()).version;
}

/** Numeric columns for analysis: values cast to DOUBLE (unparseable → null), plus source row numbers. */
export async function loadNumeric(table: string, columns: string[], cap = 1_000_000): Promise<{ rowIds: number[]; cols: (number | null)[][]; truncated: boolean; total: number }> {
  const sel = [quoteIdent(ROW_COL), ...columns.map((c) => `TRY_CAST(${quoteIdent(c)} AS DOUBLE)`)].join(", ");
  const r = await runQuery(`SELECT ${sel} FROM ${quoteIdent(table)} ORDER BY ${quoteIdent(ROW_COL)}`, cap);
  const totalRow = await runQuery(`SELECT count(*) FROM ${quoteIdent(table)}`, 1);
  const rowIds = r.rows.map((row) => Number(row[0]));
  const cols = columns.map((_, j) => r.rows.map((row) => {
    const v = row[j + 1];
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  }));
  return { rowIds, cols, truncated: r.truncated, total: Number(totalRow.rows[0]?.[0] ?? r.rows.length) };
}
