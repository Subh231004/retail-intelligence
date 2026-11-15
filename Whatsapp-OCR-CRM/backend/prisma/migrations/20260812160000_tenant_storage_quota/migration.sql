-- Tenant storage quota (Wasabi soft-warn limits)

ALTER TABLE "Tenant" ADD COLUMN "storageLimitBytes" BIGINT NOT NULL DEFAULT 5368709120;
ALTER TABLE "Tenant" ADD COLUMN "storageUsedBytes" BIGINT NOT NULL DEFAULT 0;
