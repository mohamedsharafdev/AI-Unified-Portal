import { Anchor, Box, Button, Card, Chip, Group, SimpleGrid, Stack, Text, ThemeIcon, Title } from '@mantine/core';
import { IconArrowNarrowRight, IconChecks, IconFileText, IconInbox, IconSend } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { CatalogItem, Counters, Page, TaskView } from '../../api/types';
import { formatDate } from '../../app/format';
import { useSession } from '../../app/session';
import { EmptyState } from '../../components/EmptyState';
import { QueryState } from '../../components/QueryState';
import { RecordList } from '../../components/RecordList';
import { StateBadge } from '../../components/StateBadge';
import classes from './HomePage.module.css';
import { categoryAccent, serviceIcon } from './serviceIcon';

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

  const counters = useQuery({ queryKey: ['counters'], queryFn: () => api.get<Counters>('/tasks/counters') });
  const c = counters.data;

  const all = services.data ?? [];
  const categories = [...new Set(all.map((s) => s.category))].sort((a, b) => a.localeCompare(b, language));
  const shown = category ? all.filter((s) => s.category === category) : all;

  return (
    <>
      <Box component="section" className={classes.hero} aria-labelledby="home-title">
        <HeroRings />
        <Stack gap={6} className={classes.heroText}>
          <Text className={classes.heroDate}>{formatDate(new Date().toISOString(), language)}</Text>
          <Title order={1} id="home-title" className={classes.heroTitle}>
            {t('home.greeting', { name: me.displayName.split(' ')[0] })}
          </Title>
          <Text className={classes.heroSubtitle}>{t('home.subtitle')}</Text>
          {c && c.inbox > 0 && (
            <Group gap="sm" mt="sm" wrap="wrap">
              <Text className={classes.heroPending}>{t('home.pending', { count: c.inbox })}</Text>
              <Button component={Link} to="/tasks/inbox" size="sm" radius="xl" color="gold.4" c="var(--app-navy)">
                {t('home.review')}
              </Button>
            </Group>
          )}
        </Stack>
      </Box>

      <SimpleGrid cols={{ base: 2, md: 4 }} spacing="md" className={classes.stats} aria-label={t('home.stats')}>
        <Stat to="/tasks/inbox" label={t('home.statInbox')} value={c?.inbox} color="brand" icon={<IconInbox size={22} stroke={1.7} />} />
        <Stat to="/tasks/open" label={t('home.statOpen')} value={c?.open} color="lagoon" icon={<IconSend size={22} stroke={1.7} className={classes.flip} />} />
        <Stat to="/tasks/draft" label={t('home.statDraft')} value={c?.draft} color="gold" icon={<IconFileText size={22} stroke={1.7} />} />
        <Stat to="/tasks/completed" label={t('home.statCompleted')} value={c?.completed} color="green" icon={<IconChecks size={22} stroke={1.7} />} />
      </SimpleGrid>

      <Stack gap="xl">
        <section aria-labelledby="home-services">
          <Group justify="space-between" mb="sm" gap="sm">
            <div>
              <Title order={2} id="home-services">
                {t('home.services')}
              </Title>
              <Text size="sm" c="var(--app-text-muted)">
                {t('home.servicesHint')}
              </Text>
            </div>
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
                    <ServiceCard key={s.code} service={s} accent={categoryAccent(s.category, categories)} cta={t('service.start')} />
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

function ServiceCard({ service: s, accent, cta }: { service: CatalogItem; accent: string; cta: string }) {
  return (
    <Card component={Link} to={`/services/${encodeURIComponent(s.code)}`} className={classes.service} padding="lg">
      <Group justify="space-between" align="flex-start" mb="md" wrap="nowrap">
        <ThemeIcon size={48} radius="md" variant="light" color={accent} aria-hidden>
          {serviceIcon(s.code, s.category)}
        </ThemeIcon>
        <Text span size="xs" fw={600} className={classes.category}>
          {s.category}
        </Text>
      </Group>
      <Text fw={600} size="lg" mb={4}>
        {s.name}
      </Text>
      <Text size="sm" c="var(--app-text-muted)" lineClamp={2} mb="md">
        <bdi>{s.description}</bdi>
      </Text>
      <Group gap={6} mt="auto" c="brand.7" className={classes.cta}>
        <Text size="sm" fw={600}>
          {cta}
        </Text>
        <IconArrowNarrowRight size={16} className={classes.arrow} aria-hidden />
      </Group>
    </Card>
  );
}

function Stat({ to, label, value, color, icon }: { to: string; label: string; value: number | undefined; color: string; icon: ReactNode }) {
  return (
    <Card component={Link} to={to} className={classes.stat} padding="md">
      <Group gap="sm" wrap="nowrap" align="center">
        <ThemeIcon size={44} radius="xl" variant="light" color={color} aria-hidden>
          {icon}
        </ThemeIcon>
        <div style={{ minWidth: 0 }}>
          <Text className={classes.statValue}>{value ?? '–'}</Text>
          <Text size="sm" c="var(--app-text-muted)" lh={1.3}>
            {label}
          </Text>
        </div>
      </Group>
    </Card>
  );
}

/** The logo's three interlocking rings, drawn as outlines on the banner's end side (decoration only). */
function HeroRings() {
  return (
    <svg className={classes.rings} viewBox="0 0 240 200" aria-hidden focusable="false">
      <circle cx="120" cy="70" r="56" className={classes.ringGold} />
      <circle cx="84" cy="128" r="56" className={classes.ringWhite} />
      <circle cx="156" cy="128" r="56" className={classes.ringTeal} />
    </svg>
  );
}
