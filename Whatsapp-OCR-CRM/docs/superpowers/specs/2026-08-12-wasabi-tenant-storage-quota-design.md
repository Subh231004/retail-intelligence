# Wasabi Tenant Storage Quota — Design Spec

**Date:** 2026-08-12  
**Status:** Approved  
**Approach:** Wasabi via existing S3 SDK facade + DB quota counters on `Tenant` (soft warn)

## Problem

Object storage is wired to AWS S3 through a single facade (`backend/src/lib/s3.ts`) with no custom endpoint. There is no per-tenant storage limit or usage tracking. We need Wasabi as the object store, tenant-scoped folder layout, a default 5GB quota, and platform-admin ability to change limits — without breaking callers that depend on `upload` / `getBuffer` / `getPresignedUrl` or existing key strings.

## Goals

1. Cut over object storage from AWS S3 to **Wasabi** (S3-compatible), starting fresh (no dual-read, no migration job).
2. Keep the facade API and DB-stored object keys intact so OCR, WhatsApp, quotations, galleries, settings, and file proxies keep working.
3. Structure (and keep) keys as `tenants/{tenantId}/…`.
4. Default **5GB** storage limit per tenant; **super admin only** can change the limit.
5. **Soft warn** when over limit — never reject uploads (including WhatsApp inbound).
6. Surface usage + over-limit flag to tenant UI and editable limit on super-admin tenant detail.

## Non-goals

- Migrating or dual-reading existing AWS S3 objects.
- Hard-blocking uploads at quota.
- Tenant/self-service limit changes.
- `DeleteObject` / decrements on file delete (deletes still orphan objects today).
- Per-user or nested “workspace” quotas (tenant == workspace for this product).
- Rewriting callers away from the S3 facade.

## Decisions (from brainstorming)

| Topic | Choice |
|-------|--------|
| Scope unit | Per **tenant** (A) |
| Over-limit behavior | Soft warn — allow uploads (B) |
| Who changes limit | Platform / **SUPER_ADMIN** only (A) |
| Existing S3 data | Cutover / start fresh (A) |
| Implementation approach | Wasabi endpoint + DB counters (Approach 1) |

## Existing systems (context)

### Storage facade

- `backend/src/lib/s3.ts`: `S3Client`, `upload`, `getPresignedUrl`, `getBuffer`
- Mock mode: empty/placeholder/mock access keys → local `backend/uploads/<key>`
- Env today: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_S3_BUCKET`, `AWS_REGION` (no endpoint)

### Key layout (already in use — preserve)

```
tenants/{tenantId}/uploads/ocr/...
tenants/{tenantId}/uploads/whatsapp/...
tenants/{tenantId}/quotations/...
tenants/{tenantId}/settings/...
tenants/{tenantId}/galleries/...
```

Helper: `tenantS3Prefix(tenantId)` → `tenants/{tenantId}` in `tenant.service.ts`.  
Access: `file-access.service.ts` allows prefix match + legacy DB key fallback.

### Admin surface

- Role `SUPER_ADMIN`, routes under `/api/super-admin`, UI under `frontend/app/(super-admin)/`
- Tenant detail: `frontend/app/(super-admin)/super-admin/tenants/[id]/page.tsx`

## Architecture

```
Callers (OCR, WhatsApp, quotation, gallery, settings, public PDF)
        │
        ▼
  lib/s3.ts  ── PutObject / GetObject / presign ──► Wasabi bucket
        │
        │ on successful upload (key = tenants/{id}/…)
        ▼
  Tenant.storageUsedBytes += body.length
        │
        ▼
  Auth / tenant payload → { storageUsedBytes, storageLimitBytes, storageOverLimit }
        │
        ▼
  Dashboard soft-warn banner | Super-admin edits storageLimitBytes
