import { extractPdf, type PdfPageResult, type PdfExtractionResult } from "./pdf-extract.service";
import { getStructuredData } from "../lib/claude";
import { logger } from "../utils/logger";

// ─── Types ───────────────────────────────────────────────────────────────────

// A single structured inventory review row produced by the LLM parse of a page's
// recovered content. NOTE: recovery (native text / OCR) only recovers the raw
// content; the actual semantic interpretation into these fields is done by the
// LLM layer (with a deterministic safety-net fallback if the LLM is unavailable).
export interface PdfInventoryItem {
  itemCode: string | null;
  description: string;
  quantity: number | null;
  unit: string | null;
  rate: number | null;
  total: number | null;
  pageNumber: number;
  rowInPage: number;
  text: string;
  source: "native" | "ocr";
}

// Per-page debug visibility for the review/upload flow: which recovery strategy
// was used and what text was actually recovered (native vs OCR).
export interface PdfPageDebug {
  pageNumber: number;
  contentType: PdfPageResult["contentType"];
  routedTo: "native" | "ocr" | "none";
  nativeText: string | null;
  ocrText: string | null;
  charCount: number;
}

export interface PdfInventoryDebug {
  fileName: string;
  pageCount: number;
  pages: PdfPageDebug[];
  normalizedInput: string;
  llmRaw: string | null;
  status: "success" | "partial" | "failed" | "empty";
  quotaExhausted: boolean;
}

export interface PdfInventoryResult {
  items: PdfInventoryItem[];
  debug: PdfInventoryDebug;
}

// ─── Content recovery (pure) ─────────────────────────────────────────────────

const NATIVE_WEAK_THRESHOLD = 40;

function concatImageOcr(page: PdfPageResult): string | null {
  if (!page.images || page.images.length === 0) return null;
  const parts = page.images
    .map((img) => img.ocrText)
    .filter((t): t is string => !!t && t.trim().length > 0);
  if (parts.length === 0) return null;
  return parts.join("\n");
}

/**
 * Recover the best extractable text for a page.
 *
 * Order of preference (native text first, OCR as fallback):
 *  - If the page has native text it is used, EXCEPT when the page is image-heavy
 *    (has OCR images) and the native text is weak/short — in that case OCR wins.
 *  - If there is no native text, OCR (embedded or rendered-page) is used.
 *  - Returns null when nothing was recovered (blank page).
 */
export function selectPageContent(page: PdfPageResult): {
  text: string;
  source: "native" | "ocr";
} | null {
  const native = page.nativeText && page.nativeText.trim() ? page.nativeText.trim() : null;
  const ocr = concatImageOcr(page);

  if (native) {
    const nativeWeak = native.length < NATIVE_WEAK_THRESHOLD;
    const imageHeavy = !!ocr && page.contentType === "mixed";
    if (imageHeavy && nativeWeak) {
      return { text: ocr!, source: "ocr" };
    }
    return { text: native, source: "native" };
  }

  if (ocr) {
    return { text: ocr, source: "ocr" };
  }

  return null;
}

// ─── Normalization (pure) ────────────────────────────────────────────────────

/**
 * Build an LLM-ready representation of all recovered pages. Each page is emitted
 * as a labelled block with:
 *  - the page number,
 *  - its content type (text/image/mixed),
 *  - the recovery strategy used (native vs OCR),
 *  - and the recovered text, lines as "LINE <n>: <text>" so the model can keep
 *    row/line context and attribute each product row to a page/line.
 */
export function normalizePdfForLlm(contents: Array<{ page: PdfPageResult; content: { text: string; source: "native" | "ocr" } }>): string {
  const blocks: string[] = [];

  for (const entry of contents) {
    const lines = entry.content.text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    const numbered = lines.map((l, idx) => `  LINE ${idx + 1}: ${l}`).join("\n");
    blocks.push(
      [
        `=== PAGE ${entry.page.pageNumber} (type: ${entry.page.contentType}, recovered via: ${entry.content.source}) ===`,
        numbered,
      ].join("\n")
    );
  }

  return blocks.join("\n\n");
}

