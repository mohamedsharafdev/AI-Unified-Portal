import { Alert, Anchor, Badge, Button, Card, Group, SegmentedControl, Stack, Text, Textarea, Title } from '@mantine/core';
import { IconAlertCircle, IconCornerUpLeft, IconSend } from '@tabler/icons-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ApiError } from '../../api/client';
import type { CaseView, FormSchema, TaskDetail } from '../../api/types';
import { formatDateTime, localized } from '../../app/format';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { errorMessage } from '../../components/QueryState';
import { StateBadge } from '../../components/StateBadge';
import { type FormValues, missingRequired, SmartForm, submittableValues } from '../service/SmartForm';
import classes from './RequestPage.module.css';

/**
 * Returned to the requester: why (the returning approver's comment), and the
 * request's answers to correct and send back. The workflow decides where it resumes.
 */
export function ResubmitPanel({ view, form, onDone }: { view: CaseView; form: FormSchema; onDone: () => Promise<void> }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<FormValues>(() => Object.fromEntries(view.fields.filter((f) => f.value !== undefined).map((f) => [f.key, f.value])));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef(crypto.randomUUID());
  const returned = [...view.stages].reverse().find((s) => s.decision === 'returned');

  const send = async () => {
    setError(null);
    const missing = missingRequired(form, values, (label) => t('form.required', { label }), i18n.language);
    if (Object.keys(missing).length) {
      setErrors(missing);
      return setError(t('service.fixErrors'));
    }
    setBusy(true);
    try {
      await api.post(`/case-workflow/cases/${view.task.id}/resubmit`, { formData: submittableValues(form, values) }, key.current);
      notify(t('case.resubmitted'), 'green');
      await onDone();
    } catch (e) {
      key.current = crypto.randomUUID();
      if (e instanceof ApiError && e.fieldErrors.length) setErrors(Object.fromEntries(e.fieldErrors.map((f) => [f.field, f.message])));
      setError(errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className={classes.attention} component="section" aria-labelledby="returned-title">
      <Stack gap="md">
        <Group gap="sm" wrap="nowrap" align="flex-start">
          <IconCornerUpLeft size={20} className={classes.attentionIcon} aria-hidden />
          <Stack gap={4}>
            <Title order={2} size="h3" id="returned-title">
              {t('case.returnedTitle')}
            </Title>
            {returned && (
              <Text size="sm">
                {t('case.returnedBy', { stage: returned.stageName })}
                {returned.comment && (
                  <>
                    {': '}
                    <bdi>{returned.comment}</bdi>
                  </>
                )}
              </Text>
            )}
          </Stack>
        </Group>
        {!open ? (
          <Button onClick={() => setOpen(true)} className={classes.fitButton}>
            {t('case.correct')}
          </Button>
        ) : (
          <>
            <SmartForm
              form={form}
              values={values}
              onChange={(v) => {
                key.current = crypto.randomUUID();
                setValues(v);
                setErrors({});
              }}
              errors={errors}
              disabled={busy}
              files={{ taskId: view.task.id }}
            />
            {error && (
              <Alert color="red" icon={<IconAlertCircle size={18} />} role="alert">
                {error}
              </Alert>
            )}
            <Group justify="flex-end" gap="sm">
              <Button variant="default" onClick={() => setOpen(false)} disabled={busy}>
                {t('app.cancel')}
              </Button>
              <Button leftSection={<IconSend size={18} className={classes.send} />} onClick={() => void send()} loading={busy}>
                {t('case.resubmit')}
              </Button>
            </Group>
          </>
        )}
      </Stack>
    </Card>
  );
}

/** Work that follows an approved request (fulfilment tasks), each done by its team. */
export function FulfilmentPanel({ view }: { view: CaseView }) {
  const { t, i18n } = useTranslation();
  if (!view.fulfilment.length) return null;
  return (
    <Card className={classes.panel} component="section" aria-labelledby="fulfilment-title">
      <Title order={2} size="h3" mb="md" id="fulfilment-title">
        {t('case.fulfilment')}
      </Title>
      <Stack gap="sm" component="ul" className={classes.plainList}>
        {view.fulfilment.map((f) => (
          <li key={f.taskId} className={classes.fulfilmentRow}>
            <Group justify="space-between" gap="sm" wrap="nowrap" align="flex-start">
              <Stack gap={2} miw={0}>
                <Anchor component={Link} to={`/requests/${f.taskId}`} fw={500}>
                  <bdi>{localized(f.title, i18n.language)}</bdi>
                </Anchor>
                <Text size="xs" c="var(--app-text-muted)" ff="monospace">
                  {f.number}
                </Text>
              </Stack>
              {f.outcome ? (
                <Badge color={f.outcome === 'done' ? 'green' : 'red'} size="sm">
                  {t(`case.outcome.${f.outcome}`)}
                </Badge>
              ) : (
                <StateBadge state={f.state} />
              )}
            </Group>
            {f.note && (
              <Text size="sm" mt={4} className={classes.comment}>
                <bdi>{f.note}</bdi>
              </Text>
            )}
          </li>
        ))}
      </Stack>
    </Card>
  );
}

type FulfilmentExt = { caseId?: string; instructions?: string; outcome?: string | null; note?: string; completedBy?: string | null };

/** What a fulfilment task asks for, the request it belongs to, and its outcome once done. */
export function FulfilmentInfo({ task }: { task: TaskDetail }) {
  const { t, i18n } = useTranslation();
  const ext = task.extension as FulfilmentExt;
  return (
    <Stack gap="sm">
      {ext.caseId && (
        <Text size="sm">
          {t('case.partOf')}{' '}
          <Anchor component={Link} to={`/requests/${ext.caseId}`} underline="always">
            {t('case.openRequest')}
          </Anchor>
        </Text>
      )}
      {ext.instructions && (
        <>
          <Text size="xs" c="var(--app-text-muted)" fw={500}>
            {t('case.instructions')}
          </Text>
          <Text className={classes.comment}>
            <bdi>{ext.instructions}</bdi>
          </Text>
        </>
      )}
      {ext.outcome && (
        <>
          <Group gap="sm">
            <Badge color={ext.outcome === 'done' ? 'green' : 'red'}>{t(`case.outcome.${ext.outcome}`)}</Badge>
            {task.closedAt && (
              <Text size="sm" c="var(--app-text-muted)">
                {formatDateTime(task.closedAt, i18n.language)}
              </Text>
            )}
          </Group>
          {ext.note && (
            <Text size="sm" className={classes.comment}>
              <bdi>{ext.note}</bdi>
            </Text>
          )}
        </>
      )}
    </Stack>
  );
}

/** For the task's team: mark a fulfilment task done or not done (with a reason). */
export function FulfilmentTaskPanel({ task, onDone }: { task: TaskDetail; onDone: () => Promise<void> }) {
  const { t } = useTranslation();
  const { api, me } = useSession();
  const [outcome, setOutcome] = useState<'done' | 'not_done'>('done');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef(crypto.randomUUID());
  const ext = task.extension as FulfilmentExt;
  const mine = task.assignedTo === me.id || (!!task.assignmentGroupId && me.groups.some((g) => g.id === task.assignmentGroupId));
  const open = !ext.outcome && !['closed', 'cancelled'].includes(task.state);

  const complete = async () => {
    setError(null);
    if (outcome === 'not_done' && !note.trim()) return setError(t('case.noteRequired'));
    setBusy(true);
    try {
      await api.post(`/case-workflow/fulfilment/${task.id}/complete`, { outcome, note: note.trim() }, key.current);
      notify(t('case.completed'), 'green');
      await onDone();
    } catch (e) {
      key.current = crypto.randomUUID();
      setError(errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };

  if (!open || !mine) return null;
  return (
    <>
      {
        <Card className={classes.decision} component="section" aria-labelledby="complete-title">
          <Stack gap="md">
            <Title order={2} size="h3" id="complete-title">
              {t('case.completeTitle')}
            </Title>
            <SegmentedControl
              fullWidth
              value={outcome}
              onChange={(v) => {
                setOutcome(v as 'done' | 'not_done');
                setError(null);
              }}
              data={[
                { value: 'done', label: t('case.outcome.done') },
                { value: 'not_done', label: t('case.outcome.not_done') },
              ]}
              color={outcome === 'done' ? 'brand' : 'red'}
              aria-label={t('case.completeTitle')}
            />
            <Textarea label={t('case.note')} required={outcome === 'not_done'} value={note} onChange={(e) => setNote(e.currentTarget.value)} maxLength={4000} />
            {error && (
              <Text c="red" size="sm" role="alert">
                {error}
              </Text>
            )}
            <Button onClick={() => void complete()} loading={busy} color={outcome === 'done' ? 'brand' : 'red'} className={classes.fitButton}>
              {t('case.complete')}
            </Button>
          </Stack>
        </Card>
      }
    </>
  );
}
