import { Router } from "express";
import {
  getAutomationMeta,
  listRules,
  getRule,
  createRule,
  updateRule,
  deleteRule,
  getRuleStats,
  getRuleExecutions,
  getRuleConversations,
  listScheduledJobs,
  runNow,
  devTestRule,
  devTestAllRules,
} from "../controllers/automation.controller";
import { tenantAuth } from "../middlewares/tenant-auth";
import { requireRole } from "../middlewares/auth";

const router = Router();

router.get("/meta", ...tenantAuth, getAutomationMeta);
router.get("/rules", ...tenantAuth, listRules);
router.get("/rules/:id", ...tenantAuth, getRule);
router.get("/rules/:id/stats", ...tenantAuth, getRuleStats);
router.get("/rules/:id/executions", ...tenantAuth, getRuleExecutions);
router.get("/rules/:id/conversations", ...tenantAuth, getRuleConversations);
router.post("/rules", ...tenantAuth, createRule);
router.put("/rules/:id", ...tenantAuth, updateRule);
router.delete("/rules/:id", ...tenantAuth, requireRole("ADMIN"), deleteRule);
router.get("/jobs", ...tenantAuth, listScheduledJobs);
router.post("/run-now", ...tenantAuth, runNow);
router.post("/dev/test/:triggerType", ...tenantAuth, devTestRule);
router.post("/dev/test-all", ...tenantAuth, devTestAllRules);

export default router;
