import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  selectPageContent,
  normalizePdfForLlm,
  fallbackParsePages,
  parsePdfItemsFromContent,
} from "../src/services/pdf-inventory.service";
import type { PdfPageResult } from "../src/services/pdf-extract.service";

// Real text extracted from the sample-inventory-document.pdf (a text-searchable
// invoice/manifest table with header + meta + paragraphs + a footer note).
const SAMPLE_PAGE_TEXT = `INVOICE & INVENTORY SHIPMENT MANIFEST
Document Ref: INV-2026-0881 | Date: August 24, 2026 | Supplier: Apex Electricals Pvt Ltd
This text-based document serves as a sample non-Excel invoice/manifest to test your inventory upload system. All text
within this PDF is fully searchable, selectable, and copyable. When uploaded to the endpoint, the backend should
recognize it as a non-Excel upload (PDF MIME type), successfully perform standard storage handling, and skip
deterministic spreadsheet extraction without raising errors.
Item Code Description Qty Unit Price (INR) Total Amount
ELEC-101 2.5 sq mm Copper Wire Coil (90m) 15 2,450.00 36,750.00
ELEC-102 6A Modular Switch (White) 150 45.00 6,750.00
ELEC-103 16A Single Pole MCB C-Curve 40 185.00 7,400.00
ELEC-104 12W Cool Daylight LED Bulb 80 120.00 9,600.00
Note: PDF and Image parsing logic will be implemented in a subsequent project phase. Current upload behavior for
PDF files must remain strictly storage-only.`;

function textPage(text: string, pageNumber = 1): PdfPageResult {
  const trimmed = text.trim();
  return {
    pageNumber,
    contentType: "text",
    hasNativeText: trimmed.length > 0,
    hasImages: false,
    nativeText: trimmed || null,
    images: [],
    status: "success",
    error: null,
  };
}

function ocrPage(text: string, pageNumber = 1): PdfPageResult {
  return {
    pageNumber,
    contentType: "image",
    hasNativeText: false,
    hasImages: true,
    nativeText: null,
    images: [
      {
        imageIndex: 1,
        source: "rendered-page",
        ocrText: text.trim(),
        status: "success",
        error: null,
      },
    ],
    status: "success",
    error: null,
  };
}

function emptyPage(pageNumber = 1): PdfPageResult {
  return {
    pageNumber,
    contentType: "empty",
    hasNativeText: false,
    hasImages: false,
    nativeText: null,
    images: [],
    status: "success",
    error: null,
  };
}

