import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  Drawer,
  Group,
  Menu,
  SegmentedControl,
  Select,
  Stack,
  TagsInput,
  Text,
  TextInput,
  Tooltip,
} from '@mantine/core';
import { useDebouncedCallback } from '@mantine/hooks';
import {
  IconCloudCheck,
  IconDots,
  IconDownload,
  IconFileTypePdf,
  IconEye,
  IconFileText,
  IconLock,
  IconRoute,
  IconSend,
  IconCornerUpLeft,
  IconCheck,
  IconTimeline,
  IconUpload,
  IconX,
} from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { ApiError } from '../../api/client';
import type { ApprovalView } from '../../api/types';
import { formatDate, formatRelative } from '../../app/format';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { errorMessage, QueryState } from '../../components/QueryState';
import { useUserNames } from '../../components/useUserNames';
import { ApprovalPath } from '../request/ApprovalPath';
import { DecisionPanel } from '../request/DecisionPanel';
import { UserPicker } from '../service/UserPicker';
import classes from './MemoPage.module.css';
import { MemoPreview } from './MemoPreview';
import { RecipientPicker } from './RecipientPicker';
import { type FileVersion, type MemoView, previewStamp, type Target } from './types';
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
}>;

const targets = (m: MemoView, kind: 'to' | 'cc'): Target[] =>
  m.recipients.filter((r) => r.kind === kind).map((r) => (r.unitId ? { unitId: r.unitId } : { userId: r.userId! }));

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
  return (
    <QueryState isLoading={memo.isLoading} error={memo.error} retry={() => void memo.refetch()} notFound={t('cts.notFound')}>
      {memo.data && <MemoScreen key={memo.data.id} m={memo.data} />}
    </QueryState>
  );
}

