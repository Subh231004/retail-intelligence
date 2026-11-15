import { Request, Response } from "express";
import { prisma } from "../../lib/prisma";
import { env } from "../../config/env";
import { syncInventorySearchText } from "../../services/inventory.service";
import { extractAndMatchProducts } from "../../services/matching.service";
import { matchProductViaPipeline } from "../../services/quotation-pipeline.service";
import { quotationQueue } from "../../jobs/queues";
import { retryFailedBatch } from "../../services/inquiry-grouping.service";
import { logActivity } from "../../utils/activity";
import { logger } from "../../utils/logger";
import { createSystemNotification } from "../../utils/notification";
import { buildInventorySearchText, deriveAliasesFromRaw, formatProductName, normalizeAliasList } from "../../utils/product-normalize";
import { learnFromCorrections, learnFromEnquiry } from "../../services/learning.service";
import { GeminiApiError } from "../../lib/gemini-retry";
import { ProductExtractionError } from "../../services/product-extraction.service";
import { formatUserErrorMessage } from "../../utils/user-error-message";
import { normalizePhoneOrNull } from "../../utils/phone";
import { ensureConversationForCustomer } from "../../services/conversation.service";
import { checkStockForEnquiryItems } from "../../services/stock-check.service";
import {
  toPipelineStageEnum,
  toPipelineStageLabel,
  shouldSkipInquiryFollowup,
} from "../../lib/enquiry-pipeline";
import type { Prisma } from "@prisma/client";
import { cancelPendingInquiryFollowupsForEnquiry, cancelPendingAutomationsForEnquiry } from "../../services/automation-guard.service";
import { triggerGoogleReviewForWonEnquiry } from "../../services/automation.service";

async function enrichEnquiry(enquiryId: string, tenantId: string) {
  const e = await prisma.enquiry.findFirst({
    where: { id: enquiryId, tenantId },
    include: {
      customer: true,
      createdBy: {
        select: { id: true, name: true, email: true, role: true },
      },
      items: {
        orderBy: { createdAt: "asc" },
        include: {
          inventory: {
            include: {
              unitRates: true
            }
          },
        },
      },
      quotation: true,
      conversation: true,
      images: { orderBy: [{ pageNumber: "asc" }, { uploadedAt: "asc" }] },
    },
  });

  // Add matchType to items based on inventory mapping
  if (e && e.items) {
    const remainingSeconds = e.processAt
      ? Math.max(0, Math.ceil((e.processAt.getTime() - Date.now()) / 1000))
      : null;

    // --- Stock check for items with inventoryId ---
    const itemsWithInventory = e.items.filter((item) => item.inventoryId);
    let stockCheckMap = new Map<string, Awaited<ReturnType<typeof checkStockForEnquiryItems>>[0]>();

    if (itemsWithInventory.length > 0) {
      const stockResults = await checkStockForEnquiryItems(tenantId, itemsWithInventory.map((item) => ({
        inventoryId: item.inventoryId!,
        qty: item.qty,
        productName: item.productName,
      })));
      stockCheckMap = new Map(stockResults.map((r) => [r.inventoryId, r]));
    }

    const enriched = {
      ...e,
      pipelineStage: toPipelineStageLabel(e.pipelineStage),
      processAt: e.processAt?.toISOString() || null,
      remainingSeconds,
      imageCount: e.images.length,
      images: e.images.map((img) => ({
        id: img.id,
        pageNumber: img.pageNumber,
        imageUrl: img.imageUrl,
        uploadedAt: img.uploadedAt.toISOString(),
      })),
      items: e.items.map((item: any) => {
        const stockCheck = item.inventoryId ? stockCheckMap.get(item.inventoryId) : null;
        return {
          ...item,
          matchType: item.inventoryId ? (item.confidence >= 0.95 ? "exact" : "fuzzy") : "new",
          matchScore: item.inventoryId ? item.confidence : 0,
          stockCheck: stockCheck ? {
            availableQty: stockCheck.availableQty,
            requestedQty: stockCheck.requestedQty,
            fulfilledQty: stockCheck.fulfilledQty,
            canFulfill: stockCheck.canFulfill,
            isOutOfStock: stockCheck.isOutOfStock,
            useStock: stockCheck.useStock,
            publiclyAvailable: stockCheck.publiclyAvailable,
          } : null,
        };
      }),
    };

    return enriched;
  }

  if (e) {
    return {
      ...e,
      pipelineStage: toPipelineStageLabel(e.pipelineStage),
    };
  }

  return e;
}

