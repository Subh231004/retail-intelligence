import { getStructuredData } from "../lib/claude";
import { GeminiApiError } from "../lib/gemini-retry";
import { logger } from "../utils/logger";
import { buildCategoryTaxonomyPrompt } from "../config/categories";

export interface FieldMappingResult {
  productName: string | null;
  quantity: number | null;
  unit: string | null;
  rate: number | null;
  sku: string | null;
  category: string | null;
  categorySource?: "explicit" | "similar" | "inferred" | "none";
}

interface RawItem {
  id: string;
  raw: Record<string, unknown>;
  // Context about existing inventory products similar to this item (name + category).
  similarProducts?: Array<{ name: string; category: string | null }>;
}

const CATEGORY_TAXONOMY = buildCategoryTaxonomyPrompt();

const MAP_PROMPT = `You are an inventory field mapper for Retail OS, a wholesale and retail business.

Given a row of raw extracted data (from spreadsheet, PDF, or OCR), map the values to standard inventory fields.

FIELD SEMANTICS — infer the correct mapping based on meaning, not exact header names:
- productName: The product/item name or description. Look for: Product Name, Name, Item Name, Item, Description, Product, Material, Material Name, Product Description.
- quantity: A numeric count of items. Look for: Quantity, Qty, Stock, Available Stock, In Stock, Opening Stock, Current Stock, Balance Stock, Balance, Qty Available, Stock Qty, Available Qty, Count, Pieces.
- unit: The unit of measurement. Look for: Unit, UOM, Measure, Unit of Measure, Piece, Pcs, Kg, Ltr, Box, Pack, Set, Mtr, Roll, Bag, Pair, Bundle, Case, Sheet, Rft, Doz, Ton, No.
- rate: The price per unit. Look for: Rate, Price, Cost, MRP, SP, Selling Price, Cost Price, Unit Price, Unit Cost, Per Piece Rate.
- sku: A product code/SKU. Look for: SKU, Product Code, Item Code, Code, Article, Model, Part Number.
- category: A product category/group. Look for: Category, Group, Type, Department, Section.

CATEGORY RULES (important):
1. If the row has an explicit category field with a value, use that value.
2. If there is NO explicit category field (or it is empty), INFER the category from the product name/description and from any similarProducts context provided.
3. Use the following taxonomy to classify:
${CATEGORY_TAXONOMY}
4. If a similarProducts entry in the provided context is a close match to the product, reuse its category.
5. Only return a category when you are reasonably confident. If genuinely unclear, return null.

RULES:
1. Return ONLY valid JSON. No markdown, no explanation, no code fences.
2. quantity must be a number (not a string). If no numeric quantity found, return null.
3. rate must be a number (not a string). If no price/rate found, return null.
4. Do NOT duplicate the same value into multiple fields. Each raw value should map to exactly one standard field.
5. For productName: prefer the most descriptive name. "12W LED Bulb" is better than just "LED".
6. For quantity: if the row has both "Quantity" and "Stock", prefer "Quantity" as the primary source.
7. For unit: if the row has an explicit unit value, use it. ALWAYS return a unit: if there is no explicit unit, infer a sensible one from the product name/description (e.g. a wire/cable/coil -> "Coil", a roll -> "Roll", a box/pack -> "Box"/"Pack", ream/sheets of paper -> "Ream", and any other discrete countable item -> "Piece"). Never leave unit empty when a product name exists.
8. For rate: prefer the per-unit price, not the total.
9. For category: prefer explicit extracted category; otherwise infer from product name/description per the taxonomy and similarProducts context.

Output format (JSON array, one object per input item):
[{"id":"item-id","productName":"12W LED Bulb","quantity":75,"unit":"Piece","rate":110,"sku":"LED-12W","category":"Lighting"}]`;

/** Metadata-only raw keys that carry no mappable product content. */
const LLM_META_KEYS = new Set([
  "error", "ocrStatus", "extractionType", "confidence", "source",
  "extractedBy", "status", "pageNumber", "rowInPage", "rowNumber",
  "fileName", "sheetName",
]);

/**
 * True when the raw row holds anything worth a paid LLM call. Empty rows and
 * failed-OCR payloads ({ text: null, ocrStatus: "failed", error: ... }) go
 * straight to deterministic fallback instead of burning credits.
 */
