import { Router } from "express";
import { authenticate, requireSuperAdmin } from "../middlewares/auth";
import {
  listTenants,
  createTenant,
  getTenant,
  updateTenant,
  upsertTenantWhatsApp,
  listTenantUsers,
  createTenantUser,
  updateTenantUser,
  resetTenantUserPassword,
  getTenantStats,
} from "../controllers/super-admin.controller";
import {
  assignCustomPlan,
  assignPlan,
  createOrUpdatePlan,
  getBillingConfig,
  getTenantSubscription,
  getTenantSubscriptionHistory,
  grantTenantLifetime,
  hardCancelTenantSubscriptionAdmin,
  listBillingOverview,
  listCustomPlans,
  listPlans,
  overrideCustomPlan,
  patchBillingConfig,
  renewCustomPlanAdmin,
  syncPlan,
} from "../controllers/super-admin-billing.controller";
import {
  listSuperAdminNotifications,
  markSuperAdminNotificationAsRead,
  readAllSuperAdminNotifications,
} from "../controllers/super-admin-notification.controller";

const router = Router();

router.use(authenticate, requireSuperAdmin);

router.get("/tenants", listTenants);
router.post("/tenants", createTenant);
router.get("/tenants/:id", getTenant);
router.patch("/tenants/:id", updateTenant);
router.put("/tenants/:id/whatsapp", upsertTenantWhatsApp);
router.get("/tenants/:id/users", listTenantUsers);
router.post("/tenants/:id/users", createTenantUser);
router.patch("/tenants/:id/users/:userId", updateTenantUser);
router.post("/tenants/:id/users/:userId/reset-password", resetTenantUserPassword);
router.get("/tenants/:id/stats", getTenantStats);

router.get("/billing/overview", listBillingOverview);
router.get("/billing/config", getBillingConfig);
router.patch("/billing/config", patchBillingConfig);
router.get("/billing/plans", listPlans);
router.post("/billing/plans", createOrUpdatePlan);
router.post("/billing/plans/:id/sync", syncPlan);
router.get("/billing/custom-plans", listCustomPlans);
router.get("/tenants/:id/subscription", getTenantSubscription);
router.get("/tenants/:id/subscription/history", getTenantSubscriptionHistory);
router.post("/tenants/:id/subscription/lifetime", grantTenantLifetime);
router.post("/tenants/:id/subscription/assign", assignPlan);
router.post("/tenants/:id/subscription/custom-plan", assignCustomPlan);
router.post("/tenants/:id/subscription/custom-plan/renew", renewCustomPlanAdmin);
router.post("/tenants/:id/subscription/custom-plan/override", overrideCustomPlan);
router.post("/tenants/:id/subscription/hard-cancel", hardCancelTenantSubscriptionAdmin);

router.get("/notifications", listSuperAdminNotifications);
router.post("/notifications/read-all", readAllSuperAdminNotifications);
router.post("/notifications/:id/read", markSuperAdminNotificationAsRead);

export default router;
