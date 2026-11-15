import { Router, type Request, type Response, type NextFunction } from "express";
import multer from "multer";
import { tenantAuth } from "../middlewares/tenant-auth";
import { asyncHandler } from "../middlewares/async-handler";
import { UPLOAD_LIMITS } from "../../config/upload-limits";
import { classifyMultipartError } from "../../services/upload-validation.service";
import {
  uploadBatch,
  listBatches,
  getBatchDetails,
  suggestBatchItems,
  lookupInventoryItems,
  mapFields,
  approveItem,
  rejectItem,
  approveAllItems,
  approveSelected,
  rejectSelected,
  clearBatches,
} from "../controllers/inventory-batch.controller";

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: UPLOAD_LIMITS.maxFileSizeBytes, // per-file
    files: UPLOAD_LIMITS.maxFiles, // max file count
    parts: UPLOAD_LIMITS.maxFiles + 1, // file parts + non-file fields
  },
});

// Multi-file batch upload. We run multer manually so any multipart failure
// (missing boundary, oversized file, too many files, wrong field name) is
// converted into a structured JSON error instead of Express's generic HTML.
// The handler then runs only after the multipart body parsed successfully.
router.post("/upload", ...tenantAuth, (req: Request, res: Response, next: NextFunction) => {
  upload.array(UPLOAD_LIMITS.fieldName, UPLOAD_LIMITS.maxFiles)(req, res, (err: unknown) => {
    if (err) {
      const detail = classifyMultipartError(err);
      res.status(detail.status).json({ ok: false, ...detail });
      return;
    }
    next();
  });
}, uploadBatch);

// List all batches for tenant
router.get("/list", ...tenantAuth, listBatches);

// Suggest learned mappings for extracted item names
router.post("/suggest", ...tenantAuth, suggestBatchItems);

// Look up existing inventory matches for extracted product names
router.post("/lookup", ...tenantAuth, lookupInventoryItems);

// Semantic field mapping via LLM for extracted raw data
router.post("/map-fields", ...tenantAuth, mapFields);

// Approve single item
router.put("/items/:itemId/approve", ...tenantAuth, asyncHandler(approveItem));

// Reject single item
router.put("/items/:itemId/reject", ...tenantAuth, rejectItem);

// Bulk approve selected items with per-item edited fields
router.post("/:batchId/approve-selected", ...tenantAuth, asyncHandler(approveSelected));

// Bulk reject selected items
router.post("/:batchId/reject-selected", ...tenantAuth, rejectSelected);

// Bulk approve all pending items in batch
router.post("/:batchId/approve-all", ...tenantAuth, asyncHandler(approveAllItems));

// Clear selected batches from Redis
router.post("/clear", ...tenantAuth, clearBatches);

// Get single batch with items
router.get("/:batchId", ...tenantAuth, getBatchDetails);

export default router;
