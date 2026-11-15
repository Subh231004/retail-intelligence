const prismaModule = require("../src/lib/prisma");

function mockRzSuite() {
  let plan: any = null;
  let existing: any = null;
  let upsertData: any = null;

  prismaModule.prisma = {
    subscriptionPlan: { findUnique: async () => plan },
    tenantSubscription: {
      findUnique: async () => existing,
      upsert: async ({ update }: any) => {
        upsertData = update;
        return update;
      },
    },
  };

  return {
    setPlan: (p: any) => (plan = p),
    setExisting: (s: any) => (existing = s),
    getUpsertData: () => upsertData,
  };
}

const { test } = require("node:test");
const assert = require("node:assert");
const { applyRazorpaySubscriptionState } = require("../src/services/billing.service");

test("razorpay: active subscription maps to ACTIVE", async () => {
  const m = mockRzSuite();
  m.setPlan({ id: "plan-monthly", code: "monthly" });
  const rz = { status: "active", notes: { planCode: "monthly" }, id: "rzsub_1" };
  await applyRazorpaySubscriptionState("t", rz);
  assert.strictEqual(m.getUpsertData().status, "ACTIVE");
  assert.strictEqual(m.getUpsertData().planId, "plan-monthly");
  assert.strictEqual(m.getUpsertData().razorpaySubscriptionId, "rzsub_1");
});

test("razorpay: created/pending keeps existing or PENDING_PAYMENT", async () => {
  const m = mockRzSuite();
  m.setExisting({ status: "PENDING_PAYMENT" });
  await applyRazorpaySubscriptionState("t", { status: "created" });
  assert.strictEqual(m.getUpsertData().status, "PENDING_PAYMENT");

  m.setExisting({ status: "ACTIVE" });
  await applyRazorpaySubscriptionState("t", { status: "pending" });
  assert.strictEqual(m.getUpsertData().status, "ACTIVE");
});

test("razorpay: halted/paused maps to EXPIRED", async () => {
  const m = mockRzSuite();
  await applyRazorpaySubscriptionState("t", { status: "halted" });
  assert.strictEqual(m.getUpsertData().status, "EXPIRED");
  await applyRazorpaySubscriptionState("t", { status: "paused" });
  assert.strictEqual(m.getUpsertData().status, "EXPIRED");
});

test("razorpay: cancelled with future period end stays CANCELLED with access", async () => {
  const m = mockRzSuite();
  const future = Math.floor((Date.now() + 5 * 86400000) / 1000);
  await applyRazorpaySubscriptionState("t", { status: "cancelled", current_end: future });
  assert.strictEqual(m.getUpsertData().status, "CANCELLED");
});

test("razorpay: cancelled/expired with past period end maps to EXPIRED", async () => {
  const m = mockRzSuite();
  const past = Math.floor((Date.now() - 5 * 86400000) / 1000);
  await applyRazorpaySubscriptionState("t", { status: "expired", current_end: past });
  assert.strictEqual(m.getUpsertData().status, "EXPIRED");
  await applyRazorpaySubscriptionState("t", { status: "completed", current_end: past });
  assert.strictEqual(m.getUpsertData().status, "EXPIRED");
});

test("razorpay: invalid/unknown status maps to ACTIVE by default", async () => {
  const m = mockRzSuite();
  await applyRazorpaySubscriptionState("t", { status: "something_else" });
  assert.strictEqual(m.getUpsertData().status, "ACTIVE");
});

test("razorpay: parses unix seconds into Date fields", async () => {
  const m = mockRzSuite();
  const start = Math.floor((Date.now() - 86400000) / 1000);
  const end = Math.floor((Date.now() + 86400000) / 1000);
  await applyRazorpaySubscriptionState("t", { status: "active", current_start: start, current_end: end });
  assert.ok(m.getUpsertData().currentPeriodStart instanceof Date);
  assert.ok(m.getUpsertData().currentPeriodEnd instanceof Date);
});