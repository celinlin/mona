/** Promise wrapper around compute.worker.ts (one lazily created worker, requests multiplexed by id). */
import type { ComputeRequest } from "./compute.worker";
import type { CorrMatrix, Descriptive, OlsResult, OutlierResult } from "./stats";

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };
let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, Pending>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./compute.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.ok) p.resolve(e.data.result);
      else p.reject(new Error(e.data.error));
    };
    worker.onerror = (e) => {
      for (const p of pending.values()) p.reject(new Error(e.message || "Erreur du worker de calcul"));
      pending.clear();
      worker?.terminate();
      worker = null;
    };
  }
  return worker;
}

type Req = ComputeRequest extends infer R ? (R extends { id: number } ? Omit<R, "id"> : never) : never;

function call<T>(req: Req): Promise<T> {
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    getWorker().postMessage({ ...req, id });
  });
}

export const compute = {
  descriptive: (cols: (number | null)[][]) => call<Descriptive[]>({ kind: "descriptive", cols }),
  correlation: (cols: (number | null)[][], method: "pearson" | "spearman") => call<CorrMatrix>({ kind: "correlation", cols, method }),
  ols: (y: (number | null)[], xs: (number | null)[][], names: string[]) => call<OlsResult>({ kind: "ols", y, xs, names }),
  outliers: (values: (number | null)[], method: "zscore" | "iqr" | "mad", threshold?: number) => call<OutlierResult>({ kind: "outliers", values, method, threshold }),
};
