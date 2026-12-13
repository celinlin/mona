/**
 * Shared types of the Document Intelligence pipeline.
 *
 * This file is type-only (no runtime code, no "server-only" import) so it can
 * be imported from both server modules and client components.
 *
 * Product rules reflected here:
 *  - every extracted item carries its page reference (`page`) and the verbatim
 *    passage it was read from (`rawText` / `text`);
 *  - uncertain items are flagged (`uncertain`, `alternatives`), never hidden;
 *  - nothing is invented: absent data is simply absent (optional fields).
 */

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

export interface ParsedPage {
  /** 1-based page index inside the document (sheet index for spreadsheets). */
  page: number;
  /** Human label: "Page 12", "Section 3", "Diapositive 4" or the sheet name. */
  label: string;
  text: string;
}

export interface ParsedTable {
  page: number;
  name?: string;
  rows: string[][];
}

export interface ParsedDoc {
  pages: ParsedPage[];
  tables: ParsedTable[];
  meta: { title?: string; author?: string; created?: string };
  /** User-facing warnings (French). */
  warnings: string[];
  /** True when the file has no usable text layer (scanned PDF). */
  needsOcr: boolean;
}

export type FileKind = "pdf" | "xlsx" | "csv" | "tsv" | "docx" | "pptx" | "html" | "xhtml" | "txt" | "md";

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

export type DocType =
  | "annual_report"
  | "10-K"
  | "10-Q"
  | "8-K"
  | "20-F"
  | "universal_registration"
  | "half_year_report"
  | "quarterly_report"
  | "investor_presentation"
  | "earnings_transcript"
  | "press_release"
  | "prospectus"
  | "analyst_report"
  | "market_study"
  | "financial_data"
  | "other";

/** A verbatim passage with its page reference. */
export interface PageRef {
  page: number;
  text: string;
}

export interface Classification {
  docType: DocType;
  confidence: number; // 0..1
  /** Human-readable evidence, e.g. `p. 1 : « FORM 10-K »`. */
  evidence: string[];
}

export type PeriodType = "FY" | "H1" | "H2" | "Q1" | "Q2" | "Q3" | "Q4" | "9M";

export interface PeriodInfo {
  fiscalYear?: number;
  periodLabel?: string;
  /** ISO date (YYYY-MM-DD) when an explicit end date was found. */
  periodEnd?: string;
  periodType?: PeriodType;
  evidence?: PageRef;
}

export type Scale = "units" | "thousands" | "millions" | "billions";

export interface UnitsInfo {
  /** ISO 4217 code (EUR, USD, GBP, CHF, JPY...). */
  currency?: string;
  units?: Scale;
  evidence?: PageRef;
  /** True when several different scales/currencies were declared in the document. */
  conflicting?: boolean;
}

export interface IssuerCandidate {
  name: string;
  ticker?: string;
  cik?: string;
  companyId?: number;
}

export interface IssuerMatch {
  issuer: string;
  ticker?: string;
  companyId?: number;
  cik?: string;
  confidence: number;
  evidence?: PageRef;
}

export type MetricKey =
  | "revenue"
  | "operating_income"
  | "net_income"
  | "eps_diluted"
  | "free_cash_flow"
  | "operating_cash_flow"
  | "capex"
  | "net_debt"
  | "total_debt"
  | "cash"
  | "equity"
  | "total_assets"
  | "gross_margin"
  | "operating_margin"
  | "dividend_per_share";

/** How the value should be read: a monetary amount, a percentage or a per-share amount. */
export type FigureUnit = "currency" | "percent" | "per_share";

export interface KeyFigureSource {
  value: number;
  rawText: string;
  page: number;
  label: string;
}

export interface KeyFigure {
  metric: MetricKey;
  /** Label exactly as written in the document. */
  label: string;
  /** Number as written (sign applied), NOT multiplied by the scale. */
  value: number;
  /** Verbatim passage / table row the value was read from. */
  rawText: string;
  unit: FigureUnit;
  /** Scale declared for the value (null = unknown → figure is flagged uncertain). */
  scale: Scale | null;
  /** value × scale, only when the scale is known. */
  valueInUnits?: number;
  currency?: string;
  /** Period of the column / sentence (e.g. "2025", "S1 2025"), when identified. */
  period?: string;
  page: number;
  /** Where the value was read: structured table, table-like text line, or prose. */
  source: "table" | "line" | "text";
  confidence: number;
  uncertain: boolean;
  /** Reasons for the uncertainty flag (French). */
  notes?: string[];
  /** Other values found for the same metric (kept visible, never silently dropped). */
  alternatives?: KeyFigureSource[];
}

