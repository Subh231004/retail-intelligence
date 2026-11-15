import { PaymentMode, PlanInterval, Prisma, SubscriptionStatus } from "@prisma/client";
import { prisma } from "../lib/prisma";
import {
  getRazorpayClient,
  getRazorpayKeyId,
  intervalToRazorpayPeriod,
  razorpayEnabled,
  verifyRazorpayPaymentSignature,
} from "../lib/razorpay";
import { logger } from "../utils/logger";
import {
  ensureTenantSubscription,
  evaluateSubscriptionAccess,
  getPlatformBillingConfig,
  listPublicPlans,
} from "./subscription-access.service";

export { listPublicPlans, getPlatformBillingConfig, ensureTenantSubscription, evaluateSubscriptionAccess };

export async function listActivePlans() {
  return prisma.subscriptionPlan.findMany({
    where: { isActive: true },
    orderBy: { sortOrder: "asc" },
  });
}

export async function upsertSubscriptionPlan(input: {
  id?: string;
  code: string;
  name: string;
  description?: string;
  interval: PlanInterval;
  paymentMode?: PaymentMode;
  amountPaise: number;
  currency?: string;
  isActive?: boolean;
  isContactSales?: boolean;
  sortOrder?: number;
  razorpayPlanId?: string | null;
  billingCycleDays?: number | null;
}) {
  const paymentMode = input.paymentMode ?? PaymentMode.AUTOPAY;

  if (input.interval === PlanInterval.LIFETIME) {
    return prisma.subscriptionPlan.upsert({
      where: { code: input.code },
      create: {
        code: input.code,
        name: input.name,
        description: input.description,
        interval: PlanInterval.LIFETIME,
        paymentMode: PaymentMode.MANUAL,
        amountPaise: 0,
        currency: input.currency || "INR",
        isActive: input.isActive ?? true,
        isContactSales: true,
        sortOrder: input.sortOrder ?? 99,
      },
      update: {
        name: input.name,
        description: input.description,
        isActive: input.isActive ?? true,
        isContactSales: true,
        sortOrder: input.sortOrder,
      },
    });
  }

  const billingCycleDays =
    paymentMode === PaymentMode.MANUAL && input.billingCycleDays != null && input.billingCycleDays > 0
      ? input.billingCycleDays
      : null;

  return prisma.subscriptionPlan.upsert({
    where: { code: input.code },
    create: {
      code: input.code,
      name: input.name,
      description: input.description,
      interval: input.interval,
      paymentMode,
      amountPaise: input.amountPaise,
      currency: input.currency || "INR",
      isActive: input.isActive ?? true,
      isContactSales: paymentMode === PaymentMode.MANUAL ? false : (input.isContactSales ?? false),
      sortOrder: input.sortOrder ?? 0,
      billingCycleDays,
      razorpayPlanId: paymentMode === PaymentMode.MANUAL ? null : (input.razorpayPlanId || null),
    },
    update: {
      name: input.name,
      description: input.description,
      paymentMode,
      amountPaise: input.amountPaise,
      currency: input.currency,
      isActive: input.isActive,
      isContactSales: paymentMode === PaymentMode.MANUAL ? false : (input.isContactSales ?? false),
      sortOrder: input.sortOrder,
      billingCycleDays,
      razorpayPlanId: paymentMode === PaymentMode.MANUAL ? null : input.razorpayPlanId,
    },
  });
}

