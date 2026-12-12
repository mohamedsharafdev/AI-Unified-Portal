import { Badge, Button, Center, SegmentedControl } from '@mantine/core';
import { IconArrowBackUp, IconCircleCheck, IconCircleX } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import type { MyAction } from '../../api/types';
import { formatDate } from '../../app/format';
import { useSession } from '../../app/session';
import { PageHeader } from '../../components/PageHeader';
import { QueryState } from '../../components/QueryState';
import { type RecordRow, RecordList } from '../../components/RecordList';
import { EmptyState } from '../../components/EmptyState';
import { Card } from '@mantine/core';
import { PreviewLayout, usePreview } from './Preview';
import classes from './TaskListPage.module.css';

type Filter = 'all' | 'open' | 'closed';
const ICON = { approve: IconCircleCheck, reject: IconCircleX, return: IconArrowBackUp } as const;

/** Everything I approved, rejected or returned, and where each request stands now: to follow my work. */
export function MyActionsPage() {
  const { t } = useTranslation();
  const { api, language } = useSession();
  const [params, setParams] = useSearchParams();
  const filter = (['open', 'closed'].includes(params.get('show') ?? '') ? params.get('show') : 'all') as Filter;
  const [limit, setLimit] = [Number(params.get('n') ?? 50), (n: number) => setParams((p) => (p.set('n', String(n)), p), { replace: true })];
  const q = useQuery({ queryKey: ['my-actions', filter, limit], queryFn: () => api.get<MyAction[]>('/workflows/my-actions', { filter, limit }), staleTime: 0 });
  const preview = usePreview();
  const items = q.data ?? [];
  const stage = (en: string | null, ar: string | null) => (language === 'ar' && ar) || en || '';

  const rows: RecordRow[] = items.map((a) => {
    const Icon = ICON[a.decision];
    const open = !a.closedAt;
    return {
      id: a.taskId,
      href: `/requests/${a.taskId}`,
      number: a.number ?? t('lists.unnumbered'),
      title: a.title,
      meta: (
        <>
          <span className={classes.did} data-decision={a.decision}>
            <Icon size={15} aria-hidden />
            {t(`actions.did.${a.decision}`, { stage: stage(a.stageName, a.stageNameAr) })}
          </span>
          {' · '}
          {a.requester}
        </>
      ),
      status: open ? (
        <Badge color={a.outcome === 'returned' ? 'yellow' : 'brand'} variant="light">
          {a.outcome === 'returned'
            ? t('actions.now.returned')
            : a.currentStageName
              ? t('actions.now.with', { stage: stage(a.currentStageName, a.currentStageNameAr) })
              : t('actions.now.inProgress')}
        </Badge>
      ) : (
        <Badge color={a.outcome === 'rejected' ? 'red' : 'green'} variant="light">
          {a.outcome === 'rejected' ? t('actions.now.rejected') : t('actions.now.done')}
        </Badge>
      ),
      date: formatDate(a.decidedAt, language),
    };
  });

  return (
    <>
      <PageHeader back={{ to: '/tasks/inbox', label: t('nav.inbox') }} title={t('actions.title')} subtitle={t('actions.hint')} />
      <SegmentedControl
        className={classes.filters}
        value={filter}
        onChange={(v) => setParams((p) => (v === 'all' ? p.delete('show') : p.set('show', v), p.delete('open'), p))}
        data={(['all', 'open', 'closed'] as const).map((v) => ({ value: v, label: t(`actions.filter.${v}`) }))}
        aria-label={t('actions.filter.label')}
      />
      <PreviewLayout openId={preview.openId} onClose={preview.close}>
        <QueryState isLoading={q.isLoading} error={q.error} retry={() => void q.refetch()}>
          {items.length === 0 ? (
            <Card className={classes.panel}>
              <EmptyState title={t(`actions.empty.${filter}`)} />
            </Card>
          ) : (
            <>
              <RecordList
                label={t('actions.title')}
                headings={{ number: t('lists.number'), title: t('lists.description'), status: t('actions.nowHeading'), date: t('actions.when') }}
                rows={rows}
                onOpen={preview.open}
                openId={preview.openId}
              />
              {items.length >= limit && (
                <Center mt="md">
                  <Button variant="default" onClick={() => setLimit(limit + 50)}>
                    {t('lists.loadMore')}
                  </Button>
                </Center>
              )}
            </>
          )}
        </QueryState>
      </PreviewLayout>
    </>
  );
}
