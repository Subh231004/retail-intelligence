import { PrismaClient, PlanInterval, PaymentMode } from "@prisma/client";
import bcrypt from "bcrypt";
import { env } from "../src/config/env";

const prisma = new PrismaClient();

async function ensureGlobalBillingDefaults() {
  await prisma.platformBillingConfig.upsert({
    where: { id: "default" },
    create: {
      id: "default",
      salesContactEmail: env.BILLING_SALES_EMAIL || "sales@example.com",
      salesContactPhone: env.BILLING_SALES_PHONE || null,
    },
    update: {},
  });

  const defaultPlans = [
    {
      id: "plan-monthly",
      code: "monthly",
      name: "Monthly Pro",
      description: "Monthly subscription",
      interval: PlanInterval.MONTHLY,
      paymentMode: PaymentMode.AUTOPAY,
      amountPaise: 99900,
      sortOrder: 1,
    },
    {
      id: "plan-yearly",
      code: "yearly",
      name: "Yearly Pro",
      description: "Yearly subscription (best value)",
      interval: PlanInterval.YEARLY,
      paymentMode: PaymentMode.AUTOPAY,
      amountPaise: 999900,
      sortOrder: 2,
    },
    {
      id: "plan-lifetime",
      code: "lifetime",
      name: "Lifetime",
      description: "Custom lifetime access — contact sales",
      interval: PlanInterval.LIFETIME,
      paymentMode: PaymentMode.MANUAL,
      amountPaise: 0,
      sortOrder: 3,
      isContactSales: true,
    },
    {
      id: "plan-custom",
      code: "custom",
      name: "Custom Plan",
      description: "Offline plan assigned & managed by super admin",
      interval: PlanInterval.MONTHLY,
      paymentMode: PaymentMode.MANUAL,
      amountPaise: 0,
      sortOrder: 4,
    },
  ];

  for (const plan of defaultPlans) {
    await prisma.subscriptionPlan.upsert({
      where: { code: plan.code },
      create: {
        id: plan.id,
        code: plan.code,
        name: plan.name,
        description: plan.description,
        interval: plan.interval,
        paymentMode: plan.paymentMode,
        amountPaise: plan.amountPaise,
        isActive: true,
        isContactSales: plan.isContactSales ?? false,
        sortOrder: plan.sortOrder,
      },
      update: {
        name: plan.name,
        description: plan.description,
        paymentMode: plan.paymentMode,
        amountPaise: plan.amountPaise,
        sortOrder: plan.sortOrder,
      },
    });
  }

  const legacyFreePlan = await prisma.subscriptionPlan.findUnique({
    where: { code: "monthly_free" },
    include: { _count: { select: { subscriptions: true } } },
  });
  if (legacyFreePlan) {
    if (legacyFreePlan._count.subscriptions > 0) {
      await prisma.subscriptionPlan.update({
        where: { code: "monthly_free" },
        data: { isActive: false },
      });
    } else {
      await prisma.subscriptionPlan.delete({ where: { code: "monthly_free" } });
    }
  }
}

async function main() {
  await ensureGlobalBillingDefaults();

  const existingSuper = await prisma.user.findUnique({
    where: { email: env.SUPER_ADMIN_EMAIL.toLowerCase() },
  });
  if (!existingSuper) {
    const passwordHash = await bcrypt.hash(env.SUPER_ADMIN_PASSWORD, 10);
    await prisma.user.create({
      data: {
        name: "Super Admin",
        email: env.SUPER_ADMIN_EMAIL.toLowerCase(),
        passwordHash,
        role: "SUPER_ADMIN",
        tenantId: null,
        isActive: true,
      },
    });
    console.log(`Seeded SUPER_ADMIN: ${env.SUPER_ADMIN_EMAIL}`);
  } else {
    console.log(`SUPER_ADMIN already exists: ${env.SUPER_ADMIN_EMAIL}`);
  }

  console.log("Seed complete — tenant seeding removed (superadmin only)");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
