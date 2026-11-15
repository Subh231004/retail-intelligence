import { prisma } from "../lib/prisma";
import { upload, getPresignedUrl, getBuffer } from "../lib/s3";
import { buildQuotationPdfBuffer } from "../lib/quotation-pdf";
import { buildQuotationTallyXml } from "../lib/quotation-tally-xml";
import { logger } from "../utils/logger";
import { calculateGstTotals, type GstMode } from "../utils/gst-calculation";
import { tenantS3Prefix } from "./tenant.service";
import { checkStockForEnquiryItems, reserveStockForQuotation, StockCheckResult } from "./stock-check.service";

function isPdfBuffer(buffer: Buffer): boolean {
  return buffer.length >= 5 && buffer.subarray(0, 5).toString("ascii") === "%PDF-";
}

type EnquiryWithRelations = {
  id: string;
  tenantId: string;
  gstPercent?: number;
  gstMode?: string;
  deliveryCharge?: number;
  billCustomerName?: string | null;
  billCustomerPhone?: string | null;
  billCustomerCompany?: string | null;
  customer: {
    id: string;
    name: string | null;
    phone: string | null;
    company: string | null;
  };
  items: Array<{
    productName: string;
    qty: number;
    unit: string | null;
    rate: number | null;
    inventoryId: string | null;
    _stockCheck?: StockCheckResult;
  }>;
};

function resolveBillCustomer(enquiry: EnquiryWithRelations) {
  return {
    id: enquiry.customer.id,
    name: enquiry.billCustomerName ?? enquiry.customer.name,
    phone: enquiry.billCustomerPhone ?? enquiry.customer.phone,
    company: enquiry.billCustomerCompany ?? enquiry.customer.company,
  };
}