// ─── LLM parse ───────────────────────────────────────────────────────────────

type LlmCall = (
  systemPrompt: string,
  userPrompt: string,
  options?: { maxTokens?: number }
) => Promise<string>;

function cleanLlmJson(raw: string): string {
  let cleaned = String(raw ?? "").trim();
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```(json)?\n?/i, "").replace(/\n?```$/, "").trim();
  }
  // Extract the first JSON array block if there is surrounding prose.
  const arrayBlock = cleaned.match(/\[[\s\S]*\]/);
  if (arrayBlock) return arrayBlock[0];
  return cleaned;
}

function toNumber(v: unknown): number | null {
  if (v == null || v === "") return null;
  const s = String(v).replace(/,/g, "").trim();
  if (!s) return null;
  if (/^[₹$]/.test(s)) return null; // currency-only strings are unreliable
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function coerceItem(item: Record<string, unknown>, pageNumber: number, rowInPage: number, text: string, source: "native" | "ocr"): PdfInventoryItem {
  const description = String(item.description ?? item.productName ?? item.name ?? "").trim();
  return {
    itemCode: item.itemCode != null ? String(item.itemCode).trim() || null : null,
    description: description || text,
    quantity: toNumber(item.quantity),
    unit: item.unit ? String(item.unit).trim() : null,
    rate: toNumber(item.rate),
    total: toNumber(item.total ?? item.totalAmount),
    pageNumber,
    rowInPage,
    text,
    source,
  };
}

const PDF_PARSE_PROMPT = `You are an inventory line-item parser for Retail OS, a wholesale and retail business.

You will be given the recovered content of a product inventory document (an invoice / manifest / price list). The content may come from:
- NATIVE TEXT: selectable text embedded in the PDF, or
- OCR: text recognised from a scanned / image-based page.

Your job is to extract each individual PRODUCT LINE ITEM (a table row listing one product) into a structured object.

FIELD SEMANTICS:
- itemCode: the product code / SKU / item number at the start of a row (e.g. "ELEC-101"). null if absent.
- description: the product name / description (e.g. "2.5 sq mm Copper Wire Coil (90m)").
- quantity: the numeric count / qty column (e.g. 15). null if absent.
- unit: the unit of measure (e.g. "Coil", "Pcs", "No", "Box"). null if absent.
- rate: the per-unit price (e.g. 2450). Prefer per-unit price, NOT the total.
- total: the row total amount if present (e.g. 36750). null if absent.
- pageNumber: the page number of the block that contained this row (from the "=== PAGE <n>" headings). Required on every row.

IMPORTANT:
1. Output ONE object per product row, in document order. A single page can contain many rows.
2. IGNORE: titles, document metadata (e.g. "Document Ref", "Supplier", dates), descriptive paragraphs, column headers (e.g. "Item Code Description Qty..."), and footer notes.
3. Use the "LINE <n>:" annotations and page blocks as context to keep rows aligned; still output one flat JSON array across all pages.
4. Do NOT invent products that are not present.
5. Numeric fields must be numbers (or null), never strings. Strip grouping commas and currency symbols.
6. If a page has no product rows, emit nothing for that page.
7. Always include the correct pageNumber (from the page block heading) for each row.
8. Return ONLY valid JSON: a single array of objects. No markdown, no code fences, no explanation.

Output format:
[{"pageNumber":1,"itemCode":"ELEC-101","description":"2.5 sq mm Copper Wire Coil (90m)","quantity":15,"unit":"Coil","rate":2450,"total":36750}]`;

const IMAGE_PARSE_PROMPT = `You are an inventory line-item parser for Retail OS, a wholesale and retail business.

You will be given the literal transcription of a photographed/handwritten product list, order slip, or price list (one image). Transcribed sections may be labelled ITEMS / UNIT / QTY, or products may simply be listed line by line with quantities and units nearby.

Your job is to extract each individual PRODUCT (one object per product) into a structured object.

FIELD SEMANTICS:
- description: the product name / description (e.g. "Ghee 1kg (Gits)", "Kikoman Soya Sauce 1ltr").
- quantity: the numeric count for that product (e.g. 3). null if absent.
- unit: the unit of measure (e.g. "JAR", "Pcs", "KG", "PKT", "Bottle", "Ltr"). null if absent.
- rate: the per-unit price if present. null if absent (order slips usually have no prices).
- itemCode: a product code if one is printed next to the product. null if absent.

IMPORTANT:
1. Output ONE object per product, in transcription order. A single image can contain many products.
2. Pair each quantity/unit with the correct product using proximity and the UNIT QTY sections: quantities listed under UNIT QTY belong to the ITEMS above in order.
3. IGNORE: serial numbers, section headers (e.g. "ITEMS", "UNIT QTY", "SL NO"), shop names, addresses, dates, and footer notes. Do NOT emit them as products.
4. Do NOT invent products that are not present.
5. Numeric fields must be numbers (or null), never strings.
6. If the transcription contains no products, return an empty array: [].
7. Return ONLY valid JSON: a single array of objects. No markdown, no code fences, no explanation.

Output format:
[{"description":"Ghee 1kg (Gits)","quantity":3,"unit":"JAR","rate":null,"itemCode":null}]`;

// ─── Tolerant JSON-array parsing ─────────────────────────────────────────────

const PARSE_MAX_TOKENS = 8192;

/**
 * Parse an LLM-returned JSON array, tolerating truncation: if the full array
 * does not parse (cut off mid-stream), salvage every complete top-level
 * object via bracket-depth scanning. Partial products beat zero products —
 * a truncated tail must never void the rows that arrived intact.
 */
function parseJsonArrayTolerant(cleaned: string): unknown[] | null {
  try {
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) return parsed;
    return null;
  } catch {
    // fall through to salvage mode
  }
  const out: unknown[] = [];
  let depth = 0;
  let inStr = false;
  let esc = false;
  let start = -1;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inStr) {
      if (esc) {
        esc = false;
      } else if (ch === "\\") {
        esc = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
    } else if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0 && start >= 0) {
        try {
          out.push(JSON.parse(cleaned.slice(start, i + 1)));
        } catch {
          // skip malformed object, keep scanning
        }
        start = -1;
      }
      if (depth < 0) depth = 0;
    }
  }
  return out;
}

