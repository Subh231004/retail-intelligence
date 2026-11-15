import { getStructuredData } from "../lib/claude";
import { GeminiApiError } from "../lib/gemini-retry";
import { logger } from "../utils/logger";
import { stripTrailingRate } from "../utils/product-parse";
import { isAmountOnlyLine } from "../utils/order-line-prepare";

export interface ExtractedProduct {
  name: string;
  qty: number;
  raw: string;
  unit: string | null;
  rate: number | null;
  attributes?: string;
}

export class ProductExtractionError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable = true) {
    super(message);
    this.name = "ProductExtractionError";
    this.retryable = retryable;
  }
}

const NON_PRODUCT_NAMES =
  /^(need|want|please|order|items?|products?|list|total|subtotal|grand\s*total|qty|quantity|description|pvc|-)$/i;

function normalizeUnit(unit: string | null | undefined): string | null {
  if (!unit) return null;
  const u = unit.trim().toLowerCase();
  if (u === "pe" || u === "pes" || u === "no" || u === "nos") return "pcs";
  if (u === "bandal" || u === "bndl") return "bundle";
  if (u === "put") return "packet";
  if (u === "m" && unit.length === 1) return "metre";
  return unit.trim();
}

function isJunkProduct(item: ExtractedProduct): boolean {
  const name = item.name.trim();
  if (name.length < 2) return true;
  if (NON_PRODUCT_NAMES.test(name)) return true;
  if (isAmountOnlyLine(name)) return true;
  if (/^[\d,.\s₹/-]+$/.test(name)) return true;
  return false;
}

function filterExtracted(products: ExtractedProduct[]): ExtractedProduct[] {
  return products.filter((p) => !isJunkProduct(p));
}

/** Single Gemini call: OCR cleanup + structured product extraction. */
const UNIFIED_EXTRACTION_PROMPT = `
You extract products from raw OCR text of Indian retail order messages, electrical/hardware bills, and enquiry texts.

Handles BOTH formats:
1. Structured bills: TWO COLUMNS — product lines on left, line-totals on right (right column has "800/-" etc — NOT products, ignore).
2. Simple texts: "Need 5 ream A4 paper, 10 blue pens, 1 stapler no 10" or "Please quote for 10 reams Legal Size Paper"

Parsing rules:
- "NO" / "NOS" / "pcs" / "ream" / "box" / "packet" / "bundle" -> keep as unit
- "put" -> packet, "coil" -> coil, "6M" on tape -> metre, "ream" -> ream
- Keep specs in name: A4, Legal, 4way, 3way, 6A, 32AMP, 2.5 mm, 0.75 sq mm, 500 sheets, 200 pages
- Brand/Product: "Blue Ball Pen", "A4 Copier Paper", "Legal Size Paper", "Sticky Notes 3x3", "Whiteboard Marker"
- "rate" is per-unit price from "160/-" style suffix, NOT the right-column line total
- Merge split lines: "Gold medal" + "wire (H)" -> one wire product
- For simple texts like "Need 5 ream A4 paper, 10 blue pens": split by comma/and, extract each as separate product
- REMOVE: grand totals, dates, shop headers, amount-only columns, empty lines, greetings like "Hello, Please send quotation"

Return ONLY a valid JSON array. Each object:
{
  "name": "full product name lowercase with specs",
  "qty": number,
  "unit": "pcs|ream|box|packet|bundle|metre|coil|null",
  "rate": number or null,
  "raw": "exact source OCR line for this item",
  "attributes": "optional notes"
}

Rules:
- "raw" MUST match the source line — never shift lines between products.
- For simple comma-separated orders, use each product phrase as raw.
- Valid JSON array only. No markdown. No explanation.
- ALWAYS extract products if text contains "Need", "want", "quote", "pcs", "ream", "paper", "pen", "stapler", "marker", "folder", etc.
`;

const PARSE_MAX_TOKENS = 8192;

function cleanLlmJson(raw: string): string {
  let cleaned = String(raw ?? "").trim();
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```(json)?\n?/i, "").replace(/\n?```$/, "").trim();
  }
  const arrayBlock = cleaned.match(/\[[\s\S]*\]/);
  if (arrayBlock) return arrayBlock[0];
  return cleaned;
}

function parseJsonArrayTolerant(cleaned: string): unknown[] | null {
  try {
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) return parsed;
    return null;
  } catch {
    // fall through to salvage
  }
  const out: unknown[] = [];
  let depth = 0;
  let inStr = false;
  let esc = false;
  let start = -1;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0 && start >= 0) {
        try { out.push(JSON.parse(cleaned.slice(start, i + 1))); } catch { /* skip malformed */ }
        start = -1;
      }
      if (depth < 0) depth = 0;
    }
  }
  return out.length > 0 ? out : null;
}

function parseExtractionResponse(raw: string, sourceText: string): ExtractedProduct[] {
  const cleaned = cleanLlmJson(raw);
  const data = parseJsonArrayTolerant(cleaned);
  if (!data) {
    // Log snippet for debugging truncated responses
    logger.warn(`Product extraction parse failed, raw snippet: ${cleaned.slice(0, 400)}...`);
    throw new ProductExtractionError(
      `Invalid JSON at position ${cleaned.length} — truncated or malformed array`,
      false
    );
  }
  if (!Array.isArray(data)) {
    throw new ProductExtractionError("Gemini did not return a JSON array", false);
  }

  const sourceLines = sourceText
    .split(/[\n\r]+/)
    .map((l) => l.trim())
    .filter(Boolean);

  return data
    .map((item: any, index: number) => {
      const name = String(item.name || item.product || "").trim().toLowerCase();
      const qty = Number(item.qty) > 0 ? Number(item.qty) : 1;
      let rawLine = String(item.raw || sourceLines[index] || name).trim();
      const unit = normalizeUnit(item.unit ? String(item.unit) : null);
      const rate =
        item.rate !== undefined && item.rate !== null && item.rate !== ""
          ? Number(item.rate)
          : stripTrailingRate(rawLine).rate;
      const attributes = item.attributes ? String(item.attributes).trim() : undefined;
      return { name, qty, raw: rawLine, unit, rate: Number.isFinite(rate) ? rate : null, attributes };
    })
    .filter((item: ExtractedProduct) => item.name.length >= 2);
}

/** One Gemini call: extract products from prepared OCR text. */
export async function extractProducts(preparedOcrText: string): Promise<ExtractedProduct[]> {
  const text = (preparedOcrText || "").trim();
  if (!text) return [];

  try {
    logger.info("Executing unified Gemini product extraction...");
    const rawResult = await getStructuredData(
      UNIFIED_EXTRACTION_PROMPT,
      `Order text:\n\n${text}\n\nReturn JSON array only.`,
      { maxTokens: PARSE_MAX_TOKENS }
    );

    const extracted = filterExtracted(parseExtractionResponse(rawResult, text));
    logger.info(`Product extraction: ${extracted.length} product(s)`);
    return extracted;
  } catch (error: any) {
    if (error instanceof ProductExtractionError) throw error;
    if (error instanceof GeminiApiError) {
      // Truncation (max_tokens) surfaces as finish_reason:length — treat as retryable with larger window
      const msg = String(error.message || "");
      if (msg.includes("length") || msg.toLowerCase().includes("max_tokens")) {
        throw new ProductExtractionError(`Extraction truncated: ${msg}`, true);
      }
      throw new ProductExtractionError(error.message, error.retryable);
    }
    // Include original JSON error position if present
    const orig = String(error?.message || "Product extraction failed");
    throw new ProductExtractionError(orig, false);
  }
}
