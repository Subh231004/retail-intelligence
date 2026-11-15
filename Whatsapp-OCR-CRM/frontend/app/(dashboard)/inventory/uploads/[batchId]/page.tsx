"use client";

import { useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { api } from "../../../../../lib/api";
import { Button } from "@/components/ui/button";
import {
  ArrowLeft,
  CheckCircle,
  XCircle,
  Loader2,
  AlertTriangle,
  PackagePlus,
  Ban,
  LinkIcon,
} from "lucide-react";
import { toast } from "sonner";
import {
  ProductOption,
} from "@/components/ui/product-search-popover";
import { BatchItemRow } from "@/components/ui/batch-item-row";

interface BatchItem {
  id: string;
  status: "pending" | "approved" | "rejected";
  fileName: string;
  sheetName: string | null;
  rowNumber: number | null;
  raw: Record<string, unknown>;
  extractionType: string;
  approvedAt?: string;
  resolved?: {
    name: string;
    quantity: string | null;
    unit: string;
    rate: string | null;
    sku: string | null;
    category: string | null;
    inventoryId: string;
    linkedToExisting: boolean;
    linkedInventoryName?: string | null;
  } | null;
}

interface Batch {
  batchId: string;
  status: string;
  fileCount: number;
  files: Array<{ fileName: string; s3Key: string }>;
  items: BatchItem[];
  itemCount: number;
  approvedCount: number;
  rejectedCount: number;
  createdAt: string;
}

interface BatchItemSuggestion {
  extractedName: string;
  suggestedName: string | null;
  suggestedUnit: string | null;
  suggestedInventoryId: string | null;
  suggestedRate: number | null;
  hitCount: number | null;
  confidence: "high" | "none";
}

interface InventoryMatch {
  id: string;
  name: string;
  unit: string | null;
  rate: number | null;
  score: number;
  isExact: boolean;
  learned?: boolean;
  skuMatch?: boolean;
  hitCount?: number;
}

interface InventoryCandidate {
  id: string;
  name: string;
  unit: string | null;
  rate: number | null;
  score: number;
}

interface LookupResult {
  name: string;
  match: InventoryMatch | null;
  candidates: InventoryCandidate[];
}

interface FieldMappingResult {
  productName: string | null;
  quantity: number | null;
  unit: string | null;
  rate: number | null;
  sku: string | null;
  category: string | null;
}

function normalizeKey(k: string): string {
  return k.toLowerCase().replace(/[\s_-]+/g, "");
}

function extractName(raw: Record<string, unknown>): string {
  const entries = Object.entries(raw);
  const NAME_KEYS = new Set([
    "productname", "product_name", "product", "name",
    "itemname", "item_name", "item",
    "itemdescription", "item_description", "description",
    "productdescription", "product_description",
    "material", "materialname",
  ]);
  for (const [k, v] of entries) {
    if (v == null || v === "") continue;
    if (NAME_KEYS.has(normalizeKey(k))) {
      const s = String(v).trim();
      if (s.length > 0) return s;
    }
  }
  for (const [k, v] of entries) {
    if (v == null || v === "") continue;
    const nk = normalizeKey(k);
    if (nk.includes("name") || nk.includes("product") || nk.includes("item")) {
      const s = String(v).trim();
      if (s.length > 0) return s;
    }
  }
  return "";
}

function extractSku(raw: Record<string, unknown>): string {
  const entries = Object.entries(raw);
  const SKU_KEYS = new Set([
    "sku", "productcode", "product_code", "itemcode", "item_code",
    "code", "article", "model", "partnumber", "part_number",
  ]);
  for (const [k, v] of entries) {
    if (v == null || v === "") continue;
    if (SKU_KEYS.has(normalizeKey(k))) {
      const s = String(v).trim();
      if (s.length > 0) return s;
    }
  }
  return "";
}

function extractQty(raw: Record<string, unknown>): string {
  const entries = Object.entries(raw);
  const QTY_KEYS = new Set([
    "quantity", "qty", "stock", "availablestock", "available_stock",
    "instock", "in_stock", "openingstock", "opening_stock",
    "currentstock", "current_stock", "balancestock", "balance_stock",
    "balance", "qtyavailable", "qty_available", "stockqty", "stock_qty",
    "availableqty", "available_qty",
  ]);
  for (const [k, v] of entries) {
    if (v == null || v === "") continue;
    if (QTY_KEYS.has(normalizeKey(k))) {
      const n = Number(v);
      if (!isNaN(n) && n >= 0) return String(n);
    }
  }
  for (const [k, v] of entries) {
    if (v == null || v === "") continue;
    const nk = normalizeKey(k);
    if (
      nk.includes("qty") || nk.includes("stock") || nk.includes("quantity") ||
      nk.includes("count") || nk.includes("balance") || nk.includes("pieces")
    ) {
      const n = Number(v);
      if (!isNaN(n) && n >= 0) return String(n);
    }
  }
  return "";
}

function extractUnit(raw: Record<string, unknown>): string {
  const v = raw.unit || raw.Unit;
  return v != null ? String(v) : "";
}

function extractRate(raw: Record<string, unknown>): string {
  const v =
    raw.rate ||
    raw.price ||
    raw.cost ||
    raw.Rate ||
    raw.Price ||
    raw.Cost ||
    raw.mrp;
  return v != null ? String(v) : "";
}

function buildProductOptions(
  lookup: LookupResult | undefined,
  suggestion: BatchItemSuggestion | undefined
): ProductOption[] {
  const options: ProductOption[] = [];
  const seen = new Set<string>();

  if (suggestion && suggestion.confidence === "high" && suggestion.suggestedInventoryId) {
    options.push({
      id: suggestion.suggestedInventoryId,
      name: suggestion.suggestedName || suggestion.extractedName,
      unit: suggestion.suggestedUnit,
      rate: suggestion.suggestedRate,
      source: "suggestion",
      hitCount: suggestion.hitCount ?? undefined,
    });
    seen.add(suggestion.suggestedInventoryId);
  }

  if (lookup?.match) {
    const m = lookup.match;
    if (!seen.has(m.id)) {
      options.push({
        id: m.id,
        name: m.name,
        unit: m.unit,
        rate: m.rate,
        source: "exact",
        score: m.score,
      });
      seen.add(m.id);
    }
  }

  if (lookup?.candidates) {
    for (const c of lookup.candidates) {
      if (!seen.has(c.id)) {
        options.push({
          id: c.id,
          name: c.name,
          unit: c.unit,
          rate: c.rate,
          source: "similar",
          score: c.score,
        });
        seen.add(c.id);
      }
    }
  }

  return options;
}

export default function BatchReviewPage() {
  const params = useParams();
  const router = useRouter();
  const batchId = params.batchId as string;

  const [batch, setBatch] = useState<Batch | null>(null);
  const [loading, setLoading] = useState(true);
  const [bulkApproving, setBulkApproving] = useState(false);
  const [bulkRejecting, setBulkRejecting] = useState(false);
  const [suggestions, setSuggestions] = useState<
    Record<string, BatchItemSuggestion>
  >({});
  const [lookups, setLookups] = useState<Record<string, LookupResult>>({});
  const [fieldMappings, setFieldMappings] = useState<
    Record<string, FieldMappingResult>
  >({});
  const [mappingsLoaded, setMappingsLoaded] = useState(false);

  // Track which items the user has manually edited, so the LLM init never
  // overwrites an explicit user correction.
  const userEditedRef = useRef<Set<string>>(new Set());

  const [mappingChoices, setMappingChoices] = useState<
    Record<string, ProductOption | null>
  >({});
  const [allEditedFields, setAllEditedFields] = useState<
    Record<string, Record<string, string>>
  >({});
  const [categories, setCategories] = useState<string[]>([]);

  // Selection state — initialized empty, auto-selected after batch loads
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  // Track whether user has manually deselected any rows (to avoid re-selecting)
  const userDeselectedRef = useRef<Set<string>>(new Set());
  // Track whether initial auto-select has been done for this batch
  const autoSelectedRef = useRef<string | null>(null);
  // Guard against duplicate simultaneous approve-submit requests.
  const approveRef = useRef(false);

  const loadBatch = async () => {
    try {
      const r = await api.get(`/inventory-batch/${batchId}`);
      setBatch(r.data.batch);
    } catch {
      toast.error("Failed to load batch");
      router.push("/inventory");
    } finally {
      setLoading(false);
    }
  };

  // Non-fatal batch refresh used AFTER inventory has already been committed.
  // A refresh failure here must never be surfaced as an operation failure
  // (the writes succeeded); we simply log/drop it and keep the current view.
  const safeRefresh = async () => {
    try {
      const r = await api.get(`/inventory-batch/${batchId}`);
      setBatch(r.data.batch);
    } catch {
      /* refresh is best-effort after a confirmed commit */
    }
  };

  const loadCategories = async () => {
    try {
      const r = await api.get("/inventory/categories");
      setCategories(r.data.categories || []);
    } catch {
      /* non-critical */
    }
  };

  const loadSuggestions = async (items: BatchItem[]) => {
    const pendingItems = items.filter((i) => i.status === "pending");
    if (pendingItems.length === 0) return;
    try {
      const payload = pendingItems.map((item) => ({
        extractedName: extractName(item.raw),
        rawText:
          typeof item.raw?.text === "string" ? item.raw.text : undefined,
      }));
      const r = await api.post(
        "/inventory-batch/suggest",
        { items: payload },
        { timeout: 120000 }
      );
      const map: Record<string, BatchItemSuggestion> = {};
      for (let i = 0; i < pendingItems.length; i++) {
        const s = r.data.suggestions[i];
        if (s) map[pendingItems[i].id] = s;
      }
      setSuggestions(map);
    } catch {
      /* non-critical */
    }
  };

  const loadLookups = async (items: BatchItem[]) => {
    const pendingItems = items.filter((i) => i.status === "pending");
    if (pendingItems.length === 0) return;
    try {
      const payload = pendingItems.map((item) => ({
        name: extractName(item.raw),
        sku: extractSku(item.raw),
        unit: extractUnit(item.raw) || null,
      }));
      const r = await api.post(
        "/inventory-batch/lookup",
        { items: payload },
        { timeout: 120000 }
      );
      const map: Record<string, LookupResult> = {};
      for (let i = 0; i < pendingItems.length; i++) {
        const result = r.data.results[i];
        if (result) map[pendingItems[i].id] = result;
      }
      setLookups(map);
    } catch {
      /* non-critical */
    }
  };

  const loadFieldMappings = async (items: BatchItem[]) => {
    const pendingItems = items.filter((i) => i.status === "pending");
    try {
      if (pendingItems.length === 0) return;
      const payload = pendingItems.map((item) => ({
        id: item.id,
        fileName: item.fileName,
        raw: item.raw,
      }));
      // Per-file LLM mapping runs one call per source file, so a multi-file
      // upload (5+ Excel files) can take well over the global 10s axios timeout.
      // Override to a generous budget like the upload call so the mapping isn't
      // cut off mid-run and dropped to the heuristic fallback.
      const r = await api.post(
        "/inventory-batch/map-fields",
        { items: payload },
        { timeout: 120000 }
      );
      setFieldMappings(r.data.mappings || {});
    } catch (e: any) {
      // LLM mapping failed — reveal the page with the heuristic fallback instead
      // of an endless loader, but never silently: tell the user fields were
      // auto-filled from raw extraction.
      toast.warning(
        e?.response?.data?.error || "Auto-mapping failed — review fields below"
      );
    } finally {
      // Signal that LLM mapping attempt is complete (success or fallback).
      // Runs for completed batches too (no pending items), so the loading
      // gate always resolves and the read-only view can be revealed.
      setMappingsLoaded(true);
    }
  };

  useEffect(() => {
    loadBatch();
  }, [batchId]);

  useEffect(() => {
    loadCategories();
    if (batch) {
      loadSuggestions(batch.items);
      loadLookups(batch.items);
      loadFieldMappings(batch.items);
    }
  }, [batch?.batchId, batch?.items?.length]);

  // Initialize fields for all pending items — LLM mappings are primary, heuristic fallback.
  // Runs once the LLM map attempt completes, so "Stock" rows get quantity from the LLM
  // instead of locking in 0. Fills empty slots and upgrades any fallback values; never
  // overwrites an item the user has already edited.
  useEffect(() => {
    if (!batch || !mappingsLoaded) return;
    setAllEditedFields((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const item of batch.items) {
        if (item.status !== "pending") continue;
        if (userEditedRef.current.has(item.id)) continue;
        const fm = fieldMappings[item.id];
        const previous = prev[item.id] || {};
        const mappedQty =
          fm?.quantity != null && !isNaN(fm.quantity) ? String(fm.quantity) : "";
        const fallbackQty = extractQty(item.raw);
        const quantity = mappedQty || previous.quantity || fallbackQty;
        const nextFields = {
          name: fm?.productName || previous.name || extractName(item.raw) || "",
          unit: fm?.unit || previous.unit || extractUnit(item.raw) || "",
          rate:
            (fm?.rate != null && !isNaN(fm.rate) ? String(fm.rate) : "") ||
            previous.rate ||
            extractRate(item.raw) ||
            "",
          quantity,
          sku: fm?.sku || previous.sku || "",
          category: fm?.category || previous.category || "",
        };
        if (JSON.stringify(previous) !== JSON.stringify(nextFields)) {
          next[item.id] = nextFields;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    setMappingChoices((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const item of batch.items) {
        if (item.status !== "pending") continue;
        // Skip only if USER manually edited this choice — always re-derive
        // from latest lookups/suggestions/fieldMappings otherwise.
        if (userEditedRef.current.has(item.id) && prev[item.id] !== undefined) continue;
        const lk = lookups[item.id];
        const sug = suggestions[item.id];
        const fm = fieldMappings[item.id];
        const extractedName = fm?.productName || extractName(item.raw);
        const fallbackName = extractedName || "New Product";

        // Prefer, in order: exact inventory match, confirmed learned mapping, best similar candidate.
        // Only fall back to NEW when no suitable existing/learned match exists.
        if (lk?.match) {
          next[item.id] = {
            id: lk.match.id,
            name: lk.match.name,
            unit: lk.match.unit,
            rate: lk.match.rate,
            source: lk.match.learned ? "suggestion" : "exact",
            score: lk.match.score,
            hitCount: lk.match.hitCount,
          };
        } else if (sug && sug.confidence === "high" && sug.suggestedInventoryId) {
          next[item.id] = {
            id: sug.suggestedInventoryId,
            name: sug.suggestedName || fallbackName,
            unit: sug.suggestedUnit,
            rate: sug.suggestedRate,
            source: "suggestion",
            hitCount: sug.hitCount ?? undefined,
          };
        } else if (lk?.candidates && lk.candidates.length > 0) {
          const best = lk.candidates[0];
          next[item.id] = {
            id: best.id,
            name: best.name,
            unit: best.unit,
            rate: best.rate,
            source: "similar",
            score: best.score,
          };
        } else {
          next[item.id] = { id: "__new__", name: fallbackName, source: "suggestion" };
        }
        changed = true;
      }
      return changed ? next : prev;
    });
  }, [batch?.batchId, lookups, fieldMappings, mappingsLoaded]);

  // Auto-select all pending rows after batch loads (once per batch)
  useEffect(() => {
    if (!batch) return;
    if (autoSelectedRef.current === batch.batchId) return;
    const pendingIds = batch.items
      .filter((i) => i.status === "pending")
      .map((i) => i.id);
    if (pendingIds.length === 0) return;
    autoSelectedRef.current = batch.batchId;
    // Reset user deselections for new batch
    userDeselectedRef.current = new Set();
    setSelectedIds(new Set(pendingIds));
  }, [batch?.batchId]);

  // Auto-fill fields when mapping choice changes
  const handleMappingChange = (itemId: string, option: ProductOption | null) => {
    if (!option) {
      setMappingChoices((prev) => ({ ...prev, [itemId]: null }));
      return;
    }
    userEditedRef.current.add(itemId);
    setMappingChoices((prev) => ({ ...prev, [itemId]: option }));
    const item = batch?.items.find((i) => i.id === itemId);
    const extractedName = item ? extractName(item.raw) : "";
    if (option.id === "__new__") {
      setAllEditedFields((prev) => {
        const current = prev[itemId] || {};
        return { ...prev, [itemId]: { ...current, name: extractedName || current.name } };
      });
    } else {
      setAllEditedFields((prev) => {
        const current = prev[itemId] || {};
        const updated = { ...current };
        updated.name = option.name;
        if (option.unit) updated.unit = option.unit;
        if (option.rate != null) updated.rate = String(option.rate);
        return { ...prev, [itemId]: updated };
      });
    }
  };

  const updateField = (itemId: string, key: string, value: string) => {
    userEditedRef.current.add(itemId);
    setAllEditedFields((prev) => ({
      ...prev,
      [itemId]: { ...(prev[itemId] || {}), [key]: value },
    }));
  };

  const getInventoryIdForItem = (item: BatchItem): string | null => {
    const choice = mappingChoices[item.id];
    if (!choice || choice.id === "__new__") return null;
    return choice.id;
  };

  const getFieldsForItem = (item: BatchItem): Record<string, string> => {
    const fm = fieldMappings[item.id];
    return allEditedFields[item.id] || {
      name: fm?.productName || extractName(item.raw),
      unit: fm?.unit || extractUnit(item.raw),
      rate: fm?.rate != null ? String(fm.rate) : extractRate(item.raw),
      quantity: fm?.quantity != null ? String(fm.quantity) : extractQty(item.raw),
      sku: fm?.sku || "",
      category: fm?.category || "",
    };
  };

  const handleBulkApprove = async () => {
    if (selectedIds.size === 0) return;
    // Guard against duplicate simultaneous submissions beyond the disabled button
    // (e.g. rapid Enter / double-click racing before `bulkApproving` propagates).
    if (approveRef.current) return;
    approveRef.current = true;
    setBulkApproving(true);
    let committed = false;
    try {
      const items = Array.from(selectedIds).map((id) => {
        const item = batch!.items.find((i) => i.id === id)!;
        return {
          itemId: id,
          fields: getFieldsForItem(item),
          inventoryId: getInventoryIdForItem(item),
        };
      });
      const r = await api.post(`/inventory-batch/${batchId}/approve-selected`, {
        items,
      }, { timeout: 120000 });
      const data = r.data || {};
      const approved = data.approvedCount as number;
      const errors = data.errors as
        | Array<{ itemId: string; error: string }>
        | undefined;
      const skipped = data.skipped as
        | Array<{ itemId: string; error: string }>
        | undefined;

      // Success is ONLY when the backend committed the transaction.
      if (data.committed && data.ok) {
        committed = true;
        if (errors && errors.length > 0) {
          const errorDetails = errors.map((e) => e.error.split("\n")[0]).join("; ");
          toast.warning(`Added ${approved} item(s), ${errors.length} failed: ${errorDetails}`);
        } else if (skipped && skipped.length > 0) {
          toast.warning(
            `Added ${approved} item(s); ${skipped.length} already processed`
          );
        } else {
          toast.success(`Added ${approved} item(s) to inventory`);
        }
        setSelectedIds(new Set());
        // Refresh the inventory + review queue. A refresh failure is NOT an
        // operation failure — inventory already committed, so never turn it into
        // a failure toast.
        await safeRefresh();
        return;
      }

      // The backend ROLLED BACK the whole transaction (all-or-nothing).
      const rollbackDetails = errors?.length
        ? errors.map((e) => e.error.split("\n")[0]).join("; ")
        : data.error || "One or more rows could not be added";
      toast.error(`No items were added: ${rollbackDetails}`, { duration: 7000 });
      setSelectedIds(new Set());
      await safeRefresh();
    } catch (e: any) {
      // Only ever show a failure toast here if nothing was committed. If the
      // timeout/error happens AFTER a committed response we already returned above.
      const isTimeout =
        e?.code === "ECONNABORTED" ||
        e?.message?.includes("timeout") ||
        e?.message?.includes("aborted");
      if (isTimeout) {
        toast.warning("Processing is still running on the server — checking status…");
        await safeRefresh();
      } else {
        const msg = e?.response?.data?.error || e?.response?.data?.message;
        toast.error(msg || "Failed to add items to inventory", {
          duration: 7000,
          description: e?.response?.data?.errors?.length
            ? `Rows not added: ${(e.response.data.errors as Array<{ error?: string }>)
                .map((el) => (el.error || "").split("\n")[0])
                .filter(Boolean)
                .join("; ")}`
            : undefined,
        });
      }
    } finally {
      setBulkApproving(false);
      approveRef.current = false;
    }
  };

  const handleBulkReject = async () => {
    if (selectedIds.size === 0) return;
    setBulkRejecting(true);
    try {
      await api.post(`/inventory-batch/${batchId}/reject-selected`, {
        itemIds: Array.from(selectedIds),
      });
      toast.success(`Denied ${selectedIds.size} item(s)`);
      setSelectedIds(new Set());
      await loadBatch();
    } catch (e: any) {
      toast.error(e?.response?.data?.error || "Deny failed");
    } finally {
      setBulkRejecting(false);
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
        userDeselectedRef.current.add(id);
      } else {
        next.add(id);
        userDeselectedRef.current.delete(id);
      }
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (!batch) return;
    const pendingIds = batch.items
      .filter((i) => i.status === "pending")
      .map((i) => i.id);
    const allSel =
      pendingIds.length > 0 && pendingIds.every((id) => selectedIds.has(id));
    if (allSel) {
      setSelectedIds(new Set());
    } else {
      userDeselectedRef.current = new Set();
      setSelectedIds(new Set(pendingIds));
    }
  };

  const pendingCount = batch
    ? batch.items.filter((i) => i.status === "pending").length
    : 0;

  // Keep the full-page skeleton visible until the review payload is fetched AND
  // the LLM mapping (map-fields/suggestions/lookups) has settled. This prevents
  // the pending-review rows from ever flashing with partially-mapped
  // (heuristic-only) fields. `mappingsLoaded` is always resolved in the
  // `finally` of `loadFieldMappings` — even on error, timeout, or a completed
  // batch with no pending items — so the loader can never hang. If the LLM
  // mapping itself fails, the page still reveals with the heuristic fallback and
  // a toast tells the user (never an endless loader).
  if (loading || !batch || !mappingsLoaded) {
    const rowCount = batch ? pendingCount || batch.items.length || 3 : 3;
    const message =
      batch && pendingCount > 0
        ? "Mapping products, category, SKU, and rates…"
        : "Preparing review…";
    return <ReviewSkeleton rowCount={Math.max(rowCount, 1)} message={message} />;
  }

  const pendingItems = batch.items.filter((i) => i.status === "pending");
  const approvedItems = batch.items.filter((i) => i.status === "approved");
  const rejectedItems = batch.items.filter((i) => i.status === "rejected");
  const pendingIds = pendingItems.map((i) => i.id);
  const allPendingSelected =
    pendingIds.length > 0 && pendingIds.every((id) => selectedIds.has(id));
  const somePendingSelected =
    pendingIds.some((id) => selectedIds.has(id)) && !allPendingSelected;
  const selectedCount = selectedIds.size;

  // Readiness: all LLM/suggestion/lookup requests have completed.
  // The button is disabled until mappings settle so the user never submits
  // incomplete heuristic-only data.
  const mappingsReady = mappingsLoaded;

  return (
    <div className="pb-28 text-ink">
      <div className="p-8 lg:p-12">
        <div className="mb-6">
          <Link
            href="/inventory"
            className="inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-ink transition-colors"
          >
            <ArrowLeft className="h-4 w-4" /> Back to Inventory
          </Link>
        </div>

        <div className="flex items-end justify-between mb-6">
          <div>
            <div className="text-xs uppercase tracking-wider text-ink-muted">
              Upload Review
            </div>
            <h1 className="font-display text-3xl font-semibold mt-1 text-ink">
              Review Extracted Items
            </h1>
            <p className="text-ink-muted text-sm mt-1">
              {batch.fileCount} file(s) &middot; {batch.itemCount} item(s)
              extracted
            </p>
          </div>
        </div>

        {pendingItems.length > 0 && (
          <div className="flex items-center gap-2 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-4 py-3 mb-6">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              <strong>Nothing has been created yet.</strong> Map each row to an
              existing product or create new, then click Add to Inventory.
            </span>
          </div>
        )}

        {batch.status === "completed" && (
          <div className="flex items-center gap-2 text-sm text-green-800 bg-green-50 border border-green-200 rounded-md px-4 py-3 mb-6">
            <CheckCircle className="h-4 w-4 shrink-0" />
            <span>
              All items reviewed. {batch.approvedCount} added,{" "}
              {batch.rejectedCount} denied.
            </span>
          </div>
        )}

        <div className="space-y-8">
          {pendingItems.length === 0 && batch.items.length > 0 && (
            <div>
              {/* Column headers — read-only completed view mirrors the review layout */}
              <div className="grid grid-cols-[2rem_1fr_5rem_6rem_6rem_5rem_5rem_5rem] gap-2 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-ink-muted border-b border-line mb-1">
                <div />
                <div>Product</div>
                <div>Qty</div>
                <div>Unit</div>
                <div>Rate</div>
                <div>SKU</div>
                <div>Category</div>
                <div>Status</div>
              </div>
            </div>
          )}
          {pendingItems.length > 0 && (
            <div>
              <div className="flex items-center gap-3 mb-3">
                <input
                  type="checkbox"
                  checked={allPendingSelected}
                  ref={(el) => {
                    if (el) el.indeterminate = somePendingSelected;
                  }}
                  onChange={toggleSelectAll}
                  className="h-4 w-4 rounded border-line text-brand focus:ring-brand"
                />
                <h2 className="text-sm font-semibold text-ink uppercase tracking-wider">
                  Pending Review ({pendingItems.length})
                </h2>
              </div>

              {/* Column headers */}
              <div className="grid grid-cols-[2rem_1fr_5rem_6rem_6rem_5rem_5rem_5rem] gap-2 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-ink-muted border-b border-line mb-1">
                <div />
                <div>Product</div>
                <div>Qty</div>
                <div>Unit</div>
                <div>Rate</div>
                <div>SKU</div>
                <div>Category</div>
                <div>Status</div>
              </div>

              <div className="space-y-1">
                {pendingItems.map((item) => {
                  const isChecked = selectedIds.has(item.id);
                  const fields = allEditedFields[item.id] || (() => {
                    const fm = fieldMappings[item.id];
                    return {
                      name: fm?.productName || extractName(item.raw),
                      unit: fm?.unit || extractUnit(item.raw),
                      rate: fm?.rate != null ? String(fm.rate) : extractRate(item.raw),
                      quantity: fm?.quantity != null ? String(fm.quantity) : extractQty(item.raw),
                      sku: fm?.sku || "",
                      category: fm?.category || "",
                    };
                  })();
                  const productOptions = buildProductOptions(
                    lookups[item.id],
                    suggestions[item.id]
                  );
                  const currentMapping = mappingChoices[item.id] ?? null;
                  const qty = parseFloat(fields.quantity) || 0;
                  const rate = parseFloat(fields.rate) || 0;
                  const amount = qty * rate;

                  return (
                    <BatchItemRow
                      key={item.id}
                      item={item}
                      readOnly={false}
                      name={fields.name || ""}
                      quantity={fields.quantity}
                      unit={fields.unit}
                      rate={fields.rate}
                      sku={fields.sku || ""}
                      category={fields.category || ""}
                      badge={null}
                      selected={isChecked}
                      checked={isChecked}
                      onToggle={() => toggleSelect(item.id)}
                      mappingChoice={currentMapping}
                      productOptions={productOptions}
                      onMappingChange={(opt) => handleMappingChange(item.id, opt)}
                      onFieldChange={(k, v) => updateField(item.id, k, v)}
                      categories={categories}
                    />
                  );
                })}
              </div>
            </div>
          )}

          {approvedItems.length > 0 && (
            <div>
              <h2 className="text-sm font-semibold text-ink mb-3 uppercase tracking-wider">
                Added to Inventory ({approvedItems.length})
              </h2>
              <div className="space-y-1">
                {approvedItems.map((item) => {
                  const resolved = item.resolved;
                  const name = resolved?.name || extractName(item.raw) || item.fileName;
                  const quantity = resolved?.quantity ?? extractQty(item.raw);
                  const unit = resolved?.unit ?? extractUnit(item.raw);
                  const rate = resolved?.rate ?? extractRate(item.raw);
                  const sku = resolved?.sku || "";
                  const category = resolved?.category || "";
                  const linked = resolved?.linkedToExisting ?? false;
                  const linkedName = resolved?.linkedInventoryName || null;
                  return (
                    <BatchItemRow
                      key={item.id}
                      item={item}
                      readOnly
                      name={name}
                      quantity={quantity}
                      unit={unit}
                      rate={rate}
                      sku={sku}
                      category={category}
                      badge={
                        <span className="inline-flex items-center gap-1 text-[10px] font-medium text-green-700 bg-green-100 border border-green-200 rounded-full px-1.5 py-0.5">
                          <CheckCircle className="h-3 w-3" /> Added
                        </span>
                      }
                      productNote={
                        linked ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-medium text-green-700 bg-green-50 border border-green-200 rounded-full px-1.5 py-0.5">
                            <LinkIcon className="h-2.5 w-2.5" />
                            Linked to existing{linkedName ? `: ${linkedName}` : ""}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-blue-600 bg-blue-50 border border-blue-200 rounded-full px-1.5 py-0.5">
                            New product created
                          </span>
                        )
                      }
                    />
                  );
                })}
              </div>
            </div>
          )}

          {rejectedItems.length > 0 && (
            <div>
              <h2 className="text-sm font-semibold text-ink mb-3 uppercase tracking-wider">
                Denied ({rejectedItems.length})
              </h2>
              <div className="space-y-1">
                {rejectedItems.map((item) => (
                  <BatchItemRow
                    key={item.id}
                    item={item}
                    readOnly
                    name={extractName(item.raw) || item.fileName}
                    quantity={extractQty(item.raw)}
                    unit={extractUnit(item.raw)}
                    rate={extractRate(item.raw)}
                    sku={extractSku(item.raw)}
                    category=""
                    badge={
                      <span className="inline-flex items-center gap-1 text-[10px] font-medium text-red-600 bg-red-100 border border-red-200 rounded-full px-1.5 py-0.5">
                        <XCircle className="h-3 w-3" /> Denied
                      </span>
                    }
                  />
                ))}
              </div>
            </div>
          )}
        </div>

        {batch.status === "completed" && (
          <div className="mt-8 text-center">
            <Button
              onClick={() => router.push("/inventory")}
              className="bg-brand hover:bg-brand-hover text-white"
            >
              View Inventory
            </Button>
          </div>
        )}
      </div>

      {/* Sticky bottom action bar — visible when rows are selected */}
      {selectedCount > 0 && pendingItems.length > 0 && (
        <div className="fixed bottom-0 left-0 right-0 z-50 border-t border-line bg-white shadow-lg">
          <div className="max-w-5xl mx-auto flex items-center gap-3 px-6 py-3">
            <div className="flex items-center gap-3">
              <input
                type="checkbox"
                checked={allPendingSelected}
                ref={(el) => {
                  if (el) el.indeterminate = somePendingSelected;
                }}
                onChange={toggleSelectAll}
                className="h-4 w-4 rounded border-line text-brand focus:ring-brand"
              />
              <span className="text-sm font-medium text-ink">
                {selectedCount} row{selectedCount !== 1 ? "s" : ""} selected
              </span>
            </div>
            <div className="flex gap-2 ml-auto">
              <Button
                size="sm"
                onClick={handleBulkApprove}
                disabled={bulkApproving || bulkRejecting || !mappingsReady}
                className="h-9 bg-green-600 hover:bg-green-700 text-white px-4"
              >
                {!mappingsReady ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                    Loading mappings…
                  </>
                ) : bulkApproving ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                    Adding…
                  </>
                ) : (
                  <>
                    <PackagePlus className="h-4 w-4 mr-1.5" />
                    Add to Inventory
                  </>
                )}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={handleBulkReject}
                disabled={bulkApproving || bulkRejecting}
                className="h-9 border-line text-red-600 hover:bg-red-50 px-4"
              >
                {bulkRejecting ? (
                  <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                ) : (
                  <Ban className="h-4 w-4 mr-1.5" />
                )}
                Deny
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function SkeletonBox({ className = "" }: { className?: string }) {
  return (
    <div
      className={`rounded bg-ink/[0.06] animate-pulse motion-reduce:animate-none ${className}`}
    />
  );
}

// Full-page skeleton that mirrors the "Review Extracted Items" layout while the
// batch is loading and the lookups/suggestions/LLM mappings are being prepared.
// Keeps the page stable (no layout shift) and never reveals the half-filled grid.
function ReviewSkeleton({ rowCount, message }: { rowCount: number; message: string }) {
  const cols = "grid-cols-[2rem_1fr_5rem_6rem_6rem_5rem_5rem_5rem]";
  return (
    <div className="p-8 lg:p-12 text-ink" data-testid="review-loading-skeleton">
      <div className="mb-6">
        <SkeletonBox className="h-4 w-32" />
      </div>

      <div className="flex items-end justify-between mb-6">
        <div className="space-y-2">
          <SkeletonBox className="h-3 w-24" />
          <SkeletonBox className="h-8 w-72" />
          <SkeletonBox className="h-4 w-52" />
        </div>
      </div>

      <div className="flex items-center gap-2 text-sm text-ink-muted mb-5">
        <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
        <span>{message}</span>
      </div>

      {rowCount > 0 && (
        <div className="border rounded-lg border-line divide-y divide-line">
          <div className={`grid ${cols} gap-2 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-ink-muted`}>
            <div />
            <div>Product</div>
            <div>Qty</div>
            <div>Unit</div>
            <div>Rate</div>
            <div>SKU</div>
            <div>Category</div>
            <div>Status</div>
          </div>
          {Array.from({ length: Math.min(rowCount, 8) }).map((_, i) => (
            <div key={i} className={`grid ${cols} gap-2 items-center px-3 py-2`}>
              <SkeletonBox className="h-4 w-4 rounded-sm" />
              <SkeletonBox className="h-4 w-40" />
              <SkeletonBox className="h-4 w-10" />
              <SkeletonBox className="h-4 w-10" />
              <SkeletonBox className="h-4 w-10" />
              <SkeletonBox className="h-4 w-12" />
              <SkeletonBox className="h-4 w-14" />
              <SkeletonBox className="h-4 w-12" />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
