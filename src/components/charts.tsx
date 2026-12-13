"use client";
import {
  ResponsiveContainer, ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine, Cell,
} from "recharts";
import { fmt, type Kind } from "@/lib/format";

export const SERIES = ["var(--s1)", "var(--s2)", "var(--s3)", "var(--s4)", "var(--s5)", "var(--s6)"];

export { Sparkline } from "./Sparkline";

export type ChartSeries = {
  key: string;
  name: string;
  /** values aligned to `labels`; null = missing (never interpolated) */
  values: (number | null)[];
  /** per-point flags: derived/calculated/revised */
  flags?: (string | null)[];
  type?: "bar" | "line";
};

function TooltipBox({ active, payload, label, kind, currency, series }: { active?: boolean; payload?: { dataKey: string; value: number | null; payload: Record<string, unknown> }[]; label?: string; kind: Kind; currency?: string | null; series: ChartSeries[] }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="panel px-3 py-2 shadow-[var(--shadow)] text-[12.5px] min-w-[160px]">
      <div className="font-medium mb-1">{label}</div>
      {payload.map((p) => {
        const s = series.find((x) => x.key === p.dataKey);
        const flag = p.payload[`${p.dataKey}__flag`] as string | null;
        return (
          <div key={p.dataKey} className="flex items-center gap-2 justify-between">
            <span className="flex items-center gap-1.5 text-ink-2">
              <span className="inline-block w-2 h-2 rounded-sm" style={{ background: SERIES[series.indexOf(s!) % SERIES.length] }} />
              {s?.name}
            </span>
            <span className="num font-medium">
              {fmt(p.value, kind, currency)}
              {flag && <span className="ml-1 text-[10.5px] text-warn">{flag}</span>}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Single-axis financial chart (dataviz rule: never a dual axis — mixing units
 * is done with stacked small multiples by the caller).
 * Forecast/estimate periods can be visually separated with `splitAt`.
 */
export function SeriesChart({
  labels, series, kind, currency, height = 260, splitAt, onPointClick, compactAxis,
}: {
  labels: string[];
  series: ChartSeries[];
  kind: Kind;
  currency?: string | null;
  height?: number;
  splitAt?: string;
  onPointClick?: (seriesKey: string, label: string) => void;
  compactAxis?: boolean;
}) {
  const data = labels.map((l, i) => {
    const row: Record<string, unknown> = { label: l };
    for (const s of series) {
      row[s.key] = s.values[i];
      row[`${s.key}__flag`] = s.flags?.[i] ?? null;
    }
    return row;
  });
  const allBars = series.every((s) => (s.type ?? (kind === "currency" ? "bar" : "line")) === "bar");
  const hasNeg = series.some((s) => s.values.some((v) => v != null && v < 0));
  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barGap={2} barCategoryGap={series.length > 1 ? "22%" : "30%"}>
          <CartesianGrid vertical={false} stroke="var(--grid)" />
          <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: "var(--line-strong)" }} tick={{ fill: "var(--ink-3)", fontSize: 11 }} interval="preserveStartEnd" minTickGap={14} />
          <YAxis tickLine={false} axisLine={false} width={compactAxis ? 50 : 60} tick={{ fill: "var(--ink-3)", fontSize: 11 }} tickFormatter={(v: number) => (kind === "pct" ? `${Math.round(v * 100)} %` : kind === "x" ? `${Math.round(v * 10) / 10}×` : fmt(v, kind, kind === "currency" ? null : currency))} />
          {hasNeg && <ReferenceLine y={0} stroke="var(--line-strong)" />}
          {splitAt && <ReferenceLine x={splitAt} stroke="var(--ink-3)" strokeDasharray="3 3" label={{ value: "Prévisions →", fill: "var(--ink-3)", fontSize: 11, position: "insideTopLeft" }} />}
          <Tooltip cursor={{ fill: "var(--surface-2)", opacity: 0.6 }} content={<TooltipBox kind={kind} currency={currency} series={series} />} />
          {series.map((s, i) => {
            const color = SERIES[i % SERIES.length];
            const type = s.type ?? (allBars || kind === "currency" ? "bar" : "line");
            return type === "bar" ? (
              <Bar key={s.key} dataKey={s.key} name={s.name} fill={color} radius={[4, 4, 0, 0]} maxBarSize={44} isAnimationActive={false} onClick={(d: { payload?: { label?: string } }) => onPointClick?.(s.key, d.payload?.label ?? "")} style={{ cursor: onPointClick ? "pointer" : undefined }}>
                {data.map((row, j) => (
                  <Cell key={j} fillOpacity={(row[`${s.key}__flag`] as string | null) ? 0.55 : 1} />
                ))}
              </Bar>
            ) : (
              <Line key={s.key} dataKey={s.key} name={s.name} stroke={color} strokeWidth={2} dot={labels.length <= 40 ? { r: 3, fill: color, strokeWidth: 0 } : false} activeDot={{ r: 5, onClick: (_: unknown, p: unknown) => onPointClick?.(s.key, ((p as { payload?: { label?: string } }).payload?.label) ?? "") }} connectNulls={false} isAnimationActive={false} />
            );
          })}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

export function Legend({ series }: { series: { name: string }[] }) {
  if (series.length < 2) return null;
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-2">
      {series.map((s, i) => (
        <span key={s.name} className="flex items-center gap-1.5">
          <span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ background: SERIES[i % SERIES.length] }} />
          {s.name}
        </span>
      ))}
    </div>
  );
}

/** Price line for market history */
export function PriceChart({ points, height = 180, currency }: { points: [number, number][]; height?: number; currency?: string | null }) {
  const data = points.map(([t, v]) => ({ t: new Date(t).toLocaleDateString("fr-FR", { day: "numeric", month: "short" }), v }));
  const up = points.length > 1 && points[points.length - 1][1] >= points[0][1];
  return (
    <div style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 6, right: 4, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--grid)" />
          <XAxis dataKey="t" tickLine={false} axisLine={false} tick={{ fill: "var(--ink-3)", fontSize: 10.5 }} minTickGap={28} />
          <YAxis domain={["auto", "auto"]} tickLine={false} axisLine={false} width={52} tick={{ fill: "var(--ink-3)", fontSize: 10.5 }} tickFormatter={(v: number) => v.toLocaleString("fr-FR", { maximumFractionDigits: v < 10 ? 2 : 0 })} />
          <Tooltip content={({ active, payload, label }) => (active && payload?.length ? <div className="panel px-2.5 py-1.5 text-[12px]"><div className="text-ink-3">{label}</div><div className="num font-medium">{(payload[0].value as number).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} {currency ?? ""}</div></div> : null)} />
          <Line dataKey="v" stroke={up ? "var(--up)" : "var(--down)"} strokeWidth={1.75} dot={false} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
