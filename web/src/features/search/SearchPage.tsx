import { Anchor, Button, Card, Center, Group, SegmentedControl, Stack, Text, TextInput, Title } from '@mantine/core';
import { IconSearch, IconUser } from '@tabler/icons-react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import type { CatalogItem, SearchResult } from '../../api/types';
import { formatDate } from '../../app/format';
import { useSession } from '../../app/session';
import { EmptyState } from '../../components/EmptyState';
import { PageHeader } from '../../components/PageHeader';
import { QueryState } from '../../components/QueryState';
import { RecordList } from '../../components/RecordList';
import { StateBadge } from '../../components/StateBadge';
import classes from './SearchPage.module.css';

/** One box for services and requests. Requests: newest first, only those the user may see. */
export function SearchPage() {
  const { t } = useTranslation();
  const { api, language } = useSession();
  const [params, setParams] = useSearchParams();
  const q = (params.get('q') ?? '').trim();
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
    enabled: q.length >= 2,
  });
  const [state, setState] = useState<'any' | 'open' | 'closed'>('any');
  const first = result.data?.pages[0];
  const services: CatalogItem[] = first?.services ?? [];
  const people = first?.people ?? [];
  // Status filter over the loaded requests; "Load more" brings the next page in.
  const tasks = (result.data?.pages.flatMap((p) => p.tasks.items) ?? []).filter((r) =>
    state === 'any' ? true : state === 'closed' ? !!r.closedAt : !r.closedAt,
  );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setParams(text.trim() ? { q: text.trim() } : {});
  };

  return (
    <>
      <PageHeader back={{ to: '/tasks/inbox', label: t('nav.inbox') }} title={q ? t('search.results', { q }) : t('search.title')} />
      <form role="search" onSubmit={submit} className={classes.form}>
        <Group gap="sm" wrap="nowrap">
          <TextInput
            type="search"
            value={text}
            onChange={(e) => setText(e.currentTarget.value)}
            placeholder={t('header.searchPlaceholder')}
            aria-label={t('header.search')}
            leftSection={<IconSearch size={18} />}
            style={{ flex: 1 }}
            autoFocus={!q}
            maxLength={200}
          />
          <Button type="submit">{t('header.search')}</Button>
        </Group>
      </form>
      {q.length > 0 && q.length < 2 && <Text c="var(--app-text-muted)">{t('search.tooShort')}</Text>}
      {q.length >= 2 && (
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
                  <RecordList
                    label={t('search.requests')}
                    headings={{
                      number: t('lists.number'),
                      title: t('lists.description'),
                      status: t('lists.state'),
                      date: t('lists.created'),
                    }}
                    rows={tasks.map((r) => ({
                      id: r.id,
                      href: r.state === 'draft' ? `/drafts/${r.id}` : `/requests/${r.id}`,
                      number: r.number ?? t('lists.unnumbered'),
                      title: r.shortDescription,
                      status: <StateBadge state={r.state} />,
                      date: formatDate(r.createdAt, language),
                    }))}
                  />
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
