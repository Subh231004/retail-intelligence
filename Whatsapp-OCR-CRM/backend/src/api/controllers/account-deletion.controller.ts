import { Request, Response } from "express";
import { prisma } from "../../lib/prisma";
import { logger } from "../../utils/logger";
import { hashPassword, verifyPassword } from "../middlewares/auth";
import { generateOtp, sendAccountDeletionOtp } from "../../services/google-smtp.service";
import { hardCancelTenantSubscription } from "../../services/billing.service";
import { tenantS3Prefix } from "../../services/tenant.service";
import { s3Client } from "../../lib/s3";
import { DeleteObjectsCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { env } from "../../config/env";
import fs from "fs";
import path from "path";

const OTP_EXPIRY_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 3;

function isMockS3(): boolean {
  const key = env.AWS_ACCESS_KEY_ID || "";
  return !key || key === "your_access_key" || key.includes("placeholder") || key.includes("mock");
}

async function deleteTenantS3Objects(tenantId: string): Promise<void> {
  const prefix = tenantS3Prefix(tenantId);
  if (isMockS3()) {
    try {
      const localDir = path.join(process.cwd(), "uploads", prefix);
      if (fs.existsSync(localDir)) {
        fs.rmSync(localDir, { recursive: true, force: true });
        logger.info(`Mock S3: deleted local dir ${localDir} for tenant ${tenantId}`);
      }
    } catch (err) {
      logger.warn(`Mock S3 delete failed for tenant ${tenantId}: ${err}`);
    }
    return;
  }
  try {
    let continuationToken: string | undefined;
    do {
      const list = await s3Client.send(
        new ListObjectsV2Command({
          Bucket: env.AWS_S3_BUCKET,
          Prefix: prefix,
          ContinuationToken: continuationToken,
        })
      );
      const objects = list.Contents || [];
      if (objects.length > 0) {
        const keys = objects.filter((o) => o.Key).map((o) => ({ Key: o.Key! }));
        await s3Client.send(
          new DeleteObjectsCommand({
            Bucket: env.AWS_S3_BUCKET,
            Delete: { Objects: keys },
          })
        );
        logger.info(`S3: deleted ${keys.length} objects under ${prefix} for tenant ${tenantId}`);
      }
      continuationToken = list.IsTruncated ? list.NextContinuationToken : undefined;
    } while (continuationToken);
  } catch (err) {
    logger.warn(`S3 delete failed for tenant ${tenantId} prefix ${prefix}: ${err}`);
    // Don't block account deletion on S3 failure — DB cascade is primary
  }
}

export async function requestAccountDeletionOtp(req: Request, res: Response) {
  const tenantId = (req as any).tenantId as string;
  const userId = (req as any).user?.id as string;
  if (!tenantId || !userId) return res.status(401).json({ detail: "Not authenticated" });

  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.tenantId !== tenantId) return res.status(403).json({ detail: "Forbidden" });
  if (!user.email?.trim()) return res.status(400).json({ detail: "Email not configured. Contact super-admin to set email before deletion." });

  const otp = generateOtp();
  const hash = await hashPassword(otp);
  await prisma.user.update({
    where: { id: userId },
    data: {
      accountDeletionOtpHash: hash,
      accountDeletionOtpExpires: new Date(Date.now() + OTP_EXPIRY_MS),
      accountDeletionOtpAttempts: 0,
    },
  });
  try {
    await sendAccountDeletionOtp(user.email, otp);
  } catch (e: any) {
    logger.error(`Failed to send account deletion OTP to ${user.email}: ${e?.message || e}`);
    // Don't leak, but inform
    return res.status(500).json({ detail: "Failed to send OTP email. Check email configuration." });
  }
  logger.info(`Account deletion OTP sent to ${user.email} for tenant ${tenantId} by user ${userId}`);
  return res.json({ ok: true, message: `OTP sent to ${user.email}` });
}

