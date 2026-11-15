import { Worker } from "bullmq";
import { redisConnection } from "../lib/redis";
import { prisma } from "../lib/prisma";
import { generateQuotation } from "../services/quotation.service";
import { logger } from "../utils/logger";
import { runWithTenantAsync } from "../lib/tenant-context";

export const quotationWorker = new Worker(
  "quotationQueue",
  async (job) => {
    const { enquiryId, gstPercent, gstMode } = job.data;
    logger.info(`Worker starting quotation generation for enquiry ${enquiryId}`);

    const enquiry = await prisma.enquiry.findUnique({
      where: { id: enquiryId },
      select: { tenantId: true },
    });
    if (!enquiry) {
      throw new Error(`Enquiry ${enquiryId} not found`);
    }

    return runWithTenantAsync(enquiry.tenantId, async () => {
      try {
        const quotation = await generateQuotation(enquiryId, gstPercent, { gstMode });
        logger.info(`Worker completed quotation ${quotation.id} for enquiry ${enquiryId}`);
        return quotation;
      } catch (error) {
        logger.error(`Worker failed quotation generation for enquiry ${enquiryId}: ${error}`);
        throw error;
      }
    });
  },
  {
    connection: redisConnection,
    concurrency: 1,
    lockDuration: 120_000,
  }
);
