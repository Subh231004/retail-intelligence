import { Worker } from "bullmq";
import { redisConnection } from "../lib/redis";
import { sendToMsg91 } from "../lib/msg91";
import { logger } from "../utils/logger";
import { markMessageDelivery } from "../services/message-delivery.service";
import { runWithTenantAsync } from "../lib/tenant-context";

export const whatsappWorker = new Worker(
  "whatsappQueue",
  async (job) => {
    const {
      messageId,
      phone,
      type,
      imageUrl,
      caption,
      templateName,
      variables,
      documentHeader,
      templateNamespace,
      text,
      tenantId,
    } = job.data;

    const run = async () => {
      logger.info(`Worker sending WhatsApp message: ${messageId} to ${phone}`);

      try {
        const ack = await sendToMsg91({
          to: phone,
          type,
          imageUrl,
          caption,
          templateName,
          variables,
          documentHeader,
          templateNamespace,
          text,
          crqid: messageId,
          tenantId,
        });

        await markMessageDelivery(messageId, {
          status: "sent",
          waMessageId: ack.messageUuid || ack.messageId,
          msg91RequestId: ack.requestId || ack.messageId,
          failureReason: null,
          templateName: templateName || undefined,
        });

        logger.info(`Worker successfully sent WhatsApp message ${messageId}`);
      } catch (error) {
        const err = error as { response?: { data?: unknown }; message?: string };
        const reason = err.response?.data
          ? typeof err.response.data === "string"
            ? err.response.data
            : JSON.stringify(err.response.data)
          : err.message || String(error);

        await markMessageDelivery(messageId, {
          status: "failed",
          failureReason: reason,
          templateName: templateName || undefined,
        });

        logger.error(`Worker failed sending WhatsApp message ${messageId}: ${error}`);
        throw error;
      }
    };

    if (tenantId) {
      return runWithTenantAsync(tenantId, run);
    }
    return run();
  },
  {
    connection: redisConnection,
    concurrency: 10,
    limiter: {
      max: 10,
      duration: 1000,
    },
  }
);
