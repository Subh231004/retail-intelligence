import { Worker } from "bullmq";
import { redisConnection } from "../lib/redis";
import { prisma } from "../lib/prisma";
import { sendTemplateMessage } from "../services/whatsapp.service";
import { finishExecution } from "../services/automation-execution.service";
import { isAutomationBlocked } from "../services/automation-guard.service";
import {
  nextStageAfterInquiryFollowupSent,
  shouldSkipInquiryFollowup,
} from "../lib/enquiry-pipeline";
import { logger } from "../utils/logger";
import { runWithTenantAsync } from "../lib/tenant-context";

async function skipIfBlocked(
  scheduledJobId: string | undefined,
  ruleId: string,
  customerId: string
): Promise<boolean> {
  const customer = await prisma.customer.findUnique({ where: { id: customerId } });
  if (!customer) {
    await finishExecution({
      scheduledJobId,
      ruleId,
      customerId,
      error: "Customer missing",
    });
    return true;
  }
  if (isAutomationBlocked(customer)) {
    await finishExecution({
      scheduledJobId,
      ruleId,
      customerId,
      messageContent: "(skipped — Lost or DND)",
      metadata: { skipped: true, reason: "lost_or_dnd" },
    });
    return true;
  }
  return false;
}

export const automationWorker = new Worker(
  "automationQueue",
  async (job) => {
    const {
      scheduledJobId,
      ruleId,
      customerId,
      phone,
      templateName,
      variables,
      enquiryId,
      quotationNumber,
      tenantId: jobTenantId,
    } = job.data;

    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
      select: { tenantId: true },
    });
    const tenantId = jobTenantId || customer?.tenantId;
    if (!tenantId) {
      throw new Error(`Cannot resolve tenantId for automation job customer ${customerId}`);
    }

    return runWithTenantAsync(tenantId, async () => {
      logger.info(
        `Worker running automation: ${job.name} for customer ${customerId}` +
          (enquiryId ? ` enquiry ${enquiryId}` : "")
      );

      try {
        if (await skipIfBlocked(scheduledJobId, ruleId, customerId)) {
          return;
        }

        if (job.name === "inquiry_followup" || job.name === "inactivity_followup") {
          const rule = await prisma.automationRule.findUnique({ where: { id: ruleId } });
          const customerRow = await prisma.customer.findUnique({ where: { id: customerId } });
          if (!rule?.isActive || !customerRow) {
            await finishExecution({
              scheduledJobId,
              ruleId,
              customerId,
              error: "Rule inactive or customer missing",
            });
            return;
          }

          if (!enquiryId) {
            await finishExecution({
              scheduledJobId,
              ruleId,
              customerId,
              messageContent: "(skipped — enquiry missing)",
              metadata: { skipped: true, reason: "enquiry_missing" },
            });
            return;
          }

          const enquiry = await prisma.enquiry.findUnique({
            where: { id: enquiryId },
            include: { quotation: true },
          });

          if (!enquiry) {
            await finishExecution({
              scheduledJobId,
              ruleId,
              customerId,
              messageContent: "(skipped — enquiry not found)",
              metadata: { skipped: true, reason: "enquiry_not_found", enquiryId },
            });
            return;
          }

          const sentAt = enquiry.quotation?.sentAt;
          if (!sentAt || enquiry.status !== "SENT") {
            await finishExecution({
              scheduledJobId,
              ruleId,
              customerId,
              messageContent: "(skipped — quotation not sent)",
              metadata: { skipped: true, reason: "quotation_not_sent", enquiryId },
            });
            return;
          }

          if (shouldSkipInquiryFollowup(enquiry.pipelineStage)) {
            await finishExecution({
              scheduledJobId,
              ruleId,
              customerId,
              messageContent: `(skipped — enquiry stage ${enquiry.pipelineStage})`,
              metadata: {
                skipped: true,
                reason: "enquiry_advanced",
                enquiryId,
                pipelineStage: enquiry.pipelineStage,
              },
            });
            return;
          }

          if (await hasInboundSince(customerId, sentAt)) {
            await finishExecution({
              scheduledJobId,
              ruleId,
              customerId,
              messageContent: "(skipped — customer replied)",
              metadata: { skipped: true, reason: "customer_replied", enquiryId },
            });
            return;
          }

          const actionParams = rule.actionParams as Record<string, unknown>;
          const tpl =
            templateName || String(actionParams?.templateName || "inquiry_followup");
          const vars = variables || [customerRow.name || "Customer", quotationNumber || "—"];
          const messageId = await sendTemplateMessage(customerRow.phone, tpl, vars);
          const content = `${tpl} | ${vars.join(" ")}`;

          const pipelinePromote = nextStageAfterInquiryFollowupSent(enquiry.pipelineStage);
          if (pipelinePromote) {
            await prisma.enquiry.update({
              where: { id: enquiry.id },
              data: { pipelineStage: pipelinePromote },
            });
          }

          await finishExecution({
            scheduledJobId,
            ruleId,
            customerId,
            messageId,
            messageContent: content,
            metadata: {
              templateName: tpl,
              variables: vars,
              enquiryId,
              quotationNumber,
              ...(pipelinePromote ? { pipelineStage: pipelinePromote } : {}),
            },
          });
        } else if (job.name === "price_drop_alert") {
          if (enquiryId) {
            const enquiry = await prisma.enquiry.findUnique({
              where: { id: enquiryId },
              select: { pipelineStage: true, status: true },
            });
            if (
              !enquiry ||
              enquiry.pipelineStage !== "Negotiation" ||
              enquiry.status === "IGNORED" ||
              enquiry.status === "FAILED"
            ) {
              await finishExecution({
                scheduledJobId,
                ruleId,
                customerId,
                messageContent: "(skipped — enquiry not in Negotiation)",
                metadata: {
                  skipped: true,
                  reason: "enquiry_not_negotiation",
                  enquiryId,
                  inventoryId: job.data.inventoryId,
                },
              });
              return;
            }
          }

          const messageId = await sendTemplateMessage(phone, templateName, variables);
          const content = `${templateName} | ${(variables || []).join(" ")}`;
          await finishExecution({
            scheduledJobId,
            ruleId,
            customerId,
            messageId,
            messageContent: content,
            metadata: {
              templateName,
              variables,
              inventoryId: job.data.inventoryId,
              enquiryId,
            },
          });
        } else if (job.name === "repeat_engagement") {
          const messageId = await sendTemplateMessage(phone, templateName, variables);
          const content = `${templateName} | ${(variables || []).join(" ")}`;
          await finishExecution({
            scheduledJobId,
            ruleId,
            customerId,
            messageId,
            messageContent: content,
            metadata: { templateName, variables },
          });
        } else if (job.name === "enquiry_reminder") {
          const rule = await prisma.automationRule.findUnique({ where: { id: ruleId } });
          const customerRow = await prisma.customer.findUnique({ where: { id: customerId } });
          if (
            !rule?.isActive ||
            !customerRow ||
            customerRow.stage === "Closed" ||
            isAutomationBlocked(customerRow)
          ) {
            await finishExecution({
              scheduledJobId,
              ruleId,
              customerId,
              error: "Rule inactive, customer missing, Closed, Lost, or DND",
            });
            return;
          }

          const actionParams = rule.actionParams as Record<string, unknown>;
          const tpl =
            templateName || String(actionParams?.templateName || "enquiry_reminder");
          const vars = variables || [customerRow.name || "Customer"];
          const messageId = await sendTemplateMessage(customerRow.phone, tpl, vars);
          const content = `${tpl} | ${vars.join(" ")}`;

          await finishExecution({
            scheduledJobId,
            ruleId,
            customerId,
            messageId,
            messageContent: content,
            metadata: { templateName: tpl, variables: vars, enquiryId },
          });
        } else if (job.name === "closed_review") {
          const rule = await prisma.automationRule.findUnique({ where: { id: ruleId } });
          const customerRow = await prisma.customer.findUnique({ where: { id: customerId } });
          if (!rule?.isActive || !customerRow || isAutomationBlocked(customerRow)) {
            await finishExecution({
              scheduledJobId,
              ruleId,
              customerId,
              error: "Rule inactive, customer missing, Lost, or DND",
            });
            return;
          }

          // Prefer Won-enquiry jobs; skip if linked enquiry left Won
          if (enquiryId) {
            const enquiry = await prisma.enquiry.findUnique({
              where: { id: enquiryId },
              select: { pipelineStage: true },
            });
            if (!enquiry || enquiry.pipelineStage !== "Won") {
              await finishExecution({
                scheduledJobId,
                ruleId,
                customerId,
                messageContent: "(skipped — enquiry not Won)",
                metadata: { skipped: true, reason: "enquiry_not_won", enquiryId },
              });
              return;
            }
          }

          const actionParams = rule.actionParams as Record<string, unknown>;
          const tpl = templateName || String(actionParams?.templateName || "google_review");
          const vars = variables || [customerRow.name || "Customer"];
          const messageId = await sendTemplateMessage(customerRow.phone, tpl, vars);
          const content = `${tpl} | ${vars.join(" ")}`;

          await finishExecution({
            scheduledJobId,
            ruleId,
            customerId,
            messageId,
            messageContent: content,
            metadata: { templateName: tpl, variables: vars, enquiryId },
          });
        }
      } catch (error: any) {
        logger.error(`Worker failed automation job: ${error}`);
        await finishExecution({
          scheduledJobId,
          ruleId,
          customerId,
          error: error?.message || String(error),
        });
        throw error;
      }
    });
  },
  {
    connection: redisConnection,
    concurrency: 5,
  }
);

async function hasInboundSince(customerId: string, since: Date): Promise<boolean> {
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
