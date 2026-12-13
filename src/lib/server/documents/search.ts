import "server-only";
import { asUser, placeholders } from "@/lib/server/db";
import type { LibraryHit, SearchHit, SearchOptions } from "./types";
import { escapeHtml, stripDiacritics } from "./text";

/**
 * Full-text search over the user's passages (PostgreSQL tsvector, 'simple' configuration on
 * accent-stripped text, ranked with ts_rank_cd). Runs inside asUser(): RLS restricts rows to the owner.
 * A semantic backend can be plugged later through SearchBackend.
 */
export interface SearchBackend {
  readonly id: string;
  search(userId: string, query: string, opts?: SearchOptions): Promise<SearchHit[]>;
}

// prettier-ignore
const STOPWORDS = new Set([
  "le","la","les","un","une","des","du","de","d","l","et","ou","en","au","aux","a","ce","ces","cet","cette","qui","que","quoi","dont",
  "dans","par","pour","sur","sous","avec","sans","est","sont","etre","ete","il","elle","ils","elles","on","nous","vous","je","tu","se","sa","son","ses",
  "leur","leurs","ne","pas","plus","moins","tres","quel","quelle","quels","quelles","comment","combien","pourquoi","y","t","s","n","m","c","qu",
  "the","an","and","or","of","to","in","on","at","by","for","with","without","is","are","was","were","be","been","it","its","this","that","these",
  "those","what","which","who","how","why","when","where","do","does","did","from","as","not","no","but","if","than","then","so","our","their","his","her",
]);

const MAX_TERMS = 24;

/** Normalisation used both for indexing (search_text) and querying. */
export const normalizeForSearch = (s: string) => stripDiacritics(s.toLowerCase());

/** Builds a safe to_tsquery() expression (letters/digits only, OR-combined, prefix match on long terms). */
export function buildTsQuery(input: string): string | null {
  const tokens = normalizeForSearch(input.slice(0, 500)).match(/[\p{L}\p{N}]+/gu) ?? [];
  const terms: string[] = [];
  const seen = new Set<string>();
  for (const t of tokens) {
    if (STOPWORDS.has(t)) continue;
    if (t.length < 2 && !/\d/.test(t)) continue;
    if (seen.has(t)) continue;
    seen.add(t);
    terms.push(t.length >= 5 ? `${t}:*` : t);
    if (terms.length >= MAX_TERMS) break;
  }
  return terms.length ? terms.join(" | ") : null;
}
/** Kept for compatibility with earlier imports. */
export const buildFtsQuery = buildTsQuery;

const MARK_OPEN = "";
const MARK_CLOSE = "";
function safeSnippet(raw: string): string {
  return escapeHtml(raw.replace(/[-]/g, ""))
    .replace(new RegExp(MARK_OPEN, "g"), "<mark>")
    .replace(new RegExp(MARK_CLOSE, "g"), "</mark>");
}

type RawHit = { id: number; document_id: number; filename: string; page: number; text: string; snip: string; rank: number };

export async function searchChunks(userId: string, query: string, opts: SearchOptions = {}): Promise<SearchHit[]> {
  const tsq = buildTsQuery(query);
  if (!tsq) return [];
  const limit = Math.max(1, Math.min(opts.limit ?? 20, 500));
  const params: unknown[] = [tsq, userId, limit];
  let docFilter = "";
  if (opts.documentIds) {
    const ids = opts.documentIds.filter((x) => Number.isInteger(x));
    if (!ids.length) return [];
    docFilter = ` and c.document_id in (${placeholders(ids.length, 4)})`;
    params.push(...ids);
  }
  const rows = await asUser(userId, (t) =>
    t.query<RawHit>(
      `select c.id, c.document_id, d.filename, c.page, c.text,
              ts_headline('simple', c.text, to_tsquery('simple', $1), 'StartSel=${MARK_OPEN}, StopSel=${MARK_CLOSE}, MaxWords=40, MinWords=18, MaxFragments=1') as snip,
              ts_rank_cd(c.tsv, to_tsquery('simple', $1)) as rank
         from document_chunks c join documents d on d.id = c.document_id
        where c.tsv @@ to_tsquery('simple', $1) and c.user_id = $2${docFilter}
        order by rank desc
        limit $3`,
      params,
    ),
  );
  return rows.map((r) => ({
    chunkId: r.id,
    documentId: r.document_id,
    filename: r.filename,
    page: r.page,
    text: r.text,
    snippet: safeSnippet(r.snip),
    score: Math.round(r.rank * 1000) / 1000,
  }));
}

export async function searchLibrary(userId: string, query: string, opts: { limit?: number } = {}): Promise<LibraryHit[]> {
  const hits = await searchChunks(userId, query, { limit: 500 });
  if (!hits.length) return [];
  const byDoc = new Map<number, SearchHit[]>();
  for (const h of hits) (byDoc.get(h.documentId) ?? byDoc.set(h.documentId, []).get(h.documentId)!).push(h);
  const ids = [...byDoc.keys()];
  const meta = await asUser(userId, (t) =>
    t.query<{ id: number; doc_type: string | null; issuer: string | null; fiscal_year: number | null }>(
      `select id, doc_type, issuer, fiscal_year from documents where user_id = $1 and id in (${placeholders(ids.length, 2)})`,
      [userId, ...ids],
    ),
  );
  const metaById = new Map(meta.map((m) => [m.id, m]));
  const out: LibraryHit[] = [];
  for (const [documentId, arr] of byDoc) {
    const m = metaById.get(documentId);
    if (!m) continue;
    arr.sort((a, b) => b.score - a.score);
    const score = arr.slice(0, 5).reduce((s, h, i) => s + h.score / (i + 1), 0);
    out.push({
      documentId,
      filename: arr[0].filename,
      docType: (m.doc_type as LibraryHit["docType"]) ?? null,
      issuer: m.issuer,
      fiscalYear: m.fiscal_year,
      matches: arr.length,
      score: Math.round(score * 1000) / 1000,
      passages: arr.slice(0, 3).map((h) => ({ page: h.page, snippet: h.snippet, chunkId: h.chunkId })),
    });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, opts.limit ?? 20);
}

export const bm25Backend: SearchBackend = { id: "postgres-fts", search: searchChunks };
let activeBackend: SearchBackend = bm25Backend;
export const setSearchBackend = (b: SearchBackend) => void (activeBackend = b);
export const getSearchBackend = () => activeBackend;
