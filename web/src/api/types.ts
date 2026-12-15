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
  /** The application (module) the service belongs to. */
  module?: { code: string; name: string };
  /** Words and synonyms people use for the service, both languages (catalog search). */
  keywords?: string[];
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
  /** Auto-filled from the requester's profile (SSO), e.g. requester.employeeId; read-only. */
  prefill?: string;
  /** Filled in the browser from an invoice attached in an earlier attachment field. */
  fromInvoice?: { attachment: string; read: 'seller' | 'vatNumber' | 'date' | 'total' | 'vat' | 'invoiceNumber' | 'label'; anchors?: string[] };
  /** Desktop width: half or a third of the row (full when absent); phones show one per row. */
  width?: 'half' | 'third';
  config: Record<string, unknown>;
}

/** Who sees and edits which field: at submit, per approval stage, and by run-time role. */
export interface FormAccess {
  submit?: { hidden?: string[] };
  stages?: Record<string, { editable?: string[]; required?: string[]; hidden?: string[] }>;
  roles?: Record<string, string[]>;
}

export interface FormSchema {
  fields: FieldSpec[];
  access?: FormAccess;
}

/** A field as the server resolved it for this user (auto-filled values included). */
export interface ResolvedField {
  key: string;
  visible: boolean;
  required: boolean;
  prefill?: string;
  value?: unknown;
}

export interface ServiceDetail extends CatalogItem {
  form: FormSchema;
  fields: ResolvedField[];
}

export interface AttachmentView {
  id: string;
  taskId: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  status: 'awaiting_upload' | 'scanning' | 'clean' | 'infected' | 'scan_error' | string;
  createdAt: string;
}

/** A field of a Case Workflow request as the current user may see and change it. */
export interface FieldAccess {
  key: string;
  visible: boolean;
  editable: boolean;
  required: boolean;
  value?: unknown;
}

export interface CaseStage {
  stepId: string;
  stageKey: string;
  stageName: string;
  round: number;
  assignees: string[];
  openedAt: string;
  decision: 'approved' | 'rejected' | 'returned' | 'cancelled' | null;
  decidedBy: string | null;
  onBehalfOf: string | null;
  comment: string;
  decidedAt: string | null;
  dueAt: string | null;
  breached: boolean;
}

export interface FulfilmentItemView {
  taskId: string;
  number: string | null;
  itemKey: string;
  title: LocalizedText;
  instructions: LocalizedText | null;
  assignmentGroupId: string | null;
  state: string;
  outcome: 'done' | 'not_done' | null;
  note: string;
  completedBy: string | null;
  closedAt: string | null;
}

export type CaseState = 'draft' | 'awaiting_approval' | 'returned' | 'fulfilment' | 'closed' | 'cancelled';

export interface CaseView {
  task: TaskDetail;
  caseState: CaseState;
  viewer: 'requester' | 'approver' | 'reader';
  stageKey: string | null;
  fields: FieldAccess[];
  stages: CaseStage[];
  fulfilment: FulfilmentItemView[];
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
  /** Work for me only: not opened since it reached me. */
  unread?: boolean;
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
  /** Work waiting for me that I have not opened since it reached me (Self portal's number). */
  unread: number;
}

export interface InboxItem {
  stepId: string;
  taskId: string;
  number: string | null;
  shortDescription: string;
  sysClassName: string;
  stageKey: string;
  stageName: string;
  stageNameAr?: string | null;
  openedAt: string;
  onBehalfOf: string | null;
  requestedBy: string;
  priority: number;
  /** The stage's deadline (stage SLA); null when the stage has none. */
  slaStartedAt: string | null;
  slaWarningAt: string | null;
  slaDueAt: string | null;
  /** Not opened by me since it reached me. */
  unread?: boolean;
}

/** The current user's decisions: per day for the last 7 days, and this month's on-time share. */
export interface MyDecisions {
  days: { date: string; count: number }[];
  month: { decided: number; withDeadline: number; onTime: number };
}

export interface ApprovalStage {
  key: string;
  name: string;
  nameAr?: string;
  index: number;
  rule: 'any' | 'all';
  approvers: string[];
  commentRequired: { approve: boolean; reject: boolean; return: boolean };
  /** Per action: no comment box, a box to fill if wished, or a box that must be filled (set in the Studio). */
  commentMode?: Partial<Record<CommentAction, CommentMode>>;
  slaMinutes: number | null;
}

export type CommentAction = 'approve' | 'reject' | 'return' | 'assign' | 'copy';
export type CommentMode = 'off' | 'shown' | 'required';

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

export interface PersonHit {
  id: string;
  displayName: string;
}

export interface SearchResult {
  services: CatalogItem[];
  people: PersonHit[];
  tasks: Page<TaskView>;
  /** How the requests matched: words, part of a number, or close matches (nothing matched exactly). */
  match: 'text' | 'number' | 'close';
}

export type Decision = 'approve' | 'reject' | 'return' | 'reassign';

/** A service with how much it is used across the organisation (counts only). */
export interface PopularService extends CatalogItem {
  /** Requests sent in the last 30 days. */
  recent: number;
  /** Requests sent in the 30 days before that. */
  previous: number;
  /** Usual hours from sending to closing (median, last 90 days), or null when none closed yet. */
  medianHours: number | null;
  /** How often the current user sent it. */
  mine: number;
}

export type AiProvider = 'off' | 'anthropic' | 'azure_openai';

export interface AiStatus {
  provider: AiProvider;
  ready: boolean;
  available: { anthropic: boolean; azure_openai: boolean };
  version: number;
}

export interface AskResult {
  filters: { words: string | null; state: 'open' | 'closed' | 'draft' | null; requester: string | null; from: string | null; to: string | null };
  tasks: TaskView[];
}

export interface ScanSettings {
  serviceCode: string;
  enabled: boolean;
  autoSend: boolean;
  aiReady: boolean;
  version: number;
}

export interface ScannedField {
  value: string | number | boolean;
  confidence: number;
  quote: string | null;
}

export interface ScanResult {
  fields: Record<string, ScannedField>;
  asked: number;
  autoSend: boolean;
}

/** One approve, reject or return by the current user, with where the request stands now (GET /workflows/my-actions). */
export interface MyAction {
  decisionId: string;
  decision: 'approve' | 'reject' | 'return';
  comment: string;
  decidedAt: string;
  stageName: string;
  stageNameAr: string | null;
  taskId: string;
  number: string | null;
  title: string;
  requester: string;
  outcome: 'running' | 'approved' | 'rejected' | 'returned' | 'cancelled';
  currentStageName: string | null;
  currentStageNameAr: string | null;
  closedAt: string | null;
}
