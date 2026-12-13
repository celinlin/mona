"use client";
import { AlertTriangle, Info, Loader2, X } from "lucide-react";
import type { ColumnInfo } from "@/lib/analytics/types";

export const btn = "inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-md border border-line bg-surface text-[12.5px] text-ink hover:bg-surface-2 disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap";
export const btnPrimary = "inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-md bg-ink text-bg text-[12.5px] font-medium hover:opacity-90 disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap";
export const input = "h-8 px-2 rounded-md border border-line bg-surface text-[13px] text-ink placeholder:text-ink-3 min-w-0";
export const label = "text-[11.5px] font-medium text-ink-2 uppercase tracking-wide";

const nf = (d: number) => new Intl.NumberFormat("fr-FR", { maximumFractionDigits: d, minimumFractionDigits: 0 });

/** Compact, honest number formatting: null → em dash; large/small values in scientific notation. */
export function fmtNum(v: number | null | undefined, digits = 4): string {
  if (v == null || Number.isNaN(v)) return "—";
  if (!Number.isFinite(v)) return v > 0 ? "∞" : "−∞";
  const a = Math.abs(v);
  if (a !== 0 && (a >= 1e12 || a < 1e-4)) return v.toExponential(3).replace("e", " e").replace("-", "−");
  const d = a >= 1000 ? 2 : digits;
  return nf(d).format(v).replace("-", "−");
}
export const fmtInt = (v: number) => nf(0).format(v);
export function fmtP(p: number | null | undefined): string {
  if (p == null) return "—";
  if (p < 0.0001) return "< 0,0001";
  return nf(4).format(p);
}

export function Field({ label: l, children, hint, className = "" }: { label: string; children: React.ReactNode; hint?: React.ReactNode; className?: string }) {
  return (
    <label className={`flex flex-col gap-1 min-w-0 ${className}`}>
      <span className={label}>{l}</span>
      {children}
      {hint && <span className="text-[11.5px] text-ink-3">{hint}</span>}
    </label>
  );
}

export function Notice({ tone = "info", children, onClose }: { tone?: "info" | "warn" | "error"; children: React.ReactNode; onClose?: () => void }) {
  const cls = tone === "error" ? "border-down/40 bg-down-soft text-down" : tone === "warn" ? "border-warn/40 bg-warn-soft text-ink" : "border-line bg-surface-2 text-ink-2";
  const Icon = tone === "info" ? Info : AlertTriangle;
  return (
    <div role={tone === "error" ? "alert" : undefined} className={`flex items-start gap-2 rounded-md border px-3 py-2 text-[12.5px] ${cls}`}>
      <Icon size={14} className={`shrink-0 mt-0.5 ${tone === "warn" ? "text-warn" : ""}`} />
      <div className="min-w-0 flex-1 break-words">{children}</div>
      {onClose && <button onClick={onClose} aria-label="Fermer" className="shrink-0 p-0.5 opacity-70 hover:opacity-100"><X size={13} /></button>}
    </div>
  );
}

export function Busy({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2 text-[12.5px] text-ink-2 py-3" role="status">
      <Loader2 size={14} className="animate-spin" /> {children}
    </div>
  );
}

export function Placeholder({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="border border-dashed border-line-strong rounded-md px-5 py-8 text-center">
      <div className="text-[14px] font-medium">{title}</div>
      {children && <div className="text-[12.5px] text-ink-2 mt-1 max-w-md mx-auto">{children}</div>}
    </div>
  );
}

/** Checkbox list of columns (numeric only by default). */
export function ColumnPicker({ columns, value, onChange, max, numericOnly = true }: { columns: ColumnInfo[]; value: string[]; onChange: (v: string[]) => void; max?: number; numericOnly?: boolean }) {
  const list = numericOnly ? columns.filter((c) => c.numeric) : columns;
  if (!list.length) return <div className="text-[12.5px] text-ink-3">Aucune colonne numérique dans ce jeu de données.</div>;
  const toggle = (n: string) => onChange(value.includes(n) ? value.filter((x) => x !== n) : max && value.length >= max ? value : [...value, n]);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex gap-3 text-[11.5px] text-ink-3">
        <button className="hover:text-ink underline-offset-2 hover:underline" onClick={() => onChange(list.slice(0, max ?? list.length).map((c) => c.name))}>Tout</button>
        <button className="hover:text-ink underline-offset-2 hover:underline" onClick={() => onChange([])}>Aucune</button>
        {max && <span>max. {max}</span>}
      </div>
      <div className="flex flex-wrap gap-1.5 max-h-[148px] overflow-y-auto scroll-thin">
        {list.map((c) => {
          const on = value.includes(c.name);
          return (
            <button
              key={c.name}
              onClick={() => toggle(c.name)}
              aria-pressed={on}
              title={`${c.type} · ${c.nulls} valeur(s) manquante(s)`}
              className={`h-7 px-2 rounded-md border text-[12px] max-w-[220px] truncate ${on ? "border-ink bg-ink text-bg" : "border-line bg-surface text-ink-2 hover:bg-surface-2"}`}
            >
              {c.name}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function ColumnSelect({ columns, value, onChange, placeholder = "Choisir…", numericOnly = true, exclude = [] }: { columns: ColumnInfo[]; value: string; onChange: (v: string) => void; placeholder?: string; numericOnly?: boolean; exclude?: string[] }) {
  const list = (numericOnly ? columns.filter((c) => c.numeric) : columns).filter((c) => !exclude.includes(c.name));
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={`${input} pr-7`}>
      <option value="">{placeholder}</option>
      {list.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
    </select>
  );
}

/** "Source" line shown under every result. */
export function SourceLine({ children }: { children: React.ReactNode }) {
  return <div className="text-[11.5px] text-ink-3 mt-2 flex items-start gap-1"><Info size={11} className="shrink-0 mt-[3px]" /><span className="min-w-0 break-words">{children}</span></div>;
}

export function Stat({ label: l, value, sub }: { label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] text-ink-3 uppercase tracking-wide">{l}</div>
      <div className="num text-[15px] font-medium truncate">{value}</div>
      {sub && <div className="text-[11px] text-ink-3">{sub}</div>}
    </div>
  );
}
