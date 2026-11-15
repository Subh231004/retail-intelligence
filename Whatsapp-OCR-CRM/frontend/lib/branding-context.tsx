"use client";

import { createContext, useContext, useEffect, useState, ReactNode } from "react";
import { api } from "./api";
import { useAuth } from "./auth";
import { setTenantLocale } from "./format";

export interface Branding {
  tenantId: string | null;
  companyName: string | null;
  logoUrl: string | null;
  primaryColor?: string | null;
  secondaryColor?: string | null;
  platformDisplayName?: string | null;
  showPoweredBy?: boolean | null;
}

const BrandingCtx = createContext<{ branding: Branding | null; refreshBranding: () => Promise<void> }>({
  branding: null,
  refreshBranding: async () => {},
});

export function BrandingProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [branding, setBranding] = useState<Branding | null>(null);

  const refreshBranding = async () => {
    if (!user || user.role === "SUPER_ADMIN" || !user.tenantId) {
      setBranding(null);
      return;
    }
    try {
      const r = await api.get("/settings/branding");
      const b = r.data as Branding;
      setBranding(b);
      // Fixed product brand for dashboard (Sky #5FA8F0 for all tenants) — document colors remain per-tenant in CompanySetting
      if (typeof document !== "undefined") {
        const fixedBrand = "#5FA8F0";
        const fixedBrandHover = "#3f7fd6";
        document.documentElement.style.setProperty("--tenant-brand", fixedBrand);
        // Derive --primary HSL for fixed brand
        const hex = fixedBrand.replace("#", "");
        const r = parseInt(hex.slice(0, 2), 16) / 255;
        const g = parseInt(hex.slice(2, 4), 16) / 255;
        const b2 = parseInt(hex.slice(4, 6), 16) / 255;
        const max = Math.max(r, g, b2), min = Math.min(r, g, b2);
        let h = 0, s2 = 0, l = (max + min) / 2;
        if (max !== min) {
          const d = max - min;
          s2 = l > 0.5 ? d / (2 - max - min) : d / (max + min);
          switch (max) {
            case r: h = (g - b2) / d + (g < b2 ? 6 : 0); break;
            case g: h = (b2 - r) / d + 2; break;
            case b2: h = (r - g) / d + 4; break;
          }
          h /= 6;
        }
        document.documentElement.style.setProperty("--primary", `${Math.round(h * 360)} ${Math.round(s2 * 100)}% ${Math.round(l * 100)}%`);
        document.documentElement.style.setProperty("--ring", `${Math.round(h * 360)} ${Math.round(s2 * 100)}% ${Math.round(l * 100)}%`);
        document.documentElement.style.setProperty("--tenant-brand-hover", fixedBrandHover);
      }
      // Fetch full company settings for locale (currency/date/number) + appearance
      try {
        const s = await api.get("/settings/company");
        setTenantLocale({
          currencyFormat: s.data.currencyFormat,
          numberFormat: s.data.numberFormat,
          dateFormat: s.data.dateFormat,
        });
        if (typeof document !== "undefined") {
          if (s.data.densityMode) document.documentElement.setAttribute("data-density", s.data.densityMode);
          if (s.data.borderRadius) document.documentElement.setAttribute("data-radius", s.data.borderRadius);
          if (s.data.colorPreset) document.documentElement.setAttribute("data-preset", s.data.colorPreset);
          if (s.data.fontFamily) document.documentElement.setAttribute("data-font", s.data.fontFamily);
          if (s.data.sidebarDefault) document.documentElement.setAttribute("data-sidebar", s.data.sidebarDefault);
          if (s.data.language) document.documentElement.setAttribute("lang", s.data.language);
          document.documentElement.lang = s.data.language || "en";
        }
      } catch {}
    } catch {
      setBranding(null);
    }
  };

  useEffect(() => {
    void refreshBranding();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  return (
    <BrandingCtx.Provider value={{ branding, refreshBranding }}>{children}</BrandingCtx.Provider>
  );
}

export function useBranding() {
  return useContext(BrandingCtx);
}