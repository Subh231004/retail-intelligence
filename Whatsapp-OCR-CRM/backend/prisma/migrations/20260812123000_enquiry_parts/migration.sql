-- Unified inbound grouping: EnquiryPart for text + image attachments

CREATE TYPE "EnquiryPartType" AS ENUM ('text', 'image');

CREATE TABLE "EnquiryPart" (
    "id" TEXT NOT NULL,
    "enquiryId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "partType" "EnquiryPartType" NOT NULL,
    "content" TEXT,
    "imageUrl" TEXT,
    "sequence" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EnquiryPart_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EnquiryPart_messageId_key" ON "EnquiryPart"("messageId");
CREATE INDEX "EnquiryPart_enquiryId_sequence_idx" ON "EnquiryPart"("enquiryId", "sequence");

ALTER TABLE "EnquiryPart" ADD CONSTRAINT "EnquiryPart_enquiryId_fkey"
  FOREIGN KEY ("enquiryId") REFERENCES "Enquiry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EnquiryPart" ADD CONSTRAINT "EnquiryPart_messageId_fkey"
  FOREIGN KEY ("messageId") REFERENCES "WhatsappMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill image parts from existing EnquiryImage rows (preserve page order)
INSERT INTO "EnquiryPart" ("id", "enquiryId", "messageId", "partType", "content", "imageUrl", "sequence", "createdAt")
SELECT
  'part_' || ei."id",
  ei."enquiryId",
  ei."messageId",
  'image'::"EnquiryPartType",
  NULL,
  ei."imageUrl",
  ei."pageNumber",
  ei."uploadedAt"
FROM "EnquiryImage" ei
ON CONFLICT ("messageId") DO NOTHING;
