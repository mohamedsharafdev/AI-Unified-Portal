import { Badge } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { OUTCOME_COLOR, STATE_COLOR } from '../theme/theme';

/** A module's own state for a step the platform state does not tell apart (e.g. returned to the requester). */
const DETAIL_STATE: Record<string, { color: string; key: string }> = {
  awaiting_approval: { color: 'brand', key: 'case.state.awaiting_approval' },
  returned: { color: 'yellow', key: 'case.state.returned' },
  fulfilment: { color: 'blue', key: 'case.state.fulfilment' },
};

/** Request state, with the approval outcome when a closed request was rejected. */
export function StateBadge({ state, outcome, detail }: { state: string; outcome?: string | null; detail?: string | null }) {
  const { t } = useTranslation();
  const d = detail ? DETAIL_STATE[detail] : undefined;
  if (d) return <Badge color={d.color}>{t(d.key)}</Badge>;
  if (state === 'closed' && outcome && outcome !== 'approved') {
    return <Badge color={OUTCOME_COLOR[outcome] ?? 'sand'}>{t(`outcome.${outcome}`, { defaultValue: outcome })}</Badge>;
  }
  return <Badge color={STATE_COLOR[state] ?? 'sand'}>{t(`state.${state}`, { defaultValue: state })}</Badge>;
}
