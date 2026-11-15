-- Billing paywall: platform config, plans, tenant subscriptions

CREATE TYPE "PlanInterval" AS ENUM ('MONTHLY', 'YEARLY', 'LIFETIME');
CREATE TYPE "SubscriptionStatus" AS ENUM ('TRIAL', 'ACTIVE', 'GRACE', 'EXPIRED', 'LIFETIME', 'CANCELLED');

CREATE TABLE "PlatformBillingConfig" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "trialDays" INTEGER NOT NULL DEFAULT 7,
    "gracePeriodDays" INTEGER NOT NULL DEFAULT 7,
    "salesContactEmail" TEXT,
    "salesContactPhone" TEXT,
    "salesContactUrl" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlatformBillingConfig_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SubscriptionPlan" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "interval" "PlanInterval" NOT NULL,
    "amountPaise" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "razorpayPlanId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isContactSales" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SubscriptionPlan_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SubscriptionPlan_code_key" ON "SubscriptionPlan"("code");

CREATE TABLE "TenantSubscription" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'TRIAL',
    "planId" TEXT,
    "razorpayCustomerId" TEXT,
    "razorpaySubscriptionId" TEXT,
    "trialEndsAt" TIMESTAMP(3),
    "currentPeriodStart" TIMESTAMP(3),
    "currentPeriodEnd" TIMESTAMP(3),
    "graceEndsAt" TIMESTAMP(3),
    "lifetimeGrantedAt" TIMESTAMP(3),
    "lifetimeGrantedBy" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "lastWebhookAt" TIMESTAMP(3),
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TenantSubscription_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TenantSubscription_tenantId_key" ON "TenantSubscription"("tenantId");
CREATE INDEX "TenantSubscription_status_idx" ON "TenantSubscription"("status");
CREATE INDEX "TenantSubscription_razorpaySubscriptionId_idx" ON "TenantSubscription"("razorpaySubscriptionId");
CREATE INDEX "TenantSubscription_razorpayCustomerId_idx" ON "TenantSubscription"("razorpayCustomerId");

CREATE TABLE "SubscriptionEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT,
    "eventType" TEXT NOT NULL,
    "razorpayEventId" TEXT,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SubscriptionEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SubscriptionEvent_razorpayEventId_key" ON "SubscriptionEvent"("razorpayEventId");
CREATE INDEX "SubscriptionEvent_tenantId_idx" ON "SubscriptionEvent"("tenantId");
CREATE INDEX "SubscriptionEvent_eventType_idx" ON "SubscriptionEvent"("eventType");

ALTER TABLE "TenantSubscription" ADD CONSTRAINT "TenantSubscription_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TenantSubscription" ADD CONSTRAINT "TenantSubscription_planId_fkey" FOREIGN KEY ("planId") REFERENCES "SubscriptionPlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;

INSERT INTO "PlatformBillingConfig" ("id", "trialDays", "gracePeriodDays", "salesContactEmail", "updatedAt")
VALUES ('default', 7, 7, 'sales@example.com', NOW());

INSERT INTO "SubscriptionPlan" ("id", "code", "name", "description", "interval", "amountPaise", "currency", "isActive", "isContactSales", "sortOrder", "updatedAt")
VALUES
  ('plan-monthly-free', 'monthly_free', 'Monthly (Free)', 'Free monthly plan via Razorpay', 'MONTHLY', 0, 'INR', true, false, 1, NOW()),
  ('plan-monthly', 'monthly', 'Monthly Pro', 'Monthly subscription', 'MONTHLY', 99900, 'INR', true, false, 2, NOW()),
  ('plan-yearly', 'yearly', 'Yearly Pro', 'Yearly subscription (best value)', 'YEARLY', 999900, 'INR', true, false, 3, NOW()),
  ('plan-lifetime', 'lifetime', 'Lifetime', 'Custom lifetime access — contact sales', 'LIFETIME', 0, 'INR', true, true, 4, NOW());

-- Backfill trial subscriptions for existing tenants
INSERT INTO "TenantSubscription" ("id", "tenantId", "status", "trialEndsAt", "createdAt", "updatedAt")
SELECT
  'sub-' || t."id",
  t."id",
  'TRIAL'::"SubscriptionStatus",
  NOW() + INTERVAL '7 days',
  NOW(),
  NOW()
FROM "Tenant" t
WHERE NOT EXISTS (
  SELECT 1 FROM "TenantSubscription" ts WHERE ts."tenantId" = t."id"
);
