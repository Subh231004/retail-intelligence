import { prisma } from "../lib/prisma";
import { logger } from "../utils/logger";

/** Default soft-warn storage limit: 5 GiB */
export const DEFAULT_STORAGE_LIMIT_BYTES = 5n * 1024n * 1024n * 1024n;

export function parseTenantIdFromStorageKey(key: string): string | null {
  const m = /^tenants\/([^/]+)\//.exec(key);
  return m?.[1] ?? null;
}

export function toQuotaNumber(value: bigint | number | string): number {
  return Number(value);
}

export function buildQuotaPayload(used: bigint | number, limit: bigint | number) {
  const storageUsedBytes = toQuotaNumber(used);
  const storageLimitBytes = toQuotaNumber(limit);
  return {
    storageUsedBytes,
    storageLimitBytes,
    storageOverLimit: storageUsedBytes >= storageLimitBytes,
  };
}

export async function getQuota(tenantId: string) {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { storageUsedBytes: true, storageLimitBytes: true },
  });
  if (!tenant) return null;
  return buildQuotaPayload(tenant.storageUsedBytes, tenant.storageLimitBytes);
}

export async function incrementUsage(tenantId: string, bytes: number): Promise<void> {
  if (!tenantId || bytes <= 0) return;
  try {
    await prisma.tenant.update({
      where: { id: tenantId },
      data: { storageUsedBytes: { increment: BigInt(bytes) } },
    });
  } catch (err) {
    logger.error(`storage quota increment failed for ${tenantId}: ${err}`);
  }
}

export async function setStorageLimit(tenantId: string, storageLimitBytes: number) {
  if (!Number.isFinite(storageLimitBytes) || storageLimitBytes <= 0) {
    throw new Error("storageLimitBytes must be a positive number");
  }
  return prisma.tenant.update({
    where: { id: tenantId },
    data: { storageLimitBytes: BigInt(Math.floor(storageLimitBytes)) },
    select: { id: true, storageLimitBytes: true, storageUsedBytes: true },
  });
}
