import { Router } from "express";
import { listUsers, createUser, updateUser } from "../controllers/user.controller";
import { tenantAuth } from "../middlewares/tenant-auth";
import { requireRole } from "../middlewares/auth";

const router = Router();

router.get("/", ...tenantAuth, requireRole("ADMIN"), listUsers);
router.post("/", ...tenantAuth, requireRole("ADMIN"), createUser);
router.put("/:id", ...tenantAuth, requireRole("ADMIN"), updateUser);

export default router;