/**
 * Split a single image transcription into per-product review rows.
 * Mirrors parsePdfItemsFromContent but for one OCR text blob (page 1).
 * Returns zero items (never throws) when the text is empty or the LLM call
 * fails — callers keep the single whole-text item as a fallback so nothing
 * the user uploaded is ever silently dropped.
 */
export async function parseImageItemsFromText(
  fullText: string,
  llmCall: LlmCall = getStructuredData
): Promise<{ items: PdfInventoryItem[]; llmRaw: string | null }> {
  const text = (fullText || "").trim();
  if (!text) return { items: [], llmRaw: null };

  try {
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    const numbered = lines.map((l, idx) => `  LINE ${idx + 1}: ${l}`).join("\n");
    const userPrompt =
      `Transcribed image content:\n\n${numbered}\n\n` +
      `Return the JSON array of products only.`;

    const rawResult = await llmCall(IMAGE_PARSE_PROMPT, userPrompt, { maxTokens: PARSE_MAX_TOKENS });
    const cleaned = cleanLlmJson(rawResult);
    const parsed = parseJsonArrayTolerant(cleaned);

    if (!Array.isArray(parsed)) {
      logger.warn("Image LLM parse did not return an array, keeping whole-text item");
      return { items: [], llmRaw: rawResult };
    }

    const items: PdfInventoryItem[] = [];
    for (const raw of parsed) {
      if (raw == null || typeof raw !== "object") continue;
      const obj = raw as Record<string, unknown>;
      const desc = String(obj.description ?? obj.productName ?? obj.name ?? "").trim();
      if (!desc && obj.itemCode == null) continue; // skip empty/noise rows
      items.push(coerceItem(obj, 1, items.length + 1, desc, "ocr"));
    }

    if (items.length === 0) {
      logger.warn("Image LLM parse returned zero rows, keeping whole-text item");
      return { items: [], llmRaw: rawResult };
    }

    return { items, llmRaw: rawResult };
  } catch (error) {
    logger.warn(`Image LLM parse failed, keeping whole-text item: ${error}`);
    return { items: [], llmRaw: null };
  }
}