export async function syncPlanToRazorpay(planId: string) {
  const plan = await prisma.subscriptionPlan.findUnique({ where: { id: planId } });
  if (!plan) throw new Error("Plan not found");
  if (plan.interval === PlanInterval.LIFETIME || plan.isContactSales) {
    throw new Error("Lifetime plans are not synced to Razorpay");
  }
  if (plan.paymentMode === PaymentMode.MANUAL) {
    throw new Error("Offline (custom) plans are not synced to Razorpay");
  }
  if (!razorpayEnabled()) {
    throw new Error("Razorpay is not configured");
  }

  const rz = getRazorpayClient();
  const { period, interval } = intervalToRazorpayPeriod(plan.interval);

  if (plan.razorpayPlanId) {
    return plan;
  }

  const created = await rz.plans.create({
    period,
    interval,
    item: {
      name: plan.name,
      amount: plan.amountPaise,
      currency: plan.currency,
      description: plan.description || undefined,
    },
  });

  return prisma.subscriptionPlan.update({
    where: { id: planId },
    data: { razorpayPlanId: created.id },
  });
}

async function getOrCreateRazorpayCustomer(tenantId: string) {
  const sub = await ensureTenantSubscription(tenantId);
  if (sub.razorpayCustomerId) return sub.razorpayCustomerId;

  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    include: { users: { where: { role: "ADMIN" }, take: 1 } },
  });
  if (!tenant) throw new Error("Tenant not found");

  const admin = tenant.users[0];
  if (!razorpayEnabled()) {
    throw new Error("Razorpay is not configured");
  }

  const rz = getRazorpayClient();
  try {
    const customer = await rz.customers.create({
      name: tenant.name,
      email: admin?.email,
      notes: { tenantId },
    });

    await prisma.tenantSubscription.update({
      where: { tenantId },
      data: { razorpayCustomerId: customer.id },
    });

    return customer.id;
  } catch (err: any) {
    const desc = err?.error?.description || err?.message || "";
    if (String(desc).toLowerCase().includes("customer already exists")) {
      logger.warn(`Razorpay customer already exists for ${admin?.email}, reusing existing customer`);
      try {
        const existing = await (rz as any).customers.all({ count: 100 });
        const items: any[] = (existing as any).items || (existing as any).entities || [];
        const match = items.find((c: any) => c.email && c.email.toLowerCase() === String(admin?.email || "").toLowerCase());
        if (match?.id) {
          await prisma.tenantSubscription.update({
            where: { tenantId },
            data: { razorpayCustomerId: match.id },
          });
          return match.id;
        }
      } catch (fetchErr) {
        logger.error(`Failed to fetch existing Razorpay customer for ${admin?.email}: ${fetchErr}`);
      }
    }
    throw err;
  }
}

export async function createTenantSubscriptionCheckout(tenantId: string, planCode: string) {
  const plan = await prisma.subscriptionPlan.findFirst({
    where: { code: planCode, isActive: true },
  });
  if (!plan) throw new Error("Plan not found");
  if (plan.isContactSales || plan.interval === PlanInterval.LIFETIME) {
    throw new Error("This plan requires contacting sales");
  }
  if (plan.paymentMode === PaymentMode.MANUAL) {
    throw new Error("This is an offline plan managed by your platform admin");
  }

  let syncedPlan = plan;
  if (!plan.razorpayPlanId) {
    syncedPlan = await syncPlanToRazorpay(plan.id);
  }
  if (!syncedPlan.razorpayPlanId) {
    throw new Error("Plan is not linked to Razorpay");
  }

  const customerId = await getOrCreateRazorpayCustomer(tenantId);
  const rz = getRazorpayClient();

  const totalCount = plan.interval === PlanInterval.YEARLY ? 10 : 120;

  const subscription = (await rz.subscriptions.create({
    plan_id: syncedPlan.razorpayPlanId,
    customer_id: customerId,
    total_count: totalCount,
    quantity: 1,
    customer_notify: 1,
    notes: { tenantId, planCode: plan.code },
  } as Parameters<typeof rz.subscriptions.create>[0])) as { id: string };

  await prisma.tenantSubscription.update({
    where: { tenantId },
    data: {
      planId: plan.id,
      razorpaySubscriptionId: subscription.id,
      metadata: { pendingCheckout: true } as Prisma.InputJsonValue,
    },
  });

  return {
    keyId: getRazorpayKeyId(),
    subscriptionId: subscription.id,
    plan: {
      code: plan.code,
      name: plan.name,
      amountPaise: plan.amountPaise,
      interval: plan.interval,
    },
  };
}

