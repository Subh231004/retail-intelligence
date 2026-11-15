import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validateUpload,
  classifyMultipartError,
  ALLOWED_EXTENSIONS,
  ALLOWED_MIMES,
} from "../src/services/upload-validation.service";
import { UPLOAD_LIMITS } from "../src/config/upload-limits";

const xlsxBuf = Buffer.from("PK\x03\x04 fake xlsx content");
const pdfBuf = Buffer.from("%PDF-1.4 fake pdf content");
const csvBuf = Buffer.from("SKU,Product\nLED-9W,9W LED Bulb\n");
const jpegBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);

function file(name: string, buf: Buffer) {
  return { originalname: name, buffer: buf, size: buf.length };
}

test("limits: accepted file count matches the frontend UI limit (10)", () => {
  assert.equal(UPLOAD_LIMITS.maxFiles, 10, "backend must accept at most 10 files (UI MAX_FILES)");
  assert.equal(UPLOAD_LIMITS.fieldName, "files", "multipart field name must be 'files'");
});

test("limits: total-request cap is at least count * per-file (no silent misalignment)", () => {
  // With maxFiles=10 and perFile=10MB, the cumulative cap must be >= 100MB so a
  // valid 10-file selection can always fit (the total limit is a safety net).
  assert.ok(
    UPLOAD_LIMITS.maxFiles * UPLOAD_LIMITS.maxFileSizeBytes <= UPLOAD_LIMITS.maxTotalSizeBytes,
    "maxFiles * maxFileSize must not exceed maxTotalSize"
  );
});

test("valid mixed upload (excel + csv + pdf) is accepted, NOT a generic failure", () => {
  const out = validateUpload([file("a.xlsx", xlsxBuf), file("b.csv", csvBuf), file("c.pdf", pdfBuf)]);
  assert.equal(out.ok, true);
  assert.equal(out.fileResults.every((r) => r.status === "ok"), true);
  assert.equal(out.fileResults.length, 3);
});

test("single-file boundary: a file over the per-file limit is rejected with FILE_TOO_LARGE", () => {
  const big = Buffer.alloc(UPLOAD_LIMITS.maxFileSizeBytes + 1);
  big.write("%PDF-", 0, "utf8");
  const out = validateUpload([file("big.pdf", big)]);
  assert.equal(out.ok, false);
  const r = out.fileResults.find((x) => x.fileName === "big.pdf");
  assert.equal(r?.status, "error");
  assert.equal(r?.code, "FILE_TOO_LARGE");
});

test("file-count boundary: more than the UI limit is rejected with TOO_MANY_FILES", () => {
  const files = [];
  for (let i = 0; i < UPLOAD_LIMITS.maxFiles + 1; i++) files.push(file(`f${i}.xlsx`, xlsxBuf));
  const out = validateUpload(files);
  assert.equal(out.ok, false);
  assert.equal(out.code, "TOO_MANY_FILES");
});

test("one invalid file does NOT hide another file's result", () => {
  const out = validateUpload([file("valid.xlsx", xlsxBuf), file("notes.txt", Buffer.from("hi"))]);
  assert.equal(out.ok, false, "mixed valid+invalid must fail the whole atomic upload");
  assert.equal(out.code, "UPLOAD_VALIDATION_FAILED");
  const valid = out.fileResults.find((r) => r.fileName === "valid.xlsx");
  const invalid = out.fileResults.find((r) => r.fileName === "notes.txt");
  assert.equal(valid?.status, "ok", "valid file surfaced as ok");
  assert.equal(invalid?.status, "error");
  assert.equal(invalid?.code, "UNSUPPORTED_TYPE");
});

test("unsupported type by extension is reported precisely", () => {
  const out = validateUpload([file("doc.txt", Buffer.from("x"))]);
  assert.equal(out.ok, false);
  const r = out.fileResults[0];
  assert.equal(r?.code, "UNSUPPORTED_TYPE");
});

test("broken multipart boundary (manual Content-Type) maps to MULTIPART_BOUNDARY_MISSING", () => {
  const detail = classifyMultipartError(new Error("Multipart: Boundary not found"));
  assert.equal(detail.status, 400);
  assert.equal(detail.code, "MULTIPART_BOUNDARY_MISSING");
});

test("file too large at the multer layer maps to FILE_TOO_LARGE with the configured limit", () => {
  const e: any = new Error("File too large");
  e.code = "LIMIT_FILE_SIZE";
  e.field = "files";
  const detail = classifyMultipartError(e);
  assert.equal(detail.status, 413);
  assert.equal(detail.code, "FILE_TOO_LARGE");
  assert.equal(detail.limit, UPLOAD_LIMITS.maxFileSizeBytes);
});

test("too many files at the multer layer maps to TOO_MANY_FILES with the configured count", () => {
  const e: any = new Error("Unexpected field");
  e.code = "LIMIT_UNEXPECTED_FILE";
  const detail = classifyMultipartError(e);
  assert.equal(detail.status, 413);
  assert.equal(detail.code, "TOO_MANY_FILES");
  assert.equal(detail.limit, UPLOAD_LIMITS.maxFiles);
});

test("wrong multipart field name maps to UNEXPECTED_FIELD for the backend field", () => {
  const e: any = new Error("Unexpected field");
  e.code = "LIMIT_UNEXPECTED_FILE";
  e.field = "images"; // client used a different field than "files"
  const detail = classifyMultipartError(e);
  assert.equal(detail.code, "UNEXPECTED_FIELD");
  assert.equal(detail.status, 400);
});

test("allowed extensions and mimes stay aligned with UI accept list", () => {
  for (const ext of [".csv", ".xlsx", ".xls", ".pdf", ".jpg", ".jpeg", ".png", ".webp"]) {
    assert.ok(ALLOWED_EXTENSIONS.includes(ext), `allowed ext ${ext}`);
  }
  // Every accepted extension must have a detectMimeable MIME accepted too.
  assert.ok(ALLOWED_MIMES.length > 0);
});

test("image/ocr files are accepted with valid magic bytes", () => {
  const out = validateUpload([file("scan.jpg", jpegBuf)]);
  assert.equal(out.ok, true);
});
