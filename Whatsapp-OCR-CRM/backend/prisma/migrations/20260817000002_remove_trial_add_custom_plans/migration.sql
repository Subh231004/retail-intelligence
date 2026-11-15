-- Remove trial & grace, add custom (offline) plans, platform notifications, per-tenant quotation template.

-- 1. PaymentMode enum for SubscriptionPlan.
CREATE TYPE "PaymentMode" AS ENUM ('AUTOPAY', 'MANUAL');

-- 2. PlatformBillingConfig: drop trial/grace knobs (no longer used).
ALTER TABLE "PlatformBillingConfig" DROP COLUMN IF EXISTS "trialDays";
ALTER TABLE "PlatformBillingConfig" DROP COLUMN IF EXISTS "gracePeriodDays";

-- 3. SubscriptionPlan: add paymentMode.
ALTER TABLE "SubscriptionPlan" ADD COLUMN IF NOT EXISTS "paymentMode" "PaymentMode" NOT NULL DEFAULT 'AUTOPAY';

-- 4. TenantSubscription: drop trial/grace fields, change status default.
ALTER TABLE "TenantSubscription" DROP COLUMN IF EXISTS "trialEndsAt";
ALTER TABLE "TenantSubscription" DROP COLUMN IF EXISTS "graceEndsAt";
ALTER TABLE "TenantSubscription" ALTER COLUMN "status" SET DEFAULT 'PENDING_PAYMENT';

-- 5. Migrate existing data: TRIAL/GRACE -> PENDING_PAYMENT.
UPDATE "TenantSubscription" SET "status" = 'PENDING_PAYMENT' WHERE "status" IN ('TRIAL', 'GRACE');

-- 6. Tenant: whatsappNotConfigured flag.
ALTER TABLE "Tenant" ADD COLUMN IF NOT EXISTS "whatsappNotConfigured" BOOLEAN NOT NULL DEFAULT false;

-- 7. TenantWhatsAppConfig: per-tenant quotation template.
ALTER TABLE "TenantWhatsAppConfig" ADD COLUMN IF NOT EXISTS "quotationTemplate" TEXT;

-- 8. Notification: allow platform-scoped (tenantId nullable), add scope.
ALTER TABLE "Notification" ALTER COLUMN "tenantId" DROP NOT NULL;
ALTER TABLE "Notification" ADD COLUMN IF NOT EXISTS "scope" TEXT NOT NULL DEFAULT 'TENANT';
CREATE INDEX IF NOT EXISTS "Notification_scope_idx" ON "Notification" ("scope");
