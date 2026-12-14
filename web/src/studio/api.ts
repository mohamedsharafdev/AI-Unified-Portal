/** Response shapes of the Studio API (/api/v1/studio), kept in step with src/platform/studio. */
import type { CommentAction, CommentMode, FormSchema, LocalizedText } from '../api/types';

export type StudioRole = 'admin' | 'designer' | 'publisher' | 'auditor';
export type ItemKind = 'form' | 'approval' | 'service';
export type VersionStatus = 'draft' | 'published' | 'retired';

export interface StudioMe {
  environment: 'dev' | 'test' | 'prod' | string;
  grants: { role: StudioRole; appCode: string | null; serviceCode: string | null; validUntil: string }[];
}

export interface StudioApp {
  code: string;
  name: string;
  nameAr: string | null;
  description: string;
  classes: { sysClassName: string; label: string; numberPrefix: string }[];
  services: number;
  openChanges: number;
}

export interface ServiceSummary {
  code: string;
  sysClassName: string;
  active: boolean;
  name: string;
  nameAr: string | null;
  category: string;
  published: { versionId: string; versionNo: number; publishedAt: string | null } | null;
  drafts: { versionId: string; versionNo: number }[];
  versions: number;
}

export interface ServiceVersion {
  id: string;
  code: string;
  sysClassName: string;
  active: boolean;
  versionNo: number;
  status: VersionStatus;
  name: string;
  nameAr: string | null;
  description: string;
  descriptionAr?: string | null;
  category: string;
  categoryAr?: string | null;
  keywords?: ServiceKeywords;
  formVersionId: string;
  approvalDefinitionVersionId: string | null;
  defaultPriority: number;
  numberPrefix?: string | null;
  typeSettings: Record<string, unknown>;
  createdBy: string;
  publishedBy: string | null;
  createdAt: string;
  publishedAt: string | null;
}

export type Audience = { kind: 'everyone' } | { kind: 'group'; groupId: string } | { kind: 'role'; role: string } | { kind: 'company'; companyId: string };

export interface ServiceDetailAdmin {
  code: string;
  versions: ServiceVersion[];
  audience: Audience[];
  canRollBack: boolean;
  /** The change that already holds a draft of this service; editing continues there. */
  openChange: { id: string; title: string; status: 'draft' | 'in_review' | 'rejected'; versionId: string } | null;
}

export interface FormVersion {
  id: string;
  code: string;
  name: string;
  appCode: string | null;
  versionNo: number;
  status: VersionStatus;
  schema: FormSchema;
  createdBy: string;
  createdAt: string;
  publishedAt: string | null;
}

export type ApproverRule =
  | { type: 'manager_of_requester' }
  | { type: 'department_head' }
  | { type: 'user'; userId: string }
  | { type: 'group'; groupId: string }
  | { type: 'role'; role: string };

export type RouteOp = 'in' | 'not_in' | 'eq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains';
export interface RouteMatch {
  field: string;
  op: RouteOp;
  values: (string | number)[];
}
/** A routing rule: when `when` holds, `approvers` take the stage; the first match wins. */
export interface RouteSpec {
  when: string;
  match?: RouteMatch;
  approvers: ApproverRule[];
}

export interface StageSpec {
  key: string;
  name: string;
  nameAr?: string;
  /** With routes: the "Otherwise" approvers. */
  approvers: ApproverRule[];
  routes?: RouteSpec[];
  rule?: 'any' | 'all';
  condition?: string;
  slaMinutes?: number;
  /** A named deadline from the shared library; its time, warning and escalation apply. */
  slaPolicyId?: string;
  onReturn?: 'restart' | 'resume';
  pauseSlaOnReturn?: boolean;
  commentRequired?: { approve?: boolean; reject?: boolean; return?: boolean };
  /** Per action: no comment box, an optional one, or a required one. */
  commentMode?: Partial<Record<CommentAction, CommentMode>>;
  escalation?: { approvers: ApproverRule[] };
}

export interface WorkflowSpec {
  stages: StageSpec[];
}

export interface WorkflowVersion {
  id: string;
  code: string;
  name: string;
  appCode: string | null;
  /** A shared approval scenario: any app and service may link to it. */
  shared?: boolean;
  versionNo: number;
  status: VersionStatus;
  spec: WorkflowSpec;
  createdBy: string;
  createdAt: string;
  publishedAt: string | null;
}

export interface JsonChange {
  path: string;
  kind: 'added' | 'removed' | 'changed';
  before?: unknown;
  after?: unknown;
}

export interface StudioIssue {
  severity: 'error' | 'warning';
  item?: { kind: ItemKind; code: string; versionId: string };
  path: string;
  message: string;
}

export interface ServiceKeywords {
  en: string[];
  ar: string[];
}

