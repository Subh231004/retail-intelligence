import { Router } from "express";
import multer from "multer";
import { uploadInventoryFile } from "../controllers/inventory-upload.controller";
import { tenantAuth } from "../middlewares/tenant-auth";

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

router.post("/", ...tenantAuth, upload.single("file"), uploadInventoryFile);

export default router;
