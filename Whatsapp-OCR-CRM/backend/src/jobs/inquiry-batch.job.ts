import { Worker } from "bullmq";
import { redisConnection } from "../lib/redis";
import { prisma } from "../lib/prisma";
import { getBuffer } from "../lib/s3";
import { detectDocumentText } from "../lib/gcv";
import { inventoryScoreQueue } from "./queues";
import {
  claimWaitingEnquiry,
  markEnquiryFailed,
} from "../services/inquiry-grouping.service";
import { formatUserErrorMessage } from "../utils/user-error-message";
import { logger } from "../utils/logger";
import { getIo } from "../utils/notification";
import { runWithTenantAsync } from "../lib/tenant-context";

type PartRow = {
  partType: "text" | "image" | "voice";
  content: string | null;
  imageUrl: string | null;
  audioUrl?: string | null;
  transcriptLang?: string | null;
  sequence: number;
};

async function ocrImageUrl(imageUrl: string): Promise<{ text: string; confidence: number }> {
  const buffer = await getBuffer(imageUrl);
  const ocrResult = await detectDocumentText(buffer);
  return { text: ocrResult.fullText, confidence: ocrResult.averageConfidence };
}

/**
 * Build merged raw text from grouped inbound parts.
 * - text-only: concatenate text parts
 * - single image: Vision OCR once (+ weave text parts by sequence)
 * - multi image: step-by-step Vision OCR per image (+ weave text)
 */
async function buildRawTextFromParts(parts: PartRow[]): Promise<{ rawText: string; ocrConfidence: number }> {
  if (parts.length === 0) {
    throw new Error("No inbound parts attached to enquiry");
  }

  const imageParts = parts.filter((p) => p.partType === "image" && p.imageUrl);
  const blocks: string[] = [];
  let confidenceSum = 0;
  let confidenceN = 0;
  let pageNumber = 0;

  for (const part of parts) {
    if (part.partType === "text") {
      const text = (part.content || "").trim();
      if (text) {
        blocks.push(`--- Text ---\n${text}`);
      }
      continue;
    }
    if ((part as any).partType === "voice") {
      // Voice: content already contains English transcript (transcribed in batch worker before this call)
      // Fallback: if still empty, it will be transcribed in the worker loop below before calling this for other parts
      // For transcribe-on-demand path, we handle voice transcription outside; here just weave existing transcript
      const text = (part.content || "").trim();
      if (text) {
        const lang = (part as any).transcriptLang ? ` (${(part as any).transcriptLang}→en)` : "";
        blocks.push(`--- Voice${lang} ---\n${text}`);
      } else if ((part as any).audioUrl) {
        // Transcript missing — will be filled by pre-transcription step; placeholder to avoid empty error
        blocks.push(`--- Voice ---\n[voice transcript pending]`);
      }
      continue;
    }

    if (!part.imageUrl) continue;
    pageNumber += 1;
    const { text, confidence } = await ocrImageUrl(part.imageUrl);
    confidenceSum += confidence;
    confidenceN += 1;

    if (imageParts.length === 1) {
      blocks.push(text);
    } else {
      blocks.push(`--- Page ${pageNumber} ---\n${text}`);
    }
  }

  const rawText = blocks.join("\n\n").trim();
  if (!rawText) {
    throw new Error("Grouped inbound parts produced empty OCR/text");
  }

  const ocrConfidence =
    confidenceN > 0 ? confidenceSum / confidenceN : 1.0;

  return { rawText, ocrConfidence };
}

