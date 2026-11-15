import { Request, Response } from "express";
import { PrismaClient } from "@prisma/client";
import { v4 as uuid } from "uuid";
import { requestIdOf } from "../middlewares/async-handler";
import { extractSpreadsheet } from "../../services/spreadsheet-extract.service";
import { processPdfForInventory, parseImageItemsFromText } from "../../services/pdf-inventory.service";
import { detectDocumentText } from "../../lib/gcv";
import { upload as s3Upload } from "../../lib/s3";
import {
  validateUpload,
  getExtension,
  detectMime,
  type UploadFileResult,
} from "../../services/upload-validation.service";
import {
  createBatch,
  getBatch,
  listBatchesForTenant,
  updateBatch,
  deleteBatch,
  BatchItem,
} from "../../services/batch-storage.service";
import { suggestForBatchItems, learnFromItem, getLearnedMatch } from "../../services/learning.service";
import {
  mapSemanticFields,
  generateProductAliases,
  type FieldMappingResult,
} from "../../services/field-mapping.service";
import {
  findExactInventoryMatch,
  searchTopCandidates,
} from "../../repositories/inventory.repository";
import { normalizeProductText } from "../../utils/product-normalize";
import { UPLOAD_LIMITS, humanFileSize } from "../../config/upload-limits";
import { logger } from "../../utils/logger";
import {
  approveBatchRows,
  extractValidatedQuantity,
  ApproveTransactionAbortedError,
  type ApproveRowInput,
  type ApproveRowResult,
} from "../../services/inventory-batch-approve.service";

const prisma = new PrismaClient();

/**
 * Insert or update a per-file result by fileName, so each file has exactly one
 * entry in the response (never an "ok" plus a duplicate "error" for the same
 * file). The full file list must be kept in sync across validation and the
 * processing phase without duplicates.
 */
function upsertFileResult(
  list: UploadFileResult[],
  entry: UploadFileResult
): void {
  const idx = list.findIndex((r) => r.fileName === entry.fileName);
  if (idx >= 0) {
    list[idx] = entry;
  } else {
    list.push(entry);
  }
}

/**
 * Run an async mapper over `items` with at most `limit` concurrent executions.
 * Preserves input order in the output array. Rejected mappers reject the call,
 * so callers should wrap the mapper in try/catch like the sequential path did.
 */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  mapper: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await mapper(items[index]);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

/**
 * Structured success logger for approve flows.
 * Records the request id, batch id, row ids, product ids, counter and outcome so
 * the operation can be audited end-to-end from a single line.
 */
function logApproveSuccess(opts: {
  requestId: string;
  endpoint: string;
  batchId: string;
  approved: ApproveRowResult[];
  rowErrors: { itemId: string; error: string }[];
  batchStatus: string;
}) {
  const productIds = [...new Set(opts.approved.map((a) => a.inventoryId))];
  logger.info(
    `approve[ok] ${opts.endpoint} req=${opts.requestId} batch=${opts.batchId} ` +
      `committed=true approved=${opts.approved.length} ` +
      `rowIds=[${opts.approved.map((a) => a.itemId).join(",")}] ` +
      `productIds=[${productIds.join(",")}] ` +
      `errors=${opts.rowErrors.length} batchStatus=${opts.batchStatus}`
  );
}

/**
 * Always send the post-commit success payload. Once the DB transaction has
 * committed, the caller MUST signal success to the client no matter what else
 * goes wrong afterwards (Redis batch-state sync, learning, serialization).
 * A failure in this path is logged and the response falls back to a minimal
 * structured `committed: true` payload so the UI can never show a false failure.
 */
function sendCommittedSuccess(
  req: Request,
  res: Response,
  payload: Record<string, unknown>
): void {
  try {
    res.json(payload);
  } catch (sendErr: any) {
    logger.error(
      `approve[post-commit send failure] req=${requestIdOf(req)}: ${sendErr?.message}; ` +
        `inventory IS committed; returning minimal committed response`
    );
    if (!res.headersSent) {
      res.status(200).json({
        ok: true,
        committed: true,
        transaction: "committed",
        approvedCount: payload.approvedCount,
        requestId: requestIdOf(req),
      });
    }
  }
}
function isExcelExtension(ext: string): boolean {
  return [".xlsx", ".xls"].includes(ext);
}

function isCsvExtension(ext: string): boolean {
  return ext === ".csv";
}

function isPdfExtension(ext: string): boolean {
  return ext === ".pdf";
}

function isImageExtension(ext: string): boolean {
  return [".jpg", ".jpeg", ".png", ".webp"].includes(ext);
}

/**
 * POST /api/inventory-batch/upload
 * Multi-file upload handler. Validates the upload ATOMICALLY first: every file's
 * type/size plus the cumulative size must pass before any batch is created. If
 * any file is invalid or fails to process, the request returns a structured
 * per-file error and NO batch (database/Redis) record is created — so a partial
 * upload can never masquerade as a complete one. On success, creates a batch in
 * Redis with the extracted items.
 */
