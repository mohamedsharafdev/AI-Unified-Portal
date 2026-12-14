import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { InboxItem, MyDecisions } from '../../api/types';
import { formatNumber, intlLocale } from '../../app/format';
import { useSession } from '../../app/session';
import { Columns, FigureTile, Legend, Meter, StackBar } from '../../components/Figures';
import classes from './InboxPage.module.css';
import { duration } from './quick';

const ON_TIME_GOAL = 90;

export type Urgency = 'overdue' | 'near' | 'onTime';
export const urgencyOf = (i: Pick<InboxItem, 'slaDueAt' | 'slaWarningAt'>, now: number): Urgency =>
  i.slaDueAt && Date.parse(i.slaDueAt) <= now ? 'overdue' : i.slaWarningAt && Date.parse(i.slaWarningAt) <= now ? 'near' : 'onTime';

/**
 * The Inbox's four figures: what waits (by deadline), what is late (the latest named),
 * your decisions this week, and how many you decided on time this month.
 */
export function InboxFigures({
  approvals,
  assigned,
  now,
  due,
  onDue,
}: {
  approvals: InboxItem[];
  assigned: number;
  now: number;
  /** The deadline filter on the list below, if any. */
  due: Urgency | null;
  /** Filters the list below (null shows everything). */
  onDue: (d: Urgency | null) => void;
}) {
  const { t } = useTranslation();
  const { api, language } = useSession();
  const tz = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, []);
  const decisions = useQuery({ queryKey: ['my-decisions', tz], queryFn: () => api.get<MyDecisions>('/workflows/my-decisions', { tz }) });
  const n = (x: number) => formatNumber(x, language);

  const split = { overdue: 0, near: 0, onTime: assigned };
  for (const i of approvals) split[urgencyOf(i, now)]++;
  const waiting = split.overdue + split.near + split.onTime;
  const late = approvals.filter((i) => urgencyOf(i, now) === 'overdue').sort((a, b) => Date.parse(a.slaDueAt!) - Date.parse(b.slaDueAt!));
  const oldest = approvals.reduce<string | null>((o, i) => (!o || i.openedAt < o ? i.openedAt : o), null);

  const d = decisions.data;
  const week = d?.days ?? [];
  const onTimePct = d && d.month.withDeadline ? Math.round((d.month.onTime / d.month.withDeadline) * 100) : null;
  const weekday = (date: string) => new Intl.DateTimeFormat(intlLocale(language), { weekday: 'short' }).format(new Date(`${date}T12:00:00Z`));
  const lateBy = (i: InboxItem) => duration(now - Date.parse(i.slaDueAt!), language);

  return (
    <div className={classes.figures} role="region" aria-label={t('inbox.tile.label')} tabIndex={0}>
      <FigureTile label={t('home.fig.waiting')} value={n(waiting)} onPick={() => onDue(null)} actionLabel={t('inbox.tile.showAll')}>
        <StackBar
          parts={[
            { tone: 'bad', value: split.overdue },
            { tone: 'warn', value: split.near },
            { tone: 'brand', value: split.onTime },
          ]}
        />
        <Legend
          items={[
            { tone: 'bad', text: t('home.fig.overdue', { n: n(split.overdue) }), onPick: () => onDue('overdue'), active: due === 'overdue' },
            { tone: 'warn', text: t('home.fig.near', { n: n(split.near) }), onPick: () => onDue('near'), active: due === 'near' },
            { tone: 'brand', text: t('home.fig.onTime', { n: n(split.onTime) }), onPick: () => onDue('onTime'), active: due === 'onTime' },
          ]}
        />
      </FigureTile>
      <FigureTile
        label={t('inbox.tile.overdue')}
        value={n(split.overdue)}
        tone={split.overdue ? 'bad' : undefined}
        onPick={() => onDue(due === 'overdue' ? null : 'overdue')}
        active={due === 'overdue'}
        actionLabel={t('inbox.tile.showOverdue')}
      >
        {late[0] ? (
          <Link to={`/requests/${late[0].taskId}`} className={classes.lateCallout}>
            <span className={classes.lateDot} aria-hidden />
            <span className={classes.lateText}>
              <span className={classes.lateNumber}>{late[0].number}</span>
              <span>
                <bdi>{late[0].shortDescription}</bdi> · {t('inbox.tile.lateBy', { time: lateBy(late[0]) })}
              </span>
            </span>
          </Link>
        ) : (
          <Legend items={[{ text: t('inbox.tile.noneLate') }]} />
        )}
        {oldest && <Legend items={[{ text: t('inbox.tile.oldest', { time: duration(now - Date.parse(oldest), language) }) }]} />}
      </FigureTile>
      <FigureTile
        label={t('home.fig.week')}
        value={d ? n(week.at(-1)?.count ?? 0) : '–'}
        note={t('home.fig.today')}
        to="/tasks/actions"
        actionLabel={t('inbox.tile.openDecisions')}
      >
        <Columns values={week.map((x) => x.count)} />
        <Legend spread items={[{ text: week[0] ? weekday(week[0].date) : '' }, { text: t('home.fig.todayShort') }]} />
      </FigureTile>
      <FigureTile
        label={t('home.fig.onTimeMonth')}
        value={onTimePct === null ? '–' : `${n(onTimePct)}%`}
        note={d && d.month.withDeadline ? t('home.fig.ofTotal', { a: n(d.month.onTime), b: n(d.month.withDeadline) }) : t('home.fig.noDeadlines')}
        to="/tasks/actions"
        actionLabel={t('inbox.tile.openDecisions')}
      >
        <Meter percent={onTimePct ?? 0} goal={ON_TIME_GOAL} />
        <Legend spread items={[{ text: `${n(0)}%` }, { text: t('home.fig.goal', { n: n(ON_TIME_GOAL) }) }]} />
      </FigureTile>
    </div>
  );
}
