import { Card, Group, Stack, Text, ThemeIcon, Title, UnstyledButton } from '@mantine/core';
import {
  IconBell,
  IconBuildingCommunity,
  IconBuildingEstate,
  IconChartBar,
  IconFileText,
  IconHistory,
  IconId,
  IconHierarchy2,
  IconShieldLock,
  IconUsers,
  IconUsersGroup,
} from '@tabler/icons-react';
import type { ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useSession } from '../../app/session';
import classes from '../Studio.module.css';

interface AdminArea {
  key: string;
  to: string;
  icon: ComponentType<{ size?: number; stroke?: number }>;
  /** Studio admins only; otherwise admins and auditors. */
  adminOnly?: boolean;
  /** Shown to whoever holds this run-time role (a module's own admin screen). */
  role?: string;
}

/** Administration areas of the Studio (one entry per screen; the order is the order on the Studio page). */
export const ADMIN_AREAS: AdminArea[] = [
  { key: 'dashboard', to: '/studio/dashboard', icon: IconChartBar },
  { key: 'people', to: '/studio/people', icon: IconUsers },
  { key: 'departments', to: '/studio/departments', icon: IconHierarchy2 },
  { key: 'groups', to: '/studio/groups', icon: IconUsersGroup },
  { key: 'profileFields', to: '/studio/profile-fields', icon: IconId },
  { key: 'notifications', to: '/studio/notifications', icon: IconBell, adminOnly: true },
  { key: 'settings', to: '/studio/settings', icon: IconBuildingCommunity, adminOnly: true },
  { key: 'memoTemplates', to: '/studio/memo-templates', icon: IconFileText, adminOnly: true },
  { key: 'parties', to: '/studio/parties', icon: IconBuildingEstate, role: 'cts.admin' },
  { key: 'studioRoles', to: '/studio/roles', icon: IconShieldLock },
  { key: 'audit', to: '/studio/audit', icon: IconHistory },
];

export function AdminTiles({ admin }: { admin: boolean }) {
  const { t } = useTranslation();
  const { me } = useSession();
  const areas = ADMIN_AREAS.filter((a) => (a.role ? me.roles.includes(a.role) : admin || !a.adminOnly));
  return (
    <Stack gap="sm" mt="xl" component="section" aria-labelledby="studio-admin">
      <Title order={2} size="h3" id="studio-admin">
        {t('studio.admin.title')}
      </Title>
      <div className={classes.adminTiles}>
        {areas.map((a) => (
          <Card key={a.key} className={classes.panel} padding={0}>
            <UnstyledButton component={Link} to={a.to} className={classes.tileLink} p="md">
              <Group gap="sm" wrap="nowrap" align="flex-start">
                <ThemeIcon variant="light" size={40} radius="md" aria-hidden>
                  <a.icon size={22} stroke={1.6} />
                </ThemeIcon>
                <Stack gap={2} miw={0}>
                  <Text fw={600}>{t(`studio.admin.${a.key}`)}</Text>
                  <Text size="sm" c="var(--app-text-muted)" lineClamp={2}>
                    {t(`studio.admin.${a.key}Hint`)}
                  </Text>
                </Stack>
              </Group>
            </UnstyledButton>
          </Card>
        ))}
      </div>
    </Stack>
  );
}
