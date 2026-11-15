import * as XLSX from "xlsx";
import { logger } from "../utils/logger";

export interface ExtractedRow {
  sheet: string;
  rowNumber: number;
  sku: string | null;
  name: string | null;
  qty: number | null;
  unit: string | null;
  rate: number | null;
  category: string | null;
  raw: Record<string, unknown>;
}

export interface SheetExtractionResult {
  sheetName: string;
  totalRows: number;
  extractedRows: number;
  skippedRows: number;
  headers: string[];
  rows: ExtractedRow[];
}

export interface ExtractionResult {
  fileName: string;
  sheetCount: number;
  sheets: SheetExtractionResult[];
}

const NAME_ALIASES = ["product", "item", "description", "product name", "item name", "product description", "item description", "particulars", "material", "material name"];
const SKU_ALIASES = ["sku", "item code", "product code", "code", "part no", "part number", "item code no", "hsn", "hsn code", "article", "model"];
const QTY_ALIASES = ["qty", "quantity", "nos", "no", "pcs", "pieces", "stock", "stock qty", "available qty", "count", "units"];
const UNIT_ALIASES = ["unit", "uom", "unit of measure", "u/m", "u.m.", "per", "pack unit", "pack"];
const RATE_ALIASES = ["rate", "price", "mrp", "mrp rate", "cost", "unit price", "sale price", "selling price", "amount"];
const CATEGORY_ALIASES = ["category", "type", "group", "分类", "class", "subcategory", "product type"];

function normalizeHeader(raw: string): string {
  return (raw || "").toString().trim().toLowerCase().replace(/[\s_\-./]+/g, " ").replace(/[^a-z0-9 ]/g, "").trim();
}

function fuzzyMatchHeader(normalized: string, aliases: string[]): boolean {
  return aliases.some(alias => {
    const a = normalizeHeader(alias);
    if (normalized === a) return true;
    if (a.includes(" ") && normalized.includes(a)) return true;
    const words = normalized.split(/\s+/);
    if (words.includes(a)) return true;
    return false;
  });
}

function detectHeaderRow(rows: unknown[][]): number {
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const row = rows[i];
    if (!row || row.length < 2) continue;
    const cells = row.map(c => normalizeHeader(String(c ?? "")));
    const nonEmpty = cells.filter(c => c.length > 0);
    if (nonEmpty.length < 2) continue;
    let matchCount = 0;
    for (const cell of nonEmpty) {
      if (fuzzyMatchHeader(cell, NAME_ALIASES) || fuzzyMatchHeader(cell, SKU_ALIASES) ||
          fuzzyMatchHeader(cell, QTY_ALIASES) || fuzzyMatchHeader(cell, UNIT_ALIASES) ||
          fuzzyMatchHeader(cell, RATE_ALIASES) || fuzzyMatchHeader(cell, CATEGORY_ALIASES)) {
        matchCount++;
      }
    }
    if (matchCount >= 1) return i;
  }
  return 0;
}

function mapColumnIndices(headers: string[]): {
  nameIdx: number; skuIdx: number; qtyIdx: number; unitIdx: number; rateIdx: number; categoryIdx: number;
} {
  let nameIdx = -1, skuIdx = -1, qtyIdx = -1, unitIdx = -1, rateIdx = -1, categoryIdx = -1;
  for (let i = 0; i < headers.length; i++) {
    const h = normalizeHeader(headers[i]);
    if (nameIdx < 0 && fuzzyMatchHeader(h, NAME_ALIASES)) nameIdx = i;
    if (skuIdx < 0 && fuzzyMatchHeader(h, SKU_ALIASES)) skuIdx = i;
    if (qtyIdx < 0 && fuzzyMatchHeader(h, QTY_ALIASES)) qtyIdx = i;
    if (unitIdx < 0 && fuzzyMatchHeader(h, UNIT_ALIASES)) unitIdx = i;
    if (rateIdx < 0 && fuzzyMatchHeader(h, RATE_ALIASES)) rateIdx = i;
    if (categoryIdx < 0 && fuzzyMatchHeader(h, CATEGORY_ALIASES)) categoryIdx = i;
  }
  return { nameIdx, skuIdx, qtyIdx, unitIdx, rateIdx, categoryIdx };
}

