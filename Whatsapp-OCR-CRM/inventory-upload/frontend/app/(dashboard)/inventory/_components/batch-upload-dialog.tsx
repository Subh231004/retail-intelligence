"use client";

import { useState, useRef } from "react";
import { useRouter } from "next/navigation";
import { api } from "../../../../lib/api";
import { Button } from "@/components/ui/button";
import { Upload, FileText, CheckCircle, AlertCircle, Loader2, X } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
  DialogClose,
} from "@/components/ui/dialog";
import { toast } from "sonner";

const ACCEPTED_TYPES = ".csv,.xlsx,.xls,.pdf,.jpg,.jpeg,.png,.webp";
// Limits must stay aligned with backend/src/config/upload-limits.ts.
const MAX_SIZE_MB = 10;
const MAX_FILES = 10;
const MAX_TOTAL_MB = 100; // 10 files x 10 MB
const ALLOWED_EXTS = [".csv", ".pdf", ".xls", ".xlsx", ".jpg", ".jpeg", ".png", ".webp"];
const ACCEPTED_HINT = ".csv, .pdf, .xls, .xlsx, .jpg, .jpeg, .png, .webp";

function getExt(name: string): string | null {
  const dot = name.lastIndexOf(".");
  if (dot < 1 || dot === name.length - 1) return null;
  return name.slice(dot).toLowerCase();
}

