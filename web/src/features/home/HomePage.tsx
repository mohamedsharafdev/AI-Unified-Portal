import { Anchor, Card, Chip, Group, SimpleGrid, Stack, Text, Title } from '@mantine/core';
import { IconArrowNarrowRight } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { CatalogItem, Page, TaskView } from '../../api/types';
import { formatDate } from '../../app/format';
import { useSession } from '../../app/session';
import { EmptyState } from '../../components/EmptyState';
import { PageHeader } from '../../components/PageHeader';
import { QueryState } from '../../components/QueryState';
import { RecordList } from '../../components/RecordList';
import { StateBadge } from '../../components/StateBadge';
import classes from './HomePage.module.css';

export function HomePage() {
  const { t } = useTranslation();
  const { api, me, language } = useSession();
  const [category, setCategory] = useState<string>('');
  const services = useQuery({
    queryKey: ['catalog', language],
    queryFn: () => api.get<CatalogItem[]>('/catalog/services'),
  });
  const recent = useQuery({
    queryKey: ['tasks', 'open', 'recent'],
    queryFn: () => api.get<Page<TaskView>>('/tasks/mine', { filter: 'open', limit: 5 }),
  });

  const all = services.data ?? [];
  const categories = [...new Set(all.map((s) => s.category))].sort((a, b) => a.localeCompare(b, language));
  const shown = category ? all.filter((s) => s.category === category) : all;

  return (
    <>
      <PageHeader title={t('home.greeting', { name: me.displayName.split(' ')[0] })} subtitle={t('home.subtitle')} />

      <Stack gap="xl">
        <section aria-labelledby="home-services">
          <Group justify="space-between" mb="sm" gap="sm">
            <Title order={2} id="home-services">
              {t('home.services')}
            </Title>
          </Group>
          <QueryState isLoading={services.isLoading} error={services.error} retry={() => void services.refetch()}>
            {all.length === 0 ? (
              <Card className={classes.panel}>
                <EmptyState title={t('home.noServices')} />
              </Card>
            ) : (
              <>
                {categories.length > 1 && (
                  <Chip.Group value={category} onChange={(v) => setCategory(v as string)}>
                    <Group gap="xs" mb="md" role="group" aria-label={t('home.filterServices')}>
                      <Chip value="" variant="light" size="sm">
                        {t('home.allCategories')}
                      </Chip>
                      {categories.map((c) => (
                        <Chip key={c} value={c} variant="light" size="sm">
                          {c}
                        </Chip>
                      ))}
                    </Group>
                  </Chip.Group>
                )}
                <SimpleGrid cols={{ base: 1, xs: 2, lg: 3 }} spacing="md">
                  {shown.map((s) => (
                    <Card key={s.code} component={Link} to={`/services/${encodeURIComponent(s.code)}`} className={classes.service} padding="lg">
                      <Text size="xs" fw={600} c="brand.7" tt="uppercase" lts={0.5} mb={6}>
                        {s.category}
                      </Text>
                      <Text fw={600} size="lg" mb={4}>
                        {s.name}
                      </Text>
                      <Text size="sm" c="var(--app-text-muted)" lineClamp={2} mb="md">
                        <bdi>{s.description}</bdi>
                      </Text>
                      <Group gap={6} mt="auto" c="brand.7" className={classes.cta}>
                        <Text size="sm" fw={500}>
                          {t('service.start')}
                        </Text>
                        <IconArrowNarrowRight size={16} className={classes.arrow} aria-hidden />
                      </Group>
                    </Card>
                  ))}
                </SimpleGrid>
              </>
            )}
          </QueryState>
        </section>

        <section aria-labelledby="home-recent">
          <Group justify="space-between" mb="sm">
            <Title order={2} id="home-recent">
              {t('home.recent')}
            </Title>
            <Anchor component={Link} to="/tasks/open" size="sm">
              {t('home.seeAll')}
            </Anchor>
          </Group>
          <QueryState isLoading={recent.isLoading} error={recent.error} retry={() => void recent.refetch()}>
            {recent.data && recent.data.items.length > 0 ? (
              <RecordList
                label={t('home.recent')}
                headings={{
                  number: t('lists.number'),
                  title: t('lists.description'),
                  status: t('lists.state'),
                  date: t('lists.created'),
                }}
                rows={recent.data.items.map((r) => ({
                  id: r.id,
                  href: `/requests/${r.id}`,
                  number: r.number ?? t('lists.unnumbered'),
                  title: r.shortDescription,
                  status: <StateBadge state={r.state} />,
                  date: formatDate(r.createdAt, language),
                }))}
              />
            ) : (
              <Card className={classes.panel}>
                <EmptyState title={t('lists.open.empty')} hint={t('lists.open.hint')} />
              </Card>
            )}
          </QueryState>
        </section>
      </Stack>
    </>
  );
}
