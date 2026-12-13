import "server-only";
import crypto from "node:crypto";
import { asUser, q, one, placeholders, type Q } from "@/lib/server/db";
import { deleteObject, getObject, putObject } from "@/lib/server/storage";
import { analyzeDocument, diffDocuments } from "./analyze";
import { chunkPages } from "./chunk";
import { DocumentParseError, extensionOf, parseDocument, validateUpload } from "./parse";
import { flagSuspiciousInstructions } from "./safety";
import { buildTsQuery, normalizeForSearch } from "./search";
import type {
  DocDiff,
  DocumentFilters,
  DocumentListItem,
  DocumentPage,
  DocumentRow,
  DocumentStage,
  DocumentStatus,
  IssuerCandidate,
  ParsedTable,
  SuspiciousPassage,
} from "./types";

/**
 * Persistence & processing pipeline for user documents.
 * All read/write entry points that take a `userId` filter by it.
 */

// ---------------------------------------------------------------------------
// Row mapping
// ---------------------------------------------------------------------------

interface DbDocument {
  id: number;
  user_id: string;
  filename: string;
  mime: string;
  ext: string;
  size: number;
  sha256: string;
  storage_path: string;
  source_url: string | null;
  status: string;
  stage: string | null;
  error: string | null;
  doc_type: string | null;
  doc_type_confidence: number | null;
  issuer: string | null;
  company_id: number | null;
  fiscal_year: number | null;
  period_label: string | null;
  period_end: string | null;
  currency: string | null;
  units: string | null;
  language: string | null;
  page_count: number | null;
  text_chars: number | null;
  folder: string;
  tags: unknown;
  summary: unknown;
  metrics: unknown;
  risks: unknown;
  warnings: unknown;
  duplicate_of: number | null;
  previous_version_id: number | null;
  created_at: string;
  processed_at: string | null;
}

/** jsonb columns arrive parsed; legacy text values are parsed defensively. */
function json<T>(s: unknown, fallback: T): T {
  if (s === null || s === undefined || s === "") return fallback;
  if (typeof s !== "string") return s as T;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

function toListItem(r: DbDocument): DocumentListItem {
  return {
    id: r.id,
    userId: r.user_id,
    filename: r.filename,
    mime: r.mime,
    ext: r.ext,
    size: r.size,
    sha256: r.sha256,
    sourceUrl: r.source_url,
    status: r.status as DocumentStatus,
    stage: (r.stage as DocumentStage | null) ?? null,
    error: r.error,
    docType: r.doc_type as DocumentRow["docType"],
    docTypeConfidence: r.doc_type_confidence,
    issuer: r.issuer,
    companyId: r.company_id,
    fiscalYear: r.fiscal_year,
    periodLabel: r.period_label,
    periodEnd: r.period_end,
    currency: r.currency,
    units: r.units,
    language: (r.language as DocumentRow["language"]) ?? null,
    pageCount: r.page_count,
    textChars: r.text_chars,
    folder: r.folder,
    tags: json<string[]>(r.tags, []),
    warnings: json<string[]>(r.warnings, []),
    duplicateOf: r.duplicate_of,
    previousVersionId: r.previous_version_id,
    createdAt: r.created_at,
    processedAt: r.processed_at,
  };
}

function toRow(r: DbDocument): DocumentRow {
  return {
    ...toListItem(r),
    summary: json(r.summary, null),
    metrics: json(r.metrics, []),
    risks: json(r.risks, []),
  };
}

const LIST_COLUMNS = `id, user_id, filename, mime, ext, size, sha256, storage_path, source_url, status, stage, error, doc_type,
  doc_type_confidence, issuer, company_id, fiscal_year, period_label, period_end, currency, units, language, page_count,
  text_chars, folder, tags, NULL AS summary, NULL AS metrics, NULL AS risks, warnings, duplicate_of, previous_version_id,
  created_at, processed_at`;

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export interface CreateDocumentInput {
  filename: string;
  mime: string;
  buffer: Buffer;
  sourceUrl?: string;
  folder?: string;
  companyId?: number | null;
}

/**
 * Store an uploaded file in the private storage and queue it for processing.
 * Validates size + magic bytes first (throws DocumentParseError with a French message).
 * Same user + same SHA-256 → returns the existing document (`duplicateOf`), nothing is reprocessed.
 */
export async function createDocument(userId: string, input: CreateDocumentInput): Promise<{ id: number; duplicateOf?: number }> {
  const kind = validateUpload(input.buffer, input.filename, input.mime);
  const sha = crypto.createHash("sha256").update(input.buffer).digest("hex");
  const existing = await asUser(userId, (t) => t.query<{ id: number }>("select id from documents where user_id = $1 and sha256 = $2 order by id limit 1", [userId, sha]));
  if (existing[0]) return { id: existing[0].id, duplicateOf: existing[0].id };
  const ext = (extensionOf(input.filename) || kind).replace(/[^a-z0-9]/gi, "").slice(0, 8) || "bin";
  const key = await putObject(userId, `${sha}.${ext}`, input.buffer, input.mime || "application/octet-stream");
  const filename = sanitizeFilename(input.filename);
  const rows = await asUser(userId, (t) =>
    t.query<{ id: number }>(
      `insert into documents (user_id, filename, mime, ext, size, sha256, storage_path, source_url, status, folder, company_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8,'queued',$9,$10) returning id`,
      [userId, filename, input.mime || "application/octet-stream", ext, input.buffer.length, sha, key, input.sourceUrl ?? null, input.folder?.trim() || "Bibliothèque", input.companyId ?? null],
    ),
  );
  return { id: rows[0].id };
}

function sanitizeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return base.slice(0, 255) || "document";
}

