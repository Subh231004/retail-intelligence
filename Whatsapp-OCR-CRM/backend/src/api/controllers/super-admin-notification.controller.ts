import { Request, Response } from "express";
import { prisma } from "../../lib/prisma";
import { logger } from "../../utils/logger";

export async function listSuperAdminNotifications(req: Request, res: Response) {
  try {
    const items = await prisma.notification.findMany({
      where: { scope: "SUPER_ADMIN" },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    return res.json({ items });
  } catch (error) {
    logger.error("Error listing superadmin notifications: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function markSuperAdminNotificationAsRead(req: Request, res: Response) {
  const { id } = req.params;
  try {
    const existing = await prisma.notification.findFirst({
      where: { id, scope: "SUPER_ADMIN" },
    });
    if (!existing) {
      return res.status(404).json({ detail: "Notification not found" });
    }
    const updated = await prisma.notification.update({
      where: { id },
      data: { read: true },
    });
    return res.json(updated);
  } catch (error) {
    logger.error("Error marking notification as read: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function readAllSuperAdminNotifications(req: Request, res: Response) {
  try {
    await prisma.notification.updateMany({
      where: { read: false, scope: "SUPER_ADMIN" },
      data: { read: true },
    });
    return res.json({ ok: true });
  } catch (error) {
    logger.error("Error marking all notifications as read: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}