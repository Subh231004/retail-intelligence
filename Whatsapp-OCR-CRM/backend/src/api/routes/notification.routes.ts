import { Router } from "express";
import { listNotifications, markAsRead, readAll } from "../controllers/notification.controller";
import { tenantAuth } from "../middlewares/tenant-auth";

const router = Router();

router.get("/", ...tenantAuth, listNotifications);
router.post("/read-all", ...tenantAuth, readAll);
router.post("/:id/read", ...tenantAuth, markAsRead);

export default router;
