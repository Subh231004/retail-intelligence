const prismaModule = require("../src/lib/prisma");

function mockKioskSuite() {
  let device: any = null;
  let activationCode: any = null;
  let inventory: any[] = [];

  prismaModule.prisma = {
    kioskDevice: {
      findUnique: async ({ where }: any) => {
        if (where.token && device && device.token === where.token) return device;
        if (where.id && device && device.id === where.id) return device;
        return null;
      },
      create: async ({ data }: any) => {
        device = { id: "kiosk-1", ...data, createdAt: new Date(), lastUsedAt: new Date() };
        return device;
      },
      update: async ({ where, data }: any) => {
        if (device && device.id === where.id) {
          device = { ...device, ...data };
        }
        return device;
      },
      updateMany: async () => ({ count: 0 }),
    },
    kioskActivationCode: {
      findUnique: async ({ where }: any) => {
        if (activationCode && activationCode.code === where.code) return activationCode;
        return null;
      },
      create: async ({ data }: any) => {
        activationCode = { id: "code-1", ...data, used: false, createdAt: new Date() };
        return activationCode;
      },
      update: async ({ where, data }: any) => {
        if (activationCode && activationCode.id === where.id) {
          activationCode = { ...activationCode, ...data };
        }
        return activationCode;
      },
      updateMany: async () => ({ count: 0 }),
    },
    tenant: {
      findUnique: async ({ where }: any) => {
        if (where.id === "tenant-1" || where.id === "tenant-2") return { id: where.id, name: "Test Tenant", slug: "test" };
        return null;
      },
    },
    inventory: {
      findMany: async ({ where }: any) => {
        const tenantId = where.tenantId;
        return inventory.filter((i) => i.tenantId === tenantId);
      },
    },
    kioskSession: {
      create: async ({ data }: any) => ({ id: "sess-1", ...data }),
    },
  };

  return {
    setDevice: (d: any) => (device = d),
    setCode: (c: any) => (activationCode = c),
    setInventory: (inv: any[]) => (inventory = inv),
    getDevice: () => device,
  };
}

const { test } = require("node:test");
const assert = require("node:assert");

// Ensure KIOSK_ENABLED for tests
process.env.KIOSK_ENABLED = "true";

test("kiosk-auth: valid token passes", async () => {
  const m = mockKioskSuite();
  const future = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  m.setDevice({ id: "kiosk-1", tenantId: "tenant-1", token: "ksk_valid123", isActive: true, expiresAt: future, lastUsedAt: new Date() });
  const { kioskAuth } = require("../src/kiosk/kiosk-auth");
  const req: any = { params: { token: "ksk_valid123" }, headers: {}, query: {} };
  const res: any = { status: (c: number) => ({ json: () => { res.statusCode = c; } }) };
  let nextCalled = false;
  await kioskAuth(req, res, () => { nextCalled = true; });
  assert.strictEqual(nextCalled, true);
  assert.strictEqual(req.kioskTenantId, "tenant-1");
});

test("kiosk-auth: expired token fails with kiosk_expired", async () => {
  const m = mockKioskSuite();
  const past = new Date(Date.now() - 1000);
  m.setDevice({ id: "kiosk-1", tenantId: "tenant-1", token: "ksk_expired", isActive: true, expiresAt: past, lastUsedAt: new Date() });
  const { kioskAuth } = require("../src/kiosk/kiosk-auth");
  const req: any = { params: { token: "ksk_expired" }, headers: {}, query: {} };
  let statusCode = 0;
  let body: any = null;
  const res: any = {
    status: (c: number) => {
      statusCode = c;
      return { json: (d: any) => { body = d; } };
    },
  };
  await kioskAuth(req, res, () => {});
  assert.strictEqual(statusCode, 401);
  assert.strictEqual(body.code, "kiosk_expired");
});

test("kiosk-auth: invalid token fails", async () => {
  const m = mockKioskSuite();
  m.setDevice(null as any);
  const { kioskAuth } = require("../src/kiosk/kiosk-auth");
  const req: any = { params: { token: "ksk_invalid" }, headers: {}, query: {} };
  let statusCode = 0;
  const res: any = { status: (c: number) => { statusCode = c; return { json: () => {} }; } };
  await kioskAuth(req, res, () => {});
  assert.strictEqual(statusCode, 401);
});

