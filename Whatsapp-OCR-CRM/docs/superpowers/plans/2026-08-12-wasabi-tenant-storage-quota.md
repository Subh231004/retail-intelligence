# Wasabi Tenant Storage Quota Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cut object storage over to Wasabi (S3-compatible endpoint), keep `tenants/{tenantId}/…` keys and the existing upload facade, and add per-tenant soft-warn storage quotas (default 5GB, super-admin editable).

**Architecture:** Configure `S3Client` with optional `AWS_S3_ENDPOINT` + `forcePathStyle`. Add `storageLimitBytes` / `storageUsedBytes` on `Tenant`. Increment usage inside `upload()` after success. Expose quota on `/auth/me` and login; soft-warn banner in dashboard; super-admin PATCH limit on tenant detail.

**Tech Stack:** Express, Prisma, `@aws-sdk/client-s3`, Next.js frontend, existing SUPER_ADMIN surfaces.

**Spec:** `docs/superpowers/specs/2026-08-12-wasabi-tenant-storage-quota-design.md`

---

## File map

| File | Role |
|------|------|
| `backend/prisma/schema.prisma` | Add quota columns on `Tenant` |
| `backend/prisma/migrations/20260812160000_tenant_storage_quota/migration.sql` | Migration |
| `backend/src/config/env.ts` | Optional `AWS_S3_ENDPOINT` |
| `backend/.env.example` | Document Wasabi endpoint |
| `backend/src/services/storage-quota.service.ts` | Quota helpers + increment/setLimit |
| `backend/src/lib/s3.ts` | Wasabi client + call increment after upload |
| `backend/src/api/controllers/auth.controller.ts` | Include storage quota on login/`me` |
| `backend/src/api/controllers/super-admin.controller.ts` | Return/update limit on tenant APIs |
| `frontend/lib/auth.tsx` | Type + expose storage fields on User |
| `frontend/app/(dashboard)/layout.tsx` | Soft-warn banner |
| `frontend/app/(super-admin)/super-admin/tenants/[id]/page.tsx` | Edit limit (GB) |

---

### Task 1: Prisma schema + migration

**Files:**
- Modify: `backend/prisma/schema.prisma` (`model Tenant`)
- Create: `backend/prisma/migrations/20260812160000_tenant_storage_quota/migration.sql`

- [x] **Step 1: Add fields to Tenant**

```prisma
  storageLimitBytes BigInt @default(5368709120) // 5 GiB
  storageUsedBytes  BigInt @default(0)
```

- [x] **Step 2: Write migration SQL**

```sql
-- AlterTable
ALTER TABLE "Tenant" ADD COLUMN "storageLimitBytes" BIGINT NOT NULL DEFAULT 5368709120;
ALTER TABLE "Tenant" ADD COLUMN "storageUsedBytes" BIGINT NOT NULL DEFAULT 0;
```

- [x] **Step 3: Run `npx prisma generate` in `backend/`**

- [x] **Step 4: Commit** (deferred — commit with rest of feature when requested)

---

### Task 2: Env + Wasabi S3 client + quota service

**Files:**
- Modify: `backend/src/config/env.ts`
- Modify: `backend/.env.example`
- Create: `backend/src/services/storage-quota.service.ts`
- Modify: `backend/src/lib/s3.ts`

- [ ] **Step 1: Add optional endpoint to env schema**

```ts
AWS_S3_ENDPOINT: z.string().url().optional().or(z.literal("")),
```

Normalize empty string to `undefined` after parse if needed.

- [ ] **Step 2: Update `.env.example`**

```
# Wasabi (S3-compatible). Set endpoint to cut over from AWS S3, e.g. https://s3.ap-southeast-1.wasabisys.com
AWS_ACCESS_KEY_ID=
AWS_SECRET_ACCESS_KEY=
AWS_S3_BUCKET=
AWS_REGION=ap-southeast-1
AWS_S3_ENDPOINT=
```

- [ ] **Step 3: Create `storage-quota.service.ts`**

```ts
import { prisma } from "../lib/prisma";
import { logger } from "../utils/logger";

export const DEFAULT_STORAGE_LIMIT_BYTES = 5n * 1024n * 1024n * 1024n; // 5 GiB

export function parseTenantIdFromStorageKey(key: string): string | null {
  const m = /^tenants\/([^/]+)\//.exec(key);
  return m?.[1] ?? null;
}

export function toQuotaNumber(value: bigint | number | string): number {
  return Number(value);
}

export function buildQuotaPayload(used: bigint | number, limit: bigint | number) {
  const storageUsedBytes = toQuotaNumber(used);
  const storageLimitBytes = toQuotaNumber(limit);
  return {
    storageUsedBytes,
    storageLimitBytes,
    storageOverLimit: storageUsedBytes >= storageLimitBytes,
  };
}

export async function getQuota(tenantId: string) {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { storageUsedBytes: true, storageLimitBytes: true },
  });
  if (!tenant) return null;
  return buildQuotaPayload(tenant.storageUsedBytes, tenant.storageLimitBytes);
}

export async function incrementUsage(tenantId: string, bytes: number): Promise<void> {
  if (!tenantId || bytes <= 0) return;
  try {
    await prisma.tenant.update({
      where: { id: tenantId },
      data: { storageUsedBytes: { increment: BigInt(bytes) } },
    });
  } catch (err) {
    logger.error(`storage quota increment failed for ${tenantId}: ${err}`);
  }
}

export async function setStorageLimit(tenantId: string, storageLimitBytes: number) {
  if (!Number.isFinite(storageLimitBytes) || storageLimitBytes <= 0) {
    throw new Error("storageLimitBytes must be a positive number");
  }
  return prisma.tenant.update({
    where: { id: tenantId },
    data: { storageLimitBytes: BigInt(Math.floor(storageLimitBytes)) },
    select: { id: true, storageLimitBytes: true, storageUsedBytes: true },
  });
}
```

