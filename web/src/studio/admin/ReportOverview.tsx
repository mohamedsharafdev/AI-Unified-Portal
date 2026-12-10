import { Avatar, Card, Text, Title, Tooltip } from '@mantine/core';
import { useElementSize } from '@mantine/hooks';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatNumber, intlLocale } from '../../app/format';
import { FigureTile, Legend } from '../../components/Figures';
import { useUserNames } from '../../components/useUserNames';
import classes from './ReportOverview.module.css';

type Bilingual = { en: string; ar?: string };
export interface Overview {
  days: number;
  submitted: number;
  submittedBefore: number;
  medianHours: number | null;
  medianHoursBefore: number | null;
  onTimePct: number | null;
  overdue: number;
  overdueStage: { label: Bilingual; count: number } | null;
  weeks: { start: string; count: number; onTimePct: number | null }[];
  services: { key: string; label: Bilingual; medianHours: number; limitHours: number | null; decided: number }[];
  waiting: { userId: string; waiting: number; overdue: number; medianHours: number }[];
  outcomes: { approved: number; open: number; returned: number; rejected: number };
  mostReturned: { label: Bilingual; count: number } | null;
}

const GOAL = 90;
const text = (b: Bilingual, lng: string) => (lng === 'ar' && b.ar) || b.en;

/** The reports page's headline figures and four charts; the table below them is the same data as numbers. */
export function ReportOverview({ o }: { o: Overview }) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const n = (x: number) => formatNumber(x, lng);
  const h = (x: number | null) => (x === null ? '–' : t('studio.insights.hours', { n: formatNumber(x, lng) }));
  const change = o.submittedBefore ? Math.round(((o.submitted - o.submittedBefore) / o.submittedBefore) * 100) : null;
  const faster = o.medianHours !== null && o.medianHoursBefore !== null ? Math.round((o.medianHoursBefore - o.medianHours) * 10) / 10 : null;

  return (
    <>
      <div className={classes.figures} role="region" aria-label={t('studio.reports.figures')} tabIndex={0}>
        <FigureTile label={t('studio.reports.submitted')} value={n(o.submitted)}>
          <Note>
            {change === null ? (
              t('studio.reports.noBefore', { days: o.days })
            ) : (
              <>
                <b className={classes.delta} data-down={change < 0 || undefined}>
                  {change > 0 ? '+' : change < 0 ? '−' : ''}
                  {n(Math.abs(change))}%
                </b>{' '}
                {t('studio.reports.vsBefore', { days: o.days })}
              </>
            )}
          </Note>
        </FigureTile>
        <FigureTile label={t('studio.reports.median')} value={h(o.medianHours)}>
          <Note>
            {faster === null || faster === 0 ? (
              t('studio.reports.noChange')
            ) : (
              <>
                <b className={classes.delta} data-down={faster < 0 || undefined}>
                  {t(faster > 0 ? 'studio.reports.faster' : 'studio.reports.slower', { time: h(Math.abs(faster)) })}
                </b>{' '}
                {t('studio.reports.thanBefore')}
              </>
            )}
          </Note>
        </FigureTile>
        <FigureTile label={t('studio.reports.onTime')} value={o.onTimePct === null ? '–' : `${n(o.onTimePct)}%`}>
          <Note>{t('home.fig.goal', { n: n(GOAL) })}</Note>
        </FigureTile>
        <FigureTile label={t('studio.reports.overdue')} value={n(o.overdue)} tone={o.overdue ? 'bad' : undefined}>
          <Note>
            {o.overdueStage
              ? t('studio.reports.overdueAt', { count: o.overdueStage.count, n: n(o.overdueStage.count), stage: text(o.overdueStage.label, lng) })
              : t('studio.reports.noneOverdue')}
          </Note>
        </FigureTile>
      </div>
      <div className={classes.grid}>
        <Chart title={t('studio.reports.perWeek')} hint={t('studio.reports.last12')} id="rep-weeks">
          <WeekChart weeks={o.weeks} />
        </Chart>
        <Chart title={t('studio.reports.byService')} hint={t('studio.reports.byServiceHint')} id="rep-services">
          <ServiceTimes rows={o.services} />
        </Chart>
        <Chart title={t('studio.reports.wait')} hint={t('studio.reports.waitHint')} id="rep-wait">
          <WaitTable rows={o.waiting} />
        </Chart>
        <Chart title={t('studio.reports.ended')} hint={t('studio.reports.endedCount', { count: o.submitted, n: n(o.submitted) })} id="rep-ended">
          <Outcomes o={o} />
        </Chart>
      </div>
    </>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <span className={classes.note}>{children}</span>;
}