// ---------------------------------------------------------------------------
// Processing
// ---------------------------------------------------------------------------

let companyCache: { at: number; list: IssuerCandidate[] } | null = null;

/** Known issuers: tracked companies + SEC ticker directory (public data, cached 10 min). */
async function issuerCandidates(): Promise<IssuerCandidate[]> {
  if (companyCache && Date.now() - companyCache.at < 10 * 60_000) return companyCache.list;
  const companies = await q<{ id: number; cik: string; ticker: string; name: string }>("select id, cik, ticker, name from companies");
  const byCik = new Map(companies.map((c) => [c.cik, c.id]));
  const dir = await q<{ ticker: string; cik: string; name: string }>("select ticker, cik, name from ticker_directory");
  const list: IssuerCandidate[] = [
    ...companies.map((c) => ({ name: c.name, ticker: c.ticker, cik: c.cik, companyId: c.id })),
    ...dir.map((t) => ({ name: t.name, ticker: t.ticker, cik: t.cik, companyId: byCik.get(t.cik) })),
  ];
  companyCache = { at: Date.now(), list };
  return list;
}

async function clearDerived(t: Q, documentId: number) {
  await t.query("delete from document_chunks where document_id = $1", [documentId]);
  await t.query("delete from document_pages where document_id = $1", [documentId]);
  await t.query("delete from document_tables where document_id = $1", [documentId]);
}

async function setStage(userId: string, id: number, stage: DocumentStage) {
  await asUser(userId, (t) => t.query("update documents set status = 'processing', stage = $1, error = null where id = $2", [stage, id]));
}

// Private-use chars are reserved for our internal markers (snippets): strip them from document text.
const cleanText = (s: string) => s.replace(/[-]/g, "");

async function insertMany(t: Q, table: string, cols: string[], rows: unknown[][]) {
  const per = Math.max(1, Math.floor(30000 / cols.length));
  for (let i = 0; i < rows.length; i += per) {
    const chunk = rows.slice(i, i + per);
    const values = chunk.map((_, r) => `(${placeholders(cols.length, r * cols.length + 1)})`).join(",");
    await t.query(`insert into ${table} (${cols.join(",")}) values ${values}`, chunk.flat());
  }
}

/**
 * Parse → classify → extract → index one document. Idempotent: previous pages/tables/chunks are replaced.
 * Runs with the OWNER's identity (asUser), so even the background worker goes through RLS for writes.
 * Never throws for document errors (the row gets status 'error' with a French message).
 */
