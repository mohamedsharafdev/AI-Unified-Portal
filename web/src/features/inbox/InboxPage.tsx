import { Avatar, Badge, Button, Card, Group, SegmentedControl, Table, Tabs, Text, TextInput, UnstyledButton, VisuallyHidden } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconChecklist, IconClipboardText, IconSearch, IconSend } from '@tabler/icons-react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { type KeyboardEvent, type MouseEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import type { InboxItem, Page, TaskView } from '../../api/types';
import { formatDateTime } from '../../app/format';
import { useSession } from '../../app/session';
import { EmptyState } from '../../components/EmptyState';
import { PageHeader } from '../../components/PageHeader';
import { QueryState } from '../../components/QueryState';
import { StateBadge } from '../../components/StateBadge';
import { useUserNames } from '../../components/useUserNames';
import { RequestView } from '../request/RequestPage';
import classes from './InboxPage.module.css';

type Tab = 'waiting' | 'mine';
type Kind = 'approval' | 'task' | 'mine';
type Filter = 'all' | 'approval' | 'task';

/** One row: a decision someone waits for, work assigned to you, or a request you sent. */
interface Item {
  key: string;
  kind: Kind;
  taskId: string;
  number: string;
  title: string;
  requestedBy: string;
  /** What is asked of you: the approval stage, or nothing for assigned work and your own requests. */
  ask: string | null;
  onBehalfOf: string | null;
  priority: number;
  state: string | null;
  at: string;
}

const PAGE = 25;
/** Waiting longer than this is shown as a nudge (working days are not known here, so calendar days). */
const LONG_WAIT_DAYS = 3;
/** New work arrives while the inbox is open (others submit, the worker opens stages). */
const REFRESH_MS = 30_000;

/**
 * Two halves of the same place: what waits for you (approvals, yours and those you hold as a
 * delegate, and work assigned to you or your groups), and the requests you sent that are still
 * running. On a wide screen the rows are a table and a request opens in a pane beside it,
 * decision buttons included; on a phone the rows are a list and a request opens as its own page.
 */
