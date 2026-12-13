import { ActionIcon, Button, Group, Popover, Stack, Text, TextInput, Tooltip } from '@mantine/core';
import { IconCheck, IconCornerUpLeft, IconUserShare, IconX } from '@tabler/icons-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ApprovalStage, Decision } from '../../api/types';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { errorMessage } from '../../components/QueryState';
import { UserPicker } from '../service/UserPicker';
import classes from './MemoDecisionBar.module.css';

/**
 * The approver's decision on a memo, in one bar at the foot of the page: a note, then
 * Approve, Reject, Return and Reassign side by side. It stays in view while the memo is read.
 * The note is required where the stage says so (the server checks the same rule).
 */
export function MemoDecisionBar({
  taskId,
  stepId,
  stage,
  stageName,
  onBehalfOfName,
  exclude,
  onDone,
}: {
  taskId: string;
  stepId: string;
  stage?: ApprovalStage;
  stageName: string;
  onBehalfOfName: string | null;
  /** People the memo cannot be reassigned to (the approver, the author). */
  exclude: string[];
  onDone: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const { api } = useSession();
  const [comment, setComment] = useState('');
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState<Decision | null>(null);
  const [reassignOpen, setReassignOpen] = useState(false);
  const [reassignTo, setReassignTo] = useState<string | null>(null);
  const key = useRef(crypto.randomUUID());
  const input = useRef<HTMLInputElement>(null);
  const needsComment = (d: Decision) => d !== 'reassign' && !!stage?.commentRequired?.[d];

  const submit = async (decision: Decision) => {
    if (needsComment(decision) && !comment.trim()) {
      setMissing(true);
      input.current?.focus();
      return notify(t('approval.commentRequired'), 'red');
    }
    if (decision === 'reassign' && !reassignTo) return notify(t('form.required', { label: t('approval.reassignTo') }), 'red');
    setBusy(decision);
    try {
      await api.post(
        `/workflows/${taskId}/decisions`,
        { stepId, decision, comment: comment.trim() || undefined, reassignTo: decision === 'reassign' ? reassignTo : undefined },
        key.current,
      );
      notify(t(`approval.done.${decision}`), decision === 'reject' ? 'red' : 'green');
      setReassignOpen(false);
      await onDone();
    } catch (e) {
      key.current = crypto.randomUUID();
      notify(errorMessage(e, t), 'red');
    } finally {
      setBusy(null);
    }
  };

  const hint = needsComment('approve')
    ? t('approval.commentHint.always')
    : needsComment('reject') || needsComment('return')
      ? t(
          needsComment('reject') && needsComment('return')
            ? 'approval.commentHint.rejectReturn'
            : needsComment('reject')
              ? 'approval.commentHint.reject'
              : 'approval.commentHint.return',
        )
      : t('approval.commentHint.optional');
  const off = (d: Decision) => !!busy && busy !== d;

  return (
    <section className={classes.bar} aria-label={t('cts.decide.label', { stage: stageName })}>
      <div className={classes.stage}>
        <Text size="xs" c="var(--app-text-muted)" lh={1.2}>
          {t('cts.decide.yourTurn')}
        </Text>
        <Text size="sm" fw={600} lh={1.3} truncate="end">
          {stageName}
        </Text>
        {onBehalfOfName && (
          <Text size="xs" c="var(--mantine-color-brand-7)" lh={1.2} truncate="end">
            {t('cts.decide.for', { name: onBehalfOfName })}
          </Text>
        )}
      </div>
      <TextInput
        ref={input}
        className={classes.note}
        aria-label={t('approval.comment')}
        placeholder={hint}
        value={comment}
        error={missing && !comment.trim()}
        onChange={(e) => {
          setComment(e.currentTarget.value);
          setMissing(false);
        }}
        // Enter with Ctrl (or Cmd) approves from the note.
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !busy) void submit('approve');
        }}
      />
      <Group gap={8} wrap="nowrap" className={classes.actions}>
        <Button leftSection={<IconCheck size={17} />} onClick={() => void submit('approve')} loading={busy === 'approve'} disabled={off('approve')}>
          {t('approval.approve')}
        </Button>
        <Button
          variant="outline"
          color="red"
          leftSection={<IconX size={17} />}
          onClick={() => void submit('reject')}
          loading={busy === 'reject'}
          disabled={off('reject')}
        >
          {t('approval.reject')}
        </Button>
        <Button
          variant="default"
          leftSection={<IconCornerUpLeft size={17} />}
          onClick={() => void submit('return')}
          loading={busy === 'return'}
          disabled={off('return')}
        >
          {t('approval.return')}
        </Button>
        <Popover opened={reassignOpen} onChange={setReassignOpen} position="top-end" width={320} withArrow shadow="md" trapFocus>
          <Popover.Target>
            <Tooltip label={t('approval.reassign')}>
              <ActionIcon variant="subtle" size={36} aria-label={t('approval.reassign')} onClick={() => setReassignOpen((o) => !o)} disabled={off('reassign')}>
                <IconUserShare size={19} />
              </ActionIcon>
            </Tooltip>
          </Popover.Target>
          <Popover.Dropdown>
            <Stack gap="sm">
              <UserPicker label={t('approval.reassignTo')} value={reassignTo} onChange={setReassignTo} required exclude={exclude} />
              <Group justify="flex-end" gap={8}>
                <Button variant="default" size="xs" onClick={() => setReassignOpen(false)}>
                  {t('app.cancel')}
                </Button>
                <Button size="xs" onClick={() => void submit('reassign')} loading={busy === 'reassign'}>
                  {t('approval.reassign')}
                </Button>
              </Group>
            </Stack>
          </Popover.Dropdown>
        </Popover>
      </Group>
    </section>
  );
}
