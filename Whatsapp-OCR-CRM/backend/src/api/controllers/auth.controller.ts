import { Request, Response } from "express";
import { prisma } from "../../lib/prisma";
import {
  verifyPassword,
  hashPassword,
  signAccessToken,
  signRefreshToken,
  verifyRefresh,
  setAuthCookies,
  clearAuthCookies,
} from "../middlewares/auth";
import { logger } from "../../utils/logger";
import { evaluateSubscriptionAccess } from "../../services/subscription-access.service";
import { getQuota } from "../../services/storage-quota.service";
import { provisionTenant } from "../../services/tenant-provision.service";
import { createSuperAdminNotification } from "../../utils/notification";
import {
  generateOtp,
  sendVerificationOtp,
  sendPasswordResetOtp,
} from "../../services/google-smtp.service";

const OTP_EXPIRY_MS = 10 * 60 * 1000; // 10 minutes
const OTP_MAX_ATTEMPTS = 3;
const LOGIN_MAX_FAILS = 5;
const LOGIN_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes

async function createAndSendVerificationOtp(userId: string, email: string) {
  const otp = generateOtp();
  const hash = await hashPassword(otp);
  await prisma.user.update({
    where: { id: userId },
    data: {
      emailOtpHash: hash,
      emailOtpExpires: new Date(Date.now() + OTP_EXPIRY_MS),
      emailOtpAttempts: 0,
    },
  });
  try {
    await sendVerificationOtp(email, otp);
  } catch (e) {
    logger.error(`Failed to send verification OTP to ${email}: ${e}`);
    // don't throw — signup still succeeds, user can resend
  }
  // In development without Gmail configured, log OTP for testing
  if (process.env.NODE_ENV === "development") {
    logger.info(`[OTP] Verification OTP for ${email}: ${otp}`);
  }
}

async function createAndSendPasswordOtp(userId: string, email: string) {
  const otp = generateOtp();
  const hash = await hashPassword(otp);
  await prisma.user.update({
    where: { id: userId },
    data: {
      passwordOtpHash: hash,
      passwordOtpExpires: new Date(Date.now() + OTP_EXPIRY_MS),
      passwordOtpAttempts: 0,
    },
  });
  try {
    await sendPasswordResetOtp(email, otp);
  } catch (e) {
    logger.error(`Failed to send password reset OTP to ${email}: ${e}`);
  }
  if (process.env.NODE_ENV === "development") {
    logger.info(`[OTP] Password reset OTP for ${email}: ${otp}`);
  }
}

export async function signup(req: Request, res: Response) {
  const { companyName, adminName, email, password, phone } = req.body ?? {};

  if (!companyName || !adminName || !email || !password) {
    return res.status(400).json({
      detail: "companyName, adminName, email, and password are required",
    });
  }

  if (String(password).length < 8) {
    return res.status(400).json({ detail: "Password must be at least 8 characters" });
  }

  try {
    const tenant = await provisionTenant({
      name: String(companyName).trim(),
      slug: String(companyName).trim(),
      adminName: String(adminName).trim(),
      adminEmail: String(email).toLowerCase(),
      adminPassword: String(password),
      companyPhone: phone ? String(phone).trim() : undefined,
      skipWhatsapp: true,
    });

    await createSuperAdminNotification(
      "New tenant signed up",
      `${tenant.name} (${tenant.slug}) registered. WhatsApp not configured.`,
      "signup"
    );

    const user = await prisma.user.findUnique({ where: { email: String(email).toLowerCase() } });

    // Strict verification: new signups must verify email via OTP before login.
    // Old tenants are backfilled emailVerified=true, so unaffected.
    await prisma.user.update({
      where: { id: user!.id },
      data: { emailVerified: false },
    });
    await createAndSendVerificationOtp(user!.id, String(email).toLowerCase());

    return res.status(201).json({
      ok: true,
      message: "Account created. Please verify your email with the OTP sent.",
      tenantId: tenant.id,
      userId: user!.id,
      requiresVerification: true,
      email: String(email).toLowerCase(),
    });
  } catch (error: any) {
    if (error?.message?.includes("already")) {
      return res.status(409).json({ detail: error.message });
    }
    logger.error("Signup controller error: " + error);
    return res.status(400).json({ detail: error?.message || "Failed to create account" });
  }
}

