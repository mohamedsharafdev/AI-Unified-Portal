import { Anchor, Button, Card, Skeleton, Text, Title } from '@mantine/core';
import { IconCircleCheck, IconCircleX } from '@tabler/icons-react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { ApprovalView, Page, TaskView } from '../../api/types';
import { formatDate } from '../../app/format';
import { useSession } from '../../app/session';
import { useCtsSummaries } from '../inbox/CtsDirectionChips';
import classes from './HomePage.module.css';
import { useQuickOpen } from '../lists/quickOpen';

/**
 * Request cards shared by Home, the inbox and Services: your requests still running (with where
 * each one is) and your requests that finished (with how they ended).
 */

/** Your open requests, the ones sent back to you first. Same queries as Home's figures, so one fetch serves both. */
export function MyRequestsCard({ rows, viewAll, id = 'mine-requests' }: { rows: number; viewAll: string; id?: string }) {
  const { t } = useTranslation();
  const { api } = useSession();
  const mine = useQuery({ queryKey: ['tasks', 'mine', 'home'], queryFn: () => api.get<Page<TaskView>>('/tasks/mine', { filter: 'open', limit: 50 }) });
  const returnedIds = useQuery({ queryKey: ['tasks', 'returned'], queryFn: () => api.get<string[]>('/workflows/returned-to-me') });
  const returned = useMemo(() => new Set(returnedIds.data ?? []), [returnedIds.data]);
  const items = useMemo(() => [...(mine.data?.items ?? [])].sort((a, b) => Number(returned.has(b.id)) - Number(returned.has(a.id))), [mine.data, returned]);
  if (mine.data && items.length === 0)
    return <CompactEmpty id={id} title={t('home.mine')} text={t('home.mineEmptyShort')} action={{ to: '/services', label: t('home.startOne') }} />;
  return (
    <Card className={classes.card} padding={0} component="section" aria-labelledby={`${id}-title`} id={id}>
      <div className={classes.cardHead}>
        <Title order={2} id={`${id}-title`} className={classes.cardTitle}>
          {t('home.mine')}
          {mine.data && items.length > 0 && <span className={classes.count}>{items.length}</span>}
        </Title>
        <Anchor component={Link} to={viewAll} size="sm" fw={600}>
          {t('home.viewAll')}
        </Anchor>
      </div>
      {mine.isLoading ? <RowsSkeleton n={2} /> : <MyRequests items={items.slice(0, rows)} returned={returned} />}
    </Card>
  );
}

/** Your requests that finished, newest first: approved or rejected, and when. */
export function CompletedCard({ rows, id = 'completed-requests' }: { rows: number; id?: string }) {
  const quickOpen = useQuickOpen();
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const done = useQuery({
    queryKey: ['tasks', 'mine', 'completed', rows],
    queryFn: () => api.get<Page<TaskView>>('/tasks/mine', { filter: 'completed', limit: rows }),
  });
  const items = done.data?.items ?? [];
  const outcomes = useQueries({
    queries: items.map((r) => ({
      queryKey: ['tasks', 'approval', r.id],
      queryFn: () => api.get<ApprovalView>(`/workflows/${r.id}`).catch(() => null),
      staleTime: 60_000,
    })),
  });
  if (done.data && items.length === 0)
    return (
      <CompactEmpty id={id} title={t('home.completed')} text={t('home.completedEmptyShort')} action={{ to: '/tasks/completed', label: t('home.viewAll') }} />
    );
  return (
    <Card className={classes.card} padding={0} component="section" aria-labelledby={`${id}-title`}>
      <div className={classes.cardHead}>
        <Title order={2} id={`${id}-title`} className={classes.cardTitle}>
          {t('home.completed')}
        </Title>
        <Anchor component={Link} to="/tasks/completed" size="sm" fw={600}>
          {t('home.viewAll')}
        </Anchor>
      </div>
      {done.isLoading ? (
        <RowsSkeleton n={2} />
      ) : items.length === 0 ? (
        <div className={classes.emptyMine}>
          <Text size="sm" c="var(--app-text-muted)">
            {t('home.completedEmpty')}
          </Text>
        </div>
      ) : (
        <ul className={classes.list}>
          {items.map((r, i) => {
            const state = outcomes[i]?.data?.instance.state;
            const rejected = state === 'rejected';
            return (
              <li key={r.id} className={classes.item}>
                <Link to={`/requests/${r.id}`} className={classes.itemText} onClick={quickOpen(r.id)}>
                  <span className={classes.ref}>{r.number ?? t('lists.unnumbered')}</span>
                  <span className={classes.itemTitle}>
                    <bdi>{r.shortDescription}</bdi>
                  </span>
                  <span className={classes.meta}>{t('home.closedOn', { date: formatDate(r.closedAt ?? r.updatedAt, i18n.language) })}</span>
                </Link>
                <span className={classes.outcome} data-tone={rejected ? 'bad' : 'good'}>
                  {rejected ? <IconCircleX size={15} aria-hidden /> : <IconCircleCheck size={15} aria-hidden />}
                  {rejected ? t('home.outcome.rejected') : state === 'approved' ? t('home.outcome.approved') : t('home.outcome.done')}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

/** Where each of your requests is: one segment per approval stage, and what you can do next. */
function MyRequests({ items, returned }: { items: TaskView[]; returned: Set<string> }) {
  const quickOpen = useQuickOpen();
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const paths = useQueries({
    queries: items.map((r) => ({
      queryKey: ['tasks', 'approval', r.id],
      queryFn: () => api.get<ApprovalView>(`/workflows/${r.id}`).catch(() => null),
      staleTime: 30_000,
    })),
  });
  // Memos read by their official reference and their own state (sent is not "in review").
  const cts = useCtsSummaries(items.filter((r) => r.sysClassName.startsWith('cts_')).map((r) => r.id));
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
        const memo = cts[r.id];
        return (
          <li key={r.id} className={classes.item}>
            <Link to={`/requests/${r.id}`} className={classes.itemText} onClick={quickOpen(r.id)}>
              <span className={classes.ref}>{memo ? (memo.referenceNo ?? t('cts.state.draft')) : (r.number ?? t('lists.unnumbered'))}</span>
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
                {memo && memo.ctsState !== 'awaiting_approval' ? t(`cts.state.${memo.ctsState}`) : t('home.inReview')}
              </span>
            )}
          </li>
        );
      })}
    </ul>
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

/** An empty card folds to one line: its title, a short note and its link. */
function CompactEmpty({ id, title, text, action }: { id: string; title: string; text: string; action: { to: string; label: string } }) {
  return (
    <Card className={`${classes.card} ${classes.compact}`} padding={0} component="section" aria-labelledby={`${id}-title`} id={id} data-empty>
      <Title order={2} id={`${id}-title`} className={classes.cardTitle}>
        {title}
      </Title>
      <Text size="sm" c="var(--app-text-muted)" className={classes.compactText}>
        {text}
      </Text>
      <Anchor component={Link} to={action.to} size="sm" fw={600} className={classes.compactLink}>
        {action.label}
      </Anchor>
    </Card>
  );
}
