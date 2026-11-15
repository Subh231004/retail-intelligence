import crypto from "crypto";
import { env } from "../config/env";

function hmacFor(id: string, exp: number): string {
  return crypto.createHmac("sha256", env.JWT_SECRET).update(`${id}.${exp}`).digest("hex");
}

function hmacForTenant(tenantId: string, id: string, exp: number): string {
  return crypto.createHmac("sha256", env.JWT_SECRET).update(`${tenantId}.${id}.${exp}`).digest("hex");
}

/** Public PDF URL with HMAC token (1h expiry) — tenant-scoped, not guessable. */
export function getQuotationPdfPublicUrl(quotationId: string, tenantId?: string): string {
  const base = env.FRONTEND_URL.replace(/\/$/, "");
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const token = tenantId ? hmacForTenant(tenantId, quotationId, exp) : hmacFor(quotationId, exp);
  return `${base}/api/public/quotations/${quotationId}/pdf?token=${token}&exp=${exp}`;
}

export function getQuotationTallyPublicUrl(quotationId: string, tenantId?: string): string {
  const base = env.FRONTEND_URL.replace(/\/$/, "");
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const token = tenantId ? hmacForTenant(tenantId, quotationId, exp) : hmacFor(quotationId, exp);
  return `${base}/api/public/quotations/${quotationId}/tally?token=${token}&exp=${exp}`;
}

export function getGalleryPdfPublicUrl(galleryId: string, tenantId?: string): string {
  const base = env.FRONTEND_URL.replace(/\/$/, "");
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const token = tenantId ? hmacForTenant(tenantId, galleryId, exp) : hmacFor(galleryId, exp);
  return `${base}/api/public/galleries/${galleryId}/pdf?token=${token}&exp=${exp}`;
}

export function verifyPublicToken(id: string, token: string | undefined, exp: string | undefined): boolean {
  if (!token || !exp) return false;
  const expNum = Number(exp);
  if (!Number.isFinite(expNum) || expNum < Math.floor(Date.now() / 1000)) return false;
  const expected = hmacFor(id, expNum);
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(token, "hex"));
  } catch {
    return false;
  }
}

export function verifyPublicTokenForTenant(
  tenantId: string,
  id: string,
  token: string | undefined,
  exp: string | undefined
): boolean {
  if (!token || !exp || !tenantId) return false;
  const expNum = Number(exp);
  if (!Number.isFinite(expNum) || expNum < Math.floor(Date.now() / 1000)) return false;
  const expected = hmacForTenant(tenantId, id, expNum);
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(token, "hex"));
  } catch {
    return false;
  }
}
