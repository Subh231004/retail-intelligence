import { Request, Response } from "express";
import { prisma } from "../../lib/prisma";
import { hashPassword } from "../middlewares/auth";
import { logActivity } from "../../utils/activity";
import { logger } from "../../utils/logger";
import { generateOtp, sendVerificationOtp } from "../../services/google-smtp.service";

const OTP_EXPIRY_MS = 10 * 60 * 1000;

export async function listUsers(req: Request, res: Response) {
  const tenantId = req.tenantId!;

  try {
    const users = await prisma.user.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    return res.json({ items: users });
  } catch (error) {
    logger.error("Error listing users: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function createUser(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const { name, email, password, role } = req.body;

  if (!name || !email || !password) {
    return res.status(400).json({ detail: "Name, email, and password are required" });
  }

  const emailLc = email.toLowerCase();

  try {
    const existing = await prisma.user.findUnique({ where: { email: emailLc } });
    if (existing) {
      return res.status(400).json({ detail: "Email already in use" });
    }

    const passwordHash = await hashPassword(password);
    // Staff created by tenant admin must also verify email via OTP (same as signup) and password reset via OTP
    const otp = generateOtp();
    const otpHash = await hashPassword(otp);
    const user = await prisma.user.create({
      data: {
        name,
        email: emailLc,
        passwordHash,
        role: role || "STAFF",
        isActive: true,
        emailVerified: false,
        emailOtpHash: otpHash,
        emailOtpExpires: new Date(Date.now() + OTP_EXPIRY_MS),
        emailOtpAttempts: 0,
        tenantId,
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

    try {
      await sendVerificationOtp(emailLc, otp);
    } catch (e) {
      logger.error(`Failed to send verification OTP to ${emailLc}: ${e}`);
    }
    if (process.env.NODE_ENV === "development") {
      logger.info(`[OTP] Verification OTP for ${emailLc}: ${otp}`);
    }

    await logActivity(req.user!.id, "create", "user", user.id);
    return res.json({ ...user, requiresVerification: true, message: "Staff account created. OTP sent to email for verification and password reset." });
  } catch (error) {
    logger.error("Error creating user: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function updateUser(req: Request, res: Response) {
  const tenantId = req.tenantId!;
  const { id } = req.params;
  const { name, role, isActive } = req.body;

  try {
    const existing = await prisma.user.findFirst({ where: { id, tenantId } });
    if (!existing) {
      return res.status(404).json({ detail: "User not found" });
    }

    const data: Record<string, unknown> = {};
    if (name !== undefined) data.name = name;
    if (role !== undefined) data.role = role;
    if (isActive !== undefined) data.isActive = isActive;

    const updated = await prisma.user.update({
      where: { id },
      data,
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    await logActivity(req.user!.id, "update", "user", id);
    return res.json(updated);
  } catch (error) {
    logger.error(`Error updating user ${id}: ` + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}