function hasMappableContent(raw: Record<string, unknown>): boolean {
  if (!raw) return false;
  for (const [k, v] of Object.entries(raw)) {
    if (LLM_META_KEYS.has(k)) continue;
    if (typeof v === "string" && v.trim().length >= 3) return true;
    if (typeof v === "number" && Number.isFinite(v)) return true;
  }
  return false;
}

export async function mapSemanticFields(
  items: RawItem[]
): Promise<{ mappings: Record<string, FieldMappingResult>; quotaExhausted: boolean }> {
  if (items.length === 0) return { mappings: {}, quotaExhausted: false };

  // Items with no mappable content (empty rows, failed OCR with only an error
  // payload) go straight to deterministic fallback — firing a paid LLM call for
  // them can only burn credits for a null mapping.
  const mappable = items.filter((i) => hasMappableContent(i.raw));
  const result: Record<string, FieldMappingResult> = {};
  for (const item of items) {
    if (!hasMappableContent(item.raw)) {
      result[item.id] = fallbackMapItem(item.raw);
    }
  }
  if (mappable.length === 0) return { mappings: result, quotaExhausted: false };

  const itemData = mappable.map((item) => {
    const entry: Record<string, unknown> = {
      id: item.id,
      raw: item.raw,
    };
    if (item.similarProducts && item.similarProducts.length > 0) {
      entry.similarProducts = item.similarProducts.slice(0, 3).map((s) => ({
        name: s.name,
        category: s.category,
      }));
    }
    return entry;
  });

  const userPrompt = `Map these ${mappable.length} raw extracted rows to standard inventory fields. If provided, use the similarProducts (existing inventory items that resemble this product, with their category) as context for category inference:\n\n${JSON.stringify(itemData, null, 2)}\n\nReturn JSON array only.`;

  try {
    const rawResult = await getStructuredData(MAP_PROMPT, userPrompt);

    let cleaned = rawResult.trim();
    if (cleaned.startsWith("```")) {
      cleaned = cleaned.replace(/^```(json)?\n?/i, "").replace(/\n?```$/, "");
    }
    cleaned = cleaned.trim();

    const parsed = JSON.parse(cleaned);
    if (!Array.isArray(parsed)) {
      logger.warn("LLM field mapping did not return an array, using fallback");
      return { mappings: buildFallbackMappings(mappable), quotaExhausted: false };
    }

    const seenIds = new Set<string>();
    let skipped = 0;

    for (const mapped of parsed) {
      const id = String(mapped.id || "");
      if (!id) {
        // LLM returned an entry without an id that could not be tied to an item.
        skipped++;
        logger.warn("LLM field mapping returned an entry with a missing id; ignoring");
        continue;
      }

      if (seenIds.has(id)) {
        // Duplicate ids must never silently overwrite; keep the first and log.
        skipped++;
        logger.warn(`LLM field mapping returned duplicate id "${id}"; ignoring the duplicate`);
        continue;
      }

      const rawItem = mappable.find((i) => i.id === id);
      // Only accept rows whose id matches one of the input items. This rejects
      // stray, duplicated, or mis-typed ids the LLM may echo, so a malformed
      // response can never overwrite a row that belongs to a different item/file.
      if (!rawItem) {
        skipped++;
        logger.warn(`LLM field mapping returned unknown id "${id}" that is not part of this request; ignoring`);
        continue;
      }
      seenIds.add(id);
      const explicitCat = rawItem ? extractFallbackCategory(rawItem.raw) : null;

      let category = mapped.category ? String(mapped.category).trim() : null;
      let categorySource: FieldMappingResult["categorySource"] = "none";
      if (explicitCat) {
        category = explicitCat;
        categorySource = "explicit";
      } else if (category) {
        // LLM inferred it (including from similarProducts context or taxonomy)
        const similarCat = rawItem ? inferCategoryFromSimilar(rawItem) : null;
        const fallbackCat = rawItem ? inferFallbackCategory(rawItem.raw) : null;
        categorySource = similarCat ? "similar" : fallbackCat ? "inferred" : "inferred";
      } else {
        // LLM gave no category -> try similar-product reuse, then name-based inference
        const similarCat = rawItem ? inferCategoryFromSimilar(rawItem) : null;
        const fallbackCat = rawItem ? inferFallbackCategory(rawItem.raw) : null;
        if (similarCat) {
          category = similarCat;
          categorySource = "similar";
        } else if (fallbackCat) {
          category = fallbackCat;
          categorySource = "inferred";
        }
      }

      const productName = mapped.productName ? String(mapped.productName).trim() : null;
      const quantity = cleanNonNegativeNumber(mapped.quantity);
      const rate = cleanNonNegativeNumber(mapped.rate);
      // If the LLM did not supply a unit, fall back to a deterministic inference
      // from the raw source (explicit unit wins) and the product name. This stops
      // units from being silently lost across PDF/OCR and header-less sheets.
      const unit = mapped.unit
        ? String(mapped.unit).trim()
        : inferUnit(rawItem.raw, productName || extractFallbackName(rawItem.raw));

      result[id] = {
        productName,
        quantity,
        unit,
        rate,
        sku: mapped.sku ? String(mapped.sku).trim() : null,
        category,
        categorySource,
      };
    }

    for (const item of mappable) {
      if (!result[item.id]) {
        result[item.id] = fallbackMapItem(item.raw);
      }
    }

    return { mappings: result, quotaExhausted: false };
  } catch (error) {
    const isQuota = error instanceof GeminiApiError && error.quotaExhausted;
    if (isQuota) {
      logger.warn(`LLM field mapping quota exhausted: ${error}`);
    } else {
      logger.error(`LLM field mapping failed: ${error}`);
    }
    Object.assign(result, buildFallbackMappings(mappable));
    return { mappings: result, quotaExhausted: isQuota };
  }
}