export async function uploadBatch(req: Request, res: Response): Promise<void> {
  const tenantId = req.tenantId!;
  const files = (req.files as Express.Multer.File[]) || [];

  // ---- Atomic up-front validation (type, per-file size, count, total size).
  // If ANY file is invalid the whole request is rejected below and NO batch
  // record is created, so a failed upload can never leave a partial batch. ----
  const validation = validateUpload(files);
  let fileResults: UploadFileResult[] = validation.fileResults;
  const totalBytes = validation.totalBytes;
  let validationFailed = !validation.ok;

  if (validation.code === "NO_FILES") {
    res.status(400).json({
      ok: false,
      error: "No files provided",
      code: "NO_FILES",
      status: 400,
      recovery: "Select at least one inventory file and try again.",
      files: [],
    });
    return;
  }

  if (validation.code === "TOO_MANY_FILES") {
    res.status(413).json({
      ok: false,
      error: fileResults[0]?.error || "Too many files",
      code: "TOO_MANY_FILES",
      status: 413,
      limit: UPLOAD_LIMITS.maxFiles,
      files: fileResults,
    });
    return;
  }

  if (validation.code === "TOTAL_TOO_LARGE") {
    res.status(413).json({
      ok: false,
      error: fileResults[fileResults.length - 1]?.error || "Total upload size exceeds limit",
      code: "TOTAL_TOO_LARGE",
      status: 413,
      totalBytes,
      limit: UPLOAD_LIMITS.maxTotalSizeBytes,
      files: fileResults,
    });
    return;
  }

  if (validationFailed) {
    const reasons = fileResults
      .filter((f) => f.status === "error")
      .map((f) => `${f.fileName}:${f.code || "INVALID"}`)
      .join(",");
    logger.warn(
      `upload[rejected] req=${requestIdOf(req)} files=${files.length} total=${humanFileSize(totalBytes)} ` +
        `reasons=${reasons || "unknown"}`
    );
    res.status(400).json({
      ok: false,
      error: "One or more files could not be accepted",
      code: "UPLOAD_VALIDATION_FAILED",
      status: 400,
      fileCount: files.length,
      totalBytes,
      maxFiles: UPLOAD_LIMITS.maxFiles,
      maxFileSizeBytes: UPLOAD_LIMITS.maxFileSizeBytes,
      maxTotalSizeBytes: UPLOAD_LIMITS.maxTotalSizeBytes,
      recovery: "Remove or fix the affected file(s) and try again. No batch was created.",
      files: fileResults,
    });
    return;
  }

  // ---- Phase C: process every file (S3 + extraction). Atomic: if any file
  // errors here, report per-file and do NOT create a batch. ----
  const uploadedFiles: Array<{ fileName: string; s3Key: string }> = [];
  const allItems: Omit<BatchItem, "id" | "status">[] = [];
  const pdfDebugByFile: Record<string, unknown> = {};
  const quotaExhaustedFiles: string[] = [];

  for (const file of files) {
    const ext = getExtension(file.originalname);
    const mime = detectMime(file.buffer, ext);
    const fileName = file.originalname;
    const itemsBefore = allItems.length;

    const fail = (code: string, error: string) => {
      validationFailed = true;
      upsertFileResult(fileResults, {
        fileName,
        size: file.size || 0,
        status: "error",
        code,
        error,
      });
    };

    try {
      // Upload to S3
      const date = new Date().toISOString().split("T")[0];
      const s3Key = `tenants/${tenantId}/uploads/inventory/${date}/${uuid()}${ext}`;
      await s3Upload(s3Key, file.buffer, mime);
      uploadedFiles.push({ fileName, s3Key });

      if (isExcelExtension(ext) || isCsvExtension(ext)) {
        const extraction = await extractSpreadsheet(fileName, file.buffer);
        for (const sheet of extraction.sheets) {
          for (const row of sheet.rows) {
            allItems.push({
              fileName,
              sheetName: sheet.sheetName,
              rowNumber: row.rowNumber,
              raw: row.raw as Record<string, unknown>,
              extractionType: "spreadsheet",
            });
          }
        }
      } else if (isPdfExtension(ext)) {
        const { items: pdfItems, debug: pdfDebug } = await processPdfForInventory(file.buffer, fileName);

        if (pdfDebug.quotaExhausted) {
          quotaExhaustedFiles.push(fileName);
          upsertFileResult(fileResults, {
            fileName,
            size: file.size || 0,
            status: "quota_exhausted",
            code: "GOOGLE_QUOTA_EXHAUSTED",
            error: "OCR/AI quota is exhausted for this file. Check your OpenRouter credits or try again after the quota resets.",
            itemsExtracted: 0,
          });
        } else if (pdfItems.length > 0) {
          for (const it of pdfItems) {
            allItems.push({
              fileName,
              sheetName: null,
              rowNumber: it.pageNumber,
              raw: {
                text: it.text,
                pageNumber: it.pageNumber,
                rowInPage: it.rowInPage,
                itemCode: it.itemCode,
                sku: it.itemCode,
                productName: it.description,
                name: it.description,
                description: it.description,
                quantity: it.quantity,
                rate: it.rate,
                unit: it.unit,
                totalAmount: it.total,
                extractionType: "pdf",
                extractedBy: "llm",
                source: it.source,
              },
              extractionType: "pdf",
            });
          }
        } else if (pdfDebug.pages.some((p) => (p.nativeText || p.ocrText || "").trim().length > 0)) {
          // Recovered content found but no product rows parsed — keep one item so
          // recovered text is never silently dropped and the user can see it.
          const first = pdfDebug.pages.find((p) => (p.nativeText || p.ocrText || "").trim().length > 0);
          const recovered = (first?.nativeText || first?.ocrText || "").trim();
          allItems.push({
            fileName,
            sheetName: null,
            rowNumber: first?.pageNumber ?? 1,
            raw: {
              text: recovered,
              pageNumber: first?.pageNumber ?? 1,
              rowInPage: 1,
              productName: recovered,
              name: recovered,
              extractionType: "pdf",
              extractedBy: "llm",
              source: first?.routedTo ?? "none",
            },
            extractionType: "pdf",
          });
        }

        pdfDebugByFile[fileName] = pdfDebug;
      } else if (isImageExtension(ext)) {
        try {
          const ocrResult = await detectDocumentText(file.buffer);
          const fullText = (ocrResult.fullText || "").trim();
          // Split the whole-slip transcription into per-product review rows so
          // each product can be edited, mapped, and approved individually.
          // Falls back to the single whole-text item when there is nothing to
          // split (empty text) or the parse call fails — never drop the upload.
          let split: Array<{
            description: string; quantity: number | null; unit: string | null;
            rate: number | null; itemCode: string | null; text: string;
          }> = [];
          if (fullText) {
            try {
              const parsed = await parseImageItemsFromText(fullText);
              split = parsed.items;
            } catch (parseErr: any) {
              logger.warn(`Image item split failed for ${fileName}, keeping whole-text item: ${parseErr?.message || parseErr}`);
            }
          }
          if (split.length > 0) {
            let rowNumber = 0;
            for (const it of split) {
              rowNumber++;
              allItems.push({
                fileName,
                sheetName: null,
                rowNumber,
                raw: {
                  text: it.text,
                  productName: it.description,
                  name: it.description,
                  description: it.description,
                  quantity: it.quantity,
                  unit: it.unit,
                  rate: it.rate,
                  sku: it.itemCode,
                  itemCode: it.itemCode,
                  confidence: ocrResult.averageConfidence,
                  ocrStatus: "success",
                  extractionType: "image_ocr",
                  source: "ocr",
                },
                extractionType: "image_ocr",
              });
            }
          } else {
            allItems.push({
              fileName,
              sheetName: null,
              rowNumber: 1,
              raw: {
                text: ocrResult.fullText || null,
                confidence: ocrResult.averageConfidence,
                ocrStatus: ocrResult.fullText ? "success" : "empty",
              },
              extractionType: "image_ocr",
            });
          }
        } catch (ocrErr: any) {
          allItems.push({
            fileName,
            sheetName: null,
            rowNumber: 1,
            raw: {
              text: null,
              confidence: 0,
              ocrStatus: "failed",
              error: ocrErr?.message || "OCR failed",
            },
            extractionType: "image_ocr",
          });
        }
      }

      // Only set "ok" status if not already marked as quota_exhausted
      const existingResult = fileResults.find((r) => r.fileName === fileName);
      if (!existingResult || existingResult.status !== "quota_exhausted") {
        upsertFileResult(fileResults, {
          fileName,
          size: file.size || 0,
          status: "ok",
          itemsExtracted: allItems.length - itemsBefore,
        });
      }
    } catch (err: any) {
      // A processing/S3 failure for this file fails the whole (atomic) upload;
      // the per-file reason is recorded and surfaced, never hidden.
      fail("PROCESSING_FAILED", err?.message || "Failed to process file");
      logger.error(`upload[file-failed] req=${requestIdOf(req)} file=${fileName}: ${err?.message || err}`);
      if (uploadedFiles.length > 0 && uploadedFiles[uploadedFiles.length - 1]?.fileName === fileName) {
        uploadedFiles.pop();
      }
    }
  }

  if (validationFailed) {
    logger.warn(
      `upload[aborted] req=${requestIdOf(req)} files=${files.length} — batch NOT created due to processing error(s)`
    );
    res.status(400).json({
      ok: false,
      error: "One or more files could not be processed",
      code: "UPLOAD_PROCESSING_FAILED",
      status: 400,
      fileCount: files.length,
      totalBytes,
      recovery: "No batch was created. Fix or remove the affected file(s) and try again.",
      files: fileResults,
    });
    return;
  }

  // If ALL files had quota exhausted, return a clear error instead of creating an empty batch
  if (quotaExhaustedFiles.length > 0 && allItems.length === 0) {
    logger.warn(
      `upload[quota-aborted] req=${requestIdOf(req)} files=${quotaExhaustedFiles.join(",")} — batch NOT created due to Gemini quota exhaustion`
    );
    res.status(400).json({
      ok: false,
      error: "Google OCR/AI quota is exhausted. Use another API key, upgrade the Gemini plan, or try again after the quota resets.",
      code: "GOOGLE_QUOTA_EXHAUSTED",
      status: 400,
      fileCount: files.length,
      totalBytes,
      quotaExhaustedFiles,
      recovery: "No batch was created. The Gemini API free-tier daily quota (500 requests/model) has been exceeded.",
      files: fileResults,
    });
    return;
  }

  // All files validated and processed — create the batch atomically.
  const batch = await createBatch(tenantId, uploadedFiles, allItems);

  const response: Record<string, unknown> = {
    ok: true,
    batchId: batch.batchId,
    status: batch.status,
    fileCount: uploadedFiles.length,
    itemCount: batch.itemCount,
    items: batch.items,
    files: fileResults,
    pdfDebug: Object.keys(pdfDebugByFile).length > 0 ? pdfDebugByFile : undefined,
  };

  // Include quota warning when some files had quota exhaustion but others succeeded
  if (quotaExhaustedFiles.length > 0) {
    response.quotaWarning = "Google OCR/AI quota is exhausted for some files. Use another API key, upgrade the Gemini plan, or try again after the quota resets.";
    response.quotaExhaustedFiles = quotaExhaustedFiles;
  }

  res.json(response);
}