export async function verifyTenantSubscriptionPayment(
  tenantId: string,
  input: {
    razorpayPaymentId: string;
    razorpaySubscriptionId: string;
    razorpaySignature: string;
  }
) {
  const valid = verifyRazorpayPaymentSignature({
    razorpayPaymentId: input.razorpayPaymentId,
    razorpaySubscriptionId: input.razorpaySubscriptionId,
    razorpaySignature: input.razorpaySignature,
  });
  if (!valid) throw new Error("Invalid payment signature");

  const sub = await prisma.tenantSubscription.findUnique({ where: { tenantId } });
  if (!sub || sub.razorpaySubscriptionId !== input.razorpaySubscriptionId) {
    throw new Error("Subscription mismatch");
  }

  if (!razorpayEnabled()) {
    throw new Error("Razorpay is not configured");
  }

  const rz = getRazorpayClient();
  const rzSub = (await rz.subscriptions.fetch(input.razorpaySubscriptionId)) as unknown as Record<
    string,
    unknown
  >;
  await applyRazorpaySubscriptionState(tenantId, rzSub);

  return evaluateSubscriptionAccess(tenantId);
}

export async function grantLifetimeAccess(tenantId: string, grantedByUserId: string) {
  const lifetimePlan = await prisma.subscriptionPlan.findFirst({
    where: { interval: PlanInterval.LIFETIME },
  });

  return prisma.tenantSubscription.upsert({
    where: { tenantId },
    create: {
      tenantId,
      status: SubscriptionStatus.LIFETIME,
      planId: lifetimePlan?.id,
      lifetimeGrantedAt: new Date(),
      lifetimeGrantedBy: grantedByUserId,
      currentPeriodEnd: null,
    },
    update: {
      status: SubscriptionStatus.LIFETIME,
      planId: lifetimePlan?.id,
      lifetimeGrantedAt: new Date(),
      lifetimeGrantedBy: grantedByUserId,
      razorpaySubscriptionId: null,
      cancelledAt: null,
    },
  });
}

export async function updatePlatformBillingConfig(input: {
  salesContactEmail?: string | null;
  salesContactPhone?: string | null;
  salesContactUrl?: string | null;
}) {
  return prisma.platformBillingConfig.upsert({
    where: { id: "default" },
    create: {
      id: "default",
      salesContactEmail: input.salesContactEmail,
      salesContactPhone: input.salesContactPhone,
      salesContactUrl: input.salesContactUrl,
    },
    update: {
      salesContactEmail: input.salesContactEmail,
      salesContactPhone: input.salesContactPhone,
      salesContactUrl: input.salesContactUrl,
    },
  });
}

function parseUnixSeconds(value: unknown): Date | null {
  if (value == null) return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return null;
  return new Date(n * 1000);
}

