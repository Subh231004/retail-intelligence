import { Router } from "express";
import {
  listInventory,
  search,
  vectorSearch,
  createItem,
  updateItem,
  updateRate,
  deleteItem,
  clearInventory,
  rateHistory,
} from "../controllers/inventory.controller";
import { tenantAuth } from "../middlewares/tenant-auth";
import { requireRole } from "../middlewares/auth";

const router = Router();

router.get("/", ...tenantAuth, listInventory);
router.get("/search", ...tenantAuth, search);
router.get("/vector-search", ...tenantAuth, vectorSearch);
router.post("/", ...tenantAuth, requireRole("ADMIN"), createItem);
router.delete("/", ...tenantAuth, requireRole("ADMIN"), clearInventory);
router.put("/:id", ...tenantAuth, requireRole("ADMIN"), updateItem);
router.delete("/:id", ...tenantAuth, requireRole("ADMIN"), deleteItem);
router.put("/:id/rate", ...tenantAuth, updateRate);
router.get("/:id/rate-history", ...tenantAuth, rateHistory);

export default router;
