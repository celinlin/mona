"use client";
import { useCallback, useRef, useState } from "react";
import { loadNumeric } from "@/lib/analytics/duckdb";
import { LIMITS, cleanDuckError } from "@/lib/analytics/importer";
import type { Dataset } from "@/lib/analytics/types";

export type NumericData = { rowIds: number[]; cols: (number | null)[][]; names: string[]; truncated: boolean; total: number };

/** Loads numeric columns from DuckDB, then runs a computation (in the compute worker). Stale runs are dropped. */
export function useAnalysis<T>() {
  const [state, setState] = useState<{ status: "idle" | "loading" | "done" | "error"; result: T | null; data: NumericData | null; error: string | null }>({ status: "idle", result: null, data: null, error: null });
  const seq = useRef(0);
  const run = useCallback(async (ds: Dataset, names: string[], fn: (d: NumericData) => Promise<T>) => {
    const id = ++seq.current;
    setState((s) => ({ ...s, status: "loading", error: null }));
    try {
      const d = await loadNumeric(ds.table, names, LIMITS.analysisRows);
      const data: NumericData = { ...d, names };
      const result = await fn(data);
      if (id === seq.current) setState({ status: "done", result, data, error: null });
    } catch (e) {
      if (id === seq.current) setState({ status: "error", result: null, data: null, error: cleanDuckError(e) });
    }
  }, []);
  const reset = useCallback(() => { seq.current++; setState({ status: "idle", result: null, data: null, error: null }); }, []);
  return { ...state, run, reset };
}
