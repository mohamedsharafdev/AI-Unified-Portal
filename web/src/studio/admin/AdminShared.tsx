import { Anchor, Badge, Group, Text } from '@mantine/core';
import { IconArrowLeft } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useSession } from '../../app/session';
import { can } from '../api';
import { useStudioMe } from '../StudioHome';
import classes from '../Studio.module.css';
import type { OrgUnit, Source } from './peopleApi';

/** Back link shown above the title of every administration screen. */
export function BackTo({ to, label }: { to: string; label: string }) {
  return (
    <Anchor component={Link} to={to} size="sm" c="var(--app-text-muted)">
      <Group gap={4} wrap="nowrap" component="span">
        <IconArrowLeft size={14} className={classes.flipRtl} aria-hidden />
        {label}
      </Group>
    </Anchor>
  );
}

/** Where a value came from: the directory, or set by hand in the Studio. */
export function SourceBadge({ source }: { source: Source }) {
  const { t } = useTranslation();
  return (
    <Badge size="sm" variant="light" color={source === 'manual' ? 'yellow' : 'sand'}>
      {t(`studio.people.source.${source}`)}
    </Badge>
  );
}

export function useUnits() {
  const { api } = useSession();
  return useQuery({ queryKey: ['studio', 'departments'], queryFn: () => api.get<OrgUnit[]>('/studio/departments') });
}

/** People admins are tenant-wide Studio admins; auditors read. */
export function usePeopleAdmin(): { admin: boolean; reader: boolean; loading: boolean } {
  const me = useStudioMe();
  const admin = !!me.data?.grants.some((g) => g.role === 'admin' && !g.appCode);
  const reader = admin || !!me.data?.grants.some((g) => g.role === 'auditor' && !g.appCode);
  return { admin: admin && can(me.data, 'admin'), reader, loading: me.isLoading };
}

export function Muted({ children }: { children: React.ReactNode }) {
  return (
    <Text size="sm" c="var(--app-text-muted)">
      {children}
    </Text>
  );
}
