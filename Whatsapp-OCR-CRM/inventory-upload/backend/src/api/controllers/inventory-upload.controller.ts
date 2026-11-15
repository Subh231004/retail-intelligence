import { Request, Response } from "express";
import { upload } from "../../lib/s3";
import { logger } from "../../utils/logger";
import { extractSpreadsheet, isExcelExtension, isCsvExtension } from "../../services/spreadsheet-extract.service";
import { extractPdf, isPdfExtension } from "../../services/pdf-extract.service";
import { detectDocumentText } from "../../lib/gcv";
import { GeminiApiError } from "../../lib/gemini-retry";

function isImageExtension(ext: string): boolean {
  return [".jpg", ".jpeg", ".png", ".webp"].includes(ext);
}

const ALLOWED_MIMES = [
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
  "text/csv",
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
];

const ALLOWED_EXTENSIONS = [".xlsx", ".xls", ".csv", ".pdf", ".jpg", ".jpeg", ".png", ".webp"];

const ACCEPTED_HINT = ".csv, .pdf, .xls, .xlsx, .jpg, .jpeg, .png, .webp";

function getExtension(filename: string | undefined): string {
  if (!filename) return "";
  const dot = filename.lastIndexOf(".");
  return dot >= 0 ? filename.slice(dot).toLowerCase() : "";
}

function detectMime(filename: string | undefined, buffer: Buffer): string {
  const ext = getExtension(filename);
  if (ext === ".pdf" && buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46) {
    return "application/pdf";
  }
  if (
    ext === ".xlsx" &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  ) {
    return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  }
  if (ext === ".xls" && buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0) {
    return "application/vnd.ms-excel";
  }
  if (ext === ".xlsx") return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (ext === ".xls") return "application/vnd.ms-excel";
  if (ext === ".csv") return "text/csv";
  if (ext === ".pdf") return "application/pdf";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".png" && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return "image/png";
  if (ext === ".png") return "image/png";
  if (ext === ".webp" && buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46) return "image/webp";
  if (ext === ".webp") return "image/webp";
  return "";
}

export async function uploadInventoryFile(req: Request, res: Response) {
  try {
    const tenantId = req.tenantId!;
    const file = (req as any).file as Express.Multer.File | undefined;

    if (!file) {
      return res.status(400).json({ detail: "No file provided" });
    }

    const ext = getExtension(file.originalname);
    if (!ALLOWED_EXTENSIONS.includes(ext)) {
      return res.status(400).json({ detail: `Unsupported file type: ${ext || "(unknown)"}. Accepted: ${ACCEPTED_HINT}` });
    }

    const mime = detectMime(file.originalname, file.buffer);
    if (!ALLOWED_MIMES.includes(mime)) {
      return res.status(400).json({ detail: `Unsupported file type. Accepted: ${ACCEPTED_HINT}` });
    }

    const now = new Date();
    const date = now.toISOString().slice(0, 10);
    const uuid = require("crypto").randomUUID();
    const s3Key = `tenants/${tenantId}/uploads/inventory/${date}/${uuid}${ext}`;

    await upload(s3Key, file.buffer, mime);

    logger.info(`Inventory file uploaded: ${file.originalname} -> ${s3Key} (${file.buffer.length} bytes)`);

    const response: Record<string, unknown> = {
      ok: true,
      file: {
        originalName: file.originalname,
        s3Key,
        size: file.buffer.length,
        mimeType: mime,
      },
    };

    if (isExcelExtension(ext) || isCsvExtension(ext)) {
      try {
        const extraction = extractSpreadsheet(file.originalname, file.buffer);
        response.extraction = extraction;
      } catch (extractErr: any) {
        logger.error(`Spreadsheet extraction failed: ${extractErr?.message || extractErr}`);
        response.extractionError = "Spreadsheet extraction failed";
      }
    }

    if (isPdfExtension(ext)) {
      try {
        const extraction = await extractPdf(file.buffer, file.originalname);
        response.extraction = extraction;
        if (extraction.quotaExhausted) {
          response.quotaWarning = "Google OCR/AI quota is exhausted. Use another API key, upgrade the Gemini plan, or try again after the quota resets.";
        }
      } catch (extractErr: any) {
        logger.error(`PDF extraction failed: ${extractErr?.message || extractErr}`);
        response.extractionError = "PDF extraction failed";
      }
    }

    if (isImageExtension(ext)) {
      try {
        const result = await detectDocumentText(file.buffer);
        response.extraction = {
          fileName: file.originalname,
          pageCount: 1,
          status: result.fullText ? "success" : "failed",
          pages: [
            {
              pageNumber: 1,
              contentType: result.fullText ? "text" : "image",
              hasNativeText: false,
              hasImages: true,
              nativeText: result.fullText || null,
              images: result.fullText
                ? []
                : [{ imageIndex: 1, source: "uploaded", ocrText: null, status: "failed", error: "OCR returned no text" }],
              status: result.fullText ? "success" : "failed",
              error: null,
            },
          ],
        };
      } catch (extractErr: any) {
        const isQuota = extractErr instanceof GeminiApiError && extractErr.quotaExhausted;
        logger.error(`Image OCR failed: ${extractErr?.message || extractErr}`);
        response.extraction = {
          fileName: file.originalname,
          pageCount: 1,
          status: "failed",
          quotaExhausted: isQuota,
          pages: [
            {
              pageNumber: 1,
              contentType: "image",
              hasNativeText: false,
              hasImages: true,
              nativeText: null,
              images: [{ imageIndex: 1, source: "uploaded", ocrText: null, status: "failed", error: extractErr?.message || "OCR failed" }],
              status: "failed",
              quotaExhausted: isQuota,
              error: extractErr?.message || "OCR failed",
            },
          ],
        };
        if (isQuota) {
          response.quotaWarning = "Google OCR/AI quota is exhausted. Use another API key, upgrade the Gemini plan, or try again after the quota resets.";
        }
      }
    }

    return res.status(200).json(response);
  } catch (err: any) {
    logger.error(`Inventory upload failed: ${err?.message || err}`);
    return res.status(500).json({ detail: "Upload failed" });
  }
}
