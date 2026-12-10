import { z } from "zod";

const pgUrlSchema = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) => value.startsWith("postgresql://") || value.startsWith("postgres://"),
    "Must be a valid PostgreSQL connection string",
  );

const appEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: pgUrlSchema,
  PEY_CLIENT: z.enum(["fake", "real"]).default("fake"),
  PEY_API_BASE_URL: z.string().url().default("https://api.pey.mx"),
  PEY_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(8000),
  PUBLIC_BASE_URL: z.string().url().default("http://localhost:3000"),
});

const peyRealEnvSchema = z.object({
  PEY_API_BASE_URL: z.string().url().default("https://api.pey.mx"),
  PEY_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(8000),
  PEY_API_KEY: z
    .string()
    .trim()
    .min(8)
    .refine(
      (value) => !value.startsWith("replace-with-"),
      "PEY_API_KEY must be configured with a real key when PEY_CLIENT=real",
    ),
  PEY_BANK_ACCOUNT_ID: z
    .string()
    .trim()
    .optional()
    .transform((value) => (!value || value.startsWith("replace-with-") ? undefined : value))
    .refine(
      (value) => value === undefined || !/^\d{18}$/.test(value),
      "PEY_BANK_ACCOUNT_ID must be the Pey bank account ULID, not a CLABE",
    ),
});

const authEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  AUTH_PROVIDER: z.enum(["fake", "jwt"]).default("fake"),
  AUTH_ISSUER: z.string().trim().min(1).default("https://auth.example.invalid"),
  AUTH_SECRET: z.string().trim().min(16),
  PUBLIC_BASE_URL: z.string().url().default("http://localhost:3000"),
});

const workerEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL_SYSTEM: pgUrlSchema,
  WORKER_HEALTH_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  WORKER_POLL_INTERVAL_MS: z.coerce.number().int().min(500).max(60000).default(5000),
  PEY_CLIENT: z.enum(["fake", "real"]).default("fake"),
  PEY_API_BASE_URL: z.string().url().default("https://api.pey.mx"),
  PEY_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(8000),
  WEBHOOK_PAYLOAD_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
});

const webhookEnvSchema = z
  .object({
    PEY_CLIENT: z.enum(["fake", "real"]).default("fake"),
    PEY_WEBHOOK_SECRET: z.string().trim().min(8),
    WEBHOOK_TOLERANCE_SECONDS: z.coerce.number().int().min(10).max(3600).default(300),
  })
  .superRefine((data, ctx) => {
    if (data.PEY_CLIENT === "real" && data.PEY_WEBHOOK_SECRET.includes("replace-with-")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["PEY_WEBHOOK_SECRET"],
        message: "PEY_WEBHOOK_SECRET must be configured with a real secret when PEY_CLIENT=real",
      });
    }
  });

const peyModeEnvSchema = z.object({
  PEY_CLIENT: z.enum(["fake", "real"]).default("fake"),
});

const migrateEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL_OWNER: pgUrlSchema,
  DATABASE_URL: pgUrlSchema,
  DATABASE_URL_SYSTEM: pgUrlSchema,
});

const systemDbEnvSchema = z.object({
  DATABASE_URL_SYSTEM: pgUrlSchema,
});

export type AppEnv = z.infer<typeof appEnvSchema>;
export type PeyRealEnv = z.infer<typeof peyRealEnvSchema>;
export type AuthEnv = z.infer<typeof authEnvSchema>;
export type WorkerEnv = z.infer<typeof workerEnvSchema>;
export type WebhookEnv = z.infer<typeof webhookEnvSchema>;
export type MigrateEnv = z.infer<typeof migrateEnvSchema>;

function formatEnvIssues(issues: z.ZodIssue[]): string {
  return issues.map((issue) => issue.path.join(".") || "env").join(", ");
}

export function getAppEnv(): AppEnv {
  const parsed = appEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(`Invalid app environment variables: ${formatEnvIssues(parsed.error.issues)}`);
  }
  return parsed.data;
}

export function getPeyRealEnv(): PeyRealEnv {
  const parsed = peyRealEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(`Invalid Pey environment variables: ${formatEnvIssues(parsed.error.issues)}`);
  }
  return parsed.data;
}

export function getAuthEnv(): AuthEnv {
  const parsed = authEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(`Invalid auth environment variables: ${formatEnvIssues(parsed.error.issues)}`);
  }
  return parsed.data;
}

export function getWorkerEnv(): WorkerEnv {
  const parsed = workerEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(`Invalid worker environment variables: ${formatEnvIssues(parsed.error.issues)}`);
  }
  return parsed.data;
}

export function getWebhookEnv(): WebhookEnv {
  const parsed = webhookEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(`Invalid webhook environment variables: ${formatEnvIssues(parsed.error.issues)}`);
  }
  return parsed.data;
}

export function getPeyClientMode(): "fake" | "real" {
  const parsed = peyModeEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(`Invalid PEY_CLIENT environment variable: ${formatEnvIssues(parsed.error.issues)}`);
  }
  return parsed.data.PEY_CLIENT;
}

export function getMigrateEnv(): MigrateEnv {
  const parsed = migrateEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(`Invalid migrate environment variables: ${formatEnvIssues(parsed.error.issues)}`);
  }
  return parsed.data;
}

export function getSystemDatabaseUrl(): string {
  const parsed = systemDbEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(`Invalid system DB environment variables: ${formatEnvIssues(parsed.error.issues)}`);
  }
  return parsed.data.DATABASE_URL_SYSTEM;
}
