import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  /** API runtime connection (role app_rw). */
  DATABASE_URL_RW: z.string().url(),
  /** Worker connection (role app_worker). */
  DATABASE_URL_WORKER: z.string().url(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(200).default(20),
  /** verify-full in every deployed environment; see docs/runbook.md. */
  DATABASE_SSL_MODE: z.enum(['disable', 'verify-full']).default('verify-full'),
  DATABASE_SSL_CA_FILE: z.string().optional(),
  REDIS_URL: z.string().url(),
  /** Seconds a resolved principal (companies, groups, roles) is cached. Bounds revocation lag. */
  PRINCIPAL_CACHE_TTL_SECONDS: z.coerce.number().int().min(0).max(300).default(60),
  /** Seconds an issuer -> tenant mapping is cached. */
  IDP_CACHE_TTL_SECONDS: z.coerce.number().int().min(0).max(3600).default(300),
  AUTH_CLOCK_TOLERANCE_SECONDS: z.coerce.number().int().min(0).max(300).default(30),
  OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(1000).default(100),
  OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(10).max(60_000).default(250),
  OUTBOX_LEASE_SECONDS: z.coerce.number().int().min(5).max(3600).default(60),
  OUTBOX_RETENTION_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  PROCESSED_EVENT_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  SLA_SCAN_INTERVAL_MS: z.coerce.number().int().min(1000).max(600_000).default(30_000),
  /** smtp(s)://user:pass@host:port; unset = email channel disabled (messages are marked skipped). */
  SMTP_URL: z.string().optional(),
  SMTP_FROM: z.string().default('Service Portal <no-reply@localhost>'),
  PORTAL_BASE_URL: z.string().url().default('http://localhost:3000'),
  S3_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().default('portal-attachments'),
  /** Unset = default AWS credential chain (instance role, env, profile). */
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  /**
   * s3: S3-compatible storage and ClamAV (every real deployment). local: files on this
   * machine and a stand-in scanner, for the local Docker stack only (refused in production).
   */
  STORAGE_DRIVER: z.enum(['s3', 'local']).default('s3'),
  LOCAL_STORAGE_DIR: z.string().default('.tmp/objects'),
  CLAMD_HOST: z.string().default('localhost'),
  CLAMD_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
  ATTACHMENT_LINK_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
  /** Which environment this deployment is (shown in the Studio and stamped on exported packages). */
  APP_ENVIRONMENT: z.enum(['dev', 'test', 'prod']).default('dev'),
  /**
   * The portal's (multi-tenant) app registration used to read each tenant's directory with
   * Microsoft Graph (application permissions User.Read.All, GroupMember.Read.All). Unset =
   * directory sync off; people then come from sign-in only.
   */
  DIRECTORY_CLIENT_ID: z.string().optional(),
  DIRECTORY_CLIENT_SECRET: z.string().optional(),
  /** Minutes between scheduled directory syncs per tenant; 0 = only "Sync now" in the Studio. */
  DIRECTORY_SYNC_INTERVAL_MINUTES: z.coerce.number().int().min(0).max(1440).default(60),
  /** Teams notification bot endpoint (POST {recipient, title, text}); unset = Teams channel off (messages skipped, visibly). */
  TEAMS_WEBHOOK_URL: z.string().url().optional(),
  /**
   * LibreOffice (`soffice`) the worker uses to make a PDF of each generated Word document.
   * Empty = no PDFs (documents are offered as Word only).
   */
  DOCUMENTS_PDF_CONVERTER: z.string().default('soffice'),
  NOTIFICATION_POLL_INTERVAL_MS: z.coerce.number().int().min(100).max(60_000).default(1000),
});

export type AppConfig = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  if (parsed.data.NODE_ENV === 'production' && parsed.data.DATABASE_SSL_MODE !== 'verify-full') {
    throw new Error('Invalid configuration: DATABASE_SSL_MODE must be verify-full in production');
  }
  if (parsed.data.NODE_ENV === 'production' && parsed.data.STORAGE_DRIVER === 'local') {
    throw new Error('Invalid configuration: STORAGE_DRIVER=local is for local testing only');
  }
  return parsed.data;
}

export const APP_CONFIG = Symbol('APP_CONFIG');
