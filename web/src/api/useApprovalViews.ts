import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSession } from '../app/session';
import type { ApprovalView } from './types';

const BATCH = 50;

/**
 * Where several requests stand (their approvals), for lists: one call per 50 requests instead of
 * one per request. Each answer also fills that request's own entry, so opening it is instant.
 * Returns one entry per id, in order (`data` is null for a request without an approval).
 */
export function useApprovalViews(ids: string[], options: { staleTime?: number } = {}): { data: ApprovalView | null | undefined }[] {
  const { api } = useSession();
  const qc = useQueryClient();
  const key = ids.join(',');
  const q = useQuery({
    queryKey: ['tasks', 'approval', 'batch', key],
    queryFn: async () => {
      const chunks: string[][] = [];
      for (let i = 0; i < ids.length; i += BATCH) chunks.push(ids.slice(i, i + BATCH));
      const parts = await Promise.all(chunks.map((c) => api.get<Record<string, ApprovalView | null>>('/workflows/by-tasks', { ids: c.join(',') })));
      const all = Object.assign({}, ...parts) as Record<string, ApprovalView | null>;
      for (const [id, view] of Object.entries(all)) qc.setQueryData(['tasks', 'approval', id], view);
      return all;
    },
    enabled: ids.length > 0,
    staleTime: options.staleTime ?? 60_000,
  });
  return ids.map((id) => ({ data: q.data ? (q.data[id] ?? null) : undefined }));
}
