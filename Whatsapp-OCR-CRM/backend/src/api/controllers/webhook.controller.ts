import { Request, Response } from "express";
import axios from "axios";
import crypto from "crypto";
import { prisma } from "../../lib/prisma";
import { upload } from "../../lib/s3";
import { attachWhatsappInbound } from "../../services/inquiry-grouping.service";
import { verifyMsg91Signature } from "../../lib/msg91";
import { env } from "../../config/env";
import { logger } from "../../utils/logger";
import { normalizePhone } from "../../utils/phone";
import {
  ensureConversationForCustomer,
  findOrCreateCustomerByPhone,
} from "../../services/conversation.service";
import {
  claimInboundDedup,
  collectInboundDedupeKeys,
  normalizeMessageContent,
  parseMsg91Inbound,
} from "../../utils/webhook-dedup";
import {
  getTenantByIntegratedNumber,
  getTenantById,
  resolveDefaultTenantId,
  resolveWhatsAppCredentials,
  tenantS3Prefix,
} from "../../services/tenant.service";
import { runWithTenantAsync } from "../../lib/tenant-context";

async function findRecentDuplicateMessage(
  conversationId: string,
  msgType: string,
  content: string | null,
  sourceMediaUrl: string | null
) {
  const since = new Date(Date.now() - 120_000);
  const trimmed = normalizeMessageContent(content);

  if (trimmed) {
    const recent = await prisma.whatsappMessage.findMany({
      where: {
        conversationId,
        direction: "INBOUND",
        type: msgType,
        createdAt: { gte: since },
      },
      orderBy: { createdAt: "desc" },
      take: 10,
    });
    const dup = recent.find((m) => normalizeMessageContent(m.content) === trimmed);
    if (dup) return dup;
  }

  if (sourceMediaUrl) {
    return prisma.whatsappMessage.findFirst({
      where: {
        conversationId,
        direction: "INBOUND",
        type: msgType,
        createdAt: { gte: since },
        OR: [{ mediaUrl: sourceMediaUrl }, { content: sourceMediaUrl }],
      },
      orderBy: { createdAt: "desc" },
    });
  }

  return null;
}

async function resolveWebhookTenantId(payload: Record<string, unknown>): Promise<string> {
  const candidates = [
    payload.integrated_number,
    payload.integratedNumber,
    (payload as any)?.data?.integrated_number,
    (payload as any)?.recipient,
  ]
    .filter(Boolean)
    .map(String);

  for (const raw of candidates) {
    const cfg = await getTenantByIntegratedNumber(raw);
    if (cfg?.tenantId) return cfg.tenantId;
  }

  throw Object.assign(new Error("Unknown integrated number"), { statusCode: 400 });
}

async function assertTenantAcceptsWebhooks(tenantId: string): Promise<void> {
  const tenant = await getTenantById(tenantId);
  if (!tenant?.isActive) {
    throw Object.assign(new Error("Tenant suspended"), { statusCode: 503 });
  }
}

async function verifyInboundWebhookSignature(
  req: Request,
  payload: Record<string, unknown>
): Promise<boolean> {
  const signature = req.headers["x-msg91-signature"] as string;
  const isMock = process.env.MSG91_MOCK !== "0";
  if (isMock) return true;

  const tenantId = await resolveWebhookTenantId(payload);
  await assertTenantAcceptsWebhooks(tenantId);

  const creds = await resolveWhatsAppCredentials(tenantId);
  return (
    !!signature &&
    verifyMsg91Signature((req as { rawBody?: Buffer }).rawBody!, signature, creds.msg91WebhookSecret)
  );
}

