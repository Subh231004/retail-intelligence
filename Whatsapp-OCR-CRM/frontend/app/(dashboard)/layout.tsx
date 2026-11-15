"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import Script from "next/script";
import { usePathname, useRouter } from "next/navigation";
import {
  Inbox,
  Users,
  Package,
  Zap,
  Settings as SettingsIcon,
  LogOut,
  FileText,
  Download,
  Images,
  ScrollText,
  CreditCard,
  ClipboardList,
} from "lucide-react";
import { useAuth } from "../../lib/auth";
import { useSubscription } from "../../lib/subscription";
import { cn } from "../../lib/utils";
import { ProductLogo } from "../../lib/product-logo";
import { socket } from "../../lib/socket";
import { toast } from "sonner";
import { PendingPaymentModal } from "../../components/pending-payment-modal";

const NAV = [
  { to: "/crm", label: "Customers", icon: Users, testId: "nav-crm" },
  { to: "/enquiries", label: "Enquiries", icon: ClipboardList, testId: "nav-enquiries" },
  { to: "/inbox", label: "Inbox", icon: Inbox, testId: "nav-inbox" },
  { to: "/inventory", label: "Inventory", icon: Package, testId: "nav-inventory" },
  { to: "/quotations", label: "Quotations", icon: Download, testId: "nav-quotations" },
  { to: "/saved-quotations", label: "Saved Quotations", icon: FileText, testId: "nav-saved-quotations" },
  { to: "/whatsapp-logs", label: "WhatsApp Logs", icon: ScrollText, testId: "nav-whatsapp-logs" },
];

