import { Center, Loader } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate } from 'react-router';
import type { TaskDetail } from '../../api/types';
import { useSession } from '../../app/session';
import { errorMessage } from '../../components/QueryState';
import { EmptyState } from '../../components/EmptyState';
import { memoPath } from './types';

/**
 * Choosing a correspondence template in the catalog starts a draft memo straight away and opens
 * it on the memo page (no form first): "From" is the author's department, the rest is set there.
 */
export function NewMemo({ serviceCode, name }: { serviceCode: string; name: string }) {
  const { t } = useTranslation();
  const { api, me } = useSession();
  const [id, setId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    api
      .post<TaskDetail>(`/catalog/services/${encodeURIComponent(serviceCode)}/requests`, {
        formData: {},
        submit: false,
        companyId: me.companies[0]?.id,
        shortDescription: name.slice(0, 160),
      })
      .then((d) => setId(d.id))
      .catch((e) => setError(errorMessage(e, t)));
  }, [api, me.companies, name, serviceCode, t]);
  if (id) return <Navigate to={memoPath(id)} replace />;
  if (error) return <EmptyState title={t('cts.startFailed')} hint={error} />;
  return (
    <Center mih={240}>
      <Loader />
    </Center>
  );
}
