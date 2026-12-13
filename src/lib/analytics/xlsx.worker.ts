/** Parses .xlsx workbooks off the main thread → one CSV (with a __row column) per sheet. */
import { parseXlsx, toCsv, type ColType } from "./xlsx";

export type XlsxWorkerRequest = { buffer: ArrayBuffer; maxRowsPerSheet: number };
export type XlsxSheetOut = {
  name: string; header: string[]; types: ColType[]; csv: Uint8Array; rowCount: number; headerRow: number | null;
  truncatedRows: number; errors: number; formulas: number; mixedColumns: string[];
};
export type XlsxWorkerResponse =
  | { type: "progress"; message: string }
  | { type: "done"; sheets: XlsxSheetOut[]; date1904: boolean }
  | { type: "error"; message: string };

type WorkerCtx = { postMessage(message: unknown, transfer?: Transferable[]): void; onmessage: ((e: MessageEvent) => void) | null };
const ctx = self as unknown as WorkerCtx;

ctx.onmessage = async (e: MessageEvent<XlsxWorkerRequest>) => {
  try {
    const wb = await parseXlsx(e.data.buffer, { maxRowsPerSheet: e.data.maxRowsPerSheet, onProgress: (message) => ctx.postMessage({ type: "progress", message } satisfies XlsxWorkerResponse) });
    const enc = new TextEncoder();
    const sheets: XlsxSheetOut[] = wb.sheets.map((s) => {
      const table = [["__row", ...s.header], ...s.rows.map((r, i) => [s.rowNumbers[i], ...r])];
      const csv = enc.encode(toCsv(table));
      return { name: s.name, header: s.header, types: s.types, csv, rowCount: s.rows.length, headerRow: s.headerRow, truncatedRows: s.truncatedRows, errors: s.errors, formulas: s.formulas, mixedColumns: s.mixedColumns };
    });
    ctx.postMessage({ type: "done", sheets, date1904: wb.date1904 } satisfies XlsxWorkerResponse, sheets.map((s) => s.csv.buffer as ArrayBuffer));
  } catch (err) {
    ctx.postMessage({ type: "error", message: err instanceof Error ? err.message : String(err) } satisfies XlsxWorkerResponse);
  }
};
