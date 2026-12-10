import { Anchor, Button, Card, Skeleton, Text, Title } from '@mantine/core';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { ApprovalView, Counters, InboxItem, MyDecisions, Page, PopularService, TaskView } from '../../api/types';
import { formatNumber, intlLocale } from '../../app/format';
import { useSession } from '../../app/session';
import { EmptyState } from '../../components/EmptyState';
import { Columns, FigureTile, Legend, Meter, StackBar } from '../../components/Figures';
import { SlaRing } from '../../components/SlaRing';
import { useUserNames } from '../../components/useUserNames';
import { Done, FULFILMENT, type Item, QuickActions, useQuickDecisions, waited } from '../inbox/quick';
import classes from './HomePage.module.css';
import { serviceIcon } from './serviceIcon';

/** The share of decisions made by their deadline that a person aims for (shown as a mark on the meter). */
const ON_TIME_GOAL = 90;
/** How many items each card shows; the rest are one click away. */
const DECIDE_ROWS = 5;
const MINE_ROWS = 3;

const due = (i: InboxItem) => (i.slaDueAt ? Date.parse(i.slaDueAt) : Number.POSITIVE_INFINITY);
type Urgency = 'overdue' | 'near' | 'onTime';
const urgencyOf = (i: InboxItem, now: number): Urgency =>
  i.slaDueAt && Date.parse(i.slaDueAt) <= now ? 'overdue' : i.slaWarningAt && Date.parse(i.slaWarningAt) <= now ? 'near' : 'onTime';

/**
 * Home: what needs you now and how your work is going. Four figures (what waits for you by
 * deadline, your open requests, decisions made on time this month, your decisions this week),
 * the decisions waiting for you with quick ✓ / ✗, your latest requests and where each one is,
 * and the services you use most. Every service is under Services in the top bar.
 */
