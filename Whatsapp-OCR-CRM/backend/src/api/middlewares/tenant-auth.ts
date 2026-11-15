import { authenticate, requireTenant } from "../middlewares/auth";
import { requireActiveSubscription } from "../middlewares/subscription-auth";

/** Tenant CRM APIs — requires active subscription (no trial/grace). */
export const tenantAuth = [authenticate, requireTenant, requireActiveSubscription];

/** Tenant billing APIs — accessible even when subscription is expired. */
export const tenantBillingAuth = [authenticate, requireTenant];
