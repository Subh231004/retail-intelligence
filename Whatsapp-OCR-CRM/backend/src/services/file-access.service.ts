import { prisma } from "../lib/prisma";

/**
 * Authorize tenant file download by S3 key.
 * Supports tenant-prefixed keys and legacy paths still referenced in DB.
 */
export async function assertTenantFileAccess(tenantId: string, filePath: string): Promise<boolean> {
  if (filePath.includes("..")) return false;

  if (filePath.startsWith(`tenants/${tenantId}/`)) {
    return true;
  }

  const quotation = await prisma.quotation.findFirst({
    where: {
      tenantId,
      OR: [{ s3Key: filePath }, { tallyS3Key: filePath }],
    },
    select: { id: true },
  });
  if (quotation) return true;

  const company = await prisma.companySetting.findFirst({
    where: { tenantId, qrS3Key: filePath },
    select: { tenantId: true },
  });
  if (company) return true;

  const brandLogo = await prisma.brandLogo.findFirst({
    where: { tenantId, s3Key: filePath },
    select: { id: true },
  });
  if (brandLogo) return true;

  const galleryImage = await prisma.galleryImage.findFirst({
    where: { s3Key: filePath, gallery: { tenantId } },
    select: { id: true },
  });
  if (galleryImage) return true;

  const gallery = await prisma.gallery.findFirst({
    where: { tenantId, pdfS3Key: filePath },
    select: { id: true },
  });
  if (gallery) return true;

  const companySig = await prisma.companySetting.findFirst({
    where: { tenantId, signatureImageS3Key: filePath },
    select: { tenantId: true },
  });
  if (companySig) return true;

  const enquiryImage = await prisma.enquiryImage.findFirst({
    where: { imageUrl: filePath, enquiry: { tenantId } },
    select: { id: true },
  });
  if (enquiryImage) return true;

  const enquiryPart = await prisma.enquiryPart.findFirst({
    where: {
      OR: [{ imageUrl: filePath }, { audioUrl: filePath }],
      enquiry: { tenantId },
    },
    select: { id: true },
  });
  if (enquiryPart) return true;

  const whatsappMedia = await prisma.whatsappMessage.findFirst({
    where: { tenantId, mediaUrl: filePath },
    select: { id: true },
  });
  if (whatsappMedia) return true;

  return false;
}