export async function parsePdfItemsFromContent(  contents: Array<{ page: PdfPageResult; content: { text: string; source: "native" | "ocr" } }>,
  llmCall: LlmCall = getStructuredData
): Promise<{ items: PdfInventoryItem[]; llmRaw: string | null }> {
  if (contents.length === 0) return { items: [], llmRaw: null };

  const normalized = normalizePdfForLlm(contents);
  const userPrompt = `Recovered document content:\n\n${normalized}\n\nReturn the JSON array of product line items only.`;

  try {
    const rawResult = await llmCall(PDF_PARSE_PROMPT, userPrompt, { maxTokens: PARSE_MAX_TOKENS });
    const cleaned = cleanLlmJson(rawResult);
    const parsed = parseJsonArrayTolerant(cleaned);

    if (!Array.isArray(parsed)) {
      logger.warn("PDF LLM parse did not return an array, using fallback");
      return { items: fallbackParsePages(contents), llmRaw: rawResult };
    }

    const items: PdfInventoryItem[] = [];
    // Source is a property of the RECOVERY strategy used for a page, not something
    // the LLM should guess. Map pageNumber -> recovery source so rows are tagged
    // by the page they came from (native vs OCR).
    const pageSource = new Map<number, "native" | "ocr">();
    for (const entry of contents) {
      pageSource.set(entry.page.pageNumber, entry.content.source);
    }

    for (const raw of parsed) {
      if (raw == null || typeof raw !== "object") continue;
      const obj = raw as Record<string, unknown>;
      const desc = String(obj.description ?? obj.productName ?? obj.name ?? "").trim();
      if (!desc && obj.itemCode == null) continue; // skip empty/noise rows
      const rowInPage = items.length + 1;
      const pageNumber = obj.pageNumber != null ? Number(obj.pageNumber) || 1 : 1;
      const source: "native" | "ocr" =
        pageSource.get(pageNumber) ??
        (obj.source === "ocr" || obj.source === "native" ? obj.source : "native");
      items.push(coerceItem(obj, pageNumber, rowInPage, String(obj.text ?? ""), source));
    }

    if (items.length === 0) {
      logger.warn("PDF LLM parse returned zero rows, using fallback");
      return { items: fallbackParsePages(contents), llmRaw: rawResult };
    }

    return { items, llmRaw: rawResult };
  } catch (error) {
    logger.warn(`PDF LLM parse failed, using fallback: ${error}`);
    return { items: fallbackParsePages(contents), llmRaw: null };
  }
}

// ─── Deterministic fallback (safety net only; never primary) ────────────────

const CODE_RE = /^[A-Za-z]{2,}[-]?\d{1,}$/;
const NUMERIC_RE = /^[+-]?[\d,]+(\.\d+)?$/;
const HEADER_WORDS = new Set([
  "item", "items", "sku", "code", "product", "products", "description",
  "qty", "quantity", "rate", "price", "unit", "total", "amount", "no",
  "sr", "sl", "serial", "particulars", "name", "cost", "mrp", "particular",
]);

function fallbackParseLine(line: string, source: "native" | "ocr"): Omit<PdfInventoryItem, "pageNumber" | "rowInPage"> | null {
  const tokens = line.split(/\s+/).filter(Boolean);
  if (tokens.length < 3) return null;

  const first = tokens[0];
  if (!CODE_RE.test(first)) return null;
  if (HEADER_WORDS.has(first.toLowerCase())) return null;

  const numericTokens: Array<{ token: string; index: number }> = [];
  for (let i = tokens.length - 1; i >= 0; i--) {
    if (tokens[i] && NUMERIC_RE.test(tokens[i])) {
      numericTokens.push({ token: tokens[i], index: i });
    } else {
      break;
    }
  }
  numericTokens.reverse();
  if (numericTokens.length < 2) return null;

  const qtyTok = numericTokens[0];
  const rateTok =
    numericTokens.length >= 3
      ? numericTokens[numericTokens.length - 2]
      : numericTokens[numericTokens.length - 1];

  const description = tokens.slice(1, qtyTok.index).join(" ").trim();
  if (!description) return null;

  const qty = parseInt(qtyTok.token.replace(/[^0-9]/g, ""), 10);
  const rate = parseFloat(rateTok.token.replace(/,/g, ""));

  return {
    itemCode: first,
    description,
    quantity: Number.isFinite(qty) ? qty : null,
    unit: null,
    rate: Number.isFinite(rate) ? rate : null,
    total: numericTokens.length >= 3 ? parseFloat(numericTokens[numericTokens.length - 1].token.replace(/,/g, "")) : null,
    text: line,
    source,
  };
}

