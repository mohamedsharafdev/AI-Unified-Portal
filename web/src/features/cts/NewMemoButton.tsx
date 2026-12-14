import { Button } from '@mantine/core';
import { IconFilePlus } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { TaskDetail } from '../../api/types';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { errorMessage } from '../../components/QueryState';
import { memoPath, type MemoView } from './types';

/**
 * New memo, from the header: starts the draft while the current page stays on screen, loads the
 * memo page and the memo itself, then opens it in one step (no blank page or spinner in between).
 */
export function useStartMemo() {
  const { t } = useTranslation();
  const { api, me } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      const [d] = await Promise.all([
        api.post<TaskDetail>('/catalog/services/internal-memo/requests', {
          formData: {},
          submit: false,
          companyId: me.companies[0]?.id,
          shortDescription: t('cts.newMemo').slice(0, 160),
        }),
        import('./MemoPage'),
      ]);
      // The memo and its letterhead choice, so the page opens whole rather than filling in.
      await Promise.all([
        qc.prefetchQuery({ queryKey: ['cts', 'memo', d.id], queryFn: () => api.get<MemoView>(`/cts/letters/${d.id}`) }),
        qc.prefetchQuery({ queryKey: ['cts', 'memo', d.id, 'templates'], queryFn: () => api.get(`/cts/letters/${d.id}/templates`) }),
      ]);
      navigate(memoPath(d.id));
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    } finally {
      setBusy(false);
    }
  };
  return { busy, start };
}

export function NewMemoButton({ className }: { className?: string }) {
  const { t } = useTranslation();
  const { busy, start } = useStartMemo();
  return (
    <Button leftSection={<IconFilePlus size={17} />} radius="md" className={className} loading={busy} onClick={() => void start()}>
      {t('cts.newMemoShort')}
    </Button>
  );
}