function buildFallbackMappings(items: RawItem[]): Record<string, FieldMappingResult> {
  const result: Record<string, FieldMappingResult> = {};
  for (const item of items) {
    result[item.id] = fallbackMapItem(item.raw);
  }
  return result;
}

function fallbackMapItem(raw: Record<string, unknown>): FieldMappingResult {
  const explicitCat = extractFallbackCategory(raw);
  const inferredCat = inferFallbackCategory(raw);
  const category = explicitCat || inferredCat;
  const productName = extractFallbackName(raw);
  return {
    productName,
    quantity: extractFallbackQty(raw),
    unit: inferUnit(raw, productName),
    rate: extractFallbackRate(raw),
    sku: extractFallbackSku(raw),
    category,
    categorySource: category ? (explicitCat ? "explicit" : "inferred") : "none",
  };
}

/** Coerce a raw value to a finite, non-negative number or null (never NaN). */
function cleanNonNegativeNumber(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (!isFinite(n) || n < 0) return null;
  return n;
}

const UNIT_KEYWORDS: Array<[RegExp, string]> = [
  [/\bream\b|\bpaper\b/i, "Ream"],
  [/\b(coil|coils)\b/i, "Coil"],
  [/\b(cable|wire|conduit)\b/i, "Coil"],
  [/\broll\b/i, "Roll"],
  [/\b(box|boxes)\b/i, "Box"],
  [/\b(pack|packet|packets)\b/i, "Pack"],
  [/\bset\b/i, "Set"],
  [/\bpair\b/i, "Pair"],
  [/\b(meter|metre|mtr)\b/i, "Metre"],
  [/\b(kg|kilogram)\b/i, "KG"],
  [/\b(litre|ltr|liter)\b/i, "Ltr"],
];

/**
 * Deterministically resolve a unit of measurement. An explicit unit from the raw
 * source always wins. Otherwise the product name/description is scanned for a
 * strong measure keyword (Ream, Coil, Box, Roll, ...). For any other discrete,
 * countable product the sensible default is "Piece"; only returns null when there
 * is no usable product name to reason about.
 */
export function inferUnit(raw: Record<string, unknown>, productName: string | null): string | null {
  const explicit = extractFallbackUnit(raw);
  if (explicit) return explicit;
  const name = (productName || "").trim();
  const haystack = name;
  for (const [re, unit] of UNIT_KEYWORDS) {
    if (re.test(haystack)) return unit;
  }
  return name.length > 0 ? "Piece" : null;
}

function normalizeKey(k: string): string {
  return k.toLowerCase().replace(/[\s_-]+/g, "");
}

