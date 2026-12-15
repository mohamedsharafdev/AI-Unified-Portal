import { Avatar, Badge, Button, Card, Checkbox, Group, Popover, Table, Text, Textarea, TextInput, UnstyledButton, VisuallyHidden } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconCheck, IconChecklist, IconClipboardText, IconSearch, IconSend, IconX } from '@tabler/icons-react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { type KeyboardEvent, type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import type { InboxItem, MyDecisions, Page, TaskView } from '../../api/types';
import { formatDateTime } from '../../app/format';
import { useSession } from '../../app/session';
import { useGreeting } from '../../app/greeting';
import { EmptyState } from '../../components/EmptyState';
import { PageHeader } from '../../components/PageHeader';
import { QueryState } from '../../components/QueryState';
import { StateBadge } from '../../components/StateBadge';
import { useUserNames } from '../../components/useUserNames';
import { CompletedCard, MyRequestsCard } from '../home/RequestCards';
import { RequestView } from '../request/RequestPage';
import { InboxFigures, urgencyOf } from './InboxFigures';
import { ActiveFilters, InboxFilterButton } from './InboxFilterBar';
import { activeCount, matches, ordered, useInboxFilter } from './inboxFilters';
import { QuickOpenContext } from '../lists/quickOpen';
import { RequesterFigures } from './RequesterFigures';
import { StudioFigures, useStudioMaker } from './StudioFigures';

type FigSet = 'approvals' | 'studio' | 'requests';
import { PriorityBars } from '../../components/PriorityBars';
import { SlaRing } from '../../components/SlaRing';
import classes from './InboxPage.module.css';
import { Done, type Item, type QuickDecision, type QuickProps, moduleOf, QuickActions, typeOf, useQuickDecisions, waited } from './quick';
import { CtsDirectionChips, directionCounts, useCtsSummaries } from './CtsDirectionChips';
import { ModuleChips, moduleCounts } from './ModuleChips';

