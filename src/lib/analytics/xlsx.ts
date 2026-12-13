/**
 * Minimal, dependency-light XLSX reader (Office Open XML spreadsheets) for the
 * Analytics workspace. Runs inside a Web Worker (no DOM APIs: plain string scanning).
 *
 * Supported: shared strings (incl. rich text), inline strings, numbers, booleans,
 * formula cached values, error cells (→ null, counted), date formats (built-in and
 * custom, 1900 & 1904 systems).
 * Not supported: .xls (BIFF), .xlsb, password-protected workbooks, merged-cell fill,
 * formulas are NOT recalculated (the value cached by Excel at save time is used).
 */
import JSZip from "jszip";

export type XCell = string | number | boolean | null;
export type ColType = "DOUBLE" | "BOOLEAN" | "DATE" | "TIMESTAMP" | "VARCHAR";

export type XSheet = {
  name: string;
  header: string[];
  types: ColType[];
  rows: XCell[][];
  /** 1-based source row number in the sheet for each data row */
  rowNumbers: number[];
  /** source row number of the header row (null when the sheet has no text header) */
  headerRow: number | null;
  truncatedRows: number;
  /** error cells (#DIV/0!, #N/A, …) converted to null */
  errors: number;
  /** cells holding a formula (cached value used) */
  formulas: number;
  /** columns holding both numbers and text (stored as text) */
  mixedColumns: string[];
};

export type XWorkbook = { sheets: XSheet[]; date1904: boolean };

const BUILTIN_DATE_FMTS = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 34, 35, 36, 50, 51, 52, 53, 54, 57, 58]);
const BUILTIN_DATETIME_FMTS = new Set([22]);
const BUILTIN_TIME_FMTS = new Set([18, 19, 20, 21, 32, 33, 45, 46, 47, 55, 56]);

export function decodeXml(s: string): string {
  if (s.indexOf("&") === -1 && s.indexOf("_x") === -1) return s;
  return s
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
      const l = e.toLowerCase();
      if (l === "amp") return "&";
      if (l === "lt") return "<";
      if (l === "gt") return ">";
      if (l === "quot") return '"';
      if (l === "apos") return "'";
      const code = l.startsWith("#x") ? parseInt(l.slice(2), 16) : parseInt(l.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}

function attr(attrs: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs);
  return m ? decodeXml(m[1]) : null;
}

/** Concatenate every <t> run (rich text), ignoring phonetic runs. */
function textRuns(xml: string): string {
  const clean = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
  let out = "";
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(clean))) out += m[1] ? decodeXml(m[1]) : "";
  return out;
}

export function colLetterToIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function indexToColLetter(i: number): string {
  let s = "";
  let n = i + 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** Excel serial → ISO date (UTC, no timezone shift). Handles the fictitious 1900-02-29. */
export function excelSerialToISO(serial: number, withTime: boolean, date1904 = false): string {
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const ms = Math.round(serial * 86400000);
  const d = new Date(epoch + ms);
  const iso = d.toISOString();
  return withTime ? `${iso.slice(0, 10)} ${iso.slice(11, 19)}` : iso.slice(0, 10);
}

function fmtKind(code: string): "date" | "datetime" | "time" | null {
  // strip quoted literals, escaped chars, colors/conditions in brackets (but keep [h] elapsed time)
  const c = code.replace(/"[^"]*"/g, "").replace(/\\./g, "").replace(/\[(?!h\]|m\]|s\])[^\]]*\]/gi, "").toLowerCase();
  const hasDate = /[dy]/.test(c) || /(^|[^h:])m{3,}/.test(c);
  const hasTime = /[hs]/.test(c);
  if (hasDate && hasTime) return "datetime";
  if (hasDate) return "date";
  if (hasTime) return "time";
  return null;
}

function parseStyles(xml: string | null): ("date" | "datetime" | "time" | null)[] {
  if (!xml) return [];
  const custom = new Map<number, string>();
  for (const m of xml.matchAll(/<numFmt\b([^>]*)\/?>/g)) {
    const id = Number(attr(m[1], "numFmtId"));
    const code = attr(m[1], "formatCode");
    if (Number.isFinite(id) && code != null) custom.set(id, code);
  }
  const cellXfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml);
  if (!cellXfs) return [];
  const kinds: ("date" | "datetime" | "time" | null)[] = [];
  for (const m of cellXfs[1].matchAll(/<xf\b([^>]*?)(?:\/>|>)/g)) {
    const id = Number(attr(m[1], "numFmtId") ?? 0);
    if (custom.has(id)) kinds.push(fmtKind(custom.get(id)!));
    else if (BUILTIN_DATETIME_FMTS.has(id)) kinds.push("datetime");
    else if (BUILTIN_DATE_FMTS.has(id)) kinds.push("date");
    else if (BUILTIN_TIME_FMTS.has(id)) kinds.push("time");
    else kinds.push(null);
  }
  return kinds;
}