export const inquiryBatchWorker = new Worker(
  "inquiryBatchQueue",
  async (job) => {
    const { enquiryId } = job.data as { enquiryId: string };
    logger.info(`inquiryBatchWorker processing enquiry ${enquiryId}`);

    const enquiry = await prisma.enquiry.findUnique({
      where: { id: enquiryId },
      select: {
        id: true,
        status: true,
        conversationId: true,
        customerId: true,
        tenantId: true,
        processAt: true,
      },
    });

    if (!enquiry) {
      logger.warn(`inquiryBatchWorker: enquiry ${enquiryId} not found`);
      return;
    }

    return runWithTenantAsync(enquiry.tenantId, async () => {
      if (enquiry.status === "WAITING") {
        const claimed = await claimWaitingEnquiry(enquiryId);
        if (!claimed) {
          logger.info(`inquiryBatchWorker: enquiry ${enquiryId} already claimed or not ready`);
          return;
        }
        const io = getIo();
        if (io) {
          io.to(`conversation:${enquiry.conversationId}`).emit("enquiry_updated", {
            enquiryId,
            status: "PROCESSING",
          });
        }
      } else if (enquiry.status !== "PROCESSING") {
        logger.info(`inquiryBatchWorker: enquiry ${enquiryId} status=${enquiry.status}, skipping`);
        return;
      }

      try {
        let parts: any[] = await prisma.enquiryPart.findMany({
          where: { enquiryId },
          orderBy: [{ sequence: "asc" }, { createdAt: "asc" }],
          select: {
            id: true,
            messageId: true,
            partType: true,
            content: true,
            imageUrl: true,
            audioUrl: true,
            transcriptLang: true,
            sequence: true,
          },
        });

        // Pre-transcribe voice parts that have audio but no transcript yet (English pipeline)
        for (const p of parts) {
          if (p.partType === "voice" && !p.content && p.audioUrl) {
            try {
              const buf = await getBuffer(p.audioUrl);
              const { transcribeVoiceOpenRouter, VoiceTooLongError } = await import("../services/stt.service");
              const mime = p.audioUrl.endsWith(".mp3") ? "audio/mpeg" : p.audioUrl.endsWith(".m4a") ? "audio/mp4" : p.audioUrl.endsWith(".webm") ? "audio/webm" : p.audioUrl.endsWith(".ogg") ? "audio/ogg" : "audio/webm";
              const result = await transcribeVoiceOpenRouter(buf as any, mime);
              await prisma.enquiryPart.update({
                where: { id: (p as any).id } as any,
                data: { content: result.english, transcriptLang: result.lang } as any,
              });
              // Also update the WhatsappMessage so chat shows transcript alongside audio player
              if ((p as any).messageId) {
                await prisma.whatsappMessage.update({
                  where: { id: (p as any).messageId } as any,
                  data: { content: result.english } as any,
                }).catch(() => {});
              }
              p.content = result.english;
              (p as any).transcriptLang = result.lang;
              logger.info(`inquiryBatchWorker: transcribed voice ${(p as any).id} lang=${result.lang} -> "${result.english.slice(0,120)}"`);
              // Push live update so frontend shows transcript without refresh
              try {
                const io = getIo();
                if (io) {
                  const enquiry = await prisma.enquiry.findUnique({ where: { id: enquiryId }, select: { conversationId: true } });
                  if (enquiry) io.to(`conversation:${enquiry.conversationId}`).emit("message_transcribed", { messageId: (p as any).messageId, transcript: result.english, lang: result.lang });
                }
              } catch {}
            } catch (e: any) {
              if (e?.name === "VoiceTooLongError" || e?.name === "VoiceTooQuietError") throw e;
              throw new Error(`Voice transcription failed: ${e.message}`);
            }
          }
        }

        // Compat: WAITING enquiries created before EnquiryPart migration
        if (parts.length === 0) {
          const images = await prisma.enquiryImage.findMany({
            where: { enquiryId },
            orderBy: [{ pageNumber: "asc" }, { uploadedAt: "asc" }],
          });
          parts = images.map((img) => ({
            partType: "image" as const,
            content: null,
            imageUrl: img.imageUrl,
            sequence: img.pageNumber,
          }));
        }

        const imageCount = parts.filter((p) => p.partType === "image").length;
        const voiceCount = parts.filter((p) => (p as any).partType === "voice").length;
        const { rawText, ocrConfidence } = await buildRawTextFromParts(parts as any);

        const msgType = imageCount > 0 ? "image" : voiceCount > 0 ? "voice" : "text";

        await inventoryScoreQueue.add(
          "scoreProducts",
          {
            rawText,
            ocrConfidence,
            conversationId: enquiry.conversationId,
            customerId: enquiry.customerId,
            tenantId: enquiry.tenantId,
            enquiryId,
            source: "whatsapp_batch",
            msgType,
          },
          {
            jobId: `inventory-batch-${enquiryId}`,
            removeOnComplete: true,
            removeOnFail: 50,
          }
        );

        logger.info(
          `inquiryBatchWorker: enqueued inventory score for enquiry ${enquiryId} ` +
            `(${rawText.length} chars, images=${imageCount}, voices=${voiceCount}, parts=${parts.length})`
        );
      } catch (error: any) {
        const message = formatUserErrorMessage(error, "Batch OCR failed. Please try again.");
        logger.error(`inquiryBatchWorker failed for enquiry ${enquiryId}: ${error}`);
        await markEnquiryFailed(enquiryId, message);
        throw error;
      }
    });
  },
  {
    connection: redisConnection,
    concurrency: 2,
  }
);
