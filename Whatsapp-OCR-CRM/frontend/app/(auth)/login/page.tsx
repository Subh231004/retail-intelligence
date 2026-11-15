"use client";

import { useState, Suspense } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth, billingPathForUser } from "../../../lib/auth";
import { useSubscription } from "../../../lib/subscription";
import { toast } from "sonner";
import { RetailOSAuthShell } from "../_components/RetailOSAuthShell";

function LoginForm() {
  const { login, verifyEmail, resendVerification } = useAuth();
  const { refresh: refreshSubscription } = useSubscription();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [showVerify, setShowVerify] = useState(false);
  const [verifyOtp, setVerifyOtp] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [resending, setResending] = useState(false);
  const [pendingEmail, setPendingEmail] = useState("");

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const loggedIn = await login(email, password);
      const billing = await refreshSubscription();
      toast.success("Welcome back");
      if (loggedIn.role === "SUPER_ADMIN") {
        router.replace("/super-admin");
      } else if (billing?.access?.level === "blocked") {
        toast.message("Subscription required", { description: billing.access.message || "Choose a plan to continue." });
        router.replace("/crm");
      } else {
        const from = searchParams?.get("from");
        const dest =
          from && from !== "/login" && !from.startsWith("/super-admin")
            ? from
            : billingPathForUser({ ...loggedIn, subscriptionAccess: billing?.access ?? loggedIn.subscriptionAccess });
        router.replace(dest);
      }
    } catch (err: any) {
      const data = err?.response?.data;
      if (data?.code === "EMAIL_NOT_VERIFIED") {
        setPendingEmail(data.email || email);
        setShowVerify(true);
        toast.error("Please verify your email — code sent");
      } else {
        toast.error(data?.detail || "Login failed");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <RetailOSAuthShell>
      <div className="tabs">
        <button className="active" type="button">Log in</button>
        <button type="button" onClick={() => router.push("/signup")}>Create account</button>
      </div>

      <h2>Welcome back</h2>
      <p className="sub">Log in to manage your enquiries and leads.</p>

      <form onSubmit={onSubmit} autoComplete="off">
        <div className="field">
          <label>Email Address</label>
          <div className="input-wrap has-icon">
            <svg className="icon-left" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></svg>
            <input className="retail-input" data-testid="login-email-input" placeholder="name@company.com" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} required name="crm-login-email" />
          </div>
        </div>
        <div className="field">
          <div className="row-between">
            <label>Password</label>
            <Link className="forgot" href="/forgot-password">Forgot Password?</Link>
          </div>
          <div className="input-wrap has-icon">
            <svg className="icon-left" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="4" y="10" width="16" height="10" rx="2" /><path d="M8 10V7a4 4 0 018 0v3" /></svg>
            <input className="retail-input" data-testid="login-password-input" placeholder="••••••••" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required name="crm-login-password" />
          </div>
        </div>
        <button type="submit" disabled={submitting} data-testid="login-submit-button" className="btn-3d">
          {submitting ? "Signing in…" : "Login"}
          <svg viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><line x1="5" y1="12" x2="19" y2="12" /><polyline points="12 5 19 12 12 19" /></svg>
        </button>
      </form>
      <div className="switch-line">Don&apos;t have an account? <Link href="/signup">Sign up</Link></div>

      {showVerify && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#141b2c]/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-md bg-white rounded-2xl shadow-xl p-8 text-center">
            <h3 className="text-xl font-semibold text-[#141b2c]">Verify your email</h3>
            <p className="mt-2 text-sm text-[#434653]">We sent a 6-digit code to <span className="font-semibold">{pendingEmail}</span>. Expires in 10 min.</p>
            <input value={verifyOtp} onChange={(e) => setVerifyOtp(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="000000" inputMode="numeric" maxLength={6} className="mt-6 w-full h-12 text-center text-2xl tracking-[0.5em] font-bold border border-[#c3c6d6] rounded-lg focus:outline-none focus:border-[#6fb3f2] focus:ring-4 focus:ring-[#A7D8FF]/30" />
            <div className="mt-4 space-y-2">
              <button onClick={async () => { if (verifyOtp.length !== 6) { toast.error("Enter 6-digit code"); return; } setVerifying(true); try { await verifyEmail(pendingEmail, verifyOtp); toast.success("Verified — please log in"); setShowVerify(false); setVerifyOtp(""); } catch (err: any) { toast.error(err?.response?.data?.detail || "Invalid code"); } finally { setVerifying(false); } }} disabled={verifying || verifyOtp.length !== 6} className="w-full h-10 rounded-lg bg-[#3f7fd6] text-white text-sm font-medium hover:bg-[#2f5fa8] disabled:opacity-60">{verifying ? "Verifying…" : "Verify"}</button>
              <button onClick={async () => { setResending(true); try { await resendVerification(pendingEmail); toast.success("Code resent"); } catch (err: any) { toast.error(err?.response?.data?.detail || "Resend failed"); } finally { setResending(false); } }} disabled={resending} className="w-full h-10 rounded-lg border border-[#c3c6d6] text-sm font-medium hover:bg-[#F3F6FB] disabled:opacity-60">{resending ? "Resending…" : "Resend code"}</button>
              <button onClick={() => setShowVerify(false)} className="w-full text-sm text-[#434653] underline">Close</button>
            </div>
          </div>
        </div>
      )}
    </RetailOSAuthShell>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="flex h-screen items-center justify-center">Loading…</div>}>
      <LoginForm />
    </Suspense>
  );
}
