import { prisma } from "../lib/prisma";
import { Prisma } from "@prisma/client";
import { logger } from "../utils/logger";
import { OPEN_PIPELINE_STAGES } from "../config/automation-rules";
import {
  enqueueAutomationJob,
  recordCronTick,
} from "./automation-execution.service";
import { isAutomationBlocked } from "./automation-guard.service";
import { shouldSkipInquiryFollowup } from "../lib/enquiry-pipeline";

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

async function customerRepliedSince(customerId: string, since: Date): Promise<boolean> {
  const conv = await prisma.conversation.findFirst({
    where: { customerId },
    include: {
      messages: {
        where: { direction: "INBOUND", createdAt: { gt: since } },
        take: 1,
      },
    },
  });
  return (conv?.messages?.length ?? 0) > 0;
}

async function getLatestEnquiry(customerId: string) {
  return prisma.enquiry.findFirst({
    where: { customerId },
    orderBy: { createdAt: "desc" },
    include: { quotation: true },
  });
}

async function hasRecentExecution(ruleId: string, customerId: string, since: Date): Promise<boolean> {
  const existing = await prisma.scheduledJob.findFirst({
    where: {
      ruleId,
      customerId,
      status: { in: ["COMPLETED", "PENDING", "PROCESSING"] },
      isTest: false,
      createdAt: { gte: since },
    },
  });
  return !!existing;
}

async function hasPendingFollowupForEnquiry(ruleId: string, enquiryId: string): Promise<boolean> {
  const existing = await prisma.scheduledJob.findFirst({
    where: {
      ruleId,
      enquiryId,
      status: { in: ["PENDING", "PROCESSING"] },
      isTest: false,
    },
  });
  return !!existing;
}

export type TriggerResult = { queued: number; skipped: number };

/**
 * Schedule an inquiry follow-up keyed to a specific enquiry (not the customer pipeline).
 * Skips if the enquiry is already Negotiation / Won / Lost, or customer is Lost/DND.
 */
export async function scheduleInquiryFollowup(
  ruleId: string,
  customerId: string,
  days: number,
  enquiryId: string,
  quotationNumber: string
): Promise<string> {
  const rule = await prisma.automationRule.findUnique({ where: { id: ruleId } });
  const customer = await prisma.customer.findUnique({ where: { id: customerId } });
  if (!rule || !customer) throw new Error("Rule or customer not found");
  if (rule.tenantId !== customer.tenantId) {
    throw new Error("Rule and customer belong to different tenants");
  }
  if (isAutomationBlocked(customer)) {
    logger.info(`Skipping inquiry follow-up for enquiry ${enquiryId}: customer Lost or DND`);
    return "";
  }

  const enquiry = await prisma.enquiry.findFirst({
    where: { id: enquiryId, tenantId: customer.tenantId },
    include: { quotation: true },
  });
  if (!enquiry?.quotation?.sentAt || enquiry.status !== "SENT") {
    throw new Error("Inquiry follow-up requires a sent quotation");
  }
  if (shouldSkipInquiryFollowup(enquiry.pipelineStage)) {
    logger.info(
      `Skipping inquiry follow-up for enquiry ${enquiryId}: pipeline stage ${enquiry.pipelineStage}`
    );
    return "";
  }

  if (await hasPendingFollowupForEnquiry(ruleId, enquiryId)) {
    logger.info(`Skipping inquiry follow-up for enquiry ${enquiryId}: already scheduled`);
    return "";
  }

  const actionParams = rule.actionParams as Record<string, unknown>;
  const templateName = String(actionParams?.templateName || "inquiry_followup");

  const scheduledAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

  const scheduledJob = await prisma.scheduledJob.create({
    data: {
      tenantId: customer.tenantId,
      ruleId,
      customerId,
      enquiryId,
      scheduledAt,
      status: "PENDING",
      metadata: { enquiryId, quotationNumber, templateName } as Prisma.InputJsonValue,
    },
  });

  const companySetting = await prisma.companySetting.findUnique({ where: { tenantId: customer.tenantId } });
  const tenantForName = await prisma.tenant.findUnique({ where: { id: customer.tenantId }, select: { name: true } });
  const companyName = companySetting?.companyName?.trim() || tenantForName?.name || "us";
  const { automationQueue } = await import("../jobs/queues");
  const bullJob = await automationQueue.add(
    "inquiry_followup",
    {
      scheduledJobId: scheduledJob.id,
      ruleId,
      customerId,
      phone: customer.phone,
      templateName,
      variables: [customer.name || "Customer", quotationNumber, companyName],
      enquiryId,
      quotationNumber,
    },
    { delay: days * 24 * 60 * 60 * 1000 }
  );

  await prisma.scheduledJob.update({
    where: { id: scheduledJob.id },
    data: { bullJobId: String(bullJob.id) },
  });

  return scheduledJob.id;
}

