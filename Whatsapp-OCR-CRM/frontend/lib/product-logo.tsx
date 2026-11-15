"use client";

import { useId } from "react";
import { BRAND } from "./branding";
import { cn } from "./utils";

type ProductLogoProps = {
  size?: "sm" | "md" | "lg";
  className?: string;
};

const SIZES = {
  sm: { box: "h-7 w-7", mark: "h-4 w-4", title: "text-sm" },
  md: { box: "h-8 w-8", mark: "h-5 w-5", title: "text-base" },
  lg: { box: "h-9 w-9", mark: "h-6 w-6", title: "text-lg" },
};

/**
 * Fixed product logo for the dashboard sidebar.
 * Static Retail OS mark — intentionally NOT tenant branding.
 * Tenant brand logos uploaded in Settings are for documents (quotation PDFs) only.
 */
export function ProductLogo({ size = "md", className }: ProductLogoProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const s = SIZES[size];
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <div
        className={cn(s.box, "rounded-md flex items-center justify-center shadow-sm")}
        style={{
          background: "linear-gradient(155deg, #ffffff 0%, #dbeeff 100%)",
          boxShadow:
            "0 4px 10px -3px rgba(15,45,95,.35), inset 0 1px 0 rgba(255,255,255,.9), inset 0 -3px 5px rgba(120,160,220,.30)",
        }}
        aria-hidden
      >
        <svg viewBox="0 0 460 490" xmlns="http://www.w3.org/2000/svg" className={s.mark}>
          <defs>
            <linearGradient id={`ribbon-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#2aa9d4" />
              <stop offset="55%" stopColor="#4fa4f5" />
              <stop offset="100%" stopColor="#56c7a9" />
            </linearGradient>
            <linearGradient id={`arrow-${uid}`} x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#3dbf8f" />
              <stop offset="100%" stopColor="#5ccba9" />
            </linearGradient>
          </defs>
          <path d="M 55.0,78.0 L 43.0,101.0 L 41.0,140.0 L 47.0,153.0 L 56.0,160.0 L 274.0,162.0 L 291.0,172.0 L 301.0,187.0 L 303.0,209.0 L 292.0,235.0 L 271.0,260.0 L 270.0,377.0 L 273.0,388.0 L 309.0,428.0 L 334.0,440.0 L 417.0,441.0 L 428.0,434.0 L 433.0,421.0 L 429.0,405.0 L 342.0,307.0 L 342.0,302.0 L 372.0,276.0 L 386.0,257.0 L 396.0,235.0 L 402.0,209.0 L 402.0,174.0 L 396.0,147.0 L 378.0,112.0 L 354.0,85.0 L 312.0,61.0 L 285.0,54.0 L 257.0,53.0 L 97.0,54.0 L 75.0,61.0 Z" fill={`url(#ribbon-${uid})`} />
          <path d="M 240.0,212.0 L 231.0,207.0 L 220.0,206.0 L 139.0,207.0 L 133.0,209.0 L 109.0,230.0 L 53.0,288.0 L 45.0,303.0 L 41.0,320.0 L 41.0,410.0 L 45.0,419.0 L 49.0,423.0 L 55.0,426.0 L 66.0,426.0 L 74.0,422.0 L 173.0,323.0 L 185.0,309.0 L 189.0,309.0 L 192.0,313.0 L 193.0,339.0 L 200.0,349.0 L 206.0,354.0 L 215.0,357.0 L 225.0,357.0 L 235.0,354.0 L 240.0,350.0 L 244.0,342.0 L 245.0,321.0 L 244.0,221.0 Z" fill={`url(#arrow-${uid})`} />
        </svg>
      </div>
      <div>
        <div className={cn("font-display font-semibold leading-none text-ink", s.title)}>
          {BRAND.name}
        </div>
        <div className="text-ink-muted mt-1 text-[11px]">{BRAND.tagline}</div>
      </div>
    </div>
  );
}
