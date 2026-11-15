const prismaModule = require("../src/lib/prisma");

function mockHistorySuite() {
  let subscription: any = null;
  let events: any[] = [];
  let count: number = 0;

  prismaModule.prisma = {
    subscriptionEvent: {
      count: async ({ where }: any) => events.filter((e) => e.tenantId === where.tenantId).length,
      findMany: async ({ where, orderBy, take, skip }: any) => {
        const filtered = events.filter((e) => e.tenantId === where.tenantId);
        const sorted = [...filtered].sort((a, b) =>
          orderBy?.createdAt === "desc"
            ? new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
            : new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
        );
        return sorted.slice(skip, skip + take);
      },
    },
    tenantSubscription: {
      findUnique: async () => subscription,
    },
    subscriptionPlan: {
      findUnique: async () => null,
    },
  };

  return {
    setSubscription: (s: any) => (subscription = s),
    addEvents: (e: any[]) => (events = e),
    clearEvents: () => (events = []),
  };
}

const { test } = require("node:test");
const assert = require("node:assert");
const { getTenantSubscriptionHistory } = require("../src/api/controllers/super-admin-billing.controller");

const mockReq = (tenantId: string, query: any = {}) => ({
  params: { id: tenantId },
  query,
});

const mockRes = () => {
  const res: any = { statusCode: 200 };
  res.status = (code: number) => {
    res.statusCode = code;
    return res;
  };
  res.json = (data: any) => {
    res.body = data;
    return res;
  };
  return res;
};

test("history: returns paginated events for tenant", async () => {
  const m = mockHistorySuite();
  const tenantId = "tenant-1";
  const now = new Date();

  m.addEvents([
    {
      id: "evt-1",
      tenantId,
      eventType: "autopay_plan_assigned_pending_payment",
      razorpayEventId: null,
      payload: { planCode: "monthly", planName: "Monthly Pro" },
      createdAt: new Date(now.getTime() - 86400000).toISOString(),
    },
    {
      id: "evt-2",
      tenantId,
      eventType: "custom_plan_assigned",
      razorpayEventId: null,
      payload: { planCode: "custom", days: 30 },
      createdAt: new Date(now.getTime() - 172800000).toISOString(),
    },
    {
      id: "evt-3",
      tenantId,
      eventType: "lifetime_granted",
      razorpayEventId: null,
      payload: {},
      createdAt: new Date(now.getTime() - 259200000).toISOString(),
    },
  ]);

  const req = mockReq(tenantId);
  const res = mockRes();
  await getTenantSubscriptionHistory(req, res);

  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.body.total, 3);
  assert.strictEqual(res.body.limit, 50);
  assert.strictEqual(res.body.offset, 0);
  assert.strictEqual(res.body.items.length, 3);
  assert.strictEqual(res.body.items[0].eventType, "autopay_plan_assigned_pending_payment");
  assert.strictEqual(res.body.items[2].eventType, "lifetime_granted");
});

test("history: respects limit and offset", async () => {
  const m = mockHistorySuite();
  const tenantId = "tenant-2";
  const now = new Date();

  m.addEvents(
    Array.from({ length: 5 }, (_, i) => ({
      id: `evt-${i + 1}`,
      tenantId,
      eventType: "subscription_renewed",
      razorpayEventId: null,
      payload: { cycle: i + 1 },
      createdAt: new Date(now.getTime() - i * 86400000).toISOString(),
    }))
  );

  // First page
  const req1 = mockReq(tenantId, { limit: "2", offset: "0" });
  const res1 = mockRes();
  await getTenantSubscriptionHistory(req1, res1);

  assert.strictEqual(res1.body.items.length, 2);
  assert.strictEqual(res1.body.limit, 2);
  assert.strictEqual(res1.body.offset, 0);

  // Second page
  const req2 = mockReq(tenantId, { limit: "2", offset: "2" });
  const res2 = mockRes();
  await getTenantSubscriptionHistory(req2, res2);

  assert.strictEqual(res2.body.items.length, 2);
  assert.strictEqual(res2.body.offset, 2);
});

test("history: caps limit at 200", async () => {
  const m = mockHistorySuite();
  const tenantId = "tenant-3";

  const req = mockReq(tenantId, { limit: "500" });
  const res = mockRes();
  await getTenantSubscriptionHistory(req, res);

  assert.strictEqual(res.body.limit, 200);
});

test("history: returns empty for tenant with no events", async () => {
  const m = mockHistorySuite();
  const tenantId = "tenant-empty";

  m.clearEvents();
  m.setSubscription({ id: "sub-1", tenantId, status: "ACTIVE" });

  const req = mockReq(tenantId);
  const res = mockRes();
  await getTenantSubscriptionHistory(req, res);

  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.body.total, 0);
  assert.strictEqual(res.body.items.length, 0);
});

test("history: isolates events by tenant", async () => {
  const m = mockHistorySuite();
  const tenantA = "tenant-a";
  const tenantB = "tenant-b";
  const now = new Date();

  m.addEvents([
    {
      id: "evt-a1",
      tenantId: tenantA,
      eventType: "custom_plan_assigned",
      razorpayEventId: null,
      payload: { planCode: "custom" },
      createdAt: now.toISOString(),
    },
    {
      id: "evt-b1",
      tenantId: tenantB,
      eventType: "autopay_plan_assigned_pending_payment",
      razorpayEventId: null,
      payload: { planCode: "monthly" },
      createdAt: now.toISOString(),
    },
  ]);

  const reqA = mockReq(tenantA);
  const resA = mockRes();
  await getTenantSubscriptionHistory(reqA, resA);

  assert.strictEqual(resA.body.total, 1);
  assert.strictEqual(resA.body.items[0].eventType, "custom_plan_assigned");
});