export async function processDocument(id: number): Promise<DocumentStatus> {
  const owner = await one<{ user_id: string }>("select user_id from documents where id = $1", [id]);
  if (!owner) throw new Error(`Document ${id} introuvable`);
  const userId = owner.user_id;
  const [row] = await asUser(userId, (t) => t.query<DbDocument>("select * from documents where id = $1", [id]));
  try {
    await setStage(userId, id, "parsing");
    const buffer = await getObject(row.storage_path);
    if (!buffer) throw new DocumentParseError("Fichier source introuvable dans le stockage privé.", "corrupt");
    const parsed = await parseDocument({ buffer, filename: row.filename, mime: row.mime });
    const pages = parsed.pages.map((p) => ({ ...p, text: cleanText(p.text) }));
    const tables: ParsedTable[] = parsed.tables.map((t) => ({ ...t, rows: t.rows.map((r) => r.map(cleanText)) }));

    await setStage(userId, id, "classifying");
    const ext = row.ext.toLowerCase();
    const analysis = analyzeDocument({
      pages,
      tables,
      filename: row.filename,
      companies: await issuerCandidates(),
      tableHint: ext === "xlsx" || ext === "xlsm" ? "en" : undefined,
    });

    // A company assigned explicitly (SEC filing import, user choice) wins over text-based detection.
    const preset = row.company_id ? await one<{ name: string }>("select name from companies where id = $1", [row.company_id]) : undefined;
    if (preset) {
      const detected = analysis.issuer?.issuer;
      analysis.issuer = { ...(analysis.issuer ?? {}), issuer: preset.name, companyId: row.company_id ?? undefined, confidence: 1 };
      if (analysis.summary.detection) analysis.summary.detection.issuer = analysis.issuer;
      if (detected && detected !== preset.name) analysis.summary.overview = analysis.summary.overview.split(detected).join(preset.name);
    }
    await setStage(userId, id, "extracting");
    const warnings = [...parsed.warnings];
    const suspicious = flagSuspiciousInstructions(pages);
    if (suspicious.length) {
      const pagesList = [...new Set(suspicious.map((s) => s.page))].slice(0, 15).join(", ");
      warnings.push(`Passage(s) ressemblant à des instructions adressées à une IA (p. ${pagesList}) : contenu traité comme simple donnée, jamais exécuté.`);
    }
    if (analysis.units.conflicting) warnings.push("Plusieurs échelles ou devises sont déclarées dans le document : vérifier les unités des chiffres extraits.");
    const uncertain = analysis.keyFigures.filter((k) => k.uncertain).length;
    if (uncertain) warnings.push(`${uncertain} chiffre(s) clé(s) marqué(s) incertain(s) : vérifier la source citée.`);
    if (analysis.issuer && analysis.issuer.confidence < 0.5) warnings.push(`Émetteur identifié avec une confiance faible (${analysis.issuer.issuer}).`);
    const emptyPages = pages.filter((p) => p.text.trim().length < 20).map((p) => p.page);
    if (emptyPages.length && !parsed.needsOcr && emptyPages.length < pages.length)
      warnings.push(`${emptyPages.length} page(s) sans texte exploitable (non traitées) : ${emptyPages.slice(0, 20).join(", ")}${emptyPages.length > 20 ? "…" : ""}.`);

    await setStage(userId, id, "indexing");
    const chunks = chunkPages(pages);
    const status: DocumentStatus = parsed.needsOcr ? "needs_ocr" : "ready";
    const companyId = preset ? row.company_id : analysis.issuer?.companyId ?? null;
    const fiscalYear = analysis.period.fiscalYear ?? null;
    const docType = analysis.classification.docType;

    await asUser(userId, async (t) => {
      await clearDerived(t, id);
      await insertMany(t, "document_pages", ["document_id", "user_id", "page", "label", "text"], pages.map((p) => [id, userId, p.page, p.label, p.text]));
      await insertMany(t, "document_tables", ["document_id", "user_id", "page", "name", "rows"], tables.map((tb) => [id, userId, tb.page, tb.name ?? null, JSON.stringify(tb.rows)]));
      await insertMany(
        t,
        "document_chunks",
        ["document_id", "user_id", "page", "ord", "char_start", "char_end", "text", "search_text"],
        chunks.map((c) => [id, userId, c.page, c.ord, c.start, c.end, c.text, normalizeForSearch(c.text)]),
      );
      let previous: number | null = null;
      if (companyId !== null && fiscalYear !== null && docType !== "other") {
        const prev = await t.query<{ id: number }>(
          `select id from documents where user_id = $1 and company_id = $2 and doc_type = $3 and fiscal_year < $4 and id <> $5
           order by fiscal_year desc, id desc limit 1`,
          [userId, companyId, docType, fiscalYear, id],
        );
        previous = prev[0]?.id ?? null;
      }
      await t.query(
        `update documents set status = $1, stage = null, error = null, doc_type = $2, doc_type_confidence = $3, issuer = $4, company_id = $5,
           fiscal_year = $6, period_label = $7, period_end = $8, currency = $9, units = $10, language = $11, page_count = $12, text_chars = $13,
           tags = $14::jsonb, summary = $15::jsonb, metrics = $16::jsonb, risks = $17::jsonb, warnings = $18::jsonb, previous_version_id = $19, processed_at = now()
         where id = $20`,
        [
          status,
          docType,
          analysis.classification.confidence,
          analysis.issuer?.issuer ?? null,
          companyId,
          fiscalYear,
          analysis.period.periodLabel ?? null,
          analysis.period.periodEnd ?? null,
          analysis.units.currency ?? null,
          analysis.units.units ?? null,
          analysis.language,
          pages.length,
          pages.reduce((s, p) => s + p.text.length, 0),
          JSON.stringify(analysis.tags),
          JSON.stringify(analysis.summary),
          JSON.stringify(analysis.keyFigures),
          JSON.stringify(analysis.risks),
          JSON.stringify(warnings),
          previous,
          id,
        ],
      );
    });
    return status;
  } catch (e) {
    const message = e instanceof DocumentParseError ? e.message : `Erreur de traitement : ${String((e as Error)?.message ?? e).slice(0, 300)}`;
    await asUser(userId, (t) => t.query("update documents set status = 'error', stage = null, error = $1, processed_at = now() where id = $2", [message, id]));
    return "error";
  }
}

