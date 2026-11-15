import { Request, Response } from "express";
import crypto from "crypto";
import { prisma } from "../lib/prisma";
import { env } from "../config/env";
import { runWithTenantAsync } from "../lib/tenant-context";
import { checkStockForEnquiryItems } from "../services/stock-check.service";
import { extractAndMatchProducts } from "../services/matching.service";
import { KioskRequest } from "./kiosk-auth";

function generateKioskToken() {
  return `ksk_${crypto.randomBytes(24).toString("hex")}`;
}
function generateActivationCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

// Superadmin creates/enables kiosk device for a tenant (one-time)
export async function createKioskDevice(req: Request, res: Response) {
  if (!env.KIOSK_ENABLED) return res.status(404).json({ detail: "Kiosk not enabled" });
  const { tenantId, deviceName } = req.body ?? {};
  if (!tenantId) return res.status(400).json({ detail: "tenantId required" });
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  if (!tenant) return res.status(404).json({ detail: "Tenant not found" });
  const token = generateKioskToken();
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  const device = await prisma.kioskDevice.create({
    data: { tenantId, token, deviceName: deviceName || "Store Tablet", expiresAt },
  });
  return res.status(201).json({ id: device.id, token: device.token, expiresAt: device.expiresAt, tenantId });
}

// Tenant admin generates 6-digit activation code (self-serve, 5 min)
export async function generateActivationCodeHandler(req: Request, res: Response) {
  if (!env.KIOSK_ENABLED) return res.status(404).json({ detail: "Kiosk not enabled" });
  const tenantId = (req as any).tenantId as string;
  if (!tenantId) return res.status(401).json({ detail: "Not authenticated" });
  const code = generateActivationCode();
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
  // Invalidate previous unused codes for this tenant
  await prisma.kioskActivationCode.updateMany({
    where: { tenantId, used: false },
    data: { used: true },
  });
  const rec = await prisma.kioskActivationCode.create({ data: { tenantId, code, expiresAt } });
  return res.json({ code: rec.code, expiresAt: rec.expiresAt });
}

// Public: tablet enters 6-digit code -> receives kioskToken (30d)
export async function activateKiosk(req: Request, res: Response) {
  if (!env.KIOSK_ENABLED) return res.status(404).json({ detail: "Kiosk not enabled" });
  const { code } = req.body ?? {};
  if (!code) return res.status(400).json({ detail: "code required" });
  const rec = await prisma.kioskActivationCode.findUnique({ where: { code: String(code).trim() } });
  if (!rec || rec.used || rec.expiresAt.getTime() < Date.now()) {
    return res.status(400).json({ detail: "Invalid or expired code" });
  }
  await prisma.kioskActivationCode.update({ where: { id: rec.id }, data: { used: true } });
  // Create or reuse device for this tenant
  const token = generateKioskToken();
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  const device = await prisma.kioskDevice.create({
    data: { tenantId: rec.tenantId, token, expiresAt, deviceName: "Store Tablet" },
  });
  return res.json({ token: device.token, expiresAt: device.expiresAt, tenantId: device.tenantId });
}

// Kiosk chat — tenant-isolated, reuses matching + stock-check (no reserve)
export async function kioskChat(req: Request, res: Response) {
  if (!env.KIOSK_ENABLED) return res.status(404).json({ detail: "Kiosk not enabled" });
  const kioskReq = req as KioskRequest;
  const tenantId = kioskReq.kioskTenantId!;
  const { content, type } = req.body ?? {};
  const text = String(content || "").trim();
  if (!text) return res.status(400).json({ detail: "content required" });
  // type is always text for kiosk (no image yet)
  return runWithTenantAsync(tenantId, async () => {
    // 1. Extract & match products (same as matching.service)
    const matched = await extractAndMatchProducts(text);
    // 2. Stock check per item (tenant-filtered)
    const itemsForStock = matched
      .filter((m) => m.inventoryId)
      .map((m) => ({ inventoryId: m.inventoryId!, qty: m.qty, productName: m.matchedName || m.product }));
    const stockResults = itemsForStock.length
      ? await checkStockForEnquiryItems(tenantId, itemsForStock)
      : [];
    const stockMap = new Map(stockResults.map((r) => [r.inventoryId, r]));
    const enriched = matched.map((m) => {
      const sc = m.inventoryId ? stockMap.get(m.inventoryId) : null;
      return {
        product: m.product,
        matchedName: m.matchedName,
        qty: m.qty,
        unit: m.unit,
        rate: m.rate,
        confidence: m.confidence,
        inventoryId: m.inventoryId,
        stock: sc
          ? {
              availableQty: sc.availableQty,
              requestedQty: sc.requestedQty,
              fulfilledQty: sc.fulfilledQty,
              canFulfill: sc.canFulfill,
              isOutOfStock: sc.isOutOfStock,
              useStock: sc.useStock,
            }
          : null,
      };
    });
    // 3. Build reply (simple price/details)
    let reply = "";
    if (enriched.length === 0) {
      reply = "I couldn't find those products in our catalog. Could you rephrase? e.g., 'Need 5 ream A4 paper'";
    } else {
      const lines = enriched.map((e) => {
        const price = e.rate != null ? `₹${e.rate}${e.unit ? `/${e.unit}` : ""}` : "price on request";
        const stock = e.stock?.useStock
          ? e.stock.isOutOfStock
            ? " — Out of Stock"
            : !e.stock.canFulfill
              ? ` — Only ${e.stock.availableQty} available (you asked ${e.stock.requestedQty})`
              : " — In Stock"
          : "";
        return `• ${e.matchedName || e.product} — ${e.qty} ${e.unit || "pcs"} — ${price}${stock}`;
      });
      reply = `Found ${enriched.length} item(s):\n${lines.join("\n")}\n\nReply with quantities to get a quotation.`;
    }
    return res.json({ reply, items: enriched, tenantId });
  });
}

// Kiosk inventory search — tenant-filtered
export async function kioskInventorySearch(req: Request, res: Response) {
  if (!env.KIOSK_ENABLED) return res.status(404).json({ detail: "Kiosk not enabled" });
  const tenantId = (req as KioskRequest).kioskTenantId!;
  const q = String(req.query.q || "").trim();
  if (!q || q.length < 2) return res.json({ items: [] });
  return runWithTenantAsync(tenantId, async () => {
    const items = await prisma.inventory.findMany({
      where: {
        tenantId,
        OR: [
          { name: { contains: q, mode: "insensitive" } },
          { aliases: { has: q.toLowerCase() } },
          { searchText: { contains: q.toLowerCase() } },
        ],
      },
      take: 10,
      select: { id: true, name: true, unit: true, currentRate: true, aliases: true, totalIn: true, reserved: true, useStock: true, publiclyAvailable: true },
    });
    return res.json({ items });
  });
}