/**
 * GET /api/inventory-batch/list
 * List all batches for the tenant.
 */
export async function listBatches(req: Request, res: Response): Promise<void> {
  const tenantId = req.tenantId!;
  const batches = await listBatchesForTenant(tenantId);
  res.json({ ok: true, batches });
}

/**
 * GET /api/inventory-batch/:batchId
 * Get a single batch with its items.
 */
export async function getBatchDetails(req: Request, res: Response): Promise<void> {
  const tenantId = req.tenantId!;
  const { batchId } = req.params;

  const batch = await getBatch(batchId);
  if (!batch || batch.tenantId !== tenantId) {
    res.status(404).json({ error: "Batch not found" });
    return;
  }

  res.json({ ok: true, batch });
}

/**
 * POST /api/inventory-batch/suggest
 * Look up learned mapping suggestions for extracted item names.
 * Returns one suggestion per input item (order preserved).
 */
export async function suggestBatchItems(req: Request, res: Response): Promise<void> {
  const { items } = req.body as {
    items: Array<{ extractedName: string; rawText?: string | null }>;
  };

  if (!items || !Array.isArray(items) || items.length === 0) {
    res.status(400).json({ error: "items array is required" });
    return;
  }

  const suggestions = await suggestForBatchItems(items);
  res.json({ ok: true, suggestions });
}

