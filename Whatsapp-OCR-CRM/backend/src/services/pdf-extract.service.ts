import { PDFParse } from "pdf-parse";
import { detectDocumentText } from "../lib/gcv";
import { GeminiApiError } from "../lib/gemini-retry";
import { logger } from "../utils/logger";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface PdfImageResult {
  imageIndex: number;
  source: "embedded" | "rendered-page";
  ocrText: string | null;
  status: "success" | "failed";
  error: string | null;
}

export interface PdfPageResult {
  pageNumber: number;
  contentType: "text" | "image" | "mixed" | "empty";
  hasNativeText: boolean;
  hasImages: boolean;
  nativeText: string | null;
  images: PdfImageResult[];
  status: "success" | "failed";
  quotaExhausted: boolean;
  error: string | null;
}

export interface PdfExtractionResult {
  fileName: string;
  pageCount: number;
  status: "success" | "partial" | "failed";
  quotaExhausted: boolean;
  pages: PdfPageResult[];
}

// ─── Constants ───────────────────────────────────────────────────────────────

const TEXT_THRESHOLD = 1;

// ─── OCR on Image ────────────────────────────────────────────────────────────

async function ocrImage(
  imageBuffer: Buffer | Uint8Array
): Promise<{ text: string | null; error: string | null; quotaExhausted: boolean }> {
  try {
    const buf = Buffer.isBuffer(imageBuffer) ? imageBuffer : Buffer.from(imageBuffer);
    const result = await detectDocumentText(buf);
    return { text: result.fullText, error: null, quotaExhausted: false };
  } catch (err: any) {
    const isQuota = err instanceof GeminiApiError && err.quotaExhausted;
    if (isQuota) {
      logger.warn(`OCR quota exhausted: ${err.message}`);
    } else {
      logger.warn(`OCR failed: ${err.message}`);
    }
    return { text: null, error: err.message || "OCR failed", quotaExhausted: isQuota };
  }
}

// ─── Render page via getScreenshot ───────────────────────────────────────────

async function renderPage(
  parser: PDFParse,
  pageNumber: number
): Promise<Uint8Array | null> {
  try {
    const result = await parser.getScreenshot({
      scale: 1,
      partial: [pageNumber],
    });
    return result.pages?.[0]?.data ?? null;
  } catch (err: any) {
    logger.warn(`Page render failed for page ${pageNumber}: ${err.message}`);
    return null;
  }
}

// ─── Main Extraction Function ────────────────────────────────────────────────

