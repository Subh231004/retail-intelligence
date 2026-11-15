import { BRAND } from "./branding";
import { cn } from "./utils";

type BrandLogoProps = {
  size?: "sm" | "md" | "lg";
  showTagline?: boolean;
  className?: string;
  companyName?: string | null;
  logoUrl?: string | null;
};

const SIZES = {
  sm: { icon: "h-7 w-7", iconInner: "h-3.5 w-3.5", title: "text-sm", tagline: "text-[10px]" },
  md: { icon: "h-8 w-8", iconInner: "h-4 w-4", title: "text-base", tagline: "text-[11px]" },
  lg: { icon: "h-9 w-9", iconInner: "h-5 w-5", title: "text-lg", tagline: "text-xs" },
};

export function BrandLogo({
  size = "md",
  showTagline = true,
  className,
  companyName,
  logoUrl,
}: BrandLogoProps) {
  const s = SIZES[size];
  // Business name comes from tenant's CompanySetting / Tenant.name; no hardcoded fallback.
  const displayName = (companyName?.trim() || "").trim();

  return (
    <div className={cn("flex items-center gap-2", className)}>
      {logoUrl ? (
        <img
          src={logoUrl}
          alt={displayName || "Company logo"}
          className={cn(s.icon, "rounded-md object-contain shadow-sm bg-surface")}
        />
      ) : (
        <div
          className={cn(s.icon, "rounded-md bg-brand flex items-center justify-center shadow-sm")}
          aria-hidden
          title="Upload a logo in Settings to replace this placeholder"
        >
          <span className="text-[10px] font-bold tracking-widest text-white">LOGO</span>
        </div>
      )}
      <div>
        <div className={cn("font-display font-semibold leading-none text-ink", s.title)}>
          {displayName || <span className="text-ink-muted">—</span>}
        </div>
        {showTagline ? (
          <div className={cn("text-ink-muted mt-1", s.tagline)}>Retail OS</div>
        ) : null}
      </div>
    </div>
  );
}