/**
 * POST /api/inventory-batch/map-fields
 * Use the LLM to semantically interpret raw extracted fields and map them
 * to standard inventory fields (productName, quantity, unit, rate, sku, category).
 * Falls back to heuristic extraction if LLM fails.
 *
 * Items are mapped PER SOURCE FILE: each file's rows are sent to the LLM in its
 * own independent call, then the per-file results are merged keyed by the stable
 * item UUID. This guarantees one file's LLM response can never overwrite or
 * cross-assign rows belonging to another file in a mixed upload (the fail mode
 * of a single combined call). A single-file request becomes one group => one
 * call, so single-file behaviour is unchanged.
 */
export async function mapFields(req: Request, res: Response): Promise<void> {
  const tenantId = req.tenantId!;
  const { items } = req.body as {
    items: Array<{ id: string; fileName?: string | null; raw: Record<string, unknown> }>;
  };

  if (!items || !Array.isArray(items) || items.length === 0) {
    res.status(400).json({ error: "items array is required" });
    return;
  }

  // Enrich each item with similar, already-known inventory product context (name + category)
  // so the LLM mapping layer can reuse categories from similar existing products.
  // Similar-product lookup is item-scoped (independent of file), so it is safe to
  // resolve here once before splitting into per-file mapping groups.
  const enriched = await Promise.all(
    items.map(async (item) => {
      const name = extractNameFromRaw(item.raw) || "";
      const query = normalizeProductText(name);
      let similar: Array<{ name: string; category: string | null }> = [];
      if (query) {
        const exact = await findExactInventoryMatch(query, tenantId);
        if (exact) {
          similar.push({ name: exact.name, category: exact.category });
        }
        const candidates = await searchTopCandidates(query, undefined, 5, tenantId);
        for (const c of candidates) {
          if (!similar.find((s) => s.name === c.name)) {
            similar.push({ name: c.name, category: c.category });
          }
        }
      }
      return {
        id: item.id,
        raw: item.raw,
        fileName: item.fileName ?? null,
        similarProducts: similar,
      };
    })
  );

  // Group the enriched items by their original source FILE. Each group is mapped
  // by its own `mapSemanticFields` call so the LLM only ever sees one file's rows
  // at a time and results are keyed by the unique UUID (never array position).
  // A genuinely single-file upload collapses to a single group == a single call,
  // preserving existing single-file behaviour exactly.
  const byFile = new Map<string, Array<typeof enriched[number]>>();
  for (const e of enriched) {
    const key = e.fileName ?? "(no file)";
    const group = byFile.get(key);
    if (group) {
      group.push(e);
    } else {
      byFile.set(key, [e]);
    }
  }

  // Merge the per-file mapping results. Because every result is keyed by a unique
  // UUID and each file's call is independent, no file can overwrite another's rows.
  const mappings: Record<string, FieldMappingResult> = {};
  let anyQuotaExhausted = false;
  for (const group of byFile.values()) {
    const { mappings: fileMappings, quotaExhausted } = await mapSemanticFields(group);
    Object.assign(mappings, fileMappings);
    if (quotaExhausted) anyQuotaExhausted = true;
  }

  const response: Record<string, unknown> = { ok: true, mappings };
  if (anyQuotaExhausted) {
    response.quotaWarning = "AI quota is exhausted for field mapping. Mappings were generated using fallback rules. Check your OpenRouter credits or try again after the quota resets.";
  }
  res.json(response);
}

function extractNameFromRaw(raw: Record<string, unknown>): string | null {
  if (!raw) return null;
  const keys = ["productName", "name", "itemName", "description", "product", "item"];
  for (const k of keys) {
    if (raw[k] != null && String(raw[k]).trim()) return String(raw[k]).trim();
  }
  for (const [k, v] of Object.entries(raw)) {
    const nk = k.toLowerCase().replace(/[\s_-]+/g, "");
    if (nk.includes("name") || nk.includes("description") || nk.includes("product") || nk.includes("item")) {
      if (v != null && String(v).trim()) return String(v).trim();
    }
  }
  return null;
}

/**
 * BOM/case-tolerant raw field lookup. Spreadsheet headers arrive verbatim
 * ("Product Name", "Qty", "RATE", ...) while PDF/LLM rows use lowercase keys —
 * this matches both spellings so every approve flow works for every source.
 */
function rawField(raw: Record<string, unknown> | null | undefined, ...names: string[]): unknown {
  if (!raw) return undefined;
  const norm = (s: string) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");
  const want = new Set(names.map(norm));
  for (const [k, v] of Object.entries(raw)) {
    if (want.has(norm(k))) return v;
  }
  return undefined;
}

/**
 * POST /api/inventory-batch/lookup
 * Look up existing inventory matches for extracted product names.
 * Returns exact matches, similar candidates, or "no match" per item.
 */