export function HomePage() {
  const { t } = useTranslation();
  const { api, me, language } = useSession();
  const [now] = useState(() => Date.now());
  const tz = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, []);

  const counters = useQuery({ queryKey: ['counters'], queryFn: () => api.get<Counters>('/tasks/counters'), refetchInterval: 60_000 });
  const inbox = useQuery({
    queryKey: ['tasks', 'inbox', 'home'],
    queryFn: () => api.get<InboxItem[]>('/workflows/inbox', { limit: 100 }),
    refetchInterval: 60_000,
  });
  const todo = useQuery({ queryKey: ['tasks', 'todo', 'home'], queryFn: () => api.get<Page<TaskView>>('/tasks/todo', { limit: DECIDE_ROWS }) });
  const mine = useQuery({ queryKey: ['tasks', 'mine', 'home'], queryFn: () => api.get<Page<TaskView>>('/tasks/mine', { filter: 'open', limit: 50 }) });
  const returnedIds = useQuery({ queryKey: ['tasks', 'returned'], queryFn: () => api.get<string[]>('/workflows/returned-to-me') });
  const decisions = useQuery({ queryKey: ['my-decisions', tz], queryFn: () => api.get<MyDecisions>('/workflows/my-decisions', { tz }) });
  const popular = useQuery({ queryKey: ['catalog', 'popular', language], queryFn: () => api.get<PopularService[]>('/catalog/services/popular') });

  const approvals = useMemo(() => inbox.data ?? [], [inbox.data]);
  const split = useMemo(() => {
    const s = { overdue: 0, near: 0, onTime: 0 };
    for (const i of approvals) s[urgencyOf(i, now)]++;
    // Assigned work counts as on time (its deadline is shown on the task itself).
    s.onTime += counters.data?.todo ?? 0;
    return s;
  }, [approvals, counters.data, now]);
  const waiting = split.overdue + split.near + split.onTime;

  const returnedSet = useMemo(() => new Set(returnedIds.data ?? []), [returnedIds.data]);
  // Requests sent back to you come first: they wait for you.
  const myOpen = useMemo(
    () => [...(mine.data?.items ?? [])].sort((a, b) => Number(returnedSet.has(b.id)) - Number(returnedSet.has(a.id))),
    [mine.data, returnedSet],
  );
  const returned = myOpen.filter((r) => returnedSet.has(r.id)).length;

  // Most urgent first: past the deadline, then nearest deadline, then those waiting longest.
  const rows = useMemo<(Item & { sla: InboxItem | null })[]>(() => {
    const a = [...approvals]
      .sort((x, y) => due(x) - due(y) || x.openedAt.localeCompare(y.openedAt))
      .map((i) => ({
        key: `a:${i.stepId}`,
        kind: 'approval' as const,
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
      }));
    const w = (todo.data?.items ?? []).map((i) => ({
      key: `t:${i.id}`,
      kind: 'task' as const,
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
      sla: null,
    }));
    return [...a, ...w].slice(0, DECIDE_ROWS);
  }, [approvals, todo.data, language]);
  const nameOf = useUserNames(rows.map((r) => r.requestedBy));
  const quick = useQuickDecisions();

  const hour = new Date(now).getHours();
  const dayPart = hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening';
  const today = new Intl.DateTimeFormat(intlLocale(language), { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(now));
  const n = (x: number) => formatNumber(x, language);

  const d = decisions.data;
  const onTimePct = d && d.month.withDeadline ? Math.round((d.month.onTime / d.month.withDeadline) * 100) : null;
  const week = d?.days ?? [];
  const weekday = (date: string) => new Intl.DateTimeFormat(intlLocale(language), { weekday: 'short' }).format(new Date(`${date}T12:00:00Z`));

  return (
    <>
      <header className={classes.greet}>
        <div>
          <Title order={1} className={classes.greetTitle}>
            {t('home.hello', { dayPart: t(`home.dayPart.${dayPart}`), name: me.displayName.split(' ')[0] })}
          </Title>
          <Text className={classes.greetText}>
            {counters.isLoading || inbox.isLoading
              ? ' '
              : waiting === 0
                ? t('home.allClear')
                : [
                    t('home.needDecision', { count: waiting, n: n(waiting) }),
                    split.overdue > 0 ? t('home.overdueNote', { count: split.overdue, n: n(split.overdue) }) : '',
                  ]
                    .join(' ')
                    .trim()}
          </Text>
        </div>
        <Text className={classes.today}>{today}</Text>
      </header>

      <div className={classes.figures} role="region" aria-label={t('home.stats')} tabIndex={0}>
        <FigureTile label={t('home.fig.waiting')} value={counters.data ? n(waiting) : '–'} to="/tasks/inbox">
          <StackBar
            parts={[
              { tone: 'bad', value: split.overdue },
              { tone: 'warn', value: split.near },
              { tone: 'brand', value: split.onTime },
            ]}
          />
          <Legend
            items={[
              { tone: 'bad', text: t('home.fig.overdue', { n: n(split.overdue) }) },
              { tone: 'warn', text: t('home.fig.near', { n: n(split.near) }) },
              { tone: 'brand', text: t('home.fig.onTime', { n: n(split.onTime) }) },
            ]}
          />
        </FigureTile>
        <FigureTile label={t('home.fig.myOpen')} value={mine.data ? n(myOpen.length) : '–'} to="/tasks/inbox?tab=mine">
          <StackBar
            parts={[
              { tone: 'brand', value: myOpen.length - returned },
              { tone: 'warn', value: returned },
            ]}
          />
          <Legend
            items={[
              { tone: 'brand', text: t('home.fig.inReview', { n: n(myOpen.length - returned) }) },
              { tone: 'warn', text: t('home.fig.needsChanges', { count: returned, n: n(returned) }) },
            ]}
          />
        </FigureTile>
        <FigureTile
          label={t('home.fig.onTimeMonth')}
          value={onTimePct === null ? '–' : `${n(onTimePct)}%`}
          note={d && d.month.withDeadline ? t('home.fig.ofTotal', { a: n(d.month.onTime), b: n(d.month.withDeadline) }) : t('home.fig.noDeadlines')}
        >
          <Meter percent={onTimePct ?? 0} goal={ON_TIME_GOAL} />
          <Legend spread items={[{ text: `${n(0)}%` }, { text: t('home.fig.goal', { n: n(ON_TIME_GOAL) }) }]} />
        </FigureTile>
        <FigureTile label={t('home.fig.week')} value={d ? n(week.at(-1)?.count ?? 0) : '–'} note={t('home.fig.today')}>
          <Columns values={week.map((x) => x.count)} />
          <Legend spread items={[{ text: week[0] ? weekday(week[0].date) : '' }, { text: t('home.fig.todayShort') }]} />
        </FigureTile>
      </div>

      <div className={classes.grid}>
        <Card className={classes.card} padding={0} component="section" aria-labelledby="home-decide">
          <div className={classes.cardHead}>
            <Title order={2} id="home-decide" className={classes.cardTitle}>
              {t('home.decide')}
            </Title>
            <Anchor component={Link} to="/tasks/inbox" size="sm" fw={600}>
              {t('home.openInbox')}
            </Anchor>
          </div>
          {inbox.isLoading ? (
            <RowsSkeleton />
          ) : rows.length === 0 ? (
            <EmptyState title={t('home.decideEmpty')} hint={t('home.decideEmptyHint')} />
          ) : (
            <ul className={classes.list}>
              {rows.map((r) => {
                const p = quick.pending.get(r.key);
                if (p)
                  return (
                    <li key={r.key} className={classes.doneItem} data-decision={p.decision}>
                      <Done p={p} onUndo={() => quick.undo(r.key)} />
                    </li>
                  );
                return (
                  <li key={r.key} className={classes.item}>
                    {r.sla ? (
                      <SlaRing startedAt={r.sla.slaStartedAt} warningAt={r.sla.slaWarningAt} dueAt={r.sla.slaDueAt} openedAt={r.at} now={now} />
                    ) : (
                      <SlaRing startedAt={null} warningAt={null} dueAt={null} openedAt={r.at} now={now} />
                    )}
                    <Link to={`/requests/${r.taskId}`} className={classes.itemText}>
                      <span className={classes.ref}>{r.number}</span>
                      <span className={classes.itemTitle}>
                        <bdi>{r.title}</bdi>
                      </span>
                      <span className={classes.meta}>
                        <bdi>{nameOf(r.requestedBy)}</bdi> · {waited(now - Date.parse(r.at), language)}
                        {r.kind === 'task' && r.sysClassName === FULFILMENT ? ` · ${t('inbox.assigned')}` : ''}
                      </span>
                    </Link>
                    <PriorityBars p={r.priority} />
                    <QuickActions item={r} quick={quick} />
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <div className={classes.side}>
          <Card className={classes.card} padding={0} component="section" aria-labelledby="home-mine">
            <div className={classes.cardHead}>
              <Title order={2} id="home-mine" className={classes.cardTitle}>
                {t('home.mine')}
              </Title>
              <Anchor component={Link} to="/tasks/inbox?tab=mine" size="sm" fw={600}>
                {t('home.viewAll')}
              </Anchor>
            </div>
            {mine.isLoading ? <RowsSkeleton n={2} /> : <MyRequests items={myOpen.slice(0, MINE_ROWS)} returned={returnedSet} />}
          </Card>

          <StartAgain services={popular.data} loading={popular.isLoading} />
        </div>
      </div>
    </>
  );
}

/** Where each of your requests is: one segment per approval stage, and what you can do next. */
function MyRequests({ items, returned }: { items: TaskView[]; returned: Set<string> }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const paths = useQueries({
    queries: items.map((r) => ({
      queryKey: ['tasks', 'approval', r.id],
      queryFn: () => api.get<ApprovalView>(`/workflows/${r.id}`).catch(() => null),
      staleTime: 30_000,
    })),
  });
  if (items.length === 0)
    return (
      <div className={classes.emptyMine}>
        <Text size="sm" c="var(--app-text-muted)">
          {t('home.mineEmpty')}
        </Text>
        <Button component={Link} to="/services" size="xs" variant="light">
          {t('home.startOne')}
        </Button>
      </div>
    );
  return (
    <ul className={classes.list}>
      {items.map((r, i) => {
        const a = paths[i]?.data;
        const stages = a?.instance.stages ?? [];
        const at = a?.instance.current_stage ?? 0;
        const isReturned = returned.has(r.id) || a?.instance.state === 'returned';
        const stage = stages[at];
        const stageName = stage ? (i18n.language === 'ar' && stage.nameAr) || stage.name : '';
        const lastReturn = isReturned ? [...(a?.decisions ?? [])].reverse().find((x) => x.decision === 'return') : undefined;
        return (
          <li key={r.id} className={classes.item}>
            <Link to={`/requests/${r.id}`} className={classes.itemText}>
              <span className={classes.ref}>{r.number ?? t('lists.unnumbered')}</span>
              <span className={classes.itemTitle}>
                <bdi>{r.shortDescription}</bdi>
              </span>
              {stages.length > 0 && (
                <span className={classes.track} aria-hidden>
                  {stages.map((s, k) => (
                    <i
                      key={s.key}
                      data-done={k < at || a?.instance.state === 'approved' ? '' : undefined}
                      data-here={k === at && isReturned ? '' : undefined}
                    />
                  ))}
                </span>
              )}
              <span className={classes.meta}>
                {isReturned ? (
                  <bdi>{lastReturn?.comment || t('home.returnedHint')}</bdi>
                ) : stages.length > 0 ? (
                  t('home.stepOf', { n: Math.min(at + 1, stages.length), total: stages.length, stage: stageName })
                ) : (
                  t('home.sent')
                )}
              </span>
            </Link>
            {isReturned ? (
              <Button component={Link} to={`/requests/${r.id}`} size="xs" aria-label={t('home.updateOne', { number: r.number ?? '' })}>
                {t('home.update')}
              </Button>
            ) : (
              <span className={classes.chip}>
                <i aria-hidden />
                {t('home.inReview')}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** The services you sent most, one click to start again; before you have sent any, the most used in your organisation. */
function StartAgain({ services, loading }: { services: PopularService[] | undefined; loading: boolean }) {
  const { t, i18n } = useTranslation();
  const mineFirst = [...(services ?? [])].filter((s) => s.mine > 0).sort((a, b) => b.mine - a.mine);
  const yours = mineFirst.length > 0;
  // Yours first; the organisation's most used fill the row.
  const list = [...mineFirst, ...(services ?? []).filter((s) => s.mine === 0)].slice(0, 3);
  return (
    <Card className={classes.card} padding={0} component="section" aria-labelledby="home-again">
      <div className={classes.cardHead}>
        <Title order={2} id="home-again" className={classes.cardTitle}>
          {yours ? t('home.again') : t('home.popular')}
        </Title>
        <Text size="xs" c="var(--app-text-muted)">
          {yours ? t('home.againHint') : t('home.popularHint')}
        </Text>
      </div>
      <div className={classes.quick}>
        {loading
          ? [0, 1, 2].map((k) => <Skeleton key={k} h={112} radius="md" />)
          : list.map((s) => (
              <Link key={s.code} to={`/services/${encodeURIComponent(s.code)}`} className={classes.q} aria-label={t('home.startShortcut', { name: s.name })}>
                <span className={classes.qIcon} aria-hidden>
                  {serviceIcon(`${s.code} ${s.category} ${(s.keywords ?? []).join(' ')}`, 18)}
                </span>
                <span className={classes.qName}>{s.name}</span>
                <span className={classes.qNote}>
                  {s.mine > 0
                    ? t('home.usedTimes', { count: s.mine, n: formatNumber(s.mine, i18n.language) })
                    : t('home.recentCount', { count: s.recent, n: formatNumber(s.recent, i18n.language) })}
                </span>
              </Link>
            ))}
        <Link to="/services" className={classes.allServices}>
          {t('home.allServices')}
        </Link>
      </div>
    </Card>
  );
}

/** Priority as one to three bars: three red for high, two gold for medium, one blue otherwise. */
function PriorityBars({ p }: { p: number }) {
  const { t } = useTranslation();
  const level = p <= 1 ? 3 : p === 2 ? 2 : 1;
  return (
    <span
      className={classes.pri}
      data-level={level}
      title={t(`inbox.priority.${p}`, { defaultValue: String(p) })}
      role="img"
      aria-label={t(`inbox.priority.${p}`, { defaultValue: String(p) })}
    >
      <b />
      <b />
      <b />
    </span>
  );
}

function RowsSkeleton({ n = 4 }: { n?: number }) {
  return (
    <div className={classes.skeleton}>
      {Array.from({ length: n }, (_, k) => (
        <Skeleton key={k} h={56} radius="md" />
      ))}
    </div>
  );
}
