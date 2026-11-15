import { PrismaClient } from "@prisma/client";
import { getTenantId } from "./tenant-context";

const tenantScopedModels = new Set([
  "Customer",
  "Conversation",
  "WhatsappMessage",
  "Enquiry",
  "Inventory",
  "Quotation",
  "QuotationTemplate",
  "AutomationRule",
  "ScheduledJob",
  "CompanySetting",
  "BrandLogo",
  "Gallery",
  "LearnedMapping",
  "Sequence",
  "Notification",
  "KioskDevice",
  "KioskSession",
  "KioskActivationCode",
]);

function maybeInjectTenantId(args: any, model: string): any {
  const tenantId = getTenantId();
  if (!tenantId) return args;
  if (!tenantScopedModels.has(model)) return args;
  if (!args) args = {};
  if (!args.where) args.where = {};
  // Don't override if already scoped (including explicit null for SUPER_ADMIN is not tenant-scoped)
  if (args.where.tenantId !== undefined) return args;
  // For findUnique with id, convert to findFirst with tenantId to prevent cross-tenant guess
  if (args.where.id && Object.keys(args.where).length === 1) {
    // Keep as is but add tenantId via AND — Prisma will handle
    args.where = { ...args.where, tenantId };
  } else if (!("tenantId" in args.where)) {
    args.where.tenantId = tenantId;
  }
  return args;
}

const base = new PrismaClient();

export const prisma = base.$extends({
  query: {
    $allModels: {
      async $allOperations({ args, query, model, operation }: any) {
        // Only auto-scope read/write ops that can leak
        const scopedOps = new Set([
          "findMany",
          "findFirst",
          "findFirstOrThrow",
          "count",
          "aggregate",
          "groupBy",
          "updateMany",
          "deleteMany",
        ]);
        if (tenantScopedModels.has(model) && scopedOps.has(operation)) {
          args = maybeInjectTenantId(args, model);
        }
        return query(args);
      },
    },
  },
}) as unknown as PrismaClient;
