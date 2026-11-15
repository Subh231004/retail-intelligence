"use client";

import { Trash2 } from "lucide-react";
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

interface RemovePipelineDialogProps {
  customerId: string;
  customerName: string;
  onConfirm: (customerId: string) => void;
  className?: string;
}

export function RemovePipelineDialog({
  customerId,
  customerName,
  onConfirm,
  className,
}: RemovePipelineDialogProps) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <button
          type="button"
          className={className}
          title="Remove from pipeline"
          data-testid={`remove-pipeline-${customerId}`}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </AlertDialogTrigger>
      <AlertDialogContent className="bg-surface border-line text-ink">
        <AlertDialogHeader>
          <AlertDialogTitle className="font-display">Remove from pipeline?</AlertDialogTitle>
          <AlertDialogDescription className="text-ink-muted">
            Remove <span className="font-medium text-ink">{customerName}</span> from the pipeline? They
            will remain in inbox and enquiries.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="border-line text-ink">Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => onConfirm(customerId)}
            className="bg-red-600 hover:bg-red-700 text-white"
            data-testid={`remove-pipeline-confirm-${customerId}`}
          >
            Remove
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}