export default function BatchUploadButton({ onUploaded }: { onUploaded: () => void }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [uploading, setUploading] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const submitInFlightRef = useRef(false);

  const reset = () => {
    setFiles([]);
    setErrors([]);
    setUploading(false);
  };

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) reset();
  };

  const addFiles = (newFiles: FileList | File[]) => {
    const arr = Array.from(newFiles);
    const errs: string[] = [];
    const valid: File[] = [];

    for (const f of arr) {
      const ext = getExt(f.name);
      if (!ext) {
        errs.push(`"${f.name}" has no extension`);
        continue;
      }
      if (!ALLOWED_EXTS.includes(ext)) {
        errs.push(`"${f.name}": "${ext}" is not allowed`);
        continue;
      }
      if (f.size > MAX_SIZE_MB * 1024 * 1024) {
        errs.push(`"${f.name}": too large (${(f.size / 1024 / 1024).toFixed(1)} MB)`);
        continue;
      }
      valid.push(f);
    }

    setFiles((prev) => {
      const combined = [...prev, ...valid];
      if (combined.length > MAX_FILES) {
        errs.push(`Maximum ${MAX_FILES} files allowed`);
        return combined.slice(0, MAX_FILES);
      }
      const total = combined.reduce((s, f) => s + f.size, 0);
      if (total > MAX_TOTAL_MB * 1024 * 1024) {
        errs.push(`Total size cannot exceed ${MAX_TOTAL_MB} MB (${(total / 1024 / 1024).toFixed(1)} MB selected)`);
        // Drop the newly added files that pushed us over the total limit.
        return prev;
      }
      return combined;
    });

    if (errs.length > 0) setErrors(errs);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files) return;
    setErrors([]);
    addFiles(e.target.files);
    e.target.value = "";
  };

  const removeFile = (idx: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleUpload = async () => {
    if (files.length === 0) return;
    // Guard against double-submit: disable immediately and ignore re-entry
    // until this upload resolves.
    if (submitInFlightRef.current || uploading) return;
    submitInFlightRef.current = true;
    setUploading(true);
    setErrors([]);

    try {
      const formData = new FormData();
      for (const f of files) formData.append("files", f);

      // IMPORTANT: do NOT set Content-Type manually. For FormData the browser /
      // axios must generate the multipart boundary. A manually-set
      // "multipart/form-data" header strips the boundary, which makes multer on
      // the backend reject the whole request ("Multipart: Boundary not found").
      const r = await api.post("/inventory-batch/upload", formData, {
        timeout: 120000,
      });

      const data = r.data;
      toast.success(`Uploaded ${data.fileCount} file(s), extracted ${data.itemCount} item(s)`);
      onUploaded();

      // Auto-navigate to review screen
      setOpen(false);
      reset();
      router.push(`/inventory/uploads/${data.batchId}`);
    } catch (e: any) {
      const res = e?.response;
      const data = res?.data;
      const code = data?.code || "";
      const message = data?.error || e?.message || "Upload failed";
      const fileResults: Array<{ fileName: string; error?: string; status?: string }> =
        data?.files || [];

      const errs: string[] = [];
      // Backend can attach a readable recovery message.
      if (data?.recovery) errs.push(data.recovery);
      else errs.push(message);

      if (code) errs.push(`Error code: ${code}`);
      if (res?.status) errs.push(`HTTP ${res.status}`);

      // Surface every per-file result so one file's failure never hides another's,
      // and so a success is clearly distinguished from a failure.
      if (fileResults.length > 0) {
        for (const fr of fileResults) {
          if (fr.error) errs.push(`• ${fr.fileName}: ${fr.error}`);
          else errs.push(`• ${fr.fileName}: ok`);
        }
      }

      setErrors(errs);
      toast.error(errs[0] || message);
    } finally {
      submitInFlightRef.current = false;
      setUploading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          className="border-line text-ink"
          data-testid="batch-upload-button"
        >
          <Upload className="h-4 w-4 mr-1.5" /> Upload inventory
        </Button>
      </DialogTrigger>
      <DialogContent className="bg-surface border-line text-ink sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-display text-ink">Upload Inventory Files</DialogTitle>
        </DialogHeader>

        <div className="space-y-4 mt-2">
          <div
            onClick={() => inputRef.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              addFiles(e.dataTransfer.files);
            }}
            className="border-2 border-dashed border-line rounded-md p-8 text-center cursor-pointer hover:bg-canvas transition-colors"
            data-testid="batch-dropzone"
          >
            {uploading ? (
              <Loader2 className="h-8 w-8 mx-auto text-ink-muted animate-spin" />
            ) : (
              <Upload className="h-8 w-8 mx-auto text-ink-muted" />
            )}
            <div className="text-sm mt-2 font-medium text-ink">
              {uploading ? "Uploading & extracting..." : "Drop files or click to browse"}
            </div>
            <div className="text-xs text-ink-muted mt-1">
              {ACCEPTED_HINT} (max {MAX_SIZE_MB} MB each, up to {MAX_FILES} files)
            </div>
          </div>
          <input
            ref={inputRef}
            type="file"
            accept={ACCEPTED_TYPES}
            multiple
            className="hidden"
            onChange={handleFileChange}
            data-testid="batch-file-input"
          />

          {files.length > 0 && (
            <div className="space-y-1.5">
              {files.map((f, i) => (
                <div
                  key={i}
                  className="flex items-center gap-2 text-sm text-ink bg-canvas rounded-md px-3 py-2"
                  title={f.name}
                >
                  <FileText className="h-4 w-4 text-ink-muted shrink-0" />
                  <span className="flex-1 min-w-0 truncate">{f.name}</span>
                  <span className="text-ink-muted text-xs shrink-0">
                    {(f.size / 1024).toFixed(0)} KB
                  </span>
                  {!uploading && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        removeFile(i);
                      }}
                      className="text-ink-muted hover:text-red-500 shrink-0"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {errors.length > 0 && (
            <div className="space-y-1">
              {errors.map((err, i) => (
                <div
                  key={i}
                  className="flex items-center gap-2 text-sm text-red-600 bg-red-50 rounded-md px-3 py-2"
                >
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{err}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <DialogFooter className="mt-4">
          <DialogClose asChild>
            <Button variant="outline" className="border-line text-ink" disabled={uploading}>
              Cancel
            </Button>
          </DialogClose>
          <Button
            onClick={handleUpload}
            disabled={files.length === 0 || uploading}
            className="bg-brand hover:bg-brand-hover text-white"
            data-testid="batch-submit-button"
          >
            {uploading ? (
              <>
                <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> Extracting...
              </>
            ) : (
              <>
                <Upload className="h-4 w-4 mr-1.5" /> Upload & Review
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
