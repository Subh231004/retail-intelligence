const { test } = require("node:test");
const assert = require("node:assert");
const { computeCustomRenewalEnd } = require("../src/jobs/subscription-cron");

const base = new Date("2026-08-19T00:00:00.000Z");

test("cron: custom renewal with stored days adds days", () => {
  const end = computeCustomRenewalEnd({ days: 30 }, "MONTHLY", base);
  assert.strictEqual(end.toISOString().slice(0, 10), "2026-09-18");
});

test("cron: custom renewal with days wins over period", () => {
  const end = computeCustomRenewalEnd({ days: 45, period: "MONTHLY" }, "YEARLY", base);
  assert.strictEqual(end.toISOString().slice(0, 10), "2026-10-03");
});

test("cron: yearly interval adds one year", () => {
  const end = computeCustomRenewalEnd({}, "YEARLY", base);
  assert.strictEqual(end.toISOString().slice(0, 10), "2027-08-19");
});

test("cron: monthly interval adds one month", () => {
  const end = computeCustomRenewalEnd({}, "MONTHLY", base);
  assert.strictEqual(end.toISOString().slice(0, 10), "2026-09-19");
});

test("cron: metadata period YEARLY beats monthly plan interval", () => {
  const end = computeCustomRenewalEnd({ period: "YEARLY" }, "MONTHLY", base);
  assert.strictEqual(end.toISOString().slice(0, 10), "2027-08-19");
});