"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  ReactNode,
} from "react";
import { api } from "./api";
import { useAuth } from "./auth";

export type AccessLevel = "full" | "blocked";

export interface SubscriptionAccess {
  level: AccessLevel;
  status: string;
  currentPeriodEnd: string | null;
  planCode: string | null;
  planName: string | null;
  paymentMode: "AUTOPAY" | "MANUAL" | null;
  daysRemaining: number | null;
  message: string | null;
}

export interface BillingPlan {
  id: string;
  code: string;
  name: string;
  description: string | null;
  interval: string;
  amountPaise: number;
  amountDisplay: string;
  currency: string;
  isContactSales: boolean;
  isFree: boolean;
  paymentMode: "AUTOPAY" | "MANUAL";
  manualManaged: boolean;
}

export interface TenantSubscriptionDetail {
  id: string;
  status: string;
  cancelledAt: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  lifetimeGrantedAt: string | null;
  razorpaySubscriptionId: string | null;
  plan: {
    id: string;
    code: string;
    name: string;
    interval: string;
    amountPaise: number;
  } | null;
}

export interface BillingConfig {
  salesContactEmail: string | null;
  salesContactPhone: string | null;
  salesContactUrl: string | null;
}

export interface PendingCheckout {
  keyId: string | null;
  subscriptionId: string | null;
  razorpayConfigured: boolean;
  plan: {
    id: string;
    code: string;
    name: string;
    interval: string;
    amountPaise: number;
    paymentMode: string;
  } | null;
  amountDisplay: string;
}

export interface BillingStatusPayload {
  access: SubscriptionAccess;
  subscription: TenantSubscriptionDetail | null;
  pendingCheckout: PendingCheckout | null;
  canManageBilling: boolean;
  config: BillingConfig;
  plans: BillingPlan[];
  razorpayEnabled: boolean;
}

interface SubscriptionContextType {
  loading: boolean;
  access: SubscriptionAccess | null;
  subscription: TenantSubscriptionDetail | null;
  plans: BillingPlan[];
  config: BillingConfig | null;
  canManageBilling: boolean;
  razorpayEnabled: boolean;
  pendingCheckout: PendingCheckout | null;
  isBlocked: boolean;
  isCancelledPending: boolean;
  refresh: () => Promise<BillingStatusPayload | null>;
  softCancel: () => Promise<void>;
}

const SubscriptionCtx = createContext<SubscriptionContextType | null>(null);

export function SubscriptionProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [loading, setLoading] = useState(true);
  const [payload, setPayload] = useState<BillingStatusPayload | null>(null);

  const refresh = useCallback(async () => {
    if (!user || user.role === "SUPER_ADMIN" || !user.tenantId) {
      setPayload(null);
      setLoading(false);
      return null;
    }

    try {
      const r = await api.get("/billing/status");
      setPayload(r.data);
      return r.data as BillingStatusPayload;
    } catch {
      setPayload(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    setLoading(true);
    refresh();
  }, [refresh]);

  const softCancel = useCallback(async () => {
    await api.post("/billing/cancel");
    await refresh();
  }, [refresh]);

  const value = useMemo<SubscriptionContextType>(() => {
    const access = payload?.access ?? null;
    const status = access?.status?.toUpperCase() ?? "";
    return {
      loading,
      access,
      subscription: payload?.subscription ?? null,
      plans: payload?.plans ?? [],
      config: payload?.config ?? null,
      canManageBilling: Boolean(payload?.canManageBilling),
      razorpayEnabled: Boolean(payload?.razorpayEnabled),
      pendingCheckout: payload?.pendingCheckout ?? null,
      isBlocked: access?.level === "blocked",
      isCancelledPending:
        status === "CANCELLED" && access?.level === "full" && (access?.daysRemaining ?? 0) > 0,
      refresh,
      softCancel,
    };
  }, [loading, payload, refresh, softCancel]);

  return <SubscriptionCtx.Provider value={value}>{children}</SubscriptionCtx.Provider>;
}

export function useSubscription() {
  const ctx = useContext(SubscriptionCtx);
  if (!ctx) {
    throw new Error("useSubscription must be used within a SubscriptionProvider");
  }
  return ctx;
}