const PAGE = 25;
/** Your own requests under the work waiting for you; the full list is one click away. */
const MINE_ROWS = 6;
const COMPLETED_ROWS = 5;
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
  const { hash } = useLocation();
  // Home's "My requests" links here: bring that card into view once the page has drawn.
  useEffect(() => {
    if (hash === '#mine-requests') document.getElementById('mine-requests')?.scrollIntoView({ block: 'start' });
  }, [hash]);
  const filter = params.get('show') ?? 'all';
  // Filters and order (deadline, priority, stage, who asked, when, search) live in the address.
  const { filter: listFilter, set: setFilter } = useInboxFilter();
  const due = listFilter.due;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const query = params.get('q') ?? '';
  const setQuery = (v: string) => setFilter({ q: v || null });
  const wide = useMediaQuery('(min-width: 75em)', false, { getInitialValueInEffect: false });
  const listRef = useRef<HTMLDivElement>(null);
  // Ages are measured from when the list was opened (rows refresh with the data).
  const [now] = useState(() => Date.now());
  // The greeting after sign-in: good morning / afternoon / evening, and today's date at the far end.
  const { ref: greetRef, stuck } = useStickyGreeting();
  const { hello, today } = useGreeting();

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

  // Work given to you (a memo sent for action...) shows its own running deadline, when it has one.
  const workIds = (tasks.data?.pages.flatMap((p) => p.items) ?? []).map((i) => i.id).sort();
  const deadlines = useQuery({
    queryKey: ['tasks', 'deadlines', workIds],
    queryFn: () =>
      api.get<Record<string, { startedAt: string; warningAt: string; dueAt: string }>>('/tasks/deadlines', { ids: workIds.slice(0, 200).join(',') }),
    enabled: workIds.length > 0,
    staleTime: 60_000,
  });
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
      sla: i,
      unread: i.unread,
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
      unread: i.unread,
      sla: deadlines.data?.[i.id]
        ? { slaStartedAt: deadlines.data[i.id]!.startedAt, slaWarningAt: deadlines.data[i.id]!.warningAt, slaDueAt: deadlines.data[i.id]!.dueAt }
        : null,
    }));
    // Most urgent first: past the deadline, then near it, then the rest; within each, the nearest deadline, then the longest waiting.
    const rank = (i: Item) => (i.sla ? { overdue: 0, near: 1, onTime: 2 }[urgencyOf(i.sla, now)] : 2);
    const due = (i: Item) => (i.sla?.slaDueAt ? Date.parse(i.sla.slaDueAt) : Infinity);
    return [...a, ...w].sort((x, y) => rank(x) - rank(y) || due(x) - due(y) || x.at.localeCompare(y.at));
  }, [approvals.data, tasks.data, deadlines.data, language, now]);
  const nameOf = useUserNames(waiting.flatMap((i) => [i.requestedBy, i.onBehalfOf]));
  const counts = { all: waiting.length };
  const moreWaiting = !!(approvals.hasNextPage || tasks.hasNextPage);
  const needle = query.trim().toLowerCase();
  // Correspondence reads as a memo: its official number (or Draft) and why it is here.
  const ctsIds = waiting.filter((i) => moduleOf(i.sysClassName) === 'cts').map((i) => i.taskId);
  const cts = useCtsSummaries(ctsIds);
  const source = useMemo(
    () =>
      waiting.map((i) => {
        const c = cts[i.taskId];
        if (!c) return i;
        return {
          ...i,
          number: c.referenceNo ?? t('cts.state.draft'),
          note: i.kind === 'approval' ? undefined : c.purpose ? t(`cts.inbox.${c.purpose}`) : undefined,
        };
      }),
    [waiting, cts, t],
  );
  // CTS has a second row: internal, incoming and outgoing correspondence.
  const directions = Object.fromEntries(Object.entries(cts).map(([id, x]) => [id, x.direction]));
  const direction = filter === 'cts' ? (params.get('dir') ?? 'all') : 'all';
  const shown = ordered(
    source.filter(
      (i) =>
        (filter === 'all' || moduleOf(i.sysClassName) === filter) &&
        (direction === 'all' || directions[i.taskId] === direction) &&
        matches(i, listFilter, now) &&
        (!needle || i.number.toLowerCase().includes(needle) || i.title.toLowerCase().includes(needle) || nameOf(i.requestedBy).toLowerCase().includes(needle)),
    ),
    listFilter.sort,
  );

  // A search or filter looks at everything waiting, not just the pages loaded so far (up to 20 pages).
  const narrowing = !!needle || activeCount(listFilter) > 0 || listFilter.sort !== 'urgent';
  useEffect(() => {
    if (!narrowing) return;
    for (const q of [approvals, tasks]) if (q.hasNextPage && !q.isFetchingNextPage && (q.data?.pages.length ?? 0) < 20) void q.fetchNextPage();
  }, [narrowing, approvals, tasks]);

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
  const openById = useCallback(
    (id: string, full = false) => (wide && !full ? setParam('open', id) : navigate(`/requests/${id}`)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [wide],
  );
  // One click opens the quick view beside the list; a double click (or a narrow screen) opens the full page.
  const open = (i: Item, full = false) => (wide && !full ? setParam('open', i.taskId) : navigate(`/requests/${i.taskId}`));
  // Once open, the pane stays mounted whatever the width (a resize must not throw away a half-typed
  // decision); below the wide breakpoint the CSS stacks it under the list.
  const paneOpen = !!openId;
  // What was open here is no longer waiting (approved, returned, marked done): the quick view closes with it.
  const listed = !approvals.isPending && !tasks.isPending && !approvals.isFetching && !tasks.isFetching;
  // Only what was seen waiting can leave it: a request opened from "My requests" was never in this list.
  const [seenWaiting, setSeenWaiting] = useState<string | null>(null);
  const inList = !!openId && waiting.some((i) => i.taskId === openId);
  if (inList && seenWaiting !== openId) setSeenWaiting(openId);
  const gone = !!openId && listed && !inList && seenWaiting === openId;
  useEffect(() => {
    if (gone) setParam('open', null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gone]);

  const { pending, decide: decideNow, undo, rejectKey, setRejectKey } = useQuickDecisions();
  const decide = useCallback(
    (items: Item[], decision: QuickDecision, comment = '') => {
      decideNow(items, decision, comment);
      setSelected(new Set());
    },
    [decideNow],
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

  const queries = [approvals, tasks];
  const loading = queries.some((q) => q.isLoading);
  const error = queries.find((q) => q.error)?.error ?? null;
  const more = moreWaiting;
  const countLabel = (n: number, hasMore: boolean) => (hasMore ? `${n}+` : String(n));

  // By role: someone who decides (work waits for them, or they decided this month) gets the decision
  // figures and "Waiting for me" first; everyone else sees their own requests first and no empty
  // decision area. With nothing waiting, an approver's own requests come first too.
  const tz = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, []);
  const decided = useQuery({ queryKey: ['my-decisions', tz], queryFn: () => api.get<MyDecisions>('/workflows/my-decisions', { tz }) });
  const studio = useStudioMaker();
  const roleKnown = !loading && !decided.isLoading && studio.known;
  const approver = waiting.length > 0 || (decided.data?.month.decided ?? 0) > 0;
  const waitingFirst = !roleKnown || waiting.length > 0;
  // The figures follow the role: decisions for an approver, else the Studio for someone who
  // builds services, else their own requests. The bell carries what waits elsewhere.
  const figSet: FigSet = approver ? 'approvals' : studio.maker ? 'studio' : 'requests';
  const mine = <MyRequestsCard rows={MINE_ROWS} viewAll="/tasks/open" id="mine-requests" />;

  return (
    <QuickOpenContext.Provider value={openById}>
      <div ref={greetRef} className={classes.greeting} data-stuck={stuck || undefined}>
        <PageHeader title={hello} actions={<Text className={classes.today}>{today}</Text>} />
      </div>
      {roleKnown && (
        <>
          {figSet === 'approvals' ? (
            <InboxFigures
              approvals={approvals.data?.pages.flat() ?? []}
              assigned={tasks.data?.pages.flatMap((p) => p.items).length ?? 0}
              now={now}
              due={due}
              onDue={(d) => {
                setParam('due', d);
                document.getElementById('inbox-waiting')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }}
            />
          ) : figSet === 'studio' ? (
            <StudioFigures me={studio.me} now={now} />
          ) : (
            <RequesterFigures now={now} />
          )}
        </>
      )}
      <div className={classes.layout} data-pane={paneOpen || undefined}>
        <div className={classes.listColumn}>
          {!waitingFirst && mine}
          <section aria-labelledby="inbox-waiting" hidden={roleKnown && !approver}>
            <Card className={classes.panel} p={0}>
              <div className={classes.areaHead}>
                <IconChecklist size={20} aria-hidden className={classes.areaIcon} />
                <h2 id="inbox-waiting" className={classes.areaTitle}>
                  {t('inbox.tabs.waiting')}
                </h2>
                <Count n={countLabel(counts.all, moreWaiting)} hot={counts.all > 0} />
              </div>
              <Group justify="space-between" gap="sm" wrap="wrap" className={classes.toolbar}>
                <ModuleChips
                  counts={moduleCounts(waiting.map((i) => i.sysClassName))}
                  value={filter}
                  onChange={(v) =>
                    setParams(
                      (p) => {
                        const next = new URLSearchParams(p);
                        if (v) next.set('show', v);
                        else next.delete('show');
                        next.delete('dir');
                        return next;
                      },
                      { replace: true },
                    )
                  }
                />
                <TextInput
                  className={classes.search}
                  value={query}
                  onChange={(e) => setQuery(e.currentTarget.value)}
                  placeholder={t('inbox.searchPlaceholder')}
                  aria-label={t('inbox.searchLabel')}
                  leftSection={<IconSearch size={16} />}
                  size="sm"
                />
                <InboxFilterButton items={source} nameOf={nameOf} />
                {filter === 'cts' && <CtsDirectionChips counts={directionCounts(ctsIds, directions)} value={direction} onChange={(v) => setParam('dir', v)} />}
              </Group>
              <ActiveFilters filter={listFilter} shown={shown.length} nameOf={nameOf} />
              {/* Choosing several only helps when there are several. */}
              {selectable.length > 1 && (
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
                  {/* The bulk actions appear once something is chosen. */}
                  {chosen.length > 0 && (
                    <Group gap={8} ms="auto" wrap="nowrap">
                      <Button size="xs" variant="light" leftSection={<IconCheck size={15} />} onClick={() => decide(chosen, 'approve')}>
                        {t('inbox.bulk.approve')}
                      </Button>
                      <BulkReject disabled={false} onConfirm={(c) => decide(chosen, 'reject', c)} />
                    </Group>
                  )}
                </Group>
              )}
              <QueryState isLoading={loading} error={error} retry={() => void queries.forEach((q) => void q.refetch())}>
                {shown.length === 0 ? (
                  <EmptyState title={source.length > 0 ? t('inbox.noMatch') : t('inbox.empty')} />
                ) : (
                  <div ref={listRef} onKeyDown={onListKey}>
                    {wide ? (
                      <InboxTable
                        items={shown}
                        banded={listFilter.sort === 'urgent'}
                        now={now}
                        openId={paneOpen ? openId : null}
                        nameOf={nameOf}
                        onOpen={open}
                        quick={quick}
                      />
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
                  {wide && (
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
          {/* Two empty cards share one row. */}
          <div className={classes.cardPair}>
            {waitingFirst && mine}
            <CompletedCard rows={COMPLETED_ROWS} id="inbox-completed" />
          </div>
        </div>
        {paneOpen && (
          <aside className={classes.pane} aria-label={t('inbox.previewLabel')}>
            <RequestView key={openId} id={openId} variant="pane" onClose={() => setParam('open', null)} />
          </aside>
        )}
      </div>
    </QuickOpenContext.Provider>
  );
}

function Count({ n, hot }: { n: string; hot?: boolean }) {
  return (
    <Badge size="sm" circle={n.length < 2} variant={hot ? 'filled' : 'light'} color={hot ? 'brand' : 'sand'} className={classes.count}>
      {n}
    </Badge>
  );
}

/** One click opens the preview, a double click the full page; Ctrl/Cmd-click and middle-click still open it in a new tab. */
const opener = (item: Item, onOpen: (i: Item, full?: boolean) => void) => (e: MouseEvent) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  onOpen(item, e.detail >= 2);
};

function InboxTable({
  items,
  banded,
  now,
  openId,
  nameOf,
  onOpen,
  quick,
}: {
  items: Item[];
  /** In deadline order, with a band for what is overdue or near (not when sorted otherwise). */
  banded: boolean;
  now: number;
  openId: string | null;
  nameOf: (id: string) => string;
  onOpen: (i: Item, full?: boolean) => void;
  quick: QuickProps;
}) {
  const { t, i18n } = useTranslation();
  const cols = 6;
  // Decisions past or near their deadline get a band of their own at the top.
  const urgent = banded ? items.filter((i) => i.sla && urgencyOf(i.sla, now) !== 'onTime').length : 0;
  return (
    <div className={classes.tableWrap}>
      <Table className={classes.table} verticalSpacing="sm" horizontalSpacing="sm" highlightOnHover stickyHeader>
        <Table.Thead>
          <Table.Tr>
            <Table.Th w={40}>
              <VisuallyHidden>{t('inbox.bulk.select')}</VisuallyHidden>
            </Table.Th>
            <Table.Th>{t('inbox.col.request')}</Table.Th>
            <Table.Th className={classes.decideCol}>{t('inbox.col.decide')}</Table.Th>
            <Table.Th data-col="requester">{t('inbox.col.requester')}</Table.Th>
            <Table.Th data-col="priority">{t('inbox.col.priority')}</Table.Th>
            <Table.Th data-col="age">{t('inbox.col.received')}</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {items.map((i, at) => {
            const band =
              urgent > 0 && (at === 0 || at === urgent) ? (
                <Table.Tr key={`band-${at}`} className={classes.bandRow} data-band={at === 0 ? 'urgent' : 'rest'}>
                  <Table.Td colSpan={cols}>
                    {at === 0 ? t('inbox.band.urgent', { count: urgent }) : t('inbox.band.rest', { count: items.length - urgent })}
                  </Table.Td>
                </Table.Tr>
              ) : null;
            const ms = now - Date.parse(i.at);
            const long = i.kind !== 'mine' && ms >= LONG_WAIT_DAYS * 86_400_000;
            const go = opener(i, onOpen);
            const p = quick.pending.get(i.key);
            if (p)
              return [
                band,
                <Table.Tr key={i.key} className={classes.doneRow} data-decision={p.decision}>
                  <Table.Td colSpan={cols}>
                    <Done p={p} onUndo={() => quick.undo(i.key)} />
                  </Table.Td>
                </Table.Tr>,
              ];
            return [
              band,
              <Table.Tr
                key={i.key}
                className={classes.tr}
                data-selected={openId === i.taskId || undefined}
                data-checked={quick.selected.has(i.key) || undefined}
                data-unread={i.unread || undefined}
                onClick={go}
              >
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
                <Table.Td className={classes.requestCell}>
                  <div className={classes.requestCellInner}>
                    {i.sla ? (
                      <SlaRing startedAt={i.sla.slaStartedAt} warningAt={i.sla.slaWarningAt} dueAt={i.sla.slaDueAt} openedAt={i.at} now={now} />
                    ) : (
                      <SlaRing startedAt={null} warningAt={null} dueAt={null} openedAt={i.at} now={now} />
                    )}
                    <div className={classes.requestText}>
                      <span className={classes.numberLine}>
                        {i.unread && <span className={classes.unreadDot} role="img" aria-label={t('inbox.unread')} title={t('inbox.unread')} />}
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
                        {/* Mixed work shows its type; the stage says what a decision asks. */}
                        {i.kind !== 'approval' && <TypeBadge item={i} />}
                        {i.kind !== 'mine' && (
                          <Text span size="xs" c="var(--app-text-muted)" className={classes.ellipsis}>
                            {i.kind === 'approval' ? i.ask : (i.note ?? t('inbox.assigned'))}
                          </Text>
                        )}
                      </span>
                      <Text span fw={600} size="sm" className={classes.ellipsis}>
                        <bdi>{i.title}</bdi>
                        {i.onBehalfOf && (
                          <Badge variant="light" color="sand" size="xs" ms={6}>
                            {t('inbox.onBehalfOf', { name: nameOf(i.onBehalfOf) })}
                          </Badge>
                        )}
                      </Text>
                    </div>
                  </div>
                </Table.Td>
                <Table.Td className={classes.decideCol} onClick={(e) => e.stopPropagation()}>
                  <QuickActions item={i} quick={quick} />
                </Table.Td>
                <Table.Td data-col="requester">
                  <Group gap={8} wrap="nowrap">
                    <Avatar name={nameOf(i.requestedBy)} color="initials" size={26} aria-hidden />
                    <Text span size="sm" className={classes.ellipsis}>
                      <bdi>{nameOf(i.requestedBy)}</bdi>
                    </Text>
                  </Group>
                </Table.Td>
                <Table.Td data-col="priority">
                  <PriorityBars p={i.priority} />
                </Table.Td>
                <Table.Td className={classes.ageCell} data-col="age">
                  <Text span size="sm" className={classes.age} data-long={long || undefined} title={formatDateTime(i.at, i18n.language)}>
                    {waited(ms, i18n.language)}
                  </Text>
                </Table.Td>
              </Table.Tr>,
            ];
          })}
        </Table.Tbody>
      </Table>
    </div>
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
  onOpen: (i: Item, full?: boolean) => void;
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
                {item.kind === 'approval' ? t('inbox.decideAt', { stage: item.ask }) : (item.note ?? t('inbox.assigned'))}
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

/**
 * The greeting (name and today's date) stays pinned under the top bar while the page scrolls.
 * Reports when it is pinned (for its shadow) and publishes its height as --greeting-h so the
 * sticky reading pane sits below it.
 */
function useStickyGreeting() {
  const ref = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const phone = window.matchMedia('(max-width: 47.99em)');
    const publish = () => {
      root.style.setProperty('--greeting-h', `${el.offsetHeight}px`);
      // Phones pin only the date and the name: the line under the name folds away, and its
      // height is kept as space below so the list does not jump.
      const line = el.querySelector('h1')?.nextElementSibling as HTMLElement | null;
      if (!line?.offsetHeight) return;
      const hide = phone.matches ? line.offsetHeight + 4 : 0;
      el.style.setProperty('--greeting-hide', `${hide}px`);
    };
    publish();
    const sizes = new ResizeObserver(publish);
    sizes.observe(el);
    phone.addEventListener('change', publish);
    const onScroll = () => {
      const top = parseFloat(getComputedStyle(el).top) || 0;
      setStuck(el.getBoundingClientRect().top <= top + 0.5 && window.scrollY > 0);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      sizes.disconnect();
      phone.removeEventListener('change', publish);
      window.removeEventListener('scroll', onScroll);
      root.style.removeProperty('--greeting-h');
    };
  }, []);
  return { ref, stuck };
}
