import "server-only";
/**
 * Typed screener filters. Values are expressed in the filter's unit:
 *   pct → percentage points (15 = 15 %), converted to fractions internally
 *   ratio → multiple (0.5 = 0.5×), usd → dollars, usd_per_share → $ per share.
 * Records lacking a filtered metric are never treated as passing or failing
 * silently: they are reported in the "données manquantes" bucket.
 */
import { z } from "zod";
import { METRIC_BY_KEY, METRIC_KEYS, type MetricKey, type MetricUnit, type ScreenerRecord } from "./compute";

export const FILTER_OPS = [">", ">=", "<", "<=", "between"] as const;
export type FilterOp = (typeof FILTER_OPS)[number];

export const FilterSchema = z
  .object({
    metric: z.enum(METRIC_KEYS),
    op: z.enum(FILTER_OPS),
    value: z.union([z.number(), z.tuple([z.number(), z.number()])]),
    unit: z.enum(["pct", "ratio", "usd", "usd_per_share"]),
  })
  .superRefine((f, ctx) => {
    const expected = METRIC_BY_KEY[f.metric].unit;
    if (f.unit !== expected) ctx.addIssue({ code: "custom", path: ["unit"], message: `Unité attendue pour ${f.metric} : ${expected} (reçu ${f.unit}).` });
    if (f.op === "between") {
      if (!Array.isArray(f.value)) ctx.addIssue({ code: "custom", path: ["value"], message: "« between » attend [min, max]." });
      else if (f.value[0] > f.value[1]) ctx.addIssue({ code: "custom", path: ["value"], message: "min > max." });
    } else if (Array.isArray(f.value)) ctx.addIssue({ code: "custom", path: ["value"], message: `L'opérateur ${f.op} attend un nombre.` });
  });
export type ScreenerFilter = z.infer<typeof FilterSchema>;
export const FiltersSchema = z.array(FilterSchema).max(30);

export function validateFilters(input: unknown): { ok: true; filters: ScreenerFilter[] } | { ok: false; errors: string[] } {
  const r = FiltersSchema.safeParse(input);
  if (r.success) return { ok: true, filters: r.data };
  return { ok: false, errors: r.error.issues.map((i) => `${i.path.join(".") || "(racine)"} : ${i.message}`) };
}

/** filter value → internal scale (pct → fraction) */
const scale = (unit: MetricUnit, v: number) => (unit === "pct" ? v / 100 : v);

export function testFilter(value: number, f: ScreenerFilter): boolean {
  const u = f.unit;
  if (f.op === "between") {
    const [lo, hi] = f.value as [number, number];
    return value >= scale(u, lo) && value <= scale(u, hi);
  }
  const t = scale(u, f.value as number);
  switch (f.op) {
    case ">": return value > t;
    case ">=": return value >= t;
    case "<": return value < t;
    case "<=": return value <= t;
  }
  return false;
}

export function describeFilter(f: ScreenerFilter): string {
  const d = METRIC_BY_KEY[f.metric];
  const n = (v: number) => v.toLocaleString("fr-FR", { maximumFractionDigits: 2 });
  const usd = (v: number) => (Math.abs(v) >= 1e9 ? `${n(v / 1e9)} Md$` : Math.abs(v) >= 1e6 ? `${n(v / 1e6)} M$` : `${n(v)} $`);
  const fmt = (v: number) => (f.unit === "pct" ? `${n(v)} %` : f.unit === "ratio" ? `${n(v)}×` : f.unit === "usd" ? usd(v) : `${n(v)} $/action`);
  const op = ({ ">=": "≥", "<=": "≤" } as Record<string, string>)[f.op] ?? f.op;
  return f.op === "between" ? `${d.label} entre ${fmt((f.value as number[])[0])} et ${fmt((f.value as number[])[1])}` : `${d.label} ${op} ${fmt(f.value as number)}`;
}

export type SortSpec = { metric: MetricKey | "entityName" | "completeness"; dir?: "asc" | "desc" };

/** Optional country restriction; needs caller-provided metadata (frames have no listing country). */
export type CountryFilter = { in: string[]; metadata: Record<string, { country?: string | null } | undefined> };

export type ApplyOptions = { sort?: SortSpec; page?: number; pageSize?: number; country?: CountryFilter };

export type ApplyResult = {
  items: ScreenerRecord[];
  /** records passing every filter */
  matched: number;
  /** records with data that fail at least one filter */
  rejected: number;
  /** "données manquantes": no failing filter, but at least one filtered metric unavailable */
  missingData: { label: "données manquantes"; count: number; byMetric: Partial<Record<MetricKey | "country", number>> };
  universe: number;
  page: number;
  pageSize: number;
  pageCount: number;
  criteria: string[];
};

export function applyFilters(records: ScreenerRecord[], filters: ScreenerFilter[], opts: ApplyOptions = {}): ApplyResult {
  const valid = FiltersSchema.parse(filters);
  const matched: ScreenerRecord[] = [];
  let rejected = 0;
  let missing = 0;
  const byMetric: Partial<Record<MetricKey | "country", number>> = {};
  const allowed = opts.country ? new Set(opts.country.in.map((c) => c.toUpperCase())) : null;

  for (const r of records) {
    let fails = false;
    const lacks: (MetricKey | "country")[] = [];
    if (allowed) {
      const c = opts.country!.metadata[String(r.cik)]?.country;
      if (!c) lacks.push("country");
      else if (!allowed.has(c.toUpperCase())) fails = true;
    }
    for (const f of valid) {
      const v = r.metrics[f.metric]?.value;
      if (v == null) lacks.push(f.metric);
      else if (!testFilter(v, f)) fails = true;
    }
    if (fails) rejected++;
    else if (lacks.length) {
      missing++;
      for (const k of new Set(lacks)) byMetric[k] = (byMetric[k] ?? 0) + 1;
    } else matched.push(r);
  }

  sortRecords(matched, opts.sort ?? (valid[0] ? { metric: valid[0].metric, dir: METRIC_BY_KEY[valid[0].metric].better === "lower" ? "asc" : "desc" } : { metric: "entityName", dir: "asc" }));

  const pageSize = Math.max(1, Math.min(opts.pageSize ?? 50, 500));
  const pageCount = Math.max(1, Math.ceil(matched.length / pageSize));
  const page = Math.max(1, Math.min(opts.page ?? 1, pageCount));
  return {
    items: matched.slice((page - 1) * pageSize, page * pageSize),
    matched: matched.length,
    rejected,
    missingData: { label: "données manquantes", count: missing, byMetric },
    universe: records.length,
    page,
    pageSize,
    pageCount,
    criteria: valid.map(describeFilter),
  };
}

/** In-place sort; null metric values always last, ties by name then CIK. */
export function sortRecords(records: ScreenerRecord[], sort: SortSpec): ScreenerRecord[] {
  const dir = sort.dir === "asc" ? 1 : -1;
  const key = (r: ScreenerRecord): number | string | null =>
    sort.metric === "entityName" ? r.entityName : sort.metric === "completeness" ? r.completeness.score : r.metrics[sort.metric]?.value ?? null;
  return records.sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    if (ka == null && kb != null) return 1;
    if (kb == null && ka != null) return -1;
    if (ka != null && kb != null && ka !== kb) return (typeof ka === "string" ? ka.localeCompare(kb as string) : (ka as number) - (kb as number)) * dir;
    return a.entityName.localeCompare(b.entityName) || a.cik - b.cik;
  });
}
