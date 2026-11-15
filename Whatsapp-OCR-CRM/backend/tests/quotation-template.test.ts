const prismaModule = require("../src/lib/prisma");

function mockQuotationSuite() {
  let config: any = null;
  let tenant: any = null;
  prismaModule.prisma = {
    tenantWhatsAppConfig: { findUnique: async () => config },
    tenant: { findUnique: async () => tenant },
  };
  return { setConfig: (c: any) => (config = c), setTenant: (t: any) => (tenant = t) };
}

const { test, after } = require("node:test");
const assert = require("node:assert");

const envModule = require("../src/config/env");
const original = envModule.env.MSG91_QUOTATION_TEMPLATE;
envModule.env.MSG91_QUOTATION_TEMPLATE = "quotation_pdf_delivery";

after(() => {
  envModule.env.MSG91_QUOTATION_TEMPLATE = original;
});

const { resolveQuotationTemplateName } = require("../src/services/tenant.service");

test("quotation template: tenant-specific template wins", async () => {
  const m = mockQuotationSuite();
  m.setConfig({ quotationTemplate: "custom_quotation" });
  m.setTenant({ slug: "test" });
  const name = await resolveQuotationTemplateName("t1");
  assert.strictEqual(name, "custom_quotation");
});

test("quotation template: missing template throws even for default tenant (no env fallback)", async () => {
  const m = mockQuotationSuite();
  m.setConfig({ quotationTemplate: null });
  m.setTenant({ slug: "mahabir" });
  await assert.rejects(
    () => resolveQuotationTemplateName("default-tenant-mahabir"),
    /Quotation template not configured/
  );
});

test("quotation template: non-default tenant with no template throws (no cross-tenant fallback)", async () => {
  const m = mockQuotationSuite();
  m.setConfig({ quotationTemplate: null });
  m.setTenant({ slug: "test" });
  await assert.rejects(
    () => resolveQuotationTemplateName("t1"),
    /Quotation template not configured/
  );
});