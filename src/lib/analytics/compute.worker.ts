/** Runs the deterministic statistics of ./stats off the main thread. */
import { descriptive, correlationMatrix, ols, outliers, type Num, type OutlierMethod } from "./stats";

export type ComputeRequest =
  | { id: number; kind: "descriptive"; cols: Num[][] }
  | { id: number; kind: "correlation"; cols: Num[][]; method: "pearson" | "spearman" }
  | { id: number; kind: "ols"; y: Num[]; xs: Num[][]; names: string[] }
  | { id: number; kind: "outliers"; values: Num[]; method: OutlierMethod; threshold?: number };

type WorkerCtx = { postMessage(message: unknown, transfer?: Transferable[]): void; onmessage: ((e: MessageEvent) => void) | null };
const ctx = self as unknown as WorkerCtx;

ctx.onmessage = (e: MessageEvent<ComputeRequest>) => {
  const r = e.data;
  try {
    let result: unknown;
    switch (r.kind) {
      case "descriptive": result = r.cols.map((c) => descriptive(c)); break;
      case "correlation": result = correlationMatrix(r.cols, r.method); break;
      case "ols": result = ols(r.y, r.xs, r.names); break;
      case "outliers": result = outliers(r.values, r.method, r.threshold); break;
    }
    ctx.postMessage({ id: r.id, ok: true, result });
  } catch (err) {
    ctx.postMessage({ id: r.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