async function verifyOutboundDlrSignature(req: Request, payload: Record<string, unknown>): Promise<boolean> {
  const signature = req.headers["x-msg91-signature"] as string;
  const isMock = process.env.MSG91_MOCK !== "0";
  if (isMock) return true;
  if (!signature) return false;

  const rawBody = (req as { rawBody?: Buffer }).rawBody;
  if (!rawBody) return false;

  const { resolveOutboundMessageForSignature } = await import(
    "../../services/message-delivery.service"
  );
  const resolved = await resolveOutboundMessageForSignature(payload);

  if (resolved) {
    const creds = await resolveWhatsAppCredentials(resolved.tenantId);
    return verifyMsg91Signature(rawBody, signature, creds.msg91WebhookSecret);
  }

  const shouldSkip = env.MSG91_WEBHOOK_SECRET === "skip" || env.MSG91_WEBHOOK_SECRET.includes("dummy");
  if (shouldSkip) return true;

  // Could not resolve a tenant; fall back to the global webhook secret.
  return verifyMsg91Signature(rawBody, signature, env.MSG91_WEBHOOK_SECRET);
}

async function upsertInboundMessage(
  tenantId: string,
  phone: string,
  name: string | null,
  msgType: string,
  content: string | null,
  mediaUrl: string | null,
  waMessageId: string | null,
  sourceMediaUrl: string | null
) {
  const normalizedPhone = normalizePhone(phone);

  if (waMessageId) {
    const existing = await prisma.whatsappMessage.findFirst({
      where: { tenantId, waMessageId, direction: "INBOUND" },
      include: {
        conversation: { include: { customer: true } },
      },
    });
    if (existing) {
      logger.info(`Skipping duplicate inbound webhook (waMessageId=${waMessageId})`);
      return {
        customer: existing.conversation.customer,
        conversation: existing.conversation,
        message: existing,
        duplicate: true as const,
      };
    }
  }

  let customer = await findOrCreateCustomerByPhone(normalizedPhone, { name });
  if (name && !customer.name) {
    customer = await prisma.customer.update({
      where: { id: customer.id },
      data: { name },
    });
  }

  const conversation = await ensureConversationForCustomer(customer.id);

  const recentDuplicate = await findRecentDuplicateMessage(
    conversation.id,
    msgType,
    content,
    sourceMediaUrl
  );
  if (recentDuplicate) {
    logger.info(
      `Skipping recent duplicate inbound message in conversation ${conversation.id} (messageId=${recentDuplicate.id})`
    );
    return {
      customer,
      conversation,
      message: recentDuplicate,
      duplicate: true as const,
    };
  }

  const message = await prisma.whatsappMessage.create({
    data: {
      tenantId,
      conversationId: conversation.id,
      direction: "INBOUND",
      type: msgType,
      content,
      mediaUrl,
      waMessageId,
    },
  });

  await prisma.conversation.update({
    where: { id: conversation.id },
    data: { lastMessageAt: new Date() },
  });

  return { customer, conversation, message, duplicate: false as const };
}

async function loadWaitingEnquiryPayload(enquiryId: string) {
  const enquiry = await prisma.enquiry.findUnique({
    where: { id: enquiryId },
    include: {
      images: { orderBy: [{ pageNumber: "asc" }, { uploadedAt: "asc" }] },
      parts: { orderBy: [{ sequence: "asc" }, { createdAt: "asc" }] },
    },
  });
  if (!enquiry) return null;

  const remainingSeconds = enquiry.processAt
    ? Math.max(0, Math.ceil((enquiry.processAt.getTime() - Date.now()) / 1000))
    : 0;

  const textCount = enquiry.parts.filter((p) => p.partType === "text").length;

  return {
    enquiryId: enquiry.id,
    status: enquiry.status,
    processAt: enquiry.processAt?.toISOString() || null,
    remainingSeconds,
    imageCount: enquiry.images.length,
    textCount,
    partCount: enquiry.parts.length,
    images: enquiry.images.map((img) => ({
      id: img.id,
      pageNumber: img.pageNumber,
      imageUrl: img.imageUrl,
      uploadedAt: img.uploadedAt.toISOString(),
    })),
    conversationId: enquiry.conversationId,
    customerId: enquiry.customerId,
  };
}

