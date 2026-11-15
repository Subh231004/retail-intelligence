const { test, after } = require("node:test");
const assert = require("node:assert");

const envModule = require("../src/config/env");
const originalEnv = { ...envModule.env };
envModule.env.COMPANY_ADDRESS = "Env Address, India";
envModule.env.COMPANY_PHONE = "+91ENV0000000";
envModule.env.COMPANY_GSTIN = "ENVGST123";

after(() => {
  envModule.env.COMPANY_ADDRESS = originalEnv.COMPANY_ADDRESS;
  envModule.env.COMPANY_PHONE = originalEnv.COMPANY_PHONE;
  envModule.env.COMPANY_GSTIN = originalEnv.COMPANY_GSTIN;
});

const { serializeSettings } = require("../src/api/controllers/settings.controller");

function settings(overrides = {}) {
  return {
    companyName: null,
    companyAddress: null,
    companyPhone: null,
    companyGstin: null,
    bankName: null,
    accountName: null,
    accountNumber: null,
    ifsc: null,
    branch: null,
    upiId: null,
    qrS3Key: null,
    manageStock: false,
    updatedAt: new Date("2026-08-19T00:00:00.000Z"),
    ...overrides,
  };
}

test("branding: default tenant (mahabir) falls back to env branding values", () => {
  const out = serializeSettings(settings(), null, { name: "Mahabir Electricals", slug: "mahabir" });
  assert.strictEqual(out.companyAddress, "Env Address, India");
  assert.strictEqual(out.companyPhone, "+91ENV0000000");
  assert.strictEqual(out.companyGstin, "ENVGST123");
  assert.strictEqual(out.companyName, "Mahabir Electricals");
});

test("branding: non-default tenant does NOT leak env branding values", () => {
  const out = serializeSettings(settings(), null, { name: "Test Retailer", slug: "test" });
  assert.strictEqual(out.companyAddress, "");
  assert.strictEqual(out.companyPhone, "");
  assert.strictEqual(out.companyGstin, "");
  assert.strictEqual(out.companyName, "Test Retailer");
});

test("branding: tenant-specific values override env fallback", () => {
  const out = serializeSettings(
    settings({ companyAddress: "Tenant Address", companyPhone: "+919999999999", companyGstin: "TENANTGST" }),
    null,
    { name: "Mahabir Electricals", slug: "mahabir" }
  );
  assert.strictEqual(out.companyAddress, "Tenant Address");
  assert.strictEqual(out.companyPhone, "+919999999999");
  assert.strictEqual(out.companyGstin, "TENANTGST");
});

test("branding: whitespace-only values are treated as empty (fallback applies)", () => {
  const out = serializeSettings(settings({ companyAddress: "   " }), null, {
    name: "Mahabir Electricals",
    slug: "mahabir",
  });
  assert.strictEqual(out.companyAddress, "Env Address, India");
});