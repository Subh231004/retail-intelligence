const prismaModule = require("../src/lib/prisma");

function mockDlrSuite() {
  let results: any = null;
  prismaModule.prisma = {
    whatsappMessage: {
      findFirst: async () => results,
    },
  };
  return { setResults: (r: any) => (results = r) };
}

const { test } = require("node:test");
const assert = require("node:assert");
const { resolveOutboundMessageForSignature } = require("../src/services/message-delivery.service");

test("dlr: resolves tenant via crqid (message id)", async () => {
  const m = mockDlrSuite();
  m.setResults({ id: "msg-out-1", tenantId: "tenant-a" });
  const r = await resolveOutboundMessageForSignature({ crqid: "msg-out-1" });
  assert.deepStrictEqual(r, { id: "msg-out-1", tenantId: "tenant-a" });
});

test("dlr: falls back to uuid / waMessageId lookup when crqid absent", async () => {
  const m = mockDlrSuite();
  m.setResults({ id: "msg-out-2", tenantId: "tenant-b" });
  const r = await resolveOutboundMessageForSignature({ uuid: "waid-123" });
  assert.deepStrictEqual(r, { id: "msg-out-2", tenantId: "tenant-b" });
});

test("dlr: falls back to requestId lookup", async () => {
  const m = mockDlrSuite();
  m.setResults({ id: "msg-out-3", tenantId: "tenant-c" });
  const r = await resolveOutboundMessageForSignature({ requestId: "req-456" });
  assert.deepStrictEqual(r, { id: "msg-out-3", tenantId: "tenant-c" });
});

test("dlr: returns null when no outbound message matches", async () => {
  const m = mockDlrSuite();
  m.setResults(null);
  const r = await resolveOutboundMessageForSignature({ crqid: "nonexistent" });
  assert.strictEqual(r, null);
});

test("dlr: returns null for empty payload", async () => {
  const m = mockDlrSuite();
  m.setResults(null);
  const r = await resolveOutboundMessageForSignature({});
  assert.strictEqual(r, null);
});