import { Badge, Card, Group, Stack, Text, Title, UnstyledButton } from '@mantine/core';
import { IconApps, IconArrowNarrowRight, IconRoute } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useSession } from '../app/session';
import { EmptyState } from '../components/EmptyState';
import { PageHeader } from '../components/PageHeader';
import { QueryState } from '../components/QueryState';
import { can, type StudioApp, type StudioMe } from './api';
import { AdminTiles } from './admin/AdminTiles';
import classes from './Studio.module.css';

export function useStudioMe() {
  const { api } = useSession();
  return useQuery({ queryKey: ['studio', 'me'], queryFn: () => api.get<StudioMe>('/studio/me'), staleTime: 60_000 });
}

/** The Studio's front page: the applications you may design, then administration (people, departments, groups, roles, audit). */
export function StudioHome() {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const me = useStudioMe();
  const apps = useQuery({ queryKey: ['studio', 'apps'], queryFn: () => api.get<StudioApp[]>('/studio/apps') });
  const governance = can(me.data, 'admin') || !!me.data?.grants.some((g) => g.role === 'auditor' && !g.appCode);
  return (
    <>
      <PageHeader
        eyebrow={
          me.data && (
            <Badge color={me.data.environment === 'prod' ? 'red' : 'blue'}>{t('studio.environment', { env: me.data.environment.toUpperCase() })}</Badge>
          )
        }
        title={t('studio.title')}
        subtitle={t('studio.subtitle')}
      />
      <QueryState isLoading={apps.isLoading} error={apps.error} retry={() => void apps.refetch()}>
        {apps.data?.length === 0 ? (
          <EmptyState title={t('studio.noApps')} />
        ) : (
          <div className={classes.tiles}>
            {apps.data?.map((a) => (
              <Card key={a.code} className={classes.panel} padding={0}>
                <UnstyledButton component={Link} to={`/studio/apps/${a.code}`} className={classes.tileLink} p="lg">
                  <Stack gap="xs">
                    <Group justify="space-between" align="flex-start" wrap="nowrap" mb={4}>
                      <span className={classes.appIcon} aria-hidden>
                        <IconApps size={22} stroke={1.7} />
                      </span>
                      <IconArrowNarrowRight size={18} className={`${classes.flipRtl} ${classes.tileArrow}`} aria-hidden />
                    </Group>
                    <Title order={2} size="h3">
                      {(i18n.language === 'ar' && a.nameAr) || a.name}
                    </Title>
                    <Text size="sm" c="var(--app-text-muted)" lineClamp={2}>
                      {a.description}
                    </Text>
                    <Group gap="xs" mt="xs">
                      <Badge color="sand">{t('studio.app.servicesCount', { count: a.services })}</Badge>
                      <Badge color="sand" variant="outline">
                        {a.classes.map((c) => c.numberPrefix).join(' · ')}
                      </Badge>
                      {a.openChanges > 0 && <Badge color="blue">{t('studio.app.openChanges', { count: a.openChanges })}</Badge>}
                    </Group>
                  </Stack>
                </UnstyledButton>
              </Card>
            ))}
            {!!apps.data?.length && (
              <Card className={classes.panel} padding={0}>
                <UnstyledButton component={Link} to="/studio/scenarios" className={classes.tileLink} p="lg">
                  <Stack gap="xs">
                    <Group justify="space-between" align="flex-start" wrap="nowrap" mb={4}>
                      <span className={classes.appIcon} aria-hidden>
                        <IconRoute size={22} stroke={1.7} />
                      </span>
                      <IconArrowNarrowRight size={18} className={`${classes.flipRtl} ${classes.tileArrow}`} aria-hidden />
                    </Group>
                    <Title order={2} size="h3">
                      {t('studio.scenarios.title')}
                    </Title>
                    <Text size="sm" c="var(--app-text-muted)" lineClamp={2}>
                      {t('studio.scenarios.tile')}
                    </Text>
                  </Stack>
                </UnstyledButton>
              </Card>
            )}
          </div>
        )}
      </QueryState>
      {governance && <AdminTiles admin={can(me.data, 'admin')} />}
    </>
  );
}
