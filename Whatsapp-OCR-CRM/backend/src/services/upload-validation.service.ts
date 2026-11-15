import { UPLOAD_LIMITS, humanFileSize } from "../config/upload-limits";

export interface UploadFileLike {
  originalname: string;
  buffer: Buffer;
  size: number;
}

export interface UploadFileResult {
  fileName: string;
  size: number;
  status: "ok" | "error" | "quota_exhausted";
  error?: string;
  code?: string;
  itemsExtracted?: number;
}

export const ALLOWED_EXTENSIONS = [".xlsx", ".xls", ".csv", ".pdf", ".jpg", ".jpeg", ".png", ".webp"];
export const ALLOWED_MIMES = [
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
  "text/csv",
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
];

export function getExtension(filename: string): string {
  return filename.toLowerCase().match(/\.[^.]+$/)?.[0] || "";
}

/** Best-effort MIME detection from leading magic bytes, falling back to extension. */
export function detectMime(buffer: Buffer, ext: string): string {
  const magic = buffer.slice(0, 4);
  if (ext === ".pdf" || (magic[0] === 0x25 && magic[1] === 0x50)) return "application/pdf";
  if (ext === ".xlsx" || ext === ".xls" || (magic[0] === 0x50 && magic[1] === 0x4b)) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (ext === ".xls" || (magic[0] === 0xd0 && magic[1] === 0xcf)) return "application/vnd.ms-excel";
  if (ext === ".csv") return "text/csv";
  if (ext === ".png" || (magic[0] === 0x89 && magic[1] === 0x50)) return "image/png";
  if (ext === ".webp" || (magic.toString("utf8") === "RIFF")) return "image/webp";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  return "application/octet-stream";
}

export interface UploadValidationOutcome {
  ok: boolean;
  fileResults: UploadFileResult[];
  totalBytes: number;
  code?: string;
}

/**
 * Atomically validate a set of uploaded files. Applies the shared limits
 * (type via extension + magic bytes, per-file size, cumulative size, count).
 * Returns a per-file result list; `ok` is true only when EVERY file is valid.
 * This is used by the upload handler to reject the whole request (creating NO
 * batch) whenever any file is invalid, while still surfacing each file's exact
 * reason for failure.
 */
export function validateUpload(files: UploadFileLike[]): UploadValidationOutcome {
  const fileResults: UploadFileResult[] = [];
  const totalBytes = files.reduce((sum, f) => sum + (f.size || 0), 0);

  if (files.length === 0) {
    return { ok: false, fileResults, totalBytes, code: "NO_FILES" };
  }

  if (files.length > UPLOAD_LIMITS.maxFiles) {
    return {
      ok: false,
      fileResults: [
        {
          fileName: `${files.length} files`,
          size: totalBytes,
          status: "error",
          code: "TOO_MANY_FILES",
          error: `Too many files: at most ${UPLOAD_LIMITS.maxFiles} are allowed`,
        },
      ],
      totalBytes,
      code: "TOO_MANY_FILES",
    };
  }

  for (const file of files) {
    const ext = getExtension(file.originalname);
    const mime = detectMime(file.buffer, ext);
    let error: string | undefined;
    let code: string | undefined;

    if (file.size > UPLOAD_LIMITS.maxFileSizeBytes) {
      error = `"${file.originalname}" exceeds the ${UPLOAD_LIMITS.maxFileSizeMB} MB per-file limit`;
      code = "FILE_TOO_LARGE";
    } else if (!ALLOWED_EXTENSIONS.includes(ext)) {
      error = `"${ext || "(no extension)"}" is not an allowed file type`;
      code = "UNSUPPORTED_TYPE";
    } else if (!ALLOWED_MIMES.includes(mime)) {
      error = "File content does not match an allowed type";
      code = "UNSUPPORTED_CONTENT";
    }

    fileResults.push({
      fileName: file.originalname,
      size: file.size || 0,
      status: error ? "error" : "ok",
      ...(error ? { error, code } : {}),
    });
  }

  const anyFileError = fileResults.some((r) => r.status === "error");

  if (totalBytes > UPLOAD_LIMITS.maxTotalSizeBytes) {
    fileResults.push({
      fileName: `${files.length} files`,
      size: totalBytes,
      status: "error",
      code: "TOTAL_TOO_LARGE",
      error: `Total upload size ${humanFileSize(totalBytes)} exceeds the ${UPLOAD_LIMITS.maxTotalSizeMB} MB limit`,
    });
    return { ok: false, fileResults, totalBytes, code: "TOTAL_TOO_LARGE" };
  }

  if (anyFileError) {
    return { ok: false, fileResults, totalBytes, code: "UPLOAD_VALIDATION_FAILED" };
  }

  return { ok: true, fileResults, totalBytes };
}

/** Classify a multer / busboy parse error into a structured HTTP response shape. */
export function classifyMultipartError(err: any) {
  if (err?.code === "LIMIT_FILE_SIZE") {
    return {
      status: 413,
      code: "FILE_TOO_LARGE",
      error: `"${err.field || "file"}" exceeds the ${UPLOAD_LIMITS.maxFileSizeMB} MB per-file limit`,
      limit: UPLOAD_LIMITS.maxFileSizeBytes,
      limitLabel: `${UPLOAD_LIMITS.maxFileSizeMB} MB`,
      recovery: `Reduce the file below ${UPLOAD_LIMITS.maxFileSizeMB} MB and try again.`,
    };
  }
  if (err?.code === "LIMIT_FILE_COUNT" || (err?.code === "LIMIT_UNEXPECTED_FILE" && (!err?.field || err.field === UPLOAD_LIMITS.fieldName))) {
    return {
      status: 413,
      code: "TOO_MANY_FILES",
      error: `Too many files: at most ${UPLOAD_LIMITS.maxFiles} files are allowed per upload`,
      limit: UPLOAD_LIMITS.maxFiles,
      recovery: `Select ${UPLOAD_LIMITS.maxFiles} or fewer files and try again.`,
    };
  }
  if (err?.message && /boundary/i.test(err.message)) {
    return {
      status: 400,
      code: "MULTIPART_BOUNDARY_MISSING",
      error:
        "Multipart request is missing its boundary. Use FormData without a manually-set Content-Type header.",
      recovery:
        "Please retry the upload from the inventory page; ensure the browser generates the multipart boundary.",
    };
  }
  if (err?.code === "LIMIT_FIELD_KEY" || (err?.code === "LIMIT_UNEXPECTED_FILE" && err?.field && err.field !== UPLOAD_LIMITS.fieldName)) {
    return {
      status: 400,
      code: "UNEXPECTED_FIELD",
      error: `Unexpected multipart field "${err?.field ?? "?"}". Expected files under the "${UPLOAD_LIMITS.fieldName}" field.`,
      field: err?.field ?? null,
      recovery:
        "This is a client bug; the upload form must append files under the 'files' field.",
    };
  }
  return {
    status: typeof err?.status === "number" ? err.status : 400,
    code: err?.code || "UPLOAD_ERROR",
    error: err?.message || "Upload failed",
    recovery: "Please try the upload again. If the problem persists, contact support.",
  };
}
