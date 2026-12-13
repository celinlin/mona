/** Pure SQL-building helpers (DuckDB dialect). Every identifier and literal is quoted. */

export const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;
export const quoteLiteral = (v: string) => `'${v.replace(/'/g, "''")}'`;

/** Column holding the source row number (1-based line in the sheet / data row in the file). */
export const ROW_COL = "__row";

const RESERVED = new Set(["select", "from", "where", "group", "order", "by", "table", "limit", "join", "on", "as", "and", "or", "not", "null", "union", "case", "when", "then", "else", "end", "with", "having", "values", "create", "drop", "insert", "update", "delete", "all", "any", "user", "default", "check", "primary", "foreign", "references", "column", "desc", "asc", "in", "is", "like", "between", "distinct", "into", "offset", "window", "over"]);

/** Readable, unique, unquoted-safe table name derived from a file (and sheet) name. */
export function tableNameFor(fileName: string, taken: readonly string[], sheet?: string): string {
  const stem = fileName.replace(/\.(csv|tsv|txt|parquet|json|jsonl|ndjson|xlsx|xlsm)$/i, "");
  const raw = sheet ? `${stem}_${sheet}` : stem;
  let base = raw
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 48)
    .replace(/_$/, "");
  if (!base) base = "table";
  if (/^\d/.test(base)) base = `t_${base}`;
  if (RESERVED.has(base)) base = `${base}_t`;
  const set = new Set(taken.map((t) => t.toLowerCase()));
  if (!set.has(base)) return base;
  for (let i = 2; ; i++) if (!set.has(`${base}_${i}`)) return `${base}_${i}`;
}

const NUM = String.raw`[-+]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:e[-+]?\d+)?`;
const CMP_RE = new RegExp(String.raw`^(>=|<=|<>|!=|=|>|<)\s*(${NUM})$`, "i");
const RANGE_RE = new RegExp(String.raw`^(${NUM})\s*\.\.\s*(${NUM})$`, "i");

const toNum = (s: string) => String(Number(s.replace(",", ".")));

/**
 * Translate a small filter grammar into a SQL predicate.
 *  - `null` / `vide` → IS NULL ; `!null` / `non vide` → IS NOT NULL
 *  - numeric columns: `> 10`, `<= 2,5`, `= 3`, `!= 0`, `10..20`
 *  - otherwise: case-insensitive "contains" (% and _ act as wildcards)
 */
export function buildFilterClause(column: string, expr: string, numeric: boolean): string | null {
  const e = expr.trim();
  if (!e) return null;
  const c = quoteIdent(column);
  const l = e.toLowerCase();
  if (l === "null" || l === "vide") return `${c} IS NULL`;
  if (l === "!null" || l === "non vide" || l === "not null") return `${c} IS NOT NULL`;
  if (numeric) {
    const m = CMP_RE.exec(e);
    if (m) return `${c} ${m[1] === "!=" ? "<>" : m[1]} ${toNum(m[2])}`;
    const r = RANGE_RE.exec(e);
    if (r) return `${c} BETWEEN ${toNum(r[1])} AND ${toNum(r[2])}`;
  }
  return `CAST(${c} AS VARCHAR) ILIKE ${quoteLiteral(`%${e}%`)}`;
}

export const NUMERIC_TYPES = /^(TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT|FLOAT|REAL|DOUBLE|DECIMAL.*|NUMERIC.*|INT\d*)$/i;
export const isNumericType = (t: string) => NUMERIC_TYPES.test(t.trim());