export type RiskCategory =
  | "marché"
  | "réglementaire"
  | "liquidité"
  | "change"
  | "juridique"
  | "opérationnel"
  | "géopolitique"
  | "cyber"
  | "climat"
  | "concurrence"
  | "autre";

export interface RiskPassage {
  text: string;
  page: number;
  category: RiskCategory;
  score: number;
  /** Keywords that triggered the detection. */
  keywords: string[];
}

export interface DocSummary {
  method: "extractive";
  overview: string;
  highlights: PageRef[];
  guidance: PageRef[];
  keyFigures: KeyFigure[];
  risks: RiskPassage[];
  /** Detection details, so the UI can show *why* a type/period/issuer was chosen. */
  detection?: {
    classification?: Classification;
    period?: PeriodInfo;
    units?: UnitsInfo;
    issuer?: IssuerMatch | null;
  };
}

export interface SuspiciousPassage {
  text: string;
  page?: number;
  /** Short description of the pattern that matched (French). */
  reason: string;
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

export type DocumentStatus = "queued" | "processing" | "ready" | "needs_ocr" | "error";
export type DocumentStage = "parsing" | "classifying" | "extracting" | "indexing";

/** camelCase mapping of the `documents` table (JSON columns decoded). */
export interface DocumentRow {
  id: number;
  userId: string;
  filename: string;
  mime: string;
  ext: string;
  size: number;
  sha256: string;
  sourceUrl: string | null;
  status: DocumentStatus;
  stage: DocumentStage | null;
  error: string | null;
  docType: DocType | null;
  docTypeConfidence: number | null;
  issuer: string | null;
  companyId: number | null;
  fiscalYear: number | null;
  periodLabel: string | null;
  periodEnd: string | null;
  currency: string | null;
  units: string | null;
  language: "fr" | "en" | null;
  pageCount: number | null;
  textChars: number | null;
  folder: string;
  tags: string[];
  summary: DocSummary | null;
  metrics: KeyFigure[];
  risks: RiskPassage[];
  warnings: string[];
  duplicateOf: number | null;
  previousVersionId: number | null;
  createdAt: string;
  processedAt: string | null;
}

/** Lighter row used by listings (heavy JSON columns omitted). */
export type DocumentListItem = Omit<DocumentRow, "summary" | "metrics" | "risks">;

export interface DocumentFilters {
  q?: string;
  companyId?: number;
  docType?: DocType;
  year?: number;
  folder?: string;
  status?: DocumentStatus;
  limit?: number;
  offset?: number;
}

export interface DocumentPage {
  documentId: number;
  page: number;
  label: string;
  text: string;
  pageCount: number;
  tables: ParsedTable[];
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export interface SearchHit {
  chunkId: number;
  documentId: number;
  filename: string;
  page: number;
  /** Raw chunk text (untrusted document content — escape before rendering). */
  text: string;
  /** HTML-escaped excerpt where matches are wrapped in <mark>…</mark>. Safe to render as HTML. */
  snippet: string;
  /** Higher is better (negated BM25). */
  score: number;
}

export interface SearchOptions {
  documentIds?: number[];
  limit?: number;
}

export interface LibraryHit {
  documentId: number;
  filename: string;
  docType: DocType | null;
  issuer: string | null;
  fiscalYear: number | null;
  matches: number;
  score: number;
  /** Best passages (max 3) with page refs. */
  passages: { page: number; snippet: string; chunkId: number }[];
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

export interface FigureChange {
  metric: MetricKey;
  label: string;
  old: KeyFigureSource & { scale: Scale | null; unit: FigureUnit; period?: string } | null;
  new: KeyFigureSource & { scale: Scale | null; unit: FigureUnit; period?: string } | null;
  /** Absolute change in the new figure's scale (null when not comparable). */
  change: number | null;
  /** Relative change in % (null when not comparable or old = 0). */
  changePct: number | null;
  comparable: boolean;
  note?: string;
}

export interface GuidanceChange {
  kind: "added" | "removed" | "modified";
  a?: PageRef;
  b?: PageRef;
  similarity?: number;
}

export interface ModifiedPassage {
  a: PageRef;
  b: PageRef;
  similarity: number;
}

export interface DocDiff {
  method: "deterministic";
  a: { documentId?: number; label?: string };
  b: { documentId?: number; label?: string };
  figures: FigureChange[];
  newRisks: RiskPassage[];
  removedRisks: RiskPassage[];
  guidance: GuidanceChange[];
  modifiedPassages: ModifiedPassage[];
}
