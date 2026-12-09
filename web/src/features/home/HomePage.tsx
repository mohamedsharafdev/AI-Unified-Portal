import { Anchor, Button, Card, Group, SimpleGrid, Stack, Text, Title } from '@mantine/core';
import { IconArrowNarrowRight, IconChecks, IconFileText, IconInbox, IconSend } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { CatalogItem, Counters, Page, TaskView } from '../../api/types';
import { formatDate, formatNumber } from '../../app/format';
import { useSession } from '../../app/session';
import { EmptyState } from '../../components/EmptyState';
import { QueryState } from '../../components/QueryState';
import { RecordList } from '../../components/RecordList';
import { StateBadge } from '../../components/StateBadge';
import classes from './HomePage.module.css';
import { ServiceCatalog } from './ServiceCatalog';
import { serviceIcon } from './serviceIcon';

/**
 * Home: the one place to start any request. Every service the user may request,
 * by module then category, with search (names, descriptions and the words people
 * use for a service, in both languages); what waits for the user; their latest requests.
 */
export function HomePage() {
  const { t } = useTranslation();
  const { api, me, language } = useSession();
  const services = useQuery({
    queryKey: ['catalog', language],
    queryFn: () => api.get<CatalogItem[]>('/catalog/services'),
  });
  const recent = useQuery({
    queryKey: ['tasks', 'open', 'recent'],
    queryFn: () => api.get<Page<TaskView>>('/tasks/mine', { filter: 'open', limit: 5 }),
  });
  // Same query as the menu's counts (shared cache, no extra request).
  const counters = useQuery({ queryKey: ['counters'], queryFn: () => api.get<Counters>('/tasks/counters'), refetchInterval: 60_000 });

  const all = useMemo(() => services.data ?? [], [services.data]);
  const waiting = (counters.data?.inbox ?? 0) + (counters.data?.todo ?? 0);

  const c = counters.data;
  // Quick shortcuts: the first services in the catalog order, so the most common ones are one click away.
  const shortcuts = all.slice(0, 3);
  const hour = new Date().getHours();
  const dayPart = hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening';

  return (
    <>
      <section className={classes.hero} aria-labelledby="home-title">
        <HeroRings />
        <div className={classes.heroText}>
          <Text className={classes.heroEyebrow}>
            {t(`home.dayPart.${dayPart}`)} · {formatDate(new Date().toISOString(), language)}
          </Text>
          <Title order={1} id="home-title" className={classes.heroTitle}>
            {t('home.greeting', { name: me.displayName.split(' ')[0] })}
          </Title>
          <Text className={classes.heroSubtitle}>
            {waiting > 0 ? t('home.waiting', { count: waiting, n: formatNumber(waiting, language) }) : t('home.allClear')}
          </Text>
          {waiting > 0 && (
            <Button
              component={Link}
              to={c!.inbox > 0 ? '/tasks/inbox' : '/tasks/todo'}
              className={classes.heroAction}
              rightSection={<IconArrowNarrowRight size={18} className={classes.flip} />}
            >
              {t('home.review')}
            </Button>
          )}
        </div>
        {shortcuts.length > 0 && (
          <nav className={classes.shortcuts} aria-labelledby="home-shortcuts">
            <Text id="home-shortcuts" className={classes.heroLabel}>
              {t('home.shortcuts')}
            </Text>
            <Group gap="sm" wrap="wrap">
              {shortcuts.map((s) => (
                <Button
                  key={s.code}
                  component={Link}
                  to={`/services/${encodeURIComponent(s.code)}`}
                  variant="white"
                  className={classes.shortcut}
                  aria-label={t('home.startShortcut', { name: s.name })}
                  leftSection={serviceIcon(`${s.code} ${s.category} ${(s.keywords ?? []).join(' ')}`, 18)}
                >
                  {s.name}
                </Button>
              ))}
            </Group>
          </nav>
        )}
      </section>

      <SimpleGrid cols={{ base: 2, md: 4 }} spacing="md" mb="xl" className={classes.stats} aria-label={t('home.stats')}>
        <Stat
          to="/tasks/inbox"
          label={t('home.statWaiting')}
          value={c ? c.inbox + c.todo : undefined}
          tone="brand"
          icon={<IconInbox size={22} stroke={1.7} />}
          lng={language}
        />
        <Stat
          to="/tasks/open"
          label={t('home.statOpen')}
          value={c?.open}
          tone="teal"
          icon={<IconSend size={22} stroke={1.7} className={classes.flip} />}
          lng={language}
        />
        <Stat to="/tasks/draft" label={t('home.statDraft')} value={c?.draft} tone="yellow" icon={<IconFileText size={22} stroke={1.7} />} lng={language} />
        <Stat
          to="/tasks/completed"
          label={t('home.statCompleted')}
          value={c?.completed}
          tone="green"
          icon={<IconChecks size={22} stroke={1.7} />}
          lng={language}
        />
      </SimpleGrid>

      <Stack gap="xl">
        <ServiceCatalog />

        <section aria-labelledby="home-recent">
          <Group justify="space-between" align="flex-end" mb="md">
            <div>
              <Title order={2} id="home-recent">
                {t('home.recent')}
              </Title>
              <Text size="sm" c="var(--app-text-muted)">
                {t('home.recentHint')}
              </Text>
            </div>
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

/** One figure under the welcome card; the whole tile opens its list. */
function Stat({ to, label, value, tone, icon, lng }: { to: string; label: string; value: number | undefined; tone: string; icon: ReactNode; lng: string }) {
  return (
    <Card component={Link} to={to} className={classes.stat} padding="md">
      <span className={classes.statIcon} data-tone={tone} aria-hidden>
        {icon}
      </span>
      <span>
        <Text component="span" display="block" className={classes.statValue}>
          {value === undefined ? '–' : formatNumber(value, lng)}
        </Text>
        <Text component="span" display="block" size="sm" c="var(--app-text-muted)" lh={1.3}>
          {label}
        </Text>
      </span>
    </Card>
  );
}

/** The logo's three interlocking rings, drawn as outlines at the welcome card's far end (decoration only). */
function HeroRings() {
  return (
    <svg className={classes.rings} viewBox="0 0 240 200" aria-hidden focusable="false">
      <circle cx="120" cy="70" r="56" className={classes.ringGold} />
      <circle cx="84" cy="128" r="56" className={classes.ringWhite} />
      <circle cx="156" cy="128" r="56" className={classes.ringTeal} />
    </svg>
  );
}
