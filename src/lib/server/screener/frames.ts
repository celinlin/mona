import "server-only";
/**
 * SEC EDGAR XBRL "frames" loader for the universe-wide screener.
 *
 * Endpoint (verified 2026-12-13 from this machine):
 *   GET https://data.sec.gov/api/xbrl/frames/{taxonomy}/{concept}/{unit}/{period}.json
 *   - unit in the URL uses "-per-" for ratios: USD/shares → "USD-per-shares"
 *   - period: CY2024 (annual duration ≈ 365 ± 30 days), CY2025Q2 (quarter), CY2025Q4I (instant)
 *   - 200 body: { taxonomy, tag, ccp, uom, label, description, pts,
 *                 data: [{ accn, cik, entityName, loc, start?, end, val }] }
 *     (start only for durations; one fact per CIK; `loc` = declared business
 *     address "CC-ST", e.g. "US-CA", "CN-", "-" when unknown)
 *   - 404 (S3 XML "NoSuchKey") when the concept/unit/period combination has no frame
 *   - The payload does NOT contain the filing date: `filed` is always null in
 *     the provenance (resolve via the accession number if ever needed).
 *   - Payloads are large (≈ 0.4–0.9 MB, 2 500–6 300 companies per frame).
 *
 * Call budget per full refresh (default spec, 3 years):
 *   8 duration concepts × 3 years = 24 calls
 *   6 instant concepts  × 1 instant = 6 calls
 *   → 30 calls total (≈ 15–25 MB). httpGet paces data.sec.gov at ≥150 ms
 *   between requests (< 7 req/s, below SEC's 10 req/s), so ≥ 4.5 s + transfer.
 *   Retries (2 per frame, only on 429/5xx/network) can add at most 60 more.
 */
import { z } from "zod";
import { httpGet, ProviderError, secUserAgent } from "@/lib/server/providers/http";

export const SEC_FRAMES_BASE = "https://data.sec.gov/api/xbrl/frames";

export type FrameUnit = "USD" | "USD-per-shares";
export type FrameKind = "duration" | "instant";

/** Canonical screener inputs read from frames. */
export type InputKey =
  | "revenue"
  | "gross_profit"
  | "operating_income"
  | "net_income"
  | "cfo"
  | "capex"
  | "eps_diluted"
  | "total_assets"
  | "total_liabilities"
  | "equity"
  | "cash"
  | "long_term_debt";

export type FrameInputDef = {
  key: InputKey;
  label: string;
  kind: FrameKind;
  unit: FrameUnit;
  /** us-gaap concepts by priority: per company, the first available one wins. */
  concepts: string[];
};

export const FRAME_INPUTS: FrameInputDef[] = [
  { key: "revenue", label: "Chiffre d'affaires", kind: "duration", unit: "USD", concepts: ["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues"] },
  { key: "gross_profit", label: "Marge brute", kind: "duration", unit: "USD", concepts: ["GrossProfit"] },
  { key: "operating_income", label: "Résultat opérationnel", kind: "duration", unit: "USD", concepts: ["OperatingIncomeLoss"] },
  { key: "net_income", label: "Résultat net", kind: "duration", unit: "USD", concepts: ["NetIncomeLoss"] },
  { key: "cfo", label: "Cash-flow opérationnel", kind: "duration", unit: "USD", concepts: ["NetCashProvidedByUsedInOperatingActivities"] },
  { key: "capex", label: "CAPEX", kind: "duration", unit: "USD", concepts: ["PaymentsToAcquirePropertyPlantAndEquipment"] },
  { key: "eps_diluted", label: "BPA dilué", kind: "duration", unit: "USD-per-shares", concepts: ["EarningsPerShareDiluted"] },
  { key: "total_assets", label: "Total actif", kind: "instant", unit: "USD", concepts: ["Assets"] },
  { key: "total_liabilities", label: "Total passif (dettes)", kind: "instant", unit: "USD", concepts: ["Liabilities"] },
  { key: "equity", label: "Capitaux propres", kind: "instant", unit: "USD", concepts: ["StockholdersEquity"] },
  { key: "cash", label: "Trésorerie", kind: "instant", unit: "USD", concepts: ["CashAndCashEquivalentsAtCarryingValue"] },
  { key: "long_term_debt", label: "Dette long terme", kind: "instant", unit: "USD", concepts: ["LongTermDebt", "LongTermDebtNoncurrent"] },
];
export const FRAME_INPUT_BY_KEY = Object.fromEntries(FRAME_INPUTS.map((d) => [d.key, d])) as Record<InputKey, FrameInputDef>;

