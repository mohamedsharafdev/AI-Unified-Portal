import { Badge } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { OUTCOME_COLOR, STATE_COLOR } from '../theme/theme';

/** Request state, with the approval outcome when a closed request was rejected. */
export function StateBadge({ state, outcome }: { state: string; outcome?: string | null }) {
  const { t } = useTranslation();
  if (state === 'closed' && outcome && outcome !== 'approved') {
    return <Badge color={OUTCOME_COLOR[outcome] ?? 'sand'}>{t(`outcome.${outcome}`, { defaultValue: outcome })}</Badge>;
  }
  return <Badge color={STATE_COLOR[state] ?? 'sand'}>{t(`state.${state}`, { defaultValue: state })}</Badge>;
}
