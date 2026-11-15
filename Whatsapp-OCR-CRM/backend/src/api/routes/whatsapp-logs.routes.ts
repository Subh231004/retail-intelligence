import { Router } from "express";
import { listWhatsappDeliveryLogs } from "../controllers/whatsapp-logs.controller";
import { tenantAuth } from "../middlewares/tenant-auth";

const router = Router();

router.get("/", ...tenantAuth, listWhatsappDeliveryLogs);

export default router;
