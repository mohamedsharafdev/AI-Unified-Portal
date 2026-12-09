import { Anchor, Button, Card, Group, SimpleGrid, Stack, Text, TextInput, Title, UnstyledButton } from '@mantine/core';
import { IconArrowNarrowRight, IconChecks, IconFileText, IconInbox, IconSearch, IconSend } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useDeferredValue, useMemo, useState } from 'react';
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
import { serviceIcon } from './serviceIcon';

/** Folds case, Arabic diacritics and letter variants, so "اجازة" finds "إجازة" and "Leave" finds "leave". */
const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD') // splits accents and hamza from their letters (أ → ا + mark)
    .replace(/\p{M}/gu, '') // drops the marks: diacritics, hamza, tashkeel
    .replace(/ـ/g, '') // tatweel
    .replace(/ى/g, 'ي') // alef maksura → ya
    .replace(/ة/g, 'ه'); // ta marbuta → ha

interface CategoryGroup {
  name: string;
  services: CatalogItem[];
}
interface ModuleGroup {
  code: string;
  name: string;
  categories: CategoryGroup[];
}

/** Services grouped by module, then by category; the server already left out what the user may not request. */
function group(items: CatalogItem[], lng: string, other: string): ModuleGroup[] {
  const modules = new Map<string, ModuleGroup>();
  for (const s of items) {
    const code = s.module?.code ?? '';
    const m = modules.get(code) ?? { code, name: s.module?.name ?? other, categories: [] };
    modules.set(code, m);
    let c = m.categories.find((x) => x.name === s.category);
    if (!c) m.categories.push((c = { name: s.category, services: [] }));
    c.services.push(s);
  }
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, lng);
  return [...modules.values()].sort(byName).map((m) => ({ ...m, categories: m.categories.sort(byName) }));
}

/**
 * Home: the one place to start any request. Every service the user may request,
 * by module then category, with search (names, descriptions and the words people
 * use for a service, in both languages); what waits for the user; their latest requests.
 */
export function HomePage() {
  const { t } = useTranslation();
  const { api, me, language } = useSession();
  const [query, setQuery] = useState('');
  const q = useDeferredValue(query);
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
  const shown = useMemo(() => {
    const words = fold(q).split(/\s+/).filter(Boolean);
    if (!words.length) return all;
    return all.filter((s) => {
      const text = fold([s.name, s.description, s.category, s.module?.name ?? '', ...(s.keywords ?? [])].join(' '));
      return words.every((w) => text.includes(w));
    });
  }, [all, q]);
  const groups = useMemo(() => group(shown, language, t('home.otherServices')), [shown, language, t]);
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
        <section aria-labelledby="home-services">
          <Group justify="space-between" align="flex-end" mb="md" gap="sm">
            <div>
              <Title order={2} id="home-services">
                {t('home.services')}
              </Title>
              <Text size="sm" c="var(--app-text-muted)">
                {t('home.servicesHint')}
              </Text>
            </div>
            {all.length > 0 && (
              <TextInput
                type="search"
                value={query}
                onChange={(e) => setQuery(e.currentTarget.value)}
                placeholder={t('home.searchPlaceholder')}
                aria-label={t('home.searchServices')}
                leftSection={<IconSearch size={16} />}
                className={classes.search}
              />
            )}
          </Group>
          <QueryState isLoading={services.isLoading} error={services.error} retry={() => void services.refetch()}>
            {all.length === 0 ? (
              <Card className={classes.panel}>
                <EmptyState title={t('home.noServices')} />
              </Card>
            ) : shown.length === 0 ? (
              <Card className={classes.panel}>
                <EmptyState title={t('home.noMatch', { q })} hint={t('home.noMatchHint')} />
              </Card>
            ) : (
              <Stack gap="xl" aria-live="polite">
                {groups.map((m) => (
                  <section key={m.code} aria-labelledby={`module-${m.code}`}>
                    <Title order={3} size="h4" id={`module-${m.code}`} mb="sm" className={classes.module}>
                      {m.name}
                    </Title>
                    <div className={classes.categories}>
                      {m.categories.map((c) => (
                        <Card key={c.name} className={classes.category} padding={0} component="section" aria-label={c.name}>
                          <Text size="xs" fw={600} c="brand.7" tt="uppercase" lts={0.5} className={classes.categoryName}>
                            {c.name}
                          </Text>
                          <ul className={classes.serviceList}>
                            {c.services.map((s) => (
                              <li key={s.code}>
                                <ServiceLink s={s} />
                              </li>
                            ))}
                          </ul>
                        </Card>
                      ))}
                    </div>
                  </section>
                ))}
              </Stack>
            )}
          </QueryState>
        </section>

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

/** One service: name and what it is for; the whole row starts the request. */
function ServiceLink({ s }: { s: CatalogItem }) {
  return (
    <UnstyledButton component={Link} to={`/services/${encodeURIComponent(s.code)}`} className={classes.service}>
      <span className={classes.serviceIcon} aria-hidden>
        {serviceIcon(`${s.code} ${s.category} ${(s.keywords ?? []).join(' ')}`)}
      </span>
      <span className={classes.serviceText}>
        <Text fw={600} component="span" display="block">
          {s.name}
        </Text>
        {s.description && (
          <Text size="sm" c="var(--app-text-muted)" lineClamp={2} component="span" display="block">
            <bdi>{s.description}</bdi>
          </Text>
        )}
      </span>
      <IconArrowNarrowRight size={18} className={classes.arrow} aria-hidden />
    </UnstyledButton>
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
