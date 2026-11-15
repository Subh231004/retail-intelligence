"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Plus, Search, X } from "lucide-react";

export interface ProductOption {
  id: string;
  name: string;
  unit?: string | null;
  rate?: number | null;
  source: "exact" | "similar" | "suggestion" | "new";
  score?: number;
  hitCount?: number;
}

interface ProductSearchPopoverProps {
  value: ProductOption | null;
  options: ProductOption[];
  placeholder?: string;
  onSelect: (opt: ProductOption | null) => void;
  className?: string;
}

function SourceTag({ source, score }: { source: ProductOption["source"]; score?: number }) {
  if (source === "exact") {
    return (
      <span className="shrink-0 text-[10px] font-medium text-green-700 bg-green-50 border border-green-200 rounded-full px-1.5 py-px">
        Existing
      </span>
    );
  }
  if (source === "similar") {
    return (
      <span className="shrink-0 text-[10px] font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded-full px-1.5 py-px">
        Similar{score != null ? ` ${Math.round(score * 100)}%` : ""}
      </span>
    );
  }
  if (source === "suggestion") {
    return (
      <span className="shrink-0 text-[10px] font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-full px-1.5 py-px">
        Memory
      </span>
    );
  }
  return null;
}

/**
 * Product picker for batch review rows: search existing inventory matches or
 * create a new product. Reports the choice via onSelect (null clears it).
 */
export function ProductSearchPopover({
  value,
  options,
  placeholder,
  onSelect,
  className,
}: ProductSearchPopoverProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const wrapperRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDocClick(e: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open ]);

  useEffect(() => {
    if (open) {
      setQuery("");
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => o.name.toLowerCase().includes(q));
  }, [options, query]);

  const pick = (opt: ProductOption | null) => {
    onSelect(opt);
    setOpen(false);
  };

  const createNew = () => {
    const name = query.trim() || value?.name || "";
    pick({ id: "__new__", name, unit: null, rate: null, source: "new" });
  };

  return (
    <div ref={wrapperRef} className={`relative ${className ?? ""}`}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="h-8 w-full rounded-md border border-line bg-canvas px-2 pr-6 text-xs text-ink text-left truncate focus:outline-none focus:ring-1 focus:ring-ring"
        title={value?.name || placeholder || "Search product..."}
      >
        <span className="truncate block">
          {value ? value.name : <span className="text-ink-muted">{placeholder || "Search product..."}</span>}
        </span>
        <span className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
          {value && (
            <span
              role="button"
              tabIndex={0}
              onClick={(e) => {
                e.stopPropagation();
                pick(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.stopPropagation();
                  pick(null);
                }
              }}
              className="text-ink-muted hover:text-ink"
              aria-label="Clear selection"
            >
              <X className="h-3 w-3" />
            </span>
          )}
          <ChevronDown className="h-3 w-3 text-ink-muted pointer-events-none" />
        </span>
      </button>

      {open && (
        <div className="absolute z-50 mt-1 w-72 max-w-[80vw] rounded-md border border-line bg-surface shadow-lg py-1 text-xs text-ink">
          <div className="px-2 py-1 flex items-center gap-1.5 border-b border-line/60 mb-1">
            <Search className="h-3 w-3 text-ink-muted shrink-0" />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search products..."
              className="w-full bg-transparent text-xs text-ink placeholder:text-ink-muted focus:outline-none"
            />
          </div>
          <div className="max-h-56 overflow-y-auto">
            <button
              type="button"
              onClick={createNew}
              className="w-full px-2.5 py-1.5 text-left font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 flex items-center gap-1.5"
            >
              <Plus className="h-3 w-3" />
              {query.trim() ? `Create "${query.trim()}"` : "Create new product"}
            </button>
            {filtered.length === 0 && (
              <div className="px-2.5 py-1.5 text-ink-muted">No matching products</div>
            )}
            {filtered.map((o) => (
              <button
                key={o.id}
                type="button"
                onClick={() => pick(o)}
                className="w-full px-2.5 py-1.5 text-left hover:bg-canvas flex items-center gap-2"
              >
                {value?.id === o.id ? (
                  <Check className="h-3 w-3 text-brand shrink-0" />
                ) : (
                  <span className="h-3 w-3 shrink-0" />
                )}
                <span className="flex-1 min-w-0">
                  <span className="block truncate font-medium">{o.name}</span>
                  <span className="block text-[10px] text-ink-muted truncate">
                    {[o.unit, o.rate != null ? `₹${o.rate}` : null].filter(Boolean).join(" · ") || "—"}
                  </span>
                </span>
                <SourceTag source={o.source} score={o.score} />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
