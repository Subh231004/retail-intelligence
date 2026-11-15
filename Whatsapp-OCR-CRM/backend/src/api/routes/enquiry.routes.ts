import { Router } from "express";
import {
  createEnquiry,
  listEnquiries,
  listEnquiryBoard,
  getEnquiry,
  updateEnquiry,
  updateEnquiryPipelineStage,
  cloneEnquiryToCustomer,
  finalizeEnquiry,
  reparseSourceData,
  retryEnquiryBatch,
} from "../controllers/enquiry.controller";
import { tenantAuth } from "../middlewares/tenant-auth";

const router = Router();

router.post("/", ...tenantAuth, createEnquiry);
router.get("/", ...tenantAuth, listEnquiries);
router.get("/board", ...tenantAuth, listEnquiryBoard);
router.get("/:id", ...tenantAuth, getEnquiry);
router.put("/:id", ...tenantAuth, updateEnquiry);
router.patch("/:id/pipeline-stage", ...tenantAuth, updateEnquiryPipelineStage);
router.post("/:id/clone-to-customer", ...tenantAuth, cloneEnquiryToCustomer);
router.post("/:id/finalize", ...tenantAuth, finalizeEnquiry);
router.post("/:id/reparse", ...tenantAuth, reparseSourceData);
router.post("/:id/retry-batch", ...tenantAuth, retryEnquiryBatch);

export default router;