export async function extractPdf(
  pdfBuffer: Buffer,
  fileName: string
): Promise<PdfExtractionResult> {
  logger.info(`Starting PDF extraction: ${fileName} (${pdfBuffer.length} bytes)`);

  let parser: PDFParse;
  try {
    parser = new PDFParse({ data: pdfBuffer });
  } catch (err: any) {
    logger.error(`Failed to initialize PDF parser for ${fileName}: ${err.message}`);
    return {
      fileName,
      pageCount: 0,
      status: "failed",
      quotaExhausted: false,
      pages: [],
    };
  }

  try {
    // Get document info for page count
    let pageCount = 1;
    try {
      const info = await parser.getInfo({ parsePageInfo: true });
      pageCount = info.total || 1;
    } catch (err: any) {
      logger.warn(`Could not get PDF info for ${fileName}: ${err.message}`);
      return {
        fileName,
        pageCount: 0,
        status: "failed",
        quotaExhausted: false,
        pages: [],
      };
    }

    // Extract text from all pages
    let textResult: any;
    try {
      textResult = await parser.getText();
    } catch (err: any) {
      logger.warn(`Could not extract text from ${fileName}: ${err.message}`);
      textResult = { pages: [] };
    }

    // Try to extract embedded images from all pages
    let imageResult: any;
    let hasEmbeddedImageSupport = true;
    try {
      imageResult = await parser.getImage();
    } catch (err: any) {
      logger.warn(`Embedded image extraction unavailable for ${fileName}: ${err.message}`);
      hasEmbeddedImageSupport = false;
      imageResult = { pages: [] };
    }

    // Process each page independently
    const pages: PdfPageResult[] = [];
    let successCount = 0;
    let failCount = 0;
    let anyQuotaExhausted = false;

    for (let i = 1; i <= pageCount; i++) {
      try {
        const pageText = textResult.pages?.[i - 1]?.text || "";
        const trimmedText = pageText.trim();
        const hasNativeText = trimmedText.length >= TEXT_THRESHOLD;

        const pageImages = hasEmbeddedImageSupport
          ? imageResult.pages?.[i - 1]?.images || []
          : [];
        const hasEmbeddedImages = pageImages.length > 0;

        const images: PdfImageResult[] = [];
        let pageQuotaExhausted = false;

        if (hasEmbeddedImages) {
          // ── Path A: OCR each embedded image ──────────────────────────
          for (let imgIdx = 0; imgIdx < pageImages.length; imgIdx++) {
            const img = pageImages[imgIdx];
            if (img.data) {
              const ocrResult = await ocrImage(img.data);
              if (ocrResult.quotaExhausted) pageQuotaExhausted = true;
              images.push({
                imageIndex: imgIdx + 1,
                source: "embedded",
                ocrText: ocrResult.text,
                status: ocrResult.error ? "failed" : "success",
                error: ocrResult.error,
              });
            }
          }
        } else if (!hasNativeText) {
          // ── Path B: rendered-page fallback ────────────────────────────
          // Only when NO native text AND no embedded images.
          // Render the page and OCR the screenshot.
          // Only treat as image content if OCR returns non-empty text.
          // A blank/empty page will produce no OCR text → classified as "empty".
          const renderedData = await renderPage(parser, i);
          if (renderedData && renderedData.length > 1000) {
            const ocrResult = await ocrImage(renderedData);
            if (ocrResult.quotaExhausted) pageQuotaExhausted = true;
            if (!ocrResult.error && ocrResult.text && ocrResult.text.trim().length > 0) {
              // OCR succeeded and found text — this is image content
              images.push({
                imageIndex: 1,
                source: "rendered-page",
                ocrText: ocrResult.text,
                status: "success",
                error: null,
              });
            }
            // If OCR returned empty text → blank page, no image entry
            // If OCR errored → unknown content, treat conservatively as empty
          }
        }

        if (pageQuotaExhausted) anyQuotaExhausted = true;

        // Determine whether the page has meaningful image content
        const hasImages = images.length > 0;

        // Classify content type
        let contentType: PdfPageResult["contentType"];
        if (hasNativeText && hasImages) {
          contentType = "mixed";
        } else if (hasNativeText) {
          contentType = "text";
        } else if (hasImages) {
          contentType = "image";
        } else {
          contentType = "empty";
        }

        // Page status: "failed" if any image OCR failed, "success" otherwise
        const hasOcrFailure = images.some((img) => img.status === "failed");
        const pageStatus: PdfPageResult["status"] = hasOcrFailure ? "failed" : "success";

        pages.push({
          pageNumber: i,
          contentType,
          hasNativeText,
          hasImages,
          nativeText: hasNativeText ? trimmedText : null,
          images,
          status: pageStatus,
          quotaExhausted: pageQuotaExhausted,
          error: null,
        });

        if (pageStatus === "failed") {
          failCount++;
        } else {
          successCount++;
        }
      } catch (err: any) {
        logger.error(`Failed to process PDF page ${i}: ${err.message}`);
        pages.push({
          pageNumber: i,
          contentType: "empty",
          hasNativeText: false,
          hasImages: false,
          nativeText: null,
          images: [],
          status: "failed",
          quotaExhausted: false,
          error: err.message || "Page processing failed",
        });
        failCount++;
      }
    }

    let status: PdfExtractionResult["status"];
    if (failCount === 0) {
      status = "success";
    } else if (successCount > 0) {
      status = "partial";
    } else {
      status = "failed";
    }

    logger.info(
      `PDF extraction complete: ${fileName} - ${pageCount} pages, status=${status}, ` +
      `success=${successCount}, failed=${failCount}` +
      (anyQuotaExhausted ? " [quotaExhausted]" : "")
    );

    return {
      fileName,
      pageCount,
      status,
      quotaExhausted: anyQuotaExhausted,
      pages,
    };
  } finally {
    await parser.destroy();
  }
}

export function isPdfExtension(ext: string): boolean {
  return ext === ".pdf";
}

