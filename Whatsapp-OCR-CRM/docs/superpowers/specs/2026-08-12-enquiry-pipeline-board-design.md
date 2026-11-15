# Enquiry Pipeline Board — Design Spec

**Date:** 2026-08-12  
**Status:** Implemented (2026-08-12)  
**Approach:** Dedicated `pipelineStage` on `Enquiry` + `/enquiries` Kanban (mirrors Customers CRM board)

## Problem

The Customers board (`/crm`) tracks **customer** CRM stages (`Lead` → … → `Closed` / `Lost`). Enquiry workflow statuses (`WAITING` … `SENT`, `IGNORED`, `FAILED`) track OCR/ops, not sales follow-up per inquiry.

There is no enquiry list/Kanban. Teams need to track each inquiry from receipt through quotation, follow-up, negotiation, and win/loss — with customer context on the card — while excluding ignored messages and recovering failed jobs from the board.

## Goals

1. Kanban board of enquiries with connected customer details (UI/UX aligned with `/crm`).
2. Sales pipeline per enquiry, independent of customer CRM stage.
3. Workflow `status` shown as a badge on each card.
4. Exclude `IGNORED`; include `FAILED` in the enquiry’s current pipeline column with **Retry**.
5. Drag-and-drop stage moves with confirmation modal + “Don’t show again”.
6. “Send to another customer” on enquiry detail: checkbox-confirmed full content clone as a separate enquiry.

## Non-goals

- Syncing customer `stage` when an enquiry is Won/Lost.
- Drag-and-drop on the Customers board.
- Replacing or collapsing OCR `EnquiryStatus` into sales stages.
- Showing `IGNORED` enquiries on the board.

## Existing systems (context)

### Enquiry workflow (`Enquiry.status`)

| Status | Role |
|--------|------|
| `WAITING` | Collecting inbound parts |
| `PROCESSING` | OCR batch running |
| `DRAFT` | Inventory matched, editable |
| `REVIEW` | Edited / needs review |
| `FINALIZED` | Locked for quotation |
| `SENT` | Quotation sent |
| `IGNORED` | Not inventory-related |
| `FAILED` | Processing error (`processingError`) |

Existing retry: `POST /enquiries/:id/retry-batch` (already used on enquiry detail).

### Customer CRM stages (`Customer.stage`)

`Lead` → `Contacted` → `Proposal` → `Negotiation` → `Closed` → `Lost`  
Board: `/crm` with select-based stage changes (no DnD). Unchanged by this feature.

## Data model

### New Prisma enum + fields on `Enquiry`

```prisma
enum EnquiryPipelineStage {
  New
  Quoted
  Follow_up   // stored as Follow_up or map "Follow-up" in API; UI label "Follow-up"
  Negotiation
  Won
  Lost
}

model Enquiry {
  // existing fields…
  pipelineStage       EnquiryPipelineStage @default(New)
  clonedFromEnquiryId String?
  clonedFrom          Enquiry?  @relation("EnquiryClones", fields: [clonedFromEnquiryId], references: [id])
  clones              Enquiry[] @relation("EnquiryClones")

  @@index([tenantId, pipelineStage, updatedAt])
}
```

**Naming note:** Prisma enum members cannot contain hyphens. Use `Follow_up` in the DB/enum and map to UI label `"Follow-up"` in `frontend/lib/enquiry-pipeline-stages.ts` (same pattern as display labels elsewhere).

### Board filter

- **Exclude:** `status = IGNORED`
- **Include:** all other statuses, including `FAILED`
- `FAILED` cards remain in whatever `pipelineStage` they currently have (typically `New`)

### Auto stage on quotation send

When quotation send sets workflow `status = SENT`:

- If `pipelineStage === New` → set `pipelineStage = Quoted`
- If already `Quoted`, `Follow-up`, `Negotiation`, `Won`, or `Lost` → **do not** change stage

Customer `stage` is never updated by enquiry pipeline changes.

## APIs

### `GET /enquiries/board`

Query params: `q` (optional search: customer name/phone/company/enquiry id), optional `stage` for column pagination.

Response items include at least:

- Enquiry: `id`, `status`, `pipelineStage`, `processingError`, `createdAt`, `updatedAt`, item count
- Customer: `id`, `name`, `company`, `phone`
- Flags: `canRetry` (`status === FAILED`)

Exclude `IGNORED`. Tenant-scoped.

### `PATCH /enquiries/:id/pipeline-stage`

Body: `{ stage: EnquiryPipelineStage }`  
Validates stage; optimistic-friendly; returns updated enquiry.

### `POST /enquiries/:id/retry-batch`

Reuse existing endpoint. Board Retry button calls this; on success, refresh card (status leaves `FAILED`).

### `POST /enquiries/:id/clone-to-customer`

