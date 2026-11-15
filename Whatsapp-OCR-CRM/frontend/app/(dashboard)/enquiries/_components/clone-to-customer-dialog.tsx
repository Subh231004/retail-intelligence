"use client";

import { useEffect, useState } from "react";
import { api } from "../../../../lib/api";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Search } from "lucide-react";
import { toast } from "sonner";

interface CustomerResult {
  id: string;
  name: string | null;
  phone: string;
  company?: string | null;
}

interface CloneToCustomerDialogProps {
  open: boolean;
  enquiryId: string;
  onOpenChange: (open: boolean) => void;
  onCloned: (newEnquiryId: string) => void;
}

export function CloneToCustomerDialog({
  open,
  enquiryId,
  onOpenChange,
  onCloned,
}: CloneToCustomerDialogProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CustomerResult[]>([]);
  const [selected, setSelected] = useState<CustomerResult | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [searching, setSearching] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setResults([]);
      setSelected(null);
      setConfirmed(false);
      setSubmitting(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open || !query.trim() || selected) {
      if (!query.trim()) setResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const r = await api.get("/customers", { params: { q: query } });
        setResults(r.data.items || []);
      } catch {
        setResults([]);
      } finally {
        setSearching(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [query, open, selected]);

  const handleSubmit = async () => {
    if (!selected || !confirmed) return;
    setSubmitting(true);
    try {
      const r = await api.post(`/enquiries/${enquiryId}/clone-to-customer`, {
        customerId: selected.id,
        confirmed: true,
      });
      toast.success("Separate enquiry created");
      onOpenChange(false);
      onCloned(r.data.id);
    } catch (err: any) {
      toast.error(err?.response?.data?.detail || "Failed to create enquiry");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md bg-surface border-line text-ink">
        <DialogHeader>
          <DialogTitle className="text-base">Send to another customer</DialogTitle>
        </DialogHeader>

        <div className="space-y-3 text-sm">
          <p className="text-xs text-ink-muted">
            Creates a separate enquiry (items, billing, and image copies) for the selected customer.
            The original enquiry is unchanged.
          </p>

          {selected ? (
            <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-medium text-emerald-900 truncate">
                  {selected.name || "Unnamed"}
                </div>
                <div className="text-[11px] text-emerald-800">{selected.phone}</div>
              </div>
              <button
                type="button"
                className="text-[11px] text-emerald-800 underline"
                onClick={() => setSelected(null)}
              >
                Change
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="relative">
                <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-ink-muted" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search customers…"
                  className="h-8 pl-8 text-sm"
                  data-testid="clone-customer-search"
                />
              </div>
              {searching ? (
                <div className="text-[11px] text-ink-muted px-1">Searching…</div>
              ) : results.length > 0 ? (
                <div className="max-h-40 overflow-y-auto rounded-md border border-line">
                  {results.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        setSelected(c);
                        setQuery("");
                        setResults([]);
                      }}
                      className="w-full text-left px-3 py-2 text-xs hover:bg-canvas border-b border-line last:border-0"
                    >
                      <div className="font-medium">{c.name || "Unnamed"}</div>
                      <div className="text-ink-muted">{c.phone}</div>
                    </button>
                  ))}
                </div>
              ) : query.trim() ? (
                <div className="text-[11px] text-ink-muted px-1">No customers found</div>
              ) : null}
            </div>
          )}

          <div className="flex items-start gap-2 pt-1">
            <Checkbox
              id="clone-confirm"
              checked={confirmed}
              onCheckedChange={(v) => setConfirmed(v === true)}
              data-testid="clone-confirm-checkbox"
            />
            <Label htmlFor="clone-confirm" className="text-xs font-normal leading-snug cursor-pointer">
              I understand this creates a new enquiry for the selected customer
            </Label>
          </div>
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          <Button type="button" variant="outline" className="border-line" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            className="bg-brand hover:bg-brand-hover text-white"
            disabled={!selected || !confirmed || submitting}
            onClick={() => void handleSubmit()}
            data-testid="clone-confirm-submit"
          >
            {submitting ? "Creating…" : "Create enquiry"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
