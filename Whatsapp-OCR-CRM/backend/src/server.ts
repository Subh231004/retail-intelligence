// Trigger nodemon restart after db push
import http from "http";
import { Server } from "socket.io";
import app from "./app";
import { env } from "./config/env";
import { redisConnection } from "./lib/redis";
import { prisma } from "./lib/prisma";
import { ensurePgVectorSchema } from "./lib/pgvector";
import { logger } from "./utils/logger";
import { buildInventorySearchText, normalizeAliasList } from "./utils/product-normalize";
import { setEmbeddingDbReady } from "./services/embedding.service";

// Import workers to start listening to queues
import { ocrWorker } from "./jobs/ocr.job";
import { quotationWorker } from "./jobs/quotation.job";
import { whatsappWorker } from "./jobs/whatsapp.job";
import { automationWorker } from "./jobs/automation.job";
import { inboundWorker } from "./jobs/inbound.job";
import { inventoryScoreWorker } from "./jobs/inventory-score.job";
import { embedProductWorker } from "./jobs/embed-product.job";
import { inquiryBatchWorker } from "./jobs/inquiry-batch.job";
import { initAutomationCron, stopAllAutomationCron } from "./jobs/automation-cron";
import { initSubscriptionCron, stopSubscriptionCron } from "./jobs/subscription-cron";
import { startInquiryBatchPoller, stopInquiryBatchPoller } from "./jobs/inquiry-batch-poller";
import { ensureAutomationRules } from "./services/automation-rules.bootstrap";

import { setIo } from "./utils/notification";

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: env.FRONTEND_URL,
    credentials: true,
  },
});

setIo(io);

// Store references on express app
app.set("redis", redisConnection);
app.set("io", io);

// Socket.io Connection Logic — scoped rooms to prevent cross-tenant leakage
function parseTenantFromSocket(socket: any): string | null {
  try {
    const cookie = socket.handshake?.headers?.cookie || "";
    const m = cookie.match(/(?:^|;\s*)access_token=([^;]+)/);
    let token = m ? decodeURIComponent(m[1]) : null;
    if (!token) {
      const auth = socket.handshake?.auth?.token || socket.handshake?.headers?.authorization;
      if (typeof auth === "string" && auth.toLowerCase().startsWith("bearer ")) token = auth.slice(7).trim();
    }
    if (!token) return null;
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const jwt = require("jsonwebtoken");
    const payload: any = jwt.verify(token, env.JWT_SECRET);
    if (payload?.type === "access" && payload?.tenantId) return String(payload.tenantId);
    return null;
  } catch {
    return null;
  }
}

io.on("connection", (socket) => {
  logger.info(`Socket connected: ${socket.id}`);
  // Store authenticated tenant for this socket (from cookie)
  (socket as any).data = (socket as any).data || {};
  (socket as any).data.tenantId = parseTenantFromSocket(socket);

  socket.on("join_tenant", (tenantId: string) => {
    const authed = (socket as any).data?.tenantId as string | null;
    if (typeof tenantId !== "string" || !tenantId.trim()) return;
    const reqId = tenantId.trim();
    if (!authed) {
      logger.warn(`Socket ${socket.id} denied join_tenant:${reqId} — unauthenticated (no valid access_token)`);
      return;
    }
    // Verify that the socket's JWT tenant matches the requested room
    if (authed !== reqId) {
      logger.warn(`Socket ${socket.id} attempted to join tenant:${reqId} but authed as ${authed} — denied`);
      return;
    }
    socket.join(`tenant:${reqId}`);
    logger.debug(`Socket ${socket.id} joined tenant room: tenant:${reqId}`);
  });

  socket.on("join_super_admin", () => {
    // Verify SUPER_ADMIN role from token
    try {
      const cookie = (socket.handshake as any)?.headers?.cookie || "";
      const m = cookie.match(/(?:^|;\s*)access_token=([^;]+)/);
      let token = m ? decodeURIComponent(m[1]) : null;
      if (!token) {
        const auth = (socket.handshake as any)?.auth?.token || (socket.handshake as any)?.headers?.authorization;
        if (typeof auth === "string" && auth.toLowerCase().startsWith("bearer ")) token = auth.slice(7).trim();
      }
      if (token) {
        const jwt = require("jsonwebtoken");
        const payload: any = jwt.verify(token, env.JWT_SECRET);
        if (payload?.role === "SUPER_ADMIN") {
          socket.join("super_admin");
          logger.debug(`Socket ${socket.id} joined super_admin room`);
          return;
        }
      }
      logger.warn(`Socket ${socket.id} denied join_super_admin — not SUPER_ADMIN`);
    } catch {
      logger.warn(`Socket ${socket.id} failed super_admin auth`);
    }
  });

  socket.on("leave_tenant", (tenantId: string) => {
    if (typeof tenantId === "string" && tenantId.trim()) {
      socket.leave(`tenant:${tenantId.trim()}`);
    }
  });

  socket.on("join_conversation", async (conversationId: string) => {
    if (typeof conversationId !== "string" || !conversationId.trim()) return;
    const cid = conversationId.trim();
    const authedTenant = (socket as any).data?.tenantId as string | null;
    // Also allow tenant from rooms (client joined tenant)
    const rooms = Array.from((socket as any).rooms || []) as string[];
    const roomTenants = rooms.filter((r) => r.startsWith("tenant:")).map((r) => r.slice(7));
    const candidates = new Set<string>();
    if (authedTenant) candidates.add(authedTenant);
    roomTenants.forEach((r) => candidates.add(r));
    if (candidates.size === 0) {
      logger.warn(`Socket ${socket.id} join_conversation ${cid} denied — no tenant joined`);
      return;
    }
    try {
      const conv = await prisma.conversation.findFirst({
        where: { id: cid, tenantId: { in: Array.from(candidates) } },
        select: { id: true, tenantId: true },
      });
      if (!conv) {
        logger.warn(`Socket ${socket.id} join_conversation ${cid} denied — not found for tenants ${Array.from(candidates).join(",")}`);
        return;
      }
      socket.join(`conversation:${cid}`);
      logger.debug(`Socket ${socket.id} joined conversation room: ${cid} (tenant:${conv.tenantId})`);
    } catch (e) {
      logger.error(`join_conversation error ${cid}: ${e}`);
    }
  });

  socket.on("leave_conversation", (conversationId: string) => {
    socket.leave(`conversation:${conversationId}`);
    logger.debug(`Socket ${socket.id} left conversation room: ${conversationId}`);
  });

  socket.on("disconnect", () => {
    logger.info(`Socket disconnected: ${socket.id}`);
  });
});