export async function applyRazorpaySubscriptionState(tenantId: string, rzSub: Record<string, unknown>) {
  const status = String(rzSub.status || "").toLowerCase();
  const notes = (rzSub.notes || {}) as Record<string, string>;
  const planCode = notes.planCode;

  let planId: string | undefined;
  if (planCode) {
    const plan = await prisma.subscriptionPlan.findUnique({ where: { code: planCode } });
    planId = plan?.id;
  }

  const currentStart = parseUnixSeconds(rzSub.current_start);
  const currentEnd = parseUnixSeconds(rzSub.current_end);
  const customerId = typeof rzSub.customer_id === "string" ? rzSub.customer_id : undefined;

  const existing = await prisma.tenantSubscription.findUnique({ where: { tenantId } });

  let subStatus: SubscriptionStatus = SubscriptionStatus.ACTIVE;

  if (["active", "authenticated", "charged"].includes(status)) {
    subStatus = SubscriptionStatus.ACTIVE;
  } else if (["created", "pending"].includes(status)) {
    subStatus = existing?.status ?? SubscriptionStatus.PENDING_PAYMENT;
  } else if (["halted", "paused"].includes(status)) {
    subStatus = SubscriptionStatus.EXPIRED;
  } else if (["cancelled", "completed", "expired"].includes(status)) {
    if (currentEnd && currentEnd > new Date()) {
      subStatus = SubscriptionStatus.CANCELLED;
    } else {
      subStatus = SubscriptionStatus.EXPIRED;
    }
  }

  await prisma.tenantSubscription.upsert({
    where: { tenantId },
    create: {
      tenantId,
      status: subStatus,
      planId,
      razorpayCustomerId: customerId,
      razorpaySubscriptionId: String(rzSub.id || ""),
      currentPeriodStart: currentStart,
      currentPeriodEnd: currentEnd,
      lastWebhookAt: new Date(),
      metadata: { razorpayStatus: status } as Prisma.InputJsonValue,
    },
    update: {
      status: subStatus,
      planId,
      razorpayCustomerId: customerId,
      razorpaySubscriptionId: String(rzSub.id || ""),
      currentPeriodStart: currentStart,
      currentPeriodEnd: currentEnd,
      lastWebhookAt: new Date(),
      metadata: { razorpayStatus: status } as Prisma.InputJsonValue,
    },
  });

  if (existing && existing.status !== SubscriptionStatus.ACTIVE && subStatus === SubscriptionStatus.ACTIVE) {
    await prisma.subscriptionEvent.create({
      data: {
        tenantId,
        eventType: "subscription_activated",
        payload: { razorpaySubscriptionId: String(rzSub.id || ""), previousStatus: existing.status } as Prisma.InputJsonValue,
      },
    });
  }
}

export async function handleRazorpayWebhookEvent(event: Record<string, unknown>) {
  const eventId = String(event.id || "");
  const eventType = String(event.event || "");

  if (eventId) {
    const dup = await prisma.subscriptionEvent.findUnique({
      where: { razorpayEventId: eventId },
    });
    if (dup) return { duplicate: true };
  }

  const payload = (event.payload || {}) as Record<string, unknown>;
  const entity =
    (payload.subscription as { entity?: Record<string, unknown> })?.entity ||
    (payload.payment as { entity?: Record<string, unknown> })?.entity ||
    null;

  let tenantId: string | undefined;
  if (entity?.notes && typeof entity.notes === "object") {
    tenantId = (entity.notes as Record<string, string>).tenantId;
  }

  if (!tenantId && entity?.id) {
    const existing = await prisma.tenantSubscription.findFirst({
      where: {
        OR: [
          { razorpaySubscriptionId: String(entity.id) },
          { razorpayCustomerId: String(entity.customer_id || "") },
        ],
      },
    });
    tenantId = existing?.tenantId;
  }

  await prisma.subscriptionEvent.create({
    data: {
      tenantId,
      eventType,
      razorpayEventId: eventId || null,
      payload: event as Prisma.InputJsonValue,
    },
  });

  if (tenantId && payload.subscription) {
    const subEntity = (payload.subscription as { entity?: Record<string, unknown> }).entity;
    if (subEntity) {
      await applyRazorpaySubscriptionState(tenantId, subEntity);
    }
  }

  if (tenantId && eventType === "subscription.charged") {
    const subEntity = (payload.subscription as { entity?: Record<string, unknown> })?.entity;
    if (subEntity) {
      await applyRazorpaySubscriptionState(tenantId, subEntity);
    }
  }

  logger.info(`Processed Razorpay webhook ${eventType} tenant=${tenantId || "unknown"}`);
  return { ok: true, tenantId, eventType };
}

