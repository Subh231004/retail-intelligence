import { logger } from "../utils/logger";
import { mergeAliases } from "./field-mapping.service";
import { buildInventorySearchText, normalizeProductText } from "../utils/product-normalize";
import type { BatchItem, BatchItemResolved } from "./batch-storage.service";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface ApproveRowError {
  itemId: string;
  productName: string | null;
  inventoryId: string | null;
  error: string;
  code?: string;
  kind: "validation" | "conflict" | "db";
}

export interface ApproveRowResult {
  itemId: string;
  inventoryId: string;
  linkedToExisting: boolean;
  linkedInventoryName: string | null;
  quantity: number | null;
  resolved: BatchItemResolved;
  /** True when a durable marker already existed — the row was committed in a prior run. */
  alreadyProcessed: boolean;
}

export interface ApproveBatchOutput {
  committed: boolean;
  approved: ApproveRowResult[];
  rowErrors: ApproveRowError[];
}

/** Thrown to signal that the enclosing Prisma transaction MUST roll back. */
export class ApproveTransactionAbortedError extends Error {
  rowErrors: ApproveRowError[];
  constructor(message: string, rowErrors: ApproveRowError[]) {
    super(message);
    this.name = "ApproveTransactionAbortedError";
    this.rowErrors = rowErrors;
  }
}

// ─── Input ───────────────────────────────────────────────────────────────────

export interface ApproveRowInput {
  batchId: string;
  item: BatchItem;
  merged: Record<string, unknown>;
  finalName: string;
  finalUnit: string;
  finalCategory: string | null;
  finalRate: number | null;
  finalStock: number | null;
  linkInventoryId: string | null | undefined;
  generatedAliases: string[];
}

const STOCK_KEYS = [
  "quantity", "qty", "stock", "availablestock", "available_stock",
  "instock", "in_stock", "openingstock", "opening_stock",
  "currentstock", "current_stock", "balancestock", "balance_stock",
  "balance", "qtyavailable", "qty_available", "stockqty", "stock_qty",
  "availableqty", "available_qty", "count", "pieces",
];

/**
 * Extract a validated stock/quantity from merged fields. Returns null when the
 * row has no *valid* numeric quantity (so callers never write stock 0 and can
 * surface a row-level validation error instead of guessing).
 */
