import { Badge, Card, Group, Stack, Text, Title } from '@mantine/core';
import { IconRoute } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../app/session';
import { QueryState } from '../../components/QueryState';
import classes from '../Studio.module.css';
import { Muted } from './AdminShared';

interface Via {
  type: 'user' | 'group' | 'role' | 'manager' | 'department_head';
  label: string | null;
}
interface Matrix {
  definitionId: string;
  code: string;
  name: string;
  versionNo: number;
  status: 'published' | 'draft';
  stages: { key: string; name: string; nameAr: string | null; where: 'stage' | 'route' | 'escalation'; via: Via[] }[];
}
interface Matrices {
  matrices: Matrix[];
  stageCount: number;
}

/** Every approval flow (matrix) a person appears in, the stage, and how they got there: named, group, role or position. */
export function PersonMatrices({ userId }: { userId: string }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const q = useQuery({ queryKey: ['studio', 'person', userId, 'matrices'], queryFn: () => api.get<Matrices>(`/workflows/matrices/person/${userId}`) });
  const lng = i18n.language;
  const how = (v: Via) =>
    v.type === 'manager'
      ? t('studio.people.matrices.via.manager', { count: Number(v.label) })
      : t(`studio.people.matrices.via.${v.type}`, { name: v.label ?? '' });
  return (
    <Card className={classes.panel} id="matrices">
      <Stack gap="sm">
        <Group justify="space-between" gap="sm" wrap="nowrap">
          <Group gap={8} wrap="nowrap">
            <IconRoute size={20} aria-hidden />
            <Title order={2} size="h4">
              {t('studio.people.matrices.title')}
            </Title>
          </Group>
          {q.data && (
            <Badge size="lg" variant="light" color={q.data.matrices.length ? 'brand' : 'gray'}>
              {t('studio.people.matrices.count', { count: q.data.matrices.length })}
            </Badge>
          )}
        </Group>
        <QueryState isLoading={q.isLoading} error={q.error} retry={() => void q.refetch()}>
          {q.data && q.data.matrices.length === 0 && <Muted>{t('studio.people.matrices.none')}</Muted>}
          {q.data && q.data.matrices.length > 0 && (
            <Stack gap="sm">
              <Text size="sm" c="var(--app-text-muted)">
                {t('studio.people.matrices.summary', { stages: q.data.stageCount, count: q.data.matrices.length })}
              </Text>
              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 10 }}>
                {q.data.matrices.map((m) => (
                  <li key={m.definitionId}>
                    <Card withBorder padding="sm" bg="var(--app-canvas)">
                      <Stack gap={6}>
                        <Group justify="space-between" gap="xs" wrap="nowrap">
                          <Text fw={600} truncate="end" miw={0}>
                            <bdi>{m.name}</bdi>
                          </Text>
                          <Badge size="sm" variant="light" color={m.status === 'published' ? 'green' : 'sand'}>
                            {t(`studio.people.matrices.status.${m.status}`, { no: m.versionNo })}
                          </Badge>
                        </Group>
                        {m.stages.map((s, i) => (
                          <Group key={`${s.key}-${s.where}-${i}`} gap={8} wrap="wrap">
                            <Text size="sm" fw={500}>
                              <bdi>{(lng === 'ar' && s.nameAr) || s.name}</bdi>
                            </Text>
                            {s.where !== 'stage' && (
                              <Badge size="xs" variant="outline" color="gray">
                                {t(`studio.people.matrices.where.${s.where}`)}
                              </Badge>
                            )}
                            <Text size="xs" c="var(--app-text-muted)">
                              {s.via.map(how).join(' · ')}
                            </Text>
                          </Group>
                        ))}
                      </Stack>
                    </Card>
                  </li>
                ))}
              </ul>
            </Stack>
          )}
        </QueryState>
      </Stack>
    </Card>
  );
}