export async function cancelTenantSubscription(tenantId: string) {
  const sub = await prisma.tenantSubscription.findUnique({ where: { tenantId } });
  if (!sub) {
    throw new Error("No subscription found");
  }

  if (sub.status === SubscriptionStatus.LIFETIME) {
    throw new Error("Lifetime access cannot be cancelled by the tenant");
  }

  if (sub.status === SubscriptionStatus.CANCELLED) {
    throw new Error("Subscription is already cancelled");
  }

  if (
    sub.status === SubscriptionStatus.EXPIRED ||
    sub.status === SubscriptionStatus.PENDING_PAYMENT
  ) {
    throw new Error("No active paid subscription to cancel");
  }

  // Soft cancel: remain usable until currentPeriodEnd (remaining days).
  if (sub.razorpaySubscriptionId && razorpayEnabled()) {
    const rz = getRazorpayClient();
    // cancel_at_cycle_end = true → Razorpay keeps access until period end
    await rz.subscriptions.cancel(sub.razorpaySubscriptionId, true);
  }

  let periodEnd = sub.currentPeriodEnd;
  if (!periodEnd || periodEnd <= new Date()) {
    periodEnd = new Date();
  }

  return prisma.tenantSubscription.update({
    where: { tenantId },
    data: {
      status: SubscriptionStatus.CANCELLED,
      cancelledAt: new Date(),
      currentPeriodEnd: periodEnd,
      metadata: {
        cancelMode: "soft",
        cancelledBy: "tenant",
      } as Prisma.InputJsonValue,
    },
  });
}

/** Immediate revoke — super admin only. */
export async function hardCancelTenantSubscription(tenantId: string, adminUserId: string) {
  const sub = await prisma.tenantSubscription.findUnique({ where: { tenantId } });
  if (!sub) {
    throw new Error("No subscription found");
  }

  if (sub.razorpaySubscriptionId && razorpayEnabled()) {
    try {
      const rz = getRazorpayClient();
      await rz.subscriptions.cancel(sub.razorpaySubscriptionId, false);
    } catch (error) {
      logger.warn(`Hard cancel Razorpay cancel failed for ${tenantId}: ${error}`);
    }
  }

  return prisma.tenantSubscription.update({
    where: { tenantId },
    data: {
      status: SubscriptionStatus.EXPIRED,
      cancelledAt: new Date(),
      currentPeriodEnd: new Date(),
      razorpaySubscriptionId: null,
      metadata: {
        cancelMode: "hard",
        cancelledBy: adminUserId,
      } as Prisma.InputJsonValue,
    },
  });
}

function addDays(start: Date, days: number): Date {
  const end = new Date(start);
  end.setDate(end.getDate() + days);
  return end;
}

function addPeriod(start: Date, period: "MONTHLY" | "YEARLY"): Date {
  const end = new Date(start);
  if (period === "YEARLY") {
    end.setFullYear(end.getFullYear() + 1);
  } else {
    end.setMonth(end.getMonth() + 1);
  }
  return end;
}

function resolvePeriodEnd(
  start: Date,
  input: { days?: number | null; period?: "MONTHLY" | "YEARLY" | null },
  planBillingCycleDays: number | null,
  planInterval: PlanInterval
): Date {
  if (input.days && input.days > 0) {
    return addDays(start, Math.floor(input.days));
  }
  if (planBillingCycleDays && planBillingCycleDays > 0) {
    return addDays(start, Math.floor(planBillingCycleDays));
  }
  const period = input.period ?? (planInterval === PlanInterval.YEARLY ? ("YEARLY" as const) : ("MONTHLY" as const));
  return addPeriod(start, period);
}

/**
 * Super admin assigning an AUTOPAY plan: creates a Razorpay checkout and leaves the
 * tenant in PENDING_PAYMENT (blocked) until they actually pay. No free activation.
 * Returns checkout payload for the tenant-side payment modal.
 */
