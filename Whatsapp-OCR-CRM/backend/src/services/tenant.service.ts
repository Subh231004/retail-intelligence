import { prisma } from "../lib/prisma";
import { getTenantId } from "../lib/tenant-context";
import { env } from "../config/env";
import { logger } from "../utils/logger";

/** @deprecated Seed tenant removed - no default tenant. Kept for backward compat only. */
export const DEFAULT_TENANT_SLUG = "demo";
/** @deprecated Seed tenant removed - no default tenant. */
export const DEFAULT_TENANT_ID = "default-tenant-demo";

export async function resolveDefaultTenantId(): Promise<string> {
  const fromAls = getTenantId();
  if (fromAls) return fromAls;
  throw new Error("Default tenant not provisioned - seed tenant removed. Tenant context is required.");
}

export interface TenantWhatsAppCredentials {
  tenantId: string;
  msg91AuthKey: string;
  msg91WebhookSecret: string;
  integratedNumber: string;
  whatsappNamespace: string | null;
  templateLanguage: string;
  galleryTemplate: string;
  quotationTemplate: string | null;
}

export interface MaskedWhatsAppConfig {
  integratedNumber: string;
  whatsappNamespace: string | null;
  templateLanguage: string;
  galleryTemplate: string;
  quotationTemplate: string | null;
  hasAuthKey: boolean;
  hasWebhookSecret: boolean;
}

export async function getTenantById(tenantId: string) {
  return prisma.tenant.findUnique({ where: { id: tenantId } });
}

export async function getTenantBySlug(slug: string) {
  return prisma.tenant.findUnique({ where: { slug } });
}

export async function getTenantByIntegratedNumber(integratedNumber: string) {
  const normalized = integratedNumber.replace(/\D/g, "");
  const config = await prisma.tenantWhatsAppConfig.findFirst({
    where: {
      OR: [
        { integratedNumber },
        { integratedNumber: normalized },
        { integratedNumber: `+${normalized}` },
      ],
    },
    include: { tenant: true },
  });
  return config;
}

export async function getWhatsAppConfigForTenant(
  tenantId: string
): Promise<TenantWhatsAppCredentials | null> {
  const row = await prisma.tenantWhatsAppConfig.findUnique({
    where: { tenantId },
  });
  if (!row) return null;
  return {
    tenantId: row.tenantId,
    msg91AuthKey: row.msg91AuthKey,
    msg91WebhookSecret: row.msg91WebhookSecret,
    integratedNumber: row.integratedNumber,
    whatsappNamespace: row.whatsappNamespace,
    templateLanguage: row.templateLanguage,
    galleryTemplate: row.galleryTemplate,
    quotationTemplate: row.quotationTemplate,
  };
}

export async function resolveWhatsAppCredentials(
  tenantId: string
): Promise<TenantWhatsAppCredentials> {
  const fromDb = await getWhatsAppConfigForTenant(tenantId);
  if (fromDb?.msg91AuthKey) return fromDb;

  throw new Error(`WhatsApp not configured for tenant ${tenantId}`);
}

export async function resolveQuotationTemplateName(tenantId: string): Promise<string> {
  const config = await getWhatsAppConfigForTenant(tenantId);
  if (config?.quotationTemplate) return config.quotationTemplate;

  throw new Error(
    `Quotation template not configured for tenant ${tenantId}. Please configure MSG91 WhatsApp template in super-admin tenant settings.`
  );
}

export function maskWhatsAppConfig(
  config: TenantWhatsAppCredentials | null
): MaskedWhatsAppConfig | null {
  if (!config) return null;
  return {
    integratedNumber: config.integratedNumber,
    whatsappNamespace: config.whatsappNamespace,
    templateLanguage: config.templateLanguage,
    galleryTemplate: config.galleryTemplate,
    quotationTemplate: config.quotationTemplate,
    hasAuthKey: Boolean(config.msg91AuthKey),
    hasWebhookSecret: Boolean(config.msg91WebhookSecret),
  };
}

export async function ensureDefaultTenantWhatsAppConfig(tenantId: string): Promise<void> {
  const existing = await prisma.tenantWhatsAppConfig.findUnique({ where: { tenantId } });
  if (existing) return;

  await prisma.tenantWhatsAppConfig.create({
    data: {
      tenantId,
      msg91AuthKey: env.MSG91_AUTH_KEY,
      msg91WebhookSecret: env.MSG91_WEBHOOK_SECRET,
      integratedNumber: env.MSG91_INTEGRATED_NUMBER,
      whatsappNamespace: env.MSG91_WHATSAPP_NAMESPACE,
      templateLanguage: env.MSG91_TEMPLATE_LANGUAGE,
      galleryTemplate: env.MSG91_GALLERY_TEMPLATE,
      quotationTemplate: env.MSG91_QUOTATION_TEMPLATE ?? null,
    },
  });
  logger.info(`Created default WhatsApp config for tenant ${tenantId}`);
}

export function tenantS3Prefix(tenantId: string): string {
  return `tenants/${tenantId}`;
}

export function tenantRedisPrefix(tenantId: string): string {
  return `t:${tenantId}:`;
}
