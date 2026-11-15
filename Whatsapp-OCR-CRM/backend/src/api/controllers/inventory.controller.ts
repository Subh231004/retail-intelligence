import { Request, Response } from "express";
import { prisma } from "../../lib/prisma";
import {
  searchInventory,
  syncInventorySearchText,
  deleteInventoryItem,
  clearAllInventory,
} from "../../services/inventory.service";
import { invalidateAllMatchCache } from "../../services/match-cache.service";
import { triggerPriceDrop } from "../../services/automation.service";
import {
  applyStockCountersOnInventory,
  isManageStockEnabled,
  parseStockCountersInput,
} from "../../services/stock-management.service";
import { logActivity } from "../../utils/activity";
import { logger } from "../../utils/logger";
import { buildInventorySearchText, formatProductName, normalizeAliasList } from "../../utils/product-normalize";
import { queueProductEmbedding } from "../../jobs/embed-product.job";
import { embedQueryCached, embeddingDbReady } from "../../services/embedding.service";
import { findClosestVectorMatch } from "../../repositories/embedding.repository";
import { meetsEmbeddingThreshold } from "../../config/matching";

export async function listInventory(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const q = (req.query.q as string || "").toLowerCase();

  try {
    const items = await prisma.inventory.findMany({
      where: { tenantId },
      orderBy: { name: "asc" },
      include: {
        unitRates: true,
      },
    });

    let filtered = items;
    if (q) {
      filtered = items.filter(
        (i) =>
          i.name.toLowerCase().includes(q) ||
          i.aliases.some((a) => a.toLowerCase().includes(q))
      );
    }

    return res.json({ items: filtered });
  } catch (error) {
    logger.error("Error listing inventory: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function search(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const q = req.query.q as string || "";

  try {
    const results = await searchInventory(q, 10, tenantId);
    return res.json({ items: results });
  } catch (error) {
    logger.error("Error searching inventory: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function vectorSearch(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const q = (req.query.q as string || "").trim();

  if (!q) {
    return res.status(400).json({ detail: "Query parameter q is required" });
  }

  if (!embeddingDbReady) {
    return res.status(503).json({ detail: "Vector search unavailable (pgvector not enabled)" });
  }

  try {
    const { vector } = await embedQueryCached(q);
    if (!vector) {
      return res.status(503).json({ detail: "Embedding generation failed or disabled" });
    }

    const matches = await findClosestVectorMatch(vector, 5, tenantId);
    const enriched = await Promise.all(
      matches.map(async (match) => {
        const inv = await prisma.inventory.findFirst({
          where: { id: match.inventoryId, tenantId },
          select: { id: true, name: true, unit: true, currentRate: true, aliases: true },
        });
        return {
          ...match,
          inventory: inv,
          aboveThreshold: inv ? meetsEmbeddingThreshold(match.similarity) : false,
        };
      })
    );

    return res.json({ query: q, matches: enriched.filter((m) => m.inventory) });
  } catch (error) {
    logger.error("Vector search error: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function createItem(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const { name: rawName, aliases, currentRate, unit, category, unitRates, useStock, publiclyAvailable } = req.body;
  const name = formatProductName(String(rawName || ""));

  try {
    if (!name) {
      return res.status(400).json({ detail: "Product name is required" });
    }

    let stockCounters;
    try {
      stockCounters = parseStockCountersInput(req.body ?? {});
    } catch (err: any) {
      return res.status(400).json({ detail: err?.message || "Invalid stock fields" });
    }

    const existing = await prisma.inventory.findFirst({
      where: { tenantId, name: { equals: name, mode: "insensitive" } },
    });
    if (existing) {
      return res.status(400).json({ detail: "Product name already exists" });
    }

    const resolvedUnitRates =
      unitRates && Array.isArray(unitRates) && unitRates.length > 0
        ? unitRates.map((ur: any) => ({ unit: String(ur.unit).trim(), rate: parseFloat(ur.rate) }))
        : unit && currentRate !== undefined && currentRate !== null
          ? [{ unit: String(unit).trim(), rate: parseFloat(currentRate) }]
          : [];

    const baseUnit = resolvedUnitRates.length > 0 ? resolvedUnitRates[0].unit : unit || null;
    const baseRate =
      resolvedUnitRates.length > 0
        ? resolvedUnitRates[0].rate
        : currentRate !== undefined && currentRate !== null
          ? parseFloat(currentRate)
          : null;

    const finalAliases = normalizeAliasList(name, Array.isArray(aliases) ? aliases : []);
    const manageStock = await isManageStockEnabled(tenantId);

    const item = await prisma.inventory.create({
      data: {
        tenantId,
        name,
        aliases: finalAliases,
        searchText: buildInventorySearchText(name, finalAliases, baseUnit),
        currentRate: baseRate,
        unit: baseUnit,
        category: category || null,
        stock: 0,
        lowStockThreshold: 10,
        totalIn: manageStock ? stockCounters.totalIn ?? 0 : 0,
        reserved: manageStock ? stockCounters.reserved ?? 0 : 0,
        totalOut: manageStock ? stockCounters.totalOut ?? 0 : 0,
        useStock: Boolean(useStock),
        publiclyAvailable: Boolean(publiclyAvailable),
        unitRates: {
          create: resolvedUnitRates,
        },
      },
      include: {
        unitRates: true,
      },
    });

    if (baseRate !== null) {
      await prisma.rateHistory.create({
        data: {
          inventoryId: item.id,
          rate: baseRate,
          changedBy: req.user!.name,
        },
      });
    }

    await queueProductEmbedding({
      inventoryId: item.id,
      name,
      aliases: finalAliases,
      generateAliases: true,
    });

    await invalidateAllMatchCache();
    await logActivity(req.user!.id, "create", "inventory", item.id);
    return res.json(item);
  } catch (error) {
    logger.error("Error creating inventory item: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function updateItem(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const { id } = req.params;
  const { name, aliases, unit, category, currentRate, unitRates, useStock, publiclyAvailable } = req.body;

  try {
    let stockCounters;
    try {
      stockCounters = parseStockCountersInput(req.body ?? {});
    } catch (err: any) {
      return res.status(400).json({ detail: err?.message || "Invalid stock fields" });
    }

    const inv = await prisma.inventory.findFirst({ where: { id, tenantId }, include: { unitRates: true } });
    if (!inv) {
      return res.status(404).json({ detail: "Inventory item not found" });
    }

    const data: any = {};
    if (name !== undefined) data.name = formatProductName(name);
    if (aliases !== undefined) {
      data.aliases = normalizeAliasList(name ?? inv.name, aliases);
    }
    if (category !== undefined) data.category = category;
    if (useStock !== undefined) data.useStock = Boolean(useStock);
    if (publiclyAvailable !== undefined) data.publiclyAvailable = Boolean(publiclyAvailable);

    const resolvedUnitRates =
      unitRates && Array.isArray(unitRates)
        ? unitRates.map((ur: any) => ({ unit: String(ur.unit).trim(), rate: parseFloat(ur.rate) }))
        : null;

    if (resolvedUnitRates) {
      await prisma.inventoryUnitRate.deleteMany({ where: { inventoryId: id } });
      data.unitRates = {
        create: resolvedUnitRates,
      };
      if (resolvedUnitRates.length > 0) {
        data.unit = resolvedUnitRates[0].unit;
        data.currentRate = resolvedUnitRates[0].rate;
      } else {
        data.unit = null;
        data.currentRate = null;
      }
    } else {
      if (unit !== undefined) data.unit = unit;
      if (currentRate !== undefined) data.currentRate = currentRate !== null ? parseFloat(currentRate) : null;
    }

    const oldRate = inv.currentRate || 0;

    const updated = await prisma.inventory.update({
      where: { id },
      data,
      include: {
        unitRates: true,
      },
    });

    await applyStockCountersOnInventory(tenantId, id, stockCounters);

    const nextName = data.name ?? inv.name;
    const nextAliases = data.aliases ?? inv.aliases;
    const nextUnit = data.unit !== undefined ? data.unit : inv.unit;
    await syncInventorySearchText(id, nextName, nextAliases, nextUnit);

    const newRate = updated.currentRate;
    if (newRate !== null && newRate !== oldRate) {
      await prisma.rateHistory.create({
        data: {
          inventoryId: id,
          rate: newRate,
          changedBy: req.user!.name,
        },
      });
      if (newRate < oldRate) {
        await triggerPriceDrop(id, oldRate, newRate);
      }
    }

    if (name !== undefined || aliases !== undefined) {
      await queueProductEmbedding({
        inventoryId: id,
        name: nextName,
        aliases: nextAliases,
        generateAliases: false,
      });
    }

    await invalidateAllMatchCache();
    await logActivity(req.user!.id, "update", "inventory", id);
    const refreshed = await prisma.inventory.findFirst({
      where: { id, tenantId },
      include: { unitRates: true },
    });
    return res.json(refreshed ?? updated);
  } catch (error) {
    logger.error(`Error updating inventory item ${id}: ` + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function updateRate(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const { id } = req.params;
  const { rate } = req.body;

  if (rate === undefined || rate === null) {
    return res.status(400).json({ detail: "Rate is required" });
  }

  try {
    const inv = await prisma.inventory.findFirst({ where: { id, tenantId } });
    if (!inv) {
      return res.status(404).json({ detail: "Inventory product not found" });
    }

    const oldRate = inv.currentRate || 0;
    const newRate = parseFloat(rate);

    await prisma.inventory.update({
      where: { id },
      data: {
        currentRate: newRate,
      },
    });

    await prisma.rateHistory.create({
      data: {
        inventoryId: id,
        rate: newRate,
        changedBy: req.user!.name,
      },
    });

    if (oldRate && newRate < oldRate) {
      await triggerPriceDrop(id, oldRate, newRate);
    }

    await logActivity(req.user!.id, "update_rate", "inventory", id);
    await invalidateAllMatchCache();
    return res.json({ ok: true, currentRate: newRate });
  } catch (error) {
    logger.error(`Error updating rate for ${id}: ` + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function deleteItem(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const { id } = req.params;

  try {
    const inv = await prisma.inventory.findFirst({ where: { id, tenantId } });
    if (!inv) {
      return res.status(404).json({ detail: "Inventory item not found" });
    }

    await deleteInventoryItem(id);
    await invalidateAllMatchCache();
    await logActivity(req.user!.id, "delete", "inventory", id);
    return res.json({ ok: true });
  } catch (error) {
    logger.error(`Error deleting inventory item ${id}: ` + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function clearInventory(req: Request, res: Response) {
  const tenantId = req.tenantId!;

  try {
    const deleted = await clearAllInventory(tenantId);
    await invalidateAllMatchCache();
    await logActivity(req.user!.id, "clear", "inventory", "all");
    return res.json({ ok: true, deleted });
  } catch (error) {
    logger.error("Error clearing inventory: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function rateHistory(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const { id } = req.params;

  try {
    const inv = await prisma.inventory.findFirst({ where: { id, tenantId } });
    if (!inv) {
      return res.status(404).json({ detail: "Inventory item not found" });
    }

    const items = await prisma.rateHistory.findMany({
      where: { inventoryId: id },
      orderBy: { recordedAt: "desc" },
      take: 200,
    });
    return res.json({ items });
  } catch (error) {
    logger.error(`Error retrieving rate history for ${id}: ` + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}