export async function lookupInventoryItems(req: Request, res: Response): Promise<void> {
  const tenantId = req.tenantId!;
  const { items } = req.body as {
    items: Array<{ name?: string | null; sku?: string | null; unit?: string | null }>;
  };

  if (!items || !Array.isArray(items) || items.length === 0) {
    res.status(400).json({ error: "items array is required" });
    return;
  }

  const results = await Promise.all(
    items.map(async (item) => {
      const nameQuery = normalizeProductText(item.name || "");
      const skuQuery = normalizeProductText(item.sku || "");

      // 0. Prefer exact SKU / product-code match when a SKU is available
      if (skuQuery) {
        const skuExact = await findExactInventoryMatch(skuQuery, tenantId);
        if (skuExact) {
          return {
            name: item.name || item.sku,
            match: {
              id: skuExact.id,
              name: skuExact.name,
              unit: skuExact.unit,
              rate: skuExact.rate,
              score: 1,
              isExact: true,
              skuMatch: true,
            },
            candidates: [],
          };
        }
      }

      // 1. Exact match (normalized product name or alias)
      if (nameQuery) {
        const exact = await findExactInventoryMatch(nameQuery, tenantId);
        if (exact) {
          return {
            name: item.name,
            match: {
              id: exact.id,
              name: exact.name,
              unit: exact.unit,
              rate: exact.rate,
              score: 1,
              isExact: true,
            },
            candidates: [],
          };
        }

        // 2. Confirmed learned mapping from a prior review / confirmation
        const learned = await getLearnedMatch(item.name || "", item.sku || "");
        if (learned) {
          return {
            name: item.name,
            match: {
              id: learned.inventoryId,
              name: learned.name,
              unit: learned.unit,
              rate: learned.rate,
              score: 0.98,
              isExact: true,
              learned: true,
              hitCount: learned.hitCount,
            },
            candidates: [],
          };
        }

        // 3. Fuzzy similar candidates
        const candidates = await searchTopCandidates(nameQuery, item.unit, 5, tenantId);
        const filtered = candidates.filter((c) => c.score >= 0.3);
        if (filtered.length > 0) {
          return {
            name: item.name,
            match: null,
            candidates: filtered.map((c) => ({
              id: c.id,
              name: c.name,
              unit: c.unit,
              rate: c.rate,
              score: c.score,
            })),
          };
        }
      }

      return { name: item.name || item.sku || "", match: null, candidates: [] };
    })
  );

  res.json({ ok: true, results });
}

/**
 * PUT /api/inventory-batch/items/:itemId/approve
 * Approve a single upload item and create an Inventory record.
 * Accepts optional `fields` map with the user's edited values for all extracted columns.
 * Accepts optional `inventoryId` to link to an existing inventory product instead of creating a new one.
 */
export async function approveItem(req: Request, res: Response): Promise<void> {
  const tenantId = req.tenantId!;
  const { itemId } = req.params;
  const { batchId, name, unit, category, currentRate, fields, inventoryId: linkInventoryId } = req.body;

  if (!batchId) {
    res.status(400).json({ error: "batchId is required" });
    return;
  }

  const batch = await getBatch(batchId);
  if (!batch || batch.tenantId !== tenantId) {
    res.status(404).json({ error: "Batch not found" });
    return;
  }

  const item = batch.items.find((i) => i.id === itemId);
  if (!item || item.status !== "pending") {
    res.status(404).json({ error: "Item not found or already reviewed" });
    return;
  }

  // Merge: explicit scalar fields override, then full fields map, then raw fallbacks
  const raw = item.raw || {};
  const merged: Record<string, unknown> = { ...raw, ...(fields || {}) };

  // Resolve name from priority: explicit name > merged fields > raw fallbacks
  const finalName = name
    || String(rawField(merged, "name", "productName", "product_name", "product", "item", "description") ?? rawField(raw, "name", "productName", "product_name", "product", "item", "description") ?? `Item from ${item.fileName}`);
  const finalUnit = unit || String(rawField(merged, "unit") ?? rawField(raw, "unit") ?? "");
  const finalCategory = category || String(rawField(merged, "category") ?? rawField(raw, "category") ?? "") || null;
  const finalRateStr = String(rawField(merged, "rate", "price", "cost", "mrp", "amount") ?? rawField(raw, "rate", "price", "cost", "mrp", "amount") ?? "0");
  const finalRate = currentRate || parseFloat(finalRateStr) || null;

  // Generate clean, product-identity-only aliases via the designated LLM layer.
  // generateProductAliases passes ONLY identity fields (SKU/code/model/brand/name)
  // and never stores the full raw row.
  let generatedAliases: string[] = [];
  try {
    generatedAliases = await generateProductAliases(finalName, merged || raw);
  } catch (e: any) {
    logger.warn(`Alias generation skipped for "${finalName}": ${e?.message}`);
  }

  const row: ApproveRowInput = {
    batchId,
    item,
    merged,
    finalName,
    finalUnit,
    finalCategory,
    finalRate,
    finalStock: extractValidatedQuantity(merged),
    linkInventoryId,
    generatedAliases,
  };

  let output: Awaited<ReturnType<typeof approveBatchRows>>;
  try {
    output = await prisma.$transaction(async (tx) => approveBatchRows(tx, tenantId, [row]));
  } catch (e: any) {
    output = {
      committed: false,
      approved: [],
      rowErrors: e instanceof ApproveTransactionAbortedError ? e.rowErrors : [],
    };
    const status = e instanceof ApproveTransactionAbortedError ? 422 : 500;
    logger.error(
      `approve[rollback] approveItem req=${requestIdOf(req)} item=${itemId} batch=${batchId} ` +
        `committed=false status=${status} error="${e?.message}"`
    );
    res.status(status).json({
      ok: false,
      batchId,
      committed: false,
      transaction: "rolled_back",
      requestId: requestIdOf(req),
      error: e?.message || "Failed to add item to inventory",
      errors: output.rowErrors.length > 0 ? output.rowErrors : undefined,
    });
    return;
  }

  const result = output.approved[0];

  // Update item status
  item.status = "approved";
  item.approvedAt = new Date().toISOString();
  item.resolved = result.resolved;
  batch.approvedCount = batch.items.filter((i) => i.status === "approved").length;

  // Check if all items are reviewed
  const allReviewed = batch.items.every((i) => i.status !== "pending");
  if (allReviewed) {
    batch.status = "completed";
  } else {
    batch.status = "reviewing";
  }

  try {
    await updateBatch(batch);
  } catch (redisErr: any) {
    logger.error(
      `approve[redis-sync] approveItem req=${requestIdOf(req)} item=${itemId} batch=${batchId} ` +
        `committed=true updateBatch failed: ${redisErr?.message}`
    );
  }

  // Fire-and-forget learning (non-blocking).
  const rawText = item.extractionType === "image_ocr" && typeof item.raw?.text === "string"
    ? item.raw.text
    : undefined;
  learnFromItem({
    productName: result.resolved.name,
    rawText,
    inventoryId: result.inventoryId,
    source: "MANUAL_EDIT",
  }).catch((e) => logger.error(`Learning failed for "${result.resolved.name}": ${e?.message}`));

  logApproveSuccess({
    requestId: requestIdOf(req),
    endpoint: "approveItem",
    batchId,
    approved: output.approved,
    rowErrors: output.rowErrors,
    batchStatus: batch.status,
  });

  sendCommittedSuccess(req, res, {
    ok: true,
    committed: true,
    transaction: "committed",
    requestId: requestIdOf(req),
    batchId,
    item: { id: item.id, status: item.status },
    inventoryId: result.inventoryId,
    linkedToExisting: result.linkedToExisting,
    errors: output.rowErrors.length > 0 ? output.rowErrors : undefined,
  });
}

