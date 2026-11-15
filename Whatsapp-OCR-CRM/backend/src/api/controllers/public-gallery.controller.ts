import { Request, Response } from "express";
import { prisma } from "../../lib/prisma";
import { getBuffer } from "../../lib/s3";
import { logger } from "../../utils/logger";
import { verifyPublicTokenForTenant } from "../../utils/public-url";
import { verifyAccess } from "../../api/middlewares/auth";

export async function downloadGalleryPdf(req: Request, res: Response) {
  const { id } = req.params;
  const token = req.query.token as string | undefined;
  const exp = req.query.exp as string | undefined;

  try {
    const gallery = await prisma.gallery.findUnique({ where: { id } });
    if (!gallery?.pdfS3Key) return res.status(404).send("Gallery PDF not found");

    const hasValidToken = verifyPublicTokenForTenant(gallery.tenantId, id, token, exp);

    if (!hasValidToken) {
      let tenantId: string | null = null;
      const rawToken = (req as any).cookies?.access_token || (req.headers.authorization?.toString().split(" ")[1] || "");
      if (rawToken) {
        try {
          const payload = verifyAccess(rawToken) as any;
          if (payload?.tenantId) tenantId = payload.tenantId;
          const user = payload?.sub
            ? await prisma.user.findUnique({
                where: { id: payload.sub },
                select: { tokenVersion: true, emailVerified: true },
              })
            : null;
          if (user && (payload?.ver ?? 0) !== (user.tokenVersion ?? 0)) tenantId = null;
          if (user && !(user as any).emailVerified) tenantId = null;
        } catch {}
      }
      if (!tenantId || tenantId !== gallery.tenantId) {
        return res.status(403).send("Forbidden — invalid or expired link");
      }
    }

    const buffer = await getBuffer(gallery.pdfS3Key);
    const filename = `${gallery.name.replace(/[^a-z0-9-_]+/gi, "-") || "gallery"}.pdf`;

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
    return res.send(buffer);
  } catch (error) {
    logger.error(`Failed to serve gallery PDF ${id}: ${error}`);
    return res.status(500).send("Failed to load gallery PDF");
  }
}
