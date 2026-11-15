import { Router } from "express";
import {
  getQuotation,
  regenerateQuotation,
  sendQuotation,
  exportQuotationsTally,
} from "../controllers/quotation.controller";
import { tenantAuth } from "../middlewares/tenant-auth";

const router = Router();

router.get("/tally-export", ...tenantAuth, exportQuotationsTally);
router.get("/:id", ...tenantAuth, getQuotation);
router.post("/:id/regenerate", ...tenantAuth, regenerateQuotation);
router.post("/:id/send", ...tenantAuth, sendQuotation);

export default router;
