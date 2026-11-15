import { Router } from "express";
import multer from "multer";
import {
  listGalleries,
  getGallery,
  createGallery,
  updateGallery,
  uploadGalleryImage,
  deleteGalleryImage,
  deleteGallery,
  sendGalleryToCustomer,
} from "../controllers/gallery.controller";
import { tenantAuth } from "../middlewares/tenant-auth";
import { requireRole } from "../middlewares/auth";

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

router.get("/", ...tenantAuth, listGalleries);
router.get("/:id", ...tenantAuth, getGallery);
router.post("/", ...tenantAuth, requireRole("ADMIN"), createGallery);
router.put("/:id", ...tenantAuth, requireRole("ADMIN"), updateGallery);
router.post("/:id/images", ...tenantAuth, requireRole("ADMIN"), upload.single("file"), uploadGalleryImage);
router.delete("/:id/images/:imageId", ...tenantAuth, requireRole("ADMIN"), deleteGalleryImage);
router.delete("/:id", ...tenantAuth, requireRole("ADMIN"), deleteGallery);
router.post("/:id/send", ...tenantAuth, sendGalleryToCustomer);

export default router;
