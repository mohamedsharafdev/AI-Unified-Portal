import { Anchor, Badge, Button, Card, Center, Group, SegmentedControl, Stack, Text, TextInput, Title } from '@mantine/core';
import { IconSearch, IconSparkles, IconUser } from '@tabler/icons-react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import type { AiStatus, AskResult, CatalogItem, SearchResult, TaskView } from '../../api/types';
import { formatDate } from '../../app/format';
import { useSession } from '../../app/session';
import { EmptyState } from '../../components/EmptyState';
import { PageHeader } from '../../components/PageHeader';
import { QueryState } from '../../components/QueryState';
import { RecordList } from '../../components/RecordList';
import { StateBadge } from '../../components/StateBadge';
import { useCtsSummaries } from '../inbox/CtsDirectionChips';
import classes from './SearchPage.module.css';

/** One box for services and requests. Requests: newest first, only those the user may see. */
export function SearchPage() {
  const { t } = useTranslation();
  const { api, language } = useSession();
  const [params, setParams] = useSearchParams();
  const q = (params.get('q') ?? '').trim();
  const aiMode = params.get('ai') === '1';
  const ai = useQuery({ queryKey: ['ai', 'status'], queryFn: () => api.get<AiStatus>('/ai/status'), staleTime: 300_000 });
  const asked = useQuery({
    queryKey: ['search', 'ask', q, language],
    queryFn: () => api.get<AskResult>('/search/ask', { q }),
    enabled: aiMode && q.length >= 3,
    staleTime: 60_000,
    retry: false,
  });
  const [text, setText] = useState(q);
  // A new query in the URL (header search, back button) replaces what is typed here.
  const [shownQ, setShownQ] = useState(q);
  if (shownQ !== q) {
    setShownQ(q);
    setText(q);
  }

  const result = useInfiniteQuery({
    queryKey: ['search', q, language],
    queryFn: ({ pageParam }) => api.get<SearchResult>('/search', { q, after: pageParam, limit: 20 }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.tasks.nextCursor ?? undefined,
    enabled: !aiMode && q.length >= 2,
  });
  const [state, setState] = useState<'any' | 'open' | 'closed'>('any');
  const first = result.data?.pages[0];
  const services: CatalogItem[] = first?.services ?? [];
  const people = first?.people ?? [];
  // Status filter over the loaded requests; "Load more" brings the next page in.
  const tasks = (result.data?.pages.flatMap((p) => p.tasks.items) ?? []).filter((r) =>
    state === 'any' ? true : state === 'closed' ? !!r.closedAt : !r.closedAt,
  );

  // Memos are known by their official reference: show it beside the number.
  const memoRefs = useCtsSummaries(tasks.filter((r) => r.sysClassName.startsWith('cts')).map((r) => r.id));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setParams(text.trim() ? { q: text.trim() } : {});
  };
  const askAi = () => {
    if (text.trim()) setParams({ q: text.trim(), ai: '1' });
  };
  const rowsOf = (items: TaskView[]) =>
    items.map((r) => ({
      id: r.id,
      href: r.state === 'draft' ? `/drafts/${r.id}` : `/requests/${r.id}`,
      number: memoRefs[r.id]?.referenceNo ?? r.number ?? t('lists.unnumbered'),
      title: r.shortDescription,
      meta: memoRefs[r.id]?.referenceNo ? r.number : undefined,
      status: <StateBadge state={r.state} />,
      date: formatDate(r.createdAt, language),
    }));
  const headings = { number: t('lists.number'), title: t('lists.description'), status: t('lists.state'), date: t('lists.created') };
  const f = asked.data?.filters;
  const understood = f
    ? [
        f.words && t('search.ai.words', { v: f.words }),
        f.state && t('search.ai.state', { v: t(`search.ai.states.${f.state}`) }),
        f.requester && t('search.ai.requester', { v: f.requester }),
        f.from && t('search.ai.from', { v: formatDate(f.from, language) }),
        f.to && t('search.ai.to', { v: formatDate(f.to, language) }),
      ].filter((x): x is string => !!x)
    : [];

  return (
    <>
      <PageHeader back={{ to: '/tasks/inbox', label: t('nav.inbox') }} title={q ? t('search.results', { q }) : t('search.title')} />
      <form role="search" onSubmit={submit} className={classes.form}>
        <Group gap="sm" wrap="wrap">
          <TextInput
            type="search"
            value={text}
            onChange={(e) => setText(e.currentTarget.value)}
            placeholder={t('header.searchPlaceholder')}
            aria-label={t('header.search')}
            leftSection={<IconSearch size={18} />}
            style={{ flex: '1 1 16rem' }}
            autoFocus={!q}
            maxLength={200}
          />
          <Button type="submit" variant={aiMode ? 'default' : 'filled'}>
            {t('header.search')}
          </Button>
          {ai.data?.ready && (
            <Button type="button" variant={aiMode ? 'filled' : 'light'} leftSection={<IconSparkles size={16} />} onClick={askAi}>
              {t('search.askAi')}
            </Button>
          )}
        </Group>
      </form>
      {aiMode && q.length > 0 && q.length < 3 && <Text c="var(--app-text-muted)">{t('search.tooShort')}</Text>}
      {aiMode && q.length >= 3 && (
        <QueryState isLoading={asked.isLoading} error={asked.error} retry={() => void asked.refetch()}>
          <section aria-labelledby="search-ai">
            <Group gap="xs" mb="sm" wrap="wrap">
              <IconSparkles size={18} color="var(--mantine-color-brand-6)" aria-hidden />
              <Title order={2} size="h3" id="search-ai">
                {t('search.ai.title')}
              </Title>
            </Group>
            <Group gap={6} mb="md" wrap="wrap" aria-label={t('search.ai.understood')}>
              <Text size="sm" c="var(--app-text-muted)">
                {t('search.ai.understood')}
              </Text>
              {understood.length ? (
                understood.map((u) => (
                  <Badge key={u} variant="light" radius="sm" tt="none" fw={500}>
                    {u}
                  </Badge>
                ))
              ) : (
                <Text size="sm">{t('search.ai.everything')}</Text>
              )}
            </Group>
            {asked.data && asked.data.tasks.length === 0 ? (
              <Card className={classes.panel}>
                <EmptyState title={t('search.ai.none')} icon={<IconSparkles size={24} stroke={1.5} />} />
              </Card>
            ) : (
              <RecordList label={t('search.ai.title')} headings={headings} rows={rowsOf(asked.data?.tasks ?? [])} />
            )}
            <Text size="xs" c="var(--app-text-muted)" mt="sm">
              {t('search.ai.note')}
            </Text>
          </section>
        </QueryState>
      )}
      {!aiMode && q.length > 0 && q.length < 2 && <Text c="var(--app-text-muted)">{t('search.tooShort')}</Text>}
      {!aiMode && q.length >= 2 && (
        <QueryState isLoading={result.isLoading} error={result.error} retry={() => void result.refetch()}>
          {services.length === 0 && tasks.length === 0 && people.length === 0 && state === 'any' ? (
            <Card className={classes.panel}>
              <EmptyState title={t('search.none', { q })} icon={<IconSearch size={24} stroke={1.5} />} />
            </Card>
          ) : (
            <Stack gap="xl">
              {services.length > 0 && (
                <section aria-labelledby="search-services">
                  <Title order={2} size="h3" mb="sm" id="search-services">
                    {t('search.services')}
                  </Title>
                  <Card className={classes.panel} padding={0}>
                    <Stack component="ul" gap={0} className={classes.services}>
                      {services.map((s) => (
                        <li key={s.code}>
                          <Anchor component={Link} to={`/services/${encodeURIComponent(s.code)}`} className={classes.service} underline="never">
                            <Text fw={500}>{s.name}</Text>
                            <Text size="sm" c="var(--app-text-muted)" lineClamp={1}>
                              {s.category} · <bdi>{s.description}</bdi>
                            </Text>
                          </Anchor>
                        </li>
                      ))}
                    </Stack>
                  </Card>
                </section>
              )}
              {people.length > 0 && (
                <section aria-labelledby="search-people">
                  <Title order={2} size="h3" mb="sm" id="search-people">
                    {t('search.people')}
                  </Title>
                  <Group gap="xs">
                    {people.map((p) => (
                      <Button key={p.id} variant="default" radius="xl" leftSection={<IconUser size={16} />} onClick={() => setParams({ q: p.displayName })}>
                        {t('search.requestsBy', { name: p.displayName })}
                      </Button>
                    ))}
                  </Group>
                </section>
              )}
              {(tasks.length > 0 || state !== 'any') && (
                <section aria-labelledby="search-requests">
                  <Group justify="space-between" mb="sm" wrap="wrap" gap="sm">
                    <Title order={2} size="h3" id="search-requests">
                      {t('search.requests')}
                    </Title>
                    <SegmentedControl
                      size="xs"
                      value={state}
                      onChange={(v) => setState(v as typeof state)}
                      aria-label={t('search.filterLabel')}
                      data={[
                        { value: 'any', label: t('search.anyState') },
                        { value: 'open', label: t('search.open') },
                        { value: 'closed', label: t('search.closed') },
                      ]}
                    />
                  </Group>
                  {first?.match === 'close' && (
                    <Text size="sm" c="var(--app-text-muted)" mb="sm">
                      {t('search.close', { q })}
                    </Text>
                  )}
                  <RecordList label={t('search.requests')} headings={headings} rows={rowsOf(tasks)} />
                  {result.hasNextPage && (
                    <Center mt="md">
                      <Button variant="default" onClick={() => void result.fetchNextPage()} loading={result.isFetchingNextPage}>
                        {t('lists.loadMore')}
                      </Button>
                    </Center>
                  )}
                </section>
              )}
            </Stack>
          )}
        </QueryState>
      )}
    </>
  );
}