Body: `{ customerId: string, confirmed: true }`  
Requires `confirmed: true`. Creates a **new** enquiry; original unchanged.

**Clone rules:**

| Field / relation | Behavior |
|------------------|----------|
| `customerId` | Target customer |
| `conversationId` | Existing conversation for that customer in tenant, or create via existing conversation helpers |
| `pipelineStage` | `New` |
| `status` | `DRAFT` |
| `EnquiryItem` | Deep copy all rows |
| GST / billing / `sourceData` | Copy |
| Images / parts | Content copy (URLs / text); **do not** reuse unique `messageId` FKs — cloned media is not the same WhatsApp message |
| Quotation | Not copied |
| `clonedFromEnquiryId` | Source enquiry id |

Same-customer clone is allowed (explicit separate enquiry).

## Frontend

### Route & nav

- Page: `frontend/app/(dashboard)/enquiries/page.tsx` (board index; detail remains `/enquiries/[id]`)
- Sidebar: **Enquiries** near Customers in `layout.tsx`

### Shared constants

`frontend/lib/enquiry-pipeline-stages.ts`:

- Ordered stages: `New`, `Quoted`, `Follow-up`, `Negotiation`, `Won`, `Lost`
- Column/card color tokens (parallel to `crm-stages.ts`, distinct enough to tell boards apart)

### Board UX (mirror `/crm`)

- Kanban / list toggle, search, horizontal columns (~300px), per-column counts, infinite scroll pattern like `pipeline-column.tsx`
- **Card:** customer name/company, phone, workflow status badge, item count, relative time; if `FAILED`, prominent failed badge + **Retry** button (stop propagation so Retry doesn’t navigate)
- Click card (non-Retry) → `/enquiries/[id]`

### Drag and drop

- Drag card across columns
- On drop to a different stage: open confirm modal (“Move enquiry to {Stage}?”) with from→to, customer name
- Checkbox: **Don’t show again** → persist in `localStorage` key `enquiry-pipeline-dnd-skip-confirm`
- If skip flag set: apply immediately
- Optimistic update; rollback + toast on failure
- Same-column drop: no-op

List view: stage select allowed for accessibility (optional but recommended).

### Clone UI (detail only)

Enquiry detail action: **Send to another customer**

1. Customer picker  
2. Copy: creates a separate enquiry; original unchanged  
3. Required checkbox before confirm  
4. Toast + link/navigate to new enquiry

## Component sketch

```
/enquiries (page)
  ├── search + view toggle
  ├── EnquiryPipelineColumn[] (kanban)
  │     └── EnquiryCard (DnD source, badge, Retry)
  ├── list table (optional mode)
  └── StageMoveConfirmDialog (don’t show again)

/enquiries/[id]
  └── CloneToCustomerDialog (checkbox + customer picker)
```

Backend: extend enquiry controller/routes; migration for `pipelineStage` + `clonedFromEnquiryId`; hook auto-Quoted in quotation send path.

## Edge cases

| Case | Behavior |
|------|----------|
| Failed retry succeeds | Card badge updates; stays in same pipeline column until user moves it |
| Failed retry fails | Toast; card remains `FAILED` |
| Manual move to Won/Lost | No customer stage change; no automation side effects from customer Lost/Closed |
| DnD while offline / 4xx | Revert card; toast |
| Clone without conversation | Create conversation using existing service patterns |
| Image `messageId` uniqueness | Cloned images omit or null message link; store `imageUrl` (schema tweak if `messageId` must become optional for clones) |

## Acceptance criteria

1. `/enquiries` board shows non-ignored enquiries in six sales columns with customer details and workflow badges.  
2. `FAILED` enquiries appear in their `pipelineStage` column with Retry calling `retry-batch`.  
3. `IGNORED` never listed on the board.  
4. DnD moves stage after confirm; “Don’t show again” skips future confirms in that browser.  
5. Sending quotation on `New` moves stage to `Quoted`; later stages are not pulled back.  
6. Clone-to-customer requires checkbox; creates full content clone at `New`/`DRAFT`; original unchanged.  
7. Customer CRM stage unchanged by enquiry Won/Lost.  
8. Kanban ↔ list and search work; card click opens detail.

## Decisions log

| Topic | Decision |
|-------|----------|
| Column model | Sales pipeline + workflow badge (Approach A / implementation approach 1) |
| Columns | New → Quoted → Follow-up → Negotiation → Won → Lost |
| Auto Quoted | Only when current stage is `New` |
| Ignored / Failed | Exclude Ignored; include Failed in pipeline column + Retry |
| Customer sync | None |
| Stage UX | Drag-and-drop + confirm + don’t-show-again |
| Clone entry | Enquiry detail only |
| Clone payload | Full content clone (items, billing, image/part content copies) |
| Failed on board | Same pipeline column; `FAILED` badge + Retry via existing `retry-batch` |
|