export async function assignAutopayPlanCheckout(
  tenantId: string,
  plan: {
    id: string;
    code: string;
    isActive: boolean;
    isContactSales: boolean;
    interval: PlanInterval;
    paymentMode: PaymentMode;
    name: string;
    amountPaise: number;
  },
  changedByUserId?: string
) {
  if (plan.paymentMode !== PaymentMode.AUTOPAY) {
    throw new Error("Autopay assignment requires an AUTOPAY plan");
  }
  if (!plan.isActive) throw new Error("Plan is not active");
  if (plan.isContactSales || plan.interval === PlanInterval.LIFETIME) {
    throw new Error("This plan requires contacting sales");
  }

  await prisma.tenantSubscription.upsert({
    where: { tenantId },
    create: {
      tenantId,
      status: SubscriptionStatus.PENDING_PAYMENT,
      planId: plan.id,
      metadata: {
        pendingCheckout: true,
        assignedBy: changedByUserId ?? null,
      } as Prisma.InputJsonValue,
    },
    update: {
      status: SubscriptionStatus.PENDING_PAYMENT,
      planId: plan.id,
      cancelledAt: null,
      metadata: {
        pendingCheckout: true,
        assignedBy: changedByUserId ?? null,
      } as Prisma.InputJsonValue,
    },
  });

  await prisma.subscriptionEvent.create({
    data: {
      tenantId,
      eventType: "autopay_plan_assigned_pending_payment",
      payload: { planId: plan.id, planCode: plan.code, planName: plan.name, assignedBy: changedByUserId ?? null } as Prisma.InputJsonValue,
    },
  });

  if (!razorpayEnabled()) {
    return {
      pendingPayment: true,
      razorpayConfigured: false,
      keyId: null,
      subscriptionId: null,
      plan: {
        code: plan.code,
        name: plan.name,
        amountPaise: plan.amountPaise,
        interval: plan.interval,
      },
    };
  }

  const checkout = await createTenantSubscriptionCheckout(tenantId, plan.code);
  return {
    pendingPayment: true,
    razorpayConfigured: true,
    keyId: checkout.keyId,
    subscriptionId: checkout.subscriptionId,
    plan: checkout.plan,
  };
}

/**
 * Assign any active plan to a tenant, Super-admin driven.
 * - AUTOPAY plans → pending Razorpay checkout (tenant must pay before access).
 * - MANUAL (offline custom) plans → activated immediately (cash handled offline).
 * `days` wins over `period` when provided.
 */
export async function assignPlanToTenant(
  tenantId: string,
  input: {
    planId: string;
    startDate?: string | null;
    days?: number | null;
    period?: "MONTHLY" | "YEARLY" | null;
  },
  changedByUserId?: string
) {
  const plan = await prisma.subscriptionPlan.findUnique({ where: { id: input.planId } });
  if (!plan) throw new Error("Plan not found");
  if (plan.interval === PlanInterval.LIFETIME) {
    throw new Error("Lifetime access is granted via the lifetime action");
  }

  if (plan.paymentMode === PaymentMode.AUTOPAY) {
    const checkout = await assignAutopayPlanCheckout(tenantId, plan, changedByUserId);
    const sub = await prisma.tenantSubscription.findUnique({ where: { tenantId } });
    const access = await evaluateSubscriptionAccess(tenantId);
    return { subscription: sub, access, checkout } as any;
  }

  const start = input.startDate ? new Date(input.startDate) : new Date();
  if (Number.isNaN(start.getTime())) throw new Error("Invalid start date");

  const end = resolvePeriodEnd(start, input, plan.billingCycleDays, plan.interval);

  const sub = await prisma.tenantSubscription.upsert({
    where: { tenantId },
    create: {
      tenantId,
      status: SubscriptionStatus.ACTIVE,
      planId: plan.id,
      currentPeriodStart: start,
      currentPeriodEnd: end,
      metadata: {
        customPlan: plan.paymentMode === PaymentMode.MANUAL,
        period: input.days ? null : (input.period ?? (plan.interval === PlanInterval.YEARLY ? "YEARLY" : "MONTHLY")),
        days: input.days ? Math.floor(input.days) : plan.billingCycleDays,
        changedBy: changedByUserId ?? null,
      } as Prisma.InputJsonValue,
    },
    update: {
      status: SubscriptionStatus.ACTIVE,
      planId: plan.id,
      currentPeriodStart: start,
      currentPeriodEnd: end,
      razorpaySubscriptionId: null,
      cancelledAt: null,
      metadata: {
        customPlan: plan.paymentMode === PaymentMode.MANUAL,
        period: input.days ? null : (input.period ?? (plan.interval === PlanInterval.YEARLY ? "YEARLY" : "MONTHLY")),
        days: input.days ? Math.floor(input.days) : null,
        changedBy: changedByUserId ?? null,
      } as Prisma.InputJsonValue,
    },
  });

  await prisma.subscriptionEvent.create({
    data: {
      tenantId,
      eventType: plan.paymentMode === PaymentMode.MANUAL ? "custom_plan_assigned" : "plan_assigned",
      payload: { planId: plan.id, planCode: plan.code, start, end, days: input.days ?? null } as Prisma.InputJsonValue,
    },
  });

  return sub;
}