function resolveTarget(target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = ("xl/" + target).split("/");
  const out: string[] = [];
  for (const p of parts) {
    if (p === "..") out.pop();
    else if (p !== ".") out.push(p);
  }
  return out.join("/");
}

export type ParseOptions = {
  /** maximum data rows kept per sheet (the rest is counted in truncatedRows) */
  maxRowsPerSheet?: number;
  onProgress?: (msg: string) => void;
};

export async function parseXlsx(data: Uint8Array | ArrayBuffer, opts: ParseOptions = {}): Promise<XWorkbook> {
  const maxRows = opts.maxRowsPerSheet ?? 1_048_576;
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    throw new Error("Fichier illisible : ce n'est pas un classeur .xlsx valide (les anciens .xls et les classeurs protégés par mot de passe ne sont pas pris en charge).");
  }
  const read = async (p: string) => {
    const f = zip.file(p);
    return f ? f.async("string") : null;
  };
  const wb = await read("xl/workbook.xml");
  if (!wb) throw new Error("Classeur invalide : xl/workbook.xml introuvable (format .xlsx attendu).");
  const date1904 = /<workbookPr\b[^>]*date1904="(1|true)"/.test(wb);
  const rels = (await read("xl/_rels/workbook.xml.rels")) ?? "";
  const relMap = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const id = attr(m[1], "Id"), target = attr(m[1], "Target");
    if (id && target) relMap.set(id, resolveTarget(target));
  }
  const sstXml = await read("xl/sharedStrings.xml");
  const shared: string[] = [];
  if (sstXml) for (const m of sstXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\s*\/>/g)) shared.push(m[1] ? textRuns(m[1]) : "");
  const styleKinds = parseStyles(await read("xl/styles.xml"));

  const sheets: XSheet[] = [];
  const sheetEls = [...wb.matchAll(/<sheet\b([^>]*)\/?>/g)];
  for (let si = 0; si < sheetEls.length; si++) {
    const a = sheetEls[si][1];
    const name = attr(a, "name") ?? `Feuille${si + 1}`;
    const rid = attr(a, "r:id") ?? attr(a, "id");
    const path = (rid && relMap.get(rid)) ?? `xl/worksheets/sheet${si + 1}.xml`;
    opts.onProgress?.(`Lecture de la feuille « ${name} »…`);
    const xml = await read(path);
    if (xml == null) continue; // chartsheet or missing part
    sheets.push(parseSheet(name, xml, shared, styleKinds, date1904, maxRows));
  }
  return { sheets, date1904 };
}