let queueRun: Promise<number> | null = null;

/**
 * Process up to `limit` queued documents (background worker / scheduled job).
 * Claims are atomic (update … where status = 'queued'), so several workers can share the queue.
 */
export function processQueue(limit = 5): Promise<number> {
  if (queueRun) return queueRun;
  queueRun = (async () => {
    let n = 0;
    try {
      const ids = await q<{ id: number }>("select id from documents where status = 'queued' order by id limit $1", [limit]);
      for (const { id } of ids) {
        const claimed = await q<{ id: number }>("update documents set status = 'processing', stage = 'parsing' where id = $1 and status = 'queued' returning id", [id]);
        if (!claimed.length) continue;
        await processDocument(id);
        n++;
      }
      // documents stuck in "processing" for > 30 min (crashed worker) are re-queued
      await q("update documents set status = 'queued', stage = null where status = 'processing' and coalesce(processed_at, created_at) < now() - interval '30 minutes'");
    } finally {
      queueRun = null;
    }
    return n;
  })();
  return queueRun;
}

export async function requeueDocument(userId: string, id: number): Promise<boolean> {
  const r = await asUser(userId, (t) => t.query("update documents set status = 'queued', stage = null, error = null where id = $1 and user_id = $2 returning id", [id, userId]));
  return r.length > 0;
}

// ---------------------------------------------------------------------------
// Delete / update
// ---------------------------------------------------------------------------

export async function deleteDocument(userId: string, id: number): Promise<boolean> {
  const rows = await asUser(userId, async (t) => {
    const r = await t.query<{ storage_path: string }>("delete from documents where id = $1 and user_id = $2 returning storage_path", [id, userId]);
    return r;
  });
  if (!rows.length) return false;
  const stillUsed = await asUser(userId, (t) => t.query("select 1 from documents where storage_path = $1 limit 1", [rows[0].storage_path]));
  if (!stillUsed.length) await deleteObject(rows[0].storage_path);
  return true;
}

export async function updateDocumentMeta(userId: string, id: number, patch: { folder?: string; tags?: string[] }): Promise<boolean> {
  const sets: string[] = [];
  const params: unknown[] = [];
  if (patch.folder !== undefined) {
    params.push(patch.folder.trim().slice(0, 120) || "Bibliothèque");
    sets.push(`folder = $${params.length}`);
  }
  if (patch.tags !== undefined) {
    params.push(JSON.stringify([...new Set(patch.tags.map((t) => t.trim().slice(0, 60)).filter(Boolean))].slice(0, 50)));
    sets.push(`tags = $${params.length}::jsonb`);
  }
  if (!sets.length) return false;
  params.push(id, userId);
  const r = await asUser(userId, (t) => t.query(`update documents set ${sets.join(", ")} where id = $${params.length - 1} and user_id = $${params.length} returning id`, params));
  return r.length > 0;
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => "\\" + c);

