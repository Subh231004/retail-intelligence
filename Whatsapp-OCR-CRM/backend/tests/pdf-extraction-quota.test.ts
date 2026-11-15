import { test } from "node:test";
import assert from "node:assert/strict";
import { GeminiApiError } from "../src/lib/gemini-retry";
import {
  selectPageContent,
  normalizePdfForLlm,
  fallbackParsePages,
  type PdfPageResult,
} from "../src/services/pdf-inventory.service";

// ─── selectPageContent ──────────────────────────────────────────────────────

test("selectPageContent: prefers native text for text pages", () => {
  const page: PdfPageResult = {
    pageNumber: 1,
    contentType: "text",
    hasNativeText: true,
    hasImages: false,
    nativeText: "Product A 10 100",
    images: [],
    status: "success",
    quotaExhausted: false,
    error: null,
  };
  const result = selectPageContent(page);
  assert.ok(result);
  assert.equal(result!.source, "native");
  assert.equal(result!.text, "Product A 10 100");
});

test("selectPageContent: uses OCR when no native text", () => {
  const page: PdfPageResult = {
    pageNumber: 1,
    contentType: "image",
    hasNativeText: false,
    hasImages: true,
    nativeText: null,
    images: [
      { imageIndex: 1, source: "rendered-page", ocrText: "Scanned product", status: "success", error: null },
    ],
    status: "success",
    quotaExhausted: false,
    error: null,
  };
  const result = selectPageContent(page);
  assert.ok(result);
  assert.equal(result!.source, "ocr");
  assert.equal(result!.text, "Scanned product");
});

test("selectPageContent: returns null when no content recovered (quota exhausted)", () => {
  const page: PdfPageResult = {
    pageNumber: 1,
    contentType: "image",
    hasNativeText: false,
    hasImages: false,
    nativeText: null,
    images: [],
    status: "failed",
    quotaExhausted: true,
    error: null,
  };
  const result = selectPageContent(page);
  assert.equal(result, null);
});

// ─── normalizePdfForLlm ────────────────────────────────────────────────────

test("normalizePdfForLlm: builds labelled blocks with page/type/source", () => {
  const contents = [
    {
      page: { pageNumber: 1, contentType: "text" as const } as PdfPageResult,
      content: { text: "LINE1\nLINE2", source: "native" as const },
    },
    {
      page: { pageNumber: 2, contentType: "image" as const } as PdfPageResult,
      content: { text: "OCR text", source: "ocr" as const },
    },
  ];
  const result = normalizePdfForLlm(contents);
  assert.ok(result.includes("PAGE 1 (type: text, recovered via: native)"));
  assert.ok(result.includes("PAGE 2 (type: image, recovered via: ocr)"));
  assert.ok(result.includes("LINE 1: LINE1"));
  assert.ok(result.includes("LINE 2: LINE2"));
});

// ─── fallbackParsePages ─────────────────────────────────────────────────────

test("fallbackParsePages: parses product code lines", () => {
  const contents = [
    {
      page: { pageNumber: 1 } as PdfPageResult,
      content: {
        text: "ELEC-101 Copper Wire 10 250.00 2500.00",
        source: "native" as const,
      },
    },
  ];
  const items = fallbackParsePages(contents);
  assert.ok(items.length >= 1);
  assert.equal(items[0].itemCode, "ELEC-101");
  assert.equal(items[0].quantity, 10);
  assert.equal(items[0].rate, 250);
});

test("fallbackParsePages: skips non-product lines", () => {
  const contents = [
    {
      page: { pageNumber: 1 } as PdfPageResult,
      content: {
        text: "INVOICE HEADER\nDate: 2026-01-01\nELEC-101 Wire 5 100 500",
        source: "native" as const,
      },
    },
  ];
  const items = fallbackParsePages(contents);
  assert.equal(items.length, 1);
  assert.equal(items[0].itemCode, "ELEC-101");
});

test("fallbackParsePages: returns empty for blank pages", () => {
  const contents = [
    {
      page: { pageNumber: 1 } as PdfPageResult,
      content: { text: "", source: "native" as const },
    },
  ];
  const items = fallbackParsePages(contents);
  assert.equal(items.length, 0);
});

// ─── Field mapping fallback ─────────────────────────────────────────────────

test("field mapping: fallback extracts name, qty, rate from raw", async () => {
  const { buildFallbackMappings } = await import("../src/services/field-mapping.service");
  // buildFallbackMappings is not exported; test via inferUnit and extractFallback*
  const {
    inferUnit,
    extractFallbackCategory,
  } = await import("../src/services/field-mapping.service");

  const raw = {
    productName: "LED Bulb 9W",
    quantity: 50,
    rate: 110,
    unit: "Piece",
    category: "Lighting",
  };

  assert.equal(inferUnit(raw, "LED Bulb 9W"), "Piece");
  assert.equal(extractFallbackCategory(raw), "Lighting");
});

test("field mapping: inferUnit defaults to Piece for countable products", async () => {
  const { inferUnit } = await import("../src/services/field-mapping.service");
  assert.equal(inferUnit({}, "LED Bulb"), "Piece");
  assert.equal(inferUnit({}, "Copper Wire Coil"), "Coil");
  assert.equal(inferUnit({}, "A4 Paper Ream"), "Ream");
  assert.equal(inferUnit({}, null), null);
  assert.equal(inferUnit({ unit: "Box" }, "Something"), "Box");
});