async function routeInboundProcessing(opts: {
  io: any;
  tenantId: string;
  conversation: { id: string };
  customer: { id: string; tenantId: string };
  message: { id: string };
  msgType: string;
  content: string | null;
  mediaUrl: string | null;
  preview: string;
}) {
  const { io, tenantId, conversation, customer, message, msgType, content, mediaUrl, preview } =
    opts;

  const isVoice = (msgType === "voice" || msgType === "audio" || msgType === "ptt") && Boolean(mediaUrl);
  const isImage = msgType === "image" && Boolean(mediaUrl);
  const hasText = Boolean(normalizeMessageContent(content));
  if (!isImage && !isVoice && !hasText) {
    logger.info(`Skipping non-groupable inbound message ${message.id} (type=${msgType})`);
    if (io) {
      io.to(`conversation:${conversation.id}`).emit("new_message", message);
      io.emit("inbox_update", {
        conversationId: conversation.id,
        customerId: customer.id,
        lastMessagePreview: preview,
      });
    }
    return {
      ok: true,
      conversationId: conversation.id,
      messageId: message.id,
      skipped: true,
    };
  }

  const admin = await prisma.user.findFirst({
    where: { role: "ADMIN", isActive: true, tenantId },
    select: { id: true },
  });

  const voiceType = (msgType === "voice" || msgType === "audio" || msgType === "ptt") ? "voice" : null;
  const result = await attachWhatsappInbound({
    tenantId,
    customerId: customer.id,
    conversationId: conversation.id,
    messageId: message.id,
    msgType: voiceType || (isImage ? "image" : "text"),
    content,
    mediaUrl,
    createdById: admin?.id,
  });

  const payload = await loadWaitingEnquiryPayload(result.enquiryId);

  if (io) {
    io.to(`conversation:${conversation.id}`).emit("new_message", message);
    if (payload) {
      if (result.isNewEnquiry) {
        io.to(`conversation:${conversation.id}`).emit("enquiry_waiting", payload);
      } else {
        io.to(`conversation:${conversation.id}`).emit("enquiry_part_added", payload);
        // Back-compat for clients listening for image-only event
        if (isImage) {
          io.to(`conversation:${conversation.id}`).emit("enquiry_image_added", payload);
        }
      }
    }
    io.emit("inbox_update", {
      conversationId: conversation.id,
      customerId: customer.id,
      lastMessagePreview: preview,
    });
  }

  return {
    ok: true,
    conversationId: conversation.id,
    messageId: message.id,
    enquiryId: result.enquiryId,
    grouped: true,
    imageCount: result.imageCount,
    textCount: result.textCount,
    partCount: result.partCount,
  };
}

