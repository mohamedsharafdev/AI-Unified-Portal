import { ActionIcon, Button, Card, Group, Portal, Stack, Text, Title, Tooltip, UnstyledButton } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import {
  IconArrowsMaximize,
  IconChevronLeft,
  IconChevronRight,
  IconCopy,
  IconFileText,
  IconFileTypePdf,
  IconPhoto,
  IconPrinter,
  IconX,
} from '@tabler/icons-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useLocation, useParams } from 'react-router';
import { useGoBack } from '../../app/useGoBack';
import { useMarkSeen } from '../../components/useMarkSeen';
import { ApiError } from '../../api/client';
import type { ApprovalView, AttachmentView, CaseView, DirectoryUser, FieldSpec, InboxItem, TaskDetail } from '../../api/types';
import { formatDate, formatDateTime, formatNumber, localized } from '../../app/format';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { ConfirmAction } from '../../components/ConfirmAction';
import { BackButton } from '../../components/BackButton';
import { PersonAvatar } from '../../components/PersonAvatar';
import { QueryState } from '../../components/QueryState';
import { StateBadge } from '../../components/StateBadge';
import { useUserNames } from '../../components/useUserNames';
import { SlaRing } from '../../components/SlaRing';
import { duration, waited } from '../inbox/quick';
import { AttachmentList, useAttachments } from '../service/AttachmentField';
import { AttachmentViewContext, AttachmentViewer, canView, useDownload } from '../service/AttachmentViewer';
import { ApprovalPath } from './ApprovalPath';
import { AboutCard, ActivityCard, ApprovalCard } from './RequestAside';
import { DocumentPdfButton, RequestDocuments } from '../documents/RequestDocuments';
import { FulfilmentInfo, FulfilmentPanel, FulfilmentTaskPanel, ResubmitPanel } from './CasePanels';
import { DecisionPanel, type StageField } from './DecisionPanel';
import { MemoPane } from '../cts/MemoPane';
import classes from './RequestPage.module.css';

/** A request: what was asked, where it is in the approval, and (for an approver) the decision. */
export function RequestPage() {
  const { id = '' } = useParams();
  // Coming back to the request (even to the same address) shows it as it is now: others move it on meanwhile.
  const { key } = useLocation();
  const qc = useQueryClient();
  const seen = useRef(key);
  useEffect(() => {
    if (seen.current === key) return;
    seen.current = key;
    void qc.invalidateQueries({ queryKey: ['tasks'] });
  }, [key, qc]);
  return <RequestView id={id} />;
}

/**
 * The request itself. As a page: header, details and approval side by side. As a pane
 * (the Inbox preview): one column, what needs doing first, with a link to the full page.
 */
