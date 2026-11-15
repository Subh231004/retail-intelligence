"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { LinkIcon, Brain, CheckCircle, XCircle, ChevronDown, ChevronRight } from "lucide-react";
import { ProductSearchPopover, ProductOption } from "@/components/ui/product-search-popover";
import { Input } from "@/components/ui/input";

export interface BatchItemRowItem {
  id: string;
  fileName: string;
  sheetName: string | null;
  rowNumber: number | null;
  raw: Record<string, unknown>;
  extractionType: string;
  status: "pending" | "approved" | "rejected";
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

export interface BatchItemRowProps {
  item: BatchItemRowItem;
  readOnly: boolean;
  // Display values (final/first-class) — used for the visible cells in both modes.
  name: string;
  quantity: string;
  unit: string;
  rate: string;
  sku: string;
  category: string;
  // Status badge rendered in the right-most cell.
  badge: React.ReactNode;
  // Optional annotation shown under the product name (e.g. linked-to-existing info).
  productNote?: React.ReactNode;
  // Editable-mode-only controls.
  checked?: boolean;
  selected?: boolean;
  onToggle?: () => void;
  mappingChoice?: ProductOption | null;
  productOptions?: ProductOption[];
  onMappingChange?: (opt: ProductOption | null) => void;
  onFieldChange?: (key: string, value: string) => void;
  categories?: string[];
}

const COMMON_UNITS = [
  "Pcs", "Kg", "Ltr", "Box", "Pack", "Set", "Mtr", "Roll", "Bag", "Ton",
  "Doz", "Pair", "Bundle", "Case", "Sheet", "Rft", "No", "Unit",
];

const META_KEYS = new Set(["ocrStatus", "error", "confidence", "text", "pageNumber"]);

function RawDataRow({ item }: { item: BatchItemRowItem }) {
  const [open, setOpen] = useState(false);
  const isImageOcr = item.extractionType === "image_ocr";
  const ocrText = isImageOcr ? (item.raw?.text as string | null) : null;
  const entries = Object.entries(item.raw).filter(
    ([k, v]) => v !== null && v !== undefined && v !== "" && !META_KEYS.has(k)
  );

  return (
    <div className="border-t border-line/50 mt-1.5 pt-1.5">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1 text-[10px] text-ink-muted hover:text-ink transition-colors"
      >
        {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        <span className="font-medium">
          Extracted from {item.fileName}
          {item.sheetName ? ` / ${item.sheetName}` : ""}
          {item.rowNumber ? ` / Row ${item.rowNumber}` : ""}
        </span>
      </button>
      {open && (
        <div className="mt-1.5 text-[10px] text-ink-muted font-mono bg-canvas rounded p-2 space-y-0.5 max-h-32 overflow-y-auto">
          {ocrText && (
            <div className="mb-1 pb-1 border-b border-line/50">
              <span className="font-semibold text-ink-muted">OCR: </span>
              {ocrText.slice(0, 200)}
              {ocrText.length > 200 ? "..." : ""}
            </div>
          )}
          {entries.map(([key, value]) => (
            <div key={key} className="flex justify-between gap-2">
              <span className="shrink-0">{key}</span>
              <span className="text-right break-all">
                {typeof value === "object" ? JSON.stringify(value) : String(value)}
              </span>
            </div>
          ))}
          {entries.length === 0 && <span className="italic">No extracted data</span>}
        </div>
      )}
    </div>
  );
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[][] = [];
  for (let i = 0; i <= m; i++) {
    dp[i] = [i];
    for (let j = 1; j <= n; j++) {
      if (i === 0) dp[i][j] = j;
    }
  }
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1].toLowerCase() === b[j - 1].toLowerCase() ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

/**
 * Rank categories by strongest match first (original spelling/capitalization is
 * preserved — the option strings are returned unchanged):
 *   tier 1: exact case-sensitive prefix
 *   tier 2: exact case-insensitive prefix
 *   tier 3: case-sensitive substring
 *   tier 4: case-insensitive substring
 *   tier 5: closest remaining match (Levenshtein distance tiebreak)
 * Empty query returns the list as-is (all categories shown).
 */
function rankCategories(options: string[], query: string): string[] {
  const q = query.trim();
  const lower = q.toLowerCase();
  if (!q) return options;

  const scored = options.map((c) => {
    const ls = c.toLowerCase();
    let tier: number;
    if (c.startsWith(q)) tier = 1;
    else if (ls.startsWith(lower)) tier = 2;
    else if (c.includes(q)) tier = 3;
    else if (ls.includes(lower)) tier = 4;
    else tier = 5;
    return { c, tier, firstIdx: ls.indexOf(lower[0]), dist: levenshtein(ls, lower) };
  });

  scored.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    return a.firstIdx - b.firstIdx || a.dist - b.dist;
  });

