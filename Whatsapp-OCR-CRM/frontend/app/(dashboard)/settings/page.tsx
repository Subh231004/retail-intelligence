"use client";

import { useEffect, useRef, useState, Suspense } from "react";
import { api } from "../../../lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { formatDate } from "../../../lib/format";
import { useBranding } from "../../../lib/branding-context";
import { Plus, Trash2, Upload } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { SubscriptionSettingsPanel } from "./SubscriptionSettingsPanel";
import { DangerZonePanel } from "./DangerZonePanel";

interface UserItem {
  id: string;
  name: string;
  email: string;
  role: "ADMIN" | "STAFF";
  createdAt: string;
  isActive: boolean;
}

interface CompanySettings {
  companyName?: string | null;
  companyAddress?: string | null;
  companyPhone?: string | null;
  companyGstin?: string | null;
  bankName?: string | null;
  accountName?: string | null;
  accountNumber?: string | null;
  ifsc?: string | null;
  branch?: string | null;
  upiId?: string | null;
  qrUrl?: string | null;
  manageStock?: boolean;
  primaryColor?: string | null;
  secondaryColor?: string | null;
  headerStyle?: string | null;
  tableStyle?: string | null;
  fontFamily?: string | null;
  footerText?: string | null;
  signatureName?: string | null;
  signatureDesignation?: string | null;
  signatureImageUrl?: string | null;
  documentNumberFormat?: string | null;
  pageSize?: string | null;
  pageOrientation?: string | null;
  colorPreset?: string | null;
  densityMode?: string | null;
  sidebarDefault?: string | null;
  borderRadius?: string | null;
  language?: string | null;
  currencyFormat?: string | null;
  dateFormat?: string | null;
  numberFormat?: string | null;
  updatedAt?: string;
}

interface BrandLogoItem {
  id: string;
  name: string | null;
  url: string | null;
}

export default function SettingsPage() {
  return (
    <Suspense fallback={<div className="p-8 text-ink-muted">Loading…</div>}>
      <SettingsPageInner />
    </Suspense>
  );
}