function extractFallbackName(raw: Record<string, unknown>): string | null {
  const NAME_KEYS = new Set([
    "productname", "product_name", "product", "name",
    "itemname", "item_name", "item",
    "itemdescription", "item_description", "description",
    "productdescription", "product_description",
    "material", "materialname",
  ]);
  for (const [k, v] of Object.entries(raw)) {
    if (v == null || v === "") continue;
    if (NAME_KEYS.has(normalizeKey(k))) {
      const s = String(v).trim();
      if (s.length > 0) return s;
    }
  }
  for (const [k, v] of Object.entries(raw)) {
    if (v == null || v === "") continue;
    const nk = normalizeKey(k);
    if (nk.includes("name") || nk.includes("product") || nk.includes("item") || nk.includes("description") || nk.includes("material")) {
      const s = String(v).trim();
      if (s.length > 0) return s;
    }
  }
  return null;
}

function extractFallbackQty(raw: Record<string, unknown>): number | null {
  const QTY_KEYS = new Set([
    "quantity", "qty", "stock", "availablestock", "available_stock",
    "instock", "in_stock", "openingstock", "opening_stock",
    "currentstock", "current_stock", "balancestock", "balance_stock",
    "balance", "qtyavailable", "qty_available", "stockqty", "stock_qty",
    "availableqty", "available_qty", "count", "pieces",
  ]);
  for (const [k, v] of Object.entries(raw)) {
    if (v == null || v === "") continue;
    if (QTY_KEYS.has(normalizeKey(k))) {
      const n = Number(v);
      if (!isNaN(n) && n >= 0) return n;
    }
  }
  for (const [k, v] of Object.entries(raw)) {
    if (v == null || v === "") continue;
    const nk = normalizeKey(k);
    if (nk.includes("qty") || nk.includes("stock") || nk.includes("quantity") || nk.includes("count") || nk.includes("balance") || nk.includes("pieces")) {
      const n = Number(v);
      if (!isNaN(n) && n >= 0) return n;
    }
  }
  return null;
}

function extractFallbackUnit(raw: Record<string, unknown>): string | null {
  const UNIT_KEYS = new Set([
    "unit", "uom", "measure", "unitofmeasure", "unit_of_measure",
    "unitname", "unit_name",
  ]);
  for (const [k, v] of Object.entries(raw)) {
    if (v == null || v === "") continue;
    if (UNIT_KEYS.has(normalizeKey(k))) {
      const s = String(v).trim();
      if (s.length > 0) return s;
    }
  }
  for (const [k, v] of Object.entries(raw)) {
    if (v == null || v === "") continue;
    const nk = normalizeKey(k);
    if (nk.includes("unit") || nk.includes("uom") || nk.includes("measure")) {
      const s = String(v).trim();
      if (s.length > 0) return s;
    }
  }
  return null;
}

function extractFallbackRate(raw: Record<string, unknown>): number | null {
  const RATE_KEYS = new Set([
    "rate", "price", "cost", "mrp", "sp", "sellingprice", "selling_price",
    "costprice", "cost_price", "unitprice", "unit_price", "unitcost", "unit_cost",
  ]);
  for (const [k, v] of Object.entries(raw)) {
    if (v == null || v === "") continue;
    if (RATE_KEYS.has(normalizeKey(k))) {
      const n = Number(v);
      if (!isNaN(n) && n >= 0) return n;
    }
  }
  for (const [k, v] of Object.entries(raw)) {
    if (v == null || v === "") continue;
    const nk = normalizeKey(k);
    if (nk.includes("rate") || nk.includes("price") || nk.includes("cost") || nk.includes("mrp")) {
      const n = Number(v);
      if (!isNaN(n) && n >= 0) return n;
    }
  }
  return null;
}

function extractFallbackSku(raw: Record<string, unknown>): string | null {
  const SKU_KEYS = new Set([
    "sku", "productcode", "product_code", "itemcode", "item_code",
    "code", "article", "model", "partnumber", "part_number",
  ]);
  for (const [k, v] of Object.entries(raw)) {
    if (v == null || v === "") continue;
    if (SKU_KEYS.has(normalizeKey(k))) {
      const s = String(v).trim();
      if (s.length > 0) return s;
    }
  }
  for (const [k, v] of Object.entries(raw)) {
    if (v == null || v === "") continue;
    const nk = normalizeKey(k);
    if (nk.includes("code") || nk.includes("sku") || nk.includes("article") || nk.includes("model") || nk.includes("part")) {
      const s = String(v).trim();
      if (s.length > 0) return s;
    }
  }
  return null;
}

