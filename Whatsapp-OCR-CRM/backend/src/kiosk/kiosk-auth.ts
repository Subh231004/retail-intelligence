import { Request, Response, NextFunction } from "express";
import { prisma } from "../lib/prisma";
import { env } from "../config/env";
import { evaluateSubscriptionAccess } from "../services/subscription-access.service";

export interface KioskRequest extends Request {
  kioskTenantId?: string;
  kioskDeviceId?: string;
}

export async function kioskAuth(req: Request, res: Response, next: NextFunction) {
  if (!env.KIOSK_ENABLED) {
    return res.status(404).json({ detail: "Kiosk not enabled" });
  }
  // New scheme: :tenantSlug?key=... (short key, no 30-day device)
  const tenantSlug = (req.params.tenantSlug as string) || (req.params.token as string);
  const key = (req.query.key as string) || (req.headers["x-kiosk-key"] as string) || (req.query.token as string);
  // Support both new ?key and legacy ksk_ token
  if (tenantSlug && key) {
    const tenant = await prisma.tenant.findUnique({ where: { slug: tenantSlug } });
    if (!tenant || !(tenant as any).kioskKey || (tenant as any).kioskKey !== key) {
      return res.status(401).json({ detail: "Invalid kiosk key", code: "kiosk_invalid_key" });
    }
    if (!tenant.isActive) {
      return res.status(403).json({ detail: "Tenant suspended", code: "tenant_suspended" });
    }
    const access = await evaluateSubscriptionAccess(tenant.id);
    if (access.level !== "full") {
      return res.status(403).json({ detail: "Your subscription plan has expired. Please renew your plan.", code: "subscription_expired" });
    }
    (req as KioskRequest).kioskTenantId = tenant.id;
    (req as KioskRequest).kioskDeviceId = undefined; // no device for new ?key flow (KioskSession.kioskDeviceId nullable)
    (req as any).tenantId = tenant.id;
    return next();
  }
  // Legacy: ksk_ token (KioskDevice)
  const token = (req.params.token as string) || (req.headers["x-kiosk-token"] as string) || (req.query.token as string);
  if (!token) {
    return res.status(401).json({ detail: "Missing kiosk key. Use /kiosk/:tenantSlug?key=...", code: "kiosk_missing_token" });
  }
  const device = await prisma.kioskDevice.findUnique({ where: { token }, include: { tenant: { select: { isActive: true } } } });
  if (!device || !device.isActive) {
    return res.status(401).json({ detail: "Invalid kiosk token", code: "kiosk_invalid_token" });
  }
  if (device.expiresAt.getTime() < Date.now()) {
    return res.status(401).json({ detail: "Kiosk session expired — please reactivate tablet: Settings → Kiosk → Generate new code → /kiosk/activate", code: "kiosk_expired" });
  }
  if (!(device as any).tenant?.isActive) {
    return res.status(403).json({ detail: "Tenant suspended", code: "tenant_suspended" });
  }
  const access = await evaluateSubscriptionAccess(device.tenantId);
  if (access.level !== "full") {
    return res.status(403).json({ detail: "Your subscription plan has expired. Please renew your plan.", code: "subscription_expired" });
  }
  void prisma.kioskDevice.update({ where: { id: device.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
  (req as KioskRequest).kioskTenantId = device.tenantId;
  (req as KioskRequest).kioskDeviceId = device.id;
  (req as any).tenantId = device.tenantId;
  next();
}
