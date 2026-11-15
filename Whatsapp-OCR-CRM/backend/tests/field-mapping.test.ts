import { test } from "node:test";
import assert from "node:assert/strict";
import {
  extractFallbackCategory,
  inferUnit,
} from "../src/services/field-mapping.service";

test("extractFallbackCategory: ignores extractionType so PDF items never get category=pdf", () => {
  const raw = {
    text: "ELEC-101 Copper Wire 90m 15 coil 2450 36750",
    pageNumber: 1,
    rowInPage: 1,
    itemCode: "ELEC-101",
    productName: "Copper Wire 90m",
    name: "Copper Wire 90m",
    description: "Copper Wire 90m",
    quantity: 15,
    rate: 2450,
    unit: "Coil",
    extractionType: "pdf",
    extractedBy: "llm",
    source: "native",
  };
  // No explicit category key and extractionType must NOT be read as a category.
  assert.equal(extractFallbackCategory(raw), null);
});

test("extractFallbackCategory: ignores OCR metadata and source labels", () => {
  const raw = {
    text: "MOD-2 Modular Switch 20 pcs 180",
    extractionType: "image_ocr",
    source: "ocr",
    confidence: 0.97,
    ocrStatus: "success",
    fileName: "scan.png",
    ext: "png",
  };
  assert.equal(extractFallbackCategory(raw), null);
});

test("extractFallbackCategory: still honors a real explicit category key", () => {
  const raw = {
    name: "12W LED Bulb",
    category: "Lighting",
    extractionType: "pdf",
  };
  assert.equal(extractFallbackCategory(raw), "Lighting");
});

test("extractFallbackCategory: honors normalized group/section keys but not fileType", () => {
  assert.equal(extractFallbackCategory({ name: "X", product_group: "Wires" }), "Wires");
  assert.equal(extractFallbackCategory({ name: "X", fileType: "pdf" }), null);
  assert.equal(extractFallbackCategory({ name: "X", mimeType: "application/pdf" }), null);
});

test("inferUnit: explicit raw unit always wins", () => {
  assert.equal(inferUnit({ unit: "Box", name: "Staple Pins" }, "Staple Pins"), "Box");
  assert.equal(inferUnit({ uom: "Ream", name: "A4 Copier Paper" }, "A4 Copier Paper"), "Ream");
});

test("inferUnit: wire/cable/coil products map to Coil", () => {
  assert.equal(inferUnit({}, "2.5 sq mm Copper Wire Coil (90m)"), "Coil");
  assert.equal(inferUnit({}, "1.5 sq mm Copper Wire"), "Coil");
  assert.equal(inferUnit({}, "4 sq mm Copper Cable"), "Coil");
});

test("inferUnit: paper maps to Ream, discrete items default to Piece", () => {
  assert.equal(inferUnit({}, "Legal Size Paper"), "Ream");
  assert.equal(inferUnit({}, "6A Modular Switch (White)"), "Piece");
  assert.equal(inferUnit({}, "12W Cool Daylight LED Bulb"), "Piece");
  assert.equal(inferUnit({}, "B22 Lamp Holder"), "Piece");
  assert.equal(inferUnit({}, "16-Inch High Speed Table Fan"), "Piece");
  assert.equal(inferUnit({}, "Screw 1 inch"), "Piece");
});

test("inferUnit: returns null when no product name is available", () => {
  assert.equal(inferUnit({}, null), null);
  assert.equal(inferUnit({}, ""), null);
});
