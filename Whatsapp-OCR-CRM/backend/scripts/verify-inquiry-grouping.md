# Inquiry grouping — manual verification

Run after `npx prisma migrate deploy` and restarting the backend (workers + poller).

Unified WhatsApp intake: **all** inbound text and images wait a fixed **60s** window
(`INQUIRY_GROUPING_WINDOW_MS`), then flush via `inquiryBatchQueue`. Staff OCR uploads
still bypass grouping and use `inboundQueue` immediately.

## 1. Multi-page within 60s

1. Simulate 3 images from the same customer in inbox within 60 seconds.
2. Expect: one `WAITING` enquiry with `imageCount: 3`, then `PROCESSING`, then one `DRAFT` with merged items.
3. DB: one `Enquiry`, three `EnquiryImage` + three `EnquiryPart` rows, one inventory-score job id `inventory-batch-{enquiryId}`.

## 2. Late page (new enquiry)

1. Send image 1, wait 70+ seconds.
2. Send image 2.
3. Expect: two separate enquiries (first → DRAFT/IGNORED, second → new WAITING batch).

## 3. Timer not extended

1. Note `processAt` on first message.
2. Send second message at +30s.
3. Expect: `processAt` unchanged; OCR still runs ~60s after first message.

## 4. Staff upload bypass

1. Upload via inbox OCR (staff path) `/api/ocr`.
2. Expect: immediate per-image pipeline, no `WAITING` enquiry.

## 5. Poller recovery

1. Stop backend before `processAt`, restart after expiry.
2. Expect: poller enqueues batch within 15s; enquiry moves to `PROCESSING` then `DRAFT`.

## 6. Concurrent webhooks

1. Fire two simulate-inbound image requests in parallel for same customer.
2. Expect: single `WAITING` enquiry with two images (Redis lock + unique `messageId`).

## 7. No products

1. Send non-inventory image(s).
2. Expect: single `IGNORED` enquiry after batch, not multiple DRAFTs.

## 8. Text-only grouping

1. Simulate one text message from a customer.
2. Expect: `WAITING` for ~60s (no immediate `inboundQueue` / OCR job), then score → DRAFT/IGNORED.
3. Simulate two texts within 60s → one enquiry, concatenated `sourceData`.

## 9. Mixed text + image

1. Send text, then image within 60s (same customer).
2. Expect: one `WAITING` enquiry (`textCount >= 1`, `imageCount >= 1`), merged raw text after flush.

## 10. Single image OCR path

1. Send exactly one image, wait for flush.
2. Expect: Vision OCR once (no multi-page separators), score updates the same enquiry.
