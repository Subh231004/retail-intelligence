"use client";

import { useEffect, useState } from "react";
import { api } from "../../../lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import Link from "next/link";
import { Search, Plus, History, Check, X, Pencil, AlertTriangle, Trash2, ClipboardList } from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  SheetFooter,
} from "@/components/ui/sheet";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import { formatINR, formatDate } from "../../../lib/format";
import { useAuth } from "../../../lib/auth";
import BatchUploadButton from "./_components/batch-upload-dialog";

interface InventoryItem {
  id: string;
  name: string;
  aliases: string[];
  unit: string | null;
  category: string | null;
  currentRate: number | null;
  stock: number;
  lowStockThreshold: number;
  totalIn?: number;
  reserved?: number;
  totalOut?: number;
  useStock?: boolean;
  publiclyAvailable?: boolean;
  updatedAt: string;
  unitRates?: { id: string; unit: string; rate: number }[];
}

export default function InventoryPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "ADMIN";
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [q, setQ] = useState("");
  const [manageStock, setManageStock] = useState(false);
  const [editing, setEditing] = useState<{ id: string; value: number | string } | null>(null);
  const [pendingBatchCount, setPendingBatchCount] = useState(0);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkDeleteMode, setBulkDeleteMode] = useState(false);

  const load = async () => {
    try {
      const r = await api.get("/inventory", { params: q ? { q } : {} });
      setItems(r.data.items || []);
    } catch (err) {
      console.error(err);
    }
  };

  const loadStockSetting = async () => {
    try {
      const r = await api.get("/settings/company");
      setManageStock(Boolean(r.data.manageStock));
    } catch {
      setManageStock(false);
    }
  };

  useEffect(() => {
    load();
  }, [q]);

  // Refetch when returning to this page/tab (covers back navigation, bfcache
  // restore, and tab switches) so freshly-added stock never shows stale values.
  useEffect(() => {
    const onShow = () => load();
    window.addEventListener("pageshow", onShow);
    window.addEventListener("focus", onShow);
    return () => {
      window.removeEventListener("pageshow", onShow);
      window.removeEventListener("focus", onShow);
    };
  }, [q]);

  useEffect(() => {
    loadStockSetting();
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const r = await api.get("/inventory-batch/list");
        const batches = r.data.batches || [];
        const pending = batches.filter((b: any) => b.status !== "completed").length;
        setPendingBatchCount(pending);
      } catch {
        // Non-critical
      }
    })();
  }, []);

  const saveRate = async (id: string) => {
    if (!editing || editing.id !== id) return;
    try {
      await api.put(`/inventory/${id}/rate`, { rate: Number(editing.value) });
      toast.success("Rate updated");
      setEditing(null);
      await load();
    } catch (e: any) {
      toast.error(e?.response?.data?.detail || "Update failed");
    }
  };

  const handleToggleUseStock = async (id: string, value: boolean) => {
    try {
      await api.put(`/inventory/${id}`, { useStock: value });
      toast.success(value ? "Stock tracking enabled" : "Stock tracking disabled");
      await load();
    } catch (e: any) {
      toast.error(e?.response?.data?.detail || "Update failed");
      await load(); // Reload to reset checkbox
    }
  };

  const handleTogglePubliclyAvailable = async (id: string, value: boolean) => {
    try {
      await api.put(`/inventory/${id}`, { publiclyAvailable: value });
      toast.success(value ? "Publicly available" : "Hidden from public");
      await load();
    } catch (e: any) {
      toast.error(e?.response?.data?.detail || "Update failed");
      await load(); // Reload to reset checkbox
    }
  };

  return (
    <div className="p-8 lg:p-12 text-ink">
      <div className="flex items-end justify-between mb-8">
        <div>
          <div className="text-xs uppercase tracking-wider text-ink-muted">Catalogue</div>
          <h1 className="font-display text-3xl font-semibold mt-1 text-ink">Inventory</h1>
          <p className="text-ink-muted text-sm mt-1">Manage products, aliases & rates.</p>
        </div>
        <div className="flex gap-3">
          <div className="relative w-72">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-ink-muted" />
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search"
              className="pl-9 bg-surface border-line text-ink"
              data-testid="inventory-search-input"
            />
          </div>
          {isAdmin && (
            <>
              {!bulkDeleteMode ? (
                <Button
                  variant="outline"
                  className="border-line text-red-600 hover:text-red-700 hover:bg-red-50"
                  onClick={() => { setBulkDeleteMode(true); setSelectedIds(new Set()); }}
                  disabled={items.length === 0}
                  data-testid="clear-inventory-button"
                >
                  <Trash2 className="h-4 w-4 mr-1.5" /> Clear inventory
                </Button>
              ) : (
                <>
                  <DeleteSelectedButton
                    selectedIds={selectedIds}
                    onDeleted={async () => { setSelectedIds(new Set()); await load(); }}
                    disabled={selectedIds.size === 0}
                  />
                  <Button
                    variant="outline"
                    className="border-line text-ink"
                    onClick={() => { setBulkDeleteMode(false); setSelectedIds(new Set()); }}
                    data-testid="cancel-bulk-delete"
                  >
                    Cancel
                  </Button>
                </>
              )}
              <BatchUploadButton onUploaded={load} />
              <Link href="/inventory/uploads">
                <Button
                  variant="outline"
                  className="border-line text-ink relative"
                  data-testid="review-uploads-button"
                >
                  <ClipboardList className="h-4 w-4 mr-1.5" /> Review Uploads
                  {pendingBatchCount > 0 && (
                    <span className="absolute -top-1.5 -right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand text-[10px] font-bold text-white px-1">
                      {pendingBatchCount}
                    </span>
                  )}
                </Button>
              </Link>
              <AddProductSheet onCreated={load} manageStock={manageStock} />
            </>
          )}
        </div>
      </div>

      <div className="rounded-lg border border-line bg-surface shadow-card overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-canvas text-xs uppercase tracking-[0.08em] text-ink-muted">
              {isAdmin && bulkDeleteMode && (
                <th className="px-4 py-3 w-[40px]">
                  <input
                    type="checkbox"
                    checked={items.length > 0 && items.every((it) => selectedIds.has(it.id))}
                    onChange={(e) => {
                      if (e.target.checked) {
                        setSelectedIds(new Set(items.map((it) => it.id)));
                      } else {
                        setSelectedIds(new Set());
                      }
                    }}
                    className="h-4 w-4 rounded border-line text-brand focus:ring-brand"
                  />
                </th>
              )}
              <th className="text-left px-4 py-3">Name</th>
              <th className="text-left px-4 py-3">Aliases</th>
              <th className="text-left px-4 py-3">Category</th>
              <th className="text-left px-4 py-3">Rates</th>
              <th className="text-right px-4 py-3">In-stock</th>
              {manageStock && (
                <>
                  <th className="text-right px-4 py-3">Stock In</th>
                  <th className="text-right px-4 py-3">Reserved</th>
                  <th className="text-right px-4 py-3">Available</th>
                  <th className="text-center px-4 py-3">Use Stock</th>
                  <th className="text-center px-4 py-3">Public</th>
                </>
              )}
              <th className="text-right px-4 py-3">Updated</th>
              <th className="px-4 py-3 w-[120px]" />
            </tr>
          </thead>
          <tbody data-testid="inventory-table">
            {items.map((it) => {
              const ratesStr = it.unitRates && it.unitRates.length > 0
                ? it.unitRates.map((ur) => `${ur.unit}: ${formatINR(ur.rate)}`).join(", ")
                : it.currentRate != null ? `${it.unit || "Unit"}: ${formatINR(it.currentRate)}` : "—";
              return (
                <tr key={it.id} className="border-b border-line hover:bg-canvas">
                  {isAdmin && bulkDeleteMode && (
                    <td className="px-4 py-3 w-[40px]">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(it.id)}
                        onChange={(e) => {
                          setSelectedIds((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) {
                              next.add(it.id);
                            } else {
                              next.delete(it.id);
                            }
                            return next;
                          });
                        }}
                        className="h-4 w-4 rounded border-line text-brand focus:ring-brand"
                      />
                    </td>
                  )}
                  <td className="px-4 py-3 font-medium text-ink">{it.name}</td>
                  <td className="px-4 py-3 text-ink-muted text-xs truncate max-w-[200px]">
                    {(it.aliases || []).join(", ")}
                  </td>
                  <td className="px-4 py-3 text-ink-muted text-sm">{it.category || "—"}</td>
                  <td className="px-4 py-3 text-ink-muted font-medium">{ratesStr}</td>
                  <td className="px-4 py-3 text-right tabular text-ink">{it.stock ?? 0}</td>
                  {manageStock && (
                    <>
                      <td className="px-4 py-3 text-right tabular text-ink">{it.totalIn ?? 0}</td>
                      <td className="px-4 py-3 text-right tabular text-ink">{it.reserved ?? 0}</td>
                      <td className="px-4 py-3 text-right tabular text-ink font-medium text-brand">
                        {(it.totalIn ?? 0) - (it.reserved ?? 0)}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <input
                          type="checkbox"
                          checked={it.useStock ?? false}
                          onChange={(e) => handleToggleUseStock(it.id, e.target.checked)}
                          className="h-4 w-4 rounded border-line text-brand focus:ring-brand"
                        />
                      </td>
                      <td className="px-4 py-3 text-center">
                        <input
                          type="checkbox"
                          checked={it.publiclyAvailable ?? false}
                          onChange={(e) => handleTogglePubliclyAvailable(it.id, e.target.checked)}
                          className="h-4 w-4 rounded border-line text-brand focus:ring-brand"
                        />
                      </td>
                    </>
                  )}
                  <td className="px-4 py-3 text-right text-ink-muted text-xs">{formatDate(it.updatedAt)}</td>
                  <td className="px-4 py-3 flex items-center justify-end gap-2">
                    {isAdmin && <EditProductSheet product={it} onUpdated={load} manageStock={manageStock} />}
                    <RateHistoryButton id={it.id} />
                    {isAdmin && <DeleteProductButton id={it.id} name={it.name} onDeleted={load} />}
                  </td>
                </tr>
              );
            })}
            {items.length === 0 && (
              <tr>
                <td colSpan={isAdmin && bulkDeleteMode ? (manageStock ? 13 : 8) : (manageStock ? 12 : 7)} className="px-4 py-10 text-center text-ink-muted">
                  No items
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function DeleteSelectedButton({
  selectedIds,
  onDeleted,
  disabled,
}: {
  selectedIds: Set<string>;
  onDeleted: () => void;
  disabled: boolean;
}) {
  const [loading, setLoading] = useState(false);
  const count = selectedIds.size;

  const confirm = async () => {
    setLoading(true);
    try {
      const r = await api.delete("/inventory/bulk", { data: { ids: Array.from(selectedIds) } });
      toast.success(`Deleted ${r.data.deleted ?? count} product(s)`);
      onDeleted();
    } catch (e: any) {
      toast.error(e?.response?.data?.detail || "Failed to delete selected products");
    } finally {
      setLoading(false);
    }
  };

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="outline"
          className="border-line text-red-600 hover:text-red-700 hover:bg-red-50"
          disabled={disabled}
          data-testid="delete-selected-button"
        >
          <Trash2 className="h-4 w-4 mr-1.5" />
          {count > 0 ? `Delete selected (${count})` : "Delete selected"}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent className="bg-surface border-line text-ink">
        <AlertDialogHeader>
          <AlertDialogTitle className="font-display flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-red-500" />
            Delete {count} product{count !== 1 ? "s" : ""}?
          </AlertDialogTitle>
          <AlertDialogDescription className="text-ink-muted">
            This permanently deletes {count} product{count !== 1 ? "s" : ""}, their rates, and embeddings. Enquiry line items will be kept but unlinked. This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="border-line text-ink">Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={confirm}
            disabled={loading}
            className="bg-red-600 hover:bg-red-700 text-white"
            data-testid="delete-selected-confirm"
          >
            {loading ? "Deleting…" : "Delete"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function DeleteProductButton({ id, name, onDeleted }: { id: string; name: string; onDeleted: () => void }) {
  const [loading, setLoading] = useState(false);

  const confirm = async () => {
    setLoading(true);
    try {
      await api.delete(`/inventory/${id}`);
      toast.success(`Deleted "${name}"`);
      onDeleted();
    } catch (e: any) {
      toast.error(e?.response?.data?.detail || "Delete failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <button
          className="text-ink-muted hover:text-red-600"
          title="Delete product"
          data-testid={`delete-product-${id}`}
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </AlertDialogTrigger>
      <AlertDialogContent className="bg-surface border-line text-ink">
        <AlertDialogHeader>
          <AlertDialogTitle className="font-display">Delete product?</AlertDialogTitle>
          <AlertDialogDescription className="text-ink-muted">
            Permanently delete <span className="font-medium text-ink">{name}</span>? Linked enquiry items will be kept but unlinked.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="border-line text-ink">Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={confirm}
            disabled={loading}
            className="bg-red-600 hover:bg-red-700 text-white"
            data-testid={`delete-product-confirm-${id}`}
          >
            {loading ? "Deleting…" : "Delete"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function AddProductSheet({ onCreated, manageStock }: { onCreated: () => void; manageStock: boolean }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [aliases, setAliases] = useState("");
  const [totalIn, setTotalIn] = useState("0");
  const [reserved, setReserved] = useState("0");
  const [useStock, setUseStock] = useState(false);
  const [publiclyAvailable, setPubliclyAvailable] = useState(false);
  const [unitRates, setUnitRates] = useState<{ unit: string; rate: string }[]>([{ unit: "", rate: "" }]);

  const addRateRow = () => setUnitRates([...unitRates, { unit: "", rate: "" }]);
  const removeRateRow = (index: number) => setUnitRates(unitRates.filter((_, i) => i !== index));
  const updateRateRow = (index: number, field: "unit" | "rate", value: string) => {
    const updated = [...unitRates];
    updated[index][field] = value;
    setUnitRates(updated);
  };

  const submit = async () => {
    try {
      const filteredRates = unitRates
        .filter((r) => r.unit.trim() && r.rate.trim())
        .map((r) => ({ unit: r.unit.trim(), rate: Number(r.rate) }));

      const payload: Record<string, unknown> = {
        name,
        aliases: aliases
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        unitRates: filteredRates,
      };
      if (manageStock) {
        payload.totalIn = Number(totalIn) || 0;
        payload.reserved = Number(reserved) || 0;
        payload.useStock = useStock;
        payload.publiclyAvailable = publiclyAvailable;
      }

      await api.post("/inventory", payload);
      toast.success("Product added");
      setOpen(false);
      setName("");
      setAliases("");
      setTotalIn("0");
      setReserved("0");
      setUseStock(false);
      setPubliclyAvailable(false);
      setUnitRates([{ unit: "", rate: "" }]);
      onCreated();
    } catch (e: any) {
      toast.error(e?.response?.data?.detail || "Failed");
    }
  };

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button className="bg-brand hover:bg-brand-hover text-white" data-testid="add-product-button">
          <Plus className="h-4 w-4 mr-1.5" /> Add product
        </Button>
      </SheetTrigger>
      <SheetContent className="bg-surface border-line w-[420px] sm:max-w-md text-ink overflow-y-auto">
        <SheetHeader>
          <SheetTitle className="font-display text-ink">New Product</SheetTitle>
        </SheetHeader>
        <div className="space-y-4 mt-6">
          <div>
            <Label className="text-xs uppercase tracking-wider text-ink-muted">Name</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} className="mt-1.5 border-line text-ink" data-testid="new-product-name" />
          </div>
          <div>
            <Label className="text-xs uppercase tracking-wider text-ink-muted">Aliases (comma separated)</Label>
            <Input
              value={aliases}
              onChange={(e) => setAliases(e.target.value)}
              placeholder="e.g. a4 paper, copier"
              className="mt-1.5 border-line text-ink"
              data-testid="new-product-aliases"
            />
          </div>

          <div className="space-y-2 border-t border-line pt-4">
            <div className="flex justify-between items-center mb-2">
              <Label className="text-xs uppercase tracking-wider text-ink-muted">Unit Rates</Label>
              <Button type="button" variant="outline" size="sm" onClick={addRateRow} className="h-7 border-line text-ink">
                + Add unit
              </Button>
            </div>
            {unitRates.map((ur, idx) => (
              <div key={idx} className="flex gap-2 items-center">
                <Input
                  value={ur.unit}
                  onChange={(e) => updateRateRow(idx, "unit", e.target.value)}
                  placeholder="Unit (e.g. Pcs)"
                  className="border-line text-ink flex-1"
                />
                <Input
                  type="number"
                  value={ur.rate}
                  onChange={(e) => updateRateRow(idx, "rate", e.target.value)}
                  placeholder="Rate (₹)"
                  className="border-line text-ink w-28 tabular"
                />
                {unitRates.length > 1 && (
                  <Button type="button" variant="ghost" size="sm" onClick={() => removeRateRow(idx)} className="text-red-500 hover:text-red-700 h-9 px-2">
                    <X className="h-4 w-4" />
                  </Button>
                )}
              </div>
            ))}
          </div>

          {manageStock && (
            <div className="space-y-3 border-t border-line pt-4">
              <Label className="text-xs uppercase tracking-wider text-ink-muted">Stock</Label>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label className="text-[10px] text-ink-muted">Stock In</Label>
                  <Input type="number" min={0} value={totalIn} onChange={(e) => setTotalIn(e.target.value)} className="mt-1 border-line text-ink tabular" data-testid="new-product-total-in" />
                </div>
                <div>
                  <Label className="text-[10px] text-ink-muted">Reserved</Label>
                  <Input type="number" min={0} value={reserved} onChange={(e) => setReserved(e.target.value)} className="mt-1 border-line text-ink tabular" data-testid="new-product-reserved" />
                </div>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="new-product-use-stock"
                  checked={useStock}
                  onChange={(e) => setUseStock(e.target.checked)}
                  className="h-4 w-4 rounded border-line text-brand focus:ring-brand"
                />
                <Label htmlFor="new-product-use-stock" className="text-sm text-ink">Use Stock</Label>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="new-product-publicly-available"
                  checked={publiclyAvailable}
                  onChange={(e) => setPubliclyAvailable(e.target.checked)}
                  className="h-4 w-4 rounded border-line text-brand focus:ring-brand"
                />
                <Label htmlFor="new-product-publicly-available" className="text-sm text-ink">Publicly Available</Label>
              </div>
            </div>
          )}
        </div>
        <SheetFooter className="mt-8">
          <Button onClick={submit} className="bg-brand hover:bg-brand-hover text-white w-full" data-testid="new-product-save">
            Save product
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

function RateHistoryButton({ id }: { id: string }) {
  const [history, setHistory] = useState<any[] | null>(null);

  const load = async () => {
    try {
      const r = await api.get(`/inventory/${id}/rate-history`);
      setHistory(r.data.items || []);
    } catch (err) {
      console.error(err);
    }
  };

  return (
    <Dialog onOpenChange={(o) => o && load()}>
      <DialogTrigger asChild>
        <button className="text-ink-muted hover:text-brand" title="Rate history" data-testid={`history-${id}`}>
          <History className="h-4 w-4" />
        </button>
      </DialogTrigger>
      <DialogContent className="bg-surface border-line max-w-md text-ink">
        <DialogHeader>
          <DialogTitle className="font-display text-ink">Rate history</DialogTitle>
        </DialogHeader>
        <div className="max-h-[400px] overflow-y-auto scroll-thin">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs uppercase tracking-wider text-ink-muted text-left">
                <th className="px-3 py-2">Rate</th>
                <th className="px-3 py-2">Changed by</th>
                <th className="px-3 py-2">When</th>
              </tr>
            </thead>
            <tbody>
              {(history || []).map((h) => (
                <tr key={h.id} className="border-t border-line text-ink">
                  <td className="px-3 py-2 tabular font-medium">{formatINR(h.rate)}</td>
                  <td className="px-3 py-2 text-ink-muted">{h.changedBy || "—"}</td>
                  <td className="px-3 py-2 text-ink-muted">{formatDate(h.recordedAt)}</td>
                </tr>
              ))}
              {history && history.length === 0 && (
                <tr>
                  <td colSpan={3} className="px-3 py-6 text-center text-ink-muted">
                    No history yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function EditProductSheet({
  product,
  onUpdated,
  manageStock,
}: {
  product: InventoryItem;
  onUpdated: () => void;
  manageStock: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(product.name);
  const [aliases, setAliases] = useState((product.aliases || []).join(", "));
  const [totalIn, setTotalIn] = useState(String(product.totalIn ?? 0));
  const [reserved, setReserved] = useState(String(product.reserved ?? 0));
  const [useStock, setUseStock] = useState(product.useStock ?? false);
  const [publiclyAvailable, setPubliclyAvailable] = useState(product.publiclyAvailable ?? false);
  const [unitRates, setUnitRates] = useState<{ unit: string; rate: string }[]>(
    product.unitRates && product.unitRates.length > 0
      ? product.unitRates.map((ur) => ({ unit: ur.unit, rate: String(ur.rate) }))
      : [{ unit: product.unit || "", rate: product.currentRate !== null ? String(product.currentRate) : "" }]
  );

  const addRateRow = () => setUnitRates([...unitRates, { unit: "", rate: "" }]);
  const removeRateRow = (index: number) => setUnitRates(unitRates.filter((_, i) => i !== index));
  const updateRateRow = (index: number, field: "unit" | "rate", value: string) => {
    const updated = [...unitRates];
    updated[index][field] = value;
    setUnitRates(updated);
  };

  const submit = async () => {
    try {
      const filteredRates = unitRates
        .filter((r) => r.unit.trim() && r.rate.trim())
        .map((r) => ({ unit: r.unit.trim(), rate: Number(r.rate) }));

      const payload: Record<string, unknown> = {
        name,
        aliases: aliases
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        unitRates: filteredRates,
      };
      if (manageStock) {
        payload.totalIn = Number(totalIn) || 0;
        payload.reserved = Number(reserved) || 0;
        payload.useStock = useStock;
        payload.publiclyAvailable = publiclyAvailable;
      }

      await api.put(`/inventory/${product.id}`, payload);
      toast.success("Product updated");
      setOpen(false);
      onUpdated();
    } catch (e: any) {
      toast.error(e?.response?.data?.detail || "Failed");
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setName(product.name);
          setAliases((product.aliases || []).join(", "));
          setTotalIn(String(product.totalIn ?? 0));
          setReserved(String(product.reserved ?? 0));
          setUseStock(product.useStock ?? false);
          setPubliclyAvailable(product.publiclyAvailable ?? false);
          setUnitRates(
            product.unitRates && product.unitRates.length > 0
              ? product.unitRates.map((ur) => ({ unit: ur.unit, rate: String(ur.rate) }))
              : [{ unit: product.unit || "", rate: product.currentRate !== null ? String(product.currentRate) : "" }]
          );
        }
      }}
    >
      <SheetTrigger asChild>
        <button className="text-ink-muted hover:text-brand" title="Edit product" data-testid={`edit-product-${product.id}`}>
          <Pencil className="h-4 w-4" />
        </button>
      </SheetTrigger>
      <SheetContent className="bg-surface border-line w-[420px] sm:max-w-md text-ink overflow-y-auto">
        <SheetHeader>
          <SheetTitle className="font-display text-ink">Edit Product</SheetTitle>
        </SheetHeader>
        <div className="space-y-4 mt-6">
          <div>
            <Label className="text-xs uppercase tracking-wider text-ink-muted">Name</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} className="mt-1.5 border-line text-ink" />
          </div>
          <div>
            <Label className="text-xs uppercase tracking-wider text-ink-muted">Aliases (comma separated)</Label>
            <Input
              value={aliases}
              onChange={(e) => setAliases(e.target.value)}
              placeholder="e.g. a4 paper, copier"
              className="mt-1.5 border-line text-ink"
            />
          </div>

          <div className="space-y-2 border-t border-line pt-4">
            <div className="flex justify-between items-center mb-2">
              <Label className="text-xs uppercase tracking-wider text-ink-muted">Unit Rates</Label>
              <Button type="button" variant="outline" size="sm" onClick={addRateRow} className="h-7 border-line text-ink">
                + Add unit
              </Button>
            </div>
            {unitRates.map((ur, idx) => (
              <div key={idx} className="flex gap-2 items-center">
                <Input
                  value={ur.unit}
                  onChange={(e) => updateRateRow(idx, "unit", e.target.value)}
                  placeholder="Unit (e.g. Pcs)"
                  className="border-line text-ink flex-1"
                />
                <Input
                  type="number"
                  value={ur.rate}
                  onChange={(e) => updateRateRow(idx, "rate", e.target.value)}
                  placeholder="Rate (₹)"
                  className="border-line text-ink w-28 tabular"
                />
                {unitRates.length > 1 && (
                  <Button type="button" variant="ghost" size="sm" onClick={() => removeRateRow(idx)} className="text-red-500 hover:text-red-700 h-9 px-2">
                    <X className="h-4 w-4" />
                  </Button>
                )}
              </div>
            ))}
          </div>

          {manageStock && (
            <div className="space-y-3 border-t border-line pt-4">
              <Label className="text-xs uppercase tracking-wider text-ink-muted">Stock</Label>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label className="text-[10px] text-ink-muted">Stock In</Label>
                  <Input type="number" min={0} value={totalIn} onChange={(e) => setTotalIn(e.target.value)} className="mt-1 border-line text-ink tabular" />
                </div>
                <div>
                  <Label className="text-[10px] text-ink-muted">Reserved</Label>
                  <Input type="number" min={0} value={reserved} onChange={(e) => setReserved(e.target.value)} className="mt-1 border-line text-ink tabular" />
                </div>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id={`edit-product-use-stock-${product.id}`}
                  checked={useStock}
                  onChange={(e) => setUseStock(e.target.checked)}
                  className="h-4 w-4 rounded border-line text-brand focus:ring-brand"
                />
                <Label htmlFor={`edit-product-use-stock-${product.id}`} className="text-sm text-ink">Use Stock</Label>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id={`edit-product-publicly-available-${product.id}`}
                  checked={publiclyAvailable}
                  onChange={(e) => setPubliclyAvailable(e.target.checked)}
                  className="h-4 w-4 rounded border-line text-brand focus:ring-brand"
                />
                <Label htmlFor={`edit-product-publicly-available-${product.id}`} className="text-sm text-ink">Publicly Available</Label>
              </div>
            </div>
          )}
        </div>
        <SheetFooter className="mt-8">
          <Button onClick={submit} className="bg-brand hover:bg-brand-hover text-white w-full">
            Save changes
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