export async function triggerPriceDrop(inventoryId: string, oldRate: number, newRate: number) {
  if (newRate >= oldRate) return { queued: 0, skipped: 0 };

  let queued = 0;
  let skipped = 0;

  try {
    const inventory = await prisma.inventory.findUnique({ where: { id: inventoryId } });
    if (!inventory) return { queued, skipped };

    const rules = await prisma.automationRule.findMany({
      where: { tenantId: inventory.tenantId, triggerType: "price_drop_alert", isActive: true },
    });
    if (rules.length === 0) return { queued, skipped };

    const items = await prisma.enquiryItem.findMany({
      where: { inventoryId },
      select: { enquiryId: true },
    });
    const enquiryIds = Array.from(new Set(items.map((it) => it.enquiryId)));
    if (enquiryIds.length === 0) return { queued, skipped };

    const dropPct = oldRate > 0 ? ((oldRate - newRate) / oldRate) * 100 : 0;

    for (const rule of rules) {
      const triggerParams = rule.triggerParams as Record<string, unknown>;
      const threshold = Number(triggerParams?.threshold ?? 0);
      const maxInquiryAgeDays = Number(triggerParams?.maxInquiryAgeDays ?? 30);
      const maxAgeCutoff = daysAgo(maxInquiryAgeDays);

      if (threshold > 0 && dropPct < threshold) continue;

      const actionParams = rule.actionParams as Record<string, unknown>;
      const templateName = String(actionParams?.templateName || "price_drop");

      // Per enquiry in Negotiation that includes this product — not customer CRM stage.
      const enquiries = await prisma.enquiry.findMany({
        where: {
          id: { in: enquiryIds },
          tenantId: inventory.tenantId,
          pipelineStage: "Negotiation",
          status: { notIn: ["IGNORED", "FAILED"] },
          createdAt: { gte: maxAgeCutoff },
        },
        include: {
          customer: true,
        },
      });

      for (const enquiry of enquiries) {
        if (isAutomationBlocked(enquiry.customer)) {
          skipped++;
          continue;
        }

        // Avoid duplicate pending/processing alerts for the same enquiry + product
        const alreadyQueued = await prisma.scheduledJob.findFirst({
          where: {
            ruleId: rule.id,
            enquiryId: enquiry.id,
            status: { in: ["PENDING", "PROCESSING"] },
            isTest: false,
            OR: [
              { metadata: { path: ["inventoryId"], equals: inventoryId } },
            ],
          },
        });
        if (alreadyQueued) {
          skipped++;
          continue;
        }

        const priceCompany = await prisma.companySetting.findUnique({ where: { tenantId: enquiry.tenantId } });
        const priceTenant = await prisma.tenant.findUnique({ where: { id: enquiry.tenantId }, select: { name: true } });
        const priceCompanyName = priceCompany?.companyName?.trim() || priceTenant?.name || "us";
        await enqueueAutomationJob("price_drop_alert", {
          ruleId: rule.id,
          customerId: enquiry.customerId,
          enquiryId: enquiry.id,
          phone: enquiry.customer.phone,
          templateName,
          variables: [
            enquiry.customer.name || "Customer",
            inventory.name,
            oldRate.toFixed(2),
            newRate.toFixed(2),
            priceCompanyName,
          ],
          inventoryId,
          oldRate,
          newRate,
        });
        queued++;
      }
    }
  } catch (error) {
    logger.error(`Failed to trigger price drop automation: ${error}`);
  }

  return { queued, skipped };
}

