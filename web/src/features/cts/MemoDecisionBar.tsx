import { Button, Group, Popover, Stack, Text, Textarea } from '@mantine/core';
import { IconCheck, IconCornerUpLeft, IconUserShare, IconX } from '@tabler/icons-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ApprovalStage, CommentAction, CommentMode, Decision } from '../../api/types';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { errorMessage } from '../../components/QueryState';
import { UserPicker } from '../service/UserPicker';
import classes from './MemoDecisionBar.module.css';

/** What a stage asks for when the Studio says nothing: a note to reject or return, none to approve. */
const DEFAULT_MODE: Record<CommentAction, CommentMode> = { approve: 'off', reject: 'required', return: 'required', assign: 'shown', copy: 'shown' };

/**
 * The approver's decision on a memo, in one row under the page: whose turn, then
 * Approve, Reject, Return and Assign side by side, then Complete and More actions. A comment box floats above
 * an action only where the stage asks for one (none, optional or required, set per action
 * in the Studio), so the row keeps one height and stays in its place.
 */
export function MemoDecisionBar({
  taskId,
  stepId,
  stage,
  stageName,
  onBehalfOfName,
  exclude,
  onDone,
  extra,
}: {
  /** What follows the four decisions on the same row: Complete and More actions. */
  extra?: ReactNode;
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
  const [open, setOpen] = useState<CommentAction | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState<Decision | null>(null);
  const [reassignTo, setReassignTo] = useState<string | null>(null);
  // One key per decision attempt, so a retried post is not taken twice.
  const [key, setKey] = useState(() => crypto.randomUUID());

  const mode = (a: CommentAction): CommentMode =>
    a !== 'assign' && a !== 'copy' && stage?.commentRequired?.[a] ? 'required' : (stage?.commentMode?.[a] ?? DEFAULT_MODE[a]);

  const close = () => {
    setOpen(null);
    setComment('');
  };

  const submit = async (decision: Decision) => {
    setBusy(decision);
    try {
      await api.post(
        `/workflows/${taskId}/decisions`,
        { stepId, decision, comment: comment.trim() || undefined, reassignTo: decision === 'reassign' ? reassignTo : undefined },
        key,
      );
      notify(t(`approval.done.${decision}`), decision === 'reject' ? 'red' : 'green');
      close();
      await onDone();
    } catch (e) {
      setKey(crypto.randomUUID());
      notify(errorMessage(e, t), 'red');
    } finally {
      setBusy(null);
    }
  };

  /** One action: straight away when it needs nothing more, otherwise a small floating box above it. */
  const action = (
    a: CommentAction,
    button: { label: string; icon: ReactNode; variant?: string; color?: string },
    run: () => void,
    opts: { extra?: ReactNode; ready?: boolean; loading?: boolean; confirmColor?: string } = {},
  ) => {
    const m = mode(a);
    const needsBox = m !== 'off' || !!opts.extra;
    const ready = (opts.ready ?? true) && (m !== 'required' || !!comment.trim());
    const target = (
      <Button
        size="sm"
        variant={button.variant}
        color={button.color}
        leftSection={button.icon}
        loading={!needsBox && opts.loading}
        disabled={!!busy && !opts.loading}
        onClick={() => (needsBox ? (open === a ? close() : (setComment(''), setOpen(a))) : run())}
        data-open={open === a || undefined}
      >
        {button.label}
      </Button>
    );
    if (!needsBox) return target;
    return (
      <Popover opened={open === a} onChange={(o) => !o && close()} closeOnClickOutside={false} position="top" width={340} withArrow shadow="md" trapFocus>
        <Popover.Target>{target}</Popover.Target>
        <Popover.Dropdown className={classes.box} data-action={a}>
          <Stack gap="sm">
            {opts.extra}
            {m !== 'off' && (
              <Textarea
                label={t('approval.comment')}
                required={m === 'required'}
                placeholder={t(m === 'required' ? 'cts.decide.commentRequired' : 'cts.decide.commentOptional')}
                autosize
                minRows={3}
                maxRows={6}
                value={comment}
                onChange={(e) => setComment(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && ready) run();
                }}
                data-autofocus
              />
            )}
            <Group justify="flex-end" gap={8}>
              <Button variant="default" size="xs" onClick={close}>
                {t('app.cancel')}
              </Button>
              <Button size="xs" color={opts.confirmColor} disabled={!ready} loading={opts.loading} onClick={run}>
                {button.label}
              </Button>
            </Group>
          </Stack>
        </Popover.Dropdown>
      </Popover>
    );
  };

  return (
    <section className={classes.inline} aria-label={t('cts.decide.label', { stage: stageName })}>
      {/* The path above already marks this stage; only acting for someone else needs saying here. */}
      {onBehalfOfName && (
        <Text size="xs" c="var(--mantine-color-brand-7)" className={classes.stage} truncate="end">
          {t('cts.decide.for', { name: onBehalfOfName })}
        </Text>
      )}
      <Group gap={8} wrap="nowrap" className={classes.actions}>
        {action('approve', { label: t('approval.approve'), icon: <IconCheck size={16} /> }, () => void submit('approve'), {
          loading: busy === 'approve',
        })}
        {action('reject', { label: t('approval.reject'), icon: <IconX size={16} />, variant: 'outline', color: 'red' }, () => void submit('reject'), {
          loading: busy === 'reject',
          confirmColor: 'red',
        })}
        {action('return', { label: t('cts.decide.return'), icon: <IconCornerUpLeft size={16} />, variant: 'default' }, () => void submit('return'), {
          loading: busy === 'return',
        })}
        {action('assign', { label: t('cts.decide.assign'), icon: <IconUserShare size={16} />, variant: 'default' }, () => void submit('reassign'), {
          loading: busy === 'reassign',
          ready: !!reassignTo,
          extra: <UserPicker label={t('approval.reassignTo')} value={reassignTo} onChange={setReassignTo} required exclude={exclude} />,
        })}
        {extra}
      </Group>
    </section>
  );
}
