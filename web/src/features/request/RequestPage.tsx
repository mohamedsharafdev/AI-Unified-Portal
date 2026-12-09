import { Card, Grid, Group, SimpleGrid, Stack, Text, Title } from '@mantine/core';
import { IconX } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Navigate, useParams } from 'react-router';
import { ApiError } from '../../api/client';
import type { ApprovalView, CaseView, FieldSpec, TaskDetail } from '../../api/types';
import { formatDate, formatDateTime, formatNumber, localized } from '../../app/format';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { ConfirmAction } from '../../components/ConfirmAction';
import { PageHeader } from '../../components/PageHeader';
import { QueryState } from '../../components/QueryState';
import { StateBadge } from '../../components/StateBadge';
import { useUserNames } from '../../components/useUserNames';
import { AttachmentList } from '../service/AttachmentField';
import { ApprovalTimeline } from './ApprovalTimeline';
import { FulfilmentInfo, FulfilmentPanel, FulfilmentTaskPanel, ResubmitPanel } from './CasePanels';
import { DecisionPanel, type StageField } from './DecisionPanel';
import classes from './RequestPage.module.css';

/** A request: what was asked, where it is in the approval, and (for an approver) the decision. */
export function RequestPage() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const { api, me, language } = useSession();
  const qc = useQueryClient();
  // Always fresh when opened: other people move the request on (decisions, closure).
  const task = useQuery({
    queryKey: ['tasks', 'detail', id, language],
    queryFn: () => api.get<TaskDetail>(`/tasks/${id}`),
    staleTime: 0,
  });
  const approval = useQuery({
    queryKey: ['tasks', 'approval', id],
    queryFn: async () => {
      try {
        return await api.get<ApprovalView>(`/workflows/${id}`);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
    enabled: !!task.data && task.data.state !== 'draft',
    staleTime: 0,
  });
  // Case Workflow: the stage-aware view (what this user may see and change), stages with deadlines, fulfilment.
  const isCase = task.data?.sysClassName === 'workflow_case' && task.data.state !== 'draft';
  const caseView = useQuery({
    queryKey: ['tasks', 'case', id, language],
    queryFn: () => api.get<CaseView>(`/case-workflow/cases/${id}`),
    enabled: isCase,
    staleTime: 0,
    // Others move a running request on (decisions are applied by the worker a moment later).
    refetchInterval: (q) => (q.state.data && ['closed', 'cancelled'].includes(q.state.data.caseState) ? false : 15_000),
  });
  const d = task.data;
  const a = approval.data;
  const cv = isCase ? caseView.data : undefined;
  const nameOf = useUserNames([
    d?.openedBy,
    ...(a?.steps.flatMap((s) => s.approvers.map((x) => x.user_id)) ?? []),
    ...(a?.instance.stages.flatMap((s) => s.approvers) ?? []),
    ...(a?.decisions.flatMap((x) => [x.actor_id, x.on_behalf_of]) ?? []),
    a?.myPendingStep?.onBehalfOf,
  ]);

  if (d?.state === 'draft') return <Navigate to={`/drafts/${d.id}`} replace />;

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['tasks'] });
    await qc.invalidateQueries({ queryKey: ['counters'] });
  };

  const cancel = async () => {
    await api.post(`/tasks/${id}/cancel`);
    notify(t('request.cancelled'));
    await refresh();
  };

  const canCancel = d && d.openedBy === me.id && !['closed', 'cancelled'].includes(d.state);
  const outcome = (d?.extension.outcome as string | null | undefined) ?? null;
  const currentStage = a?.instance.stages.find((s) => s.index === a.instance.current_stage);
  const specs = new Map((d?.form?.fields ?? []).map((f) => [f.key, f]));
  // Case Workflow answers: only what this user may see, with values as the server gave them.
  const shownFields = cv ? cv.fields.filter((f) => f.visible && specs.has(f.key)).map((f) => specs.get(f.key)!) : (d?.form?.fields ?? []);
  const shownData = cv
    ? Object.fromEntries(cv.fields.filter((f) => f.visible && f.value !== undefined).map((f) => [f.key, f.value]))
    : (d?.request?.formData ?? {});
  const stageFields: StageField[] =
    cv?.viewer === 'approver' ? cv.fields.filter((f) => f.editable && specs.has(f.key)).map((f) => ({ spec: specs.get(f.key)!, access: f })) : [];
  const deadlines = Object.fromEntries((cv?.stages ?? []).filter((s) => !s.decision).map((s) => [s.stageKey, { dueAt: s.dueAt, breached: s.breached }]));
  const pending = a?.myPendingStep && (!isCase || cv?.viewer === 'approver') ? a.myPendingStep : null;

  return (
    <QueryState isLoading={task.isLoading} error={task.error} retry={() => void task.refetch()} notFound={t('request.notFound')}>
      {d && (
        <>
          <PageHeader
            eyebrow={
              <Group gap="sm" component="span">
                <Text span ff="monospace" fw={600} c="var(--mantine-color-text)">
                  {d.number}
                </Text>
                {/* A Case Workflow request waits for its own state, so the badge never flips from Open to Awaiting approval. */}
                {(!isCase || cv) && <StateBadge state={d.state} outcome={outcome} detail={cv?.caseState} />}
              </Group>
            }
            title={<bdi>{d.shortDescription}</bdi>}
            actions={
              canCancel ? (
                <ConfirmAction
                  label={t('request.cancel')}
                  title={t('request.cancelConfirmTitle')}
                  message={t('request.cancelConfirm')}
                  confirmLabel={t('request.cancel')}
                  cancelLabel={t('request.keep')}
                  onConfirm={cancel}
                  icon={<IconX size={16} />}
                />
              ) : undefined
            }
          />
          <Grid gap="lg">
            <Grid.Col span={{ base: 12, md: 7 }} order={{ base: 2, md: 1 }}>
              <Stack gap="lg">
                <Card className={classes.panel}>
                  <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="md" verticalSpacing="sm" mb="lg">
                    {d.service && <Meta label={t('request.service')} value={d.service.name} />}
                    <Meta label={t('request.requestedBy')} value={nameOf(d.openedBy)} />
                    <Meta label={t('request.created')} value={formatDateTime(d.createdAt, language)} />
                    {d.closedAt ? (
                      <Meta label={t('request.closed')} value={formatDateTime(d.closedAt, language)} />
                    ) : (
                      currentStage && <Meta label={t('request.currentStage')} value={currentStage.name} />
                    )}
                  </SimpleGrid>
                  {d.sysClassName === 'case_fulfilment' && <FulfilmentInfo task={d} />}
                  {d.sysClassName !== 'case_fulfilment' && (
                    <>
                      <Title order={2} size="h3" mb="md">
                        {t('request.answers')}
                      </Title>
                      <Answers taskId={d.id} fields={shownFields} data={shownData} nameOf={nameOf} />
                    </>
                  )}
                </Card>
                {cv && <FulfilmentPanel view={cv} />}
              </Stack>
            </Grid.Col>
            <Grid.Col span={{ base: 12, md: 5 }} order={{ base: 1, md: 2 }}>
              <Stack gap="lg">
                {d.sysClassName === 'case_fulfilment' && <FulfilmentTaskPanel task={d} onDone={refresh} />}
                {cv && cv.viewer === 'requester' && cv.caseState === 'returned' && d.form && (
                  <ResubmitPanel key={cv.stages.length} view={cv} form={d.form} onDone={refresh} />
                )}
                {pending && (
                  <DecisionPanel
                    key={pending.stepId}
                    taskId={d.id}
                    step={pending}
                    stage={a!.instance.stages.find((s) => s.key === pending.stageKey)}
                    onBehalfOfName={pending.onBehalfOf ? nameOf(pending.onBehalfOf) : null}
                    requesterId={d.openedBy}
                    onDone={refresh}
                    stageFields={stageFields}
                    endpoint={isCase ? `/case-workflow/cases/${d.id}/decisions` : undefined}
                  />
                )}
                {d.sysClassName !== 'case_fulfilment' && (
                  <Card className={classes.panel}>
                    <Title order={2} size="h3" mb="md">
                      {t('request.approval')}
                    </Title>
                    <QueryState isLoading={approval.isLoading} error={approval.error} retry={() => void approval.refetch()}>
                      {a ? (
                        <ApprovalTimeline approval={a} nameOf={nameOf} deadlines={deadlines} />
                      ) : (
                        <Text c="var(--app-text-muted)">{t('request.noApproval')}</Text>
                      )}
                    </QueryState>
                  </Card>
                )}
              </Stack>
            </Grid.Col>
          </Grid>
        </>
      )}
    </QueryState>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <Text size="xs" c="var(--app-text-muted)" fw={500}>
        {label}
      </Text>
      <Text>
        <bdi>{value}</bdi>
      </Text>
    </div>
  );
}

