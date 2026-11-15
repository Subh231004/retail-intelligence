import { Router } from "express";
import { msg91Webhook, simulateInbound } from "../controllers/webhook.controller";
import { razorpayBillingWebhook } from "../controllers/razorpay-webhook.controller";
import { tenantAuth } from "../middlewares/tenant-auth";

const router = Router();

// MSG91 webhook mounted at /webhooks/msg91
// Use the same URL for inbound + outbound delivery reports (Webhook New).
router.post("/msg91", msg91Webhook);
router.post("/msg91/outbound", msg91Webhook);
router.post("/simulate-inbound", ...tenantAuth, simulateInbound);
router.post("/razorpay", razorpayBillingWebhook);

export default router;