function parseSheet(name: string, xml: string, shared: string[], styleKinds: ("date" | "datetime" | "time" | null)[], date1904: boolean, maxRows: number): XSheet {
  const raw: { r: number; cells: XCell[] }[] = [];
  let errors = 0, formulas = 0, maxCol = 0, truncated = 0, nextRow = 1;
  const sd = /<sheetData\b[^>]*>([\s\S]*)<\/sheetData>/.exec(xml);
  const body = sd ? sd[1] : "";
  const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
  const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let rm: RegExpExecArray | null;
  // +1: the first non-empty row may be a header
  const keep = maxRows + 1;
  while ((rm = rowRe.exec(body))) {
    const rAttr = attr(rm[1], "r");
    const r = rAttr ? Number(rAttr) : nextRow;
    nextRow = r + 1;
    if (!rm[2]) continue;
    const cells: XCell[] = [];
    let nextCol = 0, any = false;
    cellRe.lastIndex = 0;
    let cm: RegExpExecArray | null;
    while ((cm = cellRe.exec(rm[2]))) {
      const ca = cm[1], inner = cm[2] ?? "";
      const ref = attr(ca, "r");
      const col = ref ? colLetterToIndex(ref.replace(/\d+/g, "")) : nextCol;
      nextCol = col + 1;
      const t = attr(ca, "t") ?? "n";
      const s = Number(attr(ca, "s") ?? 0);
      if (inner.includes("<f")) formulas++;
      const vm = /<v>([\s\S]*?)<\/v>/.exec(inner);
      const v = vm ? decodeXml(vm[1]) : null;
      let val: XCell = null;
      if (t === "s") val = v != null ? shared[Number(v)] ?? null : null;
      else if (t === "inlineStr") val = textRuns(inner);
      else if (t === "str") val = v;
      else if (t === "b") val = v == null ? null : v === "1" || v === "true";
      else if (t === "e") { val = null; errors++; }
      else if (t === "d") val = v; // ISO 8601 date cell (rare)
      else if (v != null && v !== "") {
        const num = Number(v);
        if (!Number.isFinite(num)) val = v;
        else {
          const k = styleKinds[s] ?? null;
          if (k === "date") val = excelSerialToISO(num, false, date1904);
          else if (k === "datetime") val = excelSerialToISO(num, true, date1904);
          else val = num; // time-only formats stay as a day fraction (number)
        }
      }
      if (val === "") val = null;
      if (val != null) {
        any = true;
        while (cells.length < col) cells.push(null);
        cells[col] = val;
      }
    }
    if (!any) continue;
    if (raw.length >= keep) { truncated++; continue; }
    maxCol = Math.max(maxCol, cells.length);
    raw.push({ r, cells });
  }

  // header detection: first non-empty row made only of text
  let header: string[];
  let headerRow: number | null = null;
  let dataStart = 0;
  const first = raw[0];
  if (first && first.cells.every((c) => c == null || typeof c === "string") && first.cells.some((c) => typeof c === "string")) {
    headerRow = first.r;
    dataStart = 1;
    header = Array.from({ length: maxCol }, (_, i) => String(first.cells[i] ?? "").trim());
  } else {
    header = Array.from({ length: maxCol }, () => "");
    if (raw.length > maxRows) { truncated += raw.length - maxRows; raw.length = maxRows; }
  }
  // fill blanks / dedupe
  const seen = new Map<string, number>();
  header = header.map((h, i) => {
    let base = h || indexToColLetter(i);
    if (base.length > 120) base = base.slice(0, 120);
    const c = seen.get(base.toLowerCase()) ?? 0;
    seen.set(base.toLowerCase(), c + 1);
    return c ? `${base}_${c + 1}` : base;
  });

  const rows: XCell[][] = [];
  const rowNumbers: number[] = [];
  for (let i = dataStart; i < raw.length; i++) {
    const c = raw[i].cells;
    const row = new Array<XCell>(maxCol);
    for (let j = 0; j < maxCol; j++) row[j] = c[j] ?? null;
    rows.push(row);
    rowNumbers.push(raw[i].r);
  }

  // column type inference (no coercion: mixed → VARCHAR)
  const types: ColType[] = [];
  const mixedColumns: string[] = [];
  for (let j = 0; j < maxCol; j++) {
    let num = 0, bool = 0, str = 0, date = 0, dt = 0;
    for (const row of rows) {
      const v = row[j];
      if (v == null) continue;
      if (typeof v === "number") num++;
      else if (typeof v === "boolean") bool++;
      else if (/^\d{4}-\d{2}-\d{2}$/.test(v)) date++;
      else if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v)) dt++;
      else str++;
    }
    const kinds = [num, bool, str, date + dt].filter((x) => x > 0).length;
    let t: ColType = "VARCHAR";
    if (kinds === 1) t = num ? "DOUBLE" : bool ? "BOOLEAN" : dt ? "TIMESTAMP" : date ? "DATE" : "VARCHAR";
    if (kinds > 1) mixedColumns.push(header[j]);
    types.push(kinds === 0 ? "VARCHAR" : t);
  }
  return { name, header, types, rows, rowNumbers, headerRow, truncatedRows: truncated, errors, formulas, mixedColumns };
}

/** RFC 4180 CSV (comma, CRLF-free, quotes doubled). null → empty field. */
export function toCsv(rows: readonly (readonly XCell[])[]): string {
  const esc = (v: XCell) => {
    if (v == null) return "";
    const s = typeof v === "string" ? v : String(v);
    return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  let out = "";
  for (const r of rows) out += r.map(esc).join(",") + "\n";
  return out;
}
