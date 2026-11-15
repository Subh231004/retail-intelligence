import { PlanInterval, SubscriptionStatus } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { env } from "../config/env";

export type SubscriptionAccessLevel = "full" | "blocked";

export interface SubscriptionAccessResult {
  level: SubscriptionAccessLevel;
  status: SubscriptionStatus;
  currentPeriodEnd: string | null;
  planCode: string | null;
  planName: string | null;
  paymentMode: "AUTOPAY" | "MANUAL" | null;
  daysRemaining: number | null;
  message: string | null;
}

export async function getPlatformBillingConfig() {
  let config = await prisma.platformBillingConfig.findUnique({ where: { id: "default" } });
  if (!config) {
    config = await prisma.platformBillingConfig.create({
      data: {
        id: "default",
        salesContactEmail: env.BILLING_SALES_EMAIL || "sales@example.com",
        salesContactPhone: env.BILLING_SALES_PHONE || null,
      },
    });
  }
  return config;
}

export async function ensureTenantSubscription(tenantId: string) {
  const existing = await prisma.tenantSubscription.findUnique({ where: { tenantId } });
  if (existing) return existing;

  return prisma.tenantSubscription.create({
    data: {
      tenantId,
      status: SubscriptionStatus.PENDING_PAYMENT,
    },
  });
}

function daysUntil(date: Date | null | undefined): number | null {
  if (!date) return null;
  const ms = date.getTime() - Date.now();
  return Math.max(0, Math.ceil(ms / (24 * 60 * 60 * 1000)));
}

export async function evaluateSubscriptionAccess(
  tenantId: string
): Promise<SubscriptionAccessResult> {
  const sub = await ensureTenantSubscription(tenantId);
  const plan = sub.planId
    ? await prisma.subscriptionPlan.findUnique({ where: { id: sub.planId } })
    : null;

  const base = {
    status: sub.status,
    currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null,
    planCode: plan?.code ?? null,
    planName: plan?.name ?? null,
    paymentMode: (plan?.paymentMode ?? null) as "AUTOPAY" | "MANUAL" | null,
  };

  const now = new Date();

  if (sub.status === SubscriptionStatus.LIFETIME) {
    return {
      ...base,
      level: "full",
      daysRemaining: null,
      message: "Lifetime access",
    };
  }

  if (sub.status === SubscriptionStatus.ACTIVE) {
    if (sub.currentPeriodEnd && sub.currentPeriodEnd <= now) {
      // No grace period: expiry is immediate.
      await prisma.tenantSubscription.update({
        where: { tenantId },
        data: { status: SubscriptionStatus.EXPIRED },
      });
      return {
        ...base,
        status: SubscriptionStatus.EXPIRED,
        level: "blocked",
        daysRemaining: 0,
        message: plan?.paymentMode === "MANUAL"
          ? "Your custom plan has expired. Contact your platform admin to renew."
          : "Your subscription has expired. Renew to restore access.",
      };
    }
    return {
      ...base,
      level: "full",
      daysRemaining: daysUntil(sub.currentPeriodEnd),
      message: plan ? `Subscribed to ${plan.name}` : "Subscription active",
    };
  }

  if (sub.status === SubscriptionStatus.CANCELLED) {
    if (sub.currentPeriodEnd && sub.currentPeriodEnd > now) {
      return {
        ...base,
        level: "full",
        daysRemaining: daysUntil(sub.currentPeriodEnd),
        message: `Cancelled — access continues for ${daysUntil(sub.currentPeriodEnd)} more day(s)`,
      };
    }
    await prisma.tenantSubscription.update({
      where: { tenantId },
      data: { status: SubscriptionStatus.EXPIRED },
    });
    return {
      ...base,
      status: SubscriptionStatus.EXPIRED,
      level: "blocked",
      daysRemaining: 0,
      message: "Subscription cancelled. Resubscribe to continue.",
    };
  }

  const pendingMessage =
    sub.status === SubscriptionStatus.PENDING_PAYMENT
      ? "Payment required — subscribe to activate your account"
      : "No active subscription. Choose a plan to continue.";

  return {
    ...base,
    status: sub.status,
    level: "blocked",
    daysRemaining: 0,
    message: pendingMessage,
  };
}

export async function assertTenantHasAccess(tenantId: string): Promise<SubscriptionAccessResult> {
  const access = await evaluateSubscriptionAccess(tenantId);
  if (access.level === "blocked") {
    const err = new Error(access.message || "Subscription required") as Error & {
      statusCode: number;
      code: string;
      access: SubscriptionAccessResult;
    };
    err.statusCode = 402;
    err.code = "SUBSCRIPTION_REQUIRED";
    err.access = access;
    throw err;
  }
  return access;
}

export function listPublicPlans(
  plans: Array<{
    id: string;
    code: string;
    name: string;
    description: string | null;
    interval: PlanInterval;
    amountPaise: number;
    currency: string;
    isContactSales: boolean;
    sortOrder: number;
    paymentMode: "AUTOPAY" | "MANUAL";
  }>
) {
  return plans
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      description: p.description,
      interval: p.interval,
      amountPaise: p.amountPaise,
      amountDisplay: p.amountPaise === 0 ? "Free" : `₹${(p.amountPaise / 100).toLocaleString("en-IN")}`,
      currency: p.currency,
      isContactSales: p.isContactSales,
      isFree: p.amountPaise === 0,
      paymentMode: p.paymentMode,
      manualManaged: p.paymentMode === "MANUAL",
    }));
}
