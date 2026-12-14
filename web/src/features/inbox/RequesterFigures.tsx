import { useQueries, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { ApprovalView, Page, TaskView } from '../../api/types';
import { formatNumber, intlLocale } from '../../app/format';
import { useSession } from '../../app/session';
import { Columns, FigureTile, Legend, Meter, StackBar } from '../../components/Figures';
import classes from './InboxPage.module.css';

const DAY = 86_400_000;

/**
 * The four figures for someone who asks rather than decides: where their open requests are,
 * what waits for them, what they sent this week, and how many were approved this month.
 */
export function RequesterFigures({ now }: { now: number }) {
  const { t } = useTranslation();
  const { api, language } = useSession();
  const n = (x: number) => formatNumber(x, language);

  const counters = useQuery({ queryKey: ['tasks', 'counters'], queryFn: () => api.get<{ draft: number; open: number }>('/tasks/counters') });
  const open = useQuery({ queryKey: ['tasks', 'mine', 'home'], queryFn: () => api.get<Page<TaskView>>('/tasks/mine', { filter: 'open', limit: 50 }) });
  const returnedIds = useQuery({ queryKey: ['tasks', 'returned'], queryFn: () => api.get<string[]>('/workflows/returned-to-me') });
  const done = useQuery({
    queryKey: ['tasks', 'mine', 'completed', 50],
    queryFn: () => api.get<Page<TaskView>>('/tasks/mine', { filter: 'completed', limit: 50 }),
  });

  const openItems = open.data?.items ?? [];
  const returned = new Set(returnedIds.data ?? []);
  const back = openItems.filter((r) => returned.has(r.id));
  const inApproval = openItems.length - back.length;
  const drafts = counters.data?.draft ?? 0;

  // This month's closed requests, with their outcome.
  const monthStart = new Date(new Date(now).getFullYear(), new Date(now).getMonth(), 1).getTime();
  const month = (done.data?.items ?? []).filter((r) => Date.parse(r.closedAt ?? r.updatedAt) >= monthStart);
  const outcomes = useQueries({
    queries: month.map((r) => ({
      queryKey: ['tasks', 'approval', r.id],
      queryFn: () => api.get<ApprovalView>(`/workflows/${r.id}`).catch(() => null),
      staleTime: 60_000,
    })),
  });
  const rejected = outcomes.filter((o) => o.data?.instance.state === 'rejected').length;
  const approved = month.length - rejected;
  const approvedPct = month.length ? Math.round((approved / month.length) * 100) : null;

  // Sent on each of the last seven days.
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const start = today.getTime() - 6 * DAY;
  const week = Array.from({ length: 7 }, () => 0);
  for (const r of [...openItems, ...(done.data?.items ?? [])]) {
    const at = Date.parse(r.createdAt);
    if (at < start) continue;
    const d = Math.min(6, Math.floor((at - start) / DAY));
    week[d] = (week[d] ?? 0) + 1;
  }
  const weekday = new Intl.DateTimeFormat(intlLocale(language), { weekday: 'short' }).format(new Date(start));

  return (
    <div className={classes.figures} role="region" aria-label={t('home.req.label')} tabIndex={0}>
      <FigureTile label={t('home.fig.myOpen')} value={n(openItems.length)} to="/tasks/open">
        <StackBar
          parts={[
            { tone: 'warn', value: back.length },
            { tone: 'brand', value: inApproval },
          ]}
        />
        <Legend
          items={[
            { tone: 'warn', text: t('home.req.back', { n: n(back.length) }) },
            { tone: 'brand', text: t('home.req.inApproval', { n: n(inApproval) }) },
          ]}
        />
      </FigureTile>
      <FigureTile label={t('home.req.yourTurn')} value={n(back.length + drafts)} to={back.length === 0 && drafts > 0 ? '/tasks/draft' : '/tasks/open'}>
        {back[0] ? (
          <Link to={`/requests/${back[0].id}`} className={classes.lateCallout} data-tone="warn">
            <span className={classes.lateDot} aria-hidden />
            <span className={classes.lateText}>
              <span className={classes.lateNumber}>{back[0].number}</span>
              <span>
                <bdi>{back[0].shortDescription}</bdi> · {t('home.req.returnedToYou')}
              </span>
            </span>
          </Link>
        ) : (
          <Legend items={[{ text: t('home.req.nothingForYou') }]} />
        )}
        {drafts > 0 && <Legend items={[{ text: t('home.req.drafts', { count: drafts, n: n(drafts) }) }]} />}
      </FigureTile>
      <FigureTile label={t('home.req.sentWeek')} value={n(week[6]!)} note={t('home.fig.today')} to="/tasks/open">
        <Columns values={week} />
        <Legend spread items={[{ text: weekday }, { text: t('home.fig.todayShort') }]} />
      </FigureTile>
      <FigureTile
        label={t('home.req.approvedMonth')}
        value={approvedPct === null ? '–' : `${n(approvedPct)}%`}
        note={month.length ? t('home.fig.ofTotal', { a: n(approved), b: n(month.length) }) : t('home.req.noneClosed')}
        to="/tasks/completed"
      >
        <Meter percent={approvedPct ?? 0} />
        <Legend spread items={[{ tone: 'bad', text: t('home.req.rejected', { n: n(rejected) }) }, { text: t('home.req.approved', { n: n(approved) }) }]} />
      </FigureTile>
    </div>
  );
}
