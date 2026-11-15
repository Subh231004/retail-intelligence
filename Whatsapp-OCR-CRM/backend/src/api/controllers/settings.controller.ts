import { Request, Response } from "express";
import { prisma } from "../../lib/prisma";
import { upload, getPresignedUrl } from "../../lib/s3";
import { logger } from "../../utils/logger";
import { tenantS3Prefix } from "../../services/tenant.service";

async function getOrCreateCompanySetting(tenantId: string) {
  const existing = await prisma.companySetting.findUnique({ where: { tenantId } });
  if (existing) return existing;
  return prisma.companySetting.create({ data: { tenantId } });
}

export function orEnv(value: string | null | undefined, fallback: string): string {
  const trimmed = value?.trim();
  return trimmed ? trimmed : fallback;
}

export function serializeSettings(
  settings: Awaited<ReturnType<typeof getOrCreateCompanySetting>>,
  qrUrl: string | null,
  tenant?: { name: string; slug: string } | null,
  signatureUrl: string | null = null
) {
  const s = settings as any;
  return {
    companyName: orEnv(settings.companyName, tenant?.name ?? ""),
    companyAddress: orEnv(settings.companyAddress, ""),
    companyPhone: orEnv(settings.companyPhone, ""),
    companyGstin: orEnv(settings.companyGstin, ""),
    bankName: settings.bankName,
    accountName: settings.accountName,
    accountNumber: settings.accountNumber,
    ifsc: settings.ifsc,
    branch: settings.branch,
    upiId: settings.upiId,
    qrS3Key: settings.qrS3Key,
    manageStock: Boolean(settings.manageStock),
    primaryColor: s.primaryColor || "#7F1D1D",
    secondaryColor: s.secondaryColor || "#991B1B",
    headerStyle: s.headerStyle || "classic",
    tableStyle: s.tableStyle || "bordered",
    fontFamily: s.fontFamily || "Helvetica",
    footerText: s.footerText || null,
    signatureName: s.signatureName || null,
    signatureDesignation: s.signatureDesignation || null,
    signatureImageS3Key: s.signatureImageS3Key || null,
    signatureImageUrl: signatureUrl,
    documentNumberFormat: s.documentNumberFormat || "QT-{YYYY}-{MM}-{SEQ5}",
    pageSize: s.pageSize || "A4",
    pageOrientation: s.pageOrientation || "portrait",
    colorPreset: s.colorPreset || "professional",
    densityMode: s.densityMode || "comfortable",
    sidebarDefault: s.sidebarDefault || "expanded",
    borderRadius: s.borderRadius || "medium",
    platformDisplayName: s.platformDisplayName || null,
    showPoweredBy: s.showPoweredBy ?? true,
    language: s.language || "en",
    currencyFormat: s.currencyFormat || "INR",
    dateFormat: s.dateFormat || "DD/MM/YYYY",
    numberFormat: s.numberFormat || "indian",
    qrUrl,
    updatedAt: settings.updatedAt.toISOString(),
  };
}