- [ ] **Step 4: Update `s3.ts` client + upload hook**

Configure client:

```ts
export const s3Client = new S3Client({
  region: env.AWS_REGION,
  credentials: {
    accessKeyId: env.AWS_ACCESS_KEY_ID,
    secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
  },
  ...(env.AWS_S3_ENDPOINT
    ? { endpoint: env.AWS_S3_ENDPOINT, forcePathStyle: true }
    : {}),
});
```

After successful mock write and successful PutObject, before return:

```ts
const tenantId = parseTenantIdFromStorageKey(key);
if (tenantId) {
  await incrementUsage(tenantId, body.length);
}
```

Keep `upload` / `getBuffer` / `getPresignedUrl` signatures unchanged.

- [ ] **Step 5: Commit**

```bash
git add backend/src/config/env.ts backend/.env.example backend/src/services/storage-quota.service.ts backend/src/lib/s3.ts
git commit -m "Point S3 client at Wasabi and track tenant storage usage."
```

---

### Task 3: Auth + super-admin APIs

**Files:**
- Modify: `backend/src/api/controllers/auth.controller.ts`
- Modify: `backend/src/api/controllers/super-admin.controller.ts`

- [ ] **Step 1: Include quota on login and `me`**

On login (when `user.tenantId`) and `me` (when `req.user.tenantId`), call `getQuota` and add `storageQuota` object to the JSON response (alongside `subscriptionAccess`).

Login user payload / me:

```ts
storageQuota: quota // { storageUsedBytes, storageLimitBytes, storageOverLimit } | null
```

- [ ] **Step 2: Extend `getTenant` / `listTenants` / `updateTenant`**

Return `storageUsedBytes`, `storageLimitBytes`, `storageOverLimit` on get/list.

In `updateTenant`, accept optional `storageLimitBytes`; validate `> 0`; use `setStorageLimit` or prisma update; return updated quota fields.

- [ ] **Step 3: Commit**

```bash
git add backend/src/api/controllers/auth.controller.ts backend/src/api/controllers/super-admin.controller.ts
git commit -m "Expose and update tenant storage quotas via auth and super-admin APIs."
```

---

### Task 4: Frontend soft-warn + super-admin limit editor

**Files:**
- Modify: `frontend/lib/auth.tsx`
- Modify: `frontend/app/(dashboard)/layout.tsx`
- Modify: `frontend/app/(super-admin)/super-admin/tenants/[id]/page.tsx`

- [ ] **Step 1: Extend User type with `storageQuota`**

```ts
storageQuota?: {
  storageUsedBytes: number;
  storageLimitBytes: number;
  storageOverLimit: boolean;
} | null;
```

Ensure login and `/auth/me` both populate it (already on API).

- [ ] **Step 2: Soft-warn banner in dashboard layout**

When `user.storageQuota?.storageOverLimit`, show a non-blocking banner above main content (amber/warning text, not a hard block). Include used/limit in GB (1 decimal).

- [ ] **Step 3: Super-admin tenant overview — edit limit**

On overview tab: show used/limit GB; input for limit in GB; Save calls `PATCH /super-admin/tenants/:id` with `{ storageLimitBytes: Math.floor(gb * 1024**3) }`.

Extend `TenantDetail` interface with storage fields from GET.

- [ ] **Step 4: Commit**

```bash
git add frontend/lib/auth.tsx frontend/app/\(dashboard\)/layout.tsx frontend/app/\(super-admin\)/super-admin/tenants/\[id\]/page.tsx
git commit -m "Add storage over-limit banner and super-admin quota editor."
```

---

### Task 5: Verify

- [ ] **Step 1: `cd backend && npx tsc --noEmit`** (or project build) — expect no type errors related to new fields
- [ ] **Step 2: Sanity-check pure helpers via ts-node one-liner** — `parseTenantIdFromStorageKey` and `buildQuotaPayload`
- [ ] **Step 3: Confirm facade exports unchanged** — grep callers still import `upload`/`getBuffer`/`getPresignedUrl`

---

## Spec coverage checklist

| Spec requirement | Task |
|------------------|------|
| Wasabi endpoint + path-style | 2 |
| Keep facade + key layout | 2 (no caller changes) |
| Default 5GB | 1 |
| Soft warn, never reject | 2–4 |
| Super-admin only limit change | 3–4 |
| Fresh cutover (no migration job) | N/A (config only) |
| Increment after successful upload | 2 |
| Auth + banner | 3–4 |
