import { Request, Response } from "express";
import { prisma } from "../../lib/prisma";
import { getBuffer } from "../../lib/s3";
import { ensureQuotationTallyXml } from "../../services/quotation.service";
import { logger } from "../../utils/logger";
import { verifyPublicTokenForTenant } from "../../utils/public-url";
import { verifyAccess } from "../../api/middlewares/auth";

export async function downloadQuotationPdf(req: Request, res: Response) {
  const { id } = req.params;
  const token = req.query.token as string | undefined;
  const exp = req.query.exp as string | undefined;

  try {
    const quotation = await prisma.quotation.findUnique({ where: { id } });
    if (!quotation) return res.status(404).send("Quotation not found");

    const hasValidToken = verifyPublicTokenForTenant(quotation.tenantId, id, token, exp);

    if (!hasValidToken) {
      // Try authenticated tenant fallback (dashboard window.open with cookie)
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
      if (!tenantId || tenantId !== quotation.tenantId) {
        return res.status(403).send("Forbidden — invalid or expired link");
      }
    }

    let buffer: Buffer;
    try {
      buffer = await getBuffer(quotation.s3Key);
    } catch (e: any) {
      const msg = String(e?.message || e);
      if (msg.includes("NoSuchKey") || msg.includes("not exist") || msg.includes("404")) {
        logger.warn(`Quotation ${id} s3Key not in Wasabi (S3-compatible) bucket: ${quotation.s3Key}`);
        return res.status(404).send("Quotation file not found in Wasabi (S3-compatible) storage — it was created before the Wasabi switch. Regenerate the quotation to create it in Wasabi.");
      }
      throw e;
    }
    const ext = quotation.s3Key.split(".").pop()?.toLowerCase();
    let contentType = "application/octet-stream";
    if (ext === "pdf") contentType = "application/pdf";
    else if (ext === "html") contentType = "text/html";

    const filename = `${quotation.number}.${ext || "pdf"}`;
    const download = req.query.download === "1" || req.query.download === "true";
    res.setHeader("Content-Type", contentType);
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader(
      "Content-Disposition",
      download ? `attachment; filename="${filename}"` : `inline; filename="${filename}"`
    );
    return res.send(buffer);
  } catch (error) {
    logger.error(`Failed to serve quotation PDF ${id}: ${error}`);
    return res.status(500).send("Failed to load quotation");
  }
}

export async function downloadQuotationTally(req: Request, res: Response) {
  const { id } = req.params;
  const token = req.query.token as string | undefined;
  const exp = req.query.exp as string | undefined;

  try {
    const quotation = await prisma.quotation.findUnique({ where: { id } });
    if (!quotation) return res.status(404).send("Quotation not found");

    const hasValidToken = verifyPublicTokenForTenant(quotation.tenantId, id, token, exp);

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
      if (!tenantId || tenantId !== quotation.tenantId) {
        return res.status(403).send("Forbidden — invalid or expired link");
      }
    }

    let tallyKey: string;
    try {
      tallyKey = await ensureQuotationTallyXml(id);
    } catch (e: any) {
      logger.error(`Failed to ensure Tally XML ${id}: ${e}`);
      return res.status(500).send("Failed to load Tally XML");
    }
    let buffer: Buffer;
    try {
      buffer = await getBuffer(tallyKey);
    } catch (e: any) {
      const msg = String(e?.message || e);
      if (msg.includes("NoSuchKey") || msg.includes("not exist") || msg.includes("404")) {
        logger.warn(`Tally ${id} not in Wasabi: ${tallyKey}`);
        return res.status(404).send("Tally file not found in Wasabi (S3-compatible) — regenerate quotation.");
      }
      throw e;
    }
    const filename = `${quotation.number}.xml`;

    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    return res.send(buffer);
  } catch (error) {
    logger.error(`Failed to serve quotation Tally XML ${id}: ${error}`);
    return res.status(500).send("Failed to load Tally XML");
  }
}