export async function listDocuments(userId: string, filters: DocumentFilters = {}): Promise<DocumentListItem[]> {
  const params: unknown[] = [userId];
  const where: string[] = ["user_id = $1"];
  const add = (sql: string, v: unknown) => {
    params.push(v);
    where.push(sql.replace("?", `$${params.length}`));
  };
  if (filters.companyId !== undefined) add("company_id = ?", filters.companyId);
  if (filters.docType) add("doc_type = ?", filters.docType);
  if (filters.year !== undefined) add("fiscal_year = ?", filters.year);
  if (filters.folder) add("folder = ?", filters.folder);
  if (filters.status) add("status = ?", filters.status);
  const text = filters.q?.trim();
  if (text) {
    params.push(`%${escapeLike(text)}%`);
    const p = `$${params.length}`;
    const ors = [`filename ilike ${p}`, `issuer ilike ${p}`, `tags::text ilike ${p}`];
    const tsq = buildTsQuery(text);
    if (tsq) {
      params.push(tsq);
      ors.push(`id in (select c.document_id from document_chunks c where c.tsv @@ to_tsquery('simple', $${params.length}) and c.user_id = $1)`);
    }
    where.push(`(${ors.join(" or ")})`);
  }
  const limit = Math.max(1, Math.min(filters.limit ?? 200, 1000));
  const offset = Math.max(0, filters.offset ?? 0);
  params.push(limit, offset);
  const rows = await asUser(userId, (t) =>
    t.query<DbDocument>(`select ${LIST_COLUMNS} from documents where ${where.join(" and ")} order by created_at desc, id desc limit $${params.length - 1} offset $${params.length}`, params),
  );
  return rows.map(toListItem);
}

export async function getDocument(userId: string, id: number): Promise<DocumentRow | null> {
  const r = await asUser(userId, (t) => t.query<DbDocument>("select * from documents where id = $1 and user_id = $2", [id, userId]));
  return r[0] ? toRow(r[0]) : null;
}

export async function getPage(userId: string, id: number, page: number): Promise<DocumentPage | null> {
  return asUser(userId, async (t) => {
    const doc = await t.query("select id from documents where id = $1 and user_id = $2", [id, userId]);
    if (!doc.length) return null;
    const p = (await t.query<{ page: number; label: string | null; text: string }>("select page, label, text from document_pages where document_id = $1 and page = $2", [id, page]))[0];
    if (!p) return null;
    const count = (await t.query<{ n: number }>("select count(*)::int n from document_pages where document_id = $1", [id]))[0].n;
    const tables = (await t.query<{ page: number; name: string | null; rows: unknown }>("select page, name, rows from document_tables where document_id = $1 and page = $2 order by id", [id, page])).map((tb) => ({
      page: tb.page,
      name: tb.name ?? undefined,
      rows: json<string[][]>(tb.rows, []),
    }));
    return { documentId: id, page: p.page, label: p.label ?? `Page ${p.page}`, text: p.text, pageCount: count, tables };
  });
}

/** Original file bytes, after an RLS ownership check. */
export async function getDocumentFile(userId: string, id: number): Promise<{ data: Buffer; filename: string; mime: string } | null> {
  const r = await asUser(userId, (t) => t.query<{ storage_path: string; filename: string; mime: string }>("select storage_path, filename, mime from documents where id = $1 and user_id = $2", [id, userId]));
  if (!r[0]) return null;
  const data = await getObject(r[0].storage_path);
  return data ? { data, filename: r[0].filename, mime: r[0].mime } : null;
}

async function loadPages(userId: string, id: number): Promise<{ page: number; label: string; text: string }[]> {
  return asUser(userId, (t) => t.query("select page, coalesce(label, 'Page ' || page) as label, text from document_pages where document_id = $1 order by page", [id]));
}

/** Passages that look like prompt-injection attempts (for the AI layer to warn / fence). */
export async function getSuspiciousPassages(userId: string, id: number): Promise<SuspiciousPassage[]> {
  const pages = await loadPages(userId, id);
  return pages.length ? flagSuspiciousInstructions(pages) : [];
}

/** Compare two of the user's documents (A = older, B = newer). Null if either is missing. */
export async function diffStoredDocuments(userId: string, idA: number, idB: number): Promise<DocDiff | null> {
  const a = await getDocument(userId, idA);
  const b = await getDocument(userId, idB);
  if (!a || !b) return null;
  return diffDocuments(
    { documentId: a.id, label: a.filename, pages: await loadPages(userId, a.id), keyFigures: a.metrics },
    { documentId: b.id, label: b.filename, pages: await loadPages(userId, b.id), keyFigures: b.metrics },
  );
}
