"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { Bell, CheckCheck } from "lucide-react";
import { api } from "../../../lib/api";
import { Button } from "@/components/ui/button";

interface SuperAdminNotification {
  id: string;
  title: string;
  message: string;
  type: string;
  read: boolean;
  createdAt: string;
}

export default function SuperAdminNotificationsBell() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<SuperAdminNotification[]>([]);
  const [loading, setLoading] = useState(true);
  const [lastFetched, setLastFetched] = useState(0);
  const panelRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.get("/super-admin/notifications");
      setItems(res.data.items || []);
      setLastFetched(Date.now());
    } catch {
      // ignore transient errors in the bell
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const interval = setInterval(load, 60000);
    return () => clearInterval(interval);
  }, [load]);

  // Join super_admin room for real-time SUPER_ADMIN notifications (e.g., new tenant signup)
  useEffect(() => {
    // lazy import to avoid circular dep
    import("../../../lib/socket").then(({ socket }) => {
      socket.connect();
      socket.emit("join_super_admin");
      const onNotif = (n: any) => {
        if (n.scope !== "SUPER_ADMIN") return;
        load();
      };
      socket.on("notification", onNotif);
      return () => {
        socket.off("notification", onNotif);
      };
    });
  }, [load]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  const unread = items.filter((n) => !n.read).length;

  const markRead = async (id: string) => {
    setItems((xs) => xs.map((x) => (x.id === id ? { ...x, read: true } : x)));
    try {
      await api.post(`/super-admin/notifications/${id}/read`);
    } catch {
      // best effort
    }
  };

  const markAllRead = async () => {
    setItems((xs) => xs.map((x) => ({ ...x, read: true })));
    try {
      await api.post("/super-admin/notifications/read-all");
    } catch {
      // best effort
    }
  };

  return (
    <div className="relative" ref={panelRef}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="relative h-9 w-9 p-0"
        onClick={() => {
          setOpen((o) => !o);
          if (!open && Date.now() - lastFetched > 10000) load();
        }}
        aria-label="Notifications"
      >
        <Bell className="h-4 w-4" />
        {unread > 0 && (
          <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-semibold text-white">
            {unread}
          </span>
        )}
      </Button>

      {open && (
        <div className="absolute right-0 top-11 z-50 w-96 max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-surface shadow-lg">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <span className="text-sm font-medium">Notifications</span>
            <Button type="button" size="sm" variant="ghost" onClick={markAllRead}>
              <CheckCheck className="h-3.5 w-3.5 mr-1" />
              Mark all read
            </Button>
          </div>
          <div className="max-h-96 overflow-y-auto p-2 space-y-1.5">
            {loading ? (
              <p className="px-2 py-4 text-center text-sm text-ink-muted">Loading…</p>
            ) : items.length === 0 ? (
              <p className="px-2 py-4 text-center text-sm text-ink-muted">No notifications yet.</p>
            ) : (
              items.map((n) => (
                <div
                  key={n.id}
                  className={`rounded-md border px-3 py-2 text-sm ${
                    n.read ? "border-line opacity-60" : "border-line bg-secondary/40"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{n.title}</span>
                    {!n.read && (
                      <Button type="button" size="sm" variant="ghost" onClick={() => markRead(n.id)}>
                        Mark read
                      </Button>
                    )}
                  </div>
                  <div className="text-ink-muted text-xs mt-0.5">{n.message}</div>
                  <div className="text-[10px] text-ink-muted mt-1">
                    {new Date(n.createdAt).toLocaleString()}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}