export async function login(req: Request, res: Response) {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ detail: "Email and password are required" });
  }

  try {
    const user = await prisma.user.findUnique({
      where: { email: email.toLowerCase() },
      include: { tenant: { select: { isActive: true } } },
    });

    if (!user || !user.isActive) {
      return res.status(401).json({ detail: "Invalid credentials" });
    }

    if (user.role !== "SUPER_ADMIN" && user.tenantId) {
      if (!user.tenant?.isActive) {
        return res.status(403).json({ detail: "Tenant account is suspended" });
      }
    }

    // Brute-force lockout
    if (user.lockoutUntil && new Date(user.lockoutUntil).getTime() > Date.now()) {
      const mins = Math.ceil((new Date(user.lockoutUntil).getTime() - Date.now()) / 60000);
      return res.status(423).json({ detail: `Account locked. Try again in ${mins} minute(s).`, code: "ACCOUNT_LOCKED" });
    }

    // Strict email verification: new signups must verify before login; old tenants are backfilled true so pass.
    if (!user.emailVerified && user.role !== "SUPER_ADMIN") {
      return res.status(403).json({
        detail: "Please verify your email. An OTP has been sent to your email.",
        code: "EMAIL_NOT_VERIFIED",
        email: user.email,
      });
    }

    const isMatch = await verifyPassword(password, user.passwordHash);
    if (!isMatch) {
      const fails = (user.failedLoginAttempts || 0) + 1;
      const data: any = { failedLoginAttempts: fails };
      if (fails >= LOGIN_MAX_FAILS) {
        data.lockoutUntil = new Date(Date.now() + LOGIN_LOCKOUT_MS);
      }
      await prisma.user.update({ where: { id: user.id }, data });
      if (fails >= LOGIN_MAX_FAILS) {
        return res.status(423).json({ detail: "Too many failed attempts. Account locked for 15 minutes.", code: "ACCOUNT_LOCKED" });
      }
      return res.status(401).json({ detail: "Invalid credentials" });
    }

    // success — reset lockout
    if (user.failedLoginAttempts > 0 || user.lockoutUntil) {
      await prisma.user.update({ where: { id: user.id }, data: { failedLoginAttempts: 0, lockoutUntil: null, lastLoginAt: new Date() } });
    } else {
      await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    }

    const accessToken = signAccessToken(user.id, user.role, user.tenantId, (user as any).tokenVersion ?? 0);
    const refreshToken = signRefreshToken(user.id);

    await req.app.get("redis").setex(`refresh:${user.id}`, 7 * 24 * 60 * 60, refreshToken);

    setAuthCookies(res, accessToken, refreshToken);

    let subscriptionAccess = null;
    let storageQuota = null;
    if (user.tenantId) {
      subscriptionAccess = await evaluateSubscriptionAccess(user.tenantId);
      storageQuota = await getQuota(user.tenantId);
    }

    return res.json({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        tenantId: user.tenantId,
        isActive: user.isActive,
        createdAt: user.createdAt.toISOString(),
        storageQuota,
      },
      subscriptionAccess,
      storageQuota,
      accessToken,
    });
  } catch (error) {
    logger.error("Login controller error: " + error);
    return res.status(500).json({ detail: "Internal server error" });
  }
}

export async function logout(req: Request, res: Response) {
  const token = req.cookies?.refresh_token;
  if (token) {
    try {
      const payload = verifyRefresh(token) as any;
      await req.app.get("redis").del(`refresh:${payload.sub}`);
    } catch (error) {
      // ignore invalid tokens on logout
    }
  }
  clearAuthCookies(res);
  return res.json({ ok: true });
}

export async function refresh(req: Request, res: Response) {
  const token = req.cookies?.refresh_token;
  if (!token) {
    return res.status(401).json({ detail: "No refresh token" });
  }

  try {
    const payload = verifyRefresh(token) as any;
    if (payload.type !== "refresh") {
      return res.status(401).json({ detail: "Invalid token type" });
    }

    const storedToken = await req.app.get("redis").get(`refresh:${payload.sub}`);
    if (!storedToken || storedToken !== token) {
      return res.status(401).json({ detail: "Refresh token revoked" });
    }

    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      include: { tenant: { select: { isActive: true } } },
    });

    if (!user || !user.isActive) {
      return res.status(401).json({ detail: "User inactive or not found" });
    }

    if (!user.emailVerified && user.role !== "SUPER_ADMIN") {
      return res.status(403).json({ detail: "Please verify your email", code: "EMAIL_NOT_VERIFIED" });
    }

    if (user.role !== "SUPER_ADMIN" && user.tenantId && !user.tenant?.isActive) {
      return res.status(403).json({ detail: "Tenant account is suspended" });
    }

    const newAccessToken = signAccessToken(user.id, user.role, user.tenantId, (user as any).tokenVersion ?? 0);
    const newRefreshToken = signRefreshToken(user.id);

    await req.app.get("redis").setex(`refresh:${user.id}`, 7 * 24 * 60 * 60, newRefreshToken);
    setAuthCookies(res, newAccessToken, newRefreshToken);

    return res.json({ ok: true, accessToken: newAccessToken });
  } catch (error) {
    logger.error("Refresh token controller error: " + error);
    return res.status(401).json({ detail: "Invalid refresh token" });
  }
}

export async function me(req: Request, res: Response) {
  if (!req.user) {
    return res.status(401).json({ detail: "Not authenticated" });
  }

  let subscriptionAccess = null;
  let storageQuota = null;
  if (req.user.tenantId) {
    subscriptionAccess = await evaluateSubscriptionAccess(req.user.tenantId);
    storageQuota = await getQuota(req.user.tenantId);
  }

  return res.json({
    id: req.user.id,
    name: req.user.name,
    email: req.user.email,
    role: req.user.role,
    tenantId: req.user.tenantId,
    isActive: req.user.isActive,
    subscriptionAccess,
    storageQuota,
  });
}