/** Assign an offline (MANUAL) plan to a tenant and activate it immediately. */
export async function assignCustomPlanToTenant(
  tenantId: string,
  input: {
    planId: string;
    startDate?: string | null;
    days?: number | null;
    period?: "MONTHLY" | "YEARLY" | null;
  },
  changedByUserId?: string
) {
  const plan = await prisma.subscriptionPlan.findUnique({ where: { id: input.planId } });
  if (!plan) throw new Error("Plan not found");
  if (plan.paymentMode !== PaymentMode.MANUAL) {
    throw new Error("Custom plan assignment requires an offline (MANUAL) plan");
  }

  const start = input.startDate ? new Date(input.startDate) : new Date();
  if (Number.isNaN(start.getTime())) throw new Error("Invalid start date");

  const end = resolvePeriodEnd(start, input, plan.billingCycleDays, plan.interval);

  const sub = await prisma.tenantSubscription.upsert({
    where: { tenantId },
    create: {
      tenantId,
      status: SubscriptionStatus.ACTIVE,
      planId: plan.id,
      currentPeriodStart: start,
      currentPeriodEnd: end,
      metadata: {
        customPlan: true,
        period: input.days ? null : (input.period ?? (plan.interval === PlanInterval.YEARLY ? "YEARLY" : "MONTHLY")),
        days: input.days ? Math.floor(input.days) : plan.billingCycleDays,
        changedBy: changedByUserId ?? null,
      } as Prisma.InputJsonValue,
    },
    update: {
      status: SubscriptionStatus.ACTIVE,
      planId: plan.id,
      currentPeriodStart: start,
      currentPeriodEnd: end,
      razorpaySubscriptionId: null,
      cancelledAt: null,
      metadata: {
        customPlan: true,
        period: input.days ? null : (input.period ?? (plan.interval === PlanInterval.YEARLY ? "YEARLY" : "MONTHLY")),
        days: input.days ? Math.floor(input.days) : plan.billingCycleDays,
        changedBy: changedByUserId ?? null,
      } as Prisma.InputJsonValue,
    },
  });

  await prisma.subscriptionEvent.create({
    data: {
      tenantId,
      eventType: "custom_plan_assigned",
      payload: { planId: plan.id, planCode: plan.code, planName: plan.name, start, end, days: input.days ?? null } as Prisma.InputJsonValue,
    },
  });

  return sub;
}

