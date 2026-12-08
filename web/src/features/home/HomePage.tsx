import { Anchor, Card, Group, SimpleGrid, Stack, Text, TextInput, Title, UnstyledButton } from '@mantine/core';
import { IconArrowNarrowRight, IconInbox, IconSearch } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useDeferredValue, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { CatalogItem, Counters, Page, TaskView } from '../../api/types';
import { formatDate, formatNumber } from '../../app/format';
import { useSession } from '../../app/session';
import { EmptyState } from '../../components/EmptyState';
import { PageHeader } from '../../components/PageHeader';
import { QueryState } from '../../components/QueryState';
import { RecordList } from '../../components/RecordList';
import { StateBadge } from '../../components/StateBadge';
import classes from './HomePage.module.css';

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

  return (
    <>
      <PageHeader title={t('home.greeting', { name: me.displayName.split(' ')[0] })} subtitle={t('home.subtitle')} />

      <Stack gap="xl">
        {waiting > 0 && (
          <Card className={classes.attention} padding={0}>
            <UnstyledButton component={Link} to={counters.data!.inbox > 0 ? '/tasks/inbox' : '/tasks/todo'} className={classes.attentionLink}>
              <IconInbox size={22} aria-hidden />
              <Text fw={500} style={{ flex: 1 }}>
                {t('home.waiting', { count: waiting, n: formatNumber(waiting, language) })}
              </Text>
              <IconArrowNarrowRight size={18} className={classes.arrow} aria-hidden />
            </UnstyledButton>
          </Card>
        )}

        <section aria-labelledby="home-services">
          <Group justify="space-between" align="flex-end" mb="md" gap="sm">
            <Title order={2} id="home-services">
              {t('home.services')}
            </Title>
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
                    <Stack gap="lg">
                      {m.categories.map((c) => (
                        <div key={c.name} role="group" aria-label={c.name}>
                          <Text size="xs" fw={600} c="brand.7" tt="uppercase" lts={0.5} mb={8}>
                            {c.name}
                          </Text>
                          <SimpleGrid cols={{ base: 1, xs: 2, lg: 3 }} spacing="md">
                            {c.services.map((s) => (
                              <ServiceCard key={s.code} s={s} />
                            ))}
                          </SimpleGrid>
                        </div>
                      ))}
                    </Stack>
                  </section>
                ))}
              </Stack>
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

function ServiceCard({ s }: { s: CatalogItem }) {
  const { t } = useTranslation();
  return (
    <Card component={Link} to={`/services/${encodeURIComponent(s.code)}`} className={classes.service} padding="lg">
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
  );
}