export async function triggerRepeatEngagement(tenantId?: string): Promise<TriggerResult> {
  let queued = 0;
  let skipped = 0;

  try {
    const tenantIds = tenantId
      ? [tenantId]
      : (await prisma.tenant.findMany({ where: { isActive: true }, select: { id: true } })).map(
          (t) => t.id
        );

    for (const tid of tenantIds) {
      const rules = await prisma.automationRule.findMany({
        where: { tenantId: tid, triggerType: "repeat_engagement", isActive: true },
      });

      for (const rule of rules) {
        const triggerParams = rule.triggerParams as Record<string, unknown>;
        const inactiveDays = Number(triggerParams?.inactiveDays ?? triggerParams?.days ?? 30);
        const stages = (triggerParams?.stages as string[]) || [...OPEN_PIPELINE_STAGES];
        const cutoff = daysAgo(inactiveDays);

        const actionParams = rule.actionParams as Record<string, unknown>;
        const templateName = String(actionParams?.templateName || "repeat_engagement");

        const customers = await prisma.customer.findMany({
          where: {
            tenantId: tid,
            stage: { in: stages },
            doNotDisturb: false,
          },
        });

        let ruleQueued = 0;
        let ruleSkipped = 0;

        for (const customer of customers) {
          if (isAutomationBlocked(customer)) {
            ruleSkipped++;
            continue;
          }

          const latestEnquiry = await getLatestEnquiry(customer.id);
          if (!latestEnquiry || latestEnquiry.createdAt > cutoff) {
            ruleSkipped++;
            continue;
          }

          if (await hasRecentExecution(rule.id, customer.id, cutoff)) {
            ruleSkipped++;
            continue;
          }

          const repeatCompany = await prisma.companySetting.findUnique({ where: { tenantId: tid } });
          const repeatTenant = await prisma.tenant.findUnique({ where: { id: tid }, select: { name: true } });
          const repeatCompanyName = repeatCompany?.companyName?.trim() || repeatTenant?.name || "us";
          await enqueueAutomationJob("repeat_engagement", {
            ruleId: rule.id,
            customerId: customer.id,
            phone: customer.phone,
            templateName,
            variables: [customer.name || "Customer", repeatCompanyName],
          });
          ruleQueued++;
        }

        queued += ruleQueued;
        skipped += ruleSkipped;

        await recordCronTick({
          ruleId: rule.id,
          queued: ruleQueued,
          skipped: ruleSkipped,
          note:
            ruleQueued === 0
              ? `Daily run: no customers matched (${ruleSkipped} skipped — enquiry too recent or already contacted)`
              : `Daily run: ${ruleQueued} message(s) queued, ${ruleSkipped} skipped`,
        });
      }
    }
  } catch (error) {
    logger.error(`Failed to trigger repeat engagement: ${error}`);
  }

  return { queued, skipped };
}

export async function triggerEnquiryReminder(tenantId?: string): Promise<TriggerResult> {
  let queued = 0;
  let skipped = 0;

  try {
    const tenantIds = tenantId
      ? [tenantId]
      : (await prisma.tenant.findMany({ where: { isActive: true }, select: { id: true } })).map(
          (t) => t.id
        );

    for (const tid of tenantIds) {
      const rules = await prisma.automationRule.findMany({
        where: { tenantId: tid, triggerType: "enquiry_reminder", isActive: true },
      });

      for (const rule of rules) {
        const triggerParams = rule.triggerParams as Record<string, unknown>;
        const daysSinceSent = Number(triggerParams?.daysSinceSent ?? triggerParams?.hours ?? 7);
        const sentCutoff = daysAgo(daysSinceSent);

        const actionParams = rule.actionParams as Record<string, unknown>;
        const templateName = String(actionParams?.templateName || "enquiry_reminder");

        const customers = await prisma.customer.findMany({
          where: {
            tenantId: tid,
            stage: { notIn: ["Closed", "Lost"] },
            doNotDisturb: false,
          },
        });

        let ruleQueued = 0;
        let ruleSkipped = 0;

        for (const customer of customers) {
          if (isAutomationBlocked(customer)) {
            ruleSkipped++;
            continue;
          }

          const lastSent = await prisma.enquiry.findFirst({
            where: {
              tenantId: tid,
              customerId: customer.id,
              status: "SENT",
              quotation: { is: { sentAt: { not: null } } },
            },
            orderBy: { updatedAt: "desc" },
            include: { quotation: true },
          });

          if (!lastSent?.quotation?.sentAt) {
            ruleSkipped++;
            continue;
          }
          if (lastSent.quotation.sentAt > sentCutoff) {
            ruleSkipped++;
            continue;
          }
          if (await customerRepliedSince(customer.id, lastSent.quotation.sentAt)) {
            ruleSkipped++;
            continue;
          }
          if (await hasRecentExecution(rule.id, customer.id, sentCutoff)) {
            ruleSkipped++;
            continue;
          }

          const quoteRef = lastSent.quotation.number || lastSent.id.slice(0, 8).toUpperCase();
          const reminderCompany = await prisma.companySetting.findUnique({ where: { tenantId: tid } });
          const reminderTenant = await prisma.tenant.findUnique({ where: { id: tid }, select: { name: true } });
          const reminderCompanyName = reminderCompany?.companyName?.trim() || reminderTenant?.name || "us";

          await enqueueAutomationJob("enquiry_reminder", {
            ruleId: rule.id,
            customerId: customer.id,
            enquiryId: lastSent.id,
            phone: customer.phone,
            templateName,
            variables: [customer.name || "Customer", quoteRef, reminderCompanyName],
          });
          ruleQueued++;
        }

        queued += ruleQueued;
        skipped += ruleSkipped;

        await recordCronTick({
          ruleId: rule.id,
          queued: ruleQueued,
          skipped: ruleSkipped,
          note:
            ruleQueued === 0
              ? `Daily run: no sent quotations need reminder (${ruleSkipped} customers checked)`
              : `Daily run: ${ruleQueued} reminder(s) queued, ${ruleSkipped} skipped`,
        });
      }
    }
  } catch (error) {
    logger.error(`Failed to trigger enquiry reminder: ${error}`);
  }

  return { queued, skipped };
}