export async function createEnquiry(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const { conversationId, customerId, items } = req.body;

  try {
    const conv = await prisma.conversation.findFirst({
      where: { id: conversationId, tenantId },
    });
    if (!conv) {
      return res.status(404).json({ detail: "Conversation not found" });
    }

    const resolvedCustomerId = customerId || conv.customerId;

    const enquiry = await prisma.enquiry.create({
      data: {
        tenantId,
        conversationId,
        customerId: resolvedCustomerId,
        createdById: req.user!.id,
      },
    });

    for (const item of items || []) {
      let rate = item.rate;
      let unit = item.unit;
      let invId = item.inventoryId;
      let autoInvId = item.inventoryId ?? null;
      let matchType = item.matchType;
      let matchScore = item.matchScore;

      if (invId) {
        const inv = await prisma.inventory.findFirst({ where: { id: invId, tenantId } });
        if (rate === undefined || rate === null) rate = inv?.currentRate || null;
        if (!unit) unit = inv?.unit || null;
        if (!matchType) matchType = "exact";
        if (matchScore === undefined || matchScore === null) matchScore = 1.0;
      } else {
        const match = await matchProductViaPipeline({
          name: item.productName,
          qty: parseFloat(item.qty) || 1,
          unit: item.unit || null,
          raw: item.rawText || item.productName,
        });
        autoInvId = match.inventoryId;
        if (rate === undefined || rate === null) rate = match.rate;
        if (!unit) unit = match.unit;
        invId = match.inventoryId;
        if (!matchType) matchType = match.matchType;
        if (matchScore === undefined || matchScore === null) matchScore = match.matchScore;
      }

      await prisma.enquiryItem.create({
        data: {
          enquiryId: enquiry.id,
          inventoryId: invId,
          autoInventoryId: autoInvId,
          rawText: item.rawText || null,
          productName: item.productName,
          qty: parseFloat(item.qty),
          unit,
          rate,
          confidence: parseFloat(item.confidence || 1.0),
        },
      });
    }

    await logActivity(req.user!.id, "create", "enquiry", enquiry.id);
    const enriched = await enrichEnquiry(enquiry.id, tenantId);
    return res.json(enriched);
  } catch (error) {
    logger.error("Error creating enquiry: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function listEnquiries(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const limit = parseInt(req.query.limit as string) || 100;
  const conversationId = req.query.conversationId as string | undefined;

  try {
    const enquiries = await prisma.enquiry.findMany({
      where: conversationId ? { conversationId, tenantId } : { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
      include: {
        customer: true,
        _count: {
          select: { items: true, images: true },
        },
      },
    });

    const now = Date.now();
    const result = enquiries.map((e) => ({
      id: e.id,
      conversationId: e.conversationId,
      customerId: e.customerId,
      status: e.status,
      pipelineStage: toPipelineStageLabel(e.pipelineStage),
      createdById: e.createdById,
      finalizedAt: e.finalizedAt?.toISOString() || null,
      processAt: e.processAt?.toISOString() || null,
      remainingSeconds: e.processAt
        ? Math.max(0, Math.ceil((e.processAt.getTime() - now) / 1000))
        : null,
      processingError: e.processingError || null,
      createdAt: e.createdAt.toISOString(),
      updatedAt: e.updatedAt.toISOString(),
      customer: e.customer,
      itemsCount: e._count.items,
      imageCount: e._count.images,
    }));

    return res.json({ items: result });
  } catch (error) {
    logger.error("Error listing enquiries: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function getEnquiry(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const { id } = req.params;

  try {
    const enriched = await enrichEnquiry(id, tenantId);
    if (!enriched) {
      return res.status(404).json({ detail: "Enquiry not found" });
    }
    return res.json(enriched);
  } catch (error) {
    logger.error(`Error retrieving enquiry ${id}: ` + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

async function replaceEnquiryItems(enquiryId: string, items: any[]) {
  await prisma.enquiryItem.deleteMany({ where: { enquiryId } });

  for (const item of items || []) {
    if (!item.productName?.trim()) continue;

    await prisma.enquiryItem.create({
      data: {
        enquiryId,
        inventoryId: item.inventoryId || null,
        autoInventoryId: item.autoInventoryId ?? item.inventoryId ?? null,
        rawText: item.rawText || null,
        productName: formatProductName(item.productName),
        qty: parseFloat(String(item.qty ?? 0)) || 0,
        unit: item.unit || null,
        rate: item.rate !== undefined && item.rate !== null && item.rate !== "" ? parseFloat(String(item.rate)) : null,
        confidence: parseFloat(String(item.confidence ?? 1.0)),
      },
    });
  }
}

async function ensureInventoryForNewItems(enquiryId: string, tenantId: string) {
  const items = await prisma.enquiryItem.findMany({
    where: { enquiryId, inventoryId: null },
  });

  for (const item of items) {
    const name = formatProductName(item.productName?.trim() || "");
    if (!name) continue;

    let inv = await prisma.inventory.findFirst({
      where: { tenantId, name: { equals: name, mode: "insensitive" } },
    });

    if (!inv) {
      const aliases = deriveAliasesFromRaw(name, item.rawText);
      try {
        inv = await prisma.inventory.create({
          data: {
            tenantId,
            name,
            unit: item.unit || null,
            currentRate: item.rate ?? null,
            aliases,
            searchText: buildInventorySearchText(name, aliases, item.unit || null),
          },
        });
      } catch (error: any) {
        if (error?.code === "P2002") {
          inv = await prisma.inventory.findFirst({
            where: { tenantId, name: { equals: name, mode: "insensitive" } },
          });
        }
        if (!inv) throw error;
      }
    } else {
      const aliases = normalizeAliasList(name, [...inv.aliases, ...deriveAliasesFromRaw(name, item.rawText)]);
      if (JSON.stringify(aliases) !== JSON.stringify(inv.aliases)) {
        await prisma.inventory.update({
          where: { id: inv.id },
          data: { aliases },
        });
        await syncInventorySearchText(inv.id, inv.name, aliases, inv.unit);
      }

      if (item.rate != null && inv.currentRate == null) {
        await prisma.inventory.update({
          where: { id: inv.id },
          data: {
            currentRate: item.rate,
            unit: item.unit || inv.unit,
          },
        });
        await syncInventorySearchText(inv.id, inv.name, aliases, item.unit || inv.unit);
      }
    }

    await prisma.enquiryItem.update({
      where: { id: item.id },
      data: { inventoryId: inv.id, productName: name },
    });
  }
}

export async function updateEnquiry(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const { id } = req.params;
  const {
    items,
    gstPercent,
    gstMode,
    deliveryCharge,
    billCustomerName,
    billCustomerPhone,
    billCustomerCompany,
  } = req.body;

  try {
    const e = await prisma.enquiry.findFirst({ where: { id, tenantId } });
    if (!e) {
      return res.status(404).json({ detail: "Enquiry not found" });
    }

    if (e.status === "IGNORED") {
      return res.status(400).json({ detail: "Cannot edit an ignored enquiry" });
    }

    if (e.status === "WAITING" || e.status === "PROCESSING") {
      return res.status(400).json({ detail: "Cannot edit an enquiry while images are being collected or processed" });
    }

    if (e.status === "FAILED") {
      return res.status(400).json({ detail: "Retry processing before editing a failed enquiry" });
    }

    if (Array.isArray(items)) {
      const oldItems = await prisma.enquiryItem.findMany({ where: { enquiryId: id } });
      await replaceEnquiryItems(id, items);
      if (e.status !== "FINALIZED" && e.status !== "SENT") {
        await learnFromCorrections(id, oldItems, items);
      }
    }

    const updateData: Record<string, unknown> = {};
    if (gstPercent !== undefined) {
      const parsed = parseFloat(String(gstPercent));
      updateData.gstPercent = Number.isFinite(parsed) ? parsed : 18;
    }
    if (gstMode !== undefined) {
      updateData.gstMode = gstMode === "inclusive" ? "inclusive" : "exclusive";
    }
    if (deliveryCharge !== undefined) {
      const parsed = parseFloat(String(deliveryCharge));
      updateData.deliveryCharge = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    }
    if (billCustomerName !== undefined) {
      updateData.billCustomerName = billCustomerName?.trim() || null;
    }
    if (billCustomerPhone !== undefined) {
      updateData.billCustomerPhone = normalizePhoneOrNull(billCustomerPhone);
    }
    if (billCustomerCompany !== undefined) {
      updateData.billCustomerCompany = billCustomerCompany?.trim() || null;
    }

    if (Object.keys(updateData).length > 0 || Array.isArray(items)) {
      const nextStatus =
        e.status === "FINALIZED" || e.status === "SENT" ? e.status : "REVIEW";
      await prisma.enquiry.update({
        where: { id },
        data: {
          ...updateData,
          status: nextStatus,
        },
      });
    }

    await logActivity(req.user!.id, "update", "enquiry", id);
    const enriched = await enrichEnquiry(id, tenantId);
    return res.json(enriched);
  } catch (error) {
    logger.error(`Error updating enquiry ${id}: ` + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function finalizeEnquiry(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const { id } = req.params;
  const parsedGst = parseFloat(String(req.body?.gstPercent ?? req.query.gstPercent ?? 18));
  const gstPercent = Number.isFinite(parsedGst) ? parsedGst : 18;
  const gstMode = req.body?.gstMode === "inclusive" ? "inclusive" : "exclusive";
  const parsedDelivery = parseFloat(String(req.body?.deliveryCharge ?? 0));
  const deliveryCharge = Number.isFinite(parsedDelivery) && parsedDelivery > 0 ? parsedDelivery : 0;
  const {
    items,
    billCustomerName,
    billCustomerPhone,
    billCustomerCompany,
  } = req.body ?? {};

  try {
    const e = await prisma.enquiry.findFirst({
      where: { id, tenantId },
      include: { items: true },
    });
    if (!e) {
      return res.status(404).json({ detail: "Enquiry not found" });
    }

    if (e.status === "IGNORED") {
      return res.status(400).json({ detail: "Ignored enquiries cannot be finalized" });
    }

    if (e.status === "WAITING" || e.status === "PROCESSING") {
      return res.status(400).json({ detail: "Cannot finalize while images are being collected or processed" });
    }

    if (e.status === "FAILED") {
      return res.status(400).json({ detail: "Retry processing before finalizing a failed enquiry" });
    }

    if (e.status === "FINALIZED" || e.status === "SENT") {
      return res.status(400).json({ detail: "Enquiry already finalized" });
    }

    // Persist latest edits atomically before generating quotation
    if (Array.isArray(items)) {
      await replaceEnquiryItems(id, items);
    }

    const refreshed = await prisma.enquiry.findFirst({
      where: { id, tenantId },
      include: { items: true },
    });

    if (!refreshed || refreshed.items.length === 0) {
      return res.status(400).json({ detail: "Enquiry has no items to finalize" });
    }

    // Strict guard: block new products not in inventory
    const newItems = refreshed.items.filter((it: any) => !it.inventoryId);
    if (newItems.length > 0) {
      const names = newItems.map((it: any) => it.productName).join(", ");
      return res.status(400).json({
        detail: `New products not in inventory: ${names}. Add to inventory or remove from quotation.`,
      });
    }

    // Strict guard: block insufficient stock
    const stockCheckResults = await checkStockForEnquiryItems(
      tenantId,
      refreshed.items
        .filter((it: any) => it.inventoryId)
        .map((it: any) => ({
          inventoryId: it.inventoryId!,
          qty: it.qty,
          productName: it.productName,
        }))
    );
    const insufficient = stockCheckResults.filter((r) => r.useStock && !r.canFulfill);
    if (insufficient.length > 0) {
      const msg = insufficient
        .map((r) => `${r.productName} — requested ${r.requestedQty}, available ${r.availableQty}. Adjust qty to ${r.availableQty} or restock.`)
        .join("; ");
      return res.status(400).json({ detail: `Insufficient stock: ${msg}` });
    }

    // Learn durable mappings from user-confirmed enquiry lines
    await learnFromEnquiry(id, "FINALIZE");

    await prisma.enquiry.update({
      where: { id },
      data: {
        status: "FINALIZED",
        finalizedAt: new Date(),
        gstPercent,
        gstMode,
        deliveryCharge,
        billCustomerName: billCustomerName?.trim() || undefined,
        billCustomerPhone: normalizePhoneOrNull(billCustomerPhone) || undefined,
        billCustomerCompany: billCustomerCompany?.trim() || undefined,
      },
    });

    let bullJobId = `quote-${id}`;
    const existingQuoteJob = await quotationQueue.getJob(bullJobId);
    if (existingQuoteJob) {
      const state = await existingQuoteJob.getState();
      if (state === "active") {
        const started = existingQuoteJob.processedOn;
        if (started && Date.now() - started > 5 * 60 * 1000) {
          await existingQuoteJob.remove();
          bullJobId = `quote-${id}-${Date.now()}`;
        }
      } else if (["completed", "failed", "waiting", "delayed"].includes(state)) {
        await existingQuoteJob.remove();
      }
    }

    await quotationQueue.add(
      "generate",
      { enquiryId: id, gstPercent, gstMode },
      { jobId: bullJobId, removeOnComplete: true }
    );

    await logActivity(req.user!.id, "finalize", "enquiry", id);
    return res.json({ ok: true, enquiryId: id, quotationPending: true });
  } catch (error: any) {
    logger.error(`Error finalizing enquiry ${id}: ` + error);
    const message =
      env.NODE_ENV === "development" && error?.message
        ? `Finalize failed: ${error.message}`
        : "Internal server error";
    return res.status(500).json({ detail: message });
  }
}

export async function reparseSourceData(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const { id } = req.params;
  const { rawText } = req.body;

  try {
    const enquiry = await prisma.enquiry.findFirst({
      where: { id, tenantId },
      include: { items: true },
    });

    if (!enquiry) {
      return res.status(404).json({ detail: "Enquiry not found" });
    }

    if (enquiry.status !== "DRAFT" && enquiry.status !== "IGNORED") {
      return res.status(400).json({ detail: "Can only reparse DRAFT or IGNORED enquiries" });
    }

    const textToParse = rawText || enquiry.sourceData;
    if (!textToParse) {
      return res.status(400).json({ detail: "No source data to parse" });
    }

    // Extract and match products from raw text
    const matchedItems = await extractAndMatchProducts(textToParse);

    // Delete existing items
    await prisma.enquiryItem.deleteMany({
      where: { enquiryId: id },
    });

    // Create new items
    for (const item of matchedItems) {
      await prisma.enquiryItem.create({
        data: {
          enquiryId: id,
          inventoryId: item.inventoryId,
          autoInventoryId: item.inventoryId,
          productName: item.matchedName || item.product,
          qty: item.qty,
          unit: item.unit || "Pcs",
          rate: item.rate,
          confidence: item.confidence,
          rawText: item.raw,
        },
      });
    }

    // Update source data and promote IGNORED → DRAFT if items found
    const updateData: { sourceData?: string; status?: "DRAFT" } = {};
    if (rawText) {
      updateData.sourceData = rawText;
    }
    if (matchedItems.length > 0 && enquiry.status === "IGNORED") {
      updateData.status = "DRAFT";
    }

    if (Object.keys(updateData).length > 0) {
      await prisma.enquiry.update({
        where: { id },
        data: updateData,
      });
    }

    await logActivity(req.user!.id, "reparse", "enquiry", id);
    
    const enriched = await enrichEnquiry(id, tenantId);
    return res.json(enriched);
  } catch (error: any) {
    logger.error(`Error reparsing enquiry ${id}: ` + error);
    const retryable =
      error instanceof GeminiApiError
        ? error.retryable
        : error instanceof ProductExtractionError
          ? error.retryable
          : false;
    const status = retryable ? 503 : 500;
    return res.status(status).json({
      detail: formatUserErrorMessage(error, "Gemini processing failed. Please try again."),
      retryable,
    });
  }
}

export async function retryEnquiryBatch(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const { id } = req.params;

  try {
    const existing = await prisma.enquiry.findFirst({ where: { id, tenantId } });
    if (!existing) {
      return res.status(404).json({ detail: "Enquiry not found" });
    }

    await retryFailedBatch(id);
    const enriched = await enrichEnquiry(id, tenantId);
    return res.json(enriched);
  } catch (error: any) {
    logger.error(`Error retrying enquiry batch ${id}: ${error}`);
    return res.status(400).json({ detail: error?.message || "Failed to retry batch processing" });
  }
}

function serializeBoardEnquiry(e: {
  id: string;
  status: string;
  pipelineStage: import("@prisma/client").EnquiryPipelineStage;
  processingError: string | null;
  createdAt: Date;
  updatedAt: Date;
  customer: {
    id: string;
    name: string | null;
    phone: string;
    company: string | null;
  };
  _count: { items: number };
}) {
  return {
    id: e.id,
    status: e.status,
    pipelineStage: toPipelineStageLabel(e.pipelineStage),
    processingError: e.processingError,
    createdAt: e.createdAt.toISOString(),
    updatedAt: e.updatedAt.toISOString(),
    itemsCount: e._count.items,
    canRetry: e.status === "FAILED",
    customer: {
      id: e.customer.id,
      name: e.customer.name,
      phone: e.customer.phone,
      company: e.customer.company,
    },
  };
}

/** Kanban board: all non-ignored enquiries with customer summary. */
export async function listEnquiryBoard(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const q = ((req.query.q as string) || "").trim().toLowerCase();

  try {
    const where: Prisma.EnquiryWhereInput = {
      tenantId,
      status: { not: "IGNORED" },
    };

    if (q) {
      where.OR = [
        { id: { contains: q, mode: "insensitive" } },
        { customer: { name: { contains: q, mode: "insensitive" } } },
        { customer: { phone: { contains: q, mode: "insensitive" } } },
        { customer: { company: { contains: q, mode: "insensitive" } } },
      ];
    }

    const enquiries = await prisma.enquiry.findMany({
      where,
      orderBy: { updatedAt: "desc" },
      include: {
        customer: {
          select: { id: true, name: true, phone: true, company: true },
        },
        _count: { select: { items: true } },
      },
    });

    return res.json({
      items: enquiries.map(serializeBoardEnquiry),
    });
  } catch (error) {
    logger.error("Error listing enquiry board: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function updateEnquiryPipelineStage(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const { id } = req.params;
  const stageLabel = String(req.body?.stage || "").trim();
  const stageEnum = toPipelineStageEnum(stageLabel);

  if (!stageEnum) {
    return res.status(400).json({ detail: "Invalid pipeline stage" });
  }

  try {
    const existing = await prisma.enquiry.findFirst({ where: { id, tenantId } });
    if (!existing) {
      return res.status(404).json({ detail: "Enquiry not found" });
    }
    if (existing.status === "IGNORED") {
      return res.status(400).json({ detail: "Ignored enquiries cannot be moved on the pipeline" });
    }

    const updated = await prisma.enquiry.update({
      where: { id },
      data: { pipelineStage: stageEnum },
      include: {
        customer: {
          select: { id: true, name: true, phone: true, company: true },
        },
        _count: { select: { items: true } },
      },
    });

    if (stageEnum === "Lost" || stageEnum === "Won") {
      try {
        await cancelPendingAutomationsForEnquiry(
          id,
          stageEnum === "Lost" ? "enquiry_stage_lost" : "enquiry_stage_won"
        );
      } catch (err) {
        logger.warn(`cancelPendingAutomationsForEnquiry failed for ${id}: ${err}`);
      }
    } else if (shouldSkipInquiryFollowup(stageEnum)) {
      // Negotiation — cancel inquiry follow-ups only
      try {
        await cancelPendingInquiryFollowupsForEnquiry(
          id,
          `enquiry_stage_${stageEnum.toLowerCase()}`
        );
      } catch (err) {
        logger.warn(`cancelPendingInquiryFollowupsForEnquiry failed for ${id}: ${err}`);
      }
    }

    if (stageEnum === "Won" && existing.pipelineStage !== "Won") {
      try {
        const result = await triggerGoogleReviewForWonEnquiry(id);
        logger.info(
          `google review after enquiry Won ${id}: queued=${result.queued} skipped=${result.skipped}`
        );
      } catch (err) {
        logger.warn(`google review trigger failed for enquiry ${id}: ${err}`);
      }
    }

    await logActivity(req.user!.id, "update", "enquiry_pipeline", id);

    return res.json(serializeBoardEnquiry(updated));
  } catch (error) {
    logger.error(`Error updating enquiry pipeline stage ${id}: ` + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

/**
 * Create a separate enquiry for another customer (full content clone).
 * Does not send WhatsApp — only duplicates enquiry content.
 */
export async function cloneEnquiryToCustomer(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const { id } = req.params;
  const customerId = String(req.body?.customerId || "").trim();
  const confirmed = req.body?.confirmed === true;

  if (!confirmed) {
    return res.status(400).json({
      detail: "Confirmation required. Set confirmed: true after the user checks the acknowledgment.",
    });
  }
  if (!customerId) {
    return res.status(400).json({ detail: "customerId is required" });
  }

  try {
    const source = await prisma.enquiry.findFirst({
      where: { id, tenantId },
      include: {
        items: true,
        images: { orderBy: [{ pageNumber: "asc" }, { uploadedAt: "asc" }] },
        parts: { orderBy: { sequence: "asc" } },
      },
    });
    if (!source) {
      return res.status(404).json({ detail: "Enquiry not found" });
    }

    const targetCustomer = await prisma.customer.findFirst({
      where: { id: customerId, tenantId },
    });
    if (!targetCustomer) {
      return res.status(404).json({ detail: "Customer not found" });
    }

    const conversation = await ensureConversationForCustomer(targetCustomer.id);

    const partText = source.parts
      .filter((p) => p.partType === "text" && p.content?.trim())
      .map((p) => p.content!.trim())
      .join("\n\n");
    const mergedSourceData = [source.sourceData?.trim(), partText].filter(Boolean).join("\n\n") || null;

    const clone = await prisma.$transaction(async (tx) => {
      const created = await tx.enquiry.create({
        data: {
          tenantId,
          conversationId: conversation.id,
          customerId: targetCustomer.id,
          createdById: req.user!.id,
          status: "DRAFT",
          pipelineStage: "New",
          clonedFromEnquiryId: source.id,
          sourceData: mergedSourceData,
          gstPercent: source.gstPercent,
          gstMode: source.gstMode,
          deliveryCharge: source.deliveryCharge,
          billCustomerName: targetCustomer.name,
          billCustomerPhone: targetCustomer.phone,
          billCustomerCompany: targetCustomer.company,
        },
      });

      if (source.items.length) {
        await tx.enquiryItem.createMany({
          data: source.items.map((item) => ({
            enquiryId: created.id,
            inventoryId: item.inventoryId,
            autoInventoryId: item.autoInventoryId,
            rawText: item.rawText,
            productName: item.productName,
            qty: item.qty,
            unit: item.unit,
            rate: item.rate,
            confidence: item.confidence,
          })),
        });
      }

      for (const img of source.images) {
        await tx.enquiryImage.create({
          data: {
            enquiryId: created.id,
            messageId: null,
            imageUrl: img.imageUrl,
            pageNumber: img.pageNumber,
          },
        });
      }

      return created;
    });

    await logActivity(req.user!.id, "create", "enquiry_clone", clone.id);

    const enriched = await enrichEnquiry(clone.id, tenantId);
    return res.status(201).json(enriched);
  } catch (error) {
    logger.error(`Error cloning enquiry ${id}: ` + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

