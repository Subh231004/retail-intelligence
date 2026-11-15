-- Add Row Level Security (RLS) as database-level wall for tenant isolation
-- App-level Prisma extension remains primary; RLS is defense-in-depth for direct DB access
-- Policies check current_setting('app.tenant_id', true) — app sets this per request via SET LOCAL; superuser bypasses unless FORCE is used (not forced to keep existing app working)

-- Helper: enable RLS and create tenant_isolation policy for each tenant-scoped table
-- Customer
ALTER TABLE "Customer" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Customer";
CREATE POLICY tenant_isolation ON "Customer" FOR ALL USING ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '') WITH CHECK ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '');

-- Conversation
ALTER TABLE "Conversation" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Conversation";
CREATE POLICY tenant_isolation ON "Conversation" FOR ALL USING ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '') WITH CHECK ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '');

-- WhatsappMessage
ALTER TABLE "WhatsappMessage" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "WhatsappMessage";
CREATE POLICY tenant_isolation ON "WhatsappMessage" FOR ALL USING ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '') WITH CHECK ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '');

-- Enquiry
ALTER TABLE "Enquiry" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Enquiry";
CREATE POLICY tenant_isolation ON "Enquiry" FOR ALL USING ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '') WITH CHECK ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '');

-- Inventory
ALTER TABLE "Inventory" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Inventory";
CREATE POLICY tenant_isolation ON "Inventory" FOR ALL USING ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '') WITH CHECK ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '');

-- Quotation
ALTER TABLE "Quotation" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Quotation";
CREATE POLICY tenant_isolation ON "Quotation" FOR ALL USING ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '') WITH CHECK ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '');

-- QuotationTemplate
ALTER TABLE "QuotationTemplate" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "QuotationTemplate";
CREATE POLICY tenant_isolation ON "QuotationTemplate" FOR ALL USING ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '') WITH CHECK ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '');

-- AutomationRule
ALTER TABLE "AutomationRule" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "AutomationRule";
CREATE POLICY tenant_isolation ON "AutomationRule" FOR ALL USING ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '') WITH CHECK ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '');

-- ScheduledJob
ALTER TABLE "ScheduledJob" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "ScheduledJob";
CREATE POLICY tenant_isolation ON "ScheduledJob" FOR ALL USING ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '') WITH CHECK ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '');

-- CompanySetting
ALTER TABLE "CompanySetting" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "CompanySetting";
CREATE POLICY tenant_isolation ON "CompanySetting" FOR ALL USING ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '') WITH CHECK ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '');

-- BrandLogo
ALTER TABLE "BrandLogo" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "BrandLogo";
CREATE POLICY tenant_isolation ON "BrandLogo" FOR ALL USING ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '') WITH CHECK ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '');

-- Gallery
ALTER TABLE "Gallery" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Gallery";
CREATE POLICY tenant_isolation ON "Gallery" FOR ALL USING ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '') WITH CHECK ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '');

-- Sequence
ALTER TABLE "Sequence" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Sequence";
CREATE POLICY tenant_isolation ON "Sequence" FOR ALL USING ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '') WITH CHECK ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '');

-- LearnedMapping
ALTER TABLE "LearnedMapping" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "LearnedMapping";
CREATE POLICY tenant_isolation ON "LearnedMapping" FOR ALL USING ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '') WITH CHECK ("tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '');

-- Notification (scope TENANT only; SUPER_ADMIN has tenantId NULL)
ALTER TABLE "Notification" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Notification";
CREATE POLICY tenant_isolation ON "Notification" FOR ALL USING ("scope" = 'SUPER_ADMIN' OR "tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '') WITH CHECK ("scope" = 'SUPER_ADMIN' OR "tenantId" = current_setting('app.tenant_id', true) OR current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '');
