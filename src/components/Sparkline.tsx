export function Sparkline({ points, width = 96, height = 28, tone }: { points: number[]; width?: number; height?: number; tone?: "up" | "down" | "neutral" }) {
  if (points.length < 2) return <div style={{ width, height }} />;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const r = max - min || 1;
  const d = points.map((v, i) => `${i ? "L" : "M"}${((i / (points.length - 1)) * (width - 2) + 1).toFixed(1)},${(height - 2 - ((v - min) / r) * (height - 4)).toFixed(1)}`).join("");
  const color = tone === "up" ? "var(--up)" : tone === "down" ? "var(--down)" : "var(--ink-3)";
  return (
    <svg width={width} height={height} aria-hidden className="overflow-visible">
      <path d={d} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

