import { Badge, Button, Card, Group, SegmentedControl, Stack, Table, Text, ThemeIcon, Title } from '@mantine/core';
import { IconAlertTriangle, IconCircleCheck, IconClockExclamation, IconDownload, IconPlugConnectedX } from '@tabler/icons-react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router';
import { formatDateTime, formatNumber } from '../../app/format';
import { useSession } from '../../app/session';
import { EmptyState } from '../../components/EmptyState';
import { LinkList } from '../../components/LinkList';
import { PageHeader } from '../../components/PageHeader';
import { QueryState } from '../../components/QueryState';
import type { StudioApp } from '../api';
import classes from '../Studio.module.css';
import { Muted } from './AdminShared';
import { ReportExport } from './ReportExport';
import { type Overview, ReportOverview } from './ReportOverview';

interface Bilingual {
  en: string;
  ar?: string;
}
interface Dashboard {
  directory: {
    connected: boolean;
    last: { status: string; trigger: string; startedAt: string; finishedAt: string | null; counts: Record<string, number>; error: string | null } | null;
    lastSuccessAt: string | null;
    failedLast7Days: number;
  };
  notifications: {
    days: number;
    byStatus: Record<string, number>;
    failures: {
      id: string;
      channel: string;
      status: string;
      error: string | null;
      recipientName: string;
      templateName: string;
      taskNumber: string | null;
      createdAt: string;
    }[];
  };
  overdue: { count: number; items: { taskId: string; number: string; title: string; scope: string; dueAt: string }[] };
  requests: { open: number; opened7d: number; closed7d: number };
  people: { active: number; disabled: number };
  reports: string[];
}
interface Report {
  appCode: string;
  title: Bilingual;
  days: number;
  columns: { key: string; label: Bilingual; unit: 'count' | 'hours' | 'percent' }[];
  rows: { key: string; label: Bilingual; values: Record<string, number | null> }[];
  totals: Record<string, number | null>;
}
interface Activity {
  items: {
    at: string;
    kind: 'change' | 'decision';
    table: string;
    action: string;
    rowId: string | null;
    changedFields: string[];
    summary: Record<string, unknown>;
  }[];
  next: string | null;
}

/** Bookkeeping columns every update touches; not worth showing. */
const NOISE = new Set(['updated_at', 'version']);
const fields = (f: string[]) => f.filter((x) => !NOISE.has(x));

const text = (b: Bilingual, lng: string) => (lng === 'ar' && b.ar ? b.ar : b.en);

/** A headline number with its label; tone marks a figure that needs attention (icon + word, never colour alone). */
function Figure({ label, value, attention }: { label: string; value: string; attention?: string }) {
  return (
    <Card className={classes.panel} padding="md">
      <Stack gap={4}>
        <Text size="sm" c="var(--app-text-muted)">
          {label}
        </Text>
        <Text fz={28} fw={600} lh={1.15} className={classes.figure}>
          {value}
        </Text>
        {attention && (
          <Group gap={4} wrap="nowrap">
            <IconAlertTriangle size={14} color="var(--mantine-color-red-7)" aria-hidden />
            <Text size="xs" c="red.8" fw={500}>
              {attention}
            </Text>
          </Group>
        )}
      </Stack>
    </Card>
  );
}

function Panel({ title, id, children, action }: { title: string; id: string; children: ReactNode; action?: ReactNode }) {
  return (
    <Card className={classes.panel} component="section" aria-labelledby={id}>
      <Stack gap="sm">
        <Group justify="space-between" align="center" wrap="nowrap">
          <Title order={2} size="h4" id={id}>
            {title}
          </Title>
          {action}
        </Group>
        {children}
      </Stack>
    </Card>
  );
}

