import { Worker } from "bullmq";
import { redisConnection } from "../lib/redis";
import { getBuffer } from "../lib/s3";
import { detectDocumentText } from "../lib/gcv";
import { GeminiApiError } from "../lib/gemini-retry";
import { isOcrJobCancelled, ocrJobRedisKey } from "../lib/ocr-job-state";
import { formatUserErrorMessage } from "../utils/user-error-message";
import { logger } from "../utils/logger";
import { inventoryScoreQueue } from "./queues";
import { runWithTenantAsync } from "../lib/tenant-context";

export const ocrWorker = new Worker(
  "ocrQueue",
  async (job) => {
    const { messageId, msgType, content, mediaUrl, customerId, conversationId, jobId, source, s3Key, tenantId } = job.data;

    if (!tenantId) {
      throw new Error(`OCR job ${jobId || messageId} missing tenantId`);
    }

    return runWithTenantAsync(tenantId, async () => {
    const logPrefix = source ? `[${source}]` : "";
    const id = jobId || messageId;
    logger.info(`${logPrefix} ocrWorker starting job ${id}`);

    if (jobId && (await isOcrJobCancelled(jobId, tenantId))) {
      logger.info(`${logPrefix} Skipping cancelled OCR job ${jobId}`);
      return;
    }

    const updateJobState = async (step: string, extra = {}) => {
      if (!jobId) return;
      const key = ocrJobRedisKey(jobId, tenantId);
      const state = await redisConnection.get(key);
      if (state) {
        const parsed = JSON.parse(state);
        await redisConnection.setex(key, 3600, JSON.stringify({ ...parsed, step, ...extra }));
      }
    };

    try {
      await updateJobState("ocr");

      let rawText = "";
      let ocrConfidence = 1.0;

      if (msgType === "text" && content) {
        rawText = content;
        ocrConfidence = 1.0;
        logger.info(`${logPrefix} Text message for job ${id}: ${rawText.length} chars`);
      } else if (msgType === "image" && mediaUrl) {
        const buffer = await getBuffer(mediaUrl);
        const ocrResult = await detectDocumentText(buffer);
        rawText = ocrResult.fullText;
        ocrConfidence = ocrResult.averageConfidence;
      } else if (s3Key) {
        const buffer = await getBuffer(s3Key);
        const ocrResult = await detectDocumentText(buffer);
        rawText = ocrResult.fullText;
        ocrConfidence = ocrResult.averageConfidence;
      }

      logger.info(`${logPrefix} OCR complete for job ${id}: ${rawText.length} chars transcribed`);

      await updateJobState("inventory_score", { rawText, ocrConfidence });

      await inventoryScoreQueue.add("scoreProducts", {
        rawText,
        ocrConfidence,
        conversationId,
        customerId,
        jobId,
        source,
        messageId,
        msgType: msgType || "image",
        tenantId,
      });

      logger.info(`${logPrefix} Routed to inventoryScoreQueue (${rawText.length} chars)`);
    } catch (error: any) {
      logger.error(`${logPrefix} ocrWorker failed job ${id}: ${error}`);
      const geminiError = error instanceof GeminiApiError ? error : null;
      await updateJobState("failed", {
        status: "failed",
        failedStep: "ocr",
        error: formatUserErrorMessage(error, "Gemini OCR failed. Please try again."),
        retryable: geminiError?.retryable ?? true,
      });
      return;
    }
    });
  },
  {
    connection: redisConnection,
    concurrency: 2,
  }
);
