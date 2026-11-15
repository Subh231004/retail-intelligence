"use client";

import { createContext, useContext, useEffect, useState, ReactNode } from "react";
import { api } from "./api";

export type UserRole = "SUPER_ADMIN" | "ADMIN" | "STAFF";

interface StorageQuota {
  storageUsedBytes: number;
  storageLimitBytes: number;
  storageOverLimit: boolean;
}

interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  tenantId: string | null;
  isActive: boolean;
  subscriptionAccess?: {
    level: "full" | "grace" | "blocked";
    status: string;
    message: string | null;
  } | null;
  storageQuota?: StorageQuota | null;
}

export function homePathForRole(role: UserRole): string {
  return role === "SUPER_ADMIN" ? "/super-admin" : "/inbox";
}

export function billingPathForUser(user: User): string {
  if (user.role === "SUPER_ADMIN") return "/super-admin";
  if (user.subscriptionAccess?.level === "blocked") return "/billing";
  return homePathForRole(user.role);
}

interface AuthContextType {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<User>;
  signup: (payload: {
    companyName: string;
    adminName: string;
    email: string;
    password: string;
    phone?: string;
  }) => Promise<{ email: string; requiresVerification?: boolean }>;
  verifyEmail: (email: string, otp: string) => Promise<void>;
  resendVerification: (email: string) => Promise<void>;
  forgotPassword: (email: string) => Promise<void>;
  resetPassword: (email: string, otp: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const AuthCtx = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchMe = async () => {
    try {
      const r = await api.get("/auth/me", { timeout: 5000 });
      setUser(r.data);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchMe();
  }, []);

  useEffect(() => {
    if (!user) return;

    const refreshSession = async () => {
      try {
        const r = await api.post("/auth/refresh");
        if (r.data?.accessToken) {
          localStorage.setItem("accessToken", r.data.accessToken);
        }
      } catch {
        // Interceptor handles hard logout on authentic 401
      }
    };

    const intervalId = window.setInterval(refreshSession, 10 * 60 * 1000);
    return () => window.clearInterval(intervalId);
  }, [user]);

  const login = async (email: string, password: string) => {
    const r = await api.post("/auth/login", { email, password });
    if (r.data?.accessToken) {
      localStorage.setItem("accessToken", r.data.accessToken);
    }
    const loggedIn = {
      ...r.data.user,
      subscriptionAccess: r.data.subscriptionAccess ?? null,
      storageQuota: r.data.user?.storageQuota ?? r.data.storageQuota ?? null,
    };
    setUser(loggedIn);
    return loggedIn;
  };

  const signup = async (payload: {
    companyName: string;
    adminName: string;
    email: string;
    password: string;
    phone?: string;
  }) => {
    const r = await api.post("/auth/signup", payload);
    return { email: (r.data?.email as string) || payload.email, requiresVerification: r.data?.requiresVerification };
  };

  const verifyEmail = async (email: string, otp: string) => {
    await api.post("/auth/verify-email", { email, otp });
  };

  const resendVerification = async (email: string) => {
    await api.post("/auth/resend-verification", { email });
  };

  const forgotPassword = async (email: string) => {
    await api.post("/auth/forgot-password", { email });
  };

  const resetPassword = async (email: string, otp: string, password: string) => {
    await api.post("/auth/reset-password", { email, otp, password });
  };

  const logout = async () => {
    try {
      await api.post("/auth/logout");
    } catch {}
    localStorage.removeItem("accessToken");
    setUser(null);
  };

  return (
    <AuthCtx.Provider value={{ user, loading, login, signup, verifyEmail, resendVerification, forgotPassword, resetPassword, logout, refresh: fetchMe }}>
      {children}
    </AuthCtx.Provider>
  );
}

export const useAuth = () => {
  const context = useContext(AuthCtx);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
};
