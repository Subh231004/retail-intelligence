const prismaModule = require("../src/lib/prisma");

function mockAccessSuite() {
  let subscription: any = null;
  let plan: any = null;
  let updated: any = null;

  prismaModule.prisma = {
    tenantSubscription: {
      findUnique: async () => subscription,
      create: async () => subscription ?? { status: "PENDING_PAYMENT" },
      update: async ({ data }: any) => {
        updated = data;
        return { ...subscription, ...data };
      },
    },
    subscriptionPlan: { findUnique: async () => plan },
  };

  return {
    setSubscription: (s: any) => (subscription = s),
    setPlan: (p: any) => (plan = p),
    getUpdated: () => updated,
  };
}

const { test } = require("node:test");
const assert = require("node:assert");
const { evaluateSubscriptionAccess } = require("../src/services/subscription-access.service");

const now = new Date();
const future = new Date(now.getTime() + 10 * 24 * 60 * 60 * 1000);
const past = new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000);

test("access: LIFETIME status grants full access", async () => {
  const m = mockAccessSuite();
  m.setSubscription({ tenantId: "t", status: "LIFETIME", planId: "p1", currentPeriodEnd: null });
  m.setPlan({ code: "lifetime", name: "Lifetime", paymentMode: "MANUAL" });
  const a = await evaluateSubscriptionAccess("t");
  assert.strictEqual(a.level, "full");
  assert.strictEqual(a.status, "LIFETIME");
  assert.match(a.message!, /Lifetime/i);
});

test("access: ACTIVE within period grants full access with days remaining", async () => {
  const m = mockAccessSuite();
  m.setSubscription({ tenantId: "t", status: "ACTIVE", planId: "p1", currentPeriodEnd: future });
  m.setPlan({ code: "monthly", name: "Monthly Pro", paymentMode: "AUTOPAY" });
  const a = await evaluateSubscriptionAccess("t");
  assert.strictEqual(a.level, "full");
  assert.strictEqual(a.daysRemaining, 10);
  assert.strictEqual(a.planCode, "monthly");
});

test("access: ACTIVE past period end is blocked and transitions to EXPIRED (no grace)", async () => {
  const m = mockAccessSuite();
  m.setSubscription({ tenantId: "t", status: "ACTIVE", planId: "p1", currentPeriodEnd: past });
  m.setPlan({ code: "monthly", name: "Monthly Pro", paymentMode: "AUTOPAY" });
  const a = await evaluateSubscriptionAccess("t");
  assert.strictEqual(a.level, "blocked");
  assert.strictEqual(a.status, "EXPIRED");
  assert.strictEqual(m.getUpdated().status, "EXPIRED");
  assert.match(a.message!, /expired/i);
});

test("access: CANCELLED within period continues until period end", async () => {
  const m = mockAccessSuite();
  m.setSubscription({ tenantId: "t", status: "CANCELLED", planId: "p1", currentPeriodEnd: future });
  m.setPlan({ code: "monthly", name: "Monthly Pro", paymentMode: "AUTOPAY" });
  const a = await evaluateSubscriptionAccess("t");
  assert.strictEqual(a.level, "full");
  assert.match(a.message!, /Cancelled/i);
});

test("access: CANCELLED past period end is blocked and transitions to EXPIRED", async () => {
  const m = mockAccessSuite();
  m.setSubscription({ tenantId: "t", status: "CANCELLED", planId: "p1", currentPeriodEnd: past });
  m.setPlan({ code: "monthly", name: "Monthly Pro", paymentMode: "AUTOPAY" });
  const a = await evaluateSubscriptionAccess("t");
  assert.strictEqual(a.level, "blocked");
  assert.strictEqual(a.status, "EXPIRED");
});

test("access: PENDING_PAYMENT is blocked with payment message", async () => {
  const m = mockAccessSuite();
  m.setSubscription({ tenantId: "t", status: "PENDING_PAYMENT", planId: null, currentPeriodEnd: null });
  m.setPlan(null);
  const a = await evaluateSubscriptionAccess("t");
  assert.strictEqual(a.level, "blocked");
  assert.strictEqual(a.status, "PENDING_PAYMENT");
  assert.match(a.message!, /Payment required/i);
});

test("access: no subscription falls back to a created PENDING_PAYMENT row", async () => {
  const m = mockAccessSuite();
  m.setSubscription(null);
  m.setPlan(null);
  const a = await evaluateSubscriptionAccess("t");
  assert.strictEqual(a.level, "blocked");
  assert.strictEqual(a.status, "PENDING_PAYMENT");
});