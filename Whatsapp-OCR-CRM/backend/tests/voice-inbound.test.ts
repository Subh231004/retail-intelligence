import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { prisma } from "../src/lib/prisma";
import { attachWhatsappInbound } from "../src/services/inquiry-grouping.service";
import { scheduleBatchProcessing, findExpiredWaitingEnquiries } from "../src/services/inquiry-grouping.service";
import { redisConnection } from "../src/lib/redis";

const TEST_TENANT_ID = "test-voice-tenant";
const TEST_CUSTOMER_ID = "test-voice-customer";
const TEST_CONVERSATION_ID = "test-voice-conv";

async function cleanup() {
  await prisma.enquiryPart.deleteMany({ where: { enquiry: { tenantId: TEST_TENANT_ID } } });
  await prisma.enquiry.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
  await prisma.whatsappMessage.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
  await prisma.conversation.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
  await prisma.customer.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
  await prisma.tenant.deleteMany({ where: { id: TEST_TENANT_ID } });
  // Clean up redis keys
  const keys = await redisConnection.keys(`${TEST_TENANT_ID}*`);
  if (keys.length) await redisConnection.del(...keys);
}

async function createTestMessage(messageId: string, conversationId: string, customerId: string, tenantId: string) {
  await prisma.whatsappMessage.create({
    data: {
      id: messageId,
      tenantId,
      conversationId,
      direction: "INBOUND",
      type: "voice",
      content: null,
      mediaUrl: null,
      waMessageId: `wa-${messageId}`,
      deliveryStatus: "received",
    },
  });
}

describe("voice inbound processing", () => {
  beforeEach(async () => {
    await cleanup();
    await prisma.tenant.create({
      data: { id: TEST_TENANT_ID, name: "Voice Test Tenant", slug: "voice-test", isActive: true },
    });
    await prisma.customer.create({
      data: { id: TEST_CUSTOMER_ID, tenantId: TEST_TENANT_ID, name: "Voice Test Customer", phone: "+919999999999" },
    });
    await prisma.conversation.create({
      data: { id: TEST_CONVERSATION_ID, tenantId: TEST_TENANT_ID, customerId: TEST_CUSTOMER_ID, status: "OPEN", waConversationId: "test-wa-conv" },
    });
    await prisma.user.create({
      data: { id: "test-admin", tenantId: TEST_TENANT_ID, name: "Test Admin", email: "admin@test.com", role: "ADMIN", isActive: true, passwordHash: "test" },
    });
  });

  afterEach(async () => {
    await cleanup();
  });

  test("voice message creates enquiry with voice part", async () => {
    const audioUrl = "s3://test-bucket/voice/voice-123.ogg";
    await createTestMessage("msg-voice-1", TEST_CONVERSATION_ID, TEST_CUSTOMER_ID, TEST_TENANT_ID);
    const result = await attachWhatsappInbound({
      tenantId: TEST_TENANT_ID,
      customerId: TEST_CUSTOMER_ID,
      conversationId: TEST_CONVERSATION_ID,
      messageId: "msg-voice-1",
      msgType: "voice",
      content: "Hello this is a test",
      mediaUrl: audioUrl,
      createdById: "test-admin",
    });

    assert.ok(result.enquiryId);
    assert.equal(result.isNewEnquiry, true);
    assert.equal(result.partCount, 1);

    const parts = await prisma.enquiryPart.findMany({ where: { enquiryId: result.enquiryId } });
    assert.equal(parts.length, 1);
    assert.equal(parts[0].partType, "voice");
    assert.equal(parts[0].audioUrl, audioUrl);
    assert.equal(parts[0].content, "Hello this is a test");
  });

  test("voice + text in same grouping window creates single enquiry with two parts", async () => {
    const audioUrl = "s3://test-bucket/voice/voice-123.ogg";

    // First: voice message
    await createTestMessage("msg-voice-1", TEST_CONVERSATION_ID, TEST_CUSTOMER_ID, TEST_TENANT_ID);
    await attachWhatsappInbound({
      tenantId: TEST_TENANT_ID,
      customerId: TEST_CUSTOMER_ID,
      conversationId: TEST_CONVERSATION_ID,
      messageId: "msg-voice-1",
      msgType: "voice",
      content: "Need 10 pens",
      mediaUrl: audioUrl,
      createdById: "test-admin",
    });

    // Second: text message within grouping window
    await createTestMessage("msg-text-1", TEST_CONVERSATION_ID, TEST_CUSTOMER_ID, TEST_TENANT_ID);
    const result = await attachWhatsappInbound({
      tenantId: TEST_TENANT_ID,
      customerId: TEST_CUSTOMER_ID,
      conversationId: TEST_CONVERSATION_ID,
      messageId: "msg-text-1",
      msgType: "text",
      content: "Also need 5 notebooks",
      mediaUrl: null,
      createdById: "test-admin",
    });

    assert.equal(result.isNewEnquiry, false);
    assert.equal(result.partCount, 2);

    const parts = await prisma.enquiryPart.findMany({
      where: { enquiryId: result.enquiryId },
      orderBy: { sequence: "asc" },
    });
    assert.equal(parts.length, 2);
    assert.equal(parts[0].partType, "voice");
    assert.equal(parts[1].partType, "text");
  });

  test("voice message with audio only (no content) creates part with audioUrl only", async () => {
    const audioUrl = "s3://test-bucket/voice/voice-456.ogg";
    await createTestMessage("msg-voice-only", TEST_CONVERSATION_ID, TEST_CUSTOMER_ID, TEST_TENANT_ID);
    const result = await attachWhatsappInbound({
      tenantId: TEST_TENANT_ID,
      customerId: TEST_CUSTOMER_ID,
      conversationId: TEST_CONVERSATION_ID,
      messageId: "msg-voice-only",
      msgType: "voice",
      content: null,
      mediaUrl: audioUrl,
      createdById: "test-admin",
    });

    const parts = await prisma.enquiryPart.findMany({ where: { enquiryId: result.enquiryId } });
    assert.equal(parts.length, 1);
    assert.equal(parts[0].partType, "voice");
    assert.equal(parts[0].audioUrl, audioUrl);
    assert.equal(parts[0].content, null);
  });

  test("voice message dedupes by messageId", async () => {
    const audioUrl = "s3://test-bucket/voice/voice-dedup.ogg";

    // First attach
    await createTestMessage("msg-dedup", TEST_CONVERSATION_ID, TEST_CUSTOMER_ID, TEST_TENANT_ID);
    await attachWhatsappInbound({
      tenantId: TEST_TENANT_ID,
      customerId: TEST_CUSTOMER_ID,
      conversationId: TEST_CONVERSATION_ID,
      messageId: "msg-dedup",
      msgType: "voice",
      content: "Test",
      mediaUrl: audioUrl,
      createdById: "test-admin",
    });

    // Second attach with same messageId should return existing
    const result = await attachWhatsappInbound({
      tenantId: TEST_TENANT_ID,
      customerId: TEST_CUSTOMER_ID,
      conversationId: TEST_CONVERSATION_ID,
      messageId: "msg-dedup",
      msgType: "voice",
      content: "Different content",
      mediaUrl: "different.ogg",
      createdById: "test-admin",
    });

    assert.equal(result.isNewEnquiry, false);
    const parts = await prisma.enquiryPart.findMany({ where: { messageId: "msg-dedup" } });
    assert.equal(parts.length, 1);
    assert.equal(parts[0].content, "Test"); // original content preserved
  });
});