```

**Provider config:** Keep `@aws-sdk/client-s3`. Add optional `AWS_S3_ENDPOINT` (Wasabi HTTPS endpoint). When set, configure client with `endpoint`, `forcePathStyle: true`, and existing credentials/bucket/region. Mock mode behavior unchanged.

**Env naming:** Keep `AWS_*` prefixes + new `AWS_S3_ENDPOINT` so deploy scripts and mental model stay simple. Document Wasabi values in `.env.example`.

## Data model

```prisma
model Tenant {
  // existing fields…
  storageLimitBytes BigInt @default(5368709120) // 5 GiB
  storageUsedBytes  BigInt @default(0)
}
```

- New tenants get 5GB via Prisma default (and provisioning should not override unless intentional).
- Existing tenants: migration sets the same default; `storageUsedBytes` starts at `0` (fresh Wasabi bucket).
- Use `BigInt` in Prisma. Quotas stay well below `Number.MAX_SAFE_INTEGER`, so JSON APIs return **numbers (bytes)**. Super-admin UI edits GB and converts to bytes before PATCH.

## Components

| Piece | Responsibility |
|-------|----------------|
| `lib/s3.ts` | Wasabi client config; after successful upload, parse `tenants/{tenantId}/` and increment usage |
| `services/storage-quota.service.ts` | `getQuota`, `isOverLimit`, `setLimit`, `incrementUsage`; centralize default constant `DEFAULT_STORAGE_LIMIT_BYTES` |
| `config/env.ts` + `.env.example` | Optional `AWS_S3_ENDPOINT` |
| Prisma migration | Add two BigInt columns on `Tenant` |
| Super-admin tenant GET/PATCH | Expose and update `storageLimitBytes` |
| Auth / me (or dedicated quota endpoint) | Include quota fields for logged-in tenant users |
| Super-admin tenant UI | Edit limit in GB |
| Dashboard layout | Soft warning banner when `storageOverLimit` |

## Data flow

1. **Upload:** Caller builds key under `tenants/{tenantId}/…` → `upload(key, body, contentType)` → Wasabi (or mock disk) → on success, `incrementUsage(tenantId, body.length)`.
2. **Quota read:** Tenant session/load returns `{ storageUsedBytes, storageLimitBytes, storageOverLimit: used >= limit }`.
3. **Soft warn:** If over limit, UI shows a non-blocking banner; uploads continue.
4. **Admin raise limit:** Super-admin PATCH → `storageLimitBytes` updated → next tenant load clears warning if now under limit.
5. **Keys without tenant prefix:** Do not increment (should not occur for new writes; legacy keys are read-only concern).

## Error handling

- Wasabi/SDK upload failures: unchanged — throw; **do not** increment usage.
- Increment failure after successful PutObject: log error; do **not** roll back the object (prefer slightly under-counted usage over failed UX). Optional retry/log for ops.
- Invalid admin limit (≤ 0 or non-numeric): `400` with clear message.
- Mock mode: still increment usage so local/dev soft-warn can be tested.

## Testing

- Unit: quota helpers (`isOverLimit`, default 5GB); key → tenantId parsing.
- Unit/integration: `upload` increments `storageUsedBytes` by buffer length; failed upload does not increment.
- API: super-admin PATCH limit; tenant payload includes over-limit flag when used ≥ limit.
- Manual: configure Wasabi endpoint in `.env`, upload OCR/settings file, confirm object under `tenants/{id}/…` and usage bump; set limit below used and confirm banner without upload rejection.

## Rollout

1. Create empty Wasabi bucket; set env (keys, bucket, region, endpoint).
2. Deploy schema migration + code.
3. Accept that prior S3 objects are not available unless operated outside this change.
4. Monitor usage counters vs Wasabi console periodically; no automated reconcile in v1.

## Out of scope follow-ups (optional later)

- Decrement on delete / orphan cleanup.
- Reconcile job via `ListObjectsV2` under `tenants/{id}/`.
- Hard block mode as a plan feature.