test("kiosk chat: tenant isolation - one tenant cannot see another tenant's inventory", async () => {
  const m = mockKioskSuite();
  m.setInventory([
    { id: "inv-1", tenantId: "tenant-1", name: "A4 Copier Paper", unit: "Ream", currentRate: 280, aliases: [], totalIn: 100, reserved: 0, useStock: true, publiclyAvailable: true },
    { id: "inv-2", tenantId: "tenant-2", name: "Secret Product", unit: "Pcs", currentRate: 999, aliases: [], totalIn: 10, reserved: 0, useStock: true, publiclyAvailable: true },
  ]);
  // Mock matching to return tenant-1 product only
  const matchingModule = require("../src/services/matching.service");
  const origExtract = matchingModule.extractAndMatchProducts;
  matchingModule.extractAndMatchProducts = async (text: string) => {
    if (text.includes("A4")) return [{ product: "A4 paper", matchedName: "A4 Copier Paper", qty: 5, unit: "Ream", rate: 280, confidence: 0.9, inventoryId: "inv-1" }];
    return [];
  };
  const stockModule = require("../src/services/stock-check.service");
  const origCheck = stockModule.checkStockForEnquiryItems;
  stockModule.checkStockForEnquiryItems = async (tenantId: string) => {
    if (tenantId === "tenant-1") return [{ inventoryId: "inv-1", productName: "A4 Copier Paper", requestedQty: 5, availableQty: 100, canFulfill: true, fulfilledQty: 5, isOutOfStock: false, useStock: true, publiclyAvailable: true }];
    return [];
  };
  const { kioskChat } = require("../src/kiosk/kiosk.controller");
  const req: any = { params: { token: "ksk_valid" }, body: { content: "Need 5 ream A4 paper" }, kioskTenantId: "tenant-1", kioskDeviceId: "kiosk-1" };
  let body: any = null;
  const res: any = { json: (d: any) => { body = d; }, status: (c: number) => ({ json: (d: any) => { body = d; } }) };
  await kioskChat(req, res);
  assert.ok(body.reply.includes("A4 Copier Paper"));
  assert.strictEqual(body.items.length, 1);
  // Ensure tenant-2 product not leaked
  assert.ok(!body.reply.includes("Secret Product"));
  // Restore
  matchingModule.extractAndMatchProducts = origExtract;
  stockModule.checkStockForEnquiryItems = origCheck;
});

test("kiosk chat: new product warning when not in inventory", async () => {
  const m = mockKioskSuite();
  m.setInventory([]);
  const matchingModule = require("../src/services/matching.service");
  const orig = matchingModule.extractAndMatchProducts;
  matchingModule.extractAndMatchProducts = async () => [{ product: "Unknown Widget", matchedName: null as any, qty: 2, unit: "Pcs", rate: null, confidence: 0, inventoryId: null }];
  const { kioskChat } = require("../src/kiosk/kiosk.controller");
  const req: any = { params: { token: "ksk_valid" }, body: { content: "Need 2 Unknown Widget" }, kioskTenantId: "tenant-1", kioskDeviceId: "kiosk-1" };
  let body: any = null;
  const res: any = { json: (d: any) => { body = d; } };
  await kioskChat(req, res);
  assert.ok(body.reply.includes("couldn't find") || body.items.length === 1);
  assert.strictEqual(body.items[0].inventoryId, null);
  matchingModule.extractAndMatchProducts = orig;
});

test("kiosk activate: valid 6-digit code creates 30-day device", async () => {
  const m = mockKioskSuite();
  const future = new Date(Date.now() + 5 * 60 * 1000);
  m.setCode({ id: "code-1", tenantId: "tenant-1", code: "123456", expiresAt: future, used: false, createdAt: new Date() });
  const { activateKiosk } = require("../src/kiosk/kiosk.controller");
  const req: any = { body: { code: "123456" } };
  let body: any = null;
  const res: any = { json: (d: any) => { body = d; }, status: (c: number) => ({ json: (d: any) => { body = d; } }) };
  await activateKiosk(req, res);
  assert.ok(body.token.startsWith("ksk_"));
  assert.ok(new Date(body.expiresAt).getTime() > Date.now() + 29 * 24 * 60 * 60 * 1000);
  assert.strictEqual(body.tenantId, "tenant-1");
});

test("kiosk activate: expired code fails", async () => {
  const m = mockKioskSuite();
  const past = new Date(Date.now() - 1000);
  m.setCode({ id: "code-1", tenantId: "tenant-1", code: "654321", expiresAt: past, used: false, createdAt: new Date() });
  const { activateKiosk } = require("../src/kiosk/kiosk.controller");
  const req: any = { body: { code: "654321" } };
  let statusCode = 0;
  const res: any = { status: (c: number) => { statusCode = c; return { json: () => {} }; }, json: () => {} };
  await activateKiosk(req, res);
  assert.strictEqual(statusCode, 400);
});

test("kiosk 30-day: device expires after 30 days", async () => {
  const m = mockKioskSuite();
  // Device created 31 days ago, expired 1 day ago
  const expired = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const createdAt = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
  m.setDevice({ id: "kiosk-1", tenantId: "tenant-1", token: "ksk_old", isActive: true, expiresAt: expired, lastUsedAt: createdAt, createdAt });
  const { kioskAuth } = require("../src/kiosk/kiosk-auth");
  const req: any = { params: { token: "ksk_old" }, headers: {}, query: {} };
  let body: any = null;
  let statusCode = 0;
  const res: any = { status: (c: number) => { statusCode = c; return { json: (d: any) => { body = d; } }; } };
  await kioskAuth(req, res, () => {});
  assert.strictEqual(statusCode, 401);
  assert.strictEqual(body.code, "kiosk_expired");
});
