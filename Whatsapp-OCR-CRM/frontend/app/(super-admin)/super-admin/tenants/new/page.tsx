"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { api } from "../../../../../lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";

export default function NewTenantPage() {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState({
    name: "",
    slug: "",
    adminName: "",
    adminEmail: "",
    adminPassword: "",
    msg91AuthKey: "",
    msg91WebhookSecret: "",
    integratedNumber: "",
    whatsappNamespace: "",
  });

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const r = await api.post("/super-admin/tenants", {
        name: form.name,
        slug: form.slug || undefined,
        adminName: form.adminName,
        adminEmail: form.adminEmail,
        adminPassword: form.adminPassword,
        whatsapp: form.integratedNumber
          ? {
              msg91AuthKey: form.msg91AuthKey,
              msg91WebhookSecret: form.msg91WebhookSecret,
              integratedNumber: form.integratedNumber,
              whatsappNamespace: form.whatsappNamespace || null,
            }
          : undefined,
      });
      toast.success("Tenant created");
      router.push(`/super-admin/tenants/${r.data.id}`);
    } catch (err: any) {
      toast.error(err?.response?.data?.detail || "Failed to create tenant");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="p-8 max-w-2xl">
      <Link href="/super-admin" className="text-sm text-brand hover:underline">
        ← Back to tenants
      </Link>
      <h1 className="font-display text-3xl font-semibold text-ink mt-4">Create tenant account</h1>
      <p className="text-sm text-ink-muted mt-1 mb-8">
        Provisions a new CRM account with an initial admin user and optional MSG91 WhatsApp config.
      </p>

      <form onSubmit={onSubmit} className="space-y-6">
        <section className="space-y-4">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-ink-muted">Company</h2>
          <div>
            <Label>Company name</Label>
            <Input
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="mt-1"
            />
          </div>
          <div>
            <Label>Slug (optional)</Label>
            <Input
              value={form.slug}
              onChange={(e) => setForm({ ...form, slug: e.target.value })}
              placeholder="example-company"
              className="mt-1"
            />
          </div>
        </section>

        <section className="space-y-4">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-ink-muted">
            Initial admin
          </h2>
          <div>
            <Label>Admin name</Label>
            <Input
              required
              value={form.adminName}
              onChange={(e) => setForm({ ...form, adminName: e.target.value })}
              className="mt-1"
            />
          </div>
          <div>
            <Label>Admin email</Label>
            <Input
              required
              type="email"
              value={form.adminEmail}
              onChange={(e) => setForm({ ...form, adminEmail: e.target.value })}
              className="mt-1"
            />
          </div>
          <div>
            <Label>Admin password</Label>
            <Input
              required
              type="password"
              minLength={8}
              value={form.adminPassword}
              onChange={(e) => setForm({ ...form, adminPassword: e.target.value })}
              className="mt-1"
            />
          </div>
        </section>

        <section className="space-y-4">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-ink-muted">
            WhatsApp / MSG91
          </h2>
          <div>
            <Label>Integrated number</Label>
            <Input
              value={form.integratedNumber}
              onChange={(e) => setForm({ ...form, integratedNumber: e.target.value })}
              className="mt-1"
            />
          </div>
          <div>
            <Label>MSG91 auth key</Label>
            <Input
              value={form.msg91AuthKey}
              onChange={(e) => setForm({ ...form, msg91AuthKey: e.target.value })}
              className="mt-1"
            />
          </div>
          <div>
            <Label>Webhook secret</Label>
            <Input
              value={form.msg91WebhookSecret}
              onChange={(e) => setForm({ ...form, msg91WebhookSecret: e.target.value })}
              className="mt-1"
            />
          </div>
          <div>
            <Label>Template namespace (optional)</Label>
            <Input
              value={form.whatsappNamespace}
              onChange={(e) => setForm({ ...form, whatsappNamespace: e.target.value })}
              className="mt-1"
            />
          </div>
        </section>

        <Button type="submit" disabled={submitting} className="bg-brand hover:bg-brand-hover text-white">
          {submitting ? "Creating…" : "Create tenant"}
        </Button>
      </form>
    </div>
  );
}