export type FrameRequest = {
  key: InputKey;
  taxonomy: "us-gaap";
  concept: string;
  /** priority of the concept within the input (0 = preferred) */
  priority: number;
  unit: FrameUnit;
  kind: FrameKind;
  /** frames period code: CY2024 or CY2025Q4I */
  period: string;
  /** calendar year the period belongs to */
  year: number;
  url: string;
};

export type FrameSpec = {
  /** complete calendar years, ascending (e.g. [2023, 2024, 2025]) */
  years: number[];
  /** instant period aligned with the last year end (e.g. CY2025Q4I) */
  instantPeriod: string;
  requests: FrameRequest[];
  /** number of HTTP calls a full refresh makes (without retries) */
  callCount: number;
};

export function frameUrl(taxonomy: string, concept: string, unit: string, period: string) {
  return `${SEC_FRAMES_BASE}/${taxonomy}/${concept}/${unit}/${period}.json`;
}

/**
 * Last complete calendar year whose annual frames are reasonably populated.
 * 10-K deadlines are 60–90 days after year end, so year Y is considered
 * complete from April of Y+1.
 */
export function lastCompleteYear(now = new Date()) {
  const y = now.getUTCFullYear();
  return now.getUTCMonth() >= 3 ? y - 1 : y - 2;
}

export function buildFrameSpec(opts: { now?: Date; lastYear?: number; years?: number; inputs?: InputKey[] } = {}): FrameSpec {
  const last = opts.lastYear ?? lastCompleteYear(opts.now);
  const n = Math.max(1, Math.min(opts.years ?? 3, 5));
  const years = Array.from({ length: n }, (_, i) => last - n + 1 + i);
  const instantPeriod = `CY${last}Q4I`;
  const wanted = new Set(opts.inputs ?? FRAME_INPUTS.map((d) => d.key));
  const requests: FrameRequest[] = [];
  for (const def of FRAME_INPUTS) {
    if (!wanted.has(def.key)) continue;
    def.concepts.forEach((concept, priority) => {
      const periods = def.kind === "duration" ? years.map((y) => ({ period: `CY${y}`, year: y })) : [{ period: instantPeriod, year: last }];
      for (const { period, year } of periods) {
        requests.push({ key: def.key, taxonomy: "us-gaap", concept, priority, unit: def.unit, kind: def.kind, period, year, url: frameUrl("us-gaap", concept, def.unit, period) });
      }
    });
  }
  return { years, instantPeriod, requests, callCount: requests.length };
}

// ---------- parsing ----------

export type FrameProvenance = {
  source: "SEC EDGAR XBRL frames";
  taxonomy: string;
  concept: string;
  /** unit as returned by SEC (e.g. "USD", "USD/shares") */
  unit: string;
  period: string;
  frameUrl: string;
  /** accession number of the filing that carried the fact */
  accn: string;
  start: string | null;
  end: string;
  /** not exposed by the frames API → always null */
  filed: string | null;
  fetchedAt: string;
};

export type FrameValue = {
  cik: number;
  entityName: string;
  loc: string | null;
  value: number;
  provenance: FrameProvenance;
};

export type FrameStatus = "ok" | "not_found" | "error";

export type FetchedFrame = {
  request: FrameRequest;
  status: FrameStatus;
  httpStatus?: number;
  error?: string;
  label?: string;
  /** points announced by SEC */
  pts: number;
  /** rows dropped because they did not match the expected shape */
  invalidRows: number;
  values: FrameValue[];
  fetchedAt: string;
  durationMs: number;
};

export type FramesResult = {
  spec: FrameSpec;
  frames: FetchedFrame[];
  summary: { calls: number; ok: number; notFound: number; failed: number; values: number };
  fetchedAt: string;
};

