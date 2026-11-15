/** CRM pipeline stages — Customer.stage defaults to "Lead" in the database. */
export const CRM_STAGES = [
  "Lead",
  "Contacted",
  "Proposal",
  "Negotiation",
  "Closed",
  "Lost",
] as const;

export type CrmStage = (typeof CRM_STAGES)[number];

export const STAGE_CARD_COLORS: Record<
  string,
  { accent: string; avatar: string; badge: string }
> = {
  Lead: {
    accent: "border-l-sky-400",
    avatar: "bg-sky-50 text-sky-800",
    badge: "bg-sky-50 text-sky-800",
  },
  Contacted: {
    accent: "border-l-emerald-400",
    avatar: "bg-emerald-50 text-emerald-800",
    badge: "bg-emerald-50 text-emerald-800",
  },
  Proposal: {
    accent: "border-l-amber-400",
    avatar: "bg-amber-50 text-amber-800",
    badge: "bg-amber-50 text-amber-800",
  },
  Negotiation: {
    accent: "border-l-orange-400",
    avatar: "bg-orange-50 text-orange-800",
    badge: "bg-orange-50 text-orange-800",
  },
  Closed: {
    accent: "border-l-violet-500",
    avatar: "bg-violet-50 text-violet-800",
    badge: "bg-violet-50 text-violet-800",
  },
  Lost: {
    accent: "border-l-stone-400",
    avatar: "bg-stone-100 text-stone-700",
    badge: "bg-stone-100 text-stone-700",
  },
};

export const STAGE_LIST_COLORS: Record<string, { text: string }> = {
  Lead: { text: "text-sky-700" },
  Contacted: { text: "text-emerald-700" },
  Proposal: { text: "text-amber-700" },
  Negotiation: { text: "text-orange-700" },
  Closed: { text: "text-violet-700" },
  Lost: { text: "text-stone-600" },
};

export const STAGE_COLUMN_COLORS: Record<string, { dot: string; header: string }> = {
  Lead: { dot: "bg-sky-400", header: "bg-sky-50/60" },
  Contacted: { dot: "bg-emerald-400", header: "bg-emerald-50/60" },
  Proposal: { dot: "bg-amber-400", header: "bg-amber-50/60" },
  Negotiation: { dot: "bg-orange-400", header: "bg-orange-50/60" },
  Closed: { dot: "bg-violet-500", header: "bg-violet-50/60" },
  Lost: { dot: "bg-stone-400", header: "bg-stone-50/80" },
};
