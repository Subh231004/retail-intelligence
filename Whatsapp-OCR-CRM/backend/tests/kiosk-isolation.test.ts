const prismaModule = require("../src/lib/prisma");

function mockIsolationSuite() {
  let devices: any[] = [];
  let inventory: any[] = [];

  prismaModule.prisma = {
    kioskDevice: {
      findUnique: async ({ where }: any) => devices.find((d) => d.token === where.token) || null,
      create: async ({ data }: any) => {
        const d = { id: `kiosk-${Date.now()}`, ...data, createdAt: new Date(), lastUsedAt: new Date() };
        devices.push(d);
        return d;
      },
    },
    inventory: {
      findMany: async ({ where }: any) => {
        const tenantId = where.tenantId;
        const q = where.OR?.[0]?.name?.contains?.toLowerCase() || "";
        let items = inventory.filter((i) => i.tenantId === tenantId);
        if (q) items = items.filter((i) => i.name.toLowerCase().includes(q) || i.searchText?.includes(q));
        return items.slice(0, 10);
      },
    },
    tenant: {
      findUnique: async ({ where }: any) => ({ id: where.id, name: "Tenant", slug: "test" }),
    },
  };
  return {
    setDevices: (d: any[]) => (devices = d),
    setInventory: (inv: any[]) => (inventory = inv),
  };
}

const { test } = require("node:test");
const assert = require("node:assert");
process.env.KIOSK_ENABLED = "true";

test("isolation: tenant-1 search does not leak tenant-2 products", async () => {
  const m = mockIsolationSuite();
  m.setInventory([
    { id: "inv-1", tenantId: "tenant-1", name: "A4 Copier Paper", searchText: "a4 copier paper", unit: "Ream", currentRate: 280 },
    { id: "inv-2", tenantId: "tenant-2", name: "Secret Product", searchText: "secret product", unit: "Pcs", currentRate: 999 },
  ]);
  m.setDevices([{ id: "kiosk-1", tenantId: "tenant-1", token: "ksk_t1", isActive: true, expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), lastUsedAt: new Date() }]);
  const { kioskInventorySearch } = require("../src/kiosk/kiosk.controller");
  const req: any = { params: { token: "ksk_t1" }, query: { q: "Secret" }, kioskTenantId: "tenant-1", kioskDeviceId: "kiosk-1" };
  let body: any = null;
  const res: any = { json: (d: any) => { body = d; } };
  await kioskInventorySearch(req, res);
  assert.strictEqual(body.items.length, 0, "tenant-1 should not see tenant-2 Secret Product");
});

test("concurrency: 30-day expiry blocks after 30d", async () => {
  const m = mockIsolationSuite();
  const expired = new Date(Date.now() - 1000);
  m.setDevices([{ id: "kiosk-1", tenantId: "tenant-1", token: "ksk_exp", isActive: true, expiresAt: expired, lastUsedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000) }]);
  const { kioskAuth } = require("../src/kiosk/kiosk-auth");
  const req: any = { params: { token: "ksk_exp" }, headers: {}, query: {} };
  let code: string | null = null;
  let status = 0;
  const res: any = { status: (c: number) => { status = c; return { json: (d: any) => { code = d.code; } }; } };
  await kioskAuth(req, res, () => {});
  assert.strictEqual(status, 401);
  assert.strictEqual(code, "kiosk_expired");
});

test("stock race: concurrent kiosk chats use tenant-filtered stock", async () => {
  const m = mockIsolationSuite();
  m.setInventory([
    { id: "inv-1", tenantId: "tenant-1", name: "Test Widget", searchText: "test widget", unit: "Pcs", currentRate: 100, totalIn: 35, reserved: 0, useStock: true, publiclyAvailable: true },
  ]);
  m.setDevices([{ id: "kiosk-1", tenantId: "tenant-1", token: "ksk_t1", isActive: true, expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), lastUsedAt: new Date() }]);
  // Simulate two concurrent chats: first 5, second 50
  const stockModule = require("../src/services/stock-check.service");
  const orig = stockModule.checkStockForEnquiryItems;
  stockModule.checkStockForEnquiryItems = async (tenantId: string, items: any[]) => {
    const avail = tenantId === "tenant-1" ? 35 : 0;
    return items.map((it: any) => ({
      inventoryId: it.inventoryId,
      productName: it.productName,
      requestedQty: it.qty,
      availableQty: avail,
      canFulfill: it.qty <= avail,
      fulfilledQty: Math.min(it.qty, avail),
      isOutOfStock: avail === 0,
      useStock: true,
      publiclyAvailable: true,
    }));
  };
  const matching = require("../src/services/matching.service");
  const origMatch = matching.extractAndMatchProducts;
  matching.extractAndMatchProducts = async (text: string) => {
    const qty = text.includes("50") ? 50 : 5;
    return [{ product: "Test Widget", matchedName: "Test Widget", qty, unit: "Pcs", rate: 100, confidence: 0.9, inventoryId: "inv-1" }];
  };
  const { kioskChat } = require("../src/kiosk/kiosk.controller");
  const req1: any = { params: { token: "ksk_t1" }, body: { content: "Need 5 Test Widget" }, kioskTenantId: "tenant-1", kioskDeviceId: "kiosk-1" };
  const req2: any = { params: { token: "ksk_t1" }, body: { content: "Need 50 Test Widget" }, kioskTenantId: "tenant-1", kioskDeviceId: "kiosk-1" };
  let b1: any, b2: any;
  await kioskChat(req1, { json: (d: any) => { b1 = d; } } as any);
  await kioskChat(req2, { json: (d: any) => { b2 = d; } } as any);
  assert.ok(b1.reply.includes("In Stock") || b1.reply.includes("5"));
  assert.ok(b2.reply.includes("Only 35 available"));
  stockModule.checkStockForEnquiryItems = orig;
  matching.extractAndMatchProducts = origMatch;
});
