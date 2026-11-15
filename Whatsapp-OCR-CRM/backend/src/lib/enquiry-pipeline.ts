import type { EnquiryPipelineStage } from "@prisma/client";

/** API / UI labels (hyphenated) mapped to Prisma enum values. */
export const PIPELINE_STAGE_LABELS = [
  "New",
  "Quoted",
  "Follow-up",
  "Negotiation",
  "Won",
  "Lost",
] as const;

export type PipelineStageLabel = (typeof PIPELINE_STAGE_LABELS)[number];

const LABEL_TO_ENUM: Record<PipelineStageLabel, EnquiryPipelineStage> = {
  New: "New",
  Quoted: "Quoted",
  "Follow-up": "Follow_up",
  Negotiation: "Negotiation",
  Won: "Won",
  Lost: "Lost",
};

const ENUM_TO_LABEL: Record<EnquiryPipelineStage, PipelineStageLabel> = {
  New: "New",
  Quoted: "Quoted",
  Follow_up: "Follow-up",
  Negotiation: "Negotiation",
  Won: "Won",
  Lost: "Lost",
};

export function isPipelineStageLabel(value: string): value is PipelineStageLabel {
  return (PIPELINE_STAGE_LABELS as readonly string[]).includes(value);
}

export function toPipelineStageEnum(label: string): EnquiryPipelineStage | null {
  if (!isPipelineStageLabel(label)) return null;
  return LABEL_TO_ENUM[label];
}

export function toPipelineStageLabel(stage: EnquiryPipelineStage): PipelineStageLabel {
  return ENUM_TO_LABEL[stage];
}

/** Promote New → Quoted when a quotation is sent (never move later stages backward). */
export function nextStageAfterQuotationSent(
  current: EnquiryPipelineStage
): EnquiryPipelineStage | null {
  return current === "New" ? "Quoted" : null;
}

/** Promote Quoted → Follow_up when an inquiry follow-up WhatsApp is sent. */
export function nextStageAfterInquiryFollowupSent(
  current: EnquiryPipelineStage
): EnquiryPipelineStage | null {
  return current === "Quoted" ? "Follow_up" : null;
}

/** Stages where inquiry follow-up must not send (manual advance past Quoted). */
export const INQUIRY_FOLLOWUP_SKIP_STAGES: EnquiryPipelineStage[] = [
  "Negotiation",
  "Won",
  "Lost",
];

export function shouldSkipInquiryFollowup(
  stage: EnquiryPipelineStage
): boolean {
  return INQUIRY_FOLLOWUP_SKIP_STAGES.includes(stage);
}
