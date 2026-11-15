import { prisma } from "../lib/prisma";
import { redisConnection } from "../lib/redis";
import { inquiryBatchQueue } from "../jobs/queues";
import { INQUIRY_GROUPING_WINDOW_MS } from "../config/inquiry-grouping";
import { logger } from "../utils/logger";
import { reactivateLostCustomer } from "./automation-guard.service";
import { tenantRedisPrefix } from "./tenant.service";

const LOCK_TTL_SEC = 5;

export interface AttachWhatsappInboundInput {
  tenantId: string;
  customerId: string;
  conversationId: string;
  messageId: string;
  msgType: string;
  content?: string | null;
  mediaUrl?: string | null;
  createdById?: string;
}

export interface AttachWhatsappInboundResult {
  enquiryId: string;
  processAt: Date;
  imageCount: number;
  textCount: number;
  partCount: number;
  isNewEnquiry: boolean;
  conversationId: string;
}

/** @deprecated Prefer attachWhatsappInbound */
export type AttachWhatsappImageInput = AttachWhatsappInboundInput & {
  imageUrl: string;
};
export type AttachWhatsappImageResult = AttachWhatsappInboundResult;

async function acquireCustomerLock(tenantId: string, customerId: string): Promise<boolean> {
  const key = `${tenantRedisPrefix(tenantId)}inquiry:group:lock:${customerId}`;
  const result = await redisConnection.set(key, "1", "EX", LOCK_TTL_SEC, "NX");
  return result === "OK";
}

async function releaseCustomerLock(tenantId: string, customerId: string): Promise<void> {
  const key = `${tenantRedisPrefix(tenantId)}inquiry:group:lock:${customerId}`;
  await redisConnection.del(key);
}

async function getSystemAdminUserId(tenantId: string): Promise<string> {
  const admin = await prisma.user.findFirst({
    where: { role: "ADMIN", isActive: true, tenantId },
    select: { id: true },
  });
  if (!admin) {
    throw new Error(`No active ADMIN user found for tenant ${tenantId}`);
  }
  return admin.id;
}

export async function scheduleBatchProcessing(enquiryId: string, processAt: Date): Promise<void> {
  const delay = Math.max(0, processAt.getTime() - Date.now());
  const jobId = `inquiry-batch-${enquiryId}`;

  const existing = await inquiryBatchQueue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (["delayed", "waiting", "active"].includes(state)) {
      return;
    }
    await existing.remove();
  }

  await inquiryBatchQueue.add(
    "processBatch",
    { enquiryId },
    {
      jobId,
      delay,
      removeOnComplete: true,
      removeOnFail: 50,
    }
  );

  logger.info(`Scheduled inquiry batch job ${jobId} in ${delay}ms`);
}

export async function attachWhatsappInbound(
  input: AttachWhatsappInboundInput
): Promise<AttachWhatsappInboundResult> {
  const {
    tenantId,
    customerId,
    conversationId,
    messageId,
    msgType,
    content,
    mediaUrl,
    createdById,
  } = input;

  const isVoice = (msgType === "voice" || msgType === "audio" || msgType === "ptt") && Boolean(mediaUrl);
  const isImage = msgType === "image" && Boolean(mediaUrl);
  const textContent = (content || "").trim();
  const isText = !isImage && !isVoice && Boolean(textContent);

  if (!isImage && !isText && !isVoice) {
    throw new Error("Inbound message has no text content or image media to attach");
  }

  await reactivateLostCustomer(customerId);

  const existingPart = await prisma.enquiryPart.findUnique({
    where: { messageId },
    include: {
      enquiry: {
        include: {
          _count: { select: { images: true, parts: true } },
          parts: { select: { partType: true } },
        },
      },
    },
  });
  if (existingPart) {
    const textCount = existingPart.enquiry.parts.filter((p) => p.partType === "text").length;
    return {
      enquiryId: existingPart.enquiryId,
      processAt: existingPart.enquiry.processAt!,
      imageCount: existingPart.enquiry._count.images,
      textCount,
      partCount: existingPart.enquiry._count.parts,
      isNewEnquiry: false,
      conversationId: existingPart.enquiry.conversationId,
    };
  }

  // Legacy image-only dedupe (pre-EnquiryPart)
  if (isImage) {
    const existingImage = await prisma.enquiryImage.findUnique({
      where: { messageId },
      include: {
        enquiry: {
          include: {
            _count: { select: { images: true, parts: true } },
            parts: { select: { partType: true } },
          },
        },
      },
    });
    if (existingImage) {
      const textCount = existingImage.enquiry.parts.filter((p) => p.partType === "text").length;
      return {
        enquiryId: existingImage.enquiryId,
        processAt: existingImage.enquiry.processAt!,
        imageCount: existingImage.enquiry._count.images,
        textCount,
        partCount: existingImage.enquiry._count.parts,
        isNewEnquiry: false,
        conversationId: existingImage.enquiry.conversationId,
      };
    }
  }

  let locked = false;
  for (let attempt = 0; attempt < 10; attempt++) {
    locked = await acquireCustomerLock(tenantId, customerId);
    if (locked) break;
    await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
  }
  if (!locked) {
    throw new Error(`Could not acquire grouping lock for customer ${customerId}`);
  }

  try {
    const now = new Date();

    return await prisma
      .$transaction(async (tx) => {
        let enquiry = await tx.enquiry.findFirst({
          where: {
            tenantId,
            customerId,
            status: "WAITING",
            processAt: { gt: now },
          },
          orderBy: { createdAt: "asc" },
          include: {
            _count: { select: { images: true, parts: true } },
            parts: { select: { partType: true } },
          },
        });

        let isNewEnquiry = false;

        if (!enquiry) {
          const adminId = createdById || (await getSystemAdminUserId(tenantId));
          const processAt = new Date(now.getTime() + INQUIRY_GROUPING_WINDOW_MS);

          enquiry = await tx.enquiry.create({
            data: {
              tenantId,
              conversationId,
              customerId,
              createdById: adminId,
              status: "WAITING",
              processAt,
            },
            include: {
              _count: { select: { images: true, parts: true } },
              parts: { select: { partType: true } },
            },
          });
          isNewEnquiry = true;
        }

        const sequence = enquiry._count.parts + 1;

        if (isVoice) {
          await tx.enquiryPart.create({
            data: {
              enquiryId: enquiry.id,
              messageId,
              partType: "voice",
              audioUrl: mediaUrl!,
              sequence,
            },
          });
        } else if (isImage) {
          const pageNumber = enquiry._count.images + 1;
          await tx.enquiryPart.create({
            data: {
              enquiryId: enquiry.id,
              messageId,
              partType: "image",
              imageUrl: mediaUrl!,
              sequence,
            },
          });
          await tx.enquiryImage.create({
            data: {
              enquiryId: enquiry.id,
              messageId,
              imageUrl: mediaUrl!,
              pageNumber,
            },
          });
        } else {
          await tx.enquiryPart.create({
            data: {
              enquiryId: enquiry.id,
              messageId,
              partType: "text",
              content: textContent,
              sequence,
            },
          });
        }

        const imageCount = isImage ? enquiry._count.images + 1 : enquiry._count.images;
        const voiceCount = enquiry.parts.filter((p) => (p as any).partType === "voice").length + (isVoice ? 1 : 0);
        const textCount =
          enquiry.parts.filter((p) => p.partType === "text").length + (isText ? 1 : 0);
        const partCount = sequence;

        return {
          enquiryId: enquiry.id,
          processAt: enquiry.processAt!,
          imageCount,
          textCount,
          partCount,
          isNewEnquiry,
          conversationId: enquiry.conversationId,
        };
      })
      .then(async (result) => {
        if (result.isNewEnquiry) {
          await scheduleBatchProcessing(result.enquiryId, result.processAt);
        }
        return result;
      });
  } finally {
    await releaseCustomerLock(tenantId, customerId);
  }
}

