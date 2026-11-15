"use client";

import { useEffect } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Building2, LogOut, Plus, CreditCard } from "lucide-react";
import { useAuth } from "../../lib/auth";
import { cn } from "../../lib/utils";
import SuperAdminNotificationsBell from "./components/notifications-bell";

export default function SuperAdminLayout({ children }: { children: React.ReactNode }) {
  const { user, loading, logout } = useAuth();
  const router = useRouter();
  const pathname = usePathname() ?? "/";

  useEffect(() => {
    if (!loading && !user) {
      router.replace(`/login?from=${encodeURIComponent(pathname)}`);
      return;
    }
    if (!loading && user && user.role !== "SUPER_ADMIN") {
      router.replace("/inbox");
    }
  }, [user, loading, router, pathname]);

  const handleLogout = async () => {
    await logout();
    router.replace("/login");
  };

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center text-ink-muted">Loading…</div>
    );
  }

  if (!user || user.role !== "SUPER_ADMIN") {
    return null;
  }

  return (
    <div className="min-h-screen bg-canvas flex">
      <aside className="w-64 border-r border-line bg-surface flex flex-col">
        <div className="px-6 py-6 border-b border-line">
          <div className="text-xs uppercase tracking-widest text-ink-muted">Platform</div>
          <div className="font-display text-xl font-semibold text-ink mt-1">Super Admin</div>
        </div>
        <nav className="flex-1 p-3 space-y-1">
          <Link
            href="/super-admin"
            className={cn(
              "flex items-center gap-2 px-3 py-2 rounded-md text-sm",
              pathname === "/super-admin"
                ? "bg-brand-50 text-brand font-medium"
                : "text-ink hover:bg-secondary"
            )}
          >
            <Building2 className="h-4 w-4" />
            Tenants
          </Link>
          <Link
            href="/super-admin/tenants/new"
            className={cn(
              "flex items-center gap-2 px-3 py-2 rounded-md text-sm",
              pathname.startsWith("/super-admin/tenants/new")
                ? "bg-brand-50 text-brand font-medium"
                : "text-ink hover:bg-secondary"
            )}
          >
            <Plus className="h-4 w-4" />
            New account
          </Link>
          <Link
            href="/super-admin/billing"
            className={cn(
              "flex items-center gap-2 px-3 py-2 rounded-md text-sm",
              pathname.startsWith("/super-admin/billing")
                ? "bg-brand-50 text-brand font-medium"
                : "text-ink hover:bg-secondary"
            )}
          >
            <CreditCard className="h-4 w-4" />
            Billing
          </Link>
        </nav>
        <div className="p-4 border-t border-line">
          <div className="text-sm font-medium">{user.name}</div>
          <div className="text-xs text-ink-muted">{user.email}</div>
          <button
            onClick={handleLogout}
            className="mt-3 w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-secondary rounded-md"
          >
            <LogOut className="h-4 w-4" />
            Sign out
          </button>
        </div>
      </aside>
      <main className="flex-1 min-w-0 overflow-y-auto">
        <div className="flex items-center justify-end gap-3 border-b border-line bg-surface px-6 py-2.5">
          <SuperAdminNotificationsBell />
        </div>
        {children}
      </main>
    </div>
  );
}
