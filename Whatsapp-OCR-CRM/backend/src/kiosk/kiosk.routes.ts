import { Router } from "express";
import { kioskAuth } from "./kiosk-auth";
import { kioskChat, kioskInventorySearch, activateKiosk, generateActivationCodeHandler, createKioskDevice } from "./kiosk.controller";
import { authenticate, requireSuperAdmin } from "../api/middlewares/auth";
import { tenantAuth } from "../api/middlewares/tenant-auth";

const router = Router();

// Public: tablet activates with 6-digit code -> receives token
router.post("/activate", activateKiosk);

// Superadmin: enable/create kiosk device for a tenant (one-time)
router.post("/devices", authenticate, requireSuperAdmin, createKioskDevice);

// Tenant admin: generate 6-digit code for store tablet (self-serve)
router.post("/activation-code", tenantAuth, generateActivationCodeHandler);

// Kiosk token-authenticated routes (tablet)
router.post("/:token/chat", kioskAuth, kioskChat);
router.get("/:token/inventory/search", kioskAuth, kioskInventorySearch);

export default router;
