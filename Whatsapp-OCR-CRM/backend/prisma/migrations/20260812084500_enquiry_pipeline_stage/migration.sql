-- CreateEnum
CREATE TYPE "EnquiryPipelineStage" AS ENUM ('New', 'Quoted', 'Follow_up', 'Negotiation', 'Won', 'Lost');

-- AlterTable Enquiry: sales pipeline + clone lineage
ALTER TABLE "Enquiry" ADD COLUMN "pipelineStage" "EnquiryPipelineStage" NOT NULL DEFAULT 'New';
ALTER TABLE "Enquiry" ADD COLUMN "clonedFromEnquiryId" TEXT;

-- AlterTable EnquiryImage: allow cloned images without WhatsApp message
ALTER TABLE "EnquiryImage" ALTER COLUMN "messageId" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "Enquiry_tenantId_pipelineStage_updatedAt_idx" ON "Enquiry"("tenantId", "pipelineStage", "updatedAt");

-- AddForeignKey
ALTER TABLE "Enquiry" ADD CONSTRAINT "Enquiry_clonedFromEnquiryId_fkey" FOREIGN KEY ("clonedFromEnquiryId") REFERENCES "Enquiry"("id") ON DELETE SET NULL ON UPDATE CASCADE;
