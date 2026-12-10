export const WORKFLOW_CASE = 'workflow_case';
export const CASE_FULFILMENT = 'case_fulfilment';

/** Case Workflow's own states (app_registry 'cw') and the shared task state each maps to. */
export const CASE_STATES = {
  draft: 'draft',
  awaiting_approval: 'open',
  returned: 'open',
  fulfilment: 'in_progress',
  closed: 'closed',
  cancelled: 'cancelled',
} as const;
export type CaseState = keyof typeof CASE_STATES;
