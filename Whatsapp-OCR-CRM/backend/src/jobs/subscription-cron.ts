import cron, { ScheduledTask } from "node-cron";
import { PlanInterval, SubscriptionStatus } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { logger } from "../utils/logger";
import { createSystemNotification } from "../utils/notification";

let task: ScheduledTask | null = null;

/** Compute the next period end for an offline (MANUAL) custom plan renewal. */
export function computeCustomRenewalEnd(
  metadata: Record<string, unknown>,
  interval: PlanInterval | string | null,
  from: Date
): Date {
  const period =
    (metadata.period as "MONTHLY" | "YEARLY" | undefined) ??
    (interval === PlanInterval.YEARLY ? "YEARLY" : "MONTHLY");
  const storedDays = typeof metadata.days === "number" ? metadata.days : null;

  const end = new Date(from);
  if (storedDays && storedDays > 0) {
    end.setDate(end.getDate() + storedDays);
  } else if (period === "YEARLY") {
    end.setFullYear(end.getFullYear() + 1);
  } else {
    end.setMonth(end.getMonth() + 1);
  }
  return end;
}

/**
 * Hourly maintenance for subscriptions:
 *  1. Expire AUTOPAY subscriptions past their period end (no grace period).
 *  2. Auto-renew offline (MANUAL) custom plans that just ended.
 *  3. Notify superadmin when a custom plan is due (<=7 days) or just expired.
 */
async function runMaintenance() {
  const now = new Date();

  // 1. Immediate expiry for autopay subs past period end.
  const expired = await prisma.tenantSubscription.updateMany({
    where: {
      status: SubscriptionStatus.ACTIVE,
      currentPeriodEnd: { not: null, lte: now },
      plan: { paymentMode: "AUTOPAY" },
    },
    data: { status: SubscriptionStatus.EXPIRED },
  });

  // 2. Auto-renew custom plans that ended.
  const dueCustomPlans = await prisma.tenantSubscription.findMany({
    where: {
      status: SubscriptionStatus.ACTIVE,
      currentPeriodEnd: { not: null, lte: now },
      plan: { paymentMode: "MANUAL" },
    },
    include: { plan: true, tenant: true },
  });

  let renewed = 0;
  for (const sub of dueCustomPlans) {
    const metadata = (sub.metadata ?? {}) as Record<string, unknown>;
    const end = computeCustomRenewalEnd(metadata, sub.plan?.interval ?? null, new Date(sub.currentPeriodEnd!));

    await prisma.tenantSubscription.update({
      where: { id: sub.id },
      data: {
        status: SubscriptionStatus.ACTIVE,
        currentPeriodEnd: end,
        cancelledAt: null,
      },
    });

    await prisma.subscriptionEvent.create({
      data: {
        tenantId: sub.tenantId,
        eventType: "custom_plan_auto_renewed",
        payload: { newEnd: end } as unknown as object,
      },
    });

    await createSystemNotification(
      "Custom plan renewed",
      `${sub.tenant?.name ?? sub.tenantId}'s custom plan (${sub.plan?.name}) was auto-renewed until ${end.toISOString().slice(0, 10)}.`,
      "subscription",
      undefined,
      "SUPER_ADMIN"
    );
    renewed += 1;
  }

  // 3. Notify superadmin about custom plans due within 7 days or just expired.
  const nearEnd = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  const customPlans = await prisma.tenantSubscription.findMany({
    where: {
      status: SubscriptionStatus.ACTIVE,
      currentPeriodEnd: { not: null, gte: now, lte: nearEnd },
      plan: { paymentMode: "MANUAL" },
    },
    include: { plan: true, tenant: true },
  });

  for (const sub of customPlans) {
    const days = Math.max(0, Math.ceil((sub.currentPeriodEnd!.getTime() - now.getTime()) / 86400000));
    await createSystemNotification(
      days === 0 ? "Custom plan expiring today" : "Custom plan due for renewal",
      `${sub.tenant?.name ?? sub.tenantId}'s custom plan (${sub.plan?.name}) expires in ${days} day(s). Renew or override.`,
      "subscription",
      undefined,
      "SUPER_ADMIN"
    );
  }

  const recentlyExpired = await prisma.tenantSubscription.updateMany({
    where: {
      status: SubscriptionStatus.EXPIRED,
      currentPeriodEnd: { not: null, lte: now },
      plan: { paymentMode: "MANUAL" },
    },
    data: { status: SubscriptionStatus.EXPIRED },
  });

  if (expired.count > 0 || renewed > 0 || customPlans.length > 0 || recentlyExpired.count > 0) {
    logger.info(
      `Subscription cron: expired=${expired.count}, autoRenewed=${renewed}, dueNotices=${customPlans.length}`
    );
  }
}

export function initSubscriptionCron() {
  if (task) return;

  task = cron.schedule("0 * * * *", async () => {
    try {
      await runMaintenance();
    } catch (error) {
      logger.error("Subscription cron failed: " + error);
    }
  });

  logger.info("Subscription billing cron initialized (hourly)");
}

export function stopSubscriptionCron() {
  task?.stop();
  task = null;
}