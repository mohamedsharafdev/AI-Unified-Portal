import { Alert, Button, Card, Divider, Group, Stack, Text, Textarea, Title } from '@mantine/core';
import { IconCheck, IconCornerUpLeft, IconInfoCircle, IconUserShare, IconX } from '@tabler/icons-react';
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
  bare = false,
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
  /** Inside the request's own card (the full page): a section, not a card of its own. */
  bare?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const [edits, setEdits] = useState<Record<string, unknown>>(() => Object.fromEntries(stageFields.map((f) => [f.spec.key, f.access.value])));
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const { api, me } = useSession();
  const [comment, setComment] = useState('');
  const [reassignTo, setReassignTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Decision | null>(null);
  const [reassigning, setReassigning] = useState(false);
  const key = useRef(crypto.randomUUID());

  const commentRef = useRef<HTMLTextAreaElement>(null);
  const needsComment = (d: Decision) => d !== 'reassign' && !!stage?.commentRequired?.[d];

  const submit = async (decision: Decision) => {
    setError(null);
    setFieldErrors({});
    if (needsComment(decision) && !comment.trim()) {
      commentRef.current?.focus();
      return setError(t('approval.commentRequired'));
    }
    if (decision === 'approve') {
      const missing = stageFields.filter((f) => f.access.required && (edits[f.spec.key] === undefined || edits[f.spec.key] === ''));
      if (missing.length) {
        setFieldErrors(Object.fromEntries(missing.map((f) => [f.spec.key, t('form.required', { label: localized(f.spec.label, i18n.language) })])));
        return setError(t('service.fixErrors'));
      }
    }
    const changed = Object.fromEntries(stageFields.filter((f) => edits[f.spec.key] !== f.access.value).map((f) => [f.spec.key, edits[f.spec.key] ?? null]));
    if (decision === 'reassign' && !reassignTo) return setError(t('form.required', { label: t('approval.reassignTo') }));
    setBusy(decision);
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
      setBusy(null);
    }
  };

  // What the comment box says it is for, from this stage's own rules.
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
  const Tag = bare ? 'section' : Card;

  return (
    <Tag className={bare ? classes.section : classes.panel} aria-labelledby="decision-title">
      <Stack gap="md">
        <Title order={2} size="h4" id="decision-title">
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
                disabled={!!busy}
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
        <Textarea
          ref={commentRef}
          label={t('approval.comment')}
          placeholder={hint}
          value={comment}
          onChange={(e) => {
            setComment(e.currentTarget.value);
            if (error) setError(null);
          }}
          // Ctrl+Enter (or Cmd+Enter) approves from the comment box.
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !busy && !reassigning) {
              e.preventDefault();
              void submit('approve');
            }
          }}
          maxLength={4000}
          minRows={3}
          autosize
          maxRows={8}
          error={error ?? undefined}
          errorProps={{ role: 'alert' }}
        />
        {reassigning ? (
          <Stack gap="sm" className={classes.reassign}>
            <UserPicker label={t('approval.reassignTo')} value={reassignTo} onChange={setReassignTo} required exclude={[me.id, requesterId]} />
            <Group gap="sm">
              <Button onClick={() => void submit('reassign')} loading={busy === 'reassign'} disabled={!!busy && busy !== 'reassign'}>
                {t('approval.reassign')}
              </Button>
              <Button
                variant="default"
                onClick={() => {
                  setReassigning(false);
                  setReassignTo(null);
                  setError(null);
                }}
              >
                {t('common.cancel')}
              </Button>
            </Group>
          </Stack>
        ) : (
          <div className={classes.actions}>
            <Button
              leftSection={<IconCheck size={18} />}
              onClick={() => void submit('approve')}
              loading={busy === 'approve'}
              disabled={!!busy && busy !== 'approve'}
              data-enter="skip"
            >
              {t('approval.approve')}
            </Button>
            <Button
              variant="outline"
              color="red"
              leftSection={<IconX size={18} />}
              onClick={() => void submit('reject')}
              loading={busy === 'reject'}
              disabled={!!busy && busy !== 'reject'}
            >
              {t('approval.reject')}
            </Button>
            <Button
              variant="default"
              leftSection={<IconCornerUpLeft size={18} />}
              onClick={() => void submit('return')}
              loading={busy === 'return'}
              disabled={!!busy && busy !== 'return'}
            >
              {t('approval.return')}
            </Button>
            <Button
              variant="subtle"
              className={classes.reassignToggle}
              leftSection={<IconUserShare size={18} />}
              onClick={() => setReassigning(true)}
              disabled={!!busy}
            >
              {t('approval.reassign')}
            </Button>
          </div>
        )}
        <Text size="xs" c="var(--app-text-muted)" className={classes.shortcut}>
          {t('approval.shortcut')}
        </Text>
      </Stack>
    </Tag>
  );
}
