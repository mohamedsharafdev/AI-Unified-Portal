import { Text } from '@mantine/core';
import { IconUserShare } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { Delegation } from '../api/types';
import { useUserNames } from '../components/useUserNames';
import { formatDateTime } from './format';
import classes from './Layout.module.css';
import { useSession } from './session';

const live = (d: Delegation, now: number) => !d.revokedAt && Date.parse(d.validFrom) <= now && Date.parse(d.validTo) > now;

/** Delegations in force right now: the one you gave (your approvals go to someone) and those you hold for others. */
export function useDelegationState() {
  const { api, me } = useSession();
  const q = useQuery({
    queryKey: ['delegations'],
    queryFn: () => api.get<Delegation[]>('/delegations'),
    staleTime: 5 * 60_000,
    select: (list) => list.filter((d) => live(d, Date.now())),
  });
  const all = q.data ?? [];
  return {
    given: all.find((d) => d.delegatorId === me.id),
    received: all.filter((d) => d.delegateId === me.id),
  };
}

/** One line in the account panel: who acts for you and until when, or for whom you act. */
export function DelegationStatus({ onPick }: { onPick: () => void }) {
  const { t, i18n } = useTranslation();
  const { given, received } = useDelegationState();
  const nameOf = useUserNames([given?.delegateId, ...received.map((d) => d.delegatorId)]);
  if (!given && !received.length) return null;
  return (
    <Link to="/delegation" className={classes.delegationNote} onClick={onPick}>
      <IconUserShare size={18} stroke={1.7} aria-hidden />
      <span>
        {given && (
          <Text size="sm" fw={600} component="span" display="block">
            {t('header.delegatedTo', { name: nameOf(given.delegateId), date: formatDateTime(given.validTo, i18n.language) })}
          </Text>
        )}
        {received.length > 0 && (
          <Text size="sm" component="span" display="block">
            {t('header.actingFor', { names: received.map((d) => nameOf(d.delegatorId)).join(i18n.language === 'ar' ? '، ' : ', ') })}
          </Text>
        )}
      </span>
    </Link>
  );
}
