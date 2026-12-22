import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const file = join(ROOT, ".env");
if (existsSync(file) && process.env.NODE_ENV !== "test") process.loadEnvFile(file);

const optional = z.string().optional().transform((v) => v || undefined);

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().default(4000),
  APP_URL: z.string().url().default("http://localhost:3000"),
  /** 32+ characters. Encrypts Google and Microsoft tokens at rest. */
  APP_SECRET: z.string().min(32, "APP_SECRET must be at least 32 characters"),
  TRUST_PROXY: z.coerce.number().default(1),
  STORAGE_DIR: z.string().default("storage"),
  BACKUP_DIR: z.string().default("backups"),
  /** Hourly backups. Off in tests. */
  AUTO_BACKUP: z.enum(["true", "false"]).default("true"),
  MAX_UPLOAD_MB: z.coerce.number().default(15),
  PYTHON_BIN: z.string().default(process.platform === "win32" ? "python" : "python3"),
  SMTP_URL: optional,
  MAIL_FROM: z.string().default("Campus Connect <no-reply@localhost>"),
  EMAILS_PER_DAY: z.coerce.number().int().min(1).default(430),
  GOOGLE_CLIENT_ID: optional,
  GOOGLE_CLIENT_SECRET: optional,
  GOOGLE_EXPECTED_ACCOUNT: optional,
  MICROSOFT_CLIENT_ID: optional,
  MICROSOFT_CLIENT_SECRET: optional,
  MICROSOFT_TENANT: z.string().default("organizations"),
  RUN_JOBS: z.enum(["true", "false"]).default("true"),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error("Configuration problem. Check your .env file:");
  for (const i of parsed.error.issues) console.error(`  ${i.path.join(".")}: ${i.message}`);
  process.exit(1);
}
export const env = parsed.data;
export const isProd = env.NODE_ENV === "production";
export const storageDir = resolve(ROOT, env.STORAGE_DIR);
export const backupDir = resolve(ROOT, env.BACKUP_DIR);