export async function verifyAccountDeletionOtpAndDelete(req: Request, res: Response) {
  const tenantId = (req as any).tenantId as string;
  const userId = (req as any).user?.id as string;
  const { otp } = req.body as { otp?: string };
  if (!tenantId || !userId) return res.status(401).json({ detail: "Not authenticated" });
  if (!otp || String(otp).trim().length !== 6) return res.status(400).json({ detail: "6-digit OTP required" });

  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.tenantId !== tenantId) return res.status(403).json({ detail: "Forbidden" });

  const hash = (user as any).accountDeletionOtpHash as string | null;
  const expires = (user as any).accountDeletionOtpExpires as Date | null;
  const attempts = (user as any).accountDeletionOtpAttempts as number;

  if (!hash || !expires) return res.status(400).json({ detail: "No OTP requested. Please request a new code.", code: "OTP_NOT_FOUND" });
  if (expires.getTime() < Date.now()) return res.status(400).json({ detail: "OTP expired. Please request a new code.", code: "OTP_EXPIRED" });
  if (attempts >= OTP_MAX_ATTEMPTS) return res.status(400).json({ detail: "Too many attempts. Please request a new code.", code: "OTP_ATTEMPTS_EXCEEDED" });

  const valid = await verifyPassword(String(otp).trim(), hash);
  if (!valid) {
    await prisma.user.update({ where: { id: userId }, data: { accountDeletionOtpAttempts: { increment: 1 } } });
    return res.status(400).json({ detail: "Invalid OTP", code: "OTP_INVALID" });
  }

  // Clear OTP before deletion to avoid reuse
  await prisma.user.update({
    where: { id: userId },
    data: { accountDeletionOtpHash: null, accountDeletionOtpExpires: null, accountDeletionOtpAttempts: 0 },
  });

  // Hard cancel subscription even if ACTIVE (user confirmed yes)
  try {
    await hardCancelTenantSubscription(tenantId, userId);
    logger.info(`Hard-cancelled subscription for tenant ${tenantId} before deletion`);
  } catch (e: any) {
    logger.warn(`hardCancelTenantSubscription failed for tenant ${tenantId} before delete: ${e?.message || e}`);
  }

  // Delete S3 objects under tenant prefix (explicit, in addition to DB cascade)
  await deleteTenantS3Objects(tenantId);

  // Hard delete tenant — ordered deletes first to handle FKs without onDelete:Cascade,
  // then tenant.delete for remaining cascades. Covers schema.prisma:62 + 114-744
  try {
    await prisma.$transaction(async (tx) => {
      // 1. Orphan SubscriptionEvent (no FK to Tenant)
      await tx.subscriptionEvent.deleteMany({ where: { tenantId } } as any);

      // 2. ActivityLog — tenant SetNull + user FK (no cascade)
      const tenantUsers = await tx.user.findMany({ where: { tenantId }, select: { id: true } });
      const userIds = tenantUsers.map((u: any) => u.id);
      if (userIds.length > 0) {
        await tx.activityLog.deleteMany({ where: { userId: { in: userIds } } } as any);
      }
      await tx.activityLog.deleteMany({ where: { tenantId } } as any);

      // 3. RateHistory — no cascade from Inventory
      const invs = await tx.inventory.findMany({ where: { tenantId }, select: { id: true } });
      const invIds = invs.map((i: any) => i.id);
      if (invIds.length > 0) {
        await tx.rateHistory.deleteMany({ where: { inventoryId: { in: invIds } } } as any);
      }

      // 4. ScheduledJob depends on rule/customer/enquiry — delete before them
      await tx.scheduledJob.deleteMany({ where: { tenantId } } as any);

      // 5. Quotation depends on Enquiry (no cascade)
      await tx.quotation.deleteMany({ where: { tenantId } } as any);

      // 6. Enquiry dependents (EnquiryItem/Image/Part cascade from Enquiry but must go before Enquiry)
      const enqs = await tx.enquiry.findMany({ where: { tenantId }, select: { id: true } });
      const enqIds = enqs.map((e: any) => e.id);
      if (enqIds.length > 0) {
        await tx.enquiryItem.deleteMany({ where: { enquiryId: { in: enqIds } } } as any);
        await tx.enquiryImage.deleteMany({ where: { enquiryId: { in: enqIds } } } as any);
        await tx.enquiryPart.deleteMany({ where: { enquiryId: { in: enqIds } } } as any);
      }
      await tx.enquiry.deleteMany({ where: { tenantId } } as any);

      // 7. WhatsappMessage depends on Conversation
      await tx.whatsappMessage.deleteMany({ where: { tenantId } } as any);
      await tx.conversation.deleteMany({ where: { tenantId } } as any);

      // 8. QuotationTemplate depends on User (createdBy)
      await tx.quotationTemplate.deleteMany({ where: { tenantId } } as any);

      // 9. Remaining tenant-scoped leaves (explicit for safety before tenant cascade)
      await tx.customer.deleteMany({ where: { tenantId } } as any);
      await tx.inventory.deleteMany({ where: { tenantId } } as any);
      await tx.automationRule.deleteMany({ where: { tenantId } } as any);
      await tx.learnedMapping.deleteMany({ where: { tenantId } } as any);

      // 10. Finally tenant (cascades User, CompanySetting, BrandLogo, Gallery, Sequence, TenantSubscription, Kiosk*, etc.)
      await tx.tenant.delete({ where: { id: tenantId } });
    });
    logger.info(`Hard deleted tenant ${tenantId} requested by user ${userId}`);
  } catch (e: any) {
    logger.error(`Failed to hard delete tenant ${tenantId}: ${e?.message || e}`);
    return res.status(500).json({ detail: "Failed to delete account. Please contact support." });
  }

  // Clear auth cookies client should do, but we clear refresh token version already via cascade (users gone)
  return res.json({ ok: true, message: "Account deleted" });
}
