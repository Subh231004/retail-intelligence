"use client";

import { useState } from "react";
import Link from "next/link";
import { useSubscription } from "../../../lib/subscription";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { formatDate } from "../../../lib/format";

function statusLabel(status: string) {
  return status.replace(/_/g, " ").toLowerCase();
}

function isManualPlan(planName: string | undefined | null): boolean {
  if (!planName) return false;
  const manualKeywords = ["custom", "lifetime", "enterprise"];
  return manualKeywords.some((k) => planName.toLowerCase().includes(k));
}

export function SubscriptionSettingsPanel() {
  const {
    loading,
    access,
    subscription,
    config,
    canManageBilling,
    isCancelledPending,
    isBlocked,
    softCancel,
    refresh,
  } = useSubscription();
  const [cancelling, setCancelling] = useState(false);

  if (loading) {
    return <p className="text-sm text-ink-muted">Loading subscription…</p>;
  }

  if (!access) {
    return <p className="text-sm text-ink-muted">Unable to load subscription status.</p>;
  }

  const handleSoftCancel = async () => {
    if (
      !confirm(
        "Cancel subscription? You will keep access until the end of the current paid period."
      )
    ) {
      return;
    }
    setCancelling(true);
    try {
      await softCancel();
      toast.success("Subscription cancelled — access continues until period end");
      await refresh();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(msg || "Cancel failed");
    } finally {
      setCancelling(false);
    }
  };

  const canSoftCancel =
    canManageBilling &&
    ["ACTIVE"].includes(access.status.toUpperCase()) &&
    !isCancelledPending;

  const currentPlanName = access.planName || subscription?.plan?.name || null;
  const isManual = isManualPlan(currentPlanName);

  return (
    <div className="space-y-6 max-w-2xl">
      {(isBlocked || isCancelledPending) && (
        <div
          className={`rounded-lg border px-4 py-3 text-sm ${
            isBlocked
              ? "border-red-200 bg-red-50 text-red-800"
              : "border-amber-200 bg-amber-50 text-amber-900"
          }`}
        >
          {access.message}
          {isBlocked && (
            <div className="mt-2">
              <Link href="/billing" className="font-medium underline">
                Go to billing →
              </Link>
            </div>
          )}
        </div>
      )}

      <div className="rounded-lg border border-line bg-surface shadow-card p-5 space-y-4">
        <div>
          <h2 className="text-sm font-medium text-ink">Subscription overview</h2>
          <p className="text-xs text-ink-muted mt-1">
            Tracked on every login. CRM access requires an active subscription.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
          <div>
            <div className="text-xs uppercase tracking-wider text-ink-muted">Status</div>
            <div className="mt-1 font-medium capitalize">{statusLabel(access.status)}</div>
          </div>
          <div>
            <div className="text-xs uppercase tracking-wider text-ink-muted">Access</div>
            <div className="mt-1 font-medium capitalize">{access.level}</div>
          </div>
          <div>
            <div className="text-xs uppercase tracking-wider text-ink-muted">Plan</div>
            <div className="mt-1 font-medium">
              {access.planName || subscription?.plan?.name || "—"}
            </div>
          </div>
          <div>
            <div className="text-xs uppercase tracking-wider text-ink-muted">Days remaining</div>
            <div className="mt-1 font-medium">
              {access.daysRemaining == null ? "—" : access.daysRemaining}
            </div>
          </div>
          {access.currentPeriodEnd && (
            <div>
              <div className="text-xs uppercase tracking-wider text-ink-muted">Access until</div>
              <div className="mt-1 font-medium">{formatDate(access.currentPeriodEnd)}</div>
            </div>
          )}
          {subscription?.cancelledAt && (
            <div>
              <div className="text-xs uppercase tracking-wider text-ink-muted">Cancelled at</div>
              <div className="mt-1 font-medium">{formatDate(subscription.cancelledAt)}</div>
            </div>
          )}
        </div>

        {config && (
          <p className="text-xs text-ink-muted border-t border-line pt-3">
            No trial or grace period. Soft cancel keeps access for remaining paid days; expiry
            revokes access immediately. Immediate revoke is only available from the super admin
            panel.
          </p>
        )}
      </div>

      <div className="rounded-lg border border-line bg-surface shadow-card p-5 space-y-3">
        <h2 className="text-sm font-medium text-ink">Actions</h2>
        <div className="flex flex-wrap gap-3">
          {!subscription || isBlocked || isCancelledPending ? (
            <Button asChild variant="outline">
              <Link href="/billing">View plans / renew</Link>
            </Button>
          ) : canManageBilling ? (
            <Button asChild variant="outline">
              <Link href="/billing">View plans / renew</Link>
            </Button>
          ) : null}
          {isManual && (
            <Button
              asChild
              variant="outline"
              className="text-brand border-brand hover:bg-brand/5"
            >
              <Link
                href={`mailto:${config?.salesContactEmail || "#"}?subject=${encodeURIComponent(
                  `${currentPlanName} plan renewal inquiry`
                )}`}
              >
                Contact admin to renew
              </Link>
            </Button>
          )}
          {canSoftCancel && (
            <Button
              variant="outline"
              className="text-red-700 border-red-200 hover:bg-red-50"
              disabled={cancelling}
              onClick={handleSoftCancel}
            >
              {cancelling ? "Cancelling…" : "Cancel subscription"}
            </Button>
          )}
        </div>
        {isCancelledPending && (
          <p className="text-xs text-ink-muted">
            Your subscription is cancelled. You retain full CRM access until{" "}
            {access.currentPeriodEnd ? formatDate(access.currentPeriodEnd) : "period end"}.
          </p>
        )}
        {!canManageBilling && (
          <p className="text-xs text-ink-muted">Only account admins can change billing.</p>
        )}
      </div>
    </div>
  );
}
