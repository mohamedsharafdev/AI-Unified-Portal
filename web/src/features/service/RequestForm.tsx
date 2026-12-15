import { Alert, Button, Card, Divider, Group, Portal, RingProgress, Select, Stack, Text, TextInput } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconAlertCircle, IconDeviceFloppy, IconEye, IconSend } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { ApiError } from '../../api/client';
import type { AttachmentView, FormSchema, ScanResult, TaskDetail } from '../../api/types';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { errorMessage } from '../../components/QueryState';
import classes from './RequestForm.module.css';
import { uploadFile } from './AttachmentField';
import { AttachmentViewContext, AttachmentViewer } from './AttachmentViewer';
import { RequestPreview } from './RequestPreview';
import { type FormValues, missingRequired, SCAN_SURE, type ScanMarks, SmartForm, submittableValues } from './SmartForm';

type Target = { kind: 'new'; serviceCode: string } | { kind: 'draft'; taskId: string };

/**
 * Filling in a request: the smart form, the company when the user works for
 * more than one, and Save draft / Submit. Used for a new request and for
 * continuing a draft.
 */
export function RequestForm({
  target,
  form,
  initial,
  companyId: fixedCompany,
  scan,
  title,
}: {
  target: Target;
  /** The service's name: the preview's title until the requester types a summary. */
  title?: string;
  form: FormSchema;
  initial: FormValues;
  companyId?: string;
  /** What the AI read from a scanned document, and the document (attached to the request when the form has a file field). */
  scan?: { result: ScanResult; file: File };
}) {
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
  // A file opened from the form shows beside it (large screens) or over the page (smaller ones).
  const [viewing, setViewing] = useState<AttachmentView | null>(null);
  const [viewList, setViewList] = useState<AttachmentView[]>([]);
  const view = (f: AttachmentView, files: AttachmentView[]) => {
    setViewing(f);
    setViewList(files);
  };
  const wide = useMediaQuery('(min-width: 75em)', true, { getInitialValueInEffect: false });
  const withPreview = wide && !scan;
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

  // Scan to fill: unsure values wait for the requester's check; the document joins the request's files.
  const [confirmed, setConfirmed] = useState<Set<string>>(() => new Set());
  const scanMarks: ScanMarks | undefined = scan && {
    fields: scan.result.fields,
    confirmed,
    onConfirm: (key) => setConfirmed((c) => (c.has(key) ? c : new Set(c).add(key))),
  };
  const toCheck = scan
    ? Object.entries(scan.result.fields)
        .filter(([k, v]) => v.confidence < SCAN_SURE && !confirmed.has(k))
        .map(([k]) => k)
    : [];
  const fileField = form.fields.find((f) => f.type === 'attachment' && !f.readOnly);
  const [attaching, setAttaching] = useState(() => !!scan && !!fileField && target.kind === 'new');
  const attached = useRef(false);
  const autoSent = useRef(false);
  const [sendNow, setSendNow] = useState(false);
  useEffect(() => {
    if (!scan || attached.current) return;
    attached.current = true;
    const send = () => {
      if (scan.result.autoSend) setSendNow(true);
    };
    if (!fileField || target.kind !== 'new') {
      if (scan.result.autoSend) queueMicrotask(send);
      return;
    }
    ensureDraft()
      .then((taskId) => uploadFile(api, scan.file, taskId))
      .then((id) => {
        setValues((v) => ({ ...v, [fileField.key]: [...(Array.isArray(v[fileField.key]) ? (v[fileField.key] as string[]) : []), id] }));
        void qc.invalidateQueries({ queryKey: ['attachments'] });
      })
      .catch(() => notify(t('form.scan.attachFailed'), 'yellow'))
      .finally(() => {
        setAttaching(false);
        // Let the new value reach the form before sending.
        setTimeout(send, 0);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the scanned form first shows
  }, []);
  const reviewNext = () => {
    const key = toCheck[0];
    if (!key) return;
    const el = document.querySelector(`[data-scan-low="${key}"]`);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    document.getElementById(`field-${key}`)?.focus({ preventScroll: true });
  };

  const change = (next: FormValues) => {
    keyRef.current = crypto.randomUUID();
    setValues(next);
    if (Object.keys(errors).length) setErrors({});
  };

  // Submit stays off until every required field (as the form's rules show it now) has a value.
  const missingNow = useMemo(() => missingRequired(form, values, (label) => label, i18n.language), [form, values, i18n.language]);
  const missingLabels = Object.values(missingNow);
  const blocked = missingLabels.length > 0 || (target.kind === 'new' && !companyId) || toCheck.length > 0 || attaching;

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
      // Not this draft's own page: refreshed now, it would show the request as sent and send the
      // requester to it, racing the move to Self portal below.
      void qc.invalidateQueries({ queryKey: ['tasks'], predicate: (q) => !(q.queryKey[1] === 'detail' && q.queryKey[2] === task.id) });
      void qc.invalidateQueries({ queryKey: ['tasks', 'detail', task.id], refetchType: 'none' });
      void qc.invalidateQueries({ queryKey: ['counters'] });
      if (mode === 'submit') {
        notify(t('service.submitted', { number: task.number ?? '' }), 'green');
        // Back to Self portal, where the new request shows under My requests.
        navigate('/tasks/inbox', { replace: true });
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

  // Auto-send (the Studio option): once the document is attached and every value is sure.
  useEffect(() => {
    if (!sendNow || autoSent.current) return;
    autoSent.current = true;
    notify(t('form.scan.autoSent'));
    void run('submit');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once when sending becomes due
  }, [sendNow]);
  const read = scan ? Object.values(scan.result.fields) : [];
  const sure = read.length ? Math.round((read.reduce((a, v) => a + v.confidence, 0) / read.length) * 100) : 0;

  const formCard = (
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
        {scan && (
          <div className={classes.scanHead} data-low={toCheck.length > 0 || undefined}>
            <RingProgress
              size={64}
              thickness={6}
              roundCaps
              sections={[{ value: sure, color: toCheck.length ? 'yellow' : 'brand' }]}
              label={
                <Text ta="center" size="xs" fw={700}>
                  {sure}%
                </Text>
              }
              aria-hidden
            />
            <div className={classes.scanText}>
              <Text fw={700}>{t('form.scan.filled', { count: read.length, total: scan.result.asked })}</Text>
              <Text size="sm" c="var(--app-text-muted)">
                {toCheck.length ? t('form.scan.toCheck', { count: toCheck.length }) : t('form.scan.allSure')}
              </Text>
            </div>
            {toCheck.length > 0 && (
              <Button variant="default" leftSection={<IconEye size={18} />} onClick={reviewNext}>
                {t('form.scan.reviewAll', { count: toCheck.length })}
              </Button>
            )}
          </div>
        )}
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
          scan={scanMarks}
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
              {scan ? t('form.scan.confirmSend') : t('service.submit')}
            </Button>
          </Group>
        </Group>
        <Text id="submit-needs" size="sm" c="var(--app-text-muted)" aria-live="polite" className={classes.needs}>
          {toCheck.length > 0
            ? t('form.scan.checkToSend', { count: toCheck.length })
            : missingLabels.length > 0
              ? t('service.fillToSubmit', {
                  count: missingLabels.length,
                  fields: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(missingLabels),
                })
              : ''}
        </Text>
      </Stack>
    </Card>
  );
  const previewData = {
    ...Object.fromEntries(form.fields.filter((f) => f.readOnly && f.prefill).map((f) => [f.key, values[f.key]])),
    ...submittableValues(form, values),
  };
  return (
    <AttachmentViewContext value={view}>
      {withPreview ? (
        <div className={classes.split}>
          {formCard}
          <RequestPreview
            title={summary.trim() || title || ''}
            form={form}
            data={previewData}
            taskId={target.kind === 'draft' ? target.taskId : draftId}
            viewing={viewing}
            viewList={viewList}
            onMove={setViewing}
            onClose={() => setViewing(null)}
          />
        </div>
      ) : (
        <>
          {formCard}
          {viewing && (
            <Portal>
              <div className={classes.overlay}>
                <AttachmentViewer file={viewing} files={viewList} onMove={setViewing} onClose={() => setViewing(null)} fill />
              </div>
            </Portal>
          )}
        </>
      )}
    </AttachmentViewContext>
  );
}
