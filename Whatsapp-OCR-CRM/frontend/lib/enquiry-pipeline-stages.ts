/** Enquiry sales pipeline stages — Enquiry.pipelineStage (Prisma Follow_up ↔ "Follow-up"). */
export const ENQUIRY_PIPELINE_STAGES = [
  "New",
  "Quoted",
  "Follow-up",
  "Negotiation",
  "Won",
  "Lost",
] as const;

export type EnquiryPipelineStage = (typeof ENQUIRY_PIPELINE_STAGES)[number];

export const ENQUIRY_STAGE_CARD_COLORS: Record<
  string,
  { accent: string; avatar: string; badge: string }
> = {
  New: {
    accent: "border-l-sky-400",
    avatar: "bg-sky-50 text-sky-800",
    badge: "bg-sky-50 text-sky-800",
  },
  Quoted: {
    accent: "border-l-indigo-500",
    avatar: "bg-indigo-50 text-indigo-800",
    badge: "bg-indigo-50 text-indigo-800",
  },
  "Follow-up": {
    accent: "border-l-violet-500",
    avatar: "bg-violet-50 text-violet-800",
    badge: "bg-violet-50 text-violet-800",
  },
  Negotiation: {
    accent: "border-l-amber-600",
    avatar: "bg-amber-50 text-amber-900",
    badge: "bg-amber-50 text-amber-900",
  },
  Won: {
    accent: "border-l-emerald-700",
    avatar: "bg-emerald-50 text-emerald-900",
    badge: "bg-emerald-50 text-emerald-900",
  },
  Lost: {
    accent: "border-l-stone-400",
    avatar: "bg-stone-100 text-stone-700",
    badge: "bg-stone-100 text-stone-700",
  },
};

export const ENQUIRY_STAGE_LIST_COLORS: Record<string, { text: string }> = {
  New: { text: "text-sky-700" },
  Quoted: { text: "text-indigo-800" },
  "Follow-up": { text: "text-violet-800" },
  Negotiation: { text: "text-amber-900" },
  Won: { text: "text-emerald-900" },
  Lost: { text: "text-stone-600" },
};

export const ENQUIRY_STAGE_COLUMN_COLORS: Record<string, { dot: string; header: string }> = {
  New: { dot: "bg-sky-400", header: "bg-sky-50/60" },
  Quoted: { dot: "bg-indigo-500", header: "bg-indigo-50/60" },
  "Follow-up": { dot: "bg-violet-500", header: "bg-violet-50/60" },
  Negotiation: { dot: "bg-amber-600", header: "bg-amber-50/60" },
  Won: { dot: "bg-emerald-700", header: "bg-emerald-50/60" },
  Lost: { dot: "bg-stone-400", header: "bg-stone-50/80" },
};

export const WORKFLOW_STATUS_BADGE: Record<string, string> = {
  WAITING: "bg-amber-50 text-amber-800 border-amber-200",
  PROCESSING: "bg-blue-50 text-blue-800 border-blue-200",
  DRAFT: "bg-slate-50 text-slate-700 border-slate-200",
  REVIEW: "bg-orange-50 text-orange-800 border-orange-200",
  FINALIZED: "bg-emerald-50 text-emerald-800 border-emerald-200",
  SENT: "bg-brand/10 text-brand border-brand/20",
  FAILED: "bg-red-50 text-red-800 border-red-200",
  IGNORED: "bg-stone-100 text-stone-600 border-stone-200",
};

export const DND_SKIP_CONFIRM_KEY = "enquiry-pipeline-dnd-skip-confirm";
