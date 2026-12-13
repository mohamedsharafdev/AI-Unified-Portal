export const CTS_CORRESPONDENCE = 'cts_correspondence';
export const CTS_DELIVERY = 'cts_delivery';

/** CTS's own states (app_registry 'cts') and the shared task state each maps to. */
export const CTS_STATES = {
  draft: 'draft',
  awaiting_approval: 'open',
  returned: 'open',
  sent: 'in_progress',
  closed: 'closed',
  cancelled: 'cancelled',
} as const;
export type CtsState = keyof typeof CTS_STATES;

export const CTS_DIRECTIONS = ['internal', 'incoming', 'outgoing'] as const;
export type CtsDirection = (typeof CTS_DIRECTIONS)[number];
