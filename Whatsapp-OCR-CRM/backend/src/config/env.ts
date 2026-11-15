import dotenv from "dotenv";
import fs from "fs";
import path from "path";
import { z } from "zod";

/** Always taken from .env when present — PM2 often keeps stale JWT/DB values in process.env */
const FORCE_FROM_ENV_FILE = new Set([
  "JWT_SECRET",
  "JWT_REFRESH_SECRET",
  "DATABASE_URL",
  "REDIS_URL",
  "NODE_ENV",
  "FRONTEND_URL",
]);

function applyEnvFile(envPath: string) {
  dotenv.config({ path: envPath });
  // PM2 may inject empty strings (e.g. GEMINI_API_KEY=) which block dotenv — backfill from file.
  const parsed = dotenv.parse(fs.readFileSync(envPath));
  for (const [key, value] of Object.entries(parsed)) {
    if (value === undefined || value === null) continue;
    const current = process.env[key];
    if (FORCE_FROM_ENV_FILE.has(key) || !current || current.trim() === "") {
      process.env[key] = value;
    }
  }
}

function loadEnvFiles() {
  const candidates = [
    process.env.ENV_FILE,
    path.join(process.cwd(), ".env"),
    path.resolve(process.cwd(), "../.env"),
    path.resolve(__dirname, "../../.env"),
    path.resolve(__dirname, "../../../.env"),
  ].filter((p): p is string => Boolean(p));

  for (const envPath of candidates) {
    if (fs.existsSync(envPath)) {
      applyEnvFile(envPath);
      return envPath;
    }
  }
  return null;
}

const loadedEnvPath = loadEnvFiles();

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  JWT_SECRET: z
    .string()
    .min(32, "JWT_SECRET must be at least 32 characters — generate with: openssl rand -hex 32")
    .refine((v) => !v.includes("dev-jwt-secret") && !v.includes("change-me"), "JWT_SECRET must not be the default dev value"),
  JWT_REFRESH_SECRET: z
    .string()
    .min(32, "JWT_REFRESH_SECRET must be at least 32 characters")
    .refine((v) => !v.includes("dev-jwt-secret") && !v.includes("change-me"), "JWT_REFRESH_SECRET must not be the default dev value"),
  MSG91_AUTH_KEY: z.string(),
  MSG91_WEBHOOK_SECRET: z.string(),
  MSG91_INTEGRATED_NUMBER: z.string(),
  MSG91_WHATSAPP_NAMESPACE: z
    .string()
    .default("f4c1fc28_4118_4c8c_9bc6_e6e0a37418f5"),
  MSG91_TEMPLATE_LANGUAGE: z.string().default("en"),
  MSG91_GALLERY_TEMPLATE: z.string().default("image_gallery"),
  MSG91_QUOTATION_TEMPLATE: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_TEXT_MODEL: z.string().default("gemini-2.5-flash"),
  GEMINI_VISION_MODEL: z.string().default("gemini-2.5-flash"),
  EMBEDDING_MODEL: z.string().default("gemini-embedding-001"),
  EMBEDDING_DIMENSION: z.coerce.number().default(768),
  EMBEDDING_MATCH_THRESHOLD: z.coerce.number().default(0.82),
  EMBEDDING_ENABLED: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => v !== false && v !== "0" && v !== "false")
    .default(true),
  LEARNING_ENABLED: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => v !== false && v !== "0" && v !== "false")
    .default(true),
  LEARNING_MIN_HITS: z.coerce.number().int().min(1).default(1),
  AWS_ACCESS_KEY_ID: z.string(),
  AWS_SECRET_ACCESS_KEY: z.string(),
  AWS_S3_BUCKET: z.string(),
  AWS_REGION: z.string().default("ap-south-1"),
  /** Wasabi (or other S3-compatible) endpoint, e.g. https://s3.ap-southeast-1.wasabisys.com */
  AWS_S3_ENDPOINT: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.string().url().optional()
  ),
  PORT: z.coerce.number().default(4000),
  FRONTEND_URL: z.string().url().default("http://localhost:3000"),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  COMPANY_NAME: z.string().default("Retail OS"),
  COMPANY_ADDRESS: z.string().default("Retail OS, India"),
  COMPANY_GSTIN: z.string().default("YOUR_GSTIN"),
  COMPANY_PHONE: z.string().default("+91XXXXXXXXXX"),
  SUPER_ADMIN_EMAIL: z.string().email().default("superadmin@example.com"),
  SUPER_ADMIN_PASSWORD: z.string().min(8).default("SuperAdmin@1234"),
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  BILLING_SALES_EMAIL: z.string().email().optional(),
  BILLING_SALES_PHONE: z.string().optional(),
  PUPPETEER_EXECUTABLE_PATH: z.string().optional(),
  // Direct Google SMTP (raw TLS, no nodemailer) — for OTP mails
  SMTP_HOST: z.string().default("smtp.gmail.com"),
  SMTP_PORT: z.coerce.number().default(465),
  SMTP_SECURE: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => v !== false && v !== "0" && v !== "false")
    .default(true),
  GMAIL_USER: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), z.string().email().optional()),
  GMAIL_APP_PASSWORD: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), z.string().optional()),
  EMAIL_FROM: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), z.string().email().optional()),
  EMAIL_FROM_NAME: z.string().default("Retail OS"),
  OPENROUTER_API_KEY: z.string().optional(),
  OPENROUTER_WHISPER_MODEL: z.string().default("openai/whisper-large-v3"),
  OPENROUTER_EMBEDDING_MODEL: z.string().default("openai/text-embedding-3-small"),
  KIOSK_ENABLED: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => v !== false && v !== "0" && v !== "false")
    .default(false),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("❌ Invalid environment variables:", parsed.error.format());
  if (loadedEnvPath) {
    console.error(`   Loaded .env from: ${loadedEnvPath}`);
  } else {
    console.error("   No .env file found (check PM2 env or $APP_ROOT/.env permissions)");
  }
  process.exit(1);
}

export const env = parsed.data;