const ADMIN_NAV = [
  { to: "/galleries", label: "Galleries", icon: Images, testId: "nav-galleries" },
  { to: "/automation", label: "Automation", icon: Zap, testId: "nav-automation" },
  { to: "/settings", label: "Settings", icon: SettingsIcon, testId: "nav-settings" },
];

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { user, loading, logout } = useAuth();
  const {
    loading: subLoading,
    isBlocked,
    isCancelledPending,
    access,
    refresh: refreshSubscription,
  } = useSubscription();
  const router = useRouter();
  const pathname = usePathname() ?? "/";
  const onBilling = pathname.startsWith("/billing");
  const onSettings = pathname.startsWith("/settings");

  useEffect(() => {
    if (!loading && !user) {
      router.replace(`/login?from=${encodeURIComponent(pathname)}`);
      return;
    }
    if (!loading && user?.role === "SUPER_ADMIN") {
      router.replace("/super-admin");
    }
  }, [user, loading, router, pathname]);

  useEffect(() => {
    if (user && user.tenantId) {
      socket.connect();
      // Join tenant-scoped room — prevents receiving SUPER_ADMIN notifications
      socket.emit("join_tenant", user.tenantId);
      socket.on("notification", (n: any) => {
        // Double-check scope client-side: SUPER_ADMIN notifications have tenantId null
        if (n.scope === "SUPER_ADMIN") return;
        toast(n.title, {
          description: n.message,
        });
      });
      return () => {
        socket.off("notification");
        socket.emit("leave_tenant", user.tenantId);
        socket.disconnect();
      };
    }
  }, [user?.id, user?.tenantId]);

  // Re-check subscription when entering the app / changing major routes
  useEffect(() => {
    if (!user || user.role === "SUPER_ADMIN") return;
    void refreshSubscription();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refresh on route entry only
  }, [user?.id, pathname]);

  const handleLogout = async () => {
    await logout();
    router.replace("/login");
  };

  if (loading || (user && user.role !== "SUPER_ADMIN" && subLoading)) {
    return (
      <div className="flex h-screen items-center justify-center text-ink-muted">Loading…</div>
    );
  }

  if (!user || user.role === "SUPER_ADMIN") {
    return null;
  }

  const storageQuota = user.storageQuota;
  const storageOverLimit = Boolean(storageQuota?.storageOverLimit);
  const usedGb =
    storageQuota != null ? (storageQuota.storageUsedBytes / (1024 ** 3)).toFixed(1) : null;
  const limitGb =
    storageQuota != null ? (storageQuota.storageLimitBytes / (1024 ** 3)).toFixed(1) : null;

  return (
    <div className="h-screen flex overflow-hidden bg-canvas">
      <aside
        className="w-[240px] shrink-0 h-screen sticky top-0 border-r border-line bg-surface flex flex-col overflow-hidden"
        data-testid="sidebar"
      >
        <div className="px-6 py-6 border-b border-line">
          <ProductLogo size="md" />
          {access && (
            <div className="mt-3 text-[10px] uppercase tracking-wider text-ink-muted">
              {access.status.toLowerCase()}
              {access.daysRemaining != null ? ` · ${access.daysRemaining}d left` : ""}
            </div>
          )}
        </div>
        <nav className="flex-1 px-3 py-4 space-y-1">
          {NAV.map((n) => {
            const isActive = pathname.startsWith(n.to);
            const disabled = isBlocked && n.to !== "/billing";
            return (
              <Link
                key={n.to}
                href={n.to}
                aria-disabled={disabled}
                onClick={(e) => {
                  if (disabled) {
                    e.preventDefault();
                  }
                }}
                data-testid={n.testId}
                className={cn(
                  "flex items-center gap-3 px-3 py-2 rounded-md text-sm transition-colors",
                  isActive
                    ? "bg-brand-50 text-brand font-medium"
                    : "text-ink hover:bg-secondary",
                  disabled && "pointer-events-none opacity-50"
                )}
              >
                <n.icon className="h-4 w-4" />
                {n.label}
              </Link>
            );
          })}

          {user.role === "ADMIN" &&
            ADMIN_NAV.map((n) => {
              const isActive = pathname.startsWith(n.to);
              const disabled = isBlocked && n.to !== "/billing";
              return (
                <Link
                  key={n.to}
                  href={n.to}
                  aria-disabled={disabled}
                  onClick={(e) => {
                    if (disabled) {
                      e.preventDefault();
                    }
                  }}
                  data-testid={n.testId}
                  className={cn(
                    "flex items-center gap-3 px-3 py-2 rounded-md text-sm transition-colors",
                    isActive
                      ? "bg-brand-50 text-brand font-medium"
                      : "text-ink hover:bg-secondary",
                    disabled && "pointer-events-none opacity-50"
                  )}
                >
                  <n.icon className="h-4 w-4" />
                  {n.label}
                </Link>
              );
            })}

          <Link
            href="/billing"
            data-testid="nav-billing"
            className={cn(
              "flex items-center gap-3 px-3 py-2 rounded-md text-sm transition-colors",
              onBilling
                ? "bg-brand-50 text-brand font-medium"
                : "text-ink hover:bg-secondary"
            )}
          >
            <CreditCard className="h-4 w-4" />
            Billing
          </Link>
        </nav>
        <div className="px-3 py-4 border-t border-line text-ink">
          {isCancelledPending && (
            <Link
              href="/billing"
              className="mx-3 mb-3 block rounded-md border border-amber-200 bg-amber-50 px-2 py-2 text-xs text-amber-900"
            >
              {`Cancelled — ${access?.daysRemaining ?? 0}d remaining`}
            </Link>
          )}
          <div className="px-3 pb-3">
            <div className="text-sm font-medium" data-testid="current-user-name">
              {user?.name}
            </div>
            <div className="text-xs text-ink-muted">{user?.email}</div>
            <div className="mt-1 text-[10px] uppercase tracking-wider text-ink-muted">
              {user?.role}
            </div>
          </div>
          {user.role === "ADMIN" && !isBlocked && (
            <Link
              href="/settings?tab=subscription"
              className={cn(
                "mb-2 w-full flex items-center gap-2 px-3 py-2 text-sm rounded-md transition-colors",
                onSettings ? "bg-secondary" : "hover:bg-secondary"
              )}
            >
              <SettingsIcon className="h-4 w-4" />
              Subscription
            </Link>
          )}
          <button
            onClick={handleLogout}
            data-testid="logout-button"
            className="w-full flex items-center gap-2 px-3 py-2 text-sm text-ink hover:bg-secondary rounded-md transition-colors"
          >
            <LogOut className="h-4 w-4" />
            Sign out
          </button>
        </div>
      </aside>
      <main className="flex-1 min-w-0 min-h-0 overflow-y-auto">
        {storageOverLimit && usedGb != null && limitGb != null && (
          <div
            className="border-b border-amber-200 bg-amber-50 px-6 py-3 text-sm text-amber-950"
            data-testid="storage-over-limit-banner"
            role="status"
          >
            Storage limit reached ({usedGb} GB used of {limitGb} GB). Uploads still work — contact
            your platform admin to raise the limit.
          </div>
        )}
        {children}
      </main>
      <Script src="https://checkout.razorpay.com/v1/checkout.js" strategy="lazyOnload" />
      <PendingPaymentModal />
    </div>
  );
}
