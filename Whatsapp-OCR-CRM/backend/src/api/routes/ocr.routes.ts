import { Router } from "express";
import multer from "multer";
import {
  processOcr,
  processOcrBase64,
  getOcrResult,
  retryOcrJob,
  listActiveJobs,
  cancelActiveJobs,
} from "../controllers/ocr.controller";
import { tenantAuth } from "../middlewares/tenant-auth";

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

router.post("/process", ...tenantAuth, upload.single("file"), processOcr);
router.post("/process-base64", ...tenantAuth, processOcrBase64);
router.get("/active-jobs/list", ...tenantAuth, listActiveJobs);
router.post("/active-jobs/cancel", ...tenantAuth, cancelActiveJobs);
router.post("/:jobId/retry", ...tenantAuth, retryOcrJob);
router.get("/:jobId", ...tenantAuth, getOcrResult);

export default router;
