import { Info } from "lucide-react";
import { ago, dateFr } from "@/lib/format";

export function PageHeader({ eyebrow, title, sub, right }: { eyebrow?: string; title: React.ReactNode; sub?: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="flex flex-col md:flex-row md:items-end gap-4 justify-between mb-8 pb-5 rule-b">
      <div className="min-w-0">
        {eyebrow && <div className="eyebrow mb-2">{eyebrow}</div>}
        <h1 className="display text-[34px] md:text-[40px] leading-[1.05]">{title}</h1>
        {sub && <div className="text-ink-2 mt-2 text-[14.5px] max-w-2xl">{sub}</div>}
      </div>
      {right && <div className="flex items-center gap-2 shrink-0">{right}</div>}
    </div>
  );
}

export function Section({ title, aside, children, className = "" }: { title?: React.ReactNode; aside?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={className}>
      {(title || aside) && (
        <div className="flex items-baseline justify-between gap-3 mb-3 border-b border-line pb-2">
          {title && <h2 className="text-[13px] font-semibold tracking-wide uppercase text-ink-2">{title}</h2>}
          {aside && <div className="text-[12px] text-ink-3">{aside}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Badge({ tone = "neutral", children, title }: { tone?: "neutral" | "up" | "down" | "warn" | "info" | "accent"; children: React.ReactNode; title?: string }) {
  const cls = { neutral: "bg-surface-2 text-ink-2", up: "bg-up-soft text-up", down: "bg-down-soft text-down", warn: "bg-warn-soft text-warn", info: "bg-info-soft text-info", accent: "bg-accent-soft text-accent" }[tone];
  return <span title={title} className={`inline-flex items-center gap-1 h-5 px-1.5 rounded text-[11px] font-medium whitespace-nowrap ${cls}`}>{children}</span>;
}

/** Honest data-freshness tag: provider, observation time, retrieval time and latency class */
export function SourceTag({ provider, asOf, retrievedAt, latency, href }: { provider: string; asOf?: string | null; retrievedAt?: string | null; latency?: string | null; href?: string | null }) {
  const text = (
    <>
      {provider}
      {asOf && <> · donnée du {dateFr(asOf, asOf.length > 10)}</>}
      {retrievedAt && <> · récupérée {ago(retrievedAt)}</>}
      {latency && <> · {latency}</>}
    </>
  );
  return (
    <span className="text-[11px] text-ink-3 inline-flex items-center gap-1">
      <Info size={11} className="shrink-0" />
      {href ? <a href={href} target="_blank" rel="noreferrer" className="hover:text-ink underline decoration-dotted underline-offset-2">{text}</a> : text}
    </span>
  );
}

export function Empty({ title, children, action }: { title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="border border-dashed border-line-strong rounded-md px-6 py-10 text-center">
      <div className="text-[15px] font-medium">{title}</div>
      {children && <div className="text-[13.5px] text-ink-2 mt-1.5 max-w-md mx-auto">{children}</div>}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}

export function Delta({ v, digits = 2, suffix = " %", scale = 100 }: { v: number | null | undefined; digits?: number; suffix?: string; scale?: number }) {
  if (v == null) return <span className="text-ink-3">—</span>;
  const cls = v > 0 ? "text-up" : v < 0 ? "text-down" : "text-ink-2";
  return <span className={`num ${cls}`}>{v > 0 ? "+" : v < 0 ? "−" : ""}{Math.abs(v * scale).toLocaleString("fr-FR", { minimumFractionDigits: digits, maximumFractionDigits: digits })}{suffix}</span>;
}