export async function msg91Webhook(req: Request, res: Response) {
  logger.info(`Received Webhook request: Headers=${JSON.stringify(req.headers)}, Body=${JSON.stringify(req.body)}`);
  const signature = req.headers["x-msg91-signature"] as string;
  const isMock = process.env.MSG91_MOCK !== "0";
  const payload = req.body as Record<string, unknown>;

  const {
    isOutboundDeliveryPayload,
    applyOutboundDeliveryReport,
    asWebhookPayloadList,
  } = await import("../../services/message-delivery.service");

  const events = asWebhookPayloadList(payload);
  const outboundEvents = events.filter((event) => isOutboundDeliveryPayload(event));
  const isOutboundDlr = outboundEvents.length > 0;

  if (!isMock) {
    const shouldSkip = env.MSG91_WEBHOOK_SECRET === "skip" || env.MSG91_WEBHOOK_SECRET.includes("dummy");
    if (!shouldSkip) {
      if (isOutboundDlr) {
        const validSig = await verifyOutboundDlrSignature(req, payload);
        if (!validSig) {
          logger.warn(`Rejected outbound DLR webhook: missing or invalid MSG91 signature`);
          return res.status(401).json({ detail: "Invalid signature" });
        }
      } else {
        try {
          const validSig = await verifyInboundWebhookSignature(req, payload);
          if (!validSig) {
            return res.status(401).json({ detail: "Invalid signature" });
          }
        } catch (err: unknown) {
          const statusCode = (err as { statusCode?: number }).statusCode;
          if (statusCode === 503) {
            return res.status(503).json({ detail: "Tenant suspended" });
          }
          if (statusCode === 400) {
            return res.status(400).json({ detail: "Unknown integrated number" });
          }
          throw err;
        }
      }
    }
  }

  // Outbound delivery reports (Sent/Delivered/Read/Failed) — do not treat as inbound chat
  if (isOutboundDlr) {
    try {
      const results = [];
      for (const event of outboundEvents) {
        results.push(await applyOutboundDeliveryReport(event));
      }
      return res.json({
        ok: true,
        kind: "outbound_dlr",
        count: results.length,
        results,
      });
    } catch (dlrError) {
      logger.error(`Outbound DLR handling failed: ${dlrError}`);
      // Still ack 200 so MSG91 does not pause the webhook; log for ops.
      return res.json({ ok: false, kind: "outbound_dlr", detail: "processing_error" });
    }
  }

  const { phone, msgType, name, content, sourceMediaUrl, waMessageId } = parseMsg91Inbound(payload);

  if (!phone) {
    logger.warn("Webhook request rejected: phone/customerNumber is missing");
    return res.status(400).json({ detail: "Missing phone" });
  }

  const hasContent = Boolean(normalizeMessageContent(content));
  const hasMedia = Boolean(sourceMediaUrl);
  if (!hasContent && !hasMedia) {
    logger.info(`Ignoring empty inbound webhook from ${phone} (no text or media)`);
    return res.json({ ok: true, ignored: true, reason: "empty_payload" });
  }

  let tenantId: string;
  try {
    tenantId = await resolveWebhookTenantId(payload);
  } catch {
    logger.warn("Webhook request rejected: unknown integrated number");
    return res.status(400).json({ detail: "Unknown integrated number" });
  }

  try {
    await assertTenantAcceptsWebhooks(tenantId);
  } catch {
    return res.status(503).json({ detail: "Tenant suspended" });
  }

  const dedupeKeys = collectInboundDedupeKeys({
    waMessageId,
    phone,
    msgType,
    content,
    sourceMediaUrl,
    rawBody: (req as { rawBody?: Buffer }).rawBody,
  }).map((k) => `t:${tenantId}:${k}`);

  if (!(await claimInboundDedup(dedupeKeys))) {
    logger.info(`Duplicate inbound webhook suppressed (keys=${dedupeKeys.join(",")})`);
    return res.json({ ok: true, duplicate: true, dedupeKeys });
  }

  let mediaUrl = sourceMediaUrl;

  try {
    return await runWithTenantAsync(tenantId, async () => {
      if (msgType === "image" && mediaUrl) {
        try {
          const response = await axios.get(mediaUrl, { responseType: "arraybuffer" });
          const buffer = Buffer.from(response.data);
          const today = new Date().toISOString().slice(0, 10);
          const uuid = crypto.randomUUID();
          const key = `${tenantS3Prefix(tenantId)}/uploads/whatsapp/${today}/${uuid}.png`;
          await upload(key, buffer, "image/png");
          mediaUrl = key;
        } catch (err) {
          logger.error("Failed to download or upload webhook media: " + err);
        }
      } else if ((msgType === "voice" || msgType === "audio" || msgType === "ptt") && mediaUrl) {
        try {
          const response = await axios.get(mediaUrl, { responseType: "arraybuffer" });
          const buffer = Buffer.from(response.data);
          const ext = mediaUrl.includes(".mp3") ? "mp3" : mediaUrl.includes(".m4a") ? "m4a" : mediaUrl.includes(".webm") ? "webm" : mediaUrl.includes(".ogg") ? "ogg" : "webm";
          const mime = ext === "mp3" ? "audio/mpeg" : ext === "m4a" ? "audio/mp4" : ext === "webm" ? "audio/webm" : "audio/ogg";
          const today = new Date().toISOString().slice(0, 10);
          const uuid = crypto.randomUUID();
          const key = `${tenantS3Prefix(tenantId)}/uploads/whatsapp/${today}/${uuid}.${ext}`;
          await upload(key, buffer, mime);
          mediaUrl = key;
        } catch (err) {
          logger.error("Failed to download or upload voice media: " + err);
        }
      }

      const { conversation, message, customer, duplicate } = await upsertInboundMessage(
        tenantId,
        phone,
        name,
        msgType,
        content,
        mediaUrl,
        waMessageId,
        sourceMediaUrl
      );

      if (duplicate) {
        return res.json({
          ok: true,
          duplicate: true,
          conversationId: conversation.id,
          messageId: message.id,
        });
      }

      const io = req.app.get("io");
      const result = await routeInboundProcessing({
        io,
        tenantId,
        conversation,
        customer,
        message,
        msgType,
        content,
        mediaUrl,
        preview: content || "[image]",
      });

      return res.json(result);
    });
  } catch (error) {
    logger.error("MSG91 Webhook handler failed: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function simulateInbound(req: Request, res: Response) {
  const { phone, name, type, content, mediaDataUrl, mediaUrl } = req.body;
  const msgType = type || "text";

  let finalMediaUrl = mediaUrl || null;

  try {
    let tenantId =
      (req.user?.tenantId as string | undefined) ||
      (req.tenantId as string | undefined);
    if (!tenantId) {
      if ((req as any).user) {
        return res.status(401).json({ detail: "Tenant context is required" });
      }
      tenantId = await resolveDefaultTenantId();
    }

    return await runWithTenantAsync(tenantId, async () => {
      if (msgType === "image") {
        if (mediaDataUrl && mediaDataUrl.startsWith("data:")) {
          const [header, b64] = mediaDataUrl.split(",");
          const buffer = Buffer.from(b64, "base64");
          const today = new Date().toISOString().slice(0, 10);
          const uuid = crypto.randomUUID();
          const ext = header.includes("jpeg") || header.includes("jpg") ? "jpg" : "png";
          const key = `${tenantS3Prefix(tenantId)}/uploads/whatsapp/${today}/${uuid}.${ext}`;
          await upload(key, buffer, `image/${ext}`);
          finalMediaUrl = key;
        }
      } else if (msgType === "voice" || msgType === "audio") {
        if (mediaDataUrl && mediaDataUrl.startsWith("data:")) {
          const [header, b64] = mediaDataUrl.split(",");
          const buffer = Buffer.from(b64, "base64");
          const ext = header.includes("webm") ? "webm" : header.includes("ogg") ? "ogg" : header.includes("audio/mpeg") ? "mp3" : header.includes("audio/mp4") ? "m4a" : "webm";
          const mime = ext === "webm" ? "audio/webm" : ext === "ogg" ? "audio/ogg" : ext === "mp3" ? "audio/mpeg" : "audio/mp4";
          const today = new Date().toISOString().slice(0, 10);
          const uuid = crypto.randomUUID();
          const key = `${tenantS3Prefix(tenantId)}/uploads/whatsapp/${today}/${uuid}.${ext}`;
          await upload(key, buffer, mime);
          finalMediaUrl = key;
        } else if (mediaUrl) {
          finalMediaUrl = mediaUrl;
        }
      }

      const { conversation, message, customer, duplicate } = await upsertInboundMessage(
        tenantId,
        phone,
        name || null,
        msgType,
        content || null,
        finalMediaUrl,
        `sim-${Date.now()}`,
        mediaUrl || null
      );

      if (duplicate) {
        return res.json({
          ok: true,
          duplicate: true,
          conversationId: conversation.id,
          messageId: message.id,
        });
      }

      const io = req.app.get("io");
      const result = await routeInboundProcessing({
        io,
        tenantId,
        conversation,
        customer,
        message,
        msgType,
        content: content || null,
        mediaUrl: finalMediaUrl,
        preview: content || "[image]",
      });

      return res.json(result);
    });
  } catch (error) {
    logger.error("Webhook simulation failed: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}