/** Auto-renew an offline custom plan by one cycle (used by cron + manual renew). */
export async function renewCustomPlan(tenantId: string, extendDays?: number) {
  const sub = await prisma.tenantSubscription.findUnique({ where: { tenantId } });
  if (!sub) throw new Error("No subscription found");
  if (!sub.planId) throw new Error("No plan assigned");

  const plan = await prisma.subscriptionPlan.findUnique({ where: { id: sub.planId } });
  if (!plan) throw new Error("Plan not found");
  if (plan.paymentMode !== PaymentMode.MANUAL) {
    throw new Error("Renewal applies to offline (custom) plans only");
  }

  const metadata = (sub.metadata ?? {}) as Record<string, unknown>;
  const period =
    (metadata.period as "MONTHLY" | "YEARLY" | undefined) ??
    (plan.interval === PlanInterval.YEARLY ? "YEARLY" : "MONTHLY");
  const storedDays = typeof metadata.days === "number" ? metadata.days : null;

  const base =
    sub.currentPeriodEnd && sub.currentPeriodEnd > new Date() ? sub.currentPeriodEnd : new Date();

  let end: Date;
  if (extendDays && extendDays > 0) {
    end = addDays(base, Math.floor(extendDays));
  } else if (storedDays && storedDays > 0) {
    end = addDays(base, storedDays);
  } else if (plan.billingCycleDays && plan.billingCycleDays > 0) {
    end = addDays(base, plan.billingCycleDays);
  } else if (period === "YEARLY") {
    end = addPeriod(base, "YEARLY");
  } else {
    end = addPeriod(base, "MONTHLY");
  }

  const updated = await prisma.tenantSubscription.update({
    where: { tenantId },
    data: {
      status: SubscriptionStatus.ACTIVE,
      currentPeriodEnd: end,
      cancelledAt: null,
    },
  });

  await prisma.subscriptionEvent.create({
    data: {
      tenantId,
      eventType: "custom_plan_renewed",
      payload: { newEnd: end } as Prisma.InputJsonValue,
    },
  });

  return updated;
}

/** Super admin override of an offline custom plan's dates/period. */
export async function overrideCustomPlanDates(
  tenantId: string,
  input: { endDate?: string | null; extendDays?: number | null; extendMonths?: number | null }
) {
  const sub = await prisma.tenantSubscription.findUnique({ where: { tenantId } });
  if (!sub) throw new Error("No subscription found");
  if (!sub.planId) throw new Error("No plan assigned");

  const plan = await prisma.subscriptionPlan.findUnique({ where: { id: sub.planId } });
  if (!plan) throw new Error("Plan not found");
  if (plan.paymentMode !== PaymentMode.MANUAL) {
    throw new Error("Override applies to offline (custom) plans only");
  }

  const data: Prisma.TenantSubscriptionUpdateInput = { status: SubscriptionStatus.ACTIVE };
  let newEnd: Date | null = null;
  if (input.endDate) {
    const end = new Date(input.endDate);
    if (Number.isNaN(end.getTime())) throw new Error("Invalid end date");
    data.currentPeriodEnd = end;
    newEnd = end;
  } else if (input.extendDays && input.extendDays > 0) {
    const base = sub.currentPeriodEnd && sub.currentPeriodEnd > new Date() ? sub.currentPeriodEnd : new Date();
    const end = addDays(base, Math.floor(input.extendDays));
    data.currentPeriodEnd = end;
    newEnd = end;
  } else if (input.extendMonths && input.extendMonths > 0) {
    const base = sub.currentPeriodEnd && sub.currentPeriodEnd > new Date() ? sub.currentPeriodEnd : new Date();
    const end = new Date(base);
    end.setMonth(end.getMonth() + input.extendMonths);
    data.currentPeriodEnd = end;
    newEnd = end;
  }

  if (newEnd && sub.currentPeriodStart) {
    const cycleDays = Math.round((newEnd.getTime() - sub.currentPeriodStart.getTime()) / 86400000);
    if (cycleDays > 0) {
      const existingMetadata =
        sub.metadata && typeof sub.metadata === "object" && !Array.isArray(sub.metadata)
          ? (sub.metadata as Record<string, unknown>)
          : {};
      data.metadata = {
        ...existingMetadata,
        days: cycleDays,
      } as Prisma.InputJsonValue;
    }
  }

  return prisma.tenantSubscription.update({ where: { tenantId }, data });
}
