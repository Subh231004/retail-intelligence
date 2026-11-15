import { Worker } from "bullmq";
import { redisConnection } from "../lib/redis";
import { logger } from "../utils/logger";
import { ocrQueue } from "./queues";
import { isOcrJobCancelled, ocrJobRedisKey } from "../lib/ocr-job-state";
import { runWithTenantAsync } from "../lib/tenant-context";

export const inboundWorker = new Worker(
  "inboundQueue",
  async (job) => {
    const { messageId, msgType, content, mediaUrl, customerId, conversationId, jobId, source, tenantId } = job.data;

    if (!tenantId) {
      throw new Error(`Inbound job ${jobId || messageId} missing tenantId`);
    }

    return runWithTenantAsync(tenantId, async () => {
    const sourceLabel = source || (jobId ? "staff_upload" : "webhook");
    logger.info(`[${sourceLabel}] inboundWorker received message ${messageId || jobId} from customer ${customerId}`);

    if (jobId && (await isOcrJobCancelled(jobId, tenantId))) {
      logger.info(`[${sourceLabel}] Skipping cancelled OCR job ${jobId}`);
      return;
    }

    try {
      if (jobId) {
        const key = ocrJobRedisKey(jobId, tenantId);
        const state = await redisConnection.get(key);
        if (state) {
          const parsed = JSON.parse(state);
          await redisConnection.setex(key, 3600, JSON.stringify({ ...parsed, step: "ocr" }));
        }
      }

      // Route to ocrQueue for OCR processing
      await ocrQueue.add(
        "processMessage",
        {
          messageId,
          msgType,
          content,
          mediaUrl,
          customerId,
          conversationId,
          jobId,
          source: sourceLabel,
          tenantId: job.data.tenantId,
          s3Key: job.data.s3Key,
        },
        {
          jobId: jobId ? `ocr-${jobId}` : `ocr-msg-${messageId}`,
          removeOnComplete: true,
          removeOnFail: 100,
        }
      );

      logger.info(`[${sourceLabel}] Successfully routed to ocrQueue`);
    } catch (error) {
      logger.error(`[${sourceLabel}] Error in inboundWorker for message ${messageId || jobId}: ${error}`);
      throw error;
    }
    });
  },
  {
    connection: redisConnection,
    concurrency: 2,
  }
);