  return scored.map((s) => s.c);
}

function highlightMatch(text: string, query: string): React.ReactNode {
  const q = query.trim();
  if (!q) return text;
  const lowerText = text.toLowerCase();
  const lowerQ = q.toLowerCase();
  const parts: React.ReactNode[] = [];
  let i = 0;
  let idx = lowerText.indexOf(lowerQ);
  while (idx !== -1) {
    if (idx > i) parts.push(text.slice(i, idx));
    parts.push(
      <strong key={idx} className="font-semibold">
        {text.slice(idx, idx + q.length)}
      </strong>
    );
    i = idx + q.length;
    idx = lowerText.indexOf(lowerQ, i);
  }
  if (i < text.length) parts.push(text.slice(i));
  return parts;
}

interface CategoryMenuPos {
  left: number;
  top: number;
  up: boolean;
}

function CategoryCombobox({
  value,
  options,
  onChange,
}: {
  value: string;
  options: string[];
  onChange: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(value);
  const [active, setActive] = useState(-1);
  const [pos, setPos] = useState<CategoryMenuPos | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => setQuery(value), [value]);

  const ranked = useMemo(() => rankCategories(options, query), [options, query]);
  const exactExists = useMemo(
    () =>
      Boolean(query.trim()) &&
      options.some((o) => o.toLowerCase() === query.trim().toLowerCase()),
    [options, query]
  );

  const close = useCallback(() => {
    setOpen(false);
    setActive(-1);
    setPos(null);
  }, []);

  // Position the floating menu (fixed) so it is wider than the input and never
  // clipped by the `overflow-hidden` review row or the viewport. It flips above
  // the input when there isn't room below.
  const positionMenu = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const menu = menuRef.current;
    const menuH = menu ? menu.offsetHeight : 256;
    const menuW = Math.min(288, window.innerWidth - 16);
    const left = Math.min(r.left, Math.max(8, window.innerWidth - menuW - 8));
    const up = r.bottom + menuH + 8 > window.innerHeight;
    const top = up ? Math.max(8, r.top - menuH - 6) : r.bottom + 4;
    setPos({ left, top, up });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    positionMenu();
    // Re-position once after the menu actually renders (to flip by real height).
    const raf = requestAnimationFrame(positionMenu);
    return () => cancelAnimationFrame(raf);
  }, [open, ranked.length, positionMenu]);

  useEffect(() => {
    if (!open) return;
    function onDocClick(e: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) close();
    }
    function onReposition() {
      if (open) positionMenu();
    }
    document.addEventListener("mousedown", onDocClick);
    window.addEventListener("resize", onReposition);
    window.addEventListener("scroll", onReposition, true);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      window.removeEventListener("resize", onReposition);
      window.removeEventListener("scroll", onReposition, true);
    };
  }, [open, close, positionMenu]);

  // Keep the highlighted option within view while navigating with the keyboard.
  useEffect(() => {
    if (!open || active < 0) return;
    const menu = menuRef.current;
    const el = menu?.querySelector<HTMLElement>(`[data-cat-active="true"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  const select = useCallback(
    (v: string) => {
      onChange(v);
      setQuery(v);
      close();
    },
    [onChange, close]
  );

  const move = useCallback((dir: 1 | -1) => {
    setOpen(true);
    setActive((a) => {
      if (ranked.length === 0) return -1;
      const max = ranked.length;
      if (dir === 1) return a + 1 >= max ? max - 1 : a + 1;
      return a - 1 < 0 ? 0 : a - 1;
    });
  }, [ranked.length]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        setActive(0);
      } else {
        move(1);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (open) move(-1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (open && active >= 0 && ranked[active] != null) {
        select(ranked[active]);
      } else if (query.trim() && !exactExists) {
        select(query.trim());
      } else if (open) {
        close();
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
      inputRef.current?.blur();
    }
  };

  const openMenu = () => {
    setOpen(true);
    setActive(
      query.trim() && !exactExists && ranked.length > 0
        ? -1
        : ranked.findIndex((c) => c.toLowerCase() === query.toLowerCase())
    );
  };

  return (
    <div ref={wrapperRef} className="relative">
      <div className="relative">
        <input
          ref={inputRef}
          value={query}
          placeholder="Category"
          onChange={(e) => {
            const v = e.target.value;
            setQuery(v);
            onChange(v);
            setOpen(true);
          }}
          onFocus={openMenu}
          onKeyDown={onKeyDown}
          className="h-8 w-full rounded-md border border-line bg-canvas px-2 pr-6 text-xs text-ink focus:outline-none focus:ring-1 focus:ring-ring"
        />
        <ChevronDown className="h-3 w-3 text-ink-muted pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
      </div>

      {open && (
        <div
          ref={menuRef}
          style={{
            left: pos?.left ?? 0,
            top: pos?.top ?? inputRef.current?.getBoundingClientRect().bottom ?? 0,
            maxWidth: "calc(100vw - 1rem)",
          }}
          className={`fixed z-50 w-72 rounded-md border border-line bg-surface shadow-lg py-1 text-xs text-ink ${
            pos?.up ? "origin-bottom" : "origin-top"
          }`}
        >
          <div className="max-h-56 overflow-y-auto">
            {!exactExists && query.trim() && (
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  select(query.trim());
                }}
                onMouseEnter={() => setActive(-1)}
                className="w-full px-2.5 py-1.5 text-left font-medium text-blue-700 bg-blue-50 hover:bg-blue-100"
              >
                Use &quot;{query.trim()}&quot; (new)
              </button>
            )}
            {ranked.length === 0 && (
              <div className="px-2.5 py-1.5 text-ink-muted">No matching category</div>
            )}
            {ranked.map((c, i) => (
              <button
                key={c}
                type="button"
                data-cat-active={active === i}
                onMouseDown={(e) => {
                  e.preventDefault();
                  select(c);
                }}
                onMouseEnter={() => setActive(i)}
                className={`w-full px-2.5 py-1.5 text-left whitespace-nowrap ${
                  active === i ? "bg-canvas" : "hover:bg-canvas"
                } ${query.toLowerCase() === c.toLowerCase() ? "font-medium" : ""}`}
              >
                {highlightMatch(c, query)}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function ReadOnlyCell({ value, placeholder }: { value: string; placeholder?: string }) {
  return (
    <div className="h-8 flex items-center px-0.5 text-xs text-ink truncate" title={value}>
      {value || <span className="text-ink-muted">{placeholder ?? "—"}</span>}
    </div>
  );
}

/**
 * Shared item row used by BOTH the pending (editable) review grid and the
 * completed (read-only) detailed view, keeping the two layouts identical and
 * reusing the same cells, source-info row, and badges.
 */
export function BatchItemRow({
  item,
  readOnly,
  name,
  quantity,
  unit,
  rate,
  sku,
  category,
  badge,
  productNote,
  checked,
  selected,
  onToggle,
  mappingChoice,
  productOptions = [],
  onMappingChange,
  onFieldChange,
  categories = [],
}: BatchItemRowProps) {
  return (
    <div
      className={`border rounded-lg overflow-hidden transition-colors ${
        selected && !readOnly ? "border-brand/40 bg-brand/[0.03]" : "border-line bg-surface"
      }`}
      data-testid={`batch-item-${item.id}`}
    >
      <div className="grid grid-cols-[2rem_1fr_5rem_6rem_6rem_5rem_7.5rem_5rem] gap-2 items-center px-3 py-2">
        {/* Checkbox / leading cell */}
        {readOnly ? (
          <div className="flex items-center justify-center">
            {item.status === "rejected" ? (
              <XCircle className="h-4 w-4 text-red-400 shrink-0" />
            ) : (
              <CheckCircle className="h-4 w-4 text-green-600 shrink-0" />
            )}
          </div>
        ) : (
          <input
            type="checkbox"
            checked={checked}
            onChange={onToggle}
            className="h-4 w-4 rounded border-line text-brand focus:ring-brand"
          />
        )}

        {/* Product */}
        <div className="min-w-0">
          {readOnly ? (
            <div className="min-w-0">
              <span className="text-sm text-ink font-medium block truncate">{name}</span>
              {productNote && <div className="mt-0.5">{productNote}</div>}
            </div>
          ) : (
            <ProductSearchPopover
              value={mappingChoice ?? null}
              options={productOptions}
              placeholder={name || "Search product..."}
              onSelect={(opt) => onMappingChange?.(opt)}
              className="w-full"
            />
          )}
        </div>

        {/* Quantity */}
        {readOnly ? (
          <ReadOnlyCell value={quantity} placeholder="0" />
        ) : (
          <Input
            value={quantity}
            onChange={(e) => onFieldChange?.("quantity", e.target.value)}
            type="number"
            step="0.01"
            placeholder="0"
            className="h-8 text-xs bg-canvas border-line"
          />
        )}

        {/* Unit */}
        {readOnly ? (
          <ReadOnlyCell value={unit} />
        ) : (
          <select
            value={unit}
            onChange={(e) => onFieldChange?.("unit", e.target.value)}
            className="h-8 rounded-md border border-line bg-canvas px-2 text-xs text-ink focus:outline-none focus:ring-1 focus:ring-ring"
          >
            <option value="">Unit</option>
            {COMMON_UNITS.map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
            {unit && !COMMON_UNITS.includes(unit) && <option value={unit}>{unit}</option>}
          </select>
        )}

        {/* Rate */}
        {readOnly ? (
          <ReadOnlyCell value={rate} placeholder="0.00" />
        ) : (
          <Input
            value={rate}
            onChange={(e) => onFieldChange?.("rate", e.target.value)}
            type="number"
            step="0.01"
            placeholder="0.00"
            className="h-8 text-xs bg-canvas border-line"
          />
        )}

        {/* SKU */}
        {readOnly ? (
          <ReadOnlyCell value={sku} placeholder="Code" />
        ) : (
          <Input
            value={sku}
            onChange={(e) => onFieldChange?.("sku", e.target.value)}
            placeholder="Code"
            className="h-8 text-xs bg-canvas border-line"
          />
        )}

        {/* Category */}
        {readOnly ? (
          <ReadOnlyCell value={category} />
        ) : (
          <div className="min-w-0">
            <CategoryCombobox
              value={category}
              options={categories}
              onChange={(v) => onFieldChange?.("category", v)}
            />
          </div>
        )}

        {/* Status badge */}
        <div className="flex items-center justify-end">
          {readOnly ? badge : <MatchBadgeInline option={mappingChoice ?? null} />}
        </div>
      </div>

      {/* Source line / raw data (shared) */}
      <div className="px-3 pb-2">
        <RawDataRow item={item} />
      </div>
    </div>
  );
}

export function MatchBadgeInline({ option }: { option: ProductOption | null }) {
  if (!option || option.id === "__new__") {
    return (
      <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-blue-600 bg-blue-50 border border-blue-200 rounded-full px-1.5 py-0.5">
        NEW
      </span>
    );
  }
  if (option.source === "exact") {
    return (
      <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-green-700 bg-green-50 border border-green-200 rounded-full px-1.5 py-0.5">
        <LinkIcon className="h-2.5 w-2.5" /> Existing
      </span>
    );
  }
  if (option.source === "similar") {
    return (
      <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded-full px-1.5 py-0.5">
        Similar {option.score != null ? `${Math.round(option.score * 100)}%` : ""}
      </span>
    );
  }
  if (option.source === "suggestion") {
    return (
      <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-full px-1.5 py-0.5">
        <Brain className="h-2.5 w-2.5" /> Memory
      </span>
    );
  }
  return null;
}