/**
 * PUT /api/inventory-batch/items/:itemId/reject
 * Reject a single upload item.
 */
export async function rejectItem(req: Request, res: Response): Promise<void> {
  const tenantId = req.tenantId!;
  const { itemId } = req.params;
  const { batchId } = req.body;

  if (!batchId) {
    res.status(400).json({ error: "batchId is required" });
    return;
  }

  const batch = await getBatch(batchId);
  if (!batch || batch.tenantId !== tenantId) {
    res.status(404).json({ error: "Batch not found" });
    return;
  }

  const item = batch.items.find((i) => i.id === itemId);
  if (!item || item.status !== "pending") {
    res.status(404).json({ error: "Item not found or already reviewed" });
    return;
  }

  // Update item status
  item.status = "rejected";
  batch.rejectedCount++;

  // Check if all items are reviewed
  const allReviewed = batch.items.every((i) => i.status !== "pending");
  if (allReviewed) {
    batch.status = "completed";
  } else {
    batch.status = "reviewing";
  }

  await updateBatch(batch);

  res.json({
    ok: true,
    item: { id: item.id, status: item.status },
  });
}

/**
 * POST /api/inventory-batch/:batchId/approve-all
 * Bulk approve all pending items in a batch.
 */
export async function approveAllItems(req: Request, res: Response): Promise<void> {
  const tenantId = req.tenantId!;
  const { batchId } = req.params;

  let batch: Awaited<ReturnType<typeof getBatch>>;
  try {
    batch = await getBatch(batchId);
  } catch (redisErr: any) {
    logger.error(`approveAllItems getBatch failed: ${redisErr?.message}`);
    res.status(503).json({ error: "Service temporarily unavailable — please try again in a moment" });
    return;
  }
  if (!batch || batch.tenantId !== tenantId) {
    res.status(404).json({ error: "Batch not found" });
    return;
  }

  // Generate clean, product-identity-only aliases via the LLM, PARALLELIZED
  // (bounded) so a large batch doesn't serialize into one long call chain.
  const aliasMap = new Map<string, string[]>(await mapWithConcurrency(batch.items, 5, async (item) => {
    const finalName = String(rawField(item.raw, "name", "productName", "product_name", "product", "item", "description") ?? `Item from ${item.fileName}`);
    try {
      const aliases = await generateProductAliases(finalName, item.raw || {});
      return [item.id, aliases] as const;
    } catch (e: any) {
      logger.warn(`Alias generation skipped for "${finalName}": ${e?.message}`);
      return [item.id, []] as const;
    }
  }));

  const rows: ApproveRowInput[] = batch.items.map((item) => {
    const raw = item.raw || {};
    const merged: Record<string, unknown> = { ...raw };
    const finalName = String(rawField(merged, "name", "productName", "product_name", "product", "item", "description") ?? rawField(raw, "name", "productName", "product_name", "product", "item", "description") ?? `Item from ${item.fileName}`);
    return {
      batchId,
      item,
      merged,
      finalName,
      finalUnit: String(rawField(merged, "unit") ?? rawField(raw, "unit") ?? ""),
      finalCategory: String(rawField(merged, "category") ?? rawField(raw, "category") ?? "") || null,
      finalRate: parseFloat(String(rawField(merged, "rate", "price", "cost", "mrp", "amount") ?? rawField(raw, "rate", "price", "cost", "mrp", "amount") ?? "0")) || null,
      finalStock: extractValidatedQuantity(merged),
      linkInventoryId: null,
      generatedAliases: aliasMap.get(item.id) ?? [],
    };
  });

  let output: Awaited<ReturnType<typeof approveBatchRows>>;
  try {
    output = await prisma.$transaction(async (tx) => approveBatchRows(tx, tenantId, rows));
  } catch (e: any) {
    output = {
      committed: false,
      approved: [],
      rowErrors: e instanceof ApproveTransactionAbortedError ? e.rowErrors : [],
    };
    const msg = e?.message || "Failed to add items to inventory";
    const status = e instanceof ApproveTransactionAbortedError ? 422 : 500;
    logger.error(
      `approve[rollback] approveAllItems req=${requestIdOf(req)} batch=${batchId} ` +
        `committed=false status=${status} error="${msg}" rowErrors=${output.rowErrors.length}`
    );
    res.status(status).json({
      ok: false,
      batchId,
      committed: false,
      transaction: "rolled_back",
      requestId: requestIdOf(req),
      error: msg,
      errors: output.rowErrors.length > 0 ? output.rowErrors : undefined,
    });
    return;
  }

  for (const result of output.approved) {
    const item = batch.items.find((i) => i.id === result.itemId);
    if (!item) continue;
    item.status = "approved";
    item.approvedAt = new Date().toISOString();
    item.resolved = result.resolved;
  }

  const allReviewed = batch.items.every((i) => i.status !== "pending");
  batch.status = allReviewed ? "completed" : "reviewing";
  try {
    await updateBatch(batch);
  } catch (redisErr: any) {
    logger.error(
      `approve[redis-sync] approveAllItems req=${requestIdOf(req)} batch=${batchId} ` +
        `committed=true updateBatch failed: ${redisErr?.message}`
    );
  }

  for (const result of output.approved) {
    const p = rows.find((r) => r.item.id === result.itemId);
    if (!p) continue;
    const stored = result.resolved;
    const rawText = p.item.extractionType === "image_ocr" && typeof p.item.raw?.text === "string"
      ? p.item.raw.text
      : undefined;
    learnFromItem({
      productName: stored.name,
      rawText,
      inventoryId: result.inventoryId,
      source: "MANUAL_EDIT",
    }).catch((le) =>
      logger.error(`Learning failed for "${stored.name}": ${le?.message}`)
    );
  }

  logApproveSuccess({
    requestId: requestIdOf(req),
    endpoint: "approveAllItems",
    batchId,
    approved: output.approved,
    rowErrors: output.rowErrors,
    batchStatus: batch.status,
  });

  sendCommittedSuccess(req, res, {
    ok: true,
    batchId,
    committed: true,
    transaction: "committed",
    requestId: requestIdOf(req),
    approvedCount: output.approved.length,
    status: batch.status,
    errors: output.rowErrors.length > 0 ? output.rowErrors : undefined,
  });
}

