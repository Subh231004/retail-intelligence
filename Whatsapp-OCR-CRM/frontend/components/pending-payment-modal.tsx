"use client";

import { useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { api } from "../lib/api";
import { useSubscription } from "../lib/subscription";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { AlertTriangle, CreditCard } from "lucide-react";

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void };
  }
}

export function PendingPaymentModal() {
  const { pendingCheckout, refresh } = useSubscription();
  const router = useRouter();
  const pathname = usePathname() ?? "/";
  const [paying, setPaying] = useState(false);

  if (!pendingCheckout) return null;
  if (pathname.startsWith("/billing")) return null;

  const planName = pendingCheckout.plan?.name ?? "subscription";
  const amount = pendingCheckout.amountDisplay ?? "";

  const handlePay = async () => {
    if (!pendingCheckout.subscriptionId || !pendingCheckout.keyId) {
      toast.error("Razorpay checkout is not ready yet. Contact your platform admin.");
      return;
    }
    if (!window.Razorpay) {
      toast.error("Razorpay checkout failed to load");
      return;
    }
    setPaying(true);
    try {
      const rzp = new window.Razorpay({
        key: pendingCheckout.keyId,
        subscription_id: pendingCheckout.subscriptionId,
        name: "WhatsApp OCR CRM",
        description: planName,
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
      setPaying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4 left-[240px]">
      <div className="w-full max-w-md rounded-lg border border-line bg-surface p-6 shadow-xl">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-700">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div>
            <h2 className="font-display text-lg font-semibold text-ink">Action required</h2>
            <p className="mt-1 text-sm text-ink-muted">
              Your admin assigned you the{" "}
              <span className="font-medium text-ink">{planName}</span>
              {amount ? ` (${amount})` : ""}. Please complete the payment to activate your account.
            </p>
          </div>
        </div>

        <div className="mt-6 space-y-3">
          {pendingCheckout.razorpayConfigured ? (
            <Button
              className="w-full bg-brand hover:bg-brand-hover text-white h-10"
              onClick={handlePay}
              disabled={paying}
            >
              <CreditCard className="h-4 w-4 mr-2" />
              {paying ? "Opening checkout…" : "Pay now"}
            </Button>
          ) : (
            <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              Razorpay is not configured on the server yet. Your access will activate once your
              platform admin completes the setup.
            </div>
          )}
          <Button
            type="button"
            variant="outline"
            className="w-full"
            onClick={() => router.replace("/billing")}
          >
            Go to billing
          </Button>
        </div>
      </div>
    </div>
  );
}