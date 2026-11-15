"use client";

import { useState } from "react";
import Script from "next/script";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "../../../lib/auth";
import { useSubscription } from "../../../lib/subscription";
import { api } from "../../../lib/api";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { CreditCard, Mail, Phone, ExternalLink, AlertTriangle } from "lucide-react";

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void };
  }
}

export default function BillingPage() {
  const { user } = useAuth();
  const router = useRouter();
  const {
    loading,
    access,
    plans,
    config,
    canManageBilling,
    razorpayEnabled,
    isBlocked,
    isCancelledPending,
    pendingCheckout,
    refresh,
  } = useSubscription();
  const [subscribing, setSubscribing] = useState<string | null>(null);

  const handlePendingCheckoutPay = async () => {
    if (!pendingCheckout?.subscriptionId || !pendingCheckout?.keyId) {
      toast.error("Razorpay checkout is not ready yet. Contact your platform admin.");
      return;
    }
    if (!window.Razorpay) {
      toast.error("Razorpay checkout failed to load");
      return;
    }
    setSubscribing("pending-checkout");
    try {
      const rzp = new window.Razorpay({
        key: pendingCheckout.keyId,
        subscription_id: pendingCheckout.subscriptionId,
        name: "WhatsApp OCR CRM",
        description: pendingCheckout.plan?.name,
        theme: { color: "#2563eb" },
        handler: async (response: {
          razorpay_payment_id: string;
          razorpay_subscription_id: string;
          razorpay_signature: string;
        }) => {
          try {
            await api.post("/billing/verify", {
              razorpayPaymentId: response.razorpay_payment_id,
              razorpaySubscriptionId: response.razorpay_subscription_id,
              razorpaySignature: response.razorpay_signature,
            });
            toast.success("Payment received — subscription activated");
            await refresh();
            router.replace("/inbox");
          } catch {
            toast.error("Payment verification failed — contact support");
          }
        },
      });
      rzp.open();
    } catch {
      toast.error("Could not start checkout");
    } finally {
      setSubscribing(null);
    }
  };

  const handleSubscribe = async (planCode: string) => {
    setSubscribing(planCode);
    try {
      const res = await api.post("/billing/subscribe", { planCode });
      const { keyId, subscriptionId } = res.data;

      if (!window.Razorpay) {
        toast.error("Razorpay checkout failed to load");
        return;
      }

      const rzp = new window.Razorpay({
        key: keyId,
        subscription_id: subscriptionId,
        name: "WhatsApp OCR CRM",
        description: res.data.plan?.name,
        theme: { color: "#2563eb" },
        handler: async (response: {
          razorpay_payment_id: string;
          razorpay_subscription_id: string;
          razorpay_signature: string;
        }) => {
          try {
            await api.post("/billing/verify", {
              razorpayPaymentId: response.razorpay_payment_id,
              razorpaySubscriptionId: response.razorpay_subscription_id,
              razorpaySignature: response.razorpay_signature,
            });
            toast.success("Subscription activated");
            await refresh();
            router.replace("/inbox");
          } catch {
            toast.error("Payment verification failed — contact support");
          }
        },
      });
      rzp.open();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(msg || "Could not start checkout");
    } finally {
      setSubscribing(null);
    }
  };

  if (loading || !access || !config) {
    return (
      <div className="flex h-full items-center justify-center text-ink-muted">Loading billing…</div>
    );
  }

  const isAdmin = canManageBilling || user?.role === "ADMIN";

  return (
    <>
      <Script src="https://checkout.razorpay.com/v1/checkout.js" strategy="lazyOnload" />
      <div className="max-w-3xl mx-auto px-6 py-10">
        <div className="mb-8">
          <h1 className="font-display text-2xl font-semibold text-ink flex items-center gap-2">
            <CreditCard className="h-6 w-6" />
            Billing & Subscription
          </h1>
          <p className="text-ink-muted mt-2">
            {access.message || "Choose a plan to keep your CRM access active."}
          </p>
          {user?.role === "ADMIN" && (
            <Link href="/settings?tab=subscription" className="text-sm text-brand hover:underline mt-2 inline-block">
              Manage subscription in Settings →
            </Link>
          )}
        </div>

        {(isBlocked || isCancelledPending) && (
          <div
            className={`mb-8 rounded-lg border px-4 py-3 text-sm ${
              isBlocked
                ? "border-red-200 bg-red-50 text-red-800"
                : "border-amber-200 bg-amber-50 text-amber-900"
            }`}
          >
            {isBlocked
              ? "Your access is limited until you subscribe or renew."
              : `Cancelled — access continues for ${access.daysRemaining ?? 0} more day(s).`}
          </div>
        )}

        <div className="mb-8 rounded-lg border border-line bg-surface p-5">
          <h2 className="text-sm font-medium text-ink-muted uppercase tracking-wide">Current status</h2>
          <div className="mt-3 grid grid-cols-2 gap-4 text-sm">
            <div>
              <span className="text-ink-muted">Status</span>
              <div className="font-medium capitalize">{access.status.toLowerCase()}</div>
            </div>
            {access.planName && (
              <div>
                <span className="text-ink-muted">Plan</span>
                <div className="font-medium">{access.planName}</div>
              </div>
            )}
            {access.currentPeriodEnd && (
              <div>
                <span className="text-ink-muted">Access until</span>
                <div className="font-medium">
                  {new Date(access.currentPeriodEnd).toLocaleDateString()}
                </div>
              </div>
            )}
          </div>
        </div>

        {pendingCheckout && (
          <div className="mb-8 rounded-lg border border-amber-200 bg-amber-50 p-5">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-700">
                <AlertTriangle className="h-4 w-4" />
              </div>
              <div className="flex-1">
                <h2 className="font-display text-base font-semibold text-ink">Complete payment to activate</h2>
                <p className="mt-1 text-sm text-ink-muted">
                  Your admin assigned you the{" "}
                  <span className="font-medium text-ink">
                    {pendingCheckout.plan?.name ?? "selected plan"}
                  </span>
                  {pendingCheckout.amountDisplay ? ` (${pendingCheckout.amountDisplay})` : ""}. Pay to
                  activate your account.
                </p>
                <div className="mt-4">
                  {pendingCheckout.razorpayConfigured ? (
                    <Button
                      className="bg-brand hover:bg-brand-hover text-white"
                      disabled={subscribing === "pending-checkout"}
                      onClick={handlePendingCheckoutPay}
                    >
                      <CreditCard className="h-4 w-4 mr-2" />
                      {subscribing === "pending-checkout" ? "Opening checkout…" : "Pay now"}
                    </Button>
                  ) : (
                    <p className="text-sm text-amber-900">
                      Razorpay is not configured on the server yet. Your access will activate once your
                      platform admin completes the setup.
                    </p>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        <h2 className="text-lg font-semibold mb-4">Choose a plan</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          {plans.map((plan) => (
            <div
              key={plan.id}
              className="rounded-lg border border-line bg-surface p-5 flex flex-col"
            >
              <div className="font-semibold text-ink">{plan.name}</div>
              {plan.description && (
                <p className="text-sm text-ink-muted mt-1">{plan.description}</p>
              )}
              {plan.manualManaged ? (
                <div className="mt-3 inline-flex w-fit items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-900">
                  Managed by admin · price on request
                </div>
              ) : (
                <>
                  <div className="mt-3 text-2xl font-display font-semibold">
                    {plan.amountDisplay}
                  </div>
                  <div className="text-xs text-ink-muted capitalize mt-1">
                    {plan.interval.toLowerCase()}
                  </div>
                </>
              )}
              {access.planCode === plan.code && (
                <div className="mt-2 inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-1 text-xs font-medium text-emerald-800">
                  Current plan
                </div>
              )}
              <div className="mt-4 flex-1" />
              {plan.manualManaged ? (
                <div className="space-y-2 text-sm">
                  <p className="text-ink-muted">
                    Payment & subscription is managed manually by your platform admin. Contact
                    them to get this plan activated.
                  </p>
                  {config.salesContactEmail && (
                    <a
                      href={`mailto:${config.salesContactEmail}?subject=${encodeURIComponent(
                        `${plan.name} plan inquiry`
                      )}`}
                      className="flex items-center gap-2 text-brand hover:underline"
                    >
                      <Mail className="h-4 w-4" />
                      {config.salesContactEmail}
                    </a>
                  )}
                  {config.salesContactPhone && (
                    <a
                      href={`tel:${config.salesContactPhone}`}
                      className="flex items-center gap-2 text-brand hover:underline"
                    >
                      <Phone className="h-4 w-4" />
                      {config.salesContactPhone}
                    </a>
                  )}
                  {config.salesContactUrl && (
                    <a
                      href={config.salesContactUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center gap-2 text-brand hover:underline"
                    >
                      <ExternalLink className="h-4 w-4" />
                      Contact form
                    </a>
                  )}
                </div>
              ) : isAdmin ? (
                <Button
                  className="w-full mt-4"
                  disabled={!razorpayEnabled || subscribing === plan.code}
                  onClick={() => handleSubscribe(plan.code)}
                >
                  {subscribing === plan.code
                    ? "Opening checkout…"
                    : plan.isFree
                      ? "Start free plan"
                      : "Subscribe"}
                </Button>
              ) : plan.manualManaged ? (
                <p className="mt-4 text-sm text-ink-muted">
                  Contact your platform admin to request this plan.
                </p>
              ) : (
                <p className="mt-4 text-sm text-ink-muted">
                  Ask your account admin to subscribe or renew billing.
                </p>
              )}
            </div>
          ))}
        </div>

        {plans.some((p) => !p.manualManaged) && !razorpayEnabled && (
          <p className="mt-6 text-sm text-amber-700">
            Razorpay is not configured on the server. Paid checkout is unavailable until keys are set.
          </p>
        )}

        <p className="mt-8 text-xs text-ink-muted">
          Soft cancel keeps access until the remaining paid days. After expiry, CRM access is
          revoked immediately with no grace period.
        </p>
      </div>
    </>
  );
}
