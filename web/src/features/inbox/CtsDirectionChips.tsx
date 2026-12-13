import { UnstyledButton } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { formatNumber } from '../../app/format';
import { useSession } from '../../app/session';
import classes from './InboxPage.module.css';

export const DIRECTIONS = ['internal', 'incoming', 'outgoing'] as const;
export type Direction = (typeof DIRECTIONS)[number];

export interface CtsSummary {
  letterId: string;
  direction: Direction;
  referenceNo: string | null;
  ctsState: string;
  purpose: 'action' | 'info' | null;
}

/**
 * What the inbox and lists show for each correspondence item (a letter, or a letter's delivery
 * task) among the given task ids: its direction, official reference and why it is here.
 */
export function useCtsSummaries(ids: string[], enabled = true): Record<string, CtsSummary> {
  const { api } = useSession();
  const sorted = [...new Set(ids)].sort();
  const q = useQuery({
    queryKey: ['cts', 'summaries', sorted],
    enabled: enabled && sorted.length > 0,
    staleTime: 30_000,
    queryFn: async () => {
      const out: Record<string, CtsSummary> = {};
      for (let i = 0; i < sorted.length; i += 200) {
        Object.assign(out, await api.get<Record<string, CtsSummary>>('/cts/summaries', { ids: sorted.slice(i, i + 200).join(',') }));
      }
      return out;
    },
  });
  return q.data ?? {};
}

/** The direction of each correspondence item among the given task ids (for the sub-filter). */
export function useCtsDirections(ids: string[], enabled: boolean): Record<string, Direction> {
  const s = useCtsSummaries(ids, enabled);
  return Object.fromEntries(Object.entries(s).map(([id, x]) => [id, x.direction]));
}

export function directionCounts(ids: string[], directions: Record<string, Direction>): Record<Direction | 'all', number> {
  const out = { all: ids.length, internal: 0, incoming: 0, outgoing: 0 };
  for (const id of ids) {
    const d = directions[id];
    if (d) out[d]++;
  }
  return out;
}

/**
 * The second row under the CTS module chip: internal, incoming and outgoing correspondence.
 * Same chips as the module filter, a size smaller, so the two rows read as one filter.
 */
export function CtsDirectionChips({
  counts,
  value,
  onChange,
}: {
  counts: Record<Direction | 'all', number>;
  value: string;
  onChange: (v: string | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const n = (x: number) => formatNumber(x, i18n.language);
  const chip = (key: Direction | 'all') => (
    <UnstyledButton
      key={key}
      className={classes.dirChip}
      data-on={value === key || undefined}
      aria-pressed={value === key}
      onClick={() => onChange(key === 'all' ? null : key)}
    >
      {t(`inbox.direction.${key}`)}
      <span className={classes.typeCount}>{n(counts[key])}</span>
    </UnstyledButton>
  );
  return (
    <div className={classes.dirChips} role="group" aria-label={t('inbox.direction.label')}>
      {chip('all')}
      {DIRECTIONS.map(chip)}
    </div>
  );
}