function MemoScreen({ m }: { m: MemoView }) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const { api } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [saving, setSaving] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [fit, setFit] = useState<'width' | 'page'>('width');
  const [version, setVersion] = useState<string | null>(null);
  const [tracking, setTracking] = useState(false);
  const [sending, setSending] = useState(false);
  const [wordBusy, setWordBusy] = useState(false);
  const upload = useRef<HTMLInputElement>(null);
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
  }));
  const pending = useRef<Patch>({});
  const save = useDebouncedCallback(async () => {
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
  }, 600);
  const change = (patch: Patch, local: Partial<typeof d> = patch as Partial<typeof d>) => {
    setD((x) => ({ ...x, ...local }));
    pending.current = { ...pending.current, ...patch };
    void save();
  };

  const approval = useQuery({
    queryKey: ['tasks', 'approval', m.id],
    queryFn: async () => {
      try {
        return await api.get<ApprovalView>(`/workflows/${m.id}`);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
    enabled: m.state !== 'draft',
  });
  const versions = useQuery({
    queryKey: ['cts', 'versions', m.id, m.currentVersion?.versionNo],
    queryFn: () => api.get<FileVersion[]>(`/cts/letters/${m.id}/versions`),
  });
  const nameOf = useUserNames([m.author.userId, ...(approval.data?.steps.flatMap((s) => s.approvers.map((a) => a.user_id)) ?? [])]);

  const editable = m.editable;
  const draft = m.state === 'draft';
  const fromName = (lng === 'ar' && m.from.nameAr) || m.from.name;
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
  const download = async () => {
    const f = await api.file(`/cts/letters/${m.id}/file${version ? `?version=${version}` : ''}`);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f.blob);
    a.download = f.fileName;
    a.click();
    URL.revokeObjectURL(a.href);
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
  const send = async () => {
    setSending(true);
    try {
      await save.flush?.();
      await api.post(`/tasks/${m.id}/submit`, { formData: { subject: d.subject } });
      notify(t('cts.sent'), 'green');
      await refresh();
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
      await save.flush?.();
      await api.post(`/workflows/${m.id}/resubmit`, {});
      notify(t('cts.sent'), 'green');
      await refresh();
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
  // A recipient opening the memo has read it (a CC copy ends there); one for action is marked done.
  const { mine, markDone: markCopyDone, finishing } = useRecipientCopy(m, setError);
  const markDone = async () => {
    await markCopyDone();
    await refresh();
  };

  return (
    <div className={classes.shell}>
      {/* Top bar: what this is, where it stands, and the one main action. */}
      <Card className={classes.bar} padding="sm">
        <Group justify="space-between" gap="sm">
          <Group gap="sm" wrap="nowrap" className={classes.titleBox}>
            <ActionIcon variant="default" size="lg" radius="md" aria-label={t('cts.close')} onClick={() => navigate(-1)}>
              <IconX size={18} />
            </ActionIcon>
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
          <Group gap="sm" wrap="nowrap" className={classes.barActions}>
            {draft && editable && (
              <>
                <Button variant="default" onClick={() => navigate('/tasks/draft')}>
                  {t('cts.saveClose')}
                </Button>
                <Tooltip label={t('cts.sendNeeds')} disabled={!!canSend}>
                  <Button leftSection={<IconSend size={16} />} onClick={() => void send()} loading={sending} disabled={!canSend}>
                    {t('cts.send')}
                  </Button>
                </Tooltip>
              </>
            )}
            {returned && editable && (
              <Button leftSection={<IconSend size={16} />} onClick={() => void resend()} loading={sending}>
                {t('cts.resend')}
              </Button>
            )}
          </Group>
        </Group>
      </Card>

      {/* Approval stages only (CC is never here); the full picture is one click away. */}
      <Card className={classes.strip} padding="xs">
        <Group justify="space-between" wrap="nowrap" gap="sm">
          <Group gap={8} wrap="nowrap" className={classes.stripRow}>
            <Group gap={6} className={classes.stripLabel} wrap="nowrap">
              <IconRoute size={16} aria-hidden />
              {t('cts.track.path')}
            </Group>
            <span className={classes.stage} data-tone={draft ? 'now' : 'done'}>
              {draft ? t('cts.track.draftYou') : t('cts.track.written', { name: nameOf(m.author.userId) })}
            </span>
            {approval.data
              ? approval.data.instance.stages.map((s) => {
                  const step = [...approval.data!.steps].reverse().find((x) => x.stage_key === s.key);
                  const tone =
                    step?.state === 'approved'
                      ? 'done'
                      : step?.state === 'open'
                        ? 'now'
                        : step?.state === 'rejected' || step?.state === 'returned'
                          ? 'bad'
                          : 'next';
                  const who = (step?.approvers.map((a) => a.user_id) ?? s.approvers).map((u) => nameOf(u)).join(' · ');
                  return (
                    <span key={s.key} className={classes.stage} data-tone={tone}>
                      {(lng === 'ar' && s.nameAr) || s.name}
                      {who && <span className={classes.stageWho}> · {who}</span>}
                    </span>
                  );
                })
              : draft && <span className={classes.stageHint}>{t('cts.track.afterSend')}</span>}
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
              <Button leftSection={<IconCheck size={16} />} onClick={() => void markDone()} loading={finishing}>
                {t('cts.received.markDone')}
              </Button>
            )}
          </Group>
        </Card>
      )}

      {pendingStep && approval.data && (
        <DecisionPanel
          key={pendingStep.stepId}
          taskId={m.id}
          step={pendingStep}
          stage={approval.data.instance.stages.find((s) => s.key === pendingStep.stageKey)}
          onBehalfOfName={pendingStep.onBehalfOf ? nameOf(pendingStep.onBehalfOf) : null}
          requesterId={m.author.userId}
          onDone={refresh}
        />
      )}

      <div className={classes.split}>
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
          <Stack gap="md" p="md">
            <TextInput
              label={t('cts.details.from')}
              description={
                <Group gap={4} component="span">
                  <IconLock size={12} aria-hidden />
                  {t('cts.details.fromHint')}
                </Group>
              }
              value={[fromName, m.author.name].filter(Boolean).join(' · ') || t('cts.details.noDepartment')}
              readOnly
              required
              classNames={{ input: classes.locked }}
            />
            <div className={classes.two}>
              <RecipientPicker
                label={t('cts.details.to')}
                required
                value={d.to}
                exclude={d.cc}
                onChange={(to) => change({ to })}
                disabled={!editable}
                placeholder={t('cts.pick.placeholder')}
              />
              <UserPicker
                label={t('cts.details.designated')}
                value={d.designatedUserId}
                onChange={(v) => change({ designatedUserId: v })}
                disabled={!editable}
              />
            </div>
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
              exclude={d.to}
              onChange={(cc) => change({ cc })}
              disabled={!editable}
              placeholder={t('cts.pick.placeholder')}
            />
            <div className={classes.two}>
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
            <div className={classes.three}>
              <TextInput
                type="date"
                label={t('cts.details.date')}
                required
                value={d.documentDate}
                onChange={(e) => e.currentTarget.value && change({ documentDate: e.currentTarget.value })}
                disabled={!editable}
              />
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
              <TextInput
                label={t('cts.details.reference')}
                value={m.referenceNo ?? ''}
                placeholder={t('cts.details.referenceHint')}
                readOnly
                // A number reads left to right, whole, in either language.
                dir={m.referenceNo ? 'ltr' : undefined}
                classNames={{ input: `${classes.locked} ${m.referenceNo ? classes.referenceNo : ''}` }}
              />
            </div>
            <TextInput
              label={t('cts.details.subject')}
              required
              value={d.subject}
              maxLength={160}
              onChange={(e) => change({ subject: e.currentTarget.value })}
              disabled={!editable}
            />
            <TagsInput
              label={t('cts.details.tags')}
              description={t('cts.details.tagsHint')}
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
          </Stack>
        </Card>

        {/* The memo as it will be sent */}
        <Card className={classes.preview} padding={0}>
          <div className={classes.previewBar}>
            <Group gap="xs" wrap="nowrap">
              {m.currentVersion && (
                <>
                  <Select
                    size="xs"
                    w={96}
                    aria-label={t('cts.preview.version')}
                    value={version ?? String(m.currentVersion?.versionNo ?? '')}
                    onChange={(v) => setVersion(v && Number(v) !== m.currentVersion?.versionNo ? v : null)}
                    data={(versions.data ?? []).map((v) => ({ value: String(v.versionNo), label: `v${v.versionNo}` }))}
                    allowDeselect={false}
                  />
                  <SegmentedControl
                    size="xs"
                    value={fit}
                    onChange={(v) => setFit(v as 'width' | 'page')}
                    data={[
                      { value: 'width', label: t('cts.preview.fitWidth') },
                      { value: 'page', label: t('cts.preview.wholePage') },
                    ]}
                    visibleFrom="sm"
                  />
                </>
              )}
              {m.currentVersion && (
                <Text size="xs" c="dimmed" className={classes.fromWord}>
                  {t(`cts.word.source.${m.currentVersion.source}`, {
                    name: m.currentVersion.createdByName,
                    when: formatRelative(m.currentVersion.createdAt, lng),
                  })}
                </Text>
              )}
            </Group>
            <Group gap={6} wrap="nowrap">
              {m.lock && !m.lock.mine && (
                <Badge variant="light" color="yellow" leftSection={<IconLock size={12} />}>
                  {t('cts.word.lockedBy', { name: m.lock.name })}
                </Badge>
              )}
              {editable && !(m.lock && !m.lock.mine) && (
                <Button
                  className={classes.wordButton}
                  variant="default"
                  leftSection={<span className={classes.wordMark}>W</span>}
                  loading={wordBusy}
                  onClick={() => void editInWord()}
                >
                  {t('cts.word.edit')}
                </Button>
              )}
              <Menu position="bottom-end" withinPortal>
                <Menu.Target>
                  <ActionIcon variant="default" size="lg" aria-label={t('cts.word.more')}>
                    <IconDots size={16} />
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item leftSection={<IconFileTypePdf size={15} />} onClick={() => void downloadPdf()}>
                    {t('cts.word.downloadPdf')}
                  </Menu.Item>
                  <Menu.Item leftSection={<IconDownload size={15} />} onClick={() => void download()}>
                    {t('cts.word.download')}
                  </Menu.Item>
                  {editable && (
                    <Menu.Item leftSection={<IconUpload size={15} />} onClick={() => upload.current?.click()}>
                      {t('cts.word.upload')}
                    </Menu.Item>
                  )}
                  {m.lock?.mine && (
                    <Menu.Item leftSection={<IconLock size={15} />} onClick={() => void doneInWord()}>
                      {t('cts.word.done')}
                    </Menu.Item>
                  )}
                </Menu.Dropdown>
              </Menu>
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
            </Group>
          </div>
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
          {m.currentVersion ? (
            <MemoPreview id={m.id} stamp={stamp} version={version ? Number(version) : undefined} fit={fit} />
          ) : (
            <div className={classes.empty}>
              <span className={classes.wordMarkBig}>W</span>
              <Text fw={600}>{t('cts.word.emptyTitle')}</Text>
              <Text size="sm" c="dimmed" maw={360} ta="center">
                {t('cts.word.emptyHint')}
              </Text>
              {editable && (
                <Button
                  mt="xs"
                  leftSection={<span className={classes.wordMark}>W</span>}
                  variant="default"
                  onClick={() => void editInWord()}
                  loading={wordBusy}
                >
                  {t('cts.word.edit')}
                </Button>
              )}
            </div>
          )}
        </Card>
      </div>

      <Drawer opened={tracking} onClose={() => setTracking(false)} position={lng === 'ar' ? 'left' : 'right'} size="md" title={t('cts.track.visual')}>
        <Stack gap="lg">
          {approval.data ? (
            <ApprovalPath approval={approval.data} requester={m.author.userId} submittedAt={m.createdAt} nameOf={nameOf} vertical />
          ) : (
            <Text size="sm" c="dimmed">
              {t('cts.track.afterSend')}
            </Text>
          )}
          <div>
            <Text fw={600} size="sm" mb={6}>
              {t('cts.track.recipients')}
            </Text>
            <Stack gap={6}>
              {m.recipients.length === 0 && (
                <Text size="sm" c="dimmed">
                  {t('cts.track.noRecipients')}
                </Text>
              )}
              {m.recipients.map((r, i) => (
                <Group key={i} justify="space-between" className={classes.recipientRow}>
                  <Group gap={8}>
                    <Badge size="sm" variant="light" color={r.kind === 'cc' ? 'gray' : 'brand'}>
                      {t(`cts.kind.${r.kind}`)}
                    </Badge>
                    <Text size="sm">{(lng === 'ar' && r.nameAr) || r.name}</Text>
                  </Group>
                  <Text size="xs" c="dimmed">
                    {r.doneAt
                      ? t('cts.track.done', { date: formatDate(r.doneAt, lng) })
                      : r.readAt
                        ? t('cts.track.read', { date: formatDate(r.readAt, lng) })
                        : m.ctsState === 'sent' || m.ctsState === 'closed'
                          ? t('cts.track.unread')
                          : t('cts.track.notYet')}
                  </Text>
                </Group>
              ))}
            </Stack>
          </div>
        </Stack>
      </Drawer>
    </div>
  );
}
