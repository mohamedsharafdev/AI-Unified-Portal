export interface MemoRecipient {
  kind: 'to' | 'cc' | 'designated';
  unitId: string | null;
  userId: string | null;
  partyId: string | null;
  name: string;
  nameAr: string | null;
  readAt: string | null;
  doneAt: string | null;
  /** An external party's copy: when and how it went out. */
  dispatch: { at: string; method: DispatchMethod; note: string; byName: string } | null;
}

export const DISPATCH_METHODS = ['email', 'hand', 'post', 'courier', 'other'] as const;
export type DispatchMethod = (typeof DISPATCH_METHODS)[number];

export interface CtsParty {
  id: string;
  name: string;
  nameAr: string | null;
  kind: string;
  shortCode: string | null;
}

export interface MemoView {
  id: string;
  number: string | null;
  referenceNo: string | null;
  state: string;
  ctsState: 'draft' | 'awaiting_approval' | 'returned' | 'sent' | 'closed' | 'cancelled';
  direction: 'internal' | 'incoming' | 'outgoing';
  subject: string;
  priority: number;
  classification: 'normal' | 'confidential' | 'restricted';
  documentDate: string;
  dueAt: string | null;
  tags: string[];
  /** The Studio flow chosen for this memo; null: the memo service's own. */
  workflowVersionId: string | null;
  from: { unitId: string | null; name: string | null; nameAr: string | null; shortCode: string | null };
  /** Incoming: who sent it, with their own reference and date. */
  external: { partyId: string; name: string; nameAr: string | null; ref: string | null; date: string | null } | null;
  author: { userId: string; name: string };
  /** May the viewer record how a party's copy went out? */
  canDispatch: boolean;
  recipients: MemoRecipient[];
  editable: boolean;
  lock: { userId: string; name: string; mine: boolean; since: string } | null;
  currentVersion: { versionNo: number; createdAt: string; createdBy: string; createdByName: string; source: string } | null;
  createdAt: string;
  /** The viewer's own copy, when the memo was sent to them. */
  myDelivery: { id: string; purpose: 'action' | 'info'; readAt: string | null; doneAt: string | null } | null;
}

export interface FileVersion {
  id: string;
  versionNo: number;
  source: 'template' | 'word' | 'upload' | 'restore' | 'approval';
  fileName: string;
  sizeBytes: number;
  createdBy: string;
  createdAt: string;
}

export interface CtsUnit {
  id: string;
  name: string;
  nameAr: string | null;
  shortCode: string | null;
  parentId: string | null;
  /** The unit's manager: filled in as the designated person when the unit is the recipient. */
  headUserId?: string | null;
}

/** A recipient as the pickers hold it: a department, a person or an external party. */
export type Target = { unitId: string } | { userId: string } | { partyId: string };

export const memoPath = (id: string) => `/memos/${id}`;

/** Priority 1–4 as the memo names it (urgent, high, normal). */
export const priorityKey = (p: number): 'urgent' | 'high' | 'normal' => (p === 1 ? 'urgent' : p === 2 ? 'high' : 'normal');

/** Changes whenever the preview would: the Word version, the printed details, the approvals so far. */
export const previewStamp = (m: MemoView, decisions = 0): string =>
  JSON.stringify([m.currentVersion?.versionNo, m.subject, m.recipients, m.documentDate, m.classification, m.referenceNo, decisions]);

export type JournalKind = 'transfer' | 'sign' | 'copy' | 'remind' | 'consult' | 'complete';

/** The memo's whole record (GET /cts/letters/:id/history): every approval round, its copies, the journal, who opened it. */
export interface MemoHistory {
  stages: { key: string; name: string; nameAr?: string | null }[];
  steps: {
    id: string;
    stageKey: string;
    stageIndex: number;
    round: number;
    state: string;
    openedAt: string | null;
    closedAt: string | null;
    approvers: { userId: string; pending: boolean; openedAt: string | null }[];
  }[];
  decisions: { stepId: string; actorId: string; onBehalfOf: string | null; decision: string; comment: string; at: string }[];
  deliveries: {
    id: string;
    userId: string | null;
    purpose: 'action' | 'info';
    at: string;
    readAt: string | null;
    doneAt: string | null;
    doneBy: string | null;
  }[];
  events: { id: string; kind: JournalKind; actorId: string; people: string[]; purpose: string | null; stageKey: string | null; note: string; at: string }[];
  opened: { userId: string; taskId: string; at: string }[];
}