export interface ServiceContent {
  name: string;
  nameAr: string | null;
  description: string;
  descriptionAr?: string | null;
  category: string;
  categoryAr?: string | null;
  /** Words and synonyms people use for the service (catalog search; the assistant later). */
  keywords?: ServiceKeywords;
  formVersionId: string;
  approvalDefinitionVersionId: string | null;
  defaultPriority: number;
  /** Reference prefix of the service's requests (LV gives LV0000001); empty for the standard one. */
  numberPrefix?: string | null;
  typeSettings: Record<string, unknown>;
  sysClassName: string;
}

export interface ChangeItem {
  kind: ItemKind;
  versionId: string;
  code: string;
  versionNo: number;
  status: VersionStatus;
  addedBy: string;
  payload: { audience?: Audience[]; active?: boolean };
  content: { name: string; schema?: FormSchema; spec?: WorkflowSpec } & Partial<ServiceContent>;
  publishedVersionNo: number | null;
  diff: JsonChange[];
}

export type ChangeStatus = 'draft' | 'in_review' | 'published' | 'rejected' | 'withdrawn';

export interface ChangeRequest {
  id: string;
  appCode: string;
  title: string;
  description: string;
  status: ChangeStatus;
  origin: 'studio' | 'import' | 'rollback';
  createdBy: string;
  createdAt: string;
  submittedAt: string | null;
  reviewedBy: string | null;
  /** The publisher the author chose to review it (null: any publisher). */
  assignedReviewer: string | null;
  reviewedAt: string | null;
  reviewComment: string;
  validation: { ok: boolean; issues: StudioIssue[]; at: string } | null;
  version: number;
  items: ChangeItem[];
}

export interface TestRunResult {
  at: string;
  formErrors: { field: string; message: string }[];
  stages: {
    key: string;
    name: string;
    nameAr?: string;
    applies: boolean;
    approvers: string[];
    approverNames: string[];
    slaMinutes: number | null;
    conditionError?: string;
    /** With routing rules: the rule that chose the approvers (index), or null for "Otherwise". */
    route?: number | null;
    editable: string[];
    required: string[];
    hidden: string[];
  }[];
  problems: string[];
  /** What happens after approval (the module describes it, e.g. follow-up tasks). */
  afterApproval: unknown;
}

export interface RoleAssignment {
  id: string;
  role: StudioRole;
  userId: string | null;
  groupId: string | null;
  userName: string | null;
  groupName: string | null;
  appCode: string | null;
  serviceCode: string | null;
  validFrom: string;
  validUntil: string;
  reason: string;
  revokedAt: string | null;
  active: boolean;
}

export interface AuditEntry {
  id: string;
  at: string;
  actorId: string;
  actorName: string;
  action: string;
  appCode: string | null;
  changeId: string | null;
  entityKind: string | null;
  entityCode: string | null;
  detail: Record<string, unknown>;
}

export interface DirectoryGroup {
  id: string;
  name: string;
  externalId: string | null;
  members: number;
}

export interface DesignerCatalog {
  fieldTypes: string[];
  prefillSources: string[];
  /** The organisation's own profile fields among the sources (requester.custom.<key>). */
  customPrefill?: { source: string; label: string; labelAr: string | null }[];
}

/** What a Studio user may do in an app (the server checks every action again). */
export function can(me: StudioMe | undefined, role: StudioRole, app?: string | null): boolean {
  return !!me?.grants.some((g) => (g.role === role || g.role === 'admin') && (g.appCode === null || g.appCode === app));
}

export const emptyText = (): LocalizedText => ({ en: '', ar: '' });

/** A named approval scenario, its latest versions and the services linked to it (GET /studio/scenarios). */
export interface Scenario {
  code: string;
  name: string;
  appCode: string | null;
  shared: boolean;
  published: {
    versionId: string;
    versionNo: number;
    publishedAt: string | null;
    stages: { name: string; nameAr?: string; slaMinutes?: number; slaPolicyId?: string }[];
  } | null;
  draft: { versionId: string; versionNo: number; changeId: string | null } | null;
  usedBy: { appCode: string; code: string; name: string; nameAr: string | null; versionNo: number; latest: boolean }[];
  canEdit: boolean;
}

/** A named deadline in the shared library (GET /studio/sla-policies). */
export interface SlaPolicy {
  id: string;
  name: string;
  nameAr: string | null;
  targetMinutes: number;
  warningPercent: number;
  /** Approvers added when the deadline passes; null means a reminder only. */
  escalation: ApproverRule[] | null;
  /** After the deadline: remind again every N minutes, up to maxReminders times (null and 0: none). */
  remindEveryMinutes: number | null;
  maxReminders: number;
  active: boolean;
  /** Published approvals with a stage that uses it. */
  usedBy: { code: string; name: string }[];
  version: number;
}

/** A change request's short reference, as people read it (CR-1A2B3C). */
export const changeRef = (id: string) => `CR-${id.slice(-6).toUpperCase()}`;
