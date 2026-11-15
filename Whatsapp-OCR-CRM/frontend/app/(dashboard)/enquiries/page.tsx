"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "../../../lib/api";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Search, List, Kanban } from "lucide-react";
import { timeAgo } from "../../../lib/format";
import { EnquiryPipelineColumn } from "./_components/enquiry-pipeline-column";
import {
  StageMoveConfirmDialog,
  shouldSkipStageMoveConfirm,
} from "./_components/stage-move-confirm-dialog";
import type { EnquiryBoardItem } from "./_components/enquiry-card";
import {
  ENQUIRY_PIPELINE_STAGES,
  ENQUIRY_STAGE_COLUMN_COLORS,
  ENQUIRY_STAGE_LIST_COLORS,
  WORKFLOW_STATUS_BADGE,
} from "../../../lib/enquiry-pipeline-stages";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useBranding } from "../../../lib/branding-context";

const STAGES = ENQUIRY_PIPELINE_STAGES;
const COLUMN_HEADER = ENQUIRY_STAGE_COLUMN_COLORS;
const LIST_STAGE_COLORS = ENQUIRY_STAGE_LIST_COLORS;

export default function EnquiriesBoardPage() {
  const router = useRouter();
  const { branding } = useBranding();
  const [items, setItems] = useState<EnquiryBoardItem[]>([]);
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState<"list" | "kanban">("kanban");
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [pendingMove, setPendingMove] = useState<{
    enquiryId: string;
    fromStage: string;
    toStage: string;
    customerName: string;
  } | null>(null);

  const fetchBoard = async (cancel = false) => {
    try {
      const r = await api.get("/enquiries/board", { params: q ? { q } : {} });
      if (!cancel) setItems(r.data.items || []);
    } catch (err) {
      console.error(err);
      if (!cancel) toast.error("Could not load enquiry board");
    } finally {
      if (!cancel) setLoading(false);
    }
  };

  useEffect(() => {
    let cancel = false;
    setLoading(true);
    fetchBoard(cancel);
    return () => {
      cancel = true;
    };
  }, [q]);

  const applyStageChange = async (enquiryId: string, newStage: string) => {
    const prev = items;
    setItems((list) =>
      list.map((item) =>
        item.id === enquiryId ? { ...item, pipelineStage: newStage } : item
      )
    );
    try {
      await api.patch(`/enquiries/${enquiryId}/pipeline-stage`, { stage: newStage });
    } catch (error) {
      console.error("Failed to update enquiry stage:", error);
      setItems(prev);
      toast.error("Could not update stage");
    }
  };

  const handleDropEnquiry = (enquiryId: string, fromStage: string, toStage: string) => {
    if (fromStage === toStage) return;
    const enquiry = items.find((i) => i.id === enquiryId);
    const customerName = enquiry?.customer.name?.trim() || enquiry?.customer.phone || "Enquiry";

    if (shouldSkipStageMoveConfirm()) {
      void applyStageChange(enquiryId, toStage);
      return;
    }

    setPendingMove({ enquiryId, fromStage, toStage, customerName });
  };

  const handleRetry = async (enquiryId: string) => {
    setRetryingId(enquiryId);
    try {
      await api.post(`/enquiries/${enquiryId}/retry-batch`);
      toast.success("Retrying batch OCR…");
      await fetchBoard();
    } catch (err: any) {
      toast.error(err?.response?.data?.detail || "Failed to retry");
    } finally {
      setRetryingId(null);
    }
  };

  const grouped = useMemo(
    () =>
      STAGES.reduce(
        (acc, stage) => {
          acc[stage] = items.filter((item) => (item.pipelineStage || "New") === stage);
          return acc;
        },
        {} as Record<string, EnquiryBoardItem[]>
      ),
    [items]
  );

  return (
    <div className="p-4 lg:p-6 text-ink">
      <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <div className="text-[10px] uppercase tracking-wider text-ink-muted">
            {branding?.companyName ?? "Your business"} · Enquiries
          </div>
          <h1 className="font-display text-2xl font-semibold mt-0.5 text-ink">Enquiry Pipeline</h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-56">
            <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-ink-muted" />
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search enquiries…"
              className="h-8 pl-8 text-sm bg-surface border-line text-ink"
              data-testid="enquiry-board-search"
            />
          </div>

          <div className="flex rounded-md border border-line bg-surface p-0.5">
            <button
              onClick={() => setViewMode("kanban")}
              className={`rounded p-1.5 transition-colors ${
                viewMode === "kanban"
                  ? "bg-brand text-white"
                  : "text-ink-muted hover:text-ink hover:bg-secondary/50"
              }`}
              title="Kanban Board"
              data-testid="enquiry-view-kanban"
            >
              <Kanban className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => setViewMode("list")}
              className={`rounded p-1.5 transition-colors ${
                viewMode === "list"
                  ? "bg-brand text-white"
                  : "text-ink-muted hover:text-ink hover:bg-secondary/50"
              }`}
              title="List View"
              data-testid="enquiry-view-list"
            >
              <List className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {viewMode === "kanban" && (
        <div className="overflow-x-auto overflow-y-hidden scroll-thin">
          <div className="flex h-[calc(100vh-160px)] min-h-[480px] w-max min-w-full items-stretch gap-3 pb-1">
            {STAGES.map((stage) => (
              <EnquiryPipelineColumn
                key={stage}
                stage={stage}
                items={grouped[stage] || []}
                colors={COLUMN_HEADER[stage] || COLUMN_HEADER.New}
                loading={loading}
                onDropEnquiry={handleDropEnquiry}
                onRetry={handleRetry}
                retryingId={retryingId}
                draggingId={draggingId}
                onDragStart={setDraggingId}
                onDragEnd={() => setDraggingId(null)}
              />
            ))}
          </div>
        </div>
      )}

      {viewMode === "list" && (
        <div className="rounded-lg border border-line bg-surface shadow-card overflow-hidden">
          {loading ? (
            <div className="px-4 py-10 text-center text-sm text-ink-muted">Loading enquiries…</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-canvas/80 border-b border-line text-left text-[11px] uppercase tracking-wide text-ink-muted">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Customer</th>
                    <th className="px-4 py-2.5 font-medium">Phone</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 font-medium">Items</th>
                    <th className="px-4 py-2.5 font-medium">Updated</th>
                    <th className="px-4 py-2.5 font-medium">Stage</th>
                  </tr>
                </thead>
                <tbody>
                  {items.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-ink-muted">
                        No enquiries on the board
                      </td>
                    </tr>
                  ) : (
                    items.map((enquiry) => (
                      <tr
                        key={enquiry.id}
                        className="border-b border-line/70 hover:bg-canvas/50 cursor-pointer"
                        onClick={() => router.push(`/enquiries/${enquiry.id}`)}
                        data-testid={`enquiry-list-row-${enquiry.id}`}
                      >
                        <td className="px-4 py-3">
                          <div className="font-medium text-ink">
                            {enquiry.customer.name?.trim() || "Unknown"}
                          </div>
                          {enquiry.customer.company ? (
                            <div className="text-[11px] text-ink-muted">{enquiry.customer.company}</div>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 tabular-nums text-ink-muted">{enquiry.customer.phone}</td>
                        <td className="px-4 py-3">
                          <span
                            className={cn(
                              "inline-flex rounded-md border px-1.5 py-0.5 text-[10px] font-medium uppercase",
                              WORKFLOW_STATUS_BADGE[enquiry.status] || WORKFLOW_STATUS_BADGE.DRAFT
                            )}
                          >
                            {enquiry.status}
                          </span>
                        </td>
                        <td className="px-4 py-3 tabular-nums">{enquiry.itemsCount}</td>
                        <td className="px-4 py-3 text-ink-muted text-xs">{timeAgo(enquiry.updatedAt)}</td>
                        <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                          <Select
                            value={enquiry.pipelineStage || "New"}
                            onValueChange={(val) => void applyStageChange(enquiry.id, val)}
                          >
                            <SelectTrigger
                              className={cn(
                                "h-7 w-[130px] text-[11px] bg-surface border-line",
                                LIST_STAGE_COLORS[enquiry.pipelineStage || "New"]?.text
                              )}
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent className="bg-surface border-line text-ink">
                              {STAGES.map((s) => (
                                <SelectItem key={s} value={s} className="text-xs">
                                  {s}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <StageMoveConfirmDialog
        open={!!pendingMove}
        customerName={pendingMove?.customerName || ""}
        fromStage={pendingMove?.fromStage || ""}
        toStage={pendingMove?.toStage || ""}
        onCancel={() => setPendingMove(null)}
        onConfirm={() => {
          if (pendingMove) {
            void applyStageChange(pendingMove.enquiryId, pendingMove.toStage);
          }
          setPendingMove(null);
        }}
      />
    </div>
  );
}
