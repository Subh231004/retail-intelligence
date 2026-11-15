import { Request, Response } from "express";
import { prisma } from "../../lib/prisma";
import { hashPassword } from "../middlewares/auth";
import { provisionTenant } from "../../services/tenant-provision.service";
import { maskWhatsAppConfig, getWhatsAppConfigForTenant } from "../../services/tenant.service";
import { logger } from "../../utils/logger";
import {
  buildQuotaPayload,
  setStorageLimit,
} from "../../services/storage-quota.service";

export async function listTenants(req: Request, res: Response) {
  try {
    const tenants = await prisma.tenant.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        whatsappConfig: {
          select: {
            integratedNumber: true,
            whatsappNamespace: true,
            templateLanguage: true,
            galleryTemplate: true,
            quotationTemplate: true,
            msg91AuthKey: true,
            msg91WebhookSecret: true,
          },
        },
        subscription: {
          select: {
            status: true,
            currentPeriodEnd: true,
            plan: { select: { code: true, name: true } },
          },
        },
        _count: { select: { users: true, customers: true, enquiries: true } },
      },
    });

    return res.json({
      items: tenants.map((t) => {
        const quota = buildQuotaPayload(t.storageUsedBytes, t.storageLimitBytes);
        return {
        id: t.id,
        name: t.name,
        slug: t.slug,
        isActive: t.isActive,
        whatsappNotConfigured: t.whatsappNotConfigured,
        createdAt: t.createdAt.toISOString(),
        userCount: t._count.users,
        customerCount: t._count.customers,
        enquiryCount: t._count.enquiries,
        ...quota,
        subscription: t.subscription
          ? {
              status: t.subscription.status,
              planCode: t.subscription.plan?.code ?? null,
              planName: t.subscription.plan?.name ?? null,
              currentPeriodEnd: t.subscription.currentPeriodEnd?.toISOString() ?? null,
            }
          : null,
        whatsapp: maskWhatsAppConfig(
          t.whatsappConfig
            ? {
                tenantId: t.id,
                msg91AuthKey: t.whatsappConfig.msg91AuthKey,
                msg91WebhookSecret: t.whatsappConfig.msg91WebhookSecret,
                integratedNumber: t.whatsappConfig.integratedNumber,
                whatsappNamespace: t.whatsappConfig.whatsappNamespace,
                templateLanguage: t.whatsappConfig.templateLanguage,
                galleryTemplate: t.whatsappConfig.galleryTemplate,
                quotationTemplate: t.whatsappConfig.quotationTemplate,
              }
            : null
        ),
      };
      }),
    });
  } catch (error) {
    logger.error("listTenants: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function createTenant(req: Request, res: Response) {
  const {
    name,
    slug,
    adminName,
    adminEmail,
    adminPassword,
    whatsapp,
  } = req.body ?? {};

  if (!name || !adminName || !adminEmail || !adminPassword) {
    return res.status(400).json({
      detail: "name, adminName, adminEmail, and adminPassword are required",
    });
  }

  try {
    const tenant = await provisionTenant({
      name,
      slug: slug || name,
      adminName,
      adminEmail,
      adminPassword,
      whatsapp,
    });

    return res.status(201).json({
      id: tenant.id,
      name: tenant.name,
      slug: tenant.slug,
      isActive: tenant.isActive,
      createdAt: tenant.createdAt.toISOString(),
    });
  } catch (error: any) {
    const message = error?.message || "Failed to create tenant";
    return res.status(400).json({ detail: message });
  }
}

export async function getTenant(req: Request, res: Response) {
  const { id } = req.params;
  try {
    const tenant = await prisma.tenant.findUnique({
      where: { id },
      include: {
        whatsappConfig: true,
        _count: { select: { users: true, customers: true, enquiries: true } },
      },
    });
    if (!tenant) {
      return res.status(404).json({ detail: "Tenant not found" });
    }

    const wa = tenant.whatsappConfig
      ? maskWhatsAppConfig({
          tenantId: tenant.id,
          msg91AuthKey: tenant.whatsappConfig.msg91AuthKey,
          msg91WebhookSecret: tenant.whatsappConfig.msg91WebhookSecret,
          integratedNumber: tenant.whatsappConfig.integratedNumber,
          whatsappNamespace: tenant.whatsappConfig.whatsappNamespace,
          templateLanguage: tenant.whatsappConfig.templateLanguage,
          galleryTemplate: tenant.whatsappConfig.galleryTemplate,
          quotationTemplate: tenant.whatsappConfig.quotationTemplate,
        })
      : null;

    return res.json({
      id: tenant.id,
      name: tenant.name,
      slug: tenant.slug,
      isActive: tenant.isActive,
      createdAt: tenant.createdAt.toISOString(),
      updatedAt: tenant.updatedAt.toISOString(),
      userCount: tenant._count.users,
      customerCount: tenant._count.customers,
      enquiryCount: tenant._count.enquiries,
      ...buildQuotaPayload(tenant.storageUsedBytes, tenant.storageLimitBytes),
      whatsapp: wa,
    });
  } catch (error) {
    logger.error(`getTenant ${id}: ` + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function updateTenant(req: Request, res: Response) {
  const { id } = req.params;
  const { name, isActive, storageLimitBytes } = req.body ?? {};

  try {
    const tenant = await prisma.tenant.findUnique({ where: { id } });
    if (!tenant) {
      return res.status(404).json({ detail: "Tenant not found" });
    }

    if (storageLimitBytes !== undefined) {
      const limitNum = Number(storageLimitBytes);
      if (!Number.isFinite(limitNum) || limitNum <= 0) {
        return res.status(400).json({ detail: "storageLimitBytes must be a positive number" });
      }
      await setStorageLimit(id, limitNum);
    }

    const updated = await prisma.tenant.update({
      where: { id },
      data: {
        ...(name !== undefined ? { name: String(name).trim() } : {}),
        ...(isActive !== undefined ? { isActive: Boolean(isActive) } : {}),
      },
    });

    return res.json({
      id: updated.id,
      name: updated.name,
      slug: updated.slug,
      isActive: updated.isActive,
      updatedAt: updated.updatedAt.toISOString(),
      ...buildQuotaPayload(updated.storageUsedBytes, updated.storageLimitBytes),
    });
  } catch (error: any) {
    if (error?.message?.includes("storageLimitBytes")) {
      return res.status(400).json({ detail: error.message });
    }
    logger.error(`updateTenant ${id}: ` + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function upsertTenantWhatsApp(req: Request, res: Response) {
  const { id } = req.params;
  const {
    msg91AuthKey,
    msg91WebhookSecret,
    integratedNumber,
    whatsappNamespace,
    templateLanguage,
    galleryTemplate,
    quotationTemplate,
  } = req.body ?? {};

  if (!integratedNumber) {
    return res.status(400).json({ detail: "integratedNumber is required" });
  }

  try {
    const tenant = await prisma.tenant.findUnique({ where: { id } });
    if (!tenant) {
      return res.status(404).json({ detail: "Tenant not found" });
    }

    const conflict = await prisma.tenantWhatsAppConfig.findFirst({
      where: {
        integratedNumber,
        NOT: { tenantId: id },
      },
    });
    if (conflict) {
      return res.status(400).json({ detail: "Integrated number already in use" });
    }

    const existing = await prisma.tenantWhatsAppConfig.findUnique({ where: { tenantId: id } });
    const data = {
      integratedNumber,
      whatsappNamespace: whatsappNamespace ?? null,
      templateLanguage: templateLanguage ?? "en",
      galleryTemplate: galleryTemplate ?? "image_gallery",
      quotationTemplate: quotationTemplate ?? null,
      ...(msg91AuthKey ? { msg91AuthKey } : {}),
      ...(msg91WebhookSecret ? { msg91WebhookSecret } : {}),
    };

    if (existing) {
      if (!msg91AuthKey) delete (data as any).msg91AuthKey;
      if (!msg91WebhookSecret) delete (data as any).msg91WebhookSecret;
      await prisma.tenantWhatsAppConfig.update({
        where: { tenantId: id },
        data,
      });
    } else {
      if (!msg91AuthKey || !msg91WebhookSecret) {
        return res.status(400).json({
          detail: "msg91AuthKey and msg91WebhookSecret required for new config",
        });
      }
      await prisma.tenantWhatsAppConfig.create({
        data: {
          tenantId: id,
          msg91AuthKey,
          msg91WebhookSecret,
          ...data,
        },
      });
    }

    await prisma.tenant.update({
      where: { id },
      data: { whatsappNotConfigured: false },
    });

    const config = await getWhatsAppConfigForTenant(id);
    return res.json({ whatsapp: maskWhatsAppConfig(config) });
  } catch (error) {
    logger.error(`upsertTenantWhatsApp ${id}: ` + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function listTenantUsers(req: Request, res: Response) {
  const { id } = req.params;
  try {
    const users = await prisma.user.findMany({
      where: { tenantId: id },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        createdAt: true,
      },
    });
    return res.json({
      items: users.map((u) => ({
        ...u,
        createdAt: u.createdAt.toISOString(),
      })),
    });
  } catch (error) {
    logger.error(`listTenantUsers ${id}: ` + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function createTenantUser(req: Request, res: Response) {
  const { id } = req.params;
  const { name, email, password, role } = req.body ?? {};

  if (!name || !email || !password) {
    return res.status(400).json({ detail: "name, email, and password are required" });
  }
  if (role === "SUPER_ADMIN") {
    return res.status(400).json({ detail: "Cannot create SUPER_ADMIN via tenant API" });
  }

  try {
    const tenant = await prisma.tenant.findUnique({ where: { id } });
    if (!tenant) {
      return res.status(404).json({ detail: "Tenant not found" });
    }

    const passwordHash = await hashPassword(password);
    const user = await prisma.user.create({
      data: {
        tenantId: id,
        name: name.trim(),
        email: email.toLowerCase(),
        passwordHash,
        role: role === "ADMIN" ? "ADMIN" : "STAFF",
        isActive: true,
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        createdAt: true,
      },
    });

    return res.status(201).json({
      ...user,
      createdAt: user.createdAt.toISOString(),
    });
  } catch (error: any) {
    if (error?.code === "P2002") {
      return res.status(400).json({ detail: "Email already in use" });
    }
    logger.error(`createTenantUser ${id}: ` + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function updateTenantUser(req: Request, res: Response) {
  const { id, userId } = req.params;
  const { name, role, isActive } = req.body ?? {};

  try {
    const user = await prisma.user.findFirst({ where: { id: userId, tenantId: id } });
    if (!user) {
      return res.status(404).json({ detail: "User not found" });
    }

    const updated = await prisma.user.update({
      where: { id: userId },
      data: {
        ...(name !== undefined ? { name: String(name).trim() } : {}),
        ...(role !== undefined && role !== "SUPER_ADMIN"
          ? { role: role === "ADMIN" ? "ADMIN" : "STAFF" }
          : {}),
        ...(isActive !== undefined ? { isActive: Boolean(isActive) } : {}),
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        createdAt: true,
      },
    });

    return res.json({
      ...updated,
      createdAt: updated.createdAt.toISOString(),
    });
  } catch (error) {
    logger.error(`updateTenantUser ${id}/${userId}: ` + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function resetTenantUserPassword(req: Request, res: Response) {
  const { id, userId } = req.params;
  const { password } = req.body ?? {};

  if (!password || String(password).length < 8) {
    return res.status(400).json({ detail: "Password must be at least 8 characters" });
  }

  try {
    const user = await prisma.user.findFirst({ where: { id: userId, tenantId: id } });
    if (!user) {
      return res.status(404).json({ detail: "User not found" });
    }

    const passwordHash = await hashPassword(password);
    await prisma.user.update({
      where: { id: userId },
      data: { passwordHash },
    });

    return res.json({ ok: true });
  } catch (error) {
    logger.error(`resetTenantUserPassword ${id}/${userId}: ` + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function getTenantStats(req: Request, res: Response) {
  const { id } = req.params;
  try {
    const tenant = await prisma.tenant.findUnique({ where: { id } });
    if (!tenant) {
      return res.status(404).json({ detail: "Tenant not found" });
    }

    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    const [users, customers, enquiries, messages7d] = await Promise.all([
      prisma.user.count({ where: { tenantId: id } }),
      prisma.customer.count({ where: { tenantId: id } }),
      prisma.enquiry.count({ where: { tenantId: id } }),
      prisma.whatsappMessage.count({
        where: { tenantId: id, createdAt: { gte: since } },
      }),
    ]);

    return res.json({ users, customers, enquiries, messages7d });
  } catch (error) {
    logger.error(`getTenantStats ${id}: ` + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}