/**
 * POST /api/inventory-batch/:batchId/approve-selected
 * Bulk approve selected items with per-item edited fields.
 * Body: { items: Array<{ itemId: string; fields: Record<string, string> }> }
 */
export async function approveSelected(req: Request, res: Response): Promise<void> {
  const tenantId = req.tenantId!;
  const { batchId } = req.params;
  const { items: selectedItems } = req.body as {
    items: Array<{ itemId: string; fields: Record<string, string>; inventoryId?: string | null }>;
  };

  if (!selectedItems || !Array.isArray(selectedItems) || selectedItems.length === 0) {
    res.status(400).json({ error: "items array is required" });
    return;
  }

  let batch: Awaited<ReturnType<typeof getBatch>>;
  try {
    batch = await getBatch(batchId);
  } catch (redisErr: any) {
    logger.error(`approveSelected getBatch failed: ${redisErr?.message}`);
    res.status(503).json({ error: "Service temporarily unavailable — please try again in a moment" });
    return;
  }
  if (!batch || batch.tenantId !== tenantId) {
    res.status(404).json({ error: "Batch not found" });
    return;
  }

  // Resolve the pending items actually selected, in input order. Duplicate itemId
  // entries and already-reviewed items are filtered out here (never re-processed).
  const toProcess: ApproveRowInput[] = [];
  const skipped: Array<{ itemId: string; reason: string }> = [];
  const seenItemIds = new Set<string>();

  for (const { itemId, fields, inventoryId } of selectedItems) {
    if (seenItemIds.has(itemId)) {
      skipped.push({ itemId, reason: "Duplicate itemId in request" });
      continue;
    }
    seenItemIds.add(itemId);
    const item = batch.items.find((i) => i.id === itemId);
    if (!item || item.status !== "pending") {
      skipped.push({ itemId, reason: "Item not found or already reviewed" });
      continue;
    }
    const raw = item.raw || {};
    const merged: Record<string, unknown> = { ...raw, ...(fields || {}) };
    const finalName = String(
      rawField(merged, "name", "productName", "product_name", "product", "item", "description") ?? rawField(raw, "name", "productName", "product_name", "product", "item", "description") ?? `Item from ${item.fileName}`
    );
    toProcess.push({
      batchId,
      item,
      merged,
      finalName,
      finalUnit: String(rawField(merged, "unit") ?? rawField(raw, "unit") ?? ""),
      finalCategory: String(rawField(merged, "category") ?? rawField(raw, "category") ?? "") || null,
      finalRate: parseFloat(String(rawField(merged, "rate", "price", "cost", "mrp", "amount") ?? rawField(raw, "rate", "price", "cost", "mrp", "amount") ?? "0")) || null,
      finalStock: extractValidatedQuantity(merged),
      linkInventoryId: inventoryId,
      generatedAliases: [],
    });
  }

  // Phase 1 (parallel, bounded): for GENUINELY NEW products only, derive clean
  // product-identity aliases via the LLM. We SKIP the LLM call for linked items
  // (explicit match to an existing product) and exact same-name matches, since
  // those products already have established aliases — this keeps repeat uploads /
  // large batches fast and avoids false client timeouts. generateProductAliases
  // passes ONLY identity fields (SKU/code/model/brand/name), never the raw row.
  const aliasCache = new Map<string, string[]>();
  const newProductTasks: Array<{ itemId: string; finalName: string; merged: Record<string, unknown> }> = [];

  for (const p of toProcess) {
    if (p.linkInventoryId) {
      aliasCache.set(p.item.id, []);
      continue;
    }
    const sameNameItem = await prisma.inventory.findFirst({
      where: { tenantId, name: p.finalName },
      select: { id: true },
    });
    if (sameNameItem) {
      aliasCache.set(p.item.id, []);
      continue;
    }
    newProductTasks.push({ itemId: p.item.id, finalName: p.finalName, merged: p.merged });
  }

  await mapWithConcurrency(newProductTasks, 5, async (task) => {
    try {
      aliasCache.set(task.itemId, await generateProductAliases(task.finalName, task.merged));
    } catch (e: any) {
      logger.warn(`Alias generation skipped for "${task.finalName}": ${e?.message}`);
      aliasCache.set(task.itemId, []);
    }
  });

  for (const p of toProcess) {
    p.generatedAliases = aliasCache.get(p.item.id) ?? [];
  }

  // Phase 2: write ALL selected rows inside ONE Prisma transaction. The durable
  // idempotency marker lives in the same transaction, so the DB is all-or-nothing
  // and a retry can never double-add. Atomic `increment` for existing products.
  let output: Awaited<ReturnType<typeof approveBatchRows>>;
  try {
    output = await prisma.$transaction(async (tx) => approveBatchRows(tx, tenantId, toProcess));
    output.committed = true;
  } catch (e: any) {
    output = {
      committed: false,
      approved: [],
      rowErrors: e instanceof ApproveTransactionAbortedError ? e.rowErrors : [],
    };
    const msg = e?.message || "Failed to add items to inventory";
    const status = e instanceof ApproveTransactionAbortedError ? 422 : 500;
    logger.error(
      `approve[rollback] approveSelected req=${requestIdOf(req)} batch=${batchId} ` +
        `committed=false status=${status} error="${msg}" ` +
        `rowErrors=${output.rowErrors.length}`
    );
    res.status(status).json({
      ok: false,
      batchId,
      committed: false,
      transaction: "rolled_back",
      requestId: requestIdOf(req),
      error: msg,
      errors: output.rowErrors.length > 0 ? output.rowErrors : undefined,
    });
    return;
  }

  // Inventory committed. Update batch item statuses + counters from the results.
  for (const result of output.approved) {
    const item = batch.items.find((i) => i.id === result.itemId);
    if (!item) continue;
    item.status = "approved";
    item.approvedAt = new Date().toISOString();
    item.resolved = result.resolved;
  }

  const allReviewed = batch.items.every((i) => i.status !== "pending");
  batch.status = allReviewed ? "completed" : "reviewing";
  try {
    await updateBatch(batch);
  } catch (redisErr: any) {
    // Redis batch state is a view over the durable DB markers; a failure here is
    // logged but NOT reported as a user-facing failure (retries stay idempotent).
    logger.error(
      `approve[redis-sync] approveSelected req=${requestIdOf(req)} batch=${batchId} ` +
        `committed=true updateBatch failed: ${redisErr?.message}`
    );
  }

  // Fire-and-forget learning (never blocks / prolongs the request that caused the
  // original socket hang-up). Errors are logged, never surfaced as a failure.
  for (const result of output.approved) {
    const p = toProcess.find((r) => r.item.id === result.itemId);
    if (!p) continue;
    const stored = result.resolved;
    const rawText = p.item.extractionType === "image_ocr" && typeof p.item.raw?.text === "string"
      ? p.item.raw.text
      : undefined;
    learnFromItem({
      productName: stored.name,
      rawText,
      inventoryId: result.inventoryId,
      source: "MANUAL_EDIT",
    }).catch((le) =>
      logger.error(`Learning failed for "${stored.name}": ${le?.message}`)
    );
  }

  logApproveSuccess({
    requestId: requestIdOf(req),
    endpoint: "approveSelected",
    batchId,
    approved: output.approved,
    rowErrors: output.rowErrors,
    batchStatus: batch.status,
  });

  sendCommittedSuccess(req, res, {
    ok: true,
    batchId,
    committed: true,
    transaction: "committed",
    requestId: requestIdOf(req),
    approvedCount: output.approved.length,
    status: batch.status,
    errors: output.rowErrors.length > 0 ? output.rowErrors : undefined,
    skipped: skipped.length > 0 ? skipped : undefined,
  });
}

