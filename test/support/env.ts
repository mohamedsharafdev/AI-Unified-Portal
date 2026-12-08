// Connection settings for the test database. CI and local runs use the same
// defaults; override with environment variables when needed.
const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? 'postgres://postgres@localhost:5432/postgres';
export const TEST_DB_NAME = process.env.TEST_DB_NAME ?? 'portal_test';

export const ROLE_PASSWORDS = {
  app_migrator: process.env.TEST_MIGRATOR_PASSWORD ?? 'test-migrator',
  app_rw: process.env.TEST_RW_PASSWORD ?? 'test-rw',
  app_worker: process.env.TEST_WORKER_PASSWORD ?? 'test-worker',
  app_ro: process.env.TEST_RO_PASSWORD ?? 'test-ro',
  app_audit: process.env.TEST_AUDIT_PASSWORD ?? 'test-audit',
} as const;

export type DbRole = keyof typeof ROLE_PASSWORDS;

export function adminUrlFor(database = 'postgres'): string {
  const u = new URL(adminUrl);
  u.pathname = `/${database}`;
  return u.toString();
}

export function roleUrl(role: DbRole): string {
  const u = new URL(adminUrl);
  u.username = role;
  u.password = ROLE_PASSWORDS[role];
  u.pathname = `/${TEST_DB_NAME}`;
  return u.toString();
}