const RowSchema = z.object({
  accn: z.string(),
  cik: z.number().int(),
  entityName: z.string().default(""),
  loc: z.string().nullish(),
  start: z.string().nullish(),
  end: z.string(),
  val: z.number(),
});
const FrameSchema = z.object({
  taxonomy: z.string().optional(),
  tag: z.string().optional(),
  ccp: z.string().optional(),
  uom: z.string().optional(),
  label: z.string().optional(),
  pts: z.number().optional(),
  data: z.array(z.unknown()),
});

export function parseFrameJson(json: unknown, request: FrameRequest, fetchedAt = new Date().toISOString()) {
  const frame = FrameSchema.parse(json);
  const values: FrameValue[] = [];
  let invalidRows = 0;
  const unit = frame.uom ?? request.unit.replace("-per-", "/");
  for (const raw of frame.data) {
    const r = RowSchema.safeParse(raw);
    if (!r.success) {
      invalidRows++;
      continue;
    }
    const row = r.data;
    values.push({
      cik: row.cik,
      entityName: row.entityName,
      loc: row.loc && row.loc !== "-" ? row.loc : null,
      value: row.val,
      provenance: {
        source: "SEC EDGAR XBRL frames",
        taxonomy: frame.taxonomy ?? request.taxonomy,
        concept: frame.tag ?? request.concept,
        unit,
        period: frame.ccp ?? request.period,
        frameUrl: request.url,
        accn: row.accn,
        start: row.start ?? null,
        end: row.end,
        filed: null,
        fetchedAt,
      },
    });
  }
  return { label: frame.label, pts: frame.pts ?? frame.data.length, values, invalidRows };
}

// ---------- fetching ----------

/** Returns the parsed JSON body; throws an error carrying `status` on HTTP failure. */
export type FrameFetcher = (url: string) => Promise<unknown>;

export const defaultFrameFetcher: FrameFetcher = async (url) => {
  const res = await httpGet("sec-frames", url, {
    headers: { "User-Agent": secUserAgent(), Accept: "application/json" },
    timeoutMs: 60000,
    retries: 2,
  });
  return res.json();
};

export async function fetchFrames(
  spec: FrameSpec,
  opts: { fetcher?: FrameFetcher; concurrency?: number; onProgress?: (done: number, total: number, frame: FetchedFrame) => void } = {},
): Promise<FramesResult> {
  const fetcher = opts.fetcher ?? defaultFrameFetcher;
  // httpGet already serialises data.sec.gov to ≥150 ms between calls; a small
  // concurrency only overlaps transfer time, it never exceeds the pace.
  const concurrency = Math.max(1, Math.min(opts.concurrency ?? 3, 4));
  const frames: FetchedFrame[] = new Array(spec.requests.length);
  let next = 0;
  let done = 0;

  const one = async (request: FrameRequest): Promise<FetchedFrame> => {
    const t0 = Date.now();
    const fetchedAt = new Date().toISOString();
    try {
      const json = await fetcher(request.url);
      const parsed = parseFrameJson(json, request, fetchedAt);
      return { request, status: "ok", label: parsed.label, pts: parsed.pts, invalidRows: parsed.invalidRows, values: parsed.values, fetchedAt, durationMs: Date.now() - t0 };
    } catch (e) {
      const status = e instanceof ProviderError ? e.status : (e as { status?: number })?.status;
      const notFound = status === 404;
      return {
        request,
        status: notFound ? "not_found" : "error",
        httpStatus: status,
        error: notFound ? "Frame inexistant pour ce concept/période (404)." : (e as Error)?.message ?? String(e),
        pts: 0,
        invalidRows: 0,
        values: [],
        fetchedAt,
        durationMs: Date.now() - t0,
      };
    }
  };

  const worker = async () => {
    while (next < spec.requests.length) {
      const i = next++;
      frames[i] = await one(spec.requests[i]);
      done++;
      opts.onProgress?.(done, spec.requests.length, frames[i]);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));

  return {
    spec,
    frames,
    summary: {
      calls: frames.length,
      ok: frames.filter((f) => f.status === "ok").length,
      notFound: frames.filter((f) => f.status === "not_found").length,
      failed: frames.filter((f) => f.status === "error").length,
      values: frames.reduce((s, f) => s + f.values.length, 0),
    },
    fetchedAt: new Date().toISOString(),
  };
}