// Keys that describe the RECOVERY / SOURCE of an item (file type, extraction
// strategy, filename, row/page position, OCR metadata, etc.) rather than the
// product itself. These must NEVER be treated as the product category — e.g. an
// item derived from a PDF has `extractionType: "pdf"` and its key would
// otherwise match the "contains 'type'" heuristic below and produce "pdf".
const NON_CATEGORY_KEYS = new Set([
  "extractiontype", "extractedby", "source", "filename", "filetype",
  "mimetype", "contenttype", "sheetname", "rownumber", "pagenumber",
  "rowinpage", "text", "confidence", "ocrstatus", "status", "error",
  "ext", "extension", "file", "url", "key", "s3key",
]);

// Returns true when a key is a category-like label that still must be ignored
// because it is actually metadata (e.g. extractionType) or contains one of the
// generic category words only as a substring (e.g. "fileType").
function isCategoryKey(nk: string): boolean {
  if (NON_CATEGORY_KEYS.has(nk)) return false;
  return (
    nk.includes("category") || nk.includes("group") ||
    nk.includes("type") || nk.includes("department") ||
    nk.includes("section")
  );
}

export function extractFallbackCategory(raw: Record<string, unknown>): string | null {
  const CAT_KEYS = new Set([
    "category", "group", "type", "department", "section",
  ]);
  for (const [k, v] of Object.entries(raw)) {
    if (v == null || v === "") continue;
    const nk = normalizeKey(k);
    if (!NON_CATEGORY_KEYS.has(nk) && CAT_KEYS.has(nk)) {
      const s = String(v).trim();
      if (s.length > 0) return s;
    }
  }
  for (const [k, v] of Object.entries(raw)) {
    if (v == null || v === "") continue;
    const nk = normalizeKey(k);
    if (isCategoryKey(nk)) {
      const s = String(v).trim();
      if (s.length > 0) return s;
    }
  }
  return null;
}

/**
 * Reuse the category of a similar, already-known inventory product if one is provided
 * as context and matches this item well.
 */
function inferCategoryFromSimilar(item: RawItem): string | null {
  const similar = item.similarProducts;
  if (!similar || similar.length === 0) return null;

  const name = extractFallbackName(item.raw);
  const nameLower = (name || "").toLowerCase();
  const nameNorm = normalizeKey(name || "");
  if (!nameNorm) return null;

  // Prefer an exact-ish name match first
  const exact = similar.find((s) => {
    const sn = normalizeKey(s.name);
    return sn && nameNorm.includes(sn);
  });
  if (exact && exact.category) return exact.category;

  for (const s of similar) {
    if (s.category) return s.category;
  }
  return null;
}

const CATEGORY_KEYWORDS: Array<[RegExp, string]> = [
  [/\b(bulb|led|light|tube|lamp|fixture)\b/i, "Lighting"],
  [/\b(mcb|rccb|fuse|breaker|protection)\b/i, "Protection"],
  [/\b(wire|cable|copper wire|conduit|insulation tape)\b/i, "Wires & Cables"],
  [/\b(switch|socket|modular plate|plate)\b/i, "Switches & Sockets"],
  [/\b(fan|blower)\b/i, "Fans"],
  [/\b(geyser|heater|iron|mixer|grinder|kettle|toaster|induction)\b/i, "Electrical Appliances"],
  [/\b(battery|cell)\b/i, "Batteries"],
  [/\b(pipe|cpvc|upvc|elbow|tee|nipple)\b/i, "Pipes & Fittings"],
  [/\b(screw|bolt|nut|rivet|washer|fastener)\b/i, "Fasteners"],
  [/\b(paint|primer|thinner|turpentine)\b/i, "Paint & Consumables"],
  [/\b(glue|adhesive|fevicol|silicone)\b/i, "Adhesives"],
  [/\b(helmet|glove|goggle|mask|safety)\b/i, "Safety Equipment"],
  [/\b(stapler|pen|pencil|notebook|paper|file|folder)\b/i, "Stationery"],
  [/\b(hammer|pliers|screwdriver|wrench|spanner|drill|tool)\b/i, "Tools"],
];

