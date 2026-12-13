"use client";
import { useEffect, useState } from "react";
import { X, ExternalLink, FileCheck2, Calculator, AlertTriangle } from "lucide-react";
import type { Point, Provenance as Prov, InputRef } from "@/lib/server/fundamentals/normalize";
import { fmt, type Kind } from "@/lib/format";
import { useShell } from "../Shell";

export type ProvRequest = { ticker: string; g: string; metric: string; period: string; label: string; kind: Kind; currency: string | null };

function ProvNode({ p, currency, depth = 0 }: { p: Prov | null; currency: string | null; depth?: number }) {
  if (!p) return <p className="text-[13px] text-ink-3">Provenance indisponible.</p>;
  if (p.kind === "reported") {
    return (
      <div className="space-y-1.5 text-[13px]">
        <div className="flex items-center gap-1.5 font-medium"><FileCheck2 size={14} className="text-up" /> Donnée publiée par l’émetteur</div>
        <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1 text-[12.5px]">
          <dt className="text-ink-3">Source</dt><dd>{p.source}</dd>
          <dt className="text-ink-3">Concept XBRL</dt><dd className="font-mono text-[11.5px] break-all">{p.concept}</dd>
          <dt className="text-ink-3">Formulaire</dt><dd>{p.form ?? "—"}</dd>
          <dt className="text-ink-3">Déposé le</dt><dd>{p.filed}</dd>
          <dt className="text-ink-3">Période</dt><dd>{p.periodStart ? `${p.periodStart} → ` : "au "}{p.periodEnd}</dd>
          <dt className="text-ink-3">Unité</dt><dd>{p.unit}</dd>
          <dt className="text-ink-3">Accession</dt><dd className="font-mono text-[11.5px]">{p.accession}</dd>
        </dl>
        {p.revision && (
          <div className="flex gap-2 rounded-md bg-warn-soft text-warn px-2.5 py-2 text-[12.5px]">
            <AlertTriangle size={14} className="shrink-0 mt-0.5" />
            <span>Chiffre révisé : publié initialement à {p.revision.originalValue.toLocaleString("fr-FR")} ({p.revision.originalForm}, déposé le {p.revision.originalFiled}). La valeur affichée est la plus récente.</span>
          </div>
        )}
        <a href={p.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline text-[12.5px]">{p.url.includes("filings.xbrl.org") ? "Ouvrir le rapport annuel (ESEF)" : "Ouvrir le dépôt sur SEC EDGAR"} <ExternalLink size={12} /></a>
      </div>
    );
  }
  return (
    <div className="space-y-2 text-[13px]">
      <div className="flex items-center gap-1.5 font-medium"><Calculator size={14} className="text-info" /> {p.kind === "derived" ? "Valeur dérivée" : "Valeur calculée"} par le moteur de calcul mona.</div>
      <div className="rounded-md bg-surface-2 px-2.5 py-1.5 font-mono text-[12px]">{p.formula}</div>
      {p.assumptions?.map((a, i) => <div key={i} className="flex gap-2 text-warn text-[12.5px]"><AlertTriangle size={13} className="shrink-0 mt-0.5" />{a}</div>)}
      <div className="text-[12px] text-ink-3 uppercase tracking-wide">Entrées</div>
      <ul className="space-y-2">
        {p.inputs.map((i: InputRef, k) => (
          <li key={k} className="border-l-2 border-line pl-3">
            <div className="flex justify-between gap-2"><span>{i.label} · {i.period}</span><span className="num font-medium">{fmt(i.value, i.unit === "pct" ? "pct" : i.unit === "x" ? "x" : i.unit === "per_share" ? "per_share" : i.unit === "shares" ? "shares" : "currency", currency)}</span></div>
            {depth < 2 && <details className="mt-1"><summary className="text-[11.5px] text-ink-3 cursor-pointer">Origine</summary><div className="mt-1.5"><ProvNode p={i.provenance} currency={currency} depth={depth + 1} /></div></details>}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ProvenanceDrawer({ req, onClose }: { req: ProvRequest | null; onClose: () => void }) {
  const [data, setData] = useState<{ point: Point } | { error: string } | null>(null);
  const { askAssistant } = useShell();
  useEffect(() => {
    if (!req) return;
    setData(null);
    fetch(`/api/provenance?ticker=${encodeURIComponent(req.ticker)}&g=${req.g}&metric=${req.metric}&period=${encodeURIComponent(req.period)}`)
      .then((r) => r.json())
      .then(setData)
      .catch((e) => setData({ error: String(e) }));
  }, [req]);
  if (!req) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal aria-label="Provenance de la donnée">
      <div className="absolute inset-0 bg-black/20" onClick={onClose} />
      <aside className="relative w-full sm:w-[440px] h-full bg-bg border-l border-line overflow-y-auto scroll-thin p-5 fade-in">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="eyebrow">Provenance</div>
            <h3 className="text-[17px] font-semibold mt-1">{req.label}</h3>
            <div className="text-[13px] text-ink-2">{req.ticker} · {req.period}</div>
          </div>
          <button onClick={onClose} aria-label="Fermer" className="p-1.5 rounded-md hover:bg-surface-2"><X size={18} /></button>
        </div>
        {!data && <div className="space-y-2 mt-6"><div className="skeleton h-8 w-40" /><div className="skeleton h-24" /></div>}
        {data && "error" in data && <p className="mt-6 text-down text-[13px]">{data.error}</p>}
        {data && "point" in data && (
          <div className="mt-5 space-y-5">
            <div className="display text-[34px] num">{fmt(data.point.value, req.kind, req.currency)}</div>
            <ProvNode p={data.point.provenance} currency={req.currency} />
            <button onClick={() => askAssistant(`Explique l'évolution de ${req.label} de ${req.ticker} et ce qui l'explique`, { ticker: req.ticker })} className="inline-flex items-center gap-1.5 text-[13px] text-accent hover:underline">Demander une explication</button>
          </div>
        )}
      </aside>
    </div>
  );
}
