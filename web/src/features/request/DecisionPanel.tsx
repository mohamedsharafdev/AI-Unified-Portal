import { useMediaQuery } from '@mantine/hooks';
import { Alert, Button, Card, Divider, Group, SegmentedControl, Stack, Text, Textarea, Title } from '@mantine/core';
import { IconInfoCircle } from '@tabler/icons-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../api/client';
import type { ApprovalStage, Decision, FieldAccess, FieldSpec } from '../../api/types';
import { localized } from '../../app/format';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { errorMessage } from '../../components/QueryState';
import { FieldControl } from '../service/SmartForm';
import { UserPicker } from '../service/UserPicker';
import classes from './DecisionPanel.module.css';

/** A field this approver fills at their stage (stage-aware form security). */
export interface StageField {
  spec: FieldSpec;
  access: FieldAccess;
}

/**
 * The approver's decision: Approve, Reject, Return or Reassign, with a comment
 * (required where the stage says so; the server checks the same rule). Where the
 * request's form lets this stage fill fields, they are filled here and saved
 * with the decision.
 */
export function DecisionPanel({
  taskId,
  step,
  stage,
  onBehalfOfName,
  requesterId,
  onDone,
  stageFields = [],
  endpoint,
}: {
  taskId: string;
  step: { stepId: string };
  stage?: ApprovalStage;
  onBehalfOfName: string | null;
  requesterId: string;
  onDone: () => Promise<void>;
  stageFields?: StageField[];
  /** Where decisions go (a module's own endpoint when it adds stage fields). */
  endpoint?: string;
}) {
  const { t, i18n } = useTranslation();
  const [edits, setEdits] = useState<Record<string, unknown>>(() => Object.fromEntries(stageFields.map((f) => [f.spec.key, f.access.value])));
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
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
    setFieldErrors({});
    if (needsComment && !comment.trim()) return setError(t('approval.commentRequired'));
    if (decision === 'approve') {
      const missing = stageFields.filter((f) => f.access.required && (edits[f.spec.key] === undefined || edits[f.spec.key] === ''));
      if (missing.length) {
        setFieldErrors(Object.fromEntries(missing.map((f) => [f.spec.key, t('form.required', { label: localized(f.spec.label, i18n.language) })])));
        return setError(t('service.fixErrors'));
      }
    }
    const changed = Object.fromEntries(stageFields.filter((f) => edits[f.spec.key] !== f.access.value).map((f) => [f.spec.key, edits[f.spec.key] ?? null]));
    if (decision === 'reassign' && !reassignTo) return setError(t('form.required', { label: t('approval.reassignTo') }));
    setBusy(true);
    try {
      await api.post(
        endpoint ?? `/workflows/${taskId}/decisions`,
        {
          stepId: step.stepId,
          decision,
          comment: comment.trim() || undefined,
          reassignTo: decision === 'reassign' ? reassignTo : undefined,
          ...(endpoint && decision !== 'reassign' && Object.keys(changed).length ? { formData: changed } : {}),
        },
        key.current,
      );
      notify(t(`approval.done.${decision}`), decision === 'reject' ? 'red' : 'green');
      await onDone();
    } catch (e) {
      key.current = crypto.randomUUID();
      if (e instanceof ApiError && e.fieldErrors.length) setFieldErrors(Object.fromEntries(e.fieldErrors.map((f) => [f.field, f.message])));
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
  const narrow = useMediaQuery('(max-width: 30em)');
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
        {stageFields.length > 0 && (
          <Stack gap="md" component="fieldset" className={classes.stageFields}>
            <Text component="legend" fw={600} size="sm">
              {t('approval.stageFields')}
            </Text>
            {stageFields.map((f) => (
              <FieldControl
                key={f.spec.key}
                field={f.spec}
                label={localized(f.spec.label, i18n.language)}
                description={f.spec.help ? localized(f.spec.help, i18n.language) : undefined}
                required={f.access.required}
                value={edits[f.spec.key]}
                error={fieldErrors[f.spec.key]}
                disabled={busy}
                files={{ taskId }}
                onChange={(v) => {
                  key.current = crypto.randomUUID();
                  setEdits({ ...edits, [f.spec.key]: v });
                  if (fieldErrors[f.spec.key]) setFieldErrors(Object.fromEntries(Object.entries(fieldErrors).filter(([k]) => k !== f.spec.key)));
                }}
              />
            ))}
            <Divider color="var(--app-border)" />
          </Stack>
        )}
        <SegmentedControl
          fullWidth
          orientation={narrow ? 'vertical' : 'horizontal'}
          size="md"
          radius="md"
          className={classes.choice}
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