export function RequestView({ id, variant = 'page', onClose }: { id: string; variant?: 'page' | 'pane'; onClose?: () => void }) {
  // Opened: no longer unread in Self portal.
  useMarkSeen(id);
  const { t } = useTranslation();
  const { api, me, language } = useSession();
  const [now] = useState(() => Date.now());
  const rtl = language === 'ar';
  const Back = rtl ? IconChevronRight : IconChevronLeft;
  const Forward = rtl ? IconChevronLeft : IconChevronRight;
  const qc = useQueryClient();
  const goBack = useGoBack();
  // A file opened from the answers shows under them; the decision stays in place below.
  const [viewing, setViewing] = useState<AttachmentView | null>(null);
  const [viewList, setViewList] = useState<AttachmentView[]>([]);
  const view = (f: AttachmentView, files: AttachmentView[]) => {
    setViewing(f);
    setViewList(files);
  };
  // On the full page the open file takes the side panel's place; a click anywhere outside it,
  // or Esc, puts the panel back. A click on another file simply opens that one.
  const quickRef = useRef<HTMLDivElement>(null);
  // Below the large screen there is no room beside the request: the file covers the screen instead.
  const wide = useMediaQuery('(min-width: 75em)', true, { getInitialValueInEffect: false });
  const isOpen = variant === 'page' && !!viewing;
  const [pinned, setPinned] = useState(false);
  const closeViewer = () => {
    setViewing(null);
    setPinned(false);
  };
  useEffect(() => {
    if (!isOpen) return;
    const down = (e: PointerEvent) => {
      const target = e.target as Element | null;
      // The approval preview (opened by itself, as on a memo) stays while the approver works beside it.
      if (!target || pinned || quickRef.current?.contains(target) || target.closest('[data-file-open]')) return;
      setViewing(null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeViewer();
    };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', down);
      document.removeEventListener('keydown', key);
    };
  }, [isOpen, pinned]);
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
  // This user's inbox (shared with Home): the deadline ring and the previous / next request.
  const inbox = useQuery({
    queryKey: ['tasks', 'inbox', 'home'],
    queryFn: () => api.get<InboxItem[]>('/workflows/inbox', { limit: 100 }),
  });
  const files = useAttachments(task.data ? task.data.id : null);
  const requester = useQuery({
    queryKey: ['users', 'one', task.data?.openedBy],
    queryFn: () => api.get<DirectoryUser[]>('/directory/users/by-ids', { ids: task.data!.openedBy }),
    enabled: variant === 'page' && !!task.data,
    staleTime: 10 * 60_000,
  });
  // In the approval phase the request's first file opens by itself beside it, like the document on a memo.
  const autoOpened = useRef(false);
  const viewable = useMemo(() => (files.data ?? []).filter(canView), [files.data]);
  const approving = !!approval.data?.myPendingStep;
  useEffect(() => {
    if (autoOpened.current || variant !== 'page' || !wide || !approving || viewable.length === 0) return;
    autoOpened.current = true;
    setViewing(viewable[0]!);
    setViewList(viewable);
    setPinned(true);
  }, [variant, wide, approving, viewable]);
  const d = task.data;
  // Correspondence lives on the memo page (a delivery task opens its letter).
  const memoId = d?.sysClassName === 'cts_correspondence' ? d.id : d?.sysClassName === 'cts_delivery' ? d.parentId : null;
  const a = approval.data;
  const cv = isCase ? caseView.data : undefined;
  const nameOf = useUserNames([
    d?.openedBy,
    ...(a?.steps.flatMap((s) => s.approvers.map((x) => x.user_id)) ?? []),
    ...(a?.instance.stages.flatMap((s) => s.approvers) ?? []),
    ...(a?.decisions.flatMap((x) => [x.actor_id, x.on_behalf_of]) ?? []),
    a?.myPendingStep?.onBehalfOf,
  ]);

  if (d?.state === 'draft' && variant === 'page') return <Navigate to={`/drafts/${d.id}`} replace />;

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['tasks'] });
    await qc.invalidateQueries({ queryKey: ['counters'] });
  };

  // After a decision, a resubmission, a completed task or a cancel: back where the person came from (on the full page).
  const acted = async () => {
    // On the full page the person goes to Self portal at once; the lists refresh behind it.
    if (variant === 'page') {
      void refresh();
      goBack();
    } else await refresh();
  };

  const cancel = async () => {
    await api.post(`/tasks/${id}/cancel`);
    notify(t('request.cancelled'));
    await acted();
  };

  const canCancel = d && d.openedBy === me.id && !['closed', 'cancelled'].includes(d.state);
  const outcome = (d?.extension.outcome as string | null | undefined) ?? null;
  const completed = !!d && outcome === 'approved' && d.state === 'closed';
  const specs = new Map((d?.form?.fields ?? []).map((f) => [f.key, f]));
  // Case Workflow answers: only what this user may see, with values as the server gave them.
  const shownFields = cv ? cv.fields.filter((f) => f.visible && specs.has(f.key)).map((f) => specs.get(f.key)!) : (d?.form?.fields ?? []);
  const shownData = cv
    ? Object.fromEntries(cv.fields.filter((f) => f.visible && f.value !== undefined).map((f) => [f.key, f.value]))
    : (d?.request?.formData ?? {});
  const stageFields: StageField[] =
    cv?.viewer === 'approver' ? cv.fields.filter((f) => f.editable && specs.has(f.key)).map((f) => ({ spec: specs.get(f.key)!, access: f })) : [];
  const deadlines = Object.fromEntries((cv?.stages ?? []).filter((s) => !s.decision).map((s) => [s.stageKey, { dueAt: s.dueAt, breached: s.breached }]));
  // Only offer a decision on data loaded for this visit: a cached step from an earlier round would
  // be replaced mid-typing when the fresh one arrives (and the answers typed so far lost).
  const fresh = approval.isFetchedAfterMount && (!isCase || caseView.isFetchedAfterMount);
  const pending = fresh && a?.myPendingStep && (!isCase || cv?.viewer === 'approver') ? a.myPendingStep : null;

  if (!d)
    return (
      <QueryState isLoading={task.isLoading} error={task.error} retry={() => void task.refetch()} notFound={t('request.notFound')}>
        {null}
      </QueryState>
    );

  // In the Inbox pane the request title is the h2, so its sections step down a level.
  const sectionOrder = variant === 'pane' ? 3 : 2;
  const badge = (!isCase || cv) && <StateBadge state={d.state} outcome={outcome} detail={cv?.caseState} />;
  const details = (
    <>
      <Card className={classes.panel}>
        {d.sysClassName === 'case_fulfilment' && <FulfilmentInfo task={d} />}
        {d.sysClassName !== 'case_fulfilment' && (
          <>
            <Title order={sectionOrder} size="h3" mb="md">
              {t('request.answers')}
            </Title>
            <Answers taskId={d.id} fields={shownFields} data={shownData} nameOf={nameOf} />
          </>
        )}
      </Card>
      {cv && <FulfilmentPanel view={cv} />}
    </>
  );
  const actions = (
    <>
      {d.sysClassName === 'case_fulfilment' && <FulfilmentTaskPanel task={d} onDone={acted} />}
      {cv && cv.viewer === 'requester' && cv.caseState === 'returned' && d.form && (
        <ResubmitPanel key={cv.stages.length} view={cv} form={d.form} onDone={acted} />
      )}
      {pending && (
        <DecisionPanel
          key={pending.stepId}
          taskId={d.id}
          step={pending}
          stage={a!.instance.stages.find((s) => s.key === pending.stageKey)}
          onBehalfOfName={pending.onBehalfOf ? nameOf(pending.onBehalfOf) : null}
          requesterId={d.openedBy}
          onDone={acted}
          stageFields={stageFields}
          endpoint={isCase ? `/case-workflow/cases/${d.id}/decisions` : undefined}
        />
      )}
    </>
  );
  const approvalTimeline = (
    <>
      {d.sysClassName !== 'case_fulfilment' && (
        <Card className={classes.panel}>
          <Title order={sectionOrder} size="h4" mb="lg">
            {t('request.approvalPath')}
          </Title>
          <QueryState isLoading={approval.isLoading} error={approval.error} retry={() => void approval.refetch()}>
            {a ? (
              <ApprovalPath approval={a} requester={d.openedBy} submittedAt={d.createdAt} nameOf={nameOf} deadlines={deadlines} />
            ) : (
              <Text c="var(--app-text-muted)">{t('request.noApproval')}</Text>
            )}
          </QueryState>
        </Card>
      )}
    </>
  );

  // This request in the user's inbox: its deadline, and the requests before and after it.
  const mine = inbox.data?.find((x) => x.taskId === d.id) ?? null;
  const at = inbox.data && mine ? inbox.data.indexOf(mine) : -1;
  const prevItem = at > 0 ? inbox.data![at - 1]! : null;
  const nextItem = at >= 0 && at < (inbox.data?.length ?? 0) - 1 ? inbox.data![at + 1]! : null;
  const stage = a && pending ? a.instance.stages.findIndex((x) => x.key === pending.stageKey) : -1;
  const stepNote = stage >= 0 && a ? t('request.stepOf', { n: stage + 1, total: a.instance.stages.length }) : null;
  const deadlineNote =
    mine?.slaDueAt && pending
      ? now >= Date.parse(mine.slaDueAt)
        ? t('request.lateForYou', { time: duration(now - Date.parse(mine.slaDueAt), language) })
        : t('request.leftForYou', { time: duration(Date.parse(mine.slaDueAt) - now, language) })
      : null;
  // Reading order: the request and any open file first, then the decision, then the approval path.
  const viewer = viewing && <AttachmentViewer file={viewing} files={viewList} onMove={setViewing} onClose={() => setViewing(null)} />;

  // Correspondence: the memo's own quick view.
  if (memoId && variant === 'pane') return <MemoPane id={memoId} onClose={onClose} />;
  if (variant === 'pane') {
    return (
      <AttachmentViewContext value={view}>
        <Stack gap="md" data-viewing={viewing ? '' : undefined}>
          <Group justify="space-between" align="flex-start" gap="sm" wrap="nowrap" className={classes.paneHead}>
            <Group gap="md" wrap="nowrap" align="center" miw={0}>
              {pending && mine && (
                <SlaRing
                  startedAt={mine.slaStartedAt ?? null}
                  warningAt={mine.slaWarningAt ?? null}
                  dueAt={mine.slaDueAt ?? null}
                  openedAt={mine.openedAt}
                  now={now}
                />
              )}
              <Stack gap={2} miw={0}>
                <Group gap="sm">
                  <Text span ff="monospace" fw={600} c="var(--mantine-color-brand-7)">
                    {d.number}
                  </Text>
                  {deadlineNote ? (
                    <Text span size="sm" fw={600} className={classes.paneDeadline} data-late={mine && now >= Date.parse(mine.slaDueAt!) ? '' : undefined}>
                      {[deadlineNote, stepNote].filter(Boolean).join(' · ')}
                    </Text>
                  ) : (
                    badge
                  )}
                </Group>
                <Title order={2} size="h3">
                  <bdi>{d.shortDescription}</bdi>
                </Title>
                <Text size="sm" c="var(--app-text-muted)">
                  <bdi>{nameOf(d.openedBy)}</bdi> · {waited(now - Date.parse(d.createdAt), language)}
                </Text>
              </Stack>
            </Group>
            <Group gap={4} wrap="nowrap">
              <Tooltip label={t('inbox.openFull')}>
                <ActionIcon component={Link} to={`/requests/${d.id}`} variant="subtle" size="lg" aria-label={t('inbox.openFull')}>
                  <IconArrowsMaximize size={18} />
                </ActionIcon>
              </Tooltip>
              {onClose && (
                <Tooltip label={t('inbox.closePreview')}>
                  <ActionIcon variant="subtle" size="lg" onClick={onClose} aria-label={t('inbox.closePreview')}>
                    <IconX size={18} />
                  </ActionIcon>
                </Tooltip>
              )}
            </Group>
          </Group>
          {details}
          {viewer}
          {actions}
          {approvalTimeline}
          <ActivityCard
            approval={a}
            files={files.data ?? []}
            requester={d.openedBy}
            submittedAt={d.createdAt}
            waitingSince={pending ? (mine?.openedAt ?? null) : null}
            nameOf={nameOf}
          />
        </Stack>
      </AttachmentViewContext>
    );
  }

  // The full page: the request, its files, the decision and the path in one card; who asked and what happened beside it.
  const fileFields = shownFields.filter((f) => f.type === 'attachment');
  const fileIds = fileFields.flatMap((f) => (Array.isArray(shownData[f.key]) ? (shownData[f.key] as string[]) : []));
  const requestFiles = fileIds.map((x) => files.data?.find((f) => f.id === x)).filter((f): f is AttachmentView => !!f);
  const sectionTitle = (text: string, id: string) => (
    <Title order={2} size="h4" id={id}>
      {text}
    </Title>
  );

  const copyLink = async () => {
    await navigator.clipboard?.writeText(`${window.location.origin}/requests/${d.id}`).catch(() => undefined);
    notify(t('request.linkCopied'));
  };
  const approvalCard = d.sysClassName !== 'case_fulfilment' && (
    <ApprovalCard approval={a}>
      <QueryState isLoading={approval.isLoading} error={approval.error} retry={() => void approval.refetch()}>
        {a ? (
          <ApprovalPath approval={a} requester={d.openedBy} submittedAt={d.createdAt} nameOf={nameOf} deadlines={deadlines} vertical />
        ) : (
          <Text c="var(--app-text-muted)">{t('request.noApproval')}</Text>
        )}
      </QueryState>
    </ApprovalCard>
  );
  if (memoId && variant === 'page') return <Navigate to={`/memos/${memoId}`} replace />;
  const about = <AboutCard task={d} email={requester.data?.[0]?.email} />;
  const activity = (
    <ActivityCard
      approval={a}
      files={files.data ?? []}
      requester={d.openedBy}
      submittedAt={d.createdAt}
      waitingSince={pending ? (mine?.openedAt ?? null) : null}
      nameOf={nameOf}
    />
  );
  const answerFields = shownFields.filter((f) => f.type !== 'attachment');

  return (
    <AttachmentViewContext value={view}>
      {/* The head: where it came from, what it is and where it stands, in one card. */}
      <Card className={classes.head} component="header" padding={0}>
        <div className={classes.headMain}>
          <Stack gap={6} miw={0} className={classes.headText}>
            <BackButton to="/tasks/inbox" label={t('nav.inbox')} />
            <Group gap="sm">
              <Text span ff="monospace" fw={600} c="var(--mantine-color-brand-7)" data-ltr-number>
                {d.number}
              </Text>
              {/* A Case Workflow request waits for its own state, so the badge never flips from Open to Awaiting approval. */}
              {(!isCase || cv) && <StateBadge state={d.state} outcome={outcome} detail={cv?.caseState} />}
            </Group>
            <Group gap="md" wrap="nowrap" align="center">
              {pending && mine && (
                <SlaRing
                  startedAt={mine.slaStartedAt ?? null}
                  warningAt={mine.slaWarningAt ?? null}
                  dueAt={mine.slaDueAt ?? null}
                  openedAt={mine.openedAt}
                  now={now}
                />
              )}
              <Title order={1} className={classes.headTitle}>
                <bdi>{d.shortDescription}</bdi>
              </Title>
            </Group>
            <Group gap="xs" className={classes.who}>
              <PersonAvatar userId={d.openedBy} size={26} radius="xl" color="brand" variant="light" name={nameOf(d.openedBy)} aria-hidden />
              <Text fw={600} size="sm">
                <bdi>{nameOf(d.openedBy)}</bdi>
              </Text>
              <Text size="sm" c="var(--app-text-muted)">
                {[
                  t('request.submittedAgo', { ago: waited(now - Date.parse(d.createdAt), language) }),
                  deadlineNote,
                  d.closedAt && t('request.closedOn', { date: formatDateTime(d.closedAt, language) }),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            </Group>
          </Stack>
          <Group gap="xs" className={classes.noPrint}>
            {/* Once every approval is in: the signed document, as PDF, by the request. */}
            <DocumentPdfButton taskId={d.id} completed={completed} />
            <Button variant="default" leftSection={<IconPrinter size={16} />} onClick={() => window.print()}>
              {t('request.print')}
            </Button>
            <Button variant="default" leftSection={<IconCopy size={16} />} onClick={() => void copyLink()}>
              {t('request.copyLink')}
            </Button>
            {/* Previous and next follow this user's inbox; only the ones that exist are shown. */}
            {prevItem && (
              <Button variant="default" component={Link} to={`/requests/${prevItem.taskId}`} leftSection={<Back size={16} />}>
                {t('request.previous')}
              </Button>
            )}
            {nextItem && (
              <Button variant="default" component={Link} to={`/requests/${nextItem.taskId}`} rightSection={<Forward size={16} />}>
                {t('request.next')}
              </Button>
            )}
            {canCancel && (
              <ConfirmAction
                label={t('request.cancel')}
                title={t('request.cancelConfirmTitle')}
                message={t('request.cancelConfirm')}
                confirmLabel={t('request.cancel')}
                cancelLabel={t('request.keep')}
                onConfirm={cancel}
                icon={<IconX size={16} />}
              />
            )}
          </Group>
        </div>
        {/* Where it stands, across the head (the full path with times is beside the request). */}
        {wide && a && a.instance.stages.length > 0 && (
          <div className={classes.headPath}>
            <ApprovalPath approval={a} requester={d.openedBy} submittedAt={d.createdAt} nameOf={nameOf} deadlines={deadlines} />
          </div>
        )}
      </Card>
      <div className={classes.layout} data-viewing={viewing ? '' : undefined}>
        <Stack gap="lg" className={classes.main}>
          {/* On narrower screens the path comes first: where the request stands, then what it asks. */}
          {!wide && approvalCard}
          <Card className={classes.sheet} padding={0}>
            <section className={classes.section} aria-labelledby="details-title">
              {sectionTitle(t('request.answers'), 'details-title')}
              {d.sysClassName === 'case_fulfilment' ? (
                <FulfilmentInfo task={d} />
              ) : (
                <Answers taskId={d.id} fields={answerFields} data={shownData} nameOf={nameOf} layout="grid" figures />
              )}
            </section>
            {requestFiles.length > 0 && (
              <section className={classes.section} aria-labelledby="files-title">
                <Group justify="space-between" mb="md" align="baseline">
                  {sectionTitle(t('request.attachments'), 'files-title')}
                  <Text size="sm" c="var(--app-text-muted)">
                    {t('request.filesList', { count: requestFiles.length })}
                  </Text>
                </Group>
                <FileRows files={requestFiles} viewing={viewing} onOpen={(f) => view(f, requestFiles.filter(canView))} />
              </section>
            )}
            {pending && (
              <DecisionPanel
                key={pending.stepId}
                bare
                taskId={d.id}
                step={pending}
                stage={a!.instance.stages.find((s) => s.key === pending.stageKey)}
                onBehalfOfName={pending.onBehalfOf ? nameOf(pending.onBehalfOf) : null}
                requesterId={d.openedBy}
                onDone={acted}
                stageFields={stageFields}
                endpoint={isCase ? `/case-workflow/cases/${d.id}/decisions` : undefined}
              />
            )}
          </Card>
          {d.sysClassName === 'case_fulfilment' && <FulfilmentTaskPanel task={d} onDone={acted} />}
          {cv && cv.viewer === 'requester' && cv.caseState === 'returned' && d.form && (
            <ResubmitPanel key={cv.stages.length} view={cv} form={d.form} onDone={acted} />
          )}
          {cv && <FulfilmentPanel view={cv} />}
          <RequestDocuments taskId={d.id} completed={completed} />
          {activity}
          {!wide && about}
        </Stack>
        {viewing ? (
          <QuickPanel portal={!wide}>
            <div ref={quickRef} className={classes.quick} data-overlay={!wide || undefined}>
              <AttachmentViewer file={viewing} files={viewList} onMove={setViewing} onClose={closeViewer} fill />
              {wide && !pinned && (
                <Text size="xs" className={classes.closeHint}>
                  {t('request.closeHint')}
                </Text>
              )}
            </div>
          </QuickPanel>
        ) : (
          wide && (
            <Stack gap="lg" className={classes.aside}>
              {approvalCard}
              {about}
            </Stack>
          )
        )}
      </div>
    </AttachmentViewContext>
  );
}

function QuickPanel({ portal, children }: { portal: boolean; children: ReactNode }) {
  return portal ? <Portal>{children}</Portal> : children;
}

/** The request's files as a short list; a click opens the file in place of the side panel. */
function FileRows({ files, viewing, onOpen }: { files: AttachmentView[]; viewing: AttachmentView | null; onOpen: (f: AttachmentView) => void }) {
  const { t, i18n } = useTranslation();
  const download = useDownload();
  return (
    <ul className={classes.fileRows}>
      {files.map((f) => (
        <li key={f.id}>
          <UnstyledButton
            data-file-open
            className={classes.fileRow}
            data-active={viewing?.id === f.id || undefined}
            aria-current={viewing?.id === f.id || undefined}
            disabled={f.status !== 'clean'}
            onClick={() => (canView(f) ? onOpen(f) : void download(f.id))}
          >
            <span className={classes.fileIcon} aria-hidden>
              <FileIcon type={f.contentType} />
            </span>
            <span className={classes.fileText}>
              <Text size="sm" fw={600} truncate c="var(--mantine-color-brand-7)">
                <bdi>{f.fileName}</bdi>
              </Text>
              <Text size="xs" c="var(--app-text-muted)">
                {f.status !== 'clean' ? t(`files.status.${f.status}`) : `${fileSize(f.sizeBytes, i18n.language)} · ${kindOf(f.fileName)}`}
              </Text>
            </span>
          </UnstyledButton>
        </li>
      ))}
    </ul>
  );
}

const fileSize = (n: number, lng: string) =>
  n < 1024
    ? `${formatNumber(n, lng)} B`
    : n < 1048576
      ? `${formatNumber(Math.round(n / 1024), lng)} KB`
      : `${formatNumber(Math.round(n / 104857.6) / 10, lng)} MB`;

const kindOf = (name: string) => (name.includes('.') ? name.split('.').pop()!.toUpperCase() : '');

function FileIcon({ type }: { type: string }) {
  if (type.startsWith('image/')) return <IconPhoto size={20} stroke={1.6} />;
  if (type === 'application/pdf') return <IconFileTypePdf size={20} stroke={1.6} />;
  return <IconFileText size={20} stroke={1.6} />;
}

/** Answers with the labels of the form version the request was made with. */
export function Answers({
  taskId,
  fields,
  data,
  nameOf,
  layout = 'rows',
  figures,
}: {
  taskId: string;
  fields: FieldSpec[];
  data: Record<string, unknown>;
  nameOf: (id: string) => string;
  /** rows: label beside value (narrow pane); grid: up to three short answers a row, long text across. */
  layout?: 'rows' | 'grid';
  /** Numbers first, as up to three large figures (quantities, amounts), then the rest. */
  figures?: boolean;
}) {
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
  const big = figures ? shown.filter((f) => f.type === 'number' && typeof data[f.key] === 'number').slice(0, 3) : [];
  const rest = shown.filter((f) => !big.includes(f));
  return (
    <>
      {big.length > 0 && (
        <dl className={classes.figures}>
          {big.map((f) => (
            <div key={f.key} className={classes.figure}>
              <dt>{localized(f.label, lng)}</dt>
              <dd data-ltr-number>{display(f, data[f.key])}</dd>
            </div>
          ))}
        </dl>
      )}
      {rest.length > 0 && (
        <dl className={layout === 'grid' ? classes.answerGrid : classes.answers}>
          {rest.map((f) => (
            <div key={f.key} className={classes.answer} data-wide={f.type === 'textarea' || f.type === 'multiselect' || undefined}>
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
      )}
    </>
  );
}
