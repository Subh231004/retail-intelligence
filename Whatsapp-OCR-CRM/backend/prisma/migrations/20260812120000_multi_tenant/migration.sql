-- Multi-tenant migration: create Tenant tables, add tenantId columns, backfill default tenant

-- 1. Add SUPER_ADMIN to Role enum
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'SUPER_ADMIN' BEFORE 'ADMIN';

-- 2. Create Tenant table
CREATE TABLE IF NOT EXISTS "Tenant" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Tenant_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "Tenant_slug_key" ON "Tenant"("slug");

-- 3. Create TenantWhatsAppConfig
CREATE TABLE IF NOT EXISTS "TenantWhatsAppConfig" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "msg91AuthKey" TEXT NOT NULL DEFAULT '',
    "msg91WebhookSecret" TEXT NOT NULL DEFAULT '',
    "integratedNumber" TEXT NOT NULL,
    "whatsappNamespace" TEXT,
    "templateLanguage" TEXT NOT NULL DEFAULT 'en',
    "galleryTemplate" TEXT NOT NULL DEFAULT 'image_gallery',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TenantWhatsAppConfig_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "TenantWhatsAppConfig_tenantId_key" ON "TenantWhatsAppConfig"("tenantId");
CREATE UNIQUE INDEX IF NOT EXISTS "TenantWhatsAppConfig_integratedNumber_key" ON "TenantWhatsAppConfig"("integratedNumber");

-- 4. Insert default tenant (id generated in migration script via fixed cuid-like id)
INSERT INTO "Tenant" ("id", "name", "slug", "isActive", "createdAt", "updatedAt")
VALUES ('default-tenant-mahabir', 'Mahabir Electricals', 'mahabir', true, NOW(), NOW())
ON CONFLICT DO NOTHING;

-- 5. Add tenantId columns (nullable first for backfill)
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
ALTER TABLE "Conversation" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
ALTER TABLE "WhatsappMessage" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
ALTER TABLE "Enquiry" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
ALTER TABLE "Inventory" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
ALTER TABLE "Notification" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
ALTER TABLE "Quotation" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
ALTER TABLE "QuotationTemplate" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
ALTER TABLE "AutomationRule" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
ALTER TABLE "ScheduledJob" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
ALTER TABLE "ActivityLog" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
ALTER TABLE "Sequence" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
ALTER TABLE "CompanySetting" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
ALTER TABLE "BrandLogo" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
ALTER TABLE "Gallery" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
ALTER TABLE "LearnedMapping" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- 6. Backfill tenantId
UPDATE "User" SET "tenantId" = 'default-tenant-mahabir' WHERE "tenantId" IS NULL AND "role" != 'SUPER_ADMIN';
UPDATE "Customer" SET "tenantId" = 'default-tenant-mahabir' WHERE "tenantId" IS NULL;
UPDATE "Conversation" SET "tenantId" = 'default-tenant-mahabir' WHERE "tenantId" IS NULL;
UPDATE "WhatsappMessage" wm SET "tenantId" = c."tenantId"
FROM "Conversation" c WHERE wm."conversationId" = c."id" AND wm."tenantId" IS NULL;
UPDATE "Enquiry" SET "tenantId" = 'default-tenant-mahabir' WHERE "tenantId" IS NULL;
UPDATE "Inventory" SET "tenantId" = 'default-tenant-mahabir' WHERE "tenantId" IS NULL;
UPDATE "Notification" SET "tenantId" = 'default-tenant-mahabir' WHERE "tenantId" IS NULL;
UPDATE "Quotation" q SET "tenantId" = e."tenantId"
FROM "Enquiry" e WHERE q."enquiryId" = e."id" AND q."tenantId" IS NULL;
UPDATE "QuotationTemplate" SET "tenantId" = 'default-tenant-mahabir' WHERE "tenantId" IS NULL;
UPDATE "AutomationRule" SET "tenantId" = 'default-tenant-mahabir' WHERE "tenantId" IS NULL;
UPDATE "ScheduledJob" sj SET "tenantId" = c."tenantId"
FROM "Customer" c WHERE sj."customerId" = c."id" AND sj."tenantId" IS NULL;
UPDATE "ActivityLog" SET "tenantId" = 'default-tenant-mahabir' WHERE "tenantId" IS NULL;
UPDATE "Sequence" SET "tenantId" = 'default-tenant-mahabir' WHERE "tenantId" IS NULL;
UPDATE "CompanySetting" SET "tenantId" = 'default-tenant-mahabir' WHERE "tenantId" IS NULL;
UPDATE "BrandLogo" SET "tenantId" = 'default-tenant-mahabir' WHERE "tenantId" IS NULL;
UPDATE "Gallery" SET "tenantId" = 'default-tenant-mahabir' WHERE "tenantId" IS NULL;
UPDATE "LearnedMapping" lm SET "tenantId" = i."tenantId"
FROM "Inventory" i WHERE lm."inventory_id" = i."id" AND lm."tenantId" IS NULL;

-- 7. Make tenantId NOT NULL where required (except User for SUPER_ADMIN, ActivityLog optional)
ALTER TABLE "Customer" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "Conversation" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "WhatsappMessage" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "Enquiry" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "Inventory" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "Notification" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "Quotation" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "QuotationTemplate" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "AutomationRule" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "ScheduledJob" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "Sequence" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "CompanySetting" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "BrandLogo" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "Gallery" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "LearnedMapping" ALTER COLUMN "tenantId" SET NOT NULL;

