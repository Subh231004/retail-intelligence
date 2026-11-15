import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { automationQueue } from "../jobs/queues";
import { logger } from "../utils/logger";

export type AutomationCustomerGate = {
  stage: string;
  doNotDisturb: boolean;
};

/** True when automations must not be sent (quotations still allowed). */
export function isAutomationBlocked(customer: AutomationCustomerGate): boolean {
  return customer.doNotDisturb || customer.stage === "Lost";
}

async function cancelJobs(
  jobs: Array<{
    id: string;
    bullJobId: string | null;
    metadata: Prisma.JsonValue;
  }>,
  reason: string,
  logLabel: string
): Promise<number> {
  let cancelled = 0;

  for (const job of jobs) {
    if (job.bullJobId) {
      try {
        const bullJob = await automationQueue.getJob(job.bullJobId);
        if (bullJob) {
          await bullJob.remove();
        }
      } catch (err) {
        logger.warn(`Failed to remove BullMQ job ${job.bullJobId} (${logLabel}): ${err}`);
      }
    }

    const prevMeta =
      job.metadata && typeof job.metadata === "object" && !Array.isArray(job.metadata)
        ? (job.metadata as Record<string, unknown>)
        : {};

    await prisma.scheduledJob.update({
      where: { id: job.id },
      data: {
        status: "CANCELLED",
        messageContent: `(cancelled — ${reason})`,
        metadata: {
          ...prevMeta,
          skipped: true,
          reason,
          cancelledAt: new Date().toISOString(),
        } as Prisma.InputJsonValue,
      },
    });
    cancelled++;
  }

  if (cancelled > 0) {
    logger.info(`Cancelled ${cancelled} pending automation job(s) for ${logLabel} (${reason})`);
  }

  return cancelled;
}

export async function cancelPendingAutomations(
  customerId: string,
  reason: string
): Promise<number> {
  const jobs = await prisma.scheduledJob.findMany({
    where: {
      customerId,
      status: { in: ["PENDING", "PROCESSING"] },
    },
  });

  return cancelJobs(jobs, reason, `customer ${customerId}`);
}

/**
 * Cancel all pending/processing automation jobs for a specific enquiry.
 * Leaves other jobs for the same customer untouched.
 */
export async function cancelPendingAutomationsForEnquiry(
  enquiryId: string,
  reason: string
): Promise<number> {
  const jobs = await prisma.scheduledJob.findMany({
    where: {
      status: { in: ["PENDING", "PROCESSING"] },
      OR: [
        { enquiryId },
        {
          enquiryId: null,
          metadata: { path: ["enquiryId"], equals: enquiryId },
        },
      ],
    },
  });

  return cancelJobs(jobs, reason, `enquiry ${enquiryId}`);
}

/**
 * @deprecated Prefer cancelPendingAutomationsForEnquiry — kept for callers that only
 * need inquiry follow-up cancellation (Negotiation).
 */
export async function cancelPendingInquiryFollowupsForEnquiry(
  enquiryId: string,
  reason: string
): Promise<number> {
  const jobs = await prisma.scheduledJob.findMany({
    where: {
      status: { in: ["PENDING", "PROCESSING"] },
      OR: [
        { enquiryId },
        {
          enquiryId: null,
          metadata: { path: ["enquiryId"], equals: enquiryId },
        },
      ],
      rule: {
        triggerType: { in: ["inquiry_followup", "inactivity_followup"] },
      },
    },
  });

  return cancelJobs(jobs, reason, `enquiry ${enquiryId} inquiry_followup`);
}

/** Move Lost → Lead when the customer sends a new quotation/enquiry request.
 *  Never clears DND — only an admin toggle may change doNotDisturb.
 */
export async function reactivateLostCustomer(customerId: string): Promise<boolean> {
  const customer = await prisma.customer.findUnique({ where: { id: customerId } });
  if (!customer) return false;

  let reactivated = false;
  if (customer.stage === "Lost") {
    await prisma.customer.update({
      where: { id: customerId },
      // Explicitly only touch stage — doNotDisturb must remain as-is
      data: { stage: "Lead" },
    });
    reactivated = true;
    logger.info(
      `Reactivated Lost customer ${customerId} → Lead` +
        (customer.doNotDisturb ? " (DND preserved)" : "")
    );
  }

  // New enquiry activity must not resume automations while DND is on
  if (customer.doNotDisturb) {
    await cancelPendingAutomations(customerId, "dnd_still_active_on_new_request");
  }

  return reactivated;
}
