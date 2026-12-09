import { Badge, Button, Card, Center, Group, SegmentedControl, Text, TextInput, UnstyledButton, VisuallyHidden } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconChecklist, IconClipboardText, IconSearch } from '@tabler/icons-react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import type { InboxItem, Page, TaskView } from '../../api/types';
import { formatDateTime } from '../../app/format';
import { useSession } from '../../app/session';
import { EmptyState } from '../../components/EmptyState';
import { PageHeader } from '../../components/PageHeader';
import { QueryState } from '../../components/QueryState';
import { useUserNames } from '../../components/useUserNames';
import { RequestView } from '../request/RequestPage';
import classes from './InboxPage.module.css';

type Kind = 'approval' | 'task';
type Filter = 'all' | Kind;

/** One row of the inbox, whatever it came from: a decision someone waits for, or work assigned to you. */
interface Item {
  key: string;
  kind: Kind;
  taskId: string;
  number: string;
  title: string;
  requestedBy: string;
  /** What is asked of you: the approval stage, or nothing for assigned work. */
  ask: string | null;
  onBehalfOf: string | null;
  receivedAt: string;
}

const PAGE = 25;
/** Waiting longer than this is shown as a nudge (working days are not known here, so calendar days). */
const LONG_WAIT_DAYS = 3;
/** New work arrives while the inbox is open (others submit, the worker opens stages). */
const REFRESH_MS = 30_000;

/**
 * The one place for everything waiting for you: approvals (yours and those you hold as a delegate)
 * and work assigned to you or your groups, from every module. On a wide screen a request opens in a
 * pane beside the list, decision buttons included; on a phone it opens as its own page.
 */
