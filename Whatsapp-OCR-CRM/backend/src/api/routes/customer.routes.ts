import { Router } from "express";
import {
  listCustomers,
  getCustomer,
  updateCustomer,
  updateCustomerStage,
  updateCustomerDnd,
  hideCustomerFromPipeline,
} from "../controllers/customer.controller";
import { tenantAuth } from "../middlewares/tenant-auth";

const router = Router();

router.get("/", ...tenantAuth, listCustomers);
router.get("/:id", ...tenantAuth, getCustomer);
router.patch("/:id", ...tenantAuth, updateCustomer);
router.put("/:id/stage", ...tenantAuth, updateCustomerStage);
router.patch("/:id/dnd", ...tenantAuth, updateCustomerDnd);
router.delete("/:id/pipeline", ...tenantAuth, hideCustomerFromPipeline);

export default router;
