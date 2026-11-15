"use client";

import { useState, Suspense, useEffect } from "react";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import { toast } from "sonner";
import { useAuth } from "../../../lib/auth";
import { RetailOSAuthShell } from "../_components/RetailOSAuthShell";

function ResetPasswordForm() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { resetPassword, forgotPassword } = useAuth();
  const emailParam = searchParams?.get("email") || "";
  const [email, setEmail] = useState(emailParam);
  const [otp, setOtp] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (emailParam) setEmail(emailParam);
  }, [emailParam]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) { toast.error("Enter email"); return; }
    if (otp.length !== 6) { toast.error("Enter 6-digit code"); return; }
    if (password.length < 8) { toast.error("Password must be at least 8 characters"); return; }
    if (password !== confirmPassword) { toast.error("Passwords do not match"); return; }
    setSubmitting(true);
    try {
      await resetPassword(email.trim().toLowerCase(), otp.trim(), password);
      setDone(true);
      toast.success("Password reset — please log in");
    } catch (err: any) {
      toast.error(err?.response?.data?.detail || "Reset failed");
    } finally { setSubmitting(false); }
  };

  if (done) {
    return (
      <RetailOSAuthShell>
        <div style={{ textAlign: "center" }}>
          <div style={{ width: 64, height: 64, background: "#dcfce7", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 16px" }}>
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#16a34a" strokeWidth="2"><path d="M9 12l2 2 4-4" /><circle cx="12" cy="12" r="10" /></svg>
          </div>
          <h2>Password updated</h2>
          <p className="sub">Your password has been reset. You can now sign in with your new password.</p>
          <Link href="/login" className="btn-3d" style={{ textDecoration: "none" }} data-testid="reset-done-login">Back to login</Link>
        </div>
      </RetailOSAuthShell>
    );
  }

  return (
    <RetailOSAuthShell>
      <h2>Set a new password</h2>
      <p className="sub">We sent a 6-digit code to your email. Enter it below with your new password (expires in 10 min).</p>
      <form onSubmit={onSubmit} autoComplete="off">
        <div className="field">
          <label>Email</label>
          <input className="retail-input" data-testid="reset-email-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required placeholder="you@company.com" name="crm-reset-email" autoComplete="off" />
        </div>
        <div className="field">
          <label>6-digit code</label>
          <input className="retail-input" data-testid="reset-otp-input" inputMode="numeric" value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="000000" maxLength={6} required style={{ letterSpacing: "0.3em", textAlign: "center", fontWeight: 700, fontSize: "18px" }} />
          <button type="button" onClick={async () => { if (!email.trim()) { toast.error("Enter email first"); return; } setResending(true); try { await forgotPassword(email.trim().toLowerCase()); toast.success("Code resent"); } catch (err: any) { toast.error(err?.response?.data?.detail || "Resend failed"); } finally { setResending(false); } }} disabled={resending} className="forgot" style={{ marginTop: 6, background: "none", border: "none", cursor: "pointer", padding: 0 }} data-testid="reset-resend-button">{resending ? "Resending…" : "Resend code"}</button>
        </div>
        <div className="field">
          <label>New password</label>
          <div className="input-wrap">
            <input className="retail-input" data-testid="reset-password-input" type={showPassword ? "text" : "password"} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            <svg className="icon-right" onClick={() => setShowPassword((v) => !v)} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ cursor: "pointer" }}><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7Z" /><circle cx="12" cy="12" r="3" /></svg>
          </div>
          <div className="hint">Must be at least 8 characters.</div>
        </div>
        <div className="field">
          <label>Confirm new password</label>
          <input className="retail-input" data-testid="reset-confirm-input" type={showPassword ? "text" : "password"} autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} required />
        </div>
        <button type="submit" disabled={submitting} className="btn-3d" data-testid="reset-submit-button">{submitting ? "Updating…" : "Update password"}</button>
      </form>
      <div className="switch-line"><Link href="/login">Back to login</Link></div>
    </RetailOSAuthShell>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<div className="flex h-screen items-center justify-center">Loading…</div>}>
      <ResetPasswordForm />
    </Suspense>
  );
}
