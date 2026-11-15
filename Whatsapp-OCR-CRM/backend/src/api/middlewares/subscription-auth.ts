import { Request, Response, NextFunction } from "express";
import { assertTenantHasAccess } from "../../services/subscription-access.service";

/**
 * Blocks CRM APIs when subscription is not active (PENDING_PAYMENT, EXPIRED).
 * Billing routes should NOT use this middleware.
 */
export async function requireActiveSubscription(
  req: Request,
  res: Response,
  next: NextFunction
) {
  if (!req.tenantId) {
    return res.status(403).json({ detail: "No tenant assigned" });
  }

  try {
    const access = await assertTenantHasAccess(req.tenantId);
    (req as Request & { subscriptionAccess?: typeof access }).subscriptionAccess = access;
    next();
  } catch (error: unknown) {
    const err = error as { statusCode?: number; code?: string; message?: string; access?: unknown };
    return res.status(err.statusCode || 402).json({
      detail: err.message || "Subscription required",
      code: err.code || "SUBSCRIPTION_REQUIRED",
      access: err.access,
    });
  }
}
