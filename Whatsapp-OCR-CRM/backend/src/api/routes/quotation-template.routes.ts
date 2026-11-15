import { Router } from "express";
import {
  listQuotationTemplates,
  getQuotationTemplate,
  createQuotationTemplate,
  createTemplateFromEnquiry,
  updateQuotationTemplate,
  deleteQuotationTemplate,
  sendQuotationTemplate,
} from "../controllers/quotation-template.controller";
import { tenantAuth } from "../middlewares/tenant-auth";

const router = Router();

router.get("/", ...tenantAuth, listQuotationTemplates);
router.post("/", ...tenantAuth, createQuotationTemplate);
router.post("/from-enquiry/:enquiryId", ...tenantAuth, createTemplateFromEnquiry);
router.get("/:id", ...tenantAuth, getQuotationTemplate);
router.put("/:id", ...tenantAuth, updateQuotationTemplate);
router.delete("/:id", ...tenantAuth, deleteQuotationTemplate);
router.post("/:id/send", ...tenantAuth, sendQuotationTemplate);

export default router;
