import { Button, Card, Center, Stack } from '@mantine/core';
import { IconTrash } from '@tabler/icons-react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { InboxItem, Page, TaskView } from '../../api/types';
import { formatDate } from '../../app/format';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { ConfirmAction } from '../../components/ConfirmAction';
import { EmptyState } from '../../components/EmptyState';
import { PageHeader } from '../../components/PageHeader';
import { QueryState } from '../../components/QueryState';
import { type RecordRow, RecordList } from '../../components/RecordList';
import { StateBadge } from '../../components/StateBadge';
import { useUserNames } from '../../components/useUserNames';
import classes from './TaskListPage.module.css';

export type ListKind = 'draft' | 'open' | 'completed' | 'archived' | 'todo';

/** Drafts, My requests, Completed, Archived and To-Do: one screen, one query each, newest first, paged. */
export function TaskListPage({ kind }: { kind: ListKind }) {
  const { t, i18n } = useTranslation();
  const { api, language } = useSession();
  const qc = useQueryClient();
  const q = useInfiniteQuery({
    queryKey: ['tasks', 'list', kind],
    queryFn: ({ pageParam }) =>
      kind === 'todo'
        ? api.get<Page<TaskView>>('/tasks/todo', {
            after: pageParam,
            limit: 25,
          })
        : api.get<Page<TaskView>>('/tasks/mine', {
            filter: kind,
            after: pageParam,
            limit: 25,
          }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // Lists change as other people act (approvals, closure): always fresh when opened.
    staleTime: 0,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];

  const discard = async (id: string) => {
    await api.delete(`/tasks/${id}/draft`);
    notify(t('lists.discarded'));
    await qc.invalidateQueries({ queryKey: ['tasks'] });
    await qc.invalidateQueries({ queryKey: ['counters'] });
  };

  const rows: RecordRow[] = items.map((r) => ({
    id: r.id,
    href: kind === 'draft' ? `/drafts/${r.id}` : `/requests/${r.id}`,
    number: r.number ?? t('lists.unnumbered'),
    title: r.shortDescription,
    status: <StateBadge state={r.state} />,
    date: formatDate(kind === 'completed' || kind === 'archived' ? r.closedAt : r.createdAt, language),
    actions:
      kind === 'draft' ? (
        <ConfirmAction
          label={t('lists.discard')}
          title={t('lists.discardConfirmTitle')}
          message={t('lists.discardConfirm')}
          confirmLabel={t('lists.discard')}
          cancelLabel={t('lists.cancel')}
          onConfirm={() => discard(r.id)}
          icon={<IconTrash size={16} />}
          buttonProps={{ size: 'compact-sm' }}
        />
      ) : undefined,
  }));

  return (
    <>
      <PageHeader title={t(`lists.${kind}.title`)} subtitle={i18n.exists(`lists.${kind}.hint`) ? t(`lists.${kind}.hint`) : undefined} />
      <ListBody isLoading={q.isLoading} error={q.error} retry={() => void q.refetch()} empty={items.length === 0} emptyTitle={t(`lists.${kind}.empty`)}>
        <RecordList
          label={t(`lists.${kind}.title`)}
          headings={{
            number: t('lists.number'),
            title: t('lists.description'),
            status: t('lists.state'),
            date: kind === 'completed' || kind === 'archived' ? t('request.closed') : t('lists.created'),
          }}
          rows={rows}
        />
        {q.hasNextPage && (
          <Center mt="md">
            <Button variant="default" onClick={() => void q.fetchNextPage()} loading={q.isFetchingNextPage}>
              {t('lists.loadMore')}
            </Button>
          </Center>
        )}
      </ListBody>
    </>
  );
}

/** Inbox: approvals waiting for me, including those I hold through a delegation. */
export function InboxPage() {
  const { t } = useTranslation();
  const { api, language } = useSession();
  const q = useInfiniteQuery({
    queryKey: ['tasks', 'inbox'],
    queryFn: ({ pageParam }) =>
      api.get<InboxItem[]>('/workflows/inbox', {
        limit: 25,
        afterOpenedAt: pageParam?.openedAt,
        afterStepId: pageParam?.stepId,
      }),
    initialPageParam: undefined as { openedAt: string; stepId: string } | undefined,
    getNextPageParam: (last) =>
      last.length === 25
        ? {
            openedAt: last[last.length - 1]!.openedAt,
            stepId: last[last.length - 1]!.stepId,
          }
        : undefined,
    staleTime: 0,
  });
  const items = q.data?.pages.flat() ?? [];
  const nameOf = useUserNames(items.map((i) => i.onBehalfOf));

  return (
    <>
      <PageHeader title={t('lists.inbox.title')} subtitle={t('lists.inbox.hint')} />
      <ListBody isLoading={q.isLoading} error={q.error} retry={() => void q.refetch()} empty={items.length === 0} emptyTitle={t('lists.inbox.empty')}>
        <RecordList
          label={t('lists.inbox.title')}
          headings={{
            number: t('lists.number'),
            title: t('lists.description'),
            status: t('lists.stage'),
            date: t('lists.received'),
          }}
          rows={items.map((i) => ({
            id: i.stepId,
            href: `/requests/${i.taskId}`,
            number: i.number ?? '',
            title: i.shortDescription,
            meta: i.onBehalfOf ? t('lists.onBehalfOf', { name: nameOf(i.onBehalfOf) }) : undefined,
            status: (language === 'ar' && i.stageNameAr) || i.stageName,
            date: formatDate(i.openedAt, language),
          }))}
        />
        {q.hasNextPage && (
          <Center mt="md">
            <Button variant="default" onClick={() => void q.fetchNextPage()} loading={q.isFetchingNextPage}>
              {t('lists.loadMore')}
            </Button>
          </Center>
        )}
      </ListBody>
    </>
  );
}

function ListBody({
  isLoading,
  error,
  retry,
  empty,
  emptyTitle,
  children,
}: {
  isLoading: boolean;
  error: unknown;
  retry: () => void;
  empty: boolean;
  emptyTitle: string;
  children: React.ReactNode;
}) {
  return (
    <QueryState isLoading={isLoading} error={error} retry={retry}>
      {empty ? (
        <Card className={classes.panel}>
          <EmptyState title={emptyTitle} />
        </Card>
      ) : (
        <Stack gap={0}>{children}</Stack>
      )}
    </QueryState>
  );
}
