import { Alert, Button, Card, Divider, Group, Select, Stack, Text, TextInput } from '@mantine/core';
import { IconAlertCircle, IconDeviceFloppy, IconSend } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { ApiError } from '../../api/client';
import type { FormSchema, TaskDetail } from '../../api/types';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { errorMessage } from '../../components/QueryState';
import classes from './RequestForm.module.css';
import { type FormValues, missingRequired, SmartForm, submittableValues } from './SmartForm';

type Target = { kind: 'new'; serviceCode: string } | { kind: 'draft'; taskId: string };

/**
 * Filling in a request: the smart form, the company when the user works for
 * more than one, and Save draft / Submit. Used for a new request and for
 * continuing a draft.
 */
export function RequestForm({ target, form, initial, companyId: fixedCompany }: { target: Target; form: FormSchema; initial: FormValues; companyId?: string }) {
  const { t, i18n } = useTranslation();
  const { api, me } = useSession();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [values, setValues] = useState<FormValues>(initial);
  const [companyId, setCompanyId] = useState<string | null>(fixedCompany ?? me.companies[0]?.id ?? null);
  const [summary, setSummary] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'draft' | 'submit' | null>(null);
  // One idempotency key per version of the form: a retry of the same content is applied once.
  const keyRef = useRef(crypto.randomUUID());
  // A new request becomes a draft quietly the first time files are added, so they can upload in place.
  const [draftId, setDraftId] = useState<string | null>(null);
  const creating = useRef<Promise<string> | null>(null);
  const ensureDraft = (): Promise<string> => {
    if (draftId) return Promise.resolve(draftId);
    if (target.kind !== 'new') return Promise.reject(new Error('not a new request'));
    creating.current ??= api
      .post<TaskDetail>(
        `/catalog/services/${encodeURIComponent(target.serviceCode)}/requests`,
        { formData: submittableValues(form, values), companyId: companyId ?? undefined, shortDescription: summary.trim() || undefined, submit: false },
        `${keyRef.current}:files`,
      )
      .then((task) => {
        setDraftId(task.id);
        void qc.invalidateQueries({ queryKey: ['counters'] });
        return task.id;
      })
      .catch((e: unknown) => {
        creating.current = null;
        throw e;
      });
    return creating.current;
  };

  const change = (next: FormValues) => {
    keyRef.current = crypto.randomUUID();
    setValues(next);
    if (Object.keys(errors).length) setErrors({});
  };

  // Submit stays off until every required field (as the form's rules show it now) has a value.
  const missingNow = useMemo(() => missingRequired(form, values, (label) => label, i18n.language), [form, values, i18n.language]);
  const missingLabels = Object.values(missingNow);
  const blocked = missingLabels.length > 0 || (target.kind === 'new' && !companyId);

  const run = async (mode: 'draft' | 'submit') => {
    setFormError(null);
    if (mode === 'submit') {
      const missing = missingRequired(form, values, (label) => t('form.required', { label }), i18n.language);
      if (Object.keys(missing).length) {
        setErrors(missing);
        setFormError(t('service.fixErrors'));
        document.getElementById(`field-${Object.keys(missing)[0]}`)?.focus();
        return;
      }
    }
    setBusy(mode);
    const formData = submittableValues(form, values);
    try {
      let task: TaskDetail;
      const existing = target.kind === 'draft' ? target.taskId : draftId;
      if (!existing && target.kind === 'new') {
        task = await api.post<TaskDetail>(
          `/catalog/services/${encodeURIComponent(target.serviceCode)}/requests`,
          {
            formData,
            companyId: companyId ?? undefined,
            shortDescription: summary.trim() || undefined,
            submit: mode === 'submit',
          },
          `${keyRef.current}:${mode}`,
        );
      } else if (mode === 'draft' || target.kind === 'new') {
        // A draft made for files keeps the summary typed afterwards.
        task = await api.put<TaskDetail>(`/tasks/${existing}/draft`, {
          formData,
          shortDescription: target.kind === 'new' ? summary.trim() || undefined : undefined,
        });
        if (mode === 'submit') task = await api.post<TaskDetail>(`/tasks/${existing}/submit`, { formData }, `${keyRef.current}:submit`);
      } else {
        task = await api.post<TaskDetail>(`/tasks/${existing}/submit`, { formData }, `${keyRef.current}:submit`);
      }
      await qc.invalidateQueries({ queryKey: ['tasks'] });
      await qc.invalidateQueries({ queryKey: ['counters'] });
      if (mode === 'submit') {
        notify(t('service.submitted', { number: task.number ?? '' }), 'green');
        navigate(`/requests/${task.id}`, { replace: true });
      } else {
        notify(t('service.draftSaved'));
        if (target.kind === 'new') navigate(`/drafts/${task.id}`, { replace: true });
      }
    } catch (e) {
      if (e instanceof ApiError && e.fieldErrors.length) {
        setErrors(Object.fromEntries(e.fieldErrors.filter((f) => f.field).map((f) => [f.field, f.message])));
        setFormError(t('service.fixErrors'));
      } else if (e instanceof ApiError && e.code === 'service_version_retired') {
        setFormError(t('service.retired'));
      } else {
        setFormError(errorMessage(e, t));
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card
      className={classes.card}
      component="form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void run('submit');
      }}
    >
      <Stack gap="lg">
        {target.kind === 'new' && me.companies.length > 1 && (
          <Select
            label={t('service.company')}
            data={me.companies.map((c) => ({ value: c.id, label: c.name }))}
            value={companyId}
            onChange={setCompanyId}
            allowDeselect={false}
            required
          />
        )}
        <SmartForm
          form={form}
          values={values}
          onChange={change}
          errors={errors}
          disabled={!!busy}
          files={target.kind === 'draft' ? { taskId: target.taskId } : { taskId: draftId, ensureTask: ensureDraft }}
        />
        {target.kind === 'new' && (
          <TextInput
            label={t('service.summary')}
            description={t('service.summaryHint')}
            value={summary}
            maxLength={160}
            onChange={(e) => setSummary(e.currentTarget.value)}
            disabled={!!busy}
          />
        )}
        {formError && (
          <Alert color="red" icon={<IconAlertCircle size={18} />} role="alert">
            {formError}
          </Alert>
        )}
        <Divider color="var(--app-border)" />
        <Group justify="space-between" gap="sm" className={classes.actions}>
          <Text size="sm" c="var(--app-text-muted)">
            <Text span c="red" aria-hidden>
              *
            </Text>{' '}
            {t('service.required')}
          </Text>
          <Group gap="sm" className={classes.buttons}>
            <Button
              variant="default"
              leftSection={<IconDeviceFloppy size={18} />}
              loading={busy === 'draft'}
              disabled={!!busy}
              onClick={() => void run('draft')}
            >
              {t('service.saveDraft')}
            </Button>
            <Button
              type="submit"
              leftSection={<IconSend size={18} className={classes.send} />}
              loading={busy === 'submit'}
              disabled={!!busy || blocked}
              aria-describedby={blocked ? 'submit-needs' : undefined}
            >
              {t('service.submit')}
            </Button>
          </Group>
        </Group>
        <Text id="submit-needs" size="sm" c="var(--app-text-muted)" aria-live="polite" className={classes.needs}>
          {missingLabels.length > 0
            ? t('service.fillToSubmit', {
                count: missingLabels.length,
                fields: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(missingLabels),
              })
            : ''}
        </Text>
      </Stack>
    </Card>
  );
}
