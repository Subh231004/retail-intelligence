import { Router } from "express";
import { tenantBillingAuth } from "../middlewares/tenant-auth";
import { requireRole } from "../middlewares/auth";
import {
  cancelSubscription,
  getBillingHistory,
  getBillingStatus,
  subscribeToPlan,
  verifySubscriptionPayment,
} from "../controllers/billing.controller";

const router = Router();

router.use(...tenantBillingAuth);

router.get("/status", getBillingStatus);
router.post("/subscribe", requireRole("ADMIN"), subscribeToPlan);
router.post("/verify", requireRole("ADMIN"), verifySubscriptionPayment);
router.post("/cancel", requireRole("ADMIN"), cancelSubscription);
router.get("/history", requireRole("ADMIN"), getBillingHistory);

export default router;
