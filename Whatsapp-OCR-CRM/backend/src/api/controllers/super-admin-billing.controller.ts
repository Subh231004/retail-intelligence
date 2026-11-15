import { Request, Response } from "express";
import { PaymentMode, PlanInterval } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import {
  assignCustomPlanToTenant,
  assignPlanToTenant,
  getPlatformBillingConfig,
  grantLifetimeAccess,
  hardCancelTenantSubscription,
  listActivePlans,
  overrideCustomPlanDates,
  renewCustomPlan,
  syncPlanToRazorpay,
  updatePlatformBillingConfig,
  upsertSubscriptionPlan,
} from "../../services/billing.service";
import { evaluateSubscriptionAccess } from "../../services/subscription-access.service";
import { createSuperAdminNotification } from "../../utils/notification";
import { logger } from "../../utils/logger";

export async function getBillingConfig(req: Request, res: Response) {
  try {
    const config = await getPlatformBillingConfig();
    const plans = await prisma.subscriptionPlan.findMany({ orderBy: { sortOrder: "asc" } });
    return res.json({ config, plans });
  } catch (error) {
    logger.error("getBillingConfig: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function patchBillingConfig(req: Request, res: Response) {
  const { salesContactEmail, salesContactPhone, salesContactUrl } = req.body ?? {};

  try {
    const config = await updatePlatformBillingConfig({
      salesContactEmail,
      salesContactPhone,
      salesContactUrl,
    });
    return res.json(config);
  } catch (error) {
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function listPlans(req: Request, res: Response) {
  try {
    const plans = await prisma.subscriptionPlan.findMany({ orderBy: { sortOrder: "asc" } });
    return res.json({ items: plans });
  } catch (error) {
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function createOrUpdatePlan(req: Request, res: Response) {
  const {
    id,
    code,
    name,
    description,
    interval,
    paymentMode,
    amountPaise,
    currency,
    isActive,
    isContactSales,
    sortOrder,
    razorpayPlanId,
    billingCycleDays,
  } = req.body ?? {};

  if (!code || !name || !interval) {
    return res.status(400).json({ detail: "code, name, and interval are required" });
  }

  if (!Object.values(PlanInterval).includes(interval)) {
    return res.status(400).json({ detail: "Invalid interval" });
  }

  let normalizedPaymentMode: PaymentMode | undefined;
  if (paymentMode !== undefined) {
    if (!Object.values(PaymentMode).includes(paymentMode)) {
      return res.status(400).json({ detail: "paymentMode must be AUTOPAY or MANUAL" });
    }
    normalizedPaymentMode = paymentMode;
  }

  let normalizedRazorpayPlanId: string | null | undefined;
  if (typeof razorpayPlanId === "string") {
    normalizedRazorpayPlanId = razorpayPlanId.trim() === "" ? null : razorpayPlanId.trim();
  } else if (razorpayPlanId !== undefined) {
    return res.status(400).json({ detail: "razorpayPlanId must be a string" });
  }

  let normalizedBillingCycleDays: number | null | undefined;
  if (billingCycleDays !== undefined && billingCycleDays !== null && billingCycleDays !== "") {
    const n = Number(billingCycleDays);
    if (!Number.isFinite(n) || n <= 0) {
      return res.status(400).json({ detail: "billingCycleDays must be a positive number" });
    }
    normalizedBillingCycleDays = Math.floor(n);
  } else if (billingCycleDays !== undefined) {
    normalizedBillingCycleDays = null;
  }

  try {
    const plan = await upsertSubscriptionPlan({
      id,
      code,
      name,
      description,
      interval,
      paymentMode: normalizedPaymentMode,
      amountPaise: Number(amountPaise ?? 0),
      currency,
      isActive,
      isContactSales,
      sortOrder: sortOrder != null ? Number(sortOrder) : undefined,
      razorpayPlanId: normalizedRazorpayPlanId,
      billingCycleDays: normalizedBillingCycleDays,
    });
    return res.json(plan);
  } catch (error: any) {
    return res.status(400).json({ detail: error.message || "Failed to save plan" });
  }
}

export async function syncPlan(req: Request, res: Response) {
  const { id } = req.params;
  try {
    const plan = await syncPlanToRazorpay(id);
    return res.json(plan);
  } catch (error: any) {
    return res.status(400).json({ detail: error.message || "Sync failed" });
  }
}

export async function getTenantSubscription(req: Request, res: Response) {
  const { id: tenantId } = req.params;
  try {
    const [access, subscription, events] = await Promise.all([
      evaluateSubscriptionAccess(tenantId),
      prisma.tenantSubscription.findUnique({
        where: { tenantId },
        include: { plan: true },
      }),
      prisma.subscriptionEvent.findMany({
        where: { tenantId },
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
    ]);
    return res.json({ access, subscription, events });
  } catch (error) {
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function getTenantSubscriptionHistory(req: Request, res: Response) {
  const { id: tenantId } = req.params;
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const offset = Number(req.query.offset) || 0;
  try {
    const [total, events] = await Promise.all([
      prisma.subscriptionEvent.count({ where: { tenantId } }),
      prisma.subscriptionEvent.findMany({
        where: { tenantId },
        orderBy: { createdAt: "desc" },
        take: limit,
        skip: offset,
      }),
    ]);
    return res.json({ items: events, total, limit, offset });
  } catch (error) {
    logger.error(`getTenantSubscriptionHistory ${tenantId}: ` + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function grantTenantLifetime(req: Request, res: Response) {
  const { id: tenantId } = req.params;
  try {
    const sub = await grantLifetimeAccess(tenantId, req.user!.id);
    const access = await evaluateSubscriptionAccess(tenantId);
    return res.json({ subscription: sub, access });
  } catch (error: any) {
    return res.status(400).json({ detail: error.message || "Failed to grant lifetime" });
  }
}

export async function hardCancelTenantSubscriptionAdmin(req: Request, res: Response) {
  const { id: tenantId } = req.params;
  try {
    const sub = await hardCancelTenantSubscription(tenantId, req.user!.id);
    const access = await evaluateSubscriptionAccess(tenantId);
    return res.json({
      ok: true,
      mode: "hard",
      message: "Access revoked immediately",
      subscription: sub,
      access,
    });
  } catch (error: any) {
    return res.status(400).json({ detail: error.message || "Hard cancel failed" });
  }
}

export async function assignCustomPlan(req: Request, res: Response) {
  const { id: tenantId } = req.params;
  const { planId, startDate, period, days } = req.body ?? {};

  if (!planId) {
    return res.status(400).json({ detail: "planId is required" });
  }

  try {
    const sub = await assignCustomPlanToTenant(
      tenantId,
      {
        planId,
        startDate: startDate || null,
        period: period || null,
        days: days != null ? Number(days) : null,
      },
      req.user!.id
    );
    const access = await evaluateSubscriptionAccess(tenantId);
    await createSuperAdminNotification(
      "Custom plan assigned",
      `Custom plan activated for ${tenantId}`,
      "subscription"
    );
    return res.json({ subscription: sub, access });
  } catch (error: any) {
    return res.status(400).json({ detail: error.message || "Failed to assign custom plan" });
  }
}

export async function assignPlan(req: Request, res: Response) {
  const { id: tenantId } = req.params;
  const { planId, startDate, period, days } = req.body ?? {};

  if (!planId) {
    return res.status(400).json({ detail: "planId is required" });
  }

  try {
    const result = await assignPlanToTenant(
      tenantId,
      {
        planId,
        startDate: startDate || null,
        period: period || null,
        days: days != null ? Number(days) : null,
      },
      req.user!.id
    );

    const checkout = (result as any)?.checkout as
      | {
          pendingPayment?: boolean;
          razorpayConfigured?: boolean;
          keyId?: string | null;
          subscriptionId?: string | null;
          plan?: { code: string; name: string; amountPaise: number; interval: string };
        }
      | undefined;

    if (checkout?.pendingPayment) {
      await createSuperAdminNotification(
        "Autopay plan assigned",
        `AUTOPAY plan "${checkout.plan?.name}" assigned to ${tenantId}. Tenant must pay via Razorpay to activate.`,
        "subscription"
      );
      return res.json({
        ok: true,
        pendingPayment: true,
        message: checkout.razorpayConfigured
          ? "Autopay plan assigned. Tenant must complete Razorpay payment to activate."
          : "Autopay plan assigned, but Razorpay is not configured on the server. Tenant cannot pay yet.",
        checkout,
        subscription: (result as any).subscription,
        access: (result as any).access,
      });
    }

    const access = await evaluateSubscriptionAccess(tenantId);
    await createSuperAdminNotification(
      "Plan assigned",
      `Plan activated for ${tenantId}`,
      "subscription"
    );
    return res.json({ subscription: (result as any).subscription ?? result, access });
  } catch (error: any) {
    return res.status(400).json({ detail: error.message || "Failed to assign plan" });
  }
}

export async function renewCustomPlanAdmin(req: Request, res: Response) {
  const { id: tenantId } = req.params;
  const { extendDays } = req.body ?? {};

  try {
    const sub = await renewCustomPlan(tenantId, extendDays ? Number(extendDays) : undefined);
    const access = await evaluateSubscriptionAccess(tenantId);
    return res.json({ subscription: sub, access });
  } catch (error: any) {
    return res.status(400).json({ detail: error.message || "Renewal failed" });
  }
}

export async function overrideCustomPlan(req: Request, res: Response) {
  const { id: tenantId } = req.params;
  const { endDate, extendDays, extendMonths } = req.body ?? {};

  try {
    const sub = await overrideCustomPlanDates(tenantId, {
      endDate: endDate != null ? String(endDate) : null,
      extendDays: extendDays != null ? Number(extendDays) : null,
      extendMonths: extendMonths != null ? Number(extendMonths) : null,
    });
    const access = await evaluateSubscriptionAccess(tenantId);
    return res.json({ subscription: sub, access });
  } catch (error: any) {
    return res.status(400).json({ detail: error.message || "Override failed" });
  }
}

export async function listCustomPlans(req: Request, res: Response) {
  try {
    const plans = await prisma.subscriptionPlan.findMany({
      where: { paymentMode: PaymentMode.MANUAL },
      orderBy: { sortOrder: "asc" },
    });
    return res.json({ items: plans });
  } catch (error) {
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function listBillingOverview(req: Request, res: Response) {
  try {
    const [config, plans, subscriptions] = await Promise.all([
      getPlatformBillingConfig(),
      listActivePlans(),
      prisma.tenantSubscription.findMany({
        include: {
          tenant: { select: { id: true, name: true, slug: true } },
          plan: { select: { code: true, name: true } },
        },
        orderBy: { updatedAt: "desc" },
      }),
    ]);

    const byStatus: Record<string, number> = {};
    for (const s of subscriptions) {
      byStatus[s.status] = (byStatus[s.status] || 0) + 1;
    }

    return res.json({
      config,
      plans,
      stats: { total: subscriptions.length, byStatus },
      recent: subscriptions.slice(0, 20),
    });
  } catch (error) {
    return res.status(500).json({ detail: "Internal server error" });
  }
}
