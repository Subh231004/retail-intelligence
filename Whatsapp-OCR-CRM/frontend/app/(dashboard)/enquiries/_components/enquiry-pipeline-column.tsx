"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { EnquiryCard, type EnquiryBoardItem } from "./enquiry-card";
import { cn } from "@/lib/utils";

const INITIAL_VISIBLE = 12;
const LOAD_MORE_COUNT = 10;

interface StageColors {
  dot: string;
  header: string;
}

interface EnquiryPipelineColumnProps {
  stage: string;
  items: EnquiryBoardItem[];
  colors: StageColors;
  loading?: boolean;
  onDropEnquiry: (enquiryId: string, fromStage: string, toStage: string) => void;
  onRetry?: (enquiryId: string) => void;
  retryingId?: string | null;
  draggingId?: string | null;
  onDragStart?: (enquiryId: string) => void;
  onDragEnd?: () => void;
}

export function EnquiryPipelineColumn({
  stage,
  items,
  colors,
  loading = false,
  onDropEnquiry,
  onRetry,
  retryingId,
  draggingId,
  onDragStart,
  onDragEnd,
}: EnquiryPipelineColumnProps) {
  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const visibleItems = items.slice(0, visibleCount);
  const hasMore = visibleCount < items.length;

  useEffect(() => {
    setVisibleCount(INITIAL_VISIBLE);
  }, [items]);

  const loadMore = useCallback(() => {
    if (!hasMore || isLoadingMore) return;
    setIsLoadingMore(true);
    requestAnimationFrame(() => {
      setVisibleCount((prev) => Math.min(prev + LOAD_MORE_COUNT, items.length));
      setIsLoadingMore(false);
    });
  }, [hasMore, isLoadingMore, items.length]);

  useEffect(() => {
    const root = scrollRef.current;
    const sentinel = sentinelRef.current;
    if (!root || !sentinel || !hasMore) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) loadMore();
      },
      { root, rootMargin: "80px", threshold: 0 }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, loadMore, visibleCount]);

  return (
    <div
      className={cn(
        "flex h-full min-h-0 w-[300px] min-w-[300px] max-w-[340px] flex-[1_1_300px] flex-col rounded-xl border bg-surface/60 overflow-hidden transition-colors",
        isDragOver ? "border-brand ring-2 ring-brand/20" : "border-line"
      )}
      data-testid={`enquiry-kanban-column-${stage.toLowerCase().replace(/\s+/g, "-")}`}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragOver(false);
        const enquiryId = e.dataTransfer.getData("text/enquiry-id");
        const fromStage = e.dataTransfer.getData("text/pipeline-stage");
        if (!enquiryId || !fromStage || fromStage === stage) return;
        onDropEnquiry(enquiryId, fromStage, stage);
      }}
    >
      <div
        className={cn(
          "flex items-center justify-between gap-2 border-b border-line px-3 py-2.5 shrink-0",
          colors.header
        )}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className={cn("h-2 w-2 shrink-0 rounded-full", colors.dot)} />
          <span className="truncate text-sm font-semibold text-ink">{stage}</span>
        </div>
        <span className="shrink-0 rounded-md bg-canvas px-2 py-0.5 text-[11px] tabular-nums text-ink-muted border border-line/70">
          {loading ? "…" : items.length}
        </span>
      </div>

      <div
        ref={scrollRef}
        className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overflow-x-hidden p-2 scroll-thin"
      >
        {loading ? (
          Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="h-[108px] shrink-0 animate-pulse rounded-lg border border-line/60 bg-canvas/60" />
          ))
        ) : items.length === 0 ? (
          <div className="flex flex-1 items-center justify-center py-10 text-xs text-ink-muted">
            No enquiries
          </div>
        ) : (
          <>
            {visibleItems.map((enquiry) => (
              <div
                key={enquiry.id}
                className={cn(draggingId === enquiry.id && "opacity-40")}
              >
                <EnquiryCard
                  enquiry={enquiry}
                  onRetry={onRetry}
                  retryingId={retryingId}
                  onDragStart={onDragStart}
                  onDragEnd={onDragEnd}
                />
              </div>
            ))}

            {hasMore ? (
              <div ref={sentinelRef} className="flex items-center justify-center py-2">
                {isLoadingMore ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-ink-muted" />
                ) : (
                  <button
                    type="button"
                    onClick={loadMore}
                    className="text-[11px] text-ink-muted hover:text-brand transition-colors"
                  >
                    Load {Math.min(LOAD_MORE_COUNT, items.length - visibleCount)} more
                  </button>
                )}
              </div>
            ) : items.length > INITIAL_VISIBLE ? (
              <p className="py-1.5 text-center text-[10px] text-ink-muted">All loaded</p>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
