/**
 * Central, single source of truth for inventory batch upload limits.
 * Every layer (frontend file picker, backend multer middleware, and the
 * uploadBatch controller) must read from these values so the accepted file
 * count, per-file size, total request size, and multipart field name stay
 * aligned. Change limits only here, then keep the frontend mirrors in
 * batch-upload-dialog.tsx in sync.
 */
export const UPLOAD_LIMITS = {
  /** Multipart field name the frontend must append each file with. */
  fieldName: "files",
  /** Maximum number of files accepted in a single upload request. */
  maxFiles: 10,
  /** Maximum size of a single file, in bytes. */
  maxFileSizeBytes: 10 * 1024 * 1024,
  /** Maximum cumulative size of all files in one request, in bytes. */
  maxTotalSizeBytes: 100 * 1024 * 1024,
  /** Human-friendly labels used in validation messages. */
  maxFileSizeMB: 10,
  maxTotalSizeMB: 100,
} as const;

export function humanFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}
