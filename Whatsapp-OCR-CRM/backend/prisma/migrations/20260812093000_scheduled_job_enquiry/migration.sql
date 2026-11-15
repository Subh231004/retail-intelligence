-- AlterTable
ALTER TABLE "ScheduledJob" ADD COLUMN "enquiryId" TEXT;

-- CreateIndex
CREATE INDEX "ScheduledJob_enquiryId_status_idx" ON "ScheduledJob"("enquiryId", "status");

-- AddForeignKey
ALTER TABLE "ScheduledJob" ADD CONSTRAINT "ScheduledJob_enquiryId_fkey" FOREIGN KEY ("enquiryId") REFERENCES "Enquiry"("id") ON DELETE SET NULL ON UPDATE CASCADE;
