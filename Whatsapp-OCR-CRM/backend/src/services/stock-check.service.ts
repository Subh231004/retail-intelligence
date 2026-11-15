import { prisma } from "../lib/prisma";
import { logger } from "../utils/logger";

export interface StockCheckResult {
  inventoryId: string;
  productName: string;
  requestedQty: number;
  availableQty: number;
  canFulfill: boolean;
  fulfilledQty: number;
  isOutOfStock: boolean;
  useStock: boolean;
  publiclyAvailable: boolean;
}

export async function checkStockForEnquiryItems(
  tenantId: string,
  items: { inventoryId: string; qty: number; productName: string }[]
): Promise<StockCheckResult[]> {
  if (items.length === 0) return [];

  const inventoryIds = items.map((i) => i.inventoryId).filter(Boolean);
  const inventories = await prisma.inventory.findMany({
    where: { id: { in: inventoryIds }, tenantId },
    select: {
      id: true,
      name: true,
      totalIn: true,
      reserved: true,
      useStock: true,
      publiclyAvailable: true,
    },
  });

  const invMap = new Map(inventories.map((inv) => [inv.id, inv]));

  return items.map((item) => {
    const inv = invMap.get(item.inventoryId);
    if (!inv || !inv.useStock) {
      return {
        inventoryId: item.inventoryId,
        productName: item.productName,
        requestedQty: item.qty,
        availableQty: Infinity,
        canFulfill: true,
        fulfilledQty: item.qty,
        isOutOfStock: false,
        useStock: inv?.useStock ?? false,
        publiclyAvailable: inv?.publiclyAvailable ?? false,
      };
    }

    const available = Math.max(0, inv.totalIn - inv.reserved);
    const canFulfill = available >= item.qty;
    const fulfilledQty = canFulfill ? item.qty : available;

    return {
      inventoryId: item.inventoryId,
      productName: item.productName,
      requestedQty: item.qty,
      availableQty: available,
      canFulfill,
      fulfilledQty,
      isOutOfStock: available === 0,
      useStock: inv.useStock,
      publiclyAvailable: inv.publiclyAvailable,
    };
  });
}

export async function reserveStockForQuotation(
  tenantId: string,
  items: { inventoryId: string; qty: number }[]
): Promise<void> {
  if (items.length === 0) return;

  const byInv = new Map<string, number>();
  for (const item of items) {
    if (item.qty <= 0) continue;
    byInv.set(item.inventoryId, (byInv.get(item.inventoryId) ?? 0) + item.qty);
  }

  if (byInv.size === 0) return;

  await prisma.$transaction(
    [...byInv.entries()].map(([inventoryId, qty]) =>
      prisma.inventory.updateMany({
        where: { id: inventoryId, tenantId, useStock: true },
        data: { reserved: { increment: qty } },
      })
    )
  );

  logger.info(
    `stock: reserved qty for quotation across ${byInv.size} inventory item(s) in tenant ${tenantId}`
  );
}