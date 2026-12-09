import {
  ActionIcon,
  Avatar,
  Badge,
  Button,
  Card,
  Checkbox,
  Group,
  Popover,
  Table,
  Tabs,
  Text,
  Textarea,
  TextInput,
  Tooltip,
  UnstyledButton,
  VisuallyHidden,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconArrowBackUp, IconCheck, IconChecklist, IconClipboardText, IconSearch, IconSend, IconX } from '@tabler/icons-react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { type KeyboardEvent, type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import type { InboxItem, Page, TaskView } from '../../api/types';
import { formatDateTime } from '../../app/format';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { ApiError } from '../../api/client';
import { EmptyState } from '../../components/EmptyState';
import { PageHeader } from '../../components/PageHeader';
import { QueryState } from '../../components/QueryState';
import { StateBadge } from '../../components/StateBadge';
import { useUserNames } from '../../components/useUserNames';
import { RequestView } from '../request/RequestPage';
import classes from './InboxPage.module.css';

type Tab = 'waiting' | 'mine';
type Kind = 'approval' | 'task' | 'mine';

/** One row: a decision someone waits for, work assigned to you, or a request you sent. */
interface Item {
  key: string;
  kind: Kind;
  /** The task class (each module's own type: a request, a fulfilment task, a ticket...). */
  sysClassName: string;
  /** The approval step to decide (decisions only). */
  stepId?: string;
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
/** A quick decision waits this long before it is sent, so Undo really undoes it. */
const UNDO_MS = 5_000;

type QuickDecision = 'approve' | 'reject' | 'done';
interface Pending {
  item: Item;
  decision: QuickDecision;
  comment: string;
  timer: number;
}

/** The type a row belongs to: a decision, or the module's own task class. New modules add a type here by registering a class. */
const typeOf = (i: Item) => (i.kind === 'approval' ? 'approval' : i.sysClassName);
const CASE = 'workflow_case';
const FULFILMENT = 'case_fulfilment';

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
  const filter = params.get('show') ?? 'all';
  const qc = useQueryClient();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<Map<string, Pending>>(new Map());
  const pendingRef = useRef(pending);
  useEffect(() => {
    pendingRef.current = pending;
  }, [pending]);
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
      sysClassName: i.sysClassName,
      stepId: i.stepId,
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
      sysClassName: i.sysClassName,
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
        sysClassName: i.sysClassName,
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
  // One chip per type present, in a stable order: decisions first, then each module's task class.
  const types = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of waiting) m.set(typeOf(i), (m.get(typeOf(i)) ?? 0) + 1);
    return [...m.entries()].sort(([a], [b]) => (a === 'approval' ? -1 : b === 'approval' ? 1 : a.localeCompare(b)));
  }, [waiting]);
  const counts = { all: waiting.length };
  const longWaits = waiting.filter((i) => now - Date.parse(i.at) >= LONG_WAIT_DAYS * 86_400_000).length;
  const moreWaiting = !!(approvals.hasNextPage || tasks.hasNextPage);
  const moreMine = !!mine.hasNextPage;
  const needle = query.trim().toLowerCase();
  const source = tab === 'mine' ? sent : waiting;
  const shown = source.filter(
    (i) =>
      (tab === 'mine' || filter === 'all' || typeOf(i) === filter) &&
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

  // Quick decisions: held for a few seconds (Undo), then sent; the row shows the outcome meanwhile.
  const commit = useCallback(
    async (p: Pending) => {
      const { item, decision, comment } = p;
      try {
        if (decision === 'done') {
          await api.post(`/case-workflow/fulfilment/${item.taskId}/complete`, { outcome: 'done', note: '' }, crypto.randomUUID());
        } else {
          await api.post(
            item.sysClassName === CASE ? `/case-workflow/cases/${item.taskId}/decisions` : `/workflows/${item.taskId}/decisions`,
            { stepId: item.stepId, decision, comment: comment.trim() || undefined },
            crypto.randomUUID(),
          );
        }
      } catch (e) {
        const needsPage = e instanceof ApiError && (e.fieldErrors.length > 0 || e.status === 400 || e.status === 422);
        notify(needsPage ? t('inbox.quick.needsPage', { number: item.number }) : t('inbox.quick.failed', { number: item.number }), 'red');
      } finally {
        setPending((m) => {
          const n = new Map(m);
          n.delete(item.key);
          return n;
        });
        await qc.invalidateQueries({ queryKey: ['tasks'] });
        await qc.invalidateQueries({ queryKey: ['counters'] });
      }
    },
    [api, qc, t],
  );
  const decide = useCallback(
    (items: Item[], decision: QuickDecision, comment = '') => {
      // Timers start outside the state update (an updater may run twice and must stay pure).
      const fresh = items
        .filter((item) => !pendingRef.current.has(item.key))
        .map((item) => {
          const p: Pending = { item, decision, comment, timer: 0 };
          p.timer = window.setTimeout(() => void commit(p), UNDO_MS);
          return p;
        });
      setPending((m) => {
        const n = new Map(m);
        for (const p of fresh) n.set(p.item.key, p);
        return n;
      });
      setSelected(new Set());
    },
    [commit],
  );
  const undo = (key: string) =>
    setPending((m) => {
      const p = m.get(key);
      if (p) window.clearTimeout(p.timer);
      const n = new Map(m);
      n.delete(key);
      return n;
    });
  // Leaving the inbox sends what is still waiting (the user did not undo it).
  useEffect(
    () => () => {
      for (const p of pendingRef.current.values()) {
        window.clearTimeout(p.timer);
        void commit(p);
      }
    },
    [commit],
  );
  const toggle = (key: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  // Keyboard: J/K or the arrows move between rows, A approves, R rejects (asks for a reason),
  // X selects, Enter opens (each row's number is a link, so it works without this too).
  const [rejectKey, setRejectKey] = useState<string | null>(null);
  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('textarea, input:not([type=checkbox])')) return;
    const rows = [...(listRef.current?.querySelectorAll<HTMLAnchorElement>('a[data-row]') ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLAnchorElement);
    const key = e.key.toLowerCase();
    if (key === 'arrowdown' || key === 'arrowup' || key === 'j' || key === 'k') {
      const next = rows[Math.min(rows.length - 1, Math.max(0, at + (key === 'arrowdown' || key === 'j' ? 1 : -1)))];
      if (next) {
        e.preventDefault();
        next.focus();
      }
      return;
    }
    const item = at >= 0 ? shown.find((i) => i.key === rows[at]!.dataset.key) : undefined;
    if (!item || e.metaKey || e.ctrlKey || e.altKey) return;
    if (key === 'a' && item.kind === 'approval') {
      e.preventDefault();
      decide([item], 'approve');
      rows[at + 1]?.focus();
    } else if (key === 'r' && item.kind === 'approval') {
      e.preventDefault();
      setRejectKey(item.key);
    } else if (key === 'x' && item.kind === 'approval') {
      e.preventDefault();
      toggle(item.key);
    }
  };

  const selectable = shown.filter((i) => i.kind === 'approval' && !pending.has(i.key));
  const chosen = selectable.filter((i) => selected.has(i.key));
  const quick: QuickProps = { pending, selected, rejectKey, setRejectKey, toggle, decide, undo };

  const queries = tab === 'mine' ? [mine] : [approvals, tasks];
  const loading = queries.some((q) => q.isLoading);
  const error = queries.find((q) => q.error)?.error ?? null;
  const more = tab === 'mine' ? moreMine : moreWaiting;
  const countLabel = (n: number, hasMore: boolean) => (hasMore ? `${n}+` : String(n));

  return (
    <>
      <PageHeader title={t('inbox.title')} subtitle={tab === 'mine' ? t('inbox.mineHint') : t('inbox.hint')} />
      {!loading && (
        <div className={classes.tiles} role="region" aria-label={t('inbox.tile.label')} tabIndex={0}>
          <Card className={classes.tile} p="md">
            <Text size="sm" c="dimmed">
              {t('inbox.tile.waiting')}
            </Text>
            <Text className={classes.tileNumber}>{countLabel(counts.all, moreWaiting)}</Text>
            <div className={classes.stack} aria-hidden>
              {types.map(([k, n]) => (
                <i key={k} data-type={k} style={{ flex: n }} />
              ))}
            </div>
            <Text size="xs" c="dimmed">
              {types.map(([k, n]) => `${n} ${t(`inbox.type.${k}`, { defaultValue: t('inbox.type.other') })}`).join(' · ') || t('inbox.empty')}
            </Text>
          </Card>
          <Card className={classes.tile} p="md">
            <Text size="sm" c="dimmed">
              {t('inbox.tile.long', { days: LONG_WAIT_DAYS })}
            </Text>
            <Text className={classes.tileNumber} data-bad={longWaits > 0 || undefined}>
              {longWaits}
            </Text>
            <Text size="xs" c="dimmed">
              {longWaits ? t('inbox.tile.longHint') : t('inbox.tile.longNone')}
            </Text>
          </Card>
          <Card className={classes.tile} p="md">
            <Text size="sm" c="dimmed">
              {t('inbox.tile.mine')}
            </Text>
            <Text className={classes.tileNumber}>{countLabel(sent.length, moreMine)}</Text>
            <Text size="xs" c="dimmed">
              {t('inbox.tile.mineHint')}
            </Text>
          </Card>
        </div>
      )}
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
                <Group gap={6} wrap="wrap" role="group" aria-label={t('inbox.filterLabel')}>
                  {[['all', counts.all] as const, ...types].map(([k, n]) => (
                    <UnstyledButton
                      key={k}
                      className={classes.typeChip}
                      data-on={filter === k || undefined}
                      aria-pressed={filter === k}
                      onClick={() => setParam('show', k === 'all' ? null : k)}
                    >
                      {k !== 'all' && <span className={classes.typeDot} data-type={k} aria-hidden />}
                      {k === 'all' ? t('inbox.type.all') : t(`inbox.type.${k}`, { defaultValue: t('inbox.type.other') })}
                      <span className={classes.typeCount}>{n}</span>
                    </UnstyledButton>
                  ))}
                </Group>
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
            {tab === 'waiting' && selectable.length > 0 && (
              <Group gap="sm" className={classes.bulk} wrap="nowrap">
                <Checkbox
                  size="xs"
                  checked={chosen.length > 0 && chosen.length === selectable.length}
                  indeterminate={chosen.length > 0 && chosen.length < selectable.length}
                  onChange={() => setSelected(chosen.length === selectable.length ? new Set() : new Set(selectable.map((i) => i.key)))}
                  aria-label={t('inbox.bulk.selectAll')}
                />
                <Text size="sm" c="dimmed">
                  {chosen.length ? t('inbox.bulk.selected', { n: chosen.length }) : t('inbox.bulk.hint')}
                </Text>
                <Group gap={8} ms="auto" wrap="nowrap">
                  <Button size="xs" variant="light" leftSection={<IconCheck size={15} />} disabled={!chosen.length} onClick={() => decide(chosen, 'approve')}>
                    {t('inbox.bulk.approve')}
                  </Button>
                  <BulkReject disabled={!chosen.length} onConfirm={(c) => decide(chosen, 'reject', c)} />
                </Group>
              </Group>
            )}
            <QueryState isLoading={loading} error={error} retry={() => void queries.forEach((q) => void q.refetch())}>
              {shown.length === 0 ? (
                <EmptyState title={source.length > 0 ? t('inbox.noMatch') : tab === 'mine' ? t('inbox.mineEmpty') : t('inbox.empty')} />
              ) : (
                <div ref={listRef} onKeyDown={onListKey}>
                  {wide ? (
                    <InboxTable tab={tab} items={shown} now={now} openId={paneOpen ? openId : null} nameOf={nameOf} onOpen={open} quick={quick} />
                  ) : (
                    <ul className={classes.list}>
                      {shown.map((i) => (
                        <Row key={i.key} item={i} now={now} selected={paneOpen && openId === i.taskId} nameOf={nameOf} onOpen={open} quick={quick} />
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
                {tab === 'waiting' && wide && (
                  <Text size="xs" c="dimmed" className={classes.keys}>
                    <kbd>J</kbd>
                    <kbd>K</kbd> {t('inbox.keys.move')} · <kbd>A</kbd> {t('inbox.keys.approve')} · <kbd>R</kbd> {t('inbox.keys.reject')} · <kbd>Enter</kbd>{' '}
                    {t('inbox.keys.open')}
                  </Text>
                )}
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
  quick,
}: {
  tab: Tab;
  items: Item[];
  now: number;
  openId: string | null;
  nameOf: (id: string) => string;
  onOpen: (i: Item) => void;
  quick: QuickProps;
}) {
  const { t, i18n } = useTranslation();
  const cols = tab === 'waiting' ? 8 : 5;
  return (
    <div className={classes.tableWrap}>
      <Table className={classes.table} verticalSpacing="sm" horizontalSpacing="md" highlightOnHover stickyHeader>
        <Table.Thead>
          <Table.Tr>
            {tab === 'waiting' && (
              <Table.Th w={40}>
                <VisuallyHidden>{t('inbox.bulk.select')}</VisuallyHidden>
              </Table.Th>
            )}
            <Table.Th>{t('inbox.col.number')}</Table.Th>
            <Table.Th>{t('inbox.col.subject')}</Table.Th>
            {tab === 'waiting' ? (
              <>
                <Table.Th data-col="requester">{t('inbox.col.requester')}</Table.Th>
                <Table.Th data-col="ask">{t('inbox.col.ask')}</Table.Th>
                <Table.Th data-col="priority">{t('inbox.col.priority')}</Table.Th>
                <Table.Th data-col="age">{t('inbox.col.received')}</Table.Th>
                <Table.Th ta="end">{t('inbox.col.quick')}</Table.Th>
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
            const p = quick.pending.get(i.key);
            if (p)
              return (
                <Table.Tr key={i.key} className={classes.doneRow} data-decision={p.decision}>
                  <Table.Td colSpan={cols}>
                    <Done p={p} onUndo={() => quick.undo(i.key)} />
                  </Table.Td>
                </Table.Tr>
              );
            return (
              <Table.Tr
                key={i.key}
                className={classes.tr}
                data-selected={openId === i.taskId || undefined}
                data-checked={quick.selected.has(i.key) || undefined}
                onClick={go}
              >
                {tab === 'waiting' && (
                  <Table.Td onClick={(e) => e.stopPropagation()}>
                    {i.kind === 'approval' && (
                      <Checkbox
                        size="xs"
                        checked={quick.selected.has(i.key)}
                        onChange={() => quick.toggle(i.key)}
                        aria-label={t('inbox.bulk.selectOne', { number: i.number })}
                      />
                    )}
                  </Table.Td>
                )}
                <Table.Td className={classes.numberCell}>
                  <TypeBadge item={i} />
                  <Link
                    to={`/requests/${i.taskId}`}
                    data-row
                    data-key={i.key}
                    className={classes.numberLink}
                    aria-current={openId === i.taskId || undefined}
                    onClick={go}
                  >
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
                <Table.Td className={classes.ageCell} data-col="age">
                  <Text span size="sm" className={classes.age} data-long={long || undefined} title={formatDateTime(i.at, i18n.language)}>
                    {waited(ms, i18n.language)}
                  </Text>
                </Table.Td>
                {tab === 'waiting' && (
                  <Table.Td onClick={(e) => e.stopPropagation()}>
                    <QuickActions item={i} quick={quick} />
                  </Table.Td>
                )}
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
  quick,
}: {
  item: Item;
  now: number;
  selected: boolean;
  nameOf: (id: string) => string;
  onOpen: (i: Item) => void;
  quick: QuickProps;
}) {
  const { t, i18n } = useTranslation();
  const p = quick.pending.get(item.key);
  if (p)
    return (
      <li className={classes.item} data-decision={p.decision}>
        <Done p={p} onUndo={() => quick.undo(item.key)} />
      </li>
    );
  const days = Math.floor((now - Date.parse(item.at)) / 86_400_000);
  const age = waited(now - Date.parse(item.at), i18n.language);
  const Icon = item.kind === 'approval' ? IconChecklist : item.kind === 'mine' ? IconSend : IconClipboardText;
  return (
    <li className={classes.item}>
      <UnstyledButton
        component={Link}
        to={`/requests/${item.taskId}`}
        data-row
        data-key={item.key}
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
      {item.kind !== 'mine' && (
        <div className={classes.rowQuick}>
          <QuickActions item={item} quick={quick} />
        </div>
      )}
    </li>
  );
}

interface QuickProps {
  pending: Map<string, Pending>;
  selected: Set<string>;
  rejectKey: string | null;
  setRejectKey: (k: string | null) => void;
  toggle: (k: string) => void;
  decide: (items: Item[], d: QuickDecision, comment?: string) => void;
  undo: (k: string) => void;
}

/** The kind of item, so requests, tasks and (later) tickets read apart at a glance. */
function TypeBadge({ item }: { item: Item }) {
  const { t } = useTranslation();
  const k = item.kind === 'mine' ? item.sysClassName : typeOf(item);
  return (
    <span className={classes.typeBadge} data-type={k}>
      {t(`inbox.typeOne.${k}`, { defaultValue: t('inbox.typeOne.other') })}
    </span>
  );
}

/** ✓ and ✗ for a decision (✗ asks for the reason first); "Mark done" for a fulfilment task. */
function QuickActions({ item, quick }: { item: Item; quick: QuickProps }) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  if (item.kind === 'task' && item.sysClassName === FULFILMENT)
    return (
      <Group justify="flex-end">
        <Button size="compact-sm" variant="light" color="gold.8" leftSection={<IconCheck size={14} />} onClick={() => quick.decide([item], 'done')}>
          {t('inbox.quick.done')}
        </Button>
      </Group>
    );
  if (item.kind !== 'approval') return null;
  const open = quick.rejectKey === item.key;
  return (
    <Group gap={6} justify="flex-end" wrap="nowrap">
      <Tooltip label={t('inbox.quick.approve')}>
        <ActionIcon
          variant="default"
          radius="xl"
          size={32}
          className={classes.qYes}
          aria-label={t('inbox.quick.approveOne', { number: item.number })}
          onClick={() => quick.decide([item], 'approve')}
        >
          <IconCheck size={16} stroke={2.4} />
        </ActionIcon>
      </Tooltip>
      <Popover opened={open} onChange={(o) => quick.setRejectKey(o ? item.key : null)} position="bottom-end" width={300} shadow="md" withArrow trapFocus>
        <Popover.Target>
          <ActionIcon
            variant="default"
            radius="xl"
            size={32}
            className={classes.qNo}
            aria-label={t('inbox.quick.rejectOne', { number: item.number })}
            onClick={() => quick.setRejectKey(open ? null : item.key)}
          >
            <IconX size={15} stroke={2.4} />
          </ActionIcon>
        </Popover.Target>
        <Popover.Dropdown onClick={(e) => e.stopPropagation()}>
          <Text fw={600} size="sm" mb={6}>
            {t('inbox.quick.rejectTitle', { number: item.number })}
          </Text>
          <Textarea
            size="sm"
            minRows={2}
            autoFocus
            value={reason}
            onChange={(e) => setReason(e.currentTarget.value)}
            placeholder={t('inbox.quick.reason')}
            aria-label={t('inbox.quick.reason')}
          />
          <Group justify="flex-end" gap={8} mt="sm">
            <Button size="xs" variant="default" onClick={() => quick.setRejectKey(null)}>
              {t('app.cancel')}
            </Button>
            <Button
              size="xs"
              color="red"
              disabled={!reason.trim()}
              onClick={() => {
                quick.setRejectKey(null);
                quick.decide([item], 'reject', reason);
              }}
            >
              {t('inbox.quick.confirmReject')}
            </Button>
          </Group>
        </Popover.Dropdown>
      </Popover>
    </Group>
  );
}

function BulkReject({ disabled, onConfirm }: { disabled: boolean; onConfirm: (reason: string) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  return (
    <Popover opened={open} onChange={setOpen} position="bottom-end" width={300} shadow="md" withArrow trapFocus>
      <Popover.Target>
        <Button size="xs" variant="light" color="red" leftSection={<IconX size={15} />} disabled={disabled} onClick={() => setOpen((o) => !o)}>
          {t('inbox.bulk.reject')}
        </Button>
      </Popover.Target>
      <Popover.Dropdown>
        <Textarea
          size="sm"
          minRows={2}
          autoFocus
          value={reason}
          onChange={(e) => setReason(e.currentTarget.value)}
          placeholder={t('inbox.quick.reason')}
          aria-label={t('inbox.quick.reason')}
        />
        <Group justify="flex-end" mt="sm">
          <Button
            size="xs"
            color="red"
            disabled={!reason.trim()}
            onClick={() => {
              setOpen(false);
              onConfirm(reason);
              setReason('');
            }}
          >
            {t('inbox.quick.confirmReject')}
          </Button>
        </Group>
      </Popover.Dropdown>
    </Popover>
  );
}

/** A row just decided: what happened, and Undo until it is sent. */
function Done({ p, onUndo }: { p: Pending; onUndo: () => void }) {
  const { t } = useTranslation();
  return (
    <div className={classes.done} role="status">
      <span className={classes.doneIcon} data-decision={p.decision}>
        {p.decision === 'reject' ? <IconX size={14} stroke={2.6} /> : <IconCheck size={14} stroke={2.6} />}
      </span>
      <Text size="sm" fw={500}>
        {t(`inbox.quick.did.${p.decision}`, { number: p.item.number, title: p.item.title })}
      </Text>
      <Button variant="subtle" size="compact-sm" ms="auto" leftSection={<IconArrowBackUp size={16} />} onClick={onUndo}>
        {t('inbox.quick.undo')}
      </Button>
      <span className={classes.undoBar} aria-hidden style={{ animationDuration: `${UNDO_MS}ms` }} />
    </div>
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