function SettingsPageInner() {
  const searchParams = useSearchParams();
  const initialTab = searchParams?.get("tab") || "general";
  const { refreshBranding } = useBranding();
  const [users, setUsers] = useState<UserItem[]>([]);
  const [company, setCompany] = useState<CompanySettings>({});
  const [brandLogos, setBrandLogos] = useState<BrandLogoItem[]>([]);
  const [companyName, setCompanyName] = useState("");
  const [companyAddress, setCompanyAddress] = useState("");
  const [companyPhone, setCompanyPhone] = useState("");
  const [companyGstin, setCompanyGstin] = useState("");
  const [bankName, setBankName] = useState("");
  const [accountName, setAccountName] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [ifsc, setIfsc] = useState("");
  const [branch, setBranch] = useState("");
  const [upiId, setUpiId] = useState("");
  const [manageStock, setManageStock] = useState(false);
  const [primaryColor, setPrimaryColor] = useState("#7F1D1D");
  const [secondaryColor, setSecondaryColor] = useState("#991B1B");
  const [headerStyle, setHeaderStyle] = useState("classic");
  const [tableStyle, setTableStyle] = useState("bordered");
  const [fontFamily, setFontFamily] = useState("Helvetica");
  const [footerText, setFooterText] = useState("");
  const [signatureName, setSignatureName] = useState("");
  const [signatureDesignation, setSignatureDesignation] = useState("");
  const [signatureImageUrl, setSignatureImageUrl] = useState<string | null>(null);
  const [documentNumberFormat, setDocumentNumberFormat] = useState("QT-{YYYY}-{MM}-{SEQ5}");
  const [pageSize, setPageSize] = useState("A4");
  const [pageOrientation, setPageOrientation] = useState("portrait");
  const [colorPreset, setColorPreset] = useState("professional");
  const [densityMode, setDensityMode] = useState("comfortable");
  const [sidebarDefault, setSidebarDefault] = useState("expanded");
  const [borderRadius, setBorderRadius] = useState("medium");
  const [language, setLanguage] = useState("en");
  const [currencyFormat, setCurrencyFormat] = useState("INR");
  const [dateFormat, setDateFormat] = useState("DD/MM/YYYY");
  const [numberFormat, setNumberFormat] = useState("indian");
  const [uploadingSignature, setUploadingSignature] = useState(false);
  const [savingCompany, setSavingCompany] = useState(false);
  const [uploadingQr, setUploadingQr] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  // Helpers for Live preview — reflect unsaved localization selections immediately
  const formatCurrencyPreview = (n: number) => {
    const curr = (currencyFormat || "INR").toUpperCase();
    const locale = numberFormat === "international" ? "en-US" : "en-IN";
    const currency = curr === "USD" ? "USD" : "INR";
    try {
      return new Intl.NumberFormat(locale, { style: "currency", currency, maximumFractionDigits: 2, minimumFractionDigits: 2 }).format(Number(n || 0));
    } catch {
      return `${currency === "USD" ? "$" : "₹"}${Number(n || 0).toFixed(2)}`;
    }
  };
  const formatDatePreview = (d: Date) => {
    const df = dateFormat || "DD/MM/YYYY";
    const day = String(d.getDate()).padStart(2, "0");
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const year = d.getFullYear();
    if (df === "MM/DD/YYYY") return `${month}/${day}/${year}`;
    if (df === "YYYY-MM-DD") return `${year}-${month}-${day}`;
    return `${day}/${month}/${year}`;
  };
  const qrInputRef = useRef<HTMLInputElement>(null);
  const logoInputRef = useRef<HTMLInputElement>(null);
  const signatureInputRef = useRef<HTMLInputElement>(null);

  const loadUsers = async () => {
    try {
      const r = await api.get("/users");
      setUsers(r.data.items || []);
      setIsAdmin(true);
    } catch (e: any) {
      if (e?.response?.status === 403) {
        setIsAdmin(false);
      }
    }
  };

  const loadCompany = async () => {
    try {
      const r = await api.get("/settings/company");
      setCompany(r.data);
      setCompanyName(r.data.companyName || "");
      setCompanyAddress(r.data.companyAddress || "");
      setCompanyPhone(r.data.companyPhone || "");
      setCompanyGstin(r.data.companyGstin || "");
      setBankName(r.data.bankName || "");
      setAccountName(r.data.accountName || "");
      setAccountNumber(r.data.accountNumber || "");
      setIfsc(r.data.ifsc || "");
      setBranch(r.data.branch || "");
      setUpiId(r.data.upiId || "");
      setManageStock(Boolean(r.data.manageStock));
      setPrimaryColor(r.data.primaryColor || "#7F1D1D");
      setSecondaryColor(r.data.secondaryColor || "#991B1B");
      setHeaderStyle(r.data.headerStyle || "classic");
      setTableStyle(r.data.tableStyle || "bordered");
      setFontFamily(r.data.fontFamily || "Helvetica");
      setFooterText(r.data.footerText || "");
      setSignatureName(r.data.signatureName || "");
      setSignatureDesignation(r.data.signatureDesignation || "");
      setSignatureImageUrl(r.data.signatureImageUrl || null);
      setDocumentNumberFormat(r.data.documentNumberFormat || "QT-{YYYY}-{MM}-{SEQ5}");
      setPageSize(r.data.pageSize || "A4");
      setPageOrientation(r.data.pageOrientation || "portrait");
      setColorPreset(r.data.colorPreset || "professional");
      setDensityMode(r.data.densityMode || "comfortable");
      setSidebarDefault(r.data.sidebarDefault || "expanded");
      setBorderRadius(r.data.borderRadius || "medium");
      setLanguage(r.data.language || "en");
      setCurrencyFormat(r.data.currencyFormat || "INR");
      setDateFormat(r.data.dateFormat || "DD/MM/YYYY");
      setNumberFormat(r.data.numberFormat || "indian");
    } catch {
      // Settings readable by all authenticated users
    }
  };

  const loadBrandLogos = async () => {
    try {
      const r = await api.get("/settings/brand-logos");
      setBrandLogos(r.data.items || []);
    } catch {
      // optional
    }
  };

  useEffect(() => {
    loadUsers();
    loadCompany();
    loadBrandLogos();
  }, []);

  const toggleActive = async (u: UserItem) => {
    try {
      await api.put(`/users/${u.id}`, { isActive: !u.isActive });
      await loadUsers();
    } catch {
      toast.error("Update failed");
    }
  };

  const saveCompany = async () => {
    setSavingCompany(true);
    try {
      const r = await api.put("/settings/company", {
        companyName,
        companyAddress,
        companyPhone,
        companyGstin,
        bankName,
        accountName,
        accountNumber,
        ifsc,
        branch,
        upiId,
        manageStock,
        primaryColor,
        secondaryColor,
        headerStyle,
        tableStyle,
        fontFamily,
        footerText,
        signatureName,
        signatureDesignation,
        documentNumberFormat,
        pageSize,
        pageOrientation,
        colorPreset,
        densityMode,
        sidebarDefault,
        borderRadius,
        language,
        currencyFormat,
        dateFormat,
        numberFormat,
      });
      setCompany(r.data);
      setManageStock(Boolean(r.data.manageStock));
      setPrimaryColor(r.data.primaryColor || "#7F1D1D");
      setSecondaryColor(r.data.secondaryColor || "#991B1B");
      setHeaderStyle(r.data.headerStyle || "classic");
      setTableStyle(r.data.tableStyle || "bordered");
      setFontFamily(r.data.fontFamily || "Helvetica");
      setFooterText(r.data.footerText || "");
      setSignatureName(r.data.signatureName || "");
      setSignatureDesignation(r.data.signatureDesignation || "");
      setSignatureImageUrl(r.data.signatureImageUrl || null);
      setDocumentNumberFormat(r.data.documentNumberFormat || "QT-{YYYY}-{MM}-{SEQ5}");
      setPageSize(r.data.pageSize || "A4");
      setPageOrientation(r.data.pageOrientation || "portrait");
      setColorPreset(r.data.colorPreset || "professional");
      setDensityMode(r.data.densityMode || "comfortable");
      setSidebarDefault(r.data.sidebarDefault || "expanded");
      setBorderRadius(r.data.borderRadius || "medium");
      setLanguage(r.data.language || "en");
      setCurrencyFormat(r.data.currencyFormat || "INR");
      setDateFormat(r.data.dateFormat || "DD/MM/YYYY");
      setNumberFormat(r.data.numberFormat || "indian");
      void refreshBranding();
      toast.success("Settings saved");
    } catch (e: any) {
      toast.error(e?.response?.data?.detail || "Failed to save settings");
    } finally {
      setSavingCompany(false);
    }
  };

  const uploadQr = async (file: File) => {
    setUploadingQr(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const r = await api.post("/settings/company/qr", form, {
        headers: { "Content-Type": "multipart/form-data" },
      });
      setCompany((prev) => ({ ...prev, qrUrl: r.data.qrUrl }));
      toast.success("Payment QR uploaded");
    } catch (e: any) {
      toast.error(e?.response?.data?.detail || "QR upload failed");
    } finally {
      setUploadingQr(false);
    }
  };

  const uploadSignature = async (file: File) => {
    setUploadingSignature(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const r = await api.post("/settings/company/signature", form, {
        headers: { "Content-Type": "multipart/form-data" },
      });
      setSignatureImageUrl(r.data.signatureImageUrl || null);
      toast.success("Signature uploaded");
      await loadCompany();
    } catch (e: any) {
      toast.error(e?.response?.data?.detail || "Signature upload failed");
    } finally {
      setUploadingSignature(false);
    }
  };

  const uploadBrandLogo = async (file: File) => {
    setUploadingLogo(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const r = await api.post("/settings/brand-logos", form, {
        headers: { "Content-Type": "multipart/form-data" },
      });
      setBrandLogos((prev) => [...prev, r.data.item]);
      toast.success("Brand logo added");
    } catch (e: any) {
      toast.error(e?.response?.data?.detail || "Logo upload failed");
    } finally {
      setUploadingLogo(false);
    }
  };

  const deleteBrandLogo = async (id: string) => {
    try {
      await api.delete(`/settings/brand-logos/${id}`);
      setBrandLogos((prev) => prev.filter((l) => l.id !== id));
      toast.success("Brand logo removed");
    } catch (e: any) {
      toast.error(e?.response?.data?.detail || "Failed to remove logo");
    }
  };

  return (
    <div className="p-8 lg:p-12 max-w-5xl text-ink space-y-8">
      <div>
        <div className="text-xs uppercase tracking-wider text-ink-muted">Settings</div>
        <h1 className="font-display text-3xl font-semibold mt-1 text-ink font-medium">Admin settings</h1>
        <p className="text-sm text-ink-muted mt-2">
          Manage company details, payment info, brand logos, and users.
        </p>
      </div>

      <Tabs defaultValue={initialTab} className="space-y-6">
        <TabsList className="bg-canvas border border-line flex-wrap h-auto">
          <TabsTrigger value="general" className="data-[state=active]:bg-surface data-[state=active]:text-ink">
            General
          </TabsTrigger>
          <TabsTrigger value="documents" className="data-[state=active]:bg-surface data-[state=active]:text-ink">
            Documents
          </TabsTrigger>
          <TabsTrigger value="appearance" className="data-[state=active]:bg-surface data-[state=active]:text-ink">
            Appearance
          </TabsTrigger>
          <TabsTrigger value="payment" className="data-[state=active]:bg-surface data-[state=active]:text-ink">
            Payment
          </TabsTrigger>
          <TabsTrigger value="subscription" className="data-[state=active]:bg-surface data-[state=active]:text-ink">
            Subscription
          </TabsTrigger>
          <TabsTrigger value="users" className="data-[state=active]:bg-surface data-[state=active]:text-ink">
            User management
          </TabsTrigger>
          {isAdmin && (
            <TabsTrigger value="danger" className="data-[state=active]:bg-red-50 data-[state=active]:text-red-700 text-red-600">
              Danger Zone
            </TabsTrigger>
          )}
        </TabsList>

        <TabsContent value="general" className="space-y-6">
          <div className="rounded-lg border border-line bg-surface shadow-card p-5 space-y-4">
            <div>
              <h2 className="text-sm font-medium text-ink">Company details</h2>
              <p className="text-xs text-ink-muted mt-1">
                Shown in the top-right of quotation PDFs.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">Company name</Label>
                <Input
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  className="mt-1.5 border-line text-ink"
                  disabled={!isAdmin}
                />
              </div>
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">Contact number</Label>
                <Input
                  value={companyPhone}
                  onChange={(e) => setCompanyPhone(e.target.value)}
                  className="mt-1.5 border-line text-ink"
                  disabled={!isAdmin}
                />
              </div>
              <div className="md:col-span-2">
                <Label className="text-xs uppercase tracking-wider text-ink-muted">Address</Label>
                <Input
                  value={companyAddress}
                  onChange={(e) => setCompanyAddress(e.target.value)}
                  placeholder="Street, city, state, PIN"
                  className="mt-1.5 border-line text-ink"
                  disabled={!isAdmin}
                />
              </div>
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">GSTIN</Label>
                <Input
                  value={companyGstin}
                  onChange={(e) => setCompanyGstin(e.target.value)}
                  className="mt-1.5 border-line text-ink"
                  disabled={!isAdmin}
                />
              </div>
            </div>

            {isAdmin && (
              <Button onClick={saveCompany} disabled={savingCompany} className="bg-brand hover:bg-brand-hover text-white">
                {savingCompany ? "Saving…" : "Save company details"}
              </Button>
            )}
          </div>

          <div className="rounded-lg border border-line bg-surface shadow-card p-5 space-y-4">
            <div>
              <h2 className="text-sm font-medium text-ink">Stock management</h2>
              <p className="text-xs text-ink-muted mt-1">
                When enabled, inventory shows Total in, Reserved, and Total out. Sending a quotation reserves line-item quantities.
              </p>
            </div>
            <div className="flex items-center justify-between gap-4">
              <Label htmlFor="manage-stock" className="text-sm text-ink">
                Manage stock
              </Label>
              <Switch
                id="manage-stock"
                checked={manageStock}
                onCheckedChange={setManageStock}
                disabled={!isAdmin}
                data-testid="manage-stock-switch"
              />
            </div>
            {isAdmin && (
              <Button onClick={saveCompany} disabled={savingCompany} className="bg-brand hover:bg-brand-hover text-white">
                {savingCompany ? "Saving…" : "Save stock setting"}
              </Button>
            )}
          </div>
        </TabsContent>

        <TabsContent value="documents" className="space-y-6">
          <div className="rounded-lg border border-line bg-surface shadow-card p-5 space-y-4">
            <div>
              <h2 className="text-sm font-medium text-ink">Document brand colors</h2>
              <p className="text-xs text-ink-muted mt-1">
                Used for quotation PDFs, catalogs and table headers. Choose your company primary and secondary colors for documents.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">Primary color</Label>
                <div className="flex items-center gap-2 mt-1.5">
                  <input
                    type="color"
                    value={primaryColor}
                    onChange={(e) => setPrimaryColor(e.target.value)}
                    className="h-9 w-14 rounded border border-line bg-surface p-1"
                    disabled={!isAdmin}
                  />
                  <Input
                    value={primaryColor}
                    onChange={(e) => setPrimaryColor(e.target.value)}
                    placeholder="#7F1D1D"
                    className="flex-1 border-line text-ink font-mono text-sm"
                    disabled={!isAdmin}
                  />
                </div>
              </div>
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">Secondary color</Label>
                <div className="flex items-center gap-2 mt-1.5">
                  <input
                    type="color"
                    value={secondaryColor}
                    onChange={(e) => setSecondaryColor(e.target.value)}
                    className="h-9 w-14 rounded border border-line bg-surface p-1"
                    disabled={!isAdmin}
                  />
                  <Input
                    value={secondaryColor}
                    onChange={(e) => setSecondaryColor(e.target.value)}
                    placeholder="#991B1B"
                    className="flex-1 border-line text-ink font-mono text-sm"
                    disabled={!isAdmin}
                  />
                </div>
              </div>
            </div>
            {isAdmin && (
              <Button onClick={saveCompany} disabled={savingCompany} className="bg-brand hover:bg-brand-hover text-white">
                {savingCompany ? "Saving…" : "Save document colors"}
              </Button>
            )}
          </div>

          <div className="rounded-lg border border-line bg-surface shadow-card p-5 space-y-4">
            <div>
              <h2 className="text-sm font-medium text-ink">Brand logos</h2>
              <p className="text-xs text-ink-muted mt-1">
                Logos appear in a single row on quotation PDFs. Uploaded here for documents only — dashboard shows fixed product logo.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {brandLogos.map((logo) => (
                <div key={logo.id} className="relative group">
                  {logo.url ? (
                    <img
                      src={logo.url}
                      alt={logo.name || "Brand logo"}
                      className="h-12 w-auto max-w-[96px] rounded border border-line object-contain bg-white p-1"
                    />
                  ) : (
                    <div className="h-12 w-20 rounded border border-dashed border-line bg-canvas" />
                  )}
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => deleteBrandLogo(logo.id)}
                      className="absolute -top-2 -right-2 rounded-full bg-red-600 text-white p-0.5 opacity-0 group-hover:opacity-100 transition-opacity"
                      title="Remove logo"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
              ))}
              {brandLogos.length === 0 && (
                <div className="text-sm text-ink-muted">No brand logos added yet.</div>
              )}
            </div>

            {isAdmin && (
              <>
                <input
                  ref={logoInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/jpg,image/webp,image/svg+xml"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) uploadBrandLogo(file);
                    e.target.value = "";
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  className="border-line text-ink"
                  onClick={() => logoInputRef.current?.click()}
                  disabled={uploadingLogo}
                >
                  <Upload className="h-4 w-4 mr-1.5" />
                  {uploadingLogo ? "Uploading…" : "Add brand logo"}
                </Button>
              </>
            )}
          </div>

          <div className="rounded-lg border border-line bg-surface shadow-card p-5 space-y-4">
            <div>
              <h2 className="text-sm font-medium text-ink">Document appearance</h2>
              <p className="text-xs text-ink-muted mt-1">Controls quotation and catalog PDFs.</p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">Header style</Label>
                <Select value={headerStyle} onValueChange={setHeaderStyle} disabled={!isAdmin}>
                  <SelectTrigger className="mt-1.5 border-line text-ink"><SelectValue /></SelectTrigger>
                  <SelectContent className="bg-surface border-line text-ink">
                    <SelectItem value="classic">Classic</SelectItem>
                    <SelectItem value="minimal">Minimal</SelectItem>
                    <SelectItem value="modern">Modern</SelectItem>
                    <SelectItem value="boxed">Boxed</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">Table style</Label>
                <Select value={tableStyle} onValueChange={setTableStyle} disabled={!isAdmin}>
                  <SelectTrigger className="mt-1.5 border-line text-ink"><SelectValue /></SelectTrigger>
                  <SelectContent className="bg-surface border-line text-ink">
                    <SelectItem value="bordered">Bordered</SelectItem>
                    <SelectItem value="striped">Striped</SelectItem>
                    <SelectItem value="minimal">Minimal</SelectItem>
                    <SelectItem value="card">Card</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">Font family</Label>
                <Select value={fontFamily} onValueChange={setFontFamily} disabled={!isAdmin}>
                  <SelectTrigger className="mt-1.5 border-line text-ink"><SelectValue /></SelectTrigger>
                  <SelectContent className="bg-surface border-line text-ink">
                    <SelectItem value="Helvetica">Helvetica</SelectItem>
                    <SelectItem value="Inter">Inter</SelectItem>
                    <SelectItem value="Roboto">Roboto</SelectItem>
                    <SelectItem value="Poppins">Poppins</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">Page size</Label>
                <Select value={pageSize} onValueChange={setPageSize} disabled={!isAdmin}>
                  <SelectTrigger className="mt-1.5 border-line text-ink"><SelectValue /></SelectTrigger>
                  <SelectContent className="bg-surface border-line text-ink">
                    <SelectItem value="A4">A4</SelectItem>
                    <SelectItem value="Letter">Letter</SelectItem>
                    <SelectItem value="Legal">Legal</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">Orientation</Label>
                <Select value={pageOrientation} onValueChange={setPageOrientation} disabled={!isAdmin}>
                  <SelectTrigger className="mt-1.5 border-line text-ink"><SelectValue /></SelectTrigger>
                  <SelectContent className="bg-surface border-line text-ink">
                    <SelectItem value="portrait">Portrait</SelectItem>
                    <SelectItem value="landscape">Landscape</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">Number format</Label>
                <Input value={documentNumberFormat} onChange={(e) => setDocumentNumberFormat(e.target.value)} placeholder="QT-{YYYY}-{MM}-{SEQ5}" className="mt-1.5 border-line text-ink font-mono text-sm" disabled={!isAdmin} />
                <p className="text-[10px] text-ink-muted mt-1">Placeholders: {"{YYYY}, {YY}, {MM}, {SEQ}, {SEQ4}, {SEQ5}"}</p>
              </div>
            </div>
            {isAdmin && <Button onClick={saveCompany} disabled={savingCompany} className="bg-brand hover:bg-brand-hover text-white">{savingCompany ? "Saving…" : "Save appearance"}</Button>}
          </div>

          <div className="rounded-lg border border-line bg-surface shadow-card p-5 space-y-4">
            <div>
              <h2 className="text-sm font-medium text-ink">Footer & signature</h2>
              <p className="text-xs text-ink-muted mt-1">Shown at the bottom of quotation PDFs.</p>
            </div>
            <div>
              <Label className="text-xs uppercase tracking-wider text-ink-muted">Footer text</Label>
              <textarea value={footerText} onChange={(e) => setFooterText(e.target.value)} rows={3} placeholder="Terms & conditions..." className="mt-1.5 w-full rounded-md border border-line bg-transparent px-3 py-2 text-sm text-ink placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring" disabled={!isAdmin} />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">Signature name</Label>
                <Input value={signatureName} onChange={(e) => setSignatureName(e.target.value)} className="mt-1.5 border-line text-ink" disabled={!isAdmin} />
              </div>
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">Designation</Label>
                <Input value={signatureDesignation} onChange={(e) => setSignatureDesignation(e.target.value)} className="mt-1.5 border-line text-ink" disabled={!isAdmin} />
              </div>
            </div>
            <div>
              <Label className="text-xs uppercase tracking-wider text-ink-muted">Signature image</Label>
              <div className="mt-2 flex items-center gap-3">
                {signatureImageUrl ? <img src={signatureImageUrl} alt="Signature" className="h-12 w-auto max-w-[160px] rounded border border-line object-contain bg-white p-1" /> : <div className="h-12 w-32 rounded border border-dashed border-line bg-canvas flex items-center justify-center text-[11px] text-ink-muted">No signature</div>}
                {isAdmin && (
                  <>
                    <input ref={signatureInputRef} type="file" accept="image/png,image/jpeg,image/jpg,image/webp" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadSignature(f); e.target.value = ""; }} />
                    <Button type="button" variant="outline" className="border-line text-ink" onClick={() => signatureInputRef.current?.click()} disabled={uploadingSignature}><Upload className="h-4 w-4 mr-1.5" />{uploadingSignature ? "Uploading…" : "Upload signature"}</Button>
                  </>
                )}
              </div>
            </div>
            {isAdmin && <Button onClick={saveCompany} disabled={savingCompany} className="bg-brand hover:bg-brand-hover text-white">{savingCompany ? "Saving…" : "Save footer & signature"}</Button>}
          </div>
        </TabsContent>

        <TabsContent value="appearance" className="space-y-6">
          <div className="rounded-lg border border-line bg-surface shadow-card p-5 space-y-4">
            <div>
              <h2 className="text-sm font-medium text-ink">Live preview</h2>
              <p className="text-xs text-ink-muted mt-1">How your brand colors and document styles will appear in quotations.</p>
            </div>
            <div className="rounded-md border border-line overflow-hidden bg-white text-ink">
              {/* Header - tenant-isolated: uses the tenant's companyName/address/phone/gstin, never a hardcoded brand */}
              <div
                className="px-4 py-3 text-center"
                style={{
                  background: headerStyle === "boxed" ? "white" : "transparent",
                  border: headerStyle === "boxed" ? `1px solid ${primaryColor}` : undefined,
                  borderRadius: headerStyle === "boxed" ? 8 : 0,
                }}
              >
                {/* Brand logos — centered above company name (not footer) — larger */}
                {brandLogos.length > 0 && (
                  <div className="flex flex-wrap items-center justify-center gap-2 mb-2">
                    {brandLogos.slice(0, 5).map((logo) => (
                      <img key={logo.id} src={logo.url || ""} alt={logo.name || "Brand logo"} className="h-10 w-auto max-w-[92px] object-contain bg-white rounded border border-line p-1" />
                    ))}
                  </div>
                )}
                <div className="text-[10px] tracking-[0.15em]" style={{ color: primaryColor }}>
                  QUOTATION
                </div>
                <div className="font-bold text-[13px] mt-1" style={{ color: primaryColor, fontFamily: fontFamily === "Inter" ? "Inter, sans-serif" : fontFamily === "Roboto" ? "Roboto, sans-serif" : fontFamily === "Poppins" ? "Poppins, sans-serif" : "Helvetica, sans-serif" }}>
                  {(companyName || "Your Company").toUpperCase()}
                </div>
                <div className="text-[10px] text-ink-muted mt-1 truncate px-2">{companyAddress || "Street, City, State • PIN"}</div>
                <div className="text-[10px] text-ink-muted">Phone: {companyPhone || "+91XXXXXXXXXX"} • GSTIN: {companyGstin || "22AAAAA0000A1Z5"}</div>
                {headerStyle !== "minimal" && <div className="mx-auto mt-2 h-3 w-8" style={{ background: primaryColor, clipPath: "polygon(50% 0, 0 100%, 100% 100%)" }} />}
              </div>

              {/* Meta + Customer — tenant-isolated, live from your settings + sample customer */}
              <div className="grid grid-cols-2 gap-3 px-4 py-2 border-y border-line bg-canvas/40 text-[10px]">
                <div className="space-y-0.5">
                  <div>
                    <span className="font-semibold">Quotation No:</span> #
                    {(() => {
                      const fmt = documentNumberFormat || "QT-{YYYY}-{MM}-{SEQ5}";
                      const now = new Date();
                      return fmt
                        .replace("{YYYY}", String(now.getFullYear()))
                        .replace("{YY}", String(now.getFullYear()).slice(-2))
                        .replace("{MM}", String(now.getMonth() + 1).padStart(2, "0"))
                        .replace("{SEQ5}", "00001")
                        .replace("{SEQ4}", "0001")
                        .replace("{SEQ}", "1");
                    })()}
                  </div>
                  <div>
                    <span className="font-semibold">Date:</span> {formatDatePreview(new Date())}
                  </div>
                  <div>
                    <span className="font-semibold">Valid Until:</span> {formatDatePreview(new Date(Date.now() + 86400000))}
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-[9px] uppercase tracking-wide text-ink-muted">Bill To</div>
                  <div className="font-semibold">Sample Customer</div>
                  <div className="text-ink-muted">Sample Traders Pvt Ltd</div>
                  <div className="text-ink-muted">+91 98765 43210</div>
                </div>
              </div>

              {/* Table — uses headerStyle/tableStyle + primaryColor */}
              <div className="px-3 py-2 flex text-[10px] font-bold text-white" style={{ background: tableStyle === "minimal" ? "transparent" : primaryColor, color: tableStyle === "minimal" ? primaryColor : "white", borderBottom: tableStyle === "minimal" ? `1px solid ${primaryColor}` : undefined }}>
                <span className="flex-[2]">Description</span>
                <span className="flex-1 text-center">Qty</span>
                <span className="flex-1 text-right">Rate</span>
                <span className="flex-1 text-right">Total</span>
              </div>
              <div className="px-3 py-1.5 flex text-xs border-b border-line/60" style={{ background: tableStyle === "striped" ? "#F7FAFC" : "white" }}>
                <span className="flex-[2] truncate">Sample product • 10 pcs</span>
                <span className="flex-1 text-center">10</span>
                <span className="flex-1 text-right">{formatCurrencyPreview(100)}</span>
                <span className="flex-1 text-right font-medium">{formatCurrencyPreview(1000)}</span>
              </div>
              <div className="px-3 py-1.5 flex text-xs border-b border-line/60" style={{ background: tableStyle === "striped" ? "white" : "#F7FAFC" }}>
                <span className="flex-[2] truncate">Another item • 5 box</span>
                <span className="flex-1 text-center">5</span>
                <span className="flex-1 text-right">{formatCurrencyPreview(200)}</span>
                <span className="flex-1 text-right font-medium">{formatCurrencyPreview(1000)}</span>
              </div>

              {/* Totals */}
              <div className="px-4 py-2 space-y-0.5 text-[11px] border-t border-line bg-canvas/40">
                <div className="flex justify-between text-ink-muted">
                  <span>Subtotal</span>
                  <span>{formatCurrencyPreview(2000)}</span>
                </div>
                <div className="flex justify-between text-ink-muted">
                  <span>GST (18%)</span>
                  <span>{formatCurrencyPreview(360)}</span>
                </div>
                <div className="flex justify-between font-bold text-white mt-1 px-2 py-1.5 rounded" style={{ background: primaryColor }}>
                  <span>Total</span>
                  <span>{formatCurrencyPreview(2360)}</span>
                </div>
              </div>

              {/* Bank & QR — tenant-isolated */}
              <div className="grid grid-cols-2 gap-3 px-4 py-2 border-t border-line text-[10px]">
                <div>
                  <div className="font-semibold" style={{ color: primaryColor }}>
                    PAYMENT DETAILS
                  </div>
                  <div className="text-ink-muted mt-1 leading-snug">
                    <div>{bankName || "Bank Name"}</div>
                    <div>A/c: {accountNumber || "XXXX XXXX XXXX"}</div>
                    <div>IFSC: {ifsc || "XXXX0000000"}</div>
                    {upiId ? <div>UPI: {upiId}</div> : null}
                  </div>
                </div>
                <div className="flex flex-col items-end gap-1">
                  {company.qrUrl ? (
                    <img src={company.qrUrl} alt="QR" className="h-16 w-16 rounded border border-line object-contain bg-white p-1" />
                  ) : (
                    <div className="h-16 w-16 rounded border border-dashed border-line bg-canvas flex items-center justify-center text-[8px] text-ink-muted">QR</div>
                  )}
                  <span className="text-[8px] text-ink-muted">Scan to pay</span>
                </div>
              </div>

              {/* Footer + Signature — tenant-isolated */}
              <div className="px-4 py-2 border-t border-line">
                <div className="text-[9px] font-semibold" style={{ color: primaryColor }}>
                  TERMS & CONDITIONS
                </div>
                <div className="text-[10px] text-ink-muted mt-1 leading-snug">
                  {footerText?.trim() || "Above information is not an invoice and only an estimate. Payment will be due prior to delivery."}
                </div>
                {(signatureName || signatureDesignation || signatureImageUrl) && (
                  <div className="mt-3 flex justify-end">
                    <div className="text-right">
                      {signatureImageUrl ? <img src={signatureImageUrl} alt="Signature" className="h-8 w-auto max-w-[120px] object-contain ml-auto" /> : null}
                      <div className="h-[1px] w-32 ml-auto mt-1" style={{ background: primaryColor }} />
                      <div className="text-[10px] font-semibold mt-1">{signatureName || "Authorized Signatory"}</div>
                      <div className="text-[9px] text-ink-muted">{signatureDesignation || ""}</div>
                    </div>
                  </div>
                )}
              </div>
            </div>
            <p className="text-[11px] text-ink-muted">Full miniature — updates live per tenant (isolated by your login). Generate a real quotation to see the full PDF with brand logos + customer details.</p>
          </div>

          <div className="rounded-lg border border-line bg-surface shadow-card p-5 space-y-4">
            <div>
              <h2 className="text-sm font-medium text-ink">Localization</h2>
              <p className="text-xs text-ink-muted mt-1">Date, number and currency formatting.</p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">Language</Label>
                <Select value={language} onValueChange={setLanguage} disabled={!isAdmin}>
                  <SelectTrigger className="mt-1.5 border-line text-ink"><SelectValue /></SelectTrigger>
                  <SelectContent className="bg-surface border-line text-ink">
                    <SelectItem value="en">English</SelectItem>
                    <SelectItem value="hi">Hindi</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">Currency</Label>
                <Select value={currencyFormat} onValueChange={setCurrencyFormat} disabled={!isAdmin}>
                  <SelectTrigger className="mt-1.5 border-line text-ink"><SelectValue /></SelectTrigger>
                  <SelectContent className="bg-surface border-line text-ink">
                    <SelectItem value="INR">INR (₹)</SelectItem>
                    <SelectItem value="USD">USD ($)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">Date format</Label>
                <Select value={dateFormat} onValueChange={setDateFormat} disabled={!isAdmin}>
                  <SelectTrigger className="mt-1.5 border-line text-ink"><SelectValue /></SelectTrigger>
                  <SelectContent className="bg-surface border-line text-ink">
                    <SelectItem value="DD/MM/YYYY">DD/MM/YYYY</SelectItem>
                    <SelectItem value="MM/DD/YYYY">MM/DD/YYYY</SelectItem>
                    <SelectItem value="YYYY-MM-DD">YYYY-MM-DD</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">Number format</Label>
                <Select value={numberFormat} onValueChange={setNumberFormat} disabled={!isAdmin}>
                  <SelectTrigger className="mt-1.5 border-line text-ink"><SelectValue /></SelectTrigger>
                  <SelectContent className="bg-surface border-line text-ink">
                    <SelectItem value="indian">Indian (1,00,000)</SelectItem>
                    <SelectItem value="international">International (100,000)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            {isAdmin && <Button onClick={saveCompany} disabled={savingCompany} className="bg-brand hover:bg-brand-hover text-white">{savingCompany ? "Saving…" : "Save localization"}</Button>}
          </div>
        </TabsContent>

        <TabsContent value="payment">
          <div className="rounded-lg border border-line bg-surface shadow-card p-5 space-y-4">
            <div>
              <h2 className="text-sm font-medium text-ink">Bank & payment</h2>
              <p className="text-xs text-ink-muted mt-1">
                Bank details and payment QR appear at the bottom of quotation PDFs.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">Bank name</Label>
                <Input value={bankName} onChange={(e) => setBankName(e.target.value)} className="mt-1.5 border-line text-ink" disabled={!isAdmin} />
              </div>
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">Account name</Label>
                <Input value={accountName} onChange={(e) => setAccountName(e.target.value)} className="mt-1.5 border-line text-ink" disabled={!isAdmin} />
              </div>
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">Account number</Label>
                <Input value={accountNumber} onChange={(e) => setAccountNumber(e.target.value)} className="mt-1.5 border-line text-ink" disabled={!isAdmin} />
              </div>
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">IFSC</Label>
                <Input value={ifsc} onChange={(e) => setIfsc(e.target.value)} className="mt-1.5 border-line text-ink" disabled={!isAdmin} />
              </div>
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">Branch</Label>
                <Input value={branch} onChange={(e) => setBranch(e.target.value)} className="mt-1.5 border-line text-ink" disabled={!isAdmin} />
              </div>
              <div>
                <Label className="text-xs uppercase tracking-wider text-ink-muted">UPI ID</Label>
                <Input value={upiId} onChange={(e) => setUpiId(e.target.value)} className="mt-1.5 border-line text-ink" disabled={!isAdmin} />
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-end gap-4 pt-2 border-t border-line">
              <div className="flex-1">
                <Label className="text-xs uppercase tracking-wider text-ink-muted">Payment QR</Label>
                <div className="mt-2 flex items-center gap-3">
                  {company.qrUrl ? (
                    <img src={company.qrUrl} alt="Payment QR" className="h-24 w-24 rounded border border-line object-contain bg-white" />
                  ) : (
                    <div className="h-24 w-24 rounded border border-dashed border-line flex items-center justify-center text-[11px] text-ink-muted">
                      No QR
                    </div>
                  )}
                  {isAdmin && (
                    <>
                      <input
                        ref={qrInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/jpg,image/webp"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) uploadQr(file);
                          e.target.value = "";
                        }}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        className="border-line text-ink"
                        onClick={() => qrInputRef.current?.click()}
                        disabled={uploadingQr}
                      >
                        <Upload className="h-4 w-4 mr-1.5" />
                        {uploadingQr ? "Uploading…" : "Upload QR"}
                      </Button>
                    </>
                  )}
                </div>
              </div>
              {isAdmin && (
                <Button onClick={saveCompany} disabled={savingCompany} className="bg-brand hover:bg-brand-hover text-white shrink-0">
                  {savingCompany ? "Saving…" : "Save payment details"}
                </Button>
              )}
            </div>
            {company.updatedAt && (
              <div className="text-[11px] text-ink-muted">Last updated {formatDate(company.updatedAt)}</div>
            )}
          </div>
        </TabsContent>

        <TabsContent value="subscription" className="space-y-6">
          <SubscriptionSettingsPanel />
        </TabsContent>

        <TabsContent value="danger" className="space-y-6">
          {isAdmin ? <DangerZonePanel /> : <div className="p-8 text-center text-ink-muted text-sm">Admin access required</div>}
        </TabsContent>

        <TabsContent value="users">
          <div className="flex items-end justify-between mb-6">
            <div>
              <h2 className="text-sm font-medium text-ink">Users</h2>
              <p className="text-xs text-ink-muted mt-1">Manage staff and admin accounts.</p>
            </div>
            {isAdmin && <NewUserDialog onCreated={loadUsers} />}
          </div>

          <div className="rounded-lg border border-line bg-surface shadow-card overflow-hidden">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-canvas text-xs uppercase tracking-[0.08em] text-ink-muted">
                  <th className="text-left px-4 py-3">Name</th>
                  <th className="text-left px-4 py-3">Email</th>
                  <th className="text-left px-4 py-3">Role</th>
                  <th className="text-left px-4 py-3">Created</th>
                  <th className="text-right px-4 py-3">Active</th>
                </tr>
              </thead>
              <tbody data-testid="users-table">
                {users.map((u) => (
                  <tr key={u.id} className="border-b border-line text-ink">
                    <td className="px-4 py-3 font-medium text-ink">{u.name}</td>
                    <td className="px-4 py-3 text-ink-muted">{u.email}</td>
                    <td className="px-4 py-3 text-ink-muted text-xs uppercase tracking-wider">{u.role}</td>
                    <td className="px-4 py-3 text-ink-muted text-xs">{formatDate(u.createdAt)}</td>
                    <td className="px-4 py-3 text-right">
                      <Switch checked={u.isActive} onCheckedChange={() => toggleActive(u)} data-testid={`user-toggle-${u.id}`} disabled={!isAdmin} />
                    </td>
                  </tr>
                ))}
                {users.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-10 text-center text-ink-muted">
                      {isAdmin ? "No users yet" : "Admin access required to manage users"}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function NewUserDialog({ onCreated }: { onCreated: () => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState("STAFF");

  const submit = async () => {
    try {
      await api.post("/users", { name, email, password, role });
      toast.success("User created");
      setOpen(false);
      setName("");
      setEmail("");
      setPassword("");
      setRole("STAFF");
      onCreated();
    } catch (e: any) {
      toast.error(e?.response?.data?.detail || "Failed");
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button className="bg-brand hover:bg-brand-hover text-white" data-testid="add-user-button">
          <Plus className="h-4 w-4 mr-1.5" /> Add user
        </Button>
      </DialogTrigger>
      <DialogContent className="bg-surface border-line text-ink">
        <DialogHeader>
          <DialogTitle className="font-display text-ink">New user</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-ink">
          <div>
            <Label className="text-xs uppercase tracking-wider text-ink-muted">Name</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} className="mt-1.5 border-line text-ink" data-testid="new-user-name" />
          </div>
          <div>
            <Label className="text-xs uppercase tracking-wider text-ink-muted">Email</Label>
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="mt-1.5 border-line text-ink" data-testid="new-user-email" />
          </div>
          <div>
            <Label className="text-xs uppercase tracking-wider text-ink-muted">Password</Label>
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} className="mt-1.5 border-line text-ink" data-testid="new-user-password" />
          </div>
          <div>
            <Label className="text-xs uppercase tracking-wider text-ink-muted">Role</Label>
            <Select value={role} onValueChange={setRole}>
              <SelectTrigger className="mt-1.5 border-line text-ink" data-testid="new-user-role">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="bg-surface border-line text-ink">
                <SelectItem value="STAFF" className="text-ink hover:bg-canvas">Staff</SelectItem>
                <SelectItem value="ADMIN" className="text-ink hover:bg-canvas">Admin</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button onClick={submit} className="bg-brand hover:bg-brand-hover text-white" data-testid="new-user-save">
            Create user
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
