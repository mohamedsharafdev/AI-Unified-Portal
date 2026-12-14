import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { errorMessage } from '../../components/QueryState';
import type { MemoView } from './types';

/**
 * The viewer's own copy of a sent memo: opening it marks it read (a copy for information ends
 * there), and a copy for action is marked done when dealt with.
 */
export function useRecipientCopy(m: MemoView | undefined, onError: (message: string) => void) {
  const { t } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const mine = m?.myDelivery ?? null;
  const marked = useRef(false);
  const [finishing, setFinishing] = useState(false);
  const id = m?.id;
  const unread = !!mine && !mine.readAt;
  useEffect(() => {
    if (!id || !unread || marked.current) return;
    marked.current = true;
    void api
      .post<MemoView>(`/cts/letters/${id}/read`)
      .then((v) => qc.setQueryData(['cts', 'memo', id], v))
      .catch(() => undefined);
  }, [api, id, unread, qc]);
  /** True when the copy is marked done. */
  const markDone = async (): Promise<boolean> => {
    if (!id) return false;
    setFinishing(true);
    try {
      qc.setQueryData(['cts', 'memo', id], await api.post<MemoView>(`/cts/letters/${id}/done`));
      notify(t('cts.received.doneSaved'), 'green');
      await qc.invalidateQueries({ queryKey: ['tasks'] });
      return true;
    } catch (e) {
      onError(errorMessage(e, t));
      return false;
    } finally {
      setFinishing(false);
    }
  };
  return { mine, markDone, finishing };
}