/** Back-compat wrapper used by older callers. */
export async function attachWhatsappImage(
  input: AttachWhatsappImageInput
): Promise<AttachWhatsappImageResult> {
  return attachWhatsappInbound({
    ...input,
    msgType: "image",
    mediaUrl: input.imageUrl,
  });
}

/** Atomically claim a WAITING enquiry whose timer has expired. */
export async function claimWaitingEnquiry(enquiryId: string): Promise<boolean> {
  const result = await prisma.enquiry.updateMany({
    where: {
      id: enquiryId,
      status: "WAITING",
      processAt: { lte: new Date() },
    },
    data: {
      status: "PROCESSING",
      processingError: null,
    },
  });
  return result.count > 0;
}

export async function markEnquiryFailed(enquiryId: string, error: string): Promise<void> {
  await prisma.enquiry.update({
    where: { id: enquiryId },
    data: {
      status: "FAILED",
      processingError: error.slice(0, 2000),
    },
  });
}

export async function findExpiredWaitingEnquiries(limit = 20): Promise<string[]> {
  const rows = await prisma.enquiry.findMany({
    where: {
      status: "WAITING",
      processAt: { lte: new Date() },
    },
    select: { id: true },
    orderBy: { processAt: "asc" },
    take: limit,
  });
  return rows.map((r) => r.id);
}

export async function enqueueExpiredWaitingEnquiries(): Promise<number> {
  const ids = await findExpiredWaitingEnquiries();
  let enqueued = 0;

  for (const enquiryId of ids) {
    const jobId = `inquiry-batch-${enquiryId}`;
    const existing = await inquiryBatchQueue.getJob(jobId);
    if (existing) {
      const state = await existing.getState();
      if (["delayed", "waiting", "active"].includes(state)) {
        continue;
      }
    }

    await inquiryBatchQueue.add(
      "processBatch",
      { enquiryId },
      {
        jobId,
        removeOnComplete: true,
        removeOnFail: 50,
      }
    );
    enqueued++;
  }

  return enqueued;
}

export async function retryFailedBatch(enquiryId: string): Promise<void> {
  const enquiry = await prisma.enquiry.findUnique({
    where: { id: enquiryId },
    include: { _count: { select: { parts: true, images: true } } },
  });

  if (!enquiry) {
    throw new Error("Enquiry not found");
  }
  if (enquiry.status !== "FAILED" && enquiry.status !== "WAITING") {
    throw new Error("Only FAILED or WAITING enquiries can be retried");
  }
  if (enquiry._count.parts === 0 && enquiry._count.images === 0) {
    throw new Error("Enquiry has no inbound parts to process");
  }

  await prisma.enquiry.update({
    where: { id: enquiryId },
    data: { status: "PROCESSING", processingError: null },
  });

  const jobId = `inquiry-batch-${enquiryId}`;
  await inquiryBatchQueue.add(
    "processBatch",
    { enquiryId },
    {
      jobId,
      removeOnComplete: true,
      removeOnFail: 50,
    }
  );
}
