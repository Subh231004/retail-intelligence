import crypto from "crypto";
import { redisConnection } from "./redis";
import { getTenantId } from "./tenant-context";
import { tenantRedisPrefix } from "../services/tenant.service";

export interface OcrJobStateInput {
  conversationId: string;
  customerId?: string;
  messageId?: string;
  msgType: string;
  mediaUrl?: string | null;
  source: "webhook" | "staff_upload";
  tenantId?: string;
}

const LEGACY_JOB_KEY_PREFIX = "ocr:job:";
const STALE_JOB_MS = 20 * 60 * 1000;

export function ocrJobRedisKey(jobId: string, tenantId?: string): string {
  const tid = tenantId || getTenantId();
  if (tid) {
    return `${tenantRedisPrefix(tid)}ocr:job:${jobId}`;
  }
  return `${LEGACY_JOB_KEY_PREFIX}${jobId}`;
}

function jobKeyPatterns(tenantId?: string): string[] {
  const tid = tenantId || getTenantId();
  if (tid) {
    return [`${tenantRedisPrefix(tid)}ocr:job:*`];
  }
  return [`${LEGACY_JOB_KEY_PREFIX}*`, `t:*:ocr:job:*`];
}

async function scanJobKeys(tenantId?: string): Promise<string[]> {
  const jobKeys: string[] = [];
  for (const pattern of jobKeyPatterns(tenantId)) {
    let cursor = "0";
    do {
      const [nextCursor, keys] = await redisConnection.scan(cursor, "MATCH", pattern, "COUNT", 100);
      cursor = nextCursor;
      jobKeys.push(...keys);
    } while (cursor !== "0");
  }
  return Array.from(new Set(jobKeys));
}

function parseJobIdFromKey(key: string): string {
  const idx = key.lastIndexOf("ocr:job:");
  return idx >= 0 ? key.slice(idx + "ocr:job:".length) : key;
}

export async function createOcrJobState(input: OcrJobStateInput): Promise<string> {
  const jobId = crypto.randomUUID();
  const jobState = {
    status: "processing",
    step: "queued",
    conversationId: input.conversationId,
    customerId: input.customerId || null,
    messageId: input.messageId || null,
    msgType: input.msgType,
    mediaUrl: input.mediaUrl || null,
    s3Key: input.mediaUrl || null,
    source: input.source,
    tenantId: input.tenantId || getTenantId() || null,
    createdAt: new Date().toISOString(),
    userId: null,
  };

  await redisConnection.setex(ocrJobRedisKey(jobId, input.tenantId), 3600, JSON.stringify(jobState));
  return jobId;
}

export async function findActiveJobForMessage(messageId: string): Promise<string | null> {
  const jobKeys = await scanJobKeys();

  for (const key of jobKeys) {
    const state = await redisConnection.get(key);
    if (!state) continue;

    const parsed = JSON.parse(state);
    if (parsed.messageId === messageId && parsed.status === "processing") {
      return parseJobIdFromKey(key);
    }
  }

  return null;
}

export async function isOcrJobCancelled(jobId: string, tenantId?: string): Promise<boolean> {
  const state = await redisConnection.get(ocrJobRedisKey(jobId, tenantId));
  if (!state) return false;
  const parsed = JSON.parse(state);
  return parsed.status === "cancelled";
}

export async function cancelConversationJobs(conversationId: string, tenantId?: string): Promise<number> {
  const jobKeys = await scanJobKeys(tenantId);
  let cancelled = 0;

  for (const key of jobKeys) {
    const state = await redisConnection.get(key);
    if (!state) continue;

    const parsed = JSON.parse(state);
    if (parsed.conversationId !== conversationId) continue;
    if (!["processing", "failed", "cancelled"].includes(parsed.status)) continue;

    await redisConnection.del(key);
    cancelled += 1;
  }

  return cancelled;
}

export async function markStaleJobsFailed(conversationId?: string, tenantId?: string): Promise<number> {
  const jobKeys = await scanJobKeys(tenantId);
  let updated = 0;
  const now = Date.now();

  for (const key of jobKeys) {
    const state = await redisConnection.get(key);
    if (!state) continue;

    const parsed = JSON.parse(state);
    if (conversationId && parsed.conversationId !== conversationId) continue;
    if (parsed.status !== "processing" || !parsed.createdAt) continue;

    const age = now - new Date(parsed.createdAt).getTime();
    if (age <= STALE_JOB_MS) continue;

    await redisConnection.setex(
      key,
      3600,
      JSON.stringify({
        ...parsed,
        status: "failed",
        step: parsed.step || "failed",
        error: "Processing timed out. Retry when Gemini is available.",
        retryable: true,
        failedStep: parsed.step === "inventory_score" ? "inventory_score" : "ocr",
      })
    );
    updated += 1;
  }

  return updated;
}
