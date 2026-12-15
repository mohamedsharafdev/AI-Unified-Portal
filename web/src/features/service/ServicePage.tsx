import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useParams } from 'react-router';
import type { ScanResult, ScanSettings, ServiceDetail, TaskDetail } from '../../api/types';
import type { FormValues } from './SmartForm';
import { useSession } from '../../app/session';
import { PageHeader } from '../../components/PageHeader';
import { QueryState } from '../../components/QueryState';
import { NewMemo } from '../cts/NewMemo';
import { memoPath } from '../cts/types';
import { RequestForm } from './RequestForm';
import { ScanDocument, ScanStart } from './ScanFill';
import scanClasses from './ScanFill.module.css';

/** A catalog service: start a new request. */
export function ServicePage() {
  const { t } = useTranslation();
  const { code = '' } = useParams();
  const { api, language } = useSession();
  const q = useQuery({
    queryKey: ['service', code, language],
    queryFn: () => api.get<ServiceDetail>(`/catalog/services/${encodeURIComponent(code)}`),
  });
  // Scan to fill, when the Studio turned it on for this service and AI is on.
  const scanSettings = useQuery({
    queryKey: ['service', code, 'scan'],
    queryFn: () => api.get<ScanSettings>(`/catalog/services/${encodeURIComponent(code)}/scan`),
    staleTime: 60_000,
  });
  const scanOn = !!scanSettings.data?.enabled && !!scanSettings.data.aiReady;
  const [mode, setMode] = useState<'start' | 'manual'>('start');
  // The document's link is made when it is read and lives as long as the page (one file, released on leaving).
  const [scanned, setScanned] = useState<{ file: File; url: string; result: ScanResult } | null>(null);
  return (
    <QueryState isLoading={q.isLoading} error={q.error} retry={() => void q.refetch()} notFound={t('service.notFound')}>
      {q.data && q.data.sysClassName.startsWith('cts') && <NewMemo serviceCode={code} name={q.data.name} />}
      {q.data && !q.data.sysClassName.startsWith('cts') && (
        <>
          <PageHeader
            back={{ to: '/services', label: t('newRequest.title') }}
            eyebrow={q.data.category}
            title={q.data.name}
            subtitle={scanned ? t('form.scan.subtitle') : <bdi>{q.data.description}</bdi>}
          />
          {scanned ? (
            <div className={scanClasses.review}>
              <RequestForm
                key={`${q.data.serviceVersionId}:scan`}
                target={{ kind: 'new', serviceCode: code }}
                form={q.data.form}
                initial={{ ...prefilled(q.data), ...Object.fromEntries(Object.entries(scanned.result.fields).map(([k, v]) => [k, v.value])) }}
                scan={scanned}
              />
              <ScanDocument file={scanned.file} url={scanned.url} />
            </div>
          ) : scanOn && mode === 'start' ? (
            <ScanStart
              serviceCode={code}
              onRead={(file, result) => setScanned({ file, url: URL.createObjectURL(file), result })}
              onManual={() => setMode('manual')}
            />
          ) : (
            !scanSettings.isLoading && (
              <RequestForm
                key={q.data.serviceVersionId}
                target={{ kind: 'new', serviceCode: code }}
                form={q.data.form}
                initial={prefilled(q.data)}
                title={q.data.name}
              />
            )
          )}
        </>
      )}
    </QueryState>
  );
}

/** Continue a saved draft, on the form version it was started with. */
export function DraftPage() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const { api, language } = useSession();
  const q = useQuery({
    queryKey: ['tasks', 'detail', id, language],
    queryFn: () => api.get<TaskDetail>(`/tasks/${id}`),
  });
  const d = q.data;
  return (
    <QueryState isLoading={q.isLoading} error={q.error} retry={() => void q.refetch()} notFound={t('request.notFound')}>
      {d && d.sysClassName.startsWith('cts') && <Navigate to={memoPath(d.id)} replace />}
      {d && !d.sysClassName.startsWith('cts') && d.state !== 'draft' && <Navigate to={`/requests/${d.id}`} replace />}
      {d && !d.sysClassName.startsWith('cts') && d.state === 'draft' && d.form && (
        <>
          <PageHeader back={{ to: '/tasks/draft', label: t('nav.draft') }} eyebrow={t('lists.unnumbered')} title={d.service?.name ?? d.shortDescription} />
          <RequestForm
            key={d.id}
            target={{ kind: 'draft', taskId: d.id }}
            form={d.form}
            initial={d.request?.formData ?? {}}
            companyId={d.companyId}
            title={d.service?.name ?? d.shortDescription}
          />
        </>
      )}
    </QueryState>
  );
}

/** Auto-filled values (from the user's SSO profile) to show in the read-only fields; the server fills them again on submit. */
function prefilled(s: ServiceDetail): FormValues {
  return Object.fromEntries((s.fields ?? []).filter((f) => f.prefill && f.value !== undefined).map((f) => [f.key, f.value]));
}
