import { Router, Request, Response } from "express";
import { getBuffer } from "../../lib/s3";
import { logger } from "../../utils/logger";
import { authenticate, requireTenant } from "../middlewares/auth";
import { assertTenantFileAccess } from "../../services/file-access.service";

const router = Router();

router.get(
  "/files/:path(*)",
  authenticate,
  requireTenant,
  async (req: Request, res: Response) => {
    const filePath = decodeURIComponent(req.params.path || req.params[0] || "");
    const tenantId = req.tenantId!;

    if (!filePath) {
      return res.status(400).send("File path is required");
    }

    const allowed = await assertTenantFileAccess(tenantId, filePath);
    if (!allowed) {
      return res.status(403).send("Forbidden");
    }

    try {
      const buffer = await getBuffer(filePath);

      const ext = filePath.split(".").pop()?.toLowerCase();
      let contentType = "application/octet-stream";
      if (ext === "jpg" || ext === "jpeg") contentType = "image/jpeg";
      else if (ext === "png") contentType = "image/png";
      else if (ext === "webp") contentType = "image/webp";
      else if (ext === "ogg") contentType = "audio/ogg";
      else if (ext === "mp3") contentType = "audio/mpeg";
      else if (ext === "m4a") contentType = "audio/mp4";
      else if (ext === "wav") contentType = "audio/wav";
      else if (ext === "webm") contentType = "audio/webm";
      else if (ext === "pdf") contentType = "application/pdf";
      else if (ext === "xml") contentType = "application/xml";

      res.setHeader("Content-Type", contentType);
      res.setHeader("Cache-Control", "private, max-age=3600");
      return res.send(buffer);
    } catch (error) {
      logger.error(`Failed to serve file ${filePath}: ${error}`);
      return res.status(404).send("File not found");
    }
  }
);

export default router;
