export type SourceFormat = "csv" | "tsv" | "parquet" | "json" | "xlsx";

export type ColumnInfo = { name: string; type: string; numeric: boolean; nulls: number };

export type RejectedLine = { line: number | null; column: string | null; message: string };

export type Dataset = {
  id: string;
  /** id of the source file (several datasets share it for a multi-sheet workbook) */
  fileId: string;
  table: string;
  fileName: string;
  sheet: string | null;
  format: SourceFormat;
  sizeBytes: number;
  rowCount: number;
  columns: ColumnInfo[];
  /** what the __row column means for this source */
  rowLabel: string;
  /** offset to convert __row to a line in the source (null when it cannot be exact) */
  rowToSourceLine: number | null;
  warnings: string[];
  rejected: RejectedLine[];
  rejectedCount: number;
  truncatedRows: number;
  loadMs: number;
  persisted: boolean;
};

export type RowRef = { datasetId: string; row: number; column?: string };
