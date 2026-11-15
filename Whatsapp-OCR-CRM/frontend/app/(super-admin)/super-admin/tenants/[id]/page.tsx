"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { api } from "../../../../../lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";

type Tab = "overview" | "whatsapp" | "users" | "subscription";

interface TenantDetail {
  id: string;
  name: string;
  slug: string;
  isActive: boolean;
  storageUsedBytes?: number;
  storageLimitBytes?: number;
  storageOverLimit?: boolean;
  whatsapp: {
    integratedNumber: string;
    whatsappNamespace: string | null;
    templateLanguage: string;
    hasAuthKey: boolean;
    hasWebhookSecret: boolean;
  } | null;
}

interface TenantUser {
  id: string;
  name: string;
  email: string;
  role: string;
  isActive: boolean;
}

interface SubscriptionEvent {
  id: string;
  tenantId: string;
  eventType: string;
  razorpayEventId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

interface PlanOption {
  id: string;
  code: string;
  name: string;
  description: string | null;
  interval: string;
  paymentMode: string;
  amountPaise: number;
}

interface SubscriptionPlanInfo {
  id: string;
  code: string;
  name: string;
  interval: string;
  paymentMode: string;
}

interface TenantSubscriptionDetail {
  id: string;
  status: string;
  cancelledAt: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  lifetimeGrantedAt: string | null;
  razorpaySubscriptionId: string | null;
  plan: SubscriptionPlanInfo | null;
  metadata?: Record<string, unknown>;
}

interface SubscriptionAccess {
  level: "full" | "blocked" | "grace";
  status: string;
  message: string | null;
  daysRemaining: number | null;
  planName: string | null;
  currentPeriodEnd: string | null;
}

interface SubscriptionState {
  access: SubscriptionAccess;
  subscription: TenantSubscriptionDetail | null;
}

export default function TenantDetailPage() {
  const params = useParams();
  const searchParams = useSearchParams();
  const id = params?.id as string;
  const initialTab = (searchParams?.get("tab") as Tab) || "overview";
  const [tab, setTab] = useState<Tab>(initialTab);
  const [tenant, setTenant] = useState<TenantDetail | null>(null);
  const [stats, setStats] = useState<Record<string, number> | null>(null);
  const [users, setUsers] = useState<TenantUser[]>([]);
  const [waForm, setWaForm] = useState({
    integratedNumber: "",
    msg91AuthKey: "",
    msg91WebhookSecret: "",
    whatsappNamespace: "",
  });
  const [newUser, setNewUser] = useState({
    name: "",
    email: "",
    password: "",
    role: "STAFF",
  });
  const [limitGb, setLimitGb] = useState("5");
  const [savingLimit, setSavingLimit] = useState(false);
  const [subscription, setSubscription] = useState<SubscriptionState | null>(null);
  const [plans, setPlans] = useState<PlanOption[]>([]);
  const [history, setHistory] = useState<SubscriptionEvent[]>([]);
  const [assignForm, setAssignForm] = useState({
    planId: "",
    days: "",
  });
  const [renewing, setRenewing] = useState(false);

  const load = async () => {
    try {
      const [t, s, u] = await Promise.all([
        api.get(`/super-admin/tenants/${id}`),
        api.get(`/super-admin/tenants/${id}/stats`),
        api.get(`/super-admin/tenants/${id}/users`),
      ]);
      setTenant(t.data);
      setStats(s.data);
      setUsers(u.data.items || []);
      if (t.data.storageLimitBytes != null) {
        setLimitGb((t.data.storageLimitBytes / (1024 ** 3)).toFixed(2).replace(/\.?0+$/, "") || "5");
      }
      if (t.data.whatsapp) {
        setWaForm((f) => ({
          ...f,
          integratedNumber: t.data.whatsapp.integratedNumber || "",
          whatsappNamespace: t.data.whatsapp.whatsappNamespace || "",
        }));
      }
    } catch {
      toast.error("Failed to load tenant");
    }
  };

  useEffect(() => {
    if (id) load();
  }, [id]);

  useEffect(() => {
    if (id && tab === "subscription") {
      api.get(`/super-admin/tenants/${id}/subscription`).then((res) => {
        setSubscription(res.data);
        const sub = res.data.subscription as Record<string, unknown> | null;
        const currentPlanId = (sub?.plan as Record<string, unknown> | null)?.id as string | undefined;
        const currentDays = (sub?.metadata as Record<string, unknown> | null)?.days;
        setAssignForm((f) => ({
          ...f,
          planId: currentPlanId ?? "",
          days: currentDays && Number(currentDays) > 0 ? String(currentDays) : "",
        }));
      });
      api.get("/super-admin/billing/config").then((res) => {
        const all = res.data.plans || [];
        setPlans(all);
      });
      api.get(`/super-admin/tenants/${id}/subscription/history`).then((res) => {
        setHistory(res.data.items || []);
      });
    }
  }, [id, tab]);

  const assignPlan = async () => {
    if (!assignForm.planId) {
      toast.error("Select a plan");
      return;
    }
    const selected = plans.find((p) => p.id === assignForm.planId);
    const days = Number(assignForm.days);
    if (selected && selected.paymentMode !== "AUTOPAY" && (!Number.isFinite(days) || days <= 0)) {
      toast.error("Enter the number of days for this billing cycle");
      return;
    }
    try {
      const payload: Record<string, unknown> = {
        planId: assignForm.planId,
      };
      if (Number.isFinite(days) && days > 0) payload.days = days;
      const res = await api.post(`/super-admin/tenants/${id}/subscription/assign`, payload);
      if (res.data?.pendingPayment) {
        toast.message(res.data.message || "Autopay plan assigned. Tenant must pay to activate.");
      } else {
        toast.success("Plan assigned & activated");
      }
      setAssignForm({ planId: "", days: "" });
      const r2 = await api.get(`/super-admin/tenants/${id}/subscription`);
      setSubscription(r2.data);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(msg || "Failed to assign plan");
    }
  };

  const renewCustom = async () => {
    setRenewing(true);
    try {
      await api.post(`/super-admin/tenants/${id}/subscription/custom-plan/renew`);
      toast.success("Custom plan renewed by one cycle");
      const res = await api.get(`/super-admin/tenants/${id}/subscription`);
      setSubscription(res.data);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(msg || "Renewal failed");
    } finally {
      setRenewing(false);
    }
  };

  const hardCancel = async () => {
    if (
      !confirm(
        "Hard cancel immediately revokes CRM access for this tenant. This cannot be undone without granting access again."
      )
    ) {
      return;
    }
    try {
      await api.post(`/super-admin/tenants/${id}/subscription/hard-cancel`);
      toast.success("Access revoked immediately");
      const res = await api.get(`/super-admin/tenants/${id}/subscription`);
      setSubscription(res.data);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(msg || "Hard cancel failed");
    }
  };

  const toggleActive = async (isActive: boolean) => {
    try {
      await api.patch(`/super-admin/tenants/${id}`, { isActive });
      setTenant((t) => (t ? { ...t, isActive } : t));
      toast.success(isActive ? "Tenant activated" : "Tenant suspended");
    } catch {
      toast.error("Update failed");
    }
  };

  const saveStorageLimit = async (e: React.FormEvent) => {
    e.preventDefault();
    const gb = Number(limitGb);
    if (!Number.isFinite(gb) || gb <= 0) {
      toast.error("Enter a positive storage limit in GB");
      return;
    }
    setSavingLimit(true);
    try {
      const res = await api.patch(`/super-admin/tenants/${id}`, {
        storageLimitBytes: Math.floor(gb * 1024 ** 3),
      });
      setTenant((t) =>
        t
          ? {
              ...t,
              storageLimitBytes: res.data.storageLimitBytes,
              storageUsedBytes: res.data.storageUsedBytes,
              storageOverLimit: res.data.storageOverLimit,
            }
          : t
      );
      toast.success("Storage limit updated");
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(msg || "Failed to update storage limit");
    } finally {
      setSavingLimit(false);
    }
  };

  const saveWhatsApp = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.put(`/super-admin/tenants/${id}/whatsapp`, waForm);
      toast.success("WhatsApp config saved");
      load();
    } catch (err: any) {
      toast.error(err?.response?.data?.detail || "Save failed");
    }
  };

  const addUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post(`/super-admin/tenants/${id}/users`, newUser);
      toast.success("User created");
      setNewUser({ name: "", email: "", password: "", role: "STAFF" });
      load();
    } catch (err: any) {
      toast.error(err?.response?.data?.detail || "Failed to create user");
    }
  };

  if (!tenant) {
    return <div className="p-8 text-ink-muted">Loading…</div>;
  }

  return (
    <div className="p-8 max-w-4xl">
      <Link href="/super-admin" className="text-sm text-brand hover:underline">
        ← All tenants
      </Link>
      <div className="flex items-start justify-between mt-4 mb-6">
        <div>
          <h1 className="font-display text-3xl font-semibold text-ink">{tenant.name}</h1>
          <p className="text-sm text-ink-muted">{tenant.slug}</p>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-sm text-ink-muted">Active</span>
          <Switch checked={tenant.isActive} onCheckedChange={toggleActive} />
        </div>
      </div>

      <div className="flex gap-2 mb-8 border-b border-line">
        {(["overview", "whatsapp", "users", "subscription"] as Tab[]).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`px-4 py-2 text-sm capitalize border-b-2 -mb-px ${
              tab === t ? "border-brand text-brand font-medium" : "border-transparent text-ink-muted"
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {tab === "overview" && stats && (
        <div className="space-y-8">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            {[
              ["Users", stats.users],
              ["Customers", stats.customers],
              ["Enquiries", stats.enquiries],
              ["Messages (7d)", stats.messages7d],
            ].map(([label, value]) => (
              <div key={label as string} className="border border-line rounded-lg p-4 bg-surface">
                <div className="text-xs uppercase tracking-wider text-ink-muted">{label}</div>
                <div className="text-2xl font-semibold text-ink mt-1">{value}</div>
              </div>
            ))}
          </div>

          <form
            onSubmit={saveStorageLimit}
            className="border border-line rounded-lg p-4 bg-surface max-w-md space-y-3"
          >
            <div>
              <h2 className="font-medium text-ink">Storage quota</h2>
              <p className="text-sm text-ink-muted mt-1">
                Soft limit (Wasabi). Used{" "}
                {((tenant.storageUsedBytes ?? 0) / 1024 ** 3).toFixed(2)} GB
                {tenant.storageOverLimit ? " — over limit" : ""}.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="storage-limit-gb">Limit (GB)</Label>
              <Input
                id="storage-limit-gb"
                type="number"
                min={0.1}
                step={0.1}
                value={limitGb}
                onChange={(e) => setLimitGb(e.target.value)}
              />
            </div>
            <Button type="submit" disabled={savingLimit}>
              {savingLimit ? "Saving…" : "Save limit"}
            </Button>
          </form>
        </div>
      )}

      {tab === "whatsapp" && (
        <form onSubmit={saveWhatsApp} className="space-y-4 max-w-lg">
          <div>
            <Label>Integrated number</Label>
            <Input
              required
              value={waForm.integratedNumber}
              onChange={(e) => setWaForm({ ...waForm, integratedNumber: e.target.value })}
              className="mt-1"
            />
          </div>
          <div>
            <Label>MSG91 auth key {tenant.whatsapp?.hasAuthKey ? "(leave blank to keep)" : ""}</Label>
            <Input
              value={waForm.msg91AuthKey}
              onChange={(e) => setWaForm({ ...waForm, msg91AuthKey: e.target.value })}
              className="mt-1"
            />
          </div>
          <div>
            <Label>Webhook secret {tenant.whatsapp?.hasWebhookSecret ? "(leave blank to keep)" : ""}</Label>
            <Input
              value={waForm.msg91WebhookSecret}
              onChange={(e) => setWaForm({ ...waForm, msg91WebhookSecret: e.target.value })}
              className="mt-1"
            />
          </div>
          <div>
            <Label>Namespace</Label>
            <Input
              value={waForm.whatsappNamespace}
              onChange={(e) => setWaForm({ ...waForm, whatsappNamespace: e.target.value })}
              className="mt-1"
            />
          </div>
          <Button type="submit" className="bg-brand hover:bg-brand-hover text-white">
            Save WhatsApp config
          </Button>
        </form>
      )}

      {tab === "users" && (
        <div className="space-y-8">
          <div className="border border-line rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-secondary/50 text-left text-ink-muted">
                <tr>
                  <th className="px-4 py-3">Name</th>
                  <th className="px-4 py-3">Email</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id} className="border-t border-line">
                    <td className="px-4 py-3">{u.name}</td>
                    <td className="px-4 py-3 text-ink-muted">{u.email}</td>
                    <td className="px-4 py-3">{u.role}</td>
                    <td className="px-4 py-3">{u.isActive ? "Active" : "Disabled"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <form onSubmit={addUser} className="space-y-4 max-w-md border border-line rounded-lg p-4">
            <h3 className="font-medium text-ink">Add user</h3>
            <Input
              placeholder="Name"
              required
              value={newUser.name}
              onChange={(e) => setNewUser({ ...newUser, name: e.target.value })}
            />
            <Input
              placeholder="Email"
              type="email"
              required
              value={newUser.email}
              onChange={(e) => setNewUser({ ...newUser, email: e.target.value })}
            />
            <Input
              placeholder="Password"
              type="password"
              required
              minLength={8}
              value={newUser.password}
              onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
            />
            <select
              className="w-full border border-line rounded-md px-3 py-2 text-sm bg-surface"
              value={newUser.role}
              onChange={(e) => setNewUser({ ...newUser, role: e.target.value })}
            >
              <option value="STAFF">Staff</option>
              <option value="ADMIN">Admin</option>
            </select>
            <Button type="submit" className="bg-brand hover:bg-brand-hover text-white">
              Add user
            </Button>
          </form>
        </div>
      )}

      {tab === "subscription" && subscription && (
        <div className="space-y-6 max-w-2xl">
          {/* Current Plan Status Card */}
          <div className="border border-line rounded-lg p-4 bg-surface space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-medium text-ink">Current Subscription</h3>
              {subscription.subscription && (
                <span
                  className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                    subscription.access?.level === "full"
                      ? "bg-emerald-100 text-emerald-800"
                      : subscription.access?.level === "blocked"
                        ? "bg-red-100 text-red-800"
                        : "bg-amber-100 text-amber-800"
                  }`}
                >
                  {String(subscription.access?.level || "unknown").toUpperCase()}
                </span>
              )}
            </div>

            {subscription.subscription ? (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                  <div>
                    <span className="text-ink-muted block">Plan</span>
                    <span className="font-medium text-ink">
                      {String(
                        (subscription.subscription.plan as Record<string, unknown> | null)?.name ??
                          "—"
                      )}
                    </span>
                  </div>
                  <div>
                    <span className="text-ink-muted block">Status</span>
                    <span className="font-medium capitalize text-ink">
                      {String(subscription.subscription.status ?? "—")
                        .toLowerCase()
                        .replace(/_/g, " ")}
                    </span>
                  </div>
                  <div>
                    <span className="text-ink-muted block">Payment Mode</span>
                    <span className="font-medium text-ink">
                      {String(
                        (subscription.subscription.plan as Record<string, unknown> | null)
                          ?.paymentMode ?? "—"
                      )}
                    </span>
                  </div>
                  {subscription.subscription.currentPeriodEnd && (
                    <div>
                      <span className="text-ink-muted block">Access Until</span>
                      <span className="font-medium text-ink">
                        {new Date(
                          String(subscription.subscription.currentPeriodEnd)
                        ).toLocaleDateString("en-IN", {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                        })}
                      </span>
                    </div>
                  )}
                  {subscription.access?.daysRemaining != null && (
                    <div>
                      <span className="text-ink-muted block">Days Remaining</span>
                      <span className="font-medium text-ink">
                        {subscription.access.daysRemaining}
                      </span>
                    </div>
                  )}
                  {subscription.subscription.razorpaySubscriptionId && (
                    <div className="sm:col-span-2">
                      <span className="text-ink-muted block">Razorpay Sub ID</span>
                      <code className="text-xs font-mono text-ink-muted break-all">
                        {String(subscription.subscription.razorpaySubscriptionId)}
                      </code>
                    </div>
                  )}
                </div>

                {subscription.access?.message && (
                  <p className="text-sm text-ink-muted border-t border-line pt-3">
                    {String(subscription.access.message)}
                  </p>
                )}
              </>
            ) : (
              <div className="text-center py-4 text-ink-muted">
                No subscription assigned yet.
              </div>
            )}
          </div>

          {/* Subscription History Timeline */}
          <div className="border border-line rounded-lg p-4 bg-surface space-y-3">
            <h3 className="font-medium text-ink">History</h3>
            {history.length === 0 ? (
              <p className="text-sm text-ink-muted">No subscription events recorded yet.</p>
            ) : (
              <div className="space-y-3">
                {history.map((event) => {
                  const payload = event.payload as Record<string, unknown>;
                  let label = "";
                  let detail = "";
                  let color = "text-ink";

                  switch (event.eventType) {
                    case "autopay_plan_assigned_pending_payment":
                      label = "AUTOPAY plan assigned (pending payment)";
                      detail = `Plan: ${String(payload.planName ?? payload.planCode ?? "—")} (${String(payload.planCode ?? "—")})`;
                      color = "text-amber-700";
                      break;
                    case "custom_plan_assigned":
                      label = "Custom (offline) plan assigned";
                      detail = `Plan: ${String(payload.planName ?? payload.planCode ?? "—")}, ${String(payload.days ?? "—")} days`;
                      color = "text-emerald-700";
                      break;
                    case "lifetime_granted":
                      label = "Lifetime access granted";
                      color = "text-emerald-700";
                      break;
                    case "subscription_renewed":
                      label = "Subscription renewed";
                      color = "text-emerald-700";
                      break;
                    case "subscription_cancelled":
                      label = "Subscription cancelled";
                      color = "text-red-700";
                      break;
                    case "hard_cancel":
                      label = "Hard cancel (immediate revoke)";
                      color = "text-red-700";
                      break;
                    case "custom_plan_renewed":
                      label = "Custom plan renewed (+1 cycle)";
                      color = "text-emerald-700";
                      break;
                    case "custom_plan_override":
                      label = "Custom plan dates overridden";
                      color = "text-amber-700";
                      break;
                    case "subscription_activated":
                      label = "Subscription activated (payment received)";
                      color = "text-emerald-700";
                      break;
                    default:
                      label = event.eventType.replace(/_/g, " ");
                  }

                  return (
                    <div
                      key={event.id}
                      className="flex gap-3 text-sm border-l-2 border-line pl-3"
                    >
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className={`font-medium ${color}`}>{label}</span>
                          <span className="text-xs text-ink-muted">
                            {new Date(event.createdAt).toLocaleString("en-IN", {
                              day: "numeric",
                              month: "short",
                              year: "numeric",
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                        </div>
                        {detail && <p className="text-ink-muted ml-4">{detail}</p>}
                        {payload.assignedBy != null && (
                          <p className="text-xs text-ink-muted ml-4">
                            By: {String(payload.assignedBy)}
                          </p>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Assign Subscription Form */}
          <div className="border border-line rounded-lg p-4 bg-surface space-y-3">
            <h3 className="font-medium text-ink">
              {subscription.subscription ? "Replace subscription" : "Assign subscription"}
            </h3>
            <p className="text-xs text-ink-muted">
              Pick any active plan (monthly, yearly, or offline custom). For offline plans enter the
              number of days — the billing cycle runs for that many days.
            </p>

            {subscription.subscription && (
              <div className="rounded-md border border-line bg-surface p-3 text-sm space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ink-muted">Current plan</span>
                  <span className="font-medium text-ink capitalize">
                    {String(
                      (subscription.subscription.plan as Record<string, unknown> | null)?.name ??
                        "—"
                    )}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ink-muted">Status</span>
                  <span className="font-medium capitalize">
                    {String(subscription.subscription.status ?? "—")
                      .toLowerCase()
                      .replace(/_/g, " ")}
                  </span>
                </div>
                {subscription.subscription.currentPeriodEnd ? (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-ink-muted">Access until</span>
                    <span className="font-medium">
                      {new Date(String(subscription.subscription.currentPeriodEnd)).toLocaleDateString(
                        "en-IN",
                        { day: "numeric", month: "short", year: "numeric" }
                      )}
                    </span>
                  </div>
                ) : null}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <select
                className="border border-line rounded-md px-3 py-2 text-sm bg-surface sm:col-span-2"
                value={assignForm.planId}
                onChange={(e) => setAssignForm({ ...assignForm, planId: e.target.value })}
              >
                <option value="">Select plan…</option>
                {plans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.code}) — {p.paymentMode === "MANUAL" ? "offline" : p.interval.toLowerCase()}
                  </option>
                ))}
              </select>
              {plans.some((p) => p.id === assignForm.planId && p.paymentMode === "MANUAL" && p.interval !== "LIFETIME") ? (
                <Input
                  type="number"
                  min={1}
                  placeholder="Days (offline plans)"
                  value={assignForm.days}
                  onChange={(e) => setAssignForm({ ...assignForm, days: e.target.value })}
                />
              ) : (
                <div className="hidden sm:block" />
              )}
            </div>
            <Button type="button" onClick={assignPlan}>
              {subscription?.subscription ? "Replace subscription" : "Assign & activate"}
            </Button>
          </div>

          {/* Action Buttons */}
          <div className="flex flex-wrap gap-3">
            {subscription.subscription &&
            (subscription.subscription.plan as Record<string, unknown> | null)?.paymentMode === "MANUAL" && (
              <Button type="button" variant="outline" onClick={renewCustom} disabled={renewing}>
                {renewing ? "Renewing…" : "Renew custom plan +1 cycle"}
              </Button>
            )}

            {subscription.subscription && (
              <Button
                type="button"
                variant="outline"
                className="text-red-700 border-red-200"
                onClick={hardCancel}
              >
                Hard cancel (revoke now)
              </Button>
            )}
          </div>

          <p className="text-xs text-ink-muted">
            Soft cancel (tenant settings) keeps access until paid days end. Hard cancel here
            immediately blocks CRM APIs. Custom plans auto-renew at cycle end — override dates from
            the Billing page.
          </p>
        </div>
      )}
    </div>
  );
}