export function fallbackParsePages(
  contents: Array<{ page: PdfPageResult; content: { text: string; source: "native" | "ocr" } }>
): PdfInventoryItem[] {
  const items: PdfInventoryItem[] = [];
  for (const entry of contents) {
    let rowInPage = 0;
    const lines = entry.content.text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    for (const line of lines) {
      const parsed = fallbackParseLine(line, entry.content.source);
      if (!parsed) continue;
      rowInPage++;
      items.push({ ...parsed, pageNumber: entry.page.pageNumber, rowInPage });
    }
  }
  return items;
}

// ─── Orchestrator ────────────────────────────────────────────────────────────

/**
 * End-to-end PDF inventory pipeline.
 *
 * Steps:
 *  1. Recover raw content per page (native text and/or OCR) via `extractPdf`.
 *  2. For each page, select the best recovered text (native-first, OCR fallback).
 *  3. Normalize all pages into an LLM-ready representation.
 *  4. Send the normalized content to the LLM to parse into structured review rows
 *     (ALL semantic parsing for PDFs goes through this LLM layer).
 *  5. Return the structured items plus a debug object capturing the recovery
 *     routing, the normalized LLM input, and the raw LLM response.
 *
 * The `llmCall` parameter is injectable for testing and never alters production
 * behaviour (defaults to the real LLM layer).
 */
export async function processPdfForInventory(
  pdfBuffer: Buffer,
  fileName: string,
  llmCall: LlmCall = getStructuredData
): Promise<PdfInventoryResult> {
  const extraction: PdfExtractionResult = await extractPdf(pdfBuffer, fileName);

  const contents: Array<{ page: PdfPageResult; content: { text: string; source: "native" | "ocr" } }> = [];
  const pageDebug: PdfPageDebug[] = [];

  for (const page of extraction.pages) {
    const selected = selectPageContent(page);
    const hasContent = !!selected;
    const ocrText = page.images
      .map((img) => img.ocrText)
      .filter((t): t is string => !!t && t.trim().length > 0)
      .join("\n") || null;

    pageDebug.push({
      pageNumber: page.pageNumber,
      contentType: page.contentType,
      routedTo: selected ? selected.source : "none",
      nativeText: page.nativeText,
      ocrText: ocrText || null,
      charCount: selected ? selected.text.length : 0,
    });

    if (selected) {
      contents.push({ page, content: selected });
    }
  }

  if (contents.length === 0) {
    return {
      items: [],
      debug: {
        fileName,
        pageCount: extraction.pageCount,
        pages: pageDebug,
        normalizedInput: "",
        llmRaw: null,
        status: "empty",
        quotaExhausted: extraction.quotaExhausted,
      },
    };
  }

  const { items, llmRaw } = await parsePdfItemsFromContent(contents, llmCall);

  const status: PdfInventoryDebug["status"] =
    items.length > 0
      ? extraction.status === "failed" && items.length === 0
        ? "failed"
        : "success"
      : "empty";

  logger.info(
    `PDF inventory pipeline: ${fileName} - pages=${extraction.pageCount}, recovered=${contents.length}, items=${items.length}, status=${status}`
  );

  return {
    items,
    debug: {
      fileName,
      pageCount: extraction.pageCount,
      pages: pageDebug,
      normalizedInput: normalizePdfForLlm(contents),
      llmRaw,
      status,
      quotaExhausted: extraction.quotaExhausted,
    },
  };
}
