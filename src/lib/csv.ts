import Papa from "papaparse";

/**
 * CSV bulk import parsing + validation (pure functions, unit-testable).
 *
 * Format: one row per item, header row required, column order free,
 * header names case-insensitive with aliases:
 *   name               (item_name, item)            required, <= 120 chars
 *   category           (cat)                        auto-created if new
 *   unit                                            default "Piece"
 *   opening_stock      (quantity, qty, stock)       default 0, >= 0, <= 2 decimals
 *   barcode            (sku, code)                  default ""
 *   low_stock_threshold (threshold, reorder_level)  default null (no alert)
 *
 * StockTrack is pure inventory: there are no price columns. Unknown
 * columns (including any price columns from an old sheet) are ignored
 * silently. UTF-8 with optional BOM; comma or Excel semicolon delimiter
 * (sniffed from the header line); numbers may use quoted thousand
 * separators ("1,250"). Caps: 2,000 rows / 2 MB per file.
 */

export const MAX_IMPORT_ROWS = 2000;
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

export interface ImportRow {
  /** 1-based row number in the file (header is row 1). */
  rowNumber: number;
  name: string;
  category: string;
  unit: string;
  openingStock: number;
  barcode: string;
  lowStockThreshold: number | null;
}

export interface CsvIssue {
  rowNumber: number;
  reason: string;
}

export interface ParsedCsv {
  rows: ImportRow[];
  issues: CsvIssue[];
  /** Set when the file cannot be imported at all (no preview shown). */
  fatalError: string | null;
}

export interface ImportSummary {
  created: number;
  updated: number;
  /** Invalid rows + in-file duplicates + skip-mode/conflict rows. */
  skipped: number;
  /** Updated rows whose opening stock was kept (item already has entries). */
  stockKept: number;
  categoriesCreated: number;
  categoryNames: string[];
  issues: CsvIssue[];
}

const HEADER_ALIASES: Record<string, keyof Omit<ImportRow, "rowNumber">> = {
  name: "name",
  item_name: "name",
  item: "name",
  category: "category",
  cat: "category",
  unit: "unit",
  opening_stock: "openingStock",
  quantity: "openingStock",
  qty: "openingStock",
  stock: "openingStock",
  barcode: "barcode",
  sku: "barcode",
  code: "barcode",
  low_stock_threshold: "lowStockThreshold",
  threshold: "lowStockThreshold",
  reorder_level: "lowStockThreshold",
};

function normalizeHeader(header: string): string {
  return header
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

/** Sniff comma vs semicolon from the header line (Excel variant). */
function sniffDelimiter(text: string): string {
  const firstLine =
    text.replace(/^\uFEFF/, "").split(/\r?\n/).find((l) => l.trim()) ?? "";
  const semis = (firstLine.match(/;/g) ?? []).length;
  const commas = (firstLine.match(/,/g) ?? []).length;
  return semis > commas ? ";" : ",";
}

interface RawRow {
  rowNumber: number;
  name: string;
  category: string;
  unit: string;
  openingStock: string;
  barcode: string;
  lowStockThreshold: string;
}

/**
 * Parse a numeric cell. Empty -> fallback. Thousand separators stripped.
 * Returns null (and pushes an issue) for non-numbers, negatives, or
 * more than 2 decimal places — never silently rounds.
 */
function parseNumberCell(
  raw: string,
  label: string,
  rowNumber: number,
  issues: CsvIssue[]
): number | null {
  const cleaned = raw.trim().replace(/,/g, "").replace(/\s+/g, "");
  if (cleaned === "") return null;
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) {
    issues.push({ rowNumber, reason: `${label} is not a number` });
    return null;
  }
  const n = Number(cleaned);
  if (n < 0) {
    issues.push({ rowNumber, reason: `${label} cannot be negative` });
    return null;
  }
  if (Math.round(n * 100) !== n * 100 && !/^-?\d+\.\d{1,2}$/.test(cleaned)) {
    issues.push({
      rowNumber,
      reason: `${label} has more than 2 decimal places`,
    });
    return null;
  }
  return Math.round(n * 100) / 100;
}

/** Validate one raw row; returns the row, or null with issues appended. */
function validateRawRow(raw: RawRow, issues: CsvIssue[]): ImportRow | null {
  const before = issues.length;
  const name = raw.name.trim();
  if (!name) {
    issues.push({ rowNumber: raw.rowNumber, reason: "name is missing" });
  } else if (name.length > 120) {
    issues.push({
      rowNumber: raw.rowNumber,
      reason: "name is too long (max 120 characters)",
    });
  }
  const category = raw.category.trim();
  if (category.length > 80) {
    issues.push({
      rowNumber: raw.rowNumber,
      reason: "category is too long (max 80 characters)",
    });
  }
  const unit = raw.unit.trim() || "Piece";
  if (unit.length > 30) {
    issues.push({
      rowNumber: raw.rowNumber,
      reason: "unit is too long (max 30 characters)",
    });
  }
  const barcode = raw.barcode.trim();
  if (barcode.length > 64) {
    issues.push({
      rowNumber: raw.rowNumber,
      reason: "barcode is too long (max 64 characters)",
    });
  }
  const openingStock =
    parseNumberCell(raw.openingStock, "quantity", raw.rowNumber, issues) ?? 0;
  const lowStockThreshold = parseNumberCell(
    raw.lowStockThreshold,
    "low stock threshold",
    raw.rowNumber,
    issues
  );
  if (issues.length > before) return null;
  return {
    rowNumber: raw.rowNumber,
    name,
    category,
    unit,
    openingStock,
    barcode,
    lowStockThreshold,
  };
}

