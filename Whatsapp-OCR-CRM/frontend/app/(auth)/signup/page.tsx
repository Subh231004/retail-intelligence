"use client";

import { useState, Suspense } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "../../../lib/auth";
import { toast } from "sonner";
import { RetailOSAuthShell } from "../_components/RetailOSAuthShell";

function SignupForm() {
  const { signup, verifyEmail, resendVerification } = useAuth();
  const router = useRouter();
  const [companyName, setCompanyName] = useState("");
  const [adminName, setAdminName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [phone, setPhone] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [accountCreated, setAccountCreated] = useState(false);
  const [createdEmail, setCreatedEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [resending, setResending] = useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!companyName.trim() || !adminName.trim() || !email.trim() || !password) {
      toast.error("Please fill in all required fields");
      return;
    }
    if (password.length < 8) {
      toast.error("Password must be at least 8 characters");
      return;
    }
    if (password !== confirmPassword) {
      toast.error("Passwords do not match");
      return;
    }
    if (!agreed) {
      toast.error("Please agree to the Terms of Service and Privacy Policy");
      return;
    }
    setSubmitting(true);
    try {
      const res = await signup({
        companyName: companyName.trim(),
        adminName: adminName.trim(),
        email: email.trim().toLowerCase(),
        password,
        phone: phone.trim() || undefined,
      });
      setCreatedEmail(res?.email || email.trim().toLowerCase());
      setAccountCreated(true);
      toast.success("Verification code sent to your email");
    } catch (err: any) {
      toast.error(err?.response?.data?.detail || "Signup failed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <RetailOSAuthShell>
      <div className="tabs">
        <button type="button" onClick={() => router.push("/login")}>Log in</button>
        <button className="active" type="button">Create account</button>
      </div>

      <h2>Create an account</h2>
      <p className="sub">Set up your workspace in under a minute.</p>

      <form onSubmit={onSubmit} autoComplete="off">
        <div className="field">
          <label>Business name</label>
          <input className="retail-input" value={companyName} onChange={(e) => setCompanyName(e.target.value)} required data-testid="signup-company-input" placeholder="Acme Corp" name="crm-signup-company" autoComplete="off" />
        </div>
        <div className="field">
          <label>Your name</label>
          <input className="retail-input" value={adminName} onChange={(e) => setAdminName(e.target.value)} required data-testid="signup-name-input" placeholder="Jane Cooper" name="crm-signup-name" autoComplete="off" />
        </div>
        <div className="field">
          <label>Email Address</label>
          <input className="retail-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="jane@acmecorp.com" required data-testid="signup-email-input" name="crm-signup-email" autoComplete="off" />
        </div>
        <div className="field">
          <label>Password</label>
          <div className="input-wrap">
            <input className="retail-input" type={showPassword ? "text" : "password"} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" required data-testid="signup-password-input" name="crm-signup-password" />
            <svg className="icon-right" onClick={() => setShowPassword((v) => !v)} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ cursor: "pointer" }}><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7Z" /><circle cx="12" cy="12" r="3" /></svg>
          </div>
          <div className="hint">Must be at least 8 characters.</div>
        </div>
        <div className="field">
          <label>Confirm password</label>
          <input className="retail-input" type={showPassword ? "text" : "password"} autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} required data-testid="signup-confirm-input" name="crm-signup-confirm" />
        </div>
        <div className="field">
          <label>Contact phone (optional)</label>
          <input className="retail-input" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="For onboarding outreach" name="crm-signup-phone" autoComplete="off" data-testid="signup-phone-input" />
        </div>
        <div className="checkbox-row">
          <input type="checkbox" id="terms" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} required data-testid="signup-terms-checkbox" />
          <label htmlFor="terms" style={{ fontWeight: 400, margin: 0 }}>I agree to the <Link href="/terms">Terms of Service</Link> and <Link href="/privacy">Privacy Policy</Link>.</label>
        </div>
        <button type="submit" disabled={submitting} className="btn-3d" data-testid="signup-submit-button">{submitting ? "Creating Account…" : "Create Account"}</button>
      </form>
      <div className="switch-line">Already have an account? <Link href="/login">Log in</Link></div>

      {accountCreated && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#141b2c]/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-md bg-white rounded-2xl shadow-xl p-8 text-center">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-green-100 mb-4">
              <svg className="h-9 w-9 text-green-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9 12l2 2 4-4" /><circle cx="12" cy="12" r="10" /></svg>
            </div>
            <h3 className="text-2xl font-semibold text-[#141b2c]">Verify your email</h3>
            <p className="mt-3 text-sm text-[#434653] leading-6">We sent a 6-digit code to <span className="font-semibold text-[#141b2c]">{createdEmail}</span>. It expires in 10 minutes. Enter it below to activate your account.</p>
            <div className="mt-6 space-y-3">
              <input value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="Enter 6-digit code" inputMode="numeric" maxLength={6} className="w-full h-12 text-center text-2xl tracking-[0.5em] font-bold border border-[#c3c6d6] rounded-lg focus:outline-none focus:border-[#3f7fd6] focus:ring-4 focus:ring-[#A7D8FF]/30" data-testid="signup-otp-input" />
              <button onClick={async () => { if (otp.length !== 6) { toast.error("Enter 6-digit code"); return; } setVerifying(true); try { await verifyEmail(createdEmail, otp); toast.success("Email verified — please log in"); router.replace("/login"); } catch (err: any) { toast.error(err?.response?.data?.detail || "Invalid code"); } finally { setVerifying(false); } }} disabled={verifying || otp.length !== 6} className="w-full h-10 inline-flex justify-center items-center gap-2 rounded-lg bg-[#3f7fd6] text-white text-sm font-medium hover:bg-[#2f5fa8] disabled:opacity-60" data-testid="signup-verify-button">{verifying ? "Verifying…" : "Verify & Continue"}</button>
              <button onClick={async () => { setResending(true); try { await resendVerification(createdEmail); toast.success("Code resent"); } catch (err: any) { toast.error(err?.response?.data?.detail || "Resend failed"); } finally { setResending(false); } }} disabled={resending} className="w-full h-10 inline-flex justify-center items-center gap-2 rounded-lg border border-[#c3c6d6] text-sm font-medium hover:bg-[#F3F6FB] disabled:opacity-60" data-testid="signup-resend-button">{resending ? "Resending…" : "Resend code"}</button>
              <button onClick={() => router.replace("/login")} className="w-full text-sm text-[#434653] hover:text-[#3a7fd6] underline">Skip to login</button>
            </div>
          </div>
        </div>
      )}
    </RetailOSAuthShell>
  );
}

export default function SignupPage() {
  return (
    <Suspense fallback={<div className="flex h-screen items-center justify-center">Loading…</div>}>
      <SignupForm />
    </Suspense>
  );
}
