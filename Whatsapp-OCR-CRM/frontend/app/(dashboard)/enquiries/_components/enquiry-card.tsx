"use client";

import { useRouter } from "next/navigation";
import { Building2, FileText, Phone, RefreshCw } from "lucide-react";
import { timeAgo } from "../../../../lib/format";
import { cn } from "@/lib/utils";
import {
  ENQUIRY_STAGE_CARD_COLORS,
  WORKFLOW_STATUS_BADGE,
} from "../../../../lib/enquiry-pipeline-stages";

export interface EnquiryBoardItem {
  id: string;
  status: string;
  pipelineStage: string;
  processingError: string | null;
  createdAt: string;
  updatedAt: string;
  itemsCount: number;
  canRetry: boolean;
  customer: {
    id: string;
    name: string | null;
    phone: string;
    company: string | null;
  };
}

function getInitials(name: string | null, phone: string): string {
  if (name?.trim()) {
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    return name.slice(0, 2).toUpperCase();
  }
  return phone.replace(/\D/g, "").slice(-2) || "??";
}

interface EnquiryCardProps {
  enquiry: EnquiryBoardItem;
  onRetry?: (enquiryId: string) => void;
  retryingId?: string | null;
  draggable?: boolean;
  onDragStart?: (enquiryId: string) => void;
  onDragEnd?: () => void;
}

export function EnquiryCard({
  enquiry,
  onRetry,
  retryingId,
  draggable = true,
  onDragStart,
  onDragEnd,
}: EnquiryCardProps) {
  const router = useRouter();
  const stage = enquiry.pipelineStage || "New";
  const colors = ENQUIRY_STAGE_CARD_COLORS[stage] || ENQUIRY_STAGE_CARD_COLORS.New;
  const displayName = enquiry.customer.name?.trim() || "Unknown";
  const statusClass = WORKFLOW_STATUS_BADGE[enquiry.status] || WORKFLOW_STATUS_BADGE.DRAFT;
  const isRetrying = retryingId === enquiry.id;

  return (
    <article
      draggable={draggable}
      onDragStart={(e) => {
        e.dataTransfer.setData("text/enquiry-id", enquiry.id);
        e.dataTransfer.setData("text/pipeline-stage", stage);
        e.dataTransfer.effectAllowed = "move";
        onDragStart?.(enquiry.id);
      }}
      onDragEnd={() => onDragEnd?.()}
      className={cn(
        "group shrink-0 rounded-lg border border-line/80 bg-surface border-l-[3px] overflow-hidden",
        "hover:border-brand/35 hover:shadow-sm transition-all duration-150 cursor-grab active:cursor-grabbing",
        colors.accent,
        enquiry.status === "FAILED" && "ring-1 ring-red-200"
      )}
      data-testid={`enquiry-kanban-card-${enquiry.id}`}
    >
      <button
        type="button"
        onClick={() => router.push(`/enquiries/${enquiry.id}`)}
        className="w-full text-left p-3 space-y-2.5"
      >
        <div className="flex items-start gap-2.5 min-w-0">
          <div
            className={cn(
              "flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold",
              colors.avatar
            )}
            aria-hidden
          >
            {getInitials(enquiry.customer.name, enquiry.customer.phone)}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <h3 className="font-medium text-[13px] leading-snug text-ink truncate group-hover:text-brand transition-colors">
                {displayName}
              </h3>
            </div>

            {enquiry.customer.company ? (
              <p className="mt-0.5 flex items-center gap-1 text-[11px] text-ink-muted truncate">
                <Building2 className="h-3 w-3 shrink-0 opacity-70" />
                <span className="truncate">{enquiry.customer.company}</span>
              </p>
            ) : null}

            <p className="mt-1 flex items-center gap-1 text-[11px] text-ink-muted truncate">
              <Phone className="h-3 w-3 shrink-0 opacity-70" />
              <span className="tabular-nums truncate">{enquiry.customer.phone}</span>
            </p>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span
            className={cn(
              "inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide",
              statusClass
            )}
          >
            {enquiry.status}
          </span>
          <span className="text-[10px] text-ink-muted tabular-nums shrink-0">
            {timeAgo(enquiry.updatedAt)}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium",
              colors.badge
            )}
          >
            <FileText className="h-3 w-3" />
            {enquiry.itemsCount} item{enquiry.itemsCount === 1 ? "" : "s"}
          </span>
        </div>

        {enquiry.status === "FAILED" && enquiry.processingError ? (
          <p className="text-[10px] text-red-700 line-clamp-2" title={enquiry.processingError}>
            {enquiry.processingError}
          </p>
        ) : null}
      </button>

      {enquiry.canRetry && onRetry ? (
        <div
          className="flex items-center border-t border-line/60 bg-red-50/40 px-2 py-1.5"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => onRetry(enquiry.id)}
            disabled={isRetrying}
            className="flex w-full items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-[11px] font-medium text-red-800 hover:bg-red-100 transition-colors disabled:opacity-60"
            data-testid={`enquiry-retry-${enquiry.id}`}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", isRetrying && "animate-spin")} />
            {isRetrying ? "Retrying…" : "Retry OCR"}
          </button>
        </div>
      ) : null}
    </article>
  );
}
