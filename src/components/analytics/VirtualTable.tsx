"use client";
import { useMemo, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import type { Cell } from "@/lib/analytics/duckdb";

export type VCol = { key: string; label: string; type?: string; numeric?: boolean; width?: number };
export type Sort = { key: string; dir: "asc" | "desc" } | null;

const ROW_H = 30;

function widthFor(c: VCol, i: number) {
  if (c.width) return c.width;
  if (i === 0) return 92;
  const base = c.numeric ? 124 : /DATE|TIME/.test(c.type ?? "") ? 168 : 180;
  return Math.min(320, Math.max(base, c.label.length * 7.5 + 40));
}

function display(v: Cell): string {
  if (v == null) return "";
  if (typeof v === "number") return Number.isInteger(v) ? v.toLocaleString("fr-FR", { useGrouping: Math.abs(v) >= 10000 }) : v.toLocaleString("fr-FR", { maximumFractionDigits: 6 });
  if (typeof v === "boolean") return v ? "vrai" : "faux";
  return v;
}

export function VirtualTable({
  columns, rows, sort, onSort, filters, onFilter, highlightRow, highlightCol, height = 480, firstColLabel, onRowClick, emptyText = "Aucune ligne.",
}: {
  columns: VCol[];
  rows: Cell[][];
  sort?: Sort;
  onSort?: (s: Sort) => void;
  filters?: Record<string, string>;
  onFilter?: (key: string, value: string) => void;
  highlightRow?: (row: Cell[]) => boolean;
  highlightCol?: string;
  height?: number | string;
  /** label of the sticky first column (usually the source row number) */
  firstColLabel?: string;
  onRowClick?: (row: Cell[]) => void;
  emptyText?: string;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const widths = useMemo(() => columns.map(widthFor), [columns]);
  const total = widths.reduce((a, b) => a + b, 0);
  const virt = useVirtualizer({ count: rows.length, getScrollElement: () => scrollRef.current, estimateSize: () => ROW_H, overscan: 12 });

  const cycle = (key: string) => {
    if (!onSort) return;
    if (!sort || sort.key !== key) onSort({ key, dir: "asc" });
    else if (sort.dir === "asc") onSort({ key, dir: "desc" });
    else onSort(null);
  };

  const stickyCls = (i: number) => (i === 0 ? "sticky left-0 z-10 border-r border-line" : "");

  return (
    <div ref={scrollRef} className="overflow-auto scroll-thin border border-line rounded-md bg-surface overscroll-x-contain" style={{ height, maxWidth: "100%" }} role="grid" aria-rowcount={rows.length + 1} aria-colcount={columns.length}>
      <div style={{ width: total, minWidth: "100%" }} className="relative">
        <div className="sticky top-0 z-20 bg-surface-2 border-b border-line" role="row">
          <div className="flex">
            {columns.map((c, i) => {
              const active = sort?.key === c.key;
              return (
                <div key={c.key} role="columnheader" aria-sort={active ? (sort!.dir === "asc" ? "ascending" : "descending") : "none"} style={{ width: widths[i], left: i === 0 ? 0 : undefined }} className={`shrink-0 px-2 h-9 flex items-center gap-1 text-[12px] font-medium text-ink ${stickyCls(i)} ${i === 0 ? "bg-surface-2" : ""} ${highlightCol === c.key ? "text-accent" : ""}`}>
                  <button onClick={() => cycle(c.key)} disabled={!onSort} className={`flex items-center gap-1 min-w-0 ${c.numeric ? "ml-auto flex-row-reverse" : ""}`} title={`${i === 0 && firstColLabel ? firstColLabel : c.label}${c.type ? ` · ${c.type}` : ""}`}>
                    <span className="truncate">{c.label}</span>
                    {onSort && (active ? (sort!.dir === "asc" ? <ArrowUp size={12} /> : <ArrowDown size={12} />) : <ArrowUpDown size={11} className="text-ink-3 shrink-0" />)}
                  </button>
                </div>
              );
            })}
          </div>
          {onFilter && (
            <div className="flex border-t border-line">
              {columns.map((c, i) => (
                <div key={c.key} style={{ width: widths[i], left: i === 0 ? 0 : undefined }} className={`shrink-0 px-1 py-1 ${stickyCls(i)} ${i === 0 ? "bg-surface-2" : ""}`}>
                  <input
                    value={filters?.[c.key] ?? ""}
                    onChange={(e) => onFilter(c.key, e.target.value)}
                    placeholder={c.numeric ? "> 0, 1..5, null" : "contient…"}
                    aria-label={`Filtrer ${c.label}`}
                    className="w-full h-6 px-1.5 rounded border border-line bg-surface text-[11.5px] placeholder:text-ink-3"
                  />
                </div>
              ))}
            </div>
          )}
        </div>
        {rows.length === 0 ? (
          <div className="px-4 py-10 text-center text-[13px] text-ink-3 sticky left-0" style={{ width: "min(100%, 100vw - 48px)" }}>{emptyText}</div>
        ) : (
          <div style={{ height: virt.getTotalSize(), position: "relative" }}>
            {virt.getVirtualItems().map((vi) => {
              const row = rows[vi.index];
              const hl = highlightRow?.(row);
              return (
                <div
                  key={vi.key}
                  role="row"
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  className={`absolute left-0 flex border-b border-line/70 ${onRowClick ? "cursor-pointer" : ""} ${hl ? "bg-accent-soft" : vi.index % 2 ? "bg-surface" : "bg-bg/40"} hover:bg-surface-2`}
                  style={{ top: 0, transform: `translateY(${vi.start}px)`, height: ROW_H, width: total, minWidth: "100%" }}
                >
                  {columns.map((c, i) => {
                    const v = row[i];
                    return (
                      <div
                        key={c.key}
                        role="gridcell"
                        style={{ width: widths[i], left: i === 0 ? 0 : undefined }}
                        className={`shrink-0 px-2 flex items-center text-[12.5px] ${c.numeric ? "justify-end num" : ""} ${stickyCls(i)} ${i === 0 ? (hl ? "bg-accent-soft text-ink-2 num" : "bg-surface-2/95 text-ink-3 num") : ""} ${highlightCol === c.key ? "font-medium" : ""}`}
                        title={v == null ? "valeur manquante (null)" : String(v).length > 24 ? String(v) : undefined}
                      >
                        {v == null ? <span className="text-ink-3/70 text-[11px]">null</span> : <span className="truncate">{display(v)}</span>}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
