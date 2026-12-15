import dotenv from "dotenv";
import { z } from "zod";

dotenv.config({ path: ".env" });
dotenv.config({ path: "../.env" });

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(8000),
  TRUST_PROXY: z.string().default("false"),
  DATABASE_URL: z
    .string()
    .min(1)
    .default("postgresql://costforge_app:change_me_app_role@localhost:5432/costforge"),
  PLATFORM_DATABASE_URL: z
    .string()
    .min(1)
    .default("postgresql://costforge:change_me_local_only@localhost:5432/costforge"),
  JWT_SECRET_KEY: z.string().min(16).default("change_me_generate_a_long_random_secret"),
  ACCESS_TOKEN_EXPIRE_MINUTES: z.coerce.number().int().positive().default(15),
  REFRESH_TOKEN_EXPIRE_DAYS: z.coerce.number().int().positive().default(7),
  COOKIE_SECURE: z
    .string()
    .default("false")
    .transform((v) => v === "true"),
  CORS_ORIGINS: z.string().default("http://localhost:5173"),
  LOGIN_RATE_LIMIT_PER_IP_EMAIL: z.coerce.number().int().positive().default(5),
  LOGIN_RATE_LIMIT_PER_IP: z.coerce.number().int().positive().default(20),
  MAX_IMPORT_BYTES: z.coerce.number().int().positive().default(10 * 1024 * 1024),
  MAX_IMPORT_ROWS: z.coerce.number().int().positive().default(10_000),
});

export type AppConfig = z.infer<typeof envSchema>;

export function validateProductionSafety(cfg: AppConfig): void {
  if (cfg.NODE_ENV !== "production") return;
  if (cfg.JWT_SECRET_KEY.includes("change_me") || Buffer.byteLength(cfg.JWT_SECRET_KEY, "utf8") < 32) {
    throw new Error("GATE 2 FAIL: In production, JWT_SECRET_KEY must be non-default and >= 32 bytes.");
  }
  if (!cfg.COOKIE_SECURE) {
    throw new Error("GATE 2 FAIL: In production, COOKIE_SECURE must be true.");
  }
  if (cfg.DATABASE_URL === cfg.PLATFORM_DATABASE_URL) {
    throw new Error("GATE 1 FAIL: In production, DATABASE_URL (costforge_app) must differ from PLATFORM_DATABASE_URL.");
  }
  const knownDefaults = ["change_me", "ci_password", "password123", "ChangeMe!123"];
  for (const marker of knownDefaults) {
    if (cfg.DATABASE_URL.includes(marker) || cfg.PLATFORM_DATABASE_URL.includes(marker)) {
      throw new Error(`GATE 2 FAIL: In production, database URLs must not contain default password marker '${marker}'.`);
    }
  }
}

export const config = envSchema.parse(process.env);

if (config.DATABASE_URL.toLowerCase().startsWith("sqlite")) {
  throw new Error(
    "SQLite is explicitly forbidden. CostForge v2 requires PostgreSQL 16 for NUMERIC fidelity, EXCLUDE constraints, NULLS NOT DISTINCT, and RLS.",
  );
}
validateProductionSafety(config);

export const corsOriginList = config.CORS_ORIGINS.split(",")
  .map((s) => s.trim())
  .filter(Boolean);
