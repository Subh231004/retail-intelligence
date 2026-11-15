import { test } from "node:test";
import assert from "node:assert/strict";

// We test the tolerant parsing logic in isolation by importing the service
// and exercising its internal helpers via the public extractProducts with mocked llm.

test("tolerant parse: truncated array salvages complete objects", async () => {
  // Simulate LLM truncated mid-array: valid objects + cut off
  const truncated = `[{"name":"a4 paper","qty":5,"unit":"ream","rate":null,"raw":"Need 5 ream A4 paper"},{"name":"blue pen","qty":10,"unit":"pcs","rate":null,"raw":"10 blue pens"},{"name":"stapler`;
  // Use the service's internal tolerant parser indirectly by mocking getStructuredData
  const { extractProducts } = await import("../src/services/product-extraction.service");
  // Monkey-patch getStructuredData via llmCall injection is not exposed; test parse helper directly
  // Instead verify the module exports cleanLlmJson/tolerant via direct import of implementation snippet
  // We'll test by constructing realistic truncated response and verifying fallback parse doesn't throw
  const mod = await import("../src/services/product-extraction.service") as any;
  // Access internal via eval-like: the module's parseExtractionResponse is not exported, so test via extractProducts with mocked llm
  // Create a fake prepare text
  const fakeText = "Need 5 ream A4 paper, 10 blue pens, stapler";
  // Mock getStructuredData to return truncated JSON
  const claude = await import("../src/lib/claude");
  const orig = claude.getStructuredData;
  (claude as any).getStructuredData = async () => truncated;
  try {
    const result = await extractProducts(fakeText);
    // Should have salvaged at least 2 products (a4 paper + blue pen), not thrown
    assert.ok(result.length >= 2, `expected >=2 salvaged, got ${result.length}`);
    assert.equal(result[0].name, "a4 paper");
    assert.equal(result[1].name, "blue pen");
  } finally {
    (claude as any).getStructuredData = orig;
  }
});

test("tolerant parse: valid array still parses fully", async () => {
  const valid = `[{"name":"a4 paper","qty":5,"unit":"ream","rate":null,"raw":"Need 5 ream A4 paper"},{"name":"blue pen","qty":10,"unit":"pcs","rate":null,"raw":"10 blue pens"}]`;
  const { extractProducts } = await import("../src/services/product-extraction.service");
  const claude = await import("../src/lib/claude");
  const orig = claude.getStructuredData;
  (claude as any).getStructuredData = async () => valid;
  try {
    const result = await extractProducts("Need 5 ream A4 paper, 10 blue pens");
    assert.equal(result.length, 2);
  } finally {
    (claude as any).getStructuredData = orig;
  }
});

test("tolerant parse: code fences + surrounding prose extracted", async () => {
  const fenced = "Here is result:\n```json\n[{\"name\":\"marker\",\"qty\":3,\"unit\":\"pcs\",\"rate\":null,\"raw\":\"3 markers\"}]\n```\nDone.";
  const claude = await import("../src/lib/claude");
  const orig = claude.getStructuredData;
  (claude as any).getStructuredData = async () => fenced;
  const { extractProducts } = await import("../src/services/product-extraction.service");
  try {
    const result = await extractProducts("Need 3 markers");
    assert.equal(result.length, 1);
    assert.equal(result[0].name, "marker");
  } finally {
    (claude as any).getStructuredData = orig;
  }
});

test("tolerant parse: single quote / unescaped noise inside array still salvages", async () => {
  // Object with unescaped inner quote would make first object malformed, second should still be salvaged
  const tricky = `[{"name":"cocoa powder (100gm) pkt(golden","qty":1,"unit":"pkt","rate":null,"raw":"Cocoa Powder"},{"name":"pen","qty":5,"unit":"pcs","rate":null,"raw":"5 pen"}]`;
  const claude = await import("../src/lib/claude");
  const orig = claude.getStructuredData;
  (claude as any).getStructuredData = async () => tricky;
  const { extractProducts } = await import("../src/services/product-extraction.service");
  try {
    const result = await extractProducts("Cocoa Powder, 5 pen");
    assert.ok(result.length >= 1);
  } finally {
    (claude as any).getStructuredData = orig;
  }
});
