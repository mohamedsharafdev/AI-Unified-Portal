import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  Group,
  Menu,
  SegmentedControl,
  Stack,
  TagsInput,
  Text,
  TextInput,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import { useDebouncedCallback } from '@mantine/hooks';
import {
  IconCloudCheck,
  IconFileTypePdf,
  IconArrowsMaximize,
  IconDeviceFloppy,
  IconArrowsMinimize,
  IconFileTypeDoc,
  IconHistory,
  IconMinus,
  IconPlus,
  IconArrowForwardUp,
  IconSignature,
  IconMail,
  IconPlayerPlay,
  IconChevronLeft,
  IconChevronRight,
  IconEye,
  IconFileText,
  IconLock,
  IconRoute,
  IconSend,
  IconCornerUpLeft,
  IconCheck,
  IconTimeline,
  IconPaperclip,
  IconLink,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { useGoBack } from '../../app/useGoBack';
import { ApiError } from '../../api/client';
import type { ApprovalView } from '../../api/types';
import { formatDate, formatRelative } from '../../app/format';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { useMarkSeen } from '../../components/useMarkSeen';
import { ConfirmAction } from '../../components/ConfirmAction';
import { errorMessage, QueryState } from '../../components/QueryState';
import { useUserNames } from '../../components/useUserNames';
import { UserPicker } from '../service/UserPicker';
import { type MemoLink, MemoAttachments } from './MemoAttachments';
import { useMemoFiles } from './useMemoFiles';
import { MemoDecisionBar } from './MemoDecisionBar';
import { MemoEmail } from './MemoEmail';
import { CompleteAction, MoreActions } from './MemoMoreActions';
import { MemoToolbar } from './MemoToolbar';
import { MemoTracking } from './MemoTracking';
import classes from './MemoPage.module.css';
import { AttachmentView } from './AttachmentView';
import { MemoPreview } from './MemoPreview';
import { MemoTemplatePick } from './MemoTemplatePick';
import { type DirectAction, MemoWorkflow, type StudioWorkflow, type Transfer, TransferModal, type WorkflowChoice } from './MemoRoute';
import { Dispatches, IncomingFrom } from './MemoExternal';
import { RecipientPicker } from './RecipientPicker';
import { type FileVersion, type MemoHistory, type MemoView, previewStamp, type Target } from './types';
import { useRecipientCopy } from './useRecipientCopy';

type Patch = Partial<{
  subject: string;
  to: Target[];
  cc: Target[];
  designatedUserId: string | null;
  priority: number;
  classification: MemoView['classification'];
  documentDate: string;
  dueAt: string | null;
  tags: string[];
  external: boolean;
}>;

const targets = (m: MemoView, kind: 'to' | 'cc'): Target[] =>
  m.recipients
    .filter((r) => r.kind === kind)
    .map((r): Target => (r.unitId ? { unitId: r.unitId } : r.partyId ? { partyId: r.partyId } : { userId: r.userId! }));

/**
 * The memo page: the details on one side, the memo as it will be sent on the other, the approval
 * stages above. Greeting and body are written in Word only ("Edit in Word"); every save there
 * becomes a new version and the preview follows it.
 */
export function MemoPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const { api } = useSession();
  const memo = useQuery({
    queryKey: ['cts', 'memo', id],
    queryFn: () => api.get<MemoView>(`/cts/letters/${id}`),
    staleTime: 0,
    // While the file is open in Word, pick up each save (Ctrl S) for the preview.
    // Right after a send or a decision the memo moves on a moment later (number, state): follow it.
    refetchInterval: (q) =>
      q.state.data?.lock
        ? 5_000
        : q.state.data && q.state.data.state !== 'draft' && q.state.data.ctsState === 'draft'
          ? 1_500
          : q.state.data?.ctsState === 'awaiting_approval'
            ? 10_000
            : false,
  });
  // Opened: no longer unread for this person; the memo's tracking shows when.
  useMarkSeen(id, memo.data?.id);
  return (
    <QueryState isLoading={memo.isLoading} error={memo.error} retry={() => void memo.refetch()} notFound={t('cts.notFound')}>
      {memo.data && <MemoScreen key={memo.data.id} m={memo.data} />}
    </QueryState>
  );
}

