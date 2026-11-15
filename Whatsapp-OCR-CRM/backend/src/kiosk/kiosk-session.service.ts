import { prisma } from "../lib/prisma";
import { redisConnection } from "../lib/redis";
import { logger } from "../utils/logger";

const SESSION_TTL = 30 * 60; // 30 minutes in seconds
const SESSION_KEY_PREFIX = "kiosk:session:";

export interface SessionMessage {
  role: "user" | "assistant";
  content: string;
  items?: Array<{
    productName: string;
    qty: number;
    unit?: string;
    rate?: number;
    inventoryId?: string;
  }>;
  timestamp: string;
}

export interface KioskSessionData {
  id: string;
  tenantId: string;
  kioskDeviceId: string | null;
  sessionId: string;
  startedAt: Date;
  endedAt: Date | null;
}

export class KioskSessionService {
  private readonly SESSION_KEY_PREFIX = "kiosk:session:";

  private getRedisKey(sessionId: string): string {
    return `${this.SESSION_KEY_PREFIX}${sessionId}:messages`;
  }

  async createSession(tenantId: string, kioskDeviceId?: string | null): Promise<string> {
    const sessionId = `ks_${Date.now()}_${Math.random().toString(36).substring(2, 10)}`;
    
    await prisma.kioskSession.create({
      data: {
        sessionId,
        tenantId,
        ...(kioskDeviceId ? { kioskDeviceId } : {}),
        startedAt: new Date(),
      } as any,
    });

    logger.info(`Created kiosk session ${sessionId} for tenant ${tenantId}`);
    return sessionId;
  }

  async getSession(sessionId: string): Promise<{
    session: { id: string; tenantId: string; kioskDeviceId: string | null; sessionId: string; startedAt: Date; endedAt: Date | null } | null;
    messages: SessionMessage[];
  } | null> {
    const session = await prisma.kioskSession.findUnique({
      where: { sessionId },
    });

    if (!session) return null;

    const messages = await this.getHistory(sessionId);

    return {
      session: {
        id: session.id,
        tenantId: session.tenantId,
        kioskDeviceId: (session as any).kioskDeviceId ?? null,
        sessionId: session.sessionId,
        startedAt: session.startedAt,
        endedAt: session.endedAt,
      },
      messages,
    };
  }

  async addMessage(sessionId: string, role: "user" | "assistant", content: string, items?: Array<{
    productName: string;
    qty: number;
    unit?: string;
    rate?: number;
    inventoryId?: string;
  }>): Promise<void> {
    const session = await prisma.kioskSession.findUnique({
      where: { sessionId },
    });

    if (!session) {
      throw new Error("Session not found");
    }

    if (session.endedAt) {
      throw new Error("Session has ended");
    }

    const message: SessionMessage = {
      role,
      content,
      items,
      timestamp: new Date().toISOString(),
    };

    const redisKey = this.getRedisKey(sessionId);
    await redisConnection.rpush(redisKey, JSON.stringify(message));
    await redisConnection.expire(this.getRedisKey(sessionId), 30 * 60); // 30 min sliding TTL

    logger.debug(`Added message to session ${sessionId}: ${role}`);
  }

  async getHistory(sessionId: string): Promise<Array<SessionMessage>> {
    const redisKey = this.getRedisKey(sessionId);
    const messages = await redisConnection.lrange(redisKey, 0, -1);
    return messages.map((msg: string) => JSON.parse(msg as any) as SessionMessage);
  }

  async endSession(sessionId: string): Promise<{ ended: true }> {
    const session = await prisma.kioskSession.findUnique({
      where: { sessionId },
    });

    if (!session) {
      throw new Error("Session not found");
    }

    if (session.endedAt) {
      return { ended: true };
    }

    await prisma.kioskSession.update({
      where: { sessionId },
      data: { endedAt: new Date() },
    });

    // Clear Redis messages
    await redisConnection.del(this.getRedisKey(sessionId));

    logger.info(`Ended kiosk session ${sessionId}`);
    return { ended: true };
  }
}

export const kioskSessionService = new KioskSessionService();
