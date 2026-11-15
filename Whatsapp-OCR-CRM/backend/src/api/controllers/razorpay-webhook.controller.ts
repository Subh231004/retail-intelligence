import { Request, Response } from "express";
import { verifyRazorpayWebhookSignature } from "../../lib/razorpay";
import { handleRazorpayWebhookEvent } from "../../services/billing.service";
import { logger } from "../../utils/logger";

export async function razorpayBillingWebhook(req: Request, res: Response) {
  const signature = req.headers["x-razorpay-signature"] as string;
  const rawBody = (req as { rawBody?: Buffer }).rawBody;

  if (!rawBody || !signature) {
    return res.status(400).json({ detail: "Missing signature or body" });
  }

  if (!verifyRazorpayWebhookSignature(rawBody, signature)) {
    logger.warn("Invalid Razorpay webhook signature");
    return res.status(401).json({ detail: "Invalid signature" });
  }

  try {
    const event = req.body as Record<string, unknown>;
    const result = await handleRazorpayWebhookEvent(event);
    return res.json({ ok: true, ...result });
  } catch (error) {
    logger.error("razorpayBillingWebhook: " + error);
    return res.status(500).json({ detail: "Webhook processing failed" });
  }
}