export function InboxPage() {
  const { t } = useTranslation();
  const { api, language } = useSession();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const openId = params.get('open');
  const filter = (params.get('show') as Filter | null) ?? 'all';
  const [query, setQuery] = useState('');
  const wide = useMediaQuery('(min-width: 75em)', false, { getInitialValueInEffect: false });
  const listRef = useRef<HTMLUListElement>(null);
  // Ages are measured from when the list was opened (rows refresh with the data).
  const [now] = useState(() => Date.now());

  const approvals = useInfiniteQuery({
    queryKey: ['tasks', 'inbox'],
    queryFn: ({ pageParam }) => api.get<InboxItem[]>('/workflows/inbox', { limit: PAGE, afterOpenedAt: pageParam?.openedAt, afterStepId: pageParam?.stepId }),
    initialPageParam: undefined as { openedAt: string; stepId: string } | undefined,
    getNextPageParam: (last) => (last.length === PAGE ? { openedAt: last[last.length - 1]!.openedAt, stepId: last[last.length - 1]!.stepId } : undefined),
    staleTime: 0,
    refetchInterval: REFRESH_MS,
  });
  const tasks = useInfiniteQuery({
    queryKey: ['tasks', 'list', 'todo'],
    queryFn: ({ pageParam }) => api.get<Page<TaskView>>('/tasks/todo', { after: pageParam, limit: PAGE }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 0,
    refetchInterval: REFRESH_MS,
  });
  // Pressing Inbox in the menu while already here (a new navigation to this page) fetches what arrived since.
  const navKey = useLocation().key;
  const { refetch: refetchApprovals } = approvals;
  const { refetch: refetchTasks } = tasks;
  const lastPath = useRef(navKey);
  useEffect(() => {
    if (lastPath.current === navKey) return;
    lastPath.current = navKey;
    if (!new URLSearchParams(window.location.search).has('open')) {
      void refetchApprovals();
      void refetchTasks();
    }
  }, [navKey, refetchApprovals, refetchTasks]);

  const all = useMemo<Item[]>(() => {
    const a: Item[] = (approvals.data?.pages.flat() ?? []).map((i) => ({
      key: `a:${i.stepId}`,
      kind: 'approval',
      taskId: i.taskId,
      number: i.number ?? '',
      title: i.shortDescription,
      requestedBy: i.requestedBy,
      ask: (language === 'ar' && i.stageNameAr) || i.stageName,
      onBehalfOf: i.onBehalfOf,
      receivedAt: i.openedAt,
    }));
    const w: Item[] = (tasks.data?.pages.flatMap((p) => p.items) ?? []).map((i) => ({
      key: `t:${i.id}`,
      kind: 'task',
      taskId: i.id,
      number: i.number ?? '',
      title: i.shortDescription,
      requestedBy: i.openedBy,
      ask: null,
      onBehalfOf: null,
      receivedAt: i.createdAt,
    }));
    return [...a, ...w].sort((x, y) => y.receivedAt.localeCompare(x.receivedAt));
  }, [approvals.data, tasks.data, language]);

  const nameOf = useUserNames(all.flatMap((i) => [i.requestedBy, i.onBehalfOf]));
  const counts = { all: all.length, approval: all.filter((i) => i.kind === 'approval').length, task: all.filter((i) => i.kind === 'task').length };
  const needle = query.trim().toLowerCase();
  const shown = all.filter(
    (i) =>
      (filter === 'all' || i.kind === filter) &&
      (!needle || i.number.toLowerCase().includes(needle) || i.title.toLowerCase().includes(needle) || nameOf(i.requestedBy).toLowerCase().includes(needle)),
  );

  const setParam = (key: string, value: string | null) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: key === 'show' },
    );
  const open = (i: Item) => (wide ? setParam('open', i.taskId) : navigate(`/requests/${i.taskId}`));
  // Once open, the pane stays mounted whatever the width (a resize must not throw away a half-typed
  // decision); below the wide breakpoint the CSS stacks it under the list.
  const paneOpen = !!openId;

  // Up and down move between rows; Enter opens (rows are links, so it works without this too).
  const onListKey = (e: KeyboardEvent<HTMLUListElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = [...(listRef.current?.querySelectorAll<HTMLAnchorElement>('a[data-row]') ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLAnchorElement);
    const next = rows[Math.min(rows.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (next) {
      e.preventDefault();
      next.focus();
    }
  };

  const loading = approvals.isLoading || tasks.isLoading;
  const error = approvals.error ?? tasks.error;
  const more = approvals.hasNextPage || tasks.hasNextPage;

  return (
    <>
      <PageHeader title={t('inbox.title')} subtitle={t('inbox.hint')} />
      <div className={classes.layout} data-pane={paneOpen || undefined}>
        <section aria-label={t('inbox.listLabel')} className={classes.listColumn}>
          <Group justify="space-between" gap="sm" mb="md" wrap="wrap">
            <SegmentedControl
              value={filter}
              onChange={(v) => setParam('show', v === 'all' ? null : v)}
              data={(['all', 'approval', 'task'] as const).map((f) => ({ value: f, label: `${t(`inbox.filter.${f}`)} (${counts[f]})` }))}
              aria-label={t('inbox.filterLabel')}
            />
            <TextInput
              className={classes.search}
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
              placeholder={t('inbox.searchPlaceholder')}
              aria-label={t('inbox.searchLabel')}
              leftSection={<IconSearch size={16} />}
            />
          </Group>
          <QueryState isLoading={loading} error={error} retry={() => void (approvals.refetch(), tasks.refetch())}>
            {shown.length === 0 ? (
              <Card className={classes.panel}>
                <EmptyState title={all.length === 0 ? t('inbox.empty') : t('inbox.noMatch')} />
              </Card>
            ) : (
              <Card className={classes.panel} p={0}>
                <ul className={classes.list} ref={listRef} onKeyDown={onListKey}>
                  {shown.map((i) => (
                    <Row key={i.key} item={i} now={now} selected={paneOpen && openId === i.taskId} nameOf={nameOf} onOpen={open} />
                  ))}
                </ul>
              </Card>
            )}
            {more && (
              <Center mt="md">
                <Button
                  variant="default"
                  loading={approvals.isFetchingNextPage || tasks.isFetchingNextPage}
                  onClick={() => {
                    if (approvals.hasNextPage) void approvals.fetchNextPage();
                    if (tasks.hasNextPage) void tasks.fetchNextPage();
                  }}
                >
                  {t('lists.loadMore')}
                </Button>
              </Center>
            )}
          </QueryState>
        </section>
        {paneOpen && (
          <aside className={classes.pane} aria-label={t('inbox.previewLabel')}>
            <RequestView key={openId} id={openId} variant="pane" onClose={() => setParam('open', null)} />
          </aside>
        )}
      </div>
    </>
  );
}

function Row({
  item,
  now,
  selected,
  nameOf,
  onOpen,
}: {
  item: Item;
  now: number;
  selected: boolean;
  nameOf: (id: string) => string;
  onOpen: (i: Item) => void;
}) {
  const { t, i18n } = useTranslation();
  const days = Math.floor((now - Date.parse(item.receivedAt)) / 86_400_000);
  const age = waited(now - Date.parse(item.receivedAt), i18n.language);
  const Icon = item.kind === 'approval' ? IconChecklist : IconClipboardText;
  return (
    <li className={classes.item}>
      <UnstyledButton
        component={Link}
        to={`/requests/${item.taskId}`}
        data-row
        className={classes.row}
        aria-current={selected || undefined}
        onClick={(e) => {
          // Ctrl/Cmd-click and middle-click still open the full page in a new tab.
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          onOpen(item);
        }}
      >
        <span className={classes.kind} data-kind={item.kind} aria-hidden>
          <Icon size={18} />
        </span>
        <span className={classes.main}>
          <span className={classes.titleLine}>
            <Text span fw={600} className={classes.title}>
              <bdi>{item.title}</bdi>
            </Text>
            <Text span size="sm" className={classes.age} data-long={days >= LONG_WAIT_DAYS || undefined} title={formatDateTime(item.receivedAt, i18n.language)}>
              {age}
            </Text>
          </span>
          <span className={classes.metaLine}>
            <Text span size="sm" ff="monospace" className={classes.number}>
              {item.number}
            </Text>
            <Text span size="sm" c="var(--app-text-muted)">
              <bdi>{nameOf(item.requestedBy)}</bdi>
            </Text>
          </span>
          <span className={classes.askLine}>
            <VisuallyHidden>{t(`inbox.kind.${item.kind}`)}: </VisuallyHidden>
            <Text span size="sm">
              {item.kind === 'approval' ? t('inbox.decideAt', { stage: item.ask }) : t('inbox.assigned')}
            </Text>
            {item.onBehalfOf && (
              <Badge variant="light" color="sand" size="sm">
                {t('inbox.onBehalfOf', { name: nameOf(item.onBehalfOf) })}
              </Badge>
            )}
          </span>
        </span>
      </UnstyledButton>
    </li>
  );
}

/** "3 days ago", "2 hours ago", "just now", in the reader's language. */
function waited(ms: number, lng: string): string {
  const minutes = Math.round(ms / 60_000);
  const f = new Intl.RelativeTimeFormat(lng, { numeric: 'auto' });
  if (minutes < 60) return f.format(-Math.max(minutes, 0), 'minute');
  if (minutes < 60 * 24) return f.format(-Math.round(minutes / 60), 'hour');
  return f.format(-Math.floor(minutes / (60 * 24)), 'day');
}
