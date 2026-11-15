"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { api } from "../../../../lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";

interface Plan {
  id: string;
  code: string;
  name: string;
  description: string | null;
  interval: string;
  paymentMode: string;
  amountPaise: number;
  razorpayPlanId: string | null;
  billingCycleDays: number | null;
  isActive: boolean;
  isContactSales: boolean;
  sortOrder: number;
}

interface TenantSubscription {
  tenantId: string;
  tenantName: string;
  tenantSlug: string;
  status: string;
  planCode: string | null;
  planName: string | null;
  currentPeriodEnd: string | null;
}

export default function SuperAdminBillingPage() {
  const [config, setConfig] = useState({
    salesContactEmail: "",
    salesContactPhone: "",
    salesContactUrl: "",
  });
  const [plans, setPlans] = useState<Plan[]>([]);
  const [stats, setStats] = useState<Record<string, number>>({});
  const [subscriptions, setSubscriptions] = useState<TenantSubscription[]>([]);
  const [customPlanForm, setCustomPlanForm] = useState({
    tenantId: "",
    planId: "",
    days: "",
  });
  const [overrideForm, setOverrideForm] = useState({
    tenantId: "",
    endDate: "",
    extendDays: "",
  });
  const [planForm, setPlanForm] = useState({
    id: "",
    code: "",
    name: "",
    description: "",
    interval: "MONTHLY",
    paymentMode: "AUTOPAY",
    amountPaise: 0,
    sortOrder: 0,
    razorpayPlanId: "",
    billingCycleDays: "",
    isActive: true,
  });
  const [planDialogOpen, setPlanDialogOpen] = useState(false);

  const customPlans = plans.filter((p) => p.paymentMode === "MANUAL");

  const startEdit = (p: Plan) => {
    setPlanForm({
      id: p.id,
      code: p.code,
      name: p.name,
      description: p.description || "",
      interval: p.interval,
      paymentMode: p.paymentMode,
      amountPaise: p.amountPaise,
      sortOrder: p.sortOrder,
      razorpayPlanId: p.razorpayPlanId || "",
      billingCycleDays: p.billingCycleDays != null ? String(p.billingCycleDays) : "",
      isActive: p.isActive,
    });
    setPlanDialogOpen(true);
  };

  const openAddPlan = () => {
    resetPlanForm();
    setPlanDialogOpen(true);
  };

  const closePlanDialog = () => {
    setPlanDialogOpen(false);
    resetPlanForm();
  };

  const resetPlanForm = () =>
    setPlanForm({
      id: "",
      code: "",
      name: "",
      description: "",
      interval: "MONTHLY",
      paymentMode: "AUTOPAY",
      amountPaise: 0,
      sortOrder: 0,
      razorpayPlanId: "",
      billingCycleDays: "",
      isActive: true,
    });

  const load = async () => {
    try {
      const [cfg, overview] = await Promise.all([
        api.get("/super-admin/billing/config"),
        api.get("/super-admin/billing/overview"),
      ]);
      setConfig({
        salesContactEmail: cfg.data.config.salesContactEmail || "",
        salesContactPhone: cfg.data.config.salesContactPhone || "",
        salesContactUrl: cfg.data.config.salesContactUrl || "",
      });
      setPlans(cfg.data.plans || []);
      setStats(overview.data.stats?.byStatus || {});
      setSubscriptions(
        (overview.data.recent || []).map((t: any) => ({
          tenantId: t.tenantId,
          tenantName: t.tenant?.name ?? t.tenantId,
          tenantSlug: t.tenant?.slug ?? "",
          status: t.status,
          planCode: t.plan?.code ?? null,
          planName: t.plan?.name ?? null,
          currentPeriodEnd: t.currentPeriodEnd
            ? new Date(t.currentPeriodEnd).toISOString().slice(0, 10)
            : null,
        }))
      );
    } catch {
      toast.error("Failed to load billing settings");
    }
  };

  useEffect(() => {
    load();
  }, []);

  const saveConfig = async () => {
    try {
      await api.patch("/super-admin/billing/config", config);
      toast.success("Billing config saved");
    } catch {
      toast.error("Failed to save config");
    }
  };

  const savePlan = async () => {
    if (!planForm.code || !planForm.name) {
      toast.error("Code and name required");
      return;
    }
    try {
      const isLifetime = planForm.interval === "LIFETIME";
      const isManual = planForm.paymentMode === "MANUAL";
      const billingCycleDays = isManual && planForm.billingCycleDays !== ""
        ? Number(planForm.billingCycleDays)
        : null;
      await api.post("/super-admin/billing/plans", {
        ...planForm,
        amountPaise: Number(planForm.amountPaise),
        sortOrder: Number(planForm.sortOrder),
        razorpayPlanId: planForm.razorpayPlanId.trim(),
        isActive: planForm.isActive,
        paymentMode: planForm.paymentMode,
        isContactSales: isLifetime ? true : isManual ? false : false,
        billingCycleDays,
      });
      toast.success(planForm.id ? "Plan updated" : "Plan saved");
      closePlanDialog();
      load();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(msg || "Failed to save plan");
    }
  };

  const syncPlan = async (id: string) => {
    try {
      await api.post(`/super-admin/billing/plans/${id}/sync`);
      toast.success("Synced to Razorpay");
      load();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(msg || "Sync failed");
    }
  };

  const assignCustomPlan = async () => {
    if (!customPlanForm.tenantId || !customPlanForm.planId) {
      toast.error("Tenant and custom plan are required");
      return;
    }
    const days = Number(customPlanForm.days);
    if (!Number.isFinite(days) || days <= 0) {
      toast.error("Enter the number of days for this billing cycle");
      return;
    }
    try {
      await api.post(`/super-admin/tenants/${customPlanForm.tenantId}/subscription/custom-plan`, {
        planId: customPlanForm.planId,
        days,
      });
      toast.success("Custom plan assigned & activated");
      setCustomPlanForm({ tenantId: "", planId: "", days: "" });
      load();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(msg || "Failed to assign custom plan");
    }
  };

  const overrideCustomPlan = async () => {
    if (!overrideForm.tenantId) {
      toast.error("Tenant is required");
      return;
    }
    try {
      await api.post(`/super-admin/tenants/${overrideForm.tenantId}/subscription/custom-plan/override`, {
        endDate: overrideForm.endDate || null,
        extendDays: overrideForm.extendDays ? Number(overrideForm.extendDays) : null,
      });
      toast.success("Custom plan dates updated");
      setOverrideForm({ tenantId: "", endDate: "", extendDays: "" });
      load();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(msg || "Override failed");
    }
  };

  const tenantOptions = subscriptions
    .filter((s) => s.status !== "LIFETIME")
    .map((s) => s.tenantId);

  return (
    <div className="max-w-5xl mx-auto px-8 py-10">
      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="font-display text-2xl font-semibold">Billing & Paywall</h1>
          <p className="text-ink-muted text-sm mt-1">
            Manage plans, offline custom plans, and Razorpay subscriptions.
          </p>
        </div>
        <Link href="/super-admin" className="text-sm text-brand hover:underline">
          ← Tenants
        </Link>
      </div>

      <section className="mb-10 rounded-lg border border-line bg-surface p-6">
        <h2 className="font-semibold mb-4">Platform settings</h2>
        <div className="grid sm:grid-cols-3 gap-4">
          <div>
            <Label>Sales email (lifetime)</Label>
            <Input
              value={config.salesContactEmail}
              onChange={(e) => setConfig({ ...config, salesContactEmail: e.target.value })}
            />
          </div>
          <div>
            <Label>Sales phone</Label>
            <Input
              value={config.salesContactPhone}
              onChange={(e) => setConfig({ ...config, salesContactPhone: e.target.value })}
            />
          </div>
          <div>
            <Label>Contact sales URL</Label>
            <Input
              value={config.salesContactUrl}
              onChange={(e) => setConfig({ ...config, salesContactUrl: e.target.value })}
              placeholder="https://..."
            />
          </div>
        </div>
        <Button className="mt-4" onClick={saveConfig}>
          Save settings
        </Button>
      </section>

      <section className="mb-10 rounded-lg border border-line bg-surface p-6">
        <h2 className="font-semibold mb-2">Subscription stats</h2>
        <div className="flex flex-wrap gap-3 text-sm">
          {Object.entries(stats).map(([status, count]) => (
            <span key={status} className="px-3 py-1 rounded-full bg-secondary">
              {status}: {count}
            </span>
          ))}
        </div>
</section>

      <section className="mb-10 rounded-lg border border-line bg-surface p-6">
        <h2 className="font-semibold mb-4">Offline custom plans — assign (by days)</h2>
        <p className="text-sm text-ink-muted mb-4">
          Enter the number of days directly. The billing cycle runs for that many days.
        </p>
        <div className="grid sm:grid-cols-3 gap-3 mb-4">
          <select
            className="border border-line rounded-md px-3 py-2 text-sm"
            value={customPlanForm.tenantId}
            onChange={(e) =>
              setCustomPlanForm({ ...customPlanForm, tenantId: e.target.value })
            }
          >
            <option value="">Select tenant…</option>
            {tenantOptions.map((id) => {
              const t = subscriptions.find((s) => s.tenantId === id);
              return (
                <option key={id} value={id}>
                  {t?.tenantName ?? id}
                </option>
              );
            })}
          </select>
          <select
            className="border border-line rounded-md px-3 py-2 text-sm"
            value={customPlanForm.planId}
            onChange={(e) => setCustomPlanForm({ ...customPlanForm, planId: e.target.value })}
          >
            <option value="">Select plan…</option>
            {customPlans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.code})
              </option>
            ))}
          </select>
          {customPlanForm.planId && customPlans.find((p) => p.id === customPlanForm.planId)?.interval !== "LIFETIME" && (
            <Input
              type="number"
              min={1}
              placeholder="Number of days (e.g. 90)"
              value={customPlanForm.days}
              onChange={(e) => setCustomPlanForm({ ...customPlanForm, days: e.target.value })}
            />
          )}
        </div>
        <Button onClick={assignCustomPlan}>Assign & activate</Button>

        <h3 className="text-sm font-medium mt-8 mb-3">Override / extend dates</h3>
        <div className="grid sm:grid-cols-3 gap-3 mb-4">
          <select
            className="border border-line rounded-md px-3 py-2 text-sm"
            value={overrideForm.tenantId}
            onChange={(e) => setOverrideForm({ ...overrideForm, tenantId: e.target.value })}
          >
            <option value="">Select tenant…</option>
            {tenantOptions.map((id) => {
              const t = subscriptions.find((s) => s.tenantId === id);
              return (
                <option key={id} value={id}>
                  {t?.tenantName ?? id}
                </option>
              );
            })}
          </select>
          <Input
            type="date"
            value={overrideForm.endDate}
            onChange={(e) => setOverrideForm({ ...overrideForm, endDate: e.target.value })}
          />
          <Input
            type="number"
            min={1}
            placeholder="Or extend by days"
            value={overrideForm.extendDays}
            onChange={(e) => setOverrideForm({ ...overrideForm, extendDays: e.target.value })}
          />
        </div>
        <Button variant="outline" onClick={overrideCustomPlan}>
          Apply override
        </Button>
      </section>

      <section className="mb-10 rounded-lg border border-line bg-surface p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-semibold">Plans</h2>
          <Button size="sm" onClick={openAddPlan}>
            Add plan
          </Button>
        </div>
        <div className="space-y-3 mb-6">
          {plans.map((p) => (
            <div
              key={p.id}
              className="flex flex-wrap items-center justify-between gap-2 border border-line rounded-md px-4 py-3 text-sm"
            >
              <div>
                <span className="font-medium">{p.name}</span>
                <span className="text-ink-muted ml-2">({p.code})</span>
                {!p.isActive && (
                  <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">
                    inactive
                  </span>
                )}
                <div className="text-ink-muted">
                  {p.interval} · ₹{(p.amountPaise / 100).toLocaleString("en-IN")} ·{" "}
                  {p.paymentMode === "MANUAL" ? "offline" : "Razorpay"}
                  {p.razorpayPlanId ? ` · RZP ${p.razorpayPlanId}` : ""}
                  {p.isContactSales ? " · Contact sales" : ""}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => startEdit(p)}>
                  Edit
                </Button>
                {p.paymentMode !== "MANUAL" && p.interval !== "LIFETIME" && !p.razorpayPlanId && (
                  <Button size="sm" variant="outline" onClick={() => syncPlan(p.id)}>
                    Sync Razorpay
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>

        <Dialog open={planDialogOpen} onOpenChange={setPlanDialogOpen}>
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle className="font-display">
                {planForm.id ? "Edit plan" : "Add plan"}
              </DialogTitle>
            </DialogHeader>
            <div className="grid sm:grid-cols-2 gap-3">
              <Input
                placeholder="code (e.g. monthly_pro)"
                value={planForm.code}
                onChange={(e) => setPlanForm({ ...planForm, code: e.target.value })}
              />
              <Input
                placeholder="Display name"
                value={planForm.name}
                onChange={(e) => setPlanForm({ ...planForm, name: e.target.value })}
              />
              <Input
                placeholder="Description"
                value={planForm.description}
                onChange={(e) => setPlanForm({ ...planForm, description: e.target.value })}
                className="sm:col-span-2"
              />
              <select
                className="border border-line rounded-md px-3 py-2 text-sm"
                value={planForm.paymentMode}
                onChange={(e) => setPlanForm({ ...planForm, paymentMode: e.target.value })}
              >
                <option value="AUTOPAY">Autopay (Razorpay)</option>
                <option value="MANUAL">Offline (manual / custom)</option>
              </select>
              {planForm.paymentMode === "MANUAL" && planForm.interval !== "LIFETIME" ? (
                <Input
                  type="number"
                  placeholder="Billing cycle days (e.g. 30)"
                  value={planForm.billingCycleDays}
                  onChange={(e) => setPlanForm({ ...planForm, billingCycleDays: e.target.value })}
                />
              ) : (
                <select
                  className="border border-line rounded-md px-3 py-2 text-sm"
                  value={planForm.interval}
                  onChange={(e) => setPlanForm({ ...planForm, interval: e.target.value })}
                >
                  <option value="MONTHLY">Monthly</option>
                  <option value="YEARLY">Yearly</option>
                  <option value="LIFETIME">Lifetime (contact sales)</option>
                </select>
              )}
              <Input
                type="number"
                placeholder="Amount (paise)"
                value={planForm.amountPaise}
                onChange={(e) => setPlanForm({ ...planForm, amountPaise: Number(e.target.value) })}
              />
              {planForm.interval !== "LIFETIME" && planForm.paymentMode !== "MANUAL" && (
                <Input
                  placeholder="Razorpay plan ID (paste from Razorpay)"
                  value={planForm.razorpayPlanId}
                  onChange={(e) => setPlanForm({ ...planForm, razorpayPlanId: e.target.value })}
                  className="sm:col-span-2"
                />
              )}
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={planForm.isActive}
                  onChange={(e) => setPlanForm({ ...planForm, isActive: e.target.checked })}
                />
                Active (visible in checkout)
              </label>
            </div>
            <DialogFooter className="gap-2 sm:gap-0">
              <Button type="button" variant="outline" className="border-line" onClick={closePlanDialog}>
                Cancel
              </Button>
              <Button
                type="button"
                className="bg-brand hover:bg-brand-hover text-white"
                onClick={() => void savePlan()}
              >
                {planForm.id ? "Save changes" : "Save plan"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </section>
    </div>
  );
}