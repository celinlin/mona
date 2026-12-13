"use client";
import dynamic from "next/dynamic";

/** Client-only: DuckDB-WASM, Web Workers and IndexedDB never run (nor get bundled) on the server. */
export const AnalyticsClient = dynamic(() => import("./AnalyticsWorkspace").then((m) => m.AnalyticsWorkspace), {
  ssr: false,
  loading: () => (
    <div className="max-w-[1480px] mx-auto" aria-busy="true">
      <div className="eyebrow mb-2">Analyse de fichiers</div>
      <div className="display text-[34px] md:text-[40px] leading-[1.05]">Atelier d’analyse</div>
      <div className="grid grid-cols-1 lg:grid-cols-[272px_minmax(0,1fr)] gap-6 mt-8">
        <div className="skeleton h-[180px]" />
        <div className="skeleton h-[320px]" />
      </div>
    </div>
  ),
});