async function loadCompanyBillSettings(tenantId: string) {
  const [settings, tenant] = await Promise.all([
    prisma.companySetting.findUnique({ where: { tenantId } }),
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }),
  ]);
  if (!settings) {
    return {
      bank: null,
      qrImage: null as Buffer | null,
      companyProfile: {
        name: tenant?.name ?? null,
        address: null,
        phone: null,
        gstin: null,
      },
      brandLogos: [] as Buffer[],
      primaryColor: "#7F1D1D",
      secondaryColor: "#991B1B",
      currencyFormat: "INR",
      dateFormat: "DD/MM/YYYY",
      numberFormat: "indian",
      language: "en",
    };
  }

  let qrImage: Buffer | null = null;
  if (settings.qrS3Key) {
    try {
      qrImage = await getBuffer(settings.qrS3Key);
    } catch (error) {
      logger.warn(`Could not load payment QR from ${settings.qrS3Key}: ${error}`);
    }
  }

  const brandLogoRecords = await prisma.brandLogo.findMany({
    where: { tenantId },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
  const brandLogos: Buffer[] = [];
  for (const logo of brandLogoRecords) {
    try {
      brandLogos.push(await getBuffer(logo.s3Key));
    } catch (error) {
      logger.warn(`Could not load brand logo from ${logo.s3Key}: ${error}`);
    }
  }

  let signatureImage: Buffer | null = null;
  const sigKey = (settings as any).signatureImageS3Key as string | null;
  if (sigKey) {
    try {
      signatureImage = await getBuffer(sigKey);
    } catch (error) {
      logger.warn(`Could not load signature image from ${sigKey}: ${error}`);
    }
  }
  const s = settings as any;
  return {
    bank: {
      bankName: settings.bankName,
      accountName: settings.accountName,
      accountNumber: settings.accountNumber,
      ifsc: settings.ifsc,
      branch: settings.branch,
      upiId: settings.upiId,
    },
    qrImage,
    companyProfile: {
      name: settings.companyName?.trim() || tenant?.name || null,
      address: settings.companyAddress?.trim() || null,
      phone: settings.companyPhone?.trim() || null,
      gstin: settings.companyGstin?.trim() || null,
    },
    brandLogos,
    primaryColor: s.primaryColor || "#7F1D1D",
    secondaryColor: s.secondaryColor || "#991B1B",
    headerStyle: s.headerStyle || "classic",
    tableStyle: s.tableStyle || "bordered",
    fontFamily: s.fontFamily || "Helvetica",
    footerText: s.footerText || null,
    signatureName: s.signatureName || null,
    signatureDesignation: s.signatureDesignation || null,
    signatureImage,
    pageSize: s.pageSize || "A4",
    pageOrientation: s.pageOrientation || "portrait",
    documentNumberFormat: s.documentNumberFormat || "QT-{YYYY}-{MM}-{SEQ5}",
    currencyFormat: s.currencyFormat || "INR",
    dateFormat: s.dateFormat || "DD/MM/YYYY",
    numberFormat: s.numberFormat || "indian",
    language: s.language || "en",
  };
}

async function saveQuotationPdfForEnquiry(
  enquiry: EnquiryWithRelations,
  quotationNumber: string,
  gstPercent?: number,
  gstMode?: GstMode
) {
  const percent = gstPercent ?? enquiry.gstPercent ?? 18;
  const mode = (gstMode ?? enquiry.gstMode ?? "exclusive") as GstMode;
  const delivery = enquiry.deliveryCharge ?? 0;
  const lineItems = enquiry.items.map((item) => ({
    qty: item.qty,
    rate: item.rate || 0,
  }));
  const { subtotal, deliveryCharge, gstAmount, roundOff, grandTotal } = calculateGstTotals(
    lineItems,
    percent,
    mode,
    delivery
  );
  const { bank, qrImage, companyProfile, brandLogos, primaryColor, secondaryColor, headerStyle, tableStyle, fontFamily, footerText, signatureName, signatureDesignation, signatureImage, pageSize, pageOrientation, currencyFormat, dateFormat, numberFormat, language } = await loadCompanyBillSettings(enquiry.tenantId);

  const buffer = await buildQuotationPdfBuffer({
    quotationNumber,
    customer: resolveBillCustomer(enquiry),
    items: enquiry.items,
    subtotal,
    deliveryCharge,
    gstPercent: percent,
    gstMode: mode,
    gstAmount,
    roundOff,
    grandTotal,
    bank,
    qrImage,
    companyProfile,
    brandLogos,
    primaryColor,
    secondaryColor,
    headerStyle,
    tableStyle,
    fontFamily,
    footerText,
    signatureName,
    signatureDesignation,
    signatureImage,
    pageSize,
    pageOrientation,
    currencyFormat,
    dateFormat,
    numberFormat,
    language,
  });

  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const key = `${tenantS3Prefix(enquiry.tenantId)}/quotations/${year}/${month}/${enquiry.id}.pdf`;
  await upload(key, buffer, "application/pdf");
  const presignedUrl = await getPresignedUrl(key);

  const billCustomer = resolveBillCustomer(enquiry);
  const tallyXml = buildQuotationTallyXml({
    quotationNumber,
    date: now,
    customer: billCustomer,
    items: enquiry.items,
    gstPercent: percent,
    gstMode: mode,
    totals: { subtotal, deliveryCharge, gstAmount, roundOff, grandTotal },
  });
  const tallyKey = `${tenantS3Prefix(enquiry.tenantId)}/quotations/${year}/${month}/${enquiry.id}.xml`;
  await upload(tallyKey, Buffer.from(tallyXml, "utf8"), "application/xml");

  return prisma.quotation.upsert({
    where: { enquiryId: enquiry.id },
    update: {
      s3Key: key,
      s3Url: presignedUrl,
      tallyS3Key: tallyKey,
      number: quotationNumber,
    },
    create: {
      tenantId: enquiry.tenantId,
      enquiryId: enquiry.id,
      s3Key: key,
      s3Url: presignedUrl,
      tallyS3Key: tallyKey,
      number: quotationNumber,
    },
  });
}

/** Ensure Tally XML exists for a quotation (rebuild from enquiry if missing). */
export async function ensureQuotationTallyXml(quotationId: string): Promise<string> {
  const quotation = await prisma.quotation.findUnique({
    where: { id: quotationId },
    include: {
      enquiry: {
        include: {
          customer: true,
          items: true,
        },
      },
    },
  });

  if (!quotation) {
    throw new Error("Quotation not found");
  }

  if (quotation.tallyS3Key) {
    try {
      await getBuffer(quotation.tallyS3Key);
      return quotation.tallyS3Key;
    } catch {
      logger.warn(`Tally XML missing at ${quotation.tallyS3Key}, regenerating`);
    }
  }

  const enquiry = quotation.enquiry;
  const percent = enquiry.gstPercent ?? 18;
  const mode = (enquiry.gstMode ?? "exclusive") as GstMode;
  const delivery = enquiry.deliveryCharge ?? 0;
  const lineItems = enquiry.items.map((item) => ({
    qty: item.qty,
    rate: item.rate || 0,
  }));
  const totals = calculateGstTotals(lineItems, percent, mode, delivery);
  const billCustomer = resolveBillCustomer(enquiry);
  const tallyXml = buildQuotationTallyXml({
    quotationNumber: quotation.number,
    date: quotation.createdAt,
    customer: billCustomer,
    items: enquiry.items,
    gstPercent: percent,
    gstMode: mode,
    totals,
  });

  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const tallyKey = `${tenantS3Prefix(enquiry.tenantId)}/quotations/${year}/${month}/${enquiry.id}.xml`;
  await upload(tallyKey, Buffer.from(tallyXml, "utf8"), "application/xml");

  await prisma.quotation.update({
    where: { id: quotationId },
    data: { tallyS3Key: tallyKey },
  });

  return tallyKey;
}

export async function isQuotationPdfReady(s3Key: string): Promise<boolean> {
  try {
    const buffer = await getBuffer(s3Key);
    return isPdfBuffer(buffer);
  } catch {
    return s3Key.toLowerCase().endsWith(".pdf");
  }
}

export async function ensureQuotationPdf(quotationId: string, gstPercent?: number, gstMode?: GstMode): Promise<any> {
  const existing = await prisma.quotation.findUnique({
    where: { id: quotationId },
    include: {
      enquiry: {
        include: {
          customer: true,
          items: true,
        },
      },
    },
  });

  if (!existing) {
    throw new Error("Quotation not found");
  }

  try {
    const current = await getBuffer(existing.s3Key);
    if (isPdfBuffer(current)) {
      return existing;
    }
  } catch (error) {
    logger.warn(`Could not read quotation file ${existing.s3Key}: ${error}`);
  }

  const percent = gstPercent ?? existing.enquiry.gstPercent ?? 18;
  const mode = (gstMode ?? existing.enquiry.gstMode ?? "exclusive") as GstMode;
  logger.info(`Rebuilding PDF for quotation ${quotationId} using PdfKit`);
  return saveQuotationPdfForEnquiry(existing.enquiry, existing.number, percent, mode);
}

interface GenerateQuotationOptions {
  existingNumber?: string;
  gstMode?: GstMode;
}

export async function regenerateQuotationPdf(
  quotationId: string,
  gstPercent?: number,
  gstMode?: GstMode
): Promise<any> {
  const existing = await prisma.quotation.findUnique({
    where: { id: quotationId },
    select: { enquiryId: true, number: true },
  });

  if (!existing) {
    throw new Error("Quotation not found");
  }

  return generateQuotation(existing.enquiryId, gstPercent, {
    existingNumber: existing.number,
    gstMode,
  });
}

export async function generateQuotation(
  enquiryId: string,
  gstPercent?: number,
  options: GenerateQuotationOptions = {}
): Promise<any> {
  const enquiry = await prisma.enquiry.findUnique({
    where: { id: enquiryId },
    include: {
      customer: true,
      items: true,
    },
  });

  if (!enquiry) {
    throw new Error("Enquiry not found");
  }

  // --- Stock check for items with inventoryId ---
  const itemsWithInventory = enquiry.items.filter((item) => item.inventoryId);
  let adjustedItems: Array<typeof enquiry.items[0] & { _stockCheck?: StockCheckResult }> = enquiry.items;
  let stockCheckResults: Awaited<ReturnType<typeof checkStockForEnquiryItems>> = [];

  if (itemsWithInventory.length > 0) {
    stockCheckResults = await checkStockForEnquiryItems(enquiry.tenantId, itemsWithInventory.map((item) => ({
      inventoryId: item.inventoryId!,
      qty: item.qty,
      productName: item.productName,
    })));

    // Keep requested qty — strict guard already blocks insufficient stock, no auto-cap
    adjustedItems = enquiry.items.map((item) => {
      if (!item.inventoryId) return item;
      const check = stockCheckResults.find((r) => r.inventoryId === item.inventoryId);
      if (!check || !check.useStock) return item;
      return {
        ...item,
        _stockCheck: check, // Attach for logging/response
      };
    });

    // Log stock check results
    for (const check of stockCheckResults) {
      if (check.useStock) {
        if (check.isOutOfStock) {
          logger.warn(`Stock check: "${check.productName}" (${check.inventoryId}) is OUT OF STOCK. Requested: ${check.requestedQty}, Available: 0`);
        } else if (!check.canFulfill) {
          logger.warn(`Stock check: "${check.productName}" (${check.inventoryId}) PARTIAL. Requested: ${check.requestedQty}, Available: ${check.availableQty}, Fulfilled: ${check.fulfilledQty}`);
        } else {
          logger.info(`Stock check: "${check.productName}" (${check.inventoryId}) OK. Requested: ${check.requestedQty}, Available: ${check.availableQty}`);
        }
      }
    }
  }

  const percent = gstPercent ?? enquiry.gstPercent ?? 18;
  const mode = (options.gstMode ?? enquiry.gstMode ?? "exclusive") as GstMode;

  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");

  let quotationNumber = options.existingNumber;
  if (!quotationNumber) {
    const sequenceKey = `quotation-${year}-${month}`;
    const tenantId = enquiry.tenantId;
    let seqNum = 1;
    await prisma.$transaction(async (tx) => {
      const existingSeq: any[] = await tx.$queryRaw`
        SELECT * FROM "Sequence" WHERE "tenantId" = ${tenantId} AND key = ${sequenceKey} FOR UPDATE
      `;

      if (existingSeq.length > 0) {
        seqNum = existingSeq[0].value + 1;
        await tx.$queryRaw`
          UPDATE "Sequence" SET value = ${seqNum}, "updatedAt" = NOW()
          WHERE "tenantId" = ${tenantId} AND key = ${sequenceKey}
        `;
      } else {
        await tx.$executeRaw`
          INSERT INTO "Sequence" (id, "tenantId", key, value, "updatedAt") 
          VALUES (${`seq_${Date.now()}`}, ${tenantId}, ${sequenceKey}, 1, NOW())
        `;
        seqNum = 1;
      }
    });

    const settings = await prisma.companySetting.findUnique({ where: { tenantId: enquiry.tenantId } });
    const fmt = (settings as any)?.documentNumberFormat as string | null;
    if (fmt && fmt.includes("{")) {
      quotationNumber = fmt
        .replace("{YYYY}", String(year))
        .replace("{YY}", String(year).slice(-2))
        .replace("{MM}", String(month))
        .replace("{SEQ5}", String(seqNum).padStart(5, "0"))
        .replace("{SEQ4}", String(seqNum).padStart(4, "0"))
        .replace("{SEQ}", String(seqNum));
    } else {
      quotationNumber = `QT-${year}-${month}-${String(seqNum).padStart(5, "0")}`;
    }
  }

  logger.info(`Generating quotation PDF ${quotationNumber} for enquiry ${enquiryId}`);

  // Generate PDF with adjusted items
  const quotation = await saveQuotationPdfForEnquiry(
    { ...enquiry, items: adjustedItems },
    quotationNumber,
    percent,
    mode
  );

  // --- Reserve stock after successful PDF generation (only on first generation, not regenerate) ---
  const isRegenerate = Boolean(options.existingNumber);
  if (!isRegenerate && stockCheckResults.length > 0) {
    const itemsToReserve = adjustedItems
      .filter((item) => item.inventoryId && item._stockCheck?.useStock && item._stockCheck.fulfilledQty > 0)
      .map((item) => ({
        inventoryId: item.inventoryId!,
        qty: item.qty,
      }));

    if (itemsToReserve.length > 0) {
      await reserveStockForQuotation(enquiry.tenantId, itemsToReserve);
    }
  }

  return quotation;
}

export { calculateGstTotals, type GstMode };
