let tenantLocale: { currencyFormat?: string | null; numberFormat?: string | null; dateFormat?: string | null } = {};

export function setTenantLocale(locale: { currencyFormat?: string | null; numberFormat?: string | null; dateFormat?: string | null }) {
  tenantLocale = locale || {};
}

export const formatCurrency = (n: number | string | null | undefined): string => {
  const currency = (tenantLocale.currencyFormat || "INR").toUpperCase();
  const locale = tenantLocale.numberFormat === "international" ? "en-US" : "en-IN";
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency, maximumFractionDigits: 2 }).format(Number(n || 0));
  } catch {
    return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(Number(n || 0));
  }
};

export const formatINR = formatCurrency;

export const timeAgo = (iso: string | null | undefined): string => {
  if (!iso) return "";
  const d = new Date(iso);
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} hr ago`;
  if (diff < 604800) return `${Math.floor(diff / 86400)} d ago`;
  return d.toLocaleDateString();
};

export const formatDate = (iso: string | null | undefined): string => {
  if (!iso) return "";
  const d = new Date(iso);
  const fmt = tenantLocale.dateFormat || "DD/MM/YYYY";
  const pad = (n: number) => String(n).padStart(2, "0");
  const yyyy = d.getFullYear();
  const mm = pad(d.getMonth() + 1);
  const dd = pad(d.getDate());
  if (fmt === "MM/DD/YYYY") return `${mm}/${dd}/${yyyy}`;
  if (fmt === "YYYY-MM-DD") return `${yyyy}-${mm}-${dd}`;
  return `${dd}/${mm}/${yyyy}`;
};
