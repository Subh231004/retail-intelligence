import Razorpay from "razorpay";
import crypto from "crypto";
import { env } from "../config/env";
import { logger } from "../utils/logger";

let client: Razorpay | null = null;

export function razorpayEnabled(): boolean {
  return Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET);
}

export function getRazorpayClient(): Razorpay {
  if (!razorpayEnabled()) {
    throw new Error("Razorpay is not configured (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET)");
  }
  if (!client) {
    client = new Razorpay({
      key_id: env.RAZORPAY_KEY_ID!,
      key_secret: env.RAZORPAY_KEY_SECRET!,
    });
  }
  return client;
}

export function getRazorpayKeyId(): string {
  if (!env.RAZORPAY_KEY_ID) {
    throw new Error("RAZORPAY_KEY_ID is not configured");
  }
  return env.RAZORPAY_KEY_ID;
}

export function verifyRazorpayWebhookSignature(
  rawBody: Buffer | string,
  signature: string,
  secret?: string
): boolean {
  const webhookSecret = secret || env.RAZORPAY_WEBHOOK_SECRET;
  if (!webhookSecret) {
    logger.warn("RAZORPAY_WEBHOOK_SECRET not set — skipping webhook verification");
    return env.NODE_ENV !== "production";
  }
  try {
    const expected = crypto
      .createHmac("sha256", webhookSecret)
      .update(rawBody)
      .digest("hex");
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
  } catch (error) {
    logger.error("Razorpay webhook signature verification failed: " + error);
    return false;
  }
}

export function verifyRazorpayPaymentSignature(opts: {
  razorpayOrderId?: string;
  razorpayPaymentId: string;
  razorpaySubscriptionId?: string;
  razorpaySignature: string;
}): boolean {
  if (!env.RAZORPAY_KEY_SECRET) return false;
  const body = opts.razorpaySubscriptionId
    ? `${opts.razorpayPaymentId}|${opts.razorpaySubscriptionId}`
    : `${opts.razorpayOrderId}|${opts.razorpayPaymentId}`;
  const expected = crypto.createHmac("sha256", env.RAZORPAY_KEY_SECRET).update(body).digest("hex");
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(opts.razorpaySignature));
  } catch {
    return false;
  }
}

export type RazorpayPlanPeriod = "daily" | "weekly" | "monthly" | "yearly";

export function intervalToRazorpayPeriod(interval: "MONTHLY" | "YEARLY"): {
  period: RazorpayPlanPeriod;
  interval: number;
} {
  if (interval === "YEARLY") return { period: "yearly", interval: 1 };
  return { period: "monthly", interval: 1 };
}