function inferFallbackCategory(raw: Record<string, unknown>): string | null {
  const name = extractFallbackName(raw);
  if (!name) return null;
  const lowered = name.toLowerCase();
  for (const [re, cat] of CATEGORY_KEYWORDS) {
    if (re.test(lowered)) return cat;
  }
  return null;
}

/**
 * Extract a clean product code / SKU / model identifier from raw fields. Only returns
 * values that look like identity codes (letters+digits/mixed), never raw numbers.
 */
export function extractSkuFromRaw(raw: Record<string, unknown>): string | null {
  if (!raw) return null;
  const SKU_KEYS = new Set([
    "sku", "productcode", "product_code", "itemcode", "item_code",
    "code", "article", "model", "partnumber", "part_number", "hsn",
  ]);
  for (const [k, v] of Object.entries(raw)) {
    if (v == null || v === "") continue;
    if (SKU_KEYS.has(normalizeKey(k))) {
      const s = String(v).trim();
      if (isPlausibleCode(s)) return s;
    }
  }
  for (const [k, v] of Object.entries(raw)) {
    if (v == null || v === "") continue;
    const nk = normalizeKey(k);
    if (nk.includes("code") || nk.includes("model") || nk.includes("sku") || nk.includes("article")) {
      const s = String(v).trim();
      if (isPlausibleCode(s)) return s;
    }
  }
  return null;
}

/** A code must contain at least one letter and at least one digit, or be a short alphanumeric token. */
function isPlausibleCode(value: string): boolean {
  const s = (value || "").trim();
  if (!s || s.length < 2) return false;
  if (/^\d+(?:\.\d+)?$/.test(s)) return false; // purely numeric
  if (/^[\d.,+\-]*$/.test(s)) return false; // numeric-ish only
  return true;
}

/** Extract a second, genuinely descriptive alternate name if one exists (not the primary name). */
function extractAlternateName(raw: Record<string, unknown>, canonical: string): string | null {
  if (!raw) return null;
  const nameKeys: string[] = [];
  for (const [k, v] of Object.entries(raw)) {
    if (v == null || v === "") continue;
    const nk = normalizeKey(k);
    if (nk.includes("name") || nk.includes("item") || nk.includes("description") || nk.includes("product") || nk === "type" || nk === "title") {
      const s = String(v).trim();
      if (s && isPlausibleAliasName(s, canonical)) nameKeys.push(s);
    }
  }
  if (nameKeys.length === 0) return null;
  // Prefer something different from the canonical name
  const canonNorm = normalizeKey(canonical);
  return nameKeys.find((s) => normalizeKey(s) !== canonNorm) ?? null;
}

function isPlausibleAliasName(value: string, canonical: string): boolean {
  const s = (value || "").trim();
  if (!s || s.length < 3) return false;
  if (/^[\d.,+\-₹%\s]*$/.test(s)) return false; // numeric/amount only
  if (normalizeKey(s) === normalizeKey(canonical)) return false;
  // Reject single generic filler words
  const generic = new Set(["piece", "pcs", "pc", "box", "coil", "kg", "unit", "set", "each", "nos", "no"]);
  if (generic.has(s.toLowerCase().trim())) return false;
  return true;
}