export async function runCronRules(tenantId?: string) {
  const repeat = await triggerRepeatEngagement(tenantId);
  const reminder = await triggerEnquiryReminder(tenantId);
  return {
    repeatEngagement: repeat,
    enquiryReminder: reminder,
    totalQueued: repeat.queued + reminder.queued,
    totalSkipped: repeat.skipped + reminder.skipped,
  };
}

/**
 * When an enquiry is moved to Won, queue a Google review WhatsApp template.
 * Skips if the rule is inactive, customer is Lost/DND, or we already sent recently.
 */
export async function triggerGoogleReviewForWonEnquiry(
  enquiryId: string
): Promise<TriggerResult> {
  let queued = 0;
  let skipped = 0;

  try {
    const enquiry = await prisma.enquiry.findUnique({
      where: { id: enquiryId },
      include: { customer: true },
    });
    if (!enquiry || enquiry.pipelineStage !== "Won") {
      return { queued: 0, skipped: 1 };
    }
    if (isAutomationBlocked(enquiry.customer)) {
      return { queued: 0, skipped: 1 };
    }

    const rules = await prisma.automationRule.findMany({
      where: { tenantId: enquiry.tenantId, triggerType: "closed_review", isActive: true },
    });
    if (rules.length === 0) return { queued, skipped };

    for (const rule of rules) {
      if (await hasRecentExecution(rule.id, enquiry.customerId, daysAgo(365))) {
        skipped++;
        continue;
      }

      const actionParams = rule.actionParams as Record<string, unknown>;
      const templateName = String(actionParams?.templateName || "google_review");
      const reviewCompany = await prisma.companySetting.findUnique({ where: { tenantId: enquiry.tenantId } });
      const reviewTenant = await prisma.tenant.findUnique({ where: { id: enquiry.tenantId }, select: { name: true } });
      const reviewCompanyName = reviewCompany?.companyName?.trim() || reviewTenant?.name || "us";

      await enqueueAutomationJob("closed_review", {
        ruleId: rule.id,
        customerId: enquiry.customerId,
        enquiryId: enquiry.id,
        phone: enquiry.customer.phone,
        templateName,
        variables: [enquiry.customer.name || "Customer", reviewCompanyName],
      });
      queued++;
    }
  } catch (error) {
    logger.error(`Failed to trigger Google review for won enquiry ${enquiryId}: ${error}`);
  }

  return { queued, skipped };
}

/** @deprecated Use triggerGoogleReviewForWonEnquiry — kept for older call sites. */
export async function triggerClosedReview(customerId: string): Promise<TriggerResult> {
  logger.warn(
    `triggerClosedReview(customerId=${customerId}) is deprecated; Google review is enquiry Won–scoped`
  );
  return { queued: 0, skipped: 1 };
}