export async function getBranding(req: Request, res: Response) {
  const tenantId = req.tenantId!;

  try {
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { slug: true, name: true },
    });

    const settings = await getOrCreateCompanySetting(tenantId);
    const logo = await prisma.brandLogo.findFirst({
      where: { tenantId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    });

    let logoUrl: string | null = null;
    if (logo?.s3Key) {
      try {
        logoUrl = await getPresignedUrl(logo.s3Key, 3600);
      } catch (error) {
        logger.warn(`Could not presign brand logo for branding: ${error}`);
      }
    }

    const s = settings as any;
    return res.json({
      tenantId,
      companyName: orEnv(settings.companyName, tenant?.name ?? ""),
      logoUrl,
      primaryColor: s.primaryColor || "#7F1D1D",
      secondaryColor: s.secondaryColor || "#991B1B",
      platformDisplayName: s.platformDisplayName || tenant?.name || "",
      showPoweredBy: s.showPoweredBy ?? true,
    });
  } catch (error) {
    logger.error("Error loading branding: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function getCompanySettings(req: Request, res: Response) {
  const tenantId = req.tenantId!;

  try {
    const [settings, tenant] = await Promise.all([
      getOrCreateCompanySetting(tenantId),
      prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { slug: true, name: true },
      }),
    ]);
    let qrUrl: string | null = null;
    if (settings.qrS3Key) {
      try {
        qrUrl = await getPresignedUrl(settings.qrS3Key, 3600);
      } catch (error) {
        logger.warn(`Could not presign QR URL: ${error}`);
      }
    }
    let signatureUrl: string | null = null;
    const sigKey = (settings as any).signatureImageS3Key as string | null;
    if (sigKey) {
      try {
        signatureUrl = await getPresignedUrl(sigKey, 3600);
      } catch (error) {
        logger.warn(`Could not presign signature URL: ${error}`);
      }
    }

    return res.json(serializeSettings(settings, qrUrl, tenant, signatureUrl));
  } catch (error) {
    logger.error("Error loading company settings: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

function isValidHexColor(v: unknown): boolean {
  return typeof v === "string" && /^#[0-9A-Fa-f]{6}$/.test(v.trim());
}

export async function updateCompanySettings(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const {
    companyName,
    companyAddress,
    companyPhone,
    companyGstin,
    bankName,
    accountName,
    accountNumber,
    ifsc,
    branch,
    upiId,
    manageStock,
    primaryColor,
    secondaryColor,
    headerStyle,
    tableStyle,
    fontFamily,
    footerText,
    signatureName,
    signatureDesignation,
    documentNumberFormat,
    pageSize,
    pageOrientation,
    colorPreset,
    densityMode,
    sidebarDefault,
    borderRadius,
    platformDisplayName,
    showPoweredBy,
    language,
    currencyFormat,
    dateFormat,
    numberFormat,
  } = req.body ?? {};

  try {
    const data: Record<string, unknown> = {};
    if (companyName !== undefined) data.companyName = companyName?.trim() || null;
    if (companyAddress !== undefined) data.companyAddress = companyAddress?.trim() || null;
    if (companyPhone !== undefined) data.companyPhone = companyPhone?.trim() || null;
    if (companyGstin !== undefined) data.companyGstin = companyGstin?.trim() || null;
    if (bankName !== undefined) data.bankName = bankName?.trim() || null;
    if (accountName !== undefined) data.accountName = accountName?.trim() || null;
    if (accountNumber !== undefined) data.accountNumber = accountNumber?.trim() || null;
    if (ifsc !== undefined) data.ifsc = ifsc?.trim() || null;
    if (branch !== undefined) data.branch = branch?.trim() || null;
    if (upiId !== undefined) data.upiId = upiId?.trim() || null;

    if (manageStock !== undefined) {
      data.manageStock = Boolean(manageStock);
    }
    if (primaryColor !== undefined) {
      if (primaryColor !== null && primaryColor !== "" && !isValidHexColor(primaryColor)) {
        return res.status(400).json({ detail: "primaryColor must be a valid hex color like #7F1D1D" });
      }
      data.primaryColor = primaryColor ? String(primaryColor).trim().toUpperCase() : null;
    }
    if (secondaryColor !== undefined) {
      if (secondaryColor !== null && secondaryColor !== "" && !isValidHexColor(secondaryColor)) {
        return res.status(400).json({ detail: "secondaryColor must be a valid hex color like #991B1B" });
      }
      data.secondaryColor = secondaryColor ? String(secondaryColor).trim().toUpperCase() : null;
    }
    const allowedHeader = ["minimal", "classic", "modern", "boxed"];
    if (headerStyle !== undefined) {
      if (headerStyle !== null && headerStyle !== "" && !allowedHeader.includes(String(headerStyle))) {
        return res.status(400).json({ detail: `headerStyle must be one of ${allowedHeader.join(", ")}` });
      }
      data.headerStyle = headerStyle ? String(headerStyle) : null;
    }
    const allowedTable = ["striped", "bordered", "minimal", "card"];
    if (tableStyle !== undefined) {
      if (tableStyle !== null && tableStyle !== "" && !allowedTable.includes(String(tableStyle))) {
        return res.status(400).json({ detail: `tableStyle must be one of ${allowedTable.join(", ")}` });
      }
      data.tableStyle = tableStyle ? String(tableStyle) : null;
    }
    const allowedFont = ["Helvetica", "Inter", "Roboto", "Poppins"];
    if (fontFamily !== undefined) {
      if (fontFamily !== null && fontFamily !== "" && !allowedFont.includes(String(fontFamily))) {
        return res.status(400).json({ detail: `fontFamily must be one of ${allowedFont.join(", ")}` });
      }
      data.fontFamily = fontFamily ? String(fontFamily) : null;
    }
    if (footerText !== undefined) data.footerText = footerText ? String(footerText).trim() : null;
    if (signatureName !== undefined) data.signatureName = signatureName ? String(signatureName).trim() : null;
    if (signatureDesignation !== undefined) data.signatureDesignation = signatureDesignation ? String(signatureDesignation).trim() : null;
    if (documentNumberFormat !== undefined) data.documentNumberFormat = documentNumberFormat ? String(documentNumberFormat).trim() : null;
    const allowedPageSize = ["A4", "Letter", "Legal"];
    if (pageSize !== undefined) {
      if (pageSize !== null && pageSize !== "" && !allowedPageSize.includes(String(pageSize))) {
        return res.status(400).json({ detail: `pageSize must be one of ${allowedPageSize.join(", ")}` });
      }
      data.pageSize = pageSize ? String(pageSize) : null;
    }
    const allowedOrient = ["portrait", "landscape"];
    if (pageOrientation !== undefined) {
      if (pageOrientation !== null && pageOrientation !== "" && !allowedOrient.includes(String(pageOrientation))) {
        return res.status(400).json({ detail: `pageOrientation must be one of ${allowedOrient.join(", ")}` });
      }
      data.pageOrientation = pageOrientation ? String(pageOrientation) : null;
    }
    const allowedPreset = ["professional", "vibrant", "minimal", "corporate"];
    if (colorPreset !== undefined) {
      if (colorPreset !== null && colorPreset !== "" && !allowedPreset.includes(String(colorPreset))) {
        return res.status(400).json({ detail: `colorPreset must be one of ${allowedPreset.join(", ")}` });
      }
      data.colorPreset = colorPreset ? String(colorPreset) : null;
    }
    const allowedDensity = ["compact", "comfortable", "spacious"];
    if (densityMode !== undefined) {
      if (densityMode !== null && densityMode !== "" && !allowedDensity.includes(String(densityMode))) {
        return res.status(400).json({ detail: `densityMode must be one of ${allowedDensity.join(", ")}` });
      }
      data.densityMode = densityMode ? String(densityMode) : null;
    }
    const allowedSidebar = ["expanded", "collapsed", "mini"];
    if (sidebarDefault !== undefined) {
      if (sidebarDefault !== null && sidebarDefault !== "" && !allowedSidebar.includes(String(sidebarDefault))) {
        return res.status(400).json({ detail: `sidebarDefault must be one of ${allowedSidebar.join(", ")}` });
      }
      data.sidebarDefault = sidebarDefault ? String(sidebarDefault) : null;
    }
    const allowedRadius = ["none", "small", "medium", "large"];
    if (borderRadius !== undefined) {
      if (borderRadius !== null && borderRadius !== "" && !allowedRadius.includes(String(borderRadius))) {
        return res.status(400).json({ detail: `borderRadius must be one of ${allowedRadius.join(", ")}` });
      }
      data.borderRadius = borderRadius ? String(borderRadius) : null;
    }
    if (platformDisplayName !== undefined) data.platformDisplayName = platformDisplayName ? String(platformDisplayName).trim() : null;
    if (showPoweredBy !== undefined) data.showPoweredBy = Boolean(showPoweredBy);
    const allowedLang = ["en", "hi"];
    if (language !== undefined) {
      if (language !== null && language !== "" && !allowedLang.includes(String(language))) {
        return res.status(400).json({ detail: `language must be one of ${allowedLang.join(", ")}` });
      }
      data.language = language ? String(language) : null;
    }
    const allowedCurr = ["INR", "USD"];
    if (currencyFormat !== undefined) {
      if (currencyFormat !== null && currencyFormat !== "" && !allowedCurr.includes(String(currencyFormat))) {
        return res.status(400).json({ detail: `currencyFormat must be one of ${allowedCurr.join(", ")}` });
      }
      data.currencyFormat = currencyFormat ? String(currencyFormat) : null;
    }
    const allowedDate = ["DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD"];
    if (dateFormat !== undefined) {
      if (dateFormat !== null && dateFormat !== "" && !allowedDate.includes(String(dateFormat))) {
        return res.status(400).json({ detail: `dateFormat must be one of ${allowedDate.join(", ")}` });
      }
      data.dateFormat = dateFormat ? String(dateFormat) : null;
    }
    const allowedNum = ["indian", "international"];
    if (numberFormat !== undefined) {
      if (numberFormat !== null && numberFormat !== "" && !allowedNum.includes(String(numberFormat))) {
        return res.status(400).json({ detail: `numberFormat must be one of ${allowedNum.join(", ")}` });
      }
      data.numberFormat = numberFormat ? String(numberFormat) : null;
    }

    const settings = await prisma.companySetting.upsert({
      where: { tenantId },
      update: data,
      create: { tenantId, ...data },
    });

    let qrUrl: string | null = null;
    if (settings.qrS3Key) {
      try {
        qrUrl = await getPresignedUrl(settings.qrS3Key, 3600);
      } catch {}
    }
    let signatureUrl: string | null = null;
    const sigKey = (settings as any).signatureImageS3Key as string | null;
    if (sigKey) {
      try {
        signatureUrl = await getPresignedUrl(sigKey, 3600);
      } catch {}
    }

    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { slug: true, name: true },
    });

    return res.json({
      ok: true,
      ...serializeSettings(settings, qrUrl, tenant, signatureUrl),
    });
  } catch (error) {
    logger.error("Error updating company settings: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function uploadPaymentQr(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const file = req.file;
  if (!file) {
    return res.status(400).json({ detail: "QR image file is required" });
  }

  const allowed = ["image/png", "image/jpeg", "image/jpg", "image/webp"];
  if (!allowed.includes(file.mimetype)) {
    return res.status(400).json({ detail: "Only PNG, JPEG, or WebP images are allowed" });
  }

  try {
    const ext = file.mimetype === "image/png" ? "png" : file.mimetype === "image/webp" ? "webp" : "jpg";
    const key = `${tenantS3Prefix(tenantId)}/settings/payment-qr-${Date.now()}.${ext}`;
    await upload(key, file.buffer, file.mimetype);

    const settings = await prisma.companySetting.upsert({
      where: { tenantId },
      update: { qrS3Key: key },
      create: { tenantId, qrS3Key: key },
    });

    const qrUrl = await getPresignedUrl(settings.qrS3Key!, 3600);

    return res.json({
      ok: true,
      qrS3Key: settings.qrS3Key,
      qrUrl,
      updatedAt: settings.updatedAt.toISOString(),
    });
  } catch (error) {
    logger.error("Error uploading payment QR: " + error);
    return res.status(500).json({ detail: "Failed to upload payment QR" });
  }
}

export async function uploadSignatureImage(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const file = req.file as Express.Multer.File | undefined;
  if (!file) return res.status(400).json({ detail: "Signature image file is required" });
  const allowed = ["image/png", "image/jpeg", "image/jpg", "image/webp"];
  if (!allowed.includes(file.mimetype)) return res.status(400).json({ detail: "Only PNG, JPEG, or WebP images are allowed" });
  try {
    const ext = file.mimetype === "image/png" ? "png" : file.mimetype === "image/webp" ? "webp" : "jpg";
    const key = `${tenantS3Prefix(tenantId)}/settings/signature-${Date.now()}.${ext}`;
    await upload(key, file.buffer, file.mimetype);
    const settings = await prisma.companySetting.upsert({
      where: { tenantId },
      update: { signatureImageS3Key: key },
      create: { tenantId, signatureImageS3Key: key },
    });
    const signatureImageUrl = await getPresignedUrl(settings.signatureImageS3Key!, 3600);
    return res.json({ ok: true, signatureImageS3Key: settings.signatureImageS3Key, signatureImageUrl, updatedAt: settings.updatedAt.toISOString() });
  } catch (error) {
    logger.error("Error uploading signature image: " + error);
    return res.status(500).json({ detail: "Failed to upload signature image" });
  }
}

export async function listBrandLogos(req: Request, res: Response) {
  const tenantId = req.tenantId!;

  try {
    const logos = await prisma.brandLogo.findMany({
      where: { tenantId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    });
    const items = await Promise.all(
      logos.map(async (logo) => {
        let url: string | null = null;
        try {
          url = await getPresignedUrl(logo.s3Key, 3600);
        } catch (error) {
          logger.warn(`Could not presign brand logo ${logo.id}: ${error}`);
        }
        return {
          id: logo.id,
          name: logo.name,
          s3Key: logo.s3Key,
          sortOrder: logo.sortOrder,
          url,
          createdAt: logo.createdAt.toISOString(),
        };
      })
    );
    return res.json({ items });
  } catch (error) {
    logger.error("Error listing brand logos: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function uploadBrandLogo(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const file = req.file;
  const name = (req.body?.name as string | undefined)?.trim() || null;

  if (!file) {
    return res.status(400).json({ detail: "Logo image file is required" });
  }

  const allowed = ["image/png", "image/jpeg", "image/jpg", "image/webp", "image/svg+xml"];
  if (!allowed.includes(file.mimetype)) {
    return res.status(400).json({ detail: "Only PNG, JPEG, WebP, or SVG images are allowed" });
  }

  try {
    const ext =
      file.mimetype === "image/png"
        ? "png"
        : file.mimetype === "image/webp"
          ? "webp"
          : file.mimetype === "image/svg+xml"
            ? "svg"
            : "jpg";
    const key = `${tenantS3Prefix(tenantId)}/settings/brand-logos/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    await upload(key, file.buffer, file.mimetype);

    const count = await prisma.brandLogo.count({ where: { tenantId } });
    const logo = await prisma.brandLogo.create({
      data: { tenantId, name, s3Key: key, sortOrder: count },
    });

    const url = await getPresignedUrl(logo.s3Key, 3600);

    return res.json({
      ok: true,
      item: {
        id: logo.id,
        name: logo.name,
        s3Key: logo.s3Key,
        sortOrder: logo.sortOrder,
        url,
        createdAt: logo.createdAt.toISOString(),
      },
    });
  } catch (error) {
    logger.error("Error uploading brand logo: " + error);
    return res.status(500).json({ detail: "Failed to upload brand logo" });
  }
}

export async function deleteBrandLogo(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const { id } = req.params;

  try {
    const logo = await prisma.brandLogo.findFirst({ where: { id, tenantId } });
    if (!logo) {
      return res.status(404).json({ detail: "Brand logo not found" });
    }

    await prisma.brandLogo.delete({ where: { id } });

    return res.json({ ok: true });
  } catch (error) {
    logger.error(`Error deleting brand logo ${id}: ` + error);
    return res.status(500).json({ detail: "Failed to delete brand logo" });
  }
}