/**
 * POST /api/inventory-batch/:batchId/reject-selected
 * Bulk reject selected items.
 * Body: { itemIds: string[] }
 */
export async function rejectSelected(req: Request, res: Response): Promise<void> {
  const tenantId = req.tenantId!;
  const { batchId } = req.params;
  const { itemIds } = req.body as { itemIds: string[] };

  if (!itemIds || !Array.isArray(itemIds) || itemIds.length === 0) {
    res.status(400).json({ error: "itemIds array is required" });
    return;
  }

  let batch: Awaited<ReturnType<typeof getBatch>>;
  try {
    batch = await getBatch(batchId);
  } catch (redisErr: any) {
    logger.error(`rejectSelected getBatch failed: ${redisErr?.message}`);
    res.status(503).json({ error: "Service temporarily unavailable — please try again in a moment" });
    return;
  }
  if (!batch || batch.tenantId !== tenantId) {
    res.status(404).json({ error: "Batch not found" });
    return;
  }

  let rejectedCount = 0;

  for (const itemId of itemIds) {
    const item = batch.items.find((i) => i.id === itemId);
    if (!item || item.status !== "pending") continue;

    item.status = "rejected";
    batch.rejectedCount++;
    rejectedCount++;
  }

  const allReviewed = batch.items.every((i) => i.status !== "pending");
  batch.status = allReviewed ? "completed" : "reviewing";
  try {
    await updateBatch(batch);
  } catch (redisErr: any) {
    logger.error(`rejectSelected updateBatch failed: ${redisErr?.message}`);
  }

  res.json({
    ok: true,
    batchId,
    rejectedCount,
    status: batch.status,
  });
}

/**
 * POST /api/inventory-batch/clear
 * Clear selected batches from Redis storage.
 * Body: { batchIds: string[] }
 * Only clears batches — completed batches are deleted directly.
 * Pending/reviewing batches require force=true to confirm intent.
 */
export async function clearBatches(req: Request, res: Response): Promise<void> {
  const tenantId = req.tenantId!;
  const { batchIds, force } = req.body as { batchIds: string[]; force?: boolean };

  if (!batchIds || !Array.isArray(batchIds) || batchIds.length === 0) {
    res.status(400).json({ error: "batchIds array is required" });
    return;
  }

  const cleared: string[] = [];
  const blocked: Array<{ batchId: string; status: string }> = [];

  for (const batchId of batchIds) {
    const batch = await getBatch(batchId);
    if (!batch || batch.tenantId !== tenantId) continue;

    if (batch.status === "completed") {
      await deleteBatch(batchId, tenantId);
      cleared.push(batchId);
    } else if (force) {
      await deleteBatch(batchId, tenantId);
      cleared.push(batchId);
    } else {
      blocked.push({ batchId, status: batch.status });
    }
  }

  res.json({ ok: true, cleared, blocked });
}