-- 8. Drop old unique constraints and add composite uniques
ALTER TABLE "Customer" DROP CONSTRAINT IF EXISTS "Customer_phone_key";
CREATE UNIQUE INDEX IF NOT EXISTS "Customer_tenantId_phone_key" ON "Customer"("tenantId", "phone");

ALTER TABLE "Conversation" DROP CONSTRAINT IF EXISTS "Conversation_waConversationId_key";
CREATE UNIQUE INDEX IF NOT EXISTS "Conversation_tenantId_waConversationId_key" ON "Conversation"("tenantId", "waConversationId");

ALTER TABLE "Inventory" DROP CONSTRAINT IF EXISTS "Inventory_name_key";
CREATE UNIQUE INDEX IF NOT EXISTS "Inventory_tenantId_name_key" ON "Inventory"("tenantId", "name");

ALTER TABLE "Quotation" DROP CONSTRAINT IF EXISTS "Quotation_number_key";
CREATE UNIQUE INDEX IF NOT EXISTS "Quotation_tenantId_number_key" ON "Quotation"("tenantId", "number");

ALTER TABLE "AutomationRule" DROP CONSTRAINT IF EXISTS "AutomationRule_triggerType_key";
CREATE UNIQUE INDEX IF NOT EXISTS "AutomationRule_tenantId_triggerType_key" ON "AutomationRule"("tenantId", "triggerType");

ALTER TABLE "Sequence" DROP CONSTRAINT IF EXISTS "Sequence_key_key";
CREATE UNIQUE INDEX IF NOT EXISTS "Sequence_tenantId_key_key" ON "Sequence"("tenantId", "key");

ALTER TABLE "CompanySetting" DROP CONSTRAINT IF EXISTS "CompanySetting_pkey";
ALTER TABLE "CompanySetting" ADD CONSTRAINT "CompanySetting_pkey" PRIMARY KEY ("id");
CREATE UNIQUE INDEX IF NOT EXISTS "CompanySetting_tenantId_key" ON "CompanySetting"("tenantId");

ALTER TABLE "LearnedMapping" DROP CONSTRAINT IF EXISTS "LearnedMapping_lookup_key_lookup_kind_key";
CREATE UNIQUE INDEX IF NOT EXISTS "LearnedMapping_tenantId_lookup_key_lookup_kind_key" ON "LearnedMapping"("tenantId", "lookup_key", "lookup_kind");

-- 9. Add foreign keys
ALTER TABLE "User" ADD CONSTRAINT "User_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TenantWhatsAppConfig" ADD CONSTRAINT "TenantWhatsAppConfig_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WhatsappMessage" ADD CONSTRAINT "WhatsappMessage_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Enquiry" ADD CONSTRAINT "Enquiry_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Inventory" ADD CONSTRAINT "Inventory_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "QuotationTemplate" ADD CONSTRAINT "QuotationTemplate_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AutomationRule" ADD CONSTRAINT "AutomationRule_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ScheduledJob" ADD CONSTRAINT "ScheduledJob_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ActivityLog" ADD CONSTRAINT "ActivityLog_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Sequence" ADD CONSTRAINT "Sequence_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompanySetting" ADD CONSTRAINT "CompanySetting_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "BrandLogo" ADD CONSTRAINT "BrandLogo_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Gallery" ADD CONSTRAINT "Gallery_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LearnedMapping" ADD CONSTRAINT "LearnedMapping_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 10. Indexes
CREATE INDEX IF NOT EXISTS "User_tenantId_idx" ON "User"("tenantId");
CREATE INDEX IF NOT EXISTS "Customer_tenantId_idx" ON "Customer"("tenantId");
CREATE INDEX IF NOT EXISTS "Conversation_tenantId_idx" ON "Conversation"("tenantId");
CREATE INDEX IF NOT EXISTS "WhatsappMessage_tenantId_idx" ON "WhatsappMessage"("tenantId");
CREATE INDEX IF NOT EXISTS "Enquiry_tenantId_idx" ON "Enquiry"("tenantId");
CREATE INDEX IF NOT EXISTS "Inventory_tenantId_idx" ON "Inventory"("tenantId");
CREATE INDEX IF NOT EXISTS "Notification_tenantId_idx" ON "Notification"("tenantId");
CREATE INDEX IF NOT EXISTS "Quotation_tenantId_idx" ON "Quotation"("tenantId");
CREATE INDEX IF NOT EXISTS "QuotationTemplate_tenantId_idx" ON "QuotationTemplate"("tenantId");
CREATE INDEX IF NOT EXISTS "AutomationRule_tenantId_idx" ON "AutomationRule"("tenantId");
CREATE INDEX IF NOT EXISTS "ScheduledJob_tenantId_idx" ON "ScheduledJob"("tenantId");
CREATE INDEX IF NOT EXISTS "ActivityLog_tenantId_idx" ON "ActivityLog"("tenantId");
CREATE INDEX IF NOT EXISTS "Sequence_tenantId_idx" ON "Sequence"("tenantId");
CREATE INDEX IF NOT EXISTS "BrandLogo_tenantId_idx" ON "BrandLogo"("tenantId");
CREATE INDEX IF NOT EXISTS "Gallery_tenantId_idx" ON "Gallery"("tenantId");
CREATE INDEX IF NOT EXISTS "LearnedMapping_tenantId_idx" ON "LearnedMapping"("tenantId");