export async function verifyEmail(req: Request, res: Response) {
  const { email, otp } = req.body ?? {};
  if (!email || !otp) return res.status(400).json({ detail: "Email and OTP are required" });
  const normalized = String(email).toLowerCase();
  const user = await prisma.user.findUnique({ where: { email: normalized } });
  if (!user) return res.status(404).json({ detail: "User not found" });
  if (user.emailVerified) return res.json({ ok: true, message: "Already verified" });
  if (!user.emailOtpHash || !user.emailOtpExpires) return res.status(400).json({ detail: "No verification OTP. Please request a new one.", code: "OTP_NOT_FOUND" });
  if (new Date(user.emailOtpExpires).getTime() < Date.now()) return res.status(400).json({ detail: "OTP expired. Please request a new one.", code: "OTP_EXPIRED" });
  if ((user.emailOtpAttempts || 0) >= OTP_MAX_ATTEMPTS) return res.status(429).json({ detail: "Too many attempts. Please request a new OTP.", code: "OTP_ATTEMPTS_EXCEEDED" });

  const ok = await verifyPassword(String(otp).trim(), user.emailOtpHash);
  if (!ok) {
    await prisma.user.update({ where: { id: user.id }, data: { emailOtpAttempts: (user.emailOtpAttempts || 0) + 1 } });
    return res.status(400).json({ detail: "Invalid OTP", code: "OTP_INVALID" });
  }

  await prisma.user.update({
    where: { id: user.id },
    data: { emailVerified: true, emailOtpHash: null, emailOtpExpires: null, emailOtpAttempts: 0 },
  });
  return res.json({ ok: true, message: "Email verified. You can now log in." });
}

export async function resendVerification(req: Request, res: Response) {
  const { email } = req.body ?? {};
  if (!email) return res.status(400).json({ detail: "Email is required" });
  const normalized = String(email).toLowerCase();
  const user = await prisma.user.findUnique({ where: { email: normalized } });
  if (!user) return res.status(404).json({ detail: "User not found" });
  if (user.emailVerified) return res.json({ ok: true, message: "Already verified" });
  await createAndSendVerificationOtp(user.id, normalized);
  return res.json({ ok: true, message: "Verification OTP sent" });
}

export async function forgotPassword(req: Request, res: Response) {
  const { email } = req.body ?? {};
  if (!email) return res.status(400).json({ detail: "Email is required" });
  const normalized = String(email).toLowerCase();
  // Always return ok to avoid enumeration
  const user = await prisma.user.findUnique({ where: { email: normalized } });
  if (user && user.isActive) {
    await createAndSendPasswordOtp(user.id, normalized);
  }
  return res.json({ ok: true, message: "If an account exists, a reset OTP has been sent." });
}

export async function resetPassword(req: Request, res: Response) {
  const { email, otp, password } = req.body ?? {};
  if (!email || !otp || !password) return res.status(400).json({ detail: "Email, OTP and new password are required" });
  if (String(password).length < 8) return res.status(400).json({ detail: "Password must be at least 8 characters" });
  const normalized = String(email).toLowerCase();
  const user = await prisma.user.findUnique({ where: { email: normalized } });
  if (!user || !user.passwordOtpHash || !user.passwordOtpExpires) return res.status(400).json({ detail: "No reset OTP. Please request a new one.", code: "OTP_NOT_FOUND" });
  if (new Date(user.passwordOtpExpires).getTime() < Date.now()) return res.status(400).json({ detail: "OTP expired. Please request a new one.", code: "OTP_EXPIRED" });
  if ((user.passwordOtpAttempts || 0) >= OTP_MAX_ATTEMPTS) return res.status(429).json({ detail: "Too many attempts. Please request a new OTP.", code: "OTP_ATTEMPTS_EXCEEDED" });
  const ok = await verifyPassword(String(otp).trim(), user.passwordOtpHash);
  if (!ok) {
    await prisma.user.update({ where: { id: user.id }, data: { passwordOtpAttempts: (user.passwordOtpAttempts || 0) + 1 } });
    return res.status(400).json({ detail: "Invalid OTP", code: "OTP_INVALID" });
  }
  const passwordHash = await hashPassword(String(password));
  await prisma.user.update({
    where: { id: user.id },
    data: {
      passwordHash,
      passwordOtpHash: null,
      passwordOtpExpires: null,
      passwordOtpAttempts: 0,
      failedLoginAttempts: 0,
      lockoutUntil: null,
      tokenVersion: { increment: 1 },
    },
  });
  // Revoke all existing refresh tokens — old logins expire
  try {
    await req.app.get("redis").del(`refresh:${user.id}`);
  } catch {}
  return res.json({ ok: true, message: "Password reset. You can now log in. All other sessions have been logged out." });
}
