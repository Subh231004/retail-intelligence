import { prisma } from "../lib/prisma";
import { logger } from "../utils/logger";

export interface StockCounters {
  totalIn: number;
  reserved: number;
  totalOut: number;
}

function parseNonNegative(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`${field} must be a non-negative number`);
  }
  return n;
}

export async function isManageStockEnabled(tenantId: string): Promise<boolean> {
  const settings = await prisma.companySetting.findUnique({
    where: { tenantId },
    select: { manageStock: true },
  });
  return Boolean(settings?.manageStock);
}

export function availableStock(counters: StockCounters): number {
  return Math.max(0, counters.totalIn - counters.reserved - counters.totalOut);
}

/** Parse optional stock fields from inventory create/update body. */
export function parseStockCountersInput(body: Record<string, unknown>): Partial<StockCounters> {
  const out: Partial<StockCounters> = {};
  const totalIn = parseNonNegative(body.totalIn, "totalIn");
  const reserved = parseNonNegative(body.reserved, "reserved");
  const totalOut = parseNonNegative(body.totalOut, "totalOut");
  if (totalIn !== undefined) out.totalIn = totalIn;
  if (reserved !== undefined) out.reserved = reserved;
  if (totalOut !== undefined) out.totalOut = totalOut;
  return out;
}

/**
 * Apply stock counter updates on an inventory row.
 * Only writes when manageStock is enabled for the tenant.
 */
export async function applyStockCountersOnInventory(
  tenantId: string,
  inventoryId: string,
  counters: Partial<StockCounters>
): Promise<void> {
  if (!(await isManageStockEnabled(tenantId))) return;
  if (
    counters.totalIn === undefined &&
    counters.reserved === undefined &&
    counters.totalOut === undefined
  ) {
    return;
  }

  const data: { totalIn?: number; reserved?: number; totalOut?: number } = {};
  if (counters.totalIn !== undefined) data.totalIn = counters.totalIn;
  if (counters.reserved !== undefined) data.reserved = counters.reserved;
  if (counters.totalOut !== undefined) data.totalOut = counters.totalOut;

  await prisma.inventory.updateMany({
    where: { id: inventoryId, tenantId },
    data,
  });
}

/**
 * When an enquiry is first marked SENT, increment `reserved` by each line item qty
 * for mapped inventory products. No-op if manageStock is off or enquiry was already SENT.
 */
export async function reserveStockForSentEnquiry(opts: {
  tenantId: string;
  enquiryId: string;
  /** Enquiry status before the SENT transition */
  previousStatus: string;
}): Promise<void> {
  const { tenantId, enquiryId, previousStatus } = opts;

  if (previousStatus === "SENT") {
    logger.info(`stock: skip reserve for enquiry ${enquiryId} (already SENT)`);
    return;
  }

  if (!(await isManageStockEnabled(tenantId))) {
    return;
  }

  const items = await prisma.enquiryItem.findMany({
    where: {
      enquiryId,
      inventoryId: { not: null },
    },
    select: { inventoryId: true, qty: true },
  });

  if (items.length === 0) return;

  const byInv = new Map<string, number>();
  for (const item of items) {
    if (!item.inventoryId) continue;
    const qty = Number(item.qty) || 0;
    if (qty <= 0) continue;
    byInv.set(item.inventoryId, (byInv.get(item.inventoryId) ?? 0) + qty);
  }

  if (byInv.size === 0) return;

  await prisma.$transaction(
    [...byInv.entries()].map(([inventoryId, qty]) =>
      prisma.inventory.updateMany({
        where: { id: inventoryId, tenantId },
        data: { reserved: { increment: qty } },
      })
    )
  );

  logger.info(
    `stock: reserved qty for enquiry ${enquiryId} across ${byInv.size} inventory item(s)`
  );
}
