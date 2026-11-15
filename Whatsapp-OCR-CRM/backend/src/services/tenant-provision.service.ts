import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { hashPassword } from "../api/middlewares/auth";
import {
  AUTOMATION_RULE_TYPES,
  DEFAULT_AUTOMATION_RULES,
  AutomationRuleType,
} from "../config/automation-rules";
import { logger } from "../utils/logger";
import { ensureTenantSubscription } from "./subscription-access.service";

export interface CreateTenantInput {
  name: string;
  slug: string;
  adminName: string;
  adminEmail: string;
  adminPassword: string;
  companyPhone?: string;
  whatsapp?: {
    msg91AuthKey: string;
    msg91WebhookSecret: string;
    integratedNumber: string;
    whatsappNamespace?: string | null;
    templateLanguage?: string;
    galleryTemplate?: string;
  };
  skipWhatsapp?: boolean;
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export async function provisionTenant(input: CreateTenantInput) {
  const slug = slugify(input.slug || input.name);
  if (!slug) {
    throw new Error("Invalid tenant slug");
  }

  const existingSlug = await prisma.tenant.findUnique({ where: { slug } });
  if (existingSlug) {
    throw new Error("Tenant slug already exists");
  }

  const existingUser = await prisma.user.findUnique({
    where: { email: input.adminEmail.toLowerCase() },
  });
  if (existingUser) {
    throw new Error("Admin email already in use");
  }

  if (input.whatsapp) {
    const existingWa = await prisma.tenantWhatsAppConfig.findFirst({
      where: { integratedNumber: input.whatsapp.integratedNumber },
    });
    if (existingWa) {
      throw new Error("Integrated WhatsApp number already assigned to another tenant");
    }
  }

  const passwordHash = await hashPassword(input.adminPassword);

  const tenant = await prisma.$transaction(async (tx) => {
    const created = await tx.tenant.create({
      data: {
        name: input.name.trim(),
        slug,
        isActive: true,
        whatsappNotConfigured: input.skipWhatsapp || !input.whatsapp,
      },
    });

    if (input.whatsapp) {
      await tx.tenantWhatsAppConfig.create({
        data: {
          tenantId: created.id,
          msg91AuthKey: input.whatsapp.msg91AuthKey,
          msg91WebhookSecret: input.whatsapp.msg91WebhookSecret,
          integratedNumber: input.whatsapp.integratedNumber,
          whatsappNamespace: input.whatsapp.whatsappNamespace ?? null,
          templateLanguage: input.whatsapp.templateLanguage ?? "en",
          galleryTemplate: input.whatsapp.galleryTemplate ?? "image_gallery",
        },
      });
    }

    await tx.user.create({
      data: {
        tenantId: created.id,
        name: input.adminName.trim(),
        email: input.adminEmail.toLowerCase(),
        passwordHash,
        role: "ADMIN",
        isActive: true,
      },
    });

    await tx.companySetting.create({
      data: {
        tenantId: created.id,
        companyName: input.name.trim(),
        companyPhone: input.companyPhone?.trim() || null,
      },
    });

  for (const def of DEFAULT_AUTOMATION_RULES) {
      await tx.automationRule.create({
        data: {
          tenantId: created.id,
          name: def.name,
          triggerType: def.triggerType,
          triggerParams: def.triggerParams as Prisma.InputJsonValue,
          actionType: def.actionType,
          actionParams: def.actionParams as Prisma.InputJsonValue,
          isActive: def.isActive,
        },
      });
    }

    return created;
  });

  await ensureTenantSubscription(tenant.id);

  logger.info(`Provisioned tenant ${tenant.slug} (${tenant.id})`);
  return tenant;
}

export async function ensureAutomationRulesForTenant(tenantId: string) {
  for (const def of DEFAULT_AUTOMATION_RULES) {
    const existing = await prisma.automationRule.findFirst({
      where: { tenantId, triggerType: def.triggerType },
    });
    if (existing) continue;

    await prisma.automationRule.create({
      data: {
        tenantId,
        name: def.name,
        triggerType: def.triggerType,
        triggerParams: def.triggerParams as Prisma.InputJsonValue,
        actionType: def.actionType,
        actionParams: def.actionParams as Prisma.InputJsonValue,
        isActive: def.isActive,
      },
    });
  }
}

export async function ensureAutomationRules() {
  const tenants = await prisma.tenant.findMany({ select: { id: true } });
  for (const tenant of tenants) {
    await ensureAutomationRulesForTenant(tenant.id);
  }
}

export async function listAutomationRulesOrdered(tenantId: string) {
  await ensureAutomationRulesForTenant(tenantId);
  const rules = await prisma.automationRule.findMany({
    where: { tenantId, triggerType: { in: [...AUTOMATION_RULE_TYPES] } },
  });
  const order = new Map(AUTOMATION_RULE_TYPES.map((t, i) => [t, i]));
  return rules.sort(
    (a, b) =>
      (order.get(a.triggerType as AutomationRuleType) ?? 99) -
      (order.get(b.triggerType as AutomationRuleType) ?? 99)
  );
}
