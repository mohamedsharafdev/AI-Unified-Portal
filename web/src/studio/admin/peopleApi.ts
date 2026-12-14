/** Response shapes of the people administration API (/api/v1/studio/people, departments, groups, run-roles, directory). */
export type Source = 'directory' | 'manual';

export interface Person {
  id: string;
  displayName: string;
  email: string;
  jobTitle: string | null;
  employeeId: string | null;
  branch: string | null;
  orgUnitId: string | null;
  orgUnitName: string | null;
  orgUnitNameAr: string | null;
  orgUnitSource: Source;
  managerId: string | null;
  managerName: string | null;
  managerSource: Source;
  active: boolean;
  disabledAt: string | null;
  disabledReason: string;
  fromDirectory: boolean;
}

export interface PersonDetail extends Person {
  departmentHead: { id: string; name: string } | null;
  reports: { id: string; name: string }[];
  groups: { id: string; name: string; fromDirectory: boolean }[];
  roles: { grantId: string; role: string; viaGroup: { id: string; name: string } | null }[];
  studioRoles: { role: string; appCode: string | null; serviceCode: string | null; validUntil: string }[];
  reviews: { id: string; decision: 'keep' | 'changed'; note: string; reviewedAt: string; reviewerName: string }[];
  /** The organisation's own profile fields and this person's values. */
  profileFields: { key: string; label: string; labelAr: string | null; edit: 'directory' | 'admin'; source: string | null; value: string | null }[];
}

/** GET /studio/profile-fields */
export interface ProfileField {
  id: string;
  key: string;
  label: string;
  labelAr: string | null;
  source: string | null;
  edit: 'directory' | 'admin';
  active: boolean;
  position: number;
  filled: number;
}

export interface DirectoryCandidate {
  externalId: string;
  displayName: string;
  email: string;
  department: string | null;
  jobTitle: string | null;
  managerExternalId: string | null;
}

export interface SyncRun {
  id: string;
  trigger: 'schedule' | 'manual' | 'person_added';
  startedAt: string;
  finishedAt: string | null;
  status: 'running' | 'succeeded' | 'failed';
  counts: Partial<Record<'usersCreated' | 'usersUpdated' | 'usersDisabled' | 'usersEnabled' | 'units' | 'groups' | 'memberships', number>>;
  error: string | null;
  startedByName: string | null;
}

export interface DirectoryStatus {
  connected: boolean;
  directoryUrl: string | null;
  runs: SyncRun[];
}

export interface OrgUnit {
  id: string;
  name: string;
  nameAr: string | null;
  fromDirectory: boolean;
  parentId: string | null;
  parentSource: Source;
  headUserId: string | null;
  headName: string | null;
  headSource: Source;
  /** The department code as the organisation knows it (1020, FIN-01); null when not set. */
  code: string | null;
  /** Short code for reference numbers (IT/2026/0001); null when not set. */
  shortCode: string | null;
  members: number;
}

export interface PortalGroup {
  id: string;
  name: string;
  fromDirectory: boolean;
  active: boolean;
  members: number;
  roles: string[];
}

export interface GroupMember {
  id: string;
  displayName: string;
  email: string;
  active: boolean;
}

export interface RunRoleGrant {
  id: string;
  role: string;
  userId: string | null;
  groupId: string | null;
  userName: string | null;
  groupName: string | null;
  createdAt: string;
}

export interface ReviewDue {
  id: string;
  displayName: string;
  orgUnitName: string | null;
  lastReviewedAt: string | null;
  roles: number;
  groups: number;
}

/** Departments in tree order (parents before children) with their depth. */
export function treeOrder(units: OrgUnit[]): (OrgUnit & { depth: number })[] {
  const ids = new Set(units.map((u) => u.id));
  const children = new Map<string | null, OrgUnit[]>();
  for (const u of units) {
    const p = u.parentId && ids.has(u.parentId) ? u.parentId : null;
    children.set(p, [...(children.get(p) ?? []), u]);
  }
  const out: (OrgUnit & { depth: number })[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const u of (children.get(parent) ?? []).sort((a, b) => a.name.localeCompare(b.name))) {
      out.push({ ...u, depth });
      if (depth < 20) walk(u.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export const unitName = (u: { name: string; nameAr: string | null } | undefined, lng: string) => (u ? (lng === 'ar' && u.nameAr) || u.name : '');

/** GET /studio/run-roles/catalog: the roles each module checks, with how many people and groups hold them. */
export interface RoleCatalog {
  modules: { code: string; roles: RoleHolding[] }[];
  other: RoleHolding[];
}
export interface RoleHolding {
  role: string;
  people: number;
  groups: number;
}
