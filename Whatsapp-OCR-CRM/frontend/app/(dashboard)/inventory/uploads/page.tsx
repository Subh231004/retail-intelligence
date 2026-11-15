"use client";

import { useEffect, useState, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { api } from "../../../../lib/api";
import { Button } from "@/components/ui/button";
import { ArrowLeft, ClipboardList, FileText, Loader2, Trash2 } from "lucide-react";
import { formatDate } from "../../../../lib/format";

interface BatchSummary {
  batchId: string;
  status: string;
  itemCount: number;
  createdAt: string;
}

function StatusPill({ status }: { status: string }) {
  if (status === "completed") {
    return (
      <span className="inline-flex items-center text-xs font-medium text-green-700 bg-green-50 border border-green-200 rounded-full px-2 py-0.5">
        Completed
      </span>
    );
  }
  if (status === "reviewing") {
    return (
      <span className="inline-flex items-center text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded-full px-2 py-0.5">
        In Review
      </span>
    );
  }
  return (
    <span className="inline-flex items-center text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-full px-2 py-0.5">
      Pending
    </span>
  );
}

export default function UploadsQueuePage() {
  const router = useRouter();
  const [batches, setBatches] = useState<BatchSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [clearing, setClearing] = useState(false);
  const selectAllRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    (async () => {
      try {
        const r = await api.get("/inventory-batch/list");
        setBatches(r.data.batches || []);
      } catch {
        // Non-critical
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const pendingBatches = batches.filter((b) => b.status !== "completed");
  const completedBatches = batches.filter((b) => b.status === "completed");

  // Visible batches are all batches currently in the list
  const allVisibleIds = batches.map((b) => b.batchId);
  const allSelected = allVisibleIds.length > 0 && allVisibleIds.every((id) => selected.has(id));
  const someSelected = allVisibleIds.some((id) => selected.has(id)) && !allSelected;

  const toggleAll = useCallback(() => {
    if (allSelected) {
      setSelected(new Set());
    } else {
      setSelected(new Set(allVisibleIds));
    }
  }, [allSelected, allVisibleIds]);

  const toggleBatch = useCallback((batchId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(batchId)) {
        next.delete(batchId);
      } else {
        next.add(batchId);
      }
      return next;
    });
  }, []);

  // Indeterminate state for select-all checkbox
  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someSelected;
    }
  }, [someSelected]);

  const handleClearSelected = useCallback(async () => {
    if (selected.size === 0) return;

    const selectedBatchList = batches.filter((b) => selected.has(b.batchId));
    const completedCount = selectedBatchList.filter((b) => b.status === "completed").length;
    const nonCompletedCount = selectedBatchList.length - completedCount;

    // Confirm — different message for pending/reviewing vs completed
    let confirmed = false;
    if (nonCompletedCount > 0) {
      confirmed = window.confirm(
        `${nonCompletedCount} batch(es) are still pending or in review. Clearing them will remove all extracted items.\n\nContinue?`
      );
    } else {
      confirmed = window.confirm(`Clear ${completedCount} completed batch(es) from the queue?`);
    }
    if (!confirmed) return;

    setClearing(true);
    try {
      const r = await api.post("/inventory-batch/clear", {
        batchIds: Array.from(selected),
        force: true,
      });

      const clearedSet = new Set<string>(r.data.cleared || []);
      setBatches((prev) => prev.filter((b) => !clearedSet.has(b.batchId)));
      setSelected(new Set());
    } catch {
      // Non-critical
    } finally {
      setClearing(false);
    }
  }, [selected, batches]);

  if (loading) {
    return (
      <div className="p-8 lg:p-12 flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-ink-muted" />
      </div>
    );
  }

  return (
    <div className="p-8 lg:p-12 text-ink">
      <div className="mb-6">
        <Link
          href="/inventory"
          className="inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-ink transition-colors"
        >
          <ArrowLeft className="h-4 w-4" /> Back to Inventory
        </Link>
      </div>

      <div className="mb-6">
        <div className="text-xs uppercase tracking-wider text-ink-muted">Upload Review</div>
        <h1 className="font-display text-3xl font-semibold mt-1 text-ink">Review Queue</h1>
        <p className="text-ink-muted text-sm mt-1">
          {batches.length === 0
            ? "No upload batches yet."
            : `${batches.length} batch(es) total — ${pendingBatches.length} pending review`}
        </p>
      </div>

      {batches.length === 0 ? (
        <div className="rounded-lg border border-line bg-surface py-16 text-center">
          <ClipboardList className="h-10 w-10 text-ink-muted/50 mx-auto mb-3" />
          <p className="text-ink-muted text-sm mb-4">No batches to review</p>
          <p className="text-ink-muted text-xs mb-6">
            Upload inventory files from the Inventory page to start reviewing extracted items.
          </p>
          <Button
            onClick={() => router.push("/inventory")}
            variant="outline"
            className="border-line text-ink"
          >
            Go to Inventory
          </Button>
        </div>
      ) : (
        <div className="space-y-8">
          {/* Selection toolbar */}
          <div className="flex items-center gap-3">
            <input
              ref={selectAllRef}
              type="checkbox"
              checked={allSelected}
              onChange={toggleAll}
              className="h-4 w-4 rounded border-line shrink-0 cursor-pointer"
              style={{ accentColor: "var(--color-brand, #6366f1)" }}
              aria-label="Select all batches"
            />
            <span className="text-sm text-ink-muted">
              {selected.size === 0
                ? "Select batches"
                : `${selected.size} selected`}
            </span>
            {selected.size > 0 && (
              <Button
                variant="outline"
                size="sm"
                className="ml-auto border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700"
                onClick={handleClearSelected}
                disabled={clearing}
              >
                <Trash2 className="h-3.5 w-3.5 mr-1" />
                {clearing ? "Clearing..." : `Clear Selected (${selected.size})`}
              </Button>
            )}
          </div>

          {pendingBatches.length > 0 && (
            <div>
              <h2 className="text-sm font-semibold text-ink uppercase tracking-wider mb-3">
                Pending Review ({pendingBatches.length})
              </h2>
              <div className="space-y-2">
                {pendingBatches.map((batch) => (
                  <div
                    key={batch.batchId}
                    className={`flex items-center gap-4 p-4 rounded-lg border transition-colors ${
                      selected.has(batch.batchId)
                        ? "border-brand/40 bg-brand/5"
                        : "border-line bg-surface hover:bg-canvas"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={selected.has(batch.batchId)}
                      onChange={() => toggleBatch(batch.batchId)}
                      className="h-4 w-4 rounded border-line shrink-0 cursor-pointer"
                      style={{ accentColor: "var(--color-brand, #6366f1)" }}
                    />
                    <Link
                      href={`/inventory/uploads/${batch.batchId}`}
                      className="flex items-center gap-4 flex-1 min-w-0"
                    >
                      <FileText className="h-5 w-5 text-ink-muted shrink-0" />
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-medium text-ink truncate">
                          Batch {batch.batchId.slice(0, 8)}
                        </div>
                        <div className="text-xs text-ink-muted">
                          {batch.itemCount} item(s) &middot; {formatDate(batch.createdAt)}
                        </div>
                      </div>
                      <StatusPill status={batch.status} />
                    </Link>
                  </div>
                ))}
              </div>
            </div>
          )}

          {completedBatches.length > 0 && (
            <div>
              <h2 className="text-sm font-semibold text-ink uppercase tracking-wider mb-3">
                Completed ({completedBatches.length})
              </h2>
              <div className="space-y-2">
                {completedBatches.map((batch) => (
                  <div
                    key={batch.batchId}
                    className={`flex items-center gap-4 p-4 rounded-lg border transition-colors ${
                      selected.has(batch.batchId)
                        ? "border-brand/40 bg-brand/5"
                        : "border-line bg-canvas hover:bg-surface opacity-70 hover:opacity-100"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={selected.has(batch.batchId)}
                      onChange={() => toggleBatch(batch.batchId)}
                      className="h-4 w-4 rounded border-line shrink-0 cursor-pointer"
                      style={{ accentColor: "var(--color-brand, #6366f1)" }}
                    />
                    <Link
                      href={`/inventory/uploads/${batch.batchId}`}
                      className="flex items-center gap-4 flex-1 min-w-0"
                    >
                      <FileText className="h-5 w-5 text-ink-muted shrink-0" />
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-medium text-ink truncate">
                          Batch {batch.batchId.slice(0, 8)}
                        </div>
                        <div className="text-xs text-ink-muted">
                          {batch.itemCount} item(s) &middot; {formatDate(batch.createdAt)}
                        </div>
                      </div>
                      <StatusPill status={batch.status} />
                    </Link>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
