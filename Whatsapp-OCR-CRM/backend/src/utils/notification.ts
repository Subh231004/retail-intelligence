import { prisma } from "../lib/prisma";
import { Server } from "socket.io";
import { logger } from "./logger";
import { resolveDefaultTenantId } from "../services/tenant.service";

let ioInstance: Server | null = null;

export function setIo(io: Server) {
  ioInstance = io;
}

export function getIo(): Server | null {
  return ioInstance;
}

export async function createSystemNotification(
  title: string,
  message: string,
  type: string = "low_stock",
  tenantId?: string,
  scope: "TENANT" | "SUPER_ADMIN" = "TENANT"
) {
  try {
    const resolvedTenantId =
      scope === "TENANT" ? tenantId || (await resolveDefaultTenantId()) : null;
    const notification = await prisma.notification.create({
      data: {
        tenantId: resolvedTenantId,
        scope,
        title,
        message,
        type,
      },
    });

    if (ioInstance) {
      if (scope === "SUPER_ADMIN") {
        ioInstance.to("super_admin").emit("notification", notification);
        logger.info(`Broadcasted SUPER_ADMIN notification to super_admin room: ${title}`);
      } else if (resolvedTenantId) {
        ioInstance.to(`tenant:${resolvedTenantId}`).emit("notification", notification);
        logger.info(`Broadcasted TENANT notification to tenant:${resolvedTenantId}: ${title}`);
      } else {
        // fallback — should not happen for SUPER_ADMIN (tenant null) but keep for safety
        ioInstance.emit("notification", notification);
        logger.info(`Broadcasted notification over socket (fallback): ${title}`);
      }
    }

    return notification;
  } catch (error) {
    logger.error("Error creating system notification: " + error);
    return null;
  }
}

export async function createSuperAdminNotification(
  title: string,
  message: string,
  type: string = "subscription"
) {
  return createSystemNotification(title, message, type, undefined, "SUPER_ADMIN");
}