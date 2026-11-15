# Retail OS — AI WhatsApp OCR CRM

Multi-tenant SaaS CRM that captures WhatsApp product enquiries, extracts electrical and hardware products from text, handwritten slips, PDFs and voice notes using AI, generates GST quotations, and sends them back — all from one real-time dashboard.

Any number of businesses can run on a single deployment: each tenant gets its own users, inventory, customers, WhatsApp number, branding, storage quota and subscription. There is no hardcoded tenant or company profile — everything is configured per business at runtime.

---

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | Next.js 14 (App Router, TypeScript), Tailwind CSS, Radix UI, TanStack Query |
| Backend | Node.js + Express (TypeScript) |
| ORM | Prisma |
| Database | PostgreSQL 15 + pgvector |
| Cache / Queue | Redis + BullMQ |
| File Storage | Wasabi / S3 (AWS SDK v3, presigned URLs) |
| OCR / LLM | Google Gemini 2.5 Flash (vision + text) via OpenRouter or direct Gemini |
| Embeddings | `gemini-embedding-001` + pgvector for product matching |
| Voice | Whisper large-v3 via OpenRouter |
| WhatsApp | MSG91 WhatsApp Business API (per-tenant credentials) |
| Billing | Razorpay subscriptions and autopay |
| Quotation render | PDFKit (PDF) + Tally XML export |
| Auth | JWT (httpOnly cookies, refresh + revoke) |
| Real-time | Socket.IO |
| Styling | Tailwind CSS + shadcn-style component system |

---

## Getting started

### 1. Spin up database and Redis

```bash
docker compose up -d
```

| Service | Host port | Container |
|---|---|---|
| PostgreSQL 15 + pgvector | `5434` | `whatsapp_crm_postgres` |
| Redis 7 | `6381` | `whatsapp_crm_redis` |

### 2. Configure environment variables

Copy `backend/.env.example` to `backend/.env` and fill in the values you need:

```env
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5434/whatsapp_crm
REDIS_URL=redis://127.0.0.1:6381
JWT_SECRET=<64 hex chars>
JWT_REFRESH_SECRET=<64 hex chars>
PORT=4000
FRONTEND_URL=http://localhost:3000
NODE_ENV=development
```

Integration keys (Gemini/OpenRouter, MSG91, Wasabi S3, Razorpay, Gmail SMTP) are optional at boot — the features that need them report a configuration error only when used. All values are validated by Zod in `backend/src/config/env.ts`.

### 3. Migrate and seed

```bash
cd backend
npm install
npx prisma migrate dev
npx prisma db seed
```

The seed creates **only** the platform-level super admin — no tenants, no demo products. Defaults:

| Email | Password |
|---|---|
| `superadmin@example.com` | `SuperAdmin@1234` |

Override them with `SUPER_ADMIN_EMAIL` / `SUPER_ADMIN_PASSWORD` before seeding.

### 4. Run both apps

```bash
# backend — http://localhost:4000
cd backend && npm run dev

# frontend — http://localhost:3000
cd frontend && npm install && npm run dev
```

In development the Next.js server rewrites `/api/*` and `/webhooks/*` to the backend, so the dashboard talks to the API through its own origin. In production Nginx/Apache proxies those paths directly.

---

## Onboarding a tenant

1. Sign in as super admin at `/super-admin`.
2. Create the tenant, choose a plan and storage quota.
3. The tenant's admin sets its business profile, branding, WhatsApp (MSG91) credentials and message templates in **Settings**.
4. Staff users are created per tenant and see only that tenant's data.

---

## Project structure

```
backend/
  prisma/            schema.prisma, migrations, seed.ts
  src/
    api/             routes, controllers, middlewares (tenant context, RBAC, subscription guards)
    config/          Zod-validated env
    jobs/            BullMQ queues, workers, cron automations
    lib/             Prisma, Redis, S3, Gemini, MSG91, Razorpay, PDF, Tally
    repositories/    tenant-scoped data access
    services/        OCR, matching, quotations, billing, storage, AI, learning
frontend/
  app/               (auth) · (dashboard) · (super-admin) · kiosk
  components/        UI system and feature components
deploy/              deploy scripts, PM2 ecosystem, prod compose
docs/                architecture and implementation notes
```

---

## Scripts

**Backend**

| Script | Purpose |
|---|---|
| `npm run dev` | Dev server with nodemon |
| `npm run build` | Prisma generate + TypeScript build |
| `npm start` | Run `dist/server.js` |
| `npm run prisma:migrate` | Apply migrations |
| `npm run reseed` | Re-seed and rebuild embeddings |
| `npm test` | Test suite |

**Frontend**

| Script | Purpose |
|---|---|
| `npm run dev` | Dev server |
| `npm run build` | Production build |
| `npm start` | Serve the build on port 3000 |

---

Full project overview, environment variable reference and deployment guide: see the [root README](../README.md).
