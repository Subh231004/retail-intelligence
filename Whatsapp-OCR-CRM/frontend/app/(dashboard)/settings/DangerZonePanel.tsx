"use client";

import { useState } from "react";
import { api } from "../../../lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import { AlertTriangle, Trash2 } from "lucide-react";

export function DangerZonePanel() {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [otpOpen, setOtpOpen] = useState(false);
  const [otp, setOtp] = useState("");
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);

  const requestOtp = async () => {
    setSending(true);
    try {
      const r = await api.post("/settings/account/delete-request");
      setSentTo(r.data.message || "your email");
      toast.success(r.data.message || "OTP sent to your email");
      setConfirmOpen(false);
      setOtp("");
      setOtpOpen(true);
    } catch (e: any) {
      toast.error(e?.response?.data?.detail || "Failed to send OTP");
    } finally {
      setSending(false);
    }
  };

  const verifyAndDelete = async () => {
    const clean = otp.trim();
    if (clean.length !== 6) {
      toast.error("Enter 6-digit OTP");
      return;
    }
    setVerifying(true);
    try {
      await api.post("/settings/account/delete-verify", { otp: clean });
      toast.success("Account deleted");
      setOtpOpen(false);
      // Clear auth and redirect to login — tenant is gone, session revoked via tokenVersion
      try {
        localStorage.removeItem("accessToken");
      } catch {}
      window.location.href = "/login";
    } catch (e: any) {
      const code = e?.response?.data?.code;
      const detail = e?.response?.data?.detail || "Verification failed";
      if (code === "OTP_EXPIRED" || code === "OTP_NOT_FOUND") toast.error(detail);
      else if (code === "OTP_ATTEMPTS_EXCEEDED") toast.error(detail);
      else toast.error(detail);
    } finally {
      setVerifying(false);
    }
  };

  const resend = async () => {
    setSending(true);
    try {
      const r = await api.post("/settings/account/delete-request");
      toast.success(r.data.message || "OTP resent");
      setSentTo(r.data.message || sentTo);
    } catch (e: any) {
      toast.error(e?.response?.data?.detail || "Failed to resend OTP");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-6 max-w-2xl">
      <div className="rounded-lg border border-red-200 bg-red-50 p-5 space-y-4">
        <div>
          <h2 className="text-sm font-medium text-red-900 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4" /> Danger Zone
          </h2>
          <p className="text-xs text-red-800 mt-1">
            Permanently delete your account, customers, enquiries, inventory, quotations and stored files. This cannot be undone — even with an active subscription. All stored files will be removed and your subscription will be cancelled.
          </p>
        </div>

        <div className="rounded-md border border-red-200 bg-white p-4 space-y-2">
          <h3 className="text-sm font-medium text-ink">Delete Account</h3>
          <p className="text-xs text-ink-muted">
            Requires OTP verification sent to the admin email on file.
          </p>
          <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
            <AlertDialogTrigger asChild>
              <Button variant="outline" className="border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700" data-testid="delete-account-button">
                <Trash2 className="h-4 w-4 mr-1.5" /> Delete Account
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent className="bg-surface border-line text-ink">
              <AlertDialogHeader>
                <AlertDialogTitle className="flex items-center gap-2 text-red-700">
                  <AlertTriangle className="h-5 w-5 text-red-500" /> Delete account? This cannot be undone.
                </AlertDialogTitle>
                <AlertDialogDescription className="text-ink-muted">
                  This will permanently delete your account and all associated data including customers, conversations, enquiries, inventory, quotations and stored files. This action cannot be undone and your subscription will be cancelled.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel className="border-line">Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={() => void requestOtp()} disabled={sending} className="bg-red-600 hover:bg-red-700 text-white">
                  {sending ? "Sending OTP…" : "Send OTP to my email"}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>

        <p className="text-[11px] text-red-700/80">
          Only admins of this workspace can delete the account. A verification code will be sent to your registered admin email address.
        </p>
      </div>

      <Dialog open={otpOpen} onOpenChange={setOtpOpen}>
        <DialogContent className="bg-surface border-line text-ink">
          <DialogHeader>
            <DialogTitle className="text-ink flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-red-500" /> Confirm deletion
            </DialogTitle>
            <DialogDescription className="text-ink-muted">
              {sentTo ? sentTo : "OTP sent to your ADMIN email."} Enter the 6-digit code. Expires in 10 minutes. {`Attempts max 3.`}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label className="text-xs uppercase tracking-wider text-ink-muted">6-digit OTP</Label>
              <Input
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
                placeholder="123456"
                className="mt-1.5 border-line text-ink text-center text-xl tracking-[0.3em]"
                maxLength={6}
                data-testid="delete-otp-input"
              />
            </div>
            <div className="flex items-center justify-between">
              <Button variant="outline" size="sm" onClick={() => void resend()} disabled={sending} className="border-line text-ink">
                {sending ? "Sending…" : "Resend OTP"}
              </Button>
              <span className="text-xs text-ink-muted">Check spam if not received.</span>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOtpOpen(false)} className="border-line">
              Cancel
            </Button>
            <Button onClick={() => void verifyAndDelete()} disabled={verifying || otp.trim().length !== 6} className="bg-red-600 hover:bg-red-700 text-white" data-testid="confirm-delete-button">
              {verifying ? "Deleting…" : "Verify & Delete Account"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
