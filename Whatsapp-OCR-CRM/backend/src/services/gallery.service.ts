import { prisma } from "../lib/prisma";
import { upload, getBuffer } from "../lib/s3";
import { buildGalleryPdfBuffer } from "../lib/gallery-pdf";
import { logger } from "../utils/logger";
import type { PdfCompanyProfile } from "../lib/quotation-pdf";
import { tenantS3Prefix } from "./tenant.service";

async function loadCompanyProfile(tenantId: string): Promise<PdfCompanyProfile & { primaryColor?: string | null; secondaryColor?: string | null; headerStyle?: string | null; fontFamily?: string | null; pageSize?: string | null; pageOrientation?: string | null }> {
  const [settings, tenant] = await Promise.all([
    prisma.companySetting.findUnique({ where: { tenantId } }),
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }),
  ]);
  const s = settings as any;
  return {
    name: s?.companyName?.trim() || tenant?.name || "",
    address: s?.companyAddress?.trim() || "",
    phone: s?.companyPhone?.trim() || "",
    gstin: s?.companyGstin?.trim() || "",
    primaryColor: s?.primaryColor || "#7F1D1D",
    secondaryColor: s?.secondaryColor || "#991B1B",
    headerStyle: s?.headerStyle || "classic",
    fontFamily: s?.fontFamily || "Helvetica",
    pageSize: s?.pageSize || "A4",
    pageOrientation: s?.pageOrientation || "portrait",
  };
}

export async function regenerateGalleryPdf(galleryId: string, tenantId?: string): Promise<string> {
  const gallery = tenantId
    ? await prisma.gallery.findFirst({
        where: { id: galleryId, tenantId },
        include: { images: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] } },
      })
    : await prisma.gallery.findUnique({
        where: { id: galleryId },
        include: { images: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] } },
      });

  if (!gallery) {
    throw new Error("Gallery not found");
  }
  if (gallery.images.length === 0) {
    throw new Error("Gallery must have at least one image");
  }

  const imageBuffers: Buffer[] = [];
  for (const image of gallery.images) {
    imageBuffers.push(await getBuffer(image.s3Key));
  }

  const companyProfile = await loadCompanyProfile(gallery.tenantId);
  // Load tenant brand logos for header (above company name, not footer)
  const brandLogoRows = await prisma.brandLogo.findMany({
    where: { tenantId: gallery.tenantId },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
  const brandLogos: Buffer[] = [];
  for (const logo of brandLogoRows) {
    try {
      brandLogos.push(await getBuffer(logo.s3Key));
    } catch (e) {
      logger.warn(`Failed to load brand logo ${logo.s3Key} for gallery ${galleryId}: ${e}`);
    }
  }
  const pdfBuffer = await buildGalleryPdfBuffer({
    title: gallery.name,
    companyProfile,
    images: imageBuffers,
    brandLogos,
    primaryColor: (companyProfile as any).primaryColor,
    secondaryColor: (companyProfile as any).secondaryColor,
    headerStyle: (companyProfile as any).headerStyle,
    fontFamily: (companyProfile as any).fontFamily,
    pageSize: (companyProfile as any).pageSize,
    pageOrientation: (companyProfile as any).pageOrientation,
  });

  const key = `${tenantS3Prefix(gallery.tenantId)}/galleries/${galleryId}/catalog.pdf`;
  await upload(key, pdfBuffer, "application/pdf");

  await prisma.gallery.update({
    where: { id: galleryId },
    data: { pdfS3Key: key },
  });

  logger.info(`Regenerated gallery PDF for ${galleryId}`);
  return key;
}