function Chart({ title, hint, id, children }: { title: string; hint: string; id: string; children: ReactNode }) {
  return (
    <Card className={classes.card} component="section" aria-labelledby={id} padding="lg">
      <div className={classes.cardHead}>
        <Title order={2} size="h4" id={id}>
          {title}
        </Title>
        <Text size="sm" c="var(--app-text-muted)">
          {hint}
        </Text>
      </div>
      {children}
    </Card>
  );
}

/** Requests per week: one line over a soft area, a crosshair and a tooltip on hover or focus. */
function WeekChart({ weeks }: { weeks: Overview['weeks'] }) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const { ref, width } = useElementSize();
  const [at, setAt] = useState<number | null>(null);
  const H = 240;
  const pad = { l: 34, r: 12, t: 12, b: 28 };
  const w = Math.max(240, width);
  const max = Math.max(4, ...weeks.map((x) => x.count));
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const x = (i: number) => pad.l + (i * (w - pad.l - pad.r)) / Math.max(1, weeks.length - 1);
  const y = (v: number) => pad.t + (1 - v / top) * (H - pad.t - pad.b);
  const line = weeks.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.count).toFixed(1)}`).join('');
  const area = `${line}L${x(weeks.length - 1)},${y(0)}L${x(0)},${y(0)}Z`;
  const day = (d: string) => new Intl.DateTimeFormat(intlLocale(lng), { day: 'numeric', month: 'short' }).format(new Date(`${d}T12:00:00Z`));
  const ticks = Array.from({ length: top / step + 1 }, (_, k) => k * step);
  const hover = at !== null ? weeks[at] : null;

  return (
    <div ref={ref} className={classes.weeks} dir="ltr">
      <svg
        width={w}
        height={H}
        role="img"
        aria-label={t('studio.reports.perWeekLabel', {
          from: weeks[0] ? day(weeks[0].start) : '',
          n: formatNumber(
            weeks.reduce((a, b) => a + b.count, 0),
            lng,
          ),
        })}
        onMouseLeave={() => setAt(null)}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const i = Math.round(((e.clientX - r.left - pad.l) / (w - pad.l - pad.r)) * (weeks.length - 1));
          setAt(Math.max(0, Math.min(weeks.length - 1, i)));
        }}
      >
        {ticks.map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={w - pad.r} y1={y(v)} y2={y(v)} className={classes.grid0} />
            <text x={pad.l - 8} y={y(v)} className={classes.axis} textAnchor="end" dominantBaseline="middle">
              {formatNumber(v, lng)}
            </text>
          </g>
        ))}
        {weeks.map((p, i) =>
          i % 4 === 3 || i === weeks.length - 1 ? (
            <text key={p.start} x={x(i)} y={H - 8} className={classes.axis} textAnchor={i === weeks.length - 1 ? 'end' : 'middle'}>
              {day(p.start)}
            </text>
          ) : null,
        )}
        <path d={area} className={classes.area} />
        <path d={line} className={classes.line} />
        {hover && at !== null && (
          <g>
            <line x1={x(at)} x2={x(at)} y1={pad.t} y2={y(0)} className={classes.cross} />
            <circle cx={x(at)} cy={y(hover.count)} r={5} className={classes.dot} />
          </g>
        )}
      </svg>
      {hover && at !== null && (
        <div className={classes.tip} style={{ left: Math.min(Math.max(x(at), 90), w - 90), top: Math.max(y(hover.count) - 70, 0) }} role="status">
          <b>{t('studio.reports.tipCount', { count: hover.count, n: formatNumber(hover.count, lng) })}</b>
          <span>
            {t('studio.reports.weekOf', { date: day(hover.start) })}
            {hover.onTimePct !== null && ` · ${t('studio.reports.tipOnTime', { n: formatNumber(hover.onTimePct, lng) })}`}
          </span>
        </div>
      )}
    </div>
  );
}

function niceStep(max: number): number {
  const raw = max / 5;
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? raw;
}

/** Median time to the final decision per service, against the service's time limit (the tick). */
function ServiceTimes({ rows }: { rows: Overview['services'] }) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  if (!rows.length) return <Empty />;
  const max = Math.max(1, ...rows.flatMap((r) => [r.medianHours, r.limitHours ?? 0])) * 1.08;
  const h = (v: number) => t('studio.insights.hours', { n: formatNumber(v, lng) });
  return (
    <>
      <ul className={classes.bars}>
        {rows.map((r) => {
          const over = r.limitHours !== null && r.medianHours > r.limitHours;
          return (
            <li key={r.key} className={classes.barRow}>
              <span className={classes.barLabel}>
                <bdi>{text(r.label, lng)}</bdi>
              </span>
              <Tooltip
                label={`${text(r.label, lng)}: ${h(r.medianHours)}${r.limitHours !== null ? ` · ${t('studio.reports.limit', { time: h(r.limitHours) })}` : ''} · ${t('studio.reports.decidedN', { count: r.decided, n: formatNumber(r.decided, lng) })}`}
              >
                <span className={classes.barTrack} tabIndex={0}>
                  <i className={classes.bar} data-over={over || undefined} style={{ inlineSize: `${Math.max(1.5, (r.medianHours / max) * 100)}%` }} />
                  {r.limitHours !== null && <b className={classes.limit} style={{ insetInlineStart: `${(r.limitHours / max) * 100}%` }} />}
                  <span className={classes.barValue} style={{ insetInlineStart: `calc(${(labelAt(r.medianHours, r.limitHours) / max) * 100}% + 8px)` }}>
                    {h(r.medianHours)}
                  </span>
                </span>
              </Tooltip>
            </li>
          );
        })}
      </ul>
      <span className={classes.keys}>
        <Legend
          items={[
            { tone: 'brand', text: t('studio.reports.within') },
            { tone: 'bad', text: t('studio.reports.over') },
          ]}
        />
        <span className={classes.limitKey}>
          <b aria-hidden /> {t('studio.reports.timeLimit')}
        </span>
      </span>
    </>
  );
}

/** The value sits at the bar's end, or past the limit tick when the two would touch. */
function labelAt(median: number, limit: number | null): number {
  if (limit === null || median > limit) return median;
  return limit - median < limit * 0.12 ? limit : median;
}

/** Who requests wait on now: waiting, overdue and the median wait, longest first. */
function WaitTable({ rows }: { rows: Overview['waiting'] }) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const nameOf = useUserNames(rows.map((r) => r.userId));
  if (!rows.length) return <Empty text={t('studio.reports.nobodyWaiting')} />;
  const max = Math.max(1, ...rows.map((r) => r.medianHours));
  return (
    <table className={classes.wait} aria-label={t('studio.reports.wait')}>
      <thead>
        <tr>
          <th>{t('studio.reports.approver')}</th>
          <th className={classes.num}>{t('studio.reports.waiting')}</th>
          <th className={classes.num}>{t('studio.reports.overdueCol')}</th>
          <th>{t('studio.reports.medianWait')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.userId}>
            <td>
              <span className={classes.who}>
                <Avatar name={nameOf(r.userId)} color="initials" size={30} aria-hidden />
                <bdi>{nameOf(r.userId)}</bdi>
              </span>
            </td>
            <td className={classes.num}>{formatNumber(r.waiting, lng)}</td>
            <td className={classes.num} data-bad={r.overdue > 0 || undefined}>
              {formatNumber(r.overdue, lng)}
            </td>
            <td>
              <span className={classes.waitBar}>
                <span>{t('studio.insights.hours', { n: formatNumber(r.medianHours, lng) })}</span>
                <span className={classes.mini} aria-hidden>
                  <i style={{ inlineSize: `${(r.medianHours / max) * 100}%` }} data-bad={r.overdue > 0 || undefined} />
                </span>
              </span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** How the period's requests ended, as one bar of four parts, with counts in the legend. */
function Outcomes({ o }: { o: Overview }) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const parts = [
    { key: 'approved', v: o.outcomes.approved },
    { key: 'open', v: o.outcomes.open },
    { key: 'returned', v: o.outcomes.returned },
    { key: 'rejected', v: o.outcomes.rejected },
  ] as const;
  const total = parts.reduce((a, p) => a + p.v, 0);
  if (!total) return <Empty />;
  const pct = Math.round((o.outcomes.approved / total) * 100);
  return (
    <>
      <span className={classes.ended} aria-hidden>
        {parts
          .filter((p) => p.v > 0)
          .map((p) => (
            <Tooltip key={p.key} label={`${t(`studio.reports.outcome.${p.key}`)}: ${formatNumber(p.v, lng)}`}>
              <i data-part={p.key} style={{ flexGrow: p.v }} />
            </Tooltip>
          ))}
      </span>
      <Text size="sm" mt={8}>
        {t('studio.reports.approvedPct', { n: formatNumber(pct, lng) })}
      </Text>
      <ul className={classes.endedKey}>
        {parts.map((p) => (
          <li key={p.key}>
            <i data-part={p.key} aria-hidden />
            {t(`studio.reports.outcome.${p.key}`)} {formatNumber(p.v, lng)}
          </li>
        ))}
      </ul>
      {o.mostReturned && (
        <Text size="sm" c="var(--app-text-muted)" mt="md">
          {t('studio.reports.mostReturned', { name: text(o.mostReturned.label, lng), n: formatNumber(o.mostReturned.count, lng) })}
        </Text>
      )}
    </>
  );
}

function Empty({ text: label }: { text?: string }) {
  const { t } = useTranslation();
  return (
    <Text size="sm" c="var(--app-text-muted)" className={classes.empty}>
      {label ?? t('studio.reports.noData')}
    </Text>
  );
}
