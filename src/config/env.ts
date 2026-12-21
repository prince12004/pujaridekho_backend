import { config } from "dotenv";
import { z } from "zod";

config({ override: true });

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  API_VERSION: z.string().default("v1"),
  MONGODB_URI: z.string().min(1, "MONGODB_URI is required"),
  // Fixed login for testing (app store review, QA): these mobile numbers
  // (comma-separated) always log in with TEST_LOGIN_OTP. Set TEST_LOGIN_MOBILE=""
  // to switch it off.
  TEST_LOGIN_MOBILE: z
    .string()
    .regex(/^([6-9]\d{9}(\s*,\s*[6-9]\d{9})*)?$/, "TEST_LOGIN_MOBILE must be 10-digit mobile numbers separated by commas, or empty")
    .default("9876234567"),
  TEST_LOGIN_OTP: z.string().regex(/^\d{4,6}$/, "TEST_LOGIN_OTP must be 4–6 digits").default("123456"),
  CLIENT_URL: z.string().url().default("http://localhost:3000"),
  API_PUBLIC_URL: z.string().url().default("http://localhost:4000"),
  JWT_ACCESS_SECRET: z.string().min(16, "JWT_ACCESS_SECRET must be at least 16 characters"),
  JWT_REFRESH_SECRET: z.string().min(16, "JWT_REFRESH_SECRET must be at least 16 characters"),
  ADMIN_JWT_SECRET: z.string().min(16, "ADMIN_JWT_SECRET must be at least 16 characters"),
  PANDIT_JWT_SECRET: z
    .string()
    .min(16, "PANDIT_JWT_SECRET must be at least 16 characters")
    .default("pujari-dekho-pandit-app-jwt-secret-2024"),
  ADMIN_SEED_NAME: z.string().optional(),
  ADMIN_SEED_EMAIL: z.string().email().optional(),
  ADMIN_SEED_PASSWORD: z.string().min(8).optional(),
  PAYU_MODE: z.enum(["test", "live"]).default("test"),
  PAYU_MERCHANT_KEY: z.string().default("gtKFFx"),
  PAYU_MERCHANT_SALT: z.string().default("eCwWELxi"),
  CLOUDINARY_CLOUD_NAME: z.string().optional(),
  CLOUDINARY_API_KEY: z.string().optional(),
  CLOUDINARY_API_SECRET: z.string().optional(),
  // Secret the Android / iOS apps send as X-App-Key so the server can tell them from the website.
  APP_CLIENT_KEY: z.string().optional(),
  // Developer / test pandit mobiles (comma-separated, 10 digits). Contacts uploaded from these accounts are never saved.
  CONTACT_UPLOAD_BLOCKED_MOBILES: z.string().default(""),
  // Pandit Store (pickup at a partner shop only): how long a pickup code stays valid.
  STORE_PICKUP_CODE_DAYS: z.coerce.number().int().min(1).default(7),
  WEBSITE_API_KEY: z.string().min(16, "WEBSITE_API_KEY must be at least 16 characters"),
  CRM_JWT_SECRET: z.string().min(16, "CRM_JWT_SECRET must be at least 16 characters").default("pujari-dekho-jwt-secret-2024"),
  CRM_ADMIN_USERNAME: z.string().default("admin"),
  CRM_ADMIN_PASSWORD: z.string().default("admin@123"),
  CRM_SUPERADMIN_USERNAME: z.string().default("owner"),
  CRM_SUPERADMIN_PASSWORD: z.string().default("owner@123"),
  META_WEBHOOK_VERIFY_TOKEN: z.string().default("pd-crm-verify-placeholder"),
  WHATSAPP_APP_SECRET: z.string().optional(),
  WEBSITE_WEBHOOK_VERIFY_TOKEN: z.string().optional(),
  // Sends the homepage "Book Your Puja" widget submissions to LEAD_NOTIFICATION_EMAIL.
  // Leave unset to skip sending (logged instead) — fine for local dev.
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().optional(),
  LEAD_NOTIFICATION_EMAIL: z.string().email().default("pujaridekho@gmail.com"),
  // Firebase Cloud Messaging service account — the JSON itself or a path to the
  // .json file. Never commit it. When unset, push is skipped (in-app
  // notifications are still saved).
  FIREBASE_SERVICE_ACCOUNT: z.string().optional(),
  FIREBASE_PANDIT_SERVICE_ACCOUNT: z.string().optional(),
  // Booking reminder job (every 15 min). Set to "false" on extra API
  // instances so reminders run on one server only.
  REMINDERS_ENABLED: z.enum(["true", "false"]).default("true"),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error(
    "Invalid environment variables:",
    JSON.stringify(parsed.error.flatten().fieldErrors, null, 2),
  );
  process.exit(1);
}

export const env = parsed.data;
export const isProduction = env.NODE_ENV === "production";