function buildMergeFillMap(sheet: XLSX.WorkSheet): Map<string, unknown> {
  const map = new Map<string, unknown>();
  const merges = (sheet as Record<string, unknown>)["!merges"] as XLSX.Range[] | undefined;
  if (!merges) return map;
  for (const m of merges) {
    const topLeft = sheet[XLSX.utils.encode_cell(m.s)];
    const val = topLeft ? topLeft.v : null;
    for (let r = m.s.r; r <= m.e.r; r++) {
      for (let c = m.s.c; c <= m.e.c; c++) {
        if (r === m.s.r && c === m.s.c) continue;
        map.set(XLSX.utils.encode_cell({ r, c }), val);
      }
    }
  }
  return map;
}

function forwardFillMerges(sheet: XLSX.WorkSheet, maxRows: number, maxCols: number): unknown[][] {
  const range = XLSX.utils.decode_range(sheet["!ref"] || "A1");
  const mergeFill = buildMergeFillMap(sheet);
  const rows: unknown[][] = [];
  for (let r = range.s.r; r <= Math.min(range.e.r, range.s.r + maxRows); r++) {
    const row: unknown[] = [];
    for (let c = 0; c < maxCols; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = sheet[addr];
      const val = cell ? cell.v : null;
      if (val !== null && val !== undefined && val !== "") {
        row.push(val);
      } else if (mergeFill.has(addr)) {
        row.push(mergeFill.get(addr));
      } else {
        row.push(null);
      }
    }
    rows.push(row);
  }
  return rows;
}

function toNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function toString(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  const s = String(val).trim();
  return s.length > 0 ? s : null;
}

function processSheet(sheetName: string, sheet: XLSX.WorkSheet): SheetExtractionResult {
  const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null, blankrows: false });
  if (rawRows.length === 0) {
    return { sheetName, totalRows: 0, extractedRows: 0, skippedRows: 0, headers: [], rows: [] };
  }
  const maxCols = Math.max(...rawRows.map(r => r.length), 1);
  const filled = forwardFillMerges(sheet, rawRows.length + 5, maxCols);
  const headerIdx = detectHeaderRow(filled);
  const headerRow = filled[headerIdx];
  const headers = (headerRow || []).map(h => String(h ?? ""));
  const colMap = mapColumnIndices(headers);
  const dataRows = filled.slice(headerIdx + 1);
  let extractedRows = 0;
  let skippedRows = 0;
  const rows: ExtractedRow[] = [];
  for (let i = 0; i < dataRows.length; i++) {
    const row = dataRows[i];
    const name = colMap.nameIdx >= 0 ? toString(row[colMap.nameIdx]) : null;
    if (!name) { skippedRows++; continue; }
    const sku = colMap.skuIdx >= 0 ? toString(row[colMap.skuIdx]) : null;
    const qty = colMap.qtyIdx >= 0 ? toNumber(row[colMap.qtyIdx]) : null;
    const unit = colMap.unitIdx >= 0 ? toString(row[colMap.unitIdx]) : null;
    const rate = colMap.rateIdx >= 0 ? toNumber(row[colMap.rateIdx]) : null;
    const category = colMap.categoryIdx >= 0 ? toString(row[colMap.categoryIdx]) : null;
    const raw: Record<string, unknown> = {};
    for (let c = 0; c < headers.length; c++) {
      if (headers[c]) raw[headers[c]] = row[c] ?? null;
    }
    rows.push({
      sheet: sheetName,
      rowNumber: headerIdx + 2 + i,
      sku, name, qty, unit, rate, category, raw,
    });
    extractedRows++;
  }
  return { sheetName, totalRows: dataRows.length, extractedRows, skippedRows, headers, rows };
}

export function extractSpreadsheet(fileName: string, buffer: Buffer): ExtractionResult {
  // CSV buffers are decoded as text so SheetJS parses them as a single sheet.
  const isCsv = /\.csv$/i.test(fileName || "");
  const workbook = isCsv
    ? XLSX.read(buffer.toString("utf8"), { type: "string", cellDates: false })
    : XLSX.read(buffer, { type: "buffer", cellStyles: false, cellDates: false });
  const sheets: SheetExtractionResult[] = [];
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    if (!sheet) continue;
    const result = processSheet(name, sheet);
    sheets.push(result);
  }
  logger.info(`Spreadsheet extracted: ${fileName} -> ${sheets.length} sheet(s), ${sheets.reduce((s, sh) => s + sh.extractedRows, 0)} rows`);
  return { fileName, sheetCount: sheets.length, sheets };
}

export function isExcelExtension(ext: string): boolean {
  return ext === ".xlsx" || ext === ".xls";
}

export function isCsvExtension(ext: string): boolean {
  return ext === ".csv";
}
