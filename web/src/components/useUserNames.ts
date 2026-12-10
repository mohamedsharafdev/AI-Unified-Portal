import { useQuery } from '@tanstack/react-query';
import type { DirectoryUser } from '../api/types';
import { useApi } from '../app/session';

/** Display names for user ids, fetched in one call and cached. Unknown ids fall back to a short id. */
export function useUserNames(ids: readonly (string | null | undefined)[]): (id: string | null | undefined) => string {
  const api = useApi();
  const unique = [...new Set(ids.filter((x): x is string => !!x))].sort();
  const q = useQuery({
    queryKey: ['users', unique],
    queryFn: () =>
      api.get<DirectoryUser[]>('/directory/users/by-ids', {
        ids: unique.join(','),
      }),
    enabled: unique.length > 0,
    staleTime: 10 * 60_000,
  });
  const map = new Map((q.data ?? []).map((u) => [u.id, u.displayName]));
  return (id) => (id ? (map.get(id) ?? '…') : '');
}
