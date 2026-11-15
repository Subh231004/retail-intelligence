import { Request, Response } from "express";
import { prisma } from "../../lib/prisma";
import {
  cancelTenantSubscription,
  createTenantSubscriptionCheckout,
  evaluateSubscriptionAccess,
  getPlatformBillingConfig,
  listActivePlans,
  listPublicPlans,
  verifyTenantSubscriptionPayment,
} from "../../services/billing.service";
import { razorpayEnabled, getRazorpayKeyId } from "../../lib/razorpay";
import { logger } from "../../utils/logger";

export async function getBillingStatus(req: Request, res: Response) {
  try {
    const tenantId = req.tenantId!;
    const [access, config, plans, subscription] = await Promise.all([
      evaluateSubscriptionAccess(tenantId),
      getPlatformBillingConfig(),
      listActivePlans(),
      prisma.tenantSubscription.findUnique({
        where: { tenantId },
        include: {
          plan: {
            select: {
              id: true,
              code: true,
              name: true,
              interval: true,
              amountPaise: true,
              paymentMode: true,
            },
          },
        },
      }),
    ]);

    const subMeta =
      subscription?.metadata && typeof subscription.metadata === "object" && !Array.isArray(subscription.metadata)
        ? (subscription.metadata as Record<string, unknown>)
        : {};

    const pendingCheckout =
      subMeta.pendingCheckout === true &&
      subscription?.plan?.paymentMode === "AUTOPAY" &&
      access.level === "blocked"
        ? {
            keyId: razorpayEnabled() ? getRazorpayKeyId() : null,
            subscriptionId: subscription.razorpaySubscriptionId ?? null,
            razorpayConfigured: razorpayEnabled(),
            plan: subscription.plan,
            amountDisplay:
              subscription.plan.amountPaise === 0
                ? "Free"
                : `₹${(subscription.plan.amountPaise / 100).toLocaleString("en-IN")}`,
          }
        : null;

    return res.json({
      access,
      canManageBilling: req.user?.role === "ADMIN",
      subscription: subscription
        ? {
            id: subscription.id,
            status: subscription.status,
            cancelledAt: subscription.cancelledAt?.toISOString() ?? null,
            currentPeriodStart: subscription.currentPeriodStart?.toISOString() ?? null,
            currentPeriodEnd: subscription.currentPeriodEnd?.toISOString() ?? null,
            lifetimeGrantedAt: subscription.lifetimeGrantedAt?.toISOString() ?? null,
            razorpaySubscriptionId: subscription.razorpaySubscriptionId,
            plan: subscription.plan,
          }
        : null,
      pendingCheckout,
      config: {
        salesContactEmail: config.salesContactEmail,
        salesContactPhone: config.salesContactPhone,
        salesContactUrl: config.salesContactUrl,
      },
      plans: listPublicPlans(plans),
      razorpayEnabled: razorpayEnabled(),
    });
  } catch (error) {
    logger.error("getBillingStatus: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function subscribeToPlan(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const { planCode } = req.body ?? {};

  if (!planCode) {
    return res.status(400).json({ detail: "planCode is required" });
  }

  try {
    const checkout = await createTenantSubscriptionCheckout(tenantId, planCode);
    return res.json(checkout);
  } catch (error: any) {
    logger.error("subscribeToPlan: " + error);
    return res.status(400).json({ detail: error.message || "Failed to create subscription" });
  }
}

export async function verifySubscriptionPayment(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const { razorpayPaymentId, razorpaySubscriptionId, razorpaySignature } = req.body ?? {};

  if (!razorpayPaymentId || !razorpaySubscriptionId || !razorpaySignature) {
    return res.status(400).json({ detail: "Missing Razorpay payment fields" });
  }

  try {
    const access = await verifyTenantSubscriptionPayment(tenantId, {
      razorpayPaymentId,
      razorpaySubscriptionId,
      razorpaySignature,
    });
    return res.json({ ok: true, access });
  } catch (error: any) {
    logger.error("verifySubscriptionPayment: " + error);
    return res.status(400).json({ detail: error.message || "Payment verification failed" });
  }
}

export async function cancelSubscription(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  try {
    const sub = await cancelTenantSubscription(tenantId);
    const access = await evaluateSubscriptionAccess(tenantId);
    return res.json({
      ok: true,
      mode: "soft",
      message: access.daysRemaining
        ? `Cancelled. Access continues for ${access.daysRemaining} more day(s).`
        : "Subscription cancelled.",
      subscription: sub,
      access,
    });
  } catch (error: any) {
    return res.status(400).json({ detail: error.message || "Cancel failed" });
  }
}

export async function getBillingHistory(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  try {
    const events = await prisma.subscriptionEvent.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        eventType: true,
        createdAt: true,
      },
    });
    return res.json({ items: events });
  } catch (error) {
    return res.status(500).json({ detail: "Internal server error" });
  }
}
