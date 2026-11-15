"use client";

import { useState, Suspense, useEffect } from "react";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { CheckCircle2, Mail } from "lucide-react";
import { useAuth } from "../../../lib/auth";

function VerifyEmailForm() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { verifyEmail, resendVerification } = useAuth();
  const emailParam = searchParams?.get("email") || "";
  const [email, setEmail] = useState(emailParam);
  const [otp, setOtp] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => { if (emailParam) setEmail(emailParam); }, [emailParam]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || otp.length !== 6) { toast.error("Enter email and 6-digit code"); return; }
    setSubmitting(true);
    try {
      await verifyEmail(email.trim().toLowerCase(), otp.trim());
      setDone(true);
      toast.success("Email verified — please log in");
    } catch (err: any) {
      toast.error(err?.response?.data?.detail || "Verification failed");
    } finally { setSubmitting(false); }
  };

  if (done) {
    return (
      <div className="min-h-screen flex items-center justify-center px-6 bg-[#f9f9ff]">
        <div className="w-full max-w-md bg-white rounded-lg border border-[#c3c6d6] shadow-card p-8 text-center">
          <div className="w-16 h-16 bg-emerald-100 rounded-full flex items-center justify-center mx-auto mb-4">
            <CheckCircle2 className="h-8 w-8 text-emerald-700" />
          </div>
          <h1 className="font-display text-2xl font-semibold text-ink">Email verified</h1>
          <p className="text-sm text-ink-muted mt-2">Your email is now verified. You can log in to continue.</p>
          <Button asChild className="mt-6 w-full bg-[#00328a] hover:bg-[#0047bb] h-10 text-white">
            <Link href="/login">Go to login</Link>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-6 bg-[#f9f9ff]">
      <div className="w-full max-w-md bg-white rounded-lg border border-[#c3c6d6] shadow-card p-8">
        <div className="text-center mb-8">
          <div className="w-16 h-16 bg-[#00328a]/10 rounded-full flex items-center justify-center mx-auto mb-4">
            <Mail className="h-8 w-8 text-[#00328a]" />
          </div>
          <h1 className="font-display text-2xl font-semibold text-ink">Verify your email</h1>
          <p className="text-sm text-ink-muted mt-2">Enter the 6-digit code we sent to your email. It expires in 10 minutes.</p>
        </div>
        <form onSubmit={onSubmit} className="space-y-5">
          <div>
            <Label className="text-xs uppercase tracking-wider text-ink-muted">Email</Label>
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required className="mt-2 bg-white border-[#c3c6d6] text-ink focus-visible:ring-[#00328a]" placeholder="you@company.com" />
          </div>
          <div>
            <Label className="text-xs uppercase tracking-wider text-ink-muted">6-digit code</Label>
            <Input inputMode="numeric" value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="000000" maxLength={6} required className="mt-2 tracking-[0.3em] text-center text-lg font-bold bg-white border-[#c3c6d6] text-ink focus-visible:ring-[#00328a]" />
          </div>
          <Button type="submit" disabled={submitting} className="w-full bg-[#00328a] hover:bg-[#0047bb] h-10 text-white">
            {submitting ? "Verifying…" : "Verify email"}
          </Button>
          <button type="button" onClick={async () => {
            if (!email.trim()) { toast.error("Enter email"); return; }
            setResending(true);
            try { await resendVerification(email.trim().toLowerCase()); toast.success("Code resent"); } catch (err: any) { toast.error(err?.response?.data?.detail || "Resend failed"); } finally { setResending(false); }
          }} disabled={resending} className="w-full text-sm text-[#00328a] hover:underline">{resending ? "Resending…" : "Resend code"}</button>
        </form>
        <div className="text-center mt-6">
          <Link href="/login" className="text-sm text-[#00328a] font-medium hover:underline">Back to login</Link>
        </div>
      </div>
    </div>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={<div className="flex h-screen items-center justify-center">Loading…</div>}>
      <VerifyEmailForm />
    </Suspense>
  );
}