describe("pdf-inventory.service", () => {
  describe("selectPageContent", () => {
    it("uses native text when the page is text-based", () => {
      const sel = selectPageContent(textPage(SAMPLE_PAGE_TEXT));
      assert.equal(sel?.source, "native");
      assert.ok(sel?.text.includes("ELEC-101"));
    });

    it("falls back to OCR when there is no native text", () => {
      const sel = selectPageContent(ocrPage("ELEC-201 Screwdriver 25 80.00 2,000.00"));
      assert.equal(sel?.source, "ocr");
      assert.ok(sel?.text.includes("ELEC-201"));
    });

    it("prefers OCR when a mixed page has weak native text", () => {
      const weakNative: PdfPageResult = {
        ...textPage("logo"), // short / weak native text
        hasImages: true,
        contentType: "mixed",
        images: [
          {
            imageIndex: 1,
            source: "embedded",
            ocrText: "ELEC-301 LED Strip 10 300.00 3,000.00",
            status: "success",
            error: null,
          },
        ],
      };
      const sel = selectPageContent(weakNative);
      assert.equal(sel?.source, "ocr");
      assert.ok(sel?.text.includes("ELEC-301"));
    });

    it("returns null for a blank/empty page", () => {
      assert.equal(selectPageContent(emptyPage()), null);
    });
  });

  describe("normalizePdfForLlm", () => {
    it("emits one labelled block per recovered page with line numbers", () => {
      const contents = [
        { page: textPage(SAMPLE_PAGE_TEXT), content: { text: SAMPLE_PAGE_TEXT, source: "native" as const } },
        { page: ocrPage("ELEC-201 Screwdriver 25 80.00", 2), content: { text: "ELEC-201 Screwdriver 25 80.00", source: "ocr" as const } },
      ];
      const out = normalizePdfForLlm(contents);
      assert.ok(out.includes("=== PAGE 1 (type: text, recovered via: native) ==="));
      assert.ok(out.includes("=== PAGE 2 (type: image, recovered via: ocr) ==="));
      assert.ok(out.includes("LINE 1:"));
      assert.ok(
        out.includes("ELEC-101 2.5 sq mm Copper Wire Coil (90m) 15 2,450.00 36,750.00") &&
          /LINE \d+: ELEC-101/.test(out)
      );
    });
  });

  describe("fallbackParsePages", () => {
    const contents = [
      {
        page: textPage(SAMPLE_PAGE_TEXT),
        content: { text: SAMPLE_PAGE_TEXT, source: "native" as const },
      },
    ];

    it("splits the sample text PDF into 4 product rows", () => {
      const items = fallbackParsePages(contents);
      assert.equal(items.length, 4);
    });

    it("extracts code, name, qty, and rate per row", () => {
      const items = fallbackParsePages(contents);
      const expected = [
        { itemCode: "ELEC-101", description: "2.5 sq mm Copper Wire Coil (90m)", quantity: 15, rate: 2450 },
        { itemCode: "ELEC-102", description: "6A Modular Switch (White)", quantity: 150, rate: 45 },
        { itemCode: "ELEC-103", description: "16A Single Pole MCB C-Curve", quantity: 40, rate: 185 },
        { itemCode: "ELEC-104", description: "12W Cool Daylight LED Bulb", quantity: 80, rate: 120 },
      ];
      for (let i = 0; i < expected.length; i++) {
        assert.equal(items[i].itemCode, expected[i].itemCode, `itemCode at ${i}`);
        assert.equal(items[i].description, expected[i].description, `name at ${i}`);
        assert.equal(items[i].quantity, expected[i].quantity, `qty at ${i}`);
        assert.equal(items[i].rate, expected[i].rate, `rate at ${i}`);
      }
    });

    it("does not create rows from the table header line or meta/notes", () => {
      const items = fallbackParsePages(contents);
      assert.ok(
        items.every((i) => i.description !== "Item Code Description Qty Unit Price (INR) Total Amount")
      );
    });

    it("can parse OCR-sourced pages too", () => {
      const ocrContents = [
        {
          page: ocrPage("ELEC-900 Widget 12 99.50"),
          content: { text: "ELEC-900 Widget 12 99.50", source: "ocr" as const },
        },
      ];
      const items = fallbackParsePages(ocrContents);
      assert.equal(items.length, 1);
      assert.equal(items[0].itemCode, "ELEC-900");
      assert.equal(items[0].description, "Widget");
      assert.equal(items[0].quantity, 12);
      assert.equal(items[0].rate, 99.5);
      assert.equal(items[0].source, "ocr");
    });

    it("returns no rows for recovered text with no product lines", () => {
      const noData = [
        {
          page: textPage("This is just a paragraph with no table."),
          content: { text: "This is just a paragraph with no table.", source: "native" as const },
        },
      ];
      assert.equal(fallbackParsePages(noData).length, 0);
    });
  });

  describe("parsePdfItemsFromContent", () => {
    const fakeLlm = (rows: unknown[]) => async () => JSON.stringify(rows);

    it("attributes item source to the page's recovery strategy (OCR page -> ocr)", async () => {
      const contents = [
        {
          page: textPage(SAMPLE_PAGE_TEXT),
          content: { text: SAMPLE_PAGE_TEXT, source: "native" as const },
        },
        {
          page: ocrPage("ELEC-201 Screwdriver 25 80.00", 2),
          content: { text: "ELEC-201 Screwdriver 25 80.00", source: "ocr" as const },
        },
      ];
      // Fake LLM returns rows WITHOUT a source field — source must come from page context.
      const rows = [
        { pageNumber: 1, itemCode: "ELEC-101", description: "2.5 sq mm Copper Wire Coil (90m)", quantity: 15, rate: 2450 },
        { pageNumber: 2, itemCode: "ELEC-201", description: "Screwdriver", quantity: 25, rate: 80 },
      ];
      const { items } = await parsePdfItemsFromContent(contents, fakeLlm(rows));
      assert.equal(items.length, 2);
      assert.equal(items[0].source, "native");
      assert.equal(items[1].source, "ocr");
    });

    it("falls back to the LLM's source only when the page is unknown", async () => {
      const contents = [
        {
          page: textPage(SAMPLE_PAGE_TEXT),
          content: { text: SAMPLE_PAGE_TEXT, source: "native" as const },
        },
      ];
      const rows = [
        { itemCode: "ELEC-101", description: "2.5 sq mm Copper Wire Coil (90m)", quantity: 15, rate: 2450, pageNumber: 9, source: "ocr" },
      ];
      const { items } = await parsePdfItemsFromContent(contents, fakeLlm(rows));
      assert.equal(items.length, 1);
      assert.equal(items[0].source, "ocr");
    });
  });
});
