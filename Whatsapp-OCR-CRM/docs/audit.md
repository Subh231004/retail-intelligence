# AI Pipeline Audit — WhatsApp OCR CRM

**Scope:** End-to-end audit of inquiry intake, OCR, product matching/scoring, human approval, WhatsApp send/resend, learning, aliases, and vector embeddings.  
**Primary stack:** Node/TypeScript Express (`backend/src`) · Prisma/Postgres · BullMQ/Redis · Gemini (Vision + text + embeddings) · MSG91 WhatsApp  
**Schema:** `backend/prisma/schema.prisma`  
**Audit date:** 2026-08-11

---

## Table of contents

1. [System overview](#1-system-overview)
2. [Enquiry status machine](#2-enquiry-status-machine)
3. [Inbound inquiry flows](#3-inbound-inquiry-flows)
4. [Image grouping (multi-image)](#4-image-grouping-multi-image)
5. [Queue architecture & enqueuing](#5-queue-architecture--enqueuing)
6. [OCR parsing](#6-ocr-parsing)
7. [Product extraction](#7-product-extraction)
8. [Matching & scoring pipeline](#8-matching--scoring-pipeline)
9. [Ignore flow](#9-ignore-flow)
10. [Human review & approval (finalize)](#10-human-review--approval-finalize)
11. [New vs existing products](#11-new-vs-existing-products)
12. [Quotation generation](#12-quotation-generation)
13. [WhatsApp send & resend](#13-whatsapp-send--resend)
14. [Learning system](#14-learning-system)
15. [Alias mapping](#15-alias-mapping)
16. [Vector embeddings](#16-vector-embeddings)
17. [Feedback loops](#17-feedback-loops)
18. [API cheat sheet](#18-api-cheat-sheet)
19. [Key file index](#19-key-file-index)
20. [Config thresholds](#20-config-thresholds)
21. [Lead creation & CRM pipeline](#21-lead-creation--crm-pipeline)
22. [Enquiry ↔ lead stage interplay](#22-enquiry--lead-stage-interplay)
23. [Automation system overview](#23-automation-system-overview)
24. [Automation rules (screen catalog)](#24-automation-rules-screen-catalog)
25. [Automation cancel / skip matrix](#25-automation-cancel--skip-matrix)
26. [Related outbound templates (not automation rules)](#26-related-outbound-templates-not-automation-rules)

---

## 1. System overview

The live pipeline turns WhatsApp (or staff-uploaded) order text/images into draft enquiries, lets staff correct line items, finalizes into a PDF quotation, and sends it via WhatsApp template. Corrections feed a learning store, aliases, and embeddings so future OCR lines match faster and more accurately.

```mermaid
flowchart TB
  subgraph INTAKE["INTAKE"]
    WA[MSG91 Webhook<br/>POST /api/webhooks/msg91]
    SIM[Simulate inbound]
    STAFF[Staff OCR upload<br/>POST /api/ocr/process]
    MANUAL[Manual enquiry<br/>POST /api/enquiries]
  end

  subgraph QUEUES["BULLMQ"]
    INQ[inboundQueue]
    OCR[ocrQueue]
    BATCH[inquiryBatchQueue]
    SCORE[inventoryScoreQueue]
    QUOTE[quotationQueue]
    WAQ[whatsappQueue]
    EMB[embedProductQueue]
  end

  subgraph AI["AI LAYER"]
    GCV[Gemini Vision OCR<br/>lib/gcv.ts]
    EXT[Product extraction<br/>Gemini structured JSON]
    MATCH[Quotation pipeline<br/>learn → cache → trigram → AI → vector]
  end

  subgraph HUMAN["HUMAN GATE"]
    DRAFT[DRAFT enquiry]
    REVIEW[Staff edit → REVIEW]
    FIN[Finalize → FINALIZED]
  end

  subgraph OUT["OUTBOUND"]
    PDF[PDF quotation]
    SEND[Send WhatsApp template]
    LEARN[Learning + aliases + embeddings]
  end

  WA --> |text or image| BATCH
  STAFF --> INQ
  MANUAL --> DRAFT

  INQ --> OCR --> GCV --> SCORE
  BATCH --> GCV --> SCORE
  SCORE --> EXT --> MATCH
  MATCH -->|items found| DRAFT
  MATCH -->|zero items| IGN[IGNORED]
  DRAFT --> REVIEW --> FIN
  FIN --> QUOTE --> PDF --> SEND
  FIN --> LEARN
  LEARN --> EMB
```

### Master end-to-end dataflow

```mermaid
sequenceDiagram
  autonumber
  participant C as Customer WhatsApp
  participant M as MSG91
  participant API as Express API
  participant R as Redis/BullMQ
  participant S3 as S3
  participant G as Gemini
  participant DB as Postgres
  participant Staff as Staff UI

  C->>M: Image / text order
  M->>API: Webhook POST /api/webhooks/msg91
  API->>DB: Upsert customer, conversation, message
  alt WhatsApp text or image
    API->>S3: Store media if image
    API->>DB: WAITING enquiry + EnquiryPart(s)
    API->>R: Delay inquiryBatchQueue (60s)
    R->>API: processBatch
    API->>S3: Load image pages if any
    API->>G: Vision OCR per image (skip if text-only)
    API->>R: inventoryScoreQueue (enquiryId)
  else Staff OCR
    API->>R: inboundQueue → ocrQueue
    R->>G: Vision OCR
    R->>R: inventoryScoreQueue (create enquiry)
  end
  R->>G: Extract products (structured JSON)
  R->>DB: Match inventory (learn/cache/SQL/AI/vector)
  alt Matched items > 0
    R->>DB: Enquiry DRAFT + EnquiryItems
  else No matches
    R->>DB: Enquiry IGNORED
  end
  Staff->>API: PUT /enquiries/:id (corrections)
  API->>DB: Status REVIEW + learnFromCorrections
  Staff->>API: POST /enquiries/:id/finalize
  API->>DB: Create new inventory if needed
  API->>DB: learnFromEnquiry + stock decrement + FINALIZED
  API->>R: quotationQueue → PDF to S3
  Staff->>API: POST /quotations/:id/send
  API->>M: Template + PDF document
  API->>DB: Enquiry SENT, quotation.sentAt
```

---

## 2. Enquiry status machine

```prisma
enum EnquiryStatus {
  WAITING | PROCESSING | DRAFT | REVIEW | FINALIZED | SENT | IGNORED | FAILED
}
```

```mermaid
stateDiagram-v2
  [*] --> WAITING: WhatsApp image(s) grouped
  WAITING --> PROCESSING: claimWaitingEnquiry / batch job
  PROCESSING --> DRAFT: inventoryScore ≥1 matched row
  PROCESSING --> IGNORED: zero matched rows
  PROCESSING --> FAILED: OCR / pipeline error

  [*] --> DRAFT: Text webhook / staff OCR with matches
  [*] --> IGNORED: Text/OCR with no matches

  DRAFT --> REVIEW: PUT /enquiries/:id (edit)
  DRAFT --> FINALIZED: POST /:id/finalize
  REVIEW --> FINALIZED: POST /:id/finalize
  FINALIZED --> SENT: POST /quotations/:id/send

  IGNORED --> DRAFT: POST /:id/reparse (if matches found)
  FAILED --> PROCESSING: POST /:id/retry-batch

  note right of IGNORED
    Locked: cannot edit or finalize.
    Reparse is the recovery path.
  end note
```

| Status | Meaning |
|--------|---------|
| `WAITING` | Collecting WhatsApp text/images inside 60s grouping window |
| `PROCESSING` | Batch/single OCR + inventory scoring in progress |
| `DRAFT` | Pipeline produced line items; awaiting staff review |
| `REVIEW` | Staff edited items/GST/billing fields |
| `FINALIZED` | Approved; quotation PDF job enqueued |
| `SENT` | Quotation PDF delivered via WhatsApp |
| `IGNORED` | No inventory-related products extracted/matched |
| `FAILED` | OCR or pipeline error; retryable via `retry-batch` |

---

## 3. Inbound inquiry flows

### 3.1 Entry points

| Source | Endpoint / trigger | Next hop |
|--------|-------------------|----------|
| WhatsApp inbound | `POST /api/webhooks/msg91` | `msg91Webhook` → `upsertInboundMessage` → `routeInboundProcessing` |
| Simulate | `POST /api/webhooks/simulate-inbound` | Same routing |
| Staff image OCR | `POST /api/ocr/process`, `/process-base64` | `inboundQueue` |
| Manual create | `POST /api/enquiries` | Direct `DRAFT` (no OCR) |

**Key files**
- `backend/src/api/controllers/webhook.controller.ts`
- `backend/src/services/inquiry-grouping.service.ts`
- `backend/src/api/controllers/ocr.controller.ts`
- `backend/src/api/controllers/enquiry.controller.ts`

### 3.2 Routing decision (webhook)

```mermaid
flowchart TD
  W[Webhook payload] --> T0[Resolve tenant by integrated number]
  T0 --> D{Dedup Redis / waMessageId<br/>/ 120s content+media?}
  D -->|duplicate| SKIP[Skip / return existing]
  D -->|new| U[Upsert Customer + Conversation<br/>+ WhatsappMessage tenant-scoped]
  U --> G[attachWhatsappInbound<br/>WAITING + EnquiryPart text/image]
  G --> SOCK[Socket: enquiry_waiting / enquiry_part_added]
```

Staff uploads still use `inboundQueue` immediately (no WAITING window).

### 3.3 Deduplication

- Redis keys for webhook event IDs (tenant-prefixed)
- `waMessageId` uniqueness on messages (per tenant)
- 120-second content/media duplicate window (`webhook-dedup.ts`)

---

## 4. Unified WhatsApp grouping (text + images)

Customers often send several photos and/or text lines of an order. The system **batches all WhatsApp text and images** per customer for 60 seconds before OCR/scoring.

**Config:** `INQUIRY_GROUPING_WINDOW_MS = 60_000` (`config/inquiry-grouping.ts`)

```mermaid
flowchart TD
  MSG1[Text or image arrives] --> LOCK[Redis lock t:tenantId:inquiry:group:lock:customerId]
  LOCK --> FIND{Open WAITING enquiry<br/>processAt > now?}
  FIND -->|no| NEW[Create Enquiry WAITING<br/>processAt = now+60s]
  FIND -->|yes| ATTACH[Attach EnquiryPart sequence++]
  NEW --> ATTACH
  NEW --> SCHED[Schedule Bull job processBatch<br/>delay = processAt - now]
  ATTACH --> MSG2[More parts within window]
  MSG2 --> ATTACH2[Same enquiry]
  ATTACH2 -.->|no reschedule| WAIT[Wait until processAt]
  WAIT --> CLAIM[claimWaitingEnquiry → PROCESSING]
  CLAIM --> CLASS{image count?}
  CLASS -->|0| TXT[Concat text parts]
  CLASS -->|1| ONE[Single Vision OCR + weave text]
  CLASS -->|2+| MULTI[Step-by-step OCR pages + weave text]
  TXT --> SCORE[inventoryScoreQueue with enquiryId]
  ONE --> SCORE
  MULTI --> SCORE
```

### Behaviour details

1. First WhatsApp text or image for a customer creates a `WAITING` enquiry and schedules `inquiryBatchQueue` job `processBatch` with delay.
2. Later parts within the window attach to the **same** enquiry; the delayed job is **not** rescheduled (timer stays on first `processAt`).
3. Redis customer lock (tenant-prefixed, TTL 5s) prevents race conditions.
4. Safety net: `inquiry-batch-poller.ts` every ~15s picks up expired `WAITING` enquiries if the Bull job was missed.
5. Idempotent: same `messageId` cannot create two `EnquiryPart` rows. Images also write `EnquiryImage` for UI compat.

### Single vs multiple after flush

| Parts after 60s | OCR | Score job payload |
|-----------------|-----|-------------------|
| Text only | Passthrough concat | `enquiryId` → update WAITING enquiry |
| Exactly 1 image (+ optional text) | Single Vision OCR | `enquiryId` → update |
| 2+ images (+ optional text) | Step-by-step `merge` with `--- Page N ---` | `enquiryId` → update |
| Staff OCR upload | Immediate `inboundQueue` → `ocrQueue` | Creates new enquiry (no WAITING) |

> WhatsApp traffic **always** waits the grouping window, including a single text or single image.


---

## 5. Queue architecture & enqueuing

Defined in `backend/src/jobs/queues.ts`, workers started from `backend/src/server.ts`.

```mermaid
flowchart LR
  subgraph STAFF["Staff OCR immediate"]
    A[inboundQueue<br/>processMessage ×3] --> B[ocrQueue<br/>processMessage ×1]
    B --> C[inventoryScoreQueue<br/>scoreProducts ×1]
  end

  subgraph WA["WhatsApp unified grouping"]
    D[attachWhatsappInbound] --> E[inquiryBatchQueue<br/>processBatch ×2]
    E --> C
  end

  subgraph POST["Post-approval"]
    F[quotationQueue<br/>generate ×2]
    G[whatsappQueue<br/>sendImage ×5]
    H[embedProductQueue<br/>syncEmbeddings ×3]
  end

  C --> |DRAFT/IGNORED| UI[Staff UI]
  UI --> F
  F --> SEND[POST /quotations/:id/send]
  SEND -.-> G
  UI --> H
```

| Queue | Job name | Worker | Purpose | Attempts |
|-------|----------|--------|---------|----------|
| `inboundQueue` | `processMessage` | `inbound.job.ts` | Route inbound → OCR | 3, exponential |
| `ocrQueue` | `processMessage` | `ocr.job.ts` | Vision OCR / text | 1 |
| `inventoryScoreQueue` | `scoreProducts` | `inventory-score.job.ts` | Extract + match + create/update enquiry | 1 |
| `inquiryBatchQueue` | `processBatch` | `inquiry-batch.job.ts` | Multi-image merge OCR | 2, fixed 3s |
| `quotationQueue` | `generate` | `quotation.job.ts` | PDF quotation | 2 |
| `whatsappQueue` | `sendImage` | `whatsapp.job.ts` | Async image send | 5 |
| `embedProductQueue` | `syncEmbeddings` | `embed-product.job.ts` | Aliases + vectors | 3 |
| `automationQueue` | (automation) | `automation.job.ts` | Follow-ups | 1 |

### OCR job state (Redis)

Key: `ocr:job:{jobId}` (`lib/ocr-job-state.ts`)

```
queued → ocr → inventory_score → done | failed | cancelled
```

Staff can poll `GET /api/ocr/:jobId`, retry `POST /api/ocr/:jobId/retry`, and cancel active jobs.

---

## 6. OCR parsing

### 6.1 Engine

Despite the filename `lib/gcv.ts` (historical Google Cloud Vision), runtime OCR is **Gemini Vision** via `detectDocumentText(buffer)`.

OCR confidence is a **heuristic** (`estimateConfidence`): based on text length, line count, and digit presence → roughly **0.30–0.98**. It is stored on the job for UI/debugging and is **not** used as a weight in product matching.

### 6.2 Single-image / text path

```mermaid
flowchart TD
  O[ocrWorker] --> T{msgType?}
  T -->|text| TXT[rawText = content<br/>confidence = 1.0]
  T -->|image / s3Key| BUF[getBuffer from S3]
  BUF --> VIS[detectDocumentText Gemini]
  VIS --> RT[rawText + ocrConfidence]
  TXT --> ENQ[inventoryScoreQueue.add scoreProducts]
  RT --> ENQ
```

### 6.3 Multi-image path (`mergeImageOcr`)

```mermaid
flowchart TD
  B[inquiryBatchWorker] --> C{status WAITING?}
  C -->|yes| CL[claimWaitingEnquiry → PROCESSING]
  C -->|already PROCESSING| GO[Continue]
  CL --> L[Load EnquiryImages ORDER BY pageNumber]
  L --> LOOP[For each image: S3 → Gemini Vision]
  LOOP --> JOIN["Concatenate:<br/>--- Page N ---\\n{text}"]
  JOIN --> AVG[ocrConfidence = mean of pages]
  AVG --> IQ[inventoryScoreQueue<br/>enquiryId + rawText]
```

---

## 7. Product extraction

**File:** `services/product-extraction.service.ts` → `extractProducts`

```mermaid
flowchart LR
  RAW[raw OCR text] --> PRE[prepareOcrText<br/>order-line-prepare.ts]
  PRE --> GEM[Gemini structured JSON<br/>getStructuredData / claude.ts facade]
  GEM --> ARR["[{ name, qty, unit, rate, raw, attributes }]"]
```

- Preprocessor cleans order lines, handles continuations / dimension fragments.
- One Gemini text call returns structured line items.
- Failures raise `ProductExtractionError` (may be retryable); inventory-score worker marks enquiry `FAILED` when `enquiryId` exists.

---

## 8. Matching & scoring pipeline

**Orchestrator:** `runQuotationPipeline` in `services/quotation-pipeline.service.ts`  
**Facade:** `extractAndMatchProducts` / `matchProductViaPipeline` in `matching.service.ts`

### 8.1 Full match waterfall

```mermaid
flowchart TD
  T[raw OCR text] --> P[prepareOcrText]
  P --> E[extractProducts Gemini]
  E --> EACH[For each extracted line<br/>concurrency = 4]

  EACH --> L{getLearnedMatch<br/>hitCount ≥ MIN_HITS?}
  L -->|yes + not rejected| R1["matchType alias<br/>confidence 0.98"]
  L -->|no / rejected| C{Redis getCachedMatch?}
  C -->|yes + not rejected| R2[cached score + matchType]
  C -->|no / rejected| S[searchInventory<br/>exact + pg_trgm]

  S --> V[selectCandidate]
  V -->|score ≥ 0.92| R3[SQL high-confidence]
  V -->|single candidate ≥ 0.65| R3
  V -->|ambiguous| AI[verifyInventoryMatch Gemini]
  AI -->|id| R3
  AI -->|none| NOUN{hasProductNoun<br/>+ embeddings enabled?}
  NOUN -->|yes| VEC[Batch embed + pgvector]
  NOUN -->|no| NEW[matchType new<br/>inventoryId null]
  VEC -->|sim ≥ 0.82| R4[matchType vector]
  VEC -->|fail| NEW

  R1 --> OUT[PipelineMatchedRow]
  R2 --> OUT
  R3 --> OUT
  R4 --> OUT
  NEW --> OUT
```

### 8.2 Trigram / SQL weighted score

**File:** `repositories/inventory.repository.ts` → `searchTopCandidates`

\[
\text{score} = 0.5 \cdot \text{sim}(\text{name}) + 0.35 \cdot \text{sim}(\text{best alias}) + 0.15 \cdot \text{sim}(\text{unit})
\]

Where `sim` is Postgres `pg_trgm` `similarity()`.

| Component | Weight | Source |
|-----------|--------|--------|
| Name similarity | **0.50** | `similarity(lower(name), query)` |
| Best alias similarity | **0.35** | `MAX(similarity(alias, query))` over `aliases[]` |
| Unit similarity | **0.15** | `similarity(unit, unitHint)` |

**Filters / boosts**
- Candidate pool requires `search_text % query` (trigram operator).
- Exact name or alias match via `findExactInventoryMatch` → **score = 1.0**.

### 8.3 Match-type resolution

```ts
nameScore/score >= 0.95 → "exact"
aliasScore >= nameScore && aliasScore >= 0.5 → "alias"
else → "fuzzy"
// after vector path → "vector"
// no inventory → "new"
```

### 8.4 Acceptance rules (`selectCandidate`)

| Condition | Action |
|-----------|--------|
| Top score **≥ 0.92** after false-positive filter | Auto-accept (SQL) |
| Exactly one candidate with score **≥ 0.65** | Auto-accept |
| Otherwise | Gemini `verifyInventoryMatch` over candidate pool |
| AI returns id | Accept as `aiVerified` |
| AI returns none | Fall through to vector (if noun present) or `new` |

**Thresholds** (`config/matching.ts`):
- `MATCH_CONFIDENCE_THRESHOLD = 0.65`
- `EMBEDDING_MATCH_THRESHOLD` default **0.82** (env)

### 8.5 False-positive guards (`shouldRejectMatch`)

**File:** `utils/match-validation.ts`

Reject if any of:
1. Query contains a **product-type noun** (tape, wire, mcb, switch, …) that the candidate name lacks.
2. Query looks like a dimension continuation but candidate has no product noun.
3. Token overlap **&lt; 0.34** and score **&lt; 0.92**.
4. Multi-token query with only one overlapping token and score **&lt; 0.9**.
5. Zero token overlap.

### 8.6 Vector scoring

Cosine similarity via pgvector:

\[
\text{similarity} = 1 - (\text{embedding\_vec} \Leftrightarrow \text{query\_vector})
\]

- Need `similarity ≥ EMBEDDING_MATCH_THRESHOLD` (0.82).
- Single qualifying candidate → auto-accept.
- Multiple → Gemini verify again.
- Confidence stored = cosine similarity; `matchType = "vector"`.

### 8.7 Confidence summary by source

| Source | Typical confidence | matchType |
|--------|-------------------|-----------|
| Learned mapping | **0.98** | `alias` |
| Exact name/alias SQL | **1.0** | `exact` / `alias` |
| Trigram weighted | 0.65–0.99 | `exact` / `alias` / `fuzzy` |
| Redis cache | stored `matchScore` | stored type |
| Vector | cosine ≥ 0.82 | `vector` |
| Unmatched / new | **0** | `new` |

### 8.8 Pipeline stats emitted

```
extracted, cacheHits, sqlMatches, aiVerified,
unmatched, embeddingMatches, embeddingApiCalls, learningHits
```

### 8.9 Unit / rate resolution

After a match, `resolveUnitRate` looks up `InventoryUnitRate` for the requested unit (case-insensitive). Falls back to inventory `currentRate` / extracted rate.

---

## 9. Ignore flow

```mermaid
flowchart TD
  SCORE[inventoryScoreWorker] --> PIPE[runQuotationPipeline]
  PIPE --> N{matchedRows.length > 0?}
  N -->|no| IGN[Create or update Enquiry<br/>status = IGNORED]
  IGN --> CLEAR[Delete any enquiry items]
  IGN --> NOTIF["Notification: Message Ignored"]
  IGN --> SOCK[Socket enquiry_updated IGNORED]
  IGN --> LOCK[Cannot PUT edit / finalize]
  LOCK --> REP[POST /enquiries/:id/reparse]
  REP --> REMATCH[extractAndMatchProducts]
  REMATCH --> M{items found?}
  M -->|yes| DRAFT[Promote IGNORED → DRAFT]
  M -->|no| STAY[Remain IGNORED]
```

**When ignore happens**
- Extraction returned lines but **all** failed to match **and** pipeline still counts rows — actually ignore is when `matchedItems.length === 0` after pipeline. Pipeline always returns a row per extracted product (including `new`). So **IGNORED** means extraction found **zero** product lines (empty OCR / non-order chatter), not merely unmatched products.

> Important nuance: `new` (unmapped) items still produce DRAFT enquiries with `inventoryId: null`. Staff can map or finalize (which creates inventory). Only **empty** extraction → `IGNORED`.

---

## 10. Human review & approval (finalize)

There is **no separate approve/reject API**. Approval is **edit → finalize**.

```mermaid
flowchart TD
  D[DRAFT] --> E[Staff opens enquiry UI]
  E --> PUT[PUT /api/enquiries/:id]
  PUT --> CORR[replaceEnquiryItems]
  PUT --> LEARN1[learnFromCorrections<br/>if inventory remapped]
  PUT --> REV[status → REVIEW]
  REV --> FIN[POST /api/enquiries/:id/finalize]
  FIN --> CHK{status allowed?}
  CHK -->|IGNORED/WAITING/PROCESSING/FAILED/FINALIZED/SENT| ERR[400]
  CHK -->|DRAFT or REVIEW| OK[Continue]
  OK --> ENS[ensureInventoryForNewItems]
  OK --> LEARN2[learnFromEnquiry FINALIZE]
  OK --> STOCK[Decrement inventory stock]
  OK --> ST[status FINALIZED + finalizedAt]
  OK --> Q[quotationQueue.generate]
```

### Edit rules (`updateEnquiry`)

| Status | Editable? |
|--------|-----------|
| IGNORED | No |
| WAITING / PROCESSING | No |
| FAILED | No (retry first) |
| DRAFT / REVIEW | Yes → becomes REVIEW |
| FINALIZED / SENT | Items/GST updates keep status |

### Finalize side effects

1. Optional last-minute `items` replace from body.
2. Require ≥1 enquiry item.
3. `ensureInventoryForNewItems` for `inventoryId == null`.
4. `learnFromEnquiry(..., "FINALIZE")`.
5. Stock decrement per inventory qty (floored at 0).
6. Persist GST / delivery / bill-to fields.
7. Enqueue PDF generation job `quote-{enquiryId}`.

---

## 11. New vs existing products

```mermaid
flowchart TD
  LINE[Enquiry line] --> MID{inventoryId set?}
  MID -->|yes| EX[Existing product<br/>matchType exact/alias/fuzzy/vector]
  MID -->|no| NEW[matchType new<br/>confidence 0]

  NEW --> FIN[On finalize]
  FIN --> NAME{Inventory with same name<br/>case-insensitive?}
  NAME -->|yes| MERGE[Merge derived aliases<br/>optionally set rate if null]
  NAME -->|no| CREATE[Create Inventory<br/>name, unit, rate, aliases, searchText]
  MERGE --> LINK[Link enquiryItem.inventoryId]
  CREATE --> LINK

  EX --> AUTO[autoInventoryId = original auto match]
  AUTO --> CORR[If staff changes inventoryId<br/>→ learnFromCorrections MANUAL_EDIT]
```

### Field tracking on `EnquiryItem`

| Field | Role |
|-------|------|
| `inventoryId` | Current mapped product (staff may change) |
| `autoInventoryId` | Original pipeline match (correction detection) |
| `rawText` | OCR fragment for learning / alias derivation |
| `confidence` | Match confidence from pipeline |
| `productName` | Display / finalized name |
| `qty`, `unit`, `rate` | Line commercial data |

### Manual inventory CRUD (outside enquiry)

- `POST /api/inventory` → create + `queueProductEmbedding({ generateAliases: true })`
- `PUT /api/inventory/:id` → update; re-embed if name/aliases change
- Search tools: `GET /api/inventory/search`, `GET /api/inventory/vector-search`

---

## 12. Quotation generation

```mermaid
flowchart LR
  F[FINALIZED] --> QJ[quotationQueue generate]
  QJ --> GEN[generateQuotation<br/>quotation.service.ts]
  GEN --> PDF[Puppeteer PDF]
  GEN --> TALLY[Optional Tally XML]
  PDF --> S3[Upload S3 → Quotation row]
  S3 --> UI[Staff sees quotation ready]
```

- Job: `quotation.job.ts`
- Regenerated again on send (`regenerateQuotationPdf`) so last GST/bill edits are reflected.

---

## 13. WhatsApp send & resend

### 13.1 Send quotation

```mermaid
sequenceDiagram
  participant Staff
  participant API as POST /quotations/:id/send
  participant PDF as regenerateQuotationPdf
  participant WA as whatsapp.service
  participant M as MSG91
  participant DB as Postgres

  Staff->>API: send (optional newCustomer / customerId / GST)
  API->>DB: Update bill-to / customer / conversation if needed
  API->>PDF: Regenerate PDF
  API->>WA: sendTemplateMessage<br/>quotation_pdf_delivery<br/>+ documentHeader
  WA->>M: Template with PDF URL
  API->>DB: quotation.sentAt, enquiry SENT
  API->>DB: Schedule automation follow-ups<br/>inquiry_followup / inactivity_followup
```

### 13.2 Resend

There is **no dedicated `/resend` route**. Calling `POST /api/quotations/:id/send` again:

1. Regenerates the PDF
2. Sends a **new** outbound template message
3. Updates `sentAt` / status
4. `sendHistory` is derived from prior messages mentioning the quotation number

### 13.3 Other outbound paths

| Path | Endpoint |
|------|----------|
| Quotation template send | `POST /api/quotation-templates/:id/send` |
| Gallery send | `POST /api/galleries/:id/send` |
| Inbox free text | `POST /api/inbox/:conversationId/messages` |
| Async image | `whatsappQueue` → `whatsappWorker` |

### 13.4 Delivery receipts

- Outbound DLR: `POST /api/webhooks/msg91/outbound` (and inbound webhook mixed events)
- Status progression (`message-delivery.service.ts`):  
  `queued → submitted → sent → delivered → read | failed`
- Logs: `GET /api/whatsapp-logs`

---

## 14. Learning system

**Files:** `services/learning.service.ts`, `config/learning.ts`  
**Model:** `LearnedMapping`  
**Sources:** `FINALIZE | MANUAL_EDIT | AUTO_CONFIRMED`

```mermaid
flowchart TD
  subgraph WRITE["WRITE PATHS"]
    E1[PUT enquiry corrections] --> LC[learnFromCorrections]
    E2[POST finalize] --> LE[learnFromEnquiry FINALIZE]
    LC --> LI[learnFromItem]
    LE --> LI
    LI --> UPS[upsert LearnedMapping<br/>lookupKey + lookupKind]
    LI --> CACHE[setCachedMatch 0.98]
    LI --> AL[applyAliasLearning]
  end

  subgraph READ["READ PATH"]
    PIPE[matchProductPreVector] --> GM[getLearnedMatch]
    GM --> KEYS[Try raw key then name key]
    KEYS --> HIT{hitCount ≥ LEARNING_MIN_HITS?}
    HIT -->|yes| USE[confidence 0.98 matchType alias]
    HIT -->|no| SKIP[Fall through to cache/SQL]
  end

  UPS -.-> HIT
```

### Lookup keys

| Kind | Built from | Normalization |
|------|------------|---------------|
| `raw` | OCR `rawText` | `sanitizeAlias` → `normalizeProductText` |
| `name` | Product name | `normalizeProductText` |

Unique constraint: `(lookupKey, lookupKind)`.

### Conflict policy

| Situation | Behaviour |
|-----------|-----------|
| Same inventory again | Increment `hitCount` |
| Different inventory + source FINALIZE / AUTO_CONFIRMED | Adopt new mapping |
| Different inventory + existing `hitCount ≤ 1` | Adopt new |
| Different inventory + strong existing mapping | Keep existing; log conflict |

### Config

- `LEARNING_ENABLED` (env)
- `LEARNING_MIN_HITS` default **1**
- Admin stats: `GET /api/learning/stats`

---

## 15. Alias mapping

```mermaid
flowchart TD
  subgraph SOURCES["ALIAS SOURCES"]
    A1[AI generateAliasesForProduct<br/>on inventory create]
    A2[deriveAliasesFromRaw<br/>from OCR on learning/finalize]
    A3[Staff edits aliases on inventory]
  end

  A1 --> INV[Inventory.aliases String[]]
  A2 --> INV
  A3 --> INV
  INV --> ST[buildInventorySearchText<br/>→ search_text]
  INV --> EMB[embedProductQueue<br/>name + each alias]
  ST --> TRG[Trigram search weight 0.35]
  EMB --> VEC[ProductEmbedding rows]
```

| Mechanism | Function / file |
|-----------|-----------------|
| AI alias generation | `alias.service.ts` → Gemini JSON array |
| OCR-derived aliases | `deriveAliasesFromRaw` + `normalizeAliasList` in `product-normalize.ts` |
| Learning merge | `applyAliasLearning` |
| Finalize new products | `ensureInventoryForNewItems` merges aliases |
| Cleanup script | `backend/scripts/clean-inventory-aliases.ts` |

Aliases improve **both** trigram recall and embedding coverage (each alias gets its own vector).

---

## 16. Vector embeddings

```mermaid
flowchart TD
  CREATE[Inventory create/update<br/>or learning alias merge] --> Q[queueProductEmbedding]
  Q --> W[embedProductWorker]
  W --> OPT{generateAliases?}
  OPT -->|yes| AI[Gemini aliases → update Inventory]
  OPT --> TEXTS[texts = name ∪ aliases]
  AI --> TEXTS
  TEXTS --> EMB[embedTexts Gemini<br/>gemini-embedding-001 · 768-d]
  EMB --> UPS[upsertProductEmbeddings<br/>pgvector embedding_vec]
  UPS --> INV_CACHE[invalidateMatchCacheOnly]

  subgraph QUERY["AT MATCH TIME"]
    PEND[Pending after SQL/AI fail] --> EQ[embedQueryCached<br/>Redis emb:q:sha256 TTL 7d]
    EQ --> NN[findClosestVectorMatchWithInventory<br/>top 5]
    NN --> TH{sim ≥ 0.82?}
    TH -->|yes| ACC[vector match / + AI verify]
    TH -->|no| NEW[unmatched new]
  end
```

| Aspect | Detail |
|--------|--------|
| Model | Gemini embeddings (default `gemini-embedding-001`, 768 dims) |
| Storage | `ProductEmbedding` + pgvector column |
| Init | `CREATE EXTENSION vector` on server boot |
| Query cache | Redis `emb:q:{sha256}` · 7 days |
| Threshold | `EMBEDDING_MATCH_THRESHOLD` default **0.82** |
| Gate | Only if `EMBEDDING_ENABLED`, DB ready, and `hasProductNoun(name)` |
| API | `GET /api/inventory/vector-search` |

---

## 17. Feedback loops

How the system improves over time:

```mermaid
flowchart TB
  subgraph CYCLE["CONTINUOUS IMPROVEMENT"]
    OCR[OCR + extract] --> MATCH[Match waterfall]
    MATCH --> DRAFT[DRAFT with autoInventoryId]
    DRAFT --> STAFF[Staff correction]
    STAFF --> LM[LearnedMapping ↑ hits]
    STAFF --> ALIAS[Aliases merged]
    STAFF --> FIN[Finalize]
    FIN --> LM
    FIN --> INV[New Inventory rows]
    INV --> EMB[Embeddings + AI aliases]
    ALIAS --> EMB
    LM --> MATCH
    EMB --> MATCH
    ALIAS --> MATCH
  end
```

1. **Fast path grows:** repeated OCR phrases hit `LearnedMapping` at 0.98 before expensive SQL/AI/vector.
2. **Alias surface grows:** OCR variants and AI synonyms expand trigram + vector recall.
3. **Embedding catalog grows:** every new/updated product gets vectors for name + aliases.
4. **Redis match cache** short-circuits hot normalized queries within TTL.

---

## 18. API cheat sheet

| Method | Path | Role |
|--------|------|------|
| POST | `/api/webhooks/msg91` | Inbound WA + DLR events |
| POST | `/api/webhooks/simulate-inbound` | Dev simulate |
| POST | `/api/ocr/process`, `/process-base64` | Staff image OCR |
| GET | `/api/ocr/:jobId` | Poll OCR job state |
| POST | `/api/ocr/:jobId/retry` | Retry failed OCR |
| GET/POST | `/api/enquiries` | List / create |
| GET/PUT | `/api/enquiries/:id` | Read / review edit |
| POST | `/api/enquiries/:id/finalize` | Approve → quotation job |
| POST | `/api/enquiries/:id/reparse` | Re-run extract+match |
| POST | `/api/enquiries/:id/retry-batch` | Retry FAILED multi-image |
| POST | `/api/quotations/:id/send` | Send **or resend** WA PDF |
| POST | `/api/quotations/:id/regenerate` | Regen PDF only |
| GET | `/api/inventory/search` | Trigram search tool |
| GET | `/api/inventory/vector-search` | Vector search tool |
| POST/PUT | `/api/inventory` | Product CRUD + embed |
| GET | `/api/learning/stats` | Learning dashboard (ADMIN) |
| GET | `/api/whatsapp-logs` | Outbound/inbound logs |

---

## 19. Key file index

| Flow | Paths |
|------|-------|
| Webhook / receive | `api/controllers/webhook.controller.ts`, `utils/webhook-dedup.ts` |
| Grouping | `services/inquiry-grouping.service.ts`, `config/inquiry-grouping.ts`, `jobs/inquiry-batch-poller.ts` |
| Queues | `jobs/queues.ts`, `server.ts` |
| OCR | `jobs/ocr.job.ts`, `jobs/inquiry-batch.job.ts`, `lib/gcv.ts`, `api/controllers/ocr.controller.ts` |
| Score / create enquiry | `jobs/inventory-score.job.ts` |
| Extract / match | `services/quotation-pipeline.service.ts`, `product-extraction.service.ts`, `inventory-search.service.ts`, `ai-verification.service.ts`, `match-cache.service.ts`, `matching.service.ts` |
| Scoring SQL | `repositories/inventory.repository.ts`, `utils/match-validation.ts`, `config/matching.ts` |
| Embeddings | `services/embedding.service.ts`, `repositories/embedding.repository.ts`, `jobs/embed-product.job.ts` |
| Learning / aliases | `services/learning.service.ts`, `services/alias.service.ts`, `utils/product-normalize.ts` |
| Approval / finalize | `api/controllers/enquiry.controller.ts` |
| Quotation | `jobs/quotation.job.ts`, `services/quotation.service.ts` |
| WhatsApp send | `services/whatsapp.service.ts`, `api/controllers/quotation.controller.ts`, `jobs/whatsapp.job.ts`, `lib/msg91.ts` |
| Schema | `prisma/schema.prisma` |

---

## 20. Config thresholds

| Constant | Default | File |
|----------|---------|------|
| `INQUIRY_GROUPING_WINDOW_MS` | 60 000 (60s) | `config/inquiry-grouping.ts` |
| `MATCH_CONFIDENCE_THRESHOLD` | 0.65 | `config/matching.ts` |
| High-confidence auto-accept | 0.92 | `quotation-pipeline.service.ts` |
| `EMBEDDING_MATCH_THRESHOLD` | 0.82 | `config/env.ts` / `matching.ts` |
| Learned match confidence | 0.98 | `learning.service.ts` / pipeline |
| `LEARNING_MIN_HITS` | 1 | `config/learning.ts` |
| `LEARNING_ENABLED` | env | `config/learning.ts` |
| `EMBEDDING_ENABLED` | env | `config/env.ts` |
| Trigram weights | 0.50 / 0.35 / 0.15 | `inventory.repository.ts` |
| Token-overlap reject | &lt; 0.34 if score &lt; 0.92 | `match-validation.ts` |
| Match concurrency | 4 | `quotation-pipeline.service.ts` |
| Query embed cache TTL | 7 days | embedding service |

---

## Appendix A — Entity relationships (pipeline slice)

```mermaid
erDiagram
  Customer ||--o{ Conversation : has
  Conversation ||--o{ WhatsappMessage : has
  Conversation ||--o{ Enquiry : has
  Customer ||--o{ Enquiry : owns
  Enquiry ||--o{ EnquiryImage : pages
  Enquiry ||--o{ EnquiryItem : lines
  Enquiry ||--o| Quotation : produces
  WhatsappMessage ||--o| EnquiryImage : links
  EnquiryItem }o--o| Inventory : maps
  Inventory ||--o{ ProductEmbedding : vectors
  Inventory ||--o{ LearnedMapping : learns
  Inventory ||--o{ InventoryUnitRate : rates
```

---

## Appendix B — Dual backend note

| Layer | Status |
|-------|--------|
| **Live** | Node/TS + Prisma/Postgres + BullMQ + Gemini |
| **Legacy** | Python FastAPI under `backend/routes/*.py`, older in-memory OCR jobs |

README may still mention Google Cloud Vision; runtime OCR in `lib/gcv.ts` is **Gemini Vision**. Prefer the TypeScript path above for all operational audits.

---

## Appendix C — Failure & recovery matrix

| Failure | Status | Recovery |
|---------|--------|----------|
| Gemini OCR error (batch) | `FAILED` | `POST /enquiries/:id/retry-batch` |
| Gemini OCR error (staff job) | Redis job `failed` | `POST /api/ocr/:jobId/retry` |
| Empty extraction | `IGNORED` | `POST /enquiries/:id/reparse` with optional `rawText` |
| Wrong product match | `DRAFT`/`REVIEW` | Staff remaps → learning |
| Quotation PDF fail | Job failed (enquiry stays FINALIZED) | Regenerate / re-finalize job handling |
| WhatsApp send fail | MSG91 / message delivery `failed` | Call send again (resend) |

---

# Part II — Leads, CRM Pipeline & Automations

## 21. Lead creation & CRM pipeline

### 21.1 There is no separate `Lead` model

CRM “leads” are **`Customer`** rows. On create, `Customer.stage` defaults to `"Lead"`. There is no `/api/leads` route and no `Lead` / `LeadStatus` Prisma model.

```mermaid
flowchart TD
  SRC[WhatsApp inbound / outbound send / manual phone] --> NORM[normalizePhone]
  NORM --> FIND{Customer exists by phone?}
  FIND -->|yes| USE[Reuse Customer]
  FIND -->|no| CREATE["prisma.customer.create<br/>stage defaults to Lead"]
  CREATE --> CONV[ensure Conversation]
  USE --> CONV
  CONV --> BOARD[Appears on CRM board<br/>unless hiddenFromPipeline]
```

| Source | How the lead is created |
|--------|-------------------------|
| WhatsApp inbound webhook | `findOrCreateCustomerByPhone` → default stage `Lead` |
| Quotation / template send to new phone | Same helper; may set name |
| Inbox ensure-by-phone | Same helper |
| Staff enquiry create | Uses **existing** `customerId` / conversation — does not invent a Lead entity |

**Core create** (`conversation.service.ts`): sets `phone`, optional `name`/`company`; **does not** set `stage` explicitly — Prisma default `"Lead"` applies.

### 21.2 Customer (lead) fields

| Field | Role |
|-------|------|
| `phone` | Unique identity |
| `name`, `company` | Display / template `{{1}}` |
| **`stage`** | CRM kanban column (string, not enum) |
| `doNotDisturb` | Blocks **automations** (quotations still allowed) |
| `hiddenFromPipeline` | Removed from CRM board (`DELETE /customers/:id/pipeline`) |
| `enquiries[]` | All inquiries for this lead |
| `scheduledJobs[]` | Pending / past automation jobs |

### 21.3 Six CRM stages

Defined in `frontend/lib/crm-stages.ts` and used on `/crm`:

```
Lead → Contacted → Proposal → Negotiation → Closed
                                              ↘ Lost
```

```mermaid
stateDiagram-v2
  [*] --> Lead: Customer created (WhatsApp / phone)
  Lead --> Contacted: Manual PUT /customers/:id/stage
  Contacted --> Proposal: Manual
  Proposal --> Negotiation: Manual
  Negotiation --> Closed: Manual
  Lead --> Lost: Manual
  Contacted --> Lost: Manual
  Proposal --> Lost: Manual
  Negotiation --> Lost: Manual
  Closed --> Lead: Manual (or reopen)
  Lost --> Lead: Automatic reactivateLostCustomer<br/>on new WA enquiry activity

  note right of Closed
    Newly Closed → triggerClosedReview
    (Google review WhatsApp)
  end note

  note right of Lost
    Cancels all PENDING/PROCESSING
    automation jobs (stage_lost)
  end note
```

| Stage | How entered | Automated side effects |
|-------|-------------|------------------------|
| **Lead** | Default on create; **Lost → Lead** via `reactivateLostCustomer` | Called from `attachWhatsappImage` and `inventoryScoreWorker` |
| **Contacted** | Manual only | None |
| **Proposal** | Manual only | None |
| **Negotiation** | Manual only | None (legacy `stage_change` discount rule **removed**) |
| **Closed** | Manual only | If newly Closed and not DND/Lost → `triggerClosedReview` |
| **Lost** | Manual only | `cancelPendingAutomations(..., "stage_lost")` |

**Open pipeline** (used by Repeat Engagement):  
`["Lead", "Contacted", "Proposal", "Negotiation"]`

### 21.4 CRM board UI & APIs

| UI | `/crm` kanban + list (`frontend/app/(dashboard)/crm/page.tsx`) |
|----|------|
| Stage change | `PUT /api/customers/:id/stage` |
| DND toggle | `PATCH /api/customers/:id/dnd` → enabling DND cancels pending automations |
| Hide from board | `DELETE /api/customers/:id/pipeline` → `hiddenFromPipeline: true` |
| List / detail | `GET /api/customers`, `GET /api/customers/:id` |

---

## 22. Enquiry ↔ lead stage interplay

Enquiry status and CRM stage are **independent axes**. Sending a quotation sets enquiry → `SENT` but **does not** auto-advance `Customer.stage` to Proposal/Closed.

```mermaid
flowchart TB
  subgraph LEAD["CUSTOMER.STAGE (CRM board)"]
    L1[Lead]
    L2[Contacted]
    L3[Proposal]
    L4[Negotiation]
    L5[Closed]
    L6[Lost]
  end

  subgraph ENQ["ENQUIRY.STATUS (inquiry lifecycle)"]
    E1[WAITING / PROCESSING]
    E2[DRAFT / REVIEW]
    E3[FINALIZED]
    E4[SENT]
    E5[IGNORED / FAILED]
  end

  WA[WhatsApp activity] -->|creates/attaches| E1
  WA -->|findOrCreate| L1
  E1 -->|products found| E2
  E2 -->|finalize| E3
  E3 -->|send PDF| E4
  E4 -.->|schedules| AF[inquiry_followup automation]
  E4 -.->|eligible for| ER[enquiry_reminder cron]
  E2 -.->|does NOT move| L3
  E4 -.->|does NOT move| L3
  L5 -->|stage change| CR[closed_review automation]
  L6 -->|new enquiry OCR/image| L1
```

### What inquiries do (and don’t) do to stages

| Enquiry event | Effect on `Customer.stage` | Automation impact |
|---------------|----------------------------|-------------------|
| Image attached / score job runs | If was **Lost** → **Lead** (`reactivateLostCustomer`); DND never cleared | If DND still on → cancel pending jobs |
| DRAFT / REVIEW / FINALIZED | **None** | None by themselves |
| SENT (quotation delivered) | **None** | Schedules **Inquiry Follow-up** (delayed N days) |
| IGNORED / FAILED | **None** | None |
| Staff moves stage to Closed | Stage → Closed | **Google Review** queued |
| Staff moves stage to Lost | Stage → Lost | Cancel all pending automations |

### Dual-status mental model

```mermaid
erDiagram
  Customer ||--o{ Enquiry : "1 lead → many inquiries"
  Customer {
    string stage "Lead..Lost CRM"
    bool doNotDisturb
    bool hiddenFromPipeline
  }
  Enquiry {
    enum status "WAITING..SENT"
    datetime finalizedAt
  }
  Enquiry ||--o| Quotation : has
  Quotation {
    datetime sentAt
    string number
  }
  Customer ||--o{ ScheduledJob : automations
```

---

## 23. Automation system overview

### Count on `/automation` screen: **5 rules** (not 6)

Canonical list (`AUTOMATION_RULE_TYPES` / `RULE_ORDER` / bootstrap):

1. `inquiry_followup` — Inquiry Follow-up  
2. `price_drop_alert` — Price Drop Alert  
3. `repeat_engagement` — Repeat Engagement  
4. `enquiry_reminder` — Last Inquiry Reminder  
5. `closed_review` — Google Review Request  

> If you expected **six**: the CRM board has **six stages**; historically there were also `inactivity_followup` (merged into #1) and `stage_change` (deleted). Gallery catalog send is a **manual** template, not an automation card.

```mermaid
flowchart TB
  subgraph TRIGGERS["TRIGGER SOURCES"]
    QS[Quotation / template sent]
    IR[Inventory rate decreased]
    CRON[Daily cron Asia/Kolkata]
    STG[Stage → Closed]
  end

  subgraph RULES["5 AUTOMATION RULES"]
    R1[inquiry_followup]
    R2[price_drop_alert]
    R3[repeat_engagement]
    R4[enquiry_reminder]
    R5[closed_review]
  end

  subgraph EXEC["EXECUTION"]
    SJ[ScheduledJob PENDING]
    AQ[automationQueue BullMQ]
    W[automationWorker]
    TPL[sendTemplateMessage MSG91]
  end

  QS --> R1
  IR --> R2
  CRON --> R3
  CRON --> R4
  STG --> R5

  R1 --> SJ --> AQ --> W --> TPL
  R2 --> AQ
  R3 --> AQ
  R4 --> AQ
  R5 --> AQ
```

### Shared infrastructure

| Piece | Detail |
|-------|--------|
| Queue | BullMQ `automationQueue` |
| Worker | `jobs/automation.job.ts` |
| Cron | `jobs/automation-cron.ts` · timezone `Asia/Kolkata` |
| Bootstrap | `ensureAutomationRules()` — fixed set; create/delete via API rejected |
| Block gate | `isAutomationBlocked` = `doNotDisturb \|\| stage === "Lost"` |
| Action type (all 5) | `send_template` |
| Job statuses | `PENDING \| PROCESSING \| COMPLETED \| FAILED \| CANCELLED` |

---

## 24. Automation rules (screen catalog)

> **Multi-tenant note:** names and bodies below are the seeded defaults. Every template is
> configured per tenant (Settings → WhatsApp), and `<business name>` is replaced by the
> tenant's own company name at send time. No tenant or brand is hardcoded.

### 24.1 Inquiry Follow-up

| Field | Value |
|-------|--------|
| **triggerType** | `inquiry_followup` (legacy alias: `inactivity_followup`) |
| **Screen name** | Inquiry Follow-up |
| **Trigger** | Event: quotation (or quotation-template) **sent** via WhatsApp |
| **Entry** | `sendQuotation` / `sendQuotationTemplate` → `scheduleInquiryFollowup` |
| **Schedule** | BullMQ **delayed** job: `days` after send (default **3**) |
| **Guards (schedule)** | Rule active; customer not Lost/DND; enquiry `SENT` + `quotation.sentAt` |
| **Guards (execute)** | Rule still active; quotation still SENT; **no INBOUND** since `sentAt`; not Lost/DND |
| **Template** | `inquiry_followup` |
| **Variables** | `{{1}}` = `customer.name \|\| "Customer"` · `{{2}}` = quotation number |

**Template body (slots):**

```
Hi {{1}},
We sent your quotation {{2}} a few days ago from <business name>.
...
```

```mermaid
sequenceDiagram
  participant Staff
  participant API as sendQuotation
  participant Auto as scheduleInquiryFollowup
  participant Q as automationQueue
  participant W as Worker
  participant WA as MSG91

  Staff->>API: POST /quotations/:id/send
  API->>API: enquiry SENT + quotation.sentAt
  API->>Auto: days=3, enquiryId, quote#
  Auto->>Q: delay 3d · vars [name, quote#]
  Note over Q: Customer replies inbound?
  Q->>W: fire after delay
  alt replied / not SENT / Lost / DND
    W-->>W: skip + finishExecution
  else eligible
    W->>WA: inquiry_followup {{1}} {{2}}
  end
```

---

### 24.2 Price Drop Alert

| Field | Value |
|-------|--------|
| **triggerType** | `price_drop_alert` |
| **Screen name** | Price Drop Alert |
| **Trigger** | Event: inventory **rate decreased** |
| **Entry** | `inventory.controller` after rate update → `triggerPriceDrop(id, oldRate, newRate)` |
| **Schedule** | Immediate BullMQ (no delay) |
| **Guards** | `newRate < oldRate`; drop % ≥ `threshold` (default **0** = any); customer not Closed/Lost/DND; latest enquiry `createdAt` within `maxInquiryAgeDays` (default **30**); customer must have enquired about that `inventoryId` |
| **Template** | `price_drop` |
| **Variables** | `{{1}}` name · `{{2}}` product name · `{{3}}` oldRate.toFixed(2) · `{{4}}` newRate.toFixed(2) |

**Template body (slots):**

```
Hi {{1}},
The price of {{2}} has dropped from Rs {{3}} to Rs {{4}}.
...
```

```mermaid
flowchart LR
  UPD[Inventory rate update] --> CMP{new < old?}
  CMP -->|no| STOP[No-op]
  CMP -->|yes| FIND[Customers who enquired<br/>this inventoryId]
  FIND --> G{Closed / Lost / DND<br/>or enquiry too old<br/>or drop% < threshold?}
  G -->|skip| S[skipped++]
  G -->|ok| SEND["price_drop<br/>[name, product, old, new]"]
```

---

### 24.3 Repeat Engagement

| Field | Value |
|-------|--------|
| **triggerType** | `repeat_engagement` |
| **Screen name** | Repeat Engagement |
| **Trigger** | **Daily cron** at `scheduleTime` (default `"09:00"` IST) · also `POST /api/automation/run-now` |
| **Function** | `triggerRepeatEngagement` |
| **Guards** | `stage ∈ stages` (default open pipeline); not DND/Lost; **latest enquiry older than `inactiveDays`** (default **30**); dedup via recent execution within `inactiveDays` |
| **Template** | `repeat_engagement` |
| **Variables** | `{{1}}` = `customer.name \|\| "Customer"` only |

**Template body (slots):**

```
Hi {{1}},
This is <business name>. We have not heard from you in a while.
...
```

```mermaid
flowchart TD
  CRON["Cron 09:00 IST / run-now"] --> SEL[Customers in configured stages<br/>DND=false]
  SEL --> AGE{Latest enquiry<br/>createdAt < now − inactiveDays?}
  AGE -->|no| SKIP1[Skip — still active]
  AGE -->|yes| DEDUP{Recent execution<br/>within inactiveDays?}
  DEDUP -->|yes| SKIP2[Skip — already nudged]
  DEDUP -->|no| SEND["repeat_engagement<br/>{{1}}=name"]
```

---

### 24.4 Last Inquiry Reminder

| Field | Value |
|-------|--------|
| **triggerType** | `enquiry_reminder` |
| **Screen name** | Last Inquiry Reminder |
| **Trigger** | **Daily cron** at `scheduleTime` (default `"09:00"` IST) |
| **Function** | `triggerEnquiryReminder` |
| **Guards** | stage **not** Closed or Lost; not DND; last enquiry with `status: SENT` + `sentAt`; `sentAt` ≤ now − `daysSinceSent` (default **7**); **no inbound reply since `sentAt`**; dedup via recent execution |
| **Template** | `enquiry_reminder` |
| **Variables** | `{{1}}` name · `{{2}}` = `quotation.number \|\| enquiry.id.slice(0,8).toUpperCase()` |

**Template body (slots):**

```
Hi {{1}},
This is a reminder from <business name> about your quotation {{2}}.
...
```

```mermaid
flowchart TD
  CRON[Daily cron IST] --> C[Customers stage ∉ Closed,Lost<br/>DND=false]
  C --> LAST[Latest SENT enquiry with sentAt]
  LAST --> OLD{sentAt ≤ now − daysSinceSent?}
  OLD -->|no| SKIP
  OLD -->|yes| REPLY{Inbound since sentAt?}
  REPLY -->|yes| SKIP
  REPLY -->|no| SEND["enquiry_reminder<br/>[name, quoteRef]"]
```

**How this differs from Inquiry Follow-up**

| | Inquiry Follow-up | Last Inquiry Reminder |
|--|-------------------|------------------------|
| Timing | One-shot delay from **that** send | Daily scan of all eligible leads |
| Default | 3 days after send | 7 days since last sent quote |
| Scope | Per quotation send event | Per customer’s last SENT enquiry |

---

### 24.5 Google Review Request

| Field | Value |
|-------|--------|
| **triggerType** | `closed_review` |
| **Screen name** | Google Review Request |
| **Trigger** | Event: customer stage updated **to Closed** (first time / newly Closed) |
| **Entry** | `updateCustomerStage` → `triggerClosedReview(customerId)` |
| **Schedule** | Immediate BullMQ |
| **Guards** | Rule active; `stage === "Closed"`; not Lost/DND; no COMPLETED/PENDING/PROCESSING execution in last **365 days** |
| **Template** | `google_review` |
| **Variables** | `{{1}}` = `customer.name \|\| "Customer"` |
| **triggerParams** | `{}` |

**Template body (slots):**

```
Hi {{1}},
Thank you for your order with <business name>.
... leave us a Google review (button in message)
```

```mermaid
sequenceDiagram
  participant Staff
  participant API as PUT /customers/:id/stage
  participant Auto as triggerClosedReview
  participant WA as MSG91

  Staff->>API: stage = Closed
  alt previous already Closed / DND / Lost
    API-->>API: no review trigger
  else newly Closed
    API->>Auto: enqueue closed_review
    Auto->>WA: google_review {{1}}=name
  end
```

---

### 24.6 Quick reference — all automation templates & variables

| # | Rule | Template | `{{1}}` | `{{2}}` | `{{3}}` | `{{4}}` |
|---|------|----------|---------|---------|---------|---------|
| 1 | Inquiry Follow-up | `inquiry_followup` | customer name | quote number | — | — |
| 2 | Price Drop Alert | `price_drop` | customer name | product name | old rate | new rate |
| 3 | Repeat Engagement | `repeat_engagement` | customer name | — | — | — |
| 4 | Last Inquiry Reminder | `enquiry_reminder` | customer name | quote ref | — | — |
| 5 | Google Review Request | `google_review` | customer name | — | — | — |

### Default trigger params (editable on screen)

| Rule | Defaults |
|------|----------|
| Inquiry Follow-up | `days: 3` |
| Price Drop Alert | `threshold: 0`, `maxInquiryAgeDays: 30` |
| Repeat Engagement | `inactiveDays: 30`, `scheduleTime: "09:00"`, `stages: open pipeline` |
| Last Inquiry Reminder | `daysSinceSent: 7`, `scheduleTime: "09:00"` |
| Google Review | `{}` |

### Automation APIs

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/automation/rules` | List the 5 bootstrapped rules |
| PUT | `/api/automation/rules/:id` | Update params / `isActive` (+ cron resync) |
| POST | `/api/automation/rules` | **400** — fixed rules only |
| DELETE | `/api/automation/rules/:id` | **400** — toggle instead |
| POST | `/api/automation/run-now` | Run both cron rules immediately |
| GET | `/api/automation/rules/:id/executions` | Job history |
| POST | `/api/automation/dev/test/:triggerType` | Dev-only force send |

---

## 25. Automation cancel / skip matrix

```mermaid
flowchart TD
  EVT[Customer / enquiry event] --> Q{What happened?}
  Q -->|Stage → Lost| C1[cancelPendingAutomations<br/>reason: stage_lost]
  Q -->|DND enabled| C2[cancel … dnd_enabled]
  Q -->|New enquiry while DND| C3[cancel … dnd_still_active_on_new_request]
  Q -->|Lost + new WA activity| R[reactivate Lost → Lead<br/>DND preserved]
  Q -->|Worker fire time| W{Lost or DND?}
  W -->|yes| S1[skip lost_or_dnd]
  W -->|inquiry follow-up + replied| S2[skip customer_replied]
  W -->|inquiry follow-up + not SENT| S3[skip quotation_not_sent]
  W -->|closed_review within 365d| S4[skip dedup]
```

| Event | Behaviour |
|-------|-----------|
| Stage → **Lost** | Cancel all PENDING/PROCESSING jobs |
| DND turned **on** | Cancel pending jobs |
| Lost customer new enquiry + DND still on | Cancel pending; stage may still → Lead |
| Lost customer new enquiry + DND off | Stage → Lead; pending not auto-resumed unless new rules fire later |
| Rule `scheduleTime` / `isActive` change | `resyncAutomationCron` for cron rules |
| Cron rules | Re-evaluate eligibility each daily tick (not permanently scheduled per customer) |

---

## 26. Related outbound templates (not automation rules)

These appear in template docs / product flows but **are not** cards on `/automation`:

| Template | Used by | Variables |
|----------|---------|-----------|
| `quotation_pdf_delivery` | `POST /quotations/:id/send` | `{{1}}` quote number (+ PDF document header) |
| `gallery_catalog` / `image_gallery` | Manual gallery send | `{{1}}` name · `{{2}}` gallery name |

---

## Appendix D — Lead & automation file index

| Area | Paths |
|------|-------|
| CRM stages (FE) | `frontend/lib/crm-stages.ts`, `frontend/app/(dashboard)/crm/` |
| Customer / stage API | `api/controllers/customer.controller.ts` |
| Lead create | `services/conversation.service.ts` → `findOrCreateCustomerByPhone` |
| Reactivate / cancel / DND gate | `services/automation-guard.service.ts` |
| Rule defaults | `config/automation-rules.ts` |
| Triggers | `services/automation.service.ts` |
| Bootstrap | `services/automation-rules.bootstrap.ts` |
| Execution / enqueue | `services/automation-execution.service.ts` |
| Worker / cron | `jobs/automation.job.ts`, `jobs/automation-cron.ts` |
| Template bodies | `utils/whatsapp-templates.ts`, `frontend/lib/whatsapp-templates.ts` |
| Automation UI meta | `frontend/lib/automation-meta.ts`, `frontend/app/(dashboard)/automation/` |
| Schema | `prisma/schema.prisma` — `Customer`, `AutomationRule`, `ScheduledJob` |

---

## Appendix E — Multi-tenant environment variables

| Variable | Purpose | Default (dev) |
|----------|---------|---------------|
| `SUPER_ADMIN_EMAIL` | Platform super-admin login email | `superadmin@example.com` |
| `SUPER_ADMIN_PASSWORD` | Super-admin seed password | `SuperAdmin@1234` |
| `RAZORPAY_KEY_ID` | Razorpay API key (subscriptions checkout) | — |
| `RAZORPAY_KEY_SECRET` | Razorpay API secret | — |
| `RAZORPAY_WEBHOOK_SECRET` | Razorpay webhook HMAC secret (`POST /api/webhooks/razorpay`) | — |
| `BILLING_SALES_EMAIL` | Default “contact sales” email for lifetime plans | — |
| `BILLING_SALES_PHONE` | Default sales phone | — |
| `MSG91_AUTH_KEY` | Bootstrap MSG91 auth key for fallback tenant (bootstrap only) | — |
| `MSG91_WEBHOOK_SECRET` | Bootstrap webhook HMAC secret for default tenant | — |
| `MSG91_INTEGRATED_NUMBER` | Default tenant WhatsApp integrated number (webhook routing fallback) | — |
| `MSG91_WHATSAPP_NAMESPACE` | Default tenant template namespace | — |
| `MSG91_TEMPLATE_LANGUAGE` | Default template language code | `en` |
| `MSG91_GALLERY_TEMPLATE` | Default gallery template name | — |

**Notes**

- Per-tenant MSG91 credentials are stored in `TenantWhatsAppConfig` (managed via `/api/super-admin/tenants/:id/whatsapp`).
- `MSG91_*` env vars act as a bootstrap fallback for tenants that have not configured their own WhatsApp credentials.
- Super admin (`SUPER_ADMIN` role, `tenantId = null`) uses `/super-admin` UI and `/api/super-admin/*` only.
- Tenant `ADMIN` / `STAFF` users are scoped by `tenantId` on all CRM APIs.

## Appendix F — Billing paywall (Razorpay)

| Area | Behavior |
|------|----------|
| Trial | Configurable via super admin (`PlatformBillingConfig.trialDays`, default 7). Started on tenant provision. |
| Plans | `SubscriptionPlan` catalog: monthly free, monthly paid, yearly, lifetime (contact sales). |
| Checkout | Tenant admin → `/billing` → Razorpay subscription checkout (`POST /api/billing/subscribe`). |
| Webhooks | `POST /api/webhooks/razorpay` updates `TenantSubscription` from Razorpay events. |
| Grace | Configurable `gracePeriodDays` (default 7) after subscription lapse before CRM access revoked (HTTP 402). |
| Lifetime | Super admin grants via `POST /api/super-admin/tenants/:id/subscription/lifetime`. |
| Super admin UI | `/super-admin/billing` — config, plans, Razorpay sync. Tenant detail → Subscription tab. |

---

*End of audit (AI pipeline + leads + automations + multi-tenant).*