/** Answers with the labels of the form version the request was made with. */
function Answers({ taskId, fields, data, nameOf }: { taskId: string; fields: FieldSpec[]; data: Record<string, unknown>; nameOf: (id: string) => string }) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const shown = fields.filter((f) => data[f.key] !== undefined);
  const userIds = shown.filter((f) => f.type === 'user').map((f) => data[f.key] as string);
  const userName = useUserNames(userIds);
  if (shown.length === 0) return <Text c="var(--app-text-muted)">{t('request.empty')}</Text>;
  const display = (f: FieldSpec, v: unknown): string => {
    const opts = (f.config.options as { value: string; label: { en: string; ar?: string } }[] | undefined) ?? [];
    const opt = (x: unknown) => localized(opts.find((o) => o.value === x)?.label, lng) || String(x);
    switch (f.type) {
      case 'boolean':
        return v ? t('form.yes') : t('form.no');
      case 'number':
        return typeof v === 'number' ? formatNumber(v, lng) : String(v);
      case 'date':
        return formatDate(String(v), lng);
      case 'select':
        return opt(v);
      case 'multiselect':
        return Array.isArray(v) ? v.map(opt).join(', ') : String(v);
      case 'user':
        return userName(String(v)) || nameOf(String(v));
      default:
        return String(v);
    }
  };
  return (
    <dl className={classes.answers}>
      {shown.map((f) => (
        <div key={f.key} className={classes.answer}>
          <dt>{localized(f.label, lng)}</dt>
          <dd>
            {f.type === 'attachment' && Array.isArray(data[f.key]) ? (
              <AttachmentList taskId={taskId} ids={data[f.key] as string[]} />
            ) : (
              <bdi>{display(f, data[f.key])}</bdi>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
