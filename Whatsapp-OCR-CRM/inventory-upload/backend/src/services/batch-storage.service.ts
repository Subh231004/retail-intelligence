import { redisConnection } from "../lib/redis";
import { v4 as uuid } from "uuid";

const BATCH_TTL_SECONDS = 24 * 60 * 60; // 24 hours
const KEY_PREFIX = "upload:batch:";

export interface BatchItemResolved {
  name: string;
  quantity: string | null;
  unit: string;
  rate: string | null;
  sku: string | null;
  category: string | null;
  inventoryId: string;
  linkedToExisting: boolean;
  linkedInventoryName?: string | null;
}

export interface BatchItem {
  id: string;
  status: "pending" | "approved" | "rejected";
  fileName: string;
  sheetName: string | null;
  rowNumber: number | null;
  raw: Record<string, unknown>;
  extractionType: string;
  approvedAt?: string;
  /** Snapshot of the final values actually written to inventory at approval time. */
  resolved?: BatchItemResolved;
}

export interface UploadBatch {
  batchId: string;
  tenantId: string;
  status: "pending" | "reviewing" | "completed";
  files: Array<{ fileName: string; s3Key: string }>;
  items: BatchItem[];
  itemCount: number;
  approvedCount: number;
  rejectedCount: number;
  createdAt: string;
}

function batchKey(batchId: string): string {
  return `${KEY_PREFIX}${batchId}`;
}

function tenantBatchesKey(tenantId: string): string {
  return `${KEY_PREFIX}tenant:${tenantId}`;
}

export async function createBatch(
  tenantId: string,
  files: Array<{ fileName: string; s3Key: string }>,
  items: Omit<BatchItem, "id" | "status">[]
): Promise<UploadBatch> {
  const batchId = uuid();
  const batchItems: BatchItem[] = items.map((item) => ({
    ...item,
    id: uuid(),
    status: "pending",
  }));

  const batch: UploadBatch = {
    batchId,
    tenantId,
    status: "pending",
    files,
    items: batchItems,
    itemCount: batchItems.length,
    approvedCount: 0,
    rejectedCount: 0,
    createdAt: new Date().toISOString(),
  };

  await redisConnection.setex(batchKey(batchId), BATCH_TTL_SECONDS, JSON.stringify(batch));
  
  // Track batch ID for tenant listing
  await redisConnection.sadd(tenantBatchesKey(tenantId), batchId);
  await redisConnection.expire(tenantBatchesKey(tenantId), BATCH_TTL_SECONDS);

  return batch;
}

export async function getBatch(batchId: string): Promise<UploadBatch | null> {
  const raw = await redisConnection.get(batchKey(batchId));
  if (!raw) return null;
  return JSON.parse(raw) as UploadBatch;
}

export async function updateBatch(batch: UploadBatch): Promise<void> {
  await redisConnection.setex(batchKey(batch.batchId), BATCH_TTL_SECONDS, JSON.stringify(batch));
}

export async function listBatchesForTenant(
  tenantId: string
): Promise<Array<{ batchId: string; status: string; itemCount: number; createdAt: string }>> {
  const batchIds = await redisConnection.smembers(tenantBatchesKey(tenantId));
  const results: Array<{ batchId: string; status: string; itemCount: number; createdAt: string }> = [];

  for (const batchId of batchIds) {
    const batch = await getBatch(batchId);
    if (batch) {
      results.push({
        batchId: batch.batchId,
        status: batch.status,
        itemCount: batch.itemCount,
        createdAt: batch.createdAt,
      });
    }
  }

  return results.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

export async function deleteBatch(batchId: string, tenantId: string): Promise<boolean> {
  const key = batchKey(batchId);
  const exists = await redisConnection.exists(key);
  if (!exists) return false;
  await redisConnection.del(key);
  await redisConnection.srem(tenantBatchesKey(tenantId), batchId);
  return true;
}