function MemoScreen({ m }: { m: MemoView }) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const { api, me } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const goBack = useGoBack();
  const [saving, setSaving] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  // The whole page shows by default, letterhead to foot; the tool switches to the page's width.
  const [fit, setFit] = useState<'width' | 'page'>('page');
  const [zoom, setZoom] = useState(1);
  const [showVersions, setShowVersions] = useState(false);
  // The versions list closes on a click anywhere outside it (and outside its button).
  const versionsPanel = useRef<HTMLDivElement>(null);
  const versionsButton = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!showVersions) return;
    const away = (e: MouseEvent) => {
      const el = e.target as Node;
      if (!versionsPanel.current?.contains(el) && !versionsButton.current?.contains(el)) setShowVersions(false);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [showVersions]);
  const [version, setVersion] = useState<string | null>(null);
  const [tracking, setTracking] = useState(false);
  // The preview shows the memo (-1) or one of its attachments; arrows on it step between them.
  const { files, scanning, add: addFiles } = useMemoFiles(m.id);
  // An incoming letter has no memo of ours: the scan (its first attachment) is shown first.
  const [view, setView] = useState(m.direction === 'incoming' ? 0 : -1);
  // A linked memo shown in the preview instead of this one.
  const [linked, setLinked] = useState<MemoLink | null>(null);
  const [emailing, setEmailing] = useState(false);
  const [chosenWorkflow, setWorkflow] = useState<WorkflowChoice>('none');
  const [transfer, setTransfer] = useState<Transfer | null>(null);
  // The memo's whole record (every round, copies, the journal, who opened it when): its path and tracking.
  const history = useQuery({
    // Keyed by the memo's state too, and followed while it is on its way.
    queryKey: ['cts', 'history', m.id, m.ctsState],
    queryFn: () => api.get<MemoHistory>(`/cts/letters/${m.id}/history`),
    refetchInterval: ['awaiting_approval', 'sent'].includes(m.ctsState) ? 15_000 : false,
  });
  const events = history.data?.events ?? [];
  /** An action from the bar beside a decision, kept on the memo's record. */
  const act = async (kind: 'copy' | 'remind' | 'consult' | 'complete', body: { people?: string[]; units?: string[]; note?: string }) => {
    try {
      await api.post(`/cts/letters/${m.id}/actions`, { kind, ...body, note: body.note || undefined, stageKey: approval.data?.myPendingStep?.stageKey });
      await qc.invalidateQueries({ queryKey: ['cts', 'history', m.id] });
      return true;
    } catch (e) {
      notify(errorMessage(e, t), 'red');
      return false;
    }
  };
  const [direct, setDirect] = useState<DirectAction | null>(null);
  const shown = view >= 0 && view < files.length ? view : -1;
  const [sending, setSending] = useState(false);
  const [wordBusy, setWordBusy] = useState(false);
  const upload = useRef<HTMLInputElement>(null);
  const splitRef = useSplitTop();
  // Local copy of the details: typing never waits for the server; changes are saved shortly after.
  const [d, setD] = useState(() => ({
    subject: m.subject,
    to: targets(m, 'to'),
    cc: targets(m, 'cc'),
    designatedUserId: m.recipients.find((r) => r.kind === 'designated')?.userId ?? null,
    priority: m.priority,
    classification: m.classification,
    documentDate: m.documentDate,
    dueAt: m.dueAt ? m.dueAt.slice(0, 10) : '',
    tags: m.tags,
    external: m.direction === 'outgoing',
  }));
  const pending = useRef<Patch>({});
  // Saving the details: a moment after the last change, or at once before an action (send, transfer, sign).
  const persist = async () => {
    const patch = pending.current;
    pending.current = {};
    if (Object.keys(patch).length === 0) return;
    setSaving('saving');
    try {
      const v = await api.put<MemoView>(`/cts/letters/${m.id}`, patch);
      qc.setQueryData(['cts', 'memo', m.id], v);
      setSaving('saved');
      setError(null);
    } catch (e) {
      setSaving('error');
      setError(errorMessage(e, t));
    }
  };
  const debounced = useDebouncedCallback(persist, 600);
  // flush() of the debounce does not wait for the request; an action must wait until the details are saved.
  const flushSave = async () => {
    debounced.cancel();
    await persist();
  };
  const change = (patch: Patch, local: Partial<typeof d> = patch as Partial<typeof d>) => {
    setD((x) => ({ ...x, ...local }));
    pending.current = { ...pending.current, ...patch };
    debounced();
  };

  const approval = useQuery({
    // Keyed by the memo's state too: a move (sent, returned, closed) brings the approval up to date.
    queryKey: ['tasks', 'approval', m.id, m.ctsState],
    queryFn: async () => {
      try {
        return await api.get<ApprovalView>(`/workflows/${m.id}`);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
    enabled: m.state !== 'draft',
    staleTime: 0,
    // While it waits on approvers, follow their decisions.
    refetchInterval: m.ctsState === 'awaiting_approval' ? 10_000 : false,
  });
  // Once sent, the workflow is the memo's own approval flow (it is not kept on the page, so it is read from the approval).
  const versions = useQuery({
    queryKey: ['cts', 'versions', m.id, m.currentVersion?.versionNo],
    queryFn: () => api.get<FileVersion[]>(`/cts/letters/${m.id}/versions`),
  });
  // The approval route the Studio defines, resolved for this author (shown on the path before sending).
  // The Studio flows this memo can use (its service's own and those published for Correspondence).
  const flowsQ = useQuery({
    queryKey: ['cts', 'workflows', m.id],
    queryFn: () =>
      api.get<{ versionId: string; name: string; own: boolean; stages: { key: string; name: string; nameAr: string | null }[] }[]>(
        `/cts/letters/${m.id}/workflows`,
      ),
    enabled: m.state === 'draft' || !!approval.data,
  });
  const flows: StudioWorkflow[] = (flowsQ.data ?? []).map((w) => ({ id: w.versionId, name: w.name, tags: [], own: w.own }));
  const ownFlow = flows.find((w) => w.own);
  // Once sent, the memo's flow is the one it started with: its service's own, or the one the author picked.
  const sentFlow = approval.data ? (m.workflowVersionId ?? ownFlow?.id) : undefined;
  const workflow: WorkflowChoice = sentFlow && chosenWorkflow === 'none' ? `flow:${sentFlow}` : chosenWorkflow;
  const pickedId = workflow.startsWith('flow:') ? workflow.slice(5) : undefined;
  const route = useQuery({
    queryKey: ['cts', 'route', m.id, pickedId],
    queryFn: () =>
      api.get<{ key: string; name: string; nameAr: string | null; approvers: string[] }[]>(
        `/cts/letters/${m.id}/route`,
        pickedId ? { workflow: pickedId } : undefined,
      ),
    enabled: m.state === 'draft',
  });
  const nameOf = useUserNames([
    m.author.userId,
    ...(approval.data?.steps.flatMap((s) => s.approvers.map((a) => a.user_id)) ?? []),
    ...(route.data?.flatMap((s) => s.approvers) ?? []),
    ...(transfer?.people ?? []),
    // Everyone on the memo's record: approvers of every round, who acted for them, copies, the journal.
    ...(history.data?.steps.flatMap((s) => s.approvers.map((a) => a.userId)) ?? []),
    ...(history.data?.decisions.flatMap((d) => [d.actorId, d.onBehalfOf]) ?? []),
    ...(history.data?.deliveries.flatMap((d) => [d.userId, d.doneBy]) ?? []),
    ...(history.data?.events.flatMap((e) => [e.actorId, ...e.people]) ?? []),
  ]);

  const editable = m.editable;
  const draft = m.state === 'draft';
  // Incoming: the party that sent it; otherwise the author's department.
  const fromName = m.external ? (lng === 'ar' && m.external.nameAr) || m.external.name : (lng === 'ar' && m.from.nameAr) || m.from.name;
  // The preview changes with the saved details and the current Word version.
  const stamp = previewStamp(m, approval.data?.decisions.length);

  const editInWord = async () => {
    setWordBusy(true);
    try {
      const s = await api.post<{ wordUrl: string }>(`/cts/letters/${m.id}/word`);
      await qc.invalidateQueries({ queryKey: ['cts', 'memo', m.id] });
      window.location.href = s.wordUrl;
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    } finally {
      setWordBusy(false);
    }
  };
  const doneInWord = async () => {
    await api.delete(`/cts/letters/${m.id}/word`);
    await qc.invalidateQueries({ queryKey: ['cts', 'memo', m.id] });
  };
  // The memo as sent (with its approvals and, once sent, the verification QR code).
  const downloadPdf = async () => {
    try {
      const f = await api.file(`/cts/letters/${m.id}/preview${version ? `?version=${version}` : ''}`);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(f.blob);
      a.download = `${(m.referenceNo ?? m.subject).replace(/[\\/:*?"<>|]+/g, '-')}.pdf`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    }
  };
  // The memo with every attachment, in one zip: the memo as PDF first, then the files as attached.
  const downloadAll = async () => {
    try {
      const { zipSync } = await import('fflate');
      const pdf = await api.file(`/cts/letters/${m.id}/preview`);
      const base = (m.referenceNo ?? m.subject).replace(/[\\/:*?"<>|]+/g, '-');
      const entries: Record<string, Uint8Array> = { [`${base}.pdf`]: new Uint8Array(await pdf.blob.arrayBuffer()) };
      for (const f of files) {
        let name = f.name;
        for (let n = 2; entries[name]; n++) name = f.name.replace(/(\.[^.]*)?$/, ` (${n})$1`);
        entries[name] = new Uint8Array(await f.arrayBuffer());
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([zipSync(entries, { level: 0 })], { type: 'application/zip' }));
      a.download = `${base}.zip`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    }
  };
  const printPdf = async () => {
    try {
      const f = await api.file(`/cts/letters/${m.id}/preview`);
      const url = URL.createObjectURL(f.blob);
      const w = window.open(url);
      w?.addEventListener('load', () => w.print());
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    }
  };
  const uploadFile = async (file: File) => {
    try {
      await api.putFile(`/cts/letters/${m.id}/file`, file);
      notify(t('cts.word.uploaded'), 'green');
      setVersion(null);
      await qc.invalidateQueries({ queryKey: ['cts', 'memo', m.id] });
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    }
  };
  // Signing gives the memo its official number (the first signature only); the preview shows it.
  const [signing, setSigning] = useState(false);
  const signMemo = async (): Promise<boolean> => {
    setSigning(true);
    try {
      await flushSave();
      await api.post(`/cts/letters/${m.id}/sign`, {});
      await qc.invalidateQueries({ queryKey: ['cts', 'memo', m.id] });
      return true;
    } catch (e) {
      notify(errorMessage(e, t), 'red');
      return false;
    } finally {
      setSigning(false);
    }
  };
  // Once the memo moves on from you (sent, transferred, decided), you are back where you came from.
  const handedOn = async () => {
    // Straight to Self portal; the lists refresh behind it.
    void refresh();
    goBack();
  };
  const send = async () => {
    setSending(true);
    try {
      await flushSave();
      // The flow the author picked is stored with the memo; the platform starts it on submit.
      await api.put(`/cts/letters/${m.id}`, { workflowVersionId: pickedId ?? null });
      await api.post(`/tasks/${m.id}/submit`, { formData: { subject: d.subject } });
      notify(t('cts.sent'), 'green');
      await handedOn();
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setSending(false);
    }
  };
  const canSend = draft && editable && d.subject.trim() && d.to.length > 0;
  const returned = m.ctsState === 'returned';
  const returnNote = returned ? approval.data?.decisions.filter((x) => x.decision === 'return').at(-1) : undefined;
  const resend = async () => {
    setSending(true);
    try {
      await flushSave();
      await api.post(`/workflows/${m.id}/resubmit`, {});
      notify(t('cts.sent'), 'green');
      await handedOn();
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setSending(false);
    }
  };
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['cts'] });
    await qc.invalidateQueries({ queryKey: ['tasks'] });
    // The lifecycle (number, delivery) follows the decision a moment later.
    window.setTimeout(() => void qc.invalidateQueries({ queryKey: ['cts', 'memo', m.id] }), 2_000);
  };
  const pendingStep = approval.data?.myPendingStep ?? null;
  const stageName = (key: string) => {
    const s = approval.data?.instance.stages.find((x) => x.key === key);
    return (s && ((lng === 'ar' && s.nameAr) || s.name)) || '';
  };
  // The whole approval path, first to last, with the step it is on now; then the delivery.
  type Tone = 'done' | 'now' | 'next' | 'bad';
  const namesOf = (kind: 'to' | 'cc') =>
    m.recipients
      .filter((r) => r.kind === kind)
      .map((r) => (lng === 'ar' && r.nameAr) || r.name || '')
      .join(lng === 'ar' ? '، ' : ', ');
  const ccNames = namesOf('cc');
  // Who it goes to, and who gets a copy.
  const toNames = [namesOf('to'), ccNames && `${t('cts.kind.cc')}: ${ccNames}`].filter(Boolean).join(' · ');
  const sent = ['sent', 'closed'].includes(m.ctsState);
  const chosenFlow = pickedId ? flows.find((w) => w.id === pickedId) : undefined;
  const planned: { key: string; label: string; who?: string; tone: Tone }[] = chosenFlow
    ? (route.data ?? []).map((st) => ({
        key: `plan-${st.key}`,
        label: (lng === 'ar' && st.nameAr) || st.name,
        who: st.approvers.map((u) => nameOf(u)).join(' · '),
        tone: 'next' as Tone,
      }))
    : [];
  // What was done outside an approval stage (sent, signed, copies, questions, parts completed), as recorded.
  const journalSteps = events
    .filter((e) => e.kind !== 'remind')
    .map((e) => ({
      key: `ev-${e.id}`,
      label: t(`cts.journal.kind.${e.kind}`),
      who: (e.people.length ? e.people : [e.actorId]).map((u) => nameOf(u)).join(' · '),
      tone: (e.kind === 'transfer' ? 'now' : 'done') as Tone,
    }));
  const path: { key: string; label: string; who?: string; tone: Tone }[] = [
    { key: 'author', label: draft ? t('cts.track.draftYou') : t('cts.track.written', { name: nameOf(m.author.userId) }), tone: draft ? 'now' : 'done' },
    ...(approval.data?.instance.stages ?? []).map((st) => {
      const step = [...approval.data!.steps].reverse().find((x) => x.stage_key === st.key);
      const tone: Tone =
        step?.state === 'approved' ? 'done' : step?.state === 'open' ? 'now' : step?.state === 'rejected' || step?.state === 'returned' ? 'bad' : 'next';
      // Approvers are known once the stage starts (a manager, a head, a group).
      const who = (step?.approvers.map((a) => a.user_id) ?? [])
        .map((u) => nameOf(u))
        .filter(Boolean)
        .join(' · ');
      return { key: `stage-${st.key}`, label: (lng === 'ar' && st.nameAr) || st.name, who, tone };
    }),
    // Before sending: the chosen workflow's stages, as they will run.
    ...(draft ? planned : []),
    ...journalSteps,
    ...(approval.data || sent || (draft && workflow !== 'none')
      ? [{ key: 'delivery', label: t('cts.track.delivery'), who: toNames || undefined, tone: (sent ? 'done' : 'next') as Tone }]
      : []),
  ];
  // A recipient opening the memo has read it (a CC copy ends there); one for action is marked done.
  const { mine, markDone: markCopyDone, finishing } = useRecipientCopy(m, setError);
  const markDone = async () => {
    const ok = await markCopyDone();
    await refresh();
    return ok;
  };
  // The "Mark as done" button: the work is finished, so you are back where you came from.
  const markDoneAndLeave = async () => {
    if (await markDone()) goBack();
  };

  // Who holds the memo now, when it is someone else: a reminder goes to them.
  const holders = (approval.data?.steps ?? [])
    .filter((x) => x.state === 'open' && x.id !== pendingStep?.stepId)
    .flatMap((x) => x.approvers.map((a) => a.user_id))
    .filter((u) => u !== me.id);
  const holderName = holders.length ? holders.map((u) => nameOf(u)).join(lng === 'ar' ? '، ' : ', ') : null;
  const completed = m.ctsState === 'closed' || events.some((x) => x.kind === 'complete' && x.actorId === me.id);
  // Workflow and attachments: at the foot of the details, for the author and every reader alike.
  const detailsTail = (
    <>
      <MemoWorkflow department={m.from.name ?? ''} value={workflow} onChange={setWorkflow} workflows={flows} editable={editable && draft} />
      <MemoAttachments
        memoId={m.id}
        editable={editable}
        canLink={m.author.userId === me.id}
        files={files}
        scanning={scanning}
        onAdd={addFiles}
        viewing={linked ? -2 : view}
        onOpen={(i) => {
          setLinked(null);
          setView(i);
        }}
        showingLink={linked?.taskId ?? null}
        onShowLink={setLinked}
      />
    </>
  );
  // Complete and More actions close every action row, in every stage.
  const completeButton = !completed && (
    <CompleteAction
      loading={finishing}
      onComplete={async (note) => {
        if (mine?.purpose === 'action' && !mine.doneAt) await markDone();
        if (await act('complete', { note })) notify(t('cts.more.completedToast'), 'green');
      }}
    />
  );
  const moreButton = (
    <MoreActions
      exclude={[me.id]}
      onCopy={
        draft ? undefined : (people, units, note) => void act('copy', { people, units, note }).then((ok) => ok && notify(t('cts.decide.copySent'), 'green'))
      }
      remind={{
        holderName,
        onRemind: (x) => {
          if (holderName) {
            void act('remind', { people: holders, note: x }).then((ok) => ok && notify(t('cts.more.remindSent', { name: holderName }), 'green'));
          } else {
            const date = formatDate(`${x}T12:00:00Z`, lng);
            void act('remind', { people: [me.id], note: date }).then((ok) => ok && notify(t('cts.more.remindSaved', { date }), 'green'));
          }
        },
      }}
      onConsult={(who, q) =>
        void act('consult', { people: [who], note: q }).then((ok) => ok && notify(t('cts.more.consultSent', { name: nameOf(who) }), 'green'))
      }
    />
  );

  return (
    <div className={classes.shell}>
      {/* Top bar: what this is, where it stands, and the one main action. */}
      <Card className={classes.bar} padding="sm">
        <Group justify="space-between" gap="sm">
          <Group gap="sm" wrap="nowrap" className={classes.titleBox}>
            <div className={classes.titleText}>
              <Group gap={8} wrap="nowrap">
                <Text fw={700} size="lg" truncate>
                  {d.subject || t('cts.newMemo')}
                </Text>
                {m.referenceNo && <span className={classes.number}>{m.referenceNo}</span>}
              </Group>
              <Group gap={6} className={classes.status}>
                <IconCloudCheck size={14} aria-hidden />
                <span>
                  {t(`cts.state.${m.ctsState}`)}
                  {editable && ` · ${saving === 'saving' ? t('cts.saving') : saving === 'error' ? t('cts.saveFailed') : t('cts.savedAuto')}`}
                </span>
              </Group>
            </div>
          </Group>
          <MemoToolbar
            memoId={m.id}
            referenceNo={m.referenceNo}
            subject={d.subject}
            onPrint={draft ? undefined : () => void printPdf()}
            onPdf={draft ? undefined : () => void downloadPdf()}
            onZip={draft ? undefined : downloadAll}
            onClose={() => navigate(-1)}
          />
        </Group>
      </Card>

      {/* Approval stages only (CC is never here); the full picture is one click away. */}
      <Card className={classes.strip} padding="xs">
        <Group justify="space-between" wrap="nowrap" gap="sm">
          <Group gap={8} wrap="nowrap" className={classes.stripRow} tabIndex={0} role="group" aria-label={t('cts.track.path')}>
            <Group gap={6} className={classes.stripLabel} wrap="nowrap">
              <IconRoute size={16} aria-hidden />
              {t('cts.track.path')}
            </Group>
            <ol className={classes.steps}>
              {path.map((n) => (
                <li key={n.key} className={classes.step} data-tone={n.tone} aria-current={n.tone === 'now' ? 'step' : undefined}>
                  <span className={classes.dot} aria-hidden>
                    {n.tone === 'done' ? <IconCheck size={11} stroke={3} /> : n.tone === 'bad' ? <IconX size={11} stroke={3} /> : null}
                  </span>
                  <span className={classes.stepText}>
                    {n.label}
                    {n.who && <span className={classes.stageWho}> · {n.who}</span>}
                  </span>
                </li>
              ))}
            </ol>
            {draft && workflow === 'none' && <span className={classes.stageHint}>{t('cts.actions.pathHint')}</span>}
          </Group>
          <Button className={classes.trackButton} variant="default" size="xs" leftSection={<IconTimeline size={15} />} onClick={() => setTracking(true)}>
            {t('cts.track.visual')}
          </Button>
        </Group>
      </Card>

      {error && (
        <Alert color="red" role="alert" withCloseButton onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {returnNote && (
        <Alert color="orange" variant="light" icon={<IconCornerUpLeft size={18} />} title={t('cts.returnedBy', { name: nameOf(returnNote.actor_id) })}>
          {returnNote.comment || t('cts.returnedNoComment')}
        </Alert>
      )}

      <IncomingFrom m={m} />
      <Dispatches m={m} />

      {mine && (
        <Card className={classes.received} padding="sm" data-purpose={mine.purpose}>
          <Group justify="space-between" gap="sm">
            <div>
              <Text fw={600}>{t(`cts.received.${mine.purpose}`)}</Text>
              <Text size="sm" c="dimmed">
                {mine.doneAt
                  ? t('cts.received.doneOn', { date: formatDate(mine.doneAt, lng) })
                  : t(`cts.received.${mine.purpose}Hint`, { name: m.author.name })}
              </Text>
            </div>
            {mine.purpose === 'action' && !mine.doneAt && (
              <Button leftSection={<IconCheck size={16} />} onClick={() => void markDoneAndLeave()} loading={finishing}>
                {t('cts.received.markDone')}
              </Button>
            )}
          </Group>
        </Card>
      )}

      <div className={classes.split} ref={splitRef} data-reading={!editable || undefined}>
        {/* Details */}
        <Card className={classes.details} padding={0} data-readonly={!editable || undefined}>
          <div className={classes.cardHead}>
            <IconFileText size={18} aria-hidden />
            <Text fw={600}>{t('cts.details.title')}</Text>
            {editable && (
              <Text size="sm" c="dimmed">
                {t('cts.details.required')}
              </Text>
            )}
          </div>
          <Stack gap="md" p="md" className={classes.detailsBody}>
            {draft && <MemoTemplatePick memoId={m.id} editable={editable} />}
            {m.direction !== 'incoming' && (editable || m.direction === 'outgoing') && (
              <div>
                <Text size="sm" fw={500} mb={4} id="memo-kind">
                  {t('cts.external.kind')}
                </Text>
                <SegmentedControl
                  fullWidth
                  aria-labelledby="memo-kind"
                  value={d.external ? 'outgoing' : 'internal'}
                  onChange={(v) => {
                    const external = v === 'outgoing';
                    // Switching back to internal drops the parties; switching out keeps the copies.
                    const keep = (xs: Target[]) => (external ? xs.filter((x) => !('unitId' in x)) : xs.filter((x) => !('partyId' in x)));
                    change({ external, to: external ? [] : keep(d.to), cc: keep(d.cc) }, { external, to: external ? [] : keep(d.to), cc: keep(d.cc) });
                  }}
                  disabled={!editable}
                  data={[
                    { value: 'internal', label: t('cts.external.internal') },
                    { value: 'outgoing', label: t('cts.external.outgoing') },
                  ]}
                />
              </div>
            )}
            <TextInput
              label={t('cts.details.from')}
              description={
                <Group gap={4} component="span" wrap="nowrap" align="flex-start">
                  <IconLock size={12} aria-hidden style={{ flex: 'none', marginTop: 2 }} />
                  {t('cts.details.fromHint')}
                </Group>
              }
              value={[fromName, m.author.name].filter(Boolean).join(' · ') || t('cts.details.noDepartment')}
              readOnly
              required
              classNames={{ input: classes.locked }}
            />
            {m.direction === 'incoming' ? (
              <RecipientPicker people label={t('cts.details.to')} value={d.to} onChange={() => undefined} disabled />
            ) : d.external ? (
              <RecipientPicker
                partiesOnly
                label={t('cts.details.to')}
                description={t('cts.external.toHint')}
                required
                value={d.to}
                exclude={d.cc}
                onChange={(to) => change({ to })}
                disabled={!editable}
                placeholder={t('cts.external.pickParty')}
              />
            ) : (
              <RecipientPicker
                single
                label={t('cts.details.to')}
                required
                value={d.to}
                exclude={d.cc}
                onChange={(to) => change({ to })}
                // The department's manager is the one who acts on it, unless someone else is chosen.
                onPick={(u) => u?.headUserId && change({ designatedUserId: u.headUserId })}
                disabled={!editable}
                placeholder={t('cts.pick.placeholder')}
              />
            )}
            <UserPicker
              nameOnly
              label={t('cts.details.designated')}
              value={d.designatedUserId}
              onChange={(v) => change({ designatedUserId: v })}
              disabled={!editable}
            />
            <RecipientPicker
              label={
                <Group gap={8} component="span">
                  {t('cts.details.cc')}
                  <Badge size="sm" variant="light" color="gray" leftSection={<IconEye size={11} />}>
                    {t('cts.details.ccHint')}
                  </Badge>
                </Group>
              }
              value={d.cc}
              people
              parties={d.external}
              exclude={d.to}
              onChange={(cc) => change({ cc })}
              disabled={!editable}
              placeholder={t('cts.pick.placeholderBoth')}
            />
            <div className={`${classes.two} ${classes.choices}`}>
              <div>
                <Text size="sm" fw={500} mb={4}>
                  {t('cts.details.priority')} <span className={classes.req}>*</span>
                </Text>
                <SegmentedControl
                  fullWidth
                  value={String(d.priority <= 2 ? (d.priority === 1 ? 1 : 2) : 4)}
                  onChange={(v) => change({ priority: Number(v) })}
                  disabled={!editable}
                  data={[
                    { value: '4', label: t('cts.priority.normal') },
                    { value: '2', label: t('cts.priority.high') },
                    { value: '1', label: t('cts.priority.urgent') },
                  ]}
                />
              </div>
              <div>
                <Text size="sm" fw={500} mb={4}>
                  {t('cts.details.privacy')} <span className={classes.req}>*</span>
                </Text>
                <SegmentedControl
                  fullWidth
                  value={d.classification}
                  onChange={(v) => change({ classification: v as MemoView['classification'] })}
                  disabled={!editable}
                  data={(['normal', 'confidential', 'restricted'] as const).map((c) => ({ value: c, label: t(`cts.privacy.${c}`) }))}
                />
              </div>
            </div>
            <TextInput
              label={t('cts.details.subject')}
              required
              value={d.subject}
              maxLength={160}
              onChange={(e) => change({ subject: e.currentTarget.value })}
              disabled={!editable}
            />
            <div className={classes.two}>
              <TextInput
                type="date"
                label={
                  <Group gap={6} component="span">
                    {t('cts.details.due')}
                    <Badge size="xs" variant="light" color="gray">
                      {t('cts.details.notPrinted')}
                    </Badge>
                  </Group>
                }
                value={d.dueAt}
                onChange={(e) => {
                  const v = e.currentTarget.value;
                  change({ dueAt: v ? new Date(`${v}T12:00:00Z`).toISOString() : null }, { dueAt: v });
                }}
                disabled={!editable}
              />
              <TagsInput
                label={
                  <Group gap={6} component="span" wrap="nowrap">
                    {t('cts.details.tags')}
                    <Text span size="xs" c="dimmed" fw={400} truncate="end">
                      {t('cts.details.tagsHint')}
                    </Text>
                  </Group>
                }
                value={d.tags.map((x) => `#${x}`)}
                onChange={(v) =>
                  change(
                    { tags: v.map((x) => x.replace(/^#/, '').trim().toLowerCase()).filter(Boolean) },
                    { tags: v.map((x) => x.replace(/^#/, '').trim().toLowerCase()).filter(Boolean) },
                  )
                }
                maxTags={20}
                disabled={!editable}
                placeholder={t('cts.details.tagsPlaceholder')}
              />
            </div>
            {detailsTail}
          </Stack>
        </Card>

        {/* The memo as it will be sent */}
        <Card className={classes.preview} padding={0}>
          {m.lock?.mine && (
            <div className={classes.wordNote}>
              <span className={classes.wordMark}>W</span>
              <Text size="sm" className={classes.wordNoteText}>
                {t('cts.word.openNote')}
              </Text>
              <Button className={classes.trackButton} size="compact-xs" variant="subtle" onClick={() => void doneInWord()}>
                {t('cts.word.done')}
              </Button>
            </div>
          )}
          <div className={classes.previewArea} data-linked={linked ? true : undefined}>
            {linked ? (
              <>
                <div className={classes.linkedBar}>
                  <IconLink size={15} aria-hidden />
                  <Text size="sm" fw={600} className={classes.linkedTitle} truncate="end">
                    {t('cts.attach.linkedMemo')} · <bdi>{linked.referenceNo ?? linked.number}</bdi> · <bdi>{linked.title}</bdi>
                  </Text>
                  <Button component={Link} to={`/memos/${linked.taskId}`} size="compact-xs" variant="subtle">
                    {t('cts.attach.openMemo')}
                  </Button>
                  <Button size="compact-xs" variant="light" onClick={() => setLinked(null)}>
                    {t('cts.attach.backToMemo')}
                  </Button>
                </div>
                <MemoPreview key={linked.taskId} id={linked.taskId} stamp="linked" fit={fit} zoom={zoom} />
              </>
            ) : shown < 0 ? (
              <MemoPreview id={m.id} stamp={stamp} version={version ? Number(version) : undefined} fit={fit} zoom={zoom} />
            ) : (
              <AttachmentView key={shown} file={files[shown]!} fit={fit} zoom={zoom} />
            )}
            {/* Arrows on the page's two edges: from the memo through its attachments and back. */}
            {files.length > 0 && shown >= 0 && (
              <Tooltip label={shown === 0 ? t('cts.attach.memo') : files[shown - 1]!.name} position="right">
                <ActionIcon className={classes.edgePrev} radius="xl" size={44} aria-label={t('cts.attach.prev')} onClick={() => setView(shown - 1)}>
                  <IconChevronLeft size={22} className={classes.flip} />
                </ActionIcon>
              </Tooltip>
            )}
            {files.length > 0 && shown < files.length - 1 && (
              <Tooltip label={files[shown + 1]!.name} position="left">
                <ActionIcon className={classes.edgeNext} radius="xl" size={44} aria-label={t('cts.attach.next')} onClick={() => setView(shown + 1)}>
                  <IconChevronRight size={22} className={classes.flip} />
                </ActionIcon>
              </Tooltip>
            )}
            {/* The floating toolbar: each control in its own small box, shaped like the action buttons. */}
            <div className={classes.floatTools}>
              <Group gap={6} wrap="nowrap">
                {m.currentVersion && (
                  <div className={classes.pill} ref={versionsButton}>
                    <UnstyledButton
                      className={classes.pillBtn}
                      aria-label={`v${version ?? m.currentVersion.versionNo} · ${t('cts.preview.versions')}`}
                      title={t('cts.preview.versions')}
                      aria-expanded={showVersions}
                      data-active={showVersions || undefined}
                      onClick={() => setShowVersions((o) => !o)}
                    >
                      <IconHistory size={16} />
                      <span>v{version ?? m.currentVersion.versionNo}</span>
                    </UnstyledButton>
                  </div>
                )}
                <div className={classes.pill}>
                  <Tooltip label={t(fit === 'width' ? 'cts.preview.wholePage' : 'cts.preview.fitWidth')}>
                    <UnstyledButton
                      className={classes.pillBtn}
                      aria-label={t(fit === 'width' ? 'cts.preview.wholePage' : 'cts.preview.fitWidth')}
                      onClick={() => setFit(fit === 'width' ? 'page' : 'width')}
                    >
                      {fit === 'width' ? <IconArrowsMinimize size={16} /> : <IconArrowsMaximize size={16} />}
                    </UnstyledButton>
                  </Tooltip>
                </div>
                <div className={classes.pill}>
                  <UnstyledButton className={classes.pillBtn} aria-label={t('cts.preview.zoomOut')} onClick={() => setZoom((z) => Math.max(0.5, z - 0.1))}>
                    <IconMinus size={15} />
                  </UnstyledButton>
                  <span className={classes.zoom}>{Math.round(zoom * 100)}%</span>
                  <UnstyledButton className={classes.pillBtn} aria-label={t('cts.preview.zoomIn')} onClick={() => setZoom((z) => Math.min(2, z + 0.1))}>
                    <IconPlus size={15} />
                  </UnstyledButton>
                </div>
                {/* The attachments: how many, and a short list to open one on the page. */}
                <div className={classes.pill}>
                  <Menu position="bottom-start" withinPortal shadow="md" width={260}>
                    <Menu.Target>
                      <UnstyledButton
                        className={classes.pillBtn}
                        aria-label={t('cts.preview.attachments', { count: files.length })}
                        title={t('cts.preview.attachments', { count: files.length })}
                        data-active={shown >= 0 || undefined}
                      >
                        <IconPaperclip size={16} />
                        {files.length > 0 && <span className={classes.count}>{files.length}</span>}
                      </UnstyledButton>
                    </Menu.Target>
                    <Menu.Dropdown>
                      <Menu.Item leftSection={<span className={classes.wordMark}>W</span>} onClick={() => setView(-1)} data-current={shown < 0 || undefined}>
                        {t('cts.attach.memo')}
                      </Menu.Item>
                      {files.length === 0 ? (
                        <Menu.Label>{t('cts.attach.none')}</Menu.Label>
                      ) : (
                        files.map((f, i) => (
                          <Menu.Item
                            key={`${f.name}-${i}`}
                            leftSection={<IconPaperclip size={15} />}
                            onClick={() => setView(i)}
                            data-current={shown === i || undefined}
                          >
                            <Text size="sm" truncate="end">
                              {f.name}
                            </Text>
                          </Menu.Item>
                        ))
                      )}
                    </Menu.Dropdown>
                  </Menu>
                </div>
              </Group>
              {/* Edit in Word: opens the memo in Word on this computer; each save there is a new version here. */}
              {draft && editable && !(m.lock && !m.lock.mine) && (
                <div className={classes.pill}>
                  <UnstyledButton className={classes.pillBtn} onClick={() => void editInWord()} disabled={wordBusy}>
                    <span className={classes.wordMark}>W</span>
                    <span>{t('cts.word.edit')}</span>
                  </UnstyledButton>
                </div>
              )}
              {m.lock && !m.lock.mine && (
                <Badge variant="light" color="yellow" leftSection={<IconLock size={12} />}>
                  {t('cts.word.lockedBy', { name: m.lock.name })}
                </Badge>
              )}
              <input
                ref={upload}
                type="file"
                hidden
                accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                onChange={(e) => {
                  const f = e.currentTarget.files?.[0];
                  e.currentTarget.value = '';
                  if (f) void uploadFile(f);
                }}
              />
            </div>
            {/* The versions, in a small list on the page's side: who saved each and when; a click shows it. */}
            {showVersions && m.currentVersion && (
              <div className={classes.versions} role="dialog" aria-label={t('cts.preview.versions')} ref={versionsPanel}>
                <Group justify="space-between" gap={4} className={classes.versionsHead}>
                  <Text size="sm" fw={600}>
                    {t('cts.preview.versions')}
                  </Text>
                  <ActionIcon variant="subtle" color="gray" size="sm" aria-label={t('app.close')} onClick={() => setShowVersions(false)}>
                    <IconX size={14} />
                  </ActionIcon>
                </Group>
                {[...(versions.data ?? [])]
                  .sort((a, b) => b.versionNo - a.versionNo)
                  .map((v) => {
                    const current = Number(version ?? m.currentVersion?.versionNo) === v.versionNo;
                    const latest = v.versionNo === m.currentVersion?.versionNo;
                    return (
                      <UnstyledButton
                        key={v.id}
                        className={classes.version}
                        data-current={current || undefined}
                        onClick={() => setVersion(latest ? null : String(v.versionNo))}
                      >
                        <span className={classes.versionNo}>v{v.versionNo}</span>
                        {/* What the version is: a Word file, or a PDF (one made at an approval, signed so far). */}
                        {v.source === 'approval' || /\.pdf$/i.test(v.fileName) ? (
                          <IconFileTypePdf size={20} stroke={1.6} color="var(--app-danger)" aria-label={t('cts.preview.typePdf')} role="img" />
                        ) : (
                          <IconFileTypeDoc size={20} stroke={1.6} color="var(--mantine-color-brand-6)" aria-label={t('cts.preview.typeWord')} role="img" />
                        )}
                        <span className={classes.versionText}>
                          <Text size="sm" fw={500} truncate="end">
                            {nameOf(v.createdBy)}
                          </Text>
                          <Text size="xs" c="dimmed">
                            {v.source === 'approval' ? `${t('cts.preview.approvedVersion')} · ` : ''}
                            {formatRelative(v.createdAt, lng)}
                          </Text>
                        </span>
                        {latest && (
                          <Badge size="xs" variant="light">
                            {t('cts.preview.latest')}
                          </Badge>
                        )}
                      </UnstyledButton>
                    );
                  })}
              </div>
            )}
          </div>
          {/* Actions on the memo, side by side under it: what can be done with it now. */}
          <div className={classes.actions} data-decide={(pendingStep && approval.data) || undefined}>
            {pendingStep && approval.data ? (
              <MemoDecisionBar
                key={pendingStep.stepId}
                taskId={m.id}
                stepId={pendingStep.stepId}
                stage={approval.data.instance.stages.find((s) => s.key === pendingStep.stageKey)}
                stageName={stageName(pendingStep.stageKey)}
                onBehalfOfName={pendingStep.onBehalfOf ? nameOf(pendingStep.onBehalfOf) : null}
                onDone={handedOn}
                extra={
                  <>
                    {completeButton}
                    {moreButton}
                  </>
                }
              />
            ) : (
              <>
                <Group gap={8} wrap="nowrap" className={classes.actionsButtons}>
                  {draft && editable && (
                    <>
                      {workflow === 'none' ? (
                        <>
                          <Button size="sm" leftSection={<IconArrowForwardUp size={16} />} disabled={!canSend} onClick={() => setDirect('transfer')}>
                            {t('cts.workflow.action.transfer')}
                          </Button>
                          <Button
                            size="sm"
                            variant="light"
                            leftSection={<IconSignature size={16} />}
                            disabled={!canSend}
                            loading={signing}
                            onClick={() =>
                              void signMemo().then((ok) => {
                                if (!ok) return;
                                void qc.invalidateQueries({ queryKey: ['cts', 'history', m.id] });
                                notify(t('cts.workflow.done.sign'), 'green');
                              })
                            }
                          >
                            {t('cts.workflow.action.sign')}
                          </Button>
                          <Button size="sm" variant="light" leftSection={<IconSend size={16} />} disabled={!canSend} onClick={() => setDirect('signTransfer')}>
                            {t('cts.workflow.action.signTransfer')}
                          </Button>
                        </>
                      ) : (
                        <Tooltip label={t('cts.sendNeeds')} disabled={!!canSend}>
                          <Button size="sm" leftSection={<IconPlayerPlay size={16} />} loading={sending} disabled={!canSend} onClick={() => void send()}>
                            {t('cts.workflow.start')}
                          </Button>
                        </Tooltip>
                      )}
                      <Button
                        size="sm"
                        variant="default"
                        leftSection={<IconDeviceFloppy size={16} />}
                        onClick={async () => {
                          await flushSave();
                          notify(t('cts.actions.saved'), 'green');
                        }}
                      >
                        {t('cts.actions.save')}
                      </Button>
                    </>
                  )}
                  {returned && editable && (
                    <>
                      {/* Returned for changes: once changed, back to the approvers from the bar under the memo. */}
                      <Button size="sm" leftSection={<IconSend size={16} />} onClick={() => void resend()} loading={sending}>
                        {t('cts.resend')}
                      </Button>
                      <Button
                        size="sm"
                        variant="default"
                        leftSection={<IconDeviceFloppy size={16} />}
                        onClick={async () => {
                          await flushSave();
                          notify(t('cts.actions.saved'), 'green');
                        }}
                      >
                        {t('cts.actions.save')}
                      </Button>
                    </>
                  )}
                  {/* PDF, print and download are in the memo's toolbar at the top. */}
                  {m.referenceNo && sent && (
                    <Button
                      size="sm"
                      variant="default"
                      leftSection={<IconMail size={16} />}
                      aria-label={t('cts.email.button')}
                      onClick={() => setEmailing(true)}
                    >
                      {t('cts.actions.email')}
                    </Button>
                  )}
                  {/* A draft is not completed: it is cancelled (thrown away) before it is sent. */}
                  {draft && editable ? (
                    <ConfirmAction
                      label={t('cts.cancelDraft.button')}
                      title={t('cts.cancelDraft.title')}
                      message={t('cts.cancelDraft.message')}
                      confirmLabel={t('cts.cancelDraft.confirm')}
                      cancelLabel={t('app.cancel')}
                      icon={<IconTrash size={16} />}
                      buttonProps={{ size: 'sm', variant: 'default' }}
                      onConfirm={async () => {
                        await api.delete(`/tasks/${m.id}/draft`);
                        notify(t('cts.cancelDraft.done'));
                        void qc.invalidateQueries({ queryKey: ['tasks'] });
                        void qc.invalidateQueries({ queryKey: ['counters'] });
                        goBack();
                      }}
                    />
                  ) : (
                    completeButton
                  )}
                  {moreButton}
                </Group>
              </>
            )}
          </div>
        </Card>
      </div>

      {m.referenceNo && (
        <MemoEmail opened={emailing} onClose={() => setEmailing(false)} referenceNo={m.referenceNo} subject={d.subject} sender={m.author.name} files={files} />
      )}

      {direct && (
        <TransferModal
          opened
          onClose={() => setDirect(null)}
          initial={transfer ?? { people: [], cc: [], purpose: 'action', comment: '' }}
          onSave={async (x) => {
            setTransfer(x);
            try {
              await flushSave();
              if (direct === 'signTransfer' && !(await signMemo())) return;
              // Sent to them now: each has it in their inbox, under the memo's reference.
              await api.post(`/cts/letters/${m.id}/transfer`, { people: x.people, cc: x.cc, purpose: x.purpose, comment: x.comment.trim() || undefined });
              notify(t(`cts.workflow.done.${direct}`), 'green');
              setDirect(null);
              await handedOn();
            } catch (e) {
              notify(errorMessage(e, t), 'red');
            }
          }}
        />
      )}

      <MemoTracking
        opened={tracking}
        onClose={() => setTracking(false)}
        memo={m}
        history={history.data}
        nameOf={nameOf}
        planned={chosenFlow ? planned.map((x) => ({ key: x.key, label: x.label, who: x.who })) : []}
      />
    </div>
  );
}

/**
 * Where the details and the preview start on the page, as --split-top, so on a large screen both
 * cards fill the rest of the window with the same top and bottom edges.
 */
function useSplitTop() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => el.style.setProperty('--split-top', `${Math.round(el.getBoundingClientRect().top + window.scrollY)}px`);
    measure();
    const ro = new ResizeObserver(measure);
    if (el.parentElement) ro.observe(el.parentElement);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);
  return ref;
}