export function InboxPage() {
  const { t } = useTranslation();
  const { api, language } = useSession();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const openId = params.get('open');
  const tab: Tab = params.get('tab') === 'mine' ? 'mine' : 'waiting';
  const filter = (params.get('show') as Filter | null) ?? 'all';
  const [query, setQuery] = useState('');
  const wide = useMediaQuery('(min-width: 75em)', false, { getInitialValueInEffect: false });
  const listRef = useRef<HTMLDivElement>(null);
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
  const mine = useInfiniteQuery({
    queryKey: ['tasks', 'list', 'open'],
    queryFn: ({ pageParam }) => api.get<Page<TaskView>>('/tasks/mine', { filter: 'open', after: pageParam, limit: PAGE }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 0,
    refetchInterval: REFRESH_MS,
  });
  // Pressing Inbox in the menu while already here (a new navigation to this page) fetches what arrived since.
  const navKey = useLocation().key;
  const { refetch: refetchApprovals } = approvals;
  const { refetch: refetchTasks } = tasks;
  const { refetch: refetchMine } = mine;
  const lastPath = useRef(navKey);
  useEffect(() => {
    if (lastPath.current === navKey) return;
    lastPath.current = navKey;
    if (!new URLSearchParams(window.location.search).has('open')) {
      void refetchApprovals();
      void refetchTasks();
      void refetchMine();
    }
  }, [navKey, refetchApprovals, refetchTasks, refetchMine]);

  const waiting = useMemo<Item[]>(() => {
    const a: Item[] = (approvals.data?.pages.flat() ?? []).map((i) => ({
      key: `a:${i.stepId}`,
      kind: 'approval',
      taskId: i.taskId,
      number: i.number ?? '',
      title: i.shortDescription,
      requestedBy: i.requestedBy,
      ask: (language === 'ar' && i.stageNameAr) || i.stageName,
      onBehalfOf: i.onBehalfOf,
      priority: i.priority,
      state: null,
      at: i.openedAt,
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
      priority: i.priority,
      state: i.state,
      at: i.createdAt,
    }));
    return [...a, ...w].sort((x, y) => y.at.localeCompare(x.at));
  }, [approvals.data, tasks.data, language]);
  const sent = useMemo<Item[]>(
    () =>
      (mine.data?.pages.flatMap((p) => p.items) ?? []).map((i) => ({
        key: `m:${i.id}`,
        kind: 'mine',
        taskId: i.id,
        number: i.number ?? '',
        title: i.shortDescription,
        requestedBy: i.openedBy,
        ask: null,
        onBehalfOf: null,
        priority: i.priority,
        state: i.state,
        at: i.createdAt,
      })),
    [mine.data],
  );

  const nameOf = useUserNames(waiting.flatMap((i) => [i.requestedBy, i.onBehalfOf]));
  const counts = {
    all: waiting.length,
    approval: waiting.filter((i) => i.kind === 'approval').length,
    task: waiting.filter((i) => i.kind === 'task').length,
  };
  const moreWaiting = !!(approvals.hasNextPage || tasks.hasNextPage);
  const moreMine = !!mine.hasNextPage;
  const needle = query.trim().toLowerCase();
  const source = tab === 'mine' ? sent : waiting;
  const shown = source.filter(
    (i) =>
      (tab === 'mine' || filter === 'all' || i.kind === filter) &&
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
      { replace: key !== 'open' },
    );
  const open = (i: Item) => (wide ? setParam('open', i.taskId) : navigate(`/requests/${i.taskId}`));
  // Once open, the pane stays mounted whatever the width (a resize must not throw away a half-typed
  // decision); below the wide breakpoint the CSS stacks it under the list.
  const paneOpen = !!openId;

  // Up and down move between rows; Enter opens (each row's number is a link, so it works without this too).
  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = [...(listRef.current?.querySelectorAll<HTMLAnchorElement>('a[data-row]') ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLAnchorElement);
    const next = rows[Math.min(rows.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (next) {
      e.preventDefault();
      next.focus();
    }
  };

  const queries = tab === 'mine' ? [mine] : [approvals, tasks];
  const loading = queries.some((q) => q.isLoading);
  const error = queries.find((q) => q.error)?.error ?? null;
  const more = tab === 'mine' ? moreMine : moreWaiting;
  const countLabel = (n: number, hasMore: boolean) => (hasMore ? `${n}+` : String(n));

  return (
    <>
      <PageHeader title={t('inbox.title')} subtitle={tab === 'mine' ? t('inbox.mineHint') : t('inbox.hint')} />
      <div className={classes.layout} data-pane={paneOpen || undefined}>
        <section aria-label={tab === 'mine' ? t('inbox.tabs.mine') : t('inbox.listLabel')} className={classes.listColumn}>
          <Card className={classes.panel} p={0}>
            <Tabs value={tab} onChange={(v) => setParam('tab', v === 'mine' ? 'mine' : null)} classNames={{ list: classes.tabs, tab: classes.tab }}>
              <Tabs.List aria-label={t('inbox.tabs.label')}>
                <Tabs.Tab
                  value="waiting"
                  leftSection={<IconChecklist size={18} />}
                  rightSection={<Count n={countLabel(counts.all, moreWaiting)} hot={counts.all > 0} />}
                >
                  {t('inbox.tabs.waiting')}
                </Tabs.Tab>
                <Tabs.Tab value="mine" leftSection={<IconSend size={18} />} rightSection={<Count n={countLabel(sent.length, moreMine)} />}>
                  {t('inbox.tabs.mine')}
                </Tabs.Tab>
              </Tabs.List>
            </Tabs>
            <Group justify="space-between" gap="sm" wrap="wrap" className={classes.toolbar}>
              {tab === 'waiting' ? (
                <SegmentedControl
                  size="xs"
                  value={filter}
                  onChange={(v) => setParam('show', v === 'all' ? null : v)}
                  data={(['all', 'approval', 'task'] as const).map((f) => ({ value: f, label: `${t(`inbox.filter.${f}`)} (${counts[f]})` }))}
                  aria-label={t('inbox.filterLabel')}
                />
              ) : (
                <span />
              )}
              <TextInput
                className={classes.search}
                value={query}
                onChange={(e) => setQuery(e.currentTarget.value)}
                placeholder={t('inbox.searchPlaceholder')}
                aria-label={t('inbox.searchLabel')}
                leftSection={<IconSearch size={16} />}
                size="sm"
              />
            </Group>
            <QueryState isLoading={loading} error={error} retry={() => void queries.forEach((q) => void q.refetch())}>
              {shown.length === 0 ? (
                <EmptyState title={source.length > 0 ? t('inbox.noMatch') : tab === 'mine' ? t('inbox.mineEmpty') : t('inbox.empty')} />
              ) : (
                <div ref={listRef} onKeyDown={onListKey}>
                  {wide ? (
                    <InboxTable tab={tab} items={shown} now={now} openId={paneOpen ? openId : null} nameOf={nameOf} onOpen={open} />
                  ) : (
                    <ul className={classes.list}>
                      {shown.map((i) => (
                        <Row key={i.key} item={i} now={now} selected={paneOpen && openId === i.taskId} nameOf={nameOf} onOpen={open} />
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </QueryState>
            {(more || shown.length > 0) && (
              <Group justify="space-between" className={classes.footer}>
                <Text size="sm" c="var(--app-text-muted)">
                  {t('inbox.shown', { n: shown.length })}
                </Text>
                {more && (
                  <Button
                    variant="default"
                    size="xs"
                    loading={queries.some((q) => q.isFetchingNextPage)}
                    onClick={() => queries.forEach((q) => q.hasNextPage && void q.fetchNextPage())}
                  >
                    {t('lists.loadMore')}
                  </Button>
                )}
              </Group>
            )}
          </Card>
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

function Count({ n, hot }: { n: string; hot?: boolean }) {
  return (
    <Badge size="sm" circle={n.length < 2} variant={hot ? 'filled' : 'light'} color={hot ? 'brand' : 'sand'} className={classes.count}>
      {n}
    </Badge>
  );
}

/** Plain clicks open the preview; Ctrl/Cmd-click and middle-click still open the full page in a new tab. */
const opener = (item: Item, onOpen: (i: Item) => void) => (e: MouseEvent) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  onOpen(item);
};

function InboxTable({
  tab,
  items,
  now,
  openId,
  nameOf,
  onOpen,
}: {
  tab: Tab;
  items: Item[];
  now: number;
  openId: string | null;
  nameOf: (id: string) => string;
  onOpen: (i: Item) => void;
}) {
  const { t, i18n } = useTranslation();
  return (
    <div className={classes.tableWrap}>
      <Table className={classes.table} verticalSpacing="sm" horizontalSpacing="md" highlightOnHover stickyHeader>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>{t('inbox.col.number')}</Table.Th>
            <Table.Th>{t('inbox.col.subject')}</Table.Th>
            {tab === 'waiting' ? (
              <>
                <Table.Th data-col="requester">{t('inbox.col.requester')}</Table.Th>
                <Table.Th data-col="ask">{t('inbox.col.ask')}</Table.Th>
                <Table.Th data-col="priority">{t('inbox.col.priority')}</Table.Th>
                <Table.Th>{t('inbox.col.received')}</Table.Th>
              </>
            ) : (
              <>
                <Table.Th data-col="state">{t('inbox.col.state')}</Table.Th>
                <Table.Th data-col="priority">{t('inbox.col.priority')}</Table.Th>
                <Table.Th>{t('inbox.col.created')}</Table.Th>
              </>
            )}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {items.map((i) => {
            const ms = now - Date.parse(i.at);
            const long = i.kind !== 'mine' && ms >= LONG_WAIT_DAYS * 86_400_000;
            const go = opener(i, onOpen);
            return (
              <Table.Tr key={i.key} className={classes.tr} data-selected={openId === i.taskId || undefined} onClick={go}>
                <Table.Td className={classes.numberCell}>
                  <Link to={`/requests/${i.taskId}`} data-row className={classes.numberLink} aria-current={openId === i.taskId || undefined} onClick={go}>
                    {i.number}
                  </Link>
                </Table.Td>
                <Table.Td className={classes.subjectCell}>
                  <Text span fw={600} size="sm" className={classes.ellipsis}>
                    <bdi>{i.title}</bdi>
                  </Text>
                  {i.onBehalfOf && (
                    <Badge variant="light" color="sand" size="xs" ms={6}>
                      {t('inbox.onBehalfOf', { name: nameOf(i.onBehalfOf) })}
                    </Badge>
                  )}
                </Table.Td>
                {tab === 'waiting' ? (
                  <>
                    <Table.Td data-col="requester">
                      <Group gap={8} wrap="nowrap">
                        <Avatar name={nameOf(i.requestedBy)} color="initials" size={26} aria-hidden />
                        <Text span size="sm" className={classes.ellipsis}>
                          <bdi>{nameOf(i.requestedBy)}</bdi>
                        </Text>
                      </Group>
                    </Table.Td>
                    <Table.Td data-col="ask">
                      <Group gap={6} wrap="nowrap">
                        <span className={classes.kindDot} data-kind={i.kind} aria-hidden />
                        <Text span size="sm" className={classes.ellipsis}>
                          {i.kind === 'approval' ? t('inbox.decideAt', { stage: i.ask }) : t('inbox.assigned')}
                        </Text>
                      </Group>
                    </Table.Td>
                  </>
                ) : (
                  <Table.Td data-col="state">{i.state && <StateBadge state={i.state} />}</Table.Td>
                )}
                <Table.Td data-col="priority">
                  <Priority p={i.priority} />
                </Table.Td>
                <Table.Td className={classes.ageCell}>
                  <Text span size="sm" className={classes.age} data-long={long || undefined} title={formatDateTime(i.at, i18n.language)}>
                    {waited(ms, i18n.language)}
                  </Text>
                </Table.Td>
              </Table.Tr>
            );
          })}
        </Table.Tbody>
      </Table>
    </div>
  );
}

function Priority({ p }: { p: number }) {
  const { t } = useTranslation();
  return (
    <span className={classes.priority} data-p={p}>
      <span className={classes.priorityDot} aria-hidden />
      {t(`inbox.priority.${p}`, { defaultValue: String(p) })}
    </span>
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
  const days = Math.floor((now - Date.parse(item.at)) / 86_400_000);
  const age = waited(now - Date.parse(item.at), i18n.language);
  const Icon = item.kind === 'approval' ? IconChecklist : item.kind === 'mine' ? IconSend : IconClipboardText;
  return (
    <li className={classes.item}>
      <UnstyledButton
        component={Link}
        to={`/requests/${item.taskId}`}
        data-row
        className={classes.row}
        aria-current={selected || undefined}
        onClick={opener(item, onOpen)}
      >
        <span className={classes.kind} data-kind={item.kind} aria-hidden>
          <Icon size={18} />
        </span>
        <span className={classes.main}>
          <span className={classes.titleLine}>
            <Text span fw={600} className={classes.title}>
              <bdi>{item.title}</bdi>
            </Text>
            <Text
              span
              size="sm"
              className={classes.age}
              data-long={(item.kind !== 'mine' && days >= LONG_WAIT_DAYS) || undefined}
              title={formatDateTime(item.at, i18n.language)}
            >
              {age}
            </Text>
          </span>
          <span className={classes.metaLine}>
            <Text span size="sm" ff="monospace" className={classes.number}>
              {item.number}
            </Text>
            {item.kind === 'mine' ? (
              item.state && <StateBadge state={item.state} />
            ) : (
              <Text span size="sm" c="var(--app-text-muted)">
                <bdi>{nameOf(item.requestedBy)}</bdi>
              </Text>
            )}
          </span>
          {item.kind !== 'mine' && (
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
          )}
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
