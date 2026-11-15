"use client";

import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { DND_SKIP_CONFIRM_KEY } from "../../../../lib/enquiry-pipeline-stages";

interface StageMoveConfirmDialogProps {
  open: boolean;
  customerName: string;
  fromStage: string;
  toStage: string;
  onCancel: () => void;
  onConfirm: () => void;
}

export function StageMoveConfirmDialog({
  open,
  customerName,
  fromStage,
  toStage,
  onCancel,
  onConfirm,
}: StageMoveConfirmDialogProps) {
  const [dontShowAgain, setDontShowAgain] = useState(false);

  const handleConfirm = () => {
    if (dontShowAgain && typeof window !== "undefined") {
      localStorage.setItem(DND_SKIP_CONFIRM_KEY, "1");
    }
    setDontShowAgain(false);
    onConfirm();
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setDontShowAgain(false);
      onCancel();
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md bg-surface border-line text-ink">
        <DialogHeader>
          <DialogTitle className="text-base">Move enquiry to {toStage}?</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm text-ink-muted">
          <p>
            <span className="font-medium text-ink">{customerName}</span>
            <span className="mx-1.5">·</span>
            {fromStage} → {toStage}
          </p>
          <div className="flex items-center gap-2 pt-1">
            <Checkbox
              id="enquiry-dnd-skip"
              checked={dontShowAgain}
              onCheckedChange={(v) => setDontShowAgain(v === true)}
            />
            <Label htmlFor="enquiry-dnd-skip" className="text-xs font-normal cursor-pointer">
              Don&apos;t show again
            </Label>
          </div>
        </div>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button type="button" variant="outline" className="border-line" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            type="button"
            className="bg-brand hover:bg-brand-hover text-white"
            onClick={handleConfirm}
            data-testid="confirm-stage-move"
          >
            Confirm
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function shouldSkipStageMoveConfirm(): boolean {
  if (typeof window === "undefined") return false;
  return localStorage.getItem(DND_SKIP_CONFIRM_KEY) === "1";
}
