import { Request, Response } from "express";
import { prisma } from "../../lib/prisma";
import { logger } from "../../utils/logger";

export async function listNotifications(req: Request, res: Response) {
  const tenantId = req.tenantId!;

  try {
    const items = await prisma.notification.findMany({
      where: { tenantId, scope: "TENANT" },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    return res.json({ items });
  } catch (error) {
    logger.error("Error listing notifications: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function markAsRead(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const { id } = req.params;
  try {
    const existing = await prisma.notification.findFirst({ where: { id, tenantId } });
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

export async function readAll(req: Request, res: Response) {
  const tenantId = req.tenantId!;

  try {
    await prisma.notification.updateMany({
      where: { read: false, tenantId },
      data: { read: true },
    });
    return res.json({ ok: true });
  } catch (error) {
    logger.error("Error marking all notifications as read: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}