/**
 * In-file duplicates: same barcode (when present) or same
 * case-insensitive name. Last row wins; earlier rows are reported.
 */
function dedupeRows(rows: ImportRow[], issues: CsvIssue[]): ImportRow[] {
  const lastIndexByKey = new Map<string, number>();
  rows.forEach((row, i) => {
    lastIndexByKey.set(`name:${row.name.toLowerCase()}`, i);
    if (row.barcode) lastIndexByKey.set(`barcode:${row.barcode}`, i);
  });
  const kept: ImportRow[] = [];
  rows.forEach((row, i) => {
    const nameWinner = lastIndexByKey.get(`name:${row.name.toLowerCase()}`)!;
    const barcodeWinner = row.barcode
      ? lastIndexByKey.get(`barcode:${row.barcode}`)!
      : i;
    const winner = Math.max(nameWinner, barcodeWinner);
    if (winner !== i) {
      issues.push({
        rowNumber: row.rowNumber,
        reason: `duplicates Row ${rows[winner].rowNumber}`,
      });
    } else {
      kept.push(row);
    }
  });
  return kept;
}

/** Parse + validate CSV file text for the import preview. */
export function parseItemsCsv(text: string): ParsedCsv {
  const clean = text.replace(/^\uFEFF/, "");
  if (!clean.trim()) {
    return { rows: [], issues: [], fatalError: "This file is empty." };
  }
  const parsed = Papa.parse<string[]>(clean, {
    delimiter: sniffDelimiter(clean),
    skipEmptyLines: false,
  });
  const records = parsed.data;
  const headerIndex = records.findIndex((r) =>
    r.some((c) => String(c ?? "").trim() !== "")
  );
  if (headerIndex === -1) {
    return { rows: [], issues: [], fatalError: "This file is empty." };
  }
  const headers = records[headerIndex].map((h) =>
    normalizeHeader(String(h ?? ""))
  );
  const columnFor = new Map<number, keyof Omit<ImportRow, "rowNumber">>();
  headers.forEach((h, i) => {
    const field = HEADER_ALIASES[h];
    // First occurrence of a field wins; unknown/price columns ignored.
    if (field && ![...columnFor.values()].includes(field)) {
      columnFor.set(i, field);
    }
  });
  if (![...columnFor.values()].includes("name")) {
    return {
      rows: [],
      issues: [],
      fatalError:
        "This file has no name column. Download the sample CSV to see the format.",
    };
  }

  const issues: CsvIssue[] = [];
  const valid: ImportRow[] = [];
  let dataRows = 0;
  for (let i = headerIndex + 1; i < records.length; i++) {
    const record = records[i];
    if (!record || record.every((c) => String(c ?? "").trim() === "")) {
      continue; // skip fully empty rows, keep row numbers honest
    }
    dataRows += 1;
    if (dataRows > MAX_IMPORT_ROWS) {
      return {
        rows: [],
        issues: [],
        fatalError: `This file has more than ${MAX_IMPORT_ROWS.toLocaleString("en-IN")} rows. Split it into smaller files and import them one by one.`,
      };
    }
    const raw: RawRow = {
      rowNumber: i + 1,
      name: "",
      category: "",
      unit: "",
      openingStock: "",
      barcode: "",
      lowStockThreshold: "",
    };
    columnFor.forEach((field, col) => {
      raw[field] = String(record[col] ?? "");
    });
    const row = validateRawRow(raw, issues);
    if (row) valid.push(row);
  }
  if (dataRows === 0) {
    return {
      rows: [],
      issues: [],
      fatalError: "No items found in this file. Add one row per item below the header.",
    };
  }
  const rows = dedupeRows(valid, issues);
  issues.sort((a, b) => a.rowNumber - b.rowNumber);
  return { rows, issues, fatalError: null };
}

/**
 * Server-side re-validation of rows sent by the client (never trust the
 * client): same rules and caps as the preview parser. Input rows are the
 * already-parsed shape; anything malformed becomes a row issue.
 */
export function validateImportRows(input: unknown): {
  rows: ImportRow[];
  issues: CsvIssue[];
} {
  const issues: CsvIssue[] = [];
  if (!Array.isArray(input)) return { rows: [], issues };
  const valid: ImportRow[] = [];
  input.forEach((entry, idx) => {
    const e = (entry ?? {}) as Record<string, unknown>;
    const rowNumber =
      typeof e.rowNumber === "number" && Number.isInteger(e.rowNumber)
        ? e.rowNumber
        : idx + 2;
    const asCell = (v: unknown): string =>
      v === null || v === undefined ? "" : String(v);
    const row = validateRawRow(
      {
        rowNumber,
        name: asCell(e.name),
        category: asCell(e.category),
        unit: asCell(e.unit),
        openingStock: asCell(e.openingStock),
        barcode: asCell(e.barcode),
        lowStockThreshold: asCell(e.lowStockThreshold),
      },
      issues
    );
    if (row) valid.push(row);
  });
  const rows = dedupeRows(valid, issues);
  issues.sort((a, b) => a.rowNumber - b.rowNumber);
  return { rows, issues };
}
