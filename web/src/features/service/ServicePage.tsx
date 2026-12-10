import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Navigate, useParams } from 'react-router';
import type { ServiceDetail, TaskDetail } from '../../api/types';
import type { FormValues } from './SmartForm';
import { useSession } from '../../app/session';
import { PageHeader } from '../../components/PageHeader';
import { QueryState } from '../../components/QueryState';
import { RequestForm } from './RequestForm';

/** A catalog service: start a new request. */
export function ServicePage() {
  const { t } = useTranslation();
  const { code = '' } = useParams();
  const { api, language } = useSession();
  const q = useQuery({
    queryKey: ['service', code, language],
    queryFn: () => api.get<ServiceDetail>(`/catalog/services/${encodeURIComponent(code)}`),
  });
  return (
    <QueryState isLoading={q.isLoading} error={q.error} retry={() => void q.refetch()} notFound={t('service.notFound')}>
      {q.data && (
        <>
          <PageHeader
            back={{ to: '/services', label: t('newRequest.title') }}
            eyebrow={q.data.category}
            title={q.data.name}
            subtitle={<bdi>{q.data.description}</bdi>}
          />
          <RequestForm key={q.data.serviceVersionId} target={{ kind: 'new', serviceCode: code }} form={q.data.form} initial={prefilled(q.data)} />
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
      {d && d.state !== 'draft' && <Navigate to={`/requests/${d.id}`} replace />}
      {d && d.state === 'draft' && d.form && (
        <>
          <PageHeader back={{ to: '/tasks/draft', label: t('nav.draft') }} eyebrow={t('lists.unnumbered')} title={d.service?.name ?? d.shortDescription} />
          <RequestForm key={d.id} target={{ kind: 'draft', taskId: d.id }} form={d.form} initial={d.request?.formData ?? {}} companyId={d.companyId} />
        </>
      )}
    </QueryState>
  );
}

/** Auto-filled values (from the user's SSO profile) to show in the read-only fields; the server fills them again on submit. */
function prefilled(s: ServiceDetail): FormValues {
  return Object.fromEntries((s.fields ?? []).filter((f) => f.prefill && f.value !== undefined).map((f) => [f.key, f.value]));
}
