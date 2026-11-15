-- CreateTable
CREATE TABLE "InventoryUploadApproval" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "inventoryId" TEXT NOT NULL,
    "productName" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryUploadApproval_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InventoryUploadApproval_batchId_itemId_tenantId_key" ON "InventoryUploadApproval"("batchId", "itemId", "tenantId");

-- CreateIndex
CREATE INDEX "InventoryUploadApproval_tenantId_idx" ON "InventoryUploadApproval"("tenantId");

-- CreateIndex
CREATE INDEX "InventoryUploadApproval_batchId_idx" ON "InventoryUploadApproval"("batchId");