async function backfillInventorySearchText() {
  const items = await prisma.inventory.findMany({
    select: { id: true, name: true, aliases: true, unit: true, searchText: true },
  });

  let updated = 0;
  for (const item of items) {
    const normalizedAliases = normalizeAliasList(item.name, item.aliases);
    const expected = buildInventorySearchText(item.name, normalizedAliases, item.unit);
    const aliasesChanged =
      JSON.stringify(normalizedAliases) !== JSON.stringify(item.aliases ?? []);
    if (aliasesChanged || item.searchText !== expected) {
      await prisma.inventory.update({
        where: { id: item.id },
        data: {
          aliases: normalizedAliases,
          searchText: expected,
        },
      });
      updated++;
    }
  }

  if (updated > 0) {
    logger.info(`Backfilled inventory search text / aliases for ${updated} item(s)`);
  }
}

async function initVectorExtension(): Promise<boolean> {
  try {
    const ready = await ensurePgVectorSchema((sql) => prisma.$executeRawUnsafe(sql));
    setEmbeddingDbReady(ready);
    if (ready) {
      logger.info("pgvector extension and embedding_vec column ready — embedding search enabled");
    } else {
      logger.warn("pgvector schema not ready — embedding search disabled");
    }
    return ready;
  } catch (error) {
    setEmbeddingDbReady(false);
    logger.warn(`pgvector extension unavailable — embedding search disabled: ${error}`);
    return false;
  }
}

async function main() {
  try {
    await prisma.$connect();
    await prisma.$executeRawUnsafe("CREATE EXTENSION IF NOT EXISTS pg_trgm;");
    await initVectorExtension();
    await backfillInventorySearchText();
    await ensureAutomationRules();
    await initAutomationCron();
    initSubscriptionCron();
    startInquiryBatchPoller();
    logger.info("Database connection established");

    server.listen(env.PORT, "0.0.0.0", () => {
      logger.info(`🚀 Server running on port ${env.PORT} in ${env.NODE_ENV} mode`);
    });
  } catch (error) {
    logger.error("Failed to start server: " + error);
    process.exit(1);
  }
}

// Graceful Shutdown Handler
const shutdown = async (signal: string) => {
  logger.info(`Received ${signal}. Starting graceful shutdown...`);

  server.close(async () => {
    logger.info("HTTP server closed");

    try {
      await ocrWorker.close();
      await quotationWorker.close();
      await whatsappWorker.close();
      await automationWorker.close();
      await inboundWorker.close();
      await inventoryScoreWorker.close();
      await embedProductWorker.close();
      await inquiryBatchWorker.close();
      stopInquiryBatchPoller();
      stopAllAutomationCron();
      stopSubscriptionCron();
      logger.info("BullMQ workers closed");

      await redisConnection.quit();
      logger.info("Redis connection closed");

      await prisma.$disconnect();
      logger.info("Prisma client disconnected");

      process.exit(0);
    } catch (err) {
      logger.error("Error during graceful shutdown: " + err);
      process.exit(1);
    }
  });
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

main();
