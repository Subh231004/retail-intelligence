"use client";

import { useState, Suspense } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useAuth } from "../../../lib/auth";
import { RetailOSAuthShell } from "../_components/RetailOSAuthShell";

function ForgotPasswordForm() {
  const { forgotPassword } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) {
      toast.error("Enter your email address");
      return;
    }
    setSubmitting(true);
    try {
      await forgotPassword(email.trim().toLowerCase());
      toast.success("If an account exists, a 6-digit code has been sent to your email");
      router.push(`/reset-password?email=${encodeURIComponent(email.trim().toLowerCase())}`);
    } catch (err: any) {
      toast.error(err?.response?.data?.detail || "Failed to send code");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <RetailOSAuthShell>
      <h2>Reset your password</h2>
      <p className="sub">Enter your email address and we&apos;ll send you a 6-digit code to reset your password.</p>
      <form onSubmit={onSubmit} autoComplete="off">
        <div className="field">
          <label>Email Address</label>
          <div className="input-wrap has-icon">
            <svg className="icon-left" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></svg>
            <input className="retail-input" data-testid="forgot-email-input" type="email" placeholder="you@company.com" value={email} onChange={(e) => setEmail(e.target.value)} required name="crm-reset-email" autoComplete="off" />
          </div>
        </div>
        <button type="submit" disabled={submitting} className="btn-3d" data-testid="forgot-submit-button">
          {submitting ? "Sending…" : "Send 6-digit code"}
          {!submitting && <svg viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><line x1="5" y1="12" x2="19" y2="12" /><polyline points="12 5 19 12 12 19" /></svg>}
        </button>
      </form>
      <div className="switch-line"><Link href="/login">Back to login</Link></div>
    </RetailOSAuthShell>
  );
}

export default function ForgotPasswordPage() {
  return (
    <Suspense fallback={<div className="flex h-screen items-center justify-center">Loading…</div>}>
      <ForgotPasswordForm />
    </Suspense>
  );
}
