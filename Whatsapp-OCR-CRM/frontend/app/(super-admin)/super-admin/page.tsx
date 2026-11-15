"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { api } from "../../../lib/api";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

interface TenantRow {
  id: string;
  name: string;
  slug: string;
  isActive: boolean;
  createdAt: string;
  userCount: number;
  customerCount: number;
  enquiryCount: number;
  whatsappNotConfigured: boolean;
  whatsapp: { integratedNumber: string } | null;
  subscription: {
    status: string;
    planName: string | null;
  } | null;
}

export default function SuperAdminHomePage() {
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    try {
      const r = await api.get("/super-admin/tenants");
      setTenants(r.data.items || []);
    } catch {
      toast.error("Failed to load tenants");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  return (
    <div className="p-8 max-w-6xl">
      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="font-display text-3xl font-semibold text-ink">Tenant accounts</h1>
          <p className="text-sm text-ink-muted mt-1">
            Create and manage CRM accounts, users, and WhatsApp configuration.
          </p>
        </div>
        <Button asChild className="bg-brand hover:bg-brand-hover text-white">
          <Link href="/super-admin/tenants/new">Create account</Link>
        </Button>
      </div>

      {loading ? (
        <p className="text-ink-muted">Loading…</p>
      ) : tenants.length === 0 ? (
        <p className="text-ink-muted">No tenants yet.</p>
      ) : (
        <div className="border border-line rounded-lg overflow-hidden bg-surface">
          <table className="w-full text-sm">
            <thead className="bg-secondary/50 text-left text-ink-muted">
              <tr>
                <th className="px-4 py-3 font-medium">Account</th>
                <th className="px-4 py-3 font-medium">WhatsApp</th>
                <th className="px-4 py-3 font-medium">Users</th>
                <th className="px-4 py-3 font-medium">Customers</th>
                <th className="px-4 py-3 font-medium">Subscription</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium" />
              </tr>
            </thead>
            <tbody>
              {tenants.map((t) => (
                <tr key={t.id} className="border-t border-line">
                  <td className="px-4 py-3">
                    <div className="font-medium text-ink">{t.name}</div>
                    <div className="text-xs text-ink-muted">{t.slug}</div>
                  </td>
                  <td className="px-4 py-3">
                    {t.whatsappNotConfigured ? (
                      <span className="inline-block rounded-full bg-amber-100 text-amber-800 px-2 py-0.5 text-xs font-medium">
                        Needs onboarding
                      </span>
                    ) : (
                      <span className="text-ink-muted">
                        {t.whatsapp?.integratedNumber || "—"}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">{t.userCount}</td>
                  <td className="px-4 py-3">{t.customerCount}</td>
                  <td className="px-4 py-3 text-ink-muted capitalize text-xs">
                    {t.subscription?.planName || t.subscription?.status?.toLowerCase() || "—"}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={
                        t.isActive
                          ? "text-emerald-700 text-xs font-medium"
                          : "text-amber-800 text-xs font-medium"
                      }
                    >
                      {t.isActive ? "Active" : "Suspended"}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <Link
                      href={`/super-admin/tenants/${t.id}`}
                      className="text-brand hover:underline"
                    >
                      Manage
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
