import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useApi } from '../app/session';

/**
 * The person opened an item (a request, a memo, their copy of one): it is no longer unread in
 * Self portal, and a memo's tracking shows when they opened it. Once per item and visit.
 */
export function useMarkSeen(...ids: (string | null | undefined)[]): void {
  const api = useApi();
  const qc = useQueryClient();
  const key = [...new Set(ids.filter((x): x is string => !!x))].sort().join(',');
  useEffect(() => {
    if (!key) return;
    let live = true;
    void Promise.all(key.split(',').map((id) => api.post(`/tasks/${id}/seen`, {}).catch(() => undefined))).then(() => {
      if (!live) return;
      void qc.invalidateQueries({ queryKey: ['counters'] });
      void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === 'tasks' && ['inbox', 'list'].includes(String(q.queryKey[1])) });
    });
    return () => {
      live = false;
    };
  }, [api, qc, key]);
}
