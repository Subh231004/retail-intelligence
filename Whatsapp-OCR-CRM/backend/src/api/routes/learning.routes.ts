import { Router } from "express";
import { learningStats } from "../controllers/learning.controller";
import { tenantAuth } from "../middlewares/tenant-auth";
import { requireRole } from "../middlewares/auth";

const router = Router();

router.get("/stats", ...tenantAuth, requireRole("ADMIN"), learningStats);

export default router;
