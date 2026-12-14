/**
 * The run-time roles the portal itself checks, by module. People admins grant them on a
 * person's page (or to a group); the screen names and explains each one. Roles a module's
 * definitions use (an approval stage's role, say) are free-form and shown as "other roles".
 * Studio roles (designer, publisher, admin, auditor) are time-bound assignments on the
 * Studio roles page, not here.
 */
export interface CatalogModule {
  code: string;
  roles: string[];
}

export const ROLE_CATALOG: readonly CatalogModule[] = [
  { code: 'correspondence', roles: ['cts.admin', 'cts.registrar'] },
  { code: 'tasks', roles: ['task.read_all', 'task.write_all', 'task.create_on_behalf'] },
  {
    code: 'administration',
    roles: ['platform.catalog_admin', 'platform.class_admin', 'platform.sla_admin', 'platform.notification_admin', 'platform.delegation_admin', 'platform.auditor'],
  },
];

const KNOWN = new Set(ROLE_CATALOG.flatMap((m) => m.roles));

export function isCatalogRole(role: string): boolean {
  return KNOWN.has(role);
}

/** Platform roles outside the catalog stay with whoever set them up (seed, support). */
export const GRANTABLE_PLATFORM_ROLES: string[] = [...KNOWN].filter((r) => r.startsWith('platform.'));