/** Admin dashboard: requests, overdue work, directory sync and delivery problems, and the module reports. */
export function DashboardPage() {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const lng = i18n.language;
  const q = useQuery({
    queryKey: ['studio', 'insights', 'dashboard'],
    queryFn: () => api.get<Dashboard>('/studio/insights/dashboard'),
    refetchInterval: 60_000,
  });
  const apps = useQuery({ queryKey: ['studio', 'apps'], queryFn: () => api.get<StudioApp[]>('/studio/apps') });
  const d = q.data;
  const n = (v: number) => formatNumber(v, lng);
  const sent = d?.notifications.byStatus.sent ?? 0;
  const problems = (d?.notifications.byStatus.failed ?? 0) + (d?.notifications.byStatus.dead ?? 0);
  return (
    <>
      <PageHeader back={{ to: '/studio', label: t('studio.title') }} title={t('studio.insights.title')} subtitle={t('studio.insights.subtitle')} />
      <QueryState isLoading={q.isLoading} error={q.error} retry={() => void q.refetch()}>
        {d && (
          <Stack gap="lg">
            <div className={classes.figures} role="list" aria-label={t('studio.insights.figures')}>
              <div role="listitem">
                <Figure label={t('studio.insights.open')} value={n(d.requests.open)} />
              </div>
              <div role="listitem">
                <Figure
                  label={t('studio.insights.overdue')}
                  value={n(d.overdue.count)}
                  attention={d.overdue.count ? t('studio.insights.needsAction') : undefined}
                />
              </div>
              <div role="listitem">
                <Figure label={t('studio.insights.opened7d')} value={n(d.requests.opened7d)} />
              </div>
              <div role="listitem">
                <Figure label={t('studio.insights.closed7d')} value={n(d.requests.closed7d)} />
              </div>
              <div role="listitem">
                <Figure label={t('studio.insights.people')} value={n(d.people.active)} />
              </div>
            </div>

            <div className={classes.adminGrid}>
              <Stack gap="md">
                <Panel title={t('studio.insights.overdueTitle')} id="ins-overdue">
                  {d.overdue.items.length ? (
                    <LinkList
                      label={t('studio.insights.overdueTitle')}
                      rows={d.overdue.items.map((o) => ({
                        key: o.taskId,
                        href: `/requests/${o.taskId}`,
                        title: `${o.number} · ${o.title}`,
                        meta: [t('studio.insights.dueWas', { when: formatDateTime(o.dueAt, lng) }), t(`studio.insights.scope.${o.scope}`)],
                        trail: (
                          <Badge color="red" variant="light" leftSection={<IconClockExclamation size={12} aria-hidden />}>
                            {t('studio.insights.late')}
                          </Badge>
                        ),
                      }))}
                    />
                  ) : (
                    <EmptyState title={t('studio.insights.noneOverdue')} icon={<IconCircleCheck size={24} stroke={1.5} />} />
                  )}
                </Panel>
                <Panel title={t('studio.insights.reportsTitle')} id="ins-reports">
                  <LinkList
                    label={t('studio.insights.reportsTitle')}
                    rows={d.reports.map((code) => {
                      const app = apps.data?.find((a) => a.code === code);
                      return {
                        key: code,
                        href: `/studio/reports/${code}`,
                        title: app ? (lng === 'ar' && app.nameAr ? app.nameAr : app.name) : code,
                        meta: t('studio.insights.reportHint'),
                      };
                    })}
                  />
                </Panel>
              </Stack>
              <Stack gap="md">
                <Panel
                  title={t('studio.insights.directoryTitle')}
                  id="ins-directory"
                  action={
                    <Button component={Link} to="/studio/people" variant="subtle" size="compact-md">
                      {t('studio.insights.openPeople')}
                    </Button>
                  }
                >
                  <DirectoryHealth d={d.directory} />
                </Panel>
                <Panel
                  title={t('studio.insights.deliveryTitle')}
                  id="ins-delivery"
                  action={
                    <Button component={Link} to="/studio/notifications?tab=log" variant="subtle" size="compact-md">
                      {t('studio.insights.openLog')}
                    </Button>
                  }
                >
                  <Muted>{t('studio.insights.deliverySummary', { sent: n(sent), problems: n(problems) })}</Muted>
                  {d.notifications.failures.length ? (
                    <ul className={classes.plainList} aria-label={t('studio.insights.deliveryTitle')}>
                      {d.notifications.failures.map((f) => (
                        <li key={f.id}>
                          <ThemeIcon variant="light" color="red" size="md" aria-hidden>
                            <IconPlugConnectedX size={16} />
                          </ThemeIcon>
                          <Stack gap={0} miw={0}>
                            <Text size="sm" fw={500}>
                              <bdi>{f.templateName}</bdi> · <bdi>{f.recipientName}</bdi>
                              {f.taskNumber ? ` · ${f.taskNumber}` : ''}
                            </Text>
                            <Text size="xs" c="var(--app-text-muted)" lineClamp={2}>
                              {t(`studio.insights.delivery.${f.status}`)} · {formatDateTime(f.createdAt, lng)} · <bdi dir="ltr">{f.error ?? ''}</bdi>
                            </Text>
                          </Stack>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <Group gap={6}>
                      <IconCircleCheck size={16} color="var(--mantine-color-green-7)" aria-hidden />
                      <Text size="sm">{t('studio.insights.noDeliveryProblems')}</Text>
                    </Group>
                  )}
                </Panel>
              </Stack>
            </div>
          </Stack>
        )}
      </QueryState>
    </>
  );
}

function DirectoryHealth({ d }: { d: Dashboard['directory'] }) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  if (!d.connected) return <Muted>{t('studio.insights.directoryOff')}</Muted>;
  if (!d.last) return <Muted>{t('studio.insights.directoryNever')}</Muted>;
  const failed = d.last.status === 'failed';
  return (
    <Stack gap="xs">
      <Group gap="xs">
        <Badge
          color={failed ? 'red' : d.last.status === 'running' ? 'yellow' : 'green'}
          variant="light"
          leftSection={failed ? <IconAlertTriangle size={12} aria-hidden /> : <IconCircleCheck size={12} aria-hidden />}
        >
          {t(`studio.directory.status.${d.last.status}`)}
        </Badge>
        <Text size="sm">{formatDateTime(d.last.finishedAt ?? d.last.startedAt, lng)}</Text>
      </Group>
      {failed && d.last.error && (
        <Text size="sm" c="red.8">
          <bdi dir="ltr">{d.last.error}</bdi>
        </Text>
      )}
      {failed && <Muted>{t('studio.insights.lastSuccess', { when: d.lastSuccessAt ? formatDateTime(d.lastSuccessAt, lng) : '–' })}</Muted>}
      {d.failedLast7Days > 0 && <Muted>{t('studio.insights.failedRuns', { count: d.failedLast7Days })}</Muted>}
    </Stack>
  );
}

const PERIODS = ['7', '30', '90', '365'];

/** A module's report: one table, a row per service, and the totals. */
export function ReportPage() {
  const { t, i18n } = useTranslation();
  const { app = '' } = useParams();
  const { api } = useSession();
  const [params, setParams] = useSearchParams();
  const days = PERIODS.includes(params.get('days') ?? '') ? params.get('days')! : '30';
  const lng = i18n.language;
  const q = useQuery({ queryKey: ['studio', 'insights', 'report', app, days], queryFn: () => api.get<Report>(`/studio/insights/reports/${app}?days=${days}`) });
  const apps = useQuery({ queryKey: ['studio', 'apps'], queryFn: () => api.get<StudioApp[]>('/studio/apps') });
  const appRow = apps.data?.find((a) => a.code === app);
  const appName = appRow ? (lng === 'ar' && appRow.nameAr ? appRow.nameAr : appRow.name) : app;
  const overview = useQuery({
    queryKey: ['studio', 'insights', 'overview', app, days],
    queryFn: () => api.get<Overview>(`/studio/insights/reports/${app}/overview?days=${days}`),
    retry: false,
  });
  const r = q.data;
  const [exporting, setExporting] = useState(false);
  const cell = (v: number | null | undefined, unit: string) =>
    v === null || v === undefined
      ? '–'
      : unit === 'percent'
        ? `${formatNumber(v, lng)}%`
        : unit === 'hours'
          ? t('studio.insights.hours', { n: formatNumber(v, lng) })
          : formatNumber(v, lng);
  return (
    <>
      <PageHeader
        back={{ to: '/studio/dashboard', label: t('studio.insights.title') }}
        title={t('studio.reports.title')}
        subtitle={t('studio.reports.subtitle', { app: appName })}
        actions={
          <>
            <SegmentedControl
              value={days}
              onChange={(v) => setParams({ days: v }, { replace: true })}
              data={PERIODS.map((p) => ({ value: p, label: t(`studio.insights.period.${p}`) }))}
              aria-label={t('studio.insights.periodLabel')}
              className={classes.periods}
            />
            {r && (
              <Button variant="default" leftSection={<IconDownload size={18} />} onClick={() => setExporting(true)}>
                {t('studio.export.button')}
              </Button>
            )}
          </>
        }
      />
      {r && <ReportExport opened={exporting} onClose={() => setExporting(false)} app={app} appName={appName} days={days} report={r} />}
      {overview.data && <ReportOverview o={overview.data} />}
      <Stack gap="md">
        {r && (
          <Title order={2} size="h4">
            {t('studio.reports.table', { name: text(r.title, lng) })}
          </Title>
        )}
        <QueryState isLoading={q.isLoading} error={q.error} retry={() => void q.refetch()}>
          {r &&
            (r.rows.length ? (
              <Card className={classes.panel} padding={0}>
                <Table.ScrollContainer minWidth={720}>
                  <Table verticalSpacing="sm" horizontalSpacing="md" striped aria-label={text(r.title, lng)}>
                    <Table.Thead>
                      <Table.Tr>
                        <Table.Th>{t('studio.insights.service')}</Table.Th>
                        {r.columns.map((c) => (
                          <Table.Th key={c.key} className={classes.num}>
                            {text(c.label, lng)}
                          </Table.Th>
                        ))}
                      </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {r.rows.map((row) => (
                        <Table.Tr key={row.key}>
                          <Table.Td miw="10rem">
                            <Text component={Link} to={`/studio/apps/${app}/services/${row.key}`} size="sm" fw={500} c="inherit">
                              <bdi>{text(row.label, lng)}</bdi>
                            </Text>
                          </Table.Td>
                          {r.columns.map((c) => (
                            <Table.Td key={c.key} className={classes.num}>
                              {cell(row.values[c.key], c.unit)}
                            </Table.Td>
                          ))}
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                    <Table.Tfoot>
                      <Table.Tr className={classes.totals}>
                        <Table.Th scope="row">{t('studio.insights.total')}</Table.Th>
                        {r.columns.map((c) => (
                          <Table.Td key={c.key} className={classes.num}>
                            {cell(r.totals[c.key], c.unit)}
                          </Table.Td>
                        ))}
                      </Table.Tr>
                    </Table.Tfoot>
                  </Table>
                </Table.ScrollContainer>
              </Card>
            ) : (
              <Card className={classes.panel}>
                <EmptyState title={t('studio.insights.noRequests')} />
              </Card>
            ))}
        </QueryState>
      </Stack>
    </>
  );
}

/** What a person did in the portal: changes and approval decisions, newest first. */
export function ActivityPanel({ userId }: { userId: string }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const lng = i18n.language;
  const q = useInfiniteQuery({
    queryKey: ['studio', 'insights', 'activity', userId],
    queryFn: ({ pageParam }) => api.get<Activity>(`/studio/insights/activity/${userId}${pageParam ? `?before=${encodeURIComponent(pageParam)}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (last) => last.next ?? undefined,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const describe = (i: Activity['items'][number]) => {
    const what = t(`studio.insights.tables.${i.table}`, { defaultValue: i.table });
    if (i.kind === 'decision') return t(`studio.insights.decided.${i.action}`, { defaultValue: i.action, number: String(i.summary.number ?? '') });
    const ref = typeof i.summary.number === 'string' ? ` ${i.summary.number}` : typeof i.summary.name === 'string' ? ` “${i.summary.name}”` : '';
    return `${t(`studio.insights.actions.${i.action}`)} · ${what}${ref}`;
  };
  return (
    <Panel title={t('studio.insights.activityTitle')} id="ins-activity">
      <QueryState isLoading={q.isLoading} error={q.error} retry={() => void q.refetch()}>
        {items.length ? (
          <Stack gap="sm">
            <ol className={classes.timeline} aria-label={t('studio.insights.activityTitle')}>
              {items.map((i, k) => (
                <li key={`${i.at}-${k}`}>
                  <Text size="sm">
                    <bdi>{describe(i)}</bdi>
                  </Text>
                  <Text size="xs" c="var(--app-text-muted)">
                    {formatDateTime(i.at, lng)}
                    {fields(i.changedFields).length ? ` · ${t('studio.insights.changed', { fields: fields(i.changedFields).slice(0, 4).join(', ') })}` : ''}
                  </Text>
                </li>
              ))}
            </ol>
            {q.hasNextPage && (
              <Button variant="default" onClick={() => void q.fetchNextPage()} loading={q.isFetchingNextPage} className={classes.inlineAdd}>
                {t('studio.insights.more')}
              </Button>
            )}
          </Stack>
        ) : (
          <Muted>{t('studio.insights.noActivity')}</Muted>
        )}
      </QueryState>
    </Panel>
  );
}
