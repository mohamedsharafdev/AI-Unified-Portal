import { Button, Card, Center, Stack } from '@mantine/core';
import { IconTrash } from '@tabler/icons-react';
import { useInfiniteQuery, useQueries, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import type { ApprovalView, Page, TaskView } from '../../api/types';
import { formatDate } from '../../app/format';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { ConfirmAction } from '../../components/ConfirmAction';
import { EmptyState } from '../../components/EmptyState';
import { PageHeader } from '../../components/PageHeader';
import { QueryState } from '../../components/QueryState';
import { type RecordRow, RecordList } from '../../components/RecordList';
import { StateBadge } from '../../components/StateBadge';
import { CtsDirectionChips, directionCounts, useCtsDirections } from '../inbox/CtsDirectionChips';
import { ModuleChips, moduleCounts } from '../inbox/ModuleChips';
import { moduleOf } from '../inbox/quick';
import { PreviewLayout, usePreview } from './Preview';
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
  const preview = usePreview();
  // Finished requests show how they ended (approved or rejected), not just "Closed".
  const closed = kind === 'completed' || kind === 'archived';
  const outcomes = useQueries({
    queries: (closed ? items : []).map((r) => ({
      queryKey: ['tasks', 'approval', r.id],
      queryFn: () => api.get<ApprovalView>(`/workflows/${r.id}`).catch(() => null),
      staleTime: 60_000,
    })),
  });
  const quick = kind !== 'draft';
  // Requests, completed and archived work: the same module filter as the inbox (All, Case, CTS, ITSM).
  const byModule = kind === 'open' || kind === 'completed' || kind === 'archived';
  const [params, setParams] = useSearchParams();
  const module = byModule ? (params.get('module') ?? 'all') : 'all';
  const setModule = (v: string | null) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (v) next.set('module', v);
        else next.delete('module');
        next.delete('dir');
        return next;
      },
      { replace: true },
    );

  // CTS has a second row: internal, incoming and outgoing correspondence.
  const ctsIds = module === 'cts' ? items.filter((r) => moduleOf(r.sysClassName) === 'cts').map((r) => r.id) : [];
  const directions = useCtsDirections(ctsIds, module === 'cts');
  const direction = module === 'cts' ? (params.get('dir') ?? 'all') : 'all';
  const setDirection = (v: string | null) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (v) next.set('dir', v);
        else next.delete('dir');
        return next;
      },
      { replace: true },
    );

  const discard = async (id: string) => {
    await api.delete(`/tasks/${id}/draft`);
    notify(t('lists.discarded'));
    await qc.invalidateQueries({ queryKey: ['tasks'] });
    await qc.invalidateQueries({ queryKey: ['counters'] });
  };

  const rows: RecordRow[] = items.flatMap((r, i) =>
    (module !== 'all' && moduleOf(r.sysClassName) !== module) || (direction !== 'all' && directions[r.id] !== direction)
      ? []
      : [
          {
            id: r.id,
            href: kind === 'draft' ? `/drafts/${r.id}` : `/requests/${r.id}`,
            number: r.number ?? t('lists.unnumbered'),
            title: r.shortDescription,
            status: <StateBadge state={r.state} outcome={closed ? outcomes[i]?.data?.instance.state : undefined} />,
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
          },
        ],
  );

  return (
    <>
      <PageHeader
        back={{ to: '/tasks/inbox', label: t('nav.inbox') }}
        title={t(`lists.${kind}.title`)}
        subtitle={i18n.exists(`lists.${kind}.hint`) ? t(`lists.${kind}.hint`) : undefined}
      />
      <PreviewLayout openId={quick ? preview.openId : null} onClose={preview.close}>
        {byModule && items.length > 0 && (
          <div className={classes.filters}>
            <ModuleChips counts={moduleCounts(items.map((r) => r.sysClassName))} value={module} onChange={setModule} />
            {module === 'cts' && <CtsDirectionChips counts={directionCounts(ctsIds, directions)} value={direction} onChange={setDirection} />}
          </div>
        )}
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
            onOpen={quick ? preview.open : undefined}
            openId={preview.openId}
          />
          {q.hasNextPage && (
            <Center mt="md">
              <Button variant="default" onClick={() => void q.fetchNextPage()} loading={q.isFetchingNextPage}>
                {t('lists.loadMore')}
              </Button>
            </Center>
          )}
        </ListBody>
      </PreviewLayout>
    </>
  );
}

/** Inbox: approvals waiting for me, including those I hold through a delegation. */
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