function cleanAliasList(aliases: string[], canonical: string): string[] {
  const seen = new Set<string>();
  const canonNorm = normalizeKey(canonical);
  const out: string[] = [];
  for (const a of aliases) {
    const s = (a || "").trim();
    if (!s || s.length < 2) continue;
    if (/^[\d.,+\-₹%\s]*$/.test(s)) continue; // numeric/amount only
    if (normalizeKey(s) === canonNorm) continue; // not a duplicate of canonical name
    const generic = new Set(["piece", "pcs", "pc", "box", "coil", "kg", "unit", "set", "each", "nos", "no", "wires", "lighting", "switches"]);
    if (generic.has(s.toLowerCase().trim())) continue;
    const key = normalizeKey(s);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

const ALIAS_PROMPT = `You are a product-identification expert for an inventory system.

You will be given a product's canonical name plus relevant extracted identifying fields. Your ONLY job is to produce a small, clean list of useful SEARCH ALIASES for that product.

IMPORTANT — what an alias is:
- product code / SKU
- model number / manufacturer part number
- brand + product name when useful (e.g. "Havells 9W LED Bulb")
- a genuine alternate product name or meaningful spelling/format variant

IMPORTANT — what an alias is NOT (MUST be excluded):
- quantity, stock, or any count
- price, rate, MRP, or any amount
- unit of measure (Piece, Coil, Box, Kg, Pcs...)
- category (Lighting, Wires, Switches...)
- entire raw rows or concatenated extracted fields
- dates, row numbers, sheet names, file names
- generic words that do not identify the product (e.g. a bare "Bulb" or "Wire")
- a bare brand name by itself (e.g. just "Havells" or "Philips") — a brand is only allowed as part of a full "brand + product name" variant such as "Havells 9W LED Bulb"

RULES:
1. Return ONLY valid JSON with a single "aliases" array. No markdown, no prose.
2. Keep the list small (typically 1 to 4 items), only high-value identifiers.
3. Deduplicate aliases.
4. Do NOT include the canonical product name itself as an alias.
5. Preserve meaningful product codes and model identifiers verbatim.
6. Never return a brand name on its own; only brand + product-name combinations.
7. If nothing useful qualifies, return {"aliases": []}.

Output format:
{"aliases": ["LED-9W", "9W LED Bulb", "Havells 9W LED Bulb"]}`;

/**
 * Generate clean, product-identity-only aliases via the designated LLM mapping layer.
 * Falls back to safe identity fields (SKU / genuine alternate name) on error; never
 * falls back to the entire raw row.
 */
export async function generateProductAliases(
  productName: string,
  raw: Record<string, unknown>
): Promise<string[]> {
  const canonical = (productName || "").trim();
  if (!canonical) return [];

  // Identity fields relevant for alias generation (excludes qty/stock/price/unit/category).
  const IDENTITY = new Set([
    "sku", "productcode", "product_code", "itemcode", "item_code",
    "code", "article", "model", "partnumber", "part_number", "brand",
    "productname", "product_name", "name", "itemname", "item_name", "item",
    "description", "productdescription", "product_description", "material",
  ]);
  const identity: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw || {})) {
    if (v == null || v === "") continue;
    if (IDENTITY.has(normalizeKey(k))) identity[k] = v;
  }

  try {
    const userPrompt = `Product name: "${canonical}"\nIdentifying fields: ${JSON.stringify(identity) || "{}"}\n\nReturn JSON array only.`;
    const rawResult = await getStructuredData(ALIAS_PROMPT, userPrompt);
    let cleaned = (rawResult || "").trim();
    if (cleaned.startsWith("```")) {
      cleaned = cleaned.replace(/^```(json)?\n?/i, "").replace(/\n?```$/, "").trim();
    }
    const jsonBlock = cleaned.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(jsonBlock ? jsonBlock[0] : cleaned);
    const list: unknown = parsed?.aliases;
    if (!Array.isArray(list)) return safeAliasFallback(canonical, raw);
    return cleanAliasList(list.map((a) => String(a)), canonical);
  } catch (error) {
    logger.warn(`LLM alias generation failed, using safe fallback: ${error}`);
    return safeAliasFallback(canonical, raw);
  }
}

function safeAliasFallback(canonical: string, raw: Record<string, unknown>): string[] {
  const out: string[] = [];
  const sku = extractSkuFromRaw(raw);
  if (sku) out.push(sku);
  const alt = extractAlternateName(raw, canonical);
  if (alt && !out.some((o) => normalizeKey(o) === normalizeKey(alt))) out.push(alt);
  return out;
}

/**
 * Merge existing aliases with a newly validated set (deduped, order preserved).
 * Never removes pre-existing aliases; only appends new valid identity aliases.
 */
export function mergeAliases(existing: string[] | null | undefined, newly: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const a of existing || []) {
    const s = (a || "").trim();
    if (!s) continue;
    const key = normalizeKey(s);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  for (const a of newly || []) {
    const s = (a || "").trim();
    if (!s) continue;
    const key = normalizeKey(s);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}
