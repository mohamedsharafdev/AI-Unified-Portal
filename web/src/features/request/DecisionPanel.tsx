import { Alert, Button, Card, Group, SegmentedControl, Stack, Text, Textarea, Title } from '@mantine/core';
import { IconInfoCircle } from '@tabler/icons-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ApprovalStage, Decision } from '../../api/types';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { errorMessage } from '../../components/QueryState';
import { UserPicker } from '../service/UserPicker';
import classes from './DecisionPanel.module.css';

/**
 * The approver's decision: Approve, Reject, Return or Reassign, with a comment
 * (required where the stage says so; the server checks the same rule).
 */
export function DecisionPanel({
  taskId,
  step,
  stage,
  onBehalfOfName,
  requesterId,
  onDone,
}: {
  taskId: string;
  step: { stepId: string };
  stage?: ApprovalStage;
  onBehalfOfName: string | null;
  requesterId: string;
  onDone: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const { api, me } = useSession();
  const [decision, setDecision] = useState<Decision>('approve');
  const [comment, setComment] = useState('');
  const [reassignTo, setReassignTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef(crypto.randomUUID());

  const needsComment = decision !== 'reassign' && !!stage?.commentRequired?.[decision];

  const submit = async () => {
    setError(null);
    if (needsComment && !comment.trim()) return setError(t('approval.commentRequired'));
    if (decision === 'reassign' && !reassignTo) return setError(t('form.required', { label: t('approval.reassignTo') }));
    setBusy(true);
    try {
      await api.post(
        `/workflows/${taskId}/decisions`,
        {
          stepId: step.stepId,
          decision,
          comment: comment.trim() || undefined,
          reassignTo: decision === 'reassign' ? reassignTo : undefined,
        },
        key.current,
      );
      notify(t(`approval.done.${decision}`), decision === 'reject' ? 'red' : 'green');
      await onDone();
    } catch (e) {
      key.current = crypto.randomUUID();
      setError(errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };

  const options: { value: Decision; label: string }[] = [
    { value: 'approve', label: t('approval.approve') },
    { value: 'reject', label: t('approval.reject') },
    { value: 'return', label: t('approval.return') },
    { value: 'reassign', label: t('approval.reassign') },
  ];
  const color = decision === 'reject' ? 'red' : decision === 'return' ? 'yellow' : 'brand';

  return (
    <Card className={classes.panel} component="section" aria-labelledby="decision-title">
      <Stack gap="md">
        <Title order={2} size="h3" id="decision-title">
          {t('approval.yourDecision')}
        </Title>
        {onBehalfOfName && (
          <Alert color="brand" variant="light" icon={<IconInfoCircle size={18} />} p="sm">
            {t('approval.actingFor', { name: onBehalfOfName })}
          </Alert>
        )}
        <SegmentedControl
          fullWidth
          orientation="vertical"
          value={decision}
          onChange={(v) => {
            setDecision(v as Decision);
            setError(null);
          }}
          data={options}
          color={color}
          aria-label={t('approval.yourDecision')}
        />
        {decision === 'reassign' && (
          <UserPicker label={t('approval.reassignTo')} value={reassignTo} onChange={setReassignTo} required exclude={[me.id, requesterId]} />
        )}
        <Textarea
          label={t('approval.comment')}
          required={needsComment}
          value={comment}
          onChange={(e) => setComment(e.currentTarget.value)}
          maxLength={4000}
          minRows={3}
        />
        {error && (
          <Text c="red" size="sm" role="alert">
            {error}
          </Text>
        )}
        <Group justify="flex-end">
          <Button color={color} onClick={() => void submit()} loading={busy} fullWidth className={classes.confirm}>
            {options.find((o) => o.value === decision)!.label}
          </Button>
        </Group>
      </Stack>
    </Card>
  );
}
