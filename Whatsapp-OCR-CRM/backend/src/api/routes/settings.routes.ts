import { Router } from "express";
import multer from "multer";
import {
  getCompanySettings,
  updateCompanySettings,
  uploadPaymentQr,
  uploadSignatureImage,
  listBrandLogos,
  uploadBrandLogo,
  deleteBrandLogo,
  getBranding,
} from "../controllers/settings.controller";
import {
  requestAccountDeletionOtp,
  verifyAccountDeletionOtpAndDelete,
} from "../controllers/account-deletion.controller";
import { tenantAuth } from "../middlewares/tenant-auth";
import { requireRole } from "../middlewares/auth";
import rateLimit from "express-rate-limit";

const router = Router();

const deleteRequestLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 3,
  message: { detail: "Too many deletion requests. Please try again later." },
});

const deleteVerifyLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  message: { detail: "Too many verification attempts. Please try again later." },
});
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

router.get("/branding", ...tenantAuth, getBranding);
router.get("/company", ...tenantAuth, getCompanySettings);
router.put("/company", ...tenantAuth, requireRole("ADMIN"), updateCompanySettings);
router.post(
  "/company/qr",
  ...tenantAuth,
  requireRole("ADMIN"),
  upload.single("file"),
  uploadPaymentQr
);
router.post(
  "/company/signature",
  ...tenantAuth,
  requireRole("ADMIN"),
  upload.single("file"),
  uploadSignatureImage
);

router.get("/brand-logos", ...tenantAuth, listBrandLogos);
router.post(
  "/brand-logos",
  ...tenantAuth,
  requireRole("ADMIN"),
  upload.single("file"),
  uploadBrandLogo
);
router.delete("/brand-logos/:id", ...tenantAuth, requireRole("ADMIN"), deleteBrandLogo);

router.post("/account/delete-request", deleteRequestLimiter, ...tenantAuth, requireRole("ADMIN"), requestAccountDeletionOtp);
router.post("/account/delete-verify", deleteVerifyLimiter, ...tenantAuth, requireRole("ADMIN"), verifyAccountDeletionOtpAndDelete);

export default router;
