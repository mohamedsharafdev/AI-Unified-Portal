/** Response shapes of the API (kept in step with src/platform/*; checked by the e2e gate). */
export interface LocalizedText {
  en: string;
  ar?: string;
}

export interface Me {
  id: string;
  displayName: string;
  email: string;
  locale: 'en' | 'ar' | string;
  companies: { id: string; code: string; name: string }[];
  groups: { id: string; name: string }[];
  roles: string[];
}

export interface DirectoryUser {
  id: string;
  displayName: string;
  email: string;
}

export interface CatalogItem {
  code: string;
  serviceVersionId: string;
  versionNo: number;
  name: string;
  category: string;
  description: string;
  sysClassName: string;
}

export interface FieldSpec {
  key: string;
  type: string;
  label: LocalizedText;
  help?: LocalizedText;
  required: boolean;
  requiredWhen?: string;
  visibleWhen?: string;
  readOnly: boolean;
  default?: unknown;
  config: Record<string, unknown>;
}

export interface FormSchema {
  fields: FieldSpec[];
}

export interface ServiceDetail extends CatalogItem {
  form: FormSchema;
}

export interface TaskView {
  id: string;
  number: string | null;
  sysClassName: string;
  companyId: string;
  state: string;
  priority: number;
  shortDescription: string;
  openedBy: string;
  assignedTo: string | null;
  assignmentGroupId: string | null;
  parentId: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  version: number;
}

export interface TaskDetail extends TaskView {
  request: {
    serviceVersionId: string;
    formVersionId: string;
    formData: Record<string, unknown>;
  } | null;
  service: {
    code: string;
    name: string;
    versionNo: number;
    status: string;
  } | null;
  form: FormSchema | null;
  extension: { currentStage?: string | null; outcome?: string | null } & Record<string, unknown>;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface Counters {
  draft: number;
  open: number;
  completed: number;
  archived: number;
  todo: number;
  inbox: number;
}

export interface InboxItem {
  stepId: string;
  taskId: string;
  number: string | null;
  shortDescription: string;
  sysClassName: string;
  stageKey: string;
  stageName: string;
  openedAt: string;
  onBehalfOf: string | null;
}

export interface ApprovalStage {
  key: string;
  name: string;
  index: number;
  rule: 'any' | 'all';
  approvers: string[];
  commentRequired: { approve: boolean; reject: boolean; return: boolean };
  slaMinutes: number | null;
}

export interface ApprovalView {
  instance: {
    id: string;
    state: string;
    current_stage: number;
    round: number;
    stages: ApprovalStage[];
  };
  steps: {
    id: string;
    stage_index: number;
    stage_key: string;
    round: number;
    rule: string;
    state: string;
    approvers: { user_id: string; pending: boolean; source: string }[];
  }[];
  decisions: {
    actor_id: string;
    on_behalf_of: string | null;
    decision: string;
    comment: string;
    decided_at: string;
  }[];
  myPendingStep: {
    stepId: string;
    stageKey: string;
    onBehalfOf: string | null;
  } | null;
}

export interface Delegation {
  id: string;
  delegatorId: string;
  delegateId: string;
  validFrom: string;
  validTo: string;
  reason: string;
  revokedAt: string | null;
}

export interface SearchResult {
  services: CatalogItem[];
  tasks: Page<TaskView>;
}

export type Decision = 'approve' | 'reject' | 'return' | 'reassign';