export function extractValidatedQuantity(merged: Record<string, unknown>): number | null {
  const entries = Object.entries(merged || {});
  for (const [k, v] of entries) {
    const nk = k.toLowerCase().replace(/[\s_-]+/g, "");
    if (!STOCK_KEYS.includes(nk)) continue;
    if (v == null || v === "") continue;
    const s = String(v).trim().replace(/,/g, "");
    if (!s || !/^-?\d+(\.\d+)?$/.test(s)) continue;
    const n = Number(s);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

const PRODUCT_SELECT = {
  id: true, name: true, unit: true, currentRate: true, aliases: true,
} as const;

function buildSnapshot(
  r: ApproveRowInput,
  invId: string,
  linked: boolean,
  linkedName: string | null,
  qty: number | null
): BatchItemResolved {
  return {
    name: r.finalName,
    quantity: qty != null ? String(qty) : null,
    unit: r.finalUnit,
    rate: r.finalRate != null ? String(r.finalRate) : null,
    sku: extractSkuFromMerged(r.merged),
    category: r.finalCategory,
    inventoryId: invId,
    linkedToExisting: linked,
    linkedInventoryName: linkedName,
  };
}

/**
 * Approve a list of rows inside an ALREADY-OPENED Prisma transaction.
 *
 * Guarantees:
 *  - Every inventory write + the durable idempotency marker happen in the SAME
 *    transaction, so the DB is always all-or-nothing.
 *  - Atomic additive stock increment (DB `increment`) for existing products, so
 *    multiple rows mapping to the same product never lose updates.
 *  - Missing/invalid quantity produces a clear *row-level validation* error and
 *    is skipped WITHOUT writing stock 0 or failing the other valid rows.
 *  - A real DB / data conflict aborts the whole transaction (clean rollback) via
 *    ApproveTransactionAbortedError.
 *  - Retries are idempotent: if a durable marker already exists for this item,
 *    the row is reported as alreadyProcessed and is NOT re-written.
 *
 * Callers must NOT finalize the batch themselves; they should mark item status /
 * counters in the in-memory batch and persist to Redis only AFTER this
 * transaction returns successfully.
 */
export async function approveBatchRows(
  tx: any,
  tenantId: string,
  rows: ApproveRowInput[]
): Promise<ApproveBatchOutput> {
  const approved: ApproveRowResult[] = [];
  const rowErrors: ApproveRowError[] = [];

  for (const row of rows) {
    const detail = (err: string, code?: string, kind: ApproveRowError["kind"] = "db"): ApproveRowError => ({
      itemId: row.item.id,
      productName: row.finalName,
      inventoryId: null,
      error: err,
      code,
      kind,
    });

    try {
      // 1) Durable idempotency marker — if this item was already approved and
      //    committed in a prior run, never write it again.
      const existingMarker = await tx.inventoryUploadApproval.findUnique({
        where: {
          batchId_itemId_tenantId: { batchId: row.batchId, itemId: row.item.id, tenantId },
        },
      });
      if (existingMarker) {
        logger.warn(
          `approve[idempotent]: item ${row.item.id} ("${row.finalName}") already approved -> inventory ${existingMarker.inventoryId}, skipping`
        );
        approved.push({
          itemId: row.item.id,
          inventoryId: existingMarker.inventoryId,
          linkedToExisting: true,
          linkedInventoryName: null,
          quantity: existingMarker.quantity,
          alreadyProcessed: true,
          resolved: buildSnapshot(row, existingMarker.inventoryId, true, existingMarker.productName, existingMarker.quantity),
        });
        continue;
      }

      // 2) Quantity validation (req 7): missing/invalid -> row-level error; never
      //    write stock 0. This does NOT roll back the rest of the batch.
      if (row.finalStock === null) {
        logger.warn(`approve[validation]: item ${row.item.id} ("${row.finalName}") has missing/invalid quantity`);
        rowErrors.push(detail(
          `Missing or invalid quantity for "${row.finalName}". Provide a valid numeric quantity before approving.`,
          "INVALID_QUANTITY",
          "validation"
        ));
        continue;
      }

      // 3) Resolve link -> existing, or same-name existing -> update additively;
      //    otherwise create a new product.
      let inventoryId: string;
      let linkedToExisting = false;
      let linkedInventoryName: string | null = null;

      if (row.linkInventoryId) {
        const existing = await tx.inventory.findFirst({
          where: { id: row.linkInventoryId, tenantId },
          select: PRODUCT_SELECT,
        });
        if (!existing) {
          rowErrors.push({ ...detail("Linked inventory product not found", "LINK_NOT_FOUND", "validation"), inventoryId: row.linkInventoryId });
          continue;
        }
        inventoryId = existing.id;
        linkedToExisting = true;
        linkedInventoryName = existing.name;
        const mergedAliases = mergeAliases(existing.aliases, row.generatedAliases);
        await tx.inventory.update({
          where: { id: existing.id },
          data: {
            aliases: mergedAliases,
            searchText: buildInventorySearchText(existing.name, mergedAliases, existing.unit),
            stock: { increment: row.finalStock },
          },
        });
      } else {
        const sameName = await tx.inventory.findFirst({
          where: { tenantId, name: row.finalName },
          select: PRODUCT_SELECT,
        });
        if (sameName) {
          inventoryId = sameName.id;
          linkedToExisting = true;
          linkedInventoryName = sameName.name;
          const mergedAliases = mergeAliases(sameName.aliases, row.generatedAliases);
          await tx.inventory.update({
            where: { id: sameName.id },
            data: {
              aliases: mergedAliases,
              searchText: buildInventorySearchText(sameName.name, mergedAliases, sameName.unit),
              stock: { increment: row.finalStock },
            },
          });
        } else {
          const created = await tx.inventory.create({
            data: {
              tenantId,
              name: row.finalName,
              aliases: row.generatedAliases,
              unit: row.finalUnit,
              category: row.finalCategory,
              currentRate: row.finalRate,
              stock: row.finalStock,
              searchText: buildInventorySearchText(row.finalName, row.generatedAliases, row.finalUnit),
            },
          });
          inventoryId = created.id;
        }
      }

      // 4) Durable marker in the SAME transaction as the inventory write.
      await tx.inventoryUploadApproval.create({
        data: {
          batchId: row.batchId,
          itemId: row.item.id,
          tenantId,
          inventoryId,
          productName: row.finalName,
          quantity: row.finalStock,
        },
      });

      logger.info(
        `approve[ok]: item ${row.item.id} ("${row.finalName}") -> inventory ${inventoryId} qty+=${row.finalStock} linked=${linkedToExisting} (batch ${row.batchId})`
      );

      approved.push({
        itemId: row.item.id,
        inventoryId,
        linkedToExisting,
        linkedInventoryName,
        quantity: row.finalStock,
        alreadyProcessed: false,
        resolved: buildSnapshot(row, inventoryId, linkedToExisting, linkedInventoryName, row.finalStock),
      });
    } catch (e: any) {
      // Real DB / conflict failure -> roll back the ENTIRE transaction.
      const code = e?.code || "";
      logger.error(
        `approve[ROLLBACK] item ${row.item.id} ("${row.finalName}"): ${e?.message}${code ? ` (${code})` : ""}`
      );
      const rowError: ApproveRowError = detail(
        e?.message || "Failed to write inventory",
        code,
        code === "P2002" ? "conflict" : "db"
      );
      if (code === "P2002") {
        rowError.error = `A product named "${row.finalName}" already exists. Map it to the existing product or rename it to avoid a duplicate.`;
      }
      throw new ApproveTransactionAbortedError(
        `Inventory transaction rolled back; failed processing "${row.finalName}" (${row.item.id})`,
        [...rowErrors, rowError]
      );
    }
  }

  return { committed: true, approved, rowErrors };
}

/** Extract SKU/code from merged raw (kept in sync with the review page). */
export function extractSkuFromMerged(merged: Record<string, unknown>): string {
  const v = merged?.sku ?? merged?.product_code ?? merged?.code ?? merged?.itemCode;
  return v != null ? String(v).trim() : "";
}

/** Normalized product-name identifier used for matching. */
export function normalizeNameForMatch(name: string): string {
  return normalizeProductText(name || "");
}
